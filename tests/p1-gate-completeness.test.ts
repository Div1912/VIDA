import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyFillToEpisode,
  createEmptyEpisode,
} from '../src/domain/accounting.js';
import {
  evaluateStrategyDecision,
  OperationCoordinator,
} from '../src/domain/coordinator.js';
import {
  projectWithdrawalStatus,
  StrategyApplicationService,
} from '../src/domain/service.js';
import {
  transitionStrategyLifecycle,
  type StrategyState,
} from '../src/domain/strategy.js';
import type { DecisionInput, StrategyPolicy } from '../src/domain/types.js';

const POLICY: StrategyPolicy = {
  policyVersion: 3,
  maxNotionalQuoteAtomic: 500_000_000n,
  minExpectedFundingBps: 5n,
  maxSlippageBps: 50n,
  requireCurrentData: true,
};

function makeInput(overrides: Partial<DecisionInput> = {}): DecisionInput {
  return {
    accountId: 'acct_gate_1',
    accountRevision: 5,
    productMode: 'MANAGED',
    controlMode: 'DELEGATED',
    dataFreshness: 'CURRENT',
    authorityState: 'VALID',
    automationState: 'ENABLED',
    policy: POLICY,
    requestedNotionalQuoteAtomic: 100_000_000n,
    availableFreeQuoteAtomic: 250_000_000n,
    expectedFundingBps: 15n,
    requestedSlippageBps: 20n,
    userInstructionText: 'Target 1 SOL delta-neutral basis',
    userPaused: false,
    nowMs: 1_700_000_000_000,
    quoteExpiresAtMs: 1_700_000_060_000,
    ...overrides,
  };
}

test('P1.12 moving weighted-average entry attribution across partial fills at different prices', () => {
  let ep = createEmptyEpisode();
  // Fill 1: Buy 1.0 SOL @ 100 USDC (fee in quote 0.10 USDC)
  ep = applyFillToEpisode(ep, {
    fillId: 'f_a',
    side: 'BUY',
    baseQtyAtomic: 1_000_000_000n,
    priceQuotePerBaseNum: 100_000_000n,
    priceQuotePerBaseDen: 1_000_000_000n,
    feeQuoteAtomic: 100_000n,
    feeBaseAtomic: 0n,
  });
  // Fill 2: Buy 1.0 SOL @ 120 USDC (fee in quote 0.12 USDC) -> weighted avg = 110 USDC/SOL
  ep = applyFillToEpisode(ep, {
    fillId: 'f_b',
    side: 'BUY',
    baseQtyAtomic: 1_000_000_000n,
    priceQuotePerBaseNum: 120_000_000n,
    priceQuotePerBaseDen: 1_000_000_000n,
    feeQuoteAtomic: 120_000n,
    feeBaseAtomic: 0n,
  });

  assert.equal(ep.netBaseQtyAtomic, 2_000_000_000n);
  // 220_000_000 / 2_000_000_000 = 110 USDC per 1e9 base
  assert.equal(ep.weightedAvgEntryNum, 220_000_000n);
  assert.equal(ep.weightedAvgEntryDen, 2_000_000_000n);
  assert.equal(ep.totalFeesQuoteAtomic, 220_000n);
});

test('P1.13 gapped/unavailable data and revoked/expired authority block execution', () => {
  const svc = new StrategyApplicationService();
  svc.setAuthoritativeAccountState('acct_gate_1', {
    ownerId: 'owner_1',
    accountRevision: 5,
    availableFreeQuoteAtomic: 250_000_000n,
    authorityState: 'VALID',
    policy: POLICY,
    environment: 'DEVNET_TEST',
  });
  svc.setTrustedRouteCapability('route_gate', 'EXECUTED_TEST');
  for (const freshness of ['STALE', 'GAPPED', 'UNAVAILABLE'] as const) {
    const res = svc.submitAction({
      clientKey: `ck_${freshness}`,
      ownerId: 'owner_1',
      routeId: 'route_gate',
      canonicalPayloadHash: `h_${freshness}`,
      operationType: 'ENTER_PAIR',
      routeCapabilityStatus: 'EXECUTED_TEST',
      decisionInput: makeInput({ dataFreshness: freshness }),
    });
    assert.equal(res.httpStatus, 200);
    assert.equal(res.businessStatus, 'BLOCKED');
    assert.equal(res.submitted, false);
    assert.ok(res.reasonCodes.includes(`DATA_${freshness}`));
  }

  for (const auth of ['UNPROVEN', 'EXPIRED', 'REVOKED', 'INSUFFICIENT'] as const) {
    const decision = evaluateStrategyDecision(makeInput({ authorityState: auth }));
    assert.equal(decision.status, 'BLOCKED');
    assert.ok(decision.reasonCodes.includes(`AUTHORITY_${auth}`));
  }
});

test('P1.14 pre-exposure ABORTED succeeds and dropped withdrawal payout keeps outstanding obligation', () => {
  const preExposure: StrategyState = {
    strategyId: 'strat_abort',
    lifecycle: 'FUNDING',
    position: {
      spotBaseAtomic: 0n,
      signedPerpBaseAtomic: 0n,
      unresolvedOrderCount: 0,
      venueCollateralQuoteAtomic: 0n,
      maintenanceMarginQuoteAtomic: 0n,
      ownerAcceptedResidualDisposition: false,
    },
    hedgePolicyState: 'WITHIN_POLICY',
    marginPolicyState: 'WITHIN_POLICY',
  };
  const aborted = transitionStrategyLifecycle(preExposure, 'ABORTED');
  assert.equal(aborted.lifecycle, 'ABORTED');

  const coordinator = new OperationCoordinator();
  const wd = coordinator.requestWithdrawal({
    withdrawalId: 'wd_drop',
    operationId: 'op_1',
    accountId: 'acct_gate_1',
    destination: 'OwnerDest11111111111111111111111111111111111',
    mode: 'ALL',
    requestedQuoteAtomic: 80_000_000n,
    availableFreeQuoteAtomic: 100_000_000n,
  });
  // Venue payout dropped after partial delivery -> stays BLOCKED with exact remaining obligation
  coordinator.advanceWithdrawal(wd.withdrawalId, 'BLOCKED', {
    deliveredQuoteAtomic: 25_000_000n,
    blockedReason: 'VENUE_QUEUE_DROPPED',
  });
  const proj = projectWithdrawalStatus(wd);
  assert.equal(proj.stage, 'BLOCKED');
  assert.equal(proj.isPaid, false);
  assert.equal(proj.outstandingQuoteAtomic, 55_000_000n);
});
