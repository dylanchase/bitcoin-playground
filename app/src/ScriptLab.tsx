import { useMemo, useState } from "react";
import { PRESETS, runLab, type LabInput, type LabPreset } from "@playground/sim";
import { PRESET_TEXT, SYNTAX_HELP } from "./content/lab";
import { Stepper } from "./Stepper";

const first = PRESETS[0]!;

export function ScriptLab() {
  const [presetId, setPresetId] = useState(first.id);
  const [input, setInput] = useState<LabInput>(first.input);
  const preset = PRESETS.find((p) => p.id === presetId) as LabPreset;
  const text = PRESET_TEXT[presetId];

  const result = useMemo(() => runLab(input), [input]);
  const set = (changes: Partial<LabInput>) => setInput((old) => ({ ...old, ...changes }));

  /** Settings are typed as text so half-typed numbers do not fight the user. */
  const numberField = (key: "version" | "lockTime" | "sequence", label: string, help: string) => (
    <label className="field">
      <span>{label}</span>
      <input
        inputMode="numeric"
        value={String(input[key])}
        onChange={(e) => set({ [key]: e.target.value.trim() === "" ? Number.NaN : Number(e.target.value) })}
        aria-label={label}
      />
      <small>{help}</small>
    </label>
  );

  const edited = JSON.stringify(input) !== JSON.stringify(preset.input);

  return (
    <section>
      <h2>Script lab</h2>
      <p>
        Every output is locked by a tiny program and every input must run a second program that unlocks it. Pick an
        example, then change anything and watch it run. Signatures are real, made by throwaway test keys.
      </p>

      <div className="row" role="group" aria-label="Examples">
        {PRESETS.map((p) => (
          <button
            key={p.id}
            aria-pressed={p.id === presetId}
            onClick={() => {
              setPresetId(p.id);
              setInput(p.input);
            }}
          >
            {PRESET_TEXT[p.id]?.title ?? p.id}
          </button>
        ))}
      </div>

      {text && <p className="card">{text.blurb}</p>}

      {preset.tweaks.length > 0 && (
        <div className="row" role="group" aria-label="Things to try">
          <span>Try:</span>
          {preset.tweaks.map((t) => (
            <button key={t.id} onClick={() => setInput({ ...preset.input, ...t.changes })}>
              {text?.tweaks[t.id] ?? t.id}
            </button>
          ))}
          {edited && <button onClick={() => setInput(preset.input)}>Reset</button>}
        </div>
      )}

      <div className="lab-editors">
        <label className="field">
          <span>Unlocking script (scriptSig)</span>
          <textarea
            value={input.scriptSig}
            onChange={(e) => set({ scriptSig: e.target.value })}
            rows={2}
            spellCheck={false}
            aria-label="Unlocking script"
          />
          {!result.ok && result.where === "scriptSig" && <small className="error">{result.error}</small>}
        </label>
        <label className="field">
          <span>Locking script (scriptPubKey)</span>
          <textarea
            value={input.scriptPubKey}
            onChange={(e) => set({ scriptPubKey: e.target.value })}
            rows={3}
            spellCheck={false}
            aria-label="Locking script"
          />
          {!result.ok && result.where === "scriptPubKey" && <small className="error">{result.error}</small>}
        </label>
      </div>

      <div className="lab-settings">
        {numberField("version", "Version", "2 allows relative timelocks")}
        {numberField("lockTime", "Locktime", "below 500,000,000: a block height; above: a date")}
        {numberField("sequence", "Sequence", "4294967295 is 'final'")}
      </div>
      {!result.ok && result.where === "settings" && <p className="error">{result.error}</p>}

      <details className="glossary">
        <summary>How to write scripts</summary>
        <dl>
          {SYNTAX_HELP.map((h) => (
            <div key={h.code}>
              <dt>
                <code>{h.code}</code>
              </dt>
              <dd>{h.text}</dd>
            </div>
          ))}
        </dl>
        <p className="small">
          The test keys (alice, bob, carol, dave, eve) are derived from their names, so anyone can compute them.
          Never send real bitcoin to them.
        </p>
      </details>

      {result.ok && <Stepper trace={result.trace} />}
    </section>
  );
}
