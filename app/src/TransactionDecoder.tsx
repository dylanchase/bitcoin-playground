import { useEffect, useRef, useState } from "react";
import { forPage, resolvePrevouts } from "@playground/data";
import {
  hexToBytes,
  isCoinbase,
  parseTransactionWithSpans,
  txid as transactionId,
  type PrevOutput,
} from "@playground/engine";
import { TX_NOT_FOUND, TX_ONLY_IN_STALE_BLOCK } from "./content/transaction";
import { DECODE_SAMPLES } from "./samples";
import type { ChainSource } from "@playground/data";
import { source as publicSource } from "./source";
import { useLatestSignal } from "./useLatestSignal";
import { TransactionView, type DecodedTransaction } from "./TransactionView";
import { ViewToggle, type ViewMode } from "./ViewToggle";
import { RecreateButton, type PreparedScenario } from "./Recreate";

const AUTO_LOOKUP_LIMIT = 10;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function TransactionDecoder({
  mode,
  setMode,
  request,
  onRequestHandled,
  source = publicSource,
  onWatch,
  onOpenScenario,
  onlyInStaleBlocks,
}: {
  mode: ViewMode;
  setMode: (m: ViewMode) => void;
  /** Ask the decoder to load a transaction (for example from a block page). A new `n` means a new request. */
  request?: { txid: string; n: number } | null;
  /** Called once the request has been acted on, so it is not replayed when this page is opened again. */
  onRequestHandled?: () => void;
  /** Which chain to look transactions up on. The public one by default. */
  source?: ChainSource;
  /** Follow this payment on the Fee market page. Only offered for the public network. */
  onWatch?: (txid: string) => void;
  /** Recreate this payment's place in line in the sandbox. Only offered for the public network. */
  onOpenScenario?: (p: PreparedScenario) => void;
  /** Whether the chain knows this transaction only from a stale block. Only the sandbox can tell. */
  onlyInStaleBlocks?: (txid: string) => boolean;
}) {
  const [text, setText] = useState("");
  const [decoded, setDecoded] = useState<DecodedTransaction | null>(null);
  const [prevouts, setPrevouts] = useState<PrevOutput[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [error, setError] = useState("");
  /** Aborted by a newer request, or by leaving: its answers are then ignored. */
  const nextSignal = useLatestSignal();
  const current = useRef<AbortSignal | null>(null);

  async function lookup(d: DecodedTransaction, signal: AbortSignal) {
    setLookupBusy(true);
    try {
      const found = await resolvePrevouts(forPage(source, signal), d.tx);
      if (!signal.aborted) setPrevouts(found);
    } catch (e) {
      if (!signal.aborted) setError(`Could not look up the inputs: ${message(e)}`);
    } finally {
      if (!signal.aborted) setLookupBusy(false);
    }
  }

  async function submit(input: string) {
    const clean = input.replace(/\s+/g, "");
    if (!clean) return;
    const signal = (current.current = nextSignal());
    setError("");
    setPrevouts(null);
    setLookupBusy(false);
    setBusy(true);
    try {
      const isTxid = /^[0-9a-fA-F]{64}$/.test(clean);
      const hex = isTxid ? (await forPage(source, signal).getTxHex(clean.toLowerCase())).trim() : clean;
      const bytes = hexToBytes(hex);
      const { tx, spans } = parseTransactionWithSpans(bytes);
      if (signal.aborted) return;
      const next = { tx, spans, bytes };
      setDecoded(next);
      // Loading by id already means talking to the network, so also fetch the inputs
      // unless there are a lot of them. Pasted hex stays offline until you ask.
      if (isTxid && !isCoinbase(tx) && tx.inputs.length <= AUTO_LOOKUP_LIMIT) void lookup(next, signal);
    } catch (e) {
      if (!signal.aborted) {
        setDecoded(null);
        const gone = /^[0-9a-fA-F]{64}$/.test(clean) && /HTTP 404/.test(message(e));
        setError(gone ? TX_NOT_FOUND : `Could not decode that: ${message(e)}`);
      }
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  useEffect(() => {
    if (!request) return;
    setText(request.txid);
    void submit(request.txid);
    onRequestHandled?.();
  }, [request?.n]);

  return (
    <section>
      <h2>Decode a transaction</h2>
      <p>
        Paste a transaction id to fetch a real one, or paste raw transaction hex to decode it right here without
        asking anyone. Then choose how much detail you want.
      </p>

      <div className="row">
        {source === publicSource && DECODE_SAMPLES.map((s) => (
          <button
            key={s.txid}
            onClick={() => {
              setText(s.txid);
              void submit(s.txid);
            }}
            disabled={busy}
          >
            {s.label}
          </button>
        ))}
      </div>

      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(text);
        }}
      >
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="A transaction id, or raw transaction hex"
          spellCheck={false}
          aria-label="Transaction id or raw hex"
        />
        <button type="submit" disabled={busy}>
          Decode
        </button>
      </form>

      {error && <p className="error">{error}</p>}
      {busy && <p>Loading…</p>}

      {decoded && (
        <>
          {onlyInStaleBlocks?.(transactionId(decoded.tx)) && <p className="card stale-banner">{TX_ONLY_IN_STALE_BLOCK}</p>}
          {onWatch && (
            <p className="small">
              Is it still unconfirmed? <button onClick={() => onWatch(transactionId(decoded.tx))}>Watch it</button> to see where it sits in line and when it is mined.
            </p>
          )}
          {onOpenScenario && !isCoinbase(decoded.tx) && (
            <RecreateButton key={transactionId(decoded.tx)} known={{ txid: transactionId(decoded.tx), tx: decoded.tx, prevouts }} onOpen={onOpenScenario} />
          )}
          <ViewToggle mode={mode} onChange={setMode} />
          <TransactionView
            decoded={decoded}
            mode={mode}
            prevouts={prevouts}
            lookupBusy={lookupBusy}
            onLookup={() => void lookup(decoded, current.current!)}
          />
        </>
      )}
    </section>
  );
}
