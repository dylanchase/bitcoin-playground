import { useState } from "react";
import { BlockExplorer } from "./BlockExplorer";
import { ScriptLab } from "./ScriptLab";
import { SpendViewer } from "./SpendViewer";
import { TransactionDecoder } from "./TransactionDecoder";
import type { ViewMode } from "./ViewToggle";

type Section = "explore" | "sandbox";
type Tool = "blocks" | "decode" | "spend";

export function App() {
  const [section, setSection] = useState<Section>("explore");
  const [tool, setTool] = useState<Tool>("blocks");
  const [txRequest, setTxRequest] = useState<{ txid: string; n: number } | null>(null);
  const openTx = (txid: string) => {
    setTxRequest((old) => ({ txid, n: (old?.n ?? 0) + 1 }));
    setTool("decode");
  };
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
              <button aria-pressed={tool === "blocks"} onClick={() => setTool("blocks")}>
                Blocks
              </button>
              <button aria-pressed={tool === "spend"} onClick={() => setTool("spend")}>
                Step through a spend
              </button>
              <button aria-pressed={tool === "decode"} onClick={() => setTool("decode")}>
                Decode a transaction
              </button>
            </nav>
            {tool === "blocks" && <BlockExplorer mode={mode} setMode={setMode} onDecode={openTx} />}
            {tool === "spend" && <SpendViewer />}
            {tool === "decode" && <TransactionDecoder mode={mode} setMode={setMode} request={txRequest} />}
          </>
        ) : (
          <>
            <nav className="subnav" aria-label="Sandbox tools">
              <button aria-pressed={true}>Script lab</button>
            </nav>
            <ScriptLab />
            <p className="small">A private chain with wallets and transactions you can build on and break is coming here too.</p>
          </>
        )}
      </main>
    </div>
  );
}
