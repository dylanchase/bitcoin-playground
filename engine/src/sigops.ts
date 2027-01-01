/**
 * Signature operations, and what they cost a block.
 *
 * Checking a signature is the slowest thing a script can ask a node to do, so a block may only ask for so many: its total
 * "signature operation cost" must be at most 80,000. This is separate from the weight limit, and from the budget that
 * each Taproot script-path input has for itself (BIP342, see `taproot.ts`).
 *
 * The count is of what is WRITTEN in the scripts, not of what runs. That keeps it cheap: a node can refuse a block
 * before running anything. So a branch that is never taken counts, and so does a CHECKSIG after an OP_RETURN.
 *
 *   where                                                  CHECKMULTISIG counts as       cost of each
 *   every scriptSig and scriptPubKey (also the coinbase's) 20, always                    4
 *   P2SH redeem script                                     its number of keys, or 20     4
 *   P2WPKH spend, also inside P2SH                         (always one operation)        1
 *   P2WSH witness script, also inside P2SH                 its number of keys, or 20     1
 *   Taproot, and witness versions not defined yet          not counted                   0
 *
 * Follows Bitcoin Core v30.0: `CScript::GetSigOpCount`, `CountWitnessSigOps` and `GetTransactionSigOpCost`.
 */
import { isP2SH, isPushOnly, parseWitnessProgram } from "./interpreter";
import { OP } from "./opcodes";
import { parseScriptPrefix } from "./script";
import { isCoinbase, type Transaction } from "./transaction";

/** The most signature operation cost a block may have (consensus). Exactly this much is allowed. */
export const MAX_BLOCK_SIGOPS_COST = 80_000;
/** What a CHECKMULTISIG counts as when its number of keys is not known: the most keys it may have. */
const MAX_KEYS_PER_MULTISIG = 20;
/** Operations outside the witness cost four times as much, as non-witness bytes weigh four times as much. */
const NON_WITNESS_SCALE = 4;

/**
 * How many signature operations a script contains. With `accurate`, a CHECKMULTISIG right after OP_1 to OP_16 counts as
 * that many; otherwise always as 20. Counting stops at a push that runs past the end of the script: what came before it
 * still counts, so this never throws.
 */
export function countSigops(script: Uint8Array, accurate: boolean): number {
  let count = 0;
  let previous = -1;
  for (const { code } of parseScriptPrefix(script).ops) {
    if (code === OP.OP_CHECKSIG || code === OP.OP_CHECKSIGVERIFY) count += 1;
    else if (code === OP.OP_CHECKMULTISIG || code === OP.OP_CHECKMULTISIGVERIFY) {
      count += accurate && previous >= OP.OP_1 && previous <= OP.OP_16 ? previous - OP.OP_1 + 1 : MAX_KEYS_PER_MULTISIG;
    }
    previous = code;
  }
  return count;
}

/**
 * The part of a transaction's cost that can be read from the transaction alone: the operations in its input and output
 * scripts. The full cost can only be higher (see `transactionSigopCost`).
 */
export function minimumSigopCost(tx: Transaction): number {
  let count = 0;
  for (const input of tx.inputs) count += countSigops(input.scriptSig, false);
  for (const output of tx.outputs) count += countSigops(output.scriptPubKey, false);
  return count * NON_WITNESS_SCALE;
}

/** A transaction's full cost. `prevouts` are the outputs its inputs spend, in the same order (not used for a coinbase, which spends none). */
export function transactionSigopCost(tx: Transaction, prevouts: readonly { scriptPubKey: Uint8Array }[]): number {
  let cost = minimumSigopCost(tx);
  if (isCoinbase(tx)) return cost;
  if (prevouts.length !== tx.inputs.length) throw new Error(`${tx.inputs.length} inputs but ${prevouts.length} previous outputs`);
  for (const [n, input] of tx.inputs.entries()) {
    const locking = prevouts[n]!.scriptPubKey;
    if (!isP2SH(locking)) {
      cost += witnessSigops(locking, input.witness);
      continue;
    }
    if (!isPushOnly(input.scriptSig)) continue; // cannot be a valid spend, and Core counts nothing for it
    // The redeem script is what the last instruction pushed. OP_0 to OP_16 carry no script: an empty one, which counts 0.
    const redeemScript = parseScriptPrefix(input.scriptSig).ops.at(-1)?.data ?? new Uint8Array();
    cost += countSigops(redeemScript, true) * NON_WITNESS_SCALE + witnessSigops(redeemScript, input.witness);
  }
  return cost;
}

/** Operations in the witness, if `script` is a witness program of version 0. Later versions (Taproot) count nothing here. */
function witnessSigops(script: Uint8Array, witness: readonly Uint8Array[]): number {
  const program = parseWitnessProgram(script);
  if (program?.version !== 0) return 0;
  if (program.program.length === 20) return 1; // P2WPKH: one signature
  const witnessScript = witness.at(-1);
  return program.program.length === 32 && witnessScript ? countSigops(witnessScript, true) : 0;
}
