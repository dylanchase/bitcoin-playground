import { describe, expect, it } from "vitest";
import { concatBytes, hexToBytes } from "./bytes";
import { verifySpend } from "./interpreter";
import { scriptFromAsm } from "./script";
import { tapBranchHash, tapLeafHash, taprootOutputKey, tapTreeRoot } from "./taproot";
import type { Transaction } from "./transaction";

/** A throwaway internal key (the generator's x coordinate): the script path never uses its private key. */
const INTERNAL = hexToBytes("79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798");
/** A 33-byte "public key" of a type nobody has defined: tapscript treats its signatures as valid without checking. */
const UNKNOWN_KEY = "02" + "11".repeat(32);

/** Spends a one-leaf Taproot output through its script path and reports how the engine judged it. */
function spendScript(
  script: Uint8Array,
  stack: Uint8Array[] = [],
  options: { leafVersion?: number; extraWitness?: Uint8Array[]; siblings?: Uint8Array[] } = {},
) {
  const leafVersion = options.leafVersion ?? 0xc0;
  // Each sibling hash puts the script one level further down the tree.
  const siblings = options.siblings ?? [];
  const root = siblings.reduce(tapBranchHash, tapTreeRoot({ script, leafVersion }));
  const out = taprootOutputKey(INTERNAL, root)!;
  const controlBlock = concatBytes(Uint8Array.of(leafVersion | out.parity), INTERNAL, ...siblings);
  const spk = concatBytes(Uint8Array.of(0x51, 0x20), out.key);
  const tx: Transaction = {
    version: 2,
    inputs: [{ prevTxid: "77".repeat(32), vout: 0, scriptSig: new Uint8Array(), sequence: 0xfffffffe, witness: [...stack, script, controlBlock, ...(options.extraWitness ?? [])] }],
    outputs: [],
    lockTime: 0,
  };
  const prevout = { scriptPubKey: spk, value: 10_000n };
  return verifySpend(tx, 0, prevout, { prevouts: [prevout] });
}

const asm = (text: string) => scriptFromAsm(text);
const bytes = (hex: string) => hexToBytes(hex);

describe("tapscript rules (BIP342)", () => {
  it("runs a simple script and wants exactly one true item left", () => {
    expect(spendScript(asm("OP_1")).valid).toBe(true);
    expect(spendScript(asm("OP_0")).error).toMatch(/false result/);
    expect(spendScript(asm("OP_1 OP_1")).error).toMatch(/exactly one item/);
    expect(spendScript(asm("OP_1 OP_DROP")).error).toMatch(/exactly one item/);
  });

  it("has no 10,000-byte script limit and no 201 operation limit", () => {
    const manyOps = asm("OP_1" + " OP_DUP OP_DROP".repeat(300)); // 600 operations
    expect(spendScript(manyOps).valid).toBe(true);
    const bigScript = asm("OP_1 " + "OP_NOP ".repeat(10_500)); // over 10,000 bytes
    expect(spendScript(bigScript).valid).toBe(true);
  });

  it("still limits the stack to 1,000 items", () => {
    expect(spendScript(asm("OP_1" + " OP_DUP".repeat(1100))).error).toMatch(/stack too large/);
  });

  // Hand-built: a mined transaction cannot break this rule, and the limit needs exactly these sizes.
  it("limits the starting stack to 1,000 items too, unless the script has an OP_SUCCESS", () => {
    /** `size` witness items for a script that drops all but the first of them, which is true. */
    const start = (size: number) => [Uint8Array.of(1), ...Array.from({ length: size - 1 }, () => new Uint8Array())];
    const dropTo1 = (size: number) => asm("OP_DROP ".repeat(size - 1));
    expect(spendScript(dropTo1(1000), start(1000)).error).toBeUndefined();
    expect(spendScript(dropTo1(1001), start(1001)).error).toMatch(/stack too large/);
    expect(spendScript(asm("OP_RESERVED"), start(1001)).valid).toBe(true);
  });

  // Hand-built: Core's published corpus has cases at the limit, but none past it.
  it("allows a script up to 128 levels down the tree, and no deeper", () => {
    const siblings = (depth: number) => Array.from({ length: depth }, (_, i) => new Uint8Array(32).fill(i));
    expect(spendScript(asm("OP_1"), [], { siblings: siblings(128) }).error).toBeUndefined();
    expect(spendScript(asm("OP_1"), [], { siblings: siblings(129) }).error).toMatch(/invalid size/);
  });

  it("requires an OP_IF condition to be exactly empty or 01 (MINIMALIF)", () => {
    expect(spendScript(asm("OP_1 OP_IF OP_1 OP_ENDIF")).valid).toBe(true);
    expect(spendScript(asm("OP_0 OP_IF OP_0 OP_ELSE OP_1 OP_ENDIF")).valid).toBe(true);
    expect(spendScript(asm("OP_2 OP_IF OP_1 OP_ENDIF")).error).toMatch(/must be empty or 01/);
    expect(spendScript(asm("OP_1 OP_NOTIF OP_0 OP_ELSE OP_1 OP_ENDIF")).valid).toBe(true);
  });

  it("forbids OP_CHECKMULTISIG, which OP_CHECKSIGADD replaces", () => {
    expect(spendScript(asm("OP_0 OP_0 OP_0 OP_CHECKMULTISIG")).error).toMatch(/not allowed in a tapscript/);
    expect(spendScript(asm("OP_0 OP_0 OP_0 OP_CHECKMULTISIGVERIFY OP_1")).error).toMatch(/not allowed in a tapscript/);
  });

  it("makes a script valid without running it if it contains an OP_SUCCESS opcode", () => {
    const result = spendScript(asm("OP_RESERVED"));
    expect(result.valid).toBe(true);
    expect(result.notes.join(" ")).toMatch(/OP_SUCCESS/);
    expect(spendScript(asm("OP_0 OP_CAT")).valid).toBe(true); // OP_CAT is reserved this way: it is not enabled
  });

  it("lets an OP_SUCCESS skip even a script that would otherwise fail, but not a truncated push before it", () => {
    expect(spendScript(concatBytes(asm("OP_0"), Uint8Array.of(0x50))).valid).toBe(true);
    expect(spendScript(concatBytes(Uint8Array.of(0x05, 0x01), Uint8Array.of(0x50))).error).toMatch(/middle of a push/);
  });

  it("treats an unknown leaf version as spendable by anyone", () => {
    const result = spendScript(asm("OP_0"), [], { leafVersion: 0xc2 });
    expect(result.valid).toBe(true);
    expect(result.notes.join(" ")).toMatch(/not defined yet/);
  });

  it("rejects a control block that does not commit to the script", () => {
    // Tamper with the script after building the output: the leaf hash no longer matches.
    const good = asm("OP_1");
    const root = tapTreeRoot({ script: good });
    const out = taprootOutputKey(INTERNAL, root)!;
    const controlBlock = concatBytes(Uint8Array.of(0xc0 | out.parity), INTERNAL);
    const tx: Transaction = {
      version: 2,
      inputs: [{ prevTxid: "77".repeat(32), vout: 0, scriptSig: new Uint8Array(), sequence: 0, witness: [asm("OP_2"), controlBlock] }],
      outputs: [],
      lockTime: 0,
    };
    const prevout = { scriptPubKey: concatBytes(Uint8Array.of(0x51, 0x20), out.key), value: 0n };
    expect(verifySpend(tx, 0, prevout, { prevouts: [prevout] }).error).toMatch(/do not commit/);
    // A control block whose size is not 33 + 32k is rejected before anything else.
    tx.inputs[0]!.witness = [good, concatBytes(controlBlock, new Uint8Array(7))]; // 40 bytes: not 33 + 32k
    expect(verifySpend(tx, 0, prevout, { prevouts: [prevout] }).error).toMatch(/invalid size/);
  });

  it("rejects witness items over 520 bytes before running the script", () => {
    expect(spendScript(asm("OP_1"), [new Uint8Array(521)]).error).toMatch(/520/);
  });

  describe("signatures", () => {
    it("an empty signature is a quiet failure: CHECKSIG pushes false", () => {
      const r = spendScript(asm(`OP_0 ${UNKNOWN_KEY} OP_CHECKSIG OP_NOT`));
      expect(r.valid).toBe(true);
    });

    it("an empty public key always fails", () => {
      expect(spendScript(asm("OP_1 OP_0 OP_CHECKSIG")).error).toMatch(/public key is empty/);
    });

    it("an unknown public key type accepts any non-empty signature (reserved for upgrades)", () => {
      expect(spendScript(asm(`${UNKNOWN_KEY} OP_CHECKSIG`), [Uint8Array.of(1)]).valid).toBe(true);
    });

    it("a non-empty signature that is not valid fails the whole script, rather than pushing false", () => {
      const key = "11".repeat(32); // a 32-byte key: the real kind
      const r = spendScript(asm(`${key} OP_CHECKSIG OP_NOT`), [new Uint8Array(64)]);
      expect(r.valid).toBe(false);
      expect(r.error).toMatch(/Schnorr signature is invalid|public key/);
    });

    it("rejects signatures that are neither 64 nor 65 bytes", () => {
      const key = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
      expect(spendScript(asm(`${key} OP_CHECKSIG`), [new Uint8Array(63)]).error).toMatch(/64 or 65 bytes/);
    });

    it("OP_CHECKSIGADD adds one for a good signature, nothing for an empty one", () => {
      // stack: [sig, count] then pubkey: with an unknown key, any non-empty sig counts as good
      const good = spendScript(asm(`OP_5 ${UNKNOWN_KEY} OP_CHECKSIGADD OP_6 OP_EQUAL`), [Uint8Array.of(1)]);
      expect(good.valid, good.error).toBe(true);
      const empty = spendScript(asm(`OP_5 ${UNKNOWN_KEY} OP_CHECKSIGADD OP_5 OP_EQUAL`), [new Uint8Array()]);
      expect(empty.valid, empty.error).toBe(true);
    });

    it("limits signature checks with a budget based on the witness size", () => {
      // Each check costs 50 and the witness pays for itself by its size, so a script made of many checks
      // eventually runs out: every check adds only about 37 bytes (a 34-byte key push, CHECKSIGVERIFY and a signature).
      const check = `${UNKNOWN_KEY} OP_CHECKSIGVERIFY `;
      const sigs = (n: number) => Array.from({ length: n }, () => Uint8Array.of(1));
      expect(spendScript(asm(check.repeat(3) + "OP_1"), sigs(3)).valid).toBe(true);
      const tooMany = spendScript(asm(check.repeat(14) + "OP_1"), sigs(14));
      expect(tooMany.valid).toBe(false);
      expect(tooMany.error).toMatch(/too many signature checks/);
      // The same 14 checks pass once the witness carries enough extra bytes to pay for them.
      // (The padding is the deepest stack item; the script swaps it above the result and drops it.)
      const padding = new Uint8Array(400);
      const padded = spendScript(asm(check.repeat(14) + "OP_1 OP_SWAP OP_DROP"), [padding, ...sigs(14)]);
      expect(padded.valid, padded.error).toBe(true);
    });
  });

  describe("timelocks work in tapscript", () => {
    it("OP_CHECKSEQUENCEVERIFY reads the input's sequence", () => {
      // spendScript uses sequence 0xfffffffe: bit 31 is set, so relative timelocks are off and CSV with a
      // non-disabled argument fails.
      expect(spendScript(asm("OP_5 OP_CHECKSEQUENCEVERIFY OP_DROP OP_1")).error).toMatch(/sequence requirement/);
    });
  });
});
