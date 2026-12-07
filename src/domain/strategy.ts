import { computeResidualBaseExposure } from './accounting.js';
import type { HedgePolicyState, StrategyLifecycle } from './types.js';

export interface QuoteSnapshot {
  readonly quoteId: string;
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
  readonly spotPriceQuotePerBaseNum: bigint;
  readonly spotPriceQuotePerBaseDen: bigint;
  readonly perpPriceQuotePerBaseNum: bigint;
  readonly perpPriceQuotePerBaseDen: bigint;
  readonly expectedFundingBps: bigint;
}

export interface PairPositionState {
  readonly spotBaseAtomic: bigint;
  /** Signed perp base atomic (short is negative). */
  readonly signedPerpBaseAtomic: bigint;
  readonly unresolvedOrderCount: number;
  readonly venueCollateralQuoteAtomic: bigint;
  readonly maintenanceMarginQuoteAtomic: bigint;
  readonly ownerAcceptedResidualDisposition: boolean;
}

export interface StrategyState {
  readonly strategyId: string;
  readonly lifecycle: StrategyLifecycle;
  readonly position: PairPositionState;
  readonly hedgePolicyState: HedgePolicyState;
  readonly marginPolicyState: HedgePolicyState;
}

export class InvalidLifecycleTransitionError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'InvalidLifecycleTransitionError';
  }
}

const ALLOWED_TRANSITIONS: Record<StrategyLifecycle, readonly StrategyLifecycle[]> = {
  PROPOSED: ['FUNDING', 'ABORTED'],
  FUNDING: ['ENTERING', 'ABORTED'],
  ENTERING: ['OPEN', 'EXITING', 'ABORTED'],
  OPEN: ['ADJUSTING', 'EXITING'],
  ADJUSTING: ['OPEN', 'EXITING'],
  EXITING: ['CLOSED'],
  CLOSED: [],
  ABORTED: [],
};

export function transitionStrategyLifecycle(
  state: StrategyState,
  target: StrategyLifecycle,
): StrategyState {
  const allowed = ALLOWED_TRANSITIONS[state.lifecycle];
  if (!allowed.includes(target)) {
    throw new InvalidLifecycleTransitionError(
      'INVALID_STRATEGY_TRANSITION',
      `Cannot transition strategy from ${state.lifecycle} to ${target}`,
    );
  }

  const residual = computeResidualBaseExposure({
    spotBaseAtomic: state.position.spotBaseAtomic,
    signedPerpBaseAtomic: state.position.signedPerpBaseAtomic,
  });

  if (target === 'ABORTED') {
    if (
      state.position.spotBaseAtomic !== 0n ||
      state.position.signedPerpBaseAtomic !== 0n ||
      state.position.unresolvedOrderCount > 0
    ) {
      throw new InvalidLifecycleTransitionError(
        'CANNOT_ABORT_WITH_EXPOSURE',
        'ABORTED applies only when no position or unresolved order exists',
      );
    }
  }

  if (target === 'CLOSED') {
    if (state.position.unresolvedOrderCount > 0) {
      throw new InvalidLifecycleTransitionError(
        'UNRESOLVED_ORDERS_REMAIN',
        'Cannot mark strategy CLOSED while unresolved orders exist',
      );
    }
    if (residual !== 0n && !state.position.ownerAcceptedResidualDisposition) {
      throw new InvalidLifecycleTransitionError(
        'RESIDUAL_EXPOSURE_REMAINS',
        `Cannot mark strategy CLOSED with residual base exposure ${residual.toString()} without owner disposition`,
      );
    }
    if (
      (state.position.spotBaseAtomic !== 0n || state.position.signedPerpBaseAtomic !== 0n) &&
      !state.position.ownerAcceptedResidualDisposition
    ) {
      throw new InvalidLifecycleTransitionError(
        'LEGS_NOT_CLOSED',
        'Cannot mark strategy CLOSED while spot or perp leg remains open without owner disposition',
      );
    }
  }

  return {
    ...state,
    lifecycle: target,
  };
}

/**
 * Evaluate hedge exposure policy independently of margin policy.
 */
export function evaluateHedgePolicy(
  position: PairPositionState,
  maxAbsResidualBaseAtomic: bigint,
  dataKnown: boolean,
): HedgePolicyState {
  if (!dataKnown) return 'UNKNOWN';
  const residual = computeResidualBaseExposure({
    spotBaseAtomic: position.spotBaseAtomic,
    signedPerpBaseAtomic: position.signedPerpBaseAtomic,
  });
  const absResidual = residual < 0n ? -residual : residual;
  return absResidual <= maxAbsResidualBaseAtomic ? 'WITHIN_POLICY' : 'OUTSIDE_POLICY';
}

/**
 * Evaluate margin health independently of hedge quantity balance.
 * Matched linear quantities can still fall OUTSIDE_POLICY on margin.
 */
export function evaluateMarginPolicy(
  position: PairPositionState,
  minBufferBps: bigint,
  dataKnown: boolean,
): HedgePolicyState {
  if (!dataKnown) return 'UNKNOWN';
  if (position.maintenanceMarginQuoteAtomic === 0n) {
    return 'WITHIN_POLICY';
  }
  const required =
    position.maintenanceMarginQuoteAtomic +
    (position.maintenanceMarginQuoteAtomic * minBufferBps) / 10_000n;
  return position.venueCollateralQuoteAtomic >= required
    ? 'WITHIN_POLICY'
    : 'OUTSIDE_POLICY';
}
