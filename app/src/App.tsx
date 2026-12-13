import { useState } from "react";
import { SpendViewer } from "./SpendViewer";
import { TransactionDecoder } from "./TransactionDecoder";
import type { ViewMode } from "./ViewToggle";

type Section = "explore" | "sandbox";
type Tool = "decode" | "spend";

export function App() {
  const [section, setSection] = useState<Section>("explore");
  const [tool, setTool] = useState<Tool>("decode");
  const [mode, setMode] = useState<ViewMode>("beginner");

  return (
    <div className="shell">
      <header>
        <h1>Bitcoin Playground</h1>
        <nav>
          <button aria-pressed={section === "explore"} onClick={() => setSection("explore")}>
            Explore
          </button>
          <button aria-pressed={section === "sandbox"} onClick={() => setSection("sandbox")}>
            Sandbox
          </button>
        </nav>
      </header>

      <main>
        {section === "explore" ? (
          <>
            <nav className="subnav" aria-label="Explore tools">
              <button aria-pressed={tool === "spend"} onClick={() => setTool("spend")}>
                Step through a spend
              </button>
              <button aria-pressed={tool === "decode"} onClick={() => setTool("decode")}>
                Decode a transaction
              </button>
            </nav>
            {tool === "spend" ? <SpendViewer /> : <TransactionDecoder mode={mode} setMode={setMode} />}
          </>
        ) : (
          <section>
            <h2>Sandbox</h2>
            <p>A private chain you can build on and break will live here.</p>
          </section>
        )}
      </main>
    </div>
  );
}
