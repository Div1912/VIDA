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
      depositAmountFakeUsdcAtomic?: string;
      withdrawAmountFakeUsdcAtomic?: string;
      strategyId?: string;
      slippageBps?: number;
    };

    const runtime = getVidaTradeRuntime();
    const prepared = await runtime.prepareLegTransaction({
      operationId: body.operationId,
      leg: body.leg,
      userAddress: body.userAddress,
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
    const code = err instanceof DomainConflictError ? err.code : 'PREPARE_FAILED';
    const status =
      code === 'OWNER_MISMATCH'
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
