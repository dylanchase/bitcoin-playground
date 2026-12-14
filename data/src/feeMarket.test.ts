import { describe, expect, it } from "vitest";
import { BLOCK_VSIZE, type FeeHistogram, bytesAtOrAbove, feeBands, feeLevels, marketMood, queuePosition, waitRange } from "./feeMarket";
import mempool from "./fixtures/feeMarket/mempool.json";

const realHistogram = mempool.fee_histogram as unknown as FeeHistogram;
const sum = (h: FeeHistogram) => h.reduce((n, [, v]) => n + v, 0);

const MB = BLOCK_VSIZE;

/** `vsize` bytes at `rate`, in bins of 50 kB like the real histogram. */
const bins = (rate: number, vsize: number): [number, number][] => Array.from({ length: Math.round(vsize / 50_000) }, () => [rate, 50_000]);

/** A hand-built congested market (labelled as such: the recorded real one is quiet). 1 block of 50 sat/vB, 1 of 10, 2 of 3, 5 at 1. */
const congested: FeeHistogram = [...bins(50, MB), ...bins(10, MB), ...bins(3, 2 * MB), ...bins(1, 5 * MB)];
const BIN = 50_000;

describe("queue position", () => {
  it("puts the best payer in the next block, with at most half a bin ahead", () => {
    expect(queuePosition(congested, 60)).toMatchObject({ bytesAhead: BIN / 2, uncertainty: BIN / 2, block: 1, firstBlock: 1, lastBlock: 1, minutes: 10 });
  });

  it("counts bins labelled above the rate as ahead, and half of the bin that contains it", () => {
    // A bin's label is its lowest rate, so a payment at 10 sits somewhere inside the 10 bins, with the 50s certainly ahead.
    expect(queuePosition(congested, 10)).toMatchObject({ bytesAhead: MB + BIN / 2, block: 2 });
    expect(queuePosition(congested, 9.9)).toMatchObject({ bytesAhead: 2 * MB + BIN / 2, block: 3 });
    expect(queuePosition(congested, 3)).toMatchObject({ bytesAhead: 2 * MB + BIN / 2, block: 3 });
    expect(queuePosition(congested, 1)).toMatchObject({ bytesAhead: 4 * MB + BIN / 2, block: 5 });
  });

  it("puts everything ahead of a payment below every bin", () => {
    expect(queuePosition(congested, 0.5)).toMatchObject({ bytesAhead: 9 * MB, block: 10 });
  });

  it("works with fractional rates and an empty mempool", () => {
    // One 3 MB bin labelled 0.14: at 0.2 or 0.14 the payment is somewhere inside it (half ahead); at 0.1 all of it is ahead.
    expect(queuePosition([[0.14, 3 * MB]], 0.2)).toMatchObject({ bytesAhead: 1.5 * MB, block: 2 });
    expect(queuePosition([[0.14, 3 * MB]], 0.14)).toMatchObject({ bytesAhead: 1.5 * MB, block: 2 });
    expect(queuePosition([[0.14, 3 * MB]], 0.1)).toMatchObject({ bytesAhead: 3 * MB, block: 4 });
    expect(queuePosition([], 5)).toMatchObject({ bytesAhead: 0, uncertainty: 0, block: 1, firstBlock: 1, lastBlock: 1, minutes: 10 });
  });

  it("is certain when the rate is clear of every bin", () => {
    const p = queuePosition(congested, 0.5);
    expect([p.bytesAheadMin, p.bytesAheadMax, p.uncertainty, p.firstBlock, p.lastBlock]).toEqual([9 * MB, 9 * MB, 0, 10, 10]);
  });

  it("gives a range when the payment sits inside a bin that spans many blocks", () => {
    // The quiet real market had 14.7 MB at 0.12 sat/vB in one bin. A payment inside it could be anywhere in 15 blocks.
    const p = queuePosition([[0.12, 14.7 * MB]], 0.12);
    expect(p).toMatchObject({ bytesAheadMin: 0, bytesAheadMax: 14.7 * MB, uncertainty: 7.35 * MB, firstBlock: 1, lastBlock: 15, block: 8 });
    // Bins above it shift the whole range back.
    const behind = queuePosition([...bins(5, 2 * MB), [0.12, 14.7 * MB]], 0.12);
    expect(behind).toMatchObject({ bytesAheadMin: 2 * MB, firstBlock: 3, lastBlock: 17, uncertainty: 7.35 * MB });
  });

  it("does not spill into the next block when a bin ends exactly on a boundary", () => {
    expect(queuePosition([[1, MB]], 1)).toMatchObject({ firstBlock: 1, lastBlock: 1, block: 1 });
    expect(queuePosition([[1, MB + 1]], 1)).toMatchObject({ firstBlock: 1, lastBlock: 2 });
  });

  it("keeps the middle estimate between the first and last block", () => {
    for (const rate of [0.1, 0.12, 0.5, 1, 3, 10, 60]) {
      const p = queuePosition([...congested, [0.12, 14.7 * MB]], rate);
      expect(p.firstBlock).toBeLessThanOrEqual(p.block);
      expect(p.block).toBeLessThanOrEqual(p.lastBlock);
      expect(p.bytesAheadMin).toBeLessThanOrEqual(p.bytesAhead);
      expect(p.bytesAhead).toBeLessThanOrEqual(p.bytesAheadMax);
    }
  });

  it("does not depend on the order of the bins", () => {
    expect(queuePosition([...congested].reverse(), 3)).toEqual(queuePosition(congested, 3));
  });

  it("is monotone: paying more never puts you further back", () => {
    let last = Infinity;
    for (const rate of [0.1, 0.5, 1, 2, 3, 5, 10, 20, 50, 100]) {
      const { bytesAhead } = queuePosition(congested, rate);
      expect(bytesAhead).toBeLessThanOrEqual(last);
      last = bytesAhead;
    }
  });
});

describe("how long to the nth block", () => {
  it("gives the exponential quantiles for the next block", () => {
    // Time to the first block is exponential with mean 10 minutes: p-quantile = -10 ln(1 - p).
    const r = waitRange(1);
    expect(r.low).toBeCloseTo(-10 * Math.log(0.9), 3);
    expect(r.high).toBeCloseTo(-10 * Math.log(0.1), 3);
    expect(r.average).toBe(10);
  });

  it("brackets the average and narrows relative to it as blocks add up", () => {
    for (const n of [1, 2, 3, 6, 12]) {
      const r = waitRange(n);
      expect(r.low).toBeLessThan(r.average);
      expect(r.high).toBeGreaterThan(r.average);
    }
    const six = waitRange(6);
    const one = waitRange(1);
    expect((six.high - six.low) / six.average).toBeLessThan((one.high - one.low) / one.average);
  });
});

describe("what a fee buys", () => {
  it("finds the lowest rate that fits in the next 1, 3 and 6 blocks", () => {
    const [one, three, six] = feeLevels(congested);
    expect(one).toMatchObject({ blocks: 1, minutes: 10, rate: 50, anyFee: false, tooHigh: false });
    expect(three).toMatchObject({ blocks: 3, minutes: 30, rate: 10 });
    expect(six).toMatchObject({ blocks: 6, minutes: 60, rate: 3 });
  });

  it("says any fee works when everything fits", () => {
    const [level] = feeLevels([[2, MB / 4], [0.5, MB / 4]]);
    expect(level).toMatchObject({ rate: 0.5, anyFee: true });
  });

  it("says so when even the best bin does not fit", () => {
    expect(feeLevels([[20, 3 * MB]], [1])[0]).toMatchObject({ rate: 20, tooHigh: true });
  });

  it("ignores empty bins and bins with no fee", () => {
    expect(feeLevels([[0, 5 * MB], [4, 0], [2, MB / 2]], [1])[0]).toMatchObject({ rate: 2, anyFee: true });
  });

  it("says any fee works when the mempool is empty or holds only no-fee bins", () => {
    expect(feeLevels([], [1])[0]).toMatchObject({ rate: 0, anyFee: true, tooHigh: false });
    expect(feeLevels([[0, 5 * MB]], [1])[0]).toMatchObject({ anyFee: true, tooHigh: false });
  });

  it("treats bins with the same label as one step", () => {
    // Half of the 3 sat/vB payments would fit in 3 blocks, but not all of them, so 3 is not enough.
    expect(feeLevels([...bins(10, MB), ...bins(3, 2.5 * MB)], [3])[0]).toMatchObject({ rate: 10 });
  });
});

describe("fee bands", () => {
  it("groups the histogram, highest first, with the blocks each band would fill", () => {
    const bands = feeBands(congested);
    // Bands run without gaps from the highest to the lowest that has anything in it, empty ones included.
    expect(bands.map((b) => [b.from, b.to, b.vsize])).toEqual([
      [35, 60, MB],
      [20, 35, 0],
      [12, 20, 0],
      [8, 12, MB],
      [5, 8, 0],
      [3, 5, 2 * MB],
      [2, 3, 0],
      [1, 2, 5 * MB],
    ]);
    expect(bands[0]).toMatchObject({ fromBlock: 1, toBlock: 1 });
    expect(bands[3]).toMatchObject({ fromBlock: 2, toBlock: 2 });
    expect(bands[5]).toMatchObject({ fromBlock: 3, toBlock: 4 });
    expect(bands[7]).toMatchObject({ fromBlock: 5, toBlock: 9 });
  });

  it("keeps every byte", () => {
    expect(feeBands(realHistogram).reduce((n, b) => n + b.vsize, 0)).toBe(sum(realHistogram));
  });

  it("puts a rate on a band's lower edge into that band and has an open top band", () => {
    expect(feeBands([[1, 10]])[0]).toMatchObject({ from: 1, to: 2 });
    expect(feeBands([[500, 10]])[0]).toMatchObject({ from: 200, to: null });
    expect(feeBands([])).toEqual([]);
  });
});

describe("the real recorded mempool", () => {
  const summary = { vsize: mempool.vsize, histogram: realHistogram };

  it("is sorted from the highest rate down, as the code assumes", () => {
    const rates = realHistogram.map(([r]) => r);
    expect(rates).toEqual([...rates].sort((a, b) => b - a));
  });

  it("gives sensible answers for a quiet market", () => {
    const mood = marketMood(summary);
    expect(mood.level).toBe("quiet");
    expect(mood.nextBlockRate).toBeLessThan(1);
    expect(mood.waitingBlocks).toBeGreaterThan(1);
    for (const level of feeLevels(summary.histogram)) expect(level.rate).toBeGreaterThanOrEqual(0);
  });

  it("puts a payment at the very top in the next block", () => {
    expect(queuePosition(summary.histogram, 1000).block).toBe(1);
    expect(queuePosition(summary.histogram, 1000).bytesAhead).toBeLessThan(100_000);
  });

  it("shows the wide-bin problem in the real quiet market: a payment in the biggest bin could be many blocks away", () => {
    const biggest = [...summary.histogram].sort((a, b) => b[1] - a[1])[0]!;
    expect(biggest[1]).toBeGreaterThan(5 * MB);
    const p = queuePosition(summary.histogram, biggest[0]);
    expect(p.lastBlock - p.firstBlock).toBeGreaterThanOrEqual(5);
    expect(p.uncertainty).toBe(biggest[1] / 2);
    expect(bytesAtOrAbove(summary.histogram, 0)).toBe(sum(realHistogram));
  });
});

describe("market mood", () => {
  it("is busy when the next block needs a high fee, moderate in between", () => {
    expect(marketMood({ histogram: congested, vsize: 9 * MB })).toMatchObject({ level: "busy", nextBlockRate: 50, waitingBlocks: 9 });
    expect(marketMood({ histogram: [[3, MB / 2]], vsize: MB / 2 }).level).toBe("moderate");
    expect(marketMood({ histogram: [[1.5, MB / 2]], vsize: MB / 2 }).level).toBe("quiet");
    expect(marketMood({ histogram: [], vsize: 0 })).toMatchObject({ level: "quiet", nextBlockRate: 0, waitingBlocks: 0 });
  });
});
