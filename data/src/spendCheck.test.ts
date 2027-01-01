import { hexToBytes, parseTransaction, txid, type Transaction } from "@playground/engine";
import { describe, expect, it } from "vitest";
import { parseCoreScript } from "../../engine/src/coreVectors/parseScript";
import scriptTests from "../../engine/src/fixtures/core/script_tests.json";
import lax from "../../engine/src/fixtures/real-lax-spends.json";
import testnet from "../../engine/src/fixtures/real-nulldummy-spend.json";
import spends from "../../engine/src/fixtures/real-spends.json";
import { checkSpend } from "./spendCheck";

const prevOutput = (input: { prevScriptPubKey: string; prevValue: number }) => ({
  scriptPubKey: hexToBytes(input.prevScriptPubKey),
  value: BigInt(input.prevValue),
});

/** A height lookup that counts how often it was asked. */
function lookup(answer: () => Promise<number | null>) {
  const calls = { count: 0 };
  return { calls, getHeight: () => (calls.count++, answer()) };
}

const old = lax.spends[1]!;
const oldTx = parseTransaction(old.txHex);
const oldPrev = prevOutput(old.inputs[0]!);

describe("checkSpend", () => {
  it("asks nothing about ordinary spends", async () => {
    const { calls, getHeight } = lookup(async () => 1);
    for (const fx of spends) {
      const tx = parseTransaction(fx.txHex);
      for (const [i, input] of fx.inputs.entries()) {
        const result = await checkSpend(tx, i, prevOutput(input), { getHeight, prevouts: fx.inputs.map(prevOutput) });
        expect(result.trace.valid, fx.kind).toBe(true);
        expect(result.ruling, fx.kind).toBeUndefined();
      }
    }
    expect(calls.count).toBe(0);
  });

  it("asks nothing when a spend fails for another reason (HAND-BUILT: an output amount is changed)", async () => {
    const fx = spends[0]!;
    const tx = parseTransaction(fx.txHex);
    const changed = { ...tx, outputs: tx.outputs.map((o) => ({ ...o, value: o.value - 1n })) };
    const { calls, getHeight } = lookup(async () => 1);
    const result = await checkSpend(changed, 0, prevOutput(fx.inputs[0]!), { getHeight });
    expect(result.trace.valid).toBe(false);
    expect(calls.count).toBe(0);
  });

  it("runs a spend from before BIP66 under the rule of its block, after one question", async () => {
    for (const fx of lax.spends) {
      const { calls, getHeight } = lookup(async () => fx.height);
      const result = await checkSpend(parseTransaction(fx.txHex), 0, prevOutput(fx.inputs[0]!), { getHeight });
      expect(result.trace.valid, fx.kind).toBe(true);
      expect(result.trace.looseSignature, fx.kind).toBe(true);
      expect(result.ruling).toEqual({ refused: "signature", kind: "mined", height: fx.height });
      expect(calls.count).toBe(1);
    }
  });

  // The heights and failures below are made up: no real spend with such a signature is in a later block or none.
  it("turns at height 363,725", async () => {
    const at = async (height: number) => checkSpend(oldTx, 0, oldPrev, { getHeight: async () => height });
    expect((await at(363_724)).trace.valid).toBe(true);
    const after = await at(363_725);
    expect(after.trace.valid).toBe(false);
    expect(after.ruling).toEqual({ refused: "signature", kind: "mined", height: 363_725 });
  });

  it("keeps the strict answer for a transaction in no block", async () => {
    const result = await checkSpend(oldTx, 0, oldPrev, { getHeight: async () => null });
    expect(result.trace.valid).toBe(false);
    expect(result.ruling).toEqual({ refused: "signature", kind: "unconfirmed" });
  });

  it("says why when the height cannot be looked up", async () => {
    const result = await checkSpend(oldTx, 0, oldPrev, { getHeight: () => Promise.reject(new Error("offline")) });
    expect(result.trace.valid).toBe(false);
    expect(result.ruling).toEqual({ refused: "signature", kind: "unknown", reason: "offline" });
  });
});

/**
 * Core's vector with strict signatures and an extra item of 1, built into a transaction as Core's tests build it. It is
 * not a spend from any chain, so every height it is given below is pretend.
 */
function coreDummySpend() {
  const rows = scriptTests as unknown as string[][];
  const [scriptSig, scriptPubKey] = rows.find((row) => row[4] === "3-of-3 with nonzero dummy but no NULLDUMMY")!;
  const prevOut = { scriptPubKey: parseCoreScript(scriptPubKey!), value: 0n };
  const credit: Transaction = {
    version: 1,
    inputs: [{ prevTxid: "00".repeat(32), vout: 0xffffffff, scriptSig: Uint8Array.of(0, 0), sequence: 0xffffffff, witness: [] }],
    outputs: [{ value: 0n, scriptPubKey: prevOut.scriptPubKey }],
    lockTime: 0,
  };
  const tx: Transaction = {
    version: 1,
    inputs: [{ prevTxid: txid(credit), vout: 0, scriptSig: parseCoreScript(scriptSig!), sequence: 0xffffffff, witness: [] }],
    outputs: [{ value: 0n, scriptPubKey: new Uint8Array() }],
    lockTime: 0,
  };
  return { tx, prevOut };
}

describe("checkSpend and CHECKMULTISIG's extra item", () => {
  const { tx, prevOut } = coreDummySpend();
  const at = (height: number) => checkSpend(tx, 0, prevOut, { getHeight: async () => height });

  it("turns at height 481,824", async () => {
    const before = await at(481_823);
    expect(before.trace.valid).toBe(true);
    expect(before.trace.looseMultisigDummy).toBe(true);
    expect(before.ruling).toEqual({ refused: "dummy", kind: "mined", height: 481_823 });

    const after = await at(481_824);
    expect(after.trace.valid).toBe(false);
    expect(after.trace.badMultisigDummy).toBe(true);
    expect(after.ruling).toEqual({ refused: "dummy", kind: "mined", height: 481_824 });
  });

  it("sets each rule from the height: after BIP66 and before SegWit, only the extra item is free", async () => {
    expect((await at(400_000)).trace.valid).toBe(true);
  });

  it("asks once", async () => {
    const { calls, getHeight } = lookup(async () => 400_000);
    await checkSpend(tx, 0, prevOut, { getHeight });
    expect(calls.count).toBe(1);
  });

  it("keeps today's answer for a transaction in no block, and says why when the lookup fails", async () => {
    const waiting = await checkSpend(tx, 0, prevOut, { getHeight: async () => null });
    expect(waiting.trace.valid).toBe(false);
    expect(waiting.ruling).toEqual({ refused: "dummy", kind: "unconfirmed" });

    const offline = await checkSpend(tx, 0, prevOut, { getHeight: () => Promise.reject(new Error("offline")) });
    expect(offline.trace.valid).toBe(false);
    expect(offline.ruling).toEqual({ refused: "dummy", kind: "unknown", reason: "offline" });
  });

  // A testnet spend that needs both old rules. Its own testnet height is below both mainnet heights too.
  it("runs a real spend that needs both rules, after one question", async () => {
    const fx = testnet.spends[0]!;
    const { calls, getHeight } = lookup(async () => fx.height);
    const result = await checkSpend(parseTransaction(fx.txHex), 0, prevOutput(fx.inputs[0]!), { getHeight });
    expect(result.trace.valid).toBe(true);
    expect(result.trace.looseSignature).toBe(true);
    expect(result.trace.looseMultisigDummy).toBe(true);
    expect(calls.count).toBe(1);
  });

  it("does not lend the signature rule to a later height (pretend: the testnet spend at 400,000)", async () => {
    const fx = testnet.spends[0]!;
    const result = await checkSpend(parseTransaction(fx.txHex), 0, prevOutput(fx.inputs[0]!), { getHeight: async () => 400_000 });
    expect(result.trace.valid).toBe(false);
    expect(result.trace.badSignatureEncoding).toBe(true);
  });
});
