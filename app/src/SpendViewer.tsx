import { useEffect, useState } from "react";
import { fetchTransaction, resolvePrevout } from "@playground/data";
import { isCoinbase, scriptToAsm, verifySpend, type PrevOutput, type SpendTrace, type Transaction } from "@playground/engine";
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

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function SpendViewer() {
  const [txidText, setTxidText] = useState("");
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [inputIndex, setInputIndex] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function load(id: string) {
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
      setInputIndex(0);
      setLoaded({ txid: clean, tx });
    } catch (e) {
      setLoaded(null);
      setResult(null);
      setError(`Could not load that transaction: ${message(e)}`);
    } finally {
      setBusy(false);
    }
  }

  // Whenever the chosen input changes, look up what it spends and run the scripts.
  useEffect(() => {
    if (!loaded) return;
    if (isCoinbase(loaded.tx)) {
      setBusy(false);
      return;
    }
    let cancelled = false;
    setBusy(true);
    setError("");
    setResult(null);
    (async () => {
      try {
        const prev = await resolvePrevout(source, loaded.tx, inputIndex);
        const trace = verifySpend(loaded.tx, inputIndex, prev);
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
          <button key={s.txid} onClick={() => load(s.txid)} disabled={busy}>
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
      {busy && <p>Loading…</p>}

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
