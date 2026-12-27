import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { afterEach } from "node:test";
import express from "express";
import request from "supertest";
import sharp from "sharp";
import {
  addImageToLibrary,
  listLibraryAssets,
  projectLibraryDirForDir,
  readLibraryAsset,
  sanitizeImageProvenance,
  updateLibraryAsset
} from "./imageLibrary.js";
import {
  createImageWorkspaceRouter,
  sanitizeWorkspaceSession,
  workspaceSessionsFile
} from "./imageWorkspace.js";
import { ensureDataStore, writeDieRecord } from "./store.js";
import { buildLevels } from "./dieImport/importer.js";
import type { DieRecord } from "./types.js";
import {
  identityTransform,
  type WorkspaceControlPoint,
  type WorkspaceSession
} from "shared/imageWorkspace";
import {
  applyRegistrationModel,
  defaultModelSpec,
  fitRegistrationModel,
  invertRegistrationModel,
  sampleRgbaBuffer,
  type RegistrationModelKind
} from "shared/registration";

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
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "chip-workspace-reg-"));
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

function makeApp(dataRoot: string) {
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  app.use(createImageWorkspaceRouter({ dataRoot }));
  return app;
}

async function addRgbaAsset(
  root: string,
  dir: string,
  name: string,
  width: number,
  height: number,
  data: Uint8Array
): Promise<string> {
  const filePath = path.join(dir, name);
  await sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), {
    raw: { width, height, channels: 4 }
  })
    .png()
    .toFile(filePath);
  const result = await addImageToLibrary(root, filePath, name, { name });
  assert.ok(result, "asset should be added");
  return result.asset.id;
}

async function addSolidAsset(
  root: string,
  dir: string,
  name: string,
  width: number,
  height: number,
  color: [number, number, number]
): Promise<string> {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = color[0];
    data[i * 4 + 1] = color[1];
    data[i * 4 + 2] = color[2];
    data[i * 4 + 3] = 255;
  }
  return addRgbaAsset(root, dir, name, width, height, data);
}

function gradient(width: number, height: number): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = Math.min(255, x * 12);
      data[i + 1] = Math.min(255, y * 14);
      data[i + 2] = 90;
      data[i + 3] = 255;
    }
  }
  return data;
}

function baseSession(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "ws-0123456789ab",
    name: "Registration session",
    mode: "registration",
    sources: [],
    referenceId: null,
    moveId: null,
    transform: identityTransform(),
    controlPoints: [],
    method: "manual",
    auto: null,
    stitch: undefined,
    history: [],
    ...overrides
  };
}

async function readPngPixels(filePath: string): Promise<{ width: number; height: number; data: Buffer }> {
  const meta = await sharp(filePath).metadata();
  const raw = await sharp(filePath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: meta.width ?? raw.info.width, height: meta.height ?? raw.info.height, data: raw.data };
}

function pixelAt(
  image: { width: number; data: Uint8Array | Buffer },
  x: number,
  y: number
): [number, number, number, number] {
  const i = (y * image.width + x) * 4;
  return [image.data[i], image.data[i + 1], image.data[i + 2], image.data[i + 3]];
}

test("sanitizes schema v2 sessions and safely loads legacy schema v1 sessions", async () => {
  const fitted = fitRegistrationModel(defaultModelSpec("affine"), [
    { id: "a", move: { x: 0, y: 0 }, ref: { x: 5, y: 4 } },
    { id: "b", move: { x: 10, y: 0 }, ref: { x: 15, y: 4 } },
    { id: "c", move: { x: 0, y: 10 }, ref: { x: 5, y: 14 } },
    { id: "d", move: { x: 10, y: 10 }, ref: { x: 15, y: 14 } }
  ]);
  assert.equal(fitted.ok, true);
  if (!fitted.ok) return;

  const legacy = sanitizeWorkspaceSession(
    baseSession({
      controlPoints: [{ id: "cp-1", ref: { x: 10, y: 20 }, move: { x: 12, y: 18 } }]
    })
  );
  assert.equal(legacy.schemaVersion, 1);
  assert.equal(legacy.alignmentMode, "manual");
  assert.equal(legacy.exportConfig?.frame, "movingBounds");
  assert.equal(legacy.registration?.selectedModel.kind, "similarity");
  assert.equal(legacy.registration?.appliedModel, null);
  assert.deepEqual(legacy.controlPoints[0].role, "fit");
  assert.equal(legacy.registration?.display.comparisonMode, "overlay");
  assert.equal(legacy.registration?.display.linkedNavigation, true);
  assert.equal(legacy.registration?.display.splitNavigation, "sync");

  const v2 = sanitizeWorkspaceSession(
    baseSession({
      schemaVersion: 2,
      controlPoints: [
        { id: "cp-1", ref: { x: 1, y: 2 }, move: { x: 3, y: 4 }, role: "fit" },
        { id: "cp-2", ref: { x: 5, y: 6 }, move: { x: 7, y: 8 }, role: "check" },
        { id: "cp-3", ref: { x: 9, y: 10 }, move: { x: 11, y: 12 }, role: "disabled" },
        { id: "cp-4", ref: { x: 13, y: 14 }, move: { x: 15, y: 16 }, role: "bogus" }
      ],
      registration: {
        selectedModel: { kind: "tps", tpsSmoothing: 2.5, piecewiseClamp: false },
        appliedModel: {
          spec: { kind: "affine" },
          model: fitted.model,
          fitPointIds: ["cp-1"],
          fitPointCount: 1,
          fitRms: 0.25,
          fitRmsUm: 0.125,
          checkRms: 0.5,
          checkPointCount: 1,
          signature: "sig",
          fittedAt: "2026-01-02T03:04:05.000Z"
        },
        display: {
          comparisonMode: "checkerboard",
          blend: 9,
          checkerSize: 9999,
          swipePosition: -3,
          blinkIntervalMs: 10,
          grayscale: true,
          invert: true,
          showGrid: true,
          showResiduals: false,
          showMarkers: false,
          linkedNavigation: false,
          showLoupe: true,
          gridColumns: 1000,
          gridRows: 1
        }
      },
      exportConfig: {
        frame: "reference",
        interpolation: "bicubic",
        bandRows: 99999,
        tileSize: 1,
        background: "#AABBCC"
      }
    })
  );
  assert.equal(v2.schemaVersion, 2);
  assert.equal(v2.alignmentMode, "auto");
  assert.deepEqual(
    v2.controlPoints.map((p: WorkspaceControlPoint) => p.role),
    ["fit", "check", "disabled", "fit"]
  );
  assert.equal(v2.registration?.selectedModel.kind, "tps");
  assert.equal(v2.registration?.selectedModel.tpsSmoothing, 2.5);
  assert.equal(v2.registration?.selectedModel.piecewiseClamp, false);
  assert.deepEqual(v2.registration?.appliedModel?.model, fitted.model);
  assert.equal(v2.registration?.appliedModel?.fitRms, 0.25);
  assert.equal(v2.registration?.appliedModel?.fitRmsUm, 0.125);
  assert.equal(v2.registration?.appliedModel?.checkRms, 0.5);
  assert.deepEqual(v2.registration?.display, {
    comparisonMode: "checkerboard",
    blend: 1,
    checkerSize: 256,
    swipePosition: 0,
    blinkIntervalMs: 100,
    grayscale: true,
    invert: true,
    showGrid: true,
    showResiduals: false,
    showMarkers: false,
    linkedNavigation: false,
    splitNavigation: "independent",
    showLoupe: true,
    gridColumns: 64,
    gridRows: 2
  });
  assert.deepEqual(v2.exportConfig, {
    frame: "reference",
    interpolation: "bicubic",
    bandRows: 2048,
    tileSize: 64,
    background: "#aabbcc"
  });

  const invalidApplied = sanitizeWorkspaceSession(
    baseSession({
      schemaVersion: 2,
      registration: {
        selectedModel: { kind: "nope" },
        appliedModel: { spec: { kind: "affine" }, model: { kind: "affine", a: 1 } },
        display: { comparisonMode: "not-a-mode" }
      },
      exportConfig: { frame: "nope", interpolation: "nope", background: "red" }
    })
  );
  assert.equal(invalidApplied.registration?.selectedModel.kind, "similarity");
  assert.equal(invalidApplied.registration?.appliedModel, null);
  assert.equal(invalidApplied.registration?.display.comparisonMode, "overlay");
  assert.equal(invalidApplied.registration?.display.splitNavigation, "sync");
  assert.equal(invalidApplied.alignmentMode, "auto");
  assert.equal(invalidApplied.exportConfig?.frame, "reference");
  assert.equal(invalidApplied.exportConfig?.interpolation, "bilinear");
  assert.equal(invalidApplied.exportConfig?.background, "transparent");

  // Explicit alignment mode survives sanitization; invalid values fall back to
  // the schema default (v1 -> manual, v2 -> auto) unless an existing value exists.
  const explicitManual = sanitizeWorkspaceSession(
    baseSession({ schemaVersion: 2, alignmentMode: "manual" })
  );
  assert.equal(explicitManual.alignmentMode, "manual");
  const invalidMode = sanitizeWorkspaceSession(
    baseSession({ schemaVersion: 2, alignmentMode: "bogus" })
  );
  assert.equal(invalidMode.alignmentMode, "auto");
  const existingManual = sanitizeWorkspaceSession(
    baseSession({ schemaVersion: 2 }),
    { existing: explicitManual }
  );
  assert.equal(existingManual.alignmentMode, "manual");
  const invalidExistingMode = sanitizeWorkspaceSession(
    baseSession({ schemaVersion: 1 }),
    { existing: { ...explicitManual, alignmentMode: "bogus" as never } }
  );
  assert.equal(invalidExistingMode.alignmentMode, "manual");

  // Round-trip through the API and the sessions file.
  const root = await makeRoot();
  const dataRoot = path.join(root, "data");
  const dieDir = await makeProject(dataRoot);
  const app = makeApp(dataRoot);
  const put = await request(app)
    .put("/api/dies/proj1/image-workspace/sessions")
    .send({ session: { ...baseSession({ schemaVersion: 2 }), ...v2 } });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal(put.body.session.schemaVersion, 2);
  assert.equal(put.body.session.registration.appliedModel.model.kind, "affine");
  assert.equal(put.body.session.exportConfig.interpolation, "bicubic");
  const stored = JSON.parse(await fs.readFile(workspaceSessionsFile(dieDir), "utf8"));
  assert.equal(stored.version, 1);
  assert.equal(stored.sessions[0].schemaVersion, 2);
  const list = await request(app).get("/api/dies/proj1/image-workspace/sessions");
  assert.equal(list.status, 200);
  assert.equal(list.body.sessions[0].controlPoints[1].role, "check");
  assert.deepEqual(list.body.sessions[0].registration.appliedModel.model, fitted.model);
});

test("renders a reference-frame copy with transparency, provenance and no double apply", async () => {
  const root = await makeRoot();
  const dataRoot = path.join(root, "data");
  const dieDir = await makeProject(dataRoot);
  const sourceDir = path.join(root, "sources");
  await fs.mkdir(sourceDir, { recursive: true });
  const projectRoot = projectLibraryDirForDir(dieDir);
  const refId = await addSolidAsset(projectRoot, sourceDir, "ref.png", 24, 16, [10, 20, 30]);
  const movingWidth = 8;
  const movingHeight = 6;
  const movingData = gradient(movingWidth, movingHeight);
  const moveId = await addRgbaAsset(projectRoot, sourceDir, "move.png", movingWidth, movingHeight, movingData);
  const refBefore = await fs.readFile(path.join(projectRoot, `${refId}.png`));
  const moveBefore = await fs.readFile(path.join(projectRoot, `${moveId}.png`));
  const app = makeApp(dataRoot);
  const session = baseSession({
    id: "ws-aaaaaaaaaaaa",
    name: "Reference export",
    schemaVersion: 2,
    sources: [
      { id: "ref", scope: "project", assetId: refId, sha256: refId, name: "ref.png", width: 24, height: 16 },
      { id: "move", scope: "project", assetId: moveId, sha256: moveId, name: "move.png", width: 8, height: 6 }
    ],
    referenceId: "ref",
    moveId: "move",
    // Legacy transform must be ignored when an applied model exists.
    transform: { dx: 20, dy: 20, rotationDeg: 0, scale: 1, pivotX: 0, pivotY: 0, flipX: false, flipY: false },
    registration: {
      selectedModel: { kind: "translation" },
      appliedModel: {
        spec: { kind: "translation" },
        model: { kind: "translation", tx: 4, ty: 3 },
        fitPointIds: ["cp-1", "cp-2"],
        fitPointCount: 2,
        fitRms: 0.125,
        checkRms: 0.5,
        fittedAt: "2026-01-02T03:04:05.000Z"
      },
      display: { comparisonMode: "comparison" }
    },
    exportConfig: {
      frame: "reference",
      interpolation: "nearest",
      bandRows: 64,
      tileSize: 256,
      background: "transparent"
    }
  });
  // Persist first, then render by sessionId to cover session loading too.
  const put = await request(app)
    .put("/api/dies/proj1/image-workspace/sessions")
    .send({ session });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const res = await request(app)
    .post("/api/dies/proj1/image-workspace/render")
    .send({ sessionId: "ws-aaaaaaaaaaaa" });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.width, 24);
  assert.equal(res.body.height, 16);
  assert.equal(res.body.frame, "reference");
  assert.equal(res.body.modelKind, "translation");
  assert.equal(res.body.interpolation, "nearest");
  const resultId = res.body.asset.id as string;
  const archived = await readLibraryAsset(projectRoot, resultId);
  assert.ok(archived);
  const png = await readPngPixels(archived.filePath);
  assert.equal(png.width, 24);
  assert.equal(png.height, 16);

  // Pixel centres: moving pixel (0,0) is centred at (0.5,0.5) and maps to
  // reference (4.5,3.5), i.e. output pixel (4,3).
  assert.deepEqual(pixelAt(png, 4, 3), pixelAt({ width: movingWidth, data: movingData }, 0, 0));
  assert.deepEqual(
    pixelAt(png, 4 + 7, 3 + 5),
    pixelAt({ width: movingWidth, data: movingData }, 7, 5)
  );
  // Outside the moved source is transparent (including where the ignored
  // legacy transform dx=20,dy=20 would have placed content).
  assert.deepEqual(pixelAt(png, 0, 0), [0, 0, 0, 0]);
  assert.deepEqual(pixelAt(png, 12, 3), [0, 0, 0, 0]);
  assert.deepEqual(pixelAt(png, 21, 3), [0, 0, 0, 0]);
  assert.deepEqual(pixelAt(png, 4, 9), [0, 0, 0, 0]);
  assert.deepEqual(pixelAt(png, 23, 15), [0, 0, 0, 0]);

  const provenance = archived.asset.provenance;
  assert.ok(provenance, "registered copy should record provenance");
  assert.equal(provenance.kind, "registration-render");
  assert.equal(provenance.sessionId, "ws-aaaaaaaaaaaa");
  assert.equal(provenance.sessionName, "Reference export");
  assert.equal(provenance.modelKind, "translation");
  assert.match(provenance.modelSummary ?? "", /tx=4\.000/);
  assert.match(provenance.modelSummary ?? "", /ty=3\.000/);
  assert.equal(provenance.referenceAssetId, refId);
  assert.equal(provenance.movingAssetId, moveId);
  assert.deepEqual([...provenance.sourceAssetIds].sort(), [refId, moveId].sort());
  assert.equal(provenance.exportFrame, "reference");
  assert.equal(provenance.interpolation, "nearest");
  assert.equal(provenance.width, 24);
  assert.equal(provenance.height, 16);
  assert.equal(provenance.rendererVersion, 2);
  assert.equal(provenance.modelParameters?.spec && (provenance.modelParameters.spec as Record<string, unknown>).kind, "translation");
  assert.equal(provenance.modelParameters?.fitPointCount, 2);
  assert.equal(provenance.modelParameters?.fitRms, 0.125);
  assert.equal(provenance.modelParameters?.checkRms, 0.5);

  // Provenance survives index normalization / listing.
  const listed = await listLibraryAssets(projectRoot, { limit: 50 });
  const listedAsset = listed.images.find((asset) => asset.id === resultId);
  assert.equal(listedAsset?.provenance?.sessionId, "ws-aaaaaaaaaaaa");
  assert.equal(listedAsset?.provenance?.modelKind, "translation");

  // Originals untouched.
  assert.deepEqual(await fs.readFile(path.join(projectRoot, `${refId}.png`)), refBefore);
  assert.deepEqual(await fs.readFile(path.join(projectRoot, `${moveId}.png`)), moveBefore);

  // Optional opaque background colour.
  const backgroundSession = baseSession({
    ...session,
    id: "ws-bbbbbbbbbbbb",
    exportConfig: { frame: "reference", interpolation: "nearest", background: "#112233" }
  });
  const backgroundRes = await request(app)
    .post("/api/dies/proj1/image-workspace/render")
    .send({ session: backgroundSession });
  assert.equal(backgroundRes.status, 201, JSON.stringify(backgroundRes.body));
  const backgroundAsset = await readLibraryAsset(projectRoot, backgroundRes.body.asset.id);
  assert.ok(backgroundAsset);
  const backgroundPng = await readPngPixels(backgroundAsset.filePath);
  assert.deepEqual(pixelAt(backgroundPng, 0, 0), [17, 34, 51, 255]);
  assert.equal(backgroundAsset.asset.provenance?.exportFrame, "reference");
});

test("renders every global and nonlinear model into the reference frame", async () => {
  const root = await makeRoot();
  const dataRoot = path.join(root, "data");
  const dieDir = await makeProject(dataRoot);
  const sourceDir = path.join(root, "sources");
  await fs.mkdir(sourceDir, { recursive: true });
  const projectRoot = projectLibraryDirForDir(dieDir);
  const refWidth = 32;
  const refHeight = 24;
  const movingWidth = 20;
  const movingHeight = 14;
  const refId = await addSolidAsset(projectRoot, sourceDir, "ref.png", refWidth, refHeight, [5, 8, 12]);
  const movingData = gradient(movingWidth, movingHeight);
  const moveId = await addRgbaAsset(projectRoot, sourceDir, "move.png", movingWidth, movingHeight, movingData);
  const app = makeApp(dataRoot);
  const movingBuffer = { width: movingWidth, height: movingHeight, data: movingData };

  const truths: Record<RegistrationModelKind, (x: number, y: number) => { x: number; y: number }> = {
    translation: (x, y) => ({ x: x + 5, y: y + 4 }),
    similarity: (x, y) => {
      const theta = (4 * Math.PI) / 180;
      const s = 1.02;
      return {
        x: s * (Math.cos(theta) * x - Math.sin(theta) * y) + 5.2,
        y: s * (Math.sin(theta) * x + Math.cos(theta) * y) + 4.1
      };
    },
    affine: (x, y) => ({ x: 1.03 * x + 0.04 * y + 4.2, y: -0.03 * x + 0.98 * y + 4.4 }),
    homography: (x, y) => {
      const den = 0.004 * x + 0.003 * y + 1;
      return {
        x: (1.0 * x + 0.03 * y + 5.2) / den,
        y: (-0.02 * x + 0.99 * y + 4.1) / den
      };
    },
    polynomial2: (x, y) => ({
      x: x + 5.2 + 0.0015 * (x - 10) ** 2 + 0.0008 * (y - 7) * (x - 10),
      y: y + 4.1 + 0.001 * (y - 7) ** 2 - 0.0008 * (x - 10) ** 2
    }),
    polynomial3: (x, y) => ({
      x: x + 5 + 0.0012 * (x - 10) ** 2 + 0.00002 * (y - 7) ** 3,
      y: y + 4 + 0.0008 * (y - 7) ** 2 + 0.00002 * (x - 10) ** 3
    }),
    tps: (x, y) => ({
      x: x + 5 + 0.5 * Math.sin(y / 4) * Math.cos(x / 6),
      y: y + 4 + 0.4 * Math.cos(x / 5) * Math.sin(y / 4.5)
    }),
    piecewiseAffine: (x, y) => ({
      x: x + 5 + 0.002 * (x - 10) ** 2,
      y: y + 4 + 0.0015 * (y - 7) ** 2
    })
  };

  const gridPoints: Array<{ id: string; move: { x: number; y: number } }> = [];
  for (let j = 0; j < 4; j++) {
    for (let i = 0; i < 5; i++) {
      gridPoints.push({
        id: `fit-${j}-${i}`,
        move: { x: 2 + i * 4, y: 2 + j * 4 }
      });
    }
  }

  const kinds: RegistrationModelKind[] = [
    "translation",
    "similarity",
    "affine",
    "homography",
    "polynomial2",
    "polynomial3",
    "tps",
    "piecewiseAffine"
  ];
  for (const kind of kinds) {
    const spec = defaultModelSpec(kind);
    const points = gridPoints.map((point) => ({
      id: point.id,
      move: point.move,
      ref: truths[kind](point.move.x, point.move.y)
    }));
    const fitted = fitRegistrationModel(spec, points);
    assert.equal(fitted.ok, true, `${kind} fit should succeed: ${fitted.ok ? "" : fitted.error}`);
    if (!fitted.ok) continue;
    assert.equal(fitted.model.kind, kind);
    const session = baseSession({
      id: `ws-${kind.slice(0, 8).padEnd(12, "0")}`,
      name: `${kind} render`,
      schemaVersion: 2,
      sources: [
        { id: "ref", scope: "project", assetId: refId, sha256: refId, name: "ref.png", width: refWidth, height: refHeight },
        { id: "move", scope: "project", assetId: moveId, sha256: moveId, name: "move.png", width: movingWidth, height: movingHeight }
      ],
      referenceId: "ref",
      moveId: "move",
      controlPoints: points.map((point) => ({ id: point.id, ref: point.ref, move: point.move, role: "fit" })),
      registration: {
        selectedModel: spec,
        appliedModel: {
          spec,
          model: fitted.model,
          fitPointIds: points.map((point) => point.id),
          fitPointCount: points.length,
          fitRms: 0,
          fittedAt: "2026-01-02T03:04:05.000Z"
        }
      },
      exportConfig: {
        frame: "reference",
        interpolation: "nearest",
        bandRows: 16,
        tileSize: 64,
        background: "transparent"
      }
    });
    const res = await request(app)
      .post("/api/dies/proj1/image-workspace/render")
      .send({ session });
    assert.equal(res.status, 201, `${kind}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.width, refWidth, kind);
    assert.equal(res.body.height, refHeight, kind);
    assert.equal(res.body.modelKind, kind);
    const archived = await readLibraryAsset(projectRoot, res.body.asset.id);
    assert.ok(archived, `${kind} asset should be archived`);
    const png = await readPngPixels(archived.filePath);
    assert.equal(png.width, refWidth);
    assert.equal(png.height, refHeight);
    assert.equal(archived.asset.provenance?.modelKind, kind);
    assert.equal(archived.asset.provenance?.exportFrame, "reference");

    // Transparent far corner, opaque content somewhere. Clamped piecewise
    // affine deliberately extends the nearest hull triangle to the whole
    // reference frame, so its corners are opaque.
    if (kind === "piecewiseAffine") {
      assert.notDeepEqual(pixelAt(png, 0, 0), [0, 0, 0, 0], "clamped piecewise boundary should be opaque");
    } else {
      assert.deepEqual(pixelAt(png, 0, 0), [0, 0, 0, 0], `${kind} top-left should be transparent`);
    }
    let opaque = 0;
    for (let i = 3; i < png.data.length; i += 4) if (png.data[i] > 0) opaque++;
    assert.ok(opaque > 30, `${kind} should render content (opaque=${opaque})`);

    // Probe pixel near a mapped moving pixel centre and compare with the
    // shared inverse sampler using the same model.
    const probe = { x: 10.5, y: 7.5 };
    const mapped = applyRegistrationModel(fitted.model, probe);
    const ox = Math.min(refWidth - 1, Math.max(0, Math.floor(mapped.x)));
    const oy = Math.min(refHeight - 1, Math.max(0, Math.floor(mapped.y)));
    const inverse = invertRegistrationModel(fitted.model, { x: ox + 0.5, y: oy + 0.5 });
    assert.ok(inverse, `${kind} probe should invert`);
    if (inverse) {
      const expected = sampleRgbaBuffer(movingBuffer, inverse.x, inverse.y, "nearest");
      if (expected && expected[3] > 0) {
        assert.deepEqual(pixelAt(png, ox, oy), expected, `${kind} probe pixel (${ox},${oy})`);
      }
    }
  }
});

test("supports interpolation modes, banding, moving-bounds export and legacy moving-bounds fallback", async () => {
  const root = await makeRoot();
  const dataRoot = path.join(root, "data");
  const dieDir = await makeProject(dataRoot);
  const sourceDir = path.join(root, "sources");
  await fs.mkdir(sourceDir, { recursive: true });
  const projectRoot = projectLibraryDirForDir(dieDir);
  const redBlue = new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]);
  const moveId = await addRgbaAsset(projectRoot, sourceDir, "edge.png", 2, 1, redBlue);
  const refId = await addSolidAsset(projectRoot, sourceDir, "ref.png", 6, 2, [0, 0, 0]);
  const app = makeApp(dataRoot);
  const renderSession = async (session: Record<string, unknown>, name: string) => {
    const res = await request(app)
      .post("/api/dies/proj1/image-workspace/render")
      .send({ session: { ...session, name } });
    assert.equal(res.status, 201, `${name}: ${JSON.stringify(res.body)}`);
    const archived = await readLibraryAsset(projectRoot, res.body.asset.id);
    assert.ok(archived);
    return { res: res.body, asset: archived.asset, png: await readPngPixels(archived.filePath) };
  };
  const base = (overrides: Record<string, unknown>) =>
    baseSession({
      id: "ws-cccccccccccc",
      schemaVersion: 2,
      sources: [
        { id: "ref", scope: "project", assetId: refId, sha256: refId, name: "ref.png", width: 6, height: 2 },
        { id: "move", scope: "project", assetId: moveId, sha256: moveId, name: "edge.png", width: 2, height: 1 }
      ],
      referenceId: "ref",
      moveId: "move",
      registration: {
        selectedModel: { kind: "translation" },
        appliedModel: {
          spec: { kind: "translation" },
          model: { kind: "translation", tx: 0.5, ty: 0 },
          fitPointIds: [],
          fitPointCount: 0,
          fitRms: 0,
          fittedAt: "2026-01-02T03:04:05.000Z"
        }
      },
      ...overrides
    });

  // Output pixel (1,0) centre (1.5,0.5) maps to moving continuous (1.0,0.5):
  // exactly between the red and blue pixel centres, so nearest picks blue and
  // bilinear blends 50/50.
  const nearest = await renderSession(
    base({ exportConfig: { frame: "reference", interpolation: "nearest" } }),
    "nearest"
  );
  assert.equal(nearest.res.interpolation, "nearest");
  assert.deepEqual(pixelAt(nearest.png, 1, 0), [0, 0, 255, 255]);

  const bilinear = await renderSession(
    base({ exportConfig: { frame: "reference", interpolation: "bilinear" } }),
    "bilinear"
  );
  assert.equal(bilinear.res.interpolation, "bilinear");
  assert.deepEqual(pixelAt(bilinear.png, 1, 0), [128, 0, 128, 255]);

  const bicubic = await renderSession(
    base({ exportConfig: { frame: "reference", interpolation: "bicubic" } }),
    "bicubic"
  );
  assert.equal(bicubic.res.interpolation, "bicubic");
  assert.equal(bicubic.asset.provenance?.interpolation, "bicubic");
  const expectedBicubic = sampleRgbaBuffer(
    { width: 2, height: 1, data: redBlue },
    1.0,
    0.5,
    "bicubic"
  );
  assert.ok(expectedBicubic);
  assert.deepEqual(pixelAt(bicubic.png, 1, 0), expectedBicubic);
  // Continuous x=0 is the inclusive left image edge (pixel centre 0.5), so
  // (0,0) is inside; output pixel 3 maps to x=3 outside the 2 px source.
  assert.deepEqual(pixelAt(bicubic.png, 3, 0), [0, 0, 0, 0]);

  // Banded rendering must equal single-band rendering bit for bit.
  const tallWidth = 14;
  const tallHeight = 40;
  const tallData = gradient(tallWidth, tallHeight);
  const tallId = await addRgbaAsset(projectRoot, sourceDir, "tall.png", tallWidth, tallHeight, tallData);
  const tallRefId = await addSolidAsset(projectRoot, sourceDir, "tall-ref.png", tallWidth + 4, tallHeight + 4, [1, 2, 3]);
  const tallBase = baseSession({
    id: "ws-dddddddddddd",
    schemaVersion: 2,
    sources: [
      { id: "ref", scope: "project", assetId: tallRefId, sha256: tallRefId, name: "tall-ref.png", width: tallWidth + 4, height: tallHeight + 4 },
      { id: "move", scope: "project", assetId: tallId, sha256: tallId, name: "tall.png", width: tallWidth, height: tallHeight }
    ],
    referenceId: "ref",
    moveId: "move",
    registration: {
      selectedModel: { kind: "affine" },
      appliedModel: {
        spec: { kind: "affine" },
        model: { kind: "affine", a: 1.01, b: 0.02, c: 1.3, d: -0.01, e: 0.99, f: 1.1 },
        fitPointIds: [],
        fitPointCount: 0,
        fitRms: 0,
        fittedAt: "2026-01-02T03:04:05.000Z"
      }
    }
  });
  const bandedA = await renderSession(
    { ...tallBase, exportConfig: { frame: "reference", interpolation: "bilinear", bandRows: 16 } },
    "banded-16"
  );
  const bandedB = await renderSession(
    { ...tallBase, name: "banded-16", exportConfig: { frame: "reference", interpolation: "bilinear", bandRows: 2048 } },
    "banded-16"
  );
  // Same pixels and bytes => same library asset id.
  assert.equal(bandedA.res.asset.id, bandedB.res.asset.id);

  // Moving-bounds export with an applied affine model.
  const scaleMoveId = await addRgbaAsset(projectRoot, sourceDir, "small.png", 4, 3, gradient(4, 3));
  const movingBounds = await renderSession(
    baseSession({
      id: "ws-eeeeeeeeeeee",
      schemaVersion: 2,
      sources: [
        { id: "ref", scope: "project", assetId: refId, sha256: refId, name: "ref.png", width: 6, height: 2 },
        { id: "move", scope: "project", assetId: scaleMoveId, sha256: scaleMoveId, name: "small.png", width: 4, height: 3 }
      ],
      referenceId: "ref",
      moveId: "move",
      registration: {
        selectedModel: { kind: "affine" },
        appliedModel: {
          spec: { kind: "affine" },
          model: { kind: "affine", a: 2, b: 0, c: 1, d: 0, e: 2, f: 1 },
          fitPointIds: [],
          fitPointCount: 0,
          fitRms: 0,
          fittedAt: "2026-01-02T03:04:05.000Z"
        }
      },
      exportConfig: { frame: "movingBounds", interpolation: "nearest" }
    }),
    "moving-bounds"
  );
  assert.equal(movingBounds.res.frame, "movingBounds");
  assert.equal(movingBounds.res.width, 8);
  assert.equal(movingBounds.res.height, 6);
  assert.equal(movingBounds.asset.provenance?.exportFrame, "movingBounds");
  assert.equal(pixelAt(movingBounds.png, 0, 0)[3], 255);

  // Legacy schema v1 session keeps moving-bounds dimensions (moving 2x1 with a
  // fractional translation -> 3x2 bounds, transparent margin).
  const legacySession = baseSession({
    id: "ws-ffffffffffff",
    sources: [
      { id: "ref", scope: "project", assetId: refId, sha256: refId, name: "ref.png", width: 6, height: 2 },
      { id: "move", scope: "project", assetId: moveId, sha256: moveId, name: "edge.png", width: 2, height: 1 }
    ],
    referenceId: "ref",
    moveId: "move",
    transform: { dx: 0.5, dy: 0.5, rotationDeg: 0, scale: 1, pivotX: 0, pivotY: 0, flipX: false, flipY: false }
  });
  const legacyRes = await request(app)
    .post("/api/dies/proj1/image-workspace/render")
    .send({ session: legacySession });
  assert.equal(legacyRes.status, 201, JSON.stringify(legacyRes.body));
  assert.equal(legacyRes.body.frame, "movingBounds");
  assert.equal(legacyRes.body.width, 3);
  assert.equal(legacyRes.body.height, 2);
  const legacyAsset = await readLibraryAsset(projectRoot, legacyRes.body.asset.id);
  assert.equal(legacyAsset?.asset.provenance?.exportFrame, "movingBounds");
  assert.equal(legacyAsset?.asset.provenance?.modelKind, "similarity");
});

test("enforces raised workspace render limits before allocation", async () => {
  const root = await makeRoot();
  const dataRoot = path.join(root, "data");
  const dieDir = await makeProject(dataRoot);
  const sourceDir = path.join(root, "sources");
  await fs.mkdir(sourceDir, { recursive: true });
  const projectRoot = projectLibraryDirForDir(dieDir);
  const wideRefId = await addSolidAsset(projectRoot, sourceDir, "wide.png", 9000, 1, [10, 20, 30]);
  const tinyMoveId = await addRgbaAsset(
    projectRoot,
    sourceDir,
    "tiny.png",
    1,
    1,
    new Uint8Array([40, 50, 60, 255])
  );
  const app = makeApp(dataRoot);
  const render = (session: Record<string, unknown>) =>
    request(app)
      .post("/api/dies/proj1/image-workspace/render")
      .send({ session });

  // Above the old 8192 px workspace edge but inside the raised 32768 px edge.
  const accepted = await render(
    baseSession({
      id: "ws-dddddddddddd",
      name: "Wide render",
      schemaVersion: 2,
      sources: [
        { id: "ref", scope: "project", assetId: wideRefId, sha256: wideRefId, name: "wide.png", width: 9000, height: 1 },
        { id: "move", scope: "project", assetId: tinyMoveId, sha256: tinyMoveId, name: "tiny.png", width: 1, height: 1 }
      ],
      referenceId: "ref",
      moveId: "move",
      exportConfig: {
        frame: "reference",
        interpolation: "nearest",
        bandRows: 64,
        tileSize: 512,
        background: "transparent"
      }
    })
  );
  assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
  assert.equal(accepted.body.width, 9000);
  assert.equal(accepted.body.height, 1);

  const tinySources = [
    { id: "move", scope: "project", assetId: tinyMoveId, sha256: tinyMoveId, name: "tiny.png", width: 1, height: 1 }
  ];

  const tooWide = await render(
    baseSession({
      schemaVersion: 2,
      sources: tinySources,
      referenceId: null,
      moveId: "move",
      registration: {
        appliedModel: {
          spec: { kind: "affine" },
          model: { kind: "affine", a: 40000, b: 0, c: 0, d: 0, e: 1, f: 0 },
          fitPointIds: [],
          fitPointCount: 0,
          fitRms: 0,
          fittedAt: "2026-01-02T03:04:05.000Z"
        }
      },
      exportConfig: { frame: "movingBounds" }
    })
  );
  assert.equal(tooWide.status, 400);
  assert.equal(tooWide.body.error, "output_too_large");

  const tooManyPixels = await render(
    baseSession({
      schemaVersion: 2,
      sources: tinySources,
      referenceId: null,
      moveId: "move",
      registration: {
        appliedModel: {
          spec: { kind: "affine" },
          model: { kind: "affine", a: 20000, b: 0, c: 0, d: 0, e: 10000, f: 0 },
          fitPointIds: [],
          fitPointCount: 0,
          fitRms: 0,
          fittedAt: "2026-01-02T03:04:05.000Z"
        }
      },
      exportConfig: { frame: "movingBounds" }
    })
  );
  assert.equal(tooManyPixels.status, 400);
  assert.equal(tooManyPixels.body.error, "output_too_large");
});

test("sanitizes library provenance metadata and preserves it through updates", async () => {
  const root = await makeRoot();
  const sourceDir = path.join(root, "sources");
  await fs.mkdir(sourceDir, { recursive: true });
  const assetId = await addSolidAsset(root, sourceDir, "p.png", 4, 4, [1, 2, 3]);
  const filePath = path.join(root, "derived.png");
  const data = gradient(4, 4);
  await sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), {
    raw: { width: 4, height: 4, channels: 4 }
  })
    .png()
    .toFile(filePath);
  const added = await addImageToLibrary(root, filePath, "derived.png", {
    provenance: {
      kind: "bogus" as never,
      createdAt: "2026-01-01T00:00:00.000Z",
      sessionId: "ws-1234567890ab",
      sourceAssetIds: [assetId, assetId, "not-an-asset", "../x"],
      modelKind: "tps",
      modelParameters: {
        ok: 1,
        nested: { a: "x", b: Number.NaN },
        "bad key!": "dropped",
        list: [1, "two", null]
      }
    } as never
  });
  assert.ok(added);
  const found = await readLibraryAsset(root, added.asset.id);
  assert.ok(found?.asset.provenance);
  assert.equal(found.asset.provenance.kind, "registered-copy");
  assert.deepEqual(found.asset.provenance.sourceAssetIds, [assetId]);
  assert.equal(found.asset.provenance.sessionId, "ws-1234567890ab");
  assert.deepEqual(found.asset.provenance.modelParameters, {
    ok: 1,
    nested: { a: "x" },
    list: [1, "two", null]
  });

  const cleaned = sanitizeImageProvenance({ kind: "registration-render", sourceAssetIds: [] });
  assert.equal(cleaned?.kind, "registration-render");
  assert.deepEqual(cleaned?.sourceAssetIds, []);
  assert.equal(sanitizeImageProvenance("nope"), undefined);

  const updated = await updateLibraryAsset(root, added.asset.id, { provenance: null });
  assert.equal(updated?.provenance, undefined);
  const afterUpdate = await readLibraryAsset(root, added.asset.id);
  assert.equal(afterUpdate?.asset.provenance, undefined);
});
