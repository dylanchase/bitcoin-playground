import { describe, expect, it } from "vitest";
import { backoffSeconds, createApiClient, orNull, RateLimitedError, type ApiClientOptions } from "./apiClient";
import { createMempoolSpaceSource } from "./mempoolSpace";
import { createMempoolSpaceFeeMarket } from "./mempoolSpaceFeeMarket";
import { createMempoolSpaceInteresting } from "./mempoolSpaceInteresting";

/** Lets every promise that can settle do so. No real waiting: the clients below never use a real timer to wait. */
const settle = () => new Promise<void>((r) => setTimeout(r, 0));

/** A fake API whose replies are given by hand, and which notes how many requests were open at once. */
function fakeApi(options: Partial<ApiClientOptions> = {}) {
  const sent: string[] = [];
  const open: { path: string; reply: (r: Response) => void; fail: (e: unknown) => void }[] = [];
  const sleeps: { ms: number; wake: () => void }[] = [];
  let most = 0;
  const api = createApiClient({
    baseUrl: "",
    fetch: (url, init) =>
      new Promise((resolve, reject) => {
        const entry = { path: String(url), reply: (r: Response) => finish(() => resolve(r)), fail: (e: unknown) => finish(() => reject(e)) };
        const finish = (then: () => void) => {
          open.splice(open.indexOf(entry), 1);
          then();
        };
        sent.push(entry.path);
        open.push(entry);
        most = Math.max(most, open.length);
        init?.signal?.addEventListener("abort", () => entry.fail(new DOMException("aborted", "AbortError")));
      }),
    sleep: (ms) => new Promise<void>((wake) => sleeps.push({ ms, wake })),
    ...options,
  });
  return {
    api,
    sent,
    open,
    sleeps,
    most: () => most,
    async reply(body = "ok", status = 200, headers: Record<string, string> = {}) {
      open[0]!.reply(new Response(body, { status, headers }));
      await settle();
    },
    async wake() {
      sleeps.shift()!.wake();
      await settle();
    },
  };
}
const outcome = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e);

describe("the request queue", () => {
  it("sends one request at a time, in order", async () => {
    const t = fakeApi();
    const all = Promise.all(["/a", "/b", "/c"].map((p) => t.api.need(p).then((r) => r.text())));
    await settle();
    expect(t.sent).toEqual(["/a"]);
    await t.reply("A");
    expect(t.sent).toEqual(["/a", "/b"]);
    await t.reply("B");
    await t.reply("C");
    expect(await all).toEqual(["A", "B", "C"]);
    expect(t.most()).toBe(1);
  });

  it("is shared by all three mempool.space clients", async () => {
    const t = fakeApi();
    const all = Promise.all([
      createMempoolSpaceSource(t.api).getTipHeight(),
      createMempoolSpaceFeeMarket(t.api).getTipHeight(),
      createMempoolSpaceInteresting(t.api).getTipHeight(),
    ]);
    for (const n of ["1", "2", "3"]) {
      await settle();
      expect(t.open).toHaveLength(1);
      await t.reply(n);
    }
    expect(await all).toEqual([1, 2, 3]);
    expect(t.most()).toBe(1);
  });

  it("sends page requests before waiting background ones, without interrupting the one in flight", async () => {
    const t = fakeApi();
    const scan = t.api.with({ priority: "background" });
    const all = Promise.all([scan.need("/scan1"), scan.need("/scan2"), t.api.need("/page1"), t.api.need("/page2")]);
    for (let i = 0; i < 4; i++) await t.reply();
    await all;
    expect(t.sent).toEqual(["/scan1", "/page1", "/page2", "/scan2"]);
  });

  it("keeps going after a failure, a 404 and a server error", async () => {
    const t = fakeApi();
    const results = Promise.all([outcome(t.api.need("/offline")), t.api.get("/none"), outcome(t.api.need("/none?x=1")), outcome(t.api.get("/broken")), outcome(t.api.need("/fine"))]);
    t.open[0]!.fail(new TypeError("Failed to fetch"));
    await settle();
    await t.reply("", 404);
    await t.reply("", 404);
    await t.reply("", 500);
    await t.reply();
    const [offline, none, needed, broken, fine] = await results;
    expect(offline).toMatchObject({ message: expect.stringMatching(/offline/) });
    expect(none).toBeNull();
    expect(needed).toMatchObject({ message: "/none: HTTP 404" });
    expect(broken).toMatchObject({ message: "/broken: HTTP 500" });
    expect(fine).toBe("ok");
    expect(t.sleeps).toEqual([]); // none of these is a reason to wait or to ask again
    expect(t.sent).toHaveLength(5);
  });
});

describe("backing off", () => {
  it("pauses the whole queue on 429, says so, and sends the same request again", async () => {
    const t = fakeApi();
    const waits: (number | null)[] = [];
    t.api.subscribe(() => waits.push(t.api.getWait()?.seconds ?? null));
    const all = Promise.all([t.api.need("/a"), t.api.need("/b")]);
    await t.reply("", 429, { "Retry-After": "7" });
    expect(t.sleeps.map((s) => s.ms)).toEqual([7000]);
    expect(t.open).toEqual([]);
    const late = t.api.need("/c"); // asked during the pause: waits too
    await settle();
    expect(t.open).toEqual([]);
    await t.wake();
    await t.reply("", 429);
    expect(t.sleeps.map((s) => s.ms)).toEqual([10_000]); // no Retry-After: 5 × 2^1
    await t.wake();
    for (let i = 0; i < 3; i++) await t.reply();
    await all;
    await late;
    expect(t.sent).toEqual(["/a", "/a", "/a", "/b", "/c"]);
    expect(waits).toEqual([7, null, 10, null]);
  });

  it("gives up after three retries, and fails everything queued instead of retrying each", async () => {
    const t = fakeApi({ text: { rateLimited: "slow down", unreachable: "", timedOut: () => "" } });
    const results = Promise.all([t.api.need("/a"), t.api.need("/b"), t.api.with({ priority: "background" }).need("/c")].map(outcome));
    for (let i = 0; i < 3; i++) {
      await t.reply("", 429);
      await t.wake();
    }
    await t.reply("", 429);
    for (const r of await results) {
      expect(r).toBeInstanceOf(RateLimitedError);
      expect(r).toMatchObject({ message: "slow down" });
    }
    expect(t.sent).toEqual(["/a", "/a", "/a", "/a"]);
    // Asking again later works, with a full set of retries.
    const again = t.api.need("/d");
    await t.reply("", 429);
    expect(t.sleeps.map((s) => s.ms)).toEqual([5000]);
    await t.wake();
    await t.reply();
    expect((await again).status).toBe(200);
  });

  it("starts from a short wait again after a good reply", async () => {
    const t = fakeApi();
    const all = Promise.all([t.api.need("/a"), t.api.need("/b")]);
    await t.reply("", 429);
    await t.wake();
    await t.reply();
    await t.reply("", 429);
    expect(t.sleeps.map((s) => s.ms)).toEqual([5000]);
    await t.wake();
    await t.reply();
    await all;
  });

  it("starts from a short wait again after the refused request was cancelled and the queue emptied", async () => {
    const t = fakeApi();
    const page = new AbortController();
    const gone = outcome(t.api.with({ signal: page.signal }).need("/gone"));
    for (let i = 0; i < 2; i++) {
      await t.reply("", 429);
      await t.wake();
    }
    await t.reply("", 429);
    page.abort();
    await gone;
    await t.wake();
    const later = t.api.need("/later");
    await t.reply("", 429);
    expect(t.sleeps.map((s) => s.ms)).toEqual([5000]);
    await t.wake();
    await t.reply();
    expect((await later).status).toBe(200);
  });

  it("caps and doubles the wait", () => {
    expect([0, 1, 2, 3].map((a) => backoffSeconds(a, null))).toEqual([5, 10, 20, 40]);
    expect(backoffSeconds(9, null)).toBe(60);
    expect(backoffSeconds(0, "3600")).toBe(60);
    expect(backoffSeconds(0, "Wed, 21 Oct 2026 07:28:00 GMT")).toBe(5); // a date is not followed; the doubling is
  });

  it("an optional lookup may fail, but not by being rate limited", async () => {
    expect(await orNull(Promise.resolve(1))).toBe(1);
    expect(await orNull(Promise.reject(new Error("HTTP 500")))).toBeNull();
    await expect(orNull(Promise.reject(new RateLimitedError("x")))).rejects.toBeInstanceOf(RateLimitedError);
  });
});

describe("cancelling", () => {
  it("never sends a request cancelled while queued", async () => {
    const t = fakeApi();
    const page = new AbortController();
    const shared = t.api.need("/shared");
    const gone = outcome(t.api.with({ signal: page.signal }).need("/gone"));
    const other = t.api.need("/other");
    page.abort();
    expect(await gone).toMatchObject({ name: "AbortError" });
    await t.reply();
    await t.reply();
    await Promise.all([shared, other]);
    expect(t.sent).toEqual(["/shared", "/other"]);
    expect(await outcome(t.api.with({ signal: page.signal }).need("/late"))).toMatchObject({ name: "AbortError" });
    expect(t.sent).toHaveLength(2);
  });

  it("aborts a request in flight, which frees the queue", async () => {
    const t = fakeApi();
    const page = new AbortController();
    const gone = outcome(t.api.with({ signal: page.signal }).need("/block"));
    const next = t.api.need("/next");
    page.abort();
    expect(await gone).toMatchObject({ name: "AbortError" });
    await settle();
    expect(t.sent).toEqual(["/block", "/next"]);
    await t.reply();
    await next;
  });

  it("drops a refused request cancelled during the pause, but still waits the pause out", async () => {
    const t = fakeApi();
    const page = new AbortController();
    const gone = outcome(t.api.with({ signal: page.signal }).need("/gone"));
    await t.reply("", 429);
    page.abort();
    expect(await gone).toMatchObject({ name: "AbortError" });
    const next = t.api.need("/next");
    await settle();
    expect(t.sent).toEqual(["/gone"]);
    await t.wake();
    expect(t.sent).toEqual(["/gone", "/next"]);
    await t.reply();
    await next;
    expect(t.api.getWait()).toBeNull();
  });

  it("keeps the priority when a signal is added", async () => {
    const t = fakeApi();
    const scan = t.api.with({ priority: "background" }).with({ signal: new AbortController().signal });
    const all = Promise.all([t.api.need("/a"), scan.need("/scan"), t.api.need("/b")]);
    for (let i = 0; i < 3; i++) await t.reply();
    await all;
    expect(t.sent).toEqual(["/a", "/b", "/scan"]);
  });
});

describe("the time limit", () => {
  it("gives up on a request that never answers, and goes on with the next", async () => {
    const t = fakeApi({ timeoutMs: 20 });
    const stuck = outcome(t.api.need("/stuck"));
    const next = t.api.need("/next");
    expect(await stuck).toMatchObject({ message: "no answer after 0 seconds" });
    await settle();
    await t.reply();
    await next;
  });

  it("does not count the time spent in the queue", async () => {
    const t = fakeApi({ timeoutMs: 60 });
    const first = t.api.need("/a");
    const second = t.api.need("/b");
    await new Promise((r) => setTimeout(r, 40));
    await t.reply();
    await new Promise((r) => setTimeout(r, 40)); // 80 ms since asking, 40 since sending
    await t.reply();
    await Promise.all([first, second]);
  });

  it("also gives up when the headers arrive but the body stalls", async () => {
    const api = createApiClient({
      timeoutMs: 20,
      fetch: async (_url, init) =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new Uint8Array([1, 2, 3])); // part of a block, then nothing more
              init?.signal?.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
            },
          }),
        ),
    });
    await expect(api.need("/block/x/raw")).rejects.toThrow(/no answer after/);
  });
});
