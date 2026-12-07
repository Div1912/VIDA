import { NextRequest, NextResponse } from 'next/server';
import { getVidaTradeRuntime } from '../../../../src/runtime/trade-service.js';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { address?: string };
    if (!body.address) {
      return NextResponse.json(
        { error: 'address is required', code: 'MISSING_ADDRESS' },
        { status: 400 },
      );
    }
    const runtime = getVidaTradeRuntime();
    const challenge = runtime.issueAuthChallenge(body.address);
    return NextResponse.json(challenge);
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : 'Failed to issue auth challenge',
        code: 'CHALLENGE_ISSUE_FAILED',
      },
      { status: 400 },
    );
  }
}
