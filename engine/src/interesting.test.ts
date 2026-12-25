import { describe, expect, it } from "vitest";
import { hexToBytes } from "./bytes";
import { parseBlock } from "./block";
import {
  COMMON_MULTISIG,
  emptyCounts,
  type Finding,
  mergeCounts,
  lockTimeKind,
  opReturnPayload,
  printableText,
  readOpReturn,
  revealedScript,
  scanBlock,
  scanTransaction,
  type ScriptOddity,
  taprootScriptSpend,
  wordCount,
} from "./interesting";
import { parseTransaction, txid } from "./transaction";
import blocks from "./fixtures/real-blocks.json";
import fixtures from "./fixtures/real-interesting.json";

/** Every fixture is a real mainnet transaction taken from blocks 981563 to 981582 (December 2026). */
function real(kindStart: string) {
  const f = fixtures.find((x) => x.kind.startsWith(kindStart));
  if (!f) throw new Error(`no fixture "${kindStart}"`);
  const tx = parseTransaction(f.hex);
  return { ...f, tx, findings: scanTransaction(tx, f.height) };
}
const kinds = (fs: Finding[]) => fs.map((f) => (f.kind === "script" ? `script:${f.oddity.kind}` : f.kind)).sort();
const oddities = (fs: Finding[]): ScriptOddity[] => fs.flatMap((f) => (f.kind === "script" ? [f.oddity] : []));

describe("fixtures", () => {
  it("are what they claim to be: each hex hashes to its txid", () => {
    for (const f of fixtures) expect(txid(parseTransaction(f.hex)), f.kind).toBe(f.txid);
  });
});

describe("ordinary transactions are not flagged", () => {
  it.each(["ordinary payment: P2WPKH", "ordinary payment: Taproot", "ordinary payment: P2PKH", "coinbase"])("%s", (kind) => {
    expect(real(kind).findings).toEqual([]);
  });

  it("anti-fee-sniping nLockTime is counted, not listed", () => {
    const f = fixtures.find((x) => x.kind.startsWith("nLockTime just below"))!;
    const counts = emptyCounts();
    expect(scanTransaction(parseTransaction(f.hex), f.height, 1, counts)).toEqual([]);
    expect(counts.antiFeeSniping).toBe(1);
  });
});

describe("size and value", () => {
  it("finds a big mover and the transactions it spends", () => {
    const { findings, tx } = real("big mover");
    expect(kinds(findings)).toEqual(["big-mover"]);
    const f = findings[0]!;
    expect(f.outputValue).toBe(13_723_391_752n);
    expect(f.score).toBeCloseTo(137.23, 2);
    if (f.kind === "big-mover") expect(f.spends).toEqual([tx.inputs[0]!.prevTxid]);
  });

  it("finds a batch payment at exactly the threshold, and a consolidation", () => {
    expect(kinds(real("batch payment").findings)).toContain("many-outputs");
    expect(real("batch payment").findings.find((f) => f.kind === "many-outputs")!.score).toBe(50);
    expect(kinds(real("consolidation").findings)).toContain("many-inputs");
  });

  it("finds a large witness", () => {
    const odd = oddities(real("large witness").findings);
    expect(odd).toContainEqual({ kind: "large-witness", bytes: 133_047 });
  });
});

describe("messages", () => {
  it("reads a human message from an OP_RETURN, and scores its words", () => {
    const m = real("OP_RETURN with a human message").findings.find((f) => f.kind === "message");
    expect(m?.kind === "message" && m.message.text).toBe("Elena, Betka, Basti & Olivier. The best team. Merry Xmas 2026");
    expect(m?.kind === "message" && m.message.words).toBeGreaterThanOrEqual(6);
  });

  it("lists binary data over the old 83-byte limit, with a hex preview", () => {
    const m = real("OP_RETURN of 109 bytes").findings.find((f) => f.kind === "message");
    expect(m?.kind === "message" && m.message).toMatchObject({ size: 109, text: null, runes: false });
    expect(m?.kind === "message" && m.message.hexPreview.length).toBe(64);
  });

  it("counts Runes rather than listing them", () => {
    const f = fixtures.find((x) => x.kind.startsWith("Runes"))!;
    const counts = emptyCounts();
    const found = scanTransaction(parseTransaction(f.hex), f.height, 1, counts);
    expect(found.some((x) => x.kind === "message")).toBe(false);
    expect(counts).toMatchObject({ opReturn: 1, runes: 1, anchors: 1, v3: 0 });
  });

  it("decodes text only when it is valid, printable UTF-8", () => {
    const utf8 = (s: string) => new TextEncoder().encode(s);
    expect(printableText(utf8("gm ☕ café"))).toBe("gm ☕ café");
    expect(printableText(new Uint8Array())).toBeNull();
    expect(printableText(Uint8Array.of(0xc3, 0x28))).toBeNull(); // invalid UTF-8
    expect(printableText(Uint8Array.of(1, 2, 3, 65, 66))).toBeNull(); // mostly control bytes
  });

  it("joins the pushes of an OP_RETURN, and cuts very long text", () => {
    // OP_RETURN OP_13 <"ab"> <"c">: the opcode OP_13 adds nothing; the pushes join.
    expect(new TextDecoder().decode(opReturnPayload(hexToBytes("6a5d0261620163")))).toBe("abc");
    // A bare OP_RETURN carries nothing.
    expect(readOpReturn(hexToBytes("6a"))).toMatchObject({ size: 1, text: null, hexPreview: "" });
    // 300 letters with PUSHDATA2.
    const long = readOpReturn(hexToBytes(`6a4d2c01${"61".repeat(300)}`));
    expect(long).toMatchObject({ truncated: true });
    expect(long.text!.length).toBe(280);
  });

  it("counts words, not protocol memos", () => {
    expect(wordCount("Merry Xmas 2026")).toBe(2);
    expect(wordCount("=<:ETH.USDC:0x74133396912691Bbe6067a0B4FbaE4F24460E847:126057941604/600/0")).toBe(0);
    expect(wordCount("SATFLOW")).toBe(1);
  });
});

describe("unusual scripts", () => {
  it("finds bare multisig outputs with m-of-n", () => {
    expect(oddities(real("bare 1-of-3").findings)).toContainEqual({ kind: "bare-multisig", output: expect.any(Number), m: 1, n: 3 });
  });

  it("finds a non-standard output", () => {
    expect(oddities(real("non-standard output").findings).map((o) => o.kind)).toContain("nonstandard-output");
  });

  it("reads m-of-n from P2SH and P2WSH spends, listing only the rare shapes", () => {
    for (const [kind, wrapper, m, n] of [
      ["P2SH 2-of-3", "p2sh", 2, 3],
      ["P2SH 3-of-5", "p2sh", 3, 5],
      ["P2WSH 2-of-2", "p2wsh", 2, 2],
      ["P2WSH 4-of-7", "p2wsh", 4, 7],
    ] as const) {
      const { tx, height, findings } = real(kind);
      const counts = emptyCounts();
      scanTransaction(tx, height, 1, counts);
      expect(counts.multisig[`${wrapper} ${m}-of-${n}`], kind).toBeGreaterThanOrEqual(1);
      const listed = oddities(findings).filter((o) => o.kind === "multisig");
      if (COMMON_MULTISIG.has(`${m}-of-${n}`)) expect(listed, kind).toEqual([]);
      else expect(listed, kind).toContainEqual(expect.objectContaining({ wrapper, m, n }));
    }
  });

  it("tells a Taproot script-path spend from an inscription", () => {
    const tap = oddities(real("Taproot script-path spend, not").findings);
    expect(tap).toContainEqual(expect.objectContaining({ kind: "taproot-script", input: 0, inscription: false }));
    expect(tap).toContainEqual({ kind: "timelock", input: 0, op: "CSV", where: "tapscript" });

    const ins = real("Taproot script-path spend that reveals");
    expect(taprootScriptSpend(ins.tx.inputs[0]!)).not.toBeNull();
    expect(oddities(ins.findings).filter((o) => o.kind === "taproot-script")).toEqual([]);
  });

  it("does not read a key-path spend or a P2WPKH spend as revealing a script", () => {
    for (const kind of ["ordinary payment: Taproot", "ordinary payment: P2WPKH", "ordinary payment: P2PKH"]) {
      const input = real(kind).tx.inputs[0]!;
      expect(taprootScriptSpend(input), kind).toBeNull();
      expect(revealedScript(input), kind).toBeNull();
    }
  });

  it("finds CLTV in a P2SH redeem script and CSV in a P2WSH script", () => {
    expect(oddities(real("P2SH spend with OP_CHECKLOCKTIMEVERIFY").findings)).toContainEqual({ kind: "timelock", input: 0, op: "CLTV", where: "p2sh" });
    expect(oddities(real("P2WSH spend with OP_CHECKSEQUENCEVERIFY").findings)).toContainEqual({ kind: "timelock", input: 0, op: "CSV", where: "p2wsh" });
  });

  it("flags a date nLockTime and one far below the block, and says whether it is enforced", () => {
    const date = oddities(real("P2SH spend with OP_CHECKLOCKTIMEVERIFY").findings).find((o) => o.kind === "locktime");
    expect(date).toEqual({ kind: "locktime", lockTime: 1_798_070_400, meaning: "date", enforced: true });
    const old = oddities(real("nLockTime is a height far below").findings).find((o) => o.kind === "locktime");
    expect(old).toMatchObject({ kind: "locktime", lockTime: 99_999, meaning: "old-height" });
  });

  it("counts a tiny nLockTime (a height passed in 2009) rather than listing it", () => {
    const f = fixtures.find((x) => x.kind.startsWith("nLockTime 118"))!;
    const counts = emptyCounts();
    expect(scanTransaction(parseTransaction(f.hex), f.height, 1, counts)).toEqual([]);
    expect(counts.tinyLockTime).toBe(1);
  });

  it("classifies nLockTime values", () => {
    expect(lockTimeKind(0, 900_000)).toBeNull();
    expect(lockTimeKind(899_999, 900_000)).toBe("anti-fee-sniping");
    expect(lockTimeKind(899_900, 900_000)).toBe("anti-fee-sniping");
    expect(lockTimeKind(899_899, 900_000)).toBe("old-height");
    expect(lockTimeKind(500_000_000, 900_000)).toBe("date");
    expect(lockTimeKind(899_000, null)).toBeNull();
  });

  it("counts pay-to-anchor outputs and version 3 transactions without listing them", () => {
    const r = fixtures.find((x) => x.kind.startsWith("Runes"))!;
    const anchorCounts = emptyCounts();
    expect(scanTransaction(parseTransaction(r.hex), r.height, 1, anchorCounts)).toEqual([]);
    expect(anchorCounts.anchors).toBe(1);
    const f = fixtures.find((x) => x.kind.startsWith("version 3"))!;
    const counts = emptyCounts();
    expect(scanTransaction(parseTransaction(f.hex), f.height, 1, counts)).toEqual([]);
    expect(counts.v3).toBe(1);
  });
});

describe("whole blocks", () => {
  it("adds up counts across blocks, multisig shapes included", () => {
    const a = { ...emptyCounts(), transactions: 3, runes: 1, multisig: { "p2wsh 2-of-3": 2 } };
    const b = { ...emptyCounts(), transactions: 4, tinyLockTime: 2, multisig: { "p2wsh 2-of-3": 1, "p2sh 3-of-5": 1 } };
    expect(mergeCounts([a, b])).toEqual({ ...emptyCounts(), transactions: 7, runes: 1, tinyLockTime: 2, multisig: { "p2wsh 2-of-3": 3, "p2sh 3-of-5": 1 } });
  });

  /** What each real fixture block holds, by finding kind (script findings by oddity), as scanned on 2026-12-25. */
  const expected: Record<string, string[]> = {
    "0": [],
    "170": [], // the first payment: 10 BTC, ordinary
    "586": ["big-mover"], // 250 BTC, as early blocks often moved
    "250087": [],
    "400021": ["big-mover", "big-mover", "big-mover", "big-mover"],
    "520085": ["big-mover", "script:multisig", "script:timelock"], // a P2SH 2-of-4 spend and a P2WSH CSV spend
    "740041": [],
    "919992": ["script:timelock"],
  };

  it.each(blocks.map((b) => [b.kind, b] as const))("finds exactly what is in %s", (_, b) => {
    const scan = scanBlock(parseBlock(b.hex));
    expect(scan.hash).toBe(b.hash);
    expect(scan.counts.transactions).toBe(parseBlock(b.hex).transactions.length - 1);
    expect(kinds(scan.findings)).toEqual(expected[String(b.height)]!.sort());
    expect(scan.findings.every((f) => f.position > 0)).toBe(true); // never the coinbase
  });
});
