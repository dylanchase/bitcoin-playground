import { describe, expect, it } from "vitest";
import { BLOCK_VSIZE, type FeeHistogram, bytesAtOrAbove, feeBands, feeLevels, marketMood, queuePosition } from "./feeMarket";
import mempool from "./fixtures/feeMarket/mempool.json";

const realHistogram = mempool.fee_histogram as unknown as FeeHistogram;
const sum = (h: FeeHistogram) => h.reduce((n, [, v]) => n + v, 0);

const MB = BLOCK_VSIZE;

/** A hand-built congested market (labelled as such: the recorded real one is quiet). 1 block of 50 sat/vB, 1 of 10, 2 of 3, a lot at 1. */
const congested: FeeHistogram = [
  [50, MB],
  [10, MB],
  [3, 2 * MB],
  [1, 5 * MB],
];

describe("queue position", () => {
  it("puts the best payer in the next block, with nothing ahead", () => {
    expect(queuePosition(congested, 60)).toEqual({ bytesAhead: 0, block: 1, minutes: 10 });
  });

  it("counts everything that pays at least as much as ahead", () => {
    // At 10 sat/vB: the 50 sat/vB block and the 10 sat/vB bin itself are ahead (ties count as ahead).
    expect(queuePosition(congested, 10)).toMatchObject({ bytesAhead: 2 * MB, block: 3, minutes: 30 });
    expect(queuePosition(congested, 9.9)).toMatchObject({ bytesAhead: 2 * MB, block: 3 });
    expect(queuePosition(congested, 3)).toMatchObject({ bytesAhead: 4 * MB, block: 5 });
    expect(queuePosition(congested, 1)).toMatchObject({ bytesAhead: 9 * MB, block: 10 });
  });

  it("takes out the payment's own size when it is waiting itself", () => {
    expect(queuePosition(congested, 50, 140)).toMatchObject({ bytesAhead: MB - 140, block: 1 });
    expect(queuePosition(congested, 60, 140).bytesAhead).toBe(0);
  });

  it("works with fractional rates and an empty mempool", () => {
    expect(queuePosition([[0.14, 3 * MB]], 0.14, 150)).toMatchObject({ block: 3 });
    expect(queuePosition([], 5)).toEqual({ bytesAhead: 0, block: 1, minutes: 10 });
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

  it("handles an empty mempool", () => {
    expect(feeLevels([], [1])[0]).toMatchObject({ rate: 0, anyFee: false, tooHigh: false });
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
    expect(bytesAtOrAbove(summary.histogram, 0)).toBe(sum(realHistogram));
  });
});

describe("market mood", () => {
  it("is busy when the next block needs a high fee, moderate in between", () => {
    expect(marketMood({ histogram: congested, vsize: 9 * MB })).toMatchObject({ level: "busy", nextBlockRate: 50, waitingBlocks: 9 });
    expect(marketMood({ histogram: [[3, MB / 2]], vsize: MB / 2 }).level).toBe("moderate");
    expect(marketMood({ histogram: [[1.5, MB / 2]], vsize: MB / 2 }).level).toBe("quiet");
    expect(marketMood({ histogram: [], vsize: 0 }).level).toBe("quiet");
  });
});
