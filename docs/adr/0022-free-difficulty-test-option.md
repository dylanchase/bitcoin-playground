# ADR 0022: A test-only "free" difficulty rule for sandbox chains

- **Status:** accepted
- **Date:** 2026-12-26 (#11)

## Context
Testing "most work" (ADR 0021) needs two branches of unequal difficulty. Every sandbox block carries `REGTEST_BITS`, and
the chain refuses any other bits, as real regtest does (it never retargets, and each block must match the previous one).
Real retargeting in the sandbox would be far bigger than the feature. Testing a work-comparison function on its own
would never exercise the chain.

## Decision
A chain option `difficultyRule: "fixed" | "free"`, default `"fixed"`, which is the current behaviour.
- `"free"` accepts any bits whose target is at or below regtest's easiest. Proof of work is still checked against each
  block's own target.
- `mine(payTo, count, { bits })` mines at harder bits. It throws on a `"fixed"` chain, so a chain never mines a block it
  would refuse, and it also throws for bits easier than regtest's or ones that encode no target.
- `fork()` carries the option over.
- No real network has this rule. It is documented as test-only and is not offered in the UI.

## Consequences
- Tests can build "a shorter branch with more work" and "a longer branch with less work" in a few hundred hashes
  (`0x2000ffff` is 256 work per block, against 2 for regtest).
- The UI and the experiments are unchanged, and default chains behave exactly as before.

## Revisit if
An experiment wants learners to see a shorter but heavier branch win. Then it needs UI and an honest explanation that the
rule is invented, or real retargeting instead.
