import { createMempoolCache, createMempoolSpaceFeeMarket, createMempoolSpaceSource } from "@playground/data";

/** The one shared connection to the public chain API. */
export const source = createMempoolSpaceSource();

/** Live fee-market data from the same API. */
export const market = createMempoolSpaceFeeMarket();

/**
 * One shared snapshot of the mempool for every page, so the fee table, a watched payment and a recreated scenario agree,
 * and the API is asked about once a minute at most (unless the user presses Refresh).
 */
export const mempoolCache = createMempoolCache(market);
