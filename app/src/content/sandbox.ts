/** Plain-English text for the sandbox chain. Edit freely: this file is only words. */
export const SANDBOX_INTRO =
  "This is your own private Bitcoin chain, running inside this page. It follows the same rules as the real one, checked by the same code, but mining is instant and the coins are free. Nothing here touches the real network, and nothing is saved when you close the page.";

export const SANDBOX_STEPS: { title: string; text: string }[] = [
  {
    title: "1. Get some coins",
    text: "Coins are created by miners, as a reward for each block. Mine a block to alice and she is paid 50 bitcoin. Mining rewards cannot be spent until 100 more blocks are built on top of them, so use \"Give alice spendable coins\" to mine 101 blocks at once.",
  },
  {
    title: "2. Send a payment",
    text: "A wallet does not hold coins. It holds keys, and looks for outputs on the chain that those keys can spend. To pay, it picks some of them as inputs, sends the amount you chose, sends the rest back to itself as change, and signs.",
  },
  {
    title: "3. Watch it wait",
    text: "A new payment goes into the mempool, a waiting room of valid transactions. It is not confirmed yet: the coins are still in alice's wallet as far as the chain is concerned, and bob's payment is only incoming.",
  },
  {
    title: "4. Mine it",
    text: "When a miner builds a block they pick the best-paying transactions from the mempool. Once it is in a block the payment is confirmed. Try mining a block and watch the balances change.",
  },
];

export const FEE_HELP =
  "The fee is not a separate field: it is whatever the inputs bring in that the outputs do not take out. A miner keeps it. Fees are charged by size, not by amount: sending a million dollars costs the same as sending one, but a transaction with more inputs is bigger and costs more. 'sat/vB' means satoshis per virtual byte.";

/** Labels for the mempool table. */
export const CROWD_NAME = "the crowd";
export const DATA_OUTPUT = "a data output (OP_RETURN)";
export const SOMEONE = "someone";
export const moreOutputs = (n: number) => `and ${n} more`;
export const BLOCK_COLUMN = "Block";
export const BLOCK_COLUMN_HELP = "The block it would be in if nothing changes: 1 is the next one.";
export const BLOCK_LATER = "later";
export const OWN_RATE_COLUMN = "Own rate";
export const OWN_RATE_HELP = "Its own fee divided by its own size.";
export const EFFECTIVE_COLUMN = "Effective rate";
export const EFFECTIVE_HELP =
  "The rate the miner judges it at: its fee together with the waiting payments it is linked to (the ones it spends from, or a child that pays for it), divided by their size together. This is what decides when it is mined.";
/** Beside a payment that spends from another waiting one. */
export const waitsFor = (ids: string[]) => `spends from waiting ${ids.join(", ")}`;
/** Beside a payment that a waiting payment spends from. */
export const spentBy = (n: number) => (n === 1 ? "a waiting payment spends from it" : `${n} waiting payments spend from it`);

/** The mempool table's note on how the miner chooses, shown when any payment's effective rate differs from its own. */
export const PACKAGE_NOTE =
  "A payment that spends from another waiting one cannot be mined before it, so the miner judges them together. A high-paying child can pull its parent into a block: 'child pays for parent'. This sandbox's miner judges each payment with the waiting ones it spends from, as Bitcoin Core did before version 31 (2026); newer nodes sort each group of linked payments in a smarter way, which comes to the same for a parent and one child.";

/** The "speed it up with a child" control. */
export const CHILD = {
  heading: "Speed up a waiting payment with a child",
  help: "If a payment that is still waiting pays you something (or gives you change), you can spend that coin straight away with a high fee. A miner who wants your fee has to take the waiting payment too. Pick the coin and the rate you want the pair to reach.",
  coinLabel: "Coin to spend",
  targetLabel: "Target rate for the pair",
  targetAria: "Target fee rate for the pair, in satoshis per virtual byte",
  pickAgain: "Pick the next coin to spend",
  button: "Send the child",
  none: "None of these wallets has a coin from a waiting payment. Send a payment, and the recipient (or the sender, with the change) can speed it up here.",
  coinOption: (wallet: string, amount: string, parent: string) => `${wallet}: ${amount} BTC from waiting ${parent}`,
};

/** "The pair needs X sat; the parent already paid Y; so the child pays Z." */
export function childMaths(m: { target: number; ancestors: string[]; ancestorFee: bigint; ancestorVsize: number; childVsize: number; packageVsize: number; needed: bigint; childFee: bigint; setBy: "package" | "own" | "floor" }): string {
  const n = (x: bigint | number) => x.toLocaleString("en-US");
  const what = m.ancestors.length === 1 ? "the waiting payment" : `the waiting payment and the ${m.ancestors.length - 1} it spends from`;
  const sizes = `${what} (${n(m.ancestorVsize)} vB) and the child (${n(m.childVsize)} vB) come to ${n(m.packageVsize)} vB`;
  const own = (Number(m.childFee) / m.childVsize).toFixed(1);
  if (m.setBy === "package") {
    return `At ${m.target} sat/vB, ${sizes}, so together they need ${n(m.needed)} sat. ${what[0]!.toUpperCase()}${what.slice(1)} already paid ${n(m.ancestorFee)} sat, so the child pays ${n(m.childFee)} sat (${own} sat/vB on its own).`;
  }
  if (m.setBy === "own") {
    return `${what[0]!.toUpperCase()}${what.slice(1)} already pays ${m.target} sat/vB or more, so the child only needs ${m.target} sat/vB for its own ${n(m.childVsize)} vB: ${n(m.childFee)} sat. Paying less would pull the pair below the target.`;
  }
  return `The child pays ${n(m.childFee)} sat: the least this node relays for its ${n(m.childVsize)} vB, which is more than the target needs.`;
}
export const childSent = (rate: number) => `Sent. The pair now has an effective rate of ${rate.toFixed(1)} sat/vB: see the mempool above.`;

/** The fee help, with this chain's own minimum relay fee. */
export const feeHelp = (minRelayFeeRate: number) => `${FEE_HELP} This chain's nodes refuse anything under ${minRelayFeeRate} sat/vB.`;

export const DOUBLE_SPEND_HELP =
  "A coin can only be spent once. If you spend the same coin in two different transactions while the first is still waiting, a node keeps one of them. It lets the second replace the first only if the second pays more, both per byte and in total: that is how a stuck payment gets bumped, and it is also how a payment gets redirected. Whether the first one also had to say it may be replaced depends on the node's rule, which you can switch below. Either way, a payment with no confirmations is not final (see the experiments 'Not replaceable?' and 'Rewrite history').";

export const REPLACEABLE_HELP =
  "Marks the payment as replaceable (BIP125: an input sequence number below 0xfffffffe). Most wallets do this by default. Under full RBF nodes ignore the mark.";

export const RBF_RULES = {
  full: {
    label: "Full RBF (today's default)",
    text: "Any waiting payment can be replaced by one that pays more. Bitcoin Core nodes do this by default since version 28 (2024).",
  },
  optIn: {
    label: "Opt-in only (BIP125, the original rule)",
    text: "Only a payment that said it may be replaced can be. One that did not is kept, and the first one seen wins. Simplified: real BIP125 also lets a payment be replaced if a waiting payment it spends from said so, and this sandbox does not.",
  },
};

export const RBF_LABELS = {
  checkbox: "Mark as replaceable",
  legend: "This node's replacement rule",
  /** Shown beside the block height when the node is not on today's default. */
  optInActive: "This node follows the opt-in replacement rule (BIP125), not today's default.",
  switchToFull: "Switch to full RBF",
};

/** What the last payment said about being replaced. */
export const lastPaymentSignal = (signals: boolean) =>
  signals
    ? "Your last payment says it may be replaced. To send one that says it may not, untick 'Mark as replaceable' before sending."
    : "Your last payment says it may not be replaced. Under full RBF nodes ignore that; under the opt-in rule they respect it.";

export const SHARED_WALLET_HELP =
  "A shared wallet needs several people to agree. In a multisig, 2-of-3 means any two of three keys must sign: one lost or stolen key is not enough to lose the money, nor to spend it. Pay to one, send from it, and untick a signer to see a node refuse an under-signed payment. The Taproot versions do the same job, but on the chain a Taproot payment looks like any other one, and only the keys that were used are revealed.";

/** The Wallets tab's note after a reorganization. It links to the Blocks tab, which lists them. */
export const staleSetAside = (n: number) => `${n} stale block${n === 1 ? "" : "s"} set aside`;
