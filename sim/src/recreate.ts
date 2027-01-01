/**
 * Recreating a real payment's place in line, in the sandbox.
 *
 * A real transaction cannot be copied into the sandbox and bumped: it is signed with keys we do not hold. Instead this
 * builds a model of its situation: a "lookalike" payment of about the same size and exactly the same fee rate, made by a
 * sandbox wallet, behind a crowd of other payments at the real network's fee rates, in blocks scaled down by the same
 * factor as the crowd. A payment that is 12 blocks from the front of the real line is 12 blocks from the front here.
 *
 * Three parts, each testable alone:
 *   - `shapeOf`: what kinds of inputs and outputs the real transaction has, read from the transaction itself
 *   - `planScenario`: the arithmetic: block size, how many crowd payments, at which rates
 *   - `buildScenario`: makes the chain, the coins, the crowd and the lookalike
 * and `cheapestBump`, the readout: the least fee rate that gets the lookalike into the next block (or the next few).
 */
import {
  classifyScript,
  concatBytes,
  hash160,
  parseScript,
  transactionSigopCost,
  transactionSize,
  txid as txidOf,
  type PrevOutput,
  type Transaction,
  type TxInput,
} from "@playground/engine";
import { COINBASE_RESERVED_WEIGHT, planBlocks, projectMempool, type Candidate } from "./blockTemplate";
import { MAX_BLOCK_WEIGHT, SandboxChain, type Utxo } from "./chain";
import { multisigScript, sortKeys } from "./scripts";
import { testKey } from "./testKeys";
import { buildPayment, bumpFee, createMultisigWallet, createWallet, WalletError, type Payment, type Wallet } from "./wallet";

// ------------------------------------------------------------------------------------ numbers

/** About what a real block holds, in virtual bytes. */
export const REAL_BLOCK_VSIZE = 1_000_000;
/** The sandbox block's size before it is rounded to a whole number of crowd payments: about 1/100 of a real one. */
export const MODEL_BLOCK_VSIZE = 10_000;
/** At most this many crowd payments, so the scenario builds in a moment. Longer lines use bigger crowd payments. */
export const CROWD_CAP = 150;
/** The model shows at most this many blocks ahead of the lookalike. A longer real line is cut, and the plan says so. */
export const MAX_BLOCKS_AHEAD = 25;
/** The lookalike copies at most this many inputs and outputs. */
export const MAX_INPUTS = 50;
export const MAX_OUTPUTS = 50;
/** "About the same size": within this fraction of the real virtual size. */
export const SIZE_TOLERANCE = 0.1;

const COIN = 100_000_000n;
/** Each crowd payment's coin, and the small extra outputs that make a crowd payment bigger. */
const CROWD_COIN = 5_000_000n;
const CROWD_EXTRA_OUTPUT = 1_000n;
/** What each of the lookalike's payment outputs sends. The value does not change the size. */
const LOOKALIKE_OUTPUT = 100_000n;

// ------------------------------------------------------------------------------- the shape

/** How an input was spent, read from its scriptSig and witness. */
export type InputKind =
  | "p2pkh"
  | "p2wpkh"
  | "p2tr"
  | "p2wsh-multisig"
  | "p2wsh"
  | "p2tr-script"
  | "p2sh-p2wpkh"
  | "p2sh-p2wsh"
  | "p2sh-multisig"
  | "p2sh"
  | "p2pk"
  | "other";

/** What an output locks to. */
export type OutputKind = "p2pkh" | "p2sh" | "p2wpkh" | "p2wsh" | "p2tr" | "nulldata" | "other";

export interface InputShape {
  kind: InputKind;
  /** Multisig: m of n. */
  multisig?: { required: number; total: number };
}

export interface TxShape {
  inputs: InputShape[];
  outputs: { kind: OutputKind; size: number }[];
  vsize: number;
  weight: number;
}

const isControlBlock = (item: Uint8Array) => item.length >= 33 && (item.length - 33) % 32 === 0 && (item[0]! & 0xfe) === 0xc0;
const isPubKey = (item: Uint8Array) => (item.length === 33 && (item[0] === 2 || item[0] === 3)) || (item.length === 65 && item[0] === 4);

function pushes(script: Uint8Array): Uint8Array[] | null {
  try {
    const ops = parseScript(script);
    // Only pushes: OP_0 and the push opcodes, up to OP_PUSHDATA4 (0x4e).
    if (!ops.every((o) => o.code <= 0x4e)) return null;
    return ops.map((o) => o.data ?? new Uint8Array());
  } catch {
    return null;
  }
}

/**
 * Reads an input's type from what it reveals when spent, so no lookup of the coin it spends is needed. The coin's
 * locking script, when known, settles the cases the spend alone leaves open.
 */
export function inputShape(input: TxInput, prevout?: PrevOutput): InputShape {
  const prevType = prevout ? classifyScript(prevout.scriptPubKey).type : undefined;
  let w = input.witness;
  const ss = input.scriptSig;
  // A Taproot spend may end with an "annex", marked by a first byte of 0x50. It is not part of the spend itself.
  if (w.length >= 2 && w[w.length - 1]![0] === 0x50 && (prevType === "p2tr" || prevType === undefined)) w = w.slice(0, -1);

  if (w.length > 0 && ss.length === 0) {
    if (prevType === "p2tr" || (prevType === undefined && w.length === 1 && (w[0]!.length === 64 || w[0]!.length === 65))) {
      return { kind: w.length === 1 ? "p2tr" : "p2tr-script" };
    }
    if (prevType === "p2wpkh" || (prevType === undefined && w.length === 2 && isPubKey(w[1]!))) return { kind: "p2wpkh" };
    if (prevType === undefined && w.length >= 2 && isControlBlock(w[w.length - 1]!)) return { kind: "p2tr-script" };
    if (prevType === "p2wsh" || (prevType === undefined && w.length >= 2)) {
      const c = classifyScript(w[w.length - 1]!);
      return c.type === "multisig" ? { kind: "p2wsh-multisig", multisig: { required: c.required!, total: c.total! } } : { kind: "p2wsh" };
    }
    return { kind: "other" };
  }
  if (w.length > 0) {
    // Both a scriptSig and a witness: SegWit wrapped in P2SH. The scriptSig pushes the SegWit program.
    const p = pushes(ss);
    const redeem = p?.length === 1 ? classifyScript(p[0]!) : null;
    if (redeem?.type === "p2wpkh") return { kind: "p2sh-p2wpkh" };
    if (redeem?.type === "p2wsh") return { kind: "p2sh-p2wsh" };
    return { kind: "other" };
  }
  const p = pushes(ss);
  if (!p || p.length === 0) return { kind: "other" };
  if (prevType === "p2pkh" || (prevType === undefined && p.length === 2 && isPubKey(p[1]!))) return { kind: "p2pkh" };
  if (prevType === "p2pk" || (prevType === undefined && p.length === 1 && p[0]!.length >= 9 && p[0]![0] === 0x30)) return { kind: "p2pk" };
  if (prevType === "p2sh" || prevType === undefined) {
    const last = classifyScript(p[p.length - 1]!);
    if (last.type === "multisig") return { kind: "p2sh-multisig", multisig: { required: last.required!, total: last.total! } };
    if (prevType === "p2sh") return { kind: "p2sh" };
  }
  return { kind: "other" };
}

export function outputKind(script: Uint8Array): OutputKind {
  const t = classifyScript(script).type;
  if (t === "p2pkh" || t === "p2sh" || t === "p2wpkh" || t === "p2wsh" || t === "p2tr" || t === "nulldata") return t;
  return "other";
}

/** The input and output counts and kinds of a transaction, and its size. `prevouts`, if given, line up with the inputs. */
export function shapeOf(tx: Transaction, prevouts?: readonly (PrevOutput | undefined)[]): TxShape {
  const size = transactionSize(tx);
  return {
    inputs: tx.inputs.map((input, i) => inputShape(input, prevouts?.[i])),
    outputs: tx.outputs.map((o) => ({ kind: outputKind(o.scriptPubKey), size: o.scriptPubKey.length })),
    vsize: size.vsize,
    weight: size.weight,
  };
}

// ------------------------------------------------------------------------------- the wallets

/** Wallets the sandbox's "Wallets and mining" tab knows, by the kind of input they make. */
export function lookalikeWallets() {
  return {
    p2wpkh: createWallet("alice"),
    p2pkh: createWallet("alice", "p2pkh"),
    p2tr: createWallet("carol", "p2tr"),
    "2-of-2": createMultisigWallet(["alice", "bob"], 2),
    "2-of-3": createMultisigWallet(["alice", "bob", "carol"], 2),
  };
}

/** The wallet that makes the crowd's payments, and where they send. Neither is shown as a wallet in the sandbox. */
export const CROWD_WALLET = createWallet("dave", "p2tr");
const CROWD_SINK = createWallet("eve", "p2tr").script;
/** The crowd's locking scripts, so a page can label its payments. */
export const CROWD_SCRIPTS: readonly Uint8Array[] = [CROWD_WALLET.script, CROWD_SINK];
/** Where the lookalike's outputs of each kind go, so a page can name them. */
export const LOOKALIKE_RECIPIENTS: readonly Wallet[] = [createWallet("bob", "p2pkh"), createWallet("bob", "p2tr")];

/** Something the model does differently from the real transaction, for the page to explain. */
export type ScenarioNote =
  | { kind: "unusual-inputs"; inputKinds: InputKind[] }
  | { kind: "multisig-approx"; real: { required: number; total: number } }
  | { kind: "mixed-inputs"; inputKinds: InputKind[] }
  | { kind: "inputs-cut"; real: number; model: number }
  | { kind: "outputs-cut"; real: number; model: number }
  | { kind: "size"; real: number; model: number }
  | { kind: "queue-cut"; realBlocksAhead: number; modelBlocksAhead: number }
  | { kind: "calm" };

interface LookalikeDesign {
  wallet: Wallet;
  /** Payment outputs other than the change, in order. The first is `to`. Empty only for a sweep, which still needs `sweepTo`. */
  outputs: { script: Uint8Array; amount: bigint }[];
  sweepTo?: Uint8Array;
  inputs: number;
  notes: ScenarioNote[];
}

const SUPPORTED_INPUTS: InputKind[] = ["p2wpkh", "p2pkh", "p2tr", "p2wsh-multisig"];

/** Data in an OP_RETURN output of the same length as the real one, with zeros in place of the real data. */
function nullDataOfSize(size: number): Uint8Array {
  const len = Math.max(0, size - 1);
  if (len === 0) return Uint8Array.of(0x6a);
  if (len <= 76) return concatBytes(Uint8Array.of(0x6a, len - 1), new Uint8Array(len - 1));
  return concatBytes(Uint8Array.of(0x6a, 0x4c, len - 2), new Uint8Array(len - 2));
}

function designLookalike(shape: TxShape): LookalikeDesign {
  const notes: ScenarioNote[] = [];
  const wallets = lookalikeWallets();

  // The kind most inputs have (ties: the first input's), and a wallet that makes that kind.
  const counts = new Map<string, number>();
  const label = (s: InputShape) => (s.kind === "p2wsh-multisig" ? `p2wsh-multisig:${s.multisig!.required}-${s.multisig!.total}` : s.kind);
  for (const s of shape.inputs) counts.set(label(s), (counts.get(label(s)) ?? 0) + 1);
  const top = [...counts].sort((a, b) => b[1] - a[1])[0]![0];
  const main = shape.inputs.find((s) => label(s) === top)!;
  const kinds = [...new Set(shape.inputs.map((s) => s.kind))];
  if (counts.size > 1) notes.push({ kind: "mixed-inputs", inputKinds: kinds });

  let wallet: Wallet;
  if (main.kind === "p2pkh") wallet = wallets.p2pkh;
  else if (main.kind === "p2tr") wallet = wallets.p2tr;
  else if (main.kind === "p2wsh-multisig") {
    const { required, total } = main.multisig!;
    wallet = required === 2 && total === 2 ? wallets["2-of-2"] : wallets["2-of-3"];
    if (!(required === 2 && (total === 2 || total === 3))) notes.push({ kind: "multisig-approx", real: main.multisig! });
  } else wallet = wallets.p2wpkh;
  if (!SUPPORTED_INPUTS.includes(main.kind)) notes.push({ kind: "unusual-inputs", inputKinds: kinds.filter((k) => !SUPPORTED_INPUTS.includes(k)) });

  const inputs = Math.min(shape.inputs.length, MAX_INPUTS);
  if (inputs < shape.inputs.length) notes.push({ kind: "inputs-cut", real: shape.inputs.length, model: inputs });

  // Outputs: the same kinds, sent to sandbox addresses of that kind. One output of the wallet's own kind becomes the change,
  // which a fee bump takes from. Values do not change the size, so they are round numbers.
  let real = shape.outputs;
  if (real.length > MAX_OUTPUTS) {
    notes.push({ kind: "outputs-cut", real: real.length, model: MAX_OUTPUTS });
    real = real.slice(0, MAX_OUTPUTS);
  }
  const msScript = multisigScript(2, sortKeys(["alice", "bob", "carol"].map((n) => testKey(n as "alice").publicKey)));
  const scriptFor = (kind: OutputKind, size: number): Uint8Array => {
    switch (kind) {
      case "p2pkh":
        return LOOKALIKE_RECIPIENTS[0]!.script;
      case "p2tr":
        return LOOKALIKE_RECIPIENTS[1]!.script;
      case "p2wsh":
        return wallets["2-of-3"].script;
      case "p2sh":
        return concatBytes(Uint8Array.of(0xa9, 0x14), hash160(msScript), Uint8Array.of(0x87));
      case "nulldata":
        return nullDataOfSize(size);
      default:
        return createWallet("bob").script;
    }
  };
  const ownKind = outputKind(wallet.script);
  const spendable = real.map((o, i) => ({ ...o, i })).filter((o) => o.kind !== "nulldata");
  if (spendable.length <= 1) {
    // One output (or none that can be spent): a sweep, with no change. Raising its fee lowers what it sends.
    const target = spendable[0];
    const data = real.filter((o) => o.kind === "nulldata").map((o) => ({ script: scriptFor("nulldata", o.size), amount: 0n }));
    return { wallet, outputs: data, sweepTo: target ? scriptFor(target.kind, target.size) : createWallet("bob").script, inputs, notes };
  }
  const own = [...spendable].reverse().find((o) => o.kind === ownKind) ?? spendable[spendable.length - 1]!;
  const payments = real.filter((_, i) => i !== own.i).map((o) => ({ script: scriptFor(o.kind, o.size), amount: o.kind === "nulldata" ? 0n : LOOKALIKE_OUTPUT }));
  // buildPayment's first output cannot be a data output.
  payments.sort((a, b) => Number(a.script[0] === 0x6a) - Number(b.script[0] === 0x6a));
  return { wallet, outputs: payments, inputs, notes };
}

// ---------------------------------------------------------------------------------- the plan

/** Pairs of [fee rate, virtual bytes], the mempool's fee histogram as mempool.space gives it: each rate is its bin's lowest. */
export type Histogram = readonly (readonly [number, number])[];

export interface ScenarioPlan {
  /** The real payment's own fee rate, which the lookalike pays. */
  rate: number;
  /** The node's minimum relay fee in the model: the lowest rate in the real mempool, or the payment's own if lower. */
  floor: number;
  /** Virtual bytes of real payments ahead (the middle estimate), and the range it could be in. */
  realAhead: number;
  realAheadMin: number;
  realAheadMax: number;
  /** Real blocks ahead (the middle estimate, may be fractional) and how many the model shows. */
  realBlocksAhead: number;
  /** Outputs per crowd payment (1 input each, Taproot): more outputs make a bigger payment. */
  crowdOutputs: number;
  /** Weight of each crowd payment. Every one is the same, because Taproot signatures are always 64 bytes. */
  crowdWeight: number;
  /** Crowd payments per block. Blocks hold exactly this many, so nothing smaller slips into a gap ahead of its turn. */
  perBlock: number;
  /** The block size the sandbox miner builds, in weight units (includes room for the coinbase). */
  blockMaxWeight: number;
  /** Real virtual bytes represented by one sandbox virtual byte of block space, inverted: sandbox block / real block. */
  scale: number;
  /** Fee rates of the crowd payments ahead of the lookalike, highest first, and of those behind it. */
  ahead: number[];
  behind: number[];
  notes: ScenarioNote[];
}

/** Weight of a Taproot key-path payment with 1 input and `outputs` Taproot outputs. */
export function crowdWeight(outputs: number): number {
  const varint = outputs < 0xfd ? 1 : 3;
  const base = 4 + 1 + 41 + varint + 43 * outputs + 4; // version, input count, input, output count, outputs, lock time
  const witness = 2 + 1 + 1 + 64; // marker and flag, item count, length, signature
  return base * 4 + witness;
}

/**
 * Where the real payment sits in the real line, and the rates of what is around it. Matches `queuePosition` in the data
 * package: bins labelled above the rate are ahead, and half of the bin that contains it (the middle estimate).
 */
function placeInLine(histogram: Histogram, rate: number) {
  const bins = [...histogram].filter(([, v]) => v > 0).sort((a, b) => b[0] - a[0]);
  let certain = 0;
  let containing = -1;
  for (let i = 0; i < bins.length; i++) {
    if (bins[i]![0] > rate) certain += bins[i]![1];
    else if (containing < 0) containing = i;
  }
  const containingSize = containing >= 0 ? bins[containing]![1] : 0;
  // Rates in the line, as segments from the front: [bytes, rate]. The containing bin is split: the half ahead pays a little
  // more than the payment (between its rate and the next bin's label), the half behind a little less.
  const aboveLabel = containing > 0 ? bins[containing - 1]![0] : rate * 1.5 + 1;
  const ahead: [number, number][] = bins.filter(([r]) => r > rate).map(([r, v]) => [v, r]);
  if (containingSize > 0) ahead.push([containingSize / 2, (rate + aboveLabel) / 2]);
  const behind: [number, number][] = [];
  if (containingSize > 0) behind.push([containingSize / 2, (bins[containing]![0] + rate) / 2]);
  for (let i = containing + 1; containing >= 0 && i < bins.length; i++) behind.push([bins[i]![1], bins[i]![0]]);
  return { certain, containingSize, ahead, behind };
}

/** The rate at byte `position` along a list of [bytes, rate] segments. */
function rateAt(segments: [number, number][], position: number): number {
  let edge = 0;
  for (const [bytes, rate] of segments) {
    edge += bytes;
    if (position < edge) return rate;
  }
  return segments[segments.length - 1]?.[1] ?? 0;
}

/**
 * The arithmetic of the model, before anything is built: how big the sandbox blocks are, how many crowd payments go
 * ahead of the lookalike and behind it, and their rates. Real proportions are kept: the crowd ahead fills exactly as many
 * sandbox blocks as the real payments ahead fill real blocks.
 */
export function planScenario(histogram: Histogram, rate: number, realVsize: number): ScenarioPlan {
  const notes: ScenarioNote[] = [];
  const positive = histogram.filter(([r, v]) => r > 0 && v > 0).map(([r]) => r);
  const lowest = positive.length > 0 ? Math.min(...positive) : rate;
  // Rounded down to 0.001, so the node's messages show a readable number; anything at the real floor is still relayed.
  const floor = Math.max(0, Math.floor(Math.min(lowest, rate) * 1000) / 1000);

  const line = placeInLine(histogram, rate);
  const realAhead = line.certain + line.containingSize / 2;
  const realBlocksAhead = realAhead / REAL_BLOCK_VSIZE;
  const modelAhead = Math.min(realAhead, MAX_BLOCKS_AHEAD * REAL_BLOCK_VSIZE);
  const behindBytes = Math.min(REAL_BLOCK_VSIZE, line.behind.reduce((n, [v]) => n + v, 0));

  // Block size: about 10,000 vB, and at least four times the payment so it always fits. Then the smallest crowd payment
  // that keeps the crowd under the cap.
  const target = Math.max(MODEL_BLOCK_VSIZE, 4 * realVsize) * 4;
  let outputs = 1;
  let perBlock = 0;
  let aheadCount = 0;
  let behindCount = 0;
  for (; ; outputs++) {
    perBlock = Math.floor(target / crowdWeight(outputs));
    aheadCount = Math.floor((modelAhead / REAL_BLOCK_VSIZE) * perBlock);
    behindCount = Math.round((behindBytes / REAL_BLOCK_VSIZE) * perBlock);
    if (aheadCount + behindCount <= CROWD_CAP || perBlock <= 1) break;
  }
  if (aheadCount + behindCount > CROWD_CAP) behindCount = Math.max(0, CROWD_CAP - aheadCount);
  const weight = crowdWeight(outputs);
  const blockMaxWeight = COINBASE_RESERVED_WEIGHT + perBlock * weight;

  // Each crowd payment stands for 1/perBlock of a real block, and takes the rate at the middle of that slice.
  const slice = REAL_BLOCK_VSIZE / perBlock;
  const ahead = Array.from({ length: aheadCount }, (_, j) => rateAt(line.ahead, (j + 0.5) * slice));
  const behind = Array.from({ length: behindCount }, (_, k) => rateAt(line.behind, (k + 0.5) * slice));

  const modelBlocksAhead = Math.floor(aheadCount / perBlock);
  if (realAhead > modelAhead) notes.push({ kind: "queue-cut", realBlocksAhead: Math.floor(realBlocksAhead), modelBlocksAhead });
  if (Math.floor(realBlocksAhead) === 0) notes.push({ kind: "calm" });

  return {
    rate,
    floor,
    realAhead,
    realAheadMin: line.certain,
    realAheadMax: line.certain + line.containingSize,
    realBlocksAhead,
    crowdOutputs: outputs,
    crowdWeight: weight,
    perBlock,
    blockMaxWeight,
    scale: ((blockMaxWeight - COINBASE_RESERVED_WEIGHT) / 4) / REAL_BLOCK_VSIZE,
    ahead,
    behind,
    notes,
  };
}

// --------------------------------------------------------------------------------- building

export interface RecreateInput {
  tx: Transaction;
  prevouts?: readonly (PrevOutput | undefined)[];
  /** The real fee, in satoshis, and virtual size, from the network. */
  fee: number;
  vsize: number;
  histogram: Histogram;
  /** Clock for the chain, for reproducible blocks. Default: a fixed one, as the experiments use. */
  now?: () => number;
}

export interface Scenario {
  chain: SandboxChain;
  plan: ScenarioPlan;
  shape: TxShape;
  /** The lookalike, and the wallet that made it (one of the sandbox tab's wallets, by name). */
  wallet: Wallet;
  payment: Payment;
  /** Which sandbox block the lookalike would be in if nothing changes: 1 is the next one. */
  block: number;
  /** Crowd payments actually placed ahead and behind (a few may be dropped to make room for the lookalike in its block). */
  aheadCount: number;
  behindCount: number;
  notes: ScenarioNote[];
}

/**
 * Builds the sandbox chain for a recreated situation. Deterministic for the same input. Steps: a fresh chain whose miner
 * makes small blocks and whose minimum relay fee is the real floor; mature coins for the crowd; one transaction that splits
 * a coin into a coin per crowd payment and the lookalike's inputs; the crowd; and the lookalike last.
 */
export function buildScenario(input: RecreateInput): Scenario {
  const shape = shapeOf(input.tx, input.prevouts);
  const rate = input.fee / input.vsize;
  const plan = planScenario(input.histogram, rate, input.vsize);
  const design = designLookalike(shape);
  const notes = [...design.notes, ...plan.notes];

  let clock = 1_800_000_000;
  const chain = new SandboxChain({ now: input.now ?? (() => clock++), minRelayFeeRate: plan.floor, blockMaxWeight: plan.blockMaxWeight });

  // Coins: 101 blocks to the crowd wallet make its first reward spendable, then one payment splits it.
  chain.mine(CROWD_WALLET.script, 101);
  const crowdCount = plan.ahead.length + plan.behind.length;
  const lookalikeOutputs = design.outputs.reduce((n, o) => n + o.amount, 0n);
  const lookalikeCoin = (lookalikeOutputs + COIN / 2n) / BigInt(design.inputs) + 10_000n;
  const splits = [
    ...Array.from({ length: crowdCount }, () => ({ to: CROWD_WALLET.script, amount: CROWD_COIN })),
    ...Array.from({ length: design.inputs }, () => ({ to: design.wallet.script, amount: lookalikeCoin })),
  ];
  const [first, ...rest] = splits;
  const split = buildPayment(chain, CROWD_WALLET, { to: first!.to, amount: first!.amount, extraOutputs: rest, feeRate: Math.max(1, plan.floor) });
  submitOrThrow(chain, split.tx);
  chain.mine(CROWD_WALLET.script, 1, { maxWeight: MAX_BLOCK_WEIGHT });
  const splitId = txidOf(split.tx);
  const coin = (vout: number): Utxo => chain.getCoin(splitId, vout)!;
  const crowdCoins = Array.from({ length: crowdCount }, (_, i) => coin(i));
  const lookalikeCoins = Array.from({ length: design.inputs }, (_, i) => coin(crowdCount + i));

  // The lookalike, built now to know its exact size, sent last.
  const [to, ...extras] = design.outputs;
  const payment = design.sweepTo
    ? buildPayment(chain, design.wallet, { to: design.sweepTo, amount: 0n, sweep: true, coins: lookalikeCoins, extraOutputs: design.outputs.map((o) => ({ to: o.script, amount: o.amount })), feeRate: rate })
    : buildPayment(chain, design.wallet, { to: to!.script, amount: to!.amount, extraOutputs: extras.map((o) => ({ to: o.script, amount: o.amount })), coins: lookalikeCoins, feeRate: rate });
  if (Math.abs(payment.vsize - input.vsize) > SIZE_TOLERANCE * input.vsize) notes.push({ kind: "size", real: input.vsize, model: payment.vsize });
  const weightL = transactionSize(payment.tx).weight;

  // Make room for the lookalike in its block: if the crowd ahead leaves too little space at the end of that block, the
  // last few crowd payments ahead move behind it instead (dropped), so it stays in the same block.
  let aheadCount = plan.ahead.length;
  const usable = plan.blockMaxWeight - COINBASE_RESERVED_WEIGHT;
  const block = Math.floor(aheadCount / plan.perBlock) + 1;
  const used = (aheadCount % plan.perBlock) * plan.crowdWeight;
  if (used + weightL > usable) aheadCount -= Math.ceil((used + weightL - usable) / plan.crowdWeight);

  // The crowd. Each payment's fee is set in whole satoshis so that it is strictly above (ahead) or below (behind) the
  // lookalike's rate, whatever the rounding.
  const S = plan.crowdWeight / 4;
  const L = payment.vsize;
  const fee = Number(payment.fee);
  const minFee = Math.ceil(plan.floor * S);
  let behindCount = 0;
  const send = (coinIndex: number, crowdFee: number) => {
    const p = buildPayment(chain, CROWD_WALLET, {
      to: CROWD_SINK,
      amount: 0n,
      sweep: true,
      coins: [crowdCoins[coinIndex]!],
      extraOutputs: Array.from({ length: plan.crowdOutputs - 1 }, () => ({ to: CROWD_SINK, amount: CROWD_EXTRA_OUTPUT })),
      feeRate: crowdFee / S,
      fee: BigInt(crowdFee),
    });
    if (p.fee !== BigInt(crowdFee) || transactionSize(p.tx).weight !== plan.crowdWeight) throw new Error("a crowd payment came out a different size or fee than planned");
    submitOrThrow(chain, p.tx);
  };
  for (let j = 0; j < aheadCount; j++) {
    const crowdFee = Math.max(Math.ceil(plan.ahead[j]! * S), Math.floor((fee * S) / L) + 1, minFee);
    send(j, crowdFee);
  }
  for (let k = 0; k < plan.behind.length; k++) {
    const crowdFee = Math.min(Math.ceil(plan.behind[k]! * S), Math.ceil((fee * S) / L) - 1);
    if (crowdFee < minFee || crowdFee * L >= fee * S) continue; // no room below the lookalike above the floor
    send(plan.ahead.length + k, crowdFee);
    behindCount++;
  }
  submitOrThrow(chain, payment.tx);

  return { chain, plan, shape, wallet: design.wallet, payment, block, aheadCount, behindCount, notes };
}

function submitOrThrow(chain: SandboxChain, tx: Transaction) {
  const v = chain.submitTransaction(tx);
  if (!v.ok) throw new Error(`building the scenario failed: ${v.reason}`);
}

// ----------------------------------------------------------------------------------- readout

/**
 * Plays the chain's own miner forward over the mempool as it is, without the payments in `without`, plus `extra` if given (a
 * payment that would arrive now). The same selection `mine()` uses (`planBlocks`): best package rate first, a package that
 * does not fit is skipped, parents go first. Returns the block (1 is the next) that includes `target`, or null if it is not
 * in the first `limit`.
 */
function minedIn(chain: SandboxChain, target: string, limit: number, without: ReadonlySet<string> = new Set(), extra?: Candidate): number | null {
  const pool: Candidate[] = [...chain.mempool.values()].filter((e) => !without.has(e.txid));
  if (extra) pool.push(extra);
  return planBlocks(pool, chain.blockMaxWeight - COINBASE_RESERVED_WEIGHT, { blocks: limit, stopAt: target }).placed.get(target)?.block ?? null;
}

/** For every waiting payment, the block it would be mined in if nothing changes (1 is the next), up to `limit` blocks. */
export function projectedBlocks(chain: SandboxChain, limit = 500): Map<string, number> {
  const out = new Map<string, number>();
  for (const [id, p] of projectMempool(chain, limit)) if (p.block !== null) out.set(id, p.block);
  return out;
}

/** Which block the payment would be mined in if nothing changes (1 is the next), or null if it is not waiting or is further than `limit`. */
export function blocksUntilMined(chain: SandboxChain, id: string, limit = 500): number | null {
  return chain.mempool.has(id) ? minedIn(chain, id, limit) : null;
}

/** The payment and everything waiting that spends from it: what a replacement would push out. */
function withDescendants(chain: SandboxChain, id: string): Set<string> {
  const out = new Set<string>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const e of chain.mempool.values()) {
      if (!out.has(e.txid) && e.parents.some((p) => out.has(p))) {
        out.add(e.txid);
        grew = true;
      }
    }
  }
  return out;
}

export type BumpAdvice =
  | { kind: "gone" }
  | { kind: "already" }
  | {
      kind: "bump";
      /** The rate to ask for, rounded up to 0.01 sat/vB. */
      rate: number;
      fee: bigint;
      extra: bigint;
      /** True when the replacement rules, not the line, set the price: the line alone would let a lower rate through. */
      setByRules: boolean;
    }
  | { kind: "impossible"; reason: string };

/**
 * The cheapest replacement that gets `payment` into one of the next `blocks` blocks: the fee rate to ask for, and what it
 * costs over the current fee. Checked by building the replacement, so the node's replacement rules (a higher rate, and the
 * old fee plus the minimum relay fee for its own size) and the exact size of the new signatures are taken into account.
 */
export function cheapestBump(chain: SandboxChain, wallet: Wallet, payment: Payment, blocks = 1): BumpAdvice {
  const id = txidOf(payment.tx);
  const entry = chain.mempool.get(id);
  if (!entry) return { kind: "gone" };
  const mined = minedIn(chain, id, blocks);
  if (mined !== null) return { kind: "already" };

  const without = withDescendants(chain, id);
  // The replacement spends the same coins, so it waits for the same parents. The rate scan below prices it on its own size,
  // which assumes it has none: true of every scenario's lookalike, whose coins are confirmed. With a low-paying waiting
  // parent the scan finds nothing and the search below starts from the replacement rules' rate instead.
  const fits = (weight: number, vsize: number, sigopCost: number, fee: number) =>
    minedIn(chain, "replacement", blocks, without, { txid: "replacement", fee, vsize, weight, sigopCost, parents: entry.parents, time: Infinity }) !== null;
  // The answer is just above the rate of something already waiting (its own, or the package it goes in with), or the least
  // the replacement rules allow.
  const pool = [...chain.mempool.values()].filter((e) => !without.has(e.txid));
  const effective = projectMempool({ mempool: new Map(pool.map((e) => [e.txid, e])), blockMaxWeight: chain.blockMaxWeight }, blocks);
  const rates = [...new Set(pool.flatMap((e) => [e.feeRate, effective.get(e.txid)!.rate]))].sort((a, b) => a - b);
  const target = rates.find((r) => fits(entry.weight, entry.vsize, entry.sigopCost, (r + 1e-9) * entry.vsize)) ?? entry.feeRate;
  // A replacement pays back everything it pushes out: the payment and anything waiting that spends from it.
  const oldFees = [...without].reduce((n, t) => n + (chain.mempool.get(t)?.fee ?? 0n), 0n);
  const byRules = (Number(oldFees) + chain.minRelayFeeRate * entry.vsize) / entry.vsize;
  // Then raise it 0.01 at a time until a replacement, built and measured, is enough.
  // Start just below: a wallet rounds the fee up to a whole satoshi, so a rate a little under these can already be enough.
  let cents = Math.max(1, Math.floor(Math.max(target, byRules, entry.feeRate) * 100) - 1);
  for (let tries = 0; tries < 1000; tries++, cents++) {
    const rate = cents / 100;
    let bumped: Payment;
    try {
      bumped = bumpFee(chain, wallet, payment, rate);
    } catch (e) {
      if (e instanceof WalletError) return { kind: "impossible", reason: e.message };
      throw e;
    }
    const size = transactionSize(bumped.tx);
    const rulesOk = bumped.feeRate > entry.feeRate && bumped.fee >= oldFees + BigInt(Math.ceil(chain.minRelayFeeRate * size.vsize - 1e-9));
    if (rulesOk && fits(size.weight, size.vsize, transactionSigopCost(bumped.tx, bumped.inputs), Number(bumped.fee))) return { kind: "bump", rate, fee: bumped.fee, extra: bumped.fee - entry.fee, setByRules: byRules > target };
  }
  return { kind: "impossible", reason: "No replacement up to 10 sat/vB more than the estimate was enough." };
}
