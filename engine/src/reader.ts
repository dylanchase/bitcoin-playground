import { readCompactSize, writeCompactSize as writeCompactSizeBytes } from "./varint";

/**
 * A named run of bytes found while parsing: which field it is, and which one of
 * its kind (input 2, output 0, ...). Spans let a UI show "these bytes mean this".
 */
export interface Span {
  start: number;
  /** Exclusive. */
  end: number;
  /** A machine name such as "version", "prev_txid" or "scriptpubkey". */
  name: string;
  /** Which input or output, for fields that repeat. */
  index?: number;
  /** Which witness item, within an input. */
  item?: number;
}

/** A cursor over a byte array. Every read is bounds-checked. */
export class ByteReader {
  private view: DataView;
  offset = 0;
  /** When set, parsers record the byte range of each field here. */
  spans: Span[] | null = null;

  constructor(readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get remaining(): number {
    return this.bytes.length - this.offset;
  }

  private need(n: number): void {
    if (n > this.remaining) throw new Error("unexpected end of data");
  }

  /** Runs `read` and, if recording, notes which bytes it consumed. */
  field<T>(name: string, read: () => T, where: { index?: number; item?: number } = {}): T {
    const start = this.offset;
    const value = read();
    this.record(name, start, where);
    return value;
  }

  /** Notes that the bytes from `start` to the current offset form the field `name`. */
  record(name: string, start: number, where: { index?: number; item?: number } = {}): void {
    this.spans?.push({ start, end: this.offset, name, ...where });
  }

  readBytes(n: number): Uint8Array {
    this.need(n);
    const out = this.bytes.slice(this.offset, this.offset + n);
    this.offset += n;
    return out;
  }

  readUint8(): number {
    this.need(1);
    return this.bytes[this.offset++]!;
  }

  readUint32(): number {
    this.need(4);
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readInt32(): number {
    this.need(4);
    const v = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readInt64(): bigint {
    this.need(8);
    const v = this.view.getBigInt64(this.offset, true);
    this.offset += 8;
    return v;
  }

  readCompactSize(): number {
    const { value, size } = readCompactSize(this.bytes, this.offset);
    this.offset += size;
    return value;
  }

  /** A CompactSize length followed by that many bytes (scripts, witness items). */
  readVarBytes(): Uint8Array {
    return this.readBytes(this.readCompactSize());
  }
}

/** Collects little-endian fields and byte runs into one array. */
export class ByteWriter {
  private parts: Uint8Array[] = [];

  writeBytes(bytes: Uint8Array): this {
    this.parts.push(bytes);
    return this;
  }

  writeUint32(v: number): this {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v, true);
    return this.writeBytes(b);
  }

  writeInt32(v: number): this {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setInt32(0, v, true);
    return this.writeBytes(b);
  }

  writeInt64(v: bigint): this {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigInt64(0, v, true);
    return this.writeBytes(b);
  }

  writeUint8(v: number): this {
    return this.writeBytes(Uint8Array.of(v));
  }

  writeCompactSize(v: number): this {
    return this.writeBytes(writeCompactSizeBytes(v));
  }

  writeVarBytes(bytes: Uint8Array): this {
    return this.writeCompactSize(bytes.length).writeBytes(bytes);
  }

  toBytes(): Uint8Array {
    const out = new Uint8Array(this.parts.reduce((n, p) => n + p.length, 0));
    let offset = 0;
    for (const p of this.parts) {
      out.set(p, offset);
      offset += p.length;
    }
    return out;
  }
}
