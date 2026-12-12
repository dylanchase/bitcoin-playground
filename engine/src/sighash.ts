import { concatBytes, hexToBytes, reverseBytes } from "./bytes";
import { sha256d } from "./hash";
import { ByteWriter } from "./reader";
import { serializeTransaction, type Transaction, type TxInput, type TxOutput } from "./transaction";

export const SIGHASH_ALL = 0x01;
export const SIGHASH_NONE = 0x02;
export const SIGHASH_SINGLE = 0x03;
export const SIGHASH_ANYONECANPAY = 0x80;

/**
 * The legacy (pre-SegWit) signature hash: what an ECDSA signature actually signs.
 *
 * A signature does not sign "the transaction". It signs a modified copy of it:
 * every input's script is blanked except the one being signed, which gets the
 * script being satisfied (`scriptCode`) instead. The hash type then decides
 * which inputs and outputs are committed to.
 *
 * Returns 32 bytes in internal byte order, ready to hand to ECDSA verify.
 */
export function legacySignatureHash(
  tx: Transaction,
  inputIndex: number,
  scriptCode: Uint8Array,
  hashType: number,
): Uint8Array {
  const base = hashType & 0x1f;
  const anyoneCanPay = (hashType & SIGHASH_ANYONECANPAY) !== 0;

  // Two famous quirks, kept for consensus compatibility: signing an input or an
  // output that does not exist "succeeds" by hashing the number 1.
  if (inputIndex >= tx.inputs.length || (base === SIGHASH_SINGLE && inputIndex >= tx.outputs.length)) {
    const one = new Uint8Array(32);
    one[0] = 1;
    return one;
  }

  const noSequenceForOthers = base === SIGHASH_NONE || base === SIGHASH_SINGLE;
  const sourceInputs = anyoneCanPay ? [[inputIndex, tx.inputs[inputIndex]!] as const] : tx.inputs.map((input, i) => [i, input] as const);

  const inputs: TxInput[] = sourceInputs.map(([i, input]) => ({
    ...input,
    scriptSig: i === inputIndex ? scriptCode : new Uint8Array(),
    sequence: i !== inputIndex && noSequenceForOthers ? 0 : input.sequence,
    witness: [],
  }));

  let outputs: TxOutput[];
  if (base === SIGHASH_NONE) {
    outputs = [];
  } else if (base === SIGHASH_SINGLE) {
    // Keep outputs up to and including ours; earlier ones are blanked out.
    outputs = tx.outputs.slice(0, inputIndex + 1).map((output, i) =>
      i === inputIndex ? output : { value: -1n, scriptPubKey: new Uint8Array() },
    );
  } else {
    outputs = tx.outputs;
  }

  const modified: Transaction = { version: tx.version, inputs, outputs, lockTime: tx.lockTime };
  const preimage = new ByteWriter()
    .writeBytes(serializeTransaction(modified, { withWitness: false }))
    .writeUint32(hashType >>> 0)
    .toBytes();
  return sha256d(preimage);
}

const ZERO_HASH = new Uint8Array(32);

/**
 * The SegWit v0 signature hash (BIP143).
 *
 * Unlike the legacy algorithm, this one hashes the transaction's parts once
 * (prevouts, sequences, outputs) and reuses those digests for every input, so
 * signing N inputs is linear instead of quadratic. It also commits to the
 * *amount* being spent, which lets hardware wallets verify the fee without
 * seeing the previous transactions.
 */
export function segwitV0SignatureHash(
  tx: Transaction,
  inputIndex: number,
  scriptCode: Uint8Array,
  value: bigint,
  hashType: number,
): Uint8Array {
  const input = tx.inputs[inputIndex];
  if (!input) throw new Error("no such input");

  const base = hashType & 0x1f;
  const anyoneCanPay = (hashType & SIGHASH_ANYONECANPAY) !== 0;
  const single = base === SIGHASH_SINGLE;
  const none = base === SIGHASH_NONE;

  const outpoint = (i: TxInput) =>
    new ByteWriter().writeBytes(reverseBytes(hexToBytes(i.prevTxid))).writeUint32(i.vout).toBytes();
  const serializeOutput = (o: TxOutput) =>
    new ByteWriter().writeInt64(o.value).writeVarBytes(o.scriptPubKey).toBytes();

  const hashPrevouts = anyoneCanPay ? ZERO_HASH : sha256d(concatBytes(...tx.inputs.map(outpoint)));

  const hashSequence =
    anyoneCanPay || single || none
      ? ZERO_HASH
      : sha256d(concatBytes(...tx.inputs.map((i) => new ByteWriter().writeUint32(i.sequence).toBytes())));

  let hashOutputs: Uint8Array = ZERO_HASH;
  if (!single && !none) {
    hashOutputs = sha256d(concatBytes(...tx.outputs.map(serializeOutput)));
  } else if (single && inputIndex < tx.outputs.length) {
    hashOutputs = sha256d(serializeOutput(tx.outputs[inputIndex]!));
  }

  return sha256d(
    new ByteWriter()
      .writeInt32(tx.version)
      .writeBytes(hashPrevouts)
      .writeBytes(hashSequence)
      .writeBytes(outpoint(input))
      .writeVarBytes(scriptCode)
      .writeInt64(value)
      .writeUint32(input.sequence)
      .writeBytes(hashOutputs)
      .writeUint32(tx.lockTime)
      .writeUint32(hashType >>> 0)
      .toBytes(),
  );
}
