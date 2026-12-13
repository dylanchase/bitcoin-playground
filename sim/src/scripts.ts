/**
 * Builders for the locking scripts of shared wallets.
 *
 * Nothing here signs anything. These produce the scripts that decide WHO can spend: "any 2 of these 3 keys",
 * in the old SegWit way (P2WSH) and the Taproot way.
 */
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bytesToHex, concatBytes, encodeScriptNum, sha256, tapLeafHash, taprootOutputKey, TAPSCRIPT_LEAF_VERSION } from "@playground/engine";

const OP_CHECKSIG = 0xac;
const OP_CHECKMULTISIG = 0xae;
const OP_CHECKSIGADD = 0xba;
const OP_NUMEQUAL = 0x9c;
const smallInt = (n: number) => Uint8Array.of(0x50 + n); // OP_1 .. OP_16

const push = (data: Uint8Array) => concatBytes(Uint8Array.of(data.length), data);

function checkCounts(required: number, total: number, max: number) {
  if (!Number.isInteger(required) || !Number.isInteger(total) || required < 1 || total < required || total > max) {
    throw new Error(`${required}-of-${total} is not a valid multisig: needs 1 <= required <= keys <= ${max}`);
  }
}

/** Compares public keys the way BIP67 sorts them, so the same keys always make the same address. */
export const sortKeys = (keys: Uint8Array[]) => [...keys].sort((a, b) => (bytesToHex(a) < bytesToHex(b) ? -1 : 1));

/**
 * The classic multisig script: `OP_m <key1> ... <keyn> OP_n OP_CHECKMULTISIG`.
 * To spend, m signatures are given, in the same order as their keys appear.
 */
export function multisigScript(required: number, publicKeys: Uint8Array[]): Uint8Array {
  checkCounts(required, publicKeys.length, 16);
  return concatBytes(smallInt(required), ...publicKeys.map(push), smallInt(publicKeys.length), Uint8Array.of(OP_CHECKMULTISIG));
}

/** OP_0 <sha256 of the script>: a pay-to-witness-script-hash output. Only a script with this hash can spend it. */
export function p2wshScript(witnessScript: Uint8Array): Uint8Array {
  return concatBytes(Uint8Array.of(0x00, 0x20), sha256(witnessScript));
}

/**
 * Taproot's version of multisig: `<key1> OP_CHECKSIG <key2> OP_CHECKSIGADD ... OP_m OP_NUMEQUAL`.
 * Each OP_CHECKSIGADD adds 1 to a running count if its signature is valid (an empty signature adds 0), and at the end
 * the count must equal m. Keys here are 32-byte "x-only" keys.
 */
export function tapMultisigScript(required: number, xOnlyKeys: Uint8Array[]): Uint8Array {
  checkCounts(required, xOnlyKeys.length, 16);
  if (xOnlyKeys.length < 2) throw new Error("a script-path multisig needs at least two keys");
  const parts: Uint8Array[] = [];
  xOnlyKeys.forEach((k, i) => parts.push(push(k), Uint8Array.of(i === 0 ? OP_CHECKSIG : OP_CHECKSIGADD)));
  parts.push(smallInt(required), Uint8Array.of(OP_NUMEQUAL));
  return concatBytes(...parts);
}

/** OP_1 <32-byte output key>: a pay-to-Taproot output. */
export function p2trScript(outputKey: Uint8Array): Uint8Array {
  return concatBytes(Uint8Array.of(0x51, 0x20), outputKey);
}

/**
 * A public key nobody knows the secret key of: the x coordinate of the SHA-256 of the generator point G (BIP341).
 * Using it as a Taproot "internal key" turns the key path off, so the output can only be spent through its scripts.
 * It is provably unspendable because nobody chose it: its discrete log would have to be found by luck.
 */
export const NUMS_INTERNAL_KEY: Uint8Array = sha256(secp256k1.Point.BASE.toBytes(false));

/** Everything needed to build and later spend a Taproot output whose only spending condition is one script. */
export function taprootSingleLeaf(internalKey: Uint8Array, leafScript: Uint8Array) {
  const leaf = tapLeafHash(leafScript);
  const tweaked = taprootOutputKey(internalKey, leaf);
  if (!tweaked) throw new Error("could not tweak the internal key");
  const controlBlock = concatBytes(Uint8Array.of(TAPSCRIPT_LEAF_VERSION | tweaked.parity), internalKey);
  return { outputKey: tweaked.key, script: p2trScript(tweaked.key), leafScript, controlBlock };
}

const OP_CLTV = 0xb1;
const OP_CSV = 0xb2;
const OP_DROP = 0x75;

/** A number as a script pushes it: OP_0 to OP_16 for small ones, otherwise the bytes. */
function numberPush(n: number): Uint8Array {
  if (n === 0) return Uint8Array.of(0x00);
  if (n >= 1 && n <= 16) return smallInt(n);
  return push(encodeScriptNum(n));
}

/**
 * "After this much time, one key may spend": `<n> OP_CHECKSEQUENCEVERIFY OP_DROP <key> OP_CHECKSIG`.
 * The coin must be `blocks` blocks old (BIP112, counted from the block that confirmed it).
 */
export function relativeTimelockScript(blocks: number, publicKey: Uint8Array): Uint8Array {
  return concatBytes(numberPush(blocks), Uint8Array.of(OP_CSV, OP_DROP), push(publicKey), Uint8Array.of(OP_CHECKSIG));
}

/** "Not before block N, one key may spend": `<n> OP_CHECKLOCKTIMEVERIFY OP_DROP <key> OP_CHECKSIG` (BIP65). */
export function absoluteTimelockScript(height: number, publicKey: Uint8Array): Uint8Array {
  return concatBytes(numberPush(height), Uint8Array.of(OP_CLTV, OP_DROP), push(publicKey), Uint8Array.of(OP_CHECKSIG));
}
