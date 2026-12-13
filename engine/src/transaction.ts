import { bytesToHex, hexToBytes, reverseBytes } from "./bytes";
import { hashToDisplayHex, sha256d } from "./hash";
import { ByteReader, ByteWriter } from "./reader";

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
  const reader = new ByteReader(typeof data === "string" ? hexToBytes(data) : data);
  const tx = readTransaction(reader);
  if (reader.remaining !== 0) {
    throw new Error(`${reader.remaining} unexpected bytes after transaction`);
  }
  return tx;
}

/** Reads one transaction from a reader (blocks hold many in a row). */
export function readTransaction(reader: ByteReader): Transaction {
  const version = reader.readInt32();

  // A zero byte where the input count should be is the segwit marker: no real
  // transaction has zero inputs. The byte after it is the flag.
  let hasWitness = false;
  let inputCount = reader.readCompactSize();
  if (inputCount === SEGWIT_MARKER) {
    const flag = reader.readUint8();
    if (flag !== SEGWIT_FLAG) throw new Error(`unknown segwit flag 0x${flag.toString(16)}`);
    hasWitness = true;
    inputCount = reader.readCompactSize();
  }

  const inputs: TxInput[] = [];
  for (let i = 0; i < inputCount; i++) {
    inputs.push({
      prevTxid: bytesToHex(reverseBytes(reader.readBytes(32))),
      vout: reader.readUint32(),
      scriptSig: reader.readVarBytes(),
      sequence: reader.readUint32(),
      witness: [],
    });
  }

  const outputCount = reader.readCompactSize();
  const outputs: TxOutput[] = [];
  for (let i = 0; i < outputCount; i++) {
    outputs.push({ value: reader.readInt64(), scriptPubKey: reader.readVarBytes() });
  }

  if (hasWitness) {
    for (const input of inputs) {
      const items = reader.readCompactSize();
      for (let i = 0; i < items; i++) input.witness.push(reader.readVarBytes());
    }
    // Core rejects a segwit-format transaction whose witnesses are all empty:
    // the same transaction must have exactly one valid serialization.
    if (inputs.every((input) => input.witness.length === 0)) {
      throw new Error("segwit marker present but all witnesses are empty");
    }
  }

  return { version, inputs, outputs, lockTime: reader.readUint32() };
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
