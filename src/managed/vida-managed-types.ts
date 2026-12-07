export type MandateMode = 'MANUAL' | 'SUGGEST' | 'DELEGATED';

export type ManagedReconciliationStatus =
  | 'CLEAN'
  | 'PAUSED_EXTERNAL_CHANGE'
  | 'PAUSED_OWNER'
  | 'STALE_DATA_BLOCKED'
  | 'RECOVERY_REQUIRED';

export type ManagedAuthorityHealth = 'ACTIVE' | 'PAUSED' | 'EXPIRED' | 'REVOKED';

export type ManagedKeeperActionKind =
  | 'IDLE'
  | 'HOLD'
  | 'ENTER_PAIR'
  | 'UNWIND_FOR_WITHDRAWAL'
  | 'RECONCILE_PAUSE'
  | 'BLOCKED_STALE_DATA'
  | 'BLOCKED_AUTHORITY';

export interface ManagedDecisionEvaluation {
  readonly action: ManagedKeeperActionKind;
  readonly reasonCode: string;
  readonly summary: string;
  readonly evaluatedNotionalUsdcAtomic: bigint;
  readonly expectedGrossCarryUsdcAtomic: bigint | null;
  readonly fundingRateStatus: 'UNAVAILABLE_IN_LOCAL_FIXTURE' | 'EXPLICIT_SCENARIO';
  readonly estimatedTakerFeesUsdcAtomic: bigint;
  readonly estimatedSlippageImpactUsdcAtomic: bigint;
  readonly estimatedNetworkFeeLamports: bigint;
  readonly estimatedTotalCostsUsdcAtomic: bigint;
  readonly expectedNetCarryUsdcAtomic: bigint | null;
  readonly evaluatedAtMs: number;
  readonly dataAgeMs: number;
}

export interface ManagedAccountRecord {
  readonly ownerAddress: string;
  readonly programId: string;
  readonly accountConfigPda: string;
  readonly custodyPda: string;
  readonly custodyTraderAccount: string;
  readonly mandateMode: MandateMode;
  readonly keeperAddress: string;
  readonly delegationExpiresAtSec: bigint;
  readonly paused: boolean;
  readonly policyVersion: number;
  readonly accountRevision: number;
  readonly nextAuthNonce: bigint;
  readonly maxNotionalQuoteAtomic: bigint;
  readonly maxSlippageBps: number;
  readonly minExpectedCarryHurdleAtomic: bigint;
  readonly ownerDepositedUsdcAtomic: bigint;
  readonly ownerDepositedFakeUsdcAtomic: bigint;
  readonly withdrawnToOwnerUsdcAtomic: bigint;
  readonly withdrawnToOwnerFakeUsdcAtomic: bigint;
  readonly externalCollateralDeltaAtomic: bigint;
  readonly contributedPerpCollateralAtomic: bigint;
  readonly spotCostBasisUsdcAtomic: bigint;
  readonly spotRealizedProceedsUsdcAtomic: bigint;
  readonly custodyUsdcAtomic: bigint;
  readonly custodyWsolLamports: bigint;
  readonly custodyWsolMarkValueUsdcAtomic: bigint;
  readonly custodyFakeUsdcAtomic: bigint;
  readonly phoenixCollateralAtomic: bigint;
  readonly phoenixSignedBaseLots: bigint;
  readonly realizedPerpPnlUsdcAtomic: bigint;
  readonly settledFundingUsdcAtomic: bigint | null;
  readonly feesPaidLamports: bigint;
  readonly realizedNetPnlUsdcAtomic: bigint;
  readonly fundingStatus: 'UNAVAILABLE_IN_LOCAL_FIXTURE';
  readonly reconciliationStatus: ManagedReconciliationStatus;
  readonly authorityHealth: ManagedAuthorityHealth;
  readonly lastObservedSlot: bigint;
  readonly onChainInitialized: boolean;
  readonly updatedAtMs: number;
}

export type ManagedOperationStatus =
  | 'PREPARED'
  | 'SUBMITTED'
  | 'UNKNOWN_OUTCOME'
  | 'CONFIRMED'
  | 'FAILED_NO_EFFECT'
  | 'CANCELLED_BY_OWNER_OVERRIDE';

export interface ManagedOperationRecord {
  readonly operationId: string;
  readonly idempotencyKey: string;
  readonly ownerAddress: string;
  readonly actorAddress: string;
  readonly actorRole: 'OWNER' | 'KEEPER';
  readonly actionKind: string;
  readonly authNonceUsed: bigint | null;
  readonly policyVersion: number;
  readonly accountRevision: number;
  readonly amountAtomic: bigint;
  readonly txSignature: string | null;
  readonly lastValidBlockHeight: bigint | null;
  readonly status: ManagedOperationStatus;
  readonly preCustodyUsdcAtomic: bigint;
  readonly preCustodyWsolLamports: bigint;
  readonly preCustodyFakeUsdcAtomic: bigint;
  readonly prePhoenixBaseLots: bigint;
  readonly prePhoenixCollateralAtomic: bigint;
  readonly reason: string;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export type ManagedWithdrawalStage =
  | 'REQUESTED'
  | 'UNWINDING_POSITIONS'
  | 'COOLDOWN_WAIT'
  | 'AVAILABLE_IN_CUSTODY'
  | 'OWNER_SUBMITTED'
  | 'CONFIRMED_PAID'
  | 'FAILED';

export interface ManagedWithdrawalRequest {
  readonly withdrawalId: string;
  readonly ownerAddress: string;
  readonly assetScope: 'FULL' | 'USDC_ONLY' | 'FAKE_USDC_ONLY';
  readonly requestedUsdcAtomic: bigint;
  readonly requestedFakeUsdcAtomic: bigint;
  readonly paidUsdcAtomic: bigint;
  readonly paidFakeUsdcAtomic: bigint;
  readonly stage: ManagedWithdrawalStage;
  readonly unwindOperationId: string | null;
  readonly cooldownReadySlot: bigint | null;
  readonly ownerPayoutSignature: string | null;
  readonly destinationAta: string;
  readonly statusReason: string;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export type ManagedEventKind =
  | 'ACCOUNT_CREATED'
  | 'OWNER_DEPOSIT'
  | 'MANDATE_UPDATED'
  | 'OWNER_PAUSED'
  | 'KEEPER_REVOKED'
  | 'KEEPER_ACTION_CONFIRMED'
  | 'KEEPER_HOLD_OR_IDLE'
  | 'EXTERNAL_DEPOSIT_RECONCILIATION'
  | 'RECONCILIATION_RECOVERY'
  | 'WITHDRAWAL_STAGE_CHANGED';

export interface ManagedEventRecord {
  readonly eventId: string;
  readonly ownerAddress: string;
  readonly kind: ManagedEventKind;
  readonly summary: string;
  readonly excludedFromPnl: boolean;
  readonly metadataJson: string;
  readonly createdAtMs: number;
}

export interface ManagedKeeperLease {
  readonly ownerAddress: string;
  readonly workerId: string;
  readonly leaseToken: string;
  readonly acquiredAtMs: number;
  readonly expiresAtMs: number;
}

export interface ManagedPreparedTxBinding {
  readonly txId: string;
  readonly ownerAddress: string;
  readonly actionKind:
    | 'INIT_ACCOUNT'
    | 'OWNER_DEPOSIT_SPL'
    | 'UPDATE_MANDATE'
    | 'SET_PAUSED'
    | 'REVOKE_KEEPER'
    | 'OWNER_RECOVERY_UNWIND'
    | 'PHOENIX_WITHDRAW_TO_CUSTODY'
    | 'OWNER_WITHDRAW_SPL';
  readonly programId: string;
  readonly expectedMessageBase64: string;
  readonly expectedTxHash: string;
  readonly lastValidBlockHeight: bigint;
  readonly metadataJson: string;
  readonly createdAtMs: number;
  readonly consumedAtMs: number | null;
}
