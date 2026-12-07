import { NextRequest, NextResponse } from 'next/server';
import { extractSessionTokenFromRequest } from '../../../../src/runtime/auth.js';
import { getVidaTradeRuntime } from '../../../../src/runtime/trade-service.js';
import {
  ensureManagedProgramOnSurfpool,
  getVidaManagedService,
  prepareManagedOwnerTx,
  readLiveManagedOnChainSnapshot,
  serializeManagedJson,
  submitAndVerifyManagedSignedTx,
} from '../../../../src/managed/vida-managed-runtime.js';
import { ManagedDomainError } from '../../../../src/managed/vida-managed-service.js';
import type { ManagedPreparedTxBinding } from '../../../../src/managed/vida-managed-types.js';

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
        | 'PREPARE_TX'
        | 'SUBMIT_SIGNED_TX'
        | 'SYNC_FROM_CHAIN'
        | 'RESUME_AFTER_RECONCILE';
      txAction?: ManagedPreparedTxBinding['actionKind'];
      txId?: string;
      signedTxBase64?: string;
      keeperAddress?: string;
      mandateMode?: 'MANUAL' | 'SUGGEST' | 'DELEGATED';
      delegationExpiresAtSec?: string;
      maxNotionalQuoteAtomic?: string;
      maxSlippageBps?: number;
      paused?: boolean;
      usdcAtomic?: string;
      fakeUsdcAtomic?: string;
      withdrawalId?: string;
    };

    const managed = getVidaManagedService();

    if (body.action === 'PREPARE_TX') {
      if (!body.txAction) {
        return NextResponse.json(
          { error: 'txAction is required for PREPARE_TX', code: 'INVALID_REQUEST' },
          { status: 400 },
        );
      }
      const prepared = await prepareManagedOwnerTx({
        ownerAddress: session.address,
        actionKind: body.txAction,
        usdcAtomic: body.usdcAtomic ? BigInt(body.usdcAtomic) : undefined,
        fakeUsdcAtomic: body.fakeUsdcAtomic ? BigInt(body.fakeUsdcAtomic) : undefined,
        keeperAddress: body.keeperAddress,
        delegationExpiresAtSec: body.delegationExpiresAtSec ? BigInt(body.delegationExpiresAtSec) : undefined,
        maxNotionalQuoteAtomic: body.maxNotionalQuoteAtomic ? BigInt(body.maxNotionalQuoteAtomic) : undefined,
        maxSlippageBps: body.maxSlippageBps,
        paused: body.paused,
        mandateMode: body.mandateMode,
        withdrawalId: body.withdrawalId,
      });
      return NextResponse.json(serializeManagedJson(prepared));
    }

    if (body.action === 'SUBMIT_SIGNED_TX') {
      if (!body.txId || !body.signedTxBase64) {
        return NextResponse.json(
          { error: 'txId and signedTxBase64 are required', code: 'INVALID_REQUEST' },
          { status: 400 },
        );
      }
      const result = await submitAndVerifyManagedSignedTx({
        ownerAddress: session.address,
        txId: body.txId,
        signedTxBase64: body.signedTxBase64,
      });
      return NextResponse.json(serializeManagedJson(result));
    }

    if (body.action === 'SYNC_FROM_CHAIN') {
      const programId = await ensureManagedProgramOnSurfpool();
      const snap = await readLiveManagedOnChainSnapshot(session.address, programId);
      const account = managed.syncFromChainSnapshot({ ownerAddress: session.address, snapshot: snap });
      return NextResponse.json(serializeManagedJson({ account, snapshot: snap }));
    }

    // RESUME_AFTER_RECONCILE
    const account = managed.applyOwnerControl({
      ownerAddress: session.address,
      action: 'RESUME_AFTER_RECONCILE',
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
