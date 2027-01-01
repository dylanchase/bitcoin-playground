/**
 * Plain-English text for the script lab. Edit freely: this file is only words.
 * Keys match the preset and tweak ids in sim/src/labPresets.ts.
 */
export const PRESET_TEXT: Record<string, { title: string; blurb: string; tweaks: Record<string, string> }> = {
  arithmetic: {
    title: "Adding numbers",
    blurb:
      "The simplest puzzle. The unlocking script pushes 2 and 3; the locking script adds them and checks the answer is 5. Anyone who knows two numbers that add to 5 can spend it.",
    tweaks: { "wrong-numbers": "Use 2 and 4 instead" },
  },
  "hash-puzzle": {
    title: "Hash puzzle",
    blurb:
      "The locking script contains only the SHA-256 fingerprint of a secret word. Whoever can produce a word with that fingerprint can spend. No keys and no signatures: knowing the secret is the whole proof.",
    tweaks: { "wrong-secret": "Guess 'Secret' (capital S)" },
  },
  p2pk: {
    title: "Pay to public key",
    blurb:
      "The original Bitcoin output. The locking script holds Alice's public key and says CHECKSIG. The unlocking script supplies a signature. The signature here is real: the lab signs this exact pretend transaction with Alice's key.",
    tweaks: { "wrong-signer": "Sign with Bob's key instead" },
  },
  p2pkh: {
    title: "Pay to public key hash",
    blurb:
      "What a '1...' address means. The output holds only the hash of Alice's public key. The spender reveals the key and a signature: the script checks the key matches the hash, then checks the signature.",
    tweaks: {
      "wrong-key": "Reveal Bob's key with Alice's signature",
      "wrong-signer": "Alice's key, but Bob's signature",
    },
  },
  multisig: {
    title: "2-of-3 multisig",
    blurb:
      "Three public keys are listed and any two matching signatures unlock it. Signatures must appear in the same order as the keys. The leading OP_0 is a quirk: a historical bug makes CHECKMULTISIG pop one extra item, so a dummy is needed. Since SegWit (block 481,824, in 2017) it has to be empty, which is what OP_0 pushes.",
    tweaks: {
      "too-few": "Only one signature",
      "wrong-order": "Carol's signature before Alice's",
      "same-twice": "Alice signs twice",
      "no-dummy": "Leave out the dummy OP_0",
      "wrong-dummy": "Use OP_1 as the dummy",
    },
  },
  "either-or": {
    title: "Either of two people",
    blurb:
      "OP_IF picks a branch using a value the spender supplies: 1 means Alice must sign, 0 means Bob must. Branches like this are how scripts offer several ways to spend the same coins.",
    tweaks: {
      "bob-way": "Take Bob's branch",
      "mixed-up": "Bob signs but picks Alice's branch",
    },
  },
  "absolute-timelock": {
    title: "Locked until block 500",
    blurb:
      "OP_CHECKLOCKTIMEVERIFY fails unless the transaction's own locktime is at least 500. Right now the locktime is 400, so it fails. Raise the locktime (try the button) and it passes. The transaction itself then cannot be mined before that block, so the coins really are frozen until then.",
    tweaks: {
      wait: "Set the locktime to 500",
      "final-input": "Locktime 500 but a 'final' sequence",
      "time-not-height": "Use a date as the locktime instead",
    },
  },
  "relative-timelock": {
    title: "Locked for 10 blocks after confirmation",
    blurb:
      "OP_CHECKSEQUENCEVERIFY compares against the input's sequence number, which acts as 'how long this input has waited'. Here 10 blocks are required but the input claims 5. It is the building block of payment channels and vaults. Needs transaction version 2.",
    tweaks: {
      wait: "Wait the full 10 blocks",
      "version-1": "Wait 10 blocks, but use version 1",
    },
  },
  vault: {
    title: "A vault with a delayed backup key",
    blurb:
      "Two ways to spend: Alice and Bob together right away, or Carol alone after waiting 10 blocks. If Carol's key is a backup kept somewhere safe, a thief who steals only her key must wait, and the owners have time to react.",
    tweaks: {
      wait: "Carol waits the full 10 blocks",
      together: "Alice and Bob sign together",
      "one-of-two": "Only Alice signs the fast path",
    },
  },
};

export const SYNTAX_HELP: { code: string; text: string }[] = [
  { code: "OP_DUP  OP_ADD …", text: "Any opcode by name. Upper or lower case." },
  { code: "#500   #-1", text: "A number. (Plain 5 is read as hex data; write #5 or OP_5.)" },
  { code: "'secret'", text: "The bytes of some text." },
  { code: "2bb80d…", text: "Raw data written in hex." },
  { code: "<alice.pub>   <alice.pkh>", text: "Alice's public key, or its hash (what a P2PKH address holds)." },
  { code: "<alice.sig>", text: "A real signature by Alice over this pretend transaction. Unlocking script only. Also bob, carol, dave, eve." },
];
