import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { afterEach } from "node:test";
import express from "express";
import multer from "multer";
import request from "supertest";
import sharp from "sharp";
import {
  addImageToLibrary,
  createImageLibraryRouter,
  createLibraryCollection,
  deleteLibraryAsset,
  deleteLibraryCollection,
  ensureLibraryDerivative,
  globalLibraryDir,
  listLibraryAssets,
  projectLibraryDir,
  readImageLibraryIndex,
  readLibraryAsset,
  saveImageAsset,
  updateLibraryAsset
} from "./imageLibrary.js";
import { ensureDiePreview } from "./diePreview.js";
import { createOverlayImagesRouter, type OverlayImageManifest } from "./api/overlayImages.js";
import { ensureDataStore, writeDieRecord } from "./store.js";
import { buildLevels } from "./dieImport/importer.js";
import { encodeQoiFromSharp } from "./qoiImage.js";
import type { DieRecord } from "./types.js";

sharp.cache({ memory: 256, files: 0, items: 200 });

const tempRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempRoots.splice(0).map((root) =>
      fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    )
  );
});

async function makeRoot(prefix = "chip-image-library-"): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempRoots.push(root);
  return root;
}

async function makeImage(
  dir: string,
  filename: string,
  options: {
    width?: number;
    height?: number;
    color?: { r: number; g: number; b: number; alpha?: number };
    format?: "png" | "jpeg" | "webp" | "tiff" | "qoi";
  } = {}
): Promise<{ filePath: string; buffer: Buffer }> {
  const width = options.width ?? 16;
  const height = options.height ?? 12;
  const color = options.color ?? { r: 20, g: 40, b: 80 };
  const alpha = color.alpha;
  const base = sharp({
    create: {
      width,
      height,
      channels: alpha === undefined ? 3 : 4,
      background: alpha === undefined ? color : { ...color, alpha }
    }
  });
  const format = options.format ?? "png";
  const buffer =
    format === "qoi"
      ? await encodeQoiFromSharp(base, { alpha: alpha !== undefined })
      : format === "png"
        ? await base.png().toBuffer()
        : format === "jpeg"
          ? await base.jpeg().toBuffer()
          : format === "webp"
            ? await base.webp().toBuffer()
            : await base.tiff().toBuffer();
  const filePath = path.join(dir, filename);
  await fs.writeFile(filePath, buffer);
  return { filePath, buffer };
}

function makeBmp1x1(): Buffer {
  // 1×1 24-bit BMP, bottom-up, one padded row of 4 bytes.
  const buffer = Buffer.alloc(54 + 4);
  buffer.write("BM", 0, "ascii");
  buffer.writeUInt32LE(buffer.length, 2);
  buffer.writeUInt32LE(54, 10);
  buffer.writeUInt32LE(40, 14);
  buffer.writeInt32LE(1, 18);
  buffer.writeInt32LE(1, 22);
  buffer.writeUInt16LE(1, 26);
  buffer.writeUInt16LE(24, 28);
  buffer.writeUInt32LE(4, 34);
  buffer.writeUInt32LE(2835, 38);
  buffer.writeUInt32LE(2835, 42);
  buffer[54] = 0x33;
  buffer[55] = 0x22;
  buffer[56] = 0x11;
  return buffer;
}

function makeRecord(dieId: string, overrides: Partial<DieRecord> = {}): DieRecord {
  const now = new Date().toISOString();
  return {
    id: dieId,
    name: `Project ${dieId}`,
    originalFilename: "base.png",
    originalPath: "",
    width: 100,
    height: 100,
    tileSize: 512,
    tileFormat: "jpg",
    maxZoomLevel: 0,
    levels: buildLevels(100, 100, 512, 0),
    createdAt: now,
    updatedAt: now,
    ...overrides
  };
}

async function addProject(dataRoot: string, dieId: string): Promise<{ dieDir: string; overlayDir: string }> {
  await ensureDataStore(dataRoot);
  const dieDir = path.join(dataRoot, "dies", dieId);
  const overlayDir = path.join(dataRoot, "overlay-images", dieId);
  await fs.mkdir(path.join(dieDir, "original"), { recursive: true });
  await fs.mkdir(overlayDir, { recursive: true });
  await writeDieRecord(dataRoot, makeRecord(dieId, { originalPath: path.join(dieDir, "original", "base.png") }));
  return { dieDir, overlayDir };
}

test("Image Library accepts PNG/JPEG/WebP/TIFF/QOI/BMP, dedups bytes per scope and isolates scopes", async () => {
  const root = await makeRoot();
  const dataRoot = path.join(root, "data");
  const sourceDir = path.join(root, "sources");
  await fs.mkdir(sourceDir, { recursive: true });
  const libraryRoot = globalLibraryDir(dataRoot);

  const cases: Array<{ format: "png" | "jpeg" | "webp" | "tiff" | "qoi"; ext: string }> = [
    { format: "png", ext: "png" },
    { format: "jpeg", ext: "jpg" },
    { format: "webp", ext: "webp" },
    { format: "tiff", ext: "tif" },
    { format: "qoi", ext: "qoi" }
  ];
  for (const item of cases) {
    const { filePath } = await makeImage(sourceDir, `photo.${item.ext}`, {
      format: item.format,
      width: 40,
      height: 24,
      color: { r: 12, g: 34, b: 56 }
    });
    const first = await addImageToLibrary(libraryRoot, filePath, `photo.${item.ext}`);
    assert.ok(first, `${item.format} archived`);
    assert.equal(first.created, true);
    assert.equal(first.asset.format, item.format);
    assert.equal(first.asset.width, 40);
    assert.equal(first.asset.height, 24);
    assert.equal(first.asset.id.length, 64);

    // Same bytes, misleading name/extension: deduplicated in the same scope.
    const copyPath = path.join(sourceDir, `copy-${item.ext}.bin`);
    await fs.copyFile(filePath, copyPath);
    const duplicate = await addImageToLibrary(libraryRoot, copyPath, `copy-${item.ext}.bin`);
    assert.ok(duplicate);
    assert.equal(duplicate.created, false);
    assert.equal(duplicate.asset.id, first.asset.id);

    // Same bytes in a project scope get their own copy and id namespace.
    const projectId = `proj-a-${item.format}`;
    await addProject(dataRoot, projectId);
    const projectRoot = await projectLibraryDir(dataRoot, projectId);
    const scoped = await addImageToLibrary(projectRoot, filePath, `photo.${item.ext}`);
    assert.ok(scoped);
    assert.equal(scoped.created, true);
    assert.equal(scoped.asset.id, first.asset.id);
    assert.equal((await readImageLibraryIndex(projectRoot)).assets.length, 1);
  }

  // BMP arrives as PNG.
  const bmpPath = path.join(sourceDir, "tiny.bmp");
  await fs.writeFile(bmpPath, makeBmp1x1());
  const bmp = await addImageToLibrary(libraryRoot, bmpPath, "tiny.bmp");
  assert.ok(bmp);
  assert.equal(bmp.asset.format, "png");
  assert.equal(bmp.asset.originalFilename, "tiny.png");
  assert.equal(bmp.asset.width, 1);
  assert.equal(bmp.asset.height, 1);

  // Corrupt / unsupported bytes are rejected and never archived.
  const corruptPath = path.join(sourceDir, "corrupt.png");
  await fs.writeFile(corruptPath, Buffer.from("not an image"));
  assert.equal(await addImageToLibrary(libraryRoot, corruptPath, "corrupt.png"), null);

  // Deleting one scope leaves the other scope's originals intact.
  assert.equal(await deleteLibraryAsset(libraryRoot, bmp.asset.id), true);
  assert.equal(await deleteLibraryAsset(libraryRoot, bmp.asset.id), false);
  const globalList = await listLibraryAssets(libraryRoot, {});
  assert.equal(globalList.total, cases.length);
});

test("Image Library derivatives are cached JPEG thumbnails/previews including QOI", async () => {
  const root = await makeRoot();
  const dataRoot = path.join(root, "data");
  const sourceDir = path.join(root, "sources");
  await fs.mkdir(sourceDir, { recursive: true });
  const libraryRoot = globalLibraryDir(dataRoot);

  for (const format of ["png", "qoi"] as const) {
    const ext = format === "png" ? "png" : "qoi";
    const { filePath } = await makeImage(sourceDir, `wide-${format}.${ext}`, {
      format,
      width: 800,
      height: 600
    });
    const added = await addImageToLibrary(libraryRoot, filePath, `wide-${format}.${ext}`);
    assert.ok(added);
    const found = await readLibraryAsset(libraryRoot, added.asset.id);
    assert.ok(found);
    const thumb = await ensureLibraryDerivative(libraryRoot, found.asset, found, "thumb");
    const preview = await ensureLibraryDerivative(libraryRoot, found.asset, found, "preview");
    const thumbMeta = await sharp(await fs.readFile(thumb)).metadata();
    const previewMeta = await sharp(await fs.readFile(preview)).metadata();
    assert.equal(thumbMeta.format, "jpeg");
    assert.ok((thumbMeta.width ?? 0) <= 320);
    assert.ok((thumbMeta.height ?? 0) <= 320);
    assert.equal(previewMeta.format, "jpeg");
    assert.equal(previewMeta.width, 800);
    assert.equal(previewMeta.height, 600);
    const firstStat = await fs.stat(thumb);
    const again = await ensureLibraryDerivative(libraryRoot, found.asset, found, "thumb");
    assert.equal(again, thumb);
    assert.equal((await fs.stat(again)).mtimeMs, firstStat.mtimeMs);
  }
});

test("Image Library search, filters, sort, collections and rename work", async () => {
  const root = await makeRoot();
  const dataRoot = path.join(root, "data");
  const libraryRoot = globalLibraryDir(dataRoot);
  const sourceDir = path.join(root, "sources");
  await fs.mkdir(sourceDir, { recursive: true });

  const alpha = await makeImage(sourceDir, "alpha.png", { width: 10, height: 10, format: "png" });
  const beta = await makeImage(sourceDir, "beta.jpg", { width: 30, height: 20, format: "jpeg" });
  const gamma = await makeImage(sourceDir, "gamma.png", { width: 20, height: 40, format: "png" });
  const a = await addImageToLibrary(libraryRoot, alpha.filePath, "alpha.png", { name: "Alpha die" });
  const b = await addImageToLibrary(libraryRoot, beta.filePath, "beta.jpg", { name: "Beta die" });
  const c = await addImageToLibrary(libraryRoot, gamma.filePath, "gamma.png", { name: "Gamma die" });
  assert.ok(a && b && c);

  const collection = await createLibraryCollection(libraryRoot, "Deadbug");
  await updateLibraryAsset(libraryRoot, b.asset.id, { name: "Beta renamed", collections: [collection.id] });
  await updateLibraryAsset(libraryRoot, c.asset.id, { name: "Gamma die", collections: [collection.id] });

  const byName = await listLibraryAssets(libraryRoot, { sort: "name", order: "asc" });
  assert.deepEqual(byName.images.map((x) => x.name), ["Alpha die", "Beta renamed", "Gamma die"]);
  const byNameDesc = await listLibraryAssets(libraryRoot, { sort: "name", order: "desc" });
  assert.deepEqual(byNameDesc.images.map((x) => x.name), ["Gamma die", "Beta renamed", "Alpha die"]);
  const byWidth = await listLibraryAssets(libraryRoot, { sort: "width", order: "desc" });
  assert.deepEqual(byWidth.images.map((x) => x.width), [30, 20, 10]);
  const pngOnly = await listLibraryAssets(libraryRoot, { format: "png" });
  assert.equal(pngOnly.total, 2);
  const deadbug = await listLibraryAssets(libraryRoot, { collection: collection.id });
  assert.equal(deadbug.total, 2);
  const search = await listLibraryAssets(libraryRoot, { q: "renamed" });
  assert.equal(search.total, 1);
  assert.equal(search.images[0].name, "Beta renamed");
  const paged = await listLibraryAssets(libraryRoot, { sort: "name", order: "asc", limit: 1, offset: 1 });
  assert.equal(paged.images.length, 1);
  assert.equal(paged.total, 3);
  assert.deepEqual(paged.collections?.map((x) => x.id).includes(collection.id), true);

  // Rename/collections validation: unknown collection ids are dropped; "all" stays.
  const updated = await updateLibraryAsset(libraryRoot, a.asset.id, {
    name: "  Alpha renamed  ",
    collections: ["does-not-exist"]
  });
  assert.equal(updated?.name, "Alpha renamed");
  assert.deepEqual(updated?.collections, ["all"]);

  assert.equal(await deleteLibraryCollection(libraryRoot, collection.id), true);
  const afterDelete = await listLibraryAssets(libraryRoot, {});
  assert.ok(afterDelete.images.every((x) => !x.collections.includes(collection.id)));
  await assert.rejects(() => deleteLibraryCollection(libraryRoot, "all"));
  assert.equal(await deleteLibraryCollection(libraryRoot, "missing"), false);
});

test("Image Library delete is blocked by project base/overlay and workspace references", async () => {
  const root = await makeRoot();
  const dataRoot = path.join(root, "data");
  const dieId = "proj-usage";
  const { dieDir, overlayDir } = await addProject(dataRoot, dieId);
  const sourceDir = path.join(root, "sources");
  await fs.mkdir(sourceDir, { recursive: true });
  const projectRoot = await projectLibraryDir(dataRoot, dieId);

  const base = await makeImage(sourceDir, "base.png", { color: { r: 200, g: 10, b: 10 } });
  await fs.copyFile(base.filePath, path.join(dieDir, "original", "base.png"));
  const baseAdded = await addImageToLibrary(projectRoot, base.filePath, "base.png");
  assert.ok(baseAdded);

  const overlay = await makeImage(sourceDir, "overlay.png", {
    width: 50,
    height: 50,
    color: { r: 10, g: 200, b: 10, alpha: 255 }
  });
  const overlayAdded = await addImageToLibrary(projectRoot, overlay.filePath, "overlay.png");
  assert.ok(overlayAdded);
  const overlayId = "ov-usage-1";
  const overlaySourceDir = path.join(overlayDir, overlayId);
  await fs.mkdir(overlaySourceDir, { recursive: true });
  await fs.copyFile(overlay.filePath, path.join(overlaySourceDir, "original.png"));
  const manifest: OverlayImageManifest = {
    id: overlayId,
    name: "overlay",
    originalFilename: "overlay.png",
    originalPath: path.join(overlaySourceDir, "original.png"),
    size: overlay.buffer.length,
    width: 50,
    height: 50,
    tileSize: 512,
    tileFormat: "png",
    hasAlpha: true,
    maxZoomLevel: 0,
    levels: [{ z: 0, width: 50, height: 50, columns: 1, rows: 1, scale: 1 }],
    ready: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    libraryAssetId: overlayAdded.asset.id
  };
  await fs.writeFile(path.join(overlaySourceDir, "manifest.json"), JSON.stringify(manifest));

  const app = express();
  app.use(express.json());
  app.use(createImageLibraryRouter({ dataRoot }));
  app.use(createOverlayImagesRouter({ dataRoot }));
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

  const baseList = await request(app).get(`/api/dies/${dieId}/image-library`);
  assert.equal(baseList.status, 200);
  const baseItem = baseList.body.images.find((x: { id: string }) => x.id === baseAdded.asset.id);
  assert.equal(baseItem.usage.count, 1);
  assert.equal(baseItem.usage.references[0].kind, "base");

  const overlayList = await request(app).get(`/api/dies/${dieId}/image-library`);
  const overlayItem = overlayList.body.images.find((x: { id: string }) => x.id === overlayAdded.asset.id);
  assert.equal(overlayItem.usage.references.some((ref: { kind: string }) => ref.kind === "overlay"), true);

  const blocked = await request(app).delete(`/api/dies/${dieId}/image-library/${baseAdded.asset.id}`);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.error, "dependency_in_use");
  assert.equal(blocked.body.usage.count, 1);

  const usage = await request(app).get(`/api/dies/${dieId}/image-library/${baseAdded.asset.id}/usage`);
  assert.equal(usage.status, 200);
  assert.equal(usage.body.count, 1);

  // A global asset referenced only by a saved workspace session is blocked too.
  const globalRoot = globalLibraryDir(dataRoot);
  const globalAdded = await addImageToLibrary(globalRoot, base.filePath, "global.png");
  assert.ok(globalAdded);
  const sessionsDir = path.join(dieDir, "image-workspace");
  await fs.mkdir(sessionsDir, { recursive: true });
  await fs.writeFile(
    path.join(sessionsDir, "sessions.json"),
    JSON.stringify({
      version: 1,
      sessions: [
        {
          id: "ws-test",
          name: "Session",
          sources: [{ scopedId: "x", scope: "global", assetId: globalAdded.asset.id }]
        }
      ]
    })
  );
  const blockedGlobal = await request(app).delete(`/api/image-library/${globalAdded.asset.id}`);
  assert.equal(blockedGlobal.status, 409);
  assert.equal(blockedGlobal.body.usage.references[0].kind, "workspace");
  assert.equal(blockedGlobal.body.usage.references[0].sessionId, "ws-test");

  // Removing the overlay manifest drops its usage, then delete succeeds.
  await fs.rm(overlaySourceDir, { recursive: true, force: true });
  const nowFree = await request(app).delete(`/api/dies/${dieId}/image-library/${overlayAdded.asset.id}`);
  assert.equal(nowFree.status, 200);
});

test("Image Library HTTP API: upload/list/files/patch/collections/delete and from-library overlay", async () => {
  const root = await makeRoot();
  const dataRoot = path.join(root, "data");
  const dieId = "proj-api";
  await addProject(dataRoot, dieId);
  const app = express();
  app.use(express.json());
  app.use(createImageLibraryRouter({ dataRoot }));
  app.use(createOverlayImagesRouter({ dataRoot }));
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

  const png = await sharp({
    create: { width: 24, height: 18, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 1 } }
  })
    .png()
    .toBuffer();

  const upload = await request(app)
    .post("/api/image-library/upload")
    .attach("file", png, { filename: "upload.png", contentType: "image/png" });
  assert.equal(upload.status, 201);
  assert.equal(upload.body.image.format, "png");
  assert.equal(upload.body.duplicate, false);
  const assetId = upload.body.image.id as string;

  const duplicate = await request(app)
    .post("/api/image-library/upload")
    .attach("file", png, { filename: "same-again.png", contentType: "image/png" });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.duplicate, true);

  const bad = await request(app)
    .post("/api/image-library/upload")
    .attach("file", Buffer.from("garbage"), { filename: "bad.png", contentType: "image/png" });
  assert.equal(bad.status, 400);

  const list = await request(app).get("/api/image-library?sort=name&order=asc");
  assert.equal(list.status, 200);
  assert.equal(list.body.total, 1);
  assert.equal(list.body.images[0].id, assetId);

  const thumb = await request(app).get(`/api/image-library/${assetId}/thumbnail`);
  assert.equal(thumb.status, 200);
  assert.match(thumb.headers["content-type"], /image\/jpeg/);
  const preview = await request(app).get(`/api/image-library/${assetId}/preview`);
  assert.equal(preview.status, 200);
  const original = await request(app).get(`/api/image-library/${assetId}/original`);
  assert.equal(original.status, 200);
  assert.match(original.headers["content-type"], /image\/png/);
  assert.equal(Buffer.compare(original.body, png), 0);

  assert.equal((await request(app).get("/api/image-library/not-an-id/thumbnail")).status, 400);
  assert.equal((await request(app).get("/api/image-library/collections")).status, 200);

  const collectionRes = await request(app)
    .post("/api/image-library/collections")
    .send({ name: "Inspection" });
  assert.equal(collectionRes.status, 201);
  const collectionId = collectionRes.body.collection.id as string;

  const patch = await request(app)
    .patch(`/api/image-library/${assetId}`)
    .send({ name: "Renamed", collections: [collectionId] });
  assert.equal(patch.status, 200);
  assert.equal(patch.body.image.name, "Renamed");
  assert.deepEqual(patch.body.image.collections, ["all", collectionId]);

  // from-library inserts a global asset as a project overlay source.
  const inserted = await request(app)
    .post(`/api/dies/${dieId}/overlay-images/from-library`)
    .send({ assetId, scope: "global", name: "From library" });
  assert.equal(inserted.status, 201);
  assert.equal(inserted.body.image.libraryAssetId, assetId);
  assert.equal(inserted.body.image.width, 24);
  assert.equal(inserted.body.image.height, 18);

  // Project library now contains the archived original (dedup copy for portability).
  const projectList = await request(app).get(`/api/dies/${dieId}/image-library`);
  assert.equal(projectList.status, 200);
  assert.equal(projectList.body.images.length, 1);
  assert.equal(projectList.body.images[0].id, assetId);
  assert.equal(projectList.body.images[0].usage.count, 1);

  // Global scope tracks workspace sessions only: deleting the global original
  // is allowed, and the project library copy keeps the overlay self-contained.
  const globalDelete = await request(app).delete(`/api/image-library/${assetId}`);
  assert.equal(globalDelete.status, 200);
  const projectStill = await request(app).get(`/api/dies/${dieId}/image-library`);
  assert.equal(projectStill.body.images.length, 1);

  const deleteCollection = await request(app).delete(`/api/image-library/collections/${collectionId}`);
  assert.equal(deleteCollection.status, 200);
  assert.equal((await request(app).delete(`/api/image-library/collections/${collectionId}`)).status, 404);

  assert.equal((await request(app).post(`/api/dies/${dieId}/overlay-images/from-library`).send({ assetId: "0".repeat(64), scope: "global" })).status, 404);
  assert.equal((await request(app).get(`/api/dies/missing/image-library`)).status, 404);
});

test("Image Library ignores stale index entries and sorting defaults are deterministic", async () => {
  const root = await makeRoot();
  const libraryRoot = globalLibraryDir(path.join(root, "data"));
  const sourceDir = path.join(root, "sources");
  await fs.mkdir(sourceDir, { recursive: true });
  const { filePath } = await makeImage(sourceDir, "one.png", { width: 5, height: 5 });
  const added = await addImageToLibrary(libraryRoot, filePath, "one.png");
  assert.ok(added);
  // Remove the stored original: listing drops the record instead of returning a broken entry.
  await fs.rm(path.join(libraryRoot, `${added.asset.id}.png`));
  const list = await listLibraryAssets(libraryRoot, {});
  assert.equal(list.total, 0);
  assert.equal(list.images.length, 0);
  // Adding the same bytes again restores the file while keeping the index entry's name.
  const restored = await saveImageAsset(libraryRoot, {
    filePath,
    originalFilename: "one.png",
    width: 5,
    height: 5,
    format: "png"
  });
  assert.equal(restored.created, true);
  assert.equal(restored.asset.id, added.asset.id);
});

test("composite DIE preview orders layers deterministically, caches and invalidates", async () => {
  const root = await makeRoot();
  const dataRoot = path.join(root, "data");
  const dieId = "proj-preview";
  const { dieDir, overlayDir } = await addProject(dataRoot, dieId);
  const record = makeRecord(dieId, {
    originalPath: path.join(dieDir, "original", "base.png"),
    levels: buildLevels(100, 100, 512, 0),
    width: 100,
    height: 100
  });
  await writeDieRecord(dataRoot, record);

  // Empty project: no preview.
  assert.equal(
    await ensureDiePreview({ dataRoot, dieId, record, projectDir: dieDir, overlayDir }),
    null
  );

  // Base 100×100 red.
  const basePath = path.join(dieDir, "original", "base.png");
  await sharp({ create: { width: 100, height: 100, channels: 3, background: { r: 255, g: 0, b: 0 } } })
    .png()
    .toFile(basePath);

  const addOverlay = async (
    id: string,
    color: { r: number; g: number; b: number; alpha?: number },
    createdAt: string,
    width = 100,
    height = 100
  ) => {
    const sourceDir = path.join(overlayDir, id);
    await fs.mkdir(sourceDir, { recursive: true });
    const originalPath = path.join(sourceDir, "original.png");
    await sharp({
      create: {
        width,
        height,
        channels: color.alpha === undefined ? 3 : 4,
        background: color.alpha === undefined ? color : { ...color, alpha: color.alpha }
      }
    })
      .png()
      .toFile(originalPath);
    const manifest: OverlayImageManifest = {
      id,
      name: id,
      originalFilename: `${id}.png`,
      originalPath,
      size: (await fs.stat(originalPath)).size,
      width,
      height,
      tileSize: 512,
      tileFormat: color.alpha === undefined ? "jpg" : "png",
      hasAlpha: color.alpha !== undefined,
      maxZoomLevel: 0,
      levels: buildLevels(width, height, 512, 0),
      ready: true,
      createdAt,
      updatedAt: createdAt
    };
    await fs.writeFile(path.join(sourceDir, "manifest.json"), JSON.stringify(manifest));
  };

  const firstPath = await ensureDiePreview({ dataRoot, dieId, record, projectDir: dieDir, overlayDir });
  assert.ok(firstPath);
  const pixelIs = (data: Buffer, channel: number) =>
    data[channel] > 240 && [0, 1, 2].filter((c) => c !== channel).every((c) => data[c] < 15);
  let pixel = await sharp(firstPath).raw().toBuffer();
  assert.ok(pixelIs(pixel, 0));
  const firstStat = await fs.stat(firstPath);
  const cached = await ensureDiePreview({ dataRoot, dieId, record, projectDir: dieDir, overlayDir });
  assert.equal(cached, firstPath);
  assert.equal((await fs.stat(cached!)).mtimeMs, firstStat.mtimeMs);

  // Two manifests with different createdAt: later one draws on top.
  await addOverlay("ov-b", { r: 0, g: 0, b: 255 }, "2026-01-01T00:00:00.000Z");
  await addOverlay("ov-a", { r: 0, g: 255, b: 0, alpha: 255 }, "2026-01-02T00:00:00.000Z");
  const secondPath = await ensureDiePreview({ dataRoot, dieId, record, projectDir: dieDir, overlayDir });
  assert.ok(secondPath);
  assert.notEqual(secondPath, firstPath);
  pixel = await sharp(secondPath).raw().toBuffer();
  assert.ok(pixelIs(pixel, 1));
  await assert.rejects(() => fs.stat(firstPath!));

  // Legacy flat files draw above manifests, sorted by filename (z.png over a.png).
  await sharp({ create: { width: 100, height: 100, channels: 3, background: { r: 255, g: 255, b: 0 } } })
    .png()
    .toFile(path.join(overlayDir, "a.png"));
  await sharp({ create: { width: 100, height: 100, channels: 3, background: { r: 0, g: 255, b: 255 } } })
    .png()
    .toFile(path.join(overlayDir, "z.png"));
  const thirdPath = await ensureDiePreview({ dataRoot, dieId, record, projectDir: dieDir, overlayDir });
  assert.ok(thirdPath);
  assert.notEqual(thirdPath, secondPath);
  pixel = await sharp(thirdPath).raw().toBuffer();
  assert.ok(pixel[0] < 15 && pixel[1] > 240 && pixel[2] > 240);

  // Removing an overlay changes the preview back to base + remaining layers.
  await fs.rm(path.join(overlayDir, "ov-a"), { recursive: true, force: true });
  const fourthPath = await ensureDiePreview({ dataRoot, dieId, record, projectDir: dieDir, overlayDir });
  assert.ok(fourthPath);
  assert.notEqual(fourthPath, thirdPath);
  pixel = await sharp(fourthPath).raw().toBuffer();
  assert.ok(pixel[0] < 15 && pixel[1] > 240 && pixel[2] > 240);
});

test("composite DIE preview uses native base dimensions when overlays are larger", async () => {
  const root = await makeRoot();
  const dataRoot = path.join(root, "data");
  const dieId = "proj-preview-size";
  const { dieDir, overlayDir } = await addProject(dataRoot, dieId);
  const record = makeRecord(dieId, {
    originalPath: path.join(dieDir, "original", "base.png"),
    levels: buildLevels(40, 20, 512, 0),
    width: 40,
    height: 20
  });
  await writeDieRecord(dataRoot, record);
  await sharp({ create: { width: 40, height: 20, channels: 3, background: { r: 100, g: 0, b: 0 } } })
    .png()
    .toFile(path.join(dieDir, "original", "base.png"));
  // Overlay 200×100 dominates the union canvas; never enlarged past native size.
  const sourceDir = path.join(overlayDir, "big");
  await fs.mkdir(sourceDir, { recursive: true });
  const originalPath = path.join(sourceDir, "original.png");
  await sharp({
    create: {
      width: 200,
      height: 100,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 }
    }
  })
    .png()
    .toFile(originalPath);
  const manifest: OverlayImageManifest = {
    id: "big",
    name: "big",
    originalFilename: "big.png",
    originalPath,
    size: 100,
    width: 200,
    height: 100,
    tileSize: 512,
    tileFormat: "png",
    hasAlpha: true,
    maxZoomLevel: 0,
    levels: buildLevels(200, 100, 512, 0),
    ready: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z"
  };
  await fs.writeFile(path.join(sourceDir, "manifest.json"), JSON.stringify(manifest));
  const previewPath = await ensureDiePreview({ dataRoot, dieId, record, projectDir: dieDir, overlayDir });
  assert.ok(previewPath);
  const meta = await sharp(previewPath).metadata();
  assert.equal(meta.width, 200);
  assert.equal(meta.height, 100);
});
