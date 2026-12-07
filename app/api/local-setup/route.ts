import { NextRequest, NextResponse } from 'next/server';
import { assertLocalRpcUrl } from '../../../src/adapters/rpc.js';
import { getVidaTradeRuntime } from '../../../src/runtime/trade-service.js';

export const dynamic = 'force-dynamic';

function assertLoopbackRequest(req: NextRequest): void {
  const host = req.headers.get('host') ?? '';
  const hostname = host.split(':')[0];
  if (hostname !== '127.0.0.1' && hostname !== 'localhost') {
    throw new Error('LOCAL_TEST_CONTROLS_FORBIDDEN: Allowed on loopback hosts only');
  }
  if (process.env.VIDA_PUBLIC_DISABLE_LOCAL_CONTROLS === '1') {
    throw new Error('LOCAL_TEST_CONTROLS_DISABLED');
  }
}

export async function POST(req: NextRequest) {
  try {
    assertLoopbackRequest(req);
    const runtime = getVidaTradeRuntime();
    assertLocalRpcUrl(runtime.transport.rpcUrl);

    const body = (await req.json()) as {
      action: 'onboard' | 'faucet' | 'time_travel_cooldown';
      userAddress?: string;
      seedMainnetUsdcAtomic?: string;
      seedFakeUsdcAtomic?: string;
      slots?: string;
    };

    if (body.action === 'time_travel_cooldown') {
      const slots = body.slots ? BigInt(body.slots) : undefined;
      const res = await runtime.advanceLocalCooldownSlots(slots);
      return NextResponse.json(res);
    }

    if (!body.userAddress) {
      return NextResponse.json({ error: 'userAddress required' }, { status: 400 });
    }

    if (body.action === 'onboard') {
      const res = await runtime.onboardWalletAndOptionalTestFaucet({
        userAddress: body.userAddress,
        seedFixtureBalances: false,
      });
      return NextResponse.json(res);
    }

    if (body.action === 'faucet') {
      const res = await runtime.onboardWalletAndOptionalTestFaucet({
        userAddress: body.userAddress,
        seedFixtureBalances: true,
        seedMainnetUsdcAtomic: body.seedMainnetUsdcAtomic
          ? BigInt(body.seedMainnetUsdcAtomic)
          : 25_000_000n,
        seedFakeUsdcAtomic: body.seedFakeUsdcAtomic
          ? BigInt(body.seedFakeUsdcAtomic)
          : 50_000_000n,
      });
      return NextResponse.json(res);
    }

    return NextResponse.json({ error: 'Unknown local-setup action' }, { status: 400 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Local setup failed';
    const status = msg.includes('FORBIDDEN') || msg.includes('SAFETY_BLOCK') ? 403 : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}
