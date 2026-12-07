import { NextRequest, NextResponse } from 'next/server';
import { extractSessionTokenFromRequest } from '../../../../src/runtime/auth.js';
import { getVidaTradeRuntime } from '../../../../src/runtime/trade-service.js';
import {
  getVidaManagedService,
  prepareManagedOwnerTx,
  serializeManagedJson,
  submitAndVerifyManagedSignedTx,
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
        | 'REQUEST'
        | 'PREPARE_PHOENIX_TO_CUSTODY'
        | 'PREPARE_OWNER_WITHDRAW_SPL'
        | 'SUBMIT_SIGNED_TX';
      destinationAta?: string;
      assetScope?: 'FULL' | 'USDC_ONLY' | 'FAKE_USDC_ONLY';
      requestedUsdcAtomic?: string;
      requestedFakeUsdcAtomic?: string;
      withdrawalId?: string;
      txId?: string;
      signedTxBase64?: string;
    };

    const managed = getVidaManagedService();

    if (body.action === 'REQUEST') {
      const withdrawal = managed.requestManagedWithdrawal({
        ownerAddress: session.address,
        destinationAta: body.destinationAta ?? session.address,
        assetScope: body.assetScope ?? 'FULL',
        requestedUsdcAtomic: body.requestedUsdcAtomic ? BigInt(body.requestedUsdcAtomic) : undefined,
        requestedFakeUsdcAtomic: body.requestedFakeUsdcAtomic
          ? BigInt(body.requestedFakeUsdcAtomic)
          : undefined,
      });
      return NextResponse.json(serializeManagedJson({ withdrawal }));
    }

    if (body.action === 'PREPARE_PHOENIX_TO_CUSTODY') {
      const prepared = await prepareManagedOwnerTx({
        ownerAddress: session.address,
        actionKind: 'PHOENIX_WITHDRAW_TO_CUSTODY',
        withdrawalId: body.withdrawalId,
      });
      return NextResponse.json(serializeManagedJson(prepared));
    }

    if (body.action === 'PREPARE_OWNER_WITHDRAW_SPL') {
      const prepared = await prepareManagedOwnerTx({
        ownerAddress: session.address,
        actionKind: 'OWNER_WITHDRAW_SPL',
        withdrawalId: body.withdrawalId,
      });
      return NextResponse.json(serializeManagedJson(prepared));
    }

    if (!body.txId || !body.signedTxBase64) {
      return NextResponse.json(
        { error: 'txId and signedTxBase64 required', code: 'INVALID_REQUEST' },
        { status: 400 },
      );
    }
    const result = await submitAndVerifyManagedSignedTx({
      ownerAddress: session.address,
      txId: body.txId,
      signedTxBase64: body.signedTxBase64,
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
      { error: err instanceof Error ? err.message : 'Managed withdrawal failed' },
      { status: 500 },
    );
  }
}
