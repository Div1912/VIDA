import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { address, createSolanaRpc, getAddressDecoder } from '@solana/kit';

const BPF_LOADER_UPGRADEABLE = 'BPFLoaderUpgradeab1e11111111111111111111111';
const ARTIFACT_DIR = resolve(process.cwd(), '.local', 'phoenix-artifacts');

const TARGET_PROGRAMS = [
  {
    name: 'phoenix_eternal',
    programId: 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih',
    outFile: 'phoenix_eternal.so',
  },
  {
    name: 'phoenix_ember_program',
    programId: 'EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy',
    outFile: 'phoenix_ember_program.so',
  },
] as const;

async function inspectCluster(clusterName: string, rpcUrl: string, dumpArtifacts: boolean) {
  const rpc = createSolanaRpc(rpcUrl);
  const genesisHash = await rpc.getGenesisHash().send();
  console.log(`\n=== ${clusterName} (${rpcUrl}) genesis=${genesisHash} ===`);

  const addressDecoder = getAddressDecoder();

  for (const target of TARGET_PROGRAMS) {
    const progRes = await rpc
      .getAccountInfo(address(target.programId), { encoding: 'base64', commitment: 'confirmed' })
      .send();
    const progVal = progRes.value;
    if (!progVal) {
      console.log(`${target.name} (${target.programId}): NOT DEPLOYED (null account)`);
      continue;
    }

    const progBytes = Buffer.from(progVal.data[0], 'base64');
    const tag = progBytes.readUInt32LE(0);
    if (progVal.owner !== BPF_LOADER_UPGRADEABLE || !progVal.executable || tag !== 2 || progBytes.length < 36) {
      console.log(
        `${target.name} (${target.programId}): unexpected loader/state owner=${progVal.owner} executable=${progVal.executable} tag=${tag}`,
      );
      continue;
    }

    const programDataAddr = addressDecoder.decode(progBytes.subarray(4, 36));
    const pdRes = await rpc
      .getAccountInfo(programDataAddr, { encoding: 'base64', commitment: 'confirmed' })
      .send();
    const pdVal = pdRes.value;
    if (!pdVal) {
      console.log(`${target.name}: ProgramData ${programDataAddr} missing`);
      continue;
    }

    const pdBytes = Buffer.from(pdVal.data[0], 'base64');
    const pdTag = pdBytes.readUInt32LE(0);
    const deploySlot = pdBytes.readBigUInt64LE(4);
    const hasAuthority = pdBytes[12] === 1;
    const authority = hasAuthority ? addressDecoder.decode(pdBytes.subarray(13, 45)) : null;
    const elfBytes = pdBytes.subarray(45);
    const isElf =
      elfBytes.length >= 4 &&
      elfBytes[0] === 0x7f &&
      elfBytes[1] === 0x45 &&
      elfBytes[2] === 0x4c &&
      elfBytes[3] === 0x46;
    const sha256 = createHash('sha256').update(elfBytes).digest('hex');

    console.log({
      name: target.name,
      programId: target.programId,
      owner: progVal.owner,
      executable: progVal.executable,
      programDataAddress: programDataAddr,
      programDataTag: pdTag,
      deploySlot: deploySlot.toString(),
      upgradeAuthority: authority,
      elfBytes: elfBytes.length,
      isElf,
      sha256,
      retrievedAt: new Date().toISOString(),
    });

    if (dumpArtifacts && isElf) {
      mkdirSync(ARTIFACT_DIR, { recursive: true });
      const outPath = resolve(ARTIFACT_DIR, target.outFile);
      writeFileSync(outPath, elfBytes);
      console.log(`Saved ${target.outFile} -> ${outPath}`);
    }
  }
}

async function main() {
  await inspectCluster('devnet', 'https://api.devnet.solana.com', false);
  await inspectCluster('mainnet-beta', 'https://api.mainnet-beta.solana.com', true);
}

main().catch((err) => {
  console.error('PHOENIX_ARTIFACT_PROBE_ERROR:', err);
  process.exit(1);
});
