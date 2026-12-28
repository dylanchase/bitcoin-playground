import { describe, expect, it } from "vitest";
import { EXPERIMENTS } from "@playground/sim";
import { EXPERIMENT_LINKS } from "./feeMarket";

describe("the Fee market's links to experiments", () => {
  it.each(Object.values(EXPERIMENT_LINKS))("$id opens an experiment with the name shown", ({ id, title }) => {
    expect(EXPERIMENTS.find((e) => e.id === id)?.title).toBe(title);
  });
});
