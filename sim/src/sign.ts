import { secp256k1 } from "@noble/curves/secp256k1.js";
import {
  concatBytes,
  hash160,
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
