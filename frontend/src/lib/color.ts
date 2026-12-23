/** Color helpers. Framework-agnostic, no DOM/canvas imports. */

/** `#rrggbb` → `rgba(r, g, b, a)`. Returns the input unchanged if not a hex. */
export function withAlpha(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** Mix every RGB channel toward white by `amount` (clamped to 0..1).
 *  Invalid input returns the original valid hex, else white. */
export function lightenColor(hex: string, amount: number): string {
  const fallback = /^#[0-9a-fA-F]{6}$/.test(hex.trim()) ? hex.trim().toLowerCase() : "#ffffff";
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m || !Number.isFinite(amount)) return fallback;
  const t = Math.max(0, Math.min(1, amount));
  const n = parseInt(m[1], 16);
  const channel = (shift: number) => {
    const c = (n >> shift) & 255;
    return Math.round(c + (255 - c) * t);
  };
  const r = channel(16).toString(16).padStart(2, "0");
  const g = channel(8).toString(16).padStart(2, "0");
  const b = channel(0).toString(16).padStart(2, "0");
  return `#${r}${g}${b}`;
}
