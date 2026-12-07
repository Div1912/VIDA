import test from 'node:test';
import assert from 'node:assert/strict';
import {
  projectUiLabel,
  projectWithdrawalStatus,
  StrategyApplicationService,
} from '../src/domain/service.js';
import type { DecisionInput, StrategyPolicy } from '../src/domain/types.js';

const POLICY: StrategyPolicy = {
  policyVersion: 1,
  maxNotionalQuoteAtomic: 200_000_000n,
  minExpectedFundingBps: 5n,
  maxSlippageBps: 50n,
  requireCurrentData: true,
};

function makeDecisionInput(overrides: Partial<DecisionInput> = {}): DecisionInput {
  return {
    accountId: 'acct_svc_1',
    accountRevision: 1,
    productMode: 'TRADE',
    controlMode: 'MANUAL',
    dataFreshness: 'CURRENT',
    authorityState: 'VALID',
    automationState: 'ENABLED',
    policy: POLICY,
    requestedNotionalQuoteAtomic: 50_000_000n,
    availableFreeQuoteAtomic: 100_000_000n,
    expectedFundingBps: 10n,
    requestedSlippageBps: 25n,
    userInstructionText: 'Enter SOL funding pair',
    userPaused: false,
    nowMs: 1_700_000_000_000,
    quoteExpiresAtMs: 1_700_000_060_000,
    ...overrides,
  };
}

test('P1.9 service returns HTTP 200 with submitted:false and no operation when decision is BLOCKED or ABSTAIN', () => {
  const svc = new StrategyApplicationService(undefined, { executionContext: 'ISOLATED_SIMULATION' });
  svc.setAuthoritativeAccountState('acct_svc_1', {
    ownerId: 'owner_1',
    accountRevision: 1,
    availableFreeQuoteAtomic: 100_000_000n,
    authorityState: 'VALID',
    policy: POLICY,
    environment: 'ISOLATED_SIMULATION',
  });
  svc.setTrustedRouteCapability('route_sim', 'SIMULATED');

  const blocked = svc.submitAction({
    clientKey: 'svc_blocked_1',
    ownerId: 'owner_1',
    routeId: 'route_sim',
    canonicalPayloadHash: 'p_1',
    operationType: 'ENTER_PAIR',
    routeCapabilityStatus: 'SIMULATED',
    decisionInput: makeDecisionInput({ dataFreshness: 'STALE' }),
  });

  assert.equal(blocked.httpStatus, 200);
  assert.equal(blocked.businessStatus, 'BLOCKED');
  assert.equal(blocked.submitted, false);
  assert.equal(blocked.uiLabel, 'BLOCKED');
  assert.equal(blocked.operation, null);
  assert.ok(!blocked.allowedNextActions.includes('REQUEST_WALLET_SIGNATURE'));
  assert.equal(svc.getReservedQuote('acct_svc_1'), 0n);

  const abstained = svc.submitAction({
    clientKey: 'svc_abstain_1',
    ownerId: 'owner_1',
    routeId: 'route_sim',
    canonicalPayloadHash: 'p_2',
    operationType: 'ENTER_PAIR',
    routeCapabilityStatus: 'SIMULATED',
    decisionInput: makeDecisionInput({ expectedFundingBps: 1n }),
  });

  assert.equal(abstained.httpStatus, 200);
  assert.equal(abstained.businessStatus, 'ABSTAIN');
  assert.equal(abstained.submitted, false);
  assert.equal(abstained.uiLabel, 'ABSTAINED');
  assert.equal(abstained.operation, null);
});

test('P1.10 unproven route capability fails closed even when policy decision allows', () => {
  const svc = new StrategyApplicationService();
  svc.setAuthoritativeAccountState('acct_svc_1', {
    ownerId: 'owner_1',
    accountRevision: 1,
    availableFreeQuoteAtomic: 100_000_000n,
    authorityState: 'VALID',
    policy: POLICY,
    environment: 'DEVNET_TEST',
  });
  const res = svc.submitAction({
    clientKey: 'svc_unproven_1',
    ownerId: 'owner_1',
    routeId: 'route_unproven',
    canonicalPayloadHash: 'p_3',
    operationType: 'ENTER_PAIR',
    routeCapabilityStatus: 'UNVERIFIED',
    decisionInput: makeDecisionInput(),
  });

  assert.equal(res.httpStatus, 422);
  assert.equal(res.businessStatus, 'CAPABILITY_UNPROVEN');
  assert.equal(res.submitted, false);
  assert.equal(res.operation, null);
  assert.equal(res.retryClassification, 'NEVER');
  assert.equal(svc.getReservedQuote('acct_svc_1'), 0n);
});

test('P1.11 service idempotent replay, 409 payload conflict, UNKNOWN projection, and withdrawal payout check', () => {
  const svc = new StrategyApplicationService();
  svc.setAuthoritativeAccountState('acct_svc_1', {
    ownerId: 'owner_1',
    accountRevision: 1,
    availableFreeQuoteAtomic: 100_000_000n,
    authorityState: 'VALID',
    policy: POLICY,
    environment: 'DEVNET_TEST',
  });
  svc.setTrustedRouteCapability('route_test', 'EXECUTED_TEST');
  const input = makeDecisionInput({ userInstructionText: 'Cap slippage at 25 bps' });

  const first = svc.submitAction({
    clientKey: 'svc_ok_1',
    ownerId: 'owner_1',
    routeId: 'route_test',
    canonicalPayloadHash: 'payload_v1',
    operationType: 'ENTER_PAIR',
    routeCapabilityStatus: 'EXECUTED_TEST',
    decisionInput: input,
  });

  assert.equal(first.httpStatus, 200);
  assert.equal(first.businessStatus, 'ALLOW');
  assert.equal(first.submitted, false);
  assert.equal(first.uiLabel, 'AWAITING_SIGNATURE');
  assert.ok(first.operation !== null);
  assert.equal(svc.getReservedQuote('acct_svc_1'), 50_000_000n);

  // Mark unknown after transport ambiguity -> replay returns 202 RECONCILE_FIRST without new reservation
  svc.markOutcomeUnknown(first.operation.operationId, 'GATEWAY_504');
  const replay = svc.submitAction({
    clientKey: 'svc_ok_1',
    ownerId: 'owner_1',
    routeId: 'route_test',
    canonicalPayloadHash: 'payload_v1',
    operationType: 'ENTER_PAIR',
    routeCapabilityStatus: 'EXECUTED_TEST',
    decisionInput: input,
  });

  assert.equal(replay.httpStatus, 202);
  assert.equal(replay.uiLabel, 'OUTCOME_UNKNOWN_RECONCILING');
  assert.equal(replay.retryClassification, 'RECONCILE_FIRST');
  assert.equal(replay.operation?.operationId, first.operation.operationId);
  assert.equal(svc.getReservedQuote('acct_svc_1'), 50_000_000n);

  // Conflicting payload with same clientKey returns 409
  const conflict = svc.submitAction({
    clientKey: 'svc_ok_1',
    ownerId: 'owner_1',
    routeId: 'route_test',
    canonicalPayloadHash: 'payload_v2_different',
    operationType: 'ENTER_PAIR',
    routeCapabilityStatus: 'EXECUTED_TEST',
    decisionInput: input,
  });
  assert.equal(conflict.httpStatus, 409);
  assert.equal(conflict.retryClassification, 'NEVER');
  assert.ok(conflict.reasonCodes.includes('IDEMPOTENCY_PAYLOAD_MISMATCH'));

  // Confirmed + reconciled paired legs & postconditions transition cleanly
  svc.markLegSigned(first.operation.operationId, 'spot', 'spot_sig_p1_11');
  svc.markLegSubmitted(first.operation.operationId, 'spot', 'FINALIZED');
  svc.markLegSigned(first.operation.operationId, 'perp', 'perp_sig_p1_11');
  svc.markLegSubmitted(first.operation.operationId, 'perp', 'FINALIZED');
  const finalOp = svc.reconcileTerminal(first.operation.operationId, 'SUCCEEDED', 'FINALIZED', {
    postconditionsVerified: true,
    receiptVerified: true,
  });
  assert.equal(projectUiLabel(finalOp), 'SUCCEEDED');
  assert.equal(svc.getReservedQuote('acct_svc_1'), 0n);

  // Closed position != paid withdrawal until full amount delivered
  const partialWd = projectWithdrawalStatus({
    withdrawalId: 'wd_part',
    operationId: finalOp.operationId,
    accountId: 'acct_svc_1',
    destination: 'Owner11111111111111111111111111111111111111',
    mode: 'EXACT_NET',
    requestedQuoteAtomic: 50_000_000n,
    deliveredQuoteAtomic: 30_000_000n,
    stage: 'WAITING_TRANSFER',
  });
  assert.equal(partialWd.isPaid, false);
  assert.equal(partialWd.outstandingQuoteAtomic, 20_000_000n);
});
