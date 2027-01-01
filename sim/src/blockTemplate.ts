/**
 * Choosing what goes into a block: the one place the sandbox's miner decides, used both to build real blocks
 * (`SandboxChain.selectTransactions`, `mine()`) and to predict the blocks after them (the scenario readout in
 * `recreate.ts`, the mempool table's effective rates). Sharing it keeps the predictions and the blocks in step.
 *
 * The rule is "ancestor package" selection, the way Bitcoin Core chose transactions before version 31 (2026):
 *
 *   - A waiting transaction is judged together with its waiting ancestors (the unconfirmed transactions it spends from,
 *     theirs, and so on): their total fee divided by their total size. That is its package rate. A low-paying parent with a
 *     high-paying child is worth taking for the child's sake ("child pays for parent").
 *   - The best package rate goes first, the whole package or none of it, parents before children.
 *   - Once some of a package's ancestors are in a block, they no longer count towards it: the rest is judged again.
 *   - A package that does not fit in the room left is skipped, and the miner keeps going with smaller ones. Its members
 *     may still go in on their own merits.
 *   - A package that would use up the block's signature operations is skipped in the same way. See `COINBASE_RESERVED_SIGOPS`.
 *   - Ties go to the one that arrived first, then by id, so the same mempool always gives the same block.
 *
 * Bitcoin Core 31 groups connected transactions into clusters and orders each cluster in "chunks" instead. For a parent
 * and its children the two usually agree; they can differ when several children together would pay for one parent.
 */
import { MAX_BLOCK_SIGOPS_COST } from "@playground/engine";

/** Weight kept free in every block for the coinbase transaction. A block's payments get `blockMaxWeight` minus this. */
export const COINBASE_RESERVED_WEIGHT = 8_000;

/**
 * Signature operation cost kept free in every block for the coinbase's outputs, as in Bitcoin Core. Also as in Core, a
 * block's payments must stay below (not at) what is left. No wallet here pays a miner to a script that costs more than
 * this; `mine()` with one that does could build a block the chain refuses.
 */
export const COINBASE_RESERVED_SIGOPS = 400;

/** What the planner needs to know about a waiting transaction. `MempoolEntry` has all of it. */
export interface Candidate {
  txid: string;
  /** Satoshis. A number is allowed for a pretend transaction priced at a fractional fee. */
  fee: bigint | number;
  vsize: number;
  weight: number;
  /** Signature operation cost. See `transactionSigopCost` in the engine. */
  sigopCost: number;
  /** Waiting transactions it spends from. One that is not among the candidates (and not already placed) blocks it. */
  parents: readonly string[];
  /** When it arrived: the earlier one wins a tie. */
  time: number;
}

export interface Placement {
  /** Which block it goes in: 1 is the first planned. */
  block: number;
  /** The package rate it was taken at, in sat/vB: what decided when it is mined. */
  rate: number;
}

export interface BlockPlan {
  /** Each block's transactions, in the order they go in (parents before children). */
  blocks: string[][];
  /** Where each placed transaction went. */
  placed: Map<string, Placement>;
  /** Every candidate's package rate as things stand now (itself plus its waiting ancestors), before any block is planned. */
  packageRates: Map<string, number>;
}

interface Package {
  members: string[]; // parents first
  fee: number;
  vsize: number;
  weight: number;
  sigopCost: number;
  rate: number;
}

/**
 * Plans up to `blocks` blocks, each with room for `budget` weight units of transactions, and within the limit on signature
 * operations. Stops early once `stopAt` is placed, or when nothing more can be placed.
 */
export function planBlocks(candidates: Iterable<Candidate>, budget: number, options: { blocks?: number; stopAt?: string } = {}): BlockPlan {
  const limit = options.blocks ?? 1;
  const byId = new Map<string, Candidate>();
  for (const c of candidates) byId.set(c.txid, c);
  const children = new Map<string, string[]>();
  for (const c of byId.values()) {
    for (const p of c.parents) {
      const list = children.get(p);
      if (list) list.push(c.txid);
      else children.set(p, [c.txid]);
    }
  }

  const placed = new Map<string, Placement>();
  const blocked = new Set<string>(); // waits for something that is not a candidate: can never be placed

  /** The transaction and its ancestors that are not placed yet, parents first; null if it is blocked. */
  const packageOf = (id: string): Package | null => {
    const members: string[] = [];
    const seen = new Set<string>();
    let ok = true;
    const visit = (t: string) => {
      if (seen.has(t) || placed.has(t)) return;
      seen.add(t);
      const c = byId.get(t);
      if (!c || blocked.has(t)) {
        ok = false;
        return;
      }
      for (const p of c.parents) visit(p);
      members.push(t);
    };
    visit(id);
    if (!ok) return null;
    let fee = 0;
    let vsize = 0;
    let weight = 0;
    let sigopCost = 0;
    for (const m of members) {
      const c = byId.get(m)!;
      fee += Number(c.fee);
      vsize += c.vsize;
      weight += c.weight;
      sigopCost += c.sigopCost;
    }
    return { members, fee, vsize, weight, sigopCost, rate: fee / vsize };
  };

  // The queue: best package rate first. A transaction's entry goes stale when one of its ancestors is placed; a fresh
  // entry is pushed then, and the stale one is skipped when it comes up.
  const heap = new Heap<{ id: string; pkg: Package; version: number }>((a, b) => better(a, b, byId));
  const version = new Map<string, number>();
  const push = (id: string): Package | null => {
    const pkg = packageOf(id);
    if (!pkg) {
      blocked.add(id);
      return null;
    }
    const v = (version.get(id) ?? 0) + 1;
    version.set(id, v);
    heap.push({ id, pkg, version: v });
    return pkg;
  };

  const packageRates = new Map<string, number>();
  for (const id of byId.keys()) {
    const pkg = push(id);
    if (pkg) packageRates.set(id, pkg.rate);
  }

  const blocks: string[][] = [];
  for (let n = 1; n <= limit && heap.size > 0; n++) {
    const block: string[] = [];
    const skipped: { id: string; pkg: Package; version: number }[] = [];
    let used = 0;
    let usedSigops = COINBASE_RESERVED_SIGOPS;
    while (heap.size > 0) {
      const item = heap.pop()!;
      if (placed.has(item.id) || version.get(item.id) !== item.version) continue;
      if (used + item.pkg.weight > budget || usedSigops + item.pkg.sigopCost >= MAX_BLOCK_SIGOPS_COST) {
        skipped.push(item);
        continue;
      }
      used += item.pkg.weight;
      usedSigops += item.pkg.sigopCost;
      const touched = new Set<string>();
      for (const m of item.pkg.members) {
        placed.set(m, { block: n, rate: item.pkg.rate });
        block.push(m);
      }
      // Whatever waits on what just went in is judged again without it.
      const stack = [...item.pkg.members];
      while (stack.length > 0) {
        for (const c of children.get(stack.pop()!) ?? []) {
          if (touched.has(c) || placed.has(c) || blocked.has(c)) continue;
          touched.add(c);
          stack.push(c);
        }
      }
      for (const c of touched) push(c);
    }
    blocks.push(block);
    // What did not fit waits for the next block, unless something placed since has made it stale.
    for (const s of skipped) if (!placed.has(s.id) && version.get(s.id) === s.version) heap.push(s);
    if (block.length === 0) break; // nothing left fits even an empty block
    if (options.stopAt !== undefined && placed.has(options.stopAt)) break;
  }
  return { blocks, placed, packageRates };
}

/** The candidates a chain's mempool offers, and the room its miner leaves for transactions. Structural, so this file needs no chain. */
export interface MinerView {
  readonly mempool: ReadonlyMap<string, Candidate>;
  readonly blockMaxWeight: number;
}

export interface Projection {
  /** The block it would be mined in if nothing changes (1 is the next), if within the blocks looked at. */
  block: number | null;
  /** Its place in the miner's order across those blocks (0 goes first), or null if further back. */
  order: number | null;
  /** Its effective rate: the package rate the miner would take it at, or, if it is further back than that, its package rate now. */
  rate: number;
}

/**
 * For every waiting transaction, when the chain's own miner would take it if nothing changes, and at what rate, looking
 * up to `limit` blocks ahead.
 */
export function projectMempool(chain: MinerView, limit = 500): Map<string, Projection> {
  const plan = planBlocks(chain.mempool.values(), chain.blockMaxWeight - COINBASE_RESERVED_WEIGHT, { blocks: limit });
  const order = new Map(plan.blocks.flat().map((id, n) => [id, n]));
  const out = new Map<string, Projection>();
  for (const id of chain.mempool.keys()) {
    const p = plan.placed.get(id);
    out.set(id, { block: p?.block ?? null, order: order.get(id) ?? null, rate: p?.rate ?? plan.packageRates.get(id) ?? Number(chain.mempool.get(id)!.fee) / chain.mempool.get(id)!.vsize });
  }
  return out;
}

/** Ranks two queue entries: higher package rate, then earlier arrival, then lower id. True if `a` goes first. */
function better(a: { id: string; pkg: Package }, b: { id: string; pkg: Package }, byId: Map<string, Candidate>): boolean {
  if (a.pkg.rate !== b.pkg.rate) return a.pkg.rate > b.pkg.rate;
  const ta = byId.get(a.id)!.time;
  const tb = byId.get(b.id)!.time;
  if (ta !== tb) return ta < tb;
  return a.id < b.id;
}

/** A binary heap: `first(a, b)` is true when `a` should come out before `b`. */
class Heap<T> {
  private readonly items: T[] = [];
  constructor(private readonly first: (a: T, b: T) => boolean) {}

  get size(): number {
    return this.items.length;
  }

  push(item: T): void {
    const a = this.items;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (!this.first(a[i]!, a[up]!)) break;
      [a[i], a[up]] = [a[up]!, a[i]!];
      i = up;
    }
  }

  pop(): T | undefined {
    const a = this.items;
    if (a.length === 0) return undefined;
    const top = a[0];
    const last = a.pop()!;
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let best = i;
        if (l < a.length && this.first(a[l]!, a[best]!)) best = l;
        if (r < a.length && this.first(a[r]!, a[best]!)) best = r;
        if (best === i) break;
        [a[i], a[best]] = [a[best]!, a[i]!];
        i = best;
      }
    }
    return top;
  }
}
