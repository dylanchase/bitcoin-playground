# ADR 0011: The sandbox node follows full RBF by default, with the opt-in rule one switch away

- **Status:** accepted
- **Date:** 2026-12-25 (M8.3, #3)

## Context
The sandbox enforced only the original replace-by-fee rule (BIP125): a pending transaction could be replaced only if
it signalled (an input sequence below `0xfffffffe`). Bitcoin Core nodes have replaced any pending transaction that is
outbid by enough ("full RBF") by default since version 28 (2024), and the Interesting transactions tab shows real
replacements of transactions that never signalled. A sandbox that refuses those would contradict what the learner
just saw on the real chain. The spec left the default open.

## Decision
`ChainOptions.fullRbf` (`sim/src/chain.ts`) picks the rule, default `true`. It is also a settable property, since it
is node policy rather than chain state: the "Try to cheat" panel and the "Not replaceable?" experiment switch it on a
running chain. The replacement fee rules (higher rate, old fees plus the relay cost of the new one, at most 100
evicted) apply under both rules. Under the opt-in rule, BIP125's inherited signalling (a child of a signalling parent
counts as replaceable) is not modelled.

## Consequences
- The sandbox matches today's default node behaviour; the old rule is still there to compare.
- Wallets still mark payments as replaceable by default, as most real wallets do; the send form can turn it off.
- Tests that expect a refusal of a non-signalling replacement must set `fullRbf: false` and say so.

## Revisit if
Node defaults change again, or an experiment needs inherited signalling or other replacement policy (package RBF,
v3/TRUC transactions).
