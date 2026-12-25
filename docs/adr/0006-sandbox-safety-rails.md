# ADR 0006: Safety rails for sandbox keys and addresses

- **Status:** accepted
- **Date:** 2026-12-12 (recorded as an ADR 2026-12-25, from docs/PLAN.md decision 5 and the code as built)

## Context
The sandbox creates keys and addresses. Beginners must not mistake them for real ones or send real bitcoin to them.

## Decision
- Sandbox keys are test-only and never leave the browser (there is no backend).
- Sandbox addresses use regtest formats (`bcrt1…`, or `m…`/`n…` for legacy), and wallets refuse to send to anything
  that is not a regtest address.
- The pages that show keys (Sandbox, Script lab) and the README say plainly to never send real bitcoin to them.

## Consequences
- The plan also suggested rejecting anything that looks like a mainnet key, and a "test only" banner. Neither exists
  as such: wallets reject non-regtest addresses, and the warnings sit next to the keys rather than in a site banner.

## Revisit if
The site ever handles anything beyond the in-browser sandbox (for example importing keys).
