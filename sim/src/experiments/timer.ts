import { buildPayment, createTimelockWallet, walletBalance } from "../wallet";
import { COIN, balances, must, standardContext } from "./helpers";
import type { Ctx, Experiment } from "./types";

const LOCK = 5;

function tryToSpend(ctx: Ctx) {
  const p = buildPayment(ctx.chain, ctx.w.timer!, { to: ctx.w.carol!.address, amount: COIN, feeRate: 2 });
  return ctx.chain.submitTransaction(p.tx);
}

export const timer: Experiment = {
  id: "money-on-a-timer",
  title: "Money on a timer",
  summary: "Lock coins so they cannot move for five blocks, then try to spend them early.",
  teaches: ["timelocks", "relative locks (OP_CHECKSEQUENCEVERIFY)", "scripts as spending conditions"],
  setup: () => {
    const ctx = standardContext(101);
    ctx.w.timer = createTimelockWallet("bob", { blocks: LOCK });
    return ctx;
  },
  steps: [
    {
      title: "Lock some coins",
      intro: `Alice sends 10 bitcoin to an address that belongs to Bob but carries a rule written into its script: Bob's key can spend it, but only once the coin is ${LOCK} blocks old. A miner confirms the payment.`,
      button: "Send 10 bitcoin to the timer",
      run: (ctx) => {
        const p = buildPayment(ctx.chain, ctx.w.alice!, { to: ctx.w.timer!.address, amount: 10n * COIN, feeRate: 2 });
        const v = ctx.chain.submitTransaction(p.tx);
        if (!v.ok) throw new Error(v.reason);
        const [block] = ctx.chain.mine(ctx.w.miner!.script);
        ctx.memory.confirmedAt = block!.height;
        return [
          { label: "Confirmed in block", value: String(block!.height) },
          { label: "Locking script", value: "<5> OP_CHECKSEQUENCEVERIFY OP_DROP <Bob's key> OP_CHECKSIG" },
          { label: "Coins in the timer", value: walletBalance(ctx.chain, ctx.w.timer!).spendable.toString() + " sat" },
        ];
      },
      explain: "The rule is part of the output itself. It is not a promise anyone has to keep: every node enforces it, because it is how they decide whether a spend is valid.",
      expect: (ctx) => must(walletBalance(ctx.chain, ctx.w.timer!).spendable === 10n * COIN, "the timer holds 10 bitcoin"),
    },
    {
      title: "Try to spend immediately",
      intro: "Bob has the key. He tries to move the coins to Carol right away.",
      predict: {
        question: "Is he allowed?",
        options: ["Yes, they are his and he has the key", "No, the timer has not run out"],
        answer: 1,
        why: "Having the key is only half of the conditions. The other half is the clock: the script says 'not until 5 blocks', and the node checks the coin's age.",
      },
      button: "Try to pay Carol",
      run: (ctx) => {
        const v = tryToSpend(ctx);
        return [{ label: "The node says", value: v.ok ? "accepted" : v.reason, tone: v.ok ? "good" : "bad" }];
      },
      explain: "Refused. The input's sequence number carries the wait (5), and the node compares it with how many blocks have been built since the coin was confirmed.",
      expect: (ctx) => must(ctx.chain.mempool.size === 0, "nothing should be waiting"),
    },
    {
      title: "Wait, but not long enough",
      intro: "Three more blocks are mined. Bob tries again.",
      predict: {
        question: "The coin was confirmed in the block above. After three more blocks, can Bob spend it?",
        options: ["Yes: that is more than 2, and the timer is 5, so surely close enough", "No: not yet"],
        answer: 1,
        why: "The spending transaction goes into the NEXT block, and it needs that block to be at least 5 after the one that confirmed the coin. Three blocks later the next one is only 4 after it. One more.",
      },
      button: "Mine 3 blocks and try again",
      run: (ctx) => {
        ctx.chain.mine(ctx.w.miner!.script, 3);
        const v = tryToSpend(ctx);
        return [
          { label: "Confirmed in block", value: String(ctx.memory.confirmedAt) },
          { label: "The next block would be", value: `${ctx.chain.nextHeight}, which is ${ctx.chain.nextHeight - ctx.memory.confirmedAt} after it` },
          { label: "The node says", value: v.ok ? "accepted" : v.reason, tone: v.ok ? "good" : "bad" },
        ];
      },
      explain: "Off-by-one mistakes like this are exactly why timelocks need testing. Time locks count from the block that confirmed the coin, and apply to the block that will contain the spend.",
      expect: (ctx) => must(ctx.chain.mempool.size === 0, "still too early"),
    },
    {
      title: "Now it is old enough",
      intro: "One more block is mined, and then Bob tries the very same payment a third time.",
      button: "Mine a block and try again",
      run: (ctx) => {
        ctx.chain.mine(ctx.w.miner!.script, 1);
        const v = tryToSpend(ctx);
        if (v.ok) ctx.chain.mine(ctx.w.miner!.script);
        return [
          { label: "The node says", value: v.ok ? "accepted" : v.reason, tone: v.ok ? "good" : "bad" },
          ...balances(ctx, ["carol"]),
        ];
      },
      explain: "The same transaction that was refused twice is now fine. Nothing about the transaction changed: the chain did. This is how 'vaults', inheritance plans and payment channels make money that cannot be rushed, even by its owner.",
      expect: (ctx) => must(walletBalance(ctx.chain, ctx.w.carol!).spendable === COIN, "carol should be paid"),
    },
  ],
};
