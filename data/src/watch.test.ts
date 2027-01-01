import { describe, expect, it } from "vitest";
import { createApiClient, RateLimitedError } from "./apiClient";
import { createMempoolCache } from "./mempoolCache";
import { createMempoolSpaceFeeMarket } from "./mempoolSpaceFeeMarket";
import { BLOCK_VSIZE, type FeeHistogram } from "./feeMarket";
import { type FeeMarketSource, type TxInfo, type WatchState, checkTxid, observeTransaction, watchTransaction } from "./watch";
import mempool from "./fixtures/feeMarket/mempool.json";
import txPending from "./fixtures/feeMarket/tx-unconfirmed.json";
import txConfirmed from "./fixtures/feeMarket/tx-confirmed.json";
import cpfp from "./fixtures/feeMarket/cpfp.json";
import times from "./fixtures/feeMarket/times.json";
import rbf from "./fixtures/feeMarket/rbf-replaced.json";

const TXID = "ab".repeat(32);
const MB = BLOCK_VSIZE;

describe("txid check", () => {
  it("accepts 64 hex characters in any case, with spaces around", () => {
    expect(checkTxid(`  ${"AB".repeat(32)} `)).toBe(TXID);
    expect(checkTxid("abc")).toBeNull();
    expect(checkTxid("zz".repeat(32))).toBeNull();
    expect(checkTxid("")).toBeNull();
  });
});

/** A source that answers from a script of states, and counts what it was asked. */
function fakeSource(script: { tx?: () => TxInfo | null; tip?: number; replacement?: string | null; histogram?: FeeHistogram; failMempool?: boolean }) {
  const calls = { mempool: 0, tx: 0, firstSeen: 0 };
  const source: FeeMarketSource = {
    async getMempool() {
      calls.mempool++;
      if (script.failMempool) throw new Error("mempool: HTTP 429");
      return { count: 1, vsize: 5 * MB, histogram: script.histogram ?? [[10, MB], [2, 4 * MB]] };
    },
    async getTransaction() {
      calls.tx++;
      return script.tx ? script.tx() : null;
    },
    async getCpfp() {
      return null;
    },
    async getFirstSeen() {
      calls.firstSeen++;
      return 1_700_000_000;
    },
    async getReplacement() {
      return script.replacement ?? null;
    },
    async getTipHeight() {
      return script.tip ?? 100;
    },
  };
  return { source, calls };
}

const pending = (fee = 280): TxInfo => ({ txid: TXID, fee, weight: 560, vsize: 140, status: { confirmed: false } });
const confirmedAt = (height: number): TxInfo => ({ txid: TXID, fee: 280, weight: 560, vsize: 140, status: { confirmed: true, height, hash: "cd".repeat(32), time: 1_700_000_500 } });

describe("one look at a transaction", () => {
  const deps = (source: FeeMarketSource) => ({ source, histogram: async () => (await source.getMempool()).histogram, now: () => 7 });

  it("places a waiting payment in the queue", async () => {
    const { source } = fakeSource({ tx: () => pending(280) }); // 2 sat/vB, with 4 MB at that rate and 1 MB above
    const state = await observeTransaction(TXID, deps(source));
    expect(state).toMatchObject({ kind: "pending", feeRate: 2, effectiveRate: 2, firstSeen: 1_700_000_000, updatedAt: 7 });
    if (state.kind !== "pending") throw new Error();
    // 1 MB at 10 sat/vB is certainly ahead; half of the 4 MB bin at 2 sat/vB is counted: 3 MB ahead, so the fourth block.
    expect(state.position).toMatchObject({ bytesAhead: 3 * MB, block: 4, firstBlock: 2, lastBlock: 5, uncertainty: 2 * MB });
    expect(state.nextBlockRate).toBe(10);
  });

  it("uses the child-pays-for-parent rate when there is one", async () => {
    const { source } = fakeSource({ tx: () => pending(280) });
    source.getCpfp = async () => ({ effectiveRate: 12, ancestors: 0, descendants: 1 });
    const state = await observeTransaction(TXID, deps(source));
    expect(state).toMatchObject({ kind: "pending", feeRate: 2, effectiveRate: 12, relatives: { ancestors: 0, descendants: 1 } });
    if (state.kind === "pending") expect(state.position.block).toBe(1);
  });

  it("says when the parents and children could not be looked up, and uses the payment's own rate", async () => {
    const { source } = fakeSource({ tx: () => pending(280) });
    source.getCpfp = async () => Promise.reject(new Error("HTTP 500"));
    expect(await observeTransaction(TXID, deps(source))).toMatchObject({ kind: "pending", effectiveRate: 2, relatives: "failed" });
    source.getCpfp = async () => null; // a plain "not found" is an answer
    expect(await observeTransaction(TXID, deps(source))).toMatchObject({ kind: "pending", effectiveRate: 2, relatives: null });
  });

  it("stops asking when it is rate limited, even by an optional lookup", async () => {
    const limited = async () => Promise.reject(new RateLimitedError("slow down"));
    const waiting = fakeSource({ tx: () => pending(280) });
    waiting.source.getCpfp = limited;
    await expect(observeTransaction(TXID, deps(waiting.source))).rejects.toThrow("slow down");
    expect(waiting.calls.firstSeen).toBe(0);
    const missing = fakeSource({});
    missing.source.getReplacement = limited;
    await expect(observeTransaction(TXID, deps(missing.source))).rejects.toThrow("slow down");
  });

  it("reports a confirmed payment with its confirmation count", async () => {
    const { source } = fakeSource({ tx: () => confirmedAt(98), tip: 100 });
    expect(await observeTransaction(TXID, deps(source))).toMatchObject({ kind: "confirmed", height: 98, confirmations: 3 });
    const fresh = fakeSource({ tx: () => confirmedAt(100), tip: 100 });
    expect(await observeTransaction(TXID, deps(fresh.source))).toMatchObject({ kind: "confirmed", confirmations: 1 });
  });

  it("says a payment is missing, and names its replacement when there is one", async () => {
    expect(await observeTransaction(TXID, deps(fakeSource({ replacement: "ef".repeat(32) }).source))).toEqual({ kind: "missing", replacedBy: "ef".repeat(32), updatedAt: 7 });
    expect(await observeTransaction(TXID, deps(fakeSource({}).source))).toMatchObject({ kind: "missing", replacedBy: null });
    expect(await observeTransaction(TXID, deps(fakeSource({ replacement: TXID }).source))).toMatchObject({ replacedBy: null });
  });

  it("does not ask for the first-seen time again", async () => {
    const { source, calls } = fakeSource({ tx: () => pending() });
    const first = await observeTransaction(TXID, deps(source));
    await observeTransaction(TXID, { ...deps(source), previous: first });
    expect(calls.firstSeen).toBe(1);
  });
});

/** Timers we control, so the polling can be tested without waiting. */
function manualTimers() {
  const queue: { fn: () => void; ms: number; id: number }[] = [];
  let next = 1;
  return {
    setTimer: (fn: () => void, ms: number) => {
      queue.push({ fn, ms, id: next });
      return next++;
    },
    clearTimer: (h: unknown) => {
      const i = queue.findIndex((t) => t.id === h);
      if (i >= 0) queue.splice(i, 1);
    },
    pending: () => queue.map((t) => t.ms),
    fire: async () => {
      const t = queue.shift();
      t?.fn();
      await settle();
    },
  };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("watching a transaction", () => {
  function run(script: Parameters<typeof fakeSource>[0], options: Parameters<typeof watchTransaction>[3] = {}) {
    const timers = manualTimers();
    const fake = fakeSource(script);
    const states: WatchState[] = [];
    let clock = 0;
    const watch = watchTransaction(fake.source, TXID, (s) => states.push(s), { ...timers, now: () => clock, ...options });
    return { ...fake, timers, states, watch, tick: (ms: number) => (clock += ms) };
  }

  it("rejects a malformed id without calling the network", async () => {
    const states: WatchState[] = [];
    const { source, calls } = fakeSource({});
    watchTransaction(source, "nope", (s) => states.push(s));
    await settle();
    expect(states).toEqual([{ kind: "invalid", reason: expect.stringContaining("64 characters") }]);
    expect(calls.tx).toBe(0);
  });

  it("looks right away, then every 30 seconds while the payment waits", async () => {
    const t = run({ tx: () => pending() });
    await settle();
    expect(t.states.map((s) => s.kind)).toEqual(["checking", "pending"]);
    expect(t.timers.pending()).toEqual([30_000]);
    await t.timers.fire();
    expect(t.states).toHaveLength(3);
    expect(t.calls.tx).toBe(2);
  });

  it("shares the fee histogram for a minute", async () => {
    const t = run({ tx: () => pending() });
    await settle();
    t.tick(30_000);
    await t.timers.fire(); // 30 s after the first look: still cached
    expect(t.calls.mempool).toBe(1);
    t.tick(31_000);
    await t.timers.fire(); // 61 s: refreshed
    expect(t.calls.mempool).toBe(2);
  });

  it("goes from waiting to confirmed, slows down, counts confirmations and stops at six", async () => {
    let height: number | null = null;
    const t = run({ tx: () => (height === null ? pending() : confirmedAt(height)), tip: 100 });
    await settle();
    expect(t.states.at(-1)?.kind).toBe("pending");
    height = 100;
    await t.timers.fire();
    expect(t.states.at(-1)).toMatchObject({ kind: "confirmed", confirmations: 1 });
    expect(t.timers.pending()).toEqual([60_000]);
    height = 95; // six confirmations
    await t.timers.fire();
    expect(t.states.at(-1)).toMatchObject({ kind: "confirmed", confirmations: 6 });
    expect(t.timers.pending()).toEqual([]);
  });

  it("pauses while hidden and looks again when shown", async () => {
    const t = run({ tx: () => pending() });
    await settle();
    t.watch.setHidden(true);
    expect(t.timers.pending()).toEqual([]);
    t.watch.setHidden(false);
    await settle();
    expect(t.calls.tx).toBe(2);
    expect(t.timers.pending()).toEqual([30_000]);
  });

  it("can start hidden and does nothing until shown", async () => {
    const t = run({ tx: () => pending() }, { hidden: true });
    await settle();
    expect(t.calls.tx).toBe(0);
    t.watch.setHidden(false);
    await settle();
    expect(t.calls.tx).toBe(1);
  });

  it("stops for good", async () => {
    const t = run({ tx: () => pending() });
    await settle();
    t.watch.stop();
    expect(t.timers.pending()).toEqual([]);
    t.watch.refresh();
    await settle();
    expect(t.calls.tx).toBe(1);
  });

  it("reports a network problem and keeps trying", async () => {
    const t = run({ tx: () => pending(), failMempool: true });
    await settle();
    expect(t.states.at(-1)).toMatchObject({ kind: "error", message: "mempool: HTTP 429" });
    expect(t.timers.pending()).toEqual([30_000]);
  });

  it("keeps watching a missing payment, in case it shows up", async () => {
    const t = run({});
    await settle();
    expect(t.states.at(-1)?.kind).toBe("missing");
    expect(t.timers.pending()).toEqual([30_000]);
  });

  it("does not run two looks at once", async () => {
    const t = run({ tx: () => pending() });
    t.watch.refresh();
    t.watch.refresh();
    await settle();
    expect(t.calls.tx).toBe(1);
  });
});

describe("the mempool.space client, on recorded real responses", () => {
  const base = "https://example.test/api";
  const json = (body: unknown) => new Response(JSON.stringify(body));
  const source = createMempoolSpaceFeeMarket(createApiClient({
    baseUrl: base,
    fetch: (async (input: RequestInfo | URL) => {
      const url = String(input);
      const path = url.slice(base.length);
      if (path === "/mempool") return json(mempool);
      if (path === `/tx/${txPending.txid}`) return json(txPending);
      if (path === `/tx/${txConfirmed.txid}`) return json(txConfirmed);
      if (path === `/v1/cpfp/${txPending.txid}`) return json(cpfp);
      if (path === `/v1/transaction-times?txId[]=${txPending.txid}`) return json(times);
      if (path === "/v1/transaction-times?txId[]=" + "00".repeat(32)) return json([0]);
      if (path === `/v1/tx/${"11".repeat(32)}/rbf`) return json(rbf);
      if (path === "/blocks/tip/height") return new Response("980070");
      // Hand-built (labelled): no recorded response with parents and a child. Same fields as the recorded cpfp.json.
      if (path === `/v1/cpfp/${"44".repeat(32)}`) return json({ ancestors: [{ txid: "aa".repeat(32), fee: 100, weight: 400 }, { txid: "bb".repeat(32), fee: 100, weight: 400 }], bestDescendant: { txid: "cc".repeat(32), fee: 9000, weight: 600 }, descendants: [], effectiveFeePerVsize: 20.5 });
      if (path.startsWith("/v1/cpfp/")) return new Response("{}", { status: 500 });
      return new Response("Transaction not found", { status: 404 });
    }) as typeof fetch,
  }));

  it("reads the mempool and its histogram", async () => {
    const m = await source.getMempool();
    expect(m.count).toBe(mempool.count);
    expect(m.histogram.length).toBe(mempool.fee_histogram.length);
  });

  it("reads a waiting and a confirmed transaction", async () => {
    expect(await source.getTransaction(txPending.txid)).toMatchObject({ fee: txPending.fee, weight: txPending.weight, vsize: txPending.weight / 4, status: { confirmed: false } });
    expect(await source.getTransaction(txConfirmed.txid)).toMatchObject({ status: { confirmed: true, height: txConfirmed.status.block_height, hash: txConfirmed.status.block_hash } });
    expect(await source.getTransaction("00".repeat(32))).toBeNull();
  });

  it("reads the effective rate, first-seen time, replacement and tip", async () => {
    const c = await source.getCpfp(txPending.txid);
    expect(c!.effectiveRate).toBeCloseTo(cpfp.effectiveFeePerVsize);
    expect(c).toMatchObject({ ancestors: 0, descendants: 0 }); // the recorded payment had none
    expect(await source.getFirstSeen(txPending.txid)).toBe(times[0]);
    expect(await source.getFirstSeen("00".repeat(32))).toBeNull();
    expect(await source.getReplacement("11".repeat(32))).toBe(rbf.replacements.tx.txid);
    expect(await source.getReplacement("22".repeat(32))).toBeNull();
    expect(await source.getTipHeight()).toBe(980070);
  });

  it("counts unconfirmed parents and children (hand-built response)", async () => {
    expect(await source.getCpfp("44".repeat(32))).toEqual({ effectiveRate: 20.5, ancestors: 2, descendants: 1 });
  });

  it("throws on a server error, not on a plain not-found", async () => {
    await expect(source.getCpfp("33".repeat(32))).rejects.toThrow(/500/);
  });

  it("runs a whole observation over the recorded data", async () => {
    const state = await observeTransaction(txPending.txid, { source, histogram: async () => (await source.getMempool()).histogram, now: () => 1 });
    expect(state).toMatchObject({ kind: "pending", effectiveRate: cpfp.effectiveFeePerVsize, relatives: { ancestors: 0, descendants: 0 }, firstSeen: times[0] });
    const done = await observeTransaction(txConfirmed.txid, { source, histogram: async () => [], now: () => 1 });
    expect(done).toMatchObject({ kind: "confirmed", confirmations: 980070 - txConfirmed.status.block_height + 1 });
  });
});

describe("settled and stopped watches stay quiet", () => {
  it("does not look again on refresh or unhide after stop", async () => {
    const timers = manualTimers();
    const fake = fakeSource({ tx: () => pending() });
    const watch = watchTransaction(fake.source, TXID, () => {}, { ...timers });
    await settle();
    watch.stop();
    watch.refresh();
    watch.setHidden(true);
    watch.setHidden(false);
    await settle();
    expect(fake.calls.tx).toBe(1);
  });

  it("does not look again once it has counted six confirmations, even when hidden at the time", async () => {
    const timers = manualTimers();
    const fake = fakeSource({ tx: () => confirmedAt(95), tip: 100 }); // six confirmations at once
    const states: WatchState[] = [];
    const watch = watchTransaction(fake.source, TXID, (s) => states.push(s), { ...timers });
    await settle();
    expect(states.at(-1)).toMatchObject({ kind: "confirmed", confirmations: 6 });
    watch.refresh();
    watch.setHidden(true);
    watch.setHidden(false);
    await settle();
    expect(fake.calls.tx).toBe(1);
    expect(timers.pending()).toEqual([]);
  });

  it("settles even if the sixth confirmation was found while the tab was hidden", async () => {
    const timers = manualTimers();
    let height = 100;
    const fake = fakeSource({ tx: () => confirmedAt(height), tip: 100 });
    const watch = watchTransaction(fake.source, TXID, () => {}, { ...timers });
    await settle();
    watch.setHidden(true);
    height = 95;
    watch.refresh(); // a look while hidden finds six confirmations
    await settle();
    const before = fake.calls.tx;
    watch.setHidden(false); // unhiding must not look again
    await settle();
    expect(fake.calls.tx).toBe(before);
  });

  it("two watchers and a table can share one mempool snapshot", async () => {
    const timers = manualTimers();
    const fake = fakeSource({ tx: () => pending() });
    const mempool = createMempoolCache(fake.source, 60_000, () => 0);
    watchTransaction(fake.source, TXID, () => {}, { ...timers, mempool });
    watchTransaction(fake.source, TXID, () => {}, { ...timers, mempool });
    await mempool.get();
    await settle();
    expect(fake.calls.mempool).toBe(1);
  });
});

describe("the shared mempool cache", () => {
  const summary = (n: number) => ({ count: n, vsize: n, histogram: [] as FeeHistogram });

  it("reuses a snapshot for the max age, then refreshes", async () => {
    let clock = 0;
    let n = 0;
    const cache = createMempoolCache({ getMempool: async () => summary(++n) }, 60_000, () => clock);
    expect(await cache.get()).toMatchObject({ count: 1, fetchedAt: 0 });
    clock = 59_000;
    // A reused snapshot keeps the time it was really fetched, not the time it was asked for.
    expect(await cache.get()).toMatchObject({ count: 1, fetchedAt: 0 });
    clock = 61_000;
    expect(await cache.get()).toMatchObject({ count: 2, fetchedAt: 61_000 });
  });

  it("fetches again when forced, and shares one request between simultaneous callers", async () => {
    let n = 0;
    const cache = createMempoolCache({ getMempool: async () => (await settle(), summary(++n)) }, 60_000, () => 0);
    const [a, b] = await Promise.all([cache.get(), cache.get()]);
    expect([a.count, b.count, n]).toEqual([1, 1, 1]);
    expect((await cache.get({ force: true })).count).toBe(2);
  });

  it("does not keep a failure", async () => {
    let fail = true;
    const cache = createMempoolCache({ getMempool: async () => (fail ? Promise.reject(new Error("429")) : summary(1)) }, 60_000, () => 0);
    await expect(cache.get()).rejects.toThrow("429");
    fail = false;
    expect((await cache.get()).count).toBe(1);
  });
});
