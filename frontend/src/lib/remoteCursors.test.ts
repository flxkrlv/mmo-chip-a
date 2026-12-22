import { expect, test } from "vitest";
import { cursorToScreen, isCursorNearViewport, REMOTE_CURSOR_TTL_MS } from "./remoteCursors";

test("cursorToScreen maps world coordinates through pan and zoom", () => {
  const viewport = { originX: 100, originY: 50, zoom: 2 };
  expect(cursorToScreen({ x: 100, y: 50 }, viewport)).toEqual({ x: 0, y: 0 });
  expect(cursorToScreen({ x: 120, y: 80 }, viewport)).toEqual({ x: 40, y: 60 });

  const zoomed = { originX: -10, originY: 20, zoom: 0.5 };
  expect(cursorToScreen({ x: 10, y: 0 }, zoomed)).toEqual({ x: 10, y: -10 });

  // Same point after a pan moves on screen without changing world coordinates.
  const panned = { originX: 130, originY: 70, zoom: 2 };
  expect(cursorToScreen({ x: 120, y: 80 }, panned)).toEqual({ x: -20, y: 20 });
});

test("isCursorNearViewport accepts points inside and just outside the margin", () => {
  expect(isCursorNearViewport({ x: 0, y: 0 }, 800, 600)).toBe(true);
  expect(isCursorNearViewport({ x: 820, y: 300 }, 800, 600)).toBe(true);
  expect(isCursorNearViewport({ x: -121, y: 0 }, 800, 600)).toBe(false);
  expect(isCursorNearViewport({ x: 0, y: 721 }, 800, 600)).toBe(false);
});

test("remote cursor timing constants stay in the agreed F051 range", () => {
  expect(REMOTE_CURSOR_TTL_MS).toBe(5000);
});
