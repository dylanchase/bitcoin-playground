import { bytesToHex, hexToBytes, reverseBytes } from "./bytes";
import { hashToDisplayHex, sha256d } from "./hash";
import { ByteReader, ByteWriter, type Span } from "./reader";

/**
 * A Bitcoin transaction, in the shape it has on the wire.
 *
 * `prevTxid` is in display order (the way explorers show it). On the wire
 * it is stored reversed; the parser and serializer handle that.
 */
export interface TxInput {
  prevTxid: string;
  vout: number;
  scriptSig: Uint8Array;
  sequence: number;
  /** Segwit witness stack. Empty for legacy inputs. */
  witness: Uint8Array[];
}

export interface TxOutput {
  /** Amount in satoshis. */
  value: bigint;
  scriptPubKey: Uint8Array;
}

export interface Transaction {
  version: number;
  inputs: TxInput[];
  outputs: TxOutput[];
  lockTime: number;
}

const SEGWIT_MARKER = 0x00;
const SEGWIT_FLAG = 0x01;

/** Parses a whole serialized transaction. Throws if bytes are left over. */
export function parseTransaction(data: Uint8Array | string): Transaction {
  return parseTransactionWithSpans(data).tx;
}

/** Like parseTransaction, but also reports which bytes belong to which field. */
export function parseTransactionWithSpans(data: Uint8Array | string): { tx: Transaction; spans: Span[] } {
  const reader = new ByteReader(typeof data === "string" ? hexToBytes(data) : data);
  reader.spans = [];
  const tx = readTransaction(reader);
  if (reader.remaining !== 0) {
    throw new Error(`${reader.remaining} unexpected bytes after transaction`);
  }
  return { tx, spans: reader.spans };
}

/** Reads one transaction from a reader (blocks hold many in a row). */
export function readTransaction(reader: ByteReader): Transaction {
  const version = reader.field("version", () => reader.readInt32());

  // A zero byte where the input count should be is the segwit marker: no real
  // transaction has zero inputs. The byte after it is the flag.
  let hasWitness = false;
  const countStart = reader.offset;
  let inputCount = reader.readCompactSize();
  if (inputCount === SEGWIT_MARKER) {
    reader.record("marker", countStart);
    const flag = reader.field("flag", () => reader.readUint8());
    if (flag !== SEGWIT_FLAG) throw new Error(`unknown segwit flag 0x${flag.toString(16)}`);
    hasWitness = true;
    inputCount = reader.field("input_count", () => reader.readCompactSize());
  } else {
    reader.record("input_count", countStart);
  }

  const inputs: TxInput[] = [];
  for (let i = 0; i < inputCount; i++) {
    const index = i;
    const prevTxid = reader.field("prev_txid", () => bytesToHex(reverseBytes(reader.readBytes(32))), { index });
    const vout = reader.field("prev_vout", () => reader.readUint32(), { index });
    const scriptLength = reader.field("scriptsig_length", () => reader.readCompactSize(), { index });
    const scriptSig = reader.field("scriptsig", () => reader.readBytes(scriptLength), { index });
    const sequence = reader.field("sequence", () => reader.readUint32(), { index });
    inputs.push({ prevTxid, vout, scriptSig, sequence, witness: [] });
  }

  const outputCount = reader.field("output_count", () => reader.readCompactSize());
  const outputs: TxOutput[] = [];
  for (let i = 0; i < outputCount; i++) {
    const index = i;
    const value = reader.field("value", () => reader.readInt64(), { index });
    const scriptLength = reader.field("scriptpubkey_length", () => reader.readCompactSize(), { index });
    const scriptPubKey = reader.field("scriptpubkey", () => reader.readBytes(scriptLength), { index });
    outputs.push({ value, scriptPubKey });
  }

  if (hasWitness) {
    inputs.forEach((input, index) => {
      const items = reader.field("witness_count", () => reader.readCompactSize(), { index });
      for (let item = 0; item < items; item++) {
        const length = reader.field("witness_item_length", () => reader.readCompactSize(), { index, item });
        input.witness.push(reader.field("witness_item", () => reader.readBytes(length), { index, item }));
      }
    });
    // Core rejects a segwit-format transaction whose witnesses are all empty:
    // the same transaction must have exactly one valid serialization.
    if (inputs.every((input) => input.witness.length === 0)) {
      throw new Error("segwit marker present but all witnesses are empty");
    }
  }

  return { version, inputs, outputs, lockTime: reader.field("locktime", () => reader.readUint32()) };
}

export function hasWitness(tx: Transaction): boolean {
  return tx.inputs.some((input) => input.witness.length > 0);
}

/**
 * Serializes a transaction. With `withWitness: false` you get the legacy
 * format, which is what the txid is computed from.
 */
export function serializeTransaction(tx: Transaction, { withWitness = true } = {}): Uint8Array {
  const writeWitness = withWitness && hasWitness(tx);
  const w = new ByteWriter().writeInt32(tx.version);

  if (writeWitness) w.writeUint8(SEGWIT_MARKER).writeUint8(SEGWIT_FLAG);

  w.writeCompactSize(tx.inputs.length);
  for (const input of tx.inputs) {
    w.writeBytes(reverseBytes(hexToBytes(input.prevTxid)))
      .writeUint32(input.vout)
      .writeVarBytes(input.scriptSig)
      .writeUint32(input.sequence);
  }

  w.writeCompactSize(tx.outputs.length);
  for (const output of tx.outputs) {
    w.writeInt64(output.value).writeVarBytes(output.scriptPubKey);
  }

  if (writeWitness) {
    for (const input of tx.inputs) {
      w.writeCompactSize(input.witness.length);
      for (const item of input.witness) w.writeVarBytes(item);
    }
  }

  return w.writeUint32(tx.lockTime).toBytes();
}

/** The transaction id: double SHA-256 of the serialization WITHOUT witness data. */
export function txid(tx: Transaction): string {
  return hashToDisplayHex(sha256d(serializeTransaction(tx, { withWitness: false })));
}

/** The witness txid: hashes the full serialization. Equals the txid for legacy transactions. */
export function wtxid(tx: Transaction): string {
  return hashToDisplayHex(sha256d(serializeTransaction(tx)));
}

export interface TxSize {
  /** Total serialized bytes, witness included. */
  size: number;
  /** Weight units: non-witness bytes count 4x, witness bytes 1x. */
  weight: number;
  /** Virtual size: weight / 4, rounded up. This is what fee rates are measured against. */
  vsize: number;
}

export function transactionSize(tx: Transaction): TxSize {
  const size = serializeTransaction(tx).length;
  const baseSize = serializeTransaction(tx, { withWitness: false }).length;
  const weight = baseSize * 3 + size;
  return { size, weight, vsize: Math.ceil(weight / 4) };
}

/** A coinbase transaction has one input that spends nothing: all-zero txid, vout 0xffffffff. */
export function isCoinbase(tx: Transaction): boolean {
  const input = tx.inputs[0];
  return tx.inputs.length === 1 && input!.vout === 0xffffffff && /^0+$/.test(input!.prevTxid);
}

/**
 * The fee is whatever the inputs bring in that the outputs do not take back out.
 * There is no "fee" field in a transaction: miners simply keep the difference.
 */
export function transactionFee(tx: Transaction, prevouts: { value: bigint }[]): bigint {
  if (prevouts.length !== tx.inputs.length) throw new Error("need one previous output per input");
  const inValue = prevouts.reduce((sum, p) => sum + p.value, 0n);
  const outValue = tx.outputs.reduce((sum, o) => sum + o.value, 0n);
  return inValue - outValue;
}

/** Fee rate in satoshis per virtual byte, the unit miners rank transactions by. */
export function feeRate(fee: bigint, vsize: number): number {
  return Number(fee) / vsize;
}
