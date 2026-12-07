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
  buildWithdrawIxsResolved,
  decodeTrader,
  OrderFlags,
  Side,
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
}
