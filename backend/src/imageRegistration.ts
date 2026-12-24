/**
 * Automatic image registration (Gate 7).
 *
 * Deterministic, server-side, no external native dependency: grayscale
 * normalized cross-correlation with a coarse-to-fine translation pyramid,
 * then an angle/scale search (and local refinement) around the moving image
 * centre. Same input bytes always produce the same numbers.
 *
 * Convention matches shared/src/imageWorkspace.ts: pixel centres live at
 * `(i + 0.5, j + 0.5)` in continuous canvas coordinates, and the returned
 * transform maps moving-image coordinates into reference-image coordinates:
 *   T(p) = R(theta) * scale * (p - pivot) + pivot + (dx, dy)
 */
import sharp from "sharp";
import { readQoiFile, readQoiHeaderFromFile } from "./qoiImage.js";
import {
  normalizeAngle,
  type WorkspaceAutoResult
} from "shared/imageWorkspace";

export interface GrayImage {
  width: number;
  height: number;
  data: Float32Array;
}

export interface RegisterOptions {
  lowConfidenceThreshold?: number;
}

export interface AutoRegisterOutput extends WorkspaceAutoResult {
  lowConfidence: boolean;
  elapsedMs: number;
}

const DEFAULT_MAX_EDGE = 512;
const DEFAULT_LOW_CONFIDENCE = 0.2;
const COARSE_ANGLE_RANGE = 10;
const COARSE_ANGLE_STEP = 0.5;
const COARSE_SCALE_MIN = 0.98;
const COARSE_SCALE_MAX = 1.02;
const COARSE_SCALE_STEP = 0.01;

export async function readSourceDimensions(
  filePath: string,
  format: string
): Promise<{ width: number; height: number }> {
  if (format === "qoi") {
    const header = await readQoiHeaderFromFile(filePath);
    if (header) return { width: header.width, height: header.height };
  }
  const meta = await sharp(filePath).metadata();
  if (!meta.width || !meta.height) throw new Error("Unable to read image dimensions");
  return { width: meta.width, height: meta.height };
}

/**
 * Load one source as a grayscale working image scaled by `scale`
 * (dimensions rounded to at least one pixel). QOI goes through the shared
 * codec; everything else through sharp.
 */
export async function loadGrayAtScale(
  filePath: string,
  format: string,
  scale: number
): Promise<GrayImage> {
  const width = await sharpDimensions(filePath, format);
  const targetW = Math.max(1, Math.round(width.width * scale));
  const targetH = Math.max(1, Math.round(width.height * scale));
  let pipeline: sharp.Sharp;
  if (format === "qoi") {
    const decoded = await readQoiFile(filePath);
    pipeline = sharp(Buffer.from(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength), {
      raw: { width: decoded.width, height: decoded.height, channels: 4 }
    });
  } else {
    pipeline = sharp(filePath, { failOn: "none" });
  }
  const { data, info } = await pipeline
    .resize(targetW, targetH, { fit: "fill" })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const count = info.width * info.height;
  const gray = new Float32Array(count);
  for (let i = 0; i < count; i += 1) gray[i] = data[i] ?? 0;
  return { width: info.width, height: info.height, data: gray };
}

async function sharpDimensions(
  filePath: string,
  format: string
): Promise<{ width: number; height: number }> {
  return readSourceDimensions(filePath, format);
}

function downsampleBox(src: GrayImage, factor: number): GrayImage {
  const width = Math.max(1, Math.floor(src.width / factor));
  const height = Math.max(1, Math.floor(src.height / factor));
  const out = new Float32Array(width * height);
  const inv = 1 / (factor * factor);
  for (let y = 0; y < height; y += 1) {
    const sy = y * factor;
    for (let x = 0; x < width; x += 1) {
      const sx = x * factor;
      let sum = 0;
      for (let dy = 0; dy < factor; dy += 1) {
        const row = (sy + dy) * src.width + sx;
        for (let dx = 0; dx < factor; dx += 1) sum += src.data[row + dx];
      }
      out[y * width + x] = sum * inv;
    }
  }
  return { width, height, data: out };
}

/** NCC between ref(q) and move(q + (dx, dy)) over the overlap region. */
function nccIntegerShift(ref: GrayImage, move: GrayImage, dx: number, dy: number): { score: number; overlap: number } {
  const x0 = Math.max(0, -dx);
  const x1 = Math.min(ref.width, move.width - dx);
  const y0 = Math.max(0, -dy);
  const y1 = Math.min(ref.height, move.height - dy);
  const ow = x1 - x0;
  const oh = y1 - y0;
  if (ow <= 1 || oh <= 1) return { score: 0, overlap: 0 };
  let n = 0;
  let sumA = 0;
  let sumB = 0;
  let sumA2 = 0;
  let sumB2 = 0;
  let sumAB = 0;
  for (let y = y0; y < y1; y += 1) {
    const refRow = y * ref.width + x0;
    const moveRow = (y + dy) * move.width + (x0 + dx);
    for (let x = 0; x < ow; x += 1) {
      const a = ref.data[refRow + x];
      const b = move.data[moveRow + x];
      n += 1;
      sumA += a;
      sumB += b;
      sumA2 += a * a;
      sumB2 += b * b;
      sumAB += a * b;
    }
  }
  if (n < 16) return { score: 0, overlap: n };
  const cov = sumAB - (sumA * sumB) / n;
  const varA = sumA2 - (sumA * sumA) / n;
  const varB = sumB2 - (sumB * sumB) / n;
  if (varA <= 1e-6 || varB <= 1e-6) return { score: 0, overlap: n };
  return { score: cov / Math.sqrt(varA * varB), overlap: n };
}

function nccTransform(
  ref: GrayImage,
  move: GrayImage,
  theta: number,
  scale: number,
  dx: number,
  dy: number,
  pivotX: number,
  pivotY: number
): number {
  if (!(scale > 0) || !Number.isFinite(scale)) return 0;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  // T maps moving q -> reference p:
  //   p = pivot + scale * R(theta) * (q - pivot) + (dx, dy)
  // Score reference(T(q)) against moving(q): high when T aligns moving onto ref.
  const a = scale * cos;
  const b = -scale * sin;
  const c = scale * sin;
  const d = scale * cos;
  let n = 0;
  let sumA = 0;
  let sumB = 0;
  let sumA2 = 0;
  let sumB2 = 0;
  let sumAB = 0;
  const mw = move.width;
  const mh = move.height;
  const mdata = move.data;
  const rw = ref.width;
  const rh = ref.height;
  const rdata = ref.data;
  // p(q) - pivot = L*(q - pivot) + (dx, dy)
  const baseX = pivotX + dx + a * (0.5 - pivotX) + b * (0.5 - pivotY);
  const baseY = pivotY + dy + c * (0.5 - pivotX) + d * (0.5 - pivotY);

  for (let y = 0; y < mh; y += 1) {
    let px = baseX + b * y;
    let py = baseY + d * y;
    const moveRow = y * mw;
    for (let x = 0; x < mw; x += 1) {
      // px/py are continuous reference coordinates; pixel centres sit at (i + 0.5).
      if (px >= 0 && px <= rw && py >= 0 && py <= rh) {
        const u = px - 0.5;
        const v = py - 0.5;
        const x0 = Math.floor(u);
        const y0 = Math.floor(v);
        const fx = u - x0;
        const fy = v - y0;
        const xa = x0 < 0 ? 0 : x0 >= rw - 1 ? rw - 1 : x0;
        const xb = xa + 1 < rw ? xa + 1 : xa;
        const ya = y0 < 0 ? 0 : y0 >= rh - 1 ? rh - 1 : y0;
        const yb = ya + 1 < rh ? ya + 1 : ya;
        const v00 = rdata[ya * rw + xa];
        const v10 = rdata[ya * rw + xb];
        const v01 = rdata[yb * rw + xa];
        const v11 = rdata[yb * rw + xb];
        const av = (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
        const bv = mdata[moveRow + x];
        n += 1;
        sumA += av;
        sumB += bv;
        sumA2 += av * av;
        sumB2 += bv * bv;
        sumAB += av * bv;
      }
      px += a;
      py += c;
    }
  }
  if (n < 64) return 0;
  const cov = sumAB - (sumA * sumB) / n;
  const varA = sumA2 - (sumA * sumA) / n;
  const varB = sumB2 - (sumB * sumB) / n;
  if (varA <= 1e-6 || varB <= 1e-6) return 0;
  return cov / Math.sqrt(varA * varB);
}

function estimateTranslation(ref: GrayImage, move: GrayImage): { dx: number; dy: number } {
  const levels = [8, 4, 2, 1].filter((f) => ref.width >= f * 4 && move.width >= f * 4);
  const pyramid = levels.map((f) => ({
    factor: f,
    ref: f === 1 ? ref : downsampleBox(ref, f),
    move: f === 1 ? move : downsampleBox(move, f)
  }));
  let dx = 0;
  let dy = 0;
  let first = true;
  for (let index = 0; index < pyramid.length; index += 1) {
    const level = pyramid[index];
    const { ref: r, move: m } = level;
    let searchRadiusX: number;
    let searchRadiusY: number;
    let centerX = 0;
    let centerY = 0;
    if (first) {
      searchRadiusX = Math.min(48, Math.ceil(r.width * 0.3));
      searchRadiusY = Math.min(48, Math.ceil(r.height * 0.3));
      first = false;
    } else {
      centerX = dx;
      centerY = dy;
      searchRadiusX = 3;
      searchRadiusY = 3;
    }
    const minOverlap = Math.max(
      16,
      Math.floor(
        Math.min(r.width * r.height, m.width * m.height) * (level.factor === 8 ? 0.2 : 0.05)
      )
    );
    let bestScore = -Infinity;
    let bestDx = centerX;
    let bestDy = centerY;
    for (let oy = centerY - searchRadiusY; oy <= centerY + searchRadiusY; oy += 1) {
      for (let ox = centerX - searchRadiusX; ox <= centerX + searchRadiusX; ox += 1) {
        const result = nccIntegerShift(m, r, ox, oy);
        if (result.overlap < minOverlap) continue;
        if (result.score > bestScore) {
          bestScore = result.score;
          bestDx = ox;
          bestDy = oy;
        }
      }
    }
    const nextFactor = pyramid[index + 1]?.factor;
    const ratio = nextFactor && nextFactor > 0 ? level.factor / nextFactor : 1;
    dx = bestDx * ratio;
    dy = bestDy * ratio;
  }
  return { dx, dy };
}

/**
 * Core registration on already-working-resolution grayscale images. Returned
 * dx/dy/pivot are in the same coordinate units as the supplied images.
 */
export function autoRegisterGrayscale(
  ref: GrayImage,
  move: GrayImage,
  options: RegisterOptions = {}
): AutoRegisterOutput {
  const started = Date.now();
  const lowConfidenceThreshold = options.lowConfidenceThreshold ?? DEFAULT_LOW_CONFIDENCE;
  const pivotX = move.width / 2;
  const pivotY = move.height / 2;

  // ── Stage 1: translation pyramid ──────────────────────────────
  const coarse = estimateTranslation(ref, move);
  let dx = coarse.dx;
  let dy = coarse.dy;
  let thetaDeg = 0;
  let scale = 1;

  const halfRef = ref.width >= 64 ? downsampleBox(ref, 2) : ref;
  const halfMove = move.width >= 64 ? downsampleBox(move, 2) : move;
  const factor = halfRef.width === ref.width ? 1 : 2;
  const halfPivotX = pivotX / factor;
  const halfPivotY = pivotY / factor;
  const evalHalf = (theta: number, s: number, x: number, y: number): number =>
    nccTransform(halfRef, halfMove, theta, s, x / factor, y / factor, halfPivotX, halfPivotY);

  // For the coarse search, quarter-res grids keep the 205 candidates cheap.
  const qFactor = ref.width >= 128 && move.width >= 128 ? 4 : factor;
  const quarterRef =
    qFactor === 4 ? downsampleBox(ref, 4) : qFactor === 2 ? halfRef : ref;
  const quarterMove =
    qFactor === 4 ? downsampleBox(move, 4) : qFactor === 2 ? halfMove : move;
  const qScale = qFactor / factor;
  const quarterDivisor = factor * qScale;
  const quarterPivotX = pivotX / quarterDivisor;
  const quarterPivotY = pivotY / quarterDivisor;
  const evalQuarter = (theta: number, s: number, x: number, y: number): number =>
    nccTransform(
      quarterRef,
      quarterMove,
      theta,
      s,
      x / quarterDivisor,
      y / quarterDivisor,
      quarterPivotX,
      quarterPivotY
    );

  // ── Stage 2: coarse angle & scale grid ────────────────────────
  let bestScore = -Infinity;
  let bestTheta = 0;
  let bestScale = 1;
  for (let angle = -COARSE_ANGLE_RANGE; angle <= COARSE_ANGLE_RANGE + 1e-9; angle += COARSE_ANGLE_STEP) {
    const theta = (angle * Math.PI) / 180;
    for (let s = COARSE_SCALE_MIN; s <= COARSE_SCALE_MAX + 1e-9; s += COARSE_SCALE_STEP) {
      const score = evalQuarter(theta, s, dx, dy);
      if (score > bestScore) {
        bestScore = score;
        bestTheta = angle;
        bestScale = s;
      }
    }
  }

  thetaDeg = bestTheta;
  scale = bestScale;

  // ── Refine at half resolution: angle, scale, translation ─────
  const sweepAngle = (center: number, span: number, step: number): void => {
    let value = center;
    let best = -Infinity;
    for (let a = center - span; a <= center + span + 1e-9; a += step) {
      const score = evalHalf((a * Math.PI) / 180, scale, dx, dy);
      if (score > best) {
        best = score;
        value = a;
      }
    }
    thetaDeg = value;
  };
  const sweepScale = (center: number, span: number, step: number): void => {
    let value = center;
    let best = -Infinity;
    for (let s = center - span; s <= center + span + 1e-9; s += step) {
      const score = evalHalf((thetaDeg * Math.PI) / 180, s, dx, dy);
      if (score > best) {
        best = score;
        value = s;
      }
    }
    scale = value;
  };
  const sweepDx = (span: number, step: number): void => {
    const center = dx;
    let value = center;
    let best = -Infinity;
    for (let x = center - span; x <= center + span + 1e-9; x += step) {
      const score = evalHalf((thetaDeg * Math.PI) / 180, scale, x, dy);
      if (score > best) {
        best = score;
        value = x;
      }
    }
    dx = value;
  };
  const sweepDy = (span: number, step: number): void => {
    const center = dy;
    let value = center;
    let best = -Infinity;
    for (let y = center - span; y <= center + span + 1e-9; y += step) {
      const score = evalHalf((thetaDeg * Math.PI) / 180, scale, dx, y);
      if (score > best) {
        best = score;
        value = y;
      }
    }
    dy = value;
  };

  sweepAngle(thetaDeg, 0.5, 0.1);
  sweepScale(scale, 0.012, 0.002);
  sweepDx(2, 0.25);
  sweepDy(2, 0.25);
  sweepAngle(thetaDeg, 0.12, 0.03);
  sweepScale(scale, 0.003, 0.0005);
  sweepDx(0.4, 0.1);
  sweepDy(0.4, 0.1);

  // ── Final polish at working resolution ────────────────────────
  const evalFull = (theta: number, s: number, x: number, y: number): number =>
    nccTransform(ref, move, theta, s, x, y, pivotX, pivotY);
  const finalAngleSweep = (): void => {
    let value = thetaDeg;
    let best = -Infinity;
    for (let a = thetaDeg - 0.08; a <= thetaDeg + 0.08 + 1e-9; a += 0.02) {
      const score = evalFull((a * Math.PI) / 180, scale, dx, dy);
      if (score > best) {
        best = score;
        value = a;
      }
    }
    thetaDeg = value;
  };
  const finalScaleSweep = (): void => {
    let value = scale;
    let best = -Infinity;
    for (let s = scale - 0.002; s <= scale + 0.002 + 1e-9; s += 0.0005) {
      const score = evalFull((thetaDeg * Math.PI) / 180, s, dx, dy);
      if (score > best) {
        best = score;
        value = s;
      }
    }
    scale = value;
  };
  const finalDx = (): void => {
    let value = dx;
    let best = -Infinity;
    for (let x = dx - 0.3; x <= dx + 0.3 + 1e-9; x += 0.05) {
      const score = evalFull((thetaDeg * Math.PI) / 180, scale, x, dy);
      if (score > best) {
        best = score;
        value = x;
      }
    }
    dx = value;
  };
  const finalDy = (): void => {
    let value = dy;
    let best = -Infinity;
    for (let y = dy - 0.3; y <= dy + 0.3 + 1e-9; y += 0.05) {
      const score = evalFull((thetaDeg * Math.PI) / 180, scale, dx, y);
      if (score > best) {
        best = score;
        value = y;
      }
    }
    dy = value;
  };
  finalDx();
  finalDy();
  finalAngleSweep();
  finalScaleSweep();
  finalDx();
  finalDy();

  const score = evalFull((thetaDeg * Math.PI) / 180, scale, dx, dy);
  const elapsedMs = Date.now() - started;
  return {
    dx,
    dy,
    rotationDeg: normalizeAngle(thetaDeg),
    scale,
    score: Number.isFinite(score) ? score : 0,
    method: "ncc-coarse-to-fine",
    params: {
      maxEdge: Math.max(ref.width, ref.height),
      coarseAngleRangeDeg: COARSE_ANGLE_RANGE,
      coarseAngleStepDeg: COARSE_ANGLE_STEP,
      coarseScaleRange: [COARSE_SCALE_MIN, COARSE_SCALE_MAX],
      coarseScaleStep: COARSE_SCALE_STEP,
      refineAngleStepDeg: 0.02,
      refineScaleStep: 0.0005,
      pivot: { x: pivotX, y: pivotY }
    },
    lowConfidence: score < lowConfidenceThreshold,
    elapsedMs
  };
}

/** Compute the shared working scale for two images under a max-edge cap. */
export function registrationScale(
  refDims: { width: number; height: number },
  moveDims: { width: number; height: number },
  maxEdge = DEFAULT_MAX_EDGE
): number {
  const maxDim = Math.max(refDims.width, refDims.height, moveDims.width, moveDims.height);
  return maxDim <= 0 ? 1 : Math.min(1, maxEdge / maxDim);
}

/**
 * Load two library files, register them at a common working scale, and return
 * the transform in the reference image's native pixel coordinates.
 */
export async function autoRegisterFiles(params: {
  referencePath: string;
  referenceFormat: string;
  movingPath: string;
  movingFormat: string;
  maxEdge?: number;
  options?: RegisterOptions;
}): Promise<AutoRegisterOutput & { referenceWidth: number; referenceHeight: number; movingWidth: number; movingHeight: number }> {
  const started = Date.now();
  const refDims = await readSourceDimensions(params.referencePath, params.referenceFormat);
  const moveDims = await readSourceDimensions(params.movingPath, params.movingFormat);
  const scale = registrationScale(refDims, moveDims, params.maxEdge ?? DEFAULT_MAX_EDGE);
  const refGray = await loadGrayAtScale(params.referencePath, params.referenceFormat, scale);
  const moveGray = await loadGrayAtScale(params.movingPath, params.movingFormat, scale);
  const result = autoRegisterGrayscale(refGray, moveGray, params.options);
  const inv = 1 / scale;
  const pivotX = result.params.pivot && typeof result.params.pivot === "object"
    ? ((result.params.pivot as { x?: number }).x ?? moveGray.width / 2) * inv
    : (moveGray.width / 2) * inv;
  const pivotY = result.params.pivot && typeof result.params.pivot === "object"
    ? ((result.params.pivot as { y?: number }).y ?? moveGray.height / 2) * inv
    : (moveGray.height / 2) * inv;
  return {
    ...result,
    dx: result.dx * inv,
    dy: result.dy * inv,
    params: {
      ...result.params,
      workingScale: scale,
      pivot: { x: pivotX, y: pivotY },
      maxEdge: params.maxEdge ?? DEFAULT_MAX_EDGE
    },
    elapsedMs: Date.now() - started,
    referenceWidth: refDims.width,
    referenceHeight: refDims.height,
    movingWidth: moveDims.width,
    movingHeight: moveDims.height
  };
}

/** Test helper: always throws a typed error for unreadable inputs. */
export class RegistrationError extends Error {
  status = 400;
  code: string;
  constructor(message: string, code = "registration_error") {
    super(message);
    this.code = code;
  }
}

/** Read raw RGBA bytes through sharp (handy for tests and diagnostics). */
export async function loadRgba(filePath: string): Promise<{ width: number; height: number; data: Buffer }> {
  const { data, info } = await sharp(filePath, { failOn: "none" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 4) throw new RegistrationError("Unexpected channel count");
  return { width: info.width, height: info.height, data };
}
