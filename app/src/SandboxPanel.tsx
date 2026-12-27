import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import {
  buildChild,
  buildPayment,
  CROWD_SCRIPTS,
  LOOKALIKE_RECIPIENTS,
  createMultisigWallet,
  projectMempool,
  createWallet,
  signalsReplaceable,
  spendableCoins,
  WalletError,
  walletBalance,
  type ChildPayment,
  type Payment,
  type SandboxChain,
  type Wallet,
} from "@playground/sim";
import { bytesToHex as hex, txid as txidOf } from "@playground/engine";
import {
  BLOCK_COLUMN,
  BLOCK_COLUMN_HELP,
  BLOCK_LATER,
  CHILD,
  childMaths,
  childSent,
  CROWD_NAME,
  DATA_OUTPUT,
  DOUBLE_SPEND_HELP,
  EFFECTIVE_COLUMN,
  EFFECTIVE_HELP,
  feeHelp,
  lastPaymentSignal,
  moreOutputs,
  OWN_RATE_COLUMN,
  OWN_RATE_HELP,
  PACKAGE_NOTE,
  SOMEONE,
  spentBy,
  RBF_LABELS,
  RBF_RULES,
  REPLACEABLE_HELP,
  SHARED_WALLET_HELP,
  SANDBOX_INTRO,
  SANDBOX_STEPS,
  waitsFor,
  staleSetAside,
} from "./content/sandbox";
import { formatRate } from "./content/feeMarket";
import { formatBtc, shortHex } from "./format";
import { ScenarioCard, type PreparedScenario } from "./Recreate";

/** Single-key wallets, then wallets that several people share. */
export const PERSONAL_WALLETS: Wallet[] = [createWallet("alice"), createWallet("bob"), createWallet("carol"), createWallet("alice", "p2pkh")];
export const SHARED_WALLETS: Wallet[] = [
  createWallet("carol", "p2tr"),
  createMultisigWallet(["alice", "bob"], 2),
  createMultisigWallet(["alice", "bob", "carol"], 2),
  createMultisigWallet(["alice", "bob", "carol"], 2, "p2tr"),
];
export const SANDBOX_WALLETS: Wallet[] = [...PERSONAL_WALLETS, ...SHARED_WALLETS];
const byName = (name: string) => SANDBOX_WALLETS.find((w) => w.name === name)!;

/** Redraws the component whenever the chain changes. */
export function useChain(chain: SandboxChain): number {
  const subscribe = useCallback((fn: () => void) => chain.subscribe(fn), [chain]);
  return useSyncExternalStore(subscribe, () => chain.version);
}

/** "1.5" or "0.00012" to satoshis, exactly. */
function parseBtc(text: string): bigint {
  const clean = text.trim();
  if (!/^\d*\.?\d{0,8}$/.test(clean) || clean === "" || clean === ".") throw new WalletError("Enter an amount in bitcoin, like 1.5 or 0.001 (up to 8 decimal places).");
  const [whole = "0", frac = ""] = clean.split(".");
  return BigInt(whole || "0") * 100_000_000n + BigInt(frac.padEnd(8, "0"));
}

type Outcome =
  | { kind: "sent"; payment: Payment; txid: string; replaced?: number }
  | { kind: "rejected"; reason: string; what: string }
  | { kind: "error"; message: string };

export function SandboxPanel({
  chain,
  onReset,
  onDecode,
  onOpenExperiment,
  onOpenBlocks,
  scenario,
}: {
  chain: SandboxChain;
  onReset: () => void;
  onDecode: (txid: string) => void;
  /** Opens one of the guided experiments, by id. */
  onOpenExperiment?: (id: string) => void;
  /** Opens the sandbox Blocks tab, where stale blocks are listed. */
  onOpenBlocks?: () => void;
  /** A recreated real situation playing on this chain, if any. */
  scenario?: PreparedScenario | null;
}) {
  useChain(chain);
  const [miner, setMiner] = useState("alice");
  const [from, setFrom] = useState(scenario?.scenario.wallet.name ?? "alice");
  const [to, setTo] = useState("bob");
  const [custom, setCustom] = useState("");
  const [amount, setAmount] = useState("1");
  const [feeRate, setFeeRate] = useState("2");
  const [replaceable, setReplaceable] = useState(true);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [last, setLast] = useState<Payment | null>(scenario?.scenario.payment ?? null);
  /** The scenario's lookalike, as it is now: a replacement takes its place. */
  const [lookalike, setLookalike] = useState<Payment | null>(scenario?.scenario.payment ?? null);
  const [signing, setSigning] = useState<Record<string, string[]>>({}); // wallet name -> who signs
  const [childCoin, setChildCoin] = useState("");
  const [childTarget, setChildTarget] = useState("20");
  const [childResult, setChildResult] = useState<{ ok: boolean; text: string } | null>(null);

  const mine = (wallet: Wallet, n: number) => {
    chain.mine(wallet.script, n);
    setOutcome(null);
    setChildResult(null);
  };

  const fromWallet = byName(from);
  const shared = fromWallet.keys.length > 1;
  const signers = signing[from] ?? fromWallet.keys.slice(0, fromWallet.required).map((k) => k.name);
  const toggleSigner = (name: string) =>
    setSigning({ ...signing, [from]: signers.includes(name) ? signers.filter((n) => n !== name) : [...signers, name] });

  function send() {
    setOutcome(null);
    try {
      const wallet = byName(from);
      const payment = buildPayment(chain, wallet, {
        to: to === "custom" ? custom : byName(to).address,
        amount: parseBtc(amount),
        feeRate: Number(feeRate) || 0,
        signers: shared ? signers : undefined,
        replaceable,
      });
      const verdict = chain.submitTransaction(payment.tx);
      if (verdict.ok) {
        setLast(payment);
        setOutcome({ kind: "sent", payment, txid: verdict.txid });
      } else setOutcome({ kind: "rejected", reason: verdict.reason, what: "The node refused the payment" });
    } catch (e) {
      setOutcome({ kind: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }

  /** Spend the same coins a second time, to a different place, paying a higher fee. */
  function doubleSpend(bigger: boolean) {
    if (!last) return;
    setOutcome(null);
    try {
      const wallet = byName(from);
      const attempt = buildPayment(chain, wallet, {
        to: wallet.address,
        amount: 1_000_000n,
        feeRate: bigger ? Math.max(Number(feeRate) * 10, 20) : Number(feeRate) || 1,
        coins: last.inputs,
        signers: shared ? signers : undefined,
        replaceable,
      });
      const verdict = chain.submitTransaction(attempt.tx);
      if (verdict.ok) {
        setLast(attempt);
        // Replacing the scenario's lookalike this way still leaves a lookalike to follow: the new version.
        if (lookalike && verdict.replaced.includes(txidOfPayment(lookalike))) setLookalike(attempt);
      }
      setOutcome(
        verdict.ok
          ? { kind: "sent", payment: attempt, txid: verdict.txid, replaced: verdict.replaced.length }
          : { kind: "rejected", reason: verdict.reason, what: "Double spend attempt refused" },
      );
    } catch (e) {
      setOutcome({ kind: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }

  const pending = last && chain.mempool.has(txidOfPayment(last));
  // When the miner would take each waiting payment, and at what rate (its package's): the same planner `mine()` uses.
  const projection = projectMempool(chain);
  const effective = (id: string) => projection.get(id)!.rate;
  // In the order the miner would take them; any further back than the projection looks, by effective rate.
  const place = (id: string) => projection.get(id)!.order ?? Infinity;
  const mempool = [...chain.mempool.values()].sort((a, b) => place(a.txid) - place(b.txid) || effective(b.txid) - effective(a.txid) || a.time - b.time);
  const spenders = new Map<string, number>();
  for (const e of chain.mempool.values()) for (const p of e.parents) spenders.set(p, (spenders.get(p) ?? 0) + 1);
  const linked = (id: string) => Math.abs(effective(id) - chain.mempool.get(id)!.feeRate) > 0.005;
  const anyLinked = mempool.some((e) => linked(e.txid));

  // Coins from waiting payments that one of these wallets can spend: what a child could pay for its parent with.
  const childCoins = [...chain.mempool.values()].flatMap((e) =>
    e.tx.outputs.flatMap((o, vout) => {
      const owner = SANDBOX_WALLETS.find((w) => hex(w.script) === hex(o.scriptPubKey));
      return owner && !chain.mempoolSpender(e.txid, vout) ? [{ key: `${e.txid}:${vout}:${owner.name}`, parent: e.txid, vout, wallet: owner, value: o.value }] : [];
    }),
  );
  // Until one is picked, the first is shown; after a child is sent the user picks again.
  const chosenCoin = childCoins.find((c) => c.key === childCoin) ?? (childResult?.ok ? undefined : childCoins[0]);
  // Built and signed only when the chain, the coin or the target changes, not on every keystroke elsewhere.
  const childPreview = useMemo((): { ok: true; child: ChildPayment } | { ok: false; message: string } | null => {
    if (!chosenCoin) return null;
    try {
      return { ok: true, child: buildChild(chain, chosenCoin.wallet, chosenCoin.parent, chosenCoin.vout, Number(childTarget)) };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
    // `chain.version` changes whenever the chain does.
  }, [chain, chain.version, chosenCoin?.key, childTarget]);
  function sendChild() {
    if (!childPreview?.ok || !chosenCoin) return;
    const child = childPreview.child;
    const verdict = chain.submitTransaction(child.tx);
    // The coin is spent now: make the next child a deliberate choice, not whichever coin comes first.
    if (verdict.ok) setChildCoin("");
    setChildResult(verdict.ok ? { ok: true, text: childSent(projectMempool(chain).get(chosenCoin.parent)?.rate ?? child.maths.packageRate) } : { ok: false, text: verdict.reason });
  }

  const nameOf = (script: Uint8Array) =>
    SANDBOX_WALLETS.find((w) => hex(w.script) === hex(script))?.name ??
    (scenario ? (LOOKALIKE_RECIPIENTS.find((w) => hex(w.script) === hex(script))?.name ?? (CROWD_SCRIPTS.some((c) => hex(c) === hex(script)) ? CROWD_NAME : undefined)) : undefined);
  const lookalikeId = lookalike ? txidOfPayment(lookalike) : null;

  return (
    <section>
      <h2>Your private chain</h2>
      <p>{SANDBOX_INTRO}</p>
      <details className="glossary">
        <summary>How it works, in four steps</summary>
        <dl>
          {SANDBOX_STEPS.map((s) => (
            <div key={s.title}>
              <dt>{s.title}</dt>
              <dd>{s.text}</dd>
            </div>
          ))}
        </dl>
      </details>

      <div className="row">
        <strong>Block {chain.height.toLocaleString("en-US")}</strong>
        <span className="small">{chain.mempool.size} waiting in the mempool</span>
        {chain.reorgs.length > 0 && (
          <span className="small bad-text">
            Reorganized {chain.reorgs.length} time{chain.reorgs.length === 1 ? "" : "s"};{" "}
            {onOpenBlocks ? (
              <button className="link" onClick={onOpenBlocks}>
                {staleSetAside(chain.staleBlocks().length)}
              </button>
            ) : (
              staleSetAside(chain.staleBlocks().length)
            )}
          </span>
        )}
        {!chain.fullRbf && (
          <span className="small">
            {RBF_LABELS.optInActive} <button className="link" onClick={() => (chain.fullRbf = true)}>{RBF_LABELS.switchToFull}</button>
          </span>
        )}
        <button onClick={onReset}>Start over</button>
      </div>

      {scenario && lookalike && (
        <ScenarioCard
          chain={chain}
          prepared={scenario}
          payment={lookalike}
          onOpenExperiment={onOpenExperiment}
          onReplaced={(p) => {
            setLookalike(p);
            setLast(p);
          }}
        />
      )}

      <h3>Wallets</h3>
      <div className="wallets">{PERSONAL_WALLETS.map((w) => <WalletCard key={w.name} chain={chain} wallet={w} />)}</div>
      <h3>Shared wallets</h3>
      <p className="small">{SHARED_WALLET_HELP}</p>
      <div className="wallets">{SHARED_WALLETS.map((w) => <WalletCard key={w.name} chain={chain} wallet={w} />)}</div>
      <p className="small">These keys are public test keys: anyone can work out alice's private key. Never send real bitcoin to these addresses.</p>

      <h3>Mine</h3>
      <div className="row">
        <label>
          Pay the reward to{" "}
          <select value={miner} onChange={(e) => setMiner(e.target.value)}>
            {SANDBOX_WALLETS.map((w) => <option key={w.name}>{w.name}</option>)}
          </select>
        </label>
        <button onClick={() => mine(byName(miner), 1)}>Mine a block</button>
        <button onClick={() => mine(byName(miner), 10)}>Mine 10</button>
        <button onClick={() => mine(byName("alice"), 101)}>Give alice spendable coins</button>
      </div>

      <h3>Send a payment</h3>
      <div className="row">
        <label>From <select value={from} onChange={(e) => setFrom(e.target.value)}>{SANDBOX_WALLETS.map((w) => <option key={w.name}>{w.name}</option>)}</select></label>
        <label>To <select value={to} onChange={(e) => setTo(e.target.value)}>{SANDBOX_WALLETS.map((w) => <option key={w.name}>{w.name}</option>)}<option value="custom">an address…</option></select></label>
        {to === "custom" && <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="bcrt1…" aria-label="Destination address" spellCheck={false} />}
        <label>Amount <input className="narrow" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount in bitcoin" /> BTC</label>
        <label>Fee <input className="narrow" value={feeRate} onChange={(e) => setFeeRate(e.target.value)} aria-label="Fee rate in satoshis per virtual byte" /> sat/vB</label>
        <label title={REPLACEABLE_HELP}>
          <input type="checkbox" checked={replaceable} onChange={(e) => setReplaceable(e.target.checked)} /> {RBF_LABELS.checkbox}
        </label>
        <button onClick={send}>Send</button>
      </div>
      {shared && (
        <div className="row">
          <span>
            {fromWallet.name} needs {fromWallet.required} of {fromWallet.keys.length} signatures. Who signs?
          </span>
          {fromWallet.keys.map((k) => (
            <label key={k.name}>
              <input type="checkbox" checked={signers.includes(k.name)} onChange={() => toggleSigner(k.name)} /> {k.name}
            </label>
          ))}
          {signers.length < fromWallet.required && <span className="small bad-text">Not enough: the node should refuse this.</span>}
        </div>
      )}
      <details className="glossary"><summary>What is a fee?</summary><p>{feeHelp(chain.minRelayFeeRate)}</p></details>

      {outcome?.kind === "sent" && (
        <div className="verdict ok">
          <strong>{outcome.replaced ? `Replaced the pending payment (${outcome.replaced} removed from the mempool), and waiting.` : "Sent, and waiting in the mempool."}</strong> {outcome.payment.inputs.length} coin{outcome.payment.inputs.length === 1 ? "" : "s"} in,{" "}
          {outcome.payment.tx.outputs.length} output{outcome.payment.tx.outputs.length === 1 ? "" : "s"} out
          {outcome.payment.changeIndex !== null ? " (one of them is your change)" : " (no change: what was left over became fee)"}. Fee:{" "}
          {outcome.payment.fee.toLocaleString("en-US")} sat ({outcome.payment.feeRate.toFixed(1)} sat/vB). It is not confirmed until a block includes it.{" "}
          <button onClick={() => onDecode(outcome.txid)}>Decode it</button>
        </div>
      )}
      {outcome?.kind === "rejected" && (
        <div className="verdict bad">
          <strong>{outcome.what}.</strong> {outcome.reason}
        </div>
      )}
      {outcome?.kind === "error" && (
        <div className="verdict bad">
          <strong>Could not build that payment.</strong> {outcome.message}
        </div>
      )}

      <h3>Mempool</h3>
      {mempool.length === 0 ? (
        <p className="small">Empty. Send a payment and it will wait here until you mine a block.</p>
      ) : (
        <table className="spans">
          <thead>
            <tr><th>Transaction</th><th>From → to</th><th>Fee</th><th title={OWN_RATE_HELP}>{OWN_RATE_COLUMN}</th><th title={EFFECTIVE_HELP}>{EFFECTIVE_COLUMN}</th><th>Size</th>{scenario && <th>{BLOCK_COLUMN}</th>}<th /></tr>
          </thead>
          <tbody>
            {mempool.map((e) => (
              <tr key={e.txid} className={e.txid === lookalikeId ? "on" : undefined}>
                <td>
                  <code title={e.txid}>{shortHex(e.txid, 8)}</code>
                  {e.parents.length > 0 && <div className="small">{waitsFor(e.parents.map((p) => shortHex(p, 8)))}</div>}
                  {spenders.has(e.txid) && <div className="small">{spentBy(spenders.get(e.txid)!)}</div>}
                </td>
                <td>
                  {e.tx.inputs.length} in → {describeOutputs(e.tx.outputs, nameOf)}
                </td>
                <td>{e.fee.toLocaleString("en-US")} sat</td>
                <td title={OWN_RATE_HELP}>{formatRate(e.feeRate)}</td>
                <td title={EFFECTIVE_HELP}>{linked(e.txid) ? <strong>{formatRate(effective(e.txid))}</strong> : formatRate(effective(e.txid))}</td>
                <td>{e.vsize} vB</td>
                {scenario && <td title={BLOCK_COLUMN_HELP}>{projection.get(e.txid)!.block ?? BLOCK_LATER}</td>}
                <td><button onClick={() => onDecode(e.txid)}>Decode</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {anyLinked && <p className="small">{PACKAGE_NOTE}</p>}

      {chain.mempool.size > 0 && (
        <>
          <h3>{CHILD.heading}</h3>
          <p>{CHILD.help}</p>
          {childCoins.length === 0 ? (
            <p className="small">{CHILD.none}</p>
          ) : (
            <>
              <div className="row">
                <label>
                  {CHILD.coinLabel}{" "}
                  <select value={chosenCoin?.key ?? ""} onChange={(e) => { setChildCoin(e.target.value); setChildResult(null); }}>
                    {!chosenCoin && <option value="" disabled>{CHILD.pickAgain}</option>}
                    {childCoins.map((c) => (
                      <option key={c.key} value={c.key}>{CHILD.coinOption(c.wallet.name, formatBtc(c.value), shortHex(c.parent, 8))}</option>
                    ))}
                  </select>
                </label>
                <label>
                  {CHILD.targetLabel} <input className="narrow" value={childTarget} onChange={(e) => { setChildTarget(e.target.value); setChildResult(null); }} aria-label={CHILD.targetAria} /> sat/vB
                </label>
                <button onClick={sendChild} disabled={!childPreview?.ok}>{CHILD.button}</button>
              </div>
              {childPreview && <p className={childPreview.ok ? "small" : "small bad-text"}>{childPreview.ok ? childMaths(childPreview.child.maths) : childPreview.message}</p>}
            </>
          )}
          {childResult && <div className={`verdict ${childResult.ok ? "ok" : "bad"}`}>{childResult.text}</div>}
        </>
      )}

      {pending && (
        <>
          <h3>Try to cheat</h3>
          <p>{DOUBLE_SPEND_HELP}</p>
          <p className="small">
            {lastPaymentSignal(signalsReplaceable(last.tx))}
          </p>
          <fieldset className="row">
            <legend>{RBF_LABELS.legend}</legend>
            {(["full", "optIn"] as const).map((rule) => (
              <label key={rule} title={RBF_RULES[rule].text}>
                <input type="radio" name="rbf-rule" checked={chain.fullRbf === (rule === "full")} onChange={() => (chain.fullRbf = rule === "full")} /> {RBF_RULES[rule].label}
              </label>
            ))}
          </fieldset>
          <p className="small">{RBF_RULES[chain.fullRbf ? "full" : "optIn"].text}</p>
          <div className="row">
            <button onClick={() => doubleSpend(false)}>Spend the same coins again, same fee</button>
            <button onClick={() => doubleSpend(true)}>Spend them again to myself, with a much bigger fee</button>
          </div>
        </>
      )}
    </section>
  );
}

const txidOfPayment = (p: Payment) => txidOf(p.tx);

/** "1.0 to bob, 0.2 to alice", and past three outputs "… and 35 more". A data output (OP_RETURN) carries no coins. */
function describeOutputs(outputs: { value: bigint; scriptPubKey: Uint8Array }[], nameOf: (s: Uint8Array) => string | undefined): string {
  const one = (o: { value: bigint; scriptPubKey: Uint8Array }) => (o.scriptPubKey[0] === 0x6a ? DATA_OUTPUT : `${formatBtc(o.value)} to ${nameOf(o.scriptPubKey) ?? SOMEONE}`);
  if (outputs.length <= 3) return outputs.map(one).join(", ");
  return `${outputs.slice(0, 2).map(one).join(", ")} ${moreOutputs(outputs.length - 2)}`;
}

function WalletCard({ chain, wallet: w }: { chain: SandboxChain; wallet: Wallet }) {
  const b = walletBalance(chain, w);
  return (
    <div className="card">
      <div className="big">{w.name}</div>
      <div className="small">{w.description}</div>
      <div className="big">{formatBtc(b.spendable)} BTC</div>
      <div className="small">spendable</div>
      {b.immature > 0n && <div className="small">+ {formatBtc(b.immature)} still maturing (mining rewards need 100 blocks)</div>}
      {b.incoming > 0n && <div className="small incoming">+ {formatBtc(b.incoming)} incoming (not yet in a block)</div>}
      {b.outgoing > 0n && <div className="small outgoing">− {formatBtc(b.outgoing)} being spent (not yet in a block)</div>}
      <div className="small">{spendableCoins(chain, w).length} coin(s) to spend</div>
      <code className="addr" title={w.address}>{shortHex(w.address, 12)}</code>
    </div>
  );
}
