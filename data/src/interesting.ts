import { parseBlock, scanBlock, SPENDS_KEPT, type BlockScan, type Finding } from "@playground/engine";

/**
 * The "Interesting" tab's network side: download recent blocks and scan them (engine/src/interesting.ts), then spend a
 * small, fixed number of extra requests on what a block alone cannot tell: fees, and how old the spent coins were.
 * Requests are made one at a time. Every limit here is a named constant, chosen after looking at real data.
 */

/** Blocks scanned by default: about an hour. */
export const DEFAULT_BLOCKS = 6;
/** The most blocks one refresh may scan (each is a 1 to 2 MB download, which is not counted against the lookup budget). */
export const MAX_BLOCKS = 12;
/** Extra requests per refresh for fees and coin ages. */
export const LOOKUP_BUDGET = 40;

/** A fee this large is notable whatever the size: 0.005 BTC. */
export const HIGH_FEE_SATS = 500_000;
/**
 * A fee rate this high is notable. In 20 blocks of December 2026 the median rate was 0.16 to 3 sat/vB and the highest
 * in each block ranged from 6 to 1,093; five blocks had something at or above 300.
 */
export const HIGH_FEE_RATE = 300;
/** Five years of blocks, at 144 a day. */
export const OLD_COIN_BLOCKS = 262_800;
export const BLOCKS_PER_YEAR = 52_560;
/** Only big movers with this many inputs or fewer are checked for old coins, so that every input of one can be looked up. */
export const OLD_COIN_MAX_INPUTS = SPENDS_KEPT;
/** Transactions per page of GET /block/:hash/txs/:start. Only the first page of each block is checked for fees. */
export const FEE_PAGE_SIZE = 25;
/** How many scanned blocks to remember, by hash. */
export const SCAN_CACHE_SIZE = 24;

// ------------------------------------------------------------------ what the network gives us

/** One transaction from a page of a block's transactions (GET /block/:hash/txs/:start), which includes fees. */
export interface FeePageTx {
  txid: string;
  fee: number;
  weight: number;
  /** Total of the outputs, in satoshis. */
  outputValue: number;
}

export interface ReplacementTx {
  txid: string;
  fee: number;
  vsize: number;
  /** Total of the outputs, in satoshis. */
  value: number;
  /**
   * The rate mempool.space reports. It is often lower than fee / vsize (114 sats for 139.5 vB was reported as 0.18, not
   * 0.82), so it appears to be an effective rate that counts unconfirmed parents. Shown as such; never used for the sums.
   */
  rate: number;
  /** When it was first seen, unix seconds. Missing on some mined entries; the tree node's `time` is used then. */
  time?: number;
  /** Did it signal that it could be replaced? */
  rbf: boolean;
}

/** One entry of GET /v1/replacements: the newest version, and the version(s) it replaced, each possibly replacing older ones. */
export interface ReplacementTree {
  tx: ReplacementTx;
  time: number;
  /** For a replaced version: it was replaced although it never signalled that it could be. On the root: any in the tree was. */
  fullRbf: boolean;
  /** For a replaced version: seconds until it was replaced. */
  interval?: number;
  /** Present and true once the newest version is in a block. */
  mined?: boolean;
  replaces: ReplacementTree[];
}

/** What this tab needs from live network data. mempool.space implements it (mempoolSpaceInteresting.ts). */
export interface InterestingSource {
  getTipHeight(): Promise<number>;
  getBlockHash(height: number): Promise<string>;
  getBlockBytes(hash: string): Promise<Uint8Array>;
  /** 25 transactions of a block from position `start`, in block order (roughly highest fee rate first). */
  getBlockTxsPage(hash: string, start: number): Promise<FeePageTx[]>;
  /** The height of the block a transaction is in; null if it is unconfirmed or unknown. */
  getTxHeight(txid: string): Promise<number | null>;
  getReplacements(): Promise<ReplacementTree[]>;
}

// ------------------------------------------------------------------ the request budget

export interface Budget {
  readonly limit: number;
  readonly used: number;
  /** Spend one request if there is one left. */
  take(): boolean;
}

export function createBudget(limit = LOOKUP_BUDGET): Budget {
  let used = 0;
  return {
    limit,
    get used() {
      return used;
    },
    take() {
      if (used >= limit) return false;
      used++;
      return true;
    },
  };
}

// ------------------------------------------------------------------ blocks

/** Remembers recent scans by block hash: blocks never change, so a scan is good forever. */
export function createScanCache(size = SCAN_CACHE_SIZE) {
  const map = new Map<string, BlockScan>();
  return {
    get: (hash: string) => map.get(hash),
    set(scan: BlockScan) {
      map.delete(scan.hash);
      map.set(scan.hash, scan);
      while (map.size > size) map.delete(map.keys().next().value!);
    },
  };
}
export type ScanCache = ReturnType<typeof createScanCache>;

/**
 * Scans the newest `count` blocks, newest first, reporting each as it is done. A block already in the cache costs one
 * request (its hash); a new one costs two (hash and the block). The block's hash is recomputed from what arrived.
 */
export async function scanRecentBlocks(
  source: InterestingSource,
  options: {
    count?: number;
    cache?: ScanCache;
    onBlock?: (scan: BlockScan) => void;
    cancelled?: () => boolean;
    /** Lets the page draw between parsing a block and scanning it (each takes up to a few hundred ms). Default: a zero-delay timer. */
    yieldToPage?: () => Promise<void>;
  } = {},
): Promise<BlockScan[]> {
  const count = Math.max(1, Math.min(MAX_BLOCKS, options.count ?? DEFAULT_BLOCKS));
  const tip = await source.getTipHeight();
  const scans: BlockScan[] = [];
  for (let height = tip; height > tip - count && height >= 0; height--) {
    if (options.cancelled?.()) break;
    const hash = await source.getBlockHash(height);
    let scan = options.cache?.get(hash);
    if (!scan) {
      const pause = options.yieldToPage ?? (() => new Promise<void>((r) => setTimeout(r, 0)));
      const block = parseBlock(await source.getBlockBytes(hash));
      await pause();
      scan = scanBlock(block, height);
      await pause();
      if (scan.hash !== hash) throw new Error(`The block sent for height ${height} hashes to ${scan.hash}, not ${hash}.`);
      options.cache?.set(scan);
    }
    scans.push(scan);
    options.onBlock?.(scan);
  }
  return scans;
}

// ------------------------------------------------------------------ fees

export interface HighFee {
  txid: string;
  blockHash: string;
  height: number | null;
  fee: number;
  vsize: number;
  rate: number;
  outputValue: number;
  /** Which threshold it crossed: a large amount, a high rate, or both. */
  large: boolean;
  steep: boolean;
}

/** The transactions in one page of a block that paid a notably large fee or fee rate. The coinbase (fee 0) never does. */
export function highFeesIn(page: FeePageTx[], blockHash: string, height: number | null): HighFee[] {
  return page.flatMap((t) => {
    const vsize = t.weight / 4;
    const rate = vsize > 0 ? t.fee / vsize : 0;
    const large = t.fee >= HIGH_FEE_SATS;
    const steep = rate >= HIGH_FEE_RATE;
    return large || steep ? [{ txid: t.txid, blockHash, height, fee: t.fee, vsize, rate, outputValue: t.outputValue, large, steep }] : [];
  });
}

export interface FeeLookup {
  found: HighFee[];
  /** Blocks whose first page was checked. */
  checked: number;
  /** Blocks left unchecked because the budget ran out. */
  skipped: number;
}

/**
 * Looks at the first page (25 transactions) of each block. Miners put the best-paying transactions first, so a big overpayment
 * almost always lands there, but one hidden deeper in a block would be missed. One request per block, cached by hash.
 */
export async function lookUpHighFees(source: InterestingSource, scans: BlockScan[], budget: Budget, cache?: Map<string, HighFee[]>): Promise<FeeLookup> {
  const found: HighFee[] = [];
  let checked = 0;
  let skipped = 0;
  for (const scan of scans) {
    let fees = cache?.get(scan.hash);
    if (!fees) {
      if (!budget.take()) {
        skipped++;
        continue;
      }
      fees = highFeesIn(await source.getBlockTxsPage(scan.hash, 0), scan.hash, scan.height);
      cache?.set(scan.hash, fees);
    }
    checked++;
    found.push(...fees);
  }
  return { found: found.sort((a, b) => b.fee - a.fee), checked, skipped };
}

// ------------------------------------------------------------------ old coins

export interface OldCoin {
  txid: string;
  height: number;
  outputValue: bigint;
  /** The oldest transaction it spends from, and the block that one was in. */
  prevTxid: string;
  prevHeight: number;
  /** Blocks between the coins being created and being spent. */
  ageBlocks: number;
}

/** Blocks between a coin's creation and its spending. */
export const coinAge = (spendHeight: number, createdHeight: number) => spendHeight - createdHeight;
export const blocksToYears = (blocks: number) => blocks / BLOCKS_PER_YEAR;

export interface AgeLookup {
  found: OldCoin[];
  /** Big movers whose inputs were all looked up. */
  checked: number;
  /** Big movers that could have been checked. */
  candidates: number;
}

/** The big movers worth an age lookup, biggest first: those with few enough inputs to check every one. */
export function oldCoinCandidates(scans: BlockScan[]): (Extract<Finding, { kind: "big-mover" }> & { height: number })[] {
  return scans
    .flatMap((s) => (s.height === null ? [] : s.findings.flatMap((f) => (f.kind === "big-mover" && f.inputs <= OLD_COIN_MAX_INPUTS ? [{ ...f, height: s.height! }] : []))))
    .sort((a, b) => b.score - a.score);
}

/**
 * For the biggest movers, finds out when the coins they spend were created (GET /tx/:txid/status per earlier transaction,
 * cached). Stops when the budget runs out, and says how far it got.
 */
export async function lookUpOldCoins(source: InterestingSource, scans: BlockScan[], budget: Budget, heights: Map<string, number | null> = new Map()): Promise<AgeLookup> {
  const candidates = oldCoinCandidates(scans);
  const found: OldCoin[] = [];
  let checked = 0;
  for (const c of candidates) {
    const missing = c.spends.filter((t) => !heights.has(t));
    // Too many to finish within the budget: skip this one, but a later one may need fewer (or be cached already).
    if (missing.length > budget.limit - budget.used) continue;
    for (const t of missing) {
      budget.take();
      heights.set(t, await source.getTxHeight(t));
    }
    checked++;
    const known = c.spends.flatMap((t) => {
      const h = heights.get(t);
      return h === null || h === undefined ? [] : [{ t, h }];
    });
    if (known.length === 0) continue;
    const oldest = known.reduce((a, b) => (b.h < a.h ? b : a));
    const ageBlocks = coinAge(c.height, oldest.h);
    if (ageBlocks >= OLD_COIN_BLOCKS) found.push({ txid: c.txid, height: c.height, outputValue: c.outputValue, prevTxid: oldest.t, prevHeight: oldest.h, ageBlocks });
  }
  return { found: found.sort((a, b) => b.ageBlocks - a.ageBlocks), checked, candidates: candidates.length };
}

// ------------------------------------------------------------------ replacements

/** One version, with its own fee rate (fee / vsize) and a first-seen time that is always there. */
export interface ReplacementVersion extends ReplacementTx {
  time: number;
  ownRate: number;
}

export interface ReplacementSummary {
  latest: ReplacementVersion;
  /** The version(s) the latest directly replaced. */
  previous: ReplacementVersion[];
  /** The first version seen. */
  original: ReplacementVersion;
  /** How many versions in all, the latest included. */
  versions: number;
  /** Seconds between the previous version and the latest. */
  delaySeconds: number;
  /** Seconds between the first version and the latest. */
  totalSeconds: number;
  /** Fee of the latest minus the fees of what it replaced. */
  extraFee: number;
  /** The latest's own fee rate over the highest own rate it replaced. */
  rateFactor: number;
  /** mempool.space's reported rate differs from fee / vsize for some version (see ReplacementTx.rate). */
  effectiveDiffers: boolean;
  /** Change in the outputs' total from the previous version; null if it replaced more than one. */
  valueChange: number | null;
  /** The outputs went down by exactly the extra fee: the extra was taken from what was being sent (or the change). */
  feeFromOutputs: boolean;
  /** At least one version was replaced although it never signalled that it could be. */
  fullRbf: boolean;
  mined: boolean;
}

function version(node: ReplacementTree): ReplacementVersion {
  const t = node.tx;
  return { ...t, time: Math.round(t.time ?? node.time), ownRate: t.vsize > 0 ? t.fee / t.vsize : 0 };
}

function allVersions(tree: ReplacementTree): ReplacementVersion[] {
  return [version(tree), ...tree.replaces.flatMap(allVersions)];
}

export function summarizeReplacement(tree: ReplacementTree): ReplacementSummary {
  const latest = version(tree);
  const previous = tree.replaces.map(version);
  const versions = allVersions(tree);
  const original = versions.reduce((a, b) => (b.time < a.time ? b : a));
  const prevFee = previous.reduce((n, p) => n + p.fee, 0);
  const prevRate = Math.max(0, ...previous.map((p) => p.ownRate));
  const prevTime = Math.max(...previous.map((p) => p.time), original.time);
  const valueChange = previous.length === 1 ? latest.value - previous[0]!.value : null;
  const extraFee = latest.fee - prevFee;
  return {
    latest,
    previous,
    original,
    versions: versions.length,
    delaySeconds: Math.max(0, latest.time - prevTime),
    totalSeconds: Math.max(0, latest.time - original.time),
    extraFee,
    rateFactor: prevRate > 0 ? latest.ownRate / prevRate : Infinity,
    effectiveDiffers: versions.some((v) => v.ownRate > 0 && Math.abs(v.rate - v.ownRate) / v.ownRate > 0.01),
    valueChange,
    feeFromOutputs: valueChange !== null && extraFee !== 0 && valueChange === -extraFee,
    fullRbf: tree.fullRbf || tree.replaces.some((r) => r.fullRbf),
    mined: tree.mined === true,
  };
}
