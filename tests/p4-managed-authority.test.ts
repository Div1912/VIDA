import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { address, AccountRole } from '@solana/kit';
import { MAINNET_USDC_MINT, WSOL_MINT, type JupiterSwapQuote } from '../src/adapters/jupiter-spot.js';
import {
  PHOENIX_CANONICAL_COLLATERAL_MINT,
  PHOENIX_FAKE_USDC_MINT,
} from '../src/adapters/phoenix-perp.js';
import {
  bindJupiterQuoteToManagedSwap,
  buildExecuteJupiterSwapFromQuoteIx,
  buildOwnerUnilateralRecoveryPlan,
  describeManagedTrustModel,
  ManagedQuoteValidationError,
} from '../src/managed/vida-managed-authority.js';
import {
  deriveVidaManagedAddresses,
  type PhoenixFixtureEnv,
  type VidaAccountConfig,
} from '../src/managed/vida-managed-client.js';
import { JUPITER_V6_PROGRAM_ID } from '../src/managed/vida-program-constants.js';

const fixture = JSON.parse(
  readFileSync('node_modules/@ellipsis-labs/rise/test-fixtures/default-localnet.json', 'utf8'),
) as {
  addresses: {
    logAuthority: string;
    globalConfig: string;
    globalVault: string;
    withdrawQueue: string;
    perpAssetMap: string;
    globalTraderIndex: string[];
    activeTraderBuffer: string[];
    emberState: string;
    emberVault: string;
  };
  markets: {
    symbol: string;
    orderbook: string;
    spline: string;
    baseLotDecimals: number;
    tickSizeInQuoteLotsPerBaseLot: number;
  }[];
};

const programId = address('FAXEWvvgppcHEzfnsaWryVCwGLbmfwpu67iDqApG4BaR');
const owner = address('7xK1v3zW6f9E6q5mN8oTuDJTu3Bxcz5Yi5xRtZJcLKWM');
const keeper = address('5mN8oTuDJTu3Bxcz5Yi5xRtZJcLKWM7xK1v3zW6f9E6q');

function makePhoenixEnv(): PhoenixFixtureEnv {
  const sol = fixture.markets.find((m) => m.symbol === 'SOL')!;
  return {
    logAuthority: address(fixture.addresses.logAuthority),
    globalConfig: address(fixture.addresses.globalConfig),
    perpAssetMap: address(fixture.addresses.perpAssetMap),
    globalVault: address(fixture.addresses.globalVault),
    withdrawQueue: address(fixture.addresses.withdrawQueue),
    globalTraderIndex: fixture.addresses.globalTraderIndex,
    activeTraderBuffer: fixture.addresses.activeTraderBuffer,
    emberState: address(fixture.addresses.emberState),
    emberVault: address(fixture.addresses.emberVault),
    solOrderbook: address(sol.orderbook),
    solSpline: address(sol.spline),
    fakeUsdcMint: address(PHOENIX_FAKE_USDC_MINT),
    canonicalCollateralMint: address(PHOENIX_CANONICAL_COLLATERAL_MINT),
    baseLotDecimals: sol.baseLotDecimals,
    tickSizeInQuoteLotsPerBaseLot: sol.tickSizeInQuoteLotsPerBaseLot,
  };
}

function makeFakeQuote(overrides?: Partial<JupiterSwapQuote>): JupiterSwapQuote {
  return {
    quoteId: 'q_test_001',
    inputMint: MAINNET_USDC_MINT,
    outputMint: WSOL_MINT,
    inAmountAtomic: 5_000_000n,
    expectedOutAmountAtomic: 35_000_000n,
    slippageBps: 100,
    instructions: [
      {
        programAddress: address(JUPITER_V6_PROGRAM_ID),
        accounts: [
          { address: owner, role: AccountRole.READONLY_SIGNER },
          { address: address(MAINNET_USDC_MINT), role: AccountRole.WRITABLE },
        ],
        data: new Uint8Array([1, 2, 3, 4]),
      },
    ],
    altAddresses: [],
    quotedAtMs: 1_000_000,
    expiresAtMs: 1_030_000,
    ...overrides,
  };
}

test('P4.10 — Managed trust model separates on-chain, venue, and service-only controls honestly', () => {
  const localModel = describeManagedTrustModel(programId, 'LOCAL_SURFPOOL');
  assert.equal(localModel.custodyModel, 'NON_POOLED_PER_OWNER_PDA');
  assert.equal(localModel.poolOrShareTokens, false);
  assert.ok(localModel.programUpgradeAuthority.includes('LOCAL_DEPLOYER_KEYPAIR_UPGRADEABLE'));
  assert.ok(localModel.revocationBehaviorNote.includes('NEVER closes open Phoenix positions'));
  const layers = new Map(localModel.controls.map((c) => [c.id, c.layer]));
  assert.equal(layers.get('OWNER_ONLY_WITHDRAWAL'), 'PROGRAM_ENFORCED');
  assert.equal(layers.get('CPI_ALLOWLIST_AND_MIN_OUT'), 'PROGRAM_ENFORCED');
  assert.equal(layers.get('PHOENIX_WITHDRAW_COOLDOWN'), 'VENUE_ENFORCED');
  assert.equal(layers.get('MULTI_WORKER_LEASE_AND_PNL_CLASSIFICATION'), 'SERVICE_ONLY');

  const devnetModel = describeManagedTrustModel(programId, 'DEPLOYED_DEVNET_BLOCKED');
  assert.equal(devnetModel.programUpgradeAuthority, 'BLOCKED_NOT_DEPLOYED');
  assert.equal(devnetModel.venueOnboardingAuthority, 'UNQUALIFIED_ON_PUBLIC_DEVNET');
});

test('P4.11 — Jupiter refreshed-quote min_out_amount binding enforces slippage & rejects stale/degraded quotes', async () => {
  const pdas = await deriveVidaManagedAddresses(programId, owner);
  const config: VidaAccountConfig = {
    discriminator: 'VIDAACCT',
    owner,
    custodyPda: pdas.custodyPda,
    custodyBump: pdas.custodyBump,
    bump: pdas.accountConfigBump,
    keeper,
    delegationExpiresAt: 2_000_000n,
    paused: false,
    policyVersion: 1,
    accountRevision: 2,
    maxNotionalQuoteAtomic: 50_000_000n,
    maxSlippageBps: 150,
    nextAuthNonce: 7n,
    allowedUsdcMint: address(MAINNET_USDC_MINT),
    allowedWsolMint: address(WSOL_MINT),
    allowedPerpCollateralMint: address(PHOENIX_FAKE_USDC_MINT),
    allowedPerpCanonicalMint: address(PHOENIX_CANONICAL_COLLATERAL_MINT),
    allowedPerpMarket: makePhoenixEnv().solOrderbook,
    custodyTraderAccount: pdas.traderPda,
    ownerDepositedUsdc: 20_000_000n,
    ownerDepositedFakeUsdc: 20_000_000n,
    keeperDeployedSpotUsdc: 0n,
    keeperDeployedPerpCollateral: 0n,
    keeperOpenShortQuoteNotional: 0n,
  };

  // Valid quote binds exact minOutAmount = 35_000_000 * 9900 / 10000 = 34_650_000
  const { instruction, bound } = buildExecuteJupiterSwapFromQuoteIx({
    programId,
    actor: keeper,
    accountConfig: config,
    accountConfigPda: pdas.accountConfigPda,
    custodySourceAta: address(MAINNET_USDC_MINT),
    custodyDestAta: address(WSOL_MINT),
    perpAssetMap: makePhoenixEnv().perpAssetMap,
    quote: makeFakeQuote(),
    expectedInputMint: address(MAINNET_USDC_MINT),
    expectedOutputMint: address(WSOL_MINT),
    nowMs: 1_005_000,
  });
  assert.equal(bound.minOutAmount, 34_650_000n);
  assert.equal(bound.effectiveSlippageBps, 100);
  assert.equal(instruction.accounts?.[0]?.address, keeper);
  // Discriminant 9 (ExecuteJupiterSwap), then input_amount (u64 LE), then min_out_amount (u64 LE)
  const view = new DataView(instruction.data!.buffer, instruction.data!.byteOffset, instruction.data!.byteLength);
  assert.equal(instruction.data![0], 9);
  assert.equal(view.getBigUint64(1, true), 5_000_000n);
  assert.equal(view.getBigUint64(9, true), 34_650_000n);

  // Stale quote fails closed
  assert.throws(
    () =>
      bindJupiterQuoteToManagedSwap({
        quote: makeFakeQuote(),
        policyMaxSlippageBps: 150,
        expectedInputMint: address(MAINNET_USDC_MINT),
        expectedOutputMint: address(WSOL_MINT),
        nowMs: 1_030_001,
      }),
    (err: unknown) => err instanceof ManagedQuoteValidationError && err.code === 'STALE_SWAP_QUOTE',
  );

  // Excess slippage fails closed
  assert.throws(
    () =>
      bindJupiterQuoteToManagedSwap({
        quote: makeFakeQuote({ slippageBps: 250 }),
        policyMaxSlippageBps: 150,
        expectedInputMint: address(MAINNET_USDC_MINT),
        expectedOutputMint: address(WSOL_MINT),
        nowMs: 1_005_000,
      }),
    (err: unknown) => err instanceof ManagedQuoteValidationError && err.code === 'SLIPPAGE_EXCEEDS_POLICY',
  );

  // Missing Jupiter V6 ix fails closed
  assert.throws(
    () =>
      bindJupiterQuoteToManagedSwap({
        quote: makeFakeQuote({ instructions: [] }),
        policyMaxSlippageBps: 150,
        expectedInputMint: address(MAINNET_USDC_MINT),
        expectedOutputMint: address(WSOL_MINT),
        nowMs: 1_005_000,
      }),
    (err: unknown) => err instanceof ManagedQuoteValidationError && err.code === 'MISSING_JUPITER_SWAP_INSTRUCTION',
  );
});

test('P4.12 — Owner unilateral recovery plan binds revision & nonces without keeper signature', async () => {
  const pdas = await deriveVidaManagedAddresses(programId, owner);
  const env = makePhoenixEnv();
  const config: VidaAccountConfig = {
    discriminator: 'VIDAACCT',
    owner,
    custodyPda: pdas.custodyPda,
    custodyBump: pdas.custodyBump,
    bump: pdas.accountConfigBump,
    keeper,
    delegationExpiresAt: 2_000_000n,
    paused: false,
    policyVersion: 1,
    accountRevision: 3,
    maxNotionalQuoteAtomic: 50_000_000n,
    maxSlippageBps: 150,
    nextAuthNonce: 10n,
    allowedUsdcMint: address(MAINNET_USDC_MINT),
    allowedWsolMint: address(WSOL_MINT),
    allowedPerpCollateralMint: address(PHOENIX_FAKE_USDC_MINT),
    allowedPerpCanonicalMint: address(PHOENIX_CANONICAL_COLLATERAL_MINT),
    allowedPerpMarket: env.solOrderbook,
    custodyTraderAccount: pdas.traderPda,
    ownerDepositedUsdc: 15_000_000n,
    ownerDepositedFakeUsdc: 15_000_000n,
    keeperDeployedSpotUsdc: 0n,
    keeperDeployedPerpCollateral: 0n,
    keeperOpenShortQuoteNotional: 0n,
  };

  const exitQuote = makeFakeQuote({
    inputMint: WSOL_MINT,
    outputMint: MAINNET_USDC_MINT,
    inAmountAtomic: 34_000_000n,
    expectedOutAmountAtomic: 5_100_000n,
  });

  const plan = buildOwnerUnilateralRecoveryPlan({
    programId,
    accountConfig: config,
    accountConfigPda: pdas.accountConfigPda,
    phoenixEnv: env,
    custodyUsdcAta: address(MAINNET_USDC_MINT),
    custodyWsolAta: address(WSOL_MINT),
    custodyFakeUsdcAta: address(PHOENIX_FAKE_USDC_MINT),
    custodyCanonicalAta: address(PHOENIX_CANONICAL_COLLATERAL_MINT),
    ownerUsdcAta: owner,
    ownerFakeUsdcAta: owner,
    revokeKeeper: true,
    openShortBaseLots: 3n,
    perpCloseLimitTicks: 151_500n,
    perpRefTicks: 150_000n,
    spotExitQuote: exitQuote,
    phoenixWithdrawableFakeUsdc: 15_000_000n,
    custodyUsdcBalance: 5_000_000n,
    custodyFakeUsdcBalance: 0n,
    nowMs: 1_005_000,
  });

  assert.equal(plan.pauseAndRevokeIxs.length, 2);
  assert.equal(plan.expectedRevisionIncrement, 2);
  assert.equal(plan.expectedFinalNonce, 13n); // 10 (perp close), 11 (jupiter swap), 12 (phx withdraw) -> 13
  assert.equal(plan.ownerWithdrawRemainingIxs.length, 2);

  // Every single instruction requires owner as actor signer, NEVER keeper
  const allIxs = [
    ...plan.pauseAndRevokeIxs,
    plan.reduceOnlyCloseIx!,
    plan.spotExitSwapIx!,
    plan.phoenixWithdrawToCustodyIx!,
    ...plan.ownerWithdrawRemainingIxs,
  ];
  for (const ix of allIxs) {
    const signers = (ix.accounts ?? [])
      .filter((a) => a.role === AccountRole.READONLY_SIGNER || a.role === AccountRole.WRITABLE_SIGNER)
      .map((a) => a.address);
    assert.ok(signers.every((s) => s === owner), `Unexpected non-owner signer in recovery ix: ${signers.join(',')}`);
    assert.ok(!signers.includes(keeper), 'Keeper must never be required in owner recovery');
  }
});
