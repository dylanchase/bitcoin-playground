/**
 * The sandbox's node: everything a Bitcoin node does that is NOT consensus.
 *
 * Consensus rules (what makes a block or transaction valid) live in `engine`.
 * This package builds on them to simulate a node on a private regtest chain:
 *
 *   - keys and signing: named test keys, signatures (here)
 *   - the script lab: run any script against a pretend transaction (here)
 *   - the sandbox chain: UTXO set, mempool, miner and block validation (chain.ts)
 *   - choosing a block's transactions by package rate, and predicting the next blocks (blockTemplate.ts)
 *   - wallets: coin selection, change, fees and signing (wallet.ts)
 */
export {
  p2pkhScript,
  p2wpkhScript,
  signLegacyInput,
  signP2wpkhInput,
  signTapscript,
  signTaprootKeyPath,
  signWitnessScriptInput,
  taprootTweakedSecret,
} from "./sign";
export { multisigScript, NUMS_INTERNAL_KEY, p2trScript, p2wshScript, relativeTimelockScript, absoluteTimelockScript, tapMultisigScript, taprootSingleLeaf } from "./scripts";
export { isTestKeyName, TEST_KEY_NAMES, testKey } from "./testKeys";
export type { TestKey, TestKeyName } from "./testKeys";
export { runLab } from "./lab";
export type { LabInput, LabResult } from "./lab";
export { PRESETS } from "./labPresets";
export type { Expectation, LabPreset, LabTweak } from "./labPresets";
export { COINBASE_MATURITY, COINBASE_RESERVED_WEIGHT, dustLimit, MAX_BLOCK_WEIGHT, MAX_CLUSTER_COUNT, MAX_STANDARD_TX_SIGOPS_COST, MIN_RELAY_FEE_RATE, SandboxChain, signalsReplaceable } from "./chain";
export { COINBASE_RESERVED_SIGOPS, planBlocks, projectMempool } from "./blockTemplate";
export type { BlockPlan, Candidate, Placement, Projection } from "./blockTemplate";
export type { BlockVerdict, ChainOptions, MempoolEntry, RejectCode, ReorgEvent, SandboxBlock, Utxo, Verdict } from "./chain";
export { buildChild, buildPayment, bumpFee, createMultisigWallet, createTimelockWallet, createWallet, spendableCoins, WalletError, walletBalance } from "./wallet";
export type { Balance, ChildMaths, ChildPayment, Payment, PaymentRequest, Wallet, WalletKind } from "./wallet";
export { blocksUntilMined, buildScenario, cheapestBump, CROWD_SCRIPTS, CROWD_WALLET, LOOKALIKE_RECIPIENTS, lookalikeWallets, MAX_BLOCKS_AHEAD, planScenario, projectedBlocks, shapeOf } from "./recreate";
export type { BumpAdvice, Histogram, InputKind, OutputKind, RecreateInput, Scenario, ScenarioNote, ScenarioPlan, TxShape } from "./recreate";
export { EXPERIMENTS, ExperimentRun, playThrough } from "./experiments";
export type { Ctx, Experiment, HistoryEntry, Observation, Prediction, Step } from "./experiments";
