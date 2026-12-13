import { describe, expect, it } from "vitest";
import { scriptToAddress } from "./address";
import { bytesToHex, hexToBytes } from "./bytes";
import bip340Csv from "./fixtures/bips/bip340-vectors.csv?raw";
import bip341 from "./fixtures/bips/bip341-wallet-vectors.json";
import { verifySpend } from "./interpreter";
import {
  hasOpSuccess,
  schnorrVerify,
  tapLeafHash,
  taprootOutputKey,
  taprootSignatureHash,
  tapTreeRoot,
  verifyControlBlock,
  type TapTree,
} from "./taproot";
import { parseTransaction } from "./transaction";

describe("BIP340 Schnorr signatures", () => {
  const rows = bip340Csv.trim().split("\n").slice(1).map((line: string) => line.split(","));

  it("has the published vectors", () => {
    expect(rows).toHaveLength(19);
  });

  for (const [index, , publicKey, , message, signature, result, comment] of rows) {
    it(`vector ${index}: ${result === "TRUE" ? "valid" : "invalid"}${comment ? ` (${comment})` : ""}`, () => {
      // Some vectors use public keys or messages of unusual length on purpose.
      const ok = schnorrVerify(hexToBytes(signature!), hexToBytes(message!), hexToBytes(publicKey!));
      expect(ok).toBe(result === "TRUE");
    });
  }
});

describe("BIP341 wallet vectors", () => {
  type Leaf = { id: number; script: string; leafVersion: number };
  type Tree = Leaf | [Tree, Tree];
  const toTree = (t: Tree): TapTree =>
    Array.isArray(t) ? [toTree(t[0]), toTree(t[1])] : { script: hexToBytes(t.script), leafVersion: t.leafVersion };
  const leavesOf = (t: Tree): Leaf[] => (Array.isArray(t) ? [...leavesOf(t[0]), ...leavesOf(t[1])] : [t]);

  describe("building an output from an internal key and a script tree", () => {
    bip341.scriptPubKey.forEach((v, n) => {
      it(`vector ${n}`, () => {
        const given = v.given as { internalPubkey: string; scriptTree: Tree | null };
        const tree = given.scriptTree;
        const root = tree ? tapTreeRoot(toTree(tree)) : undefined;
        expect(root ? bytesToHex(root) : null).toBe(v.intermediary.merkleRoot);

        const out = taprootOutputKey(hexToBytes(given.internalPubkey), root);
        expect(out && bytesToHex(out.key)).toBe(v.intermediary.tweakedPubkey);
        expect(`5120${v.intermediary.tweakedPubkey}`).toBe(v.expected.scriptPubKey);
        expect(scriptToAddress(hexToBytes(v.expected.scriptPubKey))).toBe(v.expected.bip350Address);

        // Every published control block proves its leaf is part of this output.
        if (tree) {
          const leaves = leavesOf(tree);
          expect(v.expected.scriptPathControlBlocks).toHaveLength(leaves.length);
          leaves.forEach((leaf, i) => {
            const leafHash = tapLeafHash(hexToBytes(leaf.script), leaf.leafVersion);
            expect(bytesToHex(leafHash)).toBe(v.intermediary.leafHashes![i]);
            expect(verifyControlBlock(out!.key, hexToBytes(v.expected.scriptPathControlBlocks![i]!), leafHash)).toBe(true);
          });
        }
      });
    });

    it("rejects a control block for a different output", () => {
      const v = bip341.scriptPubKey[1]!;
      const block = hexToBytes(v.expected.scriptPathControlBlocks![0]!);
      const leaf = (v.given.scriptTree as Leaf);
      const other = hexToBytes(bip341.scriptPubKey[0]!.intermediary.tweakedPubkey);
      expect(verifyControlBlock(other, block, tapLeafHash(hexToBytes(leaf.script)))).toBe(false);
      // Flipping the parity bit must also fail.
      const flipped = block.slice();
      flipped[0] = flipped[0]! ^ 1;
      expect(verifyControlBlock(hexToBytes(v.intermediary.tweakedPubkey), flipped, tapLeafHash(hexToBytes(leaf.script)))).toBe(false);
    });
  });

  describe("key path spending", () => {
    const k = bip341.keyPathSpending[0]!;
    const unsigned = parseTransaction(k.given.rawUnsignedTx);
    const prevouts = k.given.utxosSpent.map((u) => ({ scriptPubKey: hexToBytes(u.scriptPubKey), value: BigInt(u.amountSats) }));

    for (const spend of k.inputSpending) {
      it(`signature hash of input ${spend.given.txinIndex} (hash type ${spend.given.hashType})`, () => {
        const digest = taprootSignatureHash(unsigned, spend.given.txinIndex, prevouts, spend.given.hashType);
        expect(bytesToHex(digest)).toBe(spend.intermediary.sigHash);
      });
    }

    it("the fully signed transaction verifies on every input", () => {
      const signed = parseTransaction(k.auxiliary.fullySignedTx);
      signed.inputs.forEach((_, i) => {
        const trace = verifySpend(signed, i, prevouts[i]!, { prevouts, trace: false });
        expect(trace.error, `input ${i}`).toBeUndefined();
        expect(trace.valid).toBe(true);
      });
    });

    it("breaks if any signed field changes", () => {
      const signed = parseTransaction(k.auxiliary.fullySignedTx);
      const tampered = { ...signed, lockTime: signed.lockTime + 1 };
      const taprootInput = signed.inputs.findIndex((_, i) => bytesToHex(prevouts[i]!.scriptPubKey).startsWith("5120"));
      expect(verifySpend(tampered, taprootInput, prevouts[taprootInput]!, { prevouts, trace: false }).valid).toBe(false);
      // ...and a different amount for ANOTHER input breaks it too: signatures commit to every input's amount.
      const lied = prevouts.map((p, i) => (i === (taprootInput + 1) % prevouts.length ? { ...p, value: p.value + 1n } : p));
      expect(verifySpend(signed, taprootInput, prevouts[taprootInput]!, { prevouts: lied, trace: false }).valid).toBe(false);
    });

    it("says it cannot check, rather than guessing, when the other inputs are not supplied", () => {
      const signed = parseTransaction(k.auxiliary.fullySignedTx);
      const i = signed.inputs.findIndex((_, n) => bytesToHex(prevouts[n]!.scriptPubKey).startsWith("5120"));
      const trace = verifySpend(signed, i, prevouts[i]!, { trace: false });
      expect(trace.valid).toBe(false);
      expect(trace.unsupported).toBe(true);
    });
  });
});

describe("OP_SUCCESS scanning", () => {
  it("finds the reserved opcodes", () => {
    expect(hasOpSuccess(Uint8Array.of(0x51, 0x50))).toBe(true); // OP_1 OP_RESERVED
    expect(hasOpSuccess(Uint8Array.of(0xbb))).toBe(true);
    expect(hasOpSuccess(Uint8Array.of(0x7e))).toBe(true); // OP_CAT
    expect(hasOpSuccess(Uint8Array.of(0x51, 0x75, 0xba))).toBe(false); // OP_CHECKSIGADD is a real opcode
  });

  it("ignores bytes that are inside pushed data", () => {
    expect(hasOpSuccess(Uint8Array.of(0x02, 0x50, 0xbb, 0x51))).toBe(false);
  });

  it("fails on a truncated push that comes before any OP_SUCCESS, but not after one", () => {
    expect(() => hasOpSuccess(Uint8Array.of(0x05, 0x01))).toThrow(/middle of a push/);
    expect(hasOpSuccess(Uint8Array.of(0x50, 0x05, 0x01))).toBe(true);
  });
});
