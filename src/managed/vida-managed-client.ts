import {
  address,
  AccountRole,
  getAddressDecoder,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
} from '@solana/kit';
import {
  ActiveTraderBufferAddressArray,
  Authority,
  EmberStateAddress,
  EmberVaultAddress,
  GlobalConfigurationAddress,
  GlobalTraderIndexAddressArray,
  GlobalVaultAddress,
  LogAuthorityAddress,
  MarketAddress,
  MintAddress,
  OrderFlags,
  PerpAssetMapAddress,
  PhoenixProgramAddress,
  Side,
  SplineCollectionAddress,
  TokenAccountAddress,
  TraderAddress,
  WithdrawQueueAddress,
  buildDepositIxsResolved,
  buildMarketOrderPacketFromMarketParams,
  buildPlaceMarketOrderIxResolved,
  buildWithdrawIxsResolved,
  deriveTraderAddresses,
} from '@ellipsis-labs/rise';
import {
  EMBER_PROGRAM_ID,
  JUPITER_V6_PROGRAM_ID,
  PHOENIX_ETERNAL_PROGRAM_ID,
  SPL_TOKEN_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
} from './vida-program-constants.js';

export interface VidaAccountConfig {
  readonly discriminator: string;
  readonly owner: Address;
  readonly custodyPda: Address;
  readonly custodyBump: number;
  readonly bump: number;
  readonly keeper: Address;
  readonly delegationExpiresAt: bigint;
  readonly paused: boolean;
  readonly policyVersion: number;
  readonly accountRevision: number;
  readonly maxNotionalQuoteAtomic: bigint;
  readonly maxSlippageBps: number;
  readonly nextAuthNonce: bigint;
  readonly allowedUsdcMint: Address;
  readonly allowedWsolMint: Address;
  readonly allowedPerpCollateralMint: Address;
  readonly allowedPerpCanonicalMint: Address;
  readonly allowedPerpMarket: Address;
  readonly custodyTraderAccount: Address;
  readonly ownerDepositedUsdc: bigint;
  readonly ownerDepositedFakeUsdc: bigint;
  readonly keeperDeployedSpotUsdc: bigint;
  readonly keeperDeployedPerpCollateral: bigint;
  readonly keeperOpenShortQuoteNotional: bigint;
}

class BorshWriter {
  private readonly chunks: Uint8Array[] = [];

  u8(v: number): this {
    this.chunks.push(new Uint8Array([v & 0xff]));
    return this;
  }

  bool(v: boolean): this {
    return this.u8(v ? 1 : 0);
  }

  u16(v: number): this {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, v, true);
    this.chunks.push(b);
    return this;
  }

  u32(v: number): this {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v, true);
    this.chunks.push(b);
    return this;
  }

  u64(v: bigint): this {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, v, true);
    this.chunks.push(b);
    return this;
  }

  i64(v: bigint): this {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigInt64(0, v, true);
    this.chunks.push(b);
    return this;
  }

  pubkey(addr: Address | string): this {
    this.chunks.push(new Uint8Array(getAddressEncoder().encode(address(addr))));
    return this;
  }

  bytes(data: Uint8Array): this {
    this.u32(data.length);
    this.chunks.push(data);
    return this;
  }

  finish(): Uint8Array {
    const len = this.chunks.reduce((a, c) => a + c.length, 0);
    const out = new Uint8Array(len);
    let off = 0;
    for (const c of this.chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  }
}

export function decodeVidaAccountConfig(data: Uint8Array): VidaAccountConfig {
  if (data.length !== 373) {
    throw new Error(`Invalid VidaAccountConfig length ${data.length}, expected 373`);
  }
  const disc = Buffer.from(data.subarray(0, 8)).toString('ascii');
  if (disc !== 'VIDAACCT') {
    throw new Error(`Invalid AccountConfig discriminator: ${disc}`);
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const addrDec = getAddressDecoder();
  let off = 8;
  const readPubkey = (): Address => {
    const a = addrDec.decode(data.subarray(off, off + 32));
    off += 32;
    return a;
  };
  const owner = readPubkey();
  const custodyPda = readPubkey();
  const custodyBump = data[off++];
  const bump = data[off++];
  const keeper = readPubkey();
  const delegationExpiresAt = view.getBigInt64(off, true);
  off += 8;
  const paused = data[off++] !== 0;
  const policyVersion = view.getUint32(off, true);
  off += 4;
  const accountRevision = view.getUint32(off, true);
  off += 4;
  const maxNotionalQuoteAtomic = view.getBigUint64(off, true);
  off += 8;
  const maxSlippageBps = view.getUint16(off, true);
  off += 2;
  const nextAuthNonce = view.getBigUint64(off, true);
  off += 8;
  const allowedUsdcMint = readPubkey();
  const allowedWsolMint = readPubkey();
  const allowedPerpCollateralMint = readPubkey();
  const allowedPerpCanonicalMint = readPubkey();
  const allowedPerpMarket = readPubkey();
  const custodyTraderAccount = readPubkey();
  const ownerDepositedUsdc = view.getBigUint64(off, true);
  off += 8;
  const ownerDepositedFakeUsdc = view.getBigUint64(off, true);
  off += 8;
  const keeperDeployedSpotUsdc = view.getBigUint64(off, true);
  off += 8;
  const keeperDeployedPerpCollateral = view.getBigUint64(off, true);
  off += 8;
  const keeperOpenShortQuoteNotional = view.getBigUint64(off, true);
  return {
    discriminator: disc,
    owner,
    custodyPda,
    custodyBump,
    bump,
    keeper,
    delegationExpiresAt,
    paused,
    policyVersion,
    accountRevision,
    maxNotionalQuoteAtomic,
    maxSlippageBps,
    nextAuthNonce,
    allowedUsdcMint,
    allowedWsolMint,
    allowedPerpCollateralMint,
    allowedPerpCanonicalMint,
    allowedPerpMarket,
    custodyTraderAccount,
    ownerDepositedUsdc,
    ownerDepositedFakeUsdc,
    keeperDeployedSpotUsdc,
    keeperDeployedPerpCollateral,
    keeperOpenShortQuoteNotional,
  };
}

export async function deriveVidaManagedAddresses(programId: Address, owner: Address) {
  const enc = getAddressEncoder();
  const [accountConfigPda, accountConfigBump] = await getProgramDerivedAddress({
    programAddress: programId,
    seeds: [new TextEncoder().encode('vida_account'), enc.encode(owner)],
  });
  const [custodyPda, custodyBump] = await getProgramDerivedAddress({
    programAddress: programId,
    seeds: [new TextEncoder().encode('vida_custody'), enc.encode(owner)],
  });
  const traderPda = await deriveTraderAddresses(
    custodyPda as Authority,
    0,
    0,
    PHOENIX_ETERNAL_PROGRAM_ID as PhoenixProgramAddress,
  ).traderAccount();
  return {
    accountConfigPda,
    accountConfigBump,
    custodyPda,
    custodyBump,
    traderPda,
  };
}

export function buildInitializeAccountIx(params: {
  programId: Address;
  payer: Address;
  owner: Address;
  accountConfigPda: Address;
  custodyPda: Address;
  keeper: Address;
  delegationExpiresAt: bigint;
  maxNotionalQuoteAtomic: bigint;
  maxSlippageBps: number;
  allowedUsdcMint: Address;
  allowedWsolMint: Address;
  allowedPerpCollateralMint: Address;
  allowedPerpCanonicalMint: Address;
  allowedPerpMarket: Address;
  custodyTraderAccount: Address;
}): Instruction {
  const data = new BorshWriter()
    .u8(0)
    .pubkey(params.keeper)
    .i64(params.delegationExpiresAt)
    .u64(params.maxNotionalQuoteAtomic)
    .u16(params.maxSlippageBps)
    .pubkey(params.allowedUsdcMint)
    .pubkey(params.allowedWsolMint)
    .pubkey(params.allowedPerpCollateralMint)
    .pubkey(params.allowedPerpCanonicalMint)
    .pubkey(params.allowedPerpMarket)
    .pubkey(params.custodyTraderAccount)
    .finish();
  return {
    programAddress: params.programId,
    accounts: [
      { address: params.payer, role: AccountRole.WRITABLE_SIGNER },
      { address: params.owner, role: AccountRole.READONLY_SIGNER },
      { address: params.accountConfigPda, role: AccountRole.WRITABLE },
      { address: params.custodyPda, role: AccountRole.READONLY },
      { address: address(SYSTEM_PROGRAM_ID), role: AccountRole.READONLY },
    ],
    data,
  };
}

export function buildUpdatePolicyIx(params: {
  programId: Address;
  owner: Address;
  accountConfigPda: Address;
  newMaxNotionalQuoteAtomic: bigint;
  newMaxSlippageBps: number;
}): Instruction {
  const data = new BorshWriter()
    .u8(1)
    .u64(params.newMaxNotionalQuoteAtomic)
    .u16(params.newMaxSlippageBps)
    .finish();
  return {
    programAddress: params.programId,
    accounts: [
      { address: params.owner, role: AccountRole.READONLY_SIGNER },
      { address: params.accountConfigPda, role: AccountRole.WRITABLE },
    ],
    data,
  };
}

export function buildSetKeeperIx(params: {
  programId: Address;
  owner: Address;
  accountConfigPda: Address;
  newKeeper: Address;
  newExpiresAt: bigint;
}): Instruction {
  const data = new BorshWriter()
    .u8(2)
    .pubkey(params.newKeeper)
    .i64(params.newExpiresAt)
    .finish();
  return {
    programAddress: params.programId,
    accounts: [
      { address: params.owner, role: AccountRole.READONLY_SIGNER },
      { address: params.accountConfigPda, role: AccountRole.WRITABLE },
    ],
    data,
  };
}

export function buildSetPausedIx(params: {
  programId: Address;
  owner: Address;
  accountConfigPda: Address;
  paused: boolean;
}): Instruction {
  const data = new BorshWriter().u8(3).bool(params.paused).finish();
  return {
    programAddress: params.programId,
    accounts: [
      { address: params.owner, role: AccountRole.READONLY_SIGNER },
      { address: params.accountConfigPda, role: AccountRole.WRITABLE },
    ],
    data,
  };
}

export function buildOwnerDepositSplIx(params: {
  programId: Address;
  owner: Address;
  accountConfigPda: Address;
  custodyPda: Address;
  ownerSourceAta: Address;
  custodyDestAta: Address;
  amount: bigint;
}): Instruction {
  const data = new BorshWriter().u8(4).u64(params.amount).finish();
  return {
    programAddress: params.programId,
    accounts: [
      { address: params.owner, role: AccountRole.READONLY_SIGNER },
      { address: params.accountConfigPda, role: AccountRole.WRITABLE },
      { address: params.custodyPda, role: AccountRole.READONLY },
      { address: params.ownerSourceAta, role: AccountRole.WRITABLE },
      { address: params.custodyDestAta, role: AccountRole.WRITABLE },
      { address: address(SPL_TOKEN_PROGRAM_ID), role: AccountRole.READONLY },
    ],
    data,
  };
}

export function buildOwnerWithdrawSplIx(params: {
  programId: Address;
  owner: Address;
  accountConfigPda: Address;
  custodyPda: Address;
  custodySourceAta: Address;
  ownerDestAta: Address;
  amount: bigint;
}): Instruction {
  const data = new BorshWriter().u8(5).u64(params.amount).finish();
  return {
    programAddress: params.programId,
    accounts: [
      { address: params.owner, role: AccountRole.READONLY_SIGNER },
      { address: params.accountConfigPda, role: AccountRole.READONLY },
      { address: params.custodyPda, role: AccountRole.READONLY },
      { address: params.custodySourceAta, role: AccountRole.WRITABLE },
      { address: params.ownerDestAta, role: AccountRole.WRITABLE },
      { address: address(SPL_TOKEN_PROGRAM_ID), role: AccountRole.READONLY },
    ],
    data,
  };
}

export interface PhoenixFixtureEnv {
  readonly logAuthority: Address;
  readonly globalConfig: Address;
  readonly perpAssetMap: Address;
  readonly globalVault: Address;
  readonly withdrawQueue: Address;
  readonly globalTraderIndex: readonly string[];
  readonly activeTraderBuffer: readonly string[];
  readonly emberState: Address;
  readonly emberVault: Address;
  readonly solOrderbook: Address;
  readonly solSpline: Address;
  readonly fakeUsdcMint: Address;
  readonly canonicalCollateralMint: Address;
  readonly baseLotDecimals: number;
  readonly tickSizeInQuoteLotsPerBaseLot: number;
}

function stripPdaSigner(
  accs: readonly { address: string; role: number }[],
  custodyPda: Address,
): { address: Address; role: AccountRole }[] {
  return accs.map((a) => {
    const isPda = a.address === custodyPda;
    const isWritable =
      a.role === AccountRole.WRITABLE || a.role === AccountRole.WRITABLE_SIGNER;
    const isSigner =
      !isPda &&
      (a.role === AccountRole.READONLY_SIGNER || a.role === AccountRole.WRITABLE_SIGNER);
    return {
      address: address(a.address),
      role: isSigner
        ? isWritable
          ? AccountRole.WRITABLE_SIGNER
          : AccountRole.READONLY_SIGNER
        : isWritable
          ? AccountRole.WRITABLE
          : AccountRole.READONLY,
    };
  });
}

export function buildExecutePhoenixDepositIx(params: {
  programId: Address;
  actor: Address;
  accountConfigPda: Address;
  custodyPda: Address;
  custodyFakeUsdcAta: Address;
  custodyCanonicalAta: Address;
  traderAccount: Address;
  phoenixEnv: PhoenixFixtureEnv;
  amount: bigint;
  authNonce: bigint;
  policyVersion: number;
  accountRevision: number;
  emberProgramOverride?: Address;
  phoenixProgramOverride?: Address;
}): Instruction {
  const built = buildDepositIxsResolved({
    feePayer: params.custodyPda as Authority,
    exchange: {
      phoenixProgramAddress: PHOENIX_ETERNAL_PROGRAM_ID as PhoenixProgramAddress,
      logAuthorityAddress: params.phoenixEnv.logAuthority as LogAuthorityAddress,
      globalConfigurationAddress: params.phoenixEnv.globalConfig as GlobalConfigurationAddress,
      canonicalMint: params.phoenixEnv.canonicalCollateralMint as MintAddress,
      usdcMint: params.phoenixEnv.fakeUsdcMint as MintAddress,
      globalVault: params.phoenixEnv.globalVault as GlobalVaultAddress,
      globalTraderIndex: params.phoenixEnv.globalTraderIndex as GlobalTraderIndexAddressArray,
      activeTraderBuffer: params.phoenixEnv.activeTraderBuffer as ActiveTraderBufferAddressArray,
      emberState: params.phoenixEnv.emberState as EmberStateAddress,
      emberVault: params.phoenixEnv.emberVault as EmberVaultAddress,
    },
    trader: {
      authority: params.custodyPda as Authority,
      traderAccount: params.traderAccount as TraderAddress,
      usdcTokenAccount: params.custodyFakeUsdcAta as TokenAccountAddress,
      phoenixTokenAccount: params.custodyCanonicalAta as TokenAccountAddress,
    },
    amount: params.amount > 0n ? params.amount : 1n,
  });

  const data = new BorshWriter()
    .u8(6)
    .u64(params.amount)
    .u64(params.authNonce)
    .u32(params.policyVersion)
    .u32(params.accountRevision)
    .finish();

  return {
    programAddress: params.programId,
    accounts: [
      { address: params.actor, role: AccountRole.READONLY_SIGNER },
      { address: params.accountConfigPda, role: AccountRole.WRITABLE },
      { address: params.custodyPda, role: AccountRole.READONLY },
      {
        address: params.emberProgramOverride ?? address(EMBER_PROGRAM_ID),
        role: AccountRole.READONLY,
      },
      {
        address: params.phoenixProgramOverride ?? address(PHOENIX_ETERNAL_PROGRAM_ID),
        role: AccountRole.READONLY,
      },
      { address: params.custodyFakeUsdcAta, role: AccountRole.WRITABLE },
      { address: params.custodyCanonicalAta, role: AccountRole.WRITABLE },
      { address: params.traderAccount, role: AccountRole.WRITABLE },
      ...stripPdaSigner(built.named.emberDeposit.accounts, params.custodyPda),
      ...stripPdaSigner(built.named.depositFunds.accounts, params.custodyPda),
    ],
    data,
  };
}

export function buildExecutePhoenixOrderIx(params: {
  programId: Address;
  actor: Address;
  accountConfigPda: Address;
  custodyPda: Address;
  traderAccount: Address;
  phoenixEnv: PhoenixFixtureEnv;
  side: 'SHORT' | 'LONG';
  numBaseLots: bigint;
  priceInTicks: bigint;
  reduceOnly: boolean;
  expectedRefTicks: bigint;
  requestedSlippageBps: number;
  authNonce: bigint;
  policyVersion: number;
  accountRevision: number;
  phoenixProgramOverride?: Address;
  orderbookOverride?: Address;
}): Instruction {
  const pkt = buildMarketOrderPacketFromMarketParams(
    {
      side: params.side === 'LONG' ? Side.Bid : Side.Ask,
      priceLimitUsd: (Number(params.priceInTicks) / 1000).toFixed(6),
      baseUnits: (Number(params.numBaseLots) / 10 ** params.phoenixEnv.baseLotDecimals).toFixed(
        params.phoenixEnv.baseLotDecimals,
      ),
      minBaseUnitsToFill: (
        Number(params.numBaseLots) /
        10 ** params.phoenixEnv.baseLotDecimals
      ).toFixed(params.phoenixEnv.baseLotDecimals),
      orderFlags: params.reduceOnly ? OrderFlags.ReduceOnly : OrderFlags.None,
    },
    {
      tickSize: params.phoenixEnv.tickSizeInQuoteLotsPerBaseLot,
      baseLotsDecimals: params.phoenixEnv.baseLotDecimals,
    },
  );
  const builtIx = buildPlaceMarketOrderIxResolved({
    exchange: {
      phoenixProgramAddress: PHOENIX_ETERNAL_PROGRAM_ID as PhoenixProgramAddress,
      logAuthorityAddress: params.phoenixEnv.logAuthority as LogAuthorityAddress,
      globalConfigurationAddress: params.phoenixEnv.globalConfig as GlobalConfigurationAddress,
      perpAssetMap: params.phoenixEnv.perpAssetMap as PerpAssetMapAddress,
      globalTraderIndex: params.phoenixEnv.globalTraderIndex as GlobalTraderIndexAddressArray,
      activeTraderBuffer: params.phoenixEnv.activeTraderBuffer as ActiveTraderBufferAddressArray,
    },
    market: {
      marketAddress: (params.orderbookOverride ?? params.phoenixEnv.solOrderbook) as MarketAddress,
      splineCollection: params.phoenixEnv.solSpline as SplineCollectionAddress,
    },
    trader: {
      authority: params.custodyPda as Authority,
      traderAccount: params.traderAccount as TraderAddress,
    },
    orderPacket: pkt,
  });

  const data = new BorshWriter()
    .u8(7)
    .u8(params.side === 'LONG' ? 0 : 1)
    .u64(params.numBaseLots)
    .u64(params.priceInTicks)
    .bool(params.reduceOnly)
    .u64(params.expectedRefTicks)
    .u16(params.requestedSlippageBps)
    .u64(params.authNonce)
    .u32(params.policyVersion)
    .u32(params.accountRevision)
    .finish();

  return {
    programAddress: params.programId,
    accounts: [
      { address: params.actor, role: AccountRole.READONLY_SIGNER },
      { address: params.accountConfigPda, role: AccountRole.WRITABLE },
      { address: params.custodyPda, role: AccountRole.READONLY },
      {
        address: params.phoenixProgramOverride ?? address(PHOENIX_ETERNAL_PROGRAM_ID),
        role: AccountRole.READONLY,
      },
      { address: params.traderAccount, role: AccountRole.WRITABLE },
      { address: params.orderbookOverride ?? params.phoenixEnv.solOrderbook, role: AccountRole.WRITABLE },
      ...stripPdaSigner(
        (builtIx.accounts ?? []) as readonly { address: string; role: number }[],
        params.custodyPda,
      ),
    ],
    data,
  };
}

export function buildExecutePhoenixWithdrawToCustodyIx(params: {
  programId: Address;
  actor: Address;
  accountConfigPda: Address;
  custodyPda: Address;
  custodyFakeUsdcAta: Address;
  custodyCanonicalAta: Address;
  traderAccount: Address;
  phoenixEnv: PhoenixFixtureEnv;
  amount: bigint;
  authNonce: bigint;
  policyVersion: number;
  accountRevision: number;
}): Instruction {
  const built = buildWithdrawIxsResolved({
    feePayer: params.custodyPda as Authority,
    exchange: {
      phoenixProgramAddress: PHOENIX_ETERNAL_PROGRAM_ID as PhoenixProgramAddress,
      logAuthorityAddress: params.phoenixEnv.logAuthority as LogAuthorityAddress,
      globalConfigurationAddress: params.phoenixEnv.globalConfig as GlobalConfigurationAddress,
      canonicalMint: params.phoenixEnv.canonicalCollateralMint as MintAddress,
      usdcMint: params.phoenixEnv.fakeUsdcMint as MintAddress,
      perpAssetMap: params.phoenixEnv.perpAssetMap as PerpAssetMapAddress,
      globalVault: params.phoenixEnv.globalVault as GlobalVaultAddress,
      withdrawQueue: params.phoenixEnv.withdrawQueue as WithdrawQueueAddress,
      globalTraderIndex: params.phoenixEnv.globalTraderIndex as GlobalTraderIndexAddressArray,
      activeTraderBuffer: params.phoenixEnv.activeTraderBuffer as ActiveTraderBufferAddressArray,
      emberState: params.phoenixEnv.emberState as EmberStateAddress,
      emberVault: params.phoenixEnv.emberVault as EmberVaultAddress,
    },
    trader: {
      authority: params.custodyPda as Authority,
      traderAccount: params.traderAccount as TraderAddress,
      usdcTokenAccount: params.custodyFakeUsdcAta as TokenAccountAddress,
      phoenixTokenAccount: params.custodyCanonicalAta as TokenAccountAddress,
    },
    amount: params.amount > 0n ? params.amount : 1n,
  });

  const data = new BorshWriter()
    .u8(8)
    .u64(params.amount)
    .u64(params.authNonce)
    .u32(params.policyVersion)
    .u32(params.accountRevision)
    .finish();

  return {
    programAddress: params.programId,
    accounts: [
      { address: params.actor, role: AccountRole.READONLY_SIGNER },
      { address: params.accountConfigPda, role: AccountRole.WRITABLE },
      { address: params.custodyPda, role: AccountRole.READONLY },
      { address: address(EMBER_PROGRAM_ID), role: AccountRole.READONLY },
      { address: address(PHOENIX_ETERNAL_PROGRAM_ID), role: AccountRole.READONLY },
      { address: params.custodyFakeUsdcAta, role: AccountRole.WRITABLE },
      { address: params.custodyCanonicalAta, role: AccountRole.WRITABLE },
      { address: params.traderAccount, role: AccountRole.WRITABLE },
      ...stripPdaSigner(built.named.withdrawFunds.accounts, params.custodyPda),
      ...stripPdaSigner(built.named.emberWithdraw.accounts, params.custodyPda),
    ],
    data,
  };
}

export function buildExecuteJupiterSwapIx(params: {
  programId: Address;
  actor: Address;
  accountConfigPda: Address;
  custodyPda: Address;
  custodySourceAta: Address;
  custodyDestAta: Address;
  perpAssetMap: Address;
  inputAmount: bigint;
  minOutAmount: bigint;
  expectedInputMint: Address;
  expectedOutputMint: Address;
  authNonce: bigint;
  policyVersion: number;
  accountRevision: number;
  swapIxData: Uint8Array;
  swapAccounts: readonly { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  targetProgramOverride?: Address;
}): Instruction {
  const data = new BorshWriter()
    .u8(9)
    .u64(params.inputAmount)
    .u64(params.minOutAmount)
    .pubkey(params.expectedInputMint)
    .pubkey(params.expectedOutputMint)
    .u64(params.authNonce)
    .u32(params.policyVersion)
    .u32(params.accountRevision)
    .bytes(params.swapIxData)
    .finish();

  const forwarded = stripPdaSigner(
    params.swapAccounts.map((a) => ({
      address: a.pubkey,
      role: a.isSigner
        ? a.isWritable
          ? AccountRole.WRITABLE_SIGNER
          : AccountRole.READONLY_SIGNER
        : a.isWritable
          ? AccountRole.WRITABLE
          : AccountRole.READONLY,
    })),
    params.custodyPda,
  );

  return {
    programAddress: params.programId,
    accounts: [
      { address: params.actor, role: AccountRole.READONLY_SIGNER },
      { address: params.accountConfigPda, role: AccountRole.WRITABLE },
      { address: params.custodyPda, role: AccountRole.READONLY },
      {
        address: params.targetProgramOverride ?? address(JUPITER_V6_PROGRAM_ID),
        role: AccountRole.READONLY,
      },
      { address: params.custodySourceAta, role: AccountRole.WRITABLE },
      { address: params.custodyDestAta, role: AccountRole.WRITABLE },
      { address: params.perpAssetMap, role: AccountRole.READONLY },
      ...forwarded,
    ],
    data,
  };
}
