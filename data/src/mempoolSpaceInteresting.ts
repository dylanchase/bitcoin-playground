import type { FeePageTx, InterestingSource, ReplacementTree } from "./interesting";
import type { Requester } from "./apiClient";

/** Live data for the Interesting tab from the public mempool.space API. Read-only. */
export function createMempoolSpaceInteresting({ get, need }: Requester): InterestingSource {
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
