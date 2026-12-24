/**
 * Gate 7 workspace benchmark: deterministic registration accuracy + stitch
 * timing/peak RSS against the real backend modules. Outputs stay under the
 * gitignored testdata/performance/.out/ directory.
 *
 * Run from the repo root:
 *   node --import tsx testdata/performance/gate7-workspace-bench.mjs
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import process from "node:process";
import express from "express";
import request from "supertest";
import sharp from "sharp";
import { addImageToLibrary } from "../../backend/src/imageLibrary.ts";
import { autoRegisterFiles } from "../../backend/src/imageRegistration.ts";
import { buildLevels } from "../../backend/src/dieImport/importer.ts";
import { createImageWorkspaceRouter } from "../../backend/src/imageWorkspace.ts";
import { ensureDataStore, writeDieRecord } from "../../backend/src/store.ts";
import { identityTransform } from "../../shared/src/imageWorkspace.ts";

const OUT = path.resolve("testdata/performance/.out/gate7");
const DATA_ROOT = path.join(OUT, "data");
const SOURCE_ROOT = path.join(OUT, "sources");
const PROJECT_ID = "gate7-bench";
const TRUTH = { dx: 13.4, dy: -7.2, rotationDeg: 2.5, scale: 1.015 };
const W = 640;
const H = 480;

function hashNoise(ix, iy) {
  let h = (ix * 374761393 + iy * 668265263) >>> 0;
  h = ((h ^ (h >>> 13)) * 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function basePixel(x, y) {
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

function makeReferenceRgb() {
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

function sampleReference(px, py) {
  const u = px - 0.5;
  const v = py - 0.5;
  const x0 = Math.floor(u);
  const y0 = Math.floor(v);
  const fx = u - x0;
  const fy = v - y0;
  const clamp = (a, lo, hi) => Math.max(lo, Math.min(hi, a));
  const at = (x, y) => basePixel(clamp(x, 0, W - 1) + 0.5, clamp(y, 0, H - 1) + 0.5);
  return (
    (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) +
    (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy
  );
}

function makeMovingRgb(dx, dy, rotationDeg, scale) {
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

async function writePng(dir, name, width, height, rgb) {
  const filePath = path.join(dir, name);
  await sharp(rgb, { raw: { width, height, channels: 3 } }).png().toFile(filePath);
  return filePath;
}

function texturedRgb(width, height, seed, offsetX = 0, offsetY = 0) {
  const buf = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const gx = x + offsetX;
      const gy = y + offsetY;
      const v = basePixel(gx * (W / width), gy * (H / height));
      const i = (y * width + x) * 3;
      buf[i] = v;
      buf[i + 1] = Math.min(255, v * 0.88 + 12 + 8 * Math.sin(seed));
      buf[i + 2] = 255 - v * 0.58;
    }
  }
  return buf;
}

async function makeProject(dieId) {
  await ensureDataStore(DATA_ROOT);
  const dieDir = path.join(DATA_ROOT, "dies", dieId);
  await fs.mkdir(path.join(dieDir, "original"), { recursive: true });
  await fs.mkdir(path.join(DATA_ROOT, "overlay-images", dieId), { recursive: true });
  const now = new Date().toISOString();
  await writeDieRecord(DATA_ROOT, {
    id: dieId,
    name: `Gate 7 bench ${dieId}`,
    originalFilename: "base.png",
    originalPath: path.join(dieDir, "original", "base.png"),
    width: 100,
    height: 100,
    tileSize: 512,
    tileFormat: "jpg",
    maxZoomLevel: 0,
    levels: buildLevels(100, 100, 512, 0),
    createdAt: now,
    updatedAt: now
  });
  return dieDir;
}

async function addAsset(root, name, width, height, rgb) {
  const sourcePath = await writePng(SOURCE_ROOT, name, width, height, rgb);
  const added = await addImageToLibrary(root, sourcePath, name, { name });
  if (!added) throw new Error(`Unable to add ${name}`);
  return { assetId: added.asset.id, sourcePath, width, height };
}

async function waitForJob(app, jobId, dieId, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  let last = {};
  while (Date.now() < deadline) {
    const res = await request(app).get(`/api/dies/${dieId}/image-workspace/stitch/${jobId}`);
    if (res.status !== 200) throw new Error(`job status ${res.status}: ${JSON.stringify(res.body)}`);
    last = res.body;
    if (last.status === "done" || last.status === "error" || last.status === "cancelled") return last;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`job timeout: ${JSON.stringify(last)}`);
}

function rssMb() {
  return Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;
}

async function main() {
  await fs.rm(OUT, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  await fs.mkdir(SOURCE_ROOT, { recursive: true });
  const rssBefore = rssMb();

  // ── Registration fixture + repeated runs ─────────────────────
  const referencePath = await writePng(SOURCE_ROOT, "registration-reference.png", W, H, makeReferenceRgb());
  const movingPath = await writePng(
    SOURCE_ROOT,
    "registration-moving.png",
    W,
    H,
    makeMovingRgb(TRUTH.dx, TRUTH.dy, TRUTH.rotationDeg, TRUTH.scale)
  );
  const runs = [];
  for (let i = 0; i < 5; i += 1) {
    const result = await autoRegisterFiles({
      referencePath,
      referenceFormat: "png",
      movingPath,
      movingFormat: "png"
    });
    runs.push({
      run: i + 1,
      dx: result.dx,
      dy: result.dy,
      rotationDeg: result.rotationDeg,
      scale: result.scale,
      score: result.score,
      lowConfidence: result.lowConfidence,
      elapsedMs: result.elapsedMs,
      errors: {
        dx: result.dx - TRUTH.dx,
        dy: result.dy - TRUTH.dy,
        rotationDeg: result.rotationDeg - TRUTH.rotationDeg,
        scale: result.scale - TRUTH.scale
      }
    });
  }
  const rssAfterRegistration = rssMb();

  // ── Stitch fixtures ──────────────────────────────────────────
  const dieId = PROJECT_ID;
  const dieDir = await makeProject(dieId);
  const projectRoot = path.join(dieDir, "image-library");
  const inputs = [
    { name: "bench-left.png", w: 2048, h: 1536, sx: 0, sy: 0, seed: 0.2 },
    { name: "bench-right.png", w: 2048, h: 1536, sx: 460, sy: 0, seed: 1.3 }
  ];
  const assets = [];
  for (const input of inputs) {
    const rgb = texturedRgb(input.w, input.h, input.seed, input.sx, input.sy);
    const added = await addAsset(projectRoot, input.name, input.w, input.h, rgb);
    assets.push(added);
  }
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  app.use(createImageWorkspaceRouter({ dataRoot: DATA_ROOT }));

  const baseSession = {
    id: "ws-gate7bench01",
    name: "Gate 7 bench stitch",
    mode: "stitch",
    sources: assets.map((asset, index) => ({
      id: `src-${index}`,
      scope: "project",
      assetId: asset.assetId,
      sha256: asset.assetId,
      name: inputs[index].name,
      width: asset.width,
      height: asset.height
    })),
    referenceId: "src-0",
    moveId: "src-1",
    transform: identityTransform(),
    controlPoints: [],
    method: "manual",
    stitch: {
      layout: "row",
      overlapPx: 0,
      featherPx: 32,
      outputMaxEdge: 8192,
      background: "#121214"
    }
  };

  const stitchRuns = [];
  for (let i = 0; i < 3; i += 1) {
    const started = Date.now();
    const response = await request(app)
      .post(`/api/dies/${dieId}/image-workspace/stitch`)
      .send({ session: baseSession });
    if (response.status !== 202) throw new Error(`stitch start ${response.status}: ${JSON.stringify(response.body)}`);
    const job = await waitForJob(app, response.body.jobId, dieId);
    if (job.status !== "done") throw new Error(`stitch job failed: ${JSON.stringify(job)}`);
    stitchRuns.push({
      run: i + 1,
      width: job.width,
      height: job.height,
      elapsedMs: Date.now() - started,
      jobElapsedMs: job.elapsedMs,
      resultAssetId: job.resultAssetId,
      rssMb: rssMb()
    });
  }
  const rssAfterStitch = rssMb();

  // ── 4-input stitch run (bounded concurrency 1, queued sequentially) ──
  const fourInputs = [];
  for (let i = 0; i < 4; i += 1) {
    const rgb = texturedRgb(960, 720, 0.7 + i, i * 260, i * 17);
    fourInputs.push(await addAsset(projectRoot, `bench-four-${i}.png`, 960, 720, rgb));
  }
  const fourSession = {
    ...baseSession,
    id: "ws-gate7bench02",
    name: "Gate 7 bench four",
    sources: fourInputs.map((asset, index) => ({
      id: `src-${index}`,
      scope: "project",
      assetId: asset.assetId,
      sha256: asset.assetId,
      name: `bench-four-${index}.png`,
      width: asset.width,
      height: asset.height
    })),
    referenceId: "src-0",
    moveId: "src-1",
    stitch: { ...baseSession.stitch, layout: "row", overlapPx: 24, featherPx: 24 }
  };
  const fourStarted = Date.now();
  const fourResponse = await request(app)
    .post(`/api/dies/${dieId}/image-workspace/stitch`)
    .send({ session: fourSession });
  if (fourResponse.status !== 202) throw new Error(`four stitch start ${fourResponse.status}`);
  const fourJob = await waitForJob(app, fourResponse.body.jobId, dieId);
  if (fourJob.status !== "done") throw new Error(`four stitch failed: ${JSON.stringify(fourJob)}`);
  const fourRun = {
    width: fourJob.width,
    height: fourJob.height,
    elapsedMs: Date.now() - fourStarted,
    jobElapsedMs: fourJob.elapsedMs,
    resultAssetId: fourJob.resultAssetId,
    rssMb: rssMb()
  };

  const summary = {
    generatedAt: new Date().toISOString(),
    host: `${process.platform} ${process.arch} node ${process.version}`,
    truth: TRUTH,
    registration: {
      fixture: { width: W, height: H, referencePath: "testdata/performance/.out/gate7/sources/registration-reference.png" },
      runs,
      medianElapsedMs: [...runs].map((r) => r.elapsedMs).sort((a, b) => a - b)[Math.floor(runs.length / 2)],
      maxAbsErrors: {
        dx: Math.max(...runs.map((r) => Math.abs(r.errors.dx))),
        dy: Math.max(...runs.map((r) => Math.abs(r.errors.dy))),
        rotationDeg: Math.max(...runs.map((r) => Math.abs(r.errors.rotationDeg))),
        scale: Math.max(...runs.map((r) => Math.abs(r.errors.scale)))
      },
      minScore: Math.min(...runs.map((r) => r.score)),
      rssBeforeMb: rssBefore,
      rssAfterMb: rssAfterRegistration,
      rssDeltaMb: Math.round((rssAfterRegistration - rssBefore) * 10) / 10
    },
    stitch: {
      twoInputs: stitchRuns,
      fourInputs: fourRun,
      rssAfterMb: rssAfterStitch,
      rssTotalDeltaMb: Math.round((rssAfterStitch - rssBefore) * 10) / 10
    }
  };
  await fs.writeFile(path.join(OUT, "summary.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
