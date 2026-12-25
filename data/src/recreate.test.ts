import { describe, expect, it } from "vitest";
import { MAX_BLOCKS_AHEAD, planScenario } from "@playground/sim";
import { queuePosition } from "./feeMarket";
// A real mempool snapshot from mempool.space's /api/mempool, recorded 2026-12-13 for M8.1.
import mempool from "./fixtures/feeMarket/mempool.json";

const histogram = mempool.fee_histogram as [number, number][];

describe("the sandbox model agrees with the fee market about where a payment sits", () => {
  it("puts the lookalike in the block queuePosition gives (up to the model's cut-off)", () => {
    for (const rate of [0.1, 0.11, 0.12, 0.13, 0.135, 0.14, 0.2, 0.3, 0.5, 1, 2, 3, 5, 10, 50]) {
      const plan = planScenario(histogram, rate, 141);
      const position = queuePosition(histogram, rate);
      expect(plan.realAhead, `rate ${rate}`).toBeCloseTo(position.bytesAhead);
      expect(plan.realAheadMin).toBe(position.bytesAheadMin);
      expect(plan.realAheadMax).toBe(position.bytesAheadMax);
      const modelBlock = Math.floor(plan.ahead.length / plan.perBlock) + 1;
      expect(modelBlock, `rate ${rate}`).toBe(Math.min(position.block, MAX_BLOCKS_AHEAD + 1));
    }
  });
});
