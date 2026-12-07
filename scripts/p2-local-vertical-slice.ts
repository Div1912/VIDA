import { runP2LocalVerticalSlice } from '../src/execution/p2-local-slice.js';

async function main() {
  const receipt = await runP2LocalVerticalSlice({
    rpcUrl: process.env.VIDA_LOCAL_RPC_URL ?? 'http://127.0.0.1:8899',
  });
  console.log('P2_LOCAL_VERTICAL_SLICE_RECEIPT:', {
    ...receipt,
    unrelatedWalletSolBeforeLamports: receipt.unrelatedWalletSolBeforeLamports.toString(),
    unrelatedWalletSolAfterLamports: receipt.unrelatedWalletSolAfterLamports.toString(),
    jupiterUsdcBeforeAtomic: receipt.jupiterUsdcBeforeAtomic.toString(),
    jupiterUsdcAfterEntryAtomic: receipt.jupiterUsdcAfterEntryAtomic.toString(),
    jupiterUsdcAfterExitAtomic: receipt.jupiterUsdcAfterExitAtomic.toString(),
    phoenixFakeUsdcBeforeAtomic: receipt.phoenixFakeUsdcBeforeAtomic.toString(),
    phoenixFakeUsdcAfterWithdrawAtomic: receipt.phoenixFakeUsdcAfterWithdrawAtomic.toString(),
    spotEnterFeeLamports: receipt.spotEnterFeeLamports.toString(),
    spotEnterRentLockedLamports: receipt.spotEnterRentLockedLamports.toString(),
    actualPurchasedSpotSolLamports: receipt.actualPurchasedSpotSolLamports.toString(),
    perpShortSizedLots: receipt.perpShortSizedLots.toString(),
    openPerpBaseLots: receipt.openPerpBaseLots.toString(),
    openPerpBaseAtoms: receipt.openPerpBaseAtoms.toString(),
    openResidualBaseAtoms: receipt.openResidualBaseAtoms.toString(),
    spotSoldLamports: receipt.spotSoldLamports.toString(),
    finalAttributedSpotAtoms: receipt.finalAttributedSpotAtoms.toString(),
    finalPerpBaseLots: receipt.finalPerpBaseLots.toString(),
    withdrawDeliveredFakeUsdcAtomic: receipt.withdrawDeliveredFakeUsdcAtomic.toString(),
  });
}

main().catch((err) => {
  console.error('P2_LOCAL_SLICE_ERROR:', err);
  process.exit(1);
});
