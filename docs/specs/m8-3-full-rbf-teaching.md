# M8.3: Teach full RBF (fix the "stuck transaction" experiment)

## Why
"The stuck transaction" teaches the original replace-by-fee rule (BIP125): a pending transaction can be replaced only
if it **signalled** that it may be (an input sequence below `0xfffffffe`). On today's real network that is no longer
the whole story: many nodes and miners now replace *any* unconfirmed transaction, signalling or not ("full RBF").
On 2026-12-13, 4 of the 25 most recent replacements listed by mempool.space were of this kind. Our experiment and the
sandbox's "Try to cheat" panel only describe and enforce the old rule, so a learner gets an out-of-date picture.

Found while scoping M8.2 (the "Replaced transactions" category shows real full-RBF replacements).

## What to change
1. **Experiment wording** ("The stuck transaction", step "Alice can fix this"): keep the signalling lesson, then add
   a short explanation that the real network has moved on, and why (a payment that "can't be replaced" never really
   was safe to accept before confirmation, and the opt-in rule could be gamed).
2. **Sandbox policy option**: a chain option (default: today's real behaviour, full RBF on) so the sandbox can enforce
   either rule. `submitTransaction` currently refuses a conflict unless the old transaction signalled
   (`sim/src/chain.ts`, the `0xfffffffe` check).
3. **Try it yourself**: a new step or a second small experiment: Bob receives a payment marked "not replaceable",
   Alice replaces it anyway under full RBF; switching the rule off shows the old refusal. Prediction question first, as
   in the other experiments.
4. **"Try to cheat" panel**: update its text and make the "not replaceable" case reflect the option.
5. Update `docs/PLAN.md` and the tests (the old double-spend tests use `replaceable:false` to mean "refused"; they need
   to state which rule they test).

## Open questions
- Default for the sandbox: full RBF (matches today's network) or opt-in (matches BIP125 as originally written)?
- One experiment with an added step, or a separate short experiment?
- The accompanying lesson (never accept an unconfirmed payment as final) probably belongs in "Rewrite history" too.

## Done when
The experiment explains both rules accurately, the learner can see the same payment refused under one rule and
replaced under the other, tests pin both behaviours, and the sandbox panel and docs agree. Typecheck, tests and
build pass.
