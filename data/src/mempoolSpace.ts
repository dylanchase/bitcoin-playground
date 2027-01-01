import { bytesToHex, serializeBlockHeader } from "@playground/engine";
import type { Requester } from "./apiClient";
import type { ChainSource } from "./types";

/** One block in the reply of `GET /blocks`: every header field, and the counts. */
interface ApiBlock {
  id: string;
  height: number;
  version: number;
  timestamp: number;
  bits: number;
  nonce: number;
  merkle_root: string;
  /** null for the genesis block. */
  previousblockhash: string | null;
  tx_count: number;
  size: number;
  weight: number;
}

/** Read-only ChainSource backed by the public mempool.space REST API. */
export function createMempoolSpaceSource(api: Requester): ChainSource {
  const text = async (path: string) => (await api.need(path)).text();

  return {
    async getTipHeight() {
      return Number(await text("/blocks/tip/height"));
    },
    async getRecentBlocks() {
      const list = (await (await api.need("/blocks")).json()) as ApiBlock[];
      return list.map((b) => ({
        height: b.height,
        hash: b.id,
        // Rebuilt from its fields, so that the caller can hash it and see whether they are true.
        headerHex: bytesToHex(
          serializeBlockHeader({
            version: b.version,
            prevBlockHash: b.previousblockhash ?? "00".repeat(32),
            merkleRoot: b.merkle_root,
            time: b.timestamp,
            bits: b.bits,
            nonce: b.nonce,
          }),
        ),
        stats: { txCount: b.tx_count, size: b.size, weight: b.weight },
      }));
    },
    getBlockHash(height) {
      return text(`/block-height/${height}`);
    },
    getBlockHeaderHex(blockHash) {
      return text(`/block/${blockHash}/header`);
    },
    async getBlockStats(blockHash) {
      const info = (await (await api.need(`/block/${blockHash}`)).json()) as { tx_count: number; size: number; weight: number };
      return { txCount: info.tx_count, size: info.size, weight: info.weight };
    },
    async getBlockHex(blockHash) {
      const bytes = new Uint8Array(await (await api.need(`/block/${blockHash}/raw`)).arrayBuffer());
      return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    },
    getTxHex(txid) {
      return text(`/tx/${txid}/hex`);
    },
    async getTxHeight(txid) {
      const status = (await (await api.need(`/tx/${txid}/status`)).json()) as { confirmed?: boolean; block_height?: number };
      // Only a clear "not confirmed" counts as one: anything else unexpected is a failure, not an answer.
      if (status.confirmed === false) return null;
      if (status.confirmed !== true || typeof status.block_height !== "number") throw new Error("the API did not say which block it is in");
      return status.block_height;
    },
    async getMempoolTxids() {
      return (await api.need("/mempool/txids")).json() as Promise<string[]>;
    },
    withSignal: (signal) => createMempoolSpaceSource(api.with({ signal })),
  };
}
