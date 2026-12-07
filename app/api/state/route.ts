import { NextRequest, NextResponse } from 'next/server';
import { getVidaTradeRuntime } from '../../../src/runtime/trade-service.js';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const wallet = req.nextUrl.searchParams.get('wallet') || undefined;
    const runtime = getVidaTradeRuntime();
    const state = await runtime.getDashboardState(wallet);
    return NextResponse.json(state);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to load trade state' },
      { status: 500 },
    );
  }
}
