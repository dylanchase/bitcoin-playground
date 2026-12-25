import {
  BLOCKS_PER_YEAR,
  FEE_PAGE_SIZE,
  HIGH_FEE_RATE,
  HIGH_FEE_SATS,
  LOOKUP_BUDGET,
  OLD_COIN_BLOCKS,
  OLD_COIN_MAX_INPUTS,
  type HighFee,
  type OldCoin,
  type ReplacementSummary,
} from "@playground/data";
import {
  BIG_MOVER_MIN_SATS,
  COMMON_MULTISIG,
  LARGE_WITNESS_BYTES,
  LOCKTIME_TINY,
  MANY_INPUTS,
  MANY_OUTPUTS,
  OLD_OP_RETURN_LIMIT,
  type BlockCounts,
  type Finding,
  type ScriptOddity,
} from "@playground/engine";
import { formatBytes } from "../format";

/** Plain-English text for the Interesting page. Edit freely: this file is only words (and the small sums that go in them). */

export const INTERESTING_INTRO =
  "Most bitcoin transactions are one person paying another. But a transaction is a small program, and people use it for much more: paying hundreds of people at once, locking coins until a date, needing several signatures, writing messages into the chain. This page goes through the most recent blocks and picks out transactions that stand out, each with a line on why.";

export const HEURISTIC_NOTE =
  "\"Interesting\" is a rule of thumb, not a verdict. Nothing here says who sent a transaction or why, and an unusual transaction is not a suspicious one.";

export const limitsNote = (blocks: number) =>
  `Each of the ${blocks} blocks is downloaded once and checked in your browser. A few facts need extra questions to the network (fees, and how old coins are), so those are asked about a shortlist only: at most ${LOOKUP_BUDGET} extra requests each time you refresh.`;

// ------------------------------------------------------------------ numbers

const n = (x: number) => x.toLocaleString("en-US");

/** "137.23 BTC", "0.0028 BTC", "21,767 BTC". */
export function btc(sats: bigint | number): string {
  const v = Number(sats) / 1e8;
  if (v >= 100) return `${v.toLocaleString("en-US", { maximumFractionDigits: 0 })} BTC`;
  if (v >= 1) return `${v.toLocaleString("en-US", { maximumFractionDigits: 2 })} BTC`;
  return `${v.toLocaleString("en-US", { maximumSignificantDigits: 3 })} BTC`;
}

export const sats = (x: number) => `${n(x)} sats`;
const rate = (r: number) => (r < 10 ? r.toFixed(2) : r < 100 ? r.toFixed(1) : n(Math.round(r)));
export const satPerVb = (r: number) => `${rate(r)} sat/vB`;

export function duration(seconds: number): string {
  if (seconds < 90) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} minutes`;
  if (seconds < 172_800) return `${(seconds / 3600).toFixed(1)} hours`;
  return `${Math.round(seconds / 86_400)} days`;
}

export const years = (blocks: number) => `about ${(blocks / BLOCKS_PER_YEAR).toFixed(1)} years`;
const plural = (x: number, one: string, many = `${one}s`) => `${n(x)} ${x === 1 ? one : many}`;
/** "a, b and c". */
const listOf = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

// ------------------------------------------------------------------ categories

export interface CategoryText {
  title: string;
  blurb: string;
  /** What to say when the category is empty. */
  empty: string;
}

export const CATEGORIES = {
  "big-mover": {
    title: "Big movers",
    blurb: `The largest amounts moved, ${btc(BIG_MOVER_MIN_SATS)} or more. Shown as "up to": a transaction usually sends some of its coins back to the sender as change, and from the outside you cannot tell the payment from the change.`,
    empty: `Nothing moved ${btc(BIG_MOVER_MIN_SATS)} or more in these blocks.`,
  },
  "many-outputs": {
    title: "Many outputs",
    blurb: `Transactions that pay ${MANY_OUTPUTS} or more outputs at once. Exchanges and payment services batch their payouts like this: one transaction for hundreds of payments costs far less than hundreds of transactions.`,
    empty: `No transaction in these blocks had ${MANY_OUTPUTS} or more outputs.`,
  },
  "many-inputs": {
    title: "Many inputs",
    blurb: `Transactions that spend ${MANY_INPUTS} or more coins at once. Usually a consolidation: a wallet sweeping many small coins into one or two big ones. It is cheapest to do when fees are low, and makes later payments smaller.`,
    empty: `No transaction in these blocks had ${MANY_INPUTS} or more inputs.`,
  },
  message: {
    title: "Messages and data",
    blurb: `An output that starts with OP_RETURN can never be spent; it exists only to carry bytes. Below, readable text comes first (most of it is instructions for other systems, not notes from people), then large pieces of data. Anything over ${OLD_OP_RETURN_LIMIT} bytes is larger than nodes relayed by default until Bitcoin Core 30 (October 2025) raised that limit.`,
    empty: "No readable messages or large data in these blocks.",
  },
  script: {
    title: "Unusual scripts",
    blurb: "Almost every coin is locked to a single key. These transactions use the rest of the language: several signatures, time locks, hidden scripts revealed, and more.",
    empty: "Nothing unusual in the scripts of these blocks.",
  },
  fees: {
    title: "Oddly high fees",
    blurb: `Fees of ${btc(HIGH_FEE_SATS)} or more, or ${satPerVb(HIGH_FEE_RATE)} or more. It may be a child paying for its parent: a new payment that pays a high rate on purpose, so a cheap one it spends from gets mined with it. Or a wallet with a bad setting, someone in a hurry, or a deliberate payment to the miner. From here you cannot tell which.`,
    empty: "No unusually high fees among the transactions checked.",
  },
  "old-coins": {
    title: "Old coins waking up",
    blurb: `Coins that sat untouched for ${OLD_COIN_BLOCKS / BLOCKS_PER_YEAR} years (${n(OLD_COIN_BLOCKS)} blocks) or more before this transaction spent them. Only the biggest movers are checked, because each coin needs its own question to the network.`,
    empty: "None of the big movers checked spent coins that old.",
  },
  replaced: {
    title: "Replaced transactions",
    blurb: "While a payment waits to be mined, its sender can swap it for a new version that pays a higher fee. Nodes keep only the version paying more. The usual reasons: to get mined sooner, to add more payments to it, or to send the coins somewhere else instead (which is how a double-spend is attempted). The data cannot tell which.",
    empty: "No recent replacements to show.",
  },
} satisfies Record<string, CategoryText>;

export const WAITING = "Waiting for the blocks…";
export const WAITING_FOR_FEES = "Waiting for the blocks and fees…";
/** The run ended (an error) before every block arrived: an empty list here means "not known", not "none". */
export const STOPPED_EARLY = "The scan stopped before every block arrived (see the message above), so this covers only the blocks it got. Press Refresh to try again.";
export const NOT_CHECKED = "Not checked: the scan stopped before getting this far. Press Refresh to try again.";

export const repeatedText = (times: number) => `The same text appears in ${n(times)} transactions here; this is one of them.`;

export const FEES_HOW =
  `Checked: the first ${FEE_PAGE_SIZE} transactions of each block, where miners put the best-paying ones. A large fee further down a block would be missed.`;

export const feesChecked = (checked: number, skipped: number) =>
  `Checked ${plural(checked, "block")}.${skipped ? ` ${plural(skipped, "block")} not checked: the lookup limit for this refresh ran out.` : ""}`;

export const oldCoinsChecked = (checked: number, candidates: number) =>
  candidates === 0
    ? `Only big movers with up to ${OLD_COIN_MAX_INPUTS} inputs are checked, and there were none in these blocks.`
    : `Checked the ${plural(checked, "biggest mover")} of ${n(candidates)} with up to ${OLD_COIN_MAX_INPUTS} inputs (each input is one extra request).${checked < candidates ? " The lookup limit for this refresh cut the rest." : ""}`;

export const REPLACED_SOURCE =
  "From mempool.space's list of the 25 most recent replacements it saw. Each node sees a slightly different set, so this is a recent sample, not a history.";

// ------------------------------------------------------------------ one line per finding

/** The plain-English line for a block finding. */
export function findingLine(f: Finding): string {
  switch (f.kind) {
    case "big-mover":
      return `Up to ${btc(f.outputValue)} moved, from ${plural(f.inputs, "input")} to ${plural(f.outputs, "output")}.`;
    case "many-outputs":
      return f.inputs >= 10
        ? `Paid ${n(f.outputs)} outputs from ${n(f.inputs)} inputs. With this many inputs too, it may be a coinjoin: several people combining their coins in one transaction for privacy.`
        : `Paid ${n(f.outputs)} outputs from ${plural(f.inputs, "input")}, up to ${btc(f.outputValue)} in all.`;
    case "many-inputs":
      return `Gathered ${n(f.inputs)} coins into ${plural(f.outputs, "output")}, ${btc(f.outputValue)} in all.`;
    case "message": {
      const m = f.message;
      if (m.text !== null) return `"${m.text}${m.truncated ? "…" : ""}" (${formatBytes(m.size)})`;
      return `${formatBytes(m.size)} of data that is not text, starting ${m.hexPreview.slice(0, 24)}…`;
    }
    case "script":
      return oddityLine(f.oddity);
  }
}

const wrapperName = (w: string) => (w === "p2sh" ? "P2SH" : w === "p2wsh" ? "P2WSH" : w === "p2sh-p2wsh" ? "P2WSH inside P2SH" : "a Taproot script");

export function oddityLine(o: ScriptOddity): string {
  switch (o.kind) {
    case "bare-multisig":
      return `Output ${o.output} is a bare ${o.m}-of-${o.n} multisig: all ${o.n} public keys are written in the open.`;
    case "multisig":
      return `Input ${o.input} unlocks a ${o.m}-of-${o.n} multisig (${wrapperName(o.wrapper)}): ${o.m} of ${o.n} keys had to sign.`;
    case "taproot-script":
      return `Input ${o.input} reveals one of the hidden scripts of a Taproot output (${formatBytes(o.scriptSize)}, ${o.depth === 0 ? "the only script in its tree" : `${o.depth} level${o.depth === 1 ? "" : "s"} deep in its tree`}).`;
    case "timelock":
      return o.op === "CLTV"
        ? `Input ${o.input}'s script (${wrapperName(o.where)}) uses OP_CHECKLOCKTIMEVERIFY: the coins could not move before a set date or block.`
        : `Input ${o.input}'s script (${wrapperName(o.where)}) uses OP_CHECKSEQUENCEVERIFY: the coins had to wait a set time after they arrived.`;
    case "nonstandard-output":
      return `Output ${o.output} is a ${formatBytes(o.size)} script that matches none of the standard patterns.`;
    case "locktime": {
      const off = o.enforced ? "" : " Every input switches the lock off, though, so it had no effect.";
      return o.meaning === "date"
        ? `nLockTime is a date: not valid before ${new Date(o.lockTime * 1000).toUTCString().replace("GMT", "UTC")}.${off}`
        : `nLockTime is block ${n(o.lockTime)}, long before this block. Most wallets leave it at 0 or set it to the current block.${off}`;
    }
    case "large-witness":
      return `${formatBytes(o.bytes)} of witness data (signatures and scripts). The witness is charged at a quarter of the rate, which makes it the cheapest place to store data.`;
  }
}

// ------------------------------------------------------------------ unusual scripts, grouped

export interface OddityGroup {
  /** The findings listed in this group (none: it only has counts). */
  kinds: ScriptOddity["kind"][];
  /** Which counted-not-listed line goes with it. */
  counts?: CountGroup;
  title: string;
  blurb: string;
}

export const ODDITY_GROUPS: OddityGroup[] = [
  {
    kinds: ["multisig", "bare-multisig"],
    counts: "multisig",
    title: "Several signatures (multisig)",
    blurb:
      "An m-of-n multisig needs m signatures from n possible keys: 2-of-3 is common for company funds and careful savers. Most hide the script behind a hash until spent (P2SH, P2WSH). Bare multisig puts the keys in the output itself; today it is mostly used to store data, with \"keys\" that are really bytes.",
  },
  {
    kinds: ["taproot-script"],
    counts: "taproot",
    title: "Taproot scripts revealed",
    blurb:
      "A Taproot output can hide a tree of alternative scripts behind one key. Usually the key signs and the scripts stay secret; these spends revealed one. Inscriptions also use this path to store data, so they are counted separately.",
  },
  {
    kinds: ["timelock"],
    counts: "timelock",
    title: "Time locks in scripts",
    blurb:
      "OP_CHECKLOCKTIMEVERIFY locks coins until a date or block; OP_CHECKSEQUENCEVERIFY makes them wait a while after they arrive. Lightning channels, vaults and swaps all use them.",
  },
  {
    kinds: ["locktime"],
    counts: "locktime",
    title: "Unusual nLockTime",
    blurb:
      "Every transaction has an nLockTime field: \"not valid before this block (or date)\". Usually it is 0 or the current block, set by wallets to discourage miners from rewriting recent blocks (anti-fee-sniping). These set something else.",
  },
  { kinds: ["large-witness"], title: `Large witness (${formatBytes(LARGE_WITNESS_BYTES)} or more)`, blurb: "Witness data is where signatures go. Very large witnesses are almost always data stored in the chain, such as inscriptions." },
  { kinds: ["nonstandard-output"], title: "Non-standard outputs", blurb: "Nodes only relay outputs that fit a few known patterns, so a non-standard one usually reached a miner directly." },
  {
    kinds: [],
    counts: "fee-bumping",
    title: "Built for fee bumping",
    blurb:
      "Newer tools (Bitcoin Core 28, 2024) for raising a fee after sending. A pay-to-anchor output is a tiny output anyone can spend, so a later transaction can pay the fee for both. A version 3 transaction follows stricter relay rules (at most one unconfirmed child) that make raising its fee reliable; both are now common enough to count rather than list.",
  },
];

export type CountGroup = "message" | "multisig" | "taproot" | "timelock" | "locktime" | "fee-bumping";

/** One sentence per group of what was counted rather than listed, across the scanned blocks. */
export function countsLines(c: BlockCounts): { group: CountGroup; text: string }[] {
  const common = Object.entries(c.multisig)
    .filter(([key]) => COMMON_MULTISIG.has(key.split(" ").at(-1)!))
    .reduce((s, [, v]) => s + v, 0);
  const lines: { group: CountGroup; text: string }[] = [
    {
      group: "message",
      text: `${plural(c.opReturn, "transaction")} of ${n(c.transactions)} had an OP_RETURN output. ${n(c.runes)} of them were Runes, a token protocol, and are not listed.`,
    },
    { group: "multisig", text: `${plural(common, "spend")} of the common ${listOf([...COMMON_MULTISIG])} shapes were counted but not listed. Rarer shapes are below.` },
    { group: "taproot", text: `${plural(c.inscriptions, "transaction")} revealed an inscription (data stored in a Taproot script).` },
    { group: "timelock", text: `${plural(c.cltv, "transaction")} used OP_CHECKLOCKTIMEVERIFY and ${n(c.csv)} used OP_CHECKSEQUENCEVERIFY. A few of each are shown.` },
    {
      group: "locktime",
      text: `${plural(c.antiFeeSniping, "transaction")} set nLockTime to (about) the current block, which is ordinary. ${n(c.tinyLockTime)} set it to a block number under ${n(LOCKTIME_TINY)}, from Bitcoin's first weeks in 2009, so the lock means nothing; something uses the field as a label.`,
    },
    { group: "fee-bumping", text: `${plural(c.v3, "version 3 transaction")}, and ${plural(c.anchors, "transaction")} with a pay-to-anchor output.` },
  ];
  return lines;
}

// ------------------------------------------------------------------ fees, ages, replacements

export function highFeeLine(f: HighFee): string {
  const share = f.outputValue > 0 ? f.fee / f.outputValue : null;
  const shareText = share !== null && share >= 0.01 ? ` That is ${(share * 100).toFixed(share >= 0.1 ? 0 : 1)}% of the ${btc(f.outputValue)} it sent.` : "";
  return `Paid ${sats(f.fee)} (${btc(f.fee)}) in fees, ${satPerVb(f.rate)}.${shareText}`;
}

export function oldCoinLine(o: OldCoin): string {
  return `Spent coins created in block ${n(o.prevHeight)}, ${n(o.ageBlocks)} blocks (${years(o.ageBlocks)}) before. Up to ${btc(o.outputValue)} moved.`;
}

function rateChange(factor: number): string {
  if (!Number.isFinite(factor)) return "with a fee where there was none";
  if (Math.abs(factor - 1) < 0.001) return "at the same fee rate";
  if (factor < 1.05) return "with a slightly higher fee rate";
  if (factor < 1.9) return `with the fee rate up ${Math.round((factor - 1) * 100)}%`;
  if (factor < 2.1) return "with the fee rate doubled";
  if (factor < 3.2 && factor >= 2.8) return "with the fee rate tripled";
  return `with ${factor.toFixed(1)} times the fee rate`;
}

/** "Replaced after 18 seconds, with the fee rate doubled." */
export function replacementLine(s: ReplacementSummary): string {
  const first = `Replaced after ${duration(s.delaySeconds)}, ${rateChange(s.rateFactor)}.`;
  const chain = s.versions > 2 ? ` This is version ${s.versions}: it was replaced ${s.versions - 1} times over ${duration(s.totalSeconds)}.` : "";
  return first + chain;
}

/** Facts worth saying about a replacement, beyond the one line. */
export function replacementNotes(s: ReplacementSummary): string[] {
  const notes = [s.extraFee === 0 ? "It paid the same fee as the version it replaced, so something other than the fee changed." : `${sats(s.extraFee)} more in fees than the version it replaced.`];
  if (s.effectiveDiffers) notes.push(EFFECTIVE_RATE_NOTE);
  if (s.feeFromOutputs) notes.push("The outputs went down by exactly the extra fee: the extra was taken from what was being sent, or from the change.");
  else if (s.valueChange !== null && s.valueChange !== 0) notes.push(`The outputs changed by ${sats(s.valueChange)}, not just by the extra fee: who gets paid, or how much, changed too.`);
  notes.push(s.mined ? "The new version has since been mined." : "Not mined yet, when this list was fetched.");
  return notes;
}

/** mempool.space's own rate for a replacement often differs from fee / size; this says what we show instead. */
export const EFFECTIVE_RATE_NOTE =
  "mempool.space reports a different \"effective\" rate for this one (shown in the table). That usually means it depends on another payment still waiting, and the two are judged together. The fee rate above is this version's own: its fee divided by its size.";

export const FULL_RBF_TRY = "Try it in the sandbox: \"Not replaceable?\"";

export const FULL_RBF_NOTE =
  "Full RBF: an earlier version never said it could be replaced, and was replaced anyway. Since Bitcoin Core 28 (2024), nodes accept such replacements by default, so a waiting payment can always be swapped while it waits.";
