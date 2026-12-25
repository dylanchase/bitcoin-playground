# ADR 0002: A fourth package, `sim/`, for node behaviour

- **Status:** accepted
- **Date:** 2026-12-12 (recorded as an ADR 2026-12-25, from docs/PLAN.md decision 1)

## Context
The sandbox needs consensus rules (validating transactions and blocks, the coin set) and node behaviour that is not
consensus (mempool policy, mining, wallets). Mixing them would blur what Bitcoin requires with what one node chooses.

## Decision
Consensus rules stay in `engine/`, a pure, Core-like library. Node behaviour lives in a fourth package, `sim/`, which
builds on `engine/` and reaches the UI through `data/`. Dependencies run one way: `app` → `data` → `sim` → `engine`.

## Consequences
- `engine/` can be tested against Bitcoin Core's vectors without any policy mixed in.
- Policy can be simplified for teaching (and labelled as such) without touching consensus code.

## Revisit if
A piece of logic is needed by both and fits neither, often enough to strain the split.
