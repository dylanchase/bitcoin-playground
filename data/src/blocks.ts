import {
  analyzeBlock,
  blockHash as hashHeader,
  checkDifficultyRule,
  RETARGET_INTERVAL,
  type BlockCheck,
  parseBlock,
  parseBlockHeader,
  type Block,
  type BlockAnalysis,
  type BlockHeader,
} from "@playground/engine";
import type { BlockStats, ChainSource, RecentBlock, StaleBlock } from "./types";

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

/** The source, set to drop its requests when the signal is aborted, if it can. */
export function forPage(source: ChainSource, signal: AbortSignal): ChainSource {
  return source.withSignal?.(signal) ?? source;
}

/**
 * The newest blocks from a source that lists them in one request. The fields are not trusted: each header must hash to its
 * block's id, and each block must be the parent of the one above it.
 */
function listedBlocks(list: RecentBlock[], count: number): BlockSummary[] {
  if (list.length === 0) throw new Error("The source sent an empty list of blocks.");
  const blocks = list.slice(0, count).map(({ height, hash, headerHex, stats }) => ({ height, hash, header: parseBlockHeader(headerHex).header, stats }));
  blocks.forEach((b, i) => {
    const actual = hashHeader(b.header);
    if (actual !== b.hash) throw new Error(`The source sent a header for block ${b.height} that hashes to ${actual}, not ${b.hash}.`);
    const above = blocks[i - 1];
    if (above && (above.header.prevBlockHash !== b.hash || above.height !== b.height + 1)) {
      throw new Error(`The source sent a list in which block ${above.height} does not follow the one below it.`);
    }
  });
  return blocks;
}

/**
 * The most recent blocks, newest first. Each is a header plus counts, so this stays light however big the blocks
 * are. Headers are parsed here, not trusted: see `listedBlocks`, and otherwise the caller recomputes the hash.
 */
export async function fetchRecentBlocks(source: ChainSource, count = 10, fromHeight?: number): Promise<BlockSummary[]> {
  if (source.getRecentBlocks && fromHeight === undefined) return listedBlocks(await source.getRecentBlocks(), count);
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

/** A stale block with its header and counts, for listing. */
export type StaleSummary = BlockSummary & StaleBlock;

/**
 * Blocks the source knows of that lost a race for their height, highest first, each with its header and counts. null when
 * the source keeps no such list (mempool.space does not), so the caller shows nothing rather than "none".
 */
export async function fetchStaleBlocks(source: ChainSource): Promise<StaleSummary[] | null> {
  if (!source.getStaleBlocks) return null;
  const stale = await source.getStaleBlocks();
  return Promise.all(
    stale.map(async (s) => {
      const [header, stats] = await Promise.all([fetchBlockHeader(source, s.hash), source.getBlockStats(s.hash)]);
      return { ...s, header, stats };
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

/**
 * Checks that a block's difficulty is the one the rules require at its height, which proof of work alone cannot tell you.
 * It needs the previous block's header, and at the first block of a 2016-block period the header from 2016 blocks earlier
 * too: two small downloads. Real (mainnet) rules; a test chain does not retarget.
 */
export async function checkBlockDifficulty(source: ChainSource, height: number, header: BlockHeader): Promise<BlockCheck> {
  const headerAt = async (h: number) => fetchBlockHeader(source, await source.getBlockHash(h));
  if (height === 0) {
    const v = checkDifficultyRule({ height, bits: header.bits });
    return { name: "Difficulty", ok: v.ok, detail: v.detail };
  }
  const prev = await headerAt(height - 1);
  const start = height % RETARGET_INTERVAL === 0 ? await headerAt(height - RETARGET_INTERVAL) : undefined;
  const v = checkDifficultyRule({ height, bits: header.bits, prevBits: prev.bits, prevTime: prev.time, periodStartTime: start?.time });
  return { name: "Difficulty", ok: v.ok, detail: v.detail };
}
