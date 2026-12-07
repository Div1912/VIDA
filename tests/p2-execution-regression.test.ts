import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DomainConflictError,
  OperationCoordinator,
} from '../src/domain/coordinator.js';
import {
  StrategyApplicationService,
  projectUiLabel,
  projectWithdrawalStatus,
} from '../src/domain/service.js';
import {
  evaluateHedgePolicy,
  transitionStrategyLifecycle,
  type StrategyState,
} from '../src/domain/strategy.js';
import type { DecisionInput, StrategyPolicy } from '../src/domain/types.js';
import {
  assertSpotDirection,
  extractSpotFillFromReceipt,
  MAINNET_USDC_MINT,
  WSOL_MINT,
} from '../src/adapters/jupiter-spot.js';
import { sizePerpShortFromSpotLamports } from '../src/adapters/phoenix-perp.js';
import { assertLocalRpcUrl } from '../src/adapters/rpc.js';
import {
  handoffLegForWalletSignature,
  renderTruthfulBrowserStatus,
  WalletSigningRejectedError,
  type BrowserWalletAdapter,
} from '../src/wallet/wallet-handoff.js';

const POLICY: StrategyPolicy = {
  policyVersion: 1,
  maxNotionalQuoteAtomic: 500_000_000n,
  minExpectedFundingBps: 5n,
  maxSlippageBps: 100n,
  requireCurrentData: true,
};

function makeDecisionInput(overrides: Partial<DecisionInput> = {}): DecisionInput {
  return {
    accountId: 'trader_local_1',
    accountRevision: 1,
    productMode: 'TRADE',
    controlMode: 'MANUAL',
    operationType: 'ENTER_PAIR',
    dataFreshness: 'CURRENT',
    authorityState: 'VALID',
    automationState: 'ENABLED',
    policy: POLICY,
    requestedNotionalQuoteAtomic: 10_000_000n,
    availableFreeQuoteAtomic: 50_000_000n,
    expectedFundingBps: 15n,
    requestedSlippageBps: 50n,
    userInstructionText: 'Buy SOL with USDC and short matching SOL-PERP',
    userPaused: false,
    nowMs: 1_000_000,
    quoteExpiresAtMs: 1_060_000,
    ...overrides,
  };
}

function makeReadyService(availableFreeQuoteAtomic = 50_000_000n): StrategyApplicationService {
  const service = new StrategyApplicationService(new OperationCoordinator(), {
    executionContext: 'ISOLATED_SIMULATION',
  });
  service.setAuthoritativeAccountState('trader_local_1', {
    ownerId: 'owner_1',
    accountRevision: 1,
    availableFreeQuoteAtomic,
    authorityState: 'VALID',
    policy: POLICY,
  });
  service.setTrustedRouteCapability('surfpool_route', 'SIMULATED');
  return service;
}

test('P2.1 — Spot entry enforces USDC->SOL and rejects reversed SOL->USDC direction (vice versa on exit)', () => {
  assert.doesNotThrow(() =>
    assertSpotDirection('ENTRY_BUY_SOL', MAINNET_USDC_MINT, WSOL_MINT),
  );
  assert.doesNotThrow(() =>
    assertSpotDirection('EXIT_SELL_SOL', WSOL_MINT, MAINNET_USDC_MINT),
  );

  assert.throws(
    () => assertSpotDirection('ENTRY_BUY_SOL', WSOL_MINT, MAINNET_USDC_MINT),
    /INVALID_SPOT_DIRECTION/,
  );
  assert.throws(
    () => assertSpotDirection('EXIT_SELL_SOL', MAINNET_USDC_MINT, WSOL_MINT),
    /INVALID_SPOT_DIRECTION/,
  );
});

test('P2.2 — Spot fill extraction separates fees, rent, and wallet SOL; perp short sizes from actual fill with lot residual', () => {
  const owner = 'OwnerPubkey111111111111111111111111111111111';
  const rentAta = 'UsdcAta111111111111111111111111111111111111';
  // Existing wallet had 10.0 SOL (10_000_000_000). Swap produced 161_103_243 lamports,
  // paid 14_422 fee, and locked 2_039_280 rent in a newly opened ATA.
  const preWallet = 10_000_000_000n;
  const swapSolOut = 161_103_243n;
  const feeLamports = 14_422n;
  const newAtaRent = 2_039_280n;
  const postWallet = preWallet + swapSolOut - feeLamports - newAtaRent;

  const fill = extractSpotFillFromReceipt({
    owner,
    inputMint: MAINNET_USDC_MINT,
    outputMint: WSOL_MINT,
    receipt: {
      slot: 100n,
      feeLamports,
      err: null,
      accountKeys: [owner, rentAta],
      preBalances: [preWallet, 0n],
      postBalances: [postWallet, newAtaRent],
      preTokenBalances: [
        {
          accountIndex: 2,
          mint: MAINNET_USDC_MINT,
          owner,
          uiTokenAmount: { amount: '20000000', decimals: 6 },
        },
      ],
      postTokenBalances: [
        {
          accountIndex: 2,
          mint: MAINNET_USDC_MINT,
          owner,
          uiTokenAmount: { amount: '10000000', decimals: 6 },
        },
        {
          accountIndex: 1,
          mint: WSOL_MINT,
          owner,
          uiTokenAmount: { amount: '0', decimals: 9 },
        },
      ],
      innerInstructions: [],
    },
  });

  assert.equal(fill.actualUsdcDeltaAtomic, -10_000_000n);
  assert.equal(fill.netRentLockedLamports, newAtaRent);
  assert.equal(fill.actualSolSwapDeltaLamports, swapSolOut);

  // Perp short must size from actual SOL swap output rounded down to 0.01 SOL (10_000_000 atoms)
  const sized = sizePerpShortFromSpotLamports(fill.actualSolSwapDeltaLamports);
  assert.equal(sized.shortBaseLots, 16n);
  assert.equal(sized.baseUnitsDecimal, '0.16');
  assert.equal(sized.hedgedBaseAtoms, 160_000_000n);
  assert.equal(sized.unhedgedSpotResidualAtoms, 1_103_243n);

  // Residual is within 1-lot tolerance -> WITHIN_POLICY, above smaller tolerance -> DRIFT_ABOVE_THRESHOLD
  assert.equal(
    evaluateHedgePolicy(
      {
        spotBaseAtomic: fill.actualSolSwapDeltaLamports,
        signedPerpBaseAtomic: -sized.hedgedBaseAtoms,
        unresolvedOrderCount: 0,
        venueCollateralQuoteAtomic: 50_000_000n,
        maintenanceMarginQuoteAtomic: 10_000_000n,
        ownerAcceptedResidualDisposition: false,
      },
      10_000_000n,
      true,
    ),
    'WITHIN_POLICY',
  );
  assert.equal(
    evaluateHedgePolicy(
      {
        spotBaseAtomic: fill.actualSolSwapDeltaLamports,
        signedPerpBaseAtomic: -sized.hedgedBaseAtoms,
        unresolvedOrderCount: 0,
        venueCollateralQuoteAtomic: 50_000_000n,
        maintenanceMarginQuoteAtomic: 10_000_000n,
        ownerAcceptedResidualDisposition: false,
      },
      500_000n,
      true,
    ),
    'OUTSIDE_POLICY',
  );
});

test('P2.3 — Second-leg failure after spot fill retains exposure, keeps reservation held, and blocks blind new entry', () => {
  const service = makeReadyService(15_000_000n);
  const enter = service.submitAction({
    clientKey: 'entry_k1',
    ownerId: 'owner_1',
    routeId: 'surfpool_route',
    canonicalPayloadHash: 'hash_entry_k1',
    operationType: 'ENTER_PAIR',
    routeCapabilityStatus: 'SIMULATED',
    decisionInput: makeDecisionInput({ requestedNotionalQuoteAtomic: 10_000_000n }),
  });
  assert.equal(enter.businessStatus, 'ALLOW');
  assert.ok(enter.operation);
  const op = enter.operation;

  service.markLegSigned(op.operationId, 'spot', 'sig_spot_confirmed_1');
  service.markLegSubmitted(op.operationId, 'spot', 'CONFIRMED');
  // Second leg fails / becomes unknown
  const unknownOp = service.markOutcomeUnknown(op.operationId, 'PERP_SECOND_LEG_FAILED');

  assert.equal(unknownOp.lifecycle, 'RECONCILING');
  assert.equal(unknownOp.txLifecycle, 'UNKNOWN');
  assert.equal(unknownOp.spotTxSignature, 'sig_spot_confirmed_1');
  assert.equal(unknownOp.perpTxSignature, undefined);
  assert.equal(projectUiLabel(unknownOp), 'OUTCOME_UNKNOWN_RECONCILING');
  assert.equal(service.getReservedQuote('trader_local_1'), 10_000_000n);

  // Paired operation with only one confirmed leg cannot be forced to SUCCEEDED
  assert.throws(
    () => service.reconcileTerminal(op.operationId, 'SUCCEEDED', 'CONFIRMED'),
    (err: unknown) => err instanceof DomainConflictError && err.code === 'PAIR_LEG_NOT_CONFIRMED',
  );

  // Even with a fresh client key, another entry is blocked while UNKNOWN leg exists
  const secondEntry = service.submitAction({
    clientKey: 'entry_k2_fresh',
    ownerId: 'owner_1',
    routeId: 'surfpool_route',
    canonicalPayloadHash: 'hash_entry_k2',
    operationType: 'ENTER_PAIR',
    routeCapabilityStatus: 'SIMULATED',
    decisionInput: makeDecisionInput({ requestedNotionalQuoteAtomic: 5_000_000n }),
  });
  assert.equal(secondEntry.httpStatus, 409);
  assert.equal(secondEntry.uiLabel, 'BLOCKED');
  assert.ok(secondEntry.reasonCodes.includes('UNRESOLVED_UNKNOWN_EXPOSURE'));
});

test('P2.4 — Transaction confirmation alone cannot mark paired operation SUCCEEDED before postconditions are verified', () => {
  const service = makeReadyService();
  const res = service.submitAction({
    clientKey: 'entry_confirm_check',
    ownerId: 'owner_1',
    routeId: 'surfpool_route',
    canonicalPayloadHash: 'hash_confirm_check',
    operationType: 'ENTER_PAIR',
    routeCapabilityStatus: 'SIMULATED',
    decisionInput: makeDecisionInput(),
  });
  const op = res.operation!;

  service.markLegSigned(op.operationId, 'spot', 'spot_sig_1');
  service.markLegSubmitted(op.operationId, 'spot', 'CONFIRMED');
  service.markLegSigned(op.operationId, 'perp', 'perp_sig_1');
  service.markLegSubmitted(op.operationId, 'perp', 'CONFIRMED');

  // Both chains confirmed, yet lifecycle stays RUNNING and UI shows CONFIRMED_RECONCILING — never SUCCEEDED
  assert.equal(op.txLifecycle, 'CONFIRMED');
  assert.equal(op.lifecycle, 'RUNNING');
  assert.equal(projectUiLabel(op), 'CONFIRMED_RECONCILING');

  assert.throws(
    () =>
      service.reconcileTerminal(op.operationId, 'SUCCEEDED', 'CONFIRMED', {
        postconditionsVerified: false,
      }),
    (err: unknown) =>
      err instanceof DomainConflictError && err.code === 'POSTCONDITIONS_NOT_RECONCILED',
  );
  assert.equal(op.lifecycle, 'RUNNING');

  const final = service.reconcileTerminal(op.operationId, 'SUCCEEDED', 'CONFIRMED', {
    postconditionsVerified: true,
  });
  assert.equal(final.lifecycle, 'SUCCEEDED');
  assert.equal(projectUiLabel(final), 'SUCCEEDED');
});

test('P2.5 — Service fails closed without authoritative state/ownership and enforces delegated authority limits', () => {
  const emptySvc = new StrategyApplicationService(new OperationCoordinator(), {
    executionContext: 'ISOLATED_SIMULATION',
  });
  const missingStateRes = emptySvc.submitAction({
    clientKey: 'no_auth_state',
    ownerId: 'owner_1',
    canonicalPayloadHash: 'hash_no_state',
    operationType: 'ENTER_PAIR',
    routeCapabilityStatus: 'SIMULATED',
    decisionInput: makeDecisionInput(),
  });
  assert.equal(missingStateRes.httpStatus, 422);
  assert.equal(missingStateRes.businessStatus, 'AUTHORITATIVE_STATE_MISSING');
  assert.equal(missingStateRes.uiLabel, 'BLOCKED');

  const svc = makeReadyService();
  const mismatchRes = svc.submitAction({
    clientKey: 'wrong_owner',
    ownerId: 'attacker_2',
    routeId: 'surfpool_route',
    canonicalPayloadHash: 'hash_wrong_owner',
    operationType: 'ENTER_PAIR',
    routeCapabilityStatus: 'SIMULATED',
    decisionInput: makeDecisionInput(),
  });
  assert.equal(mismatchRes.httpStatus, 403);
  assert.equal(mismatchRes.uiLabel, 'BLOCKED');
  assert.ok(mismatchRes.reasonCodes.includes('OWNER_MISMATCH'));

  // Delegated automation blocked when paused
  const pausedDelegatedExit = svc.submitAction({
    clientKey: 'delegated_paused_exit',
    ownerId: 'owner_1',
    routeId: 'surfpool_route',
    canonicalPayloadHash: 'hash_del_paused',
    operationType: 'EXIT_PAIR',
    routeCapabilityStatus: 'SIMULATED',
    decisionInput: makeDecisionInput({
      operationType: 'EXIT_PAIR',
      controlMode: 'DELEGATED',
      automationState: 'PAUSED_OWNER',
    }),
  });
  assert.equal(pausedDelegatedExit.businessStatus, 'BLOCKED');
  assert.ok(pausedDelegatedExit.reasonCodes.includes('DELEGATED_BLOCKED_WHILE_PAUSED'));

  // Delegated signer cannot withdraw even when automation is ENABLED
  const delegatedWithdraw = svc.submitAction({
    clientKey: 'delegated_withdraw',
    ownerId: 'owner_1',
    routeId: 'surfpool_route',
    canonicalPayloadHash: 'hash_del_wd',
    operationType: 'WITHDRAW',
    routeCapabilityStatus: 'SIMULATED',
    decisionInput: makeDecisionInput({
      operationType: 'WITHDRAW',
      controlMode: 'DELEGATED',
      automationState: 'ENABLED',
    }),
  });
  assert.equal(delegatedWithdraw.businessStatus, 'BLOCKED');
  assert.ok(delegatedWithdraw.reasonCodes.includes('DELEGATED_CANNOT_WITHDRAW'));

  // Manual owner CAN exit even during PAUSED_OWNER and negative funding
  const manualOwnerExit = svc.submitAction({
    clientKey: 'manual_recovery_exit',
    ownerId: 'owner_1',
    routeId: 'surfpool_route',
    canonicalPayloadHash: 'hash_manual_exit',
    operationType: 'EXIT_PAIR',
    routeCapabilityStatus: 'SIMULATED',
    decisionInput: makeDecisionInput({
      operationType: 'EXIT_PAIR',
      controlMode: 'MANUAL',
      automationState: 'PAUSED_OWNER',
      expectedFundingBps: -25n,
    }),
  });
  assert.equal(manualOwnerExit.businessStatus, 'ALLOW');
});

test('P2.6 — Local RPC safety guard blocks public/mainnet URLs', () => {
  assert.doesNotThrow(() => assertLocalRpcUrl('http://127.0.0.1:8899'));
  assert.doesNotThrow(() => assertLocalRpcUrl('http://localhost:8899'));
  assert.throws(() => assertLocalRpcUrl('https://api.mainnet-beta.solana.com'), /SAFETY_BLOCK/);
});

test('P2.7 — Browser-wallet signing rejection does not fabricate submission/signature, and CLOSED keeps withdrawal status separate', async () => {
  const service = makeReadyService();
  const initialProj = service.submitAction({
    clientKey: 'wallet_reject_flow',
    ownerId: 'owner_1',
    routeId: 'surfpool_route',
    canonicalPayloadHash: 'hash_wallet_reject',
    operationType: 'ENTER_PAIR',
    routeCapabilityStatus: 'SIMULATED',
    decisionInput: makeDecisionInput(),
  });
  assert.equal(initialProj.businessStatus, 'ALLOW');
  const op = initialProj.operation!;

  const rejectingWallet: BrowserWalletAdapter = {
    walletPublicKey: 'owner_1',
    async signPreparedTransaction() {
      throw new WalletSigningRejectedError('User declined tx in Phantom prompt');
    },
  };

  const rejectedRes = await handoffLegForWalletSignature({
    service,
    operation: op,
    leg: 'spot',
    wallet: rejectingWallet,
    prepareSignedTx: async () => {
      throw new Error('Should not prepare when wallet rejects');
    },
  });
  assert.equal(rejectedRes.signed, false);
  if (!rejectedRes.signed) {
    assert.equal(rejectedRes.rejected, true);
  }
  assert.equal(op.spotTxSignature, undefined);

  const viewAfterReject = renderTruthfulBrowserStatus({
    ...initialProj,
    uiLabel: projectUiLabel(op),
  });
  assert.equal(viewAfterReject.uiLabel, 'AWAITING_SIGNATURE');
  assert.equal(viewAfterReject.submitted, false);
  assert.equal(viewAfterReject.spotTxSignature, undefined);

  // Signing without broadcast transitions UI to SIGNED_NOT_SUBMITTED (still not submitted/SUCCEEDED)
  const approvingWallet: BrowserWalletAdapter = {
    walletPublicKey: 'owner_1',
    async signPreparedTransaction(_leg, prepare) {
      return prepare();
    },
  };
  const signedRes = await handoffLegForWalletSignature({
    service,
    operation: op,
    leg: 'spot',
    wallet: approvingWallet,
    prepareSignedTx: async () => ({
      signature: '5signedNotBroadcasted111',
      signedTx: {} as never,
      wireBase64: 'AAAA',
    }),
  });
  assert.equal(signedRes.signed, true);
  const viewAfterSign = renderTruthfulBrowserStatus({
    ...initialProj,
    uiLabel: projectUiLabel(op),
  });
  assert.equal(viewAfterSign.uiLabel, 'SIGNED_NOT_SUBMITTED');
  assert.equal(viewAfterSign.submitted, false);
  assert.equal(viewAfterSign.spotTxSignature, '5signedNotBroadcasted111');

  // Verify strategy CLOSED does NOT claim withdrawal PAID while waiting on 150-slot queue
  const coord = new OperationCoordinator();
  let strat: StrategyState = {
    strategyId: 'strat_wd_sep',
    lifecycle: 'EXITING',
    position: {
      spotBaseAtomic: 0n,
      signedPerpBaseAtomic: 0n,
      unresolvedOrderCount: 0,
      venueCollateralQuoteAtomic: 1_000_000n,
      maintenanceMarginQuoteAtomic: 0n,
      ownerAcceptedResidualDisposition: false,
    },
    hedgePolicyState: 'WITHIN_POLICY',
    marginPolicyState: 'WITHIN_POLICY',
  };
  strat = transitionStrategyLifecycle(strat, 'CLOSED');
  const wd = coord.requestWithdrawal({
    withdrawalId: 'wd_sep_1',
    operationId: op.operationId,
    accountId: 'trader_local_1',
    destination: 'fakeUsdcDest',
    mode: 'EXACT_NET',
    requestedQuoteAtomic: 1_000_000n,
    availableFreeQuoteAtomic: 1_000_000n,
  });
  coord.advanceWithdrawal(wd.withdrawalId, 'WAITING_VENUE');
  assert.equal(strat.lifecycle, 'CLOSED');
  const wdView = projectWithdrawalStatus(wd);
  assert.equal(wdView.stage, 'WAITING_VENUE');
  assert.equal(wdView.isPaid, false);
});
