export type ProductMode = 'TRADE' | 'MANAGED';
export type ControlMode = 'MANUAL' | 'SUGGEST' | 'DELEGATED';
export type OwnershipMode = 'INDIVIDUAL';

export type RoundingMode = 'FLOOR' | 'CEIL' | 'TRUNC';

export interface AssetIdentity {
  readonly chain: 'solana' | 'hyperliquid';
  readonly canonicalId: string;
  readonly symbol: string;
  readonly decimals: number;
}

export interface ExactAmount {
  readonly atomic: bigint;
  readonly asset: AssetIdentity;
}

export type StrategyLifecycle =
  | 'PROPOSED'
  | 'FUNDING'
  | 'ENTERING'
  | 'OPEN'
  | 'ADJUSTING'
  | 'EXITING'
  | 'CLOSED'
  | 'ABORTED';

export type OperationLifecycle =
  | 'DRAFT'
  | 'AWAITING_AUTHORIZATION'
  | 'READY'
  | 'RUNNING'
  | 'WAITING_EXTERNAL'
  | 'RECONCILING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELED';

export type OrderLifecycle =
  | 'NOT_SUBMITTED'
  | 'SUBMITTED'
  | 'OPEN'
  | 'TERMINAL'
  | 'UNKNOWN';

export type TransactionLifecycle =
  | 'NOT_SUBMITTED'
  | 'SUBMITTED'
  | 'OBSERVED'
  | 'CONFIRMED'
  | 'FINALIZED'
  | 'FAILED'
  | 'EXPIRED'
  | 'UNKNOWN'
  | 'ORPHANED';

export type HedgePolicyState = 'WITHIN_POLICY' | 'OUTSIDE_POLICY' | 'UNKNOWN';
export type DataFreshness = 'CURRENT' | 'STALE' | 'GAPPED' | 'UNAVAILABLE';
export type AuthorityState =
  | 'UNPROVEN'
  | 'VALID'
  | 'EXPIRED'
  | 'REVOKED'
  | 'INSUFFICIENT';
export type AutomationState =
  | 'ENABLED'
  | 'PAUSED_OWNER'
  | 'PAUSED_RECONCILIATION'
  | 'PAUSED_INCIDENT';

export type WithdrawalStage =
  | 'REQUESTED'
  | 'RESERVED'
  | 'UNWINDING'
  | 'WAITING_SETTLEMENT'
  | 'WAITING_VENUE'
  | 'WAITING_TRANSFER'
  | 'PAYABLE'
  | 'PAID'
  | 'BLOCKED'
  | 'CANCELED';

export type DecisionStatus = 'ALLOW' | 'ABSTAIN' | 'BLOCKED';

export interface StrategyDecision {
  readonly status: DecisionStatus;
  readonly reasonCodes: readonly string[];
  readonly inputConstraintHash: string;
  readonly accountRevision: number;
  readonly policyVersion: number;
}

export interface StrategyPolicy {
  readonly policyVersion: number;
  readonly maxNotionalQuoteAtomic: bigint;
  readonly minExpectedFundingBps: bigint;
  readonly maxSlippageBps: bigint;
  readonly requireCurrentData: boolean;
}

export interface DecisionInput {
  readonly accountId: string;
  readonly accountRevision: number;
  readonly productMode: ProductMode;
  readonly controlMode: ControlMode;
  readonly operationType?: 'ENTER_PAIR' | 'EXIT_PAIR' | 'WITHDRAW';
  readonly dataFreshness: DataFreshness;
  readonly authorityState: AuthorityState;
  readonly automationState: AutomationState;
  readonly policy: StrategyPolicy;
  readonly requestedNotionalQuoteAtomic: bigint;
  readonly availableFreeQuoteAtomic: bigint;
  readonly expectedFundingBps: bigint;
  readonly requestedSlippageBps: bigint;
  readonly userInstructionText: string;
  readonly userPaused: boolean;
  readonly nowMs?: number;
  readonly quoteExpiresAtMs?: number;
}

export interface IntentSpec {
  readonly clientKey: string;
  readonly ownerId: string;
  readonly accountId: string;
  readonly operationType: 'ENTER_PAIR' | 'EXIT_PAIR' | 'WITHDRAW';
  readonly canonicalPayloadHash: string;
  readonly reservedQuoteAtomic: bigint;
  readonly authoritativeAvailableQuoteAtomic?: bigint;
}

export interface OperationRecord {
  readonly operationId: string;
  readonly idempotencyKey: string;
  readonly ownerId: string;
  readonly accountId: string;
  readonly operationType: IntentSpec['operationType'];
  readonly canonicalPayloadHash: string;
  readonly decisionHash: string;
  readonly accountRevision: number;
  readonly policyVersion: number;
  readonly reservedQuoteAtomic: bigint;
  lifecycle: OperationLifecycle;
  txLifecycle: TransactionLifecycle;
  spotTxLifecycle: TransactionLifecycle;
  perpTxLifecycle: TransactionLifecycle;
  spotOrderLifecycle: OrderLifecycle;
  perpOrderLifecycle: OrderLifecycle;
  txSignature?: string;
  spotTxSignature?: string;
  perpTxSignature?: string;
  lastErrorCode?: string;
}

export interface WithdrawalRecord {
  readonly withdrawalId: string;
  readonly operationId: string;
  readonly accountId: string;
  readonly destination: string;
  readonly mode: 'EXACT_NET' | 'ALL';
  readonly requestedQuoteAtomic: bigint;
  deliveredQuoteAtomic: bigint;
  stage: WithdrawalStage;
  blockedReason?: string;
  payoutTxSignature?: string;
}
