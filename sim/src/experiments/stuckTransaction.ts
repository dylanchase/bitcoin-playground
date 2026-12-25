import { txid } from "@playground/engine";
import { buildPayment, bumpFee, walletBalance } from "../wallet";
import { balances, btc, COIN, must, short, standardContext } from "./helpers";
import type { Ctx, Experiment, Observation } from "./types";

/** Blocks in this experiment fit exactly three of these payments, like a real chain on a busy day. */
const SMALL_BLOCK = 8_000 + 3 * 700;

const pending = (ctx: Ctx): Observation[] =>
  [...ctx.chain.mempool.values()]
    .sort((a, b) => b.feeRate - a.feeRate)
    .map((e) => ({ label: short(e.txid), value: `pays ${e.feeRate.toFixed(1)} sat/vB (${e.fee.toLocaleString("en-US")} sat in total)` }));

export const stuckTransaction: Experiment = {
  id: "stuck-transaction",
  title: "The stuck transaction",
  summary: "A payment with a low fee is left waiting. Replace it with a higher fee and watch it jump the queue.",
  teaches: ["block space is limited", "fee rate", "replace-by-fee (BIP125)", "full RBF", "why a replacement must pay more"],
  setup: () => {
    const ctx = standardContext(105); // several mature coins for alice
    // A busy day: three other payments are already waiting, each paying 20 satoshis per byte.
    for (let n = 0; n < 3; n++) {
      const p = buildPayment(ctx.chain, ctx.w.alice!, { to: ctx.w.carol!.address, amount: COIN, feeRate: 20 });
      const v = ctx.chain.submitTransaction(p.tx);
      if (!v.ok) throw new Error(v.reason);
    }
    return ctx;
  },
  steps: [
    {
      title: "A busy day",
      intro: "A block has limited room, and miners are paid by the byte, so when more is waiting than fits they take the best-paying transactions first. Three payments are already waiting, each paying 20 satoshis per virtual byte. In this sandbox a block has room for exactly three payments of this size.",
      button: "Look at the mempool",
      run: (ctx) => pending(ctx),
      explain: "Fees are measured per byte of the transaction, not per bitcoin sent. A payment of a million dollars and one of a dollar cost the same if they are the same size.",
      expect: (ctx) => must(ctx.chain.mempool.size === 3, "three payments are waiting"),
    },
    {
      title: "Send a cheap payment",
      intro: "Alice sends 1 bitcoin to Bob and offers just 1 satoshi per byte, the minimum a node will accept. Then a miner builds the next block.",
      predict: {
        question: "Will Bob's payment be in the next block?",
        options: ["Yes, every valid transaction gets included", "No, the block fills up with better-paying ones first"],
        answer: 1,
        why: "The block had room for three. Three payments paying 20 sat/vB came ahead of one paying 1. Nothing is wrong with Bob's payment: it just has to wait for a quieter moment, and on a busy network that can be a long time.",
      },
      button: "Send it and mine a block",
      run: (ctx) => {
        const p = buildPayment(ctx.chain, ctx.w.alice!, { to: ctx.w.bob!.address, amount: COIN, feeRate: 1 });
        const v = ctx.chain.submitTransaction(p.tx);
        if (!v.ok) throw new Error(v.reason);
        ctx.memory.stuck = p;
        const [block] = ctx.chain.mine(ctx.w.miner!.script, 1, { maxWeight: SMALL_BLOCK });
        return [
          { label: "Block mined", value: `#${block!.height} with ${block!.block.transactions.length - 1} payments in it` },
          { label: "Bob's payment", value: "still waiting", tone: "bad" },
          ...pending(ctx),
          ...balances(ctx, ["bob"]),
        ];
      },
      explain: "Bob's payment is stuck: valid, accepted, and waiting. It was not lost.",
      expect: (ctx) => must(ctx.chain.mempool.has(txid(ctx.memory.stuck.tx)) && ctx.chain.mempool.size === 1, "the cheap payment should be the only one left"),
    },
    {
      title: "A tiny bump",
      intro: "Alice can fix this without waiting. Her payment signalled that it may be replaced by a version that pays more: that is the original 'replace-by-fee' rule (BIP125), where only a payment that said so could be replaced. She builds the same payment again, from the same coin, but pays 1.2 sat/vB instead of 1.",
      predict: {
        question: "Will the node swap in a version that pays a bit more?",
        options: ["Yes, it pays more", "No, it has to pay a lot more"],
        answer: 1,
        why: "If replacements were free, anyone could replace a transaction a thousand times and make every node re-relay it. So a replacement has to pay everything the old one paid, plus the cost of relaying itself. A few extra fractions of a satoshi per byte is not enough.",
      },
      button: "Try replacing it with 1.2 sat/vB",
      run: (ctx) => {
        const v = ctx.chain.submitTransaction(bumpFee(ctx.chain, ctx.w.alice!, ctx.memory.stuck, 1.2).tx);
        return [{ label: "The node says", value: v.ok ? "accepted" : v.reason, tone: v.ok ? "good" : "bad" }];
      },
      explain: "The node kept the original. Both versions spend the same coin, so at most one of them can ever be mined, and the node picks by what pays the miner.",
      expect: (ctx) => must(ctx.chain.mempool.has(txid(ctx.memory.stuck.tx)), "the original should still be waiting"),
    },
    {
      title: "Bump it properly",
      intro: "This time Alice offers 30 sat/vB, more than the three payments ahead of her.",
      button: "Replace it with 30 sat/vB",
      run: (ctx) => {
        const bumped = bumpFee(ctx.chain, ctx.w.alice!, ctx.memory.stuck, 30);
        const v = ctx.chain.submitTransaction(bumped.tx);
        if (!v.ok) throw new Error(v.reason);
        ctx.memory.bumped = bumped;
        return [
          { label: "Replaced", value: `${short(txid(ctx.memory.stuck.tx))} is gone from the mempool`, tone: "good" },
          { label: "New transaction", value: `${short(txid(bumped.tx))} pays ${bumped.fee.toLocaleString("en-US")} sat (it was ${ctx.memory.stuck.fee} sat)` },
          ...pending(ctx),
        ];
      },
      explain: "The extra fee came out of Alice's change: the new version has a smaller change output and the same amount for Bob. Nothing else about the payment changed, and it needed a new signature, because the signature covers the outputs. Today the signal matters less than it used to: since Bitcoin Core 28 (2024), nodes by default replace any waiting payment that is outbid like this, signalled or not ('full RBF'). A payment that said it could not be replaced was never really safe to accept before it was in a block, and the experiment 'Not replaceable?' shows why.",
      expect: (ctx) => must(!ctx.chain.mempool.has(txid(ctx.memory.stuck.tx)) && ctx.chain.mempool.has(txid(ctx.memory.bumped.tx)), "the replacement should have taken its place"),
    },
    {
      title: "Mine again",
      intro: "Another block with room for three, and now Alice's replacement is the best-paying transaction waiting.",
      button: "Mine a block",
      run: (ctx) => {
        const [block] = ctx.chain.mine(ctx.w.miner!.script, 1, { maxWeight: SMALL_BLOCK });
        return [
          { label: "Block mined", value: `#${block!.height}` },
          ...balances(ctx, ["bob"]),
          { label: "The miner earned", value: btc(block!.coinbaseValue), tone: "good" },
        ];
      },
      explain: "Bob is paid. This is also how a payment can be redirected: replacing a transaction can change where the money goes, which is exactly why Bob should wait for a confirmation before treating it as his.",
      expect: (ctx) => must(walletBalance(ctx.chain, ctx.w.bob!).spendable === COIN, "bob should be paid"),
    },
  ],
};
