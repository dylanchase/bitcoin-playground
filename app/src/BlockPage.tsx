import { useEffect, useMemo, useState } from "react";
import { checkBlockDifficulty, fetchAndCheckBlock, forPage, type LoadedBlock, type StaleSummary } from "@playground/data";
import {
  bytesToHex,
  checkProofOfWork,
  difficulty,
  hexToBytes,
  parseBlockHeader,
  transactionSize,
  type BlockCheck,
  type BlockHeader,
  type Span,
} from "@playground/engine";
import type { BlockStats } from "@playground/data";
import { BLOCK_GLOSSARY, describeVersion, HEADER_SPAN_TEXT, STALE_TEXT } from "./content/block";
import { formatBig, formatBtc, formatBytes, formatPower, formatTime, shortHex, timeAgo } from "./format";
import { HashDisplay } from "./HashDisplay";
import { MerklePanel } from "./MerklePanel";
import type { ChainSource } from "@playground/data";
import { useLatestSignal } from "./useLatestSignal";
import type { ViewMode } from "./ViewToggle";

export interface BlockTarget {
  hash: string;
  /** Known when we got here by height, from the list, or by stepping to a neighbour. */
  height: number | null;
}

interface Props {
  source: ChainSource;
  powLimitBits?: number;
  target: BlockTarget;
  tip: number | null;
  /** Blocks that lost a race for their height, when the source keeps them (the sandbox). */
  stale?: StaleSummary[] | null;
  mode: ViewMode;
  onOpen: (target: { hash?: string; height?: number }) => void;
  onDecode: (txid: string) => void;
}

interface HeaderData {
  header: BlockHeader;
  spans: Span[];
  bytes: Uint8Array;
  stats: BlockStats;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sats = (n: bigint) => `${n.toLocaleString("en-US")} sat`;

export function BlockPage(props: Props) {
  const { source, powLimitBits, tip, stale, mode, onOpen, onDecode } = props;
  /** Set when this block is not on the chain the source follows. */
  const staleInfo = stale?.find((s) => s.hash === props.target.hash);
  // A stale block's height comes from the list when the block was reached by its hash.
  const target = staleInfo && props.target.height === null ? { ...props.target, height: staleInfo.height } : props.target;
  /** The next block on a stale block's own branch, if there is one. */
  const staleChild = staleInfo ? stale?.find((s) => s.header.prevBlockHash === target.hash) : undefined;
  const [data, setData] = useState<HeaderData | null>(null);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState<LoadedBlock | null>(null);
  /** Checks that need other blocks, run after the block itself is checked. null: not run (a test chain has no retargeting). */
  const [extra, setExtra] = useState<BlockCheck[]>([]);
  const [extraNote, setExtraNote] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState("");

  const verifySignal = useLatestSignal();

  useEffect(() => {
    const page = new AbortController();
    const chain = forPage(source, page.signal);
    // A check of the block shown before is no longer wanted.
    verifySignal();
    setVerifying(false);
    setData(null);
    setLoaded(null);
    setExtra([]);
    setExtraNote("");
    setError("");
    setVerifyError("");
    (async () => {
      try {
        const [hex, stats] = await Promise.all([chain.getBlockHeaderHex(target.hash), chain.getBlockStats(target.hash)]);
        const bytes = hexToBytes(hex.trim());
        const { header, spans } = parseBlockHeader(bytes);
        if (!page.signal.aborted) setData({ header, spans, bytes, stats });
      } catch (e) {
        if (!page.signal.aborted) setError(`Could not load that block: ${message(e)}`);
      }
    })();
    return () => page.abort();
  }, [target.hash, source]);

  async function verify() {
    setVerifying(true);
    setVerifyError("");
    const signal = verifySignal();
    const chain = forPage(source, signal);
    try {
      const result = await fetchAndCheckBlock(chain, target.hash, target.height ?? undefined, { powLimitBits });
      if (signal.aborted) return;
      setLoaded(result);
      if (powLimitBits === undefined) {
        // Proof of work shows the hash meets the header's own target. Is that the target the rules demand here?
        const height = target.height ?? result.analysis.coinbaseHeight;
        if (height === null || height === undefined) {
          setExtraNote("The difficulty was not checked: this block's height is not known.");
        } else {
          try {
            const check = await checkBlockDifficulty(chain, height, result.block.header);
            if (!signal.aborted) setExtra([check]);
          } catch (e) {
            if (!signal.aborted) setExtraNote(`The difficulty could not be checked: ${message(e)}`);
          }
        }
      }
    } catch (e) {
      if (!signal.aborted) setVerifyError(message(e));
    } finally {
      if (!signal.aborted) setVerifying(false);
    }
  }

  if (error) return <p className="error">{error}</p>;
  if (!data) return <p>Loading the block header…</p>;

  const { header, stats } = data;
  const pow = checkProofOfWork(header, powLimitBits);
  const diff = difficulty(header.bits);
  const hashMatches = pow.hash === target.hash;
  const confirmations = !staleInfo && target.height !== null && tip !== null ? tip - target.height + 1 : null;
  const first = header.prevBlockHash.replace(/0/g, "") === "";

  return (
    <div className="decoded">
      <div className="row">
        {!first && (
          <button onClick={() => onOpen({ hash: header.prevBlockHash, height: target.height !== null ? target.height - 1 : undefined })}>
            ◀ Previous block
          </button>
        )}
        {staleInfo
          ? staleChild && <button onClick={() => onOpen({ hash: staleChild.hash, height: staleChild.height })}>Next block ▶</button>
          : target.height !== null && tip !== null && target.height < tip && <button onClick={() => onOpen({ height: target.height! + 1 })}>Next block ▶</button>}
      </div>

      {staleInfo && (
        <div className="card stale-banner">
          <p>
            <strong>{STALE_TEXT.bannerTitle}</strong>
          </p>
          <p>
            {STALE_TEXT.banner(staleInfo.height)}{" "}
            {staleInfo.winner && (
              <button className="link" onClick={() => onOpen({ hash: staleInfo.winner!, height: staleInfo.height })}>
                {STALE_TEXT.openWinner}
              </button>
            )}
          </p>
          <p className="small">{staleInfo.checked === "full" ? STALE_TEXT.checkedFull : STALE_TEXT.checkedHeader}</p>
        </div>
      )}

      {!hashMatches && (
        <p className="error">
          The header the source sent hashes to {pow.hash}, not {target.hash}. Do not trust this block.
        </p>
      )}

      {mode === "beginner" && (
        <>
          <div className="card">
            <p className="big">
              {target.height !== null ? `Block ${target.height.toLocaleString("en-US")}` : "A block"}: {stats.txCount.toLocaleString("en-US")}{" "}
              transaction{stats.txCount === 1 ? "" : "s"}, {formatBytes(stats.size)}
            </p>
            <p>
              Mined at {formatTime(header.time)} ({timeAgo(header.time)}).
              {staleInfo && <> {STALE_TEXT.confirmations}</>}
              {confirmations !== null && (
                <>
                  {" "}
                  It has <strong>{confirmations.toLocaleString("en-US")}</strong> confirmation{confirmations === 1 ? "" : "s"}: that many
                  blocks, counting this one, are stacked on top of it, so rewriting it would mean redoing all of their work too.
                </>
              )}
            </p>
          </div>

          <h3>Proof of work</h3>
          <div className="card">
            <div className="small">This block's hash (its name):</div>
            <HashDisplay hash={pow.hash} />
            <p>
              It starts with <strong>{pow.leadingZeroBits} zero bits</strong>. The network only accepts a block whose hash is below a
              target, and every extra zero bit halves the chances of a guess working. Miners had to try about{" "}
              <strong>{formatPower(pow.expectedHashes)}</strong> hashes on average to find one this small. Checking it takes one hash.
            </p>
            <div className="small">The target it had to be below:</div>
            <HashDisplay hash={pow.target === null ? "invalid" : pow.target.toString(16).padStart(64, "0")} />
            <p className="verdict-line">
              {pow.ok ? <strong className="ok-text">✓ The hash is below the target.</strong> : <strong className="bad-text">✗ The hash is above the target: this is not a valid block.</strong>}
              {" "}Difficulty {formatBig(diff)}.
            </p>
          </div>

          <h3>Linked to the block before it</h3>
          <div className="card">
            <div className="small">The header contains the previous block's hash:</div>
            <HashDisplay hash={header.prevBlockHash} />
            <p>
              That is the chain. Change anything in an old block and its hash changes, which breaks the link in the next block, whose
              hash then changes too, and so on to the tip. Every block built on top makes the past harder to rewrite.
            </p>
          </div>

          <VerifyCard {...{ loaded, verifying, verifyError, verify, stats, onDecode, extra, extraNote, checkedDifficulty: powLimitBits === undefined }} />
          <Glossary />
        </>
      )}

      {mode === "detail" && (
        <>
          <dl>
            <dt>hash</dt>
            <dd><HashDisplay hash={pow.hash} /></dd>
            <dt>height</dt>
            <dd>
              {target.height !== null ? target.height.toLocaleString("en-US") : "unknown (you reached this block by its hash)"}
              {staleInfo && ` ${STALE_TEXT.detailHeight}`}
            </dd>
            <dt>version</dt>
            <dd>0x{(header.version >>> 0).toString(16).padStart(8, "0")}: {describeVersion(header.version)}</dd>
            <dt>previous block</dt>
            <dd><HashDisplay hash={header.prevBlockHash} /></dd>
            <dt>merkle root</dt>
            <dd><code title={header.merkleRoot}>{header.merkleRoot}</code></dd>
            <dt>time</dt>
            <dd>{header.time} ({formatTime(header.time)})</dd>
            <dt>bits</dt>
            <dd>0x{header.bits.toString(16).padStart(8, "0")}</dd>
            <dt>target</dt>
            <dd>{pow.target === null ? "invalid" : <HashDisplay hash={pow.target.toString(16).padStart(64, "0")} />}</dd>
            <dt>difficulty</dt>
            <dd>{diff.toLocaleString("en-US", { maximumFractionDigits: 2 })} ({formatBig(diff)})</dd>
            <dt>nonce</dt>
            <dd>{header.nonce.toLocaleString("en-US")}</dd>
            <dt>proof of work</dt>
            <dd>{pow.ok ? "✓ valid" : "✗ invalid"}: {pow.leadingZeroBits} leading zero bits, about {formatPower(pow.expectedHashes)} hashes expected per block</dd>
            <dt>transactions</dt>
            <dd>{stats.txCount.toLocaleString("en-US")}</dd>
            <dt>size</dt>
            <dd>{stats.size.toLocaleString("en-US")} bytes, {stats.weight.toLocaleString("en-US")} weight units ({Math.ceil(stats.weight / 4).toLocaleString("en-US")} virtual bytes)</dd>
            {loaded && (
              <>
                <dt>coinbase height (BIP34)</dt>
                <dd>{loaded.analysis.coinbaseHeight ?? "not stated"}</dd>
                <dt>subsidy</dt>
                <dd>{loaded.analysis.subsidy !== null ? `${formatBtc(loaded.analysis.subsidy)} BTC` : "unknown without the height"}</dd>
                <dt>coinbase pays out</dt>
                <dd>{formatBtc(loaded.analysis.coinbaseTotal)} BTC</dd>
                <dt>fees in the block</dt>
                <dd>{loaded.analysis.impliedFees !== null ? `${sats(loaded.analysis.impliedFees)}, deduced as coinbase total minus subsidy` : "unknown"}</dd>
                <dt>witness commitment</dt>
                <dd>
                  {loaded.analysis.witnessCommitment.present ? (
                    <code>{loaded.analysis.witnessCommitment.actual}</code>
                  ) : (
                    "none: no SegWit transactions"
                  )}
                </dd>
              </>
            )}
          </dl>
          <VerifyCard {...{ loaded, verifying, verifyError, verify, stats, onDecode, extra, extraNote, checkedDifficulty: powLimitBits === undefined }} />
        </>
      )}

      {mode === "raw" && <RawHeader data={data} />}
    </div>
  );
}

function Glossary() {
  return (
    <details className="glossary">
      <summary>What do these words mean?</summary>
      <dl>
        {BLOCK_GLOSSARY.map((g) => (
          <div key={g.term}>
            <dt>{g.term}</dt>
            <dd>{g.text}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

function VerifyCard(props: {
  loaded: LoadedBlock | null;
  verifying: boolean;
  verifyError: string;
  verify: () => void;
  stats: BlockStats;
  onDecode: (txid: string) => void;
  extra: BlockCheck[];
  extraNote: string;
  checkedDifficulty: boolean;
}) {
  const { loaded, verifying, verifyError, verify, stats, onDecode, extra, extraNote, checkedDifficulty } = props;
  const [shown, setShown] = useState(25);
  const sizes = useMemo(() => (loaded ? loaded.block.transactions.map((t) => transactionSize(t)) : []), [loaded]);

  if (!loaded) {
    return (
      <>
        <h3>Check it yourself</h3>
        <div className="card">
          <p>
            You do not have to take anyone's word for this block. Download all of it ({formatBytes(stats.size)}) and this page will
            recompute its merkle root from the transactions, check the proof of work, the coinbase and the SegWit commitment, right here
            in your browser.
          </p>
          <button onClick={verify} disabled={verifying}>
            {verifying ? "Downloading and checking…" : `Download and verify this block (${formatBytes(stats.size)})`}
          </button>
          {verifyError && <p className="error">{verifyError}</p>}
        </div>
      </>
    );
  }

  const { analysis, block } = loaded;
  return (
    <>
      <h3>Checked in your browser</h3>
      <div className={analysis.valid && extra.every((c) => c.ok) ? "verdict ok" : "verdict bad"}>
        {analysis.valid && extra.every((c) => c.ok) ? "✓ Every check passed." : "✗ Something does not add up."}
      </div>
      <ul className="checks">
        {[...analysis.checks, ...extra].map((c) => (
          <li key={c.name} className={c.ok ? "ok-text" : "bad-text"}>
            <strong>{c.ok ? "✓" : "✗"} {c.name}.</strong> <span className="check-detail">{c.detail}</span>
          </li>
        ))}
      </ul>
      <p className="small">
        Not checked here: that each transaction's signatures are valid and its inputs unspent (that needs every earlier block).
        {checkedDifficulty
          ? extraNote
            ? ` ${extraNote}`
            : ""
          : " This test chain has a fixed difficulty, so there is no difficulty rule to check."}
      </p>

      <h3>How the transactions add up to the merkle root</h3>
      <MerklePanel txids={analysis.txids} root={block.header.merkleRoot} onDecode={onDecode} />

      <h3>The {block.transactions.length.toLocaleString("en-US")} transactions</h3>
      <table className="spans">
        <thead>
          <tr>
            <th>#</th>
            <th>Transaction id</th>
            <th>In / out</th>
            <th>Size</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {block.transactions.slice(0, shown).map((t, i) => (
            <tr key={i}>
              <td className="num">{i}</td>
              <td><code title={analysis.txids[i]}>{shortHex(analysis.txids[i]!, 10)}</code>{i === 0 && " (coinbase)"}</td>
              <td>{t.inputs.length} / {t.outputs.length}</td>
              <td>{sizes[i]!.vsize.toLocaleString("en-US")} vB</td>
              <td><button onClick={() => onDecode(analysis.txids[i]!)}>Decode</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      {shown < block.transactions.length && (
        <button onClick={() => setShown(shown + 100)}>Show more ({block.transactions.length - shown} left)</button>
      )}
    </>
  );
}

const FIELD_COLORS = ["#4c78a8", "#f58518", "#54a24b", "#b279a2", "#e45756", "#72b7b2"];

function RawHeader({ data }: { data: HeaderData }) {
  const { header, spans, bytes } = data;
  const [active, setActive] = useState<number | null>(null);
  const [pinned, setPinned] = useState<number | null>(null);
  const shown = pinned ?? active;

  const valueOf = (s: Span): string => {
    switch (s.name) {
      case "version": return `0x${(header.version >>> 0).toString(16).padStart(8, "0")}`;
      case "prev_block": return header.prevBlockHash;
      case "merkle_root": return header.merkleRoot;
      case "time": return `${header.time}: ${formatTime(header.time)}`;
      case "bits": return `0x${header.bits.toString(16).padStart(8, "0")}`;
      default: return String(header.nonce);
    }
  };

  return (
    <>
      <p>
        All 80 bytes of the header. This is everything a miner hashes (twice, with SHA-256) to get the block's hash. Hover or tap a section
        to see what it is.
      </p>
      <div className="explain" aria-live="polite">
        {shown === null ? (
          <div>Hover over the bytes below.</div>
        ) : (
          <>
            <div className="phase-name">{HEADER_SPAN_TEXT[spans[shown]!.name]?.label}</div>
            <div><code className="inline">{valueOf(spans[shown]!)}</code></div>
            <div>{HEADER_SPAN_TEXT[spans[shown]!.name]?.text}</div>
          </>
        )}
      </div>
      <div className="hexbox" onMouseLeave={() => setActive(null)}>
        {spans.map((span, n) => (
          <span
            key={n}
            className={n === shown ? "bytes on" : "bytes"}
            style={{ background: FIELD_COLORS[n % FIELD_COLORS.length] }}
            tabIndex={0}
            role="button"
            aria-label={HEADER_SPAN_TEXT[span.name]?.label}
            onMouseEnter={() => setActive(n)}
            onFocus={() => setActive(n)}
            onClick={() => setPinned(pinned === n ? null : n)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") setPinned(pinned === n ? null : n);
            }}
          >
            {bytesToHex(bytes.slice(span.start, span.end))}
          </span>
        ))}
      </div>
      <table className="spans">
        <thead>
          <tr><th>Bytes</th><th>What it is</th><th>Value</th></tr>
        </thead>
        <tbody>
          {spans.map((span, n) => (
            <tr key={n} className={n === shown ? "on" : ""} onMouseEnter={() => setActive(n)} onMouseLeave={() => setActive(null)}>
              <td className="num">{span.start}–{span.end}</td>
              <td><span className="swatch" style={{ background: FIELD_COLORS[n % FIELD_COLORS.length] }} />{HEADER_SPAN_TEXT[span.name]?.label}</td>
              <td><code title={valueOf(span)}>{shortHex(valueOf(span), 14)}</code></td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
