import { describe, expect, it } from "vitest";
import {
  WORKSPACE_DEFAULT_BACKGROUND,
  WORKSPACE_DEFAULT_FEATHER_PX,
  WORKSPACE_DEFAULT_OUTPUT_MAX_EDGE,
  WORKSPACE_MAX_OUTPUT_EDGE,
  WORKSPACE_MAX_OUTPUT_PIXELS,
  WORKSPACE_MAX_SOURCES,
  WORKSPACE_MAX_SCALE,
  applyTransform,
  computeStitchLayout,
  fitTransformFromControlPoints,
  identityTransform,
  invertTransform,
  normalizeAngle,
  normalizeStitchConfig,
  normalizeTransform,
  transformBounds,
  transformMatrix,
  type WorkspacePoint,
  type WorkspaceTransform
} from "shared/imageWorkspace";

function expectPoint(actual: WorkspacePoint, expected: WorkspacePoint, digits = 6): void {
  expect(actual.x).toBeCloseTo(expected.x, digits);
  expect(actual.y).toBeCloseTo(expected.y, digits);
}

describe("shared imageWorkspace transform math", () => {
  it("keeps the pivot fixed and matches applyTransform with transformMatrix", () => {
    const transform: WorkspaceTransform = {
      dx: 12,
      dy: -4,
      rotationDeg: 33,
      scale: 1.75,
      pivotX: 40,
      pivotY: 22,
      flipX: false,
      flipY: false
    };
    expectPoint(applyTransform({ x: 40, y: 22 }, transform), { x: 40 + 12, y: 22 - 4 });
    const matrix = transformMatrix(transform);
    const point = { x: 5, y: 9 };
    const viaApply = applyTransform(point, transform);
    const viaMatrix = {
      x: matrix.a * point.x + matrix.b * point.y + matrix.e,
      y: matrix.c * point.x + matrix.d * point.y + matrix.f
    };
    expectPoint(viaMatrix, viaApply);
  });

  it("rotates 90 degrees clockwise in screen coordinates and mirrors around the pivot", () => {
    const rotate: WorkspaceTransform = {
      ...identityTransform({ x: 10, y: 20 }),
      rotationDeg: 90,
      pivotX: 0,
      pivotY: 0
    };
    expectPoint(applyTransform({ x: 1, y: 0 }, rotate), { x: 0, y: 1 });
    const flipX: WorkspaceTransform = {
      ...identityTransform({ x: 5, y: 5 }),
      flipX: true
    };
    expectPoint(applyTransform({ x: 7, y: 5 }, flipX), { x: 3, y: 5 });
    const flipY: WorkspaceTransform = {
      ...identityTransform({ x: 5, y: 5 }),
      flipY: true
    };
    expectPoint(applyTransform({ x: 5, y: 8 }, flipY), { x: 5, y: 2 });
  });

  it("inverts rotate/scale/translate transforms back to the source point", () => {
    const transform: WorkspaceTransform = {
      dx: -18,
      dy: 7,
      rotationDeg: -42,
      scale: 2.25,
      pivotX: 30,
      pivotY: 14,
      flipX: false,
      flipY: false
    };
    const inverse = invertTransform(transform);
    const points: WorkspacePoint[] = [
      { x: 0, y: 0 },
      { x: 30, y: 14 },
      { x: 17, y: -9 },
      { x: 100, y: 60 }
    ];
    for (const point of points) {
      expectPoint(applyTransform(applyTransform(point, transform), inverse), point, 5);
    }
    // Applying the renderer convention T^-1(output) recovers the moving pixel.
    expectPoint(applyTransform(applyTransform({ x: 4, y: 8 }, transform), inverse), { x: 4, y: 8 }, 5);
  });

  it("computes axis-aligned bounds of a rotated rect", () => {
    const square: WorkspaceTransform = {
      dx: 10,
      dy: 20,
      rotationDeg: 45,
      scale: 1,
      pivotX: 0,
      pivotY: 0,
      flipX: false,
      flipY: false
    };
    const bounds = transformBounds(2, 2, square);
    const diagonal = Math.sqrt(2) * 2;
    expect(bounds.x).toBeCloseTo(10 - Math.sqrt(2), 6);
    expect(bounds.y).toBeCloseTo(20, 6);
    expect(bounds.width).toBeCloseTo(diagonal, 6);
    expect(bounds.height).toBeCloseTo(diagonal, 6);
  });

  it("normalizes transforms: clamps scale, defaults non-finite fields, keeps flip flags", () => {
    const normalized = normalizeTransform({
      dx: Number.NaN,
      scale: 99,
      rotationDeg: 12,
      flipX: true
    });
    expect(normalized.dx).toBe(0);
    expect(normalized.dy).toBe(0);
    expect(normalized.scale).toBe(WORKSPACE_MAX_SCALE);
    expect(normalized.flipX).toBe(true);
    expect(normalized.flipY).toBe(false);
    expect(normalizeTransform({ scale: 0 }).scale).toBe(1);
    expect(normalizeTransform({ scale: -5 }).scale).toBe(0.05);
  });
});

describe("shared control-point fit (moving -> reference)", () => {
  it("1 pair gives translation only with the moving pair as pivot", () => {
    const fit = fitTransformFromControlPoints([
      { move: { x: 10, y: 20 }, ref: { x: 30, y: 5 } }
    ]);
    expect(fit).not.toBeNull();
    expect(fit!.method).toBe("translation");
    expect(fit!.rms).toBe(0);
    expect(fit!.transform.dx).toBe(20);
    expect(fit!.transform.dy).toBe(-15);
    expect(fit!.transform.rotationDeg).toBe(0);
    expect(fit!.transform.scale).toBe(1);
    expect(fit!.transform.pivotX).toBe(10);
    expect(fit!.transform.pivotY).toBe(20);
    expectPoint(applyTransform({ x: 10, y: 20 }, fit!.transform), { x: 30, y: 5 });
  });

  it("2 pairs give exact similarity mapping move to ref", () => {
    const moveA = { x: 0, y: 0 };
    const moveB = { x: 10, y: 0 };
    const refA = { x: 5, y: 5 };
    const refB = { x: 5, y: 25 };
    const fit = fitTransformFromControlPoints([
      { move: moveA, ref: refA },
      { move: moveB, ref: refB }
    ]);
    expect(fit!.method).toBe("similarity");
    expect(fit!.rms).toBeLessThan(1e-6);
    expect(fit!.transform.scale).toBeCloseTo(2, 6);
    expect(fit!.transform.rotationDeg).toBeCloseTo(90, 6);
    expect(fit!.transform.pivotX).toBeCloseTo(5, 6);
    expect(fit!.transform.pivotY).toBeCloseTo(0, 6);
    expectPoint(applyTransform(moveA, fit!.transform), refA, 5);
    expectPoint(applyTransform(moveB, fit!.transform), refB, 5);
  });

  it("3+ pairs run least-squares Procrustes and report residual RMS", () => {
    const moves: WorkspacePoint[] = [
      { x: 0, y: 0 },
      { x: 12, y: 0 },
      { x: 12, y: 8 },
      { x: 0, y: 8 }
    ];
    // Anchor the truth pivot on the moving centroid (6, 4) so dx/dy and the
    // fitted pivot are directly comparable.
    const truth: WorkspaceTransform = {
      dx: 4,
      dy: -2,
      rotationDeg: 15,
      scale: 1.5,
      pivotX: 6,
      pivotY: 4,
      flipX: false,
      flipY: false
    };
    const pairs = moves.map((move) => ({ move, ref: applyTransform(move, truth) }));
    const fit = fitTransformFromControlPoints(pairs);
    expect(fit!.method).toBe("procrustes");
    expect(fit!.rms).toBeLessThan(1e-6);
    expect(fit!.transform.dx).toBeCloseTo(truth.dx, 5);
    expect(fit!.transform.dy).toBeCloseTo(truth.dy, 5);
    expect(fit!.transform.rotationDeg).toBeCloseTo(truth.rotationDeg, 5);
    expect(fit!.transform.scale).toBeCloseTo(truth.scale, 5);
    expect(fit!.transform.pivotX).toBeCloseTo(6, 5);
    expect(fit!.transform.pivotY).toBeCloseTo(4, 5);
    for (const pair of pairs) {
      expectPoint(applyTransform(pair.move, fit!.transform), pair.ref, 5);
    }
  });

  it("reports a non-zero RMS when points contain noise", () => {
    const moves = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 }
    ];
    const noise = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0.5, y: 10.25 }
    ];
    const fit = fitTransformFromControlPoints(moves.map((move, index) => ({ move, ref: noise[index] })));
    expect(fit).not.toBeNull();
    expect(fit!.rms).toBeGreaterThan(0);
    expect(fit!.rms).toBeLessThan(5);
  });

  it("returns null with no pairs and ignores non-finite pairs", () => {
    expect(fitTransformFromControlPoints([])).toBeNull();
    expect(
      fitTransformFromControlPoints([
        { move: { x: Number.NaN, y: 0 }, ref: { x: 0, y: 0 } }
      ])
    ).toBeNull();
  });
});

describe("shared stitch layout and config", () => {
  const sizes = [
    { id: "a", width: 100, height: 80 },
    { id: "b", width: 120, height: 60 },
    { id: "c", width: 90, height: 70 }
  ];

  it("normalizes missing fields and clamps integer limits", () => {
    const config = normalizeStitchConfig(undefined);
    expect(config.layout).toBe("row");
    expect(config.featherPx).toBe(WORKSPACE_DEFAULT_FEATHER_PX);
    expect(config.outputMaxEdge).toBe(WORKSPACE_MAX_OUTPUT_EDGE);
    expect(config.background).toBe(WORKSPACE_DEFAULT_BACKGROUND);
    expect(config.fullResolution).toBe(false);
    expect(config.overlapPx).toBe(0);
    expect(config.items).toEqual([]);

    const clamped = normalizeStitchConfig({
      layout: "manual",
      featherPx: 99999,
      outputMaxEdge: 1,
      background: "red",
      fullResolution: true,
      overlapPx: -10,
      items: [
        { sourceId: "a", transform: { dx: 4, scale: 100 } as WorkspaceTransform },
        { sourceId: 7 as unknown as string }
      ]
    });
    expect(clamped.layout).toBe("manual");
    expect(clamped.featherPx).toBe(1024);
    expect(clamped.outputMaxEdge).toBe(64);
    expect(clamped.background).toBe(WORKSPACE_DEFAULT_BACKGROUND);
    expect(clamped.fullResolution).toBe(true);
    expect(clamped.overlapPx).toBe(0);
    expect(clamped.items).toHaveLength(1);
    expect(clamped.items![0].transform!.scale).toBe(WORKSPACE_MAX_SCALE);
  });

  it("lays out a row with overlap, bounded feather, max height and exact width", () => {
    const result = computeStitchLayout(sizes, { layout: "row", overlapPx: 20, featherPx: 64 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // 100 + 120 + 90 - 2*20 = 270
    expect(result.width).toBe(270);
    expect(result.height).toBe(80);
    expect(result.placements.map((p) => p.transform.dx)).toEqual([0, 80, 180]);
    expect(result.placements.map((p) => p.featherAxis)).toEqual([null, "x", "x"]);
    // feather is min(featherPx, overlapPx)
    expect(result.placements.map((p) => p.featherLength)).toEqual([20, 20, 20]);
  });

  it("lays out a column with overlap on the y axis", () => {
    const result = computeStitchLayout(sizes, { layout: "col", overlapPx: 10, featherPx: 16 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // 80 + 60 + 70 - 2*10 = 190
    expect(result.height).toBe(190);
    expect(result.width).toBe(120);
    expect(result.placements.map((p) => p.transform.dy)).toEqual([0, 70, 120]);
    expect(result.placements.map((p) => p.featherAxis)).toEqual([null, "y", "y"]);
    expect(result.placements.map((p) => p.featherLength)).toEqual([10, 10, 10]);
  });

  it("manual layout shifts placements to the output origin and uses no feather ramp", () => {
    const result = computeStitchLayout(sizes, {
      layout: "manual",
      items: [
        { sourceId: "a", transform: { dx: -30, dy: 10 } as WorkspaceTransform },
        { sourceId: "b", transform: { dx: 50, dy: -20 } as WorkspaceTransform },
        { sourceId: "c", transform: { dx: 0, dy: 40 } as WorkspaceTransform }
      ]
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // bounds x: -30..170, y: -20..110 => width 200, height 130
    expect(result.width).toBe(200);
    expect(result.height).toBe(130);
    expect(result.placements.map((p) => [p.transform.dx, p.transform.dy])).toEqual([
      [0, 30],
      [80, 0],
      [30, 60]
    ]);
    expect(result.placements.every((p) => p.featherAxis === null && p.featherLength === 0)).toBe(true);
  });

  it("fails closed on invalid inputs and oversized outputs", () => {
    expect(computeStitchLayout([], {})).toEqual({ ok: false, error: "no_sources" });
    expect(
      computeStitchLayout(
        Array.from({ length: WORKSPACE_MAX_SOURCES + 1 }, (_, index) => ({ id: `s${index}`, width: 4, height: 4 })),
        {}
      )
    ).toEqual({ ok: false, error: "too_many_sources" });
    expect(computeStitchLayout([{ id: "a", width: 0, height: 10 }], {})).toEqual({
      ok: false,
      error: "invalid_source_size"
    });
    expect(computeStitchLayout(sizes, { layout: "row", overlapPx: 100 })).toEqual({
      ok: false,
      error: "invalid_overlap"
    });
    // Negative overlap clamps to zero in normalizeStitchConfig and lays out without overlap.
    const clampedOverlap = computeStitchLayout(sizes, { layout: "col", overlapPx: -1 });
    expect(clampedOverlap.ok).toBe(true);
    if (clampedOverlap.ok) {
      expect(clampedOverlap.placements.map((p) => p.transform.dy)).toEqual([0, 80, 140]);
      expect(clampedOverlap.height).toBe(210);
    }
    expect(computeStitchLayout([{ id: "big", width: 9000, height: 10 }], { outputMaxEdge: 8192 })).toEqual({
      ok: false,
      error: "output_too_large"
    });
    const clampedMax = normalizeStitchConfig({ outputMaxEdge: 1_000_000 });
    expect(clampedMax.outputMaxEdge).toBe(32_768);
  });

  it("raises workspace output limits to the stitch ceiling", () => {
    expect(WORKSPACE_MAX_OUTPUT_EDGE).toBe(32_768);
    expect(WORKSPACE_MAX_OUTPUT_PIXELS).toBe(160_000_000);
    expect(WORKSPACE_DEFAULT_OUTPUT_MAX_EDGE).toBe(32_768);
  });

  it("normalizes angles to (-180, 180]", () => {
    expect(normalizeAngle(0)).toBe(0);
    expect(normalizeAngle(180)).toBe(180);
    expect(normalizeAngle(-180)).toBe(180);
    expect(normalizeAngle(360)).toBe(0);
    expect(normalizeAngle(270)).toBe(-90);
    expect(normalizeAngle(-270)).toBe(90);
    expect(normalizeAngle(Number.NaN)).toBe(0);
  });
});
