# Enforce the block limit on signature operations

Issue #30. Plan agreed 2027-01-01. Decisions: ADR 0028.

## Why
A block whose signature-operation cost is over 80,000 is invalid on the real network. The sandbox would accept it, and its
miner could build one.

## The rule
Read on 2027-01-01 from Bitcoin Core's `v30.0` tag: `GetSigOpCount` (`script/script.cpp`), `CountWitnessSigOps`
(`script/interpreter.cpp`), `GetTransactionSigOpCost` (`consensus/tx_verify.cpp`), `CheckBlock` and `ConnectBlock`
(`validation.cpp`).

- A block's total cost must be at most 80,000. Exactly 80,000 is valid.
- `CHECKSIG(VERIFY)` counts 1. `CHECKMULTISIG(VERIFY)` counts 20, or, in accurate mode, the number in the opcode just before
  it if that is `OP_1` to `OP_16`.

  | Where | Mode | Cost each |
  | --- | --- | --- |
  | every scriptSig and scriptPubKey, the coinbase's included | not accurate | 4 |
  | P2SH redeem script | accurate | 4 |
  | P2WPKH spend, also inside P2SH | always 1 | 1 |
  | P2WSH witness script (last witness item), also inside P2SH | accurate | 1 |
  | Taproot, later witness versions, other version 0 programs | not counted | 0 |

- It counts what is written, not what runs: a branch not taken and the bytes of an `OP_RETURN` output count. Data inside a
  push does not.
- **A push that runs past the end stops the count.** What came before it still counts. `parseScript` throws there, so the
  counter cannot use it as it is.
- **The redeem script is whatever the scriptSig's last operation pushed.** If that is `OP_0` or `OP_1` to `OP_16`, Core has an
  empty script, which counts 0. So does a scriptSig with a broken push or anything that is not a push.
- The coinbase has no P2SH or witness cost.
- Core applies this at every height, so there is no activation height to model.

## What changes

### A. Counting (engine)
- New `engine/src/sigops.ts`: `MAX_BLOCK_SIGOPS_COST`, a count for one script, the part of a transaction's cost that needs no
  coins (the table's first row), and its full cost given the outputs it spends.
- `analyzeBlock` adds up the first row and gets a "Signature operations" check. This is Core's `CheckBlock`. The sandbox
  refuses any block with a failed check, so both its paths (new tip and side branch) get this part.

### B. The sandbox chain
- `connectBlock` adds up the full cost against `view`, so that outputs made earlier in the same block are found. Over the
  limit, the block is refused with the count and the limit in the message.
- A side branch gets the first row only, as in Core, and the full count when the chain switches to it. If that fails, the old
  chain is restored.

### C. The miner
As in Core v30.0, `planBlocks` keeps 400 free for the coinbase and skips a package that would bring the total to
80,000 or more. `Candidate` and `MempoolEntry` get a required cost field, so `recreate.ts` cannot forget it, and predictions
keep matching what is mined.

### D. Relay limit
`submitTransaction` refuses a transaction whose cost is over 16,000 (Core's `MAX_STANDARD_TX_SIGOPS_COST`).
Exactly 16,000 is accepted. Policy only: a block may still contain one. After a reorg such a payment does not return to the
mempool, which is also what Core does.

### E. The block check in Explore
Show the new check, worded as a minimum: "At least 232 of the 80,000 allowed", and that the spends of P2SH and
SegWit coins can add more, which needs the coins being spent and was not counted. Over the limit on the minimum alone, the
block is certainly invalid. No new requests.

### F. What visitors see
The rejection messages, the line in E and a glossary entry that explains it. No new experiment.

## Not in scope
- Core's other policies on signature operations: 15 per P2SH script, 2,500 potentially executed legacy ones per transaction
  (BIP54), and `-bytespersigop`. With that last one Core treats a transaction as at least 5 virtual bytes per unit of cost,
  for its fee rate and for block selection. The sandbox will not, so it can rank a transaction heavy in signature operations
  higher than Core would. The ADR and PLAN.md will say so.
- The rules from before SegWit, and the two old mainnet blocks for which Core switches rules off.
- A weight limit check in `analyzeBlock`, which has none (the sandbox checks it separately).

## Tests
Ported from Bitcoin Core's `v30.0` tag, naming the file and case. Core's keys are random; ours are the fixed test keys.

| Source | What it gives |
| --- | --- |
| `src/test/sigopcount_tests.cpp` | every script count and transaction cost, except the two with SegWit switched off |
| `src/test/script_p2sh_tests.cpp` | P2SH counts of 22, 16 and 20, and 0 for a coinbase |
| `test/functional/feature_block.py` b15, b16, b31 to b36 | at the limit and over it, for each opcode |
| same file, b39 to b41 | the same for P2SH |
| same file, b73 to b76 | operations after an oversized push, after a push that runs past the end, and inside a push |
| `test/functional/p2p_segwit.py`, `test_witness_sigops` | the same for P2WSH, alone and mixed with the first row |
| `src/test/miner_tests.cpp` | 1,001 linked transactions of cost 80 (in chains of 64, our limit): the miner must stop in time |

- Every block built from these is **hand-built**, and labelled so.
- b39 to b41 keep Core's counts but put the operations in a branch that does not run. Core's version checks about 20,000
  signatures in a block; at 2.5 ms each here (measured) that is about 50 s.
- Cases Core's files do not have, labelled as ours: a scriptSig ending in `OP_1`, a relay cost of exactly 16,000 and one over,
  a coin made earlier in the same block, a reorg refused only by the full count (coins and mempool restored), and a mempool
  too heavy for one block, which `mine()` must split.
- Negative tests: the eight real blocks pass, with the minimum recorded for each. Today's experiments and scenarios mine the
  same blocks as before.

## Records to update in the same PR
- An ADR with the four choices.
- PLAN.md: "Known limits" and "What's next". `docs/CORE_VECTORS.md`: the ported cases.
- The text that says what a side block was checked for (`STALE_TEXT.checkedHeader`, `SandboxBlock.checked`).

## Done when
Blocks over the limit are refused with a readable reason, blocks exactly at it are accepted, the miner stays within it, and
the counts match Core's cases.
