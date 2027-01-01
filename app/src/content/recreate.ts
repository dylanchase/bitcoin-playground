import type { QueuePosition, Relatives } from "@playground/data";
import { COINBASE_RESERVED_WEIGHT, type BumpAdvice, type InputKind, type ScenarioNote, type ScenarioPlan } from "@playground/sim";
import { shortHex, timeAgo } from "../format";
import { formatRate } from "./feeMarket";

/** Plain-English text for "Recreate in sandbox". Edit freely: this file is only words. */

export const RECREATE_BUTTON = "Recreate in sandbox";
export const RECREATE_BUSY = "Building the model…";
export const RECREATE_HELP =
  "A real payment cannot be bumped from here: it is signed with keys only its sender holds. But its situation can be copied. This builds a model of its place in line in your private sandbox, with a lookalike payment you control.";

export const RECREATE_CONFIRMED = "This payment is already in a block, so there is no line to recreate. Try one that is still waiting.";
export const RECREATE_MISSING = "The network does not know this transaction (it may never have been sent, or it was replaced or dropped), so there is no line to recreate.";
export const RECREATE_ZERO_FEE =
  "This payment pays no fee of its own. Nodes relay it only together with a child that pays for both (a package), which this model does not cover.";
export const RECREATE_FAILED = (reason: string) => `Could not build the model: ${reason}`;
export const BUMP_NO_RATE = "Enter a fee rate in sat/vB, like 1.5.";
export const NEXT_BLOCK_LABEL = "Next block";
export const HOUR_LABEL = "Within an hour";

export const RECREATE_COINBASE = "This is a block reward (a coinbase transaction). It is never in the mempool, so there is no line to recreate.";

const sats = (n: bigint | number) => `${n.toLocaleString("en-US")} sat`;
const blocks = (n: number) => `${n} block${n === 1 ? "" : "s"}`;

export interface RealPayment {
  txid: string;
  fee: number;
  vsize: number;
  /** Its own fee rate: fee / size. */
  rate: number;
  /** With unconfirmed parents and children counted. */
  effectiveRate: number;
  relatives: Relatives;
  position: QueuePosition;
  /** When the mempool snapshot was taken, in milliseconds. */
  snapshotAt: number;
}

export function scenarioTitle(real: RealPayment): string {
  return `A model of ${shortHex(real.txid, 6)}'s place in line`;
}

/** The opening paragraph: the situation, then the challenge. */
/** Whether parents or children change the rate that decides by more than 1%. */
const bundled = (real: RealPayment) => Math.abs(real.effectiveRate - real.rate) / real.rate > 0.01;

export function scenarioIntro(real: RealPayment, plan: ScenarioPlan): string {
  const own = bundled(real) ? "Judged by its own fee alone, your" : "Your";
  const who = `${own} real payment (${shortHex(real.txid, 6)}, ${formatRate(real.rate)}, ${Math.round(real.vsize).toLocaleString("en-US")} vB)`;
  const ahead = Math.floor(plan.realBlocksAhead);
  if (ahead === 0) {
    return `Nothing is stuck right now. ${who} pays enough for the next block: the line ahead of it is less than one block long. This is a model of that line, so you can still see how it works: mine a block and it is confirmed, or send a cheaper payment of your own and see where it lands.`;
  }
  return `${who} is about ${blocks(ahead)} from being mined: that many blocks' worth of better-paying payments are ahead of it. This is a model of that line. Try to get it confirmed sooner. How much extra does it take?`;
}

/** The line is only known in bands of fee rates, so the position is a range. */
export function rangeNote(plan: ScenarioPlan): string | null {
  const low = Math.floor(plan.realAheadMin / 1_000_000) + 1;
  const high = Math.floor(Math.max(plan.realAheadMin, plan.realAheadMax - 1) / 1_000_000) + 1;
  if (low === high) return null;
  return `The real line is only known in bands of fee rates, and the band this payment is in is big, so it could be anywhere from ${low === 1 ? "the next block" : `block ${low}`} to block ${high}. The model puts it in the middle.`;
}

export function howItWorks(plan: ScenarioPlan, crowd: number, real: RealPayment): string {
  const blockVsize = Math.round((plan.blockMaxWeight - COINBASE_RESERVED_WEIGHT) / 4);
  return `A real block holds about 1,000,000 vB. Here a block holds ${blockVsize.toLocaleString("en-US")} vB, and the crowd is scaled down by the same factor: ${crowd} payments, each standing for about ${Math.round(1_000_000 / plan.perBlock).toLocaleString("en-US")} vB of real ones and paying their fee rate. So a payment that is ${blocks(3)} from the front of the real line is ${blocks(3)} from the front here. The rates come from the real mempool as it was ${timeAgo(real.snapshotAt / 1000)}; the real line has moved on since. This model's nodes accept fees down to ${formatRate(plan.floor)}, the lowest rate in that mempool: payments that cheap are being relayed on the real network, though a node that keeps the long-standing default of 1 sat/vB refuses them.`;
}

const KIND_NAMES: Record<InputKind, string> = {
  p2pkh: "legacy (P2PKH)",
  p2wpkh: "SegWit (P2WPKH)",
  p2tr: "Taproot",
  "p2wsh-multisig": "SegWit multisig",
  p2wsh: "a SegWit script",
  "p2tr-script": "a Taproot script",
  "p2sh-p2wpkh": "SegWit wrapped in P2SH",
  "p2sh-p2wsh": "a SegWit script wrapped in P2SH",
  "p2sh-multisig": "P2SH multisig",
  p2sh: "a P2SH script",
  p2pk: "pay-to-public-key, the oldest kind",
  other: "an unusual script",
};

/** One line per way the model differs from the real payment. */
export function noteText(note: ScenarioNote): string | null {
  switch (note.kind) {
    case "unusual-inputs":
      return `The real one spends ${note.inputKinds.map((k) => KIND_NAMES[k]).join(" and ")} inputs, which the sandbox's wallets do not make. This model uses ordinary SegWit ones of a similar size.`;
    case "multisig-approx":
      return `The real one is a ${note.real.required}-of-${note.real.total} multisig. The sandbox has 2-of-2 and 2-of-3 wallets, so this model uses 2-of-3; the size differs a little.`;
    case "mixed-inputs":
      return `The real one mixes several kinds of inputs (${note.inputKinds.map((k) => KIND_NAMES[k]).join(", ")}). A sandbox wallet makes one kind, so this model uses the most common one for all of them.`;
    case "inputs-cut":
      return `The real one has ${note.real} inputs. The model stops at ${note.model}, so it is smaller.`;
    case "outputs-cut":
      return `The real one has ${note.real} outputs. The model stops at ${note.model}, so it is smaller.`;
    case "size":
      return `Size: the real one is ${note.real.toLocaleString("en-US", { maximumFractionDigits: 0 })} vB and this lookalike is ${note.model.toLocaleString("en-US")} vB, more than 10% apart. The fee rate is the same, which is what decides its place in line, but a bump costs ${note.model > note.real ? "more" : "less"} in satoshis here than it would for the real one.`;
    case "queue-cut":
      return `The real line is about ${blocks(note.realBlocksAhead)} long ahead of this payment. The model shows only the first ${note.modelBlocksAhead}, so here it waits fewer blocks than it really would. The fees needed to jump ahead are the real ones.`;
    case "calm":
      return null; // said in the intro
  }
}

export function relativesNote(real: RealPayment): string | null {
  const r = real.relatives;
  if (r === "failed") return "We could not check whether the real one has unconfirmed parents or children. If it does, miners judge them together, and the rate that really decides is a different one. This model uses its own rate.";
  if (!r || (r.ancestors === 0 && r.descendants === 0)) return null;
  const parts = [r.ancestors > 0 ? `${r.ancestors} unconfirmed parent${r.ancestors === 1 ? "" : "s"}` : "", r.descendants > 0 ? `${r.descendants} unconfirmed child${r.descendants === 1 ? "" : "ren"}` : ""].filter(Boolean);
  const rates = bundled(real)
    ? `Miners judge them together, so the rate that really decides is ${formatRate(real.effectiveRate)}, not its own ${formatRate(real.rate)}.`
    : "Miners judge them together, though here the rate comes out about the same as its own.";
  return `The real one has ${parts.join(" and ")}. ${rates} This model leaves them out and uses its own rate.`;
}

export const POSITION_LABEL = "Your lookalike";
export function positionText(block: number | null, state: "waiting" | "gone"): string {
  if (state === "gone") return "No longer waiting: it was replaced by another payment that spent the same coins.";
  if (block === null) return "Waiting, further back than this page looks.";
  if (block === 1) return "In line for the next block.";
  return `In line for block ${block} of the model: ${blocks(block - 1)} of better-paying payments ahead.`;
}

export function minedText(height: number, waited: number): string {
  return `Mined in block ${height.toLocaleString("en-US")}, after ${blocks(waited)}.`;
}

/** The readout: what it takes to be in the next block, or the next six. */
export function bumpText(advice: BumpAdvice, within: 1 | 6): string {
  const target = within === 1 ? "the next block" : "one of the next 6 blocks (about an hour, on average)";
  switch (advice.kind) {
    case "gone":
      return "";
    case "already":
      return `It already pays enough to be in ${target}.`;
    case "impossible":
      return `No bump can get it into ${target}: ${advice.reason}`;
    case "bump":
      return `To be in ${target}: replace it at ${formatRate(advice.rate)}. That pays ${sats(advice.fee)} in all, ${sats(advice.extra)} more than now.${advice.setByRules ? " The replacement rules set this price, not the line: a replacement must pay the old fee again plus the minimum relay fee for its own size." : ""}`;
  }
}

export const READOUT_HELP =
  "Worked out from the model's mempool as it is now, and checked by building the replacement: it must pay a higher rate than the one it replaces, and at least the minimum relay fee extra for its own size. Mine or bump and it updates.";

export const BUMP_LABEL = "Raise its fee to";
export const BUMP_BUTTON = "Replace it";
export function bumpDone(rate: number, fee: bigint, block: number | null): string {
  return `Replaced: the new version pays ${formatRate(rate)} (${sats(fee)}).${block === 1 ? " It is in line for the next block." : block ? ` It is in line for block ${block}.` : ""} Mine a block to see.`;
}

/** Points from the scenario card to the experiment on child pays for parent. */
export const CPFP_POINTER =
  "Only the sender can replace a payment. Anyone it pays, including the sender through the change, can instead spend that coin with a high fee so a miner takes both: 'child pays for parent'. You can try it below, under the mempool, and the experiment shows it step by step.";
export const CPFP_POINTER_BUTTON = "Open 'Rescue a stuck payment'";

export const REAL_LINK =
  "What this says about the real payment: the same rate would put it in the same place in the real line, so the readout is roughly what its sender would have had to pay. The real line keeps changing, though, so treat it as a guide, not a quote.";
