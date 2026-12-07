import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateStrategyDecision,
  OperationCoordinator,
} from '../src/domain/coordinator.js';
import { runDeterministicReplay, type ReplayEvent } from '../src/domain/replay.js';
import { projectUiLabel, StrategyApplicationService } from '../src/domain/service.js';
import {
  InvalidLifecycleTransitionError,
  transitionStrategyLifecycle,
  type StrategyState,
} from '../src/domain/strategy.js';
import type { DecisionInput, StrategyPolicy } from '../src/domain/types.js';

const POLICY: StrategyPolicy = {
  policyVersion: 4,
  maxNotionalQuoteAtomic: 500_000_000n,
  minExpectedFundingBps: 5n,
  maxSlippageBps: 50n,
  requireCurrentData: true,
};

function makeInput(overrides: Partial<DecisionInput> = {}): DecisionInput {
  return {
    accountId: 'acct_reg_1',
    accountRevision: 1,
    productMode: 'TRADE',
    controlMode: 'MANUAL',
    dataFreshness: 'CURRENT',
    authorityState: 'VALID',
    automationState: 'ENABLED',
    policy: POLICY,
    requestedNotionalQuoteAtomic: 60_000_000n,
    availableFreeQuoteAtomic: 100_000_000n,
    expectedFundingBps: 12n,
    requestedSlippageBps: 20n,
    userInstructionText: 'Basis pair',
    userPaused: false,
    nowMs: 1_700_000_000_000,
    quoteExpiresAtMs: 1_700_000_060_000,
    ...overrides,
  };
}

test('P1.15 (Defect A) competing client keys cannot over-reserve available capital or bypass UNKNOWN exposure', () => {
  const svc = new StrategyApplicationService();
  svc.setAuthoritativeAccountState('acct_reg_1', {
    ownerId: 'owner_1',
    accountRevision: 1,
    availableFreeQuoteAtomic: 100_000_000n,
    authorityState: 'VALID',
    policy: POLICY,
    environment: 'DEVNET_TEST',
  });
  svc.setTrustedRouteCapability('route_reg', 'EXECUTED_TEST');

  // First operation reserves 60 USDC out of 100 USDC
  const first = svc.submitAction({
    clientKey: 'ck_a',
    ownerId: 'owner_1',
    routeId: 'route_reg',
    canonicalPayloadHash: 'hash_a',
    operationType: 'ENTER_PAIR',
    routeCapabilityStatus: 'EXECUTED_TEST',
    decisionInput: makeInput({ requestedNotionalQuoteAtomic: 60_000_000n }),
  });
  assert.equal(first.businessStatus, 'ALLOW');
  assert.equal(svc.getReservedQuote('acct_reg_1'), 60_000_000n);

  // Second competing client key tries to reserve another 60 USDC (only 40 USDC unreserved!)
  const second = svc.submitAction({
    clientKey: 'ck_b',
    ownerId: 'owner_1',
    routeId: 'route_reg',
    canonicalPayloadHash: 'hash_b',
    operationType: 'ENTER_PAIR',
    routeCapabilityStatus: 'EXECUTED_TEST',
    decisionInput: makeInput({ requestedNotionalQuoteAtomic: 60_000_000n }),
  });
  assert.equal(second.httpStatus, 200);
  assert.equal(second.businessStatus, 'BLOCKED');
  assert.equal(second.submitted, false);
  assert.ok(second.reasonCodes.includes('INSUFFICIENT_FREE_CAPITAL'));
  assert.equal(svc.getReservedQuote('acct_reg_1'), 60_000_000n);

  // Mark first UNKNOWN -> even a small 10 USDC new entry key is blocked by unresolved UNKNOWN exposure
  svc.markOutcomeUnknown(first.operation!.operationId, 'TIMEOUT');
  const third = svc.submitAction({
    clientKey: 'ck_c',
    ownerId: 'owner_1',
    routeId: 'route_reg',
    canonicalPayloadHash: 'hash_c',
    operationType: 'ENTER_PAIR',
    routeCapabilityStatus: 'EXECUTED_TEST',
    decisionInput: makeInput({ requestedNotionalQuoteAtomic: 10_000_000n }),
  });
  assert.equal(third.httpStatus, 409);
  assert.equal(third.submitted, false);
  assert.ok(third.reasonCodes.includes('UNRESOLVED_UNKNOWN_EXPOSURE'));
  assert.equal(svc.getReservedQuote('acct_reg_1'), 60_000_000n);
});

test('P1.16 (Defect B) negative funding and paused automation block ENTER_PAIR but allow owner EXIT_PAIR and WITHDRAW', () => {
  const enterNegFunding = evaluateStrategyDecision(
    makeInput({
      operationType: 'ENTER_PAIR',
      expectedFundingBps: -10n,
    }),
  );
  assert.equal(enterNegFunding.status, 'ABSTAIN');

  const exitNegFundingPaused = evaluateStrategyDecision(
    makeInput({
      operationType: 'EXIT_PAIR',
      automationState: 'PAUSED_OWNER',
      expectedFundingBps: -10n,
    }),
  );
  assert.equal(exitNegFundingPaused.status, 'ALLOW');

  const withdrawNegFundingPaused = evaluateStrategyDecision(
    makeInput({
      operationType: 'WITHDRAW',
      automationState: 'PAUSED_INCIDENT',
      expectedFundingBps: -25n,
    }),
  );
  assert.equal(withdrawNegFundingPaused.status, 'ALLOW');
});

test('P1.17 (Defect C) hedged +10 SOL / -10 SOL pair cannot be marked CLOSED without closing legs or owner disposition', () => {
  const hedgedOpen: StrategyState = {
    strategyId: 'strat_hedged',
    lifecycle: 'EXITING',
    position: {
      spotBaseAtomic: 10_000_000_000n,
      signedPerpBaseAtomic: -10_000_000_000n,
      unresolvedOrderCount: 0,
      venueCollateralQuoteAtomic: 500_000_000n,
      maintenanceMarginQuoteAtomic: 100_000_000n,
      ownerAcceptedResidualDisposition: false,
    },
    hedgePolicyState: 'WITHIN_POLICY',
    marginPolicyState: 'WITHIN_POLICY',
  };

  assert.throws(
    () => transitionStrategyLifecycle(hedgedOpen, 'CLOSED'),
    (err: unknown) =>
      err instanceof InvalidLifecycleTransitionError && err.code === 'LEGS_NOT_CLOSED',
  );

  // With explicit owner disposition, closing is permitted
  const closedWithDisposition = transitionStrategyLifecycle(
    {
      ...hedgedOpen,
      position: { ...hedgedOpen.position, ownerAcceptedResidualDisposition: true },
    },
    'CLOSED',
  );
  assert.equal(closedWithDisposition.lifecycle, 'CLOSED');
});

test('P1.18 (Defect D) identical fillId and settlementId across different ingestion eventIds are applied once across all ledgers', () => {
  const events: ReplayEvent[] = [
    { eventId: 'ing_1', kind: 'DEPOSIT', quoteAtomic: 200_000_000n },
    {
      eventId: 'ing_2',
      scope: 'solana:phoenix:acct1',
      kind: 'SPOT_FILL',
      fillId: 'fill_unique_1',
      side: 'BUY',
      baseQtyAtomic: 1_000_000_000n,
      priceQuotePerBaseNum: 100_000_000n,
      priceQuotePerBaseDen: 1_000_000_000n,
      feeQuoteAtomic: 100_000n,
      feeBaseAtomic: 0n,
    },
    // Same fillId under different ingestion eventId must be deduplicated in BOTH episode and cash/position ledger
    {
      eventId: 'ing_3_replayed',
      scope: 'solana:phoenix:acct1',
      kind: 'SPOT_FILL',
      fillId: 'fill_unique_1',
      side: 'BUY',
      baseQtyAtomic: 1_000_000_000n,
      priceQuotePerBaseNum: 100_000_000n,
      priceQuotePerBaseDen: 1_000_000_000n,
      feeQuoteAtomic: 100_000n,
      feeBaseAtomic: 0n,
    },
    {
      eventId: 'ing_4',
      scope: 'solana:phoenix:acct1',
      kind: 'FUNDING_SETTLEMENT',
      settlementId: 'fund_unique_1',
      signedQuoteAtomic: 500_000n,
    },
    // Same settlementId under different ingestion eventId
    {
      eventId: 'ing_5_replayed',
      scope: 'solana:phoenix:acct1',
      kind: 'FUNDING_SETTLEMENT',
      settlementId: 'fund_unique_1',
      signedQuoteAtomic: 500_000n,
    },
    {
      eventId: 'ing_6',
      kind: 'MARK_PRICES',
      spotPriceNum: 100_000_000n,
      spotPriceDen: 1_000_000_000n,
      perpPriceNum: 100_000_000n,
      perpPriceDen: 1_000_000_000n,
    },
  ];

  const res = runDeterministicReplay(events);
  assert.equal(res.deduplicatedEventCount, 2);
  // Spot: bought 1 SOL once (not 2 SOL!)
  assert.equal(res.spotBaseAtomic, 1_000_000_000n);
  // Free quote: 200 - 100 - 0.10 + 0.50 = 100.40 USDC
  assert.equal(res.freeQuoteAtomic, 100_400_000n);
  // Realized funding: +0.50 USDC once (not +1.00 USDC!)
  assert.equal(res.realizedFundingQuoteAtomic, 500_000n);
  assert.equal(res.totalFeesQuoteAtomic, 100_000n);
  // Net PnL = +0.50 funding - 0.10 fee = +0.40 USDC
  assert.equal(res.capitalFlowAdjustedNetPnlQuoteAtomic, 400_000n);
  assert.equal(res.reconciliationDiscrepancyQuoteAtomic, 0n);
});

test('P1.19 (Defect E) SIMULATED cannot authorize live path, authoritative state overrides spoofing, and unconfirmed SUCCEEDED is rejected', () => {
  const liveSvc = new StrategyApplicationService();
  // Authoritative state says authority is REVOKED and balance is only 20 USDC
  liveSvc.setAuthoritativeAccountState('acct_reg_1', {
    ownerId: 'owner_1',
    accountRevision: 9,
    availableFreeQuoteAtomic: 20_000_000n,
    authorityState: 'REVOKED',
    policy: POLICY,
    environment: 'DEVNET_TEST',
  });
  liveSvc.setTrustedRouteCapability('route_live_test', 'EXECUTED_TEST');
  liveSvc.setTrustedRouteCapability('route_sim', 'SIMULATED');

  // Caller tries to spoof VALID authority and 100 USDC balance
  const spoofed = liveSvc.submitAction({
    clientKey: 'ck_spoof',
    ownerId: 'owner_1',
    routeId: 'route_live_test',
    canonicalPayloadHash: 'h_spoof',
    operationType: 'ENTER_PAIR',
    routeCapabilityStatus: 'EXECUTED_TEST',
    decisionInput: makeInput({
      authorityState: 'VALID',
      availableFreeQuoteAtomic: 100_000_000n,
    }),
  });
  assert.equal(spoofed.businessStatus, 'BLOCKED');
  assert.ok(spoofed.reasonCodes.includes('AUTHORITY_REVOKED'));

  // SIMULATED capability cannot authorize operation in default LIVE_OR_TESTNET mode
  liveSvc.setAuthoritativeAccountState('acct_reg_1', {
    ownerId: 'owner_1',
    accountRevision: 10,
    availableFreeQuoteAtomic: 100_000_000n,
    authorityState: 'VALID',
    policy: POLICY,
    environment: 'DEVNET_TEST',
  });
  const simBlocked = liveSvc.submitAction({
    clientKey: 'ck_sim',
    ownerId: 'owner_1',
    routeId: 'route_sim',
    canonicalPayloadHash: 'h_sim',
    operationType: 'ENTER_PAIR',
    routeCapabilityStatus: 'EXECUTED_TEST',
    decisionInput: makeInput(),
  });
  assert.equal(simBlocked.httpStatus, 422);
  assert.equal(simBlocked.businessStatus, 'CAPABILITY_UNPROVEN');
  assert.equal(simBlocked.operation, null);
  assert.ok(simBlocked.reasonCodes.includes('CAPABILITY_SIMULATED_NOT_LIVE'));

  // Isolated simulation context explicitly allows SIMULATED
  const simSvc = new StrategyApplicationService(new OperationCoordinator(), {
    executionContext: 'ISOLATED_SIMULATION',
  });
  simSvc.setAuthoritativeAccountState('acct_reg_1', {
    ownerId: 'owner_1',
    accountRevision: 1,
    availableFreeQuoteAtomic: 100_000_000n,
    authorityState: 'VALID',
    policy: POLICY,
    environment: 'ISOLATED_SIMULATION',
  });
  simSvc.setTrustedRouteCapability('route_sim', 'SIMULATED');
  const simAllowed = simSvc.submitAction({
    clientKey: 'ck_sim_iso',
    ownerId: 'owner_1',
    routeId: 'route_sim',
    canonicalPayloadHash: 'h_sim_iso',
    operationType: 'ENTER_PAIR',
    routeCapabilityStatus: 'SIMULATED',
    decisionInput: makeInput(),
  });
  assert.equal(simAllowed.httpStatus, 200);
  assert.equal(simAllowed.businessStatus, 'ALLOW');

  // Signed-not-submitted projection
  const op = simAllowed.operation!;
  simSvc.markSigned(op.operationId, 'local_sig_123');
  assert.equal(projectUiLabel(op), 'SIGNED_NOT_SUBMITTED');

  // Cannot reconcileTerminal to SUCCEEDED without CONFIRMED/FINALIZED finality
  assert.throws(
    () => simSvc.reconcileTerminal(op.operationId, 'SUCCEEDED', 'NOT_SUBMITTED'),
    (err: unknown) => err instanceof Error && 'code' in err && (err as { code: string }).code === 'UNCONFIRMED_SUCCEEDED_REJECTED',
  );
  // Reservation remains held
  assert.equal(simSvc.getReservedQuote('acct_reg_1'), 60_000_000n);
});
