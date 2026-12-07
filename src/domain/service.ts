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

const EXECUTABLE_CAPABILITIES: ReadonlySet<CapabilityStatus> = new Set([
  'EXECUTED_TEST',
  'EXECUTED_LIVE',
  'SIMULATED',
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
 * Blocked/abstaining decisions or unproven capabilities cannot authorize execution.
 */
export class StrategyApplicationService {
  constructor(private readonly coordinator = new OperationCoordinator()) {}

  getReservedQuote(accountId: string): bigint {
    return this.coordinator.getReservedQuote(accountId);
  }

  submitAction(req: ServiceActionRequest): OperationProjection {
    const decision = evaluateStrategyDecision(req.decisionInput);

    if (!EXECUTABLE_CAPABILITIES.has(req.routeCapabilityStatus)) {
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
          `CAPABILITY_${req.routeCapabilityStatus}`,
          ...decision.reasonCodes,
        ],
      };
    }

    if (decision.status !== 'ALLOW') {
      // Deliberately return HTTP 200 with submitted:false and blocked/abstained business status
      // so UI must inspect businessStatus rather than assuming HTTP 200 means submitted.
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
        accountId: req.decisionInput.accountId,
        operationType: req.operationType,
        canonicalPayloadHash: req.canonicalPayloadHash,
        reservedQuoteAtomic: req.decisionInput.requestedNotionalQuoteAtomic,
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
            ? ['REQUEST_WALLET_SIGNATURE', 'CANCEL_OPERATION']
            : ['POLL_STATUS'],
        retryClassification: isUnknown ? 'RECONCILE_FIRST' : 'SAFE_SAME_IDENTITY',
        reasonCodes: [],
      };
    } catch (err) {
      if (err instanceof DomainConflictError && err.code === 'IDEMPOTENCY_PAYLOAD_MISMATCH') {
        return {
          httpStatus: 409,
          businessStatus: decision.status,
          submitted: false,
          uiLabel: 'BLOCKED',
          decision,
          operation: null,
          allowedNextActions: ['USE_NEW_CLIENT_KEY'],
          retryClassification: 'NEVER',
          reasonCodes: [err.code],
        };
      }
      throw err;
    }
  }

  markOutcomeUnknown(operationId: string, errorCode: string): OperationRecord {
    return this.coordinator.markOutcomeUnknown(operationId, errorCode);
  }

  reconcileTerminal(
    operationId: string,
    outcome: 'SUCCEEDED' | 'FAILED' | 'CANCELED',
    txLifecycle: OperationRecord['txLifecycle'],
  ): OperationRecord {
    return this.coordinator.reconcileTerminal(operationId, outcome, txLifecycle);
  }
}
