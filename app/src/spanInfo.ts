import {
  bytesToHex,
  scriptToAsm,
  type Span,
  type Transaction,
} from "@playground/engine";
import { SPAN_TEXT, describeLockTime } from "./content/transaction";
import { formatBtc, shortHex } from "./format";

export interface SpanInfo {
  label: string;
  text: string;
  /** The decoded value of these bytes, in words or numbers. */
  value: string;
}

/** A colour group, so bytes belonging to the same input or output look related. */
export function spanGroup(span: Span): string {
  const n = (span.index ?? 0) % 4;
  switch (span.name) {
    case "prev_txid":
    case "prev_vout":
    case "scriptsig_length":
    case "scriptsig":
    case "sequence":
      return `in-${n}`;
    case "value":
    case "scriptpubkey_length":
    case "scriptpubkey":
      return `out-${n}`;
    case "witness_count":
    case "witness_item_length":
    case "witness_item":
      return `wit-${n}`;
    default:
      return "meta";
  }
}

export function describeSpan(span: Span, tx: Transaction, bytes: Uint8Array): SpanInfo {
  const text = SPAN_TEXT[span.name];
  const i = span.index ?? 0;
  const raw = bytes.slice(span.start, span.end);
  const input = tx.inputs[i];
  const output = tx.outputs[i];

  let value = "";
  switch (span.name) {
    case "version": value = String(tx.version); break;
    case "marker": value = "00"; break;
    case "flag": value = "01"; break;
    case "input_count": value = String(tx.inputs.length); break;
    case "output_count": value = String(tx.outputs.length); break;
    case "prev_txid": value = input?.prevTxid ?? ""; break;
    case "prev_vout": value = String(input?.vout); break;
    case "scriptsig_length": value = `${input?.scriptSig.length} bytes`; break;
    case "scriptsig": value = input && input.scriptSig.length > 0 ? scriptToAsm(input.scriptSig) : "(empty)"; break;
    case "sequence": value = (input?.sequence ?? 0).toString(16).padStart(8, "0"); break;
    case "value": value = output ? `${formatBtc(output.value)} BTC (${output.value} satoshis)` : ""; break;
    case "scriptpubkey_length": value = `${output?.scriptPubKey.length} bytes`; break;
    case "scriptpubkey": value = output ? scriptToAsm(output.scriptPubKey) : ""; break;
    case "witness_count": value = String(input?.witness.length); break;
    case "witness_item_length": value = `${input?.witness[span.item ?? 0]?.length} bytes`; break;
    case "witness_item": value = shortHex(bytesToHex(raw), 24); break;
    case "locktime": value = `${tx.lockTime} (${describeLockTime(tx.lockTime)})`; break;
  }

  return {
    label: text ? text.label(span.index, span.item) : span.name,
    text: text?.text ?? "",
    value,
  };
}

/** Background colour for a group: blues for inputs, oranges for outputs, purples for witness data. */
export function spanColor(group: string): string {
  const n = Number(group.split("-")[1] ?? 0);
  if (group.startsWith("in-")) return `hsl(${205 + n * 14} 70% ${48 + n * 3}% / 0.45)`;
  if (group.startsWith("out-")) return `hsl(${28 + n * 14} 85% ${50 + n * 3}% / 0.45)`;
  if (group.startsWith("wit-")) return `hsl(${280 + n * 14} 55% ${55 + n * 3}% / 0.45)`;
  return "hsl(0 0% 55% / 0.35)";
}
