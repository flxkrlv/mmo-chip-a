import type { CellTexts, LayerText, LayerTextFont, LayerType } from "shared";
import { hasPhysicalScale, isValidLayerText, resolveLayerText, textBounds, textHeightPx } from "../../lib/cellTexts";
import { COLOR_LAYER } from "./style";
import type { TileBounds } from "../types";
import { getWorkspaceTheme } from "../../lib/workspaceTheme";

/** Canvas font families for the four GDSII font numbers. This is a display
 *  approximation only: the stored record carries the font number, never the
 *  renderer's family. */
const FONT_FAMILY: Record<LayerTextFont, string> = {
  0: "ui-monospace, SFMono-Regular, Menlo, monospace",
  1: "Georgia, 'Times New Roman', serif",
  2: "system-ui, -apple-system, 'Segoe UI', sans-serif",
  3: "'Comic Sans MS', 'Segoe Print', cursive"
};

export interface DrawTextOptions {
  /** Screen height in cell-local units. Defaults to `heightUm / umPerPx`
   *  when `umPerPx` is supplied, otherwise the preview height. */
  heightPx?: number;
  /** Override fill colour (e.g. layer colour injected by a caller). */
  color?: string;
  /** Draw a thin dark outline behind the glyphs so labels read over imagery. */
  outline?: boolean;
}

export function fontForText(t: LayerText): string {
  const r = resolveLayerText(t);
  return FONT_FAMILY[r.font] ?? FONT_FAMILY[0];
}

/** Height in cell-local px for a text at a given physical scale. */
export function textHeightFor(t: LayerText, umPerPx: number | undefined): number {
  return textHeightPx(resolveLayerText(t).heightUm, umPerPx);
}

/** Paint one text in cell-local coordinates. The caller owns the base canvas
 *  transform; this helper saves/restores its own transform. */
export function drawText(
  ctx: CanvasRenderingContext2D,
  layer: LayerType,
  t: LayerText,
  bounds: TileBounds,
  options: DrawTextOptions = {}
): void {
  const r = resolveLayerText(t);
  const h = options.heightPx && options.heightPx > 0
    ? options.heightPx
    : textHeightFor(t, undefined);
  if (!(h > 0) || !Number.isFinite(h)) return;
  const color = options.color ?? COLOR_LAYER[layer] ?? "#ffffff";
  ctx.save();
  ctx.translate(r.x, r.y);
  ctx.rotate((-r.angle * Math.PI) / 180);
  if (r.mirror) ctx.scale(1, -1);
  ctx.font = `${r.font === 0 ? 500 : 400} ${h}px ${fontForText(t)}`;
  ctx.textAlign = r.align;
  ctx.textBaseline = r.valign;
  if (options.outline !== false) {
    ctx.lineJoin = "round";
    ctx.lineWidth = Math.max(1 / bounds.zoom, h * 0.08);
    ctx.strokeStyle = getWorkspaceTheme().dataLabelStroke;
    ctx.strokeText(r.text, 0, 0);
  }
  ctx.fillStyle = color;
  ctx.fillText(r.text, 0, 0);
  ctx.restore();
}

/** Stroke the deterministic text box (used for hover / selection halos). */
export function strokeTextBounds(
  ctx: CanvasRenderingContext2D,
  t: LayerText,
  heightPx: number
): void {
  const b = textBounds(t, heightPx);
  ctx.strokeRect(b.x, b.y, b.width, b.height);
}

export interface DrawCellTextsOptions {
  isHidden?: (layer: LayerType) => boolean;
  /** Physical micrometres per source pixel; absent => preview height. */
  umPerPx?: () => number | undefined;
  /** Per-text hook like `DrawCellLayersOptions.replaceShape`. Return null to
   *  skip. */
  replaceText?: (layer: LayerType, text: LayerText) => LayerText | null;
  outline?: boolean;
}

/** Paint every valid text in `texts` in stable layer order. Invalid records
 *  are skipped (the renderer fails soft; GDS export fails closed). */
export function drawCellTexts(
  ctx: CanvasRenderingContext2D,
  texts: CellTexts | undefined,
  bounds: TileBounds,
  options: DrawCellTextsOptions = {}
): void {
  if (!texts) return;
  const umPerPx = options.umPerPx?.();
  const layers = Object.keys(texts) as LayerType[];
  for (const layer of layers) {
    if (options.isHidden?.(layer)) continue;
    const list = texts[layer];
    if (!Array.isArray(list)) continue;
    for (const t of list) {
      if (!isValidLayerText(t)) continue;
      const out = options.replaceText ? options.replaceText(layer, t) : t;
      if (!out) continue;
      const h = hasPhysicalScale(umPerPx)
        ? textHeightFor(out, umPerPx)
        : textHeightFor(out, undefined);
      drawText(ctx, layer, out, bounds, { heightPx: h, outline: options.outline });
    }
  }
}
