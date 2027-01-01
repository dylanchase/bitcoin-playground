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

  it("reads the block a transaction is in, and only calls it unconfirmed when the API does", async () => {
    const source = createMempoolSpaceSource(createApiClient({
      baseUrl: base,
      fetch: stubFetch({
        // The first reply as recorded on 2027-01-01 for f7fdd091…; the others are hand-built.
        [`${base}/tx/mined/status`]: () => Response.json({ confirmed: true, block_height: 156401, block_hash: "00000000000004053f39ea7e86a4208c0dd121c9a2b520fc0b6b127681687c64", block_time: 1323217936 }),
        [`${base}/tx/waiting/status`]: () => Response.json({ confirmed: false }),
        [`${base}/tx/odd/status`]: () => Response.json({}),
      }),
    }));
    expect(await source.getTxHeight!("mined")).toBe(156401);
    expect(await source.getTxHeight!("waiting")).toBeNull();
    await expect(source.getTxHeight!("odd")).rejects.toThrow(/which block/);
    await expect(source.getTxHeight!("missing")).rejects.toThrow(/404/);
  });

  it("throws on HTTP errors", async () => {
    const source = createMempoolSpaceSource(createApiClient({ baseUrl: base, fetch: stubFetch({}) }));
    await expect(source.getTxHex("nope")).rejects.toThrow(/404/);
  });
});
