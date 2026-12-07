import {
  applyFillToEpisode,
  applyFundingToEpisode,
  computeCapitalFlowAdjustedNetPnl,
  computeResidualBaseExposure,
  createEmptyEpisode,
  type EpisodeAttribution,
} from './accounting.js';
import { divideRound } from './money.js';

export type ReplayEvent =
  | {
      readonly eventId: string;
      readonly kind: 'DEPOSIT';
      readonly quoteAtomic: bigint;
    }
  | {
      readonly eventId: string;
      readonly kind: 'WITHDRAWAL';
      readonly quoteAtomic: bigint;
    }
  | {
      readonly eventId: string;
      readonly scope?: string;
      readonly kind: 'SPOT_FILL';
      readonly fillId: string;
      readonly side: 'BUY' | 'SELL';
      readonly baseQtyAtomic: bigint;
      readonly priceQuotePerBaseNum: bigint;
      readonly priceQuotePerBaseDen: bigint;
      readonly feeQuoteAtomic: bigint;
      readonly feeBaseAtomic: bigint;
    }
  | {
      readonly eventId: string;
      readonly scope?: string;
      readonly kind: 'PERP_FILL';
      readonly fillId: string;
      readonly side: 'BUY' | 'SELL';
      readonly baseQtyAtomic: bigint;
      readonly priceQuotePerBaseNum: bigint;
      readonly priceQuotePerBaseDen: bigint;
      readonly feeQuoteAtomic: bigint;
    }
  | {
      readonly eventId: string;
      readonly scope?: string;
      readonly kind: 'FUNDING_SETTLEMENT';
      readonly settlementId: string;
      /** Positive when received, negative when paid. */
      readonly signedQuoteAtomic: bigint;
    }
  | {
      readonly eventId: string;
      readonly kind: 'NETWORK_OR_FAILED_TX_FEE';
      readonly quoteAtomic: bigint;
    }
  | {
      readonly eventId: string;
      readonly kind: 'ADL_OR_EXTERNAL_PERP_REDUCTION';
      readonly closedShortBaseAtomic: bigint;
      readonly settlementPriceNum: bigint;
      readonly settlementPriceDen: bigint;
      readonly feeQuoteAtomic: bigint;
    }
  | {
      readonly eventId: string;
      readonly kind: 'MARK_PRICES';
      readonly spotPriceNum: bigint;
      readonly spotPriceDen: bigint;
      readonly perpPriceNum: bigint;
      readonly perpPriceDen: bigint;
    };

export interface ReplaySummary {
  readonly freeQuoteAtomic: bigint;
  readonly spotBaseAtomic: bigint;
  readonly signedPerpBaseAtomic: bigint;
  readonly residualBaseAtomic: bigint;
  readonly spotEpisode: EpisodeAttribution;
  readonly perpEpisode: EpisodeAttribution;
  readonly externalContributionsQuoteAtomic: bigint;
  readonly externalDistributionsQuoteAtomic: bigint;
  readonly totalFeesQuoteAtomic: bigint;
  readonly realizedFundingQuoteAtomic: bigint;
  readonly endingEquityQuoteAtomic: bigint;
  readonly capitalFlowAdjustedNetPnlQuoteAtomic: bigint;
  readonly decomposedNetPnlQuoteAtomic: bigint;
  readonly reconciliationDiscrepancyQuoteAtomic: bigint;
  readonly processedEventCount: number;
  readonly deduplicatedEventCount: number;
}

/**
 * Deterministically replay strategy cash flows, fills, funding, fees, and marks.
 * Reconciles capital-flow-adjusted equity Net PnL against decomposed PnL without double counting.
 */
export function runDeterministicReplay(
  events: readonly ReplayEvent[],
  initialMarkSpotNum = 0n,
  initialMarkSpotDen = 1n,
  initialMarkPerpNum = 0n,
  initialMarkPerpDen = 1n,
): ReplaySummary {
  const seenEventIds = new Set<string>();
  const seenEconomicKeys = new Set<string>();
  let deduplicatedEventCount = 0;

  let freeQuoteAtomic = 0n;
  let spotBaseAtomic = 0n;
  let signedPerpBaseAtomic = 0n;

  let spotCostBasisQuoteAtomic = 0n;
  let perpEntryNotionalQuoteAtomic = 0n; // signed: positive when short notional sold

  let spotEpisode = createEmptyEpisode();
  let perpEpisode = createEmptyEpisode();

  let externalContributionsQuoteAtomic = 0n;
  let externalDistributionsQuoteAtomic = 0n;
  let networkFeesQuoteAtomic = 0n;
  let realizedTradingPnlQuoteAtomic = 0n;
  let realizedFundingQuoteAtomic = 0n;

  let markSpotNum = initialMarkSpotNum;
  let markSpotDen = initialMarkSpotDen;
  let markPerpNum = initialMarkPerpNum;
  let markPerpDen = initialMarkPerpDen;

  for (const ev of events) {
    if (seenEventIds.has(ev.eventId)) {
      deduplicatedEventCount += 1;
      continue;
    }
    const economicKey =
      ev.kind === 'SPOT_FILL'
        ? `${ev.scope ?? 'default'}:spot_fill:${ev.fillId}`
        : ev.kind === 'PERP_FILL'
          ? `${ev.scope ?? 'default'}:perp_fill:${ev.fillId}`
          : ev.kind === 'FUNDING_SETTLEMENT'
            ? `${ev.scope ?? 'default'}:funding:${ev.settlementId}`
            : null;
    if (economicKey && seenEconomicKeys.has(economicKey)) {
      seenEventIds.add(ev.eventId);
      deduplicatedEventCount += 1;
      continue;
    }
    seenEventIds.add(ev.eventId);
    if (economicKey) seenEconomicKeys.add(economicKey);

    switch (ev.kind) {
      case 'DEPOSIT': {
        freeQuoteAtomic += ev.quoteAtomic;
        externalContributionsQuoteAtomic += ev.quoteAtomic;
        break;
      }
      case 'WITHDRAWAL': {
        freeQuoteAtomic -= ev.quoteAtomic;
        externalDistributionsQuoteAtomic += ev.quoteAtomic;
        break;
      }
      case 'SPOT_FILL': {
        spotEpisode = applyFillToEpisode(spotEpisode, {
          fillId: ev.fillId,
          side: ev.side,
          baseQtyAtomic: ev.baseQtyAtomic,
          priceQuotePerBaseNum: ev.priceQuotePerBaseNum,
          priceQuotePerBaseDen: ev.priceQuotePerBaseDen,
          feeQuoteAtomic: ev.feeQuoteAtomic,
          feeBaseAtomic: ev.feeBaseAtomic,
        });
        const quoteValue = divideRound(
          ev.baseQtyAtomic * ev.priceQuotePerBaseNum,
          ev.priceQuotePerBaseDen,
          'TRUNC',
        );
        if (ev.side === 'BUY') {
          const receivedBase = ev.baseQtyAtomic - ev.feeBaseAtomic;
          spotBaseAtomic += receivedBase;
          freeQuoteAtomic -= quoteValue + ev.feeQuoteAtomic;
          spotCostBasisQuoteAtomic += quoteValue;
          // Base-denominated fee reduces spot inventory without adding separate quote cash outflow;
          // its value is reflected in mark equity of remaining spotBaseAtomic.
        } else {
          const soldBase = ev.baseQtyAtomic;
          const priorSpot = spotBaseAtomic;
          const releasedBasis =
            priorSpot > 0n
              ? divideRound(spotCostBasisQuoteAtomic * soldBase, priorSpot, 'TRUNC')
              : 0n;
          spotBaseAtomic -= soldBase;
          spotCostBasisQuoteAtomic -= releasedBasis;
          freeQuoteAtomic += quoteValue - ev.feeQuoteAtomic;
          realizedTradingPnlQuoteAtomic += quoteValue - releasedBasis;
        }
        break;
      }
      case 'PERP_FILL': {
        perpEpisode = applyFillToEpisode(perpEpisode, {
          fillId: ev.fillId,
          side: ev.side,
          baseQtyAtomic: ev.baseQtyAtomic,
          priceQuotePerBaseNum: ev.priceQuotePerBaseNum,
          priceQuotePerBaseDen: ev.priceQuotePerBaseDen,
          feeQuoteAtomic: ev.feeQuoteAtomic,
          feeBaseAtomic: 0n,
        });
        const quoteNotional = divideRound(
          ev.baseQtyAtomic * ev.priceQuotePerBaseNum,
          ev.priceQuotePerBaseDen,
          'TRUNC',
        );
        freeQuoteAtomic -= ev.feeQuoteAtomic;
        if (ev.side === 'SELL') {
          // Opening/increasing short
          signedPerpBaseAtomic -= ev.baseQtyAtomic;
          perpEntryNotionalQuoteAtomic += quoteNotional;
        } else {
          // Closing/reducing short
          const absShort = -signedPerpBaseAtomic;
          const closedQty = ev.baseQtyAtomic <= absShort ? ev.baseQtyAtomic : absShort;
          const entryChunk =
            absShort > 0n
              ? divideRound(perpEntryNotionalQuoteAtomic * closedQty, absShort, 'TRUNC')
              : 0n;
          const exitChunk = divideRound(
            closedQty * ev.priceQuotePerBaseNum,
            ev.priceQuotePerBaseDen,
            'TRUNC',
          );
          signedPerpBaseAtomic += ev.baseQtyAtomic;
          perpEntryNotionalQuoteAtomic -= entryChunk;
          const pnl = entryChunk - exitChunk;
          freeQuoteAtomic += pnl;
          realizedTradingPnlQuoteAtomic += pnl;
        }
        break;
      }
      case 'ADL_OR_EXTERNAL_PERP_REDUCTION': {
        const absShort = -signedPerpBaseAtomic;
        const closedQty =
          ev.closedShortBaseAtomic <= absShort ? ev.closedShortBaseAtomic : absShort;
        const entryChunk =
          absShort > 0n
            ? divideRound(perpEntryNotionalQuoteAtomic * closedQty, absShort, 'TRUNC')
            : 0n;
        const settleChunk = divideRound(
          closedQty * ev.settlementPriceNum,
          ev.settlementPriceDen,
          'TRUNC',
        );
        signedPerpBaseAtomic += closedQty;
        perpEntryNotionalQuoteAtomic -= entryChunk;
        const pnl = entryChunk - settleChunk;
        freeQuoteAtomic += pnl - ev.feeQuoteAtomic;
        realizedTradingPnlQuoteAtomic += pnl;
        networkFeesQuoteAtomic += ev.feeQuoteAtomic;
        break;
      }
      case 'FUNDING_SETTLEMENT': {
        perpEpisode = applyFundingToEpisode(perpEpisode, {
          settlementId: ev.settlementId,
          signedQuoteAtomic: ev.signedQuoteAtomic,
        });
        freeQuoteAtomic += ev.signedQuoteAtomic;
        realizedFundingQuoteAtomic += ev.signedQuoteAtomic;
        break;
      }
      case 'NETWORK_OR_FAILED_TX_FEE': {
        freeQuoteAtomic -= ev.quoteAtomic;
        networkFeesQuoteAtomic += ev.quoteAtomic;
        break;
      }
      case 'MARK_PRICES': {
        markSpotNum = ev.spotPriceNum;
        markSpotDen = ev.spotPriceDen;
        markPerpNum = ev.perpPriceNum;
        markPerpDen = ev.perpPriceDen;
        break;
      }
    }
  }

  const spotMarkValue = divideRound(spotBaseAtomic * markSpotNum, markSpotDen, 'TRUNC');
  const unrealizedSpotPnl = spotMarkValue - spotCostBasisQuoteAtomic;

  // For short perp (signedPerpBaseAtomic < 0), unrealized PnL = entryNotional - absShort * markPerp
  const absShort = signedPerpBaseAtomic < 0n ? -signedPerpBaseAtomic : 0n;
  const perpMarkNotional = divideRound(absShort * markPerpNum, markPerpDen, 'TRUNC');
  const unrealizedPerpPnl = perpEntryNotionalQuoteAtomic - perpMarkNotional;

  const endingEquityQuoteAtomic = freeQuoteAtomic + spotMarkValue + unrealizedPerpPnl;

  const capitalFlowAdjustedNetPnlQuoteAtomic = computeCapitalFlowAdjustedNetPnl({
    startingEquityQuoteAtomic: 0n,
    endingEquityQuoteAtomic,
    externalContributionsQuoteAtomic,
    externalDistributionsQuoteAtomic,
  });

  const totalFeesQuoteAtomic =
    spotEpisode.totalFeesQuoteAtomic +
    perpEpisode.totalFeesQuoteAtomic +
    networkFeesQuoteAtomic;

  const decomposedNetPnlQuoteAtomic =
    realizedFundingQuoteAtomic +
    realizedTradingPnlQuoteAtomic +
    unrealizedSpotPnl +
    unrealizedPerpPnl -
    totalFeesQuoteAtomic;

  return {
    freeQuoteAtomic,
    spotBaseAtomic,
    signedPerpBaseAtomic,
    residualBaseAtomic: computeResidualBaseExposure({
      spotBaseAtomic,
      signedPerpBaseAtomic,
    }),
    spotEpisode,
    perpEpisode,
    externalContributionsQuoteAtomic,
    externalDistributionsQuoteAtomic,
    totalFeesQuoteAtomic,
    realizedFundingQuoteAtomic,
    endingEquityQuoteAtomic,
    capitalFlowAdjustedNetPnlQuoteAtomic,
    decomposedNetPnlQuoteAtomic,
    reconciliationDiscrepancyQuoteAtomic:
      capitalFlowAdjustedNetPnlQuoteAtomic - decomposedNetPnlQuoteAtomic,
    processedEventCount: seenEventIds.size,
    deduplicatedEventCount,
  };
}
