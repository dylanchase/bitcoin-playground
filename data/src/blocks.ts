import {
  analyzeBlock,
  parseBlock,
  parseBlockHeader,
  type Block,
  type BlockAnalysis,
  type BlockHeader,
} from "@playground/engine";
import type { BlockStats, ChainSource } from "./types";

/** Fetches and parses just a block's 80-byte header. The hash is checked against what the source claims. */
export async function fetchBlockHeader(source: ChainSource, blockHash: string): Promise<BlockHeader> {
  return parseBlockHeader((await source.getBlockHeaderHex(blockHash)).trim()).header;
}

export interface BlockSummary {
  height: number;
  hash: string;
  header: BlockHeader;
  stats: BlockStats;
}

/**
 * The most recent blocks, newest first. Each is a header plus counts, so this stays light however big the blocks
 * are. Headers are parsed here, not trusted: the block's hash is recomputed from them by the caller.
 */
export async function fetchRecentBlocks(source: ChainSource, count = 10, fromHeight?: number): Promise<BlockSummary[]> {
  const tip = fromHeight ?? (await source.getTipHeight());
  const heights = Array.from({ length: Math.min(count, tip + 1) }, (_, i) => tip - i);
  return Promise.all(
    heights.map(async (height) => {
      const hash = await source.getBlockHash(height);
      const [header, stats] = await Promise.all([fetchBlockHeader(source, hash), source.getBlockStats(hash)]);
      return { height, hash, header, stats };
    }),
  );
}

export interface LoadedBlock {
  block: Block;
  analysis: BlockAnalysis;
}

/** Downloads a whole block and checks it in the caller's own browser: merkle root, proof of work and so on. */
export async function fetchAndCheckBlock(
  source: ChainSource,
  blockHash: string,
  height?: number,
  options: { powLimitBits?: number } = {},
): Promise<LoadedBlock> {
  const block = parseBlock(await source.getBlockHex(blockHash));
  const analysis = analyzeBlock(block, height, options);
  if (analysis.hash !== blockHash) {
    throw new Error(`The source sent a block that hashes to ${analysis.hash}, not the ${blockHash} that was asked for.`);
  }
  return { block, analysis };
}
