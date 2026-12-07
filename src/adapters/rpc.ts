import {
  address,
  appendTransactionMessageInstructions,
  compressTransactionMessageUsingAddressLookupTables,
  createSolanaRpc,
  createTransactionMessage,
  fetchAddressesForLookupTables,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type TransactionSigner,
} from '@solana/kit';

export function assertLocalRpcUrl(rpcUrl: string): void {
  const parsed = new URL(rpcUrl);
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    throw new Error(
      `SAFETY_BLOCK: Refusing non-local RPC URL "${rpcUrl}". Local execution requires 127.0.0.1 or localhost.`,
    );
  }
}

export interface SubmittedTxResult {
  readonly signature: string;
  readonly slot: bigint;
  readonly feeLamports: bigint;
}

export class LocalSolanaTransport {
  readonly rpc: ReturnType<typeof createSolanaRpc>;

  constructor(readonly rpcUrl: string) {
    assertLocalRpcUrl(rpcUrl);
    this.rpc = createSolanaRpc(rpcUrl);
  }

  async sendAndConfirm(
    feePayer: TransactionSigner,
    instructions: readonly Instruction[],
    altAddresses: readonly Address[] = [],
  ): Promise<SubmittedTxResult> {
    const alts =
      altAddresses.length > 0
        ? await fetchAddressesForLookupTables([...altAddresses], this.rpc)
        : {};
    const { value: latestBlockhash } = await this.rpc
      .getLatestBlockhash({ commitment: 'confirmed' })
      .send();

    const message = pipe(
      createTransactionMessage({ version: 0 }),
      (tx) => setTransactionMessageFeePayerSigner(feePayer, tx),
      (tx) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
      (tx) => appendTransactionMessageInstructions([...instructions], tx),
      (tx) =>
        altAddresses.length > 0
          ? compressTransactionMessageUsingAddressLookupTables(tx, alts)
          : tx,
    );

    const signed = await signTransactionMessageWithSigners(message);
    const localSig = getSignatureFromTransaction(signed);
    const wire = getBase64EncodedWireTransaction(signed);
    const submittedSig = await this.rpc
      .sendTransaction(wire, { encoding: 'base64', preflightCommitment: 'confirmed' })
      .send();

    let slot = 0n;
    for (let i = 0; i < 40; i++) {
      const res = await this.rpc.getSignatureStatuses([submittedSig]).send();
      const st = res.value[0];
      if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) {
        if (st.err) {
          throw new Error(`Transaction ${submittedSig} failed: ${JSON.stringify(st.err)}`);
        }
        slot = st.slot;
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    if (slot === 0n) {
      throw new Error(`Transaction ${submittedSig} confirm timeout`);
    }

    const details = await this.rpc
      .getTransaction(submittedSig, {
        commitment: 'confirmed',
        encoding: 'json',
        maxSupportedTransactionVersion: 0,
      })
      .send();

    return {
      signature: localSig,
      slot,
      feeLamports: details?.meta?.fee ?? 0n,
    };
  }

  async getSolBalance(owner: Address): Promise<bigint> {
    return (await this.rpc.getBalance(owner, { commitment: 'confirmed' }).send()).value;
  }

  async getTokenBalance(owner: Address, mint: Address): Promise<bigint> {
    const res = await this.rpc
      .getTokenAccountsByOwner(owner, { mint }, { encoding: 'jsonParsed', commitment: 'confirmed' })
      .send();
    if (res.value.length === 0) return 0n;
    const info = res.value[0].account.data.parsed.info as { tokenAmount: { amount: string } };
    return BigInt(info.tokenAmount.amount);
  }

  async getAccountBytes(pubkey: Address): Promise<Uint8Array | null> {
    const res = await this.rpc.getAccountInfo(pubkey, { encoding: 'base64', commitment: 'confirmed' }).send();
    if (!res.value) return null;
    return new Uint8Array(Buffer.from(res.value.data[0], 'base64'));
  }

  async rawRpcCall(method: string, params: unknown[]): Promise<unknown> {
    const res = await fetch(this.rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const json = (await res.json()) as { result?: unknown; error?: unknown };
    if (json.error) {
      throw new Error(`RPC ${method} failed: ${JSON.stringify(json.error)}`);
    }
    return json.result;
  }
}
