import { NextRequest, NextResponse } from 'next/server';
import {
  assertHyperliquidWriteBlocked,
  fetchHyperliquidAccountModeState,
  fetchHyperliquidSolSnapshot,
  HyperliquidExecutionBlockedError,
  planCrossChainSolanaSpotHyperliquidShort,
  type HyperliquidEnvironment,
} from '../../../src/adapters/hyperliquid.js';
import { serializeManagedJson } from '../../../src/managed/vida-managed-runtime.js';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const envParam = req.nextUrl.searchParams.get('env');
    const env: HyperliquidEnvironment =
      envParam === 'mainnet_readonly' ? 'mainnet_readonly' : 'testnet';
    const evmAddress = req.nextUrl.searchParams.get('evmAddress') || undefined;

    const [testnet, mainnetReadonly, accountMode] = await Promise.all([
      fetchHyperliquidSolSnapshot('testnet').catch((err) => ({
        error: err instanceof Error ? err.message : 'Testnet unreachable',
      })),
      fetchHyperliquidSolSnapshot('mainnet_readonly').catch((err) => ({
        error: err instanceof Error ? err.message : 'Mainnet read-only unreachable',
      })),
      evmAddress
        ? fetchHyperliquidAccountModeState(env, evmAddress).catch((err) => ({
            error: err instanceof Error ? err.message : 'Account lookup failed',
          }))
        : Promise.resolve(null),
    ]);

    return NextResponse.json(
      serializeManagedJson({
        environment: env,
        testnet,
        mainnetReadonly,
        accountMode,
        venueComparison: {
          hyperliquidFundingCadence: '1h continuous settlement (decimal hourly rate)',
          phoenixFundingCadence: 'UNAVAILABLE_IN_LOCAL_FIXTURE (surfpool fixture omits historical settlement)',
          hyperliquidMinOrderNotionalUsd: 10,
          hyperliquidWithdrawalModel: 'Native Arbitrum bridge withdraw + Hyperliquid account abstraction mode',
          phoenixWithdrawalModel: '150-slot venue cooldown + Ember canonical swap + owner ATA payout',
          authorityModel: 'Hyperliquid uses EIP-712 EVM secp256k1 accounts / extraAgents (Solana PDA cannot sign EVM)',
        },
      }),
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to query Hyperliquid /info' },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      action:
        | 'PLAN_CROSS_CHAIN'
        | 'SUBMIT_ORDER'
        | 'APPROVE_AGENT_MANAGED'
        | 'BRIDGE_TRANSFER';
      notionalUsdcAtomic?: string;
      maxSlippageBps?: number;
      env?: HyperliquidEnvironment;
    };

    if (body.action === 'SUBMIT_ORDER' || body.action === 'APPROVE_AGENT_MANAGED' || body.action === 'BRIDGE_TRANSFER') {
      assertHyperliquidWriteBlocked(body.action);
    }

    const snap = await fetchHyperliquidSolSnapshot(body.env ?? 'testnet');
    const plan = planCrossChainSolanaSpotHyperliquidShort({
      requestedNotionalUsdcAtomic: BigInt(body.notionalUsdcAtomic ?? '20000000'),
      markPxUsd: snap.markPxUsd,
      szDecimals: snap.szDecimals,
      maxSlippageBps: body.maxSlippageBps ?? 150,
    });
    return NextResponse.json(serializeManagedJson({ snapshot: snap, plan }));
  } catch (err) {
    if (err instanceof HyperliquidExecutionBlockedError) {
      return NextResponse.json(
        { error: err.message, code: err.code, status: 'BLOCKED' },
        { status: err.httpStatus },
      );
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Hyperliquid request failed' },
      { status: 500 },
    );
  }
}
