# ADR 0013: The minimum relay fee is a chain option, and may be fractional

- **Status:** accepted
- **Date:** 2026-12-25 (M8.4, #4)

## Context
The sandbox refused any payment under the constant `MIN_RELAY_FEE_RATE = 1` sat/vB. The real network relays payments
well below that: the mempool recorded on 2026-12-13 held about 30 MB at 0.1 to 0.14 sat/vB. A recreated real
situation (M8.4) needs those rates, and the replacement rule's "incremental" fee has to follow the same floor, or a
bump that real nodes accept would be refused here.

## Decision
`ChainOptions.minRelayFeeRate` (`sim/src/chain.ts`), default `MIN_RELAY_FEE_RATE` (1), stored read-only on the chain
and copied by `fork()`. The policy check and the replacement rule both use it. The check compares whole satoshis
(`fee < ceil(floor × vsize)`), which is the same as before for a floor of 1 and avoids float error for fractional
floors. The wallets need no change: `buildPayment` already rounds `rate × vsize` up to a whole satoshi, so fractional
rates work. `bumpFee` does not enforce the replacement rule itself: the "stuck transaction" experiment relies on the
node refusing a bump that is too small.

## Consequences
- Existing experiments and tests are unchanged (default 1).
- Node messages print the chain's own floor ("This node requires at least 0.1 sat/vB").
- The sandbox's fee help says the chain's floor instead of "1".

## Revisit if
An experiment needs the floor to change on a running chain (it is read-only now), or the dynamic mempool minimum
(a full mempool raising the floor) needs modelling.
