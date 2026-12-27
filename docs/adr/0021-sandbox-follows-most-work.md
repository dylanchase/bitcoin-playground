# ADR 0021: The sandbox follows the branch with the most work, and keeps the first seen on a tie

- **Status:** accepted
- **Date:** 2026-12-26 (#11, spec `docs/specs/sandbox-stale-blocks-and-work.md`)

## Context
`SandboxChain.submitBlock` switched to a side branch only when it was longer. Real nodes follow the branch with the most
accumulated proof of work. The two agree while every block has the same difficulty, as on regtest, but "longest chain" is
a common beginner misconception, and the code would be wrong if difficulty ever varied.

## Decision
- The engine gets `blockWork(bits)`: 2^256 / (target + 1), Bitcoin Core's `GetBitsProof`, with zero work for a target
  that is zero, negative or overflows, as in Core. It is tested against Core's own `GetBitsProof_test` and its regtest
  value of 2 per block.
- Every `SandboxBlock` carries `chainWork`: its parent's plus its own. A side block makes the node reorganize only when
  its branch's `chainWork` is strictly greater than the tip's.
- On equal work the node keeps the branch it already has, which is the one it saw first. Core does the same: among
  equal-work tips, the block received first wins.
- If the branch with more work turns out invalid, the node goes back to the chain it had, as before. Core would then try
  the next-best branch. Here none can beat the chain it had, because each block is judged as it arrives.
- The code, the comments and the experiments say "most work", not "longest".

## Consequences
- Behaviour with equal difficulties is unchanged: the existing reorg tests and "Rewrite history" pass as before.
- Work is computed from the headers' bits, so a branch of fewer, harder blocks can win (tested with ADR 0022's option).

## Revisit if
The sandbox ever models Core's retry of the next-best branch, or receives blocks other than one at a time.
