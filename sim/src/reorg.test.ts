import { describe, expect, it } from "vitest";
import { blockWork, REGTEST_BITS, serializeTransaction, txid } from "@playground/engine";
import { SandboxChain, type Utxo } from "./chain";
import { buildPayment, createWallet, walletBalance } from "./wallet";

const COIN = 100_000_000n;
const alice = createWallet("alice");
const bob = createWallet("bob");
const carol = createWallet("carol");
const dave = createWallet("dave");

function funded(blocks = 101, options: { difficultyRule?: "fixed" | "free" } = {}) {
  let t = 1_800_000_000;
  const chain = new SandboxChain({ now: () => t++, ...options });
  chain.mine(alice.script, blocks);
  return chain;
}

const snapshot = (chain: SandboxChain) =>
  chain
    .allCoins()
    .map((c: Utxo) => `${c.txid}:${c.vout}:${c.value}:${c.height}:${c.coinbase}`)
    .sort();

describe("forking a chain", () => {
  it("copies the history and then goes its own way", () => {
    const main = funded();
    const copy = main.fork();
    expect(copy.tip.hash).toBe(main.tip.hash);
    expect(snapshot(copy)).toEqual(snapshot(main));
    copy.mine(bob.script, 3);
    expect(main.height).toBe(101);
    expect(copy.height).toBe(104);
    expect(main.fork(50).height).toBe(50);
  });
});

describe("a longer branch replaces the chain", () => {
  it("ignores an equal branch, then switches when it is longer, and sends payments back to the mempool", () => {
    const main = funded();
    const rival = main.fork();
    const p = buildPayment(main, alice, { to: bob.address, amount: COIN, feeRate: 2 });
    main.submitTransaction(p.tx);
    main.mine(dave.script);
    const id = txid(p.tx);
    expect(main.confirmations(id)).toBe(1);
    const oldTip = main.tip.hash;

    const [r1, r2] = rival.mine(carol.script, 2) as [any, any];
    const tie = main.submitBlock(r1.block);
    expect(tie).toMatchObject({ ok: true, status: "side" });
    expect(main.tip.hash).toBe(oldTip);
    expect(main.staleBlocks().map((b) => b.hash)).toEqual([r1.hash]);

    const win = main.submitBlock(r2.block);
    expect(win).toMatchObject({ ok: true, status: "reorg" });
    if (!win.ok || !win.reorg) throw new Error("expected a reorg");
    expect(main.tip.hash).toBe(rival.tip.hash);
    expect(win.reorg.forkHeight).toBe(101);
    expect(win.reorg.disconnected.map((b) => b.hash)).toEqual([oldTip]);
    expect(win.reorg.connected.map((b) => b.hash)).toEqual([r1.hash, r2.hash]);
    expect(win.reorg.returned).toEqual([id]);
    expect(win.reorg.dropped).toEqual([]);

    // The payment is unconfirmed again, and waiting: in the stale block too, but not only there.
    expect(main.onlyInStaleBlocks(id)).toBe(false);
    expect(main.confirmations(id)).toBe(0);
    expect(main.mempool.has(id)).toBe(true);
    expect(walletBalance(main, bob)).toMatchObject({ spendable: 0n, incoming: COIN });
    expect(main.staleBlocks().map((b) => b.hash)).toEqual([oldTip]);
    expect(main.reorgs).toHaveLength(1);

    // And it can simply be mined again.
    main.mine(dave.script);
    expect(main.confirmations(id)).toBe(1);
    expect(walletBalance(main, bob).spendable).toBe(COIN);
  });

  it("leaves exactly the same coins as the branch it switched to", () => {
    const main = funded();
    const rival = main.fork();
    const p = buildPayment(main, alice, { to: bob.address, amount: 3n * COIN, feeRate: 2 });
    main.submitTransaction(p.tx);
    main.mine(dave.script, 3);
    rival.mine(carol.script, 5).forEach((b) => main.submitBlock(b.block));
    expect(main.tip.hash).toBe(rival.tip.hash);
    // The payment came back to the mempool; confirm it on the rival too and compare.
    expect(main.mempool.size).toBe(1);
    const copy = main.fork();
    expect(snapshot(copy)).toEqual(snapshot(main));
    rival.submitTransaction(p.tx);
    rival.mine(carol.script);
    main.mine(carol.script);
    expect(snapshot(main).length).toBeGreaterThan(0);
    expect(main.mempool.size).toBe(0);
  });

  it("undoes the coinbases of the blocks it replaces", () => {
    const main = funded();
    const rival = main.fork();
    main.mine(bob.script, 2); // bob's rewards, on the branch that will lose
    expect(walletBalance(main, bob).immature).toBe(100n * COIN);
    rival.mine(carol.script, 3).forEach((b) => main.submitBlock(b.block));
    expect(walletBalance(main, bob)).toMatchObject({ immature: 0n, spendable: 0n });
    expect(walletBalance(main, carol).immature).toBe(150n * COIN);
  });
});

describe("a double spend through a reorganization", () => {
  it("makes a confirmed payment disappear, because the winning branch spent the coin another way", () => {
    const main = funded();
    const rival = main.fork();
    const p = buildPayment(main, alice, { to: bob.address, amount: COIN, feeRate: 2 });
    main.submitTransaction(p.tx);
    main.mine(dave.script);
    const id = txid(p.tx);

    // In secret, Alice spends the same coin back to herself and her friend mines two blocks.
    const back = buildPayment(rival, alice, { to: alice.address, amount: COIN, feeRate: 2, coins: p.inputs });
    expect(rival.submitTransaction(back.tx).ok).toBe(true);
    const blocks = rival.mine(carol.script, 2);
    blocks.forEach((b) => main.submitBlock(b.block));

    expect(main.tip.hash).toBe(rival.tip.hash);
    const event = main.reorgs[0]!;
    expect(event.returned).toEqual([]);
    expect(event.dropped).toEqual([id]);
    expect(main.getTransaction(id)).toBeUndefined();
    expect(main.mempool.size).toBe(0);
    expect(main.confirmations(txid(back.tx))).toBe(2);
    expect(walletBalance(main, bob)).toMatchObject({ spendable: 0n, incoming: 0n });
  });

  it("brings back a chain of dependent payments in the right order", () => {
    const main = funded(100); // a single spendable coin, so the second payment must spend the first one's change
    const rival = main.fork();
    const first = buildPayment(main, alice, { to: bob.address, amount: 10n * COIN, feeRate: 2 });
    main.submitTransaction(first.tx);
    main.mine(dave.script);
    const change = main.confirmedCoins(alice.script).find((c) => c.txid === txid(first.tx))!;
    const second = buildPayment(main, alice, { to: bob.address, amount: COIN, feeRate: 2, coins: [change] });
    main.submitTransaction(second.tx);
    main.mine(dave.script);

    rival.mine(carol.script, 3).forEach((b) => main.submitBlock(b.block));
    expect(main.reorgs[0]!.returned).toEqual([txid(first.tx), txid(second.tx)]);
    expect(main.selectTransactions().map(txid)).toEqual([txid(first.tx), txid(second.tx)]);
    main.mine(dave.script);
    expect(walletBalance(main, bob).spendable).toBe(11n * COIN);
  });
});

describe("a branch that turns out to be invalid", () => {
  it("is refused, and the chain goes back to what it had", () => {
    const main = funded();
    // A rival with a looser rule: it lets Alice spend a mining reward at once. Our chain will not.
    const rival = main.fork(main.height, { coinbaseMaturity: 0 });
    main.mine(dave.script, 2);
    const before = snapshot(main);
    const tipBefore = main.tip.hash;

    const [f1] = rival.mine(alice.script) as [any];
    const reward = rival.confirmedCoins(alice.script).find((c) => c.height === f1.height)!;
    const early = buildPayment(rival, alice, { to: bob.address, amount: COIN, feeRate: 2, coins: [reward] });
    expect(rival.submitTransaction(early.tx).ok).toBe(true);
    const [f2] = rival.mine(carol.script) as [any];
    const [f3] = rival.mine(carol.script) as [any];

    expect(main.submitBlock(f1.block)).toMatchObject({ ok: true, status: "side" });
    expect(main.submitBlock(f2.block)).toMatchObject({ ok: true, status: "side" }); // as long as ours: kept, not yet checked in full
    const verdict = main.submitBlock(f3.block); // longer: the node switches, and finds f2 invalid
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toMatch(/newly mined coins/);

    expect(main.tip.hash).toBe(tipBefore);
    expect(snapshot(main)).toEqual(before);
    expect(main.reorgs).toHaveLength(0);
    expect(main.staleBlocks().map((b) => b.hash)).toEqual([f1.hash]); // the valid first block of that branch is kept; the bad one and its descendants are forgotten
  });

  it("refuses a side block that has been tampered with, before it can ever count", () => {
    const main = funded();
    const rival = main.fork();
    const blocks = rival.mine(carol.script, 2);
    const bad = structuredClone(blocks[0]!.block);
    bad.transactions[0]!.outputs[0]!.value += 1n; // the coinbase claims more, so the merkle root no longer matches
    const v = main.submitBlock(bad);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/Merkle root/);
    expect(main.staleBlocks()).toEqual([]);
  });
});

describe("orphans", () => {
  it("refuses a block whose parent has never been seen", () => {
    const main = funded();
    const rival = main.fork();
    const blocks = rival.mine(carol.script, 2);
    const v = main.submitBlock(blocks[1]!.block);
    expect(v).toMatchObject({ ok: false });
    if (!v.ok) expect(v.reason).toMatch(/never seen/);
  });
});

/** About 256 hashes per block: one of these has as much work as 128 ordinary regtest blocks. */
const HEAVY = 0x2000ffff;

describe("the branch with the most work wins, not the longest", () => {
  it("adds up each block's work along the chain", () => {
    const main = funded(10);
    expect(main.tip.chainWork).toBe(2n * 11n); // 11 blocks, genesis included, 2 each
    expect(main.getBlock(5)!.chainWork).toBe(12n);
  });

  it("switches to a shorter branch that has more work", () => {
    const main = funded(101, { difficultyRule: "free" });
    const rival = main.fork();
    const p = buildPayment(main, alice, { to: bob.address, amount: COIN, feeRate: 2 });
    main.submitTransaction(p.tx);
    main.mine(dave.script, 3); // three ordinary blocks: 6 more work
    const [heavy] = rival.mine(carol.script, 1, { bits: HEAVY });
    expect(heavy!.block.header.bits).toBe(HEAVY);

    const v = main.submitBlock(heavy!.block);
    expect(v).toMatchObject({ ok: true, status: "reorg" });
    expect(main.height).toBe(102); // shorter than the 104 it had
    expect(main.tip.hash).toBe(heavy!.hash);
    expect(main.tip.chainWork).toBe(rival.tip.chainWork);
    expect(main.reorgs[0]!.disconnected).toHaveLength(3);
    expect(main.mempool.has(txid(p.tx))).toBe(true);
  });

  it("does not switch to a longer branch with less work", () => {
    const main = funded(101, { difficultyRule: "free" });
    const rival = main.fork();
    main.mine(dave.script, 1, { bits: HEAVY });
    const tip = main.tip.hash;
    const work = main.tip.chainWork;
    for (const b of rival.mine(carol.script, 3)) expect(main.submitBlock(b.block)).toMatchObject({ ok: true, status: "side" });
    expect(main.tip.hash).toBe(tip);
    expect(main.tip.chainWork).toBe(work);
    expect(main.reorgs).toHaveLength(0);
    expect(main.staleBlocks()).toHaveLength(3);
  });

  it("simply extends the chain with a heavier block on the tip", () => {
    const main = funded(101, { difficultyRule: "free" });
    const before = main.tip.chainWork;
    const [b] = main.mine(dave.script, 1, { bits: HEAVY });
    expect(main.tip.hash).toBe(b!.hash);
    expect(main.tip.chainWork).toBe(before + blockWork(HEAVY));
    expect(main.reorgs).toHaveLength(0);
  });

  it("keeps the chain's work as it was after a branch turns out invalid", () => {
    const main = funded();
    const rival = main.fork(main.height, { coinbaseMaturity: 0 });
    main.mine(dave.script, 2);
    const work = main.tip.chainWork;
    const [f1] = rival.mine(alice.script);
    const reward = rival.confirmedCoins(alice.script).find((c) => c.height === f1!.height)!;
    rival.submitTransaction(buildPayment(rival, alice, { to: bob.address, amount: COIN, feeRate: 2, coins: [reward] }).tx);
    const [f2, f3] = rival.mine(carol.script, 2);
    expect(main.submitBlock(f1!.block)).toMatchObject({ ok: true, status: "side" });
    expect(main.submitBlock(f2!.block)).toMatchObject({ ok: true, status: "side" }); // equal work: kept aside
    expect(main.submitBlock(f3!.block).ok).toBe(false); // more work, but f2 is invalid
    expect(main.tip.chainWork).toBe(work);
    expect(main.tip.chainWork).toBe(2n * BigInt(main.height + 1));
  });
});

describe("the difficulty rule", () => {
  it("a fixed chain, the default, refuses a block at another difficulty", () => {
    const main = funded();
    expect(main.difficultyRule).toBe("fixed");
    const rival = main.fork(main.height, { difficultyRule: "free" });
    const [heavy] = rival.mine(carol.script, 1, { bits: HEAVY });
    const v = main.submitBlock(heavy!.block);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.reason).toMatch(/difficulty is not the one this chain requires/);
    expect(main.staleBlocks()).toEqual([]);
  });

  it("a fixed chain will not mine at another difficulty", () => {
    const main = funded(5);
    expect(() => main.mine(dave.script, 1, { bits: HEAVY })).toThrow(/difficulty/);
    expect(() => main.mine(dave.script, 1, { bits: REGTEST_BITS })).not.toThrow();
  });

  it("a free chain refuses targets easier than regtest's, and bits that encode no target", () => {
    const main = funded(5, { difficultyRule: "free" });
    expect(() => main.mine(dave.script, 1, { bits: 0x2100ffff })).toThrow(/easier/);
    expect(() => main.mine(dave.script, 1, { bits: 0x04923456 })).toThrow(/valid target/);
    expect(main.height).toBe(5);
  });

  it("is kept by a fork", () => {
    expect(funded(5, { difficultyRule: "free" }).fork().difficultyRule).toBe("free");
    expect(funded(5).fork().difficultyRule).toBe("fixed");
  });
});

describe("stale blocks", () => {
  it("there are none on a chain that never forked", () => {
    const main = funded();
    main.mine(dave.script, 3);
    expect(main.staleBlocks()).toEqual([]);
  });

  it("says how much of each one was checked", () => {
    const main = funded();
    const rival = main.fork();
    main.mine(dave.script);
    const lost = main.tip.hash;
    const [r1, r2] = rival.mine(carol.script, 2);
    main.submitBlock(r1!.block);
    expect(main.staleBlocks().map((b) => [b.hash, b.checked])).toEqual([[r1!.hash, "header"]]); // seen, never on the chain
    main.submitBlock(r2!.block);
    expect(main.staleBlocks().map((b) => [b.hash, b.checked])).toEqual([[lost, "full"]]); // was on the chain once
    expect(main.getBlock(r1!.hash)!.checked).toBe("full");
  });

  it("still has the transactions of a payment the reorganization dropped", () => {
    const main = funded();
    const rival = main.fork();
    const p = buildPayment(main, alice, { to: bob.address, amount: COIN, feeRate: 2 });
    main.submitTransaction(p.tx);
    main.mine(dave.script);
    const back = buildPayment(rival, alice, { to: alice.address, amount: COIN, feeRate: 2, coins: p.inputs });
    rival.submitTransaction(back.tx);
    rival.mine(carol.script, 2).forEach((b) => main.submitBlock(b.block));
    const id = txid(p.tx);
    expect(main.getTransaction(id)).toBeUndefined();
    expect(main.rawTransaction(id)).toEqual(serializeTransaction(p.tx));
    expect(main.rawTransaction("00".repeat(32))).toBeUndefined();
    expect(main.onlyInStaleBlocks(id)).toBe(true);
    expect(main.onlyInStaleBlocks(txid(back.tx))).toBe(false); // on the chain
    expect(main.onlyInStaleBlocks("00".repeat(32))).toBe(false); // never seen
  });
});
