import type {
  CellTexts,
  CellType,
  LayerText,
  LayerTextAlign,
  LayerTextFont,
  LayerTextVAlign,
  LayerType
} from "shared";
import type { AnnotationAction } from "../api/actions";
import type { Point, Rect } from "./geometry";
import { uuid } from "./uuid";

/**
 * Pure data helpers for `CellType.texts`. Geometry / action builders live here;
 * canvas painting lives in `renderer/annotations/texts.ts` so this module stays
 * DOM-free and testable.
 */

export const TEXT_MAX_LENGTH = 512;
export const TEXT_DEFAULT_HEIGHT_UM = 10;
/** Screen height used only when `umPerPx` is absent/invalid. Never persisted. */
export const TEXT_PREVIEW_HEIGHT_PX = 14;
/** Deterministic advance estimate for hit-testing / bounds (per unit height). */
export const TEXT_GLYPH_ADVANCE = 0.6;

export const TEXT_ANGLES = [0, 90, 180, 270] as const;
export const TEXT_FONTS = [0, 1, 2, 3] as const;
export const TEXT_ALIGNS: readonly LayerTextAlign[] = ["left", "center", "right"];
export const TEXT_VALIGNS: readonly LayerTextVAlign[] = ["top", "middle", "bottom"];

export interface ResolvedLayerText {
  id: string;
  x: number;
  y: number;
  text: string;
  heightUm: number;
  angle: 0 | 90 | 180 | 270;
  mirror: boolean;
  font: LayerTextFont;
  align: LayerTextAlign;
  valign: LayerTextVAlign;
}

/** Defaults for a brand-new text placed by the Text tool. */
export function makeDefaultLayerText(x: number, y: number, id = uuid()): LayerText {
  return {
    id,
    x,
    y,
    text: "",
    heightUm: TEXT_DEFAULT_HEIGHT_UM,
    angle: 0,
    mirror: false,
    font: 0,
    align: "left",
    valign: "bottom"
  };
}

/** Apply schema defaults to a complete/partial stored record. */
export function resolveLayerText(t: LayerText): ResolvedLayerText {
  return {
    id: t.id,
    x: t.x,
    y: t.y,
    text: t.text,
    heightUm: t.heightUm ?? TEXT_DEFAULT_HEIGHT_UM,
    angle: t.angle ?? 0,
    mirror: t.mirror ?? false,
    font: t.font ?? 0,
    align: t.align ?? "left",
    valign: t.valign ?? "bottom"
  };
}

/** Printable ASCII 0x20..0x7E, 1..512 code units. Leading/trailing spaces kept. */
export function isValidTextString(text: unknown): text is string {
  if (typeof text !== "string") return false;
  if (text.length < 1 || text.length > TEXT_MAX_LENGTH) return false;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Validation message for a LayerText record, or `null` when valid. */
export function validateLayerText(value: unknown): string | null {
  if (!value || typeof value !== "object") return "Text record must be an object";
  const t = value as Record<string, unknown>;
  if (typeof t.id !== "string" || t.id.length === 0) return "Text id must be a non-empty string";
  if (!isFiniteNumber(t.x) || !isFiniteNumber(t.y)) return "Text anchor x/y must be finite numbers";
  if (!isValidTextString(t.text)) {
    return `Text must be 1..${TEXT_MAX_LENGTH} printable ASCII characters (0x20-0x7E)`;
  }
  if (!isFiniteNumber(t.heightUm) || t.heightUm <= 0) {
    return "Text height must be a finite number greater than 0";
  }
  if (t.angle !== 0 && t.angle !== 90 && t.angle !== 180 && t.angle !== 270) {
    return "Text angle must be 0, 90, 180 or 270";
  }
  if (t.mirror !== undefined && typeof t.mirror !== "boolean") return "Text mirror must be a boolean";
  if (t.font !== undefined && !(t.font === 0 || t.font === 1 || t.font === 2 || t.font === 3)) {
    return "Text font must be 0, 1, 2 or 3";
  }
  if (t.align !== undefined && !TEXT_ALIGNS.includes(t.align as LayerTextAlign)) {
    return "Text align must be left, center or right";
  }
  if (t.valign !== undefined && !TEXT_VALIGNS.includes(t.valign as LayerTextVAlign)) {
    return "Text valign must be top, middle or bottom";
  }
  return null;
}

export function isValidLayerText(value: unknown): value is LayerText {
  return validateLayerText(value) === null;
}

/** Screen height in cell-local px: `heightUm / umPerPx`, preview fallback. */
export function textHeightPx(heightUm: number, umPerPx: number | undefined): number {
  if (umPerPx !== undefined && Number.isFinite(umPerPx) && umPerPx > 0 &&
      Number.isFinite(heightUm) && heightUm > 0) {
    return heightUm / umPerPx;
  }
  return TEXT_PREVIEW_HEIGHT_PX;
}

/** Whether the physical scale is usable for real (non-preview) text sizes. */
export function hasPhysicalScale(umPerPx: number | undefined): umPerPx is number {
  return umPerPx !== undefined && Number.isFinite(umPerPx) && umPerPx > 0;
}

/**
 * Map a point in the text's unrotated, aligned local frame (anchor at 0,0,
 * screen Y-down) to cell-local coordinates. Mirror reflects the local Y axis
 * (GDSII STRANS mirror = physical X-axis reflection, which is Y-down screen
 * Y flip); rotation is physical CCW degrees, i.e. screen rotation by -angle.
 */
export function textLocalToCell(t: LayerText, lx: number, ly: number): Point {
  const r = resolveLayerText(t);
  const my = r.mirror ? -ly : ly;
  const a = (r.angle * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  return {
    x: r.x + cos * lx + sin * my,
    y: r.y - sin * lx + cos * my
  };
}

/** Deterministic AABB for hit-testing and selection, independent of fonts/DOM. */
export function textBounds(t: LayerText, heightPx?: number): Rect {
  const r = resolveLayerText(t);
  const h = heightPx !== undefined && Number.isFinite(heightPx) && heightPx > 0
    ? heightPx
    : TEXT_PREVIEW_HEIGHT_PX;
  const w = Math.max(1, r.text.length) * TEXT_GLYPH_ADVANCE * h;
  const x0 = r.align === "left" ? 0 : r.align === "center" ? -w / 2 : -w;
  const x1 = x0 + w;
  const y0 = r.valign === "top" ? 0 : r.valign === "middle" ? -h / 2 : -h;
  const y1 = y0 + h;
  const pts: Point[] = [
    textLocalToCell(t, x0, y0),
    textLocalToCell(t, x1, y0),
    textLocalToCell(t, x1, y1),
    textLocalToCell(t, x0, y1)
  ];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function textHit(t: LayerText, pt: Point, tol: number, heightPx?: number): boolean {
  const b = textBounds(t, heightPx);
  return (
    pt.x >= b.x - tol &&
    pt.x <= b.x + b.width + tol &&
    pt.y >= b.y - tol &&
    pt.y <= b.y + b.height + tol
  );
}

export function textInRect(t: LayerText, rect: Rect, heightPx?: number): boolean {
  const b = textBounds(t, heightPx);
  return b.x >= rect.x && b.y >= rect.y &&
    b.x + b.width <= rect.x + rect.width &&
    b.y + b.height <= rect.y + rect.height;
}

export function textIntersectsRect(t: LayerText, rect: Rect, heightPx?: number): boolean {
  const b = textBounds(t, heightPx);
  return b.x < rect.x + rect.width && b.x + b.width > rect.x &&
    b.y < rect.y + rect.height && b.y + b.height > rect.y;
}

export function translateText(t: LayerText, dx: number, dy: number): LayerText {
  return { ...t, x: t.x + dx, y: t.y + dy };
}

export function textsEqual(a: LayerText, b: LayerText): boolean {
  const ra = resolveLayerText(a);
  const rb = resolveLayerText(b);
  return (
    ra.id === rb.id && ra.x === rb.x && ra.y === rb.y && ra.text === rb.text &&
    ra.heightUm === rb.heightUm && ra.angle === rb.angle && ra.mirror === rb.mirror &&
    ra.font === rb.font && ra.align === rb.align && ra.valign === rb.valign
  );
}

/** Valid records for one layer, skipping malformed entries and duplicate ids. */
export function validTextsForLayer(cellType: CellType, layer: LayerType): LayerText[] {
  const list = cellType.texts?.[layer];
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: LayerText[] = [];
  for (const t of list) {
    if (!isValidLayerText(t)) continue;
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    out.push(t);
  }
  return out;
}

/** Id of every text present anywhere in the cell type (valid or not). */
export function collectTextIds(cellType: CellType): Set<string> {
  const ids = new Set<string>();
  for (const list of Object.values(cellType.texts ?? {})) {
    if (!Array.isArray(list)) continue;
    for (const t of list) {
      if (t && typeof t.id === "string") ids.add(t.id);
    }
  }
  return ids;
}

export function findText(
  cellType: CellType,
  layer: LayerType,
  id: string
): LayerText | undefined {
  const list = cellType.texts?.[layer];
  return Array.isArray(list) ? list.find((t) => t && t.id === id) : undefined;
}

function withTextLayer(
  texts: CellTexts | undefined,
  layer: LayerType,
  mutate: (list: LayerText[]) => LayerText[]
): CellTexts | undefined {
  const cur = Array.isArray(texts?.[layer]) ? texts![layer]! : [];
  const next = mutate(cur);
  const out: CellTexts = { ...(texts ?? {}) };
  if (next.length === 0) delete out[layer];
  else out[layer] = next;
  return Object.keys(out).length === 0 ? undefined : out;
}

function cellWithTexts(cellType: CellType, texts: CellTexts | undefined): CellType {
  const next: CellType = { ...cellType };
  if (texts === undefined) delete next.texts;
  else next.texts = texts;
  return next;
}

function upsertAction(cellType: CellType, next: CellType): AnnotationAction {
  return { kind: "upsertCellType", cellType: next, prevCellType: cellType };
}

/** Insert or replace a text (by id) on `layer`. Invalid input, duplicate id on
 *  another layer, or a no-op record returns null. */
export function buildUpsertTextAction(
  cellType: CellType,
  layer: LayerType,
  text: LayerText
): AnnotationAction | null {
  if (validateLayerText(text) !== null) return null;
  if (!layer || typeof layer !== "string") return null;
  for (const [otherLayer, list] of Object.entries(cellType.texts ?? {})) {
    if (!Array.isArray(list)) continue;
    for (const existing of list) {
      if (existing && existing.id === text.id) {
        if (otherLayer !== layer) return null;
        if (textsEqual(existing, text)) return null;
      }
    }
  }
  const texts = withTextLayer(cellType.texts, layer, (cur) => {
    const i = cur.findIndex((t) => t.id === text.id);
    if (i < 0) return [...cur, text];
    const copy = cur.slice();
    copy[i] = text;
    return copy;
  });
  return upsertAction(cellType, cellWithTexts(cellType, texts));
}

/** Remove text records by layer+id in one undo step. Null when nothing matched. */
export function buildRemoveTextsAction(
  cellType: CellType,
  removals: ReadonlyArray<{ layer: LayerType; id: string }>
): AnnotationAction | null {
  if (removals.length === 0) return null;
  const byLayer = new Map<LayerType, Set<string>>();
  for (const r of removals) {
    let set = byLayer.get(r.layer);
    if (!set) {
      set = new Set();
      byLayer.set(r.layer, set);
    }
    set.add(r.id);
  }
  let texts = cellType.texts;
  let touched = false;
  for (const [layer, ids] of byLayer) {
    const cur = texts?.[layer];
    if (!Array.isArray(cur) || !cur.some((t) => t && ids.has(t.id))) continue;
    touched = true;
    texts = withTextLayer(texts, layer, (list) => list.filter((t) => !ids.has(t.id)));
  }
  if (!touched) return null;
  return upsertAction(cellType, cellWithTexts(cellType, texts));
}

/** Replace existing texts (matched by layer + id) in one undo step. */
export function buildReplaceTextsAction(
  cellType: CellType,
  replacements: ReadonlyArray<{ layer: LayerType; text: LayerText }>
): AnnotationAction | null {
  if (replacements.length === 0) return null;
  const byLayer = new Map<LayerType, Map<string, LayerText>>();
  for (const r of replacements) {
    if (validateLayerText(r.text) !== null) return null;
    let map = byLayer.get(r.layer);
    if (!map) {
      map = new Map();
      byLayer.set(r.layer, map);
    }
    map.set(r.text.id, r.text);
  }
  let texts = cellType.texts;
  let touched = false;
  for (const [layer, next] of byLayer) {
    const cur = texts?.[layer];
    if (!Array.isArray(cur)) continue;
    if (!cur.some((t) => t && next.has(t.id))) continue;
    let layerChanged = false;
    const updated = withTextLayer(texts, layer, (list) =>
      list.map((t) => {
        const r = next.get(t.id);
        if (!r) return t;
        if (textsEqual(t, r)) return t;
        layerChanged = true;
        return r;
      })
    );
    if (layerChanged) {
      touched = true;
      texts = updated;
    }
  }
  if (!touched) return null;
  return upsertAction(cellType, cellWithTexts(cellType, texts));
}

/** Append copies of `texts` onto `layer` with fresh unique ids. Returns the
 *  single upsert action + the inserted ids; null for empty/invalid input. */
export function buildInsertTextsAction(
  cellType: CellType,
  layer: LayerType,
  texts: ReadonlyArray<LayerText>
): { action: AnnotationAction; insertedIds: string[] } | null {
  if (texts.length === 0) return null;
  const existingIds = collectTextIds(cellType);
  const fresh: LayerText[] = [];
  for (const t of texts) {
    if (validateLayerText(t) !== null) return null;
    let id = uuid();
    while (existingIds.has(id)) id = uuid();
    existingIds.add(id);
    fresh.push({ ...t, id });
  }
  const nextTexts = withTextLayer(cellType.texts, layer, (cur) => [...cur, ...fresh]);
  return {
    action: upsertAction(cellType, cellWithTexts(cellType, nextTexts)),
    insertedIds: fresh.map((t) => t.id)
  };
}

/** Move a group of texts by `(dx, dy)` in one undo step. Null on no-op. */
export function buildMoveTextsAction(
  cellType: CellType,
  items: ReadonlyArray<{ layer: LayerType; text: LayerText }>,
  dx: number,
  dy: number
): AnnotationAction | null {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return null;
  const replacements = items.map((i) => ({ layer: i.layer, text: translateText(i.text, dx, dy) }));
  return buildReplaceTextsAction(cellType, replacements);
}
