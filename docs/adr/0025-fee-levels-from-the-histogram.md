# ADR 0025: Fee levels and queue positions come from the mempool histogram alone

- **Status:** accepted
- **Date:** 2026-12-13 (M8.1, #1; recorded as an ADR 2026-12-30, from docs/PLAN.md and PR #13)
- **Departs from:** `docs/specs/m8-1-fee-levels-and-watch.md`, which planned to use two more endpoints

## Context
The spec took "what a fee buys" from mempool.space's projected blocks (`/v1/fees/mempool-blocks`) and recommended fees
(`/v1/fees/recommended`), and a watched payment's place in line from the fee histogram (`/mempool`). When it was built,
the recommended endpoint reported a minimum fee of 1 sat/vB while payments at about 0.14 were being relayed. Mixing the
sources would have let the table and the queue position on the same page disagree.

## Decision
The fee table, the bars and a payment's position are all computed from the histogram, by pure functions in
`data/src/feeMarket.ts`. The other two endpoints are not used.

## Consequences
- One consistent calculation, and fewer requests.
- Each histogram bin is labelled with its lowest rate, and a bin can hold many megabytes. A payment inside a big bin gets
  a range of blocks, not one answer.
- That reading of the label is inferred from live data (the reasoning is in `feeMarket.ts`), not from documentation.
- The recreated scenario (ADR 0015) is built from the same histogram.

## Revisit if
mempool.space changes the histogram, or documents what its labels mean and it is not this.
