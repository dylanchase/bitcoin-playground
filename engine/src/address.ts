import { concatBytes } from "./bytes";
import { base58CheckDecode, base58CheckEncode } from "./base58";
import { decodeSegwitAddress, encodeSegwitAddress } from "./bech32";
import { parseWitnessProgram } from "./interpreter";
import { OP } from "./opcodes";
import { parseScript, rawPush, ScriptError } from "./script";

export type Network = "mainnet" | "testnet" | "regtest";

const PARAMS: Record<Network, { p2pkh: number; p2sh: number; hrp: string }> = {
  mainnet: { p2pkh: 0x00, p2sh: 0x05, hrp: "bc" },
  testnet: { p2pkh: 0x6f, p2sh: 0xc4, hrp: "tb" },
  regtest: { p2pkh: 0x6f, p2sh: 0xc4, hrp: "bcrt" },
};

export type ScriptType =
  | "p2pk"
  | "p2pkh"
  | "p2sh"
  | "p2wpkh"
  | "p2wsh"
  | "p2tr"
  | "multisig"
  | "nulldata"
  | "witness_unknown"
  | "nonstandard";

export interface ClassifiedScript {
  type: ScriptType;
  /** The 20- or 32-byte hash or key inside hash-based types, or the program of an unknown witness version. */
  hash?: Uint8Array;
  /** For p2pk: the public key. For multisig: all the keys. */
  publicKeys?: Uint8Array[];
  /** Multisig: how many signatures are needed, and out of how many keys. */
  required?: number;
  total?: number;
  /** nulldata (OP_RETURN): the pushed bytes. */
  data?: Uint8Array;
  /** Witness version, for the SegWit types. */
  witnessVersion?: number;
}

const small = (code: number) => (code >= OP.OP_1 && code <= OP.OP_16 ? code - OP.OP_1 + 1 : null);

/** Works out what kind of output script this is: who or what is allowed to spend it. */
export function classifyScript(script: Uint8Array): ClassifiedScript {
  const n = script.length;

  if (n === 25 && script[0] === OP.OP_DUP && script[1] === OP.OP_HASH160 && script[2] === 0x14 && script[23] === OP.OP_EQUALVERIFY && script[24] === OP.OP_CHECKSIG) {
    return { type: "p2pkh", hash: script.slice(3, 23) };
  }
  if (n === 23 && script[0] === OP.OP_HASH160 && script[1] === 0x14 && script[22] === OP.OP_EQUAL) {
    return { type: "p2sh", hash: script.slice(2, 22) };
  }

  const witness = parseWitnessProgram(script);
  if (witness) {
    const { version, program } = witness;
    if (version === 0 && program.length === 20) return { type: "p2wpkh", hash: program, witnessVersion: 0 };
    if (version === 0 && program.length === 32) return { type: "p2wsh", hash: program, witnessVersion: 0 };
    if (version === 1 && program.length === 32) return { type: "p2tr", hash: program, witnessVersion: 1 };
    // A version 0 program of any other length is invalid, so it is not an "unknown" future version.
    if (version > 0) return { type: "witness_unknown", hash: program, witnessVersion: version };
    return { type: "nonstandard" };
  }

  if ((n === 35 || n === 67) && script[0] === n - 2 && script[n - 1] === OP.OP_CHECKSIG) {
    return { type: "p2pk", publicKeys: [script.slice(1, n - 1)] };
  }

  if (script[0] === OP.OP_RETURN) {
    try {
      const ops = parseScript(script.slice(1));
      if (ops.every((op) => op.code <= OP.OP_16)) {
        return { type: "nulldata", data: concatBytes(...ops.map((op) => op.data ?? new Uint8Array())) };
      }
    } catch {
      /* falls through to nonstandard */
    }
    return { type: "nonstandard" };
  }

  try {
    const ops = parseScript(script);
    const first = ops[0] && small(ops[0].code);
    const last = ops.at(-2) && small(ops.at(-2)!.code);
    if (ops.length >= 4 && first && last && ops.at(-1)!.code === OP.OP_CHECKMULTISIG) {
      const keys = ops.slice(1, -2).map((op) => op.data);
      const valid = keys.every((k) => k && (k.length === 33 || k.length === 65));
      if (valid && keys.length === last && first <= last) {
        return { type: "multisig", publicKeys: keys as Uint8Array[], required: first, total: last };
      }
    }
  } catch {
    /* not parseable: nonstandard */
  }

  return { type: "nonstandard" };
}

/**
 * The address that corresponds to an output script, or null if the script has
 * none (OP_RETURN, bare multisig, bare public key, or nonstandard scripts).
 *
 * An address is not stored on the chain. It is just a friendly, error-checked way
 * of writing the locking script, so this function and `addressToScript` are exact inverses.
 */
export function scriptToAddress(script: Uint8Array, network: Network = "mainnet"): string | null {
  const params = PARAMS[network];
  const info = classifyScript(script);
  switch (info.type) {
    case "p2pkh":
      return base58CheckEncode(concatBytes(Uint8Array.of(params.p2pkh), info.hash!));
    case "p2sh":
      return base58CheckEncode(concatBytes(Uint8Array.of(params.p2sh), info.hash!));
    case "p2wpkh":
    case "p2wsh":
    case "p2tr":
    case "witness_unknown":
      return encodeSegwitAddress(params.hrp, info.witnessVersion!, info.hash!);
    default:
      return null;
  }
}

/** The locking script that pays to `address`. Throws if the address is invalid or for another network. */
export function addressToScript(address: string, network: Network = "mainnet"): Uint8Array {
  const params = PARAMS[network];

  if (address.toLowerCase().startsWith(`${params.hrp}1`)) {
    const { version, program } = decodeSegwitAddress(address);
    const versionOp = version === 0 ? OP.OP_0 : OP.OP_1 + version - 1;
    return concatBytes(Uint8Array.of(versionOp), rawPush(program));
  }

  let payload: Uint8Array;
  try {
    payload = base58CheckDecode(address);
  } catch (e) {
    throw new ScriptError(`not a valid ${network} address: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (payload.length !== 21) throw new ScriptError("not a valid address: unexpected length");
  const hash = payload.slice(1);
  if (payload[0] === params.p2pkh) {
    return concatBytes(Uint8Array.of(OP.OP_DUP, OP.OP_HASH160, 0x14), hash, Uint8Array.of(OP.OP_EQUALVERIFY, OP.OP_CHECKSIG));
  }
  if (payload[0] === params.p2sh) {
    return concatBytes(Uint8Array.of(OP.OP_HASH160, 0x14), hash, Uint8Array.of(OP.OP_EQUAL));
  }
  throw new ScriptError(`this address is not for ${network}`);
}
