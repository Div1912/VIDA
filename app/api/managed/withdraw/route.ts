import { NextRequest, NextResponse } from 'next/server';
import { extractSessionTokenFromRequest } from '../../../../src/runtime/auth.js';
import { getVidaTradeRuntime } from '../../../../src/runtime/trade-service.js';
import {
  getVidaManagedService,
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
      action: 'REQUEST' | 'ADVANCE';
      destinationAta?: string;
      assetScope?: 'FULL' | 'USDC_ONLY' | 'FAKE_USDC_ONLY';
      withdrawalId?: string;
      targetStage?:
        | 'COOLDOWN_WAIT'
        | 'AVAILABLE_IN_CUSTODY'
        | 'OWNER_SUBMITTED'
        | 'CONFIRMED_PAID';
      currentSlot?: string;
      ownerPayoutSignature?: string;
    };

    const managed = getVidaManagedService();
    if (body.action === 'REQUEST') {
      const withdrawal = managed.requestManagedWithdrawal({
        ownerAddress: session.address,
        destinationAta: body.destinationAta ?? session.address,
        assetScope: body.assetScope ?? 'FULL',
      });
      return NextResponse.json(serializeManagedJson({ withdrawal }));
    }

    if (!body.withdrawalId || !body.targetStage) {
      return NextResponse.json(
        { error: 'withdrawalId and targetStage required', code: 'INVALID_REQUEST' },
        { status: 400 },
      );
    }
    const withdrawal = managed.advanceManagedWithdrawal({
      ownerAddress: session.address,
      withdrawalId: body.withdrawalId,
      actorRole: 'OWNER',
      targetStage: body.targetStage,
      currentSlot: BigInt(body.currentSlot ?? '0'),
      ownerPayoutSignature: body.ownerPayoutSignature,
    });
    return NextResponse.json(serializeManagedJson({ withdrawal }));
  } catch (err) {
    if (err instanceof ManagedDomainError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.httpStatus },
      );
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Managed withdrawal failed' },
      { status: 500 },
    );
  }
}
