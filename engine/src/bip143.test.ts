import { describe, expect, it } from "vitest";
import { bytesToHex, hexToBytes } from "./bytes";
import vectors from "./fixtures/bips/bip143-vectors.json";
import { sha256d } from "./hash";
import { verifySpend } from "./interpreter";
import { ByteReader } from "./reader";
import { segwitV0SignatureHash } from "./sighash";
import { parseTransaction, type Transaction } from "./transaction";

const transactions = vectors.transactions.map((t) => ({
  example: t.example,
  tx: parseTransaction(t.signedTx),
  prevouts: t.prevouts.map((p) => ({ scriptPubKey: hexToBytes(p.scriptPubKey), value: BigInt(p.value) })),
}));

/**
 * The fields of a BIP143 preimage that the caller chooses. The rest (version, outpoint, sequence,
 * locktime and the three hashes) the engine must work out from the transaction itself.
 */
function chosenFields(preimage: Uint8Array) {
  const reader = new ByteReader(preimage);
  reader.readBytes(4 + 32 + 32 + 36); // version, hashPrevouts, hashSequence, outpoint
  const scriptCode = reader.readBytes(reader.readCompactSize());
  const value = reader.readInt64();
  reader.readBytes(4 + 32 + 4); // sequence, hashOutputs, locktime
  return { scriptCode, value, hashType: reader.readUint32() };
}

const verifies = (tx: Transaction, input: number, prevout: { scriptPubKey: Uint8Array; value: bigint }) =>
  verifySpend(tx, input, prevout, { trace: false }).valid;

/** The same transaction with one satoshi added to one output. */
const withOutputChanged = (tx: Transaction, output: number): Transaction => ({
  ...tx,
  outputs: tx.outputs.map((o, i) => (i === output ? { ...o, value: o.value + 1n } : o)),
});

/** For each input, whether it still verifies. */
const stillValid = (tx: Transaction, prevouts: (typeof transactions)[number]["prevouts"]) =>
  prevouts.map((prevout, i) => verifies(tx, i, prevout));

describe("BIP143 worked examples", () => {
  it("has every stated sighash and signed transaction", () => {
    expect(vectors.sighashes).toHaveLength(14);
    expect(transactions).toHaveLength(8);
    for (const { tx, prevouts } of transactions) expect(prevouts).toHaveLength(tx.inputs.length);
  });

  vectors.sighashes.forEach((v, n) => {
    const { example, tx } = transactions[v.tx]!;
    it(`sighash ${n}: ${example}`, () => {
      const preimage = hexToBytes(v.preimage);
      // The BIP's own two statements agree, so neither was copied wrongly.
      expect(bytesToHex(sha256d(preimage))).toBe(v.sigHash);
      const { scriptCode, value, hashType } = chosenFields(preimage);
      expect(bytesToHex(segwitV0SignatureHash(tx, v.input, scriptCode, value, hashType))).toBe(v.sigHash);
    });
  });

  for (const { example, tx, prevouts } of transactions) {
    describe(example, () => {
      it("verifies every input of the signed transaction", () => {
        prevouts.forEach((prevout, i) => {
          const result = verifySpend(tx, i, prevout, { trace: false });
          expect(result.error, `input ${i}`).toBeUndefined();
          expect(result.valid, `input ${i}`).toBe(true);
        });
      });

      it("rejects a SegWit input when the amount is wrong", () => {
        let checked = 0;
        prevouts.forEach((prevout, i) => {
          if (tx.inputs[i]!.witness.length === 0) return; // legacy signatures do not commit to the amount
          expect(verifies(tx, i, { ...prevout, value: prevout.value + 1n }), `input ${i}`).toBe(false);
          checked++;
        });
        expect(checked).toBeGreaterThan(0);
      });
    });
  }

  describe("what the signatures commit to in the outputs", () => {
    const example = (n: number) => transactions[n]!;

    it("SIGHASH_ALL: changing any output breaks the signature", () => {
      for (const [n, input] of [[0, 1], [1, 0], [5, 0], [6, 0], [7, 0]] as const) {
        const { tx, prevouts } = example(n);
        tx.outputs.forEach((_, output) => {
          expect(verifies(withOutputChanged(tx, output), input, prevouts[input]!), `tx ${n}, output ${output}`).toBe(false);
        });
      }
    });

    it("SIGHASH_SINGLE with no matching output: the second input commits to no output", () => {
      const { tx, prevouts } = example(2);
      // Input 0 is a legacy SIGHASH_ALL spend; input 1 is the SINGLE one.
      expect(stillValid(withOutputChanged(tx, 0), prevouts)).toEqual([false, true]);
    });

    it("SINGLE|ANYONECANPAY: each input commits only to the output at its own index", () => {
      for (const n of [3, 4]) {
        const { tx, prevouts } = example(n);
        expect(stillValid(withOutputChanged(tx, 0), prevouts)).toEqual([false, true]);
        expect(stillValid(withOutputChanged(tx, 1), prevouts)).toEqual([true, false]);
      }
    });

    it("SINGLE|ANYONECANPAY: swapping inputs without their outputs breaks both", () => {
      const { tx, prevouts } = example(3);
      const inputsOnly = { ...tx, inputs: [...tx.inputs].reverse() };
      expect(stillValid(inputsOnly, [...prevouts].reverse())).toEqual([false, false]);
    });
  });
});
