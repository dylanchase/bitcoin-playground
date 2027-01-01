import type { LabInput } from "./lab";

/** What running a preset should do. Tests hold every preset to this. */
export type Expectation = { valid: true } | { valid: false; error: RegExp };

export interface LabTweak {
  id: string;
  changes: Partial<LabInput>;
  expect: Expectation;
}

export interface LabPreset {
  id: string;
  input: LabInput;
  expect: Expectation;
  /** Small changes worth trying, each with its known outcome. */
  tweaks: LabTweak[];
}

const FINAL = 0xffffffff;
const base = { version: 2, lockTime: 0, sequence: FINAL };
const FALSE_RESULT = /false or empty stack/;

export const PRESETS: LabPreset[] = [
  {
    id: "arithmetic",
    input: { ...base, scriptSig: "OP_2 OP_3", scriptPubKey: "OP_ADD OP_5 OP_EQUAL" },
    expect: { valid: true },
    tweaks: [{ id: "wrong-numbers", changes: { scriptSig: "OP_2 OP_4" }, expect: { valid: false, error: FALSE_RESULT } }],
  },
  {
    id: "hash-puzzle",
    input: {
      ...base,
      scriptSig: "'secret'",
      scriptPubKey: "OP_SHA256 2bb80d537b1da3e38bd30361aa855686bde0eacd7162fef6a25fe97bf527a25b OP_EQUAL",
    },
    expect: { valid: true },
    tweaks: [{ id: "wrong-secret", changes: { scriptSig: "'Secret'" }, expect: { valid: false, error: FALSE_RESULT } }],
  },
  {
    id: "p2pk",
    input: { ...base, scriptSig: "<alice.sig>", scriptPubKey: "<alice.pub> OP_CHECKSIG" },
    expect: { valid: true },
    tweaks: [{ id: "wrong-signer", changes: { scriptSig: "<bob.sig>" }, expect: { valid: false, error: FALSE_RESULT } }],
  },
  {
    id: "p2pkh",
    input: {
      ...base,
      scriptSig: "<alice.sig> <alice.pub>",
      scriptPubKey: "OP_DUP OP_HASH160 <alice.pkh> OP_EQUALVERIFY OP_CHECKSIG",
    },
    expect: { valid: true },
    tweaks: [
      { id: "wrong-key", changes: { scriptSig: "<alice.sig> <bob.pub>" }, expect: { valid: false, error: /EQUALVERIFY failed/ } },
      { id: "wrong-signer", changes: { scriptSig: "<bob.sig> <alice.pub>" }, expect: { valid: false, error: FALSE_RESULT } },
    ],
  },
  {
    id: "multisig",
    input: {
      ...base,
      scriptSig: "OP_0 <alice.sig> <carol.sig>",
      scriptPubKey: "OP_2 <alice.pub> <bob.pub> <carol.pub> OP_3 OP_CHECKMULTISIG",
    },
    expect: { valid: true },
    tweaks: [
      { id: "too-few", changes: { scriptSig: "OP_0 <alice.sig>" }, expect: { valid: false, error: /underflow/ } },
      { id: "wrong-order", changes: { scriptSig: "OP_0 <carol.sig> <alice.sig>" }, expect: { valid: false, error: FALSE_RESULT } },
      { id: "same-twice", changes: { scriptSig: "OP_0 <alice.sig> <alice.sig>" }, expect: { valid: false, error: FALSE_RESULT } },
      { id: "no-dummy", changes: { scriptSig: "<alice.sig> <carol.sig>" }, expect: { valid: false, error: /underflow/ } },
      { id: "wrong-dummy", changes: { scriptSig: "OP_1 <alice.sig> <carol.sig>" }, expect: { valid: false, error: /extra item/ } },
    ],
  },
  {
    id: "either-or",
    input: {
      ...base,
      scriptSig: "<alice.sig> OP_1",
      scriptPubKey: "OP_IF <alice.pub> OP_ELSE <bob.pub> OP_ENDIF OP_CHECKSIG",
    },
    expect: { valid: true },
    tweaks: [
      { id: "bob-way", changes: { scriptSig: "<bob.sig> OP_0" }, expect: { valid: true } },
      { id: "mixed-up", changes: { scriptSig: "<bob.sig> OP_1" }, expect: { valid: false, error: FALSE_RESULT } },
    ],
  },
  {
    id: "absolute-timelock",
    input: {
      ...base,
      lockTime: 400,
      sequence: 0xfffffffe,
      scriptSig: "<alice.sig>",
      scriptPubKey: "#500 OP_CHECKLOCKTIMEVERIFY OP_DROP <alice.pub> OP_CHECKSIG",
    },
    expect: { valid: false, error: /locktime requirement/ },
    tweaks: [
      { id: "wait", changes: { lockTime: 500 }, expect: { valid: true } },
      { id: "final-input", changes: { lockTime: 500, sequence: FINAL }, expect: { valid: false, error: /locktime requirement/ } },
      { id: "time-not-height", changes: { lockTime: 1_700_000_000 }, expect: { valid: false, error: /locktime requirement/ } },
    ],
  },
  {
    id: "relative-timelock",
    input: {
      ...base,
      version: 2,
      sequence: 5,
      scriptSig: "<alice.sig>",
      scriptPubKey: "#10 OP_CHECKSEQUENCEVERIFY OP_DROP <alice.pub> OP_CHECKSIG",
    },
    expect: { valid: false, error: /sequence requirement/ },
    tweaks: [
      { id: "wait", changes: { sequence: 10 }, expect: { valid: true } },
      { id: "version-1", changes: { sequence: 10, version: 1 }, expect: { valid: false, error: /sequence requirement/ } },
    ],
  },
  {
    id: "vault",
    input: {
      ...base,
      version: 2,
      sequence: 5,
      scriptSig: "<carol.sig> OP_0",
      scriptPubKey:
        "OP_IF OP_2 <alice.pub> <bob.pub> OP_2 OP_CHECKMULTISIG OP_ELSE #10 OP_CHECKSEQUENCEVERIFY OP_DROP <carol.pub> OP_CHECKSIG OP_ENDIF",
    },
    expect: { valid: false, error: /sequence requirement/ },
    tweaks: [
      { id: "wait", changes: { sequence: 10 }, expect: { valid: true } },
      { id: "together", changes: { scriptSig: "OP_0 <alice.sig> <bob.sig> OP_1" }, expect: { valid: true } },
      { id: "one-of-two", changes: { scriptSig: "OP_0 <alice.sig> OP_1" }, expect: { valid: false, error: /underflow/ } },
    ],
  },
];
