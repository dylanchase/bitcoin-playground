# Be gentle with mempool.space on every page

Issue #28. Plan agreed 2026-12-31, including the new `GET /blocks` endpoint. Decisions: ADR 0027.

## Why
CLAUDE.md and ADR 0008 say: one request at a time, and back off on HTTP 429. Only the Interesting tab's client backs off,
and nothing coordinates the three clients in `data/src/`. mempool.space does not publish its limits, and its docs say that
repeatedly exceeding them can get a visitor banned.

## Measured
Browser pane, one fast connection, 2026-12-31. HTTP cache off, one run each, so treat these as rough.

| Blocks list | Requests | At once | First row could show | Complete |
| --- | --- | --- | --- | --- |
| Today | 31 | 20 | 0.14 s | 0.19 s |
| Limit of four | 31 | 4 | 0.21 s | 0.46 s |
| Strictly one | 31 | 1 | 0.75 s | 1.63 s |
| `GET /blocks` | 1 | 1 | 0.05 s | 0.05 s |

- Strictly one costs 31 round trips, so it scales with latency: about 6 s at 200 ms each (calculated, not measured).
- In development React's StrictMode loads the list twice: 62 requests, up to 40 at once.
- One full block (1.57 MB) took 1.1 s.

## What changes

### A. One shared request queue (data)
- A new client in `data/src/` owns `fetch`, the queue, the timeout and the back-off. The three existing clients keep their
  interfaces and get their responses from it. `app/src/source.ts` creates the one instance.
- **One request in flight for the whole site.**
- **Two priorities.** Requests for the page being viewed go before those of the Interesting scan, which keeps running after
  you leave its tab. A request already in flight is not interrupted, so the longest wait behind the scan is one block.
- "Still rate limited" is its own error type, so that optional lookups (CPFP, first seen, replacement) stop too, instead of
  each starting new retries.
- The limit is inside the mempool.space client, not in `fetchRecentBlocks` or `resolvePrevouts`, so the sandbox is unaffected.

### B. Back-off
- On 429 the whole queue pauses, then the same request is retried: up to 3 times, using `Retry-After` if readable, else 5 s
  doubling, 60 s cap (the Interesting tab's rules today).
- After the last retry, that request **and everything queued** fail with the "slow down" message. Otherwise each queued
  request would start its own round of retries.
- **A browser may not be able to see a 429.** Normal responses allow cross-origin reading but do not expose `Retry-After`,
  so the page cannot read it. If a 429 comes without `Access-Control-Allow-Origin`, `fetch` just rejects, as it does when
  offline. Whether mempool.space's does is unknown, and we will not provoke one to find out. So a
  failed request is not retried, and the message names both possibilities: offline, or limited.
- Timeout: 30 s per request, counted from when it is sent, not queued. It now covers every page, so that one stalled
  request cannot block the site.

### C. The Blocks list asks once
- `ChainSource` gets an optional `getRecentBlocks?()`. The mempool.space client implements it with `GET /blocks`, which
  returned the newest 10 blocks. The sandbox does not implement it and keeps today's path.
- **Nothing is trusted that was not before.** The reply has all six header fields. We rebuild the 80-byte header, hash it,
  and refuse the list if a hash differs from the block's id. (Checked on a live reply: 10 of 10 matched.) Transaction
  count, size and weight are the API's word, as they are today.
- We also check that each block points to the next one in the list.

### D. Requests for a page you have left
- Leaving a page, or choosing another block, transaction or input, drops its queued requests and aborts the one in flight.
- Never cancelled: the shared mempool snapshot (other pages use it) and the Interesting scan (it continues by design).

### E. What the page says
- One line under the Explore tabs while the queue is paused: "mempool.space asked us to slow down. Waiting 5 seconds, then
  trying again." It goes away when requests resume. The Interesting tab keeps its own record of waits.
- When the parents-and-children (CPFP) lookup fails, the watch panel and Recreate say it could not be checked, instead of
  silently showing the payment's own rate. A 404 there still means "none known".
- All text in `app/src/content/`.

## Not in scope
- New polling, or changes to how often pages poll.
- Reusing data across pages beyond the mempool snapshot.

## Tests
Fake `fetch`, `sleep` and timers: no real waiting, and never a real 429.
- Never more than one request in flight, across all three clients together.
- Page requests overtake waiting scan requests; order is kept within a priority.
- 429: waits, retries, honours `Retry-After`, gives up after 3, and fails the queue. Afterwards the queue works again.
- A failure, a 404 or a timeout does not stop the queue. Time spent queued does not count towards the timeout.
- Cancelled requests are never sent; an aborted one frees the queue; shared snapshot requests survive.
- `/blocks`: a recorded real reply gives the same summaries as the header path. A changed field, or a broken link between
  blocks, is refused.
- The sandbox source makes the same calls as before.
- Browser: request counts on each Explore page against the live API; the waiting line, with a fake `fetch`.

## Records to update in the same PR
- A new ADR amending ADR 0008 (and 0008's Status line).
- PLAN.md: "What's next". The `data/src/types.ts` comment that calls the sandbox source "(later)" is a separate loose end.
