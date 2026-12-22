import { beforeEach, describe, expect, it } from "vitest";
import {
  GRID_MIN_SCREEN_STEP,
  gridStepPx,
  shouldBypassGridSnap,
  snapGridPx,
  snapPointToGrid,
  snapWorldPoint
} from "./gridSnap";
import { usePreferences } from "../state/preferences";

function resetGrid() {
  usePreferences.setState({
    snapGridUm: 0,
    snapGridVisible: false,
    snapGridOn: true,
    snapGridProfiles: [1, 10, 100],
    snapGridUnit: "um"
  });
}

beforeEach(resetGrid);

describe("snap grid step", () => {
  it("uses positive fractional micrometre steps with calibration", () => {
    usePreferences.setState({ snapGridUm: 0.5 });
    expect(gridStepPx(0.25)).toBe(2);
    expect(gridStepPx(0.125)).toBe(4);
  });

  it("uses raw source pixels when the unit is px", () => {
    usePreferences.setState({ snapGridUnit: "px", snapGridUm: 0.25 });
    expect(gridStepPx(0.125)).toBe(0.25);
  });

  it("falls back to source pixels for µm without calibration", () => {
    usePreferences.setState({ snapGridUm: 5 });
    expect(gridStepPx(undefined)).toBe(5);
    expect(gridStepPx(0)).toBe(5);
    expect(gridStepPx(-1)).toBe(5);
    expect(gridStepPx(Number.NaN)).toBe(5);
  });

  it("treats zero, negative and non-finite sizes as off", () => {
    usePreferences.setState({ snapGridUm: 0 });
    expect(gridStepPx(1)).toBe(0);
    usePreferences.setState({ snapGridUm: -2 });
    expect(gridStepPx(1)).toBe(0);
    usePreferences.setState({ snapGridUm: Number.NaN });
    expect(gridStepPx(1)).toBe(0);
  });
});

describe("snap toggling and zoom stride", () => {
  it("snapGridPx returns zero when snapping is off", () => {
    usePreferences.setState({ snapGridUm: 5, snapGridOn: false });
    expect(snapGridPx(1, 1)).toBe(0);
    expect(snapWorldPoint({ x: 7, y: 7 }, 1, 1)).toEqual({ x: 7, y: 7 });
  });

  it("visible grid step is independent of the snap toggle", () => {
    usePreferences.setState({ snapGridUm: 5, snapGridOn: false });
    expect(gridStepPx(1)).toBe(5);
    expect(snapGridPx(1, 1)).toBe(0);
  });

  it("multiplies the fine step by an integer stride below the minimum screen gap", () => {
    usePreferences.setState({ snapGridUm: 10 });
    // Base step 10 px at zoom 0.25 = 2.5 px → ceil(6 / 2.5) = 3 → 30 px.
    const zoom = 0.25;
    const base = gridStepPx(1);
    const expectedStride = Math.max(
      1,
      Math.ceil(GRID_MIN_SCREEN_STEP / (base * zoom))
    );
    const step = snapGridPx(1, zoom);
    expect(step).toBe(base * expectedStride);
    expect(step / base).toBe(Math.round(step / base));
    expect(step * zoom).toBeGreaterThanOrEqual(GRID_MIN_SCREEN_STEP);
  });

  it("leaves the step untouched at or above the minimum screen gap", () => {
    usePreferences.setState({ snapGridUm: 10 });
    expect(snapGridPx(1, 0.6)).toBe(10);
    expect(snapGridPx(1, 4)).toBe(10);
    expect(snapGridPx(1)).toBe(10);
  });
});

describe("grid snapping", () => {
  it("snaps to the nearest multiple from the origin, including negatives", () => {
    expect(snapPointToGrid({ x: 4.9, y: 5 }, 10)).toEqual({ x: 0, y: 10 });
    expect(snapPointToGrid({ x: -14, y: -16 }, 10)).toEqual({ x: -10, y: -20 });
    expect(snapPointToGrid({ x: 13.2, y: 26.8 }, 5)).toEqual({ x: 15, y: 25 });
  });

  it("returns the raw point for a zero or negative step", () => {
    const p = { x: 3.2, y: -1.7 };
    expect(snapPointToGrid(p, 0)).toBe(p);
    expect(snapPointToGrid(p, -2)).toBe(p);
  });

  it("snaps world points using calibration and zoom", () => {
    usePreferences.setState({ snapGridUm: 2.5 });
    expect(snapWorldPoint({ x: 3.1, y: 7.9 }, 0.25, 1)).toEqual({ x: 0, y: 10 });
    // At zoom 0.25 the 10 px grid strides 3× to 30 px.
    expect(snapWorldPoint({ x: 31, y: 49 }, 0.25, 0.25)).toEqual({ x: 30, y: 60 });
  });

  it("Alt bypasses snapping without changing the configured grid", () => {
    usePreferences.setState({ snapGridUm: 10 });
    const p = { x: 3.5, y: -4.25 };
    expect(shouldBypassGridSnap({ alt: true })).toBe(true);
    expect(shouldBypassGridSnap({ alt: false })).toBe(false);
    expect(shouldBypassGridSnap(null)).toBe(false);
    expect(snapWorldPoint(p, 1, 1, { alt: true })).toBe(p);
    expect(snapWorldPoint(p, 1, 1)).toEqual({ x: 0, y: 0 });
    expect(usePreferences.getState().snapGridUm).toBe(10);
    expect(usePreferences.getState().snapGridOn).toBe(true);
  });
});

describe("grid preferences", () => {
  it("clamps positive grid sizes and treats non-positive input as off", () => {
    const s = usePreferences.getState();
    s.setSnapGridUm(0.0001);
    expect(usePreferences.getState().snapGridUm).toBe(0.001);
    s.setSnapGridUm(0.25);
    expect(usePreferences.getState().snapGridUm).toBe(0.25);
    s.setSnapGridUm(0);
    expect(usePreferences.getState().snapGridUm).toBe(0);
    s.setSnapGridUm(-3);
    expect(usePreferences.getState().snapGridUm).toBe(0);
    s.setSnapGridUm(Number.NaN);
    expect(usePreferences.getState().snapGridUm).toBe(0);
  });

  it("keeps visible and snapping toggles independent", () => {
    const s = usePreferences.getState();
    s.setSnapGridVisible(true);
    s.setSnapGridOn(false);
    expect(usePreferences.getState().snapGridVisible).toBe(true);
    expect(usePreferences.getState().snapGridOn).toBe(false);
    expect(gridStepPx(1)).toBe(0);
    s.setSnapGridUm(10);
    expect(gridStepPx(1)).toBe(10);
    expect(snapGridPx(1, 1)).toBe(0);
  });

  it("adds sorted unique presets and removes them", () => {
    const s = usePreferences.getState();
    s.addSnapGridProfile(5);
    s.addSnapGridProfile(5);
    s.addSnapGridProfile(0.5);
    expect(usePreferences.getState().snapGridProfiles).toEqual([0.5, 1, 5, 10, 100]);
    s.removeSnapGridProfile(5);
    expect(usePreferences.getState().snapGridProfiles).toEqual([0.5, 1, 10, 100]);
  });

  it("keeps the selected unit", () => {
    const s = usePreferences.getState();
    s.setSnapGridUnit("px");
    expect(usePreferences.getState().snapGridUnit).toBe("px");
    s.setSnapGridUnit("um");
    expect(usePreferences.getState().snapGridUnit).toBe("um");
  });
});
