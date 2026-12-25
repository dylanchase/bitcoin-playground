import { describe, expect, it } from "vitest";
import { summarizeReplacement, type ReplacementSummary, type ReplacementTree } from "@playground/data";
import { btc, duration, replacementLine, replacementNotes } from "./interesting";
import replacements from "../../../data/src/fixtures/interesting/replacements.json";
import older from "../../../data/src/fixtures/feeMarket/replacements.json";
import minedRecording from "../../../data/src/fixtures/interesting/replacements-mined.json";

const trees = replacements as ReplacementTree[];
const byTxid = (start: string) => summarizeReplacement(trees.find((t) => t.tx.txid.startsWith(start))!);

describe("replacement lines, from recorded real replacements", () => {
  it("describes a full-RBF chain of four versions", () => {
    // 80 sats became 99 for the same 152.25 vB, 1,036 seconds later; four versions over 3,768 seconds.
    expect(replacementLine(byTxid("e5ccb27e31"))).toBe("Replaced after 17 minutes, with the fee rate up 24%. This is version 4: it was replaced 3 times over 63 minutes.");
    expect(replacementNotes(byTxid("e5ccb27e31"))).toEqual([
      "19 sats more in fees than the version it replaced.",
      "The outputs went down by exactly the extra fee: the extra was taken from what was being sent, or from the change.",
      "Not mined yet, when this list was fetched.",
    ]);
  });

  it("describes every recorded replacement without gaps or NaN", () => {
    for (const s of [...trees, ...(older as ReplacementTree[]), ...(minedRecording as ReplacementTree[])].map(summarizeReplacement)) {
      const text = replacementLine(s) + replacementNotes(s).join(" ");
      expect(text).toMatch(/^Replaced after \d/);
      expect(text).not.toMatch(/NaN|undefined|Infinity/);
    }
  });

  it("says so when the fee did not change, and when mempool.space's rate differs", () => {
    const mined = (minedRecording as ReplacementTree[]).map(summarizeReplacement);
    const same = mined.find((s) => s.extraFee === 0)!;
    expect(replacementLine(same)).toMatch(/^Replaced after 5 minutes, at the same fee rate\.$/);
    expect(replacementNotes(same)[0]).toBe("It paid the same fee as the version it replaced, so something other than the fee changed.");
    expect(replacementNotes(mined.find((s) => s.effectiveDiffers)!)).toContainEqual(expect.stringMatching(/^mempool.space reports a different/));
  });

  it("names doubling and tripling", () => {
    const at = (rateFactor: number) => replacementLine({ delaySeconds: 18, rateFactor, versions: 2 } as ReplacementSummary);
    expect(at(2)).toBe("Replaced after 18 seconds, with the fee rate doubled.");
    expect(at(3)).toBe("Replaced after 18 seconds, with the fee rate tripled.");
    expect(at(1.5)).toBe("Replaced after 18 seconds, with the fee rate up 50%.");
    expect(at(1.01)).toBe("Replaced after 18 seconds, with a slightly higher fee rate.");
    expect(at(5.25)).toBe("Replaced after 18 seconds, with 5.3 times the fee rate.");
  });
});

describe("numbers", () => {
  it("formats amounts and durations", () => {
    expect(btc(13_723_391_752n)).toBe("137 BTC");
    expect(btc(2_176_749_334_162n)).toBe("21,767 BTC");
    expect(btc(1_234_567_89n)).toBe("1.23 BTC");
    expect(btc(281_079)).toBe("0.00281 BTC");
    expect(duration(1)).toBe("1 second");
    expect(duration(1036)).toBe("17 minutes");
    expect(duration(3768)).toBe("63 minutes");
    expect(duration(7200)).toBe("2.0 hours");
  });
});
