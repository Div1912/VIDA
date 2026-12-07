import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertHyperliquidWriteBlocked,
  fetchHyperliquidSolSnapshot,
  formatHyperliquidPerpPrice,
  HyperliquidExecutionBlockedError,
  parseHyperliquidAccountModePayload,
  parseHyperliquidMetaPayload,
  planCrossChainSolanaSpotHyperliquidShort,
  sizeHyperliquidSolShort,
} from '../src/adapters/hyperliquid.js';

test('P6.1 — Parse Hyperliquid metaAndAssetCtxs + spotMeta with exact 1h funding units & negative funding warning', () => {
  const snap = parseHyperliquidMetaPayload(
    [
      { universe: [{ name: 'SOL', szDecimals: 2, maxLeverage: 10, marginTableId: 10 }] },
      [
        {
          funding: '-0.0015020871',
          openInterest: '6809.08',
          prevDayPx: '59.908',
          dayNtlVlm: '266865.61',
          premium: '-0.01',
          oraclePx: '60.845',
          markPx: '59.7399',
          midPx: '59.7335',
        },
      ],
    ],
    [{ tokens: [{ name: 'USDC', szDecimals: 8, isCanonical: true }] }, []],
    'testnet',
    1_700_000_000_000,
  );

  assert.equal(snap.coin, 'SOL');
  assert.equal(snap.szDecimals, 2);
  assert.equal(snap.maxLeverage, 10);
  assert.equal(snap.fundingCadence, '1h_continuous_settlement');
  assert.equal(snap.negativeFundingWarning, true);
  assert.ok(snap.hourlyFundingBps < 0);
  assert.equal(snap.executionCapability, 'BLOCKED_EVM_EIP712_SIGNER_AND_TESTNET_FUNDS_UNAVAILABLE');
  assert.equal(snap.managedCapability, 'UNQUALIFIED_NO_EVM_AGENT_OR_PDA_CONTROL');
  assert.equal(snap.bridgeCapability, 'UNVERIFIED_CROSS_CHAIN_BRIDGE_UNAVAILABLE');
});

test('P6.2 — Hyperliquid account abstraction preserves split spot vs perp margin semantics in default mode', () => {
  const acct = parseHyperliquidAccountModePayload({
    environment: 'testnet',
    userAddress: '0x0000000000000000000000000000000000000000',
    clearinghouseState: {
      marginSummary: { accountValue: '64.91', totalMarginUsed: '0.0' },
      crossMaintenanceMarginUsed: '0.0',
      withdrawable: '64.91',
    },
    spotClearinghouseState: {
      balances: [{ coin: 'USDC', token: 0, total: '125.50', hold: '5.00' }],
    },
    userAbstraction: 'default',
    extraAgents: [],
    openOrders: [],
  });
  assert.equal(acct.accountAbstractionMode, 'default');
  assert.equal(acct.perpAccountValueUsd, '64.91');
  assert.equal(acct.spotUsdcTotal, '125.50');
  assert.ok(acct.semanticNote.includes('Split mode'));
});

test('P6.3 — Hyperliquid sizing enforces szDecimals rounding & $10.00 minimum notional limit', () => {
  const tooSmall = sizeHyperliquidSolShort({
    requestedNotionalUsdcAtomic: 5_000_000n, // $5 < $10 min
    markPxUsd: 60,
    szDecimals: 2,
    maxSlippageBps: 150,
  });
  assert.equal(tooSmall.valid, false);
  assert.equal(tooSmall.reasonCode, 'BELOW_HYPERLIQUID_MIN_NOTIONAL_10_USDC');

  const valid = sizeHyperliquidSolShort({
    requestedNotionalUsdcAtomic: 25_000_000n, // $25
    markPxUsd: 60,
    szDecimals: 2,
    maxSlippageBps: 150,
    spotSolLamports: 418_500_000n, // 0.4185 SOL -> 0.41 SOL hedged + 0.0085 SOL residual
  });
  assert.equal(valid.valid, true);
  assert.equal(valid.roundedSizeDecimal, '0.41');
  assert.equal(valid.roundedSizeAtoms, 41n);
  assert.equal(valid.hedgedSolLamports, 410_000_000n);
  assert.equal(valid.residualUnhedgedSolLamports, 8_500_000n);
  // Hyperliquid 5-sig-fig + (6 - szDecimals = 4) decimal precision rule
  assert.equal(formatHyperliquidPerpPrice(145.784925, 2), '145.78');
  assert.equal(formatHyperliquidPerpPrice(59.10, 2), '59.1');
});

test('P6.4 — Cross-chain workflow prohibits false atomicity & blocks unverified Hyperliquid execution/Managed/bridge writes', () => {
  const plan = planCrossChainSolanaSpotHyperliquidShort({
    requestedNotionalUsdcAtomic: 25_000_000n,
    markPxUsd: 60.84,
    szDecimals: 2,
    maxSlippageBps: 150,
  });
  assert.equal(plan.atomic, false);
  assert.equal(plan.intermediateExposureScenario.rollbackPossible, false);
  assert.equal(
    plan.intermediateExposureScenario.permittedRecoveryAction,
    'COMPENSATING_NEW_TRADE_UNWIND_SOLANA_SPOT',
  );
  assert.equal(plan.leg2HyperliquidPerp.capabilityStatus, 'BLOCKED');
  assert.equal(plan.bridgeDependency.status, 'UNVERIFIED_UNAVAILABLE');

  assert.throws(
    () => assertHyperliquidWriteBlocked('SUBMIT_ORDER'),
    (e: unknown) => e instanceof HyperliquidExecutionBlockedError && e.code === 'EVM_EIP712_SIGNER_REQUIRED',
  );
  assert.throws(
    () => assertHyperliquidWriteBlocked('APPROVE_AGENT_MANAGED'),
    (e: unknown) =>
      e instanceof HyperliquidExecutionBlockedError && e.code === 'HYPERLIQUID_MANAGED_UNQUALIFIED',
  );
  assert.throws(
    () => assertHyperliquidWriteBlocked('BRIDGE_TRANSFER'),
    (e: unknown) => e instanceof HyperliquidExecutionBlockedError && e.code === 'CROSS_CHAIN_BRIDGE_UNPROVEN',
  );
});

test('P6.5 — Live read-only reachability against official Hyperliquid Testnet /info API', async () => {
  const liveSnap = await fetchHyperliquidSolSnapshot('testnet');
  assert.equal(liveSnap.coin, 'SOL');
  assert.equal(liveSnap.szDecimals, 2);
  assert.ok(Number.isFinite(liveSnap.markPxUsd) && liveSnap.markPxUsd > 0);
  assert.equal(liveSnap.executionCapability, 'BLOCKED_EVM_EIP712_SIGNER_AND_TESTNET_FUNDS_UNAVAILABLE');
});
