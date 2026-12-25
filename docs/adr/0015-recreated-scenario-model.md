# ADR 0015: How a real stuck payment is recreated in the sandbox

- **Status:** accepted; its "Revisit if" on CPFP was answered by ADR 0020 (the model keeps the own rate)
- **Date:** 2026-12-25 (M8.4, #4)

## Context
The spec asks for a sandbox chain in which a lookalike payment sits in the same place in line as a real one, behind a
scaled-down crowd at real fee rates. It left open the crowd's cap and scale, whether to show the cheapest way to
confirm within an hour, how to fund the crowd, and where the code lives. Trying it on the recorded mempool
(2026-12-13: 35 MB waiting, most of it at 0.1 to 0.14 sat/vB) showed a few more things to settle.

## Decision
All of it is in `sim/src/recreate.ts`, taking plain numbers (the histogram as pairs, the real fee and size), so `sim`
does not depend on `data`. A test in `data` checks that the model's block agrees with `queuePosition`.

- **Scale:** sandbox blocks of about 10,000 vB (at least four times the payment), so about 1/100 of a real block.
- **Exact blocks:** crowd payments are Taproot key-path spends, whose size never varies (Schnorr signatures are always
  64 bytes), and a block holds exactly a whole number of them. Otherwise the miner, which skips what does not fit and
  keeps going, could slip a small lookalike into a gap ahead of its turn.
- **Cap:** at most 150 crowd payments. A longer line uses bigger crowd payments (more outputs, about 110 to 1,700 vB),
  so each stands for a bigger slice of a real block. Each takes the real rate at the middle of its slice.
- **Depth:** at most 25 blocks ahead. A longer real line is cut, keeping its front (so the fees needed to jump ahead are
  real), and the page says so.
- **Position:** the middle of `queuePosition`'s range (the bins certainly ahead plus half the bin it is in), as the fee
  market tab does; the page says when the range spans several blocks. One block's worth of the real line behind the
  payment is modelled too.
- **Floor:** the minimum relay fee (ADR 0013) is the lowest positive rate in the histogram (not the bin labelled 0),
  or the payment's own rate if lower, rounded down to 0.001.
- **Funding:** 101 blocks to a crowd wallet, then one payment splits a block reward into one coin per crowd payment
  and the lookalike's inputs. No new chain API was needed. `buildPayment` gained extra outputs, sweeps and an exact fee
  (so each crowd payment is signed once: building takes about 0.5 to 1 second).
- **Lookalike:** the same input and output counts and kinds, read from the spending data (`shapeOf`), so no extra
  lookups. The inputs' most common kind picks the wallet (P2WPKH, P2PKH, Taproot, 2-of-2 or 2-of-3 P2WSH); anything
  else uses P2WPKH, and other multisigs use 2-of-3, with a note. One output of the wallet's kind is the change; with
  one spendable output it is a sweep, and a bump lowers what it sends. Data outputs keep their size. At most 50 inputs
  and 50 outputs. A size more than 10% off is noted. Its fee rate is the real one's own rate (not the CPFP rate); the
  page notes unconfirmed parents and children.
- **Readout:** `cheapestBump` finds the least rate (to 0.01 sat/vB) whose replacement, actually built and measured, gets
  into the next block, and also within 6 blocks ("about an hour, on average", shown only when it is cheaper). It plays
  the miner forward, so it accounts for the replacement rules, the new signature's size and a payment pushing others
  out. When the replacement rules rather than the line set the price, it says so.

## Consequences
- In the recorded and live mempools the model's block matched the real queue position for every rate tried.
- Tests that build scenarios are slow (about a second each); the recreate test file takes about 30 seconds.
- A very long queue is shown shortened; very large or unusual transactions are modelled approximately, and the page
  says how.

## Revisit if
Building is too slow on phones (then: fewer crowd payments, or a Web Worker), CPFP (#5) lands and the effective rate
should drive the model, or the cut-off at 25 blocks hides something learners need.
