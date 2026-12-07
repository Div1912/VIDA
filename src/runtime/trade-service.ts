import { createHash } from 'node:crypto';
import { address } from '@solana/kit';
import {
  extractSpotFillFromReceipt,
  JupiterSpotAdapter,
  MAINNET_USDC_MINT,
  WSOL_MINT,
  type JupiterSwapQuote,
} from '../adapters/jupiter-spot.js';
import {
  formatPhoenixBaseUnitsFromLots,
  PHOENIX_FAKE_USDC_MINT,
  PHOENIX_SOL_LOT_SIZE_ATOMS,
  PHOENIX_WITHDRAW_COOLDOWN_SLOTS,
  PhoenixPerpLocalAdapter,
  sizePerpShortFromSpotLamports,
  type PhoenixLiveMarketSnapshot,
  type UserPhoenixTraderInfo,
} from '../adapters/phoenix-perp.js';
import {
  ConfirmedTransactionFailureError,
  LocalSolanaTransport,
  type ParsedTransactionReceipt,
} from '../adapters/rpc.js';
import {
  issueWalletAuthChallenge,
  resolveAuthenticatedSession,
  verifyWalletAuthChallengeAndCreateSession,
} from './auth.js';
import { computeResidualBaseExposure } from '../domain/accounting.js';
import {
  DomainConflictError,
  OperationCoordinator,
} from '../domain/coordinator.js';
import {
  projectUiLabel,
  projectWithdrawalStatus,
  StrategyApplicationService,
  type AuthoritativeAccountState,
  type OperationProjection,
} from '../domain/service.js';
import {
  evaluateHedgePolicy,
  evaluateMarginPolicy,
  transitionStrategyLifecycle,
  type StrategyState,
} from '../domain/strategy.js';
import type {
  OperationRecord,
  PersistedLegReceipt,
  PersistedStrategyRecord,
  PreparedActionBinding,
  ReconciledSettlementBreakdown,
  StrategyPolicy,
  WithdrawalRecord,
} from '../domain/types.js';
import { VidaSqliteStore } from '../persistence/sqlite-store.js';

export const LOCAL_SURFPOOL_ROUTE_ID = 'surfpool_local_jupiter_v2_phoenix_rise';
export const REQUIRED_LOCAL_SOL_RESERVE_LAMPORTS = 15_000_000n; // 0.015 SOL for rent & tx fees

export const DEFAULT_LOCAL_POLICY: StrategyPolicy = {
  policyVersion: 1,
  maxNotionalQuoteAtomic: 500_000_000n, // 500 USDC local limit
  minExpectedFundingBps: 5n,
  maxSlippageBps: 150n,
  requireCurrentData: true,
};

interface CachedQuoteEntry {
  readonly quote: JupiterSwapQuote;
  readonly userAddress: string;
  readonly intent: 'ENTRY_BUY_SOL' | 'EXIT_SELL_SOL';
  readonly createdAtMs: number;
}

export interface TradePreviewResult {
  readonly quoteId: string;
  readonly expiresAtMs: number;
  readonly spotInUsdcAtomic: string;
  readonly expectedSpotOutSolLamports: string;
  readonly sizedShortBaseLots: string;
  readonly sizedShortBaseUnits: string;
  readonly hedgedBaseAtoms: string;
  readonly residualBaseAtoms: string;
  readonly perpCollateralDepositFakeUsdcAtomic: string;
  readonly slippageBps: string;
  readonly phoenixMarket: SerializedMarketSnapshot;
  readonly capitalAllocation: {
    readonly spotUsdcAtomic: string;
    readonly plannedPerpFakeUsdcAtomic: string;
    readonly walletUsdcAvailableAtomic: string;
    readonly walletFakeUsdcAvailableAtomic: string;
    readonly walletSolBalanceLamports: string;
    readonly requiredSolReserveLamports: string;
    readonly hasSufficientSolReserve: boolean;
    readonly hasActiveConflictingStrategy: boolean;
    readonly activeConflictingStrategyId: string | null;
  };
  readonly costAndFundingEstimates: {
    readonly estimatedNetworkFeeLamports: string;
    readonly temporaryWsolAtaRentLamports: string;
    readonly phoenixTakerFeeBps: number;
    readonly impliedSpotPriceUsd: number | null;
    readonly phoenixBestBidUsd: number | null;
    readonly spotPerpBasisBps: number | null;
    readonly settledFundingRateStatus: 'UNAVAILABLE_IN_LOCAL_PHOENIX_FIXTURE';
    readonly marginScheduleStatus: 'INCOMPLETE_VENUE_METADATA_CONSERVATIVE_BUFFER';
  };
  readonly fundingInputLabel: string;
  readonly fundingCompleteness: 'INCOMPLETE_LOCAL_FIXTURE';
  readonly projectionPreview: {
    readonly status: 'ALLOW' | 'ABSTAIN' | 'BLOCKED';
    readonly reasonCodes: readonly string[];
    readonly decisionHash: string;
    readonly accountRevision: number;
    readonly policyVersion: number;
  };
  readonly riskDisclosure: string;
}

export interface SerializedMarketSnapshot {
  readonly symbol: string;
  readonly marketAddress: string;
  readonly status: number;
  readonly bestBidUsd: number | null;
  readonly bestAskUsd: number | null;
  readonly midUsd: number | null;
  readonly bidDepthBaseLots: string;
  readonly askDepthBaseLots: string;
  readonly baseLotDecimals: number;
  readonly lotSizeAtoms: string;
  readonly defaultTakerFeeMicro: number;
  readonly orderbookLastUpdateSlot: string;
  readonly currentSlot: string;
  readonly fundingStatus: 'UNAVAILABLE_LOCAL_FIXTURE';
  readonly observedAtMs: number;
}

export function serializeBigInts<T>(val: T): unknown {
  return JSON.parse(
    JSON.stringify(val, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
  );
}

/**
 * Shared server-side Trade runtime coordinating SQLite durability,
 * Surfpool RPC/Jupiter/Phoenix adapters, fail-closed domain policy checks,
 * and complete strategy settlement/withdrawal accounting.
 */
export class VidaTradeRuntime {
  readonly store: VidaSqliteStore;
  readonly transport: LocalSolanaTransport;
  readonly jupiter: JupiterSpotAdapter;
  readonly phoenix: PhoenixPerpLocalAdapter;
  readonly coordinator: OperationCoordinator;
  readonly service: StrategyApplicationService;
  private readonly quoteCache = new Map<string, CachedQuoteEntry>();
  private readonly strategies = new Map<string, PersistedStrategyRecord>();

  constructor(params?: { dbPath?: string; rpcUrl?: string }) {
    const rpcUrl = params?.rpcUrl ?? process.env.VIDA_LOCAL_RPC_URL ?? 'http://127.0.0.1:8899';
    const dbPath = params?.dbPath ?? process.env.VIDA_DB_PATH ?? '.local/vida-trade.sqlite';
    this.store = new VidaSqliteStore(dbPath);
    this.transport = new LocalSolanaTransport(rpcUrl);
    this.jupiter = new JupiterSpotAdapter(this.transport);
    this.phoenix = new PhoenixPerpLocalAdapter(this.transport);
    this.coordinator = new OperationCoordinator({ store: this.store });
    this.service = new StrategyApplicationService(this.coordinator, {
      executionContext: 'ISOLATED_SIMULATION',
      store: this.store,
      requireAuthenticatedActor: true,
    });
    this.service.setTrustedRouteCapability(LOCAL_SURFPOOL_ROUTE_ID, 'SIMULATED');

    for (const s of this.store.loadStrategies()) {
      this.strategies.set(s.strategyId, s);
    }
  }

  issueAuthChallenge(userAddress: string) {
    return issueWalletAuthChallenge(this.store, {
      address: userAddress,
      environment: 'LOCAL_SURFPOOL',
    });
  }

  async verifyAuthChallenge(params: {
    address: string;
    nonce: string;
    signatureBase64: string;
  }) {
    return verifyWalletAuthChallengeAndCreateSession(this.store, params);
  }

  resolveSession(sessionToken: string | undefined | null) {
    return resolveAuthenticatedSession(this.store, sessionToken);
  }

  revokeSession(sessionToken: string | undefined | null): void {
    if (!sessionToken) return;
    const hashed = createHash('sha256').update(sessionToken, 'utf8').digest('hex');
    this.store.revokeAuthSession(hashed, Date.now());
  }

  computeAttributableStrategyCollateral(
    strat: PersistedStrategyRecord,
    currentTraderCollateral: bigint,
  ): bigint {
    if (
      strat.contributedPerpCollateralAtomic === 0n &&
      strat.signedPerpBaseLots === 0n &&
      strat.lifecycle !== 'OPEN' &&
      strat.lifecycle !== 'EXITING' &&
      strat.lifecycle !== 'CLOSED'
    ) {
      return 0n;
    }
    return currentTraderCollateral > strat.unrelatedVenueCollateralBeforeAtomic
      ? currentTraderCollateral - strat.unrelatedVenueCollateralBeforeAtomic
      : 0n;
  }

  computeRealizedPerpPnl(
    strat: PersistedStrategyRecord,
    currentTraderCollateral: bigint,
  ): bigint {
    const remaining = this.computeAttributableStrategyCollateral(strat, currentTraderCollateral);
    return remaining + strat.withdrawnStrategyCollateralAtomic - strat.contributedPerpCollateralAtomic;
  }

  findActiveStrategyConflict(accountId: string): PersistedStrategyRecord | undefined {
    for (const s of this.strategies.values()) {
      if (s.accountId !== accountId) continue;
      if (
        (s.lifecycle !== 'CLOSED' && s.lifecycle !== 'ABORTED') ||
        s.attributableRemainingCollateralAtomic > 0n
      ) {
        return s;
      }
    }
    return undefined;
  }

  hasUncertainInflightLeg(op: OperationRecord): boolean {
    const u = (s?: OperationRecord['txLifecycle']) =>
      s === 'SUBMITTED' || s === 'OBSERVED' || s === 'UNKNOWN';
    return (
      op.txLifecycle === 'UNKNOWN' ||
      u(op.spotTxLifecycle) ||
      u(op.perpTxLifecycle) ||
      u(op.depositTxLifecycle) ||
      u(op.withdrawTxLifecycle) ||
      u(op.recoveryTxLifecycle)
    );
  }

  private saveStrategy(record: PersistedStrategyRecord): void {
    this.strategies.set(record.strategyId, record);
    this.store.saveStrategy(record);
  }

  /**
   * Read authoritative balances & Phoenix Trader state from Surfpool for `userAddress`.
   * Preserves `accountRevision` while pending operations exist unless explicitly bumped.
   */
  async syncAuthoritativeAccount(
    userAddress: string,
    options?: { bumpRevision?: boolean; policy?: StrategyPolicy },
  ): Promise<{
    account: AuthoritativeAccountState;
    solBalanceLamports: bigint;
    mainnetUsdcBalanceAtomic: bigint;
    phoenixTrader: UserPhoenixTraderInfo;
  }> {
    const owner = address(userAddress);
    const [solBalanceLamports, mainnetUsdcBalanceAtomic, phoenixTrader] = await Promise.all([
      this.transport.getSolBalance(owner),
      this.transport.getTokenBalance(owner, address(MAINNET_USDC_MINT)),
      this.phoenix.resolveUserTraderInfo(userAddress),
    ]);

    const prev = this.service.getAuthoritativeAccountState(userAddress);
    const hasPendingOps = this.coordinator
      .listOperations(userAddress)
      .some((o) => o.lifecycle === 'READY' || o.lifecycle === 'RUNNING' || o.lifecycle === 'RECONCILING');

    let nextRevision = prev?.accountRevision ?? 1;
    if (options?.bumpRevision || (prev && !hasPendingOps && prev.availableFreeQuoteAtomic !== mainnetUsdcBalanceAtomic)) {
      nextRevision += 1;
    }

    const activeStrat = this.findActiveStrategyConflict(userAddress);
    const attributableCollateral = activeStrat
      ? this.computeAttributableStrategyCollateral(activeStrat, phoenixTrader.quoteLotCollateral)
      : 0n;

    const account: AuthoritativeAccountState = {
      ownerId: userAddress,
      accountRevision: nextRevision,
      availableFreeQuoteAtomic: mainnetUsdcBalanceAtomic,
      withdrawableCollateralAtomic: attributableCollateral,
      authorityState: 'VALID',
      policy: options?.policy ?? prev?.policy ?? DEFAULT_LOCAL_POLICY,
      environment: 'LOCAL_SURFPOOL',
    };
    this.service.setAuthoritativeAccountState(userAddress, account);

    return {
      account,
      solBalanceLamports,
      mainnetUsdcBalanceAtomic,
      phoenixTrader,
    };
  }

  async onboardWalletAndOptionalTestFaucet(params: {
    userAddress: string;
    seedFixtureBalances?: boolean;
    seedMainnetUsdcAtomic?: bigint;
    seedFakeUsdcAtomic?: bigint;
  }): Promise<{
    traderAccount: string;
    onboardTxSig?: string;
    faucetSeeded: boolean;
  }> {
    const res = await this.phoenix.onboardUserWallet({
      userAddress: params.userAddress,
      fundMinSol: true,
      seedMainnetUsdcAtomic: params.seedFixtureBalances ? params.seedMainnetUsdcAtomic : undefined,
      seedFakeUsdcAtomic: params.seedFixtureBalances ? params.seedFakeUsdcAtomic : undefined,
    });
    await this.syncAuthoritativeAccount(params.userAddress, { bumpRevision: true });
    return res;
  }

  private serializeMarket(m: PhoenixLiveMarketSnapshot): SerializedMarketSnapshot {
    return {
      symbol: m.symbol,
      marketAddress: m.marketAddress,
      status: m.status,
      bestBidUsd: m.bestBidUsd,
      bestAskUsd: m.bestAskUsd,
      midUsd: m.midUsd,
      bidDepthBaseLots: m.bidDepthBaseLots.toString(),
      askDepthBaseLots: m.askDepthBaseLots.toString(),
      baseLotDecimals: m.baseLotDecimals,
      lotSizeAtoms: m.lotSizeAtoms.toString(),
      defaultTakerFeeMicro: m.defaultTakerFeeMicro,
      orderbookLastUpdateSlot: m.orderbookLastUpdateSlot.toString(),
      currentSlot: m.currentSlot.toString(),
      fundingStatus: m.fundingStatus,
      observedAtMs: m.observedAtMs,
    };
  }

  async getDashboardState(
    userAddress?: string,
    authSession?: { authenticated: boolean; address: string | null; expiresAtMs?: number },
  ) {
    const [marketSnap, currentSlot] = await Promise.all([
      this.phoenix.readLiveSolMarketSnapshot().catch(() => null),
      this.transport.getProcessedSlot().catch(() => 0n),
    ]);

    const walletState = userAddress ? await this.syncAuthoritativeAccount(userAddress).catch(() => null) : null;
    const ops = this.coordinator.listOperations(userAddress);
    const currentTraderCollateral = walletState?.phoenixTrader.quoteLotCollateral ?? 0n;
    const strats = Array.from(this.strategies.values())
      .filter((s) => !userAddress || s.accountId === userAddress)
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
      .map((s) => {
        const liveAttr = walletState
          ? this.computeAttributableStrategyCollateral(s, currentTraderCollateral)
          : s.attributableRemainingCollateralAtomic;
        const midUsd = marketSnap?.midUsd ?? null;
        const spotUsd =
          midUsd !== null ? Number(s.attributedSpotAtoms) / 1e9 * midUsd : null;
        const perpNotionalUsd =
          midUsd !== null
            ? (Math.abs(Number(s.signedPerpBaseAtoms)) / 1e9) * midUsd
            : null;
        const hedgeRatioBps =
          s.attributedSpotAtoms > 0n
            ? Number((-s.signedPerpBaseAtoms * 10_000n) / s.attributedSpotAtoms)
            : s.signedPerpBaseAtoms === 0n
              ? 10_000
              : 0;
        const collatUsd = Number(liveAttr) / 1e6;
        const effectiveLeverageX =
          perpNotionalUsd !== null && collatUsd > 0 ? perpNotionalUsd / collatUsd : null;

        return {
          ...s,
          attributableRemainingCollateralAtomic: liveAttr,
          realizedPerpPnlAtomic: walletState
            ? this.computeRealizedPerpPnl(s, currentTraderCollateral)
            : s.realizedPerpPnlAtomic,
          liveMonitoring: {
            markPriceUsd: midUsd,
            spotMarkValueUsd: spotUsd,
            perpAbsNotionalUsd: perpNotionalUsd,
            hedgeRatioBps,
            effectiveLeverageX,
            unrelatedVenueCollateralAtomic: s.unrelatedVenueCollateralBeforeAtomic,
            attributableStrategyCollateralAtomic: liveAttr,
            marginStatusNote:
              'INCOMPLETE_VENUE_METADATA_CONSERVATIVE_BUFFER: Local Phoenix fixture omits explicit maintenance margin schedule; conservative 50% free-collateral alert buffer applied.',
          },
        };
      });
    const withdrawals = this.coordinator.listWithdrawals(userAddress);

    const enrichedOps = ops.map((op) => ({
      ...op,
      uiLabel: projectUiLabel(op),
      receipts: this.coordinator.listReceipts(op.operationId),
      permittedRecoveryActions: this.computePermittedRecoveryActions(op),
    }));

    return serializeBigInts({
      environment: {
        mode: 'LOCAL_SURFPOOL',
        rpcUrl: this.transport.rpcUrl,
        capabilityStatus: 'SIMULATED',
        deployedDevnetP0P2Status: 'BLOCKED',
        notice:
          'LOCAL TEST ENVIRONMENT · SURFPOOL MAINNET-FORK (127.0.0.1:8899) · FIXTURE ASSETS ONLY — NOT REAL FUNDS',
        mints: {
          nativeSol: WSOL_MINT,
          jupiterUsdc: MAINNET_USDC_MINT,
          phoenixFakeUsdc: PHOENIX_FAKE_USDC_MINT,
        },
      },
      authSession: authSession ?? { authenticated: false, address: null },
      currentSlot: currentSlot.toString(),
      phoenixMarket: marketSnap ? this.serializeMarket(marketSnap) : null,
      wallet: walletState
        ? {
            address: userAddress,
            solBalanceLamports: walletState.solBalanceLamports,
            mainnetUsdcBalanceAtomic: walletState.mainnetUsdcBalanceAtomic,
            reservedQuoteAtomic: this.service.getReservedQuote(userAddress!),
            authoritativeAccount: walletState.account,
            phoenixTrader: walletState.phoenixTrader,
          }
        : null,
      strategies: strats,
      operations: enrichedOps,
      withdrawals: withdrawals.map((w) => ({
        ...w,
        projection: projectWithdrawalStatus(w),
      })),
    });
  }

  private computePermittedRecoveryActions(op: OperationRecord): string[] {
    if (this.hasUncertainInflightLeg(op) || op.txLifecycle === 'UNKNOWN') {
      return ['RECONCILE_INFLIGHT_OPERATION'];
    }
    if (
      op.operationType === 'ENTER_PAIR' &&
      op.hasUnresolvedEffects &&
      op.spotTxLifecycle === 'CONFIRMED' &&
      (op.perpTxLifecycle === 'NOT_SUBMITTED' ||
        op.perpTxLifecycle === 'FAILED' ||
        op.perpTxLifecycle === 'EXPIRED')
    ) {
      return ['UNWIND_ATTRIBUTED_SPOT_SOL', 'EXECUTE_REMAINING_PERP_SHORT'];
    }
    if (
      op.operationType === 'EXIT_PAIR' &&
      op.hasUnresolvedEffects &&
      op.perpTxLifecycle === 'CONFIRMED' &&
      (op.spotTxLifecycle === 'NOT_SUBMITTED' ||
        op.spotTxLifecycle === 'FAILED' ||
        op.spotTxLifecycle === 'EXPIRED')
    ) {
      return ['SELL_REMAINING_ATTRIBUTED_SPOT_SOL'];
    }
    return [];
  }

  async previewStrategyPlan(params: {
    userAddress: string;
    spotUsdcAtomic: bigint;
    perpCollateralFakeUsdcAtomic: bigint;
    slippageBps: bigint;
    scenarioFundingBps: bigint;
    userInstructionText: string;
    userPaused?: boolean;
  }): Promise<TradePreviewResult> {
    const synced = await this.syncAuthoritativeAccount(params.userAddress);
    const market = await this.phoenix.readLiveSolMarketSnapshot();
    const quote = await this.jupiter.fetchQuoteAndInstructions({
      intent: 'ENTRY_BUY_SOL',
      taker: address(params.userAddress),
      inputMint: MAINNET_USDC_MINT,
      outputMint: WSOL_MINT,
      amountAtomic: params.spotUsdcAtomic,
      slippageBps: Number(params.slippageBps),
    });

    this.quoteCache.set(quote.quoteId, {
      quote,
      userAddress: params.userAddress,
      intent: 'ENTRY_BUY_SOL',
      createdAtMs: quote.quotedAtMs,
    });

    const sizing = sizePerpShortFromSpotLamports(quote.expectedOutAmountAtomic);
    const reserved = this.service.getReservedQuote(params.userAddress);
    const unreserved =
      synced.account.availableFreeQuoteAtomic > reserved
        ? synced.account.availableFreeQuoteAtomic - reserved
        : 0n;

    const conflictingStrategy = this.findActiveStrategyConflict(params.userAddress);
    const hasSufficientSolReserve =
      synced.solBalanceLamports >= REQUIRED_LOCAL_SOL_RESERVE_LAMPORTS;
    const impliedSpotPriceUsd =
      quote.expectedOutAmountAtomic > 0n
        ? (Number(params.spotUsdcAtomic) / 1e6) / (Number(quote.expectedOutAmountAtomic) / 1e9)
        : null;
    const spotPerpBasisBps =
      impliedSpotPriceUsd !== null && market.bestBidUsd !== null && impliedSpotPriceUsd > 0
        ? Math.round(((market.bestBidUsd - impliedSpotPriceUsd) / impliedSpotPriceUsd) * 10_000)
        : null;
    const phoenixTakerFeeBps = Math.round(market.defaultTakerFeeMicro / 100);

    // Preview via Service check (dry decision without allocating operation)
    const dryProj = this.service.submitAction({
      clientKey: `dry_preview_${quote.quoteId}`,
      authenticatedActorId: params.userAddress,
      ownerId: params.userAddress,
      routeId: 'unregistered_dry_preview',
      canonicalPayloadHash: 'dry',
      operationType: 'ENTER_PAIR',
      decisionInput: {
        accountId: params.userAddress,
        accountRevision: synced.account.accountRevision,
        productMode: 'TRADE',
        controlMode: 'MANUAL',
        operationType: 'ENTER_PAIR',
        environment: 'LOCAL_SURFPOOL',
        routeId: LOCAL_SURFPOOL_ROUTE_ID,
        dataFreshness: 'CURRENT',
        authorityState: synced.account.authorityState,
        automationState: params.userPaused ? 'PAUSED_OWNER' : 'ENABLED',
        policy: synced.account.policy,
        requestedNotionalQuoteAtomic: params.spotUsdcAtomic,
        availableFreeQuoteAtomic: unreserved,
        expectedFundingBps: params.scenarioFundingBps,
        requestedSlippageBps: params.slippageBps,
        userInstructionText: params.userInstructionText,
        userPaused: Boolean(params.userPaused),
        nowMs: Date.now(),
        quoteId: quote.quoteId,
        quoteExpiresAtMs: quote.expiresAtMs,
      },
    });

    const extraBlockReasons: string[] = [...dryProj.decision.reasonCodes];
    let previewStatus = dryProj.decision.status;
    if (conflictingStrategy) {
      previewStatus = 'BLOCKED';
      extraBlockReasons.push('ACTIVE_STRATEGY_ISOLATION_REQUIRED');
    }
    if (!hasSufficientSolReserve) {
      previewStatus = 'BLOCKED';
      extraBlockReasons.push('INSUFFICIENT_NATIVE_SOL_FEE_RESERVE');
    }
    if (params.perpCollateralFakeUsdcAtomic > synced.phoenixTrader.fakeUsdcWalletBalance) {
      previewStatus = 'BLOCKED';
      extraBlockReasons.push('INSUFFICIENT_PHOENIX_FAKE_USDC');
    }

    return {
      quoteId: quote.quoteId,
      expiresAtMs: quote.expiresAtMs,
      spotInUsdcAtomic: params.spotUsdcAtomic.toString(),
      expectedSpotOutSolLamports: quote.expectedOutAmountAtomic.toString(),
      sizedShortBaseLots: sizing.shortBaseLots.toString(),
      sizedShortBaseUnits: sizing.baseUnitsDecimal,
      hedgedBaseAtoms: sizing.hedgedBaseAtoms.toString(),
      residualBaseAtoms: sizing.unhedgedSpotResidualAtoms.toString(),
      perpCollateralDepositFakeUsdcAtomic: params.perpCollateralFakeUsdcAtomic.toString(),
      slippageBps: params.slippageBps.toString(),
      phoenixMarket: this.serializeMarket(market),
      capitalAllocation: {
        spotUsdcAtomic: params.spotUsdcAtomic.toString(),
        plannedPerpFakeUsdcAtomic: params.perpCollateralFakeUsdcAtomic.toString(),
        walletUsdcAvailableAtomic: synced.mainnetUsdcBalanceAtomic.toString(),
        walletFakeUsdcAvailableAtomic: synced.phoenixTrader.fakeUsdcWalletBalance.toString(),
        walletSolBalanceLamports: synced.solBalanceLamports.toString(),
        requiredSolReserveLamports: REQUIRED_LOCAL_SOL_RESERVE_LAMPORTS.toString(),
        hasSufficientSolReserve,
        hasActiveConflictingStrategy: Boolean(conflictingStrategy),
        activeConflictingStrategyId: conflictingStrategy?.strategyId ?? null,
      },
      costAndFundingEstimates: {
        estimatedNetworkFeeLamports: '300000',
        temporaryWsolAtaRentLamports: '2039280',
        phoenixTakerFeeBps,
        impliedSpotPriceUsd,
        phoenixBestBidUsd: market.bestBidUsd,
        spotPerpBasisBps,
        settledFundingRateStatus: 'UNAVAILABLE_IN_LOCAL_PHOENIX_FIXTURE',
        marginScheduleStatus: 'INCOMPLETE_VENUE_METADATA_CONSERVATIVE_BUFFER',
      },
      fundingInputLabel: `USER SCENARIO INPUT ONLY (${params.scenarioFundingBps.toString()} bps) — Local Phoenix fixture has NO live settled funding rate`,
      fundingCompleteness: 'INCOMPLETE_LOCAL_FIXTURE',
      projectionPreview: {
        status: previewStatus,
        reasonCodes: extraBlockReasons,
        decisionHash: dryProj.decision.inputConstraintHash,
        accountRevision: dryProj.decision.accountRevision,
        policyVersion: dryProj.decision.policyVersion,
      },
      riskDisclosure:
        `Basis risk, spot/perp price divergence (Jupiter DEX vs local Phoenix orderbook), unavoidable 0.01 SOL lot rounding residual (${sizing.unhedgedSpotResidualAtoms.toString()} lamports), and 150-slot Phoenix withdrawal cooldown apply.`,
    };
  }

  async authorizeOperation(params: {
    userAddress: string;
    clientKey: string;
    operationType: 'ENTER_PAIR' | 'EXIT_PAIR' | 'WITHDRAW';
    requestedNotionalQuoteAtomic: bigint;
    expectedFundingBps: bigint;
    requestedSlippageBps: bigint;
    userInstructionText: string;
    quoteId?: string;
    quoteExpiresAtMs?: number;
    strategyId?: string;
    perpDepositFakeUsdcAtomic?: bigint;
    closeBaseLots?: bigint;
    withdrawMode?: 'EXACT_NET' | 'ALL';
    userPaused?: boolean;
  }): Promise<OperationProjection> {
    const synced = await this.syncAuthoritativeAccount(params.userAddress);

    // Check cross-account strategy isolation / ownership up front
    let targetStrat: PersistedStrategyRecord | undefined;
    if (params.strategyId) {
      targetStrat = this.strategies.get(params.strategyId);
      if (targetStrat && (targetStrat.ownerId !== params.userAddress || targetStrat.accountId !== params.userAddress)) {
        throw new DomainConflictError(
          'CROSS_ACCOUNT_STRATEGY_FORBIDDEN',
          `Strategy ${params.strategyId} does not belong to authenticated wallet ${params.userAddress}`,
        );
      }
      if ((params.operationType === 'EXIT_PAIR' || params.operationType === 'WITHDRAW') && !targetStrat) {
        throw new DomainConflictError('UNKNOWN_STRATEGY', `Unknown strategy ${params.strategyId}`);
      }
    } else if (params.operationType === 'EXIT_PAIR' || params.operationType === 'WITHDRAW') {
      throw new DomainConflictError(
        'STRATEGY_ID_REQUIRED',
        `${params.operationType} requires an explicit owned strategyId`,
      );
    }

    const idemKey = `${params.userAddress}:${params.userAddress}:${params.operationType}:${params.clientKey}`;
    const existingByClient = this.coordinator
      .listOperations(params.userAddress)
      .find((o) => o.idempotencyKey === idemKey);

    if (params.operationType === 'ENTER_PAIR' && !existingByClient) {
      const conflict = this.findActiveStrategyConflict(params.userAddress);
      if (conflict) {
        throw new DomainConflictError(
          'ACTIVE_STRATEGY_ISOLATION_REQUIRED',
          `Single-strategy trader account isolation active: close and withdraw ${conflict.strategyId} (${conflict.lifecycle}) before opening another strategy.`,
        );
      }
      if (params.quoteId) {
        const cached = this.quoteCache.get(params.quoteId);
        if (!cached) {
          throw new DomainConflictError(
            'QUOTE_NOT_FOUND',
            `Quote ${params.quoteId} missing or expired from session cache`,
          );
        }
        if (cached.userAddress !== params.userAddress) {
          throw new DomainConflictError('QUOTE_OWNER_MISMATCH', 'Quote bound to different wallet address');
        }
        if (cached.quote.inAmountAtomic !== params.requestedNotionalQuoteAtomic) {
          throw new DomainConflictError(
            'QUOTE_AMOUNT_MISMATCH',
            `Requested notional ${params.requestedNotionalQuoteAtomic.toString()} does not match quoted amount ${cached.quote.inAmountAtomic.toString()}`,
          );
        }
      }
    }

    let targetCloseBaseLots: bigint | undefined;
    let targetCloseSpotAtoms: bigint | undefined;
    let requestedWithdrawMode: 'EXACT_NET' | 'ALL' | undefined;
    let availableForOp = synced.account.availableFreeQuoteAtomic;

    if (params.operationType === 'EXIT_PAIR' && targetStrat) {
      if (targetStrat.lifecycle !== 'OPEN') {
        throw new DomainConflictError(
          'STRATEGY_NOT_OPEN',
          `Cannot authorize EXIT_PAIR when strategy ${targetStrat.strategyId} is ${targetStrat.lifecycle}`,
        );
      }
      const absShortLots =
        targetStrat.signedPerpBaseLots < 0n ? -targetStrat.signedPerpBaseLots : 0n;
      if (absShortLots <= 0n || targetStrat.attributedSpotAtoms <= 0n) {
        throw new DomainConflictError(
          'NO_OPEN_POSITION_TO_CLOSE',
          `Strategy ${targetStrat.strategyId} has no open short lots/spot SOL to close`,
        );
      }
      const requestedLots = params.closeBaseLots ?? absShortLots;
      if (requestedLots <= 0n || requestedLots > absShortLots) {
        throw new DomainConflictError(
          'INVALID_CLOSE_LOTS',
          `Requested close lots ${requestedLots.toString()} must be between 1 and ${absShortLots.toString()}`,
        );
      }
      targetCloseBaseLots = requestedLots;
      targetCloseSpotAtoms =
        requestedLots === absShortLots
          ? targetStrat.attributedSpotAtoms
          : (targetStrat.attributedSpotAtoms * requestedLots) / absShortLots;
    }

    if (params.operationType === 'WITHDRAW' && targetStrat) {
      const attributable = this.computeAttributableStrategyCollateral(
        targetStrat,
        synced.phoenixTrader.quoteLotCollateral,
      );
      if (targetStrat.signedPerpBaseLots !== 0n) {
        const market = await this.phoenix.readLiveSolMarketSnapshot();
        const midUsd = market.midUsd ?? 150;
        const absAtoms =
          targetStrat.signedPerpBaseAtoms < 0n
            ? -targetStrat.signedPerpBaseAtoms
            : targetStrat.signedPerpBaseAtoms;
        const minConservativeMargin = BigInt(
          Math.ceil((Number(absAtoms) / 1e9) * midUsd * 1.25 * 1_000_000),
        );
        const remainingAfterWithdraw =
          attributable > params.requestedNotionalQuoteAtomic
            ? attributable - params.requestedNotionalQuoteAtomic
            : 0n;
        if (remainingAfterWithdraw < minConservativeMargin) {
          throw new DomainConflictError(
            'ESSENTIAL_MARGIN_REQUIRED_FOR_OPEN_SHORT',
            `Partial withdrawal would leave ${remainingAfterWithdraw.toString()} below conservative open-short margin requirement ${minConservativeMargin.toString()}`,
          );
        }
      }
      if (
        params.requestedNotionalQuoteAtomic <= 0n ||
        params.requestedNotionalQuoteAtomic > attributable
      ) {
        throw new DomainConflictError(
          'EXCEEDS_ATTRIBUTABLE_STRATEGY_COLLATERAL',
          `Requested withdrawal ${params.requestedNotionalQuoteAtomic.toString()} exceeds attributable strategy collateral ${attributable.toString()} (unrelated collateral protected: ${targetStrat.unrelatedVenueCollateralBeforeAtomic.toString()})`,
        );
      }
      availableForOp = attributable;
      requestedWithdrawMode =
        params.withdrawMode ??
        (params.requestedNotionalQuoteAtomic < attributable ? 'EXACT_NET' : 'ALL');
      this.service.setAuthoritativeAccountState(params.userAddress, {
        ...synced.account,
        withdrawableCollateralAtomic: attributable,
      });
    }

    const cachedQuote = params.quoteId ? this.quoteCache.get(params.quoteId) : undefined;
    const effectiveExpiry = cachedQuote?.quote.expiresAtMs ?? params.quoteExpiresAtMs;
    const payloadHash = createHash('sha256')
      .update(
        JSON.stringify({
          userAddress: params.userAddress,
          operationType: params.operationType,
          requestedNotionalQuoteAtomic: params.requestedNotionalQuoteAtomic.toString(),
          expectedFundingBps: params.expectedFundingBps.toString(),
          requestedSlippageBps: params.requestedSlippageBps.toString(),
          userInstructionText: params.userInstructionText,
          quoteId: params.quoteId ?? '',
          strategyId: params.strategyId ?? '',
          targetCloseBaseLots: targetCloseBaseLots?.toString() ?? '',
          requestedWithdrawMode: requestedWithdrawMode ?? '',
        }),
      )
      .digest('hex');

    const proj = this.service.submitAction({
      clientKey: params.clientKey,
      authenticatedActorId: params.userAddress,
      ownerId: params.userAddress,
      strategyId: params.strategyId,
      routeId: LOCAL_SURFPOOL_ROUTE_ID,
      canonicalPayloadHash: payloadHash,
      operationType: params.operationType,
      targetCloseBaseLots,
      targetCloseSpotAtoms,
      requestedWithdrawMode,
      decisionInput: {
        accountId: params.userAddress,
        accountRevision: synced.account.accountRevision,
        productMode: 'TRADE',
        controlMode: 'MANUAL',
        operationType: params.operationType,
        environment: 'LOCAL_SURFPOOL',
        routeId: LOCAL_SURFPOOL_ROUTE_ID,
        dataFreshness: 'CURRENT',
        authorityState: synced.account.authorityState,
        automationState: params.userPaused ? 'PAUSED_OWNER' : 'ENABLED',
        policy: synced.account.policy,
        requestedNotionalQuoteAtomic: params.requestedNotionalQuoteAtomic,
        availableFreeQuoteAtomic: availableForOp,
        expectedFundingBps: params.expectedFundingBps,
        requestedSlippageBps: params.requestedSlippageBps,
        userInstructionText: params.userInstructionText,
        userPaused: Boolean(params.userPaused),
        nowMs: Date.now(),
        quoteId: params.quoteId,
        quoteExpiresAtMs: effectiveExpiry,
      },
    });

    if (proj.businessStatus === 'ALLOW' && proj.operation && params.operationType === 'ENTER_PAIR') {
      const stratId = params.strategyId ?? `strat_${proj.operation.operationId}`;
      if (!proj.operation.strategyId) {
        (proj.operation as { strategyId?: string }).strategyId = stratId;
        this.store.saveOperation(proj.operation);
      }
      const existing = this.strategies.get(stratId);
      if (!existing) {
        this.saveStrategy({
          strategyId: stratId,
          accountId: params.userAddress,
          ownerId: params.userAddress,
          traderAccount: synced.phoenixTrader.traderAccount,
          enterOperationId: proj.operation.operationId,
          spotMint: MAINNET_USDC_MINT,
          baseMint: WSOL_MINT,
          perpCollateralMint: PHOENIX_FAKE_USDC_MINT,
          lifecycle: 'ENTERING',
          openingSpotUsdcAtomic: params.requestedNotionalQuoteAtomic,
          plannedPerpCollateralAtomic: params.perpDepositFakeUsdcAtomic ?? 0n,
          contributedPerpCollateralAtomic: 0n,
          perpDepositFakeUsdcAtomic: 0n,
          unrelatedVenueCollateralBeforeAtomic: synced.phoenixTrader.quoteLotCollateral,
          withdrawnStrategyCollateralAtomic: 0n,
          attributableRemainingCollateralAtomic: 0n,
          realizedPerpPnlAtomic: 0n,
          attributedSpotAtoms: 0n,
          signedPerpBaseLots: 0n,
          signedPerpBaseAtoms: 0n,
          residualBaseAtoms: 0n,
          hedgePolicyState: 'UNKNOWN',
          marginPolicyState: 'UNKNOWN',
          venueCollateralBeforeAtomic: synced.phoenixTrader.quoteLotCollateral,
          venueCollateralAfterAtomic: synced.phoenixTrader.quoteLotCollateral,
          spotEntryUsdcDeltaAtomic: 0n,
          spotExitUsdcDeltaAtomic: 0n,
          spotFeesLamports: 0n,
          perpFeesLamports: 0n,
          withdrawalFeesLamports: 0n,
          fundingSettledAtomic: null,
          fundingCompleteness: 'INCOMPLETE_LOCAL_FIXTURE',
          userInstructionText: params.userInstructionText,
          updatedAtMs: Date.now(),
        });
      }
    } else if (
      proj.businessStatus === 'ALLOW' &&
      proj.operation &&
      params.operationType === 'EXIT_PAIR' &&
      params.strategyId
    ) {
      const strat = this.strategies.get(params.strategyId);
      if (strat) {
        this.saveStrategy({
          ...strat,
          exitOperationId: proj.operation.operationId,
          lifecycle: 'EXITING',
          updatedAtMs: Date.now(),
        });
      }
    }

    return proj;
  }

  /**
   * Prepare UNSIGNED transaction wire bytes for browser-wallet signing (feePayer = userAddress).
   * Persists compiled messageBytes AND strict PreparedActionBinding in SQLite before returning bytes.
   */
  async prepareLegTransaction(params: {
    operationId: string;
    leg: 'deposit' | 'spot' | 'perp' | 'recovery_spot' | 'withdraw';
    userAddress: string;
    depositAmountFakeUsdcAtomic?: bigint;
    withdrawAmountFakeUsdcAtomic?: bigint;
    strategyId?: string;
    slippageBps?: number;
  }) {
    const op = this.service.revalidateBeforeExecution(params.operationId, {
      authenticatedActorId: params.userAddress,
      nowMs: Date.now(),
      skipQuoteExpiryCheck:
        params.leg === 'recovery_spot' || params.leg === 'withdraw' || params.leg === 'deposit',
    });

    if (this.hasUncertainInflightLeg(op) || op.txLifecycle === 'UNKNOWN') {
      throw new DomainConflictError(
        'RECONCILIATION_REQUIRED_BEFORE_RECOVERY',
        `Operation ${op.operationId} has an in-flight or unknown transaction leg; reconcile on-chain state first.`,
      );
    }

    // Bind allowed leg action strictly to operationType
    const allowedLegsByOpType: Record<OperationRecord['operationType'], readonly string[]> = {
      ENTER_PAIR: ['deposit', 'spot', 'perp', 'recovery_spot'],
      EXIT_PAIR: ['perp', 'spot'],
      WITHDRAW: ['withdraw'],
    };
    if (!allowedLegsByOpType[op.operationType].includes(params.leg)) {
      throw new DomainConflictError(
        'UNAUTHORIZED_ACTION_FOR_OPERATION',
        `Leg "${params.leg}" is not permitted for operation type ${op.operationType}`,
      );
    }

    if (params.leg === 'recovery_spot') {
      const perpSafeToUnwind =
        op.perpTxLifecycle === 'NOT_SUBMITTED' ||
        op.perpTxLifecycle === 'FAILED' ||
        op.perpTxLifecycle === 'EXPIRED';
      if (!(op.spotTxLifecycle === 'CONFIRMED' && perpSafeToUnwind)) {
        throw new DomainConflictError(
          'RECOVERY_UNWIND_NOT_PERMITTED',
          `Cannot unwind spot SOL while spot=${op.spotTxLifecycle}, perp=${op.perpTxLifecycle}`,
        );
      }
    }

    // Bind strategy strictly to op & authenticated owner
    let strat = params.strategyId
      ? this.strategies.get(params.strategyId)
      : op.strategyId
        ? this.strategies.get(op.strategyId)
        : this.findStrategyByOp(op.operationId);

    if (params.strategyId) {
      if (!strat) {
        throw new DomainConflictError('UNKNOWN_STRATEGY', `Unknown strategy ${params.strategyId}`);
      }
      if (strat.ownerId !== params.userAddress || strat.accountId !== params.userAddress) {
        throw new DomainConflictError(
          'CROSS_ACCOUNT_STRATEGY_FORBIDDEN',
          `Strategy ${params.strategyId} belongs to another owner`,
        );
      }
      if (op.strategyId && op.strategyId !== strat.strategyId) {
        throw new DomainConflictError(
          'STRATEGY_BINDING_MISMATCH',
          `Operation ${op.operationId} is bound to strategy ${op.strategyId}, not ${strat.strategyId}`,
        );
      }
    } else if (op.strategyId && !strat) {
      strat = this.strategies.get(op.strategyId);
    }

    const persistPreparedBinding = (binding: PreparedActionBinding) => {
      this.service.recordPreparedLegMessage(op.operationId, params.leg, binding.messageBytesB64);
      this.store.savePreparedActionBinding(binding);
    };

    if (params.leg === 'deposit') {
      const amt = params.depositAmountFakeUsdcAtomic ?? 0n;
      if (amt <= 0n) {
        throw new DomainConflictError('INVALID_DEPOSIT', 'Deposit amount must be positive');
      }
      if (
        strat &&
        strat.plannedPerpCollateralAtomic > 0n &&
        strat.contributedPerpCollateralAtomic + amt > strat.plannedPerpCollateralAtomic
      ) {
        throw new DomainConflictError(
          'EXCEEDS_PLANNED_COLLATERAL_DEPOSIT',
          `Deposit ${(strat.contributedPerpCollateralAtomic + amt).toString()} exceeds planned collateral ${strat.plannedPerpCollateralAtomic.toString()}`,
        );
      }
      const prep = await this.phoenix.prepareUnsignedDepositCollateral({
        userAddress: params.userAddress,
        amountAtoms: amt,
      });
      persistPreparedBinding({
        operationId: op.operationId,
        leg: 'deposit',
        ownerId: op.ownerId,
        accountId: op.accountId,
        strategyId: strat?.strategyId,
        environment: op.environment,
        operationType: op.operationType,
        actionType: 'PHOENIX_DEPOSIT_COLLATERAL',
        boundAmountAtomic: amt,
        assetMint: PHOENIX_FAKE_USDC_MINT,
        maxSlippageBps: op.maxSlippageBps,
        policyVersion: op.policyVersion,
        accountRevision: op.accountRevision,
        messageBytesB64: prep.messageBytesB64,
        blockhash: prep.blockhash,
        lastValidBlockHeight: prep.lastValidBlockHeight,
        preparedAtMs: Date.now(),
      });
      return {
        operationId: op.operationId,
        leg: params.leg,
        strategyId: strat?.strategyId,
        unsignedTxBase64: prep.wireBase64,
        messageBytesB64: prep.messageBytesB64,
        feePayer: prep.feePayer,
        requiredSigners: prep.requiredSigners,
        summary: {
          action: 'PHOENIX_DEPOSIT_COLLATERAL',
          assetMint: PHOENIX_FAKE_USDC_MINT,
          amountAtomic: amt.toString(),
        },
      };
    }

    if (params.leg === 'spot') {
      if (op.operationType === 'ENTER_PAIR') {
        let quote = op.quoteId ? this.quoteCache.get(op.quoteId)?.quote : undefined;
        if (!quote || Date.now() >= quote.expiresAtMs - 3_000) {
          quote = await this.jupiter.fetchQuoteAndInstructions({
            intent: 'ENTRY_BUY_SOL',
            taker: address(params.userAddress),
            inputMint: MAINNET_USDC_MINT,
            outputMint: WSOL_MINT,
            amountAtomic: op.reservedQuoteAtomic,
            slippageBps: params.slippageBps ?? Number(op.maxSlippageBps ?? 150n),
          });
          this.quoteCache.set(quote.quoteId, {
            quote,
            userAddress: params.userAddress,
            intent: 'ENTRY_BUY_SOL',
            createdAtMs: quote.quotedAtMs,
          });
        }
        if (quote.inAmountAtomic !== op.reservedQuoteAtomic) {
          throw new DomainConflictError(
            'QUOTE_AMOUNT_MISMATCH',
            `Quote amount ${quote.inAmountAtomic.toString()} differs from authorized operation notional ${op.reservedQuoteAtomic.toString()}`,
          );
        }
        const prep = await this.jupiter.prepareUnsignedSwap(params.userAddress, quote);
        persistPreparedBinding({
          operationId: op.operationId,
          leg: 'spot',
          ownerId: op.ownerId,
          accountId: op.accountId,
          strategyId: strat?.strategyId,
          environment: op.environment,
          operationType: op.operationType,
          actionType: 'JUPITER_ENTRY_BUY_SOL',
          boundAmountAtomic: quote.inAmountAtomic,
          assetMint: MAINNET_USDC_MINT,
          quoteId: quote.quoteId,
          quoteExpiresAtMs: quote.expiresAtMs,
          maxSlippageBps: op.maxSlippageBps,
          policyVersion: op.policyVersion,
          accountRevision: op.accountRevision,
          messageBytesB64: prep.messageBytesB64,
          blockhash: prep.blockhash,
          lastValidBlockHeight: prep.lastValidBlockHeight,
          preparedAtMs: Date.now(),
        });
        return {
          operationId: op.operationId,
          leg: params.leg,
          strategyId: strat?.strategyId,
          quoteId: quote.quoteId,
          unsignedTxBase64: prep.wireBase64,
          messageBytesB64: prep.messageBytesB64,
          feePayer: prep.feePayer,
          requiredSigners: prep.requiredSigners,
          summary: {
            action: 'JUPITER_ENTRY_BUY_SOL',
            inputMint: MAINNET_USDC_MINT,
            outputMint: WSOL_MINT,
            inAmountAtomic: quote.inAmountAtomic.toString(),
            expectedOutSolLamports: quote.expectedOutAmountAtomic.toString(),
          },
        };
      }

      // EXIT_PAIR: sell proportional or full attributed spot inventory from strategy
      if (!strat || strat.attributedSpotAtoms <= 0n) {
        throw new DomainConflictError(
          'NO_ATTRIBUTED_SPOT_INVENTORY',
          'No attributed spot SOL available to exit',
        );
      }
      const sellSpotLamports =
        op.targetCloseSpotAtoms !== undefined && op.targetCloseSpotAtoms > 0n
          ? op.targetCloseSpotAtoms <= strat.attributedSpotAtoms
            ? op.targetCloseSpotAtoms
            : strat.attributedSpotAtoms
          : strat.attributedSpotAtoms;
      const quote = await this.jupiter.fetchQuoteAndInstructions({
        intent: 'EXIT_SELL_SOL',
        taker: address(params.userAddress),
        inputMint: WSOL_MINT,
        outputMint: MAINNET_USDC_MINT,
        amountAtomic: sellSpotLamports,
        slippageBps: params.slippageBps ?? Number(op.maxSlippageBps ?? 150n),
      });
      this.quoteCache.set(quote.quoteId, {
        quote,
        userAddress: params.userAddress,
        intent: 'EXIT_SELL_SOL',
        createdAtMs: quote.quotedAtMs,
      });
      const prep = await this.jupiter.prepareUnsignedSwap(params.userAddress, quote);
      persistPreparedBinding({
        operationId: op.operationId,
        leg: 'spot',
        ownerId: op.ownerId,
        accountId: op.accountId,
        strategyId: strat.strategyId,
        environment: op.environment,
        operationType: op.operationType,
        actionType: 'JUPITER_EXIT_SELL_ATTRIBUTED_SOL',
        boundAmountAtomic: sellSpotLamports,
        assetMint: WSOL_MINT,
        quoteId: quote.quoteId,
        quoteExpiresAtMs: quote.expiresAtMs,
        maxSlippageBps: op.maxSlippageBps,
        policyVersion: op.policyVersion,
        accountRevision: op.accountRevision,
        messageBytesB64: prep.messageBytesB64,
        blockhash: prep.blockhash,
        lastValidBlockHeight: prep.lastValidBlockHeight,
        preparedAtMs: Date.now(),
      });
      return {
        operationId: op.operationId,
        leg: params.leg,
        strategyId: strat.strategyId,
        quoteId: quote.quoteId,
        unsignedTxBase64: prep.wireBase64,
        messageBytesB64: prep.messageBytesB64,
        feePayer: prep.feePayer,
        requiredSigners: prep.requiredSigners,
        summary: {
          action: 'JUPITER_EXIT_SELL_ATTRIBUTED_SOL',
          inputMint: WSOL_MINT,
          outputMint: MAINNET_USDC_MINT,
          inAmountSolLamports: quote.inAmountAtomic.toString(),
          expectedOutUsdcAtomic: quote.expectedOutAmountAtomic.toString(),
        },
      };
    }

    if (params.leg === 'perp') {
      const mkt = await this.phoenix.readLiveSolMarketSnapshot();
      if (op.operationType === 'ENTER_PAIR') {
        const attributedSol = op.reconciledSpotAtoms ?? 0n;
        if (attributedSol < PHOENIX_SOL_LOT_SIZE_ATOMS) {
          throw new DomainConflictError(
            'SPOT_FILL_REQUIRED_FOR_PERP',
            `Verified spot SOL (${attributedSol.toString()} lamports) is missing or below 0.01 SOL lot minimum`,
          );
        }
        const sizing = sizePerpShortFromSpotLamports(attributedSol);
        const priceLimitUsd = String(
          Math.max(10, Math.floor((mkt.bestBidUsd ?? 140) * 0.85)),
        );
        const prep = await this.phoenix.prepareUnsignedSolMarketOrder({
          userAddress: params.userAddress,
          side: 'SHORT',
          baseUnits: sizing.baseUnitsDecimal,
          priceLimitUsd,
          reduceOnly: false,
        });
        persistPreparedBinding({
          operationId: op.operationId,
          leg: 'perp',
          ownerId: op.ownerId,
          accountId: op.accountId,
          strategyId: strat?.strategyId,
          environment: op.environment,
          operationType: op.operationType,
          actionType: 'PHOENIX_PERP_SHORT_FROM_ACTUAL_SPOT',
          boundAmountAtomic: sizing.shortBaseLots,
          assetMint: WSOL_MINT,
          maxSlippageBps: op.maxSlippageBps,
          policyVersion: op.policyVersion,
          accountRevision: op.accountRevision,
          messageBytesB64: prep.messageBytesB64,
          blockhash: prep.blockhash,
          lastValidBlockHeight: prep.lastValidBlockHeight,
          preparedAtMs: Date.now(),
        });
        return {
          operationId: op.operationId,
          leg: params.leg,
          strategyId: strat?.strategyId,
          unsignedTxBase64: prep.wireBase64,
          messageBytesB64: prep.messageBytesB64,
          feePayer: prep.feePayer,
          requiredSigners: prep.requiredSigners,
          summary: {
            action: 'PHOENIX_PERP_SHORT_FROM_ACTUAL_SPOT',
            side: 'SHORT',
            baseUnits: sizing.baseUnitsDecimal,
            shortBaseLots: sizing.shortBaseLots.toString(),
            priceLimitUsd,
            reduceOnly: false,
          },
        };
      }

      // EXIT_PAIR: ReduceOnly partial or full close
      const traderInfo = await this.phoenix.resolveUserTraderInfo(params.userAddress);
      if (traderInfo.signedBaseLots >= 0n) {
        throw new DomainConflictError(
          'NO_SHORT_POSITION_TO_REDUCE',
          `Expected negative short base lots for reduceOnly exit, got ${traderInfo.signedBaseLots.toString()}`,
        );
      }
      const absLots = -traderInfo.signedBaseLots;
      const closeLots =
        op.targetCloseBaseLots !== undefined && op.targetCloseBaseLots > 0n
          ? op.targetCloseBaseLots <= absLots
            ? op.targetCloseBaseLots
            : absLots
          : absLots;
      const baseUnits = formatPhoenixBaseUnitsFromLots(closeLots);
      const priceLimitUsd = String(Math.ceil((mkt.bestAskUsd ?? 160) * 1.15));
      const prep = await this.phoenix.prepareUnsignedSolMarketOrder({
        userAddress: params.userAddress,
        side: 'LONG',
        baseUnits,
        priceLimitUsd,
        reduceOnly: true,
      });
      persistPreparedBinding({
        operationId: op.operationId,
        leg: 'perp',
        ownerId: op.ownerId,
        accountId: op.accountId,
        strategyId: strat?.strategyId,
        environment: op.environment,
        operationType: op.operationType,
        actionType: 'PHOENIX_REDUCE_ONLY_CLOSE_SHORT',
        boundAmountAtomic: closeLots,
        assetMint: WSOL_MINT,
        maxSlippageBps: op.maxSlippageBps,
        policyVersion: op.policyVersion,
        accountRevision: op.accountRevision,
        messageBytesB64: prep.messageBytesB64,
        blockhash: prep.blockhash,
        lastValidBlockHeight: prep.lastValidBlockHeight,
        preparedAtMs: Date.now(),
      });
      return {
        operationId: op.operationId,
        leg: params.leg,
        strategyId: strat?.strategyId,
        unsignedTxBase64: prep.wireBase64,
        messageBytesB64: prep.messageBytesB64,
        feePayer: prep.feePayer,
        requiredSigners: prep.requiredSigners,
        summary: {
          action: 'PHOENIX_REDUCE_ONLY_CLOSE_SHORT',
          side: 'LONG',
          baseUnits,
          closeLots: closeLots.toString(),
          priceLimitUsd,
          reduceOnly: true,
        },
      };
    }

    if (params.leg === 'recovery_spot') {
      const recoverLamports = op.reconciledSpotAtoms ?? strat?.attributedSpotAtoms ?? 0n;
      if (recoverLamports <= 0n) {
        throw new DomainConflictError('NO_SPOT_TO_UNWIND', 'No residual spot SOL to unwind');
      }
      const quote = await this.jupiter.fetchQuoteAndInstructions({
        intent: 'EXIT_SELL_SOL',
        taker: address(params.userAddress),
        inputMint: WSOL_MINT,
        outputMint: MAINNET_USDC_MINT,
        amountAtomic: recoverLamports,
        slippageBps: params.slippageBps ?? 150,
      });
      this.quoteCache.set(quote.quoteId, {
        quote,
        userAddress: params.userAddress,
        intent: 'EXIT_SELL_SOL',
        createdAtMs: quote.quotedAtMs,
      });
      const prep = await this.jupiter.prepareUnsignedSwap(params.userAddress, quote);
      persistPreparedBinding({
        operationId: op.operationId,
        leg: 'recovery_spot',
        ownerId: op.ownerId,
        accountId: op.accountId,
        strategyId: strat?.strategyId,
        environment: op.environment,
        operationType: op.operationType,
        actionType: 'RECOVERY_UNWIND_ATTRIBUTED_SPOT_SOL',
        boundAmountAtomic: recoverLamports,
        assetMint: WSOL_MINT,
        quoteId: quote.quoteId,
        quoteExpiresAtMs: quote.expiresAtMs,
        maxSlippageBps: op.maxSlippageBps,
        policyVersion: op.policyVersion,
        accountRevision: op.accountRevision,
        messageBytesB64: prep.messageBytesB64,
        blockhash: prep.blockhash,
        lastValidBlockHeight: prep.lastValidBlockHeight,
        preparedAtMs: Date.now(),
      });
      return {
        operationId: op.operationId,
        leg: params.leg,
        strategyId: strat?.strategyId,
        quoteId: quote.quoteId,
        unsignedTxBase64: prep.wireBase64,
        messageBytesB64: prep.messageBytesB64,
        feePayer: prep.feePayer,
        requiredSigners: prep.requiredSigners,
        summary: {
          action: 'RECOVERY_UNWIND_ATTRIBUTED_SPOT_SOL',
          inAmountSolLamports: quote.inAmountAtomic.toString(),
          expectedOutUsdcAtomic: quote.expectedOutAmountAtomic.toString(),
        },
      };
    }

    // withdraw leg: strictly cap at attributable strategy collateral (NEVER pre-existing unrelated collateral)
    if (!strat) {
      throw new DomainConflictError(
        'STRATEGY_REQUIRED_FOR_WITHDRAW',
        'Withdrawal requires a strategy context for collateral attribution',
      );
    }
    const traderInfo = await this.phoenix.resolveUserTraderInfo(params.userAddress);
    const maxAttributable = this.computeAttributableStrategyCollateral(
      strat,
      traderInfo.quoteLotCollateral,
    );
    const requestedAmount =
      params.withdrawAmountFakeUsdcAtomic ?? op.boundAmountAtomic ?? maxAttributable;
    if (op.boundAmountAtomic !== undefined && requestedAmount !== op.boundAmountAtomic) {
      throw new DomainConflictError(
        'WITHDRAW_AMOUNT_MISMATCH',
        `Prepared withdrawal amount ${requestedAmount.toString()} does not match authorized operation amount ${op.boundAmountAtomic.toString()}`,
      );
    }
    if (requestedAmount <= 0n || requestedAmount > maxAttributable) {
      throw new DomainConflictError(
        'EXCEEDS_ATTRIBUTABLE_STRATEGY_COLLATERAL',
        `Withdraw amount ${requestedAmount.toString()} exceeds attributable strategy collateral ${maxAttributable.toString()} (unrelated collateral protected: ${strat.unrelatedVenueCollateralBeforeAtomic.toString()})`,
      );
    }

    const prep = await this.phoenix.prepareUnsignedWithdrawCollateral({
      userAddress: params.userAddress,
      amountAtoms: requestedAmount,
    });
    persistPreparedBinding({
      operationId: op.operationId,
      leg: 'withdraw',
      ownerId: op.ownerId,
      accountId: op.accountId,
      strategyId: strat.strategyId,
      environment: op.environment,
      operationType: op.operationType,
      actionType: 'PHOENIX_WITHDRAW_STRATEGY_COLLATERAL',
      boundAmountAtomic: requestedAmount,
      assetMint: PHOENIX_FAKE_USDC_MINT,
      maxSlippageBps: op.maxSlippageBps,
      policyVersion: op.policyVersion,
      accountRevision: op.accountRevision,
      messageBytesB64: prep.messageBytesB64,
      blockhash: prep.blockhash,
      lastValidBlockHeight: prep.lastValidBlockHeight,
      preparedAtMs: Date.now(),
    });
    return {
      operationId: op.operationId,
      leg: params.leg,
      strategyId: strat.strategyId,
      unsignedTxBase64: prep.wireBase64,
      messageBytesB64: prep.messageBytesB64,
      feePayer: prep.feePayer,
      requiredSigners: prep.requiredSigners,
      summary: {
        action: 'PHOENIX_WITHDRAW_STRATEGY_COLLATERAL',
        assetMint: PHOENIX_FAKE_USDC_MINT,
        amountAtomic: requestedAmount.toString(),
        unrelatedCollateralProtectedAtomic: strat.unrelatedVenueCollateralBeforeAtomic.toString(),
      },
    };
  }

  private async settleConfirmedDeposit(params: {
    op: OperationRecord;
    strat?: PersistedStrategyRecord;
    binding: PreparedActionBinding;
    signature: string;
    slot: bigint;
    feeLamports: bigint;
    userAddress: string;
    parsedReceipt?: ParsedTransactionReceipt;
  }) {
    const postTrader = await this.phoenix.resolveUserTraderInfo(params.userAddress);
    const parsed =
      params.parsedReceipt ?? (await this.transport.getParsedTransactionReceipt(params.signature));

    // Extract actual transferred fakeUsdc delta from SPL token balance changes if present
    const fakeMint = PHOENIX_FAKE_USDC_MINT;
    const preUserFake = parsed.preTokenBalances
      .filter((b) => b.mint === fakeMint && b.owner === params.userAddress)
      .reduce((acc, b) => acc + BigInt(b.uiTokenAmount.amount), 0n);
    const postUserFake = parsed.postTokenBalances
      .filter((b) => b.mint === fakeMint && b.owner === params.userAddress)
      .reduce((acc, b) => acc + BigInt(b.uiTokenAmount.amount), 0n);
    const observedDepositFromReceipt =
      preUserFake > postUserFake ? preUserFake - postUserFake : params.binding.boundAmountAtomic;

    let updatedStrat = params.strat;
    this.store.runInTransaction(() => {
      this.service.markLegSubmitted(params.op.operationId, 'deposit', 'CONFIRMED');
      const isNew = this.store.recordLedgerEventOnce({
        economicKey: `${params.userAddress}:phoenix_deposit:${params.signature}`,
        accountId: params.userAddress,
        eventKind: 'PHOENIX_COLLATERAL_DEPOSIT',
        payload: {
          operationId: params.op.operationId,
          strategyId: params.strat?.strategyId,
          signature: params.signature,
          depositedAtomic: observedDepositFromReceipt,
        },
      });

      this.service.recordLegReceipt({
        operationId: params.op.operationId,
        leg: 'deposit',
        signature: params.signature,
        slot: params.slot,
        feeLamports: params.feeLamports,
        reconciledCollateralAtomic: postTrader.quoteLotCollateral,
        verifiedAtMs: Date.now(),
      });

      if (params.strat && isNew) {
        const nextContributed =
          params.strat.contributedPerpCollateralAtomic + observedDepositFromReceipt;
        const candidate: PersistedStrategyRecord = {
          ...params.strat,
          contributedPerpCollateralAtomic: nextContributed,
          perpDepositFakeUsdcAtomic: nextContributed,
          venueCollateralAfterAtomic: postTrader.quoteLotCollateral,
          perpFeesLamports: params.strat.perpFeesLamports + params.feeLamports,
          updatedAtMs: Date.now(),
        };
        updatedStrat = {
          ...candidate,
          attributableRemainingCollateralAtomic: this.computeAttributableStrategyCollateral(
            candidate,
            postTrader.quoteLotCollateral,
          ),
          realizedPerpPnlAtomic: this.computeRealizedPerpPnl(candidate, postTrader.quoteLotCollateral),
        };
        this.saveStrategy(updatedStrat);
      }
    });

    await this.syncAuthoritativeAccount(params.userAddress);
    return { updatedStrat, postTrader, deltaCollateral: observedDepositFromReceipt };
  }

  private async settleConfirmedSpot(params: {
    op: OperationRecord;
    strat?: PersistedStrategyRecord;
    signature: string;
    slot: bigint;
    feeLamports: bigint;
    userAddress: string;
  }) {
    const parsed = await this.transport.getParsedTransactionReceipt(params.signature);
    const extracted = extractSpotFillFromReceipt({
      owner: params.userAddress,
      inputMint: params.op.operationType === 'ENTER_PAIR' ? MAINNET_USDC_MINT : WSOL_MINT,
      outputMint: params.op.operationType === 'ENTER_PAIR' ? WSOL_MINT : MAINNET_USDC_MINT,
      receipt: parsed,
    });

    let updatedStrat = params.strat;
    const isNew = this.store.runInTransaction(() => {
      this.service.markLegSubmitted(params.op.operationId, 'spot', 'CONFIRMED');
      const freshEvent = this.store.recordLedgerEventOnce({
        economicKey: `${params.userAddress}:spot:${params.op.operationId}:${params.signature}`,
        accountId: params.userAddress,
        eventKind:
          params.op.operationType === 'ENTER_PAIR' ? 'SPOT_ENTRY_BUY_SOL' : 'SPOT_EXIT_SELL_SOL',
        payload: {
          operationId: params.op.operationId,
          signature: params.signature,
          solDelta: extracted.actualSolSwapDeltaLamports,
          usdcDelta: extracted.actualUsdcDeltaAtomic,
        },
      });

      this.service.recordLegReceipt({
        operationId: params.op.operationId,
        leg: 'spot',
        signature: params.signature,
        slot: params.slot,
        feeLamports: params.feeLamports,
        actualUsdcDeltaAtomic: extracted.actualUsdcDeltaAtomic,
        actualSolDeltaLamports: extracted.actualSolSwapDeltaLamports,
        rentLockedLamports: extracted.netRentLockedLamports,
        verifiedAtMs: Date.now(),
      });

      return freshEvent;
    });

    if (params.op.operationType === 'ENTER_PAIR' && params.strat) {
      if (isNew) {
        updatedStrat = {
          ...params.strat,
          attributedSpotAtoms: extracted.actualSolSwapDeltaLamports,
          spotEntryUsdcDeltaAtomic: extracted.actualUsdcDeltaAtomic,
          spotFeesLamports: params.strat.spotFeesLamports + params.feeLamports,
          updatedAtMs: Date.now(),
        };
        this.saveStrategy(updatedStrat);
      }
    } else if (params.op.operationType === 'EXIT_PAIR' && params.strat) {
      const postExitTrader = await this.phoenix.resolveUserTraderInfo(params.userAddress);
      if (isNew) {
        const soldSolAbs =
          extracted.actualSolSwapDeltaLamports < 0n
            ? -extracted.actualSolSwapDeltaLamports
            : 0n;
        const remainingSpot =
          params.strat.attributedSpotAtoms > soldSolAbs
            ? params.strat.attributedSpotAtoms - soldSolAbs
            : 0n;

        const attrRemaining = this.computeAttributableStrategyCollateral(
          params.strat,
          postExitTrader.quoteLotCollateral,
        );
        const realizedPnl = this.computeRealizedPerpPnl(
          params.strat,
          postExitTrader.quoteLotCollateral,
        );

        if (remainingSpot === 0n && postExitTrader.signedBaseLots === 0n) {
          // Complete 100% exit -> CLOSED -> distinct WAITING_VENUE withdrawal entitlement
          const nextStratState = transitionStrategyLifecycle(
            {
              strategyId: params.strat.strategyId,
              lifecycle: 'EXITING',
              position: {
                spotBaseAtomic: 0n,
                signedPerpBaseAtomic: 0n,
                unresolvedOrderCount: postExitTrader.unresolvedOrderCount,
                venueCollateralQuoteAtomic: postExitTrader.quoteLotCollateral,
                maintenanceMarginQuoteAtomic: 0n,
                ownerAcceptedResidualDisposition: false,
              },
              hedgePolicyState: 'WITHIN_POLICY',
              marginPolicyState: 'WITHIN_POLICY',
            },
            'CLOSED',
          );
          updatedStrat = {
            ...params.strat,
            lifecycle: nextStratState.lifecycle,
            attributedSpotAtoms: 0n,
            signedPerpBaseLots: postExitTrader.signedBaseLots,
            signedPerpBaseAtoms: postExitTrader.signedBaseAtoms,
            residualBaseAtoms: 0n,
            spotExitUsdcDeltaAtomic:
              params.strat.spotExitUsdcDeltaAtomic + extracted.actualUsdcDeltaAtomic,
            venueCollateralAfterAtomic: postExitTrader.quoteLotCollateral,
            attributableRemainingCollateralAtomic: attrRemaining,
            realizedPerpPnlAtomic: realizedPnl,
            spotFeesLamports: params.strat.spotFeesLamports + params.feeLamports,
            updatedAtMs: Date.now(),
          };
          this.saveStrategy(updatedStrat);
          this.service.reconcileTerminal(params.op.operationId, 'SUCCEEDED', 'CONFIRMED', {
            postconditionsVerified: true,
            receiptVerified: true,
          });
          await this.syncAuthoritativeAccount(params.userAddress, { bumpRevision: true });

          const processedSlot = await this.transport.getProcessedSlot();
          const wd = this.coordinator.requestWithdrawal({
            withdrawalId: `wd_${updatedStrat.strategyId}`,
            operationId: params.op.operationId,
            strategyId: updatedStrat.strategyId,
            accountId: params.userAddress,
            destination: postExitTrader.fakeUsdcAta,
            assetMint: PHOENIX_FAKE_USDC_MINT,
            mode: 'ALL',
            requestedQuoteAtomic: attrRemaining,
            availableFreeQuoteAtomic: attrRemaining,
            cooldownUnlockSlot: processedSlot + PHOENIX_WITHDRAW_COOLDOWN_SLOTS,
          });
          this.coordinator.advanceWithdrawal(wd.withdrawalId, 'WAITING_VENUE');
        } else if (postExitTrader.signedBaseLots < 0n && remainingSpot > 0n) {
          // Valid partial close: both perp short and attributed spot remain balanced -> strategy stays OPEN
          const residual = computeResidualBaseExposure({
            spotBaseAtomic: remainingSpot,
            signedPerpBaseAtomic: postExitTrader.signedBaseAtoms,
          });
          const posState = {
            spotBaseAtomic: remainingSpot,
            signedPerpBaseAtomic: postExitTrader.signedBaseAtoms,
            unresolvedOrderCount: postExitTrader.unresolvedOrderCount,
            venueCollateralQuoteAtomic: attrRemaining,
            maintenanceMarginQuoteAtomic: 5_000_000n,
            ownerAcceptedResidualDisposition: false,
          };
          const hedgeState = evaluateHedgePolicy(posState, PHOENIX_SOL_LOT_SIZE_ATOMS, true);
          const marginState = evaluateMarginPolicy(posState, 2000n, true);
          updatedStrat = {
            ...params.strat,
            lifecycle: 'OPEN',
            attributedSpotAtoms: remainingSpot,
            signedPerpBaseLots: postExitTrader.signedBaseLots,
            signedPerpBaseAtoms: postExitTrader.signedBaseAtoms,
            residualBaseAtoms: residual,
            hedgePolicyState: hedgeState,
            marginPolicyState: marginState,
            spotExitUsdcDeltaAtomic:
              params.strat.spotExitUsdcDeltaAtomic + extracted.actualUsdcDeltaAtomic,
            venueCollateralAfterAtomic: postExitTrader.quoteLotCollateral,
            attributableRemainingCollateralAtomic: attrRemaining,
            realizedPerpPnlAtomic: realizedPnl,
            spotFeesLamports: params.strat.spotFeesLamports + params.feeLamports,
            updatedAtMs: Date.now(),
          };
          this.saveStrategy(updatedStrat);
          this.service.reconcileTerminal(params.op.operationId, 'SUCCEEDED', 'CONFIRMED', {
            postconditionsVerified: true,
            receiptVerified: true,
          });
          await this.syncAuthoritativeAccount(params.userAddress, { bumpRevision: true });
        } else {
          this.service.markOutcomeUnknown(params.op.operationId, 'EXIT_RESIDUAL_MISMATCH');
        }
      }
    }

    return { updatedStrat, extracted };
  }

  private async settleConfirmedPerp(params: {
    op: OperationRecord;
    strat?: PersistedStrategyRecord;
    binding: PreparedActionBinding;
    signature: string;
    slot: bigint;
    feeLamports: bigint;
    userAddress: string;
  }) {
    const postTrader = await this.phoenix.resolveUserTraderInfo(params.userAddress);
    let updatedStrat = params.strat;

    const isNew = this.store.runInTransaction(() => {
      this.service.markLegSubmitted(params.op.operationId, 'perp', 'CONFIRMED');
      const freshEvent = this.store.recordLedgerEventOnce({
        economicKey: `${params.userAddress}:perp:${params.op.operationId}:${params.signature}`,
        accountId: params.userAddress,
        eventKind:
          params.op.operationType === 'ENTER_PAIR'
            ? 'PERP_ENTRY_SHORT'
            : 'PERP_EXIT_REDUCE_ONLY',
        payload: {
          operationId: params.op.operationId,
          signature: params.signature,
          signedBaseLots: postTrader.signedBaseLots,
          quoteLotCollateral: postTrader.quoteLotCollateral,
        },
      });
      this.service.recordLegReceipt({
        operationId: params.op.operationId,
        leg: 'perp',
        signature: params.signature,
        slot: params.slot,
        feeLamports: params.feeLamports,
        reconciledPerpLots: postTrader.signedBaseLots,
        reconciledCollateralAtomic: postTrader.quoteLotCollateral,
        verifiedAtMs: Date.now(),
      });
      return freshEvent;
    });

    if (params.op.operationType === 'ENTER_PAIR') {
      if (postTrader.signedBaseLots >= 0n) {
        this.service.markOutcomeUnknown(params.op.operationId, 'PERP_SHORT_DID_NOT_FILL');
        throw new DomainConflictError(
          'PERP_SHORT_DID_NOT_FILL',
          `Expected negative short position after fill, got ${postTrader.signedBaseLots.toString()}`,
        );
      }

      const spotAtoms = params.strat?.attributedSpotAtoms ?? params.op.reconciledSpotAtoms ?? 0n;
      const residual = computeResidualBaseExposure({
        spotBaseAtomic: spotAtoms,
        signedPerpBaseAtomic: postTrader.signedBaseAtoms,
      });
      const attrCollat = params.strat
        ? this.computeAttributableStrategyCollateral(params.strat, postTrader.quoteLotCollateral)
        : postTrader.quoteLotCollateral;
      const posState = {
        spotBaseAtomic: spotAtoms,
        signedPerpBaseAtomic: postTrader.signedBaseAtoms,
        unresolvedOrderCount: postTrader.unresolvedOrderCount,
        venueCollateralQuoteAtomic: attrCollat,
        maintenanceMarginQuoteAtomic: 5_000_000n,
        ownerAcceptedResidualDisposition: false,
      };
      const hedgeState = evaluateHedgePolicy(posState, PHOENIX_SOL_LOT_SIZE_ATOMS, true);
      const marginState = evaluateMarginPolicy(posState, 2000n, true);

      if (params.strat && isNew) {
        const opened: StrategyState = transitionStrategyLifecycle(
          {
            strategyId: params.strat.strategyId,
            lifecycle: 'ENTERING',
            position: posState,
            hedgePolicyState: hedgeState,
            marginPolicyState: marginState,
          },
          'OPEN',
        );
        updatedStrat = {
          ...params.strat,
          lifecycle: opened.lifecycle,
          signedPerpBaseLots: postTrader.signedBaseLots,
          signedPerpBaseAtoms: postTrader.signedBaseAtoms,
          residualBaseAtoms: residual,
          hedgePolicyState: hedgeState,
          marginPolicyState: marginState,
          venueCollateralAfterAtomic: postTrader.quoteLotCollateral,
          attributableRemainingCollateralAtomic: attrCollat,
          realizedPerpPnlAtomic: this.computeRealizedPerpPnl(
            params.strat,
            postTrader.quoteLotCollateral,
          ),
          perpFeesLamports: params.strat.perpFeesLamports + params.feeLamports,
          updatedAtMs: Date.now(),
        };
        this.saveStrategy(updatedStrat);
      }

      this.service.reconcileTerminal(params.op.operationId, 'SUCCEEDED', 'CONFIRMED', {
        postconditionsVerified: true,
        receiptVerified: true,
      });
      await this.syncAuthoritativeAccount(params.userAddress, { bumpRevision: true });
    } else if (params.op.operationType === 'EXIT_PAIR') {
      const targetCloseLots = params.binding.boundAmountAtomic;
      // For partial close: signedBaseLots remains negative; for full close: signedBaseLots === 0n.
      if (params.strat) {
        const priorAbsLots = -params.strat.signedPerpBaseLots;
        const expectedRemainingLots =
          targetCloseLots >= priorAbsLots ? 0n : -(priorAbsLots - targetCloseLots);
        if (postTrader.signedBaseLots !== expectedRemainingLots) {
          this.service.markOutcomeUnknown(params.op.operationId, 'PERP_REDUCE_ONLY_INCOMPLETE');
          throw new DomainConflictError(
            'PERP_REDUCE_ONLY_INCOMPLETE',
            `Expected ${expectedRemainingLots.toString()} perp lots after reduceOnly close, got ${postTrader.signedBaseLots.toString()}`,
          );
        }
        if (isNew) {
          updatedStrat = {
            ...params.strat,
            signedPerpBaseLots: postTrader.signedBaseLots,
            signedPerpBaseAtoms: postTrader.signedBaseAtoms,
            venueCollateralAfterAtomic: postTrader.quoteLotCollateral,
            attributableRemainingCollateralAtomic: this.computeAttributableStrategyCollateral(
              params.strat,
              postTrader.quoteLotCollateral,
            ),
            realizedPerpPnlAtomic: this.computeRealizedPerpPnl(
              params.strat,
              postTrader.quoteLotCollateral,
            ),
            perpFeesLamports: params.strat.perpFeesLamports + params.feeLamports,
            updatedAtMs: Date.now(),
          };
          this.saveStrategy(updatedStrat);
        }
      } else if (postTrader.signedBaseLots !== 0n) {
        this.service.markOutcomeUnknown(params.op.operationId, 'PERP_REDUCE_ONLY_INCOMPLETE');
        throw new DomainConflictError(
          'PERP_REDUCE_ONLY_INCOMPLETE',
          `Expected 0 perp lots after reduceOnly close, got ${postTrader.signedBaseLots.toString()}`,
        );
      }
    }

    return { updatedStrat, postTrader };
  }

  private async settleConfirmedRecoverySpot(params: {
    op: OperationRecord;
    strat?: PersistedStrategyRecord;
    signature: string;
    slot: bigint;
    feeLamports: bigint;
    userAddress: string;
  }) {
    const parsed = await this.transport.getParsedTransactionReceipt(params.signature);
    const extracted = extractSpotFillFromReceipt({
      owner: params.userAddress,
      inputMint: WSOL_MINT,
      outputMint: MAINNET_USDC_MINT,
      receipt: parsed,
    });
    const receipt: PersistedLegReceipt = {
      operationId: params.op.operationId,
      leg: 'recovery_spot',
      signature: params.signature,
      slot: params.slot,
      feeLamports: params.feeLamports,
      actualUsdcDeltaAtomic: extracted.actualUsdcDeltaAtomic,
      actualSolDeltaLamports: extracted.actualSolSwapDeltaLamports,
      verifiedAtMs: Date.now(),
    };

    const isNew = this.store.runInTransaction(() => {
      this.service.markLegSubmitted(params.op.operationId, 'recovery_spot', 'CONFIRMED');
      const freshEvent = this.store.recordLedgerEventOnce({
        economicKey: `${params.userAddress}:recovery_spot:${params.op.operationId}:${params.signature}`,
        accountId: params.userAddress,
        eventKind: 'SPOT_RECOVERY_UNWIND',
        payload: {
          operationId: params.op.operationId,
          signature: params.signature,
          solDelta: extracted.actualSolSwapDeltaLamports,
          usdcDelta: extracted.actualUsdcDeltaAtomic,
        },
      });
      this.service.resolveUnresolvedOperation(params.op.operationId, {
        outcome: 'FAILED',
        summaryCode: 'RECOVERED_SPOT_UNWOUND',
        recoveryReceipt: receipt,
      });
      return freshEvent;
    });

    let updatedStrat = params.strat;
    if (params.strat && isNew) {
      const traderInfo = await this.phoenix.resolveUserTraderInfo(params.userAddress);
      const attrCollat = this.computeAttributableStrategyCollateral(
        params.strat,
        traderInfo.quoteLotCollateral,
      );
      updatedStrat = {
        ...params.strat,
        lifecycle: 'ABORTED',
        attributedSpotAtoms: 0n,
        spotExitUsdcDeltaAtomic: extracted.actualUsdcDeltaAtomic,
        spotFeesLamports: params.strat.spotFeesLamports + params.feeLamports,
        residualBaseAtoms: 0n,
        venueCollateralAfterAtomic: traderInfo.quoteLotCollateral,
        attributableRemainingCollateralAtomic: attrCollat,
        updatedAtMs: Date.now(),
      };
      this.saveStrategy(updatedStrat);

      // If Phoenix collateral was deposited before perp rejection/failure, allow owner withdrawal cleanly
      if (attrCollat > 0n && !this.coordinator.getWithdrawal(`wd_${updatedStrat.strategyId}`)) {
        const processedSlot = await this.transport.getProcessedSlot();
        const wd = this.coordinator.requestWithdrawal({
          withdrawalId: `wd_${updatedStrat.strategyId}`,
          operationId: params.op.operationId,
          strategyId: updatedStrat.strategyId,
          accountId: params.userAddress,
          destination: traderInfo.fakeUsdcAta,
          assetMint: PHOENIX_FAKE_USDC_MINT,
          mode: 'ALL',
          requestedQuoteAtomic: attrCollat,
          availableFreeQuoteAtomic: attrCollat,
          cooldownUnlockSlot: processedSlot + PHOENIX_WITHDRAW_COOLDOWN_SLOTS,
        });
        this.coordinator.advanceWithdrawal(wd.withdrawalId, 'WAITING_VENUE');
      }
    }

    await this.syncAuthoritativeAccount(params.userAddress, { bumpRevision: true });
    return { updatedStrat, receipt };
  }

  private async settleConfirmedWithdraw(params: {
    op: OperationRecord;
    strat?: PersistedStrategyRecord;
    binding: PreparedActionBinding;
    signature: string;
    slot: bigint;
    feeLamports: bigint;
    userAddress: string;
  }) {
    const parsed = await this.transport.getParsedTransactionReceipt(params.signature);
    const postWithdrawTrader = await this.phoenix.resolveUserTraderInfo(params.userAddress);

    const fakeMint = PHOENIX_FAKE_USDC_MINT;
    const preUserFake = parsed.preTokenBalances
      .filter((b) => b.mint === fakeMint && b.owner === params.userAddress)
      .reduce((acc, b) => acc + BigInt(b.uiTokenAmount.amount), 0n);
    const postUserFake = parsed.postTokenBalances
      .filter((b) => b.mint === fakeMint && b.owner === params.userAddress)
      .reduce((acc, b) => acc + BigInt(b.uiTokenAmount.amount), 0n);
    const deliveredFakeUsdc = postUserFake - preUserFake;
    const requestedWithdraw = params.binding.boundAmountAtomic;

    if (deliveredFakeUsdc <= 0n || deliveredFakeUsdc !== requestedWithdraw) {
      throw new DomainConflictError(
        'WITHDRAW_DELIVERY_MISMATCH',
        `Expected ${requestedWithdraw.toString()} fakeUsdc delivered, observed ${deliveredFakeUsdc.toString()}`,
      );
    }

    let updatedStrat = params.strat;
    const isNew = this.store.runInTransaction(() => {
      this.service.markLegSubmitted(params.op.operationId, 'withdraw', 'CONFIRMED');
      const freshEvent = this.store.recordLedgerEventOnce({
        economicKey: `${params.userAddress}:phoenix_withdraw:${params.op.operationId}:${params.signature}`,
        accountId: params.userAddress,
        eventKind: 'PHOENIX_COLLATERAL_WITHDRAWAL',
        payload: {
          operationId: params.op.operationId,
          strategyId: params.strat?.strategyId,
          signature: params.signature,
          deliveredFakeUsdc,
        },
      });
      this.service.recordLegReceipt({
        operationId: params.op.operationId,
        leg: 'withdraw',
        signature: params.signature,
        slot: params.slot,
        feeLamports: params.feeLamports,
        reconciledCollateralAtomic: postWithdrawTrader.quoteLotCollateral,
        verifiedAtMs: Date.now(),
      });
      return freshEvent;
    });

    if (params.strat && isNew) {
      const cumWithdrawn = params.strat.withdrawnStrategyCollateralAtomic + deliveredFakeUsdc;
      const attrRemaining = this.computeAttributableStrategyCollateral(
        params.strat,
        postWithdrawTrader.quoteLotCollateral,
      );
      const realizedPerpPnl =
        attrRemaining + cumWithdrawn - params.strat.contributedPerpCollateralAtomic;

      updatedStrat = {
        ...params.strat,
        withdrawnStrategyCollateralAtomic: cumWithdrawn,
        attributableRemainingCollateralAtomic: attrRemaining,
        realizedPerpPnlAtomic: realizedPerpPnl,
        venueCollateralAfterAtomic: postWithdrawTrader.quoteLotCollateral,
        withdrawalFeesLamports: (params.strat.withdrawalFeesLamports ?? 0n) + params.feeLamports,
        updatedAtMs: Date.now(),
      };
      this.saveStrategy(updatedStrat);
    }

    const activeS = updatedStrat ?? params.strat;
    const attrRemainingAfter = activeS
      ? this.computeAttributableStrategyCollateral(activeS, postWithdrawTrader.quoteLotCollateral)
      : 0n;
    const cumWithdrawnAfter = activeS?.withdrawnStrategyCollateralAtomic ?? deliveredFakeUsdc;
    const contributed = activeS?.contributedPerpCollateralAtomic ?? 0n;
    const realizedPnlAfter = attrRemainingAfter + cumWithdrawnAfter - contributed;

    const breakdown: ReconciledSettlementBreakdown = {
      openingSpotUsdcAtomic: activeS?.openingSpotUsdcAtomic ?? 0n,
      plannedPerpCollateralAtomic: activeS?.plannedPerpCollateralAtomic ?? 0n,
      openingPerpCollateralAtomic: contributed,
      unrelatedVenueCollateralAtomic: activeS?.unrelatedVenueCollateralBeforeAtomic ?? 0n,
      attributableRemainingCollateralAtomic: attrRemainingAfter,
      cumulativeWithdrawnStrategyCollateralAtomic: cumWithdrawnAfter,
      openingAllocationNote:
        'Jupiter spot USDC (EPjFW...), Phoenix strategy-contributed fakeUsdc (CN3tY...), and pre-existing unrelated Phoenix collateral accounted separately.',
      spotExitProceedsUsdcAtomic: activeS?.spotExitUsdcDeltaAtomic ?? 0n,
      spotNetUsdcPnlAtomic:
        (activeS?.spotExitUsdcDeltaAtomic ?? 0n) - (activeS?.openingSpotUsdcAtomic ?? 0n),
      perpCollateralBeforeAtomic: contributed,
      perpCollateralAfterAtomic: cumWithdrawnAfter + attrRemainingAfter,
      perpRealizedPnlAtomic: realizedPnlAfter,
      settledFundingAtomic: activeS?.fundingSettledAtomic ?? null,
      fundingCompleteness: 'INCOMPLETE_LOCAL_FIXTURE',
      valuationCompleteness: 'INCOMPLETE_FUNDING_OR_VALUATION',
      spotTxFeesLamports: activeS?.spotFeesLamports ?? 0n,
      perpTxFeesLamports: activeS?.perpFeesLamports ?? 0n,
      withdrawalTxFeesLamports: activeS?.withdrawalFeesLamports ?? params.feeLamports,
      netRentLockedLamports: 0n,
      remainingSpotObligationAtoms: activeS?.attributedSpotAtoms ?? 0n,
      remainingPerpObligationLots: postWithdrawTrader.signedBaseLots,
      remainingWithdrawalObligationAtomic: attrRemainingAfter,
      deliveredOwnerPayoutAtomic: cumWithdrawnAfter,
      payoutAssetMint: PHOENIX_FAKE_USDC_MINT,
      payoutTxSignature: params.signature,
    };

    const wdId = activeS ? `wd_${activeS.strategyId}` : undefined;
    if (wdId && this.coordinator.getWithdrawal(wdId)) {
      const nextStage = attrRemainingAfter === 0n ? 'PAID' : 'WAITING_VENUE';
      this.coordinator.advanceWithdrawal(wdId, nextStage, {
        deliveredQuoteAtomic: cumWithdrawnAfter,
        payoutTxSignature: params.signature,
        blockedReason: '',
        settlementBreakdown: breakdown,
      });
    } else if (activeS) {
      // Request withdrawal while OPEN (if ever enabled) or direct recovery
      const opWdId = `wd_${params.op.operationId}`;
      if (!this.coordinator.getWithdrawal(opWdId)) {
        const w = this.coordinator.requestWithdrawal({
          withdrawalId: opWdId,
          operationId: params.op.operationId,
          strategyId: activeS.strategyId,
          accountId: params.userAddress,
          destination: postWithdrawTrader.fakeUsdcAta,
          assetMint: PHOENIX_FAKE_USDC_MINT,
          mode: params.op.requestedWithdrawMode ?? 'EXACT_NET',
          requestedQuoteAtomic: requestedWithdraw,
          availableFreeQuoteAtomic: requestedWithdraw + attrRemainingAfter,
        });
        this.coordinator.advanceWithdrawal(w.withdrawalId, 'PAID', {
          deliveredQuoteAtomic: deliveredFakeUsdc,
          payoutTxSignature: params.signature,
          blockedReason: '',
          settlementBreakdown: breakdown,
        });
      }
    }

    if (params.op.operationType === 'WITHDRAW') {
      this.service.reconcileTerminal(params.op.operationId, 'SUCCEEDED', 'CONFIRMED', {
        postconditionsVerified: true,
        receiptVerified: true,
      });
    }
    await this.syncAuthoritativeAccount(params.userAddress, { bumpRevision: true });

    return {
      updatedStrat,
      withdrawal: wdId ? this.coordinator.getWithdrawal(wdId) : null,
      breakdown,
      deliveredFakeUsdc,
      postWithdrawTrader,
    };
  }

  private handleBroadcastError(params: {
    op: OperationRecord;
    leg: 'deposit' | 'spot' | 'perp' | 'recovery_spot' | 'withdraw';
    err: unknown;
  }) {
    const errMsg = params.err instanceof Error ? params.err.message : `${params.leg.toUpperCase()}_FAILED`;
    if (params.err instanceof ConfirmedTransactionFailureError) {
      this.service.markLegSubmitted(params.op.operationId, params.leg, 'FAILED');
      const earlierLegSettled =
        (params.op.operationType === 'ENTER_PAIR' &&
          params.leg === 'perp' &&
          params.op.spotTxLifecycle === 'CONFIRMED') ||
        (params.op.operationType === 'EXIT_PAIR' &&
          params.leg === 'spot' &&
          params.op.perpTxLifecycle === 'CONFIRMED');
      if (earlierLegSettled) {
        const updated = this.coordinator.getOperation(params.op.operationId)!;
        updated.lifecycle = 'FAILED';
        updated.txLifecycle = 'FAILED';
        updated.hasUnresolvedEffects = true;
        updated.failureClassification = 'PARTIAL_EXECUTION';
        updated.lastErrorCode = errMsg;
        updated.updatedAtMs = Date.now();
        this.store.saveOperation(updated);
      } else if (params.leg === 'withdraw' && this.coordinator.getWithdrawal(`wd_${params.op.strategyId}`)) {
        const wdId = `wd_${params.op.strategyId}`;
        this.coordinator.advanceWithdrawal(wdId, 'WAITING_VENUE', {
          blockedReason:
            errMsg.includes('0x') || errMsg.toLowerCase().includes('cooldown')
              ? 'PHOENIX_150_SLOT_COOLDOWN_ACTIVE'
              : errMsg,
        });
        this.service.reconcileTerminal(params.op.operationId, 'FAILED', 'FAILED');
        this.coordinator.setFailureClassification(
          params.op.operationId,
          'CONFIRMED_TX_FAILURE',
          errMsg,
        );
      } else {
        this.service.reconcileTerminal(params.op.operationId, 'FAILED', 'FAILED');
        this.coordinator.setFailureClassification(
          params.op.operationId,
          'CONFIRMED_TX_FAILURE',
          errMsg,
        );
      }
      return;
    }

    // Timeout / transport ambiguity: mark leg & op UNKNOWN_TX_OUTCOME, retain reservation
    this.service.markLegSubmitted(params.op.operationId, params.leg, 'UNKNOWN');
    this.service.markOutcomeUnknown(params.op.operationId, errMsg);
  }

  /**
   * Verify user-signed tx bytes against persisted PreparedActionBinding,
   * bind canonical signature BEFORE broadcast, submit to Surfpool, and reconcile cleanly.
   */
  async submitSignedLeg(params: {
    operationId: string;
    leg: 'deposit' | 'spot' | 'perp' | 'recovery_spot' | 'withdraw';
    userAddress: string;
    signedTxBase64: string;
    submittedSignature?: string;
    quoteId?: string;
    strategyId?: string;
    withdrawAmountFakeUsdcAtomic?: bigint;
  }) {
    const binding = this.store.loadPreparedActionBinding(params.operationId, params.leg);
    if (!binding) {
      throw new DomainConflictError(
        'MISSING_PREPARED_BINDING',
        `No prepared action binding persisted for ${params.operationId}/${params.leg}`,
      );
    }
    if (binding.ownerId !== params.userAddress || binding.accountId !== params.userAddress) {
      throw new DomainConflictError(
        'PREPARED_BINDING_OWNER_MISMATCH',
        `Prepared transaction belongs to ${binding.ownerId}, not ${params.userAddress}`,
      );
    }
    if (params.strategyId && binding.strategyId && params.strategyId !== binding.strategyId) {
      throw new DomainConflictError(
        'PREPARED_BINDING_STRATEGY_MISMATCH',
        `Prepared transaction bound to ${binding.strategyId}, not ${params.strategyId}`,
      );
    }
    if (params.quoteId && binding.quoteId && params.quoteId !== binding.quoteId) {
      throw new DomainConflictError(
        'PREPARED_BINDING_QUOTE_MISMATCH',
        `Prepared transaction bound to quote ${binding.quoteId}, not ${params.quoteId}`,
      );
    }
    if (
      params.leg === 'withdraw' &&
      params.withdrawAmountFakeUsdcAtomic !== undefined &&
      params.withdrawAmountFakeUsdcAtomic !== binding.boundAmountAtomic
    ) {
      throw new DomainConflictError(
        'PREPARED_BINDING_AMOUNT_MISMATCH',
        `Prepared withdrawal amount ${binding.boundAmountAtomic.toString()} does not match submitted ${params.withdrawAmountFakeUsdcAtomic.toString()}`,
      );
    }

    const wireBytes = new Uint8Array(Buffer.from(params.signedTxBase64, 'base64'));
    const verified = await this.service.verifyAndRecordSignedLeg(params.operationId, params.leg, {
      authenticatedActorId: params.userAddress,
      nowMs: Date.now(),
      signedWireBytes: wireBytes,
      submittedSignature: params.submittedSignature,
      skipQuoteExpiryCheck:
        params.leg === 'recovery_spot' || params.leg === 'withdraw' || params.leg === 'deposit',
    });

    const op = verified.operation;
    let strat = binding.strategyId
      ? this.strategies.get(binding.strategyId)
      : params.strategyId
        ? this.strategies.get(params.strategyId)
        : this.findStrategyByOp(op.operationId);

    // Persist SUBMITTED state & signature BEFORE calling sendTransaction (crash-safe)
    this.service.markLegSubmitted(op.operationId, params.leg, 'SUBMITTED');

    let txRes;
    try {
      txRes = await this.transport.broadcastAndConfirm(verified.wireBase64, verified.signature);
    } catch (err) {
      if (params.leg === 'withdraw') {
        const msg = err instanceof Error ? err.message : 'PHOENIX_WITHDRAW_FAILED';
        if (err instanceof ConfirmedTransactionFailureError || msg.toLowerCase().includes('custom program error') || msg.toLowerCase().includes('simulation')) {
          const wdId = strat ? `wd_${strat.strategyId}` : undefined;
          if (wdId && this.coordinator.getWithdrawal(wdId)) {
            this.coordinator.advanceWithdrawal(wdId, 'WAITING_VENUE', {
              blockedReason:
                msg.includes('0x') || msg.toLowerCase().includes('cooldown')
                  ? 'PHOENIX_150_SLOT_COOLDOWN_ACTIVE'
                  : msg,
            });
          }
          // Pre-flight/confirmed cooldown failure leaves no in-flight tx: keep operation retryable unless cooldown resolved
          this.service.markLegSubmitted(op.operationId, 'withdraw', 'FAILED');
          op.lifecycle = 'READY';
          op.txLifecycle = 'FAILED';
          op.hasUnresolvedEffects = false;
          op.failureClassification = 'CONFIRMED_TX_FAILURE';
          op.lastErrorCode = msg;
          this.store.saveOperation(op);
          throw new DomainConflictError(
            'PHOENIX_WITHDRAW_COOLDOWN_OR_FAILED',
            `PHOENIX_WITHDRAW_COOLDOWN_OR_FAILED: ${msg}`,
          );
        }
      }
      this.handleBroadcastError({ op, leg: params.leg, err });
      throw err;
    }

    if (params.leg === 'deposit') {
      const settled = await this.settleConfirmedDeposit({
        op,
        strat,
        binding,
        signature: txRes.signature,
        slot: txRes.slot,
        feeLamports: txRes.feeLamports,
        userAddress: params.userAddress,
      });
      return serializeBigInts({
        operation: op,
        uiLabel: projectUiLabel(op),
        strategy: settled.updatedStrat ?? strat ?? null,
        txResult: txRes,
        deltaCollateral: settled.deltaCollateral,
      });
    }

    if (params.leg === 'spot') {
      const settled = await this.settleConfirmedSpot({
        op,
        strat,
        signature: txRes.signature,
        slot: txRes.slot,
        feeLamports: txRes.feeLamports,
        userAddress: params.userAddress,
      });
      return serializeBigInts({
        operation: op,
        uiLabel: projectUiLabel(op),
        strategy: settled.updatedStrat ?? strat ?? null,
        extractedSpotFill: settled.extracted,
        txResult: txRes,
      });
    }

    if (params.leg === 'perp') {
      const settled = await this.settleConfirmedPerp({
        op,
        strat,
        binding,
        signature: txRes.signature,
        slot: txRes.slot,
        feeLamports: txRes.feeLamports,
        userAddress: params.userAddress,
      });
      return serializeBigInts({
        operation: op,
        uiLabel: projectUiLabel(op),
        strategy: settled.updatedStrat ?? strat ?? null,
        phoenixTrader: settled.postTrader,
        txResult: txRes,
      });
    }

    if (params.leg === 'recovery_spot') {
      const settled = await this.settleConfirmedRecoverySpot({
        op,
        strat,
        signature: txRes.signature,
        slot: txRes.slot,
        feeLamports: txRes.feeLamports,
        userAddress: params.userAddress,
      });
      return serializeBigInts({
        operation: op,
        uiLabel: projectUiLabel(op),
        strategy: settled.updatedStrat ?? strat ?? null,
        recoveryReceipt: settled.receipt,
      });
    }

    // withdraw leg settled
    const settledWd = await this.settleConfirmedWithdraw({
      op,
      strat,
      binding,
      signature: txRes.signature,
      slot: txRes.slot,
      feeLamports: txRes.feeLamports,
      userAddress: params.userAddress,
    });
    return serializeBigInts({
      operation: op,
      withdrawal: settledWd.withdrawal,
      settlementBreakdown: settledWd.breakdown,
      txResult: txRes,
      deliveredFakeUsdc: settledWd.deliveredFakeUsdc,
    });
  }

  /**
   * Authoritatively reconcile an operation with UNKNOWN / SUBMITTED / OBSERVED tx legs on-chain
   * using persisted signed signatures, parsed receipts, and blockhash expiry before any recovery action.
   */
  async reconcileInflightOperation(params: {
    operationId: string;
    userAddress: string;
  }) {
    const op = this.coordinator.getOperation(params.operationId);
    if (!op) {
      throw new DomainConflictError('UNKNOWN_OPERATION', `Unknown operation ${params.operationId}`);
    }
    if (op.ownerId !== params.userAddress || op.accountId !== params.userAddress) {
      throw new DomainConflictError(
        'OWNER_MISMATCH',
        `Authenticated wallet ${params.userAddress} does not own operation ${op.operationId}`,
      );
    }

    const candidates: Array<{
      leg: 'deposit' | 'spot' | 'perp' | 'recovery_spot' | 'withdraw';
      lifecycle?: OperationRecord['txLifecycle'];
      signature?: string;
    }> = [
      { leg: 'deposit', lifecycle: op.depositTxLifecycle, signature: op.depositTxSignature },
      { leg: 'spot', lifecycle: op.spotTxLifecycle, signature: op.spotTxSignature },
      { leg: 'perp', lifecycle: op.perpTxLifecycle, signature: op.perpTxSignature },
      {
        leg: 'recovery_spot',
        lifecycle: op.recoveryTxLifecycle,
        signature: op.recoveryTxSignature,
      },
      { leg: 'withdraw', lifecycle: op.withdrawTxLifecycle, signature: op.withdrawTxSignature },
    ];

    const uncertainLeg = candidates.find(
      (c) => c.lifecycle === 'SUBMITTED' || c.lifecycle === 'OBSERVED' || c.lifecycle === 'UNKNOWN',
    );

    if (!uncertainLeg || !uncertainLeg.signature) {
      return serializeBigInts({
        resolved: !this.hasUncertainInflightLeg(op),
        resolution: 'NO_UNCERTAIN_INFLIGHT_LEG',
        operation: op,
        uiLabel: projectUiLabel(op),
        permittedRecoveryActions: this.computePermittedRecoveryActions(op),
      });
    }

    const strat = op.strategyId
      ? this.strategies.get(op.strategyId)
      : this.findStrategyByOp(op.operationId);
    const binding = this.store.loadPreparedActionBinding(op.operationId, uncertainLeg.leg);
    const sigStatus = await this.transport.getSignatureConfirmationStatus(uncertainLeg.signature);

    if (
      sigStatus.found &&
      (sigStatus.confirmationStatus === 'confirmed' ||
        sigStatus.confirmationStatus === 'finalized') &&
      !sigStatus.err
    ) {
      const parsed = await this.transport.getParsedTransactionReceipt(uncertainLeg.signature);
      if (uncertainLeg.leg === 'deposit' && binding) {
        await this.settleConfirmedDeposit({
          op,
          strat,
          binding,
          signature: uncertainLeg.signature,
          slot: parsed.slot,
          feeLamports: parsed.feeLamports,
          userAddress: params.userAddress,
          parsedReceipt: parsed,
        });
      } else if (uncertainLeg.leg === 'spot') {
        await this.settleConfirmedSpot({
          op,
          strat,
          signature: uncertainLeg.signature,
          slot: parsed.slot,
          feeLamports: parsed.feeLamports,
          userAddress: params.userAddress,
        });
      } else if (uncertainLeg.leg === 'perp' && binding) {
        await this.settleConfirmedPerp({
          op,
          strat,
          binding,
          signature: uncertainLeg.signature,
          slot: parsed.slot,
          feeLamports: parsed.feeLamports,
          userAddress: params.userAddress,
        });
      } else if (uncertainLeg.leg === 'recovery_spot') {
        await this.settleConfirmedRecoverySpot({
          op,
          strat,
          signature: uncertainLeg.signature,
          slot: parsed.slot,
          feeLamports: parsed.feeLamports,
          userAddress: params.userAddress,
        });
      } else if (uncertainLeg.leg === 'withdraw' && binding) {
        await this.settleConfirmedWithdraw({
          op,
          strat,
          binding,
          signature: uncertainLeg.signature,
          slot: parsed.slot,
          feeLamports: parsed.feeLamports,
          userAddress: params.userAddress,
        });
      }

      const freshOp = this.coordinator.getOperation(op.operationId)!;
      const freshStrat = freshOp.strategyId ? this.strategies.get(freshOp.strategyId) : strat;
      return serializeBigInts({
        resolved: true,
        resolution: 'CONFIRMED_ON_CHAIN',
        operation: freshOp,
        strategy: freshStrat ?? null,
        uiLabel: projectUiLabel(freshOp),
        permittedRecoveryActions: this.computePermittedRecoveryActions(freshOp),
      });
    }

    if (sigStatus.found && sigStatus.err) {
      this.handleBroadcastError({
        op,
        leg: uncertainLeg.leg,
        err: new ConfirmedTransactionFailureError(
          uncertainLeg.signature,
          sigStatus.slot ?? 0n,
          sigStatus.err,
        ),
      });
      const freshOp = this.coordinator.getOperation(op.operationId)!;
      return serializeBigInts({
        resolved: true,
        resolution: 'CONFIRMED_FAILED_ON_CHAIN',
        operation: freshOp,
        uiLabel: projectUiLabel(freshOp),
        permittedRecoveryActions: this.computePermittedRecoveryActions(freshOp),
      });
    }

    const currentBlockHeight = await this.transport.getBlockHeight();
    if (binding && currentBlockHeight > binding.lastValidBlockHeight) {
      this.service.markLegSubmitted(op.operationId, uncertainLeg.leg, 'EXPIRED');
      const earlierLegSettled =
        (op.operationType === 'ENTER_PAIR' &&
          uncertainLeg.leg === 'perp' &&
          op.spotTxLifecycle === 'CONFIRMED') ||
        (op.operationType === 'EXIT_PAIR' &&
          uncertainLeg.leg === 'spot' &&
          op.perpTxLifecycle === 'CONFIRMED');
      if (earlierLegSettled) {
        op.lifecycle = 'FAILED';
        op.txLifecycle = 'EXPIRED';
        op.hasUnresolvedEffects = true;
        op.failureClassification = 'PARTIAL_EXECUTION';
        op.lastErrorCode = `TX_EXPIRED_BLOCKHEIGHT_${currentBlockHeight.toString()}`;
        this.store.saveOperation(op);
      } else {
        this.service.reconcileTerminal(op.operationId, 'FAILED', 'EXPIRED');
        this.coordinator.setFailureClassification(
          op.operationId,
          'CONFIRMED_TX_FAILURE',
          `TX_EXPIRED_BLOCKHEIGHT_${currentBlockHeight.toString()}`,
        );
      }
      const freshOp = this.coordinator.getOperation(op.operationId)!;
      return serializeBigInts({
        resolved: true,
        resolution: 'EXPIRED_NOT_LANDED',
        currentBlockHeight: currentBlockHeight.toString(),
        lastValidBlockHeight: binding.lastValidBlockHeight.toString(),
        operation: freshOp,
        uiLabel: projectUiLabel(freshOp),
        permittedRecoveryActions: this.computePermittedRecoveryActions(freshOp),
      });
    }

    return serializeBigInts({
      resolved: false,
      resolution: 'STILL_INFLIGHT_BLOCKHASH_VALID',
      currentBlockHeight: currentBlockHeight.toString(),
      lastValidBlockHeight: binding?.lastValidBlockHeight.toString() ?? null,
      operation: op,
      uiLabel: projectUiLabel(op),
      permittedRecoveryActions: this.computePermittedRecoveryActions(op),
    });
  }

  /**
   * Handle browser wallet rejection BEFORE submission cleanly:
   * distinguishes pre-submit rejection from partial execution and NEVER overwrites submitted/unknown legs.
   */
  recordWalletRejection(params: {
    operationId: string;
    leg: 'spot' | 'perp' | 'recovery_spot' | 'withdraw' | 'deposit';
    reason: string;
    userAddress?: string;
  }) {
    const op = this.coordinator.getOperation(params.operationId);
    if (!op) throw new Error(`Unknown operation ${params.operationId}`);
    if (params.userAddress && op.ownerId !== params.userAddress) {
      throw new DomainConflictError(
        'OWNER_MISMATCH',
        `Wallet ${params.userAddress} does not own operation ${op.operationId}`,
      );
    }

    const legState =
      params.leg === 'spot'
        ? op.spotTxLifecycle
        : params.leg === 'perp'
          ? op.perpTxLifecycle
          : params.leg === 'deposit'
            ? op.depositTxLifecycle
            : params.leg === 'withdraw'
              ? op.withdrawTxLifecycle
              : op.recoveryTxLifecycle;
    if (legState === 'SUBMITTED' || legState === 'OBSERVED' || legState === 'CONFIRMED' || legState === 'UNKNOWN') {
      throw new DomainConflictError(
        'CANNOT_REJECT_ALREADY_SUBMITTED_LEG',
        `Leg ${params.leg} is already ${legState} and cannot be recorded as pre-submit rejection`,
      );
    }

    const reasonMsg = `WALLET_REJECTED_${params.leg.toUpperCase()}: ${params.reason}`;
    if (
      (params.leg === 'perp' && op.spotTxLifecycle === 'CONFIRMED') ||
      (op.operationType === 'EXIT_PAIR' && op.perpTxLifecycle === 'CONFIRMED' && params.leg === 'spot')
    ) {
      op.lifecycle = 'FAILED';
      op.txLifecycle = 'FAILED';
      op.hasUnresolvedEffects = true;
      op.failureClassification = 'PARTIAL_EXECUTION';
      op.lastErrorCode = reasonMsg;
      op.updatedAtMs = Date.now();
      this.store.saveOperation(op);
      return serializeBigInts({
        operation: op,
        uiLabel: projectUiLabel(op),
        permittedRecoveryActions: this.computePermittedRecoveryActions(op),
      });
    }

    // No prior spot/perp leg settled -> cleanly fail pre-exposure operation and release reservation
    if (op.spotTxLifecycle === 'NOT_SUBMITTED' && op.perpTxLifecycle === 'NOT_SUBMITTED') {
      if (op.operationType === 'WITHDRAW') {
        // Re-allow future withdrawal attempt on this closed strategy without locking withdrawal flow
        this.service.reconcileTerminal(op.operationId, 'FAILED', 'NOT_SUBMITTED');
        this.coordinator.setFailureClassification(
          op.operationId,
          'WALLET_REJECTED_PRE_SUBMIT',
          reasonMsg,
        );
        return serializeBigInts({
          operation: op,
          uiLabel: projectUiLabel(op),
          permittedRecoveryActions: [],
        });
      }

      const failed = this.service.reconcileTerminal(op.operationId, 'FAILED', 'NOT_SUBMITTED');
      failed.failureClassification = 'WALLET_REJECTED_PRE_SUBMIT';
      failed.lastErrorCode = reasonMsg;
      this.store.saveOperation(failed);

      const strat = op.strategyId
        ? this.strategies.get(op.strategyId)
        : this.findStrategyByOp(op.operationId);
      if (strat && strat.lifecycle === 'ENTERING') {
        const aborted = {
          ...strat,
          lifecycle: 'ABORTED' as const,
          updatedAtMs: Date.now(),
        };
        this.saveStrategy(aborted);
      }

      return serializeBigInts({
        operation: failed,
        uiLabel: projectUiLabel(failed),
        permittedRecoveryActions: [],
      });
    }

    const updated = this.service.markOutcomeUnknown(op.operationId, reasonMsg);
    return serializeBigInts({
      operation: updated,
      uiLabel: projectUiLabel(updated),
      permittedRecoveryActions: this.computePermittedRecoveryActions(updated),
    });
  }

  /**
   * Local Surfpool testing helper ONLY (cheatcode surfnet_timeTravel).
   * Explicitly blocked on non-local RPCs.
   */
  async advanceLocalCooldownSlots(slotsDelta = PHOENIX_WITHDRAW_COOLDOWN_SLOTS + 5n) {
    const newSlot = await this.transport.timeTravelSlots(slotsDelta);
    return { newSlot: newSlot.toString(), advancedBySlots: slotsDelta.toString() };
  }

  private findStrategyByOp(operationId: string): PersistedStrategyRecord | undefined {
    for (const s of this.strategies.values()) {
      if (s.enterOperationId === operationId || s.exitOperationId === operationId) {
        return s;
      }
    }
    return undefined;
  }
}

const g = globalThis as unknown as { __vidaTradeRuntime?: VidaTradeRuntime };

export function getVidaTradeRuntime(): VidaTradeRuntime {
  if (!g.__vidaTradeRuntime) {
    g.__vidaTradeRuntime = new VidaTradeRuntime();
  }
  return g.__vidaTradeRuntime;
}
