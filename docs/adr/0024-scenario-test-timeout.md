# ADR 0024: Tests that build a scenario get a 20 s timeout

- **Status:** accepted
- **Date:** 2026-12-27 (#20)

## Context
`buildScenario` takes 0.6 to 1 s of CPU, nearly all of it Schnorr signing and verifying: about 57% in signing the
payments (which includes `@noble/curves` checking each signature it makes) and 32% in the sandbox node checking them.
Some tests build two to five scenarios, so vitest's default 5 s timeout failed them on a busy machine with no assertion
wrong. The Pages deploy runs `npm test`, so this could fail a deploy.

Measured on 2026-12-27 (8 cores, `power-saver` mode): the slowest test took 3.5 s idle, and 6.9 s with the test file
sharing one core with two busy loops. #20 records 8.7 s.

## Decision
The `buildScenario` and `cheapestBump` blocks in `sim/src/recreate.test.ts` use a 20 s timeout. Other tests keep the
default. `buildScenario` and the assertions are unchanged.

Not done:
- **A faster `buildScenario`.** Caching the Taproot tweaked key would save at most about 9%, not enough to stay under
  5 s. Larger gains mean dropping the node's signature check or writing our own signing.
- **Fewer or shared builds.** "is deterministic" needs two builds, so this alone would not fix it.

## Consequences
- A build that became several times slower would still pass. The timeout catches a hang, not a slowdown, and there is
  no speed test.
- The page still builds a scenario on the main thread.

## Revisit if
These tests time out again, or the time to build a scenario bothers users enough to make it faster.
