import { describe, expect, it } from "vitest";
import spends from "./fixtures/real-spends.json";
import {
  hexToBytes,
  parseTransaction,
  scriptToAsm,
  verifyLegacySpend,
  type Transaction,
} from "./index";

// Real mainnet spends. If our sighash or ECDSA code were wrong in any way,
// these signatures would not verify.
describe("real mainnet spends", () => {
  for (const fx of spends) {
    describe(`${fx.kind} (input ${fx.inputIndex}, ${fx.prevType})`, () => {
      const tx = parseTransaction(fx.txHex);
      const prevScript = hexToBytes(fx.prevScriptPubKey);

      it("verifies", () => {
        const result = verifyLegacySpend(tx, fx.inputIndex, prevScript);
        expect(result.error).toBeUndefined();
        expect(result.valid).toBe(true);
      });

      it("records a step trace", () => {
        const result = verifyLegacySpend(tx, fx.inputIndex, prevScript);
        expect(result.scriptSigSteps.length).toBeGreaterThan(0);
        expect(result.scriptPubKeySteps.length).toBeGreaterThan(0);
        expect(result.finalStack.at(-1)).toBe("01");
      });

      it("fails if an output amount is changed (the signature no longer matches)", () => {
        const tampered: Transaction = structuredClone(tx);
        tampered.outputs[0]!.value += 1n;
        expect(verifyLegacySpend(tampered, fx.inputIndex, prevScript).valid).toBe(false);
      });

      it("fails if the locktime is changed", () => {
        const tampered: Transaction = { ...tx, lockTime: tx.lockTime + 1 };
        expect(verifyLegacySpend(tampered, fx.inputIndex, prevScript).valid).toBe(false);
      });

      it("fails against a different output script", () => {
        const wrong = hexToBytes(fx.prevScriptPubKey.replace(/.$/, (c) => (c === "0" ? "1" : "0")));
        expect(verifyLegacySpend(tx, fx.inputIndex, wrong).valid).toBe(false);
      });
    });
  }

  it("shows the P2PKH script in readable form", () => {
    const p2pkh = spends.find((s) => s.prevType === "p2pkh")!;
    expect(scriptToAsm(hexToBytes(p2pkh.prevScriptPubKey))).toMatch(
      /^OP_DUP OP_HASH160 [0-9a-f]{40} OP_EQUALVERIFY OP_CHECKSIG$/,
    );
  });

  it("refuses SegWit and P2SH spends instead of guessing", () => {
    const tx = parseTransaction(spends[0]!.txHex);
    const p2wpkh = hexToBytes("0014" + "00".repeat(20));
    const p2sh = hexToBytes("a914" + "00".repeat(20) + "87");
    expect(verifyLegacySpend(tx, 0, p2wpkh).error).toMatch(/SegWit.*not supported/);
    expect(verifyLegacySpend(tx, 0, p2sh).error).toMatch(/P2SH.*not supported/);
  });
});
