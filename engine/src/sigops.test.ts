import { describe, expect, it } from "vitest";
import { analyzeBlock, parseBlock } from "./block";
import { concatBytes } from "./bytes";
import realBlocks from "./fixtures/real-blocks.json";
import { hash160, sha256 } from "./hash";
import { OP } from "./opcodes";
import { parseScript, parseScriptPrefix, rawPush } from "./script";
import { countSigops, MAX_BLOCK_SIGOPS_COST, minimumSigopCost, transactionSigopCost } from "./sigops";
import type { Transaction } from "./transaction";

// Most cases here are ported from Bitcoin Core's own tests, at its v30.0 tag (read 2027-01-01). Each names its file and case.
// Core makes random keys and leaves the signatures out. Counting never looks inside a push, so a stand-in key is enough.
const KEY = concatBytes(Uint8Array.of(0x02), new Uint8Array(32).fill(0x11));
const ops = (...codes: number[]) => Uint8Array.of(...codes);
const repeat = (code: number, n: number) => new Uint8Array(n).fill(code);
const { OP_0, OP_1, OP_IF, OP_ENDIF, OP_CHECKSIG, OP_CHECKMULTISIG, OP_CHECKMULTISIGVERIFY } = OP;
const small = (n: number) => OP_1 + n - 1;

const p2sh = (script: Uint8Array) => concatBytes(ops(OP.OP_HASH160, 0x14), hash160(script), ops(OP.OP_EQUAL));
const p2wsh = (script: Uint8Array) => concatBytes(ops(0x00, 0x20), sha256(script));
const p2wpkh = concatBytes(ops(0x00, 0x14), hash160(KEY));

const spend = (scriptSig: Uint8Array, witness: Uint8Array[] = [], outputs: Uint8Array[] = [new Uint8Array()]): Transaction => ({
  version: 1,
  inputs: [{ prevTxid: "11".repeat(32), vout: 0, scriptSig, sequence: 0xffffffff, witness }],
  outputs: outputs.map((scriptPubKey) => ({ value: 1n, scriptPubKey })),
  lockTime: 0,
});
const cost = (scriptPubKey: Uint8Array, scriptSig: Uint8Array, witness: Uint8Array[] = []) => transactionSigopCost(spend(scriptSig, witness), [{ scriptPubKey }]);

describe("Bitcoin Core: sigopcount_tests.cpp, GetSigOpCount", () => {
  const dummy = rawPush(new Uint8Array(20));
  const twoKeys = concatBytes(ops(OP_1), dummy, dummy, ops(small(2), OP_CHECKMULTISIG));
  const s1 = concatBytes(twoKeys, ops(OP_IF, OP_CHECKSIG, OP_ENDIF));
  const s2 = concatBytes(ops(OP_1), rawPush(KEY), rawPush(KEY), rawPush(KEY), ops(small(3), OP_CHECKMULTISIG));

  it("counts a script, accurately and not", () => {
    expect(countSigops(new Uint8Array(), false)).toBe(0);
    expect(countSigops(new Uint8Array(), true)).toBe(0);
    expect(countSigops(twoKeys, true)).toBe(2);
    expect(countSigops(s1, true)).toBe(3);
    expect(countSigops(s1, false)).toBe(21);
    expect(countSigops(s2, true)).toBe(3);
    expect(countSigops(s2, false)).toBe(20);
  });

  it("finds the redeem script of a P2SH spend, and nothing in the P2SH output itself", () => {
    expect(cost(p2sh(s1), concatBytes(ops(OP_0), rawPush(s1)))).toBe(3 * 4);
    expect(cost(p2sh(s2), concatBytes(ops(OP_1), dummy, dummy, rawPush(s2)))).toBe(3 * 4);
    expect(countSigops(p2sh(s2), true)).toBe(0);
    expect(countSigops(p2sh(s2), false)).toBe(0);
  });
});

describe("Bitcoin Core: sigopcount_tests.cpp, GetTxSigOpCost", () => {
  const multisig = concatBytes(ops(OP_1), rawPush(KEY), rawPush(KEY), ops(small(2), OP_CHECKMULTISIGVERIFY));
  const empty = new Uint8Array();

  it("multisig: the output that creates it costs 20 x 4, spending it costs nothing", () => {
    expect(cost(multisig, ops(OP_0, OP_0))).toBe(0);
    expect(transactionSigopCost(spend(empty, [], [multisig]), [{ scriptPubKey: empty }])).toBe(20 * 4);
  });

  it("multisig in P2SH", () => {
    expect(cost(p2sh(multisig), concatBytes(ops(OP_0, OP_0), rawPush(multisig)))).toBe(2 * 4);
  });

  it("P2WPKH, a later witness version, and a coinbase with a witness", () => {
    expect(cost(p2wpkh, empty, [empty, empty])).toBe(1);
    const laterVersion = p2wpkh.slice();
    laterVersion[0] = 0x51;
    expect(cost(laterVersion, empty, [empty, empty])).toBe(0);
    const coinbase = spend(empty, [empty, empty]);
    coinbase.inputs[0]!.prevTxid = "00".repeat(32);
    coinbase.inputs[0]!.vout = 0xffffffff;
    expect(transactionSigopCost(coinbase, [{ scriptPubKey: p2wpkh }])).toBe(0);
  });

  it("P2WPKH in P2SH", () => {
    expect(cost(p2sh(p2wpkh), rawPush(p2wpkh), [empty, empty])).toBe(1);
  });

  it("P2WSH, and P2WSH in P2SH", () => {
    expect(cost(p2wsh(multisig), empty, [empty, empty, multisig])).toBe(2);
    expect(cost(p2sh(p2wsh(multisig)), rawPush(p2wsh(multisig)), [empty, empty, multisig])).toBe(2);
  });
});

describe("Bitcoin Core: script_p2sh_tests.cpp, AreInputsStandard", () => {
  // Core's transaction also has a P2PKH output, which costs 4 more in the full count; its test counts only the P2SH part.
  const keys = (n: number) => Array.from({ length: n }, () => rawPush(KEY));
  const pay1 = concatBytes(ops(OP.OP_DUP, OP.OP_HASH160), rawPush(hash160(KEY)), ops(OP.OP_EQUALVERIFY, OP_CHECKSIG));
  const oneAndTwo = concatBytes(ops(OP_1), ...keys(3), ops(small(3), OP_CHECKMULTISIGVERIFY, small(2)), ...keys(3), ops(small(3), OP_CHECKMULTISIG));
  const fifteen = concatBytes(ops(OP_1), ...keys(15), ops(small(15), OP_CHECKMULTISIG));

  it("counts 22 over several inputs: 1, 6 and 15", () => {
    const scripts = [pay1, oneAndTwo, fifteen];
    const tx = spend(new Uint8Array());
    tx.inputs = scripts.map((s, vout) => ({ ...tx.inputs[0]!, vout, scriptSig: concatBytes(ops(small(11), small(11)), rawPush(s)) }));
    expect(transactionSigopCost(tx, scripts.map((s) => ({ scriptPubKey: p2sh(s) })))).toBe(22 * 4);
  });

  it("counts 16 for `16 CHECKMULTISIG` and 20 for a CHECKMULTISIG with no number", () => {
    const sixteen = ops(small(16), OP_CHECKMULTISIG);
    const twenty = ops(OP_CHECKMULTISIG);
    expect(cost(p2sh(sixteen), rawPush(sixteen))).toBe(16 * 4);
    expect(cost(p2sh(twenty), rawPush(twenty))).toBe(20 * 4);
  });
});

// Hand-built (labelled, as the project's test rules ask): corners that Core's code has and its tests do not cover.
describe("hand-built corners", () => {
  const redeem = ops(OP_CHECKSIG);
  const empty = new Uint8Array();

  it("stops at a push that runs past the end, keeping what came before", () => {
    for (const broken of [ops(0x05, OP_CHECKSIG), ops(0x4c), ops(0x4c, 9, OP_CHECKSIG), ops(0x4d, 1), ops(0x4e, 0xff, 0xff, 0xff, 0xff, OP_CHECKSIG)]) {
      const script = concatBytes(ops(OP_CHECKSIG, OP_CHECKSIG), broken);
      expect(() => parseScript(script)).toThrow();
      expect(parseScriptPrefix(script).ops).toHaveLength(2);
      expect(countSigops(script, false)).toBe(2);
    }
  });

  it("does not count bytes inside a push", () => {
    expect(countSigops(rawPush(repeat(OP_CHECKSIG, 70)), false)).toBe(0);
  });

  it("counts what is written after OP_RETURN", () => {
    expect(countSigops(ops(OP.OP_RETURN, OP_CHECKSIG), false)).toBe(1);
  });

  it("uses a number of keys only from OP_1 to OP_16 directly before", () => {
    expect(countSigops(ops(OP_0, OP_CHECKMULTISIG), true)).toBe(20);
    expect(countSigops(ops(0x01, 0x02, OP_CHECKMULTISIG), true)).toBe(20); // the number 2, pushed as data
    expect(countSigops(ops(small(2), OP.OP_NOP, OP_CHECKMULTISIG), true)).toBe(20);
    expect(countSigops(ops(small(2), OP_CHECKMULTISIG, OP_CHECKMULTISIG), true)).toBe(22);
  });

  it("counts nothing in P2SH when the last instruction carries no script, or the scriptSig is not just pushes", () => {
    expect(cost(p2sh(redeem), rawPush(redeem))).toBe(4);
    expect(cost(p2sh(redeem), concatBytes(rawPush(redeem), ops(OP_1)))).toBe(0);
    expect(cost(p2sh(redeem), concatBytes(rawPush(redeem), ops(OP_0)))).toBe(0);
    expect(cost(p2sh(redeem), concatBytes(ops(OP.OP_NOP), rawPush(redeem)))).toBe(0);
    expect(cost(p2sh(redeem), concatBytes(rawPush(redeem), ops(0x05)))).toBe(0);
    expect(cost(p2sh(redeem), empty)).toBe(0);
  });

  it("counts nothing in a P2WSH spend with no witness, or in a version 0 program of another length", () => {
    expect(cost(p2wsh(redeem), empty, [])).toBe(0);
    expect(cost(p2wsh(redeem), empty, [redeem])).toBe(1);
    expect(cost(concatBytes(ops(0x00, 0x10), new Uint8Array(16)), empty, [redeem])).toBe(0);
  });

  it("counts nothing for Taproot, whatever its script holds", () => {
    expect(cost(concatBytes(ops(0x51, 0x20), new Uint8Array(32)), empty, [repeat(OP_CHECKSIG, 50), new Uint8Array(33)])).toBe(0);
  });

  it("refuses to guess when an input's output is missing", () => {
    expect(() => transactionSigopCost(spend(empty), [])).toThrow(/1 inputs but 0/);
  });
});

describe("a block's minimum cost", () => {
  // The eight real blocks of fixtures/real-blocks.json. Nobody publishes this number, so it was worked out on 2027-01-01 with
  // a separate throwaway counter, before the engine's was written.
  const expected: Record<number, number> = { 0: 4, 170: 12, 586: 12, 250087: 32, 400021: 260, 520085: 232, 740041: 192, 919992: 0 };

  for (const fx of realBlocks) {
    it(`real block ${fx.height} is within the limit`, () => {
      const a = analyzeBlock(parseBlock(fx.hex), fx.height);
      expect(a.minSigopCost).toBe(expected[fx.height]);
      expect(a.checks.find((c) => c.name === "Signature operations")).toMatchObject({ ok: true });
      expect(a.valid).toBe(true);
    });
  }

  it("includes the coinbase, and fails only above the limit (a real block, tampered with)", () => {
    const check = (sigops: number) => {
      const block = parseBlock(realBlocks[0]!.hex);
      block.transactions[0]!.outputs[0]!.scriptPubKey = repeat(OP_CHECKSIG, sigops);
      expect(minimumSigopCost(block.transactions[0]!)).toBe(sigops * 4);
      return analyzeBlock(block, 0).checks.find((c) => c.name === "Signature operations")!;
    };
    expect(check(MAX_BLOCK_SIGOPS_COST / 4).ok).toBe(true);
    const over = check(MAX_BLOCK_SIGOPS_COST / 4 + 1);
    expect(over.ok).toBe(false);
    expect(over.detail).toMatch(/80,004.*over the 80,000/);
  });
});
