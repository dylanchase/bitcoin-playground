import { BIP66_HEIGHT } from "@playground/engine";

/** What "Step through a spend" says about signatures from before BIP66. */

const block = (height: number) => height.toLocaleString("en-US");

export const OLD_SIGNATURES = {
  lookingUp: "Looking up which block this was mined in…",
  oldBlock: (height: number) =>
    `A signature here is not written the way today's rules require ("strict DER"). That was allowed until block ${block(BIP66_HEIGHT)}, in 2015. ` +
    `This spend is in block ${block(height)}, so its signatures were read by the looser rule of its time.`,
  newBlock: (height: number) =>
    `This spend is in block ${block(height)}. From block ${block(BIP66_HEIGHT)} a signature has to be in the strict encoding.`,
  unconfirmed: "This transaction is not in a block yet, and any block it can go into now requires the strict encoding of a signature.",
  /** Replaces the verdict: whether the spend is valid depends on a block we could not look up. */
  cantTell: (reason: string) =>
    `Can't tell whether this was valid. A signature here is not in today's strict encoding, which was allowed only before block ${block(BIP66_HEIGHT)}, ` +
    `and we could not look up which block this spend is in. The steps below follow today's rule. Load the transaction again to retry. What went wrong: ${reason}`,
};
