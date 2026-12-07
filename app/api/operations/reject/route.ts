import { NextRequest, NextResponse } from 'next/server';
import { DomainConflictError } from '../../../../src/domain/coordinator.js';
import { AuthError, requireRequestAuthenticatedActor } from '../../../../src/runtime/auth.js';
import { getVidaTradeRuntime } from '../../../../src/runtime/trade-service.js';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      operationId: string;
      leg: 'spot' | 'perp' | 'recovery_spot' | 'withdraw' | 'deposit';
      reason: string;
      userAddress?: string;
    };
    const runtime = getVidaTradeRuntime();
    const actorAddress = requireRequestAuthenticatedActor(req, runtime.store, body.userAddress);
    const res = runtime.recordWalletRejection({ ...body, userAddress: actorAddress });
    return NextResponse.json(res);
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.httpStatus });
    }
    const code = err instanceof DomainConflictError ? err.code : 'REJECT_HANDLER_FAILED';
    const status = code === 'OWNER_MISMATCH' ? 403 : err instanceof DomainConflictError ? 409 : 400;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Reject handler failed', code },
      { status },
    );
  }
}
