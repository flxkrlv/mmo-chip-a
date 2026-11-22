/**
 * Build a QOI demo project from the lm2937 base die shot and the sirtl overlay:
 *
 *   1. Convert both PNGs to QOI in `testdata/qoi/` (cached; delete to rebuild).
 *   2. Import the base `.qoi` — the backend decodes it once into a lossless
 *      pyramidal TIFF original and the tile pyramid is encoded as QOI tiles.
 *   3. Upload the overlay `.qoi` as an overlay source with QOI tiles.
 *
 * Usage:
 *   npx tsx backend/scripts/make-qoi-project.ts [--data-root <dir>] [--prebuild]
 *
 * --data-root  Data store to create the project in (default: the app's root —
 *              CHIPTOOL_DATA_ROOT, desktop portable-data, or repo data/).
 * --prebuild   Also pre-render the complete base+overlay pyramids (minutes for
 *              a 6929×8288 image; otherwise tiles are generated lazily on view).
 */
import path from "node:path";
import { promises as fs } from "node:fs";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { encodeQoi } from "shared/qoi";
import { config } from "../src/config.js";
import { ensureDataStore } from "../src/store.js";
import { importDieShot, ensureTileForRecord } from "../src/dieImport/importer.js";
import { importOverlayImage, preGenerateFullPyramid } from "../src/api/overlayImages.js";
import { createTileScheduler } from "../src/tileScheduler.js";

// Never cache open input files — a pyramidal TIFF read through a stored level
// stays locked on Windows until the process exits (see backend/src/index.ts).
sharp.cache({ memory: 256, files: 0, items: 200 });

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function parseArgs(argv: string[]) {
  const options = { dataRoot: "", prebuild: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--data-root") options.dataRoot = path.resolve(argv[++i] ?? "");
    else if (arg === "--prebuild") options.prebuild = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
  }
  return options;
}

/** Convert a sharp-readable image to QOI (RGBA when it carries alpha). */
async function convertToQoi(sourcePath: string, destPath: string): Promise<void> {
  const started = Date.now();
  const metadata = await sharp(sourcePath, { limitInputPixels: false }).metadata();
  if (!metadata.width || !metadata.height) throw new Error(`Cannot read ${sourcePath}`);
  const hasAlpha = Boolean(metadata.hasAlpha);
  const prepared = hasAlpha
    ? sharp(sourcePath, { limitInputPixels: false }).ensureAlpha()
    : sharp(sourcePath, { limitInputPixels: false }).removeAlpha();
  const { data, info } = await prepared
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  const channels = info.channels === 4 ? 4 : 3;
  const encoded = encodeQoi(data, info.width, info.height, channels);
  await fs.mkdir(path.dirname(destPath), { recursive: true });
  await fs.writeFile(destPath, Buffer.from(encoded));
  const sourceMb = ((await fs.stat(sourcePath)).size / 1e6).toFixed(0);
  console.log(
    `qoi ${path.basename(sourcePath)} -> ${path.basename(destPath)} ` +
    `(${sourceMb} MB -> ${(encoded.length / 1e6).toFixed(0)} MB, ${((Date.now() - started) / 1000).toFixed(1)}s)`
  );
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log("Usage: npx tsx backend/scripts/make-qoi-project.ts [--data-root <dir>] [--prebuild]");
    return;
  }
  const dataRoot = options.dataRoot || config.dataRoot;
  const qoiDir = path.join(repoRoot, "testdata", "qoi");
  const basePng = path.join(repoRoot, "data", "dies", "import-bde5eb7bae88", "original", "lm2937.png");
  const overlayPng = path.join(
    repoRoot,
    "data", "overlay-images", "import-bde5eb7bae88", "5312876409814c1b92acae5ad61502d2", "original.png"
  );
  for (const source of [basePng, overlayPng]) {
    await fs.access(source).catch(() => {
      throw new Error(`Source image not found: ${source}`);
    });
  }

  const baseQoi = path.join(qoiDir, "lm2937.qoi");
  const overlayQoi = path.join(qoiDir, "sirtl.qoi");
  for (const [source, dest] of [[basePng, baseQoi], [overlayPng, overlayQoi]] as const) {
    try {
      await fs.access(dest);
      console.log(`cached ${dest}`);
    } catch {
      await convertToQoi(source, dest);
    }
  }

  await ensureDataStore(dataRoot);

  const record = await importDieShot({
    dataRoot,
    filePath: baseQoi,
    originalFilename: path.basename(baseQoi),
    mimeType: "image/qoi",
    tileSize: config.tileSize,
    limitInputPixels: config.limitInputPixels,
    tileConcurrency: config.tileConcurrency,
    onProgress: (update) => console.log(`[base:${update.phase}] ${update.message}`),
    logger: (message) => console.log(`[base] ${message}`)
  });
  console.log(
    `[base] imported as die ${record.id} (${record.width}x${record.height}, tileFormat=${record.tileFormat})`
  );

  const manifest = await importOverlayImage({
    dataRoot,
    dieId: record.id,
    filePath: overlayQoi,
    originalFilename: path.basename(overlayQoi),
    mimeType: "image/qoi",
    size: (await fs.stat(overlayQoi)).size
  });
  console.log(`[overlay] imported ${manifest.name} as ${manifest.id} (tileFormat=${manifest.tileFormat})`);

  if (options.prebuild) {
    console.log("[prebuild] base tiles via the background scheduler…");
    const scheduler = createTileScheduler({ dataRoot, concurrency: config.tileConcurrency });
    scheduler.enqueueBackground(record);
    for (;;) {
      const progress = scheduler.getProgress(record.id);
      if (progress && progress.completedTiles >= progress.totalTiles) break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    console.log("[prebuild] overlay pyramid…");
    await preGenerateFullPyramid({ dataRoot, dieId: record.id, manifest });
    console.log("[prebuild] done");
  } else {
    // Cheap warm-up so the library card and the first viewport open instantly:
    // the two coarsest base levels only.
    const coarse = record.levels.slice(0, 2);
    for (const level of coarse) {
      for (let y = 0; y < level.rows; y += 1) {
        for (let x = 0; x < level.columns; x += 1) {
          await ensureTileForRecord({ dataRoot, record, z: level.z, x, y });
        }
      }
    }
    console.log(
      `[base] pre-rendered ${coarse.reduce((n, l) => n + l.columns * l.rows, 0)} coarse QOI tiles`
    );
  }

  console.log(`\nDemo project ready: die ${record.id} in ${dataRoot}`);
  console.log("Open the library and open the project to view the QOI-tiled pyramid.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
