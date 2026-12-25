import type { FeePageTx, InterestingSource, ReplacementTree } from "./interesting";
import { MEMPOOL_SPACE_MAINNET } from "./mempoolSpace";

/** How many times to wait and retry when the API says "too many requests" (HTTP 429). */
export const MAX_RETRIES = 3;
/** The first wait when the API does not say how long; it doubles each time. */
export const FIRST_BACKOFF_SECONDS = 5;
/** Never wait longer than this for one retry. */
export const MAX_BACKOFF_SECONDS = 60;
/** Give up on one request after this long, so a stalled download cannot hold the page forever. Blocks are 1 to 2 MB. */
export const REQUEST_TIMEOUT_MS = 30_000;

interface Options {
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Told each time the client waits because the API asked it to slow down, so the page can say so. */
  onBackoff?: (seconds: number) => void;
  timeoutMs?: number;
}

/** How long to wait before retry number `attempt` (0-based): the server's Retry-After if it gave one, else doubling. */
export function backoffSeconds(attempt: number, retryAfter: string | null): number {
  const asked = retryAfter !== null && /^\d+$/.test(retryAfter.trim()) ? Number(retryAfter) : NaN;
  const seconds = Number.isFinite(asked) && asked > 0 ? asked : FIRST_BACKOFF_SECONDS * 2 ** attempt;
  return Math.min(MAX_BACKOFF_SECONDS, seconds);
}

/** Live data for the Interesting tab from the public mempool.space API. Read-only; callers make one request at a time. */
export function createMempoolSpaceInteresting(options: Options = {}): InterestingSource {
  const baseUrl = (options.baseUrl ?? MEMPOOL_SPACE_MAINNET).replace(/\/$/, "");
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const sleep = options.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;

  /**
   * One fetch that gives up after timeoutMs, with a plain message. The body is read inside the time limit too: fetch
   * resolves when the headers arrive, and a block download that stalls halfway must not hang.
   */
  async function fetchWithTimeout(path: string): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await doFetch(`${baseUrl}${path}`, { signal: controller.signal });
      const body = await res.arrayBuffer();
      return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
    } catch (e) {
      if (controller.signal.aborted) throw new Error(`${path.split("?")[0]}: no answer after ${Math.round(timeoutMs / 1000)} seconds`);
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  /** The response, or null on 404. Waits and retries on 429; other failures throw. */
  async function get(path: string): Promise<Response | null> {
    for (let attempt = 0; ; attempt++) {
      const res = await fetchWithTimeout(path);
      if (res.status === 404) return null;
      if (res.status === 429 && attempt < MAX_RETRIES) {
        const seconds = backoffSeconds(attempt, res.headers.get("Retry-After"));
        options.onBackoff?.(seconds);
        await sleep(seconds * 1000);
        continue;
      }
      if (res.status === 429) throw new Error("The API is asking us to slow down. Try again in a minute.");
      if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
      return res;
    }
  }
  async function need(path: string): Promise<Response> {
    const res = await get(path);
    if (!res) throw new Error(`${path}: not found`);
    return res;
  }

  return {
    async getTipHeight() {
      return Number(await (await need("/blocks/tip/height")).text());
    },
    async getBlockHash(height) {
      return (await (await need(`/block-height/${height}`)).text()).trim();
    },
    async getBlockBytes(hash) {
      return new Uint8Array(await (await need(`/block/${hash}/raw`)).arrayBuffer());
    },
    async getBlockTxsPage(hash, start) {
      const res = await get(`/block/${hash}/txs/${start}`);
      if (!res) return [];
      const txs = (await res.json()) as { txid: string; fee: number; weight: number; vout: { value: number }[] }[];
      return txs.map((t): FeePageTx => ({ txid: t.txid, fee: t.fee, weight: t.weight, outputValue: t.vout.reduce((n, o) => n + o.value, 0) }));
    },
    async getTxHeight(txid) {
      const res = await get(`/tx/${txid}/status`);
      if (!res) return null;
      const s = (await res.json()) as { confirmed: boolean; block_height?: number };
      return s.confirmed && typeof s.block_height === "number" ? s.block_height : null;
    },
    async getReplacements() {
      return (await (await need("/v1/replacements")).json()) as ReplacementTree[];
    },
  };
}
