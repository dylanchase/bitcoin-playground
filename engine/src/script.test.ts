import { secp256k1 } from "@noble/curves/secp256k1.js";
import { describe, expect, it } from "vitest";
import {
  bytesToHex,
  castToBool,
  concatBytes,
  decodeScriptNum,
  encodeScriptNum,
  executeScript,
  hexToBytes,
  legacySignatureHash,
  legacySignatureChecker,
  parseScript,
  pushData,
  rawPush,
  SIGHASH_ALL,
  ScriptError,
  scriptFromAsm,
  scriptToAsm,
  segwitV0SignatureChecker,
  verifySpend,
  type SignatureChecker,
  type Transaction,
} from "./index";

const neverChecker: SignatureChecker = {
  sigVersion: "base",
  check: () => false,
  checkLockTime: () => false,
  checkSequence: () => false,
};
const alwaysChecker: SignatureChecker = {
  sigVersion: "base",
  // It accepts any bytes as a signature, so the rule about how one is encoded has to be the lax one.
  signatureEncoding: "lax",
  check: () => true,
  checkLockTime: () => true,
  checkSequence: () => true,
};

const verifyLegacySpend = (tx: Transaction, inputIndex: number, scriptPubKey: Uint8Array) =>
  verifySpend(tx, inputIndex, { scriptPubKey, value: 0n });

/** Runs a script from asm and returns the final stack as hex. */
function run(asm: string, checker = neverChecker): string[] {
  const stack: Uint8Array[] = [];
  executeScript(scriptFromAsm(asm), stack, checker);
  return stack.map(bytesToHex);
}

describe("script numbers", () => {
  const vectors: [number, string][] = [
    [0, ""],
    [1, "01"],
    [-1, "81"],
    [127, "7f"],
    [128, "8000"],
    [-128, "8080"],
    [255, "ff00"],
    [256, "0001"],
    [-256, "0081"],
    [32768, "008000"],
  ];
  for (const [n, hex] of vectors) {
    it(`encodes ${n} as ${hex || "(empty)"}`, () => {
      expect(bytesToHex(encodeScriptNum(n))).toBe(hex);
      expect(decodeScriptNum(hexToBytes(hex))).toBe(n);
    });
  }

  it("rejects numbers longer than 4 bytes", () => {
    expect(() => decodeScriptNum(hexToBytes("0000000001"))).toThrow(/overflow/);
  });

  it("treats zero, negative zero and empty as false", () => {
    expect(castToBool(hexToBytes(""))).toBe(false);
    expect(castToBool(hexToBytes("00"))).toBe(false);
    expect(castToBool(hexToBytes("0000"))).toBe(false);
    expect(castToBool(hexToBytes("80"))).toBe(false);
    expect(castToBool(hexToBytes("0080"))).toBe(false);
    expect(castToBool(hexToBytes("01"))).toBe(true);
    expect(castToBool(hexToBytes("8000"))).toBe(true);
  });
});

describe("parsing and assembling", () => {
  it("round-trips asm", () => {
    const asm = "OP_DUP OP_HASH160 " + "ab".repeat(20) + " OP_EQUALVERIFY OP_CHECKSIG";
    expect(scriptToAsm(scriptFromAsm(asm))).toBe(asm);
  });

  it("uses the right push opcode for each length", () => {
    expect(rawPush(new Uint8Array(75))[0]).toBe(75);
    expect(rawPush(new Uint8Array(76)).slice(0, 2)).toEqual(Uint8Array.of(0x4c, 76));
    expect(rawPush(new Uint8Array(256)).slice(0, 3)).toEqual(Uint8Array.of(0x4d, 0x00, 0x01));
  });

  it("pushData uses OP_N for small numbers, rawPush does not", () => {
    expect(bytesToHex(pushData(Uint8Array.of(5)))).toBe("55");
    expect(bytesToHex(rawPush(Uint8Array.of(5)))).toBe("0105");
  });

  it("reports a push that runs past the end", () => {
    expect(() => parseScript(hexToBytes("05aabb"))).toThrow(/past end/);
    expect(scriptToAsm(hexToBytes("05aabb"))).toContain("error");
  });

  it("rejects unknown tokens", () => {
    expect(() => scriptFromAsm("OP_NOTREAL")).toThrow(ScriptError);
  });
});

describe("interpreter", () => {
  it("does arithmetic", () => {
    expect(run("OP_2 OP_3 OP_ADD")).toEqual(["05"]);
    expect(run("OP_5 OP_3 OP_SUB")).toEqual(["02"]);
    expect(run("OP_2 OP_3 OP_ADD OP_5 OP_EQUAL")).toEqual(["01"]);
    expect(run("OP_3 OP_2 OP_LESSTHAN")).toEqual([""]);
    expect(run("OP_1NEGATE OP_ABS")).toEqual(["01"]);
  });

  it("OP_0 pushes an empty item", () => {
    expect(run("OP_0")).toEqual([""]);
    expect(run("OP_0 OP_NOT")).toEqual(["01"]);
  });

  it("manipulates the stack", () => {
    expect(run("OP_1 OP_2 OP_3 OP_ROT")).toEqual(["02", "03", "01"]);
    expect(run("OP_1 OP_2 OP_SWAP")).toEqual(["02", "01"]);
    expect(run("OP_1 OP_2 OP_OVER")).toEqual(["01", "02", "01"]);
    expect(run("OP_1 OP_2 OP_3 OP_2 OP_PICK")).toEqual(["01", "02", "03", "01"]);
    expect(run("OP_1 OP_2 OP_3 OP_2 OP_ROLL")).toEqual(["02", "03", "01"]);
    expect(run("OP_1 OP_2 OP_TUCK")).toEqual(["02", "01", "02"]);
    expect(run("OP_1 OP_2 OP_DEPTH")).toEqual(["01", "02", "02"]);
  });

  it("hashes", () => {
    // HASH160 of the empty string is a well-known constant.
    expect(run("OP_0 OP_HASH160")).toEqual(["b472a266d0bd89c13706a4132ccfb16f7c3b9fcb"]);
    expect(run("OP_0 OP_SHA256")).toEqual([
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    ]);
    expect(run("OP_0 OP_RIPEMD160")).toEqual(["9c1185a5c5e9fc54612808977ee8f548b2258d31"]);
  });

  it("takes the right IF branch", () => {
    expect(run("OP_1 OP_IF OP_2 OP_ELSE OP_3 OP_ENDIF")).toEqual(["02"]);
    expect(run("OP_0 OP_IF OP_2 OP_ELSE OP_3 OP_ENDIF")).toEqual(["03"]);
    expect(run("OP_1 OP_NOTIF OP_2 OP_ELSE OP_3 OP_ENDIF")).toEqual(["03"]);
    expect(run("OP_1 OP_IF OP_0 OP_IF OP_5 OP_ELSE OP_6 OP_ENDIF OP_ENDIF")).toEqual(["06"]);
  });

  it("fails on unbalanced IF", () => {
    expect(() => run("OP_1 OP_IF OP_2")).toThrow(/unbalanced/);
    expect(() => run("OP_ENDIF")).toThrow(/without OP_IF/);
  });

  it("fails on underflow, VERIFY and RETURN", () => {
    expect(() => run("OP_DUP")).toThrow(/underflow/);
    expect(() => run("OP_0 OP_VERIFY")).toThrow(/VERIFY failed/);
    expect(() => run("OP_1 OP_2 OP_EQUALVERIFY")).toThrow(/EQUALVERIFY failed/);
    expect(() => run("OP_RETURN")).toThrow(/unspendable/);
  });

  it("rejects disabled opcodes even in a branch that is not taken", () => {
    expect(() => run("OP_0 OP_IF OP_CAT OP_ENDIF")).toThrow(/disabled/);
  });

  it("fails on opcodes that are not valid to execute", () => {
    expect(() => run("OP_RESERVED")).toThrow(/not a valid instruction/);
    expect(() => run("OP_VER")).toThrow(/not a valid instruction/);
    expect(() => run("OP_CHECKSIGADD")).toThrow(/not a valid instruction/); // tapscript only
  });

  it("records a trace, including skipped branches", () => {
    const steps: import("./index").ScriptStep[] = [];
    executeScript(scriptFromAsm("OP_0 OP_IF OP_2 OP_ENDIF OP_1"), [], neverChecker, steps);
    expect(steps.map((s) => [s.op, s.executed])).toEqual([
      ["OP_0", true],
      ["OP_IF", true],
      ["OP_2", false],
      ["OP_ENDIF", true],
      ["OP_1", true],
    ]);
    expect(steps.at(-1)!.stackAfter).toEqual(["01"]);
  });
});

describe("multisig with throwaway test keys", () => {
  // Deterministic keys for tests only. Never use predictable keys for real funds.
  const secrets = [1, 2, 3].map((n) => Uint8Array.from({ length: 32 }, (_, i) => (i === 31 ? n : 0)));
  const publicKeys = secrets.map((s) => secp256k1.getPublicKey(s, true));

  const lockingScript = scriptFromAsm(
    ["OP_2", ...publicKeys.map(bytesToHex), "OP_3", "OP_CHECKMULTISIG"].join(" "),
  );

  const unsigned: Transaction = {
    version: 1,
    inputs: [{ prevTxid: "11".repeat(32), vout: 0, scriptSig: new Uint8Array(), sequence: 0xffffffff, witness: [] }],
    outputs: [{ value: 50_000n, scriptPubKey: scriptFromAsm("OP_RETURN") }],
    lockTime: 0,
  };

  function sign(keyIndex: number, tx = unsigned, hashType = SIGHASH_ALL): Uint8Array {
    const hash = legacySignatureHash(tx, 0, lockingScript, hashType);
    const der = secp256k1.sign(hash, secrets[keyIndex]!, { prehash: false, lowS: true, format: "der" });
    return concatBytes(der, Uint8Array.of(hashType));
  }

  function spendWith(sigs: Uint8Array[], tx = unsigned): Transaction {
    // Bare multisig needs a dummy first item because of a historical off-by-one bug.
    const scriptSig = concatBytes(Uint8Array.of(0), ...sigs.map((s) => pushData(s)));
    return { ...tx, inputs: [{ ...tx.inputs[0]!, scriptSig }] };
  }

  it("accepts 2 of 3 signatures in key order", () => {
    const tx = spendWith([sign(0), sign(2)]);
    expect(verifyLegacySpend(tx, 0, lockingScript)).toMatchObject({ valid: true });
  });

  it("accepts a different valid pair", () => {
    expect(verifyLegacySpend(spendWith([sign(1), sign(2)]), 0, lockingScript).valid).toBe(true);
  });

  it("rejects signatures in the wrong order", () => {
    expect(verifyLegacySpend(spendWith([sign(2), sign(0)]), 0, lockingScript).valid).toBe(false);
  });

  it("rejects only one signature", () => {
    expect(verifyLegacySpend(spendWith([sign(0)]), 0, lockingScript).valid).toBe(false);
  });

  it("rejects the same key signing twice", () => {
    expect(verifyLegacySpend(spendWith([sign(0), sign(0)]), 0, lockingScript).valid).toBe(false);
  });

  it("rejects a missing dummy element", () => {
    const sigs = [sign(0), sign(1)];
    const scriptSig = concatBytes(...sigs.map((s) => pushData(s)));
    const tx = { ...unsigned, inputs: [{ ...unsigned.inputs[0]!, scriptSig }] };
    expect(verifyLegacySpend(tx, 0, lockingScript).valid).toBe(false);
  });

  it("is invalidated by changing the outputs after signing (SIGHASH_ALL)", () => {
    const signed = spendWith([sign(0), sign(1)]);
    const changed: Transaction = { ...signed, outputs: [{ ...signed.outputs[0]!, value: 49_999n }] };
    expect(verifyLegacySpend(changed, 0, lockingScript).valid).toBe(false);
  });

  it("SIGHASH_NONE lets anyone change the outputs", () => {
    const sigs = [sign(0, unsigned, 0x02), sign(1, unsigned, 0x02)];
    const signed = spendWith(sigs);
    const changed: Transaction = { ...signed, outputs: [{ ...signed.outputs[0]!, value: 1n }] };
    expect(verifyLegacySpend(changed, 0, lockingScript).valid).toBe(true);
  });

  it("the signature checker rejects garbage without throwing", () => {
    const checker = legacySignatureChecker(unsigned, 0);
    expect(checker.check(new Uint8Array(), publicKeys[0]!, lockingScript)).toBe(false);
    expect(checker.check(Uint8Array.of(1, 2, 3), publicKeys[0]!, lockingScript)).toBe(false);
    expect(checker.check(sign(0), Uint8Array.of(4, 5, 6), lockingScript)).toBe(false);
  });
});

describe("signature hash quirks", () => {
  const tx: Transaction = {
    version: 1,
    inputs: [{ prevTxid: "22".repeat(32), vout: 1, scriptSig: new Uint8Array(), sequence: 1, witness: [] }],
    outputs: [],
    lockTime: 0,
  };

  it("SIGHASH_SINGLE with no matching output signs the number 1", () => {
    const hash = legacySignatureHash(tx, 0, new Uint8Array(), 0x03);
    expect(bytesToHex(hash)).toBe("01" + "00".repeat(31));
  });

  it("an input index out of range signs the number 1", () => {
    expect(bytesToHex(legacySignatureHash(tx, 5, new Uint8Array(), 0x01))).toBe("01" + "00".repeat(31));
  });

  it("always-true checker passes a plain CHECKSIG", () => {
    expect(run("OP_1 OP_1 OP_CHECKSIG", alwaysChecker)).toEqual(["01"]);
  });
});

describe("trace of a failing script", () => {
  it("records the failing instruction last, with its error", () => {
    const steps: import("./index").ScriptStep[] = [];
    expect(() => executeScript(scriptFromAsm("OP_1 OP_2 OP_EQUALVERIFY OP_1"), [], neverChecker, steps)).toThrow();
    expect(steps.map((s) => s.op)).toEqual(["OP_1", "OP_2", "OP_EQUALVERIFY"]);
    const last = steps.at(-1)!;
    expect(last.error).toMatch(/EQUALVERIFY failed/);
    expect(last.stackAfter).toEqual(["01", "02"]);
  });

  it("spend phases carry their script", () => {
    const script = scriptFromAsm("OP_1");
    const tx: Transaction = {
      version: 1,
      inputs: [{ prevTxid: "44".repeat(32), vout: 0, scriptSig: new Uint8Array(), sequence: 0, witness: [] }],
      outputs: [],
      lockTime: 0,
    };
    const trace = verifySpend(tx, 0, { scriptPubKey: script, value: 0n });
    expect(trace.valid).toBe(true);
    expect(trace.phases[1]!.script).toEqual(script);
  });
});

describe("timelocks (BIP65 and BIP112)", () => {
  /** Runs a locking script, unlocked with nothing, inside a transaction with the given fields. */
  function lock(asm: string, tx: { version?: number; lockTime?: number; sequence?: number }) {
    const spend: Transaction = {
      version: tx.version ?? 2,
      inputs: [
        { prevTxid: "55".repeat(32), vout: 0, scriptSig: new Uint8Array(), sequence: tx.sequence ?? 0, witness: [] },
      ],
      outputs: [],
      lockTime: tx.lockTime ?? 0,
    };
    return verifySpend(spend, 0, { scriptPubKey: scriptFromAsm(asm), value: 0n });
  }
  const CLTV = "OP_CHECKLOCKTIMEVERIFY OP_DROP OP_1";
  const CSV = "OP_CHECKSEQUENCEVERIFY OP_DROP OP_1";

  describe("OP_CHECKLOCKTIMEVERIFY", () => {
    it("passes once the transaction's locktime reaches the script's", () => {
      expect(lock(`OP_5 ${CLTV}`, { lockTime: 5 }).valid).toBe(true);
      expect(lock(`OP_5 ${CLTV}`, { lockTime: 100 }).valid).toBe(true);
    });

    it("fails before that", () => {
      const result = lock(`OP_5 ${CLTV}`, { lockTime: 4 });
      expect(result.valid).toBe(false);
      expect(result.error).toMatch(/locktime requirement/);
    });

    it("fails if the input is final, because then locktime is ignored altogether", () => {
      expect(lock(`OP_5 ${CLTV}`, { lockTime: 100, sequence: 0xffffffff }).valid).toBe(false);
      expect(lock(`OP_5 ${CLTV}`, { lockTime: 100, sequence: 0xfffffffe }).valid).toBe(true);
    });

    it("will not compare a block height with a timestamp", () => {
      // 500000100 is a timestamp (at or above 500,000,000); the transaction locktime 100 is a height.
      const asTime = bytesToHex(encodeScriptNum(500_000_100));
      expect(lock(`${asTime} ${CLTV}`, { lockTime: 100 }).valid).toBe(false);
      expect(lock(`OP_5 ${CLTV}`, { lockTime: 500_000_200 }).valid).toBe(false);
    });

    it("accepts a timestamp locktime against a timestamp script", () => {
      const asTime = bytesToHex(encodeScriptNum(500_000_100));
      expect(lock(`${asTime} ${CLTV}`, { lockTime: 500_000_200 }).valid).toBe(true);
      expect(lock(`${asTime} ${CLTV}`, { lockTime: 500_000_099 }).valid).toBe(false);
    });

    it("fails on a negative number or an empty stack", () => {
      expect(lock(`OP_1NEGATE ${CLTV}`, { lockTime: 100 }).error).toMatch(/negative/);
      expect(lock("OP_CHECKLOCKTIMEVERIFY", { lockTime: 100 }).error).toMatch(/underflow/);
    });

    it("leaves the number on the stack", () => {
      const result = lock("OP_5 OP_CHECKLOCKTIMEVERIFY", { lockTime: 5 });
      expect(result.valid).toBe(true);
      expect(result.finalStack).toEqual(["05"]);
    });

    it("can never be satisfied by a number above the largest possible locktime", () => {
      const huge = bytesToHex(encodeScriptNum(2 ** 32)); // five bytes
      expect(lock(`${huge} ${CLTV}`, { lockTime: 0xffffffff }).valid).toBe(false);
    });
  });

  describe("OP_CHECKSEQUENCEVERIFY", () => {
    it("passes once the input has waited long enough", () => {
      expect(lock(`OP_10 ${CSV}`, { sequence: 10 }).valid).toBe(true);
      expect(lock(`OP_10 ${CSV}`, { sequence: 11 }).valid).toBe(true);
    });

    it("fails if it has not waited long enough", () => {
      const result = lock(`OP_10 ${CSV}`, { sequence: 9 });
      expect(result.valid).toBe(false);
      expect(result.error).toMatch(/sequence requirement/);
    });

    it("needs a version 2 transaction", () => {
      expect(lock(`OP_10 ${CSV}`, { sequence: 10, version: 1 }).valid).toBe(false);
      expect(lock(`OP_10 ${CSV}`, { sequence: 10, version: 2 }).valid).toBe(true);
    });

    it("fails if the input itself turns relative timelocks off", () => {
      expect(lock(`OP_10 ${CSV}`, { sequence: 0x80000000 + 10 }).valid).toBe(false);
    });

    it("is a no-op if the script's own disable bit is set", () => {
      const disabled = bytesToHex(encodeScriptNum(0x80000000)); // 2^31, a five-byte script number
      expect(lock(`${disabled} ${CSV}`, { sequence: 0xffffffff, version: 1 }).valid).toBe(true);
    });

    it("will not compare blocks with time", () => {
      const timeBased = bytesToHex(encodeScriptNum(0x400000 + 10)); // type flag (bit 22) set: ten 512-second units
      expect(lock(`${timeBased} ${CSV}`, { sequence: 20 }).valid).toBe(false);
      expect(lock(`${timeBased} ${CSV}`, { sequence: 0x400000 + 20 }).valid).toBe(true);
      expect(lock(`${timeBased} ${CSV}`, { sequence: 0x400000 + 5 }).valid).toBe(false);
    });

    it("fails on a negative number", () => {
      expect(lock(`OP_1NEGATE ${CSV}`, { sequence: 10 }).error).toMatch(/negative/);
    });

    it("works inside SegWit scripts too", () => {
      const tx: Transaction = {
        version: 2,
        inputs: [{ prevTxid: "55".repeat(32), vout: 0, scriptSig: new Uint8Array(), sequence: 10, witness: [] }],
        outputs: [],
        lockTime: 0,
      };
      const checker = segwitV0SignatureChecker(tx, 0, 1000n);
      const stack: Uint8Array[] = [];
      executeScript(scriptFromAsm(`OP_10 ${CSV}`), stack, checker);
      expect(stack.map(bytesToHex)).toEqual(["01"]);
    });
  });
});
