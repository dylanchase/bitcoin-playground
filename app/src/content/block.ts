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
