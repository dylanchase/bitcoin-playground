import { useEffect, useMemo, useState, type ReactNode } from "react";
import { opToAsm, parseScript, scriptToAsm, type ScriptStep, type SpendTrace } from "@playground/engine";
import { describeOp, PHASE_DESCRIPTIONS } from "./content/opcodes";
import { shortHex } from "./format";
import { TaprootCard } from "./TaprootCard";

/** Steps through a script trace one instruction at a time, showing the stack and what each op does. */
export function Stepper({
  trace,
  header,
  extraNotes = [],
  cantTell,
}: {
  trace: SpendTrace;
  header?: ReactNode;
  /** More to say under the verdict, after the trace's own notes. */
  extraNotes?: string[];
  /** Said in place of the verdict, when the page cannot know whether the trace's answer is the right one. */
  cantTell?: string;
}) {
  const [pos, setPos] = useState(0);
  // A new trace (new transaction, or an edit in the script lab) starts again from the beginning.
  useEffect(() => setPos(0), [trace]);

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
      {header}

      {trace.taproot && <TaprootCard info={trace.taproot} />}

      <div className={cantTell ? "verdict unknown" : trace.valid ? "verdict ok" : trace.unsupported ? "verdict unknown" : "verdict bad"}>
        {cantTell ? (
          <>? {cantTell}</>
        ) : trace.valid ? (
          trace.taproot?.path === "key" ? (
            <>✓ Valid: the signature is correct for this output's key.</>
          ) : trace.taproot ? (
            <>✓ Valid: the script is part of this output, and it ran to a true result.</>
          ) : (
            <>✓ Valid: the unlocking script satisfies the locking script.</>
          )
        ) : trace.unsupported ? (
          <>
            ? Can't check this one yet: {trace.error}. The scripts that did run are shown below. A real transaction
            like this is almost certainly valid; this engine just doesn't know how to verify it.
          </>
        ) : (
          <>✗ Not valid: {trace.error}</>
        )}
        {[...trace.notes, ...extraNotes].map((n) => (
          <div key={n}>{n}</div>
        ))}
      </div>

      {lastPos === 0 ? (
        <p>{trace.taproot?.path === "key" ? "A key path spend runs no script, so there are no instructions to step through." : "There are no instructions to step through here."}</p>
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
