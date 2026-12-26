import { describe, expect, it } from "vitest";
import {
  addSyntheticLandmarkNoise,
  createSyntheticFixture,
  createSyntheticGroundTruth,
  selectCheckPointIndices,
  SYNTHETIC_SCENARIOS,
  type SyntheticFixture,
  type SyntheticFixtureScenario
} from "shared/registrationFixtures";
import {
  applyRegistrationModel,
  computeRegistrationStats,
  defaultModelSpec,
  fitRegistrationModel,
  renderInverseMappedBand,
  type RegistrationModel,
  type RegistrationModelKind,
  type RegistrationModelPoint,
  type RgbaBuffer
} from "shared/registration";

function fitOrThrow(
  kind: RegistrationModelKind,
  points: RegistrationModelPoint[]
): RegistrationModel {
  const fitted = fitRegistrationModel(defaultModelSpec(kind), points);
  if (!fitted.ok) throw new Error(`fit failed for ${kind}: ${fitted.error}`);
  return fitted.model;
}

function interiorFieldSamples(fixture: SyntheticFixture): Array<{ x: number; y: number }> {
  const samples: Array<{ x: number; y: number }> = [];
  for (let y = 36; y <= fixture.height - 36; y += 8) {
    for (let x = 40; x <= fixture.width - 40; x += 8) {
      samples.push({ x, y });
    }
  }
  return samples;
}

/** RMSE of a fitted model against the analytic (independent) displacement field. */
function fieldRmse(model: RegistrationModel, fixture: SyntheticFixture): number {
  let sumSq = 0;
  const samples = interiorFieldSamples(fixture);
  for (const move of samples) {
    const truth = fixture.truth.forward(move);
    const predicted = applyRegistrationModel(model, move);
    sumSq += (predicted.x - truth.x) ** 2 + (predicted.y - truth.y) ** 2;
  }
  return Math.sqrt(sumSq / samples.length);
}

function checksum(image: RgbaBuffer): number {
  let hash = 2166136261 >>> 0;
  hash ^= image.width;
  hash = Math.imul(hash, 16777619) >>> 0;
  hash ^= image.height;
  hash = Math.imul(hash, 16777619) >>> 0;
  const { data } = image;
  for (let i = 0; i < data.length; i++) {
    hash ^= data[i];
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

describe("synthetic IC registration fixtures", () => {
  it("are deterministic and split fit/check roles inside the fitted mesh", () => {
    const first = createSyntheticFixture("affine");
    const second = createSyntheticFixture("affine");

    expect(first.width).toBe(320);
    expect(first.height).toBe(240);
    expect(checksum(first.reference)).toBe(checksum(second.reference));
    expect(checksum(first.moving)).toBe(checksum(second.moving));
    expect(checksum(first.reference)).not.toBe(checksum(first.moving));
    expect(first.points).toEqual(second.points);

    // 6x5 grid: 24 fit + 6 check landmarks with unique ids.
    expect(first.points).toHaveLength(30);
    expect(first.fitPoints).toHaveLength(24);
    expect(first.checkPoints).toHaveLength(6);
    expect(new Set(first.points.map((point) => point.id)).size).toBe(30);

    // Four grid corners stay in the fit set so the mesh spans the full frame.
    const cols = 6;
    const rows = 5;
    const cornerIds = [
      0,
      cols - 1,
      (rows - 1) * cols,
      rows * cols - 1
    ].map((order) => `p${String(order + 1).padStart(2, "0")}`);
    for (const id of cornerIds) {
      expect(first.points.find((point) => point.id === id)?.role).toBe("fit");
    }

    // Every check landmark sits strictly inside the border of the grid.
    const checked = selectCheckPointIndices(cols, rows, 6);
    expect(checked.size).toBe(6);
    for (const order of checked) {
      const row = Math.floor(order / cols);
      const col = order % cols;
      expect(row).toBeGreaterThan(0);
      expect(row).toBeLessThan(rows - 1);
      expect(col).toBeGreaterThan(0);
      expect(col).toBeLessThan(cols - 1);
    }
  });

  it("analytic ground truth is defined independently and inverts cleanly", () => {
    const anchors: Record<SyntheticFixtureScenario, { point: { x: number; y: number }; expected: { x: number; y: number } }> = {
      affine: { point: { x: 0, y: 0 }, expected: { x: 9.2, y: -6.4 } },
      homography: { point: { x: 0, y: 0 }, expected: { x: 7, y: 5 } },
      nonlinear: { point: { x: 160, y: 120 }, expected: { x: 165.75, y: 114 } }
    };
    for (const scenario of SYNTHETIC_SCENARIOS) {
      const truth = createSyntheticGroundTruth(scenario);
      const anchor = anchors[scenario];
      const mapped = truth.forward(anchor.point);
      expect(mapped.x).toBeCloseTo(anchor.expected.x, 9);
      expect(mapped.y).toBeCloseTo(anchor.expected.y, 9);
      for (const point of [
        { x: 30, y: 25 },
        { x: 160, y: 120 },
        { x: 290, y: 215 },
        { x: 85, y: 190 }
      ]) {
        const forward = truth.forward(point);
        const back = truth.inverse(forward);
        expect(back).not.toBeNull();
        expect(back!.x).toBeCloseTo(point.x, 5);
        expect(back!.y).toBeCloseTo(point.y, 5);
      }
    }
  });

  it("moving image is the reference resampled through the analytic field", () => {
    const fixture = createSyntheticFixture("affine");
    const { reference, moving, truth } = fixture;
    const sampleBilinear = (image: RgbaBuffer, nativeX: number, nativeY: number) => {
      const u = Math.min(image.width - 1, Math.max(0, nativeX - 0.5));
      const v = Math.min(image.height - 1, Math.max(0, nativeY - 0.5));
      const x0 = Math.floor(u);
      const y0 = Math.floor(v);
      const x1 = Math.min(image.width - 1, x0 + 1);
      const y1 = Math.min(image.height - 1, y0 + 1);
      const fx = u - x0;
      const fy = v - y0;
      const at = (x: number, y: number, channel: number) =>
        image.data[(y * image.width + x) * 4 + channel];
      const channels: number[] = [];
      for (let c = 0; c < 4; c++) {
        channels.push(
          Math.round(
            at(x0, y0, c) * (1 - fx) * (1 - fy) +
              at(x1, y0, c) * fx * (1 - fy) +
              at(x0, y1, c) * (1 - fx) * fy +
              at(x1, y1, c) * fx * fy
          )
        );
      }
      return channels;
    };
    for (const [i, j] of [
      [80, 60],
      [160, 120],
      [250, 180]
    ]) {
      const mapped = truth.forward({ x: i + 0.5, y: j + 0.5 });
      const expected = sampleBilinear(reference, mapped.x, mapped.y);
      const offset = (j * moving.width + i) * 4;
      for (let c = 0; c < 4; c++) {
        expect(Math.abs(moving.data[offset + c] - expected[c])).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe("registration model accuracy against independent ground truth", () => {
  // RMSE of the fitted displacement field (moving -> reference) sampled over
  // the interior, compared with the closed-form truth field. Thresholds have
  // generous headroom over the measured benchmark values.
  const limits: Record<SyntheticFixtureScenario, Partial<Record<RegistrationModelKind, number>>> = {
    affine: {
      affine: 0.05,
      homography: 0.05,
      polynomial2: 0.05,
      polynomial3: 0.05,
      tps: 0.05,
      piecewiseAffine: 0.05
    },
    homography: {
      homography: 0.05,
      polynomial3: 0.05,
      polynomial2: 0.25,
      tps: 0.4,
      piecewiseAffine: 0.85
    },
    nonlinear: {
      tps: 0.35,
      polynomial3: 0.08,
      piecewiseAffine: 0.7,
      polynomial2: 0.95,
      homography: 1.4,
      affine: 1.8
    }
  };

  for (const scenario of SYNTHETIC_SCENARIOS) {
    it(`matches the truth field per model class on the ${scenario} fixture`, () => {
      const fixture = createSyntheticFixture(scenario);
      for (const [kind, limit] of Object.entries(limits[scenario]) as Array<
        [RegistrationModelKind, number]
      >) {
        const model = fitOrThrow(kind, fixture.points);
        const rmse = fieldRmse(model, fixture);
        expect(rmse, `${scenario}/${kind} field RMSE`).toBeLessThan(limit);
      }
    });
  }

  it("separates coarse and exact model classes", () => {
    const affineFixture = createSyntheticFixture("affine");
    const affineCoarse: Record<string, number> = {};
    for (const kind of ["translation", "similarity", "affine"] as const) {
      affineCoarse[kind] = fieldRmse(fitOrThrow(kind, affineFixture.points), affineFixture);
    }
    // Similarity/translation cannot represent anisotropic scale + shear.
    expect(affineCoarse.translation).toBeGreaterThan(1.5);
    expect(affineCoarse.similarity).toBeGreaterThan(1.0);
    expect(affineCoarse.affine).toBeLessThan(0.05);

    const homographyFixture = createSyntheticFixture("homography");
    const affineOnHomography = fieldRmse(
      fitOrThrow("affine", homographyFixture.points),
      homographyFixture
    );
    const homographyOnHomography = fieldRmse(
      fitOrThrow("homography", homographyFixture.points),
      homographyFixture
    );
    const tpsOnHomography = fieldRmse(
      fitOrThrow("tps", homographyFixture.points),
      homographyFixture
    );
    expect(affineOnHomography).toBeGreaterThan(1.5);
    expect(homographyOnHomography).toBeLessThan(0.05);
    expect(tpsOnHomography).toBeLessThan(affineOnHomography * 0.25);

    const nonlinearFixture = createSyntheticFixture("nonlinear");
    const affineOnNonlinear = fieldRmse(
      fitOrThrow("affine", nonlinearFixture.points),
      nonlinearFixture
    );
    const homographyOnNonlinear = fieldRmse(
      fitOrThrow("homography", nonlinearFixture.points),
      nonlinearFixture
    );
    const tpsOnNonlinear = fieldRmse(
      fitOrThrow("tps", nonlinearFixture.points),
      nonlinearFixture
    );
    const poly3OnNonlinear = fieldRmse(
      fitOrThrow("polynomial3", nonlinearFixture.points),
      nonlinearFixture
    );
    const piecewiseOnNonlinear = fieldRmse(
      fitOrThrow("piecewiseAffine", nonlinearFixture.points),
      nonlinearFixture
    );
    // Global models cannot absorb the non-rigid displacement; nonlinear ones can.
    expect(affineOnNonlinear).toBeGreaterThan(0.7);
    expect(homographyOnNonlinear).toBeGreaterThan(0.5);
    expect(tpsOnNonlinear).toBeLessThan(affineOnNonlinear * 0.35);
    expect(poly3OnNonlinear).toBeLessThan(0.08);
    expect(piecewiseOnNonlinear).toBeLessThan(0.7);
  });

  it("reports fit and validation residuals separately", () => {
    const fixture = createSyntheticFixture("nonlinear");
    const spec = defaultModelSpec("tps");
    const model = fitOrThrow("tps", fixture.points);
    const stats = computeRegistrationStats(model, spec, fixture.points, { loo: true });

    expect(stats.fitCountUsed).toBe(24);
    expect(stats.checkCountUsed).toBe(6);
    expect(stats.fitRms).toBeLessThan(1e-6);
    // Check landmarks are held out inside the mesh and stay sub-pixel for TPS.
    expect(stats.checkRms).toBeGreaterThan(0);
    expect(stats.checkRms).toBeLessThan(0.6);
    expect(stats.looRms).not.toBeNull();
    expect(stats.looRms!).toBeGreaterThan(0);
    expect(stats.looCount).toBe(24);
    expect(stats.warnings.some((warning) => warning.code === "no_check_points")).toBe(false);

    // Without a pixel size calibration no micrometre values are fabricated.
    expect(stats.pixelSizeUm).toBeNull();
    expect(stats.rmseUm).toBeNull();

    const calibrated = computeRegistrationStats(model, spec, fixture.points, {
      pixelSizeUm: 0.5
    });
    expect(calibrated.pixelSizeUm).toBe(0.5);
    expect(calibrated.checkRmsUm).toBeCloseTo(calibrated.checkRms * 0.5, 9);
  });
});

describe("landmark noise, outliers and roles", () => {
  it("stays accurate under sub-pixel landmark noise", () => {
    const fixture = createSyntheticFixture("affine");
    const noisy = addSyntheticLandmarkNoise(fixture.points, { seed: 7, sigmaPx: 0.6 });
    const spec = defaultModelSpec("affine");
    const model = fitOrThrow("affine", noisy);
    const rmse = fieldRmse(model, fixture);
    expect(rmse).toBeGreaterThan(0);
    expect(rmse).toBeLessThan(1.0);

    const stats = computeRegistrationStats(model, spec, noisy);
    expect(stats.fitRms).toBeGreaterThan(0);
    expect(stats.checkRms).toBeGreaterThan(0.1);
    expect(stats.checkRms).toBeLessThan(2.5);
  });

  it("gross outliers corrupt a least-squares fit until they are disabled", () => {
    const fixture = createSyntheticFixture("affine");
    const contaminated = addSyntheticLandmarkNoise(fixture.points, {
      seed: 11,
      sigmaPx: 0.3,
      outlierCount: 2,
      outlierPx: 80
    });
    const contaminatedIds = contaminated.filter((point) => point.role === "fit").slice(0, 2).map((point) => point.id);

    const naive = fitOrThrow("affine", contaminated);
    const naiveRmse = fieldRmse(naive, fixture);
    expect(naiveRmse).toBeGreaterThan(2.5);

    const cleaned = contaminated.map((point) =>
      contaminatedIds.includes(point.id) ? { ...point, role: "disabled" as const } : point
    );
    const robust = fitOrThrow("affine", cleaned);
    const robustRmse = fieldRmse(robust, fixture);
    expect(robustRmse).toBeLessThan(0.75);
    expect(robustRmse).toBeLessThan(naiveRmse * 0.3);

    const stats = computeRegistrationStats(robust, defaultModelSpec("affine"), cleaned);
    expect(stats.disabledCount).toBe(2);
    expect(stats.fitCountUsed).toBe(22);
    expect(stats.checkCountUsed).toBe(6);
  });

  it("check-role points validate but never influence the fitted model", () => {
    const fixture = createSyntheticFixture("nonlinear");

    // Corrupt every check landmark; the fitted affine model must not change.
    const corrupted = fixture.points.map((point) =>
      point.role === "check"
        ? { ...point, ref: { x: point.ref.x + 80, y: point.ref.y - 60 } }
        : point
    );
    const spec = defaultModelSpec("affine");
    const clean = fitOrThrow("affine", fixture.points);
    const dirty = fitOrThrow("affine", corrupted);
    for (const sample of interiorFieldSamples(fixture)) {
      const a = applyRegistrationModel(clean, sample);
      const b = applyRegistrationModel(dirty, sample);
      expect(a.x).toBeCloseTo(b.x, 9);
      expect(a.y).toBeCloseTo(b.y, 9);
    }

    const cleanStats = computeRegistrationStats(clean, spec, fixture.points);
    const dirtyStats = computeRegistrationStats(dirty, spec, corrupted);
    expect(cleanStats.fitRms).toBeCloseTo(dirtyStats.fitRms, 9);
    expect(dirtyStats.checkRms).toBeGreaterThan(50);
    expect(dirtyStats.checkCountUsed).toBe(6);

    // With no check points the statistics must say so honestly.
    const fitOnly = fixture.points.filter((point) => point.role === "fit");
    const fitOnlyStats = computeRegistrationStats(
      fitOrThrow("affine", fitOnly),
      spec,
      fitOnly
    );
    expect(fitOnlyStats.checkCountUsed).toBe(0);
    expect(fitOnlyStats.warnings.some((warning) => warning.code === "no_check_points")).toBe(true);
  });
});

describe("inverse-mapped renderer pixel-centre convention", () => {
  it("restores an integer shift exactly and leaves out-of-frame pixels transparent", () => {
    const width = 12;
    const height = 10;
    const reference: RgbaBuffer = { width, height, data: new Uint8Array(width * height * 4) };
    for (let j = 0; j < height; j++) {
      for (let i = 0; i < width; i++) {
        const idx = (j * width + i) * 4;
        reference.data[idx] = (i * 17 + j * 5 + 20) & 255;
        reference.data[idx + 1] = (i * 7 + j * 23 + 40) & 255;
        reference.data[idx + 2] = (i * 13 + j * 11 + 60) & 255;
        reference.data[idx + 3] = 255;
      }
    }
    // Moving image = reference shifted right by 3 px and down by 2 px:
    // moving(i, j) = reference(i - 3, j - 2).
    const shiftX = 3;
    const shiftY = 2;
    const moving: RgbaBuffer = { width, height, data: new Uint8Array(width * height * 4) };
    for (let j = 0; j < height; j++) {
      for (let i = 0; i < width; i++) {
        const si = i - shiftX;
        const sj = j - shiftY;
        const idx = (j * width + i) * 4;
        if (si >= 0 && sj >= 0) {
          const src = (sj * width + si) * 4;
          moving.data[idx] = reference.data[src];
          moving.data[idx + 1] = reference.data[src + 1];
          moving.data[idx + 2] = reference.data[src + 2];
          moving.data[idx + 3] = 255;
        } else {
          moving.data[idx] = 11;
          moving.data[idx + 1] = 22;
          moving.data[idx + 2] = 33;
          moving.data[idx + 3] = 255;
        }
      }
    }

    // A feature at reference coordinate r appears at moving coordinate r + shift,
    // so the moving -> reference model has translation (-3, -2).
    const landmarks: RegistrationModelPoint[] = [];
    for (const [i, j] of [
      [1, 1],
      [7, 1],
      [1, 6],
      [7, 6],
      [4, 4]
    ]) {
      const refPoint = { x: i + 0.5, y: j + 0.5 };
      landmarks.push({
        id: `t${i}-${j}`,
        ref: refPoint,
        move: { x: refPoint.x + shiftX, y: refPoint.y + shiftY },
        role: "fit"
      });
    }
    const model = fitOrThrow("translation", landmarks);
    if (model.kind !== "translation") throw new Error("expected translation");
    expect(model.tx).toBeCloseTo(-shiftX, 9);
    expect(model.ty).toBeCloseTo(-shiftY, 9);

    const output: RgbaBuffer = { width, height, data: new Uint8Array(width * height * 4) };
    const result = renderInverseMappedBand(moving, output, model, { interpolation: "nearest" });
    expect(result.aborted).toBe(false);

    // Reference pixel i maps to moving x = i + 0.5 + 3 = i + 3.5 -> index i + 3
    // (pixel-centre convention); moving(i + 3) == reference(i). This holds for
    // i in 0..8 and j in 0..7; the remaining columns/rows fall outside.
    expect(result.written).toBe(9 * 8);
    for (let j = 0; j < height; j++) {
      for (let i = 0; i < width; i++) {
        const idx = (j * width + i) * 4;
        const inside = i <= width - 1 - shiftX && j <= height - 1 - shiftY;
        if (inside) {
          expect(output.data[idx + 3], `alpha at ${i},${j}`).toBe(255);
          expect(output.data[idx], `red at ${i},${j}`).toBe(reference.data[idx]);
          expect(output.data[idx + 1], `green at ${i},${j}`).toBe(reference.data[idx + 1]);
          expect(output.data[idx + 2], `blue at ${i},${j}`).toBe(reference.data[idx + 2]);
        } else {
          expect(output.data[idx + 3], `transparent at ${i},${j}`).toBe(0);
        }
      }
    }
  });

  it("reconstructs the synthetic reference from the moving fixture within interpolation tolerance", () => {
    const fixture = createSyntheticFixture("affine");
    const model = fitOrThrow("affine", fixture.points);
    const output: RgbaBuffer = {
      width: fixture.width,
      height: fixture.height,
      data: new Uint8Array(fixture.width * fixture.height * 4)
    };
    const result = renderInverseMappedBand(fixture.moving, output, model, {
      interpolation: "bilinear"
    });
    expect(result.written).toBeGreaterThan(fixture.width * fixture.height * 0.9);

    let absSum = 0;
    let count = 0;
    for (let j = 12; j < fixture.height - 12; j += 3) {
      for (let i = 12; i < fixture.width - 12; i += 3) {
        const idx = (j * fixture.width + i) * 4;
        if (output.data[idx + 3] !== 255) continue;
        for (let c = 0; c < 3; c++) {
          absSum += Math.abs(output.data[idx + c] - fixture.reference.data[idx + c]);
          count++;
        }
      }
    }
    expect(count).toBeGreaterThan(5000);
    // Double bilinear resampling slightly blurs edges; the geometry must still
    // align, so the mean absolute channel error stays small relative to 255.
    expect(absSum / count).toBeLessThan(10);

    // Reference corner (0,0) maps outside the moving source rectangle.
    expect(output.data[3]).toBe(0);
    // Reference centre lands on opaque moving content.
    const centre = (Math.floor(fixture.height / 2) * fixture.width + Math.floor(fixture.width / 2)) * 4;
    expect(output.data[centre + 3]).toBe(255);
  });
});
