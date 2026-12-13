import { concatBytes } from "./bytes";
import { sha256d } from "./hash";

/**
 * Base58: the encoding used by the original Bitcoin addresses ("1..." and "3...").
 * It is base 58 instead of base 64 because it drops the characters that are easy
 * to mix up when read aloud or copied by hand: 0 (zero), O, I and l.
 */
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function base58Encode(bytes: Uint8Array): string {
  let leadingZeros = 0;
  while (leadingZeros < bytes.length && bytes[leadingZeros] === 0) leadingZeros++;

  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);

  let out = "";
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)]! + out;
    n /= 58n;
  }
  // Each leading zero byte would vanish in the number above, so it becomes a "1".
  return "1".repeat(leadingZeros) + out;
}

export function base58Decode(text: string): Uint8Array {
  let n = 0n;
  for (const ch of text) {
    const digit = ALPHABET.indexOf(ch);
    if (digit < 0) throw new Error(`invalid base58 character "${ch}"`);
    n = n * 58n + BigInt(digit);
  }
  const bytes: number[] = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  let leadingOnes = 0;
  while (leadingOnes < text.length && text[leadingOnes] === "1") leadingOnes++;
  return Uint8Array.from([...new Array<number>(leadingOnes).fill(0), ...bytes]);
}

/** Base58Check: payload plus the first 4 bytes of its double SHA-256, so typos are caught. */
export function base58CheckEncode(payload: Uint8Array): string {
  return base58Encode(concatBytes(payload, sha256d(payload).slice(0, 4)));
}

/** Returns the payload, or throws if the checksum is wrong. */
export function base58CheckDecode(text: string): Uint8Array {
  const raw = base58Decode(text);
  if (raw.length < 5) throw new Error("base58check string is too short");
  const payload = raw.slice(0, -4);
  const checksum = raw.slice(-4);
  const expected = sha256d(payload).slice(0, 4);
  if (checksum.some((b, i) => b !== expected[i])) throw new Error("base58check checksum does not match");
  return payload;
}
