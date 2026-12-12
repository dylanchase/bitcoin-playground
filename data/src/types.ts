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
export interface ChainSource {
  getTipHeight(): Promise<number>;
  getBlockHash(height: number): Promise<string>;
  /** Full serialized block. */
  getBlockHex(blockHash: string): Promise<string>;
  /** Full serialized transaction. */
  getTxHex(txid: string): Promise<string>;
  getMempoolTxids(): Promise<string[]>;
}
