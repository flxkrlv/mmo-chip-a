import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { writeDieRecord } from "../store.js";
import { archiveImageToProjectLibrary } from "../imageLibrary.js";
import { ensurePreviewImage } from "../imagePreview.js";
import {
  bmpToPngFromFile,
  DEFAULT_BMP_MAX_PIXELS,
  isBmpFile
} from "../image/bmp.js";
import { encodeQoiFromSharp, qoiToPyramidalTiff, readQoiHeaderFromFile } from "../qoiImage.js";
import type { DieLevelMetadata, DieRecord } from "../types.js";
import { detectSourceLevels, extractForScale } from "./tiffPyramid.js";

const VALID_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/tiff",
  "image/x-tiff",
  "image/bmp",
  "image/x-bmp",
  "image/x-ms-bmp",
  "image/qoi",
  "image/x-qoi"
]);
// Browsers report the MIME type from the extension and some leave TIFF blank.
const VALID_EXTENSIONS = /\.(?:png|jpe?g|tiff?|bmp|qoi)$/i;
const EXTENSION_BY_FORMAT: Record<string, string> = { png: "png", jpeg: "jpg", tiff: "tif" };
const SHARP_READABLE_EXTENSIONS = /\.(?:png|jpe?g|tiff?)$/i;

export interface ImportProgressUpdate {
  phase: "analyzing" | "tiling" | "persisting" | "completed" | "failed";
  message: string;
  totalLevels: number;
  completedLevels: number;
  currentLevel: number | null;
  currentLevelTiles: number;
  currentLevelProcessedTiles: number;
  totalTiles: number;
  processedTiles: number;
}

export async function importDieShot(params: {
  dataRoot: string;
  filePath: string;
  originalFilename: string;
  mimeType: string;
  tileSize: number;
  limitInputPixels: number | false;
  tileConcurrency: number;
  /** Tile encoding for the base pyramid. QOI sources always produce QOI
   *  tiles; other sources default to JPEG. */
  tileFormat?: "jpg" | "png" | "qoi";
  /** Import straight into this existing directory (creates a folder project). */
  targetDir?: string;
  /** Project id to use when targeting a folder (already registered as a shortcut). */
  targetId?: string;
  /** Convert PNG/JPEG originals into a lossless tiled pyramidal TIFF so lazy
   *  tiles and crops read stored levels instead of re-decoding the whole
   *  image per request (upstream 40da967, adapted to the fork's lazy-tile
   *  pipeline). Default true; TIFF originals are always kept as-is. */
  tiledOriginal?: boolean;
  onProgress?: (update: ImportProgressUpdate) => Promise<void> | void;
  logger?: (message: string) => void;
}): Promise<DieRecord> {
  const bmpInput =
    /\.bmp$/i.test(params.originalFilename) || (await isBmpFile(params.filePath));
  if (
    !bmpInput &&
    !VALID_MIME_TYPES.has(params.mimeType) &&
    !VALID_EXTENSIONS.test(params.originalFilename)
  ) {
    throw new Error("Only PNG, JPEG, TIFF, BMP and QOI imports are supported.");
  }

  const bmpPng = bmpInput
    ? await bmpToPngFromFile(params.filePath, {
        maxPixels:
          typeof params.limitInputPixels === "number" &&
          Number.isFinite(params.limitInputPixels) &&
          params.limitInputPixels > 0
            ? params.limitInputPixels
            : DEFAULT_BMP_MAX_PIXELS
      })
    : null;
  const qoiHeader = bmpPng ? null : await readQoiHeaderFromFile(params.filePath);
  let sourceWidth: number;
  let sourceHeight: number;
  let sourceFormat: string;
  if (qoiHeader) {
    sourceWidth = qoiHeader.width;
    sourceHeight = qoiHeader.height;
    sourceFormat = "qoi";
  } else {
    const metadata = await sharp(bmpPng ?? params.filePath, {
      limitInputPixels: params.limitInputPixels,
      sequentialRead: true
    }).metadata();
    if (!metadata.width || !metadata.height) {
      throw new Error("Failed to read image dimensions.");
    }
    // Trust the decoded format over the client-supplied MIME type.
    if (!metadata.format || !EXTENSION_BY_FORMAT[metadata.format]) {
      throw new Error("Only PNG, JPEG, TIFF, BMP and QOI imports are supported.");
    }
    sourceWidth = metadata.width;
    sourceHeight = metadata.height;
    sourceFormat = metadata.format;
  }
  const extension = qoiHeader ? "qoi" : EXTENSION_BY_FORMAT[sourceFormat]!;
  const tileFormat = qoiHeader ? "qoi" : params.tileFormat ?? "jpg";

  params.logger?.(`analyzed ${params.originalFilename} at ${sourceWidth}x${sourceHeight}`);
  if (sourceFormat === "tiff") {
    const sourceLevels = await detectSourceLevels(params.filePath);
    params.logger?.(
      sourceLevels.length > 1
        ? `pyramidal TIFF with ${sourceLevels.length} levels: ${sourceLevels
            .map((level) => `${level.width}x${level.height}`)
            .join(", ")}`
        : "single-resolution TIFF"
    );
  }

  const id = params.targetDir ? params.targetId ?? crypto.randomUUID() : crypto.randomUUID();
  const dieDir = params.targetDir ? path.resolve(params.targetDir) : path.join(params.dataRoot, "dies", id);
  const originalDir = path.join(dieDir, "original");
  const tilesDir = path.join(dieDir, "tiles");
  await fs.mkdir(originalDir, { recursive: true });
  await fs.mkdir(tilesDir, { recursive: true });

  const sanitizedBase = sanitizeName(path.parse(params.originalFilename).name) || "die-shot";

  const maxDimension = Math.max(sourceWidth, sourceHeight);
  const maxZoomLevel = Math.max(0, Math.ceil(Math.log2(maxDimension / params.tileSize)));
  const levels = buildLevels(sourceWidth, sourceHeight, params.tileSize, maxZoomLevel);
  const totalTiles = levels.reduce((sum, level) => sum + level.columns * level.rows, 0);

  // PNG/JPEG originals are converted to a lossless tiled pyramidal TIFF in one
  // decode, so ensureTileForRecord cuts tiles from stored levels instead of
  // re-decoding the whole source for every tile or crop request (gigapixel
  // JPEGs made the lazy pipeline unusable). TIFF originals are already
  // random-access (and possibly pyramidal) — kept byte-for-byte. A QOI source
  // is decoded once here and always stored as TIFF: sharp cannot read QOI, and
  // per-tile decodes of a gigapixel QOI would be prohibitively slow.
  const convert =
    qoiHeader !== null ||
    (sourceFormat !== "tiff" && (tileFormat === "qoi" || params.tiledOriginal !== false));
  const originalPath = path.join(
    originalDir,
    convert ? `${sanitizedBase}.tif` : `${sanitizedBase}.${extension}`
  );
  if (convert) {
    await params.onProgress?.({
      phase: "analyzing",
      message: "Converting original to tiled pyramidal TIFF",
      totalLevels: levels.length,
      completedLevels: 0,
      currentLevel: null,
      currentLevelTiles: 0,
      currentLevelProcessedTiles: 0,
      totalTiles,
      processedTiles: 0
    });
    if (qoiHeader) {
      await qoiToPyramidalTiff(params.filePath, originalPath);
      params.logger?.("QOI original decoded and stored as a tiled pyramidal TIFF");
    } else if (bmpPng) {
      await convertToPyramidalTiff(bmpPng, originalPath);
      params.logger?.("BMP original decoded and stored as a tiled pyramidal TIFF");
    } else {
      await convertToPyramidalTiff(params.filePath, originalPath);
      params.logger?.("original stored as a tiled pyramidal TIFF");
    }
  } else if (bmpPng) {
    await fs.writeFile(originalPath, bmpPng);
  } else {
    await fs.copyFile(params.filePath, originalPath);
  }

  await params.onProgress?.({
    phase: "analyzing",
    message: "Preparing lazy tile metadata",
    totalLevels: levels.length,
    completedLevels: 0,
    currentLevel: null,
    currentLevelTiles: 0,
    currentLevelProcessedTiles: 0,
    totalTiles,
    processedTiles: 0
  });

  params.logger?.(`prepared ${levels.length} lazy tile levels`);

  const timestamp = new Date().toISOString();
  const record: DieRecord = {
    id,
    name: sanitizedBase,
    originalFilename: params.originalFilename,
    originalPath,
    width: sourceWidth,
    height: sourceHeight,
    tileSize: params.tileSize,
    tileFormat,
    maxZoomLevel,
    levels,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...(params.targetDir
      ? { location: "folder" as const, folderPath: dieDir }
      : {})
  };

  await params.onProgress?.({
    phase: "persisting",
    message: "Writing die metadata",
    totalLevels: levels.length,
    completedLevels: levels.length,
    currentLevel: maxZoomLevel,
    currentLevelTiles:
      levels[maxZoomLevel]?.columns * levels[maxZoomLevel]?.rows || 0,
    currentLevelProcessedTiles: 0,
    totalTiles,
    processedTiles: 0
  });

  await writeDieRecord(params.dataRoot, record);

  // Keep the untouched base upload in the project image library. Best effort:
  // the temp upload is preferred over the converted working TIFF.
  try {
    const sourceForLibrary = await fs
      .access(params.filePath)
      .then(() => params.filePath, () => originalPath);
    await archiveImageToProjectLibrary(
      params.dataRoot,
      record.id,
      sourceForLibrary,
      params.originalFilename
    );
  } catch (error) {
    params.logger?.(`image library archive skipped: ${(error as Error).message}`);
  }

  // Pre-generate the cached IC Package preview so the first page load is
  // instant.  Non-fatal: the route regenerates it on demand if this fails.
  try {
    await ensurePreviewImage({
      sourcePath: originalPath,
      cachePath: path.join(dieDir, "previews", `${sanitizedBase}.4096.jpg`)
    });
    params.logger?.(`generated preview for ${record.name}`);
  } catch (error) {
    params.logger?.(`preview generation failed: ${(error as Error).message}`);
  }

  await params.onProgress?.({
    phase: "completed",
    message: `Imported ${record.name}`,
    totalLevels: levels.length,
    completedLevels: levels.length,
    currentLevel: maxZoomLevel,
    currentLevelTiles:
      levels[maxZoomLevel]?.columns * levels[maxZoomLevel]?.rows || 0,
    currentLevelProcessedTiles: 0,
    totalTiles,
    processedTiles: 0
  });

  return record;
}

export function buildLevels(
  width: number,
  height: number,
  tileSize: number,
  maxZoomLevel: number
): DieLevelMetadata[] {
  return Array.from({ length: maxZoomLevel + 1 }, (_, z) => {
    const scale = 2 ** (maxZoomLevel - z);
    const levelWidth = Math.max(1, Math.ceil(width / scale));
    const levelHeight = Math.max(1, Math.ceil(height / scale));

    return {
      z,
      width: levelWidth,
      height: levelHeight,
      columns: Math.ceil(levelWidth / tileSize),
      rows: Math.ceil(levelHeight / tileSize),
      scale
    };
  });
}

/**
 * Resolve the base die image for a project. The original always lives in the
 * project directory (`<projectDir>/original/`), so that copy wins over the
 * absolute `record.originalPath` — which can go stale when a folder project is
 * moved, renamed or copied between machines.
 */
async function resolveBaseOriginalPath(record: DieRecord, projectDir: string): Promise<string> {
  const originalDir = path.join(projectDir, "original");
  try {
    const files = await fs.readdir(originalDir);
    if (files.length > 0) {
      const wanted = record.originalPath ? path.basename(record.originalPath) : null;
      // Only pick files sharp can open. A project may keep a non-sharp source
      // beside the working TIFF; never feed that to extractForScale.
      const pick =
        wanted && files.includes(wanted)
          ? wanted
          : files.find((file) => SHARP_READABLE_EXTENSIONS.test(file)) ?? files[0];
      return path.join(originalDir, pick);
    }
  } catch {
    /* no original/ directory — fall back to the recorded path */
  }
  return record.originalPath;
}

export async function ensureTileForRecord(params: {
  dataRoot: string;
  record: DieRecord;
  z: number;
  x: number;
  y: number;
  /** Override the project directory (folder projects live outside dataRoot). */
  projectDir?: string;
}) {
  const level = params.record.levels[params.z];
  if (!level) {
    throw new Error("Tile level out of range.");
  }

  if (
    params.x < 0 ||
    params.y < 0 ||
    params.x >= level.columns ||
    params.y >= level.rows
  ) {
    throw new Error("Tile coordinates out of range.");
  }

  const projectDir = params.projectDir ?? path.join(params.dataRoot, "dies", params.record.id);
  const tilePath = path.join(
    projectDir,
    "tiles",
    String(params.z),
    `${params.x}_${params.y}.${params.record.tileFormat}`
  );

  try {
    // A zero-byte tile is a killed render, not a finished tile. Treat it like
    // a missing file so the viewport request repairs it instead of returning
    // a broken image that the browser caches as a permanent failure.
    const stat = await fs.stat(tilePath);
    if (stat.size > 0) return tilePath;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }

  const tileDir = path.dirname(tilePath);
  await fs.mkdir(tileDir, { recursive: true });

  const left = params.x * params.record.tileSize;
  const top = params.y * params.record.tileSize;
  const width = Math.min(params.record.tileSize, level.width - left);
  const height = Math.min(params.record.tileSize, level.height - top);
  const sourceLeft = left * level.scale;
  const sourceTop = top * level.scale;
  const sourceWidth = Math.min(params.record.width - sourceLeft, width * level.scale);
  const sourceHeight = Math.min(params.record.height - sourceTop, height * level.scale);

  const sourcePath = await resolveBaseOriginalPath(params.record, projectDir);

  // A pyramidal TIFF already holds downscaled copies: cut coarse tiles from
  // the closest one instead of decoding the full-resolution area.
  const source = await extractForScale(
    sourcePath,
    level.scale,
    { left: sourceLeft, top: sourceTop, width: sourceWidth, height: sourceHeight },
    { limitInputPixels: false, sequentialRead: true }
  );

  const resized = source.resize({
    width,
    height,
    fit: "fill",
    kernel: sharp.kernel.lanczos3
  });
  if (params.record.tileFormat === "qoi") {
    const buffer = await encodeQoiFromSharp(resized, { alpha: false });
    await writeBufferAtomic(buffer, tilePath);
  } else {
    await pipelineToFileAtomic(resized.jpeg({ quality: 90 }), tilePath);
  }

  return tilePath;
}

// libvips writes JPEG bytes incrementally to disk, so a concurrent reader
// could fs.access the file mid-write and serve an incomplete JPEG. Write to
// a temp path and rename atomically — fs.rename is atomic on POSIX, so the
// canonical path only ever points at a fully-written file.
async function pipelineToFileAtomic(pipeline: sharp.Sharp, finalPath: string) {
  const tempPath = `${finalPath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    await pipeline.toFile(tempPath);
    await fs.rename(tempPath, finalPath);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

/** Same atomic write for encoders that produce the bytes themselves (QOI). */
async function writeBufferAtomic(data: Uint8Array, finalPath: string) {
  const tempPath = `${finalPath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    await fs.writeFile(tempPath, data);
    await fs.rename(tempPath, finalPath);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * Store a source image as a lossless tiled pyramidal TIFF (one full decode):
 * random-access tiles for crops, extra pages as downscale levels for coarse
 * tiles. LZW is lossless, so pixels are exactly the decoded source's.
 * (sharp can only write page-based pyramids — `subifd` is ignored — which the
 * fork's tiffPyramid reader handles the same.)
 */
export async function convertToPyramidalTiff(
  source: string | Buffer,
  destPath: string
): Promise<void> {
  await pipelineToFileAtomic(
    sharp(source, {
      limitInputPixels: false,
      sequentialRead: true
    }).tiff({
      compression: "lzw",
      pyramid: true,
      tile: true,
      tileWidth: 512,
      tileHeight: 512
    }),
    destPath
  );
}

function sanitizeName(input: string): string {
  // Unicode letters/digits are kept so a Russian project keeps its name in
  // the stored original filename; only separators/invalid chars are replaced.
  return input
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/(^-|-$)/g, "");
}
