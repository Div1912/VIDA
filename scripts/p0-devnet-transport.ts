import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  address,
  AccountRole,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromPrivateKeyBytes,
  createSolanaRpc,
  createTransactionMessage,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Instruction,
} from '@solana/kit';

const SYSTEM_PROGRAM_ADDRESS = address('11111111111111111111111111111111');
const DEVNET_GENESIS_HASH = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const KEYPAIR_PATH = resolve(process.cwd(), '.local', 'devnet-test-signer.json');
const MIN_REQUIRED_LAMPORTS = 5_000_000n; // 0.005 SOL
const TRANSFER_LAMPORTS = 1_000_000n; // 0.001 SOL

function createSystemTransferInstruction(
  fromAddress: ReturnType<typeof address>,
  toAddress: ReturnType<typeof address>,
  amountLamports: bigint,
): Instruction {
  const data = new Uint8Array(12);
  const view = new DataView(data.buffer);
  view.setUint32(0, 2, true); // SystemInstruction::Transfer = 2
  view.setBigUint64(4, amountLamports, true);
  return {
    programAddress: SYSTEM_PROGRAM_ADDRESS,
    accounts: [
      { address: fromAddress, role: AccountRole.WRITABLE_SIGNER },
      { address: toAddress, role: AccountRole.WRITABLE },
    ],
    data,
  };
}

async function loadOrCreateTestSigner() {
  if (existsSync(KEYPAIR_PATH)) {
    const raw = JSON.parse(readFileSync(KEYPAIR_PATH, 'utf8')) as { seedHex: string };
    const seed = new Uint8Array(Buffer.from(raw.seedHex, 'hex'));
    if (seed.length !== 32) {
      throw new Error(`Invalid seed length in ${KEYPAIR_PATH}`);
    }
    return { signer: await createKeyPairSignerFromPrivateKeyBytes(seed), created: false };
  }

  mkdirSync(dirname(KEYPAIR_PATH), { recursive: true });
  const seed = new Uint8Array(randomBytes(32));
  const signer = await createKeyPairSignerFromPrivateKeyBytes(seed);
  writeFileSync(
    KEYPAIR_PATH,
    JSON.stringify({ address: signer.address, seedHex: Buffer.from(seed).toString('hex') }, null, 2),
    { encoding: 'utf8', mode: 0o600 },
  );
  return { signer, created: true };
}

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const rpcUrl = 'https://api.devnet.solana.com';
  const rpc = createSolanaRpc(rpcUrl);

  const genesisHash = await rpc.getGenesisHash().send();
  if (genesisHash !== DEVNET_GENESIS_HASH) {
    throw new Error(`Unexpected genesis hash: ${genesisHash}`);
  }

  const { signer: sender, created } = await loadOrCreateTestSigner();
  const senderBefore = (await rpc.getBalance(sender.address, { commitment: 'confirmed' }).send()).value;

  console.log('Devnet RPC:', rpcUrl);
  console.log('Cluster genesis hash:', genesisHash, '(verified devnet)');
  console.log('Test fee-payer public address:', sender.address, created ? '(newly created)' : '(reloaded)');
  console.log('Current balance (lamports):', senderBefore.toString());

  if (senderBefore < MIN_REQUIRED_LAMPORTS) {
    console.log('STATUS: AWAITING_DEVNET_FUNDING');
    console.log(
      `Funding required: send at least ${MIN_REQUIRED_LAMPORTS.toString()} lamports (0.005 devnet SOL) to ${sender.address} via https://faucet.solana.com/`,
    );
    return;
  }

  const recipient = await generateKeyPairSigner();
  const recipientBefore = (await rpc.getBalance(recipient.address, { commitment: 'confirmed' }).send()).value;
  console.log('Test recipient public address:', recipient.address);

  const { value: latestBlockhash } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
  const transferIx = createSystemTransferInstruction(sender.address, recipient.address, TRANSFER_LAMPORTS);

  const txMessage = pipe(
    createTransactionMessage({ version: 0 }),
    (tx) => setTransactionMessageFeePayerSigner(sender, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
    (tx) => appendTransactionMessageInstructions([transferIx], tx),
  );

  const signedTx = await signTransactionMessageWithSigners(txMessage);
  const txSig = getSignatureFromTransaction(signedTx);
  const wireTx = getBase64EncodedWireTransaction(signedTx);

  const submittedSig = await rpc
    .sendTransaction(wireTx, { encoding: 'base64', preflightCommitment: 'confirmed' })
    .send();
  console.log('Submitted transfer signature:', submittedSig, 'matches local:', submittedSig === txSig);

  let confirmed = false;
  for (let i = 0; i < 20; i++) {
    const statuses = await rpc.getSignatureStatuses([submittedSig]).send();
    const status = statuses.value[0];
    if (status && (status.confirmationStatus === 'confirmed' || status.confirmationStatus === 'finalized')) {
      if (status.err) {
        throw new Error(`Transaction failed on-chain: ${JSON.stringify(status.err)}`);
      }
      confirmed = true;
      console.log('Confirmation status:', status.confirmationStatus, 'slot:', status.slot.toString());
      break;
    }
    await sleep(1500);
  }
  if (!confirmed) {
    throw new Error('Transfer did not confirm within timeout');
  }

  const txDetails = await rpc
    .getTransaction(submittedSig, {
      commitment: 'confirmed',
      encoding: 'json',
      maxSupportedTransactionVersion: 0,
    })
    .send();
  const fee = txDetails?.meta?.fee ?? 0n;
  console.log('Transaction meta fee (lamports):', fee.toString(), 'err:', txDetails?.meta?.err ?? null);

  const senderAfter = (await rpc.getBalance(sender.address, { commitment: 'confirmed' }).send()).value;
  const recipientAfter = (await rpc.getBalance(recipient.address, { commitment: 'confirmed' }).send()).value;
  console.log('Balance after transfer -> sender:', senderAfter.toString(), 'recipient:', recipientAfter.toString());
  console.log(
    'Reconciliation -> senderDelta:',
    (senderAfter - senderBefore).toString(),
    'expected:',
    (-(TRANSFER_LAMPORTS + fee)).toString(),
    'recipientDelta:',
    (recipientAfter - recipientBefore).toString(),
    'expected:',
    TRANSFER_LAMPORTS.toString(),
  );
}

main().catch((err) => {
  console.error('DEVNET_TRANSPORT_ERROR:', err);
  process.exit(1);
});
