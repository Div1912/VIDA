import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import {
  address,
  AccountRole,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromPrivateKeyBytes,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  lamports,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type TransactionSigner,
} from '@solana/kit';

const require = createRequire(import.meta.url);
const fixture = require('@ellipsis-labs/rise/test-fixtures/default-localnet.json') as {
  keypairBaseSeed: string;
  addresses: {
    globalConfig: string;
    perpAssetMap: string;
    withdrawQueue: string;
    globalVault: string;
    globalTraderIndex: string[];
    activeTraderBuffer: string[];
    emberState: string;
    emberVault: string;
  };
  signers: { name: string; seed: string; pubkey: string; initialLamports: number }[];
  setupTransactions: {
    name: string;
    signerSeeds: string[];
    instructions: {
      name: string;
      programId: string;
      accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
      dataBase64: string;
    }[];
  }[];
};

export function assertLocalRpcUrl(rpcUrl: string): void {
  const parsed = new URL(rpcUrl);
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    throw new Error(
      `SAFETY_BLOCK: Refusing non-local RPC URL "${rpcUrl}". Local Surfpool tests require 127.0.0.1 or localhost.`,
    );
  }
}

function seedBytes(seed: string): Uint8Array {
  return new Uint8Array(
    createHash('sha256').update(`${fixture.keypairBaseSeed}-${seed}`).digest(),
  );
}

async function rpcCall(rpcUrl: string, method: string, params: unknown[]) {
  const res = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const json = (await res.json()) as { result?: unknown; error?: unknown };
  if (json.error) {
    throw new Error(`RPC ${method} error: ${JSON.stringify(json.error)}`);
  }
  return json.result;
}

async function confirmTx(
  rpc: ReturnType<typeof createSolanaRpc>,
  sig: ReturnType<typeof getSignatureFromTransaction>,
) {
  for (let i = 0; i < 40; i++) {
    const res = await rpc.getSignatureStatuses([sig]).send();
    const st = res.value[0];
    if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) {
      if (st.err) throw new Error(`Tx ${sig} failed: ${JSON.stringify(st.err)}`);
      return st;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Tx ${sig} confirm timeout`);
}

async function main() {
  const rpcUrl = process.env.VIDA_LOCAL_RPC_URL ?? 'http://127.0.0.1:8899';
  assertLocalRpcUrl(rpcUrl);

  const rpc = createSolanaRpc(rpcUrl);
  const health = await rpc.getHealth().send();
  console.log('Local Surfpool health:', health, 'url:', rpcUrl);

  const solOrderbook = address('CByKdU5zCv8Z6Wf99nv7AbfXiLk1fCptyhAkq7cTJgAD');
  const existingOb = await rpc.getAccountInfo(solOrderbook, { encoding: 'base64' }).send();
  if (existingOb.value) {
    console.log('Phoenix localnet fixture already initialized on Surfpool (SOL orderbook exists).');
    return;
  }

  const existingPerpMap = await rpc
    .getAccountInfo(address(fixture.addresses.perpAssetMap), { encoding: 'base64' })
    .send();

  if (!existingPerpMap.value) {
    const mainnetColliding = [
      fixture.addresses.globalConfig,
      ...fixture.addresses.globalTraderIndex,
      ...fixture.addresses.activeTraderBuffer,
      fixture.addresses.emberState,
      fixture.addresses.emberVault,
    ];
    for (const addr of mainnetColliding) {
      await rpcCall(rpcUrl, 'surfnet_setAccount', [
        addr,
        {
          lamports: 1,
          data: '',
          owner: '11111111111111111111111111111111',
          executable: false,
        },
      ]);
    }
    const nonMainnet = [
      fixture.addresses.perpAssetMap,
      fixture.addresses.withdrawQueue,
      fixture.addresses.globalVault,
    ];
    for (const addr of nonMainnet) {
      await rpcCall(rpcUrl, 'surfnet_setAccount', [
        addr,
        {
          lamports: 0,
          data: '',
          owner: '11111111111111111111111111111111',
          executable: false,
        },
      ]);
    }
    console.log(`Reset ${mainnetColliding.length} colliding mainnet accounts locally via surfnet_setAccount.`);
  }

  const signerByAddress = new Map<string, TransactionSigner>();
  const signerBySeed = new Map<string, TransactionSigner>();
  for (const s of fixture.signers) {
    const kp = await createKeyPairSignerFromPrivateKeyBytes(seedBytes(s.seed));
    if (kp.address !== s.pubkey) {
      throw new Error(`Derived signer mismatch for ${s.name}: ${kp.address} != ${s.pubkey}`);
    }
    signerByAddress.set(kp.address, kp);
    signerBySeed.set(s.seed, kp);
    if (s.initialLamports > 0) {
      const bal = (await rpc.getBalance(kp.address, { commitment: 'confirmed' }).send()).value;
      if (bal < BigInt(s.initialLamports)) {
        const airdropSig = await rpc
          .requestAirdrop(kp.address, lamports(BigInt(s.initialLamports)))
          .send();
        await confirmTx(rpc, airdropSig);
      }
    }
  }
  const payer = signerBySeed.get('payer')!;
  console.log(`Derived and funded ${signerByAddress.size} fixture signers (payer=${payer.address}).`);

  const sendIxs = async (ixs: Instruction[], label: string): Promise<boolean> => {
    const { value: latestBlockhash } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
    const msg = pipe(
      createTransactionMessage({ version: 0 }),
      (tx) => setTransactionMessageFeePayerSigner(payer, tx),
      (tx) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
      (tx) => appendTransactionMessageInstructions(ixs, tx),
    );
    const signed = await signTransactionMessageWithSigners(msg);
    const wire = getBase64EncodedWireTransaction(signed);
    if (Buffer.from(wire, 'base64').length > 1232) {
      return false;
    }
    const sig = await rpc
      .sendTransaction(wire, { encoding: 'base64', preflightCommitment: 'confirmed' })
      .send();
    await confirmTx(rpc, sig);
    console.log(`Setup tx confirmed: ${label} (${sig})`);
    return true;
  };

  for (const txDef of fixture.setupTransactions) {
    if (txDef.name === 'createFakeUsdcMint') {
      const m = await rpc
        .getAccountInfo(address('CN3tY5cGA7CwgEZsgdTW7FaLXkK9NkdtDbb9ix6U11vT'), { encoding: 'base64' })
        .send();
      if (m.value) {
        console.log('Skipping createFakeUsdcMint (already exists).');
        continue;
      }
    }
    if (txDef.name === 'initializeExchange' && existingPerpMap.value) {
      console.log('Skipping initializeExchange (already exists).');
      continue;
    }

    const instructions: Instruction[] = txDef.instructions.map((ix) => ({
      programAddress: address(ix.programId),
      accounts: ix.accounts.map((a) => {
        const signer = a.isSigner ? signerByAddress.get(a.pubkey) : undefined;
        if (a.isSigner && !signer) {
          throw new Error(`Missing fixture signer for ${a.pubkey} in ${txDef.name}`);
        }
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

    const sentWhole = await sendIxs(instructions, txDef.name);
    if (!sentWhole) {
      for (let i = 0; i < instructions.length; i++) {
        const ok = await sendIxs([instructions[i]], `${txDef.name}#${i + 1}`);
        if (!ok) throw new Error(`Single instruction ${txDef.name}#${i + 1} > 1232 bytes`);
      }
    }
  }

  const verifiedOb = await rpc.getAccountInfo(solOrderbook, { encoding: 'base64' }).send();
  console.log('Phoenix localnet SOL orderbook initialized on Surfpool:', !!verifiedOb.value);
}

main().catch((err) => {
  console.error('LOCAL_SURFPOOL_INIT_ERROR:', err);
  process.exit(1);
});
