'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw, ShieldAlert } from 'lucide-react';
import { Badge, Button, Card, CardContent, CardHeader, Input } from './ui/primitives';

interface HlMarketSnap {
  environment: string;
  endpointUrl: string;
  observedAtMs: number;
  coin: string;
  szDecimals: number;
  maxLeverage: number;
  fundingCadence: string;
  hourlyFundingDecimal: string;
  hourlyFundingBps: number;
  linearEightHourEquivalentBps: number;
  simpleAnnualizedPct: number;
  negativeFundingWarning: boolean;
  oraclePxUsd: number;
  markPxUsd: number;
  midPxUsd: number | null;
  openInterestBase: number;
  dayNotionalVolumeUsd: number;
  executionCapability: string;
  managedCapability: string;
  bridgeCapability: string;
  error?: string;
}

interface HlParityResponse {
  testnet: HlMarketSnap;
  mainnetReadonly: HlMarketSnap;
  venueComparison: {
    hyperliquidFundingCadence: string;
    phoenixFundingCadence: string;
    hyperliquidMinOrderNotionalUsd: number;
    hyperliquidWithdrawalModel: string;
    phoenixWithdrawalModel: string;
    authorityModel: string;
  };
}

export function HyperliquidParityPanel() {
  const [data, setData] = useState<HlParityResponse | null>(null);
  const [notionalUsd, setNotionalUsd] = useState('25');
  const [planResult, setPlanResult] = useState<Record<string, unknown> | null>(null);
  const [blockError, setBlockError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadInfo = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/hyperliquid', { cache: 'no-store' });
      const json = (await res.json()) as HlParityResponse;
      if (res.ok) setData(json);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  const runAction = async (
    action: 'PLAN_CROSS_CHAIN' | 'SUBMIT_ORDER' | 'APPROVE_AGENT_MANAGED' | 'BRIDGE_TRANSFER',
  ) => {
    setLoading(true);
    setBlockError(null);
    try {
      const res = await fetch('/api/hyperliquid', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          notionalUsdcAtomic: String(Math.round(Number(notionalUsd || '25') * 1e6)),
          maxSlippageBps: 150,
          env: 'testnet',
        }),
      });
      const json = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        setBlockError(`${String(json.code ?? res.status)}: ${String(json.error ?? 'Blocked')}`);
        return;
      }
      setPlanResult(json);
    } catch (err) {
      setBlockError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-amber-500/30 bg-amber-950/20 px-4 py-3 text-xs text-amber-200 flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="font-semibold">HYPERLIQUID PARITY BOUNDARY:</span> Live <code>/info</code> market &amp;
          funding feeds are verified read-only. Order submission, EVM Managed <code>approveAgent</code>, and Arbitrum
          bridging remain <strong>BLOCKED</strong> (no EIP-712 EVM signer or funded Testnet account).
        </div>
        <Button size="sm" variant="outline" onClick={() => void loadInfo()} disabled={loading}>
          <RefreshCw className="w-3.5 h-3.5 mr-1" /> Refresh /info
        </Button>
      </div>

      {blockError && (
        <div className="rounded-md border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-200 flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 shrink-0" />
          <span>{blockError}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {[
          { label: 'Hyperliquid Testnet (/info Live)', snap: data?.testnet },
          { label: 'Hyperliquid Mainnet Read-Only (/info Live)', snap: data?.mainnetReadonly },
        ].map(({ label, snap }) => (
          <Card key={label}>
            <CardHeader className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">{label}</h2>
              <Badge tone={snap?.error ? 'danger' : 'success'}>{snap?.error ? 'UNREACHABLE' : 'READ_ONLY_LIVE'}</Badge>
            </CardHeader>
            <CardContent className="text-xs space-y-2">
              {snap?.error ? (
                <div className="text-rose-300">{snap.error}</div>
              ) : snap ? (
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded border border-zinc-800 bg-zinc-950/60 p-2">
                    <div className="text-zinc-400">Mark / Oracle USD</div>
                    <div className="font-mono text-zinc-100 mt-0.5">
                      ${snap.markPxUsd?.toFixed(4)} / ${snap.oraclePxUsd?.toFixed(4)}
                    </div>
                  </div>
                  <div className="rounded border border-zinc-800 bg-zinc-950/60 p-2">
                    <div className="text-zinc-400">1h Funding (Hourly / Simple APR)</div>
                    <div
                      className={`font-mono mt-0.5 ${snap.negativeFundingWarning ? 'text-amber-300' : 'text-emerald-300'}`}
                    >
                      {snap.hourlyFundingBps} bps/h ({snap.simpleAnnualizedPct}% simple APR)
                    </div>
                  </div>
                  <div className="rounded border border-zinc-800 bg-zinc-950/60 p-2">
                    <div className="text-zinc-400">Lot &amp; Leverage Bounds</div>
                    <div className="font-mono text-zinc-100 mt-0.5">
                      szDecimals={snap.szDecimals} · max {snap.maxLeverage}x · min $10
                    </div>
                  </div>
                  <div className="rounded border border-zinc-800 bg-zinc-950/60 p-2">
                    <div className="text-zinc-400">24h Notional Volume</div>
                    <div className="font-mono text-zinc-100 mt-0.5">
                      ${Math.round(snap.dayNotionalVolumeUsd).toLocaleString()}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="text-zinc-500">Loading Hyperliquid metadata...</div>
              )}
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader className="flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Cross-Chain Composite Planner (Solana Spot + Hyperliquid Short — Strictly Non-Atomic)
          </h2>
          <Badge tone="warning">NO CROSS-CHAIN ATOMICITY</Badge>
        </CardHeader>
        <CardContent className="space-y-3 text-xs">
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-48">
              <label className="text-zinc-400 block mb-1">Pair Notional (USDC, min $10)</label>
              <Input value={notionalUsd} onChange={(e) => setNotionalUsd(e.target.value)} />
            </div>
            <Button size="sm" onClick={() => void runAction('PLAN_CROSS_CHAIN')} disabled={loading}>
              Plan Separate Cross-Chain Legs
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void runAction('SUBMIT_ORDER')}
              disabled={loading}
            >
              Attempt HL Execution (Blocked Test)
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void runAction('APPROVE_AGENT_MANAGED')}
              disabled={loading}
            >
              Attempt HL Managed Agent (Blocked Test)
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void runAction('BRIDGE_TRANSFER')}
              disabled={loading}
            >
              Attempt Arbitrum Bridge (Blocked Test)
            </Button>
          </div>

          {data?.venueComparison && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] text-zinc-400 border-t border-zinc-800 pt-3">
              <div>
                <strong className="text-zinc-200">Funding Cadence:</strong>{' '}
                {data.venueComparison.hyperliquidFundingCadence} vs {data.venueComparison.phoenixFundingCadence}
              </div>
              <div>
                <strong className="text-zinc-200">Withdrawal Semantics:</strong>{' '}
                {data.venueComparison.hyperliquidWithdrawalModel}
              </div>
              <div className="md:col-span-2">
                <strong className="text-zinc-200">Authority Difference:</strong>{' '}
                {data.venueComparison.authorityModel}
              </div>
            </div>
          )}

          {planResult && (
            <div className="rounded border border-zinc-800 bg-zinc-950/70 p-3 text-[11px] space-y-1">
              <div className="flex items-center gap-1.5 text-amber-300 font-semibold">
                <AlertTriangle className="w-3.5 h-3.5" /> Cross-Chain Separation &amp; Recovery Plan
              </div>
              <pre className="overflow-x-auto text-zinc-300 font-mono text-[10px] leading-relaxed">
                {JSON.stringify(planResult.plan, null, 2)}
              </pre>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
