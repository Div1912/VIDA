import { NextRequest, NextResponse } from 'next/server';
import { extractSessionTokenFromRequest } from '../../../../src/runtime/auth.js';
import { getVidaTradeRuntime } from '../../../../src/runtime/trade-service.js';
import {
  ensureManagedProgramOnSurfpool,
  executeManagedKeeperCycleOnChain,
  getVidaManagedService,
  readLiveManagedMarketInputs,
  readLiveManagedOnChainSnapshot,
  reconcileManagedOperationsOnChain,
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
      action: 'EVALUATE' | 'RUN_KEEPER_ONCHAIN' | 'DETECT_EXTERNAL_CHANGE' | 'RECONCILE_INFLIGHT';
      idempotencyKey?: string;
      scenarioFundingCarryUsdcAtomic?: string;
    };

    const managed = getVidaManagedService();
    const acct = managed.getManagedAccount(session.address);
    if (!acct) {
      throw new ManagedDomainError('MANAGED_ACCOUNT_NOT_FOUND', 'Initialize Managed PDA account first', 404);
    }

    if (body.action === 'RECONCILE_INFLIGHT') {
      const reconciled = await reconcileManagedOperationsOnChain(session.address);
      return NextResponse.json(serializeManagedJson(reconciled));
    }

    if (body.action === 'DETECT_EXTERNAL_CHANGE') {
      const programId = await ensureManagedProgramOnSurfpool();
      const snap = await readLiveManagedOnChainSnapshot(session.address, programId);
      const res = managed.detectExternalChange({
        ownerAddress: session.address,
        observedCustodyUsdcAtomic: snap.custodyUsdcAtomic,
        observedCustodyFakeUsdcAtomic: snap.custodyFakeUsdcAtomic,
        observedPhoenixCollateralAtomic: snap.phoenixCollateralAtomic,
      });
      return NextResponse.json(serializeManagedJson(res));
    }

    if (body.action === 'EVALUATE') {
      const evalNotional =
        acct.custodyUsdcAtomic > 0n
          ? acct.custodyUsdcAtomic > acct.maxNotionalQuoteAtomic
            ? acct.maxNotionalQuoteAtomic
            : acct.custodyUsdcAtomic
          : 10_000_000n;
      const market = await readLiveManagedMarketInputs(
        evalNotional,
        body.scenarioFundingCarryUsdcAtomic ? BigInt(body.scenarioFundingCarryUsdcAtomic) : null,
      );
      const decision = managed.evaluateManagedDecision(acct, market);
      return NextResponse.json(serializeManagedJson({ decision, market, account: acct }));
    }

    const result = await executeManagedKeeperCycleOnChain({
      ownerAddress: session.address,
      idempotencyKey: body.idempotencyKey ?? `mk_${session.address.slice(0, 8)}_${Date.now()}`,
      explicitScenarioFundingCarryUsdcAtomic: body.scenarioFundingCarryUsdcAtomic
        ? BigInt(body.scenarioFundingCarryUsdcAtomic)
        : null,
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
