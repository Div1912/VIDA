import { generateKeyPairSigner } from '@solana/kit';
import {
  BETA_USDC_MINT_ADDRESS,
  createPhoenixPdaClient,
  getPhoenixPermissionAddress,
  resolvePhoenixEnv,
} from '@ellipsis-labs/rise';

async function main() {
  const [authority, delegate] = await Promise.all([
    generateKeyPairSigner(),
    generateKeyPairSigner(),
  ]);

  const pdaClient = createPhoenixPdaClient();
  const permissionAddress = await getPhoenixPermissionAddress(
    authority.address,
    delegate.address,
  );
  const escrowAddress = await pdaClient.getEscrowAddress({
    authority: authority.address,
  });
  const env = resolvePhoenixEnv();

  console.log('Node runtime:', process.version);
  console.log('BETA_USDC_MINT_ADDRESS:', BETA_USDC_MINT_ADDRESS);
  console.log('Default Phoenix env:', env);
  console.log('Derived permission PDA:', permissionAddress);
  console.log('Derived escrow PDA:', escrowAddress);
}

main().catch((err) => {
  console.error('RISE_PROBE_ERROR:', err);
  process.exit(1);
});
