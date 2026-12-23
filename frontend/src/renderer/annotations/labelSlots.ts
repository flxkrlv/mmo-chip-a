import type { TileBounds } from "../types";

/**
 * Screen-space occupancy grid for one tile's net-label pass.
 *
 * Crowded nets otherwise paint their names on top of each other. Each label
 * reserves its screen-px footprint here; a candidate whose box overlaps an
 * already reserved label is skipped. The grid lives for one tile draw, so it
 * never leaks across frames and the label set is deterministic for a given
 * viewport.
 */
export interface LabelSlots {
  /**
   * Reserve the axis-aligned screen-px box a label is about to paint.
   * Returns `false` when it overlaps an already reserved label or exceeds the
   * bounded cell budget, `true` when the reservation succeeds.
   */
  reserve(
    bounds: TileBounds,
    x: number,
    y: number,
    halfWidth: number,
    halfHeight: number
  ): boolean;
}

/** Grid cell size in screen px. Labels are ~16-20 px tall. */
const CELL_PX = 12;
/** Keeps the packed cell key inside the safe integer range. */
const CELL_OFFSET = 1 << 15;
const CELL_STRIDE = 1 << 16;
/** Bounds one reserve() operation against pathological label dimensions. */
const MAX_LABEL_CELLS = 4096;

export function createLabelSlots(): LabelSlots {
  const used = new Set<number>();
  return {
    reserve(bounds, x, y, halfWidth, halfHeight) {
      const world = bounds.world;
      if (!world) return true;
      const zoom = bounds.zoom;
      if (
        !Number.isFinite(zoom) ||
        zoom <= 0 ||
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        !Number.isFinite(halfWidth) ||
        !Number.isFinite(halfHeight)
      ) {
        return true;
      }
      const hw = Math.max(0, halfWidth);
      const hh = Math.max(0, halfHeight);
      // Tile-local CSS px (the tile's own canvas starts at its world rect).
      const cx = (x - world.x) * zoom;
      const cy = (y - world.y) * zoom;
      const gx0 = Math.floor((cx - hw) / CELL_PX);
      const gx1 = Math.floor((cx + hw) / CELL_PX);
      const gy0 = Math.floor((cy - hh) / CELL_PX);
      const gy1 = Math.floor((cy + hh) / CELL_PX);
      // Out-of-range cells cannot be packed; treat the label as free.
      if (
        gx0 < -CELL_OFFSET ||
        gx1 >= CELL_OFFSET ||
        gy0 < -CELL_OFFSET ||
        gy1 >= CELL_OFFSET
      ) {
        return true;
      }
      const spanX = gx1 - gx0 + 1;
      const spanY = gy1 - gy0 + 1;
      // A label taller/wider than the whole grid budget is skipped rather
      // than spending unbounded time walking cells.
      if (spanX * spanY > MAX_LABEL_CELLS) return false;
      for (let gy = gy0; gy <= gy1; gy += 1) {
        for (let gx = gx0; gx <= gx1; gx += 1) {
          if (used.has((gx + CELL_OFFSET) * CELL_STRIDE + (gy + CELL_OFFSET))) {
            return false;
          }
        }
      }
      for (let gy = gy0; gy <= gy1; gy += 1) {
        for (let gx = gx0; gx <= gx1; gx += 1) {
          used.add((gx + CELL_OFFSET) * CELL_STRIDE + (gy + CELL_OFFSET));
        }
      }
      return true;
    }
  };
}
