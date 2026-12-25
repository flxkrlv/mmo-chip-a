import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { afterEach } from "node:test";
import sharp from "sharp";
import type { ImageLibraryAsset } from "shared/imageLibrary";
import {
  LIBRARY_TILE_SIZE,
  createLibraryTileManifest,
  ensureLibraryTile,
  hasPendingLibraryTileWork,
  invalidateLibraryTiles,
  libraryTilesDir
} from "./imageLibraryTiles.js";

const tempRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true }))
  );
});

async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "chip-library-tiles-"));
  tempRoots.push(root);
  return root;
}

function makeAsset(id: string, width: number, height: number): ImageLibraryAsset {
  return {
    id,
    name: "test.png",
    originalFilename: "test.png",
    format: "png",
    width,
    height,
    size: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    collections: ["all"]
  };
}

test("tile manifest derives pyramid levels from asset dimensions", () => {
  const manifest = createLibraryTileManifest(makeAsset("a".repeat(64), 12201, 5896));
  assert.equal(manifest.tileSize, LIBRARY_TILE_SIZE);
  assert.equal(manifest.tileFormat, "png");
  assert.equal(manifest.width, 12201);
  assert.equal(manifest.height, 5896);
  // ceil(log2(12201 / 512)) = 5: full-res tile grid is z=5.
  assert.equal(manifest.maxZoomLevel, 5);
  assert.equal(manifest.levels.length, 6);
  assert.equal(manifest.levels[manifest.levels.length - 1].scale, 1);
  assert.equal(manifest.levels[manifest.levels.length - 1].columns, Math.ceil(12201 / 512));
  assert.equal(manifest.levels[manifest.levels.length - 1].rows, Math.ceil(5896 / 512));
  for (let index = 0; index < manifest.levels.length; index += 1) {
    const level = manifest.levels[index];
    assert.equal(level.z, index);
    // `scale` is the downsample factor from the original (coarsest z=0).
    assert.equal(level.scale, 2 ** (manifest.maxZoomLevel - index));
    assert.equal(level.width, Math.ceil(12201 / level.scale));
    assert.equal(level.height, Math.ceil(5896 / level.scale));
    assert.equal(level.columns, Math.ceil(level.width / 512));
    assert.equal(level.rows, Math.ceil(level.height / 512));
  }
  const small = createLibraryTileManifest(makeAsset("b".repeat(64), 320, 200));
  assert.equal(small.maxZoomLevel, 0);
  assert.equal(small.levels.length, 1);
  assert.equal(small.levels[0].scale, 1);
});

test("ensureLibraryTile builds a pyramid, caches PNG tiles on disk, and invalidates", async () => {
  const root = await makeRoot();
  const id = "c".repeat(64);
  const sourcePath = path.join(root, "source.png");
  const width = 1200;
  const height = 800;
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 3;
      raw[i] = (x * 3) % 256;
      raw[i + 1] = (y * 5) % 256;
      raw[i + 2] = ((x ^ y) * 7) % 256;
    }
  }
  await sharp(raw, { raw: { width, height, channels: 3 } }).png().toFile(sourcePath);
  const resolved = { asset: makeAsset(id, width, height), filePath: sourcePath, format: "png" as const };
  const manifest = createLibraryTileManifest(resolved.asset);

  const top = await ensureLibraryTile({ root, resolved, z: manifest.maxZoomLevel, x: 0, y: 0 });
  assert.equal(top.cache, "generated");
  assert.ok(top.generationMs >= 0);
  assert.ok(top.queueMs >= 0);
  assert.equal(top.tilePath, path.join(libraryTilesDir(root, id), String(manifest.maxZoomLevel), "0_0.png"));
  const meta = await sharp(top.tilePath).metadata();
  assert.equal(meta.format, "png");
  assert.equal(meta.width, 512);
  assert.equal(meta.height, 512);
  assert.ok(await fs.stat(path.join(libraryTilesDir(root, id), "pyramid.tif")).then((s) => s.size > 0));
  assert.equal(hasPendingLibraryTileWork(root, id), false);

  const second = await ensureLibraryTile({ root, resolved, z: manifest.maxZoomLevel, x: 0, y: 0 });
  assert.equal(second.cache, "disk");
  assert.equal(second.tilePath, top.tilePath);

  // Edge tile is clipped to the remaining image bounds.
  const edgeX = manifest.levels[manifest.maxZoomLevel].columns - 1;
  const edgeY = manifest.levels[manifest.maxZoomLevel].rows - 1;
  const edge = await ensureLibraryTile({ root, resolved, z: manifest.maxZoomLevel, x: edgeX, y: edgeY });
  const edgeMeta = await sharp(edge.tilePath).metadata();
  assert.equal(edgeMeta.width, width - edgeX * 512);
  assert.equal(edgeMeta.height, height - edgeY * 512);

  await assert.rejects(
    () => ensureLibraryTile({ root, resolved, z: 99, x: 0, y: 0 }),
    /Tile coordinates out of range/
  );
  await assert.rejects(
    () => ensureLibraryTile({ root, resolved, z: 0, x: -1, y: 0 }),
    /Tile coordinates out of range/
  );

  await invalidateLibraryTiles(root, id);
  await assert.rejects(() => fs.stat(libraryTilesDir(root, id)));
  const rebuilt = await ensureLibraryTile({ root, resolved, z: 0, x: 0, y: 0 });
  assert.equal(rebuilt.cache, "generated");
  assert.ok(await fs.stat(rebuilt.tilePath).then((s) => s.size > 0));
});
