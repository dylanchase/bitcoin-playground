import { describe, expect, it } from "vitest";
import { emptyCounts, hexToBytes, parseTransaction, scanTransaction, type BlockScan } from "@playground/engine";
import {
  HIGH_FEE_RATE,
  HIGH_FEE_SATS,
  LOOKUP_BUDGET,
  MAX_BLOCKS,
  OLD_COIN_BLOCKS,
  type FeePageTx,
  type InterestingSource,
  type ReplacementTree,
  blocksToYears,
  createBudget,
  createScanCache,
  highFeesIn,
  lookUpHighFees,
  lookUpOldCoins,
  oldCoinCandidates,
  scanRecentBlocks,
  summarizeReplacement,
} from "./interesting";
import { backoffSeconds, createMempoolSpaceInteresting } from "./mempoolSpaceInteresting";
import blocks from "../../engine/src/fixtures/real-blocks.json";
import interesting from "../../engine/src/fixtures/real-interesting.json";
import feePageRaw from "./fixtures/interesting/block-981572-txs-0.json";
import replacements from "./fixtures/interesting/replacements.json";
import olderReplacements from "./fixtures/feeMarket/replacements.json";
import txStatus from "./fixtures/interesting/tx-status.json";
import minedReplacements from "./fixtures/interesting/replacements-mined.json";

/** The recorded first page of block 981572, as the client turns it into FeePageTx. */
const feePage: FeePageTx[] = (feePageRaw as { txid: string; fee: number; weight: number; vout: { value: number }[] }[]).map((t) => ({
  txid: t.txid,
  fee: t.fee,
  weight: t.weight,
  outputValue: t.vout.reduce((n, o) => n + o.value, 0),
}));
const BLOCK_981572 = "00000000000000000001e8c786f64eab4d0f0ba5242373879db4cf58b675fc53";

/** A source over recorded real data that counts every request. */
function fakeSource(over: Partial<InterestingSource> = {}) {
  const calls: string[] = [];
  const byHeight = new Map(blocks.map((b) => [Number(b.height), b]));
  const source: InterestingSource = {
    async getTipHeight() {
      calls.push("tip");
      return 740041;
    },
    async getBlockHash(h) {
      calls.push(`hash ${h}`);
      const b = byHeight.get(h);
      if (!b) throw new Error(`no fixture block at ${h}`);
      return b.hash;
    },
    async getBlockBytes(hash) {
      calls.push(`block ${hash.slice(-6)}`);
      return hexToBytes(blocks.find((b) => b.hash === hash)!.hex);
    },
    async getBlockTxsPage(hash) {
      calls.push(`page ${hash.slice(-6)}`);
      return feePage;
    },
    async getTxHeight(txid) {
      calls.push(`status ${txid.slice(0, 6)}`);
      return txStatus.block_height;
    },
    async getReplacements() {
      calls.push("replacements");
      return replacements as ReplacementTree[];
    },
    ...over,
  };
  return { source, calls };
}

/** A one-block scan made from a real transaction, as if its block held only that. */
function scanOf(kindStart: string, hash = "aa".repeat(32)): BlockScan {
  const f = interesting.find((x) => x.kind.startsWith(kindStart))!;
  const counts = emptyCounts();
  return { hash, height: f.height, time: 0, findings: scanTransaction(parseTransaction(f.hex), f.height, 1, counts), counts };
}

describe("scanning recent blocks", () => {
  it("scans newest first, checks each block's hash, and reports each as it lands", async () => {
    const { source, calls } = fakeSource();
    const seen: number[] = [];
    // The fixture has only one block at the tip height, so ask for one.
    const scans = await scanRecentBlocks(source, { count: 1, onBlock: (s) => seen.push(s.height!) });
    expect(scans.map((s) => s.height)).toEqual([740041]);
    expect(seen).toEqual([740041]);
    expect(calls).toEqual(["tip", "hash 740041", expect.stringMatching(/^block /)]);
  });

  it("downloads a block only once: the second time it is one request for the hash", async () => {
    const { source, calls } = fakeSource();
    const cache = createScanCache();
    await scanRecentBlocks(source, { count: 1, cache });
    calls.length = 0;
    await scanRecentBlocks(source, { count: 1, cache });
    expect(calls).toEqual(["tip", "hash 740041"]);
  });

  it("refuses a block that does not hash to what was asked for", async () => {
    const other = blocks.find((b) => Number(b.height) === 520085)!;
    const { source } = fakeSource({ getBlockBytes: async () => hexToBytes(other.hex) });
    await expect(scanRecentBlocks(source, { count: 1 })).rejects.toThrow(/hashes to/);
  });

  it("never scans more than the limit", async () => {
    const { source, calls } = fakeSource({ getBlockHash: async (h) => (calls.push(`hash ${h}`), blocks.at(-2)!.hash) });
    await scanRecentBlocks(source, { count: 50, cache: createScanCache() }).catch(() => {});
    expect(calls.filter((c) => c.startsWith("hash")).length).toBeLessThanOrEqual(MAX_BLOCKS);
  });

  it("forgets the oldest scans past its size", () => {
    const cache = createScanCache(2);
    for (const h of ["a", "b", "c"]) cache.set({ ...scanOf("big mover"), hash: h });
    expect([cache.get("a"), cache.get("b"), cache.get("c")].map(Boolean)).toEqual([false, true, true]);
  });
});

describe("high fees", () => {
  it("finds the overpayers in a real block's first page, and not the coinbase", () => {
    const found = highFeesIn(feePage, BLOCK_981572, 981572);
    // The page held 1,092.6 sat/vB (281,079 sats) and 502.3 sat/vB (55,000 sats); everything else was 301.6 or lower.
    expect(found.map((f) => Math.round(f.rate))).toEqual([1093, 302, 502]);
    expect(found.every((f) => f.steep && !f.large)).toBe(true);
    expect(found.some((f) => f.fee === 0)).toBe(false);
    expect(found[0]).toMatchObject({ fee: 281_079, blockHash: BLOCK_981572, height: 981572 });
  });

  it("flags a large fee at any rate, and passes ordinary ones", () => {
    const page: FeePageTx[] = [
      { txid: "a", fee: HIGH_FEE_SATS, weight: 400_000, outputValue: 1 }, // 5 sat/vB but 0.005 BTC
      { txid: "b", fee: 1_000, weight: 600, outputValue: 1 }, // 6.7 sat/vB
      { txid: "c", fee: HIGH_FEE_RATE * 100, weight: 400, outputValue: 1 }, // exactly the rate
    ];
    expect(highFeesIn(page, "h", 1).map((f) => [f.txid, f.large, f.steep])).toEqual([
      ["a", true, false],
      ["c", false, true],
    ]);
  });

  it("checks one page per block within the budget, caches it, and says what it skipped", async () => {
    const { source, calls } = fakeSource();
    const scans = [scanOf("big mover", "01".repeat(32)), scanOf("big mover", "02".repeat(32)), scanOf("big mover", "03".repeat(32))];
    const cache = new Map();
    const budget = createBudget(2);
    const first = await lookUpHighFees(source, scans, budget, cache);
    expect(first).toMatchObject({ checked: 2, skipped: 1 });
    expect(calls.filter((c) => c.startsWith("page"))).toHaveLength(2);
    expect(first.found[0]!.fee).toBe(281_079); // largest first

    calls.length = 0;
    const again = await lookUpHighFees(source, scans, createBudget(0), cache);
    expect(again).toMatchObject({ checked: 2, skipped: 1 });
    expect(calls).toEqual([]);
  });
});

describe("old coins", () => {
  it("works out age in blocks and years", () => {
    expect(OLD_COIN_BLOCKS).toBe(5 * 52_560);
    expect(blocksToYears(OLD_COIN_BLOCKS)).toBe(5);
  });

  it("does not call recently created coins old (real big mover, real status of what it spends)", async () => {
    const { source, calls } = fakeSource();
    const result = await lookUpOldCoins(source, [scanOf("big mover")], createBudget());
    // It spends from block 981440 and was mined in 981574: 134 blocks, under a day.
    expect(calls).toEqual(["status 988e0f"]);
    expect(result).toEqual({ found: [], checked: 1, candidates: 1 });
  });

  it("finds coins at least five years old, oldest first", async () => {
    const scan = scanOf("big mover");
    const { source } = fakeSource({ getTxHeight: async () => scan.height! - OLD_COIN_BLOCKS - 10 });
    const { found } = await lookUpOldCoins(source, [scan], createBudget());
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ ageBlocks: OLD_COIN_BLOCKS + 10, prevTxid: "988e0f41193870daa55286ba90640a89faea0183dd7b2514675d33d161671d20" });
  });

  it("skips coins it could not date (unconfirmed or unknown)", async () => {
    const { source } = fakeSource({ getTxHeight: async () => null });
    expect((await lookUpOldCoins(source, [scanOf("big mover")], createBudget())).found).toEqual([]);
  });

  it("only checks big movers with few inputs, and stops cleanly when the budget runs out", async () => {
    const scans = Array.from({ length: 50 }, (_, i) => scanOf("big mover", i.toString(16).padStart(64, "0")));
    // Same transaction in every block: its one parent is looked up once, then cached.
    expect(oldCoinCandidates(scans)).toHaveLength(50);
    const { source, calls } = fakeSource();
    const r = await lookUpOldCoins(source, scans, createBudget(LOOKUP_BUDGET));
    expect(calls).toHaveLength(1);
    expect(r.checked).toBe(50);

    const { source: s2, calls: c2 } = fakeSource();
    const none = await lookUpOldCoins(s2, scans, createBudget(0));
    expect(c2).toEqual([]);
    expect(none).toEqual({ found: [], checked: 0, candidates: 50 });

    expect(oldCoinCandidates([scanOf("consolidation")])).toEqual([]); // not a big mover
  });

  it("skips a mover too costly for what is left of the budget, and still checks cheaper ones after it", async () => {
    const big = scanOf("big mover", "01".repeat(32));
    const f = big.findings[0]!;
    if (f.kind !== "big-mover") throw new Error("fixture changed");
    // The same real transaction, as if it spent from five transactions and moved more (so it is checked first).
    const costly: BlockScan = { ...big, hash: "02".repeat(32), findings: [{ ...f, txid: "ff".repeat(32), score: f.score + 1, spends: ["a1", "a2", "a3", "a4", "a5"].map((x) => x.repeat(32)) }] };
    const { source, calls } = fakeSource();
    const r = await lookUpOldCoins(source, [costly, big], createBudget(2));
    expect(calls).toEqual(["status 988e0f"]);
    expect(r).toMatchObject({ checked: 1, candidates: 2 });
  });
});

describe("replacements", () => {
  const trees = replacements as ReplacementTree[];

  it("summarises a real full-RBF chain: four versions, each paying a little more", () => {
    const tree = trees.find((t) => t.tx.txid.startsWith("e5ccb27e31"))!;
    const s = summarizeReplacement(tree);
    expect(s).toMatchObject({ versions: 4, delaySeconds: 1036, totalSeconds: 1798222464 - 1798218696, extraFee: 19, fullRbf: true, mined: false });
    expect(s.previous.map((p) => p.txid.slice(0, 10))).toEqual(["836561015f"]);
    expect(s.original.txid.slice(0, 10)).toBe("e7d0db801f");
    expect(s.rateFactor).toBeCloseTo(99 / 80, 5);
    // 12,149 sats out became 12,130: the extra 19 sats of fee came out of the outputs.
    expect(s).toMatchObject({ valueChange: -19, feeFromOutputs: true });
  });

  it("summarises a signalled replacement and knows when it was mined", () => {
    const signalled = trees.filter((t) => !t.fullRbf).map(summarizeReplacement);
    expect(signalled.length).toBeGreaterThan(0);
    expect(signalled.every((s) => !s.fullRbf && s.extraFee > 0 && s.rateFactor > 1)).toBe(true);
    expect(trees.filter((t) => t.mined).map(summarizeReplacement).every((s) => s.mined)).toBe(true);
  });

  it("uses each version's own fee rate, and notes when mempool.space reports a different one", () => {
    const trees2 = minedReplacements as ReplacementTree[];
    // Recorded live: 27 sats became 114 for the same 139.5 vB, reported as 0.152 and 0.179 sat/vB.
    const s = summarizeReplacement(trees2.find((t) => t.tx.txid.startsWith("b5e90bca"))!);
    expect(s.latest.ownRate).toBeCloseTo(114 / 139.5, 6);
    expect(s.rateFactor).toBeCloseTo(114 / 27, 6);
    expect(s.effectiveDiffers).toBe(true);
    expect(s.mined).toBe(true);
    // The first recording's rates are fee / vsize exactly.
    expect(summarizeReplacement(trees.find((t) => t.tx.txid.startsWith("e5ccb27e31"))!).effectiveDiffers).toBe(false);
  });

  it("copes with a mined entry that has no first-seen time on the new version", () => {
    const tree = (minedReplacements as ReplacementTree[]).find((t) => t.tx.time === undefined)!;
    const s = summarizeReplacement(tree);
    expect(s.latest.time).toBe(Math.round(tree.time));
    expect(Number.isFinite(s.delaySeconds)).toBe(true);
    // Same fee, same size, same total out: something other than the fee changed, and nothing came "out of the outputs".
    expect(s).toMatchObject({ extraFee: 0, valueChange: 0, feeFromOutputs: false, rateFactor: 1 });
  });

  it("works on the earlier recording too (a five-version chain)", () => {
    const s = summarizeReplacement((olderReplacements as ReplacementTree[])[0]!);
    expect(s).toMatchObject({ versions: 5, extraFee: 15, delaySeconds: 174, fullRbf: false });
  });
});

describe("the mempool.space client", () => {
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });

  it("reads a fee page, a status, and treats 404 as nothing", async () => {
    const urls: string[] = [];
    const client = createMempoolSpaceInteresting({
      fetch: async (url) => {
        urls.push(String(url));
        if (String(url).endsWith("/txs/0")) return json(feePageRaw);
        if (String(url).endsWith("/tx/988e0f41193870daa55286ba90640a89faea0183dd7b2514675d33d161671d20/status")) return json(txStatus);
        return new Response("Transaction not found", { status: 404 });
      },
    });
    expect((await client.getBlockTxsPage(BLOCK_981572, 0))[1]).toEqual(feePage[1]);
    expect(await client.getTxHeight("988e0f41193870daa55286ba90640a89faea0183dd7b2514675d33d161671d20")).toBe(981440);
    expect(await client.getTxHeight("00".repeat(32))).toBeNull();
    expect(urls[0]).toBe(`https://mempool.space/api/block/${BLOCK_981572}/txs/0`);
  });

  it("an unconfirmed transaction has no height", async () => {
    const client = createMempoolSpaceInteresting({ fetch: async () => json({ confirmed: false }) });
    expect(await client.getTxHeight("ab".repeat(32))).toBeNull();
  });

  it("backs off on 429, says so, and then succeeds", async () => {
    let n = 0;
    const waits: number[] = [];
    const slept: number[] = [];
    const client = createMempoolSpaceInteresting({
      fetch: async () => (n++ < 2 ? json({}, 429, n === 1 ? { "Retry-After": "7" } : {}) : new Response("981600")),
      sleep: async (ms) => void slept.push(ms),
      onBackoff: (s) => waits.push(s),
    });
    expect(await client.getTipHeight()).toBe(981600);
    expect(waits).toEqual([7, 10]); // the server's 7, then 5 × 2^1
    expect(slept).toEqual([7000, 10000]);
  });

  it("gives up after a few 429s with a plain message", async () => {
    const client = createMempoolSpaceInteresting({ fetch: async () => json({}, 429), sleep: async () => {} });
    await expect(client.getTipHeight()).rejects.toThrow(/slow down/);
  });

  it("gives up on a request that never answers, with a plain message", async () => {
    const client = createMempoolSpaceInteresting({
      timeoutMs: 20,
      // A fetch that hangs until it is aborted, as a stalled download would.
      fetch: (_url, init) => new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))),
    });
    await expect(client.getTipHeight()).rejects.toThrow("/blocks/tip/height: no answer after 0 seconds");
  });

  it("also gives up when the headers arrive but the body stalls", async () => {
    const client = createMempoolSpaceInteresting({
      timeoutMs: 20,
      fetch: async (_url, init) =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new Uint8Array([1, 2, 3])); // part of a block, then nothing more
              init?.signal?.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
            },
          }),
        ),
    });
    await expect(client.getBlockBytes("00".repeat(32))).rejects.toThrow(/no answer after/);
  });

  it("caps and doubles the wait", () => {
    expect([0, 1, 2, 3].map((a) => backoffSeconds(a, null))).toEqual([5, 10, 20, 40]);
    expect(backoffSeconds(9, null)).toBe(60);
    expect(backoffSeconds(0, "3600")).toBe(60);
    expect(backoffSeconds(0, "Wed, 21 Oct 2026 07:28:00 GMT")).toBe(5); // a date is not followed; the doubling is
  });
});
