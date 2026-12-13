import { describe, expect, it } from "vitest";
import { parseBlockHeader } from "@playground/engine";
import { checkBlockDifficulty, fetchAndCheckBlock, fetchRecentBlocks } from "./blocks";
import epochs from "../../engine/src/fixtures/real-epochs.json";
import pairs from "../../engine/src/fixtures/real-header-pairs.json";
import type { ChainSource } from "./types";
import blocks from "../../engine/src/fixtures/real-blocks.json";

/** A tiny pretend chain made of real blocks. */
function source(): ChainSource {
  const byHeight = new Map(blocks.map((b) => [b.height, b]));
  const byHash = new Map(blocks.map((b) => [b.hash, b]));
  return {
    getTipHeight: async () => 586,
    getBlockHash: async (h) => byHeight.get(h)?.hash ?? (() => { throw new Error("no block " + h); })(),
    getBlockHeaderHex: async (hash) => byHash.get(hash)!.hex.slice(0, 160),
    getBlockStats: async (hash) => ({ txCount: byHash.get(hash)!.meta.txCount, size: byHash.get(hash)!.meta.size, weight: byHash.get(hash)!.meta.weight }),
    getBlockHex: async (hash) => byHash.get(hash)!.hex,
    getTxHex: async () => { throw new Error("not needed"); },
    getMempoolTxids: async () => [],
  };
}

describe("blocks", () => {
  it("fetches and checks a whole block", async () => {
    const fx = blocks.find((b) => b.height === 586)!;
    const { analysis } = await fetchAndCheckBlock(source(), fx.hash, 586);
    expect(analysis.valid).toBe(true);
    expect(analysis.txids).toHaveLength(3);
  });

  it("refuses a block that is not the one asked for", async () => {
    const s = source();
    const lying: ChainSource = { ...s, getBlockHex: async () => blocks.find((b) => b.height === 170)!.hex };
    await expect(fetchAndCheckBlock(lying, blocks.find((b) => b.height === 586)!.hash)).rejects.toThrow(/not the/);
  });

  it("lists recent blocks newest first, with headers and counts", async () => {
    // Pretend heights 0, 1, 2 are three of the real blocks.
    const chain = [blocks[0]!, blocks[1]!, blocks[2]!];
    const s: ChainSource = { ...source(), getTipHeight: async () => 2, getBlockHash: async (h) => chain[h]!.hash };
    const list = await fetchRecentBlocks(s, 2);
    expect(list.map((b) => b.height)).toEqual([2, 1]);
    expect(list[0]!.hash).toBe(chain[2]!.hash);
    expect(list[0]!.header.bits).toBe(chain[2]!.meta.bits);
    expect(list[0]!.stats.txCount).toBe(3);
    expect((await fetchRecentBlocks(s, 10)).map((b) => b.height)).toEqual([2, 1, 0]); // never below the genesis block
  });
});

describe("checking the difficulty against the chain", () => {
  /** A chain source that knows only some real headers, by height. */
  function headers(list: { height: number; hash: string; header: string }[]): ChainSource {
    const byHeight = new Map(list.map((h) => [h.height, h]));
    const byHash = new Map(list.map((h) => [h.hash, h]));
    return {
      getTipHeight: async () => 0,
      getBlockHash: async (h) => byHeight.get(h)?.hash ?? (() => { throw new Error("no header at " + h); })(),
      getBlockHeaderHex: async (hash) => byHash.get(hash)!.header,
      getBlockStats: async () => ({ txCount: 0, size: 0, weight: 0 }),
      getBlockHex: async () => "",
      getTxHex: async () => "",
      getMempoolTxids: async () => [],
    };
  }

  it("passes a block in the middle of a period, using the one before it", async () => {
    const [prev, cur] = pairs[3]!;
    const result = await checkBlockDifficulty(headers([prev!, cur!]), cur!.height, parseBlockHeader(cur!.header).header);
    expect(result).toMatchObject({ name: "Difficulty", ok: true });
    expect(result.detail).toMatch(/cannot change/);
  });

  it("passes a retarget block, using the headers either side of the period", async () => {
    const e = epochs[5]!;
    const result = await checkBlockDifficulty(headers([{ height: e.height - 2016, ...e.first }, { height: e.height - 1, ...e.last }, { height: e.height, ...e.next }]), e.height, parseBlockHeader(e.next.header).header);
    expect(result.ok).toBe(true);
    expect(result.detail).toMatch(/recalculated/);
  });

  it("fails a header that claims easier difficulty than it is allowed", async () => {
    const [prev, cur] = pairs[3]!;
    const header = { ...parseBlockHeader(cur!.header).header, bits: parseBlockHeader(cur!.header).header.bits + 1 };
    expect((await checkBlockDifficulty(headers([prev!, cur!]), cur!.height, header)).ok).toBe(false);
  });

  it("checks the first block", async () => {
    const genesis = blocks[0]!;
    expect((await checkBlockDifficulty(headers([]), 0, parseBlockHeader(genesis.hex.slice(0, 160)).header)).ok).toBe(true);
  });
});
