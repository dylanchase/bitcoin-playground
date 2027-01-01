# Bitcoin Core's test vectors

The engine is checked against the test data that Bitcoin Core itself uses. The four
files live in `engine/src/fixtures/core/` and were downloaded unchanged from
`src/test/data/` in the [bitcoin/bitcoin](https://github.com/bitcoin/bitcoin) repository
(MIT licensed, like this project) on 2026-12-12. The script and transaction files are those of its `master` branch
(identical on 2027-01-01), which has more vectors than the `v30.0` release. The harness is
`engine/src/coreVectors/core.test.ts`, and `npm test` runs it.

| File | What it checks | Result |
|---|---|---|
| `sighash.json` | the legacy signature hash, on 500 random transactions | **500 match** |
| `script_tests.json` | whole scripts, with flags: 1,284 vectors | 1,137 match, 147 skipped |
| `tx_valid.json` | whole transactions Core accepts: 122 | **122 match** |
| `tx_invalid.json` | whole transactions Core rejects: 98 | 69 rejected as expected, 29 skipped |

## Flags, and why some vectors are skipped

Core's vectors carry *script verification flags*. Some are consensus rules, some are
optional "policy" rules that only the mempool enforces. This engine implements consensus,
so each vector falls into one of these.

One consensus rule can be switched: how a signature is encoded. A vector is run with the strict rule if `DERSIG`, `LOW_S`
or `STRICTENC` is on, and with the lax one from before BIP66 if all are off, as Core does.

- **Run and must match.** Everything that does not need the cases below.
- **Skipped: needs a rule switched off.** P2SH, SegWit, `CHECKLOCKTIMEVERIFY` and
  `CHECKSEQUENCEVERIFY` are always on here. A vector that tests the world *before* them
  cannot be run faithfully.
- **Skipped: policy-only failure.** The vector expects a failure that only exists because an
  optional policy flag is on (`MINIMALDATA`, `STRICTENC`, `CLEANSTACK` and so
  on), and this engine accepted the script. A block could legally contain it; Core's mempool
  would refuse it. The skip is attributed per flag, so it cannot hide a failure caused by
  something else.
- **Skipped: `NULLDUMMY`.** This one is **not** policy: since SegWit the extra item that `CHECKMULTISIG` takes must be
  empty, and the engine does not check it (#32). It accounts for `script_tests` 1133, 1135 and 1326 and `tx_invalid` 53, 55
  and 57.
- **Skipped: structure rules (`BADTX`).** Transactions that fail Core's `CheckTransaction`
  (no inputs, duplicate inputs, negative outputs, ...). The engine has no such checks. The
  sandbox chain does (`validate` in `sim/src/chain.ts`), but these vectors run against the
  engine only.
- **Skipped: Taproot witness items** (`#SCRIPT#` style entries), if any appear in these files.

## Known gaps (`known-gaps.json`)

None. There were 16, all signatures encoded the way only blocks before 363,725 allowed; #7 added the lax parser (ADR 0029).
Of those 16, three were over-padded. The others were numbers missing their leading zero byte, so that they read as
negative, or extra bytes after the signature.

The test fails if the list goes stale in either direction: a new failure not listed, or a listed vector that now passes.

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

## Cases ported by hand: signature operations

Core's tests for the block limit on signature operations are code, not data files, so they were ported by hand from the
`v30.0` tag on 2027-01-01 (#30, ADR 0028). Each test names the case it follows.

| Core's file | Ours | What is ported |
|---|---|---|
| `src/test/sigopcount_tests.cpp` | `engine/src/sigops.test.ts` | every count and cost, except the two with SegWit switched off |
| `src/test/script_p2sh_tests.cpp` | same | the P2SH counts of 22, 16 and 20 |
| `test/functional/feature_block.py` | `sim/src/sigops.test.ts` | blocks b15, b16, b31 to b36, b39 to b41 and b73 to b76 |
| `test/functional/p2p_segwit.py` | same | `test_witness_sigops` |
| `src/test/miner_tests.cpp` | same | the miner staying within the limit |

Differences: fixed keys instead of random ones; the P2SH blocks keep Core's counts but put the operations in a branch that
does not run, because checking 20,000 signatures would take about 50 s here; and the miner's 1,001 linked transactions are
in chains of 64, the sandbox's limit.
