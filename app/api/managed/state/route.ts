import { NextRequest, NextResponse } from 'next/server';
import { extractSessionTokenFromRequest } from '../../../../src/runtime/auth.js';
import { getVidaTradeRuntime } from '../../../../src/runtime/trade-service.js';
import {
  ensureManagedProgramOnSurfpool,
  getLocalTestKeeperSigner,
  getVidaManagedService,
  readLiveManagedMarketInputs,
  readLiveManagedOnChainSnapshot,
  serializeManagedJson,
} from '../../../../src/managed/vida-managed-runtime.js';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const requestedWallet = req.nextUrl.searchParams.get('wallet') || undefined;
    const runtime = getVidaTradeRuntime();
    const token = extractSessionTokenFromRequest(req);
    const session = runtime.resolveSession(token);

    if (requestedWallet) {
      if (!session) {
        return NextResponse.json(
          { error: 'Authentication required to query managed account state', code: 'UNAUTHENTICATED_PRIVATE_STATE' },
          { status: 401 },
        );
      }
      if (session.address !== requestedWallet) {
        return NextResponse.json(
          { error: `Authenticated wallet ${session.address} cannot access ${requestedWallet}`, code: 'CROSS_ACCOUNT_STATE_FORBIDDEN' },
          { status: 403 },
        );
      }
    }

    const effectiveWallet = requestedWallet ?? session?.address;
    const managed = getVidaManagedService();
    const localKeeper = await getLocalTestKeeperSigner();
    const programId = await ensureManagedProgramOnSurfpool().catch(() => null);

    let market = null;
    if (effectiveWallet) {
      const existing = managed.getManagedAccount(effectiveWallet);
      const evalNotional =
        existing && existing.custodyUsdcAtomic > 0n
          ? existing.custodyUsdcAtomic > existing.maxNotionalQuoteAtomic
            ? existing.maxNotionalQuoteAtomic
            : existing.custodyUsdcAtomic
          : 10_000_000n;
      market = await readLiveManagedMarketInputs(evalNotional);

      if (existing && programId) {
        try {
          const snap = await readLiveManagedOnChainSnapshot(effectiveWallet, programId);
          managed.syncFromChainSnapshot({ ownerAddress: effectiveWallet, snapshot: snap });
        } catch {
          // AccountConfig may not yet be initialized on-chain
        }
      }
    }

    const state = managed.getDashboardManagedState(
      effectiveWallet,
      programId ? 'LOCAL_SURFPOOL' : 'DEPLOYED_DEVNET_BLOCKED',
      market,
    );
    return NextResponse.json(
      serializeManagedJson({
        ...state,
        market,
        programId,
        localTestKeeperAddress: localKeeper.address,
      }),
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to load managed state' },
      { status: 500 },
    );
  }
}
