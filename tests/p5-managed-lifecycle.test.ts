import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VidaSqliteStore } from '../src/persistence/sqlite-store.js';
import {
  DEFAULT_MANAGED_PROGRAM_ID,
  ManagedDomainError,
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
      // ignore if test already closed store to simulate restart
    }
    rmSync(dir, { recursive: true, force: true });
  });
}

test('P5.1 — Individual non-pooled account isolation & capital-flow-adjusted Net PnL exclusion', async () => {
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
    assert.notEqual(a.custodyTraderAccount, b.custodyTraderAccount);

    const afterDep = svc.recordOwnerDeposit({
      ownerAddress: ownerA,
      usdcAtomic: 20_000_000n,
      fakeUsdcAtomic: 15_000_000n,
      depositSignature: 'sig_dep_a_1',
    });
    // Duplicate signature delivery is idempotent
    const afterDup = svc.recordOwnerDeposit({
      ownerAddress: ownerA,
      usdcAtomic: 20_000_000n,
      fakeUsdcAtomic: 15_000_000n,
      depositSignature: 'sig_dep_a_1',
    });
    assert.equal(afterDup.ownerDepositedUsdcAtomic, afterDep.ownerDepositedUsdcAtomic);
    assert.equal(afterDup.ownerDepositedFakeUsdcAtomic, 15_000_000n);

    const perf = svc.computeNetPerformance(afterDup);
    assert.equal(perf.realizedNetPnlUsdcAtomic, 0n);
  });
});

test('P5.2 — Cost-aware evaluator chooses IDLE on negative/thin carry, HOLD on open hedge, and BLOCKED on stale data', async () => {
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
      depositSignature: 'sig_dep_idle',
      nowMs: now,
    });

    // Thin spread -> IDLE (zero trade)
    const thinCycle = await svc.runKeeperCycle({
      ownerAddress: ownerA,
      workerId: 'w1',
      idempotencyKey: 'k_thin',
      market: {
        observedAtMs: now - 1000,
        currentSlot: 100n,
        expectedGrossCarryUsdcAtomic: 150_000n,
        estimatedRoundTripCostsUsdcAtomic: 100_000n,
        marketHealthy: true,
      },
      nowMs: now,
    });
    assert.equal(thinCycle.decision.action, 'IDLE');
    assert.equal(thinCycle.executed, false);

    // Stale snapshot (> 60s old) -> BLOCKED_STALE_DATA
    const staleEval = svc.evaluateManagedDecision(
      funded,
      {
        observedAtMs: now - 120_000,
        currentSlot: 100n,
        expectedGrossCarryUsdcAtomic: 500_000n,
        estimatedRoundTripCostsUsdcAtomic: 100_000n,
        marketHealthy: true,
      },
      now,
    );
    assert.equal(staleEval.action, 'BLOCKED_STALE_DATA');
    assert.equal(staleEval.reasonCode, 'STALE_MARKET_SNAPSHOT');

    // Open position intact -> HOLD
    const withPosition = { ...acct, phoenixSignedBaseLots: -3n, custodyUsdcAtomic: 5_000_000n };
    const holdEval = svc.evaluateManagedDecision(
      withPosition,
      {
        observedAtMs: now - 500,
        currentSlot: 105n,
        expectedGrossCarryUsdcAtomic: 500_000n,
        estimatedRoundTripCostsUsdcAtomic: 100_000n,
        marketHealthy: true,
      },
      now,
    );
    assert.equal(holdEval.action, 'HOLD');
  });
});

test('P5.3 — Multi-worker lease lock & process-restart reconciliation after UNKNOWN keeper timeout', async () => {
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
    svc.recordOwnerDeposit({
      ownerAddress: ownerA,
      usdcAtomic: 15_000_000n,
      fakeUsdcAtomic: 15_000_000n,
      depositSignature: 'sig_dep_timeout',
      nowMs: now,
    });

    // Lease contention check between two independent workers
    const lease = store.tryAcquireManagedLease(ownerA, 'worker-1', 'tok-1', 30_000, now);
    assert.ok(lease);
    const blockedLease = store.tryAcquireManagedLease(ownerA, 'worker-2', 'tok-2', 30_000, now + 1000);
    assert.equal(blockedLease, null);
    assert.equal(store.releaseManagedLease(ownerA, 'tok-1'), true);

    // Execute keeper cycle that hits UNKNOWN_TIMEOUT after broadcast
    const timedOut = await svc.runKeeperCycle({
      ownerAddress: ownerA,
      workerId: 'worker-1',
      idempotencyKey: 'k_enter_1',
      market: {
        observedAtMs: now - 500,
        currentSlot: 200n,
        expectedGrossCarryUsdcAtomic: 600_000n,
        estimatedRoundTripCostsUsdcAtomic: 100_000n,
        marketHealthy: true,
      },
      nowMs: now,
      executor: async () => ({
        outcome: 'UNKNOWN_TIMEOUT',
        txSignature: 'sig_unknown_tx_1',
        note: 'RPC confirmation timed out after broadcast',
      }),
    });
    assert.equal(timedOut.executed, false);
    assert.equal(timedOut.operation?.status, 'UNKNOWN_OUTCOME');

    // Simulate genuine process restart with fresh SQLite store instance
    store.close();
    const restartedStore = new VidaSqliteStore(dbPath);
    const restartedSvc = new VidaManagedService(restartedStore);

    // Before reconciliation, new keeper action is blocked
    await assert.rejects(
      () =>
        restartedSvc.runKeeperCycle({
          ownerAddress: ownerA,
          workerId: 'worker-2',
          idempotencyKey: 'k_enter_2',
          market: {
            observedAtMs: now - 100,
            currentSlot: 205n,
            expectedGrossCarryUsdcAtomic: 600_000n,
            estimatedRoundTripCostsUsdcAtomic: 100_000n,
            marketHealthy: true,
          },
          nowMs: now,
        }),
      (err: unknown) =>
        err instanceof ManagedDomainError && err.code === 'RECONCILIATION_REQUIRED_BEFORE_NEW_ACTION',
    );

    // Reconcile against actual on-chain state showing tx actually confirmed (nonce 1 -> 4, -3 short lots)
    const rec = restartedSvc.reconcileInflightOperations({
      ownerAddress: ownerA,
      confirmedSignatures: new Set(['sig_unknown_tx_1']),
      chainSnapshot: {
        onChainNextAuthNonce: 4n,
        paused: false,
        keeperAddress: keeper,
        delegationExpiresAtSec: 9_999_999_999n,
        policyVersion: 1,
        accountRevision: 1,
        custodyUsdcAtomic: 10_000_000n,
        custodyWsolLamports: 35_000_000n,
        custodyFakeUsdcAtomic: 0n,
        phoenixCollateralAtomic: 15_000_000n,
        phoenixSignedBaseLots: -3n,
        currentSlot: 210n,
      },
      nowMs: now + 5000,
    });
    assert.equal(rec.reconciledCount, 1);
    assert.equal(rec.account.nextAuthNonce, 4n);
    assert.equal(rec.account.phoenixSignedBaseLots, -3n);
    const ops = restartedStore.loadManagedOperations(ownerA);
    assert.equal(ops.length, 1);
    assert.equal(ops[0].status, 'CONFIRMED');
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
      depositSignature: 'sig_dep_rev',
      nowMs: now,
    });

    // External +10_000_000 fakeUsdc hits Custody PDA out-of-band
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
    assert.equal(ext.account.reconciliationStatus, 'PAUSED_EXTERNAL_CHANGE');
    assert.equal(svc.computeNetPerformance(ext.account).realizedNetPnlUsdcAtomic, 0n);

    // Simulate open position + owner revocation
    store.saveManagedAccount({ ...ext.account, phoenixSignedBaseLots: -3n });
    const revoked = svc.applyOwnerControl({
      ownerAddress: ownerA,
      action: 'REVOKE_KEEPER',
      nowMs: now + 2000,
    });
    assert.equal(revoked.mandateMode, 'MANUAL');
    assert.equal(revoked.phoenixSignedBaseLots, -3n); // Revocation never falsely erases open positions

    const evalBlocked = svc.evaluateManagedDecision(
      revoked,
      {
        observedAtMs: now + 2000,
        currentSlot: 300n,
        expectedGrossCarryUsdcAtomic: 500_000n,
        estimatedRoundTripCostsUsdcAtomic: 100_000n,
        marketHealthy: true,
      },
      now + 2100,
    );
    assert.equal(evalBlocked.action, 'RECONCILE_PAUSE');
  });
});

test('P5.5 — Multi-stage withdrawal enforces unwind, 150-slot cooldown, and owner-only final payout', async () => {
  await withTempStore(async (store) => {
    const svc = new VidaManagedService(store);
    const now = 5_000_000;
    const acct = await svc.createManagedAccount({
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
      depositSignature: 'sig_dep_wd',
      nowMs: now,
    });
    // Position currently open in perp + spot
    store.saveManagedAccount({
      ...svc.getManagedAccount(ownerA)!,
      custodyUsdcAtomic: 10_000_000n,
      custodyWsolLamports: 35_000_000n,
      custodyFakeUsdcAtomic: 0n,
      phoenixCollateralAtomic: 15_000_000n,
      phoenixSignedBaseLots: -3n,
      lastObservedSlot: 500n,
    });

    const req = svc.requestManagedWithdrawal({
      ownerAddress: ownerA,
      destinationAta: ownerA,
      nowMs: now,
    });
    assert.equal(req.stage, 'UNWINDING_POSITIONS');

    // Cannot enter cooldown while position still open
    assert.throws(
      () =>
        svc.advanceManagedWithdrawal({
          ownerAddress: ownerA,
          withdrawalId: req.withdrawalId,
          actorRole: 'KEEPER',
          targetStage: 'COOLDOWN_WAIT',
          currentSlot: 505n,
        }),
      (err: unknown) => err instanceof ManagedDomainError && err.code === 'RESIDUAL_EXPOSURE_MUST_UNWIND_FIRST',
    );

    // Close positions flat -> advance to COOLDOWN_WAIT (ready at 510 + 150 = 660)
    store.saveManagedAccount({
      ...svc.getManagedAccount(ownerA)!,
      custodyUsdcAtomic: 15_000_000n,
      custodyWsolLamports: 0n,
      phoenixSignedBaseLots: 0n,
      phoenixCollateralAtomic: 15_000_000n,
    });
    const cooldown = svc.advanceManagedWithdrawal({
      ownerAddress: ownerA,
      withdrawalId: req.withdrawalId,
      actorRole: 'KEEPER',
      targetStage: 'COOLDOWN_WAIT',
      currentSlot: 510n,
      nowMs: now + 1000,
    });
    assert.equal(cooldown.stage, 'COOLDOWN_WAIT');
    assert.equal(cooldown.cooldownReadySlot, 660n);

    // Premature Phoenix withdrawal blocked before slot 660
    assert.throws(
      () =>
        svc.advanceManagedWithdrawal({
          ownerAddress: ownerA,
          withdrawalId: req.withdrawalId,
          actorRole: 'KEEPER',
          targetStage: 'AVAILABLE_IN_CUSTODY',
          currentSlot: 600n,
        }),
      (err: unknown) => err instanceof ManagedDomainError && err.code === 'PHOENIX_COOLDOWN_ACTIVE',
    );

    // Slot 665: available in Custody PDA
    const inCustody = svc.advanceManagedWithdrawal({
      ownerAddress: ownerA,
      withdrawalId: req.withdrawalId,
      actorRole: 'KEEPER',
      targetStage: 'AVAILABLE_IN_CUSTODY',
      currentSlot: 665n,
      nowMs: now + 2000,
    });
    assert.equal(inCustody.stage, 'AVAILABLE_IN_CUSTODY');

    // Keeper CANNOT submit or confirm external payout from Custody PDA
    assert.throws(
      () =>
        svc.advanceManagedWithdrawal({
          ownerAddress: ownerA,
          withdrawalId: req.withdrawalId,
          actorRole: 'KEEPER',
          targetStage: 'CONFIRMED_PAID',
          currentSlot: 666n,
          ownerPayoutSignature: 'fake_sig',
        }),
      (err: unknown) => err instanceof ManagedDomainError && err.code === 'UNAUTHORIZED_KEEPER_PAYOUT',
    );

    // Owner submits & confirms payout
    const submitted = svc.advanceManagedWithdrawal({
      ownerAddress: ownerA,
      withdrawalId: req.withdrawalId,
      actorRole: 'OWNER',
      targetStage: 'OWNER_SUBMITTED',
      currentSlot: 666n,
      ownerPayoutSignature: 'sig_owner_withdraw_spl',
      nowMs: now + 3000,
    });
    assert.equal(submitted.stage, 'OWNER_SUBMITTED');

    const paid = svc.advanceManagedWithdrawal({
      ownerAddress: ownerA,
      withdrawalId: req.withdrawalId,
      actorRole: 'OWNER',
      targetStage: 'CONFIRMED_PAID',
      currentSlot: 667n,
      ownerPayoutSignature: 'sig_owner_withdraw_spl',
      nowMs: now + 4000,
    });
    assert.equal(paid.stage, 'CONFIRMED_PAID');
    assert.equal(paid.ownerPayoutSignature, 'sig_owner_withdraw_spl');
    void acct;
  });
});
