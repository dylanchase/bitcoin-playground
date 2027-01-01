import { describe, expect, it } from "vitest";
import { createApiClient } from "./apiClient";
import { createMempoolSpaceSource } from "./mempoolSpace";

function stubFetch(routes: Record<string, () => Response>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    const route = routes[url];
    return route ? route() : new Response("not found", { status: 404 });
  }) as typeof fetch;
}

describe("mempool.space source", () => {
  const base = "https://example.test/api";

  it("reads the tip height and block hash", async () => {
    const source = createMempoolSpaceSource(createApiClient({
      baseUrl: base,
      fetch: stubFetch({
        [`${base}/blocks/tip/height`]: () => new Response("900000"),
        [`${base}/block-height/0`]: () => new Response("00000000deadbeef"),
      }),
    }));
    expect(await source.getTipHeight()).toBe(900000);
    expect(await source.getBlockHash(0)).toBe("00000000deadbeef");
  });

  it("converts a raw block to hex", async () => {
    const source = createMempoolSpaceSource(createApiClient({
      baseUrl: base,
      fetch: stubFetch({
        [`${base}/block/abc/raw`]: () => new Response(Uint8Array.of(0x01, 0xff, 0x00)),
      }),
    }));
    expect(await source.getBlockHex("abc")).toBe("01ff00");
  });

  it("throws on HTTP errors", async () => {
    const source = createMempoolSpaceSource(createApiClient({ baseUrl: base, fetch: stubFetch({}) }));
    await expect(source.getTxHex("nope")).rejects.toThrow(/404/);
  });
});
