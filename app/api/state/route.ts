import { NextRequest, NextResponse } from 'next/server';
import { extractSessionTokenFromRequest } from '../../../src/runtime/auth.js';
import { getVidaTradeRuntime } from '../../../src/runtime/trade-service.js';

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
          {
            error: 'Authentication required to query private wallet state',
            code: 'UNAUTHENTICATED_PRIVATE_STATE',
          },
          { status: 401 },
        );
      }
      if (session.address !== requestedWallet) {
        return NextResponse.json(
          {
            error: `Authenticated wallet ${session.address} cannot query private state for ${requestedWallet}`,
            code: 'CROSS_ACCOUNT_STATE_FORBIDDEN',
          },
          { status: 403 },
        );
      }
    }

    const effectiveWallet = requestedWallet ?? (session ? session.address : undefined);
    const state = await runtime.getDashboardState(
      effectiveWallet,
      session
        ? {
            authenticated: true,
            address: session.address,
            expiresAtMs: session.expiresAtMs,
          }
        : { authenticated: false, address: null },
    );
    return NextResponse.json(state);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to load trade state' },
      { status: 500 },
    );
  }
}
