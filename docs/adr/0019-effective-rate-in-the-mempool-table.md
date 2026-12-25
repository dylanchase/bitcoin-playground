# ADR 0019: The mempool table's effective rate is the rate the miner takes it at

- **Status:** accepted
- **Date:** 2026-12-25 (M8.5, #5)

## Context
The spec asked the mempool table to show each transaction's own rate and its package ("effective") rate. With ancestor
package selection, a parent's own package (itself and its ancestors) does not include the child that pays for it, so
"package rate" read literally would show the stuck parent at its own low rate, which is not what decides when it is
mined. mempool.space's "effective rate", which the Fee market page shows, does count the children.

## Decision
"Effective rate" is the package rate the planner takes the transaction at (`projectMempool`), looking up to 500 blocks
ahead; one further back than that shows its package rate as things stand. A parent pulled in by its child shows the
pair's rate. The table lists payments in the order the miner would take them, and is computed on every sandbox chain,
not only in scenarios. Rows note "spends from waiting …" and "a waiting payment spends from it". The Fee market link
calls it the same idea, not the same number.

## Consequences
- Parent and child show the same effective rate, and that rate explains the order.
- The table now runs the planner on every redraw; outside scenarios the mempool is a handful of payments, and in a
  scenario it already did.

## Revisit if
The sandbox moves to cluster ordering (then: the chunk rate), or redraws become slow.
