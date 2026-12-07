import { NextRequest, NextResponse } from 'next/server';
import { DomainConflictError } from '../../../src/domain/coordinator.js';
import { getVidaTradeRuntime } from '../../../src/runtime/trade-service.js';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      userAddress: string;
      spotUsdcAtomic: string;
      perpCollateralFakeUsdcAtomic?: string;
      slippageBps: string;
      scenarioFundingBps: string;
      userInstructionText: string;
      userPaused?: boolean;
    };

    if (!body.userAddress || !body.spotUsdcAtomic) {
      return NextResponse.json({ error: 'Missing required preview parameters' }, { status: 400 });
    }

    const runtime = getVidaTradeRuntime();
    const preview = await runtime.previewStrategyPlan({
      userAddress: body.userAddress,
      spotUsdcAtomic: BigInt(body.spotUsdcAtomic),
      perpCollateralFakeUsdcAtomic: BigInt(body.perpCollateralFakeUsdcAtomic ?? '0'),
      slippageBps: BigInt(body.slippageBps ?? '100'),
      scenarioFundingBps: BigInt(body.scenarioFundingBps ?? '0'),
      userInstructionText: body.userInstructionText ?? '',
      userPaused: Boolean(body.userPaused),
    });

    return NextResponse.json(preview);
  } catch (err) {
    const status = err instanceof DomainConflictError ? 409 : 422;
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : 'Preview failed',
        code: err instanceof DomainConflictError ? err.code : 'PREVIEW_FAILED',
      },
      { status },
    );
  }
}
