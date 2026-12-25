# ADR 0014: The sandbox miner's block size is a chain option

- **Status:** accepted
- **Date:** 2026-12-25 (M8.4, #4)

## Context
Small blocks are how the sandbox shows payments waiting their turn. "The stuck transaction" passes `maxWeight` to each
`mine()` call. A recreated scenario is played on the Wallets and mining tab, whose buttons call `mine()` without it,
so the first click would mine the whole crowd in one full-size block.

## Decision
`ChainOptions.blockMaxWeight` (`sim/src/chain.ts`), default `MAX_BLOCK_WEIGHT`, read-only and copied by `fork()`. It is
the default for `mine()` and `selectTransactions()`; a `maxWeight` passed to `mine()` still wins. It is policy, not
consensus: blocks received from other chains are still accepted up to the real limit. `COINBASE_RESERVED_WEIGHT`
(8,000) is exported, since the payments in a block get `blockMaxWeight` minus that.

## Consequences
- Any page that mines on the chain gets the scenario's small blocks without knowing about scenarios.
- Existing experiments are unchanged.

## Revisit if
The block size needs to change on a running chain, or stale-block handling (#11) needs per-miner sizes.
