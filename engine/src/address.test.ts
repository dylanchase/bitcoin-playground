import { describe, expect, it } from "vitest";
import scripts from "./fixtures/real-scripts.json";
import spends from "./fixtures/real-spends.json";
import {
  addressToScript,
  base58CheckDecode,
  base58CheckEncode,
  base58Decode,
  base58Encode,
  bech32Decode,
  bech32Encode,
  bytesToHex,
  classifyScript,
  convertBits,
  decodeSegwitAddress,
  encodeSegwitAddress,
  hexToBytes,
  scriptFromAsm,
  scriptToAddress,
} from "./index";

describe("base58", () => {
  it("encodes a known string", () => {
    const bytes = new TextEncoder().encode("Hello World!");
    expect(base58Encode(bytes)).toBe("2NEpo7TZRRrLZSi2U");
    expect(base58Decode("2NEpo7TZRRrLZSi2U")).toEqual(bytes);
  });

  it("turns each leading zero byte into a 1", () => {
    expect(base58Encode(Uint8Array.of(0, 0, 1))).toBe("112");
    expect(base58Decode("112")).toEqual(Uint8Array.of(0, 0, 1));
    expect(base58Encode(new Uint8Array())).toBe("");
  });

  it("rejects characters that are not in the alphabet", () => {
    for (const bad of ["0", "O", "I", "l"]) expect(() => base58Decode(bad)).toThrow(/invalid base58/);
  });

  it("round-trips base58check and catches a typo", () => {
    const payload = hexToBytes("00" + "62e907b15cbf27d5425399ebf6f0fb50ebb88f18");
    const address = base58CheckEncode(payload);
    expect(address).toBe("1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa"); // the genesis block's address
    expect(base58CheckDecode(address)).toEqual(payload);
    expect(() => base58CheckDecode("1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb")).toThrow(/checksum/);
  });
});

describe("bech32 and bech32m (BIP173 / BIP350 vectors)", () => {
  const valid: [string, string][] = [
    ["bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4", "0014751e76e8199196d454941c45d1b3a323f1433bd6"],
    [
      "tb1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3q0sl5k7",
      "00201863143c14c5166804bd19203356da136c985678cd4d27a1b8c6329604903262",
    ],
    [
      "bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0",
      "512079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
    ],
  ];

  for (const [address, scriptHex] of valid) {
    it(`${address.slice(0, 14)}... maps to its script and back`, () => {
      const network = address.startsWith("tb") ? "testnet" : "mainnet";
      expect(bytesToHex(addressToScript(address, network))).toBe(scriptHex);
      expect(scriptToAddress(hexToBytes(scriptHex), network)).toBe(address);
    });
  }

  it("accepts all-uppercase but not mixed case", () => {
    expect(bech32Decode("BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4").hrp).toBe("bc");
    expect(() => bech32Decode("Bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4")).toThrow(/mixed-case/);
  });

  it("rejects bad checksums and the wrong variant for the version", () => {
    expect(() => decodeSegwitAddress("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t5")).toThrow(/checksum/);
    // version 1 encoded with the original bech32 constant
    expect(() => decodeSegwitAddress("bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqh2y7hd")).toThrow();
    // version 0 encoded with the bech32m constant
    const program = hexToBytes("751e76e8199196d454941c45d1b3a323f1433bd6");
    const wrong = bech32Encode("bc", [0, ...convertBits(program, 8, 5, true)], "bech32m");
    expect(() => decodeSegwitAddress(wrong)).toThrow(/version 0 must use bech32/);
  });

  it("rejects an address for the wrong network", () => {
    expect(() => addressToScript("tb1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3q0sl5k7", "mainnet")).toThrow();
  });

  it("regroups bits both ways", () => {
    const bytes = Uint8Array.of(0xff, 0x00, 0xab);
    expect(Uint8Array.from(convertBits(convertBits(bytes, 8, 5, true), 5, 8, false))).toEqual(bytes);
  });

  it("refuses version 0 programs of the wrong length", () => {
    expect(() => encodeSegwitAddress("bc", 0, new Uint8Array(21))).toThrow();
  });
});

describe("real output scripts from the chain", () => {
  const apiType: Record<string, string> = {
    p2pkh: "p2pkh",
    p2sh: "p2sh",
    v0_p2wpkh: "p2wpkh",
    v0_p2wsh: "p2wsh",
    v1_p2tr: "p2tr",
    op_return: "nulldata",
    p2pk: "p2pk",
    multisig: "multisig",
  };

  for (const s of scripts) {
    it(`${s.type} ${s.address ?? s.scriptPubKey.slice(0, 16)}`, () => {
      const script = hexToBytes(s.scriptPubKey);
      expect(classifyScript(script).type).toBe(apiType[s.type]);
      expect(scriptToAddress(script)).toBe(s.address);
      if (s.address) expect(bytesToHex(addressToScript(s.address))).toBe(s.scriptPubKey);
    });
  }
});

describe("script classification", () => {
  it("recognises a bare public key (the earliest payments)", () => {
    const first = spends.find((s) => s.kind.startsWith("first payment"))!;
    const result = classifyScript(hexToBytes(first.inputs[0]!.prevScriptPubKey));
    expect(result.type).toBe("p2pk");
    expect(result.publicKeys![0]!.length).toBe(65);
    expect(scriptToAddress(hexToBytes(first.inputs[0]!.prevScriptPubKey))).toBeNull();
  });

  it("recognises bare multisig and reads m and n", () => {
    const key = "02" + "11".repeat(32);
    const script = scriptFromAsm(`OP_2 ${key} ${key} ${key} OP_3 OP_CHECKMULTISIG`);
    const result = classifyScript(script);
    expect(result).toMatchObject({ type: "multisig", required: 2, total: 3 });
    expect(result.publicKeys).toHaveLength(3);
  });

  it("rejects a multisig whose key count does not match", () => {
    const key = "02" + "11".repeat(32);
    expect(classifyScript(scriptFromAsm(`OP_2 ${key} ${key} OP_3 OP_CHECKMULTISIG`)).type).toBe("nonstandard");
  });

  it("reads OP_RETURN data", () => {
    const result = classifyScript(scriptFromAsm("OP_RETURN " + bytesToHex(new TextEncoder().encode("hello"))));
    expect(result.type).toBe("nulldata");
    expect(new TextDecoder().decode(result.data)).toBe("hello");
  });

  it("calls future witness versions unknown, and everything else nonstandard", () => {
    expect(classifyScript(hexToBytes("5202abcd")).type).toBe("witness_unknown");
    expect(classifyScript(hexToBytes("51")).type).toBe("nonstandard");
    expect(classifyScript(new Uint8Array()).type).toBe("nonstandard");
  });

  it("gives regtest and testnet addresses their own prefixes", () => {
    const script = hexToBytes("0014751e76e8199196d454941c45d1b3a323f1433bd6");
    expect(scriptToAddress(script, "regtest")).toMatch(/^bcrt1q/);
    expect(scriptToAddress(script, "testnet")).toMatch(/^tb1q/);
    expect(addressToScript(scriptToAddress(script, "regtest")!, "regtest")).toEqual(script);
  });
});
