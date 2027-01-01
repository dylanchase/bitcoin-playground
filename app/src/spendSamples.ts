// Real mainnet transactions to try in the spend viewer. They never change once confirmed.
export interface SpendSample {
  label: string;
  txid: string;
  /** Which input to show first. Defaults to 0. */
  input?: number;
}

export const SPEND_SAMPLES: SpendSample[] = [
  { label: "First payment ever (2009, P2PK)", txid: "f4184fc596403b9d638783cf57adfe4c75c605f6356fbc91338530e9831e9e16" },
  { label: "Pay to public key hash (P2PKH)", txid: "8ff36e29a745243fecd27206c3663ad0a0f9376d24b032e78ca24fb81bafd897" },
  { label: "An old, loosely encoded signature (2011)", txid: "f7fdd091fa6d8f5e7a8c2458f5c38faffff2d3f1406b6e4fe2c99dcc0d2d1cbb" },
  { label: "Native SegWit (P2WPKH)", txid: "f0cd759fba7ff764ac20ba17265605a5718cc126102e2c8586bdc64a31c462c9" },
  { label: "Multisig behind a script hash (P2SH)", txid: "50cfb5aaac166d93061c463a70ca4bd27fc1b417da6c02b7c20652901b6bb10a" },
  { label: "Multisig in SegWit (P2WSH)", txid: "4f78599286f95dea1d63f8bbf24bb8cf99ecebce98742e4198db9f92775e5ec9" },
  { label: "SegWit nested in P2SH", txid: "3f5525944cfe6f8233714b17faf20b8383d483da1813c2c71606e27dd32899a7" },
  { label: "Taproot: one signature (key path)", txid: "c4841f2a9ef8bd1ac86d6153f47ed2902f1792d05779ff247a6158826d4298b8" },
  { label: "Taproot: multisig with OP_CHECKSIGADD (script path)", txid: "e5f5108ee8be1436a55774f9b0d2e6772418ec6f8c393a28f91680048d1a8e0e", input: 1 },
  { label: "Taproot: an inscription (script path)", txid: "17e6fc669eeeb7c26b29ec3de3f90c298a748775dc27eb2dc1c82046fcba0f0a" },
];
