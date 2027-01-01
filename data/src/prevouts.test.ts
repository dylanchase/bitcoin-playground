import { describe, expect, it } from "vitest";
import {
  bytesToHex,
  serializeTransaction,
  txid,
  type Transaction,
} from "@playground/engine";
import type { ChainSource } from "./types";
import { resolvePrevout, resolvePrevouts } from "./prevouts";

const script = (hex: string) => Uint8Array.from(hex.match(/../g)!.map((b) => parseInt(b, 16)));

const prevTx: Transaction = {
  version: 1,
  inputs: [
    { prevTxid: "11".repeat(32), vout: 0, scriptSig: script("51"), sequence: 0xffffffff, witness: [] },
  ],
  outputs: [
    { value: 5000n, scriptPubKey: script("51") },
    { value: 7000n, scriptPubKey: script("52") },
  ],
  lockTime: 0,
};

const spend: Transaction = {
  version: 1,
  inputs: [
    { prevTxid: txid(prevTx), vout: 1, scriptSig: new Uint8Array(), sequence: 0xffffffff, witness: [] },
    { prevTxid: txid(prevTx), vout: 0, scriptSig: new Uint8Array(), sequence: 0xffffffff, witness: [] },
  ],
  outputs: [{ value: 1n, scriptPubKey: script("51") }],
  lockTime: 0,
};

function stubSource() {
  const requests: string[] = [];
  const source = {
    async getTxHex(id: string) {
      requests.push(id);
      if (id !== txid(prevTx)) throw new Error("unknown tx");
      return bytesToHex(serializeTransaction(prevTx));
    },
  } as unknown as ChainSource;
  return { source, requests };
}

describe("resolving previous outputs", () => {
  it("finds the output an input spends", async () => {
    const { source } = stubSource();
    const out = await resolvePrevout(source, spend, 0);
    expect(out.value).toBe(7000n);
    expect(bytesToHex(out.scriptPubKey)).toBe("52");
  });

  it("fetches each earlier transaction only once for all inputs", async () => {
    const { source, requests } = stubSource();
    const outs = await resolvePrevouts(source, spend);
    expect(outs.map((o) => o.value)).toEqual([7000n, 5000n]);
    expect(requests).toHaveLength(1);
  });

  it("stops asking once one earlier transaction cannot be fetched", async () => {
    const { source, requests } = stubSource();
    const many = { ...spend, inputs: Array.from({ length: 50 }, (_, i) => ({ ...spend.inputs[0]!, prevTxid: i.toString(16).padStart(64, "0") })) };
    await expect(resolvePrevouts(source, many)).rejects.toThrow("unknown tx");
    await new Promise((r) => setTimeout(r, 0));
    expect(requests).toHaveLength(4); // the ones already asked for, and no more
  });

  it("rejects a missing input or output", async () => {
    const { source } = stubSource();
    await expect(resolvePrevout(source, spend, 5)).rejects.toThrow(/no input/);
    const bad = { ...spend, inputs: [{ ...spend.inputs[0]!, vout: 9 }] };
    await expect(resolvePrevout(source, bad, 0)).rejects.toThrow(/no output 9/);
  });

  it("explains that coinbase inputs spend nothing", async () => {
    const { source } = stubSource();
    const coinbase: Transaction = {
      ...spend,
      inputs: [{ prevTxid: "00".repeat(32), vout: 0xffffffff, scriptSig: script("03"), sequence: 0, witness: [] }],
    };
    await expect(resolvePrevout(source, coinbase, 0)).rejects.toThrow(/coinbase/);
  });
});
