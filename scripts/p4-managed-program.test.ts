import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  address,
  AccountRole,
  createKeyPairSignerFromPrivateKeyBytes,
  generateKeyPairSigner,
  type Address,
  type Instruction,
  type TransactionSigner,
} from '@solana/kit';
import {
  Authority,
  GlobalConfigurationAddress,
  LogAuthorityAddress,
  PhoenixProgramAddress,
  buildRegisterTraderIxResolved,
  decodeTrader,
} from '@ellipsis-labs/rise';
import { LocalSolanaTransport } from '../src/adapters/rpc.js';
import {
  PHOENIX_CANONICAL_COLLATERAL_MINT,
  PHOENIX_FAKE_USDC_MINT,
  PhoenixPerpLocalAdapter,
} from '../src/adapters/phoenix-perp.js';
import { MAINNET_USDC_MINT, WSOL_MINT } from '../src/adapters/jupiter-spot.js';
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
} from '../src/managed/vida-managed-client.js';
import { SYSTEM_PROGRAM_ID } from '../src/managed/vida-program-constants.js';

const RPC_URL = process.env.VIDA_SURFPOOL_RPC_URL ?? 'http://127.0.0.1:8899';

const fixture = JSON.parse(
  readFileSync('node_modules/@ellipsis-labs/rise/test-fixtures/default-localnet.json', 'utf8'),
) as {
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

function attachSigners(
  ix: Instruction,
  signerMap: Map<string, TransactionSigner>,
): Instruction {
  return {
    programAddress: ix.programAddress,
    accounts: (ix.accounts ?? []).map((a) => {
      const isSig =
        a.role === AccountRole.READONLY_SIGNER || a.role === AccountRole.WRITABLE_SIGNER;
      const s = isSig ? signerMap.get(a.address) : undefined;
      return {
        address: a.address,
        role: a.role,
        ...(s ? { signer: s } : {}),
      };
    }),
    data: ix.data,
  };
}

function getDeployedProgramId(): Address {
  if (process.env.VIDA_MANAGED_PROGRAM_ID) {
    return address(process.env.VIDA_MANAGED_PROGRAM_ID);
  }
  const out = execFileSync(
    'wsl.exe',
    [
      'bash',
      '-c',
      'export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"; solana-keygen new --no-bip39-passphrase --force -o /tmp/vida-p4-deployer.json >/dev/null; solana-keygen new --no-bip39-passphrase --force -o /tmp/vida-p4-program.json >/dev/null; solana config set --url http://127.0.0.1:8899 --keypair /tmp/vida-p4-deployer.json >/dev/null; solana airdrop 20 >/dev/null; solana program deploy /mnt/d/Dev/VIDA/target/deploy/vida_managed.so --program-id /tmp/vida-p4-program.json --use-rpc >/dev/null; solana address -k /tmp/vida-p4-program.json',
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const lines = out.trim().split(/\r?\n/);
  return address(lines[lines.length - 1].trim());
}

async function assertCustomProgramError(
  fn: () => Promise<unknown>,
  expectedCustomCode: number,
  label: string,
) {
  let caught: unknown = null;
  try {
    await fn();
  } catch (e) {
    caught = e;
  }
  assert.ok(caught, `${label}: expected rejection with Custom(${expectedCustomCode}), but succeeded`);
  const dump = JSON.stringify(caught, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)) + String(caught);
  const hexCode = '0x' + expectedCustomCode.toString(16);
  assert.ok(
    dump.includes(String(expectedCustomCode)) || dump.toLowerCase().includes(hexCode.toLowerCase()),
    `${label}: expected custom error ${expectedCustomCode} (${hexCode}), got: ${dump}`,
  );
}

test('P4.1 — Direct SBF program verification: owner custody, bounded keeper delegation, unilateral recovery, and all 11 adverse rejections', async () => {
  const programId = getDeployedProgramId();
  const transport = new LocalSolanaTransport(RPC_URL);
  const phoenix = new PhoenixPerpLocalAdapter(transport);
  await phoenix.initLocalSigners();
  await phoenix.refreshLocalOracleAndSpline();

  const payerSeed = new Uint8Array(
    createHash('sha256').update(`${fixture.keypairBaseSeed}-payer`).digest(),
  );
  const payer = await createKeyPairSignerFromPrivateKeyBytes(payerSeed);
  const ownerA = await generateKeyPairSigner();
  const ownerB = await generateKeyPairSigner();
  const keeper = await generateKeyPairSigner();
  const attacker = await generateKeyPairSigner();

  await Promise.all([
    transport.airdropLocal(ownerA.address, 5_000_000_000n),
    transport.airdropLocal(ownerB.address, 2_000_000_000n),
    transport.airdropLocal(keeper.address, 2_000_000_000n),
    transport.airdropLocal(attacker.address, 2_000_000_000n),
  ]);

  const signerMap = new Map<string, TransactionSigner>([
    [payer.address, payer],
    [ownerA.address, ownerA],
    [ownerB.address, ownerB],
    [keeper.address, keeper],
    [attacker.address, attacker],
  ]);

  const market = fixture.markets.find((m) => m.symbol === 'SOL')!;
  const phoenixEnv: PhoenixFixtureEnv = {
    logAuthority: address(fixture.addresses.logAuthority),
    globalConfig: address(fixture.addresses.globalConfig),
    perpAssetMap: address(fixture.addresses.perpAssetMap),
    globalVault: address(fixture.addresses.globalVault),
    withdrawQueue: address(fixture.addresses.withdrawQueue),
    globalTraderIndex: fixture.addresses.globalTraderIndex,
    activeTraderBuffer: fixture.addresses.activeTraderBuffer,
    emberState: address(fixture.addresses.emberState),
    emberVault: address(fixture.addresses.emberVault),
    solOrderbook: address(market.orderbook),
    solSpline: address(market.spline),
    fakeUsdcMint: address(PHOENIX_FAKE_USDC_MINT),
    canonicalCollateralMint: address(PHOENIX_CANONICAL_COLLATERAL_MINT),
    baseLotDecimals: market.baseLotDecimals,
    tickSizeInQuoteLotsPerBaseLot: market.tickSizeInQuoteLotsPerBaseLot,
  };

  const pdasA = await deriveVidaManagedAddresses(programId, ownerA.address);
  await transport.airdropLocal(pdasA.custodyPda, 1_000_000_000n);

  const createAtaIx = (ataOwner: Address, mint: string, ata: Address): Instruction => ({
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
  });

  // Create ATAs for ownerA, custodyPda(A), ownerB, keeper, plus unapproved USDT mint for asset-mint rejection test
  const USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
  const [
    ownerAUsdcAta,
    ownerAFakeAta,
    ownerAWsolAta,
    ownerBUsdcAta,
    keeperFakeAta,
    custUsdcAta,
    custWsolAta,
    custFakeAta,
    custCanonAta,
    custUsdtAta,
    ownerAUsdtAta,
  ] = await Promise.all([
    transport.findAssociatedTokenAddress(ownerA.address, address(MAINNET_USDC_MINT)),
    transport.findAssociatedTokenAddress(ownerA.address, address(PHOENIX_FAKE_USDC_MINT)),
    transport.findAssociatedTokenAddress(ownerA.address, address(WSOL_MINT)),
    transport.findAssociatedTokenAddress(ownerB.address, address(MAINNET_USDC_MINT)),
    transport.findAssociatedTokenAddress(keeper.address, address(PHOENIX_FAKE_USDC_MINT)),
    transport.findAssociatedTokenAddress(pdasA.custodyPda, address(MAINNET_USDC_MINT)),
    transport.findAssociatedTokenAddress(pdasA.custodyPda, address(WSOL_MINT)),
    transport.findAssociatedTokenAddress(pdasA.custodyPda, address(PHOENIX_FAKE_USDC_MINT)),
    transport.findAssociatedTokenAddress(pdasA.custodyPda, address(PHOENIX_CANONICAL_COLLATERAL_MINT)),
    transport.findAssociatedTokenAddress(pdasA.custodyPda, address(USDT_MINT)),
    transport.findAssociatedTokenAddress(ownerA.address, address(USDT_MINT)),
  ]);

  await transport.sendAndConfirm(payer, [
    createAtaIx(ownerA.address, MAINNET_USDC_MINT, ownerAUsdcAta),
    createAtaIx(ownerA.address, PHOENIX_FAKE_USDC_MINT, ownerAFakeAta),
    createAtaIx(ownerA.address, WSOL_MINT, ownerAWsolAta),
    createAtaIx(ownerB.address, MAINNET_USDC_MINT, ownerBUsdcAta),
    createAtaIx(keeper.address, PHOENIX_FAKE_USDC_MINT, keeperFakeAta),
    createAtaIx(pdasA.custodyPda, MAINNET_USDC_MINT, custUsdcAta),
    createAtaIx(pdasA.custodyPda, WSOL_MINT, custWsolAta),
    createAtaIx(pdasA.custodyPda, PHOENIX_FAKE_USDC_MINT, custFakeAta),
    createAtaIx(pdasA.custodyPda, PHOENIX_CANONICAL_COLLATERAL_MINT, custCanonAta),
    createAtaIx(pdasA.custodyPda, USDT_MINT, custUsdtAta),
    createAtaIx(ownerA.address, USDT_MINT, ownerAUsdtAta),
  ]);

  await Promise.all([
    transport.rawRpcCall('surfnet_setTokenAccount', [ownerA.address, MAINNET_USDC_MINT, { amount: 40_000_000, state: 'initialized' }]),
    transport.rawRpcCall('surfnet_setTokenAccount', [ownerA.address, PHOENIX_FAKE_USDC_MINT, { amount: 40_000_000, state: 'initialized' }]),
    transport.rawRpcCall('surfnet_setTokenAccount', [ownerA.address, USDT_MINT, { amount: 10_000_000, state: 'initialized' }]),
  ]);

  // Register Custody PDA Trader on Phoenix local fixture (admin-gated onboarding)
  const regIx = buildRegisterTraderIxResolved({
    exchange: {
      phoenixProgramAddress: fixture.programs.phoenixEternal as PhoenixProgramAddress,
      logAuthorityAddress: fixture.addresses.logAuthority as LogAuthorityAddress,
      globalConfigurationAddress: fixture.addresses.globalConfig as GlobalConfigurationAddress,
    },
    trader: {
      payer: payer.address as Authority,
      authority: pdasA.custodyPda as Authority,
      traderAccount: pdasA.traderPda,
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
        ? { address: address(pdasA.traderPda), role: AccountRole.WRITABLE }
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
  await transport.sendAndConfirm(payer, [
    attachSigners(regIx as unknown as Instruction, signerMap),
    enIx,
  ]);

  // Initialize AccountConfig + Custody PDA for ownerA
  const currentTs = BigInt(Math.floor(Date.now() / 1000)) + 3600n;
  const initIx = buildInitializeAccountIx({
    programId,
    payer: payer.address,
    owner: ownerA.address,
    accountConfigPda: pdasA.accountConfigPda,
    custodyPda: pdasA.custodyPda,
    keeper: keeper.address,
    delegationExpiresAt: currentTs + 86_400n,
    maxNotionalQuoteAtomic: 20_000_000n, // $20 limit
    maxSlippageBps: 150,
    allowedUsdcMint: address(MAINNET_USDC_MINT),
    allowedWsolMint: address(WSOL_MINT),
    allowedPerpCollateralMint: address(PHOENIX_FAKE_USDC_MINT),
    allowedPerpCanonicalMint: address(PHOENIX_CANONICAL_COLLATERAL_MINT),
    allowedPerpMarket: address(market.orderbook),
    custodyTraderAccount: pdasA.traderPda,
  });
  await transport.sendAndConfirm(payer, [attachSigners(initIx, signerMap)]);
  const cfg0 = decodeVidaAccountConfig((await transport.getAccountBytes(pdasA.accountConfigPda))!);
  assert.equal(cfg0.owner, ownerA.address);
  assert.equal(cfg0.keeper, keeper.address);
  assert.equal(cfg0.policyVersion, 1);
  assert.equal(cfg0.accountRevision, 1);

  // Positive: Owner deposits 15 USDC & 15 fakeUsdc into Custody PDAs
  await transport.sendAndConfirm(payer, [
    attachSigners(
      buildOwnerDepositSplIx({
        programId,
        owner: ownerA.address,
        accountConfigPda: pdasA.accountConfigPda,
        custodyPda: pdasA.custodyPda,
        ownerSourceAta: ownerAUsdcAta,
        custodyDestAta: custUsdcAta,
        amount: 15_000_000n,
      }),
      signerMap,
    ),
    attachSigners(
      buildOwnerDepositSplIx({
        programId,
        owner: ownerA.address,
        accountConfigPda: pdasA.accountConfigPda,
        custodyPda: pdasA.custodyPda,
        ownerSourceAta: ownerAFakeAta,
        custodyDestAta: custFakeAta,
        amount: 15_000_000n,
      }),
      signerMap,
    ),
  ]);
  assert.equal(await transport.getTokenBalance(pdasA.custodyPda, address(MAINNET_USDC_MINT)), 15_000_000n);
  assert.equal(await transport.getTokenBalance(pdasA.custodyPda, address(PHOENIX_FAKE_USDC_MINT)), 15_000_000n);

  // ADVERSE A1: Cross-owner account access (ownerB tries SetPaused or OwnerDepositSpl on ownerA's PDA) -> 6004 UnauthorizedActor
  await assertCustomProgramError(
    () =>
      transport.sendAndConfirm(payer, [
        attachSigners(
          buildSetPausedIx({
            programId,
            owner: ownerB.address,
            accountConfigPda: pdasA.accountConfigPda,
            paused: true,
          }),
          signerMap,
        ),
      ]),
    6004,
    'A1 cross-owner SetPaused',
  );

  // ADVERSE A2: Unauthorized external withdrawal (keeper calls OwnerWithdrawSpl) -> 6004 UnauthorizedActor
  await assertCustomProgramError(
    () =>
      transport.sendAndConfirm(payer, [
        attachSigners(
          buildOwnerWithdrawSplIx({
            programId,
            owner: keeper.address,
            accountConfigPda: pdasA.accountConfigPda,
            custodyPda: pdasA.custodyPda,
            custodySourceAta: custUsdcAta,
            ownerDestAta: keeperFakeAta,
            amount: 1_000_000n,
          }),
          signerMap,
        ),
      ]),
    6004,
    'A2 keeper unauthorized external withdrawal',
  );

  // ADVERSE A3: Incorrect payout destination (ownerA passes ownerB's USDC ATA) -> 6017 InvalidPayoutDestination
  await assertCustomProgramError(
    () =>
      transport.sendAndConfirm(payer, [
        attachSigners(
          buildOwnerWithdrawSplIx({
            programId,
            owner: ownerA.address,
            accountConfigPda: pdasA.accountConfigPda,
            custodyPda: pdasA.custodyPda,
            custodySourceAta: custUsdcAta,
            ownerDestAta: ownerBUsdcAta,
            amount: 1_000_000n,
          }),
          signerMap,
        ),
      ]),
    6017,
    'A3 incorrect payout destination',
  );

  // ADVERSE A4: Incorrect asset mint or token account (USDT not allowed) -> 6015 InvalidAssetMint
  await assertCustomProgramError(
    () =>
      transport.sendAndConfirm(payer, [
        attachSigners(
          buildOwnerDepositSplIx({
            programId,
            owner: ownerA.address,
            accountConfigPda: pdasA.accountConfigPda,
            custodyPda: pdasA.custodyPda,
            ownerSourceAta: ownerAUsdtAta,
            custodyDestAta: custUsdtAta,
            amount: 1_000_000n,
          }),
          signerMap,
        ),
      ]),
    6015,
    'A4 unapproved asset mint deposit',
  );

  // ADVERSE A8 (deposit): Amount > 20_000_000 cap -> 6010 AmountLimitExceeded
  await assertCustomProgramError(
    () =>
      transport.sendAndConfirm(payer, [
        attachSigners(
          buildExecutePhoenixDepositIx({
            programId,
            actor: keeper.address,
            accountConfigPda: pdasA.accountConfigPda,
            custodyPda: pdasA.custodyPda,
            custodyFakeUsdcAta: custFakeAta,
            custodyCanonicalAta: custCanonAta,
            traderAccount: pdasA.traderPda,
            phoenixEnv,
            amount: 25_000_000n,
            authNonce: 1n,
            policyVersion: 1,
            accountRevision: 1,
          }),
          signerMap,
        ),
      ]),
    6010,
    'A8 amount-limit exceeded on PhoenixDeposit',
  );

  // ADVERSE A9 (deposit target): Wrong ember program ID -> 6014 UnauthorizedCpiTarget
  await assertCustomProgramError(
    () =>
      transport.sendAndConfirm(payer, [
        attachSigners(
          buildExecutePhoenixDepositIx({
            programId,
            actor: keeper.address,
            accountConfigPda: pdasA.accountConfigPda,
            custodyPda: pdasA.custodyPda,
            custodyFakeUsdcAta: custFakeAta,
            custodyCanonicalAta: custCanonAta,
            traderAccount: pdasA.traderPda,
            phoenixEnv,
            amount: 5_000_000n,
            authNonce: 1n,
            policyVersion: 1,
            accountRevision: 1,
            emberProgramOverride: address(SYSTEM_PROGRAM_ID),
          }),
          signerMap,
        ),
      ]),
    6014,
    'A9 unauthorized CPI target on PhoenixDeposit',
  );

  // Positive Delegated Keeper Action 1: Phoenix Deposit 15 fakeUsdc (nonce 1 -> 2)
  await transport.sendAndConfirm(payer, [
    attachSigners(
      buildExecutePhoenixDepositIx({
        programId,
        actor: keeper.address,
        accountConfigPda: pdasA.accountConfigPda,
        custodyPda: pdasA.custodyPda,
        custodyFakeUsdcAta: custFakeAta,
        custodyCanonicalAta: custCanonAta,
        traderAccount: pdasA.traderPda,
        phoenixEnv,
        amount: 15_000_000n,
        authNonce: 1n,
        policyVersion: 1,
        accountRevision: 1,
      }),
      signerMap,
    ),
  ]);
  assert.equal(decodeTrader((await transport.getAccountBytes(pdasA.traderPda))!).state.quoteLotCollateral, 15_000_000n);

  // ADVERSE A15: Cumulative keeper collateral cap (>1 tx sum = 15 + 10 = 25 > 20 cap) -> 6010 AmountLimitExceeded
  await assertCustomProgramError(
    () =>
      transport.sendAndConfirm(payer, [
        attachSigners(
          buildExecutePhoenixDepositIx({
            programId,
            actor: keeper.address,
            accountConfigPda: pdasA.accountConfigPda,
            custodyPda: pdasA.custodyPda,
            custodyFakeUsdcAta: custFakeAta,
            custodyCanonicalAta: custCanonAta,
            traderAccount: pdasA.traderPda,
            phoenixEnv,
            amount: 10_000_000n,
            authNonce: 2n,
            policyVersion: 1,
            accountRevision: 1,
          }),
          signerMap,
        ),
      ]),
    6010,
    'A15 cumulative keeper perp collateral cap',
  );

  // ADVERSE A7: Replayed authorization (re-use nonce 1) -> 6009 ReplayedAuthorization
  await assertCustomProgramError(
    () =>
      transport.sendAndConfirm(payer, [
        attachSigners(
          buildExecutePhoenixDepositIx({
            programId,
            actor: keeper.address,
            accountConfigPda: pdasA.accountConfigPda,
            custodyPda: pdasA.custodyPda,
            custodyFakeUsdcAta: custFakeAta,
            custodyCanonicalAta: custCanonAta,
            traderAccount: pdasA.traderPda,
            phoenixEnv,
            amount: 1_000_000n,
            authNonce: 1n,
            policyVersion: 1,
            accountRevision: 1,
          }),
          signerMap,
        ),
      ]),
    6009,
    'A7 replayed authorization nonce',
  );

  // Fetch Jupiter V2 swap instruction (wrapAndUnwrapSol=false) for Custody PDA
  const jupUrl = `https://api.jup.ag/swap/v2/build?inputMint=${MAINNET_USDC_MINT}&outputMint=${WSOL_MINT}&amount=5000000&taker=${pdasA.custodyPda}&dexes=Raydium&onlyDirectRoutes=true&slippageBps=1000&wrapAndUnwrapSol=false`;
  const jupJson = (await (await fetch(jupUrl)).json()) as {
    outAmount: string;
    swapInstruction: {
      programId: string;
      accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
      data: string;
    };
    addressLookupTableAddresses?: string[];
  };
  const jupAlts = (jupJson.addressLookupTableAddresses ?? []).map((a) => address(a));
  const jupSwapData = new Uint8Array(Buffer.from(jupJson.swapInstruction.data, 'base64'));
  const expectedOut = BigInt(jupJson.outAmount);

  // ADVERSE A9 (Jupiter target): Unauthorized CPI target -> 6014 UnauthorizedCpiTarget
  await assertCustomProgramError(
    () =>
      transport.sendAndConfirm(
        payer,
        [
          attachSigners(
            buildExecuteJupiterSwapIx({
              programId,
              actor: keeper.address,
              accountConfigPda: pdasA.accountConfigPda,
              custodyPda: pdasA.custodyPda,
              custodySourceAta: custUsdcAta,
              custodyDestAta: custWsolAta,
              perpAssetMap: phoenixEnv.perpAssetMap,
              inputAmount: 5_000_000n,
              minOutAmount: 1n,
              expectedInputMint: address(MAINNET_USDC_MINT),
              expectedOutputMint: address(WSOL_MINT),
              authNonce: 2n,
              policyVersion: 1,
              accountRevision: 1,
              swapIxData: jupSwapData,
              swapAccounts: jupJson.swapInstruction.accounts,
              targetProgramOverride: address(SYSTEM_PROGRAM_ID),
            }),
            signerMap,
          ),
        ],
        jupAlts,
      ),
    6014,
    'A9 unauthorized CPI target on JupiterSwap',
  );

  // ADVERSE A10 (Jupiter min_out): Unreachable min_out_amount -> 6013 MinOutputViolation
  await assertCustomProgramError(
    () =>
      transport.sendAndConfirm(
        payer,
        [
          attachSigners(
            buildExecuteJupiterSwapIx({
              programId,
              actor: keeper.address,
              accountConfigPda: pdasA.accountConfigPda,
              custodyPda: pdasA.custodyPda,
              custodySourceAta: custUsdcAta,
              custodyDestAta: custWsolAta,
              perpAssetMap: phoenixEnv.perpAssetMap,
              inputAmount: 5_000_000n,
              minOutAmount: 999_000_000_000n,
              expectedInputMint: address(MAINNET_USDC_MINT),
              expectedOutputMint: address(WSOL_MINT),
              authNonce: 2n,
              policyVersion: 1,
              accountRevision: 1,
              swapIxData: jupSwapData,
              swapAccounts: jupJson.swapInstruction.accounts,
            }),
            signerMap,
          ),
        ],
        jupAlts,
      ),
    6013,
    'A10 min_out violation on JupiterSwap',
  );

  // ADVERSE A13 (Jupiter owner-policy floor): Rogue keeper passing minOutAmount=1n rejected via PerpAssetMap mark price -> 6013 MinOutputViolation
  await assertCustomProgramError(
    () =>
      transport.sendAndConfirm(
        payer,
        [
          attachSigners(
            buildExecuteJupiterSwapIx({
              programId,
              actor: keeper.address,
              accountConfigPda: pdasA.accountConfigPda,
              custodyPda: pdasA.custodyPda,
              custodySourceAta: custUsdcAta,
              custodyDestAta: custWsolAta,
              perpAssetMap: phoenixEnv.perpAssetMap,
              inputAmount: 5_000_000n,
              minOutAmount: 1n,
              expectedInputMint: address(MAINNET_USDC_MINT),
              expectedOutputMint: address(WSOL_MINT),
              authNonce: 2n,
              policyVersion: 1,
              accountRevision: 1,
              swapIxData: jupSwapData,
              swapAccounts: jupJson.swapInstruction.accounts,
            }),
            signerMap,
          ),
        ],
        jupAlts,
      ),
    6013,
    'A13 owner-policy min_out floor on JupiterSwap',
  );

  // Positive Delegated Keeper Action 2: ExecuteJupiterSwap (5 USDC -> WSOL, nonce 2 -> 3)
  const minOutSafe = (expectedOut * 9000n) / 10_000n;
  await transport.sendAndConfirm(
    payer,
    [
      attachSigners(
        buildExecuteJupiterSwapIx({
          programId,
          actor: keeper.address,
          accountConfigPda: pdasA.accountConfigPda,
          custodyPda: pdasA.custodyPda,
          custodySourceAta: custUsdcAta,
          custodyDestAta: custWsolAta,
          perpAssetMap: phoenixEnv.perpAssetMap,
          inputAmount: 5_000_000n,
          minOutAmount: minOutSafe,
          expectedInputMint: address(MAINNET_USDC_MINT),
          expectedOutputMint: address(WSOL_MINT),
          authNonce: 2n,
          policyVersion: 1,
          accountRevision: 1,
          swapIxData: jupSwapData,
          swapAccounts: jupJson.swapInstruction.accounts,
        }),
        signerMap,
      ),
    ],
    jupAlts,
  );
  const custWsolAfterSwap = await transport.getTokenBalance(pdasA.custodyPda, address(WSOL_MINT));
  assert.ok(custWsolAfterSwap >= minOutSafe, `Expected WSOL >= ${minOutSafe}, got ${custWsolAfterSwap}`);

  // Refresh Phoenix oracle/spline before perp order checks
  await phoenix.refreshLocalOracleAndSpline();

  // ADVERSE A10 (Phoenix price): Price limit ticks 100_000 below 150 bps bound vs 149_500 ref -> 6012 PriceBoundViolation
  await assertCustomProgramError(
    () =>
      transport.sendAndConfirm(payer, [
        attachSigners(
          buildExecutePhoenixOrderIx({
            programId,
            actor: keeper.address,
            accountConfigPda: pdasA.accountConfigPda,
            custodyPda: pdasA.custodyPda,
            traderAccount: pdasA.traderPda,
            phoenixEnv,
            side: 'SHORT',
            numBaseLots: 3n,
            priceInTicks: 100_000n,
            reduceOnly: false,
            expectedRefTicks: 149_500n,
            requestedSlippageBps: 150,
            authNonce: 3n,
            policyVersion: 1,
            accountRevision: 1,
          }),
          signerMap,
        ),
      ]),
    6012,
    'A10 price bound violation on PhoenixOrder',
  );

  // ADVERSE A8 (Perp notional limit): 20 lots * 149_500 * 10 = 29.9M > 20M limit -> 6010 AmountLimitExceeded
  await assertCustomProgramError(
    () =>
      transport.sendAndConfirm(payer, [
        attachSigners(
          buildExecutePhoenixOrderIx({
            programId,
            actor: keeper.address,
            accountConfigPda: pdasA.accountConfigPda,
            custodyPda: pdasA.custodyPda,
            traderAccount: pdasA.traderPda,
            phoenixEnv,
            side: 'SHORT',
            numBaseLots: 20n,
            priceInTicks: 148_005n,
            reduceOnly: false,
            expectedRefTicks: 149_500n,
            requestedSlippageBps: 150,
            authNonce: 3n,
            policyVersion: 1,
            accountRevision: 1,
          }),
          signerMap,
        ),
      ]),
    6010,
    'A8 amount-limit exceeded on PhoenixOrder',
  );

  // ADVERSE A12 (spoofed reference price): Rogue keeper passes expectedRefTicks=100_000 with priceInTicks=100_000 -> rejected against on-chain PerpAssetMap -> 6012
  await assertCustomProgramError(
    () =>
      transport.sendAndConfirm(payer, [
        attachSigners(
          buildExecutePhoenixOrderIx({
            programId,
            actor: keeper.address,
            accountConfigPda: pdasA.accountConfigPda,
            custodyPda: pdasA.custodyPda,
            traderAccount: pdasA.traderPda,
            phoenixEnv,
            side: 'SHORT',
            numBaseLots: 3n,
            priceInTicks: 100_000n,
            reduceOnly: false,
            expectedRefTicks: 100_000n,
            requestedSlippageBps: 150,
            authNonce: 3n,
            policyVersion: 1,
            accountRevision: 1,
          }),
          signerMap,
        ),
      ]),
    6012,
    'A12 spoofed expected_ref_ticks rejected by on-chain PerpAssetMap mark',
  );

  // ADVERSE A14 (restricted keeper action): Keeper attempting non-reduceOnly LONG perp rejected -> 6004 UnauthorizedActor
  await assertCustomProgramError(
    () =>
      transport.sendAndConfirm(payer, [
        attachSigners(
          buildExecutePhoenixOrderIx({
            programId,
            actor: keeper.address,
            accountConfigPda: pdasA.accountConfigPda,
            custodyPda: pdasA.custodyPda,
            traderAccount: pdasA.traderPda,
            phoenixEnv,
            side: 'LONG',
            numBaseLots: 3n,
            priceInTicks: 151_000n,
            reduceOnly: false,
            expectedRefTicks: 150_000n,
            requestedSlippageBps: 150,
            authNonce: 3n,
            policyVersion: 1,
            accountRevision: 1,
          }),
          signerMap,
        ),
      ]),
    6004,
    'A14 unhedged keeper LONG perp rejected',
  );

  // Positive Delegated Keeper Action 3: Phoenix SHORT 3 lots (nonce 3 -> 4)
  await transport.sendAndConfirm(payer, [
    attachSigners(
      buildExecutePhoenixOrderIx({
        programId,
        actor: keeper.address,
        accountConfigPda: pdasA.accountConfigPda,
        custodyPda: pdasA.custodyPda,
        traderAccount: pdasA.traderPda,
        phoenixEnv,
        side: 'SHORT',
        numBaseLots: 3n,
        priceInTicks: 148_005n,
        reduceOnly: false,
        expectedRefTicks: 149_500n,
        requestedSlippageBps: 150,
        authNonce: 3n,
        policyVersion: 1,
        accountRevision: 1,
      }),
      signerMap,
    ),
  ]);
  const traderAfterShort = decodeTrader((await transport.getAccountBytes(pdasA.traderPda))!);
  assert.equal(traderAfterShort.positions.entries[0]?.value.baseLotPosition, -3n);

  // ADVERSE A11: Keeper actions rejected after Owner SetPaused(true) -> 6005 AccountPaused
  await transport.sendAndConfirm(payer, [
    attachSigners(
      buildSetPausedIx({
        programId,
        owner: ownerA.address,
        accountConfigPda: pdasA.accountConfigPda,
        paused: true,
      }),
      signerMap,
    ),
  ]);
  const cfgPaused = decodeVidaAccountConfig((await transport.getAccountBytes(pdasA.accountConfigPda))!);
  assert.equal(cfgPaused.paused, true);
  assert.equal(cfgPaused.accountRevision, 2);

  await assertCustomProgramError(
    () =>
      transport.sendAndConfirm(payer, [
        attachSigners(
          buildExecutePhoenixOrderIx({
            programId,
            actor: keeper.address,
            accountConfigPda: pdasA.accountConfigPda,
            custodyPda: pdasA.custodyPda,
            traderAccount: pdasA.traderPda,
            phoenixEnv,
            side: 'LONG',
            numBaseLots: 3n,
            priceInTicks: 152_005n,
            reduceOnly: true,
            expectedRefTicks: 150_500n,
            requestedSlippageBps: 150,
            authNonce: 4n,
            policyVersion: 1,
            accountRevision: 2,
          }),
          signerMap,
        ),
      ]),
    6005,
    'A11 keeper action blocked after owner pause',
  );

  // Positive Owner Unilateral Recovery WITHOUT keeper cooperation WHILE paused === true:
  // 1) Owner reduces Phoenix short position -> 0 lots (nonce 4 -> 5)
  await transport.sendAndConfirm(payer, [
    attachSigners(
      buildExecutePhoenixOrderIx({
        programId,
        actor: ownerA.address,
        accountConfigPda: pdasA.accountConfigPda,
        custodyPda: pdasA.custodyPda,
        traderAccount: pdasA.traderPda,
        phoenixEnv,
        side: 'LONG',
        numBaseLots: 3n,
        priceInTicks: 152_005n,
        reduceOnly: true,
        expectedRefTicks: 150_500n,
        requestedSlippageBps: 150,
        authNonce: 4n,
        policyVersion: 1,
        accountRevision: 2,
      }),
      signerMap,
    ),
  ]);
  const traderAfterClose = decodeTrader((await transport.getAccountBytes(pdasA.traderPda))!);
  assert.equal(traderAfterClose.positions.entries[0]?.value.baseLotPosition ?? 0n, 0n);

  // 2) Owner sells Custody WSOL -> USDC via Jupiter CPI (nonce 5 -> 6)
  const exitJupUrl = `https://api.jup.ag/swap/v2/build?inputMint=${WSOL_MINT}&outputMint=${MAINNET_USDC_MINT}&amount=${custWsolAfterSwap.toString()}&taker=${pdasA.custodyPda}&dexes=Raydium&onlyDirectRoutes=true&slippageBps=1000&wrapAndUnwrapSol=false`;
  const exitJup = (await (await fetch(exitJupUrl)).json()) as {
    outAmount: string;
    swapInstruction: {
      programId: string;
      accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
      data: string;
    };
    addressLookupTableAddresses?: string[];
  };
  await transport.sendAndConfirm(
    payer,
    [
      attachSigners(
        buildExecuteJupiterSwapIx({
          programId,
          actor: ownerA.address,
          accountConfigPda: pdasA.accountConfigPda,
          custodyPda: pdasA.custodyPda,
          custodySourceAta: custWsolAta,
          custodyDestAta: custUsdcAta,
          perpAssetMap: phoenixEnv.perpAssetMap,
          inputAmount: custWsolAfterSwap,
          minOutAmount: (BigInt(exitJup.outAmount) * 9000n) / 10_000n,
          expectedInputMint: address(WSOL_MINT),
          expectedOutputMint: address(MAINNET_USDC_MINT),
          authNonce: 5n,
          policyVersion: 1,
          accountRevision: 2,
          swapIxData: new Uint8Array(Buffer.from(exitJup.swapInstruction.data, 'base64')),
          swapAccounts: exitJup.swapInstruction.accounts,
        }),
        signerMap,
      ),
    ],
    (exitJup.addressLookupTableAddresses ?? []).map((a) => address(a)),
  );

  // 3) Advance Surfpool 160 slots, Owner withdraws Phoenix collateral -> Custody ATA (nonce 6 -> 7), then OwnerWithdrawSpl -> Owner Wallet!
  await transport.timeTravelSlots(160n);
  await phoenix.refreshLocalOracleAndSpline();
  const availCollat = decodeTrader((await transport.getAccountBytes(pdasA.traderPda))!).state.quoteLotCollateral;
  await transport.sendAndConfirm(payer, [
    attachSigners(
      buildExecutePhoenixWithdrawToCustodyIx({
        programId,
        actor: ownerA.address,
        accountConfigPda: pdasA.accountConfigPda,
        custodyPda: pdasA.custodyPda,
        custodyFakeUsdcAta: custFakeAta,
        custodyCanonicalAta: custCanonAta,
        traderAccount: pdasA.traderPda,
        phoenixEnv,
        amount: availCollat,
        authNonce: 6n,
        policyVersion: 1,
        accountRevision: 2,
      }),
      signerMap,
    ),
  ]);
  const ownerUsdcBeforeWd = await transport.getTokenBalance(ownerA.address, address(MAINNET_USDC_MINT));
  const custUsdcRem = await transport.getTokenBalance(pdasA.custodyPda, address(MAINNET_USDC_MINT));
  await transport.sendAndConfirm(payer, [
    attachSigners(
      buildOwnerWithdrawSplIx({
        programId,
        owner: ownerA.address,
        accountConfigPda: pdasA.accountConfigPda,
        custodyPda: pdasA.custodyPda,
        custodySourceAta: custUsdcAta,
        ownerDestAta: ownerAUsdcAta,
        amount: custUsdcRem,
      }),
      signerMap,
    ),
    attachSigners(
      buildOwnerWithdrawSplIx({
        programId,
        owner: ownerA.address,
        accountConfigPda: pdasA.accountConfigPda,
        custodyPda: pdasA.custodyPda,
        custodySourceAta: custFakeAta,
        ownerDestAta: ownerAFakeAta,
        amount: availCollat,
      }),
      signerMap,
    ),
  ]);
  assert.equal(
    await transport.getTokenBalance(ownerA.address, address(MAINNET_USDC_MINT)),
    ownerUsdcBeforeWd + custUsdcRem,
  );
  assert.equal(
    await transport.getTokenBalance(ownerA.address, address(PHOENIX_FAKE_USDC_MINT)),
    25_000_000n + availCollat,
  );

  // Unpause & test Stale Revision (A6), Stale PolicyVersion (A6), Expired Keeper (A5), and Revoked Keeper (A5)
  await transport.sendAndConfirm(payer, [
    attachSigners(
      buildSetPausedIx({
        programId,
        owner: ownerA.address,
        accountConfigPda: pdasA.accountConfigPda,
        paused: false,
      }),
      signerMap,
    ),
    attachSigners(
      buildUpdatePolicyIx({
        programId,
        owner: ownerA.address,
        accountConfigPda: pdasA.accountConfigPda,
        newMaxNotionalQuoteAtomic: 25_000_000n,
        newMaxSlippageBps: 150,
      }),
      signerMap,
    ),
  ]);
  const cfgPolicy2 = decodeVidaAccountConfig((await transport.getAccountBytes(pdasA.accountConfigPda))!);
  assert.equal(cfgPolicy2.policyVersion, 2);
  assert.equal(cfgPolicy2.accountRevision, 4);

  // ADVERSE A6 (stale policy version): Keeper passes policyVersion=1 -> 6007 StalePolicyVersion
  await assertCustomProgramError(
    () =>
      transport.sendAndConfirm(payer, [
        attachSigners(
          buildExecutePhoenixDepositIx({
            programId,
            actor: keeper.address,
            accountConfigPda: pdasA.accountConfigPda,
            custodyPda: pdasA.custodyPda,
            custodyFakeUsdcAta: custFakeAta,
            custodyCanonicalAta: custCanonAta,
            traderAccount: pdasA.traderPda,
            phoenixEnv,
            amount: 1_000_000n,
            authNonce: cfgPolicy2.nextAuthNonce,
            policyVersion: 1,
            accountRevision: 4,
          }),
          signerMap,
        ),
      ]),
    6007,
    'A6 stale policy version',
  );

  // ADVERSE A6 (stale account revision): Keeper passes accountRevision=2 -> 6008 StaleAccountRevision
  await assertCustomProgramError(
    () =>
      transport.sendAndConfirm(payer, [
        attachSigners(
          buildExecutePhoenixDepositIx({
            programId,
            actor: keeper.address,
            accountConfigPda: pdasA.accountConfigPda,
            custodyPda: pdasA.custodyPda,
            custodyFakeUsdcAta: custFakeAta,
            custodyCanonicalAta: custCanonAta,
            traderAccount: pdasA.traderPda,
            phoenixEnv,
            amount: 1_000_000n,
            authNonce: cfgPolicy2.nextAuthNonce,
            policyVersion: 2,
            accountRevision: 2,
          }),
          signerMap,
        ),
      ]),
    6008,
    'A6 stale account revision',
  );

  // ADVERSE A5a (expired keeper): Set delegation_expires_at in the past -> 6006 DelegationExpired
  await transport.sendAndConfirm(payer, [
    attachSigners(
      buildSetKeeperIx({
        programId,
        owner: ownerA.address,
        accountConfigPda: pdasA.accountConfigPda,
        newKeeper: keeper.address,
        newExpiresAt: 100n, // Unix timestamp 100 (expired)
      }),
      signerMap,
    ),
  ]);
  await assertCustomProgramError(
    () =>
      transport.sendAndConfirm(payer, [
        attachSigners(
          buildExecutePhoenixDepositIx({
            programId,
            actor: keeper.address,
            accountConfigPda: pdasA.accountConfigPda,
            custodyPda: pdasA.custodyPda,
            custodyFakeUsdcAta: custFakeAta,
            custodyCanonicalAta: custCanonAta,
            traderAccount: pdasA.traderPda,
            phoenixEnv,
            amount: 1_000_000n,
            authNonce: cfgPolicy2.nextAuthNonce,
            policyVersion: 2,
            accountRevision: 5,
          }),
          signerMap,
        ),
      ]),
    6006,
    'A5a expired keeper delegation',
  );

  // ADVERSE A5b (revoked keeper): Owner sets keeper to SystemProgram default -> 6004 UnauthorizedActor
  await transport.sendAndConfirm(payer, [
    attachSigners(
      buildSetKeeperIx({
        programId,
        owner: ownerA.address,
        accountConfigPda: pdasA.accountConfigPda,
        newKeeper: address(SYSTEM_PROGRAM_ID),
        newExpiresAt: 0n,
      }),
      signerMap,
    ),
  ]);
  await assertCustomProgramError(
    () =>
      transport.sendAndConfirm(payer, [
        attachSigners(
          buildExecutePhoenixDepositIx({
            programId,
            actor: keeper.address,
            accountConfigPda: pdasA.accountConfigPda,
            custodyPda: pdasA.custodyPda,
            custodyFakeUsdcAta: custFakeAta,
            custodyCanonicalAta: custCanonAta,
            traderAccount: pdasA.traderPda,
            phoenixEnv,
            amount: 1_000_000n,
            authNonce: cfgPolicy2.nextAuthNonce,
            policyVersion: 2,
            accountRevision: 6,
          }),
          signerMap,
        ),
      ]),
    6004,
    'A5b revoked keeper rejected',
  );
});
