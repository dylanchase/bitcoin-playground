import type { MempoolSummary } from "./feeMarket";
import type { FeeMarketSource, TxInfo } from "./watch";
import type { Requester } from "./apiClient";

/** Live network data from the public mempool.space API. Read-only. */
export function createMempoolSpaceFeeMarket({ get, need }: Requester): FeeMarketSource {
  return {
    async getMempool(): Promise<MempoolSummary> {
      const m = (await (await need("/mempool")).json()) as { count: number; vsize: number; fee_histogram: [number, number][] };
      return { count: m.count, vsize: m.vsize, histogram: m.fee_histogram };
    },
    async getTransaction(txid): Promise<TxInfo | null> {
      const res = await get(`/tx/${txid}`);
      if (!res) return null;
      const t = (await res.json()) as {
        txid: string;
        fee: number;
        weight: number;
        status: { confirmed: boolean; block_height?: number; block_hash?: string; block_time?: number };
      };
      const s = t.status;
      return {
        txid: t.txid,
        fee: t.fee,
        weight: t.weight,
        vsize: t.weight / 4,
        status: s.confirmed ? { confirmed: true, height: s.block_height!, hash: s.block_hash!, time: s.block_time! } : { confirmed: false },
      };
    },
    async getCpfp(txid) {
      const res = await get(`/v1/cpfp/${txid}`);
      if (!res) return null;
      const body = (await res.json()) as { effectiveFeePerVsize?: number; ancestors?: unknown[]; descendants?: unknown[]; bestDescendant?: unknown };
      // `descendants` can be empty while `bestDescendant` names one child, so count that one.
      const descendants = body.descendants?.length ? body.descendants.length : body.bestDescendant ? 1 : 0;
      return { effectiveRate: body.effectiveFeePerVsize ?? null, ancestors: body.ancestors?.length ?? 0, descendants };
    },
    async getFirstSeen(txid) {
      const res = await get(`/v1/transaction-times?txId[]=${txid}`);
      if (!res) return null;
      const times = (await res.json()) as number[];
      return times[0] ? times[0] : null;
    },
    async getReplacement(txid) {
      const res = await get(`/v1/tx/${txid}/rbf`);
      if (!res) return null;
      const body = (await res.json()) as { replacements?: { tx: { txid: string } } | null };
      return body.replacements?.tx.txid ?? null;
    },
    async getTipHeight() {
      return Number(await (await need("/blocks/tip/height")).text());
    },
  };
}
