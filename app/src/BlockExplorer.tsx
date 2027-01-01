import { useEffect, useState } from "react";
import { fetchRecentBlocks, fetchStaleBlocks, forPage, type BlockSummary, type StaleSummary } from "@playground/data";
import { blockHash, difficulty } from "@playground/engine";
import { BlockPage, type BlockTarget } from "./BlockPage";
import { STALE_TEXT } from "./content/block";
import { formatBig, formatBytes, timeAgo } from "./format";
import { HashDisplay } from "./HashDisplay";
import type { ChainSource } from "@playground/data";
import { source as publicSource } from "./source";
import { useLatestSignal } from "./useLatestSignal";
import { ViewToggle, type ViewMode } from "./ViewToggle";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function BlockExplorer({
  mode,
  setMode,
  onDecode,
  source = publicSource,
  powLimitBits,
  refreshKey,
  request,
  onRequestHandled,
}: {
  mode: ViewMode;
  setMode: (m: ViewMode) => void;
  onDecode: (txid: string) => void;
  /** Which chain to show. The public one by default; the sandbox passes its own. */
  source?: ChainSource;
  /** The easiest difficulty target this chain allows. Only a test chain needs to say. */
  powLimitBits?: number;
  /** Changes when the chain does, so the list reloads. */
  refreshKey?: number;
  /** Open this block (for example from the Fee market page). A new `n` means a new request. */
  request?: { hash: string; height: number; n: number } | null;
  /** Called once the request has been acted on, so it is not replayed when this page is opened again. */
  onRequestHandled?: () => void;
}) {
  const [recent, setRecent] = useState<BlockSummary[] | null>(null);
  /** Blocks that lost a race for their height. null when the source keeps no such list (the real chain's does not). */
  const [stale, setStale] = useState<StaleSummary[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [tip, setTip] = useState<number | null>(null);
  const [target, setTarget] = useState<BlockTarget | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const listSignal = useLatestSignal();
  const openSignal = useLatestSignal();

  /** Reloads the list without blanking it, for when the chain changed underneath. */
  async function refreshQuietly() {
    try {
      const [list, staleList] = await Promise.all([fetchRecentBlocks(source, 10), fetchStaleBlocks(source)]);
      setRecent(list);
      setStale(staleList);
      setTip(list[0]?.height ?? null);
    } catch {
      /* the next refresh will try again */
    }
  }

  async function refresh() {
    setError("");
    setRecent(null);
    setStale(null);
    setLoading(true);
    const signal = listSignal();
    try {
      const chain = forPage(source, signal);
      const [list, staleList] = await Promise.all([fetchRecentBlocks(chain, 10), fetchStaleBlocks(chain)]);
      if (signal.aborted) return;
      setRecent(list);
      setStale(staleList);
      setTip(list[0]?.height ?? null);
    } catch (e) {
      if (!signal.aborted) setError(`Could not load the latest blocks: ${message(e)}`);
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    setTarget(null);
    void refresh();
  }, [source]);

  useEffect(() => {
    if (refreshKey !== undefined) void refreshQuietly();
  }, [refreshKey]);

  useEffect(() => {
    if (request) {
      setTarget({ hash: request.hash, height: request.height });
      onRequestHandled?.();
    }
  }, [request?.n]);

  /** Opens a block by hash, or by height (which needs one lookup to find the hash). */
  async function open(t: { hash?: string; height?: number }) {
    setError("");
    const signal = openSignal();
    try {
      const hash = t.hash ?? (await forPage(source, signal).getBlockHash(t.height!));
      if (signal.aborted) return;
      setTarget({ hash: hash.trim(), height: t.height ?? null });
    } catch (e) {
      if (!signal.aborted) setError(`Could not find that block: ${message(e)}`);
    }
  }

  function backToList() {
    openSignal(); // a block still being looked up is no longer wanted
    setTarget(null);
  }

  async function submit(input: string) {
    const clean = input.trim().replace(/,/g, "");
    setBusy(true);
    try {
      if (/^\d+$/.test(clean)) await open({ height: Number(clean) });
      else if (/^[0-9a-fA-F]{64}$/.test(clean)) await open({ hash: clean.toLowerCase() });
      else setError("Enter a block height (like 840000) or a 64-character block hash.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h2>Blocks</h2>
      <p>
        The chain is a list of blocks, each one pointing to the one before it. Pick a recent block, or search for any block by its height
        or hash. Then choose how much detail you want.
      </p>

      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(text);
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="A block height, or a block hash" spellCheck={false} aria-label="Block height or hash" />
        <button type="submit" disabled={busy}>Open</button>
        <button type="button" onClick={() => void open({ height: 0 })}>{source === publicSource ? "The first block ever" : "The first block"}</button>
        {target && <button type="button" onClick={backToList}>Back to the list</button>}
      </form>
      {error && <p className="error">{error}</p>}

      {target ? (
        <>
          <ViewToggle mode={mode} onChange={setMode} />
          <BlockPage source={source} powLimitBits={powLimitBits} target={target} tip={tip} stale={stale} mode={mode} onOpen={(t) => void open(t)} onDecode={onDecode} />
        </>
      ) : (
        <>
          <div className="row">
            <h3 style={{ margin: 0 }}>Latest blocks</h3>
            <button onClick={() => void refresh()} disabled={loading}>Refresh</button>
          </div>
          {loading && <p>Loading the latest blocks…</p>}
          {recent?.map((b) => (
            <button key={b.hash} className="card block-row" onClick={() => void open({ hash: b.hash, height: b.height })}>
              <span className="block-height">
                #{b.height.toLocaleString("en-US")}
                {stale?.some((s) => s.height === b.height) && (
                  <span className="tag" title={STALE_TEXT.hadRivalHelp}>
                    {STALE_TEXT.hadRival}
                  </span>
                )}
              </span>
              <span className="block-meta">
                {timeAgo(b.header.time)} · {b.stats.txCount.toLocaleString("en-US")} transaction{b.stats.txCount === 1 ? "" : "s"} · {formatBytes(b.stats.size)} · difficulty {formatBig(difficulty(b.header.bits))}
              </span>
              <HashDisplay hash={blockHash(b.header)} />
            </button>
          ))}
          {stale && stale.length > 0 && (
            <>
              <h3>{STALE_TEXT.listTitle}</h3>
              <p className="small">{STALE_TEXT.listIntro}</p>
              {stale.map((s) => (
                <button key={s.hash} className="card block-row stale-row" onClick={() => void open({ hash: s.hash, height: s.height })}>
                  <span className="block-height">
                    <span className="tag tag-stale">{STALE_TEXT.tag}</span> {STALE_TEXT.competedFor(s.height)}
                  </span>
                  <span className="block-meta">
                    {timeAgo(s.header.time)} · {STALE_TEXT.rowMeta(s.stats.txCount, formatBytes(s.stats.size), s.winner)}
                  </span>
                  <HashDisplay hash={s.hash} />
                </button>
              ))}
            </>
          )}
        </>
      )}
    </section>
  );
}
