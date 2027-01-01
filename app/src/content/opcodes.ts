/**
 * Plain-English explanations shown next to each step of a script.
 * Edit freely: this file is only text, no logic beyond the lookup at the bottom.
 */
const DESCRIPTIONS: Record<string, string> = {
  OP_0: "Pushes an empty value onto the stack. Scripts treat it as zero, or as false.",
  OP_1NEGATE: "Pushes the number -1 onto the stack.",
  OP_NOP: "Does nothing.",

  OP_IF: "Takes the top item off the stack. If it is true, the code up to OP_ELSE (or OP_ENDIF) runs. If not, that code is skipped.",
  OP_NOTIF: "Like OP_IF, but runs the following code when the top item is false.",
  OP_ELSE: "Switches to the other branch of the IF: it runs only if the IF's branch did not.",
  OP_ENDIF: "Ends the IF block. After this, every branch runs again as normal.",
  OP_VERIFY: "Takes the top item. If it is false the whole script fails here. If it is true, the script carries on.",
  OP_RETURN: "Fails the script immediately. An output that starts with this can never be spent, which is why it is used to attach a little data to the chain.",

  OP_TOALTSTACK: "Moves the top item to a second, spare stack.",
  OP_FROMALTSTACK: "Moves the top item of the spare stack back onto the main stack.",
  OP_2DROP: "Removes the top two items.",
  OP_2DUP: "Copies the top two items and puts the copies on top.",
  OP_3DUP: "Copies the top three items and puts the copies on top.",
  OP_IFDUP: "Copies the top item, but only if it is not false.",
  OP_DEPTH: "Pushes how many items are on the stack.",
  OP_DROP: "Removes the top item.",
  OP_DUP: "Copies the top item. Pay-to-public-key-hash scripts use this so the public key can be both hashed and used to check the signature.",
  OP_NIP: "Removes the second item from the top.",
  OP_OVER: "Copies the second item from the top onto the top.",
  OP_PICK: "Takes a number n off the stack, then copies the item n places down onto the top.",
  OP_ROLL: "Takes a number n off the stack, then moves the item n places down to the top.",
  OP_ROT: "Rotates the top three items: the third one moves to the top.",
  OP_SWAP: "Swaps the top two items.",
  OP_TUCK: "Copies the top item and tucks the copy underneath the second item.",
  OP_SIZE: "Pushes the length in bytes of the top item, leaving the item in place.",

  OP_EQUAL: "Takes the top two items and pushes true if they are exactly the same, false if not.",
  OP_EQUALVERIFY: "Checks that the top two items are exactly the same. If they differ, the script fails here. If they match, nothing is pushed and the script carries on.",

  OP_1ADD: "Adds 1 to the top number.",
  OP_1SUB: "Subtracts 1 from the top number.",
  OP_NEGATE: "Flips the sign of the top number.",
  OP_ABS: "Replaces the top number with its absolute value.",
  OP_NOT: "Pushes true if the top number is 0, otherwise false.",
  OP_0NOTEQUAL: "Pushes true if the top number is not 0, otherwise false.",
  OP_ADD: "Adds the top two numbers.",
  OP_SUB: "Subtracts the top number from the second one.",
  OP_BOOLAND: "Pushes true if both of the top two numbers are non-zero.",
  OP_BOOLOR: "Pushes true if either of the top two numbers is non-zero.",
  OP_NUMEQUAL: "Pushes true if the top two numbers are equal.",
  OP_NUMEQUALVERIFY: "Checks that the top two numbers are equal, and fails the script if not.",
  OP_NUMNOTEQUAL: "Pushes true if the top two numbers differ.",
  OP_LESSTHAN: "Pushes true if the second number is smaller than the top one.",
  OP_GREATERTHAN: "Pushes true if the second number is larger than the top one.",
  OP_LESSTHANOREQUAL: "Pushes true if the second number is smaller than or equal to the top one.",
  OP_GREATERTHANOREQUAL: "Pushes true if the second number is larger than or equal to the top one.",
  OP_MIN: "Keeps the smaller of the top two numbers.",
  OP_MAX: "Keeps the larger of the top two numbers.",
  OP_WITHIN: "Pushes true if a number lies within a range (at least the minimum, below the maximum).",

  OP_RIPEMD160: "Replaces the top item with its RIPEMD-160 hash (20 bytes).",
  OP_SHA1: "Replaces the top item with its SHA-1 hash (20 bytes).",
  OP_SHA256: "Replaces the top item with its SHA-256 hash (32 bytes).",
  OP_HASH160: "Replaces the top item with SHA-256 followed by RIPEMD-160 (20 bytes). This is how a public key becomes the short hash you see inside an address.",
  OP_HASH256: "Replaces the top item with SHA-256 applied twice (32 bytes).",

  OP_CODESEPARATOR: "Marks a point in the script. Signatures checked afterwards only cover the script from here on.",
  OP_CHECKSIG: "Takes a public key and a signature off the stack and checks that the signature is valid for this transaction and that key. Pushes true if so, false if not.",
  OP_CHECKSIGVERIFY: "Like OP_CHECKSIG, but fails the script immediately if the signature is not valid.",
  OP_CHECKSIGADD: "Taproot's replacement for multisig. Takes a public key, a number and a signature off the stack, and pushes the number plus one if the signature is valid (or the same number if the signature is empty). A 2-of-3 is three of these in a row followed by a check that the total is 2.",
  OP_CHECKMULTISIG: "Takes N public keys and M signatures off the stack (plus one extra item, which it does not use but which must be empty, because of an old bug) and checks that M of the keys signed, in order. Pushes true or false.",
  OP_CHECKMULTISIGVERIFY: "Like OP_CHECKMULTISIG, but fails the script immediately if the signatures are not enough.",

  OP_CHECKLOCKTIMEVERIFY: "Fails the script unless the transaction's locktime is at least the number on the stack. Used to lock coins until a certain time or block.",
  OP_CHECKSEQUENCEVERIFY: "Fails the script unless enough time has passed since the output being spent was confirmed.",
};

export const PHASE_DESCRIPTIONS: Record<string, string> = {
  scriptSig:
    "The unlocking script. The person spending the coins supplies it, usually with a signature and a public key.",
  scriptPubKey:
    "The locking script from the output being spent. It sets the rules the unlocking script has to satisfy.",
  "redeem script":
    "A script that was hidden behind a hash in the locking script (pay-to-script-hash). The spender reveals it now, and it has to match the hash.",
  "witness (P2WPKH)":
    "SegWit: the signature and public key live in a separate witness area, and are checked as if by a pay-to-public-key-hash script.",
  "witness script (Taproot script path)":
    "Taproot: the spender reveals one script from the tree hidden inside the output, and proves it belonged there. It runs with the remaining witness items as its inputs.",
  "witness (P2WSH)":
    "SegWit: the spender reveals a script in the witness area (its hash was in the output), and it runs with the other witness items as its inputs.",
};

/** Explains one trace step. `label` is the step's `op` text, e.g. "OP_DUP" or "PUSH 03ab...". */
export function describeOp(label: string): string {
  if (label.startsWith("PUSH ")) {
    const bytes = (label.length - 5) / 2;
    return `Pushes ${bytes} byte${bytes === 1 ? "" : "s"} of data onto the stack.`;
  }
  const small = /^OP_(\d+)$/.exec(label);
  if (small) return `Pushes the number ${small[1]} onto the stack.`;
  return DESCRIPTIONS[label] ?? "No description for this one yet.";
}
