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
