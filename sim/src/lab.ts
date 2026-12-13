import {
  encodeScriptNum,
  pushData,
  rawPush,
  scriptFromAsm,
  verifySpend,
  type SpendTrace,
  type Transaction,
} from "@playground/engine";
import { signLegacyInput } from "./sign";
import { isTestKeyName, testKey } from "./testKeys";

/** Everything the script lab lets you change. */
export interface LabInput {
  /** The unlocking script, written as text. */
  scriptSig: string;
  /** The locking script, written as text. */
  scriptPubKey: string;
  /** Transaction version. Relative timelocks (OP_CHECKSEQUENCEVERIFY) need 2. */
  version: number;
  /** Absolute locktime: the transaction cannot be mined before this block height or time. */
  lockTime: number;
  /** The input's sequence number. */
  sequence: number;
}

export type LabResult =
  | { ok: true; trace: SpendTrace; scriptSig: Uint8Array; scriptPubKey: Uint8Array }
  | { ok: false; where: "scriptSig" | "scriptPubKey" | "settings"; error: string };

class LabError extends Error {}

const LAB_VALUE = 100_000n;
const UINT32_MAX = 0xffffffff;

/** Splits on whitespace, keeping quoted strings together. */
function tokenize(text: string): string[] {
  return text.match(/'[^']*'|"[^"]*"|\S+/g) ?? [];
}

type SignatureResolver = (name: Parameters<typeof testKey>[0]) => Uint8Array;

/**
 * Turns lab text into script bytes. Besides plain opcodes (OP_DUP) and hex data, it understands:
 *
 *   <alice.pub>  alice's public key        <alice.pkh>  the hash of it (as in an address)
 *   <alice.sig>  alice's signature over this very transaction (unlocking script only)
 *   #500         the number 500 (#-5 for negatives)
 *   'text'       the bytes of some text, e.g. 'secret'
 */
function assemble(text: string, signer: SignatureResolver | null): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const token of tokenize(text)) {
    const key = /^<(\w+)\.(pub|pkh|sig)>$/.exec(token);
    if (key) {
      const [, name, kind] = key as unknown as [string, string, "pub" | "pkh" | "sig"];
      if (!isTestKeyName(name)) throw new LabError(`there is no test key called "${name}"`);
      if (kind === "pub") parts.push(rawPush(testKey(name).publicKey));
      else if (kind === "pkh") parts.push(rawPush(testKey(name).publicKeyHash));
      else if (!signer) throw new LabError(`${token}: signatures go in the unlocking script, not the locking script`);
      else parts.push(rawPush(signer(name)));
      continue;
    }

    const number = /^#(-?\d+)$/.exec(token);
    if (number) {
      const n = Number(number[1]);
      if (!Number.isSafeInteger(n)) throw new LabError(`${token}: that number is too large`);
      parts.push(pushData(encodeScriptNum(n)));
      continue;
    }

    if (/^(['"]).*\1$/.test(token)) {
      parts.push(rawPush(new TextEncoder().encode(token.slice(1, -1))));
      continue;
    }

    const upper = token.toUpperCase();
    const aliased = upper === "OP_TRUE" ? "OP_1" : upper === "OP_FALSE" ? "OP_0" : upper.startsWith("OP_") ? upper : token;
    try {
      parts.push(scriptFromAsm(aliased));
    } catch {
      const hint = /^-?\d+$/.test(token) ? ` Write numbers as #${token} or OP_${token}.` : "";
      throw new LabError(`I don't know "${token}".${hint}`);
    }
  }
  return parts.reduce((all, p) => {
    const out = new Uint8Array(all.length + p.length);
    out.set(all);
    out.set(p, all.length);
    return out;
  }, new Uint8Array());
}

/**
 * Runs an unlocking script against a locking script inside a pretend transaction, and
 * returns the step-by-step trace. Signatures are real: `<alice.sig>` is a genuine ECDSA
 * signature over this transaction, so changing the locktime or sequence re-signs it.
 */
export function runLab(input: LabInput): LabResult {
  const inRange = (n: number) => Number.isInteger(n) && n >= 0 && n <= UINT32_MAX;
  if (!Number.isInteger(input.version) || input.version < 0 || input.version > UINT32_MAX) {
    return { ok: false, where: "settings", error: "The version must be a whole number from 0 to 4294967295." };
  }
  if (!inRange(input.lockTime)) {
    return { ok: false, where: "settings", error: "The locktime must be a whole number from 0 to 4294967295." };
  }
  if (!inRange(input.sequence)) {
    return { ok: false, where: "settings", error: "The sequence must be a whole number from 0 to 4294967295." };
  }

  let lock: Uint8Array;
  try {
    lock = assemble(input.scriptPubKey, null);
  } catch (e) {
    return { ok: false, where: "scriptPubKey", error: (e as Error).message };
  }

  const unsigned: Transaction = {
    version: input.version | 0, // the wire format stores a signed 32-bit number
    inputs: [{ prevTxid: "ab".repeat(32), vout: 0, scriptSig: new Uint8Array(), sequence: input.sequence, witness: [] }],
    outputs: [{ value: LAB_VALUE - 1_000n, scriptPubKey: scriptFromAsm("OP_RETURN") }],
    lockTime: input.lockTime,
  };

  let unlock: Uint8Array;
  try {
    // A signature covers the transaction but not the scriptSig, so signing the unsigned copy is exact.
    unlock = assemble(input.scriptSig, (name) => signLegacyInput(unsigned, 0, lock, testKey(name).secretKey));
  } catch (e) {
    return { ok: false, where: "scriptSig", error: (e as Error).message };
  }

  const tx: Transaction = { ...unsigned, inputs: [{ ...unsigned.inputs[0]!, scriptSig: unlock }] };
  const trace = verifySpend(tx, 0, { scriptPubKey: lock, value: LAB_VALUE });
  return { ok: true, trace, scriptSig: unlock, scriptPubKey: lock };
}
