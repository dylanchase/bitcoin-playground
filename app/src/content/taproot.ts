/**
 * Plain-English text for Taproot spends. Edit freely: this file is only words.
 */
export const HASH_TYPES: Record<number, string> = {
  0x00: "the default: the signature covers the whole transaction",
  0x01: "ALL: the signature covers every input and output",
  0x02: "NONE: the signature covers the inputs but none of the outputs, so anyone could redirect the coins",
  0x03: "SINGLE: the signature covers the inputs and only the output at the same position",
  0x81: "ALL + ANYONECANPAY: the signature covers every output but only this one input, so others can add inputs",
  0x82: "NONE + ANYONECANPAY: covers only this input and no outputs",
  0x83: "SINGLE + ANYONECANPAY: covers only this input and its matching output",
};

export const TAPROOT_TEXT = {
  keyPathTitle: "Taproot key path",
  keyPath:
    "A Taproot output is just one public key. Here the spender signed with it directly, so no script ran at all. Anyone looking at the chain sees an ordinary signature, and has no way to tell whether the output also contained other ways to spend.",
  scriptPathTitle: "Taproot script path",
  scriptPath:
    "A Taproot output can secretly commit to a tree of scripts. Here the spender skipped the single-signature route and revealed one script from the tree, along with a short proof (the control block) that this script really was part of the output. The other scripts in the tree stay hidden forever.",
  annex:
    "This spend also carries an annex: an extra field reserved for future upgrades. It has no effect today, but the signature covers it.",
  howItWorks: [
    "The output key is made from an internal key plus a fingerprint (hash) of the script tree: output key = internal key + hash × G.",
    "The control block gives the internal key and the sibling hashes needed to rebuild the tree's fingerprint from the revealed script.",
    "If the rebuilt output key matches the one in the output, the script is genuine and runs with the rest of the witness as its inputs.",
  ],
  tapscriptRules:
    "Scripts inside Taproot use slightly updated rules: signatures are Schnorr, OP_CHECKMULTISIG is replaced by OP_CHECKSIGADD, and there is no 10,000-byte limit.",
};
