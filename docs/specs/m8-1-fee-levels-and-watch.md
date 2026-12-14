# M8.1: Fee levels and "watch a transaction"

Part of M8 (live mempool and fee market). Explore side, real network data, no setup needed.

## Why

mempool.space already draws the mempool as projected blocks, so we do **not** copy that. What this site can
add is the teaching and one personal question: *"I just sent a payment. Where is it in line, how long will it
take, and tell me when it lands."* It also links to what the sandbox's "The stuck transaction" experiment teaches.

## What the user gets

### A. Fee levels (a section of a new Explore tab, "Fee market")
1. **How much is waiting at each fee rate.** A compact bar chart of the mempool's fee histogram: virtual bytes
   waiting per fee-rate band, on a log-ish axis. Plain-English caption ("about 34 MB is waiting; one block holds
   about 1 MB").
2. **What a fee buys.** A short table: *to be in the next block / within about 30 minutes / within about an hour,
   pay at least X sat/vB*, derived from the projected blocks. One line on what a virtual byte is.
3. **Calm network note.** When the mempool is nearly empty (as at the time of writing, with rates around
   0.14 sat/vB), say so: "nothing is competing for space, so the minimum fee confirms in the next block."
   Do not show a wall of identical numbers.
4. A link to the sandbox experiment "The stuck transaction" ("see this happen in a safe chain").

### B. Watch a transaction
1. Paste a txid (also reachable from the Decode page's header for an unconfirmed transaction).
2. While unconfirmed, show:
   - fee, size, **effective fee rate** (takes unconfirmed parents/children into account, the CPFP rate),
   - **forecast block**: "projected to be mined in block N+1 of the queue" (1 = the next block),
   - **rough time**: "about 10 minutes" (blocks average 10 minutes but arrive randomly, so show a range, not a
     promise),
   - how much is ahead of it (virtual bytes of higher-paying transactions),
   - first seen time.
3. **Updates by itself, slowly**: poll about every 30 seconds while the tab is visible, pause when it is hidden,
   stop when confirmed. Refresh the shared fee histogram at most once a minute. One small "last updated" line
   and a manual refresh button.
4. **When confirmed**: show the block (height, hash, link to the Blocks page), the time, and a live
   confirmation count (stop updating at 6, with a line about why people wait for several confirmations).
   Change the browser tab title when confirmed so it is noticed from another tab.
5. **If the transaction disappears**: say what probably happened (replaced by a higher-fee version, dropped, or
   never seen). If the transaction was replaced, show the replacement (mempool.space lists replacements).
6. Unknown or malformed txid: a clear message.

## Out of scope
Projected-block visuals, push/desktop notifications (maybe later), watching several transactions at once, the
whole-network "interesting" feed (see M8.2).

## Data (checked against the live API on 2026-12-13)
All `https://mempool.space/api`, CORS-enabled, as the rest of Explore already uses.

| Need | Endpoint | Notes |
| --- | --- | --- |
| Histogram | `GET /mempool` | `fee_histogram` as `[rate, vsize]` pairs, plus `count` and `vsize` |
| What a fee buys | `GET /v1/fees/mempool-blocks`, `GET /v1/fees/recommended` | per projected block: `feeRange`, `medianFee`, `blockVSize` |
| Status | `GET /tx/:txid/status` | `confirmed`, `block_height`, `block_hash`, `block_time` |
| Effective rate | `GET /v1/cpfp/:txid` | `effectiveFeePerVsize` |
| First seen | `GET /v1/transaction-times?txId[]=` | unix time |
| Replacements | `GET /v1/replacements` | recent replacement trees |

**Note:** fee rates are fractional. Do not round to whole sat/vB or assume a 1 sat/vB floor on the real network
(the sandbox's own policy still uses 1 sat/vB).

## Design
- New `data/src/feeMarket.ts`: a `FeeMarketSource` interface (implemented by the mempool.space client) and **pure
  functions** that turn API responses into the numbers above: `queuePosition(effectiveRate, histogram)`
  (bytes ahead, projected block index = floor(bytesAhead / blockVSize) + 1) and `whatAFeeBuys(blocks)`.
  The ChainSource note in `docs/PLAN.md` still holds: nothing here is mempool.space-specific beyond the client.
- App: new Explore tab "Fee market" with the two sections, a `useWatch(txid)` hook that owns polling,
  visibility pause and cleanup.
- Beginner copy written by Claude, in the voice of the other pages.

## Tests
- Pure functions against **recorded real API responses** saved under `data/src/fixtures/` (a congested and a calm
  one if possible; otherwise a hand-built histogram clearly labelled as such).
- Position math: boundary cases (rate equal to a bucket, empty mempool, fractional rates, a transaction above
  every bucket → block 1).
- Watch state machine with a fake source: unconfirmed → position changes → confirmed → count stops at 6;
  disappeared → replaced; malformed txid; polling stops on unmount and pauses when hidden.

## Done when
Paste the txid of a fresh real payment: the page shows its forecast block and rough time, updates without
interaction, and flips to "confirmed in block N" when it is mined. The fee-level section reads sensibly in both a
calm and a congested market. Typecheck, tests and build pass.

## Open questions
- Optional browser notification on confirmation (needs a permission prompt): include now or later?
- How to word the time estimate honestly (the 10-minute average hides a wide spread).
