/**
 * Bech32 and Bech32m (BIP173, BIP350): the encoding of SegWit addresses ("bc1...").
 *
 * An address is: a human-readable prefix ("bc" for Bitcoin mainnet), the separator "1",
 * then data in a 32-character alphabet, ending with a 6-character checksum. The checksum
 * is a BCH code, strong enough to detect any error of up to 4 characters.
 *
 * Bech32m differs from Bech32 only in one constant in the checksum. It was introduced
 * (and is required for SegWit version 1 and up, i.e. Taproot) because the original
 * constant had a weakness when an address ends in "p" and gets extra characters inserted.
 */
const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GENERATOR = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

export type Bech32Variant = "bech32" | "bech32m";
const CONSTANT: Record<Bech32Variant, number> = { bech32: 1, bech32m: 0x2bc830a3 };

function polymod(values: number[]): number {
  let chk = 1;
  for (const value of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i++) {
      if ((top >>> i) & 1) chk ^= GENERATOR[i]!;
    }
  }
  return chk >>> 0;
}

function expandHrp(hrp: string): number[] {
  const codes = [...hrp].map((c) => c.charCodeAt(0));
  return [...codes.map((c) => c >> 5), 0, ...codes.map((c) => c & 31)];
}

function createChecksum(hrp: string, data: number[], variant: Bech32Variant): number[] {
  const mod = polymod([...expandHrp(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ CONSTANT[variant];
  return Array.from({ length: 6 }, (_, i) => (mod >>> (5 * (5 - i))) & 31);
}

/** `data` is already in 5-bit groups. */
export function bech32Encode(hrp: string, data: number[], variant: Bech32Variant): string {
  const all = [...data, ...createChecksum(hrp, data, variant)];
  return `${hrp}1${all.map((d) => CHARSET[d]).join("")}`;
}

export interface Bech32Decoded {
  hrp: string;
  /** 5-bit groups, checksum removed. */
  data: number[];
  variant: Bech32Variant;
}

export function bech32Decode(text: string): Bech32Decoded {
  if (text !== text.toLowerCase() && text !== text.toUpperCase()) throw new Error("mixed-case bech32 string");
  const lower = text.toLowerCase();
  const sep = lower.lastIndexOf("1");
  if (sep < 1 || sep + 7 > lower.length) throw new Error("bech32 separator or checksum missing");
  if (lower.length > 90) throw new Error("bech32 string too long");

  const hrp = lower.slice(0, sep);
  if ([...hrp].some((c) => c.charCodeAt(0) < 33 || c.charCodeAt(0) > 126)) throw new Error("invalid character in prefix");

  const values = [...lower.slice(sep + 1)].map((c) => {
    const v = CHARSET.indexOf(c);
    if (v < 0) throw new Error(`invalid bech32 character "${c}"`);
    return v;
  });

  const check = polymod([...expandHrp(hrp), ...values]);
  const variant: Bech32Variant | null =
    check === CONSTANT.bech32 ? "bech32" : check === CONSTANT.bech32m ? "bech32m" : null;
  if (!variant) throw new Error("bech32 checksum does not match");
  return { hrp, data: values.slice(0, -6), variant };
}

/** Regroups bits, e.g. 8-bit bytes into 5-bit groups (pad = true) and back again (pad = false). */
export function convertBits(data: ArrayLike<number>, from: number, to: number, pad: boolean): number[] {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  const max = (1 << to) - 1;
  for (let i = 0; i < data.length; i++) {
    const value = data[i]!;
    if (value < 0 || value >> from !== 0) throw new Error("value out of range for bit conversion");
    acc = (acc << from) | value;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & max);
    }
    acc &= (1 << bits) - 1; // keep the accumulator small
  }
  if (pad) {
    if (bits > 0) out.push((acc << (to - bits)) & max);
  } else if (bits >= from || ((acc << (to - bits)) & max) !== 0) {
    throw new Error("invalid padding in bit conversion");
  }
  return out;
}

/** SegWit address: witness version 0 uses Bech32, versions 1 to 16 use Bech32m. */
export function encodeSegwitAddress(hrp: string, version: number, program: Uint8Array): string {
  if (version < 0 || version > 16) throw new Error("witness version must be 0 to 16");
  if (program.length < 2 || program.length > 40) throw new Error("witness program must be 2 to 40 bytes");
  if (version === 0 && program.length !== 20 && program.length !== 32) {
    throw new Error("a version 0 witness program must be 20 or 32 bytes");
  }
  return bech32Encode(hrp, [version, ...convertBits(program, 8, 5, true)], version === 0 ? "bech32" : "bech32m");
}

export interface SegwitAddress {
  hrp: string;
  version: number;
  program: Uint8Array;
}

export function decodeSegwitAddress(address: string): SegwitAddress {
  const { hrp, data, variant } = bech32Decode(address);
  const version = data[0];
  if (version === undefined || version > 16) throw new Error("invalid witness version");
  if ((version === 0) !== (variant === "bech32")) {
    throw new Error(version === 0 ? "version 0 must use bech32, not bech32m" : "version 1 and up must use bech32m");
  }
  const program = Uint8Array.from(convertBits(data.slice(1), 5, 8, false));
  if (program.length < 2 || program.length > 40) throw new Error("witness program must be 2 to 40 bytes");
  if (version === 0 && program.length !== 20 && program.length !== 32) {
    throw new Error("a version 0 witness program must be 20 or 32 bytes");
  }
  return { hrp, version, program };
}
