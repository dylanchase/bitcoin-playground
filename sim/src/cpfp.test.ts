import { txid } from "@playground/engine";
import { describe, expect, it } from "vitest";
import { projectMempool } from "./blockTemplate";
import { SandboxChain } from "./chain";
import { buildChild, buildPayment, createWallet, WalletError, walletBalance, type Wallet } from "./wallet";

// Every transaction here is built and signed in the sandbox, like the other chain tests.
const COIN = 100_000_000n;
const alice = createWallet("alice");
const bob = createWallet("bob");
const carol = createWallet("carol");
const dave = createWallet("dave");
/** Room for exactly three one-input, two-output SegWit payments (141 vB, 564 weight units) after the coinbase's share. */
const SMALL_BLOCK = 8_000 + 3 * 700;

function busyChain() {
  let clock = 1_800_000_000;
  const chain = new SandboxChain({ now: () => clock++ });
  chain.mine(alice.script, 106); // six mature coins
  const crowd = [0, 1, 2].map(() => {
    const p = buildPayment(chain, alice, { to: carol.address, amount: COIN, feeRate: 20 });
    expect(chain.submitTransaction(p.tx).ok).toBe(true);
    return txid(p.tx);
  });
  return { chain, crowd };
}

function stuckPayment(chain: SandboxChain, from: Wallet = alice) {
  const p = buildPayment(chain, from, { to: bob.address, amount: COIN, feeRate: 1 });
  expect(chain.submitTransaction(p.tx).ok).toBe(true);
  return { payment: p, id: txid(p.tx), bobVout: p.tx.outputs.findIndex((o) => o.value === COIN) };
}

describe("child pays for parent, on the chain", () => {
  it("a stuck parent is mined in the next block once its child pays enough, parent first", () => {
    const { chain, crowd } = busyChain();
    const stuck = stuckPayment(chain);
    chain.mine(dave.script, 1, { maxWeight: SMALL_BLOCK });
    expect(chain.mempool.has(stuck.id)).toBe(true); // the crowd went first
    for (let n = 0; n < 3; n++) {
      const p = buildPayment(chain, alice, { to: carol.address, amount: COIN, feeRate: 20 });
      expect(chain.submitTransaction(p.tx).ok).toBe(true);
    }

    // Bob cannot replace Alice's payment, but he can spend what it pays him.
    const child = buildChild(chain, bob, stuck.id, stuck.bobVout, 30);
    const verdict = chain.submitTransaction(child.tx);
    expect(verdict.ok).toBe(true);
    const m = child.maths;
    expect(m.ancestors).toEqual([stuck.id]);
    expect(m.ancestorFee).toBe(stuck.payment.fee);
    expect(m.packageVsize).toBe(stuck.payment.vsize + child.vsize);
    expect(m.needed).toBe(BigInt(Math.ceil(30 * m.packageVsize)));
    expect(m.childFee).toBe(m.needed - m.ancestorFee);
    expect(m.setBy).toBe("package");
    expect(m.packageRate).toBeGreaterThanOrEqual(30);
    expect(m.packageRate).toBeLessThan(30 + 1 / m.packageVsize + 1e-9);

    // The mempool shows why: the parent's effective rate is the package's.
    const projection = projectMempool(chain);
    expect(projection.get(stuck.id)).toEqual({ block: 1, order: 0, rate: m.packageRate });
    expect(chain.mempool.get(stuck.id)!.feeRate).toBeCloseTo(1, 1);

    const [block] = chain.mine(dave.script, 1, { maxWeight: SMALL_BLOCK });
    const ids = block!.block.transactions.slice(1).map(txid);
    expect(ids.slice(0, 2)).toEqual([stuck.id, txid(child.tx)]);
    expect(ids).toHaveLength(3); // the package took two of the three places
    expect(crowd.every((c) => !chain.mempool.has(c))).toBe(true); // the first crowd went in the block before
    expect(walletBalance(chain, bob).spendable).toBe(COIN - child.fee);
  });

  it("works for the sender too, spending the change", () => {
    const { chain } = busyChain();
    const stuck = stuckPayment(chain);
    const child = buildChild(chain, alice, stuck.id, stuck.payment.changeIndex!, 25);
    expect(chain.submitTransaction(child.tx).ok).toBe(true);
    const [block] = chain.mine(dave.script, 1, { maxWeight: SMALL_BLOCK });
    expect(block!.block.transactions.slice(1).map(txid).slice(0, 2)).toEqual([stuck.id, txid(child.tx)]);
  });

  it("counts a waiting grandparent in the package", () => {
    let clock = 1_800_000_000;
    const chain = new SandboxChain({ now: () => clock++ });
    chain.mine(alice.script, 100); // one spendable coin, so the second payment spends the first one's change
    const first = buildPayment(chain, alice, { to: carol.address, amount: COIN, feeRate: 1 });
    expect(chain.submitTransaction(first.tx).ok).toBe(true);
    const second = stuckPayment(chain);
    expect(chain.mempool.get(second.id)!.parents).toEqual([txid(first.tx)]);
    const child = buildChild(chain, bob, second.id, second.bobVout, 10);
    expect(child.maths.ancestors).toEqual([txid(first.tx), second.id]);
    expect(child.maths.ancestorFee).toBe(first.fee + second.payment.fee);
    expect(child.maths.childFee).toBe(BigInt(Math.ceil(10 * child.maths.packageVsize)) - child.maths.ancestorFee);
  });

  it("when the parent already pays the target, the child just pays the target for its own size", () => {
    const { chain } = busyChain();
    const p = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 40 });
    expect(chain.submitTransaction(p.tx).ok).toBe(true);
    const child = buildChild(chain, bob, txid(p.tx), p.tx.outputs.findIndex((o) => o.value === COIN), 5);
    expect(child.maths.setBy).toBe("own");
    expect(child.fee).toBe(BigInt(Math.ceil(5 * child.vsize)));
  });

  it("works with a legacy (ECDSA, P2PKH) wallet, whose signatures vary in size", () => {
    const legacy = createWallet("alice", "p2pkh");
    let clock = 1_800_000_000;
    const chain = new SandboxChain({ now: () => clock++ });
    chain.mine(alice.script, 101);
    const p = buildPayment(chain, alice, { to: legacy.address, amount: COIN, feeRate: 1 });
    expect(chain.submitTransaction(p.tx).ok).toBe(true);
    for (const rate of [3, 7.5, 33.3]) {
      const child = buildChild(chain, legacy, txid(p.tx), p.tx.outputs.findIndex((o) => o.value === COIN), rate);
      expect(child.maths.packageRate).toBeGreaterThanOrEqual(rate);
      // At most one byte the signature did not need, at the target rate, plus rounding up to a satoshi.
      expect(child.maths.packageRate).toBeLessThan(rate + (rate + 1) / child.maths.packageVsize);
    }
  });

  it("explains what it cannot do", () => {
    const { chain } = busyChain();
    const stuck = stuckPayment(chain);
    expect(() => buildChild(chain, carol, stuck.id, stuck.bobVout, 30)).toThrow(/does not belong to carol/);
    expect(() => buildChild(chain, bob, stuck.id, 9, 30)).toThrow(/no output 9/);
    expect(() => buildChild(chain, bob, "00".repeat(32), 0, 30)).toThrow(WalletError);
    expect(() => buildChild(chain, bob, stuck.id, stuck.bobVout, 0)).toThrow(/more than zero/);
    expect(() => buildChild(chain, bob, stuck.id, stuck.bobVout, Infinity)).toThrow(WalletError);
    const child = buildChild(chain, bob, stuck.id, stuck.bobVout, 30);
    expect(chain.submitTransaction(child.tx).ok).toBe(true);
    expect(() => buildChild(chain, bob, stuck.id, stuck.bobVout, 40)).toThrow(/already being spent/);
    chain.mine(dave.script);
    expect(() => buildChild(chain, bob, stuck.id, stuck.bobVout, 30)).toThrow(/not waiting/);
  });

  it("a package too big for the block is skipped, and the rest of the block still fills", () => {
    const { chain, crowd } = busyChain();
    const stuck = stuckPayment(chain);
    const child = buildChild(chain, bob, stuck.id, stuck.bobVout, 100);
    expect(chain.submitTransaction(child.tx).ok).toBe(true);
    // Room for one crowd payment and a bit: the two-payment package does not fit, a single payment does.
    const [block] = chain.mine(dave.script, 1, { maxWeight: 8_000 + 700 });
    const ids = block!.block.transactions.slice(1).map(txid);
    expect(ids).toEqual([crowd[0]]);
    expect(chain.mempool.has(stuck.id) && chain.mempool.has(txid(child.tx))).toBe(true);
  });

  it("a replacement of the parent throws the child out with it", () => {
    const { chain } = busyChain();
    const stuck = stuckPayment(chain);
    const child = buildChild(chain, bob, stuck.id, stuck.bobVout, 30);
    expect(chain.submitTransaction(child.tx).ok).toBe(true);
    const redirected = buildPayment(chain, alice, { to: carol.address, amount: COIN, feeRate: 80, coins: stuck.payment.inputs });
    const v = chain.submitTransaction(redirected.tx);
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.replaced.sort()).toEqual([stuck.id, txid(child.tx)].sort());
  });
});
