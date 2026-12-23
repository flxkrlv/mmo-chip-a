import { describe, expect, it } from "vitest";
import type { CellType, LayerText } from "shared";
import {
  TEXT_DEFAULT_HEIGHT_UM,
  TEXT_GLYPH_ADVANCE,
  TEXT_MAX_LENGTH,
  TEXT_PREVIEW_HEIGHT_PX,
  buildInsertTextsAction,
  buildMoveTextsAction,
  buildRemoveTextsAction,
  buildReplaceTextsAction,
  buildUpsertTextAction,
  collectTextIds,
  findText,
  isValidLayerText,
  isValidTextString,
  makeDefaultLayerText,
  resolveLayerText,
  textBounds,
  textHeightPx,
  textHit,
  textInRect,
  textIntersectsRect,
  textLocalToCell,
  textsEqual,
  translateText,
  validTextsForLayer,
  validateLayerText
} from "./cellTexts";

const text = (over: Partial<LayerText> = {}): LayerText => ({
  id: "t1",
  x: 10,
  y: 20,
  text: "HELLO",
  heightUm: 10,
  angle: 0,
  mirror: false,
  font: 0,
  align: "left",
  valign: "bottom",
  ...over
});

const cell = (texts?: CellType["texts"]): CellType => ({
  id: "type",
  name: "type",
  cropRect: { x: 0, y: 0, width: 100, height: 50 },
  ...(texts !== undefined ? { texts } : {})
});

describe("text records and defaults", () => {
  it("creates a new default record", () => {
    expect(makeDefaultLayerText(3, -4, "id")).toEqual({
      id: "id",
      x: 3,
      y: -4,
      text: "",
      heightUm: TEXT_DEFAULT_HEIGHT_UM,
      angle: 0,
      mirror: false,
      font: 0,
      align: "left",
      valign: "bottom"
    });
  });

  it("resolves schema defaults for optional fields", () => {
    const bare: LayerText = { id: "a", x: 0, y: 0, text: "x", heightUm: 2, angle: 90 };
    expect(resolveLayerText(bare)).toEqual({
      id: "a", x: 0, y: 0, text: "x", heightUm: 2, angle: 90,
      mirror: false, font: 0, align: "left", valign: "bottom"
    });
  });

  it("validates printable ASCII strings of 1..512 characters", () => {
    expect(isValidTextString("A")).toBe(true);
    expect(isValidTextString(" ")).toBe(true);
    expect(isValidTextString(" ~!")).toBe(true);
    expect(isValidTextString("x".repeat(TEXT_MAX_LENGTH))).toBe(true);
    expect(isValidTextString("x".repeat(TEXT_MAX_LENGTH + 1))).toBe(false);
    expect(isValidTextString("")).toBe(false);
    expect(isValidTextString("a\nb")).toBe(false);
    expect(isValidTextString("a\u001fb")).toBe(false);
    expect(isValidTextString("a\u007fb")).toBe(false);
    expect(isValidTextString("µ")).toBe(false);
    expect(isValidTextString(42)).toBe(false);
  });

  it("validates every LayerText field", () => {
    expect(validateLayerText(text())).toBeNull();
    expect(validateLayerText(text({ mirror: undefined, font: undefined, align: undefined, valign: undefined }))).toBeNull();
    expect(validateLayerText(null)).not.toBeNull();
    expect(validateLayerText(text({ id: "" }))).not.toBeNull();
    expect(validateLayerText(text({ x: NaN }))).not.toBeNull();
    expect(validateLayerText(text({ y: Infinity }))).not.toBeNull();
    expect(validateLayerText(text({ text: "" }))).not.toBeNull();
    expect(validateLayerText(text({ text: "µ" }))).not.toBeNull();
    expect(validateLayerText(text({ heightUm: 0 }))).not.toBeNull();
    expect(validateLayerText(text({ heightUm: -1 }))).not.toBeNull();
    expect(validateLayerText(text({ heightUm: Infinity }))).not.toBeNull();
    expect(validateLayerText(text({ angle: 45 as unknown as LayerText["angle"] }))).not.toBeNull();
    expect(validateLayerText(text({ mirror: "yes" as unknown as boolean }))).not.toBeNull();
    expect(validateLayerText(text({ font: 4 as unknown as LayerText["font"] }))).not.toBeNull();
    expect(validateLayerText(text({ align: "justify" as unknown as LayerText["align"] }))).not.toBeNull();
    expect(validateLayerText(text({ valign: "baseline" as unknown as LayerText["valign"] }))).not.toBeNull();
    expect(isValidLayerText(text())).toBe(true);
    expect(isValidLayerText(text({ angle: 30 as unknown as LayerText["angle"] }))).toBe(false);
  });
});

describe("physical text size and bounds", () => {
  it("uses heightUm / umPerPx and falls back to the preview height", () => {
    expect(textHeightPx(10, 0.1)).toBeCloseTo(100);
    expect(textHeightPx(2.5, 0.5)).toBeCloseTo(5);
    expect(textHeightPx(10, undefined)).toBe(TEXT_PREVIEW_HEIGHT_PX);
    expect(textHeightPx(10, 0)).toBe(TEXT_PREVIEW_HEIGHT_PX);
    expect(textHeightPx(10, NaN)).toBe(TEXT_PREVIEW_HEIGHT_PX);
    expect(textHeightPx(0, 0.1)).toBe(TEXT_PREVIEW_HEIGHT_PX);
  });

  it("maps local points through mirror then physical CCW rotation", () => {
    const t = text({ x: 100, y: 50, angle: 0, mirror: false });
    expect(textLocalToCell(t, 1, 2)).toEqual({ x: 101, y: 52 });
    expect(textLocalToCell({ ...t, mirror: true }, 1, 2)).toEqual({ x: 101, y: 48 });
    const r90 = textLocalToCell({ ...t, angle: 90 }, 1, 0);
    expect(r90.x).toBeCloseTo(100);
    expect(r90.y).toBeCloseTo(49);
    const r180 = textLocalToCell({ ...t, angle: 180 }, 1, 0);
    expect(r180.x).toBeCloseTo(99);
    expect(r180.y).toBeCloseTo(50);
    const r270 = textLocalToCell({ ...t, angle: 270 }, 1, 0);
    expect(r270.x).toBeCloseTo(100);
    expect(r270.y).toBeCloseTo(51);
  });

  it("builds alignment boxes and swaps AABB extents at 90 degrees", () => {
    const h = 10;
    const w = 5 * TEXT_GLYPH_ADVANCE * h;
    const leftBottom = textBounds(text({ align: "left", valign: "bottom" }), h);
    expect(leftBottom.x).toBeCloseTo(10);
    expect(leftBottom.y).toBeCloseTo(10);
    expect(leftBottom.width).toBeCloseTo(w);
    expect(leftBottom.height).toBeCloseTo(h);

    const centerMiddle = textBounds(text({ x: 0, y: 0, align: "center", valign: "middle" }), h);
    expect(centerMiddle.x).toBeCloseTo(-w / 2);
    expect(centerMiddle.y).toBeCloseTo(-h / 2);

    const rightTop = textBounds(text({ x: 0, y: 0, align: "right", valign: "top" }), h);
    expect(rightTop.x).toBeCloseTo(-w);
    expect(rightTop.y).toBeCloseTo(0);

    const rotated = textBounds(text({ x: 0, y: 0, angle: 90, align: "left", valign: "bottom" }), h);
    expect(rotated.width).toBeCloseTo(h);
    expect(rotated.height).toBeCloseTo(w);

    const mirrored = textBounds(text({ x: 0, y: 0, mirror: true, align: "left", valign: "bottom" }), h);
    expect(mirrored.y).toBeCloseTo(0);
  });

  it("hits, contains and intersects using the deterministic bounds", () => {
    const t = text({ x: 100, y: 100, text: "AB", align: "left", valign: "bottom" });
    const h = 20;
    const b = textBounds(t, h);
    expect(textHit(t, { x: b.x + 1, y: b.y + 1 }, 0, h)).toBe(true);
    expect(textHit(t, { x: b.x - 1, y: b.y + 1 }, 0, h)).toBe(false);
    expect(textHit(t, { x: b.x - 1, y: b.y + 1 }, 2, h)).toBe(true);
    expect(textInRect(t, { x: b.x, y: b.y, width: b.width, height: b.height }, h)).toBe(true);
    expect(textInRect(t, { x: b.x, y: b.y, width: b.width - 1, height: b.height }, h)).toBe(false);
    expect(textIntersectsRect(t, { x: b.x + b.width - 1, y: b.y, width: 5, height: 5 }, h)).toBe(true);
    expect(textIntersectsRect(t, { x: b.x + b.width, y: b.y, width: 5, height: 5 }, h)).toBe(false);
  });

  it("translates and compares with defaults applied", () => {
    const original = text({ x: 5, y: 6 });
    expect(translateText(original, -2, 3)).toEqual({ ...original, x: 3, y: 9 });
    const implicit: LayerText = { id: "t1", x: 10, y: 20, text: "HELLO", heightUm: 10, angle: 0 };
    expect(textsEqual(implicit, text())).toBe(true);
    expect(textsEqual(implicit, text({ angle: 90 }))).toBe(false);
    expect(textsEqual(implicit, text({ text: "HELL0" }))).toBe(false);
  });

  it("filters invalid and duplicate records per layer", () => {
    const c = cell({
      metal1: [text({ id: "a" }), text({ id: "a" }), text({ id: "b", angle: 30 as unknown as 0 }), text({ id: "c" })],
      polysilicon: [text({ id: "d" })]
    });
    expect(validTextsForLayer(c, "metal1").map((t) => t.id)).toEqual(["a", "c"]);
    expect(validTextsForLayer(c, "polysilicon").map((t) => t.id)).toEqual(["d"]);
    expect(validTextsForLayer(c, "diffusion")).toEqual([]);
    expect([...collectTextIds(c)].sort()).toEqual(["a", "b", "c", "d"]);
    expect(findText(c, "polysilicon", "d")?.id).toBe("d");
    expect(findText(c, "metal1", "d")).toBeUndefined();
  });
});

describe("text actions", () => {
  it("inserts and updates a text with prevCellType for undo", () => {
    const base = cell();
    const first = buildUpsertTextAction(base, "metal1", text());
    expect(first).not.toBeNull();
    if (!first || first.kind !== "upsertCellType") throw new Error("expected upsert");
    expect(first.prevCellType).toBe(base);
    expect(first.cellType.texts?.metal1).toEqual([text()]);
    expect(base.texts).toBeUndefined();

    const moved = buildUpsertTextAction(first.cellType, "metal1", text({ x: 99 }));
    if (!moved || moved.kind !== "upsertCellType") throw new Error("expected upsert");
    expect(moved.cellType.texts?.metal1).toEqual([text({ x: 99 })]);
    expect(moved.prevCellType).toBe(first.cellType);

    // Re-applying the inverse restores the previous state (undo/redo).
    expect(moved.prevCellType?.texts?.metal1).toEqual([text()]);
    expect(buildUpsertTextAction(first.cellType, "metal1", text({ x: 99 }))).not.toBeNull();
  });

  it("returns null for no-op, invalid and cross-layer duplicate-id upserts", () => {
    const base = cell({ metal1: [text()] });
    expect(buildUpsertTextAction(base, "metal1", text())).toBeNull();
    expect(buildUpsertTextAction(base, "metal1", text({ text: "" }))).toBeNull();
    expect(buildUpsertTextAction(base, "metal1", text({ heightUm: 0 }))).toBeNull();
    expect(buildUpsertTextAction(base, "metal2", text())).toBeNull();
  });

  it("drops an empty text map after removal", () => {
    const base = cell({ metal1: [text()] });
    const remove = buildRemoveTextsAction(base, [{ layer: "metal1", id: "t1" }]);
    if (!remove || remove.kind !== "upsertCellType") throw new Error("expected upsert");
    expect(remove.cellType.texts).toBeUndefined();
    expect(remove.prevCellType).toBe(base);
    expect(buildRemoveTextsAction(base, [{ layer: "metal1", id: "missing" }])).toBeNull();
    expect(buildRemoveTextsAction(base, [])).toBeNull();
  });

  it("removes texts on multiple layers in one step", () => {
    const base = cell({
      metal1: [text({ id: "a" }), text({ id: "b" })],
      metal2: [text({ id: "c" })]
    });
    const remove = buildRemoveTextsAction(base, [
      { layer: "metal1", id: "a" },
      { layer: "metal2", id: "c" }
    ]);
    if (!remove || remove.kind !== "upsertCellType") throw new Error("expected upsert");
    expect(remove.cellType.texts).toEqual({ metal1: [text({ id: "b" })] });
  });

  it("replaces existing texts and rejects invalid or no-op replacements", () => {
    const base = cell({ metal1: [text()] });
    expect(buildReplaceTextsAction(base, [])).toBeNull();
    const ok = buildReplaceTextsAction(base, [{ layer: "metal1", text: text({ x: 42 }) }]);
    if (!ok || ok.kind !== "upsertCellType") throw new Error("expected upsert");
    expect(ok.cellType.texts?.metal1?.[0].x).toBe(42);
    expect(buildReplaceTextsAction(base, [{ layer: "metal1", text: text() }])).toBeNull();
    expect(buildReplaceTextsAction(base, [{ layer: "metal1", text: text({ heightUm: -1 }) }])).toBeNull();
    expect(buildReplaceTextsAction(base, [{ layer: "metal2", text: text() }])).toBeNull();
  });

  it("inserts copies with fresh unique ids while preserving layer and parameters", () => {
    const base = cell({ metal1: [text({ id: "t1" })] });
    const inserted = buildInsertTextsAction(base, "metal2", [text(), text({ id: "t2", angle: 270, mirror: true })]);
    if (!inserted) throw new Error("expected insert");
    expect(inserted.insertedIds).toHaveLength(2);
    expect(new Set(inserted.insertedIds).size).toBe(2);
    for (const id of inserted.insertedIds) {
      expect(id).not.toBe("t1");
      expect(id).not.toBe("t2");
    }
    if (inserted.action.kind !== "upsertCellType") throw new Error("expected upsert");
    const copies = inserted.action.cellType.texts?.metal2 ?? [];
    expect(copies).toHaveLength(2);
    expect(copies.map((t) => t.id)).toEqual(inserted.insertedIds);
    expect(copies[0]).toMatchObject({ x: 10, y: 20, text: "HELLO", heightUm: 10 });
    expect(copies[1]).toMatchObject({ angle: 270, mirror: true });
    expect(inserted.action.cellType.texts?.metal1).toEqual([text({ id: "t1" })]);
    expect(buildInsertTextsAction(base, "metal1", [])).toBeNull();
    expect(buildInsertTextsAction(base, "metal1", [text({ text: "" })])).toBeNull();
  });

  it("moves a group of texts and returns null on a no-op", () => {
    const base = cell({ metal1: [text()], metal2: [text({ id: "b", x: 0, y: 0 })] });
    const move = buildMoveTextsAction(base, [
      { layer: "metal1", text: text() },
      { layer: "metal2", text: text({ id: "b", x: 0, y: 0 }) }
    ], 5, -3);
    if (!move || move.kind !== "upsertCellType") throw new Error("expected upsert");
    expect(move.cellType.texts?.metal1?.[0]).toMatchObject({ x: 15, y: 17 });
    expect(move.cellType.texts?.metal2?.[0]).toMatchObject({ x: 5, y: -3 });
    expect(buildMoveTextsAction(base, [{ layer: "metal1", text: text() }], 0, 0)).toBeNull();
    expect(buildMoveTextsAction(base, [{ layer: "metal1", text: text() }], NaN, 1)).toBeNull();
  });
});
