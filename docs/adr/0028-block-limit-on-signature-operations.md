# ADR 0028: The block limit on signature operations, and how far we follow Core around it

- **Status:** accepted
- **Date:** 2027-01-01 (#30)

## Context
A block whose signature operation cost is over 80,000 is invalid. Neither the engine nor the sandbox counted it, so the
sandbox would accept a block that every real node refuses, and its miner could build one. The rule is fixed by consensus.
What to do around it was open: the relay limit, the miner, the Explore page, and what visitors see.

A full count needs the outputs being spent. The sandbox has them. The Explore block check has only the block, and looking
up every input would take far too many requests.

## Decision
- **The rule, as in Bitcoin Core v30.0:** counted in `engine/src/sigops.ts`. `analyzeBlock` checks the part that needs no
  coins, as Core's `CheckBlock` does, and the sandbox checks the full cost when it connects a block.
- **The relay limit too:** the sandbox's mempool refuses a transaction whose cost is over 16,000, a fifth of a block. It
  sits next to the weight relay limit, and stops one payment from using up a block's allowance.
- **The miner does what Core's does:** it keeps 400 free for the coinbase, and skips a package that would bring the total to
  80,000 or more. The shared planner (ADR 0017) does this, so predictions follow.
- **Explore shows the minimum,** worded as "at least", with what was not counted. Over the limit on that alone, a block is
  certainly invalid, so the check can fail but its pass is not the whole answer.
- **Visitors see messages and that line,** with a glossary entry. There is no experiment.

## Consequences
- `Candidate` has a required cost, so anything that plans blocks has to supply it.
- A mined payment over the relay limit does not return to the mempool after a reorg. Core does the same.
- **Not modelled:** Core treats a transaction as at least 5 virtual bytes per unit of cost (`-bytespersigop`) for its fee rate
  and for choosing blocks, so the sandbox can rank a payment heavy in signature operations higher than Core would. Nor are
  Core's limits of 15 per P2SH script and 2,500 potentially executed legacy operations per transaction.
- `mine()` paying to a script that costs more than 400 (over 100 `CHECKSIG`s) could still build a block the chain refuses. No
  wallet here makes one.

## Revisit if
An experiment needs payments heavy in signature operations, or the Explore check gets the outputs being spent from
somewhere cheap.
