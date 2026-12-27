/**
 * Plain-English text for transaction views. Edit freely: this file is only words.
 */
import type { ScriptType } from "@playground/engine";

export const SCRIPT_TYPES: Record<ScriptType, { name: string; blurb: string }> = {
  p2pk: {
    name: "Pay to public key (P2PK)",
    blurb:
      "The oldest kind of output. The public key itself sits in the output, and whoever holds the matching private key can spend it. Early miners were paid this way. It has no address.",
  },
  p2pkh: {
    name: "Legacy address (starts with 1)",
    blurb:
      "Locked to the hash of a public key. To spend it you reveal the public key and sign with the private key. Written as an address starting with 1.",
  },
  p2sh: {
    name: "Script-hash address (starts with 3)",
    blurb:
      "Locked to the hash of a script that the spender reveals later. It is used for multisig wallets, and to wrap SegWit in a way old wallets could pay to. Written as an address starting with 3.",
  },
  p2wpkh: {
    name: "SegWit address (starts with bc1q, short)",
    blurb:
      "Like a legacy address, but the signature is kept in a separate witness area, which makes the transaction cheaper. Written as a shorter address starting with bc1q.",
  },
  p2wsh: {
    name: "SegWit script address (starts with bc1q, long)",
    blurb:
      "Locked to the hash of a script, like a script-hash address, but with SegWit's cheaper witness area. Common for multisig. Written as a longer address starting with bc1q.",
  },
  p2tr: {
    name: "Taproot address (starts with bc1p)",
    blurb:
      "Locked to a single public key that can secretly stand for many different ways of spending. Spending with just a signature looks the same whatever the other options were. Written as an address starting with bc1p.",
  },
  multisig: {
    name: "Bare multisig",
    blurb:
      "Needs M signatures out of N listed public keys, written directly in the output rather than behind a hash. Rare today.",
  },
  nulldata: {
    name: "Data (OP_RETURN)",
    blurb:
      "Not money. This output carries a small piece of data and can never be spent, so nodes do not need to remember it.",
  },
  witness_unknown: {
    name: "Future SegWit version",
    blurb:
      "A SegWit version nobody has defined yet. For now the network lets anyone spend it, which keeps the door open for future upgrades.",
  },
  nonstandard: {
    name: "Custom script",
    blurb: "A script that does not match any of the common patterns.",
  },
};

export const GLOSSARY: { term: string; text: string }[] = [
  {
    term: "Input",
    text: "A pointer to an earlier output that this transaction is spending, plus the proof that the spender is allowed to. Coins are never edited in place: an input uses up a whole output.",
  },
  {
    term: "Output",
    text: "An amount of bitcoin together with a locking script that says who can spend it next. Every output starts life unspent, and is destroyed when some later input spends it.",
  },
  {
    term: "Change",
    text: "There is no 'change' field. Because an input must use a whole output, a wallet usually sends the leftover back to itself as one more ordinary output. Nothing in the transaction marks which one it is.",
  },
  {
    term: "Fee",
    text: "There is no fee field either. The fee is whatever the inputs bring in that the outputs do not take back out. The miner who includes the transaction in a block keeps the difference.",
  },
  {
    term: "Fee rate",
    text: "The fee divided by the transaction's size, in satoshis per virtual byte (sat/vB). Miners fill limited block space, so they prefer the highest rates first.",
  },
  {
    term: "Satoshi",
    text: "The smallest unit of bitcoin. 1 BTC is 100,000,000 satoshis.",
  },
  {
    term: "txid",
    text: "The transaction's name: a hash of its contents. Change any byte and the txid changes. SegWit signatures are left out of it, so a signature can no longer alter a transaction's id.",
  },
  {
    term: "Locktime",
    text: "The earliest time or block at which the transaction may be included in a block. 0 means no restriction.",
  },
  {
    term: "Virtual size (vsize)",
    text: "A transaction's size after SegWit's discount: witness bytes count a quarter as much as other bytes. Fees are measured against this.",
  },
];

/** What the `sequence` number of an input means. */
export function describeSequence(sequence: number): string {
  if (sequence === 0xffffffff) return "final: no replacement signalled and no relative timelock";
  if (sequence === 0xfffffffe) return "final, but locktime is still enforced; replacement is not signalled";
  if (sequence & 0x80000000) return "no relative timelock; replacement is signalled (BIP125)";
  return "signals that it can be replaced by a higher-fee version (BIP125), and sets a relative timelock (BIP68)";
}

/** What the `locktime` of a transaction means. */
export function describeLockTime(lockTime: number): string {
  if (lockTime === 0) return "no restriction";
  if (lockTime < 500_000_000) return `cannot be mined before block ${lockTime.toLocaleString()}`;
  return `cannot be mined before ${new Date(lockTime * 1000).toUTCString()}`;
}

/** Text for each byte range of a serialized transaction, keyed by the span's name. */
export const SPAN_TEXT: Record<string, { label: (i?: number, item?: number) => string; text: string }> = {
  version: {
    label: () => "Version",
    text: "Four bytes, written least-significant byte first (little-endian). Version 2 transactions can use relative timelocks.",
  },
  marker: {
    label: () => "SegWit marker",
    text: "A zero byte where the number of inputs would be. No real transaction has zero inputs, so this tells nodes the transaction uses the SegWit format.",
  },
  flag: {
    label: () => "SegWit flag",
    text: "Always 01 for now. It sits right after the marker.",
  },
  input_count: {
    label: () => "Number of inputs",
    text: "A variable-length number: one byte for values below 253, more bytes for larger ones.",
  },
  prev_txid: {
    label: (i) => `Input #${i}: earlier transaction`,
    text: "The id of the earlier transaction that holds the coins being spent. Stored with its bytes in reverse order compared with how explorers show it.",
  },
  prev_vout: {
    label: (i) => `Input #${i}: output number`,
    text: "Which output of that earlier transaction is being spent, counting from 0.",
  },
  scriptsig_length: {
    label: (i) => `Input #${i}: unlocking script length`,
    text: "How many bytes the unlocking script takes.",
  },
  scriptsig: {
    label: (i) => `Input #${i}: unlocking script (scriptSig)`,
    text: "Data that unlocks the coins, usually a signature and a public key. For SegWit inputs it is empty, or a small wrapper, because the real data lives in the witness.",
  },
  sequence: {
    label: (i) => `Input #${i}: sequence`,
    text: "Once meant for replacing unconfirmed transactions. Today it signals replace-by-fee and relative timelocks. ffffffff means neither is used.",
  },
  output_count: {
    label: () => "Number of outputs",
    text: "A variable-length number, like the number of inputs.",
  },
  value: {
    label: (i) => `Output #${i}: amount`,
    text: "Eight bytes, little-endian, counted in satoshis (1 BTC is 100,000,000 satoshis).",
  },
  scriptpubkey_length: {
    label: (i) => `Output #${i}: locking script length`,
    text: "How many bytes the locking script takes.",
  },
  scriptpubkey: {
    label: (i) => `Output #${i}: locking script (scriptPubKey)`,
    text: "The rules the next spender has to satisfy to move these coins. An address is just a friendly way of writing this.",
  },
  witness_count: {
    label: (i) => `Input #${i}: number of witness items`,
    text: "SegWit only. How many pieces of witness data this input carries.",
  },
  witness_item_length: {
    label: (i, item) => `Input #${i}, witness item #${item}: length`,
    text: "How many bytes this witness item takes.",
  },
  witness_item: {
    label: (i, item) => `Input #${i}, witness item #${item}`,
    text: "A signature, a public key or a script, depending on the output type. Witness data is not part of the txid.",
  },
  locktime: {
    label: () => "Locktime",
    text: "The earliest time or block at which this transaction may be mined. 0 means no restriction.",
  },
};

/** Shown when a transaction id is not known to the API: never seen, or forgotten (replaced and dropped versions are not kept). */
/** Shown in the sandbox decoder for a transaction that is only in a stale block. */
export const TX_ONLY_IN_STALE_BLOCK =
  "This transaction is not on the chain this node follows, and not waiting in the mempool. It is only in a stale block: a reorganization took that block off the chain, and the new chain does not have this transaction, because it spent the same coins another way or the transaction no longer works there. Its outputs do not exist on the chain.";

export const TX_NOT_FOUND =
  "The network does not know this transaction. If it was replaced by another version, or dropped from the mempool, nodes forget it and it can no longer be fetched. Only versions that were mined, or are still waiting, can be loaded by id.";
