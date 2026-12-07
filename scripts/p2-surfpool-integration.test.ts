import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  address,
  generateKeyPairSigner,
  getTransactionDecoder,
  getTransactionEncoder,
  signTransaction,
} from '@solana/kit';
import { VidaTradeRuntime } from '../src/runtime/trade-service.js';
import {
  JupiterSpotAdapter,
  MAINNET_USDC_MINT,
  WSOL_MINT,
} from '../src/adapters/jupiter-spot.js';
import {
  PhoenixPerpLocalAdapter,
  PHOENIX_SOL_LOT_SIZE_ATOMS,
} from '../src/adapters/phoenix-perp.js';
import { LocalSolanaTransport } from '../src/adapters/rpc.js';
import { DomainConflictError, OperationCoordinator } from '../src/domain/coordinator.js';
import { StrategyApplicationService, projectUiLabel } from '../src/domain/service.js';
import type { StrategyPolicy } from '../src/domain/types.js';
import { runP2LocalVerticalSlice } from '../src/execution/p2-local-slice.js';
import {
  handoffLegForWalletSignature,
  WalletSigningRejectedError,
  type BrowserWalletAdapter,
} from '../src/wallet/wallet-handoff.js';

const RPC_URL = process.env.VIDA_SURFPOOL_RPC_URL ?? 'http://127.0.0.1:8899';

const POLICY: StrategyPolicy = {
  policyVersion: 1,
  maxNotionalQuoteAtomic: 500_000_000n,
  minExpectedFundingBps: 5n,
  maxSlippageBps: 150n,
  requireCurrentData: true,
};

test('S2.1 — Full corrected VIDA funding strategy + reduceOnly exit + 150-slot Phoenix withdrawal on Surfpool', async () => {
  const receipt = await runP2LocalVerticalSlice({
    rpcUrl: RPC_URL,
    entryUsdcAtomic: 5_000_000n, // 5.00 USDC
    withdrawAmountAtoms: 1_000_000n,
  });

  // Entry bought SOL and opened short perp matching rounded actual fill
  assert.ok(receipt.actualPurchasedSpotSolLamports > 0n);
  assert.ok(receipt.perpShortSizedLots > 0n);
  assert.equal(receipt.openPerpBaseLots, -receipt.perpShortSizedLots);
  assert.equal(
    receipt.openResidualBaseAtoms,
    receipt.actualPurchasedSpotSolLamports + receipt.openPerpBaseAtoms,
  );
  assert.equal(receipt.openHedgePolicyState, 'WITHIN_POLICY');

  // Exit reduced perp to 0 and sold ONLY attributed spot SOL
  assert.equal(receipt.finalPerpBaseLots, 0n);
  assert.equal(receipt.spotSoldLamports, receipt.actualPurchasedSpotSolLamports);
  assert.equal(receipt.finalAttributedSpotAtoms, 0n);
  assert.equal(receipt.finalLifecycle, 'CLOSED');

  // Unrelated wallet SOL (>10 SOL) remained untouched except minor tx fees (< 0.001 SOL)
  const walletFeeSpent =
    receipt.unrelatedWalletSolBeforeLamports - receipt.unrelatedWalletSolAfterLamports;
  assert.ok(walletFeeSpent >= 0n && walletFeeSpent < 1_000_000n);

  // Jupiter USDC and Phoenix fakeUsdc remained distinct asset identities
  assert.notEqual(receipt.jupiterUsdcMint, receipt.phoenixFakeUsdcMint);

  // Cooldown rejected early withdrawal, time-travel enabled withdrawal, exact payout delivered
  assert.equal(receipt.earlyWithdrawRejected, true);
  assert.equal(receipt.withdrawDeliveredFakeUsdcAtomic, 1_000_000n);
  assert.equal(receipt.withdrawalStage, 'PAID');
});

test('S2.2 — ReduceOnly exit order rejects against real flat Phoenix Trader account on Surfpool', async () => {
  const transport = new LocalSolanaTransport(RPC_URL);
  const phoenix = new PhoenixPerpLocalAdapter(transport);
  await phoenix.initLocalSigners();

  const pos = await phoenix.readSolPosition('taker0');
  assert.equal(pos.signedBaseLots, 0n);

  await assert.rejects(
    () =>
      phoenix.signSolMarketOrder({
        actorName: 'taker0',
        side: 'LONG',
        baseUnits: '0.05',
        priceLimitUsd: '200',
        reduceOnly: true,
      }),
    /REDUCE_ONLY_NO_POSITION/,
  );
});

test('S2.3 — Live Surfpool spot swap succeeds then browser-wallet rejects perp leg: exposure retained, reservation held, blind retry blocked', async () => {
  const transport = new LocalSolanaTransport(RPC_URL);
  const jupiter = new JupiterSpotAdapter(transport);
  const phoenix = new PhoenixPerpLocalAdapter(transport);
  await phoenix.initLocalSigners();
  const actor = phoenix.getActor('taker0');
  const traderAddress = actor.signer.address;

  const testUsdcIn = 3_000_000n;
  const currentUsdc = await transport.getTokenBalance(
    traderAddress,
    address(MAINNET_USDC_MINT),
  );
  if (currentUsdc < testUsdcIn) {
    await transport.rawRpcCall('surfnet_setTokenAccount', [
      traderAddress,
      MAINNET_USDC_MINT,
      { amount: 10_000_000, state: 'initialized' },
    ]);
  }
  const usdcAvailable = await transport.getTokenBalance(
    traderAddress,
    address(MAINNET_USDC_MINT),
  );

  const coord = new OperationCoordinator();
  const service = new StrategyApplicationService(coord, {
    executionContext: 'ISOLATED_SIMULATION',
  });
  service.setAuthoritativeAccountState(traderAddress, {
    ownerId: traderAddress,
    accountRevision: 1,
    availableFreeQuoteAtomic: usdcAvailable,
    authorityState: 'VALID',
    policy: POLICY,
    environment: 'LOCAL_SURFPOOL',
  });
  service.setTrustedRouteCapability('surfpool_route', 'SIMULATED');

  const spotQuote = await jupiter.fetchQuoteAndInstructions({
    intent: 'ENTRY_BUY_SOL',
    taker: traderAddress,
    inputMint: MAINNET_USDC_MINT,
    outputMint: WSOL_MINT,
    amountAtomic: testUsdcIn,
    slippageBps: 100,
  });

  const enterRes = service.submitAction({
    clientKey: `surf_partial_1_${Date.now()}`,
    ownerId: traderAddress,
    routeId: 'surfpool_route',
    canonicalPayloadHash: `partial_${testUsdcIn.toString()}`,
    operationType: 'ENTER_PAIR',
    routeCapabilityStatus: 'SIMULATED',
    decisionInput: {
      accountId: traderAddress,
      accountRevision: 1,
      productMode: 'TRADE',
      controlMode: 'MANUAL',
      operationType: 'ENTER_PAIR',
      dataFreshness: 'CURRENT',
      authorityState: 'VALID',
      automationState: 'ENABLED',
      policy: POLICY,
      requestedNotionalQuoteAtomic: testUsdcIn,
      availableFreeQuoteAtomic: usdcAvailable,
      expectedFundingBps: 15n,
      requestedSlippageBps: 100n,
      userInstructionText: 'Partial failure verification',
      userPaused: false,
      nowMs: Date.now(),
      quoteExpiresAtMs: spotQuote.expiresAtMs,
    },
  });
  const op = enterRes.operation!;

  // Browser wallet approves spot, rejects perp
  const partialWallet: BrowserWalletAdapter = {
    walletPublicKey: traderAddress,
    async signPreparedTransaction(leg, prepare) {
      if (leg === 'perp') {
        throw new WalletSigningRejectedError('User rejected perp leg in browser wallet');
      }
      return prepare();
    },
  };

  const spotSign = await handoffLegForWalletSignature({
    service,
    operation: op,
    leg: 'spot',
    wallet: partialWallet,
    prepareSignedTx: () => jupiter.signSwap(actor.signer, spotQuote),
  });
  assert.equal(spotSign.signed, true);
  if (!spotSign.signed) throw new Error('Expected spot signed');

  service.markLegSubmitted(op.operationId, 'spot', 'SUBMITTED');
  const spotFill = await jupiter.broadcastAndReconcileSwap(
    traderAddress,
    spotSign.envelope,
    spotQuote,
  );
  service.markLegSubmitted(op.operationId, 'spot', 'CONFIRMED');
  assert.ok(spotFill.actualSolSwapDeltaLamports >= PHOENIX_SOL_LOT_SIZE_ATOMS);

  const perpSign = await handoffLegForWalletSignature({
    service,
    operation: op,
    leg: 'perp',
    wallet: partialWallet,
    prepareSignedTx: () =>
      phoenix.signSolMarketOrder({
        actorName: 'taker0',
        side: 'SHORT',
        baseUnits: '0.02',
        priceLimitUsd: '100',
        reduceOnly: false,
      }),
  });
  assert.equal(perpSign.signed, false);
  service.markOutcomeUnknown(op.operationId, 'PERP_WALLET_REJECTED_WITH_OPEN_SPOT');

  // Verify reservation retained and blind new entry rejected
  assert.equal(service.getReservedQuote(traderAddress), testUsdcIn);
  assert.equal(projectUiLabel(op), 'OUTCOME_UNKNOWN_RECONCILING');
  assert.ok(op.spotTxSignature);
  assert.equal(op.perpTxSignature, undefined);

  const perpPosAfterReject = await phoenix.readSolPosition('taker0');
  assert.equal(perpPosAfterReject.signedBaseLots, 0n);

  const blindRetry = service.submitAction({
    clientKey: `surf_partial_2_${Date.now()}`,
    ownerId: traderAddress,
    routeId: 'surfpool_route',
    canonicalPayloadHash: 'hash_blind_retry',
    operationType: 'ENTER_PAIR',
    routeCapabilityStatus: 'SIMULATED',
    decisionInput: {
      accountId: traderAddress,
      accountRevision: 1,
      productMode: 'TRADE',
      controlMode: 'MANUAL',
      operationType: 'ENTER_PAIR',
      dataFreshness: 'CURRENT',
      authorityState: 'VALID',
      automationState: 'ENABLED',
      policy: POLICY,
      requestedNotionalQuoteAtomic: 1_000_000n,
      availableFreeQuoteAtomic: usdcAvailable,
      expectedFundingBps: 15n,
      requestedSlippageBps: 100n,
      userInstructionText: 'Blind retry should block',
      userPaused: false,
      nowMs: Date.now(),
      quoteExpiresAtMs: spotQuote.expiresAtMs,
    },
  });
  assert.equal(blindRetry.httpStatus, 409);
  assert.ok(blindRetry.reasonCodes.includes('UNRESOLVED_UNKNOWN_EXPOSURE'));

  // Cleanly unwind the purchased spot SOL back to USDC to leave local test actor flat
  const unwindQuote = await jupiter.fetchQuoteAndInstructions({
    intent: 'EXIT_SELL_SOL',
    taker: traderAddress,
    inputMint: WSOL_MINT,
    outputMint: MAINNET_USDC_MINT,
    amountAtomic: spotFill.actualSolSwapDeltaLamports,
    slippageBps: 100,
  });
  const unwindSigned = await jupiter.signSwap(actor.signer, unwindQuote);
  await jupiter.broadcastAndReconcileSwap(traderAddress, unwindSigned, unwindQuote);
});

test('S2.4 — Complete P3 runtime: onboard non-fixture user wallet, sign unsigned txs, close reduceOnly, withdraw full strategy collateral, and recover across SQLite restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vida-p3-runtime-'));
  const dbPath = join(dir, 'vida-trade.sqlite');

  try {
    const runtime1 = new VidaTradeRuntime({ dbPath, rpcUrl: RPC_URL });
    const userKp = await generateKeyPairSigner();

    // Sign helper simulating genuine browser wallet signing UNSIGNED wire bytes (zero fixture keys)
    const signUnsigned = async (unsignedTxBase64: string): Promise<string> => {
      const unsignedBytes = new Uint8Array(Buffer.from(unsignedTxBase64, 'base64'));
      const decoded = getTransactionDecoder().decode(unsignedBytes);
      assert.equal(decoded.signatures[userKp.address], null); // NEVER pre-signed
      const signedTx = await signTransaction([userKp.keyPair], decoded);
      return Buffer.from(getTransactionEncoder().encode(signedTx)).toString('base64');
    };

    await runtime1.onboardWalletAndOptionalTestFaucet({
      userAddress: userKp.address,
      seedFixtureBalances: true,
      seedMainnetUsdcAtomic: 20_000_000n,
      seedFakeUsdcAtomic: 30_000_000n,
    });

    const preview = await runtime1.previewStrategyPlan({
      userAddress: userKp.address,
      spotUsdcAtomic: 5_000_000n,
      perpCollateralFakeUsdcAtomic: 15_000_000n,
      slippageBps: 150n,
      scenarioFundingBps: 15n,
      userInstructionText: 'Non-fixture wallet full P3 lifecycle',
    });
    assert.equal(preview.projectionPreview.status, 'ALLOW');

    const enterProj = await runtime1.authorizeOperation({
      userAddress: userKp.address,
      clientKey: `s2_4_enter_${preview.quoteId}`,
      operationType: 'ENTER_PAIR',
      requestedNotionalQuoteAtomic: 5_000_000n,
      expectedFundingBps: 15n,
      requestedSlippageBps: 150n,
      userInstructionText: 'Non-fixture wallet full P3 lifecycle',
      quoteId: preview.quoteId,
      quoteExpiresAtMs: preview.expiresAtMs,
      perpDepositFakeUsdcAtomic: 15_000_000n,
    });
    assert.equal(enterProj.businessStatus, 'ALLOW');
    const enterOpId = enterProj.operation!.operationId;
    const strategyId = `strat_${enterOpId}`;

    // Deposit Phoenix margin collateral (15 fakeUsdc)
    const prepDep = await runtime1.prepareLegTransaction({
      operationId: enterOpId,
      leg: 'deposit',
      userAddress: userKp.address,
      depositAmountFakeUsdcAtomic: 15_000_000n,
      strategyId,
    });
    await runtime1.submitSignedLeg({
      operationId: enterOpId,
      leg: 'deposit',
      userAddress: userKp.address,
      signedTxBase64: await signUnsigned(prepDep.unsignedTxBase64),
      strategyId,
    });

    // Entry spot buy + perp short
    const prepSpotIn = await runtime1.prepareLegTransaction({
      operationId: enterOpId,
      leg: 'spot',
      userAddress: userKp.address,
      strategyId,
    });
    await runtime1.submitSignedLeg({
      operationId: enterOpId,
      leg: 'spot',
      userAddress: userKp.address,
      signedTxBase64: await signUnsigned(prepSpotIn.unsignedTxBase64),
      quoteId: prepSpotIn.quoteId,
      strategyId,
    });

    const prepPerpIn = await runtime1.prepareLegTransaction({
      operationId: enterOpId,
      leg: 'perp',
      userAddress: userKp.address,
      strategyId,
    });
    await runtime1.submitSignedLeg({
      operationId: enterOpId,
      leg: 'perp',
      userAddress: userKp.address,
      signedTxBase64: await signUnsigned(prepPerpIn.unsignedTxBase64),
      strategyId,
    });

    const openState = (await runtime1.getDashboardState(userKp.address)) as {
      strategies: {
        strategyId: string;
        lifecycle: string;
        plannedPerpCollateralAtomic: string;
        contributedPerpCollateralAtomic: string;
        perpDepositFakeUsdcAtomic: string;
        attributedSpotAtoms: string;
        signedPerpBaseLots: string;
      }[];
    };
    assert.equal(openState.strategies[0].lifecycle, 'OPEN');
    assert.equal(openState.strategies[0].plannedPerpCollateralAtomic, '15000000');
    assert.equal(openState.strategies[0].contributedPerpCollateralAtomic, '15000000');
    assert.equal(openState.strategies[0].perpDepositFakeUsdcAtomic, '15000000'); // exact 15, NOT 30
    assert.ok(BigInt(openState.strategies[0].attributedSpotAtoms) > 0n);
    assert.ok(BigInt(openState.strategies[0].signedPerpBaseLots) < 0n);

    // Paired Exit (ReduceOnly close + sell ONLY attributed spot SOL)
    const exitProj = await runtime1.authorizeOperation({
      userAddress: userKp.address,
      clientKey: `s2_4_exit_${strategyId}`,
      operationType: 'EXIT_PAIR',
      requestedNotionalQuoteAtomic: 5_000_000n,
      expectedFundingBps: -5n,
      requestedSlippageBps: 150n,
      userInstructionText: 'Close non-fixture strategy',
      strategyId,
    });
    const exitOpId = exitProj.operation!.operationId;

    const prepPerpOut = await runtime1.prepareLegTransaction({
      operationId: exitOpId,
      leg: 'perp',
      userAddress: userKp.address,
      strategyId,
    });
    await runtime1.submitSignedLeg({
      operationId: exitOpId,
      leg: 'perp',
      userAddress: userKp.address,
      signedTxBase64: await signUnsigned(prepPerpOut.unsignedTxBase64),
      strategyId,
    });

    const prepSpotOut = await runtime1.prepareLegTransaction({
      operationId: exitOpId,
      leg: 'spot',
      userAddress: userKp.address,
      strategyId,
    });
    await runtime1.submitSignedLeg({
      operationId: exitOpId,
      leg: 'spot',
      userAddress: userKp.address,
      signedTxBase64: await signUnsigned(prepSpotOut.unsignedTxBase64),
      quoteId: prepSpotOut.quoteId,
      strategyId,
    });

    const closedState = (await runtime1.getDashboardState(userKp.address)) as {
      strategies: { lifecycle: string; attributedSpotAtoms: string; signedPerpBaseLots: string }[];
      withdrawals: { withdrawalId: string; requestedQuoteAtomic: string; stage: string; projection: { isPaid: boolean } }[];
    };
    assert.equal(closedState.strategies[0].lifecycle, 'CLOSED');
    assert.equal(closedState.withdrawals[0].stage, 'WAITING_VENUE');
    assert.equal(closedState.withdrawals[0].projection.isPaid, false);

    // Authorize WITHDRAW for actual attributable strategy collateral (~15 fakeUsdc)
    const withdrawAmt = BigInt(closedState.withdrawals[0].requestedQuoteAtomic);
    assert.ok(withdrawAmt > 14_000_000n);
    const wdProj = await runtime1.authorizeOperation({
      userAddress: userKp.address,
      clientKey: `s2_4_wd_${strategyId}`,
      operationType: 'WITHDRAW',
      requestedNotionalQuoteAtomic: withdrawAmt,
      expectedFundingBps: 0n,
      requestedSlippageBps: 0n,
      userInstructionText: 'Withdraw full strategy collateral',
      strategyId,
    });
    const wdOpId = wdProj.operation!.operationId;

    // Early withdraw before 150-slot cooldown must reject cleanly and retain WAITING_VENUE
    const prepEarlyWd = await runtime1.prepareLegTransaction({
      operationId: wdOpId,
      leg: 'withdraw',
      userAddress: userKp.address,
      withdrawAmountFakeUsdcAtomic: withdrawAmt,
      strategyId,
    });
    const signedEarlyWd = await signUnsigned(prepEarlyWd.unsignedTxBase64);
    await assert.rejects(
      () =>
        runtime1.submitSignedLeg({
          operationId: wdOpId,
          leg: 'withdraw',
          userAddress: userKp.address,
          signedTxBase64: signedEarlyWd,
          withdrawAmountFakeUsdcAtomic: withdrawAmt,
          strategyId,
        }),
      (err: unknown) =>
        err instanceof Error &&
        'code' in err &&
        (err as { code: string }).code === 'PHOENIX_WITHDRAW_COOLDOWN_OR_FAILED',
    );

    // Advance local Surfpool slots past 150 and complete withdrawal
    await runtime1.advanceLocalCooldownSlots();
    const prepFinalWd = await runtime1.prepareLegTransaction({
      operationId: wdOpId,
      leg: 'withdraw',
      userAddress: userKp.address,
      withdrawAmountFakeUsdcAtomic: withdrawAmt,
      strategyId,
    });
    const wdRes = (await runtime1.submitSignedLeg({
      operationId: wdOpId,
      leg: 'withdraw',
      userAddress: userKp.address,
      signedTxBase64: await signUnsigned(prepFinalWd.unsignedTxBase64),
      withdrawAmountFakeUsdcAtomic: withdrawAmt,
      strategyId,
    })) as {
      withdrawal: { stage: string; deliveredQuoteAtomic: string; settlementBreakdown: { fundingCompleteness: string; deliveredOwnerPayoutAtomic: string } };
    };
    assert.equal(wdRes.withdrawal.stage, 'PAID');
    assert.equal(wdRes.withdrawal.deliveredQuoteAtomic, withdrawAmt.toString());
    assert.equal(
      wdRes.withdrawal.settlementBreakdown.fundingCompleteness,
      'INCOMPLETE_LOCAL_FIXTURE',
    );
    runtime1.store.close();

    // Simulate server restart: verify SQLite restores strategy, operations, receipts, and PAID breakdown cleanly
    const runtime2 = new VidaTradeRuntime({ dbPath, rpcUrl: RPC_URL });
    const restored = (await runtime2.getDashboardState(userKp.address)) as {
      operations: { operationId: string }[];
      withdrawals: { stage: string; settlementBreakdown?: { deliveredOwnerPayoutAtomic: string } }[];
    };
    assert.ok(restored.operations.length >= 3);
    assert.equal(restored.withdrawals[0].stage, 'PAID');
    assert.equal(
      restored.withdrawals[0].settlementBreakdown?.deliveredOwnerPayoutAtomic,
      withdrawAmt.toString(),
    );
    runtime2.store.close();
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    } catch {
      // ignore transient Windows file lock on temp dir cleanup
    }
  }
});

test('S2.5 — Pre-existing unrelated Phoenix collateral isolation, 50% partial close, full close, partial EXACT_NET & ALL withdrawal', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vida-p3-s25-'));
  const dbPath = join(dir, 'vida-s25.sqlite');

  try {
    const rt = new VidaTradeRuntime({ dbPath, rpcUrl: RPC_URL });
    const userKp = await generateKeyPairSigner();

    const signUnsigned = async (unsignedTxBase64: string): Promise<string> => {
      const unsignedBytes = new Uint8Array(Buffer.from(unsignedTxBase64, 'base64'));
      const decoded = getTransactionDecoder().decode(unsignedBytes);
      const signedTx = await signTransaction([userKp.keyPair], decoded);
      return Buffer.from(getTransactionEncoder().encode(signedTx)).toString('base64');
    };

    await rt.onboardWalletAndOptionalTestFaucet({
      userAddress: userKp.address,
      seedFixtureBalances: true,
      seedMainnetUsdcAtomic: 25_000_000n,
      seedFakeUsdcAtomic: 50_000_000n,
    });

    // Seed 20 fakeUsdc pre-existing UNRELATED collateral directly in Phoenix BEFORE any VIDA strategy
    const preUnrelatedAmount = 20_000_000n;
    const prepUnrelated = await rt.phoenix.prepareUnsignedDepositCollateral({
      userAddress: userKp.address,
      amountAtoms: preUnrelatedAmount,
    });
    const signedUnrelated = await signUnsigned(prepUnrelated.wireBase64);
    await rt.transport.broadcastAndConfirm(signedUnrelated);
    const preTrader = await rt.phoenix.resolveUserTraderInfo(userKp.address);
    assert.equal(preTrader.quoteLotCollateral, preUnrelatedAmount);

    // Enter a strategy using 6.00 USDC spot (~0.04 SOL -> 4 lots so 50% partial close = 2 lots!) + 15.00 fakeUsdc margin
    const preview = await rt.previewStrategyPlan({
      userAddress: userKp.address,
      spotUsdcAtomic: 6_000_000n,
      perpCollateralFakeUsdcAtomic: 15_000_000n,
      slippageBps: 150n,
      scenarioFundingBps: 15n,
      userInstructionText: 'S2.5 unrelated collateral + partial close + partial withdraw',
    });
    assert.equal(preview.projectionPreview.status, 'ALLOW');

    const enterProj = await rt.authorizeOperation({
      userAddress: userKp.address,
      clientKey: `s2_5_enter_${preview.quoteId}`,
      operationType: 'ENTER_PAIR',
      requestedNotionalQuoteAtomic: 6_000_000n,
      expectedFundingBps: 15n,
      requestedSlippageBps: 150n,
      userInstructionText: 'S2.5 entry',
      quoteId: preview.quoteId,
      quoteExpiresAtMs: preview.expiresAtMs,
      perpDepositFakeUsdcAtomic: 15_000_000n,
    });
    const enterOpId = enterProj.operation!.operationId;
    const stratId = `strat_${enterOpId}`;

    const depPrep = await rt.prepareLegTransaction({
      operationId: enterOpId,
      leg: 'deposit',
      userAddress: userKp.address,
      depositAmountFakeUsdcAtomic: 15_000_000n,
      strategyId: stratId,
    });
    await rt.submitSignedLeg({
      operationId: enterOpId,
      leg: 'deposit',
      userAddress: userKp.address,
      signedTxBase64: await signUnsigned(depPrep.unsignedTxBase64),
      strategyId: stratId,
    });

    const spotPrep = await rt.prepareLegTransaction({
      operationId: enterOpId,
      leg: 'spot',
      userAddress: userKp.address,
      strategyId: stratId,
    });
    await rt.submitSignedLeg({
      operationId: enterOpId,
      leg: 'spot',
      userAddress: userKp.address,
      signedTxBase64: await signUnsigned(spotPrep.unsignedTxBase64),
      quoteId: spotPrep.quoteId,
      strategyId: stratId,
    });

    const perpPrep = await rt.prepareLegTransaction({
      operationId: enterOpId,
      leg: 'perp',
      userAddress: userKp.address,
      strategyId: stratId,
    });
    await rt.submitSignedLeg({
      operationId: enterOpId,
      leg: 'perp',
      userAddress: userKp.address,
      signedTxBase64: await signUnsigned(perpPrep.unsignedTxBase64),
      strategyId: stratId,
    });

    const openSnap = rt.store.loadStrategies(userKp.address)[0];
    assert.equal(openSnap.lifecycle, 'OPEN');
    assert.equal(openSnap.unrelatedVenueCollateralBeforeAtomic, 20_000_000n);
    assert.equal(openSnap.contributedPerpCollateralAtomic, 15_000_000n);
    assert.equal(openSnap.perpDepositFakeUsdcAtomic, 15_000_000n);

    const absShortLots = -openSnap.signedPerpBaseLots;
    assert.ok(absShortLots >= 2n, `Expected >=2 lots for 50% partial close, got ${absShortLots}`);

    // 50% Partial Close
    const halfLots = absShortLots / 2n;
    const partialExitProj = await rt.authorizeOperation({
      userAddress: userKp.address,
      clientKey: `s2_5_partial_exit_${stratId}`,
      operationType: 'EXIT_PAIR',
      requestedNotionalQuoteAtomic: 6_000_000n,
      expectedFundingBps: -10n,
      requestedSlippageBps: 150n,
      userInstructionText: '50% partial exit',
      strategyId: stratId,
      closeBaseLots: halfLots,
    });
    const partOpId = partialExitProj.operation!.operationId;
    const prepPartPerp = await rt.prepareLegTransaction({
      operationId: partOpId,
      leg: 'perp',
      userAddress: userKp.address,
      strategyId: stratId,
    });
    await rt.submitSignedLeg({
      operationId: partOpId,
      leg: 'perp',
      userAddress: userKp.address,
      signedTxBase64: await signUnsigned(prepPartPerp.unsignedTxBase64),
      strategyId: stratId,
    });
    const prepPartSpot = await rt.prepareLegTransaction({
      operationId: partOpId,
      leg: 'spot',
      userAddress: userKp.address,
      strategyId: stratId,
    });
    await rt.submitSignedLeg({
      operationId: partOpId,
      leg: 'spot',
      userAddress: userKp.address,
      signedTxBase64: await signUnsigned(prepPartSpot.unsignedTxBase64),
      quoteId: prepPartSpot.quoteId,
      strategyId: stratId,
    });

    const afterPartialStrat = rt.store.loadStrategies(userKp.address)[0];
    assert.equal(afterPartialStrat.lifecycle, 'OPEN'); // still OPEN!
    assert.equal(afterPartialStrat.signedPerpBaseLots, -(absShortLots - halfLots));
    assert.ok(afterPartialStrat.attributedSpotAtoms > 0n);

    // Full close remaining 50%
    const finalExitProj = await rt.authorizeOperation({
      userAddress: userKp.address,
      clientKey: `s2_5_final_exit_${stratId}`,
      operationType: 'EXIT_PAIR',
      requestedNotionalQuoteAtomic: 6_000_000n,
      expectedFundingBps: -10n,
      requestedSlippageBps: 150n,
      userInstructionText: 'Final 50% exit to flat',
      strategyId: stratId,
    });
    const finalExitOpId = finalExitProj.operation!.operationId;
    const prepFinalPerp = await rt.prepareLegTransaction({
      operationId: finalExitOpId,
      leg: 'perp',
      userAddress: userKp.address,
      strategyId: stratId,
    });
    await rt.submitSignedLeg({
      operationId: finalExitOpId,
      leg: 'perp',
      userAddress: userKp.address,
      signedTxBase64: await signUnsigned(prepFinalPerp.unsignedTxBase64),
      strategyId: stratId,
    });
    const prepFinalSpot = await rt.prepareLegTransaction({
      operationId: finalExitOpId,
      leg: 'spot',
      userAddress: userKp.address,
      strategyId: stratId,
    });
    await rt.submitSignedLeg({
      operationId: finalExitOpId,
      leg: 'spot',
      userAddress: userKp.address,
      signedTxBase64: await signUnsigned(prepFinalSpot.unsignedTxBase64),
      quoteId: prepFinalSpot.quoteId,
      strategyId: stratId,
    });

    const closedStrat = rt.store.loadStrategies(userKp.address)[0];
    assert.equal(closedStrat.lifecycle, 'CLOSED');
    const postExitTrader = await rt.phoenix.resolveUserTraderInfo(userKp.address);
    const totalAttr = closedStrat.attributableRemainingCollateralAtomic;
    assert.equal(postExitTrader.quoteLotCollateral, preUnrelatedAmount + totalAttr);

    // Over-withdrawal touching pre-existing 20 fakeUsdc unrelated collateral MUST REJECT
    await assert.rejects(
      () =>
        rt.authorizeOperation({
          userAddress: userKp.address,
          clientKey: `s2_5_wd_excess_${stratId}`,
          operationType: 'WITHDRAW',
          requestedNotionalQuoteAtomic: preUnrelatedAmount + totalAttr,
          expectedFundingBps: 0n,
          requestedSlippageBps: 0n,
          userInstructionText: 'Should block withdrawing unrelated collateral',
          strategyId: stratId,
        }),
      (err: unknown) =>
        err instanceof DomainConflictError && err.code === 'EXCEEDS_ATTRIBUTABLE_STRATEGY_COLLATERAL',
    );

    await rt.advanceLocalCooldownSlots();

    // Partial EXACT_NET withdrawal (5.00 fakeUsdc)
    const partialWdAmt = 5_000_000n;
    const wdPartProj = await rt.authorizeOperation({
      userAddress: userKp.address,
      clientKey: `s2_5_wd_part_${stratId}`,
      operationType: 'WITHDRAW',
      requestedNotionalQuoteAtomic: partialWdAmt,
      expectedFundingBps: 0n,
      requestedSlippageBps: 0n,
      userInstructionText: 'Partial 5 fakeUsdc withdrawal',
      strategyId: stratId,
      withdrawMode: 'EXACT_NET',
    });
    const wdPartOpId = wdPartProj.operation!.operationId;
    const prepWdPart = await rt.prepareLegTransaction({
      operationId: wdPartOpId,
      leg: 'withdraw',
      userAddress: userKp.address,
      withdrawAmountFakeUsdcAtomic: partialWdAmt,
      strategyId: stratId,
    });
    const resWdPart = (await rt.submitSignedLeg({
      operationId: wdPartOpId,
      leg: 'withdraw',
      userAddress: userKp.address,
      signedTxBase64: await signUnsigned(prepWdPart.unsignedTxBase64),
      withdrawAmountFakeUsdcAtomic: partialWdAmt,
      strategyId: stratId,
    })) as { withdrawal: { stage: string; deliveredQuoteAtomic: string; settlementBreakdown: { remainingWithdrawalObligationAtomic: string; unrelatedVenueCollateralAtomic: string } } };
    assert.equal(resWdPart.withdrawal.stage, 'WAITING_VENUE');
    assert.equal(resWdPart.withdrawal.deliveredQuoteAtomic, partialWdAmt.toString());
    assert.equal(
      resWdPart.withdrawal.settlementBreakdown.remainingWithdrawalObligationAtomic,
      (totalAttr - partialWdAmt).toString(),
    );
    assert.equal(
      resWdPart.withdrawal.settlementBreakdown.unrelatedVenueCollateralAtomic,
      preUnrelatedAmount.toString(),
    );

    // Remaining ALL withdrawal
    const remainingAttr = totalAttr - partialWdAmt;
    const wdAllProj = await rt.authorizeOperation({
      userAddress: userKp.address,
      clientKey: `s2_5_wd_all_${stratId}`,
      operationType: 'WITHDRAW',
      requestedNotionalQuoteAtomic: remainingAttr,
      expectedFundingBps: 0n,
      requestedSlippageBps: 0n,
      userInstructionText: 'Final remaining withdrawal',
      strategyId: stratId,
      withdrawMode: 'ALL',
    });
    const wdAllOpId = wdAllProj.operation!.operationId;
    const prepWdAll = await rt.prepareLegTransaction({
      operationId: wdAllOpId,
      leg: 'withdraw',
      userAddress: userKp.address,
      withdrawAmountFakeUsdcAtomic: remainingAttr,
      strategyId: stratId,
    });
    const resWdAll = (await rt.submitSignedLeg({
      operationId: wdAllOpId,
      leg: 'withdraw',
      userAddress: userKp.address,
      signedTxBase64: await signUnsigned(prepWdAll.unsignedTxBase64),
      withdrawAmountFakeUsdcAtomic: remainingAttr,
      strategyId: stratId,
    })) as { withdrawal: { stage: string; deliveredQuoteAtomic: string } };
    assert.equal(resWdAll.withdrawal.stage, 'PAID');
    assert.equal(resWdAll.withdrawal.deliveredQuoteAtomic, totalAttr.toString());

    // Pre-existing 20 fakeUsdc unrelated collateral MUST remain untouched on-chain inside Phoenix Trader
    const finalTrader = await rt.phoenix.resolveUserTraderInfo(userKp.address);
    assert.equal(finalTrader.quoteLotCollateral, preUnrelatedAmount);
    rt.store.close();
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    } catch {
      // ignore transient Windows file lock
    }
  }
});

test('S2.6 — Genuine child-process restart after perp broadcast timeout blocks unwind/retry and reconciles confirmed fill without duplicate orders', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vida-p3-s26-'));
  const dbPath = join(dir, 'vida-s26.sqlite');

  try {
    const rtInit = new VidaTradeRuntime({ dbPath, rpcUrl: RPC_URL });
    const userKp = await generateKeyPairSigner();

    const signUnsigned = async (unsignedTxBase64: string): Promise<string> => {
      const unsignedBytes = new Uint8Array(Buffer.from(unsignedTxBase64, 'base64'));
      const decoded = getTransactionDecoder().decode(unsignedBytes);
      const signedTx = await signTransaction([userKp.keyPair], decoded);
      return Buffer.from(getTransactionEncoder().encode(signedTx)).toString('base64');
    };

    await rtInit.onboardWalletAndOptionalTestFaucet({
      userAddress: userKp.address,
      seedFixtureBalances: true,
      seedMainnetUsdcAtomic: 20_000_000n,
      seedFakeUsdcAtomic: 30_000_000n,
    });

    const preview = await rtInit.previewStrategyPlan({
      userAddress: userKp.address,
      spotUsdcAtomic: 5_000_000n,
      perpCollateralFakeUsdcAtomic: 15_000_000n,
      slippageBps: 150n,
      scenarioFundingBps: 15n,
      userInstructionText: 'S2.6 process restart timeout test',
    });

    const enterProj = await rtInit.authorizeOperation({
      userAddress: userKp.address,
      clientKey: `s2_6_enter_${preview.quoteId}`,
      operationType: 'ENTER_PAIR',
      requestedNotionalQuoteAtomic: 5_000_000n,
      expectedFundingBps: 15n,
      requestedSlippageBps: 150n,
      userInstructionText: 'S2.6 entry',
      quoteId: preview.quoteId,
      quoteExpiresAtMs: preview.expiresAtMs,
      perpDepositFakeUsdcAtomic: 15_000_000n,
    });
    const enterOpId = enterProj.operation!.operationId;
    const stratId = `strat_${enterOpId}`;

    const prepDep = await rtInit.prepareLegTransaction({
      operationId: enterOpId,
      leg: 'deposit',
      userAddress: userKp.address,
      depositAmountFakeUsdcAtomic: 15_000_000n,
      strategyId: stratId,
    });
    await rtInit.submitSignedLeg({
      operationId: enterOpId,
      leg: 'deposit',
      userAddress: userKp.address,
      signedTxBase64: await signUnsigned(prepDep.unsignedTxBase64),
      strategyId: stratId,
    });

    const prepSpot = await rtInit.prepareLegTransaction({
      operationId: enterOpId,
      leg: 'spot',
      userAddress: userKp.address,
      strategyId: stratId,
    });
    await rtInit.submitSignedLeg({
      operationId: enterOpId,
      leg: 'spot',
      userAddress: userKp.address,
      signedTxBase64: await signUnsigned(prepSpot.unsignedTxBase64),
      quoteId: prepSpot.quoteId,
      strategyId: stratId,
    });

    const prepPerp = await rtInit.prepareLegTransaction({
      operationId: enterOpId,
      leg: 'perp',
      userAddress: userKp.address,
      strategyId: stratId,
    });
    const signedPerpB64 = await signUnsigned(prepPerp.unsignedTxBase64);
    const expectedLots = BigInt(
      (prepPerp.summary as { shortBaseLots?: string }).shortBaseLots ?? '0',
    );
    rtInit.store.close();

    // Child Process 1: submits real perp tx with VIDA_CONFIRM_MAX_POLLS=0 (simulates immediate post-broadcast timeout / process death)
    const worker1Path = join(dir, 'worker1-timeout.mts');
    const tradeServiceUrl = pathToFileURL(join(process.cwd(), 'src/runtime/trade-service.ts')).href;
    const coordinatorUrl = pathToFileURL(join(process.cwd(), 'src/domain/coordinator.ts')).href;
    writeFileSync(
      worker1Path,
      `import { VidaTradeRuntime } from ${JSON.stringify(tradeServiceUrl)};
(async () => {
  const rt = new VidaTradeRuntime({ dbPath: ${JSON.stringify(dbPath)}, rpcUrl: ${JSON.stringify(RPC_URL)} });
  try {
    await rt.submitSignedLeg({
      operationId: ${JSON.stringify(enterOpId)},
      leg: 'perp',
      userAddress: ${JSON.stringify(userKp.address)},
      signedTxBase64: ${JSON.stringify(signedPerpB64)},
      strategyId: ${JSON.stringify(stratId)},
    });
    console.error('Expected timeout error in worker1');
    process.exit(2);
  } catch (err) {
    console.log('WORKER1_TIMEOUT_CAPTURED:', err instanceof Error ? err.message : String(err));
  } finally {
    rt.store.close();
  }
})();
`,
    );
    const out1 = execFileSync(process.execPath, ['--import', 'tsx', worker1Path], {
      env: { ...process.env, VIDA_CONFIRM_MAX_POLLS: '0' },
      encoding: 'utf8',
    });
    assert.ok(out1.includes('WORKER1_TIMEOUT_CAPTURED'), out1);

    // Wait 1.5s for Surfpool to confirm the broadcasted perp tx in the background
    await new Promise((r) => setTimeout(r, 1500));

    // Child Process 2: brand-new server process booting on same SQLite DB after restart
    const worker2Path = join(dir, 'worker2-restart.mts');
    writeFileSync(
      worker2Path,
      `import assert from 'node:assert/strict';
import { VidaTradeRuntime } from ${JSON.stringify(tradeServiceUrl)};
import { DomainConflictError } from ${JSON.stringify(coordinatorUrl)};

(async () => {
  const rt = new VidaTradeRuntime({ dbPath: ${JSON.stringify(dbPath)}, rpcUrl: ${JSON.stringify(RPC_URL)} });
  try {
    // 1) Before reconciliation, unwind AND replacement perp MUST BOTH be blocked
    await assert.rejects(
      () => rt.prepareLegTransaction({ operationId: ${JSON.stringify(enterOpId)}, leg: 'recovery_spot', userAddress: ${JSON.stringify(userKp.address)} }),
      (err: unknown) => err instanceof DomainConflictError && err.code === 'RECONCILIATION_REQUIRED_BEFORE_RECOVERY',
    );
    await assert.rejects(
      () => rt.prepareLegTransaction({ operationId: ${JSON.stringify(enterOpId)}, leg: 'perp', userAddress: ${JSON.stringify(userKp.address)} }),
      (err: unknown) => err instanceof DomainConflictError && err.code === 'RECONCILIATION_REQUIRED_BEFORE_RECOVERY',
    );

    // 2) Reconcile discovers the confirmed perp tx on Surfpool & opens strategy without duplicating order!
    const rec = (await rt.reconcileInflightOperation({
      operationId: ${JSON.stringify(enterOpId)},
      userAddress: ${JSON.stringify(userKp.address)},
    })) as { resolved: boolean; resolution: string; operation: { lifecycle: string; perpTxLifecycle: string }; strategy: { lifecycle: string; signedPerpBaseLots: string } };
    assert.equal(rec.resolved, true);
    assert.equal(rec.resolution, 'CONFIRMED_ON_CHAIN');
    assert.equal(rec.operation.lifecycle, 'SUCCEEDED');
    assert.equal(rec.operation.perpTxLifecycle, 'CONFIRMED');
    assert.equal(rec.strategy.lifecycle, 'OPEN');
    assert.equal(rec.strategy.signedPerpBaseLots, ${JSON.stringify((-expectedLots).toString())});
    console.log('WORKER2_RECONCILED_OK');
  } finally {
    rt.store.close();
  }
})();
`,
    );
    const out2 = execFileSync(process.execPath, ['--import', 'tsx', worker2Path], {
      encoding: 'utf8',
    });
    assert.ok(out2.includes('WORKER2_RECONCILED_OK'), out2);
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    } catch {
      // ignore transient Windows file lock
    }
  }
});

test('S2.7 — Live Surfpool abrupt process exit (137) before settle commit leaves zero partial rows and reconciles atomically on restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vida-surfpool-crash-'));
  const dbPath = join(dir, 'vida-crash.sqlite');
  try {
    const userKp = await generateKeyPairSigner();
    const rtInit = new VidaTradeRuntime({ dbPath, rpcUrl: RPC_URL });
    await rtInit.onboardWalletAndOptionalTestFaucet({
      userAddress: userKp.address,
      seedFixtureBalances: true,
      seedMainnetUsdcAtomic: 25_000_000n,
      seedFakeUsdcAtomic: 50_000_000n,
    });

    const auth = await rtInit.authorizeOperation({
      userAddress: userKp.address,
      clientKey: 's2_7_enter',
      operationType: 'ENTER_PAIR',
      requestedNotionalQuoteAtomic: 5_000_000n,
      expectedFundingBps: 15n,
      requestedSlippageBps: 100n,
      userInstructionText: 'S2.7 abrupt crash before settle commit test',
      perpDepositFakeUsdcAtomic: 15_000_000n,
    });
    const enterOpId = auth.operation!.operationId;
    const stratId = `strat_${enterOpId}`;
    const signUnsigned = async (unsignedB64: string) => {
      const tx = getTransactionDecoder().decode(new Uint8Array(Buffer.from(unsignedB64, 'base64')));
      const signed = await signTransaction([userKp.keyPair], tx);
      return Buffer.from(getTransactionEncoder().encode(signed)).toString('base64');
    };

    const prepDep = await rtInit.prepareLegTransaction({
      operationId: enterOpId,
      leg: 'deposit',
      userAddress: userKp.address,
      depositAmountFakeUsdcAtomic: 15_000_000n,
      strategyId: stratId,
    });
    await rtInit.submitSignedLeg({
      operationId: enterOpId,
      leg: 'deposit',
      userAddress: userKp.address,
      signedTxBase64: await signUnsigned(prepDep.unsignedTxBase64),
      strategyId: stratId,
    });

    const prepSpot = await rtInit.prepareLegTransaction({
      operationId: enterOpId,
      leg: 'spot',
      userAddress: userKp.address,
      strategyId: stratId,
    });
    await rtInit.submitSignedLeg({
      operationId: enterOpId,
      leg: 'spot',
      userAddress: userKp.address,
      signedTxBase64: await signUnsigned(prepSpot.unsignedTxBase64),
      strategyId: stratId,
    });

    const prepPerp = await rtInit.prepareLegTransaction({
      operationId: enterOpId,
      leg: 'perp',
      userAddress: userKp.address,
      strategyId: stratId,
    });
    const signedPerpB64 = await signUnsigned(prepPerp.unsignedTxBase64);
    const expectedLots = BigInt(
      (prepPerp.summary as { shortBaseLots?: string }).shortBaseLots ?? '0',
    );
    rtInit.store.close();

    // Child process submits perp leg to Surfpool and crashes abruptly (exit 137) right before SQLite settlement commit!
    const workerCrashPath = join(dir, 'worker-crash-settle.mts');
    const tradeServiceUrl = pathToFileURL(join(process.cwd(), 'src/runtime/trade-service.ts')).href;
    writeFileSync(
      workerCrashPath,
      `import { VidaTradeRuntime } from ${JSON.stringify(tradeServiceUrl)};
(async () => {
  const rt = new VidaTradeRuntime({ dbPath: ${JSON.stringify(dbPath)}, rpcUrl: ${JSON.stringify(RPC_URL)} });
  await rt.submitSignedLeg({
    operationId: ${JSON.stringify(enterOpId)},
    leg: 'perp',
    userAddress: ${JSON.stringify(userKp.address)},
    signedTxBase64: ${JSON.stringify(signedPerpB64)},
    strategyId: ${JSON.stringify(stratId)},
  });
})();
`,
    );

    let crashExitCode: number | null = null;
    try {
      execFileSync(process.execPath, ['--import', 'tsx', workerCrashPath], {
        env: { ...process.env, VIDA_TEST_CRASH_POINT: 'BEFORE_SETTLE_COMMIT' },
        stdio: 'pipe',
      });
    } catch (e: unknown) {
      crashExitCode = (e as { status?: number }).status ?? null;
    }
    assert.equal(crashExitCode, 137);

    // Fresh process boots against SQLite: ZERO perp receipts, ZERO perp ledger events, strategy STILL ENTERING
    const workerRecoverPath = join(dir, 'worker-recover-settle.mts');
    writeFileSync(
      workerRecoverPath,
      `import assert from 'node:assert/strict';
import { VidaTradeRuntime } from ${JSON.stringify(tradeServiceUrl)};

(async () => {
  const rt = new VidaTradeRuntime({ dbPath: ${JSON.stringify(dbPath)}, rpcUrl: ${JSON.stringify(RPC_URL)} });
  try {
    const receiptsBefore = rt.coordinator.listReceipts(${JSON.stringify(enterOpId)});
    assert.equal(receiptsBefore.filter((r) => r.leg === 'perp').length, 0);
    const eventsBefore = rt.store.loadLedgerEvents(${JSON.stringify(userKp.address)});
    assert.equal(eventsBefore.filter((e) => e.eventKind === 'PERP_ENTRY_SHORT').length, 0);
    const stratBefore = rt.store.loadStrategies(${JSON.stringify(userKp.address)})[0];
    assert.equal(stratBefore.lifecycle, 'ENTERING');

    const rec = (await rt.reconcileInflightOperation({
      operationId: ${JSON.stringify(enterOpId)},
      userAddress: ${JSON.stringify(userKp.address)},
    })) as { resolved: boolean; resolution: string; operation: { lifecycle: string }; strategy: { lifecycle: string; marginPolicyState: string; signedPerpBaseLots: string } };
    assert.equal(rec.resolved, true);
    assert.equal(rec.resolution, 'CONFIRMED_ON_CHAIN');
    assert.equal(rec.operation.lifecycle, 'SUCCEEDED');
    assert.equal(rec.strategy.lifecycle, 'OPEN');
    assert.equal(rec.strategy.marginPolicyState, 'UNKNOWN');
    assert.equal(rec.strategy.signedPerpBaseLots, ${JSON.stringify((-expectedLots).toString())});
    const eventsAfter = rt.store.loadLedgerEvents(${JSON.stringify(userKp.address)});
    assert.equal(eventsAfter.filter((e) => e.eventKind === 'PERP_ENTRY_SHORT').length, 1);
    console.log('S2_7_ATOMIC_RECOVERY_OK');
  } finally {
    rt.store.close();
  }
})();
`,
    );
    const outRec = execFileSync(process.execPath, ['--import', 'tsx', workerRecoverPath], {
      encoding: 'utf8',
    });
    assert.ok(outRec.includes('S2_7_ATOMIC_RECOVERY_OK'), outRec);
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    } catch {
      // ignore transient Windows file lock
    }
  }
});

test('S2.8 — Live Surfpool external +10 fakeUsdc deposit pauses automation, stays excluded from PnL, and remains untouched after withdrawal', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vida-surfpool-ext-'));
  const dbPath = join(dir, 'vida-ext.sqlite');
  const rt = new VidaTradeRuntime({ dbPath, rpcUrl: RPC_URL });
  try {
    const userKp = await generateKeyPairSigner();
    await rt.onboardWalletAndOptionalTestFaucet({
      userAddress: userKp.address,
      seedFixtureBalances: true,
      seedMainnetUsdcAtomic: 25_000_000n,
      seedFakeUsdcAtomic: 50_000_000n,
    });

    const signUnsigned = async (unsignedB64: string) => {
      const tx = getTransactionDecoder().decode(new Uint8Array(Buffer.from(unsignedB64, 'base64')));
      const signed = await signTransaction([userKp.keyPair], tx);
      return Buffer.from(getTransactionEncoder().encode(signed)).toString('base64');
    };

    const enterAuth = await rt.authorizeOperation({
      userAddress: userKp.address,
      clientKey: 's2_8_enter',
      operationType: 'ENTER_PAIR',
      requestedNotionalQuoteAtomic: 5_000_000n,
      expectedFundingBps: 15n,
      requestedSlippageBps: 100n,
      userInstructionText: 'S2.8 external deposit attribution & isolation on Surfpool',
      perpDepositFakeUsdcAtomic: 15_000_000n,
    });
    const enterOpId = enterAuth.operation!.operationId;
    const stratId = `strat_${enterOpId}`;

    for (const leg of ['deposit', 'spot', 'perp'] as const) {
      const prep = await rt.prepareLegTransaction({
        operationId: enterOpId,
        leg,
        userAddress: userKp.address,
        ...(leg === 'deposit' ? { depositAmountFakeUsdcAtomic: 15_000_000n } : {}),
        strategyId: stratId,
      });
      await rt.submitSignedLeg({
        operationId: enterOpId,
        leg,
        userAddress: userKp.address,
        signedTxBase64: await signUnsigned(prep.unsignedTxBase64),
        strategyId: stratId,
      });
    }

    const syncBeforeExt = await rt.syncAuthoritativeAccount(userKp.address);
    const revBeforeExt = syncBeforeExt.account.accountRevision;
    const collatBeforeExt = syncBeforeExt.phoenixTrader.quoteLotCollateral;
    const pnlBeforeExt = rt.store.loadStrategies(userKp.address)[0].realizedPerpPnlAtomic;
    assert.ok(collatBeforeExt > 14_900_000n && collatBeforeExt <= 15_000_000n);

    // Out-of-band external actor deposits +10_000_000n fakeUsdc directly into Phoenix Trader on Surfpool!
    const extDep = await rt.phoenix.prepareUnsignedDepositCollateral({
      userAddress: userKp.address,
      amountAtoms: 10_000_000n,
    });
    const extSignedB64 = await signUnsigned(extDep.wireBase64);
    await rt.transport.broadcastAndConfirm(extSignedB64);

    // syncAuthoritativeAccount detects +10M external change -> pauses automation, bumps revision, updates delta!
    const syncAfterExt = await rt.syncAuthoritativeAccount(userKp.address);
    assert.ok(syncAfterExt.account.accountRevision > revBeforeExt);
    assert.equal(syncAfterExt.account.automationState, 'PAUSED_RECONCILIATION');
    assert.equal(syncAfterExt.phoenixTrader.quoteLotCollateral, collatBeforeExt + 10_000_000n);

    const stratExt = rt.store.loadStrategies(userKp.address)[0];
    assert.equal(stratExt.externalChangeStatus, 'EXTERNAL_DEPOSIT_DETECTED');
    assert.equal(stratExt.externalCollateralNetDeltaAtomic, 10_000_000n);
    assert.equal(stratExt.realizedPerpPnlAtomic, pnlBeforeExt);
    assert.equal(stratExt.attributableRemainingCollateralAtomic, collatBeforeExt);

    // Owner close (EXIT_PAIR) is still allowed even when PAUSED_RECONCILIATION, and leaves +10M untouched!
    const exitAuth = await rt.authorizeOperation({
      userAddress: userKp.address,
      clientKey: 's2_8_exit',
      operationType: 'EXIT_PAIR',
      requestedNotionalQuoteAtomic: 5_000_000n,
      expectedFundingBps: 0n,
      requestedSlippageBps: 150n,
      userInstructionText: 'Close open pair with external collateral protected',
      strategyId: stratId,
    });
    const exitOpId = exitAuth.operation!.operationId;
    for (const leg of ['perp', 'spot'] as const) {
      const prep = await rt.prepareLegTransaction({
        operationId: exitOpId,
        leg,
        userAddress: userKp.address,
        strategyId: stratId,
      });
      await rt.submitSignedLeg({
        operationId: exitOpId,
        leg,
        userAddress: userKp.address,
        signedTxBase64: await signUnsigned(prep.unsignedTxBase64),
        strategyId: stratId,
      });
    }

    const closedStrat = rt.store.loadStrategies(userKp.address)[0];
    assert.equal(closedStrat.lifecycle, 'CLOSED');
    const maxAttrWithdraw = closedStrat.attributableRemainingCollateralAtomic;
    assert.ok(maxAttrWithdraw > 0n && maxAttrWithdraw <= 15_500_000n);

    await rt.advanceLocalCooldownSlots();
    const wdAuth = await rt.authorizeOperation({
      userAddress: userKp.address,
      clientKey: 's2_8_wd',
      operationType: 'WITHDRAW',
      requestedNotionalQuoteAtomic: maxAttrWithdraw,
      expectedFundingBps: 0n,
      requestedSlippageBps: 0n,
      userInstructionText: 'Withdraw only attributable collateral',
      strategyId: stratId,
      withdrawMode: 'ALL',
    });
    const prepWd = await rt.prepareLegTransaction({
      operationId: wdAuth.operation!.operationId,
      leg: 'withdraw',
      userAddress: userKp.address,
      strategyId: stratId,
      withdrawAmountFakeUsdcAtomic: maxAttrWithdraw,
    });
    await rt.submitSignedLeg({
      operationId: wdAuth.operation!.operationId,
      leg: 'withdraw',
      userAddress: userKp.address,
      signedTxBase64: await signUnsigned(prepWd.unsignedTxBase64),
      strategyId: stratId,
      withdrawAmountFakeUsdcAtomic: maxAttrWithdraw,
    });

    // Final on-chain check: the external 10_000_000n fakeUsdc deposit MUST remain untouched in Phoenix Trader!
    const finalTrader = await rt.phoenix.resolveUserTraderInfo(userKp.address);
    assert.equal(finalTrader.quoteLotCollateral, 10_000_000n);
  } finally {
    rt.store.close();
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    } catch {
      // ignore transient Windows file lock
    }
  }
});
