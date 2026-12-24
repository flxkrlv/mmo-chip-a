import { describe, expect, it } from "vitest";
import {
  applyTransform,
  identityTransform,
  normalizeTransform,
  type WorkspacePoint,
  type WorkspaceTransform
} from "shared/imageWorkspace";
import {
  computeTransformGizmoGeometry,
  cursorForGizmoHit,
  gizmoHandleAnchor,
  gizmoHandleLocal,
  hitTestTransformGizmo,
  inverseTransformPoint,
  moveTransformByScreenDelta,
  pivotTransformToLocal,
  rotateTransformByPointer,
  scaleTransformToPointer,
  setTransformPivot
} from "./workspaceTransformGizmo";

function expectPoint(actual: WorkspacePoint, expected: WorkspacePoint, digits = 5): void {
  expect(actual.x).toBeCloseTo(expected.x, digits);
  expect(actual.y).toBeCloseTo(expected.y, digits);
}

const sampleTransform: WorkspaceTransform = normalizeTransform({
  dx: 10,
  dy: -5,
  rotationDeg: 20,
  scale: 1.2,
  pivotX: 50,
  pivotY: 30,
  flipX: false,
  flipY: false
});

describe("workspace transform gizmo geometry", () => {
  it("places handles on the transformed moving-image quad", () => {
    const transform = identityTransform({ x: 50, y: 25 });
    const geometry = computeTransformGizmoGeometry(
      100,
      50,
      transform,
      { scale: 2, offsetX: 10, offsetY: 20 }
    );
    expectPoint(geometry.corners.nw, { x: 10, y: 20 });
    expectPoint(geometry.corners.ne, { x: 210, y: 20 });
    expectPoint(geometry.corners.se, { x: 210, y: 120 });
    expectPoint(geometry.corners.sw, { x: 10, y: 120 });
    expectPoint(geometry.handles.n, { x: 110, y: 20 });
    expectPoint(geometry.handles.e, { x: 210, y: 70 });
    expectPoint(geometry.pivot, { x: 110, y: 70 });
    expectPoint(geometry.rotate, { x: 110, y: -8 });
  });

  it("uses the opposite handle as the scale anchor", () => {
    expect(gizmoHandleLocal("nw", 100, 50)).toEqual({ x: 0, y: 0 });
    expect(gizmoHandleAnchor("nw", 100, 50)).toEqual({ x: 100, y: 50 });
    expect(gizmoHandleLocal("e", 100, 50)).toEqual({ x: 100, y: 25 });
    expect(gizmoHandleAnchor("e", 100, 50)).toEqual({ x: 0, y: 25 });
  });

  it("prioritizes rotation and pivot handles over corners and body", () => {
    const geometry = computeTransformGizmoGeometry(100, 50, sampleTransform, {
      scale: 1,
      offsetX: 0,
      offsetY: 0
    });
    expect(hitTestTransformGizmo(geometry.rotate, geometry)).toEqual({ kind: "rotate" });
    expect(hitTestTransformGizmo(geometry.pivot, geometry)).toEqual({ kind: "pivot" });
    expect(hitTestTransformGizmo(geometry.corners.se, geometry)).toEqual({
      kind: "handle",
      handle: "se"
    });
    const inside = {
      x: geometry.pivot.x + 15,
      y: geometry.pivot.y + 10
    };
    expect(hitTestTransformGizmo(inside, geometry)).toEqual({ kind: "body" });
    expect(hitTestTransformGizmo({ x: -200, y: -200 }, geometry)).toBeNull();
  });

  it("returns rotated resize cursors for scale handles", () => {
    expect(cursorForGizmoHit({ kind: "handle", handle: "e" }, 0)).toBe("ew-resize");
    expect(cursorForGizmoHit({ kind: "handle", handle: "n" }, 0)).toBe("ns-resize");
    expect(cursorForGizmoHit({ kind: "handle", handle: "nw" }, 0)).toBe("nwse-resize");
    expect(cursorForGizmoHit({ kind: "handle", handle: "ne" }, 0)).toBe("nesw-resize");
    expect(cursorForGizmoHit({ kind: "handle", handle: "e" }, 90)).toBe("ns-resize");
    expect(cursorForGizmoHit({ kind: "handle", handle: "nw" }, 0, true, false)).toBe("nesw-resize");
    expect(cursorForGizmoHit({ kind: "handle", handle: "ne" }, 0, true, false)).toBe("nwse-resize");
    expect(cursorForGizmoHit({ kind: "handle", handle: "nw" }, 0, true, true)).toBe("nwse-resize");
    expect(cursorForGizmoHit({ kind: "rotate" }, 0)).toBe("grab");
    expect(cursorForGizmoHit({ kind: "pivot" }, 0)).toBe("crosshair");
    expect(cursorForGizmoHit({ kind: "body" }, 0)).toBe("move");
  });
});

describe("workspace transform gizmo edits", () => {
  it("moves the layer by screen delta divided by viewport scale", () => {
    const start = normalizeTransform({ dx: 3, dy: -4, scale: 1, pivotX: 0, pivotY: 0 });
    const moved = moveTransformByScreenDelta(start, 20, -10, {
      scale: 2,
      offsetX: 0,
      offsetY: 0
    });
    expect(moved.dx).toBeCloseTo(13, 6);
    expect(moved.dy).toBeCloseTo(-9, 6);

    const constrained = moveTransformByScreenDelta(start, 20, -25, {
      scale: 2,
      offsetX: 0,
      offsetY: 0
    }, true);
    expect(constrained.dx).toBeCloseTo(3, 6);
    expect(constrained.dy).toBeCloseTo(-16.5, 6);
  });

  it("rotates around the pivot and snaps with the ctrl chord", () => {
    const start = normalizeTransform({
      dx: 0,
      dy: 0,
      rotationDeg: 10,
      scale: 1,
      pivotX: 50,
      pivotY: 50
    });
    const startPointer = { x: 100, y: 50 };
    const angle = (20 * Math.PI) / 180;
    const pointer = {
      x: 50 + 50 * Math.cos(angle),
      y: 50 + 50 * Math.sin(angle)
    };
    expect(rotateTransformByPointer(start, startPointer, pointer).rotationDeg).toBeCloseTo(30, 5);
    expect(rotateTransformByPointer(start, startPointer, pointer, 15).rotationDeg).toBeCloseTo(30, 5);

    const nearThirtyTwo = (22 * Math.PI) / 180;
    const snapped = rotateTransformByPointer(
      start,
      startPointer,
      { x: 50 + 50 * Math.cos(nearThirtyTwo), y: 50 + 50 * Math.sin(nearThirtyTwo) },
      15
    );
    expect(snapped.rotationDeg).toBeCloseTo(30, 5);
  });

  it("scales from a handle while keeping the opposite anchor fixed", () => {
    const anchorLocal = gizmoHandleAnchor("se", 100, 60);
    const anchorWorld = applyTransform(anchorLocal, sampleTransform);
    const handleWorld = applyTransform(gizmoHandleLocal("se", 100, 60), sampleTransform);
    const pointer = {
      x: anchorWorld.x + (handleWorld.x - anchorWorld.x) * 1.5,
      y: anchorWorld.y + (handleWorld.y - anchorWorld.y) * 1.5
    };
    const scaled = scaleTransformToPointer(sampleTransform, "se", 100, 60, pointer);
    expect(scaled.scale).toBeCloseTo(sampleTransform.scale * 1.5, 5);
    expectPoint(applyTransform(anchorLocal, scaled), anchorWorld);
  });

  it("moves the pivot without moving the image and round-trips inverse points", () => {
    const movedPivot = setTransformPivot(sampleTransform, { x: 12, y: 44 });
    for (const point of [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 37, y: 61 }
    ]) {
      expectPoint(applyTransform(point, movedPivot), applyTransform(point, sampleTransform));
    }

    const localPoint = { x: 17, y: 23 };
    const world = applyTransform(localPoint, sampleTransform);
    expectPoint(inverseTransformPoint(world, sampleTransform), localPoint);

    const dragged = pivotTransformToLocal(sampleTransform, world);
    expect(dragged.pivotX).toBeCloseTo(localPoint.x, 5);
    expect(dragged.pivotY).toBeCloseTo(localPoint.y, 5);
    expectPoint(applyTransform({ x: 0, y: 0 }, dragged), applyTransform({ x: 0, y: 0 }, sampleTransform));
  });
});
