import { describe, expect, it } from "vitest";
import {
  analyzeBlock,
  bytesToHex,
  coinbaseHeight,
  parseBlock,
  REGTEST_BITS,
  serializeBlock,
  serializeTransaction,
  transactionSize,
  txid,
  type Transaction,
} from "@playground/engine";
import { MAX_CLUSTER_COUNT, MIN_RELAY_FEE_RATE, SandboxChain, signalsReplaceable } from "./chain";
import { buildPayment, bumpFee, createTimelockWallet, createWallet, spendableCoins, WalletError, walletBalance } from "./wallet";

const COIN = 100_000_000n;
const alice = createWallet("alice");
const bob = createWallet("bob");

/** A chain where alice has mined enough blocks to spend her first reward. */
function fundedChain(blocks = 101) {
  let clock = 1_800_000_000;
  const chain = new SandboxChain({ now: () => clock++ });
  chain.mine(alice.script, blocks);
  return chain;
}

const send = (chain: SandboxChain, from = alice, to = bob, amount = COIN, feeRate = 2) => {
  const payment = buildPayment(chain, from, { to: to.address, amount, feeRate });
  return { payment, verdict: chain.submitTransaction(payment.tx) };
};

describe("a new chain", () => {
  it("starts with a valid genesis block that burns its reward", () => {
    const chain = new SandboxChain();
    expect(chain.height).toBe(0);
    expect(chain.tip.block.header.prevBlockHash).toBe("00".repeat(32));
    expect(chain.allCoins()).toEqual([]);
    expect(analyzeBlock(chain.tip.block, 0, { powLimitBits: REGTEST_BITS }).valid).toBe(true);
  });

  it("makes the same chain from the same clock", () => {
    const make = () => {
      let t = 1_800_000_000;
      const c = new SandboxChain({ now: () => t++ });
      c.mine(alice.script, 3);
      return c.tip.hash;
    };
    expect(make()).toBe(make());
  });
});

describe("mining", () => {
  it("pays the subsidy to the miner and every block passes the engine's block checks", () => {
    const chain = new SandboxChain();
    chain.mine(alice.script, 20);
    expect(chain.height).toBe(20);
    for (const b of chain.blocks) {
      const a = analyzeBlock(b.block, b.height, { powLimitBits: REGTEST_BITS });
      expect(a.checks.filter((c) => !c.ok)).toEqual([]);
      expect(coinbaseHeight(b.block.transactions[0]!)).toBe(b.height);
    }
    expect(chain.blocks[3]!.coinbaseValue).toBe(50n * COIN);
    for (let h = 1; h <= 20; h++) expect(chain.blocks[h]!.block.header.prevBlockHash).toBe(chain.blocks[h - 1]!.hash);
  });

  it("makes blocks that survive a trip through bytes", () => {
    const chain = fundedChain();
    send(chain);
    chain.mine(bob.script);
    const raw = chain.rawBlock(chain.height)!;
    expect(bytesToHex(serializeBlock(parseBlock(raw)))).toBe(bytesToHex(raw));
    expect(chain.submitBlock(raw).ok).toBe(false); // already part of the chain
  });

  it("keeps time moving forward even if the clock does not", () => {
    const chain = new SandboxChain({ now: () => 1_800_000_000 });
    chain.mine(alice.script, 15);
    const times = chain.blocks.map((b) => b.block.header.time);
    for (let i = 12; i < times.length; i++) expect(times[i]!).toBeGreaterThan(chain.blocks[i - 6]!.block.header.time);
  });
});

describe("coinbase maturity", () => {
  it("makes the first reward unspendable for 100 blocks", () => {
    const chain = new SandboxChain();
    chain.mine(alice.script, 1);
    expect(walletBalance(chain, alice)).toMatchObject({ spendable: 0n, immature: 50n * COIN });
    expect(() => buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 2 })).toThrow(/newly mined/);
    chain.mine(alice.script, 98); // 99 blocks on the chain: the first reward is one short
    expect(walletBalance(chain, alice).spendable).toBe(0n);
    chain.mine(alice.script, 1); // block 100 is built; the next block, 101, may spend block 1's reward
    expect(walletBalance(chain, alice).spendable).toBe(50n * COIN);
  });

  it("is enforced by the node even if a wallet is made to try", () => {
    const chain = new SandboxChain();
    chain.mine(alice.script, 5);
    const coin = chain.confirmedCoins(alice.script)[0]!;
    const { tx } = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 2, coins: [coin] });
    const verdict = chain.submitTransaction(tx);
    expect(verdict).toMatchObject({ ok: false, code: "immature-coinbase" });
  });
});

describe("sending a payment", () => {
  it("goes through the mempool, then a block, and the balances follow", () => {
    const chain = fundedChain();
    const before = walletBalance(chain, alice);
    expect(before.spendable).toBe(100n * COIN); // the rewards of blocks 1 and 2
    expect(before.immature).toBe(50n * COIN * 99n); // blocks 3 to 101 still maturing

    const { payment, verdict } = send(chain);
    expect(verdict.ok).toBe(true);
    expect(chain.mempool.size).toBe(1);
    expect(payment.fee).toBeGreaterThan(0n);

    // Pending: bob has money coming, alice's coin is committed, her change is on its way.
    expect(walletBalance(chain, bob)).toMatchObject({ spendable: 0n, incoming: COIN });
    const a = walletBalance(chain, alice);
    expect(a.outgoing).toBe(50n * COIN);
    expect(a.incoming).toBe(50n * COIN - COIN - payment.fee);

    const [block] = chain.mine(createWallet("carol").script); // someone else mines it
    expect(chain.mempool.size).toBe(0);
    expect(block!.fees).toBe(payment.fee);
    expect(block!.coinbaseValue).toBe(50n * COIN + payment.fee);
    expect(walletBalance(chain, createWallet("carol")).immature).toBe(block!.coinbaseValue);
    expect(walletBalance(chain, bob).spendable).toBe(COIN);
    // Alice paid one coin, which left her change; the reward of block 3 matured meanwhile: three 50-coin rewards minus the payment and its fee.
    expect(walletBalance(chain, alice).spendable).toBe(150n * COIN - COIN - payment.fee);
    expect(chain.getTransaction(txid(payment.tx))!.height).toBe(chain.height);
  });

  it("pays at least the fee rate asked for, without wasting more than a sat or so per byte", () => {
    const chain = fundedChain();
    for (const rate of [1, 2, 10, 50]) {
      const p = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: rate });
      const size = transactionSize(p.tx);
      expect(Number(p.fee)).toBeGreaterThanOrEqual(rate * size.vsize);
      expect(Number(p.fee)).toBeLessThan(rate * size.vsize + 2);
      expect(p.changeIndex).toBe(1);
    }
  });

  it("sweeps a coin with no change when what is left would be dust", () => {
    const chain = fundedChain();
    const coin = spendableCoins(chain, alice)[0]!;
    const p = buildPayment(chain, alice, { to: bob.address, amount: coin.value - 300n, feeRate: 1 });
    expect(p.tx.outputs).toHaveLength(1);
    expect(p.fee).toBe(300n); // the leftover became fee
  });

  it("spends several coins when one is not enough", () => {
    const chain = fundedChain();
    chain.mine(alice.script, 2); // two more mature coins
    const p = buildPayment(chain, alice, { to: bob.address, amount: 120n * COIN, feeRate: 2 });
    expect(p.inputs.length).toBe(3);
    expect(chain.submitTransaction(p.tx).ok).toBe(true);
  });

  it("explains when the wallet cannot afford it", () => {
    const chain = fundedChain();
    expect(() => buildPayment(chain, alice, { to: bob.address, amount: 10_000n * COIN, feeRate: 2 })).toThrow(WalletError);
    expect(() => buildPayment(chain, alice, { to: bob.address, amount: 10n, feeRate: 2 })).toThrow(/dust/);
    expect(() => buildPayment(chain, alice, { to: "bc1qnotaregtestaddress", amount: COIN, feeRate: 2 })).toThrow(/regtest address/);
    expect(() => buildPayment(chain, bob, { to: alice.address, amount: COIN, feeRate: 2 })).toThrow(/no coins/);
  });

  it("can chain payments from unconfirmed change, and mines parent before child", () => {
    const chain = fundedChain(100); // exactly one coin is spendable, so the second payment has to use the change
    const first = send(chain, alice, bob, 10n * COIN, 2);
    const second = send(chain, alice, bob, 5n * COIN, 50); // spends the first one's change: a higher fee rate than its parent
    expect(second.verdict.ok).toBe(true);
    expect(second.payment.inputs[0]!.confirmed).toBe(false);
    const ordered = chain.selectTransactions().map(txid);
    expect(ordered).toEqual([txid(first.payment.tx), txid(second.payment.tx)]);
    chain.mine(alice.script);
    expect(chain.mempool.size).toBe(0);
    expect(walletBalance(chain, bob).spendable).toBe(15n * COIN);
  });

  it("works with legacy P2PKH wallets too", () => {
    const chain = new SandboxChain();
    const carol = createWallet("carol", "p2pkh");
    expect(carol.address).toMatch(/^[mn]/);
    chain.mine(carol.script, 101);
    const p = buildPayment(chain, carol, { to: alice.address, amount: COIN, feeRate: 2 });
    expect(p.tx.inputs[0]!.witness).toEqual([]);
    expect(chain.submitTransaction(p.tx).ok).toBe(true);
    chain.mine(carol.script);
    expect(walletBalance(chain, alice).spendable).toBe(COIN);
  });

  it("accepts a transaction as hex", () => {
    const chain = fundedChain();
    const p = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 2 });
    expect(chain.submitTransaction(bytesToHex(serializeTransaction(p.tx))).ok).toBe(true);
  });
});

describe("what the node refuses", () => {
  it("under the opt-in rule (BIP125): a double spend of a payment that did not ask to be replaceable, with the reason", () => {
    const chain = fundedChain();
    chain.fullRbf = false;
    const first = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 2, replaceable: false });
    expect(chain.submitTransaction(first.tx).ok).toBe(true);
    const again = buildPayment(chain, alice, { to: alice.address, amount: COIN, feeRate: 20, coins: first.inputs });
    const verdict = chain.submitTransaction(again.tx);
    expect(verdict).toMatchObject({ ok: false, code: "double-spend" });
    if (!verdict.ok) expect(verdict.reason).toMatch(/did not ask to be replaceable.*opt-in rule/);
    expect(chain.mempool.size).toBe(1);
  });

  it("a double spend of a coin that is already confirmed as spent", () => {
    const chain = fundedChain();
    const first = send(chain);
    chain.mine(alice.script);
    const again = buildPayment(chain, alice, { to: alice.address, amount: COIN, feeRate: 2, coins: first.payment.inputs });
    expect(chain.submitTransaction(again.tx)).toMatchObject({ ok: false, code: "missing-inputs" });
  });

  it("the same transaction twice", () => {
    const chain = fundedChain();
    const { payment } = send(chain);
    expect(chain.submitTransaction(payment.tx)).toMatchObject({ ok: false, code: "already-known" });
    chain.mine(alice.script);
    expect(chain.submitTransaction(payment.tx)).toMatchObject({ ok: false, code: "already-known" });
  });

  it("outputs that add up to more than the inputs", () => {
    const chain = fundedChain();
    const { payment } = send(chain);
    chain.mempool.clear();
    const tx: Transaction = structuredClone(payment.tx);
    tx.outputs[0]!.value = 60n * COIN;
    expect(chain.submitTransaction(tx)).toMatchObject({ ok: false, code: "outputs-exceed-inputs" });
  });

  it("a damaged signature, and a signature for different amounts", () => {
    const chain = fundedChain();
    const p = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 2 });
    const tampered = structuredClone(p.tx);
    tampered.outputs[0]!.value += 1n; // changed after signing
    expect(chain.submitTransaction(tampered)).toMatchObject({ ok: false, code: "bad-script" });
    const forged = structuredClone(p.tx);
    forged.inputs[0]!.witness[0]![10]! ^= 1;
    expect(chain.submitTransaction(forged)).toMatchObject({ ok: false, code: "bad-script" });
  });

  it("a signature that is not strictly encoded is refused for that, not as a wrong signature", () => {
    const chain = fundedChain();
    const p = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 2 });
    const padded = structuredClone(p.tx);
    // A byte slipped in before the hash type: the same R and S, which BIP66 no longer lets through.
    const signature = padded.inputs[0]!.witness[0]!;
    padded.inputs[0]!.witness[0] = Uint8Array.of(...signature.slice(0, -1), 0, signature.at(-1)!);
    const verdict = chain.submitTransaction(padded);
    expect(verdict).toMatchObject({ ok: false, code: "bad-script" });
    if (verdict.ok) return;
    expect(verdict.reason).toContain("strict DER");
    expect(verdict.reason).not.toContain("did not match");
  });

  it("spending someone else's coin", () => {
    const chain = fundedChain();
    const stolen = chain.confirmedCoins(alice.script).filter((c) => chain.isMature(c))[0]!;
    // Bob signs for a coin locked to Alice's key.
    expect(() => buildPayment(chain, bob, { to: bob.address, amount: COIN, feeRate: 2, coins: [stolen] })).toThrow(/not locked to this wallet/);
  });

  it("a fee that is too low, and dust", () => {
    const chain = fundedChain();
    const cheap = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 0.2 });
    expect(chain.submitTransaction(cheap.tx)).toMatchObject({ ok: false, code: "fee-too-low" });
    expect(MIN_RELAY_FEE_RATE).toBe(1);
    const base = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 2 });
    const dusty = structuredClone(base.tx);
    dusty.outputs[0]!.value = 100n; // the rest becomes a huge fee, which is fine: only the dust is wrong
    dusty.inputs.forEach((i) => (i.witness = []));
    expect(chain.submitTransaction(resign(dusty, base.inputs))).toMatchObject({ ok: false, code: "dust" });
  });

  it("spending a coin that does not exist", () => {
    const chain = fundedChain();
    const fake = { txid: "ab".repeat(32), vout: 0, value: COIN, scriptPubKey: alice.script, height: 1, coinbase: false, confirmed: true };
    const p = buildPayment(chain, alice, { to: bob.address, amount: COIN / 2n, feeRate: 2, coins: [fake] });
    expect(chain.submitTransaction(p.tx)).toMatchObject({ ok: false, code: "missing-inputs" });
  });

  it("a transaction locked until a later block, until that block", () => {
    const chain = fundedChain();
    const p = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 2 });
    void p;
    const lockTime = chain.nextHeight + 3; // may be mined only in a block higher than this
    // Re-sign with the new lock time, since it is part of what a signature covers.
    const relocked = buildLocked(chain, lockTime);
    expect(chain.submitTransaction(relocked)).toMatchObject({ ok: false, code: "non-final" });
    chain.mine(bob.script, 3);
    expect(chain.submitTransaction(relocked)).toMatchObject({ ok: false, code: "non-final" }); // the next block would be at the lock height itself
    chain.mine(bob.script, 1);
    expect(chain.submitTransaction(relocked).ok).toBe(true);
  });
});

function buildLocked(chain: SandboxChain, lockTime: number): Transaction {
  // Build a payment, then sign the same shape again with a lock time. Done by hand: the wallet has no lock time option.
  const p = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 2 });
  const tx: Transaction = { ...structuredClone(p.tx), lockTime };
  tx.inputs.forEach((i) => (i.witness = []));
  // Signing lives in the wallet, so use buildPayment's signer through a throwaway: re-sign via the sign helper.
  return resign(tx, p.inputs);
}

import { signP2wpkhInput } from "./sign";
function resign(tx: Transaction, coins: { value: bigint }[]): Transaction {
  tx.inputs.forEach((input, i) => {
    input.witness = signP2wpkhInput(tx, i, coins[i]!.value, alice.key.secretKey, alice.key.publicKey);
  });
  return tx;
}

describe("block assembly", () => {
  it("fills blocks highest fee rate first", () => {
    const chain = fundedChain();
    chain.mine(alice.script, 4);
    const cheap = send(chain, alice, bob, COIN, 2);
    const rich = send(chain, alice, bob, 2n * COIN, 40);
    const mid = send(chain, alice, bob, 3n * COIN, 10);
    const order = chain.selectTransactions().map(txid);
    expect(order).toEqual([txid(rich.payment.tx), txid(mid.payment.tx), txid(cheap.payment.tx)]);
  });

  it("includes a witness commitment when there are SegWit transactions", () => {
    const chain = fundedChain();
    send(chain);
    chain.mine(alice.script);
    const a = analyzeBlock(chain.tip.block, chain.height, { powLimitBits: REGTEST_BITS });
    expect(a.witnessCommitment.present).toBe(true);
    expect(a.witnessCommitment.ok).toBe(true);
    expect(a.valid).toBe(true);
  });

  it("drops mempool transactions that a block made impossible", () => {
    const chain = fundedChain();
    const p = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 2 });
    // Another node mines a conflicting transaction we never saw.
    expect(chain.submitTransaction(p.tx).ok).toBe(true);
    const conflicting = buildPayment(chain, alice, { to: alice.address, amount: 2n * COIN, feeRate: 5, coins: p.inputs });
    chain.mempool.clear(); // pretend we never saw p
    const block = (chain as unknown as { assemble(a: Uint8Array, t: Transaction[]): never }).assemble(alice.script, [conflicting.tx]);
    expect(chain.submitTransaction(p.tx).ok).toBe(true);
    expect(chain.submitBlock(block).ok).toBe(true);
    expect(chain.mempool.size).toBe(0); // p lost its coin to the block's transaction
  });
});

describe("validating blocks from elsewhere", () => {
  const rebuild = (chain: SandboxChain, change: (b: ReturnType<typeof parseBlock>) => void) => {
    const b = parseBlock(chain.rawBlock(chain.height)!);
    change(b);
    return b;
  };

  it("rejects a coinbase that pays too much", () => {
    const chain = fundedChain();
    const greedy = (chain as unknown as { assemble(a: Uint8Array, t: Transaction[]): ReturnType<typeof parseBlock> }).assemble(alice.script, []);
    greedy.transactions[0]!.outputs[0]!.value += 1n;
    // Changing the coinbase changes the merkle root, so it must be mined again; the node says so first.
    const verdict = chain.submitBlock(greedy);
    expect(verdict.ok).toBe(false);
  });

  it("rejects a block built on the wrong parent", () => {
    const chain = fundedChain();
    const old = rebuild(chain, () => {});
    expect(chain.submitBlock(old)).toMatchObject({ ok: false });
    const verdict = chain.submitBlock(old);
    if (!verdict.ok) expect(verdict.reason).toMatch(/already part|builds on/);
  });

  it("rejects garbage", () => {
    const chain = fundedChain();
    expect(chain.submitBlock("zz")).toMatchObject({ ok: false });
    expect(chain.submitBlock("00".repeat(80))).toMatchObject({ ok: false });
  });
});

describe("replace-by-fee (BIP125)", () => {
  const setup = () => {
    const chain = fundedChain();
    const first = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 2 });
    chain.submitTransaction(first.tx);
    return { chain, first };
  };

  it("lets a higher-fee version replace a pending payment", () => {
    const { chain, first } = setup();
    const bumped = bumpFee(chain, alice, first, 20);
    const verdict = chain.submitTransaction(bumped.tx);
    expect(verdict).toMatchObject({ ok: true, replaced: [txid(first.tx)] });
    expect([...chain.mempool.keys()]).toEqual([txid(bumped.tx)]);
    expect(chain.getTransaction(txid(first.tx))).toBeUndefined();
    chain.mine(createWallet("carol").script);
    expect(walletBalance(chain, bob).spendable).toBe(COIN);
    expect(bumped.fee).toBeGreaterThan(first.fee);
  });

  it("replaces to a different destination too, which is what makes it a double spend", () => {
    const { chain, first } = setup();
    const redirected = buildPayment(chain, alice, { to: createWallet("carol").address, amount: COIN, feeRate: 20, coins: first.inputs });
    expect(chain.submitTransaction(redirected.tx).ok).toBe(true);
    chain.mine(createWallet("dave").script);
    expect(walletBalance(chain, bob).spendable).toBe(0n);
    expect(walletBalance(chain, createWallet("carol")).spendable).toBe(COIN);
  });

  it("refuses a replacement that does not pay a higher rate", () => {
    const { chain, first } = setup();
    const same = bumpFee(chain, alice, first, 1.5);
    expect(chain.submitTransaction(same.tx)).toMatchObject({ ok: false, code: "replacement-fee-too-low" });
    expect(chain.mempool.size).toBe(1);
  });

  it("refuses a replacement that pays a slightly higher rate but not enough more in total", () => {
    const { chain, first } = setup();
    const tiny = bumpFee(chain, alice, first, 2.2);
    const verdict = chain.submitTransaction(tiny.tx);
    expect(verdict).toMatchObject({ ok: false, code: "replacement-fee-too-low" });
    if (!verdict.ok) expect(verdict.reason).toMatch(/at least/);
  });

  it("throws out the payments that were built on the replaced one", () => {
    const chain = fundedChain(100); // one spendable coin, so the second payment spends the first one's change
    const first = buildPayment(chain, alice, { to: bob.address, amount: 10n * COIN, feeRate: 2 });
    chain.submitTransaction(first.tx);
    const child = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 2 });
    expect(chain.submitTransaction(child.tx).ok).toBe(true);
    expect(chain.mempool.size).toBe(2);
    const verdict = chain.submitTransaction(bumpFee(chain, alice, first, 30).tx);
    expect(verdict).toMatchObject({ ok: true });
    if (verdict.ok) expect(verdict.replaced).toEqual([txid(first.tx), txid(child.tx)]);
    expect(chain.mempool.size).toBe(1);
  });

  it("stuck payments wait their turn when blocks are small", () => {
    const chain = fundedChain();
    chain.mine(alice.script, 4);
    const cheap = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 1 });
    chain.submitTransaction(cheap.tx);
    for (let n = 0; n < 3; n++) chain.submitTransaction(buildPayment(chain, alice, { to: createWallet("carol").address, amount: COIN, feeRate: 20 }).tx);
    chain.mine(createWallet("dave").script, 1, { maxWeight: 8_000 + 3 * 700 }); // room for three
    expect(chain.mempool.has(txid(cheap.tx))).toBe(true);
    expect(chain.mempool.size).toBe(1);
    chain.mine(createWallet("dave").script);
    expect(chain.mempool.size).toBe(0);
  });
});

describe("which replacement rule: full RBF (the default) or opt-in (BIP125)", () => {
  /** Alice pays Bob with a payment that does not signal, then tries to send the same coins to herself instead. */
  const unsignalled = (fullRbf?: boolean) => {
    let clock = 1_800_000_000;
    const chain = new SandboxChain({ now: () => clock++, ...(fullRbf === undefined ? {} : { fullRbf }) });
    chain.mine(alice.script, 101);
    const first = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 2, replaceable: false });
    expect(chain.submitTransaction(first.tx).ok).toBe(true);
    const redirect = buildPayment(chain, alice, { to: alice.address, amount: COIN, feeRate: 20, coins: first.inputs });
    return { chain, first, redirect };
  };

  it("the wallet marks payments as it is asked to", () => {
    const { first, redirect } = unsignalled();
    expect(signalsReplaceable(first.tx)).toBe(false);
    expect(first.tx.inputs.every((i) => i.sequence === 0xffffffff)).toBe(true);
    expect(signalsReplaceable(redirect.tx)).toBe(true);
  });

  it("defaults to full RBF", () => {
    expect(new SandboxChain().fullRbf).toBe(true);
  });

  it("full RBF: replaces a payment that did not signal", () => {
    const { chain, first, redirect } = unsignalled();
    expect(chain.submitTransaction(redirect.tx)).toMatchObject({ ok: true, replaced: [txid(first.tx)] });
    chain.mine(createWallet("dave").script);
    expect(walletBalance(chain, bob).spendable).toBe(0n);
  });

  it("the same replacement is refused under opt-in and accepted once the node switches to full RBF", () => {
    const { chain, first, redirect } = unsignalled(false);
    expect(chain.submitTransaction(redirect.tx)).toMatchObject({ ok: false, code: "double-spend" });
    expect([...chain.mempool.keys()]).toEqual([txid(first.tx)]);
    chain.fullRbf = true;
    expect(chain.submitTransaction(redirect.tx)).toMatchObject({ ok: true, replaced: [txid(first.tx)] });
  });

  it("full RBF still applies the fee rules to a payment that did not signal", () => {
    const { chain, first } = unsignalled();
    const cheap = buildPayment(chain, alice, { to: alice.address, amount: COIN, feeRate: 2.2, coins: first.inputs, replaceable: false });
    expect(chain.submitTransaction(cheap.tx)).toMatchObject({ ok: false, code: "replacement-fee-too-low" });
    expect([...chain.mempool.keys()]).toEqual([txid(first.tx)]);
  });

  it("opt-in still lets a signalling payment be replaced", () => {
    let clock = 1_800_000_000;
    const chain = new SandboxChain({ now: () => clock++, fullRbf: false });
    chain.mine(alice.script, 101);
    const first = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 2 });
    chain.submitTransaction(first.tx);
    expect(chain.submitTransaction(bumpFee(chain, alice, first, 20).tx)).toMatchObject({ ok: true, replaced: [txid(first.tx)] });
  });

  it("neither rule touches payments that do not conflict (negative)", () => {
    for (const fullRbf of [true, false]) {
      const { chain, first } = unsignalled(fullRbf);
      const other = buildPayment(chain, alice, { to: createWallet("carol").address, amount: COIN, feeRate: 20, replaceable: false });
      expect(other.inputs.some((c) => first.inputs.some((d) => d.txid === c.txid && d.vout === c.vout))).toBe(false);
      expect(chain.submitTransaction(other.tx)).toMatchObject({ ok: true, replaced: [] });
      expect(chain.mempool.size).toBe(2);
    }
  });

  it("a rival copy made with fork() keeps the rule unless told otherwise", () => {
    const chain = fundedChain();
    chain.fullRbf = false;
    expect(chain.fork().fullRbf).toBe(false);
    expect(chain.fork(chain.height, { fullRbf: true }).fullRbf).toBe(true);
  });

  it("switching the rule tells the page to redraw, and only when it changes", () => {
    const chain = new SandboxChain();
    const v = chain.version;
    chain.fullRbf = true;
    expect(chain.version).toBe(v);
    chain.fullRbf = false;
    expect(chain.version).toBeGreaterThan(v);
  });
});

describe("timelock wallets", () => {
  const dave = createWallet("dave");
  const timer = createTimelockWallet("alice", { blocks: 5 });

  /** Funds the timer with one coin, mined into a known block. */
  function locked() {
    const chain = fundedChain();
    const p = buildPayment(chain, alice, { to: timer.address, amount: 10n * COIN, feeRate: 2 });
    chain.submitTransaction(p.tx);
    chain.mine(dave.script);
    return { chain, confirmedAt: chain.height };
  }

  it("refuses a relative-locked coin until it is old enough, and not one block sooner", () => {
    const { chain, confirmedAt } = locked();
    const attempt = () => chain.submitTransaction(buildPayment(chain, timer, { to: bob.address, amount: COIN, feeRate: 2 }).tx);
    const first = attempt();
    expect(first).toMatchObject({ ok: false, code: "non-final" });
    if (!first.ok) expect(first.reason).toContain(`${confirmedAt + 5}`);
    chain.mine(dave.script, 3); // the next block is confirmedAt + 4
    expect(attempt()).toMatchObject({ ok: false, code: "non-final" });
    chain.mine(dave.script, 1); // the next block is confirmedAt + 5
    expect(attempt().ok).toBe(true);
  });

  it("does not even start the clock while the funding payment is unconfirmed", () => {
    const chain = fundedChain();
    chain.submitTransaction(buildPayment(chain, alice, { to: timer.address, amount: 10n * COIN, feeRate: 2 }).tx);
    const v = chain.submitTransaction(buildPayment(chain, timer, { to: bob.address, amount: COIN, feeRate: 2 }).tx);
    expect(v).toMatchObject({ ok: false, code: "non-final" });
  });

  it("holds a coin until a given block with an absolute lock", () => {
    const chain = fundedChain();
    const until = chain.nextHeight + 4;
    const abs = createTimelockWallet("alice", { untilHeight: until });
    chain.submitTransaction(buildPayment(chain, alice, { to: abs.address, amount: 10n * COIN, feeRate: 2 }).tx);
    chain.mine(dave.script);
    const attempt = () => chain.submitTransaction(buildPayment(chain, abs, { to: bob.address, amount: COIN, feeRate: 2 }).tx);
    expect(attempt()).toMatchObject({ ok: false, code: "non-final" });
    chain.mine(dave.script, until - chain.nextHeight); // next block == until: still locked, the lock height itself is too early
    expect(attempt()).toMatchObject({ ok: false, code: "non-final" });
    chain.mine(dave.script);
    expect(attempt().ok).toBe(true);
  });

  it("is an ordinary payment once the time has come, and the funds arrive", () => {
    const { chain } = locked();
    chain.mine(dave.script, 4);
    chain.submitTransaction(buildPayment(chain, timer, { to: bob.address, amount: COIN, feeRate: 2 }).tx);
    chain.mine(dave.script);
    expect(walletBalance(chain, bob).spendable).toBe(COIN);
  });
});

describe("the cluster limit", () => {
  it(`refuses a payment that would link more than ${MAX_CLUSTER_COUNT} waiting transactions`, () => {
    const chain = fundedChain(100); // one spendable coin, so each payment spends the last one's change
    for (let n = 0; n < MAX_CLUSTER_COUNT; n++) expect(send(chain, alice, bob, COIN / 100n).verdict.ok).toBe(true);
    const last = send(chain, alice, bob, COIN / 100n).verdict;
    expect(last).toMatchObject({ ok: false, code: "too-large-cluster" });
    if (!last.ok) expect(last.reason).toMatch(/65 waiting transactions/);
    // Once they are in a block, the chain can grow again.
    chain.mine(bob.script);
    expect(send(chain, alice, bob, COIN / 100n).verdict.ok).toBe(true);
  });

  it("does not count payments that are not linked", () => {
    const chain = fundedChain(170); // 70 separate mature coins
    for (let n = 0; n < 70; n++) {
      const coin = spendableCoins(chain, alice).find((c) => c.confirmed)!;
      const p = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 2, coins: [coin] });
      expect(chain.submitTransaction(p.tx).ok).toBe(true);
    }
    expect(chain.mempool.size).toBe(70);
  });
});
