/**
 * Image Library (Gate 6).
 *
 * Two isolated scopes:
 *   global  — `<dataRoot>/image-library/`
 *   project — `<projectDir>/image-library/` (managed and folder projects)
 *
 * Assets are keyed by the SHA-256 of the stored original bytes. The stored
 * original is never modified; thumbnails/previews are derivation caches.
 * Project-scope assets travel with project ZIPs; global assets do not.
 */
import crypto from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { Router, type Response } from "express";
import multer from "multer";
import sharp from "sharp";
import { ensurePreviewImage } from "./imagePreview.js";
import { readQoiFile, readQoiHeaderFromFile } from "./qoiImage.js";
import { listDieRecords, readDieRecord, writeJsonAtomic } from "./store.js";
import { bmpToPng, isBmp } from "./image/bmp.js";
import { resolveProjectDir } from "./projectLayout.js";
import {
  createLibraryTileManifest,
  ensureLibraryTile,
  invalidateLibraryTiles,
  LibraryTileGoneError
} from "./imageLibraryTiles.js";
import {
  IMAGE_LIBRARY_DEFAULT_COLLECTION,
  type ImageLibraryAsset,
  type ImageLibraryCollection,
  type ImageLibraryFormat,
  type ImageLibraryListQuery,
  type ImageLibraryListResponse,
  type ImageLibraryProvenance,
  type ImageLibraryProvenanceKind,
  type ImageLibrarySort,
  type ImageLibraryUsage,
  type ImageLibraryUsageRef
} from "shared/imageLibrary";

export const MAX_IMAGE_LIBRARY_UPLOAD_BYTES = 512 * 1024 * 1024;
export const IMAGE_LIBRARY_THUMBNAIL_MAX_EDGE = 320;
export const IMAGE_LIBRARY_PREVIEW_MAX_EDGE = 1024;

const ASSET_ID_PATTERN = /^[a-f0-9]{64}$/;
const COLLECTION_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,40}$/;
const SAFE_PROJECT_ID = /^[a-zA-Z0-9_-]+$/;

const FORMAT_BY_EXTENSION: Record<string, ImageLibraryFormat> = {
  png: "png",
  jpg: "jpeg",
  jpeg: "jpeg",
  webp: "webp",
  tif: "tiff",
  tiff: "tiff",
  qoi: "qoi"
};
const EXTENSION_BY_FORMAT: Record<ImageLibraryFormat, string> = {
  png: "png",
  jpeg: "jpg",
  webp: "webp",
  tiff: "tif",
  qoi: "qoi"
};
const MIME_BY_FORMAT: Record<ImageLibraryFormat, string> = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
  tiff: "image/tiff",
  qoi: "image/qoi"
};
const FORMAT_BY_DECODED: Record<string, ImageLibraryFormat> = {
  png: "png",
  jpeg: "jpeg",
  webp: "webp",
  tiff: "tiff"
};
const ALL_FORMATS = Object.keys(EXTENSION_BY_FORMAT) as ImageLibraryFormat[];
const SUPPORTED_FILE = /\.(?:png|jpe?g|webp|tiff?|qoi)$/i;

export interface ImageLibraryIndex {
  version: 1;
  collections: ImageLibraryCollection[];
  assets: ImageLibraryAsset[];
}

export interface LibraryRoot {
  root: string;
  scope: "global" | "project";
  dieId?: string;
  projectDir?: string;
}

export function globalLibraryDir(dataRoot: string): string {
  return path.join(dataRoot, "image-library");
}

export function projectLibraryDirForDir(projectDir: string): string {
  return path.join(projectDir, "image-library");
}

export async function projectLibraryDir(dataRoot: string, dieId: string): Promise<string> {
  const resolved = await resolveProjectDir(dataRoot, dieId);
  return projectLibraryDirForDir(resolved.dir);
}

export function imageLibraryMimeType(format: ImageLibraryFormat): string {
  return MIME_BY_FORMAT[format] ?? "application/octet-stream";
}

export function libraryStoredFileName(id: string, format: ImageLibraryFormat): string {
  return `${id}.${EXTENSION_BY_FORMAT[format]}`;
}

/** Parse a stored asset filename (`<sha256>.<ext>`); null for anything else. */
export function parseLibraryAssetFileName(name: string): { id: string; format: ImageLibraryFormat } | null {
  const match = /^([a-f0-9]{64})\.(png|jpe?g|webp|tiff?|qoi)$/i.exec(name);
  if (!match) return null;
  const format = FORMAT_BY_EXTENSION[match[2].toLowerCase()];
  if (!format) return null;
  return { id: match[1], format };
}

// ── Per-root write lock ──────────────────────────────────────────

const rootLocks = new Map<string, Promise<unknown>>();

function withLibraryLock<T>(root: string, fn: () => Promise<T>): Promise<T> {
  const key = path.resolve(root);
  const previous = rootLocks.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(fn);
  rootLocks.set(key, next);
  void next.finally(() => {
    if (rootLocks.get(key) === next) rootLocks.delete(key);
  }).catch(() => undefined);
  return next;
}

// ── Index ────────────────────────────────────────────────────────

function defaultCollections(): ImageLibraryCollection[] {
  return [
    {
      id: IMAGE_LIBRARY_DEFAULT_COLLECTION,
      name: "All",
      createdAt: new Date(0).toISOString()
    }
  ];
}

function normalizeCollections(raw: unknown): ImageLibraryCollection[] {
  const list: ImageLibraryCollection[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!entry || typeof entry !== "object") continue;
      const id = typeof (entry as { id?: unknown }).id === "string"
        ? (entry as { id: string }).id
        : "";
      if (!COLLECTION_ID_PATTERN.test(id) || seen.has(id)) continue;
      const name = typeof (entry as { name?: unknown }).name === "string"
        ? (entry as { name: string }).name.trim().slice(0, 80)
        : "";
      const createdAt = typeof (entry as { createdAt?: unknown }).createdAt === "string"
        ? (entry as { createdAt: string }).createdAt
        : new Date(0).toISOString();
      if (!name) continue;
      seen.add(id);
      list.push({ id, name, createdAt });
    }
  }
  if (!seen.has(IMAGE_LIBRARY_DEFAULT_COLLECTION)) {
    list.unshift(defaultCollections()[0]);
  } else {
    const all = list.find((c) => c.id === IMAGE_LIBRARY_DEFAULT_COLLECTION)!;
    all.name = "All";
    list.splice(list.indexOf(all), 1);
    list.unshift(all);
  }
  return list;
}

const PROVENANCE_KINDS: ImageLibraryProvenanceKind[] = [
  "registration-render",
  "stitch-render",
  "registered-copy"
];

function sanitizeJsonValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return undefined;
  if (value === null) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string") return value.length > 4096 ? value.slice(0, 4096) : value;
  if (Array.isArray(value)) {
    return value.slice(0, 512).map((item) => sanitizeJsonValue(item, depth + 1) ?? null);
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (count >= 128) break;
      if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(key)) continue;
      const sanitized = sanitizeJsonValue(item, depth + 1);
      if (sanitized === undefined) continue;
      out[key] = sanitized;
      count++;
    }
    return out;
  }
  return undefined;
}

export function sanitizeImageProvenance(raw: unknown): ImageLibraryProvenance | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const input = raw as Record<string, unknown>;
  const kind: ImageLibraryProvenanceKind = (PROVENANCE_KINDS as string[]).includes(String(input.kind))
    ? (input.kind as ImageLibraryProvenanceKind)
    : "registered-copy";
  const optionalString = (value: unknown, max: number): string | undefined =>
    typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;
  const optionalAssetId = (value: unknown): string | undefined =>
    typeof value === "string" && ASSET_ID_PATTERN.test(value) ? value : undefined;
  const sourceAssetIds = Array.isArray(input.sourceAssetIds)
    ? Array.from(
        new Set(
          input.sourceAssetIds.filter(
            (value): value is string => typeof value === "string" && ASSET_ID_PATTERN.test(value)
          )
        )
      ).slice(0, 32)
    : [];
  const provenance: ImageLibraryProvenance = {
    kind,
    createdAt:
      typeof input.createdAt === "string" && input.createdAt.trim()
        ? input.createdAt.trim().slice(0, 64)
        : new Date(0).toISOString(),
    sourceAssetIds
  };
  const sessionId = optionalString(input.sessionId, 64);
  if (sessionId) provenance.sessionId = sessionId;
  const sessionName = optionalString(input.sessionName, 200);
  if (sessionName) provenance.sessionName = sessionName;
  const referenceAssetId = optionalAssetId(input.referenceAssetId);
  if (referenceAssetId) provenance.referenceAssetId = referenceAssetId;
  const movingAssetId = optionalAssetId(input.movingAssetId);
  if (movingAssetId) provenance.movingAssetId = movingAssetId;
  const modelKind = optionalString(input.modelKind, 40);
  if (modelKind) provenance.modelKind = modelKind;
  const modelSummary = optionalString(input.modelSummary, 500);
  if (modelSummary) provenance.modelSummary = modelSummary;
  if (input.modelParameters && typeof input.modelParameters === "object" && !Array.isArray(input.modelParameters)) {
    const params = sanitizeJsonValue(input.modelParameters);
    if (params && typeof params === "object" && !Array.isArray(params)) {
      provenance.modelParameters = params as Record<string, unknown>;
    }
  }
  const exportFrame = optionalString(input.exportFrame, 40);
  if (exportFrame) provenance.exportFrame = exportFrame;
  const interpolation = optionalString(input.interpolation, 40);
  if (interpolation) provenance.interpolation = interpolation;
  if (typeof input.width === "number" && Number.isFinite(input.width) && input.width > 0) {
    provenance.width = Math.round(input.width);
  }
  if (typeof input.height === "number" && Number.isFinite(input.height) && input.height > 0) {
    provenance.height = Math.round(input.height);
  }
  if (
    typeof input.rendererVersion === "number" &&
    Number.isFinite(input.rendererVersion) &&
    input.rendererVersion >= 0
  ) {
    provenance.rendererVersion = Math.round(input.rendererVersion);
  }
  return provenance;
}

function normalizeAsset(raw: unknown): ImageLibraryAsset | null {
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as Partial<ImageLibraryAsset>;
  if (typeof entry.id !== "string" || !ASSET_ID_PATTERN.test(entry.id)) return null;
  const format = typeof entry.format === "string" && (ALL_FORMATS as string[]).includes(entry.format)
    ? (entry.format as ImageLibraryFormat)
    : null;
  if (!format) return null;
  const width = Number(entry.width);
  const height = Number(entry.height);
  const size = Number(entry.size);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  if (!Number.isFinite(size) || size < 0) return null;
  const originalFilename = typeof entry.originalFilename === "string" && entry.originalFilename
    ? entry.originalFilename
    : `image-${entry.id.slice(0, 8)}.${EXTENSION_BY_FORMAT[format]}`;
  const name = typeof entry.name === "string" && entry.name.trim()
    ? entry.name.trim().slice(0, 200)
    : originalFilename.replace(/\.[^.]+$/, "");
  const collections = Array.isArray(entry.collections)
    ? Array.from(new Set(entry.collections.filter((c): c is string => typeof c === "string" && COLLECTION_ID_PATTERN.test(c))))
    : [];
  if (!collections.includes(IMAGE_LIBRARY_DEFAULT_COLLECTION)) collections.unshift(IMAGE_LIBRARY_DEFAULT_COLLECTION);
  const now = new Date(0).toISOString();
  const provenance = sanitizeImageProvenance((entry as { provenance?: unknown }).provenance);
  const asset: ImageLibraryAsset = {
    id: entry.id,
    name,
    originalFilename,
    format,
    width: Math.round(width),
    height: Math.round(height),
    size: Math.round(size),
    createdAt: typeof entry.createdAt === "string" ? entry.createdAt : now,
    updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : now,
    collections
  };
  if (provenance) asset.provenance = provenance;
  return asset;
}

export async function readImageLibraryIndex(root: string): Promise<ImageLibraryIndex> {
  await fs.mkdir(root, { recursive: true });
  try {
    const raw = await fs.readFile(path.join(root, "index.json"), "utf8");
    const parsed = JSON.parse(raw) as { version?: unknown; collections?: unknown; assets?: unknown };
    const assets: ImageLibraryAsset[] = [];
    const seen = new Set<string>();
    if (Array.isArray(parsed?.assets)) {
      for (const item of parsed.assets) {
        const asset = normalizeAsset(item);
        if (asset && !seen.has(asset.id)) {
          seen.add(asset.id);
          assets.push(asset);
        }
      }
    }
    return {
      version: 1,
      collections: normalizeCollections(parsed?.collections),
      assets
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { version: 1, collections: defaultCollections(), assets: [] };
    }
    throw error;
  }
}

export async function writeImageLibraryIndex(root: string, index: ImageLibraryIndex): Promise<void> {
  await fs.mkdir(root, { recursive: true });
  await writeJsonAtomic(path.join(root, "index.json"), {
    version: 1,
    collections: index.collections,
    assets: index.assets
  });
}

/** Revalidate an imported index against the files actually extracted. */
export function sanitizeImportedImageLibraryIndex(
  raw: unknown,
  presentFiles: ReadonlyMap<string, ImageLibraryFormat>
): ImageLibraryIndex {
  const parsed = (raw ?? {}) as { collections?: unknown; assets?: unknown };
  const assets: ImageLibraryAsset[] = [];
  const seen = new Set<string>();
  if (Array.isArray(parsed.assets)) {
    for (const item of parsed.assets) {
      const asset = normalizeAsset(item);
      if (!asset || seen.has(asset.id)) continue;
      const presentFormat = presentFiles.get(asset.id);
      if (!presentFormat) continue;
      // Trust the decoded stored extension over a mismatched index format.
      asset.format = presentFormat;
      seen.add(asset.id);
      assets.push(asset);
    }
  }
  return { version: 1, collections: normalizeCollections(parsed.collections), assets };
}

// ── Files ────────────────────────────────────────────────────────

export async function hashLibraryFile(filePath: string): Promise<string> {
  const hash = crypto.createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

function assetFileCandidates(root: string, asset: Pick<ImageLibraryAsset, "id" | "format">): string[] {
  const formats = [asset.format, ...ALL_FORMATS.filter((f) => f !== asset.format)];
  return Array.from(new Set(formats)).map((format) => path.join(root, libraryStoredFileName(asset.id, format)));
}

async function findAssetFile(
  root: string,
  asset: Pick<ImageLibraryAsset, "id" | "format">
): Promise<{ filePath: string; format: ImageLibraryFormat } | null> {
  for (const format of [asset.format, ...ALL_FORMATS.filter((f) => f !== asset.format)]) {
    const candidate = path.join(root, libraryStoredFileName(asset.id, format));
    try {
      await fs.access(candidate);
      return { filePath: candidate, format };
    } catch {
      // Next extension.
    }
  }
  return null;
}

function formatFromFilename(filename: string): ImageLibraryFormat | null {
  return FORMAT_BY_EXTENSION[path.extname(filename).replace(/^\./, "").toLowerCase()] ?? null;
}

export interface AddImageResult {
  asset: ImageLibraryAsset;
  /** False when the same bytes already existed in this scope. */
  created: boolean;
}

export async function saveImageAsset(
  root: string,
  params: {
    filePath: string;
    originalFilename: string;
    width: number;
    height: number;
    format: ImageLibraryFormat;
    name?: string;
    collections?: string[];
    provenance?: ImageLibraryProvenance;
  }
): Promise<AddImageResult> {
  return withLibraryLock(root, async () => {
    const hash = await hashLibraryFile(params.filePath);
    const index = await readImageLibraryIndex(root);
    const provenance = sanitizeImageProvenance(params.provenance);
    const existing = index.assets.find((asset) => asset.id === hash);
    if (existing) {
      const resolved = await findAssetFile(root, existing);
      if (resolved) {
        let dirty = resolved.format !== existing.format;
        if (dirty) existing.format = resolved.format;
        if (provenance && JSON.stringify(existing.provenance ?? null) !== JSON.stringify(provenance)) {
          existing.provenance = provenance;
          dirty = true;
        }
        if (dirty) await writeImageLibraryIndex(root, index);
        return { asset: existing, created: false };
      }
    }
    const target = path.join(root, libraryStoredFileName(hash, params.format));
    await fs.mkdir(root, { recursive: true });
    await fs.copyFile(params.filePath, target);
    const stat = await fs.stat(target);
    const now = new Date().toISOString();
    const asset: ImageLibraryAsset = {
      id: hash,
      name: (params.name ?? params.originalFilename).replace(/\.[^.]+$/, "").trim().slice(0, 200) ||
        `image-${hash.slice(0, 8)}`,
      originalFilename: params.originalFilename || `image.${EXTENSION_BY_FORMAT[params.format]}`,
      format: params.format,
      width: Math.round(params.width),
      height: Math.round(params.height),
      size: stat.size,
      createdAt: now,
      updatedAt: now,
      collections: [IMAGE_LIBRARY_DEFAULT_COLLECTION]
    };
    if (provenance) asset.provenance = provenance;
    if (existing) {
      // Index referenced bytes whose file vanished: keep original timestamps/name.
      asset.name = existing.name;
      asset.createdAt = existing.createdAt;
    }
    const nextIndex: ImageLibraryIndex = {
      version: 1,
      collections: index.collections,
      assets: [...index.assets.filter((entry) => entry.id !== hash), asset]
    };
    await writeImageLibraryIndex(root, nextIndex);
    return { asset, created: true };
  });
}

/** Detect format from decoded content (BMP normalized to PNG) and archive. */
export async function addImageToLibrary(
  root: string,
  filePath: string,
  originalFilename: string,
  options: { name?: string; collections?: string[]; provenance?: ImageLibraryProvenance } = {}
): Promise<AddImageResult | null> {
  const head = await fs.readFile(filePath).catch(() => Buffer.alloc(0));
  if (!head.length) return null;
  if (/\.bmp$/i.test(originalFilename) || isBmp(head)) {
    let png: Buffer;
    try {
      png = await bmpToPng(head);
    } catch {
      return null;
    }
    const temp = `${filePath}.${crypto.randomBytes(4).toString("hex")}.png`;
    await fs.writeFile(temp, png);
    try {
      const result = await addImageToLibrary(
        root,
        temp,
        originalFilename.replace(/\.bmp$/i, ".png"),
        options
      );
      if (result && options.collections) {
        const updated = await updateLibraryAsset(root, result.asset.id, {
          collections: options.collections
        });
        if (updated) result.asset = updated;
      }
      return result;
    } finally {
      await fs.rm(temp, { force: true }).catch(() => undefined);
    }
  }

  let format: ImageLibraryFormat | null = null;
  let width = 0;
  let height = 0;
  const qoi = await readQoiHeaderFromFile(filePath).catch(() => null);
  if (qoi) {
    format = "qoi";
    width = qoi.width;
    height = qoi.height;
  } else {
    try {
      const metadata = await sharp(filePath, { limitInputPixels: false }).metadata();
      if (metadata.format && FORMAT_BY_DECODED[metadata.format]) {
        format = FORMAT_BY_DECODED[metadata.format];
        width = metadata.width ?? 0;
        height = metadata.height ?? 0;
      }
    } catch {
      // Fall back to extension below.
    }
    if (!format) format = formatFromFilename(originalFilename);
  }
  if (!format || !width || !height) return null;
  const result = await saveImageAsset(root, {
    filePath,
    originalFilename,
    width,
    height,
    format,
    name: options.name,
    collections: options.collections,
    provenance: options.provenance
  });
  if (options.collections && options.collections.length > 0) {
    const updated = await updateLibraryAsset(root, result.asset.id, {
      collections: options.collections
    });
    if (updated) result.asset = updated;
  }
  return result;
}

// ── Derivative caches ────────────────────────────────────────────

export async function ensureLibraryDerivative(
  root: string,
  asset: ImageLibraryAsset,
  resolved: { filePath: string; format: ImageLibraryFormat },
  kind: "thumb" | "preview"
): Promise<string> {
  const cachePath = path.join(root, `${asset.id}.${kind}.jpg`);
  const maxEdge =
    kind === "thumb" ? IMAGE_LIBRARY_THUMBNAIL_MAX_EDGE : IMAGE_LIBRARY_PREVIEW_MAX_EDGE;
  const quality = kind === "thumb" ? 78 : 85;
  const sourceStat = await fs.stat(resolved.filePath);
  try {
    const cacheStat = await fs.stat(cachePath);
    if (cacheStat.mtimeMs >= sourceStat.mtimeMs && cacheStat.size > 0) return cachePath;
  } catch {
    // Regenerate below.
  }
  await fs.mkdir(root, { recursive: true });
  if (resolved.format !== "qoi") {
    return ensurePreviewImage({
      sourcePath: resolved.filePath,
      cachePath,
      maxEdge,
      quality
    });
  }
  const decoded = await readQoiFile(resolved.filePath);
  const pixels = Buffer.from(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength);
  const temp = `${cachePath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    await sharp(pixels, {
      raw: { width: decoded.width, height: decoded.height, channels: 4 },
      limitInputPixels: false
    })
      .resize({
        width: maxEdge,
        height: maxEdge,
        fit: "inside",
        withoutEnlargement: true,
        kernel: sharp.kernel.lanczos3
      })
      .flatten({ background: { r: 18, g: 18, b: 20 } })
      .jpeg({ quality })
      .toFile(temp);
    await fs.rename(temp, cachePath);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
  return cachePath;
}

// ── Listing ──────────────────────────────────────────────────────

function parsePositiveInt(raw: unknown, fallback: number, max: number): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0) return fallback;
  return Math.min(max, value);
}

export function parseImageLibraryListQuery(raw: Record<string, unknown>): ImageLibraryListQuery {
  const query: ImageLibraryListQuery = {};
  if (typeof raw.q === "string" && raw.q.trim()) query.q = raw.q.trim().slice(0, 200);
  if (typeof raw.format === "string" && raw.format) {
    if (!(ALL_FORMATS as string[]).includes(raw.format)) {
      throw Object.assign(new Error("Unsupported format filter"), { status: 400 });
    }
    query.format = raw.format as ImageLibraryFormat;
  }
  if (typeof raw.collection === "string" && raw.collection) {
    if (!COLLECTION_ID_PATTERN.test(raw.collection)) {
      throw Object.assign(new Error("Invalid collection filter"), { status: 400 });
    }
    query.collection = raw.collection;
  }
  if (typeof raw.sort === "string" && raw.sort) {
    const sorts: ImageLibrarySort[] = ["name", "createdAt", "size", "width", "height"];
    if (!(sorts as string[]).includes(raw.sort)) {
      throw Object.assign(new Error("Unsupported sort field"), { status: 400 });
    }
    query.sort = raw.sort as ImageLibrarySort;
  }
  if (typeof raw.order === "string" && raw.order) {
    if (raw.order !== "asc" && raw.order !== "desc") {
      throw Object.assign(new Error("order must be asc or desc"), { status: 400 });
    }
    query.order = raw.order;
  }
  query.limit = parsePositiveInt(raw.limit, 200, 500) || 200;
  query.offset = parsePositiveInt(raw.offset, 0, 1_000_000);
  return query;
}

export async function listLibraryAssets(
  root: string,
  query: ImageLibraryListQuery = {},
  usageByAsset?: Map<string, ImageLibraryUsageRef[]>
): Promise<ImageLibraryListResponse> {
  const index = await readImageLibraryIndex(root);
  const present: ImageLibraryAsset[] = [];
  for (const raw of index.assets) {
    const resolved = await findAssetFile(root, raw);
    if (!resolved) continue;
    present.push(resolved.format === raw.format ? raw : { ...raw, format: resolved.format });
  }

  const search = query.q?.toLowerCase();
  let filtered = present.filter((asset) => {
    if (query.format && asset.format !== query.format) return false;
    if (query.collection && !asset.collections.includes(query.collection)) return false;
    if (search) {
      const haystack = `${asset.name} ${asset.originalFilename} ${asset.format} ${asset.collections.join(" ")}`.toLowerCase();
      if (!haystack.includes(search)) return false;
    }
    return true;
  });

  const sort = query.sort ?? "createdAt";
  const direction = query.order ?? (sort === "name" ? "asc" : "desc");
  const sign = direction === "asc" ? 1 : -1;
  filtered = filtered.sort((a, b) => {
    let diff = 0;
    switch (sort) {
      case "name":
        diff = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
        break;
      case "size":
        diff = a.size - b.size;
        break;
      case "width":
        diff = a.width - b.width;
        break;
      case "height":
        diff = a.height - b.height;
        break;
      default:
        diff = a.createdAt.localeCompare(b.createdAt);
    }
    if (diff === 0) diff = a.id.localeCompare(b.id);
    return diff * sign;
  });

  const total = filtered.length;
  const limit = query.limit ?? 200;
  const offset = query.offset ?? 0;
  const page = filtered.slice(offset, offset + limit).map((asset) => {
    const refs = usageByAsset?.get(asset.id);
    return refs && refs.length > 0
      ? { ...asset, usage: { assetId: asset.id, references: refs, count: refs.length } }
      : asset;
  });
  return { images: page, total, collections: index.collections, limit, offset };
}

export async function readLibraryAsset(
  root: string,
  id: string
): Promise<{ asset: ImageLibraryAsset; filePath: string; format: ImageLibraryFormat } | null> {
  if (!ASSET_ID_PATTERN.test(id)) return null;
  const index = await readImageLibraryIndex(root);
  const asset = index.assets.find((entry) => entry.id === id);
  if (!asset) return null;
  const resolved = await findAssetFile(root, asset);
  if (!resolved) return null;
  return {
    asset: resolved.format === asset.format ? asset : { ...asset, format: resolved.format },
    filePath: resolved.filePath,
    format: resolved.format
  };
}

// ── Mutation ─────────────────────────────────────────────────────

function sanitizeCollectionsList(
  requested: string[],
  known: ImageLibraryCollection[]
): string[] {
  const ids = known.map((collection) => collection.id);
  const valid = requested.filter((id) => ids.includes(id));
  if (!valid.includes(IMAGE_LIBRARY_DEFAULT_COLLECTION)) {
    valid.unshift(IMAGE_LIBRARY_DEFAULT_COLLECTION);
  }
  return Array.from(new Set(valid));
}

export async function updateLibraryAsset(
  root: string,
  id: string,
  patch: { name?: string; collections?: string[]; provenance?: ImageLibraryProvenance | null }
): Promise<ImageLibraryAsset | null> {
  if (!ASSET_ID_PATTERN.test(id)) return null;
  return withLibraryLock(root, async () => {
    const index = await readImageLibraryIndex(root);
    const asset = index.assets.find((entry) => entry.id === id);
    if (!asset) return null;
    if (typeof patch.name === "string") {
      const trimmed = patch.name.trim().slice(0, 200);
      if (trimmed) asset.name = trimmed;
    }
    if (Array.isArray(patch.collections)) {
      asset.collections = sanitizeCollectionsList(patch.collections, index.collections);
    }
    if (patch.provenance === null) {
      delete asset.provenance;
    } else if (patch.provenance !== undefined) {
      const provenance = sanitizeImageProvenance(patch.provenance);
      if (provenance) asset.provenance = provenance;
    }
    asset.updatedAt = new Date().toISOString();
    await writeImageLibraryIndex(root, index);
    return asset;
  });
}

export async function deleteLibraryAsset(root: string, id: string): Promise<boolean> {
  if (!ASSET_ID_PATTERN.test(id)) return false;
  return withLibraryLock(root, async () => {
    const index = await readImageLibraryIndex(root);
    const asset = index.assets.find((entry) => entry.id === id);
    if (!asset) return false;
    for (const candidate of assetFileCandidates(root, asset)) {
      await fs.rm(candidate, { force: true }).catch(() => undefined);
    }
    await fs.rm(path.join(root, `${id}.thumb.jpg`), { force: true }).catch(() => undefined);
    await fs.rm(path.join(root, `${id}.preview.jpg`), { force: true }).catch(() => undefined);
    await invalidateLibraryTiles(root, id);
    await writeImageLibraryIndex(root, {
      version: 1,
      collections: index.collections,
      assets: index.assets.filter((entry) => entry.id !== id)
    });
    return true;
  });
}

export async function listLibraryCollections(root: string): Promise<ImageLibraryCollection[]> {
  return (await readImageLibraryIndex(root)).collections;
}

export async function createLibraryCollection(
  root: string,
  name: string
): Promise<ImageLibraryCollection> {
  const trimmed = name.trim().slice(0, 60);
  if (!trimmed) throw Object.assign(new Error("Collection name is required"), { status: 400 });
  return withLibraryLock(root, async () => {
    const index = await readImageLibraryIndex(root);
    const id = `col-${crypto.createHash("sha1").update(trimmed.toLowerCase()).digest("hex").slice(0, 10)}`;
    const existing = index.collections.find((collection) => collection.id === id);
    if (existing) return existing;
    const collection: ImageLibraryCollection = {
      id,
      name: trimmed,
      createdAt: new Date().toISOString()
    };
    index.collections.push(collection);
    await writeImageLibraryIndex(root, index);
    return collection;
  });
}

export async function deleteLibraryCollection(root: string, collectionId: string): Promise<boolean> {
  if (!COLLECTION_ID_PATTERN.test(collectionId)) return false;
  if (collectionId === IMAGE_LIBRARY_DEFAULT_COLLECTION) {
    throw Object.assign(new Error("The built-in All collection cannot be deleted"), { status: 400 });
  }
  return withLibraryLock(root, async () => {
    const index = await readImageLibraryIndex(root);
    const exists = index.collections.some((collection) => collection.id === collectionId);
    if (!exists) return false;
    index.collections = index.collections.filter((collection) => collection.id !== collectionId);
    for (const asset of index.assets) {
      asset.collections = asset.collections.filter((id) => id !== collectionId);
      if (!asset.collections.includes(IMAGE_LIBRARY_DEFAULT_COLLECTION)) {
        asset.collections.unshift(IMAGE_LIBRARY_DEFAULT_COLLECTION);
      }
    }
    await writeImageLibraryIndex(root, index);
    return true;
  });
}

// ── Usage / dependency checks ────────────────────────────────────

interface FileHashCacheEntry {
  stamp: string;
  hash: string;
}

const fileHashCache = new Map<string, FileHashCacheEntry>();

async function cachedFileHash(filePath: string): Promise<string | null> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return null;
    const stamp = `${stat.size}:${stat.mtimeMs}`;
    const key = path.resolve(filePath);
    const cached = fileHashCache.get(key);
    if (cached && cached.stamp === stamp) return cached.hash;
    const hash = await hashLibraryFile(filePath);
    if (fileHashCache.size > 4000) fileHashCache.clear();
    fileHashCache.set(key, { stamp, hash });
    return hash;
  } catch {
    return null;
  }
}

async function hashMatches(filePath: string, assetId: string): Promise<boolean> {
  const hash = await cachedFileHash(filePath);
  return hash === assetId;
}

/** Map every asset id referenced by this project's base image and overlays. */
export async function collectProjectAssetRefs(
  dataRoot: string,
  dieId: string
): Promise<Map<string, ImageLibraryUsageRef[]>> {
  const refs = new Map<string, ImageLibraryUsageRef[]>();
  const add = (assetId: string | undefined, ref: ImageLibraryUsageRef) => {
    if (!assetId) return;
    const list = refs.get(assetId) ?? [];
    if (!list.some((existing) => existing.kind === ref.kind && existing.sourceId === ref.sourceId)) {
      list.push(ref);
      refs.set(assetId, list);
    }
  };
  let dieName: string | undefined;
  let record;
  try {
    record = await readDieRecord(dataRoot, dieId);
    dieName = record.name;
  } catch {
    return refs;
  }
  const resolved = await resolveProjectDir(dataRoot, dieId);
  if (!resolved.available) return refs;

  // Base original.
  const baseCandidates: string[] = [];
  if (record.originalPath) baseCandidates.push(record.originalPath);
  try {
    const originalDir = path.join(resolved.dir, "original");
    for (const file of await fs.readdir(originalDir)) {
      if (SUPPORTED_FILE.test(file)) baseCandidates.push(path.join(originalDir, file));
    }
  } catch {
    // No original dir.
  }
  for (const baseFile of baseCandidates) {
    const hash = await cachedFileHash(baseFile);
    if (hash) add(hash, { kind: "base", dieId, dieName, sourceId: path.basename(baseFile) });
  }

  // Overlay sources (manifest-based and legacy flat files).
  try {
    const entries = await fs.readdir(resolved.overlayDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const sourceDir = path.join(resolved.overlayDir, entry.name);
        let manifest: { id?: string; libraryAssetId?: string; originalPath?: string } | null = null;
        try {
          manifest = JSON.parse(await fs.readFile(path.join(sourceDir, "manifest.json"), "utf8"));
        } catch {
          manifest = null;
        }
        if (!manifest) continue;
        if (manifest.libraryAssetId) {
          add(manifest.libraryAssetId, {
            kind: "overlay",
            dieId,
            dieName,
            sourceId: entry.name,
            label: manifest.id
          });
        }
        const originalCandidates: string[] = [];
        if (manifest.originalPath) originalCandidates.push(manifest.originalPath);
        try {
          for (const file of await fs.readdir(sourceDir)) {
            if (/^original\./i.test(file) && SUPPORTED_FILE.test(file)) {
              originalCandidates.push(path.join(sourceDir, file));
            }
          }
        } catch {
          // ignore
        }
        for (const candidate of originalCandidates) {
          const hash = await cachedFileHash(candidate);
          if (hash) add(hash, { kind: "overlay", dieId, dieName, sourceId: entry.name });
        }
      } else if (entry.isFile() && SUPPORTED_FILE.test(entry.name)) {
        const hash = await cachedFileHash(path.join(resolved.overlayDir, entry.name));
        if (hash) add(hash, { kind: "overlay", dieId, dieName, sourceId: entry.name });
      }
    }
  } catch {
    // No overlay dir.
  }
  return refs;
}

/** Global assets referenced by saved Image Workspace sessions of any project. */
export async function collectGlobalWorkspaceUsage(
  dataRoot: string,
  onlyAssetId?: string
): Promise<Map<string, ImageLibraryUsageRef[]>> {
  const refs = new Map<string, ImageLibraryUsageRef[]>();
  let records;
  try {
    records = await listDieRecords(dataRoot);
  } catch {
    return refs;
  }
  for (const record of records) {
    const resolved = await resolveProjectDir(dataRoot, record.id);
    if (!resolved.available) continue;
    let parsed: { sessions?: Array<{ id?: string; name?: string; sources?: Array<{ scope?: string; assetId?: string }> }> };
    try {
      parsed = JSON.parse(
        await fs.readFile(path.join(resolved.dir, "image-workspace", "sessions.json"), "utf8")
      );
    } catch {
      continue;
    }
    for (const session of parsed?.sessions ?? []) {
      if (!session || typeof session.id !== "string") continue;
      for (const source of session.sources ?? []) {
        if (!source || source.scope !== "global" || typeof source.assetId !== "string") continue;
        if (onlyAssetId && source.assetId !== onlyAssetId) continue;
        if (!ASSET_ID_PATTERN.test(source.assetId)) continue;
        const list = refs.get(source.assetId) ?? [];
        list.push({
          kind: "workspace",
          dieId: record.id,
          dieName: record.name,
          sessionId: session.id,
          label: session.name
        });
        refs.set(source.assetId, list);
      }
    }
  }
  return refs;
}

export async function getImageLibraryAssetUsage(
  dataRoot: string,
  root: LibraryRoot,
  assetId: string
): Promise<ImageLibraryUsage> {
  let references: ImageLibraryUsageRef[] = [];
  if (root.scope === "project" && root.dieId) {
    const map = await collectProjectAssetRefs(dataRoot, root.dieId);
    references = map.get(assetId) ?? [];
  } else {
    const map = await collectGlobalWorkspaceUsage(dataRoot, assetId);
    references = map.get(assetId) ?? [];
  }
  return { assetId, references, count: references.length };
}

// ── Archive helpers used by DIE import / overlay import / workspace ──

export async function archiveImageToProjectLibrary(
  dataRoot: string,
  dieId: string,
  filePath: string,
  originalFilename: string,
  options: { name?: string } = {}
): Promise<ImageLibraryAsset | null> {
  try {
    const root = await projectLibraryDir(dataRoot, dieId);
    const result = await addImageToLibrary(root, filePath, originalFilename, options);
    return result?.asset ?? null;
  } catch (error) {
    console.warn(`[image-library] archive failed for ${dieId}: ${(error as Error).message}`);
    return null;
  }
}

// ── Router ───────────────────────────────────────────────────────

function sendError(response: Response, error: unknown, next: (error: unknown) => void): void {
  const status = (error as { status?: number }).status;
  if (status === 400 || status === 404 || status === 409) {
    response.status(status).json({
      error: (error as { code?: string }).code ?? "image_library_error",
      message: (error as Error).message
    });
    return;
  }
  next(error);
}

function resolveProjectRoot(
  dataRoot: string,
  dieId: string
): Promise<LibraryRoot | null> {
  return (async () => {
    if (!SAFE_PROJECT_ID.test(dieId)) return null;
    try {
      await readDieRecord(dataRoot, dieId);
    } catch {
      return null;
    }
    const resolved = await resolveProjectDir(dataRoot, dieId);
    if (!resolved.available) return null;
    return {
      root: projectLibraryDirForDir(resolved.dir),
      scope: "project",
      dieId,
      projectDir: resolved.dir
    };
  })();
}

function ensureBodyCollections(body: Record<string, unknown>): string[] | undefined {
  if (Array.isArray(body.collections)) {
    return body.collections.filter((value): value is string => typeof value === "string");
  }
  if (typeof body.collection === "string" && body.collection.trim()) {
    return [body.collection.trim()];
  }
  return undefined;
}

export function createImageLibraryRouter(config: { dataRoot: string }) {
  const router = Router();
  const upload = multer({
    dest: path.join(config.dataRoot, "tmp"),
    limits: { fileSize: MAX_IMAGE_LIBRARY_UPLOAD_BYTES }
  });

  async function listContext(root: LibraryRoot, rawQuery: Record<string, unknown>): Promise<ImageLibraryListResponse> {
    const query = parseImageLibraryListQuery(rawQuery);
    let usageByAsset: Map<string, ImageLibraryUsageRef[]>;
    if (root.scope === "project" && root.dieId) {
      usageByAsset = await collectProjectAssetRefs(config.dataRoot, root.dieId);
    } else {
      usageByAsset = await collectGlobalWorkspaceUsage(config.dataRoot);
    }
    return listLibraryAssets(root.root, query, usageByAsset);
  }

  async function handleList(root: LibraryRoot, rawQuery: Record<string, unknown>, response: Response) {
    const result = await listContext(root, rawQuery);
    response.json(result);
  }

  async function handleUpload(
    root: LibraryRoot,
    request: import("express").Request,
    response: Response
  ) {
    const tempFile = request.file;
    try {
      if (!tempFile) {
        response.status(400).json({ error: "No file uploaded" });
        return;
      }
      const body = (request.body ?? {}) as Record<string, unknown>;
      const originalName = tempFile.originalname || "image";
      const result = await addImageToLibrary(root.root, tempFile.path, originalName, {
        name: typeof body.name === "string" ? body.name : undefined,
        collections: ensureBodyCollections(body)
      });
      if (!result) {
        response.status(400).json({ error: "Unsupported image format" });
        return;
      }
      response.status(result.created ? 201 : 200).json({ image: result.asset, duplicate: !result.created });
    } finally {
      if (tempFile) await fs.rm(tempFile.path, { force: true }).catch(() => undefined);
    }
  }

  async function handleGetAsset(
    root: LibraryRoot,
    request: import("express").Request,
    response: Response,
    kind: "thumbnail" | "preview" | "original"
  ) {
    const id = String(request.params.id);
    if (!ASSET_ID_PATTERN.test(id)) {
      response.status(400).json({ error: "Invalid image id" });
      return;
    }
    const found = await readLibraryAsset(root.root, id);
    if (!found) {
      response.status(404).json({ error: "Image not found" });
      return;
    }
    if (kind === "original") {
      response.setHeader("Cache-Control", "public, max-age=86400");
      response.type(imageLibraryMimeType(found.format));
      response.sendFile(found.filePath);
      return;
    }
    const derivative = await ensureLibraryDerivative(
      root.root,
      found.asset,
      found,
      kind === "thumbnail" ? "thumb" : "preview"
    );
    response.setHeader("Cache-Control", "public, max-age=86400");
    response.type("image/jpeg");
    response.sendFile(derivative);
  }

  async function handleTileManifest(root: LibraryRoot, request: import("express").Request, response: Response) {
    const id = String(request.params.id);
    if (!ASSET_ID_PATTERN.test(id)) {
      response.status(400).json({ error: "Invalid image id" });
      return;
    }
    const found = await readLibraryAsset(root.root, id);
    if (!found) {
      response.status(404).json({ error: "Image not found" });
      return;
    }
    response.setHeader("Cache-Control", "public, max-age=3600");
    response.json(createLibraryTileManifest(found.asset));
  }

  async function handleTile(root: LibraryRoot, request: import("express").Request, response: Response) {
    const id = String(request.params.id);
    const z = String(request.params.z ?? "");
    const x = String(request.params.x ?? "");
    const y = String(request.params.y ?? "");
    if (!ASSET_ID_PATTERN.test(id) || !/^\d+$/.test(z) || !/^\d+$/.test(x) || !/^\d+$/.test(y)) {
      response.status(400).json({ error: "Invalid tile coordinates" });
      return;
    }
    const found = await readLibraryAsset(root.root, id);
    if (!found) {
      response.status(404).json({ error: "Image not found" });
      return;
    }
    const priorityRaw = Number(request.query.p ?? 0);
    try {
      const tile = await ensureLibraryTile({
        root: root.root,
        resolved: found,
        z: Number(z),
        x: Number(x),
        y: Number(y),
        priority: Number.isFinite(priorityRaw) ? priorityRaw : 0
      });
      response.setHeader("Cache-Control", "private, max-age=31536000, immutable");
      response.setHeader("X-Tile-Cache", tile.cache);
      response.setHeader("X-Tile-Queue-Ms", String(tile.queueMs));
      response.setHeader("X-Tile-Generation-Ms", String(tile.generationMs));
      response.type("image/png");
      response.sendFile(tile.tilePath);
    } catch (error) {
      if (error instanceof LibraryTileGoneError) {
        response.status(404).json({ error: "Image not found" });
        return;
      }
      if (error instanceof Error && /Tile (coordinates|outside)/.test(error.message)) {
        response.status(404).json({ error: "Tile not found" });
        return;
      }
      throw error;
    }
  }

  async function handlePatch(
    root: LibraryRoot,
    request: import("express").Request,
    response: Response
  ) {
    const id = String(request.params.id);
    if (!ASSET_ID_PATTERN.test(id)) {
      response.status(400).json({ error: "Invalid image id" });
      return;
    }
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (body.name !== undefined && typeof body.name !== "string") {
      response.status(400).json({ error: "name must be a string" });
      return;
    }
    if (body.collections !== undefined && !Array.isArray(body.collections)) {
      response.status(400).json({ error: "collections must be an array" });
      return;
    }
    const updated = await updateLibraryAsset(root.root, id, {
      name: typeof body.name === "string" ? body.name : undefined,
      collections: Array.isArray(body.collections)
        ? body.collections.filter((value): value is string => typeof value === "string")
        : undefined
    });
    if (!updated) {
      response.status(404).json({ error: "Image not found" });
      return;
    }
    response.json({ image: updated });
  }

  async function handleDelete(root: LibraryRoot, request: import("express").Request, response: Response) {
    const id = String(request.params.id);
    if (!ASSET_ID_PATTERN.test(id)) {
      response.status(400).json({ error: "Invalid image id" });
      return;
    }
    const found = await readLibraryAsset(root.root, id);
    if (!found) {
      response.status(404).json({ error: "Image not found" });
      return;
    }
    const usage = await getImageLibraryAssetUsage(config.dataRoot, root, id);
    if (usage.count > 0) {
      response.status(409).json({
        error: "dependency_in_use",
        message: "Image is still referenced",
        usage
      });
      return;
    }
    const deleted = await deleteLibraryAsset(root.root, id);
    if (!deleted) {
      response.status(404).json({ error: "Image not found" });
      return;
    }
    response.json({ ok: true });
  }

  async function handleUsage(root: LibraryRoot, request: import("express").Request, response: Response) {
    const id = String(request.params.id);
    if (!ASSET_ID_PATTERN.test(id)) {
      response.status(400).json({ error: "Invalid image id" });
      return;
    }
    if (!(await readLibraryAsset(root.root, id))) {
      response.status(404).json({ error: "Image not found" });
      return;
    }
    response.json(await getImageLibraryAssetUsage(config.dataRoot, root, id));
  }

  async function handleCollections(root: LibraryRoot, request: import("express").Request, response: Response) {
    response.json({ collections: await listLibraryCollections(root.root) });
  }

  async function handleCreateCollection(root: LibraryRoot, request: import("express").Request, response: Response) {
    const name = typeof request.body?.name === "string" ? request.body.name : "";
    const collection = await createLibraryCollection(root.root, name);
    response.status(201).json({ collection });
  }

  async function handleDeleteCollection(root: LibraryRoot, request: import("express").Request, response: Response) {
    const deleted = await deleteLibraryCollection(root.root, String(request.params.collectionId));
    if (!deleted) {
      response.status(404).json({ error: "Collection not found" });
      return;
    }
    response.json({ ok: true });
  }

  // ── Global scope ──────────────────────────────────────────────

  const globalRoot = (): LibraryRoot => ({ root: globalLibraryDir(config.dataRoot), scope: "global" });

  router.get("/api/image-library", async (request, response, next) => {
    try {
      await handleList(globalRoot(), request.query as Record<string, unknown>, response);
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.get("/api/image-library/collections", async (_request, response, next) => {
    try {
      await handleCollections(globalRoot(), _request, response);
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.post("/api/image-library/collections", async (request, response, next) => {
    try {
      await handleCreateCollection(globalRoot(), request, response);
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.delete("/api/image-library/collections/:collectionId", async (request, response, next) => {
    try {
      await handleDeleteCollection(globalRoot(), request, response);
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.post("/api/image-library/upload", upload.single("file"), async (request, response, next) => {
    try {
      await handleUpload(globalRoot(), request, response);
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.get("/api/image-library/:id/thumbnail", async (request, response, next) => {
    try {
      await handleGetAsset(globalRoot(), request, response, "thumbnail");
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.get("/api/image-library/:id/preview", async (request, response, next) => {
    try {
      await handleGetAsset(globalRoot(), request, response, "preview");
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.get("/api/image-library/:id/original", async (request, response, next) => {
    try {
      await handleGetAsset(globalRoot(), request, response, "original");
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.get("/api/image-library/:id/tiles/manifest", async (request, response, next) => {
    try {
      await handleTileManifest(globalRoot(), request, response);
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.get("/api/image-library/:id/tiles/:z/:x/:y", async (request, response, next) => {
    try {
      await handleTile(globalRoot(), request, response);
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.get("/api/image-library/:id/usage", async (request, response, next) => {
    try {
      await handleUsage(globalRoot(), request, response);
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.patch("/api/image-library/:id", async (request, response, next) => {
    try {
      await handlePatch(globalRoot(), request, response);
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.delete("/api/image-library/:id", async (request, response, next) => {
    try {
      await handleDelete(globalRoot(), request, response);
    } catch (error) {
      sendError(response, error, next);
    }
  });

  // ── Project scope ─────────────────────────────────────────────

  async function resolveScopeOr404(dieId: string, response: Response): Promise<LibraryRoot | null> {
    const root = await resolveProjectRoot(config.dataRoot, dieId);
    if (!root) {
      response.status(404).json({ error: "Project not found or folder unavailable" });
      return null;
    }
    return root;
  }

  router.get("/api/dies/:dieId/image-library", async (request, response, next) => {
    try {
      const root = await resolveScopeOr404(String(request.params.dieId), response);
      if (!root) return;
      await handleList(root, request.query as Record<string, unknown>, response);
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.get("/api/dies/:dieId/image-library/collections", async (request, response, next) => {
    try {
      const root = await resolveScopeOr404(String(request.params.dieId), response);
      if (!root) return;
      await handleCollections(root, request, response);
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.post("/api/dies/:dieId/image-library/collections", async (request, response, next) => {
    try {
      const root = await resolveScopeOr404(String(request.params.dieId), response);
      if (!root) return;
      await handleCreateCollection(root, request, response);
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.delete("/api/dies/:dieId/image-library/collections/:collectionId", async (request, response, next) => {
    try {
      const root = await resolveScopeOr404(String(request.params.dieId), response);
      if (!root) return;
      await handleDeleteCollection(root, request, response);
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.post("/api/dies/:dieId/image-library/upload", upload.single("file"), async (request, response, next) => {
    try {
      const root = await resolveScopeOr404(String(request.params.dieId), response);
      if (!root) {
        if (request.file) await fs.rm(request.file.path, { force: true }).catch(() => undefined);
        return;
      }
      await handleUpload(root, request, response);
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.get("/api/dies/:dieId/image-library/:id/thumbnail", async (request, response, next) => {
    try {
      const root = await resolveScopeOr404(String(request.params.dieId), response);
      if (!root) return;
      await handleGetAsset(root, request, response, "thumbnail");
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.get("/api/dies/:dieId/image-library/:id/preview", async (request, response, next) => {
    try {
      const root = await resolveScopeOr404(String(request.params.dieId), response);
      if (!root) return;
      await handleGetAsset(root, request, response, "preview");
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.get("/api/dies/:dieId/image-library/:id/original", async (request, response, next) => {
    try {
      const root = await resolveScopeOr404(String(request.params.dieId), response);
      if (!root) return;
      await handleGetAsset(root, request, response, "original");
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.get("/api/dies/:dieId/image-library/:id/tiles/manifest", async (request, response, next) => {
    try {
      const root = await resolveScopeOr404(String(request.params.dieId), response);
      if (!root) return;
      await handleTileManifest(root, request, response);
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.get("/api/dies/:dieId/image-library/:id/tiles/:z/:x/:y", async (request, response, next) => {
    try {
      const root = await resolveScopeOr404(String(request.params.dieId), response);
      if (!root) return;
      await handleTile(root, request, response);
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.get("/api/dies/:dieId/image-library/:id/usage", async (request, response, next) => {
    try {
      const root = await resolveScopeOr404(String(request.params.dieId), response);
      if (!root) return;
      await handleUsage(root, request, response);
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.patch("/api/dies/:dieId/image-library/:id", async (request, response, next) => {
    try {
      const root = await resolveScopeOr404(String(request.params.dieId), response);
      if (!root) return;
      await handlePatch(root, request, response);
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.delete("/api/dies/:dieId/image-library/:id", async (request, response, next) => {
    try {
      const root = await resolveScopeOr404(String(request.params.dieId), response);
      if (!root) return;
      await handleDelete(root, request, response);
    } catch (error) {
      sendError(response, error, next);
    }
  });

  return router;
}
