import { SPEND_SAMPLES } from "./spendSamples";

// Real mainnet transactions to try in the decoder. They never change once confirmed.
export const DECODE_SAMPLES = [
  ...SPEND_SAMPLES,
  { label: "A block reward (coinbase)", txid: "facaac07aebaf7918fc21222ca2a3c474e23a4385fbd22826bb1082ed2c9797e" },
];
