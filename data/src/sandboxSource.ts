import { analyzeBlock, bytesToHex, REGTEST_BITS, serializeBlockHeader } from "@playground/engine";
import type { SandboxChain } from "@playground/sim";
import type { ChainSource } from "./types";

/**
 * Presents a sandbox chain as a `ChainSource`, so everything that can show the real chain (the block pages,
 * the transaction decoder) can show the private one without knowing the difference.
 */
export function createSandboxSource(chain: SandboxChain): ChainSource {
  const need = <T>(value: T | undefined, what: string): T => {
    if (value === undefined) throw new Error(`${what} not found in the sandbox`);
    return value;
  };
  return {
    getTipHeight: async () => chain.height,
    getBlockHash: async (height) => need(chain.getBlock(height), `block ${height}`).hash,
    getBlockHeaderHex: async (hash) => bytesToHex(serializeBlockHeader(need(chain.getBlock(hash), `block ${hash}`).block.header)),
    getBlockStats: async (hash) => {
      const b = need(chain.getBlock(hash), `block ${hash}`);
      const raw = chain.rawBlock(hash)!;
      const { weight } = analyzeBlock(b.block, b.height, { powLimitBits: REGTEST_BITS });
      return { txCount: b.block.transactions.length, size: raw.length, weight };
    },
    getBlockHex: async (hash) => bytesToHex(need(chain.rawBlock(hash), `block ${hash}`)),
    getTxHex: async (txid) => bytesToHex(need(chain.rawTransaction(txid), `transaction ${txid}`)),
    getMempoolTxids: async () => [...chain.mempool.keys()],
    getStaleBlocks: async () =>
      chain
        .staleBlocks()
        .reverse()
        .map((b) => ({ hash: b.hash, height: b.height, winner: chain.getBlock(b.height)?.hash ?? null, checked: b.checked })),
  };
}
