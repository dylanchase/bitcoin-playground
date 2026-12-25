# ADR 0007: A static site on GitHub Pages, deployed from main

- **Status:** accepted
- **Date:** 2026-12-12 (recorded as an ADR 2026-12-25, from docs/PLAN.md decision 6 and "Decided with the author")

## Context
Everything runs in the browser, so there is no backend to host. Public feedback early was wanted.

## Decision
Deploy as a static site on GitHub Pages, first after M2. `.github/workflows/deploy.yml` runs typecheck, tests and the
build on every push to `main`, and deploys only if they pass.

## Consequences
- Merging a PR deploys the public site.
- No CI runs on pull requests, so checks are run by hand before pushing.
