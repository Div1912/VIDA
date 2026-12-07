import { createHash, randomUUID } from 'node:crypto';
import { address } from '@solana/kit';
import type { VidaSqliteStore } from '../persistence/sqlite-store.js';
import { describeManagedTrustModel, type ManagedTrustAndUpgradeModel } from './vida-managed-authority.js';
import { deriveVidaManagedAddresses } from './vida-managed-client.js';
import {
  type ManagedAccountRecord,
  type ManagedAuthorityHealth,
  type ManagedDecisionEvaluation,
  type ManagedOperationRecord,
  type ManagedWithdrawalRequest,
  type MandateMode,
} from './vida-managed-types.js';
import { SYSTEM_PROGRAM_ID } from './vida-program-constants.js';

export const DEFAULT_MANAGED_PROGRAM_ID = 'FAXEWvvgppcHEzfnsaWryVCwGLbmfwpu67iDqApG4BaR';
export const DEFAULT_MANAGED_DATA_MAX_AGE_MS = 60_000;
export const PHOENIX_COOLDOWN_SLOTS_MANAGED = 150n;

export class ManagedDomainError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly httpStatus = 409,
  ) {
    super(message);
    this.name = 'ManagedDomainError';
  }
}

export interface ManagedMarketInputs {
  readonly observedAtMs: number;
  readonly currentSlot: bigint;
  readonly evaluatedNotionalUsdcAtomic: bigint;
  /** Null when venue does not publish live historical/current funding settlement (Phoenix local fixture). */
  readonly expectedFundingCarryUsdcAtomic: bigint | null;
  readonly fundingRateStatus: 'UNAVAILABLE_IN_LOCAL_FIXTURE' | 'EXPLICIT_SCENARIO';
  readonly estimatedTakerFeesUsdcAtomic: bigint;
  readonly estimatedSlippageImpactUsdcAtomic: bigint;
  readonly estimatedNetworkFeeLamports: bigint;
  readonly solMarkPriceUsdcPerSol: number | null;
  readonly marketHealthy: boolean;
}

export interface ManagedOnChainSnapshot {
  readonly onChainNextAuthNonce: bigint;
  readonly paused: boolean;
  readonly keeperAddress: string;
  readonly delegationExpiresAtSec: bigint;
  readonly policyVersion: number;
  readonly accountRevision: number;
  readonly custodyUsdcAtomic: bigint;
  readonly custodyWsolLamports: bigint;
  readonly custodyFakeUsdcAtomic: bigint;
  readonly phoenixCollateralAtomic: bigint;
  readonly phoenixSignedBaseLots: bigint;
  readonly currentSlot: bigint;
  readonly solMarkPriceUsdcPerSol?: number | null;
}

export interface ManagedExecutorResult {
  readonly outcome: 'CONFIRMED' | 'UNKNOWN_TIMEOUT' | 'FAILED_NO_EFFECT';
  readonly txSignature: string | null;
  readonly lastValidBlockHeight?: bigint | null;
  readonly spotCostDeltaUsdcAtomic?: bigint;
  readonly spotProceedsDeltaUsdcAtomic?: bigint;
  readonly perpContributedDeltaAtomic?: bigint;
  readonly perpWithdrawnDeltaAtomic?: bigint;
  readonly feesPaidLamports?: bigint;
  readonly postChainSnapshot?: Partial<ManagedOnChainSnapshot>;
  readonly note: string;
}

export type ManagedTxVerificationStatus =
  | 'CONFIRMED_SUCCESS'
  | 'CONFIRMED_ERROR'
  | 'NOT_FOUND_BLOCKHASH_ACTIVE'
  | 'NOT_FOUND_BLOCKHASH_EXPIRED';

export interface ManagedNetPerformanceSummary {
  readonly ownerDepositedUsdcAtomic: bigint;
  readonly ownerDepositedFakeUsdcAtomic: bigint;
  readonly withdrawnToOwnerUsdcAtomic: bigint;
  readonly withdrawnToOwnerFakeUsdcAtomic: bigint;
  readonly externalCollateralExcludedAtomic: bigint;
  readonly currentCustodyUsdcAtomic: bigint;
  readonly currentCustodyWsolLamports: bigint;
  readonly currentCustodyWsolMarkValueUsdcAtomic: bigint;
  readonly currentCustodyFakeUsdcAtomic: bigint;
  readonly currentPhoenixCollateralAtomic: bigint;
  readonly spotCostBasisUsdcAtomic: bigint;
  readonly spotRealizedProceedsUsdcAtomic: bigint;
  readonly spotNetPnlUsdcAtomic: bigint;
  readonly realizedPerpPnlUsdcAtomic: bigint;
  readonly settledFundingUsdcAtomic: bigint | null;
  readonly feesPaidLamports: bigint;
  readonly feeCostEstimatedUsdcAtomic: bigint;
  readonly realizedNetPnlUsdcAtomic: bigint;
  readonly fundingStatus: 'UNAVAILABLE_IN_LOCAL_FIXTURE';
}

export function priceLamportsInUsdcAtomic(lamports: bigint, markPriceUsdPerSol: number | null | undefined): bigint {
  if (lamports <= 0n || !markPriceUsdPerSol || !Number.isFinite(markPriceUsdPerSol) || markPriceUsdPerSol <= 0) {
    return 0n;
  }
  const usdMicros = BigInt(Math.round(markPriceUsdPerSol * 1_000_000));
  return (lamports * usdMicros) / 1_000_000_000n;
}

export class VidaManagedService {
  constructor(
    private readonly store: VidaSqliteStore,
    private readonly defaultProgramId = DEFAULT_MANAGED_PROGRAM_ID,
  ) {}

  getTrustModel(
    environment: 'LOCAL_SURFPOOL' | 'DEPLOYED_DEVNET_BLOCKED' = 'LOCAL_SURFPOOL',
    programId = this.defaultProgramId,
  ): ManagedTrustAndUpgradeModel {
    return describeManagedTrustModel(address(programId), environment);
  }

  async createManagedAccount(params: {
    ownerAddress: string;
    keeperAddress?: string;
    mandateMode?: MandateMode;
    delegationExpiresAtSec?: bigint;
    maxNotionalQuoteAtomic?: bigint;
    maxSlippageBps?: number;
    minExpectedCarryHurdleAtomic?: bigint;
    programId?: string;
    onChainInitialized?: boolean;
    initTxSignature?: string;
    nowMs?: number;
  }): Promise<ManagedAccountRecord> {
    const nowMs = params.nowMs ?? Date.now();
    const existing = this.store.loadManagedAccount(params.ownerAddress);
    if (existing) {
      if (params.onChainInitialized && !existing.onChainInitialized) {
        const updated: ManagedAccountRecord = {
          ...existing,
          programId: params.programId ?? existing.programId,
          keeperAddress: params.keeperAddress ?? existing.keeperAddress,
          mandateMode: params.mandateMode ?? existing.mandateMode,
          delegationExpiresAtSec: params.delegationExpiresAtSec ?? existing.delegationExpiresAtSec,
          maxNotionalQuoteAtomic: params.maxNotionalQuoteAtomic ?? existing.maxNotionalQuoteAtomic,
          maxSlippageBps: params.maxSlippageBps ?? existing.maxSlippageBps,
          onChainInitialized: true,
          updatedAtMs: nowMs,
        };
        this.store.saveManagedAccount(updated);
        return updated;
      }
      return existing;
    }

    const programId = params.programId ?? this.defaultProgramId;
    const pdas = await deriveVidaManagedAddresses(address(programId), address(params.ownerAddress));
    const keeper = params.keeperAddress ?? SYSTEM_PROGRAM_ID;
    const expiresAt = params.delegationExpiresAtSec ?? 0n;
    const mode = params.mandateMode ?? 'MANUAL';
    const authorityHealth = computeAuthorityHealth({
      paused: false,
      keeperAddress: keeper,
      delegationExpiresAtSec: expiresAt,
      nowSec: BigInt(Math.floor(nowMs / 1000)),
    });

    const record: ManagedAccountRecord = {
      ownerAddress: params.ownerAddress,
      programId,
      accountConfigPda: pdas.accountConfigPda,
      custodyPda: pdas.custodyPda,
      custodyTraderAccount: pdas.traderPda,
      mandateMode: mode,
      keeperAddress: keeper,
      delegationExpiresAtSec: expiresAt,
      paused: false,
      policyVersion: 1,
      accountRevision: 1,
      nextAuthNonce: 1n,
      maxNotionalQuoteAtomic: params.maxNotionalQuoteAtomic ?? 25_000_000n,
      maxSlippageBps: params.maxSlippageBps ?? 150,
      minExpectedCarryHurdleAtomic: params.minExpectedCarryHurdleAtomic ?? 100_000n,
      ownerDepositedUsdcAtomic: 0n,
      ownerDepositedFakeUsdcAtomic: 0n,
      withdrawnToOwnerUsdcAtomic: 0n,
      withdrawnToOwnerFakeUsdcAtomic: 0n,
      externalCollateralDeltaAtomic: 0n,
      contributedPerpCollateralAtomic: 0n,
      spotCostBasisUsdcAtomic: 0n,
      spotRealizedProceedsUsdcAtomic: 0n,
      custodyUsdcAtomic: 0n,
      custodyWsolLamports: 0n,
      custodyWsolMarkValueUsdcAtomic: 0n,
      custodyFakeUsdcAtomic: 0n,
      phoenixCollateralAtomic: 0n,
      phoenixSignedBaseLots: 0n,
      realizedPerpPnlUsdcAtomic: 0n,
      settledFundingUsdcAtomic: null,
      feesPaidLamports: 0n,
      realizedNetPnlUsdcAtomic: 0n,
      fundingStatus: 'UNAVAILABLE_IN_LOCAL_FIXTURE',
      reconciliationStatus: 'CLEAN',
      authorityHealth,
      lastObservedSlot: 0n,
      onChainInitialized: params.onChainInitialized ?? false,
      updatedAtMs: nowMs,
    };

    this.store.runInTransaction(() => {
      this.store.saveManagedAccount(record);
      this.store.appendManagedEvent({
        eventId: `mev_acct_${record.ownerAddress}`,
        ownerAddress: record.ownerAddress,
        kind: 'ACCOUNT_CREATED',
        summary: `Initialized Custody PDA ${record.custodyPda} (${mode}, onChain=${record.onChainInitialized}${params.initTxSignature ? `, tx=${params.initTxSignature}` : ''})`,
        excludedFromPnl: true,
        metadataJson: JSON.stringify({
          accountConfigPda: record.accountConfigPda,
          mode,
          initTxSignature: params.initTxSignature ?? null,
        }),
        createdAtMs: nowMs,
      });
    });

    return record;
  }

  getManagedAccount(ownerAddress: string): ManagedAccountRecord | undefined {
    return this.store.loadManagedAccount(ownerAddress);
  }

  syncFromChainSnapshot(params: {
    ownerAddress: string;
    snapshot: ManagedOnChainSnapshot;
    nowMs?: number;
  }): ManagedAccountRecord {
    const nowMs = params.nowMs ?? Date.now();
    return this.store.runInTransaction(() => {
      const acct = this.requireAccount(params.ownerAddress);
      const s = params.snapshot;
      const wsolMarkVal = priceLamportsInUsdcAtomic(
        s.custodyWsolLamports,
        s.solMarkPriceUsdcPerSol ?? null,
      );
      const updated: ManagedAccountRecord = {
        ...acct,
        paused: s.paused,
        keeperAddress: s.keeperAddress,
        delegationExpiresAtSec: s.delegationExpiresAtSec,
        policyVersion: s.policyVersion,
        accountRevision: s.accountRevision,
        nextAuthNonce: s.onChainNextAuthNonce,
        custodyUsdcAtomic: s.custodyUsdcAtomic,
        custodyWsolLamports: s.custodyWsolLamports,
        custodyWsolMarkValueUsdcAtomic: wsolMarkVal,
        custodyFakeUsdcAtomic: s.custodyFakeUsdcAtomic,
        phoenixCollateralAtomic: s.phoenixCollateralAtomic,
        phoenixSignedBaseLots: s.phoenixSignedBaseLots,
        lastObservedSlot: s.currentSlot,
        onChainInitialized: true,
        authorityHealth: computeAuthorityHealth({
          paused: s.paused,
          keeperAddress: s.keeperAddress,
          delegationExpiresAtSec: s.delegationExpiresAtSec,
          nowSec: BigInt(Math.floor(nowMs / 1000)),
        }),
        updatedAtMs: nowMs,
      };
      this.store.saveManagedAccount(updated);
      return updated;
    });
  }

  recordOwnerDeposit(params: {
    ownerAddress: string;
    usdcAtomic: bigint;
    fakeUsdcAtomic: bigint;
    depositSignature: string;
    feeLamports?: bigint;
    postChainSnapshot?: Partial<ManagedOnChainSnapshot>;
    nowMs?: number;
  }): ManagedAccountRecord {
    if (
      params.usdcAtomic < 0n ||
      params.fakeUsdcAtomic < 0n ||
      (params.usdcAtomic === 0n && params.fakeUsdcAtomic === 0n)
    ) {
      throw new ManagedDomainError('INVALID_DEPOSIT_AMOUNT', 'Deposit amount must be positive', 400);
    }
    if (!params.depositSignature || params.depositSignature.trim().length < 8) {
      throw new ManagedDomainError(
        'MISSING_VERIFIED_DEPOSIT_SIGNATURE',
        'Verified Solana deposit transaction signature is required',
        400,
      );
    }
    const nowMs = params.nowMs ?? Date.now();
    return this.store.runInTransaction(() => {
      const acct = this.requireAccount(params.ownerAddress);
      const eventId = `mev_dep_${createHash('sha256').update(params.depositSignature).digest('hex').slice(0, 16)}`;
      const alreadyRecorded = this.store.loadManagedEvents(params.ownerAddress).some((e) => e.eventId === eventId);
      if (alreadyRecorded) {
        return acct;
      }

      const snap = params.postChainSnapshot;
      const updated: ManagedAccountRecord = {
        ...acct,
        ownerDepositedUsdcAtomic: acct.ownerDepositedUsdcAtomic + params.usdcAtomic,
        ownerDepositedFakeUsdcAtomic: acct.ownerDepositedFakeUsdcAtomic + params.fakeUsdcAtomic,
        custodyUsdcAtomic: snap?.custodyUsdcAtomic ?? acct.custodyUsdcAtomic + params.usdcAtomic,
        custodyFakeUsdcAtomic: snap?.custodyFakeUsdcAtomic ?? acct.custodyFakeUsdcAtomic + params.fakeUsdcAtomic,
        feesPaidLamports: acct.feesPaidLamports + (params.feeLamports ?? 0n),
        lastObservedSlot: snap?.currentSlot ?? acct.lastObservedSlot,
        updatedAtMs: nowMs,
      };
      this.store.saveManagedAccount(updated);
      this.store.appendManagedEvent({
        eventId,
        ownerAddress: acct.ownerAddress,
        kind: 'OWNER_DEPOSIT',
        summary: `Verified owner deposit ${params.usdcAtomic.toString()} USDC + ${params.fakeUsdcAtomic.toString()} fakeUsdc (${params.depositSignature}; excluded from Net PnL)`,
        excludedFromPnl: true,
        metadataJson: JSON.stringify({
          depositSignature: params.depositSignature,
          usdcAtomic: params.usdcAtomic.toString(),
          fakeUsdcAtomic: params.fakeUsdcAtomic.toString(),
        }),
        createdAtMs: nowMs,
      });
      return updated;
    });
  }

  applyOwnerControl(params: {
    ownerAddress: string;
    action: 'UPDATE_MANDATE' | 'PAUSE' | 'UNPAUSE' | 'REVOKE_KEEPER' | 'RESUME_AFTER_RECONCILE';
    mandateMode?: MandateMode;
    keeperAddress?: string;
    delegationExpiresAtSec?: bigint;
    maxNotionalQuoteAtomic?: bigint;
    maxSlippageBps?: number;
    minExpectedCarryHurdleAtomic?: bigint;
    txSignature?: string;
    postChainSnapshot?: Partial<ManagedOnChainSnapshot>;
    nowMs?: number;
  }): ManagedAccountRecord {
    const nowMs = params.nowMs ?? Date.now();
    return this.store.runInTransaction(() => {
      const acct = this.requireAccount(params.ownerAddress);
      const snap = params.postChainSnapshot;
      let next = {
        ...acct,
        lastObservedSlot: snap?.currentSlot ?? acct.lastObservedSlot,
        updatedAtMs: nowMs,
      };

      if (params.action === 'PAUSE') {
        next = {
          ...next,
          paused: snap?.paused ?? true,
          accountRevision: snap?.accountRevision ?? acct.accountRevision + 1,
          reconciliationStatus:
            acct.reconciliationStatus === 'PAUSED_EXTERNAL_CHANGE'
              ? 'PAUSED_EXTERNAL_CHANGE'
              : 'PAUSED_OWNER',
          authorityHealth: 'PAUSED',
        };
        this.cancelPreparedOperations(acct.ownerAddress, nowMs, 'Owner paused managed delegation');
        this.store.appendManagedEvent({
          eventId: `mev_pause_${nowMs}_${randomUUID().slice(0, 6)}`,
          ownerAddress: acct.ownerAddress,
          kind: 'OWNER_PAUSED',
          summary: `Owner paused keeper delegation (rev ${next.accountRevision}); open lots remain ${acct.phoenixSignedBaseLots.toString()}`,
          excludedFromPnl: true,
          metadataJson: JSON.stringify({
            openBaseLots: acct.phoenixSignedBaseLots.toString(),
            txSignature: params.txSignature ?? null,
          }),
          createdAtMs: nowMs,
        });
      } else if (params.action === 'REVOKE_KEEPER') {
        next = {
          ...next,
          keeperAddress: SYSTEM_PROGRAM_ID,
          delegationExpiresAtSec: 0n,
          mandateMode: 'MANUAL',
          accountRevision: snap?.accountRevision ?? acct.accountRevision + 1,
          authorityHealth: next.paused ? 'PAUSED' : 'REVOKED',
        };
        this.cancelPreparedOperations(acct.ownerAddress, nowMs, 'Owner revoked keeper delegation');
        this.store.appendManagedEvent({
          eventId: `mev_rev_${nowMs}_${randomUUID().slice(0, 6)}`,
          ownerAddress: acct.ownerAddress,
          kind: 'KEEPER_REVOKED',
          summary: `Keeper revoked immediately (rev ${next.accountRevision}); open positions (${acct.phoenixSignedBaseLots.toString()} lots) remain intact`,
          excludedFromPnl: true,
          metadataJson: JSON.stringify({
            openBaseLots: acct.phoenixSignedBaseLots.toString(),
            txSignature: params.txSignature ?? null,
          }),
          createdAtMs: nowMs,
        });
      } else if (params.action === 'UNPAUSE' || params.action === 'RESUME_AFTER_RECONCILE') {
        const hasPendingOps = this.store
          .loadManagedOperations(acct.ownerAddress)
          .some((op) => op.status === 'SUBMITTED' || op.status === 'UNKNOWN_OUTCOME');
        if (hasPendingOps) {
          throw new ManagedDomainError(
            'INFLIGHT_RECONCILIATION_REQUIRED',
            'Cannot resume while keeper operations have UNKNOWN or SUBMITTED outcomes',
            409,
          );
        }
        next = {
          ...next,
          paused: snap?.paused ?? false,
          reconciliationStatus: 'CLEAN',
          accountRevision: snap?.accountRevision ?? acct.accountRevision + 1,
          authorityHealth: computeAuthorityHealth({
            paused: snap?.paused ?? false,
            keeperAddress: snap?.keeperAddress ?? acct.keeperAddress,
            delegationExpiresAtSec: snap?.delegationExpiresAtSec ?? acct.delegationExpiresAtSec,
            nowSec: BigInt(Math.floor(nowMs / 1000)),
          }),
        };
        this.store.appendManagedEvent({
          eventId: `mev_res_${nowMs}_${randomUUID().slice(0, 6)}`,
          ownerAddress: acct.ownerAddress,
          kind: 'RECONCILIATION_RECOVERY',
          summary: `Owner cleared pause/reconciliation flag (rev ${next.accountRevision})`,
          excludedFromPnl: true,
          metadataJson: JSON.stringify({
            accountRevision: next.accountRevision,
            txSignature: params.txSignature ?? null,
          }),
          createdAtMs: nowMs,
        });
      } else {
        const newMode = params.mandateMode ?? acct.mandateMode;
        const newKeeper = snap?.keeperAddress ?? params.keeperAddress ?? acct.keeperAddress;
        const newExpiry = snap?.delegationExpiresAtSec ?? params.delegationExpiresAtSec ?? acct.delegationExpiresAtSec;
        const newMaxNotional = params.maxNotionalQuoteAtomic ?? acct.maxNotionalQuoteAtomic;
        const newMaxSlippage = params.maxSlippageBps ?? acct.maxSlippageBps;
        const newHurdle = params.minExpectedCarryHurdleAtomic ?? acct.minExpectedCarryHurdleAtomic;
        next = {
          ...next,
          mandateMode: newMode,
          keeperAddress: newKeeper,
          delegationExpiresAtSec: newExpiry,
          maxNotionalQuoteAtomic: newMaxNotional,
          maxSlippageBps: newMaxSlippage,
          minExpectedCarryHurdleAtomic: newHurdle,
          policyVersion: snap?.policyVersion ?? acct.policyVersion + 1,
          accountRevision: snap?.accountRevision ?? acct.accountRevision + 1,
          authorityHealth: computeAuthorityHealth({
            paused: next.paused,
            keeperAddress: newKeeper,
            delegationExpiresAtSec: newExpiry,
            nowSec: BigInt(Math.floor(nowMs / 1000)),
          }),
        };
        this.store.appendManagedEvent({
          eventId: `mev_mand_${nowMs}_${randomUUID().slice(0, 6)}`,
          ownerAddress: acct.ownerAddress,
          kind: 'MANDATE_UPDATED',
          summary: `Updated mandate (${newMode}, policy v${next.policyVersion}, max $${(Number(newMaxNotional) / 1e6).toFixed(2)}, ${newMaxSlippage} bps)`,
          excludedFromPnl: true,
          metadataJson: JSON.stringify({
            policyVersion: next.policyVersion,
            mode: newMode,
            txSignature: params.txSignature ?? null,
          }),
          createdAtMs: nowMs,
        });
      }

      this.store.saveManagedAccount(next);
      return next;
    });
  }

  detectExternalChange(params: {
    ownerAddress: string;
    observedCustodyUsdcAtomic: bigint;
    observedCustodyFakeUsdcAtomic: bigint;
    observedPhoenixCollateralAtomic: bigint;
    nowMs?: number;
  }): { account: ManagedAccountRecord; externalDeltaDetected: boolean; deltaAtomic: bigint } {
    const nowMs = params.nowMs ?? Date.now();
    return this.store.runInTransaction(() => {
      const acct = this.requireAccount(params.ownerAddress);
      const expectedTotal =
        acct.custodyUsdcAtomic + acct.custodyFakeUsdcAtomic + acct.phoenixCollateralAtomic;
      const observedTotal =
        params.observedCustodyUsdcAtomic +
        params.observedCustodyFakeUsdcAtomic +
        params.observedPhoenixCollateralAtomic;
      const deltaAtomic = observedTotal - expectedTotal;

      if (deltaAtomic === 0n) {
        return { account: acct, externalDeltaDetected: false, deltaAtomic: 0n };
      }

      const updated: ManagedAccountRecord = {
        ...acct,
        paused: true,
        accountRevision: acct.accountRevision + 1,
        authorityHealth: 'PAUSED',
        reconciliationStatus: 'PAUSED_EXTERNAL_CHANGE',
        externalCollateralDeltaAtomic: acct.externalCollateralDeltaAtomic + deltaAtomic,
        custodyUsdcAtomic: params.observedCustodyUsdcAtomic,
        custodyFakeUsdcAtomic: params.observedCustodyFakeUsdcAtomic,
        phoenixCollateralAtomic: params.observedPhoenixCollateralAtomic,
        updatedAtMs: nowMs,
      };
      this.cancelPreparedOperations(
        acct.ownerAddress,
        nowMs,
        `Out-of-band balance delta detected (${deltaAtomic.toString()} atomic)`,
      );
      this.store.saveManagedAccount(updated);
      this.store.appendManagedEvent({
        eventId: `mev_ext_${nowMs}_${randomUUID().slice(0, 6)}`,
        ownerAddress: acct.ownerAddress,
        kind: 'EXTERNAL_DEPOSIT_RECONCILIATION',
        summary: `External balance change ${deltaAtomic.toString()} atomic detected; keeper auto-paused & delta excluded from Net PnL`,
        excludedFromPnl: true,
        metadataJson: JSON.stringify({ deltaAtomic: deltaAtomic.toString() }),
        createdAtMs: nowMs,
      });

      return { account: updated, externalDeltaDetected: true, deltaAtomic };
    });
  }

  evaluateManagedDecision(
    acct: ManagedAccountRecord,
    market: ManagedMarketInputs | null | undefined,
    nowMs = Date.now(),
  ): ManagedDecisionEvaluation {
    if (!market || !market.marketHealthy) {
      return {
        action: 'BLOCKED_STALE_DATA',
        reasonCode: 'MISSING_OR_UNHEALTHY_MARKET_DATA',
        summary: 'Market data unavailable or unhealthy; fail-closed hold/block with zero new orders.',
        evaluatedNotionalUsdcAtomic: 0n,
        expectedGrossCarryUsdcAtomic: null,
        fundingRateStatus: 'UNAVAILABLE_IN_LOCAL_FIXTURE',
        estimatedTakerFeesUsdcAtomic: 0n,
        estimatedSlippageImpactUsdcAtomic: 0n,
        estimatedNetworkFeeLamports: 0n,
        estimatedTotalCostsUsdcAtomic: 0n,
        expectedNetCarryUsdcAtomic: null,
        evaluatedAtMs: nowMs,
        dataAgeMs: -1,
      };
    }

    const networkFeeUsd = priceLamportsInUsdcAtomic(
      market.estimatedNetworkFeeLamports,
      market.solMarkPriceUsdcPerSol,
    );
    const totalCosts =
      market.estimatedTakerFeesUsdcAtomic + market.estimatedSlippageImpactUsdcAtomic + networkFeeUsd;
    const netCarry =
      market.expectedFundingCarryUsdcAtomic !== null
        ? market.expectedFundingCarryUsdcAtomic - totalCosts
        : null;

    const baseEval = {
      evaluatedNotionalUsdcAtomic: market.evaluatedNotionalUsdcAtomic,
      expectedGrossCarryUsdcAtomic: market.expectedFundingCarryUsdcAtomic,
      fundingRateStatus: market.fundingRateStatus,
      estimatedTakerFeesUsdcAtomic: market.estimatedTakerFeesUsdcAtomic,
      estimatedSlippageImpactUsdcAtomic: market.estimatedSlippageImpactUsdcAtomic,
      estimatedNetworkFeeLamports: market.estimatedNetworkFeeLamports,
      estimatedTotalCostsUsdcAtomic: totalCosts,
      expectedNetCarryUsdcAtomic: netCarry,
      evaluatedAtMs: nowMs,
    };

    const dataAgeMs = Math.max(0, nowMs - market.observedAtMs);
    if (dataAgeMs > DEFAULT_MANAGED_DATA_MAX_AGE_MS) {
      return {
        ...baseEval,
        action: 'BLOCKED_STALE_DATA',
        reasonCode: 'STALE_MARKET_SNAPSHOT',
        summary: `Market snapshot age (${dataAgeMs}ms) exceeds freshness bound (${DEFAULT_MANAGED_DATA_MAX_AGE_MS}ms).`,
        dataAgeMs,
      };
    }

    if (acct.reconciliationStatus === 'PAUSED_EXTERNAL_CHANGE') {
      return {
        ...baseEval,
        action: 'RECONCILE_PAUSE',
        reasonCode: 'PAUSED_EXTERNAL_CHANGE',
        summary: 'External deposit/drift detected; automation paused until owner reconciles & resumes.',
        dataAgeMs,
      };
    }

    const nowSec = BigInt(Math.floor(nowMs / 1000));
    const health = computeAuthorityHealth({
      paused: acct.paused,
      keeperAddress: acct.keeperAddress,
      delegationExpiresAtSec: acct.delegationExpiresAtSec,
      nowSec,
    });
    if (health !== 'ACTIVE') {
      return {
        ...baseEval,
        action: 'BLOCKED_AUTHORITY',
        reasonCode: `AUTHORITY_${health}`,
        summary: `Keeper delegation is ${health}; open positions (${acct.phoenixSignedBaseLots.toString()} lots) remain visible for owner recovery.`,
        dataAgeMs,
      };
    }

    const pendingWithdrawals = this.store
      .loadManagedWithdrawals(acct.ownerAddress)
      .filter((w) => w.stage === 'REQUESTED' || w.stage === 'UNWINDING_POSITIONS');

    if (pendingWithdrawals.length > 0 && (acct.phoenixSignedBaseLots !== 0n || acct.custodyWsolLamports > 0n)) {
      return {
        ...baseEval,
        action: 'UNWIND_FOR_WITHDRAWAL',
        reasonCode: 'WITHDRAWAL_UNWIND_PRIORITY',
        summary: `Unwinding open position (${acct.phoenixSignedBaseLots.toString()} lots) for pending owner withdrawal ${pendingWithdrawals[0].withdrawalId}.`,
        dataAgeMs,
      };
    }

    if (acct.phoenixSignedBaseLots !== 0n) {
      return {
        ...baseEval,
        action: 'HOLD',
        reasonCode: 'HEDGED_POSITION_HOLD',
        summary: `Holding hedged short (${acct.phoenixSignedBaseLots.toString()} lots); avoiding unnecessary turnover costs.`,
        dataAgeMs,
      };
    }

    if (acct.mandateMode !== 'DELEGATED') {
      return {
        ...baseEval,
        action: 'IDLE',
        reasonCode: `MANDATE_${acct.mandateMode}_REQUIRES_OWNER`,
        summary: `Mandate is ${acct.mandateMode}; keeper stays IDLE until owner switches to DELEGATED or executes manually.`,
        dataAgeMs,
      };
    }

    if (acct.custodyUsdcAtomic <= 0n || acct.custodyFakeUsdcAtomic <= 0n) {
      return {
        ...baseEval,
        action: 'IDLE',
        reasonCode: 'INSUFFICIENT_CUSTODY_CAPITAL',
        summary: 'Custody PDA lacks paired USDC + fakeUsdc balances; remaining safely IDLE.',
        dataAgeMs,
      };
    }

    if (netCarry === null) {
      return {
        ...baseEval,
        action: 'IDLE',
        reasonCode: 'FUNDING_RATE_UNAVAILABLE_IN_LOCAL_FIXTURE',
        summary: `Funding carry unavailable in local fixture (round-trip costs est $${(Number(totalCosts) / 1e6).toFixed(4)}); remaining IDLE unless explicit carry scenario clears hurdle.`,
        dataAgeMs,
      };
    }

    if (netCarry <= acct.minExpectedCarryHurdleAtomic) {
      return {
        ...baseEval,
        action: 'IDLE',
        reasonCode: 'NET_CARRY_BELOW_HURDLE',
        summary: `Expected net carry (${netCarry.toString()}) <= hurdle (${acct.minExpectedCarryHurdleAtomic.toString()}); holding cash IDLE instead of trading unprofitably.`,
        dataAgeMs,
      };
    }

    return {
      ...baseEval,
      action: 'ENTER_PAIR',
      reasonCode: 'POSITIVE_NET_CARRY_WITHIN_POLICY',
      summary: `Expected net carry (${netCarry.toString()}) clears actual size-aware costs (${totalCosts.toString()}) & hurdle; authorized within policy cap.`,
      dataAgeMs,
    };
  }

  async runKeeperCycle(params: {
    ownerAddress: string;
    workerId: string;
    idempotencyKey: string;
    market: ManagedMarketInputs | null;
    nowMs?: number;
    executor?: (op: ManagedOperationRecord, acct: ManagedAccountRecord) => Promise<ManagedExecutorResult>;
  }): Promise<{
    decision: ManagedDecisionEvaluation;
    executed: boolean;
    operation?: ManagedOperationRecord;
    account: ManagedAccountRecord;
  }> {
    const nowMs = params.nowMs ?? Date.now();
    const leaseToken = randomUUID();
    const lease = this.store.tryAcquireManagedLease(params.ownerAddress, params.workerId, leaseToken, 30_000, nowMs);
    if (!lease) {
      throw new ManagedDomainError(
        'KEEPER_LEASE_CONTENTION',
        `Another worker currently holds the keeper lease for ${params.ownerAddress}`,
        409,
      );
    }

    try {
      const existingByIdem = this.store.loadManagedOperationByIdempotencyKey(
        params.ownerAddress,
        params.idempotencyKey,
      );
      if (existingByIdem) {
        const acct = this.requireAccount(params.ownerAddress);
        const decision = this.evaluateManagedDecision(acct, params.market, nowMs);
        return {
          decision,
          executed: false,
          operation: existingByIdem,
          account: acct,
        };
      }

      const unresolved = this.store
        .loadManagedOperations(params.ownerAddress)
        .filter((o) => o.status === 'SUBMITTED' || o.status === 'UNKNOWN_OUTCOME');
      if (unresolved.length > 0) {
        throw new ManagedDomainError(
          'RECONCILIATION_REQUIRED_BEFORE_NEW_ACTION',
          `Operation ${unresolved[0].operationId} is ${unresolved[0].status}; must independently reconcile tx receipt/expiry before new keeper actions`,
          409,
        );
      }

      const acct = this.requireAccount(params.ownerAddress);
      const decision = this.evaluateManagedDecision(acct, params.market, nowMs);

      if (decision.action !== 'ENTER_PAIR' && decision.action !== 'UNWIND_FOR_WITHDRAWAL') {
        this.store.appendManagedEvent({
          eventId: `mev_eval_${nowMs}_${randomUUID().slice(0, 6)}`,
          ownerAddress: acct.ownerAddress,
          kind: 'KEEPER_HOLD_OR_IDLE',
          summary: `${decision.action}: ${decision.summary}`,
          excludedFromPnl: true,
          metadataJson: JSON.stringify({ reasonCode: decision.reasonCode }),
          createdAtMs: nowMs,
        });
        return { decision, executed: false, account: acct };
      }

      const amountAtomic =
        acct.custodyUsdcAtomic > acct.maxNotionalQuoteAtomic
          ? acct.maxNotionalQuoteAtomic
          : acct.custodyUsdcAtomic;

      const opId = `mop_${createHash('sha256').update(`${params.ownerAddress}:${params.idempotencyKey}`).digest('hex').slice(0, 12)}`;
      const preparedOp: ManagedOperationRecord = {
        operationId: opId,
        idempotencyKey: params.idempotencyKey,
        ownerAddress: acct.ownerAddress,
        actorAddress: acct.keeperAddress,
        actorRole: 'KEEPER',
        actionKind: decision.action,
        authNonceUsed: acct.nextAuthNonce,
        policyVersion: acct.policyVersion,
        accountRevision: acct.accountRevision,
        amountAtomic,
        txSignature: null,
        lastValidBlockHeight: null,
        status: 'PREPARED',
        preCustodyUsdcAtomic: acct.custodyUsdcAtomic,
        preCustodyWsolLamports: acct.custodyWsolLamports,
        preCustodyFakeUsdcAtomic: acct.custodyFakeUsdcAtomic,
        prePhoenixBaseLots: acct.phoenixSignedBaseLots,
        prePhoenixCollateralAtomic: acct.phoenixCollateralAtomic,
        reason: decision.summary,
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
      };
      this.store.saveManagedOperation(preparedOp);

      if (!params.executor) {
        return { decision, executed: false, operation: preparedOp, account: acct };
      }

      const submittedOp: ManagedOperationRecord = {
        ...preparedOp,
        status: 'SUBMITTED',
        updatedAtMs: Date.now(),
      };
      this.store.saveManagedOperation(submittedOp);

      const execResult = await params.executor(submittedOp, acct);
      const settledAt = Date.now();

      return this.store.runInTransaction(() => {
        const latestAcct = this.requireAccount(params.ownerAddress);
        const currentOp = this.store
          .loadManagedOperations(params.ownerAddress)
          .find((o) => o.operationId === opId);

        if (execResult.outcome === 'UNKNOWN_TIMEOUT') {
          const unknownOp: ManagedOperationRecord = {
            ...(currentOp ?? submittedOp),
            txSignature: execResult.txSignature,
            lastValidBlockHeight: execResult.lastValidBlockHeight ?? null,
            status: 'UNKNOWN_OUTCOME',
            reason: execResult.note,
            updatedAtMs: settledAt,
          };
          this.store.saveManagedOperation(unknownOp);
          return { decision, executed: false, operation: unknownOp, account: latestAcct };
        }

        if (execResult.outcome === 'FAILED_NO_EFFECT') {
          const failedOp: ManagedOperationRecord = {
            ...(currentOp ?? submittedOp),
            txSignature: execResult.txSignature,
            lastValidBlockHeight: execResult.lastValidBlockHeight ?? null,
            status: 'FAILED_NO_EFFECT',
            reason: execResult.note,
            updatedAtMs: settledAt,
          };
          this.store.saveManagedOperation(failedOp);
          return { decision, executed: false, operation: failedOp, account: latestAcct };
        }

        const snap = execResult.postChainSnapshot ?? {};
        const confirmedOp: ManagedOperationRecord = {
          ...(currentOp ?? submittedOp),
          txSignature: execResult.txSignature,
          lastValidBlockHeight: execResult.lastValidBlockHeight ?? null,
          status: 'CONFIRMED',
          reason: execResult.note,
          updatedAtMs: settledAt,
        };
        const nextWsol = snap.custodyWsolLamports ?? latestAcct.custodyWsolLamports;
        const wsolMark = priceLamportsInUsdcAtomic(
          nextWsol,
          snap.solMarkPriceUsdcPerSol ?? params.market?.solMarkPriceUsdcPerSol ?? null,
        );
        const nextPhoenixCollateral = snap.phoenixCollateralAtomic ?? latestAcct.phoenixCollateralAtomic;
        const nextContributedPerp =
          latestAcct.contributedPerpCollateralAtomic +
          (execResult.perpContributedDeltaAtomic ?? 0n) -
          (execResult.perpWithdrawnDeltaAtomic ?? 0n);

        const nextAcct: ManagedAccountRecord = {
          ...latestAcct,
          nextAuthNonce: snap.onChainNextAuthNonce ?? latestAcct.nextAuthNonce + 1n,
          custodyUsdcAtomic: snap.custodyUsdcAtomic ?? latestAcct.custodyUsdcAtomic,
          custodyWsolLamports: nextWsol,
          custodyWsolMarkValueUsdcAtomic: wsolMark,
          custodyFakeUsdcAtomic: snap.custodyFakeUsdcAtomic ?? latestAcct.custodyFakeUsdcAtomic,
          phoenixCollateralAtomic: nextPhoenixCollateral,
          phoenixSignedBaseLots: snap.phoenixSignedBaseLots ?? latestAcct.phoenixSignedBaseLots,
          contributedPerpCollateralAtomic: nextContributedPerp,
          spotCostBasisUsdcAtomic:
            latestAcct.spotCostBasisUsdcAtomic + (execResult.spotCostDeltaUsdcAtomic ?? 0n),
          spotRealizedProceedsUsdcAtomic:
            latestAcct.spotRealizedProceedsUsdcAtomic + (execResult.spotProceedsDeltaUsdcAtomic ?? 0n),
          feesPaidLamports: latestAcct.feesPaidLamports + (execResult.feesPaidLamports ?? 0n),
          realizedPerpPnlUsdcAtomic:
            execResult.perpWithdrawnDeltaAtomic && execResult.perpWithdrawnDeltaAtomic > 0n
              ? nextPhoenixCollateral - (nextContributedPerp > 0n ? nextContributedPerp : 0n)
              : latestAcct.realizedPerpPnlUsdcAtomic,
          lastObservedSlot: snap.currentSlot ?? latestAcct.lastObservedSlot,
          updatedAtMs: settledAt,
        };
        this.store.saveManagedOperation(confirmedOp);
        this.store.saveManagedAccount(nextAcct);
        this.store.appendManagedEvent({
          eventId: `mev_kconf_${opId}`,
          ownerAddress: nextAcct.ownerAddress,
          kind: 'KEEPER_ACTION_CONFIRMED',
          summary: `Keeper ${decision.action} confirmed (${execResult.txSignature ?? 'no-sig'})`,
          excludedFromPnl: false,
          metadataJson: JSON.stringify({
            operationId: opId,
            txSignature: execResult.txSignature,
            nextAuthNonce: nextAcct.nextAuthNonce.toString(),
          }),
          createdAtMs: settledAt,
        });
        return { decision, executed: true, operation: confirmedOp, account: nextAcct };
      });
    } finally {
      this.store.releaseManagedLease(params.ownerAddress, leaseToken);
    }
  }

  /**
   * Resolves pending/unknown keeper operations strictly using explicit tx verification
   * status (`txStatusBySignature`), NEVER assuming failure or confirmation solely from nonces.
   * Preserves `UNKNOWN_OUTCOME` when status is absent or `NOT_FOUND_BLOCKHASH_ACTIVE`.
   */
  reconcileInflightOperations(params: {
    ownerAddress: string;
    chainSnapshot: ManagedOnChainSnapshot;
    txStatusBySignature: ReadonlyMap<string, ManagedTxVerificationStatus>;
    nowMs?: number;
  }): { account: ManagedAccountRecord; reconciledCount: number; stillUnknownCount: number } {
    const nowMs = params.nowMs ?? Date.now();
    return this.store.runInTransaction(() => {
      let acct = this.requireAccount(params.ownerAddress);
      const ops = this.store.loadManagedOperations(params.ownerAddress);
      let reconciledCount = 0;
      let stillUnknownCount = 0;

      for (const op of ops) {
        if (op.status !== 'SUBMITTED' && op.status !== 'UNKNOWN_OUTCOME') {
          continue;
        }
        const txStatus = op.txSignature ? params.txStatusBySignature.get(op.txSignature) : undefined;
        if (!txStatus || txStatus === 'NOT_FOUND_BLOCKHASH_ACTIVE') {
          stillUnknownCount += 1;
          continue;
        }

        if (txStatus === 'CONFIRMED_SUCCESS') {
          this.store.saveManagedOperation({
            ...op,
            status: 'CONFIRMED',
            reason: `Independently reconciled confirmed tx ${op.txSignature}`,
            updatedAtMs: nowMs,
          });
          reconciledCount += 1;
          continue;
        }

        // Confirmed on-chain failure OR expired blockhash with unchanged nonce/state
        if (
          txStatus === 'CONFIRMED_ERROR' ||
          (txStatus === 'NOT_FOUND_BLOCKHASH_EXPIRED' &&
            op.authNonceUsed !== null &&
            params.chainSnapshot.onChainNextAuthNonce <= op.authNonceUsed &&
            params.chainSnapshot.phoenixSignedBaseLots === op.prePhoenixBaseLots &&
            params.chainSnapshot.custodyUsdcAtomic === op.preCustodyUsdcAtomic)
        ) {
          this.store.saveManagedOperation({
            ...op,
            status: 'FAILED_NO_EFFECT',
            reason: `Independently verified ${txStatus} with no economic effect; safe for fresh intent`,
            updatedAtMs: nowMs,
          });
          reconciledCount += 1;
        } else {
          // Diverged state or nonce despite expired hash -> remain UNKNOWN until operator/tx lookup clarifies
          stillUnknownCount += 1;
        }
      }

      const wsolMark = priceLamportsInUsdcAtomic(
        params.chainSnapshot.custodyWsolLamports,
        params.chainSnapshot.solMarkPriceUsdcPerSol ?? null,
      );
      acct = {
        ...acct,
        paused: params.chainSnapshot.paused,
        keeperAddress: params.chainSnapshot.keeperAddress,
        delegationExpiresAtSec: params.chainSnapshot.delegationExpiresAtSec,
        policyVersion: params.chainSnapshot.policyVersion,
        accountRevision: params.chainSnapshot.accountRevision,
        nextAuthNonce: params.chainSnapshot.onChainNextAuthNonce,
        custodyUsdcAtomic: params.chainSnapshot.custodyUsdcAtomic,
        custodyWsolLamports: params.chainSnapshot.custodyWsolLamports,
        custodyWsolMarkValueUsdcAtomic: wsolMark,
        custodyFakeUsdcAtomic: params.chainSnapshot.custodyFakeUsdcAtomic,
        phoenixCollateralAtomic: params.chainSnapshot.phoenixCollateralAtomic,
        phoenixSignedBaseLots: params.chainSnapshot.phoenixSignedBaseLots,
        lastObservedSlot: params.chainSnapshot.currentSlot,
        authorityHealth: computeAuthorityHealth({
          paused: params.chainSnapshot.paused,
          keeperAddress: params.chainSnapshot.keeperAddress,
          delegationExpiresAtSec: params.chainSnapshot.delegationExpiresAtSec,
          nowSec: BigInt(Math.floor(nowMs / 1000)),
        }),
        updatedAtMs: nowMs,
      };
      this.store.saveManagedAccount(acct);
      if (reconciledCount > 0) {
        this.store.appendManagedEvent({
          eventId: `mev_rec_${nowMs}_${randomUUID().slice(0, 6)}`,
          ownerAddress: acct.ownerAddress,
          kind: 'RECONCILIATION_RECOVERY',
          summary: `Reconciled ${reconciledCount} operation(s), ${stillUnknownCount} still unknown; synced nonce=${acct.nextAuthNonce.toString()}`,
          excludedFromPnl: true,
          metadataJson: JSON.stringify({ reconciledCount, stillUnknownCount, nonce: acct.nextAuthNonce.toString() }),
          createdAtMs: nowMs,
        });
      }
      return { account: acct, reconciledCount, stillUnknownCount };
    });
  }

  requestManagedWithdrawal(params: {
    ownerAddress: string;
    destinationAta: string;
    assetScope?: 'FULL' | 'USDC_ONLY' | 'FAKE_USDC_ONLY';
    requestedUsdcAtomic?: bigint;
    requestedFakeUsdcAtomic?: bigint;
    cooldownReadySlot?: bigint | null;
    nowMs?: number;
  }): ManagedWithdrawalRequest {
    const nowMs = params.nowMs ?? Date.now();
    return this.store.runInTransaction(() => {
      const acct = this.requireAccount(params.ownerAddress);
      const existingWithdrawals = this.store.loadManagedWithdrawals(params.ownerAddress);
      const reservedUsdc = existingWithdrawals
        .filter((w) => w.stage !== 'FAILED' && w.stage !== 'CONFIRMED_PAID')
        .reduce((acc, w) => acc + (w.requestedUsdcAtomic - w.paidUsdcAtomic), 0n);
      const reservedFakeUsdc = existingWithdrawals
        .filter((w) => w.stage !== 'FAILED' && w.stage !== 'CONFIRMED_PAID')
        .reduce((acc, w) => acc + (w.requestedFakeUsdcAtomic - w.paidFakeUsdcAtomic), 0n);

      const availableUsdc =
        acct.custodyUsdcAtomic > reservedUsdc ? acct.custodyUsdcAtomic - reservedUsdc : 0n;
      const totalFake = acct.custodyFakeUsdcAtomic + acct.phoenixCollateralAtomic;
      const availableFakeUsdc =
        totalFake > reservedFakeUsdc ? totalFake - reservedFakeUsdc : 0n;

      const scope = params.assetScope ?? 'FULL';
      const reqUsdc =
        scope === 'FAKE_USDC_ONLY' ? 0n : (params.requestedUsdcAtomic ?? availableUsdc);
      const reqFake =
        scope === 'USDC_ONLY' ? 0n : (params.requestedFakeUsdcAtomic ?? availableFakeUsdc);

      if (reqUsdc > availableUsdc || reqFake > availableFakeUsdc) {
        throw new ManagedDomainError(
          'EXCEEDS_REMAINING_WITHDRAWAL_ENTITLEMENT',
          `Requested (${reqUsdc.toString()} USDC, ${reqFake.toString()} fakeUsdc) exceeds unreserved balances (${availableUsdc.toString()}, ${availableFakeUsdc.toString()})`,
          409,
        );
      }
      if (reqUsdc === 0n && reqFake === 0n) {
        throw new ManagedDomainError(
          'NO_UNRESERVED_WITHDRAWAL_BALANCE',
          'No unreserved USDC or fakeUsdc balance available to reserve for withdrawal',
          409,
        );
      }

      const needsUnwind = acct.phoenixSignedBaseLots !== 0n || acct.custodyWsolLamports > 0n;
      const stage = needsUnwind
        ? 'UNWINDING_POSITIONS'
        : acct.phoenixCollateralAtomic > 0n && reqFake > acct.custodyFakeUsdcAtomic
          ? 'COOLDOWN_WAIT'
          : 'AVAILABLE_IN_CUSTODY';

      const req: ManagedWithdrawalRequest = {
        withdrawalId: `mwd_${nowMs}_${randomUUID().slice(0, 8)}`,
        ownerAddress: acct.ownerAddress,
        assetScope: scope,
        requestedUsdcAtomic: reqUsdc,
        requestedFakeUsdcAtomic: reqFake,
        paidUsdcAtomic: 0n,
        paidFakeUsdcAtomic: 0n,
        stage,
        unwindOperationId: null,
        cooldownReadySlot:
          stage === 'COOLDOWN_WAIT'
            ? (params.cooldownReadySlot ?? acct.lastObservedSlot + PHOENIX_COOLDOWN_SLOTS_MANAGED)
            : null,
        ownerPayoutSignature: null,
        destinationAta: params.destinationAta,
        statusReason:
          stage === 'UNWINDING_POSITIONS'
            ? 'Open perp/spot legs must unwind cleanly before Phoenix collateral release'
            : stage === 'COOLDOWN_WAIT'
              ? 'Waiting for Phoenix 150-slot cooldown before moving collateral to Custody PDA'
              : 'Assets held in Custody PDA awaiting signed OwnerWithdrawSpl payout',
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
      };
      this.store.saveManagedWithdrawal(req);
      this.store.appendManagedEvent({
        eventId: `mev_wdr_${req.withdrawalId}`,
        ownerAddress: acct.ownerAddress,
        kind: 'WITHDRAWAL_STAGE_CHANGED',
        summary: `Reserved withdrawal ${req.withdrawalId} (${reqUsdc.toString()} USDC, ${reqFake.toString()} fakeUsdc) -> ${req.stage}`,
        excludedFromPnl: true,
        metadataJson: JSON.stringify({ withdrawalId: req.withdrawalId, stage: req.stage }),
        createdAtMs: nowMs,
      });
      return req;
    });
  }

  advanceManagedWithdrawal(params: {
    ownerAddress: string;
    withdrawalId: string;
    actorRole: 'OWNER' | 'KEEPER';
    targetStage:
      | 'COOLDOWN_WAIT'
      | 'AVAILABLE_IN_CUSTODY'
      | 'OWNER_SUBMITTED'
      | 'CONFIRMED_PAID';
    currentSlot: bigint;
    cooldownReadySlot?: bigint;
    ownerPayoutSignature?: string;
    paidUsdcAtomic?: bigint;
    paidFakeUsdcAtomic?: bigint;
    feeLamports?: bigint;
    postChainSnapshot?: Partial<ManagedOnChainSnapshot>;
    nowMs?: number;
  }): ManagedWithdrawalRequest {
    const nowMs = params.nowMs ?? Date.now();
    return this.store.runInTransaction(() => {
      const acct = this.requireAccount(params.ownerAddress);
      const req = this.store
        .loadManagedWithdrawals(params.ownerAddress)
        .find((w) => w.withdrawalId === params.withdrawalId);
      if (!req) {
        throw new ManagedDomainError('WITHDRAWAL_NOT_FOUND', `Withdrawal ${params.withdrawalId} not found`, 404);
      }

      if (params.targetStage === 'COOLDOWN_WAIT') {
        if (acct.phoenixSignedBaseLots !== 0n || acct.custodyWsolLamports > 0n) {
          throw new ManagedDomainError(
            'RESIDUAL_EXPOSURE_MUST_UNWIND_FIRST',
            'Cannot enter Phoenix withdrawal cooldown while spot/perp exposure remains open',
            409,
          );
        }
        const next: ManagedWithdrawalRequest = {
          ...req,
          stage: 'COOLDOWN_WAIT',
          cooldownReadySlot:
            params.cooldownReadySlot ?? params.currentSlot + PHOENIX_COOLDOWN_SLOTS_MANAGED,
          statusReason: 'Positions flat; Phoenix 150-slot cooldown active',
          updatedAtMs: nowMs,
        };
        this.store.saveManagedWithdrawal(next);
        return next;
      }

      if (params.targetStage === 'AVAILABLE_IN_CUSTODY') {
        if (acct.phoenixSignedBaseLots !== 0n || acct.custodyWsolLamports > 0n) {
          throw new ManagedDomainError(
            'RESIDUAL_EXPOSURE_MUST_UNWIND_FIRST',
            'Cannot withdraw Phoenix collateral to Custody PDA with open positions',
            409,
          );
        }
        if (req.cooldownReadySlot !== null && params.currentSlot < req.cooldownReadySlot) {
          throw new ManagedDomainError(
            'PHOENIX_COOLDOWN_ACTIVE',
            `Phoenix 150-slot cooldown not elapsed (slot ${params.currentSlot.toString()} < ${req.cooldownReadySlot.toString()})`,
            409,
          );
        }
        const next: ManagedWithdrawalRequest = {
          ...req,
          stage: 'AVAILABLE_IN_CUSTODY',
          statusReason: 'Phoenix collateral inside Custody PDA; requires owner-signed OwnerWithdrawSpl',
          updatedAtMs: nowMs,
        };
        this.store.saveManagedWithdrawal(next);
        return next;
      }

      if (params.actorRole !== 'OWNER') {
        throw new ManagedDomainError(
          'UNAUTHORIZED_KEEPER_PAYOUT',
          'External payout from Custody PDA requires OWNER signature; keeper cannot submit or confirm OwnerWithdrawSpl',
          403,
        );
      }

      if (params.targetStage === 'OWNER_SUBMITTED') {
        if (req.stage !== 'AVAILABLE_IN_CUSTODY') {
          throw new ManagedDomainError(
            'WITHDRAWAL_NOT_READY_IN_CUSTODY',
            `Cannot submit owner payout while withdrawal stage is ${req.stage}`,
            409,
          );
        }
        if (!params.ownerPayoutSignature) {
          throw new ManagedDomainError('MISSING_PAYOUT_SIGNATURE', 'Signed payout transaction signature required', 400);
        }
        const next: ManagedWithdrawalRequest = {
          ...req,
          stage: 'OWNER_SUBMITTED',
          ownerPayoutSignature: params.ownerPayoutSignature,
          statusReason: 'OwnerWithdrawSpl transaction submitted to Solana; awaiting confirmation',
          updatedAtMs: nowMs,
        };
        this.store.saveManagedWithdrawal(next);
        return next;
      }

      if (req.stage !== 'OWNER_SUBMITTED' && req.stage !== 'AVAILABLE_IN_CUSTODY') {
        throw new ManagedDomainError(
          'WITHDRAWAL_INVALID_STAGE_FOR_CONFIRM',
          `Cannot confirm payout from stage ${req.stage}`,
          409,
        );
      }
      const sig = params.ownerPayoutSignature ?? req.ownerPayoutSignature;
      if (!sig || sig.trim().length < 8) {
        throw new ManagedDomainError(
          'MISSING_PAYOUT_RECEIPT',
          'CONFIRMED_PAID requires a verified OwnerWithdrawSpl transaction receipt signature',
          400,
        );
      }

      const paidUsdc = params.paidUsdcAtomic ?? req.requestedUsdcAtomic;
      const paidFakeUsdc = params.paidFakeUsdcAtomic ?? req.requestedFakeUsdcAtomic;
      const snap = params.postChainSnapshot;

      const confirmed: ManagedWithdrawalRequest = {
        ...req,
        stage: 'CONFIRMED_PAID',
        ownerPayoutSignature: sig,
        paidUsdcAtomic: paidUsdc,
        paidFakeUsdcAtomic: paidFakeUsdc,
        statusReason: `Verified confirmed owner payout receipt ${sig}`,
        updatedAtMs: nowMs,
      };
      const updatedAcct: ManagedAccountRecord = {
        ...acct,
        withdrawnToOwnerUsdcAtomic: acct.withdrawnToOwnerUsdcAtomic + paidUsdc,
        withdrawnToOwnerFakeUsdcAtomic: acct.withdrawnToOwnerFakeUsdcAtomic + paidFakeUsdc,
        custodyUsdcAtomic:
          snap?.custodyUsdcAtomic ??
          (acct.custodyUsdcAtomic >= paidUsdc ? acct.custodyUsdcAtomic - paidUsdc : 0n),
        custodyFakeUsdcAtomic:
          snap?.custodyFakeUsdcAtomic ??
          (acct.custodyFakeUsdcAtomic >= paidFakeUsdc ? acct.custodyFakeUsdcAtomic - paidFakeUsdc : 0n),
        feesPaidLamports: acct.feesPaidLamports + (params.feeLamports ?? 0n),
        lastObservedSlot: snap?.currentSlot ?? acct.lastObservedSlot,
        updatedAtMs: nowMs,
      };
      this.store.saveManagedWithdrawal(confirmed);
      this.store.saveManagedAccount(updatedAcct);
      this.store.appendManagedEvent({
        eventId: `mev_wdp_${req.withdrawalId}`,
        ownerAddress: acct.ownerAddress,
        kind: 'WITHDRAWAL_STAGE_CHANGED',
        summary: `Withdrawal ${req.withdrawalId} CONFIRMED_PAID (receipt ${sig}; excluded from Net PnL)`,
        excludedFromPnl: true,
        metadataJson: JSON.stringify({ withdrawalId: req.withdrawalId, signature: sig }),
        createdAtMs: nowMs,
      });
      return confirmed;
    });
  }

  computeNetPerformance(
    acct: ManagedAccountRecord,
    liveMarkUsdPerSol?: number | null,
  ): ManagedNetPerformanceSummary {
    const spotMarkVal =
      liveMarkUsdPerSol !== undefined
        ? priceLamportsInUsdcAtomic(acct.custodyWsolLamports, liveMarkUsdPerSol)
        : acct.custodyWsolMarkValueUsdcAtomic;
    const endingAssets =
      acct.custodyUsdcAtomic +
      spotMarkVal +
      acct.custodyFakeUsdcAtomic +
      acct.phoenixCollateralAtomic;
    const totalContributions = acct.ownerDepositedUsdcAtomic + acct.ownerDepositedFakeUsdcAtomic;
    const totalWithdrawals = acct.withdrawnToOwnerUsdcAtomic + acct.withdrawnToOwnerFakeUsdcAtomic;
    const feeCostUsd = priceLamportsInUsdcAtomic(acct.feesPaidLamports, liveMarkUsdPerSol);
    const spotNetPnlUsdcAtomic =
      acct.spotRealizedProceedsUsdcAtomic + spotMarkVal - acct.spotCostBasisUsdcAtomic;
    const realizedNetPnlUsdcAtomic =
      endingAssets - totalContributions + totalWithdrawals - acct.externalCollateralDeltaAtomic;

    return {
      ownerDepositedUsdcAtomic: acct.ownerDepositedUsdcAtomic,
      ownerDepositedFakeUsdcAtomic: acct.ownerDepositedFakeUsdcAtomic,
      withdrawnToOwnerUsdcAtomic: acct.withdrawnToOwnerUsdcAtomic,
      withdrawnToOwnerFakeUsdcAtomic: acct.withdrawnToOwnerFakeUsdcAtomic,
      externalCollateralExcludedAtomic: acct.externalCollateralDeltaAtomic,
      currentCustodyUsdcAtomic: acct.custodyUsdcAtomic,
      currentCustodyWsolLamports: acct.custodyWsolLamports,
      currentCustodyWsolMarkValueUsdcAtomic: spotMarkVal,
      currentCustodyFakeUsdcAtomic: acct.custodyFakeUsdcAtomic,
      currentPhoenixCollateralAtomic: acct.phoenixCollateralAtomic,
      spotCostBasisUsdcAtomic: acct.spotCostBasisUsdcAtomic,
      spotRealizedProceedsUsdcAtomic: acct.spotRealizedProceedsUsdcAtomic,
      spotNetPnlUsdcAtomic,
      realizedPerpPnlUsdcAtomic: acct.realizedPerpPnlUsdcAtomic,
      settledFundingUsdcAtomic: acct.settledFundingUsdcAtomic,
      feesPaidLamports: acct.feesPaidLamports,
      feeCostEstimatedUsdcAtomic: feeCostUsd,
      realizedNetPnlUsdcAtomic,
      fundingStatus: acct.fundingStatus,
    };
  }

  getDashboardManagedState(
    ownerAddress?: string,
    environment: 'LOCAL_SURFPOOL' | 'DEPLOYED_DEVNET_BLOCKED' = 'LOCAL_SURFPOOL',
    market?: ManagedMarketInputs | null,
  ) {
    const trustModel = this.getTrustModel(environment);
    if (!ownerAddress) {
      return {
        trustModel,
        account: null,
        performance: null,
        evaluation: null,
        operations: [] as ManagedOperationRecord[],
        withdrawals: [] as ManagedWithdrawalRequest[],
        events: [],
      };
    }
    const acct = this.store.loadManagedAccount(ownerAddress) ?? null;
    return {
      trustModel,
      account: acct,
      performance: acct
        ? this.computeNetPerformance(acct, market?.solMarkPriceUsdcPerSol ?? null)
        : null,
      evaluation: acct ? this.evaluateManagedDecision(acct, market) : null,
      operations: this.store.loadManagedOperations(ownerAddress),
      withdrawals: this.store.loadManagedWithdrawals(ownerAddress),
      events: this.store.loadManagedEvents(ownerAddress),
    };
  }

  private cancelPreparedOperations(ownerAddress: string, nowMs: number, reason: string): void {
    const ops = this.store.loadManagedOperations(ownerAddress);
    for (const op of ops) {
      if (op.status === 'PREPARED') {
        this.store.saveManagedOperation({
          ...op,
          status: 'CANCELLED_BY_OWNER_OVERRIDE',
          reason,
          updatedAtMs: nowMs,
        });
      }
    }
  }

  private requireAccount(ownerAddress: string): ManagedAccountRecord {
    const acct = this.store.loadManagedAccount(ownerAddress);
    if (!acct) {
      throw new ManagedDomainError(
        'MANAGED_ACCOUNT_NOT_FOUND',
        `Managed account ${ownerAddress} has not been initialized`,
        404,
      );
    }
    return acct;
  }
}

function computeAuthorityHealth(params: {
  paused: boolean;
  keeperAddress: string;
  delegationExpiresAtSec: bigint;
  nowSec: bigint;
}): ManagedAuthorityHealth {
  if (params.paused) return 'PAUSED';
  if (params.keeperAddress === SYSTEM_PROGRAM_ID) return 'REVOKED';
  if (params.delegationExpiresAtSec > 0n && params.nowSec >= params.delegationExpiresAtSec) {
    return 'EXPIRED';
  }
  return 'ACTIVE';
}
