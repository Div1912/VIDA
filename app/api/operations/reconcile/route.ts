import { NextRequest, NextResponse } from 'next/server';
import { DomainConflictError } from '../../../../src/domain/coordinator.js';
import { AuthError, requireRequestAuthenticatedActor } from '../../../../src/runtime/auth.js';
import { getVidaTradeRuntime } from '../../../../src/runtime/trade-service.js';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      operationId?: string;
      userAddress?: string;
    };
    if (!body.operationId) {
      return NextResponse.json(
        { error: 'operationId is required', code: 'MISSING_OPERATION_ID' },
        { status: 400 },
      );
    }

    const runtime = getVidaTradeRuntime();
    const actorAddress = requireRequestAuthenticatedActor(req, runtime.store, body.userAddress);
    const result = await runtime.reconcileInflightOperation({
      operationId: body.operationId,
      userAddress: actorAddress,
    });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.httpStatus });
    }
    const code = err instanceof DomainConflictError ? err.code : 'RECONCILE_FAILED';
    const status = code === 'OWNER_MISMATCH' ? 403 : err instanceof DomainConflictError ? 409 : 500;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Reconciliation failed', code },
      { status },
    );
  }
}
