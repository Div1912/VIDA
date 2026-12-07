import { NextRequest, NextResponse } from 'next/server';
import { extractSessionTokenFromRequest } from '../../../../src/runtime/auth.js';
import { getVidaTradeRuntime } from '../../../../src/runtime/trade-service.js';
import {
  getVidaManagedService,
  readLiveManagedMarketInputs,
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
    const market = effectiveWallet ? await readLiveManagedMarketInputs() : null;
    const state = managed.getDashboardManagedState(effectiveWallet, 'LOCAL_SURFPOOL', market);
    return NextResponse.json(serializeManagedJson({ ...state, market }));
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to load managed state' },
      { status: 500 },
    );
  }
}
