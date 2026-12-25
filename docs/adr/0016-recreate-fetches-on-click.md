# ADR 0016: "Recreate in sandbox" fetches on click, reusing the shared mempool snapshot

- **Status:** accepted
- **Date:** 2026-12-25 (M8.4, #4)

## Context
The Decode page did not fetch the mempool histogram, and the watch panel does not have the raw transaction. Building a
scenario needs the transaction, its status and fee, its CPFP relatives, and the histogram. Changes to the load on
mempool.space are a decision to make together (CLAUDE.md).

## Decision
Nothing is fetched until the button is clicked. Then, one request at a time and only what the page lacks:
`/tx/:txid` (status, fee, weight), `/v1/cpfp/:txid` (effective rate, parents and children), `/tx/:txid/hex`, and
`/mempool` only if the shared snapshot is more than a minute old. The snapshot (`mempoolCache`) moved from the fee
market page into `app/src/source.ts`, so every page shares it. From the watch panel only the raw transaction is
new. `getEffectiveFeeRate` became `getCpfp`, which also returns the counts of parents and children from the same
response. The lookalike's input types come from the spending data, so the previous outputs are not looked up.

## Consequences
- From the Decode page, at most three requests per click (it already has the transaction); from the watch panel, one
  (the raw transaction), plus `/mempool` when the snapshot is stale. None without a click.
- The Decode page shows the button for any decoded non-coinbase transaction; a confirmed or unknown one gets a message
  after the first request.

## Revisit if
Users recreate often enough that the requests matter, or the shared snapshot's age needs to be shown or refreshed.
