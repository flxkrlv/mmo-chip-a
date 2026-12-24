import {
  applyTransform,
  normalizeAngle,
  normalizeTransform,
  transformMatrix,
  type WorkspacePoint,
  type WorkspaceTransform
} from "shared/imageWorkspace";
import { nativeToViewport, type WorkspaceViewport } from "./workspacePreview";

export type GizmoScaleHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export type GizmoHit =
  | { kind: "handle"; handle: GizmoScaleHandle }
  | { kind: "rotate" }
  | { kind: "pivot" }
  | { kind: "body" }
  | null;

export interface GizmoGeometry {
  corners: Record<"nw" | "ne" | "se" | "sw", WorkspacePoint>;
  handles: Record<GizmoScaleHandle, WorkspacePoint>;
  topMid: WorkspacePoint;
  bottomMid: WorkspacePoint;
  rotate: WorkspacePoint;
  pivot: WorkspacePoint;
}

const HANDLE_RADIUS = 8;
const ROTATE_OFFSET = 28;
const SCALE_HANDLES: GizmoScaleHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

function clampDimension(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 1;
}

/** Local (moving-image) coordinates of a scale handle. */
export function gizmoHandleLocal(
  handle: GizmoScaleHandle,
  width: number,
  height: number
): WorkspacePoint {
  const w = clampDimension(width);
  const h = clampDimension(height);
  switch (handle) {
    case "nw":
      return { x: 0, y: 0 };
    case "n":
      return { x: w / 2, y: 0 };
    case "ne":
      return { x: w, y: 0 };
    case "e":
      return { x: w, y: h / 2 };
    case "se":
      return { x: w, y: h };
    case "s":
      return { x: w / 2, y: h };
    case "sw":
      return { x: 0, y: h };
    case "w":
      return { x: 0, y: h / 2 };
  }
}

/** Opposite handle kept fixed while dragging `handle`. */
export function gizmoHandleAnchor(
  handle: GizmoScaleHandle,
  width: number,
  height: number
): WorkspacePoint {
  const opposite: Record<GizmoScaleHandle, GizmoScaleHandle> = {
    nw: "se",
    n: "s",
    ne: "sw",
    e: "w",
    se: "nw",
    s: "n",
    sw: "ne",
    w: "e"
  };
  return gizmoHandleLocal(opposite[handle], width, height);
}

export function computeTransformGizmoGeometry(
  width: number,
  height: number,
  transform: WorkspaceTransform,
  viewport: WorkspaceViewport
): GizmoGeometry {
  const w = clampDimension(width);
  const h = clampDimension(height);
  const screen = (local: WorkspacePoint): WorkspacePoint =>
    nativeToViewport(applyTransform(local, transform), viewport);
  const corners = {
    nw: screen({ x: 0, y: 0 }),
    ne: screen({ x: w, y: 0 }),
    se: screen({ x: w, y: h }),
    sw: screen({ x: 0, y: h })
  };
  const handles = {} as Record<GizmoScaleHandle, WorkspacePoint>;
  for (const handle of SCALE_HANDLES) {
    handles[handle] = screen(gizmoHandleLocal(handle, w, h));
  }
  const topMid = screen({ x: w / 2, y: 0 });
  const bottomMid = screen({ x: w / 2, y: h });
  const dx = topMid.x - bottomMid.x;
  const dy = topMid.y - bottomMid.y;
  const length = Math.hypot(dx, dy);
  const dir = length > 1e-6 ? { x: dx / length, y: dy / length } : { x: 0, y: -1 };
  const rotate = {
    x: topMid.x + dir.x * ROTATE_OFFSET,
    y: topMid.y + dir.y * ROTATE_OFFSET
  };
  const pivot = screen({ x: transform.pivotX, y: transform.pivotY });
  return { corners, handles, topMid, bottomMid, rotate, pivot };
}

function distance(a: WorkspacePoint, b: WorkspacePoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function pointInPolygon(point: WorkspacePoint, polygon: WorkspacePoint[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i];
    const b = polygon[j];
    const crosses =
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y || 1e-12) + a.x;
    if (crosses) inside = !inside;
  }
  return inside;
}

/**
 * Hit test in canvas CSS pixels. Rotation and pivot handles win over body
 * because they sit over or near the transformed quad; corners beat edges.
 */
export function hitTestTransformGizmo(
  point: WorkspacePoint,
  geometry: GizmoGeometry,
  tolerance = HANDLE_RADIUS
): GizmoHit {
  if (distance(point, geometry.rotate) <= tolerance) return { kind: "rotate" };
  if (distance(point, geometry.pivot) <= tolerance) return { kind: "pivot" };
  for (const handle of ["nw", "ne", "se", "sw"] as const) {
    if (distance(point, geometry.handles[handle]) <= tolerance) return { kind: "handle", handle };
  }
  for (const handle of ["n", "e", "s", "w"] as const) {
    if (distance(point, geometry.handles[handle]) <= tolerance) return { kind: "handle", handle };
  }
  const quad = [geometry.corners.nw, geometry.corners.ne, geometry.corners.se, geometry.corners.sw];
  if (pointInPolygon(point, quad)) return { kind: "body" };
  return null;
}

export function cursorForGizmoHit(
  hit: GizmoHit,
  rotationDeg: number,
  flipX = false,
  flipY = false
): string {
  if (!hit) return "default";
  if (hit.kind === "rotate") return "grab";
  if (hit.kind === "pivot") return "crosshair";
  if (hit.kind === "body") return "move";
  // Each handle has a base orientation in screen space; rotate it with the
  // layer and snap to the nearest of the four CSS resize cursors. Mirroring
  // only one axis swaps the two diagonal handles.
  const mirrored = flipX !== flipY;
  let baseDeg: number;
  if (hit.handle === "n" || hit.handle === "s") baseDeg = 90;
  else if (hit.handle === "e" || hit.handle === "w") baseDeg = 0;
  else if (hit.handle === "nw" || hit.handle === "se") baseDeg = mirrored ? 135 : 45;
  else baseDeg = mirrored ? 45 : 135;
  const angle = (((baseDeg + rotationDeg) % 180) + 180) % 180;
  const index = Math.round(angle / 45) % 4;
  return ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"][index];
}

export function moveTransformByScreenDelta(
  start: WorkspaceTransform,
  dxCss: number,
  dyCss: number,
  viewport: WorkspaceViewport,
  constrainAxis = false
): WorkspaceTransform {
  const scale = Math.abs(viewport.scale) > 1e-9 ? viewport.scale : 1;
  let dx = dxCss / scale;
  let dy = dyCss / scale;
  if (constrainAxis) {
    if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
    else dx = 0;
  }
  return normalizeTransform({
    ...start,
    dx: start.dx + dx,
    dy: start.dy + dy
  });
}

export function rotateTransformByPointer(
  start: WorkspaceTransform,
  startPointerNative: WorkspacePoint,
  pointerNative: WorkspacePoint,
  snapDeg = 0
): WorkspaceTransform {
  const pivotWorld = applyTransform(
    { x: start.pivotX, y: start.pivotY },
    start
  );
  const a0 = Math.atan2(startPointerNative.y - pivotWorld.y, startPointerNative.x - pivotWorld.x);
  const a1 = Math.atan2(pointerNative.y - pivotWorld.y, pointerNative.x - pivotWorld.x);
  let rotationDeg = start.rotationDeg + ((a1 - a0) * 180) / Math.PI;
  if (snapDeg > 0) rotationDeg = Math.round(rotationDeg / snapDeg) * snapDeg;
  return normalizeTransform({ ...start, rotationDeg: normalizeAngle(rotationDeg) });
}

export function scaleTransformToPointer(
  start: WorkspaceTransform,
  handle: GizmoScaleHandle,
  width: number,
  height: number,
  pointerNative: WorkspacePoint
): WorkspaceTransform {
  const anchorLocal = gizmoHandleAnchor(handle, width, height);
  const handleLocal = gizmoHandleLocal(handle, width, height);
  const anchorWorld = applyTransform(anchorLocal, start);
  const handleWorld = applyTransform(handleLocal, start);
  const ux = handleWorld.x - anchorWorld.x;
  const uy = handleWorld.y - anchorWorld.y;
  const denom = ux * ux + uy * uy;
  if (denom < 1e-9) return normalizeTransform(start);
  const ratio = ((pointerNative.x - anchorWorld.x) * ux + (pointerNative.y - anchorWorld.y) * uy) / denom;
  if (!Number.isFinite(ratio)) return normalizeTransform(start);
  // Keep a positive scale so a handle dragged past the anchor does not flip
  // the image accidentally; flips remain explicit via the flip buttons.
  const next = normalizeTransform({ ...start, scale: start.scale * Math.max(0.02, ratio) });
  const baseAnchor = applyTransform(anchorLocal, { ...next, dx: 0, dy: 0 });
  next.dx = anchorWorld.x - baseAnchor.x;
  next.dy = anchorWorld.y - baseAnchor.y;
  return normalizeTransform(next);
}

export function inverseTransformPoint(
  point: WorkspacePoint,
  transform: WorkspaceTransform
): WorkspacePoint {
  const scale = Math.abs(transform.scale) > 1e-9 ? transform.scale : 1;
  const dx = (point.x - transform.pivotX - transform.dx) / scale;
  const dy = (point.y - transform.pivotY - transform.dy) / scale;
  const theta = (transform.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  let qx = dx * cos + dy * sin;
  let qy = -dx * sin + dy * cos;
  if (transform.flipX) qx = -qx;
  if (transform.flipY) qy = -qy;
  return { x: transform.pivotX + qx, y: transform.pivotY + qy };
}

export function pivotTransformToLocal(
  start: WorkspaceTransform,
  pointerNative: WorkspacePoint
): WorkspaceTransform {
  return setTransformPivot(start, inverseTransformPoint(pointerNative, start));
}

/** Move the rotation centre without moving the already placed image. */
export function setTransformPivot(
  start: WorkspaceTransform,
  pivot: WorkspacePoint
): WorkspaceTransform {
  if (!Number.isFinite(pivot.x) || !Number.isFinite(pivot.y)) return normalizeTransform(start);
  const deltaX = start.pivotX - pivot.x;
  const deltaY = start.pivotY - pivot.y;
  const m = transformMatrix(start);
  return normalizeTransform({
    ...start,
    pivotX: pivot.x,
    pivotY: pivot.y,
    dx: start.dx + deltaX - (m.a * deltaX + m.b * deltaY),
    dy: start.dy + deltaY - (m.c * deltaX + m.d * deltaY)
  });
}

export interface DrawGizmoOptions {
  dpr: number;
  accent?: string;
  pivotColor?: string;
  disabled?: boolean;
}

/** Draw the selector frame, eight scale handles, rotate handle and pivot. */
export function drawTransformGizmo(
  ctx: CanvasRenderingContext2D,
  geometry: GizmoGeometry,
  options: DrawGizmoOptions
): void {
  const { dpr, accent = "#4da3ff", pivotColor = "#ffc857", disabled = false } = options;
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.lineJoin = "round";
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.5;
  ctx.setLineDash(disabled ? [5, 4] : []);
  ctx.beginPath();
  ctx.moveTo(geometry.corners.nw.x, geometry.corners.nw.y);
  ctx.lineTo(geometry.corners.ne.x, geometry.corners.ne.y);
  ctx.lineTo(geometry.corners.se.x, geometry.corners.se.y);
  ctx.lineTo(geometry.corners.sw.x, geometry.corners.sw.y);
  ctx.closePath();
  ctx.stroke();
  ctx.setLineDash([]);

  // Rotation stem and handle.
  ctx.beginPath();
  ctx.moveTo(geometry.topMid.x, geometry.topMid.y);
  ctx.lineTo(geometry.rotate.x, geometry.rotate.y);
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(geometry.rotate.x, geometry.rotate.y, 5.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = accent;
  ctx.font = "9px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("\u21bb", geometry.rotate.x, geometry.rotate.y + 0.5);

  // Eight Inkscape-style square scale handles.
  for (const handle of SCALE_HANDLES) {
    const point = geometry.handles[handle];
    const size = handle.length === 1 ? 8 : 7;
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.25;
    ctx.fillRect(point.x - size / 2, point.y - size / 2, size, size);
    ctx.strokeRect(point.x - size / 2, point.y - size / 2, size, size);
  }

  // Rotation centre / pivot.
  ctx.strokeStyle = pivotColor;
  ctx.fillStyle = "rgba(18, 18, 20, 0.72)";
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.arc(geometry.pivot.x, geometry.pivot.y, 5.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(geometry.pivot.x - 8, geometry.pivot.y);
  ctx.lineTo(geometry.pivot.x + 8, geometry.pivot.y);
  ctx.moveTo(geometry.pivot.x, geometry.pivot.y - 8);
  ctx.lineTo(geometry.pivot.x, geometry.pivot.y + 8);
  ctx.stroke();
  ctx.restore();
}
