import { describe, expect, it } from "vitest";
import { analyzeBlock, hexToBytes, parseTransaction, REGTEST_BITS, transactionSize, txid, type Transaction } from "@playground/engine";
// Real transactions with the outputs they spend (engine fixtures; where and when each was taken is recorded there).
import spends from "../../engine/src/fixtures/real-spends.json";
import taproot from "../../engine/src/fixtures/real-taproot-spends.json";
// A real mempool snapshot from mempool.space's /api/mempool, recorded 2026-12-13 for M8.1 (35.4 MB waiting, 110 bins).
import mempool from "../../data/src/fixtures/feeMarket/mempool.json";
import { COINBASE_RESERVED_WEIGHT } from "./chain";
import {
  blocksUntilMined,
  buildScenario,
  cheapestBump,
  CROWD_CAP,
  crowdWeight,
  MAX_BLOCKS_AHEAD,
  planScenario,
  projectedBlocks,
  REAL_BLOCK_VSIZE,
  shapeOf,
  type Histogram,
  type RecreateInput,
} from "./recreate";
import { buildPayment, bumpFee, createWallet } from "./wallet";

const histogram = mempool.fee_histogram as [number, number][];
type Fixture = { kind: string; txHex: string; fee: number; inputs: { prevScriptPubKey: string; prevValue: number }[] };
const all = [...spends, ...taproot] as Fixture[];
const fixture = (kind: string) => {
  const f = all.find((x) => x.kind === kind);
  if (!f) throw new Error(`no fixture ${kind}`);
  const tx = parseTransaction(f.txHex);
  const prevouts = f.inputs.map((i) => ({ scriptPubKey: hexToBytes(i.prevScriptPubKey), value: BigInt(i.prevValue) }));
  return { tx, prevouts, vsize: transactionSize(tx).vsize };
};

/** The real transaction placed at `rate` in the recorded mempool: its own fee is `rate` × its size. */
function inputAt(kind: string, rate: number, h: Histogram = histogram): RecreateInput {
  const { tx, prevouts, vsize } = fixture(kind);
  return { tx, prevouts, fee: Math.round(rate * vsize), vsize, histogram: h };
}

/** Which block (1 = next) the queue position of data's `queuePosition` gives: floor(bytes ahead / 1 MB) + 1. */
function realBlock(h: Histogram, rate: number) {
  let certain = 0;
  let containing = 0;
  for (const [r, v] of [...h].sort((a, b) => b[0] - a[0])) {
    if (r > rate) certain += v;
    else if (!containing && v > 0) containing = v;
  }
  return Math.floor((certain + containing / 2) / REAL_BLOCK_VSIZE) + 1;
}

const kinds = (tx: Transaction, prev?: Parameters<typeof shapeOf>[1]) => shapeOf(tx, prev).inputs.map((s) => s.kind);

describe("shapeOf: the kinds of inputs, read from real transactions", () => {
  const cases: [string, string[]][] = [
    ["p2pkh", ["p2pkh"]],
    ["p2wpkh (7 inputs)", Array(7).fill("p2wpkh")],
    ["key path, two inputs, 64-byte signatures", ["p2tr", "p2tr"]],
    ["key path with an explicit hash type (65-byte signature)", ["p2tr"]],
    ["p2wsh multisig", ["p2wsh-multisig"]],
    ["p2sh-p2wpkh (5 inputs)", Array(5).fill("p2sh-p2wpkh")],
    ["p2sh-p2wsh", ["p2sh-p2wsh"]],
    ["p2sh multisig", ["p2sh-multisig"]],
    ["p2wsh script", ["p2wsh"]],
    ["script path: inscription (OP_FALSE OP_IF ... OP_ENDIF)", ["p2tr-script"]],
    ["spend with an annex", ["p2tr-script"]],
    ["script path: a plain short script", ["p2tr-script", "p2wpkh"]],
    ["first payment ever (block 170)", ["p2pk"]],
  ];
  for (const [kind, expected] of cases) {
    it(`${kind}, with and without the coins it spends`, () => {
      const { tx, prevouts } = fixture(kind);
      expect(kinds(tx)).toEqual(expected);
      expect(kinds(tx, prevouts)).toEqual(expected);
    });
  }

  it("reads m-of-n from a multisig script", () => {
    expect(shapeOf(fixture("p2wsh multisig").tx).inputs[0]!.multisig).toEqual({ required: 2, total: 3 });
    expect(shapeOf(fixture("p2wsh multisig (2)").tx).inputs[0]!.multisig).toEqual({ required: 2, total: 2 });
    expect(shapeOf(fixture("p2sh multisig").tx).inputs[0]!.multisig).toEqual({ required: 3, total: 5 });
  });

  it("reads output kinds and the size", () => {
    const { tx, vsize } = fixture("script path: inscription (OP_FALSE OP_IF ... OP_ENDIF)");
    const s = shapeOf(tx);
    expect(s.outputs.map((o) => o.kind)).toEqual(["p2wsh", "p2wsh", "nulldata"]);
    expect(s.vsize).toBe(vsize);
  });
});

describe("planScenario: the arithmetic", () => {
  it("keeps the number of blocks ahead the same as in the real line", () => {
    for (const rate of [0.12, 0.13, 0.135, 0.14, 0.2, 0.3, 0.5, 1, 2, 5, 20]) {
      const plan = planScenario(histogram, rate, 141);
      expect(Math.floor(plan.ahead.length / plan.perBlock) + 1, `rate ${rate}`).toBe(Math.min(realBlock(histogram, rate), MAX_BLOCKS_AHEAD + 1));
    }
  });

  it("makes blocks that hold an exact number of crowd payments, about 10,000 vB", () => {
    for (const rate of [0.12, 0.3, 5]) {
      const plan = planScenario(histogram, rate, 141);
      expect(plan.blockMaxWeight - COINBASE_RESERVED_WEIGHT).toBe(plan.perBlock * plan.crowdWeight);
      expect(plan.crowdWeight).toBe(crowdWeight(plan.crowdOutputs));
      expect((plan.blockMaxWeight - COINBASE_RESERVED_WEIGHT) / 4).toBeGreaterThan(5_000);
      expect((plan.blockMaxWeight - COINBASE_RESERVED_WEIGHT) / 4).toBeLessThanOrEqual(10_000);
      expect(plan.scale).toBeCloseTo((plan.blockMaxWeight - COINBASE_RESERVED_WEIGHT) / 4 / 1_000_000);
    }
  });

  it("never makes more crowd payments than the cap, using bigger ones for a longer line", () => {
    const near = planScenario(histogram, 0.3, 141);
    const far = planScenario(histogram, 0.12, 141);
    for (const p of [near, far]) expect(p.ahead.length + p.behind.length).toBeLessThanOrEqual(CROWD_CAP);
    expect(far.crowdOutputs).toBeGreaterThan(near.crowdOutputs);
  });

  it("cuts a line longer than the model shows, and says so", () => {
    const plan = planScenario(histogram, 0.1, 141); // about 35 real blocks back
    expect(Math.floor(plan.ahead.length / plan.perBlock)).toBe(MAX_BLOCKS_AHEAD);
    expect(plan.notes).toContainEqual({ kind: "queue-cut", realBlocksAhead: 35, modelBlocksAhead: MAX_BLOCKS_AHEAD });
  });

  it("gives the crowd ahead the real rates, highest first, all above the payment, and those behind lower", () => {
    const plan = planScenario(histogram, 0.14, 141);
    expect(plan.ahead[0]).toBe(10); // the real top bin's label
    expect([...plan.ahead].sort((a, b) => b - a)).toEqual(plan.ahead);
    expect(plan.ahead.every((r) => r > 0.14)).toBe(true);
    expect(plan.behind.every((r) => r < 0.14)).toBe(true);
  });

  it("sets the floor to the lowest positive rate in the real mempool, not the bin labelled 0", () => {
    expect(histogram.some(([r]) => r === 0)).toBe(true); // the recorded data does have a 0 bin
    expect(planScenario(histogram, 0.3, 141).floor).toBe(0.1);
    expect(planScenario(histogram, 0.05, 141).floor).toBe(0.05); // the payment's own rate when it is lower
  });

  it("a calm market: nothing ahead fills a block, so the payment is in the next one (negative: not 'stuck')", () => {
    const plan = planScenario(histogram, 5, 141);
    expect(Math.floor(plan.ahead.length / plan.perBlock)).toBe(0);
    expect(plan.notes).toEqual([{ kind: "calm" }]);
  });

  // Hand-built histograms: no recorded snapshot is empty or this small.
  it("an empty mempool (hand-built): no crowd at all, the floor is the payment's rate", () => {
    const plan = planScenario([], 2, 141);
    expect(plan.ahead).toEqual([]);
    expect(plan.behind).toEqual([]);
    expect(plan.floor).toBe(2);
  });

  it("a tiny mempool (hand-built, 3,000 vB in all): a handful of crowd payments", () => {
    const plan = planScenario([[3, 1_000], [1, 2_000]], 2, 141);
    expect(plan.ahead.length + plan.behind.length).toBeLessThanOrEqual(3);
  });

  it("a payment bigger than a model block would be (hand-built size): the blocks grow to fit it", () => {
    const plan = planScenario(histogram, 0.3, 20_000);
    expect((plan.blockMaxWeight - COINBASE_RESERVED_WEIGHT) / 4).toBeGreaterThan(40_000);
  });
});

// Each build signs and checks 100 to 140 payments, 0.6 to 1 s of CPU, and some tests here build several. On a slow or
// busy machine that goes past vitest's 5 s default (ADR 0024).
const SCENARIO_TIMEOUT = 20_000;

describe("buildScenario", { timeout: SCENARIO_TIMEOUT }, () => {
  it("is deterministic", () => {
    const a = buildScenario(inputAt("p2wpkh (7 inputs)", 0.14));
    const b = buildScenario(inputAt("p2wpkh (7 inputs)", 0.14));
    expect(a.chain.tip.hash).toBe(b.chain.tip.hash);
    expect([...a.chain.mempool.keys()]).toEqual([...b.chain.mempool.keys()]);
  });

  it("builds a valid chain: every block passes the engine's checks", () => {
    const s = buildScenario(inputAt("p2wpkh (7 inputs)", 0.14));
    s.chain.mine(s.wallet.script, 3);
    for (const b of s.chain.blocks.slice(1)) expect(analyzeBlock(b.block, b.height, { powLimitBits: REGTEST_BITS }).valid).toBe(true);
  });

  it("pays the same fee rate as the real one, and is about the same size", () => {
    for (const kind of ["p2pkh", "p2wpkh (7 inputs)", "key path, two inputs, 64-byte signatures", "p2wsh multisig", "p2wsh multisig (2)"]) {
      const input = inputAt(kind, 0.3);
      const s = buildScenario(input);
      const rate = input.fee / input.vsize;
      expect(s.payment.feeRate, kind).toBeGreaterThanOrEqual(rate);
      expect(s.payment.feeRate, kind).toBeLessThan(rate + 1.5 / s.payment.vsize);
      expect(Math.abs(s.payment.vsize - input.vsize) / input.vsize, kind).toBeLessThanOrEqual(0.1);
      expect(s.notes.filter((n) => n.kind !== "calm"), kind).toEqual([]); // negative: ordinary payments get no warnings
      expect(s.payment.tx.inputs).toHaveLength(input.tx.inputs.length);
      expect(s.payment.tx.outputs).toHaveLength(input.tx.outputs.length);
    }
  });

  it("uses a wallet of the same kind", () => {
    expect(buildScenario(inputAt("p2pkh", 0.3)).wallet.kind).toBe("p2pkh");
    expect(buildScenario(inputAt("key path, one input", 0.3)).wallet.kind).toBe("p2tr");
    expect(buildScenario(inputAt("p2wsh multisig", 0.3)).wallet.name).toBe("2-of-3 alice + bob + carol");
    expect(buildScenario(inputAt("p2wsh multisig (2)", 0.3)).wallet.name).toBe("2-of-2 alice + bob");
  });

  it("falls back to an ordinary wallet for a script it does not support, and says so", () => {
    const s = buildScenario(inputAt("script path: inscription (OP_FALSE OP_IF ... OP_ENDIF)", 0.3));
    expect(s.wallet.kind).toBe("p2wpkh");
    expect(s.notes).toContainEqual({ kind: "unusual-inputs", inputKinds: ["p2tr-script"] });
    expect(s.notes.some((n) => n.kind === "size")).toBe(true); // a 1,321 vB inscription is not modelled by a small payment
    const p2sh = buildScenario(inputAt("p2sh multisig", 0.3));
    expect(p2sh.notes).toContainEqual({ kind: "unusual-inputs", inputKinds: ["p2sh-multisig"] });
  });

  it("notes mixed input kinds", () => {
    const s = buildScenario(inputAt("script path: a plain short script", 0.3));
    expect(s.notes.some((n) => n.kind === "mixed-inputs")).toBe(true);
  });

  it("copies a data (OP_RETURN) output with the same size, and keeps one output as a sweep", () => {
    const s = buildScenario(inputAt("key path with an explicit hash type (65-byte signature)", 0.3)); // one output: a sweep
    expect(s.payment.sweep).toBe(true);
    expect(s.payment.tx.outputs).toHaveLength(1);
    const d = buildScenario(inputAt("script path: OP_CHECKSIGADD multisig (3)", 0.3));
    const realData = fixture("script path: OP_CHECKSIGADD multisig (3)").tx.outputs.find((o) => o.scriptPubKey[0] === 0x6a)!;
    const modelData = d.payment.tx.outputs.find((o) => o.scriptPubKey[0] === 0x6a)!;
    expect(modelData.scriptPubKey.length).toBe(realData.scriptPubKey.length);
  });

  for (const rate of [0.12, 0.135, 0.14, 0.3]) {
    it(`at ${rate} sat/vB: waits exactly as many blocks as planned, then is mined`, () => {
      const s = buildScenario(inputAt("p2wpkh (7 inputs)", rate));
      const id = txid(s.payment.tx);
      expect(s.block).toBe(realBlock(histogram, rate));
      expect(blocksUntilMined(s.chain, id)).toBe(s.block);
      expect(projectedBlocks(s.chain).get(id)).toBe(s.block);
      s.chain.mine(s.wallet.script, s.block - 1);
      expect(s.chain.mempool.has(id)).toBe(true);
      s.chain.mine(s.wallet.script, 1);
      expect(s.chain.confirmations(id)).toBe(1);
    });
  }

  it("a calm market: the lookalike is in the next block", () => {
    const s = buildScenario(inputAt("p2wpkh (7 inputs)", 5));
    expect(s.block).toBe(1);
    expect(s.notes).toContainEqual({ kind: "calm" });
    expect(cheapestBump(s.chain, s.wallet, s.payment)).toEqual({ kind: "already" });
    s.chain.mine(s.wallet.script);
    expect(s.chain.confirmations(txid(s.payment.tx))).toBe(1);
  });

  it("the multisig lookalike can be bumped too", () => {
    const s = buildScenario(inputAt("p2wsh multisig", 0.14));
    const advice = cheapestBump(s.chain, s.wallet, s.payment);
    expect(advice.kind).toBe("bump");
    if (advice.kind !== "bump") return;
    expect(s.chain.submitTransaction(bumpFee(s.chain, s.wallet, s.payment, advice.rate).tx).ok).toBe(true);
  });
});

describe("cheapestBump: the readout", { timeout: SCENARIO_TIMEOUT }, () => {
  for (const [rate, blocks] of [[0.14, 1], [0.12, 1], [0.12, 6]] as const) {
    it(`from ${rate} sat/vB: a bump at the readout's rate gets in within ${blocks} block(s), and 0.01 less does not`, () => {
      const s = buildScenario(inputAt("p2wpkh (7 inputs)", rate));
      const advice = cheapestBump(s.chain, s.wallet, s.payment, blocks);
      expect(advice.kind).toBe("bump");
      if (advice.kind !== "bump") return;

      // The same scenario again (it is deterministic), bumped 0.01 sat/vB less: refused, or still waiting.
      const twin = buildScenario(inputAt("p2wpkh (7 inputs)", rate));
      const under = bumpFee(twin.chain, twin.wallet, twin.payment, Math.round(advice.rate * 100 - 1) / 100);
      const v0 = twin.chain.submitTransaction(under.tx);
      if (v0.ok) {
        twin.chain.mine(twin.wallet.script, blocks);
        expect(twin.chain.mempool.has(v0.txid)).toBe(true);
      }

      const bumped = bumpFee(s.chain, s.wallet, s.payment, advice.rate);
      expect(bumped.fee).toBe(advice.fee);
      expect(advice.extra).toBe(advice.fee - s.payment.fee);
      const v = s.chain.submitTransaction(bumped.tx);
      expect(v).toMatchObject({ ok: true });
      s.chain.mine(s.wallet.script, blocks);
      expect(s.chain.confirmations(txid(bumped.tx))).toBeGreaterThanOrEqual(1);
    });
  }

  it("counts a child's fee too: a replacement pays back everything it pushes out", () => {
    const s = buildScenario(inputAt("p2wpkh (7 inputs)", 0.14));
    // A payment that spends the lookalike's unconfirmed change: replacing the lookalike throws it out as well.
    const child = buildPayment(s.chain, s.wallet, { to: createWallet("bob").address, amount: 10_000n, feeRate: 0.2, coins: s.chain.pendingCoins(s.wallet.script) });
    expect(s.chain.submitTransaction(child.tx).ok).toBe(true);
    const advice = cheapestBump(s.chain, s.wallet, s.payment);
    if (advice.kind !== "bump") throw new Error(advice.kind);
    expect(advice.fee).toBeGreaterThanOrEqual(s.payment.fee + child.fee);
    const v = s.chain.submitTransaction(bumpFee(s.chain, s.wallet, s.payment, advice.rate).tx);
    expect(v).toMatchObject({ ok: true });
    expect(v.ok && v.replaced).toContain(txid(child.tx));
  });

  it("says when the payment is no longer waiting", () => {
    const s = buildScenario(inputAt("p2wpkh (7 inputs)", 5));
    s.chain.mine(s.wallet.script);
    expect(cheapestBump(s.chain, s.wallet, s.payment)).toEqual({ kind: "gone" });
    expect(blocksUntilMined(s.chain, txid(s.payment.tx))).toBeNull();
  });

  it("the rate it gives is just above a real rate from the next block", () => {
    // In the next block, a 549 vB payment pushes out two crowd payments of 283 vB, so it has to outbid the second-lowest.
    const s = buildScenario(inputAt("p2wpkh (7 inputs)", 0.14));
    const advice = cheapestBump(s.chain, s.wallet, s.payment);
    if (advice.kind !== "bump") throw new Error(advice.kind);
    const nextBlock = s.plan.ahead.slice(0, s.plan.perBlock);
    expect(nextBlock.some((r) => r < advice.rate && advice.rate <= r + 0.02)).toBe(true);
  });
});
