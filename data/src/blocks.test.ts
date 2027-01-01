import { describe, expect, it } from "vitest";
import { parseBlockHeader } from "@playground/engine";
import { createApiClient } from "./apiClient";
import { checkBlockDifficulty, fetchAndCheckBlock, fetchRecentBlocks, forPage } from "./blocks";
import recorded from "./fixtures/blocks/blocks-982488.json";
import { createMempoolSpaceSource } from "./mempoolSpace";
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

/** The newest 10 blocks, as `GET https://mempool.space/api/blocks` sent them on 2026-12-31 at 17:02 UTC. */
describe("the latest blocks in one request, on a recorded real response", () => {
  type Raw = (typeof recorded)[number];
  function api(list: unknown) {
    const urls: string[] = [];
    const client = createApiClient({
      baseUrl: "",
      fetch: async (url) => {
        urls.push(String(url));
        return new Response(JSON.stringify(list));
      },
    });
    return { source: createMempoolSpaceSource(client), urls };
  }
  const changed = (i: number, change: Partial<Raw>) => recorded.map((b, j) => (i === j ? { ...b, ...change } : b));

  it("lists them, newest first, with one request", async () => {
    const { source: s, urls } = api(recorded);
    const list = await fetchRecentBlocks(s, 10);
    expect(urls).toEqual(["/blocks"]);
    expect(list.map((b) => b.height)).toEqual([982488, 982487, 982486, 982485, 982484, 982483, 982482, 982481, 982480, 982479]);
    expect(list[0]).toMatchObject({ hash: recorded[0]!.id, stats: { txCount: 3710, size: 1572248, weight: 3993083 } });
    expect(await fetchRecentBlocks(s, 3)).toHaveLength(3);
  });

  it("rebuilds the same header that /block/:hash/header sent for the newest one", async () => {
    // Recorded at the same time.
    const header =
      "00a07c32e1cd5f1895edf5e176fa49db6ea1c16f008e4f4b95c10100000000000000000039899a3c66de3bcb4bd7fa5bdb53333533159ecf309d03595b04014845ba687ff288366bda3802179cbfa3bf";
    expect((await api(recorded).source.getRecentBlocks!())[0]!.headerHex).toBe(header);
  });

  it.each([
    ["version", { version: 1 }],
    ["time", { timestamp: recorded[4]!.timestamp + 1 }],
    ["bits", { bits: recorded[4]!.bits + 1 }],
    ["nonce", { nonce: 0 }],
    ["merkle root", { merkle_root: "00".repeat(32) }],
    ["previous block", { previousblockhash: "00".repeat(32) }],
    ["id", { id: "00".repeat(32) }],
  ])("refuses a list with a wrong %s", async (_name, change) => {
    await expect(fetchRecentBlocks(api(changed(4, change)).source)).rejects.toThrow(/hashes to/);
  });

  it("refuses a list with a gap, a wrong height, or nothing in it", async () => {
    await expect(fetchRecentBlocks(api(recorded.filter((_, i) => i !== 4)).source)).rejects.toThrow(/does not follow/);
    await expect(fetchRecentBlocks(api(changed(4, { height: 1 })).source)).rejects.toThrow(/does not follow/);
    await expect(fetchRecentBlocks(api([]).source)).rejects.toThrow(/empty/);
  });

  it("drops its requests when the page's signal is aborted; a source that cannot is used as it is", async () => {
    const { source: s, urls } = api(recorded);
    const page = new AbortController();
    page.abort();
    await expect(fetchRecentBlocks(forPage(s, page.signal))).rejects.toMatchObject({ name: "AbortError" });
    expect(urls).toEqual([]);
    const plain = source();
    expect(forPage(plain, page.signal)).toBe(plain);
  });
});
