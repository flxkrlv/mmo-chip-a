import { describe, expect, it } from "vitest";
import {
  REGISTRATION_MODEL_KINDS,
  applyRegistrationModel,
  computeRegistrationStats,
  defaultModelSpec,
  fitPointsSignature,
  fitRegistrationModel,
  invertRegistrationModel,
  isValidRegistrationModel,
  legacySimilarityFromTransform,
  normalizeModelSpec,
  renderInverseMappedBand,
  sampleDeformationGrid,
  sampleRgbaBuffer,
  sanitizeRegistrationModel,
  transformedBoundsForModel,
  type RegistrationModelPoint
} from "shared/registration";
import { identityTransform, type WorkspacePoint } from "shared/imageWorkspace";

function makePoints(transform: (p: WorkspacePoint) => WorkspacePoint, count = 12): RegistrationModelPoint[] {
  const pts: WorkspacePoint[] = [];
  for (let j = 0; j < 4 && pts.length < count; j++) {
    for (let i = 0; i < 4 && pts.length < count; i++) {
      pts.push({ x: 60 + i * 90 + (j % 2) * 13, y: 50 + j * 85 + (i % 2) * 7 });
    }
  }
  return pts.map((move, index) => ({
    id: `cp-${index}`,
    move,
    ref: transform(move),
    role: "fit"
  }));
}

const groundTruth: Record<string, (p: WorkspacePoint) => WorkspacePoint> = {
  translation: (p) => ({ x: p.x + 17.25, y: p.y - 8.5 }),
  similarity: (p) => {
    const theta = (11.5 * Math.PI) / 180;
    const s = 1.037;
    return {
      x: s * (Math.cos(theta) * p.x - Math.sin(theta) * p.y) + 40,
      y: s * (Math.sin(theta) * p.x + Math.cos(theta) * p.y) - 22
    };
  },
  affine: (p) => ({
    x: 1.02 * p.x + 0.06 * p.y + 12,
    y: -0.04 * p.x + 0.97 * p.y - 19
  }),
  homography: (p) => {
    const den = 0.00018 * p.x + 0.00011 * p.y + 1;
    return {
      x: (1.01 * p.x + 0.03 * p.y + 15) / den,
      y: (-0.02 * p.x + 0.99 * p.y - 9) / den
    };
  },
  polynomial2: (p) => ({
    x: p.x + 14 + 0.00008 * (p.x - 200) ** 2 + 0.00005 * (p.y - 180) * (p.x - 200),
    y: p.y - 9 + 0.00006 * (p.y - 180) ** 2 - 0.00004 * (p.x - 200) ** 2
  }),
  polynomial3: (p) => ({
    x: p.x + 12 + 0.00008 * (p.x - 200) ** 2 + 0.00000004 * (p.y - 180) ** 3,
    y: p.y - 8 + 0.00005 * (p.y - 180) ** 2 + 0.00000003 * (p.x - 200) ** 3
  }),
  tps: (p) => ({
    x: p.x + 18 + 0.65 * Math.sin(p.y / 70) * Math.cos(p.x / 110),
    y: p.y - 12 + 0.55 * Math.cos(p.x / 85) * Math.sin(p.y / 95)
  }),
  piecewiseAffine: (p) => ({
    x: p.x + 15 + 0.00005 * (p.x - 180) ** 2,
    y: p.y - 11 + 0.00004 * (p.y - 160) ** 2
  })
};

const minPoints: Record<string, number> = {
  translation: 2,
  similarity: 3,
  affine: 4,
  homography: 5,
  polynomial2: 8,
  polynomial3: 14,
  tps: 10,
  piecewiseAffine: 12
};

describe("advanced registration model fitting", () => {
  it("normalizes specs and rejects unknown kinds", () => {
    expect(normalizeModelSpec({ kind: "tps", tpsSmoothing: 2.5 }).kind).toBe("tps");
    expect(normalizeModelSpec({ kind: "nope" }).kind).toBe("similarity");
    expect(normalizeModelSpec({ kind: "tps", tpsSmoothing: -2 }).tpsSmoothing).toBe(0);
    expect(defaultModelSpec("affine")).toMatchObject({ kind: "affine", piecewiseClamp: true });
  });

  for (const kind of REGISTRATION_MODEL_KINDS) {
    it(`fits ${kind} and recovers ground-truth mapping`, () => {
      const tolerance: Record<string, number> = {
        polynomial2: 2e-2,
        polynomial3: 3e-2,
        tps: 1e-5,
        piecewiseAffine: 5e-1
      };
      const count = minPoints[kind];
      const noiseFree = count >= 14 ? 16 : count;
      const points = makePoints(groundTruth[kind], noiseFree);
      const fitted = fitRegistrationModel(defaultModelSpec(kind), points);
      expect(fitted.ok).toBe(true);
      if (!fitted.ok) return;
      expect(fitted.model.kind).toBe(kind);
      expect(isValidRegistrationModel(fitted.model)).toBe(true);
      const probePoints: WorkspacePoint[] = [
        { x: 80, y: 70 },
        { x: 350, y: 130 },
        { x: 210, y: 310 },
        { x: 360, y: 310 },
        { x: 140, y: 260 }
      ];
      // Global LSQ models must generalize off-landmark; local interpolants
      // (TPS/piecewise) are checked at landmarks plus inverse round trips.
      const errorAt = (p: WorkspacePoint): number => {
        const expected = groundTruth[kind](p);
        const actual = applyRegistrationModel(fitted.model, p);
        return Math.hypot(actual.x - expected.x, actual.y - expected.y);
      };
      const maxError = kind === "tps" || kind === "piecewiseAffine"
        ? Math.max(...points.map((p) => {
            const actual = applyRegistrationModel(fitted.model, p.move);
            return Math.hypot(actual.x - p.ref.x, actual.y - p.ref.y);
          }))
        : Math.max(...probePoints.map((p) => errorAt(p)));
      expect(maxError).toBeLessThan(kind === "homography" ? 1e-3 : tolerance[kind] ?? 1e-6);
      // Inverse mapping round trip (interior probes for piecewise hull).
      const roundTripProbes = kind === "piecewiseAffine"
        ? [{ x: 210, y: 170 }, { x: 140, y: 130 }, { x: 280, y: 160 }]
        : probePoints.slice(0, 3);
      for (const q of roundTripProbes) {
        const mapped = applyRegistrationModel(fitted.model, q);
        const back = invertRegistrationModel(fitted.model, mapped);
        expect(back).not.toBeNull();
        if (back) {
          expect(Math.hypot(back.x - q.x, back.y - q.y)).toBeLessThan(kind === "piecewiseAffine" ? 1e-2 : 1e-3);
        }
      }
      const stats = computeRegistrationStats(fitted.model, defaultModelSpec(kind), points);
      expect(stats.fitCountUsed).toBe(noiseFree);
      expect(stats.fitRms).toBeLessThan(kind === "piecewiseAffine" ? 2e-2 : 1e-3);
    });
  }

  it("handles mirrored similarity only when requested", () => {
    const mirrored: RegistrationModelPoint[] = [
      { move: { x: 0, y: 0 }, ref: { x: 100, y: 20 } },
      { move: { x: 100, y: 0 }, ref: { x: 100, y: 120 } },
      { move: { x: 0, y: 60 }, ref: { x: 160, y: 20 } },
      { move: { x: 90, y: 50 }, ref: { x: 150, y: 110 } }
    ];
    const withoutMirror = fitRegistrationModel({ kind: "similarity" }, mirrored);
    expect(withoutMirror.ok).toBe(true);
    if (withoutMirror.ok) {
      const stats = computeRegistrationStats(withoutMirror.model, { kind: "similarity" }, mirrored);
      expect(stats.fitRms).toBeGreaterThan(5);
    }
    const withMirror = fitRegistrationModel({ kind: "similarity", allowReflection: true }, mirrored);
    expect(withMirror.ok).toBe(true);
    if (withMirror.ok && withMirror.model.kind === "similarity") {
      expect(withMirror.model.reflection).toBe(true);
      const stats = computeRegistrationStats(withMirror.model, { kind: "similarity" }, mirrored);
      expect(stats.fitRms).toBeLessThan(1e-6);
      expect(stats.reflected).toBe(true);
    }
  });

  it("fits only fit-role points and reports validation RMSE separately", () => {
    const truth = groundTruth.affine;
    const points = makePoints(truth, 8);
    points[6] = { ...points[6], role: "check", ref: { x: points[6].ref.x + 6, y: points[6].ref.y } };
    points[7] = { ...points[7], role: "disabled", ref: { x: 0, y: 0 } };
    // recompute fit points to ensure check outlier does not perturb the fit
    const fitted = fitRegistrationModel(defaultModelSpec("affine"), points);
    expect(fitted.ok).toBe(true);
    if (!fitted.ok) return;
    const stats = computeRegistrationStats(fitted.model, defaultModelSpec("affine"), points, { pixelSizeUm: 0.5 });
    expect(stats.fitCountUsed).toBe(6);
    expect(stats.checkCountUsed).toBe(1);
    expect(stats.disabledCount).toBe(1);
    expect(stats.fitRms).toBeLessThan(1e-6);
    expect(stats.checkRms).toBeCloseTo(6, 5);
    expect(stats.checkRmsUm).toBeCloseTo(3, 5);
    expect(stats.rmseUm).toBeCloseTo(stats.rmse * 0.5, 6);
    expect(stats.residuals).toHaveLength(7);
    expect(stats.residuals.find((r) => r.index === 6)?.dx).toBeCloseTo(-6, 5);
  });

  it("reports honest warnings when there are no check points", () => {
    const points = makePoints(groundTruth.translation, 3);
    const fitted = fitRegistrationModel(defaultModelSpec("translation"), points);
    expect(fitted.ok).toBe(true);
    if (!fitted.ok) return;
    const stats = computeRegistrationStats(fitted.model, defaultModelSpec("translation"), points);
    expect(stats.checkCountUsed).toBe(0);
    expect(stats.warnings).toContainEqual({ code: "no_check_points", severity: "info" });
  });

  it("requires enough independent points and rejects degenerate configurations", () => {
    expect(fitRegistrationModel({ kind: "affine" }, [])).toEqual({ ok: false, error: "no_points" });
    const collinear = [
      { move: { x: 0, y: 0 }, ref: { x: 0, y: 0 } },
      { move: { x: 10, y: 10 }, ref: { x: 10, y: 11 } },
      { move: { x: 20, y: 20 }, ref: { x: 20, y: 22 } },
      { move: { x: 30, y: 30 }, ref: { x: 30, y: 33 } }
    ];
    expect(fitRegistrationModel({ kind: "affine" }, collinear)).toEqual({ ok: false, error: "degenerate_points" });
    expect(fitRegistrationModel({ kind: "homography" }, collinear.slice(0, 3))).toEqual({ ok: false, error: "too_few_points" });
    expect(fitRegistrationModel({ kind: "homography" }, collinear)).toEqual({ ok: false, error: "degenerate_points" });
    // Duplicate x coordinates make a cubic polynomial design rank deficient.
    const rankDeficient = Array.from({ length: 12 }, (_, i) => ({
      move: { x: 10, y: i * 5 },
      ref: { x: i, y: i * 2 }
    }));
    expect(fitRegistrationModel({ kind: "polynomial3" }, rankDeficient)).toEqual({ ok: false, error: "rank_deficient" });
    expect(fitRegistrationModel({ kind: "tps" }, collinear)).toEqual({ ok: false, error: "degenerate_points" });
  });

  it("TPS smoothing regularizes the surface and remains invertible", () => {
    const truth = groundTruth.tps;
    const points = makePoints(truth, 16).map((p, index) =>
      index % 3 === 0 ? { ...p, ref: { x: p.ref.x + 2.5, y: p.ref.y - 1.5 } } : p
    );
    const exact = fitRegistrationModel({ kind: "tps", tpsSmoothing: 0 }, points);
    const smooth = fitRegistrationModel({ kind: "tps", tpsSmoothing: 2 }, points);
    expect(exact.ok && smooth.ok).toBe(true);
    if (!exact.ok || !smooth.ok) return;
    const probe = { x: 235, y: 190 };
    const exactMapped = applyRegistrationModel(exact.model, probe);
    const smoothMapped = applyRegistrationModel(smooth.model, probe);
    expect(Number.isFinite(exactMapped.x) && Number.isFinite(smoothMapped.x)).toBe(true);
    expect(Math.hypot(exactMapped.x - smoothMapped.x, exactMapped.y - smoothMapped.y)).toBeGreaterThan(0.01);
    const back = invertRegistrationModel(smooth.model, smoothMapped);
    expect(back).not.toBeNull();
    if (back) expect(Math.hypot(back.x - probe.x, back.y - probe.y)).toBeLessThan(1e-3);
  });

  it("piecewise affine triangulates, clamps extrapolation and detects foldover", () => {
    const points = makePoints(groundTruth.piecewiseAffine, 12);
    const fitted = fitRegistrationModel({ kind: "piecewiseAffine", piecewiseClamp: true }, points);
    expect(fitted.ok).toBe(true);
    if (!fitted.ok || fitted.model.kind !== "piecewiseAffine") return;
    expect(fitted.model.triangles.length).toBeGreaterThan(8);
    const outside = { x: -200, y: -200 };
    const forward = applyRegistrationModel(fitted.model, outside);
    expect(Number.isFinite(forward.x) && Number.isFinite(forward.y)).toBe(true);
    const stats = computeRegistrationStats(fitted.model, { kind: "piecewiseAffine" }, points);
    expect(stats.foldoverCount).toBe(0);
    expect(stats.extrapolationCount).toBe(0);
    const folded: RegistrationModelPoint[] = points.map((p, index) =>
      index === 5 ? { ...p, ref: { x: 360 - (p.ref.x - 180), y: p.ref.y } } : p
    );
    const foldedModel = fitRegistrationModel({ kind: "piecewiseAffine" }, folded);
    expect(foldedModel.ok).toBe(true);
    if (foldedModel.ok) {
      const foldedStats = computeRegistrationStats(foldedModel.model, { kind: "piecewiseAffine" }, folded);
      expect(foldedStats.foldoverCount).toBeGreaterThan(0);
    }
    const unclamped = fitRegistrationModel({ kind: "piecewiseAffine", piecewiseClamp: false }, points);
    expect(unclamped.ok).toBe(true);
    if (unclamped.ok) {
      const far = applyRegistrationModel(unclamped.model, outside);
      expect(Number.isFinite(far.x)).toBe(true);
    }
  });

  it("flags extrapolation for points outside the piecewise mesh", () => {
    const points = makePoints(groundTruth.piecewiseAffine, 10);
    const fitted = fitRegistrationModel({ kind: "piecewiseAffine" }, points);
    expect(fitted.ok).toBe(true);
    if (!fitted.ok) return;
    const withOutside = [
      ...points,
      { id: "out", role: "check" as const, move: { x: -300, y: -250 }, ref: { x: -280, y: -240 } }
    ];
    const stats = computeRegistrationStats(fitted.model, { kind: "piecewiseAffine" }, withOutside);
    expect(stats.extrapolationCount).toBe(1);
    expect(stats.warnings.map((w) => w.code)).toContain("extrapolation");
  });

  it("computes leave-one-out cross validation only when requested", () => {
    const points = makePoints(groundTruth.similarity, 6).map((p, index) =>
      index === 2 ? { ...p, ref: { x: p.ref.x + 1, y: p.ref.y } } : p
    );
    const fitted = fitRegistrationModel(defaultModelSpec("affine"), points);
    expect(fitted.ok).toBe(true);
    if (!fitted.ok) return;
    const base = computeRegistrationStats(fitted.model, defaultModelSpec("affine"), points);
    expect(base.looRms).toBeNull();
    const loo = computeRegistrationStats(fitted.model, defaultModelSpec("affine"), points, { loo: true });
    expect(loo.looCount).toBe(6);
    expect(loo.looRms).not.toBeNull();
    expect(loo.looRms ?? 0).toBeGreaterThan(0);
  });

  it("builds fit signatures that change with role/coordinates and sanitizes models", () => {
    const points = makePoints(groundTruth.affine, 5);
    const sig = fitPointsSignature(points, defaultModelSpec("affine"));
    expect(fitPointsSignature(points, defaultModelSpec("affine"))).toBe(sig);
    expect(fitPointsSignature(points, defaultModelSpec("similarity"))).not.toBe(sig);
    const changed = points.map((p, index) => (index === 0 ? { ...p, role: "check" as const } : p));
    expect(fitPointsSignature(changed, defaultModelSpec("affine"))).not.toBe(sig);
    const fitted = fitRegistrationModel(defaultModelSpec("homography"), makePoints(groundTruth.homography, 5));
    expect(fitted.ok).toBe(true);
    if (fitted.ok) {
      const sanitized = sanitizeRegistrationModel(JSON.parse(JSON.stringify(fitted.model)));
      expect(sanitized).toEqual(fitted.model);
      expect(sanitizeRegistrationModel({ kind: "affine", a: 1 })).toBeNull();
      expect(sanitizeRegistrationModel({ kind: "homography", h: [1, 0, 0, 0, 1, 0, 0] })).toBeNull();
    }
  });

  it("converts the legacy similarity transform into an equivalent model", () => {
    for (const transform of [
      identityTransform(),
      { ...identityTransform(), dx: 12, dy: -7, rotationDeg: 23, scale: 1.2 },
      { ...identityTransform({ x: 40, y: 30 }), dx: 5, dy: 9, rotationDeg: -35, scale: 0.8, flipX: true },
      { ...identityTransform({ x: 40, y: 30 }), dx: -4, dy: 2, rotationDeg: 140, scale: 1.4, flipY: true },
      { ...identityTransform({ x: 25, y: 15 }), rotationDeg: 90, flipX: true, flipY: true }
    ]) {
      const model = legacySimilarityFromTransform(transform);
      for (const p of [{ x: 0, y: 0 }, { x: 80, y: 20 }, { x: 13, y: 97 }]) {
        const expected = {
          x:
            transform.pivotX +
            transform.dx +
            transform.scale *
              ((transform.flipX ? -(p.x - transform.pivotX) : p.x - transform.pivotX) *
                Math.cos((transform.rotationDeg * Math.PI) / 180) -
                (transform.flipY ? -(p.y - transform.pivotY) : p.y - transform.pivotY) *
                  Math.sin((transform.rotationDeg * Math.PI) / 180)),
          y:
            transform.pivotY +
            transform.dy +
            transform.scale *
              ((transform.flipX ? -(p.x - transform.pivotX) : p.x - transform.pivotX) *
                Math.sin((transform.rotationDeg * Math.PI) / 180) +
                (transform.flipY ? -(p.y - transform.pivotY) : p.y - transform.pivotY) *
                  Math.cos((transform.rotationDeg * Math.PI) / 180))
        };
        const actual = applyRegistrationModel(model, p);
        expect(actual.x).toBeCloseTo(expected.x, 7);
        expect(actual.y).toBeCloseTo(expected.y, 7);
      }
    }
  });

  it("samples deformation grids and computes transformed bounds", () => {
    const fitted = fitRegistrationModel(defaultModelSpec("affine"), makePoints(groundTruth.affine, 5));
    expect(fitted.ok).toBe(true);
    if (!fitted.ok) return;
    const grid = sampleDeformationGrid(fitted.model, 400, 300, 6, 4);
    expect(grid.lines.length).toBe(6 + 4 + 2);
    expect(grid.lines[0].length).toBe(5);
    expect(grid.lines[0][0]?.x).toBeCloseTo(groundTruth.affine({ x: 0, y: 0 }).x, 5);
    const bounds = transformedBoundsForModel(fitted.model, 400, 300);
    expect(bounds?.width).toBeGreaterThan(350);
    expect(bounds?.height).toBeGreaterThan(250);
  });
});

describe("shared pixel sampler and inverse band renderer", () => {
  const image = {
    width: 2,
    height: 2,
    data: new Uint8Array([
      255, 0, 0, 255, 0, 255, 0, 255,
      0, 0, 255, 255, 255, 255, 255, 255
    ])
  };

  it("samples pixel centres and interpolates premultiplied alpha", () => {
    expect(sampleRgbaBuffer(image, 0.5, 0.5, "nearest")).toEqual([255, 0, 0, 255]);
    expect(sampleRgbaBuffer(image, 1.5, 0.5, "nearest")).toEqual([0, 255, 0, 255]);
    expect(sampleRgbaBuffer(image, 1.0, 1.0, "bilinear")).toEqual([128, 128, 128, 255]);
    expect(sampleRgbaBuffer(image, -0.1, 0.5)).toBeNull();
    expect(sampleRgbaBuffer(image, 2.1, 0.5)).toBeNull();
    const half = {
      width: 2,
      height: 1,
      data: new Uint8Array([255, 0, 0, 255, 0, 0, 255, 0])
    };
    expect(sampleRgbaBuffer(half, 1.0, 0.5, "bilinear")).toEqual([255, 0, 0, 128]);
    expect(sampleRgbaBuffer(image, 1.0, 1.0, "bicubic")?.[3]).toBeGreaterThan(200);
  });

  it("inverse-maps a translated image into a reference frame", () => {
    const source = {
      width: 4,
      height: 4,
      data: new Uint8Array(4 * 4 * 4).fill(255)
    };
    const model = { kind: "translation" as const, tx: 2, ty: 1 };
    const output = { width: 8, height: 6, data: new Uint8Array(8 * 6 * 4) };
    const result = renderInverseMappedBand(source, output, model);
    expect(result.aborted).toBe(false);
    // Moving pixel (0.5,0.5) lands at reference (2.5,1.5) -> output pixel (2,1).
    expect(Array.from(output.data.slice((1 * 8 + 2) * 4, (1 * 8 + 2) * 4 + 4))).toEqual([255, 255, 255, 255]);
    // Outside the moved source is transparent.
    expect(Array.from(output.data.slice((0 * 8 + 0) * 4, (0 * 8 + 0) * 4 + 4))).toEqual([0, 0, 0, 0]);
    expect(Array.from(output.data.slice((5 * 8 + 7) * 4, (5 * 8 + 7) * 4 + 4))).toEqual([0, 0, 0, 0]);
  });

  it("supports tiled/banded rendering with tile-local output origins", () => {
    const source = { width: 6, height: 6, data: new Uint8Array(6 * 6 * 4).fill(200) };
    const model = { kind: "translation" as const, tx: 3, ty: 2 };
    const output = { width: 10, height: 9, data: new Uint8Array(10 * 9 * 4) };
    // Render only a 4x3 tile starting at output (3,2) using output-origin reference.
    renderInverseMappedBand(source, output, model, {
      originX: 3,
      originY: 2,
      width: 4,
      height: 3
    });
    expect(output.data[(2 * 10 + 3) * 4 + 3]).toBe(200);
    expect(output.data[(1 * 10 + 3) * 4 + 3]).toBe(0);
    expect(output.data[(2 * 10 + 2) * 4 + 3]).toBe(0);
    const aborted = renderInverseMappedBand(source, { width: 6, height: 6, data: new Uint8Array(6 * 6 * 4) }, model, {
      shouldAbort: () => true
    });
    expect(aborted.aborted).toBe(true);
  });
});
