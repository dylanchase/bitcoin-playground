import { secp256k1 } from "@noble/curves/secp256k1.js";
import {
  concatBytes,
  legacySignatureHash,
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
