import { NextRequest, NextResponse } from 'next/server';
import { DomainConflictError } from '../../../../src/domain/coordinator.js';
import { AuthError, requireRequestAuthenticatedActor } from '../../../../src/runtime/auth.js';
import { getVidaTradeRuntime, serializeBigInts } from '../../../../src/runtime/trade-service.js';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      userAddress?: string;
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
      closeBaseLots?: string;
      withdrawMode?: 'EXACT_NET' | 'ALL';
      userPaused?: boolean;
    };

    const runtime = getVidaTradeRuntime();
    const actorAddress = requireRequestAuthenticatedActor(req, runtime.store, body.userAddress);
    const proj = await runtime.authorizeOperation({
      userAddress: actorAddress,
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
      closeBaseLots: body.closeBaseLots ? BigInt(body.closeBaseLots) : undefined,
      withdrawMode: body.withdrawMode,
      userPaused: body.userPaused,
    });

    return NextResponse.json(serializeBigInts(proj), { status: proj.httpStatus });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.httpStatus });
    }
    const code = err instanceof DomainConflictError ? err.code : 'AUTHORIZE_ERROR';
    const status =
      code === 'CROSS_ACCOUNT_STRATEGY_FORBIDDEN'
        ? 403
        : err instanceof DomainConflictError
          ? 409
          : 400;
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : 'Authorization error',
        code,
      },
      { status },
    );
  }
}
