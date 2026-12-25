/**
 * Lazy tile pyramid for Image Library assets (Image Workspace zoom detail).
 *
 * The library preview endpoint only serves a <=1024 px JPEG, which is fine
 * for pickers and the fit-view fallback but too coarse to inspect pattern
 * edges while aligning two 12000 px images. Each asset gets the same lazy
 * 512 px tile pyramid scheme the overlay sources already use:
 *
 *   <libraryRoot>/tiles/<assetId>/pyramid.tif    (one-time lossless tiled TIFF)
 *   <libraryRoot>/tiles/<assetId>/<z>/<x>_<y>.png (cut from the stored levels)
 *
 * Cost is bounded by construction: the pyramid is built once per asset in a
 * single global slot (a 12201 x 5896 RGBA decode is ~290 MB), tile cuts run
 * through a small shared pool and read only their region from the tiled TIFF,
 * pending work is deduplicated, and `invalidateLibraryTiles` bumps an epoch so
 * a deleted asset can never resurrect stale tiles.
 *
 * The cache lives under `tiles/` beside the library index and never travels in
 * a project ZIP (projectIO only archives `<sha256>.<ext>` originals + index).
 */
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import type { ImageLibraryAsset, ImageLibraryFormat } from "shared/imageLibrary";
import { buildLevels } from "./dieImport/importer.js";
import { extractForScale } from "./dieImport/tiffPyramid.js";
import { qoiToPyramidalTiff, sharpToPyramidalTiff } from "./qoiImage.js";

// libvips' file cache keeps TIFF handles open on Windows, which makes the
// deleted asset's pyramid.tif un-unlinkable (EBUSY) and resurrection-free
// invalidation impossible. Tile pyramids are read once per cut; keep no
// open file handles between operations.
sharp.cache({ files: 0 });

export const LIBRARY_TILE_SIZE = 512;
export const LIBRARY_TILE_FORMAT = "png" as const;

export interface LibraryTileManifest {
  id: string;
  width: number;
  height: number;
  tileSize: number;
  tileFormat: typeof LIBRARY_TILE_FORMAT;
  maxZoomLevel: number;
  levels: ReturnType<typeof buildLevels>;
}

export interface ResolvedLibraryAsset {
  asset: ImageLibraryAsset;
  filePath: string;
  format: ImageLibraryFormat;
}

export interface LibraryTileResult {
  tilePath: string;
  cache: "disk" | "generated";
  queueMs: number;
  generationMs: number;
}

export class LibraryTileGoneError extends Error {
  constructor() {
    super("Image library asset no longer exists");
  }
}

/** Clamp to a small pool; decodes are large so default to 2 cuts at a time. */
const MAX_CONCURRENT_LIBRARY_TILE_CUTS = Math.max(
  1,
  Math.min(4, Number(process.env.LIBRARY_TILE_CONCURRENCY ?? 0) || 2)
);
const MAX_CONCURRENT_PYRAMID_BUILDS = 1;

export function libraryTilesDir(root: string, assetId: string): string {
  return path.join(root, "tiles", assetId);
}

function pyramidPathFor(root: string, assetId: string): string {
  return path.join(libraryTilesDir(root, assetId), "pyramid.tif");
}

function tilePathFor(root: string, assetId: string, z: number, x: number, y: number): string {
  return path.join(libraryTilesDir(root, assetId), String(z), `${x}_${y}.${LIBRARY_TILE_FORMAT}`);
}

export function createLibraryTileManifest(asset: ImageLibraryAsset): LibraryTileManifest {
  const width = Math.max(1, Math.floor(asset.width));
  const height = Math.max(1, Math.floor(asset.height));
  const maxDimension = Math.max(width, height);
  const maxZoomLevel = Math.max(0, Math.ceil(Math.log2(maxDimension / LIBRARY_TILE_SIZE)));
  return {
    id: asset.id,
    width,
    height,
    tileSize: LIBRARY_TILE_SIZE,
    tileFormat: LIBRARY_TILE_FORMAT,
    maxZoomLevel,
    levels: buildLevels(width, height, LIBRARY_TILE_SIZE, maxZoomLevel)
  };
}

// ── Epochs (deletion fence) ──────────────────────────────────────

const epochs = new Map<string, number>();

function epochKey(root: string, assetId: string): string {
  return `${path.resolve(root)}|${assetId}`;
}

/**
 * Bump the asset's epoch and drop its cache directory. Any pyramid build or
 * tile cut still in flight observes the new epoch and removes its output
 * instead of writing stale files back into the deleted asset's directory.
 */
export async function invalidateLibraryTiles(root: string, assetId: string): Promise<void> {
  const key = epochKey(root, assetId);
  epochs.set(key, (epochs.get(key) ?? 0) + 1);
  const dir = libraryTilesDir(root, assetId);
  // Windows may keep a just-closed decode handle busy for a moment; retry
  // with backoff so a deleted asset never leaves readable tiles behind.
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      await fs.rm(dir, { recursive: true, force: true });
      return;
    } catch {
      if (attempt === 5) return;
      await new Promise((resolve) => setTimeout(resolve, 20 * 2 ** attempt));
    }
  }
}

// ── Bounded queues ───────────────────────────────────────────────

interface QueuedWork {
  priority: number;
  sequence: number;
  run: () => void;
}

class BoundedQueue {
  private readonly pending: QueuedWork[] = [];
  private active = 0;
  private sequence = 0;

  constructor(private readonly maxConcurrent: number) {}

  run<T>(priority: number, work: () => Promise<T>): Promise<{ value: T; queueMs: number }> {
    const enqueuedAt = Date.now();
    return new Promise((resolve, reject) => {
      this.pending.push({
        priority,
        sequence: this.sequence++,
        run: () => {
          const startedAt = Date.now();
          const queueMs = startedAt - enqueuedAt;
          void work().then(
            (value) => resolve({ value, queueMs }),
            reject
          ).finally(() => {
            this.active -= 1;
            this.pump();
          });
        }
      });
      this.pending.sort((a, b) => b.priority - a.priority || a.sequence - b.sequence);
      this.pump();
    });
  }

  private pump(): void {
    while (this.active < this.maxConcurrent && this.pending.length > 0) {
      const next = this.pending.shift();
      if (!next) return;
      this.active += 1;
      next.run();
    }
  }
}

const pyramidQueue = new BoundedQueue(MAX_CONCURRENT_PYRAMID_BUILDS);
const tileCutQueue = new BoundedQueue(MAX_CONCURRENT_LIBRARY_TILE_CUTS);
const PENDING_PRIORITY = 1_000_000_000;

// Deduplicate identical in-flight work. Keyed by resolved root so the global
// and project scopes can hold the same SHA-256 asset id without colliding.
const pendingPyramids = new Map<string, Promise<string>>();
const pendingTiles = new Map<string, Promise<LibraryTileResult>>();

async function fileHasBytes(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

async function ensurePyramid(params: {
  root: string;
  resolved: ResolvedLibraryAsset;
  epochAt: number;
}): Promise<string> {
  const assetId = params.resolved.asset.id;
  const target = pyramidPathFor(params.root, assetId);
  if (await fileHasBytes(target)) return target;

  const key = `${epochKey(params.root, assetId)}|pyramid`;
  const existing = pendingPyramids.get(key);
  if (existing) return existing;

  const epochKeyValue = epochKey(params.root, assetId);
  const task = pyramidQueue
    .run(PENDING_PRIORITY, async () => {
      if (await fileHasBytes(target)) return target;
      if ((epochs.get(epochKeyValue) ?? 0) !== params.epochAt) throw new LibraryTileGoneError();
      await fs.mkdir(libraryTilesDir(params.root, assetId), { recursive: true });
      if (params.resolved.format === "qoi") {
        await qoiToPyramidalTiff(params.resolved.filePath, target);
      } else {
        await sharpToPyramidalTiff(params.resolved.filePath, target);
      }
      if ((epochs.get(epochKeyValue) ?? 0) !== params.epochAt) {
        await fs.rm(libraryTilesDir(params.root, assetId), { recursive: true, force: true }).catch(() => undefined);
        throw new LibraryTileGoneError();
      }
      return target;
    })
    .then(({ value }) => value)
    .finally(() => pendingPyramids.delete(key));
  pendingPyramids.set(key, task);
  return task;
}

async function cutTile(params: {
  root: string;
  resolved: ResolvedLibraryAsset;
  manifest: LibraryTileManifest;
  level: LibraryTileManifest["levels"][number];
  z: number;
  x: number;
  y: number;
  epochAt: number;
}): Promise<string> {
  const { root, resolved, manifest, level, z, x, y } = params;
  const assetId = resolved.asset.id;
  const target = tilePathFor(root, assetId, z, x, y);
  if (await fileHasBytes(target)) return target;

  const epochKeyValue = epochKey(root, assetId);
  const pyramid = await ensurePyramid({ root, resolved, epochAt: params.epochAt });
  if (await fileHasBytes(target)) return target;
  if ((epochs.get(epochKeyValue) ?? 0) !== params.epochAt) throw new LibraryTileGoneError();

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
      pyramid,
      level.scale,
      { left: sourceLeft, top: sourceTop, width: sourceWidth, height: sourceHeight },
      { limitInputPixels: false, sequentialRead: true }
    );
    await source
      .resize({ width, height, fit: "fill", kernel: sharp.kernel.lanczos2 })
      .png({ compressionLevel: 6 })
      .toFile(temp);
    if ((epochs.get(epochKeyValue) ?? 0) !== params.epochAt) throw new LibraryTileGoneError();
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
  if ((epochs.get(epochKeyValue) ?? 0) !== params.epochAt) {
    await fs.rm(target, { force: true }).catch(() => undefined);
    await fs.rm(libraryTilesDir(root, assetId), { recursive: true, force: true }).catch(() => undefined);
    throw new LibraryTileGoneError();
  }
  return target;
}

/**
 * Ensure one 512 px tile exists in the asset's cache and return its path.
 * Throws "Tile coordinates out of range" for bad z/x/y (route maps to 404)
 * and "Tile outside image" for degenerate rects.
 */
export async function ensureLibraryTile(params: {
  root: string;
  resolved: ResolvedLibraryAsset;
  z: number;
  x: number;
  y: number;
  priority?: number;
}): Promise<LibraryTileResult> {
  const { root, resolved, z, x, y } = params;
  const manifest = createLibraryTileManifest(resolved.asset);
  const level = manifest.levels[z];
  if (!level || !Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= level.columns || y >= level.rows) {
    throw new Error("Tile coordinates out of range");
  }
  const assetId = resolved.asset.id;
  const target = tilePathFor(root, assetId, z, x, y);
  if (await fileHasBytes(target)) {
    return { tilePath: target, cache: "disk", queueMs: 0, generationMs: 0 };
  }

  const key = `${epochKey(root, assetId)}|${z}/${x}/${y}`;
  const existing = pendingTiles.get(key);
  if (existing) return existing;

  const epochKeyValue = epochKey(root, assetId);
  const epochAt = epochs.get(epochKeyValue) ?? 0;
  const priority = Number.isFinite(params.priority) ? Math.round(params.priority ?? 0) : 0;
  const task = tileCutQueue
    .run(priority, async () => {
      const generationStartedAt = Date.now();
      const tilePath = await cutTile({ root, resolved, manifest, level, z, x, y, epochAt });
      return { tilePath, generationMs: Date.now() - generationStartedAt };
    })
    .then(({ value, queueMs }) => ({
      tilePath: value.tilePath,
      cache: "generated" as const,
      queueMs,
      generationMs: value.generationMs
    }))
    .finally(() => pendingTiles.delete(key));
  pendingTiles.set(key, task);
  return task;
}

/** Test hook: true while a pyramid build or tile cut for the asset is queued/running. */
export function hasPendingLibraryTileWork(root: string, assetId: string): boolean {
  const prefix = `${epochKey(root, assetId)}|`;
  for (const key of pendingPyramids.keys()) if (key.startsWith(prefix)) return true;
  for (const key of pendingTiles.keys()) if (key.startsWith(prefix)) return true;
  return false;
}
