/**
 * The sandbox's node: everything a Bitcoin node does that is NOT consensus.
 *
 * Consensus rules (what makes a block or transaction valid) live in `engine`.
 * This package builds on them to simulate a node on a private regtest chain:
 *
 *   - mempool: which transactions are accepted and in what fee-rate order
 *   - miner: assembling blocks from the mempool and finding proof of work
 *   - wallets: keys, addresses, coin selection, signing
 *
 * Planned in docs/PLAN.md, milestone M4. Nothing here yet.
 */
export {};
