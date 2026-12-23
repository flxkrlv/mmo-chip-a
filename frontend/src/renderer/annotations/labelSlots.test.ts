import { describe, expect, it } from "vitest";
import { createLabelSlots } from "./labelSlots";
import type { TileBounds } from "../types";

const bounds = (overrides: Partial<TileBounds> = {}): TileBounds => ({
  size: 512,
  i: 0,
  j: 0,
  world: { x: 0, y: 0, width: 1000, height: 1000 },
  dpr: 1,
  zoom: 1,
  ...overrides
});

describe("createLabelSlots", () => {
  it("rejects an overlapping footprint and keeps the first reservation", () => {
    const slots = createLabelSlots();
    expect(slots.reserve(bounds(), 100, 100, 40, 8)).toBe(true);
    expect(slots.reserve(bounds(), 120, 104, 40, 8)).toBe(false);
    expect(slots.reserve(bounds(), 160, 100, 40, 8)).toBe(false);
  });

  it("accepts disjoint footprints", () => {
    const slots = createLabelSlots();
    expect(slots.reserve(bounds(), 100, 100, 20, 8)).toBe(true);
    expect(slots.reserve(bounds(), 500, 500, 20, 8)).toBe(true);
    expect(slots.reserve(bounds(), 100, 300, 20, 8)).toBe(true);
  });

  it("maps world coordinates through tile origin and zoom", () => {
    const slots = createLabelSlots();
    const b = bounds({
      world: { x: 100, y: 50, width: 200, height: 200 },
      zoom: 2
    });
    // World (110, 60) -> tile CSS px (20, 20).
    expect(slots.reserve(b, 110, 60, 4, 4)).toBe(true);
    // World (114, 62) -> tile CSS px (28, 24), still inside the same cells.
    expect(slots.reserve(b, 114, 62, 4, 4)).toBe(false);
    // World (150, 100) -> tile CSS px (100, 100), disjoint.
    expect(slots.reserve(b, 150, 100, 4, 4)).toBe(true);
  });

  it("is deterministic for the same reservation sequence", () => {
    const run = () => {
      const slots = createLabelSlots();
      return [
        slots.reserve(bounds(), 100, 100, 40, 8),
        slots.reserve(bounds(), 130, 100, 40, 8),
        slots.reserve(bounds(), 600, 600, 40, 8),
        slots.reserve(bounds(), 100, 100, 40, 8)
      ];
    };
    expect(run()).toEqual([true, false, true, false]);
    expect(run()).toEqual([true, false, true, false]);
  });

  it("treats missing world bounds as free and does not crash", () => {
    const slots = createLabelSlots();
    expect(slots.reserve({ ...bounds(), world: undefined as never }, 0, 0, 10, 10)).toBe(true);
  });

  it("bounds pathological footprints instead of walking unbounded cells", () => {
    const slots = createLabelSlots();
    expect(slots.reserve(bounds(), 500, 500, 5000, 5000)).toBe(false);
    // The rejected label did not poison the grid for a normal one.
    expect(slots.reserve(bounds(), 500, 500, 20, 8)).toBe(true);
  });

  it("skips labels whose packed cells exceed the coordinate range", () => {
    const slots = createLabelSlots();
    expect(slots.reserve(bounds(), 1e9, 0, 10, 10)).toBe(true);
    expect(slots.reserve(bounds(), 1e9, 0, 10, 10)).toBe(true);
  });
});
