import { createHash } from 'node:crypto';

export type HyperliquidEnvironment = 'testnet' | 'mainnet_readonly';

export const HYPERLIQUID_URLS: Record<HyperliquidEnvironment, string> = {
  testnet: 'https://api.hyperliquid-testnet.xyz/info',
  mainnet_readonly: 'https://api.hyperliquid.xyz/info',
};

export const HYPERLIQUID_MIN_ORDER_NOTIONAL_USDC_ATOMIC = 10_000_000n; // $10.00 minimum per order
export const HYPERLIQUID_FUNDING_INTERVAL_HOURS = 1;

export interface HyperliquidUniverseAsset {
  readonly name: string;
  readonly szDecimals: number;
  readonly maxLeverage: number;
  readonly marginTableId?: number;
  readonly onlyIsolated?: boolean;
}

export interface HyperliquidAssetContext {
  readonly funding: string;
  readonly openInterest: string;
  readonly prevDayPx: string;
  readonly dayNtlVlm: string;
  readonly premium: string | null;
  readonly oraclePx: string;
  readonly markPx: string;
  readonly midPx: string | null;
  readonly impactPxs?: readonly [string, string] | null;
  readonly dayBaseVlm?: string;
}

export interface HyperliquidSolMarketSnapshot {
  readonly environment: HyperliquidEnvironment;
  readonly endpointUrl: string;
  readonly observedAtMs: number;
  readonly coin: 'SOL';
  readonly szDecimals: number;
  readonly maxLeverage: number;
  readonly marginTableId: number | null;
  readonly fundingCadence: '1h_continuous_settlement';
  readonly hourlyFundingDecimal: string;
  readonly hourlyFundingBps: number;
  readonly linearEightHourEquivalentBps: number;
  readonly simpleAnnualizedPct: number;
  readonly negativeFundingWarning: boolean;
  readonly oraclePxUsd: number;
  readonly markPxUsd: number;
  readonly midPxUsd: number | null;
  readonly openInterestBase: number;
  readonly dayNotionalVolumeUsd: number;
  readonly usdcSpotCanonicalDecimals: number | null;
  readonly executionCapability: 'BLOCKED_EVM_EIP712_SIGNER_AND_TESTNET_FUNDS_UNAVAILABLE';
  readonly managedCapability: 'UNQUALIFIED_NO_EVM_AGENT_OR_PDA_CONTROL';
  readonly bridgeCapability: 'UNVERIFIED_CROSS_CHAIN_BRIDGE_UNAVAILABLE';
}

export interface HyperliquidAccountModeSnapshot {
  readonly environment: HyperliquidEnvironment;
  readonly userAddress: string;
  readonly observedAtMs: number;
  readonly accountAbstractionMode: string; // 'default' | 'unifiedAccount' | 'portfolioMargin' | unknown
  readonly perpAccountValueUsd: string;
  readonly perpMarginUsedUsd: string;
  readonly perpWithdrawableUsd: string;
  readonly crossMaintenanceMarginUsedUsd: string;
  readonly spotUsdcTotal: string;
  readonly spotUsdcHold: string;
  readonly registeredAgentCount: number;
  readonly openOrderCount: number;
  readonly semanticNote: string;
}

export interface HyperliquidOrderSizingResult {
  readonly valid: boolean;
  readonly reasonCode: string;
  readonly requestedNotionalUsdcAtomic: bigint;
  readonly spotSolLamports: bigint;
  readonly hedgedSolLamports: bigint;
  readonly residualUnhedgedSolLamports: bigint;
  readonly roundedSizeDecimal: string;
  readonly roundedSizeAtoms: bigint;
  readonly estimatedNotionalUsdcAtomic: bigint;
  readonly conservativeLimitPriceUsd: number;
  readonly conservativeLimitPriceStr: string;
  readonly minOrderNotionalUsdcAtomic: bigint;
}

export interface CrossChainCompositePlan {
  readonly planId: string;
  readonly atomic: false;
  readonly atomicityDisclosure: string;
  readonly leg1SolanaSpot: {
    readonly venue: 'JUPITER_SOLANA';
    readonly direction: 'USDC_TO_SOL';
    readonly notionalUsdcAtomic: bigint;
    readonly expectedSpotSolLamports: bigint;
    readonly custodyLayer: 'SOLANA_WALLET_OR_VIDA_CUSTODY_PDA';
  };
  readonly leg2HyperliquidPerp: {
    readonly venue: 'HYPERLIQUID_PERP';
    readonly direction: 'SHORT_SOL';
    readonly sizing: HyperliquidOrderSizingResult;
    readonly hedgeResidualLamports: bigint;
    readonly capabilityStatus: 'BLOCKED';
    readonly blockReason: string;
  };
  readonly bridgeDependency: {
    readonly required: boolean;
    readonly status: 'UNVERIFIED_UNAVAILABLE';
    readonly disclosure: string;
  };
  readonly intermediateExposureScenario: {
    readonly ifLeg1ConfirmsAndLeg2Fails: string;
    readonly permittedRecoveryAction: 'COMPENSATING_NEW_TRADE_UNWIND_SOLANA_SPOT';
    readonly rollbackPossible: false;
  };
}

export function parseHyperliquidMetaPayload(
  rawMeta: [
    { universe: readonly HyperliquidUniverseAsset[] },
    readonly HyperliquidAssetContext[],
  ],
  rawSpot: [
    { tokens: readonly { name: string; szDecimals: number; isCanonical?: boolean }[] },
    readonly unknown[],
  ] | null,
  environment: HyperliquidEnvironment,
  observedAtMs = Date.now(),
): HyperliquidSolMarketSnapshot {
  const universe = rawMeta?.[0]?.universe ?? [];
  const ctxs = rawMeta?.[1] ?? [];
  const idx = universe.findIndex((u) => u.name === 'SOL');
  if (idx < 0 || !ctxs[idx]) {
    throw new Error('SOL perpetual market missing from Hyperliquid metaAndAssetCtxs payload');
  }
  const meta = universe[idx];
  const ctx = ctxs[idx];

  const hourlyDecimal = Number(ctx.funding);
  const hourlyBps = Number.isFinite(hourlyDecimal) ? hourlyDecimal * 10_000 : 0;
  // Linear conversion explicitly labeled without hidden compounding
  const eightHourEquivalentBps = hourlyBps * 8;
  const simpleAnnualizedPct = Number.isFinite(hourlyDecimal) ? hourlyDecimal * 24 * 365 * 100 : 0;
  const usdcToken = rawSpot?.[0]?.tokens?.find((t) => t.name === 'USDC');

  return {
    environment,
    endpointUrl: HYPERLIQUID_URLS[environment],
    observedAtMs,
    coin: 'SOL',
    szDecimals: meta.szDecimals,
    maxLeverage: meta.maxLeverage,
    marginTableId: meta.marginTableId ?? null,
    fundingCadence: '1h_continuous_settlement',
    hourlyFundingDecimal: ctx.funding,
    hourlyFundingBps: Number(hourlyBps.toFixed(6)),
    linearEightHourEquivalentBps: Number(eightHourEquivalentBps.toFixed(6)),
    simpleAnnualizedPct: Number(simpleAnnualizedPct.toFixed(4)),
    negativeFundingWarning: Number.isFinite(hourlyDecimal) && hourlyDecimal < 0,
    oraclePxUsd: Number(ctx.oraclePx),
    markPxUsd: Number(ctx.markPx),
    midPxUsd: ctx.midPx !== null ? Number(ctx.midPx) : null,
    openInterestBase: Number(ctx.openInterest),
    dayNotionalVolumeUsd: Number(ctx.dayNtlVlm),
    usdcSpotCanonicalDecimals: usdcToken?.szDecimals ?? null,
    executionCapability: 'BLOCKED_EVM_EIP712_SIGNER_AND_TESTNET_FUNDS_UNAVAILABLE',
    managedCapability: 'UNQUALIFIED_NO_EVM_AGENT_OR_PDA_CONTROL',
    bridgeCapability: 'UNVERIFIED_CROSS_CHAIN_BRIDGE_UNAVAILABLE',
  };
}

export async function fetchHyperliquidSolSnapshot(
  environment: HyperliquidEnvironment = 'testnet',
): Promise<HyperliquidSolMarketSnapshot> {
  const url = HYPERLIQUID_URLS[environment];
  const [metaRes, spotRes] = await Promise.all([
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
      signal: AbortSignal.timeout(8000),
    }),
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'spotMetaAndAssetCtxs' }),
      signal: AbortSignal.timeout(8000),
    }),
  ]);
  if (!metaRes.ok) {
    throw new Error(`Hyperliquid metaAndAssetCtxs HTTP ${metaRes.status}`);
  }
  const rawMeta = (await metaRes.json()) as Parameters<typeof parseHyperliquidMetaPayload>[0];
  const rawSpot = spotRes.ok
    ? ((await spotRes.json()) as Parameters<typeof parseHyperliquidMetaPayload>[1])
    : null;
  return parseHyperliquidMetaPayload(rawMeta, rawSpot, environment, Date.now());
}

export function parseHyperliquidAccountModePayload(params: {
  environment: HyperliquidEnvironment;
  userAddress: string;
  clearinghouseState: {
    marginSummary?: {
      accountValue?: string;
      totalMarginUsed?: string;
    };
    crossMaintenanceMarginUsed?: string;
    withdrawable?: string;
  };
  spotClearinghouseState: {
    balances?: readonly { coin: string; token?: number; total: string; hold: string }[];
  };
  userAbstraction: string;
  extraAgents: readonly unknown[];
  openOrders: readonly unknown[];
  observedAtMs?: number;
}): HyperliquidAccountModeSnapshot {
  const spotUsdc = params.spotClearinghouseState.balances?.find((b) => b.coin === 'USDC');
  const mode = params.userAbstraction || 'unknown';
  const semanticNote =
    mode === 'default'
      ? 'Split mode: spot USDC and perp margin are separate ledgers; spot holdings do not automatically count as perp margin.'
      : `Abstraction mode "${mode}": unified/portfolio margin rules alter spot vs perp collateral sharing; verify before execution.`;

  return {
    environment: params.environment,
    userAddress: params.userAddress,
    observedAtMs: params.observedAtMs ?? Date.now(),
    accountAbstractionMode: mode,
    perpAccountValueUsd: params.clearinghouseState.marginSummary?.accountValue ?? '0',
    perpMarginUsedUsd: params.clearinghouseState.marginSummary?.totalMarginUsed ?? '0',
    perpWithdrawableUsd: params.clearinghouseState.withdrawable ?? '0',
    crossMaintenanceMarginUsedUsd: params.clearinghouseState.crossMaintenanceMarginUsed ?? '0',
    spotUsdcTotal: spotUsdc?.total ?? '0',
    spotUsdcHold: spotUsdc?.hold ?? '0',
    registeredAgentCount: params.extraAgents.length,
    openOrderCount: params.openOrders.length,
    semanticNote,
  };
}

export async function fetchHyperliquidAccountModeState(
  environment: HyperliquidEnvironment,
  evmAddress: string,
): Promise<HyperliquidAccountModeSnapshot> {
  if (!/^0x[a-fA-F0-9]{40}$/.test(evmAddress)) {
    throw new Error(`Hyperliquid requires an EVM 0x address, got ${evmAddress}`);
  }
  const url = HYPERLIQUID_URLS[environment];
  const postInfo = async <T>(body: Record<string, unknown>): Promise<T> => {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) {
      throw new Error(`Hyperliquid ${String(body.type)} HTTP ${r.status}`);
    }
    return (await r.json()) as T;
  };

  const [clearinghouseState, spotClearinghouseState, userAbstraction, extraAgents, openOrders] =
    await Promise.all([
      postInfo<Parameters<typeof parseHyperliquidAccountModePayload>[0]['clearinghouseState']>({
        type: 'clearinghouseState',
        user: evmAddress,
      }),
      postInfo<Parameters<typeof parseHyperliquidAccountModePayload>[0]['spotClearinghouseState']>({
        type: 'spotClearinghouseState',
        user: evmAddress,
      }),
      postInfo<string>({ type: 'userAbstraction', user: evmAddress }),
      postInfo<readonly unknown[]>({ type: 'extraAgents', user: evmAddress }),
      postInfo<readonly unknown[]>({ type: 'openOrders', user: evmAddress }),
    ]);

  return parseHyperliquidAccountModePayload({
    environment,
    userAddress: evmAddress,
    clearinghouseState,
    spotClearinghouseState,
    userAbstraction,
    extraAgents,
    openOrders,
  });
}

/**
 * Formats a Hyperliquid perp limit price complying with L1 tick rules:
 * max 5 significant figures and max (6 - szDecimals) decimal places (integer prices exempt).
 */
export function formatHyperliquidPerpPrice(priceUsd: number, szDecimals: number): string {
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) return '0';
  const maxDecimals = Math.max(0, 6 - szDecimals);
  if (Number.isInteger(priceUsd)) {
    return priceUsd.toString();
  }
  const sigFigNum = Number(priceUsd.toPrecision(5));
  const fixedStr = sigFigNum.toFixed(maxDecimals);
  return String(Number(fixedStr));
}

export function sizeHyperliquidSolShort(params: {
  requestedNotionalUsdcAtomic: bigint;
  markPxUsd: number;
  szDecimals: number;
  maxSlippageBps: number;
  spotSolLamports?: bigint;
}): HyperliquidOrderSizingResult {
  if (!Number.isFinite(params.markPxUsd) || params.markPxUsd <= 0) {
    return {
      valid: false,
      reasonCode: 'INVALID_HYPERLIQUID_MARK_PRICE',
      requestedNotionalUsdcAtomic: params.requestedNotionalUsdcAtomic,
      spotSolLamports: params.spotSolLamports ?? 0n,
      hedgedSolLamports: 0n,
      residualUnhedgedSolLamports: params.spotSolLamports ?? 0n,
      roundedSizeDecimal: '0',
      roundedSizeAtoms: 0n,
      estimatedNotionalUsdcAtomic: 0n,
      conservativeLimitPriceUsd: 0,
      conservativeLimitPriceStr: '0',
      minOrderNotionalUsdcAtomic: HYPERLIQUID_MIN_ORDER_NOTIONAL_USDC_ATOMIC,
    };
  }

  const lotMultiplier = 10 ** params.szDecimals;
  const notionalUsd = Number(params.requestedNotionalUsdcAtomic) / 1e6;
  const spotSolLamports =
    params.spotSolLamports ?? BigInt(Math.floor((notionalUsd / params.markPxUsd) * 1e9));
  const lamportsPerLot = BigInt(10 ** (9 - params.szDecimals));
  const roundedLots = Number(spotSolLamports / lamportsPerLot);
  const roundedSol = roundedLots / lotMultiplier;
  const hedgedSolLamports = BigInt(roundedLots) * lamportsPerLot;
  const residualUnhedgedSolLamports = spotSolLamports - hedgedSolLamports;
  const estimatedNotionalAtomic = BigInt(Math.round(roundedSol * params.markPxUsd * 1e6));
  const rawLimit = params.markPxUsd * (1 - params.maxSlippageBps / 10_000);
  const conservativeLimitPriceStr = formatHyperliquidPerpPrice(rawLimit, params.szDecimals);
  const conservativeLimitPriceUsd = Number(conservativeLimitPriceStr);

  if (roundedLots <= 0 || estimatedNotionalAtomic < HYPERLIQUID_MIN_ORDER_NOTIONAL_USDC_ATOMIC) {
    return {
      valid: false,
      reasonCode: 'BELOW_HYPERLIQUID_MIN_NOTIONAL_10_USDC',
      requestedNotionalUsdcAtomic: params.requestedNotionalUsdcAtomic,
      spotSolLamports,
      hedgedSolLamports,
      residualUnhedgedSolLamports,
      roundedSizeDecimal: roundedSol.toFixed(params.szDecimals),
      roundedSizeAtoms: BigInt(roundedLots),
      estimatedNotionalUsdcAtomic: estimatedNotionalAtomic,
      conservativeLimitPriceUsd,
      conservativeLimitPriceStr,
      minOrderNotionalUsdcAtomic: HYPERLIQUID_MIN_ORDER_NOTIONAL_USDC_ATOMIC,
    };
  }

  return {
    valid: true,
    reasonCode: 'SIZE_WITHIN_SZ_DECIMALS_AND_MIN_NOTIONAL',
    requestedNotionalUsdcAtomic: params.requestedNotionalUsdcAtomic,
    spotSolLamports,
    hedgedSolLamports,
    residualUnhedgedSolLamports,
    roundedSizeDecimal: roundedSol.toFixed(params.szDecimals),
    roundedSizeAtoms: BigInt(roundedLots),
    estimatedNotionalUsdcAtomic: estimatedNotionalAtomic,
    conservativeLimitPriceUsd,
    conservativeLimitPriceStr,
    minOrderNotionalUsdcAtomic: HYPERLIQUID_MIN_ORDER_NOTIONAL_USDC_ATOMIC,
  };
}

export function planCrossChainSolanaSpotHyperliquidShort(params: {
  requestedNotionalUsdcAtomic: bigint;
  markPxUsd: number;
  szDecimals: number;
  maxSlippageBps: number;
  spotSolLamports?: bigint;
  hasEvmEip712Signer?: boolean;
  hasVerifiedBridge?: boolean;
}): CrossChainCompositePlan {
  const sizing = sizeHyperliquidSolShort({
    requestedNotionalUsdcAtomic: params.requestedNotionalUsdcAtomic,
    markPxUsd: params.markPxUsd,
    szDecimals: params.szDecimals,
    maxSlippageBps: params.maxSlippageBps,
    spotSolLamports: params.spotSolLamports,
  });
  const planId = `hlx_${createHash('sha256').update(`${params.requestedNotionalUsdcAtomic}:${params.markPxUsd}:${params.maxSlippageBps}:${sizing.spotSolLamports}`).digest('hex').slice(0, 12)}`;

  const blockReasons: string[] = [];
  if (!params.hasEvmEip712Signer) {
    blockReasons.push('NO_EVM_EIP712_WALLET_STANDARD_OR_FUNDED_TESTNET_ACCOUNT');
  }
  if (!sizing.valid) {
    blockReasons.push(sizing.reasonCode);
  }
  if (!params.hasVerifiedBridge) {
    blockReasons.push('CROSS_CHAIN_BRIDGE_UNPROVEN');
  }

  return {
    planId,
    atomic: false,
    atomicityDisclosure:
      'Cross-chain execution (Solana Jupiter Spot + Hyperliquid Perp Short) is strictly NON-ATOMIC across separate chains and consensus domains.',
    leg1SolanaSpot: {
      venue: 'JUPITER_SOLANA',
      direction: 'USDC_TO_SOL',
      notionalUsdcAtomic: params.requestedNotionalUsdcAtomic,
      expectedSpotSolLamports: sizing.spotSolLamports,
      custodyLayer: 'SOLANA_WALLET_OR_VIDA_CUSTODY_PDA',
    },
    leg2HyperliquidPerp: {
      venue: 'HYPERLIQUID_PERP',
      direction: 'SHORT_SOL',
      sizing,
      hedgeResidualLamports: sizing.residualUnhedgedSolLamports,
      capabilityStatus: 'BLOCKED',
      blockReason: blockReasons.join(' | ') || 'BLOCKED_EVM_EXECUTION_NOT_QUALIFIED',
    },
    bridgeDependency: {
      required: true,
      status: 'UNVERIFIED_UNAVAILABLE',
      disclosure:
        'Solana <-> Arbitrum / Hyperliquid bridge deposits/withdrawals are not executed or qualified in VIDA; users manage bridge transfers explicitly outside atomic swaps.',
    },
    intermediateExposureScenario: {
      ifLeg1ConfirmsAndLeg2Fails:
        'User holds unhedged spot SOL on Solana while Hyperliquid short leg did not open.',
      permittedRecoveryAction: 'COMPENSATING_NEW_TRADE_UNWIND_SOLANA_SPOT',
      rollbackPossible: false,
    },
  };
}

export class HyperliquidExecutionBlockedError extends Error {
  constructor(
    public readonly code:
      | 'EVM_EIP712_SIGNER_REQUIRED'
      | 'HYPERLIQUID_MANAGED_UNQUALIFIED'
      | 'CROSS_CHAIN_BRIDGE_UNPROVEN',
    message: string,
    public readonly httpStatus = 501,
  ) {
    super(message);
    this.name = 'HyperliquidExecutionBlockedError';
  }
}

export function assertHyperliquidWriteBlocked(action: 'SUBMIT_ORDER' | 'APPROVE_AGENT_MANAGED' | 'BRIDGE_TRANSFER'): never {
  if (action === 'APPROVE_AGENT_MANAGED') {
    throw new HyperliquidExecutionBlockedError(
      'HYPERLIQUID_MANAGED_UNQUALIFIED',
      'Hyperliquid Managed agent delegation (approveAgent) is unqualified; a Solana PDA cannot control a Hyperliquid EVM agent.',
      501,
    );
  }
  if (action === 'BRIDGE_TRANSFER') {
    throw new HyperliquidExecutionBlockedError(
      'CROSS_CHAIN_BRIDGE_UNPROVEN',
      'Cross-chain Solana <-> Arbitrum / Hyperliquid bridging is unproven and unavailable.',
      501,
    );
  }
  throw new HyperliquidExecutionBlockedError(
    'EVM_EIP712_SIGNER_REQUIRED',
    'Hyperliquid order submission requires an EIP-712 EVM secp256k1 wallet signer and funded Hyperliquid Testnet account.',
    501,
  );
}
