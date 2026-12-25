import { txid } from "@playground/engine";
import { projectMempool } from "../blockTemplate";
import { MAX_CLUSTER_COUNT } from "../chain";
import { buildChild, buildPayment, bumpFee, walletBalance, type ChildPayment, type Payment } from "../wallet";
import { balances, COIN, must, short, standardContext } from "./helpers";
import type { Ctx, Experiment, Observation } from "./types";

/** Blocks in this experiment fit exactly three ordinary payments, like the stuck transaction experiment. */
const SMALL_BLOCK = 8_000 + 3 * 700;
/** The package rate Bob aims for: more than the 20 sat/vB the crowd pays. */
const TARGET = 30;

const rate = (n: number) => `${n.toFixed(1)} sat/vB`;

/** The mempool in the order the miner would take it, with each payment's own rate and the rate it will be mined at. */
const pending = (ctx: Ctx): Observation[] => {
  const projection = projectMempool(ctx.chain);
  const place = (id: string) => projection.get(id)!.order ?? Infinity;
  return [...ctx.chain.mempool.values()]
    .sort((a, b) => place(a.txid) - place(b.txid) || projection.get(b.txid)!.rate - projection.get(a.txid)!.rate || a.time - b.time)
    .map((e) => {
      const effective = projection.get(e.txid)!.rate;
      const who = e.txid === ctx.memory.stuckId ? "Alice → Bob" : e.txid === ctx.memory.childId ? "Bob's child" : "another payment";
      const linked = Math.abs(effective - e.feeRate) > 0.05 ? `, effective ${rate(effective)} with the payment it is linked to` : "";
      return { label: `${short(e.txid)} (${who})`, value: `pays ${rate(e.feeRate)} on its own${linked}` };
    });
};

/** Three more payments at 20 sat/vB, from alice to carol: the crowd that keeps the cheap payment waiting. */
function crowd(ctx: Ctx) {
  for (let n = 0; n < 3; n++) {
    const p = buildPayment(ctx.chain, ctx.w.alice!, { to: ctx.w.carol!.address, amount: COIN, feeRate: 20 });
    const v = ctx.chain.submitTransaction(p.tx);
    if (!v.ok) throw new Error(v.reason);
  }
}

export const rescueStuckPayment: Experiment = {
  id: "rescue-stuck-payment",
  title: "Rescue a stuck payment",
  summary: "Alice's payment to Bob is stuck and only Alice can replace it. Bob rescues it himself, by spending the coin it pays him with a high fee: child pays for parent.",
  teaches: ["child pays for parent (CPFP)", "package (effective) fee rate", "who can bump a payment", "CPFP against replace-by-fee"],
  setup: () => {
    const ctx = standardContext(108); // several mature coins for alice: the crowd comes from her too
    crowd(ctx);
    return ctx;
  },
  steps: [
    {
      title: "A stuck payment",
      intro: "Alice pays Bob 1 bitcoin and offers just 1 satoshi per virtual byte. Three payments paying 20 are already waiting, and in this sandbox a block has room for three. A block is mined, then three more payments at 20 arrive.",
      button: "Pay Bob, mine a block",
      run: (ctx) => {
        const p = buildPayment(ctx.chain, ctx.w.alice!, { to: ctx.w.bob!.address, amount: COIN, feeRate: 1 });
        const v = ctx.chain.submitTransaction(p.tx);
        if (!v.ok) throw new Error(v.reason);
        ctx.memory.stuck = p;
        ctx.memory.stuckId = txid(p.tx);
        ctx.chain.mine(ctx.w.miner!.script, 1, { maxWeight: SMALL_BLOCK });
        crowd(ctx);
        return [{ label: "Alice → Bob", value: "still waiting", tone: "bad" }, ...pending(ctx), ...balances(ctx, ["bob"])];
      },
      explain: "Bob's bitcoin is on its way but stuck behind better-paying payments, and more keep arriving. Alice could replace her payment with one that pays more, but she is not answering.",
      expect: (ctx) => must(ctx.chain.mempool.has(ctx.memory.stuckId) && ctx.chain.mempool.size === 4, "Alice's payment waits behind three new ones"),
    },
    {
      title: "Bob pays for it",
      intro: `Bob cannot replace Alice's payment: it spends Alice's coin, and only Alice can sign for that. But the payment creates a new coin that belongs to Bob, and he can spend it right away, before it is in a block. He spends it back to himself with a high fee, chosen so that the two together pay ${TARGET} sat/vB.`,
      predict: {
        question: "Will Bob's new payment help Alice's old one get mined?",
        options: ["No, each payment is judged on its own", "Yes, a miner must take Alice's to get Bob's fee", "No, a payment cannot spend a coin that is not in a block yet"],
        answer: 1,
        why: "Bob's payment spends a coin that only exists once Alice's payment is in a block, so a miner can only include it after Alice's. To collect Bob's big fee, the miner takes both, and judges them together: the total fee divided by the total size. This is 'child pays for parent' (CPFP): the new payment is the child, Alice's is the parent.",
      },
      button: `Build the child at ${TARGET} sat/vB for the pair`,
      run: (ctx) => {
        const stuck: Payment = ctx.memory.stuck;
        const vout = stuck.tx.outputs.findIndex((o, i) => i !== stuck.changeIndex);
        // What Alice's own fix would have cost, for the comparison at the end. Built, not sent.
        ctx.memory.bump = bumpFee(ctx.chain, ctx.w.alice!, stuck, TARGET);
        const child: ChildPayment = buildChild(ctx.chain, ctx.w.bob!, ctx.memory.stuckId, vout, TARGET);
        const v = ctx.chain.submitTransaction(child.tx);
        if (!v.ok) throw new Error(v.reason);
        ctx.memory.child = child;
        ctx.memory.childId = txid(child.tx);
        const m = child.maths;
        return [
          { label: "The pair's size", value: `${m.ancestorVsize} vB (Alice's) + ${m.childVsize} vB (Bob's child) = ${m.packageVsize} vB` },
          { label: `At ${TARGET} sat/vB they need`, value: `${m.packageVsize} × ${TARGET} = ${m.needed.toLocaleString("en-US")} sat in total` },
          { label: "Alice's payment already pays", value: `${m.ancestorFee.toLocaleString("en-US")} sat` },
          { label: "So Bob's child pays", value: `${m.needed.toLocaleString("en-US")} − ${m.ancestorFee.toLocaleString("en-US")} = ${m.childFee.toLocaleString("en-US")} sat`, tone: "good" },
          ...pending(ctx),
        ];
      },
      explain: `Both payments now show two rates. Alice's still pays about 1 sat/vB on its own, but its effective rate is the pair's, ${TARGET}: more than the 20 the others pay. Bob's child pays far more than ${TARGET} on its own, because it pays for Alice's bytes as well as its own.`,
      expect: (ctx) => must(ctx.chain.mempool.has(ctx.memory.childId) && projectMempool(ctx.chain).get(ctx.memory.stuckId)!.block === 1, "the pair is first in line"),
    },
    {
      title: "Mine a block",
      intro: "A block with room for three, and the most valuable thing waiting is now the pair.",
      button: "Mine a block",
      run: (ctx) => {
        const [block] = ctx.chain.mine(ctx.w.miner!.script, 1, { maxWeight: SMALL_BLOCK });
        const ids = block!.block.transactions.slice(1).map(txid);
        const name = (id: string) => (id === ctx.memory.stuckId ? "Alice → Bob" : id === ctx.memory.childId ? "Bob's child" : "another payment");
        return [
          { label: "Block mined", value: `#${block!.height}: ${ids.map((id, n) => `${n + 1}. ${name(id)}`).join(", ")}` },
          { label: "Alice → Bob", value: "confirmed", tone: "good" },
          ...balances(ctx, ["bob"]),
        ];
      },
      explain: `Alice's payment went in first, then Bob's child: a child can never come before its parent. Bob has his bitcoin, less the fee he paid. Real nodes limit how many waiting payments can be linked like this (at most ${MAX_CLUSTER_COUNT} in one group, since Bitcoin Core 31 in 2026), and this sandbox does too. Its miner judges each payment together with the waiting ones it spends from, as Bitcoin Core did before version 31; newer nodes sort each linked group in a smarter way, which gives the same answer for a pair like this one.`,
      expect: (ctx) => {
        must(!ctx.chain.mempool.has(ctx.memory.stuckId) && !ctx.chain.mempool.has(ctx.memory.childId), "both payments are in the block");
        must(walletBalance(ctx.chain, ctx.w.bob!).spendable === COIN - ctx.memory.child.fee, "bob has his coin, less the child's fee");
      },
    },
    {
      title: "What Alice could have done",
      intro: `Before Bob stepped in, Alice could have fixed it herself by replacing her payment with one paying ${TARGET} sat/vB (replace-by-fee). The sandbox built that replacement, without sending it, so the two can be compared.`,
      predict: {
        question: `To get the payment into the next block at ${TARGET} sat/vB, which costs less in fees?`,
        options: ["Bob's child", "Alice's replacement", "They cost the same"],
        answer: 1,
        why: `The replacement is one payment of about the same size, so it pays ${TARGET} sat/vB for its own bytes. The child has to pay ${TARGET} for both payments' bytes, its own included, so it costs more. In exchange it needs nothing from Alice.`,
      },
      button: "Compare the two",
      run: (ctx) => {
        const bump: Payment = ctx.memory.bump;
        const child: ChildPayment = ctx.memory.child;
        const stuck: Payment = ctx.memory.stuck;
        return [
          { label: "Alice's replacement", value: `${bump.fee.toLocaleString("en-US")} sat in total for ${bump.vsize} vB: ${(bump.fee - stuck.fee).toLocaleString("en-US")} sat more than she paid` },
          { label: "Bob's child", value: `${child.fee.toLocaleString("en-US")} sat for the child's ${child.vsize} vB, on top of Alice's ${stuck.fee.toLocaleString("en-US")} sat` },
          { label: "The child cost more by", value: `${(child.fee - (bump.fee - stuck.fee)).toLocaleString("en-US")} sat` },
        ];
      },
      explain: "Replace-by-fee is cheaper, but only the sender can do it, and it makes a new transaction with a new id. Child pays for parent works for anyone who receives a coin from the stuck payment: the recipient, or the sender through the change. It costs the extra bytes of a second payment, and it is fragile while waiting: if Alice later replaced her payment, Bob's child would be thrown out with it, because the coin it spends would no longer exist.",
      expect: (ctx) => must(ctx.memory.child.fee > ctx.memory.bump.fee - ctx.memory.stuck.fee, "the child costs more than the replacement's extra fee"),
    },
  ],
};
