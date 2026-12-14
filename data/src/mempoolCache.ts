import type { MempoolSummary } from "./feeMarket";

export interface MempoolCache {
  /** The mempool summary, reusing a recent one unless `force` is set. Simultaneous callers share one request. `fetchedAt` says when it really was fetched. */
  get(options?: { force?: boolean }): Promise<MempoolSummary>;
}

/**
 * One shared, slow-moving copy of the mempool for everything on the page, so the fee table and a watched payment come
 * from the same snapshot and the public API is asked at most once a minute (unless the user presses Refresh).
 */
export function createMempoolCache(source: { getMempool(): Promise<MempoolSummary> }, maxAgeMs = 60_000, now: () => number = Date.now): MempoolCache {
  let cached: MempoolSummary | null = null;
  let inFlight: Promise<MempoolSummary> | null = null;
  return {
    get(options = {}) {
      if (!options.force && cached && now() - cached.fetchedAt! < maxAgeMs) return Promise.resolve(cached);
      inFlight ??= source
        .getMempool()
        .then((value) => {
          cached = { ...value, fetchedAt: now() };
          return cached;
        })
        .finally(() => {
          inFlight = null;
        });
      return inFlight;
    },
  };
}
