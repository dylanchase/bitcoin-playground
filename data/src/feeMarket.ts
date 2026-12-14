/**
 * The fee market: how much is waiting to be mined at each fee rate, where one payment sits in that line, and how long
 * it should take. Pure functions over the mempool's fee histogram, so they are easy to test and never touch the network.
 *
 * Fee rates are in satoshis per virtual byte (sat/vB) and are fractional: the real network carries payments well below
 * 1 sat/vB. Sizes are in virtual bytes (vB).
 */

/** About what one block holds, in virtual bytes (4,000,000 weight units / 4). */
export const BLOCK_VSIZE = 1_000_000;
/** Blocks arrive at random, ten minutes apart on average. */
export const MINUTES_PER_BLOCK = 10;

/**
 * The mempool's fee histogram: pairs of [fee rate, virtual bytes], from the highest rate down. Each pair is a bin of
 * waiting transactions, and the rate is the **lowest** in the bin, not the exact rate of everything in it. (Checked against
 * live data: the top bin was labelled 3.25 sat/vB while the next block held payments up to 477 sat/vB, so those must sit in
 * that top bin.) Bins are about 50 kB near the top of the queue but can be many megabytes at the bottom: in a quiet market
 * one bin held 14.7 MB at 0.12 sat/vB. A payment inside such a bin can be anywhere in it, and this data cannot say where.
 */
export type FeeHistogram = readonly (readonly [rate: number, vsize: number])[];

export interface MempoolSummary {
  /** Transactions waiting. */
  count: number;
  /** Virtual bytes waiting. */
  vsize: number;
  histogram: FeeHistogram;
  /** When this snapshot was fetched, in milliseconds since 1970. Set by the cache, so a reused snapshot keeps its true age. */
  fetchedAt?: number;
}

/** Everything that would be mined before a payment at `rate`, and so which block it lands in. */
export interface QueuePosition {
  /** The middle estimate of virtual bytes of payments that would be mined first. */
  bytesAhead: number;
  /** The fewest and most that could be ahead: the bins certainly ahead, and those plus the whole bin that contains the rate. */
  bytesAheadMin: number;
  bytesAheadMax: number;
  /** Half the size of the containing bin: how far `bytesAhead` could be off (0 when the rate is clear of every bin). */
  uncertainty: number;
  /** The middle estimate: 1 means the next block, 2 the one after, and so on. */
  block: number;
  /** The earliest and latest block it could be in. They differ when the containing bin spans blocks. */
  firstBlock: number;
  lastBlock: number;
  /** The average wait until `block`. A guide, not a promise. */
  minutes: number;
}

/** Virtual bytes of waiting payments in bins labelled `rate` or higher. Every bin's label is its lowest rate, so this is exact for the bins it counts. */
export function bytesAtOrAbove(histogram: FeeHistogram, rate: number): number {
  let total = 0;
  for (const [r, vsize] of histogram) if (r >= rate) total += vsize;
  return total;
}

/**
 * Where a payment paying `rate` sits in line. Bins labelled above `rate` are certainly ahead. The bin that contains `rate`
 * (the first one labelled at or below it) holds payments both above and below, so the answer is a range: from none of that
 * bin ahead to all of it, with half as the middle estimate. A 50 kB bin makes that range negligible; a 14 MB bin spans about
 * fourteen blocks, and the range says so. The payment's own size is not subtracted: it may or may not be in the histogram yet.
 */
export function queuePosition(histogram: FeeHistogram, rate: number): QueuePosition {
  let certain = 0;
  let containingSize = 0;
  let found = false;
  for (const [r, vsize] of [...histogram].sort((a, b) => b[0] - a[0])) {
    if (r > rate) certain += vsize;
    else if (!found && vsize > 0) {
      containingSize = vsize;
      found = true;
    }
  }
  const blockOf = (bytes: number) => Math.floor(bytes / BLOCK_VSIZE) + 1;
  const bytesAhead = certain + containingSize / 2;
  const bytesAheadMax = certain + containingSize;
  const block = blockOf(bytesAhead);
  return {
    bytesAhead,
    bytesAheadMin: certain,
    bytesAheadMax,
    uncertainty: containingSize / 2,
    block,
    firstBlock: blockOf(certain),
    // The last byte of the bin is at max - 1: a bin that ends exactly on a block boundary does not reach the next block.
    lastBlock: blockOf(Math.max(certain, bytesAheadMax - 1)),
    minutes: block * MINUTES_PER_BLOCK,
  };
}

/**
 * How long until the nth block is found, as the 10th and 90th percentiles in minutes (so "usually between these", with
 * the average as MINUTES_PER_BLOCK × n). Blocks are found at random, so the wait to the nth is Gamma-distributed: the
 * chance that fewer than n blocks arrived by time t is a Poisson sum, solved here for t by bisection.
 */
export function waitRange(block: number): { low: number; high: number; average: number } {
  const quantile = (p: number) => {
    const cdf = (t: number) => {
      const x = t / MINUTES_PER_BLOCK;
      let term = Math.exp(-x);
      let sum = term;
      for (let k = 1; k < block; k++) {
        term *= x / k;
        sum += term;
      }
      return 1 - sum;
    };
    let lo = 0;
    let hi = MINUTES_PER_BLOCK * (block + 10 * Math.sqrt(block) + 10);
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (cdf(mid) < p) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  };
  return { low: quantile(0.1), high: quantile(0.9), average: block * MINUTES_PER_BLOCK };
}

export interface FeeLevel {
  /** The target: get into one of the next this-many blocks. */
  blocks: number;
  minutes: number;
  /** The lowest fee rate that gets there. */
  rate: number;
  /** True when nothing competes for these blocks, so the lowest rate in the mempool is enough. */
  anyFee: boolean;
  /** True when even the highest bin is too big to fit in these blocks, so no rate can promise it. */
  tooHigh: boolean;
}

/** What fee rate gets a payment into the next 1, 3 or 6 blocks (about 10 minutes, 30 minutes, an hour). */
export function feeLevels(histogram: FeeHistogram, targets: readonly number[] = [1, 3, 6]): FeeLevel[] {
  // Bins sharing a label are one step: a rate is only reachable if everything labelled at or above it fits.
  const byRate = new Map<number, number>();
  for (const [r, v] of histogram) if (r > 0 && v > 0) byRate.set(r, (byRate.get(r) ?? 0) + v);
  const positive = [...byRate].sort((a, b) => b[0] - a[0]);
  return targets.map((blocks) => {
    const capacity = blocks * BLOCK_VSIZE;
    let cumulative = 0;
    let best: number | null = null;
    for (const [rate, vsize] of positive) {
      cumulative += vsize;
      if (cumulative > capacity) break;
      best = rate;
    }
    const minutes = blocks * MINUTES_PER_BLOCK;
    if (positive.length === 0) return { blocks, minutes, rate: 0, anyFee: true, tooHigh: false };
    if (best === null) return { blocks, minutes, rate: positive[0]![0], anyFee: false, tooHigh: true };
    const everything = best === positive[positive.length - 1]![0];
    return { blocks, minutes, rate: best, anyFee: everything, tooHigh: false };
  });
}

/** The lower edge of each fee band, in sat/vB. The last band is open-ended. */
export const FEE_BAND_EDGES = [0, 0.2, 0.5, 1, 2, 3, 5, 8, 12, 20, 35, 60, 100, 200] as const;

export interface FeeBand {
  /** The band covers rates from `from` up to, not including, `to` (null: no upper limit). */
  from: number;
  to: number | null;
  vsize: number;
  /** The blocks this band's payments would fill, counting the next block as 1. */
  fromBlock: number;
  toBlock: number;
}

/** The histogram regrouped into readable fee bands, highest first, trimmed to the bands that have anything in them. */
export function feeBands(histogram: FeeHistogram): FeeBand[] {
  const sizes = FEE_BAND_EDGES.map(() => 0);
  for (const [rate, vsize] of histogram) {
    let i = FEE_BAND_EDGES.length - 1;
    while (i > 0 && rate < FEE_BAND_EDGES[i]!) i--;
    sizes[i] = sizes[i]! + vsize;
  }
  const filled = sizes.flatMap((s, i) => (s > 0 ? [i] : []));
  if (filled.length === 0) return [];
  const lo = filled[0]!;
  const hi = filled[filled.length - 1]!;
  const bands: FeeBand[] = [];
  let ahead = 0;
  for (let i = hi; i >= lo; i--) {
    const vsize = sizes[i]!;
    bands.push({
      from: FEE_BAND_EDGES[i]!,
      to: FEE_BAND_EDGES[i + 1] ?? null,
      vsize,
      fromBlock: Math.floor(ahead / BLOCK_VSIZE) + 1,
      toBlock: Math.floor(Math.max(ahead, ahead + vsize - 1) / BLOCK_VSIZE) + 1,
    });
    ahead += vsize;
  }
  return bands;
}

export type MarketLevel = "quiet" | "moderate" | "busy";

export interface MarketMood {
  level: MarketLevel;
  /** The rate needed for the next block. */
  nextBlockRate: number;
  /** How many blocks' worth is waiting in total. */
  waitingBlocks: number;
}

/** A one-glance summary: how competitive is it to get into the next block? Under 2 sat/vB is quiet, from 10 up is busy. */
export function marketMood(summary: Pick<MempoolSummary, "histogram" | "vsize">): MarketMood {
  const nextBlockRate = feeLevels(summary.histogram, [1])[0]!.rate;
  const level: MarketLevel = nextBlockRate < 2 ? "quiet" : nextBlockRate < 10 ? "moderate" : "busy";
  return { level, nextBlockRate, waitingBlocks: summary.vsize / BLOCK_VSIZE };
}
