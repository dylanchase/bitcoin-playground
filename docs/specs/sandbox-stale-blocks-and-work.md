# Stale blocks in the sandbox, and branches ranked by work

Issue #11. Two gaps left by the sandbox reorg work ("Rewrite history"). Plan agreed 2026-12-25. Decisions: ADRs 0021 to 0023.

## Why
1. **Stale blocks can't be browsed.** After a reorg, the Wallets tab says "N stale blocks set aside", but the Blocks
   tab doesn't list them and you can't open one. A stale block is the evidence of a reorg, and a beginner should be
   able to look at the block that lost.
2. **Branches are chosen by length, not work.** `submitBlock` in `sim/src/chain.ts` switches branches only when the
   other one is longer (`height > this.height`). Real nodes follow the branch with the most accumulated proof of work.
   Here the two give the same answer, because every sandbox block has the same difficulty. Even so, the code and the
   experiment's text should say "most work", and the work should be computed from the headers, so the rule stays
   correct if difficulty ever varies. "Longest chain" is a common beginner misconception, so we shouldn't repeat it.

## What changes

### A. Work per block (engine)
- `blockWork(bits): bigint`: the expected number of hashes to find a block at that target, `2^256 / (target + 1)`.
  This is Bitcoin Core's `GetBlockProof`, which writes it as `(~target / (target + 1)) + 1` to stay within 256 bits.
  Throws (or returns 0, matching Core) for bits that don't give a valid positive target. The implementation decides
  which, and a test pins it.
- Lives in `engine/src/block.ts` next to `bitsToTarget` and `difficulty`, and is exported. No Node APIs.

### B. Choosing the branch by most work (sim)
- Every `SandboxBlock` gets `chainWork: bigint`: the parent's `chainWork` plus `blockWork(bits)`, set the first time
  the block is stored. That covers blocks connected to the tip, side blocks, and blocks re-connected after a reorg.
- In `submitBlock`, a side block makes the node switch only if its branch's `chainWork` is **strictly greater** than
  the tip's. It replaces `height > this.height`.
- **Ties** (equal work): the node keeps the branch it already has, i.e. the one seen first. Core does the same: among
  equal-work tips, the block received first wins. This is the current behaviour for equal lengths, and the existing
  "ignores an equal branch" test pins it.
- **A branch that turns out invalid:** the node goes back to the chain it had and forgets the bad block and its
  descendants, as now. Core would then try the next-best branch. Here no other known branch can have more work than
  the old tip, because each block is judged when it arrives and the node would already have switched. Say so in a
  comment.
- The wording in code and docs says "more work", not "longer": the `BlockVerdict.status` docs, `ReorgEvent`, the
  `submitBlock` comment, and the `reorganizeTo` failure message ("The branch with more work was rejected…").

### C. Mining at other difficulties (sim, for tests)
The sandbox can't make two branches of unequal work today: every block must carry `REGTEST_BITS`, as on real regtest
(Core's regtest doesn't retarget, and requires each block's bits to equal the previous block's).
- New chain option **`difficultyRule: "fixed" | "free"`**, default `"fixed"`.
  - `"fixed"`: as now. Every block must carry the chain's bits.
  - `"free"`: a block may carry any bits whose target is at or below the regtest limit. Its hash must still meet its
    own target (the proof-of-work check against `powLimitBits: REGTEST_BITS` already does both).
- **`mine(payTo, count, { bits })`** mines at the given bits. It throws on a `"fixed"` chain, so a chain can never mine
  a block it would refuse. It also throws for bits easier than the regtest limit.
- `fork()` carries the option over (it already copies the other options).
- **No real network has the free rule.** It exists for tests and isn't offered in the UI in this issue. Its doc
  comment says so.
- For tests, `0x2000ffff` gives about 256 units of work per block, against 2 for `REGTEST_BITS`. One such block
  outweighs 128 ordinary ones, and mining it takes about 256 hashes, so it stays fast.

### D. Stale blocks reach the Blocks tab (data, app)
**`ChainSource` gets one optional, read-only member.** The mempool.space client doesn't implement it and doesn't
change (ADR 0008), so the real chain's pages stay exactly as they are.

```ts
getStaleBlocks?(): Promise<StaleBlock[]>;

interface StaleBlock {
  hash: string;
  /** The height it competed for. */
  height: number;
  /** The best chain's block at that height: the one that won. null if the best chain is not that tall (possible when
   *  a longer branch has less work). */
  winner: string | null;
  /** "full": it was on the chain once, so every transaction was checked against the coins.
   *  "header": the node never switched to its branch, so only the checks that need no coins were made
   *  (proof of work, merkle root, structure, size). */
  checked: "full" | "header";
}
```

- A real node could answer this (Core's `getchaintips` lists the tips of side branches). Esplora-style APIs have only a
  per-block `/block/:hash/status`. Adding a real-chain source would mean a new endpoint, so it would be a separate
  decision.
- `SandboxChain` records, per block, whether it was ever fully connected, so `checked` can be answered. `staleBlocks()`
  keeps its current meaning: every known block not on the best chain.
- `rawTransaction(txid)` also looks in stale blocks when the transaction isn't in the chain or mempool, so a dropped
  payment opens in the decoder. Core can do the same with `getrawtransaction <txid> false <blockhash>`.

**Blocks tab (`BlockExplorer`)**, only when the source has `getStaleBlocks`:
- A **"Stale blocks"** section under "Latest blocks", listing every stale block, newest height first. Each row has
  the height it competed for, a "stale" mark, its time and transaction count, its hash, and "the chain kept ‹short
  hash of the winner›". When there are none, the section isn't shown.
- In "Latest blocks", a main-chain row whose height has a stale rival gets a small "had a rival" mark.
- Plain list rows, like the existing ones. Nothing modelled on mempool.space's block visuals.

**Block page (`BlockPage`)**, for a block the source lists as stale:
- A banner: stale, not on the best chain, competed for height h, with a link to the winning block.
- Instead of "N confirmations": "0 confirmations: this block is not part of the chain the node follows."
- "Previous block" works as now, by hash. "Next block" opens the stale child if there is one, and is hidden otherwise.
  It never jumps to the main chain's block at h+1.
- A note saying how much was checked, from `checked`. For `"header"`: "This node only checked its header, merkle root
  and proof of work. It never checked its transactions against the coins, because it never switched to this branch."
- "Download and verify" works as for any block (it runs the context-free checks).

**Wallets tab:** "N stale blocks set aside" becomes a link to the sandbox Blocks tab.

All new beginner-facing text goes in `app/src/content/` (ADR 0010).

### E. Experiment text (sim)
Behaviour unchanged, only wording:
- "Rewrite history": the summary says "a chain with more work" rather than "a longer chain". `teaches` says "the
  most-work rule". The tie question's answer explains: "until a branch has more work (here every block has the same
  difficulty, so: until a branch has more blocks)". Other "longer" phrasing in its steps is checked and changed
  wherever it states the rule (and kept where it only describes this experiment's blocks).
- "Your first transaction": "if a longer chain turns up" becomes "if a chain with more work turns up".

### F. Docs
- ADRs, in the same change:
  - choosing the branch by most work, with first-seen ties;
  - the `"free"` difficulty rule as a test-only chain option;
  - the optional `ChainSource.getStaleBlocks` (amends ADR 0008's note on what `ChainSource` holds).
- `docs/PLAN.md`: the sandbox paragraph says "switches to a longer valid branch". Change it to "the valid branch with
  the most work", and mention stale blocks in the Blocks tab.

## Out of scope
- A UI control to mine harder blocks, or an experiment built on unequal work ("shorter but heavier"). Possible later.
- Difficulty retargeting in the sandbox.
- Stale blocks for the real chain (would need a new mempool.space endpoint).
- #20 (slow `buildScenario` tests). If `sim` tests time out locally, check the machine's load first.

## Tests
- **Engine, `blockWork`:**
  - The regtest value (2 per block) and a mainnet value, both taken from real sources. Candidates are a `chainwork`
    in Bitcoin Core's functional tests for regtest, and a recorded `chainwork` difference between two adjacent mainnet
    blocks. Note where and when each was taken. If no real mainnet value can be found, stop and ask; don't write one
    from memory.
  - Plus: harder bits give more work, and invalid bits are handled as decided in A.
- **Sim, choosing the branch:**
  - A shorter branch of one heavy block (`0x2000ffff`) beats a longer branch of ordinary blocks: a reorg.
  - A longer branch of ordinary blocks does not beat a shorter, heavier one: no reorg (the negative case).
  - An equal-work branch is kept aside (the existing test).
  - A heavy block on the tip simply extends the chain.
  - `chainWork` survives a reorg and a failed reorg correctly.
- **Sim, difficulty rule:**
  - A `"fixed"` chain refuses a block with other bits.
  - `mine({ bits })` throws on a `"fixed"` chain, and for bits easier than the regtest limit.
  - `fork()` keeps the rule.
- **Sim, stale blocks:**
  - After a reorg, the disconnected blocks are listed as stale with `checked: "full"`.
  - A side block that was never connected has `checked: "header"`.
  - A fresh chain with no forks has no stale blocks.
  - `rawTransaction` finds a dropped transaction in its stale block.
- **Data:** `createSandboxSource(...).getStaleBlocks()` returns height, winner and checked level. The public source has
  no such member.
- **Unchanged:** every existing reorg test, and the "Rewrite history" experiment playing through in CI.
- **Browser** (preview against the live API):
  - Play "Rewrite history", open the Blocks tab, see the stale block, open it, follow the link to the winner, and open
    the dropped payment.
  - The Explore Blocks tab is unchanged.

## Done when
- After a reorg in the sandbox, stale blocks appear in the Blocks tab, marked stale with the height they competed for,
  and open in the block page.
- The chain follows the branch with the most work, computed from the headers, with a test of two branches of unequal
  difficulty.
- Existing reorg tests and "Rewrite history" behave as before.
- Typecheck, tests and build pass.

## Open questions
None at the time of writing. All the points above were agreed on 2026-12-25.
