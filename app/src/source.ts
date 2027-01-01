import { createApiClient, createMempoolCache, createMempoolSpaceFeeMarket, createMempoolSpaceSource } from "@playground/data";
import { API_ERRORS } from "./content/api";

/** The one connection to the public API. Everything the site asks goes through its queue, one request at a time. */
export const api = createApiClient({ text: API_ERRORS });

/** The public chain. */
export const source = createMempoolSpaceSource(api);

/** Live fee-market data. With a signal, its requests are dropped when the visitor leaves the page. */
export const marketFor = (signal: AbortSignal) => createMempoolSpaceFeeMarket(api.with({ signal }));

/**
 * One shared snapshot of the mempool for every page, so the fee table, a watched payment and a recreated scenario agree,
 * and the API is asked about once a minute at most (unless the user presses Refresh). Its requests are never dropped, since
 * another page may be waiting for the same one.
 */
export const mempoolCache = createMempoolCache(createMempoolSpaceFeeMarket(api));
