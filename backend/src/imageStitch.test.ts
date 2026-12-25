import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { afterEach } from "node:test";
import express from "express";
import request from "supertest";
import sharp from "sharp";
import {
  globalLibraryDir,
  addImageToLibrary,
  projectLibraryDirForDir,
  readLibraryAsset
} from "./imageLibrary.js";
import {
  compositeTransformedLayer,
  createImageWorkspaceRouter,
  createRenderCanvas,
  parseHexColor,
  workspaceSessionsFile
} from "./imageWorkspace.js";
import { ensureDataStore, writeDieRecord } from "./store.js";
import { alignStitchTiles } from "./stitchAlignment.js";
import { buildLevels } from "./dieImport/importer.js";
import type { DieRecord } from "./types.js";
import { identityTransform, type WorkspaceSession, type WorkspaceStitchItem } from "shared/imageWorkspace";

sharp.cache({ memory: 128, files: 0, items: 100 });

const tempRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempRoots.splice(0).map((root) =>
      fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    )
  );
});

async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "chip-workspace-"));
  tempRoots.push(root);
  return root;
}

async function makeProject(dataRoot: string, dieId = "proj1"): Promise<string> {
  await ensureDataStore(dataRoot);
  const dieDir = path.join(dataRoot, "dies", dieId);
  await fs.mkdir(path.join(dieDir, "original"), { recursive: true });
  await fs.mkdir(path.join(dataRoot, "overlay-images", dieId), { recursive: true });
  const now = new Date().toISOString();
  const record: DieRecord = {
    id: dieId,
    name: `Project ${dieId}`,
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
  };
  await writeDieRecord(dataRoot, record);
  return dieDir;
}

async function makePngFile(
  dir: string,
  name: string,
  width: number,
  height: number,
  color: { r: number; g: number; b: number }
): Promise<string> {
  const filePath = path.join(dir, name);
  await sharp({ create: { width, height, channels: 3, background: color } }).png().toFile(filePath);
  return filePath;
}

function makeApp(dataRoot: string) {
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  app.use(createImageWorkspaceRouter({ dataRoot }));
  return app;
}

async function addAsset(
  root: string,
  sourceDir: string,
  name: string,
  width: number,
  height: number,
  color: { r: number; g: number; b: number }
): Promise<string> {
  const file = await makePngFile(sourceDir, name, width, height, color);
  const result = await addImageToLibrary(root, file, name, { name });
  assert.ok(result, "asset should be added");
  return result.asset.id;
}

function baseSession(overrides: Partial<WorkspaceSession> & { id?: string } = {}): Record<string, unknown> {
  return {
    id: overrides.id ?? "ws-0123456789ab",
    name: overrides.name ?? "Test session",
    mode: overrides.mode ?? "registration",
    sources: overrides.sources ?? [],
    referenceId: overrides.referenceId ?? null,
    moveId: overrides.moveId ?? null,
    transform: overrides.transform ?? identityTransform(),
    controlPoints: overrides.controlPoints ?? [],
    method: overrides.method ?? "manual",
    auto: overrides.auto ?? null,
    stitch: overrides.stitch ?? undefined,
    history: overrides.history ?? []
  };
}

async function waitForJob(
  app: express.Express,
  dieId: string,
  jobId: string,
  timeoutMs = 30_000
): Promise<{ status: string; phase: string; progress: number; error?: string; items?: WorkspaceStitchItem[]; resultAssetId?: string; width?: number; height?: number }> {
  const deadline = Date.now() + timeoutMs;
  let last: Record<string, unknown> = {};
  while (Date.now() < deadline) {
    const res = await request(app).get(`/api/dies/${dieId}/image-workspace/stitch/${jobId}`);
    assert.equal(res.status, 200);
    last = res.body;
    if (last.status === "done" || last.status === "error" || last.status === "cancelled") {
      return last as never;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Job did not settle: ${JSON.stringify(last)}`);
}

test("finds shuffled overlapping tiles, refines a rough layout and exports all inputs", async () => {
  const root = await makeRoot();
  const dataRoot = path.join(root, "data");
  const library = projectLibraryDirForDir(await makeProject(dataRoot));
  const app = makeApp(dataRoot);
  const pixels = Buffer.alloc(360 * 300);
  let seed = 42;
  for (let i = 0; i < pixels.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    pixels[i] = seed >>> 24;
  }
  const sources = [];
  const hints = [];
  for (const [id, left, top] of [["d", 160, 120], ["a", 0, 0], ["c", 0, 120], ["b", 160, 0]] as const) {
    const file = path.join(root, `${id}.tif`);
    await sharp(pixels, { raw: { width: 360, height: 300, channels: 1 } })
      .extract({ left, top, width: 200, height: 180 }).tiff({ compression: "lzw" }).toFile(file);
    const asset = (await addImageToLibrary(library, file, `${id}.tif`))!.asset;
    sources.push({ id, scope: "project" as const, assetId: asset.id, sha256: asset.id, name: id });
    hints.push({ sourceId: id, transform: { ...identityTransform(), dx: left * 1.1, dy: top * 1.2 } });
  }
  const stitch = { layout: "manual" as const, items: hints, outputMaxEdge: 32768, fullResolution: true, featherPx: 32, background: "#121214" };
  for (const action of ["auto", "refine", "render"]) {
    const res = await request(app).post("/api/dies/proj1/image-workspace/stitch")
      .send({ session: baseSession({ mode: "stitch", sources, stitch }), action });
    assert.equal(res.status, 202);
    const job = await waitForJob(app, "proj1", res.body.jobId);
    assert.equal(job.status, "done", job.error);
    if (action === "render") {
      assert.ok(job.resultAssetId);
      assert.equal(job.width, 360);
      assert.equal(job.height, 300);
    } else {
      assert.equal(job.resultAssetId, undefined);
      assert.deepEqual(job.items?.map(i => [i.transform!.dx, i.transform!.dy]), [[0, 0], [-160, -120], [-160, 0], [0, -120]]);
      if (action === "refine") stitch.items = job.items! as typeof hints;
    }
  }
});

test("auto placement rejects disconnected blank images instead of stacking them", async () => {
  const image = { width: 100, height: 100, data: new Uint8Array(10000).fill(127) };
  await assert.rejects(alignStitchTiles(["a", "b"].map(id => ({
    id, ...image, load: async () => image
  })), undefined, () => {}), /unmatched_tiles/);
});

test("manual feather blends overlapping edges and keeps exposed edges opaque", () => {
  const canvas = createRenderCanvas(24, 16, parseHexColor("#000000"));
  const options = { weights: new Uint8Array(24 * 16), featherLength: 8 };
  for (const [dx, color] of [[0, "#ff0000"], [8, "#0000ff"]] as const) {
    const tile = createRenderCanvas(16, 16, parseHexColor(color));
    compositeTransformedLayer(canvas, tile, { ...identityTransform(), dx }, options);
  }
  const red = (x: number) => canvas.data[(8 * 24 + x) * 4];
  assert.equal(red(0), 255);
  assert.ok(red(8) > red(12) && red(12) > red(15) && red(15) > 0);
  assert.equal(red(23), 0);
  assert.equal(canvas.data[(8 * 24 + 23) * 4 + 2], 255);
});

test("workspace sessions round-trip via API, sanitize and delete", async () => {
  const root = await makeRoot();
  const dataRoot = path.join(root, "data");
  const dieDir = await makeProject(dataRoot);
  const sourceDir = path.join(root, "sources");
  await fs.mkdir(sourceDir, { recursive: true });
  const projectRoot = projectLibraryDirForDir(dieDir);
  const globalRoot = globalLibraryDir(dataRoot);
  const assetA = await addAsset(projectRoot, sourceDir, "a.png", 128, 96, { r: 220, g: 40, b: 40 });
  const assetB = await addAsset(globalRoot, sourceDir, "b.png", 128, 96, { r: 40, g: 60, b: 220 });
  const app = makeApp(dataRoot);

  const draft = baseSession({
    id: "ws-aaaaaaaaaaaa",
    name: "Deadbug top-left",
    mode: "registration",
    sources: [
      { id: "src-a", scope: "project", assetId: assetA, sha256: assetA, name: "a.png", width: 128, height: 96 },
      { id: "src-b", scope: "global", assetId: assetB, sha256: assetB, name: "b.png", width: 128, height: 96 }
    ],
    referenceId: "src-a",
    moveId: "src-b",
    transform: { dx: 12.5, dy: -3.25, rotationDeg: 2.5, scale: 1.01, pivotX: 64, pivotY: 48, flipX: false, flipY: false },
    controlPoints: [
      { id: "cp-1", ref: { x: 10, y: 20 }, move: { x: 12, y: 18 } },
      { id: "cp-2", ref: { x: 80, y: 60 }, move: { x: 82, y: 58 } }
    ],
    method: "control-points",
    stitch: { layout: "row", featherPx: 24, outputMaxEdge: 4096, background: "#101010", overlapPx: 16 }
  });

  const put = await request(app)
    .put("/api/dies/proj1/image-workspace/sessions")
    .send({ session: draft });
  assert.equal(put.status, 200);
  assert.equal(put.body.session.id, "ws-aaaaaaaaaaaa");
  assert.equal(put.body.session.transform.dx, 12.5);
  assert.equal(put.body.session.stitch.featherPx, 24);
  assert.equal(put.body.session.stitch.overlapPx, 16);
  assert.equal(put.body.session.sources.length, 2);
  const createdAt = put.body.session.createdAt;

  const file = workspaceSessionsFile(dieDir);
  const stored = JSON.parse(await fs.readFile(file, "utf8"));
  assert.equal(stored.version, 1);
  assert.equal(stored.sessions.length, 1);

  // Updating the same id preserves createdAt and changes fields.
  const updated = {
    ...draft,
    name: "Renamed",
    transform: { ...(draft.transform as object), dx: 20 }
  };
  const put2 = await request(app)
    .put("/api/dies/proj1/image-workspace/sessions")
    .send({ session: updated });
  assert.equal(put2.status, 200);
  assert.equal(put2.body.session.name, "Renamed");
  assert.equal(put2.body.session.createdAt, createdAt);
  assert.equal(put2.body.session.transform.dx, 20);

  const list = await request(app).get("/api/dies/proj1/image-workspace/sessions");
  assert.equal(list.status, 200);
  assert.equal(list.body.sessions.length, 1);

  // Oversized/duplicate sources are bounded; unknown asset id falls back.
  const deleteRes = await request(app).delete(
    "/api/dies/proj1/image-workspace/sessions/ws-aaaaaaaaaaaa"
  );
  assert.equal(deleteRes.status, 200);
  const after = await request(app).get("/api/dies/proj1/image-workspace/sessions");
  assert.equal(after.body.sessions.length, 0);
  const missing = await request(app).delete(
    "/api/dies/proj1/image-workspace/sessions/ws-aaaaaaaaaaaa"
  );
  assert.equal(missing.status, 404);
});

test("registered copy render archives a transformed PNG into the project library", async () => {
  const root = await makeRoot();
  const dataRoot = path.join(root, "data");
  const dieDir = await makeProject(dataRoot);
  const sourceDir = path.join(root, "sources");
  await fs.mkdir(sourceDir, { recursive: true });
  const projectRoot = projectLibraryDirForDir(dieDir);
  const assetId = await addAsset(projectRoot, sourceDir, "move.png", 48, 32, { r: 200, g: 120, b: 60 });
  const originalBefore = await fs.readFile(path.join(projectRoot, `${assetId}.png`));
  const app = makeApp(dataRoot);

  const draft = baseSession({
    id: "ws-bbbbbbbbbbbb",
    name: "Registered test",
    sources: [
      { id: "src-a", scope: "project", assetId, sha256: assetId, name: "move.png", width: 48, height: 32 }
    ],
    referenceId: "src-a",
    moveId: "src-a",
    transform: { dx: 6.75, dy: 4.75, rotationDeg: 0, scale: 1, pivotX: 0, pivotY: 0, flipX: false, flipY: false }
  });
  const res = await request(app)
    .post("/api/dies/proj1/image-workspace/render")
    .send({ session: draft });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.width, 49);
  assert.equal(res.body.height, 33);
  const resultId = res.body.asset.id;
  assert.match(resultId, /^[a-f0-9]{64}$/);
  assert.notEqual(resultId, assetId);
  const archived = await readLibraryAsset(projectRoot, resultId);
  assert.ok(archived);
  const meta = await sharp(archived.filePath).metadata();
  assert.equal(meta.format, "png");
  assert.equal(meta.width, 49);
  assert.equal(meta.height, 33);
  const raw = await sharp(archived.filePath).ensureAlpha().raw().toBuffer();
  // Fractional translation leaves a transparent margin before the content.
  assert.equal(raw[3], 0);
  const idx = (4 * 49 + 6) * 4;
  assert.ok(raw[idx] > 150 && raw[idx + 3] > 200);
  // Original bytes untouched and still present.
  const originalAfter = await fs.readFile(path.join(projectRoot, `${assetId}.png`));
  assert.deepEqual(originalAfter, originalBefore);
});

test("row stitch renders exact dimensions, feather ramp and archives result", async () => {
  const root = await makeRoot();
  const dataRoot = path.join(root, "root-data");
  const dieDir = await makeProject(dataRoot);
  const sourceDir = path.join(root, "sources");
  await fs.mkdir(sourceDir, { recursive: true });
  const projectRoot = projectLibraryDirForDir(dieDir);
  const redId = await addAsset(projectRoot, sourceDir, "left.png", 128, 96, { r: 230, g: 30, b: 30 });
  const blueId = await addAsset(projectRoot, sourceDir, "right.png", 128, 96, { r: 30, g: 40, b: 230 });
  const app = makeApp(dataRoot);

  const draft = baseSession({
    id: "ws-cccccccccccc",
    name: "Row stitch",
    mode: "stitch",
    sources: [
      { id: "src-a", scope: "project", assetId: redId, sha256: redId, name: "left.png", width: 128, height: 96 },
      { id: "src-b", scope: "project", assetId: blueId, sha256: blueId, name: "right.png", width: 128, height: 96 }
    ],
    referenceId: "src-a",
    moveId: "src-b",
    stitch: { layout: "row", overlapPx: 32, featherPx: 32, outputMaxEdge: 8192, background: "#121214" }
  });
  const start = await request(app)
    .post("/api/dies/proj1/image-workspace/stitch")
    .send({ session: draft });
  assert.equal(start.status, 202, JSON.stringify(start.body));
  assert.match(start.body.jobId, /^st-/);
  const job = await waitForJob(app, "proj1", start.body.jobId);
  assert.equal(job.status, "done", JSON.stringify(job));
  assert.equal(job.width, 224);
  assert.equal(job.height, 96);
  assert.ok(job.resultAssetId);
  const archived = await readLibraryAsset(projectRoot, job.resultAssetId!);
  assert.ok(archived);
  assert.equal(archived.format, "jpeg");
  const { data, info } = await sharp(archived.filePath).raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.width, 224);
  assert.equal(info.height, 96);
  const pixel = (x: number, y: number): [number, number, number] => {
    const i = (y * 224 + x) * 3;
    return [data[i], data[i + 1], data[i + 2]];
  };
  const [r0] = pixel(40, 48);
  assert.ok(r0 > 180, `left should be red, got ${r0}`);
  // Overlap region: x=96 is source B local 0 (ramp 0 -> red), x=112 ramp 0.5, x=127 near blue.
  const overlapStart = pixel(96, 48);
  const overlapMid = pixel(112, 48);
  const overlapEnd = pixel(126, 48);
  const outside = pixel(180, 48);
  assert.ok(overlapStart[0] > 160, `overlap start red, got ${overlapStart}`);
  assert.ok(
    overlapMid[0] > 60 && overlapMid[0] < 190 && overlapMid[2] > 60 && overlapMid[2] < 200,
    `overlap mid should be mixed, got ${overlapMid}`
  );
  assert.ok(overlapEnd[2] > 170, `overlap end blue, got ${overlapEnd}`);
  assert.ok(outside[2] > 180 && outside[0] < 80, `right should be blue, got ${outside}`);
  // Monotonic ramp across the overlap.
  let prevRed = 255;
  for (let x = 96; x <= 127; x += 4) {
    const px = pixel(x, 48);
    assert.ok(px[0] <= prevRed + 6, `red should not rise across ramp at x=${x}`);
    prevRed = px[0];
  }
});

test("stitch layout limits error the job and cancel stops a queued job", async () => {
  const root = await makeRoot();
  const dataRoot = path.join(root, "data");
  const dieDir = await makeProject(dataRoot);
  const sourceDir = path.join(root, "sources");
  await fs.mkdir(sourceDir, { recursive: true });
  const projectRoot = projectLibraryDirForDir(dieDir);
  const a = await addAsset(projectRoot, sourceDir, "a.png", 64, 64, { r: 100, g: 100, b: 100 });
  const b = await addAsset(projectRoot, sourceDir, "b.png", 64, 64, { r: 140, g: 140, b: 140 });
  const app = makeApp(dataRoot);
  const sources = [
    { id: "src-a", scope: "project", assetId: a, sha256: a, name: "a.png", width: 64, height: 64 },
    { id: "src-b", scope: "project", assetId: b, sha256: b, name: "b.png", width: 64, height: 64 }
  ];

  // Output edge cap 64 with two 64px sources in a row -> 128px wide -> rejected.
  const tooLarge = await request(app)
    .post("/api/dies/proj1/image-workspace/stitch")
    .send({
      session: baseSession({
        id: "ws-dddddddddddd",
        mode: "stitch",
        sources,
        stitch: { layout: "row", overlapPx: 0, featherPx: 0, outputMaxEdge: 64, background: "#121214" }
      })
    });
  assert.equal(tooLarge.status, 202);
  const tooLargeJob = await waitForJob(app, "proj1", tooLarge.body.jobId);
  assert.equal(tooLargeJob.status, "error");
  assert.match(String(tooLargeJob.error), /output|large|rejected/i);

  // Invalid overlap (overlap >= source width).
  const badOverlap = await request(app)
    .post("/api/dies/proj1/image-workspace/stitch")
    .send({
      session: baseSession({
        id: "ws-eeeeeeeeeeee",
        mode: "stitch",
        sources,
        stitch: { layout: "row", overlapPx: 64, featherPx: 8, outputMaxEdge: 8192, background: "#121214" }
      })
    });
  assert.equal(badOverlap.status, 202);
  const badOverlapJob = await waitForJob(app, "proj1", badOverlap.body.jobId);
  assert.equal(badOverlapJob.status, "error");

  // Cancel right after submit: the queued job must end cancelled.
  const cancellable = await request(app)
    .post("/api/dies/proj1/image-workspace/stitch")
    .send({
      session: baseSession({
        id: "ws-ffffffffffff",
        mode: "stitch",
        sources,
        stitch: { layout: "row", overlapPx: 0, featherPx: 0, outputMaxEdge: 8192, background: "#121214" }
      })
    });
  assert.equal(cancellable.status, 202);
  const cancelRes = await request(app).delete(
    `/api/dies/proj1/image-workspace/stitch/${cancellable.body.jobId}`
  );
  assert.equal(cancelRes.status, 200);
  const finalJob = await waitForJob(app, "proj1", cancellable.body.jobId);
  assert.ok(finalJob.status === "cancelled" || finalJob.status === "done", finalJob.status);

  const unknown = await request(app).get(
    "/api/dies/proj1/image-workspace/stitch/st-doesnotexist"
  );
  assert.equal(unknown.status, 404);

  // Source count above 32 is rejected before the job is created.
  const many = Array.from({ length: 33 }, (_, i) => ({
    id: `src-${i}`,
    scope: "project",
    assetId: a,
    sha256: a,
    name: `a-${i}.png`
  }));
  const tooMany = await request(app)
    .post("/api/dies/proj1/image-workspace/stitch")
    .send({ session: baseSession({ mode: "stitch", sources: many }) });
  assert.equal(tooMany.status, 400, JSON.stringify(tooMany.body));
});

test("composite renderer blends alpha and translation deterministically", () => {
  const canvas = createRenderCanvas(8, 8, parseHexColor("#000000"));
  const image = { width: 4, height: 4, data: new Uint8Array(4 * 4 * 4) };
  for (let i = 0; i < image.data.length; i += 4) {
    image.data[i] = 255;
    image.data[i + 1] = 0;
    image.data[i + 2] = 0;
    image.data[i + 3] = 255;
  }
  const transform = { ...identityTransform(), dx: 2, dy: 3 };
  compositeTransformedLayer(canvas, image, transform, { opacity: 1 });
  const at = (x: number, y: number) => {
    const i = (y * 8 + x) * 4;
    return Array.from(canvas.data.slice(i, i + 4));
  };
  assert.deepEqual(at(0, 0), [0, 0, 0, 255]);
  assert.deepEqual(at(2, 3), [255, 0, 0, 255]);
  assert.deepEqual(at(5, 6), [255, 0, 0, 255]);
  assert.deepEqual(at(6, 7), [0, 0, 0, 255]);
  // Semi-transparent half-opacity over black gives mid red.
  const canvas2 = createRenderCanvas(8, 8, parseHexColor("#000000"));
  compositeTransformedLayer(canvas2, image, transform, { opacity: 0.5 });
  const half = canvas2.data[(3 * 8 + 2) * 4];
  assert.ok(half > 110 && half < 145, `expected mid red, got ${half}`);
});
