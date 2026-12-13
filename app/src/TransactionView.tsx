import { useMemo, useState } from "react";
import {
  bytesToHex,
  classifyScript,
  feeRate,
  hasWitness,
  isCoinbase,
  scriptToAddress,
  scriptToAsm,
  transactionFee,
  transactionSize,
  txid,
  wtxid,
  type PrevOutput,
  type Span,
  type Transaction,
} from "@playground/engine";
import { GLOSSARY, SCRIPT_TYPES, describeLockTime, describeSequence } from "./content/transaction";
import { formatBtc, shortHex } from "./format";
import { describeSpan, spanColor, spanGroup } from "./spanInfo";
import type { ViewMode } from "./ViewToggle";

export interface DecodedTransaction {
  tx: Transaction;
  spans: Span[];
  bytes: Uint8Array;
}

interface Props {
  decoded: DecodedTransaction;
  mode: ViewMode;
  /** The outputs this transaction spends, if they have been looked up. */
  prevouts: PrevOutput[] | null;
  onLookup: () => void;
  lookupBusy: boolean;
}

export function TransactionView(props: Props) {
  const { mode } = props;
  return (
    <div className="decoded">
      {mode === "beginner" && <BeginnerView {...props} />}
      {mode === "detail" && <DetailView {...props} />}
      {mode === "raw" && <RawView {...props} />}
    </div>
  );
}

// ---------------------------------------------------------------- helpers

const sats = (n: bigint) => `${n.toLocaleString("en-US")} sat`;

function outputSummary(script: Uint8Array) {
  const info = classifyScript(script);
  return { info, address: scriptToAddress(script), type: SCRIPT_TYPES[info.type] };
}

function printable(data: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    return /^[\x20-\x7e\n]*$/.test(text) ? text : null;
  } catch {
    return null;
  }
}

function FeeLine({ decoded, prevouts, onLookup, lookupBusy }: Props) {
  const { tx } = decoded;
  if (isCoinbase(tx)) return null;
  if (!prevouts) {
    return (
      <p>
        <button onClick={onLookup} disabled={lookupBusy}>
          {lookupBusy ? "Looking up…" : "Look up the inputs to see the fee"}
        </button>{" "}
        <small>(asks mempool.space for each earlier transaction)</small>
      </p>
    );
  }
  const fee = transactionFee(tx, prevouts);
  const rate = feeRate(fee, transactionSize(tx).vsize);
  return (
    <p>
      <strong>Fee: {sats(fee)}</strong> ({rate.toFixed(1)} sat/vB). Nobody is "paid" this explicitly: it is just the
      part of the inputs the outputs did not take back, and the miner keeps it.
    </p>
  );
}

// ------------------------------------------------------------------ Beginner

function BeginnerView(props: Props) {
  const { decoded, prevouts } = props;
  const { tx } = decoded;
  const coinbase = isCoinbase(tx);
  const total = tx.outputs.reduce((n, o) => n + o.value, 0n);

  return (
    <>
      <div className="card">
        <p className="big">
          {coinbase
            ? `A block reward: ${tx.outputs.length} output${tx.outputs.length === 1 ? "" : "s"}, ${formatBtc(total)} BTC in total`
            : `${tx.inputs.length} input${tx.inputs.length === 1 ? " becomes" : "s become"} ${tx.outputs.length} output${tx.outputs.length === 1 ? "" : "s"}, ${formatBtc(total)} BTC in total`}
        </p>
        {coinbase ? (
          <p>
            A miner creates this transaction themselves. It spends nothing: it makes new coins (the block subsidy)
            plus collects the fees of every other transaction in the block.
          </p>
        ) : (
          <FeeLine {...props} />
        )}
      </div>

      {!coinbase && (
        <>
          <h3>Where the coins came from</h3>
          {tx.inputs.map((input, i) => {
            const prev = prevouts?.[i];
            const s = prev ? outputSummary(prev.scriptPubKey) : null;
            return (
              <div className="card" key={i}>
                {prev && s ? (
                  <>
                    <div>
                      <strong>{formatBtc(prev.value)} BTC</strong> from{" "}
                      {s.address ? <code className="inline">{s.address}</code> : <em>an output with no address</em>}
                    </div>
                    <div className="small">{s.type.name}</div>
                  </>
                ) : (
                  <div>An earlier output: number {input.vout} of transaction</div>
                )}
                <div className="small">
                  Spends output #{input.vout} of <code className="inline" title={input.prevTxid}>{shortHex(input.prevTxid, 10)}</code>
                </div>
              </div>
            );
          })}
        </>
      )}

      <h3>Where the coins went</h3>
      {tx.outputs.map((output, i) => {
        const s = outputSummary(output.scriptPubKey);
        const text = s.info.type === "nulldata" && s.info.data ? printable(s.info.data) : null;
        return (
          <div className="card" key={i}>
            <div>
              <strong>{formatBtc(output.value)} BTC</strong>{" "}
              {s.address ? (
                <>
                  to <code className="inline">{s.address}</code>
                </>
              ) : s.info.type === "nulldata" ? (
                <>
                  carried as data{text ? <>: "{text}"</> : null}
                </>
              ) : (
                <em>locked by a script with no address</em>
              )}
            </div>
            <details>
              <summary>{s.type.name}</summary>
              <p className="small">{s.type.blurb}</p>
            </details>
          </div>
        );
      })}

      <details className="glossary">
        <summary>What do these words mean?</summary>
        <dl>
          {GLOSSARY.map((g) => (
            <div key={g.term}>
              <dt>{g.term}</dt>
              <dd>{g.text}</dd>
            </div>
          ))}
        </dl>
      </details>
    </>
  );
}

// -------------------------------------------------------------------- Detail

function DetailView(props: Props) {
  const { decoded, prevouts } = props;
  const { tx } = decoded;
  const size = transactionSize(tx);
  const coinbase = isCoinbase(tx);

  return (
    <>
      <dl>
        <dt>txid</dt>
        <dd><code>{txid(tx)}</code></dd>
        {hasWitness(tx) && (
          <>
            <dt>wtxid</dt>
            <dd><code>{wtxid(tx)}</code></dd>
          </>
        )}
        <dt>version</dt>
        <dd>{tx.version}</dd>
        <dt>locktime</dt>
        <dd>{tx.lockTime} ({describeLockTime(tx.lockTime)})</dd>
        <dt>size</dt>
        <dd>{size.size} bytes, {size.weight} weight units, {size.vsize} virtual bytes</dd>
        {!coinbase && (
          <>
            <dt>fee</dt>
            <dd>
              {prevouts ? (
                (() => {
                  const fee = transactionFee(tx, prevouts);
                  return `${sats(fee)} (${feeRate(fee, size.vsize).toFixed(2)} sat/vB)`;
                })()
              ) : (
                <FeeLine {...props} />
              )}
            </dd>
          </>
        )}
      </dl>

      <h3>Inputs ({tx.inputs.length})</h3>
      {tx.inputs.map((input, i) => {
        const prev = prevouts?.[i];
        const s = prev ? outputSummary(prev.scriptPubKey) : null;
        return (
          <div className="card" key={i}>
            <div className="small">Input #{i}</div>
            <dl>
              <dt>spends</dt>
              <dd><code>{input.prevTxid}:{input.vout}</code></dd>
              {prev && s && (
                <>
                  <dt>amount</dt>
                  <dd>{formatBtc(prev.value)} BTC ({sats(prev.value)})</dd>
                  <dt>from</dt>
                  <dd>{s.address ? <code>{s.address}</code> : "no address"}, {s.type.name}</dd>
                </>
              )}
              <dt>sequence</dt>
              <dd>{input.sequence.toString(16).padStart(8, "0")}: {describeSequence(input.sequence)}</dd>
              <dt>scriptSig</dt>
              <dd><code>{input.scriptSig.length ? scriptToAsm(input.scriptSig) : "(empty)"}</code></dd>
              {input.witness.length > 0 && (
                <>
                  <dt>witness</dt>
                  <dd>
                    {input.witness.map((item, j) => (
                      <code key={j} title={`${item.length} bytes`}>
                        {item.length ? bytesToHex(item) : "(empty)"}
                      </code>
                    ))}
                  </dd>
                </>
              )}
            </dl>
          </div>
        );
      })}

      <h3>Outputs ({tx.outputs.length})</h3>
      {tx.outputs.map((output, i) => {
        const s = outputSummary(output.scriptPubKey);
        return (
          <div className="card" key={i}>
            <div className="small">Output #{i}</div>
            <dl>
              <dt>amount</dt>
              <dd>{formatBtc(output.value)} BTC ({sats(output.value)})</dd>
              <dt>type</dt>
              <dd>{s.type.name}</dd>
              <dt>address</dt>
              <dd>{s.address ? <code>{s.address}</code> : "none"}</dd>
              <dt>scriptPubKey</dt>
              <dd><code>{scriptToAsm(output.scriptPubKey)}</code></dd>
            </dl>
          </div>
        );
      })}
      <p className="small">Addresses are shown in Bitcoin mainnet format.</p>
    </>
  );
}

// ----------------------------------------------------------------------- Raw

function RawView({ decoded }: Props) {
  const { tx, spans, bytes } = decoded;
  const [active, setActive] = useState<number | null>(null);
  const [pinned, setPinned] = useState<number | null>(null);
  const shown = pinned ?? active;
  const info = useMemo(() => spans.map((s) => describeSpan(s, tx, bytes)), [spans, tx, bytes]);

  return (
    <>
      <p>
        Every byte of the transaction, coloured by what it means. Hover or tap a section to see what it is.
        Blues are inputs, oranges are outputs, purples are SegWit witness data.
      </p>

      <div className="explain" aria-live="polite">
        {shown === null ? (
          <div>Hover over the bytes below.</div>
        ) : (
          <>
            <div className="phase-name">{info[shown]!.label}</div>
            {info[shown]!.value && <div><code className="inline">{info[shown]!.value}</code></div>}
            <div>{info[shown]!.text}</div>
          </>
        )}
      </div>

      <div className="hexbox" onMouseLeave={() => setActive(null)}>
        {spans.map((span, n) => {
          if (span.end === span.start) return null;
          return (
            <span
              key={n}
              className={n === shown ? "bytes on" : "bytes"}
              style={{ background: spanColor(spanGroup(span)) }}
              tabIndex={0}
              role="button"
              aria-label={info[n]!.label}
              onMouseEnter={() => setActive(n)}
              onFocus={() => setActive(n)}
              onClick={() => setPinned(pinned === n ? null : n)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") setPinned(pinned === n ? null : n);
              }}
            >
              {bytesToHex(bytes.slice(span.start, span.end))}
            </span>
          );
        })}
      </div>

      <table className="spans">
        <thead>
          <tr>
            <th>Bytes</th>
            <th>What it is</th>
            <th>Value</th>
          </tr>
        </thead>
        <tbody>
          {spans.map((span, n) => (
            <tr key={n} className={n === shown ? "on" : ""} onMouseEnter={() => setActive(n)} onMouseLeave={() => setActive(null)}>
              <td className="num">
                {span.start}–{span.end}
              </td>
              <td>
                <span className="swatch" style={{ background: spanColor(spanGroup(span)) }} />
                {info[n]!.label}
              </td>
              <td>
                <code title={info[n]!.value}>{shortHex(info[n]!.value, 22)}</code>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
