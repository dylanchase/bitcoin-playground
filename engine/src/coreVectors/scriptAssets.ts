/**
 * Bitcoin Core's `script_assets_test` corpus: generated transactions that try the script rules, Taproot above all, each
 * with a spend Core accepts and often one it refuses. The file is used unchanged; see docs/CORE_VECTORS.md.
 *
 * It is read as Core's `src/test/script_assets_tests.cpp` reads it. The engine has every rule on, so a success spend must
 * verify and a failure spend must not.
 *
 * It takes most of the engine's test time, so the cases are shared between several test files, which run side by side.
 */
import { describe, expect, it } from "vitest";
import { bytesToHex, hexToBytes } from "../bytes";
import corpus from "../fixtures/core/script_assets_test.json?raw";
import { sha256 } from "../hash";
import { parseWitnessProgram, verifySpend, type PrevOutput } from "../interpreter";
import { ByteReader } from "../reader";
import { parseTransaction } from "../transaction";

type Spend = { scriptSig: string; witness: string[] };
type AssetCase = {
  tx: string;
  prevouts: string[];
  index: number;
  flags: string;
  comment: string;
  /** Set when the success spend is valid under every rule, even ones `flags` leaves off. */
  final?: boolean;
  success?: Spend;
  failure?: Spend;
};

const SHARDS = 4;

/** SHA-256 of the file as published. */
const CORPUS_SHA256 = "cd789a58ec45916e1721cdd14e82ca4c93100959f1cef4e229b22e3bf539f095";

/** Every set of flags in the file: all the consensus rules, and the same without Taproot's. */
const BEFORE_TAPROOT = "P2SH,DERSIG,CHECKLOCKTIMEVERIFY,CHECKSEQUENCEVERIFY,WITNESS,NULLDUMMY";
const ALL_RULES = `${BEFORE_TAPROOT},TAPROOT`;

/**
 * Success spends in each shard that are only valid before Taproot, which the engine cannot switch off: 278 in all. Before
 * the soft fork a version 1 output could be spent with anything, so these have an empty witness or a bad signature.
 */
const SKIPPED = [69, 65, 77, 67];

/**
 * Every reason the engine gives for refusing a spend in the file. Core's file names no reasons, but `verifySpend` turns
 * any exception into a refusal, so without this list a crash in the engine would pass as a correct "no". A new or reworded
 * error has to be added here.
 */
const REFUSALS = new Set([
  "OP_CHECKMULTISIG is not allowed in a tapscript: use OP_CHECKSIGADD",
  "OP_CHECKMULTISIGVERIFY is not allowed in a tapscript: use OP_CHECKSIGADD",
  "OP_CHECKSIGADD is not a valid instruction when executed",
  "OP_CHECKSIGVERIFY failed",
  "OP_RETURN: script is provably unspendable",
  "SIGHASH_SINGLE with no output at this input's position",
  "Schnorr signature is invalid",
  "a Schnorr signature must be 64 or 65 bytes",
  "a Taproot spend needs a non-empty witness",
  "a tapscript OP_IF condition must be empty or 01",
  "a tapscript must leave exactly one item on the stack",
  "invalid Taproot signature hash type",
  "push exceeds 520 bytes",
  "redeem script finished with a false or empty stack",
  "script number overflow",
  "scriptPubKey finished with a false or empty stack",
  "stack too large",
  "tapscript ends in the middle of a push",
  "the control block has an invalid size",
  "the default hash type must be left out, not written as 00",
  "the public key is empty",
  "the script and control block do not commit to this output key",
  "the tapscript finished with a false result",
  "too many signature checks for the size of this witness",
  "witness item exceeds 520 bytes",
  "witness script finished with a false result",
]);

function prevOutput(hex: string): PrevOutput {
  const reader = new ByteReader(hexToBytes(hex));
  const value = reader.readInt64();
  return { value, scriptPubKey: reader.readVarBytes() };
}

const isTaproot = ({ scriptPubKey }: PrevOutput) => {
  const program = parseWitnessProgram(scriptPubKey);
  return program?.version === 1 && program.program.length === 32;
};

export function describeShard(shard: number): void {
  describe(`script_assets_test.json, part ${shard + 1} of ${SHARDS}`, () => {
    // The generous limit is for a slow machine with every other test running.
    it("agrees with Core on every spend", { timeout: 180_000 }, () => {
      const cases = JSON.parse(corpus) as AssetCase[];
      // So that a cut or changed copy cannot pass.
      expect(bytesToHex(sha256(new TextEncoder().encode(corpus)))).toBe(CORPUS_SHA256);
      expect(new Set(cases.map((c) => c.flags))).toEqual(new Set([ALL_RULES, BEFORE_TAPROOT]));

      const disagreements: string[] = [];
      let skipped = 0;
      for (let n = shard; n < cases.length; n += SHARDS) {
        const c = cases[n]!;
        const tx = parseTransaction(c.tx);
        const prevouts = c.prevouts.map(prevOutput);
        const prevout = prevouts[c.index]!;
        for (const kind of ["success", "failure"] as const) {
          const spend = c[kind];
          if (!spend) continue;
          const inputs = tx.inputs.map((input, i) =>
            i === c.index ? { ...input, scriptSig: hexToBytes(spend.scriptSig), witness: spend.witness.map(hexToBytes) } : input,
          );
          const result = verifySpend({ ...tx, inputs }, c.index, prevout, { prevouts, trace: false });
          // Neither "can't check" nor a crash is a refusal.
          const refused = !result.valid && !result.unsupported && REFUSALS.has(result.error ?? "");
          if (kind === "success" ? result.valid : refused) continue;
          if (kind === "success" && refused && !c.final && c.flags === BEFORE_TAPROOT && isTaproot(prevout)) skipped++;
          else disagreements.push(`case ${n} (${c.comment}), ${kind} spend: ${result.error ?? "accepted"}`);
        }
      }
      expect(disagreements).toEqual([]);
      expect(skipped).toBe(SKIPPED[shard]);
    });
  });
}
