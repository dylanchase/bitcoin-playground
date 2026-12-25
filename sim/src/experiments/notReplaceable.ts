import { txid } from "@playground/engine";
import { signalsReplaceable } from "../chain";
import { buildPayment, walletBalance } from "../wallet";
import { balances, COIN, must, short, standardContext } from "./helpers";
import type { Experiment } from "./types";

export const notReplaceable: Experiment = {
  id: "not-replaceable",
  title: "Not replaceable?",
  summary: "Bob accepts a payment marked 'cannot be replaced'. Under the old rule that holds; under today's rule Alice takes the money back before it is mined.",
  teaches: ["replace-by-fee signalling (BIP125)", "full RBF", "policy is not consensus", "never treat an unconfirmed payment as final"],
  setup: () => {
    const ctx = standardContext(101);
    // The node starts on the original opt-in rule, so the learner can see what it did before the network moved on.
    ctx.chain.fullRbf = false;
    return ctx;
  },
  steps: [
    {
      title: "A payment marked final",
      intro: "Alice buys something from Bob's shop and pays 1 bitcoin. Her wallet marks the payment as 'not replaceable': none of its inputs signals replace-by-fee (BIP125). The node in this sandbox follows that original opt-in rule for now: only a payment that signalled may be replaced.",
      button: "Pay Bob",
      run: (ctx) => {
        const p = buildPayment(ctx.chain, ctx.w.alice!, { to: ctx.w.bob!.address, amount: COIN, feeRate: 2, replaceable: false });
        const v = ctx.chain.submitTransaction(p.tx);
        if (!v.ok) throw new Error(v.reason);
        ctx.memory.payment = p;
        return [
          { label: "Payment", value: short(txid(p.tx)) },
          { label: "Signals it may be replaced", value: signalsReplaceable(p.tx) ? "yes" : "no: every input's sequence is 0xffffffff" },
          { label: "Confirmations", value: "0: waiting in the mempool" },
          ...balances(ctx, ["bob"]),
        ];
      },
      explain: "Bob sees the payment arrive at once, and it says it cannot be replaced. Some shops used to hand over the goods at this point, without waiting for a block.",
      expect: (ctx) => must(ctx.chain.mempool.has(txid(ctx.memory.payment.tx)), "the payment is waiting"),
    },
    {
      title: "Alice changes her mind",
      intro: "With the goods in hand, Alice spends the same coin again, this time to herself, and pays ten times the fee so that miners would prefer it.",
      predict: {
        question: "The node follows the opt-in rule. Does it accept Alice's new version?",
        options: ["Yes, it pays a much higher fee", "No: the first payment did not signal, so the first one seen wins"],
        answer: 1,
        why: "Under BIP125 a pending payment can be replaced only if it said so. Bob's did not, so this node keeps it and refuses the newcomer, however much it pays.",
      },
      button: "Send the same coin to Alice instead",
      run: (ctx) => {
        const redirect = buildPayment(ctx.chain, ctx.w.alice!, { to: ctx.w.alice!.address, amount: COIN, feeRate: 20, coins: ctx.memory.payment.inputs });
        ctx.memory.redirect = redirect;
        const v = ctx.chain.submitTransaction(redirect.tx);
        return [
          { label: "Alice's new version", value: `${short(txid(redirect.tx))}, paying ${redirect.feeRate.toFixed(1)} sat/vB` },
          { label: "The node says", value: v.ok ? "accepted" : v.reason, tone: v.ok ? "good" : "bad" },
          ...balances(ctx, ["bob"]),
        ];
      },
      explain: "Bob's payment is still the one waiting. But notice what protected him: a choice this node made about what to relay. That is policy, not a rule of the chain. A block containing Alice's version instead would be perfectly valid, and a miner who is shown it and wants the bigger fee has every reason to take it.",
      expect: (ctx) => {
        must(ctx.chain.mempool.has(txid(ctx.memory.payment.tx)), "bob's payment is still waiting");
        must(!ctx.chain.mempool.has(txid(ctx.memory.redirect.tx)), "alice's version was refused");
      },
    },
    {
      title: "Today's rule",
      intro: "That weakness is why the network moved on. Since Bitcoin Core 28 (2024), nodes by default follow 'full RBF': any waiting payment may be replaced by one that pays enough more, whether or not it signalled. The sandbox node now switches to that rule, and Alice sends the very same new version again.",
      predict: {
        question: "Does the node accept it now?",
        options: ["No: the payment still says it cannot be replaced", "Yes: the node no longer looks at the signal, only at the fee"],
        answer: 1,
        why: "Under full RBF the 'not replaceable' mark is ignored. The fee rules still apply (the new version must pay more in total and per byte than what it replaces), and Alice's does.",
      },
      button: "Switch to full RBF and send it again",
      run: (ctx) => {
        ctx.chain.fullRbf = true;
        const v = ctx.chain.submitTransaction(ctx.memory.redirect.tx);
        if (!v.ok) throw new Error(v.reason);
        return [
          { label: "The node says", value: "accepted", tone: "good" },
          { label: "Replaced", value: `${v.replaced.map(short).join(", ")}: Bob's payment is gone from the mempool`, tone: "bad" },
          ...balances(ctx, ["bob"]),
        ];
      },
      explain: "Same coin, same new version, different rule, different outcome. Nothing about the chain changed, only what the node will relay.",
      expect: (ctx) => {
        must(!ctx.chain.mempool.has(txid(ctx.memory.payment.tx)), "bob's payment was replaced");
        must(ctx.chain.mempool.has(txid(ctx.memory.redirect.tx)), "alice's version is waiting");
      },
    },
    {
      title: "A block is mined",
      intro: "A miner builds the next block from what is waiting.",
      button: "Mine a block",
      run: (ctx) => {
        ctx.chain.mine(ctx.w.miner!.script);
        return [
          { label: "Confirmed", value: `${short(txid(ctx.memory.redirect.tx))}: Alice paying herself` },
          ...balances(ctx, ["bob"]),
        ];
      },
      explain: "Bob has nothing, and the goods are gone. The lesson is not really about either rule: a payment with no confirmations was never final, and a 'not replaceable' mark was only ever a request. Wait for at least one confirmation, and more for large amounts (the experiment 'Rewrite history' shows why even one is not certain).",
      expect: (ctx) => must(walletBalance(ctx.chain, ctx.w.bob!).spendable === 0n && ctx.chain.mempool.size === 0, "bob was not paid"),
    },
  ],
};
