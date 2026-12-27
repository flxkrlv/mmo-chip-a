/**
 * registration-e2e-seed.ts – Gate 7 Playwright fixture seeder.
 *
 * Resets an isolated data root, creates the `registration-e2e` managed project
 * and seeds its project image library with the synthetic affine fixture pair
 * plus two overlapping crops used by the Photo Stitch regression scenario.
 *
 * The data root is deliberately wiped, so it is guarded to require the
 * `mmo-chip-registration-e2e` marker in the resolved path.
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { addImageToLibrary, projectLibraryDirForDir } from "../backend/src/imageLibrary.js";
import { buildLevels } from "../backend/src/dieImport/importer.js";
import { ensureDataStore, writeDieRecord } from "../backend/src/store.js";
import type { DieRecord } from "../backend/src/types.js";

const REPO_ROOT = process.cwd();
const FIXTURE_DIR = path.join(REPO_ROOT, "dist", "registration-fixtures");
const DIE_ID = "registration-e2e";

function resolveDataRoot(): string {
  const raw =
    process.env.REGISTRATION_E2E_DATA_ROOT ??
    process.env.CHIPTOOL_DATA_ROOT ??
    path.join(os.tmpdir(), "mmo-chip-registration-e2e-data");
  const resolved = path.resolve(raw);
  if (!resolved.toLowerCase().includes("mmo-chip-registration-e2e")) {
    throw new Error(
      `Refusing to wipe data root "${resolved}": path must contain "mmo-chip-registration-e2e".`
    );
  }
  return resolved;
}

async function main(): Promise<void> {
  const dataRoot = resolveDataRoot();
  await fs.rm(dataRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  await ensureDataStore(dataRoot);

  const dieDir = path.join(dataRoot, "dies", DIE_ID);
  const originalDir = path.join(dieDir, "original");
  await fs.mkdir(originalDir, { recursive: true });
  await fs.mkdir(path.join(dataRoot, "overlay-images", DIE_ID), { recursive: true });

  const referenceFixture = path.join(FIXTURE_DIR, "affine-reference.png");
  const movingFixture = path.join(FIXTURE_DIR, "affine-moving.png");
  const baseOriginal = path.join(originalDir, "base.png");
  await fs.copyFile(referenceFixture, baseOriginal);

  const now = new Date().toISOString();
  const record: DieRecord = {
    id: DIE_ID,
    name: "Registration E2E",
    originalFilename: "base.png",
    originalPath: baseOriginal,
    width: 320,
    height: 240,
    tileSize: 512,
    tileFormat: "jpg",
    maxZoomLevel: 0,
    levels: buildLevels(320, 240, 512, 0),
    createdAt: now,
    updatedAt: now
  };
  await writeDieRecord(dataRoot, record);

  const libraryRoot = projectLibraryDirForDir(dieDir);
  const seedTmp = path.join(dataRoot, "tmp", "registration-e2e-seed");
  await fs.mkdir(seedTmp, { recursive: true });

  const leftCrop = path.join(seedTmp, "stitch-left.png");
  const rightCrop = path.join(seedTmp, "stitch-right.png");
  await sharp(referenceFixture)
    .extract({ left: 10, top: 16, width: 220, height: 200 })
    .png()
    .toFile(leftCrop);
  await sharp(referenceFixture)
    .extract({ left: 70, top: 16, width: 220, height: 200 })
    .png()
    .toFile(rightCrop);

  const entries: Array<{ filePath: string; filename: string; name: string }> = [
    { filePath: referenceFixture, filename: "affine-reference.png", name: "Affine Reference" },
    { filePath: movingFixture, filename: "affine-moving.png", name: "Affine Moving" },
    { filePath: leftCrop, filename: "stitch-left.png", name: "Stitch Left" },
    { filePath: rightCrop, filename: "stitch-right.png", name: "Stitch Right" }
  ];

  for (const entry of entries) {
    const result = await addImageToLibrary(libraryRoot, entry.filePath, entry.filename, {
      name: entry.name
    });
    if (!result) throw new Error(`Failed to seed library asset "${entry.name}"`);
  }

  console.log(
    `Seeded registration E2E data at ${dataRoot} (die "${DIE_ID}", ${entries.length} assets)`
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
