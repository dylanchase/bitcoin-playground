import { useEffect, useMemo, useState } from "react";
import { createMempoolSpaceSource, fetchTransaction, resolvePrevout } from "@playground/data";
import {
  isCoinbase,
  opToAsm,
  parseScript,
  scriptToAsm,
  verifySpend,
  type PrevOutput,
  type ScriptStep,
  type SpendTrace,
  type Transaction,
} from "@playground/engine";
import { describeOp, PHASE_DESCRIPTIONS } from "./content/opcodes";
import { formatBtc, shortHex } from "./format";
import { SPEND_SAMPLES } from "./spendSamples";

const source = createMempoolSpaceSource();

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
  const [pos, setPos] = useState(0);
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
          setPos(0);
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

      {result && <Stepper result={result} pos={pos} setPos={setPos} />}
    </section>
  );
}

function Stepper({ result, pos, setPos }: { result: Result; pos: number; setPos: (n: number) => void }) {
  const { prev, trace } = result;

  const flat = useMemo(
    () => trace.phases.flatMap((phase, p) => phase.steps.map((step) => ({ p, step }))),
    [trace],
  );
  const current = pos > 0 ? flat[pos - 1] : undefined;
  const stackAfter = current ? current.step.stackAfter : [];
  const stackBefore = current ? current.step.stackBefore : [];
  const lastPos = flat.length;

  // Which (phase, op index) was run at which position, for highlighting chips.
  const order = useMemo(() => {
    const m = new Map<string, number>();
    flat.forEach(({ p, step }, n) => m.set(`${p}:${step.index}`, n));
    return m;
  }, [flat]);

  return (
    <div className="stepper">
      <div className="card">
        <div>
          Spending <strong>{formatBtc(prev.value)} BTC</strong>, locked by:
        </div>
        <code>{scriptToAsm(prev.scriptPubKey)}</code>
      </div>

      <div className={trace.valid ? "verdict ok" : trace.unsupported ? "verdict unknown" : "verdict bad"}>
        {trace.valid ? (
          <>✓ Valid: the unlocking script satisfies the locking script.</>
        ) : trace.unsupported ? (
          <>
            ? Can't check this one yet: {trace.error}. The scripts that did run are shown below. A real transaction
            like this is almost certainly valid; this engine just doesn't know how to verify it.
          </>
        ) : (
          <>✗ Not valid: {trace.error}</>
        )}
        {trace.notes.map((n) => (
          <div key={n}>{n}</div>
        ))}
      </div>

      {lastPos === 0 ? (
        <p>There are no instructions to step through here.</p>
      ) : (
        <>
          <div className="controls">
            <button onClick={() => setPos(0)} disabled={pos === 0} aria-label="Back to start">
              ⏮
            </button>
            <button onClick={() => setPos(pos - 1)} disabled={pos === 0}>
              ◀ Back
            </button>
            <input
              type="range"
              min={0}
              max={lastPos}
              value={pos}
              onChange={(e) => setPos(Number(e.target.value))}
              aria-label="Step"
            />
            <button onClick={() => setPos(pos + 1)} disabled={pos === lastPos}>
              Next ▶
            </button>
            <button onClick={() => setPos(lastPos)} disabled={pos === lastPos} aria-label="Jump to end">
              ⏭
            </button>
            <span>
              Step {pos} of {lastPos}
            </span>
          </div>

          <div className="explain" aria-live="polite">
            {current ? (
              <>
                <div className="phase-name">{trace.phases[current.p]!.name}</div>
                <div>
                  <code className="inline">{current.step.op.length > 40 ? shortHex(current.step.op, 20) : current.step.op}</code>{" "}
                  {current.step.executed ? describeOp(current.step.op) : "Skipped: this is inside a branch that was not taken."}
                </div>
                {current.step.error && <div className="error">Failed here: {current.step.error}</div>}
              </>
            ) : (
              <div>Press Next to run the first instruction. The stack starts empty.</div>
            )}
          </div>

          <div className="columns">
            <div>
              {trace.phases.map((phase, p) => (
                <PhaseScript
                  key={p}
                  name={phase.name}
                  script={phase.script}
                  p={p}
                  steps={phase.steps}
                  order={order}
                  pos={pos}
                  onPick={(n) => setPos(n + 1)}
                />
              ))}
            </div>
            <div className="stacks">
              <Stack title="Before" items={stackBefore} muted />
              <Stack title="After" items={stackAfter} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function PhaseScript(props: {
  name: string;
  script: Uint8Array;
  p: number;
  steps: ScriptStep[];
  order: Map<string, number>;
  pos: number;
  onPick: (flatIndex: number) => void;
}) {
  const { name, script, p, steps, order, pos, onPick } = props;
  const ops = useMemo(() => {
    try {
      return parseScript(script);
    } catch {
      return null;
    }
  }, [script]);

  return (
    <div className="phase">
      <div className="phase-name" title={PHASE_DESCRIPTIONS[name]}>
        {name}
      </div>
      {PHASE_DESCRIPTIONS[name] && <div className="phase-help">{PHASE_DESCRIPTIONS[name]}</div>}
      {!ops ? (
        <code>{scriptToAsm(script)}</code>
      ) : ops.length === 0 ? (
        <div className="phase-help">(empty)</div>
      ) : (
        <div className="chips">
          {ops.map((op, i) => {
            const n = order.get(`${p}:${i}`);
            const step = steps.find((s) => s.index === i);
            const cls = [
              "chip",
              n === undefined ? "unrun" : n === pos - 1 ? "current" : n < pos - 1 ? "done" : "",
              step?.error && n !== undefined && n <= pos - 1 ? "failed" : "",
              step && !step.executed ? "skipped" : "",
            ].join(" ");
            const text = opToAsm(op);
            return (
              <button
                key={i}
                className={cls}
                title={text}
                disabled={n === undefined}
                onClick={() => n !== undefined && onPick(n)}
              >
                {shortHex(text, 6)}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Stack({ title, items, muted }: { title: string; items: string[]; muted?: boolean }) {
  return (
    <div className={muted ? "stack muted" : "stack"}>
      <div className="phase-name">{title}</div>
      {items.length === 0 ? (
        <div className="stack-empty">(empty)</div>
      ) : (
        [...items].reverse().map((hex, i) => (
          <div className="stack-item" key={i} title={hex || "(empty value)"}>
            {i === 0 && <span className="top-tag">top</span>}
            {hex === "" ? <em>empty</em> : shortHex(hex, 8)}
            {hex.length > 17 && <span className="size"> {hex.length / 2} bytes</span>}
          </div>
        ))
      )}
    </div>
  );
}
