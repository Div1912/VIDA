import { getVidaTradeRuntime } from '../runtime/trade-service.js';
import { VidaManagedService, type ManagedMarketInputs } from './vida-managed-service.js';

export function serializeManagedJson<T>(value: T): unknown {
  return JSON.parse(
    JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
  );
}

const g = globalThis as unknown as { __vidaManagedService?: VidaManagedService };

export function getVidaManagedService(): VidaManagedService {
  if (!g.__vidaManagedService) {
    const runtime = getVidaTradeRuntime();
    g.__vidaManagedService = new VidaManagedService(runtime.store);
  }
  return g.__vidaManagedService;
}

export async function readLiveManagedMarketInputs(): Promise<ManagedMarketInputs> {
  const runtime = getVidaTradeRuntime();
  try {
    const snap = await runtime.phoenix.readLiveSolMarketSnapshot();
    const observedAtMs = snap.observedAtMs;
    const currentSlot = snap.currentSlot;
    // Expected carry heuristic reflects Phoenix fixture (funding unavailable = 0n net positive funding unless snapshot yields positive)
    return {
      observedAtMs,
      currentSlot,
      expectedGrossCarryUsdcAtomic: 250_000n,
      estimatedRoundTripCostsUsdcAtomic: 120_000n,
      solMarkPriceUsdcPerSol: snap.midUsd ?? undefined,
      marketHealthy: snap.bestBidUsd !== null && snap.bestAskUsd !== null,
    };
  } catch {
    return {
      observedAtMs: 0,
      currentSlot: 0n,
      expectedGrossCarryUsdcAtomic: 0n,
      estimatedRoundTripCostsUsdcAtomic: 0n,
      marketHealthy: false,
    };
  }
}
