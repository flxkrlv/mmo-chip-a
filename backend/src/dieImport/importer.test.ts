import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { afterEach } from "node:test";
import sharp from "sharp";
import { decodeQoi, encodeQoi } from "shared/qoi";
import { buildLevels, ensureTileForRecord, importDieShot } from "./importer.js";
import { detectSourceLevels } from "./tiffPyramid.js";
import type { DieRecord } from "../types.js";

// Match backend/src/index.ts: never cache open input files, or a pyramidal
// TIFF read through a stored level stays locked (EBUSY on cleanup) on Windows.
sharp.cache({ memory: 256, files: 0, items: 200 });

const tempRoots: string[] = [];

afterEach(async () => {
  // Windows can hold a lock on freshly-written TIFFs for a moment (AV /
  // indexer); retry the cleanup before giving up.
  await Promise.all(tempRoots.splice(0).map(async (root) => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await fs.rm(root, { recursive: true, force: true });
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EBUSY" || attempt === 4) throw error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }));
});

async function createRoot(prefix: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempRoots.push(root);
  return root;
}

test("builds a complete zoom pyramid", () => {
  const levels = buildLevels(4096, 2048, 512, 3);
  assert.deepEqual(levels, [
    { z: 0, width: 512, height: 256, columns: 1, rows: 1, scale: 8 },
    { z: 1, width: 1024, height: 512, columns: 2, rows: 1, scale: 4 },
    { z: 2, width: 2048, height: 1024, columns: 4, rows: 2, scale: 2 },
    { z: 3, width: 4096, height: 2048, columns: 8, rows: 4, scale: 1 }
  ]);
});

// A folder project's original lives in the project folder; the absolute
// `originalPath` in metadata can go stale after a move/rename/copy. Tile
// generation must use the folder copy, or the base image disappears.
test("ensureTileForRecord uses the project-folder original over a stale originalPath", async () => {
  const projectDir = await createRoot("chip-tile-proj-");
  await fs.mkdir(path.join(projectDir, "original"), { recursive: true });
  await sharp({
    create: { width: 64, height: 64, channels: 3, background: { r: 1, g: 2, b: 3 } }
  })
    .png()
    .toFile(path.join(projectDir, "original", "die.png"));

  const now = new Date().toISOString();
  const record: DieRecord = {
    id: "folder-stale",
    name: "Stale",
    originalFilename: "die.png",
    originalPath: path.join("Z:", "does-not-exist", "original", "die.png"),
    width: 64,
    height: 64,
    tileSize: 32,
    tileFormat: "png",
    maxZoomLevel: 0,
    levels: [{ z: 0, width: 64, height: 64, columns: 2, rows: 2, scale: 1 }],
    createdAt: now,
    updatedAt: now,
    location: "folder",
    folderPath: projectDir
  };

  const tilePath = await ensureTileForRecord({
    dataRoot: projectDir,
    record,
    z: 0,
    x: 0,
    y: 0,
    projectDir
  });

  await fs.access(tilePath);
  // The tile extension follows the record's declared tile format.
  assert.equal(tilePath, path.join(projectDir, "tiles", "0", "0_0.png"));
  const stat = await fs.stat(tilePath);
  assert.ok(stat.size > 0, "tile must be generated from the folder copy");
});

// Upstream 40da967 adapted: PNG/JPEG originals are converted to a lossless
// tiled pyramidal TIFF at import so lazy tiles read stored levels.
test("importDieShot converts a JPEG original to a tiled pyramidal TIFF", async () => {
  const root = await createRoot("chip-import-conv-");
  const upload = path.join(root, "shot.jpg");
  await sharp({
    create: { width: 900, height: 600, channels: 3, background: { r: 2, g: 4, b: 8 } }
  }).jpeg().toFile(upload);

  const record = await importDieShot({
    dataRoot: root,
    filePath: upload,
    originalFilename: "shot.jpg",
    mimeType: "image/jpeg",
    tileSize: 512,
    limitInputPixels: false,
    tileConcurrency: 2
  });

  assert.equal(record.originalPath, path.join(root, "dies", record.id, "original", "shot.tif"));
  await fs.access(record.originalPath);
  const levels = await detectSourceLevels(record.originalPath);
  assert.ok(levels.length > 1, "stored TIFF must be pyramidal");

  // A tile is cut from the stored levels (tile + its coarse level exist).
  const tilePath = await ensureTileForRecord({
    dataRoot: root,
    record,
    z: 0,
    x: 0,
    y: 0
  });
  await fs.access(tilePath);

  // --keep-original equivalence: no conversion stores the file as-is.
  const raw = path.join(root, "raw.png");
  await sharp({
    create: { width: 100, height: 100, channels: 3, background: { r: 1, g: 2, b: 3 } }
  }).png().toFile(raw);
  const kept = await importDieShot({
    dataRoot: root,
    filePath: raw,
    originalFilename: "raw.png",
    mimeType: "image/png",
    tileSize: 512,
    limitInputPixels: false,
    tileConcurrency: 2,
    tiledOriginal: false
  });
  assert.ok(kept.originalPath.endsWith(".png"));
});

function make24BitBmp(width: number, height: number, r: number, g: number, b: number): Buffer {
  const rowSize = Math.ceil((width * 24) / 32) * 4;
  const dataOffset = 54;
  const file = Buffer.alloc(dataOffset + rowSize * height);
  file.write("BM", 0, "ascii");
  file.writeUInt32LE(file.length, 2);
  file.writeUInt32LE(dataOffset, 10);
  file.writeUInt32LE(40, 14);
  file.writeInt32LE(width, 18);
  file.writeInt32LE(height, 22);
  file.writeUInt16LE(1, 26);
  file.writeUInt16LE(24, 28);
  for (let y = 0; y < height; y += 1) {
    const rowStart = dataOffset + y * rowSize;
    for (let x = 0; x < width; x += 1) {
      const offset = rowStart + x * 3;
      file[offset] = b;
      file[offset + 1] = g;
      file[offset + 2] = r;
    }
  }
  return file;
}

test("importDieShot converts a BMP original to a tiled pyramidal TIFF", async () => {
  const root = await createRoot("chip-import-bmp-");
  const upload = path.join(root, "shot.bmp");
  await fs.writeFile(upload, make24BitBmp(900, 600, 2, 4, 8));

  const record = await importDieShot({
    dataRoot: root,
    filePath: upload,
    originalFilename: "shot.bmp",
    mimeType: "image/bmp",
    tileSize: 512,
    limitInputPixels: false,
    tileConcurrency: 2
  });

  assert.equal(record.width, 900);
  assert.equal(record.height, 600);
  assert.equal(record.originalPath, path.join(root, "dies", record.id, "original", "shot.tif"));
  await fs.access(record.originalPath);
  const levels = await detectSourceLevels(record.originalPath);
  assert.ok(levels.length > 1, "stored TIFF must be pyramidal");
  const originalStats = await sharp(record.originalPath).stats();
  assert.deepEqual(
    originalStats.channels.slice(0, 3).map((channel) => Math.round(channel.mean)),
    [2, 4, 8]
  );

  const tilePath = await ensureTileForRecord({ dataRoot: root, record, z: 0, x: 0, y: 0 });
  const tileMeta = await sharp(tilePath).metadata();
  assert.deepEqual([tileMeta.width, tileMeta.height], [450, 300]);

  // --keep-original still stores a sharp-readable decoded PNG, never raw BMP.
  const keptUpload = path.join(root, "kept.bmp");
  await fs.writeFile(keptUpload, make24BitBmp(32, 24, 11, 22, 33));
  const kept = await importDieShot({
    dataRoot: root,
    filePath: keptUpload,
    originalFilename: "kept.bmp",
    mimeType: "image/bmp",
    tileSize: 512,
    limitInputPixels: false,
    tileConcurrency: 2,
    tiledOriginal: false
  });
  assert.ok(kept.originalPath.endsWith("kept.png"));
  const keptMeta = await sharp(kept.originalPath).metadata();
  assert.deepEqual([keptMeta.width, keptMeta.height, keptMeta.format], [32, 24, "png"]);
});

// QOI sources decode through shared/qoi and are stored as a pyramidal TIFF
// (sharp cannot read QOI), while the base pyramid is cut into QOI tiles.
test("importDieShot converts a QOI original to a TIFF and emits QOI tiles", async () => {
  const root = await createRoot("chip-import-qoi-");
  const width = 900;
  const height = 600;
  const pixels = Buffer.alloc(width * height * 3);
  for (let i = 0; i < pixels.length; i += 3) {
    pixels[i] = 2;
    pixels[i + 1] = 4;
    pixels[i + 2] = 8;
  }
  const upload = path.join(root, "shot.qoi");
  await fs.writeFile(upload, Buffer.from(encodeQoi(pixels, width, height, 3)));

  const record = await importDieShot({
    dataRoot: root,
    filePath: upload,
    originalFilename: "shot.qoi",
    mimeType: "image/qoi",
    tileSize: 512,
    limitInputPixels: false,
    tileConcurrency: 2
  });
  assert.equal(record.tileFormat, "qoi");
  assert.equal(record.originalPath, path.join(root, "dies", record.id, "original", "shot.tif"));
  await fs.access(record.originalPath);
  const levels = await detectSourceLevels(record.originalPath);
  assert.ok(levels.length > 1, "stored TIFF must be pyramidal");

  // Level 0 of a 900×600 image is 450×300; the tile must decode losslessly.
  const tilePath = await ensureTileForRecord({ dataRoot: root, record, z: 0, x: 0, y: 0 });
  assert.ok(tilePath.endsWith(".qoi"));
  const tile = decodeQoi(await fs.readFile(tilePath));
  assert.equal(tile.width, 450);
  assert.equal(tile.height, 300);
  assert.deepEqual([...tile.data.slice(0, 4)], [2, 4, 8, 255]);

  // A sharp-readable source can also request a QOI tile pyramid.
  const png = path.join(root, "alt.png");
  await sharp({
    create: { width: 100, height: 100, channels: 3, background: { r: 1, g: 2, b: 3 } }
  }).png().toFile(png);
  const qoiRecord = await importDieShot({
    dataRoot: root,
    filePath: png,
    originalFilename: "alt.png",
    mimeType: "image/png",
    tileSize: 512,
    limitInputPixels: false,
    tileConcurrency: 2,
    tileFormat: "qoi"
  });
  assert.equal(qoiRecord.tileFormat, "qoi");
  assert.ok(qoiRecord.originalPath.endsWith(".tif"));
});

// Unicode project names must survive into the stored original filename instead
// of collapsing to a generic "die-shot".
test("importDieShot keeps Unicode project names in the stored original", async () => {
  const root = await createRoot("chip-import-unicode-");
  const upload = path.join(root, "source.png");
  await sharp({
    create: { width: 64, height: 64, channels: 3, background: { r: 5, g: 6, b: 7 } }
  }).png().toFile(upload);

  const record = await importDieShot({
    dataRoot: root,
    filePath: upload,
    originalFilename: "Кристалл μ-Чип 日本語.png",
    mimeType: "image/png",
    tileSize: 512,
    limitInputPixels: false,
    tileConcurrency: 2
  });

  assert.equal(
    record.originalPath,
    path.join(root, "dies", record.id, "original", "кристалл-μ-чип-日本語.tif")
  );
  await fs.access(record.originalPath);
});
