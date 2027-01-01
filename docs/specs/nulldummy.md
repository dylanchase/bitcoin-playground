# CHECKMULTISIG's extra item must be empty (NULLDUMMY)

Issue #32. Plan agreed 2027-01-01. Decisions: ADR 0030.

## Why
`OP_CHECKMULTISIG` takes one item more off the stack than it uses. Since SegWit that item must be empty, and the engine
ignores it, so it accepts spends the network refuses. Seen in the browser on 2027-01-01: the script lab's 2-of-3 preset with
`OP_1` in place of `OP_0` says "Valid".

## The rule
Read on 2027-01-01 from Bitcoin Core's `v30.0` tag: `script/interpreter.cpp`, `validation.cpp`, `kernel/chainparams.cpp`,
`deploymentstatus.h`.

- It is consensus (BIP147) from mainnet height **481,824** (`SegwitHeight`, `>=`). Before that any item was allowed in a
  block. Core has no exception block for it.
- It applies to legacy, P2SH and SegWit v0 scripts. Tapscript has no `CHECKMULTISIG`.
- The item must exist before any signature is looked at. Whether it is empty is checked **after** the signatures, just
  before it is popped, so a badly encoded signature is reported before a non-empty item.
- A non-empty item **fails the whole script**, even when the multisig would only have pushed false.

## What changes

### A. Engine
- `verifySpend` and both ECDSA signature checkers take `multisigDummy: "empty" | "any"`, **"empty" by default**, beside
  `signatureEncoding`. The engine exports `SEGWIT_HEIGHT` and `mainnetMultisigDummy(height)`.
- The check moves to where Core has it, after the signature loop.
- The trace says when a script failed on this rule, and when a valid spend relied on a non-empty item.

### B. Data
`checkSpend` checks by today's rules first. If that fails on **either** rule, it asks for the height once, sets **each**
rule from it, and runs again under them.

| Height | Signatures | Extra item |
| --- | --- | --- |
| below 363,725 | lax | any |
| 363,725 to 481,823 | strict | any |
| 481,824 and up, or not mined | strict | empty |

An ordinary spend still asks for nothing. The ruling becomes "mined at height", "unconfirmed" or "unknown"; what to say
follows from that and the trace's flags.

### C. What visitors see
- An old spend that relied on a non-empty item is **valid, with a note**: allowed until block 481,824. A spend that relied
  on both old rules gets both notes. The year, if the note gives one, is checked against the block's timestamp.
- The "unconfirmed" and "can't tell" texts no longer speak only of signatures.
- No sample button: the app is mainnet only, and no mainnet example has been found.
- Script lab: the 2-of-3 text says the dummy must now be empty, and a new button, "Use OP_1 as the dummy", shows the refusal.
- The `OP_CHECKMULTISIG` help text says the extra item must be empty.

All text in `app/src/content/`. The sandbox uses the default, so its chain refuses a non-empty item.

## Tests
- **Core's vectors.** The harness sets the option from each vector's flags, as Core does, and `NULLDUMMY` leaves the policy
  list. Removing it from the list is not enough: seven vectors expect success with a non-empty item
  (`script_tests` 459, 1132, 1134, 1325 and `tx_valid` 16, 18, 20). Indices are those of our copies (Core's `master`).
  Measured on 2027-01-01 with a throwaway copy of the engine:

  | File | Now: match / skipped | After |
  | --- | --- | --- |
  | `script_tests.json` | 1,137 / 147 | 1,140 / 144 |
  | `tx_invalid.json` | 69 / 29 | 72 / 26 |
  | `tx_valid.json`, `sighash.json` | 122 / 0, 500 / 0 | unchanged |

- **A real spend, from testnet3** (no mainnet one found): `013b1d2d37f77ec0b6861b396d594ace1d6bbff97d1cc64e401c396e89ba0462`,
  block 180,683, named in Core's pull request #3843. P2SH of `OP_CHECKMULTISIG OP_NOT`, with `OP_1` as the extra item and a
  one-byte signature. It needs **both** old rules: today's rules refuse its signature, the lax rule alone refuses its dummy,
  both together accept it. The fixture says it is testnet, and when and where it was taken.
- **Mainnet heights** in `checkSpend`: 481,823 and 481,824, and one between 363,725 and 481,824, using Core's vectors 1132
  and 1133 (strict signatures, non-empty item). The heights given to them are pretend, and the test says so.
- **Negative:** ordinary multisig spends, old and new, are unchanged and ask for no height; a wrong signature with an empty
  item still fails; an empty item is never flagged.
- **Lab:** the new tweak is refused, and the other presets are unchanged.

## Not in scope
- `NULLFAIL` and the other policy-only rules.
- `CHECKLOCKTIMEVERIFY` and `CHECKSEQUENCEVERIFY` before their heights, and Core's two exception blocks.
- The `OP_CHECKSIG` and `OP_CHECKMULTISIG` help saying they push true or false, when a badly encoded signature now fails
  the script (a loose end from #7).

## Records to update in the same PR
ADR 0030. PLAN.md: "Known limits", "What's next", T1's counts (1,834 give the expected result, 170 skipped).
`CORE_VECTORS.md`: the table, the flags section. The doc comment on `executeScript`, and the harness's comment.

## Done when
Today's rules refuse a non-empty item, the testnet spend verifies only with both old rules, the six vectors the issue and
handoff name and the seven above give Core's result, and an ordinary spend asks for nothing new.
