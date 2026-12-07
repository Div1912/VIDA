import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  fetchAddressesForLookupTables,
  getBase64EncodedWireTransaction,
  getPublicKeyFromAddress,
  getSignatureFromTransaction,
  getTransactionDecoder,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  verifySignature,
  type Address,
  type Instruction,
  type Transaction,
} from '@solana/kit';
import type { LocalSolanaTransport } from './rpc.js';

export interface PreparedUnsignedTransaction {
  readonly tx: Transaction;
  readonly wireBytes: Uint8Array;
  readonly wireBase64: string;
  readonly messageBytesB64: string;
  readonly feePayer: string;
  readonly requiredSigners: readonly string[];
  readonly blockhash: string;
  readonly lastValidBlockHeight: bigint;
}

/**
 * Compile an unsigned Solana transaction where the user wallet is both fee payer
 * and owner authority, with ZERO pre-populated fixture signatures.
 */
export async function prepareUnsignedTransaction(params: {
  transport: LocalSolanaTransport;
  feePayer: string;
  instructions: readonly Instruction[];
  altAddresses?: readonly Address[];
}): Promise<PreparedUnsignedTransaction> {
  const { value: latestBlockhash } = await params.transport.readWithRetry(() =>
    params.transport.rpc.getLatestBlockhash({ commitment: 'confirmed' }).send(),
  );

  const altAddresses = params.altAddresses ?? [];
  const altByTable =
    altAddresses.length > 0
      ? await params.transport.readWithRetry(() =>
          fetchAddressesForLookupTables([...altAddresses], params.transport.rpc),
        )
      : {};

  const txMsg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(params.feePayer), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
    (m) => appendTransactionMessageInstructions([...params.instructions], m),
    (m) =>
      altAddresses.length > 0
        ? compressTransactionMessageUsingAddressLookupTables(m, altByTable)
        : m,
  );

  const unsignedTx = compileTransaction(txMsg);
  const requiredSigners = Object.keys(unsignedTx.signatures);
  const wireBytes = new Uint8Array(getTransactionEncoder().encode(unsignedTx));
  const wireBase64 = getBase64EncodedWireTransaction(unsignedTx);
  const messageBytesB64 = Buffer.from(unsignedTx.messageBytes).toString('base64');

  return {
    tx: unsignedTx,
    wireBytes,
    wireBase64,
    messageBytesB64,
    feePayer: params.feePayer,
    requiredSigners,
    blockhash: latestBlockhash.blockhash,
    lastValidBlockHeight: latestBlockhash.lastValidBlockHeight,
  };
}

/**
 * Verify a browser-wallet signed wire transaction before persistence/broadcast:
 * 1. Decodes wire bytes via @solana/kit codec.
 * 2. Requires messageBytes to match the server-prepared unsigned message bytes identically.
 * 3. Verifies every required signer present and non-null.
 * 4. Cryptographically verifies the Ed25519 signature of `expectedOwner`.
 * 5. Confirms any claimed `expectedSubmittedSignature` equals `getSignatureFromTransaction(decoded)`.
 */
export async function verifySignedTransactionAgainstPrepared(params: {
  signedWireBytes: Uint8Array;
  expectedUnsignedMessageB64: string;
  expectedOwner: string;
  expectedSubmittedSignature?: string;
}): Promise<{
  readonly signature: string;
  readonly signedTx: Transaction;
  readonly wireBase64: string;
}> {
  if (!params.signedWireBytes || params.signedWireBytes.length === 0) {
    throw new Error('EMPTY_SIGNED_TRANSACTION: Wallet returned empty transaction bytes');
  }

  const decoded = getTransactionDecoder().decode(params.signedWireBytes);
  const actualMsgBuf = Buffer.from(decoded.messageBytes);
  const expectedMsgBuf = Buffer.from(params.expectedUnsignedMessageB64, 'base64');

  if (Buffer.compare(actualMsgBuf, expectedMsgBuf) !== 0) {
    throw new Error(
      'SIGNED_MESSAGE_MISMATCH: Signed transaction message bytes do not match prepared operation intent',
    );
  }

  const ownerAddr = address(params.expectedOwner);
  const ownerSigBytes = decoded.signatures[ownerAddr];
  if (!ownerSigBytes) {
    throw new Error(
      `MISSING_OWNER_SIGNATURE: Expected signature from ${params.expectedOwner} is missing`,
    );
  }

  for (const [signerAddr, sig] of Object.entries(decoded.signatures)) {
    if (!sig) {
      throw new Error(`INCOMPLETE_SIGNATURES: Missing signature for required signer ${signerAddr}`);
    }
  }

  const ownerPubKey = await getPublicKeyFromAddress(ownerAddr);
  const sigValid = await verifySignature(ownerPubKey, ownerSigBytes, decoded.messageBytes);
  if (!sigValid) {
    throw new Error(
      `INVALID_OWNER_SIGNATURE: Ed25519 signature failed verification for ${params.expectedOwner}`,
    );
  }

  const canonicalSig = getSignatureFromTransaction(decoded);
  if (
    params.expectedSubmittedSignature !== undefined &&
    params.expectedSubmittedSignature !== canonicalSig
  ) {
    throw new Error(
      `SIGNATURE_MISMATCH: Submitted signature ${params.expectedSubmittedSignature} does not match signed transaction signature ${canonicalSig}`,
    );
  }

  return {
    signature: canonicalSig,
    signedTx: decoded,
    wireBase64: getBase64EncodedWireTransaction(decoded),
  };
}
