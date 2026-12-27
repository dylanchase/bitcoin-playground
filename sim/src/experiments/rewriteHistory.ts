import { txid } from "@playground/engine";
import { buildPayment, walletBalance } from "../wallet";
import type { SandboxChain } from "../chain";
import { balances, COIN, must, short, standardContext } from "./helpers";
import type { Experiment } from "./types";

export const rewriteHistory: Experiment = {
  id: "rewrite-history",
  title: "Rewrite history",
  summary: "A payment is confirmed, then vanishes when a chain with more work turns up. Learn why one confirmation is not enough.",
  teaches: ["forks and stale blocks", "the most-work rule", "reorganizations", "why you wait for confirmations"],
  setup: () => {
    const ctx = standardContext(101);
    // A rival miner starts from the same history, and will work in secret from here.
    ctx.memory.rival = ctx.chain.fork();
    return ctx;
  },
  steps: [
    {
      title: "A payment is confirmed",
      intro: "Alice pays Bob 1 bitcoin to buy something, and a miner puts the payment in a block. Bob, the shop, sees one confirmation.",
      predict: {
        question: "Bob sees the payment in a block. Is the money certainly his?",
        options: ["Yes, it is in the blockchain", "Not certainly: a chain with more work could still replace that block"],
        answer: 1,
        why: "The chain is whichever valid branch has the most work. A block is only as permanent as the work piled on top of it. One confirmation can be undone by someone who builds a chain with more work, and the more blocks on top, the more work that takes.",
      },
      button: "Pay Bob and mine a block",
      run: (ctx) => {
        const p = buildPayment(ctx.chain, ctx.w.alice!, { to: ctx.w.bob!.address, amount: COIN, feeRate: 2 });
        const v = ctx.chain.submitTransaction(p.tx);
        if (!v.ok) throw new Error(v.reason);
        ctx.memory.payment = p;
        ctx.chain.mine(ctx.w.miner!.script);
        ctx.memory.paidAt = ctx.chain.height;
        return [
          { label: "Payment", value: short(txid(p.tx)) },
          { label: "Confirmations", value: String(ctx.chain.confirmations(txid(p.tx))), tone: "good" },
          { label: "Chain height", value: String(ctx.chain.height) },
          ...balances(ctx, ["bob"]),
        ];
      },
      explain: "From Bob's point of view this is a done deal: it is in a block, and his wallet shows the money. Meanwhile, somebody else has been busy.",
      expect: (ctx) => must(walletBalance(ctx.chain, ctx.w.bob!).spendable === COIN, "bob is paid"),
    },
    {
      title: "A secret chain",
      intro: "A rival miner, working with Alice, started from the block before the payment and has not told anyone. Alice's coin is in their copy of the chain too, and there she spends it to herself instead of paying Bob. Then they mine two blocks, one with that payment and one on top.",
      button: "Mine in secret",
      run: (ctx) => {
        const rival = ctx.memory.rival as SandboxChain;
        const back = buildPayment(rival, ctx.w.alice!, { to: ctx.w.alice!.address, amount: COIN, feeRate: 2, coins: ctx.memory.payment.inputs });
        const v = rival.submitTransaction(back.tx);
        if (!v.ok) throw new Error(v.reason);
        ctx.memory.secret = rival.mine(ctx.w.miner!.script, 2);
        ctx.memory.back = back;
        return [
          { label: "Public chain", value: `height ${ctx.chain.height}, with Bob's payment confirmed` },
          { label: "Secret chain", value: `height ${rival.height}: one block longer`, tone: "bad" },
          { label: "The secret chain's payment", value: `${short(txid(back.tx))}: Alice paying herself with the same coin` },
        ];
      },
      explain: "Nobody has seen these blocks. Alice's coin has been spent twice, once in each chain, and only one of those histories can end up being the real one.",
      expect: (ctx) => must((ctx.memory.rival as SandboxChain).height === ctx.chain.height + 1, "the rival chain is one block ahead"),
    },
    {
      title: "Show the first secret block",
      intro: "The rival now sends their first block to the network. It builds on the same block that Bob's payment block builds on, so it competes with it.",
      predict: {
        question: "The two blocks are at the same height. Does the network switch to the new one?",
        options: ["Yes, it is the newest", "No: it stays on the one it saw first, until a branch has more work"],
        answer: 1,
        why: "Nodes follow the chain with the most work, and an equal branch does not beat it. Here every block has the same difficulty, so more work simply means more blocks. Natural forks like this happen on the real network every few days, when two miners find a block at almost the same moment. The tie ends when one branch gets the next block.",
      },
      button: "Reveal the first block",
      run: (ctx) => {
        const v = ctx.chain.submitBlock(ctx.memory.secret[0].block);
        if (!v.ok) throw new Error(v.reason);
        return [
          { label: "The node says", value: v.status === "side" ? "valid, but kept on the side: no more work than the chain it has" : v.status },
          { label: "Bob's payment", value: `${ctx.chain.confirmations(txid(ctx.memory.payment.tx))} confirmation, still confirmed`, tone: "good" },
          { label: "Stale blocks", value: String(ctx.chain.staleBlocks().length) },
        ];
      },
      explain: "A side block is not thrown away. The node remembers it, in case the branch it belongs to gets more work.",
      expect: (ctx) => must(ctx.chain.confirmations(txid(ctx.memory.payment.tx)) === 1, "still confirmed"),
    },
    {
      title: "Show the second one",
      intro: "Now the rival's second block arrives. Their branch is one block longer than the public chain, so it has more work.",
      predict: {
        question: "What happens to Bob's confirmed payment?",
        options: ["It stays: it was confirmed first", "It is unconfirmed: the block it was in is no longer on the best chain", "It is unconfirmed, and then mined again by the new chain automatically"],
        answer: 1,
        why: "The node switches to the branch with more work. Bob's block becomes stale. The payment would normally go back to the mempool, but here it spends a coin that the new chain already spent, so it is invalid there. It is gone.",
      },
      button: "Reveal the second block",
      run: (ctx) => {
        const v = ctx.chain.submitBlock(ctx.memory.secret[1].block);
        if (!v.ok) throw new Error(v.reason);
        const id = txid(ctx.memory.payment.tx);
        return [
          { label: "The node says", value: v.status === "reorg" ? "reorganized onto the branch with more work" : v.status, tone: "bad" },
          { label: "Blocks taken off", value: String(v.reorg?.disconnected.length ?? 0) },
          { label: "Bob's payment", value: ctx.chain.getTransaction(id) ? "still known" : "gone: its coin was spent another way", tone: "bad" },
          ...balances(ctx, ["bob", "alice"]),
        ];
      },
      explain: "Bob handed over the goods for a payment that no longer exists. This is a double spend, and it is the reason confirmations matter: it needs the most work behind the attacker, and each block waited makes it exponentially more expensive. Large payments wait for 6 blocks or more; small ones sometimes accept less. A payment with no confirmations at all is weaker still: Alice can replace it without mining anything (see 'Not replaceable?').",
      expect: (ctx) => {
        must(ctx.chain.getTransaction(txid(ctx.memory.payment.tx)) === undefined, "the payment is gone");
        must(walletBalance(ctx.chain, ctx.w.bob!).spendable === 0n, "bob has nothing");
        must(ctx.chain.reorgs.length === 1 && ctx.chain.tip.hash === (ctx.memory.rival as SandboxChain).tip.hash, "now following the rival chain");
      },
    },
  ],
};
