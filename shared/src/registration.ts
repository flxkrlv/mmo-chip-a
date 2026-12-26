// ── Advanced image registration math (Gate 1+) ──────────────────
//
// Pure, dependency-free math shared by the browser preview worker, the
// diagnostics panel and the backend full-resolution renderer.
//
// Coordinate contract:
//   - all model parameters and landmarks are in native source-image pixel
//     coordinates (pixel centres at (i + 0.5, j + 0.5));
//   - a forward model maps MOVING coordinates to REFERENCE coordinates;
//   - screen coordinates are y-down.
//
// Every function is deterministic and never mutates its inputs.

import type { WorkspacePoint, WorkspaceTransform } from "./imageWorkspace.js";

export type RegistrationModelKind =
  | "translation"
  | "similarity"
  | "affine"
  | "homography"
  | "polynomial2"
  | "polynomial3"
  | "tps"
  | "piecewiseAffine";

export type ControlPointRole = "fit" | "check" | "disabled";

export interface RegistrationModelSpec {
  kind: RegistrationModelKind;
  /** Similarity: allow solving a mirrored similarity when it fits better. */
  allowReflection?: boolean;
  /** TPS smoothing/regularization (dimensionless, >= 0). 0 is exact interpolation. */
  tpsSmoothing?: number;
  /** Piecewise affine: clamp outside the triangulation instead of extrapolating. */
  piecewiseClamp?: boolean;
}

export interface RegistrationModelPoint {
  id?: string;
  ref: WorkspacePoint;
  move: WorkspacePoint;
  role?: ControlPointRole;
}

export interface TranslationModel {
  kind: "translation";
  tx: number;
  ty: number;
}

export interface SimilarityModel {
  kind: "similarity";
  /** x' = a*x -/+ b*y + tx; y' = b*x +/- a*y + ty (sign depends on reflection). */
  a: number;
  b: number;
  tx: number;
  ty: number;
  reflection: boolean;
}

export interface AffineModel {
  kind: "affine";
  /** x' = a*x + b*y + c; y' = d*x + e*y + f */
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export interface HomographyModel {
  kind: "homography";
  /** h0..h7, with h8 fixed to 1. */
  h: number[];
}

export interface PolynomialModel {
  kind: "polynomial2" | "polynomial3";
  degree: 2 | 3;
  cx: number;
  cy: number;
  sx: number;
  sy: number;
  coeffX: number[];
  coeffY: number[];
}

export interface TpsModel {
  kind: "tps";
  points: WorkspacePoint[];
  /** Normalization used by the kernel: u = (p - centre) / scale. */
  cx: number;
  cy: number;
  scale: number;
  /** Affine part [a0, a1, a2] for x and y in normalized coordinates. */
  affineX: number[];
  affineY: number[];
  /** TPS weights per landmark: [wx, wy] applied to U(|q - pi|). */
  weights: number[][];
  smoothing: number;
}

export interface PiecewiseTriangle {
  a: number;
  b: number;
  c: number;
  /** Affine mapping of the moving triangle to the reference triangle. */
  matrix: AffineModel;
}

export interface PiecewiseAffineModel {
  kind: "piecewiseAffine";
  vertices: WorkspacePoint[];
  triangles: PiecewiseTriangle[];
  clamp: boolean;
}

export type RegistrationModel =
  | TranslationModel
  | SimilarityModel
  | AffineModel
  | HomographyModel
  | PolynomialModel
  | TpsModel
  | PiecewiseAffineModel;

export type FitModelResult =
  | { ok: true; model: RegistrationModel }
  | { ok: false; error: string };

export const REGISTRATION_MODEL_KINDS: RegistrationModelKind[] = [
  "translation",
  "similarity",
  "affine",
  "homography",
  "polynomial2",
  "polynomial3",
  "tps",
  "piecewiseAffine"
];

export const REGISTRATION_GLOBAL_MODELS: RegistrationModelKind[] = [
  "translation",
  "similarity",
  "affine",
  "homography"
];

export const REGISTRATION_NONLINEAR_MODELS: RegistrationModelKind[] = [
  "polynomial2",
  "polynomial3",
  "tps",
  "piecewiseAffine"
];

export function isRegistrationModelKind(value: unknown): value is RegistrationModelKind {
  return typeof value === "string" && (REGISTRATION_MODEL_KINDS as string[]).includes(value);
}

export function defaultModelSpec(kind: RegistrationModelKind = "similarity"): RegistrationModelSpec {
  return {
    kind,
    allowReflection: false,
    tpsSmoothing: 0,
    piecewiseClamp: true
  };
}

export function normalizeModelSpec(raw: unknown): RegistrationModelSpec {
  const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const kind = isRegistrationModelKind(input.kind) ? input.kind : "similarity";
  const smoothing =
    typeof input.tpsSmoothing === "number" && Number.isFinite(input.tpsSmoothing)
      ? Math.min(1000, Math.max(0, input.tpsSmoothing))
      : 0;
  return {
    kind,
    allowReflection: input.allowReflection === true,
    tpsSmoothing: smoothing,
    piecewiseClamp: input.piecewiseClamp !== false
  };
}

export function modelKindLabelKey(kind: RegistrationModelKind): string {
  return `model.${kind}`;
}

// ── Small linear algebra helpers ────────────────────────────────

function finitePoint(point: WorkspacePoint | null | undefined): point is WorkspacePoint {
  return point != null && Number.isFinite(point.x) && Number.isFinite(point.y);
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Solve A*X = B with partial-pivot Gaussian elimination. Returns null when singular. */
export function solveLinearMulti(A: number[][], B: number[][]): number[][] | null {
  const n = A.length;
  if (n === 0 || A.some((row) => row.length !== n) || B.length !== n) return null;
  const m = B[0]?.length ?? 0;
  const a = A.map((row) => row.slice());
  const b = B.map((row) => row.slice());
  let maxAbs = 0;
  for (const value of a.flat()) maxAbs = Math.max(maxAbs, Math.abs(value));
  const threshold = Math.max(1e-12, maxAbs * 1e-12);

  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    }
    if (Math.abs(a[pivot][col]) < threshold) return null;
    if (pivot !== col) {
      [a[pivot], a[col]] = [a[col], a[pivot]];
      [b[pivot], b[col]] = [b[col], b[pivot]];
    }
    const pivotValue = a[col][col];
    for (let row = col + 1; row < n; row++) {
      const factor = a[row][col] / pivotValue;
      if (factor === 0) continue;
      for (let k = col; k < n; k++) a[row][k] -= factor * a[col][k];
      for (let k = 0; k < m; k++) b[row][k] -= factor * b[col][k];
    }
  }
  const X: number[][] = Array.from({ length: n }, () => new Array<number>(m).fill(0));
  for (let row = n - 1; row >= 0; row--) {
    for (let k = 0; k < m; k++) {
      let sum = b[row][k];
      for (let col = row + 1; col < n; col++) sum -= a[row][col] * X[col][k];
      X[row][k] = sum / a[row][row];
    }
  }
  return X;
}

export function solveLinearSystem(A: number[][], b: number[]): number[] | null {
  const result = solveLinearMulti(A, b.map((v) => [v]));
  return result ? result.map((row) => row[0]) : null;
}

function invert2x2(a: number, b: number, c: number, d: number): { ia: number; ib: number; ic: number; id: number } | null {
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-14) return null;
  return { ia: d / det, ib: -b / det, ic: -c / det, id: a / det };
}

function normalizePoints(points: WorkspacePoint[]): {
  cx: number;
  cy: number;
  scale: number;
} {
  let cx = 0;
  let cy = 0;
  for (const p of points) {
    cx += p.x;
    cy += p.y;
  }
  cx /= Math.max(1, points.length);
  cy /= Math.max(1, points.length);
  let sum = 0;
  for (const p of points) {
    const dx = p.x - cx;
    const dy = p.y - cy;
    sum += dx * dx + dy * dy;
  }
  const rms = Math.sqrt(sum / Math.max(1, points.length));
  return { cx, cy, scale: rms > 1e-9 ? rms : 1 };
}

function validFitPoints(points: RegistrationModelPoint[]): RegistrationModelPoint[] {
  return points.filter(
    (p) =>
      (p.role ?? "fit") === "fit" &&
      finitePoint(p.ref) &&
      finitePoint(p.move)
  );
}

function signedArea2(a: WorkspacePoint, b: WorkspacePoint, c: WorkspacePoint): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function nonCollinear(points: WorkspacePoint[]): boolean {
  if (points.length < 3) return false;
  const norm = normalizePoints(points);
  let maxArea = 0;
  const first = points[0];
  for (let i = 1; i < points.length - 1; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const area = Math.abs(
        ((points[i].x - first.x) / norm.scale) * ((points[j].y - first.y) / norm.scale) -
          ((points[i].y - first.y) / norm.scale) * ((points[j].x - first.x) / norm.scale)
      );
      if (area > maxArea) maxArea = area;
    }
  }
  return maxArea > 1e-10;
}

function similarityFromMatrix(a: number, _b: number, c: number, _d: number, e: number, f: number): SimilarityModel | null {
  // For both similarity forms A = m00 and B = m10:
  //   no reflection: [[A, -B], [B, A]]
  //   reflection:    [[A,  B], [B, -A]]
  // so the linear part is uniquely reconstructed from row 0 and m10.
  if (![a, c, e, f].every(Number.isFinite) || Math.hypot(a, c) < 1e-14) return null;
  return { kind: "similarity", a, b: c, tx: e, ty: f, reflection: false };
}

// ── Model fitting ───────────────────────────────────────────────

function fitTranslation(points: RegistrationModelPoint[]): FitModelResult {
  if (points.length < 1) return { ok: false, error: "no_points" };
  let tx = 0;
  let ty = 0;
  for (const p of points) {
    tx += p.ref.x - p.move.x;
    ty += p.ref.y - p.move.y;
  }
  return { ok: true, model: { kind: "translation", tx: tx / points.length, ty: ty / points.length } };
}

function fitSimilarity(points: RegistrationModelPoint[], spec: RegistrationModelSpec): FitModelResult {
  if (points.length < 2) return { ok: false, error: "too_few_points" };
  let pcx = 0;
  let pcy = 0;
  let qcx = 0;
  let qcy = 0;
  for (const p of points) {
    pcx += p.move.x;
    pcy += p.move.y;
    qcx += p.ref.x;
    qcy += p.ref.y;
  }
  const n = points.length;
  pcx /= n;
  pcy /= n;
  qcx /= n;
  qcy /= n;
  let den = 0;
  let dot = 0;
  let cross = 0;
  let sumX = 0;
  let sumY = 0;
  for (const p of points) {
    const px = p.move.x - pcx;
    const py = p.move.y - pcy;
    const qx = p.ref.x - qcx;
    const qy = p.ref.y - qcy;
    den += px * px + py * py;
    dot += px * qx + py * qy;
    cross += px * qy - py * qx;
    sumX += px * qx - py * qy;
    sumY += px * qy + py * qx;
  }
  if (den <= 1e-18) return { ok: false, error: "degenerate_points" };

  const candidate = (reflection: boolean): SimilarityModel => {
    const a = (reflection ? sumX : dot) / den;
    const b = (reflection ? sumY : cross) / den;
    const tx = qcx - (reflection ? a * pcx + b * pcy : a * pcx - b * pcy);
    const ty = qcy - (reflection ? b * pcx - a * pcy : b * pcx + a * pcy);
    return { kind: "similarity", a, b, tx, ty, reflection };
  };
  const sse = (model: SimilarityModel): number => {
    let sum = 0;
    for (const p of points) {
      const mapped = applyRegistrationModel({ ...model, kind: "similarity" }, p.move);
      const dx = mapped.x - p.ref.x;
      const dy = mapped.y - p.ref.y;
      sum += dx * dx + dy * dy;
    }
    return sum;
  };

  const normal = candidate(false);
  let best = normal;
  if (spec.allowReflection) {
    const reflected = candidate(true);
    if (sse(reflected) + 1e-9 < sse(normal)) best = reflected;
  }
  if (![best.a, best.b, best.tx, best.ty].every(Number.isFinite)) return { ok: false, error: "fit_failed" };
  return { ok: true, model: best };
}

function fitAffine(points: RegistrationModelPoint[]): FitModelResult {
  if (points.length < 3) return { ok: false, error: "too_few_points" };
  let pcx = 0;
  let pcy = 0;
  let qcx = 0;
  let qcy = 0;
  for (const p of points) {
    pcx += p.move.x;
    pcy += p.move.y;
    qcx += p.ref.x;
    qcy += p.ref.y;
  }
  const n = points.length;
  pcx /= n;
  pcy /= n;
  qcx /= n;
  qcy /= n;
  let suu = 0;
  let suv = 0;
  let svv = 0;
  let sux = 0;
  let svx = 0;
  let suy = 0;
  let svy = 0;
  for (const p of points) {
    const u = p.move.x - pcx;
    const v = p.move.y - pcy;
    const x = p.ref.x - qcx;
    const y = p.ref.y - qcy;
    suu += u * u;
    suv += u * v;
    svv += v * v;
    sux += u * x;
    svx += v * x;
    suy += u * y;
    svy += v * y;
  }
  const det = suu * svv - suv * suv;
  const spread = Math.max(suu, svv, 1);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-10 * spread * spread) {
    return { ok: false, error: "degenerate_points" };
  }
  const a = (sux * svv - svx * suv) / det;
  const b = (svx * suu - sux * suv) / det;
  const d = (suy * svv - svy * suv) / det;
  const e = (svy * suu - suy * suv) / det;
  const c = qcx - a * pcx - b * pcy;
  const f = qcy - d * pcx - e * pcy;
  if (![a, b, c, d, e, f].every(Number.isFinite)) return { ok: false, error: "fit_failed" };
  return { ok: true, model: { kind: "affine", a, b, c, d, e, f } };
}

/** Jacobi eigendecomposition for a small real symmetric matrix. */
function symmetricEigen(matrix: number[][]): { values: number[]; vectors: number[][] } {
  const n = matrix.length;
  const a = matrix.map((row) => row.slice());
  const v: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))
  );
  for (let sweep = 0; sweep < 80; sweep++) {
    let off = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) off += a[i][j] * a[i][j];
    }
    if (off < 1e-24) break;
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = a[p][q];
        if (Math.abs(apq) < 1e-18) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = a[k][p];
          const akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = a[p][k];
          const aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k][p];
          const vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq;
          v[k][q] = s * vkp + c * vkq;
        }
      }
    }
  }
  return { values: a.map((row, i) => row[i]), vectors: v };
}

function multiply3(a: number[], b: number[]): number[] {
  const out = new Array<number>(9).fill(0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let k = 0; k < 3; k++) sum += a[r * 3 + k] * b[k * 3 + c];
      out[r * 3 + c] = sum;
    }
  }
  return out;
}

function fitHomography(points: RegistrationModelPoint[]): FitModelResult {
  if (points.length < 4) return { ok: false, error: "too_few_points" };
  // Reject three collinear moving points: DLT rank is deficient otherwise.
  const moving = points.map((p) => p.move);
  if (moving.length >= 3) {
    let any = false;
    const first = moving[0];
    for (let i = 1; i < moving.length && !any; i++) {
      for (let j = i + 1; j < moving.length; j++) {
        if (Math.abs(signedArea2(first, moving[i], moving[j])) > 1e-9) {
          any = true;
          break;
        }
      }
    }
    if (!any) return { ok: false, error: "degenerate_points" };
  }

  const normalize = (pts: WorkspacePoint[]) => {
    const n = normalizePoints(pts);
    const s = Math.SQRT2 / Math.max(1e-12, Math.sqrt(
      pts.reduce((sum, p) => sum + (p.x - n.cx) ** 2 + (p.y - n.cy) ** 2, 0) / pts.length
    ));
    const scale = Number.isFinite(s) && s > 1e-12 ? s : 1;
    return {
      cx: n.cx,
      cy: n.cy,
      scale,
      points: pts.map((p) => ({ x: (p.x - n.cx) * scale, y: (p.y - n.cy) * scale }))
    };
  };
  const nm = normalize(points.map((p) => p.move));
  const nr = normalize(points.map((p) => p.ref));
  const A: number[][] = [];
  for (let i = 0; i < points.length; i++) {
    const x = nm.points[i].x;
    const y = nm.points[i].y;
    const u = nr.points[i].x;
    const v = nr.points[i].y;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, -u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, -v]);
  }
  const ATA: number[][] = Array.from({ length: 9 }, () => new Array<number>(9).fill(0));
  for (const row of A) {
    for (let i = 0; i < 9; i++) {
      for (let j = 0; j < 9; j++) ATA[i][j] += row[i] * row[j];
    }
  }
  const eigen = symmetricEigen(ATA);
  let smallest = 0;
  for (let i = 1; i < 9; i++) if (eigen.values[i] < eigen.values[smallest]) smallest = i;
  const hn = Array.from({ length: 9 }, (_, i) => eigen.vectors[i][smallest]);

  const tm = [nm.scale, 0, -nm.scale * nm.cx, 0, nm.scale, -nm.scale * nm.cy, 0, 0, 1];
  const trInv = [1 / nr.scale, 0, nr.cx, 0, 1 / nr.scale, nr.cy, 0, 0, 1];
  const H = multiply3(trInv, multiply3(hn, tm));
  let maxAbs = 0;
  for (const value of H) maxAbs = Math.max(maxAbs, Math.abs(value));
  if (!Number.isFinite(maxAbs) || maxAbs < 1e-14) return { ok: false, error: "degenerate_points" };
  if (Math.abs(H[8]) < 1e-10 * maxAbs) return { ok: false, error: "degenerate_homography" };
  const h = H.slice(0, 8).map((value) => value / H[8]);
  if (!h.every(Number.isFinite)) return { ok: false, error: "fit_failed" };
  return { ok: true, model: { kind: "homography", h } };
}

function polynomialTerms(degree: 2 | 3, u: number, v: number): number[] {
  if (degree === 2) return [1, u, v, u * u, u * v, v * v];
  return [1, u, v, u * u, u * v, v * v, u * u * u, u * u * v, u * v * v, v * v * v];
}

function fitPolynomial(points: RegistrationModelPoint[], degree: 2 | 3): FitModelResult {
  const terms = degree === 2 ? 6 : 10;
  if (points.length < terms) return { ok: false, error: "too_few_points" };
  const norm = normalizePoints(points.map((p) => p.move));
  const A: number[][] = [];
  const BX: number[][] = [];
  const BY: number[][] = [];
  for (const p of points) {
    const u = (p.move.x - norm.cx) / norm.scale;
    const v = (p.move.y - norm.cy) / norm.scale;
    const row = polynomialTerms(degree, u, v);
    A.push(row);
    BX.push([p.ref.x]);
    BY.push([p.ref.y]);
  }
  const N: number[][] = Array.from({ length: terms }, () => new Array<number>(terms).fill(0));
  const RX: number[][] = Array.from({ length: terms }, () => [0]);
  const RY: number[][] = Array.from({ length: terms }, () => [0]);
  for (let i = 0; i < A.length; i++) {
    for (let r = 0; r < terms; r++) {
      const ar = A[i][r];
      RX[r][0] += ar * BX[i][0];
      RY[r][0] += ar * BY[i][0];
      for (let c = r; c < terms; c++) N[r][c] += ar * A[i][c];
    }
  }
  for (let r = 0; r < terms; r++) {
    for (let c = 0; c < r; c++) N[r][c] = N[c][r];
  }
  const solX = solveLinearMulti(N, RX);
  if (!solX) return { ok: false, error: "rank_deficient" };
  const solY = solveLinearMulti(N, RY);
  if (!solY) return { ok: false, error: "rank_deficient" };
  const coeffX = solX.map((row) => row[0]);
  const coeffY = solY.map((row) => row[0]);
  if (!coeffX.every(Number.isFinite) || !coeffY.every(Number.isFinite)) {
    return { ok: false, error: "fit_failed" };
  }
  return {
    ok: true,
    model: {
      kind: degree === 2 ? "polynomial2" : "polynomial3",
      degree,
      cx: norm.cx,
      cy: norm.cy,
      sx: norm.scale,
      sy: norm.scale,
      coeffX,
      coeffY
    }
  };
}

function tpsKernel(r2: number): number {
  if (!(r2 > 0)) return 0;
  return 0.5 * r2 * Math.log(r2);
}

function fitTps(points: RegistrationModelPoint[], spec: RegistrationModelSpec): FitModelResult {
  if (points.length < 3) return { ok: false, error: "too_few_points" };
  const moving = points.map((p) => p.move);
  if (!nonCollinear(moving)) return { ok: false, error: "degenerate_points" };
  const n = points.length;
  const norm = normalizePoints(moving);
  const normalized = moving.map((p) => ({
    x: (p.x - norm.cx) / norm.scale,
    y: (p.y - norm.cy) / norm.scale
  }));
  const smoothing =
    typeof spec.tpsSmoothing === "number" && Number.isFinite(spec.tpsSmoothing)
      ? Math.max(0, spec.tpsSmoothing)
      : 0;
  const size = n + 3;
  const M: number[][] = Array.from({ length: size }, () => new Array<number>(size).fill(0));
  const Rhs: number[][] = Array.from({ length: size }, () => [0, 0]);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) {
        M[i][j] = smoothing;
      } else {
        const dx = normalized[i].x - normalized[j].x;
        const dy = normalized[i].y - normalized[j].y;
        M[i][j] = tpsKernel(dx * dx + dy * dy);
      }
    }
    M[i][n] = 1;
    M[i][n + 1] = normalized[i].x;
    M[i][n + 2] = normalized[i].y;
    M[n][i] = 1;
    M[n + 1][i] = normalized[i].x;
    M[n + 2][i] = normalized[i].y;
    Rhs[i][0] = points[i].ref.x;
    Rhs[i][1] = points[i].ref.y;
  }
  const solution = solveLinearMulti(M, Rhs);
  if (!solution) return { ok: false, error: "degenerate_points" };
  const weights = solution.slice(0, n).map((row) => [row[0], row[1]]);
  const affineX = [solution[n][0], solution[n + 1][0], solution[n + 2][0]];
  const affineY = [solution[n][1], solution[n + 1][1], solution[n + 2][1]];
  if (
    !weights.every((w) => Number.isFinite(w[0]) && Number.isFinite(w[1])) ||
    !affineX.every(Number.isFinite) ||
    !affineY.every(Number.isFinite)
  ) {
    return { ok: false, error: "fit_failed" };
  }
  return {
    ok: true,
    model: {
      kind: "tps",
      points: moving.map((p) => ({ x: p.x, y: p.y })),
      cx: norm.cx,
      cy: norm.cy,
      scale: norm.scale,
      affineX,
      affineY,
      weights,
      smoothing
    }
  };
}

// Bowyer-Watson Delaunay triangulation. Returns triangle index triples, CCW.
function delaunayTriangulate(points: WorkspacePoint[]): number[][] {
  const n = points.length;
  if (n < 3) return [];
  const norm = normalizePoints(points);
  const pts = points.map((p) => ({ x: (p.x - norm.cx) / norm.scale, y: (p.y - norm.cy) / norm.scale }));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const dx = maxX - minX || 1;
  const dy = maxY - minY || 1;
  const dmax = Math.max(dx, dy);
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  const all = pts.concat([
    { x: midX - 20 * dmax, y: midY - 20 * dmax },
    { x: midX, y: midY + 20 * dmax },
    { x: midX + 20 * dmax, y: midY - 20 * dmax }
  ]);
  const orient2 = (a: number, b: number, c: number): number =>
    (all[b].x - all[a].x) * (all[c].y - all[a].y) - (all[b].y - all[a].y) * (all[c].x - all[a].x);
  const inCircumcircle = (a: number, b: number, c: number, p: number): boolean => {
    const ax = all[a].x - all[p].x;
    const ay = all[a].y - all[p].y;
    const bx = all[b].x - all[p].x;
    const by = all[b].y - all[p].y;
    const cx = all[c].x - all[p].x;
    const cy = all[c].y - all[p].y;
    const det =
      (ax * ax + ay * ay) * (bx * cy - cx * by) -
      (bx * bx + by * by) * (ax * cy - cx * ay) +
      (cx * cx + cy * cy) * (ax * by - bx * ay);
    const orientation = orient2(a, b, c);
    return orientation > 0 ? det > 1e-12 : det < -1e-12;
  };
  let triangles: number[][] = [[n, n + 1, n + 2]];
  for (let i = 0; i < n; i++) {
    const bad: number[][] = [];
    const good: number[][] = [];
    for (const tri of triangles) {
      if (inCircumcircle(tri[0], tri[1], tri[2], i)) bad.push(tri);
      else good.push(tri);
    }
    const edges = new Map<string, [number, number]>();
    for (const tri of bad) {
      const pairs: Array<[number, number]> = [
        [tri[0], tri[1]],
        [tri[1], tri[2]],
        [tri[2], tri[0]]
      ];
      for (const [a, b] of pairs) {
        const key = a < b ? `${a}:${b}` : `${b}:${a}`;
        if (edges.has(key)) edges.delete(key);
        else edges.set(key, [a, b]);
      }
    }
    triangles = good;
    for (const [a, b] of edges.values()) {
      if (orient2(a, b, i) < 0) triangles.push([b, a, i]);
      else triangles.push([a, b, i]);
    }
  }
  return triangles
    .filter((tri) => tri.every((index) => index < n))
    .filter((tri) => Math.abs(orient2(tri[0], tri[1], tri[2])) > 1e-14)
    .map((tri) => (orient2(tri[0], tri[1], tri[2]) < 0 ? [tri[0], tri[2], tri[1]] : tri));
}

function affineFromTriangles(
  p0: WorkspacePoint,
  p1: WorkspacePoint,
  p2: WorkspacePoint,
  q0: WorkspacePoint,
  q1: WorkspacePoint,
  q2: WorkspacePoint
): AffineModel | null {
  const ux = p1.x - p0.x;
  const uy = p1.y - p0.y;
  const vx = p2.x - p0.x;
  const vy = p2.y - p0.y;
  const det = ux * vy - uy * vx;
  if (Math.abs(det) < 1e-14) return null;
  const dx = q1.x - q0.x;
  const dy = q1.y - q0.y;
  const ex = q2.x - q0.x;
  const ey = q2.y - q0.y;
  const a = (dx * vy - ex * uy) / det;
  const b = (-dx * vx + ex * ux) / det;
  const d = (dy * vy - ey * uy) / det;
  const e = (-dy * vx + ey * ux) / det;
  const c = q0.x - a * p0.x - b * p0.y;
  const f = q0.y - d * p0.x - e * p0.y;
  if (![a, b, c, d, e, f].every(Number.isFinite)) return null;
  return { kind: "affine", a, b, c, d, e, f };
}

function fitPiecewiseAffine(points: RegistrationModelPoint[], spec: RegistrationModelSpec): FitModelResult {
  if (points.length < 3) return { ok: false, error: "too_few_points" };
  const vertices: WorkspacePoint[] = [];
  const refs: WorkspacePoint[] = [];
  for (const p of points) {
    if (vertices.some((v) => Math.hypot(v.x - p.move.x, v.y - p.move.y) < 1e-9)) continue;
    vertices.push({ x: p.move.x, y: p.move.y });
    refs.push({ x: p.ref.x, y: p.ref.y });
  }
  if (vertices.length < 3 || !nonCollinear(vertices)) return { ok: false, error: "degenerate_points" };
  const triples = delaunayTriangulate(vertices);
  if (triples.length === 0) return { ok: false, error: "delaunay_failed" };
  const triangles: PiecewiseTriangle[] = [];
  for (const [a, b, c] of triples) {
    const matrix = affineFromTriangles(
      vertices[a],
      vertices[b],
      vertices[c],
      refs[a],
      refs[b],
      refs[c]
    );
    if (matrix) triangles.push({ a, b, c, matrix });
  }
  if (triangles.length === 0) return { ok: false, error: "delaunay_failed" };
  return {
    ok: true,
    model: {
      kind: "piecewiseAffine",
      vertices,
      triangles,
      clamp: spec.piecewiseClamp !== false
    }
  };
}

/** Fit a registration model from the control points whose role is `fit`. */
export function fitRegistrationModel(
  spec: RegistrationModelSpec,
  points: RegistrationModelPoint[]
): FitModelResult {
  const normalized = normalizeModelSpec(spec);
  const fit = validFitPoints(points);
  if (fit.length === 0) return { ok: false, error: "no_points" };
  switch (normalized.kind) {
    case "translation":
      return fitTranslation(fit);
    case "similarity":
      return fitSimilarity(fit, normalized);
    case "affine":
      return fitAffine(fit);
    case "homography":
      return fitHomography(fit);
    case "polynomial2":
      return fitPolynomial(fit, 2);
    case "polynomial3":
      return fitPolynomial(fit, 3);
    case "tps":
      return fitTps(fit, normalized);
    case "piecewiseAffine":
      return fitPiecewiseAffine(fit, normalized);
    default:
      return { ok: false, error: "unknown_model" };
  }
}

// ── Forward evaluation ──────────────────────────────────────────

function affineApply(m: AffineModel, p: WorkspacePoint): WorkspacePoint {
  return {
    x: m.a * p.x + m.b * p.y + m.c,
    y: m.d * p.x + m.e * p.y + m.f
  };
}

function similarityApply(m: SimilarityModel, p: WorkspacePoint): WorkspacePoint {
  return {
    x: m.a * p.x + (m.reflection ? m.b : -m.b) * p.y + m.tx,
    y: m.b * p.x + (m.reflection ? -m.a : m.a) * p.y + m.ty
  };
}

export function homographyApply(h: number[], p: WorkspacePoint): WorkspacePoint | null {
  const den = h[6] * p.x + h[7] * p.y + 1;
  if (!Number.isFinite(den) || Math.abs(den) < 1e-12) return null;
  const x = (h[0] * p.x + h[1] * p.y + h[2]) / den;
  const y = (h[3] * p.x + h[4] * p.y + h[5]) / den;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

function polynomialApply(m: PolynomialModel, p: WorkspacePoint): WorkspacePoint {
  const u = (p.x - m.cx) / m.sx;
  const v = (p.y - m.cy) / m.sy;
  const terms = polynomialTerms(m.degree, u, v);
  let x = 0;
  let y = 0;
  for (let i = 0; i < terms.length; i++) {
    x += (m.coeffX[i] ?? 0) * terms[i];
    y += (m.coeffY[i] ?? 0) * terms[i];
  }
  return { x, y };
}

function tpsApply(m: TpsModel, p: WorkspacePoint): WorkspacePoint {
  const u = (p.x - m.cx) / m.scale;
  const v = (p.y - m.cy) / m.scale;
  let x = m.affineX[0] + m.affineX[1] * u + m.affineX[2] * v;
  let y = m.affineY[0] + m.affineY[1] * u + m.affineY[2] * v;
  for (let i = 0; i < m.points.length; i++) {
    const dx = u - (m.points[i].x - m.cx) / m.scale;
    const dy = v - (m.points[i].y - m.cy) / m.scale;
    const kernel = tpsKernel(dx * dx + dy * dy);
    if (kernel === 0) continue;
    x += m.weights[i][0] * kernel;
    y += m.weights[i][1] * kernel;
  }
  return { x, y };
}

function barycentric(p: WorkspacePoint, a: WorkspacePoint, b: WorkspacePoint, c: WorkspacePoint): [number, number, number] | null {
  const v0x = b.x - a.x;
  const v0y = b.y - a.y;
  const v1x = c.x - a.x;
  const v1y = c.y - a.y;
  const v2x = p.x - a.x;
  const v2y = p.y - a.y;
  const den = v0x * v1y - v1x * v0y;
  if (Math.abs(den) < 1e-14) return null;
  const v = (v2x * v1y - v1x * v2y) / den;
  const w = (v0x * v2y - v2x * v0y) / den;
  return [1 - v - w, v, w];
}

function pointInTriangle(p: WorkspacePoint, a: WorkspacePoint, b: WorkspacePoint, c: WorkspacePoint, eps = 1e-9): boolean {
  const bary = barycentric(p, a, b, c);
  if (!bary) return false;
  return bary[0] >= -eps && bary[1] >= -eps && bary[2] >= -eps;
}

function closestPointOnSegment(p: WorkspacePoint, a: WorkspacePoint, b: WorkspacePoint): WorkspacePoint {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 <= 1e-20) return a;
  const t = clampNumber(((p.x - a.x) * dx + (p.y - a.y) * dy) / len2, 0, 1);
  return { x: a.x + dx * t, y: a.y + dy * t };
}

function triangleDistanceSq(p: WorkspacePoint, a: WorkspacePoint, b: WorkspacePoint, c: WorkspacePoint): number {
  if (pointInTriangle(p, a, b, c)) return 0;
  const candidates = [
    closestPointOnSegment(p, a, b),
    closestPointOnSegment(p, b, c),
    closestPointOnSegment(p, c, a)
  ];
  let best = Infinity;
  for (const q of candidates) {
    const dx = p.x - q.x;
    const dy = p.y - q.y;
    best = Math.min(best, dx * dx + dy * dy);
  }
  return best;
}

function piecewiseApply(m: PiecewiseAffineModel, p: WorkspacePoint): WorkspacePoint {
  for (const tri of m.triangles) {
    const a = m.vertices[tri.a];
    const b = m.vertices[tri.b];
    const c = m.vertices[tri.c];
    if (pointInTriangle(p, a, b, c)) return affineApply(tri.matrix, p);
  }
  // Extrapolation fallback: nearest moving triangle, optionally clamped to it.
  let nearest = m.triangles[0];
  let bestDist = Infinity;
  for (const tri of m.triangles) {
    const d = triangleDistanceSq(p, m.vertices[tri.a], m.vertices[tri.b], m.vertices[tri.c]);
    if (d < bestDist) {
      bestDist = d;
      nearest = tri;
    }
  }
  if (!m.clamp) return affineApply(nearest.matrix, p);
  const a = m.vertices[nearest.a];
  const b = m.vertices[nearest.b];
  const c = m.vertices[nearest.c];
  const bary = barycentric(p, a, b, c) ?? [1 / 3, 1 / 3, 1 / 3];
  // Euclidean projection on the triangle is approximated by clamping barycentrics.
  const clamped = bary.map((v) => clampNumber(v, 0, 1));
  const sum = clamped[0] + clamped[1] + clamped[2];
  const w = clamped.map((v) => v / (sum || 1));
  const projected = {
    x: a.x * w[0] + b.x * w[1] + c.x * w[2],
    y: a.y * w[0] + b.y * w[1] + c.y * w[2]
  };
  return affineApply(nearest.matrix, projected);
}

/** Apply a fitted model to a native moving-space point. */
export function applyRegistrationModel(model: RegistrationModel, p: WorkspacePoint): WorkspacePoint {
  switch (model.kind) {
    case "translation":
      return { x: p.x + model.tx, y: p.y + model.ty };
    case "similarity":
      return similarityApply(model, p);
    case "affine":
      return affineApply(model, p);
    case "homography":
      return homographyApply(model.h, p) ?? { x: NaN, y: NaN };
    case "polynomial2":
    case "polynomial3":
      return polynomialApply(model, p);
    case "tps":
      return tpsApply(model, p);
    case "piecewiseAffine":
      return piecewiseApply(model, p);
  }
}

/** Local Jacobian of the forward model at p (central finite differences with boundary fallback). */
export function registrationModelJacobian(
  model: RegistrationModel,
  p: WorkspacePoint,
  h = 1e-3
): { a: number; b: number; c: number; d: number } {
  const step = Math.max(1e-4, h);
  const x0 = applyRegistrationModel(model, { x: p.x - step, y: p.y });
  const x1 = applyRegistrationModel(model, { x: p.x + step, y: p.y });
  const y0 = applyRegistrationModel(model, { x: p.x, y: p.y - step });
  const y1 = applyRegistrationModel(model, { x: p.x, y: p.y + step });
  return {
    a: (x1.x - x0.x) / (2 * step),
    b: (y1.x - y0.x) / (2 * step),
    c: (x1.y - x0.y) / (2 * step),
    d: (y1.y - y0.y) / (2 * step)
  };
}

export function registrationModelDet(model: RegistrationModel, p: WorkspacePoint): number {
  if (model.kind === "translation") return 1;
  if (model.kind === "similarity") return model.reflection ? -(model.a * model.a + model.b * model.b) : model.a * model.a + model.b * model.b;
  if (model.kind === "affine") return model.a * model.e - model.b * model.d;
  if (model.kind === "homography") {
    const den = model.h[6] * p.x + model.h[7] * p.y + 1;
    if (Math.abs(den) < 1e-12) return 0;
    // Determinant of the full 3x3 divided by denominator^3.
    const h = model.h;
    const det3 =
      h[0] * (h[4] - h[5] * h[7]) -
      h[1] * (h[3] - h[5] * h[6]) +
      h[2] * (h[3] * h[7] - h[4] * h[6]);
    return det3 / (den * den * den);
  }
  if (model.kind === "piecewiseAffine") {
    for (const tri of model.triangles) {
      if (pointInTriangle(p, model.vertices[tri.a], model.vertices[tri.b], model.vertices[tri.c])) {
        return tri.matrix.a * tri.matrix.e - tri.matrix.b * tri.matrix.d;
      }
    }
    const tri = model.triangles[0];
    return tri ? tri.matrix.a * tri.matrix.e - tri.matrix.b * tri.matrix.d : 0;
  }
  const j = registrationModelJacobian(model, p);
  return j.a * j.d - j.b * j.c;
}

// ── Inverse mapping ─────────────────────────────────────────────

function invertAffineParams(m: AffineModel): AffineModel | null {
  const inv = invert2x2(m.a, m.b, m.d, m.e);
  if (!inv) return null;
  const c = -(inv.ia * m.c + inv.ib * m.f);
  const f = -(inv.ic * m.c + inv.id * m.f);
  return { kind: "affine", a: inv.ia, b: inv.ib, c, d: inv.ic, e: inv.id, f };
}

/** Apply inverse of an affine model directly. */
export function invertAffine(model: AffineModel, q: WorkspacePoint): WorkspacePoint | null {
  const inv = invertAffineParams(model);
  return inv ? affineApply(inv, q) : null;
}

export function invertHomography(h: number[], q: WorkspacePoint): WorkspacePoint | null {
  const H = [
    h[0], h[1], h[2],
    h[3], h[4], h[5],
    h[6], h[7], 1
  ];
  // Adjugate (cofactor transpose).
  const adj = [
    H[4] * H[8] - H[5] * H[7], H[2] * H[7] - H[1] * H[8], H[1] * H[5] - H[2] * H[4],
    H[5] * H[6] - H[3] * H[8], H[0] * H[8] - H[2] * H[6], H[2] * H[3] - H[0] * H[5],
    H[3] * H[7] - H[4] * H[6], H[1] * H[6] - H[0] * H[7], H[0] * H[4] - H[1] * H[3]
  ];
  const den = adj[6] * q.x + adj[7] * q.y + adj[8];
  if (!Number.isFinite(den) || Math.abs(den) < 1e-14) return null;
  const x = (adj[0] * q.x + adj[1] * q.y + adj[2]) / den;
  const y = (adj[3] * q.x + adj[4] * q.y + adj[5]) / den;
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

function initialInverseSeed(model: RegistrationModel, q: WorkspacePoint): WorkspacePoint {
  if (model.kind === "polynomial2" || model.kind === "polynomial3") {
    // Invert the affine part at the polynomial origin (normalized u,v).
    const a = model.coeffX[1] ?? 0;
    const b = model.coeffX[2] ?? 0;
    const c = model.coeffY[1] ?? 0;
    const d = model.coeffY[2] ?? 0;
    const x = q.x - (model.coeffX[0] ?? 0);
    const y = q.y - (model.coeffY[0] ?? 0);
    const inv = invert2x2(a, b, c, d);
    if (inv) {
      const u = inv.ia * x + inv.ib * y;
      const v = inv.ic * x + inv.id * y;
      return { x: model.cx + u * model.sx, y: model.cy + v * model.sy };
    }
    return { x: model.cx, y: model.cy };
  }
  if (model.kind === "tps") {
    const a = model.affineX[1];
    const b = model.affineX[2];
    const c = model.affineY[1];
    const d = model.affineY[2];
    const x = q.x - model.affineX[0];
    const y = q.y - model.affineY[0];
    const inv = invert2x2(a, b, c, d);
    if (inv) {
      const u = inv.ia * x + inv.ib * y;
      const v = inv.ic * x + inv.id * y;
      return { x: model.cx + u * model.scale, y: model.cy + v * model.scale };
    }
    return model.points.length ? { ...model.points[0] } : { x: 0, y: 0 };
  }
  return { x: 0, y: 0 };
}

/**
 * Numerical inverse via damped Newton for polynomial/TPS models. Returns null
 * when the iteration does not converge inside the bounded iteration budget.
 */
export function invertNonlinearModel(
  model: RegistrationModel,
  q: WorkspacePoint,
  options: { maxIterations?: number; tolerance?: number; seed?: WorkspacePoint } = {}
): WorkspacePoint | null {
  const maxIterations = options.maxIterations ?? 40;
  const tolerance = options.tolerance ?? 1e-6;
  let p = options.seed ? { ...options.seed } : initialInverseSeed(model, q);
  let residualNorm = Infinity;
  for (let iter = 0; iter < maxIterations; iter++) {
    const mapped = applyRegistrationModel(model, p);
    if (!Number.isFinite(mapped.x) || !Number.isFinite(mapped.y)) return null;
    const rx = mapped.x - q.x;
    const ry = mapped.y - q.y;
    residualNorm = Math.hypot(rx, ry);
    if (!Number.isFinite(residualNorm)) return null;
    if (residualNorm <= tolerance) return p;
    const h = Math.max(1e-4, Math.min(0.5, residualNorm * 1e-2));
    const j = registrationModelJacobian(model, p, h);
    const inv = invert2x2(j.a, j.b, j.c, j.d);
    if (!inv) return null;
    const dx = -(inv.ia * rx + inv.ib * ry);
    const dy = -(inv.ic * rx + inv.id * ry);
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
    let alpha = 1;
    let accepted = false;
    for (let line = 0; line < 14; line++) {
      const next = { x: p.x + dx * alpha, y: p.y + dy * alpha };
      const nextMapped = applyRegistrationModel(model, next);
      const nextNorm = Math.hypot(nextMapped.x - q.x, nextMapped.y - q.y);
      if (Number.isFinite(nextNorm) && nextNorm < residualNorm) {
        p = next;
        accepted = true;
        break;
      }
      alpha *= 0.5;
    }
    if (!accepted) {
      // A tiny residual may just be floating point noise; accept convergence.
      return residualNorm <= Math.max(tolerance * 10, 1e-4) ? p : null;
    }
  }
  return residualNorm <= tolerance * 10 ? p : null;
}

function invertPiecewise(model: PiecewiseAffineModel, q: WorkspacePoint): WorkspacePoint | null {
  for (const tri of model.triangles) {
    const ref0 = affineApply(tri.matrix, model.vertices[tri.a]);
    const ref1 = affineApply(tri.matrix, model.vertices[tri.b]);
    const ref2 = affineApply(tri.matrix, model.vertices[tri.c]);
    if (pointInTriangle(q, ref0, ref1, ref2)) {
      return invertAffine(tri.matrix, q);
    }
  }
  // Extrapolation fallback: nearest reference triangle.
  let nearest: PiecewiseTriangle | null = null;
  let best = Infinity;
  for (const tri of model.triangles) {
    const ref0 = affineApply(tri.matrix, model.vertices[tri.a]);
    const ref1 = affineApply(tri.matrix, model.vertices[tri.b]);
    const ref2 = affineApply(tri.matrix, model.vertices[tri.c]);
    const d = triangleDistanceSq(q, ref0, ref1, ref2);
    if (d < best) {
      best = d;
      nearest = tri;
    }
  }
  if (!nearest) return null;
  if (!model.clamp) return invertAffine(nearest.matrix, q);
  const ref0 = affineApply(nearest.matrix, model.vertices[nearest.a]);
  const ref1 = affineApply(nearest.matrix, model.vertices[nearest.b]);
  const ref2 = affineApply(nearest.matrix, model.vertices[nearest.c]);
  const bary = barycentric(q, ref0, ref1, ref2) ?? [1 / 3, 1 / 3, 1 / 3];
  const clamped = bary.map((v) => clampNumber(v, 0, 1));
  const sum = clamped[0] + clamped[1] + clamped[2] || 1;
  const mapped = {
    x: ref0.x * (clamped[0] / sum) + ref1.x * (clamped[1] / sum) + ref2.x * (clamped[2] / sum),
    y: ref0.y * (clamped[0] / sum) + ref1.y * (clamped[1] / sum) + ref2.y * (clamped[2] / sum)
  };
  return invertAffine(nearest.matrix, mapped);
}

/**
 * Invert a model at a reference-frame point. Returns moving native
 * coordinates, or null when the point has no finite/defined inverse.
 */
export function invertRegistrationModel(
  model: RegistrationModel,
  q: WorkspacePoint,
  options: { maxIterations?: number; tolerance?: number } = {}
): WorkspacePoint | null {
  if (!finitePoint(q)) return null;
  let result: WorkspacePoint | null;
  switch (model.kind) {
    case "translation":
      result = { x: q.x - model.tx, y: q.y - model.ty };
      break;
    case "similarity": {
      const x = q.x - model.tx;
      const y = q.y - model.ty;
      const M = model.reflection
        ? [model.a, model.b, model.b, -model.a]
        : [model.a, -model.b, model.b, model.a];
      const inv = invert2x2(M[0], M[1], M[2], M[3]);
      result = inv ? { x: inv.ia * x + inv.ib * y, y: inv.ic * x + inv.id * y } : null;
      break;
    }
    case "affine":
      result = invertAffine(model, q);
      break;
    case "homography":
      result = invertHomography(model.h, q);
      break;
    case "polynomial2":
    case "polynomial3":
    case "tps":
      result = invertNonlinearModel(model, q, options);
      break;
    case "piecewiseAffine":
      result = invertPiecewise(model, q);
      break;
    default:
      result = null;
  }
  return result && finitePoint(result) ? result : null;
}

/** Direct inverse with a name that reads naturally in renderers. */
export function inverseMapRegistrationModel(
  model: RegistrationModel,
  referencePoint: WorkspacePoint,
  options: { maxIterations?: number; tolerance?: number } = {}
): WorkspacePoint | null {
  return invertRegistrationModel(model, referencePoint, options);
}

// ── Bounds / fingerprints / statistics ──────────────────────────

/** Sample the moving image border through a model to estimate transformed bounds. */
export function transformedBoundsForModel(
  model: RegistrationModel,
  width: number,
  height: number,
  samples = 32
): { x: number; y: number; width: number; height: number } | null {
  const pts: WorkspacePoint[] = [];
  const n = Math.max(2, samples);
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pts.push({ x: t * width, y: 0 });
    pts.push({ x: t * width, y: height });
    pts.push({ x: 0, y: t * height });
    pts.push({ x: width, y: t * height });
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let finite = 0;
  for (const pt of pts) {
    const mapped = applyRegistrationModel(model, pt);
    if (!Number.isFinite(mapped.x) || !Number.isFinite(mapped.y)) continue;
    finite++;
    minX = Math.min(minX, mapped.x);
    minY = Math.min(minY, mapped.y);
    maxX = Math.max(maxX, mapped.x);
    maxY = Math.max(maxY, mapped.y);
  }
  if (!finite) return null;
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function modelFingerprint(model: RegistrationModel | null | undefined, spec?: RegistrationModelSpec): string {
  const payload = JSON.stringify({ m: model ?? null, s: spec ? normalizeModelSpec(spec) : null });
  // Compact deterministic hash (FNV-1a 32-bit, two seeds) is enough for caches.
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < payload.length; i++) {
    const c = payload.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16)}${(h2 >>> 0).toString(16)}:${payload.length}`;
}

/** Signature of the points that contributed to a fit, used for stale detection. */
export function fitPointsSignature(points: RegistrationModelPoint[], spec?: RegistrationModelSpec): string {
  const fit = points
    .map((p, index) => ({
      id: p.id ?? `#${index}`,
      role: p.role ?? "fit",
      ref: p.ref,
      move: p.move
    }))
    .filter((p) => p.role === "fit" && finitePoint(p.ref) && finitePoint(p.move))
    .map((p) => [p.id, p.ref.x, p.ref.y, p.move.x, p.move.y]);
  return modelFingerprint(null, spec).split(":")[0] + ":" + JSON.stringify(fit);
}

export function legacySimilarityFromTransform(transform: WorkspaceTransform): SimilarityModel {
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
  const det = a * d - b * c;
  // Both similarity forms share A = m00 and B = m10.
  return { kind: "similarity", a, b: c, tx: e, ty: f, reflection: det < 0 };
}

export type RegistrationWarningCode =
  | "no_check_points"
  | "foldover"
  | "extrapolation"
  | "reflection"
  | "local_scale_distortion"
  | "high_residual"
  | "degenerate_model";

export interface RegistrationWarning {
  code: RegistrationWarningCode;
  severity: "info" | "warn" | "error";
  value?: number;
}

export interface RegistrationResidual {
  id: string;
  index: number;
  role: ControlPointRole;
  ref: WorkspacePoint;
  move: WorkspacePoint;
  mapped: WorkspacePoint | null;
  dx: number;
  dy: number;
  error: number;
}

export interface RegistrationStats {
  count: number;
  fitCount: number;
  checkCount: number;
  disabledCount: number;
  /** All enabled points (fit + check), in reference native pixels (or calibrated µm). */
  rmse: number;
  mean: number;
  median: number;
  max: number;
  p95: number;
  fitRms: number;
  fitCountUsed: number;
  checkRms: number;
  checkCountUsed: number;
  looRms: number | null;
  looCount: number;
  looHint: string | null;
  residuals: RegistrationResidual[];
  localScaleMin: number;
  localScaleMax: number;
  foldoverCount: number;
  extrapolationCount: number;
  extrapolationFraction: number;
  reflected: boolean;
  pixelSizeUm: number | null;
  rmseUm: number | null;
  meanUm: number | null;
  medianUm: number | null;
  maxUm: number | null;
  p95Um: number | null;
  fitRmsUm: number | null;
  checkRmsUm: number | null;
  looRmsUm: number | null;
  warnings: RegistrationWarning[];
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function modelExtrapolationInfo(
  model: RegistrationModel,
  points: RegistrationModelPoint[]
): { count: number; total: number; foldover: number } {
  let count = 0;
  let total = 0;
  let foldover = 0;
  const active = points.filter((p) => (p.role ?? "fit") !== "disabled" && finitePoint(p.ref) && finitePoint(p.move));
  if (model.kind === "piecewiseAffine") {
    for (const p of active) {
      total++;
      let inside = false;
      for (const tri of model.triangles) {
        if (pointInTriangle(p.move, model.vertices[tri.a], model.vertices[tri.b], model.vertices[tri.c])) {
          inside = true;
          break;
        }
      }
      if (!inside) count++;
    }
    // Orientation comparison relative to the dominant (majority) orientation.
    // A consistent mirrored mapping therefore counts as intentional reflection,
    // not foldover, while individual inverted triangles are flagged.
    const votes: number[] = [];
    for (const tri of model.triangles) {
      const moveArea = signedArea2(model.vertices[tri.a], model.vertices[tri.b], model.vertices[tri.c]);
      const q0 = affineApply(tri.matrix, model.vertices[tri.a]);
      const q1 = affineApply(tri.matrix, model.vertices[tri.b]);
      const q2 = affineApply(tri.matrix, model.vertices[tri.c]);
      const refArea = signedArea2(q0, q1, q2);
      if (Math.abs(moveArea) > 1e-10 && Math.abs(refArea) > 1e-10) votes.push(Math.sign(refArea) * Math.sign(moveArea));
    }
    let balance = 0;
    for (const vote of votes) balance += vote;
    const globalSign = balance >= 0 ? 1 : -1;
    for (const tri of model.triangles) {
      const moveArea = signedArea2(model.vertices[tri.a], model.vertices[tri.b], model.vertices[tri.c]);
      const q0 = affineApply(tri.matrix, model.vertices[tri.a]);
      const q1 = affineApply(tri.matrix, model.vertices[tri.b]);
      const q2 = affineApply(tri.matrix, model.vertices[tri.c]);
      const refArea = signedArea2(q0, q1, q2);
      if (Math.abs(moveArea) > 1e-10 && Math.abs(refArea) > 1e-10 && Math.sign(refArea) !== Math.sign(moveArea) * globalSign) {
        foldover++;
      }
    }
  }
  return { count, total, foldover };
}

function foldoverFromJacobian(model: RegistrationModel, points: RegistrationModelPoint[]): number {
  if (model.kind === "piecewiseAffine") return 0; // handled by orientation check
  const active = points.filter((p) => (p.role ?? "fit") !== "disabled" && finitePoint(p.ref) && finitePoint(p.move));
  if (active.length === 0) return 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of active) {
    minX = Math.min(minX, p.move.x);
    minY = Math.min(minY, p.move.y);
    maxX = Math.max(maxX, p.move.x);
    maxY = Math.max(maxY, p.move.y);
  }
  const padX = Math.max(1, (maxX - minX) * 0.25);
  const padY = Math.max(1, (maxY - minY) * 0.25);
  minX -= padX;
  maxX += padX;
  minY -= padY;
  maxY += padY;
  const dets: number[] = [];
  const grid = 9;
  for (let gy = 0; gy < grid; gy++) {
    for (let gx = 0; gx < grid; gx++) {
      const p = {
        x: minX + ((maxX - minX) * gx) / (grid - 1),
        y: minY + ((maxY - minY) * gy) / (grid - 1)
      };
      if (model.kind === "homography") {
        const den = model.h[6] * p.x + model.h[7] * p.y + 1;
        if (Math.abs(den) < 1e-6) return Math.max(1, dets.length);
      }
      const det = registrationModelDet(model, p);
      if (!Number.isFinite(det)) return 1;
      if (Math.abs(det) > 1e-12) dets.push(det);
    }
  }
  if (dets.length < 2) return 0;
  const hasPos = dets.some((d) => d > 0);
  const hasNeg = dets.some((d) => d < 0);
  return hasPos && hasNeg ? 1 : 0;
}

/**
 * Compute residual statistics and honest warnings for a fitted model.
 * Roles: fit points contribute to fitRms/LOO, check points only to checkRms
 * (independent validation), disabled points are ignored.
 */
export function computeRegistrationStats(
  model: RegistrationModel,
  spec: RegistrationModelSpec,
  points: RegistrationModelPoint[],
  options: { pixelSizeUm?: number | null; loo?: boolean; highResidualPx?: number } = {}
): RegistrationStats {
  const residuals: RegistrationResidual[] = [];
  const errors: number[] = [];
  const fitErrors: number[] = [];
  const checkErrors: number[] = [];
  const fitPointsForLoo: RegistrationModelPoint[] = [];
  let disabledCount = 0;
  let foldoverCount = foldoverFromJacobian(model, points);
  const extrap = modelExtrapolationInfo(model, points);
  foldoverCount = Math.max(foldoverCount, extrap.foldover);
  const extrapolationCount = extrap.count;

  const enabled = points
    .map((p, index) => ({ p, index }))
    .filter(({ p }) => (p.role ?? "fit") !== "disabled");
  for (const { p, index } of enabled) {
    if (!finitePoint(p.ref) || !finitePoint(p.move)) continue;
    const role = p.role ?? "fit";
    const mappedRaw = applyRegistrationModel(model, p.move);
    const mapped = finitePoint(mappedRaw) ? mappedRaw : null;
    const dx = mapped ? mapped.x - p.ref.x : NaN;
    const dy = mapped ? mapped.y - p.ref.y : NaN;
    const error = mapped ? Math.hypot(dx, dy) : Infinity;
    residuals.push({
      id: p.id ?? `#${index}`,
      index,
      role,
      ref: { ...p.ref },
      move: { ...p.move },
      mapped,
      dx,
      dy,
      error
    });
    if (!Number.isFinite(error)) continue;
    errors.push(error);
    if (role === "fit") {
      fitErrors.push(error);
      fitPointsForLoo.push(p);
    } else if (role === "check") {
      checkErrors.push(error);
    }
  }
  disabledCount = points.filter((p) => (p.role ?? "fit") === "disabled").length;
  const rms = (list: number[]): number =>
    list.length ? Math.sqrt(list.reduce((sum, value) => sum + value * value, 0) / list.length) : 0;
  const sorted = [...errors].sort((a, b) => a - b);
  const maxError = sorted.length ? sorted[sorted.length - 1] : 0;
  const p95Error = percentile(sorted, 95);
  const rmse = rms(errors);
  const mean = errors.length ? errors.reduce((sum, value) => sum + value, 0) / errors.length : 0;
  const median = sorted.length
    ? sorted.length % 2 === 1
      ? sorted[(sorted.length - 1) / 2]
      : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2
    : 0;
  const fitRms = rms(fitErrors);
  const checkRms = rms(checkErrors);

  let looRms: number | null = null;
  let looCount = 0;
  let looHint: string | null = null;
  if (options.loo) {
    if (fitPointsForLoo.length < 3) {
      looHint = "too_few_points";
    } else if (fitPointsForLoo.length > 64) {
      looHint = "too_many_points";
    } else {
      let sumSq = 0;
      for (let i = 0; i < fitPointsForLoo.length; i++) {
        const subset = fitPointsForLoo.filter((_, index) => index !== i);
        const fitted = fitRegistrationModel(spec, subset);
        if (!fitted.ok) continue;
        const mapped = applyRegistrationModel(fitted.model, fitPointsForLoo[i].move);
        if (!finitePoint(mapped)) continue;
        const dx = mapped.x - fitPointsForLoo[i].ref.x;
        const dy = mapped.y - fitPointsForLoo[i].ref.y;
        sumSq += dx * dx + dy * dy;
        looCount++;
      }
      if (looCount > 0) looRms = Math.sqrt(sumSq / looCount);
      else looHint = "fit_failed";
    }
  }

  // Local scale over the active point set plus the control hull centre.
  let minScale = Infinity;
  let maxScale = 0;
  const samplePoints = residuals.map((r) => r.move);
  if (samplePoints.length) {
    const norm = normalizePoints(samplePoints);
    samplePoints.push({ x: norm.cx, y: norm.cy });
  }
  for (const p of samplePoints) {
    const det = registrationModelDet(model, p);
    if (!Number.isFinite(det)) continue;
    const scale = Math.sqrt(Math.abs(det));
    if (!Number.isFinite(scale)) continue;
    minScale = Math.min(minScale, scale);
    maxScale = Math.max(maxScale, scale);
  }
  if (!Number.isFinite(minScale) || maxScale === 0) {
    minScale = 0;
    maxScale = 0;
  }
  const reflected = registrationModelDet(model, samplePoints[0] ?? { x: 0, y: 0 }) < 0;

  const scaleRatio = minScale > 1e-9 ? maxScale / minScale : maxScale > 0 ? Infinity : 1;
  const highResidualPx = options.highResidualPx ?? 2;
  const warnings: RegistrationWarning[] = [];
  if (checkErrors.length === 0) warnings.push({ code: "no_check_points", severity: "info" });
  if (foldoverCount > 0) warnings.push({ code: "foldover", severity: "warn", value: foldoverCount });
  if (extrapolationCount > 0) {
    warnings.push({
      code: "extrapolation",
      severity: "warn",
      value: extrap.total ? extrapolationCount / extrap.total : 0
    });
  }
  if (reflected) warnings.push({ code: "reflection", severity: "info" });
  if (!Number.isFinite(scaleRatio) || scaleRatio > 2.5) {
    warnings.push({ code: "local_scale_distortion", severity: "warn", value: scaleRatio });
  }
  if (fitRms > highResidualPx) warnings.push({ code: "high_residual", severity: "warn", value: fitRms });
  if (maxScale === 0 && residuals.length > 0) warnings.push({ code: "degenerate_model", severity: "error" });

  const pixelSizeUm =
    typeof options.pixelSizeUm === "number" && Number.isFinite(options.pixelSizeUm) && options.pixelSizeUm > 0
      ? options.pixelSizeUm
      : null;
  const toUm = (value: number): number | null => (pixelSizeUm === null ? null : value * pixelSizeUm);

  return {
    count: errors.length,
    fitCount: fitErrors.length,
    checkCount: checkErrors.length,
    disabledCount,
    rmse,
    mean,
    median,
    max: maxError,
    p95: p95Error,
    fitRms,
    fitCountUsed: fitErrors.length,
    checkRms,
    checkCountUsed: checkErrors.length,
    looRms,
    looCount,
    looHint,
    residuals,
    localScaleMin: minScale,
    localScaleMax: maxScale,
    foldoverCount,
    extrapolationCount,
    extrapolationFraction: extrap.total ? extrapolationCount / extrap.total : 0,
    reflected,
    pixelSizeUm,
    rmseUm: toUm(rmse),
    meanUm: toUm(mean),
    medianUm: toUm(median),
    maxUm: toUm(maxError),
    p95Um: toUm(p95Error),
    fitRmsUm: toUm(fitRms),
    checkRmsUm: toUm(checkRms),
    looRmsUm: looRms === null ? null : toUm(looRms),
    warnings
  };
}

/** Residual statistics using plain x/y errors (no reference frame). */
export function pointResidual(error: number): number {
  return Number.isFinite(error) ? error : 0;
}

// ── Deformation grid samples ────────────────────────────────────

export interface DeformationGridResult {
  /** Points in reference native coordinates. */
  lines: Array<Array<WorkspacePoint | null>>;
  /** Corresponding model source points (moving native) for grid lines. */
  sourceLines: Array<Array<WorkspacePoint>>;
  columns: number;
  rows: number;
}

/**
 * Sample a moving-image grid through the forward model. Lines contain gaps
 * (null) where a sample has no finite mapping. Used for the deformation
 * grid overlay and for accuracy/diagnostic tooling.
 */
export function sampleDeformationGrid(
  model: RegistrationModel,
  width: number,
  height: number,
  columns = 12,
  rows = 8
): DeformationGridResult {
  const lines: Array<Array<WorkspacePoint | null>> = [];
  const sourceLines: Array<Array<WorkspacePoint>> = [];
  const c = Math.max(2, Math.min(128, Math.round(columns)));
  const r = Math.max(2, Math.min(128, Math.round(rows)));
  for (let ix = 0; ix <= c; ix++) {
    const source: WorkspacePoint[] = [];
    const mapped: Array<WorkspacePoint | null> = [];
    for (let iy = 0; iy <= r; iy++) {
      const p = { x: (width * ix) / c, y: (height * iy) / r };
      source.push(p);
      const q = applyRegistrationModel(model, p);
      mapped.push(finitePoint(q) ? q : null);
    }
    sourceLines.push(source);
    lines.push(mapped);
  }
  for (let iy = 0; iy <= r; iy++) {
    const source: WorkspacePoint[] = [];
    const mapped: Array<WorkspacePoint | null> = [];
    for (let ix = 0; ix <= c; ix++) {
      const p = { x: (width * ix) / c, y: (height * iy) / r };
      source.push(p);
      const q = applyRegistrationModel(model, p);
      mapped.push(finitePoint(q) ? q : null);
    }
    sourceLines.push(source);
    lines.push(mapped);
  }
  return { lines, sourceLines, columns: c, rows: r };
}

// ── Pixel sampling (shared by renderer and worker preview) ──────

export type RegistrationInterpolation = "nearest" | "bilinear" | "bicubic";

export interface RgbaBuffer {
  width: number;
  height: number;
  data: Uint8Array;
}

/**
 * Sample an RGBA buffer at moving continuous coordinates `(x, y)` where pixel
 * centres are `(i + 0.5, j + 0.5)`. Returns straight-alpha RGBA or null when
 * outside the source rect. Uses premultiplied alpha for bilinear/bicubic.
 */
export function sampleRgbaBuffer(
  image: RgbaBuffer,
  x: number,
  y: number,
  interpolation: RegistrationInterpolation = "bilinear"
): [number, number, number, number] | null {
  const { width: w, height: h, data } = image;
  if (!(w > 0) || !(h > 0) || !(x >= 0 && x <= w && y >= 0 && y <= h)) return null;
  const u = x - 0.5;
  const v = y - 0.5;
  const clampi = (value: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, value));

  if (interpolation === "nearest") {
    const ix = clampi(Math.floor(x), 0, w - 1);
    const iy = clampi(Math.floor(y), 0, h - 1);
    const i = (iy * w + ix) * 4;
    return [data[i], data[i + 1], data[i + 2], data[i + 3]];
  }

  if (interpolation === "bilinear") {
    const x0 = Math.floor(u);
    const y0 = Math.floor(v);
    const fx = u - x0;
    const fy = v - y0;
    const xa = clampi(x0, 0, w - 1);
    const xb = clampi(x0 + 1, 0, w - 1);
    const ya = clampi(y0, 0, h - 1);
    const yb = clampi(y0 + 1, 0, h - 1);
    const w00 = (1 - fx) * (1 - fy);
    const w10 = fx * (1 - fy);
    const w01 = (1 - fx) * fy;
    const w11 = fx * fy;
    const i00 = (ya * w + xa) * 4;
    const i10 = (ya * w + xb) * 4;
    const i01 = (yb * w + xa) * 4;
    const i11 = (yb * w + xb) * 4;
    const a00 = data[i00 + 3] / 255;
    const a10 = data[i10 + 3] / 255;
    const a01 = data[i01 + 3] / 255;
    const a11 = data[i11 + 3] / 255;
    const pa = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;
    if (pa <= 1e-9) return [0, 0, 0, 0];
    return [
      Math.round((data[i00] * a00 * w00 + data[i10] * a10 * w10 + data[i01] * a01 * w01 + data[i11] * a11 * w11) / pa),
      Math.round((data[i00 + 1] * a00 * w00 + data[i10 + 1] * a10 * w10 + data[i01 + 1] * a01 * w01 + data[i11 + 1] * a11 * w11) / pa),
      Math.round((data[i00 + 2] * a00 * w00 + data[i10 + 2] * a10 * w10 + data[i01 + 2] * a01 * w01 + data[i11 + 2] * a11 * w11) / pa),
      Math.round(pa * 255)
    ];
  }

  // Catmull-Rom bicubic on premultiplied values.
  const xBase = Math.floor(u);
  const yBase = Math.floor(v);
  const fx = u - xBase;
  const fy = v - yBase;
  const cubic = (t: number): [number, number, number, number] => {
    const t2 = t * t;
    const t3 = t2 * t;
    return [
      -0.5 * t3 + t2 - 0.5 * t,
      1.5 * t3 - 2.5 * t2 + 1,
      -1.5 * t3 + 2 * t2 + 0.5 * t,
      0.5 * t3 - 0.5 * t2
    ];
  };
  const wx = cubic(fx);
  const wy = cubic(fy);
  let pr = 0;
  let pg = 0;
  let pb = 0;
  let pa = 0;
  for (let j = -1; j <= 2; j++) {
    const sy = clampi(yBase + j, 0, h - 1);
    for (let i = -1; i <= 2; i++) {
      const sx = clampi(xBase + i, 0, w - 1);
      const weight = wx[i + 1] * wy[j + 1];
      const idx = (sy * w + sx) * 4;
      const alpha = data[idx + 3] / 255;
      pr += data[idx] * alpha * weight;
      pg += data[idx + 1] * alpha * weight;
      pb += data[idx + 2] * alpha * weight;
      pa += alpha * weight;
    }
  }
  if (pa <= 1e-9) return [0, 0, 0, 0];
  const outA = clampi(pa, 0, 1);
  return [
    Math.round(clampi(pr / pa, 0, 255)),
    Math.round(clampi(pg / pa, 0, 255)),
    Math.round(clampi(pb / pa, 0, 255)),
    Math.round(clampi(outA * 255, 0, 255))
  ];
}

/**
 * Inverse-map `output` pixels from the reference frame into the moving source
 * buffer. `originX/originY` are output pixel indices to start at (bands/tiles).
 * Pixels with no valid inverse or outside the source remain untouched, so a
 * zero-initialised canvas yields transparent outside area.
 */
export function renderInverseMappedBand(
  source: RgbaBuffer,
  output: RgbaBuffer,
  model: RegistrationModel,
  options: {
    originX?: number;
    originY?: number;
    width?: number;
    height?: number;
    /** Output-to-reference offset: ref = outPixel + referenceOrigin. */
    referenceOriginX?: number;
    referenceOriginY?: number;
    interpolation?: RegistrationInterpolation;
    /** Optional callback to abort long renders. */
    shouldAbort?: () => boolean;
  } = {}
): { written: number; aborted: boolean } {
  const ox0 = Math.max(0, Math.floor(options.originX ?? 0));
  const oy0 = Math.max(0, Math.floor(options.originY ?? 0));
  const bandW = Math.min(output.width - ox0, Math.max(0, Math.round(options.width ?? output.width - ox0)));
  const bandH = Math.min(output.height - oy0, Math.max(0, Math.round(options.height ?? output.height - oy0)));
  const refOriginX = options.referenceOriginX ?? 0;
  const refOriginY = options.referenceOriginY ?? 0;
  const interpolation = options.interpolation ?? "bilinear";
  const out = output.data;
  let written = 0;
  let aborted = false;
  for (let oy = oy0; oy < oy0 + bandH; oy++) {
    if (options.shouldAbort && (oy & 15) === 0 && options.shouldAbort()) {
      aborted = true;
      break;
    }
    const refY = oy + 0.5 + refOriginY;
    for (let ox = ox0; ox < ox0 + bandW; ox++) {
      const refX = ox + 0.5 + refOriginX;
      const srcPoint = invertRegistrationModel(model, { x: refX, y: refY });
      if (!srcPoint) continue;
      const pixel = sampleRgbaBuffer(source, srcPoint.x, srcPoint.y, interpolation);
      if (!pixel) continue;
      const di = (oy * output.width + ox) * 4;
      out[di] = pixel[0];
      out[di + 1] = pixel[1];
      out[di + 2] = pixel[2];
      out[di + 3] = pixel[3];
      if (pixel[3] > 0) written++;
    }
  }
  return { written, aborted };
}

// ── Parameter validation helpers (session sanitization) ────────

function allFinite(values: unknown[]): boolean {
  return values.every((v) => typeof v === "number" && Number.isFinite(v));
}

export function cloneRegistrationModel(model: RegistrationModel): RegistrationModel {
  return JSON.parse(JSON.stringify(model)) as RegistrationModel;
}

export function isValidRegistrationModel(raw: unknown): raw is RegistrationModel {
  if (!raw || typeof raw !== "object") return false;
  const m = raw as Record<string, unknown>;
  switch (m.kind) {
    case "translation":
      return allFinite([m.tx, m.ty]);
    case "similarity":
      return allFinite([m.a, m.b, m.tx, m.ty]) && typeof m.reflection === "boolean";
    case "affine":
      return allFinite([m.a, m.b, m.c, m.d, m.e, m.f]);
    case "homography":
      return Array.isArray(m.h) && m.h.length === 8 && allFinite(m.h);
    case "polynomial2":
    case "polynomial3": {
      const terms = m.kind === "polynomial2" ? 6 : 10;
      return (
        m.degree === (m.kind === "polynomial2" ? 2 : 3) &&
        allFinite([m.cx, m.cy, m.sx, m.sy]) &&
        Array.isArray(m.coeffX) &&
        m.coeffX.length === terms &&
        allFinite(m.coeffX) &&
        Array.isArray(m.coeffY) &&
        m.coeffY.length === terms &&
        allFinite(m.coeffY)
      );
    }
    case "tps": {
      if (!Array.isArray(m.points) || !Array.isArray(m.weights) || m.points.length !== m.weights.length) return false;
      if (m.points.length < 3 || !allFinite([m.cx, m.cy, m.scale, m.smoothing])) return false;
      if (!Array.isArray(m.affineX) || m.affineX.length !== 3 || !allFinite(m.affineX)) return false;
      if (!Array.isArray(m.affineY) || m.affineY.length !== 3 || !allFinite(m.affineY)) return false;
      const pointsOk = m.points.every(
        (p) => p && typeof p === "object" && allFinite([(p as WorkspacePoint).x, (p as WorkspacePoint).y])
      );
      const weightsOk = m.weights.every((w) => Array.isArray(w) && w.length === 2 && allFinite(w));
      return pointsOk && weightsOk;
    }
    case "piecewiseAffine": {
      if (!Array.isArray(m.vertices) || !Array.isArray(m.triangles) || m.triangles.length === 0) return false;
      const vertexCount = m.vertices.length;
      if (
        !m.vertices.every(
          (p) => p && typeof p === "object" && allFinite([(p as WorkspacePoint).x, (p as WorkspacePoint).y])
        )
      ) {
        return false;
      }
      return m.triangles.every((tri) => {
        if (!tri || typeof tri !== "object") return false;
        const t = tri as Record<string, unknown>;
        const matrix = t.matrix as Record<string, unknown> | undefined;
        return (
          typeof t.a === "number" &&
          typeof t.b === "number" &&
          typeof t.c === "number" &&
          Number.isInteger(t.a) &&
          Number.isInteger(t.b) &&
          Number.isInteger(t.c) &&
          t.a >= 0 &&
          t.b >= 0 &&
          t.c >= 0 &&
          t.a < vertexCount &&
          t.b < vertexCount &&
          t.c < vertexCount &&
          Boolean(matrix) &&
          allFinite([matrix?.a, matrix?.b, matrix?.c, matrix?.d, matrix?.e, matrix?.f])
        );
      });
    }
    default:
      return false;
  }
}

export function sanitizeRegistrationModel(raw: unknown): RegistrationModel | null {
  if (!isValidRegistrationModel(raw)) return null;
  const model = cloneRegistrationModel(raw);
  if (model.kind === "homography") model.h = model.h.slice(0, 8);
  return model;
}

export function modelSummary(model: RegistrationModel): string {
  switch (model.kind) {
    case "translation":
      return `tx=${model.tx.toFixed(3)}, ty=${model.ty.toFixed(3)}`;
    case "similarity": {
      const scale = Math.hypot(model.a, model.b);
      const rotation = (Math.atan2(model.b, model.a) * 180) / Math.PI;
      return `scale=${scale.toFixed(5)}, rot=${rotation.toFixed(3)}deg, tx=${model.tx.toFixed(3)}, ty=${model.ty.toFixed(3)}${model.reflection ? ", mirrored" : ""}`;
    }
    case "affine":
      return `[${[model.a, model.b, model.c, model.d, model.e, model.f].map((v) => v.toFixed(4)).join(", ")}]`;
    case "homography":
      return `h=[${model.h.map((v) => v.toFixed(5)).join(", ")}]`;
    case "polynomial2":
      return `degree=2, ${model.coeffX.length + model.coeffY.length} coefficients`;
    case "polynomial3":
      return `degree=3, ${model.coeffX.length + model.coeffY.length} coefficients`;
    case "tps":
      return `${model.points.length} landmarks, smoothing=${model.smoothing.toFixed(4)}`;
    case "piecewiseAffine":
      return `${model.vertices.length} vertices, ${model.triangles.length} triangles${model.clamp ? ", clamped" : ""}`;
  }
}
