import { useEffect, useState } from "react";
import { fetchRecentBlocks, type BlockSummary } from "@playground/data";
import { blockHash, difficulty } from "@playground/engine";
import { BlockPage, type BlockTarget } from "./BlockPage";
import { formatBig, formatBytes, timeAgo } from "./format";
import { HashDisplay } from "./HashDisplay";
import { source } from "./source";
import { ViewToggle, type ViewMode } from "./ViewToggle";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function BlockExplorer({ mode, setMode, onDecode }: { mode: ViewMode; setMode: (m: ViewMode) => void; onDecode: (txid: string) => void }) {
  const [recent, setRecent] = useState<BlockSummary[] | null>(null);
  const [tip, setTip] = useState<number | null>(null);
  const [target, setTarget] = useState<BlockTarget | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function refresh() {
    setError("");
    setRecent(null);
    try {
      const list = await fetchRecentBlocks(source, 10);
      setRecent(list);
      setTip(list[0]?.height ?? null);
    } catch (e) {
      setError(`Could not load the latest blocks: ${message(e)}`);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  /** Opens a block by hash, or by height (which needs one lookup to find the hash). */
  async function open(t: { hash?: string; height?: number }) {
    setError("");
    try {
      const hash = t.hash ?? (await source.getBlockHash(t.height!));
      setTarget({ hash: hash.trim(), height: t.height ?? null });
    } catch (e) {
      setError(`Could not find that block: ${message(e)}`);
    }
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
        <button type="button" onClick={() => void open({ height: 0 })}>The first block ever</button>
        {target && <button type="button" onClick={() => setTarget(null)}>Back to the list</button>}
      </form>
      {error && <p className="error">{error}</p>}

      {target ? (
        <>
          <ViewToggle mode={mode} onChange={setMode} />
          <BlockPage target={target} tip={tip} mode={mode} onOpen={(t) => void open(t)} onDecode={onDecode} />
        </>
      ) : (
        <>
          <div className="row">
            <h3 style={{ margin: 0 }}>Latest blocks</h3>
            <button onClick={() => void refresh()} disabled={recent === null}>Refresh</button>
          </div>
          {recent === null && !error && <p>Loading the latest blocks…</p>}
          {recent?.map((b) => (
            <button key={b.hash} className="card block-row" onClick={() => setTarget({ hash: b.hash, height: b.height })}>
              <span className="block-height">#{b.height.toLocaleString("en-US")}</span>
              <span className="block-meta">
                {timeAgo(b.header.time)} · {b.stats.txCount.toLocaleString("en-US")} transactions · {formatBytes(b.stats.size)} · difficulty {formatBig(difficulty(b.header.bits))}
              </span>
              <HashDisplay hash={blockHash(b.header)} />
            </button>
          ))}
        </>
      )}
    </section>
  );
}
