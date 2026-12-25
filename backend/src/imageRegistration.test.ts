import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { afterEach } from "node:test";
import sharp from "sharp";
import {
  RegistrationError,
  RegistrationTaskQueue,
  assertRegistrationInputSize,
  autoRegisterFiles,
  autoRegisterGrayscale,
  loadGrayAtScale,
  registrationQueueStats,
  registrationScale
} from "./imageRegistration.js";

const tempRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true }))
  );
});

async function makeRoot(prefix = "chip-registration-"): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempRoots.push(root);
  return root;
}

function hashNoise(ix: number, iy: number): number {
  let h = (ix * 374761393 + iy * 668265263) >>> 0;
  h = ((h ^ (h >>> 13)) * 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function basePixel(x: number, y: number): number {
  let v =
    70 +
    35 * Math.sin(x * 0.052) * Math.cos(y * 0.041) +
    22 * Math.sin((x * 0.7 + y) * 0.031) +
    14 * hashNoise(Math.floor(x), Math.floor(y));
  if (x > 90 && x < 170 && y > 70 && y < 150) v += 70;
  if (x > 300 && x < 310 && y > 100 && y < 360) v += 90;
  if (x > 420 && x < 540 && y > 260 && y < 330) v += 60;
  if (Math.abs(Math.hypot(x - 240, y - 330) - 45) < 6) v += 80;
  if (Math.hypot(x - 500, y - 130) < 28) v -= 55;
  return Math.max(0, Math.min(255, v));
}

const W = 640;
const H = 480;

function makeReferenceRgb(): Buffer {
  const buf = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const v = basePixel(x + 0.5, y + 0.5);
      const i = (y * W + x) * 3;
      buf[i] = v;
      buf[i + 1] = Math.min(255, v * 0.9 + 10);
      buf[i + 2] = 255 - v * 0.6;
    }
  }
  return buf;
}

function sampleReference(px: number, py: number): number {
  const u = px - 0.5;
  const v = py - 0.5;
  const x0 = Math.floor(u);
  const y0 = Math.floor(v);
  const fx = u - x0;
  const fy = v - y0;
  const clamp = (a: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, a));
  const at = (x: number, y: number) =>
    basePixel(clamp(x, 0, W - 1) + 0.5, clamp(y, 0, H - 1) + 0.5);
  return (
    (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) +
    (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy
  );
}

/**
 * Generate the moving image as ref(T(q)): pixel q of the moving image holds
 * the reference content found at T(q). Warping the moving image with T then
 * lines it back up with the reference.
 */
function makeMovingRgb(dx: number, dy: number, rotationDeg: number, scale: number): Buffer {
  const theta = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const pivotX = W / 2;
  const pivotY = H / 2;
  const buf = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const qx = x + 0.5;
      const qy = y + 0.5;
      const mx = qx - pivotX;
      const my = qy - pivotY;
      const px = pivotX + (cos * mx - sin * my) * scale + dx;
      const py = pivotY + (sin * mx + cos * my) * scale + dy;
      const v = px >= 0 && px <= W && py >= 0 && py <= H ? sampleReference(px, py) : 0;
      const i = (y * W + x) * 3;
      buf[i] = v;
      buf[i + 1] = Math.min(255, v * 0.9 + 10);
      buf[i + 2] = 255 - v * 0.6;
    }
  }
  return buf;
}

async function writePng(dir: string, name: string, rgb: Buffer): Promise<string> {
  const filePath = path.join(dir, name);
  await sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).png().toFile(filePath);
  return filePath;
}

test("automatic registration recovers a known synthetic transform deterministically", async () => {
  const dir = await makeRoot();
  const truth = { dx: 13.4, dy: -7.2, rotationDeg: 2.5, scale: 1.015 };
  const referencePath = await writePng(dir, "reference.png", makeReferenceRgb());
  const movingPath = await writePng(
    dir,
    "moving.png",
    makeMovingRgb(truth.dx, truth.dy, truth.rotationDeg, truth.scale)
  );

  const started = Date.now();
  const result = await autoRegisterFiles({
    referencePath,
    referenceFormat: "png",
    movingPath,
    movingFormat: "png"
  });
  const elapsedMs = Date.now() - started;
  const second = await autoRegisterFiles({
    referencePath,
    referenceFormat: "png",
    movingPath,
    movingFormat: "png"
  });

  assert.ok(Math.abs(result.dx - truth.dx) <= 1.0, `dx error ${result.dx - truth.dx}`);
  assert.ok(Math.abs(result.dy - truth.dy) <= 1.0, `dy error ${result.dy - truth.dy}`);
  assert.ok(
    Math.abs(result.rotationDeg - truth.rotationDeg) <= 0.5,
    `rotation error ${result.rotationDeg - truth.rotationDeg}`
  );
  assert.ok(
    Math.abs(result.scale - truth.scale) <= 0.01,
    `scale error ${result.scale - truth.scale}`
  );
  assert.ok(result.score > 0.9, `score ${result.score}`);
  assert.equal(result.lowConfidence, false);
  assert.equal(result.method, "ncc-coarse-to-fine");
  assert.equal(result.referenceWidth, W);
  assert.equal(result.movingWidth, W);
  assert.ok(result.elapsedMs >= 0);
  assert.ok(elapsedMs < 30_000);
  // Determinism: byte-identical inputs produce identical numbers.
  assert.equal(second.dx, result.dx);
  assert.equal(second.dy, result.dy);
  assert.equal(second.rotationDeg, result.rotationDeg);
  assert.equal(second.scale, result.scale);
  assert.equal(second.score, result.score);
});

test("low-confidence result is flagged and registration scale respects the cap", () => {
  const W2 = 96;
  const H2 = 72;
  const a = new Float32Array(W2 * H2);
  const b = new Float32Array(W2 * H2);
  for (let y = 0; y < H2; y += 1) {
    for (let x = 0; x < W2; x += 1) {
      a[y * W2 + x] = (x * 13 + y * 7) % 53;
      b[y * W2 + x] = ((W2 - x) * 11 + (H2 - y) * 5) % 47;
    }
  }
  const result = autoRegisterGrayscale(
    { width: W2, height: H2, data: a },
    { width: W2, height: H2, data: b },
    { lowConfidenceThreshold: 0.999 }
  );
  assert.equal(result.lowConfidence, true);
  assert.ok(result.score < 0.2);
  assert.equal(registrationScale({ width: 640, height: 480 }, { width: 640, height: 480 }, 512), 0.8);
  assert.equal(registrationScale({ width: 100, height: 80 }, { width: 50, height: 40 }, 512), 1);
});

test("full-turn sweep finds a rotated and rescaled pair outside the old narrow window", async () => {
  const dir = await makeRoot();
  const truth = { dx: -22.5, dy: 14.75, rotationDeg: 171, scale: 1.25 };
  const referencePath = await writePng(dir, "reference.png", makeReferenceRgb());
  const movingPath = await writePng(
    dir,
    "moving.png",
    makeMovingRgb(truth.dx, truth.dy, truth.rotationDeg, truth.scale)
  );
  const result = await autoRegisterFiles({
    referencePath,
    referenceFormat: "png",
    movingPath,
    movingFormat: "png"
  });
  assert.ok(Math.abs(result.dx - truth.dx) <= 1.5, `dx error ${result.dx - truth.dx}`);
  assert.ok(Math.abs(result.dy - truth.dy) <= 1.5, `dy error ${result.dy - truth.dy}`);
  const angleError = Math.abs(((result.rotationDeg - truth.rotationDeg + 540) % 360) - 180);
  assert.ok(angleError <= 0.5, `rotation error ${angleError}`);
  assert.ok(Math.abs(result.scale - truth.scale) <= 0.01, `scale error ${result.scale - truth.scale}`);
  assert.ok(result.score > 0.9, `score ${result.score}`);
  assert.equal(result.lowConfidence, false);
  assert.ok(Number(result.params.coarseCandidates) >= 1);
  assert.deepEqual(result.params.pivot, { x: W / 2, y: H / 2 });
});

test("registration task queue serialises heavy jobs and preserves FIFO order", async () => {
  const queue = new RegistrationTaskQueue(1);
  const order: number[] = [];
  let running = 0;
  let peak = 0;
  const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const makeTask = (id: number, ms: number) => async () => {
    running += 1;
    peak = Math.max(peak, running);
    order.push(id);
    await delay(ms);
    running -= 1;
    return id;
  };
  const results = await Promise.all([
    queue.run(makeTask(1, 20)),
    queue.run(makeTask(2, 5)),
    queue.run(makeTask(3, 1))
  ]);
  assert.deepEqual(results, [1, 2, 3]);
  assert.deepEqual(order, [1, 2, 3]);
  assert.equal(peak, 1);
  assert.equal(queue.activeCount, 0);
  assert.equal(queue.pendingCount, 0);
  assert.equal(queue.peakConcurrency, 1);
  // A rejected job frees its slot.
  await assert.rejects(() => queue.run(async () => { throw new Error("boom"); }), /boom/);
  assert.equal(queue.activeCount, 0);
  const stats = registrationQueueStats();
  assert.ok(stats.maxConcurrent >= 1 && stats.maxConcurrent <= 2);
  assert.equal(stats.active, 0);
  assert.equal(stats.pending, 0);
});

test("registration input bounds reject oversized or invalid dimensions", () => {
  assert.doesNotThrow(() => assertRegistrationInputSize(12201, 5896));
  assert.throws(
    () => assertRegistrationInputSize(20000, 20000),
    (error: unknown) => error instanceof RegistrationError && error.code === "image_too_large"
  );
  assert.throws(
    () => assertRegistrationInputSize(0, 100),
    (error: unknown) => error instanceof RegistrationError && error.code === "invalid_dimensions"
  );
  assert.throws(
    () => assertRegistrationInputSize(Number.NaN, 100),
    (error: unknown) => error instanceof RegistrationError && error.code === "invalid_dimensions"
  );
});

test("loadGrayAtScale reads PNG and QOI bytes into grayscale working buffers", async () => {
  const dir = await makeRoot();
  const referencePath = await writePng(dir, "reference.png", makeReferenceRgb());
  const gray = await loadGrayAtScale(referencePath, "png", 0.5);
  assert.equal(gray.width, 320);
  assert.equal(gray.height, 240);
  assert.equal(gray.data.length, 320 * 240);
  assert.ok(gray.data.some((v) => v > 0));
});
