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
      action:
        | 'CREATE_ACCOUNT'
        | 'RECORD_DEPOSIT'
        | 'UPDATE_MANDATE'
        | 'PAUSE'
        | 'UNPAUSE'
        | 'REVOKE_KEEPER'
        | 'RESUME_AFTER_RECONCILE';
      keeperAddress?: string;
      mandateMode?: 'MANUAL' | 'SUGGEST' | 'DELEGATED';
      delegationExpiresAtSec?: string;
      maxNotionalQuoteAtomic?: string;
      maxSlippageBps?: number;
      minExpectedCarryHurdleAtomic?: string;
      usdcAtomic?: string;
      fakeUsdcAtomic?: string;
      depositSignature?: string;
    };

    const managed = getVidaManagedService();

    if (body.action === 'CREATE_ACCOUNT') {
      const account = await managed.createManagedAccount({
        ownerAddress: session.address,
        keeperAddress: body.keeperAddress,
        mandateMode: body.mandateMode,
        delegationExpiresAtSec: body.delegationExpiresAtSec ? BigInt(body.delegationExpiresAtSec) : undefined,
        maxNotionalQuoteAtomic: body.maxNotionalQuoteAtomic ? BigInt(body.maxNotionalQuoteAtomic) : undefined,
        maxSlippageBps: body.maxSlippageBps,
        minExpectedCarryHurdleAtomic: body.minExpectedCarryHurdleAtomic
          ? BigInt(body.minExpectedCarryHurdleAtomic)
          : undefined,
      });
      return NextResponse.json(serializeManagedJson({ account }));
    }

    if (body.action === 'RECORD_DEPOSIT') {
      const account = managed.recordOwnerDeposit({
        ownerAddress: session.address,
        usdcAtomic: BigInt(body.usdcAtomic ?? '0'),
        fakeUsdcAtomic: BigInt(body.fakeUsdcAtomic ?? '0'),
        depositSignature: body.depositSignature ?? `dep_${Date.now()}`,
      });
      return NextResponse.json(serializeManagedJson({ account }));
    }

    const account = managed.applyOwnerControl({
      ownerAddress: session.address,
      action: body.action,
      mandateMode: body.mandateMode,
      keeperAddress: body.keeperAddress,
      delegationExpiresAtSec: body.delegationExpiresAtSec ? BigInt(body.delegationExpiresAtSec) : undefined,
      maxNotionalQuoteAtomic: body.maxNotionalQuoteAtomic ? BigInt(body.maxNotionalQuoteAtomic) : undefined,
      maxSlippageBps: body.maxSlippageBps,
      minExpectedCarryHurdleAtomic: body.minExpectedCarryHurdleAtomic
        ? BigInt(body.minExpectedCarryHurdleAtomic)
        : undefined,
    });
    return NextResponse.json(serializeManagedJson({ account }));
  } catch (err) {
    if (err instanceof ManagedDomainError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.httpStatus },
      );
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Managed account action failed' },
      { status: 500 },
    );
  }
}
