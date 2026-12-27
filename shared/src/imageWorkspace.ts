// ── Image Workspace (Gate 7) ─────────────────────────────────────
//
// Pure transform math shared by the backend renderer and the browser
// preview. A transform places a moving image relative to a reference:
//
//   translate by (-pivotX, -pivotY)
//   optional mirror (flipX / flipY) around the pivot
//   rotate clockwise by rotationDeg (screen coordinates, y down)
//   uniform scale
//   translate by (pivotX + dx, pivotY + dy)
//
// Pivot defaults to the moving image centre (stored in pivotX/Y).

import type {
  ControlPointRole,
  RegistrationInterpolation,
  RegistrationModel,
  RegistrationModelSpec
} from "./registration.js";

export interface WorkspacePoint {
  x: number;
  y: number;
}

export interface WorkspaceTransform {
  dx: number;
  dy: number;
  rotationDeg: number;
  scale: number;
  pivotX: number;
  pivotY: number;
  flipX: boolean;
  flipY: boolean;
}

export interface WorkspaceControlPoint {
  id: string;
  ref: WorkspacePoint;
  move: WorkspacePoint;
  /** Fit/validation role; missing means `fit` for schema v1 sessions. */
  role?: ControlPointRole;
}

export type WorkspaceMode = "registration" | "stitch";
export type WorkspaceScope = "global" | "project";
export type WorkspaceAlignmentMode = "manual" | "auto";
export type WorkspaceSplitNavigationMode = "sync" | "independent" | "overlay";

export type WorkspaceComparisonMode =
  | "overlay"
  | "difference"
  | "sideBySide"
  | "checkerboard"
  | "swipe"
  | "blink"
  | "beforeAfter";

export interface WorkspaceRegistrationDisplay {
  comparisonMode: WorkspaceComparisonMode;
  /** Overlay moving opacity over the reference, 0..1. */
  blend: number;
  /** Checkerboard cell size in native reference pixels. */
  checkerSize: number;
  /** Swipe divider position, 0..1 from left. */
  swipePosition: number;
  /** Blink interval in milliseconds. */
  blinkIntervalMs: number;
  grayscale: boolean;
  invert: boolean;
  showGrid: boolean;
  showResiduals: boolean;
  showMarkers: boolean;
  /** Legacy boolean mirror of splitNavigation; false means independent. */
  linkedNavigation: boolean;
  /** Split-view navigation: exact synced viewport, independent, or overlay check. */
  splitNavigation: WorkspaceSplitNavigationMode;
  showLoupe: boolean;
  gridColumns: number;
  gridRows: number;
}

export interface WorkspaceAppliedRegistration {
  spec: RegistrationModelSpec;
  model: RegistrationModel;
  /** Control-point ids that contributed to the fit (role = fit). */
  fitPointIds: string[];
  fitPointCount: number;
  fitRms: number;
  fitRmsUm?: number | null;
  checkRms?: number | null;
  checkRmsUm?: number | null;
  checkPointCount?: number;
  /** Signature of fit inputs at fit time, used for stale detection. */
  signature?: string;
  fittedAt: string;
}

export interface WorkspaceRegistration {
  selectedModel: RegistrationModelSpec;
  appliedModel: WorkspaceAppliedRegistration | null;
  display: WorkspaceRegistrationDisplay;
}

export type WorkspaceExportFrame = "reference" | "movingBounds";

export interface WorkspaceExportConfig {
  frame: WorkspaceExportFrame;
  interpolation: RegistrationInterpolation;
  /** Rows rendered per band in the server renderer. */
  bandRows: number;
  /** Tile size used by tiled preview/export clients. */
  tileSize: number;
  /** "transparent" or a `#rrggbb` background colour. */
  background: "transparent" | string;
}

export function defaultRegistrationDisplay(): WorkspaceRegistrationDisplay {
  return {
    comparisonMode: "overlay",
    blend: 0.5,
    checkerSize: 32,
    swipePosition: 0.5,
    blinkIntervalMs: 700,
    grayscale: false,
    invert: false,
    showGrid: false,
    showResiduals: true,
    showMarkers: true,
    linkedNavigation: true,
    splitNavigation: "sync",
    showLoupe: false,
    gridColumns: 12,
    gridRows: 8
  };
}

export function normalizeRegistrationDisplay(
  raw: Partial<WorkspaceRegistrationDisplay> | null | undefined
): WorkspaceRegistrationDisplay {
  const defaults = defaultRegistrationDisplay();
  const input = raw && typeof raw === "object" ? raw : {};
  const modes: WorkspaceComparisonMode[] = [
    "overlay",
    "difference",
    "sideBySide",
    "checkerboard",
    "swipe",
    "blink",
    "beforeAfter"
  ];
  const number = (value: unknown, fallback: number, min: number, max: number): number =>
    typeof value === "number" && Number.isFinite(value)
      ? Math.min(max, Math.max(min, value))
      : fallback;
  const int = (value: unknown, fallback: number, min: number, max: number): number =>
    Math.round(number(value, fallback, min, max));
  const splitNavigation: WorkspaceSplitNavigationMode =
    input.splitNavigation === "sync" ||
    input.splitNavigation === "independent" ||
    input.splitNavigation === "overlay"
      ? input.splitNavigation
      : input.linkedNavigation === false
        ? "independent"
        : "sync";
  return {
    comparisonMode:
      typeof input.comparisonMode === "string" && (modes as string[]).includes(input.comparisonMode)
        ? (input.comparisonMode as WorkspaceComparisonMode)
        : defaults.comparisonMode,
    blend: number(input.blend, defaults.blend, 0, 1),
    checkerSize: int(input.checkerSize, defaults.checkerSize, 4, 256),
    swipePosition: number(input.swipePosition, defaults.swipePosition, 0, 1),
    blinkIntervalMs: int(input.blinkIntervalMs, defaults.blinkIntervalMs, 100, 5000),
    grayscale: input.grayscale === true,
    invert: input.invert === true,
    showGrid: input.showGrid === true,
    showResiduals: input.showResiduals !== false,
    showMarkers: input.showMarkers !== false,
    linkedNavigation: splitNavigation !== "independent",
    splitNavigation,
    showLoupe: input.showLoupe === true,
    gridColumns: int(input.gridColumns, defaults.gridColumns, 2, 64),
    gridRows: int(input.gridRows, defaults.gridRows, 2, 64)
  };
}

export function defaultExportConfig(schemaVersion: 1 | 2 = 2): WorkspaceExportConfig {
  return {
    frame: schemaVersion === 2 ? "reference" : "movingBounds",
    interpolation: "bilinear",
    bandRows: 128,
    tileSize: 512,
    background: "transparent"
  };
}

export function normalizeExportConfig(
  raw: Partial<WorkspaceExportConfig> | null | undefined,
  schemaVersion: 1 | 2 = 2
): WorkspaceExportConfig {
  const defaults = defaultExportConfig(schemaVersion);
  const input = raw && typeof raw === "object" ? raw : {};
  const clampInt = (value: unknown, fallback: number, min: number, max: number): number => {
    const n = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : fallback;
    return Math.min(max, Math.max(min, n));
  };
  const interpolation: RegistrationInterpolation =
    input.interpolation === "nearest" || input.interpolation === "bicubic"
      ? input.interpolation
      : "bilinear";
  const background =
    typeof input.background === "string" && /^#[0-9a-fA-F]{6}$/.test(input.background)
      ? input.background.toLowerCase()
      : "transparent";
  return {
    frame:
      input.frame === "reference" || input.frame === "movingBounds" ? input.frame : defaults.frame,
    interpolation,
    bandRows: clampInt(input.bandRows, defaults.bandRows, 16, 2048),
    tileSize: clampInt(input.tileSize, defaults.tileSize, 64, 4096),
    background
  };
}

export interface WorkspaceSource {
  id: string;
  scope: WorkspaceScope;
  assetId: string;
  sha256: string;
  name: string;
  originalFilename?: string;
  width?: number;
  height?: number;
  format?: string;
}

export interface WorkspaceStitchItem {
  sourceId: string;
  transform?: WorkspaceTransform;
}

export interface WorkspaceStitchConfig {
  layout: "row" | "col" | "manual";
  featherPx: number;
  outputMaxEdge: number;
  background: string;
  fullResolution?: boolean;
  overlapPx?: number;
  pattern?: string;
  columns?: number;
  overlapX?: number;
  overlapY?: number;
  items?: WorkspaceStitchItem[];
}

export interface WorkspaceAutoResult {
  method: string;
  params: Record<string, unknown>;
  dx: number;
  dy: number;
  rotationDeg: number;
  scale: number;
  score: number;
  lowConfidence?: boolean;
  elapsedMs?: number;
}

export interface WorkspaceSession {
  id: string;
  name: string;
  mode: WorkspaceMode;
  /** Registration UI mode: restored classic manual canvas or advanced auto workbench. */
  alignmentMode?: WorkspaceAlignmentMode;
  createdAt: string;
  updatedAt: string;
  sources: WorkspaceSource[];
  referenceId: string | null;
  moveId: string | null;
  transform: WorkspaceTransform;
  controlPoints: WorkspaceControlPoint[];
  method: "manual" | "control-points" | "auto";
  auto?: WorkspaceAutoResult | null;
  stitch?: WorkspaceStitchConfig;
  history?: string[];
  /** Session schema version. Missing means legacy v1 (moving-bounds export). */
  schemaVersion?: 1 | 2;
  registration?: WorkspaceRegistration;
  exportConfig?: WorkspaceExportConfig;
}

export interface WorkspaceSessionsFile {
  version: 1;
  sessions: WorkspaceSession[];
}

export const WORKSPACE_MAX_SOURCES = 32;
export const WORKSPACE_MAX_SOURCE_EDGE = 16384;
export const WORKSPACE_MAX_OUTPUT_PIXELS = 160_000_000;
export const WORKSPACE_MAX_OUTPUT_EDGE = 32768;
// A stitch holds one output canvas and decodes each input in turn.
export const STITCH_MAX_EDGE = 32768;
export const STITCH_MAX_PIXELS = 160_000_000;
export const WORKSPACE_DEFAULT_FEATHER_PX = 32;
export const WORKSPACE_DEFAULT_OUTPUT_MAX_EDGE = 32768;
export const WORKSPACE_DEFAULT_BACKGROUND = "#121214";
export const WORKSPACE_MIN_SCALE = 0.05;
export const WORKSPACE_MAX_SCALE = 20;

export function identityTransform(pivot: WorkspacePoint = { x: 0, y: 0 }): WorkspaceTransform {
  return {
    dx: 0,
    dy: 0,
    rotationDeg: 0,
    scale: 1,
    pivotX: pivot.x,
    pivotY: pivot.y,
    flipX: false,
    flipY: false
  };
}

export function normalizeTransform(input: Partial<WorkspaceTransform> | null | undefined, fallbackPivot: WorkspacePoint = { x: 0, y: 0 }): WorkspaceTransform {
  const t = input ?? {};
  const finite = (value: unknown, fallback: number): number =>
    typeof value === "number" && Number.isFinite(value) ? value : fallback;
  const scale = finite(t.scale, 1);
  return {
    dx: finite(t.dx, 0),
    dy: finite(t.dy, 0),
    rotationDeg: finite(t.rotationDeg, 0),
    scale: Math.min(WORKSPACE_MAX_SCALE, Math.max(WORKSPACE_MIN_SCALE, scale === 0 ? 1 : scale)),
    pivotX: finite(t.pivotX, fallbackPivot.x),
    pivotY: finite(t.pivotY, fallbackPivot.y),
    flipX: t.flipX === true,
    flipY: t.flipY === true
  };
}

export interface Affine2D {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

/** Forward 2x3 affine matrix (x' = a*x + b*y + e; y' = c*x + d*y + f). */
export function transformMatrix(transform: WorkspaceTransform): Affine2D {
  const theta = (transform.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const fx = transform.flipX ? -1 : 1;
  const fy = transform.flipY ? -1 : 1;
  const s = transform.scale;
  const a = s * cos * fx;
  const b = -s * sin * fy;
  const c = s * sin * fx;
  const d = s * cos * fy;
  const e = transform.pivotX + transform.dx - (a * transform.pivotX + b * transform.pivotY);
  const f = transform.pivotY + transform.dy - (c * transform.pivotX + d * transform.pivotY);
  return { a, b, c, d, e, f };
}

export function applyMatrix(matrix: Affine2D, point: WorkspacePoint): WorkspacePoint {
  return {
    x: matrix.a * point.x + matrix.b * point.y + matrix.e,
    y: matrix.c * point.x + matrix.d * point.y + matrix.f
  };
}

/**
 * Apply a transform to a point. The third argument overrides the stored pivot
 * (the design's `imageCenter` default); when omitted the stored pivotX/Y is
 * used.
 */
export function applyTransform(
  point: WorkspacePoint,
  transform: WorkspaceTransform,
  imageCenter?: WorkspacePoint
): WorkspacePoint {
  const t = imageCenter
    ? { ...transform, pivotX: imageCenter.x, pivotY: imageCenter.y }
    : transform;
  let x = point.x - t.pivotX;
  let y = point.y - t.pivotY;
  if (t.flipX) x = -x;
  if (t.flipY) y = -y;
  const theta = (t.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const rx = x * cos - y * sin;
  const ry = x * sin + y * cos;
  return {
    x: rx * t.scale + t.pivotX + t.dx,
    y: ry * t.scale + t.pivotY + t.dy
  };
}

/** Inverse transform with the same pivot. */
export function invertTransform(transform: WorkspaceTransform): WorkspaceTransform {
  const m = transformMatrix(transform);
  const det = m.a * m.d - m.b * m.c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return { ...transform };
  const ia = m.d / det;
  const ib = -m.b / det;
  const ic = -m.c / det;
  const id = m.a / det;
  const ie = -(ia * m.e + ib * m.f);
  const ifv = -(ic * m.e + id * m.f);

  // L_inv columns: first column is s^-1 * fx * (cos, sin) with canonical fx.
  let scale = Math.sqrt(ia * ia + ic * ic);
  if (!Number.isFinite(scale) || scale <= 0) scale = 1;
  const flipX = det < 0;
  const cos = (flipX ? -ia : ia) / scale;
  const sin = (flipX ? -ic : ic) / scale;
  const theta = Math.atan2(sin, cos);

  // output' = L_inv * p' + (ie, ifv); solve d' so the pivot stays fixed.
  const px = transform.pivotX;
  const py = transform.pivotY;
  const dx = ie - (px - (ia * px + ib * py));
  const dy = ifv - (py - (ic * px + id * py));
  return {
    dx,
    dy,
    rotationDeg: (theta * 180) / Math.PI,
    scale,
    pivotX: px,
    pivotY: py,
    flipX,
    flipY: false
  };
}

/** Axis-aligned bounds of the transformed image rect at native size. */
export function transformBounds(
  width: number,
  height: number,
  transform: WorkspaceTransform
): { x: number; y: number; width: number; height: number } {
  const corners = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height }
  ].map((point) => applyTransform(point, transform));
  const xs = corners.map((p) => p.x);
  const ys = corners.map((p) => p.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const maxX = Math.max(...xs);
  const maxY = Math.max(...ys);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export interface FitTransformResult {
  transform: WorkspaceTransform;
  rms: number;
  method: "translation" | "similarity" | "procrustes";
}

/**
 * Fit a similarity transform mapping moving-image coordinates into
 * reference-image coordinates.
 * 1 pair  -> translation only.
 * 2 pairs -> exact similarity (rotation, uniform scale, translation).
 * 3+ pairs -> least-squares Procrustes (no reflection), residual RMS returned.
 * The pivot is set to the moving centroid so rotation and scale anchor on the
 * moving points that are being placed onto the reference.
 */
export function fitTransformFromControlPoints(
  pairs: Array<{ ref: WorkspacePoint; move: WorkspacePoint }>
): FitTransformResult | null {
  const valid = pairs.filter(
    (pair) =>
      Number.isFinite(pair.ref?.x) &&
      Number.isFinite(pair.ref?.y) &&
      Number.isFinite(pair.move?.x) &&
      Number.isFinite(pair.move?.y)
  );
  if (valid.length === 0) return null;
  if (valid.length === 1) {
    const pair = valid[0];
    return {
      transform: {
        dx: pair.ref.x - pair.move.x,
        dy: pair.ref.y - pair.move.y,
        rotationDeg: 0,
        scale: 1,
        pivotX: pair.move.x,
        pivotY: pair.move.y,
        flipX: false,
        flipY: false
      },
      rms: 0,
      method: "translation"
    };
  }

  const n = valid.length;
  let refCx = 0;
  let refCy = 0;
  let moveCx = 0;
  let moveCy = 0;
  for (const pair of valid) {
    refCx += pair.ref.x;
    refCy += pair.ref.y;
    moveCx += pair.move.x;
    moveCy += pair.move.y;
  }
  refCx /= n;
  refCy /= n;
  moveCx /= n;
  moveCy /= n;

  let dot = 0;
  let cross = 0;
  let refNorm = 0;
  let moveNorm = 0;
  for (const pair of valid) {
    const ax = pair.move.x - moveCx;
    const ay = pair.move.y - moveCy;
    const bx = pair.ref.x - refCx;
    const by = pair.ref.y - refCy;
    dot += ax * bx + ay * by;
    cross += ax * by - ay * bx;
    refNorm += bx * bx + by * by;
    moveNorm += ax * ax + ay * ay;
  }
  const rotation = moveNorm > 1e-12 && Math.abs(dot) + Math.abs(cross) > 1e-12 ? Math.atan2(cross, dot) : 0;
  let scale = moveNorm > 1e-12 ? Math.sqrt(refNorm / moveNorm) : 1;
  if (!Number.isFinite(scale) || scale <= 0) scale = 1;
  scale = Math.min(WORKSPACE_MAX_SCALE, Math.max(WORKSPACE_MIN_SCALE, scale));

  const transform: WorkspaceTransform = {
    dx: refCx - moveCx,
    dy: refCy - moveCy,
    rotationDeg: (rotation * 180) / Math.PI,
    scale,
    pivotX: moveCx,
    pivotY: moveCy,
    flipX: false,
    flipY: false
  };

  let sumSq = 0;
  for (const pair of valid) {
    const fitted = applyTransform(pair.move, transform);
    const ex = fitted.x - pair.ref.x;
    const ey = fitted.y - pair.ref.y;
    sumSq += ex * ex + ey * ey;
  }
  return {
    transform,
    rms: Math.sqrt(sumSq / n),
    method: n === 2 ? "similarity" : "procrustes"
  };
}

/** Normalize an angle to (-180, 180]. */
export function normalizeAngle(degrees: number): number {
  if (!Number.isFinite(degrees)) return 0;
  const wrapped = ((((degrees + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 ? 180 : wrapped;
}

export interface StitchSourceSize {
  id: string;
  width: number;
  height: number;
}

export interface StitchPlacement {
  sourceId: string;
  /** Placement inside the final output canvas. */
  transform: WorkspaceTransform;
  /** Feather ramp axis for row/col layouts; null for manual (no ramp). */
  featherAxis: "x" | "y" | null;
  featherLength: number;
}

export type StitchLayoutResult =
  | { ok: true; width: number; height: number; placements: StitchPlacement[]; config: WorkspaceStitchConfig }
  | { ok: false; error: string };

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export function normalizeStitchConfig(input: Partial<WorkspaceStitchConfig> | null | undefined): WorkspaceStitchConfig {
  const raw = input ?? {};
  const clampInt = (value: unknown, fallback: number, min: number, max: number): number => {
    const n = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : fallback;
    return Math.min(max, Math.max(min, n));
  };
  return {
    layout: raw.layout === "col" || raw.layout === "row" || raw.layout === "manual" ? raw.layout : "row",
    featherPx: clampInt(raw.featherPx, WORKSPACE_DEFAULT_FEATHER_PX, 0, 1024),
    outputMaxEdge: clampInt(raw.outputMaxEdge, WORKSPACE_DEFAULT_OUTPUT_MAX_EDGE, 64, STITCH_MAX_EDGE),
    background: typeof raw.background === "string" && HEX_COLOR.test(raw.background)
      ? raw.background
      : WORKSPACE_DEFAULT_BACKGROUND,
    fullResolution: raw.fullResolution === true,
    overlapPx: clampInt(raw.overlapPx, 0, 0, WORKSPACE_MAX_SOURCE_EDGE),
    pattern: typeof raw.pattern === "string" ? raw.pattern.slice(0, 200) : "{r}{c}",
    columns: clampInt(raw.columns, 4, 1, WORKSPACE_MAX_SOURCES),
    overlapX: clampInt(raw.overlapX, 15, 0, 95),
    overlapY: clampInt(raw.overlapY, 15, 0, 95),
    items: Array.isArray(raw.items)
      ? raw.items
          .filter((item): item is WorkspaceStitchItem => Boolean(item) && typeof (item as WorkspaceStitchItem).sourceId === "string")
          .map((item) => ({
            sourceId: item.sourceId,
            transform: item.transform ? normalizeTransform(item.transform) : undefined
          }))
      : []
  };
}

/**
 * Deterministic placement geometry shared by the browser preview and the
 * server renderer. `sizes` is the ordered input list.
 */
export function computeStitchLayout(
  sizes: StitchSourceSize[],
  input: Partial<WorkspaceStitchConfig> | null | undefined,
  previewOnly = false
): StitchLayoutResult {
  if (sizes.length === 0) return { ok: false, error: "no_sources" };
  if (sizes.length > WORKSPACE_MAX_SOURCES) return { ok: false, error: "too_many_sources" };
  for (const size of sizes) {
    if (!Number.isFinite(size.width) || !Number.isFinite(size.height) || size.width < 1 || size.height < 1) {
      return { ok: false, error: "invalid_source_size" };
    }
  }
  const config = normalizeStitchConfig(input);
  const maxEdge = config.outputMaxEdge;
  let width = 0;
  let height = 0;
  const placements: StitchPlacement[] = [];

  if (config.layout === "row") {
    const overlap = config.overlapPx ?? 0;
    const minWidth = Math.min(...sizes.map((s) => s.width));
    if (overlap < 0 || overlap >= minWidth) return { ok: false, error: "invalid_overlap" };
    let cursor = 0;
    sizes.forEach((size, index) => {
      if (index > 0) cursor += sizes[index - 1].width - overlap;
      const x = cursor;
      placements.push({
        sourceId: size.id,
        transform: { ...identityTransform(), dx: x, dy: 0 },
        featherAxis: index > 0 && overlap > 0 && config.featherPx > 0 ? "x" : null,
        featherLength: Math.min(config.featherPx, overlap)
      });
    });
    const last = sizes[sizes.length - 1];
    width = placements[placements.length - 1].transform.dx + last.width;
    height = Math.max(...sizes.map((s) => s.height));
  } else if (config.layout === "col") {
    const overlap = config.overlapPx ?? 0;
    const minHeight = Math.min(...sizes.map((s) => s.height));
    if (overlap < 0 || overlap >= minHeight) return { ok: false, error: "invalid_overlap" };
    let cursor = 0;
    sizes.forEach((size, index) => {
      if (index > 0) cursor += sizes[index - 1].height - overlap;
      const y = cursor;
      placements.push({
        sourceId: size.id,
        transform: { ...identityTransform(), dx: 0, dy: y },
        featherAxis: index > 0 && overlap > 0 && config.featherPx > 0 ? "y" : null,
        featherLength: Math.min(config.featherPx, overlap)
      });
    });
    const last = sizes[sizes.length - 1];
    width = Math.max(...sizes.map((s) => s.width));
    height = placements[placements.length - 1].transform.dy + last.height;
  } else {
    const itemById = new Map((config.items ?? []).map((item) => [item.sourceId, item]));
    const absolute = sizes.map((size) => {
      const item = itemById.get(size.id);
      const transform = item?.transform ? normalizeTransform(item.transform) : identityTransform();
      const bounds = transformBounds(size.width, size.height, transform);
      return { size, transform, bounds };
    });
    const minX = Math.floor(Math.min(...absolute.map((a) => a.bounds.x)));
    const minY = Math.floor(Math.min(...absolute.map((a) => a.bounds.y)));
    const maxX = Math.ceil(Math.max(...absolute.map((a) => a.bounds.x + a.bounds.width)));
    const maxY = Math.ceil(Math.max(...absolute.map((a) => a.bounds.y + a.bounds.height)));
    width = maxX - minX;
    height = maxY - minY;
    for (const entry of absolute) {
      placements.push({
        sourceId: entry.size.id,
        transform: { ...entry.transform, dx: entry.transform.dx - minX, dy: entry.transform.dy - minY },
        featherAxis: null,
        featherLength: 0
      });
    }
  }

  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) return { ok: false, error: "empty_output" };
  if (!previewOnly && (width > maxEdge || height > maxEdge || width * height > STITCH_MAX_PIXELS)) {
    return { ok: false, error: "output_too_large" };
  }
  return { ok: true, width, height, placements, config };
}

/** Compute in native coordinates first. Apply one common reduction to the
 * entire mosaic, including offsets, pivots, feathering and unequal inputs. */
export function stitchOutput(sizes: StitchSourceSize[], config: WorkspaceStitchConfig) {
  const native = computeStitchLayout(sizes, config, true);
  if (!native.ok) return native;
  const scale = config.fullResolution ? 1 : Math.min(1, 4096 / Math.max(native.width, native.height));
  const width = Math.max(1, Math.round(native.width * scale));
  const height = Math.max(1, Math.round(native.height * scale));
  if (Math.max(width, height) > native.config.outputMaxEdge || width * height > STITCH_MAX_PIXELS) {
    return { ok: false as const, error: "output_too_large" };
  }
  const placements = native.placements.map(({ transform: t, ...placement }) => ({
    ...placement,
    featherLength: placement.featherLength * scale,
    transform: { ...t, dx: t.dx * scale, dy: t.dy * scale, pivotX: t.pivotX * scale, pivotY: t.pivotY * scale }
  }));
  return { ...native, placements, width, height, scale };
}

export function workspaceSessionsPath(projectDir: string, pathJoin: (a: string, b: string) => string): string {
  return pathJoin(projectDir, "image-workspace/sessions.json");
}
