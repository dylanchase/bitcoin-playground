import { describe, expect, it } from "vitest";
import { EXPERIMENTS, ExperimentRun, playThrough } from "./index";

describe("every experiment plays through", () => {
  for (const exp of EXPERIMENTS) {
    describe(exp.title, () => {
      it("does what it says at every step", () => {
        const run = playThrough(exp);
        expect(run.history).toHaveLength(exp.steps.length);
        expect(run.history.filter((h) => h.problem).map((h) => `${h.step.title}: ${h.problem}`)).toEqual([]);
      });

      it("has a prediction whose answer is one of its options, and text in every step", () => {
        for (const step of exp.steps) {
          expect(step.intro.length).toBeGreaterThan(20);
          expect(step.explain.length).toBeGreaterThan(20);
          if (step.predict) {
            expect(step.predict.answer).toBeGreaterThanOrEqual(0);
            expect(step.predict.answer).toBeLessThan(step.predict.options.length);
          }
        }
      });

      it("starts fresh each time", () => {
        const a = new ExperimentRun(exp);
        a.act(a.current!.predict?.answer);
        expect(new ExperimentRun(exp).history).toHaveLength(0);
      });

      it("is the same every time it is played", () => {
        const text = (r: ExperimentRun) => JSON.stringify(r.history.map((h) => h.observations));
        expect(text(playThrough(exp))).toBe(text(playThrough(exp)));
      });
    });
  }
});
