# ADR 0004: Experiments are TypeScript objects that also run as tests

- **Status:** accepted
- **Date:** 2026-12-12 (recorded as an ADR 2026-12-25, from docs/PLAN.md decision 3)

## Context
Guided experiments make claims about how Bitcoin behaves. If the engine changes, a claim can silently stop being true.

## Decision
An experiment is a TypeScript object (`sim/src/experiments/types.ts`): a setup for a fresh sandbox chain, then steps,
each with an intro, an optional prediction, an action run for real on the chain, observations and an explanation. The
same objects drive the page and the automated tests (`experiments.test.ts`), which play every experiment headless.

## Consequences
- An experiment that stops being true fails the tests, and so blocks the deploy.
- Steps hold functions, so experiments are not serializable data; that has not been needed.
