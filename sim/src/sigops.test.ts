import { describe, expect, it } from "vitest";
import {
  bitsToTarget,
  blockHash,
  blockSubsidy,
  concatBytes,
  encodeScriptNum,
  hash160,
  hashAsNumber,
  hexToBytes,
  MAX_BLOCK_SIGOPS_COST,
  merkleRoot,
  OP,
  rawPush,
  reverseBytes,
  sha256,
  sha256d,
  txid,
  wtxid,
  type Block,
  type Transaction,
  type TxInput,
} from "@playground/engine";
import { COINBASE_RESERVED_SIGOPS, planBlocks, projectMempool, type Candidate } from "./blockTemplate";
import { MAX_CLUSTER_COUNT, MAX_STANDARD_TX_SIGOPS_COST, SandboxChain } from "./chain";
import { testKey } from "./testKeys";
import { buildPayment, createWallet } from "./wallet";

// The limit on signature operations, with HAND-BUILT blocks: no real block sits at the limit. The cases marked "Bitcoin Core"
// follow its functional tests at the v30.0 tag (read 2027-01-01), with the same counts. Core's limit there is written as
// 20,000 operations outside the witness, which is a cost of 80,000.

const MAX_SIGOPS = MAX_BLOCK_SIGOPS_COST / 4;
const { OP_0, OP_1, OP_IF, OP_ELSE, OP_ENDIF, OP_CHECKSIG, OP_CHECKSIGVERIFY, OP_CHECKMULTISIG, OP_CHECKMULTISIGVERIFY, OP_PUSHDATA4 } = OP;
const ANYONE: Uint8Array = Uint8Array.of(OP_1); // an output anyone can spend, with an empty input script
const EMPTY: Uint8Array = new Uint8Array();
const COIN = 100_000_000n;
const alice = createWallet("alice");
const bob = createWallet("bob");
/** Core's framework pays its miner to a bare public key, which is one signature operation. */
const PAY_TO_KEY = concatBytes(rawPush(testKey("dave").publicKey), Uint8Array.of(OP_CHECKSIG));

const repeat = (code: number, n: number) => new Uint8Array(n).fill(code);
const p2sh = (script: Uint8Array) => concatBytes(Uint8Array.of(OP.OP_HASH160, 0x14), hash160(script), Uint8Array.of(OP.OP_EQUAL));
const p2wsh = (script: Uint8Array) => concatBytes(Uint8Array.of(0x00, 0x20), sha256(script));

const input = (prevTxid: string, vout: number, scriptSig = EMPTY, witness: Uint8Array[] = []): TxInput => ({ prevTxid, vout, scriptSig, sequence: 0xffffffff, witness });
const tx = (inputs: TxInput[], outputs: [bigint, Uint8Array][]): Transaction => ({
  version: 1,
  inputs,
  outputs: outputs.map(([value, scriptPubKey]) => ({ value, scriptPubKey })),
  lockTime: 0,
});

/** A chain whose first blocks paid anyone, so spending them needs no signature. */
function fundedChain() {
  let clock = 1_800_000_000;
  const chain = new SandboxChain({ now: () => clock++ });
  chain.mine(ANYONE, 110);
  return chain;
}
const reward = (chain: SandboxChain, height: number) => input(txid(chain.blocks[height]!.block.transactions[0]!), 0);

/** Builds and mines a block on `parent` from any transactions, as another miner might. Its coinbase claims no fees. */
function makeBlock(chain: SandboxChain, transactions: Transaction[], payTo: Uint8Array, parent = chain.tip): Block {
  const height = parent.height + 1;
  const scriptSig = concatBytes(rawPush(encodeScriptNum(height)), rawPush(Uint8Array.of(1, 2, 3, 4)));
  const coinbase = tx([input("00".repeat(32), 0xffffffff, scriptSig)], [[blockSubsidy(height), payTo]]);
  if (transactions.some((t) => t.inputs.some((i) => i.witness.length > 0))) {
    const reserved = new Uint8Array(32);
    const root = merkleRoot(["00".repeat(32), ...transactions.map(wtxid)]).root;
    coinbase.inputs[0]!.witness = [reserved];
    coinbase.outputs.push({ value: 0n, scriptPubKey: concatBytes(hexToBytes("6a24aa21a9ed"), sha256d(concatBytes(reverseBytes(hexToBytes(root)), reserved))) });
  }
  const all = [coinbase, ...transactions];
  const header = { version: 0x20000000, prevBlockHash: parent.hash, merkleRoot: merkleRoot(all.map(txid)).root, time: parent.block.header.time + 1, bits: chain.bits, nonce: 0 };
  while (hashAsNumber(blockHash(header)) > bitsToTarget(chain.bits)!) header.nonce++;
  return { header, transactions: all };
}

const MINIMUM = /^Signature operations: .*over the 80,000/; // refused on what the block alone shows
const FULL = /the cost has reached 80,0\d\d, over the 80,000/; // refused on the full count
function expectRefused(chain: SandboxChain, block: Block, reason: RegExp) {
  const tip = chain.tip.hash;
  const verdict = chain.submitBlock(block);
  expect(verdict.ok).toBe(false);
  if (!verdict.ok) expect(verdict.reason).toMatch(reason);
  expect(chain.tip.hash).toBe(tip);
}
const expectAccepted = (chain: SandboxChain, block: Block) => expect(chain.submitBlock(block)).toMatchObject({ ok: true, status: "extended" });

describe("Bitcoin Core: feature_block.py, operations in an output script", () => {
  /** A block with one payment, whose output has this script. The coinbase adds one operation. */
  const blockWith = (chain: SandboxChain, script: Uint8Array) => makeBlock(chain, [tx([reward(chain, 1)], [[1n, script]])], PAY_TO_KEY);
  const withSigopsAtEnd = (code: number) => concatBytes(repeat(code, (MAX_SIGOPS - 1 - 19) / 20), repeat(OP_CHECKSIG, 19));

  it("b15 and b16: CHECKSIG, at the limit and one over", () => {
    const chain = fundedChain();
    expectRefused(chain, blockWith(chain, repeat(OP_CHECKSIG, MAX_SIGOPS)), MINIMUM);
    expectAccepted(chain, blockWith(chain, repeat(OP_CHECKSIG, MAX_SIGOPS - 1)));
  });

  it("b31 and b32: CHECKMULTISIG", () => {
    const chain = fundedChain();
    expectRefused(chain, blockWith(chain, repeat(OP_CHECKMULTISIG, MAX_SIGOPS / 20)), MINIMUM);
    expectAccepted(chain, blockWith(chain, withSigopsAtEnd(OP_CHECKMULTISIG)));
  });

  it("b33 and b34: CHECKMULTISIGVERIFY", () => {
    const chain = fundedChain();
    expectRefused(chain, blockWith(chain, repeat(OP_CHECKMULTISIGVERIFY, MAX_SIGOPS / 20)), MINIMUM);
    expectAccepted(chain, blockWith(chain, withSigopsAtEnd(OP_CHECKMULTISIGVERIFY)));
  });

  it("b35 and b36: CHECKSIGVERIFY", () => {
    const chain = fundedChain();
    expectRefused(chain, blockWith(chain, repeat(OP_CHECKSIGVERIFY, MAX_SIGOPS)), MINIMUM);
    expectAccepted(chain, blockWith(chain, repeat(OP_CHECKSIGVERIFY, MAX_SIGOPS - 1)));
  });

  /** All CHECKSIG, with some bytes replaced from `at`. */
  const patched = (size: number, at: number, bytes: number[]) => {
    const script = repeat(OP_CHECKSIG, size);
    script.set(bytes, at);
    return script;
  };
  const MAX_ELEMENT = 520;

  it("b73: operations after a push that is too big to run are counted", () => {
    const chain = fundedChain();
    const size = MAX_ELEMENT + 1;
    expectRefused(chain, blockWith(chain, patched(MAX_SIGOPS - 1 + size + 5 + 1, MAX_SIGOPS - 1, [OP_PUSHDATA4, size % 256, size >> 8, 0, 0])), MINIMUM);
  });

  it("b74 and b75: after a push that runs past the end, only what came before it is counted", () => {
    const chain = fundedChain();
    const size = MAX_SIGOPS - 1 + MAX_ELEMENT + 42;
    expectRefused(chain, blockWith(chain, patched(size, MAX_SIGOPS, [OP_PUSHDATA4, 0xfe, 0xff, 0xff, 0xff])), MINIMUM);
    expectAccepted(chain, blockWith(chain, patched(size, MAX_SIGOPS - 1, [OP_PUSHDATA4, 0xff, 0xff, 0xff, 0xff])));
  });

  it("b76: CHECKSIG bytes inside a push are not counted", () => {
    const chain = fundedChain();
    expectAccepted(chain, blockWith(chain, patched(MAX_SIGOPS - 1 + MAX_ELEMENT + 1 + 5, MAX_SIGOPS - 1, [OP_PUSHDATA4])));
  });
});

describe("Bitcoin Core: feature_block.py, operations in P2SH redeem scripts", () => {
  it("b39 to b41: 3,333 spends of 6 operations each, then just over the limit and exactly at it", () => {
    // Core runs all 6 signature checks of each spend. Here they sit in a branch that is not taken: they count the same.
    const redeem = concatBytes(Uint8Array.of(OP_0, OP_IF), repeat(OP_CHECKSIG, 6), Uint8Array.of(OP_ENDIF, OP_1));
    const spends = 3_333;
    const chain = fundedChain();
    const funding = tx([reward(chain, 1)], Array.from({ length: spends }, () => [1n, p2sh(redeem)] as [bigint, Uint8Array]));
    expectAccepted(chain, makeBlock(chain, [funding], PAY_TO_KEY));

    const id = txid(funding);
    const first = tx([reward(chain, 2)], [[1n, ANYONE]]);
    const payments = [first];
    for (let n = 0; n < spends; n++) payments.push(tx([input(txid(payments.at(-1)!), 0), input(id, n, rawPush(redeem))], [[1n, ANYONE]]));
    const last = (sigops: number) => tx([input(txid(payments.at(-1)!), 0)], [[1n, repeat(OP_CHECKSIG, sigops)]]);
    // 1 in the coinbase, 19,998 in redeem scripts, and the rest in the last payment's output.
    expectRefused(chain, makeBlock(chain, [...payments, last(2)], PAY_TO_KEY), FULL);
    expectAccepted(chain, makeBlock(chain, [...payments, last(1)], PAY_TO_KEY));
  }, 20_000); // about 3 s on a laptop; see ADR 0024 for why slow tests get 20
});

// Bitcoin Core: p2p_segwit.py, test_witness_sigops. Each script holds 5 CHECKMULTISIG and 193 CHECKSIG in a branch not taken: 293.
const witnessScript = (multisigs: number, checksigs: number) =>
  concatBytes(Uint8Array.of(OP_1, OP_IF, OP_1, OP_ELSE), repeat(OP_CHECKMULTISIG, multisigs), repeat(OP_CHECKSIG, checksigs), Uint8Array.of(OP_ENDIF));
const FULL_SCRIPT = witnessScript(5, 193);
const PER_SCRIPT = 293;
const SPENDS = Math.floor(MAX_BLOCK_SIGOPS_COST / PER_SCRIPT); // 273
const LEFT = MAX_BLOCK_SIGOPS_COST % PER_SCRIPT; // 11
const TOO_MANY = witnessScript(0, LEFT + 1);
const JUST_RIGHT = witnessScript(0, LEFT);

/** An output for every spend, then the one that goes over the limit and the one that lands on it. */
const splitInto = (from: TxInput) =>
  tx([from], [...Array.from({ length: SPENDS }, () => FULL_SCRIPT), TOO_MANY, JUST_RIGHT].map((s) => [1_000n, p2wsh(s)] as [bigint, Uint8Array]));
function spendAll(split: Transaction, lastScript: Uint8Array | null, extraOutput?: Uint8Array): Transaction {
  const id = txid(split);
  const inputs = Array.from({ length: SPENDS }, (_, n) => input(id, n, EMPTY, [FULL_SCRIPT]));
  if (lastScript) inputs.push(input(id, lastScript === TOO_MANY ? SPENDS : SPENDS + 1, EMPTY, [lastScript]));
  return tx(inputs, [[1_000n, ANYONE], ...(extraOutput ? [[0n, extraOutput] as [bigint, Uint8Array]] : [])]);
}

describe("Bitcoin Core: p2p_segwit.py, test_witness_sigops", () => {
  const withSplit = () => {
    const chain = fundedChain();
    const split = splitInto(reward(chain, 1));
    expectAccepted(chain, makeBlock(chain, [split], ANYONE));
    return { chain, split };
  };

  it("counts witness scripts once each: one over the limit, and exactly at it", () => {
    const { chain, split } = withSplit();
    expectRefused(chain, makeBlock(chain, [spendAll(split, TOO_MANY)], ANYONE), FULL); // block_2: 80,001
    expectAccepted(chain, makeBlock(chain, [spendAll(split, JUST_RIGHT)], ANYONE)); // block_5: 80,000
  });

  it("adds them to the operations in output scripts, which cost four each", () => {
    const { chain, split } = withSplit();
    const checksigs = Math.floor(LEFT / 4) + 1;
    expectRefused(chain, makeBlock(chain, [spendAll(split, null, repeat(OP_CHECKSIG, checksigs))], ANYONE), FULL); // block_3: 80,001
    expectAccepted(chain, makeBlock(chain, [spendAll(split, null, repeat(OP_CHECKSIG, checksigs - 1))], ANYONE)); // block_4: 79,997
  });
});

describe("where the full count is made (our own cases)", () => {
  it("sees an output made earlier in the same block", () => {
    const chain = fundedChain();
    const split = splitInto(reward(chain, 1));
    expectRefused(chain, makeBlock(chain, [split, spendAll(split, TOO_MANY)], ANYONE), FULL);
    expectAccepted(chain, makeBlock(chain, [split, spendAll(split, JUST_RIGHT)], ANYONE));
  });

  it("a side block over the limit on its own scripts is refused at once", () => {
    const chain = fundedChain();
    const parent = chain.blocks[chain.height - 1]!;
    expectRefused(chain, makeBlock(chain, [tx([reward(chain, 1)], [[1n, repeat(OP_CHECKSIG, MAX_SIGOPS + 1)]])], ANYONE, parent), MINIMUM);
    expect(chain.staleBlocks()).toEqual([]);
  });

  it("a side block that only the full count refuses is kept, then refused when its branch would win, and everything is put back", () => {
    const chain = fundedChain();
    const fork = chain.tip;
    const rival = chain.fork();
    const split = splitInto(reward(chain, 1));
    chain.mine(bob.script, 1);
    const waiting = tx([reward(chain, 2)], [[1_000n, bob.script]]);
    expect(chain.submitTransaction(waiting).ok).toBe(true);
    const coins = () => chain.allCoins().map((c) => `${c.txid}:${c.vout}:${c.height}`).sort();
    const before = { tip: chain.tip.hash, work: chain.tip.chainWork, coins: coins(), mempool: [...chain.mempool.keys()] };

    const heavy = makeBlock(rival, [split, spendAll(split, TOO_MANY)], ANYONE, fork);
    expect(chain.submitBlock(heavy)).toMatchObject({ ok: true, status: "side", block: { checked: "header" } });
    const heavyBlock = chain.getBlock(blockHash(heavy.header))!;
    const next = makeBlock(chain, [], ANYONE, heavyBlock);
    const verdict = chain.submitBlock(next);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toMatch(FULL);
    expect({ tip: chain.tip.hash, work: chain.tip.chainWork, coins: coins(), mempool: [...chain.mempool.keys()] }).toEqual(before);
    expect(chain.reorgs).toEqual([]);
    expect(chain.staleBlocks()).toEqual([]);
  });
});

describe("the relay limit for one transaction (policy)", () => {
  const CHECKSIGS = MAX_STANDARD_TX_SIGOPS_COST / 4;
  /** Spends a coin anyone can spend, so its own input costs nothing. */
  const withCost16000 = (chain: SandboxChain, height: number) => tx([reward(chain, height)], [[COIN, repeat(OP_CHECKSIG, CHECKSIGS)]]);

  it("accepts exactly 16,000 and refuses one more", () => {
    const chain = fundedChain();
    chain.mine(alice.script, 1);
    chain.mine(ANYONE, 100);
    expect(MAX_STANDARD_TX_SIGOPS_COST).toBe(16_000);
    const atLimit = withCost16000(chain, 1);
    expect(chain.submitTransaction(atLimit).ok).toBe(true);
    expect(chain.mempool.get(txid(atLimit))!.sigopCost).toBe(16_000);
    // The same output, paid by Alice's P2WPKH coin, whose signature costs 1.
    const over = buildPayment(chain, alice, { to: repeat(OP_CHECKSIG, CHECKSIGS), amount: COIN, feeRate: 2 });
    const verdict = chain.submitTransaction(over.tx);
    expect(verdict).toMatchObject({ ok: false, code: "too-many-sigops" });
    if (!verdict.ok) expect(verdict.reason).toMatch(/16,001, over the 16,000/);
    // It is policy: a block may contain it.
    expectAccepted(chain, makeBlock(chain, [over.tx], ANYONE));
  });

  it("does not put a payment over it back in the mempool after a reorganization", () => {
    const chain = fundedChain();
    const rival = chain.fork();
    const heavy = tx([reward(chain, 1)], [[COIN, repeat(OP_CHECKSIG, CHECKSIGS + 1)]]);
    expectAccepted(chain, makeBlock(chain, [heavy], ANYONE));
    const [a, b] = rival.mine(bob.script, 2);
    chain.submitBlock(a!.block);
    const verdict = chain.submitBlock(b!.block);
    expect(verdict).toMatchObject({ ok: true, status: "reorg", reorg: { returned: [], dropped: [txid(heavy)] } });
  });

  it("leaves ordinary payments alone, with the cost each wallet's spend has (negative)", () => {
    const chain = fundedChain();
    chain.mine(alice.script, 1);
    chain.mine(ANYONE, 100);
    const payment = buildPayment(chain, alice, { to: bob.address, amount: COIN, feeRate: 2 });
    expect(chain.submitTransaction(payment.tx).ok).toBe(true);
    expect(chain.mempool.get(txid(payment.tx))!.sigopCost).toBe(1); // one P2WPKH input; SegWit outputs cost nothing
  });
});

describe("the miner stays within the limit", () => {
  const candidate = (id: string, sigopCost: number, parents: string[] = [], time = 0): Candidate => ({ txid: id, fee: 1_000n, vsize: 100, weight: 400, sigopCost, parents, time });

  it("Bitcoin Core: miner_tests.cpp, 1,001 linked transactions of cost 80 do not all go in one block", () => {
    // Core links all of them in one chain. Here each chain stops at the most this sandbox lets wait together.
    const pool = Array.from({ length: 1_001 }, (_, n) => candidate(`t${n}`, 80, n % MAX_CLUSTER_COUNT ? [`t${n - 1}`] : [], n));
    const plan = planBlocks(pool, 3_992_000, { blocks: 3 });
    expect(plan.blocks.map((b) => b.length)).toEqual([994, 7]); // 400 + 994 x 80 = 79,920; one more would reach 80,000
  });

  it("keeps 400 for the coinbase and stays below what is left, as Core does", () => {
    const room = MAX_BLOCK_SIGOPS_COST - COINBASE_RESERVED_SIGOPS;
    expect(planBlocks([candidate("a", room - 1)], 4_000).blocks).toEqual([["a"]]);
    expect(planBlocks([candidate("a", room)], 4_000).blocks).toEqual([[]]);
  });

  it("skips a package that does not fit and goes on with cheaper ones", () => {
    const pool = [candidate("a", 50_000, [], 1), candidate("b", 40_000, [], 2), candidate("c", 10, [], 3)];
    expect(planBlocks(pool, 4_000, { blocks: 2 }).blocks).toEqual([["a", "c"], ["b"]]);
  });

  it("mines a mempool too heavy for one block over two, as predicted", () => {
    const chain = fundedChain();
    const ids = [1, 2, 3, 4, 5, 6].map((height) => {
      const t = tx([reward(chain, height)], [[COIN, repeat(OP_CHECKSIG, MAX_STANDARD_TX_SIGOPS_COST / 4)]]);
      expect(chain.submitTransaction(t).ok).toBe(true);
      return txid(t);
    });
    const predicted = projectMempool(chain);
    const [one, two] = chain.mine(PAY_TO_KEY, 2);
    const mined = [one!, two!].map((b) => b.block.transactions.slice(1).map(txid));
    expect(mined.map((b) => b.length)).toEqual([4, 2]);
    for (const id of ids) expect(mined[predicted.get(id)!.block! - 1]).toContain(id);
    expect(chain.mempool.size).toBe(0);
  });
});
