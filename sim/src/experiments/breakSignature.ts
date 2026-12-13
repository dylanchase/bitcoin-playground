import { transactionFee } from "@playground/engine";
import { buildPayment, walletBalance } from "../wallet";
import { bytesToHex } from "@playground/engine";
import { COIN, must, short, standardContext } from "./helpers";
import type { Ctx, Experiment } from "./types";

const tamper = (ctx: Ctx, change: (tx: ReturnType<typeof clone>) => void) => {
  const tx = clone(ctx.memory.payment.tx);
  change(tx);
  return ctx.chain.submitTransaction(tx);
};
const clone = (tx: any) => structuredClone(tx) as typeof tx;

export const breakSignature: Experiment = {
  id: "break-a-signature",
  title: "Break a signature",
  summary: "Sign a payment, then change one tiny thing and see exactly why the network refuses it.",
  teaches: ["what a signature covers", "why transactions cannot be edited", "how nodes check signatures"],
  setup: () => standardContext(101),
  steps: [
    {
      title: "Sign a payment, without sending it",
      intro: "Alice builds a payment of 1 bitcoin to Bob and signs it. We keep it to ourselves for now, so we can mess with it.",
      button: "Sign it",
      run: (ctx) => {
        const p = buildPayment(ctx.chain, ctx.w.alice!, { to: ctx.w.bob!.address, amount: COIN, feeRate: 2 });
        ctx.memory.payment = p;
        const [sig, key] = p.tx.inputs[0]!.witness;
        return [
          { label: "Signature", value: `${bytesToHex(sig!).slice(0, 24)}…  (${sig!.length} bytes)` },
          { label: "Public key", value: `${bytesToHex(key!).slice(0, 24)}…  (${key!.length} bytes)` },
          { label: "Fee", value: `${p.fee} sat` },
        ];
      },
      explain: "A signature is a proof, using Alice's private key, that she approves exactly this transaction. Not 'a payment from Alice' in general. This one: these inputs, these outputs, these amounts.",
      expect: (ctx) => must(ctx.memory.payment.tx.inputs[0].witness.length === 2, "a P2WPKH witness has a signature and a key"),
    },
    {
      title: "Change the amount by one satoshi",
      intro: "Take the signed payment and make Bob's output one satoshi smaller. That makes the fee one satoshi bigger, which nobody could object to. Then offer it to the node.",
      predict: {
        question: "Will the node accept it?",
        options: ["Yes, a tiny change that only helps the miner", "No"],
        answer: 1,
        why: "The node works out what the transaction looks like and checks whether Alice's signature approves that. It approves the original amount, not this one, so the check fails. There is no such thing as a small change to a signed transaction.",
      },
      button: "Change it and send it",
      run: (ctx) => {
        const v = tamper(ctx, (tx) => (tx.outputs[0].value -= 1n));
        return [{ label: "The node says", value: v.ok ? "accepted" : v.reason, tone: v.ok ? "good" : "bad" }];
      },
      explain: "The signature is checked against a fingerprint (a hash) of the transaction. Change a single bit and the fingerprint is completely different, so the old signature no longer matches.",
      expect: (ctx) => must(ctx.chain.mempool.size === 0, "nothing should have been accepted"),
    },
    {
      title: "Redirect the money",
      intro: "Now keep the amount but change who is paid: swap Bob's address for Carol's. This is what a thief would want to do.",
      predict: {
        question: "Will the node accept it?",
        options: ["Yes, the amount is the same", "No"],
        answer: 1,
        why: "The signature covers every output's amount and its locking script. An attacker who sees a transaction cannot redirect it without the private key.",
      },
      button: "Redirect it and send it",
      run: (ctx) => {
        const v = tamper(ctx, (tx) => (tx.outputs[0].scriptPubKey = ctx.w.carol!.script));
        return [{ label: "The node says", value: v.ok ? "accepted" : v.reason, tone: v.ok ? "good" : "bad" }];
      },
      explain: "Same failure, same reason: the signature does not match the transaction. The network never needs to know who is trying it.",
      expect: (ctx) => must(ctx.chain.mempool.size === 0, "nothing should have been accepted"),
    },
    {
      title: "Damage the signature itself",
      intro: "Leave the transaction alone and flip one bit inside the signature.",
      predict: {
        question: "Will the node accept it?",
        options: ["Yes, one bit out of 576 is too small to matter", "No"],
        answer: 1,
        why: "A signature is a pair of large numbers, and the check is an equation. Change either of them and the equation does not balance.",
      },
      button: "Flip a bit and send it",
      run: (ctx) => {
        const v = tamper(ctx, (tx) => (tx.inputs[0].witness[0][10] ^= 1));
        return [{ label: "The node says", value: v.ok ? "accepted" : v.reason, tone: v.ok ? "good" : "bad" }];
      },
      explain: "The node's check is OP_CHECKSIG: it takes the signature and public key from the witness, rebuilds what was signed, and returns true or false. Here it returned false, so the script failed and so did the spend.",
      expect: (ctx) => must(ctx.chain.mempool.size === 0, "nothing should have been accepted"),
    },
    {
      title: "Send the real one",
      intro: "Finally send the signed payment exactly as Alice made it.",
      button: "Send the original",
      run: (ctx) => {
        const v = ctx.chain.submitTransaction(ctx.memory.payment.tx);
        return [
          { label: "The node says", value: v.ok ? `accepted: ${short(v.txid)}` : v.reason, tone: v.ok ? "good" : "bad" },
          { label: "Fee", value: `${ctx.memory.payment.fee} sat (the node worked it out from the inputs and outputs)` },
        ];
      },
      explain: "Valid, so accepted. Everything a node needs to check is in the transaction itself: the coins it spends, the signature, and the locking script on each coin. No account, no password, no one to ask.",
      expect: (ctx) => must(ctx.chain.mempool.size === 1 && walletBalance(ctx.chain, ctx.w.bob!).incoming === COIN && transactionFee(ctx.memory.payment.tx, ctx.memory.payment.inputs) > 0n, "the real payment should be waiting"),
    },
  ],
};
