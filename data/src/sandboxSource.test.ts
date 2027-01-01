import { describe, expect, it } from "vitest";
import { buildPayment, createWallet, SandboxChain } from "@playground/sim";
import { fetchAndCheckBlock, fetchRecentBlocks, fetchStaleBlocks } from "./blocks";
import { createApiClient } from "./apiClient";
import { createMempoolSpaceSource } from "./mempoolSpace";
import { createSandboxSource } from "./sandboxSource";

describe("the sandbox as a chain source", () => {
  it("serves blocks and transactions in the same shape as the real chain", async () => {
    const alice = createWallet("alice");
    const bob = createWallet("bob");
    const chain = new SandboxChain();
    chain.mine(alice.script, 101);
    const p = buildPayment(chain, alice, { to: bob.address, amount: 100_000_000n, feeRate: 2 });
    chain.submitTransaction(p.tx);
    const source = createSandboxSource(chain);

    expect(await source.getTipHeight()).toBe(101);
    expect(await source.getMempoolTxids()).toHaveLength(1);
    const recent = await fetchRecentBlocks(source, 3);
    expect(recent.map((b) => b.height)).toEqual([101, 100, 99]);

    chain.mine(alice.script);
    const hash = await source.getBlockHash(102);
    const loaded = await fetchAndCheckBlock(source, hash, 102, { powLimitBits: 0x207fffff });
    expect(loaded.analysis.valid).toBe(true);
    expect(loaded.block.transactions).toHaveLength(2);
    const stats = await source.getBlockStats(hash);
    expect(stats.weight).toBe(loaded.analysis.weight);
    expect(await source.getTxHex(loaded.analysis.txids[1]!)).toMatch(/^02000000/);
    await expect(source.getBlockHash(500)).rejects.toThrow(/not found/);
  });

  it("lists stale blocks, highest first, with the block that won and how much was checked", async () => {
    const alice = createWallet("alice");
    const carol = createWallet("carol");
    const chain = new SandboxChain();
    chain.mine(alice.script, 5);
    const source = createSandboxSource(chain);
    expect(await source.getStaleBlocks!()).toEqual([]);

    const rival = chain.fork();
    const [lost1, lost2] = chain.mine(alice.script, 2);
    const won = rival.mine(carol.script, 3);
    won.forEach((b) => chain.submitBlock(b.block));
    expect(chain.tip.hash).toBe(won[2]!.hash);
    expect(await source.getStaleBlocks!()).toEqual([
      { hash: lost2!.hash, height: 7, winner: won[1]!.hash, checked: "full" },
      { hash: lost1!.hash, height: 6, winner: won[0]!.hash, checked: "full" },
    ]);

    // A stale block's hash still opens it, and the list comes with headers to show.
    expect(await source.getBlockHeaderHex(lost1!.hash)).toHaveLength(160);
    const listed = await fetchStaleBlocks(source);
    expect(listed!.map((s) => s.header.prevBlockHash)).toEqual([lost1!.hash, won[0]!.block.header.prevBlockHash]);
    expect(listed![0]!.stats.txCount).toBe(1);
  });

  it("is something only the sandbox offers: the real chain's source has no such list", async () => {
    const real = createMempoolSpaceSource(createApiClient());
    expect(real.getStaleBlocks).toBeUndefined();
    expect(await fetchStaleBlocks(real)).toBeNull();
  });
});
