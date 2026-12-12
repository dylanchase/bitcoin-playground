import { ripemd160 } from "@noble/hashes/legacy.js";
import { sha256 as nobleSha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, reverseBytes } from "./bytes";

export function sha256(data: Uint8Array): Uint8Array {
  return nobleSha256(data);
}

/** Double SHA-256, Bitcoin's workhorse hash (txids, block hashes, merkle nodes). */
export function sha256d(data: Uint8Array): Uint8Array {
  return nobleSha256(nobleSha256(data));
}

/** RIPEMD-160 of SHA-256: the 20-byte hash inside most addresses (P2PKH, P2SH, P2WPKH). */
export function hash160(data: Uint8Array): Uint8Array {
  return ripemd160(nobleSha256(data));
}

/**
 * Hashes are stored in "internal" byte order but shown to humans reversed.
 * This is why a block hash starts with leading zeros on screen.
 */
export function hashToDisplayHex(hash: Uint8Array): string {
  return bytesToHex(reverseBytes(hash));
}
