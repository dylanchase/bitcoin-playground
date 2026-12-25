# ADR 0003: The sandbox chain is a mutable object with undo records

- **Status:** accepted
- **Date:** 2026-12-12 (built in M4; recorded as an ADR 2026-12-25)
- **Departs from:** docs/PLAN.md decision 2, which recommended immutable, serializable state and pure functions
  (`applyBlock(state, block) -> state`)

## Context
The plan recommended immutable state for free rewind, reorgs, save/restore and shareable scenarios. That
recommendation was never marked decided, and M4 was built differently. This ADR records what the code does.

## Decision
`SandboxChain` (`sim/src/chain.ts`) is a class holding mutable state: blocks, mempool, coin set and transaction index
in Maps, and a `version` counter that bumps on every change so the UI knows when to redraw. Each block on the main chain
keeps an undo record (coins it spent, outputs it created), and a reorganization disconnects blocks with those records
and connects the new branch.

## Consequences
- Reorgs work (the Rewrite history experiment), the way a real node does them.
- There is no general rewind button, save/restore, or scenario-in-a-link; experiments rebuild a fresh chain instead.
- Adding any of those would need either serializing the chain or moving towards the immutable design.

## Revisit if
Save/restore, rewind or shareable scenarios become features.
