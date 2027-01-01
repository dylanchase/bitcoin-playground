# Bitcoin Playground: implementation plan

A living document: goals, status, what is next and what is undecided. Last updated with #30 (2027-01-01).

## Goals

1. **Curious beginners** learn Bitcoin by *doing*: exploring the real chain, then
   building and breaking things in a private sandbox. Not a course.
2. **Room to grow into a developer tool** without a redesign.
3. **The author learns the protocol deeply**, ideally well enough to do real
   Bitcoin development someday. So the protocol core is hand-written and
   tested against the real network, not wrapped around a library.

Non-goals: a full block-explorer clone (mempool.space already exists), real
funds or mainnet keys, a wallet people should trust with money.

## Where we are

Every milestone below (M1 to M8, and T1) is built and live at https://dylanchase.github.io/bitcoin-playground/.
Each merge to `main` redeploys the site if the checks pass (ADR 0007).

| Part | What it covers |
| --- | --- |
| `engine/` | Transactions, scripts, ECDSA and Schnorr signature checks, addresses, spends of every standard type including Taproot, block headers, merkle trees, proof of work and difficulty |
| `sim/` | The sandbox: a chain with a mempool, miner, reorgs and wallets; nine experiments; the script lab; recreated real situations |
| `data/` | `ChainSource` (mempool.space or the sandbox), the fee market, watching a payment, finding interesting transactions |
| `app/` | **Explore:** Blocks, Fee market, Interesting, Step through a spend, Decode. **Sandbox:** Experiments, Wallets and mining, Blocks, Decode, Script lab |

What a visitor can do is described in the [README](../README.md). What the engine is tested against, and where it is known to
differ from Bitcoin Core, is in [CORE_VECTORS.md](CORE_VECTORS.md). Test counts are in each PR, not here.

**Known limits**
- Signatures from before BIP66 (2015) that use loose DER encoding are rejected (#7).
- The Explore block check counts only the signature operations it can see without the coins being spent, and says so. The
  sandbox counts them all, but does not copy Core's other policies on them (ADR 0028).
- Mempool and mining policy is simplified; the ADRs say where (0011, 0017, 0018, 0028).
- There is no connection to a real `bitcoind`, on purpose (ADR 0001).

## What's next

No feature is planned after M8; the next one needs an issue and probably a spec. Done since M8: one shared, gentle request
queue for mempool.space (#28, ADR 0027), and the block limit on signature operations (#30, ADR 0028). Open issues:

- #10, fill in the repository's About panel. It changes public settings, so it waits for the author's go-ahead.
- #7, #8 and #12 are ideas that need a decision first (below).

## Decisions to make

Open decisions only. Once one is made it becomes an ADR in [`docs/adr/`](adr/) and is removed from here.

- **#7: do we add lax DER parsing, for signatures from before BIP66?** A signature check of the whole chain would need it,
  and so would stepping through the old spends that use loose encodings. If not, the issue closes, those spends keep
  showing as invalid, and the 16 known gaps stay as they are.
- **#8: do we run Core's `script_assets_test` corpus** (a large generated set of mostly Taproot cases)? First find out where
  it is published, its licence and size, and whether it covers anything our Taproot tests do not.
- **#12: do we compare the sandbox's verdicts with a real `bitcoind`,** and in this repository or a separate one? It would
  check the chain-level rules that Core's vectors do not cover (ADR 0001).

## Milestones

All built. The numbers are stable names, not the order. They were built in the order
M1, M2 (first deploy), M6, T1, M7, M3, M4, M5, M8, because scripts and signatures came first (ADR 0009).

### M1. Spend viewer

Pick an input of a real transaction and step through its scripts one opcode at a time, with the stack drawn at each step.

- **Teaches:** scripts as a stack machine, why P2PKH works, what a signature commits to.
- **Done when:** any non-Taproot input of a real transaction can be stepped through, and the result matches the
  network's view. *Met*, except for the pre-BIP66 signatures above. M7 added Taproot.

### M2. Three-level object view

Any transaction as plain English, as fields, and as bytes with an explanation for each (ADR 0005). Loaded by id or pasted
as hex. Inputs are looked up automatically for up to 10; otherwise, and for pasted hex, on a click.

- **Teaches:** transaction anatomy, address formats, fees.
- **Done when:** a pasted transaction shows addresses, type labels, fee and fee rate, with every byte accounted for.
  *Met* (the fee needs the inputs looked up).

### M3. Blocks and the live chain

The latest blocks, a page for each block, and a merkle tree and proof walk-through. The browser can download a block and
check it: merkle root, proof of work, coinbase and subsidy, witness commitment, and the difficulty rule at that height.
It does not check the signatures in the block.

- **Teaches:** headers, proof of work, merkle trees, difficulty, why blocks chain.
- **Done when:** the browser verifies the latest block's merkle root and that its hash meets its target. *Met.*

### T1. Bitcoin Core's test vectors

Core's own script, transaction and signature-hash vectors, run through the engine. This found and fixed five gaps.

- **Done when:** the supported subset passes, and unsupported cases are listed. *Met:* of 2,004 vectors, 1,795 give the
  expected result, 193 are skipped and 16 are known gaps. [CORE_VECTORS.md](CORE_VECTORS.md) explains each group.

### M4. Sandbox chain

A private regtest-style chain in the browser: wallets, a mempool, instant mining and free coins, checked with the same
engine as the explorer (ADRs 0002 and 0003). Wallets cover P2PKH, P2WPKH, Taproot and multisig (SegWit and Taproot); a
timelocked wallet exists only in the "Money on a timer" experiment. Refusals come with readable reasons. The sandbox's
Blocks and Decode tabs reuse the Explore pages through `ChainSource`.

Added since: reorgs that follow the most work (ADR 0021), and stale blocks in the Blocks tab (#11, ADR 0023).

- **Teaches:** coins (UTXOs), change, fees, confirmation, why double spends fail.
- **Done when:** in the browser, fund a wallet by mining, send a payment, watch it wait, mine it and see the balances
  change; a double spend is refused with a readable reason. *Met.*

### M5. Experiments

Guided experiments: predict, act on a real sandbox chain, observe, explain (ADR 0004). The same objects run as tests, so
one that stops being true blocks the deploy. The milestone asked for three; there are nine:

1. Your first transaction
2. The stuck transaction (replace-by-fee)
3. Not replaceable? (full RBF, M8.3)
4. Rescue a stuck payment (child pays for parent, M8.5)
5. Break a signature
6. Money on a timer (a relative timelock)
7. Rewrite history (a reorg double spend)
8. The 2-of-3 vault
9. Taproot: two ways in

- **Done when:** the first three can be played through in the page, and each also runs as an automated test. *Met, for
  all nine.*

### M6. Script lab, multisig and timelocks

Write any two scripts as text, run them with real signatures from test keys, and step through. Nine presets, each with
tweaks to try. The engine gained `OP_CHECKLOCKTIMEVERIFY` and `OP_CHECKSEQUENCEVERIFY`.

The lab runs legacy-style scripts only. What it left for later is built: P2WSH multisig wallets and timelocks enforced in
blocks (M4), and the vault and timer experiments (M5).

- **Done when:** a 2-of-3 vault and "money that can't move until block N" play through, with both timelock opcodes
  covered by tests. *Met:* the vault is an experiment, and "until block N" is a lab preset.

### M7. Taproot

BIP340 Schnorr signatures, BIP341 key-path and script-path spends, and tapscript (BIP342). The spend viewer says which
path was taken. It looks up every input's previous output, since Taproot signatures commit to all of them, so it cannot
check a Taproot spend in a transaction with more than 30 inputs.

- **Done when:** every Taproot spend in the fixtures verifies, plus the BIP341 vectors. *Met.* Core's larger generated
  corpus is not run (#8).

### M8. Live mempool and fee market

Five tickets, each with a spec in [`docs/specs/`](specs/):

| | What it added | Decisions |
| --- | --- | --- |
| M8.1 (#1) | Fee market: what each fee rate buys, and watching a payment | ADR 0025 |
| M8.2 (#2) | Interesting transactions from recent blocks, and recent replacements | ADR 0026 |
| M8.3 (#3) | Full RBF in the sandbox, and its experiment | ADRs 0011, 0012 |
| M8.4 (#4) | Recreate a real stuck payment in the sandbox | ADRs 0013 to 0016 |
| M8.5 (#5) | Child pays for parent, and its experiment | ADRs 0017 to 0020 |

mempool.space's projected-blocks picture is not built, to avoid copying it.

## Testing strategy

- **Real-chain fixtures:** saved mainnet transactions, spends, blocks and difficulty periods, and recorded API responses.
- **Published vectors:** Bitcoin Core's (T1) and those of the BIPs.
- **Round-trip checks:** parse then serialize equals the original.
- **Headless experiments:** every experiment is also a test (M5).
- **Browser checks:** by hand, before a PR that changes something visible. Automated smoke tests (Playwright) are not
  started.

## Risks

- **Scope creep into an explorer clone.** Mitigation: every explorer feature has to
  teach something or lead into the sandbox.
- **Correctness claims.** A hand-written engine can disagree with Core in rare
  cases. Mitigation: Core's vectors, and known gaps listed openly. The sandbox's own chain rules have no such check (#12).
- **Mempool realism.** Real policy (replacement rules, package relay, cluster limits) is
  large, and changes between Core versions. Mitigation: model only the pieces an experiment needs, and say what is simplified.
- **API dependence.** mempool.space can limit, change or stop serving requests.
  Mitigation: cache, ask one thing at a time and back off (ADR 0027), say so when it fails, and keep the `ChainSource`
  seam (ADR 0008).
