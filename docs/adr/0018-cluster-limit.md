# ADR 0018: A limit of 64 linked waiting transactions, counted only

- **Status:** accepted
- **Date:** 2026-12-25 (M8.5, #5)

## Context
The spec suggested simplifying the real limits to "at most 25 ancestors". Those limits (25 ancestors and 25 descendants)
were removed in Bitcoin Core 31.0. Its release notes say the mempool no longer enforces ancestor or descendant limits,
and limits clusters (groups of linked waiting transactions) to 64 transactions and 101 kB of virtual size. They also
removed the CPFP carve-out.

## Decision
`submitTransaction` refuses a transaction that would put more than `MAX_CLUSTER_COUNT` (64) waiting transactions in one
cluster (code `too-large-cluster`), counting those a replacement would push out as gone. The 101 kB size cap and the
carve-out are not modelled, and the constant's comment says so.

## Consequences
- The sandbox teaches today's rule rather than one that no longer exists.
- Transactions returned to the mempool by a reorganization are not re-checked against the limit.
- No experiment comes near the limit; it is there so a long chain of payments is refused the way a node would.

## Revisit if
An experiment needs the size cap, or Core changes the defaults.
