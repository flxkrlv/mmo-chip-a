/**
 * Automatic image registration (Gate 7).
 *
 * Deterministic, server-side, no external native dependency: blurred-intensity
 * normalized cross-correlation over a full-turn rotation sweep and a
 * 0.5x-2.0x scale sweep, with centroid-based translation initialisation,
 * non-maximum candidate suppression, then coarse -> medium -> full resolution
 * local refinement. Blur widens the correlation basin enough for the 3 degree
 * / 0.1 scale coarse grid to hand the pose to finer levels. Final confidence
 * is plain intensity NCC at the converged pose. Same input bytes always
 * produce the same numbers.
 *
 * Convention matches shared/src/imageWorkspace.ts: pixel centres live at
 * `(i + 0.5, j + 0.5)` in continuous canvas coordinates, and the returned
 * transform maps moving-image coordinates into reference-image coordinates:
 *   T(p) = R(theta) * scale * (p - pivot) + pivot + (dx, dy)
 *
 * Resource bounds: decoding rejects inputs above REGISTRATION_MAX_INPUT_PIXELS
 * (`limitInputPixels`), the working image is capped at 1024 px on its long
 * edge, and heavy jobs run through a bounded FIFO queue (default concurrency
 * 1, env IMAGE_REGISTRATION_CONCURRENCY=1..2) so concurrent requests cannot
 * stack multiple full-resolution decodes at once.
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
  /** Cached 32-level intensity bins for mutual-information scoring. */
  bins?: Uint8Array;
}

export interface RegisterOptions {
  lowConfidenceThreshold?: number;
  /** Coarse rotation sweep step in degrees (default 3, full 360 deg turn). */
  angleStepDeg?: number;
  /** Uniform scale search bounds/step (defaults 0.5 / 2.0 / 0.1). */
  scaleMin?: number;
  scaleMax?: number;
  scaleStep?: number;
}

export interface AutoRegisterOutput extends WorkspaceAutoResult {
  lowConfidence: boolean;
  elapsedMs: number;
}

export const REGISTRATION_MAX_EDGE = 1024;
export const REGISTRATION_MAX_INPUT_PIXELS = Math.max(
  1_000_000,
  Number(process.env.IMAGE_REGISTRATION_MAX_INPUT_PIXELS ?? 0) || 160_000_000
);
export const REGISTRATION_MAX_CONCURRENCY = Math.max(
  1,
  Math.min(2, Number(process.env.IMAGE_REGISTRATION_CONCURRENCY ?? 0) || 1)
);

const DEFAULT_MAX_EDGE = REGISTRATION_MAX_EDGE;
const DEFAULT_LOW_CONFIDENCE = 0.2;
const FULL_TURN_DEG = 360;
const DEFAULT_ANGLE_STEP_DEG = 3;
const DEFAULT_SCALE_MIN = 0.5;
const DEFAULT_SCALE_MAX = 2;
const DEFAULT_SCALE_STEP = 0.1;
const COARSE_EDGE_PX = 128;
const MEDIUM_EDGE_PX = 512;
const MEDIUM_REFINE_CANDIDATES = 4;
const MAX_CANDIDATES = 4;
/** Raw coarse peaks refined with the translation grid before suppression. */
const RAW_COARSE_POOL = 12;
/** Suppress near-duplicate poses after translation refinement. */
const NMS_REFINED_ANGLE_DEG = 5;
const NMS_REFINED_SCALE = 0.08;
/** Rank weight reaches 1 when this fraction of the smaller effective image overlaps. */
const COVERAGE_FULL_AT = 0.5;
const MIN_OVERLAP_SAMPLES = 64;
const DEG = Math.PI / 180;

export class RegistrationError extends Error {
  status = 400;
  code: string;
  constructor(message: string, code = "registration_error") {
    super(message);
    this.code = code;
  }
}

/** Reject images whose raw decode would exceed the registration memory budget. */
export function assertRegistrationInputSize(width: number, height: number): void {
  if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) {
    throw new RegistrationError("Invalid image dimensions", "invalid_dimensions");
  }
  if (width * height > REGISTRATION_MAX_INPUT_PIXELS) {
    throw new RegistrationError(
      `Image exceeds the ${REGISTRATION_MAX_INPUT_PIXELS} pixel registration limit`,
      "image_too_large"
    );
  }
}

// ── Bounded job queue ────────────────────────────────────────────

/**
 * Small FIFO concurrency gate. Heavy image decodes (12000x5900 PNG is
 * ~290 MB RGBA) must not run concurrently or the process OOMs.
 */
export class RegistrationTaskQueue {
  private readonly pending: Array<() => void> = [];
  private active = 0;
  private peakActive = 0;

  constructor(private readonly maxConcurrent: number) {}

  get activeCount(): number {
    return this.active;
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  get peakConcurrency(): number {
    return this.peakActive;
  }

  run<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = (): void => {
        this.active += 1;
        if (this.active > this.peakActive) this.peakActive = this.active;
        void Promise.resolve()
          .then(task)
          .then(resolve, reject)
          .finally(() => {
            this.active -= 1;
            this.pump();
          });
      };
      this.pending.push(start);
      this.pump();
    });
  }

  private pump(): void {
    while (this.active < this.maxConcurrent && this.pending.length > 0) {
      const start = this.pending.shift();
      if (!start) return;
      start();
    }
  }
}

const registrationQueue = new RegistrationTaskQueue(REGISTRATION_MAX_CONCURRENCY);

export function registrationQueueStats(): { active: number; pending: number; maxConcurrent: number } {
  return {
    active: registrationQueue.activeCount,
    pending: registrationQueue.pendingCount,
    maxConcurrent: REGISTRATION_MAX_CONCURRENCY
  };
}

// ── Input loading ────────────────────────────────────────────────

export async function readSourceDimensions(
  filePath: string,
  format: string
): Promise<{ width: number; height: number }> {
  if (format === "qoi") {
    const header = await readQoiHeaderFromFile(filePath);
    if (header) {
      assertRegistrationInputSize(header.width, header.height);
      return { width: header.width, height: header.height };
    }
  }
  const meta = await sharp(filePath, {
    failOn: "none",
    limitInputPixels: REGISTRATION_MAX_INPUT_PIXELS
  }).metadata();
  if (!meta.width || !meta.height) throw new Error("Unable to read image dimensions");
  assertRegistrationInputSize(meta.width, meta.height);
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
  const dims = await readSourceDimensions(filePath, format);
  const targetW = Math.max(1, Math.round(dims.width * scale));
  const targetH = Math.max(1, Math.round(dims.height * scale));
  let pipeline: sharp.Sharp;
  if (format === "qoi") {
    const decoded = await readQoiFile(filePath);
    pipeline = sharp(Buffer.from(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength), {
      raw: { width: decoded.width, height: decoded.height, channels: 4 },
      limitInputPixels: REGISTRATION_MAX_INPUT_PIXELS
    });
  } else {
    pipeline = sharp(filePath, {
      failOn: "none",
      limitInputPixels: REGISTRATION_MAX_INPUT_PIXELS,
      sequentialRead: true
    });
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

// ── Image features ───────────────────────────────────────────────

function downsampleBox(src: GrayImage, factor: number): GrayImage {
  if (!(factor > 1) || src.width < factor || src.height < factor) return src;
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

/**
 * Separable box blur. At the coarse pyramid level a 2 px radius smooths the
 * fine texture so the correlation basin survives centroid misalignment.
 */
function blurBox(src: GrayImage, radius: number): GrayImage {
  if (!(radius >= 1)) return src;
  const { width, height, data } = src;
  const tmp = new Float32Array(width * height);
  const out = new Float32Array(width * height);
  const r = Math.round(radius);
  const win = 2 * r + 1;
  const clampX = (v: number): number => (v < 0 ? 0 : v >= width ? width - 1 : v);
  const clampY = (v: number): number => (v < 0 ? 0 : v >= height ? height - 1 : v);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let sum = 0;
    for (let x = -r; x <= r; x += 1) sum += data[row + clampX(x)];
    for (let x = 0; x < width; x += 1) {
      tmp[row + x] = sum / win;
      sum += data[row + clampX(x + r + 1)] - data[row + clampX(x - r)];
    }
  }
  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    for (let y = -r; y <= r; y += 1) sum += tmp[clampY(y) * width + x];
    for (let y = 0; y < height; y += 1) {
      out[y * width + x] = sum / win;
      sum += tmp[clampY(y + r + 1) * width + x] - tmp[clampY(y - r) * width + x];
    }
  }
  return { width, height, data: out };
}

/** Weighted centroid of coarse blurred content in continuous pixel coords. */
function featureCentroid(feature: GrayImage): { x: number; y: number } {
  const { width, height, data } = feature;
  let mean = 0;
  for (let i = 0; i < data.length; i += 1) mean += data[i];
  mean = data.length > 0 ? mean / data.length : 0;
  let sum = 0;
  let sumX = 0;
  let sumY = 0;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const w = data[row + x] - mean;
      if (w <= 0) continue;
      sum += w;
      sumX += w * (x + 0.5);
      sumY += w * (y + 0.5);
    }
  }
  if (sum <= 1e-6) return { x: width / 2, y: height / 2 };
  return { x: sumX / sum, y: sumY / sum };
}

// ── NCC evaluation ───────────────────────────────────────────────

interface NccEval {
  score: number;
  overlap: number;
  coverage: number;
  rank: number;
}

/**
 * Mutual-information registration reward on the overlap: normalized MI of the
 * blurred intensities between ref(T(q)) and move(q), range 0..1, scaled by an
 * overlap-coverage weight. NCC alone misaligns images from different process
 * layers (same die, different brightness mapping, sparse shared features):
 * metal arrays can correlate at a bogus scale while the die outline and pads
 * only agree at the true pose. MI is invariant to monotonic intensity changes,
 * so shared geometry drives the search across layers.
 */
const MI_BINS = 32;
const MI_SCALE = MI_BINS / 256;

function nmiEvaluate(
  ref: GrayImage & { bins?: Uint8Array },
  move: GrayImage & { bins?: Uint8Array },
  theta: number,
  scale: number,
  dx: number,
  dy: number,
  pivotX: number,
  pivotY: number
): NccEval {
  const empty: NccEval = { score: 0, overlap: 0, coverage: 0, rank: -Infinity };
  if (!(scale > 0) || !Number.isFinite(scale)) return empty;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const a = scale * cos;
  const b = -scale * sin;
  const c = scale * sin;
  const d = scale * cos;
  const mw = move.width;
  const mh = move.height;
  const rw = ref.width;
  const rh = ref.height;
  if (mw < 1 || mh < 1 || rw < 1 || rh < 1) return empty;
  const mdata = move.data;
  const rdata = ref.data;
  const mbins = move.bins ?? toMiBins(mdata);
  const baseX = pivotX + dx + a * (0.5 - pivotX) + b * (0.5 - pivotY);
  const baseY = pivotY + dy + c * (0.5 - pivotX) + d * (0.5 - pivotY);
  const hist = new Uint32Array(MI_BINS * MI_BINS);
  let n = 0;
  for (let y = 0; y < mh; y += 1) {
    let px = baseX + b * y;
    let py = baseY + d * y;
    const moveRow = y * mw;
    for (let x = 0; x < mw; x += 1) {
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
        const binA = av <= 0 ? 0 : av >= 255 ? MI_BINS - 1 : (av * MI_SCALE) | 0;
        hist[binA * MI_BINS + mbins[moveRow + x]] += 1;
        n += 1;
      }
      px += a;
      py += c;
    }
  }
  if (n < MIN_OVERLAP_SAMPLES) return empty;
  const refMarg = new Uint32Array(MI_BINS);
  const moveMarg = new Uint32Array(MI_BINS);
  for (let ba = 0; ba < MI_BINS; ba += 1) {
    const row = ba * MI_BINS;
    for (let bb = 0; bb < MI_BINS; bb += 1) {
      const c = hist[row + bb];
      if (c === 0) continue;
      refMarg[ba] += c;
      moveMarg[bb] += c;
    }
  }
  let entA = 0;
  let entB = 0;
  for (let i = 0; i < MI_BINS; i += 1) {
    if (refMarg[i] > 0) {
      const p = refMarg[i] / n;
      entA -= p * Math.log2(p);
    }
    if (moveMarg[i] > 0) {
      const p = moveMarg[i] / n;
      entB -= p * Math.log2(p);
    }
  }
  if (entA <= 1e-9 || entB <= 1e-9) {
    return { score: 0, overlap: n, coverage: 0, rank: -Infinity };
  }
  let mi = 0;
  for (let ba = 0; ba < MI_BINS; ba += 1) {
    const row = ba * MI_BINS;
    for (let bb = 0; bb < MI_BINS; bb += 1) {
      const c = hist[row + bb];
      if (c === 0) continue;
      const p = c / n;
      mi += p * Math.log2((c * n) / (refMarg[ba] * moveMarg[bb]));
    }
  }
  const nmi = Math.max(0, Math.min(1, (2 * mi) / (entA + entB)));
  const effectiveArea = Math.max(mw * mh, (rw * rh) / (scale * scale));
  const coverage = n / effectiveArea;
  const weight = Math.min(1, Math.max(0, coverage) / COVERAGE_FULL_AT);
  return { score: nmi, overlap: n, coverage, rank: nmi * weight };
}

function toMiBins(data: Float32Array): Uint8Array {
  const bins = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i += 1) {
    const v = data[i];
    bins[i] = v <= 0 ? 0 : v >= 255 ? MI_BINS - 1 : (v * MI_SCALE) | 0;
  }
  return bins;
}

/**
 * Normalized cross-correlation between ref(T(q)) and move(q) over the overlap,
 * where T maps moving coordinates into reference coordinates:
 *   p = pivot + scale * R(theta) * (q - pivot) + (dx, dy)
 * The returned rank multiplies the score by an overlap-coverage weight so a
 * tiny corner overlap at an extreme scale cannot outrank a real alignment.
 */
function nccEvaluate(
  ref: GrayImage,
  move: GrayImage,
  theta: number,
  scale: number,
  dx: number,
  dy: number,
  pivotX: number,
  pivotY: number
): NccEval {
  const empty: NccEval = { score: 0, overlap: 0, coverage: 0, rank: -Infinity };
  if (!(scale > 0) || !Number.isFinite(scale)) return empty;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const a = scale * cos;
  const b = -scale * sin;
  const c = scale * sin;
  const d = scale * cos;
  const mw = move.width;
  const mh = move.height;
  const rw = ref.width;
  const rh = ref.height;
  if (mw < 1 || mh < 1 || rw < 1 || rh < 1) return empty;
  const mdata = move.data;
  const rdata = ref.data;
  // p(q) - pivot = L*(q - pivot) + (dx, dy)
  const baseX = pivotX + dx + a * (0.5 - pivotX) + b * (0.5 - pivotY);
  const baseY = pivotY + dy + c * (0.5 - pivotX) + d * (0.5 - pivotY);
  let n = 0;
  let sumA = 0;
  let sumB = 0;
  let sumA2 = 0;
  let sumB2 = 0;
  let sumAB = 0;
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
  if (n < MIN_OVERLAP_SAMPLES) return empty;
  const cov = sumAB - (sumA * sumB) / n;
  const varA = sumA2 - (sumA * sumA) / n;
  const varB = sumB2 - (sumB * sumB) / n;
  if (varA <= 1e-6 || varB <= 1e-6) {
    return { score: 0, overlap: n, coverage: 0, rank: -Infinity };
  }
  const score = cov / Math.sqrt(varA * varB);
  // Effective overlap: moving pixels inside ref, nor relative to the larger
  // of the moving footprint and the reference area / scale^2.
  const effectiveArea = Math.max(mw * mh, (rw * rh) / (scale * scale));
  const coverage = n / effectiveArea;
  const weight = Math.min(1, Math.max(0, coverage) / COVERAGE_FULL_AT);
  const rank = score > 0 ? score * weight : score;
  return { score, overlap: n, coverage, rank };
}

// ── Pyramid levels ───────────────────────────────────────────────

interface Level {
  factor: number;
  gray: GrayImage;
  feature: GrayImage;
  pivotX: number;
  pivotY: number;
}

function pyramidFactor(workWidth: number, workHeight: number, targetEdge: number): number {
  const maxDim = Math.max(workWidth, workHeight);
  const minDim = Math.min(workWidth, workHeight);
  let factor = 1;
  while (maxDim / factor > targetEdge && factor * 2 <= minDim && factor < 64) factor *= 2;
  return factor;
}

function buildLevel(
  fullGray: GrayImage,
  factor: number,
  pivotWorkX: number,
  pivotWorkY: number,
  blurRadius = 0
): Level {
  const gray = factor > 1 ? downsampleBox(fullGray, factor) : fullGray;
  const feature = blurRadius > 0 ? blurBox(gray, blurRadius) : gray;
  feature.bins = toMiBins(feature.data);
  return {
    factor,
    gray,
    feature,
    pivotX: pivotWorkX / factor,
    pivotY: pivotWorkY / factor
  };
}

interface Pose {
  angleDeg: number;
  scale: number;
  /** Translation in full working-resolution pixels. */
  dx: number;
  dy: number;
}

function evaluatePose(refLevel: Level, moveLevel: Level, pose: Pose): NccEval {
  return nmiEvaluate(
    refLevel.feature,
    moveLevel.feature,
    pose.angleDeg * DEG,
    pose.scale,
    pose.dx / moveLevel.factor,
    pose.dy / moveLevel.factor,
    moveLevel.pivotX,
    moveLevel.pivotY
  );
}

function sweepAngle(
  refLevel: Level,
  moveLevel: Level,
  pose: Pose,
  spanDeg: number,
  stepDeg: number
): void {
  const center = pose.angleDeg;
  let bestValue = center;
  let bestRank = evaluatePose(refLevel, moveLevel, pose).rank;
  for (let a = center - spanDeg; a <= center + spanDeg + 1e-9; a += stepDeg) {
    const rank = evaluatePose(refLevel, moveLevel, { ...pose, angleDeg: a }).rank;
    if (rank > bestRank) {
      bestRank = rank;
      bestValue = a;
    }
  }
  pose.angleDeg = bestValue;
}

function sweepScale(
  refLevel: Level,
  moveLevel: Level,
  pose: Pose,
  span: number,
  step: number
): void {
  const center = pose.scale;
  let bestValue = center;
  let bestRank = evaluatePose(refLevel, moveLevel, pose).rank;
  for (let s = center - span; s <= center + span + 1e-9; s += step) {
    if (!(s > 0.01)) continue;
    const rank = evaluatePose(refLevel, moveLevel, { ...pose, scale: s }).rank;
    if (rank > bestRank) {
      bestRank = rank;
      bestValue = s;
    }
  }
  pose.scale = bestValue;
}

function sweepTranslation(
  refLevel: Level,
  moveLevel: Level,
  pose: Pose,
  axis: "dx" | "dy",
  span: number,
  step: number
): void {
  const center = pose[axis];
  let bestValue = center;
  let bestRank = evaluatePose(refLevel, moveLevel, pose).rank;
  for (let value = center - span; value <= center + span + 1e-9; value += step) {
    const rank = evaluatePose(refLevel, moveLevel, { ...pose, [axis]: value }).rank;
    if (rank > bestRank) {
      bestRank = rank;
      bestValue = value;
    }
  }
  pose[axis] = bestValue;
}

interface Candidate extends Pose {
  rank: number;
  score: number;
  order: number;
}

function angleDistance(a: number, b: number): number {
  const diff = Math.abs((((a - b) % 360) + 540) % 360 - 180);
  return diff;
}

// ── Core registration ────────────────────────────────────────────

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
  const angleStepDeg = Math.max(0.5, Math.min(45, options.angleStepDeg ?? DEFAULT_ANGLE_STEP_DEG));
  const scaleMin = Math.max(0.1, options.scaleMin ?? DEFAULT_SCALE_MIN);
  const scaleMax = Math.max(scaleMin, options.scaleMax ?? DEFAULT_SCALE_MAX);
  const scaleStep = Math.max(0.01, options.scaleStep ?? DEFAULT_SCALE_STEP);

  const pivotWorkX = move.width / 2;
  const pivotWorkY = move.height / 2;

  const coarseFactor = pyramidFactor(ref.width, ref.height, COARSE_EDGE_PX);
  const mediumFactor = pyramidFactor(ref.width, ref.height, MEDIUM_EDGE_PX);
  const coarseRef = buildLevel(ref, coarseFactor, pivotWorkX, pivotWorkY, 2);
  const coarseMove = buildLevel(move, coarseFactor, pivotWorkX, pivotWorkY, 2);
  const mediumRef = buildLevel(ref, mediumFactor, pivotWorkX, pivotWorkY, 2);
  const mediumMove = buildLevel(move, mediumFactor, pivotWorkX, pivotWorkY, 2);
  const fullRef = buildLevel(ref, 1, pivotWorkX, pivotWorkY, 1);
  const fullMove = buildLevel(move, 1, pivotWorkX, pivotWorkY, 1);

  // Centroid translation start (per candidate angle/scale), in coarse level px.
  const refCentroid = featureCentroid(coarseRef.feature);
  const moveCentroid = featureCentroid(coarseMove.feature);
  const coarsePivotX = coarseMove.pivotX;
  const coarsePivotY = coarseMove.pivotY;
  const centroidTranslation = (theta: number, scale: number): { dx: number; dy: number } => {
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    const relX = moveCentroid.x - coarsePivotX;
    const relY = moveCentroid.y - coarsePivotY;
    const mappedX = coarsePivotX + scale * (cos * relX - sin * relY);
    const mappedY = coarsePivotY + scale * (sin * relX + cos * relY);
    return { dx: refCentroid.x - mappedX, dy: refCentroid.y - mappedY };
  };

  // ── Stage 1: full-turn angle x scale coarse sweep ──────────────
  const coarseCandidates: Candidate[] = [];
  let order = 0;
  for (
    let angleDeg = 0;
    angleDeg < FULL_TURN_DEG - 1e-9;
    angleDeg += angleStepDeg
  ) {
    const theta = angleDeg * DEG;
    for (let s = scaleMin; s <= scaleMax + 1e-9; s += scaleStep) {
      const scale = Math.round(s * 1000) / 1000;
      const shift = centroidTranslation(theta, scale);
      // Feature centroids are skewed by layer appearance (one image can be
      // mostly metal pads, the other mostly substrate). Evaluate the centred
      // start as well: same-framed captures align near zero translation, and
      // taking the better start per (angle, scale) keeps the centroid path for
      // genuinely shifted subjects.
      const centeredEval = nmiEvaluate(
        coarseRef.feature,
        coarseMove.feature,
        theta,
        scale,
        0,
        0,
        coarsePivotX,
        coarsePivotY
      );
      const shiftedEval = nmiEvaluate(
        coarseRef.feature,
        coarseMove.feature,
        theta,
        scale,
        shift.dx,
        shift.dy,
        coarsePivotX,
        coarsePivotY
      );
      const useCentered = centeredEval.rank >= shiftedEval.rank;
      const evalResult = useCentered ? centeredEval : shiftedEval;
      const startDx = useCentered ? 0 : shift.dx;
      const startDy = useCentered ? 0 : shift.dy;
      coarseCandidates.push({
        angleDeg,
        scale,
        dx: startDx * coarseFactor,
        dy: startDy * coarseFactor,
        rank: evalResult.rank,
        score: evalResult.score,
        order: order++
      });
    }
  }
  coarseCandidates.sort((a, b) => b.rank - a.rank || a.order - b.order);
  // Suppress nothing before translation refinement: on real content the best
  // angle/scale peak can sit one grid step from the winning pose and a coarse
  // NMS would drop it. Refine a wider raw pool, then deduplicate the
  // converged poses below.
  const rawPool = coarseCandidates.slice(0, RAW_COARSE_POOL);

  // ── Stage 2: coarse translation grid per candidate ─────────────
  const coarseStepWork = coarseFactor;
  const coarseRefine = (candidate: Candidate): Candidate => {
    const pose: Pose = {
      angleDeg: candidate.angleDeg,
      scale: candidate.scale,
      dx: candidate.dx,
      dy: candidate.dy
    };
    // Either the centroid start or the centred start can be better when layer
    // contrast skews the gradient centroid; evaluate both before the grid.
    const centered = evaluatePose(coarseRef, coarseMove, { ...pose, dx: 0, dy: 0 });
    const centroidStart = evaluatePose(coarseRef, coarseMove, pose);
    if (centered.rank > centroidStart.rank) {
      pose.dx = 0;
      pose.dy = 0;
    }
    let best = evaluatePose(coarseRef, coarseMove, pose);
    const searchGrid = (radiusWork: number, stepWork: number): void => {
      const centerDx = pose.dx;
      const centerDy = pose.dy;
      let bestDx = centerDx;
      let bestDy = centerDy;
      best = evaluatePose(coarseRef, coarseMove, pose);
      for (let dy = centerDy - radiusWork; dy <= centerDy + radiusWork + 1e-9; dy += stepWork) {
        for (let dx = centerDx - radiusWork; dx <= centerDx + radiusWork + 1e-9; dx += stepWork) {
          const evalResult = evaluatePose(coarseRef, coarseMove, { ...pose, dx, dy });
          if (evalResult.rank > best.rank) {
            best = evalResult;
            bestDx = dx;
            bestDy = dy;
          }
        }
      }
      pose.dx = bestDx;
      pose.dy = bestDy;
    };
    // ±8 coarse px (≈±64 working px at 1024), then half-step precision.
    searchGrid(8 * coarseStepWork, 2 * coarseStepWork);
    searchGrid(2 * coarseStepWork, 0.5 * coarseStepWork);
    return {
      ...candidate,
      dx: pose.dx,
      dy: pose.dy,
      rank: best.rank,
      score: best.score
    };
  };
  const coarseRefined = rawPool.map(coarseRefine);
  coarseRefined.sort((a, b) => b.rank - a.rank || a.order - b.order);

  // Non-maximum suppression on refined poses in (angle, scale) space.
  const picked: Candidate[] = [];
  for (const candidate of coarseRefined) {
    if (
      picked.some(
        (kept) =>
          angleDistance(kept.angleDeg, candidate.angleDeg) <= NMS_REFINED_ANGLE_DEG &&
          Math.abs(kept.scale - candidate.scale) <= NMS_REFINED_SCALE
      )
    ) {
      continue;
    }
    picked.push(candidate);
    if (picked.length >= MAX_CANDIDATES) break;
  }

  // ── Stage 3: medium-level local refinement ───────────────────────
  const mediumCandidates: Candidate[] = picked.slice(0, MEDIUM_REFINE_CANDIDATES).map((candidate) => {
    const pose: Pose = {
      angleDeg: candidate.angleDeg,
      scale: candidate.scale,
      dx: candidate.dx,
      dy: candidate.dy
    };
    sweepAngle(mediumRef, mediumMove, pose, angleStepDeg, 0.5);
    sweepScale(mediumRef, mediumMove, pose, scaleStep, scaleStep / 5);
    const mediumStepWork = mediumFactor;
    sweepTranslation(mediumRef, mediumMove, pose, "dx", 2 * mediumStepWork, mediumStepWork / 2);
    sweepTranslation(mediumRef, mediumMove, pose, "dy", 2 * mediumStepWork, mediumStepWork / 2);
    sweepAngle(mediumRef, mediumMove, pose, 0.5, 0.1);
    sweepScale(mediumRef, mediumMove, pose, 0.02, 0.005);
    sweepTranslation(mediumRef, mediumMove, pose, "dx", 0.5 * mediumStepWork, mediumStepWork / 8);
    sweepTranslation(mediumRef, mediumMove, pose, "dy", 0.5 * mediumStepWork, mediumStepWork / 8);
    const evalResult = evaluatePose(mediumRef, mediumMove, pose);
    return { ...candidate, ...pose, rank: evalResult.rank, score: evalResult.score };
  });
  mediumCandidates.sort((a, b) => b.rank - a.rank || a.order - b.order);
  const winner = mediumCandidates[0];

  if (!winner) {
    // Degenerate input (no overlap at any candidate): identity fallback.
    const elapsedMs = Date.now() - started;
    return {
      dx: 0,
      dy: 0,
      rotationDeg: 0,
      scale: 1,
      score: 0,
      method: "ncc-coarse-to-fine",
      params: {
        maxEdge: Math.max(ref.width, ref.height),
        coarseAngleRangeDeg: FULL_TURN_DEG,
        coarseAngleStepDeg: angleStepDeg,
        coarseScaleRange: [scaleMin, scaleMax],
        coarseScaleStep: scaleStep,
        refineAngleStepDeg: 0.02,
        refineScaleStep: 0.0005,
        pivot: { x: pivotWorkX, y: pivotWorkY }
      },
      lowConfidence: true,
      elapsedMs
    };
  }

  // ── Stage 4: full working-resolution polish ─────────────────────
  const finalPose: Pose = {
    angleDeg: winner.angleDeg,
    scale: winner.scale,
    dx: winner.dx,
    dy: winner.dy
  };
  const mediumStepWork = mediumFactor;
  sweepAngle(fullRef, fullMove, finalPose, 0.4, 0.1);
  sweepScale(fullRef, fullMove, finalPose, 0.006, 0.002);
  sweepTranslation(fullRef, fullMove, finalPose, "dx", 0.6 * mediumStepWork, 0.2 * mediumStepWork);
  sweepTranslation(fullRef, fullMove, finalPose, "dy", 0.6 * mediumStepWork, 0.2 * mediumStepWork);
  sweepAngle(fullRef, fullMove, finalPose, 0.08, 0.02);
  sweepScale(fullRef, fullMove, finalPose, 0.0015, 0.0005);
  sweepTranslation(fullRef, fullMove, finalPose, "dx", 0.2 * mediumStepWork, 0.05 * mediumStepWork);
  sweepTranslation(fullRef, fullMove, finalPose, "dy", 0.2 * mediumStepWork, 0.05 * mediumStepWork);

  const theta = finalPose.angleDeg * DEG;
  // Confidence is plain intensity NCC at the converged pose, taking the weaker
  // of two scales: raw full resolution catches spurious alignments where only
  // heavily blurred periodic texture correlates (raw stays near zero while a
  // blur3 match looks strong), and the strongly blurred copy catches fine
  // periodic texture that correlates between unrelated patterns. Shared
  // structure that survives both gives the high score.
  const confRef = blurBox(fullRef.gray, 3);
  const confMove = blurBox(fullMove.gray, 3);
  const blurredScore = nccEvaluate(
    confRef,
    confMove,
    theta,
    finalPose.scale,
    finalPose.dx,
    finalPose.dy,
    fullMove.pivotX,
    fullMove.pivotY
  ).score;
  const rawScore = nccEvaluate(
    fullRef.gray,
    fullMove.gray,
    theta,
    finalPose.scale,
    finalPose.dx,
    finalPose.dy,
    fullMove.pivotX,
    fullMove.pivotY
  ).score;
  const confidence = Math.min(blurredScore, rawScore);
  const score = Number.isFinite(confidence) ? Math.max(-1, Math.min(1, confidence)) : 0;
  const elapsedMs = Date.now() - started;
  return {
    dx: finalPose.dx,
    dy: finalPose.dy,
    rotationDeg: normalizeAngle(finalPose.angleDeg),
    scale: finalPose.scale,
    score,
    method: "ncc-coarse-to-fine",
    params: {
      maxEdge: Math.max(ref.width, ref.height),
      coarseAngleRangeDeg: FULL_TURN_DEG,
      coarseAngleStepDeg: angleStepDeg,
      coarseScaleRange: [scaleMin, scaleMax],
      coarseScaleStep: scaleStep,
      refineAngleStepDeg: 0.02,
      refineScaleStep: 0.0005,
      pivot: { x: pivotWorkX, y: pivotWorkY },
      coarseCandidates: picked.length,
      coarsePivot: { x: refCentroid.x - moveCentroid.x, y: refCentroid.y - moveCentroid.y }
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
 * the transform in the reference image's native pixel coordinates. Queued
 * behind the bounded registration queue so concurrent requests serialise the
 * heavy decodes.
 */
export async function autoRegisterFiles(params: {
  referencePath: string;
  referenceFormat: string;
  movingPath: string;
  movingFormat: string;
  maxEdge?: number;
  options?: RegisterOptions;
}): Promise<AutoRegisterOutput & { referenceWidth: number; referenceHeight: number; movingWidth: number; movingHeight: number }> {
  return registrationQueue.run(() => autoRegisterFilesNow(params));
}

async function autoRegisterFilesNow(params: {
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
  const maxEdge = Math.max(64, Math.min(4096, params.maxEdge ?? DEFAULT_MAX_EDGE));
  const scale = registrationScale(refDims, moveDims, maxEdge);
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

/** Read raw RGBA bytes through sharp (handy for tests and diagnostics). */
export async function loadRgba(filePath: string): Promise<{ width: number; height: number; data: Buffer }> {
  const { data, info } = await sharp(filePath, {
    failOn: "none",
    limitInputPixels: REGISTRATION_MAX_INPUT_PIXELS,
    sequentialRead: true
  })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 4) throw new RegistrationError("Unexpected channel count");
  return { width: info.width, height: info.height, data };
}
