import {
  address,
  AccountRole,
  type Instruction,
  type TransactionSigner,
} from '@solana/kit';
import type { LocalSolanaTransport, SubmittedTxResult } from './rpc.js';

export const WSOL_MINT = 'So11111111111111111111111111111111111111112';
export const MAINNET_USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

interface JupIx {
  programId: string;
  accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  data: string;
}

export interface JupiterSwapQuote {
  readonly inputMint: string;
  readonly outputMint: string;
  readonly inAmountAtomic: bigint;
  readonly expectedOutAmountAtomic: bigint;
  readonly instructions: readonly Instruction[];
  readonly altAddresses: readonly ReturnType<typeof address>[];
  readonly quotedAtMs: number;
  readonly expiresAtMs: number;
}

export interface JupiterSwapResult extends SubmittedTxResult {
  readonly inAmountAtomic: bigint;
  readonly actualOutDeltaAtomic: bigint;
}

function toKitInstruction(ix: JupIx): Instruction {
  return {
    programAddress: address(ix.programId),
    accounts: ix.accounts.map((a) => ({
      address: address(a.pubkey),
      role: a.isSigner
        ? a.isWritable
          ? AccountRole.WRITABLE_SIGNER
          : AccountRole.READONLY_SIGNER
        : a.isWritable
          ? AccountRole.WRITABLE
          : AccountRole.READONLY,
    })),
    data: new Uint8Array(Buffer.from(ix.data, 'base64')),
  };
}

export class JupiterSpotAdapter {
  constructor(private readonly transport: LocalSolanaTransport) {}

  async fetchQuoteAndInstructions(params: {
    taker: ReturnType<typeof address>;
    inputMint: string;
    outputMint: string;
    amountAtomic: bigint;
    slippageBps: number;
  }): Promise<JupiterSwapQuote> {
    const url = `https://api.jup.ag/swap/v2/build?inputMint=${params.inputMint}&outputMint=${params.outputMint}&amount=${params.amountAtomic.toString()}&taker=${params.taker}&slippageBps=${params.slippageBps}`;
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Jupiter /swap/v2/build failed: ${res.status} ${await res.text()}`);
    }
    const build = (await res.json()) as {
      inAmount: string;
      outAmount: string;
      computeBudgetInstructions?: JupIx[];
      setupInstructions?: JupIx[];
      swapInstruction: JupIx;
      cleanupInstruction?: JupIx;
      otherInstructions?: JupIx[];
      addressesByLookupTableAddress?: Record<string, string[]>;
    };

    const instructions: Instruction[] = [
      ...(build.computeBudgetInstructions ?? []).map(toKitInstruction),
      ...(build.setupInstructions ?? []).map(toKitInstruction),
      toKitInstruction(build.swapInstruction),
      ...(build.cleanupInstruction ? [toKitInstruction(build.cleanupInstruction)] : []),
      ...(build.otherInstructions ?? []).map(toKitInstruction),
    ];

    const altAddresses = Object.keys(build.addressesByLookupTableAddress ?? {}).map((k) =>
      address(k),
    );
    const now = Date.now();
    return {
      inputMint: params.inputMint,
      outputMint: params.outputMint,
      inAmountAtomic: BigInt(build.inAmount),
      expectedOutAmountAtomic: BigInt(build.outAmount),
      instructions,
      altAddresses,
      quotedAtMs: now,
      expiresAtMs: now + 30_000,
    };
  }

  async executeSwap(
    signer: TransactionSigner,
    quote: JupiterSwapQuote,
  ): Promise<JupiterSwapResult> {
    const outMint = address(quote.outputMint);
    const beforeOut =
      quote.outputMint === WSOL_MINT
        ? await this.transport.getSolBalance(signer.address)
        : await this.transport.getTokenBalance(signer.address, outMint);

    const tx = await this.transport.sendAndConfirm(
      signer,
      quote.instructions,
      quote.altAddresses,
    );

    const afterOut =
      quote.outputMint === WSOL_MINT
        ? await this.transport.getSolBalance(signer.address)
        : await this.transport.getTokenBalance(signer.address, outMint);

    return {
      ...tx,
      inAmountAtomic: quote.inAmountAtomic,
      actualOutDeltaAtomic: afterOut - beforeOut,
    };
  }
}
