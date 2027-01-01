import { describe, expect, it } from "vitest";
import { planBlocks, projectMempool, type Candidate } from "./blockTemplate";

// Hand-built candidates (labelled, as the project's test rules ask): the planner only reads fees, sizes, weights, parents and
// arrival times, and these shapes (a parent with two children, a diamond, a package too big for the block) are easier to
// see as plain numbers. The chain tests (chain.test.ts, "child pays for parent") run the same rules on real sandbox
// transactions.
const tx = (txid: string, fee: number, vsize: number, parents: string[] = [], time = 0): Candidate => ({ txid, fee: BigInt(fee), vsize, weight: vsize * 4, sigopCost: 4, parents, time });

describe("planBlocks: ordinary transactions (no waiting parents)", () => {
  it("orders by fee rate, then arrival, then id, exactly as before package selection", () => {
    const pool = [tx("a", 200, 100, [], 3), tx("b", 1_000, 100, [], 1), tx("c", 200, 100, [], 2), tx("d", 500, 100, [], 4), tx("e", 200, 100, [], 2)];
    const plan = planBlocks(pool, 10_000);
    expect(plan.blocks).toEqual([["b", "d", "c", "e", "a"]]);
    // Each is taken at its own rate: no package changes anything.
    for (const c of pool) expect(plan.placed.get(c.txid)!.rate).toBe(Number(c.fee) / c.vsize);
  });

  it("skips what does not fit and keeps going, then fills the next block", () => {
    const pool = [tx("first", 2_000, 100), tx("big", 2_000, 200), tx("small1", 500, 100), tx("small2", 400, 100), tx("small3", 100, 100)];
    const plan = planBlocks(pool, 4 * 250, { blocks: 3 }); // room for 250 vB
    expect(plan.blocks[0]).toEqual(["first", "small1"]); // big (10 sat/vB) does not fit after first; small1 does
    expect(plan.blocks[1]).toEqual(["big"]);
    expect(plan.blocks[2]).toEqual(["small2", "small3"]);
  });

  it("gives the same blocks whatever order the mempool lists them in", () => {
    const pool = [tx("p", 100, 100, [], 1), tx("c1", 5_000, 100, ["p"], 2), tx("c2", 300, 100, ["p"], 3), tx("x", 1_000, 100, [], 4), tx("y", 1_000, 100, [], 4), tx("z", 250, 100, [], 0)];
    const expected = planBlocks(pool, 4 * 300, { blocks: 5 }).blocks;
    for (let n = 0; n < 20; n++) {
      const shuffled = [...pool].sort(() => Math.random() - 0.5);
      expect(planBlocks(shuffled, 4 * 300, { blocks: 5 }).blocks).toEqual(expected);
    }
  });
});

describe("planBlocks: child pays for parent", () => {
  it("takes a low-paying parent for the sake of its high-paying child, parent first, at the package's rate", () => {
    // The parent pays 1 sat/vB; three others pay 20; the block has room for three of these.
    const pool = [tx("parent", 150, 150, [], 0), tx("child", 9_150, 150, ["parent"], 5), tx("o1", 3_000, 150, [], 1), tx("o2", 3_000, 150, [], 2), tx("o3", 3_000, 150, [], 3)];
    const plan = planBlocks(pool, 4 * 450, { blocks: 2 });
    expect(plan.blocks[0]).toEqual(["parent", "child", "o1"]);
    // (150 + 9,150) / 300 = 31 sat/vB for both.
    expect(plan.placed.get("parent")).toEqual({ block: 1, rate: 31 });
    expect(plan.placed.get("child")).toEqual({ block: 1, rate: 31 });
    expect(plan.packageRates.get("parent")).toBe(1); // on its own it pays 1
    expect(plan.packageRates.get("child")).toBe(31);
  });

  it("does not let a cheap child drag down a parent that pays well on its own", () => {
    const pool = [tx("parent", 5_000, 100), tx("child", 100, 100, ["parent"]), tx("other", 2_000, 100)];
    const plan = planBlocks(pool, 4 * 200, { blocks: 2 });
    expect(plan.blocks).toEqual([["parent", "other"], ["child"]]);
    expect(plan.placed.get("parent")!.rate).toBe(50);
    expect(plan.placed.get("child")!.rate).toBe(1); // judged alone once its parent is in
  });

  it("never mines a child without its parent, even if the child alone would fit", () => {
    const pool = [tx("parent", 100, 400), tx("child", 10_000, 100, ["parent"])];
    const plan = planBlocks(pool, 4 * 300, { blocks: 2 }); // the package (500 vB) never fits in 300 vB
    expect(plan.blocks).toEqual([[]]);
    expect(plan.placed.size).toBe(0);
  });

  it("skips a package that does not fit, without breaking the rest of the block", () => {
    const pool = [tx("parent", 100, 200), tx("child", 20_000, 200, ["parent"]), tx("a", 1_000, 100), tx("b", 900, 100), tx("c", 800, 100)];
    const plan = planBlocks(pool, 4 * 350, { blocks: 2 }); // the 400 vB package does not fit in 350
    expect(plan.blocks[0]).toEqual(["a", "b", "c"]);
    expect(plan.placed.has("child")).toBe(false);
  });

  it("with two children, the better one pulls the parent in and the other is then judged on its own", () => {
    // parent 1 sat/vB; child A 40; child B 10. Package A: (100 + 4,000) / 200 = 20.5. Package B: (100 + 1,000) / 200 = 5.5.
    const pool = [tx("parent", 100, 100), tx("A", 4_000, 100, ["parent"]), tx("B", 1_000, 100, ["parent"]), tx("other", 1_500, 100)];
    const plan = planBlocks(pool, 4 * 1_000);
    expect(plan.packageRates.get("A")).toBe(20.5);
    expect(plan.packageRates.get("B")).toBe(5.5);
    expect(plan.blocks[0]).toEqual(["parent", "A", "other", "B"]);
    expect(plan.placed.get("B")!.rate).toBe(10); // the parent is already in, so B stands alone
  });

  it("counts a shared ancestor once (a diamond), and a grandparent too", () => {
    // g → p1, g → p2, and c spends both p1 and p2.
    const pool = [tx("g", 100, 100), tx("p1", 100, 100, ["g"]), tx("p2", 100, 100, ["g"]), tx("c", 9_700, 100, ["p1", "p2"])];
    const plan = planBlocks(pool, 4 * 1_000);
    // (100 + 100 + 100 + 9,700) / 400 = 25: g counted once.
    expect(plan.packageRates.get("c")).toBe(25);
    const order = plan.blocks[0]!;
    expect(order.indexOf("g")).toBeLessThan(order.indexOf("p1"));
    expect(order.indexOf("g")).toBeLessThan(order.indexOf("p2"));
    expect(order.indexOf("p1")).toBeLessThan(order.indexOf("c"));
    expect(order.indexOf("p2")).toBeLessThan(order.indexOf("c"));
  });

  it("judges the rest of a package again once part of it is in an earlier block", () => {
    // The parent pays well enough for block 1 on its own; the child is cheap and waits.
    const pool = [tx("parent", 3_000, 100), tx("child", 200, 100, ["parent"]), tx("a", 2_500, 100), tx("b", 300, 100)];
    const plan = planBlocks(pool, 4 * 200, { blocks: 3 });
    expect(plan.blocks).toEqual([["parent", "a"], ["b", "child"]]);
    expect(plan.placed.get("child")!.rate).toBe(2);
  });

  it("leaves out a transaction whose parent is not waiting (spent elsewhere, or replaced)", () => {
    const plan = planBlocks([tx("orphan", 5_000, 100, ["gone"]), tx("ok", 100, 100)], 4 * 1_000, { blocks: 3 });
    expect(plan.blocks).toEqual([["ok"]]);
    expect(plan.packageRates.has("orphan")).toBe(false);
  });

  it("stops planning once the target is placed", () => {
    const pool = Array.from({ length: 10 }, (_, n) => tx(`t${n}`, 1_000 - n * 10, 100));
    const plan = planBlocks(pool, 4 * 200, { blocks: 50, stopAt: "t3" });
    expect(plan.blocks.length).toBe(2);
    expect(plan.placed.get("t3")!.block).toBe(2);
  });
});

describe("projectMempool", () => {
  it("gives each waiting transaction its block and effective rate, and the rate now for one further back", () => {
    const pool = [tx("parent", 100, 100), tx("child", 5_900, 100, ["parent"]), tx("slow", 100, 100)];
    const mempool = new Map(pool.map((c) => [c.txid, c]));
    const view = { mempool, blockMaxWeight: 8_000 + 4 * 200 };
    const p = projectMempool(view, 1);
    expect(p.get("parent")).toEqual({ block: 1, order: 0, rate: 30 });
    expect(p.get("child")).toEqual({ block: 1, order: 1, rate: 30 });
    expect(p.get("slow")).toEqual({ block: null, order: null, rate: 1 });
  });
});
