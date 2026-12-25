# ADR 0012: Full RBF is taught in its own short experiment

- **Status:** accepted
- **Date:** 2026-12-25 (M8.3, #3)

## Context
The spec asked for the learner to see the same payment refused under one replacement rule and replaced under the
other, either as a new step in "The stuck transaction" or as a separate experiment, and asked whether the lesson
"never treat an unconfirmed payment as final" also belongs in "Rewrite history".

## Decision
- A separate four-step experiment, "Not replaceable?" (`sim/src/experiments/notReplaceable.ts`): Bob is paid with a
  payment that does not signal; on a node following the opt-in rule Alice's redirect is refused; the node switches to
  full RBF and the same redirect transaction is accepted; a block confirms it and Bob has nothing.
- "The stuck transaction" stays about fees and block space. Its wording now says the signal is the original rule
  and that nodes today replace regardless, and points to the new experiment.
- "Rewrite history" gets one sentence pointing to it, not a step.
- The Replaced transactions list's full-RBF note links straight to the new experiment.

## Consequences
The two lessons (fees and block space; trusting unconfirmed payments) stay separate and short. There are now eight
experiments.

## Revisit if
Learners find the two experiments repetitive, or the experiments list gets long enough to need grouping.
