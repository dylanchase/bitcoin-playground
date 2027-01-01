export const MEMPOOL_SPACE_MAINNET = "https://mempool.space/api";

/** How many times in a row to wait and try again when the API says "too many requests" (HTTP 429). */
export const MAX_RETRIES = 3;
/** The first wait when the API does not say how long; it doubles each time. */
export const FIRST_BACKOFF_SECONDS = 5;
/** Never wait longer than this for one retry. */
export const MAX_BACKOFF_SECONDS = 60;
/** Give up on one request after this long, so a stalled download cannot hold up the whole site. Blocks are 1 to 2 MB. */
export const REQUEST_TIMEOUT_MS = 30_000;

/** `page`: someone is looking at a page that needs this. `background`: it can wait until no page needs anything. */
export type Priority = "page" | "background";

export interface RequestOptions {
  /** Drops the request if it is still queued, and aborts it if it was sent. */
  signal?: AbortSignal;
  priority?: Priority;
}

/** Asks the API for things. The API's replies come back whole: the body has already arrived. */
export interface Requester {
  /** The reply, or null when the API says it has no such thing (404). Other failures throw. */
  get(path: string): Promise<Response | null>;
  /** Like `get`, but a 404 throws too. */
  need(path: string): Promise<Response>;
  /** The same queue, with these options on every request. */
  with(options: RequestOptions): Requester;
}

/** The queue is paused because the API asked us to slow down. */
export interface ApiWait {
  seconds: number;
}

export interface ApiClient extends Requester {
  /** The current pause, or null. The same object for as long as the pause lasts. */
  getWait(): ApiWait | null;
  /** Calls back whenever a pause starts or ends. Returns a function that unsubscribes. */
  subscribe(listener: () => void): () => void;
}

/** The API kept saying "too many requests". Asking for something else now would only make it worse. */
export class RateLimitedError extends Error {
  override name = "RateLimitedError";
}

export interface ApiClientOptions {
  /** Swap in another network, e.g. "https://mempool.space/signet/api". */
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  /** What to say when giving up. The app passes its own wording. */
  text?: { rateLimited: string; unreachable: string; timedOut: (seconds: number) => string };
}

/** How long to wait before retry number `attempt` (0-based): the server's Retry-After if it gave one, else doubling. */
export function backoffSeconds(attempt: number, retryAfter: string | null): number {
  const asked = retryAfter !== null && /^\d+$/.test(retryAfter.trim()) ? Number(retryAfter) : NaN;
  const seconds = Number.isFinite(asked) && asked > 0 ? asked : FIRST_BACKOFF_SECONDS * 2 ** attempt;
  return Math.min(MAX_BACKOFF_SECONDS, seconds);
}

/** For a lookup the caller can do without: null if it fails. Still throws when rate limited, so the caller stops asking. */
export async function orNull<T>(lookup: Promise<T>): Promise<T | null> {
  try {
    return await lookup;
  } catch (e) {
    if (e instanceof RateLimitedError) throw e;
    return null;
  }
}

interface Job {
  path: string;
  signal?: AbortSignal;
  resolve: (res: Response) => void;
  reject: (error: unknown) => void;
}

/**
 * The one way to the public API. Requests from everywhere on the site wait in one queue and are sent one at a time, those
 * for the page being viewed first. When the API says "too many requests" the whole queue pauses, then goes on.
 *
 * In a browser a 429 may be unreadable: without cross-origin headers on the reply, `fetch` just fails as it does when
 * offline. That is not retried, and the message mentions both possibilities. See ADR 0027.
 */
export function createApiClient(options: ApiClientOptions = {}): ApiClient {
  const baseUrl = (options.baseUrl ?? MEMPOOL_SPACE_MAINNET).replace(/\/$/, "");
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const sleep = options.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const text = options.text ?? { rateLimited: `HTTP 429, still after ${MAX_RETRIES} retries`, unreachable: "the request failed (offline, or refused)", timedOut: (s) => `no answer after ${s} seconds` };

  const queues: Record<Priority, Job[]> = { page: [], background: [] };
  let running = false;
  /** 429 replies in a row, while there has been something to send. */
  let refusals = 0;
  let wait: ApiWait | null = null;
  const listeners = new Set<() => void>();
  const setWait = (next: ApiWait | null) => {
    wait = next;
    listeners.forEach((l) => l());
  };

  /**
   * One fetch that gives up after timeoutMs. The body is read inside the time limit too: fetch resolves when the headers
   * arrive, and a block download that stalls halfway must not hang.
   */
  async function send({ path, signal }: Job): Promise<Response> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort);
    try {
      const res = await doFetch(`${baseUrl}${path}`, { signal: controller.signal });
      const body = await res.arrayBuffer();
      return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
    } catch {
      signal?.throwIfAborted();
      if (timedOut) throw new Error(text.timedOut(Math.round(timeoutMs / 1000)));
      throw new Error(text.unreachable);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  async function run() {
    if (running) return;
    running = true;
    for (;;) {
      const queue = queues.page.length > 0 ? queues.page : queues.background;
      const job = queue.shift();
      if (!job) break;
      try {
        const res = await send(job);
        if (res.status !== 429) {
          refusals = 0;
          job.resolve(res);
          continue;
        }
        if (refusals < MAX_RETRIES) {
          const seconds = backoffSeconds(refusals++, res.headers.get("Retry-After"));
          // Back to the front of its queue, where it can still be cancelled during the wait.
          if (job.signal?.aborted) job.reject(job.signal.reason);
          else queue.unshift(job);
          setWait({ seconds });
          await sleep(seconds * 1000);
          setWait(null);
          continue;
        }
        // Everything waiting would be refused too. Fail it all now, rather than let each one start its own retries.
        refusals = 0;
        for (const j of [job, ...queues.page.splice(0), ...queues.background.splice(0)]) j.reject(new RateLimitedError(text.rateLimited));
      } catch (e) {
        job.reject(e);
      }
    }
    // Nothing is left to retry, so the next refusal, perhaps much later, starts from a short wait again.
    refusals = 0;
    running = false;
  }

  function request(path: string, { signal, priority = "page" }: RequestOptions): Promise<Response> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      const queue = queues[priority];
      const onAbort = () => {
        const i = queue.indexOf(job);
        if (i < 0) return; // already sent: send() aborts it
        queue.splice(i, 1);
        reject(signal!.reason);
      };
      const done = <T>(settle: (value: T) => void) => (value: T) => {
        signal?.removeEventListener("abort", onAbort);
        settle(value);
      };
      const job: Job = { path, signal, resolve: done(resolve), reject: done(reject) };
      signal?.addEventListener("abort", onAbort);
      queue.push(job);
      void run();
    });
  }

  function requester(defaults: RequestOptions): Requester {
    async function get(path: string): Promise<Response | null> {
      const res = await request(path, defaults);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`${path.split("?")[0]}: HTTP ${res.status}`);
      return res;
    }
    return {
      get,
      async need(path) {
        const res = await get(path);
        if (!res) throw new Error(`${path.split("?")[0]}: HTTP 404`);
        return res;
      },
      with: (more) => requester({ ...defaults, ...more }),
    };
  }

  return {
    ...requester({}),
    getWait: () => wait,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
