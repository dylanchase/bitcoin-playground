/**
 * Notable transactions in a block: big movers, batch payments, consolidations, messages and unusual scripts. Everything
 * here works from the block's own bytes, with no prevouts and no network, so a whole block is scanned in one pass.
 *
 * "Interesting" is a heuristic, not a verdict. Thresholds are named constants, chosen after scanning 20 real mainnet
 * blocks (981563 to 981582, December 2026, 89,462 transactions). What those blocks held is noted next to each one.
 *
 * Without the outputs being spent, an input's type is inferred from its witness and scriptSig. The rules below are the
 * usual ones (a Taproot script-path spend ends with a control block, a P2WSH spend ends with its witness script, a P2SH
 * spend ends with its redeem script), and each says where it could be fooled.
 */
import { classifyScript } from "./address";
import { blockHash, coinbaseHeight, type Block } from "./block";
import { bytesToHex } from "./bytes";
import { OP } from "./opcodes";
import { parseScript, type ScriptOp } from "./script";
import { isCoinbase, transactionSize, txid as txidOf, type Transaction, type TxInput } from "./transaction";

// ------------------------------------------------------------------ thresholds

/** 100 BTC out. In the 20 blocks: 222 transactions at or above this (about 11 a block), 22 above 1,000 BTC. */
export const BIG_MOVER_MIN_SATS = 100n * 100_000_000n;
/** Batch payments. In the 20 blocks: 177 had 50 or more outputs, 35 had 100 or more; the most was 375. */
export const MANY_OUTPUTS = 50;
/** Consolidations. In the 20 blocks: 162 had 100 or more inputs; the most was 1,469. */
export const MANY_INPUTS = 100;
/** Witness bytes in one transaction. In the 20 blocks: 23 at or above this, the largest 882 kB (mostly inscriptions). */
export const LARGE_WITNESS_BYTES = 100_000;
/** The default relay limit for an OP_RETURN script before Bitcoin Core 30 raised it. 83 of the 20 blocks' were larger. */
export const OLD_OP_RETURN_LIMIT = 83;
/** Wallets that fight "fee sniping" set nLockTime to the current height, sometimes up to 100 blocks lower. Ordinary. */
export const ANTI_FEE_SNIPING_WINDOW = 100;
/**
 * nLockTime heights below this were reached in January 2009 (the page says "Bitcoin's first weeks"; keep it under ~5,000), so the lock means nothing: the field is being used as a tag.
 * In the 20 blocks one pattern did this about 25 times a block (version 1, one input, two outputs, values 8 to 435).
 * Counted, not listed.
 */
export const LOCKTIME_TINY = 1000;
/** nLockTime values from here up are a date (unix seconds), below it a block height. A consensus constant. */
export const LOCKTIME_THRESHOLD = 500_000_000;
/** Multisig shapes common enough to count rather than list: 94% of the 3,030 multisig spends in the 20 blocks. */
export const COMMON_MULTISIG = new Set(["1-of-2", "2-of-2", "2-of-3"]);
/** How much of an OP_RETURN text to keep. The largest OP_RETURN in the 20 blocks was 38,859 bytes. */
export const MESSAGE_TEXT_MAX = 280;
/** Bytes of hex kept for a binary OP_RETURN preview. */
export const MESSAGE_HEX_PREVIEW = 32;

/** A big mover keeps the ids of at most this many distinct transactions it spends from, for an age lookup. */
export const SPENDS_KEPT = 5;

/** The pay-to-anchor output: witness version 1 with the 2-byte program 0x4e73. A fixed script anyone can spend. */
/** The envelope an inscription puts in a Taproot leaf: OP_FALSE OP_IF "ord". */
const INSCRIPTION_MARK = Uint8Array.of(0x00, 0x63, 0x03, 0x6f, 0x72, 0x64);
const RUNES_MARK = OP.OP_13;
const ANNEX_TAG = 0x50;

// ------------------------------------------------------------------ results

export type ScriptOddity =
  /** Multisig written straight into an output, with every public key on chain. */
  | { kind: "bare-multisig"; output: number; m: number; n: number }
  /** A spend of a multisig hidden behind a hash, shown only now. Only shapes outside COMMON_MULTISIG become findings. */
  | { kind: "multisig"; input: number; wrapper: MultisigWrapper; m: number; n: number }
  /** A Taproot spend that reveals one of the hidden scripts (not an inscription; those are counted). */
  | { kind: "taproot-script"; input: number; depth: number; scriptSize: number; inscription: boolean }
  /** A spend whose script checks a time lock. */
  | { kind: "timelock"; input: number; op: "CLTV" | "CSV"; where: ScriptWrapper }
  /** An output script that fits none of the standard templates. */
  | { kind: "nonstandard-output"; output: number; size: number }
  /** A nLockTime that is a date, or a height well before the block. `enforced` is false when every input's sequence is final, which switches it off. */
  | { kind: "locktime"; lockTime: number; meaning: "date" | "old-height"; enforced: boolean }
  | { kind: "large-witness"; bytes: number };

export type MultisigWrapper = "p2sh" | "p2wsh" | "p2sh-p2wsh";
export type ScriptWrapper = MultisigWrapper | "tapscript";

interface FindingBase {
  txid: string;
  /** Position in the block (the coinbase is 0). */
  position: number;
  inputs: number;
  outputs: number;
  /** Total of all outputs. Change cannot be told from payment, so this is "up to". */
  outputValue: bigint;
  vsize: number;
  /** For sorting within a kind: bigger is more notable. */
  score: number;
}

export type Finding =
  | (FindingBase & { kind: "big-mover"; /** Transactions this one spends from (deduplicated, at most SPENDS_KEPT): for an age lookup. */ spends: string[] })
  | (FindingBase & { kind: "many-outputs" })
  | (FindingBase & { kind: "many-inputs" })
  | (FindingBase & { kind: "message"; output: number; message: OpReturnMessage })
  | (FindingBase & { kind: "script"; oddity: ScriptOddity });

export type FindingKind = Finding["kind"];

/** What a block held that is counted rather than listed, because there is too much of it. */
export interface BlockCounts {
  transactions: number;
  /** Transactions with at least one OP_RETURN output. */
  opReturn: number;
  /** ...of which use the Runes protocol (OP_RETURN OP_13). */
  runes: number;
  /** Transactions that reveal an inscription. */
  inscriptions: number;
  /** Multisig spends by shape, such as "p2wsh 2-of-3": one per input. */
  multisig: Record<string, number>;
  /** Transactions with a script that uses each time lock. */
  cltv: number;
  csv: number;
  /** Non-zero nLockTime that is just anti-fee-sniping. */
  antiFeeSniping: number;
  /** nLockTime below LOCKTIME_TINY: a lock long since passed, used as a tag. */
  tinyLockTime: number;
  /** Transactions with a pay-to-anchor output: a tiny output anyone can spend, so a later child can pay the fee. Counted, not listed. */
  anchors: number;
  /**
   * Version 3 ("TRUC") transactions, with stricter relay rules that make fee bumping reliable. Counted, not listed: they
   * went from 34 in six blocks to 2,707 in six blocks on the same day in December 2026.
   */
  v3: number;
}

export interface BlockScan {
  hash: string;
  height: number | null;
  time: number;
  findings: Finding[];
  counts: BlockCounts;
}

// ------------------------------------------------------------------ OP_RETURN

export interface OpReturnMessage {
  /** Size of the whole output script, OP_RETURN included. */
  size: number;
  /** The data, decoded, if it is readable text (cut at MESSAGE_TEXT_MAX). */
  text: string | null;
  truncated: boolean;
  /** The first bytes of the data, as hex. */
  hexPreview: string;
  /** How many ordinary words the text has: protocol memos score 0, a sentence scores high. */
  words: number;
  runes: boolean;
}

/** The bytes an OP_RETURN carries: its pushes joined together, or everything after OP_RETURN if it is not all pushes. */
export function opReturnPayload(script: Uint8Array): Uint8Array {
  const rest = script.slice(1);
  try {
    const ops = parseScript(rest);
    // Pushes and small-number opcodes (Runes starts with OP_13), the same rule the classifier uses for nulldata.
    if (ops.every((op) => op.code <= OP.OP_16)) {
      const parts = ops.map((op) => op.data ?? new Uint8Array());
      const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) out.set(p, (at += p.length) - p.length);
      return out;
    }
  } catch {
    /* a push that runs off the end: show the raw bytes */
  }
  return rest;
}

/** The bytes as text if they are valid UTF-8 and nearly all printable (letters, digits, punctuation, symbols, spaces). */
export function printableText(bytes: Uint8Array): string | null {
  if (bytes.length === 0) return null;
  let s: string;
  try {
    s = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  const chars = [...s];
  const ok = chars.filter((c) => /[\p{L}\p{N}\p{P}\p{S}\p{Zs}\n]/u.test(c)).length;
  return ok / chars.length >= 0.9 ? s : null;
}

/** Ordinary words: three or more letters, perhaps followed by punctuation. "Merry Xmas 2026" has 2; "=:ETH.USDC:0x74…" has 0. */
export function wordCount(text: string): number {
  return text.split(/\s+/).filter((w) => /^["'(]?\p{L}{3,}[.,!?:;'")]*$/u.test(w)).length;
}

export function readOpReturn(script: Uint8Array): OpReturnMessage {
  const data = opReturnPayload(script);
  const full = printableText(data);
  const chars = full ? [...full] : [];
  return {
    size: script.length,
    text: full ? chars.slice(0, MESSAGE_TEXT_MAX).join("") : null,
    truncated: chars.length > MESSAGE_TEXT_MAX,
    hexPreview: bytesToHex(data.slice(0, MESSAGE_HEX_PREVIEW)),
    words: full ? wordCount(full) : 0,
    runes: script[1] === RUNES_MARK,
  };
}

// ------------------------------------------------------------------ inputs

export interface TaprootScriptSpend {
  script: Uint8Array;
  /** How many sibling hashes the control block carries. */
  depth: number;
}

/**
 * A Taproot script-path spend, recognised from the witness alone: after dropping an annex (a last item starting 0x50),
 * at least two items remain and the last is a control block (33 + 32k bytes, first byte 0xc0 or 0xc1). The script is the
 * item before it. Could be fooled only by a P2WSH script of exactly that length starting with an unassigned opcode.
 */
export function taprootScriptSpend(input: TxInput): TaprootScriptSpend | null {
  if (input.scriptSig.length !== 0) return null;
  let stack = input.witness;
  if (stack.length >= 2 && stack[stack.length - 1]![0] === ANNEX_TAG) stack = stack.slice(0, -1);
  if (stack.length < 2) return null;
  const control = stack[stack.length - 1]!;
  if ((control[0]! & 0xfe) !== 0xc0 || control.length < 33 || (control.length - 33) % 32 !== 0 || control.length > 33 + 32 * 128) return null;
  return { script: stack[stack.length - 2]!, depth: (control.length - 33) / 32 };
}

const isPubKey = (b: Uint8Array) => (b.length === 33 && (b[0] === 2 || b[0] === 3)) || (b.length === 65 && b[0] === 4);
const tryParse = (script: Uint8Array): ScriptOp[] | null => {
  try {
    return parseScript(script);
  } catch {
    return null;
  }
};
const isPush = (op: ScriptOp) => op.code <= OP.OP_16 && op.code !== OP.OP_RESERVED;

/**
 * The script an input reveals: a P2WSH witness script (last witness item), or a P2SH redeem script (last push of an
 * all-push scriptSig with at least two pushes). Public keys are skipped (P2WPKH, P2PKH and nested P2WPKH end with one).
 * Taproot is handled by taprootScriptSpend, not here.
 */
export function revealedScript(input: TxInput): { script: Uint8Array; wrapper: MultisigWrapper } | null {
  const w = input.witness;
  if (w.length >= 2) {
    const last = w[w.length - 1]!;
    if (last[0] === ANNEX_TAG || isPubKey(last) || last.length === 0) return null; // Taproot annex, or P2WPKH
    if (taprootScriptSpend(input)) return null;
    if (input.scriptSig.length === 0) return { script: last, wrapper: "p2wsh" };
    // Nested P2WSH: the scriptSig is a single push of OP_0 <32 bytes>.
    if (input.scriptSig.length === 35 && input.scriptSig[0] === 0x22 && input.scriptSig[1] === 0x00 && input.scriptSig[2] === 0x20) {
      return { script: last, wrapper: "p2sh-p2wsh" };
    }
    return null;
  }
  if (w.length === 0 && input.scriptSig.length > 0) {
    const ops = tryParse(input.scriptSig);
    if (!ops || ops.length < 2 || !ops.every(isPush)) return null;
    const last = ops[ops.length - 1]!.data;
    if (!last || last.length === 0 || isPubKey(last)) return null;
    return { script: last, wrapper: "p2sh" };
  }
  return null;
}

const CHECKSIGS = new Set<number>([OP.OP_CHECKSIG, OP.OP_CHECKSIGVERIFY, OP.OP_CHECKMULTISIG, OP.OP_CHECKMULTISIGVERIFY, OP.OP_CHECKSIGADD]);

/**
 * Which time locks a revealed script uses. To avoid reading random bytes as opcodes, the script must parse and also check
 * a signature (every real time-locked script does).
 */
export function timelocksIn(script: Uint8Array): { cltv: boolean; csv: boolean } {
  const ops = tryParse(script);
  if (!ops || !ops.some((op) => CHECKSIGS.has(op.code))) return { cltv: false, csv: false };
  return { cltv: ops.some((op) => op.code === OP.OP_CHECKLOCKTIMEVERIFY), csv: ops.some((op) => op.code === OP.OP_CHECKSEQUENCEVERIFY) };
}

// ------------------------------------------------------------------ one transaction

export const emptyCounts = (): BlockCounts => ({ transactions: 0, opReturn: 0, runes: 0, inscriptions: 0, multisig: {}, cltv: 0, csv: 0, antiFeeSniping: 0, tinyLockTime: 0, anchors: 0, v3: 0 });

/** Adds up the counts of several blocks. */
export function mergeCounts(all: BlockCounts[]): BlockCounts {
  const total = emptyCounts();
  for (const c of all) {
    for (const key of Object.keys(total) as (keyof BlockCounts)[]) {
      if (key !== "multisig") total[key] += c[key];
    }
    for (const [shape, count] of Object.entries(c.multisig)) total.multisig[shape] = (total.multisig[shape] ?? 0) + count;
  }
  return total;
}

/** A finding without the facts every finding shares, which are only worked out (txid, size) when there is something to report. */
type Detail = { [K in FindingKind]: Omit<Extract<Finding, { kind: K }>, Exclude<keyof FindingBase, "score">> }[FindingKind];

function contains(haystack: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}
const isPayToAnchor = (s: Uint8Array) => s.length === 4 && s[0] === 0x51 && s[1] === 0x02 && s[2] === 0x4e && s[3] === 0x73;

/**
 * Everything notable about one (non-coinbase) transaction, given the height of the block it is in. Adds to `counts` what
 * is counted rather than listed.
 */
export function scanTransaction(tx: Transaction, height: number | null, position = 0, counts: BlockCounts = emptyCounts()): Finding[] {
  if (isCoinbase(tx)) return [];
  counts.transactions++;
  const outputValue = tx.outputs.reduce((n, o) => n + o.value, 0n);
  const found: Detail[] = [];
  const script = (oddity: ScriptOddity, score: number) => found.push({ kind: "script", oddity, score });

  if (outputValue >= BIG_MOVER_MIN_SATS) {
    const spends = [...new Set(tx.inputs.map((i) => i.prevTxid))].slice(0, SPENDS_KEPT);
    found.push({ kind: "big-mover", spends, score: Number(outputValue) / 1e8 });
  }
  if (tx.outputs.length >= MANY_OUTPUTS) found.push({ kind: "many-outputs", score: tx.outputs.length });
  if (tx.inputs.length >= MANY_INPUTS) found.push({ kind: "many-inputs", score: tx.inputs.length });

  // Outputs.
  let opReturn = false;
  let runes = false;
  let anchor = false;
  let bare = false;
  let nonstandard = false;
  tx.outputs.forEach((o, i) => {
    const s = o.scriptPubKey;
    if (s[0] === OP.OP_RETURN) {
      opReturn = true;
      if (s[1] === RUNES_MARK) {
        runes = true; // over half of all transactions: counted, and not even decoded
        return;
      }
      const message = readOpReturn(s);
      if (message.text !== null || message.size > OLD_OP_RETURN_LIMIT) {
        // Readable text first, the most word-like first; then the largest binary data.
        found.push({ kind: "message", output: i, message, score: message.text !== null ? 1_000_000 + message.words * 1000 + Math.min(999, message.size) : message.size });
      }
      return;
    }
    if (isPayToAnchor(s)) {
      anchor = true; // counted only: 2,668 in six blocks on the day this was written
      return;
    }
    const c = classifyScript(s);
    if (c.type === "multisig" && !bare) {
      bare = true;
      script({ kind: "bare-multisig", output: i, m: c.required!, n: c.total! }, c.total!);
    }
    if (c.type === "nonstandard" && !nonstandard) {
      nonstandard = true;
      script({ kind: "nonstandard-output", output: i, size: s.length }, s.length);
    }
  });
  if (opReturn) counts.opReturn++;
  if (runes) counts.runes++;
  if (anchor) counts.anchors++;

  // Inputs.
  let witnessBytes = 0;
  let tapListed = false;
  let inscription = false;
  const lockListed = { CLTV: false, CSV: false };
  const timelocks = (scriptBytes: Uint8Array, where: ScriptWrapper, i: number) => {
    const locks = timelocksIn(scriptBytes);
    for (const op of ["CLTV", "CSV"] as const) {
      if (!(op === "CLTV" ? locks.cltv : locks.csv) || lockListed[op]) continue;
      lockListed[op] = true;
      script({ kind: "timelock", input: i, op, where }, 1);
    }
  };
  const shapesListed = new Set<string>();
  tx.inputs.forEach((input, i) => {
    for (const item of input.witness) witnessBytes += item.length;
    const tap = taprootScriptSpend(input);
    if (tap) {
      const isInscription = contains(tap.script, INSCRIPTION_MARK);
      inscription ||= isInscription;
      if (!isInscription && !tapListed) {
        tapListed = true;
        script({ kind: "taproot-script", input: i, depth: tap.depth, scriptSize: tap.script.length, inscription: false }, tap.script.length);
      }
      timelocks(tap.script, "tapscript", i);
      return;
    }
    const revealed = revealedScript(input);
    if (!revealed) return;
    const c = classifyScript(revealed.script);
    if (c.type === "multisig") {
      const shape = `${c.required}-of-${c.total}`;
      const key = `${revealed.wrapper} ${shape}`;
      counts.multisig[key] = (counts.multisig[key] ?? 0) + 1;
      if (!COMMON_MULTISIG.has(shape) && !shapesListed.has(key)) {
        shapesListed.add(key);
        script({ kind: "multisig", input: i, wrapper: revealed.wrapper, m: c.required!, n: c.total! }, c.total! * 10 + c.required!);
      }
      return;
    }
    timelocks(revealed.script, revealed.wrapper, i);
  });
  if (inscription) counts.inscriptions++;
  if (lockListed.CLTV) counts.cltv++;
  if (lockListed.CSV) counts.csv++;
  if (witnessBytes >= LARGE_WITNESS_BYTES) script({ kind: "large-witness", bytes: witnessBytes }, witnessBytes);

  // The transaction as a whole.
  if (tx.version === 3) counts.v3++;
  const lock = lockTimeKind(tx.lockTime, height);
  if (lock === "anti-fee-sniping") counts.antiFeeSniping++;
  else if (lock === "old-height" && tx.lockTime < LOCKTIME_TINY) counts.tinyLockTime++;
  else if (lock) {
    const enforced = tx.inputs.some((i) => i.sequence !== 0xffffffff);
    script({ kind: "locktime", lockTime: tx.lockTime, meaning: lock, enforced }, lock === "date" ? 1 : (height ?? 0) - tx.lockTime);
  }
  if (found.length === 0) return [];
  const base = { txid: txidOf(tx), position, inputs: tx.inputs.length, outputs: tx.outputs.length, outputValue, vsize: transactionSize(tx).vsize };
  return found.map((detail) => ({ ...base, ...detail }) as Finding);
}

/**
 * What a non-zero nLockTime most likely is. Just below the block's height is anti-fee-sniping (ordinary). A date, or a
 * height well before the block, is unusual. Null when it is zero (no lock), or when the height is unknown and it is a height.
 */
export function lockTimeKind(lockTime: number, height: number | null): "date" | "old-height" | "anti-fee-sniping" | null {
  if (lockTime === 0) return null;
  if (lockTime >= LOCKTIME_THRESHOLD) return "date";
  if (height === null) return null;
  return lockTime >= height - ANTI_FEE_SNIPING_WINDOW ? "anti-fee-sniping" : "old-height";
}

// ------------------------------------------------------------------ the whole block

/** Scans every transaction in a block. One pass, no network: cache the result by block hash, since blocks never change. */
export function scanBlock(block: Block, height?: number): BlockScan {
  const h = height ?? (block.transactions[0] ? coinbaseHeight(block.transactions[0]) : null);
  const counts = emptyCounts();
  const findings = block.transactions.flatMap((tx, i) => scanTransaction(tx, h, i, counts));
  return { hash: blockHash(block.header), height: h, time: block.header.time, findings, counts };
}
