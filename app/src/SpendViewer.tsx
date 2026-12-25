import { useEffect, useState } from "react";
import { fetchTransaction, resolvePrevout, resolvePrevouts } from "@playground/data";
import { classifyScript, isCoinbase, scriptToAsm, verifySpend, type PrevOutput, type SpendTrace, type Transaction } from "@playground/engine";
import { formatBtc } from "./format";
import { Stepper } from "./Stepper";
import { SPEND_SAMPLES } from "./spendSamples";
import { source } from "./source";

interface Loaded {
  txid: string;
  tx: Transaction;
}

interface Result {
  prev: PrevOutput;
  trace: SpendTrace;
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

  async function load(id: string, input = 0) {
    const clean = id.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(clean)) {
      setError("A transaction id is 64 hexadecimal characters.");
      return;
    }
    setTxidText(clean);
    setBusy(true);
    setError("");
    try {
      const tx = await fetchTransaction(source, clean);
      setResult(null);
      setInputIndex(Math.min(input, tx.inputs.length - 1));
      setLoaded({ txid: clean, tx });
    } catch (e) {
      setLoaded(null);
      setResult(null);
      setError(`Could not load that transaction: ${message(e)}`);
    } finally {
      setBusy(false);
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
    let cancelled = false;
    setBusy(true);
    setStatus("Loading…");
    setError("");
    setResult(null);
    (async () => {
      try {
        const prev = await resolvePrevout(source, loaded.tx, inputIndex);
        // Taproot signatures commit to the amount and script of EVERY input, so verifying one needs all of them.
        let prevouts: PrevOutput[] | undefined;
        if (classifyScript(prev.scriptPubKey).type === "p2tr" && loaded.tx.inputs.length <= MAX_TAPROOT_LOOKUPS) {
          if (loaded.tx.inputs.length > 1) setStatus(`Looking up all ${loaded.tx.inputs.length} inputs (Taproot signatures cover every one)…`);
          prevouts = await resolvePrevouts(source, loaded.tx);
        }
        const trace = verifySpend(loaded.tx, inputIndex, prev, { prevouts });
        if (!prevouts && trace.unsupported) {
          trace.error = `${trace.error}. This transaction has ${loaded.tx.inputs.length} inputs, which is too many to look up from here.`;
        }
        if (!cancelled) {
          setResult({ prev, trace });
        }
      } catch (e) {
        if (!cancelled) setError(message(e));
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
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
