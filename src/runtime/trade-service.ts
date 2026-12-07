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
import { LocalSolanaTransport } from '../adapters/rpc.js';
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
  ReconciledSettlementBreakdown,
  StrategyPolicy,
  WithdrawalRecord,
} from '../domain/types.js';
import { VidaSqliteStore } from '../persistence/sqlite-store.js';

export const LOCAL_SURFPOOL_ROUTE_ID = 'surfpool_local_jupiter_v2_phoenix_rise';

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
    });
    this.service.setTrustedRouteCapability(LOCAL_SURFPOOL_ROUTE_ID, 'SIMULATED');

    for (const s of this.store.loadStrategies()) {
      this.strategies.set(s.strategyId, s);
    }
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

    const account: AuthoritativeAccountState = {
      ownerId: userAddress,
      accountRevision: nextRevision,
      availableFreeQuoteAtomic: mainnetUsdcBalanceAtomic,
      withdrawableCollateralAtomic: phoenixTrader.quoteLotCollateral,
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

  async getDashboardState(userAddress?: string) {
    const [marketSnap, currentSlot] = await Promise.all([
      this.phoenix.readLiveSolMarketSnapshot().catch(() => null),
      this.transport.getProcessedSlot().catch(() => 0n),
    ]);

    const walletState = userAddress ? await this.syncAuthoritativeAccount(userAddress).catch(() => null) : null;
    const ops = this.coordinator.listOperations(userAddress);
    const strats = Array.from(this.strategies.values())
      .filter((s) => !userAddress || s.accountId === userAddress)
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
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
    if (
      op.operationType === 'ENTER_PAIR' &&
      (op.hasUnresolvedEffects || op.txLifecycle === 'UNKNOWN') &&
      op.spotTxLifecycle === 'CONFIRMED' &&
      op.perpTxLifecycle !== 'CONFIRMED'
    ) {
      return ['UNWIND_ATTRIBUTED_SPOT_SOL', 'RETRY_REMAINING_PERP_SHORT'];
    }
    if (op.txLifecycle === 'UNKNOWN') {
      return ['RECONCILE_OPERATION'];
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
      fundingInputLabel: `USER SCENARIO INPUT ONLY (${params.scenarioFundingBps.toString()} bps) — Local Phoenix fixture has NO live settled funding rate`,
      fundingCompleteness: 'INCOMPLETE_LOCAL_FIXTURE',
      projectionPreview: {
        status: dryProj.decision.status,
        reasonCodes: dryProj.decision.reasonCodes,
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
    userPaused?: boolean;
  }): Promise<OperationProjection> {
    const synced = await this.syncAuthoritativeAccount(params.userAddress);
    const cachedQuote = params.quoteId ? this.quoteCache.get(params.quoteId) : undefined;
    if (params.operationType === 'ENTER_PAIR' && params.quoteId && !cachedQuote) {
      throw new DomainConflictError('QUOTE_NOT_FOUND', `Quote ${params.quoteId} missing or expired from session cache`);
    }
    if (cachedQuote && cachedQuote.userAddress !== params.userAddress) {
      throw new DomainConflictError('QUOTE_OWNER_MISMATCH', 'Quote bound to different wallet address');
    }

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
        }),
      )
      .digest('hex');

    const proj = this.service.submitAction({
      clientKey: params.clientKey,
      authenticatedActorId: params.userAddress,
      ownerId: params.userAddress,
      routeId: LOCAL_SURFPOOL_ROUTE_ID,
      canonicalPayloadHash: payloadHash,
      operationType: params.operationType,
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
        availableFreeQuoteAtomic: synced.account.availableFreeQuoteAtomic,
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
      const existing = this.strategies.get(stratId);
      if (!existing) {
        this.saveStrategy({
          strategyId: stratId,
          accountId: params.userAddress,
          ownerId: params.userAddress,
          enterOperationId: proj.operation.operationId,
          spotMint: MAINNET_USDC_MINT,
          baseMint: WSOL_MINT,
          perpCollateralMint: PHOENIX_FAKE_USDC_MINT,
          lifecycle: 'ENTERING',
          openingSpotUsdcAtomic: params.requestedNotionalQuoteAtomic,
          perpDepositFakeUsdcAtomic: params.perpDepositFakeUsdcAtomic ?? 0n,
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
          fundingSettledAtomic: null,
          fundingCompleteness: 'INCOMPLETE_LOCAL_FIXTURE',
          userInstructionText: params.userInstructionText,
          updatedAtMs: Date.now(),
        });
      }
    } else if (proj.businessStatus === 'ALLOW' && proj.operation && params.operationType === 'EXIT_PAIR' && params.strategyId) {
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
   * Persists compiled messageBytes in SQLite before returning bytes to browser.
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
      skipQuoteExpiryCheck: params.leg === 'recovery_spot' || params.leg === 'withdraw' || params.leg === 'deposit',
    });

    if (params.leg === 'deposit') {
      const amt = params.depositAmountFakeUsdcAtomic ?? 0n;
      if (amt <= 0n) {
        throw new DomainConflictError('INVALID_DEPOSIT', 'Deposit amount must be positive');
      }
      const prep = await this.phoenix.prepareUnsignedDepositCollateral({
        userAddress: params.userAddress,
        amountAtoms: amt,
      });
      this.service.recordPreparedLegMessage(op.operationId, 'deposit', prep.messageBytesB64);
      return {
        operationId: op.operationId,
        leg: params.leg,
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
        // Fetch fresh build or reuse cached non-expired quote for bound notional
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
        const prep = await this.jupiter.prepareUnsignedSwap(params.userAddress, quote);
        this.service.recordPreparedLegMessage(op.operationId, 'spot', prep.messageBytesB64);
        return {
          operationId: op.operationId,
          leg: params.leg,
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

      // EXIT_PAIR: sell ONLY attributed spot inventory from strategy
      const strat = params.strategyId ? this.strategies.get(params.strategyId) : this.findStrategyByOp(op.operationId);
      if (!strat || strat.attributedSpotAtoms <= 0n) {
        throw new DomainConflictError('NO_ATTRIBUTED_SPOT_INVENTORY', 'No attributed spot SOL available to exit');
      }
      const quote = await this.jupiter.fetchQuoteAndInstructions({
        intent: 'EXIT_SELL_SOL',
        taker: address(params.userAddress),
        inputMint: WSOL_MINT,
        outputMint: MAINNET_USDC_MINT,
        amountAtomic: strat.attributedSpotAtoms,
        slippageBps: params.slippageBps ?? Number(op.maxSlippageBps ?? 150n),
      });
      this.quoteCache.set(quote.quoteId, {
        quote,
        userAddress: params.userAddress,
        intent: 'EXIT_SELL_SOL',
        createdAtMs: quote.quotedAtMs,
      });
      const prep = await this.jupiter.prepareUnsignedSwap(params.userAddress, quote);
      this.service.recordPreparedLegMessage(op.operationId, 'spot', prep.messageBytesB64);
      return {
        operationId: op.operationId,
        leg: params.leg,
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
        this.service.recordPreparedLegMessage(op.operationId, 'perp', prep.messageBytesB64);
        return {
          operationId: op.operationId,
          leg: params.leg,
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

      // EXIT_PAIR: ReduceOnly close
      const traderInfo = await this.phoenix.resolveUserTraderInfo(params.userAddress);
      if (traderInfo.signedBaseLots >= 0n) {
        throw new DomainConflictError(
          'NO_SHORT_POSITION_TO_REDUCE',
          `Expected negative short base lots for reduceOnly exit, got ${traderInfo.signedBaseLots.toString()}`,
        );
      }
      const absLots = -traderInfo.signedBaseLots;
      const baseUnits = formatPhoenixBaseUnitsFromLots(absLots);
      const priceLimitUsd = String(Math.ceil((mkt.bestAskUsd ?? 160) * 1.15));
      const prep = await this.phoenix.prepareUnsignedSolMarketOrder({
        userAddress: params.userAddress,
        side: 'LONG',
        baseUnits,
        priceLimitUsd,
        reduceOnly: true,
      });
      this.service.recordPreparedLegMessage(op.operationId, 'perp', prep.messageBytesB64);
      return {
        operationId: op.operationId,
        leg: params.leg,
        unsignedTxBase64: prep.wireBase64,
        messageBytesB64: prep.messageBytesB64,
        feePayer: prep.feePayer,
        requiredSigners: prep.requiredSigners,
        summary: {
          action: 'PHOENIX_REDUCE_ONLY_CLOSE_SHORT',
          side: 'LONG',
          baseUnits,
          closeLots: absLots.toString(),
          priceLimitUsd,
          reduceOnly: true,
        },
      };
    }

    if (params.leg === 'recovery_spot') {
      const strat = params.strategyId ? this.strategies.get(params.strategyId) : this.findStrategyByOp(op.operationId);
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
      this.service.recordPreparedLegMessage(op.operationId, 'recovery_spot', prep.messageBytesB64);
      return {
        operationId: op.operationId,
        leg: params.leg,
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

    // withdraw leg: calculate attributable remaining strategy collateral from live Trader
    const traderInfo = await this.phoenix.resolveUserTraderInfo(params.userAddress);
    const strat = params.strategyId
      ? this.strategies.get(params.strategyId)
      : this.findStrategyByOp(op.operationId);
    const maxAttributable = traderInfo.quoteLotCollateral;
    const requestedAmount = params.withdrawAmountFakeUsdcAtomic ?? maxAttributable;
    if (requestedAmount <= 0n || requestedAmount > maxAttributable) {
      throw new DomainConflictError(
        'INVALID_WITHDRAW_AMOUNT',
        `Withdraw amount ${requestedAmount.toString()} exceeds available Phoenix collateral ${maxAttributable.toString()}`,
      );
    }

    const prep = await this.phoenix.prepareUnsignedWithdrawCollateral({
      userAddress: params.userAddress,
      amountAtoms: requestedAmount,
    });
    this.service.recordPreparedLegMessage(op.operationId, 'withdraw', prep.messageBytesB64);
    return {
      operationId: op.operationId,
      leg: params.leg,
      strategyId: strat?.strategyId,
      unsignedTxBase64: prep.wireBase64,
      messageBytesB64: prep.messageBytesB64,
      feePayer: prep.feePayer,
      requiredSigners: prep.requiredSigners,
      summary: {
        action: 'PHOENIX_WITHDRAW_STRATEGY_COLLATERAL',
        assetMint: PHOENIX_FAKE_USDC_MINT,
        amountAtomic: requestedAmount.toString(),
      },
    };
  }

  /**
   * Verify user-signed tx bytes, bind canonical signature BEFORE broadcast, submit to Surfpool,
   * reconcile real on-chain receipt + Phoenix Trader state, and transition lifecycle truthfully.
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
    const wireBytes = new Uint8Array(Buffer.from(params.signedTxBase64, 'base64'));
    const verified = await this.service.verifyAndRecordSignedLeg(params.operationId, params.leg, {
      authenticatedActorId: params.userAddress,
      nowMs: Date.now(),
      signedWireBytes: wireBytes,
      submittedSignature: params.submittedSignature,
      skipQuoteExpiryCheck: params.leg === 'recovery_spot' || params.leg === 'withdraw' || params.leg === 'deposit',
    });

    const op = verified.operation;
    let strat = params.strategyId ? this.strategies.get(params.strategyId) : this.findStrategyByOp(op.operationId);
    if (params.leg === 'deposit') {
      const preTrader = await this.phoenix.resolveUserTraderInfo(params.userAddress);
      const txRes = await this.transport.broadcastAndConfirm(verified.wireBase64, verified.signature);
      const postTrader = await this.phoenix.resolveUserTraderInfo(params.userAddress);
      const deltaCollateral = postTrader.quoteLotCollateral - preTrader.quoteLotCollateral;

      this.service.recordLegReceipt({
        operationId: op.operationId,
        leg: 'deposit',
        signature: txRes.signature,
        slot: txRes.slot,
        feeLamports: txRes.feeLamports,
        reconciledCollateralAtomic: postTrader.quoteLotCollateral,
        verifiedAtMs: Date.now(),
      });

      if (strat) {
        this.saveStrategy({
          ...strat,
          perpDepositFakeUsdcAtomic: strat.perpDepositFakeUsdcAtomic + deltaCollateral,
          venueCollateralAfterAtomic: postTrader.quoteLotCollateral,
          perpFeesLamports: strat.perpFeesLamports + txRes.feeLamports,
          updatedAtMs: Date.now(),
        });
      }

      return serializeBigInts({
        operation: op,
        uiLabel: projectUiLabel(op),
        strategy: strat ? this.strategies.get(strat.strategyId) : null,
        txResult: txRes,
        deltaCollateral,
      });
    }

    if (params.leg === 'spot') {
      this.service.markLegSubmitted(op.operationId, 'spot', 'SUBMITTED');
      let txRes;
      try {
        txRes = await this.transport.broadcastAndConfirm(verified.wireBase64, verified.signature);
      } catch (err) {
        this.service.markOutcomeUnknown(
          op.operationId,
          err instanceof Error ? err.message : 'SPOT_BROADCAST_FAILED',
        );
        throw err;
      }

      this.service.markLegSubmitted(op.operationId, 'spot', 'CONFIRMED');
      const parsed = await this.transport.getParsedTransactionReceipt(txRes.signature);
      const extracted = extractSpotFillFromReceipt({
        owner: params.userAddress,
        inputMint: op.operationType === 'ENTER_PAIR' ? MAINNET_USDC_MINT : WSOL_MINT,
        outputMint: op.operationType === 'ENTER_PAIR' ? WSOL_MINT : MAINNET_USDC_MINT,
        receipt: parsed,
      });

      this.service.recordLegReceipt({
        operationId: op.operationId,
        leg: 'spot',
        signature: txRes.signature,
        slot: txRes.slot,
        feeLamports: txRes.feeLamports,
        actualUsdcDeltaAtomic: extracted.actualUsdcDeltaAtomic,
        actualSolDeltaLamports: extracted.actualSolSwapDeltaLamports,
        rentLockedLamports: extracted.netRentLockedLamports,
        verifiedAtMs: Date.now(),
      });

      if (op.operationType === 'ENTER_PAIR' && strat) {
        strat = {
          ...strat,
          attributedSpotAtoms: extracted.actualSolSwapDeltaLamports,
          spotEntryUsdcDeltaAtomic: extracted.actualUsdcDeltaAtomic,
          spotFeesLamports: strat.spotFeesLamports + txRes.feeLamports,
          updatedAtMs: Date.now(),
        };
        this.saveStrategy(strat);
      } else if (op.operationType === 'EXIT_PAIR' && strat) {
        const soldSolAbs =
          extracted.actualSolSwapDeltaLamports < 0n
            ? -extracted.actualSolSwapDeltaLamports
            : 0n;
        const remainingSpot =
          strat.attributedSpotAtoms > soldSolAbs ? strat.attributedSpotAtoms - soldSolAbs : 0n;
        const postExitTrader = await this.phoenix.resolveUserTraderInfo(params.userAddress);

        if (remainingSpot !== 0n || postExitTrader.signedBaseLots !== 0n) {
          this.service.markOutcomeUnknown(op.operationId, 'EXIT_RESIDUAL_REMAINS');
        } else {
          // Verify postconditions + both receipts before SUCCEEDED and CLOSED
          const nextStratState = transitionStrategyLifecycle(
            {
              strategyId: strat.strategyId,
              lifecycle: 'EXITING',
              position: {
                spotBaseAtomic: remainingSpot,
                signedPerpBaseAtomic: postExitTrader.signedBaseAtoms,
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
          strat = {
            ...strat,
            lifecycle: nextStratState.lifecycle,
            attributedSpotAtoms: remainingSpot,
            signedPerpBaseLots: postExitTrader.signedBaseLots,
            signedPerpBaseAtoms: postExitTrader.signedBaseAtoms,
            residualBaseAtoms: 0n,
            spotExitUsdcDeltaAtomic: extracted.actualUsdcDeltaAtomic,
            venueCollateralAfterAtomic: postExitTrader.quoteLotCollateral,
            spotFeesLamports: strat.spotFeesLamports + txRes.feeLamports,
            updatedAtMs: Date.now(),
          };
          this.saveStrategy(strat);

          this.service.reconcileTerminal(op.operationId, 'SUCCEEDED', 'CONFIRMED', {
            postconditionsVerified: true,
            receiptVerified: true,
          });
          await this.syncAuthoritativeAccount(params.userAddress, { bumpRevision: true });

          // Create distinct Strategy Collateral Withdrawal record (CLOSED != PAID)
          const withdrawable = postExitTrader.quoteLotCollateral;
          const processedSlot = await this.transport.getProcessedSlot();
          const wd = this.coordinator.requestWithdrawal({
            withdrawalId: `wd_${strat.strategyId}`,
            operationId: op.operationId,
            strategyId: strat.strategyId,
            accountId: params.userAddress,
            destination: postExitTrader.fakeUsdcAta,
            assetMint: PHOENIX_FAKE_USDC_MINT,
            mode: 'ALL',
            requestedQuoteAtomic: withdrawable,
            availableFreeQuoteAtomic: withdrawable,
            cooldownUnlockSlot: processedSlot + PHOENIX_WITHDRAW_COOLDOWN_SLOTS,
          });
          this.coordinator.advanceWithdrawal(wd.withdrawalId, 'WAITING_VENUE');
        }
      }

      return serializeBigInts({
        operation: op,
        uiLabel: projectUiLabel(op),
        strategy: strat,
        extractedSpotFill: extracted,
        txResult: txRes,
      });
    }

    if (params.leg === 'perp') {
      this.service.markLegSubmitted(op.operationId, 'perp', 'SUBMITTED');
      let txRes;
      try {
        txRes = await this.transport.broadcastAndConfirm(verified.wireBase64, verified.signature);
      } catch (err) {
        this.service.markOutcomeUnknown(
          op.operationId,
          err instanceof Error ? err.message : 'PERP_BROADCAST_FAILED',
        );
        throw err;
      }

      this.service.markLegSubmitted(op.operationId, 'perp', 'CONFIRMED');
      const postTrader = await this.phoenix.resolveUserTraderInfo(params.userAddress);

      this.service.recordLegReceipt({
        operationId: op.operationId,
        leg: 'perp',
        signature: txRes.signature,
        slot: txRes.slot,
        feeLamports: txRes.feeLamports,
        reconciledPerpLots: postTrader.signedBaseLots,
        reconciledCollateralAtomic: postTrader.quoteLotCollateral,
        verifiedAtMs: Date.now(),
      });

      if (op.operationType === 'ENTER_PAIR') {
        if (postTrader.signedBaseLots >= 0n) {
          this.service.markOutcomeUnknown(op.operationId, 'PERP_SHORT_DID_NOT_FILL');
          throw new DomainConflictError(
            'PERP_SHORT_DID_NOT_FILL',
            `Expected negative short position after fill, got ${postTrader.signedBaseLots.toString()}`,
          );
        }

        const spotAtoms = strat?.attributedSpotAtoms ?? op.reconciledSpotAtoms ?? 0n;
        const residual = computeResidualBaseExposure({
          spotBaseAtomic: spotAtoms,
          signedPerpBaseAtomic: postTrader.signedBaseAtoms,
        });
        const posState = {
          spotBaseAtomic: spotAtoms,
          signedPerpBaseAtomic: postTrader.signedBaseAtoms,
          unresolvedOrderCount: postTrader.unresolvedOrderCount,
          venueCollateralQuoteAtomic: postTrader.quoteLotCollateral,
          maintenanceMarginQuoteAtomic: 10_000_000n,
          ownerAcceptedResidualDisposition: false,
        };
        const hedgeState = evaluateHedgePolicy(posState, PHOENIX_SOL_LOT_SIZE_ATOMS, true);
        const marginState = evaluateMarginPolicy(posState, 2000n, true);

        if (strat) {
          const opened: StrategyState = transitionStrategyLifecycle(
            {
              strategyId: strat.strategyId,
              lifecycle: 'ENTERING',
              position: posState,
              hedgePolicyState: hedgeState,
              marginPolicyState: marginState,
            },
            'OPEN',
          );
          strat = {
            ...strat,
            lifecycle: opened.lifecycle,
            signedPerpBaseLots: postTrader.signedBaseLots,
            signedPerpBaseAtoms: postTrader.signedBaseAtoms,
            residualBaseAtoms: residual,
            hedgePolicyState: hedgeState,
            marginPolicyState: marginState,
            venueCollateralAfterAtomic: postTrader.quoteLotCollateral,
            perpFeesLamports: strat.perpFeesLamports + txRes.feeLamports,
            updatedAtMs: Date.now(),
          };
          this.saveStrategy(strat);
        }

        this.service.reconcileTerminal(op.operationId, 'SUCCEEDED', 'CONFIRMED', {
          postconditionsVerified: true,
          receiptVerified: true,
        });
        await this.syncAuthoritativeAccount(params.userAddress, { bumpRevision: true });
      } else if (op.operationType === 'EXIT_PAIR') {
        if (postTrader.signedBaseLots !== 0n) {
          this.service.markOutcomeUnknown(op.operationId, 'PERP_REDUCE_ONLY_INCOMPLETE');
          throw new DomainConflictError(
            'PERP_REDUCE_ONLY_INCOMPLETE',
            `Expected flat 0 perp lots after reduceOnly close, got ${postTrader.signedBaseLots.toString()}`,
          );
        }
        if (strat) {
          strat = {
            ...strat,
            signedPerpBaseLots: postTrader.signedBaseLots,
            signedPerpBaseAtoms: postTrader.signedBaseAtoms,
            venueCollateralAfterAtomic: postTrader.quoteLotCollateral,
            perpFeesLamports: strat.perpFeesLamports + txRes.feeLamports,
            updatedAtMs: Date.now(),
          };
          this.saveStrategy(strat);
        }
      }

      return serializeBigInts({
        operation: op,
        uiLabel: projectUiLabel(op),
        strategy: strat,
        phoenixTrader: postTrader,
        txResult: txRes,
      });
    }

    if (params.leg === 'recovery_spot') {
      const txRes = await this.transport.broadcastAndConfirm(verified.wireBase64, verified.signature);
      const parsed = await this.transport.getParsedTransactionReceipt(txRes.signature);
      const extracted = extractSpotFillFromReceipt({
        owner: params.userAddress,
        inputMint: WSOL_MINT,
        outputMint: MAINNET_USDC_MINT,
        receipt: parsed,
      });

      const receipt: PersistedLegReceipt = {
        operationId: op.operationId,
        leg: 'recovery_spot',
        signature: txRes.signature,
        slot: txRes.slot,
        feeLamports: txRes.feeLamports,
        actualUsdcDeltaAtomic: extracted.actualUsdcDeltaAtomic,
        actualSolDeltaLamports: extracted.actualSolSwapDeltaLamports,
        verifiedAtMs: Date.now(),
      };
      this.service.resolveUnresolvedOperation(op.operationId, {
        outcome: 'FAILED',
        summaryCode: 'RECOVERED_SPOT_UNWOUND',
        recoveryReceipt: receipt,
      });

      if (strat) {
        strat = {
          ...strat,
          lifecycle: 'ABORTED',
          attributedSpotAtoms: 0n,
          spotExitUsdcDeltaAtomic: extracted.actualUsdcDeltaAtomic,
          spotFeesLamports: strat.spotFeesLamports + txRes.feeLamports,
          residualBaseAtoms: 0n,
          updatedAtMs: Date.now(),
        };
        this.saveStrategy(strat);
      }
      await this.syncAuthoritativeAccount(params.userAddress, { bumpRevision: true });

      return serializeBigInts({
        operation: op,
        uiLabel: projectUiLabel(op),
        strategy: strat,
        recoveryReceipt: receipt,
      });
    }

    // withdraw leg with complete strategy collateral settlement & cooldown check
    const wdId = strat ? `wd_${strat.strategyId}` : undefined;
    const preWithdrawTrader = await this.phoenix.resolveUserTraderInfo(params.userAddress);
    const preFakeUsdc = preWithdrawTrader.fakeUsdcWalletBalance;

    let txRes;
    try {
      txRes = await this.transport.broadcastAndConfirm(verified.wireBase64, verified.signature);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'PHOENIX_WITHDRAW_FAILED';
      if (wdId && this.coordinator.getWithdrawal(wdId)) {
        this.coordinator.advanceWithdrawal(wdId, 'WAITING_VENUE', {
          blockedReason: msg.includes('0x') || msg.toLowerCase().includes('cooldown')
            ? 'PHOENIX_150_SLOT_COOLDOWN_ACTIVE'
            : msg,
        });
      }
      throw new DomainConflictError(
        'PHOENIX_WITHDRAW_COOLDOWN_OR_FAILED',
        `PHOENIX_WITHDRAW_COOLDOWN_OR_FAILED: ${msg}`,
      );
    }

    const postWithdrawTrader = await this.phoenix.resolveUserTraderInfo(params.userAddress);
    const deliveredFakeUsdc = postWithdrawTrader.fakeUsdcWalletBalance - preFakeUsdc;
    const requestedWithdraw =
      params.withdrawAmountFakeUsdcAtomic ??
      (preWithdrawTrader.quoteLotCollateral - postWithdrawTrader.quoteLotCollateral);

    if (deliveredFakeUsdc <= 0n || deliveredFakeUsdc !== requestedWithdraw) {
      throw new DomainConflictError(
        'WITHDRAW_DELIVERY_MISMATCH',
        `Expected ${requestedWithdraw.toString()} fakeUsdc delivered, observed ${deliveredFakeUsdc.toString()}`,
      );
    }

    this.service.recordLegReceipt({
      operationId: op.operationId,
      leg: 'withdraw',
      signature: txRes.signature,
      slot: txRes.slot,
      feeLamports: txRes.feeLamports,
      reconciledCollateralAtomic: postWithdrawTrader.quoteLotCollateral,
      verifiedAtMs: Date.now(),
    });

    const openingSpotUsdc = strat?.openingSpotUsdcAtomic ?? 0n;
    const spotExitProceeds = strat?.spotExitUsdcDeltaAtomic ?? 0n;
    const perpBefore = strat?.venueCollateralBeforeAtomic ?? 0n;
    const perpDeposit = strat?.perpDepositFakeUsdcAtomic ?? 0n;
    const perpAfterExit = strat?.venueCollateralAfterAtomic ?? preWithdrawTrader.quoteLotCollateral;
    const perpRealizedPnl = perpAfterExit - (perpBefore + perpDeposit);

    const breakdown: ReconciledSettlementBreakdown = {
      openingSpotUsdcAtomic: openingSpotUsdc,
      openingPerpCollateralAtomic: perpDeposit,
      openingAllocationNote:
        'Jupiter spot USDC (EPjFW...) and Phoenix fixture collateral fakeUsdc (CN3tY...) accounted separately.',
      spotExitProceedsUsdcAtomic: spotExitProceeds,
      spotNetUsdcPnlAtomic: spotExitProceeds - openingSpotUsdc,
      perpCollateralBeforeAtomic: perpBefore + perpDeposit,
      perpCollateralAfterAtomic: perpAfterExit,
      perpRealizedPnlAtomic: perpRealizedPnl,
      settledFundingAtomic: strat?.fundingSettledAtomic ?? null,
      fundingCompleteness: 'INCOMPLETE_LOCAL_FIXTURE',
      valuationCompleteness: 'INCOMPLETE_FUNDING_OR_VALUATION',
      spotTxFeesLamports: strat?.spotFeesLamports ?? 0n,
      perpTxFeesLamports: strat?.perpFeesLamports ?? 0n,
      withdrawalTxFeesLamports: txRes.feeLamports,
      netRentLockedLamports: 0n,
      remainingSpotObligationAtoms: strat?.attributedSpotAtoms ?? 0n,
      remainingPerpObligationLots: postWithdrawTrader.signedBaseLots,
      remainingWithdrawalObligationAtomic: postWithdrawTrader.quoteLotCollateral,
      deliveredOwnerPayoutAtomic: deliveredFakeUsdc,
      payoutAssetMint: PHOENIX_FAKE_USDC_MINT,
      payoutTxSignature: txRes.signature,
    };

    if (wdId && this.coordinator.getWithdrawal(wdId)) {
      this.coordinator.advanceWithdrawal(wdId, 'PAID', {
        deliveredQuoteAtomic: deliveredFakeUsdc,
        payoutTxSignature: txRes.signature,
        blockedReason: '',
        settlementBreakdown: breakdown,
      });
    }

    if (op.operationType === 'WITHDRAW') {
      this.service.reconcileTerminal(op.operationId, 'SUCCEEDED', 'CONFIRMED', {
        postconditionsVerified: true,
        receiptVerified: true,
      });
    }
    await this.syncAuthoritativeAccount(params.userAddress, { bumpRevision: true });

    return serializeBigInts({
      operation: op,
      withdrawal: wdId ? this.coordinator.getWithdrawal(wdId) : null,
      settlementBreakdown: breakdown,
      txResult: txRes,
      deliveredFakeUsdc,
    });
  }

  /**
   * Handle browser wallet rejection or interrupted execution cleanly:
   * marks operation UNKNOWN / REJECTED, keeps reservation held, and surfaces permitted recovery actions.
   */
  recordWalletRejection(params: {
    operationId: string;
    leg: 'spot' | 'perp' | 'recovery_spot' | 'withdraw' | 'deposit';
    reason: string;
  }) {
    const op = this.coordinator.getOperation(params.operationId);
    if (!op) throw new Error(`Unknown operation ${params.operationId}`);

    if (
      (params.leg === 'perp' && op.spotTxLifecycle === 'CONFIRMED') ||
      op.operationType === 'EXIT_PAIR' && op.perpTxLifecycle === 'CONFIRMED' && params.leg === 'spot'
    ) {
      const updated = this.service.markOutcomeUnknown(
        op.operationId,
        `WALLET_REJECTED_${params.leg.toUpperCase()}: ${params.reason}`,
      );
      return serializeBigInts({
        operation: updated,
        uiLabel: projectUiLabel(updated),
        permittedRecoveryActions: this.computePermittedRecoveryActions(updated),
      });
    }

    // No prior settled leg -> cleanly fail pre-exposure operation and release reservation
    if (op.spotTxLifecycle === 'NOT_SUBMITTED' && op.perpTxLifecycle === 'NOT_SUBMITTED') {
      const failed = this.service.reconcileTerminal(op.operationId, 'FAILED', 'NOT_SUBMITTED');
      failed.lastErrorCode = `WALLET_REJECTED_${params.leg.toUpperCase()}: ${params.reason}`;
      this.store.saveOperation(failed);
      return serializeBigInts({
        operation: failed,
        uiLabel: projectUiLabel(failed),
        permittedRecoveryActions: [],
      });
    }

    const updated = this.service.markOutcomeUnknown(
      op.operationId,
      `WALLET_REJECTED_${params.leg.toUpperCase()}: ${params.reason}`,
    );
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
