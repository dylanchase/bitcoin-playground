# ADR 0009: Learning priority is scripts and signatures

- **Status:** accepted
- **Date:** 2026-12-12 (recorded as an ADR 2026-12-25, from docs/PLAN.md "Decided with the author")

## Decision
Scripts and signatures are the top learning priority. The milestone order reflects it: the script lab (M6), Core's test
vectors (T1) and Taproot (M7) come before blocks (M3) and the sandbox (M4).

## Consequences
The protocol core is hand-written and tested against real data and Core's vectors, not wrapped around a library.
