import { checkSpend } from "@playground/data";
import { hexToBytes, parseTransaction, scriptFromAsm, type Transaction } from "@playground/engine";
import { describe, expect, it } from "vitest";
import testnet from "../../../engine/src/fixtures/real-nulldummy-spend.json";
import spends from "../../../engine/src/fixtures/real-spends.json";
import { cantTellText, oldRuleNotes } from "./spend";

// The testnet spend needs both old rules. Except for its own, the heights and failures here are pretend.
const check = (getHeight: () => Promise<number | null>) => {
  const fx = testnet.spends[0]!;
  const input = fx.inputs[0]!;
  const prevOut = { scriptPubKey: hexToBytes(input.prevScriptPubKey), value: BigInt(input.prevValue) };
  return checkSpend(parseTransaction(fx.txHex), 0, prevOut, { getHeight });
};

describe("oldRuleNotes", () => {
  it("says nothing about an ordinary spend", async () => {
    const fx = spends[0]!;
    const input = fx.inputs[0]!;
    const prevOut = { scriptPubKey: hexToBytes(input.prevScriptPubKey), value: BigInt(input.prevValue) };
    const result = await checkSpend(parseTransaction(fx.txHex), 0, prevOut, { getHeight: async () => 1 });
    expect(oldRuleNotes(result)).toEqual([]);
    expect(cantTellText(result.ruling)).toBeUndefined();
  });

  it("names both rules a spend relied on", async () => {
    const notes = oldRuleNotes(await check(async () => testnet.spends[0]!.height));
    expect(notes).toHaveLength(2);
    expect(notes[0]).toMatch(/strict DER.*363,725.*180,683/);
    expect(notes[1]).toMatch(/extra item.*481,824.*180,683/);
  });

  it("names only the rule that refuses it at a later height", async () => {
    const notes = oldRuleNotes(await check(async () => 400_000));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/400,000\. From block 363,725 a signature/);
  });

  it("speaks of the rule today's check failed on when there is no height", async () => {
    expect(oldRuleNotes(await check(async () => null))).toEqual([expect.stringMatching(/not in a block yet.*signature/)]);
    const offline = await check(() => Promise.reject(new Error("offline")));
    expect(oldRuleNotes(offline)).toEqual([]);
    expect(cantTellText(offline.ruling)).toMatch(/363,725.*offline/);
    expect(cantTellText({ refused: "dummy", kind: "unknown", reason: "offline" })).toMatch(/extra item.*481,824.*offline/);
  });
});

// HAND-BUILT: a 0-of-0 multisig with 1 as its extra item, so that only that rule is at stake. The heights are pretend.
describe("oldRuleNotes about the extra item alone", () => {
  const tx: Transaction = {
    version: 1,
    inputs: [{ prevTxid: "ab".repeat(32), vout: 0, scriptSig: scriptFromAsm("OP_1"), sequence: 0xffffffff, witness: [] }],
    outputs: [{ value: 1_000n, scriptPubKey: new Uint8Array() }],
    lockTime: 0,
  };
  const prevOut = { scriptPubKey: scriptFromAsm("OP_0 OP_0 OP_CHECKMULTISIG"), value: 2_000n };
  const at = async (height: number | null) => oldRuleNotes(await checkSpend(tx, 0, prevOut, { getHeight: async () => height }));

  it("says it was allowed just before SegWit, and refuses it from block 481,824 on", async () => {
    expect(await at(481_823)).toEqual([expect.stringMatching(/allowed until block 481,824.*481,823.*was ignored/)]);
    expect(await at(481_824)).toEqual([expect.stringMatching(/block 481,824\. From block 481,824.*has to be empty/)]);
  });

  it("speaks of it for a transaction in no block", async () => {
    expect(await at(null)).toEqual([expect.stringMatching(/not in a block yet.*extra item to be empty/)]);
  });
});
