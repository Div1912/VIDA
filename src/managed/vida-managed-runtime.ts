import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import {
  address,
  AccountRole,
  createKeyPairSignerFromPrivateKeyBytes,
  type Address,
  type Instruction,
  type TransactionSigner,
} from '@solana/kit';
import {
  Authority,
  buildRegisterTraderIxResolved,
  decodeTrader,
  GlobalConfigurationAddress,
  LogAuthorityAddress,
  PhoenixProgramAddress,
} from '@ellipsis-labs/rise';
import { MAINNET_USDC_MINT, WSOL_MINT } from '../adapters/jupiter-spot.js';
import {
  PHOENIX_CANONICAL_COLLATERAL_MINT,
  PHOENIX_FAKE_USDC_MINT,
  sizePerpShortFromSpotLamports,
} from '../adapters/phoenix-perp.js';
import {
  ConfirmedTransactionFailureError,
  PreflightSimulationError,
} from '../adapters/rpc.js';
import {
  prepareUnsignedTransaction,
  verifySignedTransactionAgainstPrepared,
} from '../adapters/solana-tx-verify.js';
import { getVidaTradeRuntime } from '../runtime/trade-service.js';
import {
  bindJupiterQuoteToManagedSwap,
  type BoundManagedSwapParams,
} from './vida-managed-authority.js';
import {
  buildExecuteJupiterSwapIx,
  buildExecutePhoenixDepositIx,
  buildExecutePhoenixOrderIx,
  buildExecutePhoenixWithdrawToCustodyIx,
  buildInitializeAccountIx,
  buildOwnerDepositSplIx,
  buildOwnerWithdrawSplIx,
  buildSetKeeperIx,
  buildSetPausedIx,
  buildUpdatePolicyIx,
  decodeVidaAccountConfig,
  deriveVidaManagedAddresses,
  type PhoenixFixtureEnv,
} from './vida-managed-client.js';
import {
  ManagedDomainError,
  type ManagedMarketInputs,
  type ManagedOnChainSnapshot,
  type ManagedTxVerificationStatus,
  VidaManagedService,
} from './vida-managed-service.js';
import type { ManagedPreparedTxBinding } from './vida-managed-types.js';
import { SYSTEM_PROGRAM_ID } from './vida-program-constants.js';

const require = createRequire(import.meta.url);
const fixture = require('@ellipsis-labs/rise/test-fixtures/default-localnet.json') as {
  keypairBaseSeed: string;
  programs: { phoenixEternal: string; ember: string };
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

function getSolanaPhoenixEnv(): PhoenixFixtureEnv {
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

export function serializeManagedJson<T>(value: T): unknown {
  return JSON.parse(
    JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
  );
}

const g = globalThis as unknown as {
  __vidaManagedService?: VidaManagedService;
  __vidaManagedProgramId?: Address;
  __vidaLocalTestKeeper?: TransactionSigner;
};

export function getVidaManagedService(): VidaManagedService {
  if (!g.__vidaManagedService) {
    const runtime = getVidaTradeRuntime();
    g.__vidaManagedService = new VidaManagedService(runtime.store);
  }
  return g.__vidaManagedService;
}

/**
 * Local test-only keeper signer derived deterministically for Surfpool simulation.
 * Must NEVER hold or control real funds on Devnet/Mainnet.
 */
export async function getLocalTestKeeperSigner(): Promise<TransactionSigner> {
  if (!g.__vidaLocalTestKeeper) {
    const seed = new Uint8Array(
      createHash('sha256').update(`${fixture.keypairBaseSeed}-vida-local-keeper-v1`).digest(),
    );
    g.__vidaLocalTestKeeper = await createKeyPairSignerFromPrivateKeyBytes(seed);
  }
  return g.__vidaLocalTestKeeper;
}

export async function ensureManagedProgramOnSurfpool(): Promise<Address> {
  const runtime = getVidaTradeRuntime();
  if (process.env.VIDA_MANAGED_PROGRAM_ID) {
    g.__vidaManagedProgramId = address(process.env.VIDA_MANAGED_PROGRAM_ID);
  }
  if (g.__vidaManagedProgramId) {
    const bytes = await runtime.transport.getAccountBytes(g.__vidaManagedProgramId).catch(() => null);
    if (bytes && bytes.length > 0) {
      return g.__vidaManagedProgramId;
    }
  }

  const cachedPath = '.local/vida-managed-program-id.txt';
  if (existsSync(cachedPath)) {
    const cached = address(readFileSync(cachedPath, 'utf8').trim());
    const bytes = await runtime.transport.getAccountBytes(cached).catch(() => null);
    if (bytes && bytes.length > 0) {
      g.__vidaManagedProgramId = cached;
      return cached;
    }
  }

  if (!existsSync('target/deploy/vida_managed.so')) {
    throw new ManagedDomainError(
      'MANAGED_SBF_ARTIFACT_MISSING',
      'Compiled target/deploy/vida_managed.so missing; build programs/vida_managed first',
      500,
    );
  }

  const out = execFileSync(
    'wsl.exe',
    [
      'bash',
      '-c',
      'export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"; solana-keygen new --no-bip39-passphrase --force -o /tmp/vida-runtime-deployer.json >/dev/null; solana-keygen new --no-bip39-passphrase --force -o /tmp/vida-runtime-program.json >/dev/null; solana config set --url http://127.0.0.1:8899 --keypair /tmp/vida-runtime-deployer.json >/dev/null; solana airdrop 20 >/dev/null; solana program deploy /mnt/d/Dev/VIDA/target/deploy/vida_managed.so --program-id /tmp/vida-runtime-program.json --use-rpc >/dev/null; solana address -k /tmp/vida-runtime-program.json',
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const deployed = address(out.trim().split(/\r?\n/).pop()!.trim());
  mkdirSync(dirname(cachedPath), { recursive: true });
  writeFileSync(cachedPath, deployed, 'utf8');
  g.__vidaManagedProgramId = deployed;
  return deployed;
}

export async function readLiveManagedOnChainSnapshot(
  ownerAddress: string,
  programId: Address,
): Promise<ManagedOnChainSnapshot> {
  const runtime = getVidaTradeRuntime();
  const pdas = await deriveVidaManagedAddresses(programId, address(ownerAddress));
  const [cfgBytes, custUsdc, custWsol, custFake, traderBytes, currentSlot, mkt] = await Promise.all([
    runtime.transport.getAccountBytes(pdas.accountConfigPda),
    runtime.transport.getTokenBalance(pdas.custodyPda, address(MAINNET_USDC_MINT)),
    runtime.transport.getTokenBalance(pdas.custodyPda, address(WSOL_MINT)),
    runtime.transport.getTokenBalance(pdas.custodyPda, address(PHOENIX_FAKE_USDC_MINT)),
    runtime.transport.getAccountBytes(pdas.traderPda),
    runtime.transport.getProcessedSlot(),
    runtime.phoenix.readLiveSolMarketSnapshot().catch(() => null),
  ]);

  if (!cfgBytes) {
    throw new ManagedDomainError(
      'ONCHAIN_ACCOUNT_CONFIG_NOT_FOUND',
      `On-chain AccountConfig ${pdas.accountConfigPda} not yet initialized on Solana`,
      404,
    );
  }
  const cfg = decodeVidaAccountConfig(cfgBytes);
  const trader = traderBytes ? decodeTrader(traderBytes) : null;
  const baseLots = trader?.positions.entries[0]?.value.baseLotPosition ?? 0n;
  const collateral = trader?.state.quoteLotCollateral ?? 0n;

  return {
    onChainNextAuthNonce: cfg.nextAuthNonce,
    paused: cfg.paused,
    keeperAddress: cfg.keeper,
    delegationExpiresAtSec: cfg.delegationExpiresAt,
    policyVersion: cfg.policyVersion,
    accountRevision: cfg.accountRevision,
    custodyUsdcAtomic: custUsdc,
    custodyWsolLamports: custWsol,
    custodyFakeUsdcAtomic: custFake,
    phoenixCollateralAtomic: collateral,
    phoenixSignedBaseLots: baseLots,
    currentSlot,
    solMarkPriceUsdcPerSol: mkt?.midUsd ?? null,
  };
}

export async function readLiveManagedMarketInputs(
  evaluatedNotionalUsdcAtomic = 10_000_000n,
  explicitScenarioFundingCarryUsdcAtomic: bigint | null = null,
): Promise<ManagedMarketInputs> {
  const runtime = getVidaTradeRuntime();
  try {
    const snap = await runtime.phoenix.readLiveSolMarketSnapshot();
    const markUsd = snap.midUsd ?? snap.bestBidUsd ?? snap.bestAskUsd ?? null;
    if (!markUsd || markUsd <= 0 || snap.bestBidUsd === null || snap.bestAskUsd === null) {
      return {
        observedAtMs: snap.observedAtMs,
        currentSlot: snap.currentSlot,
        evaluatedNotionalUsdcAtomic,
        expectedFundingCarryUsdcAtomic: null,
        fundingRateStatus: 'UNAVAILABLE_IN_LOCAL_FIXTURE',
        estimatedTakerFeesUsdcAtomic: 0n,
        estimatedSlippageImpactUsdcAtomic: 0n,
        estimatedNetworkFeeLamports: 0n,
        solMarkPriceUsdcPerSol: null,
        marketHealthy: false,
      };
    }

    const baseLamportsEst = BigInt(
      Math.floor((Number(evaluatedNotionalUsdcAtomic) / 1e6 / markUsd) * 1e9),
    );
    const sized = sizePerpShortFromSpotLamports(baseLamportsEst);
    const notionalScaled = Number(sized.hedgedBaseAtoms) / 1e9 * markUsd;
    // Phoenix taker fee bps * 2 for entry + exit
    const feeRate = (snap.defaultTakerFeeMicro ?? 500) / 1_000_000;
    const takerFeesUsdcAtomic = BigInt(Math.ceil(notionalScaled * feeRate * 2 * 1_000_000));
    const spreadBps =
      snap.bestAskUsd > snap.bestBidUsd && snap.midUsd
        ? ((snap.bestAskUsd - snap.bestBidUsd) / snap.midUsd) * 10_000
        : 10;
    const slippageImpactUsdcAtomic = BigInt(
      Math.ceil((Number(evaluatedNotionalUsdcAtomic) * (spreadBps + 5)) / 10_000),
    );

    return {
      observedAtMs: snap.observedAtMs,
      currentSlot: snap.currentSlot,
      evaluatedNotionalUsdcAtomic,
      expectedFundingCarryUsdcAtomic: explicitScenarioFundingCarryUsdcAtomic,
      fundingRateStatus:
        explicitScenarioFundingCarryUsdcAtomic !== null
          ? 'EXPLICIT_SCENARIO'
          : 'UNAVAILABLE_IN_LOCAL_FIXTURE',
      estimatedTakerFeesUsdcAtomic: takerFeesUsdcAtomic,
      estimatedSlippageImpactUsdcAtomic: slippageImpactUsdcAtomic,
      estimatedNetworkFeeLamports: 20_000n,
      solMarkPriceUsdcPerSol: markUsd,
      marketHealthy: true,
    };
  } catch {
    return {
      observedAtMs: 0,
      currentSlot: 0n,
      evaluatedNotionalUsdcAtomic,
      expectedFundingCarryUsdcAtomic: null,
      fundingRateStatus: 'UNAVAILABLE_IN_LOCAL_FIXTURE',
      estimatedTakerFeesUsdcAtomic: 0n,
      estimatedSlippageImpactUsdcAtomic: 0n,
      estimatedNetworkFeeLamports: 0n,
      solMarkPriceUsdcPerSol: null,
      marketHealthy: false,
    };
  }
}

function createAtaIdempotentIx(payer: Address, ataOwner: Address, mint: string, ata: Address): Instruction {
  return {
    programAddress: address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'),
    accounts: [
      { address: payer, role: AccountRole.WRITABLE_SIGNER },
      { address: ata, role: AccountRole.WRITABLE },
      { address: ataOwner, role: AccountRole.READONLY },
      { address: address(mint), role: AccountRole.READONLY },
      { address: address(SYSTEM_PROGRAM_ID), role: AccountRole.READONLY },
      { address: address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'), role: AccountRole.READONLY },
    ],
    data: new Uint8Array([1]),
  };
}

function createAtaSignedByLocalPayerIx(
  payer: TransactionSigner,
  ataOwner: Address,
  mint: string,
  ata: Address,
): Instruction {
  return {
    programAddress: address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'),
    accounts: [
      { address: payer.address, role: AccountRole.WRITABLE_SIGNER, ...({ signer: payer } as Record<string, unknown>) },
      { address: ata, role: AccountRole.WRITABLE },
      { address: ataOwner, role: AccountRole.READONLY },
      { address: address(mint), role: AccountRole.READONLY },
      { address: address(SYSTEM_PROGRAM_ID), role: AccountRole.READONLY },
      { address: address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'), role: AccountRole.READONLY },
    ],
    data: new Uint8Array([1]),
  };
}

export async function prepareManagedOwnerTx(params: {
  ownerAddress: string;
  actionKind: ManagedPreparedTxBinding['actionKind'];
  usdcAtomic?: bigint;
  fakeUsdcAtomic?: bigint;
  keeperAddress?: string;
  delegationExpiresAtSec?: bigint;
  maxNotionalQuoteAtomic?: bigint;
  maxSlippageBps?: number;
  paused?: boolean;
  mandateMode?: 'MANUAL' | 'SUGGEST' | 'DELEGATED';
  withdrawalId?: string;
}): Promise<{
  txId: string;
  unsignedTxBase64: string;
  programId: string;
  binding: ManagedPreparedTxBinding;
}> {
  const runtime = getVidaTradeRuntime();
  const programId = await ensureManagedProgramOnSurfpool();
  const owner = address(params.ownerAddress);
  const pdas = await deriveVidaManagedAddresses(programId, owner);
  const phoenixEnv = getSolanaPhoenixEnv();

  const [
    custUsdcAta,
    custWsolAta,
    custFakeAta,
    custCanonAta,
    ownerUsdcAta,
    ownerFakeAta,
  ] = await Promise.all([
    runtime.transport.findAssociatedTokenAddress(pdas.custodyPda, address(MAINNET_USDC_MINT)),
    runtime.transport.findAssociatedTokenAddress(pdas.custodyPda, address(WSOL_MINT)),
    runtime.transport.findAssociatedTokenAddress(pdas.custodyPda, address(PHOENIX_FAKE_USDC_MINT)),
    runtime.transport.findAssociatedTokenAddress(pdas.custodyPda, address(PHOENIX_CANONICAL_COLLATERAL_MINT)),
    runtime.transport.findAssociatedTokenAddress(owner, address(MAINNET_USDC_MINT)),
    runtime.transport.findAssociatedTokenAddress(owner, address(PHOENIX_FAKE_USDC_MINT)),
  ]);

  const instructions: Instruction[] = [];
  const altAddresses: Address[] = [];
  let metadata: Record<string, unknown> = {};

  if (params.actionKind === 'INIT_ACCOUNT') {
    await runtime.phoenix.initLocalSigners();
    const payerSeed = new Uint8Array(
      createHash('sha256').update(`${fixture.keypairBaseSeed}-payer`).digest(),
    );
    const payer = await createKeyPairSignerFromPrivateKeyBytes(payerSeed);

    // Ensure Custody PDA has SOL rent + SPL ATAs + Phoenix Trader PDA registered via localnet fixture admin
    const [custLamports, traderExists] = await Promise.all([
      runtime.transport.getAccountBytes(pdas.custodyPda).then((b) => (b ? 1 : 0)).catch(() => 0),
      runtime.transport.getAccountBytes(pdas.traderPda),
    ]);
    if (!custLamports) {
      await runtime.transport.airdropLocal(pdas.custodyPda, 500_000_000n).catch(() => {});
    }

    const setupIxs: Instruction[] = [
      createAtaSignedByLocalPayerIx(payer, pdas.custodyPda, MAINNET_USDC_MINT, custUsdcAta),
      createAtaSignedByLocalPayerIx(payer, pdas.custodyPda, WSOL_MINT, custWsolAta),
      createAtaSignedByLocalPayerIx(payer, pdas.custodyPda, PHOENIX_FAKE_USDC_MINT, custFakeAta),
      createAtaSignedByLocalPayerIx(payer, pdas.custodyPda, PHOENIX_CANONICAL_COLLATERAL_MINT, custCanonAta),
    ];
    if (!traderExists) {
      const regIx = buildRegisterTraderIxResolved({
        exchange: {
          phoenixProgramAddress: fixture.programs.phoenixEternal as PhoenixProgramAddress,
          logAuthorityAddress: fixture.addresses.logAuthority as LogAuthorityAddress,
          globalConfigurationAddress: fixture.addresses.globalConfig as GlobalConfigurationAddress,
        },
        trader: {
          payer: payer.address as Authority,
          authority: pdas.custodyPda as Authority,
          traderAccount: pdas.traderPda,
        },
        maxPositions: 32n,
        traderPdaIndex: 0,
        traderSubaccountIndex: 0,
      });
      const tplEn = fixture.setupTransactions
        .find((t) => t.name === 'seedTaker0Collateral')!
        .instructions.find((i) => i.name === 'enableTaker0TraderCapabilities')!;
      const enIx: Instruction = {
        programAddress: address(tplEn.programId),
        accounts: tplEn.accounts.map((a, idx) =>
          idx === 5
            ? { address: address(pdas.traderPda), role: AccountRole.WRITABLE }
            : {
                address: address(a.pubkey),
                role: a.isSigner
                  ? AccountRole.READONLY_SIGNER
                  : a.isWritable
                    ? AccountRole.WRITABLE
                    : AccountRole.READONLY,
                ...(a.isSigner ? { signer: payer } : {}),
              },
        ),
        data: new Uint8Array(Buffer.from(tplEn.dataBase64, 'base64')),
      };
      setupIxs.push(
        {
          programAddress: regIx.programAddress,
          accounts: regIx.accounts.map((a) =>
            a.address === payer.address ? { ...a, signer: payer } : a,
          ),
          data: regIx.data,
        } as Instruction,
        enIx,
      );
    }
    await runtime.transport.sendAndConfirm(payer, setupIxs);

    const localKeeper = await getLocalTestKeeperSigner();
    const keeperAddr = address(params.keeperAddress ?? localKeeper.address);
    const expiresAt = params.delegationExpiresAtSec ?? BigInt(Math.floor(Date.now() / 1000)) + 86_400n;
    const maxNotional = params.maxNotionalQuoteAtomic ?? 25_000_000n;
    const maxSlippage = params.maxSlippageBps ?? 150;

    instructions.push(
      buildInitializeAccountIx({
        programId,
        payer: owner,
        owner,
        accountConfigPda: pdas.accountConfigPda,
        custodyPda: pdas.custodyPda,
        keeper: keeperAddr,
        delegationExpiresAt: expiresAt,
        maxNotionalQuoteAtomic: maxNotional,
        maxSlippageBps: maxSlippage,
        allowedUsdcMint: address(MAINNET_USDC_MINT),
        allowedWsolMint: address(WSOL_MINT),
        allowedPerpCollateralMint: address(PHOENIX_FAKE_USDC_MINT),
        allowedPerpCanonicalMint: address(PHOENIX_CANONICAL_COLLATERAL_MINT),
        allowedPerpMarket: phoenixEnv.solOrderbook,
        custodyTraderAccount: pdas.traderPda,
      }),
    );
    metadata = {
      keeperAddress: keeperAddr,
      delegationExpiresAtSec: expiresAt.toString(),
      maxNotionalQuoteAtomic: maxNotional.toString(),
      maxSlippageBps: maxSlippage,
      mandateMode: params.mandateMode ?? 'MANUAL',
    };
  } else if (params.actionKind === 'OWNER_DEPOSIT_SPL') {
    const usdcAmt = params.usdcAtomic ?? 0n;
    const fakeAmt = params.fakeUsdcAtomic ?? 0n;
    if (usdcAmt <= 0n && fakeAmt <= 0n) {
      throw new ManagedDomainError('INVALID_DEPOSIT_AMOUNT', 'Deposit amount must be positive', 400);
    }
    const [balUsdc, balFake] = await Promise.all([
      runtime.transport.getTokenBalance(owner, address(MAINNET_USDC_MINT)),
      runtime.transport.getTokenBalance(owner, address(PHOENIX_FAKE_USDC_MINT)),
    ]);
    if (usdcAmt > balUsdc || fakeAmt > balFake) {
      throw new ManagedDomainError(
        'INSUFFICIENT_OWNER_WALLET_BALANCE',
        `Owner wallet holds ${balUsdc} USDC / ${balFake} fakeUsdc, requested ${usdcAmt} / ${fakeAmt}`,
        409,
      );
    }
    if (usdcAmt > 0n) {
      instructions.push(createAtaIdempotentIx(owner, pdas.custodyPda, MAINNET_USDC_MINT, custUsdcAta));
      instructions.push(
        buildOwnerDepositSplIx({
          programId,
          owner,
          accountConfigPda: pdas.accountConfigPda,
          custodyPda: pdas.custodyPda,
          ownerSourceAta: ownerUsdcAta,
          custodyDestAta: custUsdcAta,
          amount: usdcAmt,
        }),
      );
    }
    if (fakeAmt > 0n) {
      instructions.push(createAtaIdempotentIx(owner, pdas.custodyPda, PHOENIX_FAKE_USDC_MINT, custFakeAta));
      instructions.push(
        buildOwnerDepositSplIx({
          programId,
          owner,
          accountConfigPda: pdas.accountConfigPda,
          custodyPda: pdas.custodyPda,
          ownerSourceAta: ownerFakeAta,
          custodyDestAta: custFakeAta,
          amount: fakeAmt,
        }),
      );
    }
    metadata = { usdcAtomic: usdcAmt.toString(), fakeUsdcAtomic: fakeAmt.toString() };
  } else if (params.actionKind === 'UPDATE_MANDATE') {
    const maxNotional = params.maxNotionalQuoteAtomic ?? 25_000_000n;
    const maxSlippage = params.maxSlippageBps ?? 150;
    const localKeeper = await getLocalTestKeeperSigner();
    const keeperAddr = address(params.keeperAddress ?? localKeeper.address);
    const expiresAt = params.delegationExpiresAtSec ?? BigInt(Math.floor(Date.now() / 1000)) + 86_400n;
    instructions.push(
      buildUpdatePolicyIx({
        programId,
        owner,
        accountConfigPda: pdas.accountConfigPda,
        newMaxNotionalQuoteAtomic: maxNotional,
        newMaxSlippageBps: maxSlippage,
      }),
      buildSetKeeperIx({
        programId,
        owner,
        accountConfigPda: pdas.accountConfigPda,
        newKeeper: keeperAddr,
        newExpiresAt: expiresAt,
      }),
    );
    metadata = {
      mandateMode: params.mandateMode ?? 'DELEGATED',
      keeperAddress: keeperAddr,
      delegationExpiresAtSec: expiresAt.toString(),
      maxNotionalQuoteAtomic: maxNotional.toString(),
      maxSlippageBps: maxSlippage,
    };
  } else if (params.actionKind === 'SET_PAUSED') {
    const paused = params.paused ?? true;
    instructions.push(
      buildSetPausedIx({
        programId,
        owner,
        accountConfigPda: pdas.accountConfigPda,
        paused,
      }),
    );
    metadata = { paused };
  } else if (params.actionKind === 'REVOKE_KEEPER') {
    instructions.push(
      buildSetKeeperIx({
        programId,
        owner,
        accountConfigPda: pdas.accountConfigPda,
        newKeeper: address(SYSTEM_PROGRAM_ID),
        newExpiresAt: 0n,
      }),
    );
    metadata = {};
  } else if (params.actionKind === 'OWNER_RECOVERY_UNWIND') {
    const snap = await readLiveManagedOnChainSnapshot(params.ownerAddress, programId);
    let revInc = 0;
    if (!snap.paused) {
      instructions.push(
        buildSetPausedIx({ programId, owner, accountConfigPda: pdas.accountConfigPda, paused: true }),
      );
      revInc += 1;
    }
    let nextNonce = snap.onChainNextAuthNonce;
    const effRev = snap.accountRevision + revInc;
    if (snap.phoenixSignedBaseLots < 0n) {
      const mkt = await runtime.phoenix.readLiveSolMarketSnapshot();
      const refTicks = BigInt(Math.round((mkt.bestAskUsd ?? mkt.midUsd ?? 150) * 1000));
      const limitTicks = (refTicks * BigInt(10_000 + (params.maxSlippageBps ?? 150))) / 10_000n;
      instructions.push(
        buildExecutePhoenixOrderIx({
          programId,
          actor: owner,
          accountConfigPda: pdas.accountConfigPda,
          custodyPda: pdas.custodyPda,
          traderAccount: pdas.traderPda,
          phoenixEnv,
          side: 'LONG',
          numBaseLots: -snap.phoenixSignedBaseLots,
          priceInTicks: limitTicks,
          reduceOnly: true,
          expectedRefTicks: refTicks,
          requestedSlippageBps: params.maxSlippageBps ?? 150,
          authNonce: nextNonce,
          policyVersion: snap.policyVersion,
          accountRevision: effRev,
        }),
      );
      nextNonce += 1n;
    }
    if (snap.custodyWsolLamports > 0n) {
      const exitUrl = `https://api.jup.ag/swap/v2/build?inputMint=${WSOL_MINT}&outputMint=${MAINNET_USDC_MINT}&amount=${snap.custodyWsolLamports.toString()}&taker=${pdas.custodyPda}&dexes=Raydium&onlyDirectRoutes=true&slippageBps=300&wrapAndUnwrapSol=false`;
      const exitJup = (await (await fetch(exitUrl)).json()) as {
        outAmount: string;
        swapInstruction: { programId: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: string };
        addressLookupTableAddresses?: string[];
      };
      const cfg = decodeVidaAccountConfig((await runtime.transport.getAccountBytes(pdas.accountConfigPda))!);
      const outAmt = BigInt(exitJup.outAmount);
      const minOut = (outAmt * BigInt(10_000 - cfg.maxSlippageBps)) / 10_000n;
      instructions.push(
        buildExecuteJupiterSwapIx({
          programId,
          actor: owner,
          accountConfigPda: pdas.accountConfigPda,
          custodyPda: pdas.custodyPda,
          custodySourceAta: custWsolAta,
          custodyDestAta: custUsdcAta,
          perpAssetMap: phoenixEnv.perpAssetMap,
          inputAmount: snap.custodyWsolLamports,
          minOutAmount: minOut,
          expectedInputMint: address(WSOL_MINT),
          expectedOutputMint: address(MAINNET_USDC_MINT),
          authNonce: nextNonce,
          policyVersion: snap.policyVersion,
          accountRevision: effRev,
          swapIxData: new Uint8Array(Buffer.from(exitJup.swapInstruction.data, 'base64')),
          swapAccounts: exitJup.swapInstruction.accounts,
        }),
      );
      for (const a of exitJup.addressLookupTableAddresses ?? []) {
        altAddresses.push(address(a));
      }
    }
    if (instructions.length === 0) {
      throw new ManagedDomainError('NOTHING_TO_UNWIND', 'Positions and WSOL custody are already flat', 409);
    }
    metadata = { action: 'OWNER_RECOVERY_UNWIND' };
  } else if (params.actionKind === 'PHOENIX_WITHDRAW_TO_CUSTODY') {
    const snap = await readLiveManagedOnChainSnapshot(params.ownerAddress, programId);
    if (snap.phoenixCollateralAtomic <= 0n) {
      throw new ManagedDomainError('NO_PHOENIX_COLLATERAL', 'Phoenix Trader has zero collateral to withdraw', 409);
    }
    instructions.push(
      buildExecutePhoenixWithdrawToCustodyIx({
        programId,
        actor: owner,
        accountConfigPda: pdas.accountConfigPda,
        custodyPda: pdas.custodyPda,
        custodyFakeUsdcAta: custFakeAta,
        custodyCanonicalAta: custCanonAta,
        traderAccount: pdas.traderPda,
        phoenixEnv,
        amount: snap.phoenixCollateralAtomic,
        authNonce: snap.onChainNextAuthNonce,
        policyVersion: snap.policyVersion,
        accountRevision: snap.accountRevision,
      }),
    );
    metadata = { withdrawalId: params.withdrawalId ?? null, amount: snap.phoenixCollateralAtomic.toString() };
  } else if (params.actionKind === 'OWNER_WITHDRAW_SPL') {
    const snap = await readLiveManagedOnChainSnapshot(params.ownerAddress, programId);
    const managed = getVidaManagedService();
    const wReq = params.withdrawalId
      ? runtime.store.loadManagedWithdrawals(params.ownerAddress).find((w) => w.withdrawalId === params.withdrawalId)
      : undefined;
    if (wReq && wReq.destinationAta !== params.ownerAddress && wReq.destinationAta !== ownerUsdcAta && wReq.destinationAta !== ownerFakeAta) {
      throw new ManagedDomainError('INVALID_PAYOUT_DESTINATION', 'Destination does not belong to authenticated owner', 403);
    }
    const usdcToWd = wReq ? (snap.custodyUsdcAtomic < wReq.requestedUsdcAtomic ? snap.custodyUsdcAtomic : wReq.requestedUsdcAtomic) : snap.custodyUsdcAtomic;
    const fakeToWd = wReq ? (snap.custodyFakeUsdcAtomic < wReq.requestedFakeUsdcAtomic ? snap.custodyFakeUsdcAtomic : wReq.requestedFakeUsdcAtomic) : snap.custodyFakeUsdcAtomic;
    if (usdcToWd <= 0n && fakeToWd <= 0n) {
      throw new ManagedDomainError('NO_CUSTODY_BALANCE_READY', 'Move collateral to Custody PDA after cooldown before final owner withdraw', 409);
    }
    if (usdcToWd > 0n) {
      instructions.push(createAtaIdempotentIx(owner, owner, MAINNET_USDC_MINT, ownerUsdcAta));
      instructions.push(
        buildOwnerWithdrawSplIx({
          programId,
          owner,
          accountConfigPda: pdas.accountConfigPda,
          custodyPda: pdas.custodyPda,
          custodySourceAta: custUsdcAta,
          ownerDestAta: ownerUsdcAta,
          amount: usdcToWd,
        }),
      );
    }
    if (fakeToWd > 0n) {
      instructions.push(createAtaIdempotentIx(owner, owner, PHOENIX_FAKE_USDC_MINT, ownerFakeAta));
      instructions.push(
        buildOwnerWithdrawSplIx({
          programId,
          owner,
          accountConfigPda: pdas.accountConfigPda,
          custodyPda: pdas.custodyPda,
          custodySourceAta: custFakeAta,
          ownerDestAta: ownerFakeAta,
          amount: fakeToWd,
        }),
      );
    }
    void managed;
    metadata = {
      withdrawalId: params.withdrawalId ?? null,
      paidUsdcAtomic: usdcToWd.toString(),
      paidFakeUsdcAtomic: fakeToWd.toString(),
    };
  }

  const prepared = await prepareUnsignedTransaction({
    transport: runtime.transport,
    feePayer: params.ownerAddress,
    instructions,
    altAddresses,
  });
  const txId = `mtx_${Date.now()}_${randomUUID().slice(0, 8)}`;
  const expectedTxHash = createHash('sha256').update(prepared.messageBytesB64).digest('hex');

  const binding: ManagedPreparedTxBinding = {
    txId,
    ownerAddress: params.ownerAddress,
    actionKind: params.actionKind,
    programId,
    expectedMessageBase64: prepared.messageBytesB64,
    expectedTxHash,
    lastValidBlockHeight: prepared.lastValidBlockHeight,
    metadataJson: JSON.stringify(metadata),
    createdAtMs: Date.now(),
    consumedAtMs: null,
  };
  runtime.store.saveManagedPreparedTx(binding);

  return {
    txId,
    unsignedTxBase64: prepared.wireBase64,
    programId,
    binding,
  };
}

export async function submitAndVerifyManagedSignedTx(params: {
  ownerAddress: string;
  txId: string;
  signedTxBase64: string;
}) {
  const runtime = getVidaTradeRuntime();
  const binding = runtime.store.loadManagedPreparedTx(params.txId);
  if (!binding || binding.ownerAddress !== params.ownerAddress) {
    throw new ManagedDomainError('PREPARED_TX_NOT_FOUND', `Prepared tx ${params.txId} not found`, 404);
  }
  if (binding.consumedAtMs !== null) {
    throw new ManagedDomainError('PREPARED_TX_ALREADY_CONSUMED', `Prepared tx ${params.txId} already submitted`, 409);
  }

  const verified = await verifySignedTransactionAgainstPrepared({
    signedWireBytes: new Uint8Array(Buffer.from(params.signedTxBase64, 'base64')),
    expectedUnsignedMessageB64: binding.expectedMessageBase64,
    expectedOwner: params.ownerAddress,
  });

  const submitted = await runtime.transport.broadcastAndConfirm(verified.wireBase64, verified.signature);
  await runtime.transport.getParsedTransactionReceipt(submitted.signature);
  const programId = address(binding.programId);
  const postSnap = await readLiveManagedOnChainSnapshot(params.ownerAddress, programId);
  const meta = JSON.parse(binding.metadataJson) as Record<string, string | number | boolean | null>;
  const managed = getVidaManagedService();
  const nowMs = Date.now();

  runtime.store.saveManagedPreparedTx({ ...binding, consumedAtMs: nowMs });

  let account = managed.getManagedAccount(params.ownerAddress);
  if (binding.actionKind === 'INIT_ACCOUNT') {
    account = await managed.createManagedAccount({
      ownerAddress: params.ownerAddress,
      programId,
      keeperAddress: String(meta.keeperAddress),
      mandateMode: (meta.mandateMode as 'MANUAL' | 'SUGGEST' | 'DELEGATED') ?? 'MANUAL',
      delegationExpiresAtSec: BigInt(String(meta.delegationExpiresAtSec ?? '0')),
      maxNotionalQuoteAtomic: BigInt(String(meta.maxNotionalQuoteAtomic ?? '25000000')),
      maxSlippageBps: Number(meta.maxSlippageBps ?? 150),
      onChainInitialized: true,
      initTxSignature: submitted.signature,
      nowMs,
    });
    account = managed.syncFromChainSnapshot({ ownerAddress: params.ownerAddress, snapshot: postSnap, nowMs });
  } else if (binding.actionKind === 'OWNER_DEPOSIT_SPL') {
    account = managed.recordOwnerDeposit({
      ownerAddress: params.ownerAddress,
      usdcAtomic: BigInt(String(meta.usdcAtomic ?? '0')),
      fakeUsdcAtomic: BigInt(String(meta.fakeUsdcAtomic ?? '0')),
      depositSignature: submitted.signature,
      feeLamports: submitted.feeLamports,
      postChainSnapshot: postSnap,
      nowMs,
    });
  } else if (binding.actionKind === 'UPDATE_MANDATE') {
    account = managed.applyOwnerControl({
      ownerAddress: params.ownerAddress,
      action: 'UPDATE_MANDATE',
      mandateMode: (meta.mandateMode as 'MANUAL' | 'SUGGEST' | 'DELEGATED') ?? 'DELEGATED',
      keeperAddress: String(meta.keeperAddress),
      delegationExpiresAtSec: BigInt(String(meta.delegationExpiresAtSec ?? '0')),
      maxNotionalQuoteAtomic: BigInt(String(meta.maxNotionalQuoteAtomic ?? '25000000')),
      maxSlippageBps: Number(meta.maxSlippageBps ?? 150),
      txSignature: submitted.signature,
      postChainSnapshot: postSnap,
      nowMs,
    });
  } else if (binding.actionKind === 'SET_PAUSED') {
    account = managed.applyOwnerControl({
      ownerAddress: params.ownerAddress,
      action: meta.paused ? 'PAUSE' : 'UNPAUSE',
      txSignature: submitted.signature,
      postChainSnapshot: postSnap,
      nowMs,
    });
  } else if (binding.actionKind === 'REVOKE_KEEPER') {
    account = managed.applyOwnerControl({
      ownerAddress: params.ownerAddress,
      action: 'REVOKE_KEEPER',
      txSignature: submitted.signature,
      postChainSnapshot: postSnap,
      nowMs,
    });
  } else if (binding.actionKind === 'OWNER_RECOVERY_UNWIND') {
    account = managed.syncFromChainSnapshot({ ownerAddress: params.ownerAddress, snapshot: postSnap, nowMs });
  } else if (binding.actionKind === 'PHOENIX_WITHDRAW_TO_CUSTODY') {
    account = managed.syncFromChainSnapshot({ ownerAddress: params.ownerAddress, snapshot: postSnap, nowMs });
    if (meta.withdrawalId) {
      managed.advanceManagedWithdrawal({
        ownerAddress: params.ownerAddress,
        withdrawalId: String(meta.withdrawalId),
        actorRole: 'OWNER',
        targetStage: 'AVAILABLE_IN_CUSTODY',
        currentSlot: postSnap.currentSlot,
        nowMs,
      });
    }
  } else if (binding.actionKind === 'OWNER_WITHDRAW_SPL') {
    if (meta.withdrawalId) {
      managed.advanceManagedWithdrawal({
        ownerAddress: params.ownerAddress,
        withdrawalId: String(meta.withdrawalId),
        actorRole: 'OWNER',
        targetStage: 'CONFIRMED_PAID',
        currentSlot: postSnap.currentSlot,
        ownerPayoutSignature: submitted.signature,
        paidUsdcAtomic: BigInt(String(meta.paidUsdcAtomic ?? '0')),
        paidFakeUsdcAtomic: BigInt(String(meta.paidFakeUsdcAtomic ?? '0')),
        feeLamports: submitted.feeLamports,
        postChainSnapshot: postSnap,
        nowMs,
      });
    }
    account = managed.syncFromChainSnapshot({ ownerAddress: params.ownerAddress, snapshot: postSnap, nowMs });
  }

  return {
    signature: submitted.signature,
    slot: submitted.slot.toString(),
    feeLamports: submitted.feeLamports.toString(),
    account,
  };
}

export async function executeManagedKeeperCycleOnChain(params: {
  ownerAddress: string;
  idempotencyKey: string;
  explicitScenarioFundingCarryUsdcAtomic?: bigint | null;
}) {
  const runtime = getVidaTradeRuntime();
  const managed = getVidaManagedService();
  const programId = await ensureManagedProgramOnSurfpool();
  const localKeeper = await getLocalTestKeeperSigner();
  const acctBefore = managed.getManagedAccount(params.ownerAddress);
  if (!acctBefore) {
    throw new ManagedDomainError('MANAGED_ACCOUNT_NOT_FOUND', 'Managed account not initialized', 404);
  }
  const pdas = await deriveVidaManagedAddresses(programId, address(params.ownerAddress));
  const env = getSolanaPhoenixEnv();
  const market = await readLiveManagedMarketInputs(
    acctBefore.custodyUsdcAtomic > 0n
      ? acctBefore.custodyUsdcAtomic > acctBefore.maxNotionalQuoteAtomic
        ? acctBefore.maxNotionalQuoteAtomic
        : acctBefore.custodyUsdcAtomic
      : 10_000_000n,
    params.explicitScenarioFundingCarryUsdcAtomic ?? null,
  );

  return managed.runKeeperCycle({
    ownerAddress: params.ownerAddress,
    workerId: 'local-test-keeper-worker',
    idempotencyKey: params.idempotencyKey,
    market,
    executor: async (op, acct) => {
      if (acct.keeperAddress !== localKeeper.address) {
        return {
          outcome: 'FAILED_NO_EFFECT',
          txSignature: null,
          note: `Keeper ${acct.keeperAddress} does not match local Surfpool test keeper ${localKeeper.address}`,
        };
      }
      await runtime.transport.airdropLocal(localKeeper.address, 500_000_000n).catch(() => {});
      await runtime.phoenix.refreshLocalOracleAndSpline();

      const [custUsdcAta, custWsolAta, custFakeAta, custCanonAta] = await Promise.all([
        runtime.transport.findAssociatedTokenAddress(pdas.custodyPda, address(MAINNET_USDC_MINT)),
        runtime.transport.findAssociatedTokenAddress(pdas.custodyPda, address(WSOL_MINT)),
        runtime.transport.findAssociatedTokenAddress(pdas.custodyPda, address(PHOENIX_FAKE_USDC_MINT)),
        runtime.transport.findAssociatedTokenAddress(pdas.custodyPda, address(PHOENIX_CANONICAL_COLLATERAL_MINT)),
      ]);

      const cfg = decodeVidaAccountConfig((await runtime.transport.getAccountBytes(pdas.accountConfigPda))!);
      let nonce = cfg.nextAuthNonce;
      let totalFee = 0n;
      let lastSig: string | null = null;
      let lastValidBh: bigint | null = null;

      try {
        if (op.actionKind === 'ENTER_PAIR') {
          const fakeDepositAmt =
            acct.custodyFakeUsdcAtomic > cfg.maxNotionalQuoteAtomic
              ? cfg.maxNotionalQuoteAtomic
              : acct.custodyFakeUsdcAtomic;
          if (fakeDepositAmt > 0n && acct.phoenixCollateralAtomic === 0n) {
            const depIx = buildExecutePhoenixDepositIx({
              programId,
              actor: localKeeper.address,
              accountConfigPda: pdas.accountConfigPda,
              custodyPda: pdas.custodyPda,
              custodyFakeUsdcAta: custFakeAta,
              custodyCanonicalAta: custCanonAta,
              traderAccount: pdas.traderPda,
              phoenixEnv: env,
              amount: fakeDepositAmt,
              authNonce: nonce,
              policyVersion: cfg.policyVersion,
              accountRevision: cfg.accountRevision,
            });
            const rDep = await runtime.transport.sendAndConfirm(localKeeper, [
              { ...depIx, accounts: depIx.accounts?.map((a) => (a.address === localKeeper.address ? { ...a, signer: localKeeper } : a)) } as Instruction,
            ]);
            nonce += 1n;
            totalFee += rDep.feeLamports;
            lastSig = rDep.signature;
          }

          const jupUrl = `https://api.jup.ag/swap/v2/build?inputMint=${MAINNET_USDC_MINT}&outputMint=${WSOL_MINT}&amount=${op.amountAtomic.toString()}&taker=${pdas.custodyPda}&dexes=Raydium&onlyDirectRoutes=true&slippageBps=${cfg.maxSlippageBps}&wrapAndUnwrapSol=false`;
          const jupJson = (await (await fetch(jupUrl)).json()) as {
            outAmount: string;
            swapInstruction: { programId: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: string };
            addressLookupTableAddresses?: string[];
          };
          const outAmt = BigInt(jupJson.outAmount);
          const minOut = (outAmt * BigInt(10_000 - cfg.maxSlippageBps)) / 10_000n;
          const jupIx = buildExecuteJupiterSwapIx({
            programId,
            actor: localKeeper.address,
            accountConfigPda: pdas.accountConfigPda,
            custodyPda: pdas.custodyPda,
            custodySourceAta: custUsdcAta,
            custodyDestAta: custWsolAta,
            perpAssetMap: env.perpAssetMap,
            inputAmount: op.amountAtomic,
            minOutAmount: minOut,
            expectedInputMint: address(MAINNET_USDC_MINT),
            expectedOutputMint: address(WSOL_MINT),
            authNonce: nonce,
            policyVersion: cfg.policyVersion,
            accountRevision: cfg.accountRevision,
            swapIxData: new Uint8Array(Buffer.from(jupJson.swapInstruction.data, 'base64')),
            swapAccounts: jupJson.swapInstruction.accounts,
          });
          const alts = (jupJson.addressLookupTableAddresses ?? []).map((a) => address(a));
          const rJup = await runtime.transport.sendAndConfirm(
            localKeeper,
            [
              { ...jupIx, accounts: jupIx.accounts?.map((a) => (a.address === localKeeper.address ? { ...a, signer: localKeeper } : a)) } as Instruction,
            ],
            alts,
          );
          nonce += 1n;
          totalFee += rJup.feeLamports;
          lastSig = rJup.signature;

          const snapMid = await readLiveManagedOnChainSnapshot(params.ownerAddress, programId);
          const sized = sizePerpShortFromSpotLamports(snapMid.custodyWsolLamports);
          const mkt = await runtime.phoenix.readLiveSolMarketSnapshot();
          const refTicks = BigInt(Math.round((mkt.bestBidUsd ?? mkt.midUsd ?? 150) * 1000));
          const limitTicks = (refTicks * BigInt(10_000 - cfg.maxSlippageBps)) / 10_000n;
          const phxIx = buildExecutePhoenixOrderIx({
            programId,
            actor: localKeeper.address,
            accountConfigPda: pdas.accountConfigPda,
            custodyPda: pdas.custodyPda,
            traderAccount: pdas.traderPda,
            phoenixEnv: env,
            side: 'SHORT',
            numBaseLots: sized.shortBaseLots,
            priceInTicks: limitTicks,
            reduceOnly: false,
            expectedRefTicks: refTicks,
            requestedSlippageBps: cfg.maxSlippageBps,
            authNonce: nonce,
            policyVersion: cfg.policyVersion,
            accountRevision: cfg.accountRevision,
          });
          const rPhx = await runtime.transport.sendAndConfirm(localKeeper, [
            { ...phxIx, accounts: phxIx.accounts?.map((a) => (a.address === localKeeper.address ? { ...a, signer: localKeeper } : a)) } as Instruction,
          ]);
          totalFee += rPhx.feeLamports;
          lastSig = rPhx.signature;

          const post = await readLiveManagedOnChainSnapshot(params.ownerAddress, programId);
          return {
            outcome: 'CONFIRMED',
            txSignature: lastSig,
            lastValidBlockHeight: lastValidBh,
            spotCostDeltaUsdcAtomic: op.amountAtomic,
            perpContributedDeltaAtomic: fakeDepositAmt,
            feesPaidLamports: totalFee,
            postChainSnapshot: post,
            note: `Keeper executed real CPI deposit + swap + short (${sized.shortBaseLots.toString()} lots)`,
          };
        }

        // UNWIND_FOR_WITHDRAWAL
        const snapPre = await readLiveManagedOnChainSnapshot(params.ownerAddress, programId);
        if (snapPre.phoenixSignedBaseLots < 0n) {
          const mkt = await runtime.phoenix.readLiveSolMarketSnapshot();
          const refTicks = BigInt(Math.round((mkt.bestAskUsd ?? mkt.midUsd ?? 150) * 1000));
          const limitTicks = (refTicks * BigInt(10_000 + cfg.maxSlippageBps)) / 10_000n;
          const closeIx = buildExecutePhoenixOrderIx({
            programId,
            actor: localKeeper.address,
            accountConfigPda: pdas.accountConfigPda,
            custodyPda: pdas.custodyPda,
            traderAccount: pdas.traderPda,
            phoenixEnv: env,
            side: 'LONG',
            numBaseLots: -snapPre.phoenixSignedBaseLots,
            priceInTicks: limitTicks,
            reduceOnly: true,
            expectedRefTicks: refTicks,
            requestedSlippageBps: cfg.maxSlippageBps,
            authNonce: nonce,
            policyVersion: cfg.policyVersion,
            accountRevision: cfg.accountRevision,
          });
          const rClose = await runtime.transport.sendAndConfirm(localKeeper, [
            { ...closeIx, accounts: closeIx.accounts?.map((a) => (a.address === localKeeper.address ? { ...a, signer: localKeeper } : a)) } as Instruction,
          ]);
          nonce += 1n;
          totalFee += rClose.feeLamports;
          lastSig = rClose.signature;
        }
        const postClose = await readLiveManagedOnChainSnapshot(params.ownerAddress, programId);
        let proceeds = 0n;
        if (postClose.custodyWsolLamports > 0n) {
          const exitUrl = `https://api.jup.ag/swap/v2/build?inputMint=${WSOL_MINT}&outputMint=${MAINNET_USDC_MINT}&amount=${postClose.custodyWsolLamports.toString()}&taker=${pdas.custodyPda}&dexes=Raydium&onlyDirectRoutes=true&slippageBps=${cfg.maxSlippageBps}&wrapAndUnwrapSol=false`;
          const exitJup = (await (await fetch(exitUrl)).json()) as {
            outAmount: string;
            swapInstruction: { programId: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: string };
            addressLookupTableAddresses?: string[];
          };
          const outAmt = BigInt(exitJup.outAmount);
          const minOut = (outAmt * BigInt(10_000 - cfg.maxSlippageBps)) / 10_000n;
          const exitIx = buildExecuteJupiterSwapIx({
            programId,
            actor: localKeeper.address,
            accountConfigPda: pdas.accountConfigPda,
            custodyPda: pdas.custodyPda,
            custodySourceAta: custWsolAta,
            custodyDestAta: custUsdcAta,
            perpAssetMap: env.perpAssetMap,
            inputAmount: postClose.custodyWsolLamports,
            minOutAmount: minOut,
            expectedInputMint: address(WSOL_MINT),
            expectedOutputMint: address(MAINNET_USDC_MINT),
            authNonce: nonce,
            policyVersion: cfg.policyVersion,
            accountRevision: cfg.accountRevision,
            swapIxData: new Uint8Array(Buffer.from(exitJup.swapInstruction.data, 'base64')),
            swapAccounts: exitJup.swapInstruction.accounts,
          });
          const alts = (exitJup.addressLookupTableAddresses ?? []).map((a) => address(a));
          const rExit = await runtime.transport.sendAndConfirm(
            localKeeper,
            [
              { ...exitIx, accounts: exitIx.accounts?.map((a) => (a.address === localKeeper.address ? { ...a, signer: localKeeper } : a)) } as Instruction,
            ],
            alts,
          );
          proceeds = outAmt;
          totalFee += rExit.feeLamports;
          lastSig = rExit.signature;
        }
        const post = await readLiveManagedOnChainSnapshot(params.ownerAddress, programId);
        return {
          outcome: 'CONFIRMED',
          txSignature: lastSig,
          lastValidBlockHeight: lastValidBh,
          spotProceedsDeltaUsdcAtomic: proceeds,
          feesPaidLamports: totalFee,
          postChainSnapshot: post,
          note: `Keeper unwound perp + spot cleanly on-chain`,
        };
      } catch (err) {
        if (err instanceof PreflightSimulationError || err instanceof ConfirmedTransactionFailureError) {
          return {
            outcome: 'FAILED_NO_EFFECT',
            txSignature: err instanceof ConfirmedTransactionFailureError ? err.signature : null,
            note: err.message,
          };
        }
        return {
          outcome: 'UNKNOWN_TIMEOUT',
          txSignature: lastSig,
          lastValidBlockHeight: lastValidBh,
          note: err instanceof Error ? err.message : 'Keeper tx outcome uncertain',
        };
      }
    },
  });
}

export async function reconcileManagedOperationsOnChain(ownerAddress: string) {
  const runtime = getVidaTradeRuntime();
  const managed = getVidaManagedService();
  const programId = await ensureManagedProgramOnSurfpool();
  const [snap, currentBlockHeight] = await Promise.all([
    readLiveManagedOnChainSnapshot(ownerAddress, programId),
    runtime.transport.getBlockHeight(),
  ]);

  const ops = runtime.store
    .loadManagedOperations(ownerAddress)
    .filter((o) => o.status === 'SUBMITTED' || o.status === 'UNKNOWN_OUTCOME');

  const txStatusMap = new Map<string, ManagedTxVerificationStatus>();
  for (const op of ops) {
    if (!op.txSignature) continue;
    const st = await runtime.transport.getSignatureConfirmationStatus(op.txSignature);
    if (st.found) {
      txStatusMap.set(op.txSignature, st.err ? 'CONFIRMED_ERROR' : 'CONFIRMED_SUCCESS');
    } else if (op.lastValidBlockHeight !== null && currentBlockHeight > op.lastValidBlockHeight) {
      txStatusMap.set(op.txSignature, 'NOT_FOUND_BLOCKHASH_EXPIRED');
    } else {
      txStatusMap.set(op.txSignature, 'NOT_FOUND_BLOCKHASH_ACTIVE');
    }
  }

  return managed.reconcileInflightOperations({
    ownerAddress,
    chainSnapshot: snap,
    txStatusBySignature: txStatusMap,
  });
}

void bindJupiterQuoteToManagedSwap;
void ({} as BoundManagedSwapParams);
