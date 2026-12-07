import { NextRequest, NextResponse } from 'next/server';
import { DomainConflictError } from '../../../../src/domain/coordinator.js';
import { AuthError, requireRequestAuthenticatedActor } from '../../../../src/runtime/auth.js';
import { getVidaTradeRuntime } from '../../../../src/runtime/trade-service.js';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      operationId: string;
      leg: 'deposit' | 'spot' | 'perp' | 'recovery_spot' | 'withdraw';
      userAddress?: string;
      signedTxBase64: string;
      submittedSignature?: string;
      quoteId?: string;
      strategyId?: string;
      withdrawAmountFakeUsdcAtomic?: string;
    };

    const runtime = getVidaTradeRuntime();
    const actorAddress = requireRequestAuthenticatedActor(req, runtime.store, body.userAddress);
    const result = await runtime.submitSignedLeg({
      operationId: body.operationId,
      leg: body.leg,
      userAddress: actorAddress,
      signedTxBase64: body.signedTxBase64,
      submittedSignature: body.submittedSignature,
      quoteId: body.quoteId,
      strategyId: body.strategyId,
      withdrawAmountFakeUsdcAtomic: body.withdrawAmountFakeUsdcAtomic
        ? BigInt(body.withdrawAmountFakeUsdcAtomic)
        : undefined,
    });

    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.httpStatus });
    }
    const msg = err instanceof Error ? err.message : 'Submit failed';
    const code = err instanceof DomainConflictError ? err.code : 'SUBMIT_FAILED';
    const status =
      code === 'OWNER_MISMATCH' ||
      code === 'PREPARED_BINDING_OWNER_MISMATCH' ||
      msg.includes('OWNER_MISMATCH')
        ? 403
        : err instanceof DomainConflictError
          ? 409
          : msg.includes('SIGNATURE') || msg.includes('MESSAGE_MISMATCH')
            ? 422
            : 500;
    return NextResponse.json({ error: msg, code }, { status });
  }
}
