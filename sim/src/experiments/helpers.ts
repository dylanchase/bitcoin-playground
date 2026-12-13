import type { Payment } from "../wallet";
import { buildPayment, createWallet, walletBalance, type Wallet } from "../wallet";
import { SandboxChain } from "../chain";
import type { Ctx, Observation } from "./types";

export const COIN = 100_000_000n;

export function btc(sats: bigint): string {
  const whole = sats / COIN;
  const frac = (sats % COIN).toString().padStart(8, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${whole}.${frac} BTC`;
}

/** A fresh chain with alice holding mature coins, and the wallets every experiment uses. */
export function standardContext(aliceBlocks = 101): Ctx {
  let clock = 1_800_000_000;
  const chain = new SandboxChain({ now: () => clock++ });
  const w = { alice: createWallet("alice"), bob: createWallet("bob"), carol: createWallet("carol"), miner: createWallet("dave") };
  if (aliceBlocks > 0) chain.mine(w.alice.script, aliceBlocks);
  return { chain, w, memory: {} };
}

export const short = (id: string) => `${id.slice(0, 8)}…${id.slice(-4)}`;

/** One line per wallet that has something to say. */
export function balances(ctx: Ctx, names: string[]): Observation[] {
  return names.map((n) => {
    const b = walletBalance(ctx.chain, ctx.w[n]!);
    const parts = [`${btc(b.spendable)} spendable`];
    if (b.immature > 0n) parts.push(`${btc(b.immature)} still maturing`);
    if (b.incoming > 0n) parts.push(`${btc(b.incoming)} incoming, not in a block yet`);
    if (b.outgoing > 0n) parts.push(`${btc(b.outgoing)} being spent, not in a block yet`);
    return { label: `${n}'s balance`, value: parts.join(", ") };
  });
}

export function nameOf(ctx: Ctx, script: Uint8Array): string {
  const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return Object.entries(ctx.w).find(([, w]) => hex(w.script) === hex(script))?.[0] ?? "someone";
}

export function describePayment(ctx: Ctx, p: Payment): Observation[] {
  return [
    { label: "Coins spent", value: `${p.inputs.length}: ${p.inputs.map((c) => btc(c.value)).join(" + ")}` },
    ...p.tx.outputs.map((o, i) => ({ label: `Output ${i}`, value: `${btc(o.value)} to ${nameOf(ctx, o.scriptPubKey)}${i === p.changeIndex ? " (change)" : ""}` })),
    { label: "Fee", value: `${p.fee.toLocaleString("en-US")} sat (${p.feeRate.toFixed(1)} sat/vB, ${p.vsize} virtual bytes)` },
  ];
}

/** Sends and returns the payment, throwing with the node's reason if it is refused. */
export function sendOrThrow(ctx: Ctx, from: Wallet, to: Wallet, amount: bigint, feeRate: number): Payment {
  const p = buildPayment(ctx.chain, from, { to: to.address, amount, feeRate });
  const v = ctx.chain.submitTransaction(p.tx);
  if (!v.ok) throw new Error(v.reason);
  return p;
}

export function must(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}
