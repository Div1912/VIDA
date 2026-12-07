import {
  DomainConflictError,
  evaluateStrategyDecision,
  OperationCoordinator,
} from './coordinator.js';
import type {
  DecisionInput,
  OperationRecord,
  StrategyDecision,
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
  readonly accountRevision: number;
  readonly availableFreeQuoteAtomic: bigint;
  readonly authorityState: DecisionInput['authorityState'];
}

export interface ServiceActionRequest {
  readonly clientKey: string;
  readonly ownerId: string;
  readonly canonicalPayloadHash: string;
  readonly operationType: 'ENTER_PAIR' | 'EXIT_PAIR' | 'WITHDRAW';
  readonly routeCapabilityStatus: CapabilityStatus;
  readonly decisionInput: DecisionInput;
}

export interface OperationProjection {
  readonly httpStatus: 200 | 202 | 409 | 422;
  readonly businessStatus: StrategyDecision['status'] | 'CAPABILITY_UNPROVEN';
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
  if (op.txLifecycle === 'UNKNOWN' || op.lifecycle === 'RECONCILING') {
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
  if (op.txLifecycle === 'NOT_SUBMITTED' && op.txSignature) {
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
 * Normal application entry point for planning/decision -> operation authorization.
 * Blocked/abstaining decisions, unproven capabilities, and non-isolated SIMULATED
 * routes cannot authorize execution.
 */
export class StrategyApplicationService {
  private readonly executionContext: ExecutionContext;
  private readonly authoritativeAccounts = new Map<string, AuthoritativeAccountState>();

  constructor(
    private readonly coordinator = new OperationCoordinator(),
    options?: { executionContext?: ExecutionContext },
  ) {
    this.executionContext = options?.executionContext ?? 'LIVE_OR_TESTNET';
  }

  /**
   * Bind authoritative account state so caller-supplied balance/authority claims
   * cannot override server-verified account facts.
   */
  setAuthoritativeAccountState(accountId: string, state: AuthoritativeAccountState): void {
    this.authoritativeAccounts.set(accountId, state);
  }

  getReservedQuote(accountId: string): bigint {
    return this.coordinator.getReservedQuote(accountId);
  }

  submitAction(req: ServiceActionRequest): OperationProjection {
    const authSnapshot = this.authoritativeAccounts.get(req.decisionInput.accountId);
    const reserved = this.coordinator.getReservedQuote(req.decisionInput.accountId);
    const baseFree =
      authSnapshot?.availableFreeQuoteAtomic ?? req.decisionInput.availableFreeQuoteAtomic;
    const unreservedFree = baseFree > reserved ? baseFree - reserved : 0n;

    const effectiveDecisionInput: DecisionInput = {
      ...req.decisionInput,
      operationType: req.operationType,
      accountRevision: authSnapshot?.accountRevision ?? req.decisionInput.accountRevision,
      authorityState: authSnapshot?.authorityState ?? req.decisionInput.authorityState,
      availableFreeQuoteAtomic: unreservedFree,
    };

    const decision = evaluateStrategyDecision(effectiveDecisionInput);

    const isCapabilityAllowed =
      NON_SIMULATED_EXECUTABLE_CAPABILITIES.has(req.routeCapabilityStatus) ||
      (this.executionContext === 'ISOLATED_SIMULATION' &&
        req.routeCapabilityStatus === 'SIMULATED');

    if (!isCapabilityAllowed) {
      // If business decision already blocked/abstained (e.g. STALE or below funding threshold),
      // preserve HTTP 200 with submitted:false when capability is merely SIMULATED; otherwise 422.
      if (req.routeCapabilityStatus === 'SIMULATED' && decision.status !== 'ALLOW') {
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
          req.routeCapabilityStatus === 'SIMULATED'
            ? 'CAPABILITY_SIMULATED_NOT_LIVE'
            : `CAPABILITY_${req.routeCapabilityStatus}`,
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
        ownerId: req.ownerId,
        accountId: effectiveDecisionInput.accountId,
        operationType: req.operationType,
        canonicalPayloadHash: req.canonicalPayloadHash,
        reservedQuoteAtomic:
          req.operationType === 'EXIT_PAIR'
            ? 0n
            : effectiveDecisionInput.requestedNotionalQuoteAtomic,
        authoritativeAvailableQuoteAtomic: baseFree,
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

  markSigned(operationId: string, txSignature: string): OperationRecord {
    return this.coordinator.markSigned(operationId, txSignature);
  }

  markOutcomeUnknown(operationId: string, errorCode: string): OperationRecord {
    return this.coordinator.markOutcomeUnknown(operationId, errorCode);
  }

  reconcileTerminal(
    operationId: string,
    outcome: 'SUCCEEDED' | 'FAILED' | 'CANCELED',
    txLifecycle: OperationRecord['txLifecycle'],
    evidence?: { txSignature?: string },
  ): OperationRecord {
    return this.coordinator.reconcileTerminal(operationId, outcome, txLifecycle, evidence);
  }
}
