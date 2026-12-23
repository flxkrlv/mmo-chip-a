import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { afterEach } from "node:test";
import sharp from "sharp";
import { buildLevels } from "../dieImport/importer.js";
import {
  getOverlayTileProgress,
  preGenerateFullPyramid,
  type OverlayImageManifest
} from "./overlayImages.js";

sharp.cache({ memory: 256, files: 0, items: 200 });

const tempRoots: string[] = [];

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  ));
});

async function createRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "chip-overlay-prebuild-"));
  tempRoots.push(root);
  return root;
}

test("one-pass full pyramid prebuild works past the Win32 path limit", async () => {
  const root = await createRoot();
  // The destination tiles live deeper than CreateFile's non-long-path limit.
  // libvips cannot write there, so prebuild must stage the DZ tree in a short
  // temporary directory and move finished tiles back with Node's fs.
  const dataRoot = path.join(root, "d".repeat(220));
  const dieId = "probeDie";
  const id = "probeSrc";
  const sourceDir = path.join(dataRoot, "overlay-images", dieId, id);
  await fs.mkdir(sourceDir, { recursive: true });

  const width = 3000;
  const height = 2000;
  const tileSize = 512;
  const maxZoomLevel = 3;
  // Keep the sharp source short; only the generated tile path is long.
  const originalPath = path.join(root, "original.png");
  await sharp({ create: { width, height, channels: 3, background: "#ff0000" } })
    .png()
    .toFile(originalPath);

  const manifest: OverlayImageManifest = {
    id,
    name: "probe",
    originalFilename: "original.png",
    originalPath,
    size: (await fs.stat(originalPath)).size,
    width,
    height,
    tileSize,
    tileFormat: "png",
    hasAlpha: false,
    maxZoomLevel,
    levels: buildLevels(width, height, tileSize, maxZoomLevel),
    ready: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  await fs.writeFile(path.join(sourceDir, "manifest.json"), JSON.stringify(manifest));

  assert.ok(path.join(sourceDir, "tiles", "3", "0_0.png").length > 260);
  await preGenerateFullPyramid({ dataRoot, dieId, manifest });

  const entries = await fs.readdir(path.join(sourceDir, "tiles"), { recursive: true });
  const tiles = entries.filter((entry) => String(entry).endsWith(".png"));
  assert.ok(tiles.length > 0, "expected the prebuild to merge generated tiles into the cache");
});

test("empty tile files do not count as progress or completion", async () => {
  const root = await createRoot();
  const dataRoot = path.join(root, "data");
  const dieId = "emptyTileProbe";
  const id = "emptyTileSource";
  const sourceDir = path.join(dataRoot, "overlay-images", dieId, id);
  const levels = buildLevels(1024, 1024, 512, 1);
  await fs.mkdir(path.join(sourceDir, "tiles", "0"), { recursive: true });
  await fs.writeFile(path.join(sourceDir, "tiles", "0", "0_0.png"), "");
  // Non-contract filenames are not servable and must not be counted either.
  await fs.writeFile(path.join(sourceDir, "tiles", "0", "stray.png"), "not a tile");
  const manifest: OverlayImageManifest = {
    id,
    name: "empty tiles",
    originalFilename: "empty.png",
    originalPath: path.join(root, "empty.png"),
    size: 1,
    width: 1024,
    height: 1024,
    tileSize: 512,
    tileFormat: "png",
    hasAlpha: false,
    maxZoomLevel: 1,
    levels,
    ready: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  await fs.writeFile(path.join(sourceDir, "manifest.json"), JSON.stringify(manifest));

  const progress = await getOverlayTileProgress(dataRoot, dieId);
  const expectedTotal = levels.reduce((sum, level) => sum + level.columns * level.rows, 0);
  assert.equal(progress.totalTiles, expectedTotal);
  assert.equal(progress.completedTiles, 0);
  assert.equal(progress.percentage, 0);
  assert.notEqual(progress.sources[0]?.status, "completed");
});

test("prebuild replaces a zero-byte tile in the live cache", async () => {
  const root = await createRoot();
  const dataRoot = path.join(root, "data");
  const dieId = "zeroTileProbe";
  const id = "zeroTileSource";
  const sourceDir = path.join(dataRoot, "overlay-images", dieId, id);
  const width = 1024;
  const height = 1024;
  const tileSize = 512;
  const maxZoomLevel = 1;
  const originalPath = path.join(root, "original.png");
  await sharp({ create: { width, height, channels: 3, background: "#00ff00" } })
    .png()
    .toFile(originalPath);
  await fs.mkdir(path.join(sourceDir, "tiles", "0"), { recursive: true });
  await fs.writeFile(path.join(sourceDir, "tiles", "0", "0_0.png"), "");

  const manifest: OverlayImageManifest = {
    id,
    name: "zero tile",
    originalFilename: "original.png",
    originalPath,
    size: (await fs.stat(originalPath)).size,
    width,
    height,
    tileSize,
    tileFormat: "png",
    hasAlpha: false,
    maxZoomLevel,
    levels: buildLevels(width, height, tileSize, maxZoomLevel),
    ready: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  await fs.writeFile(path.join(sourceDir, "manifest.json"), JSON.stringify(manifest));

  await preGenerateFullPyramid({ dataRoot, dieId, manifest });
  const zeroTile = path.join(sourceDir, "tiles", "0", "0_0.png");
  assert.ok((await fs.stat(zeroTile)).size > 0, "zero-byte tile must be replaced");
  const progress = await getOverlayTileProgress(dataRoot, dieId);
  assert.equal(progress.sources[0]?.status, "completed");
});
