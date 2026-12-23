import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { afterEach } from "node:test";
import AdmZip from "adm-zip";
import express from "express";
import request from "supertest";
import sharp from "sharp";
import { createProjectIORouter } from "./api/projectIO.js";
import { prepareFolderProject } from "./projectLayout.js";
import { createTileScheduler } from "./tileScheduler.js";
import { ensureDataStore, writeDieRecord } from "./store.js";
import { detectSourceLevels } from "./dieImport/tiffPyramid.js";
import { buildLevels } from "./dieImport/importer.js";
import { encodeQoi } from "shared/qoi";
import type { DieRecord } from "./types.js";

// Never cache open input files — a pyramidal TIFF read through a stored level
// stays locked (EBUSY on cleanup) on Windows.
sharp.cache({ memory: 256, files: 0, items: 200 });

const tempRoots: string[] = [];

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

async function createRoot(): Promise<string> {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), "chip-project-io-test-"));
  tempRoots.push(dataRoot);
  await ensureDataStore(dataRoot);
  return dataRoot;
}

function projectApp(dataRoot: string) {
  const app = express();
  app.use(express.json());
  app.use(
    createProjectIORouter({
      dataRoot,
      tileScheduler: createTileScheduler({ dataRoot, concurrency: 2 })
    })
  );
  app.use(
    (
      error: Error & { status?: number },
      _request: express.Request,
      response: express.Response,
      _next: express.NextFunction
    ) => {
      response.status(error.status ?? 500).json({ error: error.message });
    }
  );
  return app;
}

async function writeMinimalDie(dataRoot: string, dieId: string): Promise<void> {
  const now = new Date().toISOString();
  const record: DieRecord = {
    id: dieId,
    name: dieId,
    originalFilename: "die.png",
    originalPath: "",
    width: 512,
    height: 512,
    tileSize: 256,
    tileFormat: "png",
    maxZoomLevel: 0,
    levels: [],
    createdAt: now,
    updatedAt: now
  };
  await writeDieRecord(dataRoot, record);
  const dieDir = path.join(dataRoot, "dies", dieId);
  await fs.mkdir(dieDir, { recursive: true });
  await fs.writeFile(path.join(dieDir, "annotations.json"), "{}");
}

test("project export includes shared overlay manifest and original but excludes generated tiles", async () => {
  const dataRoot = await createRoot();
  const dieId = "shared-overlay-export";
  const sourceId = "overlay-source-1";
  await writeMinimalDie(dataRoot, dieId);

  const sourceDir = path.join(dataRoot, "overlay-images", dieId, sourceId);
  const originalPath = path.join(sourceDir, "original.png");
  await fs.mkdir(path.join(sourceDir, "tiles", "0", "0"), { recursive: true });
  await fs.writeFile(originalPath, Buffer.from("overlay-original"));
  await fs.writeFile(path.join(sourceDir, "tiles", "0", "0", "0.png"), Buffer.from("derived-tile"));
  await fs.writeFile(
    path.join(sourceDir, "manifest.json"),
    JSON.stringify({
      id: sourceId,
      name: "Shared overlay",
      originalFilename: "shared.png",
      originalPath,
      size: 16,
      width: 512,
      height: 512,
      tileSize: 512,
      tileFormat: "png",
      hasAlpha: true,
      maxZoomLevel: 0,
      levels: [],
      ready: true,
      createdAt: "2026-08-15T00:00:00.000Z",
      updatedAt: "2026-08-15T00:00:00.000Z"
    })
  );

  const response = await request(projectApp(dataRoot))
    .post(`/api/dies/${dieId}/export-project`)
    .send({ mode: "full" })
    .buffer(true)
    .parse((res, callback) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      res.on("end", () => callback(null, Buffer.concat(chunks)));
    });
  assert.equal(response.status, 200);

  const zip = new AdmZip(response.body as Buffer);
  const names = zip.getEntries().map((entry) => entry.entryName).sort();
  assert.ok(names.includes(`overlay-images/${sourceId}/manifest.json`));
  assert.ok(names.includes(`overlay-images/${sourceId}/original.png`));
  assert.equal(names.some((name) => name.includes("/tiles/")), false);
  const portableManifest = JSON.parse(
    zip.readAsText(`overlay-images/${sourceId}/manifest.json`)
  ) as { originalPath: string };
  assert.equal(portableManifest.originalPath, "original.png");
});

test("project import rejects derived overlay tile entries", async () => {
  const dataRoot = await createRoot();
  const zip = new AdmZip();
  zip.addFile(
    "metadata.json",
    Buffer.from(
      JSON.stringify({
        id: "traversal-die",
        name: "Traversal die",
        originalFilename: "die.png",
        originalPath: "",
        width: 1,
        height: 1,
        tileSize: 256,
        tileFormat: "png",
        maxZoomLevel: 0,
        levels: [],
        createdAt: "2026-08-15T00:00:00.000Z",
        updatedAt: "2026-08-15T00:00:00.000Z"
      })
    )
  );
  zip.addFile("annotations.json", Buffer.from("{}"));
  zip.addFile(
    "overlay-images/overlay-source-1/tiles/0/0/0.png",
    Buffer.from("derived-tile-must-not-be-imported")
  );

  const response = await request(projectApp(dataRoot))
    .post("/api/dies/import-project")
    .attach("file", zip.toBuffer(), {
      filename: "unsafe-project.zip",
      contentType: "application/zip"
    });
  assert.equal(response.status, 400);
  assert.match(response.body.error, /Invalid overlay archive entry|Unsupported overlay archive entry/);
  await assert.rejects(
    fs.access(
      path.join(
        dataRoot,
        "overlay-images",
        "traversal-die",
        "overlay-source-1",
        "tiles",
        "0",
        "0",
        "0.png"
      )
    )
  );
});

test("project import extracts a compressed original without buffering the archive", async () => {
  const dataRoot = await createRoot();
  const zip = new AdmZip();
  zip.addFile(
    "metadata.json",
    Buffer.from(
      JSON.stringify({
        id: "streamed-project",
        name: "Streamed project",
        originalFilename: "die.png",
        originalPath: "",
        width: 32,
        height: 32,
        tileSize: 256,
        tileFormat: "png",
        maxZoomLevel: 0,
        levels: [],
        createdAt: "2026-08-15T00:00:00.000Z",
        updatedAt: "2026-08-15T00:00:00.000Z"
      })
    )
  );
  zip.addFile("annotations.json", Buffer.from('{"layers":[]}'));
  const original = Buffer.alloc(2 * 1024 * 1024, 0x5a);
  zip.addFile("original/die.png", original);

  const response = await request(projectApp(dataRoot))
    .post("/api/dies/import-project")
    .attach("file", zip.toBuffer(), {
      filename: "compressed-project.zip",
      contentType: "application/zip"
    });

  assert.equal(response.status, 200);
  assert.equal(response.body.dieId, "streamed-project");
  const restored = await fs.readFile(path.join(dataRoot, "dies", "streamed-project", "original", "die.png"));
  assert.deepEqual(restored, original);
  const metadata = JSON.parse(
    await fs.readFile(path.join(dataRoot, "dies", "streamed-project", "metadata.json"), "utf8")
  ) as DieRecord;
  assert.equal(metadata.originalPath, path.join(dataRoot, "dies", "streamed-project", "original", "die.png"));
});

test("project import converts a raw PNG original into a pyramidal TIFF", async () => {
  const dataRoot = await createRoot();
  const zip = new AdmZip();
  zip.addFile(
    "metadata.json",
    Buffer.from(
      JSON.stringify({
        id: "raw-png-project",
        name: "Raw PNG project",
        originalFilename: "die.png",
        originalPath: "",
        width: 600,
        height: 600,
        tileSize: 256,
        tileFormat: "jpg",
        maxZoomLevel: 0,
        levels: [],
        createdAt: "2026-08-15T00:00:00.000Z",
        updatedAt: "2026-08-15T00:00:00.000Z"
      })
    )
  );
  zip.addFile("annotations.json", Buffer.from('{"layers":[]}'));
  const png = await sharp({
    create: { width: 600, height: 600, channels: 3, background: { r: 200, g: 120, b: 80 } }
  })
    .png()
    .toBuffer();
  zip.addFile("original/die.png", png);

  const response = await request(projectApp(dataRoot))
    .post("/api/dies/import-project")
    .attach("file", zip.toBuffer(), {
      filename: "raw-png-project.zip",
      contentType: "application/zip"
    });

  assert.equal(response.status, 200);
  const tiffPath = path.join(dataRoot, "dies", "raw-png-project", "original", "die.tif");
  await fs.access(tiffPath);
  // The legacy source is superseded by the lossless TIFF.
  await assert.rejects(fs.access(path.join(dataRoot, "dies", "raw-png-project", "original", "die.png")));
  const metadata = JSON.parse(
    await fs.readFile(path.join(dataRoot, "dies", "raw-png-project", "metadata.json"), "utf8")
  ) as DieRecord;
  assert.equal(metadata.originalPath, tiffPath);
  // The stored TIFF keeps the decoded pixels (lossless).
  const levels = await detectSourceLevels(tiffPath);
  assert.equal(levels[0]?.width, 600);
  assert.equal(levels[0]?.height, 600);
});

test("project import turns QOI originals into a QOI-tiled project (TIFF stored)", async () => {
  const dataRoot = await createRoot();
  const pixels = Buffer.alloc(600 * 600 * 3);
  for (let i = 0; i < pixels.length; i += 3) {
    pixels[i] = 9;
    pixels[i + 1] = 80;
    pixels[i + 2] = 160;
  }
  const dieQoi = Buffer.from(encodeQoi(pixels, 600, 600, 3));
  const overlayQoi = Buffer.from(encodeQoi(pixels, 600, 600, 3));

  const zip = new AdmZip();
  zip.addFile(
    "metadata.json",
    Buffer.from(
      JSON.stringify({
        id: "qoi-project",
        name: "QOI project",
        originalFilename: "die.qoi",
        originalPath: "",
        width: 600,
        height: 600,
        tileSize: 256,
        tileFormat: "jpg",
        maxZoomLevel: 0,
        levels: [],
        createdAt: "2026-08-15T00:00:00.000Z",
        updatedAt: "2026-08-15T00:00:00.000Z"
      })
    )
  );
  zip.addFile("annotations.json", Buffer.from('{"layers":[]}'));
  zip.addFile("original/die.qoi", dieQoi);
  zip.addFile(
    "overlay-images/overlay-qoi-1/manifest.json",
    Buffer.from(
      JSON.stringify({
        id: "overlay-qoi-1",
        name: "QOI overlay",
        originalFilename: "overlay.qoi",
        originalPath: "original.qoi",
        size: overlayQoi.length,
        width: 600,
        height: 600,
        tileSize: 512,
        tileFormat: "jpg",
        hasAlpha: false,
        maxZoomLevel: 1,
        levels: buildLevels(600, 600, 512, 1),
        ready: true,
        createdAt: "2026-08-15T00:00:00.000Z",
        updatedAt: "2026-08-15T00:00:00.000Z"
      })
    )
  );
  zip.addFile("overlay-images/overlay-qoi-1/original.qoi", overlayQoi);

  const response = await request(projectApp(dataRoot))
    .post("/api/dies/import-project")
    .attach("file", zip.toBuffer(), {
      filename: "qoi-project.zip",
      contentType: "application/zip"
    });

  assert.equal(response.status, 200);
  // Base: QOI tile pyramid, TIFF original stored, QOI source consumed.
  const metadata = JSON.parse(
    await fs.readFile(path.join(dataRoot, "dies", "qoi-project", "metadata.json"), "utf8")
  ) as DieRecord;
  assert.equal(metadata.tileFormat, "qoi");
  assert.ok(metadata.originalPath.endsWith(path.join("original", "die.tif")));
  await fs.access(metadata.originalPath);
  await assert.rejects(fs.access(path.join(dataRoot, "dies", "qoi-project", "original", "die.qoi")));
  const baseLevels = await detectSourceLevels(metadata.originalPath);
  assert.equal(baseLevels[0]?.width, 600);

  // Overlay: manifest switched to QOI tiles with a TIFF original.
  const manifest = JSON.parse(
    await fs.readFile(
      path.join(dataRoot, "overlay-images", "qoi-project", "overlay-qoi-1", "manifest.json"),
      "utf8"
    )
  ) as { tileFormat: string; originalPath: string };
  assert.equal(manifest.tileFormat, "qoi");
  assert.ok(manifest.originalPath.endsWith("original.tif"));
  await fs.access(manifest.originalPath);
  await assert.rejects(
    fs.access(path.join(dataRoot, "overlay-images", "qoi-project", "overlay-qoi-1", "original.qoi"))
  );
});

test("analog-devices.json round-trips through export and import", async () => {
  const dataRoot = await createRoot();
  const dieId = "analog-names-export";
  await writeMinimalDie(dataRoot, dieId);

  const analogDevices = {
    version: 1,
    devices: {
      "mos:well1:diff1:gate1@cell-1": "M1",
      "marker:res-1@cell-1": "R7"
    }
  };
  await fs.writeFile(
    path.join(dataRoot, "dies", dieId, "analog-devices.json"),
    JSON.stringify(analogDevices)
  );

  // Export must include the names file.
  const exportResponse = await request(projectApp(dataRoot))
    .post(`/api/dies/${dieId}/export-project`)
    .send({ mode: "light" })
    .buffer(true)
    .parse((res, callback) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      res.on("end", () => callback(null, Buffer.concat(chunks)));
    });
  assert.equal(exportResponse.status, 200);
  const zip = new AdmZip(exportResponse.body as Buffer);
  const exported = JSON.parse(zip.readAsText("analog-devices.json"));
  assert.deepEqual(exported.devices, analogDevices.devices);

  // Import under a new name must restore the names file into the new die dir.
  const importResponse = await request(projectApp(dataRoot))
    .post("/api/dies/import-project?name=analog-names-copy")
    .attach("file", zip.toBuffer(), {
      filename: "names-project.zip",
      contentType: "application/zip"
    });
  assert.equal(importResponse.status, 200);
  const importedDieId = importResponse.body.dieId as string;
  const restored = JSON.parse(
    await fs.readFile(path.join(dataRoot, "dies", importedDieId, "analog-devices.json"), "utf8")
  );
  assert.deepEqual(restored.devices, analogDevices.devices);
});
test("folder-project export reads names and files from the project folder", async () => {
  const dataRoot = await createRoot();
  const folder = path.join(dataRoot, "external-folder-project");
  await fs.mkdir(folder);
  const { id: dieId } = await prepareFolderProject(dataRoot, folder, { name: "external" });

  const now = new Date().toISOString();
  const record: DieRecord = {
    id: dieId,
    name: "external",
    originalFilename: "die.png",
    originalPath: "",
    width: 512,
    height: 512,
    tileSize: 256,
    tileFormat: "png",
    maxZoomLevel: 0,
    levels: [],
    createdAt: now,
    updatedAt: now,
    location: "folder",
    folderPath: folder
  };
  await writeDieRecord(dataRoot, record);

  const analogDevices = {
    version: 1,
    devices: { "mos:well1:diff1:gate1@cell-1": "M1" }
  };
  await fs.writeFile(path.join(folder, "annotations.json"), "{}");
  await fs.writeFile(
    path.join(folder, "analog-devices.json"),
    JSON.stringify(analogDevices)
  );

  const exportResponse = await request(projectApp(dataRoot))
    .post(`/api/dies/${dieId}/export-project`)
    .send({ mode: "light" })
    .buffer(true)
    .parse((res, callback) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      res.on("end", () => callback(null, Buffer.concat(chunks)));
    });
  assert.equal(exportResponse.status, 200);

  const zip = new AdmZip(exportResponse.body as Buffer);
  const entryNames = zip.getEntries().map((entry) => entry.entryName);
  assert.ok(entryNames.includes("metadata.json"));
  assert.ok(entryNames.includes("annotations.json"));
  assert.ok(entryNames.includes("analog-devices.json"));
  const exported = JSON.parse(zip.readAsText("analog-devices.json"));
  assert.deepEqual(exported.devices, analogDevices.devices);
});

test("Unicode project names survive ZIP export filename and re-import", async () => {
  const dataRoot = await createRoot();
  const dieId = "unicode-export";
  const now = new Date().toISOString();
  const name = "Кристалл μ-Чип 日本語";
  const record: DieRecord = {
    id: dieId,
    name,
    originalFilename: "die.png",
    originalPath: "",
    width: 512,
    height: 512,
    tileSize: 256,
    tileFormat: "png",
    maxZoomLevel: 0,
    levels: [],
    createdAt: now,
    updatedAt: now
  };
  await writeDieRecord(dataRoot, record);
  const dieDir = path.join(dataRoot, "dies", dieId);
  await fs.mkdir(dieDir, { recursive: true });
  await fs.writeFile(path.join(dieDir, "annotations.json"), "{}");

  const exportResponse = await request(projectApp(dataRoot))
    .post(`/api/dies/${dieId}/export-project`)
    .send({ mode: "light" })
    .buffer(true)
    .parse((res, callback) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      res.on("end", () => callback(null, Buffer.concat(chunks)));
    });
  assert.equal(exportResponse.status, 200);
  const expectedFilename = "mmochip-кристалл-μ-чип-日本語-light.zip";
  // Wire header stays Latin-1 safe; the browser decodes it back to Unicode.
  const header = exportResponse.headers["x-filename"] as string;
  assert.equal(header, encodeURIComponent(expectedFilename));
  assert.equal(decodeURIComponent(header), expectedFilename);

  const zip = new AdmZip(exportResponse.body as Buffer);
  const copyName = "Кристалл копия";
  const importResponse = await request(projectApp(dataRoot))
    .post("/api/dies/import-project")
    .query({ name: copyName })
    .attach("file", zip.toBuffer(), {
      filename: "unicode-project.zip",
      contentType: "application/zip"
    });
  assert.equal(importResponse.status, 200);
  const importedDieId = importResponse.body.dieId as string;
  const metadata = JSON.parse(
    await fs.readFile(path.join(dataRoot, "dies", importedDieId, "metadata.json"), "utf8")
  ) as DieRecord;
  assert.equal(metadata.name, copyName);
});
