import { generateKeyPairSigner } from '@solana/kit';

const SOL_MINT = 'So11111111111111111111111111111111111111112';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

async function main() {
  const taker = await generateKeyPairSigner();

  const orderUrl = `https://api.jup.ag/swap/v2/order?inputMint=${SOL_MINT}&outputMint=${USDC_MINT}&amount=100000000`;
  const orderRes = await fetch(orderUrl);
  const orderJson = (await orderRes.json()) as {
    inAmount: string;
    outAmount: string;
    swapType?: string;
    router?: string;
    feeBps?: number;
  };
  console.log('Jupiter V2 /order:', {
    status: orderRes.status,
    finalUrl: orderRes.url,
    inAmount: orderJson.inAmount,
    outAmount: orderJson.outAmount,
    swapType: orderJson.swapType,
    router: orderJson.router,
    feeBps: orderJson.feeBps,
  });

  const buildUrl = `https://api.jup.ag/swap/v2/build?inputMint=${SOL_MINT}&outputMint=${USDC_MINT}&amount=100000000&taker=${taker.address}`;
  const buildRes = await fetch(buildUrl);
  const buildJson = (await buildRes.json()) as {
    inAmount: string;
    outAmount: string;
    computeBudgetInstructions?: unknown[];
    setupInstructions?: unknown[];
    swapInstruction?: { programId: string };
    transactionVersion?: number;
  };
  console.log('Jupiter V2 /build:', {
    status: buildRes.status,
    finalUrl: buildRes.url.replace(taker.address, '<TEST_TAKER>'),
    inAmount: buildJson.inAmount,
    outAmount: buildJson.outAmount,
    computeBudgetCount: buildJson.computeBudgetInstructions?.length ?? 0,
    setupCount: buildJson.setupInstructions?.length ?? 0,
    swapProgramId: buildJson.swapInstruction?.programId,
    transactionVersion: buildJson.transactionVersion,
  });
}

main().catch((err) => {
  console.error('JUPITER_V2_ERROR:', err);
  process.exit(1);
});
