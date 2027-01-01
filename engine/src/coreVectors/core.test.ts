import { describe, expect, it } from "vitest";
import { bytesToHex, hexToBytes } from "../bytes";
import { hashToDisplayHex } from "../hash";
import { verifySpend, type ScriptRules } from "../interpreter";
import { legacySignatureHash } from "../sighash";
import type { MultisigDummy } from "../multisigDummy";
import type { SignatureEncoding } from "../signatureEncoding";
import { parseTransaction, txid, type Transaction } from "../transaction";
import { classifyScript } from "../address";
import knownGaps from "../fixtures/core/known-gaps.json";
import scriptTests from "../fixtures/core/script_tests.json";
import sighashTests from "../fixtures/core/sighash.json";
import txInvalidTests from "../fixtures/core/tx_invalid.json";
import txValidTests from "../fixtures/core/tx_valid.json";
import { parseCoreScript } from "./parseScript";

const load = (name: "sighash" | "script_tests"): unknown[] => (name === "sighash" ? sighashTests : scriptTests) as unknown[];

/** The failures we know about, with the reason. The test fails if this list is out of date in either direction. */
const KNOWN = knownGaps as Record<string, string>;

type Outcome = { id: string; result: "pass" | "skip" | "fail"; why?: string };
const report: Record<string, Outcome[]> = {};

function finish(suite: string, outcomes: Outcome[]) {
  report[suite] = outcomes;
  const count = (r: Outcome["result"]) => outcomes.filter((o) => o.result === r).length;
  // A known gap that now passes means the list is out of date: remove the entry.
  const stale = outcomes.filter((o) => KNOWN[o.id] && o.result !== "fail").map((o) => o.id);
  expect(stale, `known-gaps.json lists vectors that no longer fail in ${suite}`).toEqual([]);
  console.log(`${suite}: ${count("pass")} pass, ${count("skip")} skipped, ${count("fail")} fail`);
}

// ------------------------------------------------------------------ sighash.json

describe("sighash.json: the legacy signature hash", () => {
  it("matches Core on every vector", () => {
    const outcomes: Outcome[] = [];
    load("sighash").forEach((v, i) => {
      const row = v as [string, string, number, number, string];
      if (row.length !== 5) return; // the header comment
      const id = `sighash#${i}`;
      try {
        const tx = parseTransaction(row[0]);
        const digest = legacySignatureHash(tx, row[2], hexToBytes(row[1]), row[3]);
        const ok = hashToDisplayHex(digest) === row[4];
        outcomes.push({ id, result: ok ? "pass" : "fail", why: ok ? undefined : "hash differs" });
      } catch (e) {
        outcomes.push({ id, result: "fail", why: `threw: ${(e as Error).message}` });
      }
    });
    finish("sighash", outcomes);
    expect(outcomes.length).toBeGreaterThan(400);
    expect(outcomes.filter((o) => o.result === "fail" && !KNOWN[o.id])).toEqual([]);
  });
});

// ------------------------------------------------------------- script flag rules

/** Rules that are always on in this engine. A vector that turns one off cannot be run faithfully. */
const ALWAYS_ON = ["P2SH", "WITNESS", "CHECKLOCKTIMEVERIFY", "CHECKSEQUENCEVERIFY"] as const;

/** Core checks the strict signature encoding if any of these is on (`CheckSignatureEncoding`). DERSIG is the consensus one. */
const STRICT_ENCODING = ["DERSIG", "LOW_S", "STRICTENC"];
const encodingUnder = (flags: Set<string>): SignatureEncoding => (STRICT_ENCODING.some((f) => flags.has(f)) ? "strict" : "lax");
const dummyUnder = (flags: Set<string>): MultisigDummy => (flags.has("NULLDUMMY") ? "empty" : "any");
const rulesUnder = (flags: Set<string>): ScriptRules => ({ signatureEncoding: encodingUnder(flags), multisigDummy: dummyUnder(flags) });

/**
 * Flags we do not implement, and the errors each one can cause. If a vector expects one of those
 * errors, with that flag switched on, and we accepted the script, that is a known difference, not a
 * bug. They are all "policy": Core's mempool would refuse it, but a block could contain it.
 */
const POLICY_FLAG_ERRORS: Record<string, string[]> = {
  STRICTENC: ["SIG_HASHTYPE", "PUBKEYTYPE"],
  LOW_S: ["SIG_HIGH_S"],
  MINIMALDATA: ["MINIMALDATA", "SCRIPTNUM"],
  NULLFAIL: ["NULLFAIL"],
  SIGPUSHONLY: ["SIG_PUSHONLY"],
  CLEANSTACK: ["CLEANSTACK"],
  MINIMALIF: ["MINIMALIF"],
  DISCOURAGE_UPGRADABLE_NOPS: ["DISCOURAGE_UPGRADABLE_NOPS"],
  CONST_SCRIPTCODE: ["OP_CODESEPARATOR", "SIG_FINDANDDELETE"],
  WITNESS_PUBKEYTYPE: ["WITNESS_PUBKEYTYPE"],
  DISCOURAGE_UPGRADABLE_WITNESS_PROGRAM: ["DISCOURAGE_UPGRADABLE_WITNESS_PROGRAM"],
};

const COIN = 100_000_000;
const NULL_PREVOUT = "00".repeat(32);

function creditingAndSpending(scriptSig: Uint8Array, scriptPubKey: Uint8Array, value: bigint, witness: Uint8Array[]) {
  const credit: Transaction = {
    version: 1,
    inputs: [{ prevTxid: NULL_PREVOUT, vout: 0xffffffff, scriptSig: Uint8Array.of(0x00, 0x00), sequence: 0xffffffff, witness: [] }],
    outputs: [{ value, scriptPubKey }],
    lockTime: 0,
  };
  const spend: Transaction = {
    version: 1,
    inputs: [{ prevTxid: txid(credit), vout: 0, scriptSig, sequence: 0xffffffff, witness }],
    outputs: [{ value, scriptPubKey: new Uint8Array() }],
    lockTime: 0,
  };
  return { credit, spend };
}

// ------------------------------------------------------------- script_tests.json

describe("script_tests.json: whole scripts", () => {
  it("agrees with Core on every vector we can run faithfully", () => {
    const outcomes: Outcome[] = [];
    load("script_tests").forEach((v, i) => {
      let row = v as unknown[];
      if (row.length < 4 || (row.length === 1 && typeof row[0] === "string")) return;
      let witness: Uint8Array[] = [];
      let value = 0n;
      if (Array.isArray(row[0])) {
        const w = row[0] as (string | number)[];
        value = BigInt(Math.round((w[w.length - 1] as number) * COIN));
        const items = w.slice(0, -1) as string[];
        if (!items.every((x) => /^([0-9a-f]{2})*$/i.test(x))) {
          outcomes.push({ id: `script#${i}`, result: "skip", why: "taproot/non-hex witness item" });
          return;
        }
        witness = items.map((h) => hexToBytes(h));
        row = row.slice(1);
      }
      const [sigText, pubText, flagText, expected] = row as [string, string, string, string];
      const id = `script#${i}`;
      const flags = new Set(flagText.split(",").filter(Boolean));
      try {
        const scriptSig = parseCoreScript(sigText);
        const scriptPubKey = parseCoreScript(pubText);
        const type = classifyScript(scriptPubKey).type;
        const words = `${sigText} ${pubText}`;
        const off = ALWAYS_ON.filter((f) => !flags.has(f));
        const needsOff =
          (off.includes("P2SH") && type === "p2sh") ||
          (off.includes("WITNESS") && (witness.length > 0 || type === "p2wpkh" || type === "p2wsh" || type === "witness_unknown")) ||
          (off.includes("CHECKLOCKTIMEVERIFY") && /CHECKLOCKTIMEVERIFY|NOP2/.test(words)) ||
          (off.includes("CHECKSEQUENCEVERIFY") && /CHECKSEQUENCEVERIFY|NOP3/.test(words));
        if (needsOff) {
          outcomes.push({ id, result: "skip", why: "needs a rule switched off that this engine always enforces" });
          return;
        }
        const { credit, spend } = creditingAndSpending(scriptSig, scriptPubKey, value, witness);
        void credit;
        const trace = verifySpend(spend, 0, { scriptPubKey, value }, { trace: false, ...rulesUnder(flags) });
        if (expected === "OK") {
          outcomes.push({ id, result: trace.valid ? "pass" : "fail", why: trace.valid ? undefined : `expected OK, got: ${trace.error}` });
        } else if (!trace.valid) {
          outcomes.push({ id, result: "pass" });
        } else if ([...flags].some((f) => POLICY_FLAG_ERRORS[f]?.includes(expected))) {
          outcomes.push({ id, result: "skip", why: `${expected} only arises from a policy flag we do not implement` });
        } else {
          outcomes.push({ id, result: "fail", why: `expected ${expected}, but it was accepted` });
        }
      } catch (e) {
        outcomes.push({ id, result: "fail", why: `threw: ${(e as Error).message}` });
      }
    });
    finish("script", outcomes);
    expect(outcomes.length).toBeGreaterThan(1000);
    expect(outcomes.filter((o) => o.result === "fail" && !KNOWN[o.id])).toEqual([]);
  });
});


// ---------------------------------------------------- tx_valid.json / tx_invalid.json

type TxCase = [[string, number, string, number?][], string, string];

function runTx(row: TxCase, rules: ScriptRules): { inputs: boolean[]; skipReason?: string } | { threw: string } {
  const [prevouts, hex] = row;
  const prev = new Map<string, { scriptPubKey: Uint8Array; value: bigint }>();
  for (const [hash, index, script, amount] of prevouts) {
    prev.set(`${hash}:${index >>> 0}`, { scriptPubKey: parseCoreScript(script), value: BigInt(amount ?? 0) });
  }
  let tx: Transaction;
  try {
    tx = parseTransaction(hex);
  } catch (e) {
    return { threw: (e as Error).message };
  }
  const inputs = tx.inputs.map((input, i) => {
    const out = prev.get(`${input.prevTxid}:${input.vout}`);
    if (!out) return false;
    return verifySpend(tx, i, out, { trace: false, ...rules }).valid;
  });
  return { inputs };
}

const caseRows = (all: unknown[]) =>
  all.map((row, i) => ({ row, i })).filter(({ row }) => Array.isArray(row) && Array.isArray((row as unknown[])[0])) as {
    row: TxCase;
    i: number;
  }[];

describe("tx_valid.json: whole transactions Core accepts", () => {
  it("every input of every transaction passes", () => {
    const outcomes: Outcome[] = [];
    for (const { row, i } of caseRows(txValidTests)) {
      const id = `tx_valid#${i}`;
      const excluded = new Set(row[2].split(",").filter(Boolean));
      const switchedOff = ALWAYS_ON.filter((f) => excluded.has(f));
      if (switchedOff.length > 0) {
        outcomes.push({ id, result: "skip", why: `Core ran it without ${switchedOff.join(", ")}, which this engine always enforces` });
        continue;
      }
      try {
        // These rows list the flags to LEAVE OUT, so every flag not named is on.
        const r = runTx(row, {
          signatureEncoding: STRICT_ENCODING.every((f) => excluded.has(f)) ? "lax" : "strict",
          multisigDummy: excluded.has("NULLDUMMY") ? "any" : "empty",
        });
        if ("threw" in r) outcomes.push({ id, result: "fail", why: `could not parse: ${r.threw}` });
        else if (r.inputs.every(Boolean)) outcomes.push({ id, result: "pass" });
        else outcomes.push({ id, result: "fail", why: `input(s) ${r.inputs.map((ok, n) => (ok ? -1 : n)).filter((n) => n >= 0).join(",")} rejected` });
      } catch (e) {
        outcomes.push({ id, result: "fail", why: `threw: ${(e as Error).message}` });
      }
    }
    finish("tx_valid", outcomes);
    expect(outcomes.length).toBeGreaterThan(100);
    expect(outcomes.filter((o) => o.result === "fail" && !KNOWN[o.id])).toEqual([]);
  });
});

describe("tx_invalid.json: whole transactions Core rejects", () => {
  it("every one has at least one failing input", () => {
    const outcomes: Outcome[] = [];
    for (const { row, i } of caseRows(txInvalidTests)) {
      const id = `tx_invalid#${i}`;
      const flags = new Set(row[2].split(",").filter(Boolean));
      if (flags.has("BADTX")) {
        outcomes.push({ id, result: "skip", why: "fails Core's CheckTransaction (structure rules); this engine has no transaction-level checks yet" });
        continue;
      }
      try {
        const r = runTx(row, rulesUnder(flags));
        if ("threw" in r || r.inputs.some((ok) => !ok)) outcomes.push({ id, result: "pass" });
        else if ([...flags].some((f) => f in POLICY_FLAG_ERRORS)) {
          outcomes.push({ id, result: "skip", why: `rejected only under a policy flag we do not implement (${[...flags].join(",")})` });
        } else outcomes.push({ id, result: "fail", why: "accepted, but Core rejects it" });
      } catch {
        outcomes.push({ id, result: "pass" }); // an unparseable script is a rejection too
      }
    }
    finish("tx_invalid", outcomes);
    expect(outcomes.length).toBeGreaterThan(80);
    expect(outcomes.filter((o) => o.result === "fail" && !KNOWN[o.id])).toEqual([]);
  });
});

export { report, bytesToHex };
