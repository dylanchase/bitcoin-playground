# ADR 0023: Stale blocks reach the Blocks tab through an optional `ChainSource.getStaleBlocks`

- **Status:** accepted
- **Date:** 2026-12-26 (#11); amends ADR 0008's note on what `ChainSource` holds

## Context
After a reorg the sandbox keeps the blocks that lost (`staleBlocks()`), but the Blocks tab, which reads chains only
through `ChainSource`, could not list them. Its block page also assumed every block is on the best chain: confirmations
counted from the tip, and "Next block" went by height. The real chain's side (mempool.space, ADR 0008) must not change.

## Decision
- `ChainSource` gets one optional, read-only member: `getStaleBlocks?(): Promise<StaleBlock[]>`, highest first, each with
  the height it competed for, the winning block at that height (or null), and how much the node checked it (`full`: it
  was on the chain once; `header`: only the checks that need no coins). A real node could answer this through Core's
  `getchaintips`. The mempool.space client does not implement it, and the Explore Blocks tab is unchanged.
- `fetchStaleBlocks` adds headers and counts for listing and returns null when the source has no such list.
- The Blocks tab lists stale blocks under "Latest blocks" and marks main-chain blocks that had a rival. A stale block's
  page shows a banner with a link to the winner, 0 confirmations, how much was checked, and "Next block" only along its
  own branch.
- `SandboxChain.rawTransaction` also looks in stale blocks, so a payment a reorg dropped still opens in the decoder.
  Core can do the same when told which block to look in.

## Consequences
- The page is honest about side blocks that were never connected: their transactions were never checked against coins.
- Stale blocks of the real chain are not shown. mempool.space has only a per-block status (`/block/:hash/status`), and
  using it would be a new endpoint.

## Revisit if
The real chain should show stale blocks too (a new data source or endpoint, to decide together).
