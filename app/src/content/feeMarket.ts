import { waitRange, type FeeLevel, type MarketMood, type QueuePosition } from "@playground/data";
import { formatBytes } from "../format";

/** Plain-English text for the fee market page. Edit freely: this file is only words. */
export const FEE_MARKET_INTRO =
  "Every payment waiting to be mined offers a fee, and miners fill each block with the best-paying ones first. So how long you wait depends on one number: your fee rate, the fee divided by the payment's size. This page shows what is waiting right now, and lets you follow your own payment through the line.";

export const FEE_GLOSSARY: { term: string; text: string }[] = [
  {
    term: "Mempool",
    text: "The waiting room. A node keeps every valid payment it has heard about that is not in a block yet. There is no single mempool: each node has its own, and they differ a little. These numbers come from one well-connected one.",
  },
  {
    term: "Fee rate (sat/vB)",
    text: "Fees are charged by size, not by amount. The fee rate is the fee in satoshis (a hundred-millionth of a bitcoin) divided by the size in virtual bytes. Sending a fortune costs the same as sending a coffee if the transactions are the same size.",
  },
  {
    term: "Virtual byte (vB)",
    text: "A measure of size that counts signature data at a discount (this is SegWit). A block has room for about a million of them, so a typical payment of 140 vB means roughly 7,000 payments fit in a block.",
  },
  {
    term: "Effective fee rate",
    text: "If a payment depends on another one that is still waiting, miners judge the two together. The effective rate is the fee of both divided by the size of both, and it is the one that decides when the payment is mined. This is how a stuck payment can be rescued by the person it pays: see the sandbox experiment 'Rescue a stuck payment'.",
  },
  {
    term: "Confirmations",
    text: "A payment with one confirmation is in the latest block. Each block built on top of that adds one more, and each makes it much harder to undo. Six is the traditional number to wait for large amounts.",
  },
];

const rate = (r: number) => (r < 1 ? r.toFixed(2) : r < 10 ? r.toFixed(1) : String(Math.round(r)));
export const formatRate = (r: number) => `${rate(r)} sat/vB`;

export function formatWait(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes`;
  const h = minutes / 60;
  return Number.isInteger(h) ? `${h} hour${h === 1 ? "" : "s"}` : `${h.toFixed(1)} hours`;
}

export function moodHeadline(m: MarketMood): string {
  if (m.level === "quiet") return "Fees are very low right now.";
  if (m.level === "moderate") return "Fees are moderate right now.";
  return "Fees are high right now: the line is competitive.";
}

/** `vsize` is the virtual bytes waiting. */
export function moodDetail(m: MarketMood, vsize: number): string {
  if (vsize === 0) return "Nothing is waiting right now, so any payment that relays will be in the next block.";
  const blocks = Math.round(m.waitingBlocks);
  const worth = m.waitingBlocks < 0.5 ? "less than a block's worth" : blocks === 1 ? "about 1 block's worth" : `roughly ${blocks} blocks' worth`;
  const size = `About ${formatBytes(vsize)} of payments are waiting, ${worth}.`;
  if (m.waitingBlocks < 1) return `${size} It all fits in the next block, so any fee that the network accepts will do.`;
  if (m.level === "quiet") {
    return `${size} But most of them pay very little, so a slightly higher fee jumps the line. To be in the next block, pay at least ${formatRate(m.nextBlockRate)}.`;
  }
  return `${size} To be in the next block, pay at least ${formatRate(m.nextBlockRate)}.`;
}

const minutesText = (m: number) => (m < 90 ? `${Math.round(m)} minute${Math.round(m) === 1 ? "" : "s"}` : `${(m / 60).toFixed(1)} hours`);

/** "usually between 2 and 23 minutes": the middle 80% of how long the nth block takes. Blocks arrive at random. */
export function formatRange(firstBlock: number, lastBlock = firstBlock): string {
  return `usually between ${minutesText(waitRange(firstBlock).low)} and ${minutesText(waitRange(lastBlock).high)}`;
}

/** True when the payment could be in different blocks, because it sits inside a bin that spans several. */
export const spansBlocks = (p: QueuePosition) => p.lastBlock > p.firstBlock;

/** How long to expect, for one block or for a range of blocks. */
export function expectText(p: QueuePosition): string {
  if (!spansBlocks(p)) return `Expect it in about ${formatWait(p.minutes)} on average: ${formatRange(p.block)}.`;
  return `Expect it in anywhere from about ${formatWait(p.firstBlock * 10)} to ${formatWait(p.lastBlock * 10)} on average: ${formatRange(p.firstBlock, p.lastBlock)}.`;
}

/** What "ahead of it" means, with the real uncertainty, not a fixed figure. */
export function aheadText(p: QueuePosition): string {
  if (p.uncertainty === 0) return p.bytesAhead === 0 ? "nothing" : `${formatBytes(Math.round(p.bytesAhead))} of payments paying more`;
  if (!spansBlocks(p)) return `about ${formatBytes(Math.round(p.bytesAhead))} of payments paying more or the same (an estimate, good to about ${formatBytes(Math.round(p.uncertainty))})`;
  return `somewhere between ${formatBytes(Math.round(p.bytesAheadMin))} and ${formatBytes(Math.round(p.bytesAheadMax))}. Many waiting payments pay almost exactly the same as this one (${formatBytes(Math.round(p.uncertainty * 2))} of them), and this data cannot say which of them is mined first.`;
}

export function levelText(l: FeeLevel): string {
  if (l.tooHigh) return `No fee can promise it: even the best-paying group does not fit in ${l.blocks} block${l.blocks === 1 ? "" : "s"}.`;
  if (l.anyFee && l.rate === 0) return "Any fee: nothing is waiting.";
  if (l.anyFee) return `Any fee: nothing is competing for these blocks (the lowest waiting is ${formatRate(l.rate)}).`;
  return `At least ${formatRate(l.rate)}`;
}

export const WAIT_CAVEAT =
  "Blocks are found at random, ten minutes apart on average. A block can follow another within seconds, or take an hour. Treat every time here as an average, not a promise.";

export const BARS_HELP =
  "Waiting payments are grouped in bins, labelled by their lowest rate, so the top bar can include payments paying much more than its label. Bins are small near the top of the line (about 50 kB) but can be many megabytes at the bottom, where most payments pay nearly the same. Each bar is how much is waiting at that fee rate. The next-block payments are at the top. The label on the right says which block each group would fill: block 1 is the next one found, block 2 the one after it, and so on.";

export function blockRange(from: number, to: number): string {
  return from === to ? `block ${from}` : `blocks ${from} to ${to}`;
}

export const WATCH_INTRO =
  "Paste the id of a payment you made, or any unconfirmed one. This page checks the network every 30 seconds, tells you where the payment sits in the line and about when it should be mined, and tells you when it is. You can switch to another browser tab and leave this one open: its title changes when the payment is confirmed. (Switching to another page of this site stops the watching.)";

export const WATCH_MISSING =
  "The network does not know this payment. Either it has not reached this node yet (wait a few seconds and check again), it was replaced by a version paying more, or it was dropped, for example because its fee was too low for too long. Nothing is lost: a dropped or replaced payment never happened, and the coins are still in the wallet that held them.";

/** When the lookup of a payment's parents and children failed, so that its own rate is not passed off as the one that decides. */
export const RELATIVES_FAILED =
  "We could not check whether this payment is bundled with others that are waiting, so this uses its own fee rate. The rate that really decides may differ.";

/** When looking at a watched payment failed. `reason` may or may not end in a full stop. */
export function watchFailed(reason: string): string {
  return `Could not check the payment: ${reason.replace(/\.$/, "")}. This page will look again by itself.`;
}

export function pendingText(p: QueuePosition): string {
  if (spansBlocks(p)) {
    return `It is somewhere between ${p.firstBlock === 1 ? "the next block" : `block ${p.firstBlock}`} and block ${p.lastBlock} of the line.`;
  }
  if (p.block === 1) return "It is in line for the next block.";
  return `It is in line for block ${p.block}: ${p.block - 1} full block${p.block === 2 ? "" : "s"} of better-paying payments are ahead of it.`;
}

/** The experiments this page points to by name. Each name is a link that opens that experiment. */
export const EXPERIMENT_LINKS = {
  stuck: { id: "stuck-transaction", title: "The stuck transaction" },
  rescue: { id: "rescue-stuck-payment", title: "Rescue a stuck payment" },
};

/** Under the fee levels, followed by the link to the stuck payment experiment. */
export const TRY_STUCK = "Want to see a payment get stuck, and fix it, without risking real money? Try the sandbox experiment";

/** On a waiting payment. The link to the stuck payment experiment goes before `and`, the one to the rescue after it. */
export const RAISE_FEE_HELP = {
  before:
    "If it is taking too long, the sender can replace it with a version that pays more (replace-by-fee), or the receiver can pay a high fee on a second payment that spends the first one's output, so that miners take both. You can try both in the sandbox:",
  and: "and",
};
/** Beside a waiting payment's effective rate: a link to the experiment that shows where it comes from. */
export const EFFECTIVE_RATE_LINK = "See how it works in the sandbox";

export const SIX_CONFIRMATIONS =
  "Six confirmations means six blocks were built on top of the one holding this payment. Undoing it would mean redoing all that work, which is why people wait for several confirmations before treating a large payment as final.";
