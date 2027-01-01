import { useEffect, useRef, useState } from "react";
import { checkSpend, fetchTransaction, forPage, resolvePrevout, resolvePrevouts, type EncodingRuling, type SpendCheck } from "@playground/data";
import { classifyScript, isCoinbase, scriptToAsm, type PrevOutput, type Transaction } from "@playground/engine";
import { OLD_SIGNATURES } from "./content/spend";
import { formatBtc } from "./format";
import { Stepper } from "./Stepper";
import { SPEND_SAMPLES } from "./spendSamples";
import { source } from "./source";
import { useLatestSignal } from "./useLatestSignal";

interface Loaded {
  txid: string;
  tx: Transaction;
}

interface Result extends SpendCheck {
  prev: PrevOutput;
}

/** What to say under the verdict about an old encoding. "unknown" replaces the verdict instead. */
function encodingNote(ruling: EncodingRuling | undefined): string | undefined {
  switch (ruling?.kind) {
    case "old-block":
      return OLD_SIGNATURES.oldBlock(ruling.height);
    case "new-block":
      return OLD_SIGNATURES.newBlock(ruling.height);
    case "unconfirmed":
      return OLD_SIGNATURES.unconfirmed;
  }
}

/** Above this many inputs the viewer will not fetch every earlier transaction for a Taproot spend. */
const MAX_TAPROOT_LOOKUPS = 30;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function SpendViewer({
  request,
  onRequestHandled,
}: {
  /** Load this transaction and show this input (for example from the Interesting page). A new `n` means a new request. */
  request?: { txid: string; input: number; n: number } | null;
  /** Called once the request has been acted on, so it is not replayed when this page is opened again. */
  onRequestHandled?: () => void;
} = {}) {
  const [txidText, setTxidText] = useState("");
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [inputIndex, setInputIndex] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("Loading…");
  const [error, setError] = useState("");

  const loadSignal = useLatestSignal();
  /** Block heights looked up so far, so that changing inputs does not ask again. Only found ones are kept. */
  const heights = useRef(new Map<string, number>());

  async function load(id: string, input = 0) {
    const clean = id.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(clean)) {
      setError("A transaction id is 64 hexadecimal characters.");
      return;
    }
    setTxidText(clean);
    setBusy(true);
    setStatus("Loading…");
    setError("");
    const signal = loadSignal();
    try {
      const tx = await fetchTransaction(forPage(source, signal), clean);
      if (signal.aborted) return;
      setResult(null);
      setInputIndex(Math.min(input, tx.inputs.length - 1));
      setLoaded({ txid: clean, tx });
    } catch (e) {
      if (signal.aborted) return;
      setLoaded(null);
      setResult(null);
      setError(`Could not load that transaction: ${message(e)}`);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  useEffect(() => {
    if (!request) return;
    void load(request.txid, request.input);
    onRequestHandled?.();
  }, [request?.n]);

  // Whenever the chosen input changes, look up what it spends and run the scripts.
  useEffect(() => {
    if (!loaded) return;
    if (isCoinbase(loaded.tx)) {
      setBusy(false);
      return;
    }
    const page = new AbortController();
    const chain = forPage(source, page.signal);
    setBusy(true);
    setStatus("Loading…");
    setError("");
    setResult(null);
    (async () => {
      try {
        const prev = await resolvePrevout(chain, loaded.tx, inputIndex);
        // Taproot signatures commit to the amount and script of EVERY input, so verifying one needs all of them.
        let prevouts: PrevOutput[] | undefined;
        if (classifyScript(prev.scriptPubKey).type === "p2tr" && loaded.tx.inputs.length <= MAX_TAPROOT_LOOKUPS) {
          if (loaded.tx.inputs.length > 1) setStatus(`Looking up all ${loaded.tx.inputs.length} inputs (Taproot signatures cover every one)…`);
          prevouts = await resolvePrevouts(chain, loaded.tx);
        }
        const getHeight = async () => {
          const known = heights.current.get(loaded.txid);
          if (known !== undefined) return known;
          if (!chain.getTxHeight) throw new Error("this source cannot say which block a transaction is in");
          setStatus(OLD_SIGNATURES.lookingUp);
          const height = await chain.getTxHeight(loaded.txid);
          if (height !== null) heights.current.set(loaded.txid, height);
          return height;
        };
        const { trace, ruling } = await checkSpend(loaded.tx, inputIndex, prev, { prevouts, getHeight });
        if (!prevouts && trace.unsupported) {
          trace.error = `${trace.error}. This transaction has ${loaded.tx.inputs.length} inputs, which is too many to look up from here.`;
        }
        if (!page.signal.aborted) {
          setResult({ prev, trace, ruling });
        }
      } catch (e) {
        if (!page.signal.aborted) setError(message(e));
      } finally {
        if (!page.signal.aborted) setBusy(false);
      }
    })();
    return () => page.abort();
  }, [loaded, inputIndex]);

  return (
    <section>
      <h2>Step through a spend</h2>
      <p>
        Every bitcoin transaction input unlocks an earlier output by running two small programs against each
        other. Pick a real transaction and watch them run, one instruction at a time.
      </p>

      <div className="row">
        {SPEND_SAMPLES.map((s) => (
          <button key={s.label} onClick={() => load(s.txid, s.input)} disabled={busy}>
            {s.label}
          </button>
        ))}
      </div>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          load(txidText);
        }}
      >
        <input
          value={txidText}
          onChange={(e) => setTxidText(e.target.value)}
          placeholder="…or paste a transaction id"
          spellCheck={false}
          aria-label="Transaction id"
        />
        <button type="submit" disabled={busy}>
          Load
        </button>
      </form>

      {error && <p className="error">{error}</p>}
      {busy && <p>{status}</p>}

      {loaded && (
        <>
          {loaded.tx.inputs.length > 1 && (
            <div className="row" role="group" aria-label="Choose an input">
              <span>This transaction has {loaded.tx.inputs.length} inputs. Showing input</span>
              {loaded.tx.inputs.map((_, i) => (
                <button key={i} aria-pressed={i === inputIndex} onClick={() => setInputIndex(i)} disabled={busy}>
                  {i}
                </button>
              ))}
            </div>
          )}
          {isCoinbase(loaded.tx) && <p>This is a coinbase transaction: it creates new coins, so there is nothing to unlock.</p>}
        </>
      )}

      {result && (
        <Stepper
          trace={result.trace}
          note={encodingNote(result.ruling)}
          cantTell={result.ruling?.kind === "unknown" ? OLD_SIGNATURES.cantTell(result.ruling.reason) : undefined}
          header={
            <div className="card">
              <div>
                Spending <strong>{formatBtc(result.prev.value)} BTC</strong>, locked by:
              </div>
              <code>{scriptToAsm(result.prev.scriptPubKey)}</code>
            </div>
          }
        />
      )}
    </section>
  );
}
