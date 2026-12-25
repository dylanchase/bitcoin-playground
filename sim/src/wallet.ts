/**
 * Wallets for the sandbox.
 *
 * A wallet is a key plus the knowledge of which outputs on the chain it can spend. It does not hold any coins:
 * "your balance" is a total of the unspent outputs locked to your key. This file chooses which of them to spend
 * (coin selection), adds a change output for the rest, works out the fee and signs.
 */
import {
  addressToScript,
  bytesToHex,
  concatBytes,
  scriptToAddress,
  tapLeafHash,
  taprootOutputKey,
  transactionSize,
  type PrevOutput,
  type Transaction,
  type TxInput,
  type TxOutput,
} from "@playground/engine";
import { MIN_RELAY_FEE_RATE, dustLimit, signalsReplaceable, type SandboxChain, type Utxo } from "./chain";
import { absoluteTimelockScript, multisigScript, NUMS_INTERNAL_KEY, p2trScript, p2wshScript, relativeTimelockScript, sortKeys, tapMultisigScript, taprootSingleLeaf } from "./scripts";
import {
  p2pkhScript,
  p2wpkhScript,
  signLegacyInput,
  signP2wpkhInput,
  signTapscript,
  signTaprootKeyPath,
  signWitnessScriptInput,
} from "./sign";
import { testKey, type TestKey, type TestKeyName } from "./testKeys";

/**
 * What kind of address a wallet uses, which decides who can spend it and how:
 *  - p2pkh: the original one key, one signature
 *  - p2wpkh: one key, SegWit (smaller and cheaper)
 *  - p2tr: one key, Taproot (a Schnorr signature)
 *  - p2wsh-multisig: m of n keys must sign, SegWit style: the whole script is revealed when spent
 *  - p2tr-multisig: m of n keys, Taproot style: no key path, spent through a script revealed only when used
 *  - p2wsh-timelock: one key, but only after a delay: a number of blocks after the coin is mined, or not before a given block
 */
export type WalletKind = "p2wpkh" | "p2pkh" | "p2tr" | "p2wsh-multisig" | "p2tr-multisig" | "p2wsh-timelock";

export interface Wallet {
  /** Unique, and what the interface shows. */
  name: string;
  kind: WalletKind;
  /** One line about who can spend from it. */
  description: string;
  /** Everyone who holds one of its keys. One for a single-key wallet. */
  keys: TestKey[];
  /** The first key: the owner of a single-key wallet. */
  key: TestKey;
  /** How many of `keys` must sign. 1 for a single-key wallet. */
  required: number;
  /** The locking script of this wallet's address. */
  script: Uint8Array;
  /** The regtest address (bcrt1… for SegWit and Taproot, m… or n… for legacy). */
  address: string;
  /** P2WSH multisig: the script that is revealed, and hashed in the address. */
  witnessScript?: Uint8Array;
  /** Timelock wallets: how long the coins are locked. `blocks`: after they are this old. `untilHeight`: not before this block. */
  timelock?: { blocks: number } | { untilHeight: number };
  /** Taproot wallets: what is needed to spend through the key path or the script path. */
  taproot?: { internalKey: Uint8Array; leafScript?: Uint8Array; controlBlock?: Uint8Array; merkleRoot?: Uint8Array };
}

const xOnly = (key: TestKey) => key.publicKey.slice(1);

export function createWallet(name: TestKeyName, kind: "p2wpkh" | "p2pkh" | "p2tr" = "p2wpkh"): Wallet {
  const key = testKey(name);
  const base = { name: kind === "p2wpkh" ? name : `${name} (${kind === "p2tr" ? "Taproot" : "legacy"})`, keys: [key], key, required: 1 };
  if (kind === "p2tr") {
    const output = taprootOutputKey(xOnly(key))!; // no script tree: the output key is the key plus a tweak of nothing (BIP86)
    const script = p2trScript(output.key);
    return { ...base, kind, description: `${name}'s key only. A Taproot address: it looks the same on the chain as any other Taproot spend.`, script, address: scriptToAddress(script, "regtest")!, taproot: { internalKey: xOnly(key) } };
  }
  const script = kind === "p2wpkh" ? p2wpkhScript(key.publicKeyHash) : p2pkhScript(key.publicKeyHash);
  const description = kind === "p2wpkh" ? `${name}'s key only.` : `${name}'s key only, in the original pre-SegWit style.`;
  return { ...base, kind, description, script, address: scriptToAddress(script, "regtest")! };
}

/**
 * A wallet whose coins cannot move until a delay has passed, then one key can spend them.
 * `blocks` is relative: that many blocks after each coin was mined. `untilHeight` is absolute: not before that block.
 */
export function createTimelockWallet(name: TestKeyName, lock: { blocks: number } | { untilHeight: number }): Wallet {
  const key = testKey(name);
  const relative = "blocks" in lock;
  const witnessScript = relative ? relativeTimelockScript(lock.blocks, key.publicKey) : absoluteTimelockScript(lock.untilHeight, key.publicKey);
  const script = p2wshScript(witnessScript);
  return {
    name: relative ? `${name}'s timer (${lock.blocks} blocks)` : `${name}'s timer (until block ${lock.untilHeight})`,
    kind: "p2wsh-timelock",
    description: relative ? `${name}'s key, but only once a coin is ${lock.blocks} blocks old.` : `${name}'s key, but not before block ${lock.untilHeight}.`,
    keys: [key],
    key,
    required: 1,
    script,
    address: scriptToAddress(script, "regtest")!,
    witnessScript,
    timelock: lock,
  };
}

/**
 * A wallet shared by several keyholders, where `required` of them must sign to spend.
 * `p2wsh` is the SegWit way; `p2tr` is the Taproot way.
 */
export function createMultisigWallet(names: TestKeyName[], required: number, kind: "p2wsh" | "p2tr" = "p2wsh"): Wallet {
  const keys = [...names.map(testKey)].sort((a, b) => (bytesToHex(a.publicKey) < bytesToHex(b.publicKey) ? -1 : 1)); // BIP67 order
  const label = `${required}-of-${keys.length} ${names.join(" + ")}`;
  const description = `${required} of ${keys.length} keys must sign: ${names.join(", ")}.`;
  if (kind === "p2wsh") {
    const witnessScript = multisigScript(required, sortKeys(keys.map((k) => k.publicKey)));
    const script = p2wshScript(witnessScript);
    return { name: label, kind: "p2wsh-multisig", description, keys, key: keys[0]!, required, script, address: scriptToAddress(script, "regtest")!, witnessScript };
  }
  const leafScript = tapMultisigScript(required, keys.map(xOnly));
  const single = taprootSingleLeaf(NUMS_INTERNAL_KEY, leafScript);
  return {
    name: `${label} (Taproot)`,
    kind: "p2tr-multisig",
    description: `${description} The key path is switched off, so the script is the only way in.`,
    keys,
    key: keys[0]!,
    required,
    script: single.script,
    address: scriptToAddress(single.script, "regtest")!,
    taproot: { internalKey: NUMS_INTERNAL_KEY, leafScript, controlBlock: single.controlBlock, merkleRoot: tapLeafHash(leafScript) },
  };
}

export class WalletError extends Error {}

export interface Balance {
  /** Coins in blocks and old enough to spend. */
  spendable: bigint;
  /** Mining rewards still waiting for their 100 blocks. */
  immature: bigint;
  /** Arriving: outputs to this wallet in pending transactions. */
  incoming: bigint;
  /** Leaving: coins of this wallet that pending transactions are spending. */
  outgoing: bigint;
  /** What you would have once everything pending is mined: spendable + immature + incoming - outgoing. */
  total: bigint;
}

/** Coins this wallet could spend in a new transaction: mature, and not already spent by something pending. */
export function spendableCoins(chain: SandboxChain, wallet: Wallet): Utxo[] {
  return [...chain.confirmedCoins(wallet.script), ...chain.pendingCoins(wallet.script)].filter(
    (c) => chain.isMature(c) && !chain.mempoolSpender(c.txid, c.vout),
  );
}

export function walletBalance(chain: SandboxChain, wallet: Wallet): Balance {
  const confirmed = chain.confirmedCoins(wallet.script);
  let spendable = 0n;
  let immature = 0n;
  let outgoing = 0n;
  for (const c of confirmed) {
    if (!chain.isMature(c)) immature += c.value;
    else if (chain.mempoolSpender(c.txid, c.vout)) outgoing += c.value;
    else spendable += c.value;
  }
  // Unconfirmed change and payments, minus whatever pending transactions then spend again.
  let incoming = 0n;
  for (const entry of chain.mempool.values()) {
    entry.tx.outputs.forEach((o, vout) => {
      if (bytesToHex(o.scriptPubKey) === bytesToHex(wallet.script)) incoming += chain.mempoolSpender(entry.txid, vout) ? 0n : o.value;
    });
  }
  return { spendable, immature, incoming, outgoing, total: spendable + immature + incoming };
}

export interface PaymentRequest {
  /** An address or a locking script. */
  to: string | Uint8Array;
  /** Satoshis. Ignored for a sweep. */
  amount: bigint;
  /** More outputs, after the first. One transaction can pay several people. */
  extraOutputs?: { to: string | Uint8Array; amount: bigint }[];
  /**
   * Send everything the coins hold, less the fee and any extra outputs, to `to`, with no change. Needs `coins`. A higher fee
   * then comes out of what `to` receives.
   */
  sweep?: boolean;
  /** Satoshis per virtual byte. */
  feeRate: number;
  /** Pay exactly this fee, in satoshis, instead of working it out from `feeRate`. Saves signing twice when the size is known. */
  fee?: bigint;
  /**
   * Spend exactly these coins instead of choosing. This is how to make a deliberate double spend.
   * Without it, coins already being spent by a pending transaction are never chosen.
   */
  coins?: Utxo[];
  /** Where change goes. Defaults to a new output to the same wallet. */
  changeTo?: Uint8Array;
  /**
   * Which keyholders sign, by name. Only matters for shared wallets: the default is the first `required` of them.
   * Give fewer than `required` to see what an under-signed transaction looks like to a node.
   */
  signers?: string[];
  /**
   * Whether the payment announces that it may be replaced by a higher-fee version (BIP125). Default true, as most wallets
   * do. A node following full RBF (the sandbox default, see `ChainOptions.fullRbf`) replaces it either way.
   */
  replaceable?: boolean;
}

export interface Payment {
  tx: Transaction;
  fee: bigint;
  vsize: number;
  feeRate: number;
  inputs: Utxo[];
  /** The change output's index, or null if there was no change. */
  changeIndex: number | null;
  /** Built as a sweep: the first output took whatever was left. */
  sweep?: boolean;
}

const RBF_SEQUENCE = 0xfffffffd; // signals that a later transaction may replace this one (BIP125)

/**
 * Builds and signs a payment. Throws `WalletError` with a readable message if the wallet cannot afford it.
 *
 * The steps are the ones every wallet takes: choose coins that add up to at least the amount plus the fee,
 * send the amount, send what is left over back to yourself as change (otherwise it all becomes fee), and sign.
 * The fee depends on the size of the signed transaction, which depends on how many coins were chosen, so we
 * build, measure and adjust until it settles.
 */
export function buildPayment(chain: SandboxChain, wallet: Wallet, request: PaymentRequest): Payment {
  const { feeRate } = request;
  const sweep = request.sweep ?? false;
  const toScript = typeof request.to === "string" ? decodeAddress(request.to) : request.to;
  const extras: TxOutput[] = (request.extraOutputs ?? []).map((o) => ({ value: o.amount, scriptPubKey: typeof o.to === "string" ? decodeAddress(o.to) : o.to }));
  if (sweep && !request.coins) throw new WalletError("A sweep needs the coins to spend.");
  const checkAmount = (value: bigint, script: Uint8Array) => {
    if (script[0] === 0x6a && value === 0n) return; // OP_RETURN: a data output carries no coins, and is never spent
    if (value <= 0n) throw new WalletError("Amount must be more than zero.");
    if (value < dustLimit(script)) throw new WalletError(`${value} sat is dust: below ${dustLimit(script)} sat nodes will not relay it.`);
  };
  if (!sweep) checkAmount(request.amount, toScript);
  for (const o of extras) checkAmount(o.value, o.scriptPubKey);
  if (feeRate < 0) throw new WalletError("The fee rate cannot be negative.");
  const extraTotal = extras.reduce((n, o) => n + o.value, 0n);

  const pool = request.coins ?? spendableCoins(chain, wallet).sort((a, b) => (a.value < b.value ? 1 : -1)); // biggest first
  if (pool.length === 0) throw new WalletError(describeEmpty(chain, wallet));
  const changeScript = request.changeTo ?? wallet.script;

  let fee = request.fee ?? 0n;
  for (let attempt = 0; attempt < 8; attempt++) {
    // Choose coins until they cover the amount and the fee as currently estimated.
    const chosen: Utxo[] = [];
    let have = 0n;
    for (const coin of request.coins ?? pool) {
      if (have >= request.amount + extraTotal + fee && !request.coins) break;
      chosen.push(coin);
      have += coin.value;
    }
    // A sweep sends whatever is left: the amount follows the fee.
    // `amount` is everything the outputs send, the first output's share and the extra outputs together.
    const amount = sweep ? have - fee : request.amount + extraTotal;
    if (sweep) {
      if (amount - extraTotal < dustLimit(toScript)) throw new WalletError(`After a fee of ${fee} sat, only ${amount - extraTotal} sat would be left to send: too little to relay.`);
    } else if (have < amount + fee) {
      const spendable = spendableCoins(chain, wallet).reduce((n, c) => n + c.value, 0n);
      throw new WalletError(`Not enough coins: sending ${amount} sat plus about ${fee} sat in fees needs ${amount + fee} sat, and this wallet can spend ${request.coins ? have : spendable} sat.`);
    }

    const change = have - amount - fee;
    const outputs: TxOutput[] = [{ value: amount - extraTotal, scriptPubKey: toScript }, ...extras];
    const keepChange = !sweep && change >= dustLimit(changeScript);
    if (keepChange) outputs.push({ value: change, scriptPubKey: changeScript });
    const tx = sign(wallet, chosen, outputs, request.signers, request.replaceable ?? true);
    const size = transactionSize(tx);
    const needed = BigInt(Math.ceil(feeRate * size.vsize));
    // If the fee we guessed is enough, and not wastefully more than needed (when there is no change to take the slack), we are done.
    const actual = have - outputs.reduce((n, o) => n + o.value, 0n);
    // ECDSA signatures vary by a byte from one signing to the next, so with several inputs the size can keep moving. After a
    // few exact tries, accept paying for up to one extra byte per input.
    const slack = attempt >= 3 ? BigInt(Math.ceil(feeRate * chosen.length)) : 0n;
    if (request.fee !== undefined || (actual >= needed && (keepChange || sweep ? actual - needed <= slack : true))) {
      return { tx, fee: actual, vsize: size.vsize, feeRate: Number(actual) / size.vsize, inputs: chosen, changeIndex: keepChange ? outputs.length - 1 : null, ...(sweep ? { sweep } : {}) };
    }
    fee = needed;
  }
  throw new WalletError("Could not settle on a fee for this payment.");
}

function sign(wallet: Wallet, coins: Utxo[], outputs: TxOutput[], signerNames?: string[], replaceable = true): Transaction {
  // The sequence number does several jobs. Below 0xfffffffe it signals "replaceable"; for a relative timelock it carries the wait.
  const lock = wallet.timelock;
  const sequence = lock && "blocks" in lock ? lock.blocks : lock ? 0xfffffffe : replaceable ? RBF_SEQUENCE : 0xffffffff;
  const inputs: TxInput[] = coins.map((c) => ({ prevTxid: c.txid, vout: c.vout, scriptSig: new Uint8Array(), sequence, witness: [] }));
  const tx: Transaction = { version: 2, inputs, outputs, lockTime: lock && "untilHeight" in lock ? lock.untilHeight : 0 };
  const prevouts: PrevOutput[] = coins.map((c) => ({ scriptPubKey: c.scriptPubKey, value: c.value }));
  // The keyholders who sign, in the order their keys appear in the script. Extra signatures would make a multisig fail, so stop at `required`.
  const names = signerNames ?? wallet.keys.slice(0, wallet.required).map((k) => k.name);
  const signers = wallet.keys.filter((k) => names.includes(k.name)).slice(0, wallet.required);

  coins.forEach((coin, i) => {
    if (bytesToHex(coin.scriptPubKey) !== bytesToHex(wallet.script)) {
      throw new WalletError(`The coin ${coin.txid.slice(0, 8)}…:${coin.vout} is not locked to this wallet's key, so it cannot sign for it.`);
    }
    const input = inputs[i]!;
    switch (wallet.kind) {
      case "p2wpkh":
        input.witness = signP2wpkhInput(tx, i, coin.value, wallet.key.secretKey, wallet.key.publicKey);
        break;
      case "p2pkh": {
        const sig = signLegacyInput(tx, i, coin.scriptPubKey, wallet.key.secretKey);
        input.scriptSig = concatBytes(Uint8Array.of(sig.length), sig, Uint8Array.of(wallet.key.publicKey.length), wallet.key.publicKey);
        break;
      }
      case "p2tr":
        input.witness = [signTaprootKeyPath(tx, i, prevouts, wallet.key.secretKey)];
        break;
      case "p2wsh-multisig": {
        // CHECKMULTISIG has an old bug that pops one extra item, so the witness starts with a throwaway empty one.
        const sigs = signers.map((k) => signWitnessScriptInput(tx, i, wallet.witnessScript!, coin.value, k.secretKey));
        input.witness = [new Uint8Array(), ...sigs, wallet.witnessScript!];
        break;
      }
      case "p2wsh-timelock": {
        const sig = signWitnessScriptInput(tx, i, wallet.witnessScript!, coin.value, wallet.key.secretKey);
        input.witness = [sig, wallet.witnessScript!];
        break;
      }
      case "p2tr-multisig": {
        const { leafScript, controlBlock, merkleRoot } = wallet.taproot!;
        // One slot per key, in script order. A key that is not signing leaves its slot empty, which counts as zero.
        const slots = wallet.keys.map((k) => (signers.includes(k) ? signTapscript(tx, i, prevouts, merkleRoot!, k.secretKey) : new Uint8Array()));
        // The script reads its first signature from the top of the stack, so the witness lists them backwards.
        input.witness = [...slots.reverse(), leafScript!, controlBlock!];
        break;
      }
    }
  });
  return tx;
}

function decodeAddress(address: string): Uint8Array {
  try {
    return addressToScript(address.trim(), "regtest");
  } catch {
    throw new WalletError(`"${address}" is not a regtest address. Sandbox addresses start with bcrt1 (or m / n for legacy ones).`);
  }
}

function describeEmpty(chain: SandboxChain, wallet: Wallet): string {
  const b = walletBalance(chain, wallet);
  if (b.immature > 0n) return `This wallet's coins are newly mined and cannot be spent yet. Mining rewards need 100 blocks on top of them (${chain.coinbaseMaturity} blocks).`;
  if (b.outgoing > 0n) return "All of this wallet's coins are already being spent by pending transactions. Mine a block to confirm them.";
  return "This wallet has no coins. Mine a block to it to get some.";
}

export { MIN_RELAY_FEE_RATE };

/**
 * Builds a replacement for a payment that is waiting in the mempool: the same coins and the same destination, but paying
 * a higher fee, taken out of the change. This is how a stuck transaction is "bumped" (replace-by-fee, BIP125).
 */
export function bumpFee(chain: SandboxChain, wallet: Wallet, original: Payment, feeRate: number): Payment {
  // Every output except the change stays as it was. A sweep has no change, so its first output pays the difference.
  const [pay, ...rest] = original.tx.outputs.filter((_, i) => i !== original.changeIndex);
  const extraOutputs = rest.map((o) => ({ to: o.scriptPubKey, amount: o.value }));
  const replaceable = signalsReplaceable(original.tx);
  return buildPayment(chain, wallet, { to: pay!.scriptPubKey, amount: pay!.value, extraOutputs, feeRate, coins: original.inputs, sweep: original.sweep, replaceable });
}

/** The sums behind a child that pays for its parent: what the package needs, what is already paid, what the child adds. */
export interface ChildMaths {
  /** The package rate asked for, in sat/vB. */
  target: number;
  /** The waiting transactions the child pays for: the parent and anything waiting that the parent spends from, oldest first. */
  ancestors: string[];
  /** What they already pay, together, and their size. */
  ancestorFee: bigint;
  ancestorVsize: number;
  childVsize: number;
  /** The package's size: the ancestors and the child. */
  packageVsize: number;
  /** What the whole package must pay to reach `target`, rounded up to a satoshi. */
  needed: bigint;
  /** What the child pays. */
  childFee: bigint;
  /** The package rate it reaches. */
  packageRate: number;
  /**
   * Why the child pays what it does. `package`: the package needs it. `own`: the ancestors already pay `target` or more, so
   * the child just pays `target` for its own size (paying less would pull the package down). `floor`: the node's minimum
   * relay fee for the child's own size is more than either.
   */
  setBy: "package" | "own" | "floor";
}

export interface ChildPayment extends Payment {
  maths: ChildMaths;
}

/**
 * Builds a child that pays for its parent (CPFP): a payment that spends one output of a transaction still waiting in the
 * mempool, paying a fee big enough that the two together (with anything else the parent is waiting on) reach `targetRate`.
 * A miner who wants the child's fee has to take the parent too. Anyone who can spend an output of the parent can do it:
 * the recipient with what they were paid, or the sender with their change.
 *
 * The child sends the whole output, less its fee, to `to` (default: back to the same wallet).
 */
export function buildChild(
  chain: SandboxChain,
  wallet: Wallet,
  parent: string,
  vout: number,
  targetRate: number,
  options: { to?: string | Uint8Array; signers?: string[]; replaceable?: boolean } = {},
): ChildPayment {
  if (!(targetRate > 0) || !Number.isFinite(targetRate)) throw new WalletError("The target rate must be a number more than zero.");
  const entry = chain.mempool.get(parent);
  if (!entry) throw new WalletError("That payment is not waiting in the mempool: it is already in a block, or gone. Only a waiting one needs a child to pay for it.");
  const output = entry.tx.outputs[vout];
  if (!output) throw new WalletError(`That payment has no output ${vout}.`);
  if (bytesToHex(output.scriptPubKey) !== bytesToHex(wallet.script)) throw new WalletError(`Output ${vout} of that payment does not belong to ${wallet.name}, so ${wallet.name} cannot spend it.`);
  const spender = chain.mempoolSpender(parent, vout);
  if (spender) throw new WalletError(`Output ${vout} of that payment is already being spent by another waiting payment (${spender.txid.slice(0, 8)}…).`);
  const coin = chain.getCoin(parent, vout);
  if (!coin) throw new WalletError(`Output ${vout} of that payment cannot be spent.`);

  // The parent and everything waiting that it spends from, parents first.
  const ancestors: string[] = [];
  const visit = (id: string) => {
    if (ancestors.includes(id)) return;
    const e = chain.mempool.get(id);
    if (!e) return;
    for (const p of e.parents) visit(p);
    ancestors.push(id);
  };
  visit(parent);
  const ancestorFee = ancestors.reduce((n, id) => n + chain.mempool.get(id)!.fee, 0n);
  const ancestorVsize = ancestors.reduce((n, id) => n + chain.mempool.get(id)!.vsize, 0);

  const ceil = (x: number) => BigInt(Math.ceil(x - 1e-9)); // float error must not ask for an extra satoshi
  const request = { to: options.to ?? wallet.script, amount: 0n, sweep: true, feeRate: targetRate, coins: [coin], signers: options.signers, replaceable: options.replaceable };
  // The fee depends on the child's size, and an ECDSA signature can come out a byte longer or shorter, so measure and settle.
  let child = buildPayment(chain, wallet, request);
  for (let tries = 0; tries < 6; tries++) {
    const childVsize = child.vsize;
    const packageVsize = ancestorVsize + childVsize;
    const needed = ceil(targetRate * packageVsize);
    const forPackage = needed - ancestorFee;
    const forOwn = ceil(targetRate * childVsize);
    const forFloor = ceil(chain.minRelayFeeRate * childVsize);
    const fee = [forPackage, forOwn, forFloor].reduce((a, b) => (b > a ? b : a));
    const setBy = fee === forPackage ? "package" : fee === forOwn ? "own" : "floor";
    // After a few exact tries, accept paying for a byte the signature did not need.
    if (child.fee === fee || (tries >= 3 && child.fee >= fee)) {
      const packageRate = Number(ancestorFee + child.fee) / packageVsize;
      return { ...child, maths: { target: targetRate, ancestors, ancestorFee, ancestorVsize, childVsize, packageVsize, needed, childFee: child.fee, packageRate, setBy } };
    }
    child = buildPayment(chain, wallet, { ...request, fee });
  }
  throw new WalletError("Could not settle on a fee for the child.");
}
