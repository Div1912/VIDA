import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createKeyPairSignerFromBytes,
  generateKeyPairSigner,
  signBytes,
} from '@solana/kit';
import { DomainConflictError } from '../src/domain/coordinator.js';
import { projectUiLabel } from '../src/domain/service.js';
import {
  AuthError,
  issueWalletAuthChallenge,
  resolveAuthenticatedSession,
  verifyWalletAuthChallengeAndCreateSession,
} from '../src/runtime/auth.js';
import { VidaTradeRuntime } from '../src/runtime/trade-service.js';

function withTempDb(fn: (dbPath: string, cleanup: () => void) => Promise<void> | void) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vida-p3-test-'));
    const dbPath = join(dir, 'vida-test.sqlite');
    const cleanup = () => {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
      } catch {
        // ignore transient Windows cleanup lock
      }
    };
    try {
      await fn(dbPath, cleanup);
    } finally {
      cleanup();
    }
  };
}

function seedMockRuntimeState(
  rt: VidaTradeRuntime,
  userAddr: string,
  params: {
    getTraderCollateral: () => bigint;
    getSignedBaseLots?: () => bigint;
    mainnetUsdcBalance?: bigint;
    fakeUsdcBalance?: bigint;
  },
) {
  rt.transport.getSolBalance = async () => 2_000_000_000n;
  rt.transport.getTokenBalance = async () => params.mainnetUsdcBalance ?? 25_000_000n;
  rt.phoenix.readLiveSolMarketSnapshot = async () => ({
    symbol: 'SOL',
    marketAddress: 'mock_sol_perp',
    status: 1,
    bestBidUsd: 149.5,
    bestAskUsd: 150.5,
    bestBidTicks: 149_500n,
    bestAskTicks: 150_500n,
    tickSizeInQuoteLotsPerBaseLot: 10n,
    midUsd: 150.0,
    bidDepthBaseLots: 1000n,
    askDepthBaseLots: 1000n,
    baseLotDecimals: 2,
    lotSizeAtoms: 10_000_000n,
    defaultTakerFeeMicro: 500,
    orderbookLastUpdateSlot: 40n,
    currentSlot: 42n,
    fundingStatus: 'UNAVAILABLE_LOCAL_FIXTURE',
    observedAtMs: Date.now(),
  });
  rt.phoenix.resolveUserTraderInfo = async (addr: string) => ({
    authority: addr,
    traderAccount: `trader_${addr.slice(0, 8)}`,
    fakeUsdcAta: `fake_ata_${addr.slice(0, 8)}`,
    phoenixCollateralAta: `phx_ata_${addr.slice(0, 8)}`,
    isOnboarded: true,
    signedBaseLots: params.getSignedBaseLots ? params.getSignedBaseLots() : 0n,
    signedBaseAtoms: (params.getSignedBaseLots ? params.getSignedBaseLots() : 0n) * 10_000_000n,
    quoteLotCollateral: params.getTraderCollateral(),
    unresolvedOrderCount: 0,
    flags: 1,
    fakeUsdcWalletBalance: params.fakeUsdcBalance ?? 50_000_000n,
  });
}

test(
  'P3.1 — Planned vs confirmed 15 fakeUsdc deposit never double-counts (15 not 30) and deduplicates deposit retries',
  withTempDb(async (dbPath) => {
    const rt = new VidaTradeRuntime({ dbPath });
    try {
      const userKp = await generateKeyPairSigner();
      let liveTraderCollateral = 0n;
      seedMockRuntimeState(rt, userKp.address, {
        getTraderCollateral: () => liveTraderCollateral,
      });

      const proj = await rt.authorizeOperation({
        userAddress: userKp.address,
        clientKey: 'p3_1_enter',
        operationType: 'ENTER_PAIR',
        requestedNotionalQuoteAtomic: 5_000_000n,
        expectedFundingBps: 15n,
        requestedSlippageBps: 100n,
        userInstructionText: 'Test 15 fakeUsdc planned vs contributed',
        perpDepositFakeUsdcAtomic: 15_000_000n,
      });
      assert.equal(proj.businessStatus, 'ALLOW');
      const opId = proj.operation!.operationId;
      const stratId = `strat_${opId}`;

      // Before deposit confirmation: planned = 15, contributed = 0, perpDepositFakeUsdcAtomic = 0!
      const beforeStrat = rt.store.loadStrategies(userKp.address)[0];
      assert.equal(beforeStrat.plannedPerpCollateralAtomic, 15_000_000n);
      assert.equal(beforeStrat.contributedPerpCollateralAtomic, 0n);
      assert.equal(beforeStrat.perpDepositFakeUsdcAtomic, 0n);

      // Simulate confirmed 15 fakeUsdc deposit (via settlement helper with deterministic binding + tx sig)
      const depositSig = 'sig_deposit_15_fakeusdc_exact';
      rt.store.savePreparedActionBinding({
        operationId: opId,
        leg: 'deposit',
        ownerId: userKp.address,
        accountId: userKp.address,
        strategyId: stratId,
        environment: 'LOCAL_SURFPOOL',
        operationType: 'ENTER_PAIR',
        actionType: 'PHOENIX_DEPOSIT_COLLATERAL',
        boundAmountAtomic: 15_000_000n,
        assetMint: 'CN3tYmockFakeUsdc',
        policyVersion: 1,
        accountRevision: 1,
        messageBytesB64: 'bW9jaw==',
        blockhash: 'bh1',
        lastValidBlockHeight: 100n,
        preparedAtMs: Date.now(),
      });

      liveTraderCollateral = 15_000_000n;
      const binding = rt.store.loadPreparedActionBinding(opId, 'deposit')!;
      const settleMethod = (rt as unknown as { settleConfirmedDeposit: Function }).settleConfirmedDeposit.bind(rt);
      const mockReceipt = {
        slot: 42n,
        feeLamports: 5000n,
        err: null,
        accountKeys: [],
        preBalances: [],
        postBalances: [],
        preTokenBalances: [
          {
            accountIndex: 1,
            mint: beforeStrat.perpCollateralMint,
            owner: userKp.address,
            uiTokenAmount: { amount: '50000000', decimals: 6 },
          },
        ],
        postTokenBalances: [
          {
            accountIndex: 1,
            mint: beforeStrat.perpCollateralMint,
            owner: userKp.address,
            uiTokenAmount: { amount: '35000000', decimals: 6 },
          },
        ],
        innerInstructions: [],
      };

      await settleMethod({
        op: proj.operation!,
        strat: beforeStrat,
        binding,
        signature: depositSig,
        slot: 42n,
        feeLamports: 5000n,
        userAddress: userKp.address,
        parsedReceipt: mockReceipt,
      });

      const afterFirstDeposit = rt.store.loadStrategies(userKp.address)[0];
      assert.equal(afterFirstDeposit.contributedPerpCollateralAtomic, 15_000_000n);
      assert.equal(afterFirstDeposit.perpDepositFakeUsdcAtomic, 15_000_000n);
      assert.equal(afterFirstDeposit.attributableRemainingCollateralAtomic, 15_000_000n);

      // Replaying / re-reconciling the same deposit signature MUST deduplicate and remain 15 (not 30!)
      await settleMethod({
        op: proj.operation!,
        strat: afterFirstDeposit,
        binding,
        signature: depositSig,
        slot: 42n,
        feeLamports: 5000n,
        userAddress: userKp.address,
        parsedReceipt: mockReceipt,
      });

      const afterReplay = rt.store.loadStrategies(userKp.address)[0];
      assert.equal(afterReplay.contributedPerpCollateralAtomic, 15_000_000n);
      assert.equal(afterReplay.perpDepositFakeUsdcAtomic, 15_000_000n);
    } finally {
      rt.store.close();
    }
  }),
);

test(
  'P3.2 — Pre-existing unrelated collateral is protected on withdrawal and concurrent second strategy on same trader is blocked',
  withTempDb(async (dbPath) => {
    const rt = new VidaTradeRuntime({ dbPath });
    try {
      const userKp = await generateKeyPairSigner();
      // Account starts with 20 fakeUsdc unrelated collateral inside Phoenix Trader
      let traderCollat = 20_000_000n;
      seedMockRuntimeState(rt, userKp.address, {
        getTraderCollateral: () => traderCollat,
      });

      const enter = await rt.authorizeOperation({
        userAddress: userKp.address,
        clientKey: 'p3_2_enter_1',
        operationType: 'ENTER_PAIR',
        requestedNotionalQuoteAtomic: 5_000_000n,
        expectedFundingBps: 15n,
        requestedSlippageBps: 100n,
        userInstructionText: 'Strategy with pre-existing unrelated collateral',
        perpDepositFakeUsdcAtomic: 15_000_000n,
      });
      assert.equal(enter.businessStatus, 'ALLOW');
      const strat1Id = `strat_${enter.operation!.operationId}`;

      // Opening a second concurrent strategy while strat1 is active MUST be blocked (single-strategy isolation)
      await assert.rejects(
        () =>
          rt.authorizeOperation({
            userAddress: userKp.address,
            clientKey: 'p3_2_enter_2_conflict',
            operationType: 'ENTER_PAIR',
            requestedNotionalQuoteAtomic: 5_000_000n,
            expectedFundingBps: 15n,
            requestedSlippageBps: 100n,
            userInstructionText: 'Second concurrent strategy blocked',
            perpDepositFakeUsdcAtomic: 10_000_000n,
          }),
        (err: unknown) =>
          err instanceof DomainConflictError && err.code === 'ACTIVE_STRATEGY_ISOLATION_REQUIRED',
      );

      // Simulate strat1 contributed 15_000_000, closed cleanly with -500_000 perp PnL => total trader collateral = 34_500_000
      // Unrelated = 20_000_000, attributable = 14_500_000!
      traderCollat = 34_500_000n;
      const s1 = rt.store.loadStrategies(userKp.address)[0];
      const closedS1 = {
        ...s1,
        lifecycle: 'CLOSED' as const,
        contributedPerpCollateralAtomic: 15_000_000n,
        perpDepositFakeUsdcAtomic: 15_000_000n,
        attributableRemainingCollateralAtomic: 14_500_000n,
        realizedPerpPnlAtomic: -500_000n,
        venueCollateralAfterAtomic: 34_500_000n,
        lastReconciledTraderCollateralAtomic: 34_500_000n,
        lastReconciledPerpBaseLots: 0n,
      };
      (rt as unknown as { saveStrategy: Function }).saveStrategy(closedS1);

      // Attempting to withdraw 20_000_000 or total 34_500_000 (touching pre-existing unrelated collateral) MUST REJECT!
      await assert.rejects(
        () =>
          rt.authorizeOperation({
            userAddress: userKp.address,
            clientKey: 'p3_2_wd_too_much',
            operationType: 'WITHDRAW',
            requestedNotionalQuoteAtomic: 20_000_000n,
            expectedFundingBps: 0n,
            requestedSlippageBps: 0n,
            userInstructionText: 'Try withdrawing into unrelated collateral',
            strategyId: strat1Id,
          }),
        (err: unknown) =>
          err instanceof DomainConflictError &&
          err.code === 'EXCEEDS_ATTRIBUTABLE_STRATEGY_COLLATERAL',
      );

      // Withdrawing within attributable limit (14_500_000n) SUCCEEDS while leaving 20_000_000 unrelated collateral protected
      const allowedWd = await rt.authorizeOperation({
        userAddress: userKp.address,
        clientKey: 'p3_2_wd_exact_attr',
        operationType: 'WITHDRAW',
        requestedNotionalQuoteAtomic: 14_500_000n,
        expectedFundingBps: 0n,
        requestedSlippageBps: 0n,
        userInstructionText: 'Withdraw exact attributable collateral',
        strategyId: strat1Id,
        withdrawMode: 'ALL',
      });
      assert.equal(allowedWd.businessStatus, 'ALLOW');
      assert.equal(allowedWd.operation!.boundAmountAtomic, 14_500_000n);
    } finally {
      rt.store.close();
    }
  }),
);

test(
  'P3.3 — Recovery separates pre-submit reject, confirmed failure, unknown timeout & partial execution; restart preserves UNKNOWN lock until reconciled',
  withTempDb(async (dbPath) => {
    const rt1 = new VidaTradeRuntime({ dbPath });
    let rt2: VidaTradeRuntime | null = null;
    try {
      const userKp = await generateKeyPairSigner();
      seedMockRuntimeState(rt1, userKp.address, { getTraderCollateral: () => 15_000_000n });

      // 1) Pre-submit rejection before any settled leg -> WALLET_REJECTED_PRE_SUBMIT & releases reservation
      const opPreReject = await rt1.authorizeOperation({
        userAddress: userKp.address,
        clientKey: 'p3_3_prereject',
        operationType: 'ENTER_PAIR',
        requestedNotionalQuoteAtomic: 4_000_000n,
        expectedFundingBps: 15n,
        requestedSlippageBps: 100n,
        userInstructionText: 'Pre-submit wallet rejection',
      });
      const preRes = rt1.recordWalletRejection({
        operationId: opPreReject.operation!.operationId,
        leg: 'spot',
        reason: 'User clicked reject before broadcast',
        userAddress: userKp.address,
      }) as { operation: { failureClassification: string; lifecycle: string }; permittedRecoveryActions: string[] };
      assert.equal(preRes.operation.failureClassification, 'WALLET_REJECTED_PRE_SUBMIT');
      assert.equal(preRes.operation.lifecycle, 'FAILED');
      assert.equal(rt1.service.getReservedQuote(userKp.address), 0n);

      // 2) Uncertain post-submit perp timeout (spot CONFIRMED, perp UNKNOWN) -> BLOCKS unwind/retry across restart
      const opUnknown = await rt1.authorizeOperation({
        userAddress: userKp.address,
        clientKey: 'p3_3_unknown_timeout',
        operationType: 'ENTER_PAIR',
        requestedNotionalQuoteAtomic: 5_000_000n,
        expectedFundingBps: 15n,
        requestedSlippageBps: 100n,
        userInstructionText: 'Perp post-submit timeout test',
      });
      const unknownOpId = opUnknown.operation!.operationId;
      rt1.service.markLegSigned(unknownOpId, 'spot', 'sig_spot_confirmed_1');
      rt1.service.markLegSubmitted(unknownOpId, 'spot', 'CONFIRMED');
      rt1.service.recordLegReceipt({
        operationId: unknownOpId,
        leg: 'spot',
        signature: 'sig_spot_confirmed_1',
        slot: 10n,
        feeLamports: 5000n,
        actualUsdcDeltaAtomic: -5_000_000n,
        actualSolDeltaLamports: 35_000_000n,
        verifiedAtMs: Date.now(),
      });

      // Persist perp binding & signature BEFORE timeout
      rt1.store.savePreparedActionBinding({
        operationId: unknownOpId,
        leg: 'perp',
        ownerId: userKp.address,
        accountId: userKp.address,
        strategyId: `strat_${unknownOpId}`,
        environment: 'LOCAL_SURFPOOL',
        operationType: 'ENTER_PAIR',
        actionType: 'PHOENIX_PERP_SHORT_FROM_ACTUAL_SPOT',
        boundAmountAtomic: 3n,
        assetMint: 'So11111111111111111111111111111111111111112',
        policyVersion: 1,
        accountRevision: 1,
        messageBytesB64: 'bW9ja3BlcnA=',
        blockhash: 'bh_expired_1',
        lastValidBlockHeight: 50n,
        preparedAtMs: Date.now(),
      });
      rt1.service.markLegSigned(unknownOpId, 'perp', 'sig_perp_timed_out_1');
      rt1.service.markLegSubmitted(unknownOpId, 'perp', 'UNKNOWN');
      rt1.service.markOutcomeUnknown(unknownOpId, 'Transaction sig_perp_timed_out_1 confirm timeout');
      rt1.store.close();

      // Genuine new runtime instance (simulating server process restart on same SQLite DB)
      rt2 = new VidaTradeRuntime({ dbPath });
      seedMockRuntimeState(rt2, userKp.address, { getTraderCollateral: () => 15_000_000n });

      const dashAfterRestart = (await rt2.getDashboardState(userKp.address)) as {
        operations: { operationId: string; failureClassification: string; permittedRecoveryActions: string[] }[];
      };
      const restoredOp = dashAfterRestart.operations.find((o) => o.operationId === unknownOpId)!;
      assert.equal(restoredOp.failureClassification, 'UNKNOWN_TX_OUTCOME');
      assert.deepEqual(restoredOp.permittedRecoveryActions, ['RECONCILE_INFLIGHT_OPERATION']);

      // Unwind AND replacement perp MUST BOTH BE BLOCKED while perp outcome is UNKNOWN
      await assert.rejects(
        () =>
          rt2!.prepareLegTransaction({
            operationId: unknownOpId,
            leg: 'recovery_spot',
            userAddress: userKp.address,
          }),
        (err: unknown) =>
          err instanceof DomainConflictError &&
          err.code === 'RECONCILIATION_REQUIRED_BEFORE_RECOVERY',
      );
      await assert.rejects(
        () =>
          rt2!.prepareLegTransaction({
            operationId: unknownOpId,
            leg: 'perp',
            userAddress: userKp.address,
          }),
        (err: unknown) =>
          err instanceof DomainConflictError &&
          err.code === 'RECONCILIATION_REQUIRED_BEFORE_RECOVERY',
      );

      // Reconcile against mock RPC proving blockhash expired with zero on-chain confirmation -> unlocks unwind!
      rt2.transport.getSignatureConfirmationStatus = async () => ({ found: false });
      rt2.transport.getBlockHeight = async () => 55n; // > lastValidBlockHeight (50)

      const recRes = (await rt2.reconcileInflightOperation({
        operationId: unknownOpId,
        userAddress: userKp.address,
      })) as {
        resolved: boolean;
        resolution: string;
        operation: { failureClassification: string; perpTxLifecycle: string };
        permittedRecoveryActions: string[];
      };
      assert.equal(recRes.resolved, true);
      assert.equal(recRes.resolution, 'EXPIRED_NOT_LANDED');
      assert.equal(recRes.operation.perpTxLifecycle, 'EXPIRED');
      assert.equal(recRes.operation.failureClassification, 'PARTIAL_EXECUTION');
      assert.ok(recRes.permittedRecoveryActions.includes('UNWIND_ATTRIBUTED_SPOT_SOL'));
    } finally {
      if (rt2) rt2.store.close();
      else {
        try {
          rt1.store.close();
        } catch {
          // already closed
        }
      }
    }
  }),
);

test(
  'P3.4 — Wallet-signed challenge auth, replay/expiry/wrong-signer rejection, cross-account isolation & prepared tx binding enforcement',
  withTempDb(async (dbPath) => {
    const rt = new VidaTradeRuntime({ dbPath });
    try {
      // Deterministic test keypairs for Ed25519 message signing via @solana/kit signBytes
      const ownerA = await generateKeyPairSigner();
      const ownerB = await generateKeyPairSigner();

      // 1) Valid signature over canonical challenge succeeds and creates valid session
      const ch = issueWalletAuthChallenge(rt.store, {
        address: ownerA.address,
        nowMs: 1_000_000,
        ttlMs: 300_000,
      });
      const sigA = await signBytes(
        ownerA.keyPair.privateKey,
        new Uint8Array(Buffer.from(ch.message, 'utf8')),
      );
      const sigB64 = Buffer.from(sigA).toString('base64');

      const sessionRes = await verifyWalletAuthChallengeAndCreateSession(rt.store, {
        address: ownerA.address,
        nonce: ch.nonce,
        signatureBase64: sigB64,
        nowMs: 1_010_000,
      });
      assert.equal(sessionRes.authenticatedAddress, ownerA.address);
      assert.ok(resolveAuthenticatedSession(rt.store, sessionRes.sessionToken, 1_020_000));

      // 2) Replaying exact same nonce fails cleanly (401 CHALLENGE_REPLAYED)
      await assert.rejects(
        () =>
          verifyWalletAuthChallengeAndCreateSession(rt.store, {
            address: ownerA.address,
            nonce: ch.nonce,
            signatureBase64: sigB64,
            nowMs: 1_020_000,
          }),
        (err: unknown) => err instanceof AuthError && err.code === 'CHALLENGE_REPLAYED',
      );

      // 3) Expired challenge rejected
      const chExpired = issueWalletAuthChallenge(rt.store, {
        address: ownerA.address,
        nowMs: 2_000_000,
        ttlMs: 1000,
      });
      const sigExpired = Buffer.from(
        await signBytes(
          ownerA.keyPair.privateKey,
          new Uint8Array(Buffer.from(chExpired.message, 'utf8')),
        ),
      ).toString('base64');
      await assert.rejects(
        () =>
          verifyWalletAuthChallengeAndCreateSession(rt.store, {
            address: ownerA.address,
            nonce: chExpired.nonce,
            signatureBase64: sigExpired,
            nowMs: 2_005_000,
          }),
        (err: unknown) => err instanceof AuthError && err.code === 'CHALLENGE_EXPIRED',
      );

      // 4) Wrong signer forging ownerA's challenge rejected
      const chWrong = issueWalletAuthChallenge(rt.store, { address: ownerA.address });
      const sigByB = Buffer.from(
        await signBytes(
          ownerB.keyPair.privateKey,
          new Uint8Array(Buffer.from(chWrong.message, 'utf8')),
        ),
      ).toString('base64');
      await assert.rejects(
        () =>
          verifyWalletAuthChallengeAndCreateSession(rt.store, {
            address: ownerA.address,
            nonce: chWrong.nonce,
            signatureBase64: sigByB,
          }),
        (err: unknown) => err instanceof AuthError && err.code === 'INVALID_CHALLENGE_SIGNATURE',
      );

      // 5) Missing authenticatedActorId blocked at service layer (401)
      seedMockRuntimeState(rt, ownerA.address, { getTraderCollateral: () => 0n });
      seedMockRuntimeState(rt, ownerB.address, { getTraderCollateral: () => 0n });
      await rt.syncAuthoritativeAccount(ownerA.address);
      const unauthProj = rt.service.submitAction({
        clientKey: 'unauth_req_1',
        ownerId: ownerA.address,
        routeId: 'surfpool_local_jupiter_v2_phoenix_rise',
        canonicalPayloadHash: 'h1',
        operationType: 'ENTER_PAIR',
        decisionInput: {
          accountId: ownerA.address,
          accountRevision: 1,
          productMode: 'TRADE',
          controlMode: 'MANUAL',
          operationType: 'ENTER_PAIR',
          environment: 'LOCAL_SURFPOOL',
          dataFreshness: 'CURRENT',
          authorityState: 'VALID',
          automationState: 'ENABLED',
          policy: rt.service.getAuthoritativeAccountState(ownerA.address)!.policy,
          requestedNotionalQuoteAtomic: 5_000_000n,
          availableFreeQuoteAtomic: 25_000_000n,
          expectedFundingBps: 15n,
          requestedSlippageBps: 100n,
          userInstructionText: 'Unauthenticated call',
          userPaused: false,
        },
      });
      assert.equal(unauthProj.httpStatus, 401);
      assert.ok(unauthProj.reasonCodes.includes('UNAUTHENTICATED_ACTOR'));

      // 6) Cross-account strategyId and unauthorized action type rejected
      const enterA = await rt.authorizeOperation({
        userAddress: ownerA.address,
        clientKey: 'auth_a_1',
        operationType: 'ENTER_PAIR',
        requestedNotionalQuoteAtomic: 5_000_000n,
        expectedFundingBps: 15n,
        requestedSlippageBps: 100n,
        userInstructionText: 'Owner A strategy',
      });
      const opAId = enterA.operation!.operationId;
      const stratAId = `strat_${opAId}`;

      await assert.rejects(
        () =>
          rt.authorizeOperation({
            userAddress: ownerB.address,
            clientKey: 'cross_acct_exit',
            operationType: 'EXIT_PAIR',
            requestedNotionalQuoteAtomic: 5_000_000n,
            expectedFundingBps: 0n,
            requestedSlippageBps: 100n,
            userInstructionText: 'Owner B tries closing Owner A strategy',
            strategyId: stratAId,
          }),
        (err: unknown) =>
          err instanceof DomainConflictError && err.code === 'CROSS_ACCOUNT_STRATEGY_FORBIDDEN',
      );

      // Unauthorized leg on ENTER_PAIR op (e.g. requesting 'withdraw' on an ENTER_PAIR op) rejected
      await assert.rejects(
        () =>
          rt.prepareLegTransaction({
            operationId: opAId,
            leg: 'withdraw',
            userAddress: ownerA.address,
            strategyId: stratAId,
          }),
        (err: unknown) =>
          err instanceof DomainConflictError && err.code === 'UNAUTHORIZED_ACTION_FOR_OPERATION',
      );

      // 7) Stale policyVersion rejected before execution
      const currentAcctA = rt.service.getAuthoritativeAccountState(ownerA.address)!;
      rt.service.setAuthoritativeAccountState(ownerA.address, {
        ...currentAcctA,
        policy: { ...currentAcctA.policy, policyVersion: 2 },
      });
      await assert.rejects(
        () =>
          rt.prepareLegTransaction({
            operationId: opAId,
            leg: 'spot',
            userAddress: ownerA.address,
          }),
        (err: unknown) => err instanceof DomainConflictError && err.code === 'STALE_POLICY_VERSION',
      );
    } finally {
      rt.store.close();
    }
  }),
);
