/**
 * Shared tiled overlay image storage.
 *
 * All users see the same overlay images.  Uploads are stored as an image
 * manifest plus a lazy-generated tile pyramid under a shared directory.
 * Per-user render settings (visibility, opacity, offset) live in each
 * browser's localStorage.
 *
 * Legacy flat files remain readable through the original-file route.
 */
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Router } from "express";
import multer from "multer";
import sharp from "sharp";
import { ensurePreviewImage } from "../imagePreview.js";
import {
  BmpDecodeError,
  bmpToPngFromFile,
  isBmpFile
} from "../image/bmp.js";
import type { OverlayTileProgress, OverlayTileSourceProgress } from "shared";
import { resolveLayerPurpose } from "shared/layerPurpose";
import { buildLevels } from "../dieImport/importer.js";
import { resolveProjectDir } from "../projectLayout.js";
import { readDieRecord } from "../store.js";
import {
  archiveImageToProjectLibrary,
  globalLibraryDir,
  projectLibraryDir,
  readLibraryAsset
} from "../imageLibrary.js";
import {
  decodedQoiToPyramidalTiff,
  encodeQoiFromSharp,
  readQoiFile,
  readQoiHeaderFromFile,
  sharpToPyramidalTiff
} from "../qoiImage.js";
import type { PyramidSource } from "../tileCrop.js";
import { extractForScale, isPyramidalTiff } from "../dieImport/tiffPyramid.js";

const DEFAULT_TILE_SIZE = 512;
const SUPPORTED_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/tiff",
  "image/x-tiff",
  "image/bmp",
  "image/x-bmp",
  "image/x-ms-bmp",
  "image/qoi",
  "image/x-qoi"
]);
// Browsers report the MIME type from the extension and some leave TIFF blank.
const SUPPORTED_EXTENSIONS = /\.(?:png|jpe?g|webp|tiff?|bmp|qoi)$/i;
const EXTENSION_BY_FORMAT: Record<string, string> = {
  png: ".png",
  jpeg: ".jpg",
  webp: ".webp",
  tiff: ".tif"
};
const SAFE_ID = /^[a-zA-Z0-9_-]+$/;

export type TileFormat = "jpg" | "png" | "qoi";

export const OVERLAY_FORMAT_ERROR = "Only PNG, JPEG, WebP, TIFF, BMP and QOI images are supported";

export class UnsupportedOverlayFormatError extends Error {
  constructor() {
    super(OVERLAY_FORMAT_ERROR);
  }
}

export interface OverlayImageManifest {
  id: string;
  name: string;
  originalFilename: string;
  originalPath: string;
  size: number;
  width: number;
  height: number;
  tileSize: number;
  tileFormat: TileFormat;
  hasAlpha: boolean;
  maxZoomLevel: number;
  levels: ReturnType<typeof buildLevels>;
  ready: boolean;
  createdAt: string;
  updatedAt: string;
  /** Explicit user choice; null/absent means "auto-detect from the name". */
  purpose?: string | null;
  /** Project image-library asset this source was uploaded from / archived as. */
  libraryAssetId?: string;
}

interface OverlayImageListItem extends Omit<OverlayImageManifest, "originalPath" | "purpose"> {
  /** Effective purpose: explicit user value, or the name-based suggestion. */
  purpose: string | null;
  explicitPurpose: string | null;
  purposeSource: "user" | "auto" | "none";
  suggestedPurpose: string | null;
  /** Legacy flat files have no manifest to persist a purpose in. */
  purposeEditable: boolean;
  legacy?: boolean;
}

function assertSafeId(value: string): void {
  if (!SAFE_ID.test(value)) throw new Error("Invalid overlay image id");
}

async function dieOverlayDir(dataRoot: string, dieId: string): Promise<string> {
  assertSafeId(dieId);
  return (await resolveProjectDir(dataRoot, dieId)).overlayDir;
}

async function sourceDir(dataRoot: string, dieId: string, id: string): Promise<string> {
  assertSafeId(id);
  return path.join(await dieOverlayDir(dataRoot, dieId), id);
}

async function manifestPath(dataRoot: string, dieId: string, id: string): Promise<string> {
  return path.join(await sourceDir(dataRoot, dieId, id), "manifest.json");
}

export async function readManifest(
  dataRoot: string,
  dieId: string,
  id: string
): Promise<OverlayImageManifest | null> {
  try {
    const raw = await fs.readFile(await manifestPath(dataRoot, dieId, id), "utf8");
    const value = JSON.parse(raw) as OverlayImageManifest;
    if (!value || value.id !== id || !value.originalPath) return null;
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function toListItem(manifest: OverlayImageManifest): OverlayImageListItem {
  const { originalPath: _originalPath, purpose, ...item } = manifest;
  const resolved = resolveLayerPurpose(purpose ?? null, manifest.name);
  return {
    ...item,
    purpose: resolved.purpose,
    explicitPurpose: resolved.explicit,
    purposeSource: resolved.source,
    suggestedPurpose: resolved.suggested,
    purposeEditable: true
  };
}

async function listFullManifests(
  dataRoot: string,
  dieId: string
): Promise<OverlayImageManifest[]> {
  const dir = await dieOverlayDir(dataRoot, dieId);
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const manifests = await Promise.all(
      entries
        .filter((entry) => entry.isDirectory() && SAFE_ID.test(entry.name))
        .map((entry) => readManifest(dataRoot, dieId, entry.name))
    );
    return manifests
      .filter((item): item is OverlayImageManifest => item !== null)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function listManifests(
  dataRoot: string,
  dieId: string
): Promise<OverlayImageListItem[]> {
  return (await listFullManifests(dataRoot, dieId)).map(toListItem);
}

async function listLegacyFiles(dataRoot: string, dieId: string): Promise<OverlayImageListItem[]> {
  try {
    const dir = await dieOverlayDir(dataRoot, dieId);
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const images = await Promise.all(
      entries
        .filter((entry) => entry.isFile() && /\.(png|jpe?g|webp)$/i.test(entry.name))
        .map(async (entry) => {
          const filePath = path.join(dir, entry.name);
          const [stat, pixels] = await Promise.all([
            fs.stat(filePath),
            sharp(filePath).metadata().catch(() => null)
          ]);
          const name = entry.name.replace(/\.[^.]+$/, "");
          const resolved = resolveLayerPurpose(null, name);
          return {
            id: entry.name,
            name,
            originalFilename: entry.name,
            size: stat.size,
            width: pixels?.width ?? 0,
            height: pixels?.height ?? 0,
            tileSize: DEFAULT_TILE_SIZE,
            tileFormat: "jpg" as TileFormat,
            hasAlpha: false,
            maxZoomLevel: 0,
            levels: [],
            ready: true,
            createdAt: stat.birthtime.toISOString(),
            updatedAt: stat.mtime.toISOString(),
            purpose: resolved.purpose,
            explicitPurpose: null,
            purposeSource: resolved.source,
            suggestedPurpose: resolved.suggested,
            purposeEditable: false,
            legacy: true
          } satisfies OverlayImageListItem;
        })
    );
    return images.sort((a, b) => a.name.localeCompare(b.name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function writeManifest(
  dataRoot: string,
  dieId: string,
  manifest: OverlayImageManifest
): Promise<void> {
  // Never derive the manifest location from `originalPath`: a folder project
  // that was copied or moved between machines keeps a stale absolute original
  // path, which made purpose saves fail with ENOENT (surfaced as 404 "Not
  // found"). The source directory is authoritative.
  const target = await manifestPath(dataRoot, dieId, manifest.id);
  const dir = path.dirname(target);
  const localOriginal = path.join(dir, path.basename(manifest.originalPath));
  if (manifest.originalPath !== localOriginal) {
    try {
      await fs.access(localOriginal);
      // Repair the stale path while we are here so tiles/CV readers need no
      // fallback lookup.
      manifest.originalPath = localOriginal;
    } catch {
      // The original really lives elsewhere; keep the recorded path.
    }
  }
  const temp = `${target}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    await fs.writeFile(temp, JSON.stringify(manifest, null, 2), "utf8");
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * Store an uploaded image as a tiled overlay source (original + manifest).
 *
 * QOI sources decode through `shared/qoi` — sharp has no QOI support — and
 * default to QOI tiles. Any source that will serve QOI tiles gets its original
 * converted to a lossless pyramidal TIFF, so lazy tile generation is a cheap
 * cut from a stored level instead of a full re-decode per tile, and the
 * CV/ML readers (which use `originalPath` with sharp) keep working.
 */
export async function importOverlayImage(params: {
  dataRoot: string;
  dieId: string;
  /** Temporary upload; consumed (renamed or converted) on success. */
  filePath: string;
  originalFilename: string;
  mimeType: string;
  size: number;
  /** Force the tile encoding. Default: qoi for QOI sources, png for sources
   *  with alpha, jpg otherwise. */
  tileFormat?: TileFormat;
}): Promise<OverlayImageManifest> {
  const bmpInput =
    /\.bmp$/i.test(params.originalFilename) || (await isBmpFile(params.filePath));
  const bmpPng = bmpInput ? await bmpToPngFromFile(params.filePath) : null;
  const qoiHeader = bmpPng ? null : await readQoiHeaderFromFile(params.filePath);
  let width: number;
  let height: number;
  let hasAlpha: boolean;
  let sourceFormat: string;
  let tileFormat: TileFormat;
  if (qoiHeader) {
    width = qoiHeader.width;
    height = qoiHeader.height;
    hasAlpha = qoiHeader.channels === 4;
    sourceFormat = "qoi";
    tileFormat = params.tileFormat ?? "qoi";
  } else {
    let metadata: sharp.Metadata;
    try {
      metadata = await sharp(bmpPng ?? params.filePath, { limitInputPixels: false }).metadata();
    } catch {
      throw new UnsupportedOverlayFormatError();
    }
    const extension = metadata.format ? EXTENSION_BY_FORMAT[metadata.format] : undefined;
    if (!extension || !metadata.width || !metadata.height) {
      throw new UnsupportedOverlayFormatError();
    }
    width = metadata.width;
    height = metadata.height;
    hasAlpha = Boolean(metadata.hasAlpha);
    sourceFormat = metadata.format!;
    tileFormat = params.tileFormat ?? (hasAlpha ? "png" : "jpg");
  }

  // Archive the untouched upload into the project image library. Best effort:
  // a library hiccup never fails the overlay import.
  const archived = await archiveImageToProjectLibrary(
    params.dataRoot,
    params.dieId,
    params.filePath,
    params.originalFilename
  );

  const id = crypto.randomUUID().replace(/-/g, "");
  const dir = await sourceDir(params.dataRoot, params.dieId, id);
  await fs.mkdir(dir, { recursive: true });

  const convertToTiff = sourceFormat === "qoi" || (tileFormat === "qoi" && sourceFormat !== "tiff");
  const originalPath = path.join(dir, convertToTiff ? "original.tif" : `original${sourceFormat === "qoi" ? ".qoi" : EXTENSION_BY_FORMAT[sourceFormat]}`);
  if (sourceFormat === "qoi") {
    const decoded = await readQoiFile(params.filePath);
    await decodedQoiToPyramidalTiff(decoded, originalPath);
    await fs.rm(params.filePath, { force: true }).catch(() => {});
  } else if (convertToTiff) {
    await sharpToPyramidalTiff(bmpPng ?? params.filePath, originalPath);
    if (!bmpPng) await fs.rm(params.filePath, { force: true }).catch(() => {});
  } else if (bmpPng) {
    await fs.writeFile(originalPath, bmpPng);
  } else {
    await fs.rename(params.filePath, originalPath);
  }

  const maxDimension = Math.max(width, height);
  const maxZoomLevel = Math.max(0, Math.ceil(Math.log2(maxDimension / DEFAULT_TILE_SIZE)));
  const now = new Date().toISOString();
  const manifest: OverlayImageManifest = {
    id,
    name: params.originalFilename.replace(/\.[^.]+$/, "") || "image",
    originalFilename: params.originalFilename,
    originalPath,
    size: params.size,
    width,
    height,
    tileSize: DEFAULT_TILE_SIZE,
    tileFormat,
    hasAlpha,
    maxZoomLevel,
    levels: buildLevels(width, height, DEFAULT_TILE_SIZE, maxZoomLevel),
    ready: true,
    createdAt: now,
    updatedAt: now
  };
  if (archived) manifest.libraryAssetId = archived.id;
  await writeManifest(params.dataRoot, params.dieId, manifest);
  if (bmpPng) {
    await fs.rm(params.filePath, { force: true }).catch(() => {});
  }
  return manifest;
}

// A compact interactive pool gets the currently visible viewport onto the
// screen sooner. A cold JPEG crop is not random-access: libvips must decode the
// large source image before it can extract a native-resolution 512px tile.
const MAX_CONCURRENT_TILE_GENERATIONS = Math.max(
  2,
  Math.min(8, Number(process.env.TILE_GENERATION_CONCURRENCY ?? 0) ||
    Math.min(4, Math.max(2, os.availableParallelism?.() ?? 4)))
);
// Prebuilds are background work too: without a cap they occupied every slot
// and made freshly visible viewport tiles wait behind thousands of cached ones.
const MAX_CONCURRENT_BACKGROUND_TILE_GENERATIONS = Math.max(
  1,
  MAX_CONCURRENT_TILE_GENERATIONS - 1
);
// One 31,774 × 15,355 RGB image expands to roughly 1.36 GiB during decode.
// Never run several such decodes together on a 16 GiB workstation; normal
// smaller overlays can still use the shared pool in parallel.
const HUGE_OVERLAY_PIXELS = 100_000_000;
const MAX_CONCURRENT_HUGE_OVERLAY_GENERATIONS = 2;
// Reserve one huge-decode slot for a freshly visible tile. Full-pyramid work
// consumes at most the other slot, so it cannot make a viewport wait behind it.
const MAX_CONCURRENT_HUGE_OVERLAY_BACKGROUND_GENERATIONS = 1;

/**
 * Whether cutting a tile means decoding a huge image. A pyramidal TIFF never
 * does: every tile comes from a small region of its closest stored level.
 */
async function isHugeOverlay(manifest: OverlayImageManifest): Promise<boolean> {
  return (
    manifest.width * manifest.height >= HUGE_OVERLAY_PIXELS &&
    !(await isPyramidalTiff(manifest.originalPath))
  );
}

interface TileGenerationResult {
  tilePath: string;
  cache: "disk" | "generated";
  queueMs: number;
  generationMs: number;
}

interface QueuedTileGeneration {
  priority: number;
  sequence: number;
  isHuge: boolean;
  background: boolean;
  canRun: () => boolean;
  run: () => void;
}

interface OverlayPrebuildState {
  /** `failed` is internal: the shared progress type has no failed status, so
   *  the API maps it to `queued` while keeping the real (lower) tile count. */
  status: "queued" | "generating" | "completed" | "failed";
  completedTiles: number;
  totalTiles: number;
  stagingRoot: string | null;
  diskScanned: boolean;
}

const pendingTileGenerations = new Map<string, Promise<TileGenerationResult>>();
const tileGenerationQueue: QueuedTileGeneration[] = [];
let activeTileGenerations = 0;
let activeBackgroundTileGenerations = 0;
let activeHugeOverlayGenerations = 0;
let activeHugeOverlayBackgroundGenerations = 0;
let tileGenerationSequence = 0;
const pendingPyramidPrebuilds = new Map<string, Promise<void>>();
const overlayPrebuildStates = new Map<string, OverlayPrebuildState>();
const pausedOverlayDieIds = new Set<string>();
/** Prebuild keys of sources deleted while a prebuild may still be running. */
const deletedOverlaySources = new Set<string>();

function drainTileGenerationQueue(): void {
  while (
    activeTileGenerations < MAX_CONCURRENT_TILE_GENERATIONS &&
    tileGenerationQueue.length > 0
  ) {
    const nextIndex = tileGenerationQueue.findIndex((candidate) => {
      if (!candidate.canRun()) return false;
      if (candidate.background && activeBackgroundTileGenerations >= MAX_CONCURRENT_BACKGROUND_TILE_GENERATIONS) {
        return false;
      }
      if (!candidate.isHuge) return true;
      if (activeHugeOverlayGenerations >= MAX_CONCURRENT_HUGE_OVERLAY_GENERATIONS) return false;
      return !candidate.background ||
        activeHugeOverlayBackgroundGenerations < MAX_CONCURRENT_HUGE_OVERLAY_BACKGROUND_GENERATIONS;
    });
    if (nextIndex < 0) return;
    const [next] = tileGenerationQueue.splice(nextIndex, 1);
    if (!next) return;
    activeTileGenerations += 1;
    if (next.background) activeBackgroundTileGenerations += 1;
    if (next.isHuge) {
      activeHugeOverlayGenerations += 1;
      if (next.background) activeHugeOverlayBackgroundGenerations += 1;
    }
    next.run();
  }
}

function scheduleTileGeneration<T>(
  priority: number,
  isHuge: boolean,
  background: boolean,
  work: () => Promise<T>,
  canRun: () => boolean = () => true
): Promise<{ value: T; queueMs: number }> {
  const enqueuedAt = Date.now();
  return new Promise((resolve, reject) => {
    tileGenerationQueue.push({
      priority,
      sequence: tileGenerationSequence++,
      isHuge,
      background,
      canRun,
      run: () => {
        const startedAt = Date.now();
        void work()
          .then((value) => resolve({ value, queueMs: startedAt - enqueuedAt }), reject)
          .finally(() => {
            activeTileGenerations -= 1;
            if (background) activeBackgroundTileGenerations -= 1;
            if (isHuge) {
              activeHugeOverlayGenerations -= 1;
              if (background) activeHugeOverlayBackgroundGenerations -= 1;
            }
            drainTileGenerationQueue();
          });
      }
    });
    // Stable priority ordering: higher priority first, FIFO for equal priority.
    tileGenerationQueue.sort((a, b) => b.priority - a.priority || a.sequence - b.sequence);
    drainTileGenerationQueue();
  });
}

async function ensureTile(params: {
  manifest: OverlayImageManifest;
  dataRoot: string;
  dieId: string;
  z: number;
  x: number;
  y: number;
  priority: number;
}): Promise<TileGenerationResult> {
  const target = path.join(
    await sourceDir(params.dataRoot, params.dieId, params.manifest.id),
    "tiles",
    String(params.z),
    `${params.x}_${params.y}.${params.manifest.tileFormat}`
  );
  try {
    // Zero-byte files are interrupted writes, not cache hits.
    const stat = await fs.stat(target);
    if (stat.size > 0) {
      return { tilePath: target, cache: "disk", queueMs: 0, generationMs: 0 };
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const key = `${params.dieId}/${params.manifest.id}/${params.z}/${params.x}/${params.y}`;
  const existing = pendingTileGenerations.get(key);
  if (existing) return existing;

  const task = isHugeOverlay(params.manifest).then((isHuge) => scheduleTileGeneration(
    params.priority,
    isHuge,
    params.priority < 0,
    async () => {
      const generationStartedAt = Date.now();
      const tilePath = await ensureTileImpl(params);
      return { tilePath, generationMs: Date.now() - generationStartedAt };
    }
  ))
    .then(({ value, queueMs }) => ({
      tilePath: value.tilePath,
      cache: "generated" as const,
      queueMs,
      generationMs: value.generationMs
    }))
    .finally(() => pendingTileGenerations.delete(key));
  pendingTileGenerations.set(key, task);
  return task;
}

async function ensureTileImpl(params: {
  manifest: OverlayImageManifest;
  dataRoot: string;
  dieId: string;
  z: number;
  x: number;
  y: number;
}): Promise<string> {
  const { manifest, z, x, y } = params;
  const level = manifest.levels[z];
  if (!level || x < 0 || y < 0 || x >= level.columns || y >= level.rows) {
    throw new Error("Tile coordinates out of range");
  }
  const ext = manifest.tileFormat;
  const target = path.join(
    await sourceDir(params.dataRoot, params.dieId, manifest.id),
    "tiles",
    String(z),
    `${x}_${y}.${ext}`
  );
  try {
    const stat = await fs.stat(target);
    if (stat.size > 0) return target;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const left = x * manifest.tileSize;
  const top = y * manifest.tileSize;
  const width = Math.min(manifest.tileSize, level.width - left);
  const height = Math.min(manifest.tileSize, level.height - top);
  const sourceLeft = left * level.scale;
  const sourceTop = top * level.scale;
  const sourceWidth = Math.min(manifest.width - sourceLeft, width * level.scale);
  const sourceHeight = Math.min(manifest.height - sourceTop, height * level.scale);
  if (sourceWidth <= 0 || sourceHeight <= 0) throw new Error("Tile outside image");

  await fs.mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    const source = await extractForScale(
      manifest.originalPath,
      level.scale,
      { left: sourceLeft, top: sourceTop, width: sourceWidth, height: sourceHeight },
      { limitInputPixels: false, sequentialRead: true }
    );
    const pipeline = source.resize({ width, height, fit: "fill", kernel: sharp.kernel.lanczos2 });
    if (manifest.tileFormat === "qoi") {
      const buffer = await encodeQoiFromSharp(pipeline, { alpha: manifest.hasAlpha });
      await fs.writeFile(temp, buffer);
    } else if (manifest.tileFormat === "png") {
      await pipeline.png({ compressionLevel: 6 }).toFile(temp);
    } else {
      await pipeline.jpeg({ quality: 85, chromaSubsampling: "4:2:0" }).toFile(temp);
    }
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  return target;
}

/**
 * Tile pyramid (already-built tiles only) and original of an overlay, for
 * cell crop assembly (tileCrop.ts).
 */
export async function getOverlayCropSource(params: {
  dataRoot: string;
  dieId: string;
  sourceId: string;
}): Promise<{ pyramid: PyramidSource; originalPath: string } | null> {
  if (!SAFE_ID.test(params.sourceId)) return null;
  const manifest = await readManifest(params.dataRoot, params.dieId, params.sourceId);
  if (!manifest || manifest.levels.length === 0) return null;
  const tilesDir = path.join(await sourceDir(params.dataRoot, params.dieId, manifest.id), "tiles");
  // The stored absolute path can be stale (a moved folder project, or a path
  // written with a different locale encoding). Prefer the copy beside the
  // manifest, exactly as the other overlay readers do.
  const originalPath =
    (await resolveOverlayOriginalPath({
      dataRoot: params.dataRoot,
      dieId: params.dieId,
      sourceId: manifest.id
    })) ?? manifest.originalPath;
  return {
    originalPath,
    pyramid: {
      levels: manifest.levels,
      tileSize: manifest.tileSize,
      peekTile: async (z, x, y) => {
        const tilePath = path.join(tilesDir, String(z), `${x}_${y}.${manifest.tileFormat}`);
        try {
          await fs.access(tilePath);
          return tilePath;
        } catch {
          return null;
        }
      }
    }
  };
}

/**
 * Resolve a tiled source's original, or a legacy flat file in the same overlay
 * directory.  CV/ML pass the top visible layer's `serverFilename`, which is a
 * manifest id for tiled sources but the bare filename (with extension) for
 * legacy ones; both must resolve or the module reports a missing source.
 */
export async function resolveOverlayOriginalPath(params: {
  dataRoot: string;
  dieId: string;
  sourceId: string;
}): Promise<string | null> {
  if (SAFE_ID.test(params.sourceId)) {
    const manifest = await readManifest(
      params.dataRoot,
      params.dieId,
      params.sourceId
    );
    if (manifest) {
      try {
        await fs.access(manifest.originalPath);
        return manifest.originalPath;
      } catch {
        // Folder projects can be moved/copied between machines, leaving the
        // absolute path stale; the original still sits beside the manifest.
        try {
          const besideManifest = path.join(
            await sourceDir(params.dataRoot, params.dieId, params.sourceId),
            path.basename(manifest.originalPath)
          );
          await fs.access(besideManifest);
          return besideManifest;
        } catch {
          return null;
        }
      }
    }
  }
  const safeName = path.basename(params.sourceId);
  if (safeName !== params.sourceId || !/\.(png|jpe?g|webp|tiff?)$/i.test(safeName)) {
    return null;
  }
  try {
    const legacyPath = path.join(await dieOverlayDir(params.dataRoot, params.dieId), safeName);
    await fs.access(legacyPath);
    return legacyPath;
  } catch {
    return null;
  }
}

export async function preGenerateCoarseLevels(params: {
  manifest: OverlayImageManifest;
  dataRoot: string;
  dieId: string;
}): Promise<void> {
  // Level 0 is normally one tile; level 1 is still tiny.  Run this as idle
  // work only: every interactive viewport request has a newer positive epoch.
  const levels = params.manifest.levels.slice(0, 2);
  await Promise.all(
    levels.flatMap((level) => {
      const jobs: Array<Promise<TileGenerationResult>> = [];
      for (let x = 0; x < level.columns; x += 1) {
        for (let y = 0; y < level.rows; y += 1) {
          jobs.push(
            ensureTile({
              ...params,
              z: level.z,
              x,
              y,
              priority: -1_000_000_000
            })
          );
        }
      }
      return jobs;
    })
  );
}

/**
 * Generate every level of one overlay pyramid in a single libvips pipeline.
 * This decodes the huge original once, unlike the former per-tile fallback
 * which reopened it for each native-resolution 512px crop.  Output is staged
 * beside the source, then only missing tiles are moved into the live cache.
 */
export function preGenerateFullPyramid(params: {
  manifest: OverlayImageManifest;
  dataRoot: string;
  dieId: string;
}): Promise<void> {
  const key = overlayPrebuildKey(params.dieId, params.manifest.id);
  const running = pendingPyramidPrebuilds.get(key);
  if (running) return running;

  const totalTiles = totalTilesForManifest(params.manifest);
  const state = overlayPrebuildStates.get(key) ?? {
    status: "queued" as const,
    completedTiles: 0,
    totalTiles,
    stagingRoot: null,
    diskScanned: false
  };
  state.totalTiles = totalTiles;
  // A previously failed merge may have reported full completion; force a fresh
  // disk scan before trusting any cached count on the next retry.
  if (state.status === "failed") state.diskScanned = false;
  state.status = state.status !== "failed" && state.completedTiles >= totalTiles
    ? "completed"
    : "queued";
  overlayPrebuildStates.set(key, state);

  // QOI tiles always come from the stored pyramidal TIFF original (sharp
  // cannot even read a QOI original, and libvips cannot emit QOI tiles, so the
  // one-pass dz prebuild is unavailable for them anyway).
  const task = (params.manifest.tileFormat === "qoi"
    ? Promise.resolve(true)
    : isPyramidalTiff(params.manifest.originalPath)
  ).then((pyramidal) =>
    pyramidal ? prebuildFromStoredLevels(params, state) : prebuildInOnePass(params, state)
  )
    .finally(() => pendingPyramidPrebuilds.delete(key));
  pendingPyramidPrebuilds.set(key, task);
  return task;
}

/** Number of tiles cut concurrently by a stored-levels prebuild. */
const STORED_LEVEL_PREBUILD_CONCURRENCY = Math.max(
  2,
  Math.min(8, Number(process.env.CHIPTOOL_OVERLAY_PREBUILD_CONCURRENCY ?? 0) || 4)
);

/** Recount the live cache after a failed prebuild instead of keeping a stale
 *  "everything is done" number from the staging output. */
async function markPrebuildFailed(
  params: { manifest: OverlayImageManifest; dataRoot: string; dieId: string },
  state: OverlayPrebuildState
): Promise<void> {
  state.status = "failed";
  state.diskScanned = true;
  const root = await sourceDir(params.dataRoot, params.dieId, params.manifest.id).catch(() => null);
  const onDisk = root
    ? await countTileFiles(path.join(root, "tiles"), params.manifest.tileFormat).catch(() => 0)
    : 0;
  state.completedTiles = Math.min(state.totalTiles, onDisk);
}

/**
 * Full prebuild of a pyramidal TIFF: each tile is a cheap cut from a stored
 * level, so go tile by tile (coarse levels first) through the shared queue at
 * background priority instead of decoding the full-resolution image at once.
 * A pause stops after the current batch; a later prebuild skips tiles on disk.
 */
async function prebuildFromStoredLevels(
  params: { manifest: OverlayImageManifest; dataRoot: string; dieId: string },
  state: OverlayPrebuildState
): Promise<void> {
  const { manifest } = params;
  const totalTiles = totalTilesForManifest(manifest);
  const root = await sourceDir(params.dataRoot, params.dieId, manifest.id);
  const tilesOnDisk = Math.min(
    totalTiles,
    await countTileFiles(path.join(root, "tiles"), manifest.tileFormat)
  );
  state.completedTiles = tilesOnDisk;
  state.diskScanned = true;
  if (state.completedTiles >= totalTiles) {
    state.status = "completed";
    return;
  }

  const label = `${params.dieId}/${manifest.id}`;
  console.log(`[overlay-prebuild:${label}] started from stored TIFF levels`);
  state.status = "generating";
  const coords = manifest.levels.flatMap((level) =>
    Array.from({ length: level.columns * level.rows }, (_, i) => ({
      z: level.z,
      x: i % level.columns,
      y: Math.floor(i / level.columns)
    }))
  );
  try {
    for (let i = 0; i < coords.length; i += STORED_LEVEL_PREBUILD_CONCURRENCY) {
      if (deletedOverlaySources.has(overlayPrebuildKey(params.dieId, manifest.id))) return;
      if (pausedOverlayDieIds.has(params.dieId)) {
        state.status = "queued";
        console.log(`[overlay-prebuild:${label}] paused`);
        return;
      }
      const batch = coords.slice(i, i + STORED_LEVEL_PREBUILD_CONCURRENCY);
      await Promise.all(
        batch.map((coord) => ensureTile({ ...params, ...coord, priority: -1_000_000_000 }))
      );
      // Both the startup scan and the tiles walked so far are lower bounds of
      // what is on disk. Counting each "generated" result on top of the scan
      // could count a viewport tile twice and report completion too early.
      state.completedTiles = Math.max(tilesOnDisk, i + batch.length);
    }
    // Only the live cache decides completion: ensureTile may have skipped an
    // unreadable/empty file while still resolving successfully.
    const actualTiles = await countTileFiles(path.join(root, "tiles"), manifest.tileFormat);
    state.completedTiles = Math.min(totalTiles, actualTiles);
    if (state.completedTiles < totalTiles) {
      state.status = "failed";
      console.warn(
        `[overlay-prebuild:${label}] incomplete: ${state.completedTiles}/${totalTiles} tile files in cache`
      );
      return;
    }
    state.status = "completed";
    console.log(`[overlay-prebuild:${label}] completed from stored TIFF levels`);
  } catch (error) {
    await markPrebuildFailed(params, state);
    throw error;
  }
}

function prebuildInOnePass(
  params: { manifest: OverlayImageManifest; dataRoot: string; dieId: string },
  state: OverlayPrebuildState
): Promise<void> {
  const totalTiles = totalTilesForManifest(params.manifest);
  const isHuge = params.manifest.width * params.manifest.height >= HUGE_OVERLAY_PIXELS;
  return scheduleTileGeneration(
    -1_000_000_000,
    isHuge,
    true,
    async () => {
      const root = await sourceDir(params.dataRoot, params.dieId, params.manifest.id);
      const targetTiles = path.join(root, "tiles");
      const existingTiles = await countTileFiles(targetTiles, params.manifest.tileFormat);
      state.completedTiles = Math.min(totalTiles, existingTiles);
      state.diskScanned = true;
      if (state.completedTiles >= totalTiles) {
        state.status = "completed";
        return;
      }

      // libvips writes the DZ tree with Win32 APIs that choke on the deeply
      // nested project path (CreateFile fails once the full tile path passes
      // MAX_PATH). Stage in the short OS temp directory and move the finished
      // tiles into the project cache afterwards. Node's fs handles the long
      // destination path, and mergePrebuiltTiles handles cross-volume moves.
      const stagingRoot = await fs.mkdtemp(path.join(os.tmpdir(), "mca-pyr-"));
      const outputBase = path.join(stagingRoot, "pyramid.dz");
      const generatedTiles = path.join(stagingRoot, "pyramid_files");
      const label = `${params.dieId}/${params.manifest.id}`;
      state.status = "generating";
      state.stagingRoot = stagingRoot;
      try {
        console.log(`[overlay-prebuild:${label}] started full pyramid`);
        const image = sharp(params.manifest.originalPath, {
          limitInputPixels: false,
          sequentialRead: true
        });
        if (params.manifest.tileFormat === "png") {
          image.png({ compressionLevel: 6 });
        } else {
          image.jpeg({ quality: 85, chromaSubsampling: "4:2:0" });
        }
        await image
          .tile({ size: params.manifest.tileSize, layout: "dz", depth: "onetile" })
          .toFile(outputBase);
        const merged = await mergePrebuiltTiles(
          generatedTiles,
          targetTiles,
          params.manifest.tileFormat
        );
        // The staged pyramid is not the live cache. Count what actually landed
        // in `tiles/` before claiming completion; a failed rename/copy or an
        // unexpected libvips filename must leave the source marked incomplete.
        const actualTiles = await countTileFiles(targetTiles, params.manifest.tileFormat);
        state.completedTiles = Math.min(totalTiles, actualTiles);
        if (merged === 0 || state.completedTiles < totalTiles) {
          throw new Error(
            `only ${state.completedTiles}/${totalTiles} tiles were moved into the live cache`
          );
        }
        state.status = "completed";
        console.log(`[overlay-prebuild:${label}] completed full pyramid`);
      } catch (error) {
        await markPrebuildFailed(params, state);
        throw error;
      } finally {
        state.stagingRoot = null;
        await fs.rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
      }
    },
    () =>
      !pausedOverlayDieIds.has(params.dieId) &&
      !deletedOverlaySources.has(overlayPrebuildKey(params.dieId, params.manifest.id))
  ).then(() => undefined);
}

/** Queue full overlay prebuild for every source of one project. */
export async function enqueueOverlayPrebuilds(dataRoot: string, dieId: string): Promise<void> {
  const manifests = await listFullManifests(dataRoot, dieId);
  for (const manifest of manifests) {
    void preGenerateFullPyramid({ dataRoot, dieId, manifest }).catch((error) => {
      console.warn(`[overlay-prebuild:${dieId}/${manifest.id}] failed`, error);
    });
  }
}

export function pauseOverlayPrebuilds(dieId: string): void {
  pausedOverlayDieIds.add(dieId);
}

export async function resumeOverlayPrebuilds(dataRoot: string, dieId: string): Promise<void> {
  pausedOverlayDieIds.delete(dieId);
  await enqueueOverlayPrebuilds(dataRoot, dieId);
  drainTileGenerationQueue();
}

export async function getOverlayTileProgress(
  dataRoot: string,
  dieId: string
): Promise<OverlayTileProgress> {
  const manifests = await listFullManifests(dataRoot, dieId);
  const isPaused = pausedOverlayDieIds.has(dieId);
  const sources: OverlayTileSourceProgress[] = await Promise.all(manifests.map(async (manifest) => {
    const key = overlayPrebuildKey(dieId, manifest.id);
    const totalTiles = totalTilesForManifest(manifest);
    let state = overlayPrebuildStates.get(key);
    if (!state) {
      state = {
        status: "queued",
        completedTiles: 0,
        totalTiles,
        stagingRoot: null,
        diskScanned: false
      };
      overlayPrebuildStates.set(key, state);
    }
    if (!state.diskScanned) {
      state.completedTiles = Math.min(
        totalTiles,
        await countTileFiles(path.join(await sourceDir(dataRoot, dieId, manifest.id), "tiles"), manifest.tileFormat)
      );
      state.diskScanned = true;
      if (totalTiles > 0 && state.completedTiles >= totalTiles) state.status = "completed";
    }
    let completedTiles = state.completedTiles;
    // Staging belongs to a different directory: it can show progress, but it
    // must never turn a failed merge into "100% complete".
    if (state.stagingRoot && state.status !== "failed") {
      const stagedTiles = await countTileFiles(
        path.join(state.stagingRoot, "pyramid_files"),
        manifest.tileFormat === "jpg" ? "jpeg" : "png"
      );
      completedTiles = Math.max(completedTiles, Math.min(totalTiles, stagedTiles));
    }
    const status: OverlayTileSourceProgress["status"] =
      isPaused
        ? "paused"
        : state.status === "failed"
        ? "queued"
        : totalTiles > 0 && completedTiles >= totalTiles
        ? "completed"
        : state.status === "generating"
        ? "generating"
        : "queued";
    return {
      id: manifest.id,
      name: manifest.name,
      completedTiles,
      totalTiles,
      percentage: totalTiles === 0 ? 0 : (completedTiles / totalTiles) * 100,
      status
    };
  }));
  const completedTiles = sources.reduce((sum, source) => sum + source.completedTiles, 0);
  const totalTiles = sources.reduce((sum, source) => sum + source.totalTiles, 0);
  return {
    completedTiles,
    totalTiles,
    percentage: totalTiles === 0 ? 0 : (completedTiles / totalTiles) * 100,
    isPaused,
    sources
  };
}

function overlayPrebuildKey(dieId: string, sourceId: string): string {
  return `${dieId}/${sourceId}`;
}

function totalTilesForManifest(manifest: OverlayImageManifest): number {
  return manifest.levels.reduce((sum, level) => sum + level.columns * level.rows, 0);
}

const TILE_RELATIVE_NAME = /^\d+\/\d+_\d+$/;

/**
 * Count only files that the `/tiles/:z/:x/:y` contract can actually serve and
 * that are non-empty. A truncated file left by a killed libvips run used to
 * count as "done" and kept the card stuck at 100% with blurry areas.
 */
async function countTileFiles(root: string, extension: string): Promise<number> {
  const ext = extension.toLowerCase();
  // Only the exact extension the `/tiles/:z/:x/:y` endpoint serves counts.
  const expected = new Set([`.${ext}`]);
  async function walk(dir: string): Promise<number> {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
      throw error;
    }
    let count = 0;
    for (const entry of entries) {
      const entryPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        count += await walk(entryPath);
        continue;
      }
      if (!entry.isFile() || !expected.has(path.extname(entry.name).toLowerCase())) continue;
      const relative = path.relative(root, entryPath).replace(/\\/g, "/");
      const withoutExt = relative.slice(0, -path.extname(relative).length);
      if (!TILE_RELATIVE_NAME.test(withoutExt)) continue;
      const stat = await fs.stat(entryPath);
      if (stat.size > 0) count += 1;
    }
    return count;
  }
  return walk(root);
}

/** Move staged tiles into the live cache; return how many files landed. */
async function mergePrebuiltTiles(
  generatedRoot: string,
  targetRoot: string,
  tileFormat: TileFormat
): Promise<number> {
  const files = await collectFiles(generatedRoot);
  let merged = 0;
  for (const sourcePath of files) {
    let relative = path.relative(generatedRoot, sourcePath).replace(/\\/g, "/");
    // Skip libvips metadata. Live cache contains only files addressable by the
    // existing /tiles/:z/:x/:y URL contract.
    if (!/^\d+\/\d+_\d+\.(?:jpeg|png)$/i.test(relative)) continue;
    // libvips names JPEG tiles .jpeg, while the existing MMO cache contract
    // uses .jpg. Keep every current URL and manifest compatible.
    if (tileFormat === "jpg" && relative.toLowerCase().endsWith(".jpeg")) {
      relative = `${relative.slice(0, -4)}jpg`;
    }
    const stat = await fs.stat(sourcePath);
    if (stat.size <= 0) throw new Error(`Empty staged tile: ${relative}`);
    const targetPath = path.join(targetRoot, relative);
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    // A non-empty existing tile is already good; a zero-byte file left by a
    // killed run must be replaced by the freshly staged one.
    let targetReady = false;
    try {
      targetReady = (await fs.stat(targetPath)).size > 0;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (!targetReady) {
      await fs.rm(targetPath, { force: true });
      try {
        await fs.rename(sourcePath, targetPath);
      } catch (moveError) {
        // Staging lives in os.tmpdir(); if that is another volume from the
        // project data root, rename() reports EXDEV. Copy + unlink there.
        if ((moveError as NodeJS.ErrnoException).code !== "EXDEV") throw moveError;
        await fs.copyFile(sourcePath, targetPath);
        await fs.rm(sourcePath, { force: true });
      }
    }
    merged += 1;
  }
  return merged;
}

async function collectFiles(root: string): Promise<string[]> {
  const entries = await fs.readdir(root, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const entryPath = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...await collectFiles(entryPath));
    else if (entry.isFile()) files.push(entryPath);
  }
  return files;
}

/**
 * Delete one overlay source for everyone: a tiled source's folder (original,
 * manifest, tiles) or a legacy flat file, plus its cached preview. A prebuild
 * still running for it is stopped, and its folder removed again once it
 * settles (tile writes may recreate it). Returns false when nothing matched.
 */
export async function deleteOverlaySource(dataRoot: string, dieId: string, id: string): Promise<boolean> {
  assertSafeId(dieId);
  const { dir: projectDir } = await resolveProjectDir(dataRoot, dieId);
  const preview = path.join(projectDir, "previews", `overlay-${path.basename(id)}.4096.jpg`);
  if (SAFE_ID.test(id)) {
    const dir = await sourceDir(dataRoot, dieId, id);
    if (!(await readManifest(dataRoot, dieId, id))) return false;
    const key = overlayPrebuildKey(dieId, id);
    deletedOverlaySources.add(key);
    overlayPrebuildStates.delete(key);
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(preview, { force: true });
    const running = pendingPyramidPrebuilds.get(key);
    if (running) {
      void running
        .catch(() => {})
        .then(() => fs.rm(dir, { recursive: true, force: true }))
        .catch(() => {});
    }
    return true;
  }
  const safeName = path.basename(id);
  if (safeName !== id || !/\.(png|jpe?g|webp)$/i.test(safeName)) return false;
  try {
    await fs.rm(path.join(await dieOverlayDir(dataRoot, dieId), safeName));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  await fs.rm(preview, { force: true });
  return true;
}

export function createOverlayImagesRouter(config: { dataRoot: string }) {
  const router = Router();
  const upload = multer({ dest: path.join(config.dataRoot, "tmp") });

  router.get("/api/dies/:dieId/overlay-images/list", async (request, response, next) => {
    try {
      const dieId = String(request.params.dieId);
      const personal = await listManifests(config.dataRoot, dieId);
      const legacy = await listLegacyFiles(config.dataRoot, dieId);
      response.json({ images: [...legacy, ...personal] });
    } catch (error) {
      next(error);
    }
  });

  // Rebuild/resume the complete disk cache for imported projects created before
  // full overlay prebuild was enabled. Requests return immediately; the shared
  // background pool performs sources one at a time for huge originals.
  router.post("/api/dies/:dieId/overlay-images/prebuild", async (request, response, next) => {
    try {
      const dieId = String(request.params.dieId);
      const manifests = await listFullManifests(config.dataRoot, dieId);
      for (const manifest of manifests) {
        void preGenerateFullPyramid({ dataRoot: config.dataRoot, dieId, manifest }).catch((error) => {
          console.warn(`[overlay-prebuild:${dieId}/${manifest.id}] failed`, error);
        });
      }
      response.status(202).json({ ok: true, sources: manifests.length });
    } catch (error) {
      next(error);
    }
  });

  router.post(
    "/api/dies/:dieId/overlay-images/upload",
    upload.single("file"),
    async (request, response, next) => {
      const tempFile = request.file;
      try {
        if (!tempFile) {
          response.status(400).json({ error: "No file uploaded" });
          return;
        }
        const unsupported = { error: OVERLAY_FORMAT_ERROR };
        if (
          !SUPPORTED_MIME_TYPES.has(tempFile.mimetype) &&
          !SUPPORTED_EXTENSIONS.test(tempFile.originalname)
        ) {
          response.status(400).json(unsupported);
          return;
        }
        const dieId = String(request.params.dieId);
        const requestedFormat = String(request.query.tileFormat ?? "");
        const tileFormat =
          requestedFormat === "jpg" || requestedFormat === "png" || requestedFormat === "qoi"
            ? (requestedFormat as TileFormat)
            : undefined;
        let manifest: OverlayImageManifest;
        try {
          manifest = await importOverlayImage({
            dataRoot: config.dataRoot,
            dieId,
            filePath: tempFile.path,
            originalFilename: tempFile.originalname,
            mimeType: tempFile.mimetype,
            size: tempFile.size,
            tileFormat
          });
        } catch (error) {
          if (error instanceof UnsupportedOverlayFormatError) {
            response.status(400).json(unsupported);
            return;
          }
          if (error instanceof BmpDecodeError) {
            response.status(400).json({ error: error.message });
            return;
          }
          throw error;
        }
        // Start preview preparation only after an idle grace period. This gives
        // the UI time to issue its first interactive requests, which must always
        // obtain the worker slots ahead of background coarse generation.
        setTimeout(() => {
          void preGenerateFullPyramid({
            manifest,
            dataRoot: config.dataRoot,
            dieId
          }).catch((error) => {
            console.warn("Failed to pre-generate overlay tile pyramid", error);
          });
        }, 750);
        response.status(201).json({ image: toListItem(manifest) });
      } catch (error) {
        if (tempFile) await fs.rm(tempFile.path, { force: true }).catch(() => {});
        next(error);
      }
    }
  );

  // Insert an existing image-library asset (global or project scope) as a new
  // overlay source. The original bytes pass through the normal overlay import
  // pipeline and are archived into the project library for ZIP portability.
  router.post("/api/dies/:dieId/overlay-images/from-library", async (request, response, next) => {
    let tempFile: string | null = null;
    try {
      const dieId = String(request.params.dieId);
      if (!SAFE_ID.test(dieId)) {
        response.status(400).json({ error: "Invalid project id" });
        return;
      }
      const body = (request.body ?? {}) as Record<string, unknown>;
      const assetId = typeof body.assetId === "string" ? body.assetId : "";
      const scope = body.scope === "global" ? "global" : "project";
      const requestedName = typeof body.name === "string" ? body.name.trim().slice(0, 160) : "";
      if (!(await readDieRecord(config.dataRoot, dieId).then(() => true, () => false))) {
        response.status(404).json({ error: "Project not found" });
        return;
      }
      const root = scope === "global" ? globalLibraryDir(config.dataRoot) : await projectLibraryDir(config.dataRoot, dieId);
      const found = await readLibraryAsset(root, assetId);
      if (!found) {
        response.status(404).json({ error: "Library image not found" });
        return;
      }
      const ext = path.extname(found.filePath) || ".png";
      tempFile = path.join(config.dataRoot, "tmp", `from-library-${crypto.randomUUID()}${ext}`);
      await fs.mkdir(path.dirname(tempFile), { recursive: true });
      await fs.copyFile(found.filePath, tempFile);
      const stat = await fs.stat(tempFile);
      const originalFilename = requestedName
        ? `${requestedName.replace(/\.[^.]+$/, "")}${path.extname(found.asset.originalFilename) || ext}`
        : found.asset.originalFilename;
      const manifest = await importOverlayImage({
        dataRoot: config.dataRoot,
        dieId,
        filePath: tempFile,
        originalFilename,
        mimeType: `image/${found.format === "jpeg" ? "jpeg" : found.format}`,
        size: stat.size
      });
      tempFile = null;
      response.status(201).json({ image: toListItem(manifest) });
    } catch (error) {
      if (tempFile) await fs.rm(tempFile, { force: true }).catch(() => undefined);
      if (error instanceof UnsupportedOverlayFormatError) {
        response.status(400).json({ error: OVERLAY_FORMAT_ERROR });
        return;
      }
      next(error);
    }
  });

  router.patch("/api/dies/:dieId/overlay-images/:id", async (request, response, next) => {
    try {
      const { dieId, id } = request.params;
      if (!SAFE_ID.test(dieId) || !SAFE_ID.test(id)) {
        response.status(400).json({ error: "Invalid id" });
        return;
      }
      const manifest = await readManifest(config.dataRoot, dieId, id);
      if (!manifest) {
        response.status(404).json({ error: "Overlay image not found or not editable" });
        return;
      }
      const body = (request.body ?? {}) as { purpose?: unknown };
      if (body.purpose !== undefined && body.purpose !== null && typeof body.purpose !== "string") {
        response.status(400).json({ error: "purpose must be a string or null" });
        return;
      }
      const raw = typeof body.purpose === "string" ? body.purpose.trim() : "";
      // An empty string / "auto" clears the explicit value; "none" is kept as
      // an explicit suppression of the name heuristic.
      manifest.purpose = raw && raw.toLowerCase() !== "auto" ? raw.slice(0, 80) : null;
      manifest.updatedAt = new Date().toISOString();
      await writeManifest(config.dataRoot, dieId, manifest);
      response.json({ image: toListItem(manifest) });
    } catch (error) {
      next(error);
    }
  });

  router.get("/api/dies/:dieId/overlay-images/:id/tiles/:z/:x/:y", async (request, response, next) => {
    try {
      const { dieId, id, z, x, y } = request.params;
      if (!SAFE_ID.test(id) || ![z, x, y].every((part) => /^\d+$/.test(part))) {
        response.status(400).json({ error: "Invalid tile coordinates" });
        return;
      }
      const manifest = await readManifest(config.dataRoot, dieId, id);
      if (!manifest) {
        response.status(404).json({ error: "Overlay image not found" });
        return;
      }
      const requestStartedAt = Date.now();
      const requestedPriority = Number(request.query.p ?? 0);
      // Browser priority includes a monotonically increasing viewport epoch.
      // Do not clamp it: a fresh viewport must outrank stale queued work.
      const priority = Number.isFinite(requestedPriority)
        ? Math.round(requestedPriority)
        : 0;
      const tile = await ensureTile({
        manifest,
        dataRoot: config.dataRoot,
        dieId,
        z: Number(z),
        x: Number(x),
        y: Number(y),
        priority
      });
      const requestMs = Date.now() - requestStartedAt;
      response.setHeader("Cache-Control", "private, max-age=31536000, immutable");
      response.setHeader("X-Tile-Cache", tile.cache);
      response.setHeader("X-Tile-Queue-Ms", String(tile.queueMs));
      response.setHeader("X-Tile-Generation-Ms", String(tile.generationMs));
      response.setHeader(
        "Server-Timing",
        `tile;dur=${requestMs}, queue;dur=${tile.queueMs}, generate;dur=${tile.generationMs}`
      );
      // sendFile's content-type sniffing does not know QOI.
      if (manifest.tileFormat === "qoi") response.type("image/qoi");
      response.sendFile(tile.tilePath);
    } catch (error) {
      if (error instanceof Error && /Tile (coordinates|outside)/.test(error.message)) {
        response.status(404).json({ error: "Tile not found" });
        return;
      }
      next(error);
    }
  });

  router.get("/api/dies/:dieId/overlay-images/:id/original", async (request, response, next) => {
    try {
      const originalPath = await resolveOverlayOriginalPath({
        dataRoot: config.dataRoot,
        dieId: request.params.dieId,
        sourceId: request.params.id
      });
      if (!originalPath) {
        response.status(404).json({ error: "Overlay image not found" });
        return;
      }
      // Serve a downscaled cached JPEG; the IC Package view only ever shows
      // the overlay as a ≤4096px background, so the full original (which can
      // be tens of thousands of pixels) never has to reach the browser.
      const { dir: projectDir } = await resolveProjectDir(config.dataRoot, request.params.dieId);
      const previewPath = await ensurePreviewImage({
        sourcePath: originalPath,
        cachePath: path.join(
          projectDir,
          "previews",
          `overlay-${request.params.id}.4096.jpg`
        )
      });
      response.setHeader("Cache-Control", "public, max-age=86400");
      response.type("image/jpeg");
      response.sendFile(previewPath);
    } catch (error) {
      next(error);
    }
  });

  router.delete("/api/dies/:dieId/overlay-images/:id", async (request, response, next) => {
    try {
      const deleted = await deleteOverlaySource(config.dataRoot, request.params.dieId, request.params.id);
      if (!deleted) {
        response.status(404).json({ error: "Overlay image not found" });
        return;
      }
      response.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  // Backward-compatible legacy original route.  New tiled sources must use
  // `/:id/original`; do not let arbitrary filenames escape this directory.
  router.get("/api/dies/:dieId/overlay-images/:filename", async (request, response, next) => {
    try {
      const { dieId, filename } = request.params;
      const safeName = path.basename(filename);
      if (safeName !== filename || !/\.(png|jpe?g|webp)$/i.test(safeName)) {
        response.status(400).json({ error: "Invalid filename" });
        return;
      }
      const filePath = path.join(await dieOverlayDir(config.dataRoot, dieId), safeName);
      await fs.access(filePath);
      response.sendFile(filePath);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
