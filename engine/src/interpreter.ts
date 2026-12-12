import { secp256k1 } from "@noble/curves/secp256k1.js";
import { ripemd160, sha1 } from "@noble/hashes/legacy.js";
import { bytesToHex, concatBytes } from "./bytes";
import { sha256, sha256d } from "./hash";
import { OP, opcodeName } from "./opcodes";
import { legacySignatureHash } from "./sighash";
import {
  castToBool,
  decodeScriptNum,
  encodeScriptNum,
  parseScript,
  pushData,
  ScriptError,
  type ScriptOp,
} from "./script";
import type { Transaction } from "./transaction";

const MAX_ELEMENT_SIZE = 520;
const MAX_STACK_SIZE = 1000;
const MAX_OPS = 201;
const MAX_PUBKEYS_PER_MULTISIG = 20;

type Stack = Uint8Array[];

/** Decides whether a signature is valid for a public key. Pluggable so tests can stub it. */
export interface SignatureChecker {
  check(signature: Uint8Array, publicKey: Uint8Array, scriptCode: Uint8Array): boolean;
}

/** Checks legacy (pre-SegWit) ECDSA signatures against a transaction input. */
export function legacySignatureChecker(tx: Transaction, inputIndex: number): SignatureChecker {
  return {
    check(signature, publicKey, scriptCode) {
      // The last byte of a Bitcoin signature is the hash type, not part of the DER encoding.
      if (signature.length === 0) return false;
      const hashType = signature[signature.length - 1]!;
      const der = signature.slice(0, -1);
      const hash = legacySignatureHash(tx, inputIndex, scriptCode, hashType);
      try {
        return secp256k1.verify(der, hash, publicKey, { prehash: false, lowS: false, format: "der" });
      } catch {
        return false; // malformed signature or public key
      }
    },
  };
}

/** One executed instruction, for step-through debugging and teaching. */
export interface ScriptStep {
  /** Index of the instruction within its script. */
  index: number;
  op: string;
  /** False if this instruction sat in an IF branch that was not taken. */
  executed: boolean;
  stackBefore: string[];
  stackAfter: string[];
}

const snapshot = (stack: Stack) => stack.map((item) => bytesToHex(item));
const bool = (v: boolean) => (v ? Uint8Array.of(1) : new Uint8Array());

const DISABLED = new Set<number>([
  OP.OP_CAT, OP.OP_SUBSTR, OP.OP_LEFT, OP.OP_RIGHT, OP.OP_INVERT, OP.OP_AND, OP.OP_OR, OP.OP_XOR,
  OP.OP_2MUL, OP.OP_2DIV, OP.OP_MUL, OP.OP_DIV, OP.OP_MOD, OP.OP_LSHIFT, OP.OP_RSHIFT,
]);

/**
 * Runs one script against `stack`, mutating it. Throws ScriptError if the script
 * fails. Pass `steps` to record a trace.
 *
 * This is the consensus rules for legacy scripts, minus a few not-yet-built
 * opcodes, which fail loudly with "not implemented" rather than guessing.
 */
export function executeScript(
  script: Uint8Array,
  stack: Stack,
  checker: SignatureChecker,
  steps?: ScriptStep[],
): void {
  const ops = parseScript(script);
  const altStack: Stack = [];
  const branches: boolean[] = []; // one entry per open IF: is that branch running?
  let opCount = 0;
  let codeSeparatorEnd = 0; // byte offset where the signed script starts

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

  /** The script that signatures commit to: everything after the last OP_CODESEPARATOR. */
  const scriptCodeWithout = (signatures: Uint8Array[]): Uint8Array => {
    const kept = ops.filter((op) => op.offset >= codeSeparatorEnd && op.code !== OP.OP_CODESEPARATOR);
    // Legacy rule: any push of the signature itself is removed from the signed script.
    const sigPushes = signatures.map((s) => bytesToHex(pushData(s)));
    const bytes = kept
      .filter((op) => !sigPushes.includes(bytesToHex(script.slice(op.offset, op.offset + op.size))))
      .map((op) => script.slice(op.offset, op.offset + op.size));
    return concatBytes(...bytes);
  };

  ops.forEach((op, index) => {
    const executing = branches.every(Boolean);
    const before = steps ? snapshot(stack) : [];

    if (op.data && op.data.length > MAX_ELEMENT_SIZE) throw new ScriptError("push exceeds 520 bytes");
    if (op.code > OP.OP_16 && ++opCount > MAX_OPS) throw new ScriptError("too many operations");
    // These fail the whole script even when they are in a branch that is not taken.
    if (DISABLED.has(op.code)) throw new ScriptError(`${opcodeName(op.code)} is disabled`);
    if (op.code === OP.OP_VERIF || op.code === OP.OP_VERNOTIF) throw new ScriptError(`${opcodeName(op.code)} is invalid`);

    if (executing || (op.code >= OP.OP_IF && op.code <= OP.OP_ENDIF)) {
      step(op, executing);
    }

    if (stack.length + altStack.length > MAX_STACK_SIZE) throw new ScriptError("stack too large");
    if (steps) {
      steps.push({
        index,
        op: op.data && op.code !== OP.OP_0 ? `PUSH ${bytesToHex(op.data)}` : opcodeName(op.code),
        // IF/ELSE/ENDIF always run: they are how the interpreter tracks which branch is live.
        executed: executing || (op.code >= OP.OP_IF && op.code <= OP.OP_ENDIF),
        stackBefore: before,
        stackAfter: snapshot(stack),
      });
    }
  });

  if (branches.length > 0) throw new ScriptError("unbalanced OP_IF / OP_ENDIF");

  function step(op: ScriptOp, executing: boolean): void {
    const code = op.code;

    // --- flow control (runs even inside untaken branches, to track nesting) ---
    if (code === OP.OP_IF || code === OP.OP_NOTIF) {
      let value = false;
      if (executing) {
        value = castToBool(pop());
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
        return;

      case OP.OP_CHECKSIG:
      case OP.OP_CHECKSIGVERIFY: {
        const publicKey = pop();
        const signature = pop();
        const ok = checker.check(signature, publicKey, scriptCodeWithout([signature]));
        if (code === OP.OP_CHECKSIG) return push(bool(ok));
        if (!ok) throw new ScriptError("OP_CHECKSIGVERIFY failed");
        return;
      }

      case OP.OP_CHECKMULTISIG:
      case OP.OP_CHECKMULTISIGVERIFY: {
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

        // Historical bug: CHECKMULTISIG pops one extra item. It is ignored, and must exist.
        pop();

        // Signatures must appear in the same order as their keys. Both lists were
        // popped from the top, so walking them in step matches that order.
        const scriptCode = scriptCodeWithout(sigs);
        let sigIndex = 0;
        let keyIndex = 0;
        while (sigIndex < sigs.length && sigs.length - sigIndex <= keys.length - keyIndex) {
          if (checker.check(sigs[sigIndex]!, keys[keyIndex]!, scriptCode)) sigIndex++;
          keyIndex++;
        }
        const ok = sigIndex === sigs.length;
        if (code === OP.OP_CHECKMULTISIG) return push(bool(ok));
        if (!ok) throw new ScriptError("OP_CHECKMULTISIGVERIFY failed");
        return;
      }
    }

    throw new ScriptError(`${opcodeName(code)} is not implemented yet`);
  }
}

export interface SpendTrace {
  valid: boolean;
  error?: string;
  /** Steps of running scriptSig, then of running scriptPubKey on the resulting stack. */
  scriptSigSteps: ScriptStep[];
  scriptPubKeySteps: ScriptStep[];
  finalStack: string[];
}

/**
 * Checks that input `inputIndex` of `tx` correctly spends an output with the
 * given scriptPubKey. Legacy (pre-SegWit, non-P2SH) scripts only for now:
 * P2PK, P2PKH, bare multisig and anything else that is plain Script.
 */
export function verifyLegacySpend(tx: Transaction, inputIndex: number, prevScriptPubKey: Uint8Array): SpendTrace {
  const input = tx.inputs[inputIndex];
  const trace: SpendTrace = { valid: false, scriptSigSteps: [], scriptPubKeySteps: [], finalStack: [] };
  if (!input) {
    trace.error = "no such input";
    return trace;
  }

  const checker = legacySignatureChecker(tx, inputIndex);
  const stack: Stack = [];
  try {
    if (isP2SH(prevScriptPubKey)) throw new ScriptError("P2SH spends are not supported yet");
    if (isWitnessProgram(prevScriptPubKey)) throw new ScriptError("SegWit spends are not supported yet");

    executeScript(input.scriptSig, stack, checker, trace.scriptSigSteps);
    executeScript(prevScriptPubKey, stack, checker, trace.scriptPubKeySteps);

    const result = stack[stack.length - 1];
    if (!result || !castToBool(result)) throw new ScriptError("script finished with a false or empty stack");
    trace.valid = true;
  } catch (e) {
    trace.error = e instanceof Error ? e.message : String(e);
  }
  trace.finalStack = snapshot(stack);
  return trace;
}

function isP2SH(script: Uint8Array): boolean {
  return script.length === 23 && script[0] === OP.OP_HASH160 && script[1] === 0x14 && script[22] === OP.OP_EQUAL;
}

function isWitnessProgram(script: Uint8Array): boolean {
  if (script.length < 4 || script.length > 42) return false;
  const version = script[0]!;
  const isVersionOp = version === OP.OP_0 || (version >= OP.OP_1 && version <= OP.OP_16);
  return isVersionOp && script[1]! === script.length - 2;
}
