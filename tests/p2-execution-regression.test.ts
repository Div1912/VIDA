import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  generateKeyPairSigner,
  getSignatureFromTransaction,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransaction,
} from '@solana/kit';
import {
  DomainConflictError,
  OperationCoordinator,
} from '../src/domain/coordinator.js';
import { VidaSqliteStore } from '../src/persistence/sqlite-store.js';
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
    environment: 'ISOLATED_SIMULATION',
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
    receiptVerified: true,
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

test('P2.8 — Missing postconditionsVerified, missing receipts, and omitted leg records cannot mark paired operation SUCCEEDED', () => {
  const service = makeReadyService();
  const res = service.submitAction({
    clientKey: 'p2_8_k1',
    ownerId: 'owner_1',
    routeId: 'surfpool_route',
    canonicalPayloadHash: 'hash_p2_8',
    operationType: 'ENTER_PAIR',
    decisionInput: makeDecisionInput(),
  });
  const op = res.operation!;

  // Omitting leg records on paired ENTER_PAIR must fail even if a single combined txSignature is set
  service.markSigned(op.operationId, 'combined_sig_only');
  assert.throws(
    () =>
      service.reconcileTerminal(op.operationId, 'SUCCEEDED', 'CONFIRMED', {
        postconditionsVerified: true,
        receiptVerified: true,
      }),
    (err: unknown) => err instanceof DomainConflictError && err.code === 'PAIR_LEG_NOT_CONFIRMED',
  );

  // Confirm legs & mark signed, but omit postconditionsVerified -> MUST fail
  service.markLegSigned(op.operationId, 'spot', 'sig_spot_28');
  service.markLegSubmitted(op.operationId, 'spot', 'CONFIRMED');
  service.markLegSigned(op.operationId, 'perp', 'sig_perp_28');
  service.markLegSubmitted(op.operationId, 'perp', 'CONFIRMED');

  assert.throws(
    () => service.reconcileTerminal(op.operationId, 'SUCCEEDED', 'CONFIRMED'),
    (err: unknown) => err instanceof DomainConflictError && err.code === 'POSTCONDITIONS_NOT_RECONCILED',
  );

  // postconditionsVerified=true without receipt verification -> MUST fail
  assert.throws(
    () =>
      service.reconcileTerminal(op.operationId, 'SUCCEEDED', 'CONFIRMED', {
        postconditionsVerified: true,
      }),
    (err: unknown) => err instanceof DomainConflictError && err.code === 'RECEIPT_VERIFICATION_REQUIRED',
  );
});

test('P2.9 — FAILED or CANCELED retains unresolved capital when an earlier leg settled or is still in-flight', () => {
  const service = makeReadyService(50_000_000n);
  const res = service.submitAction({
    clientKey: 'p2_9_partial',
    ownerId: 'owner_1',
    routeId: 'surfpool_route',
    canonicalPayloadHash: 'hash_p2_9',
    operationType: 'ENTER_PAIR',
    decisionInput: makeDecisionInput({ requestedNotionalQuoteAtomic: 20_000_000n }),
  });
  const op = res.operation!;

  // Spot leg confirmed, perp leg never submitted
  service.markLegSigned(op.operationId, 'spot', 'sig_spot_settled');
  service.markLegSubmitted(op.operationId, 'spot', 'CONFIRMED');

  // Cannot cancel an operation with settled spot leg
  assert.throws(
    () => service.reconcileTerminal(op.operationId, 'CANCELED', 'FAILED'),
    (err: unknown) =>
      err instanceof DomainConflictError && err.code === 'CANNOT_CANCEL_WITH_SETTLED_OR_INFLIGHT_TX',
  );

  // Marking FAILED preserves unresolved reservation and blocks blind replacement entry
  const failedPartial = service.reconcileTerminal(op.operationId, 'FAILED', 'FAILED');
  assert.equal(failedPartial.lifecycle, 'FAILED');
  assert.equal(failedPartial.hasUnresolvedEffects, true);
  assert.equal(service.getReservedQuote('trader_local_1'), 20_000_000n);

  const blockedNew = service.submitAction({
    clientKey: 'p2_9_new',
    ownerId: 'owner_1',
    routeId: 'surfpool_route',
    canonicalPayloadHash: 'hash_p2_9_new',
    operationType: 'ENTER_PAIR',
    decisionInput: makeDecisionInput({ requestedNotionalQuoteAtomic: 10_000_000n }),
  });
  assert.equal(blockedNew.httpStatus, 409);
  assert.ok(blockedNew.reasonCodes.includes('UNRESOLVED_UNKNOWN_EXPOSURE'));
});

test('P2.10 — Authoritative capability/policy allow zero caller fallback, and revalidation blocks stale revision or expired quote before signing', () => {
  const svc = new StrategyApplicationService(new OperationCoordinator(), {
    executionContext: 'ISOLATED_SIMULATION',
  });
  svc.setAuthoritativeAccountState('trader_local_1', {
    ownerId: 'owner_1',
    accountRevision: 1,
    availableFreeQuoteAtomic: 50_000_000n,
    authorityState: 'VALID',
    policy: POLICY,
    environment: 'ISOLATED_SIMULATION',
  });

  // Even if caller claims routeCapabilityStatus='EXECUTED_TEST', unregistered route fails closed!
  const unreg = svc.submitAction({
    clientKey: 'no_fallback_cap',
    ownerId: 'owner_1',
    routeId: 'unregistered_route',
    canonicalPayloadHash: 'hash_nf_1',
    operationType: 'ENTER_PAIR',
    routeCapabilityStatus: 'EXECUTED_TEST',
    decisionInput: makeDecisionInput(),
  });
  assert.equal(unreg.httpStatus, 422);
  assert.equal(unreg.businessStatus, 'CAPABILITY_UNPROVEN');

  svc.setTrustedRouteCapability('surfpool_route', 'SIMULATED');
  const allowed = svc.submitAction({
    clientKey: 'reval_k1',
    ownerId: 'owner_1',
    routeId: 'surfpool_route',
    canonicalPayloadHash: 'hash_reval_1',
    operationType: 'ENTER_PAIR',
    decisionInput: makeDecisionInput({ nowMs: 1_000_000, quoteExpiresAtMs: 1_010_000 }),
  });
  const op = allowed.operation!;

  // Expired quote before signing/broadcasting must fail
  assert.throws(
    () =>
      svc.revalidateBeforeExecution(op.operationId, {
        authenticatedActorId: 'owner_1',
        nowMs: 1_015_000,
      }),
    (err: unknown) => err instanceof DomainConflictError && err.code === 'QUOTE_EXPIRED',
  );

  // Account revision bump invalidates stale pending operation
  svc.setAuthoritativeAccountState('trader_local_1', {
    ownerId: 'owner_1',
    accountRevision: 2,
    availableFreeQuoteAtomic: 50_000_000n,
    authorityState: 'VALID',
    policy: POLICY,
    environment: 'ISOLATED_SIMULATION',
  });
  assert.throws(
    () =>
      svc.revalidateBeforeExecution(op.operationId, {
        authenticatedActorId: 'owner_1',
        nowMs: 1_005_000,
      }),
    (err: unknown) => err instanceof DomainConflictError && err.code === 'STALE_ACCOUNT_REVISION',
  );
});

test('P2.11 — Pre-broadcast Ed25519 signature + prepared message verification rejects tampered messages, wrong signers, and signature mismatch', async () => {
  const ownerKp = await generateKeyPairSigner();
  const wrongKp = await generateKeyPairSigner();

  const service = new StrategyApplicationService(new OperationCoordinator(), {
    executionContext: 'ISOLATED_SIMULATION',
  });
  service.setAuthoritativeAccountState(ownerKp.address, {
    ownerId: ownerKp.address,
    accountRevision: 1,
    availableFreeQuoteAtomic: 50_000_000n,
    authorityState: 'VALID',
    policy: POLICY,
    environment: 'ISOLATED_SIMULATION',
  });
  service.setTrustedRouteCapability('surfpool_route', 'SIMULATED');

  const res = service.submitAction({
    clientKey: 'verify_sig_k1',
    ownerId: ownerKp.address,
    authenticatedActorId: ownerKp.address,
    routeId: 'surfpool_route',
    canonicalPayloadHash: 'hash_verify_sig',
    operationType: 'ENTER_PAIR',
    decisionInput: makeDecisionInput({
      accountId: ownerKp.address,
      nowMs: 1_000_000,
      quoteExpiresAtMs: 1_060_000,
    }),
  });
  const op = res.operation!;

  const preparedMsg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(ownerKp.address), m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        {
          blockhash: '11111111111111111111111111111111' as never,
          lastValidBlockHeight: 100n,
        },
        m,
      ),
    (m) => appendTransactionMessageInstructions([], m),
  );
  const compiledUnsigned = compileTransaction(preparedMsg);
  const preparedMsgB64 = Buffer.from(compiledUnsigned.messageBytes).toString('base64');
  service.recordPreparedLegMessage(op.operationId, 'spot', preparedMsgB64);

  // Altered message bytes signed by owner must reject
  const alteredMsg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(ownerKp.address), m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        {
          blockhash: '11111111111111111111111111111112' as never,
          lastValidBlockHeight: 100n,
        },
        m,
      ),
    (m) => appendTransactionMessageInstructions([], m),
  );
  const signedAltered = await signTransaction([ownerKp.keyPair], compileTransaction(alteredMsg));
  await assert.rejects(
    () =>
      service.verifyAndRecordSignedLeg(op.operationId, 'spot', {
        authenticatedActorId: ownerKp.address,
        nowMs: 1_005_000,
        signedWireBytes: new Uint8Array(getTransactionEncoder().encode(signedAltered)),
      }),
    /SIGNED_MESSAGE_MISMATCH/,
  );

  // Wrong keypair signing for owner must reject
  const wrongMsg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(wrongKp.address), m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        {
          blockhash: '11111111111111111111111111111111' as never,
          lastValidBlockHeight: 100n,
        },
        m,
      ),
    (m) => appendTransactionMessageInstructions([], m),
  );
  const signedWrong = await signTransaction([wrongKp.keyPair], compileTransaction(wrongMsg));
  await assert.rejects(
    () =>
      service.verifyAndRecordSignedLeg(op.operationId, 'spot', {
        authenticatedActorId: ownerKp.address,
        nowMs: 1_005_000,
        signedWireBytes: new Uint8Array(getTransactionEncoder().encode(signedWrong)),
      }),
    /SIGNED_MESSAGE_MISMATCH|MISSING_OWNER_SIGNATURE/,
  );

  // Valid owner signature with mismatched submittedSignature must reject
  const validSigned = await signTransaction([ownerKp.keyPair], compiledUnsigned);
  const validWire = new Uint8Array(getTransactionEncoder().encode(validSigned));
  const canonicalSig = getSignatureFromTransaction(validSigned);
  await assert.rejects(
    () =>
      service.verifyAndRecordSignedLeg(op.operationId, 'spot', {
        authenticatedActorId: ownerKp.address,
        nowMs: 1_005_000,
        signedWireBytes: validWire,
        submittedSignature: 'FakeClaimedSignature11111',
      }),
    /SIGNATURE_MISMATCH/,
  );

  // Matching signature succeeds and persists canonical signature
  const verified = await service.verifyAndRecordSignedLeg(op.operationId, 'spot', {
    authenticatedActorId: ownerKp.address,
    nowMs: 1_005_000,
    signedWireBytes: validWire,
    submittedSignature: canonicalSig,
  });
  assert.equal(verified.signature, canonicalSig);
  assert.equal(op.spotTxSignature, canonicalSig);
});

test('P2.12 — Durable SQLite persistence recovers interrupted spot-confirmed/perp-failed operation after process restart without regenerating op ID', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vida-sqlite-'));
  const dbPath = join(dir, 'vida.sqlite');

  try {
    // Process 1: authorize op_1, confirm spot leg with receipt, fail/unknown perp leg
    const store1 = new VidaSqliteStore(dbPath);
    const coord1 = new OperationCoordinator({ store: store1 });
    const svc1 = new StrategyApplicationService(coord1, {
      executionContext: 'ISOLATED_SIMULATION',
      store: store1,
    });
    svc1.setAuthoritativeAccountState('trader_local_1', {
      ownerId: 'owner_1',
      accountRevision: 1,
      availableFreeQuoteAtomic: 50_000_000n,
      authorityState: 'VALID',
      policy: POLICY,
      environment: 'ISOLATED_SIMULATION',
    });
    svc1.setTrustedRouteCapability('surfpool_route', 'SIMULATED');

    const enter = svc1.submitAction({
      clientKey: 'persist_k1',
      ownerId: 'owner_1',
      routeId: 'surfpool_route',
      canonicalPayloadHash: 'hash_persist_1',
      operationType: 'ENTER_PAIR',
      decisionInput: makeDecisionInput({ requestedNotionalQuoteAtomic: 15_000_000n }),
    });
    const op1Id = enter.operation!.operationId;
    assert.equal(op1Id, 'op_1');

    svc1.markLegSigned(op1Id, 'spot', 'spot_sig_persisted');
    svc1.markLegSubmitted(op1Id, 'spot', 'CONFIRMED');
    svc1.recordLegReceipt({
      operationId: op1Id,
      leg: 'spot',
      signature: 'spot_sig_persisted',
      slot: 123n,
      feeLamports: 5000n,
      actualUsdcDeltaAtomic: -15_000_000n,
      actualSolDeltaLamports: 180_000_000n,
      verifiedAtMs: 1_000_500,
    });
    svc1.markOutcomeUnknown(op1Id, 'PERP_LEG_REJECTED_BY_WALLET');
    store1.close();

    // Process 2 (fresh restart from disk): must restore exact op_1, reservation, spot receipt, and block duplicate entry
    const store2 = new VidaSqliteStore(dbPath);
    const coord2 = new OperationCoordinator({ store: store2 });
    const svc2 = new StrategyApplicationService(coord2, {
      executionContext: 'ISOLATED_SIMULATION',
      store: store2,
    });

    const restoredOp = coord2.getOperation(op1Id);
    assert.ok(restoredOp);
    assert.equal(restoredOp.operationId, 'op_1');
    assert.equal(restoredOp.lifecycle, 'RECONCILING');
    assert.equal(restoredOp.txLifecycle, 'UNKNOWN');
    assert.equal(restoredOp.reconciledSpotAtoms, 180_000_000n);
    assert.equal(svc2.getReservedQuote('trader_local_1'), 15_000_000n);

    // Blind new ENTER_PAIR with new key is blocked
    const blindEntry = svc2.submitAction({
      clientKey: 'persist_k2',
      ownerId: 'owner_1',
      routeId: 'surfpool_route',
      canonicalPayloadHash: 'hash_persist_2',
      operationType: 'ENTER_PAIR',
      decisionInput: makeDecisionInput({ requestedNotionalQuoteAtomic: 5_000_000n }),
    });
    assert.equal(blindEntry.httpStatus, 409);
    assert.ok(blindEntry.reasonCodes.includes('UNRESOLVED_UNKNOWN_EXPOSURE'));

    // Next operation after recovery MUST be op_2 (never regenerate op_1)
    svc2.resolveUnresolvedOperation(op1Id, {
      outcome: 'FAILED',
      summaryCode: 'UNWOUND_ATTRIBUTED_SPOT_SOL',
      recoveryReceipt: {
        operationId: op1Id,
        leg: 'recovery_spot',
        signature: 'recovery_sig_unwind_1',
        slot: 130n,
        feeLamports: 5000n,
        actualUsdcDeltaAtomic: 14_950_000n,
        actualSolDeltaLamports: -180_000_000n,
        verifiedAtMs: 1_002_000,
      },
    });
    assert.equal(svc2.getReservedQuote('trader_local_1'), 0n);

    const postRecovery = svc2.submitAction({
      clientKey: 'persist_k3',
      ownerId: 'owner_1',
      routeId: 'surfpool_route',
      canonicalPayloadHash: 'hash_persist_3',
      operationType: 'ENTER_PAIR',
      decisionInput: makeDecisionInput({ requestedNotionalQuoteAtomic: 5_000_000n }),
    });
    assert.equal(postRecovery.businessStatus, 'ALLOW');
    assert.equal(postRecovery.operation?.operationId, 'op_2');
    store2.close();
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    } catch {
      // ignore transient Windows file lock on temp dir cleanup
    }
  }
});
