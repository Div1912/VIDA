import test from 'node:test';
import assert from 'node:assert/strict';
import {
  convertDecimals,
  divideRound,
  roundToLotIncrement,
  scaleRational,
} from '../src/domain/money.js';
import {
  applyFillToEpisode,
  applyFundingToEpisode,
  computeCapitalFlowAdjustedNetPnl,
  computeResidualBaseExposure,
  createEmptyEpisode,
} from '../src/domain/accounting.js';
import {
  DomainConflictError,
  evaluateStrategyDecision,
  OperationCoordinator,
} from '../src/domain/coordinator.js';
import type { DecisionInput, StrategyPolicy } from '../src/domain/types.js';

const BASE_POLICY: StrategyPolicy = {
  policyVersion: 1,
  maxNotionalQuoteAtomic: 100_000_000n, // 100 USDC (6 decimals)
  minExpectedFundingBps: 5n,
  maxSlippageBps: 50n,
  requireCurrentData: true,
};

function makeDecisionInput(overrides: Partial<DecisionInput> = {}): DecisionInput {
  return {
    accountId: 'acct_test_1',
    accountRevision: 3,
    productMode: 'TRADE',
    controlMode: 'MANUAL',
    dataFreshness: 'CURRENT',
    authorityState: 'VALID',
    automationState: 'ENABLED',
    policy: BASE_POLICY,
    requestedNotionalQuoteAtomic: 50_000_000n,
    availableFreeQuoteAtomic: 80_000_000n,
    expectedFundingBps: 12n,
    requestedSlippageBps: 25n,
    userInstructionText: 'Enter SOL basis pair with 50 USDC',
    userPaused: false,
    ...overrides,
  };
}

test('P1.1 exact amount units, rounding directions, lot increment and decimal conversion', () => {
  assert.equal(divideRound(10n, 3n, 'FLOOR'), 3n);
  assert.equal(divideRound(10n, 3n, 'CEIL'), 4n);
  assert.equal(divideRound(-10n, 3n, 'FLOOR'), -4n);
  assert.equal(divideRound(-10n, 3n, 'TRUNC'), -3n);

  assert.equal(scaleRational(1_000_000n, 33n, 10_000n, 'CEIL'), 3_300n);
  const lot = roundToLotIncrement(1_234_567n, 10_000n);
  assert.equal(lot.rounded, 1_230_000n);
  assert.equal(lot.residual, 4_567n);

  assert.equal(convertDecimals(1_500_000_000n, 9, 6, 'FLOOR'), 1_500_000n);
  assert.equal(convertDecimals(1_500_000n, 6, 9, 'TRUNC'), 1_500_000_000n);
});

test('P1.2 capital-flow-adjusted Net PnL never counts deposits as gains', () => {
  // Started with 100 USDC, deposited 50 USDC, withdrew 20 USDC, ended with 135 USDC -> Net PnL = +5 USDC
  const netPnl = computeCapitalFlowAdjustedNetPnl({
    startingEquityQuoteAtomic: 100_000_000n,
    endingEquityQuoteAtomic: 135_000_000n,
    externalContributionsQuoteAtomic: 50_000_000n,
    externalDistributionsQuoteAtomic: 20_000_000n,
  });
  assert.equal(netPnl, 5_000_000n);
});

test('P1.3 signed residual exposure, partial fills, base-token fees, and funding signs', () => {
  let spotEpisode = createEmptyEpisode();
  // Spot buy of 1.0 SOL (1e9 lamports) with 0.001 SOL base fee -> net 0.999 SOL
  spotEpisode = applyFillToEpisode(spotEpisode, {
    fillId: 'fill_spot_1',
    side: 'BUY',
    baseQtyAtomic: 1_000_000_000n,
    priceQuotePerBaseNum: 150_000_000n,
    priceQuotePerBaseDen: 1_000_000_000n,
    feeQuoteAtomic: 150_000n,
    feeBaseAtomic: 1_000_000n,
  });
  // Idempotent replay of same fillId must not double-count
  spotEpisode = applyFillToEpisode(spotEpisode, {
    fillId: 'fill_spot_1',
    side: 'BUY',
    baseQtyAtomic: 1_000_000_000n,
    priceQuotePerBaseNum: 150_000_000n,
    priceQuotePerBaseDen: 1_000_000_000n,
    feeQuoteAtomic: 150_000n,
    feeBaseAtomic: 1_000_000n,
  });
  assert.equal(spotEpisode.netBaseQtyAtomic, 999_000_000n);
  assert.equal(spotEpisode.totalFeesQuoteAtomic, 150_000n);

  // Positive funding (+0.40 USDC) then negative funding (-0.15 USDC) -> net +0.25 USDC
  spotEpisode = applyFundingToEpisode(spotEpisode, {
    settlementId: 'fund_1',
    signedQuoteAtomic: 400_000n,
  });
  spotEpisode = applyFundingToEpisode(spotEpisode, {
    settlementId: 'fund_2',
    signedQuoteAtomic: -150_000n,
  });
  // Duplicate funding event ignored
  spotEpisode = applyFundingToEpisode(spotEpisode, {
    settlementId: 'fund_2',
    signedQuoteAtomic: -150_000n,
  });
  assert.equal(spotEpisode.realizedFundingQuoteAtomic, 250_000n);

  // Perp short only partially filled (-0.80 SOL) -> residual long +0.199 SOL
  const residual = computeResidualBaseExposure({
    spotBaseAtomic: spotEpisode.netBaseQtyAtomic,
    signedPerpBaseAtomic: -800_000_000n,
  });
  assert.equal(residual, 199_000_000n);
});

test('P1.4 blocked and abstaining decisions cannot authorize execution', () => {
  const coordinator = new OperationCoordinator();

  const staleDecision = evaluateStrategyDecision(
    makeDecisionInput({ dataFreshness: 'STALE' }),
  );
  assert.equal(staleDecision.status, 'BLOCKED');
  assert.ok(staleDecision.reasonCodes.includes('DATA_STALE'));

  assert.throws(
    () =>
      coordinator.authorizeAndCreateOperation(staleDecision, {
        clientKey: 'ck_1',
        ownerId: 'owner_1',
        accountId: 'acct_test_1',
        operationType: 'ENTER_PAIR',
        canonicalPayloadHash: 'hash_1',
        reservedQuoteAtomic: 50_000_000n,
      }),
    (err: unknown) => err instanceof DomainConflictError && err.code === 'DECISION_BLOCKED',
  );

  const abstainDecision = evaluateStrategyDecision(
    makeDecisionInput({ expectedFundingBps: 2n }),
  );
  assert.equal(abstainDecision.status, 'ABSTAIN');
  assert.ok(abstainDecision.reasonCodes.includes('FUNDING_BELOW_MIN_THRESHOLD'));

  assert.throws(
    () =>
      coordinator.authorizeAndCreateOperation(abstainDecision, {
        clientKey: 'ck_2',
        ownerId: 'owner_1',
        accountId: 'acct_test_1',
        operationType: 'ENTER_PAIR',
        canonicalPayloadHash: 'hash_2',
        reservedQuoteAtomic: 50_000_000n,
      }),
    (err: unknown) => err instanceof DomainConflictError && err.code === 'DECISION_ABSTAIN',
  );

  // User pause constraint reaches decision input and blocks
  const pausedDecision = evaluateStrategyDecision(
    makeDecisionInput({ userPaused: true }),
  );
  assert.equal(pausedDecision.status, 'BLOCKED');
  assert.equal(coordinator.getReservedQuote('acct_test_1'), 0n);
});

test('P1.5 idempotency, uncertain UNKNOWN outcome retention, and independent withdrawal stages', () => {
  const coordinator = new OperationCoordinator();
  const allowed = evaluateStrategyDecision(makeDecisionInput());
  assert.equal(allowed.status, 'ALLOW');

  const op1 = coordinator.authorizeAndCreateOperation(allowed, {
    clientKey: 'ck_enter_1',
    ownerId: 'owner_1',
    accountId: 'acct_test_1',
    operationType: 'ENTER_PAIR',
    canonicalPayloadHash: 'payload_abc',
    reservedQuoteAtomic: 50_000_000n,
  });

  // Same key + same payload -> returns original operation without double reservation
  const op1Replay = coordinator.authorizeAndCreateOperation(allowed, {
    clientKey: 'ck_enter_1',
    ownerId: 'owner_1',
    accountId: 'acct_test_1',
    operationType: 'ENTER_PAIR',
    canonicalPayloadHash: 'payload_abc',
    reservedQuoteAtomic: 50_000_000n,
  });
  assert.equal(op1Replay.operationId, op1.operationId);
  assert.equal(coordinator.getReservedQuote('acct_test_1'), 50_000_000n);

  // Same key + different payload -> 409 conflict
  assert.throws(
    () =>
      coordinator.authorizeAndCreateOperation(allowed, {
        clientKey: 'ck_enter_1',
        ownerId: 'owner_1',
        accountId: 'acct_test_1',
        operationType: 'ENTER_PAIR',
        canonicalPayloadHash: 'payload_xyz',
        reservedQuoteAtomic: 50_000_000n,
      }),
    (err: unknown) =>
      err instanceof DomainConflictError && err.code === 'IDEMPOTENCY_PAYLOAD_MISMATCH',
  );

  // Transport timeout -> UNKNOWN, reservation still held
  coordinator.markOutcomeUnknown(op1.operationId, 'RPC_TIMEOUT');
  assert.equal(op1.lifecycle, 'RECONCILING');
  assert.equal(op1.txLifecycle, 'UNKNOWN');
  assert.equal(coordinator.getReservedQuote('acct_test_1'), 50_000_000n);

  // Withdrawal cannot spend reserved capital (only 30 USDC free out of 80 USDC total)
  const blockedWd = coordinator.requestWithdrawal({
    withdrawalId: 'wd_1',
    operationId: op1.operationId,
    accountId: 'acct_test_1',
    destination: 'OwnerDest11111111111111111111111111111111111',
    mode: 'EXACT_NET',
    requestedQuoteAtomic: 40_000_000n,
    availableFreeQuoteAtomic: 80_000_000n - coordinator.getReservedQuote('acct_test_1'),
  });
  assert.equal(blockedWd.stage, 'BLOCKED');

  // After terminal reconciliation, reservation releases and withdrawal can proceed through independent stages
  coordinator.reconcileTerminal(op1.operationId, 'FAILED', 'EXPIRED');
  assert.equal(coordinator.getReservedQuote('acct_test_1'), 0n);

  const wd2 = coordinator.requestWithdrawal({
    withdrawalId: 'wd_2',
    operationId: op1.operationId,
    accountId: 'acct_test_1',
    destination: 'OwnerDest11111111111111111111111111111111111',
    mode: 'EXACT_NET',
    requestedQuoteAtomic: 40_000_000n,
    availableFreeQuoteAtomic: 80_000_000n - coordinator.getReservedQuote('acct_test_1'),
  });
  assert.equal(wd2.stage, 'RESERVED');
  coordinator.advanceWithdrawal('wd_2', 'PAID', {
    deliveredQuoteAtomic: 40_000_000n,
    payoutTxSignature: 'sim_payout_sig',
  });
  assert.equal(wd2.stage, 'PAID');
  assert.equal(wd2.deliveredQuoteAtomic, 40_000_000n);
});
