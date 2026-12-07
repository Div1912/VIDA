import { createHash } from 'node:crypto';
import type {
  DecisionInput,
  IntentSpec,
  OperationRecord,
  StrategyDecision,
  WithdrawalRecord,
} from './types.js';

export class DomainConflictError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DomainConflictError';
  }
}

export function hashDecisionInput(input: DecisionInput): string {
  const canonical = JSON.stringify({
    accountId: input.accountId,
    accountRevision: input.accountRevision,
    productMode: input.productMode,
    controlMode: input.controlMode,
    operationType: input.operationType ?? 'ENTER_PAIR',
    dataFreshness: input.dataFreshness,
    authorityState: input.authorityState,
    automationState: input.automationState,
    policyVersion: input.policy.policyVersion,
    requestedNotionalQuoteAtomic: input.requestedNotionalQuoteAtomic.toString(),
    availableFreeQuoteAtomic: input.availableFreeQuoteAtomic.toString(),
    expectedFundingBps: input.expectedFundingBps.toString(),
    requestedSlippageBps: input.requestedSlippageBps.toString(),
    userInstructionText: input.userInstructionText,
    userPaused: input.userPaused,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * Deterministic policy and constraint gate.
 * Operation-specific rules separate entry profitability/automation checks from
 * owner-authorized exits, risk reduction, and withdrawals.
 */
export function evaluateStrategyDecision(input: DecisionInput): StrategyDecision {
  const opType = input.operationType ?? 'ENTER_PAIR';
  const reasons: string[] = [];
  let status: StrategyDecision['status'] = 'ALLOW';

  if (input.userPaused) {
    status = 'BLOCKED';
    reasons.push('AUTOMATION_OR_USER_PAUSED');
  }
  if (input.automationState !== 'ENABLED') {
    if (opType === 'ENTER_PAIR') {
      status = 'BLOCKED';
      if (!reasons.includes('AUTOMATION_OR_USER_PAUSED')) {
        reasons.push('AUTOMATION_OR_USER_PAUSED');
      }
    } else if (input.controlMode === 'DELEGATED') {
      // Delegated automation cannot masquerade as owner-authorized exit/recovery when paused
      status = 'BLOCKED';
      reasons.push('DELEGATED_BLOCKED_WHILE_PAUSED');
    }
  }
  if (opType === 'WITHDRAW' && input.controlMode === 'DELEGATED') {
    status = 'BLOCKED';
    reasons.push('DELEGATED_CANNOT_WITHDRAW');
  }
  if (input.controlMode === 'SUGGEST') {
    status = 'BLOCKED';
    reasons.push('SUGGEST_MODE_CANNOT_EXECUTE');
  }
  if (input.authorityState !== 'VALID') {
    status = 'BLOCKED';
    reasons.push(`AUTHORITY_${input.authorityState}`);
  }
  if (input.policy.requireCurrentData && input.dataFreshness !== 'CURRENT') {
    status = 'BLOCKED';
    reasons.push(`DATA_${input.dataFreshness}`);
  }
  if (
    input.nowMs !== undefined &&
    input.quoteExpiresAtMs !== undefined &&
    input.nowMs >= input.quoteExpiresAtMs
  ) {
    status = 'BLOCKED';
    reasons.push('QUOTE_EXPIRED');
  }
  if (input.requestedNotionalQuoteAtomic <= 0n) {
    status = 'BLOCKED';
    reasons.push('INVALID_NOTIONAL');
  }
  if (opType === 'ENTER_PAIR' && input.requestedNotionalQuoteAtomic > input.policy.maxNotionalQuoteAtomic) {
    status = 'BLOCKED';
    reasons.push('EXCEEDS_POLICY_MAX_NOTIONAL');
  }
  if (opType !== 'EXIT_PAIR' && input.requestedNotionalQuoteAtomic > input.availableFreeQuoteAtomic) {
    status = 'BLOCKED';
    reasons.push('INSUFFICIENT_FREE_CAPITAL');
  }
  if (opType !== 'WITHDRAW' && input.requestedSlippageBps > input.policy.maxSlippageBps) {
    status = 'BLOCKED';
    reasons.push('EXCEEDS_MAX_SLIPPAGE');
  }

  // Entry profitability threshold applies only to opening new paired exposure
  if (
    opType === 'ENTER_PAIR' &&
    status === 'ALLOW' &&
    input.expectedFundingBps < input.policy.minExpectedFundingBps
  ) {
    status = 'ABSTAIN';
    reasons.push('FUNDING_BELOW_MIN_THRESHOLD');
  }

  return {
    status,
    reasonCodes: reasons,
    inputConstraintHash: hashDecisionInput(input),
    accountRevision: input.accountRevision,
    policyVersion: input.policy.policyVersion,
  };
}

/**
 * Coordinator enforcing idempotency, aggregate reservations, and fail-closed authorization.
 */
export class OperationCoordinator {
  private readonly operationsById = new Map<string, OperationRecord>();
  private readonly idempotencyIndex = new Map<string, string>();
  private readonly reservedByAccount = new Map<string, bigint>();
  private readonly withdrawalsById = new Map<string, WithdrawalRecord>();
  private seq = 0;

  getReservedQuote(accountId: string): bigint {
    return this.reservedByAccount.get(accountId) ?? 0n;
  }

  hasUnresolvedUnknownExposure(accountId: string): boolean {
    for (const op of this.operationsById.values()) {
      if (op.accountId === accountId && op.txLifecycle === 'UNKNOWN') {
        return true;
      }
    }
    return false;
  }

  authorizeAndCreateOperation(
    decision: StrategyDecision,
    intent: IntentSpec,
  ): OperationRecord {
    if (decision.status !== 'ALLOW') {
      throw new DomainConflictError(
        `DECISION_${decision.status}`,
        `Cannot authorize operation when decision status is ${decision.status}`,
      );
    }

    const idemKey = `${intent.ownerId}:${intent.accountId}:${intent.operationType}:${intent.clientKey}`;
    const existingId = this.idempotencyIndex.get(idemKey);
    if (existingId) {
      const existing = this.operationsById.get(existingId)!;
      if (existing.canonicalPayloadHash !== intent.canonicalPayloadHash) {
        throw new DomainConflictError(
          'IDEMPOTENCY_PAYLOAD_MISMATCH',
          'Same idempotency key used with different payload',
        );
      }
      return existing;
    }

    if (intent.operationType === 'ENTER_PAIR' && this.hasUnresolvedUnknownExposure(intent.accountId)) {
      throw new DomainConflictError(
        'UNRESOLVED_UNKNOWN_EXPOSURE',
        'Cannot authorize new entry while an unresolved UNKNOWN operation exists on this account',
      );
    }

    const currentReserved = this.getReservedQuote(intent.accountId);
    if (intent.authoritativeAvailableQuoteAtomic !== undefined) {
      const remainingFree = intent.authoritativeAvailableQuoteAtomic - currentReserved;
      if (intent.reservedQuoteAtomic > remainingFree) {
        throw new DomainConflictError(
          'INSUFFICIENT_UNRESERVED_CAPITAL',
          `Requested reservation ${intent.reservedQuoteAtomic.toString()} exceeds unreserved capital ${remainingFree.toString()}`,
        );
      }
    }

    this.seq += 1;
    const operationId = `op_${this.seq}`;
    const op: OperationRecord = {
      operationId,
      idempotencyKey: idemKey,
      ownerId: intent.ownerId,
      accountId: intent.accountId,
      operationType: intent.operationType,
      canonicalPayloadHash: intent.canonicalPayloadHash,
      decisionHash: decision.inputConstraintHash,
      accountRevision: decision.accountRevision,
      policyVersion: decision.policyVersion,
      reservedQuoteAtomic: intent.reservedQuoteAtomic,
      lifecycle: 'READY',
      txLifecycle: 'NOT_SUBMITTED',
      spotTxLifecycle: 'NOT_SUBMITTED',
      perpTxLifecycle: 'NOT_SUBMITTED',
      spotOrderLifecycle: 'NOT_SUBMITTED',
      perpOrderLifecycle: 'NOT_SUBMITTED',
    };

    this.operationsById.set(operationId, op);
    this.idempotencyIndex.set(idemKey, operationId);
    this.reservedByAccount.set(
      intent.accountId,
      currentReserved + intent.reservedQuoteAtomic,
    );
    return op;
  }

  /**
   * Record an actual signed transaction without claiming network submission.
   */
  markSigned(operationId: string, txSignature: string): OperationRecord {
    const op = this.operationsById.get(operationId);
    if (!op) throw new Error(`Unknown operation ${operationId}`);
    if (!txSignature) {
      throw new DomainConflictError('EMPTY_SIGNATURE', 'Signature is required');
    }
    op.txSignature = txSignature;
    return op;
  }

  /**
   * Record a separate leg signature before broadcasting that leg.
   */
  markLegSigned(
    operationId: string,
    leg: 'spot' | 'perp',
    signature: string,
  ): OperationRecord {
    const op = this.operationsById.get(operationId);
    if (!op) throw new Error(`Unknown operation ${operationId}`);
    if (!signature) {
      throw new DomainConflictError('EMPTY_SIGNATURE', 'Signature is required');
    }
    if (leg === 'spot') {
      op.spotTxSignature = signature;
    } else {
      op.perpTxSignature = signature;
    }
    return op;
  }

  /**
   * Update a single leg's transport lifecycle independently.
   */
  markLegSubmitted(
    operationId: string,
    leg: 'spot' | 'perp',
    txLifecycle: OperationRecord['txLifecycle'],
  ): OperationRecord {
    const op = this.operationsById.get(operationId);
    if (!op) throw new Error(`Unknown operation ${operationId}`);
    if (leg === 'spot') {
      op.spotTxLifecycle = txLifecycle;
    } else {
      op.perpTxLifecycle = txLifecycle;
    }
    if (txLifecycle === 'UNKNOWN') {
      op.lifecycle = 'RECONCILING';
      op.txLifecycle = 'UNKNOWN';
    } else {
      if (op.lifecycle === 'READY') {
        op.lifecycle = 'RUNNING';
        op.txLifecycle = 'SUBMITTED';
      }
      const spotConfirmed =
        op.spotTxLifecycle === 'CONFIRMED' || op.spotTxLifecycle === 'FINALIZED';
      const perpConfirmed =
        op.perpTxLifecycle === 'CONFIRMED' || op.perpTxLifecycle === 'FINALIZED';
      if (spotConfirmed && perpConfirmed && op.lifecycle !== 'RECONCILING') {
        op.txLifecycle = 'CONFIRMED';
      }
    }
    return op;
  }

  /**
   * Mark an operation UNKNOWN on timeout/transport ambiguity.
   * Reservation remains held; blind replay as a new operation is blocked.
   */
  markOutcomeUnknown(operationId: string, errorCode: string): OperationRecord {
    const op = this.operationsById.get(operationId);
    if (!op) throw new Error(`Unknown operation ${operationId}`);
    op.lifecycle = 'RECONCILING';
    op.txLifecycle = 'UNKNOWN';
    op.lastErrorCode = errorCode;
    return op;
  }

  /**
   * Reconcile a confirmed or failed operation and release its reservation once terminal.
   * Refuses SUCCEEDED without confirmed/finalized transport evidence and postconditions.
   */
  reconcileTerminal(
    operationId: string,
    outcome: 'SUCCEEDED' | 'FAILED' | 'CANCELED',
    txLifecycle: OperationRecord['txLifecycle'],
    evidence?: { txSignature?: string; postconditionsVerified?: boolean },
  ): OperationRecord {
    const op = this.operationsById.get(operationId);
    if (!op) throw new Error(`Unknown operation ${operationId}`);
    if (op.lifecycle === 'SUCCEEDED' || op.lifecycle === 'FAILED' || op.lifecycle === 'CANCELED') {
      return op;
    }

    if (outcome === 'SUCCEEDED') {
      if (evidence?.postconditionsVerified === false) {
        throw new DomainConflictError(
          'POSTCONDITIONS_NOT_RECONCILED',
          'Cannot mark operation SUCCEEDED before post-execution position and balance reconciliation',
        );
      }
      const usesPerLegTracking =
        op.spotTxLifecycle !== 'NOT_SUBMITTED' || op.perpTxLifecycle !== 'NOT_SUBMITTED';
      if (
        usesPerLegTracking &&
        (op.operationType === 'ENTER_PAIR' || op.operationType === 'EXIT_PAIR')
      ) {
        const spotOk =
          op.spotTxLifecycle === 'CONFIRMED' || op.spotTxLifecycle === 'FINALIZED';
        const perpOk =
          op.perpTxLifecycle === 'CONFIRMED' || op.perpTxLifecycle === 'FINALIZED';
        if (!spotOk || !perpOk) {
          throw new DomainConflictError(
            'PAIR_LEG_NOT_CONFIRMED',
            'Cannot mark paired operation SUCCEEDED until both spot and perp legs are confirmed',
          );
        }
      }
      const hasConfirm = txLifecycle === 'CONFIRMED' || txLifecycle === 'FINALIZED';
      const sig =
        evidence?.txSignature ?? op.txSignature ?? op.spotTxSignature ?? op.perpTxSignature;
      if (!hasConfirm || (evidence !== undefined && !sig)) {
        throw new DomainConflictError(
          'UNCONFIRMED_SUCCEEDED_REJECTED',
          'Cannot mark operation SUCCEEDED without CONFIRMED/FINALIZED finality',
        );
      }
      if (evidence?.txSignature) {
        op.txSignature = evidence.txSignature;
      }
    }

    op.lifecycle = outcome;
    op.txLifecycle = txLifecycle;
    const currentReserved = this.getReservedQuote(op.accountId);
    const nextReserved =
      currentReserved > op.reservedQuoteAtomic
        ? currentReserved - op.reservedQuoteAtomic
        : 0n;
    this.reservedByAccount.set(op.accountId, nextReserved);
    return op;
  }

  requestWithdrawal(params: {
    withdrawalId: string;
    operationId: string;
    accountId: string;
    destination: string;
    mode: 'EXACT_NET' | 'ALL';
    requestedQuoteAtomic: bigint;
    availableFreeQuoteAtomic: bigint;
  }): WithdrawalRecord {
    if (params.requestedQuoteAtomic > params.availableFreeQuoteAtomic) {
      const blocked: WithdrawalRecord = {
        withdrawalId: params.withdrawalId,
        operationId: params.operationId,
        accountId: params.accountId,
        destination: params.destination,
        mode: params.mode,
        requestedQuoteAtomic: params.requestedQuoteAtomic,
        deliveredQuoteAtomic: 0n,
        stage: 'BLOCKED',
        blockedReason: 'INSUFFICIENT_UNRESERVED_CAPITAL',
      };
      this.withdrawalsById.set(params.withdrawalId, blocked);
      return blocked;
    }

    const record: WithdrawalRecord = {
      withdrawalId: params.withdrawalId,
      operationId: params.operationId,
      accountId: params.accountId,
      destination: params.destination,
      mode: params.mode,
      requestedQuoteAtomic: params.requestedQuoteAtomic,
      deliveredQuoteAtomic: 0n,
      stage: 'RESERVED',
    };
    this.withdrawalsById.set(params.withdrawalId, record);
    return record;
  }

  advanceWithdrawal(
    withdrawalId: string,
    stage: WithdrawalRecord['stage'],
    update?: { deliveredQuoteAtomic?: bigint; payoutTxSignature?: string; blockedReason?: string },
  ): WithdrawalRecord {
    const w = this.withdrawalsById.get(withdrawalId);
    if (!w) throw new Error(`Unknown withdrawal ${withdrawalId}`);
    w.stage = stage;
    if (update?.deliveredQuoteAtomic !== undefined) {
      w.deliveredQuoteAtomic = update.deliveredQuoteAtomic;
    }
    if (update?.payoutTxSignature !== undefined) {
      w.payoutTxSignature = update.payoutTxSignature;
    }
    if (update?.blockedReason !== undefined) {
      w.blockedReason = update.blockedReason;
    }
    return w;
  }
}
