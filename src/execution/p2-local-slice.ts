import { address } from '@solana/kit';
import { computeResidualBaseExposure } from '../domain/accounting.js';
import { OperationCoordinator } from '../domain/coordinator.js';
import {
  StrategyApplicationService,
  projectUiLabel,
  projectWithdrawalStatus,
} from '../domain/service.js';
import {
  evaluateHedgePolicy,
  evaluateMarginPolicy,
  transitionStrategyLifecycle,
  type StrategyState,
} from '../domain/strategy.js';
import type { HedgePolicyState, StrategyPolicy } from '../domain/types.js';
import {
  JupiterSpotAdapter,
  MAINNET_USDC_MINT,
  WSOL_MINT,
} from '../adapters/jupiter-spot.js';
import {
  formatPhoenixBaseUnitsFromLots,
  PHOENIX_FAKE_USDC_MINT,
  PHOENIX_WITHDRAW_COOLDOWN_SLOTS,
  PhoenixPerpLocalAdapter,
  sizePerpShortFromSpotLamports,
} from '../adapters/phoenix-perp.js';
import { LocalSolanaTransport } from '../adapters/rpc.js';
import {
  handoffLegForWalletSignature,
  WalletSigningRejectedError,
  type BrowserWalletAdapter,
} from '../wallet/wallet-handoff.js';

export interface P2LocalSliceReceipt {
  readonly rpcUrl: string;
  readonly traderAuthority: string;
  readonly unrelatedWalletSolBeforeLamports: bigint;
  readonly unrelatedWalletSolAfterLamports: bigint;
  readonly jupiterUsdcMint: string;
  readonly jupiterUsdcBeforeAtomic: bigint;
  readonly jupiterUsdcAfterEntryAtomic: bigint;
  readonly jupiterUsdcAfterExitAtomic: bigint;
  readonly phoenixFakeUsdcMint: string;
  readonly phoenixFakeUsdcBeforeAtomic: bigint;
  readonly phoenixFakeUsdcAfterWithdrawAtomic: bigint;
  readonly enterOperationId: string;
  readonly spotEnterSig: string;
  readonly spotEnterFeeLamports: bigint;
  readonly spotEnterRentLockedLamports: bigint;
  readonly actualPurchasedSpotSolLamports: bigint;
  readonly perpEnterSig: string;
  readonly perpShortSizedLots: bigint;
  readonly openPerpBaseLots: bigint;
  readonly openPerpBaseAtoms: bigint;
  readonly openResidualBaseAtoms: bigint;
  readonly openHedgePolicyState: HedgePolicyState;
  readonly exitOperationId: string;
  readonly perpExitSig: string;
  readonly spotExitSig: string;
  readonly spotSoldLamports: bigint;
  readonly finalAttributedSpotAtoms: bigint;
  readonly finalPerpBaseLots: bigint;
  readonly finalLifecycle: StrategyState['lifecycle'];
  readonly earlyWithdrawRejected: boolean;
  readonly withdrawCooldownTxSig: string;
  readonly withdrawDeliveredFakeUsdcAtomic: bigint;
  readonly withdrawalStage: string;
}

const LOCAL_SLICE_POLICY: StrategyPolicy = {
  policyVersion: 1,
  maxNotionalQuoteAtomic: 500_000_000n,
  minExpectedFundingBps: 5n,
  maxSlippageBps: 150n,
  requireCurrentData: true,
};

const ROUTE_ID = 'surfpool_local_jupiter_v2_phoenix_rise';

/**
 * Execute the corrected VIDA funding-basis P2 vertical slice on local Surfpool:
 * Entry: Buy SOL using USDC (Jupiter V2) + open matching SOL-PERP SHORT (Phoenix).
 * Exit: Reduce-only close SOL-PERP SHORT (Phoenix) + sell ONLY attributed SOL inventory (Jupiter V2).
 * Withdrawal: Verify 150-slot Phoenix cooldown, advance Surfpool slots, withdraw fakeUsdc to owner.
 */
export async function runP2LocalVerticalSlice(params?: {
  rpcUrl?: string;
  actorName?: string;
  entryUsdcAtomic?: bigint;
  maxHedgeResidualAtoms?: bigint;
  walletAdapter?: BrowserWalletAdapter;
  withdrawAmountAtoms?: bigint;
}): Promise<P2LocalSliceReceipt> {
  const rpcUrl = params?.rpcUrl ?? 'http://127.0.0.1:8899';
  const actorName = params?.actorName ?? 'taker0';
  const entryUsdcAtomic = params?.entryUsdcAtomic ?? 10_000_000n; // 10.00 USDC
  const maxHedgeResidualAtoms = params?.maxHedgeResidualAtoms ?? 10_000_000n; // 1 lot tolerance
  const withdrawAmountAtoms = params?.withdrawAmountAtoms ?? 1_000_000n; // 1.00 fakeUsdc

  const transport = new LocalSolanaTransport(rpcUrl);
  const jupiter = new JupiterSpotAdapter(transport);
  const phoenix = new PhoenixPerpLocalAdapter(transport);
  await phoenix.initLocalSigners();
  const actor = phoenix.getActor(actorName);
  const traderAddress = actor.signer.address;

  const wallet: BrowserWalletAdapter = params?.walletAdapter ?? {
    walletPublicKey: traderAddress,
    signPreparedTransaction: async (_leg, prepare) => prepare(),
  };

  // Ensure local test balances exist on Surfpool:
  // 1) >= 1.0 SOL unrelated wallet balance for fees & unrelated holdings test
  // 2) >= 20.0 cloned mainnet USDC (EPjFW...) for Jupiter spot leg
  const currentSol = await transport.getSolBalance(traderAddress);
  if (currentSol < 1_000_000_000n) {
    await transport.airdropLocal(traderAddress, 1_500_000_000n);
  }
  const currentUsdc = await transport.getTokenBalance(
    traderAddress,
    address(MAINNET_USDC_MINT),
  );
  if (currentUsdc < entryUsdcAtomic) {
    await transport.rawRpcCall('surfnet_setTokenAccount', [
      traderAddress,
      MAINNET_USDC_MINT,
      { amount: Number(entryUsdcAtomic * 2n), state: 'initialized' },
    ]);
  }

  // Verify flat starting perpetual position
  const prePerpPos = await phoenix.readSolPosition(actorName);
  if (prePerpPos.signedBaseLots !== 0n) {
    throw new Error(
      `FLAT_START_REQUIRED: Expected flat SOL-PERP starting position, got ${prePerpPos.signedBaseLots.toString()} lots`,
    );
  }

  const unrelatedWalletSolBefore = await transport.getSolBalance(traderAddress);
  const jupiterUsdcBefore = await transport.getTokenBalance(
    traderAddress,
    address(MAINNET_USDC_MINT),
  );
  const phoenixFakeUsdcBefore = await phoenix.readActorFakeUsdcBalance(actorName);

  // Set up authoritative application service (never trusts caller claims)
  const coordinator = new OperationCoordinator();
  const service = new StrategyApplicationService(coordinator, {
    executionContext: 'ISOLATED_SIMULATION',
  });
  service.setAuthoritativeAccountState(traderAddress, {
    ownerId: traderAddress,
    accountRevision: 1,
    availableFreeQuoteAtomic: jupiterUsdcBefore,
    authorityState: 'VALID',
    policy: LOCAL_SLICE_POLICY,
    environment: 'LOCAL_SURFPOOL',
  });
  service.setTrustedRouteCapability(ROUTE_ID, 'SIMULATED');

  // 1. Fetch fresh spot BUY quote (USDC -> SOL)
  const spotEnterQuote = await jupiter.fetchQuoteAndInstructions({
    intent: 'ENTRY_BUY_SOL',
    taker: traderAddress,
    inputMint: MAINNET_USDC_MINT,
    outputMint: WSOL_MINT,
    amountAtomic: entryUsdcAtomic,
    slippageBps: 100,
  });

  // 2. Normal application decision & policy gate (ENTER_PAIR)
  const enterProj = service.submitAction({
    clientKey: `p2_entry_${Date.now()}`,
    ownerId: traderAddress,
    routeId: ROUTE_ID,
    canonicalPayloadHash: `entry_buy_sol_${entryUsdcAtomic.toString()}`,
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
      policy: LOCAL_SLICE_POLICY,
      requestedNotionalQuoteAtomic: entryUsdcAtomic,
      availableFreeQuoteAtomic: jupiterUsdcBefore,
      expectedFundingBps: 15n,
      requestedSlippageBps: 100n,
      userInstructionText: `Buy SOL with ${entryUsdcAtomic.toString()} USDC and short matching SOL-PERP`,
      userPaused: false,
      nowMs: Date.now(),
      quoteExpiresAtMs: spotEnterQuote.expiresAtMs,
    },
  });

  if (enterProj.businessStatus !== 'ALLOW' || !enterProj.operation) {
    throw new Error(`Entry decision blocked: ${JSON.stringify(enterProj.reasonCodes)}`);
  }
  const enterOp = enterProj.operation;

  let strat: StrategyState = {
    strategyId: `strat_${enterOp.operationId}`,
    lifecycle: 'PROPOSED',
    position: {
      spotBaseAtomic: 0n,
      signedPerpBaseAtomic: 0n,
      unresolvedOrderCount: 0,
      venueCollateralQuoteAtomic: prePerpPos.quoteLotCollateral,
      maintenanceMarginQuoteAtomic: 10_000_000n,
      ownerAcceptedResidualDisposition: false,
    },
    hedgePolicyState: 'UNKNOWN',
    marginPolicyState: 'UNKNOWN',
  };
  strat = transitionStrategyLifecycle(strat, 'FUNDING');
  strat = transitionStrategyLifecycle(strat, 'ENTERING');

  // 3. Sign spot leg via browser-wallet handoff, record signature BEFORE broadcast, submit & confirm
  const spotSignRes = await handoffLegForWalletSignature({
    service,
    operation: enterOp,
    leg: 'spot',
    wallet,
    prepareSignedTx: () => jupiter.signSwap(actor.signer, spotEnterQuote),
  });
  if (!spotSignRes.signed) {
    throw new WalletSigningRejectedError(spotSignRes.reason);
  }
  service.markLegSubmitted(enterOp.operationId, 'spot', 'SUBMITTED');
  const spotEnterTx = await jupiter.broadcastAndReconcileSwap(
    traderAddress,
    spotSignRes.envelope,
    spotEnterQuote,
  );
  service.markLegSubmitted(enterOp.operationId, 'spot', 'CONFIRMED');

  // Derive ACTUAL purchased SOL from transaction metadata (never wallet balance delta)
  const actualPurchasedSpotSol = spotEnterTx.actualSolSwapDeltaLamports;
  if (actualPurchasedSpotSol <= 0n) {
    throw new Error(
      `Spot entry produced non-positive SOL swap output: ${actualPurchasedSpotSol.toString()}`,
    );
  }

  // Size perp short strictly from actual purchased spot SOL rounded DOWN to Phoenix lot size
  const sizing = sizePerpShortFromSpotLamports(actualPurchasedSpotSol);

  // 4. Sign perp short order, record signature BEFORE broadcast, submit & confirm
  const perpSignRes = await handoffLegForWalletSignature({
    service,
    operation: enterOp,
    leg: 'perp',
    wallet,
    prepareSignedTx: () =>
      phoenix.signSolMarketOrder({
        actorName,
        side: 'SHORT',
        baseUnits: sizing.baseUnitsDecimal,
        priceLimitUsd: '100',
        reduceOnly: false,
      }),
  });
  if (!perpSignRes.signed) {
    service.markOutcomeUnknown(enterOp.operationId, 'PERP_SIGN_REJECTED_WITH_OPEN_SPOT');
    throw new WalletSigningRejectedError(perpSignRes.reason);
  }
  service.markLegSubmitted(enterOp.operationId, 'perp', 'SUBMITTED');
  const perpEnterTx = await phoenix.broadcastSignedOrder(perpSignRes.envelope);
  service.markLegSubmitted(enterOp.operationId, 'perp', 'CONFIRMED');

  // 5. Reconcile real post-execution Phoenix Trader position BEFORE marking operation SUCCEEDED
  const openPerpPos = await phoenix.readSolPosition(actorName);
  const jupiterUsdcAfterEntry = await transport.getTokenBalance(
    traderAddress,
    address(MAINNET_USDC_MINT),
  );

  if (openPerpPos.signedBaseLots >= 0n) {
    service.markOutcomeUnknown(enterOp.operationId, 'PERP_SHORT_DID_NOT_FILL');
    throw new Error(
      `Expected negative SOL-PERP short position after entry, got ${openPerpPos.signedBaseLots.toString()} lots`,
    );
  }

  const openResidualBaseAtoms = computeResidualBaseExposure({
    spotBaseAtomic: actualPurchasedSpotSol,
    signedPerpBaseAtomic: openPerpPos.signedBaseAtoms,
  });

  const openPositionState = {
    spotBaseAtomic: actualPurchasedSpotSol,
    signedPerpBaseAtomic: openPerpPos.signedBaseAtoms,
    unresolvedOrderCount: openPerpPos.unresolvedOrderCount,
    venueCollateralQuoteAtomic: openPerpPos.quoteLotCollateral,
    maintenanceMarginQuoteAtomic: 10_000_000n,
    ownerAcceptedResidualDisposition: false,
  };
  const openHedgePolicyState = evaluateHedgePolicy(
    openPositionState,
    maxHedgeResidualAtoms,
    true,
  );
  const openMarginPolicyState = evaluateMarginPolicy(openPositionState, 2000n, true);

  strat = {
    ...transitionStrategyLifecycle(strat, 'OPEN'),
    position: openPositionState,
    hedgePolicyState: openHedgePolicyState,
    marginPolicyState: openMarginPolicyState,
  };

  // ONLY NOW mark operation SUCCEEDED with verified postconditions & receipts
  service.recordLegReceipt({
    operationId: enterOp.operationId,
    leg: 'spot',
    signature: spotEnterTx.signature,
    slot: spotEnterTx.slot,
    feeLamports: spotEnterTx.feeLamports,
    actualUsdcDeltaAtomic: spotEnterTx.actualUsdcDeltaAtomic,
    actualSolDeltaLamports: spotEnterTx.actualSolSwapDeltaLamports,
    rentLockedLamports: spotEnterTx.netRentLockedLamports,
    verifiedAtMs: Date.now(),
  });
  service.recordLegReceipt({
    operationId: enterOp.operationId,
    leg: 'perp',
    signature: perpEnterTx.signature,
    slot: perpEnterTx.slot,
    feeLamports: perpEnterTx.feeLamports,
    reconciledPerpLots: openPerpPos.signedBaseLots,
    reconciledCollateralAtomic: openPerpPos.quoteLotCollateral,
    verifiedAtMs: Date.now(),
  });
  service.reconcileTerminal(enterOp.operationId, 'SUCCEEDED', 'CONFIRMED', {
    postconditionsVerified: true,
    receiptVerified: true,
  });

  // Update authoritative account state after entry (unrelated wallet balance remains separate)
  service.setAuthoritativeAccountState(traderAddress, {
    ownerId: traderAddress,
    accountRevision: 2,
    availableFreeQuoteAtomic: jupiterUsdcAfterEntry,
    authorityState: 'VALID',
    policy: LOCAL_SLICE_POLICY,
    environment: 'LOCAL_SURFPOOL',
  });

  // 6. Paired Exit (EXIT_PAIR): reduceOnly perp close + sell ONLY attributed spot SOL
  const closePerpBaseUnits = formatPhoenixBaseUnitsFromLots(
    openPerpPos.signedBaseLots < 0n ? -openPerpPos.signedBaseLots : openPerpPos.signedBaseLots,
  );
  const spotExitQuote = await jupiter.fetchQuoteAndInstructions({
    intent: 'EXIT_SELL_SOL',
    taker: traderAddress,
    inputMint: WSOL_MINT,
    outputMint: MAINNET_USDC_MINT,
    amountAtomic: actualPurchasedSpotSol, // ONLY strategy-attributed spot SOL
    slippageBps: 100,
  });

  const exitProj = service.submitAction({
    clientKey: `p2_exit_${Date.now()}`,
    ownerId: traderAddress,
    routeId: ROUTE_ID,
    canonicalPayloadHash: `exit_pair_${actualPurchasedSpotSol.toString()}_${closePerpBaseUnits}`,
    operationType: 'EXIT_PAIR',
    routeCapabilityStatus: 'SIMULATED',
    decisionInput: {
      accountId: traderAddress,
      accountRevision: 2,
      productMode: 'TRADE',
      controlMode: 'MANUAL',
      operationType: 'EXIT_PAIR',
      dataFreshness: 'CURRENT',
      authorityState: 'VALID',
      automationState: 'PAUSED_OWNER', // Owner exit succeeds even when automation is paused
      policy: LOCAL_SLICE_POLICY,
      requestedNotionalQuoteAtomic: spotExitQuote.expectedOutAmountAtomic,
      availableFreeQuoteAtomic: jupiterUsdcAfterEntry,
      expectedFundingBps: -10n, // Negative funding does not block exit
      requestedSlippageBps: 100n,
      userInstructionText: `Reduce-only close ${closePerpBaseUnits} SOL-PERP and sell attributed ${actualPurchasedSpotSol.toString()} lamports`,
      userPaused: false,
      nowMs: Date.now(),
      quoteExpiresAtMs: spotExitQuote.expiresAtMs,
    },
  });

  if (exitProj.businessStatus !== 'ALLOW' || !exitProj.operation) {
    throw new Error(`Exit decision blocked: ${JSON.stringify(exitProj.reasonCodes)}`);
  }
  const exitOp = exitProj.operation;
  strat = transitionStrategyLifecycle(strat, 'EXITING');

  // Step 6a: Reduce-only perp close
  const perpExitSign = await handoffLegForWalletSignature({
    service,
    operation: exitOp,
    leg: 'perp',
    wallet,
    prepareSignedTx: () =>
      phoenix.signSolMarketOrder({
        actorName,
        side: 'LONG',
        baseUnits: closePerpBaseUnits,
        priceLimitUsd: '200',
        reduceOnly: true,
      }),
  });
  if (!perpExitSign.signed) {
    throw new WalletSigningRejectedError(perpExitSign.reason);
  }
  service.markLegSubmitted(exitOp.operationId, 'perp', 'SUBMITTED');
  const perpExitTx = await phoenix.broadcastSignedOrder(perpExitSign.envelope);
  service.markLegSubmitted(exitOp.operationId, 'perp', 'CONFIRMED');

  const postExitPerpPos = await phoenix.readSolPosition(actorName);
  if (postExitPerpPos.signedBaseLots !== 0n) {
    throw new Error(
      `PERP_EXIT_INCOMPLETE: Expected 0 SOL-PERP lots after reduceOnly close, got ${postExitPerpPos.signedBaseLots.toString()}`,
    );
  }

  // Step 6b: Sell ONLY attributed spot SOL inventory back to USDC
  const spotExitSign = await handoffLegForWalletSignature({
    service,
    operation: exitOp,
    leg: 'spot',
    wallet,
    prepareSignedTx: () => jupiter.signSwap(actor.signer, spotExitQuote),
  });
  if (!spotExitSign.signed) {
    throw new WalletSigningRejectedError(spotExitSign.reason);
  }
  service.markLegSubmitted(exitOp.operationId, 'spot', 'SUBMITTED');
  const spotExitTx = await jupiter.broadcastAndReconcileSwap(
    traderAddress,
    spotExitSign.envelope,
    spotExitQuote,
  );
  service.markLegSubmitted(exitOp.operationId, 'spot', 'CONFIRMED');

  // Reconcile attributed spot sold directly from transaction metadata
  const soldSpotSolAbs =
    spotExitTx.actualSolSwapDeltaLamports < 0n
      ? -spotExitTx.actualSolSwapDeltaLamports
      : 0n;
  const remainingAttributedSpotAtoms =
    actualPurchasedSpotSol > soldSpotSolAbs
      ? actualPurchasedSpotSol - soldSpotSolAbs
      : 0n;

  if (remainingAttributedSpotAtoms !== 0n || postExitPerpPos.signedBaseLots !== 0n) {
    throw new Error(
      `EXIT_RECONCILIATION_INCOMPLETE: spotRem=${remainingAttributedSpotAtoms.toString()}, perpLots=${postExitPerpPos.signedBaseLots.toString()}`,
    );
  }

  service.recordLegReceipt({
    operationId: exitOp.operationId,
    leg: 'perp',
    signature: perpExitTx.signature,
    slot: perpExitTx.slot,
    feeLamports: perpExitTx.feeLamports,
    reconciledPerpLots: postExitPerpPos.signedBaseLots,
    reconciledCollateralAtomic: postExitPerpPos.quoteLotCollateral,
    verifiedAtMs: Date.now(),
  });
  service.recordLegReceipt({
    operationId: exitOp.operationId,
    leg: 'spot',
    signature: spotExitTx.signature,
    slot: spotExitTx.slot,
    feeLamports: spotExitTx.feeLamports,
    actualUsdcDeltaAtomic: spotExitTx.actualUsdcDeltaAtomic,
    actualSolDeltaLamports: spotExitTx.actualSolSwapDeltaLamports,
    verifiedAtMs: Date.now(),
  });
  service.reconcileTerminal(exitOp.operationId, 'SUCCEEDED', 'CONFIRMED', {
    postconditionsVerified: true,
    receiptVerified: true,
  });
  if (projectUiLabel(exitOp) !== 'SUCCEEDED') {
    throw new Error(`Expected SUCCEEDED uiLabel, got ${projectUiLabel(exitOp)}`);
  }

  strat = {
    ...strat,
    position: {
      spotBaseAtomic: remainingAttributedSpotAtoms,
      signedPerpBaseAtomic: postExitPerpPos.signedBaseAtoms,
      unresolvedOrderCount: postExitPerpPos.unresolvedOrderCount,
      venueCollateralQuoteAtomic: postExitPerpPos.quoteLotCollateral,
      maintenanceMarginQuoteAtomic: 0n,
      ownerAcceptedResidualDisposition: false,
    },
  };
  strat = transitionStrategyLifecycle(strat, 'CLOSED');

  const jupiterUsdcAfterExit = await transport.getTokenBalance(
    traderAddress,
    address(MAINNET_USDC_MINT),
  );
  const unrelatedWalletSolAfter = await transport.getSolBalance(traderAddress);

  // 7. Task 7A: Phoenix collateral withdrawal & 150-slot cooldown workflow (separate from CLOSED)
  // Deposit a fresh 1,000,000 fakeUsdc chunk so lastDepositSlot resets to currentSlot for cooldown verification.
  await phoenix.depositCollateral({
    actorName,
    amountAtoms: withdrawAmountAtoms,
  });
  const fakeUsdcAfterDeposit = await phoenix.readActorFakeUsdcBalance(actorName);

  const wd = coordinator.requestWithdrawal({
    withdrawalId: `wd_${exitOp.operationId}`,
    operationId: exitOp.operationId,
    accountId: traderAddress,
    destination: actor.fakeUsdcTokenAccount,
    mode: 'EXACT_NET',
    requestedQuoteAtomic: withdrawAmountAtoms,
    availableFreeQuoteAtomic: postExitPerpPos.quoteLotCollateral,
  });
  coordinator.advanceWithdrawal(wd.withdrawalId, 'WAITING_VENUE');

  let earlyWithdrawRejected = false;
  try {
    await phoenix.withdrawCollateral({
      actorName,
      amountAtoms: withdrawAmountAtoms,
    });
  } catch {
    earlyWithdrawRejected = true;
  }
  if (!earlyWithdrawRejected) {
    throw new Error('COOLDOWN_NOT_ENFORCED: Early withdrawal succeeded before 150 slots elapsed');
  }

  // Advance Surfpool by >150 slots via explicit local time travel and execute withdrawal
  await transport.timeTravelSlots(PHOENIX_WITHDRAW_COOLDOWN_SLOTS + 5n);
  const withdrawTx = await phoenix.withdrawCollateral({
    actorName,
    amountAtoms: withdrawAmountAtoms,
  });
  const phoenixFakeUsdcAfterWithdraw = await phoenix.readActorFakeUsdcBalance(actorName);
  const deliveredFakeUsdc = phoenixFakeUsdcAfterWithdraw - fakeUsdcAfterDeposit;

  if (deliveredFakeUsdc !== withdrawAmountAtoms) {
    throw new Error(
      `WITHDRAW_DELIVERY_MISMATCH: expected ${withdrawAmountAtoms.toString()}, got ${deliveredFakeUsdc.toString()}`,
    );
  }
  coordinator.advanceWithdrawal(wd.withdrawalId, 'PAID', {
    deliveredQuoteAtomic: deliveredFakeUsdc,
    payoutTxSignature: withdrawTx.signature,
  });
  const wdProjection = projectWithdrawalStatus(wd);

  return {
    rpcUrl,
    traderAuthority: traderAddress,
    unrelatedWalletSolBeforeLamports: unrelatedWalletSolBefore,
    unrelatedWalletSolAfterLamports: unrelatedWalletSolAfter,
    jupiterUsdcMint: MAINNET_USDC_MINT,
    jupiterUsdcBeforeAtomic: jupiterUsdcBefore,
    jupiterUsdcAfterEntryAtomic: jupiterUsdcAfterEntry,
    jupiterUsdcAfterExitAtomic: jupiterUsdcAfterExit,
    phoenixFakeUsdcMint: PHOENIX_FAKE_USDC_MINT,
    phoenixFakeUsdcBeforeAtomic: phoenixFakeUsdcBefore,
    phoenixFakeUsdcAfterWithdrawAtomic: phoenixFakeUsdcAfterWithdraw,
    enterOperationId: enterOp.operationId,
    spotEnterSig: spotEnterTx.signature,
    spotEnterFeeLamports: spotEnterTx.feeLamports,
    spotEnterRentLockedLamports: spotEnterTx.netRentLockedLamports,
    actualPurchasedSpotSolLamports: actualPurchasedSpotSol,
    perpEnterSig: perpEnterTx.signature,
    perpShortSizedLots: sizing.shortBaseLots,
    openPerpBaseLots: openPerpPos.signedBaseLots,
    openPerpBaseAtoms: openPerpPos.signedBaseAtoms,
    openResidualBaseAtoms,
    openHedgePolicyState,
    exitOperationId: exitOp.operationId,
    perpExitSig: perpExitTx.signature,
    spotExitSig: spotExitTx.signature,
    spotSoldLamports: soldSpotSolAbs,
    finalAttributedSpotAtoms: remainingAttributedSpotAtoms,
    finalPerpBaseLots: postExitPerpPos.signedBaseLots,
    finalLifecycle: strat.lifecycle,
    earlyWithdrawRejected,
    withdrawCooldownTxSig: withdrawTx.signature,
    withdrawDeliveredFakeUsdcAtomic: deliveredFakeUsdc,
    withdrawalStage: wdProjection.stage,
  };
}
