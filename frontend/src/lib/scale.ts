/**
 * scale.ts — die calibration helpers.
 *
 * `umPerPx` is stored once per project (in the shared annotations), so every
 * user sees the same physical scale. The stored value keeps full precision;
 * the UI only rounds for display, never before saving a calibration.
 */

/** Smallest allowed die scale (µm per source pixel). */
export const UM_PER_PX_MIN = 0.0001;
/** Largest allowed die scale (µm per source pixel). */
export const UM_PER_PX_MAX = 1000;
/** Smallest snap grid: 1 nm. */
export const GRID_UM_MIN = 0.001;

/** Clamp a user-entered scale. 0 / invalid → 0.
 *  IMPORTANT: keep full precision — rounding to 3 decimals made a 1000 µm
 *  ruler display as 1003 µm and prevented setting a smaller known size. */
export function normalizeUmPerPx(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(UM_PER_PX_MAX, Math.max(UM_PER_PX_MIN, value));
}

/** Display helper: up to 4 significant digits, no trailing zeros. */
export function formatUmPerPx(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "—";
  return String(Number(value.toPrecision(4)));
}

/** Physical µm for a source-pixel length. */
export function pxToUm(px: number, umPerPx: number): number {
  return umPerPx > 0 ? px * umPerPx : 0;
}

/** Source pixels for a physical µm length. */
export function umToPx(um: number, umPerPx: number): number {
  return umPerPx > 0 ? um / umPerPx : 0;
}
