/** What the site says about the public API itself, on any Explore page. */

/** When asking failed for good. `unreachable` covers a refusal too: a browser often cannot tell one from being offline. */
export const API_ERRORS = {
  rateLimited: "mempool.space is still asking us to slow down, so we stopped asking. Wait a minute before you try again.",
  unreachable: "Could not reach mempool.space. You may be offline, or it may be limiting requests.",
  timedOut: (seconds: number) => `mempool.space did not answer within ${seconds} seconds. It may be busy, or your connection slow.`,
};

/** Shown on every Explore page while nothing is being sent. */
export function apiWaitText(seconds: number): string {
  return `mempool.space asked us to slow down. Waiting ${seconds} seconds, then trying again.`;
}

/** The Interesting page's own record of a wait during its scan. */
export function apiWaitedNote(seconds: number): string {
  return `The API asked us to slow down, so we waited ${seconds} seconds before asking again.`;
}
