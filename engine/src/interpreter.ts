import { secp256k1 } from "@noble/curves/secp256k1.js";
import { ripemd160, sha1 } from "@noble/hashes/legacy.js";
import { bytesToHex, concatBytes } from "./bytes";
import { sha256, sha256d } from "./hash";
import type { MultisigDummy } from "./multisigDummy";
import { OP, opcodeName } from "./opcodes";
import { verifyTaprootSpend, type TaprootInfo } from "./taproot";
import { legacySignatureHash, segwitV0SignatureHash } from "./sighash";
import {
  castToBool,
  decodeScriptNum,
  encodeScriptNum,
  NotImplementedError,
  parseScript,
  pushData,
  rawPush,
  ScriptError,
  type ScriptOp,
} from "./script";
import { isStrictSignatureEncoding, parseSignatureLax, type SignatureEncoding } from "./signatureEncoding";
import type { Transaction } from "./transaction";

const MAX_SCRIPT_SIZE = 10_000;
const MAX_ELEMENT_SIZE = 520;
const MAX_STACK_SIZE = 1000;
const MAX_OPS = 201;
const MAX_PUBKEYS_PER_MULTISIG = 20;

type Stack = Uint8Array[];

/**
 * Decides whether a signature is valid for a public key. Pluggable so tests can stub it.
 *
 * `sigVersion` says which signing rules apply: "base" is the original algorithm
 * (also used for P2SH), "witness_v0" is SegWit (BIP143).
 */
export interface SignatureChecker {
  readonly sigVersion: "base" | "witness_v0" | "tapscript";
  /**
   * Which rule an ECDSA signature's bytes have to follow. Absent means "strict", today's rule. The script runner applies
   * it before calling `check`, which itself reads signatures loosely, as Bitcoin Core does.
   */
  readonly signatureEncoding?: SignatureEncoding;
  /** What CHECKMULTISIG's extra item may be. Absent means "empty", today's rule. */
  readonly multisigDummy?: MultisigDummy;
  check(signature: Uint8Array, publicKey: Uint8Array, scriptCode: Uint8Array): boolean;
  /** OP_CHECKLOCKTIMEVERIFY: is the transaction's absolute locktime at least `lockTime`? */
  checkLockTime(lockTime: number): boolean;
  /** OP_CHECKSEQUENCEVERIFY: has this input waited at least `sequence` (blocks or time)? */
  checkSequence(sequence: number): boolean;
  /**
   * Tapscript only. Called for every NON-EMPTY signature. Throws if the signature is invalid
   * (an invalid signature fails the whole script, rather than pushing false) and returns true otherwise.
   */
  checkSchnorr?(signature: Uint8Array, publicKey: Uint8Array, codeSeparatorPosition: number): boolean;
}

const LOCKTIME_THRESHOLD = 500_000_000; // below: a block height. At or above: a unix timestamp.
const SEQUENCE_FINAL = 0xffffffff;
// BIP68 bits of an input's sequence number. Bigints, because script numbers can exceed 32 bits.
const SEQUENCE_DISABLE_FLAG = 1n << 31n; // set: no relative timelock
const SEQUENCE_TYPE_FLAG = 1n << 22n; // set: counted in 512-second units, not blocks
const SEQUENCE_VALUE_MASK = 0xffffn;

/**
 * The two timelock checks, which look at the transaction around the script rather
 * than at the stack. They are what makes "this money cannot move until later" enforceable.
 */
function timelockChecks(tx: Transaction, inputIndex: number) {
  return {
    // BIP65
    checkLockTime(lockTime: number): boolean {
      // A height can only be compared with a height, and a time with a time.
      if (tx.lockTime < LOCKTIME_THRESHOLD !== lockTime < LOCKTIME_THRESHOLD) return false;
      if (lockTime > tx.lockTime) return false;
      // If every input were final, the transaction's locktime would be ignored entirely,
      // so the script's requirement would mean nothing. Insist this input is not final.
      return tx.inputs[inputIndex]!.sequence !== SEQUENCE_FINAL;
    },
    // BIP112
    checkSequence(sequence: number): boolean {
      const inputSequence = BigInt(tx.inputs[inputIndex]!.sequence);
      if (tx.version >>> 0 < 2) return false; // relative timelocks need version 2 or higher
      if ((inputSequence & SEQUENCE_DISABLE_FLAG) !== 0n) return false;
      const mask = SEQUENCE_TYPE_FLAG | SEQUENCE_VALUE_MASK;
      const have = inputSequence & mask;
      const want = BigInt(sequence) & mask;
      if (have < SEQUENCE_TYPE_FLAG !== want < SEQUENCE_TYPE_FLAG) return false; // blocks vs time
      return want <= have;
    },
  };
}

/**
 * Early Bitcoin accepted a third public key format, "hybrid": 65 bytes like an uncompressed
 * key, but starting 06 or 07 (not 04), where the prefix also says whether y is even (06) or
 * odd (07). It is still consensus-valid, so we accept it by turning it into the 04 form,
 * after checking the parity claim is true.
 */
function normalizeHybridKey(publicKey: Uint8Array): Uint8Array | null {
  if (publicKey.length !== 65 || (publicKey[0] !== 0x06 && publicKey[0] !== 0x07)) return publicKey;
  if ((publicKey[64]! & 1) !== (publicKey[0]! & 1)) return null;
  const uncompressed = publicKey.slice();
  uncompressed[0] = 0x04;
  return uncompressed;
}

function verifyEcdsa(signature: Uint8Array, hashFor: (hashType: number) => Uint8Array, publicKey: Uint8Array): boolean {
  // The last byte of a Bitcoin signature is the hash type, not part of the DER encoding.
  if (signature.length === 0) return false;
  const hashType = signature[signature.length - 1]!;
  const compact = parseSignatureLax(signature.slice(0, -1));
  const key = normalizeHybridKey(publicKey);
  if (!compact || !key) return false;
  try {
    return secp256k1.verify(compact, hashFor(hashType), key, { prehash: false, lowS: false, format: "compact" });
  } catch {
    return false; // R or S out of range, or a malformed public key
  }
}

/**
 * The rules that changed with a soft fork and that a caller may set back, to check a spend from before it. Each one is
 * today's unless asked. Every other rule is always today's.
 */
export interface ScriptRules {
  /** "lax" is for spends mined before BIP66; see `mainnetSignatureEncoding`. */
  signatureEncoding?: SignatureEncoding;
  /** "any" is for spends mined before SegWit; see `mainnetMultisigDummy`. */
  multisigDummy?: MultisigDummy;
}

/** Checks legacy (pre-SegWit) ECDSA signatures against a transaction input. */
export function legacySignatureChecker(
  tx: Transaction,
  inputIndex: number,
  { signatureEncoding = "strict", multisigDummy = "empty" }: ScriptRules = {},
): SignatureChecker {
  return {
    sigVersion: "base",
    signatureEncoding,
    multisigDummy,
    check: (signature, publicKey, scriptCode) =>
      verifyEcdsa(signature, (ht) => legacySignatureHash(tx, inputIndex, scriptCode, ht), publicKey),
    ...timelockChecks(tx, inputIndex),
  };
}

/** Checks SegWit v0 ECDSA signatures (BIP143), which also commit to the amount being spent. */
export function segwitV0SignatureChecker(
  tx: Transaction,
  inputIndex: number,
  value: bigint,
  { signatureEncoding = "strict", multisigDummy = "empty" }: ScriptRules = {},
): SignatureChecker {
  return {
    sigVersion: "witness_v0",
    signatureEncoding,
    multisigDummy,
    check: (signature, publicKey, scriptCode) =>
      verifyEcdsa(signature, (ht) => segwitV0SignatureHash(tx, inputIndex, scriptCode, value, ht), publicKey),
    ...timelockChecks(tx, inputIndex),
  };
}

/** Thrown when a signature breaks the strict encoding rule: the script fails, whatever it would have done with a "no". */
class SignatureEncodingError extends ScriptError {}

/** Thrown when CHECKMULTISIG's extra item is not empty, under the rule that it must be. */
class MultisigDummyError extends ScriptError {}

/** One executed instruction, for step-through debugging and teaching. */
export interface ScriptStep {
  /** Index of the instruction within its script. */
  index: number;
  op: string;
  /** False if this instruction sat in an IF branch that was not taken. */
  executed: boolean;
  stackBefore: string[];
  stackAfter: string[];
  /** Set on the instruction that made the script fail. It is the last step recorded. */
  error?: string;
}

const snapshot = (stack: Stack) => stack.map((item) => bytesToHex(item));
const bool = (v: boolean) => (v ? Uint8Array.of(1) : new Uint8Array());

const DISABLED = new Set<number>([
  OP.OP_CAT, OP.OP_SUBSTR, OP.OP_LEFT, OP.OP_RIGHT, OP.OP_INVERT, OP.OP_AND, OP.OP_OR, OP.OP_XOR,
  OP.OP_2MUL, OP.OP_2DIV, OP.OP_MUL, OP.OP_DIV, OP.OP_MOD, OP.OP_LSHIFT, OP.OP_RSHIFT,
]);

/**
 * Runs one script against `stack`, mutating it. Throws ScriptError if the script
 * fails. Pass `steps` to record a trace. Reports whether the script relied on an old
 * rule: a signature that only the lax encoding allows, or a CHECKMULTISIG extra item
 * that is not empty.
 *
 * These are the consensus rules for legacy and SegWit v0 scripts. Optional "policy"
 * checks (minimal pushes, the public key and hash type encodings and so on) are not
 * applied.
 */
export function executeScript(
  script: Uint8Array,
  stack: Stack,
  checker: SignatureChecker,
  steps?: ScriptStep[],
): { looseSignature: boolean; looseMultisigDummy: boolean } {
  // Tapscript (BIP342) drops the script size and operation count limits: signature checks are
  // limited by a budget tied to the witness size instead.
  const tap = checker.sigVersion === "tapscript";
  if (!tap && script.length > MAX_SCRIPT_SIZE) throw new ScriptError("script is larger than 10,000 bytes");
  const ops = parseScript(script);
  const altStack: Stack = [];
  const branches: boolean[] = []; // one entry per open IF: is that branch running?
  let opCount = 0;
  let codeSeparatorEnd = 0; // byte offset where the signed script starts
  let codeSeparatorPosition = 0xffffffff; // tapscript: index of the last OP_CODESEPARATOR, which signatures commit to
  let currentIndex = 0;
  let looseSignature = false;
  let looseMultisigDummy = false;

  const pop = (): Uint8Array => {
    const item = stack.pop();
    if (!item) throw new ScriptError("stack underflow");
    return item;
  };
  const top = (fromTop: number): Uint8Array => {
    const item = stack[stack.length - fromTop];
    if (!item) throw new ScriptError("stack underflow");
    return item;
  };
  const need = (n: number) => {
    if (stack.length < n) throw new ScriptError("stack underflow");
  };
  const popNum = () => decodeScriptNum(pop());
  const push = (item: Uint8Array) => {
    if (item.length > MAX_ELEMENT_SIZE) throw new ScriptError("push exceeds 520 bytes");
    stack.push(item);
  };

  /**
   * The script that signatures commit to: everything after the last OP_CODESEPARATOR.
   * Legacy scripts additionally drop code separators and any push of the signature
   * itself (a quirk that SegWit removed).
   */
  const scriptCodeWithout = (signatures: Uint8Array[]): Uint8Array => {
    const legacy = checker.sigVersion === "base";
    const sigPushes = signatures.map((sig) => bytesToHex(pushData(sig)));
    const slice = (op: ScriptOp) => script.slice(op.offset, op.offset + op.size);
    const kept = ops
      .filter((op) => op.offset >= codeSeparatorEnd)
      .filter((op) => !legacy || op.code !== OP.OP_CODESEPARATOR)
      .filter((op) => !legacy || !sigPushes.includes(bytesToHex(slice(op))));
    return concatBytes(...kept.map(slice));
  };

  ops.forEach((op, index) => {
    const executing = branches.every(Boolean);
    currentIndex = index;
    const before = steps ? snapshot(stack) : [];
    const label = op.data && op.code !== OP.OP_0 ? `PUSH ${bytesToHex(op.data)}` : opcodeName(op.code);

    try {
      if (op.data && op.data.length > MAX_ELEMENT_SIZE) throw new ScriptError("push exceeds 520 bytes");
      if (!tap && op.code > OP.OP_16 && ++opCount > MAX_OPS) throw new ScriptError("too many operations");
      // These fail the whole script even when they are in a branch that is not taken.
      if (DISABLED.has(op.code)) throw new ScriptError(`${opcodeName(op.code)} is disabled`);
      if (op.code === OP.OP_VERIF || op.code === OP.OP_VERNOTIF) throw new ScriptError(`${opcodeName(op.code)} is invalid`);

      if (executing || (op.code >= OP.OP_IF && op.code <= OP.OP_ENDIF)) {
        step(op, executing);
      }

      if (stack.length + altStack.length > MAX_STACK_SIZE) throw new ScriptError("stack too large");
    } catch (e) {
      // Record the instruction that failed, so a debugger can point at it.
      steps?.push({
        index,
        op: label,
        executed: true,
        stackBefore: before,
        stackAfter: before,
        error: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }

    steps?.push({
      index,
      op: label,
      // IF/ELSE/ENDIF always run: they are how the interpreter tracks which branch is live.
      executed: executing || (op.code >= OP.OP_IF && op.code <= OP.OP_ENDIF),
      stackBefore: before,
      stackAfter: snapshot(stack),
    });
  });

  if (branches.length > 0) throw new ScriptError("unbalanced OP_IF / OP_ENDIF");
  return { looseSignature, looseMultisigDummy };

  /**
   * Tapscript signature rule: an empty signature is a quiet "no"; any other signature must be
   * valid or the whole script fails. An empty public key always fails.
   */
  function tapscriptSignatureOk(signature: Uint8Array, publicKey: Uint8Array): boolean {
    if (publicKey.length === 0) throw new ScriptError("the public key is empty");
    if (signature.length === 0) return false;
    if (!checker.checkSchnorr) throw new ScriptError("this checker cannot verify Schnorr signatures");
    return checker.checkSchnorr(signature, publicKey, codeSeparatorPosition);
  }

  /**
   * BIP66, applied to each ECDSA signature just before it is verified, even if the public key is nonsense. An empty one is
   * allowed: it is how a script is given a plain "no".
   */
  function checkEncoding(signature: Uint8Array): void {
    if (signature.length === 0 || isStrictSignatureEncoding(signature)) return;
    if (checker.signatureEncoding !== "lax") throw new SignatureEncodingError("a signature is not in the strict DER encoding");
    looseSignature = true;
  }

  function step(op: ScriptOp, executing: boolean): void {
    const code = op.code;

    // --- flow control (runs even inside untaken branches, to track nesting) ---
    if (code === OP.OP_IF || code === OP.OP_NOTIF) {
      let value = false;
      if (executing) {
        const condition = pop();
        // Tapscript requires the condition to be exactly empty or exactly 01, so it cannot be malleated.
        if (tap && (condition.length > 1 || (condition.length === 1 && condition[0] !== 1))) {
          throw new ScriptError("a tapscript OP_IF condition must be empty or 01");
        }
        value = castToBool(condition);
        if (code === OP.OP_NOTIF) value = !value;
      }
      branches.push(value);
      return;
    }
    if (code === OP.OP_ELSE) {
      if (branches.length === 0) throw new ScriptError("OP_ELSE without OP_IF");
      branches[branches.length - 1] = !branches[branches.length - 1];
      return;
    }
    if (code === OP.OP_ENDIF) {
      if (branches.length === 0) throw new ScriptError("OP_ENDIF without OP_IF");
      branches.pop();
      return;
    }
    if (!executing) return;

    // --- pushes ---
    if (op.data) return push(op.data);
    if (code === OP.OP_0) return push(new Uint8Array());
    if (code === OP.OP_1NEGATE) return push(encodeScriptNum(-1));
    if (code >= OP.OP_1 && code <= OP.OP_16) return push(encodeScriptNum(code - OP.OP_1 + 1));

    switch (code) {
      case OP.OP_CHECKLOCKTIMEVERIFY: {
        // Unlike most opcodes it does not pop: the number stays, so scripts add OP_DROP.
        const lockTime = decodeScriptNum(top(1), 5);
        if (lockTime < 0) throw new ScriptError("negative locktime");
        if (!checker.checkLockTime(lockTime)) throw new ScriptError("locktime requirement not satisfied");
        return;
      }
      case OP.OP_CHECKSEQUENCEVERIFY: {
        const sequence = decodeScriptNum(top(1), 5);
        if (sequence < 0) throw new ScriptError("negative sequence");
        if ((BigInt(sequence) & SEQUENCE_DISABLE_FLAG) !== 0n) return; // disabled: acts as a no-op
        if (!checker.checkSequence(sequence)) throw new ScriptError("sequence requirement not satisfied");
        return;
      }

      case OP.OP_NOP:
      case OP.OP_NOP1:
      case OP.OP_NOP4: case OP.OP_NOP5: case OP.OP_NOP6: case OP.OP_NOP7: case OP.OP_NOP8: case OP.OP_NOP9: case OP.OP_NOP10:
        return;

      case OP.OP_VERIFY:
        if (!castToBool(pop())) throw new ScriptError("OP_VERIFY failed");
        return;
      case OP.OP_RETURN:
        throw new ScriptError("OP_RETURN: script is provably unspendable");

      // --- stack ---
      case OP.OP_TOALTSTACK: altStack.push(pop()); return;
      case OP.OP_FROMALTSTACK: {
        const item = altStack.pop();
        if (!item) throw new ScriptError("alt stack underflow");
        return push(item);
      }
      case OP.OP_2DROP: need(2); pop(); pop(); return;
      case OP.OP_2DUP: need(2); push(top(2)); push(top(2)); return;
      // 2OVER: x1 x2 x3 x4 -> x1 x2 x3 x4 x1 x2
      case OP.OP_2OVER: need(4); push(top(4)); push(top(4)); return;
      // 2ROT: x1 x2 x3 x4 x5 x6 -> x3 x4 x5 x6 x1 x2
      case OP.OP_2ROT: { need(6); stack.push(...stack.splice(-6, 2)); return; }
      // 2SWAP: x1 x2 x3 x4 -> x3 x4 x1 x2
      case OP.OP_2SWAP: { need(4); stack.push(...stack.splice(-4, 2)); return; }
      case OP.OP_3DUP: need(3); push(top(3)); push(top(3)); push(top(3)); return;
      case OP.OP_IFDUP: if (castToBool(top(1))) push(top(1)); return;
      case OP.OP_DEPTH: return push(encodeScriptNum(stack.length));
      case OP.OP_DROP: pop(); return;
      case OP.OP_DUP: return push(top(1));
      case OP.OP_NIP: { need(2); const x = pop(); pop(); return push(x); }
      case OP.OP_OVER: return push(top(2));
      case OP.OP_PICK:
      case OP.OP_ROLL: {
        const n = popNum();
        if (n < 0 || n >= stack.length) throw new ScriptError("invalid stack index");
        const item = top(n + 1);
        if (code === OP.OP_ROLL) stack.splice(stack.length - 1 - n, 1);
        return push(item);
      }
      case OP.OP_ROT: { need(3); const [c, b, a] = [pop(), pop(), pop()] as const; stack.push(b, c, a); return; }
      case OP.OP_SWAP: { need(2); const b = pop(); const a = pop(); stack.push(b, a); return; }
      case OP.OP_TUCK: { need(2); const b = pop(); const a = pop(); stack.push(b, a, b); return; }
      case OP.OP_SIZE: return push(encodeScriptNum(top(1).length));

      // --- comparison ---
      case OP.OP_EQUAL:
      case OP.OP_EQUALVERIFY: {
        const b = pop();
        const a = pop();
        const equal = bytesToHex(a) === bytesToHex(b);
        if (code === OP.OP_EQUAL) return push(bool(equal));
        if (!equal) throw new ScriptError("OP_EQUALVERIFY failed");
        return;
      }

      // --- arithmetic ---
      case OP.OP_1ADD: return push(encodeScriptNum(popNum() + 1));
      case OP.OP_1SUB: return push(encodeScriptNum(popNum() - 1));
      case OP.OP_NEGATE: return push(encodeScriptNum(-popNum()));
      case OP.OP_ABS: return push(encodeScriptNum(Math.abs(popNum())));
      case OP.OP_NOT: return push(bool(popNum() === 0));
      case OP.OP_0NOTEQUAL: return push(bool(popNum() !== 0));
      case OP.OP_ADD: case OP.OP_SUB: case OP.OP_BOOLAND: case OP.OP_BOOLOR:
      case OP.OP_NUMEQUAL: case OP.OP_NUMEQUALVERIFY: case OP.OP_NUMNOTEQUAL:
      case OP.OP_LESSTHAN: case OP.OP_GREATERTHAN: case OP.OP_LESSTHANOREQUAL: case OP.OP_GREATERTHANOREQUAL:
      case OP.OP_MIN: case OP.OP_MAX: {
        const b = popNum();
        const a = popNum();
        const results: Record<number, number | boolean> = {
          [OP.OP_ADD]: a + b,
          [OP.OP_SUB]: a - b,
          [OP.OP_BOOLAND]: a !== 0 && b !== 0,
          [OP.OP_BOOLOR]: a !== 0 || b !== 0,
          [OP.OP_NUMEQUAL]: a === b,
          [OP.OP_NUMEQUALVERIFY]: a === b,
          [OP.OP_NUMNOTEQUAL]: a !== b,
          [OP.OP_LESSTHAN]: a < b,
          [OP.OP_GREATERTHAN]: a > b,
          [OP.OP_LESSTHANOREQUAL]: a <= b,
          [OP.OP_GREATERTHANOREQUAL]: a >= b,
          [OP.OP_MIN]: Math.min(a, b),
          [OP.OP_MAX]: Math.max(a, b),
        };
        const result = results[code]!;
        if (code === OP.OP_NUMEQUALVERIFY) {
          if (!result) throw new ScriptError("OP_NUMEQUALVERIFY failed");
          return;
        }
        return push(typeof result === "boolean" ? bool(result) : encodeScriptNum(result));
      }
      case OP.OP_WITHIN: {
        const max = popNum();
        const min = popNum();
        const x = popNum();
        return push(bool(x >= min && x < max));
      }

      // --- hashing ---
      case OP.OP_RIPEMD160: return push(ripemd160(pop()));
      case OP.OP_SHA1: return push(sha1(pop()));
      case OP.OP_SHA256: return push(sha256(pop()));
      case OP.OP_HASH160: return push(ripemd160(sha256(pop())));
      case OP.OP_HASH256: return push(sha256d(pop()));

      // --- signatures ---
      case OP.OP_CODESEPARATOR:
        codeSeparatorEnd = op.offset + op.size;
        codeSeparatorPosition = currentIndex;
        return;

      case OP.OP_CHECKSIGADD: {
        // Tapscript's replacement for CHECKMULTISIG: stack is [signature, count, public key].
        // Adds one to the count if the signature is valid, so a k-of-n is a chain of these plus a comparison.
        if (!tap) break;
        const publicKey = pop();
        const count = popNum();
        const signature = pop();
        return push(encodeScriptNum(count + (tapscriptSignatureOk(signature, publicKey) ? 1 : 0)));
      }

      case OP.OP_CHECKSIG:
      case OP.OP_CHECKSIGVERIFY: {
        const publicKey = pop();
        const signature = pop();
        if (!tap) checkEncoding(signature);
        const ok = tap
          ? tapscriptSignatureOk(signature, publicKey)
          : checker.check(signature, publicKey, scriptCodeWithout([signature]));
        if (code === OP.OP_CHECKSIG) return push(bool(ok));
        if (!ok) throw new ScriptError("OP_CHECKSIGVERIFY failed");
        return;
      }

      case OP.OP_CHECKMULTISIG:
      case OP.OP_CHECKMULTISIGVERIFY: {
        if (tap) throw new ScriptError(`${opcodeName(code)} is not allowed in a tapscript: use OP_CHECKSIGADD`);
        const keyCount = popNum();
        if (keyCount < 0 || keyCount > MAX_PUBKEYS_PER_MULTISIG) throw new ScriptError("invalid public key count");
        opCount += keyCount;
        if (opCount > MAX_OPS) throw new ScriptError("too many operations");
        const keys: Uint8Array[] = [];
        for (let i = 0; i < keyCount; i++) keys.push(pop());

        const sigCount = popNum();
        if (sigCount < 0 || sigCount > keyCount) throw new ScriptError("invalid signature count");
        const sigs: Uint8Array[] = [];
        for (let i = 0; i < sigCount; i++) sigs.push(pop());
        // Historical bug: CHECKMULTISIG pops one extra item. Core insists it is there before looking at any signature.
        const extra = pop();

        // Signatures must appear in the same order as their keys. Both lists were
        // popped from the top, so walking them in step matches that order.
        const scriptCode = scriptCodeWithout(sigs);
        let sigIndex = 0;
        let keyIndex = 0;
        while (sigIndex < sigs.length && sigs.length - sigIndex <= keys.length - keyIndex) {
          // Only the signatures that are tried have their encoding looked at.
          checkEncoding(sigs[sigIndex]!);
          if (checker.check(sigs[sigIndex]!, keys[keyIndex]!, scriptCode)) sigIndex++;
          keyIndex++;
        }
        const ok = sigIndex === sigs.length;

        // Only after the signatures is the extra item looked at, as Core does: a badly encoded signature is reported
        // first, and a multisig that comes out false still has this checked.
        if (extra.length > 0) {
          if (checker.multisigDummy !== "any") throw new MultisigDummyError("the extra item CHECKMULTISIG takes is not empty");
          looseMultisigDummy = true;
        }
        if (code === OP.OP_CHECKMULTISIG) return push(bool(ok));
        if (!ok) throw new ScriptError("OP_CHECKMULTISIGVERIFY failed");
        return;
      }
    }

    throw new ScriptError(`${opcodeName(code)} is not a valid instruction when executed`);
  }
}

/** One stage of checking a spend: a script that was run, and what happened step by step. */
export interface SpendPhase {
  name: string;
  /** The script that was run, so a viewer can show it next to the steps. */
  script: Uint8Array;
  steps: ScriptStep[];
}

export interface SpendTrace {
  valid: boolean;
  /** True when `valid` is false only because the engine lacks a feature (e.g. Taproot), not because the spend is bad. */
  unsupported?: boolean;
  error?: string;
  /** True when the script failed because a signature is not strictly encoded, which old blocks allowed. */
  badSignatureEncoding?: boolean;
  /** Set on a valid spend that relied on the lax rule: today's rule would refuse one of its signatures. */
  looseSignature?: boolean;
  /** True when the script failed because CHECKMULTISIG's extra item is not empty, which old blocks allowed. */
  badMultisigDummy?: boolean;
  /** Set on a valid spend with a CHECKMULTISIG extra item that is not empty: today's rule would refuse it. */
  looseMultisigDummy?: boolean;
  /** In order: scriptSig, scriptPubKey, then redeem / witness scripts if the spend has them. */
  phases: SpendPhase[];
  finalStack: string[];
  /** Things worth knowing that are not errors. */
  notes: string[];
  /** For a Taproot spend: which path it took and what it revealed. */
  taproot?: TaprootInfo;
}

/** The output being spent: its locking script and amount in satoshis. */
export interface PrevOutput {
  scriptPubKey: Uint8Array;
  value: bigint;
}

/**
 * Checks that input `inputIndex` of `tx` correctly spends `prevOut`, following
 * the same sequence as Bitcoin Core's VerifyScript:
 *
 *   1. run the scriptSig, then the scriptPubKey on the same stack
 *   2. if the scriptPubKey is a SegWit program, run the witness program
 *   3. if it is P2SH, run the redeem script the scriptSig revealed, and if
 *      that is itself a SegWit program, run that (nested SegWit)
 *
 * Supports P2PK, P2PKH, bare multisig, P2SH, P2WPKH, P2WSH and Taproot (key path
 * and script path). Taproot needs `options.prevouts`.
 */
export function verifySpend(
  tx: Transaction,
  inputIndex: number,
  prevOut: PrevOutput,
  options: ScriptRules & {
    trace?: boolean;
    /**
     * The output spent by EVERY input of the transaction, in order. Only Taproot needs this, because
     * its signatures commit to all of them. Without it a Taproot spend reports "can't check yet".
     */
    prevouts?: PrevOutput[];
  } = {},
): SpendTrace {
  // Recording a step trace copies the whole stack at every instruction. That is what the
  // viewers want, but a script built to use the maximum limits would need gigabytes of it,
  // so validation that does not display anything can turn it off with { trace: false }.
  const recordSteps = options.trace !== false;
  const trace: SpendTrace = { valid: false, phases: [], finalStack: [], notes: [] };
  const input = tx.inputs[inputIndex];
  if (!input) {
    trace.error = "no such input";
    return trace;
  }

  let stack: Stack = [];
  let looseSignature = false;
  let looseMultisigDummy = false;
  const run = (name: string, script: Uint8Array, onStack: Stack, checker: SignatureChecker) => {
    const steps: ScriptStep[] = [];
    trace.phases.push({ name, script, steps });
    const relied = executeScript(script, onStack, checker, recordSteps ? steps : undefined);
    looseSignature ||= relied.looseSignature;
    looseMultisigDummy ||= relied.looseMultisigDummy;
  };
  const requireTrue = (what: string) => {
    const top = stack[stack.length - 1];
    if (!top || !castToBool(top)) throw new ScriptError(`${what} finished with a false or empty stack`);
  };

  const base = legacySignatureChecker(tx, inputIndex, options);
  const runWitnessProgram = (program: WitnessProgram, nestedInP2sh: boolean) => {
    stack = [];
    const segwit = segwitV0SignatureChecker(tx, inputIndex, prevOut.value, options);
    if (program.version === 1 && program.program.length === 32 && !nestedInP2sh) {
      verifyTaprootSpend({
        program: program.program,
        witness: input.witness,
        tx,
        inputIndex,
        prevouts: options.prevouts,
        timelocks: segwit,
        run,
        trace,
        setStack: (s) => {
          stack = s;
        },
      });
      return;
    }
    verifyWitnessProgram(program, input.witness, segwit, run, trace, (s) => {
      stack = s;
    });
  };

  try {
    run("scriptSig", input.scriptSig, stack, base);
    const isP2sh = isP2SH(prevOut.scriptPubKey);
    const stackAfterScriptSig = isP2sh ? stack.slice() : [];
    run("scriptPubKey", prevOut.scriptPubKey, stack, base);
    requireTrue("scriptPubKey");

    let hadWitness = false;

    const native = parseWitnessProgram(prevOut.scriptPubKey);
    if (native) {
      hadWitness = true;
      if (input.scriptSig.length !== 0) throw new ScriptError("a native SegWit spend must have an empty scriptSig");
      runWitnessProgram(native, false);
    }

    if (isP2sh) {
      if (!isPushOnly(input.scriptSig)) throw new ScriptError("a P2SH scriptSig may only contain pushes");
      stack = stackAfterScriptSig;
      const redeemScript = stack.pop();
      if (!redeemScript) throw new ScriptError("P2SH scriptSig revealed no redeem script");
      run("redeem script", redeemScript, stack, base);
      requireTrue("redeem script");

      const nested = parseWitnessProgram(redeemScript);
      if (nested) {
        hadWitness = true;
        // Nested SegWit: the scriptSig must be exactly one push of the witness program.
        if (bytesToHex(input.scriptSig) !== bytesToHex(rawPush(redeemScript))) {
          throw new ScriptError("a nested SegWit scriptSig must be a single push of the witness program");
        }
        runWitnessProgram(nested, true);
      }
    }

    if (!hadWitness && input.witness.length > 0) throw new ScriptError("witness data on a non-SegWit spend");
    trace.valid = true;
    if (looseSignature) trace.looseSignature = true;
    if (looseMultisigDummy) trace.looseMultisigDummy = true;
  } catch (e) {
    trace.error = e instanceof Error ? e.message : String(e);
    trace.unsupported = e instanceof NotImplementedError;
    if (e instanceof SignatureEncodingError) trace.badSignatureEncoding = true;
    if (e instanceof MultisigDummyError) trace.badMultisigDummy = true;
  }
  trace.finalStack = snapshot(stack);
  return trace;
}

interface WitnessProgram {
  version: number;
  program: Uint8Array;
}

function verifyWitnessProgram(
  { version, program }: WitnessProgram,
  witness: Uint8Array[],
  checker: SignatureChecker,
  run: (name: string, script: Uint8Array, stack: Stack, checker: SignatureChecker) => void,
  trace: SpendTrace,
  setStack: (stack: Stack) => void,
): void {
  if (version === 0) {
    let script: Uint8Array;
    let name: string;
    let stack: Stack;

    if (program.length === 20) {
      // P2WPKH: the witness is [signature, pubkey], checked by an implied P2PKH script.
      if (witness.length !== 2) throw new ScriptError("P2WPKH witness must have exactly 2 items");
      script = concatBytes(Uint8Array.of(OP.OP_DUP, OP.OP_HASH160, 0x14), program, Uint8Array.of(OP.OP_EQUALVERIFY, OP.OP_CHECKSIG));
      name = "witness (P2WPKH)";
      stack = witness.slice();
    } else if (program.length === 32) {
      // P2WSH: the last witness item is the script, whose hash must match the program.
      const witnessScript = witness[witness.length - 1];
      if (!witnessScript) throw new ScriptError("P2WSH witness is empty");
      if (witnessScript.length > 10_000) throw new ScriptError("witness script is too large");
      if (bytesToHex(sha256(witnessScript)) !== bytesToHex(program)) {
        throw new ScriptError("witness script does not hash to the witness program");
      }
      script = witnessScript;
      name = "witness (P2WSH)";
      stack = witness.slice(0, -1);
    } else {
      throw new ScriptError("a version 0 witness program must be 20 or 32 bytes");
    }

    if (stack.some((item) => item.length > MAX_ELEMENT_SIZE)) throw new ScriptError("witness item exceeds 520 bytes");
    setStack(stack);
    run(name, script, stack, checker);
    // SegWit has a built-in "clean stack" rule: exactly one item must remain, and it must be true.
    if (stack.length !== 1) throw new ScriptError("witness script must leave exactly one item on the stack");
    if (!castToBool(stack[0]!)) throw new ScriptError("witness script finished with a false result");
    return;
  }

  // Version 1 with 32 bytes is Taproot, handled by verifyTaprootSpend. Inside P2SH it is not Taproot
  // at all (BIP341), so it falls through here like any other undefined version.
  // Unknown future versions are deliberately unconstrained so they can be soft-forked in later.
  trace.notes.push(`Witness version ${version} is not defined yet, so consensus treats this output as spendable by anyone.`);
}

/** Recognises "OP_n <2 to 40 bytes>": a SegWit output script (BIP141). */
export function parseWitnessProgram(script: Uint8Array): WitnessProgram | null {
  if (script.length < 4 || script.length > 42) return null;
  const first = script[0]!;
  const version = first === OP.OP_0 ? 0 : first >= OP.OP_1 && first <= OP.OP_16 ? first - OP.OP_1 + 1 : -1;
  if (version < 0 || script[1] !== script.length - 2) return null;
  return { version, program: script.slice(2) };
}

export function isP2SH(script: Uint8Array): boolean {
  return script.length === 23 && script[0] === OP.OP_HASH160 && script[1] === 0x14 && script[22] === OP.OP_EQUAL;
}

export function isPushOnly(script: Uint8Array): boolean {
  try {
    return parseScript(script).every((op) => op.code <= OP.OP_16);
  } catch {
    return false;
  }
}
