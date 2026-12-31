# Bitcoin Core's test vectors

The engine is checked against the test data that Bitcoin Core itself uses. The four
files live in `engine/src/fixtures/core/` and were downloaded unchanged from
`src/test/data/` in the [bitcoin/bitcoin](https://github.com/bitcoin/bitcoin) repository
(MIT licensed, like this project) on 2026-12-12. The harness is
`engine/src/coreVectors/core.test.ts`, and `npm test` runs it.

| File | What it checks | Result |
|---|---|---|
| `sighash.json` | the legacy signature hash, on 500 random transactions | **500 match** |
| `script_tests.json` | whole scripts, with flags: 1,284 vectors | 1,108 match, 167 skipped, 9 known gaps |
| `tx_valid.json` | whole transactions Core accepts: 122 | 115 match, 7 known gaps |
| `tx_invalid.json` | whole transactions Core rejects: 98 | 72 rejected as expected, 26 skipped |

## Flags, and why some vectors are skipped

Core's vectors carry *script verification flags*. Some are consensus rules, some are
optional "policy" rules that only the mempool enforces. This engine implements consensus,
so each vector falls into one of these:

- **Run and must match.** Everything that does not need the cases below.
- **Skipped: needs a rule switched off.** P2SH, SegWit, `CHECKLOCKTIMEVERIFY` and
  `CHECKSEQUENCEVERIFY` are always on here. A vector that tests the world *before* them
  cannot be run faithfully.
- **Skipped: policy-only failure.** The vector expects a failure that only exists because an
  optional policy flag is on (`MINIMALDATA`, `STRICTENC`, `NULLDUMMY`, `CLEANSTACK` and so
  on), and this engine accepted the script. A block could legally contain it; Core's mempool
  would refuse it. The skip is attributed per flag, so it cannot hide a failure caused by
  something else.
- **Skipped: structure rules (`BADTX`).** Transactions that fail Core's `CheckTransaction`
  (no inputs, duplicate inputs, negative outputs, ...). The engine has no such checks. The
  sandbox chain does (`validate` in `sim/src/chain.ts`), but these vectors run against the
  engine only.
- **Skipped: Taproot witness items** (`#SCRIPT#` style entries), if any appear in these files.

## Known gaps (`known-gaps.json`)

All 16 are the same thing: **pre-BIP66 lax DER**. Before block 363,724, signatures only had
to parse under OpenSSL's loose rules, so over-padded encodings were valid. Since BIP66,
strict DER is consensus and this engine implements that. Core's vectors still test the old
behaviour with `DERSIG` off. A full-history chain validator would need a lax
parser, applied only to blocks before that height. Whether we want one is undecided (#7).

The test fails if this list goes stale in either direction: a new failure not listed, or a
listed vector that now passes.

## What running them found

The engine was already correct on every real mainnet transaction in the fixtures, and
Core's vectors still found five real gaps, all in corners real transactions rarely visit:

1. The legacy signature hash must strip every `OP_CODESEPARATOR` from the script it signs.
   It did not (210 of 500 sighash vectors failed).
2. `OP_2OVER`, `OP_2ROT` and `OP_2SWAP` were missing.
3. The 10,000-byte script size limit was missing.
4. Hybrid public keys (prefix `06`/`07`) were rejected; they are still consensus-valid.
5. Recording the step trace copies the stack at every instruction, which needed gigabytes
   for a script built to hit every limit. `verifySpend` now takes `{ trace: false }` for
   validation that does not show anything.

## BIP143's own examples

The worked examples in the SegWit signature hash proposal,
[BIP143](https://github.com/bitcoin/bips/blob/24e96e870fffaa257b465ce1f0370c14aac588e8/bip-0143.mediawiki),
run in `engine/src/bip143.test.ts`: all 14 stated signature hashes match, and every input of
all 8 signed transactions verifies. The last example states no output script or amount, so both
are derived from its own data (noted in the fixture, `fixtures/bips/bip143-vectors.json`, taken
on 2026-12-27).

## Not done

- **Core's `script_assets_test` data**, a large generated corpus of Taproot scripts. The BIP340
  and BIP341 published vectors do run (`taproot.test.ts`), as do real mainnet Taproot spends
  (`taprootSpends.test.ts`). Whether to add it is undecided (#8).
