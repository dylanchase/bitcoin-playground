import { describe, expect, it } from "vitest";
import spends from "./fixtures/real-spends.json";
import {
  hash160,
  hexToBytes,
  parseTransaction,
  rawPush,
  scriptToAsm,
  segwitV0SignatureHash,
  verifySpend,
  type Transaction,
} from "./index";

const prevOutput = (fx: (typeof spends)[number], i: number) => ({
  scriptPubKey: hexToBytes(fx.inputs[i]!.prevScriptPubKey),
  value: BigInt(fx.inputs[i]!.prevValue),
});

// Real mainnet spends covering every script type we support. If any sighash,
// script or signature code were wrong, these signatures would not verify.
describe("real mainnet spends", () => {
  for (const fx of spends) {
    describe(fx.kind, () => {
      const tx = parseTransaction(fx.txHex);

      fx.inputs.forEach((inp, i) => {
        describe(`input ${i} (${inp.prevType})`, () => {
          it("verifies", () => {
            const result = verifySpend(tx, i, prevOutput(fx, i));
            expect(result.error).toBeUndefined();
            expect(result.valid).toBe(true);
          });

          it("records a trace with at least scriptSig and scriptPubKey phases", () => {
            const result = verifySpend(tx, i, prevOutput(fx, i));
            expect(result.phases.map((p) => p.name).slice(0, 2)).toEqual(["scriptSig", "scriptPubKey"]);
            expect(result.phases.every((p) => p.steps.length > 0 || p.name === "scriptSig")).toBe(true);
          });

          it("fails if an output amount is changed", () => {
            const tampered: Transaction = structuredClone(tx);
            tampered.outputs[0]!.value += 1n;
            expect(verifySpend(tampered, i, prevOutput(fx, i)).valid).toBe(false);
          });

          it("fails if the locktime is changed", () => {
            expect(verifySpend({ ...tx, lockTime: tx.lockTime + 1 }, i, prevOutput(fx, i)).valid).toBe(false);
          });

          it("fails against a different locking script", () => {
            const prev = prevOutput(fx, i);
            const wrong = prev.scriptPubKey.slice();
            wrong[wrong.length - 2]! ^= 1;
            expect(verifySpend(tx, i, { ...prev, scriptPubKey: wrong }).valid).toBe(false);
          });

          if (tx.inputs[i]!.witness.length > 0) {
            it("fails if the witness is stripped", () => {
              const tampered: Transaction = structuredClone(tx);
              tampered.inputs[i]!.witness = [];
              expect(verifySpend(tampered, i, prevOutput(fx, i)).valid).toBe(false);
            });

            it("fails if the amount is wrong (SegWit signatures commit to the amount)", () => {
              const prev = prevOutput(fx, i);
              expect(verifySpend(tx, i, { ...prev, value: prev.value + 1n }).valid).toBe(false);
            });
          }
        });
      });
    });
  }

  it("shows the P2PKH script in readable form", () => {
    const fx = spends.find((s) => s.kind === "p2pkh")!;
    expect(scriptToAsm(hexToBytes(fx.inputs[0]!.prevScriptPubKey))).toMatch(
      /^OP_DUP OP_HASH160 [0-9a-f]{40} OP_EQUALVERIFY OP_CHECKSIG$/,
    );
  });

  it("runs a witness script phase for nested and native SegWit", () => {
    const nested = spends.find((s) => s.kind === "p2sh-p2wsh")!;
    const result = verifySpend(parseTransaction(nested.txHex), 0, prevOutput(nested, 0));
    expect(result.phases.map((p) => p.name)).toEqual([
      "scriptSig",
      "scriptPubKey",
      "redeem script",
      "witness (P2WSH)",
    ]);
  });
});

describe("script-hash and witness rules", () => {
  const base = parseTransaction(spends.find((s) => s.kind.startsWith("p2wpkh"))!.txHex);
  const withScriptSig = (scriptSig: Uint8Array): Transaction => ({
    version: 1,
    inputs: [{ prevTxid: "33".repeat(32), vout: 0, scriptSig, sequence: 0xffffffff, witness: [] }],
    outputs: [],
    lockTime: 0,
  });
  const p2shOf = (redeem: Uint8Array) => {
    const out = new Uint8Array(23);
    out.set([0xa9, 0x14], 0);
    out.set(hash160(redeem), 2);
    out[22] = 0x87;
    return out;
  };

  it("accepts a P2SH spend whose redeem script succeeds", () => {
    const redeem = Uint8Array.of(0x51); // OP_1
    const result = verifySpend(withScriptSig(rawPush(redeem)), 0, { scriptPubKey: p2shOf(redeem), value: 0n });
    expect(result).toMatchObject({ valid: true });
  });

  it("rejects a P2SH spend whose redeem script fails", () => {
    const redeem = Uint8Array.of(0x00); // OP_0
    const result = verifySpend(withScriptSig(rawPush(redeem)), 0, { scriptPubKey: p2shOf(redeem), value: 0n });
    expect(result.valid).toBe(false);
    expect(result.error).toMatch(/redeem script/);
  });

  it("rejects a P2SH scriptSig that is not push-only", () => {
    const redeem = Uint8Array.of(0x51);
    const scriptSig = Uint8Array.of(0x61, ...rawPush(redeem)); // OP_NOP, then the push
    const result = verifySpend(withScriptSig(scriptSig), 0, { scriptPubKey: p2shOf(redeem), value: 0n });
    expect(result.error).toMatch(/only contain pushes/);
  });

  it("rejects a redeem script that does not match the hash", () => {
    const result = verifySpend(withScriptSig(rawPush(Uint8Array.of(0x51))), 0, {
      scriptPubKey: p2shOf(Uint8Array.of(0x52)),
      value: 0n,
    });
    expect(result.valid).toBe(false);
  });

  it("requires an empty scriptSig for native SegWit", () => {
    const tx = structuredClone(base);
    tx.inputs[0]!.scriptSig = Uint8Array.of(0x51);
    expect(verifySpend(tx, 0, prevOutput(spends.find((s) => s.kind.startsWith("p2wpkh"))!, 0)).error).toMatch(
      /empty scriptSig/,
    );
  });

  it("rejects witness data on a non-SegWit spend", () => {
    const redeem = Uint8Array.of(0x51);
    const tx = withScriptSig(rawPush(redeem));
    tx.inputs[0]!.witness = [Uint8Array.of(1)];
    expect(verifySpend(tx, 0, { scriptPubKey: p2shOf(redeem), value: 0n }).error).toMatch(/witness data/);
  });

  it("says a Taproot spend cannot be checked without every input's previous output", () => {
    const tx = withScriptSig(new Uint8Array());
    tx.inputs[0]!.witness = [new Uint8Array(64)];
    const taproot = hexToBytes("5120" + "ab".repeat(32));
    const result = verifySpend(tx, 0, { scriptPubKey: taproot, value: 0n });
    expect(result.error).toMatch(/needs the previous output of every input/);
    expect(result.unsupported).toBe(true);
  });

  it("does not treat Taproot-looking programs inside P2SH as Taproot (BIP341)", () => {
    const tx = withScriptSig(new Uint8Array());
    const redeem = hexToBytes("5120" + "ab".repeat(32));
    tx.inputs[0]!.scriptSig = rawPush(redeem);
    tx.inputs[0]!.witness = [Uint8Array.of(1)];
    const result = verifySpend(tx, 0, { scriptPubKey: p2shOf(redeem), value: 0n });
    expect(result.valid).toBe(true);
    expect(result.notes[0]).toMatch(/spendable by anyone/);
  });

  it("treats unknown witness versions as spendable by anyone, with a note", () => {
    const tx = withScriptSig(new Uint8Array());
    tx.inputs[0]!.witness = [Uint8Array.of(1)];
    const future = hexToBytes("5202abcd"); // OP_2 <2 bytes>: witness version 2
    const result = verifySpend(tx, 0, { scriptPubKey: future, value: 0n });
    expect(result.valid).toBe(true);
    expect(result.notes[0]).toMatch(/spendable by anyone/);
  });

  it("BIP143 sighash commits to the amount", () => {
    const code = hexToBytes("76a914" + "00".repeat(20) + "88ac");
    const a = segwitV0SignatureHash(base, 0, code, 1000n, 1);
    const b = segwitV0SignatureHash(base, 0, code, 1001n, 1);
    expect(a).not.toEqual(b);
  });
});
