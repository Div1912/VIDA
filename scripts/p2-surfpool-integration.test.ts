import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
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
import { OperationCoordinator } from '../src/domain/coordinator.js';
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
      strategies: { strategyId: string; lifecycle: string; attributedSpotAtoms: string; signedPerpBaseLots: string }[];
    };
    assert.equal(openState.strategies[0].lifecycle, 'OPEN');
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
