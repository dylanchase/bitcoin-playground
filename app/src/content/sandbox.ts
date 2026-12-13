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
  "The fee is not a separate field: it is whatever the inputs bring in that the outputs do not take out. A miner keeps it. Fees are charged by size, not by amount: sending a million dollars costs the same as sending one, but a transaction with more inputs is bigger and costs more. 'sat/vB' means satoshis per virtual byte; this chain's nodes refuse anything under 1.";

export const DOUBLE_SPEND_HELP =
  "A coin can only be spent once. If you try to spend the same coin in two different transactions, the nodes keep the first one they saw and refuse the other. The one exception is a payment that said it can be replaced, and only by one that pays much more: that is how a stuck payment gets bumped. So the second button works, and it redirects the money. This is why a payment with no confirmations is not final (see the experiments).";

export const SHARED_WALLET_HELP =
  "A shared wallet needs several people to agree. In a multisig, 2-of-3 means any two of three keys must sign: one lost or stolen key is not enough to lose the money, nor to spend it. Pay to one, send from it, and untick a signer to see a node refuse an under-signed payment. The Taproot versions do the same job, but on the chain a Taproot payment looks like any other one, and only the keys that were used are revealed.";
