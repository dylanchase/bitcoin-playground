import { bytesToHex, concatBytes, hexToBytes } from "./bytes";
import { OP, opcodeName } from "./opcodes";

export class ScriptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScriptError";
  }
}

/** The engine does not implement this yet. The spend may well be valid; we just cannot check it. */
export class NotImplementedError extends ScriptError {
  constructor(message: string) {
    super(message);
    this.name = "NotImplementedError";
  }
}

/** One instruction: either an opcode, or a push of some data. */
export interface ScriptOp {
  /** The opcode byte (for pushes, the push opcode: 0x01..0x4e, or 0x00 for OP_0). */
  code: number;
  /** The pushed bytes, for push instructions. */
  data?: Uint8Array;
  /** Byte position of this instruction within the script. */
  offset: number;
  /** How many bytes this instruction occupies. */
  size: number;
}

/** Splits a script into instructions. Throws on a push that runs past the end. */
export function parseScript(script: Uint8Array): ScriptOp[] {
  const { ops, error } = parseScriptPrefix(script);
  if (error) throw error;
  return ops;
}

/**
 * Like `parseScript`, but never throws: gives every instruction before the first push that runs past the end of the
 * script, and that push's error, or null if the whole script could be read. For rules that count what is there, such
 * as the signature operation limit, and for scripts that may be arbitrary bytes, such as a coinbase's.
 */
export function parseScriptPrefix(script: Uint8Array): { ops: ScriptOp[]; error: ScriptError | null } {
  const ops: ScriptOp[] = [];
  let pos = 0;
  while (pos < script.length) {
    const offset = pos;
    const code = script[pos++]!;
    let dataLength = -1;

    if (code >= 0x01 && code <= 0x4b) {
      dataLength = code;
    } else if (code >= OP.OP_PUSHDATA1 && code <= OP.OP_PUSHDATA4) {
      const width = code === OP.OP_PUSHDATA1 ? 1 : code === OP.OP_PUSHDATA2 ? 2 : 4;
      if (pos + width > script.length) return { ops, error: new ScriptError("push length runs past end of script") };
      dataLength = readLength(script, pos, width);
      pos += width;
    }

    if (dataLength < 0) {
      ops.push({ code, offset, size: 1 });
      continue;
    }
    if (pos + dataLength > script.length) return { ops, error: new ScriptError("push runs past end of script") };
    ops.push({ code, data: script.slice(pos, pos + dataLength), offset, size: pos + dataLength - offset });
    pos += dataLength;
  }
  return { ops, error: null };
}

function readLength(script: Uint8Array, pos: number, width: number): number {
  let n = 0;
  for (let i = width - 1; i >= 0; i--) n = n * 256 + script[pos + i]!;
  return n;
}

/** Human-readable form, like Bitcoin Core's "asm": OP_DUP OP_HASH160 <20 bytes> ... */
export function scriptToAsm(script: Uint8Array): string {
  try {
    return parseScript(script).map(opToAsm).join(" ");
  } catch (e) {
    // Show what we can, then flag the broken tail.
    const message = e instanceof Error ? e.message : String(e);
    return `${bytesToHex(script)} [error: ${message}]`;
  }
}

export function opToAsm(op: ScriptOp): string {
  if (op.code === OP.OP_0) return "OP_0";
  if (op.data) return bytesToHex(op.data) || "OP_0";
  return opcodeName(op.code);
}

/** A push instruction for `data` with the smallest length prefix, never substituting OP_N. */
export function rawPush(data: Uint8Array): Uint8Array {
  const n = data.length;
  if (n <= 0x4b) return concatBytes(Uint8Array.of(n), data);
  if (n <= 0xff) return concatBytes(Uint8Array.of(OP.OP_PUSHDATA1, n), data);
  if (n <= 0xffff) return concatBytes(Uint8Array.of(OP.OP_PUSHDATA2, n & 0xff, n >> 8), data);
  return concatBytes(
    Uint8Array.of(OP.OP_PUSHDATA4, n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff),
    data,
  );
}

/**
 * The shortest way to push `data`. Bitcoin requires pushes to be minimal in
 * most contexts, so a builder should produce this form.
 */
export function pushData(data: Uint8Array): Uint8Array {
  const n = data.length;
  if (n === 0) return Uint8Array.of(OP.OP_0);
  if (n === 1 && data[0]! >= 1 && data[0]! <= 16) return Uint8Array.of(OP.OP_1 + data[0]! - 1);
  if (n === 1 && data[0] === 0x81) return Uint8Array.of(OP.OP_1NEGATE);
  return rawPush(data);
}

/**
 * Assembles text like "OP_DUP OP_HASH160 89abcdef... OP_EQUALVERIFY OP_CHECKSIG".
 * Opcodes are written by name; anything else must be hex and becomes a data push.
 */
export function scriptFromAsm(asm: string): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const token of asm.trim().split(/\s+/).filter(Boolean)) {
    if (Object.prototype.hasOwnProperty.call(OP, token)) {
      parts.push(Uint8Array.of(OP[token as keyof typeof OP]));
    } else if (/^([0-9a-fA-F]{2})+$/.test(token)) {
      parts.push(rawPush(hexToBytes(token)));
    } else {
      throw new ScriptError(`unknown token "${token}"`);
    }
  }
  return concatBytes(...parts);
}

/**
 * Script numbers: little-endian, sign-magnitude. The sign lives in the top bit
 * of the last byte, and zero is the empty array.
 */
export function decodeScriptNum(bytes: Uint8Array, maxLength = 4): number {
  if (bytes.length > maxLength) throw new ScriptError("script number overflow");
  if (bytes.length === 0) return 0;
  // Consensus accepts non-minimal encodings (e.g. 0x0100 for 1); only relay policy rejects them.
  const last = bytes[bytes.length - 1]!;
  let n = 0;
  for (let i = bytes.length - 1; i >= 0; i--) n = n * 256 + (i === bytes.length - 1 ? last & 0x7f : bytes[i]!);
  return last & 0x80 ? -n : n;
}

export function encodeScriptNum(value: number): Uint8Array {
  if (value === 0) return new Uint8Array();
  const negative = value < 0;
  let abs = Math.abs(value);
  const out: number[] = [];
  while (abs > 0) {
    out.push(abs % 256);
    abs = Math.floor(abs / 256);
  }
  if (out[out.length - 1]! & 0x80) out.push(negative ? 0x80 : 0x00);
  else if (negative) out[out.length - 1]! |= 0x80;
  return Uint8Array.from(out);
}

/** Script truthiness: any non-zero byte, except "negative zero" (0x80 as the last byte). */
export function castToBool(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 0) return !(i === bytes.length - 1 && bytes[i] === 0x80);
  }
  return false;
}
