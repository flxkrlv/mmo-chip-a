import { describe, expect, test } from "vitest";
import {
  envDefaultLayoutShape,
  layoutRequestFromPreferences,
  normalizeLayoutShapeState,
  transitionLayoutShapePreference,
} from "./layoutShape";

const base = {
  layoutShape: "legacy" as const,
  maxDeviceRows: null,
  lastCustomMaxDeviceRows: null,
  rowLimitMode: "soft" as const,
};

describe("layoutShape preference model", () => {
  test("fresh default is legacy unless the local env enables Analog", () => {
    expect(envDefaultLayoutShape({})).toBe("legacy");
    expect(envDefaultLayoutShape({ VITE_MMO_DEFAULT_LAYOUT_SHAPE: "analog" })).toBe("analog");
    expect(envDefaultLayoutShape({ VITE_MMO_DEFAULT_LAYOUT_SHAPE: " ANALOG " })).toBe("analog");
    expect(envDefaultLayoutShape({ VITE_MMO_DEFAULT_LAYOUT_SHAPE: "bogus" })).toBe("legacy");
  });

  test("normalization opens Custom for a saved positive row limit and sanitizes invalid values", () => {
    expect(normalizeLayoutShapeState({
      layoutShape: undefined,
      maxDeviceRows: 6,
      rowLimitMode: "strict",
    })).toEqual({
      layoutShape: "custom",
      maxDeviceRows: 6,
      lastCustomMaxDeviceRows: 6,
      rowLimitMode: "strict",
    });
    expect(normalizeLayoutShapeState({
      layoutShape: "bogus",
      maxDeviceRows: -1.5,
      lastCustomMaxDeviceRows: 0,
      rowLimitMode: "loose",
    })).toEqual({
      layoutShape: "legacy",
      maxDeviceRows: null,
      lastCustomMaxDeviceRows: null,
      rowLimitMode: "soft",
    });
    expect(normalizeLayoutShapeState({
      layoutShape: "custom",
      maxDeviceRows: null,
      lastCustomMaxDeviceRows: 5,
      rowLimitMode: "soft",
    })).toEqual({
      layoutShape: "custom",
      maxDeviceRows: null,
      lastCustomMaxDeviceRows: 5,
      rowLimitMode: "soft",
    });
    expect(normalizeLayoutShapeState({
      layoutShape: "analog",
      maxDeviceRows: null,
      lastCustomMaxDeviceRows: 5,
      rowLimitMode: "strict",
    })).toEqual({
      layoutShape: "analog",
      maxDeviceRows: null,
      lastCustomMaxDeviceRows: 5,
      rowLimitMode: "strict",
    });
  });

  test("request omits layoutShape for legacy and omits verticalPlacement when no limit", () => {
    expect(layoutRequestFromPreferences({ layoutShape: "legacy" })).toEqual({});
    expect(layoutRequestFromPreferences({ layoutShape: "analog" })).toEqual({ layoutShape: "analog" });
    expect(layoutRequestFromPreferences({ layoutShape: "compact" })).toEqual({ layoutShape: "compact" });
    expect(layoutRequestFromPreferences({ layoutShape: "wide" })).toEqual({ layoutShape: "wide" });
    expect(layoutRequestFromPreferences({
      layoutShape: "custom",
      maxDeviceRows: null,
      lastCustomMaxDeviceRows: 9,
      rowLimitMode: "strict",
    })).toEqual({ layoutShape: "analog" });
    expect(layoutRequestFromPreferences({
      layoutShape: "custom",
      maxDeviceRows: 9,
      rowLimitMode: "strict",
    })).toEqual({
      layoutShape: "analog",
      verticalPlacement: { maxRows: 9, mode: "strict" },
    });
    // A positive saved limit without a shape opens Custom.
    expect(layoutRequestFromPreferences({ maxDeviceRows: 4, rowLimitMode: "soft" })).toEqual({
      layoutShape: "analog",
      verticalPlacement: { maxRows: 4, mode: "soft" },
    });
  });

  test("leaving Custom clears the active limit but remembers the last number", () => {
    const custom = transitionLayoutShapePreference(base, "custom");
    expect(custom).toEqual({
      ...base,
      layoutShape: "custom",
      maxDeviceRows: null,
      lastCustomMaxDeviceRows: null,
    });
    const limited = { ...custom, maxDeviceRows: 8, lastCustomMaxDeviceRows: 8 };
    const analog = transitionLayoutShapePreference(limited, "analog");
    expect(analog).toEqual({
      layoutShape: "analog",
      maxDeviceRows: null,
      lastCustomMaxDeviceRows: 8,
      rowLimitMode: "soft",
    });
    // Returning to Custom restores the remembered number without enabling OP.
    const back = transitionLayoutShapePreference(analog, "custom");
    expect(back).toEqual({
      layoutShape: "custom",
      maxDeviceRows: 8,
      lastCustomMaxDeviceRows: 8,
      rowLimitMode: "soft",
    });
    expect(layoutRequestFromPreferences(analog)).toEqual({ layoutShape: "analog" });
    expect(layoutRequestFromPreferences(back)).toEqual({
      layoutShape: "analog",
      verticalPlacement: { maxRows: 8, mode: "soft" },
    });
  });

  test("invalid stored shapes normalize to legacy rather than throwing", () => {
    expect(normalizeLayoutShapeState({ layoutShape: 42, maxDeviceRows: "x" })).toEqual({
      layoutShape: "legacy",
      maxDeviceRows: null,
      lastCustomMaxDeviceRows: null,
      rowLimitMode: "soft",
    });
  });
});
