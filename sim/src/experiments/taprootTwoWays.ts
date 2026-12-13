import { classifyScript, transactionSize } from "@playground/engine";
import { buildPayment, createMultisigWallet, createWallet, walletBalance } from "../wallet";
import { COIN, must, standardContext } from "./helpers";
import type { Experiment } from "./types";

export const taprootTwoWays: Experiment = {
  id: "taproot-two-ways",
  title: "Taproot: two ways in",
  summary: "A Taproot address can be one key or a whole multisig, and from outside you cannot tell which.",
  teaches: ["Taproot (P2TR)", "key path and script path", "Schnorr signatures", "privacy on the chain"],
  setup: () => {
    const ctx = standardContext(0);
    ctx.w.single = createWallet("carol", "p2tr");
    ctx.w.group = createMultisigWallet(["alice", "bob", "carol"], 2, "p2tr");
    ctx.chain.mine(ctx.w.group.script, 2);
    ctx.chain.mine(ctx.w.single.script, 101);
    return ctx;
  },
  steps: [
    {
      title: "Two addresses",
      intro: "Here are two Taproot addresses. One belongs to Carol alone. The other is a 2-of-3 shared between Alice, Bob and Carol.",
      predict: {
        question: "Looking only at the two addresses, can you tell which is the multisig?",
        options: ["Yes, the shared one looks different", "No, they look the same"],
        answer: 1,
        why: "Both are a version number and a 32-byte key. The multisig's key is a public key tweaked by a commitment to the script, so it looks like any other key. Nothing on the chain says a script exists until it is used.",
      },
      button: "Look at them",
      run: (ctx) => [
        { label: "Carol alone", value: ctx.w.single!.address },
        { label: "2-of-3 group", value: ctx.w.group!.address },
        { label: "Both are", value: `${classifyScript(ctx.w.single!.script).type} and ${classifyScript(ctx.w.group!.script).type}, ${ctx.w.single!.script.length} bytes each` },
      ],
      explain: "This is a big part of why Taproot helps privacy: a payment to a simple wallet and one to a complicated vault are indistinguishable until they are spent.",
      expect: (ctx) => must(classifyScript(ctx.w.single!.script).type === "p2tr" && classifyScript(ctx.w.group!.script).type === "p2tr", "both are Taproot outputs"),
    },
    {
      title: "Spend through the key path",
      intro: "Carol spends from her Taproot address. A Taproot output can be spent in the simplest way, by one signature for the output key: the key path.",
      button: "Carol pays Alice",
      run: (ctx) => {
        const p = buildPayment(ctx.chain, ctx.w.single!, { to: ctx.w.alice!.address, amount: COIN, feeRate: 2, changeTo: ctx.w.alice!.script });
        const v = ctx.chain.submitTransaction(p.tx);
        if (!v.ok) throw new Error(v.reason);
        ctx.memory.keyPath = p;
        return [
          { label: "The node says", value: "accepted", tone: "good" },
          { label: "Witness", value: `${p.tx.inputs[0]!.witness.length} item of ${p.tx.inputs[0]!.witness[0]!.length} bytes: one Schnorr signature` },
          { label: "Size", value: `${transactionSize(p.tx).vsize} virtual bytes` },
        ];
      },
      explain: "The whole spend is one 64-byte signature. No public key, no script. To the chain this looks like any single-key payment.",
      expect: (ctx) => must(ctx.memory.keyPath.tx.inputs[0].witness[0].length === 64, "a 64-byte signature"),
    },
    {
      title: "Spend through the script path",
      intro: "The group's address has no usable key path (its key is one nobody holds). The only way in is the script, which says: any two of these three keys. Alice and Bob sign.",
      button: "Alice and Bob pay Dave",
      run: (ctx) => {
        const p = buildPayment(ctx.chain, ctx.w.group!, { to: ctx.w.miner!.address, amount: COIN, feeRate: 2, signers: ["alice", "bob"], changeTo: ctx.w.alice!.script });
        const v = ctx.chain.submitTransaction(p.tx);
        if (!v.ok) throw new Error(v.reason);
        ctx.memory.scriptPath = p;
        const w = p.tx.inputs[0]!.witness;
        return [
          { label: "The node says", value: "accepted", tone: "good" },
          { label: "Witness", value: `${w.length} items: ${w.slice(0, 3).map((x) => (x.length ? `${x.length}-byte signature` : "an empty slot")).join(", ")}, then the script (${w[3]!.length} bytes) and a control block (${w[4]!.length} bytes)` },
          { label: "Size", value: `${transactionSize(p.tx).vsize} virtual bytes` },
        ];
      },
      explain: "Now the script is revealed: everyone can see it was a 2-of-3 and which keys were involved. The control block proves the script was committed to by the address. The empty slot is for the key that did not sign. But a longer script costs more, which is why the key path exists.",
      expect: (ctx) => must(ctx.memory.scriptPath.tx.inputs[0].witness.length === 5, "three signature slots, the script and the control block"),
    },
    {
      title: "One signature, many people",
      intro: "Compare the two spends. The script path pays for the script and three signature slots. Real-world Taproot wallets avoid this by having the group combine their keys into one, so that their cooperative spend is a key-path spend that looks like Carol's payment, and the script is kept as a fallback if someone refuses to sign.",
      button: "Compare the sizes",
      run: (ctx) => {
        const a = transactionSize(ctx.memory.keyPath.tx).vsize;
        const b = transactionSize(ctx.memory.scriptPath.tx).vsize;
        return [
          { label: "Key path (one signature)", value: `${a} virtual bytes` },
          { label: "Script path (2-of-3)", value: `${b} virtual bytes` },
          { label: "Difference", value: `${b - a} bytes, paid for in fees` },
          { label: "Group balance left", value: String(walletBalance(ctx.chain, ctx.w.group!).spendable) + " sat" },
        ];
      },
      explain: "Taproot's idea is to make the common case (everyone agrees) cheap and private, and keep the complicated rules for when they are needed. Key aggregation (MuSig2) does the first half, and is the reason many designs are built on Taproot.",
      expect: (ctx) =>
        must(transactionSize(ctx.memory.scriptPath.tx).vsize > transactionSize(ctx.memory.keyPath.tx).vsize, "the script path is bigger than the key path"),
    },
  ],
};
