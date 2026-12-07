import { NextRequest, NextResponse } from 'next/server';
import { extractSessionTokenFromRequest } from '../../../src/runtime/auth.js';
import { getVidaTradeRuntime } from '../../../src/runtime/trade-service.js';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const wallet = req.nextUrl.searchParams.get('wallet') || undefined;
    const runtime = getVidaTradeRuntime();
    const token = extractSessionTokenFromRequest(req);
    const session = runtime.resolveSession(token);
    const state = await runtime.getDashboardState(
      wallet,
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
