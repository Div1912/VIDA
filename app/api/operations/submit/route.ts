import { NextRequest, NextResponse } from 'next/server';
import { DomainConflictError } from '../../../../src/domain/coordinator.js';
import { getVidaTradeRuntime } from '../../../../src/runtime/trade-service.js';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      operationId: string;
      leg: 'deposit' | 'spot' | 'perp' | 'recovery_spot' | 'withdraw';
      userAddress: string;
      signedTxBase64: string;
      submittedSignature?: string;
      quoteId?: string;
      strategyId?: string;
      withdrawAmountFakeUsdcAtomic?: string;
    };

    const runtime = getVidaTradeRuntime();
    const result = await runtime.submitSignedLeg({
      operationId: body.operationId,
      leg: body.leg,
      userAddress: body.userAddress,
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
    const msg = err instanceof Error ? err.message : 'Submit failed';
    const code = err instanceof DomainConflictError ? err.code : 'SUBMIT_FAILED';
    const status =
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
