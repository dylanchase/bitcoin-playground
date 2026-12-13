export function formatBtc(sats: bigint): string {
  const whole = sats / 100_000_000n;
  const frac = (sats % 100_000_000n).toString().padStart(8, "0");
  return `${whole}.${frac}`;
}

/** Shortens long hex for display: "03ab12…ef90". The full value belongs in a tooltip. */
export function shortHex(hex: string, keep = 8): string {
  const isHex = /^[0-9a-f]+$/i.test(hex);
  return isHex && hex.length > keep * 2 + 1 ? `${hex.slice(0, keep)}…${hex.slice(-keep)}` : hex;
}

export function formatTime(seconds: number): string {
  return new Date(seconds * 1000).toUTCString().replace("GMT", "UTC");
}

/** "3 hours ago", "12 minutes ago". */
export function timeAgo(seconds: number, now = Date.now()): string {
  const s = Math.max(0, Math.round(now / 1000 - seconds));
  if (s < 90) return `${s} seconds ago`;
  if (s < 5400) return `${Math.round(s / 60)} minutes ago`;
  if (s < 129_600) return `${Math.round(s / 3600)} hours ago`;
  return `${Math.round(s / 86_400)} days ago`;
}

export function formatBytes(n: number): string {
  if (n < 1000) return `${n} bytes`;
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)} kB`;
  return `${(n / 1_000_000).toFixed(2)} MB`;
}

/** 126_411_000_000_000 becomes "126.41 trillion"; the sizes people actually quote for difficulty. */
export function formatBig(n: number): string {
  const units: [number, string][] = [[1e18, "quintillion"], [1e15, "quadrillion"], [1e12, "trillion"], [1e9, "billion"], [1e6, "million"]];
  for (const [size, name] of units) if (n >= size) return `${(n / size).toFixed(2)} ${name}`;
  return n < 1 ? n.toPrecision(2) : n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

/** A hash as "1.2 × 10^23" for numbers too big to write out. */
export function formatPower(n: number): string {
  if (!Number.isFinite(n)) return "unknown";
  const exp = Math.floor(Math.log10(n));
  return exp < 6 ? Math.round(n).toLocaleString("en-US") : `${(n / 10 ** exp).toFixed(1)} × 10^${exp}`;
}
