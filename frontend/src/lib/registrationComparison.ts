/**
 * Comparison preview rendering for advanced registration (Gate 3).
 *
 * Display-only modes: overlay, difference, side-by-side, checkerboard
 * (adjustable native cell size), swipe, blink/hold and before/after, plus
 * grayscale/invert display adjustments. Reference and registered moving
 * layers share one reference-frame viewport; side-by-side fits each layer
 * independently into its panel. All geometry is derived from native
 * coordinates through the viewport transform.
 */
import type { WorkspaceComparisonMode, WorkspacePoint } from "shared/imageWorkspace";
import type { RgbaBuffer } from "shared/registration";
import {
  fitWorkspaceViewport,
  nativeToViewport,
  parsePreviewColor,
  viewportToNative,
  type DrawablePreviewImage,
  type WorkspaceViewport
} from "./workspacePreview";
import type { WorkspaceTileDrawer } from "./workspaceTiles";

export interface ComparisonLayer extends DrawablePreviewImage {
  /** Session source id used to look up tile streams. */
  sourceId?: string | null;
  /** Optional similarity transform from native moving space to reference space. */
  transform?: import("shared/imageWorkspace").WorkspaceTransform | null;
  tiles?: WorkspaceTileDrawer | null;
}

export interface DisplayAdjustments {
  grayscale: boolean;
  invert: boolean;
}

export interface ComparisonPaneLayout {
  left: WorkspaceViewport;
  right: WorkspaceViewport;
  splitX: number;
  gap: number;
}

/** Fit reference and moving content independently into two equal panels. */
export function comparisonPaneLayout(
  cssWidth: number,
  cssHeight: number,
  contentWidth: number,
  contentHeight: number,
  gap = 8,
  padding = 16
): ComparisonPaneLayout {
  const width = Math.max(2, cssWidth);
  const height = Math.max(1, cssHeight);
  const panelWidth = Math.max(1, (width - gap) / 2);
  const left = fitWorkspaceViewport(contentWidth, contentHeight, panelWidth, height, padding);
  const rightLocal = fitWorkspaceViewport(contentWidth, contentHeight, panelWidth, height, padding);
  const right: WorkspaceViewport = {
    scale: rightLocal.scale,
    offsetX: panelWidth + gap + rightLocal.offsetX,
    offsetY: rightLocal.offsetY
  };
  return { left, right, splitX: panelWidth + gap / 2, gap };
}

/** Screen X coordinate of the swipe divider for a normalized 0..1 position. */
export function swipeSplitX(cssWidth: number, position: number): number {
  const width = Number.isFinite(cssWidth) ? Math.max(0, cssWidth) : 0;
  const p = Number.isFinite(position) ? Math.max(0, Math.min(1, position)) : 0.5;
  return width * p;
}

/**
 * Resolve which frame blink mode shows. `hold` forces a side while a key is
 * pressed; otherwise the frame alternates every `intervalMs`.
 */
export function blinkShowAfter(
  timestampMs: number,
  intervalMs: number,
  hold: "before" | "after" | null = null
): boolean {
  if (hold === "after") return true;
  if (hold === "before") return false;
  const interval = Number.isFinite(intervalMs) ? Math.max(50, intervalMs) : 700;
  const t = Number.isFinite(timestampMs) ? timestampMs : 0;
  return Math.floor(t / interval) % 2 === 0;
}

export interface CheckerRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const MAX_CHECKER_CELLS_PER_AXIS = 128;

/**
 * Screen-space rectangles of the checker cells where the moving layer shows
 * (odd native checker parity). Cells are aligned to the native origin and
 * clipped to the canvas; cell size grows only when the grid would otherwise
 * exceed `MAX_CHECKER_CELLS_PER_AXIS` on an axis.
 */
export function checkerMaskRects(
  cssWidth: number,
  cssHeight: number,
  viewport: WorkspaceViewport,
  cellSize: number
): CheckerRect[] {
  const cw = Math.max(0, cssWidth);
  const ch = Math.max(0, cssHeight);
  if (!(cw > 0) || !(ch > 0)) return [];
  const scale = Number.isFinite(viewport.scale) && viewport.scale > 0 ? viewport.scale : 1;
  const requestedCell = Math.max(
    1,
    Math.round(Number.isFinite(cellSize) && cellSize > 0 ? cellSize : 32)
  );
  const tl = viewportToNative({ x: 0, y: 0 }, viewport);
  const br = viewportToNative({ x: cw, y: ch }, viewport);
  const minNativeX = Math.min(tl.x, br.x);
  const maxNativeX = Math.max(tl.x, br.x);
  const minNativeY = Math.min(tl.y, br.y);
  const maxNativeY = Math.max(tl.y, br.y);
  const spanX = Math.max(1e-6, maxNativeX - minNativeX);
  const spanY = Math.max(1e-6, maxNativeY - minNativeY);
  const cell = Math.max(
    requestedCell,
    Math.ceil(spanX / MAX_CHECKER_CELLS_PER_AXIS),
    Math.ceil(spanY / MAX_CHECKER_CELLS_PER_AXIS)
  );
  const ix0 = Math.floor(minNativeX / cell);
  const ix1 = Math.floor(maxNativeX / cell);
  const iy0 = Math.floor(minNativeY / cell);
  const iy1 = Math.floor(maxNativeY / cell);
  const rects: CheckerRect[] = [];
  for (let iy = iy0; iy <= iy1; iy++) {
    for (let ix = ix0; ix <= ix1; ix++) {
      if (((ix + iy) & 1) === 0) continue;
      const x0 = viewport.offsetX + ix * cell * scale;
      const y0 = viewport.offsetY + iy * cell * scale;
      const x1 = x0 + cell * scale;
      const y1 = y0 + cell * scale;
      const cx0 = Math.max(0, x0);
      const cy0 = Math.max(0, y0);
      const cx1 = Math.min(cw, x1);
      const cy1 = Math.min(ch, y1);
      if (cx1 > cx0 + 1e-9 && cy1 > cy0 + 1e-9) {
        rects.push({ x: cx0, y: cy0, width: cx1 - cx0, height: cy1 - cy0 });
      }
    }
  }
  return rects;
}

function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(255, Math.round(value)));
}

/** Apply display-only grayscale then invert to one straight-alpha pixel. */
export function adjustDisplayPixel(
  r: number,
  g: number,
  b: number,
  a: number,
  adjustments: DisplayAdjustments
): [number, number, number, number] {
  let rr = clampByte(r);
  let gg = clampByte(g);
  let bb = clampByte(b);
  const aa = clampByte(a);
  if (adjustments.grayscale) {
    const luma = Math.round(0.299 * rr + 0.587 * gg + 0.114 * bb);
    rr = luma;
    gg = luma;
    bb = luma;
  }
  if (adjustments.invert) {
    rr = 255 - rr;
    gg = 255 - gg;
    bb = 255 - bb;
  }
  return [rr, gg, bb, aa];
}

/** Apply display-only grayscale/invert to a whole RGBA buffer (returns a copy). */
export function applyDisplayAdjustments(buffer: RgbaBuffer, adjustments: DisplayAdjustments): RgbaBuffer {
  const data = new Uint8Array(buffer.data.byteLength);
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b, a] = adjustDisplayPixel(
      buffer.data[i],
      buffer.data[i + 1],
      buffer.data[i + 2],
      buffer.data[i + 3],
      adjustments
    );
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = a;
  }
  return { width: buffer.width, height: buffer.height, data };
}

export function displayFilterString(adjustments: DisplayAdjustments): string {
  const parts: string[] = [];
  if (adjustments.grayscale) parts.push("grayscale(1)");
  if (adjustments.invert) parts.push("invert(1)");
  return parts.join(" ");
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
  alpha: number;
  operation?: CanvasRenderingContext2D["globalCompositeOperation"];
  clip?: ClipRect;
  filter: string;
}

let comparisonScratch: HTMLCanvasElement | null = null;

function scratchContext(
  pixelWidth: number,
  pixelHeight: number
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === "undefined") return null;
  if (!comparisonScratch) comparisonScratch = document.createElement("canvas");
  if (comparisonScratch.width !== pixelWidth) comparisonScratch.width = pixelWidth;
  if (comparisonScratch.height !== pixelHeight) comparisonScratch.height = pixelHeight;
  const ctx = comparisonScratch.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.filter = "none";
  ctx.clearRect(0, 0, pixelWidth, pixelHeight);
  return { canvas: comparisonScratch, ctx };
}

function paintLayerDirect(
  ctx: CanvasRenderingContext2D,
  layer: ComparisonLayer,
  options: PaintLayerOptions
): void {
  const { viewport, dpr, cssWidth, cssHeight, clip, filter } = options;
  const width = layer.width;
  const height = layer.height;
  if (!(width > 0) || !(height > 0)) return;
  ctx.save();
  if (clip) {
    ctx.beginPath();
    ctx.rect(clip.x, clip.y, clip.width, clip.height);
    ctx.clip();
  }
  if (filter) ctx.filter = filter;
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (layer.transform) {
    const m = layerTransformMatrix(layer.transform);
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
  ctx.globalAlpha = options.alpha;
  ctx.globalCompositeOperation = options.operation ?? "source-over";
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(layer.image, 0, 0, width, height);
  ctx.restore();
  if (layer.tiles && layer.sourceId) {
    layer.tiles.draw(ctx, {
      sourceId: layer.sourceId,
      width,
      height,
      cssWidth,
      cssHeight,
      dpr,
      viewport,
      transform: layer.transform ?? null,
      alpha: options.alpha,
      operation: options.operation ?? "source-over",
      clip
    });
  }
  ctx.restore();
}

// Local copy of the similarity matrix to avoid another import cycle.
function layerTransformMatrix(transform: import("shared/imageWorkspace").WorkspaceTransform): {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
} {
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

function compositeLayer(
  ctx: CanvasRenderingContext2D,
  layer: ComparisonLayer | null,
  options: PaintLayerOptions
): void {
  if (!layer) return;
  const alpha = Math.max(0, Math.min(1, options.alpha));
  const operation = options.operation ?? "source-over";
  const needsScratch = alpha < 1 - 1e-6 || operation !== "source-over";
  if (!needsScratch) {
    paintLayerDirect(ctx, layer, { ...options, alpha: 1 });
    return;
  }
  const pixelWidth = Math.max(1, Math.round(options.cssWidth * options.dpr));
  const pixelHeight = Math.max(1, Math.round(options.cssHeight * options.dpr));
  const scratch = scratchContext(pixelWidth, pixelHeight);
  if (!scratch) {
    // Headless/test fallback: apply alpha and composite operation directly.
    paintLayerDirect(ctx, layer, { ...options, alpha, operation });
    return;
  }
  paintLayerDirect(scratch.ctx, layer, { ...options, alpha: 1, clip: undefined, filter: "none" });
  ctx.save();
  ctx.setTransform(options.dpr, 0, 0, options.dpr, 0, 0);
  if (options.filter) ctx.filter = options.filter;
  ctx.globalAlpha = alpha;
  ctx.globalCompositeOperation = operation;
  ctx.drawImage(scratch.canvas, 0, 0, options.cssWidth, options.cssHeight);
  ctx.restore();
}

export interface RegistrationComparisonDrawOptions {
  cssWidth: number;
  cssHeight: number;
  dpr: number;
  viewport: WorkspaceViewport;
  mode: WorkspaceComparisonMode;
  blend: number;
  checkerSize: number;
  swipePosition: number;
  /** Resolved blink phase; true shows the registered moving layer. */
  blinkShowAfter: boolean;
  background: string;
  reference: ComparisonLayer | null;
  /** Registered moving layer, positioned in reference-frame coordinates. */
  moving: ComparisonLayer | null;
  /** Pre-registration layer for before/after (falls back to reference). */
  before?: ComparisonLayer | null;
  contentWidth: number;
  contentHeight: number;
  grayscale: boolean;
  invert: boolean;
}

export interface ComparisonFrameMetrics {
  mode: WorkspaceComparisonMode;
  dividerX: number | null;
  checkerCell: number;
}

/** Convenience: screen divider position for modes that split the viewport. */
export function comparisonFrameMetrics(
  mode: WorkspaceComparisonMode,
  cssWidth: number,
  swipePosition: number,
  checkerSize: number
): ComparisonFrameMetrics {
  return {
    mode,
    dividerX:
      mode === "swipe" || mode === "beforeAfter"
        ? swipeSplitX(cssWidth, swipePosition)
        : null,
    checkerCell: checkerSize
  };
}

/** Draw the comparison preview for the active display mode. */
export function drawRegistrationComparison(
  ctx: CanvasRenderingContext2D,
  options: RegistrationComparisonDrawOptions
): void {
  const {
    cssWidth,
    cssHeight,
    dpr,
    viewport,
    mode,
    background,
    reference,
    moving
  } = options;
  const blend = Math.max(0, Math.min(1, options.blend));
  const filter = displayFilterString({ grayscale: options.grayscale, invert: options.invert });
  const fullClip: ClipRect = { x: 0, y: 0, width: cssWidth, height: cssHeight };

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssWidth, cssHeight);
  const bg = parsePreviewColor(background);
  ctx.fillStyle = `rgb(${bg.r}, ${bg.g}, ${bg.b})`;
  ctx.fillRect(0, 0, cssWidth, cssHeight);

  const paint = (
    layer: ComparisonLayer | null,
    opts: Partial<PaintLayerOptions> & { viewport?: WorkspaceViewport } = {}
  ): void => {
    compositeLayer(ctx, layer, {
      cssWidth,
      cssHeight,
      dpr,
      viewport: opts.viewport ?? viewport,
      alpha: opts.alpha ?? 1,
      operation: opts.operation,
      clip: opts.clip,
      filter
    });
  };

  if (mode === "sideBySide") {
    const layout = comparisonPaneLayout(
      cssWidth,
      cssHeight,
      Math.max(1, options.contentWidth),
      Math.max(1, options.contentHeight)
    );
    const gap = layout.gap;
    paint(reference, {
      viewport: layout.left,
      clip: { x: 0, y: 0, width: Math.max(0, layout.splitX - gap / 2), height: cssHeight }
    });
    paint(moving, {
      viewport: layout.right,
      clip: { x: layout.splitX + gap / 2, y: 0, width: Math.max(0, cssWidth - layout.splitX - gap / 2), height: cssHeight }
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

  if (mode === "difference") {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, cssWidth, cssHeight);
    paint(reference, { clip: fullClip });
    paint(moving, { alpha: blend, operation: "difference", clip: fullClip });
    ctx.restore();
    return;
  }

  if (mode === "checkerboard") {
    paint(reference, { clip: fullClip });
    if (moving) {
      const rects = checkerMaskRects(cssWidth, cssHeight, viewport, options.checkerSize);
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.beginPath();
      for (const rect of rects) ctx.rect(rect.x, rect.y, rect.width, rect.height);
      ctx.clip();
      paint(moving, { clip: fullClip });
      ctx.restore();
    }
    ctx.restore();
    return;
  }

  if (mode === "swipe") {
    const split = swipeSplitX(cssWidth, options.swipePosition);
    paint(reference, { clip: fullClip });
    paint(moving, {
      clip: { x: split, y: 0, width: Math.max(0, cssWidth - split), height: cssHeight }
    });
    drawDivider(ctx, dpr, split, cssHeight);
    ctx.restore();
    return;
  }

  if (mode === "beforeAfter") {
    const split = swipeSplitX(cssWidth, options.swipePosition);
    paint(options.before ?? reference, {
      clip: { x: 0, y: 0, width: Math.max(0, split), height: cssHeight }
    });
    paint(moving, {
      clip: { x: split, y: 0, width: Math.max(0, cssWidth - split), height: cssHeight }
    });
    drawDivider(ctx, dpr, split, cssHeight);
    ctx.restore();
    return;
  }

  if (mode === "blink") {
    if (options.blinkShowAfter) paint(moving, { clip: fullClip });
    else paint(reference, { clip: fullClip });
    ctx.restore();
    return;
  }

  // overlay (default)
  paint(reference, { clip: fullClip });
  paint(moving, { alpha: blend, clip: fullClip });
  ctx.restore();
}

function drawDivider(
  ctx: CanvasRenderingContext2D,
  dpr: number,
  split: number,
  cssHeight: number
): void {
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.strokeStyle = "rgba(255,255,255,0.75)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(split, 0);
  ctx.lineTo(split, cssHeight);
  ctx.stroke();
  ctx.restore();
}

/** Convert a screen point to reference native coordinates (shared helper). */
export function screenToReference(point: WorkspacePoint, viewport: WorkspaceViewport): WorkspacePoint {
  return viewportToNative(point, viewport);
}

/** Convert reference native coordinates to a screen point (shared helper). */
export function referenceToScreen(point: WorkspacePoint, viewport: WorkspaceViewport): WorkspacePoint {
  return nativeToViewport(point, viewport);
}
