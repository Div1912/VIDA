import { NextRequest, NextResponse } from 'next/server';
import { DomainConflictError } from '../../../../src/domain/coordinator.js';
import { getVidaTradeRuntime, serializeBigInts } from '../../../../src/runtime/trade-service.js';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      userAddress: string;
      clientKey: string;
      operationType: 'ENTER_PAIR' | 'EXIT_PAIR' | 'WITHDRAW';
      requestedNotionalQuoteAtomic: string;
      expectedFundingBps: string;
      requestedSlippageBps: string;
      userInstructionText: string;
      quoteId?: string;
      quoteExpiresAtMs?: number;
      strategyId?: string;
      perpDepositFakeUsdcAtomic?: string;
      userPaused?: boolean;
    };

    const runtime = getVidaTradeRuntime();
    const proj = await runtime.authorizeOperation({
      userAddress: body.userAddress,
      clientKey: body.clientKey,
      operationType: body.operationType,
      requestedNotionalQuoteAtomic: BigInt(body.requestedNotionalQuoteAtomic),
      expectedFundingBps: BigInt(body.expectedFundingBps ?? '0'),
      requestedSlippageBps: BigInt(body.requestedSlippageBps ?? '100'),
      userInstructionText: body.userInstructionText ?? '',
      quoteId: body.quoteId,
      quoteExpiresAtMs: body.quoteExpiresAtMs,
      strategyId: body.strategyId,
      perpDepositFakeUsdcAtomic: body.perpDepositFakeUsdcAtomic
        ? BigInt(body.perpDepositFakeUsdcAtomic)
        : undefined,
      userPaused: body.userPaused,
    });

    return NextResponse.json(serializeBigInts(proj), { status: proj.httpStatus });
  } catch (err) {
    const status = err instanceof DomainConflictError ? 409 : 400;
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : 'Authorization error',
        code: err instanceof DomainConflictError ? err.code : 'AUTHORIZE_ERROR',
      },
      { status },
    );
  }
}
