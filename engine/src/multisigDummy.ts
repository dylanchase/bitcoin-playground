/**
 * What the extra item of CHECKMULTISIG may be. Because of an old bug the opcode takes one item more off the stack than it
 * uses. Until SegWit that item was never looked at ("any"). Since then it has to be empty (BIP147, "NULLDUMMY"), and a
 * script with anything else in it fails.
 */
export type MultisigDummy = "empty" | "any";

/** The first mainnet block in which the item must be empty (`SegwitHeight` in Bitcoin Core's chainparams). */
export const SEGWIT_HEIGHT = 481_824;

/** The rule for a spend mined in the mainnet block at `height`. Other networks changed at other heights. */
export const mainnetMultisigDummy = (height: number): MultisigDummy => (height >= SEGWIT_HEIGHT ? "empty" : "any");
