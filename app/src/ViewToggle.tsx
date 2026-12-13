export type ViewMode = "beginner" | "detail" | "raw";

const MODES: { id: ViewMode; label: string; hint: string }[] = [
  { id: "beginner", label: "Beginner", hint: "Plain English" },
  { id: "detail", label: "Detail", hint: "Every field" },
  { id: "raw", label: "Raw", hint: "The actual bytes" },
];

/** One switch, shared by every kind of object we show, so the level of detail stays where you left it. */
export function ViewToggle({ mode, onChange }: { mode: ViewMode; onChange: (m: ViewMode) => void }) {
  return (
    <div className="row" role="group" aria-label="Level of detail">
      <span>Show me:</span>
      {MODES.map((m) => (
        <button key={m.id} aria-pressed={mode === m.id} onClick={() => onChange(m.id)} title={m.hint}>
          {m.label}
        </button>
      ))}
    </div>
  );
}
