import { describe, expect, it } from "vitest";
import { buildPayment, createWallet, SandboxChain } from "@playground/sim";
import { fetchAndCheckBlock, fetchRecentBlocks } from "./blocks";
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
});
