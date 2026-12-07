import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import {
  address,
  AccountRole,
  createKeyPairSignerFromPrivateKeyBytes,
  type Address,
  type Instruction,
  type TransactionSigner,
} from '@solana/kit';
import {
  buildDepositIxsResolved,
  buildMarketOrderPacketFromMarketParams,
  buildPlaceMarketOrderIxResolved,
  buildRegisterTraderIxResolved,
  buildWithdrawIxsResolved,
  decodeOrderbook,
  decodeTrader,
  deriveTraderAddresses,
  OrderFlags,
  Side,
  ticksToUsdWithMarketParams,
  type ActiveTraderBufferAddressArray,
  type Authority,
  type EmberStateAddress,
  type EmberVaultAddress,
  type GlobalConfigurationAddress,
  type GlobalTraderIndexAddressArray,
  type GlobalVaultAddress,
  type LogAuthorityAddress,
  type MarketAddress,
  type MintAddress,
  type PerpAssetMapAddress,
  type PhoenixProgramAddress,
  type SplineCollectionAddress,
  type TokenAccountAddress,
  type TraderAddress,
  type WithdrawQueueAddress,
} from '@ellipsis-labs/rise';
import { roundToLotIncrement } from '../domain/money.js';
import {
  prepareUnsignedTransaction,
  type PreparedUnsignedTransaction,
} from './solana-tx-verify.js';
import type {
  LocalSolanaTransport,
  SignedTransactionEnvelope,
  SubmittedTxResult,
} from './rpc.js';

const require = createRequire(import.meta.url);
const fixture = require('@ellipsis-labs/rise/test-fixtures/default-localnet.json') as {
  keypairBaseSeed: string;
  programs: { phoenixEternal: string; ember: string };
  addresses: {
    globalConfig: string;
    logAuthority: string;
    perpAssetMap: string;
    withdrawQueue: string;
    globalVault: string;
    globalTraderIndex: string[];
    activeTraderBuffer: string[];
    emberState: string;
    emberVault: string;
  };
  mints: { name: string; pubkey: string; decimals: number }[];
  markets: {
    symbol: string;
    orderbook: string;
    spline: string;
    baseLotDecimals: number;
    tickSizeInQuoteLotsPerBaseLot: number;
  }[];
  actors: {
    name: string;
    seed: string;
    pubkey: string;
    traderAccount: string;
    fakeUsdcTokenAccount: string;
    phoenixTokenAccount: string;
  }[];
  signers: { name: string; seed: string; pubkey: string }[];
  actionTemplates: {
    name: string;
    instructions: {
      programId: string;
      accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
      dataBase64: string;
    }[];
  }[];
  setupTransactions: {
    name: string;
    instructions: {
      name: string;
      programId: string;
      accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
      dataBase64: string;
    }[];
  }[];
};

export const PHOENIX_SOL_LOT_SIZE_ATOMS = 10_000_000n; // 0.01 SOL (baseLotDecimals=2)
export const PHOENIX_FAKE_USDC_MINT =
  fixture.mints.find((m) => m.name === 'fakeUsdc')!.pubkey;
export const PHOENIX_CANONICAL_COLLATERAL_MINT =
  fixture.mints.find((m) => m.name === 'phoenixCollateral')!.pubkey;
export const PHOENIX_WITHDRAW_COOLDOWN_SLOTS = 150n;

function seedBytes(seed: string): Uint8Array {
  return new Uint8Array(
    createHash('sha256').update(`${fixture.keypairBaseSeed}-${seed}`).digest(),
  );
}

export interface PhoenixLiveMarketSnapshot {
  readonly symbol: string;
  readonly marketAddress: string;
  readonly status: number;
  readonly bestBidUsd: number | null;
  readonly bestAskUsd: number | null;
  readonly bestBidTicks: bigint | null;
  readonly bestAskTicks: bigint | null;
  readonly tickSizeInQuoteLotsPerBaseLot: bigint;
  readonly midUsd: number | null;
  readonly bidDepthBaseLots: bigint;
  readonly askDepthBaseLots: bigint;
  readonly baseLotDecimals: number;
  readonly lotSizeAtoms: bigint;
  readonly defaultTakerFeeMicro: number;
  readonly orderbookLastUpdateSlot: bigint;
  readonly currentSlot: bigint;
  readonly fundingStatus: 'UNAVAILABLE_LOCAL_FIXTURE';
  readonly observedAtMs: number;
}

export interface UserPhoenixTraderInfo {
  readonly authority: string;
  readonly traderAccount: string;
  readonly fakeUsdcAta: string;
  readonly phoenixCollateralAta: string;
  readonly isOnboarded: boolean;
  readonly signedBaseLots: bigint;
  readonly signedBaseAtoms: bigint;
  readonly quoteLotCollateral: bigint;
  readonly unresolvedOrderCount: number;
  readonly flags: number;
  readonly fakeUsdcWalletBalance: bigint;
}

export interface PhoenixPositionSnapshot {
  readonly traderAccount: string;
  readonly signedBaseLots: bigint;
  readonly signedBaseAtoms: bigint;
  readonly quoteLotCollateral: bigint;
  readonly unresolvedOrderCount: number;
}

export function sizePerpShortFromSpotLamports(spotPurchasedLamports: bigint): {
  readonly lotSizeAtoms: bigint;
  readonly shortBaseLots: bigint;
  readonly hedgedBaseAtoms: bigint;
  readonly unhedgedSpotResidualAtoms: bigint;
  readonly baseUnitsDecimal: string;
} {
  if (spotPurchasedLamports <= 0n) {
    throw new Error('Cannot size perp short from non-positive spot quantity');
  }
  const { rounded, residual } = roundToLotIncrement(
    spotPurchasedLamports,
    PHOENIX_SOL_LOT_SIZE_ATOMS,
  );
  if (rounded <= 0n) {
    throw new Error(
      `Spot quantity ${spotPurchasedLamports.toString()} is below Phoenix 1-lot minimum (${PHOENIX_SOL_LOT_SIZE_ATOMS.toString()})`,
    );
  }
  const shortBaseLots = rounded / PHOENIX_SOL_LOT_SIZE_ATOMS;
  const whole = shortBaseLots / 100n;
  const frac = (shortBaseLots % 100n).toString().padStart(2, '0');
  return {
    lotSizeAtoms: PHOENIX_SOL_LOT_SIZE_ATOMS,
    shortBaseLots,
    hedgedBaseAtoms: rounded,
    unhedgedSpotResidualAtoms: residual,
    baseUnitsDecimal: `${whole.toString()}.${frac}`,
  };
}

export function formatPhoenixBaseUnitsFromLots(baseLotsAbs: bigint): string {
  const whole = baseLotsAbs / 100n;
  const frac = (baseLotsAbs % 100n).toString().padStart(2, '0');
  return `${whole.toString()}.${frac}`;
}

export class PhoenixPriceBoundError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PhoenixPriceBoundError';
  }
}

/**
 * Derive exact tick-aligned conservative execution bound from live orderbook ticks and approved bps.
 * Never uses arbitrary hardcoded fallback prices.
 * - SHORT (Ask): minimum acceptable price ceil(bestBidTicks * (10000 - slippageBps) / 10000)
 * - LONG (Bid):  maximum acceptable price floor(bestAskTicks * (10000 + slippageBps) / 10000)
 */
export function computeConservativePerpPriceBound(params: {
  side: 'SHORT' | 'LONG';
  bestBidTicks: bigint | null;
  bestAskTicks: bigint | null;
  slippageBps: bigint;
  tickSizeInQuoteLotsPerBaseLot: bigint;
  baseLotDecimals: number;
}): {
  readonly referenceTicks: bigint;
  readonly limitTicks: bigint;
  readonly priceLimitUsd: string;
} {
  if (params.slippageBps < 0n || params.slippageBps >= 10_000n) {
    throw new PhoenixPriceBoundError(
      'INVALID_SLIPPAGE_BOUND',
      `Slippage bps ${params.slippageBps.toString()} out of valid [0, 9999] bounds`,
    );
  }
  const refTicks = params.side === 'SHORT' ? params.bestBidTicks : params.bestAskTicks;
  if (refTicks === null || refTicks <= 0n) {
    throw new PhoenixPriceBoundError(
      'MISSING_MARKET_BOOK_PRICE',
      `Phoenix orderbook has no live ${params.side === 'SHORT' ? 'bid' : 'ask'} ticks`,
    );
  }
  const limitTicks =
    params.side === 'SHORT'
      ? (refTicks * (10_000n - params.slippageBps) + 9_999n) / 10_000n
      : (refTicks * (10_000n + params.slippageBps)) / 10_000n;
  if (limitTicks <= 0n) {
    throw new PhoenixPriceBoundError(
      'INVALID_PRICE_LIMIT_TICKS',
      `Computed price limit ticks ${limitTicks.toString()} must be positive`,
    );
  }
  const usd = ticksToUsdWithMarketParams(limitTicks, {
    tickSize: Number(params.tickSizeInQuoteLotsPerBaseLot),
    baseLotsDecimals: params.baseLotDecimals,
  });
  return {
    referenceTicks: refTicks,
    limitTicks,
    priceLimitUsd: usd.toFixed(6),
  };
}

export class PhoenixPerpLocalAdapter {
  private signersByAddress = new Map<string, TransactionSigner>();
  private payer!: TransactionSigner;

  constructor(private readonly transport: LocalSolanaTransport) {}

  async initLocalSigners(): Promise<void> {
    if (this.signersByAddress.size > 0) return;
    for (const s of fixture.signers) {
      const kp = await createKeyPairSignerFromPrivateKeyBytes(seedBytes(s.seed));
      this.signersByAddress.set(kp.address, kp);
      if (s.seed === 'payer') {
        this.payer = kp;
      }
    }
  }

  getActor(actorName: string): {
    signer: TransactionSigner;
    traderAccount: string;
    fakeUsdcTokenAccount: string;
    phoenixTokenAccount: string;
  } {
    const actor = fixture.actors.find((a) => a.name === actorName);
    if (!actor) throw new Error(`Unknown fixture actor ${actorName}`);
    const signer = this.signersByAddress.get(actor.pubkey);
    if (!signer) throw new Error(`Signer not loaded for ${actorName}`);
    return {
      signer,
      traderAccount: actor.traderAccount,
      fakeUsdcTokenAccount: actor.fakeUsdcTokenAccount,
      phoenixTokenAccount: actor.phoenixTokenAccount,
    };
  }

  async refreshLocalOracleAndSpline(): Promise<void> {
    await this.initLocalSigners();
    for (const tplName of ['oracleSetPrices', 'splineUpdatePrices']) {
      const tpl = fixture.actionTemplates.find((t) => t.name === tplName);
      if (!tpl) continue;
      const ixs: Instruction[] = tpl.instructions.map((ix) => ({
        programAddress: address(ix.programId),
        accounts: ix.accounts.map((a) => {
          const signer = a.isSigner ? this.signersByAddress.get(a.pubkey) : undefined;
          return {
            address: address(a.pubkey) as Address,
            role: a.isSigner
              ? a.isWritable
                ? AccountRole.WRITABLE_SIGNER
                : AccountRole.READONLY_SIGNER
              : a.isWritable
                ? AccountRole.WRITABLE
                : AccountRole.READONLY,
            ...(signer ? { signer } : {}),
          };
        }),
        data: new Uint8Array(Buffer.from(ix.dataBase64, 'base64')),
      }));
      await this.transport.sendAndConfirm(this.payer, ixs);
    }
  }

  async readSolPosition(actorName: string): Promise<PhoenixPositionSnapshot> {
    const actor = fixture.actors.find((a) => a.name === actorName);
    if (!actor) throw new Error(`Unknown actor ${actorName}`);
    const market = fixture.markets.find((m) => m.symbol === 'SOL')!;
    const bytes = await this.transport.getAccountBytes(address(actor.traderAccount));
    if (!bytes) {
      throw new Error(`Trader account ${actor.traderAccount} not found on Surfpool`);
    }
    const decoded = decodeTrader(bytes);
    const solMarketIdx = BigInt(fixture.markets.findIndex((m) => m.symbol === 'SOL'));
    const entry = decoded.positions.entries.find((e) => e.key === solMarketIdx);
    const signedBaseLots = entry ? entry.value.baseLotPosition : 0n;
    const lotScale = 10n ** BigInt(9 - market.baseLotDecimals);
    return {
      traderAccount: actor.traderAccount,
      signedBaseLots,
      signedBaseAtoms: signedBaseLots * lotScale,
      quoteLotCollateral: decoded.state.quoteLotCollateral,
      unresolvedOrderCount: decoded.occupiedConditionalOrderIndices.length,
    };
  }

  async readActorFakeUsdcBalance(actorName: string): Promise<bigint> {
    const actor = fixture.actors.find((a) => a.name === actorName);
    if (!actor) throw new Error(`Unknown actor ${actorName}`);
    return this.transport.getTokenBalance(
      address(actor.pubkey),
      address(PHOENIX_FAKE_USDC_MINT),
    );
  }

  async signSolMarketOrder(params: {
    actorName: string;
    side: 'SHORT' | 'LONG';
    baseUnits: string;
    priceLimitUsd: string;
    reduceOnly: boolean;
  }): Promise<SignedTransactionEnvelope> {
    await this.initLocalSigners();
    await this.refreshLocalOracleAndSpline();

    if (params.reduceOnly) {
      const pos = await this.readSolPosition(params.actorName);
      if (pos.signedBaseLots === 0n) {
        throw new Error('REDUCE_ONLY_NO_POSITION: Cannot place reduceOnly exit when position is flat');
      }
      if (params.side === 'LONG' && pos.signedBaseLots > 0n) {
        throw new Error('REDUCE_ONLY_WRONG_SIDE: Cannot bid to reduce an already long position');
      }
      if (params.side === 'SHORT' && pos.signedBaseLots < 0n) {
        throw new Error('REDUCE_ONLY_WRONG_SIDE: Cannot ask to reduce an already short position');
      }
    }

    const { signer, traderAccount } = this.getActor(params.actorName);
    const market = fixture.markets.find((m) => m.symbol === 'SOL')!;
    const orderPacket = buildMarketOrderPacketFromMarketParams(
      {
        side: params.side === 'LONG' ? Side.Bid : Side.Ask,
        priceLimitUsd: params.priceLimitUsd,
        baseUnits: params.baseUnits,
        minBaseUnitsToFill: params.baseUnits,
        orderFlags: params.reduceOnly ? OrderFlags.ReduceOnly : OrderFlags.None,
      },
      {
        tickSize: market.tickSizeInQuoteLotsPerBaseLot,
        baseLotsDecimals: market.baseLotDecimals,
      },
    );

    const ix = buildPlaceMarketOrderIxResolved({
      exchange: {
        phoenixProgramAddress: fixture.programs.phoenixEternal as PhoenixProgramAddress,
        logAuthorityAddress: fixture.addresses.logAuthority as LogAuthorityAddress,
        globalConfigurationAddress: fixture.addresses.globalConfig as GlobalConfigurationAddress,
        perpAssetMap: fixture.addresses.perpAssetMap as PerpAssetMapAddress,
        globalTraderIndex: fixture.addresses.globalTraderIndex as GlobalTraderIndexAddressArray,
        activeTraderBuffer: fixture.addresses.activeTraderBuffer as ActiveTraderBufferAddressArray,
      },
      market: {
        marketAddress: market.orderbook as MarketAddress,
        splineCollection: market.spline as SplineCollectionAddress,
      },
      trader: {
        authority: signer.address as Authority,
        traderAccount: traderAccount as TraderAddress,
      },
      orderPacket,
    });

    const signedIx: Instruction = {
      programAddress: ix.programAddress as Address,
      accounts: ix.accounts.map((a) => {
        const isSigner =
          a.role === AccountRole.WRITABLE_SIGNER || a.role === AccountRole.READONLY_SIGNER;
        const s = isSigner ? this.signersByAddress.get(a.address) : undefined;
        return {
          address: a.address as Address,
          role: a.role,
          ...(s ? { signer: s } : {}),
        };
      }),
      data: ix.data,
    };

    return this.transport.signOnly(this.payer, [signedIx]);
  }

  async broadcastSignedOrder(
    signed: SignedTransactionEnvelope,
  ): Promise<SubmittedTxResult> {
    return this.transport.broadcastAndConfirm(signed.wireBase64, signed.signature);
  }

  async depositCollateral(params: {
    actorName: string;
    amountAtoms: bigint;
  }): Promise<SubmittedTxResult> {
    await this.initLocalSigners();
    const actor = this.getActor(params.actorName);
    const built = buildDepositIxsResolved({
      feePayer: this.payer.address as Authority,
      exchange: {
        phoenixProgramAddress: fixture.programs.phoenixEternal as PhoenixProgramAddress,
        logAuthorityAddress: fixture.addresses.logAuthority as LogAuthorityAddress,
        globalConfigurationAddress: fixture.addresses.globalConfig as GlobalConfigurationAddress,
        canonicalMint: PHOENIX_CANONICAL_COLLATERAL_MINT as MintAddress,
        usdcMint: PHOENIX_FAKE_USDC_MINT as MintAddress,
        globalVault: fixture.addresses.globalVault as GlobalVaultAddress,
        globalTraderIndex: fixture.addresses.globalTraderIndex as GlobalTraderIndexAddressArray,
        activeTraderBuffer: fixture.addresses.activeTraderBuffer as ActiveTraderBufferAddressArray,
        emberState: fixture.addresses.emberState as EmberStateAddress,
        emberVault: fixture.addresses.emberVault as EmberVaultAddress,
      },
      trader: {
        authority: actor.signer.address as Authority,
        traderAccount: actor.traderAccount as TraderAddress,
        usdcTokenAccount: actor.fakeUsdcTokenAccount as TokenAccountAddress,
        phoenixTokenAccount: actor.phoenixTokenAccount as TokenAccountAddress,
      },
      amount: params.amountAtoms,
    });

    const signedIxs: Instruction[] = built.instructions.map((ix) => ({
      programAddress: ix.programAddress as Address,
      accounts: ix.accounts.map((a) => {
        const isSigner =
          a.role === AccountRole.WRITABLE_SIGNER || a.role === AccountRole.READONLY_SIGNER;
        const s = isSigner ? this.signersByAddress.get(a.address) : undefined;
        return {
          address: a.address as Address,
          role: a.role,
          ...(s ? { signer: s } : {}),
        };
      }),
      data: ix.data,
    }));

    return this.transport.sendAndConfirm(this.payer, signedIxs);
  }

  async withdrawCollateral(params: {
    actorName: string;
    amountAtoms: bigint;
  }): Promise<SubmittedTxResult> {
    await this.initLocalSigners();
    await this.refreshLocalOracleAndSpline();
    const actor = this.getActor(params.actorName);
    const built = buildWithdrawIxsResolved({
      feePayer: this.payer.address as Authority,
      exchange: {
        phoenixProgramAddress: fixture.programs.phoenixEternal as PhoenixProgramAddress,
        logAuthorityAddress: fixture.addresses.logAuthority as LogAuthorityAddress,
        globalConfigurationAddress: fixture.addresses.globalConfig as GlobalConfigurationAddress,
        canonicalMint: PHOENIX_CANONICAL_COLLATERAL_MINT as MintAddress,
        usdcMint: PHOENIX_FAKE_USDC_MINT as MintAddress,
        perpAssetMap: fixture.addresses.perpAssetMap as PerpAssetMapAddress,
        globalVault: fixture.addresses.globalVault as GlobalVaultAddress,
        withdrawQueue: fixture.addresses.withdrawQueue as WithdrawQueueAddress,
        globalTraderIndex: fixture.addresses.globalTraderIndex as GlobalTraderIndexAddressArray,
        activeTraderBuffer: fixture.addresses.activeTraderBuffer as ActiveTraderBufferAddressArray,
        emberState: fixture.addresses.emberState as EmberStateAddress,
        emberVault: fixture.addresses.emberVault as EmberVaultAddress,
      },
      trader: {
        authority: actor.signer.address as Authority,
        traderAccount: actor.traderAccount as TraderAddress,
        usdcTokenAccount: actor.fakeUsdcTokenAccount as TokenAccountAddress,
        phoenixTokenAccount: actor.phoenixTokenAccount as TokenAccountAddress,
      },
      amount: params.amountAtoms,
    });

    const signedIxs: Instruction[] = built.instructions.map((ix) => ({
      programAddress: ix.programAddress as Address,
      accounts: ix.accounts.map((a) => {
        const isSigner =
          a.role === AccountRole.WRITABLE_SIGNER || a.role === AccountRole.READONLY_SIGNER;
        const s = isSigner ? this.signersByAddress.get(a.address) : undefined;
        return {
          address: a.address as Address,
          role: a.role,
          ...(s ? { signer: s } : {}),
        };
      }),
      data: ix.data,
    }));

    return this.transport.sendAndConfirm(this.payer, signedIxs);
  }

  /**
   * Read live Phoenix SOL-PERP orderbook and slot state from Surfpool.
   * Never fabricates live funding rates when local fixture has no funding settlement stream.
   */
  async readLiveSolMarketSnapshot(): Promise<PhoenixLiveMarketSnapshot> {
    const market = fixture.markets.find((m) => m.symbol === 'SOL')!;
    const bytes = await this.transport.getAccountBytes(address(market.orderbook));
    if (!bytes) {
      throw new Error(`Phoenix SOL orderbook ${market.orderbook} not found on local RPC`);
    }
    const ob = decodeOrderbook(bytes);
    const currentSlot = await this.transport.getProcessedSlot();
    const mp = {
      tickSize: Number(ob.header.tickSizeInQuoteLotsPerBaseLot),
      baseLotsDecimals: ob.header.baseLotsDecimals,
    };
    const topBid = ob.bids[0];
    const topAsk = ob.asks[0];
    const bestBidTicks = topBid ? BigInt(topBid.orderId.priceInTicks) : null;
    const bestAskTicks = topAsk ? BigInt(topAsk.orderId.priceInTicks) : null;
    const bestBidUsd = topBid ? ticksToUsdWithMarketParams(topBid.orderId.priceInTicks, mp) : null;
    const bestAskUsd = topAsk ? ticksToUsdWithMarketParams(topAsk.orderId.priceInTicks, mp) : null;
    const midUsd =
      bestBidUsd !== null && bestAskUsd !== null ? (bestBidUsd + bestAskUsd) / 2 : null;
    const lotScale = 10n ** BigInt(9 - ob.header.baseLotsDecimals);

    return {
      symbol: ob.header.assetSymbol,
      marketAddress: market.orderbook,
      status: ob.header.marketStatus,
      bestBidUsd,
      bestAskUsd,
      bestBidTicks,
      bestAskTicks,
      tickSizeInQuoteLotsPerBaseLot: BigInt(ob.header.tickSizeInQuoteLotsPerBaseLot),
      midUsd,
      bidDepthBaseLots: ob.bids.reduce((acc, b) => acc + b.order.numBaseLotsRemaining, 0n),
      askDepthBaseLots: ob.asks.reduce((acc, a) => acc + a.order.numBaseLotsRemaining, 0n),
      baseLotDecimals: ob.header.baseLotsDecimals,
      lotSizeAtoms: lotScale,
      defaultTakerFeeMicro: ob.header.defaultTakerFeeMicro,
      orderbookLastUpdateSlot: ob.header.sequenceNumber.lastUpdateSlot,
      currentSlot,
      fundingStatus: 'UNAVAILABLE_LOCAL_FIXTURE',
      observedAtMs: Date.now(),
    };
  }

  /**
   * Resolve Phoenix Trader PDA, ATAs, and live decoded on-chain state for ANY user wallet pubkey.
   */
  async resolveUserTraderInfo(userAddress: string): Promise<UserPhoenixTraderInfo> {
    const owner = address(userAddress);
    const derived = deriveTraderAddresses(
      owner as Authority,
      0,
      0,
      fixture.programs.phoenixEternal as PhoenixProgramAddress,
    );
    const traderAccount = await derived.traderAccount();
    const fakeUsdcAta = await this.transport.findAssociatedTokenAddress(
      owner,
      address(PHOENIX_FAKE_USDC_MINT),
    );
    const phoenixCollateralAta = await this.transport.findAssociatedTokenAddress(
      owner,
      address(PHOENIX_CANONICAL_COLLATERAL_MINT),
    );

    const [traderBytes, fakeUsdcWalletBalance] = await Promise.all([
      this.transport.getAccountBytes(traderAccount),
      this.transport.getTokenBalance(owner, address(PHOENIX_FAKE_USDC_MINT)),
    ]);

    if (!traderBytes) {
      return {
        authority: userAddress,
        traderAccount,
        fakeUsdcAta,
        phoenixCollateralAta,
        isOnboarded: false,
        signedBaseLots: 0n,
        signedBaseAtoms: 0n,
        quoteLotCollateral: 0n,
        unresolvedOrderCount: 0,
        flags: 0,
        fakeUsdcWalletBalance,
      };
    }

    const decoded = decodeTrader(traderBytes);
    const market = fixture.markets.find((m) => m.symbol === 'SOL')!;
    const solMarketIdx = BigInt(fixture.markets.findIndex((m) => m.symbol === 'SOL'));
    const entry = decoded.positions.entries.find((e) => e.key === solMarketIdx);
    const signedBaseLots = entry ? entry.value.baseLotPosition : 0n;
    const lotScale = 10n ** BigInt(9 - market.baseLotDecimals);

    return {
      authority: userAddress,
      traderAccount,
      fakeUsdcAta,
      phoenixCollateralAta,
      isOnboarded: true,
      signedBaseLots,
      signedBaseAtoms: signedBaseLots * lotScale,
      quoteLotCollateral: decoded.state.quoteLotCollateral,
      unresolvedOrderCount: decoded.occupiedConditionalOrderIndices.length,
      flags: decoded.state.flags,
      fakeUsdcWalletBalance,
    };
  }

  /**
   * Local Phoenix venue onboarding for a separate user-controlled wallet.
   * Fixture admin (`payer`) performs ONLY admin-gated registration & capability bits + optional local test faucet seeding.
   * Fixture admin NEVER signs trades, swaps, deposits, or withdrawals for the user wallet.
   */
  async onboardUserWallet(params: {
    userAddress: string;
    fundMinSol?: boolean;
    seedFakeUsdcAtomic?: bigint;
    seedMainnetUsdcAtomic?: bigint;
  }): Promise<{
    traderAccount: string;
    onboardTxSig?: string;
    faucetSeeded: boolean;
  }> {
    await this.initLocalSigners();
    const owner = address(params.userAddress);
    const info = await this.resolveUserTraderInfo(params.userAddress);

    if (params.fundMinSol) {
      const currentSol = await this.transport.getSolBalance(owner);
      if (currentSol < 1_000_000_000n) {
        await this.transport.airdropLocal(owner, 2_000_000_000n);
      }
    }

    let faucetSeeded = false;
    if (params.seedFakeUsdcAtomic && params.seedFakeUsdcAtomic > 0n) {
      await this.transport.rawRpcCall('surfnet_setTokenAccount', [
        params.userAddress,
        PHOENIX_FAKE_USDC_MINT,
        { amount: Number(params.seedFakeUsdcAtomic), state: 'initialized' },
      ]);
      faucetSeeded = true;
    }
    if (params.seedMainnetUsdcAtomic && params.seedMainnetUsdcAtomic > 0n) {
      await this.transport.rawRpcCall('surfnet_setTokenAccount', [
        params.userAddress,
        'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
        { amount: Number(params.seedMainnetUsdcAtomic), state: 'initialized' },
      ]);
      faucetSeeded = true;
    }

    if (info.isOnboarded) {
      return { traderAccount: info.traderAccount, faucetSeeded };
    }

    const createAtaIdempotent = (mintAddr: string, ataAddr: string): Instruction => ({
      programAddress: address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'),
      accounts: [
        { address: this.payer.address, role: AccountRole.WRITABLE_SIGNER, ...({ signer: this.payer } as Record<string, unknown>) },
        { address: address(ataAddr), role: AccountRole.WRITABLE },
        { address: owner, role: AccountRole.READONLY },
        { address: address(mintAddr), role: AccountRole.READONLY },
        { address: address('11111111111111111111111111111111'), role: AccountRole.READONLY },
        { address: address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'), role: AccountRole.READONLY },
      ],
      data: new Uint8Array([1]),
    });

    const regIx = buildRegisterTraderIxResolved({
      exchange: {
        phoenixProgramAddress: fixture.programs.phoenixEternal as PhoenixProgramAddress,
        logAuthorityAddress: fixture.addresses.logAuthority as LogAuthorityAddress,
        globalConfigurationAddress: fixture.addresses.globalConfig as GlobalConfigurationAddress,
      },
      trader: {
        payer: this.payer.address as Authority,
        authority: owner as Authority,
        traderAccount: info.traderAccount as TraderAddress,
      },
      maxPositions: 32n,
      traderPdaIndex: 0,
      traderSubaccountIndex: 0,
    });

    const tplEn = fixture.setupTransactions
      .find((t) => t.name === 'seedTaker0Collateral')
      ?.instructions.find((i) => i.name === 'enableTaker0TraderCapabilities');
    if (!tplEn) {
      throw new Error('Missing enableTraderCapabilities template in Phoenix fixture');
    }

    const enIx: Instruction = {
      programAddress: address(tplEn.programId),
      accounts: tplEn.accounts.map((a, idx) =>
        idx === 5
          ? { address: address(info.traderAccount), role: AccountRole.WRITABLE }
          : {
              address: address(a.pubkey),
              role: a.isSigner
                ? AccountRole.READONLY_SIGNER
                : a.isWritable
                  ? AccountRole.WRITABLE
                  : AccountRole.READONLY,
              ...(a.isSigner ? { signer: this.payer } : {}),
            },
      ),
      data: new Uint8Array(Buffer.from(tplEn.dataBase64, 'base64')),
    };

    const regSignedIx: Instruction = {
      programAddress: regIx.programAddress as Address,
      accounts: regIx.accounts.map((a) => ({
        address: a.address as Address,
        role: a.role,
        ...(a.address === this.payer.address ? { signer: this.payer } : {}),
      })),
      data: regIx.data,
    };

    const tx = await this.transport.sendAndConfirm(this.payer, [
      createAtaIdempotent(PHOENIX_FAKE_USDC_MINT, info.fakeUsdcAta),
      createAtaIdempotent(PHOENIX_CANONICAL_COLLATERAL_MINT, info.phoenixCollateralAta),
      regSignedIx,
      enIx,
    ]);

    return {
      traderAccount: info.traderAccount,
      onboardTxSig: tx.signature,
      faucetSeeded,
    };
  }

  /**
   * Prepare an UNSIGNED collateral deposit tx for the browser wallet (`feePayer` & `authority` = userAddress).
   */
  async prepareUnsignedDepositCollateral(params: {
    userAddress: string;
    amountAtoms: bigint;
  }): Promise<PreparedUnsignedTransaction> {
    const info = await this.resolveUserTraderInfo(params.userAddress);
    if (!info.isOnboarded) {
      throw new Error(`PHOENIX_TRADER_NOT_ONBOARDED: Onboard ${params.userAddress} on local Phoenix first`);
    }
    const built = buildDepositIxsResolved({
      feePayer: params.userAddress as Authority,
      exchange: {
        phoenixProgramAddress: fixture.programs.phoenixEternal as PhoenixProgramAddress,
        logAuthorityAddress: fixture.addresses.logAuthority as LogAuthorityAddress,
        globalConfigurationAddress: fixture.addresses.globalConfig as GlobalConfigurationAddress,
        canonicalMint: PHOENIX_CANONICAL_COLLATERAL_MINT as MintAddress,
        usdcMint: PHOENIX_FAKE_USDC_MINT as MintAddress,
        globalVault: fixture.addresses.globalVault as GlobalVaultAddress,
        globalTraderIndex: fixture.addresses.globalTraderIndex as GlobalTraderIndexAddressArray,
        activeTraderBuffer: fixture.addresses.activeTraderBuffer as ActiveTraderBufferAddressArray,
        emberState: fixture.addresses.emberState as EmberStateAddress,
        emberVault: fixture.addresses.emberVault as EmberVaultAddress,
      },
      trader: {
        authority: params.userAddress as Authority,
        traderAccount: info.traderAccount as TraderAddress,
        usdcTokenAccount: info.fakeUsdcAta as TokenAccountAddress,
        phoenixTokenAccount: info.phoenixCollateralAta as TokenAccountAddress,
      },
      amount: params.amountAtoms,
    });

    const instructions: Instruction[] = built.instructions.map((ix) => ({
      programAddress: ix.programAddress as Address,
      accounts: ix.accounts.map((a) => ({
        address: a.address as Address,
        role: a.role,
      })),
      data: ix.data,
    }));

    return prepareUnsignedTransaction({
      transport: this.transport,
      feePayer: params.userAddress,
      instructions,
    });
  }

  /**
   * Prepare an UNSIGNED SOL-PERP market order for the browser wallet (`feePayer` & `authority` = userAddress).
   * Server refreshes oracle/spline first; NO fixture key ever signs the user's order.
   */
  async prepareUnsignedSolMarketOrder(params: {
    userAddress: string;
    side: 'SHORT' | 'LONG';
    baseUnits: string;
    priceLimitUsd: string;
    reduceOnly: boolean;
    expectedPriceInTicks?: bigint;
  }): Promise<PreparedUnsignedTransaction> {
    await this.refreshLocalOracleAndSpline();
    const info = await this.resolveUserTraderInfo(params.userAddress);
    if (!info.isOnboarded) {
      throw new Error(`PHOENIX_TRADER_NOT_ONBOARDED: Onboard ${params.userAddress} on local Phoenix first`);
    }

    if (params.reduceOnly) {
      if (info.signedBaseLots === 0n) {
        throw new Error('REDUCE_ONLY_NO_POSITION: Cannot place reduceOnly exit when position is flat');
      }
      if (params.side === 'LONG' && info.signedBaseLots > 0n) {
        throw new Error('REDUCE_ONLY_WRONG_SIDE: Cannot bid to reduce an already long position');
      }
      if (params.side === 'SHORT' && info.signedBaseLots < 0n) {
        throw new Error('REDUCE_ONLY_WRONG_SIDE: Cannot ask to reduce an already short position');
      }
    }

    const market = fixture.markets.find((m) => m.symbol === 'SOL')!;
    const orderPacket = buildMarketOrderPacketFromMarketParams(
      {
        side: params.side === 'LONG' ? Side.Bid : Side.Ask,
        priceLimitUsd: params.priceLimitUsd,
        baseUnits: params.baseUnits,
        minBaseUnitsToFill: params.baseUnits,
        orderFlags: params.reduceOnly ? OrderFlags.ReduceOnly : OrderFlags.None,
      },
      {
        tickSize: market.tickSizeInQuoteLotsPerBaseLot,
        baseLotsDecimals: market.baseLotDecimals,
      },
    );
    if (
      params.expectedPriceInTicks !== undefined &&
      (orderPacket.priceInTicks === null ||
        BigInt(orderPacket.priceInTicks) !== params.expectedPriceInTicks)
    ) {
      throw new PhoenixPriceBoundError(
        'PRICE_TICK_MISMATCH',
        `Encoded packet priceInTicks ${String(orderPacket.priceInTicks)} !== expected conservative bound ${params.expectedPriceInTicks.toString()}`,
      );
    }

    const ix = buildPlaceMarketOrderIxResolved({
      exchange: {
        phoenixProgramAddress: fixture.programs.phoenixEternal as PhoenixProgramAddress,
        logAuthorityAddress: fixture.addresses.logAuthority as LogAuthorityAddress,
        globalConfigurationAddress: fixture.addresses.globalConfig as GlobalConfigurationAddress,
        perpAssetMap: fixture.addresses.perpAssetMap as PerpAssetMapAddress,
        globalTraderIndex: fixture.addresses.globalTraderIndex as GlobalTraderIndexAddressArray,
        activeTraderBuffer: fixture.addresses.activeTraderBuffer as ActiveTraderBufferAddressArray,
      },
      market: {
        marketAddress: market.orderbook as MarketAddress,
        splineCollection: market.spline as SplineCollectionAddress,
      },
      trader: {
        authority: params.userAddress as Authority,
        traderAccount: info.traderAccount as TraderAddress,
      },
      orderPacket,
    });

    const unsignedIx: Instruction = {
      programAddress: ix.programAddress as Address,
      accounts: ix.accounts.map((a) => ({
        address: a.address as Address,
        role: a.role,
      })),
      data: ix.data,
    };

    return prepareUnsignedTransaction({
      transport: this.transport,
      feePayer: params.userAddress,
      instructions: [unsignedIx],
    });
  }

  /**
   * Prepare an UNSIGNED Phoenix collateral withdrawal tx for the browser wallet (`feePayer` & `authority` = userAddress).
   */
  async prepareUnsignedWithdrawCollateral(params: {
    userAddress: string;
    amountAtoms: bigint;
  }): Promise<PreparedUnsignedTransaction> {
    await this.refreshLocalOracleAndSpline();
    const info = await this.resolveUserTraderInfo(params.userAddress);
    if (!info.isOnboarded) {
      throw new Error(`PHOENIX_TRADER_NOT_ONBOARDED: Onboard ${params.userAddress} on local Phoenix first`);
    }
    const built = buildWithdrawIxsResolved({
      feePayer: params.userAddress as Authority,
      exchange: {
        phoenixProgramAddress: fixture.programs.phoenixEternal as PhoenixProgramAddress,
        logAuthorityAddress: fixture.addresses.logAuthority as LogAuthorityAddress,
        globalConfigurationAddress: fixture.addresses.globalConfig as GlobalConfigurationAddress,
        canonicalMint: PHOENIX_CANONICAL_COLLATERAL_MINT as MintAddress,
        usdcMint: PHOENIX_FAKE_USDC_MINT as MintAddress,
        perpAssetMap: fixture.addresses.perpAssetMap as PerpAssetMapAddress,
        globalVault: fixture.addresses.globalVault as GlobalVaultAddress,
        withdrawQueue: fixture.addresses.withdrawQueue as WithdrawQueueAddress,
        globalTraderIndex: fixture.addresses.globalTraderIndex as GlobalTraderIndexAddressArray,
        activeTraderBuffer: fixture.addresses.activeTraderBuffer as ActiveTraderBufferAddressArray,
        emberState: fixture.addresses.emberState as EmberStateAddress,
        emberVault: fixture.addresses.emberVault as EmberVaultAddress,
      },
      trader: {
        authority: params.userAddress as Authority,
        traderAccount: info.traderAccount as TraderAddress,
        usdcTokenAccount: info.fakeUsdcAta as TokenAccountAddress,
        phoenixTokenAccount: info.phoenixCollateralAta as TokenAccountAddress,
      },
      amount: params.amountAtoms,
    });

    const instructions: Instruction[] = built.instructions.map((ix) => ({
      programAddress: ix.programAddress as Address,
      accounts: ix.accounts.map((a) => ({
        address: a.address as Address,
        role: a.role,
      })),
      data: ix.data,
    }));

    return prepareUnsignedTransaction({
      transport: this.transport,
      feePayer: params.userAddress,
      instructions,
    });
  }
}
