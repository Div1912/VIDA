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
      depositAmountFakeUsdcAtomic?: string;
      withdrawAmountFakeUsdcAtomic?: string;
      strategyId?: string;
      slippageBps?: number;
    };

    const runtime = getVidaTradeRuntime();
    const actorAddress = requireRequestAuthenticatedActor(req, runtime.store, body.userAddress);
    const prepared = await runtime.prepareLegTransaction({
      operationId: body.operationId,
      leg: body.leg,
      userAddress: actorAddress,
      depositAmountFakeUsdcAtomic: body.depositAmountFakeUsdcAtomic
        ? BigInt(body.depositAmountFakeUsdcAtomic)
        : undefined,
      withdrawAmountFakeUsdcAtomic: body.withdrawAmountFakeUsdcAtomic
        ? BigInt(body.withdrawAmountFakeUsdcAtomic)
        : undefined,
      strategyId: body.strategyId,
      slippageBps: body.slippageBps,
    });

    return NextResponse.json(prepared);
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.httpStatus });
    }
    const code = err instanceof DomainConflictError ? err.code : 'PREPARE_FAILED';
    const status =
      code === 'OWNER_MISMATCH' ||
      code === 'CROSS_ACCOUNT_STRATEGY_FORBIDDEN' ||
      code === 'UNAUTHORIZED_ACTION_FOR_OPERATION'
        ? 403
        : err instanceof DomainConflictError
          ? 409
          : 422;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Prepare failed', code },
      { status },
    );
  }
}
