/**
 * Blocks: the 80-byte header, proof of work, difficulty, merkle trees, and the checks a node makes
 * on a whole block that do not need the UTXO set.
 *
 * A block is a header followed by a list of transactions. The header is all a miner hashes:
 *
 *   version | previous block's hash | merkle root of the transactions | time | bits | nonce
 *
 * The block's hash is the double SHA-256 of those 80 bytes. Mining is trying nonces until that hash,
 * read as a number, is no bigger than the target encoded in `bits`. Because each header contains the
 * previous header's hash, changing an old block would change every hash after it, and force all of
 * that work to be redone: that is what makes the chain hard to rewrite.
 */
import { bytesToHex, concatBytes, hexToBytes, reverseBytes } from "./bytes";
import { hashToDisplayHex, sha256d } from "./hash";
import { ByteReader, ByteWriter, type Span } from "./reader";
import { decodeScriptNum, parseScript } from "./script";
import { MAX_BLOCK_SIGOPS_COST, minimumSigopCost } from "./sigops";
import {
  isCoinbase,
  readTransaction,
  serializeTransaction,
  transactionSize,
  txid,
  wtxid,
  type Transaction,
} from "./transaction";

// ----------------------------------------------------------------------- header

export interface BlockHeader {
  version: number;
  /** Hash of the previous block, in display order. All zeros for the genesis block. */
  prevBlockHash: string;
  /** Merkle root of the block's txids, in display order. */
  merkleRoot: string;
  /** Seconds since 1970. Set by the miner, and only loosely checked by the network. */
  time: number;
  /** The difficulty target in a compact 4-byte form. See `bitsToTarget`. */
  bits: number;
  nonce: number;
}

export const HEADER_SIZE = 80;

/** Parses an 80-byte header, and reports which bytes are which field. */
export function parseBlockHeader(data: Uint8Array | string): { header: BlockHeader; spans: Span[] } {
  const bytes = typeof data === "string" ? hexToBytes(data) : data;
  if (bytes.length !== HEADER_SIZE) throw new Error(`a block header is 80 bytes, got ${bytes.length}`);
  const reader = new ByteReader(bytes);
  reader.spans = [];
  const header = readBlockHeader(reader);
  return { header, spans: reader.spans };
}

export function readBlockHeader(reader: ByteReader): BlockHeader {
  return {
    version: reader.field("version", () => reader.readInt32()),
    prevBlockHash: reader.field("prev_block", () => bytesToHex(reverseBytes(reader.readBytes(32)))),
    merkleRoot: reader.field("merkle_root", () => bytesToHex(reverseBytes(reader.readBytes(32)))),
    time: reader.field("time", () => reader.readUint32()),
    bits: reader.field("bits", () => reader.readUint32()),
    nonce: reader.field("nonce", () => reader.readUint32()),
  };
}

export function serializeBlockHeader(h: BlockHeader): Uint8Array {
  return new ByteWriter()
    .writeInt32(h.version)
    .writeBytes(reverseBytes(hexToBytes(h.prevBlockHash)))
    .writeBytes(reverseBytes(hexToBytes(h.merkleRoot)))
    .writeUint32(h.time)
    .writeUint32(h.bits)
    .writeUint32(h.nonce)
    .toBytes();
}

/** The block's id: double SHA-256 of the header, shown byte-reversed (so it starts with the zeros). */
export function blockHash(header: BlockHeader): string {
  return hashToDisplayHex(sha256d(serializeBlockHeader(header)));
}

// ------------------------------------------------------------------ proof of work

/** The easiest target allowed on mainnet, and what difficulty 1 means. */
export const POW_LIMIT_BITS = 0x1d00ffff;
/** The easiest target on regtest, a private test chain: about one hash in two works. */
export const REGTEST_BITS = 0x207fffff;
const TARGET_TIMESPAN = 14 * 24 * 60 * 60; // two weeks: what 2016 blocks should take
export const RETARGET_INTERVAL = 2016;

/**
 * Expands the compact `bits` into the full 256-bit target.
 *
 * `bits` is a tiny floating-point number: the top byte is an exponent (how many bytes long the target
 * is) and the low three bytes are the start of it. So 0x1d00ffff means 0x00ffff followed by 26 zero bytes.
 * Returns null if the encoding is not valid (negative, or too large to fit in 256 bits).
 */
export function bitsToTarget(bits: number): bigint | null {
  const size = bits >>> 24;
  const word = bits & 0x007fffff;
  if (word !== 0 && (bits & 0x00800000) !== 0) return null; // the sign bit: negative targets are nonsense
  if (word !== 0 && (size > 34 || (word > 0xff && size > 33) || (word > 0xffff && size > 32))) return null; // overflow
  return size <= 3 ? BigInt(word >> (8 * (3 - size))) : BigInt(word) << BigInt(8 * (size - 3));
}

/** The reverse of `bitsToTarget`: squeezes a target back into the compact form (rounding down). */
export function targetToBits(target: bigint): number {
  if (target <= 0n) return 0;
  let size = Math.ceil(target.toString(16).length / 2);
  let compact = Number(size <= 3 ? target << BigInt(8 * (3 - size)) : target >> BigInt(8 * (size - 3)));
  if (compact & 0x00800000) {
    compact >>>= 8; // keep the top bit clear so it is not read as a sign
    size++;
  }
  return (compact | (size << 24)) >>> 0;
}

/** How many times harder than the easiest allowed target this is: the number news sites quote. */
export function difficulty(bits: number): number {
  const target = bitsToTarget(bits);
  if (target === null || target === 0n) return Number.NaN;
  return Number(bitsToTarget(POW_LIMIT_BITS)!) / Number(target);
}

/**
 * The work a block at this difficulty proves: how many hashes, on average, it takes to find one. Nodes add this up
 * along a branch ("chain work") and follow the branch with the most, not the one with the most blocks.
 *
 * It is 2^256 / (target + 1): the chance that one hash is at or below the target is (target + 1) / 2^256. Bitcoin
 * Core's `GetBitsProof` computes the same number as `~target / (target + 1) + 1` to stay inside 256 bits. Like Core,
 * a target that is zero, negative or too large encodes no work at all: 0.
 */
export function blockWork(bits: number): bigint {
  const target = bitsToTarget(bits);
  if (target === null || target === 0n) return 0n;
  return (1n << 256n) / (target + 1n);
}

/** Reads a block hash (display hex) as the big number it is compared against the target as. */
export function hashAsNumber(hash: string): bigint {
  return BigInt(`0x${hash}`);
}

export interface ProofOfWork {
  /** True if the hash is at or below the target (and the target is a legal one). */
  ok: boolean;
  target: bigint | null;
  hash: string;
  /** How many leading zero bits the hash has. More zeros means more luck, and more work. */
  leadingZeroBits: number;
  /** On average, how many hashes a miner must try to find one this good. */
  expectedHashes: number;
}

export function checkProofOfWork(header: BlockHeader, powLimitBits: number = POW_LIMIT_BITS): ProofOfWork {
  const hash = blockHash(header);
  const target = bitsToTarget(header.bits);
  const powLimit = bitsToTarget(powLimitBits)!;
  const valid = target !== null && target > 0n && target <= powLimit;
  const number = hashAsNumber(hash);
  return {
    ok: valid && number <= target!,
    target,
    hash,
    leadingZeroBits: number === 0n ? 256 : 256 - number.toString(2).length,
    expectedHashes: valid ? 2 ** 256 / (Number(target!) + 1) : Number.NaN,
  };
}

/**
 * The target for the first block of a new 2016-block period, from the period just ended.
 *
 * Every 2016 blocks the network compares how long they took with two weeks and rescales the target:
 * if blocks came too fast the target shrinks (harder), if too slowly it grows. The change is capped
 * at a factor of four either way.
 *
 * `firstTime` and `lastTime` are the timestamps of the first and the last block of the period that
 * just ended. Note it is the time across 2015 gaps, not 2016: a famous off-by-one that is now part
 * of the rules. `lastBits` is the last block's bits.
 */
export function retargetBits(lastBits: number, firstTime: number, lastTime: number): number {
  const timespan = Math.min(Math.max(lastTime - firstTime, TARGET_TIMESPAN / 4), TARGET_TIMESPAN * 4);
  const old = bitsToTarget(lastBits);
  if (old === null) throw new Error("invalid bits");
  const powLimit = bitsToTarget(POW_LIMIT_BITS)!;
  let next = (old * BigInt(timespan)) / BigInt(TARGET_TIMESPAN);
  if (next > powLimit) next = powLimit;
  return targetToBits(next);
}

export interface DifficultyContext {
  /** The height of the block being checked. */
  height: number;
  /** The bits its header claims. */
  bits: number;
  /** The previous block's bits and time (not needed for the genesis block). */
  prevBits?: number;
  prevTime?: number;
  /** The time of the block 2016 before this one: the start of the period just ended. Needed at a retarget block. */
  periodStartTime?: number;
}

export interface DifficultyVerdict {
  ok: boolean;
  /** The bits the rules require here. */
  expectedBits: number | null;
  detail: string;
  /** True when this block is the first of a new 2016-block period, where difficulty is recalculated. */
  retarget: boolean;
}

/**
 * Is this the difficulty the rules require at this point in the chain? Proof of work only shows that the hash is below
 * the target the header CLAIMS; this checks the claim. On mainnet the rule is: inside a 2016-block period the target does
 * not change, and on the first block of a period it is recalculated from how long the last period took.
 */
export function checkDifficultyRule(ctx: DifficultyContext): DifficultyVerdict {
  const hex = (n: number) => `0x${(n >>> 0).toString(16).padStart(8, "0")}`;
  if (ctx.height === 0) {
    const ok = ctx.bits === POW_LIMIT_BITS;
    return { ok, expectedBits: POW_LIMIT_BITS, retarget: false, detail: ok ? "The first block uses the easiest allowed difficulty." : `The first block must use ${hex(POW_LIMIT_BITS)}.` };
  }
  if (ctx.prevBits === undefined) throw new Error("the previous block's bits are needed");
  if (ctx.height % RETARGET_INTERVAL !== 0) {
    const ok = ctx.bits === ctx.prevBits;
    return {
      ok,
      expectedBits: ctx.prevBits,
      retarget: false,
      detail: ok
        ? `Inside a 2016-block period the difficulty cannot change, and this block's ${hex(ctx.bits)} matches the previous block's.`
        : `Inside a 2016-block period the difficulty cannot change: it must be ${hex(ctx.prevBits)}, but the header says ${hex(ctx.bits)}.`,
    };
  }
  if (ctx.prevTime === undefined || ctx.periodStartTime === undefined) throw new Error("the period's start and end times are needed at a retarget");
  const expected = retargetBits(ctx.prevBits, ctx.periodStartTime, ctx.prevTime);
  const ok = ctx.bits === expected;
  const days = (ctx.prevTime - ctx.periodStartTime) / 86_400;
  return {
    ok,
    expectedBits: expected,
    retarget: true,
    detail: ok
      ? `This block starts a new period, so the difficulty is recalculated: the last 2016 blocks took ${days.toFixed(1)} days instead of 14, and the rules give ${hex(expected)}, which is what the header says.`
      : `This block starts a new period. The last 2016 blocks took ${days.toFixed(1)} days, so the difficulty must be ${hex(expected)}, but the header says ${hex(ctx.bits)}.`,
  };
}

// ------------------------------------------------------------------ merkle trees

/** A merkle tree pairs hashes up, level by level, until one hash (the root) is left. */
function hashPair(left: Uint8Array, right: Uint8Array): Uint8Array {
  return sha256d(concatBytes(left, right));
}

const toInternal = (displayHex: string) => reverseBytes(hexToBytes(displayHex));
const toDisplay = (bytes: Uint8Array) => bytesToHex(reverseBytes(bytes));

export interface MerkleRoot {
  root: string;
  /**
   * True if two identical hashes were paired somewhere other than by the "duplicate the odd one out"
   * rule. That lets two different transaction lists produce the same root (CVE-2012-2459), so Bitcoin
   * rejects such blocks.
   */
  mutated: boolean;
}

/** The merkle root of a list of txids (display hex). With an odd number at any level, the last is paired with itself. */
export function merkleRoot(txids: string[]): MerkleRoot {
  if (txids.length === 0) throw new Error("a block has at least one transaction");
  let level = txids.map(toInternal);
  let mutated = false;
  while (level.length > 1) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i]!;
      const right = level[i + 1] ?? left;
      if (i + 1 < level.length && bytesToHex(left) === bytesToHex(right)) mutated = true;
      next.push(hashPair(left, right));
    }
    level = next;
  }
  return { root: toDisplay(level[0]!), mutated };
}

/**
 * Every level of the tree, from the leaves up to the root, as display hex.
 * A level with an odd number of nodes is paired with a copy of its last node, which is not repeated here.
 */
export function merkleLevels(txids: string[]): string[][] {
  let level = txids.map(toInternal);
  const levels = [level.map(toDisplay)];
  while (level.length > 1) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(hashPair(level[i]!, level[i + 1] ?? level[i]!));
    level = next;
    levels.push(level.map(toDisplay));
  }
  return levels;
}

export interface MerkleBranch {
  /** The sibling at each level, from the bottom up, in display hex. */
  siblings: string[];
  /** Which position (counting from 0) the transaction has in the block. */
  index: number;
}

/**
 * A merkle proof: just enough hashes to rebuild the root from one transaction. This is how a light
 * client can be convinced a transaction is in a block without downloading the block: the proof is
 * about log2(n) hashes long (12 for a block of 4,000 transactions).
 */
export function merkleBranch(txids: string[], index: number): MerkleBranch {
  if (index < 0 || index >= txids.length) throw new Error("no such transaction");
  let level = txids.map(toInternal);
  const siblings: string[] = [];
  let i = index;
  while (level.length > 1) {
    siblings.push(toDisplay(level[i ^ 1] ?? level[i]!));
    const next: Uint8Array[] = [];
    for (let k = 0; k < level.length; k += 2) next.push(hashPair(level[k]!, level[k + 1] ?? level[k]!));
    level = next;
    i >>= 1;
  }
  return { siblings, index };
}

/** Rebuilds the merkle root from one txid and its proof. Compare the result with the block header's. */
export function merkleRootFromBranch(txidHex: string, branch: MerkleBranch): string {
  let hash = toInternal(txidHex);
  let i = branch.index;
  for (const sibling of branch.siblings) {
    const s = toInternal(sibling);
    hash = i & 1 ? hashPair(s, hash) : hashPair(hash, s);
    i >>= 1;
  }
  return toDisplay(hash);
}

// -------------------------------------------------------------------- whole block

export interface Block {
  header: BlockHeader;
  transactions: Transaction[];
}

/** Parses a whole serialized block. Throws if bytes are left over. */
export function parseBlock(data: Uint8Array | string): Block {
  const bytes = typeof data === "string" ? hexToBytes(data) : data;
  const reader = new ByteReader(bytes);
  const header = readBlockHeader(reader);
  const count = reader.readCompactSize();
  const transactions: Transaction[] = [];
  for (let i = 0; i < count; i++) transactions.push(readTransaction(reader));
  if (reader.remaining !== 0) throw new Error(`${reader.remaining} unexpected bytes after the block`);
  return { header, transactions };
}

/** Serializes a block: header, the number of transactions, then each transaction (with witnesses). */
export function serializeBlock(block: Block): Uint8Array {
  const w = new ByteWriter().writeBytes(serializeBlockHeader(block.header)).writeCompactSize(block.transactions.length);
  for (const tx of block.transactions) w.writeBytes(serializeTransaction(tx));
  return w.toBytes();
}

/** New coins a miner may create in a block at this height, in satoshis. It halves every 210,000 blocks. */
export function blockSubsidy(height: number): bigint {
  const halvings = Math.floor(height / 210_000);
  return halvings >= 64 ? 0n : 5_000_000_000n >> BigInt(halvings);
}

const WITNESS_COMMITMENT_TAG = [0x6a, 0x24, 0xaa, 0x21, 0xa9, 0xed]; // OP_RETURN, push 36 bytes, then "aa21a9ed"

/**
 * The block height that a coinbase transaction states about itself (BIP34): the first thing in its
 * scriptSig is the height as a script number. Required since block 227,931; null if absent or unreadable.
 */
export function coinbaseHeight(coinbase: Transaction): number | null {
  const script = coinbase.inputs[0]?.scriptSig;
  if (!script || script.length < 2) return null;
  if (script[0] === 0x00) return 0; // OP_0
  if (script[0]! >= 0x51 && script[0]! <= 0x60) return script[0]! - 0x50; // OP_1..OP_16, used for heights 1 to 16
  try {
    const first = parseScript(script.slice(0, 1 + Math.min(script[0]!, 5)))[0];
    if (!first?.data || first.data.length === 0 || first.data.length > 5) return null;
    return decodeScriptNum(first.data, 5);
  } catch {
    return null;
  }
}

export interface BlockCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface BlockAnalysis {
  hash: string;
  txids: string[];
  /** The merkle root recomputed from the transactions. */
  computedMerkleRoot: string;
  merkleMatches: boolean;
  mutated: boolean;
  pow: ProofOfWork;
  size: number;
  weight: number;
  vsize: number;
  /** Total of the coinbase's outputs: the subsidy plus all the fees in the block. */
  coinbaseTotal: bigint;
  /** What the network allows as new coins at this height, if the height is known. */
  subsidy: bigint | null;
  /** Fees paid by every transaction in the block, deduced as (what the coinbase claims) minus (subsidy). */
  impliedFees: bigint | null;
  coinbaseHeight: number | null;
  /**
   * The signature operation cost that can be counted from the block alone (see `minimumSigopCost`). The full cost also
   * needs the outputs being spent, and can only be higher.
   */
  minSigopCost: number;
  witnessCommitment: { present: boolean; expected: string | null; actual: string | null; ok: boolean };
  /** A plain list of what was checked and how it came out. */
  checks: BlockCheck[];
  /** True when every check passed. */
  valid: boolean;
}

const sats = (n: bigint) => `${n.toLocaleString("en-US")} sat`;

/**
 * Everything a node can check about a block without knowing the chain's history: that the
 * transactions hash to the merkle root, that the header's hash meets its target, that the coinbase is
 * where it should be, that the SegWit witness commitment is right, and that the signature operations it can count are
 * within the limit. That count is a minimum: the rest needs the outputs being spent.
 *
 * It does NOT check that each transaction's signatures are valid or that its inputs exist and are unspent
 * (that needs the UTXO set), nor that `bits` is the right difficulty for this point in the chain
 * (that needs earlier headers: see `retargetBits`). Pass `height` if you know it, to check the subsidy.
 */
export function analyzeBlock(block: Block, height?: number, options: { powLimitBits?: number } = {}): BlockAnalysis {
  const { header, transactions } = block;
  const checks: BlockCheck[] = [];
  const txids = transactions.map(txid);
  const wtxids = transactions.map(wtxid);

  // 1. merkle root
  const { root, mutated } = merkleRoot(txids);
  const merkleMatches = root === header.merkleRoot;
  checks.push({
    name: "Merkle root",
    ok: merkleMatches && !mutated,
    detail: mutated
      ? "The transaction list contains a duplicated pair that makes the merkle root ambiguous, so the block is rejected."
      : merkleMatches
        ? `Hashing the ${transactions.length} transactions together gives the merkle root in the header.`
        : `The transactions hash to ${root}, but the header says ${header.merkleRoot}.`,
  });

  // 2. proof of work
  const pow = checkProofOfWork(header, options.powLimitBits);
  checks.push({
    name: "Proof of work",
    ok: pow.ok,
    detail: pow.target === null
      ? "The difficulty (bits) in the header is not a valid target."
      : pow.ok
        ? `The block's hash has ${pow.leadingZeroBits} leading zero bits and is below the target.`
        : "The block's hash is above the target, so this is not a valid block.",
  });

  // 3. the coinbase
  const first = transactions[0];
  const coinbaseFirst = !!first && isCoinbase(first);
  const strayCoinbase = transactions.slice(1).some(isCoinbase);
  checks.push({
    name: "Coinbase",
    ok: coinbaseFirst && !strayCoinbase,
    detail: !coinbaseFirst
      ? "The first transaction must be the coinbase, which creates the block's new coins."
      : strayCoinbase
        ? "Only the first transaction may be a coinbase."
        : "The first transaction is a coinbase, and no other transaction is.",
  });

  // 4. subsidy and implied fees
  const coinbaseTotal = first ? first.outputs.reduce((n, o) => n + o.value, 0n) : 0n;
  const claimedHeight = first ? coinbaseHeight(first) : null;
  const knownHeight = height ?? (header.version >= 2 ? claimedHeight ?? undefined : undefined);
  const subsidy = knownHeight === undefined ? null : blockSubsidy(knownHeight);
  const impliedFees = subsidy === null ? null : coinbaseTotal - subsidy;
  if (subsidy !== null && impliedFees !== null) {
    checks.push({
      name: "Coinbase amount",
      ok: impliedFees >= 0n,
      detail:
        impliedFees >= 0n
          ? `The coinbase claims ${sats(coinbaseTotal)}: the ${sats(subsidy)} subsidy at height ${knownHeight!.toLocaleString("en-US")} plus ${sats(impliedFees)} in fees.`
          : `The coinbase claims ${sats(coinbaseTotal)}, less than the ${sats(subsidy)} it was allowed (a miner may leave coins unclaimed).`,
    });
    // Claiming MORE than subsidy + fees is invalid, but proving it needs every input's value; not done here.
  }
  if (height !== undefined && claimedHeight !== null && claimedHeight !== height && header.version >= 2) {
    checks.push({ name: "Height in coinbase", ok: false, detail: `The coinbase says height ${claimedHeight}, but this is block ${height}.` });
  }

  // 5. witness commitment (BIP141)
  const anyWitness = transactions.some((t) => t.inputs.some((i) => i.witness.length > 0));
  let commitment: string | null = null;
  if (first) {
    for (const out of first.outputs) {
      const s = out.scriptPubKey;
      if (s.length >= 38 && WITNESS_COMMITMENT_TAG.every((b, i) => s[i] === b)) commitment = bytesToHex(s.slice(6, 38)); // the last one counts
    }
  }
  let expected: string | null = null;
  const reserved = first?.inputs[0]?.witness[0];
  if (anyWitness && first && reserved?.length === 32) {
    const witnessRoot = merkleRoot(["00".repeat(32), ...wtxids.slice(1)]).root; // the coinbase's wtxid counts as zero
    expected = bytesToHex(sha256d(concatBytes(reverseBytes(hexToBytes(witnessRoot)), reserved)));
  }
  const witnessOk = anyWitness ? commitment !== null && commitment === expected : true;
  if (anyWitness || commitment !== null) {
    checks.push({
      name: "Witness commitment",
      ok: witnessOk,
      detail: witnessOk
        ? "The coinbase commits to every transaction's witness data, so SegWit signatures are covered by the block too."
        : commitment === null
          ? "The block has SegWit transactions but the coinbase has no witness commitment."
          : "The witness commitment in the coinbase does not match the block's witness data.",
    });
  }

  // 6. signature operations: the part that needs no coins, as in Bitcoin Core's CheckBlock
  const minSigopCost = transactions.reduce((n, t) => n + minimumSigopCost(t), 0);
  const count = (n: number) => n.toLocaleString("en-US");
  checks.push({
    name: "Signature operations",
    ok: minSigopCost <= MAX_BLOCK_SIGOPS_COST,
    detail:
      minSigopCost <= MAX_BLOCK_SIGOPS_COST
        ? `Bitcoin limits how much signature checking a block may ask for. This one's input and output scripts use at least ${count(minSigopCost)} of the ${count(MAX_BLOCK_SIGOPS_COST)} allowed. Spending P2SH and SegWit coins can add more, which is not counted here because it needs the coins being spent.`
        : `The block's input and output scripts alone ask for at least ${count(minSigopCost)} in signature checks, over the ${count(MAX_BLOCK_SIGOPS_COST)} a block may have.`,
  });

  const sizes = transactions.map(transactionSize);
  const countBytes = transactions.length < 253 ? 1 : transactions.length < 65_536 ? 3 : 5;
  const weight = sizes.reduce((n, s) => n + s.weight, 0) + (HEADER_SIZE + countBytes) * 4;
  const size = sizes.reduce((n, s) => n + s.size, 0) + HEADER_SIZE + countBytes;

  return {
    hash: pow.hash,
    txids,
    computedMerkleRoot: root,
    merkleMatches,
    mutated,
    pow,
    size,
    weight,
    vsize: Math.ceil(weight / 4),
    coinbaseTotal,
    subsidy,
    impliedFees,
    coinbaseHeight: claimedHeight,
    minSigopCost,
    witnessCommitment: { present: commitment !== null, expected, actual: commitment, ok: witnessOk },
    checks,
    valid: checks.every((c) => c.ok),
  };
}
