import { describe, expect, it } from "vitest";
import { bytesToHex, hexToBytes } from "./bytes";
import fixtures from "./fixtures/real-taproot-spends.json";
import { verifySpend } from "./interpreter";
import { feeRate, parseTransaction, transactionFee } from "./transaction";

/** Real mainnet Taproot spends: every input must verify, and must stop verifying when damaged. */
describe("real Taproot spends", () => {
  for (const fx of fixtures) {
    describe(fx.kind, () => {
      const tx = parseTransaction(fx.txHex);
      const prevouts = fx.inputs.map((i) => ({ scriptPubKey: hexToBytes(i.prevScriptPubKey), value: BigInt(i.prevValue) }));

      it("every input verifies", () => {
        tx.inputs.forEach((_, i) => {
          const trace = verifySpend(tx, i, prevouts[i]!, { prevouts });
          expect(trace.error, `input ${i}`).toBeUndefined();
          expect(trace.valid).toBe(true);
        });
      });

      it("reports which path each Taproot input took", () => {
        tx.inputs.forEach((_, i) => {
          if (fx.inputs[i]!.prevType !== "v1_p2tr") return;
          const trace = verifySpend(tx, i, prevouts[i]!, { prevouts, trace: false });
          const witness = tx.inputs[i]!.witness;
          const hasAnnex = witness.length >= 2 && witness[witness.length - 1]![0] === 0x50;
          const items = hasAnnex ? witness.length - 1 : witness.length;
          expect(trace.taproot?.path).toBe(items === 1 ? "key" : "script");
          expect(trace.taproot?.hasAnnex).toBe(hasAnnex);
        });
      });

      it("the fee we compute matches the network's", () => {
        expect(transactionFee(tx, prevouts)).toBe(BigInt(fx.fee));
        expect(feeRate(transactionFee(tx, prevouts), 1)).toBeGreaterThan(0);
      });

      it("fails if the transaction is changed after signing", () => {
        const changed = { ...tx, lockTime: tx.lockTime + 1 };
        const i = fx.inputs.findIndex((x) => x.prevType === "v1_p2tr");
        expect(verifySpend(changed, i, prevouts[i]!, { prevouts, trace: false }).valid).toBe(false);
      });

      it("fails if the amount of ANY input is misreported, because signatures commit to all of them", () => {
        const i = fx.inputs.findIndex((x) => x.prevType === "v1_p2tr");
        const lied = prevouts.map((p, n) => (n === 0 ? { ...p, value: p.value + 1n } : p));
        // For a single-input transaction input 0 is the one being checked; for several, it is another input.
        expect(verifySpend(tx, i, lied[i]!, { prevouts: lied, trace: false }).valid).toBe(false);
      });

      it("fails if a signature byte is flipped", () => {
        const flip = (input: number, item: number) => {
          const witness = tx.inputs[input]!.witness.map((w) => w.slice());
          const target = witness[item]!;
          target[target.length > 8 ? 5 : 0] = target[target.length > 8 ? 5 : 0]! ^ 1;
          return { ...tx, inputs: tx.inputs.map((x, n) => (n === input ? { ...x, witness } : x)) };
        };
        tx.inputs.forEach((input, i) => {
          if (fx.inputs[i]!.prevType !== "v1_p2tr") return;
          // The first witness item is a signature in a key path spend, and the first script input otherwise.
          const damaged = flip(i, 0);
          expect(verifySpend(damaged, i, prevouts[i]!, { prevouts, trace: false }).valid, `input ${i}`).toBe(false);
          void input;
        });
      });

      it("fails if the script or control block is tampered with", () => {
        tx.inputs.forEach((input, i) => {
          if (fx.inputs[i]!.prevType !== "v1_p2tr" || input.witness.length < 2) return;
          const last = input.witness.length - 1;
          const w = input.witness.map((x) => x.slice());
          const target = w[last]![0] === 0x50 ? last - 1 : last; // the control block (skip an annex)
          const block = w[target]!;
          block[block.length - 1] = block[block.length - 1]! ^ 1; // damage the last byte of the control block
          const bad = { ...tx, inputs: tx.inputs.map((x, n) => (n === i ? { ...x, witness: w } : x)) };
          const trace = verifySpend(bad, i, prevouts[i]!, { prevouts, trace: false });
          expect(trace.valid, `input ${i}`).toBe(false);
        });
      });
    });
  }

  it("covers the interesting cases", () => {
    const text = fixtures.map((f) => f.kind).join(" | ");
    expect(text).toMatch(/annex/);
    expect(text).toMatch(/CHECKSIGADD/);
    expect(text).toMatch(/65-byte/);
    expect(text).toMatch(/depth 1/);
  });

  it("shows the script steps for a script path spend", () => {
    const fx = fixtures.find((f) => f.kind.includes("CHECKSIGADD multisig, one"))!;
    const tx = parseTransaction(fx.txHex);
    const prevouts = fx.inputs.map((i) => ({ scriptPubKey: hexToBytes(i.prevScriptPubKey), value: BigInt(i.prevValue) }));
    const i = tx.inputs.findIndex((inp) => inp.witness.length >= 2);
    const trace = verifySpend(tx, i, prevouts[i]!, { prevouts });
    const phase = trace.phases.find((p) => p.name.includes("Taproot script path"))!;
    expect(phase.steps.length).toBeGreaterThan(3);
    expect(phase.steps.some((s) => s.op === "OP_CHECKSIGADD")).toBe(true);
    expect(trace.taproot?.treeDepth).toBe(1);
    expect(bytesToHex(phase.script)).toBe(bytesToHex(tx.inputs[i]!.witness[tx.inputs[i]!.witness.length - 2]!));
  });
});
