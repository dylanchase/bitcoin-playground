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

/** A block for listing: its header and counts, without its transactions. */
export interface RecentBlock {
  height: number;
  hash: string;
  /** The 80-byte header, as hex. It may have been put together from separate fields, so check that it hashes to `hash`. */
  headerHex: string;
  stats: BlockStats;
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
   * The height of the block a transaction is in, or null if it is in none yet. Fails if that cannot be found out.
   * Optional: only mempool.space needs it, to know which rules an old spend was mined under.
   */
  getTxHeight?(txid: string): Promise<number | null>;
  /**
   * Blocks that are not on the chain this source follows, highest first. Optional: the sandbox has it, mempool.space has no
   * such list. A real node could answer it (Bitcoin Core's getchaintips lists the tips of side branches).
   */
  getStaleBlocks?(): Promise<StaleBlock[]>;
  /**
   * The newest blocks, newest first, in one request. Optional: for a source where each request costs something.
   * mempool.space has it (10 blocks); the sandbox answers from memory and does not need it.
   */
  getRecentBlocks?(): Promise<RecentBlock[]>;
  /**
   * The same source, whose requests are dropped when the signal is aborted: for a page the visitor may leave. Optional:
   * the sandbox answers at once, so it has nothing to drop.
   */
  withSignal?(signal: AbortSignal): ChainSource;
}
