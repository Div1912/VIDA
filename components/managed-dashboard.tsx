'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Lock, PauseCircle, PlayCircle, RefreshCw, ShieldAlert, ShieldCheck, Unlock, Wallet } from 'lucide-react';
import { Badge, Button, Card, CardContent, CardHeader, Input } from './ui/primitives';

interface ManagedStatePayload {
  trustModel: {
    custodyModel: string;
    poolOrShareTokens: boolean;
    programId: string;
    programUpgradeAuthority: string;
    venueOnboardingAuthority: string;
    tradeAuthorityVsWithdrawalAuthority: string;
    revocationBehaviorNote: string;
    controls: Array<{
      id: string;
      control: string;
      layer: 'PROGRAM_ENFORCED' | 'VENUE_ENFORCED' | 'SERVICE_ONLY';
      summary: string;
      offChainComponent: string;
      securityNote: string;
    }>;
  };
  account: {
    ownerAddress: string;
    programId: string;
    accountConfigPda: string;
    custodyPda: string;
    custodyTraderAccount: string;
    mandateMode: 'MANUAL' | 'SUGGEST' | 'DELEGATED';
    keeperAddress: string;
    delegationExpiresAtSec: string;
    paused: boolean;
    policyVersion: number;
    accountRevision: number;
    nextAuthNonce: string;
    maxNotionalQuoteAtomic: string;
    maxSlippageBps: number;
    minExpectedCarryHurdleAtomic: string;
    ownerDepositedUsdcAtomic: string;
    ownerDepositedFakeUsdcAtomic: string;
    withdrawnToOwnerUsdcAtomic: string;
    withdrawnToOwnerFakeUsdcAtomic: string;
    externalCollateralDeltaAtomic: string;
    custodyUsdcAtomic: string;
    custodyWsolLamports: string;
    custodyFakeUsdcAtomic: string;
    phoenixCollateralAtomic: string;
    phoenixSignedBaseLots: string;
    realizedNetPnlUsdcAtomic: string;
    fundingStatus: string;
    reconciliationStatus: string;
    authorityHealth: string;
  } | null;
  performance: {
    ownerDepositedUsdcAtomic: string;
    ownerDepositedFakeUsdcAtomic: string;
    withdrawnToOwnerUsdcAtomic: string;
    withdrawnToOwnerFakeUsdcAtomic: string;
    externalCollateralExcludedAtomic: string;
    realizedNetPnlUsdcAtomic: string;
    fundingStatus: string;
  } | null;
  evaluation: {
    action: string;
    reasonCode: string;
    summary: string;
    expectedGrossCarryUsdcAtomic: string;
    estimatedCostsUsdcAtomic: string;
    expectedNetCarryUsdcAtomic: string;
  } | null;
  operations: Array<{
    operationId: string;
    actionKind: string;
    status: string;
    actorRole: string;
    authNonceUsed: string | null;
    reason: string;
    txSignature: string | null;
  }>;
  withdrawals: Array<{
    withdrawalId: string;
    stage: string;
    requestedUsdcAtomic: string;
    requestedFakeUsdcAtomic: string;
    cooldownReadySlot: string | null;
    ownerPayoutSignature: string | null;
    statusReason: string;
  }>;
  events: Array<{
    eventId: string;
    kind: string;
    summary: string;
    excludedFromPnl: boolean;
  }>;
}

function fmtUsdc(atomic?: string | null): string {
  if (!atomic) return '0.00';
  return (Number(atomic) / 1e6).toFixed(2);
}

export function ManagedDashboard(props: {
  connectedAddress: string | null;
  authAuthenticated: boolean;
}) {
  const [state, setState] = useState<ManagedStatePayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [depositUsdc, setDepositUsdc] = useState('15');
  const [depositFakeUsdc, setDepositFakeUsdc] = useState('15');
  const [mandateMaxUsd, setMandateMaxUsd] = useState('25');
  const [mandateSlippageBps, setMandateSlippageBps] = useState('150');
  const [keeperInput, setKeeperInput] = useState('');

  const refresh = useCallback(async () => {
    try {
      const qs =
        props.connectedAddress && props.authAuthenticated
          ? `?wallet=${encodeURIComponent(props.connectedAddress)}`
          : '';
      const res = await fetch(`/api/managed/state${qs}`, { cache: 'no-store' });
      const data = (await res.json()) as ManagedStatePayload;
      if (res.ok) {
        setState(data);
        if (data.account?.keeperAddress && !keeperInput) {
          setKeeperInput(data.account.keeperAddress);
        }
      }
    } catch {
      // keep existing state on transient offline poll
    }
  }, [props.connectedAddress, props.authAuthenticated, keeperInput]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const postAction = async (url: string, body: Record<string, unknown>, label: string) => {
    setLoading(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = (await res.json()) as { error?: string; code?: string };
      if (!res.ok) {
        throw new Error(`${json.code ?? res.status}: ${json.error ?? 'Request failed'}`);
      }
      setStatusMsg(`${label} completed.`);
      await refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Managed action failed');
    } finally {
      setLoading(false);
    }
  };

  const acct = state?.account;

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-amber-500/30 bg-amber-950/20 px-4 py-3 text-xs text-amber-200 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <span className="font-semibold">MANAGED CUSTODY BOUNDARY:</span> Individual non-pooled per-owner{' '}
          <code>AccountConfig</code> + <code>Custody PDA</code>. Program enforces owner-only external withdrawal,
          pause, revocation & CPI allowlists on Surfpool; deployed Devnet/mainnet remain <strong>BLOCKED</strong>.
        </div>
        <Button variant="outline" size="sm" onClick={() => void refresh()} disabled={loading}>
          <RefreshCw className="w-3.5 h-3.5 mr-1" /> Refresh Managed
        </Button>
      </div>

      {statusMsg && (
        <div className="rounded-md border border-emerald-500/40 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-200">
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-md border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}

      {!props.authAuthenticated || !props.connectedAddress ? (
        <Card>
          <CardHeader className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Managed Account Setup &amp; Mandate
            </h2>
            <Badge tone="warning">Wallet challenge session required</Badge>
          </CardHeader>
          <CardContent className="text-sm text-zinc-400">
            Connect and authenticate your Solana wallet on the Wallet tab first to inspect or operate your personal{' '}
            <code>Custody PDA</code> account.
          </CardContent>
        </Card>
      ) : !acct ? (
        <Card>
          <CardHeader className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Create Personal Non-Pooled Managed Account
            </h2>
            <Badge tone="info">Isolated Custody PDA</Badge>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-zinc-300">
            <p className="text-xs text-zinc-400">
              No pooled share tokens exist. External withdrawals (`OwnerWithdrawSpl`) accept only your owner wallet
              signature and owner ATAs.
            </p>
            <Button
              onClick={() =>
                void postAction(
                  '/api/managed/account',
                  {
                    action: 'CREATE_ACCOUNT',
                    mandateMode: 'MANUAL',
                    maxNotionalQuoteAtomic: '25000000',
                    maxSlippageBps: 150,
                  },
                  'Initialize personal Managed PDA account',
                )
              }
              disabled={loading}
            >
              <Wallet className="w-4 h-4 mr-1.5" /> Initialize Managed Account ({props.connectedAddress.slice(0, 6)}...)
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card>
            <CardHeader className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Managed Account &amp; Capital Attribution
              </h2>
              <Badge tone={acct.authorityHealth === 'ACTIVE' ? 'success' : 'warning'}>
                {acct.custodyPda.slice(0, 8)}... · {acct.authorityHealth}
              </Badge>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded border border-zinc-800 bg-zinc-950/60 p-2">
                  <div className="text-zinc-400">Owner Deposited (USDC / fakeUsdc)</div>
                  <div className="font-mono text-zinc-100 mt-0.5">
                    ${fmtUsdc(acct.ownerDepositedUsdcAtomic)} / ${fmtUsdc(acct.ownerDepositedFakeUsdcAtomic)}
                  </div>
                </div>
                <div className="rounded border border-zinc-800 bg-zinc-950/60 p-2">
                  <div className="text-zinc-400">Custody Balances (USDC / fakeUsdc)</div>
                  <div className="font-mono text-zinc-100 mt-0.5">
                    ${fmtUsdc(acct.custodyUsdcAtomic)} / ${fmtUsdc(acct.custodyFakeUsdcAtomic)}
                  </div>
                </div>
                <div className="rounded border border-zinc-800 bg-zinc-950/60 p-2">
                  <div className="text-zinc-400">Phoenix Collateral / Open Lots</div>
                  <div className="font-mono text-zinc-100 mt-0.5">
                    ${fmtUsdc(acct.phoenixCollateralAtomic)} / {acct.phoenixSignedBaseLots} lots
                  </div>
                </div>
                <div className="rounded border border-zinc-800 bg-zinc-950/60 p-2">
                  <div className="text-zinc-400">Capital-Adjusted Net PnL (Excl. Deposits/Ext)</div>
                  <div className="font-mono text-zinc-100 mt-0.5">
                    ${fmtUsdc(state?.performance?.realizedNetPnlUsdcAtomic)} ({acct.fundingStatus})
                  </div>
                </div>
              </div>

              {BigInt(acct.externalCollateralDeltaAtomic) !== 0n && (
                <div className="rounded border border-amber-500/40 bg-amber-950/20 p-2 text-amber-200">
                  External out-of-band inflow excluded from Net PnL: $
                  {fmtUsdc(acct.externalCollateralDeltaAtomic)} ({acct.reconciliationStatus})
                </div>
              )}

              <div className="grid grid-cols-2 gap-2 pt-1">
                <div>
                  <label className="text-zinc-400 block mb-1">Record USDC Deposit</label>
                  <Input value={depositUsdc} onChange={(e) => setDepositUsdc(e.target.value)} />
                </div>
                <div>
                  <label className="text-zinc-400 block mb-1">Record fakeUsdc Deposit</label>
                  <Input value={depositFakeUsdc} onChange={(e) => setDepositFakeUsdc(e.target.value)} />
                </div>
              </div>
              <Button
                size="sm"
                onClick={() =>
                  void postAction(
                    '/api/managed/account',
                    {
                      action: 'RECORD_DEPOSIT',
                      usdcAtomic: String(Math.round(Number(depositUsdc || '0') * 1e6)),
                      fakeUsdcAtomic: String(Math.round(Number(depositFakeUsdc || '0') * 1e6)),
                    },
                    'Owner deposit attribution',
                  )
                }
                disabled={loading}
              >
                Attribute Owner Deposit to Custody PDA
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Mandate, Authority &amp; Unilateral Owner Override
              </h2>
              <Badge tone="info">
                {acct.mandateMode} · v{acct.policyVersion} · rev {acct.accountRevision}
              </Badge>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-zinc-400 block mb-1">Max Notional (USDC)</label>
                  <Input value={mandateMaxUsd} onChange={(e) => setMandateMaxUsd(e.target.value)} />
                </div>
                <div>
                  <label className="text-zinc-400 block mb-1">Max Slippage (bps)</label>
                  <Input value={mandateSlippageBps} onChange={(e) => setMandateSlippageBps(e.target.value)} />
                </div>
              </div>
              <div>
                <label className="text-zinc-400 block mb-1">Keeper Delegate Pubkey</label>
                <Input value={keeperInput} onChange={(e) => setKeeperInput(e.target.value)} />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  onClick={() =>
                    void postAction(
                      '/api/managed/account',
                      {
                        action: 'UPDATE_MANDATE',
                        mandateMode: 'DELEGATED',
                        keeperAddress: keeperInput || props.connectedAddress,
                        delegationExpiresAtSec: String(Math.floor(Date.now() / 1000) + 86400),
                        maxNotionalQuoteAtomic: String(Math.round(Number(mandateMaxUsd || '25') * 1e6)),
                        maxSlippageBps: Number(mandateSlippageBps || '150'),
                      },
                      'Update DELEGATED mandate',
                    )
                  }
                  disabled={loading}
                >
                  <ShieldCheck className="w-3.5 h-3.5 mr-1" /> Authorize DELEGATED Mandate
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    void postAction(
                      '/api/managed/account',
                      { action: acct.paused ? 'UNPAUSE' : 'PAUSE' },
                      acct.paused ? 'Owner Unpause' : 'Owner Pause',
                    )
                  }
                  disabled={loading}
                >
                  {acct.paused ? (
                    <>
                      <PlayCircle className="w-3.5 h-3.5 mr-1" /> Resume After Review
                    </>
                  ) : (
                    <>
                      <PauseCircle className="w-3.5 h-3.5 mr-1" /> Pause Keeper
                    </>
                  )}
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() =>
                    void postAction(
                      '/api/managed/account',
                      { action: 'REVOKE_KEEPER' },
                      'Revoke Keeper Delegation',
                    )
                  }
                  disabled={loading}
                >
                  <Lock className="w-3.5 h-3.5 mr-1" /> Revoke Keeper
                </Button>
              </div>
              <p className="text-[11px] text-zinc-400">
                {state?.trustModel.revocationBehaviorNote}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Cost-Aware Keeper Evaluation &amp; Activity
              </h2>
              <Badge tone="info">
                {state?.evaluation ? `${state.evaluation.action} (${state.evaluation.reasonCode})` : 'Idle'}
              </Badge>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              {state?.evaluation && (
                <div className="rounded border border-zinc-800 bg-zinc-950/70 p-2.5 space-y-1">
                  <div className="flex items-center justify-between">
                    <Badge tone={state.evaluation.action.startsWith('BLOCKED') ? 'danger' : 'info'}>
                      {state.evaluation.action}
                    </Badge>
                    <span className="font-mono text-zinc-300">
                      Net Carry Est: ${fmtUsdc(state.evaluation.expectedNetCarryUsdcAtomic)}
                    </span>
                  </div>
                  <div className="text-zinc-400">{state.evaluation.summary}</div>
                </div>
              )}
              <Button
                size="sm"
                onClick={() =>
                  void postAction(
                    '/api/managed/keeper',
                    { action: 'EVALUATE_AND_PREPARE' },
                    'Keeper evaluation cycle',
                  )
                }
                disabled={loading}
              >
                Run Cost-Aware Keeper Step
              </Button>
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {(state?.events ?? []).slice(0, 6).map((ev) => (
                  <div key={ev.eventId} className="rounded border border-zinc-800/80 px-2 py-1.5 text-[11px]">
                    <span className="font-mono text-zinc-300">{ev.kind}</span> —{' '}
                    <span className="text-zinc-400">{ev.summary}</span>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Multi-Stage Managed Withdrawal &amp; Recovery
              </h2>
              <Badge tone="neutral">CUSTODY → OWNER_PAYOUT</Badge>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <Button
                size="sm"
                onClick={() =>
                  void postAction(
                    '/api/managed/withdraw',
                    { action: 'REQUEST', destinationAta: props.connectedAddress, assetScope: 'FULL' },
                    'Request Managed Withdrawal',
                  )
                }
                disabled={loading}
              >
                <Unlock className="w-3.5 h-3.5 mr-1" /> Request Full Managed Withdrawal
              </Button>
              <div className="space-y-2 max-h-44 overflow-y-auto">
                {(state?.withdrawals ?? []).length === 0 ? (
                  <div className="text-zinc-500">No withdrawal requests yet.</div>
                ) : (
                  state!.withdrawals.map((w) => (
                    <div key={w.withdrawalId} className="rounded border border-zinc-800 bg-zinc-950/60 p-2 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-zinc-200">{w.withdrawalId}</span>
                        <Badge tone={w.stage === 'CONFIRMED_PAID' ? 'success' : 'warning'}>{w.stage}</Badge>
                      </div>
                      <div className="text-zinc-400">
                        Requested: ${fmtUsdc(w.requestedUsdcAtomic)} USDC / ${fmtUsdc(w.requestedFakeUsdcAtomic)}{' '}
                        fakeUsdc
                      </div>
                      <div className="text-[11px] text-zinc-400">{w.statusReason}</div>
                    </div>
                  ))
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {state?.trustModel && (
        <Card>
          <CardHeader className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Permissions &amp; Enforcement Boundary Table
            </h2>
            <span className="text-[11px] text-slate-400">
              Upgrade Trust: {state.trustModel.programUpgradeAuthority}
            </span>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {state.trustModel.controls.map((c) => (
                <div key={c.id} className="rounded border border-zinc-800 bg-zinc-950/60 p-2.5 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-zinc-200">{c.control}</span>
                    <Badge
                      tone={
                        c.layer === 'PROGRAM_ENFORCED'
                          ? 'success'
                          : c.layer === 'VENUE_ENFORCED'
                            ? 'info'
                            : 'warning'
                      }
                    >
                      {c.layer}
                    </Badge>
                  </div>
                  <div className="text-zinc-400">{c.summary}</div>
                  <div className="text-[11px] text-zinc-500">
                    <ShieldAlert className="w-3 h-3 inline mr-1" />
                    {c.securityNote}
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
