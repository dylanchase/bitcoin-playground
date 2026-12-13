import type { ChainSource } from "./types";

export const MEMPOOL_SPACE_MAINNET = "https://mempool.space/api";

interface Options {
  /** Swap in another network, e.g. "https://mempool.space/signet/api". */
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
}

/** Read-only ChainSource backed by the public mempool.space REST API. */
export function createMempoolSpaceSource(options: Options = {}): ChainSource {
  const baseUrl = (options.baseUrl ?? MEMPOOL_SPACE_MAINNET).replace(/\/$/, "");
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);

  async function get(path: string): Promise<Response> {
    const res = await doFetch(`${baseUrl}${path}`);
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res;
  }

  const text = async (path: string) => (await get(path)).text();

  return {
    async getTipHeight() {
      return Number(await text("/blocks/tip/height"));
    },
    getBlockHash(height) {
      return text(`/block-height/${height}`);
    },
    getBlockHeaderHex(blockHash) {
      return text(`/block/${blockHash}/header`);
    },
    async getBlockStats(blockHash) {
      const info = (await (await get(`/block/${blockHash}`)).json()) as { tx_count: number; size: number; weight: number };
      return { txCount: info.tx_count, size: info.size, weight: info.weight };
    },
    async getBlockHex(blockHash) {
      const bytes = new Uint8Array(await (await get(`/block/${blockHash}/raw`)).arrayBuffer());
      return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    },
    getTxHex(txid) {
      return text(`/tx/${txid}/hex`);
    },
    async getMempoolTxids() {
      return (await get("/mempool/txids")).json() as Promise<string[]>;
    },
  };
}
