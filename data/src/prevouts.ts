import {
  isCoinbase,
  parseTransaction,
  type PrevOutput,
  type Transaction,
} from "@playground/engine";
import type { ChainSource } from "./types";

/** Fetches and parses one transaction. */
export async function fetchTransaction(source: ChainSource, txid: string): Promise<Transaction> {
  return parseTransaction(await source.getTxHex(txid));
}

/**
 * Finds the output that input `inputIndex` of `tx` spends.
 *
 * A transaction does not carry the amount or locking script of the outputs it
 * spends, only a pointer (txid and output number). To check or explain a spend
 * you have to go and look the output up in the earlier transaction.
 */
export async function resolvePrevout(
  source: ChainSource,
  tx: Transaction,
  inputIndex: number,
): Promise<PrevOutput> {
  const input = tx.inputs[inputIndex];
  if (!input) throw new Error(`transaction has no input ${inputIndex}`);
  if (isCoinbase(tx)) throw new Error("a coinbase input spends nothing: new coins are created here");

  const prevTx = await fetchTransaction(source, input.prevTxid);
  const output = prevTx.outputs[input.vout];
  if (!output) throw new Error(`${input.prevTxid} has no output ${input.vout}`);
  return { scriptPubKey: output.scriptPubKey, value: output.value };
}

/**
 * Resolves every input's previous output (needed for the fee). Each earlier
 * transaction is fetched once, a few at a time, to be gentle on the API.
 */
export async function resolvePrevouts(
  source: ChainSource,
  tx: Transaction,
  { concurrency = 4 } = {},
): Promise<PrevOutput[]> {
  if (isCoinbase(tx)) throw new Error("a coinbase transaction has no previous outputs");

  const txids = [...new Set(tx.inputs.map((input) => input.prevTxid))];
  const fetched = new Map<string, Transaction>();
  let next = 0;
  const worker = async () => {
    while (next < txids.length) {
      const txid = txids[next++]!;
      fetched.set(txid, await fetchTransaction(source, txid));
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, txids.length) }, worker));

  return tx.inputs.map((input) => {
    const output = fetched.get(input.prevTxid)!.outputs[input.vout];
    if (!output) throw new Error(`${input.prevTxid} has no output ${input.vout}`);
    return { scriptPubKey: output.scriptPubKey, value: output.value };
  });
}
