# ADR 0010: Beginner copy lives in content files; Claude drafts, the author edits

- **Status:** accepted
- **Date:** 2026-12-12 (recorded as an ADR 2026-12-25, from docs/PLAN.md "Decided with the author")

## Decision
Claude writes first drafts of beginner-facing text; the author reviews and edits. All of it lives in a few content
files, one per topic (`app/src/content/*.ts`), separate from components.

## Consequences
The copy can be reviewed as plain text, and components hold no sentences.
