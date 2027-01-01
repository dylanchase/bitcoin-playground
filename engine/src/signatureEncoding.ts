import { concatBytes } from "./bytes";

/**
 * How an ECDSA signature may be written down. The two numbers in it, R and S, are wrapped in a format called DER.
 * Until BIP66, Bitcoin accepted whatever OpenSSL could make sense of ("lax"). Since then a signature has to be laid out
 * exactly one way ("strict"), and one that is not fails its whole script.
 */
export type SignatureEncoding = "strict" | "lax";

/** The first mainnet block in which the strict rule applies (`BIP66Height` in Bitcoin Core's chainparams). */
export const BIP66_HEIGHT = 363_725;

/** The rule for a spend mined in the mainnet block at `height`. Other networks changed at other heights. */
export const mainnetSignatureEncoding = (height: number): SignatureEncoding => (height >= BIP66_HEIGHT ? "strict" : "lax");

/**
 * BIP66's rule, as in Core's `IsValidSignatureEncoding`, on a signature with its hash type byte:
 * `30 [length] 02 [R length] [R] 02 [S length] [S] [hash type]`, with R and S positive and no longer than they need to be.
 * It says nothing about whether R and S are in range: a signature can pass this and still never verify.
 */
export function isStrictSignatureEncoding(signature: Uint8Array): boolean {
  const byte = (i: number) => signature[i]!;
  if (signature.length < 9 || signature.length > 73) return false;
  if (byte(0) !== 0x30 || byte(1) !== signature.length - 3) return false;
  const rLength = byte(3);
  if (5 + rLength >= signature.length) return false;
  const sLength = byte(5 + rLength);
  if (rLength + sLength + 7 !== signature.length) return false;

  /** An integer whose tag is at `at`: present, positive, and with a leading zero only if it would otherwise look negative. */
  const minimal = (at: number, length: number) =>
    byte(at) === 0x02 &&
    length > 0 &&
    (byte(at + 2) & 0x80) === 0 &&
    !(length > 1 && byte(at + 2) === 0 && (byte(at + 3) & 0x80) === 0);

  return minimal(2, rLength) && minimal(4 + rLength, sLength);
}

/**
 * Reads R and S the way Bitcoin Core does for every signature (`ecdsa_signature_parse_der_lax` in pubkey.cpp), old or new:
 * the total length is not checked, numbers are never negative, padding is ignored and so is anything after S.
 * Returns the 64 bytes R then S, or null if this can never verify. `der` is the signature without its hash type byte.
 */
export function parseSignatureLax(der: Uint8Array): Uint8Array | null {
  let pos = 0;
  const left = () => der.length - pos;

  // The outer tag and length. The length itself is not used, only stepped over.
  if (der[pos++] !== 0x30 || left() === 0) return null;
  const total = der[pos++]!;
  if (total & 0x80) {
    const lengthBytes = total - 0x80;
    if (lengthBytes > left()) return null;
    pos += lengthBytes;
  }

  const integer = (): Uint8Array | null => {
    if (der[pos++] !== 0x02 || left() <= 0) return null;
    let length = der[pos++]!;
    if (length & 0x80) {
      let lengthBytes = length - 0x80;
      if (lengthBytes > left()) return null;
      while (lengthBytes > 0 && der[pos] === 0) {
        pos++;
        lengthBytes--;
      }
      if (lengthBytes >= 4) return null;
      length = 0;
      while (lengthBytes-- > 0) length = length * 256 + der[pos++]!;
    }
    if (length > left()) return null;
    const value = der.subarray(pos, (pos += length));
    const start = value.findIndex((b) => b !== 0);
    return start < 0 ? new Uint8Array() : value.subarray(start);
  };

  const r = integer();
  const s = r && integer();
  if (!r || !s || r.length > 32 || s.length > 32) return null;
  return concatBytes(new Uint8Array(32 - r.length), r, new Uint8Array(32 - s.length), s);
}
