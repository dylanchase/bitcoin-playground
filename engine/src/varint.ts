/**
 * CompactSize ("varint") encoding, used for counts and lengths throughout Bitcoin:
 *
 *   value <= 0xfc          1 byte:  the value itself
 *   value <= 0xffff        3 bytes: 0xfd + uint16 little-endian
 *   value <= 0xffffffff    5 bytes: 0xfe + uint32 little-endian
 *   otherwise              9 bytes: 0xff + uint64 little-endian
 *
 * Bitcoin Core rejects non-canonical encodings (a value written with more bytes
 * than it needs), and so do we.
 */

export interface CompactSize {
  value: number;
  /** How many bytes the encoding occupied. */
  size: number;
}

export function readCompactSize(bytes: Uint8Array, offset = 0): CompactSize {
  const first = bytes[offset];
  if (first === undefined) throw new Error("compact size: unexpected end of data");

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const need = (n: number) => {
    if (offset + n > bytes.length) throw new Error("compact size: unexpected end of data");
  };

  if (first < 0xfd) return { value: first, size: 1 };

  if (first === 0xfd) {
    need(3);
    const value = view.getUint16(offset + 1, true);
    if (value < 0xfd) throw new Error("compact size: non-canonical encoding");
    return { value, size: 3 };
  }

  if (first === 0xfe) {
    need(5);
    const value = view.getUint32(offset + 1, true);
    if (value <= 0xffff) throw new Error("compact size: non-canonical encoding");
    return { value, size: 5 };
  }

  need(9);
  const big = view.getBigUint64(offset + 1, true);
  if (big <= 0xffffffffn) throw new Error("compact size: non-canonical encoding");
  if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("compact size: value too large");
  return { value: Number(big), size: 9 };
}

export function writeCompactSize(value: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error("compact size: value must be a non-negative safe integer");
  }
  if (value < 0xfd) return Uint8Array.of(value);

  if (value <= 0xffff) {
    const out = new Uint8Array(3);
    out[0] = 0xfd;
    new DataView(out.buffer).setUint16(1, value, true);
    return out;
  }

  if (value <= 0xffffffff) {
    const out = new Uint8Array(5);
    out[0] = 0xfe;
    new DataView(out.buffer).setUint32(1, value, true);
    return out;
  }

  const out = new Uint8Array(9);
  out[0] = 0xff;
  new DataView(out.buffer).setBigUint64(1, BigInt(value), true);
  return out;
}
