import { describe, expect, it } from "vitest";
import { formatDraftReadout } from "./DieViewerUI";

describe("formatDraftReadout", () => {
  it("returns null when there is no draft", () => {
    expect(formatDraftReadout(null, null, 0)).toBeNull();
  });

  it("formats rect in pixels and physical units", () => {
    expect(formatDraftReadout({ x: 10.4, y: 20.6, width: 100, height: 50 }, null, 0)).toBe(
      "x 10 · y 21 · w 100 · h 50 px",
    );
    expect(formatDraftReadout({ x: 10, y: 20, width: 100, height: 50 }, null, 0.25)).toBe(
      "x 10 · y 20 · w 100 · h 50 px · 25.0 × 12.5 µm · 312.5 µm²",
    );
  });

  it("formats ruler length in px and physical units", () => {
    expect(
      formatDraftReadout(null, { x1: 0, y1: 0, x2: 3, y2: 4 }, 0),
    ).toBe("ruler 5 px");
    expect(
      formatDraftReadout(null, { x1: 0, y1: 0, x2: 3, y2: 4 }, 0.5),
    ).toBe("ruler 5 px  2.5 µm");
    expect(
      formatDraftReadout(null, { x1: 0, y1: 0, x2: 3, y2: 4 }, 0.1),
    ).toBe("ruler 5 px  500 nm");
  });
});
