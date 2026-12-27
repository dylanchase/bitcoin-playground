import { txid } from "@playground/engine";
import { buildPayment, WalletError, walletBalance } from "../wallet";
import { balances, btc, COIN, describePayment, must, sendOrThrow, short, standardContext } from "./helpers";
import type { Experiment } from "./types";

export const firstTransaction: Experiment = {
  id: "first-transaction",
  title: "Your first transaction",
  summary: "Get coins, send a payment, watch it wait, and see it confirmed.",
  teaches: ["mining rewards", "coin maturity", "inputs, outputs and change", "fees", "the mempool", "confirmation"],
  setup: () => standardContext(0),
  steps: [
    {
      title: "Where coins come from",
      intro: "Alice starts with nothing. New bitcoin only comes into existence one way: a miner who finds a block is paid a reward in the first transaction of it. Let Alice mine one block, and then try to spend what she earned.",
      predict: {
        question: "Alice has just been paid 50 bitcoin for mining. Can she send some of it right away?",
        options: ["Yes, it is her money", "No, there is a waiting period"],
        answer: 1,
        why: "Mining rewards cannot be spent until 100 more blocks are built on top. Blocks can be thrown away if a chain with more work turns up, and the reward would vanish with them, so nobody is allowed to build on one that is still at risk.",
      },
      button: "Mine a block to Alice, then try to pay Bob",
      run: (ctx) => {
        ctx.chain.mine(ctx.w.alice!.script);
        let attempt = "it worked";
        try {
          buildPayment(ctx.chain, ctx.w.alice!, { to: ctx.w.bob!.address, amount: COIN, feeRate: 2 });
        } catch (e) {
          attempt = e instanceof WalletError ? e.message : String(e);
        }
        return [...balances(ctx, ["alice"]), { label: "Paying Bob", value: attempt, tone: "bad" }];
      },
      explain: "A wallet does not hold coins. Alice's wallet looked at the chain, found one output locked to her key, and saw that it is too new to spend.",
      expect: (ctx) => must(walletBalance(ctx.chain, ctx.w.alice!).spendable === 0n, "the reward should be locked"),
    },
    {
      title: "Wait for it to mature",
      intro: "Blocks are mined instantly here, so we can just build the blocks that Alice's first reward needs. The block that spends it must be 100 blocks after the one that paid it.",
      button: "Mine 99 more blocks",
      run: (ctx) => {
        ctx.chain.mine(ctx.w.alice!.script, 99);
        return [{ label: "Chain height", value: String(ctx.chain.height) }, ...balances(ctx, ["alice"])];
      },
      explain: "Only the very first reward has matured. Each block since then paid Alice another 50 bitcoin, and those are still waiting for their own 100 blocks.",
      expect: (ctx) => must(walletBalance(ctx.chain, ctx.w.alice!).spendable === 50n * COIN, "exactly one reward should be spendable"),
    },
    {
      title: "Send a payment",
      intro: "Alice now has one coin worth 50 bitcoin. She will send 1 bitcoin to Bob. A coin cannot be cut in pieces: it has to be spent whole.",
      predict: {
        question: "How many outputs will the transaction have?",
        options: ["One: 1 bitcoin to Bob", "Two: 1 bitcoin to Bob, and the rest back to Alice", "Fifty, one for each bitcoin"],
        answer: 1,
        why: "The 50 bitcoin coin is spent whole. Whatever is not sent to Bob (or taken as the fee) must go somewhere, so the wallet sends it back to Alice as change. Leaving it out would make it all a fee.",
      },
      button: "Send 1 bitcoin to Bob",
      run: (ctx) => {
        const p = sendOrThrow(ctx, ctx.w.alice!, ctx.w.bob!, COIN, 2);
        ctx.memory.payment = p;
        return [{ label: "Transaction id", value: short(txid(p.tx)) }, ...describePayment(ctx, p)];
      },
      explain: "The fee is not a field: it is simply the part of the inputs that no output claims. Alice's coin was 50 bitcoin; Bob gets 1; the change is 49 minus the fee; the miner who includes the transaction keeps the difference.",
      expect: (ctx) => must(ctx.memory.payment.tx.outputs.length === 2 && ctx.chain.mempool.size === 1, "two outputs, one pending"),
    },
    {
      title: "It is not confirmed yet",
      intro: "The payment went to the mempool: the waiting room where nodes keep valid transactions until a miner picks them up. It has not been mined into a block.",
      predict: {
        question: "Can Bob spend the 1 bitcoin yet?",
        options: ["Yes, the payment was accepted", "No, it still needs to be in a block"],
        answer: 1,
        why: "'Accepted by the node' only means it is valid and waiting. Until a miner puts it in a block it can still be replaced or dropped. Bob should wait for a confirmation before treating the money as his.",
      },
      button: "Look at the balances",
      run: (ctx) => [...balances(ctx, ["alice", "bob"]), { label: "Waiting in the mempool", value: `${ctx.chain.mempool.size} transaction` }],
      explain: "Both balances show the payment as pending. Alice's old coin is marked as being spent, and her change and Bob's payment are marked as incoming.",
      expect: (ctx) => must(walletBalance(ctx.chain, ctx.w.bob!).incoming === COIN && walletBalance(ctx.chain, ctx.w.bob!).spendable === 0n, "bob has pending money"),
    },
    {
      title: "Mine it",
      intro: "A miner assembles a block from the mempool, choosing the transactions that pay the most per byte, and then finds a hash below the target.",
      button: "Mine a block",
      run: (ctx) => {
        const [block] = ctx.chain.mine(ctx.w.carol!.script);
        return [
          { label: "New block", value: `#${block!.height}, ${block!.block.transactions.length} transactions (the miner's reward, and the payment)` },
          { label: "The miner earned", value: `${btc(block!.coinbaseValue)}: the subsidy plus ${ctx.memory.payment.fee} sat of fees`, tone: "good" },
          ...balances(ctx, ["alice", "bob"]),
        ];
      },
      explain: "Now the payment is confirmed: one block deep. Each block built on top adds a confirmation, and makes it harder to undo. That is the whole idea: paying fees and building a chain of work so that history cannot be cheaply rewritten.",
      expect: (ctx) => must(walletBalance(ctx.chain, ctx.w.bob!).spendable === COIN && ctx.chain.mempool.size === 0, "bob should be paid"),
    },
  ],
};
