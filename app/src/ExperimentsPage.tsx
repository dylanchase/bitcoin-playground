import { useEffect, useState } from "react";
import { EXPERIMENTS, ExperimentRun, type Experiment, type SandboxChain } from "@playground/sim";

/** The list of experiments, and the page for playing one. `request` opens a given experiment (each new `n` opens it again). */
export function ExperimentsPage({
  onOpenChain,
  request,
  onRequestHandled,
}: {
  onOpenChain: (chain: SandboxChain) => void;
  request?: { id: string; n: number } | null;
  onRequestHandled?: () => void;
}) {
  const [run, setRun] = useState<ExperimentRun | null>(null);
  const [, redraw] = useState(0);
  const [guess, setGuess] = useState<number | null>(null);
  useEffect(() => {
    if (!request) return;
    const wanted = EXPERIMENTS.find((e) => e.id === request.id);
    if (wanted) {
      setRun(new ExperimentRun(wanted as Experiment));
      setGuess(null);
    }
    onRequestHandled?.();
  }, [request?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!run) {
    return (
      <section>
        <h2>Experiments</h2>
        <p>
          Short guided tries on your own private chain. Each one asks you to guess what will happen, makes it happen for real, shows what
          the network did, and explains why. Guessing wrong is the point: that is where the learning is.
        </p>
        <div className="wallets">
          {EXPERIMENTS.map((e) => (
            <div className="card" key={e.id}>
              <div className="big">{e.title}</div>
              <p>{e.summary}</p>
              <div className="small">You will meet: {e.teaches.join(", ")}.</div>
              <button
                onClick={() => {
                  setRun(new ExperimentRun(e as Experiment));
                  setGuess(null);
                }}
              >
                Start
              </button>
            </div>
          ))}
        </div>
      </section>
    );
  }

  const step = run.current;
  const act = () => {
    run.act(step?.predict ? guess ?? undefined : undefined);
    setGuess(null);
    redraw((n) => n + 1);
  };

  return (
    <section>
      <div className="row">
        <h2 style={{ margin: 0 }}>{run.experiment.title}</h2>
        <button onClick={() => setRun(null)}>All experiments</button>
        <button
          onClick={() => {
            setRun(new ExperimentRun(run.experiment));
            setGuess(null);
          }}
        >
          Start over
        </button>
      </div>
      <p className="small">
        Step {Math.min(run.history.length + 1, run.experiment.steps.length)} of {run.experiment.steps.length}
      </p>

      {run.history.map((h, i) => (
        <div className="card experiment-done" key={i}>
          <div className="big">{i + 1}. {h.step.title}</div>
          {h.step.predict && h.guess !== undefined && (
            <p className={h.guess === h.step.predict.answer ? "ok-text" : "bad-text"}>
              <strong>{h.guess === h.step.predict.answer ? "✓ You guessed right." : "✗ Not quite."}</strong> You said: "{h.step.predict.options[h.guess]}". {h.step.predict.why}
            </p>
          )}
          <dl className="observations">
            {h.observations.map((o, k) => (
              <div key={k}>
                <dt>{o.label}</dt>
                <dd className={o.tone === "good" ? "ok-text" : o.tone === "bad" ? "bad-text" : ""}>{o.value}</dd>
              </div>
            ))}
          </dl>
          <p>{h.step.explain}</p>
        </div>
      ))}

      {step ? (
        <div className="card experiment-now">
          <div className="big">{run.history.length + 1}. {step.title}</div>
          <p>{step.intro}</p>
          {step.predict && (
            <fieldset>
              <legend><strong>Your guess:</strong> {step.predict.question}</legend>
              {step.predict.options.map((o, i) => (
                <label key={i} className="option">
                  <input type="radio" name="guess" checked={guess === i} onChange={() => setGuess(i)} /> {o}
                </label>
              ))}
            </fieldset>
          )}
          <button onClick={act} disabled={!!step.predict && guess === null}>
            {step.predict && guess === null ? "Make a guess first" : step.button}
          </button>
        </div>
      ) : (
        <div className="verdict ok">
          <strong>Done.</strong> The chain from this experiment is still here.{" "}
          <button onClick={() => onOpenChain(run.ctx.chain)}>Keep playing on this chain</button>{" "}
          <button onClick={() => setRun(null)}>Try another experiment</button>
        </div>
      )}
    </section>
  );
}
