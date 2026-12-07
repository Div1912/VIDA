'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Lock, PauseCircle, PlayCircle, RefreshCw, ShieldAlert, ShieldCheck, Unlock, Wallet } from 'lucide-react';
import { Badge, Button, Card, CardContent, CardHeader, Input } from './ui/primitives';

interface ManagedStatePayload {
  programId: string | null;
  localTestKeeperAddress?: string;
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
    custodyWsolMarkValueUsdcAtomic: string;
    custodyFakeUsdcAtomic: string;
    phoenixCollateralAtomic: string;
    phoenixSignedBaseLots: string;
    realizedPerpPnlUsdcAtomic: string;
    settledFundingUsdcAtomic: string | null;
    feesPaidLamports: string;
    realizedNetPnlUsdcAtomic: string;
    fundingStatus: string;
    reconciliationStatus: string;
    authorityHealth: string;
    onChainInitialized: boolean;
  } | null;
  performance: {
    ownerDepositedUsdcAtomic: string;
    ownerDepositedFakeUsdcAtomic: string;
    withdrawnToOwnerUsdcAtomic: string;
    withdrawnToOwnerFakeUsdcAtomic: string;
    externalCollateralExcludedAtomic: string;
    currentCustodyWsolMarkValueUsdcAtomic: string;
    spotNetPnlUsdcAtomic: string;
    realizedPerpPnlUsdcAtomic: string;
    settledFundingUsdcAtomic: string | null;
    feesPaidLamports: string;
    realizedNetPnlUsdcAtomic: string;
    fundingStatus: string;
  } | null;
  evaluation: {
    action: string;
    reasonCode: string;
    summary: string;
    fundingRateStatus: string;
    expectedGrossCarryUsdcAtomic: string | null;
    estimatedTotalCostsUsdcAtomic: string;
    expectedNetCarryUsdcAtomic: string | null;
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
  signUnsignedTx: (unsignedTxBase64: string) => Promise<string>;
  onChainMutated?: () => Promise<void>;
}) {
  const [state, setState] = useState<ManagedStatePayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [depositUsdc, setDepositUsdc] = useState('10');
  const [depositFakeUsdc, setDepositFakeUsdc] = useState('10');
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
        if (!keeperInput) {
          setKeeperInput(
            data.account?.keeperAddress || data.localTestKeeperAddress || '',
          );
        }
      }
    } catch {
      // ignore transient poll failure
    }
  }, [props.connectedAddress, props.authAuthenticated, keeperInput]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const signAndSubmitManagedTx = async (
    endpoint: '/api/managed/account' | '/api/managed/withdraw',
    prepareBody: Record<string, unknown>,
    submitAction: string,
    label: string,
  ) => {
    setLoading(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const prepRes = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(prepareBody),
      });
      const prepJson = (await prepRes.json()) as {
        txId?: string;
        unsignedTxBase64?: string;
        error?: string;
        code?: string;
      };
      if (!prepRes.ok || !prepJson.txId || !prepJson.unsignedTxBase64) {
        throw new Error(`${prepJson.code ?? prepRes.status}: ${prepJson.error ?? 'Prepare failed'}`);
      }

      const signedTxBase64 = await props.signUnsignedTx(prepJson.unsignedTxBase64);
      const subRes = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: submitAction,
          txId: prepJson.txId,
          signedTxBase64,
        }),
      });
      const subJson = (await subRes.json()) as {
        signature?: string;
        error?: string;
        code?: string;
      };
      if (!subRes.ok) {
        throw new Error(`${subJson.code ?? subRes.status}: ${subJson.error ?? 'Submit failed'}`);
      }
      setStatusMsg(`${label} confirmed on-chain (${subJson.signature?.slice(0, 12) ?? ''}...).`);
      await refresh();
      if (props.onChainMutated) await props.onChainMutated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'On-chain Managed transaction failed');
    } finally {
      setLoading(false);
    }
  };

  const postSimpleAction = async (url: string, body: Record<string, unknown>, label: string) => {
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
      if (props.onChainMutated) await props.onChainMutated();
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
          <span className="font-semibold">ON-CHAIN MANAGED CUSTODY (SURFPOOL SBF):</span> All deposits, mandates,
          pauses, revocations, recovery unwinds, keeper trades &amp; payouts sign and settle against{' '}
          <code>{state?.programId ?? 'UNDEPLOYED'}</code>. Public Devnet/Mainnet remain <strong>BLOCKED</strong>.
        </div>
        <Button variant="outline" size="sm" onClick={() => void refresh()} disabled={loading}>
          <RefreshCw className="w-3.5 h-3.5 mr-1" /> Sync Chain
        </Button>
      </div>

      {statusMsg && (
        <div
          data-testid="managed-status-banner"
          className="rounded-md border border-emerald-500/40 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-200"
        >
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div
          data-testid="managed-error-banner"
          className="rounded-md border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-200"
        >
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
            Connect and authenticate your Solana wallet on the Wallet tab first to initialize or manage your on-chain{' '}
            <code>Custody PDA</code>.
          </CardContent>
        </Card>
      ) : !acct ? (
        <Card>
          <CardHeader className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Initialize On-Chain Non-Pooled Managed Account
            </h2>
            <Badge tone="info">Per-Owner PDA</Badge>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-zinc-300">
            <p className="text-xs text-zinc-400">
              Prepares &amp; signs <code>InitializeAccount</code> on <code>vida_managed</code> with your wallet as{' '}
              <code>owner</code>, deriving distinct <code>AccountConfig</code> and <code>Custody PDA</code> addresses
              and registering Phoenix Trader authority on local Surfpool.
            </p>
            <Button
              data-testid="btn-managed-init"
              onClick={() =>
                void signAndSubmitManagedTx(
                  '/api/managed/account',
                  {
                    action: 'PREPARE_TX',
                    txAction: 'INIT_ACCOUNT',
                    mandateMode: 'MANUAL',
                    keeperAddress: keeperInput || state?.localTestKeeperAddress,
                    maxNotionalQuoteAtomic: '25000000',
                    maxSlippageBps: 150,
                  },
                  'SUBMIT_SIGNED_TX',
                  'On-chain InitializeAccount',
                )
              }
              disabled={loading}
            >
              <Wallet className="w-4 h-4 mr-1.5" /> Sign &amp; Initialize On-Chain PDA ({props.connectedAddress.slice(0, 6)}...)
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card>
            <CardHeader className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Managed Custody &amp; Complete Economics
              </h2>
              <Badge
                data-testid="managed-authority-badge"
                tone={acct.authorityHealth === 'ACTIVE' ? 'success' : 'warning'}
              >
                {acct.custodyPda.slice(0, 8)}... · {acct.authorityHealth}
              </Badge>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded border border-zinc-800 bg-zinc-950/60 p-2">
                  <div className="text-zinc-400">Owner Deposited (USDC / fakeUsdc)</div>
                  <div className="font-mono text-zinc-100 mt-0.5" data-testid="managed-deposited">
                    ${fmtUsdc(acct.ownerDepositedUsdcAtomic)} / ${fmtUsdc(acct.ownerDepositedFakeUsdcAtomic)}
                  </div>
                </div>
                <div className="rounded border border-zinc-800 bg-zinc-950/60 p-2">
                  <div className="text-zinc-400">Custody Balances (USDC / WSOL Val / fake)</div>
                  <div className="font-mono text-zinc-100 mt-0.5">
                    ${fmtUsdc(acct.custodyUsdcAtomic)} / ${fmtUsdc(acct.custodyWsolMarkValueUsdcAtomic)} / $
                    {fmtUsdc(acct.custodyFakeUsdcAtomic)}
                  </div>
                </div>
                <div className="rounded border border-zinc-800 bg-zinc-950/60 p-2">
                  <div className="text-zinc-400">Phoenix Collateral / Open Lots</div>
                  <div className="font-mono text-zinc-100 mt-0.5">
                    ${fmtUsdc(acct.phoenixCollateralAtomic)} / {acct.phoenixSignedBaseLots} lots
                  </div>
                </div>
                <div className="rounded border border-zinc-800 bg-zinc-950/60 p-2">
                  <div className="text-zinc-400">Spot PnL / Perp PnL / Net ({acct.fundingStatus})</div>
                  <div className="font-mono text-zinc-100 mt-0.5">
                    ${fmtUsdc(state?.performance?.spotNetPnlUsdcAtomic)} / $
                    {fmtUsdc(state?.performance?.realizedPerpPnlUsdcAtomic)} / Net $
                    {fmtUsdc(state?.performance?.realizedNetPnlUsdcAtomic)}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <div>
                  <label className="text-zinc-400 block mb-1">Sign Deposit USDC</label>
                  <Input
                    data-testid="input-managed-dep-usdc"
                    value={depositUsdc}
                    onChange={(e) => setDepositUsdc(e.target.value)}
                  />
                </div>
                <div>
                  <label className="text-zinc-400 block mb-1">Sign Deposit fakeUsdc</label>
                  <Input
                    data-testid="input-managed-dep-fake"
                    value={depositFakeUsdc}
                    onChange={(e) => setDepositFakeUsdc(e.target.value)}
                  />
                </div>
              </div>
              <Button
                size="sm"
                data-testid="btn-managed-deposit"
                onClick={() =>
                  void signAndSubmitManagedTx(
                    '/api/managed/account',
                    {
                      action: 'PREPARE_TX',
                      txAction: 'OWNER_DEPOSIT_SPL',
                      usdcAtomic: String(Math.round(Number(depositUsdc || '0') * 1e6)),
                      fakeUsdcAtomic: String(Math.round(Number(depositFakeUsdc || '0') * 1e6)),
                    },
                    'SUBMIT_SIGNED_TX',
                    'OwnerDepositSpl',
                  )
                }
                disabled={loading}
              >
                Sign &amp; Execute OwnerDepositSpl
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Mandate, Authority &amp; Owner Recovery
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
                <label className="text-zinc-400 block mb-1">Delegated Keeper Pubkey</label>
                <Input value={keeperInput} onChange={(e) => setKeeperInput(e.target.value)} />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  data-testid="btn-managed-mandate"
                  onClick={() =>
                    void signAndSubmitManagedTx(
                      '/api/managed/account',
                      {
                        action: 'PREPARE_TX',
                        txAction: 'UPDATE_MANDATE',
                        mandateMode: 'DELEGATED',
                        keeperAddress: keeperInput || state?.localTestKeeperAddress,
                        delegationExpiresAtSec: String(Math.floor(Date.now() / 1000) + 86400),
                        maxNotionalQuoteAtomic: String(Math.round(Number(mandateMaxUsd || '25') * 1e6)),
                        maxSlippageBps: Number(mandateSlippageBps || '150'),
                      },
                      'SUBMIT_SIGNED_TX',
                      'On-chain UpdatePolicy + SetKeeper',
                    )
                  }
                  disabled={loading}
                >
                  <ShieldCheck className="w-3.5 h-3.5 mr-1" /> Sign Mandate
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  data-testid="btn-managed-pause"
                  onClick={() =>
                    void signAndSubmitManagedTx(
                      '/api/managed/account',
                      { action: 'PREPARE_TX', txAction: 'SET_PAUSED', paused: !acct.paused },
                      'SUBMIT_SIGNED_TX',
                      acct.paused ? 'Owner SetPaused(false)' : 'Owner SetPaused(true)',
                    )
                  }
                  disabled={loading}
                >
                  {acct.paused ? (
                    <>
                      <PlayCircle className="w-3.5 h-3.5 mr-1" /> Sign Unpause
                    </>
                  ) : (
                    <>
                      <PauseCircle className="w-3.5 h-3.5 mr-1" /> Sign Pause
                    </>
                  )}
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  data-testid="btn-managed-revoke"
                  onClick={() =>
                    void signAndSubmitManagedTx(
                      '/api/managed/account',
                      { action: 'PREPARE_TX', txAction: 'REVOKE_KEEPER' },
                      'SUBMIT_SIGNED_TX',
                      'Owner Revoke Keeper',
                    )
                  }
                  disabled={loading}
                >
                  <Lock className="w-3.5 h-3.5 mr-1" /> Sign Revoke
                </Button>
                <Button
                  size="sm"
                  variant="warning"
                  data-testid="btn-managed-recover"
                  onClick={() =>
                    void signAndSubmitManagedTx(
                      '/api/managed/account',
                      { action: 'PREPARE_TX', txAction: 'OWNER_RECOVERY_UNWIND' },
                      'SUBMIT_SIGNED_TX',
                      'Owner Unilateral Recovery',
                    )
                  }
                  disabled={loading}
                >
                  Unilateral Owner Recovery
                </Button>
              </div>
              <p className="text-[11px] text-zinc-400">{state?.trustModel.revocationBehaviorNote}</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Size-Aware Keeper Decision &amp; On-Chain Execution
              </h2>
              <Badge tone={state?.evaluation?.action.startsWith('BLOCKED') ? 'danger' : 'info'}>
                {state?.evaluation ? `${state.evaluation.action} (${state.evaluation.reasonCode})` : 'IDLE'}
              </Badge>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              {state?.evaluation && (
                <div className="rounded border border-zinc-800 bg-zinc-950/70 p-2.5 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-300">Est. Costs: ${fmtUsdc(state.evaluation.estimatedTotalCostsUsdcAtomic)}</span>
                    <span className="font-mono text-zinc-300">
                      Funding: {state.evaluation.fundingRateStatus}
                    </span>
                  </div>
                  <div className="text-zinc-400">{state.evaluation.summary}</div>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  data-testid="btn-managed-keeper-run"
                  onClick={() =>
                    void postSimpleAction(
                      '/api/managed/keeper',
                      { action: 'RUN_KEEPER_ONCHAIN' },
                      'On-chain Keeper Evaluation',
                    )
                  }
                  disabled={loading}
                >
                  Run On-Chain Keeper Cycle
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    void postSimpleAction(
                      '/api/managed/keeper',
                      { action: 'RECONCILE_INFLIGHT' },
                      'Independent Tx Reconciliation',
                    )
                  }
                  disabled={loading}
                >
                  Reconcile Unknown Keeper Txs
                </Button>
              </div>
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
                Multi-Stage Owner Withdrawal &amp; Verified Payout
              </h2>
              <Badge tone="neutral">CUMULATIVE RESERVATION</Badge>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <Button
                size="sm"
                data-testid="btn-managed-req-wd"
                onClick={() =>
                  void postSimpleAction(
                    '/api/managed/withdraw',
                    { action: 'REQUEST', destinationAta: props.connectedAddress, assetScope: 'FULL' },
                    'Reserve Withdrawal Entitlement',
                  )
                }
                disabled={loading}
              >
                <Unlock className="w-3.5 h-3.5 mr-1" /> Reserve Full Managed Withdrawal
              </Button>
              <div className="space-y-2 max-h-56 overflow-y-auto">
                {(state?.withdrawals ?? []).length === 0 ? (
                  <div className="text-zinc-500">No withdrawal requests yet.</div>
                ) : (
                  state!.withdrawals.map((w) => (
                    <div key={w.withdrawalId} className="rounded border border-zinc-800 bg-zinc-950/60 p-2 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-zinc-200">{w.withdrawalId}</span>
                        <Badge tone={w.stage === 'CONFIRMED_PAID' ? 'success' : 'warning'}>{w.stage}</Badge>
                      </div>
                      <div className="text-zinc-400">
                        Reserved: ${fmtUsdc(w.requestedUsdcAtomic)} USDC / ${fmtUsdc(w.requestedFakeUsdcAtomic)}{' '}
                        fakeUsdc
                      </div>
                      <div className="text-[11px] text-zinc-400">{w.statusReason}</div>
                      {w.stage !== 'CONFIRMED_PAID' && (
                        <div className="flex flex-wrap gap-2">
                          {(w.stage === 'COOLDOWN_WAIT' || w.stage === 'UNWINDING_POSITIONS') && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                void signAndSubmitManagedTx(
                                  '/api/managed/withdraw',
                                  { action: 'PREPARE_PHOENIX_TO_CUSTODY', withdrawalId: w.withdrawalId },
                                  'SUBMIT_SIGNED_TX',
                                  'ExecutePhoenixWithdrawToCustody',
                                )
                              }
                              disabled={loading}
                            >
                              Sign Phoenix → Custody PDA
                            </Button>
                          )}
                          <Button
                            size="sm"
                            data-testid={`btn-managed-payout-${w.withdrawalId}`}
                            onClick={() =>
                              void signAndSubmitManagedTx(
                                '/api/managed/withdraw',
                                { action: 'PREPARE_OWNER_WITHDRAW_SPL', withdrawalId: w.withdrawalId },
                                'SUBMIT_SIGNED_TX',
                                'OwnerWithdrawSpl Payout',
                              )
                            }
                            disabled={loading}
                          >
                            Sign Final OwnerWithdrawSpl Payout
                          </Button>
                        </div>
                      )}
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
