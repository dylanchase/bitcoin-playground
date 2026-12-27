/**
 * Where chain data comes from. The explorer and the sandbox both talk to this
 * interface; only the implementation differs:
 *
 *   - live network: read-only, via a public API (see mempoolSpace.ts)
 *   - sandbox:      a simulated regtest chain driven by the engine (later)
 *
 * Everything is raw hex on purpose. Decoding is the engine's job, so the UI
 * can show the same three-level view (plain English / fields / hex) for both.
 * Hashes and txids are in display order (the way humans see them).
 */
/** What a block contains, without the block itself. */
export interface BlockStats {
  txCount: number;
  /** Bytes, including witness data. */
  size: number;
  weight: number;
}

/** A block the source knows of that is not on the chain it follows: it lost a race for its height. */
export interface StaleBlock {
  hash: string;
  /** The height it competed for. */
  height: number;
  /** The block at that height on the chain the source follows: the one that won. null if that chain is not that tall. */
  winner: string | null;
  /**
   * `full`: it was on the chain once, so every transaction in it was checked against the coins. `header`: the source never
   * switched to its branch, so only the checks that need no coins were made (proof of work, merkle root, structure, size).
   */
  checked: "full" | "header";
}

export interface ChainSource {
  getTipHeight(): Promise<number>;
  getBlockHash(height: number): Promise<string>;
  /** The 80-byte block header, as hex. Cheap: use this to list blocks without downloading them. */
  getBlockHeaderHex(blockHash: string): Promise<string>;
  /** Counts a header does not contain. A real node can answer these too (getblockheader and getblockstats). */
  getBlockStats(blockHash: string): Promise<BlockStats>;
  /** Full serialized block. */
  getBlockHex(blockHash: string): Promise<string>;
  /** Full serialized transaction. */
  getTxHex(txid: string): Promise<string>;
  getMempoolTxids(): Promise<string[]>;
  /**
   * Blocks that are not on the chain this source follows, highest first. Optional: the sandbox has it, mempool.space has no
   * such list. A real node could answer it (Bitcoin Core's getchaintips lists the tips of side branches).
   */
  getStaleBlocks?(): Promise<StaleBlock[]>;
}
