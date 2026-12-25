# ADR 0020: The recreated scenario keeps the payment's own rate after CPFP

- **Status:** accepted
- **Date:** 2026-12-25 (M8.5, #5)

## Context
ADR 0015 said to revisit the scenario model when CPFP (#5) landed and the effective rate could drive it. The handoff
asked whether the scenario card should also offer a CPFP rescue of the lookalike.

## Decision
No change to the model: the lookalike still takes the real payment's own rate, and the card still notes when the real
one has unconfirmed parents or children. The card gets one line explaining child pays for parent, with a link to the
experiment "Rescue a stuck payment". The sandbox's general "Speed up a waiting payment with a child" control works on
any coin a sandbox wallet can spend, which in a scenario includes the lookalike's change, and the readout follows it,
since it uses the same planner (ADR 0017).

## Consequences
- M8.4's model, tests and ADR 0015 are unchanged.
- There is no "cheapest child" readout beside "cheapest bump". The lookalike's recipient is not a sandbox wallet, so a
  recipient's rescue cannot be shown on the scenario chain.

## Revisit if
Learners ask how a real recipient would rescue a stuck incoming payment (then: a "cheapest child" readout, and a
recipient wallet in the scenario).
