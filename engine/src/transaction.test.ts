import { describe, expect, it } from "vitest";
import fixtures from "./fixtures/real-transactions.json";
import {
  bytesToHex,
  hasWitness,
  hexToBytes,
  parseTransaction,
  serializeTransaction,
  transactionSize,
  txid,
  wtxid,
} from "./index";

// Real mainnet transactions saved from a public API, one per script type.
// The expected txid, size and weight come from the API, not from our code.
describe("real mainnet transactions", () => {
  for (const fx of fixtures) {
    describe(fx.kind, () => {
      const tx = parseTransaction(fx.hex);

      it("re-serializes to the identical bytes", () => {
        expect(bytesToHex(serializeTransaction(tx))).toBe(fx.hex);
      });

      it("computes the right txid", () => {
        expect(txid(tx)).toBe(fx.txid);
      });

      it("computes the right size, weight and vsize", () => {
        expect(transactionSize(tx)).toEqual({ size: fx.size, weight: fx.weight, vsize: fx.vsize });
      });

      it("has the right number of inputs and outputs", () => {
        expect(tx.inputs).toHaveLength(fx.inputs);
        expect(tx.outputs).toHaveLength(fx.outputs);
      });

      it("wtxid equals txid only when there is no witness", () => {
        if (hasWitness(tx)) expect(wtxid(tx)).not.toBe(txid(tx));
        else expect(wtxid(tx)).toBe(txid(tx));
      });
    });
  }
});

describe("the first bitcoin payment (Satoshi to Hal Finney, block 170)", () => {
  const fx = fixtures.find((f) => f.kind.startsWith("first-ever"))!;
  const tx = parseTransaction(fx.hex);

  it("sends 10 BTC and returns 40 BTC as change", () => {
    expect(tx.outputs.map((o) => o.value)).toEqual([1_000_000_000n, 4_000_000_000n]);
  });

  it("spends output 0 of the coinbase from block 9", () => {
    expect(tx.inputs[0]!.prevTxid).toBe(
      "0437cd7f8525ceed2324359c2d0ba26006d92d856a9c20fa0241106ee5a597c9",
    );
    expect(tx.inputs[0]!.vout).toBe(0);
  });
});

describe("parser strictness", () => {
  const legacy = fixtures.find((f) => f.kind === "p2pkh")!.hex;
  const segwit = fixtures.find((f) => f.kind === "v0_p2wpkh")!.hex;

  it("rejects trailing bytes", () => {
    expect(() => parseTransaction(legacy + "00")).toThrow(/unexpected bytes/);
  });

  it("rejects truncated data", () => {
    expect(() => parseTransaction(legacy.slice(0, -2))).toThrow(/unexpected end/);
  });

  it("rejects an unknown segwit flag", () => {
    // version (4 bytes), marker 00, flag 01 -> change the flag to 02
    const bad = segwit.slice(0, 10) + "02" + segwit.slice(12);
    expect(() => parseTransaction(bad)).toThrow(/flag/);
  });

  it("rejects a segwit marker with only empty witnesses", () => {
    const tx = parseTransaction(segwit);
    // Build the segwit-format bytes by hand, but with the witness stripped.
    const base = bytesToHex(serializeTransaction(tx, { withWitness: false }));
    const version = base.slice(0, 8);
    const lockTime = base.slice(-8);
    const middle = base.slice(8, -8);
    const emptyWitnesses = "00".repeat(tx.inputs.length);
    const bad = version + "0001" + middle + emptyWitnesses + lockTime;
    expect(() => parseTransaction(bad)).toThrow(/all witnesses are empty/);
  });

  it("accepts hex given as bytes too", () => {
    expect(txid(parseTransaction(hexToBytes(legacy)))).toBe(txid(parseTransaction(legacy)));
  });
});
