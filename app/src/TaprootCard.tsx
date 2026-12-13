import type { TaprootInfo } from "@playground/engine";
import { HASH_TYPES, TAPROOT_TEXT } from "./content/taproot";
import { shortHex } from "./format";

/** Explains which Taproot path a spend took and what it revealed. */
export function TaprootCard({ info }: { info: TaprootInfo }) {
  const key = info.path === "key";
  return (
    <div className="card taproot">
      <div className="phase-name">{key ? TAPROOT_TEXT.keyPathTitle : TAPROOT_TEXT.scriptPathTitle}</div>
      <p>{key ? TAPROOT_TEXT.keyPath : TAPROOT_TEXT.scriptPath}</p>
      <dl>
        <dt>Output key</dt>
        <dd>
          <code title={info.outputKey}>{shortHex(info.outputKey, 16)}</code>
        </dd>
        {key && info.hashType !== undefined && (
          <>
            <dt>Signature covers</dt>
            <dd>{HASH_TYPES[info.hashType] ?? `hash type ${info.hashType}`}</dd>
          </>
        )}
        {!key && (
          <>
            <dt>Internal key</dt>
            <dd>
              <code title={info.internalKey}>{shortHex(info.internalKey ?? "", 16)}</code>
            </dd>
            <dt>Script's position</dt>
            <dd>
              {info.treeDepth === 0
                ? "the only script, at the top of the tree (no sibling hashes needed)"
                : `${info.treeDepth} level${info.treeDepth === 1 ? "" : "s"} down the tree (${info.treeDepth} sibling hash${info.treeDepth === 1 ? "" : "es"} in the proof)`}
            </dd>
            <dt>Leaf version</dt>
            <dd>
              {info.leafVersion === 0xc0 ? "0xc0, the tapscript rules" : `0x${(info.leafVersion ?? 0).toString(16)} (not defined yet)`}
            </dd>
          </>
        )}
      </dl>
      {info.hasAnnex && <p className="small">{TAPROOT_TEXT.annex}</p>}
      <details>
        <summary>How is the script tied to the output?</summary>
        <ol className="small">
          {TAPROOT_TEXT.howItWorks.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ol>
        {!key && <p className="small">{TAPROOT_TEXT.tapscriptRules}</p>}
      </details>
    </div>
  );
}
