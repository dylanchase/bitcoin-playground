# ADR 0008: Live data from the public mempool.space API, behind `ChainSource`

- **Status:** accepted
- **Date:** 2026-12-12 (recorded as an ADR 2026-12-25, from docs/PLAN.md decision 7); amended by ADR 0001, ADR 0023 and ADR 0027 (one shared request queue)

## Context
The Explore pages need real chain data, and the site has no backend or node of its own.

## Decision
Use the public mempool.space API, reached through the `ChainSource` interface (`data/src/types.ts`) so another
Esplora-style source could replace it. Cache what doesn't change (blocks, by hash) and be gentle with requests: one at a
time, back off when the API asks.

## Consequences
- The site depends on mempool.space being up and allowing browser requests; pages say when it fails.
- After ADR 0001, `ChainSource` stays read-only: the write methods once planned (broadcast, mine) are not being added.
- Later features (fee market, interesting transactions) have their own small clients, but use the same API and the same
  gentleness.
