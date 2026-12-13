/**
 * Wallets for the sandbox.
 *
 * A wallet is a key plus the knowledge of which outputs on the chain it can spend. It does not hold any coins:
 * "your balance" is a total of the unspent outputs locked to your key. This file chooses which of them to spend
 * (coin selection), adds a change output for the rest, works out the fee and signs.
 */
import { addressToScript, bytesToHex, scriptToAddress, transactionSize, type Transaction, type TxInput, type TxOutput } from "@playground/engine";
import { concatBytes } from "@playground/engine";
import { MIN_RELAY_FEE_RATE, dustLimit, type SandboxChain, type Utxo } from "./chain";
import { p2pkhScript, p2wpkhScript, signLegacyInput, signP2wpkhInput } from "./sign";
import { testKey, type TestKey, type TestKeyName } from "./testKeys";

export type WalletKind = "p2wpkh" | "p2pkh";

export interface Wallet {
  name: TestKeyName;
  kind: WalletKind;
  key: TestKey;
  /** The locking script of this wallet's address. */
  script: Uint8Array;
  /** The regtest address (bcrt1… for SegWit, m… or n… for legacy). */
  address: string;
}

export function createWallet(name: TestKeyName, kind: WalletKind = "p2wpkh"): Wallet {
  const key = testKey(name);
  const script = kind === "p2wpkh" ? p2wpkhScript(key.publicKeyHash) : p2pkhScript(key.publicKeyHash);
  return { name, kind, key, script, address: scriptToAddress(script, "regtest")! };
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
  /** Satoshis. */
  amount: bigint;
  /** Satoshis per virtual byte. */
  feeRate: number;
  /**
   * Spend exactly these coins instead of choosing. This is how to make a deliberate double spend.
   * Without it, coins already being spent by a pending transaction are never chosen.
   */
  coins?: Utxo[];
  /** Where change goes. Defaults to a new output to the same wallet. */
  changeTo?: Uint8Array;
}

export interface Payment {
  tx: Transaction;
  fee: bigint;
  vsize: number;
  feeRate: number;
  inputs: Utxo[];
  /** The change output's index, or null if there was no change. */
  changeIndex: number | null;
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
  const { amount, feeRate } = request;
  const toScript = typeof request.to === "string" ? decodeAddress(request.to) : request.to;
  if (amount <= 0n) throw new WalletError("Amount must be more than zero.");
  if (amount < dustLimit(toScript)) throw new WalletError(`${amount} sat is dust: below ${dustLimit(toScript)} sat nodes will not relay it.`);
  if (feeRate < 0) throw new WalletError("The fee rate cannot be negative.");

  const pool = request.coins ?? spendableCoins(chain, wallet).sort((a, b) => (a.value < b.value ? 1 : -1)); // biggest first
  if (pool.length === 0) throw new WalletError(describeEmpty(chain, wallet));
  const changeScript = request.changeTo ?? wallet.script;

  let fee = 0n;
  for (let attempt = 0; attempt < 8; attempt++) {
    // Choose coins until they cover the amount and the fee as currently estimated.
    const chosen: Utxo[] = [];
    let have = 0n;
    for (const coin of request.coins ?? pool) {
      if (have >= amount + fee && !request.coins) break;
      chosen.push(coin);
      have += coin.value;
    }
    if (have < amount + fee) {
      const spendable = spendableCoins(chain, wallet).reduce((n, c) => n + c.value, 0n);
      throw new WalletError(`Not enough coins: sending ${amount} sat plus about ${fee} sat in fees needs ${amount + fee} sat, and this wallet can spend ${request.coins ? have : spendable} sat.`);
    }

    const change = have - amount - fee;
    const outputs: TxOutput[] = [{ value: amount, scriptPubKey: toScript }];
    const keepChange = change >= dustLimit(changeScript);
    if (keepChange) outputs.push({ value: change, scriptPubKey: changeScript });
    const tx = sign(wallet, chosen, outputs);
    const size = transactionSize(tx);
    const needed = BigInt(Math.ceil(feeRate * size.vsize));
    // If the fee we guessed is enough, and not wastefully more than needed (when there is no change to take the slack), we are done.
    const actual = have - outputs.reduce((n, o) => n + o.value, 0n);
    if (actual >= needed && (keepChange ? actual === needed : true)) {
      return { tx, fee: actual, vsize: size.vsize, feeRate: Number(actual) / size.vsize, inputs: chosen, changeIndex: keepChange ? 1 : null };
    }
    fee = needed;
  }
  throw new WalletError("Could not settle on a fee for this payment.");
}

function sign(wallet: Wallet, coins: Utxo[], outputs: TxOutput[]): Transaction {
  const inputs: TxInput[] = coins.map((c) => ({ prevTxid: c.txid, vout: c.vout, scriptSig: new Uint8Array(), sequence: RBF_SEQUENCE, witness: [] }));
  const tx: Transaction = { version: 2, inputs, outputs, lockTime: 0 };
  coins.forEach((coin, i) => {
    if (bytesToHex(coin.scriptPubKey) !== bytesToHex(wallet.script)) {
      throw new WalletError(`The coin ${coin.txid.slice(0, 8)}…:${coin.vout} is not locked to this wallet's key, so it cannot sign for it.`);
    }
    if (wallet.kind === "p2wpkh") {
      inputs[i]!.witness = signP2wpkhInput(tx, i, coin.value, wallet.key.secretKey, wallet.key.publicKey);
    } else {
      const sig = signLegacyInput(tx, i, coin.scriptPubKey, wallet.key.secretKey);
      inputs[i]!.scriptSig = concatBytes(Uint8Array.of(sig.length), sig, Uint8Array.of(wallet.key.publicKey.length), wallet.key.publicKey);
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
