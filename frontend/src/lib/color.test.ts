import { describe, expect, it } from "vitest";
import { lightenColor } from "./color";

describe("lightenColor", () => {
  it("mixes each channel toward white", () => {
    expect(lightenColor("#ffd966", 0.55)).toBe("#ffeeba");
    expect(lightenColor("#000000", 0.5)).toBe("#808080");
    expect(lightenColor("#102030", 0.25)).toBe("#4c5864");
  });

  it("clamps amount and preserves endpoints", () => {
    expect(lightenColor("#123456", 0)).toBe("#123456");
    expect(lightenColor("#123456", 1)).toBe("#ffffff");
    expect(lightenColor("#123456", -2)).toBe("#123456");
    expect(lightenColor("#123456", 5)).toBe("#ffffff");
  });

  it("falls back on invalid input", () => {
    expect(lightenColor("#abc", 0.5)).toBe("#ffffff");
    expect(lightenColor("nope", 0.5)).toBe("#ffffff");
    expect(lightenColor("#123456", Number.NaN)).toBe("#123456");
  });
});
