import { createHash } from 'node:crypto';
import type { VidaSqliteStore } from '../persistence/sqlite-store.js';
import type {
  DecisionInput,
  IntentSpec,
  OperationRecord,
  PersistedLegReceipt,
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
    environment: input.environment ?? 'ISOLATED_SIMULATION',
    routeId: input.routeId ?? '',
    dataFreshness: input.dataFreshness,
    authorityState: input.authorityState,
    automationState: input.automationState,
    policyVersion: input.policy.policyVersion,
    requestedNotionalQuoteAtomic: input.requestedNotionalQuoteAtomic.toString(),
    availableFreeQuoteAtomic: input.availableFreeQuoteAtomic.toString(),
    expectedFundingBps: input.expectedFundingBps.toString(),
    requestedSlippageBps: input.requestedSlippageBps.toString(),
    quoteId: input.quoteId ?? '',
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
 * Durable-capable coordinator enforcing idempotency, aggregate reservations,
 * strict terminal postconditions, and unresolved partial-execution safety.
 */
export class OperationCoordinator {
  private readonly operationsById = new Map<string, OperationRecord>();
  private readonly idempotencyIndex = new Map<string, string>();
  private readonly reservedByAccount = new Map<string, bigint>();
  private readonly withdrawalsById = new Map<string, WithdrawalRecord>();
  private readonly receiptsByOpId = new Map<string, PersistedLegReceipt[]>();
  private seq = 0;

  constructor(private readonly options?: { store?: VidaSqliteStore }) {
    if (options?.store) {
      this.restoreFromStore(options.store);
    }
  }

  private restoreFromStore(store: VidaSqliteStore): void {
    this.operationsById.clear();
    this.idempotencyIndex.clear();
    this.reservedByAccount.clear();
    this.withdrawalsById.clear();
    this.receiptsByOpId.clear();
    this.seq = store.getSeq();
    for (const op of store.loadAllOperationsRaw()) {
      this.operationsById.set(op.operationId, op);
      this.idempotencyIndex.set(op.idempotencyKey, op.operationId);
    }
    for (const [acct, reserved] of store.loadAllReservations()) {
      this.reservedByAccount.set(acct, reserved);
    }
    for (const w of store.loadAllWithdrawals()) {
      this.withdrawalsById.set(w.withdrawalId, w);
    }
    for (const r of store.loadLegReceipts()) {
      const list = this.receiptsByOpId.get(r.operationId) ?? [];
      list.push(r);
      this.receiptsByOpId.set(r.operationId, list);
    }
  }

  reloadFromStore(): void {
    if (this.options?.store) {
      this.restoreFromStore(this.options.store);
    }
  }

  private persistOperation(op: OperationRecord, nextReserved?: bigint): void {
    const store = this.options?.store;
    if (!store) return;
    store.runInTransaction(() => {
      store.saveSeq(this.seq);
      store.saveOperation(op);
      if (nextReserved !== undefined) {
        store.saveReservedQuote(op.accountId, nextReserved);
      }
    });
  }

  getOperation(operationId: string): OperationRecord | undefined {
    return this.operationsById.get(operationId);
  }

  listOperations(accountId?: string): OperationRecord[] {
    const all = Array.from(this.operationsById.values());
    const filtered = accountId ? all.filter((o) => o.accountId === accountId) : all;
    return filtered.sort((a, b) => b.createdAtMs - a.createdAtMs);
  }

  listReceipts(operationId: string): PersistedLegReceipt[] {
    return [...(this.receiptsByOpId.get(operationId) ?? [])];
  }

  getWithdrawal(withdrawalId: string): WithdrawalRecord | undefined {
    return this.withdrawalsById.get(withdrawalId);
  }

  listWithdrawals(accountId?: string): WithdrawalRecord[] {
    const all = Array.from(this.withdrawalsById.values());
    return accountId ? all.filter((w) => w.accountId === accountId) : all;
  }

  getReservedQuote(accountId: string): bigint {
    return this.reservedByAccount.get(accountId) ?? 0n;
  }

  hasUnresolvedUnknownExposure(accountId: string): boolean {
    const isUncertain = (s?: OperationRecord['txLifecycle']) =>
      s === 'UNKNOWN' || s === 'SUBMITTED' || s === 'OBSERVED';
    for (const op of this.operationsById.values()) {
      if (
        op.accountId === accountId &&
        (isUncertain(op.txLifecycle) ||
          isUncertain(op.spotTxLifecycle) ||
          isUncertain(op.perpTxLifecycle) ||
          isUncertain(op.depositTxLifecycle) ||
          isUncertain(op.withdrawTxLifecycle) ||
          isUncertain(op.recoveryTxLifecycle) ||
          op.hasUnresolvedEffects)
      ) {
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

    if (
      intent.operationType === 'ENTER_PAIR' &&
      this.hasUnresolvedUnknownExposure(intent.accountId)
    ) {
      throw new DomainConflictError(
        'UNRESOLVED_UNKNOWN_EXPOSURE',
        'Cannot authorize new entry while an unresolved UNKNOWN or partial operation exists on this account',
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

    const nowMs = Date.now();
    this.seq += 1;
    const operationId = `op_${this.seq}`;
    const op: OperationRecord = {
      operationId,
      idempotencyKey: idemKey,
      ownerId: intent.ownerId,
      accountId: intent.accountId,
      strategyId: intent.strategyId,
      operationType: intent.operationType,
      routeId: intent.routeId ?? 'unspecified',
      environment: intent.environment ?? 'ISOLATED_SIMULATION',
      canonicalPayloadHash: intent.canonicalPayloadHash,
      decisionHash: decision.inputConstraintHash,
      accountRevision: decision.accountRevision,
      policyVersion: decision.policyVersion,
      reservedQuoteAtomic: intent.reservedQuoteAtomic,
      boundAmountAtomic: intent.boundAmountAtomic ?? intent.reservedQuoteAtomic,
      targetCloseBaseLots: intent.targetCloseBaseLots,
      targetCloseSpotAtoms: intent.targetCloseSpotAtoms,
      requestedWithdrawMode: intent.requestedWithdrawMode,
      quoteId: intent.quoteId,
      quoteExpiresAtMs: intent.quoteExpiresAtMs,
      maxSlippageBps: intent.maxSlippageBps,
      approvedMinSpotOutAtomic: intent.approvedMinSpotOutAtomic,
      approvedPerpRefBidTicks: intent.approvedPerpRefBidTicks,
      approvedPerpRefAskTicks: intent.approvedPerpRefAskTicks,
      approvedPerpLimitTicks: intent.approvedPerpLimitTicks,
      lifecycle: 'READY',
      txLifecycle: 'NOT_SUBMITTED',
      spotTxLifecycle: 'NOT_SUBMITTED',
      perpTxLifecycle: 'NOT_SUBMITTED',
      spotOrderLifecycle: 'NOT_SUBMITTED',
      perpOrderLifecycle: 'NOT_SUBMITTED',
      spotReceiptVerified: false,
      perpReceiptVerified: false,
      hasUnresolvedEffects: false,
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    };

    const nextReserved = currentReserved + intent.reservedQuoteAtomic;
    this.operationsById.set(operationId, op);
    this.idempotencyIndex.set(idemKey, operationId);
    this.reservedByAccount.set(intent.accountId, nextReserved);
    this.persistOperation(op, nextReserved);
    return op;
  }

  /**
   * Persist compiled unsigned message bytes before presenting to wallet for signing.
   */
  recordPreparedMessage(
    operationId: string,
    leg: 'spot' | 'perp' | 'withdraw' | 'deposit' | 'recovery_spot',
    messageBytesB64: string,
  ): OperationRecord {
    const op = this.operationsById.get(operationId);
    if (!op) throw new Error(`Unknown operation ${operationId}`);
    if (leg === 'spot') {
      op.preparedSpotMessageB64 = messageBytesB64;
    } else if (leg === 'perp') {
      op.preparedPerpMessageB64 = messageBytesB64;
    } else if (leg === 'withdraw') {
      op.preparedWithdrawMessageB64 = messageBytesB64;
    } else if (leg === 'deposit') {
      op.preparedDepositMessageB64 = messageBytesB64;
    } else {
      op.preparedRecoveryMessageB64 = messageBytesB64;
    }
    op.updatedAtMs = Date.now();
    this.persistOperation(op);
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
    op.updatedAtMs = Date.now();
    this.persistOperation(op);
    return op;
  }

  /**
   * Record a separate leg signature before broadcasting that leg.
   */
  markLegSigned(
    operationId: string,
    leg: 'spot' | 'perp' | 'deposit' | 'withdraw' | 'recovery_spot',
    signature: string,
  ): OperationRecord {
    const op = this.operationsById.get(operationId);
    if (!op) throw new Error(`Unknown operation ${operationId}`);
    if (!signature) {
      throw new DomainConflictError('EMPTY_SIGNATURE', 'Signature is required');
    }
    if (leg === 'spot') {
      op.spotTxSignature = signature;
    } else if (leg === 'perp') {
      op.perpTxSignature = signature;
    } else if (leg === 'deposit') {
      op.depositTxSignature = signature;
      op.txSignature = signature;
    } else if (leg === 'withdraw') {
      op.withdrawTxSignature = signature;
      op.txSignature = signature;
    } else {
      op.recoveryTxSignature = signature;
      op.txSignature = signature;
    }
    op.updatedAtMs = Date.now();
    this.persistOperation(op);
    return op;
  }

  /**
   * Update a single leg's transport lifecycle independently.
   */
  markLegSubmitted(
    operationId: string,
    leg: 'spot' | 'perp' | 'deposit' | 'withdraw' | 'recovery_spot',
    txLifecycle: OperationRecord['txLifecycle'],
  ): OperationRecord {
    const op = this.operationsById.get(operationId);
    if (!op) throw new Error(`Unknown operation ${operationId}`);
    if (leg === 'spot') {
      op.spotTxLifecycle = txLifecycle;
    } else if (leg === 'perp') {
      op.perpTxLifecycle = txLifecycle;
    } else if (leg === 'deposit') {
      op.depositTxLifecycle = txLifecycle;
    } else if (leg === 'withdraw') {
      op.withdrawTxLifecycle = txLifecycle;
      op.txLifecycle = txLifecycle;
    } else {
      op.recoveryTxLifecycle = txLifecycle;
    }
    const isInFlight = (s?: OperationRecord['txLifecycle']) =>
      s === 'SUBMITTED' || s === 'OBSERVED' || s === 'UNKNOWN';
    const anyLegUnknown =
      op.depositTxLifecycle === 'UNKNOWN' ||
      op.spotTxLifecycle === 'UNKNOWN' ||
      op.perpTxLifecycle === 'UNKNOWN' ||
      op.withdrawTxLifecycle === 'UNKNOWN' ||
      op.recoveryTxLifecycle === 'UNKNOWN';

    if (txLifecycle === 'UNKNOWN' || anyLegUnknown) {
      op.lifecycle = 'RECONCILING';
      op.txLifecycle = 'UNKNOWN';
      op.hasUnresolvedEffects = true;
      op.failureClassification = 'UNKNOWN_TX_OUTCOME';
    } else {
      if (op.lifecycle === 'READY') {
        op.lifecycle = 'RUNNING';
      }
      const anyLegInFlight =
        isInFlight(op.depositTxLifecycle) ||
        isInFlight(op.spotTxLifecycle) ||
        isInFlight(op.perpTxLifecycle) ||
        isInFlight(op.withdrawTxLifecycle) ||
        isInFlight(op.recoveryTxLifecycle);
      const spotConfirmed =
        op.spotTxLifecycle === 'CONFIRMED' || op.spotTxLifecycle === 'FINALIZED';
      const perpConfirmed =
        op.perpTxLifecycle === 'CONFIRMED' || op.perpTxLifecycle === 'FINALIZED';
      const withdrawConfirmed =
        op.withdrawTxLifecycle === 'CONFIRMED' || op.withdrawTxLifecycle === 'FINALIZED';
      const recoveryConfirmed =
        op.recoveryTxLifecycle === 'CONFIRMED' || op.recoveryTxLifecycle === 'FINALIZED';

      if (anyLegInFlight) {
        op.txLifecycle = 'SUBMITTED';
      } else if (
        op.lifecycle !== 'RECONCILING' &&
        ((op.operationType === 'WITHDRAW' && withdrawConfirmed) ||
          ((op.operationType === 'ENTER_PAIR' || op.operationType === 'EXIT_PAIR') &&
            spotConfirmed &&
            perpConfirmed) ||
          recoveryConfirmed)
      ) {
        op.txLifecycle = 'CONFIRMED';
      } else if (txLifecycle === 'CONFIRMED' || txLifecycle === 'FINALIZED') {
        // Intermediate leg (e.g. deposit, spot before perp, or perp before spot on exit) finished cleanly
        op.txLifecycle = 'NOT_SUBMITTED';
      } else {
        op.txLifecycle = txLifecycle;
      }
    }
    op.updatedAtMs = Date.now();
    this.persistOperation(op);
    return op;
  }

  setFailureClassification(
    operationId: string,
    classification: OperationRecord['failureClassification'],
    errorCode?: string,
  ): OperationRecord {
    const op = this.operationsById.get(operationId);
    if (!op) throw new Error(`Unknown operation ${operationId}`);
    op.failureClassification = classification;
    if (errorCode !== undefined) {
      op.lastErrorCode = errorCode;
    }
    op.updatedAtMs = Date.now();
    this.persistOperation(op);
    return op;
  }

  /**
   * Persist verified on-chain fill/position receipt for a leg.
   */
  recordLegReceipt(receipt: PersistedLegReceipt): OperationRecord {
    const op = this.operationsById.get(receipt.operationId);
    if (!op) throw new Error(`Unknown operation ${receipt.operationId}`);

    const list = this.receiptsByOpId.get(receipt.operationId) ?? [];
    list.push(receipt);
    this.receiptsByOpId.set(receipt.operationId, list);

    if (receipt.leg === 'spot') {
      op.spotReceiptVerified = true;
      if (receipt.actualSolDeltaLamports !== undefined) {
        op.reconciledSpotAtoms = receipt.actualSolDeltaLamports;
      }
    } else if (receipt.leg === 'perp') {
      op.perpReceiptVerified = true;
      if (receipt.reconciledPerpLots !== undefined) {
        op.reconciledPerpLots = receipt.reconciledPerpLots;
      }
    }
    op.updatedAtMs = Date.now();

    const store = this.options?.store;
    if (store) {
      store.runInTransaction(() => {
        store.saveLegReceipt(receipt);
        store.saveOperation(op);
      });
    }
    return op;
  }

  /**
   * Mark an operation UNKNOWN on timeout/transport ambiguity or partial failure.
   * Reservation remains held; blind replay as a new operation is blocked.
   */
  markOutcomeUnknown(operationId: string, errorCode: string): OperationRecord {
    const op = this.operationsById.get(operationId);
    if (!op) throw new Error(`Unknown operation ${operationId}`);
    op.lifecycle = 'RECONCILING';
    op.txLifecycle = 'UNKNOWN';
    op.hasUnresolvedEffects = true;
    op.failureClassification = 'UNKNOWN_TX_OUTCOME';
    op.lastErrorCode = errorCode;
    op.updatedAtMs = Date.now();
    this.persistOperation(op);
    return op;
  }

  /**
   * Resolve an interrupted/partial operation after explicit recovery unwind/completion.
   */
  resolveUnresolvedOperation(
    operationId: string,
    params: {
      outcome: 'SUCCEEDED' | 'FAILED';
      recoveryReceipt?: PersistedLegReceipt;
      summaryCode?: string;
    },
  ): OperationRecord {
    const op = this.operationsById.get(operationId);
    if (!op) throw new Error(`Unknown operation ${operationId}`);
    if (!params.recoveryReceipt) {
      throw new DomainConflictError(
        'RECOVERY_RECEIPT_REQUIRED',
        'Resolving an incomplete operation requires a verified recovery transaction receipt',
      );
    }

    const list = this.receiptsByOpId.get(operationId) ?? [];
    list.push(params.recoveryReceipt);
    this.receiptsByOpId.set(operationId, list);

    op.hasUnresolvedEffects = false;
    op.lifecycle = params.outcome;
    op.txLifecycle = 'CONFIRMED';
    if (params.summaryCode) {
      op.lastErrorCode = params.summaryCode;
    }
    op.updatedAtMs = Date.now();

    const currentReserved = this.getReservedQuote(op.accountId);
    const nextReserved =
      currentReserved > op.reservedQuoteAtomic
        ? currentReserved - op.reservedQuoteAtomic
        : 0n;
    this.reservedByAccount.set(op.accountId, nextReserved);

    const store = this.options?.store;
    if (store) {
      store.runInTransaction(() => {
        store.saveLegReceipt(params.recoveryReceipt!);
        store.saveOperation(op);
        store.saveReservedQuote(op.accountId, nextReserved);
      });
    }
    return op;
  }

  /**
   * Reconcile terminal state and release reservations ONLY when strict postconditions,
   * receipts, and unresolved-effects checks pass.
   */
  reconcileTerminal(
    operationId: string,
    outcome: 'SUCCEEDED' | 'FAILED' | 'CANCELED',
    txLifecycle: OperationRecord['txLifecycle'],
    evidence?: {
      txSignature?: string;
      postconditionsVerified?: boolean;
      receiptVerified?: boolean;
      unresolvedCapitalResolved?: boolean;
    },
  ): OperationRecord {
    const op = this.operationsById.get(operationId);
    if (!op) throw new Error(`Unknown operation ${operationId}`);
    if (op.lifecycle === 'SUCCEEDED' || op.lifecycle === 'CANCELED') {
      return op;
    }
    if (op.lifecycle === 'FAILED' && !op.hasUnresolvedEffects) {
      return op;
    }

    const spotConfirmed =
      op.spotTxLifecycle === 'CONFIRMED' || op.spotTxLifecycle === 'FINALIZED';
    const perpConfirmed =
      op.perpTxLifecycle === 'CONFIRMED' || op.perpTxLifecycle === 'FINALIZED';
    const legInFlightOrUnknown =
      op.spotTxLifecycle === 'SUBMITTED' ||
      op.spotTxLifecycle === 'OBSERVED' ||
      op.spotTxLifecycle === 'UNKNOWN' ||
      op.perpTxLifecycle === 'SUBMITTED' ||
      op.perpTxLifecycle === 'OBSERVED' ||
      op.perpTxLifecycle === 'UNKNOWN' ||
      op.depositTxLifecycle === 'SUBMITTED' ||
      op.depositTxLifecycle === 'OBSERVED' ||
      op.depositTxLifecycle === 'UNKNOWN' ||
      op.withdrawTxLifecycle === 'SUBMITTED' ||
      op.withdrawTxLifecycle === 'OBSERVED' ||
      op.withdrawTxLifecycle === 'UNKNOWN' ||
      op.recoveryTxLifecycle === 'SUBMITTED' ||
      op.recoveryTxLifecycle === 'OBSERVED' ||
      op.recoveryTxLifecycle === 'UNKNOWN';

    if (outcome === 'SUCCEEDED') {
      const hasConfirm = txLifecycle === 'CONFIRMED' || txLifecycle === 'FINALIZED';
      const sig =
        evidence?.txSignature ?? op.txSignature ?? op.spotTxSignature ?? op.perpTxSignature;
      if (!hasConfirm || (evidence?.txSignature !== undefined && !evidence.txSignature) || !sig) {
        throw new DomainConflictError(
          'UNCONFIRMED_SUCCEEDED_REJECTED',
          'Cannot mark operation SUCCEEDED without CONFIRMED/FINALIZED finality and signature',
        );
      }

      if (op.operationType === 'ENTER_PAIR' || op.operationType === 'EXIT_PAIR') {
        // Paired operations NEVER bypass per-leg confirmation + signature verification
        if (!spotConfirmed || !perpConfirmed || !op.spotTxSignature || !op.perpTxSignature) {
          throw new DomainConflictError(
            'PAIR_LEG_NOT_CONFIRMED',
            'Paired operation requires both spot and perp legs to have confirmed signatures',
          );
        }
      }

      if (evidence?.postconditionsVerified !== true) {
        throw new DomainConflictError(
          'POSTCONDITIONS_NOT_RECONCILED',
          'Cannot mark operation SUCCEEDED without explicit postconditionsVerified=true reconciliation',
        );
      }

      if (op.operationType === 'ENTER_PAIR' || op.operationType === 'EXIT_PAIR') {
        const receiptsOk =
          evidence.receiptVerified === true ||
          ((this.receiptsByOpId.get(operationId)?.some((r) => r.leg === 'spot') ?? op.spotReceiptVerified) &&
            (this.receiptsByOpId.get(operationId)?.some((r) => r.leg === 'perp') ?? op.perpReceiptVerified));
        if (!receiptsOk) {
          throw new DomainConflictError(
            'RECEIPT_VERIFICATION_REQUIRED',
            'Paired operation requires independently verified receipts before SUCCEEDED',
          );
        }
      } else {
        if (evidence.receiptVerified !== true) {
          throw new DomainConflictError(
            'RECEIPT_VERIFICATION_REQUIRED',
            'Withdrawal operation requires verified receipt before SUCCEEDED',
          );
        }
      }

      if (evidence?.txSignature) {
        op.txSignature = evidence.txSignature;
      }
      op.hasUnresolvedEffects = false;
      op.lifecycle = 'SUCCEEDED';
      op.txLifecycle = txLifecycle;
      op.updatedAtMs = Date.now();
      const currentReserved = this.getReservedQuote(op.accountId);
      const nextReserved =
        currentReserved > op.reservedQuoteAtomic
          ? currentReserved - op.reservedQuoteAtomic
          : 0n;
      this.reservedByAccount.set(op.accountId, nextReserved);
      this.persistOperation(op, nextReserved);
      return op;
    }

    if (outcome === 'CANCELED') {
      if (
        (spotConfirmed || perpConfirmed || legInFlightOrUnknown) &&
        evidence?.unresolvedCapitalResolved !== true
      ) {
        throw new DomainConflictError(
          'CANNOT_CANCEL_WITH_SETTLED_OR_INFLIGHT_TX',
          'Cannot mark operation CANCELED when an earlier transaction settled or may still have effects',
        );
      }
      op.hasUnresolvedEffects = false;
      op.lifecycle = 'CANCELED';
      op.txLifecycle = txLifecycle;
      op.updatedAtMs = Date.now();
      const currentReserved = this.getReservedQuote(op.accountId);
      const nextReserved =
        currentReserved > op.reservedQuoteAtomic
          ? currentReserved - op.reservedQuoteAtomic
          : 0n;
      this.reservedByAccount.set(op.accountId, nextReserved);
      this.persistOperation(op, nextReserved);
      return op;
    }

    // outcome === 'FAILED'
    if (legInFlightOrUnknown) {
      throw new DomainConflictError(
        'INFLIGHT_TX_MUST_RECONCILE',
        'Cannot mark operation FAILED while a leg transaction is still SUBMITTED, OBSERVED, or UNKNOWN',
      );
    }

    const earlierTxHasEffects = spotConfirmed || perpConfirmed;
    if (earlierTxHasEffects && evidence?.unresolvedCapitalResolved !== true) {
      // Partial execution occurred (e.g. spot bought, perp failed/rejected).
      // Record FAILED status but DO NOT release reserved capital until recovered!
      op.lifecycle = 'FAILED';
      op.txLifecycle = txLifecycle;
      op.hasUnresolvedEffects = true;
      op.updatedAtMs = Date.now();
      this.persistOperation(op);
      return op;
    }

    op.hasUnresolvedEffects = false;
    op.lifecycle = 'FAILED';
    op.txLifecycle = txLifecycle;
    op.updatedAtMs = Date.now();
    const currentReserved = this.getReservedQuote(op.accountId);
    const nextReserved =
      currentReserved > op.reservedQuoteAtomic
        ? currentReserved - op.reservedQuoteAtomic
        : 0n;
    this.reservedByAccount.set(op.accountId, nextReserved);
    this.persistOperation(op, nextReserved);
    return op;
  }

  requestWithdrawal(params: {
    withdrawalId: string;
    operationId: string;
    strategyId?: string;
    accountId: string;
    destination: string;
    assetMint?: string;
    mode: 'EXACT_NET' | 'ALL';
    requestedQuoteAtomic: bigint;
    availableFreeQuoteAtomic: bigint;
    cooldownUnlockSlot?: bigint;
  }): WithdrawalRecord {
    const record: WithdrawalRecord =
      params.requestedQuoteAtomic > params.availableFreeQuoteAtomic
        ? {
            withdrawalId: params.withdrawalId,
            operationId: params.operationId,
            strategyId: params.strategyId,
            accountId: params.accountId,
            destination: params.destination,
            assetMint: params.assetMint,
            mode: params.mode,
            requestedQuoteAtomic: params.requestedQuoteAtomic,
            deliveredQuoteAtomic: 0n,
            stage: 'BLOCKED',
            cooldownUnlockSlot: params.cooldownUnlockSlot,
            blockedReason: 'INSUFFICIENT_UNRESERVED_CAPITAL',
          }
        : {
            withdrawalId: params.withdrawalId,
            operationId: params.operationId,
            strategyId: params.strategyId,
            accountId: params.accountId,
            destination: params.destination,
            assetMint: params.assetMint,
            mode: params.mode,
            requestedQuoteAtomic: params.requestedQuoteAtomic,
            deliveredQuoteAtomic: 0n,
            stage: 'RESERVED',
            cooldownUnlockSlot: params.cooldownUnlockSlot,
          };

    this.withdrawalsById.set(params.withdrawalId, record);
    this.options?.store?.saveWithdrawal(record);
    return record;
  }

  advanceWithdrawal(
    withdrawalId: string,
    stage: WithdrawalRecord['stage'],
    update?: {
      deliveredQuoteAtomic?: bigint;
      payoutTxSignature?: string;
      blockedReason?: string;
      cooldownUnlockSlot?: bigint;
      settlementBreakdown?: WithdrawalRecord['settlementBreakdown'];
    },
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
    if (update?.cooldownUnlockSlot !== undefined) {
      w.cooldownUnlockSlot = update.cooldownUnlockSlot;
    }
    if (update?.settlementBreakdown !== undefined) {
      w.settlementBreakdown = update.settlementBreakdown;
    }
    this.options?.store?.saveWithdrawal(w);
    return w;
  }
}
