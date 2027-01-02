# ADR 0031: Run Core's script_assets_test corpus

- **Status:** accepted
- **Date:** 2027-01-01 (#8)

## Context
Bitcoin Core tests its script rules, Taproot above all, against a generated corpus kept outside its main repository:
`unit_test_data/script_assets_test.json` in [bitcoin-core/qa-assets](https://github.com/bitcoin-core/qa-assets) (MIT, 2,244
cases, 9,243,520 bytes, about 1.8 MB gzipped, last changed 2022-10-24). Our Taproot tests are the BIP340 and BIP341 vectors,
a handful of real spends and some hand-built rules. A trial run of the corpus on 2027-01-01 found one consensus rule we
were missing: the limit of 1,000 items on a tapscript's starting stack.

## Decision
- **Run the whole corpus in `npm test`,** so it also guards each deploy.
- **Commit the file unchanged** as a fixture, like Core's other test data.
- A download on demand was not chosen: a test that skips when its file is missing is easy never to run.

## Consequences
- The repository's files grow by 9.2 MB, and its history by about 1.8 MB.
- The engine tests get slower: from 2.4 s to 21 s on the author's laptop in its power-saving mode, with the corpus in four
  parts running side by side (23 to 27 s on four cores). All of `npm test` takes about a minute.
- The corpus is a trimmed selection from 2022. It has no script tree deeper than the limit of 128, and none of
  what Core's generator has gained since, such as signature hash caching.
- 278 of its spends are valid only before Taproot's rules, which the engine always applies. They are counted as skipped.

## Revisit if
The tests become a nuisance to run or slow the deploy badly, or Core publishes a new version of the file.
