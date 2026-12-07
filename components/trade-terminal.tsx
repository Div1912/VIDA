'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownUp,
  CheckCircle2,
  Coins,
  ExternalLink,
  Layers,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Wallet,
} from 'lucide-react';
import { Badge, Button, Card, CardContent, CardHeader, Input } from './ui/primitives';
import { ManagedDashboard } from './managed-dashboard';
import { HyperliquidParityPanel } from './hyperliquid-parity-panel';
import {
  connectStandardWallet,
  disconnectStandardWallet,
  signMessageWithBrowserWallet,
  signUnsignedTxWithBrowserWallet,
  subscribeSolanaWallets,
  type ConnectedBrowserWallet,
  type DiscoveredSolanaWallet,
} from '../src/wallet/browser-wallet-standard.js';

type ScreenId =
  | 'wallet'
  | 'markets'
  | 'preview'
  | 'execute'
  | 'position'
  | 'withdraw'
  | 'activity';

interface DashboardState {
  environment: {
    mode: string;
    rpcUrl: string;
    capabilityStatus: string;
    deployedDevnetP0P2Status: string;
    notice: string;
    mints: { nativeSol: string; jupiterUsdc: string; phoenixFakeUsdc: string };
  };
  authSession?: {
    authenticated: boolean;
    address: string | null;
    expiresAtMs?: number;
  };
  currentSlot: string;
  phoenixMarket: {
    symbol: string;
    marketAddress: string;
    status: number;
    bestBidUsd: number | null;
    bestAskUsd: number | null;
    midUsd: number | null;
    bidDepthBaseLots: string;
    askDepthBaseLots: string;
    baseLotDecimals: number;
    lotSizeAtoms: string;
    defaultTakerFeeMicro: number;
    orderbookLastUpdateSlot: string;
    currentSlot: string;
    fundingStatus: string;
    observedAtMs: number;
  } | null;
  wallet: {
    address: string;
    solBalanceLamports: string;
    mainnetUsdcBalanceAtomic: string;
    reservedQuoteAtomic: string;
    authoritativeAccount: {
      ownerId: string;
      accountRevision: number;
      availableFreeQuoteAtomic: string;
      authorityState: string;
      automationState?: string;
      environment: string;
      policy: {
        policyVersion: number;
        maxNotionalQuoteAtomic: string;
        minExpectedFundingBps: string;
        maxSlippageBps: string;
      };
    };
    phoenixTrader: {
      authority: string;
      traderAccount: string;
      fakeUsdcAta: string;
      phoenixCollateralAta: string;
      isOnboarded: boolean;
      signedBaseLots: string;
      signedBaseAtoms: string;
      quoteLotCollateral: string;
      unresolvedOrderCount: number;
      fakeUsdcWalletBalance: string;
    };
  } | null;
  strategies: Array<{
    strategyId: string;
    enterOperationId: string;
    exitOperationId?: string;
    lifecycle: string;
    openingSpotUsdcAtomic: string;
    plannedPerpCollateralAtomic?: string;
    contributedPerpCollateralAtomic?: string;
    perpDepositFakeUsdcAtomic: string;
    unrelatedVenueCollateralBeforeAtomic?: string;
    externalCollateralNetDeltaAtomic?: string;
    externalChangeStatus?: string;
    externalChangeNote?: string;
    withdrawnStrategyCollateralAtomic?: string;
    attributableRemainingCollateralAtomic?: string;
    realizedPerpPnlAtomic?: string;
    attributedSpotAtoms: string;
    signedPerpBaseLots: string;
    signedPerpBaseAtoms: string;
    residualBaseAtoms: string;
    hedgePolicyState: string;
    marginPolicyState: string;
    venueCollateralBeforeAtomic: string;
    venueCollateralAfterAtomic: string;
    spotEntryUsdcDeltaAtomic: string;
    spotExitUsdcDeltaAtomic: string;
    spotFeesLamports: string;
    perpFeesLamports: string;
    fundingSettledAtomic: string | null;
    fundingCompleteness: string;
    userInstructionText: string;
    liveMonitoring?: {
      markPriceUsd: number | null;
      spotMarkValueUsd: number | null;
      perpAbsNotionalUsd: number | null;
      hedgeRatioBps: number;
      effectiveLeverageX: number | null;
      unrelatedVenueCollateralAtomic: string;
      externalCollateralNetDeltaAtomic?: string;
      attributableStrategyCollateralAtomic: string;
      marginStatusNote: string;
    };
  }>;
  operations: Array<{
    operationId: string;
    clientKey: string;
    strategyId?: string;
    operationType: string;
    lifecycle: string;
    txLifecycle: string;
    spotTxLifecycle: string;
    perpTxLifecycle: string;
    uiLabel: string;
    reservedQuoteAtomic: string;
    boundAmountAtomic?: string;
    targetCloseBaseLots?: string;
    failureClassification?: string;
    decisionHash: string;
    accountRevision: number;
    spotTxSignature?: string;
    perpTxSignature?: string;
    txSignature?: string;
    reconciledSpotAtoms?: string;
    reconciledPerpLots?: string;
    hasUnresolvedEffects: boolean;
    lastErrorCode?: string;
    permittedRecoveryActions: string[];
    receipts: Array<{
      leg: string;
      signature: string;
      slot: string;
      feeLamports: string;
      actualUsdcDeltaAtomic?: string;
      actualSolDeltaLamports?: string;
      reconciledPerpLots?: string;
      reconciledCollateralAtomic?: string;
    }>;
  }>;
  withdrawals: Array<{
    withdrawalId: string;
    operationId: string;
    strategyId?: string;
    destination: string;
    assetMint?: string;
    mode?: 'EXACT_NET' | 'ALL';
    requestedQuoteAtomic: string;
    deliveredQuoteAtomic: string;
    stage: string;
    cooldownUnlockSlot?: string;
    blockedReason?: string;
    payoutTxSignature?: string;
    projection: { stage: string; isPaid: boolean; outstandingQuoteAtomic: string };
    settlementBreakdown?: {
      openingSpotUsdcAtomic: string;
      plannedPerpCollateralAtomic?: string;
      openingPerpCollateralAtomic: string;
      unrelatedVenueCollateralAtomic?: string;
      attributableRemainingCollateralAtomic?: string;
      cumulativeWithdrawnStrategyCollateralAtomic?: string;
      openingAllocationNote: string;
      spotExitProceedsUsdcAtomic: string;
      spotNetUsdcPnlAtomic: string;
      perpCollateralBeforeAtomic: string;
      perpCollateralAfterAtomic: string;
      perpRealizedPnlAtomic: string;
      settledFundingAtomic: string | null;
      fundingCompleteness: string;
      valuationCompleteness: string;
      spotTxFeesLamports: string;
      perpTxFeesLamports: string;
      withdrawalTxFeesLamports: string;
      netRentLockedLamports: string;
      remainingSpotObligationAtoms: string;
      remainingPerpObligationLots: string;
      remainingWithdrawalObligationAtomic: string;
      deliveredOwnerPayoutAtomic: string;
      payoutAssetMint: string;
      payoutTxSignature?: string;
    };
  }>;
}

interface PreviewData {
  quoteId: string;
  expiresAtMs: number;
  spotInUsdcAtomic: string;
  expectedSpotOutSolLamports: string;
  sizedShortBaseLots: string;
  sizedShortBaseUnits: string;
  hedgedBaseAtoms: string;
  residualBaseAtoms: string;
  perpCollateralDepositFakeUsdcAtomic: string;
  slippageBps: string;
  capitalAllocation?: {
    spotUsdcAtomic: string;
    plannedPerpFakeUsdcAtomic: string;
    walletUsdcAvailableAtomic: string;
    walletFakeUsdcAvailableAtomic: string;
    walletSolBalanceLamports: string;
    requiredSolReserveLamports: string;
    hasSufficientSolReserve: boolean;
    hasActiveConflictingStrategy: boolean;
    activeConflictingStrategyId: string | null;
  };
  costAndFundingEstimates?: {
    estimatedNetworkFeeLamports: string;
    temporaryWsolAtaRentLamports: string;
    phoenixTakerFeeBps: number;
    impliedSpotPriceUsd: number | null;
    phoenixBestBidUsd: number | null;
    spotPerpBasisBps: number | null;
    settledFundingRateStatus: string;
    marginScheduleStatus: string;
  };
  fundingInputLabel: string;
  fundingCompleteness: string;
  projectionPreview: {
    status: 'ALLOW' | 'ABSTAIN' | 'BLOCKED';
    reasonCodes: string[];
    decisionHash: string;
    accountRevision: number;
    policyVersion: number;
  };
  riskDisclosure: string;
}

function fmtUnits(atomicStr: string | undefined, decimals: number, fixed = 4): string {
  if (!atomicStr) return '0';
  try {
    const n = BigInt(atomicStr);
    const neg = n < 0n;
    const abs = neg ? -n : n;
    const scale = 10n ** BigInt(decimals);
    const whole = abs / scale;
    const frac = (abs % scale).toString().padStart(decimals, '0').slice(0, fixed);
    return `${neg ? '-' : ''}${whole.toString()}.${frac}`;
  } catch {
    return atomicStr;
  }
}

function shortAddr(addr: string | undefined): string {
  if (!addr) return '—';
  if (addr.length <= 12) return addr;
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

const SCREENS: Array<{ id: ScreenId; label: string; icon: React.ReactNode }> = [
  { id: 'wallet', label: '1. Wallet & Env', icon: <Wallet className="h-3.5 w-3.5" /> },
  { id: 'markets', label: '2. Markets & Config', icon: <Terminal className="h-3.5 w-3.5" /> },
  { id: 'preview', label: '3. Preview & Risk', icon: <ArrowDownUp className="h-3.5 w-3.5" /> },
  { id: 'execute', label: '4. Entry & Signing', icon: <ShieldCheck className="h-3.5 w-3.5" /> },
  { id: 'position', label: '5. Position', icon: <Layers className="h-3.5 w-3.5" /> },
  { id: 'withdraw', label: '6. Close & Withdraw', icon: <Coins className="h-3.5 w-3.5" /> },
  { id: 'activity', label: '7. Activity & Recovery', icon: <Activity className="h-3.5 w-3.5" /> },
];

export default function TradeTerminal() {
  const [productMode, setProductMode] = useState<'TRADE' | 'MANAGED' | 'PARITY'>('TRADE');
  const [screen, setScreen] = useState<ScreenId>('wallet');
  const [discoveredWallets, setDiscoveredWallets] = useState<DiscoveredSolanaWallet[]>([]);
  const [connected, setConnected] = useState<ConnectedBrowserWallet | null>(null);
  const connectedRef = useRef<ConnectedBrowserWallet | null>(null);
  const authAddressRef = useRef<string | null>(null);
  const refreshSeqRef = useRef(0);
  const [dash, setDash] = useState<DashboardState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerInfo, setBannerInfo] = useState<string | null>(null);

  // Strategy config state
  const [spotUsdcInput, setSpotUsdcInput] = useState('5.00');
  const [perpDepositInput, setPerpDepositInput] = useState('15.00');
  const [slippageBps, setSlippageBps] = useState('100');
  const [scenarioFundingBps, setScenarioFundingBps] = useState('15');
  const [userInstruction, setUserInstruction] = useState('SOL spot-long / perp-short basis carry');
  const [userPaused, setUserPaused] = useState(false);

  // Flow state
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [activeEntryOpId, setActiveEntryOpId] = useState<string | null>(null);
  const [activeExitOpId, setActiveExitOpId] = useState<string | null>(null);
  const [withdrawOpId, setWithdrawOpId] = useState<string | null>(null);
  const [closeMode, setCloseMode] = useState<'FULL' | 'HALF'>('FULL');
  const [withdrawMode, setWithdrawMode] = useState<'ALL' | 'EXACT_NET'>('ALL');
  const [partialWithdrawInput, setPartialWithdrawInput] = useState('5.00');
  const [nowTick, setNowTick] = useState(() => Date.now());

  useEffect(() => {
    const t = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    return subscribeSolanaWallets((list) => {
      setDiscoveredWallets(list);
    });
  }, []);

  const refreshState = useCallback(async (walletAddr?: string) => {
    const seq = ++refreshSeqRef.current;
    const canQueryPrivate = Boolean(walletAddr && authAddressRef.current === walletAddr);
    const q = canQueryPrivate ? `?wallet=${encodeURIComponent(walletAddr!)}` : '';
    const res = await fetch(`/api/state${q}`, { cache: 'no-store' });
    const data = (await res.json()) as DashboardState & { error?: string };
    if (!res.ok) {
      throw new Error(data.error ?? 'Failed to fetch state');
    }
    if (data.authSession?.authenticated && data.authSession.address) {
      authAddressRef.current = data.authSession.address;
    } else if (data.authSession && !data.authSession.authenticated) {
      authAddressRef.current = null;
    }
    if (seq === refreshSeqRef.current) {
      setDash(data);
    }
    return data;
  }, []);

  useEffect(() => {
    refreshState(connected?.address).catch((e) =>
      setBannerError(e instanceof Error ? e.message : 'Unable to reach local server'),
    );
  }, [connected?.address, refreshState]);

  const spotAtomic = useMemo(() => {
    const parsed = Number(spotUsdcInput);
    if (!Number.isFinite(parsed) || parsed <= 0) return '0';
    return Math.round(parsed * 1_000_000).toString();
  }, [spotUsdcInput]);

  const depositAtomic = useMemo(() => {
    const parsed = Number(perpDepositInput);
    if (!Number.isFinite(parsed) || parsed <= 0) return '0';
    return Math.round(parsed * 1_000_000).toString();
  }, [perpDepositInput]);

  const activeStrategy = useMemo(() => {
    if (!dash?.strategies.length) return null;
    return (
      dash.strategies.find((s) => s.lifecycle !== 'CLOSED' && s.lifecycle !== 'ABORTED') ??
      dash.strategies[0]
    );
  }, [dash]);

  const activeEntryOp = useMemo(() => {
    if (!dash) return null;
    if (activeEntryOpId) {
      return dash.operations.find((o) => o.operationId === activeEntryOpId) ?? null;
    }
    return dash.operations.find((o) => o.operationType === 'ENTER_PAIR') ?? null;
  }, [dash, activeEntryOpId]);

  const activeExitOp = useMemo(() => {
    if (!dash) return null;
    if (activeExitOpId) {
      return dash.operations.find((o) => o.operationId === activeExitOpId) ?? null;
    }
    return dash.operations.find((o) => o.operationType === 'EXIT_PAIR') ?? null;
  }, [dash, activeExitOpId]);

  const activeWithdraw = useMemo(() => {
    if (!dash?.withdrawals.length) return null;
    if (activeStrategy) {
      const match = dash.withdrawals.find((w) => w.strategyId === activeStrategy.strategyId);
      if (match) return match;
    }
    return dash.withdrawals[0];
  }, [dash, activeStrategy]);

  const activeWithdrawOp = useMemo(() => {
    if (!dash) return null;
    if (withdrawOpId) {
      return dash.operations.find((o) => o.operationId === withdrawOpId) ?? null;
    }
    return (
      dash.operations.find(
        (o) => o.operationType === 'WITHDRAW' && o.lifecycle !== 'FAILED' && o.lifecycle !== 'CANCELED',
      ) ?? null
    );
  }, [dash, withdrawOpId]);

  const runTask = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setBannerError(null);
    setBannerInfo(null);
    try {
      await fn();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Action failed');
    } finally {
      await refreshState(connectedRef.current?.address).catch(() => {});
      setBusy(null);
    }
  };

  const authenticateConnectedWallet = async (c: ConnectedBrowserWallet) => {
    const chalRes = await fetch('/api/auth/challenge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: c.address }),
    });
    const chal = (await chalRes.json()) as {
      nonce?: string;
      message?: string;
      error?: string;
    };
    if (!chalRes.ok || !chal.nonce || !chal.message) {
      throw new Error(chal.error ?? 'Failed to issue wallet auth challenge');
    }

    const signed = await signMessageWithBrowserWallet({
      connected: c,
      message: chal.message,
    });
    const verRes = await fetch('/api/auth/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        address: c.address,
        nonce: chal.nonce,
        signatureBase64: signed.signatureBase64,
      }),
    });
    const ver = (await verRes.json()) as { authenticatedAddress?: string; error?: string };
    if (!verRes.ok || !ver.authenticatedAddress) {
      throw new Error(ver.error ?? 'Wallet ownership challenge verification failed');
    }
    authAddressRef.current = ver.authenticatedAddress;
  };

  const handleConnect = (w: DiscoveredSolanaWallet) =>
    runTask(`Connecting & authenticating ${w.name}`, async () => {
      const c = await connectStandardWallet(w.wallet);
      await authenticateConnectedWallet(c);
      connectedRef.current = c;
      setConnected(c);
      setBannerInfo(`Connected & signature-authenticated ${w.name}: ${c.address}`);
    });

  const handleDisconnect = () =>
    runTask('Disconnecting wallet', async () => {
      await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
      authAddressRef.current = null;
      if (connectedRef.current) await disconnectStandardWallet(connectedRef.current.wallet);
      connectedRef.current = null;
      setConnected(null);
      setPreview(null);
      setActiveEntryOpId(null);
      setActiveExitOpId(null);
      setWithdrawOpId(null);
    });

  const handleLocalOnboard = (withFaucet: boolean) =>
    runTask(withFaucet ? 'Funding local fixture balances' : 'Onboarding Phoenix Trader PDA', async () => {
      if (!connected) throw new Error('Connect a Wallet Standard wallet first');
      const res = await fetch('/api/local-setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: withFaucet ? 'faucet' : 'onboard',
          userAddress: connected.address,
          seedMainnetUsdcAtomic: '25000000',
          seedFakeUsdcAtomic: '50000000',
        }),
      });
      const json = (await res.json()) as { traderAccount?: string; error?: string };
      if (!res.ok) throw new Error(json.error ?? 'Local onboarding failed');
      setBannerInfo(
        withFaucet
          ? `Seeded local test balances (25 Jupiter USDC, 50 fakeUsdc, 2 SOL) & Trader ${json.traderAccount}`
          : `Onboarded Phoenix Trader PDA: ${json.traderAccount}`,
      );
    });

  const handlePreview = () =>
    runTask('Fetching Jupiter quote & evaluating policy', async () => {
      if (!connected) throw new Error('Connect wallet first');
      const res = await fetch('/api/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userAddress: connected.address,
          spotUsdcAtomic: spotAtomic,
          perpCollateralFakeUsdcAtomic: depositAtomic,
          slippageBps,
          scenarioFundingBps,
          userInstructionText: userInstruction,
          userPaused,
        }),
      });
      const data = (await res.json()) as PreviewData & { error?: string };
      if (!res.ok) throw new Error(data.error ?? 'Preview request failed');
      setPreview(data);
      setScreen('preview');
      setBannerInfo(
        `Preview evaluated: ${data.projectionPreview.status}${
          data.projectionPreview.reasonCodes.length
            ? ` (${data.projectionPreview.reasonCodes.join(', ')})`
            : ''
        }`,
      );
    });

  const handleAuthorizeEntry = () =>
    runTask('Authorizing ENTER_PAIR operation', async () => {
      if (!connected || !preview) throw new Error('Run trade preview first');
      const clientKey = `ui_enter_${preview.quoteId}`;
      const res = await fetch('/api/operations/authorize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userAddress: connected.address,
          clientKey,
          operationType: 'ENTER_PAIR',
          requestedNotionalQuoteAtomic: preview.spotInUsdcAtomic,
          expectedFundingBps: scenarioFundingBps,
          requestedSlippageBps: slippageBps,
          userInstructionText: userInstruction,
          quoteId: preview.quoteId,
          quoteExpiresAtMs: preview.expiresAtMs,
          perpDepositFakeUsdcAtomic: depositAtomic,
          userPaused,
        }),
      });
      const json = (await res.json()) as {
        operation?: { operationId: string };
        reasonCodes?: string[];
        error?: string;
        businessStatus?: string;
      };
      if (!res.ok || !json.operation) {
        throw new Error(json.error ?? json.reasonCodes?.join(', ') ?? `Blocked (${json.businessStatus})`);
      }
      setActiveEntryOpId(json.operation.operationId);
      setScreen('execute');
      setBannerInfo(`Authorized operation ${json.operation.operationId} (awaiting wallet signatures)`);
    });

  const signAndSubmitLeg = (
    operationId: string,
    leg: 'deposit' | 'spot' | 'perp' | 'recovery_spot' | 'withdraw',
    extra?: {
      depositAmountFakeUsdcAtomic?: string;
      withdrawAmountFakeUsdcAtomic?: string;
      strategyId?: string;
    },
  ) =>
    runTask(`Preparing & signing ${leg}`, async () => {
      if (!connected) throw new Error('Connect wallet first');
      const prepRes = await fetch('/api/operations/prepare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationId,
          leg,
          userAddress: connected.address,
          ...(leg === 'spot' || leg === 'perp' || leg === 'recovery_spot'
            ? { slippageBps: Number(slippageBps) }
            : {}),
          ...extra,
        }),
      });
      const prep = (await prepRes.json()) as {
        unsignedTxBase64?: string;
        quoteId?: string;
        error?: string;
      };
      if (!prepRes.ok || !prep.unsignedTxBase64) {
        throw new Error(prep.error ?? `Failed to prepare ${leg} transaction`);
      }

      let signedTxBase64: string;
      try {
        const signed = await signUnsignedTxWithBrowserWallet({
          connected,
          unsignedTxBase64: prep.unsignedTxBase64,
        });
        signedTxBase64 = signed.signedTxBase64;
      } catch (walletErr) {
        const reason = walletErr instanceof Error ? walletErr.message : 'Wallet rejected signature';
        await fetch('/api/operations/reject', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operationId, leg, reason }),
        });
        throw new Error(`Wallet signature rejected on ${leg}: ${reason}`);
      }

      const subRes = await fetch('/api/operations/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationId,
          leg,
          userAddress: connected.address,
          signedTxBase64,
          quoteId: prep.quoteId,
          ...extra,
        }),
      });
      const subJson = (await subRes.json()) as {
        error?: string;
        uiLabel?: string;
        txResult?: { signature: string };
      };
      if (!subRes.ok) {
        throw new Error(subJson.error ?? `${leg} submission failed`);
      }
      setBannerInfo(
        `${leg.toUpperCase()} confirmed (${shortAddr(subJson.txResult?.signature)})${
          subJson.uiLabel ? ` · State: ${subJson.uiLabel}` : ''
        }`,
      );
    });

  const handleAuthorizeExit = (modeOverride?: 'FULL' | 'HALF') =>
    runTask('Authorizing EXIT_PAIR', async () => {
      if (!connected || !activeStrategy) throw new Error('No open strategy to close');
      const totalShortLots =
        BigInt(activeStrategy.signedPerpBaseLots) < 0n
          ? -BigInt(activeStrategy.signedPerpBaseLots)
          : 0n;
      const effectiveMode = modeOverride ?? closeMode;
      const requestedCloseLots =
        effectiveMode === 'HALF' && totalShortLots >= 2n
          ? (totalShortLots / 2n).toString()
          : totalShortLots.toString();

      const res = await fetch('/api/operations/authorize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userAddress: connected.address,
          clientKey: `ui_exit_${activeStrategy.strategyId}_${Date.now()}`,
          operationType: 'EXIT_PAIR',
          requestedNotionalQuoteAtomic: activeStrategy.openingSpotUsdcAtomic,
          expectedFundingBps: '-10',
          requestedSlippageBps: slippageBps,
          userInstructionText: `${effectiveMode === 'HALF' ? 'Partial' : 'Full'} close strategy ${activeStrategy.strategyId} (${requestedCloseLots} lots)`,
          strategyId: activeStrategy.strategyId,
          closeBaseLots: requestedCloseLots,
        }),
      });
      const json = (await res.json()) as {
        operation?: { operationId: string };
        reasonCodes?: string[];
        error?: string;
      };
      if (!res.ok || !json.operation) {
        throw new Error(json.error ?? json.reasonCodes?.join(', ') ?? 'Exit authorization blocked');
      }
      setActiveExitOpId(json.operation.operationId);
      setBannerInfo(`Exit operation ${json.operation.operationId} authorized (${requestedCloseLots} of ${totalShortLots.toString()} lots)`);
    });

  const handleAuthorizeWithdraw = (modeOverride?: 'ALL' | 'EXACT_NET') =>
    runTask('Authorizing strategy collateral withdrawal', async () => {
      if (!connected || !activeWithdraw) throw new Error('No withdrawal entitlement ready');
      const effectiveMode = modeOverride ?? withdrawMode;
      const remainingAttr = activeStrategy?.attributableRemainingCollateralAtomic
        ? BigInt(activeStrategy.attributableRemainingCollateralAtomic)
        : BigInt(activeWithdraw.requestedQuoteAtomic) - BigInt(activeWithdraw.deliveredQuoteAtomic);
      const parsedPartial = Number(partialWithdrawInput);
      const requestedAmountAtomic =
        effectiveMode === 'EXACT_NET' && Number.isFinite(parsedPartial) && parsedPartial > 0
          ? BigInt(Math.round(parsedPartial * 1_000_000)).toString()
          : remainingAttr.toString();

      const res = await fetch('/api/operations/authorize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userAddress: connected.address,
          clientKey: `ui_wd_${activeWithdraw.withdrawalId}_${Date.now()}`,
          operationType: 'WITHDRAW',
          requestedNotionalQuoteAtomic: requestedAmountAtomic,
          expectedFundingBps: '0',
          requestedSlippageBps: '0',
          userInstructionText: `Withdraw (${effectiveMode}) strategy collateral ${activeWithdraw.withdrawalId}`,
          strategyId: activeWithdraw.strategyId,
          withdrawMode: effectiveMode,
        }),
      });
      const json = (await res.json()) as {
        operation?: { operationId: string };
        reasonCodes?: string[];
        error?: string;
      };
      if (!res.ok || !json.operation) {
        throw new Error(json.error ?? json.reasonCodes?.join(', ') ?? 'Withdraw auth failed');
      }
      setWithdrawOpId(json.operation.operationId);
      setBannerInfo(`Withdrawal operation ${json.operation.operationId} ready for signature`);
    });

  const handleReconcileOperation = (operationId: string) =>
    runTask(`Reconciling ${operationId} on-chain`, async () => {
      if (!connected) throw new Error('Connect wallet first');
      const res = await fetch('/api/operations/reconcile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationId,
          userAddress: connected.address,
        }),
      });
      const json = (await res.json()) as {
        resolution?: string;
        uiLabel?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(json.error ?? 'Reconciliation request failed');
      setBannerInfo(`Reconciled ${operationId}: ${json.resolution} (${json.uiLabel ?? ''})`);
    });

  const handleTimeTravel = () =>
    runTask('Advancing 155 Surfpool local slots', async () => {
      const res = await fetch('/api/local-setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'time_travel_cooldown', slots: '155' }),
      });
      const json = (await res.json()) as { newSlot?: string; error?: string };
      if (!res.ok) throw new Error(json.error ?? 'Surfpool time travel failed');
      setBannerInfo(`Advanced local Surfpool slot to ${json.newSlot}`);
    });

  const quoteSecondsLeft = preview ? Math.max(0, Math.floor((preview.expiresAtMs - nowTick) / 1000)) : 0;

  return (
    <div className="min-h-screen bg-[#070b12] text-slate-100">
      {/* Persistent Top Environment Banner */}
      <div
        data-testid="environment-banner"
        className="border-b border-amber-500/40 bg-amber-950/60 px-4 py-2 text-[11px] font-medium text-amber-200"
      >
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span>{dash?.environment.notice ?? 'LOCAL TEST ENVIRONMENT · SURFPOOL (127.0.0.1:8899) · FIXTURE ASSETS ONLY — NOT REAL FUNDS'}</span>
          </div>
          <div className="flex items-center gap-2 font-mono-tabular">
            <Badge tone="warning">CAPABILITY: {dash?.environment.capabilityStatus ?? 'SIMULATED'}</Badge>
            <Badge tone="danger">DEPLOYED P0/P2: {dash?.environment.deployedDevnetP0P2Status ?? 'BLOCKED'}</Badge>
            <Badge tone="info">SLOT: {dash?.currentSlot ?? '—'}</Badge>
          </div>
        </div>
      </div>

      {/* Header & Multi-Mint Balance Strip */}
      <header className="border-b border-slate-800 bg-[#0b101b]">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-3 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded border border-cyan-500/40 bg-cyan-950/50 font-mono text-sm font-bold text-cyan-300">
              V
            </div>
            <div>
              <h1 className="text-sm font-semibold tracking-wide text-slate-100">
                VIDA · Direct Trade Terminal
              </h1>
              <p className="text-[11px] text-slate-400">
                Jupiter Swap V2 (USDC → SOL) + Phoenix Perps (SOL-PERP Short) · Separate Mints &amp; Custody
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[11px]">
            {dash?.wallet ? (
              <>
                <div className="rounded border border-slate-800 bg-[#070b12] px-2.5 py-1">
                  <span className="text-slate-400">SOL: </span>
                  <span className="text-slate-100" data-testid="bal-sol">
                    {fmtUnits(dash.wallet.solBalanceLamports, 9)}
                  </span>
                </div>
                <div className="rounded border border-slate-800 bg-[#070b12] px-2.5 py-1">
                  <span className="text-slate-400">JUP USDC: </span>
                  <span className="text-emerald-300" data-testid="bal-jup-usdc">
                    {fmtUnits(dash.wallet.mainnetUsdcBalanceAtomic, 6, 2)}
                  </span>
                </div>
                <div className="rounded border border-slate-800 bg-[#070b12] px-2.5 py-1">
                  <span className="text-slate-400">PHX fakeUsdc: </span>
                  <span className="text-cyan-300" data-testid="bal-fake-usdc">
                    {fmtUnits(dash.wallet.phoenixTrader.fakeUsdcWalletBalance, 6, 2)}
                  </span>
                  <span className="ml-1 text-slate-500">
                    (Vault: {fmtUnits(dash.wallet.phoenixTrader.quoteLotCollateral, 6, 2)})
                  </span>
                </div>
                <Badge tone="success" data-testid="connected-wallet-badge">
                  {connected?.walletName}: {shortAddr(connected?.address)}
                </Badge>
                <Badge
                  tone={dash?.authSession?.authenticated ? 'success' : 'warning'}
                  data-testid="auth-session-badge"
                >
                  {dash?.authSession?.authenticated ? 'AUTH VERIFIED' : 'AUTH REQUIRED'}
                </Badge>
              </>
            ) : (
              <Badge tone="neutral" data-testid="wallet-disconnected-badge">
                Wallet Disconnected
              </Badge>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={() => runTask('Refreshing', async () => { await refreshState(connected?.address); })}
              disabled={!!busy}
            >
              <RefreshCw className={`h-3 w-3 ${busy ? 'animate-spin' : ''}`} />
              Sync
            </Button>
          </div>
        </div>

        {/* Product Mode Switcher & Trade Navigation Tabs */}
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 px-4 pb-2 flex-wrap">
          <div className="inline-flex rounded-md border border-slate-800 bg-[#070b12] p-0.5 text-[11px]">
            <button
              type="button"
              data-testid="mode-trade"
              onClick={() => setProductMode('TRADE')}
              className={`rounded px-2.5 py-1 font-medium cursor-pointer ${
                productMode === 'TRADE'
                  ? 'bg-cyan-500/20 text-cyan-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Trade Mode (Direct)
            </button>
            <button
              type="button"
              data-testid="mode-managed"
              onClick={() => setProductMode('MANAGED')}
              className={`rounded px-2.5 py-1 font-medium cursor-pointer ${
                productMode === 'MANAGED'
                  ? 'bg-cyan-500/20 text-cyan-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Managed Mode (PDA + Keeper)
            </button>
            <button
              type="button"
              data-testid="mode-parity"
              onClick={() => setProductMode('PARITY')}
              className={`rounded px-2.5 py-1 font-medium cursor-pointer ${
                productMode === 'PARITY'
                  ? 'bg-cyan-500/20 text-cyan-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Hyperliquid Parity (P6)
            </button>
          </div>
        </div>
        {productMode === 'TRADE' && (
          <nav className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-4 pb-2">
            {SCREENS.map((s) => (
              <button
                key={s.id}
                data-testid={`nav-${s.id}`}
                onClick={() => setScreen(s.id)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  screen === s.id
                    ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/40'
                    : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 border border-transparent'
                }`}
              >
                {s.icon}
                {s.label}
              </button>
            ))}
          </nav>
        )}
      </header>

      <main className="mx-auto max-w-7xl space-y-4 px-4 py-5">
        {productMode === 'MANAGED' ? (
          <ManagedDashboard
            connectedAddress={connected?.address ?? null}
            authAuthenticated={!!dash?.authSession?.authenticated}
            signUnsignedTx={async (unsignedTxBase64: string) => {
              if (!connected) throw new Error('Connect Solana browser wallet first');
              const signed = await signUnsignedTxWithBrowserWallet({
                connected,
                unsignedTxBase64,
              });
              return signed.signedTxBase64;
            }}
            onChainMutated={async () => {
              await refreshState(connected?.address);
            }}
          />
        ) : productMode === 'PARITY' ? (
          <HyperliquidParityPanel />
        ) : (
          <>
        {bannerError && (
          <div
            data-testid="error-banner"
            className="flex items-start gap-2 rounded-md border border-rose-700/70 bg-rose-950/60 p-3 text-xs text-rose-200"
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <span>{bannerError}</span>
          </div>
        )}
        {bannerInfo && (
          <div
            data-testid="info-banner"
            className="flex items-start gap-2 rounded-md border border-emerald-700/70 bg-emerald-950/60 p-3 text-xs text-emerald-200"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            <span>{bannerInfo}</span>
          </div>
        )}

        {/* SCREEN 1: Wallet Connection & Local Environment */}
        {screen === 'wallet' && (
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader className="flex items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Browser Wallet Connection (Wallet Standard)
                </h2>
                <Badge tone={connected ? 'success' : 'neutral'}>
                  {connected ? 'CONNECTED' : 'DISCONNECTED'}
                </Badge>
              </CardHeader>
              <CardContent className="space-y-4 text-xs">
                {!connected ? (
                  discoveredWallets.length > 0 ? (
                    <div className="space-y-2">
                      <p className="text-slate-400">
                        Select an installed Wallet Standard provider. Transactions are compiled
                        unsigned with your connected address as feePayer and owner.
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {discoveredWallets.map((w) => (
                          <Button
                            key={w.name}
                            data-testid={`connect-wallet-${w.name}`}
                            onClick={() => handleConnect(w)}
                            disabled={!!busy}
                          >
                            <Wallet className="h-3.5 w-3.5" />
                            Connect {w.name}
                          </Button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div
                      data-testid="no-wallet-detected"
                      className="rounded border border-amber-700/60 bg-amber-950/30 p-3 text-amber-200"
                    >
                      No Solana browser wallet extension detected (`window` Wallet Standard
                      registry empty). Install Phantom/Solflare/Backpack with custom localnet RPC{' '}
                      <code>http://127.0.0.1:8899</code> to sign with a browser extension. Fixture
                      keys are never exposed as browser signers.
                    </div>
                  )
                ) : (
                  <div className="space-y-3">
                    <div className="rounded border border-slate-800 bg-[#070b12] p-3 font-mono-tabular space-y-1">
                      <div>
                        <span className="text-slate-400">Provider: </span>
                        {connected.walletName} ({connected.chain})
                      </div>
                      <div className="break-all">
                        <span className="text-slate-400">Owner Pubkey: </span>
                        <span data-testid="owner-pubkey">{connected.address}</span>
                      </div>
                      <div>
                        <span className="text-slate-400">Authority State: </span>
                        <span className="text-emerald-300">
                          {dash?.wallet?.authoritativeAccount.authorityState ?? 'SYNCING'} (Rev{' '}
                          {dash?.wallet?.authoritativeAccount.accountRevision ?? '—'})
                        </span>
                      </div>
                      <div className="break-all">
                        <span className="text-slate-400">Phoenix Trader PDA: </span>
                        <span data-testid="phoenix-trader-pda">
                          {dash?.wallet?.phoenixTrader.traderAccount ?? '—'}
                        </span>{' '}
                        <Badge tone={dash?.wallet?.phoenixTrader.isOnboarded ? 'success' : 'warning'}>
                          {dash?.wallet?.phoenixTrader.isOnboarded ? 'ONBOARDED' : 'NOT ONBOARDED'}
                        </Badge>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        data-testid="btn-onboard-phoenix"
                        variant="secondary"
                        onClick={() => handleLocalOnboard(false)}
                        disabled={!!busy}
                      >
                        Onboard Wallet on Local Phoenix
                      </Button>
                      <Button variant="outline" onClick={handleDisconnect} disabled={!!busy}>
                        Disconnect
                      </Button>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Separate Mint Accounting &amp; Local Test Faucet
                </h2>
                <Badge tone="warning">FIXTURE ONLY · NOT REAL ASSETS</Badge>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <p className="text-slate-400">
                  Jupiter swap spot liquidity uses cloned mainnet <code>USDC</code> while the local
                  Phoenix fixture uses <code>fakeUsdc</code>. They are tracked strictly separately.
                </p>
                <div className="space-y-2 rounded border border-slate-800 bg-[#070b12] p-3 font-mono-tabular text-[11px]">
                  <div>
                    <span className="text-slate-400">Jupiter Spot Quote Mint: </span>
                    <span className="text-emerald-300">{dash?.environment.mints.jupiterUsdc}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">Phoenix Collateral Mint: </span>
                    <span className="text-cyan-300">{dash?.environment.mints.phoenixFakeUsdc}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">Local RPC Endpoint: </span>
                    {dash?.environment.rpcUrl ?? 'http://127.0.0.1:8899'}
                  </div>
                </div>
                <Button
                  data-testid="btn-local-faucet"
                  variant="warning"
                  onClick={() => handleLocalOnboard(true)}
                  disabled={!connected || !!busy}
                >
                  Seed Local Fixture Test Balances (25 USDC + 50 fakeUsdc + 2 SOL)
                </Button>
              </CardContent>
            </Card>
          </div>
        )}

        {/* SCREEN 2: Funding Opportunity & Strategy Config */}
        {screen === 'markets' && (
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader className="flex items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Live Phoenix SOL-PERP Orderbook (Local Surfpool)
                </h2>
                <Badge tone="info">ON-CHAIN READ</Badge>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                {dash?.phoenixMarket ? (
                  <div className="grid grid-cols-2 gap-3 font-mono-tabular">
                    <div className="rounded border border-slate-800 bg-[#070b12] p-3">
                      <div className="text-[10px] text-slate-400">BEST BID / BEST ASK</div>
                      <div className="mt-1 text-sm font-semibold text-slate-100" data-testid="market-prices">
                        ${dash.phoenixMarket.bestBidUsd ?? '—'} / ${dash.phoenixMarket.bestAskUsd ?? '—'}
                      </div>
                    </div>
                    <div className="rounded border border-slate-800 bg-[#070b12] p-3">
                      <div className="text-[10px] text-slate-400">ORDERBOOK DEPTH (LOTS)</div>
                      <div className="mt-1 text-sm font-semibold text-slate-100">
                        {dash.phoenixMarket.bidDepthBaseLots} bid / {dash.phoenixMarket.askDepthBaseLots} ask
                      </div>
                    </div>
                    <div className="rounded border border-slate-800 bg-[#070b12] p-3">
                      <div className="text-[10px] text-slate-400">LOT INCREMENT</div>
                      <div className="mt-1 text-slate-200">0.01 SOL ({dash.phoenixMarket.lotSizeAtoms} atoms)</div>
                    </div>
                    <div className="rounded border border-slate-800 bg-[#070b12] p-3">
                      <div className="text-[10px] text-slate-400">SETTLED FUNDING RATE</div>
                      <div className="mt-1 text-amber-300" data-testid="funding-status">
                        {dash.phoenixMarket.fundingStatus}
                      </div>
                    </div>
                  </div>
                ) : (
                  <p className="text-slate-400">Phoenix SOL orderbook unavailable.</p>
                )}
                <p className="text-[11px] text-slate-400">
                  Honest disclosure: Live Phoenix localnet fixture provides real orderbook matching
                  without a settled funding history stream. Enter an explicit planning scenario rate
                  below rather than assuming a fake live APY.
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Configure Spot-Long / Perp-Short Carry Plan
                </h2>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="text-[11px] text-slate-400">Spot Entry (Jupiter USDC)</span>
                    <Input
                      data-testid="input-spot-usdc"
                      value={spotUsdcInput}
                      onChange={(e) => setSpotUsdcInput(e.target.value)}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-slate-400">Perp Margin (Phoenix fakeUsdc)</span>
                    <Input
                      data-testid="input-perp-deposit"
                      value={perpDepositInput}
                      onChange={(e) => setPerpDepositInput(e.target.value)}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-slate-400">Max Slippage (bps)</span>
                    <Input
                      data-testid="input-slippage-bps"
                      value={slippageBps}
                      onChange={(e) => setSlippageBps(e.target.value)}
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-slate-400">
                      Local Scenario Funding (bps, NOT live rate)
                    </span>
                    <Input
                      data-testid="input-scenario-funding"
                      value={scenarioFundingBps}
                      onChange={(e) => setScenarioFundingBps(e.target.value)}
                    />
                  </label>
                </div>
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">
                    User Instruction Constraint (Hashed into Policy Decision)
                  </span>
                  <Input
                    data-testid="input-user-instruction"
                    value={userInstruction}
                    onChange={(e) => setUserInstruction(e.target.value)}
                  />
                </label>
                <label className="flex items-center gap-2 text-slate-300">
                  <input
                    type="checkbox"
                    checked={userPaused}
                    onChange={(e) => setUserPaused(e.target.checked)}
                  />
                  Pause execution (`userPaused`)
                </label>
                <Button
                  data-testid="btn-fetch-preview"
                  onClick={handlePreview}
                  disabled={!connected || !!busy}
                >
                  Fetch Live Quote &amp; Evaluate Plan
                </Button>
              </CardContent>
            </Card>
          </div>
        )}

        {/* SCREEN 3: Amount-Specific Trade Preview & Risk */}
        {screen === 'preview' && (
          <Card>
            <CardHeader className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Amount-Specific Trade Preview &amp; Policy Decision
              </h2>
              {preview && (
                <div className="flex items-center gap-2">
                  <Badge
                    data-testid="preview-decision-badge"
                    tone={
                      preview.projectionPreview.status === 'ALLOW'
                        ? 'success'
                        : preview.projectionPreview.status === 'ABSTAIN'
                          ? 'warning'
                          : 'danger'
                    }
                  >
                    DECISION: {preview.projectionPreview.status}
                  </Badge>
                  <Badge tone={quoteSecondsLeft > 0 ? 'info' : 'danger'} data-testid="quote-ttl">
                    {quoteSecondsLeft > 0 ? `Quote TTL: ${quoteSecondsLeft}s` : 'QUOTE EXPIRED'}
                  </Badge>
                </div>
              )}
            </CardHeader>
            <CardContent className="space-y-4 text-xs">
              {!preview ? (
                <div className="text-slate-400">
                  No quote preview loaded. Configure strategy parameters and fetch a live quote.
                </div>
              ) : (
                <>
                  <div className="grid gap-3 md:grid-cols-3 font-mono-tabular">
                    <div className="rounded border border-slate-800 bg-[#070b12] p-3">
                      <div className="text-[10px] text-slate-400">LEG 1: BUY SPOT SOL (JUPITER V2)</div>
                      <div className="mt-1 text-sm text-emerald-300">
                        {fmtUnits(preview.spotInUsdcAtomic, 6, 2)} USDC →{' '}
                        {fmtUnits(preview.expectedSpotOutSolLamports, 9, 6)} SOL
                      </div>
                      <div className="mt-1 text-[10px] text-slate-500">Quote ID: {preview.quoteId}</div>
                    </div>
                    <div className="rounded border border-slate-800 bg-[#070b12] p-3">
                      <div className="text-[10px] text-slate-400">LEG 2: SHORT PERP (FLOORED LOTS)</div>
                      <div className="mt-1 text-sm text-cyan-300">
                        -{preview.sizedShortBaseLots} lots (-{preview.sizedShortBaseUnits} SOL)
                      </div>
                      <div className="mt-1 text-[10px] text-slate-500">
                        Residual: {preview.residualBaseAtoms} atoms
                      </div>
                    </div>
                    <div className="rounded border border-slate-800 bg-[#070b12] p-3">
                      <div className="text-[10px] text-slate-400">FUNDING DISCLOSURE</div>
                      <div className="mt-1 text-amber-300">{preview.fundingInputLabel}</div>
                    </div>
                  </div>

                  {preview.capitalAllocation && (
                    <div
                      data-testid="preview-capital-allocation"
                      className="grid gap-3 md:grid-cols-3 font-mono-tabular rounded border border-slate-800 bg-[#070b12] p-3"
                    >
                      <div>
                        <div className="text-[10px] text-slate-400">TOTAL CAPITAL ALLOCATION</div>
                        <div className="mt-1 text-slate-100">
                          {fmtUnits(preview.capitalAllocation.spotUsdcAtomic, 6, 2)} USDC (Spot) +{' '}
                          {fmtUnits(preview.capitalAllocation.plannedPerpFakeUsdcAtomic, 6, 2)} fakeUsdc (Planned Margin)
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-400">NATIVE SOL FEE / RENT RESERVE</div>
                        <div
                          className={`mt-1 ${
                            preview.capitalAllocation.hasSufficientSolReserve
                              ? 'text-emerald-300'
                              : 'text-rose-300'
                          }`}
                        >
                          {fmtUnits(preview.capitalAllocation.walletSolBalanceLamports, 9, 4)} SOL (Min{' '}
                          {fmtUnits(preview.capitalAllocation.requiredSolReserveLamports, 9, 4)} SOL)
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-400">ESTIMATED COSTS &amp; BASIS</div>
                        <div className="mt-1 text-slate-200">
                          Taker {preview.costAndFundingEstimates?.phoenixTakerFeeBps ?? '—'} bps · Basis{' '}
                          {preview.costAndFundingEstimates?.spotPerpBasisBps ?? '—'} bps · Gas{' '}
                          {preview.costAndFundingEstimates?.estimatedNetworkFeeLamports ?? '—'} lamports
                        </div>
                      </div>
                    </div>
                  )}

                  {preview.projectionPreview.reasonCodes.length > 0 && (
                    <div
                      data-testid="preview-reason-codes"
                      className="rounded border border-rose-700/60 bg-rose-950/40 p-3 text-rose-200 font-mono-tabular"
                    >
                      Blocked / Abstain Reasons: {preview.projectionPreview.reasonCodes.join(', ')}
                    </div>
                  )}

                  <div className="rounded border border-slate-800 bg-[#070b12] p-3 text-slate-300">
                    <span className="font-semibold text-slate-100">Risk &amp; Capital Explanation: </span>
                    {preview.riskDisclosure} Decision Hash:{' '}
                    <code className="text-[11px] text-cyan-400">
                      {shortAddr(preview.projectionPreview.decisionHash)}
                    </code>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <Button
                      data-testid="btn-authorize-entry"
                      onClick={handleAuthorizeEntry}
                      disabled={
                        preview.projectionPreview.status !== 'ALLOW' ||
                        quoteSecondsLeft <= 0 ||
                        !!busy
                      }
                    >
                      Authorize Paired Entry Intent
                    </Button>
                    <Button variant="secondary" onClick={handlePreview} disabled={!!busy}>
                      Refresh Fresh Quote
                    </Button>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        )}

        {/* SCREEN 4: Entry Review & Wallet Signing */}
        {screen === 'execute' && (
          <Card>
            <CardHeader className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Entry Approval &amp; Sequential Wallet Signing
              </h2>
              {activeEntryOp && (
                <Badge
                  data-testid="entry-op-label"
                  tone={
                    activeEntryOp.uiLabel === 'SUCCEEDED'
                      ? 'success'
                      : activeEntryOp.uiLabel === 'OUTCOME_UNKNOWN_RECONCILING' ||
                          activeEntryOp.uiLabel === 'FAILED'
                        ? 'danger'
                        : 'info'
                  }
                >
                  {activeEntryOp.operationId} · {activeEntryOp.uiLabel}
                </Badge>
              )}
            </CardHeader>
            <CardContent className="space-y-4 text-xs">
              {!activeEntryOp ? (
                <p className="text-slate-400">
                  No authorized entry operation yet. Preview and authorize an entry intent first.
                </p>
              ) : (
                <>
                  <div className="grid gap-3 md:grid-cols-3 font-mono-tabular">
                    <div className="rounded border border-slate-800 bg-[#070b12] p-3 space-y-2">
                      <div className="font-semibold text-slate-200">Step A · Deposit Phoenix Margin</div>
                      <div className="text-[11px] text-slate-400">
                        Deposit {perpDepositInput} fakeUsdc into Phoenix Vault (unsigned user tx).
                      </div>
                      <Button
                        size="sm"
                        variant="secondary"
                        data-testid="btn-sign-deposit"
                        onClick={() =>
                          signAndSubmitLeg(activeEntryOp.operationId, 'deposit', {
                            depositAmountFakeUsdcAtomic: depositAtomic,
                            strategyId: activeStrategy?.strategyId,
                          })
                        }
                        disabled={!!busy || activeEntryOp.lifecycle === 'SUCCEEDED'}
                      >
                        Sign &amp; Deposit Collateral
                      </Button>
                    </div>

                    <div className="rounded border border-slate-800 bg-[#070b12] p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-200">Step B · Buy Spot SOL</span>
                        <Badge
                          tone={activeEntryOp.spotTxLifecycle === 'CONFIRMED' ? 'success' : 'neutral'}
                          data-testid="entry-spot-status"
                        >
                          {activeEntryOp.spotTxLifecycle}
                        </Badge>
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Fill: {fmtUnits(activeEntryOp.reconciledSpotAtoms, 9, 6)} SOL · Sig:{' '}
                        {shortAddr(activeEntryOp.spotTxSignature)}
                      </div>
                      <Button
                        size="sm"
                        data-testid="btn-sign-spot-entry"
                        onClick={() =>
                          signAndSubmitLeg(activeEntryOp.operationId, 'spot', {
                            strategyId: activeStrategy?.strategyId,
                          })
                        }
                        disabled={!!busy || activeEntryOp.spotTxLifecycle === 'CONFIRMED'}
                      >
                        Sign &amp; Buy Spot SOL
                      </Button>
                    </div>

                    <div className="rounded border border-slate-800 bg-[#070b12] p-3 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-200">Step C · Short SOL-PERP</span>
                        <Badge
                          tone={activeEntryOp.perpTxLifecycle === 'CONFIRMED' ? 'success' : 'neutral'}
                          data-testid="entry-perp-status"
                        >
                          {activeEntryOp.perpTxLifecycle}
                        </Badge>
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Sized strictly from actual spot fill · Sig:{' '}
                        {shortAddr(activeEntryOp.perpTxSignature)}
                      </div>
                      <Button
                        size="sm"
                        data-testid="btn-sign-perp-entry"
                        onClick={() =>
                          signAndSubmitLeg(activeEntryOp.operationId, 'perp', {
                            strategyId: activeStrategy?.strategyId,
                          })
                        }
                        disabled={
                          !!busy ||
                          activeEntryOp.spotTxLifecycle !== 'CONFIRMED' ||
                          activeEntryOp.perpTxLifecycle === 'CONFIRMED'
                        }
                      >
                        Sign &amp; Short SOL-PERP
                      </Button>
                    </div>
                  </div>

                  {activeEntryOp.permittedRecoveryActions.includes('RECONCILE_INFLIGHT_OPERATION') && (
                    <div
                      data-testid="inflight-reconcile-box"
                      className="rounded border border-cyan-600/70 bg-cyan-950/50 p-3 space-y-2"
                    >
                      <div className="font-semibold text-cyan-200">
                        In-Flight / Unknown Transaction Outcome ({activeEntryOp.failureClassification ?? activeEntryOp.lastErrorCode})
                      </div>
                      <p className="text-[11px] text-cyan-100">
                        Replacement orders and spot unwind are blocked until on-chain reconciliation verifies whether the submitted transaction confirmed or expired.
                      </p>
                      <Button
                        size="sm"
                        data-testid="btn-reconcile-inflight"
                        onClick={() => handleReconcileOperation(activeEntryOp.operationId)}
                        disabled={!!busy}
                      >
                        Reconcile In-Flight Transaction On-Chain
                      </Button>
                    </div>
                  )}

                  {activeEntryOp.permittedRecoveryActions.includes('UNWIND_ATTRIBUTED_SPOT_SOL') && (
                    <div
                      data-testid="partial-recovery-box"
                      className="rounded border border-amber-600/70 bg-amber-950/50 p-3 space-y-2"
                    >
                      <div className="font-semibold text-amber-200">
                        Interrupted Partial Exposure Detected ({activeEntryOp.failureClassification ?? activeEntryOp.lastErrorCode})
                      </div>
                      <p className="text-[11px] text-amber-100">
                        Spot leg settled {fmtUnits(activeEntryOp.reconciledSpotAtoms, 9, 6)} SOL
                        without perp short. Reservation {fmtUnits(activeEntryOp.reservedQuoteAtomic, 6, 2)}{' '}
                        USDC stays held. Blind retry is blocked. Execute owner recovery below:
                      </p>
                      <Button
                        size="sm"
                        variant="warning"
                        data-testid="btn-recover-unwind-spot"
                        onClick={() =>
                          signAndSubmitLeg(activeEntryOp.operationId, 'recovery_spot', {
                            strategyId: activeStrategy?.strategyId,
                          })
                        }
                        disabled={!!busy}
                      >
                        Sign &amp; Unwind Attributed Spot SOL
                      </Button>
                    </div>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        )}

        {/* SCREEN 5: Reconciled Position Details */}
        {screen === 'position' && (
          <Card>
            <CardHeader className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Reconciled Strategy Position &amp; Valuation Disclosure
              </h2>
              {activeStrategy && (
                <Badge
                  data-testid="strategy-lifecycle-badge"
                  tone={
                    activeStrategy.lifecycle === 'OPEN'
                      ? 'success'
                      : activeStrategy.lifecycle === 'CLOSED'
                        ? 'info'
                        : 'warning'
                  }
                >
                  {activeStrategy.lifecycle}
                </Badge>
              )}
            </CardHeader>
            <CardContent className="space-y-4 text-xs">
              {!activeStrategy ? (
                <p className="text-slate-400">No active strategy recorded yet.</p>
              ) : (
                <>
                  <div className="grid gap-3 md:grid-cols-4 font-mono-tabular">
                    <div className="rounded border border-slate-800 bg-[#070b12] p-3">
                      <div className="text-[10px] text-slate-400">ATTRIBUTED SPOT SOL</div>
                      <div className="mt-1 text-sm text-emerald-300" data-testid="pos-spot-sol">
                        +{fmtUnits(activeStrategy.attributedSpotAtoms, 9, 6)} SOL
                      </div>
                      <div className="text-[10px] text-slate-500">
                        ({activeStrategy.attributedSpotAtoms} lamports)
                      </div>
                    </div>
                    <div className="rounded border border-slate-800 bg-[#070b12] p-3">
                      <div className="text-[10px] text-slate-400">PHOENIX SOL-PERP</div>
                      <div className="mt-1 text-sm text-cyan-300" data-testid="pos-perp-lots">
                        {activeStrategy.signedPerpBaseLots} lots ({fmtUnits(activeStrategy.signedPerpBaseAtoms, 9, 2)} SOL)
                      </div>
                      <div className="text-[10px] text-slate-500">
                        Planned Margin: {fmtUnits(activeStrategy.plannedPerpCollateralAtomic ?? activeStrategy.perpDepositFakeUsdcAtomic, 6, 2)} ·{' '}
                        Confirmed Contributed: <span data-testid="pos-contributed-collateral">{fmtUnits(activeStrategy.contributedPerpCollateralAtomic ?? activeStrategy.perpDepositFakeUsdcAtomic, 6, 2)}</span> fakeUsdc
                      </div>
                      <div className="text-[10px] text-slate-500">
                        Attributable: {fmtUnits(activeStrategy.attributableRemainingCollateralAtomic, 6, 2)} · Protected Unrelated/External:{' '}
                        {fmtUnits(
                          (
                            BigInt(activeStrategy.unrelatedVenueCollateralBeforeAtomic ?? '0') +
                            BigInt(activeStrategy.externalCollateralNetDeltaAtomic ?? '0')
                          ).toString(),
                          6,
                          2,
                        )}{' '}
                        fakeUsdc
                      </div>
                    </div>
                    <div className="rounded border border-slate-800 bg-[#070b12] p-3">
                      <div className="text-[10px] text-slate-400">RESIDUAL &amp; POLICY</div>
                      <div className="mt-1 text-sm text-slate-100" data-testid="pos-residual">
                        {activeStrategy.residualBaseAtoms} atoms
                      </div>
                      <div className="text-[10px] text-emerald-300">
                        Hedge: {activeStrategy.hedgePolicyState} ({activeStrategy.liveMonitoring?.hedgeRatioBps ?? '—'} bps) · Margin:{' '}
                        {activeStrategy.marginPolicyState === 'UNKNOWN'
                          ? 'UNKNOWN (Venue schedule missing)'
                          : activeStrategy.marginPolicyState}
                      </div>
                    </div>
                    <div className="rounded border border-slate-800 bg-[#070b12] p-3">
                      <div className="text-[10px] text-slate-400">SETTLED FUNDING &amp; MARK</div>
                      <div className="mt-1 text-sm text-amber-300" data-testid="pos-funding-incomplete">
                        {activeStrategy.fundingSettledAtomic === null
                          ? 'INCOMPLETE (LOCAL FIXTURE)'
                          : fmtUnits(activeStrategy.fundingSettledAtomic, 6, 4)}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        Mark: ${activeStrategy.liveMonitoring?.markPriceUsd?.toFixed(2) ?? '—'} · Fees:{' '}
                        {BigInt(activeStrategy.spotFeesLamports) + BigInt(activeStrategy.perpFeesLamports)} lamports
                      </div>
                    </div>
                  </div>
                  {(activeStrategy.externalChangeStatus === 'DETECTED' ||
                    dash?.wallet?.authoritativeAccount.automationState === 'PAUSED_RECONCILIATION') && (
                    <div
                      data-testid="external-change-banner"
                      className="rounded border border-amber-700/70 bg-amber-950/35 px-3 py-2 text-[11px] text-amber-200"
                    >
                      PAUSED_RECONCILIATION: {activeStrategy.externalChangeNote ?? 'External venue balance/position change detected; excluded from strategy PnL and withdrawable entitlement.'}
                    </div>
                  )}
                  <p className="text-[11px] text-slate-400">
                    Unrelated native SOL in wallet ({fmtUnits(dash?.wallet?.solBalanceLamports, 9, 4)} SOL total)
                    and pre-existing/external Phoenix collateral ({fmtUnits(
                      (
                        BigInt(activeStrategy.unrelatedVenueCollateralBeforeAtomic ?? '0') +
                        BigInt(activeStrategy.externalCollateralNetDeltaAtomic ?? '0')
                      ).toString(),
                      6,
                      2,
                    )}{' '}
                    fakeUsdc)
                    are kept strictly separate from strategy-attributed inventory ({fmtUnits(activeStrategy.attributedSpotAtoms, 9, 6)} SOL).
                  </p>
                </>
              )}
            </CardContent>
          </Card>
        )}

        {/* SCREEN 6: Close & Complete Strategy Withdrawal */}
        {screen === 'withdraw' && (
          <div className="space-y-4">
            <Card>
              <CardHeader className="flex items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Paired Reduce-Only Close &amp; Attributable Spot Unwind
                </h2>
                {activeStrategy && <Badge tone="info">STRATEGY: {activeStrategy.lifecycle}</Badge>}
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                {!activeStrategy ? (
                  <p className="text-slate-400">No strategy available to close.</p>
                ) : (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        data-testid="select-close-mode"
                        className="rounded border border-slate-700 bg-[#070b12] px-2.5 py-1.5 text-xs text-slate-200"
                        value={closeMode}
                        onChange={(e) => setCloseMode(e.target.value as 'FULL' | 'HALF')}
                        disabled={activeStrategy.lifecycle !== 'OPEN' || !!busy}
                      >
                        <option value="FULL">100% Full Close ({activeStrategy.signedPerpBaseLots} lots)</option>
                        {BigInt(activeStrategy.signedPerpBaseLots) <= -2n && (
                          <option value="HALF">50% Partial Close</option>
                        )}
                      </select>
                      <Button
                        data-testid="btn-authorize-exit"
                        onClick={() => handleAuthorizeExit()}
                        disabled={activeStrategy.lifecycle !== 'OPEN' || !!busy}
                      >
                        Authorize {closeMode === 'HALF' ? '50% Partial' : 'Full'} Exit (EXIT_PAIR)
                      </Button>
                    </div>
                    {activeExitOp && (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          size="sm"
                          variant="secondary"
                          data-testid="btn-sign-perp-exit"
                          onClick={() =>
                            signAndSubmitLeg(activeExitOp.operationId, 'perp', {
                              strategyId: activeStrategy.strategyId,
                            })
                          }
                          disabled={!!busy || activeExitOp.perpTxLifecycle === 'CONFIRMED'}
                        >
                          1. Sign ReduceOnly Perp Close ({activeExitOp.perpTxLifecycle})
                        </Button>
                        <Button
                          size="sm"
                          data-testid="btn-sign-spot-exit"
                          onClick={() =>
                            signAndSubmitLeg(activeExitOp.operationId, 'spot', {
                              strategyId: activeStrategy.strategyId,
                            })
                          }
                          disabled={
                            !!busy ||
                            activeExitOp.perpTxLifecycle !== 'CONFIRMED' ||
                            activeExitOp.spotTxLifecycle === 'CONFIRMED'
                          }
                        >
                          2. Sell ONLY Attributed Spot SOL ({activeExitOp.spotTxLifecycle})
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Complete Strategy Collateral Withdrawal &amp; Final Settlement Receipt
                </h2>
                {activeWithdraw && (
                  <Badge
                    data-testid="withdrawal-stage-badge"
                    tone={activeWithdraw.projection.isPaid ? 'success' : 'warning'}
                  >
                    WITHDRAWAL: {activeWithdraw.stage}
                  </Badge>
                )}
              </CardHeader>
              <CardContent className="space-y-4 text-xs">
                {!activeWithdraw ? (
                  <p className="text-slate-400">
                    Close an open position above to generate an attributable strategy collateral
                    withdrawal. Position <code>CLOSED</code> and owner <code>PAID</code> are
                    tracked separately.
                  </p>
                ) : (
                  <>
                    <div className="rounded border border-slate-800 bg-[#070b12] p-3 font-mono-tabular space-y-1">
                      <div>
                        <span className="text-slate-400">Withdrawal ID: </span>
                        {activeWithdraw.withdrawalId} · Destination ATA:{' '}
                        {shortAddr(activeWithdraw.destination)}
                      </div>
                      <div>
                        <span className="text-slate-400">Attributable Remaining Phoenix Collateral: </span>
                        <span className="text-cyan-300" data-testid="wd-requested-amt">
                          {fmtUnits(activeWithdraw.requestedQuoteAtomic, 6, 4)} fakeUsdc
                        </span>{' '}
                        (Delivered: {fmtUnits(activeWithdraw.deliveredQuoteAtomic, 6, 4)} fakeUsdc · Unrelated Protected:{' '}
                        {fmtUnits(activeStrategy?.unrelatedVenueCollateralBeforeAtomic ?? '0', 6, 2)} fakeUsdc)
                      </div>
                      <div>
                        <span className="text-slate-400">Cooldown Unlock Slot: </span>
                        {activeWithdraw.cooldownUnlockSlot ?? '—'} (Current:{' '}
                        <span data-testid="wd-current-slot">{dash?.currentSlot}</span>)
                      </div>
                      {activeWithdraw.blockedReason && (
                        <div className="text-rose-300" data-testid="wd-blocked-reason">
                          Blocked Reason: {activeWithdraw.blockedReason}
                        </div>
                      )}
                    </div>

                    {!activeWithdraw.projection.isPaid && (
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            data-testid="select-withdraw-mode"
                            className="rounded border border-slate-700 bg-[#070b12] px-2.5 py-1.5 text-xs text-slate-200"
                            value={withdrawMode}
                            onChange={(e) => setWithdrawMode(e.target.value as 'ALL' | 'EXACT_NET')}
                            disabled={!!busy}
                          >
                            <option value="ALL">Full Remaining Attributable (ALL)</option>
                            <option value="EXACT_NET">Partial Amount (EXACT_NET)</option>
                          </select>
                          {withdrawMode === 'EXACT_NET' && (
                            <Input
                              data-testid="input-partial-withdraw"
                              className="w-28"
                              value={partialWithdrawInput}
                              onChange={(e) => setPartialWithdrawInput(e.target.value)}
                            />
                          )}
                          <Button
                            size="sm"
                            variant="secondary"
                            data-testid="btn-authorize-withdraw"
                            onClick={() => handleAuthorizeWithdraw()}
                            disabled={!!busy}
                          >
                            1. Authorize Withdrawal ({withdrawMode})
                          </Button>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {activeWithdrawOp && (
                            <Button
                              size="sm"
                              data-testid="btn-sign-withdraw"
                              onClick={() =>
                                signAndSubmitLeg(activeWithdrawOp.operationId, 'withdraw', {
                                  withdrawAmountFakeUsdcAtomic:
                                    activeWithdrawOp.boundAmountAtomic ?? activeWithdraw.requestedQuoteAtomic,
                                  strategyId: activeWithdraw.strategyId,
                                })
                              }
                              disabled={!!busy}
                            >
                              2. Sign &amp; Submit Withdraw Tx ({fmtUnits(activeWithdrawOp.boundAmountAtomic ?? activeWithdraw.requestedQuoteAtomic, 6, 2)} fakeUsdc)
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="warning"
                            data-testid="btn-time-travel"
                            onClick={handleTimeTravel}
                            disabled={!!busy}
                          >
                            Advance 155 Surfpool Slots (Local Test Cheatcode)
                          </Button>
                        </div>
                      </div>
                    )}

                    {activeWithdraw.settlementBreakdown && (
                      <div
                        data-testid="settlement-receipt"
                        className="rounded border border-emerald-700/60 bg-emerald-950/30 p-4 font-mono-tabular space-y-1.5 text-[11px]"
                      >
                        <div className="font-semibold text-emerald-300">
                          FINAL VERIFIED STRATEGY SETTLEMENT RECEIPT · PAID ({shortAddr(activeWithdraw.settlementBreakdown.payoutTxSignature)})
                        </div>
                        <div>
                          • Opening Spot Allocation:{' '}
                          {fmtUnits(activeWithdraw.settlementBreakdown.openingSpotUsdcAtomic, 6, 6)} Jupiter USDC
                        </div>
                        <div>
                          • Confirmed Contributed Perp Collateral:{' '}
                          {fmtUnits(activeWithdraw.settlementBreakdown.openingPerpCollateralAtomic, 6, 6)} Phoenix fakeUsdc
                          {' '}(Planned: {fmtUnits(activeWithdraw.settlementBreakdown.plannedPerpCollateralAtomic ?? activeWithdraw.settlementBreakdown.openingPerpCollateralAtomic, 6, 2)} · Unrelated Protected: {fmtUnits(activeWithdraw.settlementBreakdown.unrelatedVenueCollateralAtomic ?? '0', 6, 2)})
                        </div>
                        <div>
                          • Spot Exit Proceeds:{' '}
                          {fmtUnits(activeWithdraw.settlementBreakdown.spotExitProceedsUsdcAtomic, 6, 6)} Jupiter USDC (Net Spot:{' '}
                          {fmtUnits(activeWithdraw.settlementBreakdown.spotNetUsdcPnlAtomic, 6, 6)} USDC)
                        </div>
                        <div>
                          • Perp Collateral Before / After:{' '}
                          {fmtUnits(activeWithdraw.settlementBreakdown.perpCollateralBeforeAtomic, 6, 6)} →{' '}
                          {fmtUnits(activeWithdraw.settlementBreakdown.perpCollateralAfterAtomic, 6, 6)} fakeUsdc (Realized Perp:{' '}
                          {fmtUnits(activeWithdraw.settlementBreakdown.perpRealizedPnlAtomic, 6, 6)} fakeUsdc)
                        </div>
                        <div className="text-amber-300">
                          • Settled Funding &amp; Net Valuation:{' '}
                          {activeWithdraw.settlementBreakdown.fundingCompleteness} /{' '}
                          {activeWithdraw.settlementBreakdown.valuationCompleteness} (Full net return not claimed while funding history absent)
                        </div>
                        <div>
                          • Transaction Costs: Spot {activeWithdraw.settlementBreakdown.spotTxFeesLamports} + Perp{' '}
                          {activeWithdraw.settlementBreakdown.perpTxFeesLamports} + Withdraw{' '}
                          {activeWithdraw.settlementBreakdown.withdrawalTxFeesLamports} lamports
                        </div>
                        <div>
                          • Remaining Obligations: Spot {activeWithdraw.settlementBreakdown.remainingSpotObligationAtoms} atoms, Perp{' '}
                          {activeWithdraw.settlementBreakdown.remainingPerpObligationLots} lots, Withdraw{' '}
                          {activeWithdraw.settlementBreakdown.remainingWithdrawalObligationAtomic} atoms
                        </div>
                        <div className="text-emerald-300">
                          • Verified Owner Payout:{' '}
                          {fmtUnits(activeWithdraw.settlementBreakdown.deliveredOwnerPayoutAtomic, 6, 6)} fakeUsdc · Sig:{' '}
                          {activeWithdraw.settlementBreakdown.payoutTxSignature}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {/* SCREEN 7: Persisted Operation Activity & Recovery */}
        {screen === 'activity' && (
          <Card>
            <CardHeader>
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Persisted Operation Activity, Receipts &amp; Recovery Journal (SQLite)
              </h2>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              {!dash?.operations.length ? (
                <p className="text-slate-400">No operations recorded yet.</p>
              ) : (
                dash.operations.map((op) => (
                  <div
                    key={op.operationId}
                    data-testid={`op-row-${op.operationId}`}
                    className="rounded border border-slate-800 bg-[#070b12] p-3 font-mono-tabular space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-100">
                        {op.operationId} · {op.operationType}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Badge tone={op.uiLabel === 'SUCCEEDED' ? 'success' : op.hasUnresolvedEffects ? 'danger' : 'info'}>
                          {op.uiLabel}
                        </Badge>
                        <Badge tone="neutral">Spot: {op.spotTxLifecycle}</Badge>
                        <Badge tone="neutral">Perp: {op.perpTxLifecycle}</Badge>
                      </div>
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Reserved: {fmtUnits(op.reservedQuoteAtomic, 6, 2)} USDC · Rev {op.accountRevision} ·{' '}
                      Spot Sig: {shortAddr(op.spotTxSignature)} · Perp Sig: {shortAddr(op.perpTxSignature)}
                    </div>
                    {op.lastErrorCode && (
                      <div className="text-[11px] text-rose-300">
                        {op.failureClassification ? `[${op.failureClassification}] ` : ''}
                        Last Error: {op.lastErrorCode}
                      </div>
                    )}
                    {op.receipts.length > 0 && (
                      <div className="space-y-0.5 border-t border-slate-800/80 pt-1 text-[10px] text-slate-400">
                        {op.receipts.map((r, i) => (
                          <div key={`${r.signature}-${i}`} className="flex items-center gap-1">
                            <ExternalLink className="h-2.5 w-2.5 text-cyan-400" />
                            <span>
                              [{r.leg}] {shortAddr(r.signature)} slot {r.slot} fee {r.feeLamports} lamports
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                    {op.permittedRecoveryActions.includes('RECONCILE_INFLIGHT_OPERATION') && (
                      <Button
                        size="sm"
                        data-testid={`btn-activity-reconcile-${op.operationId}`}
                        onClick={() => handleReconcileOperation(op.operationId)}
                        disabled={!!busy || !connected}
                      >
                        Reconcile In-Flight Transaction On-Chain
                      </Button>
                    )}
                    {op.permittedRecoveryActions.includes('UNWIND_ATTRIBUTED_SPOT_SOL') && (
                      <Button
                        size="sm"
                        variant="warning"
                        data-testid={`btn-activity-recover-${op.operationId}`}
                        onClick={() => signAndSubmitLeg(op.operationId, 'recovery_spot')}
                        disabled={!!busy || !connected}
                      >
                        Recover: Unwind Attributed Spot SOL
                      </Button>
                    )}
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        )}
          </>
        )}
      </main>
    </div>
  );
}
