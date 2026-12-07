import { address, type Address, type Instruction } from '@solana/kit';
import type { JupiterSwapQuote } from '../adapters/jupiter-spot.js';
import {
  buildExecuteJupiterSwapIx,
  buildExecutePhoenixOrderIx,
  buildExecutePhoenixWithdrawToCustodyIx,
  buildOwnerWithdrawSplIx,
  buildSetKeeperIx,
  buildSetPausedIx,
  type PhoenixFixtureEnv,
  type VidaAccountConfig,
} from './vida-managed-client.js';
import { JUPITER_V6_PROGRAM_ID, SYSTEM_PROGRAM_ID } from './vida-program-constants.js';

export type EnforcementLayer = 'PROGRAM_ENFORCED' | 'VENUE_ENFORCED' | 'SERVICE_ONLY';

export interface ManagedControlDisclosure {
  readonly id: string;
  readonly control: string;
  readonly layer: EnforcementLayer;
  readonly summary: string;
  readonly offChainComponent: string;
  readonly securityNote: string;
}

export interface ManagedTrustAndUpgradeModel {
  readonly custodyModel: 'NON_POOLED_PER_OWNER_PDA';
  readonly poolOrShareTokens: false;
  readonly programId: Address;
  readonly programUpgradeAuthority: string;
  readonly venueOnboardingAuthority: string;
  readonly tradeAuthorityVsWithdrawalAuthority: string;
  readonly revocationBehaviorNote: string;
  readonly controls: readonly ManagedControlDisclosure[];
}

export function describeManagedTrustModel(
  programId: Address,
  environment: 'LOCAL_SURFPOOL' | 'DEPLOYED_DEVNET_BLOCKED',
): ManagedTrustAndUpgradeModel {
  return {
    custodyModel: 'NON_POOLED_PER_OWNER_PDA',
    poolOrShareTokens: false,
    programId,
    programUpgradeAuthority:
      environment === 'LOCAL_SURFPOOL'
        ? 'LOCAL_DEPLOYER_KEYPAIR_UPGRADEABLE (Surfpool local fixture; immutable or multisig upgrade authority required before live/mainnet)'
        : 'BLOCKED_NOT_DEPLOYED',
    venueOnboardingAuthority:
      environment === 'LOCAL_SURFPOOL'
        ? 'Phoenix RegisterTrader accepts Custody PDA; SetTraderCapabilitiesDelegated remains localnet fixture-admin-gated'
        : 'UNQUALIFIED_ON_PUBLIC_DEVNET',
    tradeAuthorityVsWithdrawalAuthority:
      'Keeper may invoke CPI swaps, perp deposits/orders/withdraw-to-custody within Custody PDA bounds, and CANNOT invoke OwnerWithdrawSpl or redirect payouts outside owner ATAs.',
    revocationBehaviorNote:
      'SetPaused(true) or SetKeeper(11111111111111111111111111111111, 0) halts future keeper execution immediately, but NEVER closes open Phoenix positions; owner must run unilateral ReduceOnly close + withdrawal recovery.',
    controls: [
      {
        id: 'CUSTODY_PDA_OWNERSHIP',
        control: 'Distinct per-owner AccountConfig & Custody PDA',
        layer: 'PROGRAM_ENFORCED',
        summary: 'Seeds ["vida_account", owner] and ["vida_custody", owner] isolate every account.',
        offChainComponent: 'SQLite managed_accounts indexes derived PDAs per user.',
        securityNote: 'Cross-owner mutations fail on-chain with Custom(6004).',
      },
      {
        id: 'OWNER_ONLY_WITHDRAWAL',
        control: 'External withdrawal restricted to owner signer & owner ATA',
        layer: 'PROGRAM_ENFORCED',
        summary: 'OwnerWithdrawSpl rejects keeper signers (6004) and foreign destination ATAs (6017).',
        offChainComponent: 'API withdrawal workflow tracks multi-stage queue states.',
        securityNote: 'Trade keeper cannot move assets out of owner custody.',
      },
      {
        id: 'CPI_ALLOWLIST_AND_MIN_OUT',
        control: 'Hardcoded CPI program allowlist + Jupiter min_out_amount delta check',
        layer: 'PROGRAM_ENFORCED',
        summary: 'Only EMBER, PHOENIX_ETERNAL, and JUPITER_V6 allowed; post_out - pre_out >= min_out_amount verified.',
        offChainComponent: 'Service binds minOutAmount dynamically from refreshed swap quote before serialization.',
        securityNote: 'Arbitrary CPI targets fail on-chain with Custom(6014); degraded output fails with Custom(6013).',
      },
      {
        id: 'PERP_BOUNDS_AND_EXPIRY',
        control: 'Perp notional cap, limit tick bound, delegation expiry & monotonic nonce',
        layer: 'PROGRAM_ENFORCED',
        summary: 'AccountConfig enforces delegation_expires_at, max_notional_quote_atomic, max_slippage_bps, policy_version, account_revision, next_auth_nonce.',
        offChainComponent: 'Service acquires SQLite worker lease & tracks in-flight intents before broadcast.',
        securityNote: 'Trading losses due to adverse funding/market gaps remain possible within policy limits.',
      },
      {
        id: 'PHOENIX_WITHDRAW_COOLDOWN',
        control: 'Phoenix 150-slot withdrawal queue & ReduceOnly order validation',
        layer: 'VENUE_ENFORCED',
        summary: 'Phoenix Eternal enforces 150-slot deposit-to-withdraw cooldown and ReduceOnly lot rules.',
        offChainComponent: 'Service tracks slot travel and queue readiness states.',
        securityNote: 'Local Surfpool fixture omits live funding accrual & explicit maintenance margin schedule.',
      },
      {
        id: 'MULTI_WORKER_LEASE_AND_PNL_CLASSIFICATION',
        control: 'Worker lease locking, cost-aware hold/idle heuristics & external deposit classification',
        layer: 'SERVICE_ONLY',
        summary: 'Managed runtime persists leases, economic events, and external-deposit reconciliation pauses in SQLite.',
        offChainComponent: 'SQLite managed_keeper_leases + managed_operations tables.',
        securityNote: 'Off-chain heuristics and SQLite leases are operational safeguards, not on-chain custody guarantees.',
      },
    ],
  };
}

export class ManagedQuoteValidationError extends Error {
  constructor(
    public readonly code:
      | 'STALE_SWAP_QUOTE'
      | 'SLIPPAGE_EXCEEDS_POLICY'
      | 'MISSING_JUPITER_SWAP_INSTRUCTION'
      | 'QUOTE_MINT_MISMATCH'
      | 'INVALID_QUOTE_OUTPUT',
    message: string,
  ) {
    super(message);
    this.name = 'ManagedQuoteValidationError';
  }
}

export interface BoundManagedSwapParams {
  readonly minOutAmount: bigint;
  readonly swapIxData: Uint8Array;
  readonly swapAccounts: readonly { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  readonly effectiveSlippageBps: number;
}

export function bindJupiterQuoteToManagedSwap(params: {
  readonly quote: JupiterSwapQuote;
  readonly policyMaxSlippageBps: number;
  readonly expectedInputMint: Address;
  readonly expectedOutputMint: Address;
  readonly nowMs?: number;
  readonly fallbackMinimumOutAmount?: bigint;
}): BoundManagedSwapParams {
  const nowMs = params.nowMs ?? Date.now();
  if (nowMs >= params.quote.expiresAtMs) {
    throw new ManagedQuoteValidationError(
      'STALE_SWAP_QUOTE',
      `Jupiter swap quote ${params.quote.quoteId} expired (${params.quote.expiresAtMs} <= ${nowMs})`,
    );
  }
  if (
    params.quote.inputMint !== params.expectedInputMint ||
    params.quote.outputMint !== params.expectedOutputMint
  ) {
    throw new ManagedQuoteValidationError(
      'QUOTE_MINT_MISMATCH',
      `Quote mints ${params.quote.inputMint}->${params.quote.outputMint} do not match ${params.expectedInputMint}->${params.expectedOutputMint}`,
    );
  }
  if (params.quote.slippageBps > params.policyMaxSlippageBps) {
    throw new ManagedQuoteValidationError(
      'SLIPPAGE_EXCEEDS_POLICY',
      `Quoted slippage ${params.quote.slippageBps} bps exceeds AccountConfig policy limit ${params.policyMaxSlippageBps} bps`,
    );
  }
  if (params.quote.expectedOutAmountAtomic <= 0n) {
    throw new ManagedQuoteValidationError(
      'INVALID_QUOTE_OUTPUT',
      'Jupiter swap quote expectedOutAmountAtomic must be positive',
    );
  }

  const jupIx = params.quote.instructions.find(
    (ix) => ix.programAddress === JUPITER_V6_PROGRAM_ID,
  );
  if (!jupIx || !jupIx.accounts || !jupIx.data) {
    throw new ManagedQuoteValidationError(
      'MISSING_JUPITER_SWAP_INSTRUCTION',
      `Quote ${params.quote.quoteId} does not include an executable Jupiter V6 route instruction`,
    );
  }

  const effectiveSlippageBps = Math.min(params.policyMaxSlippageBps, params.quote.slippageBps);
  const derivedMinOut =
    (params.quote.expectedOutAmountAtomic * BigInt(10_000 - effectiveSlippageBps)) / 10_000n;
  const minOutAmount =
    params.fallbackMinimumOutAmount && params.fallbackMinimumOutAmount > derivedMinOut
      ? params.fallbackMinimumOutAmount
      : derivedMinOut;

  if (minOutAmount <= 0n) {
    throw new ManagedQuoteValidationError(
      'INVALID_QUOTE_OUTPUT',
      'Derived minOutAmount must be positive',
    );
  }

  return {
    minOutAmount,
    swapIxData: new Uint8Array(jupIx.data),
    swapAccounts: jupIx.accounts.map((a) => ({
      pubkey: a.address,
      isSigner: a.role === 2 || a.role === 3,
      isWritable: a.role === 1 || a.role === 3,
    })),
    effectiveSlippageBps,
  };
}

export function buildExecuteJupiterSwapFromQuoteIx(params: {
  programId: Address;
  actor: Address;
  accountConfig: VidaAccountConfig;
  accountConfigPda: Address;
  custodySourceAta: Address;
  custodyDestAta: Address;
  perpAssetMap: Address;
  quote: JupiterSwapQuote;
  expectedInputMint: Address;
  expectedOutputMint: Address;
  nowMs?: number;
  fallbackMinimumOutAmount?: bigint;
}): { instruction: Instruction; bound: BoundManagedSwapParams } {
  const bound = bindJupiterQuoteToManagedSwap({
    quote: params.quote,
    policyMaxSlippageBps: params.accountConfig.maxSlippageBps,
    expectedInputMint: params.expectedInputMint,
    expectedOutputMint: params.expectedOutputMint,
    nowMs: params.nowMs,
    fallbackMinimumOutAmount: params.fallbackMinimumOutAmount,
  });

  const instruction = buildExecuteJupiterSwapIx({
    programId: params.programId,
    actor: params.actor,
    accountConfigPda: params.accountConfigPda,
    custodyPda: params.accountConfig.custodyPda,
    custodySourceAta: params.custodySourceAta,
    custodyDestAta: params.custodyDestAta,
    perpAssetMap: params.perpAssetMap,
    inputAmount: params.quote.inAmountAtomic,
    minOutAmount: bound.minOutAmount,
    expectedInputMint: params.expectedInputMint,
    expectedOutputMint: params.expectedOutputMint,
    authNonce: params.accountConfig.nextAuthNonce,
    policyVersion: params.accountConfig.policyVersion,
    accountRevision: params.accountConfig.accountRevision,
    swapIxData: bound.swapIxData,
    swapAccounts: bound.swapAccounts,
  });

  return { instruction, bound };
}

export interface OwnerRecoveryPlan {
  readonly pauseAndRevokeIxs: readonly Instruction[];
  readonly reduceOnlyCloseIx?: Instruction;
  readonly spotExitSwapIx?: Instruction;
  readonly phoenixWithdrawToCustodyIx?: Instruction;
  readonly ownerWithdrawRemainingIxs: readonly Instruction[];
  readonly expectedFinalNonce: bigint;
  readonly expectedRevisionIncrement: number;
  readonly revocationLeavesPositionsOpenNotice: string;
}

export function buildOwnerUnilateralRecoveryPlan(params: {
  programId: Address;
  accountConfig: VidaAccountConfig;
  accountConfigPda: Address;
  phoenixEnv: PhoenixFixtureEnv;
  custodyUsdcAta: Address;
  custodyWsolAta: Address;
  custodyFakeUsdcAta: Address;
  custodyCanonicalAta: Address;
  ownerUsdcAta: Address;
  ownerFakeUsdcAta: Address;
  revokeKeeper?: boolean;
  openShortBaseLots?: bigint;
  perpCloseLimitTicks?: bigint;
  perpRefTicks?: bigint;
  spotExitQuote?: JupiterSwapQuote;
  phoenixWithdrawableFakeUsdc?: bigint;
  custodyUsdcBalance?: bigint;
  custodyFakeUsdcBalance?: bigint;
  nowMs?: number;
}): OwnerRecoveryPlan {
  const { accountConfig } = params;
  const pauseAndRevokeIxs: Instruction[] = [];
  let revInc = 0;

  if (!accountConfig.paused) {
    pauseAndRevokeIxs.push(
      buildSetPausedIx({
        programId: params.programId,
        owner: accountConfig.owner,
        accountConfigPda: params.accountConfigPda,
        paused: true,
      }),
    );
    revInc += 1;
  }

  if (params.revokeKeeper) {
    pauseAndRevokeIxs.push(
      buildSetKeeperIx({
        programId: params.programId,
        owner: accountConfig.owner,
        accountConfigPda: params.accountConfigPda,
        newKeeper: address(SYSTEM_PROGRAM_ID),
        newExpiresAt: 0n,
      }),
    );
    revInc += 1;
  }

  const effectiveRevision = accountConfig.accountRevision + revInc;
  let nextNonce = accountConfig.nextAuthNonce;

  let reduceOnlyCloseIx: Instruction | undefined;
  if (
    params.openShortBaseLots &&
    params.openShortBaseLots > 0n &&
    params.perpCloseLimitTicks !== undefined &&
    params.perpRefTicks !== undefined
  ) {
    reduceOnlyCloseIx = buildExecutePhoenixOrderIx({
      programId: params.programId,
      actor: accountConfig.owner,
      accountConfigPda: params.accountConfigPda,
      custodyPda: accountConfig.custodyPda,
      traderAccount: accountConfig.custodyTraderAccount,
      phoenixEnv: params.phoenixEnv,
      side: 'LONG',
      numBaseLots: params.openShortBaseLots,
      priceInTicks: params.perpCloseLimitTicks,
      reduceOnly: true,
      expectedRefTicks: params.perpRefTicks,
      requestedSlippageBps: accountConfig.maxSlippageBps,
      authNonce: nextNonce,
      policyVersion: accountConfig.policyVersion,
      accountRevision: effectiveRevision,
    });
    nextNonce += 1n;
  }

  let spotExitSwapIx: Instruction | undefined;
  if (params.spotExitQuote) {
    const bound = bindJupiterQuoteToManagedSwap({
      quote: params.spotExitQuote,
      policyMaxSlippageBps: accountConfig.maxSlippageBps,
      expectedInputMint: accountConfig.allowedWsolMint,
      expectedOutputMint: accountConfig.allowedUsdcMint,
      nowMs: params.nowMs,
    });
    spotExitSwapIx = buildExecuteJupiterSwapIx({
      programId: params.programId,
      actor: accountConfig.owner,
      accountConfigPda: params.accountConfigPda,
      custodyPda: accountConfig.custodyPda,
      custodySourceAta: params.custodyWsolAta,
      custodyDestAta: params.custodyUsdcAta,
      perpAssetMap: params.phoenixEnv.perpAssetMap,
      inputAmount: params.spotExitQuote.inAmountAtomic,
      minOutAmount: bound.minOutAmount,
      expectedInputMint: accountConfig.allowedWsolMint,
      expectedOutputMint: accountConfig.allowedUsdcMint,
      authNonce: nextNonce,
      policyVersion: accountConfig.policyVersion,
      accountRevision: effectiveRevision,
      swapIxData: bound.swapIxData,
      swapAccounts: bound.swapAccounts,
    });
    nextNonce += 1n;
  }

  let phoenixWithdrawToCustodyIx: Instruction | undefined;
  if (params.phoenixWithdrawableFakeUsdc && params.phoenixWithdrawableFakeUsdc > 0n) {
    phoenixWithdrawToCustodyIx = buildExecutePhoenixWithdrawToCustodyIx({
      programId: params.programId,
      actor: accountConfig.owner,
      accountConfigPda: params.accountConfigPda,
      custodyPda: accountConfig.custodyPda,
      custodyFakeUsdcAta: params.custodyFakeUsdcAta,
      custodyCanonicalAta: params.custodyCanonicalAta,
      traderAccount: accountConfig.custodyTraderAccount,
      phoenixEnv: params.phoenixEnv,
      amount: params.phoenixWithdrawableFakeUsdc,
      authNonce: nextNonce,
      policyVersion: accountConfig.policyVersion,
      accountRevision: effectiveRevision,
    });
    nextNonce += 1n;
  }

  const ownerWithdrawRemainingIxs: Instruction[] = [];
  if (params.custodyUsdcBalance && params.custodyUsdcBalance > 0n) {
    ownerWithdrawRemainingIxs.push(
      buildOwnerWithdrawSplIx({
        programId: params.programId,
        owner: accountConfig.owner,
        accountConfigPda: params.accountConfigPda,
        custodyPda: accountConfig.custodyPda,
        custodySourceAta: params.custodyUsdcAta,
        ownerDestAta: params.ownerUsdcAta,
        amount: params.custodyUsdcBalance,
      }),
    );
  }
  const expectedTotalFakeUsdc =
    (params.custodyFakeUsdcBalance ?? 0n) + (params.phoenixWithdrawableFakeUsdc ?? 0n);
  if (expectedTotalFakeUsdc > 0n) {
    ownerWithdrawRemainingIxs.push(
      buildOwnerWithdrawSplIx({
        programId: params.programId,
        owner: accountConfig.owner,
        accountConfigPda: params.accountConfigPda,
        custodyPda: accountConfig.custodyPda,
        custodySourceAta: params.custodyFakeUsdcAta,
        ownerDestAta: params.ownerFakeUsdcAta,
        amount: expectedTotalFakeUsdc,
      }),
    );
  }

  return {
    pauseAndRevokeIxs,
    reduceOnlyCloseIx,
    spotExitSwapIx,
    phoenixWithdrawToCustodyIx,
    ownerWithdrawRemainingIxs,
    expectedFinalNonce: nextNonce,
    expectedRevisionIncrement: revInc,
    revocationLeavesPositionsOpenNotice:
      'Pausing or revoking keeper delegation only stops future keeper CPIs; existing Phoenix positions and spot balances remain owned by Custody PDA until closed and withdrawn.',
  };
}
