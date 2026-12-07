import { divideRound } from './money.js';

export interface EquityInputs {
  readonly startingEquityQuoteAtomic: bigint;
  readonly endingEquityQuoteAtomic: bigint;
  readonly externalContributionsQuoteAtomic: bigint;
  readonly externalDistributionsQuoteAtomic: bigint;
}

/**
 * Capital-flow-adjusted Net PnL:
 * Net PnL = endingEquity - startingEquity - externalContributions + externalDistributions
 */
export function computeCapitalFlowAdjustedNetPnl(inputs: EquityInputs): bigint {
  return (
    inputs.endingEquityQuoteAtomic -
    inputs.startingEquityQuoteAtomic -
    inputs.externalContributionsQuoteAtomic +
    inputs.externalDistributionsQuoteAtomic
  );
}

export interface ExposureInputs {
  readonly spotBaseAtomic: bigint;
  /** Signed perp contract quantity in base atomic units (short is negative). */
  readonly signedPerpBaseAtomic: bigint;
  readonly perpBaseMultiplierNum?: bigint;
  readonly perpBaseMultiplierDen?: bigint;
}

/**
 * Signed residual base exposure = spotBase + signedPerpBase * multiplier.
 * Positive means net long; negative means net short; zero means delta-matched.
 */
export function computeResidualBaseExposure(inputs: ExposureInputs): bigint {
  const num = inputs.perpBaseMultiplierNum ?? 1n;
  const den = inputs.perpBaseMultiplierDen ?? 1n;
  const scaledPerp =
    num === 1n && den === 1n
      ? inputs.signedPerpBaseAtomic
      : divideRound(inputs.signedPerpBaseAtomic * num, den, 'TRUNC');
  return inputs.spotBaseAtomic + scaledPerp;
}

export interface FillRecord {
  readonly fillId: string;
  readonly side: 'BUY' | 'SELL';
  readonly baseQtyAtomic: bigint;
  readonly priceQuotePerBaseNum: bigint;
  readonly priceQuotePerBaseDen: bigint;
  readonly feeQuoteAtomic: bigint;
  /** Fee paid in base asset (reduces net received base on spot buy). */
  readonly feeBaseAtomic: bigint;
}

export interface EpisodeAttribution {
  readonly netBaseQtyAtomic: bigint;
  readonly weightedAvgEntryNum: bigint;
  readonly weightedAvgEntryDen: bigint;
  readonly totalFeesQuoteAtomic: bigint;
  readonly realizedFundingQuoteAtomic: bigint;
  readonly seenFillIds: readonly string[];
  readonly seenFundingIds: readonly string[];
}

export function createEmptyEpisode(): EpisodeAttribution {
  return {
    netBaseQtyAtomic: 0n,
    weightedAvgEntryNum: 0n,
    weightedAvgEntryDen: 1n,
    totalFeesQuoteAtomic: 0n,
    realizedFundingQuoteAtomic: 0n,
    seenFillIds: [],
    seenFundingIds: [],
  };
}

/**
 * Apply a fill idempotently using moving weighted-average entry attribution.
 * Fees are tracked separately; base-denominated fees reduce net received base.
 */
export function applyFillToEpisode(
  episode: EpisodeAttribution,
  fill: FillRecord,
): EpisodeAttribution {
  if (episode.seenFillIds.includes(fill.fillId)) {
    return episode;
  }

  const effectiveBase =
    fill.side === 'BUY'
      ? fill.baseQtyAtomic - fill.feeBaseAtomic
      : -fill.baseQtyAtomic;

  const newNetBase = episode.netBaseQtyAtomic + effectiveBase;

  let newAvgNum = episode.weightedAvgEntryNum;
  let newAvgDen = episode.weightedAvgEntryDen;

  if (fill.side === 'BUY' && effectiveBase > 0n && episode.netBaseQtyAtomic >= 0n) {
    const oldCost = divideRound(
      episode.netBaseQtyAtomic * episode.weightedAvgEntryNum,
      episode.weightedAvgEntryDen,
      'TRUNC',
    );
    const fillCost = divideRound(
      fill.baseQtyAtomic * fill.priceQuotePerBaseNum,
      fill.priceQuotePerBaseDen,
      'TRUNC',
    );
    if (newNetBase > 0n) {
      newAvgNum = oldCost + fillCost;
      newAvgDen = newNetBase;
    }
  } else if (newNetBase === 0n) {
    newAvgNum = 0n;
    newAvgDen = 1n;
  }

  return {
    ...episode,
    netBaseQtyAtomic: newNetBase,
    weightedAvgEntryNum: newAvgNum,
    weightedAvgEntryDen: newAvgDen,
    totalFeesQuoteAtomic: episode.totalFeesQuoteAtomic + fill.feeQuoteAtomic,
    seenFillIds: [...episode.seenFillIds, fill.fillId],
  };
}

export interface FundingSettlement {
  readonly settlementId: string;
  /** Positive when received by this account; negative when paid. */
  readonly signedQuoteAtomic: bigint;
}

/**
 * Apply a settled funding event idempotently.
 */
export function applyFundingToEpisode(
  episode: EpisodeAttribution,
  funding: FundingSettlement,
): EpisodeAttribution {
  if (episode.seenFundingIds.includes(funding.settlementId)) {
    return episode;
  }
  return {
    ...episode,
    realizedFundingQuoteAtomic:
      episode.realizedFundingQuoteAtomic + funding.signedQuoteAtomic,
    seenFundingIds: [...episode.seenFundingIds, funding.settlementId],
  };
}
