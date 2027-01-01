import { useEffect, useRef, useState } from "react";
import {
  CONFIRMATIONS_SHOWN,
  checkTxid,
  feeBands,
  feeLevels,
  marketMood,
  watchTransaction,
  type MempoolSummary,
  type WatchState,
} from "@playground/data";
import {
  BARS_HELP,
  aheadText,
  blockRange,
  expectText,
  FEE_GLOSSARY,
  FEE_MARKET_INTRO,
  formatRate,
  formatWait,
  levelText,
  moodDetail,
  moodHeadline,
  pendingText,
  EFFECTIVE_RATE_LINK,
  EXPERIMENT_LINKS,
  RAISE_FEE_HELP,
  RELATIVES_FAILED,
  SIX_CONFIRMATIONS,
  TRY_STUCK,
  WAIT_CAVEAT,
  WATCH_INTRO,
  WATCH_MISSING,
  watchFailed,
} from "./content/feeMarket";
import { formatBytes, formatTime, shortHex, timeAgo } from "./format";
import { marketFor, mempoolCache } from "./source";
import { RecreateButton, type PreparedScenario } from "./Recreate";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const REFRESH_MS = 60_000;

/** Is the tab on screen? Slow polling should not run in a background tab. */
function useVisible(): boolean {
  const [visible, setVisible] = useState(() => !document.hidden);
  useEffect(() => {
    const on = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return visible;
}

export function FeeMarket({
  request,
  onRequestHandled,
  onDecode,
  onOpenBlock,
  onOpenExperiments,
  onOpenScenario,
}: {
  /** Start watching this payment (from the Decode page). A new `n` means a new request. */
  request?: { txid: string; n: number } | null;
  /** Called once the request has been acted on, so it is not replayed when this page is opened again. */
  onRequestHandled?: () => void;
  onDecode: (txid: string) => void;
  onOpenBlock: (hash: string, height: number) => void;
  onOpenExperiments: (id?: string) => void;
  onOpenScenario: (p: PreparedScenario) => void;
}) {
  return (
    <section>
      <h2>Fee market</h2>
      <p>{FEE_MARKET_INTRO}</p>
      <WatchPanel request={request} onRequestHandled={onRequestHandled} onDecode={onDecode} onOpenBlock={onOpenBlock} onOpenExperiments={onOpenExperiments} onOpenScenario={onOpenScenario} />
      <FeeLevels onOpenExperiments={onOpenExperiments} />
      <details className="glossary">
        <summary>Words used on this page</summary>
        <dl>
          {FEE_GLOSSARY.map((g) => (
            <div key={g.term} style={{ display: "contents" }}>
              <dt>{g.term}</dt>
              <dd>{g.text}</dd>
            </div>
          ))}
        </dl>
      </details>
    </section>
  );
}

function ExperimentLink({ to, onOpen }: { to: { id: string; title: string }; onOpen: (id: string) => void }) {
  return (
    <button className="link" onClick={() => onOpen(to.id)}>
      {to.title}
    </button>
  );
}

// ------------------------------------------------------------------ what is waiting

function FeeLevels({ onOpenExperiments }: { onOpenExperiments: (id?: string) => void }) {
  const visible = useVisible();
  const [summary, setSummary] = useState<MempoolSummary | null>(null);
  const [error, setError] = useState("");

  async function load(force = false) {
    try {
      setSummary(await mempoolCache.get({ force }));
      setError("");
    } catch (e) {
      setError(`Could not load the mempool: ${message(e)}`);
    }
  }

  useEffect(() => {
    if (!visible) return;
    void load();
    const timer = setInterval(() => void load(true), REFRESH_MS);
    return () => clearInterval(timer);
  }, [visible]);

  const bands = summary ? feeBands(summary.histogram) : [];
  const widest = Math.max(1, ...bands.map((b) => b.vsize));
  const levels = summary ? feeLevels(summary.histogram) : [];
  const mood = summary ? marketMood(summary) : null;

  return (
    <>
      <h3>What is waiting</h3>
      {error && <p className="error">{error}</p>}
      {!summary && !error && <p>Loading the mempool…</p>}
      {summary && mood && (
        <>
          <div className={mood.level === "busy" ? "verdict bad" : mood.level === "moderate" ? "verdict unknown" : "verdict ok"}>
            <strong>{moodHeadline(mood)}</strong> {moodDetail(mood, summary.vsize)}
          </div>

          <h3>What a fee buys</h3>
          <table className="fee-table">
            <thead>
              <tr>
                <th>Mined after about, on average</th>
                <th>You need</th>
              </tr>
            </thead>
            <tbody>
              {levels.map((l) => (
                <tr key={l.blocks}>
                  <td>
                    about {formatWait(l.minutes)} <small>({l.blocks} block{l.blocks === 1 ? "" : "s"})</small>
                  </td>
                  <td>{levelText(l)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="small">{WAIT_CAVEAT}</p>
          <p className="small">
            {TRY_STUCK} <ExperimentLink to={EXPERIMENT_LINKS.stuck} onOpen={onOpenExperiments} />.
          </p>

          <h3>How much waits at each fee rate</h3>
          <p className="small">{BARS_HELP}</p>
          <div className="fee-bars" role="list" aria-label="Waiting payments by fee rate">
            {bands.map((b) => (
              <div className="fee-bar-row" role="listitem" key={b.from}>
                <span className="fee-bar-label">{b.to === null ? `${b.from}+` : `${b.from} to ${b.to}`}</span>
                <span className="fee-bar-track">
                  <span className="fee-bar" style={{ width: `${(b.vsize / widest) * 100}%` }} />
                </span>
                <span className="fee-bar-size">{b.vsize === 0 ? "none" : formatBytes(b.vsize)}</span>
                <span className="fee-bar-block">{b.vsize === 0 ? "" : blockRange(b.fromBlock, b.toBlock)}</span>
              </div>
            ))}
          </div>
          <p className="small">
            Fee rate in sat/vB. {summary.count.toLocaleString("en-US")} payments waiting. Updated {timeAgo((summary.fetchedAt ?? Date.now()) / 1000)}, then every minute while this page is open.{" "}
            <button onClick={() => void load(true)}>Refresh</button>
          </p>
        </>
      )}
    </>
  );
}

// ------------------------------------------------------------------ watching a payment

/** Watches a payment while the page is open and visible, and sets the tab title when it is confirmed. */
function useWatch(txid: string | null): { state: WatchState | null; refresh: () => void } {
  const [state, setState] = useState<WatchState | null>(null);
  const watchRef = useRef<ReturnType<typeof watchTransaction> | null>(null);

  useEffect(() => {
    setState(null);
    if (!txid) return;
    const page = new AbortController();
    const watch = watchTransaction(marketFor(page.signal), txid, setState, { hidden: document.hidden, mempool: mempoolCache });
    watchRef.current = watch;
    const onVisibility = () => watch.setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      watch.stop();
      page.abort();
      watchRef.current = null;
    };
  }, [txid]);

  const confirmed = state?.kind === "confirmed";
  useEffect(() => {
    if (!confirmed) return;
    const old = document.title;
    document.title = "✓ Confirmed · Bitcoin Playground";
    return () => {
      document.title = old;
    };
  }, [confirmed]);

  return { state, refresh: () => watchRef.current?.refresh() };
}

function WatchPanel({ request, onRequestHandled, onDecode, onOpenBlock, onOpenExperiments, onOpenScenario }: { request?: { txid: string; n: number } | null; onRequestHandled?: () => void; onDecode: (txid: string) => void; onOpenBlock: (hash: string, height: number) => void; onOpenExperiments: (id?: string) => void; onOpenScenario: (p: PreparedScenario) => void }) {
  const [text, setText] = useState("");
  const [txid, setTxid] = useState<string | null>(null);
  const [problem, setProblem] = useState("");
  const { state, refresh } = useWatch(txid);

  const start = (input: string) => {
    const id = checkTxid(input);
    if (!id) {
      setProblem("A transaction id is 64 characters, using only 0-9 and a-f.");
      return;
    }
    setProblem("");
    setText(id);
    setTxid(id);
  };

  useEffect(() => {
    if (request) {
      start(request.txid);
      onRequestHandled?.();
    }
  }, [request?.n]);

  return (
    <>
      <h3>Watch a payment</h3>
      <p>{WATCH_INTRO}</p>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (checkTxid(text) === txid) refresh();
          else start(text);
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="A transaction id" spellCheck={false} aria-label="Transaction id to watch" />
        <button type="submit">Watch</button>
        {txid && (
          <button
            type="button"
            onClick={() => {
              setTxid(null);
              setText("");
            }}
          >
            Stop
          </button>
        )}
      </form>
      {problem && <p className="error">{problem}</p>}
      {state && txid && <WatchStatus state={state} txid={txid} onRefresh={refresh} onDecode={onDecode} onOpenBlock={onOpenBlock} onOpenExperiments={onOpenExperiments} onOpenScenario={onOpenScenario} />}
    </>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function WatchStatus({ state, txid, onRefresh, onDecode, onOpenBlock, onOpenExperiments, onOpenScenario }: { state: WatchState; txid: string; onRefresh: () => void; onDecode: (txid: string) => void; onOpenBlock: (hash: string, height: number) => void; onOpenExperiments: (id?: string) => void; onOpenScenario: (p: PreparedScenario) => void }) {
  const updated = (t: number) => (
    <p className="small">
      Checked {timeAgo(t / 1000)}. It checks again by itself. <button onClick={onRefresh}>Check now</button>
    </p>
  );
  const decode = <button onClick={() => onDecode(txid)}>Decode this transaction</button>;

  if (state.kind === "checking") return <p>Looking for the payment…</p>;
  if (state.kind === "invalid") return <p className="error">{state.reason}</p>;
  if (state.kind === "error") return <p className="error">{watchFailed(state.message)}</p>;

  if (state.kind === "missing") {
    return (
      <div className="card">
        <p className="big">Not found</p>
        <p>{WATCH_MISSING}</p>
        {state.replacedBy && (
          <p>
            It <strong>was replaced</strong> by <code>{shortHex(state.replacedBy)}</code>. <button onClick={() => onDecode(state.replacedBy!)}>Decode the replacement</button>
          </p>
        )}
        {updated(state.updatedAt)}
      </div>
    );
  }

  if (state.kind === "confirmed") {
    const done = state.confirmations >= CONFIRMATIONS_SHOWN;
    return (
      <div className="card verdict ok">
        <p className="big">✓ Confirmed in block {state.height.toLocaleString("en-US")}</p>
        <dl className="observations">
          <Fact label="Confirmations">
            {done ? `${CONFIRMATIONS_SHOWN} or more` : state.confirmations}
          </Fact>
          <Fact label="Mined at">{formatTime(state.time)}</Fact>
          <Fact label="Block">
            <button onClick={() => onOpenBlock(state.hash, state.height)}>Open block {state.height.toLocaleString("en-US")}</button>
          </Fact>
          <Fact label="Fee paid">
            {state.info.fee.toLocaleString("en-US")} sat, {formatRate(state.info.fee / state.info.vsize)}
          </Fact>
        </dl>
        {done ? <p>{SIX_CONFIRMATIONS}</p> : <p className="small">Counting confirmations as new blocks arrive; it stops at {CONFIRMATIONS_SHOWN}.</p>}
        {decode}
        {!done && updated(state.updatedAt)}
      </div>
    );
  }

  const { info, feeRate, effectiveRate, relatives, position, firstSeen, nextBlockRate } = state;
  const helped = Math.abs(effectiveRate - feeRate) / feeRate > 0.01;
  return (
    <div className="card">
      <p className="big">Waiting to be mined</p>
      <p>
        <strong>{pendingText(position)}</strong> {expectText(position)}
      </p>
      <dl className="observations">
        <Fact label="Fee">
          {info.fee.toLocaleString("en-US")} sat for {info.vsize.toLocaleString("en-US", { maximumFractionDigits: 2 })} vB: {formatRate(feeRate)}
        </Fact>
        {helped && (
          <Fact label="Effective rate">
            {formatRate(effectiveRate)}, counting payments it is bundled with. This is the rate that decides.{" "}
            <button className="link" onClick={() => onOpenExperiments(EXPERIMENT_LINKS.rescue.id)}>{EFFECTIVE_RATE_LINK}</button>
          </Fact>
        )}
        <Fact label="Ahead of it">{aheadText(position)}</Fact>
        <Fact label="Next block needs">{position.lastBlock === 1 ? "It already pays enough." : `${formatRate(nextBlockRate)} or more, at the moment. It pays ${formatRate(effectiveRate)}.`}</Fact>
        {firstSeen && <Fact label="First seen">{timeAgo(firstSeen)}</Fact>}
      </dl>
      {relatives === "failed" && <p className="small">{RELATIVES_FAILED}</p>}
      <p className="small">{WAIT_CAVEAT}</p>
      {position.lastBlock > 1 && (
        <p className="small">
          {RAISE_FEE_HELP.before} <ExperimentLink to={EXPERIMENT_LINKS.stuck} onOpen={onOpenExperiments} /> {RAISE_FEE_HELP.and}{" "}
          <ExperimentLink to={EXPERIMENT_LINKS.rescue} onOpen={onOpenExperiments} />.
        </p>
      )}
      <RecreateButton known={{ txid, info, effectiveRate, relatives }} onOpen={onOpenScenario} />
      {decode}
      {updated(state.updatedAt)}
    </div>
  );
}

