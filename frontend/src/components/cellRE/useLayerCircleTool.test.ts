import { expect, test } from "vitest";
import { createCircleToolCore } from "./useLayerCircleTool";

test("drag from centre commits on pointer-up", () => {
  const core = createCircleToolCore();
  core.pointerDown({ x: 10, y: 20 });
  expect(core.getSnapshot()).toEqual({
    center: { x: 10, y: 20 },
    cursor: { x: 10, y: 20 },
    radius: 0,
    dragging: true
  });
  core.pointerMove({ x: 13, y: 24 });
  expect(core.getSnapshot().radius).toBe(5);
  expect(core.pointerUp({ x: 13, y: 24 }, true)).toEqual({
    center: { x: 10, y: 20 },
    radius: 5
  });
  expect(core.getSnapshot()).toEqual({ center: null, cursor: null, radius: 0, dragging: false });
});

test("click then second click commits with the pending centre", () => {
  const core = createCircleToolCore();
  core.pointerDown({ x: 0, y: 0 });
  expect(core.pointerUp({ x: 0, y: 0 }, false)).toBeNull();
  expect(core.getSnapshot().center).toEqual({ x: 0, y: 0 });
  core.pointerDown({ x: 6, y: 8 });
  expect(core.pointerUp({ x: 6, y: 8 }, false)).toEqual({
    center: { x: 0, y: 0 },
    radius: 10
  });
  expect(core.getSnapshot().center).toBeNull();
});

test("invalid, sub-minimum and non-finite input never commits", () => {
  const core = createCircleToolCore();
  core.pointerDown({ x: 4, y: 4 });
  expect(core.pointerUp({ x: 4, y: 4 }, true)).toBeNull();
  expect(core.getSnapshot().center).toEqual({ x: 4, y: 4 });
  core.pointerDown({ x: 4.0005, y: 4 });
  expect(core.pointerUp({ x: 4.0005, y: 4 }, true)).toBeNull();
  expect(core.getSnapshot().center).toEqual({ x: 4, y: 4 });
  core.pointerDown({ x: Infinity, y: 4 });
  expect(core.pointerUp({ x: Infinity, y: 4 }, true)).toBeNull();
  expect(core.getSnapshot().center).toEqual({ x: 4, y: 4 });
  core.pointerDown({ x: 9, y: 12 });
  expect(core.pointerUp({ x: 9, y: 12 }, true)).toEqual({
    center: { x: 4, y: 4 },
    radius: Math.hypot(5, 8)
  });
});

test("cancel clears pending centre and drag state", () => {
  const core = createCircleToolCore();
  core.pointerDown({ x: 1, y: 2 });
  core.pointerMove({ x: 3, y: 4 });
  core.cancel();
  expect(core.getSnapshot()).toEqual({ center: null, cursor: null, radius: 0, dragging: false });
  expect(core.pointerUp({ x: 3, y: 4 }, true)).toBeNull();
});
