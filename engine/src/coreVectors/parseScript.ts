import { hexToBytes } from "../bytes";
import { concatBytes } from "../bytes";
import { OP } from "../opcodes";
import { encodeScriptNum, pushData, rawPush } from "../script";

/**
 * Parses the script text used in Bitcoin Core's test vectors (ParseScript in
 * core_read.cpp). It differs from our own assembler:
 *
 *   - decimal numbers push minimally (-1 and 1..16 become OP_N)
 *   - 0x... is RAW bytes, not a push: "0x02 0x0100" is a two-byte push written by hand
 *   - 'text' pushes the text's bytes
 *   - opcodes may drop the OP_ prefix, and a few have extra names
 */
const ALIASES: Record<string, string> = {
  TRUE: "OP_1",
  FALSE: "OP_0",
  NOP2: "OP_CHECKLOCKTIMEVERIFY",
  NOP3: "OP_CHECKSEQUENCEVERIFY",
};

export class CoreScriptParseError extends Error {}

export function parseCoreScript(text: string): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (/^-?\d+$/.test(word)) {
      const n = Number(word);
      if (!Number.isSafeInteger(n)) throw new CoreScriptParseError(`number too large for this harness: ${word}`);
      parts.push(n === -1 || (n >= 1 && n <= 16) ? Uint8Array.of(n === -1 ? OP.OP_1NEGATE : OP.OP_1 + n - 1) : pushData(encodeScriptNum(n)));
    } else if (/^0x([0-9a-fA-F]{2})*$/.test(word)) {
      parts.push(hexToBytes(word.slice(2)));
    } else if (word.length >= 2 && word.startsWith("'") && word.endsWith("'")) {
      parts.push(rawPush(new TextEncoder().encode(word.slice(1, -1))));
    } else {
      const name = ALIASES[word] ?? (word.startsWith("OP_") ? word : `OP_${word}`);
      const code = (OP as Record<string, number>)[name];
      if (code === undefined) throw new CoreScriptParseError(`unknown word: ${word}`);
      parts.push(Uint8Array.of(code));
    }
  }
  return concatBytes(...parts);
}
