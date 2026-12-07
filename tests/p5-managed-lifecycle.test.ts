import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VidaSqliteStore } from '../src/persistence/sqlite-store.js';
import {
  DEFAULT_MANAGED_PROGRAM_ID,
  ManagedDomainError,
  type ManagedMarketInputs,
  type ManagedTxVerificationStatus,
  VidaManagedService,
} from '../src/managed/vida-managed-service.js';

const ownerA = '7xK1v3zW6f9E6q5mN8oTuDJTu3Bxcz5Yi5xRtZJcLKWM';
const ownerB = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const keeper = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

function withTempStore(fn: (store: VidaSqliteStore, dbPath: string) => void | Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'vida-p5-'));
  const dbPath = join(dir, 'vida-p5.sqlite');
  const store = new VidaSqliteStore(dbPath);
  return Promise.resolve(fn(store, dbPath)).finally(() => {
    try {
      store.close();
    } catch {
      // ignore if test closed store
    }
    rmSync(dir, { recursive: true, force: true });
  });
}

function makeMarket(overrides?: Partial<ManagedMarketInputs>): ManagedMarketInputs {
  return {
    observedAtMs: 2_000_000,
    currentSlot: 100n,
    evaluatedNotionalUsdcAtomic: 10_000_000n,
    expectedFundingCarryUsdcAtomic: 400_000n,
    fundingRateStatus: 'EXPLICIT_SCENARIO',
    estimatedTakerFeesUsdcAtomic: 50_000n,
    estimatedSlippageImpactUsdcAtomic: 30_000n,
    estimatedNetworkFeeLamports: 20_000n,
    solMarkPriceUsdcPerSol: 150,
    marketHealthy: true,
    ...overrides,
  };
}

test('P5.1 — Individual non-pooled account isolation, verified deposit requirement & spot/perp/fee Net PnL', async () => {
  await withTempStore(async (store) => {
    const svc = new VidaManagedService(store, DEFAULT_MANAGED_PROGRAM_ID);
    const a = await svc.createManagedAccount({
      ownerAddress: ownerA,
      keeperAddress: keeper,
      mandateMode: 'DELEGATED',
      delegationExpiresAtSec: 9_999_999_999n,
    });
    const b = await svc.createManagedAccount({
      ownerAddress: ownerB,
      keeperAddress: keeper,
      mandateMode: 'MANUAL',
    });

    assert.notEqual(a.accountConfigPda, b.accountConfigPda);
    assert.notEqual(a.custodyPda, b.custodyPda);

    // Reject fabricated/short deposit signature
    assert.throws(
      () =>
        svc.recordOwnerDeposit({
          ownerAddress: ownerA,
          usdcAtomic: 10_000_000n,
          fakeUsdcAtomic: 0n,
          depositSignature: 'bad',
        }),
      (err: unknown) => err instanceof ManagedDomainError && err.code === 'MISSING_VERIFIED_DEPOSIT_SIGNATURE',
    );

    const afterDep = svc.recordOwnerDeposit({
      ownerAddress: ownerA,
      usdcAtomic: 20_000_000n,
      fakeUsdcAtomic: 15_000_000n,
      depositSignature: 'sig_dep_verified_owner_a_1',
    });
    const afterDup = svc.recordOwnerDeposit({
      ownerAddress: ownerA,
      usdcAtomic: 20_000_000n,
      fakeUsdcAtomic: 15_000_000n,
      depositSignature: 'sig_dep_verified_owner_a_1',
    });
    assert.equal(afterDup.ownerDepositedUsdcAtomic, afterDep.ownerDepositedUsdcAtomic);

    // Check spot WSOL mark valuation + spot net PnL
    store.saveManagedAccount({
      ...afterDup,
      custodyUsdcAtomic: 10_000_000n,
      custodyWsolLamports: 100_000_000n, // 0.1 SOL @ $150 = $15 -> +$5 spot profit over $10 cost basis
      spotCostBasisUsdcAtomic: 10_000_000n,
      feesPaidLamports: 15_000n,
    });
    const perf = svc.computeNetPerformance(svc.getManagedAccount(ownerA)!, 150);
    assert.equal(perf.currentCustodyWsolMarkValueUsdcAtomic, 15_000_000n);
    assert.equal(perf.spotNetPnlUsdcAtomic, 5_000_000n);
    assert.equal(perf.settledFundingUsdcAtomic, null);
    assert.equal(perf.feesPaidLamports, 15_000n);
    assert.equal(perf.realizedNetPnlUsdcAtomic, 5_000_000n);
  });
});

test('P5.2 — Size-aware evaluator stays IDLE when funding unavailable or carry <= costs, HOLD on hedge, BLOCKED on stale data', async () => {
  await withTempStore(async (store) => {
    const svc = new VidaManagedService(store);
    const now = 2_000_000;
    const acct = await svc.createManagedAccount({
      ownerAddress: ownerA,
      keeperAddress: keeper,
      mandateMode: 'DELEGATED',
      delegationExpiresAtSec: 9_999_999_999n,
      minExpectedCarryHurdleAtomic: 100_000n,
      nowMs: now,
    });
    const funded = svc.recordOwnerDeposit({
      ownerAddress: ownerA,
      usdcAtomic: 15_000_000n,
      fakeUsdcAtomic: 15_000_000n,
      depositSignature: 'sig_dep_idle_verified_1',
      nowMs: now,
    });

    // Missing funding rate in fixture -> IDLE (honest unavailability, never hardcoded profit)
    const noFunding = await svc.runKeeperCycle({
      ownerAddress: ownerA,
      workerId: 'w1',
      idempotencyKey: 'k_no_funding',
      market: makeMarket({
        observedAtMs: now - 500,
        expectedFundingCarryUsdcAtomic: null,
        fundingRateStatus: 'UNAVAILABLE_IN_LOCAL_FIXTURE',
      }),
      nowMs: now,
    });
    assert.equal(noFunding.decision.action, 'IDLE');
    assert.equal(noFunding.decision.reasonCode, 'FUNDING_RATE_UNAVAILABLE_IN_LOCAL_FIXTURE');

    // Thin explicit scenario carry -> IDLE
    const thinCycle = await svc.runKeeperCycle({
      ownerAddress: ownerA,
      workerId: 'w1',
      idempotencyKey: 'k_thin',
      market: makeMarket({
        observedAtMs: now - 500,
        expectedFundingCarryUsdcAtomic: 120_000n,
      }),
      nowMs: now,
    });
    assert.equal(thinCycle.decision.action, 'IDLE');
    assert.equal(thinCycle.decision.reasonCode, 'NET_CARRY_BELOW_HURDLE');

    // Stale snapshot (> 60s old) -> BLOCKED_STALE_DATA
    const staleEval = svc.evaluateManagedDecision(
      funded,
      makeMarket({ observedAtMs: now - 120_000 }),
      now,
    );
    assert.equal(staleEval.action, 'BLOCKED_STALE_DATA');

    // Open position -> HOLD
    const holdEval = svc.evaluateManagedDecision(
      { ...acct, phoenixSignedBaseLots: -3n, custodyUsdcAtomic: 5_000_000n },
      makeMarket({ observedAtMs: now - 500 }),
      now,
    );
    assert.equal(holdEval.action, 'HOLD');
  });
});

test('P5.3 — Scoped per-owner idempotency & non-nonce-only reconciliation preserves UNKNOWN until tx status proven', async () => {
  await withTempStore(async (store, dbPath) => {
    const svc = new VidaManagedService(store);
    const now = 3_000_000;
    await svc.createManagedAccount({
      ownerAddress: ownerA,
      keeperAddress: keeper,
      mandateMode: 'DELEGATED',
      delegationExpiresAtSec: 9_999_999_999n,
      nowMs: now,
    });
    await svc.createManagedAccount({
      ownerAddress: ownerB,
      keeperAddress: keeper,
      mandateMode: 'DELEGATED',
      delegationExpiresAtSec: 9_999_999_999n,
      nowMs: now,
    });
    svc.recordOwnerDeposit({
      ownerAddress: ownerA,
      usdcAtomic: 15_000_000n,
      fakeUsdcAtomic: 15_000_000n,
      depositSignature: 'sig_dep_a_sc_1',
      nowMs: now,
    });
    svc.recordOwnerDeposit({
      ownerAddress: ownerB,
      usdcAtomic: 15_000_000n,
      fakeUsdcAtomic: 15_000_000n,
      depositSignature: 'sig_dep_b_sc_1',
      nowMs: now,
    });

    // Shared idempotencyKey across distinct owners MUST NOT collide!
    const resA = await svc.runKeeperCycle({
      ownerAddress: ownerA,
      workerId: 'w-1',
      idempotencyKey: 'shared_key_cross_user',
      market: makeMarket({ observedAtMs: now - 500 }),
      nowMs: now,
      executor: async () => ({
        outcome: 'UNKNOWN_TIMEOUT',
        txSignature: 'sig_unknown_a_1',
        lastValidBlockHeight: 500n,
        note: 'Timed out waiting on Surfpool confirm',
      }),
    });
    assert.equal(resA.operation?.status, 'UNKNOWN_OUTCOME');

    const resB = await svc.runKeeperCycle({
      ownerAddress: ownerB,
      workerId: 'w-1',
      idempotencyKey: 'shared_key_cross_user',
      market: makeMarket({ observedAtMs: now - 500 }),
      nowMs: now,
      executor: async () => ({
        outcome: 'FAILED_NO_EFFECT',
        txSignature: null,
        note: 'Simulated fail for ownerB independently',
      }),
    });
    assert.equal(resB.operation?.status, 'FAILED_NO_EFFECT');

    // Restart process cleanly
    store.close();
    const restartedStore = new VidaSqliteStore(dbPath);
    const restartedSvc = new VidaManagedService(restartedStore);

    // Blockhash STILL active and tx not confirmed -> MUST KEEP UNKNOWN_OUTCOME even if nonce appears unchanged!
    const stillUnknown = restartedSvc.reconcileInflightOperations({
      ownerAddress: ownerA,
      txStatusBySignature: new Map<string, ManagedTxVerificationStatus>([
        ['sig_unknown_a_1', 'NOT_FOUND_BLOCKHASH_ACTIVE'],
      ]),
      chainSnapshot: {
        onChainNextAuthNonce: 1n,
        paused: false,
        keeperAddress: keeper,
        delegationExpiresAtSec: 9_999_999_999n,
        policyVersion: 1,
        accountRevision: 1,
        custodyUsdcAtomic: 15_000_000n,
        custodyWsolLamports: 0n,
        custodyFakeUsdcAtomic: 15_000_000n,
        phoenixCollateralAtomic: 0n,
        phoenixSignedBaseLots: 0n,
        currentSlot: 205n,
      },
      nowMs: now + 2000,
    });
    assert.equal(stillUnknown.reconciledCount, 0);
    assert.equal(stillUnknown.stillUnknownCount, 1);

    // Now verified receipt CONFIRMED_SUCCESS resolves operation atomically
    const resolved = restartedSvc.reconcileInflightOperations({
      ownerAddress: ownerA,
      txStatusBySignature: new Map<string, ManagedTxVerificationStatus>([
        ['sig_unknown_a_1', 'CONFIRMED_SUCCESS'],
      ]),
      chainSnapshot: {
        onChainNextAuthNonce: 4n,
        paused: false,
        keeperAddress: keeper,
        delegationExpiresAtSec: 9_999_999_999n,
        policyVersion: 1,
        accountRevision: 1,
        custodyUsdcAtomic: 5_000_000n,
        custodyWsolLamports: 66_000_000n,
        custodyFakeUsdcAtomic: 0n,
        phoenixCollateralAtomic: 15_000_000n,
        phoenixSignedBaseLots: -6n,
        currentSlot: 210n,
      },
      nowMs: now + 5000,
    });
    assert.equal(resolved.reconciledCount, 1);
    assert.equal(resolved.stillUnknownCount, 0);
    assert.equal(restartedStore.loadManagedOperations(ownerA)[0].status, 'CONFIRMED');
    restartedStore.close();
  });
});

test('P5.4 — Owner pause, keeper revocation & external deposit reconciliation preserve open positions & Net PnL integrity', async () => {
  await withTempStore(async (store) => {
    const svc = new VidaManagedService(store);
    const now = 4_000_000;
    await svc.createManagedAccount({
      ownerAddress: ownerA,
      keeperAddress: keeper,
      mandateMode: 'DELEGATED',
      delegationExpiresAtSec: 9_999_999_999n,
      nowMs: now,
    });
    svc.recordOwnerDeposit({
      ownerAddress: ownerA,
      usdcAtomic: 15_000_000n,
      fakeUsdcAtomic: 15_000_000n,
      depositSignature: 'sig_dep_rev_verified_1',
      nowMs: now,
    });

    const ext = svc.detectExternalChange({
      ownerAddress: ownerA,
      observedCustodyUsdcAtomic: 15_000_000n,
      observedCustodyFakeUsdcAtomic: 25_000_000n,
      observedPhoenixCollateralAtomic: 0n,
      nowMs: now + 1000,
    });
    assert.equal(ext.externalDeltaDetected, true);
    assert.equal(ext.deltaAtomic, 10_000_000n);
    assert.equal(ext.account.paused, true);
    assert.equal(svc.computeNetPerformance(ext.account).realizedNetPnlUsdcAtomic, 0n);

    store.saveManagedAccount({ ...ext.account, phoenixSignedBaseLots: -3n });
    const revoked = svc.applyOwnerControl({
      ownerAddress: ownerA,
      action: 'REVOKE_KEEPER',
      nowMs: now + 2000,
    });
    assert.equal(revoked.mandateMode, 'MANUAL');
    assert.equal(revoked.phoenixSignedBaseLots, -3n);
  });
});

test('P5.5 — Multi-stage withdrawal cumulative reservations prevent over-withdrawal & require owner receipt', async () => {
  await withTempStore(async (store) => {
    const svc = new VidaManagedService(store);
    const now = 5_000_000;
    await svc.createManagedAccount({
      ownerAddress: ownerA,
      keeperAddress: keeper,
      mandateMode: 'DELEGATED',
      delegationExpiresAtSec: 9_999_999_999n,
      nowMs: now,
    });
    svc.recordOwnerDeposit({
      ownerAddress: ownerA,
      usdcAtomic: 15_000_000n,
      fakeUsdcAtomic: 15_000_000n,
      depositSignature: 'sig_dep_wd_verified_1',
      nowMs: now,
    });
    store.saveManagedAccount({
      ...svc.getManagedAccount(ownerA)!,
      custodyUsdcAtomic: 15_000_000n,
      custodyWsolLamports: 0n,
      custodyFakeUsdcAtomic: 15_000_000n,
      phoenixCollateralAtomic: 0n,
      phoenixSignedBaseLots: 0n,
      lastObservedSlot: 500n,
    });

    // Reserve $10 USDC partial withdrawal
    const req1 = svc.requestManagedWithdrawal({
      ownerAddress: ownerA,
      destinationAta: ownerA,
      assetScope: 'USDC_ONLY',
      requestedUsdcAtomic: 10_000_000n,
      nowMs: now,
    });
    assert.equal(req1.stage, 'AVAILABLE_IN_CUSTODY');

    // Second request for $10 USDC (> $5 unreserved) MUST fail!
    assert.throws(
      () =>
        svc.requestManagedWithdrawal({
          ownerAddress: ownerA,
          destinationAta: ownerA,
          assetScope: 'USDC_ONLY',
          requestedUsdcAtomic: 10_000_000n,
          nowMs: now + 100,
        }),
      (err: unknown) =>
        err instanceof ManagedDomainError && err.code === 'EXCEEDS_REMAINING_WITHDRAWAL_ENTITLEMENT',
    );

    // Confirming payout without a verified tx signature rejects; with owner receipt confirms cleanly
    assert.throws(
      () =>
        svc.advanceManagedWithdrawal({
          ownerAddress: ownerA,
          withdrawalId: req1.withdrawalId,
          actorRole: 'KEEPER',
          targetStage: 'CONFIRMED_PAID',
          currentSlot: 505n,
          ownerPayoutSignature: 'sig_fake_keeper',
        }),
      (err: unknown) => err instanceof ManagedDomainError && err.code === 'UNAUTHORIZED_KEEPER_PAYOUT',
    );

    const paid = svc.advanceManagedWithdrawal({
      ownerAddress: ownerA,
      withdrawalId: req1.withdrawalId,
      actorRole: 'OWNER',
      targetStage: 'CONFIRMED_PAID',
      currentSlot: 505n,
      ownerPayoutSignature: 'sig_owner_withdraw_verified_1',
      nowMs: now + 200,
    });
    assert.equal(paid.stage, 'CONFIRMED_PAID');
    assert.equal(svc.getManagedAccount(ownerA)!.withdrawnToOwnerUsdcAtomic, 10_000_000n);
  });
});
