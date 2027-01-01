import {
  mainnetMultisigDummy,
  mainnetSignatureEncoding,
  verifySpend,
  type PrevOutput,
  type SpendTrace,
  type Transaction,
} from "@playground/engine";

/** A rule that did not always hold: how a signature is encoded, or CHECKMULTISIG's extra item being empty. */
export type OldRule = "signature" | "dummy";

/**
 * What is known about a spend that today's rules refuse for a rule old blocks did not have. Whether that is allowed
 * depends only on the block the spend is in. `refused` is the rule today's check failed on.
 */
export type HeightRuling = { refused: OldRule } & (
  /** Mined: the trace is the one under the rules of that block. */
  | { kind: "mined"; height: number }
  /** Not mined yet, so it can only go into a later block, where today's rules apply. */
  | { kind: "unconfirmed" }
  /** The height could not be looked up: the trace follows today's rules, but it may be wrong. */
  | { kind: "unknown"; reason: string }
);

export interface SpendCheck {
  trace: SpendTrace;
  /** Only when today's rules refused something that was once allowed. */
  ruling?: HeightRuling;
}

/**
 * Checks a spend from the real chain. It is checked by today's rules first, which settles almost every spend with no
 * request at all. Only a spend refused for a rule that did not always hold asks `getHeight` which block it is in (null:
 * none yet), and is run again under the rules of that block. The two rules began at different heights, so each is set
 * from the height on its own.
 */
export async function checkSpend(
  tx: Transaction,
  inputIndex: number,
  prevOut: PrevOutput,
  { prevouts, getHeight }: { prevouts?: PrevOutput[]; getHeight: () => Promise<number | null> },
): Promise<SpendCheck> {
  const trace = verifySpend(tx, inputIndex, prevOut, { prevouts });
  const refused: OldRule | undefined = trace.badSignatureEncoding ? "signature" : trace.badMultisigDummy ? "dummy" : undefined;
  if (!refused) return { trace };

  let height: number | null;
  try {
    height = await getHeight();
  } catch (e) {
    return { trace, ruling: { refused, kind: "unknown", reason: e instanceof Error ? e.message : String(e) } };
  }
  if (height === null) return { trace, ruling: { refused, kind: "unconfirmed" } };

  const rules = { signatureEncoding: mainnetSignatureEncoding(height), multisigDummy: mainnetMultisigDummy(height) };
  return { trace: verifySpend(tx, inputIndex, prevOut, { prevouts, ...rules }), ruling: { refused, kind: "mined", height } };
}
