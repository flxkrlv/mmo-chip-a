import { describe, expect, it } from "vitest";
import type { WorkspaceComparisonMode } from "shared/imageWorkspace";
import {
  adjustDisplayPixel,
  applyDisplayAdjustments,
  blinkShowAfter,
  checkerMaskRects,
  comparisonPaneLayout,
  displayFilterString,
  drawRegistrationComparison,
  swipeSplitX,
  type ComparisonLayer,
  type RegistrationComparisonDrawOptions
} from "./registrationComparison";
import type { WorkspaceTileDrawLayer, WorkspaceTileDrawer } from "./workspaceTiles";

interface DrawRecord {
  image: unknown;
  alpha: number;
  op: string;
  filter: string;
  rects: Array<[number, number, number, number]>;
}

function makeRecordingContext(): {
  ctx: CanvasRenderingContext2D;
  state: {
    draws: DrawRecord[];
    rects: Array<[number, number, number, number]>;
    clips: number;
    fillRects: number;
    lines: number;
    strokes: number;
    currentRects: Array<[number, number, number, number]>;
  };
} {
  const stack: Array<{ alpha: number; op: string; filter: string }> = [];
  let cur = { alpha: 1, op: "source-over", filter: "none" };
  const state = {
    draws: [] as DrawRecord[],
    rects: [] as Array<[number, number, number, number]>,
    clips: 0,
    fillRects: 0,
    lines: 0,
    strokes: 0,
    currentRects: [] as Array<[number, number, number, number]>
  };
  const ctx: Record<string, unknown> = {
    get globalAlpha() {
      return cur.alpha;
    },
    set globalAlpha(value: number) {
      cur.alpha = value;
    },
    get globalCompositeOperation() {
      return cur.op;
    },
    set globalCompositeOperation(value: string) {
      cur.op = value;
    },
    get filter() {
      return cur.filter;
    },
    set filter(value: string) {
      cur.filter = value;
    },
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    imageSmoothingEnabled: true,
    imageSmoothingQuality: "high",
    save() {
      stack.push({ ...cur });
    },
    restore() {
      const saved = stack.pop();
      if (saved) cur = saved;
    },
    setTransform() {},
    transform() {},
    translate() {},
    scale() {},
    clearRect() {},
    fillRect() {
      state.fillRects += 1;
    },
    beginPath() {
      state.currentRects = [];
    },
    rect(x: number, y: number, w: number, h: number) {
      const entry: [number, number, number, number] = [x, y, w, h];
      state.rects.push(entry);
      state.currentRects.push(entry);
    },
    clip() {
      state.clips += 1;
    },
    moveTo() {},
    lineTo() {
      state.lines += 1;
    },
    stroke() {
      state.strokes += 1;
    },
    drawImage(image: unknown) {
      state.draws.push({
        image,
        alpha: cur.alpha,
        op: cur.op,
        filter: cur.filter,
        rects: state.currentRects.slice()
      });
    }
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, state };
}

const refImage = { id: "ref" } as unknown as CanvasImageSource;
const moveImage = { id: "move" } as unknown as CanvasImageSource;
const beforeImage = { id: "before" } as unknown as CanvasImageSource;

const reference: ComparisonLayer = { image: refImage, width: 100, height: 80 };
const moving: ComparisonLayer = { image: moveImage, width: 100, height: 80 };
const before: ComparisonLayer = { image: beforeImage, width: 100, height: 80 };

function drawOptions(
  mode: WorkspaceComparisonMode,
  overrides: Partial<RegistrationComparisonDrawOptions> = {}
): RegistrationComparisonDrawOptions {
  return {
    cssWidth: 800,
    cssHeight: 400,
    dpr: 2,
    viewport: { scale: 1, offsetX: 0, offsetY: 0 },
    mode,
    blend: 0.4,
    checkerSize: 32,
    swipePosition: 0.25,
    blinkShowAfter: true,
    background: "#121214",
    reference,
    moving,
    before,
    contentWidth: 100,
    contentHeight: 80,
    grayscale: false,
    invert: false,
    ...overrides
  };
}

describe("comparison pure helpers", () => {
  it("clamps swipe splits and resolves blink phases with optional hold", () => {
    expect(swipeSplitX(800, 0.25)).toBe(200);
    expect(swipeSplitX(800, 2)).toBe(800);
    expect(swipeSplitX(800, -1)).toBe(0);
    expect(swipeSplitX(800, Number.NaN)).toBe(400);

    expect(blinkShowAfter(0, 700)).toBe(true);
    expect(blinkShowAfter(699, 700)).toBe(true);
    expect(blinkShowAfter(700, 700)).toBe(false);
    expect(blinkShowAfter(1399, 700)).toBe(false);
    expect(blinkShowAfter(1400, 700)).toBe(true);
    expect(blinkShowAfter(0, 700, "before")).toBe(false);
    expect(blinkShowAfter(700, 700, "after")).toBe(true);
    expect(blinkShowAfter(Number.NaN, 10)).toBe(true);
  });

  it("fits both side-by-side panes independently", () => {
    const layout = comparisonPaneLayout(800, 400, 200, 100, 8, 16);
    expect(layout.splitX).toBe(400);
    expect(layout.left.offsetX).toBeCloseTo(16, 6);
    expect(layout.left.scale).toBeCloseTo(364 / 200, 6);
    expect(layout.right.offsetX).toBeCloseTo(404 + 16, 6);
    expect(layout.right.scale).toBeCloseTo(layout.left.scale, 9);
    expect(layout.right.offsetY).toBeCloseTo(layout.left.offsetY, 9);
  });

  it("builds checker mask rects aligned to the native grid and clipped to the canvas", () => {
    const rects = checkerMaskRects(64, 64, { scale: 1, offsetX: 0, offsetY: 0 }, 32);
    // Cells inside [0,64]: moving parity cells (1,0) and (0,1).
    expect(rects).toHaveLength(2);
    for (const rect of rects) {
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(64);
      expect(rect.y + rect.height).toBeLessThanOrEqual(64);
      expect(rect.width).toBeCloseTo(32, 9);
      expect(rect.height).toBeCloseTo(32, 9);
    }
    const keys = rects.map((rect) => `${rect.x},${rect.y}`).sort();
    expect(keys).toEqual(["0,32", "32,0"]);

    // Scaled/panned viewport: every cell is aligned to native multiples.
    const viewport = { scale: 1.5, offsetX: -25, offsetY: 13 };
    const panned = checkerMaskRects(300, 200, viewport, 20);
    expect(panned.length).toBeGreaterThan(0);
    for (const rect of panned) {
      // Interior edges sit on native multiples of the cell; canvas-clipped
      // edges sit on the canvas boundary.
      for (const [edge, canvasEdge] of [
        [rect.x, 0],
        [rect.x + rect.width, 300],
        [rect.y, 0],
        [rect.y + rect.height, 200]
      ] as Array<[number, number]>) {
        if (Math.abs(edge - canvasEdge) > 1e-6) {
          const native = edge === rect.x || edge === rect.x + rect.width
            ? (edge - viewport.offsetX) / viewport.scale
            : (edge - viewport.offsetY) / viewport.scale;
          expect(Math.abs(native / 20 - Math.round(native / 20))).toBeLessThan(1e-6);
        }
      }
      expect(rect.width).toBeLessThanOrEqual(20 * viewport.scale + 1e-6);
      expect(rect.height).toBeLessThanOrEqual(20 * viewport.scale + 1e-6);
      expect(rect.width).toBeGreaterThan(0);
      expect(rect.height).toBeGreaterThan(0);
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(300 + 1e-6);
      expect(rect.y + rect.height).toBeLessThanOrEqual(200 + 1e-6);
    }

    // Extreme zoom-out/tiny cell is bounded by the per-axis cell cap.
    const huge = checkerMaskRects(1000, 1000, { scale: 0.01, offsetX: 0, offsetY: 0 }, 4);
    expect(huge.length).toBeGreaterThan(0);
    expect(huge.length).toBeLessThanOrEqual(128 * 128);
    expect(checkerMaskRects(0, 0, viewport, 32)).toEqual([]);
  });

  it("applies display-only grayscale and invert without touching alpha or source", () => {
    expect(adjustDisplayPixel(100, 150, 200, 255, { grayscale: true, invert: false })).toEqual([
      141, 141, 141, 255
    ]);
    expect(adjustDisplayPixel(100, 150, 200, 128, { grayscale: true, invert: true })).toEqual([
      114, 114, 114, 128
    ]);
    expect(adjustDisplayPixel(10, 20, 30, 40, { grayscale: false, invert: true })).toEqual([
      245, 235, 225, 40
    ]);
    expect(displayFilterString({ grayscale: true, invert: false })).toBe("grayscale(1)");
    expect(displayFilterString({ grayscale: true, invert: true })).toBe("grayscale(1) invert(1)");
    expect(displayFilterString({ grayscale: false, invert: false })).toBe("");

    const source = { width: 1, height: 1, data: new Uint8Array([10, 20, 30, 40]) };
    const adjusted = applyDisplayAdjustments(source, { grayscale: false, invert: true });
    expect(Array.from(adjusted.data)).toEqual([245, 235, 225, 40]);
    expect(Array.from(source.data)).toEqual([10, 20, 30, 40]);
  });
});

describe("drawRegistrationComparison", () => {
  it("draws overlay with reference and blended moving layer", () => {
    const { ctx, state } = makeRecordingContext();
    drawRegistrationComparison(ctx, drawOptions("overlay"));
    expect(state.fillRects).toBe(1);
    expect(state.draws).toHaveLength(2);
    expect(state.draws[0].image).toBe(refImage);
    expect(state.draws[0].alpha).toBe(1);
    expect(state.draws[1].image).toBe(moveImage);
    expect(state.draws[1].alpha).toBeCloseTo(0.4, 6);
    expect(state.draws[1].op).toBe("source-over");
  });

  it("draws difference with black background and difference compositing", () => {
    const { ctx, state } = makeRecordingContext();
    drawRegistrationComparison(ctx, drawOptions("difference"));
    expect(state.fillRects).toBe(2);
    expect(state.draws).toHaveLength(2);
    expect(state.draws[1].op).toBe("difference");
    expect(state.draws[1].alpha).toBeCloseTo(0.4, 6);
  });

  it("draws side-by-side panes with independent clips and a divider", () => {
    const { ctx, state } = makeRecordingContext();
    drawRegistrationComparison(ctx, drawOptions("sideBySide"));
    expect(state.draws).toHaveLength(2);
    expect(state.draws[0].image).toBe(refImage);
    expect(state.draws[1].image).toBe(moveImage);
    expect(state.draws[0].rects[0]).toEqual([0, 0, 396, 400]);
    expect(state.draws[1].rects[0]).toEqual([404, 0, 396, 400]);
    expect(state.strokes).toBe(1);
    expect(state.lines).toBeGreaterThanOrEqual(1);
  });

  it("draws checkerboard with moving clipped to odd native cells", () => {
    const { ctx, state } = makeRecordingContext();
    drawRegistrationComparison(ctx, drawOptions("checkerboard", { checkerSize: 100 }));
    expect(state.draws).toHaveLength(2);
    expect(state.draws[0].image).toBe(refImage);
    expect(state.draws[1].image).toBe(moveImage);
    expect(state.clips).toBeGreaterThanOrEqual(2);
    // 800x400 viewport with 100 native cells -> odd cells are generated.
    const maskRects = checkerMaskRects(
      800,
      400,
      { scale: 1, offsetX: 0, offsetY: 0 },
      100
    );
    expect(maskRects.length).toBeGreaterThan(0);
    expect(state.rects.length).toBeGreaterThanOrEqual(maskRects.length);
  });

  it("draws swipe and before/after with clips at the divider", () => {
    const swipe = makeRecordingContext();
    drawRegistrationComparison(swipe.ctx, drawOptions("swipe", { swipePosition: 0.25 }));
    expect(swipe.state.draws).toHaveLength(2);
    expect(swipe.state.draws[0].image).toBe(refImage);
    expect(swipe.state.draws[1].image).toBe(moveImage);
    expect(swipe.state.draws[1].rects[0]).toEqual([200, 0, 600, 400]);
    expect(swipe.state.strokes).toBe(1);

    const beforeAfter = makeRecordingContext();
    drawRegistrationComparison(beforeAfter.ctx, drawOptions("beforeAfter", { swipePosition: 0.25 }));
    expect(beforeAfter.state.draws).toHaveLength(2);
    expect(beforeAfter.state.draws[0].image).toBe(beforeImage);
    expect(beforeAfter.state.draws[0].rects[0]).toEqual([0, 0, 200, 400]);
    expect(beforeAfter.state.draws[1].image).toBe(moveImage);
    expect(beforeAfter.state.draws[1].rects[0]).toEqual([200, 0, 600, 400]);

    // before/after falls back to the reference when no before layer exists.
    const fallback = makeRecordingContext();
    drawRegistrationComparison(fallback.ctx, drawOptions("beforeAfter", { before: null }));
    expect(fallback.state.draws[0].image).toBe(refImage);
  });

  it("draws only the active frame in blink mode", () => {
    const after = makeRecordingContext();
    drawRegistrationComparison(after.ctx, drawOptions("blink", { blinkShowAfter: true }));
    expect(after.state.draws).toHaveLength(1);
    expect(after.state.draws[0].image).toBe(moveImage);

    const beforeFrame = makeRecordingContext();
    drawRegistrationComparison(beforeFrame.ctx, drawOptions("blink", { blinkShowAfter: false }));
    expect(beforeFrame.state.draws).toHaveLength(1);
    expect(beforeFrame.state.draws[0].image).toBe(refImage);
  });

  it("applies grayscale and invert display filters to every layer", () => {
    const { ctx, state } = makeRecordingContext();
    drawRegistrationComparison(
      ctx,
      drawOptions("overlay", { grayscale: true, invert: true })
    );
    expect(state.draws).toHaveLength(2);
    for (const draw of state.draws) {
      expect(draw.filter).toBe("grayscale(1) invert(1)");
    }
  });

  it("handles missing layers without throwing and forwards tile layers", () => {
    const { ctx, state } = makeRecordingContext();
    drawRegistrationComparison(ctx, drawOptions("overlay", { reference: null, moving: null }));
    expect(state.draws).toHaveLength(0);

    const tileLayers: WorkspaceTileDrawLayer[] = [];
    const tiles: WorkspaceTileDrawer = {
      draw(_ctx, layer) {
        tileLayers.push(layer);
        return true;
      }
    };
    const tileCtx = makeRecordingContext();
    drawRegistrationComparison(
      tileCtx.ctx,
      drawOptions("overlay", {
        reference: { ...reference, sourceId: "ref-src", tiles },
        moving
      })
    );
    expect(tileLayers).toHaveLength(1);
    expect(tileLayers[0].sourceId).toBe("ref-src");
    expect(tileLayers[0].cssWidth).toBe(800);
    expect(tileLayers[0].dpr).toBe(2);
  });
});
