import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";
import {
  bytesToHex,
  concatBytes,
  hash160,
  hexToBytes,
  taggedHash,
  taprootSignatureHash,
  type PrevOutput,
  legacySignatureHash,
  segwitV0SignatureHash,
  SIGHASH_ALL,
  type Transaction,
} from "@playground/engine";

/**
 * Signs one input of a legacy (pre-SegWit) transaction.
 *
 * `scriptCode` is the locking script being satisfied. The result is what goes in a
 * scriptSig: a DER-encoded ECDSA signature followed by one byte for the hash type.
 */
export function signLegacyInput(
  tx: Transaction,
  inputIndex: number,
  scriptCode: Uint8Array,
  secretKey: Uint8Array,
  hashType: number = SIGHASH_ALL,
): Uint8Array {
  const digest = legacySignatureHash(tx, inputIndex, scriptCode, hashType);
  // lowS: modern nodes refuse to relay signatures whose S is in the upper half.
  const der = secp256k1.sign(digest, secretKey, { prehash: false, lowS: true, format: "der" });
  return concatBytes(der, Uint8Array.of(hashType));
}

/**
 * Signs one input that spends a P2WPKH output (pay to witness public key hash).
 *
 * The result is the witness: two items, the signature and the public key. SegWit signs a different
 * digest from legacy (BIP143), one that includes the amount being spent.
 */
export function signP2wpkhInput(
  tx: Transaction,
  inputIndex: number,
  value: bigint,
  secretKey: Uint8Array,
  publicKey: Uint8Array,
  hashType: number = SIGHASH_ALL,
): Uint8Array[] {
  const scriptCode = p2pkhScript(hash160(publicKey)); // BIP143: a P2WPKH input signs as if it were P2PKH
  const digest = segwitV0SignatureHash(tx, inputIndex, scriptCode, value, hashType);
  const der = secp256k1.sign(digest, secretKey, { prehash: false, lowS: true, format: "der" });
  return [concatBytes(der, Uint8Array.of(hashType)), publicKey];
}

/** OP_DUP OP_HASH160 <20 bytes> OP_EQUALVERIFY OP_CHECKSIG */
export function p2pkhScript(hash: Uint8Array): Uint8Array {
  return concatBytes(Uint8Array.of(0x76, 0xa9, 0x14), hash, Uint8Array.of(0x88, 0xac));
}

/** OP_0 <20 bytes> */
export function p2wpkhScript(hash: Uint8Array): Uint8Array {
  return concatBytes(Uint8Array.of(0x00, 0x14), hash);
}

const ECDSA = { prehash: false, lowS: true, format: "der" } as const;

/**
 * One signature for a P2WSH input. `witnessScript` is the script being satisfied (here, a multisig script): BIP143
 * signs with it in the place where a P2WPKH input would put its key hash.
 */
export function signWitnessScriptInput(
  tx: Transaction,
  inputIndex: number,
  witnessScript: Uint8Array,
  value: bigint,
  secretKey: Uint8Array,
  hashType: number = SIGHASH_ALL,
): Uint8Array {
  const digest = segwitV0SignatureHash(tx, inputIndex, witnessScript, value, hashType);
  return concatBytes(secp256k1.sign(digest, secretKey, ECDSA), Uint8Array.of(hashType));
}

const ORDER = secp256k1.Point.Fn.ORDER;
const toBig = (b: Uint8Array) => BigInt(`0x${bytesToHex(b)}`);
const toBytes32 = (n: bigint) => hexToBytes(n.toString(16).padStart(64, "0"));

/**
 * The secret key behind a Taproot output key: the owner's key, adjusted by the same tweak that was added to the
 * public key (BIP341). If the key's public point has an odd y coordinate the secret is first negated, because
 * Taproot keys are always treated as having an even y.
 */
export function taprootTweakedSecret(secretKey: Uint8Array, merkleRoot?: Uint8Array): Uint8Array {
  const point = secp256k1.getPublicKey(secretKey, true);
  let d = toBig(secretKey);
  if (point[0] === 0x03) d = ORDER - d;
  const xOnly = point.slice(1);
  const t = toBig(taggedHash("TapTweak", xOnly, ...(merkleRoot ? [merkleRoot] : [])));
  return toBytes32((d + t) % ORDER);
}

const NO_NOISE = new Uint8Array(32); // BIP340 lets the signer pick the "aux" randomness: a fixed value keeps the sandbox reproducible

/** A Schnorr signature for a Taproot key-path spend: 64 bytes, and with the default hash type no extra byte. */
export function signTaprootKeyPath(
  tx: Transaction,
  inputIndex: number,
  prevouts: PrevOutput[],
  secretKey: Uint8Array,
  merkleRoot?: Uint8Array,
): Uint8Array {
  const digest = taprootSignatureHash(tx, inputIndex, prevouts, 0x00);
  return schnorr.sign(digest, taprootTweakedSecret(secretKey, merkleRoot), NO_NOISE);
}

/** A Schnorr signature for one key inside a tapscript leaf (BIP342). The leaf hash is part of what is signed. */
export function signTapscript(
  tx: Transaction,
  inputIndex: number,
  prevouts: PrevOutput[],
  leafHash: Uint8Array,
  secretKey: Uint8Array,
): Uint8Array {
  const digest = taprootSignatureHash(tx, inputIndex, prevouts, 0x00, { leafHash });
  return schnorr.sign(digest, secretKey, NO_NOISE);
}
