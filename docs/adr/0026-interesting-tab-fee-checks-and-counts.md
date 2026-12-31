# ADR 0026: The Interesting tab checks fees on one page per block, and only counts some transactions

- **Status:** accepted
- **Date:** 2026-12-25 (M8.2, #2; recorded as an ADR 2026-12-30, from PR #14)
- **Departs from:** `docs/specs/m8-2-interesting-transactions.md`

## Context
**High fees.** A downloaded block does not say what each transaction paid. The spec planned to use the coinbase total to
pick out blocks with unusual fees, then page through those. Real block totals swing about 25 times on their own, so they
are a poor signal, and paging through one block costs about 160 requests against a budget of about 40 per refresh.

**Unusual scripts.** Version 3 and pay-to-anchor transactions were added to this category, to be listed with examples. On
the day it was built they went from 34 to 2,707 per six blocks.

**What counts as a high rate.** The spec said "far above the block's median". In 20 blocks of December 2026 the median was
0.16 to 3 sat/vB, and the highest rate in each block ranged from 6 to 1,093.

## Decision
- Check the first page (25 transactions) of every scanned block for high fees. Blocks are roughly ordered by fee rate, so
  most high rates are there.
- A fee is high at 0.005 BTC or more, or at a fixed 300 sat/vB or more, not relative to the block's median. The reason for
  a fixed rate was not recorded. Five of those 20 blocks had something at or above it.
- Count version 3 and pay-to-anchor transactions without listing them. The same goes for `nLockTime` values under 1,000,
  which were about 25 a block and all one pattern. Other common kinds are only counted too: Runes, inscriptions, everyday
  multisig shapes, and `nLockTime` set near the current height.

## Consequences
- The fee check costs one request per block and fits the budget.
- A large fee deeper in a block is missed, and the page says so.
- Those counted transactions have no Decode or Step-through links.
- The fixed rate does not follow the market: when fees are high everywhere, ordinary payments could reach it.

## Revisit if
A source gives per-transaction fees for a whole block cheaply, or the counted kinds become rare enough to list.
