/**
 * Taproot: BIP340 (Schnorr signatures), BIP341 (the output format, key path and script path
 * spends, the signature hash) and BIP342 (the rules for scripts inside a Taproot output).
 *
 * A Taproot output is just a 32-byte public key `Q`. It secretly commits to two things:
 *
 *   - an internal key `P`, which can spend directly with one signature (the "key path"), and
 *   - optionally a tree of scripts, any one of which can spend instead (the "script path").
 *
 * They are tied together by Q = P + t*G, where t is a hash of P and the root of the script tree.
 * Spending by key path reveals nothing about the scripts; spending by script path reveals only the
 * one script used, plus a "control block" proving it was committed to.
 */
import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";
import { bytesToHex, concatBytes, hexToBytes, reverseBytes } from "./bytes";
import { sha256 } from "./hash";
import { ByteWriter } from "./reader";
import { castToBool, NotImplementedError, ScriptError } from "./script";
import type { PrevOutput, SignatureChecker, SpendTrace } from "./interpreter";
import type { Transaction } from "./transaction";
import { writeCompactSize } from "./varint";

/** The only leaf version defined so far. Scripts under it follow BIP342's rules ("tapscript"). */
export const TAPSCRIPT_LEAF_VERSION = 0xc0;

const ANNEX_TAG = 0x50;
const MAX_ELEMENT_SIZE = 520;
const MAX_STACK_SIZE = 1000;
const MAX_CONTROL_BLOCK_PATH = 128;
/** Each signature check in a tapscript costs this much of a budget that grows with the witness size. */
const SIGOP_COST = 50;
const NO_CODE_SEPARATOR = 0xffffffff;

// ----------------------------------------------------------------------- hashing

/** BIP340's tagged hash: SHA-256 of (SHA-256(tag), SHA-256(tag), data). Different tags never collide. */
export function taggedHash(tag: string, ...data: Uint8Array[]): Uint8Array {
  const tagHash = sha256(new TextEncoder().encode(tag));
  return sha256(concatBytes(tagHash, tagHash, ...data));
}

/** Verifies a 64-byte BIP340 signature over a message with a 32-byte x-only public key. */
export function schnorrVerify(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean {
  try {
    return schnorr.verify(signature, message, publicKey);
  } catch {
    return false; // not a valid point, or a malformed signature
  }
}

// ------------------------------------------------------------------- script tree

/** A script tree: a leaf is a script, a branch joins two subtrees. */
export type TapTree = { script: Uint8Array; leafVersion?: number } | [TapTree, TapTree];

export function tapLeafHash(script: Uint8Array, leafVersion: number = TAPSCRIPT_LEAF_VERSION): Uint8Array {
  return taggedHash("TapLeaf", Uint8Array.of(leafVersion), writeCompactSize(script.length), script);
}

/** Joins two subtree hashes. They are sorted first, so the order of siblings does not matter. */
export function tapBranchHash(a: Uint8Array, b: Uint8Array): Uint8Array {
  return bytesToHex(a) < bytesToHex(b) ? taggedHash("TapBranch", a, b) : taggedHash("TapBranch", b, a);
}

export function tapTreeRoot(tree: TapTree): Uint8Array {
  if (Array.isArray(tree)) return tapBranchHash(tapTreeRoot(tree[0]), tapTreeRoot(tree[1]));
  return tapLeafHash(tree.script, tree.leafVersion);
}

const bytesToBigInt = (bytes: Uint8Array): bigint => BigInt(`0x${bytesToHex(bytes) || "0"}`);

/**
 * Q = P + t*G, where t = TaggedHash("TapTweak", P || merkleRoot). Returns Q's x coordinate (the
 * Taproot output key) and whether its y coordinate is odd, or null if the inputs are not valid.
 */
export function taprootOutputKey(
  internalKey: Uint8Array,
  merkleRoot?: Uint8Array,
): { key: Uint8Array; parity: 0 | 1 } | null {
  try {
    const t = bytesToBigInt(taggedHash("TapTweak", internalKey, ...(merkleRoot ? [merkleRoot] : [])));
    if (t >= secp256k1.Point.Fn.ORDER) return null;
    const lifted = secp256k1.Point.fromBytes(concatBytes(Uint8Array.of(0x02), internalKey)); // x-only keys have even y
    const q = t === 0n ? lifted : lifted.add(secp256k1.Point.BASE.multiply(t));
    const { x, y } = q.toAffine();
    return { key: hexToBytes(x.toString(16).padStart(64, "0")), parity: Number(y & 1n) as 0 | 1 };
  } catch {
    return null;
  }
}

/** Does this control block prove that `leafHash` is committed to by the Taproot output key `program`? */
export function verifyControlBlock(program: Uint8Array, controlBlock: Uint8Array, leafHash: Uint8Array): boolean {
  let node = leafHash;
  for (let i = 33; i < controlBlock.length; i += 32) node = tapBranchHash(node, controlBlock.slice(i, i + 32));
  const tweaked = taprootOutputKey(controlBlock.slice(1, 33), node);
  return tweaked !== null && bytesToHex(tweaked.key) === bytesToHex(program) && tweaked.parity === (controlBlock[0]! & 1);
}

// --------------------------------------------------------------- signature hash

const VALID_HASH_TYPES = new Set([0x00, 0x01, 0x02, 0x03, 0x81, 0x82, 0x83]);

/**
 * The BIP341 signature hash: what a Taproot signature actually signs.
 *
 * Unlike older signature hashes it commits to the amounts AND the scripts of every input being
 * spent, so a signer can never be tricked about how much a transaction pays in fees. That is why
 * `prevouts` must list the output spent by every input, in order.
 *
 * `leafHash` is given for script path spends (BIP342's extension). `codeSeparatorPosition` is the
 * index of the last executed OP_CODESEPARATOR, if any.
 */
export function taprootSignatureHash(
  tx: Transaction,
  inputIndex: number,
  prevouts: PrevOutput[],
  hashType: number,
  extra: { annex?: Uint8Array; leafHash?: Uint8Array; codeSeparatorPosition?: number } = {},
): Uint8Array {
  if (!VALID_HASH_TYPES.has(hashType)) throw new ScriptError("invalid Taproot signature hash type");
  if (prevouts.length !== tx.inputs.length) throw new ScriptError("a Taproot signature hash needs every input's previous output");
  const input = tx.inputs[inputIndex];
  const spent = prevouts[inputIndex];
  if (!input || !spent) throw new ScriptError("no such input");

  const outputType = hashType === 0x00 ? 0x01 : hashType & 0x03; // 0 means "default", which behaves like ALL
  const anyoneCanPay = (hashType & 0x80) !== 0;
  if (outputType === 0x03 && inputIndex >= tx.outputs.length) {
    throw new ScriptError("SIGHASH_SINGLE with no output at this input's position");
  }

  const outpoint = (i: number) =>
    new ByteWriter().writeBytes(reverseBytes(hexToBytes(tx.inputs[i]!.prevTxid))).writeUint32(tx.inputs[i]!.vout).toBytes();
  const serializeOutput = (i: number) =>
    new ByteWriter().writeInt64(tx.outputs[i]!.value).writeVarBytes(tx.outputs[i]!.scriptPubKey).toBytes();
  const range = (n: number) => Array.from({ length: n }, (_, i) => i);

  const w = new ByteWriter().writeUint8(0x00).writeUint8(hashType).writeInt32(tx.version).writeUint32(tx.lockTime);

  if (!anyoneCanPay) {
    w.writeBytes(sha256(concatBytes(...range(tx.inputs.length).map(outpoint))));
    w.writeBytes(sha256(concatBytes(...prevouts.map((p) => new ByteWriter().writeInt64(p.value).toBytes()))));
    w.writeBytes(sha256(concatBytes(...prevouts.map((p) => new ByteWriter().writeVarBytes(p.scriptPubKey).toBytes()))));
    w.writeBytes(sha256(concatBytes(...tx.inputs.map((i) => new ByteWriter().writeUint32(i.sequence).toBytes()))));
  }
  if (outputType === 0x01) w.writeBytes(sha256(concatBytes(...range(tx.outputs.length).map(serializeOutput))));

  w.writeUint8((extra.leafHash ? 2 : 0) + (extra.annex ? 1 : 0)); // "spend type"
  if (anyoneCanPay) {
    w.writeBytes(outpoint(inputIndex)).writeInt64(spent.value).writeVarBytes(spent.scriptPubKey).writeUint32(input.sequence);
  } else {
    w.writeUint32(inputIndex);
  }
  if (extra.annex) w.writeBytes(sha256(new ByteWriter().writeVarBytes(extra.annex).toBytes()));
  if (outputType === 0x03) w.writeBytes(sha256(serializeOutput(inputIndex)));

  if (extra.leafHash) {
    w.writeBytes(extra.leafHash).writeUint8(0x00 /* key version */).writeUint32(extra.codeSeparatorPosition ?? NO_CODE_SEPARATOR);
  }
  return taggedHash("TapSighash", w.toBytes());
}

// ------------------------------------------------------------------- OP_SUCCESS

/** BIP342 reserves these opcodes: a tapscript containing one is valid without being run at all. */
function isOpSuccess(code: number): boolean {
  return (
    code === 80 || code === 98 || (code >= 126 && code <= 129) || (code >= 131 && code <= 134) ||
    code === 137 || code === 138 || code === 141 || code === 142 || (code >= 149 && code <= 153) ||
    (code >= 187 && code <= 254)
  );
}

/**
 * Walks a tapscript instruction by instruction, as Bitcoin Core does, and reports whether an
 * OP_SUCCESS comes before any malformed push. (A malformed push earlier in the script still fails.)
 */
export function hasOpSuccess(script: Uint8Array): boolean {
  let i = 0;
  while (i < script.length) {
    const code = script[i]!;
    if (isOpSuccess(code)) return true;
    let size = 0; // bytes of data after the opcode (and its length prefix)
    let prefix = 0;
    if (code >= 0x01 && code <= 0x4b) size = code;
    else if (code === 0x4c) { prefix = 1; size = script[i + 1] ?? 0; }
    else if (code === 0x4d) { prefix = 2; size = (script[i + 1] ?? 0) | ((script[i + 2] ?? 0) << 8); }
    else if (code === 0x4e) {
      prefix = 4;
      size = (script[i + 1] ?? 0) + (script[i + 2] ?? 0) * 2 ** 8 + (script[i + 3] ?? 0) * 2 ** 16 + (script[i + 4] ?? 0) * 2 ** 24;
    }
    if (i + 1 + prefix > script.length || i + 1 + prefix + size > script.length) {
      throw new ScriptError("tapscript ends in the middle of a push");
    }
    i += 1 + prefix + size;
  }
  return false;
}

// -------------------------------------------------------------- the whole spend

/** What a Taproot spend turned out to be, for showing to a person. */
export interface TaprootInfo {
  path: "key" | "script";
  outputKey: string;
  hasAnnex: boolean;
  /** Script path only. */
  internalKey?: string;
  leafVersion?: number;
  leafHash?: string;
  /** How many sibling hashes the control block carries: the depth of the script in the tree. */
  treeDepth?: number;
  /** Key path only: the signature's hash type (0 = default). */
  hashType?: number;
}

export interface TaprootSpendArgs {
  program: Uint8Array;
  witness: Uint8Array[];
  tx: Transaction;
  inputIndex: number;
  /** The output spent by every input, in order. Taproot cannot be verified without them. */
  prevouts: PrevOutput[] | undefined;
  timelocks: Pick<SignatureChecker, "checkLockTime" | "checkSequence">; // only these two fields are used
  run: (name: string, script: Uint8Array, stack: Uint8Array[], checker: SignatureChecker) => void;
  trace: SpendTrace;
  setStack: (stack: Uint8Array[]) => void;
}

/** Verifies a spend of a witness version 1, 32-byte program output (BIP341 and BIP342). */
export function verifyTaprootSpend(args: TaprootSpendArgs): void {
  const { program, witness, tx, inputIndex, prevouts, timelocks, run, trace, setStack } = args;
  if (!prevouts) {
    throw new NotImplementedError("Verifying a Taproot spend needs the previous output of every input in the transaction");
  }
  const outputKey = bytesToHex(program);

  let stack = witness.slice();
  if (stack.length === 0) throw new ScriptError("a Taproot spend needs a non-empty witness");

  // An optional "annex" (reserved for future use) sits last and starts with 0x50. It is signed but otherwise ignored.
  let annex: Uint8Array | undefined;
  if (stack.length >= 2 && stack[stack.length - 1]![0] === ANNEX_TAG) annex = stack.pop();

  const checkSignature = (signature: Uint8Array, publicKey: Uint8Array, leafHash?: Uint8Array, codeSeparatorPosition?: number) => {
    if (signature.length !== 64 && signature.length !== 65) throw new ScriptError("a Schnorr signature must be 64 or 65 bytes");
    let hashType = 0;
    if (signature.length === 65) {
      hashType = signature[64]!;
      if (hashType === 0x00) throw new ScriptError("the default hash type must be left out, not written as 00");
    }
    const digest = taprootSignatureHash(tx, inputIndex, prevouts, hashType, { annex, leafHash, codeSeparatorPosition });
    if (!schnorrVerify(signature.slice(0, 64), digest, publicKey)) throw new ScriptError("Schnorr signature is invalid");
    return hashType;
  };

  // ---- key path: one signature, checked against the output key itself
  if (stack.length === 1) {
    const hashType = checkSignature(stack[0]!, program);
    trace.taproot = { path: "key", outputKey, hasAnnex: annex !== undefined, hashType };
    trace.notes.push("Key path spend: no script ran. One Schnorr signature was checked against the output key.");
    return;
  }

  // ---- script path: [...inputs, script, control block]
  const controlBlock = stack.pop()!;
  const script = stack.pop()!;
  if (
    controlBlock.length < 33 || controlBlock.length > 33 + 32 * MAX_CONTROL_BLOCK_PATH || (controlBlock.length - 33) % 32 !== 0
  ) {
    throw new ScriptError("the control block has an invalid size");
  }
  const leafVersion = controlBlock[0]! & 0xfe;
  const leafHash = tapLeafHash(script, leafVersion);
  if (!verifyControlBlock(program, controlBlock, leafHash)) {
    throw new ScriptError("the script and control block do not commit to this output key");
  }
  trace.taproot = {
    path: "script",
    outputKey,
    hasAnnex: annex !== undefined,
    internalKey: bytesToHex(controlBlock.slice(1, 33)),
    leafVersion,
    leafHash: bytesToHex(leafHash),
    treeDepth: (controlBlock.length - 33) / 32,
  };
  const phaseName = "witness script (Taproot script path)";

  if (leafVersion !== TAPSCRIPT_LEAF_VERSION) {
    trace.phases.push({ name: phaseName, script, steps: [] });
    trace.notes.push(`Leaf version 0x${leafVersion.toString(16)} is not defined yet, so it is not checked and anyone can spend it.`);
    return;
  }
  if (hasOpSuccess(script)) {
    trace.phases.push({ name: phaseName, script, steps: [] });
    trace.notes.push("The script contains an OP_SUCCESS opcode, which makes a tapscript valid without running it. Today that means anyone can spend it.");
    return;
  }
  // The interpreter checks the stack after each instruction. BIP342 also limits the one the script starts with.
  if (stack.length > MAX_STACK_SIZE) throw new ScriptError("stack too large");
  if (stack.some((item) => item.length > MAX_ELEMENT_SIZE)) throw new ScriptError("witness item exceeds 520 bytes");

  // Signature checks are limited by a budget that grows with the size of the witness, so a script
  // cannot demand more signature checking than the transaction pays for.
  const serialized = concatBytes(writeCompactSize(witness.length), ...witness.map((w) => concatBytes(writeCompactSize(w.length), w)));
  let budget = serialized.length + SIGOP_COST;

  const checker: SignatureChecker = {
    checkLockTime: timelocks.checkLockTime,
    checkSequence: timelocks.checkSequence,
    sigVersion: "tapscript",
    check: () => false, // ECDSA does not exist in tapscript
    checkSchnorr: (signature, publicKey, codeSeparatorPosition) => {
      budget -= SIGOP_COST;
      if (budget < 0) throw new ScriptError("too many signature checks for the size of this witness");
      // Only 32-byte keys are checked. Other lengths are reserved for future key types and count as success.
      if (publicKey.length === 32) checkSignature(signature, publicKey, leafHash, codeSeparatorPosition);
      return true;
    },
  };

  setStack(stack);
  run(phaseName, script, stack, checker);
  // Tapscript has a built-in clean-stack rule: exactly one item must remain, and it must be true.
  if (stack.length !== 1) throw new ScriptError("a tapscript must leave exactly one item on the stack");
  if (!castToBool(stack[0]!)) throw new ScriptError("the tapscript finished with a false result");
}
