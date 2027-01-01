import { mainnetSignatureEncoding, verifySpend, type PrevOutput, type SpendTrace, type Transaction } from "@playground/engine";

/**
 * What is known about a spend whose signature is not strictly encoded. Whether that is allowed depends only on the block
 * the spend is in.
 */
export type EncodingRuling =
  /** Mined before BIP66: the trace is the one under the lax rule. */
  | { kind: "old-block"; height: number }
  /** Mined under the strict rule, so it stays refused. A real chain has none of these. */
  | { kind: "new-block"; height: number }
  /** Not mined yet, so it can only go into a later block, where the strict rule applies. */
  | { kind: "unconfirmed" }
  /** The height could not be looked up: the trace is the strict one, but it may be wrong. */
  | { kind: "unknown"; reason: string };

export interface SpendCheck {
  trace: SpendTrace;
  /** Only when today's rule refused a signature's encoding. */
  ruling?: EncodingRuling;
}

/**
 * Checks a spend from the real chain. It is checked by today's rules first, which settles almost every spend with no
 * request at all. Only a signature refused for its encoding asks `getHeight` which block the spend is in (null: none
 * yet), and from before BIP66 it is run again under the rule of that time.
 */
export async function checkSpend(
  tx: Transaction,
  inputIndex: number,
  prevOut: PrevOutput,
  { prevouts, getHeight }: { prevouts?: PrevOutput[]; getHeight: () => Promise<number | null> },
): Promise<SpendCheck> {
  const trace = verifySpend(tx, inputIndex, prevOut, { prevouts });
  if (!trace.badSignatureEncoding) return { trace };

  let height: number | null;
  try {
    height = await getHeight();
  } catch (e) {
    return { trace, ruling: { kind: "unknown", reason: e instanceof Error ? e.message : String(e) } };
  }
  if (height === null) return { trace, ruling: { kind: "unconfirmed" } };

  const signatureEncoding = mainnetSignatureEncoding(height);
  if (signatureEncoding === "strict") return { trace, ruling: { kind: "new-block", height } };
  return { trace: verifySpend(tx, inputIndex, prevOut, { prevouts, signatureEncoding }), ruling: { kind: "old-block", height } };
}
