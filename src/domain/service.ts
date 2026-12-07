import type { VidaSqliteStore } from '../persistence/sqlite-store.js';
import { verifySignedTransactionAgainstPrepared } from '../adapters/solana-tx-verify.js';
import {
  DomainConflictError,
  evaluateStrategyDecision,
  OperationCoordinator,
} from './coordinator.js';
import type {
  DecisionInput,
  ExecutionEnvironment,
  OperationRecord,
  PersistedLegReceipt,
  StrategyDecision,
  StrategyPolicy,
  WithdrawalRecord,
} from './types.js';

export type CapabilityStatus =
  | 'UNVERIFIED'
  | 'NOT_BUILT'
  | 'DOCUMENTED'
  | 'BUILT'
  | 'SIMULATED'
  | 'EXECUTED_TEST'
  | 'EXECUTED_LIVE'
  | 'BLOCKED'
  | 'UNSUPPORTED';

export type ExecutionContext = 'LIVE_OR_TESTNET' | 'ISOLATED_SIMULATION';

export type RetryClassification =
  | 'NEVER'
  | 'RECONCILE_FIRST'
  | 'SAFE_SAME_IDENTITY'
  | 'NEW_APPROVAL';

export type UiExecutionLabel =
  | 'BLOCKED'
  | 'ABSTAINED'
  | 'AWAITING_SIGNATURE'
  | 'SIGNED_NOT_SUBMITTED'
  | 'SUBMITTED_CONFIRMATION_PENDING'
  | 'CONFIRMED_RECONCILING'
  | 'OUTCOME_UNKNOWN_RECONCILING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELED';

export interface AuthoritativeAccountState {
  readonly ownerId: string;
  readonly accountRevision: number;
  readonly availableFreeQuoteAtomic: bigint;
  readonly withdrawableCollateralAtomic?: bigint;
  readonly authorityState: DecisionInput['authorityState'];
  readonly automationState?: DecisionInput['automationState'];
  readonly policy: StrategyPolicy;
  readonly environment: ExecutionEnvironment;
}

export interface ServiceActionRequest {
  readonly clientKey: string;
  readonly authenticatedActorId?: string;
  readonly ownerId: string;
  readonly strategyId?: string;
  readonly routeId?: string;
  readonly canonicalPayloadHash: string;
  readonly operationType: 'ENTER_PAIR' | 'EXIT_PAIR' | 'WITHDRAW';
  readonly routeCapabilityStatus?: CapabilityStatus;
  readonly targetCloseBaseLots?: bigint;
  readonly targetCloseSpotAtoms?: bigint;
  readonly requestedWithdrawMode?: 'EXACT_NET' | 'ALL';
  readonly approvedMinSpotOutAtomic?: bigint;
  readonly approvedPerpRefBidTicks?: bigint;
  readonly approvedPerpRefAskTicks?: bigint;
  readonly approvedPerpLimitTicks?: bigint;
  readonly decisionInput: DecisionInput;
}

export interface OperationProjection {
  readonly httpStatus: 200 | 202 | 401 | 403 | 409 | 422;
  readonly businessStatus:
    | StrategyDecision['status']
    | 'CAPABILITY_UNPROVEN'
    | 'AUTHORITATIVE_STATE_MISSING';
  readonly submitted: boolean;
  readonly uiLabel: UiExecutionLabel;
  readonly decision: StrategyDecision;
  readonly operation: OperationRecord | null;
  readonly allowedNextActions: readonly string[];
  readonly retryClassification: RetryClassification;
  readonly reasonCodes: readonly string[];
}

const NON_SIMULATED_EXECUTABLE_CAPABILITIES: ReadonlySet<CapabilityStatus> = new Set([
  'EXECUTED_TEST',
  'EXECUTED_LIVE',
]);

export function projectUiLabel(op: OperationRecord): UiExecutionLabel {
  if (op.txLifecycle === 'UNKNOWN' || op.lifecycle === 'RECONCILING' || op.hasUnresolvedEffects) {
    if (op.lifecycle === 'FAILED' && op.hasUnresolvedEffects) {
      return 'FAILED';
    }
    return op.txLifecycle === 'CONFIRMED' || op.txLifecycle === 'FINALIZED'
      ? 'CONFIRMED_RECONCILING'
      : 'OUTCOME_UNKNOWN_RECONCILING';
  }
  if (op.lifecycle === 'SUCCEEDED') return 'SUCCEEDED';
  if (op.lifecycle === 'FAILED') return 'FAILED';
  if (op.lifecycle === 'CANCELED') return 'CANCELED';
  if (op.txLifecycle === 'SUBMITTED' || op.txLifecycle === 'OBSERVED') {
    return 'SUBMITTED_CONFIRMATION_PENDING';
  }
  if (op.txLifecycle === 'CONFIRMED' || op.txLifecycle === 'FINALIZED') {
    return 'CONFIRMED_RECONCILING';
  }
  if (
    op.txLifecycle === 'NOT_SUBMITTED' &&
    (op.txSignature || op.spotTxSignature || op.perpTxSignature)
  ) {
    return 'SIGNED_NOT_SUBMITTED';
  }
  if (op.lifecycle === 'READY') {
    return 'AWAITING_SIGNATURE';
  }
  return 'AWAITING_SIGNATURE';
}

export function projectWithdrawalStatus(w: WithdrawalRecord): {
  readonly stage: WithdrawalRecord['stage'];
  readonly isPaid: boolean;
  readonly outstandingQuoteAtomic: bigint;
} {
  const outstanding =
    w.requestedQuoteAtomic > w.deliveredQuoteAtomic
      ? w.requestedQuoteAtomic - w.deliveredQuoteAtomic
      : 0n;
  return {
    stage: w.stage,
    isPaid: w.stage === 'PAID' && outstanding === 0n,
    outstandingQuoteAtomic: outstanding,
  };
}

/**
 * Authoritative application service.
 * Never falls back to caller-supplied capability or policy claims, persists intents before submission,
 * revalidates permissions/revision/expiry before signing & broadcast, and verifies signed txs.
 */
export class StrategyApplicationService {
  private readonly executionContext: ExecutionContext;
  private readonly requireAuthenticatedActor: boolean;
  private readonly store?: VidaSqliteStore;
  private readonly authoritativeAccounts = new Map<string, AuthoritativeAccountState>();
  private readonly trustedCapabilities = new Map<string, CapabilityStatus>();

  constructor(
    readonly coordinator = new OperationCoordinator(),
    options?: {
      executionContext?: ExecutionContext;
      store?: VidaSqliteStore;
      requireAuthenticatedActor?: boolean;
    },
  ) {
    this.executionContext = options?.executionContext ?? 'LIVE_OR_TESTNET';
    this.requireAuthenticatedActor = options?.requireAuthenticatedActor ?? false;
    this.store = options?.store;
    this.reloadFromStore();
  }

  reloadFromStore(): void {
    this.coordinator.reloadFromStore();
    if (this.store) {
      this.authoritativeAccounts.clear();
      this.trustedCapabilities.clear();
      for (const [acctId, state] of this.store.loadAllAccountStates()) {
        this.authoritativeAccounts.set(acctId, state);
      }
      for (const [routeId, status] of this.store.loadTrustedCapabilities()) {
        this.trustedCapabilities.set(routeId, status);
      }
    }
  }

  setAuthoritativeAccountState(accountId: string, state: AuthoritativeAccountState): void {
    this.authoritativeAccounts.set(accountId, state);
    this.store?.saveAccountState(accountId, state);
  }

  getAuthoritativeAccountState(accountId: string): AuthoritativeAccountState | undefined {
    return this.authoritativeAccounts.get(accountId);
  }

  setTrustedRouteCapability(routeId: string, status: CapabilityStatus): void {
    this.trustedCapabilities.set(routeId, status);
    this.store?.saveTrustedCapability(routeId, status);
  }

  getReservedQuote(accountId: string): bigint {
    return this.coordinator.getReservedQuote(accountId);
  }

  private isCapabilityExecutable(status: CapabilityStatus): boolean {
    return (
      NON_SIMULATED_EXECUTABLE_CAPABILITIES.has(status) ||
      (this.executionContext === 'ISOLATED_SIMULATION' && status === 'SIMULATED')
    );
  }

  submitAction(req: ServiceActionRequest): OperationProjection {
    const authSnapshot = this.authoritativeAccounts.get(req.decisionInput.accountId);
    if (!authSnapshot) {
      const blockedDecision = evaluateStrategyDecision({
        ...req.decisionInput,
        operationType: req.operationType,
        authorityState: 'UNPROVEN',
      });
      return {
        httpStatus: 422,
        businessStatus: 'AUTHORITATIVE_STATE_MISSING',
        submitted: false,
        uiLabel: 'BLOCKED',
        decision: blockedDecision,
        operation: null,
        allowedNextActions: ['SYNC_AUTHORITATIVE_ACCOUNT_STATE'],
        retryClassification: 'RECONCILE_FIRST',
        reasonCodes: ['MISSING_AUTHORITATIVE_STATE'],
      };
    }

    if (this.requireAuthenticatedActor && !req.authenticatedActorId) {
      const unauthBlocked = evaluateStrategyDecision({
        ...req.decisionInput,
        policy: authSnapshot.policy,
        operationType: req.operationType,
        authorityState: 'UNPROVEN',
      });
      return {
        httpStatus: 401,
        businessStatus: 'BLOCKED',
        submitted: false,
        uiLabel: 'BLOCKED',
        decision: unauthBlocked,
        operation: null,
        allowedNextActions: ['SIGN_WALLET_AUTH_CHALLENGE'],
        retryClassification: 'NEW_APPROVAL',
        reasonCodes: ['UNAUTHENTICATED_ACTOR'],
      };
    }

    const authenticatedActor = req.authenticatedActorId ?? req.ownerId;
    if (!req.ownerId || !authSnapshot.ownerId || authSnapshot.ownerId !== authenticatedActor || req.ownerId !== authSnapshot.ownerId) {
      const ownerBlocked = evaluateStrategyDecision({
        ...req.decisionInput,
        policy: authSnapshot.policy,
        operationType: req.operationType,
        authorityState: 'INSUFFICIENT',
      });
      return {
        httpStatus: 403,
        businessStatus: 'BLOCKED',
        submitted: false,
        uiLabel: 'BLOCKED',
        decision: ownerBlocked,
        operation: null,
        allowedNextActions: ['AUTHENTICATE_ACCOUNT_OWNER'],
        retryClassification: 'NEVER',
        reasonCodes: ['OWNER_MISMATCH'],
      };
    }

    if (!authSnapshot.policy) {
      const policyBlocked = evaluateStrategyDecision({
        ...req.decisionInput,
        operationType: req.operationType,
        authorityState: 'UNPROVEN',
      });
      return {
        httpStatus: 422,
        businessStatus: 'AUTHORITATIVE_STATE_MISSING',
        submitted: false,
        uiLabel: 'BLOCKED',
        decision: policyBlocked,
        operation: null,
        allowedNextActions: ['CONFIGURE_AUTHORITATIVE_POLICY'],
        retryClassification: 'NEVER',
        reasonCodes: ['MISSING_AUTHORITATIVE_POLICY'],
      };
    }

    if (
      req.decisionInput.environment !== undefined &&
      req.decisionInput.environment !== authSnapshot.environment
    ) {
      const envBlocked = evaluateStrategyDecision({
        ...req.decisionInput,
        policy: authSnapshot.policy,
        operationType: req.operationType,
        authorityState: 'INSUFFICIENT',
      });
      return {
        httpStatus: 422,
        businessStatus: 'BLOCKED',
        submitted: false,
        uiLabel: 'BLOCKED',
        decision: envBlocked,
        operation: null,
        allowedNextActions: ['SELECT_MATCHING_ENVIRONMENT'],
        retryClassification: 'NEVER',
        reasonCodes: ['ENVIRONMENT_MISMATCH'],
      };
    }

    const reserved = this.coordinator.getReservedQuote(req.decisionInput.accountId);
    const baseFree = authSnapshot.availableFreeQuoteAtomic;
    const unreservedFree = baseFree > reserved ? baseFree - reserved : 0n;
    const availableForOp =
      req.operationType === 'WITHDRAW' && authSnapshot.withdrawableCollateralAtomic !== undefined
        ? authSnapshot.withdrawableCollateralAtomic
        : unreservedFree;

    // Bind exclusively to authoritative snapshot fields; never use caller policy fallback.
    const effectiveAutomation =
      authSnapshot.automationState && authSnapshot.automationState !== 'ENABLED'
        ? authSnapshot.automationState
        : req.decisionInput.automationState;
    const effectiveDecisionInput: DecisionInput = {
      ...req.decisionInput,
      operationType: req.operationType,
      environment: authSnapshot.environment,
      routeId: req.routeId ?? '',
      accountRevision: authSnapshot.accountRevision,
      authorityState: authSnapshot.authorityState,
      automationState: effectiveAutomation,
      policy: authSnapshot.policy,
      availableFreeQuoteAtomic: availableForOp,
    };

    const decision = evaluateStrategyDecision(effectiveDecisionInput);

    // Zero fallback to caller req.routeCapabilityStatus: resolve strictly from server registry.
    const effectiveCapability: CapabilityStatus =
      req.routeId !== undefined && this.trustedCapabilities.has(req.routeId)
        ? this.trustedCapabilities.get(req.routeId)!
        : 'UNVERIFIED';

    if (!this.isCapabilityExecutable(effectiveCapability)) {
      if (effectiveCapability === 'SIMULATED' && decision.status !== 'ALLOW') {
        return {
          httpStatus: 200,
          businessStatus: decision.status,
          submitted: false,
          uiLabel: decision.status === 'BLOCKED' ? 'BLOCKED' : 'ABSTAINED',
          decision,
          operation: null,
          allowedNextActions: ['EDIT_CONSTRAINTS_OR_WAIT'],
          retryClassification: 'NEW_APPROVAL',
          reasonCodes: decision.reasonCodes,
        };
      }

      return {
        httpStatus: 422,
        businessStatus: 'CAPABILITY_UNPROVEN',
        submitted: false,
        uiLabel: 'BLOCKED',
        decision,
        operation: null,
        allowedNextActions: ['INSPECT_CAPABILITY_BLOCKER'],
        retryClassification: 'NEVER',
        reasonCodes: [
          effectiveCapability === 'SIMULATED'
            ? 'CAPABILITY_SIMULATED_NOT_LIVE'
            : `CAPABILITY_${effectiveCapability}`,
          ...decision.reasonCodes,
        ],
      };
    }

    if (decision.status !== 'ALLOW') {
      return {
        httpStatus: 200,
        businessStatus: decision.status,
        submitted: false,
        uiLabel: decision.status === 'BLOCKED' ? 'BLOCKED' : 'ABSTAINED',
        decision,
        operation: null,
        allowedNextActions: ['EDIT_CONSTRAINTS_OR_WAIT'],
        retryClassification: 'NEW_APPROVAL',
        reasonCodes: decision.reasonCodes,
      };
    }

    try {
      const op = this.coordinator.authorizeAndCreateOperation(decision, {
        clientKey: req.clientKey,
        ownerId: authSnapshot.ownerId,
        accountId: effectiveDecisionInput.accountId,
        strategyId: req.strategyId,
        operationType: req.operationType,
        routeId: req.routeId!,
        environment: authSnapshot.environment,
        canonicalPayloadHash: req.canonicalPayloadHash,
        reservedQuoteAtomic:
          req.operationType === 'ENTER_PAIR'
            ? effectiveDecisionInput.requestedNotionalQuoteAtomic
            : 0n,
        boundAmountAtomic: effectiveDecisionInput.requestedNotionalQuoteAtomic,
        authoritativeAvailableQuoteAtomic:
          req.operationType === 'WITHDRAW'
            ? availableForOp
            : baseFree,
        quoteId: req.decisionInput.quoteId,
        quoteExpiresAtMs: req.decisionInput.quoteExpiresAtMs,
        maxSlippageBps: effectiveDecisionInput.requestedSlippageBps,
        targetCloseBaseLots: req.targetCloseBaseLots,
        targetCloseSpotAtoms: req.targetCloseSpotAtoms,
        requestedWithdrawMode: req.requestedWithdrawMode,
        approvedMinSpotOutAtomic: req.approvedMinSpotOutAtomic,
        approvedPerpRefBidTicks: req.approvedPerpRefBidTicks,
        approvedPerpRefAskTicks: req.approvedPerpRefAskTicks,
        approvedPerpLimitTicks: req.approvedPerpLimitTicks,
      });

      const uiLabel = projectUiLabel(op);
      const isUnknown = uiLabel === 'OUTCOME_UNKNOWN_RECONCILING';

      return {
        httpStatus: isUnknown ? 202 : 200,
        businessStatus: 'ALLOW',
        submitted:
          op.txLifecycle === 'SUBMITTED' ||
          op.txLifecycle === 'OBSERVED' ||
          op.txLifecycle === 'CONFIRMED' ||
          op.txLifecycle === 'FINALIZED',
        uiLabel,
        decision,
        operation: op,
        allowedNextActions: isUnknown
          ? ['RECONCILE_OPERATION']
          : op.lifecycle === 'READY'
            ? uiLabel === 'SIGNED_NOT_SUBMITTED'
              ? ['SUBMIT_SIGNED_TX', 'CANCEL_OPERATION']
              : ['REQUEST_WALLET_SIGNATURE', 'CANCEL_OPERATION']
            : ['POLL_STATUS'],
        retryClassification: isUnknown ? 'RECONCILE_FIRST' : 'SAFE_SAME_IDENTITY',
        reasonCodes: [],
      };
    } catch (err) {
      if (
        err instanceof DomainConflictError &&
        (err.code === 'IDEMPOTENCY_PAYLOAD_MISMATCH' ||
          err.code === 'UNRESOLVED_UNKNOWN_EXPOSURE' ||
          err.code === 'INSUFFICIENT_UNRESERVED_CAPITAL')
      ) {
        return {
          httpStatus: 409,
          businessStatus: decision.status,
          submitted: false,
          uiLabel: 'BLOCKED',
          decision,
          operation: null,
          allowedNextActions:
            err.code === 'UNRESOLVED_UNKNOWN_EXPOSURE'
              ? ['RECONCILE_OPERATION']
              : ['USE_NEW_CLIENT_KEY'],
          retryClassification:
            err.code === 'UNRESOLVED_UNKNOWN_EXPOSURE' ? 'RECONCILE_FIRST' : 'NEVER',
          reasonCodes: [err.code],
        };
      }
      throw err;
    }
  }

  /**
   * Revalidate permissions, account revision, environment, capability, and quote expiry
   * immediately before preparing/signing/broadcasting a transaction.
   */
  revalidateBeforeExecution(
    operationId: string,
    params: {
      authenticatedActorId: string;
      nowMs: number;
      quoteExpiresAtMs?: number;
      skipQuoteExpiryCheck?: boolean;
    },
  ): OperationRecord {
    const op = this.coordinator.getOperation(operationId);
    if (!op) {
      throw new DomainConflictError('UNKNOWN_OPERATION', `Unknown operation ${operationId}`);
    }
    if (op.lifecycle === 'CANCELED' || op.lifecycle === 'SUCCEEDED') {
      throw new DomainConflictError(
        'OPERATION_TERMINAL',
        `Operation ${operationId} is already ${op.lifecycle}`,
      );
    }

    const authSnapshot = this.authoritativeAccounts.get(op.accountId);
    if (!authSnapshot) {
      throw new DomainConflictError(
        'MISSING_AUTHORITATIVE_STATE',
        `Authoritative state missing for account ${op.accountId}`,
      );
    }
    if (authSnapshot.ownerId !== params.authenticatedActorId || authSnapshot.ownerId !== op.ownerId) {
      throw new DomainConflictError(
        'OWNER_MISMATCH',
        `Actor ${params.authenticatedActorId} is not authorized owner ${authSnapshot.ownerId}`,
      );
    }
    if (authSnapshot.authorityState !== 'VALID') {
      throw new DomainConflictError(
        `AUTHORITY_${authSnapshot.authorityState}`,
        `Authority state is ${authSnapshot.authorityState}`,
      );
    }
    if (authSnapshot.accountRevision !== op.accountRevision) {
      throw new DomainConflictError(
        'STALE_ACCOUNT_REVISION',
        `Account revision changed from ${op.accountRevision} to ${authSnapshot.accountRevision}`,
      );
    }
    if (authSnapshot.policy.policyVersion !== op.policyVersion) {
      throw new DomainConflictError(
        'STALE_POLICY_VERSION',
        `Policy version changed from ${op.policyVersion} to ${authSnapshot.policy.policyVersion}`,
      );
    }
    if (
      op.operationType === 'ENTER_PAIR' &&
      op.reservedQuoteAtomic > authSnapshot.policy.maxNotionalQuoteAtomic
    ) {
      throw new DomainConflictError(
        'EXCEEDS_POLICY_MAX_NOTIONAL',
        `Operation notional ${op.reservedQuoteAtomic.toString()} exceeds authoritative policy max ${authSnapshot.policy.maxNotionalQuoteAtomic.toString()}`,
      );
    }
    if (
      op.operationType !== 'WITHDRAW' &&
      op.maxSlippageBps !== undefined &&
      op.maxSlippageBps > authSnapshot.policy.maxSlippageBps
    ) {
      throw new DomainConflictError(
        'EXCEEDS_MAX_SLIPPAGE',
        `Operation slippage ${op.maxSlippageBps.toString()} exceeds authoritative policy max ${authSnapshot.policy.maxSlippageBps.toString()}`,
      );
    }
    if (authSnapshot.environment !== op.environment) {
      throw new DomainConflictError(
        'ENVIRONMENT_MISMATCH',
        `Environment changed from ${op.environment} to ${authSnapshot.environment}`,
      );
    }
    const capability = this.trustedCapabilities.get(op.routeId) ?? 'UNVERIFIED';
    if (!this.isCapabilityExecutable(capability)) {
      throw new DomainConflictError(
        `CAPABILITY_${capability}`,
        `Route ${op.routeId} capability is no longer executable (${capability})`,
      );
    }

    const effectiveExpiry = params.quoteExpiresAtMs ?? op.quoteExpiresAtMs;
    if (!params.skipQuoteExpiryCheck && effectiveExpiry !== undefined && params.nowMs >= effectiveExpiry) {
      throw new DomainConflictError(
        'QUOTE_EXPIRED',
        `Quote expired at ${effectiveExpiry} before execution at ${params.nowMs}`,
      );
    }

    return op;
  }

  recordPreparedLegMessage(
    operationId: string,
    leg: 'spot' | 'perp' | 'withdraw' | 'deposit' | 'recovery_spot',
    messageBytesB64: string,
  ): OperationRecord {
    return this.coordinator.recordPreparedMessage(operationId, leg, messageBytesB64);
  }

  /**
   * Revalidate permissions/expiry, verify Ed25519 signature + prepared message bytes + canonical sig,
   * and persist the leg signature before network broadcast.
   */
  async verifyAndRecordSignedLeg(
    operationId: string,
    leg: 'spot' | 'perp' | 'withdraw' | 'deposit' | 'recovery_spot',
    params: {
      authenticatedActorId: string;
      nowMs: number;
      signedWireBytes: Uint8Array;
      submittedSignature?: string;
      skipQuoteExpiryCheck?: boolean;
    },
  ): Promise<{ operation: OperationRecord; signature: string; wireBase64: string }> {
    const op = this.revalidateBeforeExecution(operationId, {
      authenticatedActorId: params.authenticatedActorId,
      nowMs: params.nowMs,
      skipQuoteExpiryCheck: params.skipQuoteExpiryCheck,
    });
    const expectedMsgB64 =
      leg === 'spot'
        ? op.preparedSpotMessageB64
        : leg === 'perp'
          ? op.preparedPerpMessageB64
          : leg === 'withdraw'
            ? op.preparedWithdrawMessageB64
            : leg === 'deposit'
              ? op.preparedDepositMessageB64
              : op.preparedRecoveryMessageB64;
    if (!expectedMsgB64) {
      throw new DomainConflictError(
        'MISSING_PREPARED_MESSAGE',
        `No server-prepared unsigned message persisted for ${operationId}/${leg}`,
      );
    }
    const verified = await verifySignedTransactionAgainstPrepared({
      signedWireBytes: params.signedWireBytes,
      expectedUnsignedMessageB64: expectedMsgB64,
      expectedOwner: op.ownerId,
      expectedSubmittedSignature: params.submittedSignature,
    });
    const updated = this.coordinator.markLegSigned(operationId, leg, verified.signature);
    return {
      operation: updated,
      signature: verified.signature,
      wireBase64: verified.wireBase64,
    };
  }

  markSigned(operationId: string, txSignature: string): OperationRecord {
    return this.coordinator.markSigned(operationId, txSignature);
  }

  markLegSigned(
    operationId: string,
    leg: 'spot' | 'perp' | 'deposit' | 'withdraw' | 'recovery_spot',
    signature: string,
  ): OperationRecord {
    return this.coordinator.markLegSigned(operationId, leg, signature);
  }

  markLegSubmitted(
    operationId: string,
    leg: 'spot' | 'perp' | 'deposit' | 'withdraw' | 'recovery_spot',
    txLifecycle: OperationRecord['txLifecycle'],
  ): OperationRecord {
    return this.coordinator.markLegSubmitted(operationId, leg, txLifecycle);
  }

  recordLegReceipt(receipt: PersistedLegReceipt): OperationRecord {
    return this.coordinator.recordLegReceipt(receipt);
  }

  markOutcomeUnknown(operationId: string, errorCode: string): OperationRecord {
    return this.coordinator.markOutcomeUnknown(operationId, errorCode);
  }

  resolveUnresolvedOperation(
    operationId: string,
    params: {
      outcome: 'SUCCEEDED' | 'FAILED';
      recoveryReceipt?: PersistedLegReceipt;
      summaryCode?: string;
    },
  ): OperationRecord {
    return this.coordinator.resolveUnresolvedOperation(operationId, params);
  }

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
    return this.coordinator.reconcileTerminal(operationId, outcome, txLifecycle, evidence);
  }
}
