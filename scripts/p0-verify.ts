import {
  createSolanaRpc,
  createTransactionMessage,
  generateKeyPairSigner,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from '@solana/kit';

async function main() {
  const rpc = createSolanaRpc('https://api.devnet.solana.com');
  const [health, slot, { value: latestBlockhash }, signer] = await Promise.all([
    rpc.getHealth().send(),
    rpc.getSlot().send(),
    rpc.getLatestBlockhash().send(),
    generateKeyPairSigner(),
  ]);

  const txMessage = pipe(
    createTransactionMessage({ version: 0 }),
    (tx) => setTransactionMessageFeePayerSigner(signer, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
  );
  const signedTx = await signTransactionMessageWithSigners(txMessage);
  const signature = getSignatureFromTransaction(signedTx);

  console.log('Solana devnet health:', health);
  console.log('Solana devnet slot:', slot);
  console.log('Test signer address:', signer.address);
  console.log('Signed tx signature (not submitted):', signature);

  const quoteUrl =
    'https://lite-api.jup.ag/swap/v1/quote?inputMint=So11111111111111111111111111111111111111112&outputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount=100000000&slippageBps=50';
  const quoteRes = await fetch(quoteUrl);
  if (!quoteRes.ok) {
    throw new Error(`Jupiter quote failed: ${quoteRes.status}`);
  }
  const quote = (await quoteRes.json()) as {
    inAmount: string;
    outAmount: string;
    contextSlot: number;
  };
  console.log('Jupiter quote:', {
    inAmount: quote.inAmount,
    outAmount: quote.outAmount,
    contextSlot: quote.contextSlot,
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
