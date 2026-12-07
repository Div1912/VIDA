import { address, type Signature } from '@solana/kit';
import { StrategyApplicationService } from '../domain/service.js';
import {
  transitionStrategyLifecycle,
  type StrategyState,
} from '../domain/strategy.js';
import type { StrategyPolicy } from '../domain/types.js';
import {
  JupiterSpotAdapter,
  MAINNET_USDC_MINT,
  WSOL_MINT,
} from '../adapters/jupiter-spot.js';
import { PhoenixPerpLocalAdapter } from '../adapters/phoenix-perp.js';
import { LocalSolanaTransport } from '../adapters/rpc.js';

export interface P2SliceReceipt {
  readonly rpcUrl: string;
  readonly traderAuthority: string;
  readonly enterOperationId: string;
  readonly spotEnterSig: string;
  readonly spotUsdcReceived: bigint;
  readonly perpEnterSig: string;
  readonly openPerpBaseLots: bigint;
  readonly openPerpBaseAtoms: bigint;
  readonly exitOperationId: string;
  readonly spotExitSig: string;
  readonly perpExitSig: string;
  readonly finalPerpBaseLots: bigint;
  readonly finalUsdcBalance: bigint;
  readonly finalLifecycle: StrategyState['lifecycle'];
}

const LOCAL_SLICE_POLICY: StrategyPolicy = {
  policyVersion: 1,
  maxNotionalQuoteAtomic: 500_000_000n,
  minExpectedFundingBps: 5n,
  maxSlippageBps: 150n,
  requireCurrentData: true,
};

/**
 * Execute one complete P2 vertical slice in a strictly local Surfpool environment:
 * User intent -> Decision/Policy -> Fresh quote -> Signing -> Jupiter spot + Phoenix perp
 * -> Reconciled open pair -> Exit decision -> Paired close -> Reconciled closed state.
 */
export async function runP2LocalVerticalSlice(params?: {
  rpcUrl?: string;
  actorName?: string;
  spotSolLamports?: bigint;
  perpBaseUnits?: string;
}): Promise<P2SliceReceipt> {
  const rpcUrl = params?.rpcUrl ?? 'http://127.0.0.1:8899';
  const actorName = params?.actorName ?? 'taker0';
  const spotSolLamports = params?.spotSolLamports ?? 50_000_000n; // 0.05 SOL
  const perpBaseUnits = params?.perpBaseUnits ?? '0.05';

  const transport = new LocalSolanaTransport(rpcUrl);
  const jupiter = new JupiterSpotAdapter(transport);
  const phoenix = new PhoenixPerpLocalAdapter(transport);
  await phoenix.initLocalSigners();
  const { signer: traderSigner } = phoenix.getActor(actorName);

  // Ensure local actor has SOL for Surfpool spot swap + fees (local-only airdrop)
  const initialSol = await transport.getSolBalance(traderSigner.address);
  if (initialSol < 500_000_000n) {
    const sig = (await transport.rawRpcCall('requestAirdrop', [
      traderSigner.address,
      1_000_000_000,
    ])) as Signature;
    for (let i = 0; i < 30; i++) {
      const st = (await transport.rpc.getSignatureStatuses([sig]).send()).value[0];
      if (st?.confirmationStatus === 'confirmed' || st?.confirmationStatus === 'finalized') break;
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  // 1. Fetch fresh spot quote from Jupiter V2 /build + verify Phoenix position starts flat
  const spotEnterQuote = await jupiter.fetchQuoteAndInstructions({
    taker: traderSigner.address,
    inputMint: WSOL_MINT,
    outputMint: MAINNET_USDC_MINT,
    amountAtomic: spotSolLamports,
    slippageBps: 100,
  });
  const prePerpPos = await phoenix.readSolPosition(actorName);

  // 2. Normal application decision & policy gate (never bypass planner)
  // Using ISOLATED_SIMULATION context explicitly labeled for local Surfpool execution
  const service = new StrategyApplicationService(undefined, {
    executionContext: 'ISOLATED_SIMULATION',
  });
  const freeCapital = 100_000_000n;
  service.setAuthoritativeAccountState(traderSigner.address, {
    accountRevision: 1,
    availableFreeQuoteAtomic: freeCapital,
    authorityState: 'VALID',
  });

  const enterDecisionRes = service.submitAction({
    clientKey: `p2_local_enter_${Date.now()}`,
    ownerId: traderSigner.address,
    canonicalPayloadHash: `enter_${spotSolLamports.toString()}_${perpBaseUnits}`,
    operationType: 'ENTER_PAIR',
    routeCapabilityStatus: 'SIMULATED',
    decisionInput: {
      accountId: traderSigner.address,
      accountRevision: 1,
      productMode: 'TRADE',
      controlMode: 'MANUAL',
      operationType: 'ENTER_PAIR',
      dataFreshness: 'CURRENT',
      authorityState: 'VALID',
      automationState: 'ENABLED',
      policy: LOCAL_SLICE_POLICY,
      requestedNotionalQuoteAtomic: spotEnterQuote.expectedOutAmountAtomic,
      availableFreeQuoteAtomic: freeCapital,
      expectedFundingBps: 12n,
      requestedSlippageBps: 100n,
      userInstructionText: `Enter ${perpBaseUnits} SOL basis pair on local Surfpool`,
      userPaused: false,
      nowMs: Date.now(),
      quoteExpiresAtMs: spotEnterQuote.expiresAtMs,
    },
  });

  if (enterDecisionRes.businessStatus !== 'ALLOW' || !enterDecisionRes.operation) {
    throw new Error(`Enter decision blocked: ${JSON.stringify(enterDecisionRes.reasonCodes)}`);
  }
  const enterOp = enterDecisionRes.operation;

  // 3. Execute actual spot leg (Jupiter Swap V2) + actual perp leg (Phoenix SOL-PERP short)
  const spotEnterTx = await jupiter.executeSwap(traderSigner, spotEnterQuote);
  const perpEnterTx = await phoenix.placeSolMarketOrder({
    actorName,
    side: 'SHORT',
    baseUnits: perpBaseUnits,
    priceLimitUsd: '100',
  });

  service.reconcileTerminal(enterOp.operationId, 'SUCCEEDED', 'CONFIRMED', {
    txSignature: `${spotEnterTx.signature}|${perpEnterTx.signature}`,
  });

  // 4. Reconcile open paired state from actual chain accounts
  const openPerpPos = await phoenix.readSolPosition(actorName);
  const openUsdcBalance = await transport.getTokenBalance(
    traderSigner.address,
    address(MAINNET_USDC_MINT),
  );

  let strat: StrategyState = {
    strategyId: `strat_${enterOp.operationId}`,
    lifecycle: 'PROPOSED',
    position: {
      spotBaseAtomic: 0n,
      signedPerpBaseAtomic: 0n,
      unresolvedOrderCount: 0,
      venueCollateralQuoteAtomic: freeCapital,
      maintenanceMarginQuoteAtomic: 10_000_000n,
      ownerAcceptedResidualDisposition: false,
    },
    hedgePolicyState: 'WITHIN_POLICY',
    marginPolicyState: 'WITHIN_POLICY',
  };
  strat = transitionStrategyLifecycle(strat, 'FUNDING');
  strat = transitionStrategyLifecycle(strat, 'ENTERING');
  strat = {
    ...transitionStrategyLifecycle(strat, 'OPEN'),
    position: {
      ...strat.position,
      spotBaseAtomic: spotSolLamports,
      signedPerpBaseAtomic: openPerpPos.signedBaseAtoms - prePerpPos.signedBaseAtoms,
    },
  };

  // 5. Normal Exit decision & paired close
  const spotExitQuote = await jupiter.fetchQuoteAndInstructions({
    taker: traderSigner.address,
    inputMint: MAINNET_USDC_MINT,
    outputMint: WSOL_MINT,
    amountAtomic: openUsdcBalance,
    slippageBps: 100,
  });

  const exitDecisionRes = service.submitAction({
    clientKey: `p2_local_exit_${Date.now()}`,
    ownerId: traderSigner.address,
    canonicalPayloadHash: `exit_${openUsdcBalance.toString()}_${perpBaseUnits}`,
    operationType: 'EXIT_PAIR',
    routeCapabilityStatus: 'SIMULATED',
    decisionInput: {
      accountId: traderSigner.address,
      accountRevision: 1,
      productMode: 'TRADE',
      controlMode: 'MANUAL',
      operationType: 'EXIT_PAIR',
      dataFreshness: 'CURRENT',
      authorityState: 'VALID',
      automationState: 'ENABLED',
      policy: LOCAL_SLICE_POLICY,
      requestedNotionalQuoteAtomic: openUsdcBalance,
      availableFreeQuoteAtomic: freeCapital,
      expectedFundingBps: 0n,
      requestedSlippageBps: 100n,
      userInstructionText: `Close ${perpBaseUnits} SOL basis pair on local Surfpool`,
      userPaused: false,
      nowMs: Date.now(),
      quoteExpiresAtMs: spotExitQuote.expiresAtMs,
    },
  });

  if (exitDecisionRes.businessStatus !== 'ALLOW' || !exitDecisionRes.operation) {
    throw new Error(`Exit decision blocked: ${JSON.stringify(exitDecisionRes.reasonCodes)}`);
  }
  const exitOp = exitDecisionRes.operation;

  strat = transitionStrategyLifecycle(strat, 'EXITING');

  const spotExitTx = await jupiter.executeSwap(traderSigner, spotExitQuote);
  const perpExitTx = await phoenix.placeSolMarketOrder({
    actorName,
    side: 'LONG',
    baseUnits: perpBaseUnits,
    priceLimitUsd: '200',
  });

  service.reconcileTerminal(exitOp.operationId, 'SUCCEEDED', 'CONFIRMED', {
    txSignature: `${spotExitTx.signature}|${perpExitTx.signature}`,
  });

  const finalPerpPos = await phoenix.readSolPosition(actorName);
  const finalUsdcBalance = await transport.getTokenBalance(
    traderSigner.address,
    address(MAINNET_USDC_MINT),
  );

  strat = {
    ...strat,
    position: {
      ...strat.position,
      spotBaseAtomic: 0n,
      signedPerpBaseAtomic: finalPerpPos.signedBaseAtoms - prePerpPos.signedBaseAtoms,
      unresolvedOrderCount: 0,
    },
  };
  strat = transitionStrategyLifecycle(strat, 'CLOSED');

  return {
    rpcUrl,
    traderAuthority: traderSigner.address,
    enterOperationId: enterOp.operationId,
    spotEnterSig: spotEnterTx.signature,
    spotUsdcReceived: spotEnterTx.actualOutDeltaAtomic,
    perpEnterSig: perpEnterTx.signature,
    openPerpBaseLots: openPerpPos.signedBaseLots,
    openPerpBaseAtoms: openPerpPos.signedBaseAtoms,
    exitOperationId: exitOp.operationId,
    spotExitSig: spotExitTx.signature,
    perpExitSig: perpExitTx.signature,
    finalPerpBaseLots: finalPerpPos.signedBaseLots,
    finalUsdcBalance,
    finalLifecycle: strat.lifecycle,
  };
}
