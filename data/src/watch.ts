import { type FeeHistogram, type MempoolSummary, type QueuePosition, feeLevels, queuePosition } from "./feeMarket";
import { orNull, RateLimitedError } from "./apiClient";
import { type MempoolCache, createMempoolCache } from "./mempoolCache";

/** What the watcher needs from a source of live network data. mempool.space implements it (see mempoolSpaceFeeMarket.ts). */
export interface FeeMarketSource {
  getMempool(): Promise<MempoolSummary>;
  /** null if the network does not know the transaction (never seen, replaced or dropped). */
  getTransaction(txid: string): Promise<TxInfo | null>;
  /** Child-pays-for-parent: the fee rate that counts when parents and children are taken together, and how many there are. */
  getCpfp(txid: string): Promise<CpfpInfo | null>;
  /** When the network first saw the transaction, in unix seconds. */
  getFirstSeen(txid: string): Promise<number | null>;
  /** The transaction that replaced this one, if it was replaced. */
  getReplacement(txid: string): Promise<string | null>;
  getTipHeight(): Promise<number>;
}

export interface CpfpInfo {
  /** null when the network does not give one. */
  effectiveRate: number | null;
  /** Unconfirmed transactions it spends from, and that spend from it. */
  ancestors: number;
  descendants: number;
}

/** A payment's unconfirmed parents and children. null: the network knows of none. "failed": it could not be asked. */
export type Relatives = { ancestors: number; descendants: number } | null | "failed";

/** A payment's relatives and the rate they give it. A failed lookup is reported, not hidden; being rate limited throws. */
export async function lookUpRelatives(source: FeeMarketSource, txid: string): Promise<{ effectiveRate: number | null; relatives: Relatives }> {
  try {
    const cpfp = await source.getCpfp(txid);
    return { effectiveRate: cpfp?.effectiveRate ?? null, relatives: cpfp && { ancestors: cpfp.ancestors, descendants: cpfp.descendants } };
  } catch (e) {
    if (e instanceof RateLimitedError) throw e;
    return { effectiveRate: null, relatives: "failed" };
  }
}

export interface TxInfo {
  txid: string;
  fee: number;
  weight: number;
  /** Virtual size: weight / 4. */
  vsize: number;
  status: { confirmed: false } | { confirmed: true; height: number; hash: string; time: number };
}

/** Stop counting confirmations here: past six, a payment is as settled as it needs to be for this page. */
export const CONFIRMATIONS_SHOWN = 6;

export type WatchState =
  | { kind: "checking" }
  | { kind: "invalid"; reason: string }
  | {
      kind: "pending";
      info: TxInfo;
      /** The payment's own fee rate. */
      feeRate: number;
      /** The rate that counts, with unconfirmed parents and children taken into account. */
      effectiveRate: number;
      /** How many unconfirmed parents and children it has, or null if that could not be found out. */
      relatives: Relatives;
      position: QueuePosition;
      /** The lowest fee rate that would put a payment in the next block right now. */
      nextBlockRate: number;
      firstSeen: number | null;
      updatedAt: number;
    }
  | { kind: "confirmed"; info: TxInfo; height: number; hash: string; time: number; confirmations: number; updatedAt: number }
  | { kind: "missing"; replacedBy: string | null; updatedAt: number }
  | { kind: "error"; message: string; updatedAt: number };

export function checkTxid(input: string): string | null {
  const txid = input.trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(txid) ? txid : null;
}

interface Observe {
  source: FeeMarketSource;
  histogram: () => Promise<FeeHistogram>;
  now: () => number;
  previous?: WatchState;
}

/** One look at the network: where is this transaction now? */
export async function observeTransaction(txid: string, deps: Observe): Promise<WatchState> {
  const { source, now } = deps;
  const info = await source.getTransaction(txid);
  if (info === null) {
    // Not knowing the replacement is not worth failing for; the main message stands.
    const r = await orNull(source.getReplacement(txid));
    const replacedBy = r && r !== txid ? r : null;
    return { kind: "missing", replacedBy, updatedAt: now() };
  }
  if (info.status.confirmed) {
    const tip = await source.getTipHeight();
    const { height, hash, time } = info.status;
    return { kind: "confirmed", info, height, hash, time, confirmations: Math.max(1, tip - height + 1), updatedAt: now() };
  }
  const feeRate = info.fee / info.vsize;
  const [cpfp, histogram] = await Promise.all([lookUpRelatives(source, txid), deps.histogram()]);
  const effectiveRate = cpfp.effectiveRate ?? feeRate;
  const { relatives } = cpfp;
  const firstSeen = deps.previous?.kind === "pending" ? deps.previous.firstSeen : await orNull(source.getFirstSeen(txid));
  return { kind: "pending", info, feeRate, effectiveRate, relatives, position: queuePosition(histogram, effectiveRate), nextBlockRate: feeLevels(histogram, [1])[0]!.rate, firstSeen, updatedAt: now() };
}

export interface WatchOptions {
  /** How often to look while the payment is waiting. Default 30 seconds: gentle on the public API. */
  intervalMs?: number;
  /** How often to look while counting confirmations. Default 60 seconds. */
  confirmedIntervalMs?: number;
  /** The shared mempool snapshot, so a page showing both the fee table and a watch uses one. Default: a private one that is reused for 60 seconds. */
  mempool?: MempoolCache;
  /** Start paused (the tab is hidden). */
  hidden?: boolean;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface Watch {
  stop(): void;
  /** Look now, instead of waiting for the next scheduled look. */
  refresh(): void;
  /** Pause while the tab is hidden, and look again as soon as it is visible. */
  setHidden(hidden: boolean): void;
}

/**
 * Watches one transaction: looks at the network now and then at a slow pace, reports each state, pauses while hidden, and
 * stops when it has nothing more to learn (six confirmations) or when stopped.
 */
export function watchTransaction(source: FeeMarketSource, input: string, onState: (state: WatchState) => void, options: WatchOptions = {}): Watch {
  const now = options.now ?? Date.now;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const interval = options.intervalMs ?? 30_000;
  const confirmedInterval = options.confirmedIntervalMs ?? 60_000;

  const txid = checkTxid(input);
  if (txid === null) {
    onState({ kind: "invalid", reason: "A transaction id is 64 characters, using only 0-9 and a-f." });
    return { stop() {}, refresh() {}, setHidden() {} };
  }

  let stopped = false;
  let hidden = options.hidden ?? false;
  let running = false;
  let timer: unknown = null;
  let state: WatchState = { kind: "checking" };
  /** Nothing more to learn: stop looking, and ignore refresh and unhiding. */
  let settled = false;
  const mempool = options.mempool ?? createMempoolCache(source, 60_000, now);

  onState(state);

  const histogram = async () => (await mempool.get()).histogram;

  const cancel = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };

  const schedule = () => {
    cancel();
    if (state.kind === "confirmed" && state.confirmations >= CONFIRMATIONS_SHOWN) settled = true;
    if (stopped || hidden || settled) return;
    timer = setTimer(() => void look(), state.kind === "confirmed" ? confirmedInterval : interval);
  };

  const look = async () => {
    cancel();
    if (stopped || settled || running) return;
    running = true;
    try {
      state = await observeTransaction(txid, { source, histogram, now, previous: state });
    } catch (e) {
      state = { kind: "error", message: e instanceof Error ? e.message : String(e), updatedAt: now() };
    } finally {
      running = false;
    }
    if (stopped) return;
    onState(state);
    schedule();
  };

  if (!hidden) void look();

  return {
    stop() {
      stopped = true;
      cancel();
    },
    refresh() {
      void look();
    },
    setHidden(h) {
      hidden = h;
      if (h) cancel();
      else void look();
    },
  };
}
