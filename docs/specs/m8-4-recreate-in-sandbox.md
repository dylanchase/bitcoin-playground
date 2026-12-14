# M8.4: Recreate a real stuck transaction in the sandbox

Part of M8. Bridge between Explore and Sandbox. **Depends on M8.1** (it reuses the fee-market data and the
queue-position math).

## Why
After watching a real payment wait in line (M8.1), the natural next step is "what could I have done about it?". The
sandbox is the place to try, but a real transaction cannot be copied: it is signed with keys we do not hold, so we
cannot bump its fee, and any change to it breaks its signatures. So this feature **recreates its situation with a
lookalike you control**. It does not copy the transaction. The copy would add little: Explore's "Step through a spend"
already runs real transactions through our script engine.

## What the user gets
A **"Recreate in sandbox"** button on a watched unconfirmed transaction (M8.1) and on the Decode page for an
unconfirmed transaction. It opens a prepared sandbox chain containing:

1. **A lookalike payment**: same size and same fee rate as the real one, built from sandbox wallets (replaceable, so it
   can be bumped).
2. **A crowd of competing payments** at the real network's fee levels, in the real proportions, so the lookalike sits
   in the same place in the queue.
3. **Scaled-down blocks**: a real block holds about 1,000,000 vB. The sandbox uses small blocks (for example 10,000 vB)
   and scales the crowd by the same factor, so "12 blocks' worth ahead of you" stays "12 blocks ahead of you".
4. **An intro** stating the situation in plain English: "Your real payment (abc123…, 3.2 sat/vB, 141 vB) is about 12
   blocks from being mined. This is a model of that line. Try to get it confirmed sooner. How much extra does it take?"

Then every existing tool works: mine blocks and watch it wait, bump the fee with replace-by-fee, and see in the
mempool table where it sits. A small readout shows **the fee rate needed to reach the next block** in the model, so
the user can see how much extra the real payment would have needed.

If the real transaction would confirm in the next block (a calm market), say "nothing is stuck right now" and still
build the scenario, with the lookalike placed in the next block, so the flow is not a dead end.

## Rules for building the lookalike
- Take the real transaction's **input and output counts and script types**. Where our wallets support the type
  (P2PKH, P2WPKH, P2TR key path, P2WSH multisig), use it. Otherwise use P2WPKH and say so ("the real one used an
  unusual script; this model uses an ordinary one of similar size").
- Size must be within about 10% of the real virtual size, otherwise tell the user how it differs. **Fee rate is what
  must match**; compute the fee from the sandbox transaction's own size.
- Use the transaction's own fee rate (not the CPFP-aware effective rate), and mention when the real one has
  unconfirmed parents or children, since the effective rate would differ (see #5).
- Only unconfirmed transactions. A confirmed one gets a message saying so.

## Fees below 1 sat/vB: a new policy setting
The sandbox's minimum relay fee is the constant `MIN_RELAY_FEE_RATE = 1` (`sim/src/chain.ts`). The real network today
carries payments near 0.14 sat/vB, which the sandbox would refuse. Change it into a **chain option
`minRelayFeeRate`**, default 1 so existing experiments and tests are unchanged, and used consistently by the policy
check, the replacement rules (the "incremental relay" fee) and the wallets' fee maths. Recreated scenarios set it to
the real network's current floor (the lowest rate in the mempool histogram, not the `minimumFee` field of
`/v1/fees/recommended`, which reads 1 even while 0.14 payments are being relayed; verified 2026-12-13). Fee
calculations must allow fractional rates.

## Out of scope
Copying a transaction exactly, replaying/tampering with the real one, confirmed transactions, several transactions at
once, child-pays-for-parent (M8.5), keeping scenarios between visits.

## Design
- Pure functions in `data` (or `sim`): `shapeOf(tx, prevouts)` → input/output counts and script kinds;
  `scaleCrowd(histogram, scale, cap)` → a list of `{rate, vsize}` competitors; `scenarioFor(shape, rate, queue)`.
- A scenario builder in `sim` that makes the chain with the option set, funds a filler wallet, builds the crowd,
  and builds the lookalike last. It needs many spendable coins quickly: add a way to **seed coins at the start of a
  chain**, or fan out one large coin, whichever is simpler to test. Cap the crowd (for example 150 payments) so it
  builds fast; group the histogram into bands if needed.
- App: button, scenario intro card, and the "fee needed for the next block" readout, reusing the Wallets and mining
  tab.
- Beginner copy written by Claude.

## Tests
- `shapeOf` on real transactions of each type (fixtures already in the engine tests may cover P2PKH, P2WPKH, P2TR,
  multisig) plus an unsupported-type fallback.
- Scaling arithmetic: queue ahead stays the same number of blocks; very small and very large histograms; cap.
- The built scenario is deterministic, valid, and the lookalike's position matches the target; mining the expected
  number of blocks confirms it, and a bump at the readout's rate gets it into the next block.
- `minRelayFeeRate` option: default 1 leaves all existing sim tests unchanged; a lower value accepts and a fractional
  rate computes correctly, and the replacement rules use it.

## Done when
From a real unconfirmed transaction, one click gives a sandbox in which a lookalike waits at the same place in line,
the user can raise its fee and see exactly what it takes to be mined next, and the explanations make the link back to
the real payment. Existing experiments pass unchanged. Typecheck, tests and build pass.

## Open questions
- The crowd's size cap and the scale factor: pick from trying real histograms.
- Whether the readout should also show "cheapest way to confirm within ~1 hour".
