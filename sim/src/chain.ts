/**
 * A private Bitcoin chain that lives in memory: the sandbox.
 *
 * It plays the role of a node on "regtest", the test network where mining is instant. The consensus rules
 * (script checking, merkle roots, the subsidy, the witness commitment) come from `engine`, the same code that
 * checks real mainnet blocks in the explorer. What this file adds is what a node does around them:
 *
 *   - keeps the set of unspent outputs (UTXOs): every coin that exists and has not been spent
 *   - keeps a mempool: valid transactions waiting for a block
 *   - applies "policy": rules a node enforces on what it will relay, which are stricter than consensus
 *   - assembles blocks from the mempool by fee rate, counting a waiting parent with its child, and mines them
 *   - validates every block before connecting it, including ones we mined ourselves
 */
import {
  analyzeBlock,
  bitsToTarget,
  blockHash,
  blockSubsidy,
  blockWork,
  bytesToHex,
  concatBytes,
  encodeScriptNum,
  hashAsNumber,
  hexToBytes,
  isCoinbase,
  MAX_BLOCK_SIGOPS_COST,
  merkleRoot,
  minimumSigopCost,
  parseBlock,
  parseTransaction,
  REGTEST_BITS,
  reverseBytes,
  serializeBlock,
  serializeTransaction,
  sha256d,
  transactionSigopCost,
  transactionSize,
  txid as txidOf,
  verifySpend,
  wtxid as wtxidOf,
  type Block,
  type BlockHeader,
  type PrevOutput,
  type Transaction,
} from "@playground/engine";
import { COINBASE_RESERVED_WEIGHT, planBlocks } from "./blockTemplate";

// ---------------------------------------------------------------------------------- types

export interface Utxo {
  txid: string;
  vout: number;
  value: bigint;
  scriptPubKey: Uint8Array;
  /** Height of the block that created it (or the next block's height, for an unconfirmed output). */
  height: number;
  coinbase: boolean;
  confirmed: boolean;
}

export interface MempoolEntry {
  tx: Transaction;
  txid: string;
  fee: bigint;
  vsize: number;
  weight: number;
  /** Signature operation cost: how much of a block's 80,000 it uses. */
  sigopCost: number;
  /** Satoshis per virtual byte. */
  feeRate: number;
  /** Unix seconds when it arrived. */
  time: number;
  /** Other mempool transactions it spends from. */
  parents: string[];
}

export interface SandboxBlock {
  height: number;
  hash: string;
  block: Block;
  /** Fees paid by the block's transactions. */
  fees: bigint;
  /** Total of the coinbase outputs. */
  coinbaseValue: bigint;
  /** What it took from the coin set and what it added, so a reorganization can take it back out. Only for blocks on the main chain. */
  undo?: { spent: Utxo[]; created: string[] };
  /** The work of this block and every block before it: what the node compares to choose a branch. See `blockWork`. */
  chainWork: bigint;
  /**
   * How much of it this node has checked. `full`: it has been on the chain, so every transaction was checked against the
   * coins. `header`: a side block the node never switched to, so only the checks that need no coins were made (proof of
   * work, merkle root, structure, size, and the signature operations that can be counted without them).
   */
  checked: "full" | "header";
}

/** What happened when the chain switched to a different branch, one with more work. */
export interface ReorgEvent {
  /** The last block both branches share. */
  forkHeight: number;
  /** Blocks that were on the chain and no longer are: "stale" blocks, newest last. */
  disconnected: SandboxBlock[];
  /** The blocks that replaced them. */
  connected: SandboxBlock[];
  /** Payments from the old blocks that are valid on the new chain and went back to the mempool. */
  returned: string[];
  /** Payments from the old blocks that are gone: the new chain spends the same coins another way, or never had what they needed. */
  dropped: string[];
}

export type RejectCode =
  | "already-known"
  | "bad-structure"
  | "coinbase"
  | "duplicate-inputs"
  | "missing-inputs"
  | "double-spend"
  | "immature-coinbase"
  | "bad-script"
  | "outputs-exceed-inputs"
  | "value-out-of-range"
  | "non-final"
  | "non-standard"
  | "dust"
  | "fee-too-low"
  | "replacement-fee-too-low"
  | "too-big"
  | "too-many-sigops"
  | "too-large-cluster"
  | "bad-block";

export type Verdict =
  | { ok: true; txid: string; fee: bigint; feeRate: number; /** Ids of pending transactions this one replaced. */ replaced: string[] }
  | { ok: false; code: RejectCode; reason: string };

export type BlockVerdict =
  | {
      ok: true;
      block: SandboxBlock;
      /** `extended`: added to the tip. `side`: valid, but on a branch with no more work than the best chain, so kept aside. `reorg`: the branch became the best chain. */
      status: "extended" | "side" | "reorg";
      reorg?: ReorgEvent;
    }
  | { ok: false; reason: string };

export interface ChainOptions {
  /** Clock in unix seconds. Pass a fixed one for reproducible blocks. */
  now?: () => number;
  /** Blocks before a coinbase can be spent. 100 on every real network. */
  coinbaseMaturity?: number;
  /** Start from this first block instead of making a new one. Chains that share it can exchange blocks. */
  genesis?: Block;
  /**
   * Which replacement rule the node follows (policy, not consensus). `true`, the default: "full RBF", any pending
   * transaction may be replaced by one that pays enough more, as Bitcoin Core nodes do by default since version 28 (2024).
   * `false`: the original opt-in rule (BIP125), only a transaction that signalled (an input sequence below 0xfffffffe)
   * may be replaced. Simplified: BIP125's inherited signalling (a child of a signalling parent) is not modelled.
   */
  fullRbf?: boolean;
  /**
   * The lowest fee rate, in sat/vB, this node relays (policy). It is also the extra rate a replacement must pay for its own
   * size. Default `MIN_RELAY_FEE_RATE` (1), Bitcoin Core's long-standing default. Fractional values are allowed: the real
   * network relays payments well below 1 sat/vB (the mempool held many at 0.1 in December 2026), so a recreated scenario
   * uses the lowest rate seen in the real mempool.
   */
  minRelayFeeRate?: number;
  /**
   * The largest block this node's miner builds, in weight units (policy, not consensus: blocks from others may be bigger, up
   * to `MAX_BLOCK_WEIGHT`). Default `MAX_BLOCK_WEIGHT`. A smaller value shows payments waiting their turn. `mine()` can
   * still override it per call.
   */
  blockMaxWeight?: number;
  /**
   * Which difficulties the node accepts (consensus, for this sandbox). `fixed`, the default: every block must carry the
   * chain's own `bits`, as on real regtest, which never changes difficulty. `free`: a block may carry any bits whose target
   * is at or below regtest's easiest, and `mine()` can mine at harder ones. No real network has this rule (mainnet only
   * changes difficulty every 2016 blocks, by a formula). It exists so tests can build branches of unequal work.
   */
  difficultyRule?: "fixed" | "free";
}

// ----------------------------------------------------------------------------- constants

export const COINBASE_MATURITY = 100;
export const MAX_BLOCK_WEIGHT = 4_000_000;
export const MAX_MONEY = 2_100_000_000_000_000n;
/** The default minimum relay fee: a node will not relay a transaction paying less than this many satoshis per virtual byte. See `ChainOptions.minRelayFeeRate`. */
export const MIN_RELAY_FEE_RATE = 1;
const MAX_STANDARD_TX_WEIGHT = 400_000;
/**
 * The most signature operation cost a node will relay in one transaction (policy): a fifth of what a block may have, so
 * that one payment cannot use up a block. Bitcoin Core's `MAX_STANDARD_TX_SIGOPS_COST`. Simplified: Core also counts a
 * transaction as at least 5 virtual bytes per unit of cost when it works out its fee rate; this sandbox does not.
 */
export const MAX_STANDARD_TX_SIGOPS_COST = MAX_BLOCK_SIGOPS_COST / 5;
/**
 * The most waiting transactions one group of linked ones (a "cluster": parents, children, their parents and children, and
 * so on) may hold. Bitcoin Core's default since version 31 (2026), which replaced the older limits of 25 ancestors and 25
 * descendants. Simplified: Core also caps a cluster at 101 kvB, which this sandbox does not.
 */
export const MAX_CLUSTER_COUNT = 64;
export { COINBASE_RESERVED_WEIGHT };
const MEDIAN_TIME_SPAN = 11;
const LOCKTIME_THRESHOLD = 500_000_000;

const key = (txid: string, vout: number) => `${txid}:${vout}`;
const isUnspendable = (script: Uint8Array) => script[0] === 0x6a; // OP_RETURN

/** The smallest amount a node will relay for an output of this kind. Smaller ones cost more to spend than they are worth. */
export function dustLimit(script: Uint8Array): bigint {
  if (script.length === 22 && script[0] === 0x00 && script[1] === 0x14) return 294n; // P2WPKH
  if (script.length === 34 && (script[0] === 0x00 || script[0] === 0x51) && script[1] === 0x20) return 330n; // P2WSH, P2TR
  return 546n;
}

/** Whether a transaction signals that it may be replaced (BIP125): any input with a sequence below 0xfffffffe. */
export function signalsReplaceable(tx: Transaction): boolean {
  return tx.inputs.some((i) => i.sequence < 0xfffffffe);
}

/** A readable reference to an output, for error messages. */
const short = (id: string) => `${id.slice(0, 8)}…`;
const sats = (n: bigint) => `${n.toLocaleString("en-US")} sat`;

// ------------------------------------------------------------------------------- the chain

export class SandboxChain {
  readonly blocks: SandboxBlock[] = [];
  readonly mempool = new Map<string, MempoolEntry>();
  /** Bumps on every change, so a UI knows when to redraw. */
  version = 0;

  private readonly utxos = new Map<string, Utxo>();
  private readonly byHash = new Map<string, SandboxBlock>();
  /** Every transaction we know of, confirmed or not, by id. */
  private readonly txs = new Map<string, { tx: Transaction; height: number | null }>();
  private readonly listeners = new Set<() => void>();
  private readonly now: () => number;
  readonly coinbaseMaturity: number;
  /** The difficulty this chain mines at, and on a `fixed` chain the only one it accepts. */
  readonly bits = REGTEST_BITS;
  /** See `ChainOptions.difficultyRule`. */
  readonly difficultyRule: "fixed" | "free";
  /** Every time the chain switched branches. */
  readonly reorgs: ReorgEvent[] = [];
  private _fullRbf: boolean;
  /** The lowest fee rate this node relays, in sat/vB. See `ChainOptions.minRelayFeeRate`. */
  readonly minRelayFeeRate: number;
  /** The largest block this node's miner builds, in weight units. See `ChainOptions.blockMaxWeight`. */
  readonly blockMaxWeight: number;

  constructor(options: ChainOptions = {}) {
    this.now = options.now ?? (() => Math.floor(Date.now() / 1000));
    this._fullRbf = options.fullRbf ?? true;
    this.minRelayFeeRate = options.minRelayFeeRate ?? MIN_RELAY_FEE_RATE;
    if (!(this.minRelayFeeRate >= 0)) throw new Error("minRelayFeeRate must be zero or more");
    this.blockMaxWeight = Math.min(options.blockMaxWeight ?? MAX_BLOCK_WEIGHT, MAX_BLOCK_WEIGHT);
    if (!(this.blockMaxWeight > COINBASE_RESERVED_WEIGHT)) throw new Error(`blockMaxWeight must be more than the ${COINBASE_RESERVED_WEIGHT} kept for the coinbase`);
    this.coinbaseMaturity = options.coinbaseMaturity ?? COINBASE_MATURITY;
    this.difficultyRule = options.difficultyRule ?? "fixed";
    // The first block pays its 50 coins to an unspendable output, as the real genesis block does.
    const message = new TextEncoder().encode("Bitcoin Playground sandbox");
    const burn = concatBytes(Uint8Array.of(0x6a, message.length), message);
    const built = options.genesis ?? this.assemble(burn, []);
    const verdict = this.connectBlock(built);
    if (!verdict.ok) throw new Error(`the genesis block was rejected: ${verdict.reason}`);
  }

  /** Whether any pending transaction may be replaced (full RBF), or only one that signalled (BIP125). See `ChainOptions`. Changing it affects only later submissions. */
  get fullRbf(): boolean {
    return this._fullRbf;
  }

  set fullRbf(on: boolean) {
    if (on === this._fullRbf) return;
    this._fullRbf = on;
    this.changed();
  }

  // --------------------------------------------------------------------------- reading

  get tip(): SandboxBlock {
    return this.blocks[this.blocks.length - 1]!;
  }

  get height(): number {
    return this.blocks.length - 1;
  }

  /** The height the next block will have. */
  get nextHeight(): number {
    return this.blocks.length;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private changed() {
    this.version++;
    for (const fn of this.listeners) fn();
  }

  getBlock(heightOrHash: number | string): SandboxBlock | undefined {
    return typeof heightOrHash === "number" ? this.blocks[heightOrHash] : this.byHash.get(heightOrHash);
  }

  /** A transaction by id, from a block or the mempool. `height` is null while it is unconfirmed. */
  getTransaction(txid: string): { tx: Transaction; height: number | null } | undefined {
    return this.txs.get(txid);
  }

  /** A coin that can be spent right now: confirmed, or created by a transaction waiting in the mempool. */
  getCoin(txid: string, vout: number, ignore?: Set<string>): Utxo | undefined {
    const confirmed = this.utxos.get(key(txid, vout));
    if (confirmed) {
      // Confirmed, but a pending transaction may be spending it. That only matters if the pending one stays.
      const spender = ignore ? this.mempoolSpender(txid, vout) : undefined;
      return spender && !ignore!.has(spender.txid) ? undefined : confirmed;
    }
    const entry = this.mempool.get(txid);
    const out = entry?.tx.outputs[vout];
    if (!entry || !out || isUnspendable(out.scriptPubKey) || ignore?.has(txid)) return undefined;
    const spender = this.mempoolSpender(txid, vout);
    if (spender && !(ignore && ignore.has(spender.txid))) return undefined;
    return { txid, vout, value: out.value, scriptPubKey: out.scriptPubKey, height: this.nextHeight, coinbase: false, confirmed: false };
  }

  /** The confirmed unspent outputs locked by this script. */
  confirmedCoins(script: Uint8Array): Utxo[] {
    const hex = bytesToHex(script);
    return [...this.utxos.values()].filter((u) => bytesToHex(u.scriptPubKey) === hex);
  }

  /** Unconfirmed outputs to this script, created by mempool transactions and not yet spent. */
  pendingCoins(script: Uint8Array): Utxo[] {
    const hex = bytesToHex(script);
    const found: Utxo[] = [];
    for (const entry of this.mempool.values()) {
      entry.tx.outputs.forEach((o, vout) => {
        if (bytesToHex(o.scriptPubKey) !== hex) return;
        const coin = this.getCoin(entry.txid, vout);
        if (coin) found.push(coin);
      });
    }
    return found;
  }

  /** Which mempool transaction is already spending this output, if any. */
  mempoolSpender(txid: string, vout: number): MempoolEntry | undefined {
    for (const entry of this.mempool.values()) {
      if (entry.tx.inputs.some((i) => i.prevTxid === txid && i.vout === vout)) return entry;
    }
    return undefined;
  }

  /** Can a coin be spent in the next block? Coinbase coins must wait for `coinbaseMaturity` more blocks. */
  isMature(coin: Utxo): boolean {
    return !coin.coinbase || this.nextHeight - coin.height >= this.coinbaseMaturity;
  }

  /** Every unspent output, confirmed. For display and tests. */
  allCoins(): Utxo[] {
    return [...this.utxos.values()];
  }

  /** Median of the last 11 block times: a block's time must be later than this, and time locks are measured against it. */
  medianTimePast(): number {
    return this.medianTimeAt(this.height);
  }

  /** The median time as of the block at this height. */
  medianTimeAt(height: number): number {
    if (height < 0) return 0;
    const times = this.blocks.slice(Math.max(0, height - MEDIAN_TIME_SPAN + 1), height + 1).map((b) => b.block.header.time).sort((a, b) => a - b);
    return times[Math.floor(times.length / 2)] ?? 0;
  }

  // ----------------------------------------------------------------------- transactions

  /**
   * Offers a transaction to the mempool, the way a node does on receiving one. It is checked against the
   * consensus rules (so it could be mined) and against policy (so it is worth relaying). Pass hex or a parsed one.
   */
  submitTransaction(input: Transaction | string): Verdict {
    let tx: Transaction;
    try {
      tx = typeof input === "string" ? parseTransaction(input.trim()) : input;
    } catch (e) {
      return { ok: false, code: "bad-structure", reason: `That is not a transaction: ${e instanceof Error ? e.message : e}` };
    }
    const id = txidOf(tx);
    if (this.mempool.has(id) || this.txs.get(id)?.height != null) {
      return { ok: false, code: "already-known", reason: "This transaction is already known to the network." };
    }

    // Conflicts: a coin can be spent only once. A transaction may replace the pending ones that spend its coins if the
    // new one pays enough to be worth a miner's while. Under the opt-in rule (BIP125) the old ones must also have
    // agreed to be replaced; under full RBF they need not.
    const conflicts = new Map<string, MempoolEntry>();
    for (const input of tx.inputs) {
      const other = this.mempoolSpender(input.prevTxid, input.vout);
      if (other) conflicts.set(other.txid, other);
    }
    const evict = new Set<string>();
    for (const c of conflicts.keys()) this.collectWithDescendants(c, evict);
    for (const c of conflicts.values()) {
      if (!this._fullRbf && !signalsReplaceable(c.tx)) {
        const n = tx.inputs.findIndex((i) => c.tx.inputs.some((j) => j.prevTxid === i.prevTxid && j.vout === i.vout));
        return {
          ok: false,
          code: "double-spend",
          reason: `Input ${n} spends ${short(tx.inputs[n]!.prevTxid)}:${tx.inputs[n]!.vout}, which pending transaction ${short(c.txid)} is already spending. A coin can be spent only once, and that transaction did not ask to be replaceable. This node follows the opt-in rule (BIP125), so the first one to arrive wins.`,
        };
      }
    }

    const coins = (k: string): Utxo | undefined => this.getCoin(k.slice(0, 64), Number(k.slice(65)), evict);
    const checked = this.validate(tx, coins, this.nextHeight, this.medianTimePast());
    if (!checked.ok) return checked;
    const { fee, sigopCost } = checked;

    // Policy: stricter than consensus.
    const size = transactionSize(tx);
    if (size.weight > MAX_STANDARD_TX_WEIGHT) {
      return { ok: false, code: "too-big", reason: `The transaction weighs ${size.weight.toLocaleString("en-US")} units, over the ${MAX_STANDARD_TX_WEIGHT.toLocaleString("en-US")} nodes will relay.` };
    }
    if (sigopCost > MAX_STANDARD_TX_SIGOPS_COST) {
      return { ok: false, code: "too-many-sigops", reason: `The transaction asks for too much signature checking: it costs ${sigopCost.toLocaleString("en-US")}, over the ${MAX_STANDARD_TX_SIGOPS_COST.toLocaleString("en-US")} nodes will relay. A whole block may have ${MAX_BLOCK_SIGOPS_COST.toLocaleString("en-US")}.` };
    }
    if (tx.version < 1 || tx.version > 2) {
      return { ok: false, code: "non-standard", reason: `Nodes only relay transaction versions 1 and 2, not ${tx.version}.` };
    }
    for (const [n, out] of tx.outputs.entries()) {
      if (!isUnspendable(out.scriptPubKey) && out.value < dustLimit(out.scriptPubKey)) {
        return { ok: false, code: "dust", reason: `Output ${n} is only ${sats(out.value)}. Below ${sats(dustLimit(out.scriptPubKey))} an output costs more in fees to spend than it is worth, so nodes will not relay it ("dust").` };
      }
    }
    const feeRate = Number(fee) / size.vsize;
    const floor = this.minRelayFeeRate;
    // In whole satoshis. The epsilon keeps float error (0.1 × 130 = 13.000000000000002) from asking for one more.
    const floorFee = (vsize: number) => Math.ceil(floor * vsize - 1e-9);
    if (Number(fee) < floorFee(size.vsize)) {
      return { ok: false, code: "fee-too-low", reason: `The fee is ${sats(fee)} for ${size.vsize} virtual bytes (${feeRate.toFixed(2)} sat/vB). This node requires at least ${floor} sat/vB, or ${sats(BigInt(floorFee(size.vsize)))} for this one.` };
    }

    // A limit on how many waiting transactions may be linked together, so that judging them stays cheap for every node.
    const cluster = this.clusterSize(tx, evict);
    if (cluster > MAX_CLUSTER_COUNT) {
      return { ok: false, code: "too-large-cluster", reason: `This would link ${cluster} waiting transactions together (it, the ones it spends from, the ones that spend from those, and so on). Nodes allow at most ${MAX_CLUSTER_COUNT} in one group, so it has to wait until some of them are in a block.` };
    }

    // Replacement fee rules (from BIP125, and the same under full RBF). Without these, anyone could cheaply flood the network by replacing and replacing.
    if (evict.size > 0) {
      if (evict.size > 100) {
        return { ok: false, code: "replacement-fee-too-low", reason: `This would replace ${evict.size} pending transactions; nodes allow at most 100.` };
      }
      const oldFees = [...evict].reduce((n, e) => n + this.mempool.get(e)!.fee, 0n);
      const oldRate = Math.max(...[...conflicts.values()].map((c) => c.feeRate));
      if (feeRate <= oldRate) {
        return { ok: false, code: "replacement-fee-too-low", reason: `The replacement pays ${feeRate.toFixed(2)} sat/vB, but what it replaces pays ${oldRate.toFixed(2)}. A replacement must pay a higher rate, or miners would have no reason to prefer it.` };
      }
      const needed = oldFees + BigInt(floorFee(size.vsize));
      if (fee < needed) {
        return { ok: false, code: "replacement-fee-too-low", reason: `The replacement pays ${sats(fee)} in total. It must pay at least ${sats(needed)}: everything the old one(s) paid (${sats(oldFees)}), plus ${floor} sat/vB for its own size, so that replacing costs something and cannot be used to spam the network.` };
      }
      for (const e of evict) {
        this.mempool.delete(e);
        this.txs.delete(e);
      }
    }

    const parents = [...new Set(tx.inputs.map((i) => i.prevTxid).filter((p) => this.mempool.has(p)))];
    this.mempool.set(id, { tx, txid: id, fee, vsize: size.vsize, weight: size.weight, sigopCost, feeRate, time: this.now(), parents });
    this.txs.set(id, { tx, height: null });
    this.changed();
    return { ok: true, txid: id, fee, feeRate, replaced: [...evict] };
  }

  /** How many waiting transactions `tx` would be linked to, itself included, if the ones in `leaving` were gone. */
  private clusterSize(tx: Transaction, leaving: ReadonlySet<string>): number {
    const seen = new Set<string>();
    const stack = tx.inputs.map((i) => i.prevTxid).filter((p) => this.mempool.has(p) && !leaving.has(p));
    if (stack.length === 0) return 1;
    const children = new Map<string, string[]>();
    for (const e of this.mempool.values()) for (const p of e.parents) children.set(p, [...(children.get(p) ?? []), e.txid]);
    while (stack.length > 0) {
      const id = stack.pop()!;
      const entry = this.mempool.get(id);
      if (!entry || seen.has(id) || leaving.has(id)) continue;
      seen.add(id);
      stack.push(...entry.parents, ...(children.get(id) ?? []));
    }
    return seen.size + 1;
  }

  private collectWithDescendants(id: string, into: Set<string>) {
    if (into.has(id)) return;
    into.add(id);
    for (const e of this.mempool.values()) if (e.tx.inputs.some((i) => i.prevTxid === id)) this.collectWithDescendants(e.txid, into);
  }

  /**
   * The consensus rules for one transaction, given a way to look up the coins it spends.
   * Used for the mempool and, with the block's own coins, for every transaction in a block.
   */
  private validate(
    tx: Transaction,
    coinOf: (key: string) => Utxo | undefined,
    height: number,
    medianTime: number,
  ): { ok: true; fee: bigint; sigopCost: number } | { ok: false; code: RejectCode; reason: string } {
    const fail = (code: RejectCode, reason: string) => ({ ok: false as const, code, reason });
    if (tx.inputs.length === 0) return fail("bad-structure", "A transaction needs at least one input.");
    if (tx.outputs.length === 0) return fail("bad-structure", "A transaction needs at least one output.");
    if (isCoinbase(tx)) return fail("coinbase", "A coinbase transaction can only be the first transaction of a block.");

    const seen = new Set<string>();
    for (const input of tx.inputs) {
      const k = key(input.prevTxid, input.vout);
      if (seen.has(k)) return fail("duplicate-inputs", `The same coin ${short(input.prevTxid)}:${input.vout} is spent twice inside this one transaction.`);
      seen.add(k);
    }

    let totalOut = 0n;
    for (const [n, out] of tx.outputs.entries()) {
      if (out.value < 0n || out.value > MAX_MONEY) return fail("value-out-of-range", `Output ${n} has an impossible amount.`);
      totalOut += out.value;
    }
    if (totalOut > MAX_MONEY) return fail("value-out-of-range", "The outputs add up to more than there will ever be.");

    const prevouts: PrevOutput[] = [];
    let totalIn = 0n;
    for (const [n, input] of tx.inputs.entries()) {
      const coin = coinOf(key(input.prevTxid, input.vout));
      if (!coin) {
        return fail("missing-inputs", `Input ${n} spends ${short(input.prevTxid)}:${input.vout}, which does not exist or has already been spent.`);
      }
      if (coin.coinbase && height - coin.height < this.coinbaseMaturity) {
        const left = this.coinbaseMaturity - (height - coin.height);
        return fail("immature-coinbase", `Input ${n} spends newly mined coins. Mining rewards cannot be spent until ${this.coinbaseMaturity} blocks have been built on top of them; this one needs ${left} more.`);
      }
      // Relative time locks (BIP68): an input can say its coin must be a certain age before it may be spent.
      if (tx.version >= 2 && (input.sequence & 0x80000000) === 0) {
        const value = input.sequence & 0xffff;
        if (input.sequence & 0x00400000) {
          const earliest = this.medianTimeAt(coin.height - 1) + value * 512;
          if (medianTime < earliest) return fail("non-final", `Input ${n} has a relative time lock of ${value * 512} seconds, counted from the block before its coin was confirmed. That time has not passed yet.`);
        } else if (height < coin.height + value) {
          const state = coin.confirmed || coin.height < height ? `confirmed in block ${coin.height}, so the earliest block that can spend it is ${coin.height + value}` : "not confirmed yet, and the clock only starts when it is";
          return fail("non-final", `Input ${n} must wait ${value} block${value === 1 ? "" : "s"} after its coin is mined (BIP68). The coin is ${state}; the next block is ${height}.`);
        }
      }
      prevouts.push({ scriptPubKey: coin.scriptPubKey, value: coin.value });
      totalIn += coin.value;
    }
    if (totalIn < totalOut) {
      return fail("outputs-exceed-inputs", `The inputs bring in ${sats(totalIn)} but the outputs take out ${sats(totalOut)}. Bitcoin cannot create coins outside of a block reward.`);
    }

    // Finality: a transaction with a lock time cannot be mined before it.
    const locked = tx.inputs.some((i) => i.sequence !== 0xffffffff);
    if (tx.lockTime !== 0 && locked) {
      const limit = tx.lockTime < LOCKTIME_THRESHOLD ? height : medianTime;
      if (tx.lockTime >= limit) {
        return fail("non-final", tx.lockTime < LOCKTIME_THRESHOLD ? `The transaction is locked until block ${tx.lockTime}; the next block is ${height}.` : "The transaction is locked until a later time.");
      }
    }

    for (let i = 0; i < tx.inputs.length; i++) {
      const result = verifySpend(tx, i, prevouts[i]!, { trace: false, prevouts });
      if (!result.valid) {
        return fail("bad-script", `Input ${i} is not allowed to spend that coin: ${explainScriptError(result.error)}`);
      }
    }
    return { ok: true, fee: totalIn - totalOut, sigopCost: transactionSigopCost(tx, prevouts) };
  }

  // ---------------------------------------------------------------------------- mining

  /**
   * Builds a block from the best mempool transactions and mines it, `count` times. The miner's reward
   * (subsidy plus fees) is paid to `payTo`, a locking script. `maxWeight` makes smaller blocks than the real limit, which is how
   * to show a transaction waiting its turn. `bits` mines at another difficulty, which only a `free` chain allows (see
   * `ChainOptions.difficultyRule`); keep it near regtest's, since each block takes about `blockWork(bits)` hashes. Returns
   * the blocks added.
   */
  mine(payTo: Uint8Array, count = 1, options: { maxWeight?: number; bits?: number } = {}): SandboxBlock[] {
    const bits = options.bits ?? this.bits;
    const refused = this.difficultyProblem(bits);
    if (refused) throw new Error(`cannot mine at bits ${bits.toString(16)}: ${refused}`);
    const added: SandboxBlock[] = [];
    for (let n = 0; n < count; n++) {
      const verdict = this.connectBlock(this.assemble(payTo, this.selectTransactions(options.maxWeight ?? this.blockMaxWeight), bits));
      if (!verdict.ok) throw new Error(`our own block was rejected: ${verdict.reason}`);
      added.push(verdict.block);
    }
    this.changed();
    return added;
  }

  /**
   * Picks transactions for the next block: the best package rate first (a transaction with its waiting ancestors, so a
   * child can pay for its parent), whole packages only, parents before children, within the limits on weight and on
   * signature operations. See `blockTemplate.ts`.
   */
  selectTransactions(maxWeight: number = this.blockMaxWeight): Transaction[] {
    const budget = Math.min(maxWeight, MAX_BLOCK_WEIGHT) - COINBASE_RESERVED_WEIGHT;
    const [ids = []] = planBlocks(this.mempool.values(), budget, { blocks: 1 }).blocks;
    return ids.map((id) => this.mempool.get(id)!.tx);
  }

  /** Why a block with these bits would be refused, or null if it would not. */
  private difficultyProblem(bits: number): string | null {
    if (this.difficultyRule === "fixed") return bits === this.bits ? null : "The block's difficulty is not the one this chain requires.";
    const target = bitsToTarget(bits);
    if (target === null || target === 0n) return "The block's difficulty bits do not encode a valid target.";
    if (target > bitsToTarget(REGTEST_BITS)!) return "The block's target is easier than this chain allows.";
    return null;
  }

  /** Builds and mines (but does not connect) a block on top of the tip. */
  private assemble(payTo: Uint8Array, transactions: Transaction[], bits: number = this.bits): Block {
    const height = this.nextHeight;
    const fees = transactions.reduce((n, tx) => n + this.feeOf(tx), 0n);
    const value = blockSubsidy(height) + fees;
    const anyWitness = transactions.some((t) => t.inputs.some((i) => i.witness.length > 0));
    const prev = height === 0 ? "00".repeat(32) : this.tip.hash;
    const time = Math.max(this.now(), height === 0 ? 0 : this.medianTimePast() + 1);

    for (let extraNonce = 0; ; extraNonce++) {
      const outputs = [{ value, scriptPubKey: payTo }];
      let reserved: Uint8Array | undefined;
      if (anyWitness) {
        reserved = new Uint8Array(32);
        const witnessRoot = merkleRoot(["00".repeat(32), ...transactions.map(wtxidOf)]).root;
        const commitment = sha256d(concatBytes(reverseBytes(hexToBytes(witnessRoot)), reserved));
        outputs.push({ value: 0n, scriptPubKey: concatBytes(Uint8Array.of(0x6a, 0x24, 0xaa, 0x21, 0xa9, 0xed), commitment) });
      }
      const coinbase: Transaction = {
        version: 2,
        inputs: [
          {
            prevTxid: "00".repeat(32),
            vout: 0xffffffff,
            scriptSig: concatBytes(pushHeight(height), Uint8Array.of(4, extraNonce & 255, (extraNonce >> 8) & 255, (extraNonce >> 16) & 255, (extraNonce >>> 24) & 255)),
            sequence: 0xffffffff,
            witness: reserved ? [reserved] : [],
          },
        ],
        outputs,
        lockTime: 0,
      };
      const all = [coinbase, ...transactions];
      const header: BlockHeader = {
        version: 0x20000000,
        prevBlockHash: prev,
        merkleRoot: merkleRoot(all.map(txidOf)).root,
        time,
        bits,
        nonce: 0,
      };
      const target = bitsToTarget(bits)!;
      // Mining: change the nonce until the hash is below the target. At regtest difficulty, about two tries.
      for (let nonce = 0; nonce <= 0xffffffff; nonce++) {
        header.nonce = nonce;
        if (hashAsNumber(blockHash(header)) <= target) return { header, transactions: all };
      }
      // No nonce worked (not at this difficulty): change the coinbase so the merkle root changes, and go again.
    }
  }

  private feeOf(tx: Transaction): bigint {
    const known = this.mempool.get(txidOf(tx));
    if (known) return known.fee;
    // Not in the mempool (a block someone handed us): work it out from the outputs it spends.
    const out = tx.outputs.reduce((n, o) => n + o.value, 0n);
    const input = tx.inputs.reduce((n, i) => n + (this.txs.get(i.prevTxid)?.tx.outputs[i.vout]?.value ?? 0n), 0n);
    return input - out;
  }

  // ------------------------------------------------------------------------- blocks

  /**
   * Validates a block someone else built, the way a node does on receiving one.
   *
   *  - If it builds on our tip it is added to the chain.
   *  - If it builds on an older block it starts (or extends) a side branch, which is kept but not used.
   *  - If a side branch gets more work than the chain (more blocks, when every block has the same difficulty), the node
   *    switches to it: a reorganization. A branch with only as much work does not count: the node keeps what it saw
   *    first, as Bitcoin Core does. The blocks it
   *    replaces are taken off, their payments go back to the mempool where they are still valid, and the new
   *    blocks are validated one by one. If any is invalid the node goes back to the chain it had.
   */
  submitBlock(input: Block | Uint8Array | string): BlockVerdict {
    const reject = (reason: string): BlockVerdict => ({ ok: false, reason });
    let block: Block;
    try {
      block = typeof input === "string" || input instanceof Uint8Array ? parseBlockData(input) : input;
    } catch (e) {
      return reject(`That is not a block: ${e instanceof Error ? e.message : e}`);
    }
    const hash = blockHash(block.header);
    const known = this.byHash.get(hash);
    if (known) {
      return reject(
        this.blocks[known.height]?.hash === hash
          ? "This block is already part of the chain."
          : "This block is already known: it is on a side branch that is not the best chain.",
      );
    }
    const prev = block.header.prevBlockHash;
    if (prev === this.tip.hash) {
      const result = this.connectBlock(block);
      if (!result.ok) return result;
      this.changed();
      return { ok: true, block: result.block, status: "extended" };
    }
    const parent = this.byHash.get(prev);
    if (!parent) return reject(`The block builds on ${short(prev)}, which this chain has never seen, so there is nowhere to put it (an "orphan").`);

    // A branch off an older block. Check what can be checked without replaying it, and keep it.
    const height = parent.height + 1;
    const badBits = this.difficultyProblem(block.header.bits);
    if (badBits) return reject(badBits);
    const analysis = analyzeBlock(block, height, { powLimitBits: REGTEST_BITS });
    const failed = analysis.checks.find((c) => !c.ok);
    if (failed) return reject(`${failed.name}: ${failed.detail}`);
    if (analysis.weight > MAX_BLOCK_WEIGHT) return reject("The block is over the weight limit.");
    const side: SandboxBlock = {
      height,
      hash,
      block,
      fees: 0n,
      coinbaseValue: block.transactions[0]!.outputs.reduce((n, o) => n + o.value, 0n),
      chainWork: parent.chainWork + blockWork(block.header.bits),
      checked: "header",
    };
    this.byHash.set(hash, side);
    // Strictly more: on equal work the node stays on the branch it already has.
    if (side.chainWork > this.tip.chainWork) return this.reorganizeTo(hash);
    this.changed();
    return { ok: true, block: side, status: "side" };
  }

  /** Blocks this node has seen that are not on its chain: losers of a race, kept in case their branch gets more work. Lowest first. */
  staleBlocks(): SandboxBlock[] {
    return [...this.byHash.values()].filter((b) => this.blocks[b.height]?.hash !== b.hash).sort((a, b) => a.height - b.height);
  }

  /** How many blocks deep a transaction is: 1 when it is in the newest block, 0 when it is not in a block. */
  confirmations(txid: string): number {
    const found = this.txs.get(txid);
    return found?.height == null ? 0 : this.height - found.height + 1;
  }

  /**
   * A copy of this chain as it was at `atHeight`, which can then go its own way. Two chains that share a history can
   * hand each other blocks: that is how a rival branch is made.
   */
  fork(atHeight: number = this.height, options: Partial<ChainOptions> = {}): SandboxChain {
    const copy = new SandboxChain({
      now: this.now,
      coinbaseMaturity: this.coinbaseMaturity,
      fullRbf: this._fullRbf,
      minRelayFeeRate: this.minRelayFeeRate,
      blockMaxWeight: this.blockMaxWeight,
      difficultyRule: this.difficultyRule,
      ...options,
      genesis: this.blocks[0]!.block,
    });
    for (let h = 1; h <= atHeight; h++) {
      const result = copy.submitBlock(this.blocks[h]!.block);
      if (!result.ok) throw new Error(`could not copy block ${h}: ${result.reason}`);
    }
    return copy;
  }

  private reorganizeTo(tipHash: string): BlockVerdict {
    // Walk back from the new tip until we meet the chain we are on.
    const branch: SandboxBlock[] = [];
    let cursor = this.byHash.get(tipHash)!;
    while (this.blocks[cursor.height]?.hash !== cursor.hash) {
      branch.unshift(cursor);
      cursor = this.byHash.get(cursor.block.header.prevBlockHash)!;
    }
    const forkHeight = cursor.height;

    const old: SandboxBlock[] = [];
    while (this.height > forkHeight) old.unshift(this.disconnectTip());

    const connected: SandboxBlock[] = [];
    for (const candidate of branch) {
      const result = this.connectBlock(candidate.block, { mempool: false });
      if (!result.ok) {
        // The branch is not valid after all. Go back to the chain we had, and forget the bad block and all that builds on it.
        // Bitcoin Core would then try the next-best branch. Here none can beat the chain we had: every block is judged as it
        // arrives, so a branch with more work would already have been switched to (or found invalid and forgotten).
        while (this.height > forkHeight) this.disconnectTip();
        for (const o of old) {
          const back = this.connectBlock(o.block, { mempool: false });
          if (!back.ok) throw new Error(`could not restore the old chain: ${back.reason}`);
        }
        this.forget(candidate.hash);
        this.changed();
        return { ok: false, reason: `The branch with more work was rejected: its block ${candidate.height} is invalid. ${result.reason}` };
      }
      connected.push(result.block);
    }

    // Payments that were confirmed on the old branch: back to the mempool, unless the new branch confirmed them too or they no longer work.
    const confirmedNow = new Set(connected.flatMap((b) => b.block.transactions.map(txidOf)));
    for (const id of confirmedNow) this.mempool.delete(id);
    const returned: string[] = [];
    const dropped: string[] = [];
    for (const ob of old) {
      for (const tx of ob.block.transactions.slice(1)) {
        const id = txidOf(tx);
        if (confirmedNow.has(id)) continue;
        (this.submitTransaction(tx).ok ? returned : dropped).push(id);
      }
    }
    this.pruneMempool();
    const event: ReorgEvent = { forkHeight, disconnected: old, connected, returned, dropped };
    this.reorgs.push(event);
    this.changed();
    return { ok: true, block: connected[connected.length - 1]!, status: "reorg", reorg: event };
  }

  /** Takes the tip off the chain and puts the coin set back as it was before it. */
  private disconnectTip(): SandboxBlock {
    const block = this.blocks.pop()!;
    const undo = block.undo!;
    for (const k of undo.created) this.utxos.delete(k);
    for (const coin of undo.spent) this.utxos.set(key(coin.txid, coin.vout), coin);
    for (const tx of block.block.transactions) this.txs.delete(txidOf(tx));
    return block;
  }

  /** Forgets a side block and every block built on it. */
  private forget(hash: string) {
    const doomed = new Set([hash]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const b of this.byHash.values()) {
        if (!doomed.has(b.hash) && doomed.has(b.block.header.prevBlockHash)) {
          doomed.add(b.hash);
          grew = true;
        }
      }
    }
    for (const h of doomed) this.byHash.delete(h);
  }

  /** Checks a block against the current tip and the coin set and, if it is valid, adds it. Returns why not if it is not. */
  private connectBlock(block: Block, options: { mempool?: boolean } = {}): { ok: true; block: SandboxBlock } | { ok: false; reason: string } {
    const reject = (reason: string) => ({ ok: false as const, reason });
    const height = this.nextHeight;
    const { header, transactions } = block;
    const hash = blockHash(header);
    const expectedPrev = height === 0 ? "00".repeat(32) : this.tip.hash;
    if (header.prevBlockHash !== expectedPrev) {
      return reject(`The block builds on ${short(header.prevBlockHash)}, not on the current tip ${short(expectedPrev)}.`);
    }
    const badBits = this.difficultyProblem(header.bits);
    if (badBits) return reject(badBits);
    if (height > 0 && header.time <= this.medianTimePast()) {
      return reject("The block's time is not later than the median of the last 11 blocks.");
    }

    const analysis = analyzeBlock(block, height, { powLimitBits: REGTEST_BITS });
    const failed = analysis.checks.find((c) => !c.ok);
    if (failed) return reject(`${failed.name}: ${failed.detail}`);
    if (analysis.weight > MAX_BLOCK_WEIGHT) return reject(`The block weighs ${analysis.weight.toLocaleString("en-US")} units, over the ${MAX_BLOCK_WEIGHT.toLocaleString("en-US")} limit.`);

    // Replay the block's transactions on a copy of the coin set: a transaction may spend one made earlier in the same block.
    const view = new Map(this.utxos);
    let fees = 0n;
    // `analyzeBlock` counted the signature operations that need no coins. Here the coins are known, so count them all.
    let sigopCost = minimumSigopCost(transactions[0]!);
    const ids = new Set<string>();
    for (const [n, tx] of transactions.slice(1).entries()) {
      const id = txidOf(tx);
      if (ids.has(id)) return reject(`Transaction ${n + 1} appears twice in the block.`);
      ids.add(id);
      const result = this.validate(tx, (k) => view.get(k), height, this.medianTimePast());
      if (!result.ok) return reject(`Transaction ${n + 1} (${short(id)}) is invalid: ${result.reason}`);
      fees += result.fee;
      sigopCost += result.sigopCost;
      if (sigopCost > MAX_BLOCK_SIGOPS_COST) {
        return reject(`The block asks for too much signature checking: by transaction ${n + 1} (${short(id)}) the cost has reached ${sigopCost.toLocaleString("en-US")}, over the ${MAX_BLOCK_SIGOPS_COST.toLocaleString("en-US")} a block may have.`);
      }
      for (const input of tx.inputs) view.delete(key(input.prevTxid, input.vout));
      addOutputs(view, tx, id, height, false);
    }
    const coinbase = transactions[0]!;
    const coinbaseValue = coinbase.outputs.reduce((n, o) => n + o.value, 0n);
    const allowed = blockSubsidy(height) + fees;
    if (coinbaseValue > allowed) {
      return reject(`The coinbase claims ${sats(coinbaseValue)} but the subsidy plus fees is only ${sats(allowed)}. A miner cannot pay themselves more than that.`);
    }

    // Accepted. Apply it, noting what changed so it can be undone.
    addOutputs(view, coinbase, txidOf(coinbase), height, true);
    const undo: { spent: Utxo[]; created: string[] } = { spent: [], created: [] };
    for (const [k, coin] of this.utxos) if (!view.has(k)) undo.spent.push(coin);
    for (const k of view.keys()) if (!this.utxos.has(k)) undo.created.push(k);
    this.utxos.clear();
    for (const [k, v] of view) this.utxos.set(k, v.confirmed ? v : { ...v, confirmed: true });

    const chainWork = (height === 0 ? 0n : this.tip.chainWork) + blockWork(header.bits);
    const stored: SandboxBlock = { height, hash, block, fees, coinbaseValue, undo, chainWork, checked: "full" };
    this.blocks.push(stored);
    this.byHash.set(hash, stored);
    for (const tx of transactions) {
      const id = txidOf(tx);
      this.txs.set(id, { tx, height });
      if (options.mempool !== false) this.mempool.delete(id);
    }
    if (options.mempool !== false) this.pruneMempool();
    return { ok: true, block: stored };
  }

  /** After a block, drop mempool transactions that can no longer be mined, and any that depended on them. */
  private pruneMempool() {
    let removed = true;
    while (removed) {
      removed = false;
      for (const entry of [...this.mempool.values()]) {
        const ok = entry.tx.inputs.every((i) => this.utxos.has(key(i.prevTxid, i.vout)) || this.mempool.has(i.prevTxid));
        if (!ok) {
          this.mempool.delete(entry.txid);
          this.txs.delete(entry.txid);
          removed = true;
        } else {
          entry.parents = [...new Set(entry.tx.inputs.map((i) => i.prevTxid).filter((p) => this.mempool.has(p)))];
        }
      }
    }
  }

  /** The block as raw bytes, like a node's `getblock` with verbosity 0. */
  rawBlock(heightOrHash: number | string): Uint8Array | undefined {
    const b = this.getBlock(heightOrHash);
    return b && serializeBlock(b.block);
  }

  /**
   * A transaction as raw bytes: from the chain or the mempool, or else from a stale block (a payment a reorganization
   * dropped is still in the block that lost). Bitcoin Core can do the same when told which block to look in.
   */
  rawTransaction(txid: string): Uint8Array | undefined {
    const found = this.txs.get(txid)?.tx ?? this.staleTransaction(txid);
    return found && serializeTransaction(found);
  }

  /** Whether this transaction is known only from a stale block: not on the chain, and not waiting in the mempool. */
  onlyInStaleBlocks(txid: string): boolean {
    return !this.txs.has(txid) && this.staleTransaction(txid) !== undefined;
  }

  private staleTransaction(txid: string): Transaction | undefined {
    for (const b of this.staleBlocks()) {
      const tx = b.block.transactions.find((t) => txidOf(t) === txid);
      if (tx) return tx;
    }
    return undefined;
  }
}

// ---------------------------------------------------------------------------------- helpers

function addOutputs(view: Map<string, Utxo>, tx: Transaction, id: string, height: number, coinbase: boolean) {
  tx.outputs.forEach((o, vout) => {
    if (isUnspendable(o.scriptPubKey)) return; // OP_RETURN outputs can never be spent, so they are not kept
    view.set(key(id, vout), { txid: id, vout, value: o.value, scriptPubKey: o.scriptPubKey, height, coinbase, confirmed: true });
  });
}

/** The height as a script number, which a coinbase must begin with (BIP34). Heights 1 to 16 use the one-byte OP_1..OP_16. */
function pushHeight(height: number): Uint8Array {
  if (height === 0) return Uint8Array.of(0x00);
  if (height <= 16) return Uint8Array.of(0x50 + height);
  const n = encodeScriptNum(height);
  return concatBytes(Uint8Array.of(n.length), n);
}

function parseBlockData(data: Uint8Array | string): Block {
  return parseBlock(typeof data === "string" ? data.trim() : data);
}

/** The engine's error, with a plain-English hint for the failures people actually run into. */
function explainScriptError(error: string | undefined): string {
  if (!error) return "its script failed.";
  const hints: [RegExp, string][] = [
    [/stack underflow|invalid stack operation/i, "the script wanted more items than it was given. For a multisig this usually means too few signatures."],
    // Before the next one, whose words it shares: this signature was never checked against anything.
    [/strict DER/, "its bytes are not laid out the one way the rules allow, so a node refuses the spend without checking who signed."],
    [/signature|schnorr|ecdsa/i, "a signature did not match. Either the wrong key signed, or the transaction was changed after it was signed."],
    [/false|empty stack/i, "the script ran but did not come out true, so the conditions for spending were not met (for a multisig: not enough valid signatures)."],
  ];
  const hint = hints.find(([re]) => re.test(error))?.[1];
  return hint ? `${error}: ${hint}` : `${error}.`;
}
