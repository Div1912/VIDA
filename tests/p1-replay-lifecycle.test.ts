import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateHedgePolicy,
  evaluateMarginPolicy,
  InvalidLifecycleTransitionError,
  transitionStrategyLifecycle,
  type StrategyState,
} from '../src/domain/strategy.js';
import { runDeterministicReplay, type ReplayEvent } from '../src/domain/replay.js';
import { evaluateStrategyDecision, hashDecisionInput } from '../src/domain/coordinator.js';
import type { DecisionInput, StrategyPolicy } from '../src/domain/types.js';

const POLICY: StrategyPolicy = {
  policyVersion: 2,
  maxNotionalQuoteAtomic: 500_000_000n,
  minExpectedFundingBps: 5n,
  maxSlippageBps: 50n,
  requireCurrentData: true,
};

function makeInput(overrides: Partial<DecisionInput> = {}): DecisionInput {
  return {
    accountId: 'acct_replay_1',
    accountRevision: 10,
    productMode: 'MANAGED',
    controlMode: 'DELEGATED',
    dataFreshness: 'CURRENT',
    authorityState: 'VALID',
    automationState: 'ENABLED',
    policy: POLICY,
    requestedNotionalQuoteAtomic: 150_000_000n,
    availableFreeQuoteAtomic: 300_000_000n,
    expectedFundingBps: 10n,
    requestedSlippageBps: 20n,
    userInstructionText: 'Maintain 1 SOL basis hedge max 50 bps slippage',
    userPaused: false,
    nowMs: 1_700_000_000_000,
    quoteExpiresAtMs: 1_700_000_030_000,
    ...overrides,
  };
}

test('P1.6 strategy lifecycle enforces closed/abort invariants and independent margin vs hedge states', () => {
  let strat: StrategyState = {
    strategyId: 'strat_1',
    lifecycle: 'PROPOSED',
    position: {
      spotBaseAtomic: 0n,
      signedPerpBaseAtomic: 0n,
      unresolvedOrderCount: 0,
      venueCollateralQuoteAtomic: 100_000_000n,
      maintenanceMarginQuoteAtomic: 20_000_000n,
      ownerAcceptedResidualDisposition: false,
    },
    hedgePolicyState: 'WITHIN_POLICY',
    marginPolicyState: 'WITHIN_POLICY',
  };

  strat = transitionStrategyLifecycle(strat, 'FUNDING');
  strat = transitionStrategyLifecycle(strat, 'ENTERING');
  // Simulate partial fill on spot + matching perp short, with 1 unresolved order
  strat = {
    ...strat,
    lifecycle: 'OPEN',
    position: {
      ...strat.position,
      spotBaseAtomic: 1_000_000_000n,
      signedPerpBaseAtomic: -1_000_000_000n,
      unresolvedOrderCount: 1,
      venueCollateralQuoteAtomic: 21_000_000n, // only 5% above 20M maintenance
    },
  };

  // Matched quantities -> hedge is WITHIN_POLICY even while margin falls OUTSIDE_POLICY (requires 20% buffer)
  assert.equal(evaluateHedgePolicy(strat.position, 1_000_000n, true), 'WITHIN_POLICY');
  assert.equal(evaluateMarginPolicy(strat.position, 2_000n, true), 'OUTSIDE_POLICY');

  // Cannot ABORT once position/order exists
  assert.throws(
    () => transitionStrategyLifecycle(strat, 'ABORTED'),
    (err: unknown) => err instanceof InvalidLifecycleTransitionError,
  );

  // Move to EXITING; cannot CLOSED while unresolvedOrderCount > 0 or residual exposure != 0
  strat = transitionStrategyLifecycle(strat, 'EXITING');
  assert.throws(
    () => transitionStrategyLifecycle(strat, 'CLOSED'),
    (err: unknown) =>
      err instanceof InvalidLifecycleTransitionError && err.code === 'UNRESOLVED_ORDERS_REMAIN',
  );

  strat = {
    ...strat,
    position: {
      ...strat.position,
      unresolvedOrderCount: 0,
      signedPerpBaseAtomic: -900_000_000n, // +0.1 SOL residual
    },
  };
  assert.throws(
    () => transitionStrategyLifecycle(strat, 'CLOSED'),
    (err: unknown) =>
      err instanceof InvalidLifecycleTransitionError && err.code === 'RESIDUAL_EXPOSURE_REMAIN'.replace('REMAIN', 'REMAINS'),
  );

  // Zero exposure and zero unresolved orders allows CLOSED
  strat = {
    ...strat,
    position: {
      ...strat.position,
      spotBaseAtomic: 0n,
      signedPerpBaseAtomic: 0n,
    },
  };
  strat = transitionStrategyLifecycle(strat, 'CLOSED');
  assert.equal(strat.lifecycle, 'CLOSED');
});

test('P1.7 stale quote blocks execution and user instruction text reaches decision input hash', () => {
  const fresh = makeInput();
  const modifiedPrompt = makeInput({
    userInstructionText: 'Do not exceed 20 USDC total exposure',
  });
  assert.notEqual(hashDecisionInput(fresh), hashDecisionInput(modifiedPrompt));

  const expired = evaluateStrategyDecision(
    makeInput({ nowMs: 1_700_000_030_001 }),
  );
  assert.equal(expired.status, 'BLOCKED');
  assert.ok(expired.reasonCodes.includes('QUOTE_EXPIRED'));

  const suggestBlocked = evaluateStrategyDecision(
    makeInput({ controlMode: 'SUGGEST' }),
  );
  assert.equal(suggestBlocked.status, 'BLOCKED');
  assert.ok(suggestBlocked.reasonCodes.includes('SUGGEST_MODE_CANNOT_EXECUTE'));
});

test('P1.8 deterministic replay reconciles partial fills, incomplete hedge, negative funding, ADL, fees and withdrawals', () => {
  // 1 SOL = 1_000_000_000 atomic; 1 USDC = 1_000_000 atomic.
  // Price = 100 USDC/SOL -> 100_000_000 / 1_000_000_000
  const events: ReplayEvent[] = [
    { eventId: 'ev_1', kind: 'DEPOSIT', quoteAtomic: 200_000_000n },
    // Duplicate deposit event must be deduplicated
    { eventId: 'ev_1', kind: 'DEPOSIT', quoteAtomic: 200_000_000n },
    // Spot buy 1.0 SOL @ 100 USDC, 0.10 USDC quote fee, 0.01 SOL base fee -> net 0.99 SOL
    {
      eventId: 'ev_2',
      kind: 'SPOT_FILL',
      fillId: 'spot_1',
      side: 'BUY',
      baseQtyAtomic: 1_000_000_000n,
      priceQuotePerBaseNum: 100_000_000n,
      priceQuotePerBaseDen: 1_000_000_000n,
      feeQuoteAtomic: 100_000n,
      feeBaseAtomic: 10_000_000n,
    },
    // Perp short partial fill 0.60 SOL @ 101 USDC (incomplete hedge: +0.39 SOL residual)
    {
      eventId: 'ev_3',
      kind: 'PERP_FILL',
      fillId: 'perp_1',
      side: 'SELL',
      baseQtyAtomic: 600_000_000n,
      priceQuotePerBaseNum: 101_000_000n,
      priceQuotePerBaseDen: 1_000_000_000n,
      feeQuoteAtomic: 60_000n,
    },
    // Failed tx still incurs network fee
    { eventId: 'ev_4', kind: 'NETWORK_OR_FAILED_TX_FEE', quoteAtomic: 5_000n },
    // Funding: +0.50 USDC then negative -0.20 USDC
    { eventId: 'ev_5', kind: 'FUNDING_SETTLEMENT', settlementId: 'f_1', signedQuoteAtomic: 500_000n },
    { eventId: 'ev_6', kind: 'FUNDING_SETTLEMENT', settlementId: 'f_2', signedQuoteAtomic: -200_000n },
    // Basis moves: spot 104 USDC, perp 103 USDC
    {
      eventId: 'ev_7',
      kind: 'MARK_PRICES',
      spotPriceNum: 104_000_000n,
      spotPriceDen: 1_000_000_000n,
      perpPriceNum: 103_000_000n,
      perpPriceDen: 1_000_000_000n,
    },
  ];

  const midSummary = runDeterministicReplay(events);
  assert.equal(midSummary.deduplicatedEventCount, 1);
  assert.equal(midSummary.spotBaseAtomic, 990_000_000n);
  assert.equal(midSummary.signedPerpBaseAtomic, -600_000_000n);
  // Residual exposure = 0.99 - 0.60 = +0.39 SOL
  assert.equal(midSummary.residualBaseAtomic, 390_000_000n);
  assert.equal(midSummary.realizedFundingQuoteAtomic, 300_000n);
  assert.equal(midSummary.totalFeesQuoteAtomic, 165_000n);
  assert.equal(midSummary.reconciliationDiscrepancyQuoteAtomic, 0n);

  // Now ADL closes 0.20 SOL short @ 103, cancel-race buys back 0.40 SOL @ 103, spot sells 0.99 SOL @ 104, withdraw 50 USDC
  const fullEvents: ReplayEvent[] = [
    ...events,
    {
      eventId: 'ev_8',
      kind: 'ADL_OR_EXTERNAL_PERP_REDUCTION',
      closedShortBaseAtomic: 200_000_000n,
      settlementPriceNum: 103_000_000n,
      settlementPriceDen: 1_000_000_000n,
      feeQuoteAtomic: 10_000n,
    },
    {
      eventId: 'ev_9',
      kind: 'PERP_FILL',
      fillId: 'perp_close_race',
      side: 'BUY',
      baseQtyAtomic: 400_000_000n,
      priceQuotePerBaseNum: 103_000_000n,
      priceQuotePerBaseDen: 1_000_000_000n,
      feeQuoteAtomic: 40_000n,
    },
    {
      eventId: 'ev_10',
      kind: 'SPOT_FILL',
      fillId: 'spot_exit',
      side: 'SELL',
      baseQtyAtomic: 990_000_000n,
      priceQuotePerBaseNum: 104_000_000n,
      priceQuotePerBaseDen: 1_000_000_000n,
      feeQuoteAtomic: 100_000n,
      feeBaseAtomic: 0n,
    },
    { eventId: 'ev_11', kind: 'WITHDRAWAL', quoteAtomic: 50_000_000n },
  ];

  const finalSummary = runDeterministicReplay(fullEvents);
  assert.equal(finalSummary.spotBaseAtomic, 0n);
  assert.equal(finalSummary.signedPerpBaseAtomic, 0n);
  assert.equal(finalSummary.residualBaseAtomic, 0n);
  assert.equal(finalSummary.externalContributionsQuoteAtomic, 200_000_000n);
  assert.equal(finalSummary.externalDistributionsQuoteAtomic, 50_000_000n);
  assert.equal(finalSummary.totalFeesQuoteAtomic, 315_000n);
  // Spot: paid 100 USDC for 0.99 SOL, sold 0.99 SOL @ 104 = 102.96 USDC (+2.96 USDC)
  // Perp: shorted 0.60 SOL @ 101 = 60.60, closed 0.60 SOL @ 103 = 61.80 (-1.20 USDC)
  // Funding: +0.30 USDC; Fees: -0.315 USDC -> Net PnL = 2.96 - 1.20 + 0.30 - 0.315 = +1.745 USDC (1_745_000n)
  assert.equal(finalSummary.capitalFlowAdjustedNetPnlQuoteAtomic, 1_745_000n);
  assert.equal(finalSummary.reconciliationDiscrepancyQuoteAtomic, 0n);
});
