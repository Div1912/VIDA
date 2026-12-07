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
  buildMarketOrderPacketFromMarketParams,
  buildPlaceMarketOrderIxResolved,
  decodeTrader,
  Side,
  type ActiveTraderBufferAddressArray,
  type Authority,
  type GlobalConfigurationAddress,
  type GlobalTraderIndexAddressArray,
  type LogAuthorityAddress,
  type MarketAddress,
  type PerpAssetMapAddress,
  type PhoenixProgramAddress,
  type SplineCollectionAddress,
  type TraderAddress,
} from '@ellipsis-labs/rise';
import type { LocalSolanaTransport, SubmittedTxResult } from './rpc.js';

const require = createRequire(import.meta.url);
const fixture = require('@ellipsis-labs/rise/test-fixtures/default-localnet.json') as {
  keypairBaseSeed: string;
  programs: { phoenixEternal: string };
  addresses: {
    globalConfig: string;
    logAuthority: string;
    perpAssetMap: string;
    globalTraderIndex: string[];
    activeTraderBuffer: string[];
  };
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

function seedBytes(seed: string): Uint8Array {
  return new Uint8Array(
    createHash('sha256').update(`${fixture.keypairBaseSeed}-${seed}`).digest(),
  );
}

export interface PhoenixPositionSnapshot {
  readonly traderAccount: string;
  readonly signedBaseLots: bigint;
  readonly signedBaseAtoms: bigint;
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
  } {
    const actor = fixture.actors.find((a) => a.name === actorName);
    if (!actor) throw new Error(`Unknown fixture actor ${actorName}`);
    const signer = this.signersByAddress.get(actor.pubkey);
    if (!signer) throw new Error(`Signer not loaded for ${actorName}`);
    return { signer, traderAccount: actor.traderAccount };
  }

  /**
   * Crank the local fixture oracle and spline on Surfpool so slot-freshness checks remain current.
   */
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
    // Asset ID 2 in default-localnet.json is SOL (0=BTC, 1=ETH, 2=SOL)
    const solMarketIdx = BigInt(fixture.markets.findIndex((m) => m.symbol === 'SOL'));
    const entry = decoded.positions.entries.find((e) => e.key === solMarketIdx);
    const signedBaseLots = entry ? entry.value.baseLotPosition : 0n;
    const lotScale = 10n ** BigInt(9 - market.baseLotDecimals);
    return {
      traderAccount: actor.traderAccount,
      signedBaseLots,
      signedBaseAtoms: signedBaseLots * lotScale,
    };
  }

  async placeSolMarketOrder(params: {
    actorName: string;
    side: 'SHORT' | 'LONG';
    baseUnits: string;
    priceLimitUsd: string;
  }): Promise<SubmittedTxResult> {
    await this.initLocalSigners();
    await this.refreshLocalOracleAndSpline();

    const { signer, traderAccount } = this.getActor(params.actorName);
    const market = fixture.markets.find((m) => m.symbol === 'SOL')!;
    const orderPacket = buildMarketOrderPacketFromMarketParams(
      {
        side: params.side === 'LONG' ? Side.Bid : Side.Ask,
        priceLimitUsd: params.priceLimitUsd,
        baseUnits: params.baseUnits,
        minBaseUnitsToFill: params.baseUnits,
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

    // Attach signer to instruction accounts so @solana/kit signs with trader authority + payer
    const signedIx: Instruction = {
      programAddress: ix.programAddress as Address,
      accounts: ix.accounts.map((a) => {
        const isSigner = a.role === AccountRole.WRITABLE_SIGNER || a.role === AccountRole.READONLY_SIGNER;
        const s = isSigner ? this.signersByAddress.get(a.address) : undefined;
        return {
          address: a.address as Address,
          role: a.role,
          ...(s ? { signer: s } : {}),
        };
      }),
      data: ix.data,
    };

    return this.transport.sendAndConfirm(this.payer, [signedIx]);
  }
}
