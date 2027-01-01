import { describe, expect, it } from "vitest";
import { classifyScript, hexToBytes, bytesToHex, taprootOutputKey, transactionSize, verifySpend, txid } from "@playground/engine";
import { SandboxChain } from "./chain";
import { NUMS_INTERNAL_KEY } from "./scripts";
import { buildPayment, createMultisigWallet, createWallet, walletBalance, type Wallet } from "./wallet";

const COIN = 100_000_000n;
const bob = createWallet("bob");

/** A chain where `owner` has coins it can spend. */
function fund(owner: Wallet, blocks = 101) {
  let t = 1_800_000_000;
  const chain = new SandboxChain({ now: () => t++ });
  chain.mine(owner.script, blocks);
  return chain;
}

const pay = (chain: SandboxChain, from: Wallet, signers?: string[], to = bob) =>
  buildPayment(chain, from, { to: to.address, amount: COIN, feeRate: 2, signers });

describe("the unspendable internal key", () => {
  it("is the SHA-256 of the generator point, as BIP341 says, and is a valid x coordinate", () => {
    expect(bytesToHex(NUMS_INTERNAL_KEY)).toBe("50929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0");
    expect(taprootOutputKey(NUMS_INTERNAL_KEY)).not.toBeNull();
  });
});

describe("P2WSH multisig", () => {
  const trio = createMultisigWallet(["carol", "alice", "bob"], 2); // names out of order on purpose

  it("makes the same address whatever order the keys are listed in", () => {
    expect(createMultisigWallet(["alice", "bob", "carol"], 2).address).toBe(trio.address);
    expect(createMultisigWallet(["alice", "bob", "carol"], 3).address).not.toBe(trio.address);
    expect(trio.address).toMatch(/^bcrt1q/);
    expect(classifyScript(trio.script).type).toBe("p2wsh");
    expect(classifyScript(trio.witnessScript!)).toMatchObject({ type: "multisig", required: 2, total: 3 });
  });

  it("can be funded, and spent with any two of the three", () => {
    const chain = fund(trio);
    expect(walletBalance(chain, trio).spendable).toBe(100n * COIN);
    for (const pair of [["alice", "bob"], ["alice", "carol"], ["bob", "carol"]]) {
      const p = pay(chain, trio, pair);
      expect(chain.submitTransaction(p.tx).ok, pair.join()).toBe(true);
      chain.mempool.clear();
    }
  });

  it("refuses one signature, with the node's reason", () => {
    const chain = fund(trio);
    const verdict = chain.submitTransaction(pay(chain, trio, ["alice"]).tx);
    expect(verdict).toMatchObject({ ok: false, code: "bad-script" });
  });

  it("ignores extra signers rather than breaking (CHECKMULTISIG wants exactly m)", () => {
    const chain = fund(trio);
    const p = pay(chain, trio, ["alice", "bob", "carol"]);
    expect(p.tx.inputs[0]!.witness).toHaveLength(4); // empty item, two signatures, the script
    expect(chain.submitTransaction(p.tx).ok).toBe(true);
  });

  it("refuses a witness whose extra item is not empty, as a node has since SegWit (NULLDUMMY)", () => {
    const chain = fund(trio);
    const p = pay(chain, trio);
    const altered = structuredClone(p.tx);
    altered.inputs[0]!.witness[0] = Uint8Array.of(1); // the signatures do not cover it, so they are still good
    const verdict = chain.submitTransaction(altered);
    expect(verdict).toMatchObject({ ok: false, code: "bad-script" });
    if (verdict.ok) return;
    expect(verdict.reason).toContain("extra item CHECKMULTISIG takes is not empty");
    expect(verdict.reason).not.toContain("did not match");
    expect(chain.submitTransaction(p.tx).ok).toBe(true);
  });

  it("refuses a signer that is not part of it", () => {
    const chain = fund(trio);
    const dave = createWallet("dave");
    // dave is not a keyholder, so filtered out: this leaves a single signature
    expect(chain.submitTransaction(pay(chain, trio, ["alice", "dave"]).tx)).toMatchObject({ ok: false, code: "bad-script" });
    void dave;
  });

  it("is confirmed by a block and the balance moves", () => {
    const chain = fund(trio);
    const p = pay(chain, trio);
    chain.submitTransaction(p.tx);
    chain.mine(bob.script);
    expect(walletBalance(chain, bob).spendable).toBe(COIN);
    expect(chain.blocks.at(-1)!.block.transactions.map(txid)).toContain(txid(p.tx));
  });

  it("is bigger than a single key payment: the script and the signatures are all revealed", () => {
    const single = createWallet("alice");
    const a = transactionSize(pay(fund(single), single).tx).vsize;
    const b = transactionSize(pay(fund(trio), trio).tx).vsize;
    expect(b).toBeGreaterThan(a);
  });

  it("supports 1-of-1 up to 16 keys, and nothing else", () => {
    expect(() => createMultisigWallet(["alice"], 2)).toThrow(/not a valid multisig/);
    expect(() => createMultisigWallet(["alice", "bob"], 0)).toThrow(/not a valid multisig/);
    expect(createMultisigWallet(["alice", "bob"], 2).required).toBe(2);
  });
});

describe("Taproot, single key", () => {
  const carolTr = createWallet("carol", "p2tr");

  it("has a bcrt1p address and an output key that is the key plus a tweak", () => {
    expect(carolTr.address).toMatch(/^bcrt1p/);
    expect(classifyScript(carolTr.script).type).toBe("p2tr");
    expect(bytesToHex(carolTr.script.slice(2))).toBe(bytesToHex(taprootOutputKey(carolTr.key.publicKey.slice(1))!.key));
  });

  it("spends with one 64-byte Schnorr signature and the node accepts it", () => {
    const chain = fund(carolTr);
    const p = pay(chain, carolTr);
    expect(p.tx.inputs[0]!.witness).toHaveLength(1);
    expect(p.tx.inputs[0]!.witness[0]).toHaveLength(64);
    expect(chain.submitTransaction(p.tx).ok).toBe(true);
    chain.mine(bob.script);
    expect(walletBalance(chain, bob).spendable).toBe(COIN);
  });

  it("works for every key, whether its public point has an even or odd y", () => {
    for (const name of ["alice", "bob", "carol", "dave", "eve"] as const) {
      const w = createWallet(name, "p2tr");
      const chain = fund(w, 101);
      expect(chain.submitTransaction(pay(chain, w, undefined, createWallet("alice")).tx).ok, name).toBe(true);
    }
  });

  it("is smaller than the SegWit v0 equivalent, once the outputs are the same", () => {
    const wpkh = createWallet("alice");
    const size = (w: Wallet) => transactionSize(buildPayment(fund(w), w, { to: bob.address, amount: COIN, feeRate: 2, changeTo: bob.script }).tx).vsize;
    expect(size(carolTr)).toBeLessThan(size(wpkh)); // a 64-byte signature and no public key, against about 72 + 33 bytes
  });

  it("refuses a damaged signature", () => {
    const chain = fund(carolTr);
    const p = pay(chain, carolTr);
    p.tx.inputs[0]!.witness[0]![5]! ^= 1;
    expect(chain.submitTransaction(p.tx)).toMatchObject({ ok: false, code: "bad-script" });
  });

  it("refuses an amount changed after signing, because Taproot signatures cover every input's amount and script", () => {
    const chain = fund(carolTr);
    const p = pay(chain, carolTr);
    p.tx.outputs[0]!.value -= 1n;
    expect(chain.submitTransaction(p.tx)).toMatchObject({ ok: false, code: "bad-script" });
  });
});

describe("Taproot multisig (script path)", () => {
  const trio = createMultisigWallet(["alice", "bob", "carol"], 2, "p2tr");

  it("has a Taproot address that does not show it is a multisig", () => {
    expect(trio.address).toMatch(/^bcrt1p/);
    expect(classifyScript(trio.script).type).toBe("p2tr");
    expect(trio.taproot!.internalKey).toEqual(NUMS_INTERNAL_KEY);
  });

  it("spends through the script with any two keys", () => {
    for (const pair of [["alice", "bob"], ["alice", "carol"], ["bob", "carol"]]) {
      const chain = fund(trio);
      const p = pay(chain, trio, pair);
      expect(chain.submitTransaction(p.tx).ok, pair.join()).toBe(true);
    }
  });

  it("reveals the script and a control block, and an empty slot for the key that did not sign", () => {
    const chain = fund(trio);
    const w = pay(chain, trio, ["alice", "bob"]).tx.inputs[0]!.witness;
    expect(w).toHaveLength(5); // three signature slots, the script, the control block
    expect(w.filter((x) => x.length === 64)).toHaveLength(2);
    expect(w.filter((x) => x.length === 0)).toHaveLength(1);
    expect(w[4]).toHaveLength(33); // a control block with no path: version byte plus the internal key
  });

  it("refuses a single signature", () => {
    const chain = fund(trio);
    expect(chain.submitTransaction(pay(chain, trio, ["alice"]).tx)).toMatchObject({ ok: false, code: "bad-script" });
  });

  it("is verified by the engine's own Taproot code as a script path spend", () => {
    const chain = fund(trio);
    const p = pay(chain, trio);
    const coin = p.inputs[0]!;
    const trace = verifySpend(p.tx, 0, { scriptPubKey: coin.scriptPubKey, value: coin.value }, { prevouts: p.inputs.map((c) => ({ scriptPubKey: c.scriptPubKey, value: c.value })) });
    expect(trace.valid).toBe(true);
    expect(trace.taproot?.path).toBe("script");
  });

  it("can be mined and then spent again", () => {
    const chain = fund(trio);
    chain.submitTransaction(pay(chain, trio).tx);
    chain.mine(trio.script);
    expect(walletBalance(chain, bob).spendable).toBe(COIN);
    expect(chain.submitTransaction(pay(chain, trio, ["bob", "carol"]).tx).ok).toBe(true);
  });
});

void hexToBytes;
