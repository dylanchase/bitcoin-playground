import { describe, expect, it } from "vitest";
import { bytesToHex, scriptToAsm } from "@playground/engine";
import { runLab, type LabInput } from "./lab";
import { PRESETS, type Expectation } from "./labPresets";
import { isTestKeyName, TEST_KEY_NAMES, testKey } from "./testKeys";

function check(input: LabInput, expected: Expectation) {
  const result = runLab(input);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  if (expected.valid) {
    expect(result.trace.error).toBeUndefined();
    expect(result.trace.valid).toBe(true);
  } else {
    expect(result.trace.valid).toBe(false);
    expect(result.trace.error).toMatch(expected.error);
  }
}

describe("every preset does what its description promises", () => {
  for (const preset of PRESETS) {
    describe(preset.id, () => {
      it("runs as expected", () => check(preset.input, preset.expect));
      for (const tweak of preset.tweaks) {
        it(`tweak: ${tweak.id}`, () => check({ ...preset.input, ...tweak.changes }, tweak.expect));
      }
    });
  }
});

describe("bytes typed by hand as a signature", () => {
  const input = { ...PRESETS[0]!.input, scriptPubKey: "<alice.pub> OP_CHECKSIG OP_NOT" };

  it("fail the whole script, not just the check, as on the network since BIP66", () => {
    check({ ...input, scriptSig: "010203" }, { valid: false, error: /strict DER/ });
  });

  it("still get a plain no when there are none", () => {
    check({ ...input, scriptSig: "OP_0" }, { valid: true });
  });
});

describe("test keys", () => {
  it("are deterministic and distinct", () => {
    const keys = TEST_KEY_NAMES.map((n) => bytesToHex(testKey(n).publicKey));
    expect(new Set(keys).size).toBe(TEST_KEY_NAMES.length);
    expect(bytesToHex(testKey("alice").publicKey)).toBe(bytesToHex(testKey("alice").publicKey));
    expect(testKey("alice").publicKey).toHaveLength(33);
    expect(testKey("alice").publicKeyHash).toHaveLength(20);
  });

  it("only knows its own names", () => {
    expect(isTestKeyName("alice")).toBe(true);
    expect(isTestKeyName("mallory")).toBe(false);
  });
});

describe("assembling lab text", () => {
  const run = (scriptSig: string, scriptPubKey: string) =>
    runLab({ scriptSig, scriptPubKey, version: 2, lockTime: 0, sequence: 0xffffffff });

  it("understands numbers, quoted text and the TRUE/FALSE aliases", () => {
    const r = run("#5 'hi' OP_TRUE", "OP_DROP OP_DROP OP_DROP OP_FALSE OP_NOT");
    expect(r.ok && scriptToAsm(r.scriptSig)).toBe("OP_5 6869 OP_1");
    expect(r.ok && r.trace.valid).toBe(true);
  });

  it("accepts opcodes in lower case", () => {
    const r = run("op_2 op_3", "op_add op_5 op_equal");
    expect(r.ok && r.trace.valid).toBe(true);
  });

  it("explains an unknown word, with a hint for bare numbers", () => {
    expect(run("banana", "OP_1")).toMatchObject({ ok: false, where: "scriptSig" });
    const r = run("5", "OP_1");
    expect(!r.ok && r.error).toMatch(/#5 or OP_5/);
  });

  it("refuses unknown key names and signatures in the locking script", () => {
    const unknown = run("<mallory.sig>", "OP_1");
    expect(!unknown.ok && unknown.error).toMatch(/no test key called "mallory"/);
    const sigInLock = run("OP_1", "<alice.sig>");
    expect(sigInLock).toMatchObject({ ok: false, where: "scriptPubKey" });
    expect(!sigInLock.ok && sigInLock.error).toMatch(/unlocking script/);
  });

  it("validates the transaction settings", () => {
    expect(runLab({ scriptSig: "", scriptPubKey: "OP_1", version: 2, lockTime: -1, sequence: 0 })).toMatchObject({ ok: false, where: "settings" });
    expect(runLab({ scriptSig: "", scriptPubKey: "OP_1", version: 2, lockTime: 0, sequence: 2 ** 32 })).toMatchObject({ ok: false, where: "settings" });
    expect(runLab({ scriptSig: "", scriptPubKey: "OP_1", version: 1.5, lockTime: 0, sequence: 0 })).toMatchObject({ ok: false, where: "settings" });
  });

  it("re-signs when the transaction changes, because signatures cover the locktime", () => {
    const sigOf = (lockTime: number) => {
      const r = runLab({ scriptSig: "<alice.sig>", scriptPubKey: "<alice.pub> OP_CHECKSIG", version: 2, lockTime, sequence: 0 });
      return r.ok ? bytesToHex(r.scriptSig) : "";
    };
    expect(sigOf(1)).not.toBe(sigOf(2));
    expect(sigOf(1)).toBe(sigOf(1)); // deterministic (RFC 6979)
  });

  it("an empty locking script and empty unlocking script run and fail cleanly", () => {
    const r = run("", "");
    expect(r.ok && r.trace.valid).toBe(false);
  });
});
