import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { afterEach } from "node:test";
import sharp from "sharp";
import { buildLevels } from "../dieImport/importer.js";
import { renderDieCrop } from "./tiles.js";
import type { DieRecord } from "../types.js";

sharp.cache({ memory: 256, files: 0, items: 200 });

const tempRoots: string[] = [];

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  ));
});

async function createDie(): Promise<{ dataRoot: string; dieId: string; record: DieRecord }> {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), "chip-tiles-cache-"));
  tempRoots.push(dataRoot);
  const dieId = "tile-cache-die";
  const projectDir = path.join(dataRoot, "dies", dieId);
  await fs.mkdir(path.join(projectDir, "original"), { recursive: true });
  await sharp({
    create: { width: 64, height: 64, channels: 3, background: { r: 40, g: 80, b: 120 } }
  })
    .png()
    .toFile(path.join(projectDir, "original", "die.png"));
  const now = new Date().toISOString();
  const record: DieRecord = {
    id: dieId,
    name: "Tile cache die",
    originalFilename: "die.png",
    originalPath: path.join(projectDir, "original", "die.png"),
    width: 64,
    height: 64,
    tileSize: 32,
    tileFormat: "png",
    maxZoomLevel: 0,
    levels: buildLevels(64, 64, 32, 0),
    createdAt: now,
    updatedAt: now
  };
  return { dataRoot, dieId, record };
}

test("overlay crop cache uses a short stable hash prefix and keeps sources apart", async () => {
  const { dataRoot, dieId, record } = await createDie();
  const longA = `overlay-source-shared-prefix-${"a".repeat(120)}`;
  const longB = `overlay-source-shared-prefix-${"b".repeat(120)}`;
  const rect = { left: 0, top: 0, width: 32, height: 32 };

  const a1 = await renderDieCrop({ dataRoot, dieId, record, key: "cell-1", rect, overlaySourceId: longA });
  const a2 = await renderDieCrop({ dataRoot, dieId, record, key: "cell-1", rect, overlaySourceId: longA });
  const b = await renderDieCrop({ dataRoot, dieId, record, key: "cell-1", rect, overlaySourceId: longB });
  const base = await renderDieCrop({ dataRoot, dieId, record, key: "cell-1", rect });

  // Deterministic for one source id.
  assert.equal(a1.path, a2.path);
  // Different source ids with the same 12-char encoded prefix never collide.
  assert.notEqual(a1.path, b.path);
  // The id is hashed, not echoed into the cache filename.
  assert.equal(path.basename(a1.path).includes(longA), false);
  assert.match(path.basename(a1.path), /^ov-[0-9a-f]{12}-cell-1-/);
  assert.ok(path.basename(a1.path).length < 120);
  // Base crops keep their historical naming.
  assert.equal(path.basename(base.path).startsWith("base-cell-1-"), true);
});
