/**
 * Plain-English text for blocks. Edit freely: this file is only words.
 */
export const BLOCK_GLOSSARY: { term: string; text: string }[] = [
  {
    term: "Block",
    text: "A batch of transactions that the network agreed on, plus an 80-byte header. About every ten minutes a miner finds a new one and adds it to the end of the chain.",
  },
  {
    term: "Hash",
    text: "A fingerprint of the header. The same header always gives the same hash, and changing any single bit gives a completely different one. A block's hash is its name.",
  },
  {
    term: "Proof of work",
    text: "The network only accepts a block whose hash, read as a number, is below a target. There is no shortcut to finding one: a miner changes the nonce and tries again, trillions of times. Finding it proves that a lot of work was done, and checking it takes one hash.",
  },
  {
    term: "Target and difficulty",
    text: "The target is the number the hash must fall below. A smaller target is harder. Difficulty is how many times harder than the easiest possible target it is. Every 2016 blocks (about two weeks) it is adjusted so blocks keep arriving about every ten minutes, however many miners there are.",
  },
  {
    term: "Nonce",
    text: "A number the miner changes to get a different hash. It is the only part of the header made to be changed freely.",
  },
  {
    term: "Previous block hash",
    text: "Each header contains the hash of the one before it. That link is the 'chain'. To change an old transaction you would have to redo the work for its block and for every block after it.",
  },
  {
    term: "Merkle root",
    text: "A single hash that stands for all of the block's transactions. Transactions are hashed in pairs, and the results in pairs, and so on up to one hash. Change any transaction and the root changes, and so does the block's hash.",
  },
  {
    term: "Coinbase",
    text: "The first transaction in every block. The miner writes it themselves: it creates the block's new coins (the subsidy) and collects all the fees. It spends no earlier output.",
  },
  {
    term: "Signature operations",
    text: "Checking a signature is slow work, so Bitcoin limits how much of it one block can ask for, separately from the block's size. Each signature check written in a script has a cost, and a block's total may be at most 80,000. Nodes refuse a block that goes over.",
  },
  {
    term: "Subsidy and halving",
    text: "The new coins a miner may create. It started at 50 bitcoin and halves every 210,000 blocks (about four years). Fees are paid on top of it.",
  },
];

/** Text for each byte range of the 80-byte header, keyed by the span's name. */
export const HEADER_SPAN_TEXT: Record<string, { label: string; text: string }> = {
  version: {
    label: "Version",
    text: "Four bytes, little-endian. Today the top bits are fixed and the low bits are used by miners to signal support for upcoming upgrades (BIP9).",
  },
  prev_block: {
    label: "Previous block hash",
    text: "The hash of the block before this one, byte for byte as it is hashed (which is the reverse of how block explorers write it). This link is what makes it a chain.",
  },
  merkle_root: {
    label: "Merkle root",
    text: "One hash standing for every transaction in the block. Also stored in reverse order compared with how it is usually written.",
  },
  time: {
    label: "Time",
    text: "When the miner says the block was made, in seconds since 1 January 1970. The network only requires it to be roughly right: later than the median of the last 11 blocks, and not more than two hours ahead.",
  },
  bits: {
    label: "Bits (difficulty target)",
    text: "The target in a compact form: the first byte says how many bytes long the target is, and the next three are its first digits. The block's hash must be below it.",
  },
  nonce: {
    label: "Nonce",
    text: "The number miners count up through, trying to make the hash small enough. On average trillions of attempts are needed.",
  },
};

export const MERKLE_TEXT = {
  intro:
    "Every transaction in the block is hashed, then the hashes are hashed together in pairs, and the results again, until one hash is left: the merkle root in the header. If a level has an odd number of hashes, the last one is paired with itself.",
  proof:
    "This is also how a phone wallet can be sure a payment is in a block without downloading the block. It only needs the header and a short list of 'sibling' hashes, one per level: the proof below. A block of 4,000 transactions needs just 12.",
};

/** Describes the version field in words. */
export function describeVersion(version: number): string {
  const v = version >>> 0;
  if ((v & 0xe0000000) === 0x20000000) {
    const bits = [...Array(29).keys()].filter((b) => v & (1 << b));
    return bits.length ? `signals for upgrade bit${bits.length > 1 ? "s" : ""} ${bits.join(", ")} (BIP9)` : "version bits, with no upgrade signalled";
  }
  return `an old-style version number (${version})`;
}

/** Text for stale blocks: blocks that lost a race for their height. Only a chain source that keeps them (the sandbox) shows these. */
export const STALE_TEXT = {
  listTitle: "Stale blocks",
  listIntro:
    "Blocks this node has seen that are not on its chain. Each one lost a race: another block at the same height ended up on the branch with the most work. The node keeps them, in case their branch ever gets more work than the chain.",
  tag: "stale",
  competedFor: (height: number) => `competed for #${height.toLocaleString("en-US")}`,
  /** The line under a stale block in the list: its size, and which block the chain kept at its height. */
  rowMeta: (txCount: number, size: string, winner: string | null) =>
    `${txCount.toLocaleString("en-US")} transaction${txCount === 1 ? "" : "s"} · ${size} · ${
      winner ? `the chain kept ${winner.slice(0, 8)}…${winner.slice(-8)}` : "the chain is not that tall now"
    }`,
  hadRival: "had a rival",
  hadRivalHelp: "Another block competed for this height and lost. It is listed under Stale blocks.",
  bannerTitle: "A stale block: not on the chain this node follows",
  banner: (height: number) =>
    `It competed for height ${height.toLocaleString("en-US")}, and another block at that height ended up on the branch with the most work.`,
  openWinner: "Open the block that won",
  confirmations:
    "It has 0 confirmations: it is not part of the chain the node follows. Its transactions count only if the winning chain has them too.",
  checkedFull: "This node checked it in full while it was on the chain, including every transaction against the coins it spent.",
  checkedHeader:
    "This node only checked what needs no coins: its proof of work, merkle root, structure and size, and the part of its signature operations that shows without them. It never checked the transactions against the coins they spend, because it never switched to this branch.",
  detailHeight: "(stale: it lost the race for this height)",
};
