import { useMemo, useState } from "react";
import { fetchTransaction, forPage, lookUpRelatives, queuePosition, type Relatives, type TxInfo } from "@playground/data";
import { isCoinbase, txid as txidOf, type PrevOutput, type Transaction } from "@playground/engine";
import { buildScenario, bumpFee, cheapestBump, projectedBlocks, WalletError, type Payment, type SandboxChain, type Scenario } from "@playground/sim";
import {
  BUMP_BUTTON,
  BUMP_LABEL,
  BUMP_NO_RATE,
  HOUR_LABEL,
  NEXT_BLOCK_LABEL,
  RECREATE_FAILED,
  RECREATE_ZERO_FEE,
  bumpDone,
  bumpText,
  howItWorks,
  minedText,
  noteText,
  POSITION_LABEL,
  positionText,
  rangeNote,
  READOUT_HELP,
  REAL_LINK,
  RECREATE_BUSY,
  RECREATE_BUTTON,
  RECREATE_COINBASE,
  RECREATE_CONFIRMED,
  RECREATE_HELP,
  RECREATE_MISSING,
  relativesNote,
  CPFP_POINTER,
  CPFP_POINTER_BUTTON,
  scenarioIntro,
  scenarioTitle,
  type RealPayment,
} from "./content/recreate";
import { marketFor, mempoolCache, source } from "./source";
import { useLatestSignal } from "./useLatestSignal";

/** A built scenario and the real payment it models. */
export interface PreparedScenario {
  scenario: Scenario;
  real: RealPayment;
  /** The chain's height when the scenario was built, to count the blocks the lookalike waited. */
  startHeight: number;
}

/** What a page already knows about the payment, so it is not fetched again. */
export interface RecreateKnown {
  txid: string;
  tx?: Transaction;
  prevouts?: readonly PrevOutput[] | null;
  info?: TxInfo;
  effectiveRate?: number;
  relatives?: Relatives;
}

type Outcome = { kind: "ok"; prepared: PreparedScenario } | { kind: "message"; text: string };

/**
 * Gathers what the model needs and builds it. Asks the network only for what the page does not already have, one request
 * at a time: the payment's status and fee, its parents and children, its raw bytes, and the mempool (reused if it is less
 * than a minute old).
 */
async function prepare(known: RecreateKnown, signal: AbortSignal): Promise<Outcome> {
  const market = marketFor(signal);
  if (known.tx && isCoinbase(known.tx)) return { kind: "message", text: RECREATE_COINBASE };
  const info = known.info ?? (await market.getTransaction(known.txid));
  if (!info) return { kind: "message", text: RECREATE_MISSING };
  if (info.status.confirmed) return { kind: "message", text: RECREATE_CONFIRMED };
  if (!(info.fee > 0)) return { kind: "message", text: RECREATE_ZERO_FEE };
  let effectiveRate = known.effectiveRate;
  let relatives = known.relatives;
  // "failed" is worth another try: the page could not look them up a moment ago.
  if (effectiveRate === undefined || relatives === undefined || relatives === "failed") {
    const found = await lookUpRelatives(market, known.txid);
    effectiveRate = found.effectiveRate ?? info.fee / info.vsize;
    relatives = found.relatives;
  }
  const tx = known.tx ?? (await fetchTransaction(forPage(source, signal), known.txid));
  const mempool = await mempoolCache.get();
  // Let the page show "Building…" before the main thread is busy for a moment.
  await new Promise((r) => setTimeout(r, 30));
  const rate = info.fee / info.vsize;
  const scenario = buildScenario({ tx, prevouts: known.prevouts ?? undefined, fee: info.fee, vsize: info.vsize, histogram: mempool.histogram });
  const real: RealPayment = {
    txid: known.txid,
    fee: info.fee,
    vsize: info.vsize,
    rate,
    effectiveRate,
    relatives,
    position: queuePosition(mempool.histogram, rate),
    snapshotAt: mempool.fetchedAt ?? Date.now(),
  };
  return { kind: "ok", prepared: { scenario, real, startHeight: scenario.chain.height } };
}

/** The "Recreate in sandbox" button, with its short explanation and any message. */
export function RecreateButton({ known, onOpen }: { known: RecreateKnown; onOpen: (p: PreparedScenario) => void }) {
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const nextSignal = useLatestSignal();
  async function go() {
    const signal = nextSignal();
    setBusy(true);
    setText(null);
    setError(null);
    try {
      const outcome = await prepare(known, signal);
      if (signal.aborted) return;
      if (outcome.kind === "ok") onOpen(outcome.prepared);
      else setText(outcome.text);
    } catch (e) {
      if (!signal.aborted) setError(RECREATE_FAILED(e instanceof Error ? e.message : String(e)));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  return (
    <div className="recreate">
      <p className="small">
        {RECREATE_HELP}{" "}
        <button onClick={() => void go()} disabled={busy}>
          {busy ? RECREATE_BUSY : RECREATE_BUTTON}
        </button>
      </p>
      {text && <p className="small">{text}</p>}
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/**
 * The scenario's card in the sandbox: the situation, how the model differs from the real payment, where the lookalike is,
 * and what it takes to move it up. `payment` is the lookalike as it is now (it changes when it is replaced).
 */
export function ScenarioCard({
  chain,
  prepared,
  payment,
  onReplaced,
  onOpenExperiment,
}: {
  chain: SandboxChain;
  prepared: PreparedScenario;
  payment: Payment;
  onReplaced: (p: Payment) => void;
  onOpenExperiment?: (id: string) => void;
}) {
  const { scenario, real } = prepared;
  const [rate, setRate] = useState("");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const id = txidOf(payment.tx);
  const version = chain.version;

  const view = useMemo(() => {
    const confirmed = chain.getTransaction(id);
    if (confirmed && confirmed.height !== null) return { kind: "mined" as const, height: confirmed.height };
    if (!chain.mempool.has(id)) return { kind: "gone" as const };
    const block = projectedBlocks(chain).get(id) ?? null;
    // The "within an hour" line is shown only when the lookalike is further back than that, so only worked out then.
    return {
      kind: "waiting" as const,
      block,
      next: cheapestBump(chain, scenario.wallet, payment, 1),
      hour: block === null || block > 6 ? cheapestBump(chain, scenario.wallet, payment, 6) : null,
    };
    // `version` changes whenever the chain does.
  }, [chain, id, version]);

  function bump() {
    setResult(null);
    const asked = Number(rate);
    if (!(asked > 0)) {
      setResult({ ok: false, text: BUMP_NO_RATE });
      return;
    }
    try {
      const bumped = bumpFee(chain, scenario.wallet, payment, asked);
      const v = chain.submitTransaction(bumped.tx);
      if (!v.ok) {
        setResult({ ok: false, text: v.reason });
        return;
      }
      onReplaced(bumped);
      setResult({ ok: true, text: bumpDone(bumped.feeRate, bumped.fee, projectedBlocks(chain).get(v.txid) ?? null) });
    } catch (e) {
      setResult({ ok: false, text: e instanceof WalletError ? e.message : String(e) });
    }
  }

  const notes = [relativesNote(real), rangeNote(scenario.plan), ...scenario.notes.map(noteText)].filter((n): n is string => !!n);
  const crowd = scenario.aheadCount + scenario.behindCount;

  return (
    <div className="card scenario">
      <h3>{scenarioTitle(real)}</h3>
      <p>{scenarioIntro(real, scenario.plan)}</p>
      {notes.length > 0 && (
        <ul className="small">
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      <details className="glossary">
        <summary>How the model works</summary>
        <p>{howItWorks(scenario.plan, crowd, real)}</p>
      </details>

      <dl className="observations">
        <div>
          <dt>{POSITION_LABEL}</dt>
          <dd>
            <code title={id}>{id.slice(0, 12)}…</code>{" "}
            {view.kind === "mined" ? minedText(view.height, view.height - prepared.startHeight) : positionText(view.kind === "waiting" ? view.block : null, view.kind)}
          </dd>
        </div>
        {view.kind === "waiting" && (
          <>
            <div>
              <dt>{NEXT_BLOCK_LABEL}</dt>
              <dd>{bumpText(view.next, 1)}</dd>
            </div>
            {view.hour?.kind === "bump" && view.next.kind === "bump" && view.hour.rate < view.next.rate && (
              <div>
                <dt>{HOUR_LABEL}</dt>
                <dd>{bumpText(view.hour, 6)}</dd>
              </div>
            )}
          </>
        )}
      </dl>
      {view.kind === "waiting" && (
        <>
          <p className="small">{READOUT_HELP}</p>
          <div className="row">
            <label>
              {BUMP_LABEL} <input className="narrow" value={rate} onChange={(e) => setRate(e.target.value)} aria-label="New fee rate in satoshis per virtual byte" placeholder={view.next.kind === "bump" ? String(view.next.rate) : ""} /> sat/vB
            </label>
            <button onClick={bump}>{BUMP_BUTTON}</button>
          </div>
        </>
      )}
      {result && <div className={`verdict ${result.ok ? "ok" : "bad"}`}>{result.text}</div>}
      {view.kind === "waiting" && (
        <p className="small">
          {CPFP_POINTER} {onOpenExperiment && <button className="link" onClick={() => onOpenExperiment("rescue-stuck-payment")}>{CPFP_POINTER_BUTTON}</button>}
        </p>
      )}
      <p className="small">{REAL_LINK}</p>
    </div>
  );
}
