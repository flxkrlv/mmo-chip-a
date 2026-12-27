import { describe, expect, it } from "vitest";
import {
  WORKSPACE_MAX_OUTPUT_EDGE,
  WORKSPACE_MAX_OUTPUT_PIXELS,
  identityTransform,
  type WorkspaceAutoResult,
  type WorkspaceTransform
} from "shared/imageWorkspace";
import {
  buildWorkspaceSessionSnapshot,
  colorToHex,
  differenceColor,
  drawRegistrationPreview,
  fitTransformToReference,
  fitWorkspaceViewport,
  manualStitchItemTransform,
  nativeToViewport,
  panWorkspaceViewport,
  parsePreviewColor,
  setManualStitchItem,
  sideBySideLayout,
  stitchPreviewLayout,
  transformFromAutoResult,
  viewportToNative,
  zoomWorkspaceViewportAt
} from "./workspacePreview";
import type { WorkspaceTileDrawLayer, WorkspaceTileDrawer } from "./workspaceTiles";

describe("workspace preview viewport math", () => {
  it("fits content with uniform scale and centres it", () => {
    const viewport = fitWorkspaceViewport(1000, 500, 400, 400, 20);
    expect(viewport.scale).toBeCloseTo(0.36, 6);
    expect(viewport.offsetX).toBeCloseTo((400 - 1000 * viewport.scale) / 2, 6);
    expect(viewport.offsetY).toBeCloseTo((400 - 500 * viewport.scale) / 2, 6);
    expect(viewport.scale).toBeGreaterThan(0);
    expect(fitWorkspaceViewport(0, 0, 0, 0).scale).toBeGreaterThan(0);
  });

  it("round-trips native and viewport coordinates", () => {
    const viewport = { scale: 2.5, offsetX: 12, offsetY: -8 };
    const native = { x: 7.25, y: 19.5 };
    const view = nativeToViewport(native, viewport);
    const back = viewportToNative(view, viewport);
    expect(back.x).toBeCloseTo(native.x, 9);
    expect(back.y).toBeCloseTo(native.y, 9);
  });

  it("pans without changing scale and zooms around the anchor", () => {
    const viewport = { scale: 1, offsetX: 10, offsetY: 20 };
    const panned = panWorkspaceViewport(viewport, 5, -7);
    expect(panned).toEqual({ scale: 1, offsetX: 15, offsetY: 13 });

    const anchor = { x: 140, y: 90 };
    const before = viewportToNative(anchor, viewport);
    const zoomed = zoomWorkspaceViewportAt(
      { scale: 1, offsetX: 10, offsetY: 20 },
      anchor,
      2
    );
    expect(zoomed.scale).toBe(2);
    const after = viewportToNative(anchor, zoomed);
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);

    const clamped = zoomWorkspaceViewportAt(zoomed, anchor, 100, 0.5, 4);
    expect(clamped.scale).toBe(4);
  });
});

describe("workspace preview transform helpers", () => {
  it("fits a moving image into a reference and centres it", () => {
    const fit = fitTransformToReference(200, 100, 400, 400);
    expect(fit.scale).toBe(2);
    expect(fit.pivotX).toBe(100);
    expect(fit.pivotY).toBe(50);
    // Moving centre (100, 50) maps to the reference centre (200, 200).
    expect(fit.dx + fit.pivotX).toBeCloseTo(200, 6);
    expect(fit.dy + fit.pivotY).toBeCloseTo(200, 6);
  });

  it("builds a manual transform from an auto-registration result using its pivot", () => {
    const result: WorkspaceAutoResult = {
      method: "ncc",
      params: { pivot: { x: 40, y: 25 } },
      dx: 7,
      dy: -3,
      rotationDeg: 11.5,
      scale: 1.2,
      score: 0.94
    };
    const transform = transformFromAutoResult(result);
    expect(transform).toEqual({
      dx: 7,
      dy: -3,
      rotationDeg: 11.5,
      scale: 1.2,
      pivotX: 40,
      pivotY: 25,
      flipX: false,
      flipY: false
    });
    const noPivot = transformFromAutoResult({ ...result, params: {} });
    expect(noPivot.pivotX).toBe(0);
    expect(noPivot.pivotY).toBe(0);
  });

  it("validates stitch preview dimensions and mirrors shared limits", () => {
    expect(stitchPreviewLayout([], {})).toEqual({ ok: false, error: "no_sources" });
    expect(stitchPreviewLayout([{ id: "a", width: 10 }], {})).toEqual({
      ok: false,
      error: "missing_dimensions"
    });
    expect(stitchPreviewLayout([{ id: "a", width: 0, height: 10 }], {})).toEqual({
      ok: false,
      error: "missing_dimensions"
    });
    const row = stitchPreviewLayout(
      [
        { id: "a", width: 100, height: 50 },
        { id: "b", width: 100, height: 60 }
      ],
      { layout: "row", overlapPx: 20, featherPx: 16 }
    );
    expect(row.ok).toBe(true);
    if (row.ok) {
      expect(row.width).toBe(180);
      expect(row.height).toBe(60);
      expect(row.placements).toHaveLength(2);
    }
    const tooLarge = stitchPreviewLayout(
      [{ id: "big", width: WORKSPACE_MAX_OUTPUT_EDGE + 1, height: 10 }],
      { layout: "manual", outputMaxEdge: WORKSPACE_MAX_OUTPUT_EDGE }
    );
    expect(tooLarge).toEqual({ ok: false, error: "output_too_large" });
    expect(WORKSPACE_MAX_OUTPUT_PIXELS).toBe(160_000_000);
    expect(WORKSPACE_MAX_OUTPUT_EDGE).toBe(32_768);
  });

  it("merges manual stitch item transforms without mutating the list", () => {
    const base: WorkspaceTransform = { ...identityTransform({ x: 4, y: 4 }), dx: 10 };
    const items = setManualStitchItem(undefined, "a", base);
    expect(items).toHaveLength(1);
    const updated = setManualStitchItem(items, "a", { ...base, dx: 25 });
    expect(updated).toHaveLength(1);
    expect(items[0].transform!.dx).toBe(10);
    expect(manualStitchItemTransform(updated, "a").dx).toBe(25);
    expect(manualStitchItemTransform(updated, "missing")).toEqual(identityTransform());
  });

  it("parses/differences preview colours with safe fallbacks", () => {
    expect(parsePreviewColor("#102030")).toEqual({ r: 16, g: 32, b: 48 });
    expect(parsePreviewColor("nope")).toEqual({ r: 18, g: 18, b: 20 });
    expect(differenceColor({ r: 20, g: 10, b: 0 }, { r: 5, g: 30, b: 0 })).toEqual({ r: 15, g: 20, b: 0 });
    expect(colorToHex({ r: 255, g: 0, b: 16 })).toBe("#ff0010");
  });

  it("computes a side-by-side split layout spanning both panels", () => {
    const layout = sideBySideLayout(800, 400, 200, 100, 200, 100, fitTransformToReference(200, 100, 200, 100));
    expect(layout.splitX).toBeCloseTo(400, 6);
    expect(layout.rightWidth).toBeCloseTo(396, 6);
    expect(layout.left.scale).toBeGreaterThan(0);
    expect(layout.right.scale).toBeGreaterThan(0);
    expect(layout.rightOriginX).toBeCloseTo(404, 6);
  });

  it("builds a saveable snapshot with normalized transform and defaults", () => {
    const snapshot = buildWorkspaceSessionSnapshot({
      sessionId: "ws-abc",
      name: "  Align  ",
      mode: "registration",
      alignmentMode: "manual",
      createdAt: "2026-02-01T00:00:00.000Z",
      sources: [],
      referenceId: null,
      moveId: null,
      transform: { ...identityTransform(), dx: 5, scale: 999 },
      controlPoints: [],
      method: "manual",
      auto: null,
      stitch: {
        layout: "row",
        featherPx: 32,
        outputMaxEdge: 8192,
        background: "#121214",
        overlapPx: 0,
        items: []
      }
    });
    expect(snapshot.id).toBe("ws-abc");
    expect(snapshot.name).toBe("Align");
    expect(snapshot.createdAt).toBe("2026-02-01T00:00:00.000Z");
    expect(snapshot.transform.dx).toBe(5);
    expect(snapshot.transform.scale).toBe(20);
    expect(snapshot.alignmentMode).toBe("manual");
    expect(snapshot.history).toEqual([]);
  });

  it("omits alignmentMode from snapshots when not supplied", () => {
    const snapshot = buildWorkspaceSessionSnapshot({
      sessionId: null,
      name: "",
      mode: "registration",
      createdAt: null,
      sources: [],
      referenceId: null,
      moveId: null,
      transform: identityTransform(),
      controlPoints: [],
      method: "manual",
      auto: null,
      stitch: {
        layout: "row",
        featherPx: 32,
        outputMaxEdge: 8192,
        background: "#121214",
        overlapPx: 0,
        items: []
      }
    });
    expect(snapshot.alignmentMode).toBeUndefined();
    expect("alignmentMode" in snapshot).toBe(false);
  });
});

function makeRecordingContext(): { ctx: CanvasRenderingContext2D; drawImages: () => number } {
  const state = { drawImages: 0 };
  const noop = () => undefined;
  const fake = {
    save: noop,
    restore: noop,
    setTransform: noop,
    transform: noop,
    translate: noop,
    scale: noop,
    clearRect: noop,
    fillRect: noop,
    beginPath: noop,
    moveTo: noop,
    lineTo: noop,
    stroke: noop,
    rect: noop,
    clip: noop,
    drawImage: () => {
      state.drawImages += 1;
    },
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    imageSmoothingEnabled: true,
    imageSmoothingQuality: "high"
  };
  return { ctx: fake as unknown as CanvasRenderingContext2D, drawImages: () => state.drawImages };
}

describe("drawRegistrationPreview tile integration", () => {
  it("paints the preview and hands every layer to the tile drawer", () => {
    const layers: WorkspaceTileDrawLayer[] = [];
    const tiles: WorkspaceTileDrawer = {
      draw(_ctx, layer) {
        layers.push(layer);
        return false;
      }
    };
    const { ctx, drawImages } = makeRecordingContext();
    const transform: WorkspaceTransform = {
      ...identityTransform({ x: 50, y: 40 }),
      dx: 6,
      rotationDeg: 12,
      scale: 1.1
    };
    drawRegistrationPreview(ctx, {
      cssWidth: 800,
      cssHeight: 600,
      dpr: 2,
      viewport: { scale: 3, offsetX: -120, offsetY: -80 },
      mode: "overlay",
      blend: 0.5,
      background: "#121214",
      reference: { image: {} as CanvasImageSource, width: 1000, height: 800 },
      moving: { image: {} as CanvasImageSource, width: 600, height: 400 },
      transform,
      tiles,
      referenceId: "ref",
      movingId: "move"
    });
    // Preview fallback for both images still draws underneath.
    expect(drawImages()).toBe(2);
    expect(layers).toHaveLength(2);
    expect(layers[0].sourceId).toBe("ref");
    expect(layers[1].sourceId).toBe("move");
    expect(layers[1].transform).toEqual(transform);
    expect(layers[1].alpha).toBeCloseTo(0.5, 6);
    expect(layers[0].viewport).toEqual({ scale: 3, offsetX: -120, offsetY: -80 });
    expect(layers[0].dpr).toBe(2);
  });
});
