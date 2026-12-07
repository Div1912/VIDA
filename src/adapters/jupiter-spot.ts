import {
  address,
  AccountRole,
  type Instruction,
  type TransactionSigner,
} from '@solana/kit';
import type {
  LocalSolanaTransport,
  ParsedTransactionReceipt,
  SignedTransactionEnvelope,
  SubmittedTxResult,
} from './rpc.js';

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

export interface SpotFillReconciliation extends SubmittedTxResult {
  readonly inputMint: string;
  readonly outputMint: string;
  readonly actualUsdcDeltaAtomic: bigint;
  readonly actualSolSwapDeltaLamports: bigint;
  readonly netRentLockedLamports: bigint;
  readonly walletSolBalanceAfter: bigint;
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

/**
 * Validate intended direction for funding-strategy spot leg.
 * Entry MUST buy SOL with USDC; Exit MUST sell SOL for USDC.
 */
export function assertSpotDirection(
  intent: 'ENTRY_BUY_SOL' | 'EXIT_SELL_SOL',
  inputMint: string,
  outputMint: string,
): void {
  if (intent === 'ENTRY_BUY_SOL') {
    if (inputMint !== MAINNET_USDC_MINT || outputMint !== WSOL_MINT) {
      throw new Error(
        `INVALID_SPOT_DIRECTION: Entry must buy SOL using USDC (${MAINNET_USDC_MINT} -> ${WSOL_MINT}), got ${inputMint} -> ${outputMint}`,
      );
    }
  } else {
    if (inputMint !== WSOL_MINT || outputMint !== MAINNET_USDC_MINT) {
      throw new Error(
        `INVALID_SPOT_DIRECTION: Exit must sell SOL for USDC (${WSOL_MINT} -> ${MAINNET_USDC_MINT}), got ${inputMint} -> ${outputMint}`,
      );
    }
  }
}

/**
 * Derive exact swap output and permanent rent delta from transaction metadata,
 * separating network fees, rent deposits/recoveries, and existing wallet SOL.
 */
export function extractSpotFillFromReceipt(params: {
  owner: string;
  inputMint: string;
  outputMint: string;
  receipt: ParsedTransactionReceipt;
}): {
  actualUsdcDeltaAtomic: bigint;
  actualSolSwapDeltaLamports: bigint;
  netRentLockedLamports: bigint;
} {
  const { owner, receipt } = params;
  const ownerIndex = receipt.accountKeys.indexOf(owner);
  if (ownerIndex < 0) {
    throw new Error(`Owner ${owner} not found in transaction accountKeys`);
  }

  const walletDeltaLamports =
    receipt.postBalances[ownerIndex] - receipt.preBalances[ownerIndex];

  const preUsdc = receipt.preTokenBalances
    .filter((t) => t.owner === owner && t.mint === MAINNET_USDC_MINT)
    .reduce((acc, t) => acc + BigInt(t.uiTokenAmount.amount), 0n);
  const postUsdc = receipt.postTokenBalances
    .filter((t) => t.owner === owner && t.mint === MAINNET_USDC_MINT)
    .reduce((acc, t) => acc + BigInt(t.uiTokenAmount.amount), 0n);
  const actualUsdcDeltaAtomic = postUsdc - preUsdc;

  // Any newly created permanent token account owned by `owner` that did not close in this tx
  // retains rent lamports (e.g., if USDC ATA was newly initialized and remained open).
  const preOwnedTokenIndices = new Set(
    receipt.preTokenBalances.filter((t) => t.owner === owner).map((t) => t.accountIndex),
  );
  let netRentLockedLamports = 0n;
  for (const postTok of receipt.postTokenBalances) {
    if (postTok.owner === owner && !preOwnedTokenIndices.has(postTok.accountIndex)) {
      const idx = postTok.accountIndex;
      if (idx !== ownerIndex && idx < receipt.postBalances.length) {
        netRentLockedLamports += receipt.postBalances[idx] - receipt.preBalances[idx];
      }
    }
  }

  // Reconcile swap SOL delta: walletDelta = actualSolSwapDelta - fee - netRentLocked
  const actualSolSwapDeltaLamports =
    walletDeltaLamports + receipt.feeLamports + netRentLockedLamports;

  return {
    actualUsdcDeltaAtomic,
    actualSolSwapDeltaLamports,
    netRentLockedLamports,
  };
}

export class JupiterSpotAdapter {
  constructor(private readonly transport: LocalSolanaTransport) {}

  async fetchQuoteAndInstructions(params: {
    intent: 'ENTRY_BUY_SOL' | 'EXIT_SELL_SOL';
    taker: ReturnType<typeof address>;
    inputMint: string;
    outputMint: string;
    amountAtomic: bigint;
    slippageBps: number;
  }): Promise<JupiterSwapQuote> {
    assertSpotDirection(params.intent, params.inputMint, params.outputMint);

    // Restrict local Surfpool routes to direct Raydium CLMM / Meteora DLMM pools (avoids prop-AMM slot-age checks and Whirlpool tick-array drift on forked state)
    const url = `https://api.jup.ag/swap/v2/build?inputMint=${params.inputMint}&outputMint=${params.outputMint}&amount=${params.amountAtomic.toString()}&taker=${params.taker}&dexes=Raydium%20CLMM,Meteora%20DLMM&onlyDirectRoutes=true&slippageBps=${params.slippageBps}`;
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

  async signSwap(
    signer: TransactionSigner,
    quote: JupiterSwapQuote,
  ): Promise<SignedTransactionEnvelope> {
    return this.transport.signOnly(signer, quote.instructions, quote.altAddresses);
  }

  async broadcastAndReconcileSwap(
    owner: ReturnType<typeof address>,
    signed: SignedTransactionEnvelope,
    quote: JupiterSwapQuote,
  ): Promise<SpotFillReconciliation> {
    const tx = await this.transport.broadcastAndConfirm(
      signed.wireBase64,
      signed.signature,
    );
    const receipt = await this.transport.getParsedTransactionReceipt(tx.signature);
    const extracted = extractSpotFillFromReceipt({
      owner,
      inputMint: quote.inputMint,
      outputMint: quote.outputMint,
      receipt,
    });
    const walletSolBalanceAfter = await this.transport.getSolBalance(owner);
    return {
      ...tx,
      inputMint: quote.inputMint,
      outputMint: quote.outputMint,
      actualUsdcDeltaAtomic: extracted.actualUsdcDeltaAtomic,
      actualSolSwapDeltaLamports: extracted.actualSolSwapDeltaLamports,
      netRentLockedLamports: extracted.netRentLockedLamports,
      walletSolBalanceAfter,
    };
  }
}
