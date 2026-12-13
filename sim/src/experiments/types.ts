/**
 * Guided experiments.
 *
 * An experiment is plain data: a way to set up a fresh sandbox chain, then a list of steps. Each step says what
 * is about to happen, optionally asks you to predict the outcome, does it for real on the chain, reports what
 * was observed, and explains why. The same objects drive the page and the automated tests, so an experiment that
 * stops being true fails the build.
 */
import type { SandboxChain } from "../chain";
import type { Wallet } from "../wallet";

export interface Observation {
  label: string;
  value: string;
  tone?: "good" | "bad";
}

export interface Ctx {
  chain: SandboxChain;
  /** The wallets in play, by short name. */
  w: Record<string, Wallet>;
  /** Anything a step wants to hand to a later one. */
  memory: Record<string, any>;
}

export interface Prediction {
  question: string;
  options: string[];
  /** Index of the right option. */
  answer: number;
  /** Why it is the answer: shown after the step runs. */
  why: string;
}

export interface Step {
  title: string;
  /** What we are about to do, and why. */
  intro: string;
  predict?: Prediction;
  /** The button that makes it happen. */
  button: string;
  /** Does it, for real, on the chain. Returns what to show. */
  run(ctx: Ctx): Observation[];
  /** What it meant. */
  explain: string;
  /** What must be true afterwards. Throws if not. Used to keep the experiment honest. */
  expect?(ctx: Ctx): void;
}

export interface Experiment {
  id: string;
  title: string;
  /** One or two sentences for the menu. */
  summary: string;
  /** Concepts it covers. */
  teaches: string[];
  setup(): Ctx;
  steps: Step[];
}
