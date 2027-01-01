import { hexToBytes, parseTransaction } from "@playground/engine";
import { describe, expect, it } from "vitest";
import lax from "../../engine/src/fixtures/real-lax-spends.json";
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
      expect(result.ruling).toEqual({ kind: "old-block", height: fx.height });
      expect(calls.count).toBe(1);
    }
  });

  // The heights and failures below are made up: no real spend with such a signature is in a later block or none.
  it("turns at height 363,725", async () => {
    const at = async (height: number) => checkSpend(oldTx, 0, oldPrev, { getHeight: async () => height });
    expect((await at(363_724)).trace.valid).toBe(true);
    const after = await at(363_725);
    expect(after.trace.valid).toBe(false);
    expect(after.ruling).toEqual({ kind: "new-block", height: 363_725 });
  });

  it("keeps the strict answer for a transaction in no block", async () => {
    const result = await checkSpend(oldTx, 0, oldPrev, { getHeight: async () => null });
    expect(result.trace.valid).toBe(false);
    expect(result.ruling).toEqual({ kind: "unconfirmed" });
  });

  it("says why when the height cannot be looked up", async () => {
    const result = await checkSpend(oldTx, 0, oldPrev, { getHeight: () => Promise.reject(new Error("offline")) });
    expect(result.trace.valid).toBe(false);
    expect(result.ruling).toEqual({ kind: "unknown", reason: "offline" });
  });
});
