import { describe, expect, it } from "vitest";
import lax from "./fixtures/real-lax-spends.json";
import testnet from "./fixtures/real-nulldummy-spend.json";
import spends from "./fixtures/real-spends.json";
import {
  concatBytes,
  hexToBytes,
  mainnetMultisigDummy,
  parseTransaction,
  scriptFromAsm,
  SEGWIT_HEIGHT,
  sha256,
  txid,
  verifySpend,
  type Transaction,
} from "./index";

// Core's own vectors run both rules in coreVectors/core.test.ts. What is here is the real spends, and the paths that the
// vectors do not reach.

type Fixture = (typeof spends)[number];
const prevOutput = (fx: Fixture, i: number) => ({
  scriptPubKey: hexToBytes(fx.inputs[i]!.prevScriptPubKey),
  value: BigInt(fx.inputs[i]!.prevValue),
});

describe("mainnetMultisigDummy", () => {
  it("requires an empty item from SegWit's height on", () => {
    expect(SEGWIT_HEIGHT).toBe(481_824);
    expect(mainnetMultisigDummy(SEGWIT_HEIGHT - 1)).toBe("any");
    expect(mainnetMultisigDummy(SEGWIT_HEIGHT)).toBe("empty");
  });
});

// This spend is from testnet, where the rules came at other heights. The rules are passed directly, never worked out from
// its height. Its extra item is OP_1 and its one signature is the single byte 01, so it needs both old rules.
describe("a real testnet spend with a non-empty extra item", () => {
  const fx = testnet.spends[0]!;
  const tx = parseTransaction(fx.txHex);
  const check = (rules: Parameters<typeof verifySpend>[3]) => verifySpend(tx, 0, prevOutput(fx, 0), rules);

  it("is the transaction the fixture says it is", () => {
    expect(txid(tx)).toBe(fx.txid);
  });

  it("is refused for its signature first under today's rules", () => {
    const result = check({});
    expect(result.valid).toBe(false);
    expect(result.badSignatureEncoding).toBe(true);
    expect(result.badMultisigDummy).toBeUndefined();
  });

  it("is refused for its extra item when only the signature rule is set back", () => {
    const result = check({ signatureEncoding: "lax" });
    expect(result.valid).toBe(false);
    expect(result.badMultisigDummy).toBe(true);
    expect(result.badSignatureEncoding).toBeUndefined();
    expect(result.error).toMatch(/extra item/);
    const failed = result.phases.flatMap((p) => p.steps).find((s) => s.error);
    expect(failed?.op).toBe("OP_CHECKMULTISIG");
  });

  it("is still refused when only the dummy rule is set back", () => {
    const result = check({ multisigDummy: "any" });
    expect(result.valid).toBe(false);
    expect(result.badSignatureEncoding).toBe(true);
  });

  it("passes with both set back, and says that it relied on them", () => {
    const result = check({ signatureEncoding: "lax", multisigDummy: "any" });
    expect(result.error).toBeUndefined();
    expect(result.valid).toBe(true);
    expect(result.looseSignature).toBe(true);
    expect(result.looseMultisigDummy).toBe(true);
  });
});

describe("real multisig spends with an empty extra item", () => {
  const multisig = spends.filter((s) => s.kind.includes("multisig"));

  it("finds the fixtures", () => {
    expect(multisig.length).toBe(3);
  });

  for (const fx of multisig) {
    it(`is not flagged under either rule: ${fx.kind}`, () => {
      const tx = parseTransaction(fx.txHex);
      for (const multisigDummy of ["empty", "any"] as const) {
        const result = verifySpend(tx, 0, prevOutput(fx, 0), { multisigDummy });
        expect(result.valid).toBe(true);
        expect(result.looseMultisigDummy).toBeUndefined();
        expect(result.badMultisigDummy).toBeUndefined();
      }
    });
  }

  it("is not flagged for an old spend from block 165,084", () => {
    const fx = lax.spends[0]!;
    const result = verifySpend(parseTransaction(fx.txHex), 0, prevOutput(fx, 0), { signatureEncoding: "lax" });
    expect(result.valid).toBe(true);
    expect(result.looseMultisigDummy).toBeUndefined();
  });

  it("is not blamed on the extra item when a signature is wrong", () => {
    const fx = multisig[0]!;
    const tx = parseTransaction(fx.txHex);
    const result = verifySpend({ ...tx, lockTime: tx.lockTime + 1 }, 0, prevOutput(fx, 0));
    expect(result.valid).toBe(false);
    expect(result.badMultisigDummy).toBeUndefined();
  });
});

// Hand-built: a 0-of-0 multisig needs no signatures, so only the extra item is being tested.
describe("the extra item in a witness script, and in CHECKMULTISIGVERIFY", () => {
  const spend = (scriptSig: Uint8Array, witness: Uint8Array[]): Transaction => ({
    version: 2,
    inputs: [{ prevTxid: "ab".repeat(32), vout: 0, scriptSig, sequence: 0xffffffff, witness }],
    outputs: [{ value: 1_000n, scriptPubKey: new Uint8Array() }],
    lockTime: 0,
  });

  it("is checked in a P2WSH witness script too", () => {
    const script = scriptFromAsm("OP_0 OP_0 OP_CHECKMULTISIG");
    const prevOut = { scriptPubKey: concatBytes(Uint8Array.of(0x00, 0x20), sha256(script)), value: 2_000n };
    const nonEmpty = spend(new Uint8Array(), [Uint8Array.of(1), script]);
    expect(verifySpend(nonEmpty, 0, prevOut).badMultisigDummy).toBe(true);
    expect(verifySpend(nonEmpty, 0, prevOut, { multisigDummy: "any" }).looseMultisigDummy).toBe(true);
    expect(verifySpend(spend(new Uint8Array(), [new Uint8Array(), script]), 0, prevOut).valid).toBe(true);
  });

  // As in Core: the item has to be there before any signature is looked at, and is judged only after them.
  it("is reported as missing before a badly encoded signature is", () => {
    const prevOut = { scriptPubKey: scriptFromAsm("OP_1 OP_1 OP_1 OP_CHECKMULTISIG OP_NOT"), value: 2_000n };
    const result = verifySpend(spend(scriptFromAsm("OP_1"), []), 0, prevOut);
    expect(result.error).toMatch(/underflow/);
    expect(result.badSignatureEncoding).toBeUndefined();
  });

  it("is judged before CHECKMULTISIGVERIFY gives its own answer", () => {
    // 1-of-1 with an empty signature, so the multisig itself is false.
    const prevOut = { scriptPubKey: scriptFromAsm("OP_1 OP_1 OP_1 OP_CHECKMULTISIGVERIFY OP_1"), value: 2_000n };
    expect(verifySpend(spend(scriptFromAsm("OP_1 OP_0"), []), 0, prevOut).badMultisigDummy).toBe(true);
    expect(verifySpend(spend(scriptFromAsm("OP_0 OP_0"), []), 0, prevOut).error).toMatch(/CHECKMULTISIGVERIFY failed/);
  });

  it("is checked by CHECKMULTISIGVERIFY", () => {
    const prevOut = { scriptPubKey: scriptFromAsm("OP_0 OP_0 OP_CHECKMULTISIGVERIFY OP_1"), value: 2_000n };
    expect(verifySpend(spend(scriptFromAsm("OP_1"), []), 0, prevOut).badMultisigDummy).toBe(true);
    expect(verifySpend(spend(scriptFromAsm("OP_0"), []), 0, prevOut).valid).toBe(true);
  });
});
