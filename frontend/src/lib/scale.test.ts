import { describe, expect, it } from "vitest";
import {
  GRID_UM_MIN,
  UM_PER_PX_MAX,
  UM_PER_PX_MIN,
  formatUmPerPx,
  normalizeUmPerPx,
  pxToUm,
  umToPx
} from "./scale";

describe("die scale helpers", () => {
  it("exposes the documented minimum scale and grid constants", () => {
    expect(UM_PER_PX_MIN).toBe(0.0001);
    expect(UM_PER_PX_MAX).toBe(1000);
    expect(GRID_UM_MIN).toBe(0.001);
  });

  it("normalizes valid scales and clamps to the supported range", () => {
    expect(normalizeUmPerPx(0)).toBe(0);
    expect(normalizeUmPerPx(-1)).toBe(0);
    expect(normalizeUmPerPx(Number.NaN)).toBe(0);
    expect(normalizeUmPerPx(Number.POSITIVE_INFINITY)).toBe(0);
    expect(normalizeUmPerPx(1e-9)).toBe(UM_PER_PX_MIN);
    expect(normalizeUmPerPx(1e9)).toBe(UM_PER_PX_MAX);
    expect(normalizeUmPerPx(0.1234567)).toBe(0.1234567);
  });

  it("formats up to four significant digits without trailing zeros", () => {
    expect(formatUmPerPx(0)).toBe("—");
    expect(formatUmPerPx(-1)).toBe("—");
    expect(formatUmPerPx(Number.NaN)).toBe("—");
    expect(formatUmPerPx(0.1234567)).toBe("0.1235");
    expect(formatUmPerPx(10)).toBe("10");
    expect(formatUmPerPx(1000)).toBe("1000");
  });

  it("converts between source pixels and micrometres", () => {
    expect(pxToUm(100, 0.5)).toBe(50);
    expect(pxToUm(100, 0)).toBe(0);
    expect(umToPx(50, 0.5)).toBe(100);
    expect(umToPx(50, -1)).toBe(0);
  });
});

