import {
  WORKSPACE_MAX_SCALE,
  WORKSPACE_MIN_SCALE,
  applyTransform,
  computeStitchLayout,
  normalizeTransform,
  transformBounds,
  transformMatrix,
  type WorkspaceAutoResult,
  type WorkspacePoint,
  type WorkspaceSession,
  type WorkspaceStitchConfig,
  type WorkspaceStitchItem,
  type WorkspaceTransform
} from "shared/imageWorkspace";
import type { WorkspaceTileDrawer } from "./workspaceTiles";

export interface WorkspaceViewport {
  scale: number;
  offsetX: number;
  offsetY: number;
}

/**
 * Fit a native-pixel rectangle into the canvas CSS-pixel viewport with a
 * uniform scale and a uniform margin. Never returns a zero scale.
 */
export function fitWorkspaceViewport(
  contentWidth: number,
  contentHeight: number,
  canvasWidth: number,
  canvasHeight: number,
  padding = 24
): WorkspaceViewport {
  const w = Math.max(1, Number.isFinite(contentWidth) ? contentWidth : 1);
  const h = Math.max(1, Number.isFinite(contentHeight) ? contentHeight : 1);
  const cw = Math.max(1, canvasWidth);
  const ch = Math.max(1, canvasHeight);
  const availW = Math.max(1, cw - Math.min(padding, cw / 3) * 2);
  const availH = Math.max(1, ch - Math.min(padding, ch / 3) * 2);
  const scale = Math.max(0.0001, Math.min(availW / w, availH / h));
  return {
    scale,
    offsetX: (cw - w * scale) / 2,
    offsetY: (ch - h * scale) / 2
  };
}

export function nativeToViewport(point: WorkspacePoint, viewport: WorkspaceViewport): WorkspacePoint {
  return {
    x: viewport.offsetX + point.x * viewport.scale,
    y: viewport.offsetY + point.y * viewport.scale
  };
}

export function viewportToNative(point: WorkspacePoint, viewport: WorkspaceViewport): WorkspacePoint {
  return {
    x: (point.x - viewport.offsetX) / viewport.scale,
    y: (point.y - viewport.offsetY) / viewport.scale
  };
}

export function panWorkspaceViewport(
  viewport: WorkspaceViewport,
  dx: number,
  dy: number
): WorkspaceViewport {
  return {
    scale: viewport.scale,
    offsetX: viewport.offsetX + dx,
    offsetY: viewport.offsetY + dy
  };
}

/** Zoom around a canvas-space anchor so the pixel under the cursor stays put. */
export function zoomWorkspaceViewportAt(
  viewport: WorkspaceViewport,
  anchor: WorkspacePoint,
  factor: number,
  minScale = 0.0005,
  maxScale = 64
): WorkspaceViewport {
  const nextScale = Math.min(maxScale, Math.max(minScale, viewport.scale * factor));
  const ratio = nextScale / viewport.scale;
  return {
    scale: nextScale,
    offsetX: anchor.x - (anchor.x - viewport.offsetX) * ratio,
    offsetY: anchor.y - (anchor.y - viewport.offsetY) * ratio
  };
}

/** Entire viewport in native reference coordinates (for overlays/grids). */
export function viewportNativeRect(viewport: WorkspaceViewport, canvasWidth: number, canvasHeight: number) {
  const topLeft = viewportToNative({ x: 0, y: 0 }, viewport);
  const bottomRight = viewportToNative({ x: canvasWidth, y: canvasHeight }, viewport);
  return {
    x: topLeft.x,
    y: topLeft.y,
    width: bottomRight.x - topLeft.x,
    height: bottomRight.y - topLeft.y
  };
}

/** Centered contain transform: moving image scaled to fit the reference. */
export function fitTransformToReference(
  moveWidth: number,
  moveHeight: number,
  refWidth: number,
  refHeight: number
): WorkspaceTransform {
  const mw = Math.max(1, moveWidth);
  const mh = Math.max(1, moveHeight);
  const rw = Math.max(1, refWidth);
  const rh = Math.max(1, refHeight);
  const rawScale = Math.min(rw / mw, rh / mh);
  const scale = Math.min(WORKSPACE_MAX_SCALE, Math.max(WORKSPACE_MIN_SCALE, rawScale));
  const pivotX = mw / 2;
  const pivotY = mh / 2;
  return normalizeTransform({
    dx: rw / 2 - pivotX,
    dy: rh / 2 - pivotY,
    rotationDeg: 0,
    scale,
    pivotX,
    pivotY,
    flipX: false,
    flipY: false
  });
}

/** Build a manual-edit transform from an auto-registration result. */
export function transformFromAutoResult(result: WorkspaceAutoResult): WorkspaceTransform {
  const pivotRaw = (result.params as { pivot?: unknown } | undefined)?.pivot;
  let pivotX = 0;
  let pivotY = 0;
  if (pivotRaw && typeof pivotRaw === "object") {
    const p = pivotRaw as { x?: unknown; y?: unknown };
    if (typeof p.x === "number" && Number.isFinite(p.x)) pivotX = p.x;
    if (typeof p.y === "number" && Number.isFinite(p.y)) pivotY = p.y;
  }
  return normalizeTransform({
    dx: result.dx,
    dy: result.dy,
    rotationDeg: result.rotationDeg,
    scale: result.scale,
    pivotX,
    pivotY,
    flipX: false,
    flipY: false
  });
}

export interface StitchSize {
  id: string;
  width?: number;
  height?: number;
}

export type StitchPreviewLayout =
  | {
      ok: true;
      width: number;
      height: number;
      placements: Array<{ sourceId: string; transform: WorkspaceTransform; featherAxis: "x" | "y" | null; featherLength: number }>;
    }
  | { ok: false; error: string };

/**
 * Browser-side stitch geometry check using the same constraints as the
 * server renderer. Missing dimensions are reported as `missing_dimensions`.
 */
export function stitchPreviewLayout(
  sources: StitchSize[],
  config: Partial<WorkspaceStitchConfig> | null | undefined,
  previewOnly = false
): StitchPreviewLayout {
  if (sources.length === 0) return { ok: false, error: "no_sources" };
  const sizes: Array<{ id: string; width: number; height: number }> = [];
  for (const source of sources) {
    if (
      typeof source.width !== "number" ||
      typeof source.height !== "number" ||
      !Number.isFinite(source.width) ||
      !Number.isFinite(source.height) ||
      source.width < 1 ||
      source.height < 1
    ) {
      return { ok: false, error: "missing_dimensions" };
    }
    sizes.push({ id: source.id, width: source.width, height: source.height });
  }
  return computeStitchLayout(sizes, config, previewOnly);
}

/** Merge one manual stitch item transform into the session's item list. */
export function setManualStitchItem(
  items: WorkspaceStitchItem[] | undefined,
  sourceId: string,
  transform: WorkspaceTransform
): WorkspaceStitchItem[] {
  const list = [...(items ?? [])];
  const index = list.findIndex((item) => item.sourceId === sourceId);
  const entry: WorkspaceStitchItem = { sourceId, transform: normalizeTransform(transform) };
  if (index >= 0) list[index] = entry;
  else list.push(entry);
  return list;
}

export function manualStitchItemTransform(
  items: WorkspaceStitchItem[] | undefined,
  sourceId: string
): WorkspaceTransform {
  const item = (items ?? []).find((entry) => entry.sourceId === sourceId);
  return normalizeTransform(item?.transform);
}

export function parsePreviewColor(hex: string): { r: number; g: number; b: number } {
  const match = /^#?([0-9a-fA-F]{6})$/.exec(hex);
  if (!match) return { r: 18, g: 18, b: 20 };
  const n = Number.parseInt(match[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function toHex(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0");
}

/** Add two RGB components for the difference-mode readout preview. */
export function differenceColor(
  a: { r: number; g: number; b: number },
  b: { r: number; g: number; b: number }
): { r: number; g: number; b: number } {
  return {
    r: Math.abs(a.r - b.r),
    g: Math.abs(a.g - b.g),
    b: Math.abs(a.b - b.b)
  };
}

export function colorToHex(color: { r: number; g: number; b: number }): string {
  return `#${toHex(color.r)}${toHex(color.g)}${toHex(color.b)}`;
}

export interface DrawablePreviewImage {
  image: CanvasImageSource;
  width: number;
  height: number;
}

export interface RegistrationDrawOptions {
  cssWidth: number;
  cssHeight: number;
  dpr: number;
  viewport: WorkspaceViewport;
  mode: "overlay" | "sxs" | "diff";
  blend: number;
  background: string;
  reference: DrawablePreviewImage | null;
  moving: DrawablePreviewImage | null;
  transform: WorkspaceTransform;
  /** Optional lazy tile layer; cached tiles sharpen the preview above 100%. */
  tiles?: WorkspaceTileDrawer | null;
  referenceId?: string | null;
  movingId?: string | null;
}

interface ClipRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PaintLayerOptions {
  cssWidth: number;
  cssHeight: number;
  dpr: number;
  viewport: WorkspaceViewport;
  image: DrawablePreviewImage | null;
  sourceId?: string | null;
  transform?: WorkspaceTransform;
  alpha: number;
  clip?: ClipRect;
  tiles?: WorkspaceTileDrawer | null;
}

// One reusable full-canvas scratch surface for layers whose alpha or blend
// mode would otherwise mix cached tiles with the fallback preview twice.
let scratchCanvas: HTMLCanvasElement | null = null;

function scratchContextFor(
  pixelWidth: number,
  pixelHeight: number
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === "undefined") return null;
  if (!scratchCanvas) scratchCanvas = document.createElement("canvas");
  if (scratchCanvas.width !== pixelWidth) scratchCanvas.width = pixelWidth;
  if (scratchCanvas.height !== pixelHeight) scratchCanvas.height = pixelHeight;
  const ctx = scratchCanvas.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.clearRect(0, 0, pixelWidth, pixelHeight);
  return { canvas: scratchCanvas, ctx };
}

function paintLayer(ctx: CanvasRenderingContext2D, options: PaintLayerOptions): void {
  const { image, sourceId, viewport, dpr, cssWidth, cssHeight, clip, tiles, transform } = options;
  const width = image?.width ?? 0;
  const height = image?.height ?? 0;
  if (!(width > 0) || !(height > 0)) return;
  if (clip) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(clip.x, clip.y, clip.width, clip.height);
    ctx.clip();
  }
  if (image) drawImageNative(ctx, image, viewport, dpr, options.alpha, transform);
  if (tiles && sourceId) {
    tiles.draw(ctx, {
      sourceId,
      width,
      height,
      cssWidth,
      cssHeight,
      dpr,
      viewport,
      transform: transform ?? null,
      alpha: options.alpha,
      clip
    });
  }
  if (clip) ctx.restore();
}

/**
 * Paint a layer and composite it with alpha/operation. Uses the scratch
 * surface so preview + tiles form one layer instead of mixing twice.
 */
function paintLayerComposited(
  ctx: CanvasRenderingContext2D,
  options: PaintLayerOptions,
  alpha: number,
  operation: CanvasRenderingContext2D["globalCompositeOperation"] = "source-over"
): void {
  const clipped = Math.max(0, Math.min(1, alpha));
  const needsScratch = clipped < 1 - 1e-6 || operation !== "source-over";
  if (!needsScratch) {
    paintLayer(ctx, { ...options, alpha: 1 });
    return;
  }
  const pixelWidth = Math.max(1, Math.round(options.cssWidth * options.dpr));
  const pixelHeight = Math.max(1, Math.round(options.cssHeight * options.dpr));
  const scratch = scratchContextFor(pixelWidth, pixelHeight);
  if (!scratch) {
    paintLayer(ctx, { ...options, alpha: clipped, clip: undefined });
    return;
  }
  paintLayer(scratch.ctx, { ...options, alpha: 1, clip: undefined });
  ctx.save();
  ctx.setTransform(options.dpr, 0, 0, options.dpr, 0, 0);
  ctx.globalAlpha = clipped;
  ctx.globalCompositeOperation = operation;
  ctx.drawImage(scratch.canvas, 0, 0, options.cssWidth, options.cssHeight);
  ctx.restore();
}

function applyViewportToContext(
  ctx: CanvasRenderingContext2D,
  viewport: WorkspaceViewport,
  dpr: number
): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function drawImageNative(
  ctx: CanvasRenderingContext2D,
  image: DrawablePreviewImage,
  viewport: WorkspaceViewport,
  dpr: number,
  alpha: number,
  transform?: WorkspaceTransform
): void {
  ctx.save();
  applyViewportToContext(ctx, viewport, dpr);
  if (transform) {
    const m = transformMatrix(transform);
    // Screen = viewport scale * M + offset; canvas transform(a, c, b, d, e, f)
    // takes x' = a*x + c*y + e, y' = b*x + d*y + f.
    ctx.transform(
      viewport.scale * m.a,
      viewport.scale * m.c,
      viewport.scale * m.b,
      viewport.scale * m.d,
      viewport.scale * m.e + viewport.offsetX,
      viewport.scale * m.f + viewport.offsetY
    );
  } else {
    ctx.translate(viewport.offsetX, viewport.offsetY);
    ctx.scale(viewport.scale, viewport.scale);
  }
  ctx.globalAlpha = alpha;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image.image, 0, 0, image.width, image.height);
  ctx.restore();
}

export interface SideBySideLayout {
  left: WorkspaceViewport;
  right: WorkspaceViewport;
  splitX: number;
  rightOriginX: number;
  rightWidth: number;
}

/** Two equal panels: reference on the left, transformed moving on the right. */
export function sideBySideLayout(
  canvasWidth: number,
  canvasHeight: number,
  refWidth: number,
  refHeight: number,
  moveWidth: number,
  moveHeight: number,
  transform: WorkspaceTransform,
  gap = 8,
  padding = 16
): SideBySideLayout {
  const total = Math.max(2, canvasWidth);
  const panelWidth = Math.max(1, (total - gap) / 2);
  const splitX = panelWidth + gap / 2;
  const left = fitWorkspaceViewport(refWidth, refHeight, panelWidth, Math.max(1, canvasHeight), padding);
  const bounds = transformBounds(Math.max(1, moveWidth), Math.max(1, moveHeight), transform);
  const rightWidthRaw = Math.max(1, bounds.width);
  const rightHeightRaw = Math.max(1, bounds.height);
  const rightFit = fitWorkspaceViewport(rightWidthRaw, rightHeightRaw, panelWidth, Math.max(1, canvasHeight), padding);
  // Fit right side by placing its bounds inside the panel-local fit.
  const right: WorkspaceViewport = {
    scale: rightFit.scale,
    offsetX: splitX + gap / 2 + rightFit.offsetX - bounds.x * rightFit.scale,
    offsetY: rightFit.offsetY - bounds.y * rightFit.scale
  };
  return { left, right, splitX, rightOriginX: splitX + gap / 2, rightWidth: panelWidth };
}

/** Draw the Align (registration) preview for the current mode/viewport. */
export function drawRegistrationPreview(
  ctx: CanvasRenderingContext2D,
  options: RegistrationDrawOptions
): void {
  const {
    cssWidth,
    cssHeight,
    dpr,
    viewport,
    mode,
    background,
    reference,
    moving,
    transform,
    tiles
  } = options;
  const blend = Math.max(0, Math.min(1, options.blend));
  const referenceId = options.referenceId ?? null;
  const movingId = options.movingId ?? null;
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssWidth, cssHeight);
  const bg = parsePreviewColor(background);
  ctx.fillStyle = `rgb(${bg.r}, ${bg.g}, ${bg.b})`;
  ctx.fillRect(0, 0, cssWidth, cssHeight);

  if (mode === "sxs") {
    const layout = sideBySideLayout(
      cssWidth,
      cssHeight,
      reference?.width ?? 1,
      reference?.height ?? 1,
      moving?.width ?? 1,
      moving?.height ?? 1,
      transform
    );
    const gap = 4;
    paintLayer(ctx, {
      cssWidth,
      cssHeight,
      dpr,
      viewport: layout.left,
      image: reference,
      sourceId: referenceId,
      alpha: 1,
      clip: { x: 0, y: 0, width: Math.max(0, layout.splitX - gap), height: cssHeight },
      tiles
    });
    paintLayer(ctx, {
      cssWidth,
      cssHeight,
      dpr,
      viewport: layout.right,
      image: moving,
      sourceId: movingId,
      transform,
      alpha: 1,
      clip: { x: layout.rightOriginX, y: 0, width: layout.rightWidth, height: cssHeight },
      tiles
    });
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.strokeStyle = "rgba(255,255,255,0.18)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(layout.splitX, 0);
    ctx.lineTo(layout.splitX, cssHeight);
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (mode === "diff") {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, cssWidth, cssHeight);
    paintLayer(ctx, {
      cssWidth,
      cssHeight,
      dpr,
      viewport,
      image: reference,
      sourceId: referenceId,
      alpha: 1,
      tiles
    });
    if (moving) {
      paintLayerComposited(
        ctx,
        {
          cssWidth,
          cssHeight,
          dpr,
          viewport,
          image: moving,
          sourceId: movingId,
          transform,
          alpha: 1,
          tiles
        },
        blend,
        "difference"
      );
    }
    ctx.restore();
    return;
  }

  paintLayer(ctx, {
    cssWidth,
    cssHeight,
    dpr,
    viewport,
    image: reference,
    sourceId: referenceId,
    alpha: 1,
    tiles
  });
  if (moving) {
    paintLayerComposited(
      ctx,
      {
        cssWidth,
        cssHeight,
        dpr,
        viewport,
        image: moving,
        sourceId: movingId,
        transform,
        alpha: 1,
        tiles
      },
      blend,
      "source-over"
    );
  }
  ctx.restore();
}

export interface StitchDrawOptions {
  cssWidth: number;
  cssHeight: number;
  dpr: number;
  viewport: WorkspaceViewport;
  layout: Extract<StitchPreviewLayout, { ok: true }>;
  images: Map<string, DrawablePreviewImage>;
  background: string;
  tiles?: WorkspaceTileDrawer | null;
  /** Maps layout placement source ids to tile manager source keys. */
  tileKeys?: Map<string, string>;
  selected?: string | null;
  opacity?: number;
  labels?: Map<string, string>;
}

/** Draw the deterministic stitch layout client-side (no feather filter). */
export function drawStitchPreview(
  ctx: CanvasRenderingContext2D,
  options: StitchDrawOptions
): void {
  const { cssWidth, cssHeight, dpr, viewport, layout, images, background, tiles, tileKeys } = options;
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssWidth, cssHeight);
  const bg = parsePreviewColor(background);
  ctx.fillStyle = `rgb(${bg.r}, ${bg.g}, ${bg.b})`;
  ctx.fillRect(0, 0, cssWidth, cssHeight);
  const selected = options.selected;
  const ordered = [...layout.placements].sort((a, b) => Number(a.sourceId === selected) - Number(b.sourceId === selected));
  for (const placement of ordered) {
    const image = images.get(placement.sourceId);
    if (!image) continue;
    paintLayerComposited(ctx, {
      cssWidth,
      cssHeight,
      dpr,
      viewport,
      image,
      sourceId: tileKeys?.get(placement.sourceId) ?? placement.sourceId,
      transform: placement.transform,
      alpha: 1,
      tiles
    }, placement.sourceId === selected ? options.opacity ?? 1 : 1);
  }
  if (options.labels) {
    ctx.font = "12px sans-serif";
    for (const placement of ordered) {
      const image = images.get(placement.sourceId);
      if (!image) continue;
      const corners = previewMovingCorners(image.width, image.height, placement.transform).map(p => nativeToViewport(p, viewport));
      const active = placement.sourceId === selected;
      ctx.strokeStyle = active ? "#55baff" : "rgba(255,255,255,.55)";
      ctx.lineWidth = active ? 2.5 : 1;
      ctx.beginPath();
      corners.forEach(p => ctx.lineTo(p.x, p.y));
      ctx.closePath();
      ctx.stroke();
      const label = options.labels.get(placement.sourceId) ?? "";
      const { x, y } = corners[0];
      ctx.fillStyle = active ? "#0667ae" : "rgba(15,15,20,.78)";
      ctx.fillRect(x + 3, y + 3, Math.min(140, ctx.measureText(label).width + 10), 19);
      ctx.fillStyle = "white";
      ctx.fillText(label, x + 8, y + 17, 130);
    }
  }
  ctx.restore();
}

/** Convenience: transform of a source under the session's moving transform. */
export function previewMovingCorners(
  width: number,
  height: number,
  transform: WorkspaceTransform
): WorkspacePoint[] {
  return [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height }
  ].map((point) => applyTransform(point, transform));
}

/** Build a workspace session snapshot for save/render/stitch requests. */
export function buildWorkspaceSessionSnapshot(input: {
  sessionId: string | null;
  name: string;
  mode: WorkspaceSession["mode"];
  alignmentMode?: WorkspaceSession["alignmentMode"];
  createdAt: string | null;
  sources: WorkspaceSession["sources"];
  referenceId: string | null;
  moveId: string | null;
  transform: WorkspaceTransform;
  controlPoints: WorkspaceSession["controlPoints"];
  method: WorkspaceSession["method"];
  auto: WorkspaceAutoResult | null;
  stitch: WorkspaceStitchConfig;
  schemaVersion?: WorkspaceSession["schemaVersion"];
  registration?: WorkspaceSession["registration"];
  exportConfig?: WorkspaceSession["exportConfig"];
}): WorkspaceSession {
  const now = new Date().toISOString();
  const snapshot: WorkspaceSession = {
    id: input.sessionId ?? "",
    name: input.name.trim() || "Untitled session",
    mode: input.mode,
    createdAt: input.createdAt ?? now,
    updatedAt: now,
    sources: input.sources,
    referenceId: input.referenceId,
    moveId: input.moveId,
    transform: normalizeTransform(input.transform),
    controlPoints: input.controlPoints,
    method: input.method,
    auto: input.auto,
    stitch: input.stitch,
    history: []
  };
  if (input.schemaVersion !== undefined) snapshot.schemaVersion = input.schemaVersion;
  if (input.alignmentMode !== undefined) snapshot.alignmentMode = input.alignmentMode;
  if (input.registration !== undefined) snapshot.registration = input.registration;
  if (input.exportConfig !== undefined) snapshot.exportConfig = input.exportConfig;
  return snapshot;
}
