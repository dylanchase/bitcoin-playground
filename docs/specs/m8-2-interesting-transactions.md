# M8.2: Interesting transactions

Part of M8. Explore side, real network data. Builds on the block downloading and parsing we already have.

## Why
Seeing what people actually do with Bitcoin is the best way to learn that scripts and transactions are more than
"A pays B". A feed of unusual real transactions, each with a one-line explanation of why it is unusual, links the
Decode and Step-through tools to real life.

## What the user gets
A new Explore tab, **"Interesting"**, listing notable transactions from the **most recent blocks** (plus recent replacements, below) (default the last
6, about an hour; adjustable up to a limit). Each entry shows the txid, block, why it was picked, a plain-English
line, and buttons to **Decode it** or, where it applies, **Step through its spend**. Grouped by category:

| Category | How it is picked (thresholds are named constants, tune after seeing real data) |
| --- | --- |
| **Big movers** | Largest total output value (labelled "up to X BTC": change cannot be told from payment) |
| **Many outputs** | Batch payments: the most outputs (at least 50 outputs, coinbase excluded) |
| **Many inputs** | Consolidations: the most inputs (at least 100) |
| **Messages and data** | `OP_RETURN` outputs; show the text if it is printable UTF-8, else size and a hex preview |
| **Unusual scripts** | Bare multisig, P2SH/P2WSH multisig (show m-of-n), Taproot script-path spends, scripts with `OP_CHECKLOCKTIMEVERIFY` / `OP_CHECKSEQUENCEVERIFY`, non-standard outputs, non-zero `nLockTime`, large witness data |
| **Oddly high fees** | Fee more than a fixed amount, or a fee rate far above the block's median: the "paid 5 BTC in fees by mistake" kind |
| **Old coins waking up** | Spends coins untouched for at least 5 years (about 262,800 blocks), with the age shown |
| **Replaced transactions** | Recent replacements: a transaction that took the place of an unconfirmed one. Shows old and new side by side (fee rate, fee, size, extra fee paid, seconds between them) and whether it was a **full-RBF** replacement (the old one never signalled that it could be replaced). Plain-English line, for example "Replaced after 18 seconds, with the fee doubled." Describe the usual reasons (fee bump, batching, double-spend attempt) without claiming which one it was |

An empty category says so and why ("none in these blocks"). A short explainer at the top says that "interesting" is
a heuristic, not a verdict.

## Replaced transactions: details
- **Source:** `GET /v1/replacements` returns only the **latest 25** replacement trees, each with the new transaction, the
  ones it replaced (fee, rate, vsize, value), the seconds between them and a `fullRbf` flag. Checked 2026-12-13
  (4 of 25 were full-RBF). Say plainly that it is a recent sample from one site's view of the mempool, not a history.
- **Unlike the other categories this one comes from the mempool, not from blocks.** It is loaded with the same
  **Refresh button** as the rest of the tab, not on a timer (a browsing page, not a waiting page).
- **Decode buttons** for both the old and new version. An old version that is no longer in the mempool may only be
  decodable if the API still serves it; show a clear message if not.
- Pure summary function (rate change, extra fee, delay, one-line text, full-RBF note) tested against recorded real
  responses.
- Teaching context: the full-RBF note links to the experiment fix tracked in its own ticket (#3).

## Out of scope
Scanning the unconfirmed mempool for anything other than replacements (the public API only exposes the latest handful of transactions), whole-network
analytics such as "share of all bitcoin older than N years" (needs the full set of unspent coins), labelling who
owns an address, saving history between visits.

## Data and cost
- **One request per block**: download the block hex (already done by the Blocks page) and parse it locally with the
  engine. Output counts, input counts, scripts, `OP_RETURN` and `nLockTime` all come from this, with no further
  requests. Blocks never change, so **cache by block hash**.
- **Input values and ages need lookups**, so they are done only for a **shortlist** (for example the top ~20 big
  movers and the ones with few inputs): for each input, fetch the previous transaction's status
  (`GET /tx/:txid/status`, `block_height`). Age = current height minus that height. Keep a request budget (about 40
  per refresh), cache results, and say when the budget cut a category short.
- **Fee anomalies** need every input value, which a full scan would make far too many requests. Plan: the coinbase
  already tells us the block's total fees (output total minus subsidy, which the engine computes). Only for a block
  whose total fees look unusual (several times the recent median) page through
  `GET /block/:hash/txs/:start` (25 per page, includes `fee`) to find the culprit. Needs confirming that it behaves
  well in practice; if not, ship the other six categories first.
- Be gentle with the API: sequential requests, no parallel storms, handle `429` by backing off with a visible note.

## Design
- Pure detectors in a new `engine/src/interesting.ts` (or `data/src/interesting.ts` if they need `ChainSource`):
  `scanBlock(block) -> Finding[]` for everything computable from the block alone, and a separate async step in
  `data` for the lookups (age, fees). Each `Finding` has `{ kind, txid, score, facts, why }`.
- App: tab with grouped cards, a loading state that fills in as blocks arrive, and cached results.
- Beginner copy written by Claude, one `why` template per category.

## Tests
- Each detector tested with **real transactions found in real blocks** (add small fixtures after scanning real blocks
  for a positive example per category; none invented), plus negatives (ordinary payments must not be flagged).
- Printable-text decoding of `OP_RETURN` (UTF-8, binary, empty, oversized).
- Multisig m-of-n extraction and Taproot script-path detection against known real spends (the fixtures from earlier
  milestones may already contain some).
- Age arithmetic and the request budget with a fake source.

## Done when
Opening the tab shows real findings from the latest blocks in every category that has any, each with a clear reason
and working Decode / Step-through links; an old-coins finding shows a plausible age; the page stays within the
request budget and reads sensibly when a category is empty. Typecheck, tests and build pass.

## Open questions
- Initial thresholds (outputs, inputs, fees, "big"): decide from a first scan of real blocks.
- Whether fee anomalies make the first release (see above).
- Later additions the author mentioned: more categories can be added as detectors without redesign.
