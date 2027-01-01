import type { HeightRuling, OldRule, SpendCheck } from "@playground/data";
import { BIP66_HEIGHT, SEGWIT_HEIGHT } from "@playground/engine";

/** What "Step through a spend" says about rules that old blocks did not have. */

const block = (height: number) => height.toLocaleString("en-US");

interface RuleText {
  /** The first block with this rule. */
  from: number;
  /** For a spend from before then, which did not follow it. */
  allowed: (height: number) => string;
  /** For a spend from after, which is therefore refused. */
  refused: (height: number) => string;
  unconfirmed: string;
  /** What is odd about the spend and when that was allowed, for a block we could not look up. */
  unsure: string;
}

const RULES: Record<OldRule, RuleText> = {
  signature: {
    from: BIP66_HEIGHT,
    allowed: (height) =>
      `A signature here is not written the way today's rules require ("strict DER"). That was allowed until block ${block(BIP66_HEIGHT)}, in 2015. ` +
      `This spend is in block ${block(height)}, so its signatures were read by the looser rule of its time.`,
    refused: (height) => `This spend is in block ${block(height)}. From block ${block(BIP66_HEIGHT)} a signature has to be in the strict encoding.`,
    unconfirmed: "This transaction is not in a block yet, and any block it can go into now requires the strict encoding of a signature.",
    unsure: `A signature here is not in today's strict encoding, which was allowed only before block ${block(BIP66_HEIGHT)}`,
  },
  dummy: {
    from: SEGWIT_HEIGHT,
    allowed: (height) =>
      `CHECKMULTISIG takes one extra item off the stack, and here it is not empty. That was allowed until block ${block(SEGWIT_HEIGHT)}, in 2017. ` +
      `This spend is in block ${block(height)}, so the item was ignored, by the rule of its time.`,
    refused: (height) => `This spend is in block ${block(height)}. From block ${block(SEGWIT_HEIGHT)} CHECKMULTISIG's extra item has to be empty.`,
    unconfirmed: "This transaction is not in a block yet, and any block it can go into now requires CHECKMULTISIG's extra item to be empty.",
    unsure: `CHECKMULTISIG's extra item is not empty here, which was allowed only before block ${block(SEGWIT_HEIGHT)}`,
  },
};

export const LOOKING_UP_HEIGHT = "Looking up which block this was mined in…";

/** What to say under the verdict about old rules. A spend can have needed both. */
export function oldRuleNotes({ trace, ruling }: SpendCheck): string[] {
  if (!ruling || ruling.kind === "unknown") return []; // "unknown" replaces the verdict: see `cantTellText`
  if (ruling.kind === "unconfirmed") return [RULES[ruling.refused].unconfirmed];
  const { height, refused } = ruling;
  const involved: Record<OldRule, boolean | undefined> = {
    signature: refused === "signature" || trace.looseSignature || trace.badSignatureEncoding,
    dummy: refused === "dummy" || trace.looseMultisigDummy || trace.badMultisigDummy,
  };
  return (["signature", "dummy"] as const)
    .filter((rule) => involved[rule])
    .map((rule) => (height < RULES[rule].from ? RULES[rule].allowed(height) : RULES[rule].refused(height)));
}

/** Said in place of the verdict: whether the spend is valid depends on a block we could not look up. */
export function cantTellText(ruling: HeightRuling | undefined): string | undefined {
  if (ruling?.kind !== "unknown") return undefined;
  return (
    `Can't tell whether this was valid. ${RULES[ruling.refused].unsure}, and we could not look up which block this spend is in. ` +
    `The steps below follow today's rule. Load the transaction again to retry. What went wrong: ${ruling.reason}`
  );
}
