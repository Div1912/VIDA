export type ProductMode = 'TRADE' | 'MANAGED';
export type ControlMode = 'MANUAL' | 'SUGGEST' | 'DELEGATED';
export type OwnershipMode = 'INDIVIDUAL';
export type ExecutionEnvironment =
  | 'ISOLATED_SIMULATION'
  | 'LOCAL_SURFPOOL'
  | 'DEVNET_TEST'
  | 'MAINNET_LIVE';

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
  readonly environment?: ExecutionEnvironment;
  readonly routeId?: string;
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
  readonly quoteId?: string;
  readonly quoteExpiresAtMs?: number;
}

export type ExecutionFailureClassification =
  | 'WALLET_REJECTED_PRE_SUBMIT'
  | 'CONFIRMED_TX_FAILURE'
  | 'UNKNOWN_TX_OUTCOME'
  | 'PARTIAL_EXECUTION';

export type LegName = 'spot' | 'perp' | 'withdraw' | 'deposit' | 'recovery_spot';

export type LegAttemptStatus =
  | 'PREPARED'
  | 'SIGNED'
  | 'SUBMITTED'
  | 'CONFIRMED'
  | 'FAILED'
  | 'EXPIRED'
  | 'UNKNOWN'
  | 'REJECTED_PRE_SUBMIT';

export interface LegAttemptRecord {
  readonly operationId: string;
  readonly leg: LegName;
  readonly attemptNo: number;
  status: LegAttemptStatus;
  signature?: string;
  readonly messageBytesB64: string;
  readonly unsignedWireB64: string;
  readonly summaryJson?: string;
  readonly boundAmountAtomic: bigint;
  readonly quoteId?: string;
  readonly quoteExpiresAtMs?: number;
  readonly blockhash: string;
  readonly lastValidBlockHeight: bigint;
  readonly createdAtMs: number;
  updatedAtMs: number;
  errorCode?: string;
}

export interface PreparedActionBinding {
  readonly operationId: string;
  readonly leg: LegName;
  readonly attemptNo?: number;
  readonly ownerId: string;
  readonly accountId: string;
  readonly strategyId?: string;
  readonly environment: ExecutionEnvironment;
  readonly operationType: IntentSpec['operationType'];
  readonly actionType: string;
  readonly boundAmountAtomic: bigint;
  readonly minOutAmountAtomic?: bigint;
  readonly priceLimitTicks?: bigint;
  readonly assetMint: string;
  readonly quoteId?: string;
  readonly quoteExpiresAtMs?: number;
  readonly maxSlippageBps?: bigint;
  readonly policyVersion: number;
  readonly accountRevision: number;
  readonly messageBytesB64: string;
  readonly unsignedWireB64?: string;
  readonly summaryJson?: string;
  readonly blockhash: string;
  readonly lastValidBlockHeight: bigint;
  readonly preTraderSignedBaseLots?: bigint;
  readonly preTraderCollateralAtomic?: bigint;
  readonly preparedAtMs: number;
}

export interface IntentSpec {
  readonly clientKey: string;
  readonly ownerId: string;
  readonly accountId: string;
  readonly operationType: 'ENTER_PAIR' | 'EXIT_PAIR' | 'WITHDRAW';
  readonly strategyId?: string;
  readonly routeId?: string;
  readonly environment?: ExecutionEnvironment;
  readonly canonicalPayloadHash: string;
  readonly reservedQuoteAtomic: bigint;
  readonly boundAmountAtomic?: bigint;
  readonly authoritativeAvailableQuoteAtomic?: bigint;
  readonly quoteId?: string;
  readonly quoteExpiresAtMs?: number;
  readonly maxSlippageBps?: bigint;
  readonly targetCloseBaseLots?: bigint;
  readonly targetCloseSpotAtoms?: bigint;
  readonly requestedWithdrawMode?: 'EXACT_NET' | 'ALL';
  readonly approvedMinSpotOutAtomic?: bigint;
  readonly approvedPerpRefBidTicks?: bigint;
  readonly approvedPerpRefAskTicks?: bigint;
  readonly approvedPerpLimitTicks?: bigint;
}

export interface PersistedLegReceipt {
  readonly operationId: string;
  readonly leg: 'spot' | 'perp' | 'withdraw' | 'recovery_spot' | 'deposit';
  readonly signature: string;
  readonly slot: bigint;
  readonly feeLamports: bigint;
  readonly actualUsdcDeltaAtomic?: bigint;
  readonly actualSolDeltaLamports?: bigint;
  readonly rentLockedLamports?: bigint;
  readonly reconciledPerpLots?: bigint;
  readonly reconciledCollateralAtomic?: bigint;
  readonly verifiedAtMs: number;
  readonly rawSummary?: string;
}

export interface ReconciledSettlementBreakdown {
  readonly openingSpotUsdcAtomic: bigint;
  readonly plannedPerpCollateralAtomic: bigint;
  readonly openingPerpCollateralAtomic: bigint;
  readonly unrelatedVenueCollateralAtomic: bigint;
  readonly attributableRemainingCollateralAtomic: bigint;
  readonly cumulativeWithdrawnStrategyCollateralAtomic: bigint;
  readonly openingAllocationNote: string;
  readonly spotExitProceedsUsdcAtomic: bigint;
  readonly spotNetUsdcPnlAtomic: bigint;
  readonly perpCollateralBeforeAtomic: bigint;
  readonly perpCollateralAfterAtomic: bigint;
  readonly perpRealizedPnlAtomic: bigint;
  readonly settledFundingAtomic: bigint | null;
  readonly fundingCompleteness: 'COMPLETE' | 'INCOMPLETE_LOCAL_FIXTURE';
  readonly valuationCompleteness: 'COMPLETE' | 'INCOMPLETE_FUNDING_OR_VALUATION';
  readonly spotTxFeesLamports: bigint;
  readonly perpTxFeesLamports: bigint;
  readonly withdrawalTxFeesLamports: bigint;
  readonly netRentLockedLamports: bigint;
  readonly remainingSpotObligationAtoms: bigint;
  readonly remainingPerpObligationLots: bigint;
  readonly remainingWithdrawalObligationAtomic: bigint;
  readonly deliveredOwnerPayoutAtomic: bigint;
  readonly payoutAssetMint: string;
  readonly payoutTxSignature?: string;
}

export interface PersistedStrategyRecord {
  readonly strategyId: string;
  readonly accountId: string;
  readonly ownerId: string;
  readonly traderAccount?: string;
  readonly enterOperationId: string;
  readonly exitOperationId?: string;
  readonly spotMint: string;
  readonly baseMint: string;
  readonly perpCollateralMint: string;
  readonly lifecycle: StrategyLifecycle;
  readonly openingSpotUsdcAtomic: bigint;
  readonly plannedPerpCollateralAtomic: bigint;
  readonly contributedPerpCollateralAtomic: bigint;
  readonly perpDepositFakeUsdcAtomic: bigint;
  readonly unrelatedVenueCollateralBeforeAtomic: bigint;
  readonly withdrawnStrategyCollateralAtomic: bigint;
  readonly attributableRemainingCollateralAtomic: bigint;
  readonly realizedPerpPnlAtomic: bigint;
  readonly attributedSpotAtoms: bigint;
  readonly signedPerpBaseLots: bigint;
  readonly signedPerpBaseAtoms: bigint;
  readonly residualBaseAtoms: bigint;
  readonly hedgePolicyState: HedgePolicyState;
  readonly marginPolicyState: HedgePolicyState;
  readonly venueCollateralBeforeAtomic: bigint;
  readonly venueCollateralAfterAtomic: bigint;
  readonly spotEntryUsdcDeltaAtomic: bigint;
  readonly spotExitUsdcDeltaAtomic: bigint;
  readonly spotFeesLamports: bigint;
  readonly perpFeesLamports: bigint;
  readonly withdrawalFeesLamports?: bigint;
  readonly externalCollateralNetDeltaAtomic?: bigint;
  readonly lastReconciledTraderCollateralAtomic?: bigint;
  readonly lastReconciledPerpBaseLots?: bigint;
  readonly externalChangeStatus?:
    | 'NONE'
    | 'EXTERNAL_DEPOSIT_DETECTED'
    | 'EXTERNAL_WITHDRAWAL_DETECTED'
    | 'EXTERNAL_POSITION_CHANGE_DETECTED';
  readonly externalChangeNote?: string;
  readonly fundingSettledAtomic: bigint | null;
  readonly fundingCompleteness: 'COMPLETE' | 'INCOMPLETE_LOCAL_FIXTURE';
  readonly userInstructionText: string;
  readonly updatedAtMs: number;
}

export interface OperationRecord {
  readonly operationId: string;
  readonly idempotencyKey: string;
  readonly ownerId: string;
  readonly accountId: string;
  readonly strategyId?: string;
  readonly operationType: IntentSpec['operationType'];
  readonly routeId: string;
  readonly environment: ExecutionEnvironment;
  readonly canonicalPayloadHash: string;
  readonly decisionHash: string;
  readonly accountRevision: number;
  readonly policyVersion: number;
  readonly reservedQuoteAtomic: bigint;
  readonly boundAmountAtomic?: bigint;
  readonly targetCloseBaseLots?: bigint;
  readonly targetCloseSpotAtoms?: bigint;
  readonly requestedWithdrawMode?: 'EXACT_NET' | 'ALL';
  readonly quoteId?: string;
  readonly quoteExpiresAtMs?: number;
  readonly maxSlippageBps?: bigint;
  readonly approvedMinSpotOutAtomic?: bigint;
  readonly approvedPerpRefBidTicks?: bigint;
  readonly approvedPerpRefAskTicks?: bigint;
  readonly approvedPerpLimitTicks?: bigint;
  lifecycle: OperationLifecycle;
  txLifecycle: TransactionLifecycle;
  spotTxLifecycle: TransactionLifecycle;
  perpTxLifecycle: TransactionLifecycle;
  depositTxLifecycle?: TransactionLifecycle;
  withdrawTxLifecycle?: TransactionLifecycle;
  recoveryTxLifecycle?: TransactionLifecycle;
  spotOrderLifecycle: OrderLifecycle;
  perpOrderLifecycle: OrderLifecycle;
  preparedSpotMessageB64?: string;
  preparedPerpMessageB64?: string;
  preparedWithdrawMessageB64?: string;
  preparedDepositMessageB64?: string;
  preparedRecoveryMessageB64?: string;
  txSignature?: string;
  spotTxSignature?: string;
  perpTxSignature?: string;
  depositTxSignature?: string;
  withdrawTxSignature?: string;
  recoveryTxSignature?: string;
  spotReceiptVerified: boolean;
  perpReceiptVerified: boolean;
  hasUnresolvedEffects: boolean;
  failureClassification?: ExecutionFailureClassification;
  reconciledSpotAtoms?: bigint;
  reconciledPerpLots?: bigint;
  lastErrorCode?: string;
  readonly createdAtMs: number;
  updatedAtMs: number;
}

export interface WithdrawalRecord {
  readonly withdrawalId: string;
  readonly operationId: string;
  readonly strategyId?: string;
  readonly accountId: string;
  readonly destination: string;
  readonly assetMint?: string;
  readonly mode: 'EXACT_NET' | 'ALL';
  readonly requestedQuoteAtomic: bigint;
  deliveredQuoteAtomic: bigint;
  stage: WithdrawalStage;
  cooldownUnlockSlot?: bigint;
  blockedReason?: string;
  payoutTxSignature?: string;
  settlementBreakdown?: ReconciledSettlementBreakdown;
}
