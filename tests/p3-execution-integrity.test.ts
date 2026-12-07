import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  partiallySignTransaction,
  getTransactionDecoder,
  type Transaction,
} from '@solana/kit';
import { MAINNET_USDC_MINT, WSOL_MINT } from '../src/adapters/jupiter-spot.js';
import {
  computeConservativePerpPriceBound,
  PHOENIX_FAKE_USDC_MINT,
  PHOENIX_SOL_LOT_SIZE_ATOMS,
  PhoenixPriceBoundError,
} from '../src/adapters/phoenix-perp.js';
import { DomainConflictError } from '../src/domain/coordinator.js';
import { VidaTradeRuntime } from '../src/runtime/trade-service.js';
import { BrowserWalletError, connectStandardWallet } from '../src/wallet/browser-wallet-standard.js';

function withTempDb(fn: (dir: string, dbPath: string) => Promise<void> | void) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vida-p3-exec-'));
    const dbPath = join(dir, 'vida-exec-test.sqlite');
    try {
      await fn(dir, dbPath);
    } finally {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
      } catch {
        // ignore transient Windows SQLite cleanup lock
      }
    }
  };
}

function seedDeterministicMocks(
  rt: VidaTradeRuntime,
  opts: {
    getTraderCollateral: () => bigint;
    getSignedBaseLots?: () => bigint;
    getUnresolvedOrders?: () => number;
    bestBidTicks?: () => bigint | null;
    bestAskTicks?: () => bigint | null;
    mainnetUsdc?: bigint;
    fakeUsdc?: bigint;
  },
) {
  rt.transport.getSolBalance = async () => 2_000_000_000n;
  rt.transport.getTokenBalance = async (_owner, mint) =>
    String(mint) === MAINNET_USDC_MINT ? (opts.mainnetUsdc ?? 25_000_000n) : (opts.fakeUsdc ?? 50_000_000n);
  rt.transport.getBlockHeight = async () => 100n;
  rt.transport.getProcessedSlot = async () => 50n;
  rt.transport.getRecentSignaturesForAddress = async () => [];
  rt.phoenix.readLiveSolMarketSnapshot = async () => {
    const bidTicks = opts.bestBidTicks ? opts.bestBidTicks() : 149_500n;
    const askTicks = opts.bestAskTicks ? opts.bestAskTicks() : 150_500n;
    return {
      symbol: 'SOL',
      marketAddress: 'mock_sol_perp',
      status: 1,
      bestBidUsd: bidTicks !== null ? Number(bidTicks) / 1000 : null,
      bestAskUsd: askTicks !== null ? Number(askTicks) / 1000 : null,
      bestBidTicks: bidTicks,
      bestAskTicks: askTicks,
      tickSizeInQuoteLotsPerBaseLot: 10n,
      midUsd:
        bidTicks !== null && askTicks !== null ? (Number(bidTicks) + Number(askTicks)) / 2000 : null,
      bidDepthBaseLots: 1000n,
      askDepthBaseLots: 1000n,
      baseLotDecimals: 2,
      lotSizeAtoms: PHOENIX_SOL_LOT_SIZE_ATOMS,
      defaultTakerFeeMicro: 500,
      orderbookLastUpdateSlot: 45n,
      currentSlot: 50n,
      fundingStatus: 'UNAVAILABLE_LOCAL_FIXTURE',
      observedAtMs: Date.now(),
    };
  };
  rt.phoenix.resolveUserTraderInfo = async (addr: string) => {
    const lots = opts.getSignedBaseLots ? opts.getSignedBaseLots() : 0n;
    return {
      authority: addr,
      traderAccount: `trader_${addr.slice(0, 8)}`,
      fakeUsdcAta: `fake_ata_${addr.slice(0, 8)}`,
      phoenixCollateralAta: `phx_ata_${addr.slice(0, 8)}`,
      isOnboarded: true,
      signedBaseLots: lots,
      signedBaseAtoms: lots * PHOENIX_SOL_LOT_SIZE_ATOMS,
      quoteLotCollateral: opts.getTraderCollateral(),
      unresolvedOrderCount: opts.getUnresolvedOrders ? opts.getUnresolvedOrders() : 0,
      flags: 1,
      fakeUsdcWalletBalance: opts.fakeUsdc ?? 50_000_000n,
    };
  };
}

function mockJupiterSpotQuoteAndPrep(
  rt: VidaTradeRuntime,
  opts?: { outAmountAtomic?: () => bigint; blockhash?: () => string; userKeyPairPromise?: Promise<CryptoKeyPair> },
) {
  let quoteSeq = 0;
  rt.jupiter.fetchQuoteAndInstructions = async (p) => {
    quoteSeq += 1;
    return {
      quoteId: `mock_q_${quoteSeq}`,
      intent: p.intent,
      inputMint: String(p.inputMint),
      outputMint: String(p.outputMint),
      inAmountAtomic: p.amountAtomic,
      expectedOutAmountAtomic: opts?.outAmountAtomic ? opts.outAmountAtomic() : 33_333_333n,
      slippageBps: BigInt(p.slippageBps),
      priceImpactPct: '0.01',
      quotedAtMs: Date.now(),
      expiresAtMs: Date.now() + 60_000,
      swapInstructionsPayload: { setupInstructions: [], swapInstruction: {}, computeBudgetInstructions: [] },
      rawQuoteResponse: {},
    } as never;
  };
}

async function signUnsignedWireWithKp(unsignedTxBase64: string, kp: CryptoKeyPair): Promise<string> {
  const tx = getTransactionDecoder().decode(new Uint8Array(Buffer.from(unsignedTxBase64, 'base64')));
  const signedTx: Transaction = await partiallySignTransaction([kp], tx);
  return getBase64EncodedWireTransaction(signedTx);
}

test(
  'P3.5 — Confirmed leg cannot re-prepare, concurrent prepares share single attempt, and cumulative exit/withdraw caps hold',
  withTempDb(async (_dir, dbPath) => {
    const rt = new VidaTradeRuntime({ dbPath });
    try {
      const userKp = await generateKeyPairSigner();
      let collateral = 0n;
      let signedLots = 0n;
      seedDeterministicMocks(rt, {
        getTraderCollateral: () => collateral,
        getSignedBaseLots: () => signedLots,
      });
      mockJupiterSpotQuoteAndPrep(rt, { outAmountAtomic: () => 33_333_333n });

      // Mock Jupiter unsigned tx preparation with real v0 message wire using recent blockhash from transport
      const {
        compileTransaction,
        createTransactionMessage,
        pipe,
        setTransactionMessageFeePayer,
        setTransactionMessageLifetimeUsingBlockhash,
        blockhash,
      } = await import('@solana/kit');

      let bhSeq = 0;
      rt.jupiter.prepareUnsignedSwap = async (userAddr, quote) => {
        bhSeq += 1;
        const msg = pipe(
          createTransactionMessage({ version: 0 }),
          (m) => setTransactionMessageFeePayer(userKp.address, m),
          (m) =>
            setTransactionMessageLifetimeUsingBlockhash(
              { blockhash: blockhash('11111111111111111111111111111112'), lastValidBlockHeight: 200n },
              m,
            ),
        );
        const compiled = compileTransaction(msg);
        const wireB64 = getBase64EncodedWireTransaction(compiled);
        return {
          tx: compiled,
          wireBase64: wireB64,
          wireBytes: new Uint8Array(Buffer.from(wireB64, 'base64')),
          messageBytesB64: Buffer.from(compiled.messageBytes).toString('base64'),
          feePayer: userAddr,
          requiredSigners: [userAddr],
          blockhash: `bh_spot_${bhSeq}`,
          lastValidBlockHeight: 200n,
          quoteId: quote.quoteId,
        };
      };

      let perpBuildCalls = 0;
      rt.phoenix.prepareUnsignedDepositCollateral = async (p) => {
        const msg = pipe(
          createTransactionMessage({ version: 0 }),
          (m) => setTransactionMessageFeePayer(userKp.address, m),
          (m) =>
            setTransactionMessageLifetimeUsingBlockhash(
              { blockhash: blockhash('11111111111111111111111111111112'), lastValidBlockHeight: 200n },
              m,
            ),
        );
        const compiled = compileTransaction(msg);
        const wireB64 = getBase64EncodedWireTransaction(compiled);
        return {
          tx: compiled,
          wireBase64: wireB64,
          wireBytes: new Uint8Array(Buffer.from(wireB64, 'base64')),
          messageBytesB64: Buffer.from(compiled.messageBytes).toString('base64'),
          feePayer: p.userAddress,
          requiredSigners: [p.userAddress],
          blockhash: 'bh_dep_1',
          lastValidBlockHeight: 200n,
        };
      };
      rt.phoenix.prepareUnsignedSolMarketOrder = async (p) => {
        perpBuildCalls += 1;
        const msg = pipe(
          createTransactionMessage({ version: 0 }),
          (m) => setTransactionMessageFeePayer(userKp.address, m),
          (m) =>
            setTransactionMessageLifetimeUsingBlockhash(
              { blockhash: blockhash('11111111111111111111111111111112'), lastValidBlockHeight: 200n },
              m,
            ),
        );
        const compiled = compileTransaction(msg);
        const wireB64 = getBase64EncodedWireTransaction(compiled);
        return {
          tx: compiled,
          wireBase64: wireB64,
          wireBytes: new Uint8Array(Buffer.from(wireB64, 'base64')),
          messageBytesB64: Buffer.from(compiled.messageBytes).toString('base64'),
          feePayer: p.userAddress,
          requiredSigners: [p.userAddress],
          blockhash: 'bh_perp_1',
          lastValidBlockHeight: 200n,
        };
      };

      let broadcastCount = 0;
      rt.transport.broadcastAndConfirm = async (_wire, sig) => {
        broadcastCount += 1;
        return { signature: sig ?? 'mock_sig', slot: 55n, feeLamports: 5000n, confirmationStatus: 'confirmed' as const };
      };
      let depositMode = true;
      rt.transport.getParsedTransactionReceipt = async () =>
        depositMode
          ? {
              slot: 54n,
              feeLamports: 5000n,
              err: null,
              accountKeys: [userKp.address],
              preBalances: [2_000_000_000n],
              postBalances: [1_999_995_000n],
              innerInstructions: [],
              preTokenBalances: [
                {
                  accountIndex: 1,
                  mint: PHOENIX_FAKE_USDC_MINT,
                  owner: userKp.address,
                  uiTokenAmount: { amount: '50000000', decimals: 6 },
                },
              ],
              postTokenBalances: [
                {
                  accountIndex: 1,
                  mint: PHOENIX_FAKE_USDC_MINT,
                  owner: userKp.address,
                  uiTokenAmount: { amount: '35000000', decimals: 6 },
                },
              ],
            }
          : {
              slot: 55n,
              feeLamports: 5000n,
              err: null,
              accountKeys: [userKp.address],
              preBalances: [2_000_000_000n],
              postBalances: [2_033_328_333n],
              innerInstructions: [],
              preTokenBalances: [
                {
                  accountIndex: 1,
                  mint: MAINNET_USDC_MINT,
                  owner: userKp.address,
                  uiTokenAmount: { amount: '25000000', decimals: 6 },
                },
              ],
              postTokenBalances: [
                {
                  accountIndex: 1,
                  mint: MAINNET_USDC_MINT,
                  owner: userKp.address,
                  uiTokenAmount: { amount: '20000000', decimals: 6 },
                },
                {
                  accountIndex: 2,
                  mint: WSOL_MINT,
                  owner: userKp.address,
                  uiTokenAmount: { amount: '33333333', decimals: 9 },
                },
              ],
            };

      const auth = await rt.authorizeOperation({
        userAddress: userKp.address,
        clientKey: 'p3_5_enter',
        operationType: 'ENTER_PAIR',
        requestedNotionalQuoteAtomic: 5_000_000n,
        expectedFundingBps: 15n,
        requestedSlippageBps: 100n,
        userInstructionText: 'Test exact-once leg transition & concurrency',
        perpDepositFakeUsdcAtomic: 15_000_000n,
      });
      const opId = auth.operation!.operationId;
      const stratId = `strat_${opId}`;

      // Confirm deposit leg first
      const prepDep = await rt.prepareLegTransaction({
        operationId: opId,
        leg: 'deposit',
        userAddress: userKp.address,
        strategyId: stratId,
        depositAmountFakeUsdcAtomic: 15_000_000n,
      });
      const signedDep = await signUnsignedWireWithKp(prepDep.unsignedTxBase64, userKp.keyPair);
      collateral = 15_000_000n;
      await rt.submitSignedLeg({
        operationId: opId,
        leg: 'deposit',
        userAddress: userKp.address,
        signedTxBase64: signedDep,
        strategyId: stratId,
      });
      depositMode = false;
      broadcastCount = 0;

      // Strict ordering: cannot prepare 'perp' BEFORE 'spot' is CONFIRMED
      await assert.rejects(
        () =>
          rt.prepareLegTransaction({
            operationId: opId,
            leg: 'perp',
            userAddress: userKp.address,
            strategyId: stratId,
          }),
        (err: unknown) => err instanceof DomainConflictError && err.code === 'PERP_REQUIRES_CONFIRMED_SPOT_FIRST',
      );

      // Concurrent prepareLegTransaction('spot') must serialize under per-account lock & produce 1 attempt!
      const [p1, p2] = await Promise.all([
        rt.prepareLegTransaction({ operationId: opId, leg: 'spot', userAddress: userKp.address, strategyId: stratId }),
        rt.prepareLegTransaction({ operationId: opId, leg: 'spot', userAddress: userKp.address, strategyId: stratId }),
      ]);
      assert.equal(p1.messageBytesB64, p2.messageBytesB64);
      assert.equal(p1.attemptNo, 1);
      assert.equal(p2.idempotentPrepare, true);
      assert.equal(rt.store.loadLegAttempts(opId, 'spot').length, 1);

      const signedSpot = await signUnsignedWireWithKp(p1.unsignedTxBase64, userKp.keyPair);
      await rt.submitSignedLeg({
        operationId: opId,
        leg: 'spot',
        userAddress: userKp.address,
        signedTxBase64: signedSpot,
        strategyId: stratId,
      });
      assert.equal(broadcastCount, 1);

      // Exact replay of already-CONFIRMED spot tx MUST be idempotent without incrementing broadcastCount or ledger events!
      const replayRes = (await rt.submitSignedLeg({
        operationId: opId,
        leg: 'spot',
        userAddress: userKp.address,
        signedTxBase64: signedSpot,
        strategyId: stratId,
      })) as { idempotentReplay?: boolean };
      assert.equal(replayRes.idempotentReplay, true);
      assert.equal(broadcastCount, 1);

      // Confirmed spot leg CANNOT be re-prepared again!
      await assert.rejects(
        () =>
          rt.prepareLegTransaction({
            operationId: opId,
            leg: 'spot',
            userAddress: userKp.address,
            strategyId: stratId,
          }),
        (err: unknown) => err instanceof DomainConflictError && err.code === 'LEG_ALREADY_CONFIRMED',
      );

      // Prepare & submit perp leg cleanly (-3 lots for 33,333,333 lamports = 0.03 SOL)
      const prepPerp = await rt.prepareLegTransaction({
        operationId: opId,
        leg: 'perp',
        userAddress: userKp.address,
        strategyId: stratId,
      });
      assert.equal(perpBuildCalls, 1);
      const signedPerp = await signUnsignedWireWithKp(prepPerp.unsignedTxBase64, userKp.keyPair);
      signedLots = -3n;
      await rt.submitSignedLeg({
        operationId: opId,
        leg: 'perp',
        userAddress: userKp.address,
        signedTxBase64: signedPerp,
        strategyId: stratId,
      });
      assert.equal(broadcastCount, 2);

      // Authorize 50% partial exit -> cannot open a second concurrent exit while exit1 is pending!
      const exit1 = await rt.authorizeOperation({
        userAddress: userKp.address,
        clientKey: 'p3_5_exit_1',
        operationType: 'EXIT_PAIR',
        requestedNotionalQuoteAtomic: 5_000_000n,
        expectedFundingBps: 0n,
        requestedSlippageBps: 100n,
        userInstructionText: 'Partial exit 1 lot',
        strategyId: stratId,
        closeBaseLots: 1n,
      });
      assert.equal(exit1.businessStatus, 'ALLOW');

      // Cannot prepare EXIT_PAIR spot before EXIT_PAIR perp reduceOnly is confirmed!
      await assert.rejects(
        () =>
          rt.prepareLegTransaction({
            operationId: exit1.operation!.operationId,
            leg: 'spot',
            userAddress: userKp.address,
            strategyId: stratId,
          }),
        (err: unknown) =>
          err instanceof DomainConflictError &&
          err.code === 'PERP_CLOSE_REQUIRED_BEFORE_SPOT_EXIT',
      );

      // Strategy is EXITING so competing exit is blocked first by STRATEGY_NOT_OPEN;
      // and even if lifecycle were OPEN while exit1 is active, PENDING_EXIT_OPERATION_EXISTS still blocks!
      await assert.rejects(
        () =>
          rt.authorizeOperation({
            userAddress: userKp.address,
            clientKey: 'p3_5_exit_2_blocked_state',
            operationType: 'EXIT_PAIR',
            requestedNotionalQuoteAtomic: 5_000_000n,
            expectedFundingBps: 0n,
            requestedSlippageBps: 100n,
            userInstructionText: 'Competing exit blocked while EXITING',
            strategyId: stratId,
            closeBaseLots: 1n,
          }),
        (err: unknown) => err instanceof DomainConflictError && err.code === 'STRATEGY_NOT_OPEN',
      );
      const sExiting = rt.store.loadStrategies(userKp.address)[0];
      (rt as unknown as { saveStrategy: Function }).saveStrategy({ ...sExiting, lifecycle: 'OPEN' });
      await assert.rejects(
        () =>
          rt.authorizeOperation({
            userAddress: userKp.address,
            clientKey: 'p3_5_exit_2_blocked',
            operationType: 'EXIT_PAIR',
            requestedNotionalQuoteAtomic: 5_000_000n,
            expectedFundingBps: 0n,
            requestedSlippageBps: 100n,
            userInstructionText: 'Competing exit blocked',
            strategyId: stratId,
            closeBaseLots: 1n,
          }),
        (err: unknown) => err instanceof DomainConflictError && err.code === 'PENDING_EXIT_OPERATION_EXISTS',
      );

      // Force strategy to CLOSED with 15M attributable and test cumulative WITHDRAW cap across multiple pending ops
      const s = rt.store.loadStrategies(userKp.address)[0];
      rt.coordinator.reconcileTerminal(exit1.operation!.operationId, 'FAILED', 'FAILED');
      (rt as unknown as { saveStrategy: Function }).saveStrategy({
        ...s,
        lifecycle: 'CLOSED',
        attributedSpotAtoms: 0n,
        signedPerpBaseLots: 0n,
        signedPerpBaseAtoms: 0n,
        contributedPerpCollateralAtomic: 15_000_000n,
        attributableRemainingCollateralAtomic: 15_000_000n,
        lastReconciledTraderCollateralAtomic: 15_000_000n,
        lastReconciledPerpBaseLots: 0n,
      });
      signedLots = 0n;

      const wd1 = await rt.authorizeOperation({
        userAddress: userKp.address,
        clientKey: 'p3_5_wd_1',
        operationType: 'WITHDRAW',
        requestedNotionalQuoteAtomic: 10_000_000n,
        expectedFundingBps: 0n,
        requestedSlippageBps: 0n,
        userInstructionText: 'Partial withdraw 10 fakeUsdc',
        strategyId: stratId,
        withdrawMode: 'EXACT_NET',
      });
      assert.equal(wd1.businessStatus, 'ALLOW');

      // Remaining entitlement is 5_000_000n -> requesting 6_000_000n MUST fail!
      await assert.rejects(
        () =>
          rt.authorizeOperation({
            userAddress: userKp.address,
            clientKey: 'p3_5_wd_excess',
            operationType: 'WITHDRAW',
            requestedNotionalQuoteAtomic: 6_000_000n,
            expectedFundingBps: 0n,
            requestedSlippageBps: 0n,
            userInstructionText: 'Excess partial withdraw blocked',
            strategyId: stratId,
            withdrawMode: 'EXACT_NET',
          }),
        (err: unknown) =>
          err instanceof DomainConflictError &&
          err.code === 'EXCEEDS_REMAINING_WITHDRAWAL_ENTITLEMENT',
      );
    } finally {
      rt.store.close();
    }
  }),
);

test(
  'P3.6 — Rollback syncs RAM to SQLite, crash-point exits commit atomically on restart, and expiry + diverged account blocks blind retry',
  withTempDb(async (dir, dbPath) => {
    const rt = new VidaTradeRuntime({ dbPath });
    let rtClosed = false;
    try {
      const userKp = await generateKeyPairSigner();
      let collateral = 15_000_000n;
      let signedLots = 0n;
      let currentBh = 100n;
      seedDeterministicMocks(rt, {
        getTraderCollateral: () => collateral,
        getSignedBaseLots: () => signedLots,
      });
      rt.transport.getBlockHeight = async () => currentBh;

      const auth = await rt.authorizeOperation({
        userAddress: userKp.address,
        clientKey: 'p3_6_enter',
        operationType: 'ENTER_PAIR',
        requestedNotionalQuoteAtomic: 5_000_000n,
        expectedFundingBps: 15n,
        requestedSlippageBps: 100n,
        userInstructionText: 'Crash & rollback safety verification',
        perpDepositFakeUsdcAtomic: 15_000_000n,
      });
      const opId = auth.operation!.operationId;
      const stratId = `strat_${opId}`;

      // 1) Rollback test: mutate RAM + SQLite inside runAtomicStoreMutation and throw -> reloadFromStore restores RAM cleanly!
      assert.throws(() => {
        (rt as unknown as { runAtomicStoreMutation: (fn: () => void) => void }).runAtomicStoreMutation(() => {
          const s = rt.store.loadStrategies(userKp.address)[0];
          (rt as unknown as { saveStrategy: Function }).saveStrategy({
            ...s,
            attributedSpotAtoms: 999_999n,
          });
          throw new Error('SIMULATED_ROLLBACK_FAULT');
        });
      }, /SIMULATED_ROLLBACK_FAULT/);
      assert.equal(rt.store.loadStrategies(userKp.address)[0].attributedSpotAtoms, 0n);

      // 2) Child-process crash test with VIDA_TEST_CRASH_POINT=BEFORE_SETTLE_COMMIT (process.exit(137) mid-settlement)
      rt.store.savePreparedActionBinding({
        operationId: opId,
        leg: 'deposit',
        attemptNo: 1,
        ownerId: userKp.address,
        accountId: userKp.address,
        strategyId: stratId,
        environment: 'LOCAL_SURFPOOL',
        operationType: 'ENTER_PAIR',
        actionType: 'PHOENIX_DEPOSIT_COLLATERAL',
        boundAmountAtomic: 15_000_000n,
        assetMint: PHOENIX_FAKE_USDC_MINT,
        policyVersion: 1,
        accountRevision: 1,
        messageBytesB64: 'bW9jaw==',
        unsignedWireB64: 'bW9jaw==',
        blockhash: 'bh_crash',
        lastValidBlockHeight: 150n,
        preTraderSignedBaseLots: 0n,
        preTraderCollateralAtomic: 0n,
        preparedAtMs: Date.now(),
      });
      rt.service.markLegSigned(opId, 'deposit', 'sig_crash_deposit_1');
      rt.service.markLegSubmitted(opId, 'deposit', 'SUBMITTED');
      rt.store.close();
      rtClosed = true;

      const tradeServiceUrl = pathToFileURL(join(process.cwd(), 'src/runtime/trade-service.ts')).href;
      const crashScript = join(dir, 'crash-worker.mts');
      writeFileSync(
        crashScript,
        `import { VidaTradeRuntime } from ${JSON.stringify(tradeServiceUrl)};
(async () => {
  const rt = new VidaTradeRuntime({ dbPath: ${JSON.stringify(dbPath)} });
  rt.phoenix.resolveUserTraderInfo = async (addr) => ({
    authority: addr, traderAccount: 't1', fakeUsdcAta: 'f1', phoenixCollateralAta: 'p1',
    isOnboarded: true, signedBaseLots: 0n, signedBaseAtoms: 0n, quoteLotCollateral: 15_000_000n,
    unresolvedOrderCount: 0, flags: 1, fakeUsdcWalletBalance: 35_000_000n
  });
  rt.transport.getParsedTransactionReceipt = async () => ({
    slot: 60n, feeLamports: 5000n, err: null, accountKeys: [], preBalances: [], postBalances: [],
    preTokenBalances: [{ accountIndex: 1, mint: ${JSON.stringify(PHOENIX_FAKE_USDC_MINT)}, owner: ${JSON.stringify(userKp.address)}, uiTokenAmount: { amount: '50000000', decimals: 6 } }],
    postTokenBalances: [{ accountIndex: 1, mint: ${JSON.stringify(PHOENIX_FAKE_USDC_MINT)}, owner: ${JSON.stringify(userKp.address)}, uiTokenAmount: { amount: '35000000', decimals: 6 } }],
  });
  await rt.settleConfirmedDeposit({
    op: rt.coordinator.getOperation(${JSON.stringify(opId)})!,
    strat: rt.store.loadStrategies(${JSON.stringify(userKp.address)})[0],
    binding: rt.store.loadPreparedActionBinding(${JSON.stringify(opId)}, 'deposit')!,
    signature: 'sig_crash_deposit_1',
    slot: 60n,
    feeLamports: 5000n,
    userAddress: ${JSON.stringify(userKp.address)},
  });
})();`,
      );

      let crashedCode: number | null = null;
      try {
        execFileSync(process.execPath, ['--import', 'tsx', crashScript], {
          env: { ...process.env, VIDA_TEST_CRASH_POINT: 'BEFORE_SETTLE_COMMIT' },
          stdio: 'pipe',
        });
      } catch (e: unknown) {
        crashedCode = (e as { status?: number }).status ?? null;
      }
      assert.equal(crashedCode, 137);

      // Fresh runtime after crash: ZERO partial receipts, ZERO ledger events, contributed STILL 0!
      const rtAfterCrash = new VidaTradeRuntime({ dbPath });
      try {
        assert.equal(rtAfterCrash.coordinator.listReceipts(opId).length, 0);
        assert.equal(rtAfterCrash.store.loadLedgerEvents(userKp.address).length, 0);
        assert.equal(rtAfterCrash.store.loadStrategies(userKp.address)[0].contributedPerpCollateralAtomic, 0n);

        // 3) Reconcile via getRecentSignaturesForAddress when getSignatureConfirmationStatus says { found: false }!
        seedDeterministicMocks(rtAfterCrash, {
          getTraderCollateral: () => 15_000_000n,
          getSignedBaseLots: () => 0n,
        });
        rtAfterCrash.transport.getSignatureConfirmationStatus = async () => ({ found: false });
        rtAfterCrash.transport.getRecentSignaturesForAddress = async () => [
          { signature: 'sig_crash_deposit_1', slot: 60n, err: null, confirmationStatus: 'confirmed' },
        ];
        rtAfterCrash.transport.getParsedTransactionReceipt = async () => ({
          slot: 60n,
          feeLamports: 5000n,
          err: null,
          accountKeys: [],
          preBalances: [],
          postBalances: [],
          innerInstructions: [],
          preTokenBalances: [
            { accountIndex: 1, mint: PHOENIX_FAKE_USDC_MINT, owner: userKp.address, uiTokenAmount: { amount: '50000000', decimals: 6 } },
          ],
          postTokenBalances: [
            { accountIndex: 1, mint: PHOENIX_FAKE_USDC_MINT, owner: userKp.address, uiTokenAmount: { amount: '35000000', decimals: 6 } },
          ],
        });

        const recRes = (await rtAfterCrash.reconcileInflightOperation({
          operationId: opId,
          userAddress: userKp.address,
        })) as { resolution: string };
        assert.equal(recRes.resolution, 'CONFIRMED_ON_CHAIN');
        assert.equal(rtAfterCrash.store.loadStrategies(userKp.address)[0].contributedPerpCollateralAtomic, 15_000_000n);
        assert.equal(rtAfterCrash.store.loadLedgerEvents(userKp.address).length, 1);

        // 4) Blockhash expired + trader account diverged -> NEVER blindly mark EXPIRED_NOT_LANDED!
        rtAfterCrash.store.savePreparedActionBinding({
          operationId: opId,
          leg: 'perp',
          attemptNo: 1,
          ownerId: userKp.address,
          accountId: userKp.address,
          strategyId: stratId,
          environment: 'LOCAL_SURFPOOL',
          operationType: 'ENTER_PAIR',
          actionType: 'PHOENIX_PERP_SHORT_FROM_ACTUAL_SPOT',
          boundAmountAtomic: 3n,
          assetMint: WSOL_MINT,
          policyVersion: 1,
          accountRevision: rtAfterCrash.store.loadStrategies(userKp.address)[0] ? 2 : 1,
          messageBytesB64: 'bW9jaw==',
          unsignedWireB64: 'bW9jaw==',
          blockhash: 'bh_exp',
          lastValidBlockHeight: 150n,
          preTraderSignedBaseLots: 0n,
          preTraderCollateralAtomic: 15_000_000n,
          preparedAtMs: Date.now(),
        });
        rtAfterCrash.service.markLegSigned(opId, 'perp', 'sig_expired_diverged');
        rtAfterCrash.service.markLegSubmitted(opId, 'perp', 'UNKNOWN');
        rtAfterCrash.transport.getRecentSignaturesForAddress = async () => [];
        rtAfterCrash.transport.getBlockHeight = async () => 999n;
        // Simulate trader lots diverged on-chain (-3 lots vs 0n pre-snapshot)!
        seedDeterministicMocks(rtAfterCrash, {
          getTraderCollateral: () => 15_000_000n,
          getSignedBaseLots: () => -3n,
        });
        rtAfterCrash.transport.getSignatureConfirmationStatus = async () => ({ found: false });
        rtAfterCrash.transport.getRecentSignaturesForAddress = async () => [];
        rtAfterCrash.transport.getBlockHeight = async () => 999n;

        const divRes = (await rtAfterCrash.reconcileInflightOperation({
          operationId: opId,
          userAddress: userKp.address,
        })) as { resolved: boolean; resolution: string };
        assert.equal(divRes.resolved, false);
        assert.equal(divRes.resolution, 'EXPIRED_BLOCKHASH_REQUIRES_MANUAL_RECONCILIATION');
      } finally {
        rtAfterCrash.store.close();
      }
    } finally {
      if (!rtClosed) rt.store.close();
    }
  }),
);

test(
  'P3.7 — Conservative 150-bps tick bounds, missing book block, slippage escalation, adverse market & degraded quote guards',
  withTempDb(async (_dir, dbPath) => {
    // Pure tick math verification (no fake $140/$160 fallbacks!)
    const shortBound = computeConservativePerpPriceBound({
      side: 'SHORT',
      bestBidTicks: 149_500n,
      bestAskTicks: 150_500n,
      slippageBps: 100n,
      tickSizeInQuoteLotsPerBaseLot: 10n,
      baseLotDecimals: 2,
    });
    assert.equal(shortBound.limitTicks, 148_005n); // ceil_div_pos conservative bound for 100bps below 149_500 -> 148_005 ticks
    assert.equal(shortBound.priceLimitUsd, '148.005000');

    const longBound = computeConservativePerpPriceBound({
      side: 'LONG',
      bestBidTicks: 149_500n,
      bestAskTicks: 150_500n,
      slippageBps: 100n,
      tickSizeInQuoteLotsPerBaseLot: 10n,
      baseLotDecimals: 2,
    });
    assert.equal(longBound.limitTicks, 152_005n);
    assert.equal(longBound.priceLimitUsd, '152.005000');

    assert.throws(
      () =>
        computeConservativePerpPriceBound({
          side: 'SHORT',
          bestBidTicks: null,
          bestAskTicks: 150_500n,
          slippageBps: 100n,
          tickSizeInQuoteLotsPerBaseLot: 10n,
          baseLotDecimals: 2,
        }),
      (err: unknown) => err instanceof PhoenixPriceBoundError && err.code === 'MISSING_MARKET_BOOK_PRICE',
    );

    const rt = new VidaTradeRuntime({ dbPath });
    try {
      const userKp = await generateKeyPairSigner();
      let bidTicks: bigint | null = 149_500n;
      let jupOut = 33_333_333n;
      seedDeterministicMocks(rt, {
        getTraderCollateral: () => 0n,
        bestBidTicks: () => bidTicks,
        bestAskTicks: () => 150_500n,
      });
      mockJupiterSpotQuoteAndPrep(rt, { outAmountAtomic: () => jupOut });

      const preview = await rt.previewStrategyPlan({
        userAddress: userKp.address,
        spotUsdcAtomic: 5_000_000n,
        perpCollateralFakeUsdcAtomic: 0n,
        slippageBps: 100n,
        scenarioFundingBps: 15n,
        userInstructionText: 'Price bound test',
      });
      const auth = await rt.authorizeOperation({
        userAddress: userKp.address,
        clientKey: 'p3_7_enter',
        operationType: 'ENTER_PAIR',
        requestedNotionalQuoteAtomic: 5_000_000n,
        expectedFundingBps: 15n,
        requestedSlippageBps: 100n,
        userInstructionText: 'Price bound test',
        perpDepositFakeUsdcAtomic: 0n,
        quoteId: preview.quoteId,
      });
      const opId = auth.operation!.operationId;
      const stratId = `strat_${opId}`;

      // Missing orderbook ticks or slippage/adverse price checks after spot confirmed
      const op = rt.coordinator.getOperation(opId)!;
      op.spotTxLifecycle = 'CONFIRMED';
      op.reconciledSpotAtoms = 33_333_333n;
      rt.store.saveOperation(op);
      const s = rt.store.loadStrategies(userKp.address)[0];
      (rt as unknown as { saveStrategy: Function }).saveStrategy({ ...s, attributedSpotAtoms: 33_333_333n });

      // Slippage escalation above authorized max throws SLIPPAGE_EXCEEDS_AUTHORIZED_BOUND
      await assert.rejects(
        () =>
          rt.prepareLegTransaction({
            operationId: opId,
            leg: 'perp',
            userAddress: userKp.address,
            strategyId: stratId,
            slippageBps: 250,
          }),
        (err: unknown) => err instanceof DomainConflictError && err.code === 'SLIPPAGE_EXCEEDS_AUTHORIZED_BOUND',
      );

      // Adverse move of best bid below approvedPerpLimitTicks (148_000n) throws ADVERSE_MARKET_PRICE_OUTSIDE_BOUND
      bidTicks = 145_000n;
      await assert.rejects(
        () =>
          rt.prepareLegTransaction({
            operationId: opId,
            leg: 'perp',
            userAddress: userKp.address,
            strategyId: stratId,
          }),
        (err: unknown) => err instanceof DomainConflictError && err.code === 'ADVERSE_MARKET_PRICE_OUTSIDE_BOUND',
      );

      // Force quote refresh (evict cached quote) with degraded output -> throws REFRESHED_QUOTE_OUTSIDE_APPROVED_BOUND
      const op2 = rt.coordinator.getOperation(opId)!;
      op2.spotTxLifecycle = 'NOT_SUBMITTED';
      rt.store.saveOperation(op2);
      (rt as unknown as { quoteCache: Map<string, unknown> }).quoteCache.clear();
      jupOut = 10_000_000n; // way below minOut (33_333_333 * 9900 / 10000 = 33_000_000)
      await assert.rejects(
        () =>
          rt.prepareLegTransaction({
            operationId: opId,
            leg: 'spot',
            userAddress: userKp.address,
            strategyId: stratId,
          }),
        (err: unknown) =>
          err instanceof DomainConflictError && err.code === 'REFRESHED_QUOTE_OUTSIDE_APPROVED_BOUND',
      );
    } finally {
      rt.store.close();
    }
  }),
);

test(
  'P3.8 — Failed postconditions prevent SUCCEEDED, margin stays UNKNOWN without schedule, and oversold spot preserves negative residual',
  withTempDb(async (_dir, dbPath) => {
    const rt = new VidaTradeRuntime({ dbPath });
    try {
      const userKp = await generateKeyPairSigner();
      let collateral = 15_000_000n;
      let signedLots = 0n;
      let unresolved = 0;
      seedDeterministicMocks(rt, {
        getTraderCollateral: () => collateral,
        getSignedBaseLots: () => signedLots,
        getUnresolvedOrders: () => unresolved,
      });

      const auth = await rt.authorizeOperation({
        userAddress: userKp.address,
        clientKey: 'p3_8_enter',
        operationType: 'ENTER_PAIR',
        requestedNotionalQuoteAtomic: 5_000_000n,
        expectedFundingBps: 15n,
        requestedSlippageBps: 100n,
        userInstructionText: 'Postcondition test',
        perpDepositFakeUsdcAtomic: 15_000_000n,
      });
      // Now simulate adverse post-fill trader state with an unresolved resting order
      signedLots = -3n;
      unresolved = 1;
      const opId = auth.operation!.operationId;
      const stratId = `strat_${opId}`;
      const s0 = rt.store.loadStrategies(userKp.address)[0];
      (rt as unknown as { saveStrategy: Function }).saveStrategy({
        ...s0,
        attributedSpotAtoms: 33_333_333n,
        contributedPerpCollateralAtomic: 15_000_000n,
        perpDepositFakeUsdcAtomic: 15_000_000n,
      });
      const binding = {
        operationId: opId,
        leg: 'perp' as const,
        attemptNo: 1,
        ownerId: userKp.address,
        accountId: userKp.address,
        strategyId: stratId,
        environment: 'LOCAL_SURFPOOL' as const,
        operationType: 'ENTER_PAIR' as const,
        actionType: 'PHOENIX_PERP_SHORT_FROM_ACTUAL_SPOT',
        boundAmountAtomic: 3n,
        assetMint: WSOL_MINT,
        policyVersion: 1,
        accountRevision: 1,
        messageBytesB64: 'bW9jaw==',
        unsignedWireB64: 'bW9jaw==',
        blockhash: 'bh',
        lastValidBlockHeight: 200n,
        preparedAtMs: Date.now(),
      };
      rt.store.savePreparedActionBinding(binding);

      const settlePerp = (rt as unknown as { settleConfirmedPerp: Function }).settleConfirmedPerp.bind(rt);
      await assert.rejects(
        () =>
          settlePerp({
            op: rt.coordinator.getOperation(opId)!,
            strat: rt.store.loadStrategies(userKp.address)[0],
            binding,
            signature: 'sig_unresolved_orders',
            slot: 70n,
            feeLamports: 5000n,
            userAddress: userKp.address,
          }),
        (err: unknown) => err instanceof DomainConflictError && err.code === 'UNRESOLVED_PERP_ORDERS_REMAIN',
      );
      assert.notEqual(rt.coordinator.getOperation(opId)!.lifecycle, 'SUCCEEDED');

      // Clean fill -> SUCCEEDED, marginPolicyState === 'UNKNOWN', and open-position withdraw blocked
      unresolved = 0;
      const auth2 = await rt.authorizeOperation({
        userAddress: userKp.address,
        clientKey: 'p3_8_enter_ok',
        operationType: 'ENTER_PAIR',
        requestedNotionalQuoteAtomic: 5_000_000n,
        expectedFundingBps: 15n,
        requestedSlippageBps: 100n,
        userInstructionText: 'Clean fill margin UNKNOWN test',
        perpDepositFakeUsdcAtomic: 15_000_000n,
      }).catch(() => null);
      assert.equal(auth2, null); // blocked because first op/strategy still open/unknown; use clean op on opId
      rt.coordinator.markOutcomeUnknown(opId, 'reset');
      // Re-open cleanly on a second account for clean fill & oversold exit check
      const user2 = await generateKeyPairSigner();
      let u2Collat = 0n;
      let u2Lots = 0n;
      seedDeterministicMocks(rt, {
        getTraderCollateral: () => u2Collat,
        getSignedBaseLots: () => u2Lots,
        getUnresolvedOrders: () => 0,
      });
      const okEnter = await rt.authorizeOperation({
        userAddress: user2.address,
        clientKey: 'p3_8_u2_enter',
        operationType: 'ENTER_PAIR',
        requestedNotionalQuoteAtomic: 5_000_000n,
        expectedFundingBps: 15n,
        requestedSlippageBps: 100n,
        userInstructionText: 'Open UNKNOWN margin check',
        perpDepositFakeUsdcAtomic: 15_000_000n,
      });
      const okOpId = okEnter.operation!.operationId;
      const okStrat = rt.store.loadStrategies(user2.address)[0];
      (rt as unknown as { saveStrategy: Function }).saveStrategy({
        ...okStrat,
        attributedSpotAtoms: 33_333_333n,
        contributedPerpCollateralAtomic: 15_000_000n,
        perpDepositFakeUsdcAtomic: 15_000_000n,
      });
      u2Collat = 15_000_000n;
      u2Lots = -3n;
      const okBinding = { ...binding, operationId: okOpId, ownerId: user2.address, accountId: user2.address, strategyId: okStrat.strategyId };
      rt.store.savePreparedActionBinding(okBinding);
      rt.service.markLegSigned(okOpId, 'spot', 'sig_ok_spot');
      rt.service.markLegSubmitted(okOpId, 'spot', 'CONFIRMED');
      rt.service.markLegSigned(okOpId, 'perp', 'sig_ok_perp');
      await settlePerp({
        op: rt.coordinator.getOperation(okOpId)!,
        strat: rt.store.loadStrategies(user2.address)[0],
        binding: okBinding,
        signature: 'sig_ok_perp',
        slot: 71n,
        feeLamports: 5000n,
        userAddress: user2.address,
      });
      const settledStrat = rt.store.loadStrategies(user2.address)[0];
      assert.equal(settledStrat.marginPolicyState, 'UNKNOWN');

      // Open-position WITHDRAW must block with INCOMPLETE_MARGIN_METADATA_OPEN_WITHDRAW_BLOCKED
      await assert.rejects(
        () =>
          rt.authorizeOperation({
            userAddress: user2.address,
            clientKey: 'p3_8_open_wd_blocked',
            operationType: 'WITHDRAW',
            requestedNotionalQuoteAtomic: 5_000_000n,
            expectedFundingBps: 0n,
            requestedSlippageBps: 0n,
            userInstructionText: 'Open withdraw blocked without margin metadata',
            strategyId: settledStrat.strategyId,
          }),
        (err: unknown) =>
          err instanceof DomainConflictError &&
          err.code === 'INCOMPLETE_MARGIN_METADATA_OPEN_WITHDRAW_BLOCKED',
      );

      // Oversold spot exit discrepancy preserves negative attributedSpotAtoms (-10_000_000n) & marks ACCOUNTING_DISCREPANCY_OVERSOLD_SPOT
      const exitAuth = await rt.authorizeOperation({
        userAddress: user2.address,
        clientKey: 'p3_8_exit_oversell',
        operationType: 'EXIT_PAIR',
        requestedNotionalQuoteAtomic: 5_000_000n,
        expectedFundingBps: 0n,
        requestedSlippageBps: 100n,
        userInstructionText: 'Oversell exit check',
        strategyId: settledStrat.strategyId,
      });
      rt.transport.getParsedTransactionReceipt = async () => ({
        slot: 72n,
        feeLamports: 5000n,
        err: null,
        accountKeys: [user2.address],
        preBalances: [2_000_000_000n],
        postBalances: [1_950_000_000n], // sold ~50M lamports vs 33.3M attributed!
        innerInstructions: [],
        preTokenBalances: [{ accountIndex: 1, mint: MAINNET_USDC_MINT, owner: user2.address, uiTokenAmount: { amount: '20000000', decimals: 6 } }],
        postTokenBalances: [{ accountIndex: 1, mint: MAINNET_USDC_MINT, owner: user2.address, uiTokenAmount: { amount: '27500000', decimals: 6 } }],
      });
      const settleSpot = (rt as unknown as { settleConfirmedSpot: Function }).settleConfirmedSpot.bind(rt);
      await settleSpot({
        op: exitAuth.operation!,
        strat: rt.store.loadStrategies(user2.address)[0],
        signature: 'sig_oversold_spot',
        slot: 72n,
        feeLamports: 5000n,
        userAddress: user2.address,
      });
      const discStrat = rt.store.loadStrategies(user2.address)[0];
      assert.ok(discStrat.attributedSpotAtoms < 0n, 'negative attributedSpotAtoms must NOT be clamped to 0n');
      assert.equal(rt.coordinator.getOperation(exitAuth.operation!.operationId)!.lastErrorCode, 'ACCOUNTING_DISCREPANCY_OVERSOLD_SPOT');
    } finally {
      rt.store.close();
    }
  }),
);

test(
  'P3.9 — External perp blocks entry, external deposits pause automation & stay excluded, and connectStandardWallet refuses devnet/mainnet fallback',
  withTempDb(async (_dir, dbPath) => {
    // 1) Wallet chain guard forbids fallback when solana:localnet is absent
    const mockDevnetOnlyWallet = {
      name: 'MockWallet',
      icon: 'data:image/png;base64,',
      chains: ['solana:devnet', 'solana:mainnet'] as const,
      accounts: [],
      features: {
        'standard:connect': { version: '1.0.0', connect: async () => ({ accounts: [] }) },
        'standard:events': { version: '1.0.0', on: () => () => {} },
        'solana:signMessage': { version: '1.0.0', signMessage: async () => ({}) },
        'solana:signTransaction': { version: '1.0.0', signTransaction: async () => ({}) },
      },
    };
    await assert.rejects(
      () => connectStandardWallet(mockDevnetOnlyWallet as never),
      (err: unknown) => err instanceof BrowserWalletError && err.code === 'UNSUPPORTED_LOCALNET_CHAIN',
    );

    const rt = new VidaTradeRuntime({ dbPath });
    try {
      // 2) Pre-existing non-zero Phoenix perp blocks ENTER_PAIR with UNRELATED_PERP_POSITION_EXISTS
      const u1 = await generateKeyPairSigner();
      seedDeterministicMocks(rt, {
        getTraderCollateral: () => 20_000_000n,
        getSignedBaseLots: () => -5n,
      });
      await assert.rejects(
        () =>
          rt.authorizeOperation({
            userAddress: u1.address,
            clientKey: 'p3_9_unrelated_perp',
            operationType: 'ENTER_PAIR',
            requestedNotionalQuoteAtomic: 5_000_000n,
            expectedFundingBps: 15n,
            requestedSlippageBps: 100n,
            userInstructionText: 'Unrelated perp blocks entry',
            perpDepositFakeUsdcAtomic: 15_000_000n,
          }),
        (err: unknown) => err instanceof DomainConflictError && err.code === 'UNRELATED_PERP_POSITION_EXISTS',
      );

      // 3) External +10 fakeUsdc collateral deposit post-entry pauses automation, bumps revision, & stays excluded!
      const u2 = await generateKeyPairSigner();
      let u2Collat = 0n;
      seedDeterministicMocks(rt, {
        getTraderCollateral: () => u2Collat,
        getSignedBaseLots: () => 0n,
      });
      const auth = await rt.authorizeOperation({
        userAddress: u2.address,
        clientKey: 'p3_9_ext_enter',
        operationType: 'ENTER_PAIR',
        requestedNotionalQuoteAtomic: 5_000_000n,
        expectedFundingBps: 15n,
        requestedSlippageBps: 100n,
        userInstructionText: 'External deposit drift test',
        perpDepositFakeUsdcAtomic: 15_000_000n,
      });
      const sInit = rt.store.loadStrategies(u2.address)[0];
      u2Collat = 15_000_000n;
      (rt as unknown as { saveStrategy: Function }).saveStrategy({
        ...sInit,
        lifecycle: 'CLOSED',
        contributedPerpCollateralAtomic: 15_000_000n,
        perpDepositFakeUsdcAtomic: 15_000_000n,
        attributableRemainingCollateralAtomic: 15_000_000n,
        lastReconciledTraderCollateralAtomic: 15_000_000n,
        lastReconciledPerpBaseLots: 0n,
        venueCollateralAfterAtomic: 15_000_000n,
      });
      const syncedBefore = await rt.syncAuthoritativeAccount(u2.address);
      const revBefore = syncedBefore.account.accountRevision;

      // External actor deposits +10_000_000n fakeUsdc outside VIDA!
      u2Collat = 25_000_000n;
      const syncedAfter = await rt.syncAuthoritativeAccount(u2.address);
      assert.ok(syncedAfter.account.accountRevision > revBefore);
      assert.equal(syncedAfter.account.automationState, 'PAUSED_RECONCILIATION');

      const sAfter = rt.store.loadStrategies(u2.address)[0];
      assert.equal(sAfter.externalChangeStatus, 'EXTERNAL_DEPOSIT_DETECTED');
      assert.equal(sAfter.externalCollateralNetDeltaAtomic, 10_000_000n);
      assert.equal(sAfter.realizedPerpPnlAtomic, 0n); // external deposit is NOT profit!
      assert.equal(sAfter.attributableRemainingCollateralAtomic, 15_000_000n); // external deposit is NOT withdrawable!

      // Trying to withdraw 20_000_000n MUST fail because +10M is protected external collateral!
      await assert.rejects(
        () =>
          rt.authorizeOperation({
            userAddress: u2.address,
            clientKey: 'p3_9_wd_external',
            operationType: 'WITHDRAW',
            requestedNotionalQuoteAtomic: 20_000_000n,
            expectedFundingBps: 0n,
            requestedSlippageBps: 0n,
            userInstructionText: 'Withdraw touching external deposit must fail',
            strategyId: sAfter.strategyId,
          }),
        (err: unknown) =>
          err instanceof DomainConflictError &&
          err.code === 'EXCEEDS_ATTRIBUTABLE_STRATEGY_COLLATERAL',
      );
      void auth;
    } finally {
      rt.store.close();
    }
  }),
);
