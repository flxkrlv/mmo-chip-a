/**
 * Independent verification math for the Gate 7 registration GUI scenario.
 *
 * Nothing in this module imports shared/src/registration.ts or frontend code:
 * affine/translation/similarity fits, leave-one-out cross validation, residual
 * statistics and exported-PNG checks are implemented directly from the fixture
 * definition and closed-form ground truth. That keeps the Playwright assertions
 * independent from the production fitting and rendering implementation.
 */
import { promises as fs } from "node:fs";
import sharp from "sharp";

export interface AnalysisPoint {
  id: string;
  role: "fit" | "check" | "disabled";
  ref: { x: number; y: number };
  move: { x: number; y: number };
}

export interface Point2 {
  x: number;
  y: number;
}

/** move -> reference mapping: rx = a*mx + b*my + tx, ry = c*mx + d*my + ty. */
export interface AffineTransform {
  a: number;
  b: number;
  tx: number;
  c: number;
  d: number;
  ty: number;
}

export interface ResidualStats {
  count: number;
  rms: number;
  mean: number;
  median: number;
  max: number;
  p95: number;
}

export interface FitResidualSummary {
  transform: AffineTransform;
  all: ResidualStats;
  fit: ResidualStats;
  check: ResidualStats;
}

/** Ground-truth affine used to synthesise the Gate 6 affine fixture. */
export const AFFINE_TRUTH: AffineTransform = {
  a: 1.028,
  b: -0.026,
  tx: 9.2,
  c: 0.021,
  d: 0.978,
  ty: -6.4
};

export const FIXTURE_WIDTH = 320;
export const FIXTURE_HEIGHT = 240;

function solveLinearSystem(matrix: number[][], rhs: number[]): number[] {
  const n = rhs.length;
  const a = matrix.map((row, i) => [...row, rhs[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    }
    if (Math.abs(a[pivot][col]) < 1e-14) {
      throw new Error("Independent LSQ system is singular");
    }
    if (pivot !== col) {
      const tmp = a[col];
      a[col] = a[pivot];
      a[pivot] = tmp;
    }
    const div = a[col][col];
    for (let j = col; j <= n; j++) a[col][j] /= div;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = a[row][col];
      if (factor === 0) continue;
      for (let j = col; j <= n; j++) a[row][j] -= factor * a[col][j];
    }
  }
  return a.map((row) => row[n]);
}

function active(points: AnalysisPoint[]): AnalysisPoint[] {
  return points.filter(
    (p) =>
      p.role !== "disabled" &&
      Number.isFinite(p.move.x) &&
      Number.isFinite(p.move.y) &&
      Number.isFinite(p.ref.x) &&
      Number.isFinite(p.ref.y)
  );
}

function fitPoints(points: AnalysisPoint[]): AnalysisPoint[] {
  return active(points).filter((p) => p.role === "fit");
}

/** Ordinary least-squares affine fit (two independent 3-parameter rows). */
export function fitAffineLsq(points: AnalysisPoint[]): AffineTransform {
  const pts = fitPoints(points);
  if (pts.length < 3) throw new Error("Affine LSQ needs at least 3 fit points");
  const sxx = pts.reduce((s, p) => s + p.move.x * p.move.x, 0);
  const sxy = pts.reduce((s, p) => s + p.move.x * p.move.y, 0);
  const syy = pts.reduce((s, p) => s + p.move.y * p.move.y, 0);
  const sx = pts.reduce((s, p) => s + p.move.x, 0);
  const sy = pts.reduce((s, p) => s + p.move.y, 0);
  const n = pts.length;
  const matrix = [
    [sxx, sxy, sx],
    [sxy, syy, sy],
    [sx, sy, n]
  ];
  const rhsX = [
    pts.reduce((s, p) => s + p.move.x * p.ref.x, 0),
    pts.reduce((s, p) => s + p.move.y * p.ref.x, 0),
    pts.reduce((s, p) => s + p.ref.x, 0)
  ];
  const rhsY = [
    pts.reduce((s, p) => s + p.move.x * p.ref.y, 0),
    pts.reduce((s, p) => s + p.move.y * p.ref.y, 0),
    pts.reduce((s, p) => s + p.ref.y, 0)
  ];
  const [a, b, tx] = solveLinearSystem(matrix, rhsX);
  const [c, d, ty] = solveLinearSystem(matrix, rhsY);
  return { a, b, tx, c, d, ty };
}

/** Least-squares pure translation. */
export function fitTranslationLsq(points: AnalysisPoint[]): AffineTransform {
  const pts = fitPoints(points);
  if (pts.length < 1) throw new Error("Translation LSQ needs at least 1 fit point");
  const tx = pts.reduce((s, p) => s + (p.ref.x - p.move.x), 0) / pts.length;
  const ty = pts.reduce((s, p) => s + (p.ref.y - p.move.y), 0) / pts.length;
  return { a: 1, b: 0, tx, c: 0, d: 1, ty };
}

/**
 * Least-squares similarity without reflection (uniform scale + rotation +
 * translation), solved as a 2x2 normal system on centred points.
 */
export function fitSimilarityLsq(points: AnalysisPoint[]): AffineTransform {
  const pts = fitPoints(points);
  if (pts.length < 2) throw new Error("Similarity LSQ needs at least 2 fit points");
  const moveCx = pts.reduce((s, p) => s + p.move.x, 0) / pts.length;
  const moveCy = pts.reduce((s, p) => s + p.move.y, 0) / pts.length;
  const refCx = pts.reduce((s, p) => s + p.ref.x, 0) / pts.length;
  const refCy = pts.reduce((s, p) => s + p.ref.y, 0) / pts.length;
  let aa = 0;
  let bb = 0;
  let sumNorm = 0;
  for (const p of pts) {
    const x = p.move.x - moveCx;
    const y = p.move.y - moveCy;
    const u = p.ref.x - refCx;
    const v = p.ref.y - refCy;
    sumNorm += x * x + y * y;
    aa += x * u + y * v;
    bb += -y * u + x * v;
  }
  if (sumNorm < 1e-15) throw new Error("Similarity LSQ points are coincident");
  const scaleCos = aa / sumNorm;
  const scaleSin = bb / sumNorm;
  // y_ref = [[scaleCos, -scaleSin], [scaleSin, scaleCos]] * x_move + t
  const tx = refCx - (scaleCos * moveCx - scaleSin * moveCy);
  const ty = refCy - (scaleSin * moveCx + scaleCos * moveCy);
  return { a: scaleCos, b: -scaleSin, tx, c: scaleSin, d: scaleCos, ty };
}

export function applyAffine(transform: AffineTransform, p: Point2): Point2 {
  return {
    x: transform.a * p.x + transform.b * p.y + transform.tx,
    y: transform.c * p.x + transform.d * p.y + transform.ty
  };
}

function sortedStats(errors: number[]): ResidualStats {
  const n = errors.length;
  if (n === 0) return { count: 0, rms: 0, mean: 0, median: 0, max: 0, p95: 0 };
  const sorted = [...errors].sort((a, b) => a - b);
  const rms = Math.sqrt(errors.reduce((s, value) => s + value * value, 0) / n);
  const mean = errors.reduce((s, value) => s + value, 0) / n;
  const median =
    n % 2 === 1
      ? sorted[(n - 1) / 2]
      : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const max = sorted[n - 1];
  const p95Index = Math.max(0, Math.min(n - 1, Math.ceil(0.95 * n) - 1));
  return { count: n, rms, mean, median, max, p95: sorted[p95Index] };
}

/** Residual statistics for active, fit-role and check-role points. */
export function residualStats(
  points: AnalysisPoint[],
  transform: AffineTransform
): { all: ResidualStats; fit: ResidualStats; check: ResidualStats } {
  const activePoints = active(points);
  const errorFor = (p: AnalysisPoint): number => {
    const mapped = applyAffine(transform, p.move);
    return Math.hypot(mapped.x - p.ref.x, mapped.y - p.ref.y);
  };
  return {
    all: sortedStats(activePoints.map(errorFor)),
    fit: sortedStats(activePoints.filter((p) => p.role === "fit").map(errorFor)),
    check: sortedStats(activePoints.filter((p) => p.role === "check").map(errorFor))
  };
}

export function summarizeAffineFit(points: AnalysisPoint[]): FitResidualSummary {
  const transform = fitAffineLsq(points);
  return { transform, ...residualStats(points, transform) };
}

/** Leave-one-out affine RMS over the fit-role points. */
export function leaveOneOutAffineRms(points: AnalysisPoint[]): number {
  const pts = fitPoints(points);
  if (pts.length < 4) throw new Error("Affine LOO needs at least 4 fit points");
  const errors: number[] = [];
  for (let held = 0; held < pts.length; held++) {
    const remaining = pts.filter((_, index) => index !== held);
    // fitAffineLsq filters by role, so pass a synthetic fit-role list.
    const transform = fitAffineLsq(remaining);
    const mapped = applyAffine(transform, pts[held].move);
    errors.push(Math.hypot(mapped.x - pts[held].ref.x, mapped.y - pts[held].ref.y));
  }
  return Math.sqrt(errors.reduce((s, value) => s + value * value, 0) / errors.length);
}

// ── Exported PNG analysis ──────────────────────────────────────────────────

export interface PngExportAnalysis {
  width: number;
  height: number;
  alpha0: number;
  alpha255: number;
  partialAlpha: number;
  leftColumnAlpha0: boolean;
  interiorTotal: number;
  interiorAlpha255: number;
  exteriorTotal: number;
  exteriorAlpha0: number;
  boxTotal: number;
  boxAlpha255: number;
  boxExportedVsReferenceRgbMad: number;
  boxExportedVsReferenceRedMad: number;
  boxMovingVsReferenceRgbMad: number;
  boxMovingVsReferenceRedMad: number;
  fullExportedVsReferenceRgbMad: number;
}

interface RawRgba {
  data: Buffer;
  width: number;
  height: number;
  channels: number;
}

async function readRgba(filePath: string): Promise<RawRgba> {
  const { data, info } = await sharp(filePath)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

/**
 * Checks an exported registered PNG against the closed-form inverse of the
 * affine fixture ground truth and against the undistorted reference image.
 *
 * The exported canvas uses reference-frame 1:1 dimensions (320x240) and
 * samples at pixel centres (i+0.5, j+0.5), matching the sidecar convention.
 */
export async function analyzeExportedPng(
  exportedPath: string,
  referencePath: string,
  movingPath: string
): Promise<PngExportAnalysis> {
  const [exported, reference, moving] = await Promise.all([
    readRgba(exportedPath),
    readRgba(referencePath),
    readRgba(movingPath)
  ]);
  if (exported.width !== FIXTURE_WIDTH || exported.height !== FIXTURE_HEIGHT) {
    throw new Error(
      `Export must stay reference-frame 1:1 ${FIXTURE_WIDTH}x${FIXTURE_HEIGHT}, got ${exported.width}x${exported.height}`
    );
  }
  if (
    reference.width !== FIXTURE_WIDTH ||
    reference.height !== FIXTURE_HEIGHT ||
    moving.width !== FIXTURE_WIDTH ||
    moving.height !== FIXTURE_HEIGHT
  ) {
    throw new Error("Fixture reference/moving PNG dimensions changed unexpectedly");
  }

  const { a, b, tx, c, d, ty } = AFFINE_TRUTH;
  const det = a * d - b * c;
  const w = exported.width;
  const h = exported.height;

  let alpha0 = 0;
  let alpha255 = 0;
  let partialAlpha = 0;
  let leftColumnAlpha0 = true;
  let interiorTotal = 0;
  let interiorAlpha255 = 0;
  let exteriorTotal = 0;
  let exteriorAlpha0 = 0;
  let boxTotal = 0;
  let boxAlpha255 = 0;

  let boxExportRgbAbs = 0;
  let boxExportRedAbs = 0;
  let boxMoveRgbAbs = 0;
  let boxMoveRedAbs = 0;
  let fullExportRgbAbs = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const offset = (y * w + x) * 4;
      const alpha = exported.data[offset + 3];
      if (alpha === 0) alpha0 += 1;
      else if (alpha === 255) alpha255 += 1;
      else partialAlpha += 1;
      if (x === 0 && alpha !== 0) leftColumnAlpha0 = false;

      const rx = x + 0.5;
      const ry = y + 0.5;
      const dx = rx - tx;
      const dy = ry - ty;
      const mx = (d * dx - b * dy) / det;
      const my = (-c * dx + a * dy) / det;

      if (mx < -0.05 || mx > w + 0.05 || my < -0.05 || my > h + 0.05) {
        exteriorTotal += 1;
        if (alpha === 0) exteriorAlpha0 += 1;
      }
      if (mx >= 0.05 && mx <= w - 0.05 && my >= 0.05 && my <= h - 0.05) {
        interiorTotal += 1;
        if (alpha === 255) interiorAlpha255 += 1;
      }

      const inBox = x >= 40 && x < 290 && y >= 30 && y < 210;
      if (inBox) {
        boxTotal += 1;
        if (alpha === 255) boxAlpha255 += 1;
        const er = exported.data[offset];
        const eg = exported.data[offset + 1];
        const eb = exported.data[offset + 2];
        const rr = reference.data[offset];
        const rg = reference.data[offset + 1];
        const rb = reference.data[offset + 2];
        const mr = moving.data[offset];
        const mg = moving.data[offset + 1];
        const mb = moving.data[offset + 2];
        boxExportRgbAbs += (Math.abs(er - rr) + Math.abs(eg - rg) + Math.abs(eb - rb)) / 3;
        boxExportRedAbs += Math.abs(er - rr);
        boxMoveRgbAbs += (Math.abs(mr - rr) + Math.abs(mg - rg) + Math.abs(mb - rb)) / 3;
        boxMoveRedAbs += Math.abs(mr - rr);
      }
      fullExportRgbAbs +=
        (Math.abs(exported.data[offset] - reference.data[offset]) +
          Math.abs(exported.data[offset + 1] - reference.data[offset + 1]) +
          Math.abs(exported.data[offset + 2] - reference.data[offset + 2])) /
        3;
    }
  }

  return {
    width: exported.width,
    height: exported.height,
    alpha0,
    alpha255,
    partialAlpha,
    leftColumnAlpha0,
    interiorTotal,
    interiorAlpha255,
    exteriorTotal,
    exteriorAlpha0,
    boxTotal,
    boxAlpha255,
    boxExportedVsReferenceRgbMad: boxExportRgbAbs / Math.max(1, boxTotal),
    boxExportedVsReferenceRedMad: boxExportRedAbs / Math.max(1, boxTotal),
    boxMovingVsReferenceRgbMad: boxMoveRgbAbs / Math.max(1, boxTotal),
    boxMovingVsReferenceRedMad: boxMoveRedAbs / Math.max(1, boxTotal),
    fullExportedVsReferenceRgbMad: fullExportRgbAbs / (w * h)
  };
}

/** Read a PNG's dimensions + rounded RGB/R attitude for lightweight checks. */
export async function pngSummary(
  filePath: string
): Promise<{ width: number; height: number; bytes: number }> {
  const [meta, stat] = await Promise.all([
    sharp(filePath).metadata(),
    fs.stat(filePath)
  ]);
  return {
    width: meta.width ?? 0,
    height: meta.height ?? 0,
    bytes: stat.size
  };
}

/** Compare two same-sized RGB renders and return per-channel mean absolute error. */
export async function imageMad(
  aPath: string,
  bPath: string
): Promise<{ width: number; height: number; rgbMad: number; rMad: number }> {
  const [a, b] = await Promise.all([readRgba(aPath), readRgba(bPath)]);
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(
      `imageMad size mismatch: ${a.width}x${a.height} vs ${b.width}x${b.height}`
    );
  }
  let rgbAbs = 0;
  let redAbs = 0;
  const n = a.width * a.height;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    rgbAbs +=
      (Math.abs(a.data[o] - b.data[o]) +
        Math.abs(a.data[o + 1] - b.data[o + 1]) +
        Math.abs(a.data[o + 2] - b.data[o + 2])) /
      3;
    redAbs += Math.abs(a.data[o] - b.data[o]);
  }
  return { width: a.width, height: a.height, rgbMad: rgbAbs / n, rMad: redAbs / n };
}
