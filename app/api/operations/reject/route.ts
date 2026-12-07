import { NextRequest, NextResponse } from 'next/server';
import { getVidaTradeRuntime } from '../../../../src/runtime/trade-service.js';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      operationId: string;
      leg: 'spot' | 'perp' | 'recovery_spot' | 'withdraw' | 'deposit';
      reason: string;
    };
    const runtime = getVidaTradeRuntime();
    const res = runtime.recordWalletRejection(body);
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Reject handler failed' },
      { status: 400 },
    );
  }
}
