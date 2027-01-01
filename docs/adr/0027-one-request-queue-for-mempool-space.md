# ADR 0027: One request queue for mempool.space, and the Blocks list in one request

- **Status:** accepted
- **Date:** 2026-12-31 (#28); amends ADR 0008

## Context
ADR 0008 asks for one request at a time and backing off when the API asks. Only the Interesting tab backed off, and the
three clients did not know about each other. The Blocks list, the first page a visitor sees, sent 31 requests, up to 20 at
once. mempool.space does not publish its limits, and its docs say that repeatedly exceeding them can get a visitor banned.

Measured on one fast connection (2026-12-31, one run each): those 31 requests took 0.19 s as they were, 0.46 s with a limit
of four, and 1.63 s strictly one at a time. `GET /blocks` took 0.05 s. A full block took 1.1 s.

## Decision
- **One queue for the whole site** (`data/src/apiClient.ts`), strictly one request in flight. All three clients use it.
- **Two priorities:** the page being viewed goes before the Interesting scan, which goes on after its tab is left.
- **On 429 the whole queue pauses,** for `Retry-After` or 5 s doubling, 60 s at most. After 3 retries, the request and
  everything queued fail together, so that they do not each start their own retries.
- **Each request gets 30 s** from when it is sent, on every page.
- **A new endpoint, `GET /blocks`,** lists the newest 10 blocks, through an optional `ChainSource.getRecentBlocks`. Each
  header is rebuilt from the fields and must hash to the block's id, and each block must be the parent of the one above it.
  The counts are the API's word, as before.
- **Leaving a page drops its requests,** through an optional `ChainSource.withSignal`. The shared mempool snapshot and the
  Interesting scan are not dropped.
- **A failed request that is not a readable 429 is not retried.** Normal replies do not expose `Retry-After` to a web page,
  and a 429 without cross-origin headers would look the same as being offline. We do not know which mempool.space sends,
  and do not provoke one to find out. The message names both possibilities.

## Consequences
- The Blocks list takes one request instead of 31.
- Looking up many inputs is slower: one at a time instead of four.
- A page can wait behind one block download of the scan: about a second here, longer on a slow connection.
- A connection too slow to fetch a 1 to 2 MB block in 30 s can no longer check a block. Before, it could wait.
- If the browser cannot read mempool.space's 429s, the back-off never runs, and sending one request at a time is the only
  protection.
- The queue is per browser tab. Two tabs send two requests at once.

## Revisit if
A real 429 is seen, and shows what a browser can read; lookups feel too slow; or `/blocks` changes.
