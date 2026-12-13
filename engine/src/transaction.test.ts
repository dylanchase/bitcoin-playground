import { describe, expect, it } from "vitest";
import fixtures from "./fixtures/real-transactions.json";
import spendFixtures from "./fixtures/real-spends.json";
import {
  bytesToHex,
  feeRate,
  hasWitness,
  hexToBytes,
  parseTransaction,
  parseTransactionWithSpans,
  serializeTransaction,
  transactionFee,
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

describe("byte spans", () => {
  const spends = fixtures; // reuse the real transactions
  for (const fx of spends) {
    describe(fx.kind, () => {
      const bytes = hexToBytes(fx.hex);
      const { tx, spans } = parseTransactionWithSpans(bytes);

      it("covers every byte exactly once, in order", () => {
        expect(spans[0]!.start).toBe(0);
        spans.forEach((s, i) => {
          // Empty fields (such as the scriptSig of a SegWit input) have zero length.
          expect(s.end).toBeGreaterThanOrEqual(s.start);
          if (i > 0) expect(s.start).toBe(spans[i - 1]!.end);
        });
        expect(spans.at(-1)!.end).toBe(bytes.length);
      });

      it("points at the right bytes", () => {
        const slice = (name: string, index?: number) => {
          const s = spans.find((x) => x.name === name && x.index === index)!;
          return bytes.slice(s.start, s.end);
        };
        expect(bytesToHex(slice("version").slice().reverse())).toBe(
          (tx.version >>> 0).toString(16).padStart(8, "0"),
        );
        tx.outputs.forEach((o, i) => {
          expect(bytesToHex(slice("scriptpubkey", i))).toBe(bytesToHex(o.scriptPubKey));
        });
        tx.inputs.forEach((input, i) => {
          expect(bytesToHex(slice("scriptsig", i))).toBe(bytesToHex(input.scriptSig));
          expect(bytesToHex(slice("prev_txid", i).slice().reverse())).toBe(input.prevTxid);
        });
      });

      it("labels the segwit marker and flag only when present", () => {
        const names = spans.map((s) => s.name);
        expect(names.includes("marker")).toBe(hasWitness(tx));
        expect(names.includes("flag")).toBe(hasWitness(tx));
      });
    });
  }
});

describe("fees", () => {
  const grouped = spendFixtures;
  for (const g of grouped) {
    it(`${g.kind}: fee equals what the network reports`, () => {
      const tx = parseTransaction(g.txHex);
      const fee = transactionFee(tx, g.inputs.map((i) => ({ value: BigInt(i.prevValue) })));
      expect(fee).toBe(BigInt(g.fee));
      const { vsize } = transactionSize(tx);
      expect(feeRate(fee, vsize)).toBeCloseTo(g.fee / vsize, 6);
    });
  }

  it("needs one previous output per input", () => {
    const tx = parseTransaction(fixtures[0]!.hex);
    expect(() => transactionFee(tx, [])).toThrow(/one previous output/);
  });
});
