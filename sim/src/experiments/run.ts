import type { Ctx, Experiment, Observation, Step } from "./types";

export interface HistoryEntry {
  step: Step;
  /** The option chosen, if the step asked for a prediction. */
  guess?: number;
  observations: Observation[];
  /** Set if what happened differs from what the experiment says should happen: a bug in the experiment, not a mistake by the user. */
  problem?: string;
}

/** Plays an experiment one step at a time. */
export class ExperimentRun {
  readonly ctx: Ctx;
  readonly history: HistoryEntry[] = [];

  constructor(readonly experiment: Experiment) {
    this.ctx = experiment.setup();
  }

  get current(): Step | undefined {
    return this.experiment.steps[this.history.length];
  }

  get done(): boolean {
    return this.history.length >= this.experiment.steps.length;
  }

  /** Performs the current step. `guess` is the option picked for its prediction. */
  act(guess?: number): HistoryEntry {
    const step = this.current;
    if (!step) throw new Error("the experiment is finished");
    const entry: HistoryEntry = { step, guess, observations: [] };
    try {
      entry.observations = step.run(this.ctx);
      step.expect?.(this.ctx);
    } catch (e) {
      entry.problem = e instanceof Error ? e.message : String(e);
      entry.observations.push({ label: "Something unexpected happened", value: entry.problem, tone: "bad" });
    }
    this.history.push(entry);
    return entry;
  }
}

/** Runs the whole experiment, answering every prediction correctly. Used by the tests. */
export function playThrough(experiment: Experiment): ExperimentRun {
  const run = new ExperimentRun(experiment);
  while (!run.done) run.act(run.current!.predict?.answer);
  return run;
}
