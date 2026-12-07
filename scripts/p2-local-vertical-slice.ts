import { runP2LocalVerticalSlice } from '../src/execution/p2-local-slice.js';

async function main() {
  const receipt = await runP2LocalVerticalSlice({
    rpcUrl: process.env.VIDA_LOCAL_RPC_URL ?? 'http://127.0.0.1:8899',
  });
  console.log('P2_LOCAL_VERTICAL_SLICE_RECEIPT:', {
    ...receipt,
    spotUsdcReceived: receipt.spotUsdcReceived.toString(),
    openPerpBaseLots: receipt.openPerpBaseLots.toString(),
    openPerpBaseAtoms: receipt.openPerpBaseAtoms.toString(),
    finalPerpBaseLots: receipt.finalPerpBaseLots.toString(),
    finalUsdcBalance: receipt.finalUsdcBalance.toString(),
  });
}

main().catch((err) => {
  console.error('P2_LOCAL_SLICE_ERROR:', err);
  process.exit(1);
});
