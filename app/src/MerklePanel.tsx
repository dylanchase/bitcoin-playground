import { useMemo, useState } from "react";
import { merkleBranch, merkleLevels, merkleRootFromBranch } from "@playground/engine";
import { MERKLE_TEXT } from "./content/block";
import { shortHex } from "./format";

const TREE_LIMIT = 16; // draw the whole tree only when it fits on screen

/** Shows how one transaction is tied to the block's merkle root, one hash at a time. */
export function MerklePanel({ txids, root, onDecode }: { txids: string[]; root: string; onDecode: (txid: string) => void }) {
  const [index, setIndex] = useState(0);
  const i = Math.min(index, txids.length - 1);
  const branch = useMemo(() => merkleBranch(txids, i), [txids, i]);
  const levels = useMemo(() => (txids.length <= TREE_LIMIT ? merkleLevels(txids) : null), [txids]);
  const rebuilt = useMemo(() => merkleRootFromBranch(txids[i]!, branch), [txids, i, branch]);

  // Which node at each level is on the path from this transaction to the root.
  const pathAt = (level: number) => i >> level;

  return (
    <div className="merkle">
      <p>{MERKLE_TEXT.intro}</p>

      {levels && (
        <div className="tree" aria-label="Merkle tree">
          {[...levels].reverse().map((nodes, r) => {
            const level = levels.length - 1 - r;
            return (
              <div className="tree-row" key={level}>
                <div className="tree-label">{level === levels.length - 1 ? "root" : level === 0 ? "transactions" : ""}</div>
                {nodes.map((hash, n) => {
                  const onPath = n === pathAt(level);
                  const sibling = level < levels.length - 1 && n === (pathAt(level) ^ 1);
                  return (
                    <button
                      key={n}
                      className={`node${onPath ? " path" : ""}${sibling ? " sibling" : ""}`}
                      title={hash}
                      onClick={() => level === 0 && setIndex(n)}
                      disabled={level !== 0}
                    >
                      {shortHex(hash, 4)}
                    </button>
                  );
                })}
              </div>
            );
          })}
          <p className="small">
            Blue is the transaction and the hashes that lead from it to the root. Orange are the siblings it is paired with:
            those are the proof. Click a transaction to follow a different one.
          </p>
        </div>
      )}

      <div className="row">
        <label>
          Follow transaction number{" "}
          <input
            type="number"
            min={0}
            max={txids.length - 1}
            value={i}
            onChange={(e) => setIndex(Math.max(0, Math.min(txids.length - 1, Number(e.target.value) || 0)))}
          />{" "}
          of {txids.length}
        </label>
        <button onClick={() => setIndex(0)}>First (the coinbase)</button>
        <button onClick={() => setIndex(txids.length - 1)}>Last</button>
        <button onClick={() => onDecode(txids[i]!)}>Decode it</button>
      </div>

      <p>{MERKLE_TEXT.proof}</p>
      <table className="spans">
        <thead>
          <tr>
            <th>Step</th>
            <th>Pair it with</th>
            <th />
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>start</td>
            <td colSpan={2}>
              transaction id <code title={txids[i]}>{shortHex(txids[i]!, 12)}</code>
            </td>
          </tr>
          {branch.siblings.map((s, step) => (
            <tr key={step}>
              <td>{step + 1}</td>
              <td>
                <code title={s}>{shortHex(s, 12)}</code>
              </td>
              <td>{((i >> step) & 1) === 0 ? "on its right" : "on its left"}, hash the pair together</td>
            </tr>
          ))}
          <tr>
            <td>result</td>
            <td colSpan={2}>
              <code title={rebuilt}>{shortHex(rebuilt, 12)}</code>{" "}
              {rebuilt === root ? <strong className="ok-text">✓ equals the merkle root in the block header</strong> : <strong className="bad-text">✗ does not match the header</strong>}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
