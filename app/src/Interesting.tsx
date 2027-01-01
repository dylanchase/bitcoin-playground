import { useEffect, useState, useSyncExternalStore } from "react";
import {
  DEFAULT_BLOCKS,
  LOOKUP_BUDGET,
  MAX_BLOCKS,
  createBudget,
  createMempoolSpaceInteresting,
  createScanCache,
  lookUpHighFees,
  lookUpOldCoins,
  scanRecentBlocks,
  summarizeReplacement,
  RateLimitedError,
  type AgeLookup,
  type FeeLookup,
  type HighFee,
  type ReplacementSummary,
  type ReplacementVersion,
} from "@playground/data";
import { mergeCounts, type BlockScan, type Finding, type ScriptOddity } from "@playground/engine";
import {
  CATEGORIES,
  FEES_HOW,
  FULL_RBF_NOTE,
  FULL_RBF_TRY,
  HEURISTIC_NOTE,
  INTERESTING_INTRO,
  ODDITY_GROUPS,
  REPLACED_SOURCE,
  btc,
  countsLines,
  feesChecked,
  findingLine,
  highFeeLine,
  limitsNote,
  oldCoinLine,
  oldCoinsChecked,
  replacementLine,
  replacementNotes,
  satPerVb,
  sats,
  NOT_CHECKED,
  repeatedText,
  STOPPED_EARLY,
  WAITING,
  WAITING_FOR_FEES,
  type CategoryText,
} from "./content/interesting";
import { apiWaitedNote } from "./content/api";
import { formatTime, shortHex, timeAgo } from "./format";
import { api } from "./source";

/** How many entries a category shows before "Show all". */
const LIST_LIMIT = 10;
/** Choices for how many recent blocks to scan. */
const BLOCK_CHOICES = [3, DEFAULT_BLOCKS, MAX_BLOCKS];

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ------------------------------------------------------------------ one shared run, outside React

/** Everything one refresh found. Lives outside the component, so switching tabs neither loses it nor starts it again. */
interface Run {
  count: number;
  running: boolean;
  phase: string;
  scans: BlockScan[];
  fees: FeeLookup | null;
  ages: AgeLookup | null;
  replacements: ReplacementSummary[] | null;
  replacementsError: string;
  error: string;
  budgetUsed: number;
  notes: string[];
  finishedAt: number | null;
}

let run: Run | null = null;
let generation = 0;
const listeners = new Set<() => void>();
const publish = (next: Run) => {
  run = next;
  listeners.forEach((l) => l());
};
const update = (gen: number, change: Partial<Run>) => {
  if (gen === generation && run) publish({ ...run, ...change });
};

const scanCache = createScanCache();
const feeCache = new Map<string, HighFee[]>();
const heightCache = new Map<string, number | null>();
/** The scan gives way to the pages: it keeps running after you leave this one, and downloads whole blocks. */
const scanApi = createMempoolSpaceInteresting(api.with({ priority: "background" }));
// A pause holds up the scan whichever page caused it, so note each one while it runs.
api.subscribe(() => {
  const wait = api.getWait();
  if (wait && run?.running) publish({ ...run, notes: [...run.notes, apiWaitedNote(wait.seconds)] });
});

async function start(count: number) {
  const gen = ++generation;
  publish({ count, running: true, phase: "Loading recent replacements…", scans: [], fees: null, ages: null, replacements: null, replacementsError: "", error: "", budgetUsed: 0, notes: [], finishedAt: null });
  // One request at a time, in this order: replacements, blocks, then the budgeted lookups.
  try {
    const trees = await scanApi.getReplacements();
    update(gen, { replacements: trees.map(summarizeReplacement) });
  } catch (e) {
    update(gen, { replacementsError: message(e) });
    if (e instanceof RateLimitedError) return update(gen, { running: false, phase: "", error: message(e), finishedAt: Date.now() });
  }
  try {
    update(gen, { phase: `Downloading the newest block (1 of ${count})…` });
    const scans: BlockScan[] = [];
    await scanRecentBlocks(scanApi, {
      count,
      cache: scanCache,
      cancelled: () => gen !== generation,
      onBlock: (scan) => {
        scans.push(scan);
        update(gen, { scans: [...scans], phase: scans.length < count ? `Downloading block ${(scan.height ?? 0) - 1} (${scans.length + 1} of ${count})…` : "Looking up fees…" });
      },
    });
    if (gen !== generation) return;
    const budget = createBudget(LOOKUP_BUDGET);
    const fees = await lookUpHighFees(scanApi, scans, budget, feeCache);
    update(gen, { fees, budgetUsed: budget.used, phase: "Looking up how old the big movers' coins are…" });
    const ages = await lookUpOldCoins(scanApi, scans, budget, heightCache);
    update(gen, { ages, budgetUsed: budget.used, running: false, phase: "", finishedAt: Date.now() });
  } catch (e) {
    update(gen, { running: false, phase: "", error: message(e), finishedAt: Date.now() });
  }
}

function useRun(): Run | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => run,
  );
}

// ------------------------------------------------------------------ the page

interface Actions {
  onDecode: (txid: string) => void;
  onStepThrough: (txid: string, input: number) => void;
  onOpenBlock: (hash: string, height: number) => void;
}

export function Interesting({ onOpenExperiments, ...actions }: Actions & { onOpenExperiments: (id?: string) => void }) {
  const current = useRun();
  // The first visit starts a scan; later visits show the last one until Refresh is pressed.
  useEffect(() => {
    if (run === null) void start(DEFAULT_BLOCKS);
  }, []);
  const r = current;

  const located = (r?.scans ?? []).flatMap((scan) => scan.findings.map((f) => ({ f, scan })));
  const of = (kind: Finding["kind"]) => located.filter((x) => x.f.kind === kind).sort((a, b) => b.f.score - a.f.score);
  const counts = mergeCounts((r?.scans ?? []).map((s) => s.counts));
  const countLine = (group: string) => countsLines(counts).find((l) => l.group === group)?.text;
  // Waiting while blocks are still coming; done once all arrived; stopped if the run ended without them (an error).
  const progress: Progress = !r ? "waiting" : r.scans.length === r.count ? "done" : r.running ? "waiting" : "stopped";
  const stopped = !!r && !r.running;

  return (
    <section>
      <h2>Interesting transactions</h2>
      <p>{INTERESTING_INTRO}</p>
      <p className="small">{HEURISTIC_NOTE}</p>

      <div className="row" role="group" aria-label="How many blocks to scan">
        <span>Scan the last</span>
        {BLOCK_CHOICES.map((c) => (
          <button key={c} aria-pressed={r?.count === c} disabled={r?.running} onClick={() => void start(c)}>
            {c} blocks
          </button>
        ))}
        <button disabled={r?.running} onClick={() => void start(r?.count ?? DEFAULT_BLOCKS)}>
          Refresh
        </button>
      </div>
      {r && <Status run={r} />}

      <Category text={CATEGORIES["big-mover"]} items={of("big-mover")} progress={progress} actions={actions} />
      <Category text={CATEGORIES["many-outputs"]} items={of("many-outputs")} progress={progress} actions={actions} />
      <Category text={CATEGORIES["many-inputs"]} items={of("many-inputs")} progress={progress} actions={actions} />
      <Category text={CATEGORIES.message} items={of("message")} progress={progress} actions={actions} note={r?.scans.length ? countLine("message") : undefined} />
      <Scripts items={of("script")} progress={progress} actions={actions} countLine={(g) => (r?.scans.length ? countLine(g) : undefined)} />
      <Fees fees={r?.fees ?? null} stopped={stopped} scans={r?.scans ?? []} actions={actions} />
      <OldCoins ages={r?.ages ?? null} stopped={stopped} scans={r?.scans ?? []} actions={actions} />
      <Replacements list={r?.replacements ?? null} error={r?.replacementsError ?? ""} onDecode={actions.onDecode} onOpenExperiments={onOpenExperiments} />
    </section>
  );
}

function Status({ run: r }: { run: Run }) {
  const heights = r.scans.map((s) => s.height ?? 0);
  const txs = r.scans.reduce((n, s) => n + s.counts.transactions, 0);
  return (
    <div className="small">
      {r.scans.length > 0 && (
        <p>
          {r.scans.length === 1 ? `Block ${heights[0]!.toLocaleString("en-US")}` : `Blocks ${Math.min(...heights).toLocaleString("en-US")} to ${Math.max(...heights).toLocaleString("en-US")}`}
          : {txs.toLocaleString("en-US")} transactions{r.scans[0] ? `, the newest mined ${timeAgo(r.scans[0].time)}` : ""}.{" "}
          {r.finishedAt && !r.running && `Checked ${timeAgo(r.finishedAt / 1000)}.`}
        </p>
      )}
      {r.running && <p>{r.phase}</p>}
      <p>
        {limitsNote(r.count)} {r.budgetUsed > 0 && `This time: ${r.budgetUsed} of ${LOOKUP_BUDGET}.`}
      </p>
      {r.notes.map((n, i) => (
        <p key={i}>{n}</p>
      ))}
      {r.error && <p className="error">Could not finish: {r.error}</p>}
    </div>
  );
}

// ------------------------------------------------------------------ lists

type Progress = "waiting" | "done" | "stopped";

/** What an empty list says: still loading, truly empty, or not known because the run stopped early. */
const emptyText = (progress: Progress, empty: string) => (progress === "waiting" ? WAITING : progress === "stopped" ? STOPPED_EARLY : empty);

interface Located {
  f: Finding;
  scan: BlockScan;
}

/** Unique per finding: one transaction can carry several OP_RETURN outputs, or several kinds of oddity. */
const findingKey = (f: Finding) => `${f.txid}-${f.kind}-${f.kind === "message" ? f.output : f.kind === "script" ? JSON.stringify(f.oddity) : ""}`;

/** The input a "Step through" button should open, for the findings where one applies. */
function stepInput(f: Finding): number | null {
  if (f.kind !== "script") return null;
  const o: ScriptOddity = f.oddity;
  return "input" in o ? o.input : null;
}

function TxCard({ txid, height, hash, line, input, actions, children }: { txid: string; height: number | null; hash: string; line: string; input?: number | null; actions: Actions; children?: React.ReactNode }) {
  return (
    <div className="card finding">
      <div className="finding-head">
        <code title={txid}>{shortHex(txid)}</code>
        {height !== null && (
          <button className="link" onClick={() => actions.onOpenBlock(hash, height)}>
            block {height.toLocaleString("en-US")}
          </button>
        )}
      </div>
      <p className="finding-line">{line}</p>
      {children}
      <div className="row">
        <button onClick={() => actions.onDecode(txid)}>Decode it</button>
        {input !== null && input !== undefined && <button onClick={() => actions.onStepThrough(txid, input)}>Step through input {input}</button>}
      </div>
    </div>
  );
}

/** Messages with the same text become one entry (the first), with a count: "SATFLOW" appears dozens of times a block. */
function groupRepeats(items: Located[]): (Located & { repeats: number })[] {
  const out: (Located & { repeats: number })[] = [];
  const byText = new Map<string, Located & { repeats: number }>();
  for (const x of items) {
    const text = x.f.kind === "message" ? x.f.message.text : null;
    const seen = text !== null ? byText.get(text) : undefined;
    if (seen) seen.repeats++;
    else {
      const entry = { ...x, repeats: 1 };
      if (text !== null) byText.set(text, entry);
      out.push(entry);
    }
  }
  return out;
}

function List({ items: raw, actions }: { items: Located[]; actions: Actions }) {
  const [all, setAll] = useState(false);
  const items = groupRepeats(raw);
  const shown = all ? items : items.slice(0, LIST_LIMIT);
  return (
    <>
      {shown.map(({ f, scan, repeats }) => (
        <TxCard key={findingKey(f)} txid={f.txid} height={scan.height} hash={scan.hash} line={findingLine(f)} input={stepInput(f)} actions={actions}>
          {repeats > 1 && <p className="small">{repeatedText(repeats)}</p>}
        </TxCard>
      ))}
      {items.length > LIST_LIMIT && (
        <button className="link" onClick={() => setAll(!all)}>
          {all ? `Show the top ${LIST_LIMIT} only` : `Show all ${items.length}`}
        </button>
      )}
    </>
  );
}

function Category({ text, items, progress, actions, note }: { text: CategoryText; items: Located[]; progress: Progress; actions: Actions; note?: string }) {
  // Identical messages are shown once, so count them once too.
  const distinct = groupRepeats(items).length;
  return (
    <>
      <h3>
        {text.title} {items.length > 0 && <small>({distinct})</small>}
      </h3>
      <p className="small">{text.blurb}</p>
      {note && <p className="small">{note}</p>}
      {progress === "stopped" && items.length > 0 && <p className="small">{STOPPED_EARLY}</p>}
      {items.length > 0 ? <List items={items} actions={actions} /> : <p className="small">{emptyText(progress, text.empty)}</p>}
    </>
  );
}

function Scripts({ items, progress, actions, countLine }: { items: Located[]; progress: Progress; actions: Actions; countLine: (group: string) => string | undefined }) {
  const done = progress !== "waiting";
  const kindOf = (x: Located) => (x.f.kind === "script" ? x.f.oddity.kind : null);
  return (
    <>
      <h3>
        {CATEGORIES.script.title} {items.length > 0 && <small>({items.length})</small>}
      </h3>
      <p className="small">{CATEGORIES.script.blurb}</p>
      {items.length === 0 && <p className="small">{emptyText(progress, CATEGORIES.script.empty)}</p>}
      {progress === "stopped" && items.length > 0 && <p className="small">{STOPPED_EARLY}</p>}
      {ODDITY_GROUPS.map((g) => {
        const group = items.filter((x) => g.kinds.includes(kindOf(x)!));
        const counted = g.counts ? countLine(g.counts) : undefined;
        if (!done && group.length === 0) return null;
        return (
          <details key={g.title} className="oddity-group" open={group.length > 0 && group.length <= 3}>
            <summary>
              {g.title} {g.kinds.length > 0 && <small>({group.length === 0 ? "none listed" : group.length})</small>}
            </summary>
            <p className="small">{g.blurb}</p>
            {counted && <p className="small">{counted}</p>}
            {group.length > 0 ? <List items={group} actions={actions} /> : g.kinds.length > 0 && <p className="small">None to list in these blocks.</p>}
          </details>
        );
      })}
    </>
  );
}

function Fees({ fees, stopped, scans, actions }: { fees: FeeLookup | null; stopped: boolean; scans: BlockScan[]; actions: Actions }) {
  const heightOf = (hash: string) => scans.find((s) => s.hash === hash)?.height ?? null;
  return (
    <>
      <h3>
        {CATEGORIES.fees.title} {fees && fees.found.length > 0 && <small>({fees.found.length})</small>}
      </h3>
      <p className="small">{CATEGORIES.fees.blurb}</p>
      <p className="small">
        {FEES_HOW} {fees && feesChecked(fees.checked, fees.skipped)}
      </p>
      {!fees && <p className="small">{stopped ? NOT_CHECKED : WAITING}</p>}
      {fees && fees.found.length === 0 && <p className="small">{CATEGORIES.fees.empty}</p>}
      {fees?.found.slice(0, LIST_LIMIT).map((h) => <TxCard key={h.txid} txid={h.txid} height={heightOf(h.blockHash)} hash={h.blockHash} line={highFeeLine(h)} actions={actions} />)}
    </>
  );
}

function OldCoins({ ages, stopped, scans, actions }: { ages: AgeLookup | null; stopped: boolean; scans: BlockScan[]; actions: Actions }) {
  const hashOf = (height: number) => scans.find((s) => s.height === height)?.hash ?? "";
  return (
    <>
      <h3>
        {CATEGORIES["old-coins"].title} {ages && ages.found.length > 0 && <small>({ages.found.length})</small>}
      </h3>
      <p className="small">{CATEGORIES["old-coins"].blurb}</p>
      {ages && <p className="small">{oldCoinsChecked(ages.checked, ages.candidates)}</p>}
      {!ages && <p className="small">{stopped ? NOT_CHECKED : WAITING_FOR_FEES}</p>}
      {ages && ages.found.length === 0 && <p className="small">{CATEGORIES["old-coins"].empty}</p>}
      {ages?.found.map((o) => <TxCard key={o.txid} txid={o.txid} height={o.height} hash={hashOf(o.height)} line={oldCoinLine(o)} actions={actions} />)}
    </>
  );
}

// ------------------------------------------------------------------ replacements

function Replacements({ list, error, onDecode, onOpenExperiments }: { list: ReplacementSummary[] | null; error: string; onDecode: (txid: string) => void; onOpenExperiments: (id?: string) => void }) {
  const [all, setAll] = useState(false);
  const shown = all ? (list ?? []) : (list ?? []).slice(0, LIST_LIMIT);
  return (
    <>
      <h3>
        {CATEGORIES.replaced.title} {list && list.length > 0 && <small>({list.length})</small>}
      </h3>
      <p className="small">{CATEGORIES.replaced.blurb}</p>
      <p className="small">{REPLACED_SOURCE}</p>
      {error && <p className="error">Could not load replacements: {error}</p>}
      {!list && !error && <p className="small">Loading…</p>}
      {list && list.length === 0 && <p className="small">{CATEGORIES.replaced.empty}</p>}
      {shown.map((s) => (
        <div className="card finding" key={s.latest.txid}>
          <p className="finding-line">
            <strong>{replacementLine(s)}</strong>
          </p>
          <table className="fee-table compare">
            <thead>
              <tr>
                <th />
                <th>Earlier version</th>
                <th>New version</th>
              </tr>
            </thead>
            <tbody>
              <VersionRow label="Transaction" get={(t) => <code title={t.txid}>{shortHex(t.txid)}</code>} s={s} />
              <VersionRow label="Fee" get={(t) => sats(t.fee)} s={s} />
              <VersionRow label="Fee rate" get={(t) => satPerVb(t.ownRate)} s={s} />
              {s.effectiveDiffers && <VersionRow label="Effective rate (mempool.space)" get={(t) => satPerVb(t.rate)} s={s} />}
              <VersionRow label="Size" get={(t) => `${t.vsize.toLocaleString("en-US")} vB`} s={s} />
              <VersionRow label="Sends" get={(t) => btc(t.value)} s={s} />
              <VersionRow label="First seen" get={(t) => formatTime(t.time)} s={s} />
            </tbody>
          </table>
          <ul className="small">
            {replacementNotes(s).map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
          {s.fullRbf && (
            <p className="small">
              {FULL_RBF_NOTE} <button className="link" onClick={() => onOpenExperiments("not-replaceable")}>{FULL_RBF_TRY}</button>
            </p>
          )}
          <div className="row">
            <button onClick={() => onDecode(s.latest.txid)}>Decode the new version</button>
            {s.previous.map((p) => (
              <button key={p.txid} onClick={() => onDecode(p.txid)}>
                Decode the earlier version
              </button>
            ))}
          </div>
        </div>
      ))}
      {list && list.length > LIST_LIMIT && (
        <button className="link" onClick={() => setAll(!all)}>
          {all ? `Show the first ${LIST_LIMIT} only` : `Show all ${list.length}`}
        </button>
      )}
    </>
  );
}

function VersionRow({ label, get, s }: { label: string; get: (t: ReplacementVersion) => React.ReactNode; s: ReplacementSummary }) {
  return (
    <tr>
      <th scope="row">{label}</th>
      <td>{s.previous.map((p, i) => <div key={i}>{get(p)}</div>)}</td>
      <td>{get(s.latest)}</td>
    </tr>
  );
}
