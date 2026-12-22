import type { Point } from "./geometry";
import { usePreferences } from "../state/preferences";

/** Minimum on-screen spacing for grid lines / snap steps. */
export const GRID_MIN_SCREEN_STEP = 6;

/**
 * Grid stepping: drawing points are rounded to the nearest multiple of the
 * configured grid size. Values are either micrometres (converted with the
 * die's `umPerPx`) or raw source pixels. Until the die has a µm/px scale a
 * µm-labelled grid falls back to source pixels instead of silently disabling.
 *
 * Returns the base grid step in world pixels (0 = no grid size set).
 * Independent of `snapGridOn`: the visible grid has its own toggle.
 */
export function gridStepPx(umPerPx: number | null | undefined): number {
  const prefs = usePreferences.getState();
  const gridValue = prefs.snapGridUm;
  if (!Number.isFinite(gridValue) || !(gridValue > 0)) return 0;
  if (prefs.snapGridUnit === "px") return gridValue;
  if (umPerPx && Number.isFinite(umPerPx) && umPerPx > 0) return gridValue / umPerPx;
  // Pixel fallback works before calibration.
  return gridValue;
}

/**
 * Snap step in world pixels (0 = snapping disabled). At low zoom the step is
 * multiplied by the same integer stride the visible grid uses, so points stay
 * on the fine grid (coarse = fine × integer).
 */
export function snapGridPx(umPerPx: number | null | undefined, zoom?: number): number {
  const prefs = usePreferences.getState();
  if (!prefs.snapGridOn) return 0;
  let step = gridStepPx(umPerPx);
  if (!(step > 0)) return 0;
  if (zoom && zoom > 0) {
    const screenStep = step * zoom;
    if (screenStep > 0 && screenStep < GRID_MIN_SCREEN_STEP) {
      step *= Math.max(1, Math.ceil(GRID_MIN_SCREEN_STEP / screenStep));
    }
  }
  return step;
}

export function snapPointToGrid(
  point: Point,
  gridPx: number,
  center: Point = { x: 0, y: 0 }
): Point {
  if (!(gridPx > 0)) return point;
  return {
    x: center.x + Math.round((point.x - center.x) / gridPx) * gridPx,
    y: center.y + Math.round((point.y - center.y) / gridPx) * gridPx
  };
}

export interface SnapModifiers {
  alt?: boolean;
}

/** Holding Alt temporarily bypasses grid snapping for one gesture. */
export function shouldBypassGridSnap(modifiers?: SnapModifiers | null): boolean {
  return modifiers?.alt === true;
}

/** Convenience: snap with the die's scale and the project origin (0, 0). */
export function snapWorldPoint(
  point: Point,
  umPerPx: number | null | undefined,
  zoom?: number,
  modifiers?: SnapModifiers | null
): Point {
  if (shouldBypassGridSnap(modifiers)) return point;
  const gridPx = snapGridPx(umPerPx, zoom);
  if (!(gridPx > 0)) return point;
  return snapPointToGrid(point, gridPx, { x: 0, y: 0 });
}
