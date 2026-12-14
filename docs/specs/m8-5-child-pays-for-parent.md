# M8.5: Child-pays-for-parent (CPFP) in the sandbox

## Why
A stuck payment is often rescued not by replacing it but by spending one of its outputs in a **second** transaction
that pays a high fee. Miners want the second transaction's fee, but it cannot be mined without the first, so they
take both ("a package"). It is the standard fix when you are the **recipient** (you cannot replace what the sender
made) and a good contrast with replace-by-fee, which only the sender can do.

The sandbox cannot do it today: `selectTransactions` in `sim/src/chain.ts` orders by each transaction's own fee rate
and places parents before children, but does not consider a package's combined rate, so a high-paying child never
pulls a low-paying parent into a block.

## What changes
1. **Block assembly by package rate.** When choosing transactions, rank each by the fee rate of itself plus its
   unconfirmed ancestors (total fee / total vsize), include the whole package or none of it, parents first. Keep
   existing rules (weight cap, finality, maturity). Simplify the real limits: at most 25 ancestors, and say so.
2. **Visible in the mempool table**: show a transaction's own rate and its package ("effective") rate, and mark pending
   parents and children.
3. **Wallet helper**: build a child that spends a chosen output of a pending transaction (the change for the sender, the
   payment for the recipient), with a fee rate chosen so the package reaches a target. Show the maths: "the package
   needs X sat in total; the parent already paid Y, so the child pays Z".
4. **Experiment: "Rescue a stuck payment"**, with a prediction first: the recipient cannot replace the payment, so what
   can they do? Cover the recipient's rescue and the sender's alternative (replace-by-fee), and note the trade-off in
   cost. Played through in CI like the other experiments.
5. **Connects to M8.1/M8.4**: the Fee market page's "effective rate" (from `/v1/cpfp/:txid`) is exactly this idea.
   Link them.
6. Update `docs/PLAN.md`.

## Open questions
- Whether to implement ancestor and descendant limits beyond a simple count.
- What a block builder should do with a package that does not fully fit (skip it, as Core does).

## Tests
- A low-fee parent with a high-fee child is mined together, parent first; a package that exceeds the weight cap is
  skipped without breaking the rest; ordering stays deterministic.
- Effective-rate maths, including several children and a shared parent.
- The experiment plays through with no problems and the rescue gets the parent confirmed.
- Existing chain tests (RBF, reorg, ordering) are unchanged.

## Done when
A parent that is stuck at a low fee is confirmed in the next block after its child pays a high fee, in the UI and the
tests, and the mempool shows why. Typecheck, tests and build pass.
