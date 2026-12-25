# ADR 0005: Parsers emit byte spans for the three-level view

- **Status:** accepted
- **Date:** 2026-12-12 (recorded as an ADR 2026-12-25, from docs/PLAN.md decision 4)

## Context
The three-level view shows which bytes mean what. A separate "explainer" that re-derives field positions could drift
from what the parser really read.

## Decision
The parsers themselves return field spans (`parseTransactionWithSpans`, `parseBlockHeader`; `Span` in
`engine/src/reader.ts`). Beginner text is attached to field names, not to positions.

## Consequences
The explanation always matches the real bytes. Parsers carry a little extra code for spans.
