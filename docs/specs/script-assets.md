# Run Core's script_assets_test corpus

Issue #8. Plan agreed 2027-01-01. Decision to run it: ADR 0031.

## Why
Core's generated corpus tries the Taproot rules in far more ways than our tests do. A trial run found that the engine
accepts a tapscript spend Core refuses.

## The data
- `unit_test_data/script_assets_test.json` from `bitcoin-core/qa-assets`, commit
  `b33d85102d169b54d966ea315ad81a636680aefa` (authored 2022-10-24), MIT.
- 9,243,520 bytes, git blob `6a69755a5e53f4212f265374e14f590dcbf86496`,
  SHA-256 `cd789a58ec45916e1721cdd14e82ca4c93100959f1cef4e229b22e3bf539f095`. Downloaded on 2027-01-01.
- A JSON array of 2,244 cases: `tx` (no witness), `prevouts` (serialized outputs), `index`, `flags`, `comment`, sometimes
  `final`, a `success` spend (`scriptSig`, `witness`) and in 1,493 cases a `failure` spend. 3,737 spends in all.
- Read as Core's `src/test/script_assets_tests.cpp` does. With our rules fixed at "all on", a success spend must verify
  and a failure spend must not.

## The bug
BIP342 applies the limit of 1,000 stack items to a tapscript's **starting** stack too. The engine checks only after each
instruction, so a script that begins with `OP_DROP` can start with 1,001 items and pass. Core checks in
`ExecuteWitnessScript`, after the `OP_SUCCESS` scan and before the 520-byte check. `verifyTaprootSpend` does the same,
in the same order. No mined transaction can contain such a spend. SegWit v0 scripts have no such limit on the starting
stack, and do not change.

## Trial run
Run on 2027-01-01 with a throwaway copy of the engine:

| | Disagreements with the corpus |
| --- | --- |
| Engine as it is | 285 |
| with the stack limit added | 278 |

- The 7 that go are failure spends of `tapscript/1000inputs`.
- The 278 that stay are success spends of `inactive/` cases: flags without `TAPROOT`, spending a Taproot output with an
  empty witness or a bad signature. They were valid before Taproot.

## What changes
- **`engine/src/taproot.ts`:** the stack limit.
- **Fixture:** the file, unchanged, in `engine/src/fixtures/core/`.
- **Harness,** in `engine/src/coreVectors/`:
  - Reads the file as text (`?raw`) and parses it, so the type checker does not have to infer 9 MB of JSON.
  - Splits the cases over four test files, so they run on several cores, each with a time limit that suits a slow runner.
  - Skips only a success spend whose flags lack `TAPROOT`, that spends a Taproot output and that we refuse. The number of
    these is asserted (278 in all), so the skip cannot grow unnoticed. A case marked `final` is never skipped. Anything
    else that disagrees fails the test.
  - Checks the file's SHA-256, and counts a refusal only if its message is one the engine is known to give, so that a
    crash does not pass (both added after the code review).
- **A hand-built test,** labelled as one, for the script tree depth limit (a control block of 128 hashes passes, 129
  fails). The file has cases of 128 but none of 129.

Nothing the site shows changes, so there is no browser check.

## Tests
- The corpus.
- By hand, labelled: 1,000 starting items pass and 1,001 fail in tapscript; 1,001 with an `OP_SUCCESS` opcode pass, as
  BIP342 says.
- `npm test` is timed before and after. Core's script vectors already come close to their 5 s limit when everything runs
  at once; raise it if the added load trips it.

## Not in scope
- Switching Taproot off to run the 278 skipped spends.
- Porting the cases Core's generator has gained since the file was published.

## Records to update in the same PR
PLAN.md: M7's last line, "What's next". `CORE_VECTORS.md`: the file, its licence and date, the table, the skip, "Not done".

## Done when
Every spend in the corpus gives Core's result or is one of the 278 counted skips, a 1,001-item starting stack is refused,
and typecheck, tests and build pass.
