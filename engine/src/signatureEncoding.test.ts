import { secp256k1 } from "@noble/curves/secp256k1.js";
import { describe, expect, it } from "vitest";
import lax from "./fixtures/real-lax-spends.json";
import spends from "./fixtures/real-spends.json";
import {
  BIP66_HEIGHT,
  bytesToHex,
  concatBytes,
  hexToBytes,
  isStrictSignatureEncoding,
  mainnetSignatureEncoding,
  parseSignatureLax,
  parseTransaction,
  rawPush,
  scriptFromAsm,
  verifySpend,
  type Transaction,
} from "./index";

// Core's own vectors run both rules in coreVectors/core.test.ts. What is here is the real spends, and the edges
// that the vectors do not reach.

const ORDER = "fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141";

/** HAND-BUILT: a signature with these R and S bytes, laid out correctly, and hash type 01. */
const signature = (r: string, s: string) => {
  const int = (hex: string) => "02" + (hex.length / 2).toString(16).padStart(2, "0") + hex;
  const body = int(r) + int(s);
  return hexToBytes("30" + (body.length / 2).toString(16).padStart(2, "0") + body + "01");
};
const strict = (hex: string) => isStrictSignatureEncoding(hexToBytes(hex));
const compact = (r: string, s: string) => r.padStart(64, "0") + s.padStart(64, "0");
const parsed = (hex: string) => {
  const out = parseSignatureLax(hexToBytes(hex));
  return out && bytesToHex(out);
};

describe("the strict rule (BIP66), on hand-built signatures", () => {
  it("accepts 9 to 73 bytes, hash type included", () => {
    expect(isStrictSignatureEncoding(signature("01", "01"))).toBe(true); // 9 bytes
    const longest = signature("00" + "ff".repeat(32), "00" + "ff".repeat(32));
    expect(longest.length).toBe(73);
    expect(isStrictSignatureEncoding(longest)).toBe(true);
    expect(strict("30050201010200" + "01")).toBe(false); // 8 bytes: S is empty
    expect(isStrictSignatureEncoding(signature("00" + "ff".repeat(33), "00" + "ff".repeat(32)))).toBe(false); // 74
  });

  it("does not ask whether R and S are in range", () => {
    expect(isStrictSignatureEncoding(signature("00", "01"))).toBe(true);
    expect(isStrictSignatureEncoding(signature("01", "00"))).toBe(true);
    expect(isStrictSignatureEncoding(signature("00" + ORDER, "01"))).toBe(true);
  });

  it("refuses padded and negative numbers, wrong lengths and extra bytes", () => {
    expect(isStrictSignatureEncoding(signature("0001", "01"))).toBe(false); // padded R
    expect(isStrictSignatureEncoding(signature("01", "0001"))).toBe(false); // padded S
    expect(isStrictSignatureEncoding(signature("81", "01"))).toBe(false); // negative R
    expect(isStrictSignatureEncoding(signature("01", "81"))).toBe(false); // negative S
    expect(strict("308106020101020101" + "01")).toBe(false); // long-form length
    expect(strict("3006020101020101" + "00" + "01")).toBe(false); // a byte after S
  });
});

describe("the loose parser, on hand-built signatures", () => {
  it("reads past a wrong or long-form total length, padding and trailing bytes", () => {
    const one = compact("01", "01");
    expect(parsed("3006020101020101")).toBe(one);
    expect(parsed("3000020101020101")).toBe(one);
    expect(parsed("308106020101020101")).toBe(one);
    expect(parsed("3006020101020101ffff")).toBe(one);
    expect(parsed("300702020001020101")).toBe(one);
    expect(parsed("30070281" + "0101" + "020101")).toBe(one); // long-form length of R
    // A length of five bytes, four of them zero: Core drops those before it refuses lengths of four bytes or more.
    expect(parsed("3000" + "02850000000001" + "01" + "020101")).toBe(one);
  });

  it("never reads a number as negative", () => {
    expect(parsed("3006020181020101")).toBe(compact("81", "01"));
  });

  it("gives up on anything that does not have the two integers", () => {
    for (const hex of ["", "31", "30", "3006030101020101", "3006020101030101", "3006020101020201", "300302010102"]) {
      expect(parsed(hex), hex).toBeNull();
    }
  });

  it("gives up on a number of more than 32 bytes, in either place", () => {
    const long = "022101" + "00".repeat(32);
    expect(parsed("3026" + long + "020101")).toBeNull();
    expect(parsed("3026" + "020101" + long)).toBeNull();
  });
});

describe("when the strict rule starts", () => {
  it("is height 363,725 on mainnet", () => {
    expect(BIP66_HEIGHT).toBe(363_725);
    expect(mainnetSignatureEncoding(363_724)).toBe("lax");
    expect(mainnetSignatureEncoding(363_725)).toBe("strict");
    expect(mainnetSignatureEncoding(0)).toBe("lax");
  });
});

const prevOutput = (input: { prevScriptPubKey: string; prevValue: number }) => ({
  scriptPubKey: hexToBytes(input.prevScriptPubKey),
  value: BigInt(input.prevValue),
});

describe("real spends from before BIP66", () => {
  for (const fx of lax.spends) {
    const tx = parseTransaction(fx.txHex);
    fx.inputs.forEach((input, i) => {
      describe(`${fx.kind}, input ${i}`, () => {
        const verify = (t: Transaction, signatureEncoding?: "strict" | "lax") => verifySpend(t, i, prevOutput(input), { signatureEncoding });

        it("is refused by today's rule, which is the default, for its encoding", () => {
          for (const result of [verify(tx), verify(tx, "strict")]) {
            expect(result.valid).toBe(false);
            expect(result.badSignatureEncoding).toBe(true);
            expect(result.error).toMatch(/strict DER/);
          }
        });

        it("was valid under the rule of its block, and says that it leaned on it", () => {
          const result = verify(tx, mainnetSignatureEncoding(fx.height));
          expect(result.error).toBeUndefined();
          expect(result.valid).toBe(true);
          expect(result.looseSignature).toBe(true);
          expect(result.badSignatureEncoding).toBeUndefined();
        });

        it("still fails loosely if the signature is wrong (HAND-BUILT: an output amount is changed)", () => {
          const changed = { ...tx, outputs: tx.outputs.map((o, n) => (n === 0 ? { ...o, value: o.value - 1n } : o)) };
          const result = verify(changed, "lax");
          expect(result.valid).toBe(false);
          expect(result.badSignatureEncoding).toBeUndefined();
          expect(result.looseSignature).toBeUndefined();
        });
      });
    });
  }
});

describe("ordinary real spends", () => {
  it("get the same answer under both rules, and neither flag", () => {
    for (const fx of spends) {
      const tx = parseTransaction(fx.txHex);
      fx.inputs.forEach((input, i) => {
        for (const signatureEncoding of ["strict", "lax"] as const) {
          const result = verifySpend(tx, i, prevOutput(input), { signatureEncoding });
          expect(result.valid, fx.kind).toBe(true);
          expect(result.looseSignature, fx.kind).toBeUndefined();
          expect(result.badSignatureEncoding, fx.kind).toBeUndefined();
        }
      });
    }
  });
});

describe("a badly encoded signature (HAND-BUILT scripts)", () => {
  const key = rawPush(secp256k1.getPublicKey(Uint8Array.from({ length: 32 }, () => 1)));
  const junk = rawPush(Uint8Array.of(1, 2, 3));
  const run = (scriptSig: Uint8Array, scriptPubKey: Uint8Array, signatureEncoding?: "lax") => {
    const tx: Transaction = {
      version: 1,
      inputs: [{ prevTxid: "ab".repeat(32), vout: 0, scriptSig, sequence: 0xffffffff, witness: [] }],
      outputs: [],
      lockTime: 0,
    };
    return verifySpend(tx, 0, { scriptPubKey, value: 0n }, { signatureEncoding });
  };
  const checksigNot = concatBytes(key, scriptFromAsm("OP_CHECKSIG OP_NOT"));

  it("fails the script, where the loose rule only got a false", () => {
    expect(run(junk, checksigNot).badSignatureEncoding).toBe(true);
    const loose = run(junk, checksigNot, "lax");
    expect(loose.valid).toBe(true);
    expect(loose.looseSignature).toBe(true);
  });

  it("fails even when the public key is nonsense", () => {
    expect(run(junk, concatBytes(junk, scriptFromAsm("OP_CHECKSIG OP_NOT"))).badSignatureEncoding).toBe(true);
  });

  it("allows an empty signature, as a plain no", () => {
    const result = run(scriptFromAsm("OP_0"), checksigNot);
    expect(result.valid).toBe(true);
    expect(result.badSignatureEncoding).toBeUndefined();
  });

  it("marks the instruction that failed", () => {
    const failed = run(junk, checksigNot).phases.flatMap((p) => p.steps).filter((s) => s.error);
    expect(failed.map((s) => s.op)).toEqual(["OP_CHECKSIG"]);
  });
});
