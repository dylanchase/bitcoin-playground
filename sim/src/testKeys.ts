import { secp256k1 } from "@noble/curves/secp256k1.js";
import { hash160, sha256 } from "@playground/engine";

/**
 * Named keys for experiments. They are derived from their names, so everyone's
 * "alice" is the same key. That makes experiments reproducible and shareable.
 *
 * It also makes them completely public. NEVER send real bitcoin to these keys:
 * anyone can compute the private key, and coins sent there would be stolen at once.
 */
export const TEST_KEY_NAMES = ["alice", "bob", "carol", "dave", "eve"] as const;
export type TestKeyName = (typeof TEST_KEY_NAMES)[number];

export interface TestKey {
  name: TestKeyName;
  secretKey: Uint8Array;
  /** Compressed public key, 33 bytes. */
  publicKey: Uint8Array;
  /** HASH160 of the public key: the 20 bytes inside a P2PKH or P2WPKH address. */
  publicKeyHash: Uint8Array;
}

const cache = new Map<TestKeyName, TestKey>();

export function isTestKeyName(name: string): name is TestKeyName {
  return (TEST_KEY_NAMES as readonly string[]).includes(name);
}

export function testKey(name: TestKeyName): TestKey {
  let key = cache.get(name);
  if (!key) {
    const secretKey = sha256(new TextEncoder().encode(`bitcoin-playground test key: ${name}`));
    const publicKey = secp256k1.getPublicKey(secretKey, true);
    key = { name, secretKey, publicKey, publicKeyHash: hash160(publicKey) };
    cache.set(name, key);
  }
  return key;
}
