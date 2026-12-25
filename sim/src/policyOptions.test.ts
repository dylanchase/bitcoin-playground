import { describe, expect, it } from "vitest";
import { transactionSize, txid } from "@playground/engine";
import { COINBASE_RESERVED_WEIGHT, MAX_BLOCK_WEIGHT, MIN_RELAY_FEE_RATE, SandboxChain, type ChainOptions } from "./chain";
import { buildPayment, bumpFee, createMultisigWallet, createWallet, spendableCoins } from "./wallet";

const COIN = 100_000_000n;
const alice = createWallet("alice");
const bob = createWallet("bob");
const carol = createWallet("carol", "p2tr");

function fundedChain(options: ChainOptions = {}, blocks = 105) {
  let clock = 1_800_000_000;
  const chain = new SandboxChain({ now: () => clock++, ...options });
  chain.mine(alice.script, blocks);
  return chain;
}

describe("minRelayFeeRate", () => {
  it("defaults to 1 sat/vB, as before", () => {
    const chain = fundedChain();
    expect(chain.minRelayFeeRate).toBe(MIN_RELAY_FEE_RATE);
    expect(MIN_RELAY_FEE_RATE).toBe(1);
    const below = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 0.9 });
    expect(chain.submitTransaction(below.tx)).toMatchObject({ ok: false, code: "fee-too-low" });
    const at = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 1 });
    expect(chain.submitTransaction(at.tx).ok).toBe(true);
  });

  it("a lower floor accepts fractional rates, and computes the fee from them exactly", () => {
    const chain = fundedChain({ minRelayFeeRate: 0.1 });
    const p = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 0.14 });
    expect(p.fee).toBe(BigInt(Math.ceil(0.14 * p.vsize)));
    expect(p.feeRate).toBeGreaterThanOrEqual(0.14);
    expect(p.feeRate).toBeLessThan(0.14 + 1 / p.vsize);
    const v = chain.submitTransaction(p.tx);
    expect(v).toMatchObject({ ok: true });
  });

  it("still refuses what is below the lower floor, with the floor in the reason", () => {
    const chain = fundedChain({ minRelayFeeRate: 0.1 });
    const p = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 0.05 });
    const v = chain.submitTransaction(p.tx);
    expect(v).toMatchObject({ ok: false, code: "fee-too-low" });
    expect(!v.ok && v.reason).toMatch(/at least 0\.1 sat\/vB/);
  });

  it("is exact at the boundary: the fee rounded up to a whole satoshi is enough", () => {
    const chain = fundedChain({ minRelayFeeRate: 0.1 });
    // ceil(0.1 × vsize) satoshis is the least the node takes, and it takes it.
    const p = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 0.1 });
    expect(p.fee).toBe(BigInt(Math.ceil(0.1 * p.vsize)));
    expect(chain.submitTransaction(p.tx).ok).toBe(true);
  });

  it("sets the extra a replacement must pay for its own size", () => {
    const chain = fundedChain({ minRelayFeeRate: 0.1 });
    const original = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 0.2 });
    expect(chain.submitTransaction(original.tx).ok).toBe(true);
    // At 1 sat/vB the increment would be about 141 sat; at 0.1 it is about 15. A bump of 0.2 → 0.35 adds about 21 sat.
    const small = bumpFee(chain, alice, original, 0.35);
    expect(small.fee - original.fee).toBeLessThan(BigInt(small.vsize));
    expect(small.fee - original.fee).toBeGreaterThanOrEqual(BigInt(Math.ceil(0.1 * small.vsize)));
    const v = chain.submitTransaction(small.tx);
    expect(v).toMatchObject({ ok: true, replaced: [txid(original.tx)] });
  });

  it("refuses a replacement that pays less extra than the lower floor for its size", () => {
    const chain = fundedChain({ minRelayFeeRate: 0.1 });
    const original = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 0.2 });
    expect(chain.submitTransaction(original.tx).ok).toBe(true);
    const tiny = bumpFee(chain, alice, original, 0.25); // about 7 sat more, under 0.1 × 141
    const v = chain.submitTransaction(tiny.tx);
    expect(v).toMatchObject({ ok: false, code: "replacement-fee-too-low" });
    expect(!v.ok && v.reason).toMatch(/plus 0\.1 sat\/vB/);
  });

  it("is copied by fork()", () => {
    const chain = fundedChain({ minRelayFeeRate: 0.1 });
    expect(chain.fork().minRelayFeeRate).toBe(0.1);
    expect(chain.fork(chain.height, { minRelayFeeRate: 2 }).minRelayFeeRate).toBe(2);
  });

  it("refuses a negative floor", () => {
    expect(() => new SandboxChain({ minRelayFeeRate: -1 })).toThrow();
  });
});

describe("blockMaxWeight", () => {
  it("defaults to the real limit", () => {
    expect(new SandboxChain().blockMaxWeight).toBe(MAX_BLOCK_WEIGHT);
  });

  it("makes mine() build small blocks without being told each time", () => {
    const usable = 3 * 141 + 10; // room for three ordinary payments, not four
    const chain = fundedChain({ blockMaxWeight: COINBASE_RESERVED_WEIGHT + usable * 4 });
    for (let n = 0; n < 5; n++) {
      const p = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 2 + n });
      expect(chain.submitTransaction(p.tx).ok).toBe(true);
    }
    const [block] = chain.mine(bob.script);
    expect(block!.block.transactions.length - 1).toBe(3);
    expect(chain.mempool.size).toBe(2);
    // A per-call size still wins.
    const [big] = chain.mine(bob.script, 1, { maxWeight: MAX_BLOCK_WEIGHT });
    expect(big!.block.transactions.length - 1).toBe(2);
  });

  it("does not limit blocks received from others (it is policy, not consensus)", () => {
    const small = fundedChain({ blockMaxWeight: COINBASE_RESERVED_WEIGHT + 200 * 4 });
    const big = small.fork(small.height, { blockMaxWeight: MAX_BLOCK_WEIGHT });
    for (let n = 0; n < 3; n++) {
      const p = buildPayment(big, alice, { to: bob.address, amount: COIN, feeRate: 2 });
      expect(big.submitTransaction(p.tx).ok).toBe(true);
    }
    const [block] = big.mine(bob.script);
    expect(block!.block.transactions.length - 1).toBe(3);
    expect(small.submitBlock(block!.block)).toMatchObject({ ok: true, status: "extended" });
  });

  it("is copied by fork(), and refuses a size with no room for payments", () => {
    const chain = fundedChain({ blockMaxWeight: 40_000 });
    expect(chain.fork().blockMaxWeight).toBe(40_000);
    expect(() => new SandboxChain({ blockMaxWeight: COINBASE_RESERVED_WEIGHT })).toThrow();
  });
});

describe("payments with several outputs, and sweeps", () => {
  it("pays several people in one transaction, with change last", () => {
    const chain = fundedChain();
    const p = buildPayment(chain, alice, { to: bob.address, amount: COIN, extraOutputs: [{ to: carol.address, amount: 2n * COIN }, { to: bob.script, amount: 5000n }], feeRate: 3 });
    expect(p.tx.outputs.map((o) => o.value).slice(0, 3)).toEqual([COIN, 2n * COIN, 5000n]);
    expect(p.changeIndex).toBe(3);
    expect(p.fee).toBe(BigInt(Math.ceil(3 * p.vsize)));
    expect(chain.submitTransaction(p.tx).ok).toBe(true);
  });

  it("refuses an extra output that is dust", () => {
    const chain = fundedChain();
    expect(() => buildPayment(chain, alice, { to: bob.address, amount: COIN, extraOutputs: [{ to: bob.address, amount: 10n }], feeRate: 3 })).toThrow(/dust/);
  });

  it("bumping keeps every output except the change (negative: nothing dropped)", () => {
    const chain = fundedChain();
    const p = buildPayment(chain, alice, { to: bob.address, amount: COIN, extraOutputs: [{ to: carol.address, amount: 2n * COIN }], feeRate: 2 });
    expect(chain.submitTransaction(p.tx).ok).toBe(true);
    const bumped = bumpFee(chain, alice, p, 10);
    expect(bumped.tx.outputs.slice(0, 2)).toEqual(p.tx.outputs.slice(0, 2));
    expect(bumped.tx.outputs[2]!.value).toBe(p.tx.outputs[2]!.value - (bumped.fee - p.fee));
    expect(chain.submitTransaction(bumped.tx).ok).toBe(true);
  });

  it("a sweep sends everything less the fee, and a bump takes the extra from what is sent", () => {
    const chain = fundedChain();
    const coins = spendableCoins(chain, alice).slice(0, 2);
    const total = coins.reduce((n, c) => n + c.value, 0n);
    const p = buildPayment(chain, alice, { to: bob.address, amount: 0n, feeRate: 2, coins, sweep: true });
    expect(p.tx.outputs).toHaveLength(1);
    expect(p.changeIndex).toBeNull();
    expect(p.tx.outputs[0]!.value + p.fee).toBe(total);
    expect(p.fee).toBe(BigInt(Math.ceil(2 * transactionSize(p.tx).vsize)));
    expect(chain.submitTransaction(p.tx).ok).toBe(true);
    const bumped = bumpFee(chain, alice, p, 5);
    expect(bumped.tx.outputs).toHaveLength(1);
    expect(bumped.tx.outputs[0]!.value).toBe(total - bumped.fee);
    expect(chain.submitTransaction(bumped.tx).ok).toBe(true);
  });

  it("a bump keeps whether the original signalled", () => {
    const chain = fundedChain({ fullRbf: true });
    const p = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 2, replaceable: false });
    expect(chain.submitTransaction(p.tx).ok).toBe(true);
    const bumped = bumpFee(chain, alice, p, 10);
    expect(bumped.tx.inputs.every((i) => i.sequence === 0xffffffff)).toBe(true);
  });

  it("works for a shared wallet's outputs too", () => {
    const chain = fundedChain();
    const shared = createMultisigWallet(["alice", "bob", "carol"], 2);
    const fund = buildPayment(chain, alice, { to: shared.script, amount: COIN, extraOutputs: [{ to: shared.script, amount: COIN }], feeRate: 2 });
    expect(chain.submitTransaction(fund.tx).ok).toBe(true);
    chain.mine(bob.script);
    const coins = spendableCoins(chain, shared);
    expect(coins).toHaveLength(2);
    const p = buildPayment(chain, shared, { to: bob.address, amount: COIN, feeRate: 2, coins });
    expect(chain.submitTransaction(p.tx).ok).toBe(true);
  });
});
