# Bitcoin Playground

Learn Bitcoin by doing: explore the real chain, then build and break things in a
private sandbox chain that runs entirely in your browser.

**Live site: https://dylanchase.github.io/bitcoin-playground/** (rebuilt and redeployed on every push to `main`, only if the tests pass)

It is built for curious beginners, with room to grow into a developer tool. Nothing
is a course: you click, change something, and watch what the network does.

## What you can do

**Explore** (the real chain, read-only, via the public mempool.space API)
- **Blocks.** The latest blocks, any block by height or hash. Download a whole block and your
  browser checks it itself: the merkle root against the transactions, the proof of work, the
  coinbase and subsidy, the SegWit witness commitment, and that the difficulty is the one the
  rules require at that height. A merkle tree and proof walk-through shows how a transaction is
  tied to the block header.
- **Fee market.** What is waiting to be mined at each fee rate, what fee gets you into the next block or
  within an hour, and a **watch** for your own payment: where it sits in line, about when it should be
  mined, and a live confirmation count (checked slowly, every 30 to 60 seconds, and only while the tab is visible).
  **Recreate in sandbox** (also on the Decode page) builds a private chain where a lookalike of a waiting payment sits
  in the same place in line, so you can try to speed it up.
- **Interesting.** Unusual transactions from the last few blocks, each with why it was picked: big movers, batch payments,
  consolidations, messages, unusual scripts, high fees, old coins, and payments that were replaced.
- **Decode a transaction.** Paste a txid or raw hex. Three levels: plain English, every field, and
  the actual bytes with hover explanations.
- **Step through a spend.** Watch the script of any input run one opcode at a time, with the stack
  drawn at each step. P2PKH, P2SH, SegWit, multisig and Taproot.

**Sandbox** (a private chain in your page; free coins, instant mining, nothing saved)
- **Experiments.** Guided tries where you predict first, then see what happens: your first
  transaction, a stuck transaction and replace-by-fee, a "not replaceable" payment replaced anyway
  (full RBF), rescuing a stuck payment with a child, breaking a signature, money on a timer,
  rewriting history with a reorg, a 2-of-3 vault, and Taproot's two ways in.
- **Wallets and mining.** Single-key wallets (legacy, SegWit, Taproot), and multisig (SegWit and
  Taproot). Send payments, set fees, pick who signs, watch the mempool, try a
  double spend.
- **Blocks and Decode** work on the sandbox chain exactly as on the real one.
- **Script lab.** Write any two scripts, run them with real signatures, and step through.

## How it is built

```
engine/   Protocol logic. No UI, no network. Hand-written and tested against
          Bitcoin Core's own test vectors and real mainnet data. Only the elliptic-curve
          math and hash functions come from vetted libraries (@noble/*).
sim/      The sandbox's node: UTXO set, mempool, miner, block validation, reorgs,
          wallets, and the experiments. Everything a node does that is not consensus,
          built on engine's consensus code.
data/     Chain data behind one `ChainSource` interface: the public mempool.space API,
          or the sandbox chain. The same pages show either.
app/      The UI (Vite + React).
docs/     PLAN.md (status, milestones and open decisions), adr/ (decisions made) and CORE_VECTORS.md (what the test
          suite covers, and its known gaps).
```

Dependencies point one way: `app` -> `data` -> `sim` -> `engine`. `engine` depends on
nothing in this repo.

The goal is to understand the protocol, not wrap a library, so the consensus code is written
by hand and checked against the real thing: about 1,800 of Bitcoin Core's own script, signature
hash and transaction test vectors and its generated corpus of Taproot spends ([what is skipped, and why](docs/CORE_VECTORS.md)), the published BIP143/340/341 vectors, real mainnet blocks from
the genesis block to 2025, real difficulty retargets, and real Taproot spends. The experiments
are tested too: each is played through in CI, so one that stops being true fails the build.

## Commands

```bash
npm install        # once
npm run dev        # start the app
npm test           # run all tests
npm run typecheck  # type-check all packages
npm run build      # production build of the app
```

## Safety

The sandbox's keys are derived from their names ("alice", "bob"...), so anyone can compute them.
They exist only for experiments. Never send real bitcoin to a sandbox address.

## Roadmap

Every planned milestone is built. See [docs/PLAN.md](docs/PLAN.md) for what is next and still undecided, and
[docs/adr/](docs/adr/) for the decisions made and why.

## License

MIT. See [LICENSE](LICENSE).
