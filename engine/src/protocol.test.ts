import { describe, expect, it } from "vitest";
import {
  bytesToHex,
  hashToDisplayHex,
  hexToBytes,
  readCompactSize,
  sha256d,
  writeCompactSize,
} from "./index";

describe("hex helpers", () => {
  it("round-trips", () => {
    expect(bytesToHex(hexToBytes("00ff10ab"))).toBe("00ff10ab");
  });

  it("rejects bad input", () => {
    expect(() => hexToBytes("abc")).toThrow();
    expect(() => hexToBytes("zz")).toThrow();
  });
});

describe("compact size", () => {
  const vectors: [number, string][] = [
    [0, "00"],
    [0xfc, "fc"],
    [0xfd, "fdfd00"],
    [0xffff, "fdffff"],
    [0x10000, "fe00000100"],
    [0xffffffff, "feffffffff"],
    [0x100000000, "ff0000000001000000"],
  ];

  for (const [value, hex] of vectors) {
    it(`encodes and decodes ${value}`, () => {
      expect(bytesToHex(writeCompactSize(value))).toBe(hex);
      expect(readCompactSize(hexToBytes(hex))).toEqual({ value, size: hex.length / 2 });
    });
  }

  it("rejects non-canonical encodings", () => {
    expect(() => readCompactSize(hexToBytes("fd0100"))).toThrow(/non-canonical/);
    expect(() => readCompactSize(hexToBytes("fe00010000"))).toThrow(/non-canonical/);
  });

  it("rejects truncated data", () => {
    expect(() => readCompactSize(hexToBytes("fd01"))).toThrow(/unexpected end/);
  });
});

describe("sha256d", () => {
  it("hashes the genesis block header to the genesis block hash", () => {
    const header =
      "01000000" + // version
      "00".repeat(32) + // previous block hash
      "3ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a" + // merkle root
      "29ab5f49" + // time
      "ffff001d" + // bits
      "1dac2b7c"; // nonce
    expect(hashToDisplayHex(sha256d(hexToBytes(header)))).toBe(
      "000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f",
    );
  });
});
