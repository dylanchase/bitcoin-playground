import { transactionSize } from "@playground/engine";
import { buildPayment, createMultisigWallet, createWallet, walletBalance } from "../wallet";
import { btc, COIN, must, standardContext } from "./helpers";
import type { Experiment } from "./types";

export const vault: Experiment = {
  id: "two-of-three-vault",
  title: "The 2-of-3 vault",
  summary: "Three people share a wallet where any two must agree. See what a thief with one key can and cannot do.",
  teaches: ["multisig", "P2WSH", "losing a key", "the cost of extra security"],
  setup: () => {
    const ctx = standardContext(101);
    ctx.w.vault = createMultisigWallet(["alice", "bob", "carol"], 2);
    ctx.w.eve = createWallet("eve");
    return ctx;
  },
  steps: [
    {
      title: "Put money in the vault",
      intro: "Alice, Bob and Carol share a savings wallet. Its address is a hash of a small script: 'two valid signatures out of these three public keys'. Alice puts 10 bitcoin in.",
      button: "Send 10 bitcoin to the vault",
      run: (ctx) => {
        const p = buildPayment(ctx.chain, ctx.w.alice!, { to: ctx.w.vault!.address, amount: 10n * COIN, feeRate: 2 });
        const v = ctx.chain.submitTransaction(p.tx);
        if (!v.ok) throw new Error(v.reason);
        ctx.chain.mine(ctx.w.miner!.script);
        return [
          { label: "Vault address", value: ctx.w.vault!.address },
          { label: "Vault balance", value: btc(walletBalance(ctx.chain, ctx.w.vault!).spendable), tone: "good" },
          { label: "What the chain knows", value: "only a hash of the script. The keys are not revealed until the money is spent." },
        ];
      },
      explain: "The output is locked to the hash of the script (this is 'pay to witness script hash', P2WSH). Anyone can pay in. Spending needs the full script and two signatures.",
      expect: (ctx) => must(walletBalance(ctx.chain, ctx.w.vault!).spendable === 10n * COIN, "the vault is funded"),
    },
    {
      title: "A thief steals one key",
      intro: "Eve breaks into Alice's laptop and takes her private key. She builds a payment from the vault to herself and signs it with Alice's key.",
      predict: {
        question: "Does the network accept Eve's payment?",
        options: ["Yes, the signature is genuinely Alice's", "No: one signature is not enough"],
        answer: 1,
        why: "The script demands two valid signatures, from two different keys. One genuine signature leaves the script one short, and the script fails.",
      },
      button: "Eve tries to spend with Alice's key alone",
      run: (ctx) => {
        const p = buildPayment(ctx.chain, ctx.w.vault!, { to: ctx.w.eve!.address, amount: 5n * COIN, feeRate: 2, signers: ["alice"] });
        const v = ctx.chain.submitTransaction(p.tx);
        return [{ label: "The node says", value: v.ok ? "accepted" : v.reason, tone: v.ok ? "good" : "bad" }, { label: "Vault balance", value: btc(walletBalance(ctx.chain, ctx.w.vault!).spendable) }];
      },
      explain: "A single compromised key is not enough to lose the money. This is the main reason to use multisig: no one person is a single point of failure. A thief has to steal two keys, kept in different places.",
      expect: (ctx) => must(ctx.chain.mempool.size === 0, "the thief got nothing"),
    },
    {
      title: "A key is lost",
      intro: "Now the opposite problem. Alice's laptop is dead and her key is gone for good. Bob and Carol still have theirs.",
      predict: {
        question: "Can the money still be spent?",
        options: ["No, a third of the keys is lost, so it is frozen", "Yes, any two of the three are enough"],
        answer: 1,
        why: "2-of-3 survives the loss of any one key, as well as the theft of any one key. That is why it is so popular for long-term savings: one failure of either kind is not a disaster.",
      },
      button: "Bob and Carol move 4 bitcoin to Dave",
      run: (ctx) => {
        const p = buildPayment(ctx.chain, ctx.w.vault!, { to: ctx.w.miner!.address, amount: 4n * COIN, feeRate: 2, signers: ["bob", "carol"] });
        const v = ctx.chain.submitTransaction(p.tx);
        if (!v.ok) throw new Error(v.reason);
        ctx.memory.vaultSpend = p;
        ctx.chain.mine(ctx.w.eve!.script);
        return [
          { label: "The node says", value: "accepted and mined", tone: "good" },
          { label: "Witness items", value: `${p.tx.inputs[0]!.witness.length}: an empty placeholder, two signatures, and the whole script` },
          { label: "Dave received", value: btc(walletBalance(ctx.chain, ctx.w.miner!).spendable) },
        ];
      },
      explain: "When the money is spent, the whole script and the keys in it are revealed on the chain for everyone to see. The signatures are checked against those keys, one by one, in order.",
      expect: (ctx) => must(walletBalance(ctx.chain, ctx.w.miner!).spendable >= 4n * COIN, "the spend went through"),
    },
    {
      title: "The price of safety",
      intro: "Safety is not free: a spend from the vault has to carry two signatures and the script, so it is bigger than a payment from one key, and fees are paid by size.",
      button: "Compare the sizes",
      run: (ctx) => {
        const single = buildPayment(ctx.chain, ctx.w.alice!, { to: ctx.w.bob!.address, amount: COIN, feeRate: 10 });
        const shared = ctx.memory.vaultSpend;
        const a = transactionSize(single.tx);
        const b = transactionSize(shared.tx);
        return [
          { label: "One key (P2WPKH)", value: `${a.vsize} virtual bytes, so ${single.fee} sat at 10 sat/vB` },
          { label: "2-of-3 vault (P2WSH)", value: `${b.vsize} virtual bytes, so about ${Math.ceil(b.vsize * 10)} sat at 10 sat/vB` },
          { label: "Extra cost", value: `${Math.round((b.vsize / a.vsize - 1) * 100)}% bigger` },
        ];
      },
      explain: "That is the trade: more safety against theft and loss, in return for bigger transactions. Taproot (the next experiment) lets many multisig setups look and cost less on the chain.",
      expect: (ctx) => must(transactionSize(ctx.memory.vaultSpend.tx).vsize > 150, "the vault spend is bigger"),
    },
  ],
};
