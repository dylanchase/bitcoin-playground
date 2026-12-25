# ADR 0017: The sandbox miner chooses by ancestor package rate, in one shared planner

- **Status:** accepted
- **Date:** 2026-12-25 (M8.5, #5)

## Context
Child pays for parent needs the miner to judge a waiting transaction together with the waiting ones it spends from.
The spec asked for that rule (the package's total fee over its total size, whole packages only, parents first) and
left open what to do with a package that does not fully fit. M8.4's readout (`playMiner` in `recreate.ts`) copied the
old selection's ordering to predict blocks, so changing one without the other would make the scenario's Block column
and "cheapest bump" disagree with what `mine()` does.

Bitcoin Core 31.0 (April 19, 2026, per its release notes) replaced this way of choosing with "cluster mempool": linked
transactions are grouped into clusters and ordered in "chunks" by the rate at which they are expected to be mined.

## Decision
One planner, `planBlocks` in `sim/src/blockTemplate.ts`, used by `SandboxChain.selectTransactions` (and so `mine()`),
by the scenario readout (`projectedBlocks`, `blocksUntilMined`, `cheapestBump`) and by the mempool table
(`projectMempool`).

- **Rule:** ancestor package rate, the way Bitcoin Core chose before version 31. Best package first, the whole package
  or none of it, parents before children. Once part of a package is in a block, the rest is judged again without it.
- **A package that does not fit:** skipped, and the miner keeps going with smaller ones, as it already did for single
  payments. Its members can still go in on their own merits.
- **Ties:** earlier arrival, then txid, so the same mempool always gives the same blocks.
- **Not modelled:** cluster linearization. The page says the sandbox works the way Core did before version 31 and that
  newer nodes sort linked groups differently, giving the same answer for a parent and one child.
- `cheapestBump`'s pretend replacement now carries a fee and size (not a rate) and waits for the same parents as the
  payment it replaces. `COINBASE_RESERVED_WEIGHT` moved to `blockTemplate.ts` (still exported from `chain.ts`).

## Consequences
- Predictions and real blocks cannot drift apart: there is one implementation.
- Payments with no waiting parents are ordered exactly as before (by own rate, then arrival); every existing test,
  including the scenario readout's agreement with `mine()`, passes unchanged.
- Where several children together would pay for one parent, the sandbox can choose differently from a Core 31 node.

## Revisit if
An experiment needs a case where ancestor and cluster selection differ, or Core's newer ordering becomes simple enough
to teach directly.
