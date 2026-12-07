import {
  address,
  appendTransactionMessageInstructions,
  compressTransactionMessageUsingAddressLookupTables,
  createSolanaRpc,
  createTransactionMessage,
  fetchAddressesForLookupTables,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getProgramDerivedAddress,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type Signature,
  type Transaction,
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

export interface SignedTransactionEnvelope {
  readonly signature: string;
  readonly signedTx: Transaction;
  readonly wireBase64: string;
}

export interface SubmittedTxResult {
  readonly signature: string;
  readonly slot: bigint;
  readonly feeLamports: bigint;
}

export class ConfirmedTransactionFailureError extends Error {
  constructor(
    readonly signature: string,
    readonly slot: bigint,
    readonly txErr: unknown,
  ) {
    super(`Transaction ${signature} confirmed with execution failure at slot ${slot.toString()}: ${JSON.stringify(txErr)}`);
    this.name = 'ConfirmedTransactionFailureError';
  }
}

export class PreflightSimulationError extends Error {
  constructor(
    message: string,
    readonly rpcCode?: number,
  ) {
    super(message);
    this.name = 'PreflightSimulationError';
  }
}

function extractSolanaErrorDetails(err: unknown): { isPreflight: boolean; rpcCode?: number; text: string } {
  const seen = new Set<unknown>();
  const parts: string[] = [];
  let rpcCode: number | undefined;

  const visit = (val: unknown, depth: number) => {
    if (val === null || val === undefined || depth > 5 || seen.has(val)) return;
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      parts.push(String(val));
      return;
    }
    if (typeof val === 'object') {
      seen.add(val);
      const obj = val as Record<string, unknown>;
      if (typeof obj.message === 'string') parts.push(obj.message);
      if (typeof obj.__serverMessage === 'string') parts.push(obj.__serverMessage);
      if (typeof obj.code === 'number') {
        if (rpcCode === undefined) rpcCode = obj.code;
        parts.push(`code=${obj.code}`);
      }
      if (Array.isArray(obj.logs)) {
        parts.push(obj.logs.join(' '));
      }
      if (obj.context !== undefined) visit(obj.context, depth + 1);
      if (obj.cause !== undefined) visit(obj.cause, depth + 1);
      if (obj.data !== undefined) visit(obj.data, depth + 1);
      if (obj.err !== undefined) visit(obj.err, depth + 1);
    }
  };
  visit(err, 0);
  const text = parts.join(' | ');
  const lower = text.toLowerCase();
  const isPreflight =
    rpcCode === -32002 ||
    lower.includes('simulation failed') ||
    lower.includes('custom program error') ||
    lower.includes('instructionerror');
  return { isPreflight, rpcCode, text };
}

export interface SignatureConfirmationStatus {
  readonly found: boolean;
  readonly slot?: bigint;
  readonly confirmationStatus?: string;
  readonly err?: unknown;
}

export interface ParsedTokenBalanceEntry {
  readonly accountIndex: number;
  readonly mint: string;
  readonly owner?: string;
  readonly uiTokenAmount: { readonly amount: string; readonly decimals: number };
}

export interface ParsedInnerInstruction {
  readonly index: number;
  readonly instructions: readonly {
    readonly programId?: string;
    readonly parsed?: {
      readonly type?: string;
      readonly info?: Record<string, unknown>;
    };
  }[];
}

export interface ParsedTransactionReceipt {
  readonly slot: bigint;
  readonly feeLamports: bigint;
  readonly err: unknown;
  readonly accountKeys: readonly string[];
  readonly preBalances: readonly bigint[];
  readonly postBalances: readonly bigint[];
  readonly preTokenBalances: readonly ParsedTokenBalanceEntry[];
  readonly postTokenBalances: readonly ParsedTokenBalanceEntry[];
  readonly innerInstructions: readonly ParsedInnerInstruction[];
}

export class LocalSolanaTransport {
  readonly rpc: ReturnType<typeof createSolanaRpc>;

  constructor(readonly rpcUrl: string) {
    assertLocalRpcUrl(rpcUrl);
    this.rpc = createSolanaRpc(rpcUrl);
  }

  async signOnly(
    feePayer: TransactionSigner,
    instructions: readonly Instruction[],
    altAddresses: readonly Address[] = [],
  ): Promise<SignedTransactionEnvelope> {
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

    const signedTx = await signTransactionMessageWithSigners(message);
    const signature = getSignatureFromTransaction(signedTx);
    const wireBase64 = getBase64EncodedWireTransaction(signedTx);
    return { signature, signedTx, wireBase64 };
  }

  async broadcastAndConfirm(
    wireBase64: string,
    expectedSignature?: string,
    options?: { maxConfirmPolls?: number },
  ): Promise<SubmittedTxResult> {
    let submittedSig: Signature;
    try {
      submittedSig = await this.rpc
        .sendTransaction(wireBase64 as Parameters<ReturnType<typeof createSolanaRpc>['sendTransaction']>[0], {
          encoding: 'base64',
          preflightCommitment: 'confirmed',
        })
        .send();
    } catch (err) {
      const info = extractSolanaErrorDetails(err);
      if (info.isPreflight) {
        throw new PreflightSimulationError(
          `Preflight simulation failed before broadcast: ${info.text}`,
          info.rpcCode,
        );
      }
      throw err;
    }

    const envPolls =
      process.env.VIDA_CONFIRM_MAX_POLLS !== undefined
        ? Number(process.env.VIDA_CONFIRM_MAX_POLLS)
        : undefined;
    const maxPolls = options?.maxConfirmPolls ?? envPolls ?? 40;

    let slot = 0n;
    for (let i = 0; i < maxPolls; i++) {
      const res = await this.rpc.getSignatureStatuses([submittedSig]).send();
      const st = res.value[0];
      if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) {
        if (st.err) {
          throw new ConfirmedTransactionFailureError(submittedSig, st.slot, st.err);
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
      signature: expectedSignature ?? submittedSig,
      slot,
      feeLamports: details?.meta?.fee ?? 0n,
    };
  }

  async sendAndConfirm(
    feePayer: TransactionSigner,
    instructions: readonly Instruction[],
    altAddresses: readonly Address[] = [],
  ): Promise<SubmittedTxResult> {
    const signed = await this.signOnly(feePayer, instructions, altAddresses);
    return this.broadcastAndConfirm(signed.wireBase64, signed.signature);
  }

  async getParsedTransactionReceipt(signature: string): Promise<ParsedTransactionReceipt> {
    const raw = (await this.rawRpcCall('getTransaction', [
      signature,
      { commitment: 'confirmed', encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 },
    ])) as {
      slot: number;
      transaction: {
        message: { accountKeys: ({ pubkey: string } | string)[] };
      };
      meta: {
        fee: number;
        err: unknown;
        preBalances: number[];
        postBalances: number[];
        preTokenBalances?: ParsedTokenBalanceEntry[];
        postTokenBalances?: ParsedTokenBalanceEntry[];
        innerInstructions?: ParsedInnerInstruction[];
        loadedAddresses?: { writable?: string[]; readonly?: string[] };
      };
    } | null;

    if (!raw || !raw.meta) {
      throw new Error(`Missing parsed transaction receipt for ${signature}`);
    }

    const staticKeys = raw.transaction.message.accountKeys.map((k) =>
      typeof k === 'string' ? k : k.pubkey,
    );
    const loadedWritable = raw.meta.loadedAddresses?.writable ?? [];
    const loadedReadonly = raw.meta.loadedAddresses?.readonly ?? [];

    return {
      slot: BigInt(raw.slot),
      feeLamports: BigInt(raw.meta.fee),
      err: raw.meta.err,
      accountKeys: [...staticKeys, ...loadedWritable, ...loadedReadonly],
      preBalances: raw.meta.preBalances.map((n) => BigInt(n)),
      postBalances: raw.meta.postBalances.map((n) => BigInt(n)),
      preTokenBalances: raw.meta.preTokenBalances ?? [],
      postTokenBalances: raw.meta.postTokenBalances ?? [],
      innerInstructions: raw.meta.innerInstructions ?? [],
    };
  }

  async readWithRetry<T>(fn: () => Promise<T>): Promise<T> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await fn();
      } catch (err) {
        lastErr = err;
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
      }
    }
    throw lastErr;
  }

  async getSolBalance(owner: Address): Promise<bigint> {
    return this.readWithRetry(
      async () => (await this.rpc.getBalance(owner, { commitment: 'confirmed' }).send()).value,
    );
  }

  async getTokenBalance(owner: Address, mint: Address): Promise<bigint> {
    const ata = await this.findAssociatedTokenAddress(owner, mint);
    const directInfo = await this.readWithRetry(() =>
      this.rpc.getAccountInfo(ata, { encoding: 'jsonParsed', commitment: 'confirmed' }).send(),
    );
    const parsedAmt = (
      directInfo.value?.data as
        | { parsed?: { info?: { tokenAmount?: { amount?: string } } } }
        | undefined
    )?.parsed?.info?.tokenAmount?.amount;
    if (parsedAmt !== undefined) {
      return BigInt(parsedAmt);
    }

    const res = await this.readWithRetry(() =>
      this.rpc
        .getTokenAccountsByOwner(owner, { mint }, { encoding: 'jsonParsed', commitment: 'confirmed' })
        .send(),
    );
    if (res.value.length === 0) return 0n;
    return res.value.reduce((acc, item) => {
      const info = item.account.data.parsed.info as { tokenAmount: { amount: string } };
      return acc + BigInt(info.tokenAmount.amount);
    }, 0n);
  }

  async findAssociatedTokenAddress(owner: Address, mint: Address): Promise<Address> {
    const encoder = getAddressEncoder();
    const [ata] = await getProgramDerivedAddress({
      programAddress: address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'),
      seeds: [
        encoder.encode(owner),
        encoder.encode(address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')),
        encoder.encode(mint),
      ],
    });
    return ata;
  }

  async getAccountBytes(pubkey: Address): Promise<Uint8Array | null> {
    const res = await this.readWithRetry(() =>
      this.rpc.getAccountInfo(pubkey, { encoding: 'base64', commitment: 'confirmed' }).send(),
    );
    if (!res.value) return null;
    return new Uint8Array(Buffer.from(res.value.data[0], 'base64'));
  }

  async getProcessedSlot(): Promise<bigint> {
    const slot = (await this.readWithRetry(() =>
      this.rawRpcCall('getSlot', [{ commitment: 'processed' }]),
    )) as number;
    return BigInt(slot);
  }

  async getBlockHeight(): Promise<bigint> {
    const bh = (await this.readWithRetry(() =>
      this.rawRpcCall('getBlockHeight', [{ commitment: 'confirmed' }]),
    )) as number;
    return BigInt(bh);
  }

  async getSignatureConfirmationStatus(signature: string): Promise<SignatureConfirmationStatus> {
    const res = (await this.readWithRetry(() =>
      this.rawRpcCall('getSignatureStatuses', [[signature], { searchTransactionHistory: true }]),
    )) as {
      value: ({
        slot: number;
        confirmationStatus?: string | null;
        err: unknown;
      } | null)[];
    };
    const st = res?.value?.[0];
    if (!st) {
      return { found: false };
    }
    return {
      found: true,
      slot: BigInt(st.slot),
      confirmationStatus: st.confirmationStatus ?? undefined,
      err: st.err ?? undefined,
    };
  }

  async getRecentSignaturesForAddress(
    pubkey: string,
    limit = 30,
  ): Promise<
    Array<{
      readonly signature: string;
      readonly slot: bigint;
      readonly err: unknown;
      readonly confirmationStatus?: string;
    }>
  > {
    const res = (await this.readWithRetry(() =>
      this.rawRpcCall('getSignaturesForAddress', [pubkey, { limit }]),
    )) as Array<{
      signature: string;
      slot: number;
      err: unknown;
      confirmationStatus?: string | null;
    }> | null;
    if (!Array.isArray(res)) return [];
    return res.map((r) => ({
      signature: r.signature,
      slot: BigInt(r.slot),
      err: r.err ?? null,
      confirmationStatus: r.confirmationStatus ?? undefined,
    }));
  }

  async timeTravelSlots(slotsDelta: bigint): Promise<bigint> {
    const current = await this.getProcessedSlot();
    const target = Number(current + slotsDelta);
    const res = (await this.rawRpcCall('surfnet_timeTravel', [
      { absoluteSlot: target },
    ])) as { absoluteSlot: number };
    return BigInt(res.absoluteSlot);
  }

  async airdropLocal(pubkey: Address, lamportsAmount: bigint): Promise<Signature> {
    const sig = (await this.rawRpcCall('requestAirdrop', [
      pubkey,
      Number(lamportsAmount),
    ])) as Signature;
    for (let i = 0; i < 30; i++) {
      const st = (await this.rpc.getSignatureStatuses([sig]).send()).value[0];
      if (st?.confirmationStatus === 'confirmed' || st?.confirmationStatus === 'finalized') {
        return sig;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`Local airdrop ${sig} confirm timeout`);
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
