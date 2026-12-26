// ── Deterministic synthetic IC registration fixtures (Gate 6) ────
//
// Pure, dependency-free generators used by accuracy tests, benchmarks and
// the GUI end-to-end scenario. Every fixture has:
//   - an IC-like reference micrograph rendered analytically into RGBA;
//   - a moving image re-sampled through an analytic ground-truth mapping
//     (moving native pixels -> reference native pixels);
//   - landmark pairs with known roles (fit / check) in native coordinates.
//
// The ground-truth mapping is an explicit closed-form function and is never
// derived from the registration fitting code, so accuracy tables compare
// fitted models against an independent reference field.

import type { WorkspacePoint } from "./imageWorkspace.js";
import type { ControlPointRole, RgbaBuffer } from "./registration.js";

export type SyntheticFixtureScenario = "affine" | "homography" | "nonlinear";

export const SYNTHETIC_SCENARIOS: SyntheticFixtureScenario[] = [
  "affine",
  "homography",
  "nonlinear"
];

export const SYNTHETIC_DEFAULT_WIDTH = 320;
export const SYNTHETIC_DEFAULT_HEIGHT = 240;

export interface SyntheticGroundTruth {
  scenario: SyntheticFixtureScenario;
  width: number;
  height: number;
  description: string;
  /** Analytic forward field: moving native coords -> reference native coords. */
  forward(move: WorkspacePoint): WorkspacePoint;
  /** Analytic inverse field: reference native coords -> moving native coords. */
  inverse(reference: WorkspacePoint): WorkspacePoint | null;
}

export interface SyntheticLandmark {
  id: string;
  /** Moving-image native coordinates (pixel centres at (i + 0.5, j + 0.5)). */
  move: WorkspacePoint;
  /** Reference-image native coordinates. */
  ref: WorkspacePoint;
  role: ControlPointRole;
}

export interface SyntheticFixture {
  scenario: SyntheticFixtureScenario;
  width: number;
  height: number;
  reference: RgbaBuffer;
  moving: RgbaBuffer;
  truth: SyntheticGroundTruth;
  /** All landmarks: fit-role points first, then check-role points. */
  points: SyntheticLandmark[];
  fitPoints: SyntheticLandmark[];
  checkPoints: SyntheticLandmark[];
}

export interface SyntheticFixtureOptions {
  width?: number;
  height?: number;
  landmarkCols?: number;
  landmarkRows?: number;
  checkPointCount?: number;
}

export interface LandmarkNoiseOptions {
  seed?: number;
  /** Isotropic Gaussian sigma in native pixels applied to both sides. */
  sigmaPx?: number;
  /** Number of fit landmarks replaced by gross outliers. */
  outlierCount?: number;
  /** Outlier offset magnitude in native pixels. */
  outlierPx?: number;
}

// ── Deterministic PRNG ───────────────────────────────────────────

export function createSeededRandom(seed: number): () => number {
  let state = (seed >>> 0) || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussianPair(random: () => number): [number, number] {
  const u = Math.max(1e-12, random());
  const v = random();
  const r = Math.sqrt(-2 * Math.log(u));
  return [r * Math.cos(2 * Math.PI * v), r * Math.sin(2 * Math.PI * v)];
}

// ── Analytic ground truth fields ─────────────────────────────────

const AFFINE_TRUTH = {
  // Slight rotation + unequal scale + shear: representable by affine, not by
  // a similarity, so the accuracy table separates model classes.
  a: 1.028,
  b: -0.026,
  c: 9.2,
  d: 0.021,
  e: 0.978,
  f: -6.4
} as const;

const HOMOGRAPHY_TRUTH = {
  // h0..h7 with h8 fixed to 1. Perspective terms keep the denominator in
  // [0.93, 1.11] over the 320x240 frame, so the mapping stays one-to-one.
  h: [1.02, 0.02, 7.0, -0.015, 1.01, 5.0, 0.00032, -0.00026] as const
} as const;

function affineForward(p: WorkspacePoint): WorkspacePoint {
  return {
    x: AFFINE_TRUTH.a * p.x + AFFINE_TRUTH.b * p.y + AFFINE_TRUTH.c,
    y: AFFINE_TRUTH.d * p.x + AFFINE_TRUTH.e * p.y + AFFINE_TRUTH.f
  };
}

function affineInverse(q: WorkspacePoint): WorkspacePoint | null {
  const det = AFFINE_TRUTH.a * AFFINE_TRUTH.e - AFFINE_TRUTH.b * AFFINE_TRUTH.d;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const x = q.x - AFFINE_TRUTH.c;
  const y = q.y - AFFINE_TRUTH.f;
  return {
    x: (AFFINE_TRUTH.e * x - AFFINE_TRUTH.b * y) / det,
    y: (-AFFINE_TRUTH.d * x + AFFINE_TRUTH.a * y) / det
  };
}

function homographyForward(p: WorkspacePoint): WorkspacePoint {
  const h = HOMOGRAPHY_TRUTH.h;
  const den = h[6] * p.x + h[7] * p.y + 1;
  return {
    x: (h[0] * p.x + h[1] * p.y + h[2]) / den,
    y: (h[3] * p.x + h[4] * p.y + h[5]) / den
  };
}

function homographyInverse(q: WorkspacePoint): WorkspacePoint | null {
  const h = HOMOGRAPHY_TRUTH.h;
  // Independent 3x3 adjugate inverse of [[h0,h1,h2],[h3,h4,h5],[h6,h7,1]].
  const m00 = h[0];
  const m01 = h[1];
  const m02 = h[2];
  const m10 = h[3];
  const m11 = h[4];
  const m12 = h[5];
  const m20 = h[6];
  const m21 = h[7];
  const m22 = 1;
  const c00 = m11 * m22 - m12 * m21;
  const c01 = -(m10 * m22 - m12 * m20);
  const c02 = m10 * m21 - m11 * m20;
  const c10 = -(m01 * m22 - m02 * m21);
  const c11 = m00 * m22 - m02 * m20;
  const c12 = -(m00 * m21 - m01 * m20);
  const c20 = m01 * m12 - m02 * m11;
  const c21 = -(m00 * m12 - m02 * m10);
  const c22 = m00 * m11 - m01 * m10;
  const det = m00 * c00 + m01 * c01 + m02 * c02;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const wx = (c00 * q.x + c10 * q.y + c20) / det;
  const wy = (c01 * q.x + c11 * q.y + c21) / det;
  const ww = (c02 * q.x + c12 * q.y + c22) / det;
  if (!Number.isFinite(ww) || Math.abs(ww) < 1e-12) return null;
  return { x: wx / ww, y: wy / ww };
}

function nonlinearForward(p: WorkspacePoint, width: number, height: number): WorkspacePoint {
  const cx = width / 2;
  const cy = height / 2;
  const u = (p.x - cx) / cx;
  const v = (p.y - cy) / cy;
  // Smooth low-frequency non-rigid warp: a small anisotropic affine core plus
  // sinusoidal and bilinear terms. Not representable by affine/homography.
  const x =
    p.x +
    7.5 +
    6.0 * Math.sin(0.5 * Math.PI * v) +
    3.5 * (u * u - 0.5) +
    2.0 * u * v;
  const y =
    p.y -
    4.8 +
    4.8 * Math.sin(0.5 * Math.PI * u) +
    2.4 * (v * v - 0.5) -
    1.5 * u * v;
  return { x, y };
}

function nonlinearJacobian(
  p: WorkspacePoint,
  width: number,
  height: number
): { xx: number; xy: number; yx: number; yy: number } {
  const cx = width / 2;
  const cy = height / 2;
  const u = (p.x - cx) / cx;
  const v = (p.y - cy) / cy;
  const du = 0.5 * Math.PI;
  // d(x')/dx, d(x')/dy, d(y')/dx, d(y')/dy
  const xx = 1 + (3.5 * 2 * u * (1 / cx)) + (2.0 * v * (1 / cx));
  const xy = 6.0 * Math.cos(du * v) * du * (1 / cy) + 2.0 * u * (1 / cy);
  const yx = 4.8 * Math.cos(du * u) * du * (1 / cx) - 1.5 * v * (1 / cx);
  const yy = 1 + (2.4 * 2 * v * (1 / cy)) - 1.5 * u * (1 / cy);
  return { xx, xy, yx, yy };
}

function nonlinearInverse(
  q: WorkspacePoint,
  width: number,
  height: number
): WorkspacePoint | null {
  // Bounded Newton-Raphson with analytic Jacobian and damping.
  let x = q.x - 6;
  let y = q.y + 4;
  for (let iteration = 0; iteration < 40; iteration++) {
    const current = { x, y };
    const mapped = nonlinearForward(current, width, height);
    const rx = mapped.x - q.x;
    const ry = mapped.y - q.y;
    if (Math.hypot(rx, ry) < 1e-10) return current;
    const jac = nonlinearJacobian(current, width, height);
    const det = jac.xx * jac.yy - jac.xy * jac.yx;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return null;
    let dx = (jac.yy * rx - jac.xy * ry) / det;
    let dy = (-jac.yx * rx + jac.xx * ry) / det;
    // Keep the step bounded so an occasional flat region cannot diverge.
    const step = Math.hypot(dx, dy);
    const maxStep = 24;
    if (step > maxStep) {
      dx *= maxStep / step;
      dy *= maxStep / step;
    }
    x -= dx;
    y -= dy;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (Math.abs(x) > width * 8 || Math.abs(y) > height * 8) return null;
  }
  const final = nonlinearForward({ x, y }, width, height);
  return Math.hypot(final.x - q.x, final.y - q.y) < 1e-6 ? { x, y } : null;
}

export function createSyntheticGroundTruth(
  scenario: SyntheticFixtureScenario,
  width = SYNTHETIC_DEFAULT_WIDTH,
  height = SYNTHETIC_DEFAULT_HEIGHT
): SyntheticGroundTruth {
  if (scenario === "affine") {
    return {
      scenario,
      width,
      height,
      description: "Affine: rotation ~1.4 deg, anisotropic scale and shear",
      forward: affineForward,
      inverse: affineInverse
    };
  }
  if (scenario === "homography") {
    return {
      scenario,
      width,
      height,
      description: "Homography with perspective denominator terms h6, h7",
      forward: homographyForward,
      inverse: homographyInverse
    };
  }
  return {
    scenario,
    width,
    height,
    description: "Smooth non-rigid warp: sinusoidal plus quadratic displacement",
    forward: (p) => nonlinearForward(p, width, height),
    inverse: (q) => nonlinearInverse(q, width, height)
  };
}

// ── IC-like reference rendering ──────────────────────────────────

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function smoothMask(value: number): number {
  const t = clamp01(value);
  return t * t * (3 - 2 * t);
}

function rectMask(
  x: number,
  y: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  edge = 1.1
): number {
  if (x <= x0 || x >= x1 || y <= y0 || y >= y1) return 0;
  const mx = smoothMask((x - x0) / edge) * smoothMask((x1 - x) / edge);
  const my = smoothMask((y - y0) / edge) * smoothMask((y1 - y) / edge);
  return mx * my;
}

function circleMask(
  x: number,
  y: number,
  cx: number,
  cy: number,
  radius: number,
  edge = 1
): number {
  const dist = Math.hypot(x - cx, y - cy);
  return smoothMask((radius - dist) / edge + 0.5);
}

function hash2(ix: number, iy: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

interface Rgb {
  r: number;
  g: number;
  b: number;
}

function blend(target: Rgb, color: readonly [number, number, number], amount: number): void {
  const a = clamp01(amount);
  if (a <= 0) return;
  target.r += (color[0] - target.r) * a;
  target.g += (color[1] - target.g) * a;
  target.b += (color[2] - target.b) * a;
}

const CELL_PALETTES: Array<{
  fill: [number, number, number];
  trace: [number, number, number];
  pad: [number, number, number];
}> = [
  { fill: [54, 45, 30], trace: [200, 158, 84], pad: [244, 206, 128] },
  { fill: [28, 48, 50], trace: [126, 196, 188], pad: [188, 232, 224] },
  { fill: [42, 36, 58], trace: [168, 150, 214], pad: [220, 206, 246] },
  { fill: [46, 48, 34], trace: [190, 180, 104], pad: [236, 226, 158] }
];

const GOLD: [number, number, number] = [218, 176, 96];
const SILVER: [number, number, number] = [156, 170, 188];
const SEAL: [number, number, number] = [104, 98, 82];
const CYAN_MARK: [number, number, number] = [96, 212, 226];

function renderReferencePixel(
  x: number,
  y: number,
  width: number,
  height: number
): Rgb {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const nx = x / width;
  const ny = y / height;
  const grain = (hash2(ix, iy) - 0.5) * 10;

  // Substrate with a gentle illumination falloff.
  const shade = 1 - 0.18 * Math.hypot(nx - 0.48, ny - 0.52);
  const color: Rgb = {
    r: 24 * shade + grain,
    g: 27 * shade + grain,
    b: 33 * shade + grain
  };

  // Die seal ring.
  const ringOuter = rectMask(x, y, 9, 9, width - 9, height - 9, 1.5);
  const ringInner = rectMask(x, y, 14, 14, width - 14, height - 14, 1.5);
  blend(color, SEAL, (ringOuter - ringInner) * 0.85);

  // Logic/memory macro blocks in a 4x3 grid.
  const cols = 4;
  const rows = 3;
  const areaX0 = 22;
  const areaY0 = 22;
  const areaX1 = width - 22;
  const areaY1 = height - 22;
  const gap = 5;
  const cellW = (areaX1 - areaX0 - gap * (cols - 1)) / cols;
  const cellH = (areaY1 - areaY0 - gap * (rows - 1)) / rows;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x0 = areaX0 + c * (cellW + gap);
      const y0 = areaY0 + r * (cellH + gap);
      const x1 = x0 + cellW;
      const y1 = y0 + cellH;
      const inside = rectMask(x, y, x0, y0, x1, y1, 1.2);
      if (inside <= 0) continue;
      const palette = CELL_PALETTES[(r * cols + c) % CELL_PALETTES.length];
      blend(color, palette.fill, inside * 0.9);

      // Cell border frame.
      const border =
        rectMask(x, y, x0, y0, x1, y1, 1) - rectMask(x, y, x0 + 2, y0 + 2, x1 - 2, y1 - 2, 1);
      blend(color, palette.trace, Math.max(0, border) * 0.75);

      // Periodic metal traces, oriented per cell to create local structure.
      const localX = x - x0;
      const localY = y - y0;
      if ((r + c) % 2 === 0) {
        const phase = ((localY + (c * 3.1 + r * 1.7)) % 7) / 7;
        const line = smoothMask((0.2 - Math.abs(phase - 0.5)) / 0.08);
        blend(color, palette.trace, inside * line * 0.5);
      } else {
        const phase = ((localX + (r * 2.3 + c * 0.9)) % 8) / 8;
        const line = smoothMask((0.17 - Math.abs(phase - 0.5)) / 0.07);
        blend(color, palette.trace, inside * line * 0.5);
      }

      // Corner contact pads inside each macro.
      const padRadius = Math.min(4.2, cellW * 0.06);
      const corners: Array<[number, number]> = [
        [x0 + 9, y0 + 9],
        [x1 - 9, y0 + 9],
        [x0 + 9, y1 - 9],
        [x1 - 9, y1 - 9]
      ];
      for (let k = 0; k < corners.length; k++) {
        const [px, py] = corners[k];
        const pad = circleMask(x, y, px, py, padRadius, 1.1);
        const hole = circleMask(x, y, px, py, padRadius * 0.42, 1.0);
        blend(color, palette.pad, Math.max(0, pad - hole) * 0.9);
      }

      // Unique per-cell block marker (breaks translational symmetry).
      const markerW = 10 + ((r * 5 + c * 3) % 14);
      const markerH = 5 + ((r * 3 + c * 7) % 9);
      const marker = rectMask(
        x,
        y,
        x0 + cellW * 0.5 - markerW / 2,
        y0 + cellH * 0.5 - markerH / 2,
        x0 + cellW * 0.5 + markerW / 2,
        y0 + cellH * 0.5 + markerH / 2,
        0.9
      );
      blend(color, CYAN_MARK, marker * 0.42);
    }
  }

  // Horizontal gold buses and vertical silver buses across the die.
  for (let i = 0; i < 5; i++) {
    const busY = 30 + i * ((height - 60) / 4);
    const thick = 1.6 + (i % 2) * 0.7;
    const mask = rectMask(x, y, 14, busY - thick, width - 14, busY + thick, 0.9);
    blend(color, GOLD, mask * 0.78);
  }
  for (let i = 0; i < 4; i++) {
    const busX = 36 + i * ((width - 72) / 3);
    const thick = 1.5 + (i % 2) * 0.5;
    const mask = rectMask(x, y, busX - thick, 14, busX + thick, height - 14, 0.9);
    blend(color, SILVER, mask * 0.72);
  }

  // Probe pad ring along the outer perimeter.
  const padCountX = 8;
  const padCountY = 6;
  for (let i = 0; i < padCountX; i++) {
    const px = 28 + i * ((width - 56) / (padCountX - 1));
    for (const py of [13, height - 13]) {
      const pad = circleMask(x, y, px, py, 3.1, 0.9);
      const hole = circleMask(x, y, px, py, 1.3, 0.8);
      blend(color, GOLD, Math.max(0, pad - hole) * 0.92);
    }
  }
  for (let i = 0; i < padCountY; i++) {
    const py = 34 + i * ((height - 68) / (padCountY - 1));
    for (const px of [13, width - 13]) {
      const pad = circleMask(x, y, px, py, 3.1, 0.9);
      const hole = circleMask(x, y, px, py, 1.3, 0.8);
      blend(color, GOLD, Math.max(0, pad - hole) * 0.92);
    }
  }

  // Orientation fiducials: cross top-left, L-shape bottom-right, centre ring.
  const crossX = width * 0.17;
  const crossY = height * 0.18;
  const crossH = rectMask(x, y, crossX - 7, crossY - 1.4, crossX + 7, crossY + 1.4, 0.8);
  const crossV = rectMask(x, y, crossX - 1.4, crossY - 7, crossX + 1.4, crossY + 7, 0.8);
  blend(color, CYAN_MARK, Math.max(crossH, crossV) * 0.86);
  const lx = width * 0.82;
  const ly = height * 0.8;
  const lh = rectMask(x, y, lx - 9, ly - 1.5, lx + 9, ly + 1.5, 0.8);
  const lv = rectMask(x, y, lx - 1.5, ly - 9, lx + 1.5, ly + 9, 0.8);
  blend(color, CYAN_MARK, Math.max(lh, lv) * 0.86);
  const centerRing =
    circleMask(x, y, width * 0.5, height * 0.5, 8, 1.1) -
    circleMask(x, y, width * 0.5, height * 0.5, 5.5, 1.0);
  blend(color, GOLD, Math.max(0, centerRing) * 0.8);

  return color;
}

function renderReferenceImage(width: number, height: number): RgbaBuffer {
  const data = new Uint8Array(width * height * 4);
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const rgb = renderReferencePixel(i + 0.5, j + 0.5, width, height);
      const idx = (j * width + i) * 4;
      data[idx] = Math.max(0, Math.min(255, Math.round(rgb.r)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(rgb.g)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(rgb.b)));
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

// ── Independent bilinear sampler for synthesis ───────────────────

function sampleClampedBilinear(
  image: RgbaBuffer,
  nativeX: number,
  nativeY: number
): [number, number, number, number] {
  const { width, height, data } = image;
  const clamp = (v: number, lo: number, hi: number): number =>
    v < lo ? lo : v > hi ? hi : v;
  const u = clamp(nativeX - 0.5, 0, width - 1);
  const v = clamp(nativeY - 0.5, 0, height - 1);
  const x0 = Math.floor(u);
  const y0 = Math.floor(v);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const fx = u - x0;
  const fy = v - y0;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;
  const i00 = (y0 * width + x0) * 4;
  const i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;
  return [
    Math.round(
      data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11
    ),
    Math.round(
      data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11
    ),
    Math.round(
      data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11
    ),
    255
  ];
}

/**
 * Synthesise the moving image: moving(pixel) = reference(truth.forward(pixel)).
 * Sampling the reference at the mapped continuous position matches the
 * pixel-centre convention (pixel i centre = i + 0.5).
 */
function renderMovingImage(
  reference: RgbaBuffer,
  truth: SyntheticGroundTruth
): RgbaBuffer {
  const { width, height } = reference;
  const data = new Uint8Array(width * height * 4);
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const mapped = truth.forward({ x: i + 0.5, y: j + 0.5 });
      const pixel = sampleClampedBilinear(reference, mapped.x, mapped.y);
      const idx = (j * width + i) * 4;
      data[idx] = pixel[0];
      data[idx + 1] = pixel[1];
      data[idx + 2] = pixel[2];
      data[idx + 3] = pixel[3];
    }
  }
  return { width, height, data };
}

// ── Landmarks ────────────────────────────────────────────────────

function jittered(value: number, amplitude: number, index: number, axis: number): number {
  return value + (hash2(index * 13 + 7, axis * 29 + 3) - 0.5) * 2 * amplitude;
}

/**
 * Choose check-role indices spread evenly across the landmark grid. Interior
 * points are preferred so hold-out landmarks sit inside the fitted mesh (and
 * piecewise affine is not judged on extrapolation); border non-corner points
 * and finally corners are used only if more check points are requested than
 * the interior can supply. The four corners stay in the fit set whenever
 * possible so the fitted mesh spans the full frame.
 */
export function selectCheckPointIndices(
  cols: number,
  rows: number,
  checkCount: number
): Set<number> {
  const total = cols * rows;
  const selected = new Set<number>();
  if (total <= 0 || checkCount <= 0) return selected;
  const wanted = Math.min(checkCount, total);

  const corners = new Set<number>([
    0,
    cols - 1,
    (rows - 1) * cols,
    total - 1
  ]);
  const interior: number[] = [];
  const borderOnly: number[] = [];
  const cornerList: number[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const order = r * cols + c;
      const isBorder = r === 0 || r === rows - 1 || c === 0 || c === cols - 1;
      if (!isBorder) interior.push(order);
      else if (corners.has(order)) cornerList.push(order);
      else borderOnly.push(order);
    }
  }

  const pickEvenly = (pool: number[], count: number): void => {
    if (count <= 0 || pool.length === 0) return;
    const take = Math.min(count, pool.length);
    for (let k = 0; k < take; k++) {
      const idx = Math.floor(((k + 0.5) * pool.length) / take);
      selected.add(pool[Math.max(0, Math.min(pool.length - 1, idx))]);
    }
    // If rounding produced duplicates for tiny pools, fill from the front.
    for (let i = 0; i < pool.length && selected.size < count; i++) {
      selected.add(pool[i]);
    }
  };

  let remaining = wanted;
  const fromInterior = Math.min(remaining, interior.length);
  pickEvenly(interior, fromInterior);
  remaining -= fromInterior;
  if (remaining > 0) {
    const fromBorder = Math.min(remaining, borderOnly.length);
    pickEvenly(borderOnly, fromBorder);
    remaining -= fromBorder;
  }
  if (remaining > 0) {
    pickEvenly(cornerList, remaining);
  }
  return selected;
}

export function createSyntheticLandmarks(
  truth: SyntheticGroundTruth,
  options: SyntheticFixtureOptions = {}
): SyntheticLandmark[] {
  const width = options.width ?? truth.width;
  const height = options.height ?? truth.height;
  const cols = options.landmarkCols ?? 6;
  const rows = options.landmarkRows ?? 5;
  const checkCount = options.checkPointCount ?? 6;
  const marginX = 26;
  const marginY = 24;
  const checkIndices = selectCheckPointIndices(cols, rows, checkCount);
  const landmarks: SyntheticLandmark[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const order = r * cols + c;
      const gx =
        cols > 1 ? marginX + c * ((width - 2 * marginX) / (cols - 1)) : width / 2;
      const gy =
        rows > 1 ? marginY + r * ((height - 2 * marginY) / (rows - 1)) : height / 2;
      const move = {
        x: jittered(gx, 3.5, order, 1),
        y: jittered(gy, 3.5, order, 2)
      };
      const ref = truth.forward(move);
      const role: ControlPointRole = checkIndices.has(order) ? "check" : "fit";
      landmarks.push({
        id: `p${String(order + 1).padStart(2, "0")}`,
        move,
        ref,
        role
      });
    }
  }
  return landmarks;
}

/**
 * Return a noisy copy of the landmarks: Gaussian noise on both sides plus
 * optional gross outliers applied to the first `outlierCount` fit points.
 */
export function addSyntheticLandmarkNoise(
  points: SyntheticLandmark[],
  options: LandmarkNoiseOptions = {}
): SyntheticLandmark[] {
  const random = createSeededRandom(options.seed ?? 1337);
  const sigma = options.sigmaPx ?? 0;
  const outliers = options.outlierCount ?? 0;
  const outlierMagnitude = options.outlierPx ?? 0;
  let outliersLeft = outliers;
  return points.map((point) => {
    let ref = { ...point.ref };
    let move = { ...point.move };
    if (sigma > 0) {
      const [gx, gy] = gaussianPair(random);
      ref = { x: ref.x + gx * sigma, y: ref.y + gy * sigma };
      const [hx, hy] = gaussianPair(random);
      move = { x: move.x + hx * sigma, y: move.y + hy * sigma };
    }
    if (outliersLeft > 0 && point.role === "fit") {
      outliersLeft--;
      const angle = random() * Math.PI * 2;
      ref = {
        x: point.ref.x + Math.cos(angle) * outlierMagnitude,
        y: point.ref.y + Math.sin(angle) * outlierMagnitude
      };
      move = { ...point.move };
    }
    return { ...point, ref, move };
  });
}

// ── Fixture factory ──────────────────────────────────────────────

export function createSyntheticFixture(
  scenario: SyntheticFixtureScenario,
  options: SyntheticFixtureOptions = {}
): SyntheticFixture {
  const width = options.width ?? SYNTHETIC_DEFAULT_WIDTH;
  const height = options.height ?? SYNTHETIC_DEFAULT_HEIGHT;
  const truth = createSyntheticGroundTruth(scenario, width, height);
  const reference = renderReferenceImage(width, height);
  const moving = renderMovingImage(reference, truth);
  const points = createSyntheticLandmarks(truth, { ...options, width, height });
  return {
    scenario,
    width,
    height,
    reference,
    moving,
    truth,
    points,
    fitPoints: points.filter((point) => point.role === "fit"),
    checkPoints: points.filter((point) => point.role === "check")
  };
}

export function createAllSyntheticFixtures(
  options: SyntheticFixtureOptions = {}
): SyntheticFixture[] {
  return SYNTHETIC_SCENARIOS.map((scenario) => createSyntheticFixture(scenario, options));
}
