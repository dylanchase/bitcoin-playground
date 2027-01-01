import { useMemo, useState } from "react";
import { createSandboxSource } from "@playground/data";
import { REGTEST_BITS } from "@playground/engine";
import { SandboxChain } from "@playground/sim";
import { ExperimentsPage } from "./ExperimentsPage";
import type { PreparedScenario } from "./Recreate";
import { SandboxPanel, useChain } from "./SandboxPanel";
import { ApiNotice } from "./ApiNotice";
import { BlockExplorer } from "./BlockExplorer";
import { FeeMarket } from "./FeeMarket";
import { Interesting } from "./Interesting";
import { ScriptLab } from "./ScriptLab";
import { SpendViewer } from "./SpendViewer";
import { TransactionDecoder } from "./TransactionDecoder";
import type { ViewMode } from "./ViewToggle";

type Section = "explore" | "sandbox";
type Tool = "blocks" | "fees" | "interesting" | "decode" | "spend";
type SandboxTool = "experiments" | "chain" | "blocks" | "decode" | "lab";

export function App() {
  const [section, setSection] = useState<Section>("explore");
  const [tool, setTool] = useState<Tool>("blocks");
  const [txRequest, setTxRequest] = useState<{ txid: string; n: number } | null>(null);
  const openTx = (txid: string) => {
    setTxRequest((old) => ({ txid, n: (old?.n ?? 0) + 1 }));
    setTool("decode");
  };
  const [watchRequest, setWatchRequest] = useState<{ txid: string; n: number } | null>(null);
  const watchTx = (txid: string) => {
    setWatchRequest((old) => ({ txid, n: (old?.n ?? 0) + 1 }));
    setTool("fees");
  };
  const [blockRequest, setBlockRequest] = useState<{ hash: string; height: number; n: number } | null>(null);
  const openBlock = (hash: string, height: number) => {
    setBlockRequest((old) => ({ hash, height, n: (old?.n ?? 0) + 1 }));
    setTool("blocks");
  };
  const [spendRequest, setSpendRequest] = useState<{ txid: string; input: number; n: number } | null>(null);
  const stepThrough = (txid: string, input: number) => {
    setSpendRequest((old) => ({ txid, input, n: (old?.n ?? 0) + 1 }));
    setTool("spend");
  };
  const [experimentRequest, setExperimentRequest] = useState<{ id: string; n: number } | null>(null);
  /** Opens the experiments list, or one experiment by id. */
  const openExperiments = (id?: string) => {
    if (id) setExperimentRequest((old) => ({ id, n: (old?.n ?? 0) + 1 }));
    setSection("sandbox");
    setSandboxTool("experiments");
  };
  const [mode, setMode] = useState<ViewMode>("beginner");

  // The private chain lives here, so it survives switching tabs. "Start over" makes a fresh one.
  const [sandbox, setSandbox] = useState(() => new SandboxChain());
  /** A recreated real situation, when the sandbox chain is one. `n` makes the panel start fresh for each new chain. */
  const [scenario, setScenario] = useState<PreparedScenario | null>(null);
  const [chainN, setChainN] = useState(0);
  const switchChain = (chain: SandboxChain, prepared: PreparedScenario | null) => {
    setSandbox(chain);
    setScenario(prepared);
    setChainN((n) => n + 1);
  };
  const openScenario = (prepared: PreparedScenario) => {
    switchChain(prepared.scenario.chain, prepared);
    setSection("sandbox");
    setSandboxTool("chain");
  };
  const sandboxVersion = useChain(sandbox);
  const sandboxSource = useMemo(() => createSandboxSource(sandbox), [sandbox]);
  const [sandboxTool, setSandboxTool] = useState<SandboxTool>("experiments");
  const [sandboxTx, setSandboxTx] = useState<{ txid: string; n: number } | null>(null);
  const decodeInSandbox = (txid: string) => {
    setSandboxTx((old) => ({ txid, n: (old?.n ?? 0) + 1 }));
    setSandboxTool("decode");
  };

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
              <button aria-pressed={tool === "fees"} onClick={() => setTool("fees")}>
                Fee market
              </button>
              <button aria-pressed={tool === "interesting"} onClick={() => setTool("interesting")}>
                Interesting
              </button>
              <button aria-pressed={tool === "spend"} onClick={() => setTool("spend")}>
                Step through a spend
              </button>
              <button aria-pressed={tool === "decode"} onClick={() => setTool("decode")}>
                Decode a transaction
              </button>
            </nav>
            <ApiNotice />
            {tool === "blocks" && <BlockExplorer mode={mode} setMode={setMode} onDecode={openTx} request={blockRequest} onRequestHandled={() => setBlockRequest(null)} />}
            {tool === "fees" && (
              <FeeMarket
                request={watchRequest}
                onRequestHandled={() => setWatchRequest(null)}
                onDecode={openTx}
                onOpenBlock={openBlock}
                onOpenExperiments={openExperiments}
                onOpenScenario={openScenario}
              />
            )}
            {tool === "interesting" && <Interesting onDecode={openTx} onStepThrough={stepThrough} onOpenBlock={openBlock} onOpenExperiments={openExperiments} />}
            {tool === "spend" && <SpendViewer request={spendRequest} onRequestHandled={() => setSpendRequest(null)} />}
            {tool === "decode" && <TransactionDecoder mode={mode} setMode={setMode} request={txRequest} onRequestHandled={() => setTxRequest(null)} onWatch={watchTx} onOpenScenario={openScenario} />}
          </>
        ) : (
          <>
            <nav className="subnav" aria-label="Sandbox tools">
              <button aria-pressed={sandboxTool === "experiments"} onClick={() => setSandboxTool("experiments")}>
                Experiments
              </button>
              <button aria-pressed={sandboxTool === "chain"} onClick={() => setSandboxTool("chain")}>
                Wallets and mining
              </button>
              <button aria-pressed={sandboxTool === "blocks"} onClick={() => setSandboxTool("blocks")}>
                Blocks
              </button>
              <button aria-pressed={sandboxTool === "decode"} onClick={() => setSandboxTool("decode")}>
                Decode a transaction
              </button>
              <button aria-pressed={sandboxTool === "lab"} onClick={() => setSandboxTool("lab")}>
                Script lab
              </button>
            </nav>
            {sandboxTool === "experiments" && (
              <ExperimentsPage
                request={experimentRequest}
                onRequestHandled={() => setExperimentRequest(null)}
                onOpenChain={(chain) => {
                  switchChain(chain, null);
                  setSandboxTool("chain");
                }}
              />
            )}
            {sandboxTool === "chain" && (
              <SandboxPanel key={chainN} chain={sandbox} scenario={scenario} onReset={() => switchChain(new SandboxChain(), null)} onDecode={decodeInSandbox} onOpenExperiment={openExperiments} onOpenBlocks={() => setSandboxTool("blocks")} />
            )}
            {sandboxTool === "blocks" && (
              <BlockExplorer mode={mode} setMode={setMode} onDecode={decodeInSandbox} source={sandboxSource} powLimitBits={REGTEST_BITS} refreshKey={sandboxVersion} />
            )}
            {sandboxTool === "decode" && <TransactionDecoder mode={mode} setMode={setMode} request={sandboxTx} onRequestHandled={() => setSandboxTx(null)} source={sandboxSource} onlyInStaleBlocks={(id) => sandbox.onlyInStaleBlocks(id)} />}
            {sandboxTool === "lab" && <ScriptLab />}
          </>
        )}
      </main>
    </div>
  );
}
