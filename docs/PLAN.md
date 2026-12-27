# Bitcoin Playground: implementation plan

A living document. Last updated with #11 (stale blocks in the sandbox, branches ranked by work).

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

Done and tested against real mainnet transactions (728 engine tests, 148 sim tests, 95 data tests, 5 app tests, plus 2,004 of Bitcoin Core's own test vectors, see `docs/CORE_VECTORS.md`):

- Transactions: parse/serialize (legacy + SegWit), txid, wtxid, size/weight/vsize
- Script: opcode table, parser, asm assembler/disassembler, interpreter with a
  step trace (stack, arithmetic, hashing, IF/ELSE, CHECKSIG, CHECKMULTISIG)
- Signatures: legacy sighash, BIP143 sighash, ECDSA (curve math from `@noble/curves`)
- Addresses: Base58Check, Bech32 and Bech32m, `classifyScript`, `scriptToAddress` and
  `addressToScript`, checked against 119 real output scripts and the BIP173/350 vectors
- Parsing with spans (which bytes mean what), fee and fee rate
- Timelocks: `OP_CHECKLOCKTIMEVERIFY` (BIP65) and `OP_CHECKSEQUENCEVERIFY` (BIP68/112)
- Spends: `verifySpend` for P2PK, P2PKH, bare multisig, P2SH, P2WPKH, P2WSH, nested
  SegWit and Taproot (key path and script path)
- Taproot (M7): BIP340 Schnorr verification, the BIP341 signature hash and output-key
  tweak, control blocks and script trees, tapscript rules (BIP342: `OP_CHECKSIGADD`,
  `OP_SUCCESS`, minimal `OP_IF`, the signature-check budget). Checked against the
  published BIP340 and BIP341 vectors and 11 real mainnet spends (key path, inscriptions,
  `OP_CHECKSIGADD` multisigs, an annex, a script one level down a tree)
- App: the three-level transaction decoder (M2) and the spend viewer (M1): pick a real
  transaction, step through its scripts with the stack drawn before and after each step
- Blocks (M3): header parse with spans, block hash, `bits` to target and back, difficulty,
  proof-of-work check, merkle root/tree/proof (with the CVE-2012-2459 duplicate check),
  coinbase, BIP34 height, subsidy and implied fees, BIP141 witness commitment, and the
  2016-block difficulty retarget. Checked against 8 real blocks (genesis to 2025) and 8
  real retarget periods. App: latest-blocks list, block page (Beginner/Detail/Raw header),
  "download and verify" in the browser, merkle tree and proof walk-through.
- Sandbox chain (M4, `sim/src/chain.ts` and `wallet.ts`): an in-browser regtest chain with a UTXO set,
  mempool, fee-rate block assembly, instant mining, and full validation of every block it connects
  (the engine's block checks plus script checks on every input). Policy rules (minimum fee, dust,
  standard size) are separate from consensus rules. Wallets pick coins, add change, settle the fee and
  sign P2PKH, P2WPKH, Taproot key path (BIP86), P2WSH multisig (BIP67-sorted keys) and Taproot script-path multisig (`OP_CHECKSIGADD`, unspendable internal key). Refusals come with readable reasons: double spend, immature coinbase, missing
  inputs, bad signature, outputs over inputs, dust, low fee, non-final. Served through `ChainSource`, so the
  block pages and transaction decoder show it unchanged. Replace-by-fee and relative time locks (BIP68) are enforced: by default any pending transaction can be replaced (full RBF, as Bitcoin Core does since version 28), or only one that signalled (BIP125's opt-in rule), with BIP125's fee rules either way (ADR 0011). Reorganizations work: the chain keeps side branches, undoes blocks from stored undo data, switches to the valid branch with the most work (computed from the headers; ties keep the first seen, ADR 0021), returns payments to the mempool, and reverts if the new branch turns out invalid. `fork()` makes a rival copy to build a competing branch on. Stale blocks are listed in the sandbox Blocks tab and open in the block page (ADR 0023); a test-only chain option mines at other difficulties (ADR 0022).
- Experiments (M5, `sim/src/experiments/`): declarative steps (intro, prediction, action on a real chain,
  observations, explanation) run by one runner for both the Sandbox tab and the tests, so an experiment that
  stops being true fails CI. Eight built: Your first transaction, The stuck transaction (small blocks,
  replace-by-fee), Not replaceable? (the same payment refused under opt-in RBF, replaced under full RBF), Break a signature, Money on a timer (CSV), Rewrite history (a reorg double spend), The 2-of-3 vault, Taproot: two ways in.
- Script lab (M6, in `sim/` and the Sandbox tab): write any two scripts as text, run them
  with real signatures from named test keys, step through. Nine presets, each with
  "try this" tweaks whose outcomes the tests pin down.
- Difficulty rule check (`checkDifficultyRule`, `checkBlockDifficulty`): the block page also verifies that a
  header's difficulty is what the rules require at its height (unchanged inside a period, recalculated at
  each 2016-block boundary), checked against 8 real retarget periods and 4 real header pairs.
- Data: `ChainSource` interface, a read-only mempool.space client, and previous-output lookup

Explore also has the live fee market (M8.1: fee levels, watch a transaction) and Interesting transactions (M8.2).

Not built: the rest of M8 (#4, a real stuck transaction recreated in the sandbox; #5, child-pays-for-parent). A real `bitcoind` connection is deliberately left out (ADR 0001).
Known gaps are listed in `docs/CORE_VECTORS.md` (for example lax DER for pre-2015 signatures).

## Milestones

Each milestone ends with something you can use, and a "done when" check.
Order matters: the Explore side gives quick wins on real data and shakes out
engine bugs *before* the sandbox builds on top of it.

### M1. Spend viewer (script stepper)

*Status: built.* Verified live in the browser on P2PK, P2PKH, P2SH multisig, P2WPKH,
P2WSH multisig and nested SegWit. Taproot shows a neutral "can't check yet" state;
coinbase inputs explain that they spend nothing. mempool.space sends
`access-control-allow-origin: *`, so browser requests work.

Paste a txid, pick an input, step through its spend one opcode at a time with
the stack drawn after each step. Phases (scriptSig, scriptPubKey, redeem
script, witness) are shown as tabs. Each opcode gets a one-line explanation.

- Needs: data client resolves the previous output (fetch the previous tx, parse it,
  read output `vout`); a stack visualization component; opcode descriptions.
- **Verify early:** that mempool.space allows browser requests (CORS) and how
  it rate-limits. Everything so far fetched from Node, not a browser.
- Teaches: scripts as a stack machine, why P2PKH works, what a signature commits to.
- **Done when:** any non-Taproot input of any real transaction can be stepped
  through, and the result matches the network's view (valid).

### M2. Three-level object view

*Status: built and deployed* to https://dylanchase.github.io/bitcoin-playground/ via GitHub Pages. Beginner / Detail / Raw views of any transaction:
loaded by id (inputs looked up automatically unless there are more than 10) or pasted
as hex (stays offline until you click "look up the inputs"). Addresses, script types,
fee and fee rate, and byte-annotated hex with hover explanations. The engine has
Base58Check, Bech32/Bech32m, script classification and span-reporting parsers, all
checked against real chain data.

Every transaction shown as plain English, fields, and byte-annotated hex
(hover a field to highlight its bytes).

- Engine: parser emits *spans* (field name, byte range, explanation); script type
  classification; addresses (Base58Check, Bech32, Bech32m); fee and fee rate
  (needs previous outputs, which M1 fetches).
- App: a Beginner / Detail / Raw toggle shared by every object view.
- Teaches: transaction anatomy, address formats, fees.
- **Done when:** a pasted transaction shows addresses, type labels, fee and
  fee rate, with every byte accounted for.
- **Ship point:** deployed (GitHub Pages workflow in `.github/workflows/deploy.yml`).

### M3. Blocks and the live chain (built)

Block parsing, merkle root, proof-of-work check, difficulty. Explorer views:
latest blocks, a block page, a merkle tree diagram.

- Engine: block header and block parse, merkle root, `bits` to target, `hash <= target`.
- Teaches: headers, proof of work, merkle trees, difficulty, why blocks chain.
- **Done when:** the latest block is fetched and the browser itself verifies
  that its merkle root matches its transactions and its hash meets its target.

### T1. Hardening against Bitcoin Core's vectors

*Status: built (BIP143 and BIP341 examples excepted). Results and known gaps are in `docs/CORE_VECTORS.md`. It found and fixed five real engine gaps.*

*Moved up: running Core's own sighash and script vectors is one of the best ways to learn exactly what signatures commit to.*

Run Core's own test data (`script_tests.json`, `tx_valid.json`,
`tx_invalid.json`, `sighash.json`) and the BIP143/BIP341 vectors through the engine.
Do this before M4, since the sandbox will trust the engine.

- Needs a decision on consensus vs policy flags: vectors carry script flags,
  and we only implement consensus. We run the subset whose flags we support and
  list the rest as known gaps.
- **Done when:** the supported subset passes, and unsupported cases are listed in the repo.

### M4. Sandbox chain (regtest in the browser) (built: P2PKH, P2WPKH, P2TR, P2WSH multisig and Taproot multisig wallets)

A private chain per user. Keys and wallets, UTXOs, a mempool, "mine a block",
instant free coins. Validated by the same engine as the explorer.

- Consensus (engine): UTXO set, block and transaction validation (no double
  spends, inputs >= outputs, coinbase subsidy, script checks via `verifySpend`).
- Node behaviour (see ADR 0002): mempool acceptance and fee-rate ordering,
  block assembly, mining at regtest difficulty, wallets (key generation,
  P2PKH/P2WPKH addresses, coin selection, signing).
- Exposed through `ChainSource`, so the Explore components render the sandbox
  chain unchanged.
- Teaches: UTXOs, change, fees, confirmation, why double spends fail.
- **Done when:** in the browser, create two wallets, mine to fund one, send a
  payment, watch it sit in the mempool, mine it, see the balances change. A
  double spend attempt is rejected with a readable reason.

### M5. Experiments (built: seven experiments, played headless in CI)

A small format for guided experiments, plus the first three:

1. *Your first transaction* (build, sign, broadcast, confirm)
2. *The stuck transaction* (low fee waits; replace-by-fee, BIP125, unsticks it)
3. *Break a signature* (change one byte; see exactly which check fails)

Each is hypothesis, action, observation, explanation. See ADR 0004.

- **Done when:** all three can be played through in the UI, and each also runs
  as an automated headless test.

### M6. Script lab, multisig and timelocks

*Status: lab and timelock opcodes built, not yet deployed. Three items are deferred, see the end of this section.*

*Moved up: scripts and signatures are the author's top learning priority.*

- A script editor: asm in, stack in, step through, with presets.
- Multisig builder (P2WSH 2-of-3), spending with too few signatures.
- Engine: implement `OP_CHECKLOCKTIMEVERIFY` and `OP_CHECKSEQUENCEVERIFY`
  and the transaction locktime/sequence rules in block validation.
- Experiments: "2-of-3 vault", "money that can't move until block N".
- **Done when:** those experiments play through, with CLTV/CSV covered by tests.

**What shipped, and what moved.** The lab runs legacy-style scripts with real ECDSA
signatures. Both named experiments exist as presets (the 2-of-3 multisig, the vault,
and "locked until block 500"). CLTV/CSV are covered by tests of the BIP rules, but
those tests are hand-built cases, not real-chain or Core vectors: T1 adds Core's. Moved
to later milestones: the **P2WSH 2-of-3 builder** and spending a real UTXO need the
sandbox's transaction builder (M4); the **experiment format** is M5; the
**locktime/sequence checks at block level** belong with block validation (M3/M4).

### M7. Taproot

*Status: built and verified; not yet deployed.* Every Taproot spend in the fixtures verifies, plus the BIP340 and BIP341
vectors. The spend viewer fetches every input's previous output for a Taproot spend (up to 30
inputs), since Taproot signatures commit to all of them, and explains which path was taken.
Not done: Core's `script_assets_test` data (a large generated Taproot corpus), and `sim/`
cannot create or sign Taproot outputs yet.

*Moved up for the same reason: it is the newest chapter of scripts and signatures.*

BIP340 Schnorr signatures, BIP341 key-path spends, tapscript (BIP342),
`OP_CHECKSIGADD`, script trees. The saved Taproot fixtures are the first check.

- Biggest single engine step; keep it separate so it does not block the sandbox.
- **Done when:** every Taproot spend in the fixtures verifies, plus the BIP341 vectors.

### M8. Live mempool and fee market

**M8.1 built** (fee levels and watch-a-transaction, `data/src/feeMarket.ts`, `watch.ts`, `app/src/FeeMarket.tsx`). Deviation from the spec:
the fee levels come from the mempool histogram alone (not the projected-blocks or recommended-fee endpoints, which read
1 sat/vB while the network relayed payments at 0.14), so the table and the queue position use one consistent calculation.

**M8.2 built** (Interesting transactions: notable transactions from the last 3, 6 or 12 blocks, including recent
replacements; detectors in `engine/src/interesting.ts`, lookups in `data/src/interesting.ts`, page `app/src/Interesting.tsx`).

**M8.3 built** (teach full RBF): the sandbox follows full RBF by default with the opt-in rule a switch away (ADR 0011),
a new experiment "Not replaceable?" shows the same payment refused and then replaced (ADR 0012), and the "Try to cheat"
panel can send a payment that does not signal.

**M8.4 built** (recreate a real stuck transaction): a "Recreate in sandbox" button on a watched payment and on the
Decode page builds a sandbox chain where a lookalike waits in the same place in line, behind a scaled crowd at real
fee rates, with a readout of the cheapest bump into the next block (`sim/src/recreate.ts`, `app/src/Recreate.tsx`).
The minimum relay fee and the miner's block size became chain options (ADRs 0013 and 0014); the model is ADR 0015 and
the fetching ADR 0016.

**M8.5 built** (child pays for parent): the sandbox miner chooses by ancestor package rate, in one planner shared with
the scenario readout (`sim/src/blockTemplate.ts`, ADR 0017). Departing from the spec, the limit is Bitcoin Core 31's
64-transaction cluster count rather than 25 ancestors, since Core 31 removed those (ADR 0018). The mempool table shows
own and effective rates and links between waiting payments (ADR 0019); `buildChild` in `wallet.ts` builds a child to a
target package rate and shows the maths, from a new control on the Wallets and mining tab; a new experiment, "Rescue a
stuck payment", compares the recipient's rescue with the sender's replacement. The Fee market's effective rate links
to it. The scenario model is unchanged (ADR 0020).

Scoped into five tickets (specs in `docs/specs/`): fee levels and watch-a-transaction (#1), interesting
transactions including recent replacements (#2), teaching full RBF (#3), recreate a real stuck transaction in the
sandbox (#4), and child-pays-for-parent (#5). The projected-blocks picture is deliberately not built, to avoid copying
mempool.space. A real regtest `bitcoind` connection was dropped: see `docs/adr/0001-no-real-node-connection.md`.

## Order at a glance

```
M1 -> M2 (deploy) -> M6 -> T1 -> M7 -> M3 -> M4 -> M5 -> M8
```

The milestone numbers are stable names, not the order. Because scripts and
signatures are the top priority, the script lab (M6), Core's vectors (T1) and
Taproot (M7) come before blocks and the sandbox. None of them need the sandbox:
they only need the engine, the stepper from M1 and the saved fixtures.

First public deploy: after M2. "v1" (the full pitch: explore, step through
spends, play experiments in a sandbox) is **everything through M5**. If the
sandbox starts to feel too far away, M7 is the easiest one to defer.

## Decisions to make

Open decisions only. Once one is made it becomes an ADR in [`docs/adr/`](adr/) and is removed from here.

None open right now. Decisions made so far: ADR 0001 to 0023.

## Testing strategy

- **Real-chain fixtures** (have): saved mainnet transactions, one per script type.
- **Core vectors** (T1): consensus conformance.
- **Round-trip checks**: parse then serialize equals original, on every fixture and block.
- **Headless experiments** (M5): every experiment is also a test.
- **Browser smoke tests** (later, Playwright): key screens load and step correctly.

## Risks

- **Scope creep into an explorer clone.** Mitigation: every explorer feature has to
  teach something or lead into the sandbox.
- **Correctness claims.** A hand-written engine can disagree with Core in rare
  cases. Mitigation: T1, plain disclaimer, consensus-only noted clearly.
- **Mempool realism.** Real policy (RBF rules, package relay, ancestor limits) is
  large. Mitigation: model only the pieces an experiment needs, label the rest "simplified".
- **API dependence.** Rate limits, CORS, or outages on the public API.
  Mitigation: verify in M1, cache, keep the `ChainSource` seam.
- **Taproot size.** Mitigation: its own milestone, after the sandbox works.
