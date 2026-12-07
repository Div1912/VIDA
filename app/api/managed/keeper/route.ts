import { NextRequest, NextResponse } from 'next/server';
import { extractSessionTokenFromRequest } from '../../../../src/runtime/auth.js';
import { getVidaTradeRuntime } from '../../../../src/runtime/trade-service.js';
import {
  getVidaManagedService,
  readLiveManagedMarketInputs,
  serializeManagedJson,
} from '../../../../src/managed/vida-managed-runtime.js';
import { ManagedDomainError } from '../../../../src/managed/vida-managed-service.js';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const runtime = getVidaTradeRuntime();
    const session = runtime.resolveSession(extractSessionTokenFromRequest(req));
    if (!session) {
      return NextResponse.json(
        { error: 'Wallet-signed session required', code: 'UNAUTHENTICATED' },
        { status: 401 },
      );
    }

    const body = (await req.json()) as {
      action: 'EVALUATE_AND_PREPARE' | 'DETECT_EXTERNAL_CHANGE';
      idempotencyKey?: string;
      workerId?: string;
      observedCustodyUsdcAtomic?: string;
      observedCustodyFakeUsdcAtomic?: string;
      observedPhoenixCollateralAtomic?: string;
    };

    const managed = getVidaManagedService();
    if (body.action === 'DETECT_EXTERNAL_CHANGE') {
      const result = managed.detectExternalChange({
        ownerAddress: session.address,
        observedCustodyUsdcAtomic: BigInt(body.observedCustodyUsdcAtomic ?? '0'),
        observedCustodyFakeUsdcAtomic: BigInt(body.observedCustodyFakeUsdcAtomic ?? '0'),
        observedPhoenixCollateralAtomic: BigInt(body.observedPhoenixCollateralAtomic ?? '0'),
      });
      return NextResponse.json(serializeManagedJson(result));
    }

    const market = await readLiveManagedMarketInputs();
    const result = await managed.runKeeperCycle({
      ownerAddress: session.address,
      workerId: body.workerId ?? 'api-keeper-evaluator',
      idempotencyKey: body.idempotencyKey ?? `eval_${Math.floor(Date.now() / 5000)}`,
      market,
    });
    return NextResponse.json(serializeManagedJson(result));
  } catch (err) {
    if (err instanceof ManagedDomainError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.httpStatus },
      );
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Managed keeper cycle failed' },
      { status: 500 },
    );
  }
}
