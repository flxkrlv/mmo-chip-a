/**
 * Composite DIE preview (Gate 6).
 *
 * One deterministic JPEG showing the whole work area: the die base photo at
 * its native size, plus every overlay source at (0, 0) native dimensions, in
 * a fixed visibility order. Used by `/api/dies/:id/image` (library cards).
 *
 * Cache key covers every input that can change the picture, so uploads,
 * deletes, renames, resizes and policy bumps all invalidate naturally.
 */
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import sharp, { type OverlayOptions } from "sharp";
import { listManifests, resolveOverlayOriginalPath } from "./api/overlayImages.js";
import { ensurePreviewImage } from "./imagePreview.js";
import { getSourceLevels, openSourceLevel } from "./dieImport/tiffPyramid.js";
import { readQoiFile, readQoiHeaderFromFile } from "./qoiImage.js";
import type { DieRecord } from "./types.js";

// Cards render at ~220 CSS px (≈440 device px at 2x); 512 keeps that crisp.
export const DIE_PREVIEW_MAX_EDGE = 512;
export const DIE_PREVIEW_POLICY_VERSION = 1;
const BACKGROUND = { r: 18, g: 18, b: 20 };
const ALPHA_CACHE_MAX_EDGE = 1024;
const LEGACY_FILE = /\.(png|jpe?g|webp)$/i;

async function resolveBaseOriginal(record: DieRecord, projectDir: string): Promise<string | null> {
  const originalDir = path.join(projectDir, "original");
  try {
    const files = await fs.readdir(originalDir);
    const wanted = record.originalPath ? path.basename(record.originalPath) : null;
    const pick =
      wanted && files.includes(wanted)
        ? wanted
        : files.find((file) => /\.(png|jpe?g|webp|tiff?)$/i.test(file)) ?? files[0];
    if (pick) return path.join(originalDir, pick);
  } catch {
    // Fall through to the recorded absolute path.
  }
  if (record.originalPath && await fs.access(record.originalPath).then(() => true, () => false)) {
    return record.originalPath;
  }
  return null;
}

async function listLegacyFiles(overlayDir: string): Promise<Array<{ name: string; filePath: string; mtimeMs: number; size: number }>> {
  try {
    const entries = await fs.readdir(overlayDir, { withFileTypes: true });
    const files = await Promise.all(
      entries
        .filter((entry) => entry.isFile() && LEGACY_FILE.test(entry.name))
        .map(async (entry) => {
          const filePath = path.join(overlayDir, entry.name);
          const stat = await fs.stat(filePath).catch(() => null);
          return stat ? { name: entry.name, filePath, mtimeMs: stat.mtimeMs, size: stat.size } : null;
        })
    );
    return files
      .filter((item): item is { name: string; filePath: string; mtimeMs: number; size: number } => item !== null)
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

/**
 * Returns the cached composite preview path, or null when there is nothing to
 * show (no base original and no overlay sources).
 */
export async function ensureDiePreview(params: {
  dataRoot: string;
  dieId: string;
  record: DieRecord;
  projectDir: string;
  /** Resolved overlay directory (folder projects keep it inside projectDir). */
  overlayDir?: string;
}): Promise<string | null> {
  const { dataRoot, dieId, record, projectDir } = params;

  const basePath = await resolveBaseOriginal(record, projectDir);
  const manifests = (await listManifests(dataRoot, dieId))
    .slice()
    .sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt) ||
      a.id.localeCompare(b.id)
    );
  const overlayDir = params.overlayDir ?? path.join(projectDir, "overlays");
  const legacy = await listLegacyFiles(overlayDir);
  if (!basePath && manifests.length === 0 && legacy.length === 0) return null;

  const nativeLevel = record.levels?.[record.maxZoomLevel];
  const baseW = Math.max(1, nativeLevel?.width ?? record.width);
  const baseH = Math.max(1, nativeLevel?.height ?? record.height);
  let canvasWidth = Math.max(
    1,
    ...(basePath ? [baseW] : []),
    ...manifests.map((source) => source.width || 0)
  );
  let canvasHeight = Math.max(
    1,
    ...(basePath ? [baseH] : []),
    ...manifests.map((source) => source.height || 0)
  );
  if (legacy.length > 0) {
    // Legacy flat files have no manifest dimensions; read them once.
    for (const file of legacy) {
      const meta = await sharp(file.filePath).metadata().catch(() => null);
      const w = meta?.width ?? 0;
      const h = meta?.height ?? 0;
      if (w > 0) canvasWidth = Math.max(canvasWidth, w);
      if (h > 0) canvasHeight = Math.max(canvasHeight, h);
    }
  }

  const baseStat = basePath ? await fs.stat(basePath).catch(() => null) : null;
  const identity = {
    dieId: record.id,
    canvasWidth,
    canvasHeight,
    previewMaxEdge: DIE_PREVIEW_MAX_EDGE,
    policyVersion: DIE_PREVIEW_POLICY_VERSION,
    base: basePath
      ? {
          name: path.basename(basePath),
          mtimeMs: baseStat?.mtimeMs ?? 0,
          size: baseStat?.size ?? 0
        }
      : null,
    manifests: manifests.map((source) => ({
      id: source.id,
      name: source.name,
      updatedAt: source.updatedAt,
      width: source.width,
      height: source.height,
      hasAlpha: source.hasAlpha,
      tileFormat: source.tileFormat,
      originalBasename: path.basename(source.originalFilename || "")
    })),
    legacy: legacy.map((file) => ({ name: file.name, mtimeMs: file.mtimeMs, size: file.size }))
  };
  const hash = crypto.createHash("sha1").update(JSON.stringify(identity)).digest("hex").slice(0, 20);
  const target = path.join(projectDir, "previews", `die-${hash}.${DIE_PREVIEW_MAX_EDGE}.jpg`);
  try {
    const stat = await fs.stat(target);
    if (stat.size > 0) return target;
  } catch {
    // Not cached yet — render below.
  }

  const scale = Math.min(1, DIE_PREVIEW_MAX_EDGE / Math.max(canvasWidth, canvasHeight));
  const outWidth = Math.max(1, Math.round(canvasWidth * scale));
  const outHeight = Math.max(1, Math.round(canvasHeight * scale));
  const layers: OverlayOptions[] = [];
  const previewDir = path.join(projectDir, "previews");

  if (basePath) {
    const basePreview = await ensurePreviewImage({
      sourcePath: basePath,
      cachePath: path.join(previewDir, `${path.parse(basePath).name}.4096.jpg`)
    });
    const width = Math.max(1, Math.round(baseW * scale));
    const height = Math.max(1, Math.round(baseH * scale));
    layers.push({
      input: await sharp(basePreview).resize(width, height, { fit: "fill" }).toBuffer(),
      left: 0,
      top: 0
    });
  }

  for (const source of manifests) {
    if (source.width <= 0 || source.height <= 0) continue;
    const original = await resolveOverlayOriginalPath({ dataRoot, dieId, sourceId: source.id });
    if (!original) continue;
    const isQoi = Boolean(await readQoiHeaderFromFile(original).catch(() => null));
    let preview: string;
    if (source.hasAlpha || isQoi) {
      preview = await ensureAlphaPreview({
        sourcePath: original,
        cachePath: path.join(previewDir, `overlay-${source.id}.${ALPHA_CACHE_MAX_EDGE}.alpha.png`),
        isQoi
      });
    } else {
      preview = await ensurePreviewImage({
        sourcePath: original,
        cachePath: path.join(previewDir, `overlay-${source.id}.4096.jpg`)
      });
    }
    const width = Math.max(1, Math.round(source.width * scale));
    const height = Math.max(1, Math.round(source.height * scale));
    layers.push({
      input: await sharp(preview).resize(width, height, { fit: "fill" }).toBuffer(),
      left: 0,
      top: 0
    });
  }

  for (const file of legacy) {
    const meta = await sharp(file.filePath).metadata().catch(() => null);
    if (!meta?.width || !meta.height) continue;
    const isQoi = false;
    const preview = await ensureAlphaPreview({
      sourcePath: file.filePath,
      cachePath: path.join(previewDir, `legacy-${crypto.createHash("sha1").update(file.name).digest("hex").slice(0, 12)}.${ALPHA_CACHE_MAX_EDGE}.png`),
      isQoi,
      forceAlpha: true
    });
    const width = Math.max(1, Math.round(meta.width * scale));
    const height = Math.max(1, Math.round(meta.height * scale));
    layers.push({
      input: await sharp(preview).resize(width, height, { fit: "fill" }).toBuffer(),
      left: 0,
      top: 0
    });
  }

  await fs.mkdir(previewDir, { recursive: true });
  const temp = `${target}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    await sharp({
      create: { width: outWidth, height: outHeight, channels: 3, background: BACKGROUND }
    })
      .composite(layers)
      .jpeg({ quality: 88 })
      .toFile(temp);
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }

  // Drop stale composites for this DIE; best-effort, keep the fresh one.
  try {
    for (const entry of await fs.readdir(previewDir)) {
      if (!/^die-[a-f0-9]+\.\d+\.jpg$/.test(entry)) continue;
      const full = path.join(previewDir, entry);
      if (full !== target) await fs.rm(full, { force: true }).catch(() => undefined);
    }
  } catch {
    // Cleanup is optional.
  }
  return target;
}

async function ensureAlphaPreview(params: {
  sourcePath: string;
  cachePath: string;
  isQoi: boolean;
  forceAlpha?: boolean;
}): Promise<string> {
  const maxEdge = DIE_PREVIEW_MAX_EDGE * 2;
  try {
    const [sourceStat, cacheStat] = await Promise.all([
      fs.stat(params.sourcePath),
      fs.stat(params.cachePath)
    ]);
    if (cacheStat.size > 0 && cacheStat.mtimeMs >= sourceStat.mtimeMs) return params.cachePath;
  } catch {
    // Generate below.
  }
  await fs.mkdir(path.dirname(params.cachePath), { recursive: true });
  const temp = `${params.cachePath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    let pipeline: sharp.Sharp;
    if (params.isQoi) {
      const decoded = await readQoiFile(params.sourcePath);
      const pixels = Buffer.from(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength);
      pipeline = sharp(pixels, {
        raw: { width: decoded.width, height: decoded.height, channels: 4 },
        limitInputPixels: false
      });
    } else {
      // Alpha sources are typically small; for pyramidal TIFFs start from the
      // stored level that still covers the preview edge to avoid decoding 40k px.
      const level = /\.tiff?$/i.test(params.sourcePath)
        ? (await getSourceLevels(params.sourcePath).catch(() => []))
            .filter((entry) => Math.max(entry.width, entry.height) >= ALPHA_CACHE_MAX_EDGE)
            .at(-1) ?? null
        : null;
      pipeline = openSourceLevel(params.sourcePath, level, {
        limitInputPixels: false,
        sequentialRead: true
      });
    }
    await pipeline
      .resize({
        width: ALPHA_CACHE_MAX_EDGE,
        height: ALPHA_CACHE_MAX_EDGE,
        fit: "inside",
        withoutEnlargement: true,
        kernel: sharp.kernel.lanczos3
      })
      .ensureAlpha()
      .png()
      .toFile(temp);
    await fs.rename(temp, params.cachePath);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
  return params.cachePath;
}
