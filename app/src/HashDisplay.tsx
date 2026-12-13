/** A block hash with its leading zeros picked out: they are the proof of work you can see. */
export function HashDisplay({ hash }: { hash: string }) {
  const zeros = hash.length - hash.replace(/^0+/, "").length;
  return (
    <code className="hash" title={hash}>
      <span className="zeros">{hash.slice(0, zeros)}</span>
      {hash.slice(zeros)}
    </code>
  );
}
