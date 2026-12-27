import { describe, expect, it } from "vitest";
import {
  analyzeBlock,
  bitsToTarget,
  blockHash,
  blockSubsidy,
  blockWork,
  checkDifficultyRule,
  checkProofOfWork,
  coinbaseHeight,
  difficulty,
  HEADER_SIZE,
  merkleBranch,
  merkleLevels,
  merkleRoot,
  merkleRootFromBranch,
  parseBlock,
  parseBlockHeader,
  REGTEST_BITS,
  retargetBits,
  serializeBlock,
  serializeBlockHeader,
  targetToBits,
} from "./block";
import { bytesToHex, hexToBytes } from "./bytes";
import blocks from "./fixtures/real-blocks.json";
import epochs from "./fixtures/real-epochs.json";
import pairs from "./fixtures/real-header-pairs.json";
import { serializeTransaction, txid } from "./transaction";

describe("real block headers", () => {
  for (const fx of blocks) {
    describe(`${fx.kind} (height ${fx.height})`, () => {
      const { header, spans } = parseBlockHeader(fx.hex.slice(0, HEADER_SIZE * 2));

      it("has the fields the network reports", () => {
        expect(header.version).toBe(fx.meta.version);
        expect(header.time).toBe(fx.meta.time);
        expect(header.bits).toBe(fx.meta.bits);
        expect(header.nonce).toBe(fx.meta.nonce);
        expect(header.merkleRoot).toBe(fx.meta.merkleRoot);
        expect(header.prevBlockHash).toBe(fx.meta.prevHash);
      });

      it("hashes to the block's id", () => {
        expect(blockHash(header)).toBe(fx.hash);
      });

      it("serializes back to the same 80 bytes", () => {
        expect(bytesToHex(serializeBlockHeader(header))).toBe(fx.hex.slice(0, 160));
      });

      it("reports spans that tile the 80 bytes exactly", () => {
        expect(spans.map((s) => s.name)).toEqual(["version", "prev_block", "merkle_root", "time", "bits", "nonce"]);
        let at = 0;
        for (const s of spans) {
          expect(s.start).toBe(at);
          at = s.end;
        }
        expect(at).toBe(80);
      });

      it("meets its proof of work", () => {
        const pow = checkProofOfWork(header);
        expect(pow.ok).toBe(true);
        expect(pow.leadingZeroBits).toBeGreaterThanOrEqual(32);
      });
    });
  }

  it("rejects the wrong length", () => {
    expect(() => parseBlockHeader(new Uint8Array(79))).toThrow(/80 bytes/);
  });

  it("fails proof of work if the nonce is changed", () => {
    const { header } = parseBlockHeader(blocks[4]!.hex.slice(0, 160));
    expect(checkProofOfWork({ ...header, nonce: header.nonce ^ 1 }).ok).toBe(false);
  });
});

describe("bits, targets and difficulty", () => {
  it("expands the first ever target", () => {
    expect(bitsToTarget(0x1d00ffff)).toBe(0xffffn << 208n);
  });

  it("round-trips every bits value seen in real blocks", () => {
    for (const e of epochs) {
      const bits = parseBlockHeader(e.next.header).header.bits;
      expect(targetToBits(bitsToTarget(bits)!)).toBe(bits);
    }
  });

  it("handles the compact format's edge cases", () => {
    expect(bitsToTarget(0x01123456)).toBe(0x12n); // exponent 1: only the top byte of the mantissa survives
    expect(bitsToTarget(0x03123456)).toBe(0x123456n);
    expect(bitsToTarget(0x04923456)).toBeNull(); // sign bit set: a negative target
    expect(bitsToTarget(0x21123456)).toBeNull(); // would not fit in 256 bits
    expect(bitsToTarget(0)).toBe(0n);
    // A mantissa whose top bit is set must be shifted so it is not read as a sign.
    expect(targetToBits(0x80n)).toBe(0x02008000);
  });

  it("computes difficulty the way the network reports it", () => {
    for (const e of epochs) {
      const bits = parseBlockHeader(e.next.header).header.bits;
      expect(Math.abs(difficulty(bits) / e.difficulty - 1)).toBeLessThan(1e-9);
    }
    expect(difficulty(0x1d00ffff)).toBe(1);
  });

  it("rejects a target above the easiest one allowed", () => {
    const { header } = parseBlockHeader(blocks[0]!.hex.slice(0, 160));
    expect(checkProofOfWork({ ...header, bits: 0x1e00ffff }).ok).toBe(false);
  });
});

describe("work per block", () => {
  // Expected values from Bitcoin Core at commit f53ba7ee780a (master, fetched 2026-12-25):
  // src/test/pow_tests.cpp, GetBitsProof_test, and REGTEST_WORK_PER_BLOCK in test/functional/feature_minchainwork.py.
  it("matches Bitcoin Core's GetBitsProof for the genesis block's target", () => {
    expect(blockWork(0x1d00ffff)).toBe(0x100010001n);
  });

  it("gives 2 per block at regtest's easiest target, as Core's functional tests count it", () => {
    expect(blockWork(REGTEST_BITS)).toBe(2n);
  });

  it("gives no work for targets that are zero, negative or too large, as Core does", () => {
    for (const bits of [0x00000000, 0x01003456, 0x04923456, 0xff123456, 0x80010203, 0x21012345]) {
      expect(blockWork(bits), bits.toString(16)).toBe(0n);
    }
  });

  it("is about difficulty times the genesis block's work, for every real retarget", () => {
    for (const e of epochs) {
      const bits = parseBlockHeader(e.next.header).header.bits;
      expect(Math.abs(Number(blockWork(bits)) / (e.difficulty * 0x100010001) - 1)).toBeLessThan(1e-9);
    }
  });

  it("grows as the target shrinks", () => {
    // Hand-computed, no real source: 2^256 / (0xffff * 2^232 + 1) = 256, rounded down. Used by the sim's tests.
    expect(blockWork(0x2000ffff)).toBe(256n);
    expect(blockWork(0x2000ffff)).toBeGreaterThan(blockWork(REGTEST_BITS));
    expect(blockWork(0x1d00ffff)).toBeGreaterThan(blockWork(0x2000ffff));
  });
});

describe("difficulty adjustment", () => {
  for (const e of epochs) {
    it(`predicts the bits at height ${e.height} from the period before it`, () => {
      const first = parseBlockHeader(e.first.header).header;
      const last = parseBlockHeader(e.last.header).header;
      const next = parseBlockHeader(e.next.header).header;
      expect(next.bits).toBe(e.nextBits);
      expect(retargetBits(last.bits, first.time, last.time)).toBe(next.bits);
      expect(next.prevBlockHash).toBe(e.last.hash);
    });
  }

  it("is a different answer if the timestamp used is off by a little (the 2015-gap rule matters)", () => {
    const e = epochs[3]!;
    const first = parseBlockHeader(e.first.header).header;
    const last = parseBlockHeader(e.last.header).header;
    const bits = retargetBits(last.bits, first.time, last.time);
    expect(retargetBits(last.bits, first.time, last.time + 600_000)).not.toBe(bits);
  });

  it("never changes the target by more than a factor of four, nor beyond the easiest target", () => {
    const bits = 0x1a057e08;
    const target = bitsToTarget(bits)!;
    const slow = bitsToTarget(retargetBits(bits, 0, 1_000_000_000))!;
    const fast = bitsToTarget(retargetBits(bits, 0, 1))!;
    expect(slow / target).toBeLessThanOrEqual(4n);
    expect(slow / target).toBeGreaterThanOrEqual(3n);
    expect(target / fast).toBeLessThanOrEqual(4n);
    expect(bitsToTarget(retargetBits(0x1d00ffff, 0, 1_000_000_000))).toBe(0xffffn << 208n);
  });
});

describe("merkle trees", () => {
  const parsed = blocks.map((fx) => ({ fx, block: parseBlock(fx.hex) }));

  for (const { fx, block } of parsed) {
    describe(`${fx.kind}`, () => {
      const txids = block.transactions.map(txid);

      it("rebuilds the header's merkle root from the transactions", () => {
        const { root, mutated } = merkleRoot(txids);
        expect(root).toBe(block.header.merkleRoot);
        expect(mutated).toBe(false);
      });

      it("has a tree whose top is that root", () => {
        const levels = merkleLevels(txids);
        expect(levels[0]).toEqual(txids);
        expect(levels.at(-1)).toEqual([block.header.merkleRoot]);
        expect(levels.length).toBe(Math.max(1, Math.ceil(Math.log2(txids.length))) + (txids.length === 1 ? 0 : 1));
      });

      it("has a working proof for every transaction", () => {
        txids.forEach((id, i) => {
          const branch = merkleBranch(txids, i);
          expect(merkleRootFromBranch(id, branch)).toBe(block.header.merkleRoot);
        });
      });

      it("fails a proof for the wrong transaction or a damaged sibling", () => {
        if (txids.length < 2) return;
        const branch = merkleBranch(txids, 0);
        expect(merkleRootFromBranch(txids[1]!, branch)).not.toBe(block.header.merkleRoot);
        const bad = { ...branch, siblings: branch.siblings.map((s, n) => (n === 0 ? "00".repeat(32) : s)) };
        expect(merkleRootFromBranch(txids[0]!, bad)).not.toBe(block.header.merkleRoot);
      });
    });
  }

  it("uses a proof about log2(n) hashes long", () => {
    const txids = parsed[4]!.block.transactions.map(txid);
    expect(merkleBranch(txids, 3).siblings).toHaveLength(6); // 47 transactions: 6 levels
  });

  it("is the transaction's own id when there is only one", () => {
    const genesis = parsed[0]!.block;
    expect(merkleRoot([txid(genesis.transactions[0]!)]).root).toBe(txid(genesis.transactions[0]!));
    expect(merkleBranch([txid(genesis.transactions[0]!)], 0).siblings).toEqual([]);
  });

  it("pairs an odd one out with itself, which makes duplicated lists ambiguous (CVE-2012-2459)", () => {
    const [a, b, c] = parsed[2]!.block.transactions.map(txid) as [string, string, string];
    const honest = merkleRoot([a, b, c]);
    const forged = merkleRoot([a, b, c, c]);
    expect(honest.mutated).toBe(false);
    expect(forged.root).toBe(honest.root); // a different list with the same root...
    expect(forged.mutated).toBe(true); // ...which is why blocks that look like this are rejected
  });
});

describe("whole blocks", () => {
  for (const fx of blocks) {
    describe(`${fx.kind} (height ${fx.height})`, () => {
      const block = parseBlock(fx.hex);
      const analysis = analyzeBlock(block, fx.height);

      it("passes every check", () => {
        const failed = analysis.checks.filter((c) => !c.ok);
        expect(failed).toEqual([]);
        expect(analysis.valid).toBe(true);
      });

      it("matches the network's counts and sizes", () => {
        expect(block.transactions).toHaveLength(fx.meta.txCount);
        expect(analysis.size).toBe(fx.meta.size);
        expect(analysis.weight).toBe(fx.meta.weight);
        expect(analysis.hash).toBe(fx.hash);
      });

      it("claims no more than the subsidy plus (a non-negative amount of) fees", () => {
        expect(analysis.subsidy).toBe(blockSubsidy(fx.height));
        expect(analysis.impliedFees! >= 0n).toBe(true);
      });
    });
  }

  it("early coinbases claim exactly the 50 BTC subsidy", () => {
    for (const fx of blocks.slice(0, 2)) {
      const a = analyzeBlock(parseBlock(fx.hex), fx.height);
      expect(a.coinbaseTotal).toBe(5_000_000_000n);
      expect(a.impliedFees).toBe(0n);
    }
  });

  it("reads the height a coinbase states about itself (BIP34)", () => {
    for (const fx of blocks.filter((b) => b.height >= 250087)) {
      expect(coinbaseHeight(parseBlock(fx.hex).transactions[0]!)).toBe(fx.height);
    }
  });

  it("can work out the subsidy from the coinbase height when the height is not given", () => {
    const fx = blocks.find((b) => b.height === 740041)!;
    const a = analyzeBlock(parseBlock(fx.hex));
    expect(a.subsidy).toBe(625_000_000n);
  });

  it("has a witness commitment on SegWit blocks, and checks it", () => {
    for (const fx of blocks.filter((b) => b.height === 520085 || b.height === 740041)) {
      const a = analyzeBlock(parseBlock(fx.hex), fx.height);
      expect(a.witnessCommitment.present).toBe(true);
      expect(a.witnessCommitment.ok).toBe(true);
      expect(a.witnessCommitment.actual).toBe(a.witnessCommitment.expected);
    }
    expect(analyzeBlock(parseBlock(blocks[1]!.hex), 170).witnessCommitment.present).toBe(false);
  });

  describe("catches tampering", () => {
    it("a changed amount breaks the merkle root", () => {
      const block = parseBlock(blocks[2]!.hex);
      block.transactions[1]!.outputs[0]!.value += 1n;
      const a = analyzeBlock(block, 586);
      expect(a.merkleMatches).toBe(false);
      expect(a.valid).toBe(false);
    });

    it("a changed nonce breaks the proof of work", () => {
      const block = parseBlock(blocks[3]!.hex);
      block.header.nonce ^= 1;
      expect(analyzeBlock(block, 250087).checks.find((c) => c.name === "Proof of work")!.ok).toBe(false);
    });

    it("stripped witness data breaks the witness commitment", () => {
      const block = parseBlock(blocks[5]!.hex);
      const withWitness = block.transactions.find((t, i) => i > 0 && t.inputs.some((x) => x.witness.length > 0))!;
      withWitness.inputs[0]!.witness = [];
      const a = analyzeBlock(block, 520085);
      expect(a.witnessCommitment.ok).toBe(false);
      // The txids are unchanged by witness data, so the merkle root still matches: that is the point of the separate commitment.
      expect(a.merkleMatches).toBe(true);
    });

    it("a second coinbase is rejected", () => {
      const block = parseBlock(blocks[2]!.hex);
      block.transactions[2] = block.transactions[0]!;
      const a = analyzeBlock(block, 586);
      expect(a.checks.find((c) => c.name === "Coinbase")!.ok).toBe(false);
    });

    it("a coinbase that claims a different height is caught", () => {
      const fx = blocks.find((b) => b.height === 400021)!;
      expect(analyzeBlock(parseBlock(fx.hex), 400022).checks.some((c) => c.name === "Height in coinbase" && !c.ok)).toBe(true);
    });
  });

  it("round-trips the transactions' own bytes", () => {
    const block = parseBlock(blocks[1]!.hex);
    const rebuilt = block.transactions.map((t) => bytesToHex(serializeTransaction(t))).join("");
    expect(blocks[1]!.hex.endsWith(rebuilt)).toBe(true);
  });

  it("serializes every real block back to its exact bytes", () => {
    for (const fx of blocks) expect(bytesToHex(serializeBlock(parseBlock(fx.hex)))).toBe(fx.hex);
  });

  it("reads small heights written as OP_1..OP_16 (as Bitcoin Core writes them)", () => {
    const base = parseBlock(blocks[0]!.hex).transactions[0]!;
    const at = (script: number[]) => coinbaseHeight({ ...base, inputs: [{ ...base.inputs[0]!, scriptSig: Uint8Array.from(script) }] });
    expect(at([0x51, 0x01, 0xaa])).toBe(1);
    expect(at([0x60, 0x01, 0xaa])).toBe(16);
    expect(at([0x01, 0x11, 0x01, 0xaa])).toBe(17);
  });

  it("accepts a regtest-difficulty header only when told the chain's limit", () => {
    const { header } = parseBlockHeader(blocks[0]!.hex.slice(0, 160));
    const easy = { ...header, bits: REGTEST_BITS };
    expect(checkProofOfWork(easy).ok).toBe(false); // mainnet's limit forbids a target this easy
    expect(checkProofOfWork(easy, REGTEST_BITS).target).toBe(bitsToTarget(REGTEST_BITS));
  });

  it("rejects leftover bytes", () => {
    expect(() => parseBlock(blocks[0]!.hex + "00")).toThrow(/unexpected bytes/);
    expect(() => parseBlock(hexToBytes(blocks[0]!.hex).slice(0, 100))).toThrow();
  });
});

describe("block subsidy", () => {
  it("halves every 210,000 blocks, and ends", () => {
    expect(blockSubsidy(0)).toBe(5_000_000_000n);
    expect(blockSubsidy(209_999)).toBe(5_000_000_000n);
    expect(blockSubsidy(210_000)).toBe(2_500_000_000n);
    expect(blockSubsidy(420_000)).toBe(1_250_000_000n);
    expect(blockSubsidy(630_000)).toBe(625_000_000n);
    expect(blockSubsidy(840_000)).toBe(312_500_000n);
    expect(blockSubsidy(210_000 * 33)).toBe(0n); // below one satoshi after 33 halvings
    expect(blockSubsidy(210_000 * 64)).toBe(0n);
  });
});

describe("the difficulty rule", () => {
  const parse = (h: string) => parseBlockHeader(h).header;

  it("accepts every real block, inside a period and at a retarget", () => {
    for (const [prev, cur] of pairs) {
      const v = checkDifficultyRule({ height: cur!.height, bits: parse(cur!.header).bits, prevBits: parse(prev!.header).bits, prevTime: parse(prev!.header).time });
      expect(v, `block ${cur!.height}`).toMatchObject({ ok: true, retarget: false });
    }
    for (const e of epochs) {
      const next = parse(e.next.header);
      const last = parse(e.last.header);
      const v = checkDifficultyRule({ height: e.height, bits: next.bits, prevBits: last.bits, prevTime: last.time, periodStartTime: parse(e.first.header).time });
      expect(v, `retarget at ${e.height}`).toMatchObject({ ok: true, retarget: true });
    }
    expect(checkDifficultyRule({ height: 0, bits: 0x1d00ffff }).ok).toBe(true);
  });

  it("rejects a header that claims the wrong difficulty", () => {
    const [prev, cur] = pairs[2]!;
    const bits = parse(cur!.header).bits;
    const easier = checkDifficultyRule({ height: cur!.height, bits: bits + 1, prevBits: parse(prev!.header).bits, prevTime: 0 });
    expect(easier.ok).toBe(false);
    expect(easier.detail).toMatch(/cannot change/);
    const e = epochs[3]!;
    const last = parse(e.last.header);
    const bad = checkDifficultyRule({ height: e.height, bits: parse(e.next.header).bits + 1, prevBits: last.bits, prevTime: last.time, periodStartTime: parse(e.first.header).time });
    expect(bad.ok).toBe(false);
    expect(checkDifficultyRule({ height: 0, bits: 0x1c00ffff }).ok).toBe(false);
  });

  it("asks for what it needs", () => {
    expect(() => checkDifficultyRule({ height: 5, bits: 1 })).toThrow(/previous/);
    expect(() => checkDifficultyRule({ height: 2016, bits: 1, prevBits: 1 })).toThrow(/start and end/);
  });
});
