import { useMemo, useState } from "react";
import {
  bytesToHex,
  hasWitness,
  parseTransaction,
  transactionSize,
  txid,
  wtxid,
  type Transaction,
} from "@playground/engine";
import { SAMPLES } from "./samples";

function decode(hex: string): { tx: Transaction } | { error: string } {
  if (!hex.trim()) return { error: "" };
  try {
    return { tx: parseTransaction(hex.replace(/\s+/g, "")) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

export function TransactionDecoder() {
  const [hex, setHex] = useState(SAMPLES[0]!.hex);
  const result = useMemo(() => decode(hex), [hex]);

  return (
    <section>
      <h2>Decode a transaction</h2>
      <p>Paste a raw transaction in hex, or try a sample:</p>
      <div className="row">
        {SAMPLES.map((s) => (
          <button key={s.label} onClick={() => setHex(s.hex)}>
            {s.label}
          </button>
        ))}
      </div>
      <textarea
        value={hex}
        onChange={(e) => setHex(e.target.value)}
        rows={5}
        spellCheck={false}
        aria-label="Raw transaction hex"
      />

      {"error" in result ? (
        result.error && <p className="error">Could not decode: {result.error}</p>
      ) : (
        <Decoded tx={result.tx} />
      )}
    </section>
  );
}

function Decoded({ tx }: { tx: Transaction }) {
  const size = transactionSize(tx);
  const total = tx.outputs.reduce((n, o) => n + o.value, 0n);
  return (
    <div className="decoded">
      <dl>
        <dt>txid</dt>
        <dd><code>{txid(tx)}</code></dd>
        {hasWitness(tx) && (
          <>
            <dt>wtxid</dt>
            <dd><code>{wtxid(tx)}</code></dd>
          </>
        )}
        <dt>version</dt>
        <dd>{tx.version}</dd>
        <dt>size</dt>
        <dd>
          {size.size} bytes, {size.weight} weight units, {size.vsize} vbytes
        </dd>
        <dt>locktime</dt>
        <dd>{tx.lockTime}</dd>
      </dl>

      <h3>Inputs ({tx.inputs.length})</h3>
      {tx.inputs.map((input, i) => (
        <div className="card" key={i}>
          <div>Spends output #{input.vout} of</div>
          <code>{input.prevTxid}</code>
          <div>sequence {input.sequence.toString(16).padStart(8, "0")}</div>
          <div>scriptSig: <code>{bytesToHex(input.scriptSig) || "(empty)"}</code></div>
          {input.witness.length > 0 && (
            <div>
              witness: {input.witness.length} items
              {input.witness.map((item, j) => (
                <code key={j}>{bytesToHex(item)}</code>
              ))}
            </div>
          )}
        </div>
      ))}

      <h3>Outputs ({tx.outputs.length}), {formatBtc(total)} BTC in total</h3>
      {tx.outputs.map((output, i) => (
        <div className="card" key={i}>
          <div>{formatBtc(output.value)} BTC</div>
          <div>scriptPubKey: <code>{bytesToHex(output.scriptPubKey)}</code></div>
        </div>
      ))}
    </div>
  );
}

function formatBtc(sats: bigint): string {
  const whole = sats / 100_000_000n;
  const frac = (sats % 100_000_000n).toString().padStart(8, "0");
  return `${whole}.${frac}`;
}
