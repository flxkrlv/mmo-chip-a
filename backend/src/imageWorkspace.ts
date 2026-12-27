/**
 * Image Workspace (Gate 7): Registration + non-destructive Photo Stitch.
 *
 * - Saved sessions live in `<projectDir>/image-workspace/sessions.json`
 *   (travels with the project ZIP).
 * - Sources are library assets from the global or project scope; originals
 *   are never modified.
 * - Rendering is deterministic: transform convention and stitch layout come
 *   from `shared/src/imageWorkspace.ts`; pixels are sampled with premultiplied
 *   bilinear filtering on continuous coordinates (pixel centres at i + 0.5).
 * - Stitch runs as a bounded in-memory job with per-project concurrency 1,
 *   progress phases, cancel flag, limits and archiving into the project library.
 */
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { Router, type Request, type Response } from "express";
import sharp from "sharp";
import {
  WORKSPACE_DEFAULT_BACKGROUND,
  WORKSPACE_DEFAULT_FEATHER_PX,
  WORKSPACE_DEFAULT_OUTPUT_MAX_EDGE,
  WORKSPACE_MAX_OUTPUT_EDGE,
  WORKSPACE_MAX_OUTPUT_PIXELS,
  WORKSPACE_MAX_SOURCES,
  WORKSPACE_MAX_SOURCE_EDGE,
  defaultExportConfig,
  defaultRegistrationDisplay,
  normalizeExportConfig,
  normalizeRegistrationDisplay,
  stitchOutput,
  STITCH_MAX_PIXELS,
  normalizeStitchConfig,
  normalizeTransform,
  transformBounds,
  transformMatrix,
  type WorkspaceAlignmentMode,
  type WorkspaceAppliedRegistration,
  type WorkspaceAutoResult,
  type WorkspaceControlPoint,
  type WorkspaceExportConfig,
  type WorkspaceMode,
  type WorkspaceRegistration,
  type WorkspaceRegistrationDisplay,
  type WorkspaceScope,
  type WorkspaceSession,
  type WorkspaceSessionsFile,
  type WorkspaceSource,
  type WorkspaceStitchConfig,
  type WorkspaceStitchItem,
  type WorkspaceTransform,
  workspaceSessionsPath
} from "shared/imageWorkspace";
import {
  defaultModelSpec,
  legacySimilarityFromTransform,
  modelSummary,
  normalizeModelSpec,
  renderInverseMappedBand,
  sanitizeRegistrationModel,
  transformedBoundsForModel,
  type RegistrationModel
} from "shared/registration";
import type { ImageLibraryProvenance } from "shared/imageLibrary";
import {
  addImageToLibrary,
  globalLibraryDir,
  projectLibraryDirForDir,
  readLibraryAsset
} from "./imageLibrary.js";
import { resolveProjectDir } from "./projectLayout.js";
import { readDieRecord, writeJsonAtomic } from "./store.js";
import {
  autoRegisterFiles,
  readSourceDimensions
} from "./imageRegistration.js";
import { readQoiFile } from "./qoiImage.js";
import { alignStitchTiles } from "./stitchAlignment.js";

const ASSET_ID = /^[a-f0-9]{64}$/;
const SESSION_ID = /^ws-[a-f0-9]{12}$/;
const SAFE_PROJECT_ID = /^[a-zA-Z0-9_-]+$/;
const MAX_SESSIONS = 100;
const MAX_CONTROL_POINTS = 512;
const MAX_HISTORY = 100;
const MAX_JOBS = 50;
const JOB_RETENTION_MS = 10 * 60 * 1000;
const STITCH_JPEG_QUALITY = 90;

export class WorkspaceError extends Error {
  status: number;
  code: string;
  constructor(status: number, message: string, code = "workspace_error") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const projectQueues = new Map<string, Promise<unknown>>();

async function withProjectLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = projectQueues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(fn);
  projectQueues.set(key, next);
  void next.finally(() => {
    if (projectQueues.get(key) === next) projectQueues.delete(key);
  }).catch(() => undefined);
  return next;
}

// ── Project / session file helpers ──────────────────────────────

interface WorkspaceProject {
  dieId: string;
  projectDir: string;
}

async function requireProject(dataRoot: string, dieId: string): Promise<WorkspaceProject> {
  if (!SAFE_PROJECT_ID.test(dieId)) throw new WorkspaceError(400, "Invalid project id", "invalid_project");
  try {
    await readDieRecord(dataRoot, dieId);
  } catch {
    throw new WorkspaceError(404, "Project not found", "project_not_found");
  }
  const resolved = await resolveProjectDir(dataRoot, dieId);
  if (!resolved.available) throw new WorkspaceError(404, "Project folder unavailable", "project_unavailable");
  return { dieId, projectDir: resolved.dir };
}

export function workspaceSessionsFile(projectDir: string): string {
  return workspaceSessionsPath(projectDir, path.join);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function point(value: unknown): { x: number; y: number } {
  if (!isRecord(value)) return { x: 0, y: 0 };
  return { x: finiteNumber(value.x, 0), y: finiteNumber(value.y, 0) };
}

export function sanitizeWorkspaceSource(raw: unknown): WorkspaceSource | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const scope: WorkspaceScope | null = raw.scope === "global" || raw.scope === "project" ? raw.scope : null;
  const assetId = typeof raw.assetId === "string" ? raw.assetId : "";
  if (!id || !scope || !ASSET_ID.test(assetId)) return null;
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 200) : assetId.slice(0, 12);
  const sha256 = typeof raw.sha256 === "string" && ASSET_ID.test(raw.sha256) ? raw.sha256 : assetId;
  const source: WorkspaceSource = { id: id.slice(0, 64), scope, assetId, sha256, name };
  if (typeof raw.originalFilename === "string") source.originalFilename = raw.originalFilename.slice(0, 255);
  if (typeof raw.width === "number" && Number.isFinite(raw.width) && raw.width > 0) {
    source.width = Math.round(raw.width);
  }
  if (typeof raw.height === "number" && Number.isFinite(raw.height) && raw.height > 0) {
    source.height = Math.round(raw.height);
  }
  if (typeof raw.format === "string") source.format = raw.format.slice(0, 16);
  return source;
}

function sanitizeAutoResult(raw: unknown): WorkspaceAutoResult | null {
  if (!isRecord(raw)) return null;
  const method = typeof raw.method === "string" ? raw.method.slice(0, 80) : "ncc-coarse-to-fine";
  const params = isRecord(raw.params) ? raw.params : {};
  return {
    method,
    params,
    dx: finiteNumber(raw.dx, 0),
    dy: finiteNumber(raw.dy, 0),
    rotationDeg: finiteNumber(raw.rotationDeg, 0),
    scale: finiteNumber(raw.scale, 1),
    score: finiteNumber(raw.score, 0),
    lowConfidence: raw.lowConfidence === true,
    elapsedMs: typeof raw.elapsedMs === "number" && Number.isFinite(raw.elapsedMs) ? raw.elapsedMs : 0
  };
}

function sanitizeControlPoints(raw: unknown): WorkspaceControlPoint[] {
  if (!Array.isArray(raw)) return [];
  const out: WorkspaceControlPoint[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_CONTROL_POINTS) break;
    if (!isRecord(item)) continue;
    const id = typeof item.id === "string" && item.id.trim() ? item.id.trim().slice(0, 64) : `cp-${out.length}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const role = item.role === "check" || item.role === "disabled" ? item.role : "fit";
    out.push({ id, ref: point(item.ref), move: point(item.move), role });
  }
  return out;
}

function sanitizeAppliedRegistration(raw: unknown): WorkspaceAppliedRegistration | null {
  if (!isRecord(raw)) return null;
  const model = sanitizeRegistrationModel(raw.model);
  if (!model) return null;
  const spec = normalizeModelSpec(raw.spec);
  if (spec.kind !== model.kind) spec.kind = model.kind;
  const fitPointIds = Array.isArray(raw.fitPointIds)
    ? raw.fitPointIds
        .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
        .map((value) => value.trim().slice(0, 64))
        .slice(0, MAX_CONTROL_POINTS)
    : [];
  const applied: WorkspaceAppliedRegistration = {
    spec,
    model,
    fitPointIds,
    fitPointCount: Math.max(
      0,
      Math.min(MAX_CONTROL_POINTS, Math.round(finiteNumber(raw.fitPointCount, fitPointIds.length)))
    ),
    fitRms: Math.max(0, finiteNumber(raw.fitRms, 0)),
    fittedAt:
      typeof raw.fittedAt === "string" && raw.fittedAt.trim()
        ? raw.fittedAt.trim().slice(0, 64)
        : new Date(0).toISOString()
  };
  const finiteOrNull = (value: unknown, min: number): number | null | undefined => {
    if (value === null) return null;
    if (typeof value === "number" && Number.isFinite(value) && value >= min) return value;
    return undefined;
  };
  const fitRmsUm = finiteOrNull(raw.fitRmsUm, 0);
  if (fitRmsUm !== undefined) applied.fitRmsUm = fitRmsUm;
  const checkRms = finiteOrNull(raw.checkRms, 0);
  if (checkRms !== undefined) applied.checkRms = checkRms;
  const checkRmsUm = finiteOrNull(raw.checkRmsUm, 0);
  if (checkRmsUm !== undefined) applied.checkRmsUm = checkRmsUm;
  if (typeof raw.checkPointCount === "number" && Number.isFinite(raw.checkPointCount) && raw.checkPointCount >= 0) {
    applied.checkPointCount = Math.min(MAX_CONTROL_POINTS, Math.round(raw.checkPointCount));
  }
  if (typeof raw.signature === "string" && raw.signature.length > 0) {
    applied.signature = raw.signature.slice(0, 65536);
  }
  return applied;
}

function sanitizeRegistration(raw: unknown, existing?: WorkspaceSession): WorkspaceRegistration {
  const input = isRecord(raw) ? raw : existing?.registration ? (existing.registration as unknown as Record<string, unknown>) : {};
  const selectedModel = normalizeModelSpec(input.selectedModel);
  const appliedModel = sanitizeAppliedRegistration(input.appliedModel);
  const display = input.display
    ? normalizeRegistrationDisplay(
        isRecord(input.display) ? (input.display as Partial<WorkspaceRegistrationDisplay>) : undefined
      )
    : normalizeRegistrationDisplay(
        existing?.registration?.display ?? defaultRegistrationDisplay()
      );
  return { selectedModel, appliedModel, display };
}

function sanitizeSessionExportConfig(
  raw: unknown,
  schemaVersion: 1 | 2,
  existing?: WorkspaceSession
): WorkspaceExportConfig {
  const source = raw !== undefined ? raw : existing?.exportConfig;
  if (!isRecord(source)) return defaultExportConfig(schemaVersion);
  return normalizeExportConfig(source as Partial<WorkspaceExportConfig>, schemaVersion);
}

export function sanitizeWorkspaceSession(
  raw: unknown,
  options: { existing?: WorkspaceSession; now?: Date } = {}
): WorkspaceSession {
  if (!isRecord(raw)) throw new WorkspaceError(400, "Invalid session", "invalid_session");
  const now = (options.now ?? new Date()).toISOString();
  const existing = options.existing;
  const rawId = typeof raw.id === "string" && SESSION_ID.test(raw.id) ? raw.id : existing?.id;
  const id = rawId ?? `ws-${crypto.randomBytes(6).toString("hex")}`;
  const name =
    typeof raw.name === "string" && raw.name.trim()
      ? raw.name.trim().slice(0, 200)
      : existing?.name ?? "Untitled session";
  const mode: WorkspaceMode = raw.mode === "stitch" ? "stitch" : "registration";
  const sources: WorkspaceSource[] = [];
  const seenSourceIds = new Set<string>();
  if (Array.isArray(raw.sources)) {
    for (const item of raw.sources) {
      if (sources.length >= WORKSPACE_MAX_SOURCES) break;
      const source = sanitizeWorkspaceSource(item);
      if (!source || seenSourceIds.has(source.id)) continue;
      seenSourceIds.add(source.id);
      sources.push(source);
    }
  }
  const ensureId = (value: unknown): string | null =>
    typeof value === "string" && seenSourceIds.has(value) ? value : null;
  let referenceId = ensureId(raw.referenceId);
  let moveId = ensureId(raw.moveId);
  if (!referenceId && sources[0]) referenceId = sources[0].id;
  if (!moveId) moveId = sources.find((s) => s.id !== referenceId)?.id ?? null;
  if (moveId === referenceId) moveId = sources.find((s) => s.id !== referenceId)?.id ?? null;

  const method: WorkspaceSession["method"] =
    raw.method === "control-points" || raw.method === "auto" ? raw.method : "manual";
  const stitchRaw = isRecord(raw.stitch) ? (raw.stitch as Partial<WorkspaceStitchConfig>) : existing?.stitch;
  const schemaVersion: 1 | 2 =
    raw.schemaVersion === 2 || (raw.schemaVersion === undefined && existing?.schemaVersion === 2) ? 2 : 1;
  const existingAlignment =
    existing?.alignmentMode === "manual" || existing?.alignmentMode === "auto"
      ? existing.alignmentMode
      : undefined;
  const alignmentMode: WorkspaceAlignmentMode =
    raw.alignmentMode === "manual" || raw.alignmentMode === "auto"
      ? raw.alignmentMode
      : existingAlignment ?? (schemaVersion === 1 ? "manual" : "auto");
  const session: WorkspaceSession = {
    id,
    name,
    mode,
    alignmentMode,
    createdAt: existing?.createdAt ?? (typeof raw.createdAt === "string" ? raw.createdAt : now),
    updatedAt: now,
    sources,
    referenceId,
    moveId,
    transform: normalizeTransform(isRecord(raw.transform) ? raw.transform : undefined),
    controlPoints: sanitizeControlPoints(raw.controlPoints),
    method,
    auto: sanitizeAutoResult(raw.auto ?? null),
    stitch: normalizeStitchConfig(stitchRaw ?? undefined),
    history: Array.isArray(raw.history)
      ? raw.history.filter((entry): entry is string => typeof entry === "string").slice(-MAX_HISTORY)
      : [],
    schemaVersion,
    registration: sanitizeRegistration(raw.registration, existing),
    exportConfig: sanitizeSessionExportConfig(raw.exportConfig, schemaVersion, existing)
  };
  return session;
}

export async function readWorkspaceSessions(
  projectDir: string
): Promise<WorkspaceSessionsFile> {
  const filePath = workspaceSessionsFile(projectDir);
  let text: string;
  try {
    text = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, sessions: [] };
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { version: 1, sessions: [] };
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.sessions)) return { version: 1, sessions: [] };
  const sessions: WorkspaceSession[] = [];
  const seen = new Set<string>();
  for (const raw of parsed.sessions) {
    if (sessions.length >= MAX_SESSIONS) break;
    if (!isRecord(raw) || typeof raw.id !== "string" || !SESSION_ID.test(raw.id)) continue;
    try {
      const session = sanitizeWorkspaceSession(raw);
      if (seen.has(session.id)) continue;
      seen.add(session.id);
      sessions.push(session);
    } catch {
      // Broken records are dropped instead of poisoning the list.
    }
  }
  return { version: 1, sessions };
}

async function writeWorkspaceSessions(projectDir: string, file: WorkspaceSessionsFile): Promise<void> {
  const filePath = workspaceSessionsFile(projectDir);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await writeJsonAtomic(filePath, { version: 1, sessions: file.sessions.slice(0, MAX_SESSIONS) });
}

// ── Source resolution & raw pixels ──────────────────────────────

interface ResolvedSource {
  filePath: string;
  format: string;
  libraryRoot: string;
  width?: number;
  height?: number;
}

export async function resolveWorkspaceSource(
  dataRoot: string,
  projectDir: string,
  source: { scope: WorkspaceScope; assetId: string }
): Promise<ResolvedSource> {
  if (!ASSET_ID.test(source.assetId)) throw new WorkspaceError(400, "Invalid asset id", "invalid_asset");
  const libraryRoot =
    source.scope === "global" ? globalLibraryDir(dataRoot) : projectLibraryDirForDir(projectDir);
  const found = await readLibraryAsset(libraryRoot, source.assetId);
  if (!found) throw new WorkspaceError(404, `Source not found: ${source.assetId.slice(0, 12)}`, "source_not_found");
  return {
    filePath: found.filePath,
    format: found.format,
    libraryRoot,
    width: found.asset.width,
    height: found.asset.height
  };
}

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8Array;
}

export async function loadSourceRgba(
  filePath: string,
  format: string,
  scale = 1
): Promise<RgbaImage> {
  const dims = await readSourceDimensions(filePath, format);
  const targetW = Math.max(1, Math.round(dims.width * scale));
  const targetH = Math.max(1, Math.round(dims.height * scale));
  const needsResize = targetW !== dims.width || targetH !== dims.height;
  if (format === "qoi") {
    const decoded = await readQoiFile(filePath);
    if (!needsResize) {
      return {
        width: decoded.width,
        height: decoded.height,
        data: new Uint8Array(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength).slice()
      };
    }
    const { data, info } = await sharp(Buffer.from(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength), {
      raw: { width: decoded.width, height: decoded.height, channels: 4 }
    })
      .resize(targetW, targetH, { fit: "fill" })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return { width: info.width, height: info.height, data };
  }
  let pipeline = sharp(filePath, { failOn: "none" });
  if (needsResize) pipeline = pipeline.resize(targetW, targetH, { fit: "fill" });
  const { data, info } = await pipeline.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 4) throw new WorkspaceError(500, "Unexpected decoded channel count", "decode_error");
  return { width: info.width, height: info.height, data };
}

// ── Pixel renderer (pure JS, used for render + stitch) ──────────

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export function parseHexColor(hex: string): RgbaColor {
  const match = /^#?([0-9a-fA-F]{6})$/.exec(hex);
  if (!match) return { r: 18, g: 18, b: 20, a: 255 };
  const n = Number.parseInt(match[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 255 };
}

export function createRenderCanvas(width: number, height: number, background: RgbaColor): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  if (background.a > 0) {
    for (let i = 0; i < data.length; i += 4) {
      data[i] = background.r;
      data[i + 1] = background.g;
      data[i + 2] = background.b;
      data[i + 3] = background.a;
    }
  }
  return { width, height, data };
}

export interface LayerOptions {
  opacity?: number;
  /** Linear ramp along a source axis for row/col overlap blending. */
  featherAxis?: "x" | "y" | null;
  featherLength?: number;
  /** Manual mosaics may overlap in any direction. One weight per output pixel. */
  weights?: Uint8Array;
}

/**
 * Composite `image` onto `canvas` using the workspace transform (source →
 * canvas coordinates). Straight-alpha RGBA in, straight-alpha RGBA out.
 */
export function compositeTransformedLayer(
  canvas: RgbaImage,
  image: RgbaImage,
  transform: WorkspaceTransform,
  options: LayerOptions = {}
): void {
  const m = transformMatrix(transform);
  const det = m.a * m.d - m.b * m.c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return;
  const ia = m.d / det;
  const ib = -m.b / det;
  const ic = -m.c / det;
  const id = m.a / det;
  const ie = -(ia * m.e + ib * m.f);
  const ifv = -(ic * m.e + id * m.f);
  const bounds = transformBounds(image.width, image.height, transform);
  const xStart = Math.max(0, Math.floor(bounds.x));
  const xEnd = Math.min(canvas.width, Math.ceil(bounds.x + bounds.width));
  const yStart = Math.max(0, Math.floor(bounds.y));
  const yEnd = Math.min(canvas.height, Math.ceil(bounds.y + bounds.height));
  if (xEnd <= xStart || yEnd <= yStart) return;

  const opacity = Math.min(1, Math.max(0, options.opacity ?? 1));
  const featherAxis = options.featherAxis ?? null;
  const featherLength = Math.max(0, options.featherLength ?? 0);

  const sw = image.width;
  const sh = image.height;
  const src = image.data;
  const dst = canvas.data;
  const cw = canvas.width;
  const weights = options.weights;
  const integerShift = m.a === 1 && m.b === 0 && m.c === 0 && m.d === 1 &&
    Number.isInteger(m.e) && Number.isInteger(m.f) && opacity === 1 && !featherAxis;
  const ramp = Math.min(featherLength, Math.min(sw, sh) / 2);

  for (let oy = yStart; oy < yEnd; oy += 1) {
    const qy = oy + 0.5;
    for (let ox = xStart; ox < xEnd; ox += 1) {
      // The usual microscope mosaic is an integer translation of opaque
      // pixels. Avoid four bilinear samples and alpha divisions per pixel.
      if (integerShift) {
        const x = ox - m.e, y = oy - m.f;
        const si = (y * sw + x) * 4;
        if (src[si + 3] === 255) {
          const pixel = oy * cw + ox, di = pixel * 4;
          let previous = 0, weight = 1;
          if (weights && ramp > 0) {
            previous = weights[pixel];
            const distance = Math.min(x, sw - x - 1, y, sh - y - 1) + 0.5;
            weight = Math.max(1, Math.round(63 * Math.min(1, distance / ramp)));
            weights[pixel] = Math.min(255, previous + weight);
          }
          if (previous === 0) {
            dst[di] = src[si];
            dst[di + 1] = src[si + 1];
            dst[di + 2] = src[si + 2];
          } else {
            for (let c = 0; c < 3; c++) {
              dst[di + c] = Math.round((src[si + c] * weight + dst[di + c] * previous) / (weight + previous));
            }
          }
          dst[di + 3] = 255;
          continue;
        }
      }
      const qx = ox + 0.5;
      const spx = ia * qx + ib * qy + ie;
      const spy = ic * qx + id * qy + ifv;
      if (spx < 0 || spx > sw || spy < 0 || spy > sh) continue;
      const u = spx - 0.5;
      const v = spy - 0.5;
      const x0 = Math.floor(u);
      const y0 = Math.floor(v);
      const fx = u - x0;
      const fy = v - y0;
      const xa = x0 < 0 ? 0 : x0 >= sw - 1 ? sw - 1 : x0;
      const xb = xa + 1 < sw ? xa + 1 : xa;
      const ya = y0 < 0 ? 0 : y0 >= sh - 1 ? sh - 1 : y0;
      const yb = ya + 1 < sh ? ya + 1 : ya;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      const i00 = (ya * sw + xa) * 4;
      const i10 = (ya * sw + xb) * 4;
      const i01 = (yb * sw + xa) * 4;
      const i11 = (yb * sw + xb) * 4;
      const a00 = src[i00 + 3] / 255;
      const a10 = src[i10 + 3] / 255;
      const a01 = src[i01 + 3] / 255;
      const a11 = src[i11 + 3] / 255;
      const pa = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;
      if (pa <= 0) continue;
      const pr = (src[i00] * a00 * w00 + src[i10] * a10 * w10 + src[i01] * a01 * w01 + src[i11] * a11 * w11) / pa;
      const pg = (src[i00 + 1] * a00 * w00 + src[i10 + 1] * a10 * w10 + src[i01 + 1] * a01 * w01 + src[i11 + 1] * a11 * w11) / pa;
      const pb = (src[i00 + 2] * a00 * w00 + src[i10 + 2] * a10 * w10 + src[i01 + 2] * a01 * w01 + src[i11 + 2] * a11 * w11) / pa;
      let alpha = pa * opacity;
      if (featherAxis && featherLength > 0) {
        const local = featherAxis === "x" ? spx : spy;
        const ramp = Math.min(1, Math.max(0, local / featherLength));
        alpha *= ramp;
      }
      if (alpha <= 0) continue;
      const di = (oy * cw + ox) * 4;
      if (weights && ramp > 0) {
        const distance = Math.min(spx, spy, sw - spx, sh - spy);
        const weight = Math.max(1, Math.round(63 * Math.min(1, distance / ramp) * alpha));
        const previous = weights[di / 4];
        weights[di / 4] = Math.min(255, previous + weight);
        if (previous) alpha *= weight / (previous + weight);
      }
      const da = dst[di + 3] / 255;
      const outA = alpha + da * (1 - alpha);
      if (outA <= 0) continue;
      const invOut = 1 / outA;
      dst[di] = Math.round((pr * alpha + dst[di] * da * (1 - alpha)) * invOut);
      dst[di + 1] = Math.round((pg * alpha + dst[di + 1] * da * (1 - alpha)) * invOut);
      dst[di + 2] = Math.round((pb * alpha + dst[di + 2] * da * (1 - alpha)) * invOut);
      dst[di + 3] = Math.round(outA * 255);
    }
  }
}

export async function encodeRenderCanvas(
  canvas: RgbaImage,
  format: "png" | "jpeg"
): Promise<Buffer> {
  const base = sharp(Buffer.from(canvas.data.buffer, canvas.data.byteOffset, canvas.data.byteLength), {
    raw: { width: canvas.width, height: canvas.height, channels: 4 }
  });
  return format === "jpeg" ? base.jpeg({ quality: STITCH_JPEG_QUALITY }).toBuffer() : base.png().toBuffer();
}

// ── Registered copy render ──────────────────────────────────────

export interface RenderRegisteredResult {
  asset: { id: string; name: string; width: number; height: number };
  width: number;
  height: number;
  frame: "reference" | "movingBounds";
  modelKind: RegistrationModel["kind"];
  interpolation: string;
}

function buildRegistrationProvenance(params: {
  session: WorkspaceSession;
  source: WorkspaceSource;
  referenceSource?: WorkspaceSource;
  model: RegistrationModel;
  applied: WorkspaceAppliedRegistration | null;
  frame: string;
  interpolation: string;
  width: number;
  height: number;
}): ImageLibraryProvenance {
  const ids = [params.referenceSource?.assetId, params.source.assetId].filter(
    (value): value is string => typeof value === "string"
  );
  const provenance: ImageLibraryProvenance = {
    kind: "registration-render",
    createdAt: new Date().toISOString(),
    sourceAssetIds: Array.from(new Set(ids)),
    modelKind: params.model.kind,
    modelSummary: modelSummary(params.model),
    modelParameters: {
      spec: params.applied?.spec ?? defaultModelSpec(params.model.kind),
      fitPointCount: params.applied?.fitPointCount ?? null,
      fitRms: params.applied?.fitRms ?? null,
      ...(params.applied?.fitRmsUm !== undefined ? { fitRmsUm: params.applied.fitRmsUm } : {}),
      ...(params.applied?.checkRms !== undefined ? { checkRms: params.applied.checkRms } : {})
    },
    exportFrame: params.frame,
    interpolation: params.interpolation,
    width: params.width,
    height: params.height,
    rendererVersion: 2
  };
  if (params.session.id) provenance.sessionId = params.session.id;
  if (params.session.name) provenance.sessionName = params.session.name;
  if (params.referenceSource) provenance.referenceAssetId = params.referenceSource.assetId;
  provenance.movingAssetId = params.source.assetId;
  return provenance;
}

async function archiveRegisteredPng(params: {
  dataRoot: string;
  project: WorkspaceProject;
  session: WorkspaceSession;
  source: WorkspaceSource;
  png: Buffer;
  width: number;
  height: number;
  provenance: ImageLibraryProvenance;
}): Promise<RenderRegisteredResult> {
  const tmpDir = path.join(params.dataRoot, "tmp");
  await fs.mkdir(tmpDir, { recursive: true });
  const tmpPath = path.join(tmpDir, `workspace-render-${crypto.randomBytes(6).toString("hex")}.png`);
  try {
    await fs.writeFile(tmpPath, params.png);
    const libraryRoot = projectLibraryDirForDir(params.project.projectDir);
    const baseName = params.source.name.replace(/\.[a-z0-9]{1,8}$/i, "") || "image";
    const result = await addImageToLibrary(
      libraryRoot,
      tmpPath,
      `${baseName}.registered.png`,
      { name: `${params.session.name || baseName} registered`, provenance: params.provenance }
    );
    if (!result) throw new WorkspaceError(400, "Unable to archive rendered image", "archive_failed");
    return {
      asset: { id: result.asset.id, name: result.asset.name, width: result.asset.width, height: result.asset.height },
      width: result.asset.width,
      height: result.asset.height,
      frame: params.provenance.exportFrame === "reference" ? "reference" : "movingBounds",
      modelKind: (params.provenance.modelKind ?? "similarity") as RegistrationModel["kind"],
      interpolation: params.provenance.interpolation ?? "bilinear"
    };
  } finally {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
  }
}

function assertOutputLimits(width: number, height: number): void {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < 1 ||
    height < 1 ||
    width > WORKSPACE_MAX_OUTPUT_EDGE ||
    height > WORKSPACE_MAX_OUTPUT_EDGE ||
    width * height > WORKSPACE_MAX_OUTPUT_PIXELS
  ) {
    throw new WorkspaceError(400, "Registered output exceeds workspace limits", "output_too_large");
  }
}

export async function renderRegisteredCopy(
  dataRoot: string,
  project: WorkspaceProject,
  session: WorkspaceSession
): Promise<RenderRegisteredResult> {
  const moveId = session.moveId ?? session.sources.find((s) => s.id !== session.referenceId)?.id ?? session.sources[0]?.id;
  const source = session.sources.find((s) => s.id === moveId);
  if (!source) throw new WorkspaceError(400, "Session has no moving source", "missing_source");
  const resolved = await resolveWorkspaceSource(dataRoot, project.projectDir, source);
  const dims = await readSourceDimensions(resolved.filePath, resolved.format);
  if (Math.max(dims.width, dims.height) > WORKSPACE_MAX_SOURCE_EDGE) {
    throw new WorkspaceError(400, "Source exceeds the maximum edge", "source_too_large");
  }
  const image = await loadSourceRgba(resolved.filePath, resolved.format, 1);
  const schemaVersion: 1 | 2 = session.schemaVersion === 2 ? 2 : 1;
  const exportConfig = normalizeExportConfig(session.exportConfig, schemaVersion);
  const applied = session.registration?.appliedModel ?? null;
  const frame = exportConfig.frame;
  const interpolation = exportConfig.interpolation;
  const legacyModel = legacySimilarityFromTransform(normalizeTransform(session.transform));
  const model: RegistrationModel = applied?.model ?? legacyModel;
  let referenceSource = session.sources.find((s) => s.id === session.referenceId);

  // Legacy schema v1 path: moving-bounds similarity compositor kept byte-for-byte
  // compatible with the Gate 7 renderer.
  if (!applied && frame === "movingBounds") {
    const transform = normalizeTransform(session.transform);
    const bounds = transformBounds(image.width, image.height, transform);
    const originX = Math.floor(bounds.x);
    const originY = Math.floor(bounds.y);
    const width = Math.ceil(bounds.x + bounds.width) - originX;
    const height = Math.ceil(bounds.y + bounds.height) - originY;
    assertOutputLimits(width, height);
    const canvas = createRenderCanvas(width, height, { r: 0, g: 0, b: 0, a: 0 });
    compositeTransformedLayer(canvas, image, { ...transform, dx: transform.dx - originX, dy: transform.dy - originY });
    const png = await encodeRenderCanvas(canvas, "png");
    const provenance = buildRegistrationProvenance({
      session,
      source,
      referenceSource,
      model: legacyModel,
      applied: null,
      frame,
      interpolation: "bilinear",
      width,
      height
    });
    return archiveRegisteredPng({ dataRoot, project, session, source, png, width, height, provenance });
  }

  // Model-based inverse mapping into the reference frame (or model bounds).
  let width: number;
  let height: number;
  let originX = 0;
  let originY = 0;
  if (frame === "reference") {
    const refId = session.referenceId ?? session.sources.find((s) => s.id !== moveId)?.id ?? moveId;
    const refSource = session.sources.find((s) => s.id === refId) ?? source;
    referenceSource = refSource;
    const sameSource =
      refSource.id === source.id && refSource.scope === source.scope && refSource.assetId === source.assetId;
    const refDims = sameSource
      ? dims
      : await (async () => {
          const refResolved = await resolveWorkspaceSource(dataRoot, project.projectDir, refSource);
          return readSourceDimensions(refResolved.filePath, refResolved.format);
        })();
    if (Math.max(refDims.width, refDims.height) > WORKSPACE_MAX_SOURCE_EDGE) {
      throw new WorkspaceError(400, "Reference source exceeds the maximum edge", "source_too_large");
    }
    width = refDims.width;
    height = refDims.height;
    originX = 0;
    originY = 0;
  } else {
    const bounds = transformedBoundsForModel(model, image.width, image.height, 64);
    if (!bounds || !Number.isFinite(bounds.width) || !Number.isFinite(bounds.height) || bounds.width <= 0 || bounds.height <= 0) {
      throw new WorkspaceError(400, "Registration model has no finite bounds", "degenerate_model");
    }
    originX = Math.floor(bounds.x);
    originY = Math.floor(bounds.y);
    width = Math.ceil(bounds.x + bounds.width) - originX;
    height = Math.ceil(bounds.y + bounds.height) - originY;
  }
  assertOutputLimits(width, height);
  const background =
    exportConfig.background === "transparent"
      ? { r: 0, g: 0, b: 0, a: 0 }
      : parseHexColor(exportConfig.background);
  const canvas = createRenderCanvas(width, height, background);
  const bandRows = Math.max(16, Math.min(2048, exportConfig.bandRows));
  for (let oy = 0; oy < height; oy += bandRows) {
    renderInverseMappedBand(image, canvas, model, {
      originX: 0,
      originY: oy,
      width,
      height: Math.min(bandRows, height - oy),
      referenceOriginX: originX,
      referenceOriginY: originY,
      interpolation
    });
  }
  const png = await encodeRenderCanvas(canvas, "png");
  const provenance = buildRegistrationProvenance({
    session,
    source,
    referenceSource,
    model,
    applied,
    frame,
    interpolation,
    width,
    height
  });
  return archiveRegisteredPng({ dataRoot, project, session, source, png, width, height, provenance });
}

// ── Stitch job manager ──────────────────────────────────────────

export type StitchJobStatus = "queued" | "running" | "done" | "error" | "cancelled";

export interface StitchJobView {
  jobId: string;
  status: StitchJobStatus;
  phase: string;
  progress: number;
  message: string;
  resultAssetId?: string;
  items?: WorkspaceStitchItem[];
  error?: string;
  width?: number;
  height?: number;
  elapsedMs?: number;
}

interface StitchJobInternal extends StitchJobView {
  dieId: string;
  createdAt: number;
  updatedAt: number;
  cancelRequested: boolean;
}

export interface StitchJobManager {
  submit(dieId: string, session: WorkspaceSession, action?: "auto" | "refine" | "render"): string;
  get(dieId: string, jobId: string): StitchJobView | null;
  cancel(dieId: string, jobId: string): boolean;
}

export function createStitchJobManager(config: { dataRoot: string }): StitchJobManager {
  const jobs = new Map<string, StitchJobInternal>();
  const queues = new Map<string, Promise<void>>();

  function prune(): void {
    const now = Date.now();
    const finished = Array.from(jobs.values())
      .filter((job) => job.status !== "queued" && job.status !== "running")
      .sort((a, b) => a.updatedAt - b.updatedAt);
    for (const job of finished) {
      if (now - job.updatedAt > JOB_RETENTION_MS) jobs.delete(job.jobId);
    }
    const remainingFinished = Array.from(jobs.values())
      .filter((job) => job.status !== "queued" && job.status !== "running")
      .sort((a, b) => a.updatedAt - b.updatedAt);
    while (jobs.size > MAX_JOBS && remainingFinished.length > 0) {
      const victim = remainingFinished.shift();
      if (victim) jobs.delete(victim.jobId);
    }
  }

  function view(job: StitchJobInternal): StitchJobView {
    return {
      jobId: job.jobId,
      status: job.status,
      phase: job.phase,
      progress: job.progress,
      message: job.message,
      ...(job.items ? { items: job.items } : {}),
      ...(job.resultAssetId ? { resultAssetId: job.resultAssetId } : {}),
      ...(job.error ? { error: job.error } : {}),
      ...(job.width !== undefined ? { width: job.width } : {}),
      ...(job.height !== undefined ? { height: job.height } : {}),
      ...(job.elapsedMs !== undefined ? { elapsedMs: job.elapsedMs } : {})
    };
  }

  async function runJob(job: StitchJobInternal, session: WorkspaceSession, action: "auto" | "refine" | "render"): Promise<void> {
    const started = Date.now();
    const update = (patch: Partial<StitchJobInternal>): void => {
      Object.assign(job, patch);
      job.updatedAt = Date.now();
    };
    if (job.cancelRequested) {
      update({ status: "cancelled", phase: "cancelled", message: "Stitch cancelled", elapsedMs: Date.now() - started });
      return;
    }
    update({ status: "running", phase: "loading", progress: 5, message: "Loading sources" });
    try {
      const { projectDir: projectKey } = await requireProject(config.dataRoot, job.dieId);
      const configStitch = normalizeStitchConfig(session.stitch);
      if (session.sources.length === 0) throw new WorkspaceError(400, "No stitch inputs selected", "no_sources");
      if (session.sources.length > WORKSPACE_MAX_SOURCES) {
        throw new WorkspaceError(400, "Too many stitch inputs", "too_many_sources");
      }
      interface PreparedInput {
        source: WorkspaceSource;
        filePath: string;
        format: string;
        width: number;
        height: number;
      }
      const prepared: PreparedInput[] = [];
      for (const source of session.sources) {
        if (job.cancelRequested) throw new StitchCancelled();
        const resolved = await resolveWorkspaceSource(config.dataRoot, projectKey, source);
        const dims = await readSourceDimensions(resolved.filePath, resolved.format);
        const maxEdge = Math.max(dims.width, dims.height);
        if (maxEdge > WORKSPACE_MAX_SOURCE_EDGE) {
          throw new WorkspaceError(400, `Source exceeds ${WORKSPACE_MAX_SOURCE_EDGE}px edge`, "source_too_large");
        }
        prepared.push({
          source,
          filePath: resolved.filePath,
          format: resolved.format,
          width: dims.width,
          height: dims.height
        });
      }

      if (action !== "render") {
        const items = await alignStitchTiles(
          prepared.map(({ source, width, height, filePath, format }) => ({
            id: source.id, width, height,
            async load(scale: number) {
              if (job.cancelRequested) throw new StitchCancelled();
              const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
              const image = format === "qoi"
                ? sharp((await readQoiFile(filePath)).data, { raw: { width, height, channels: 4 } })
                : sharp(filePath);
              const data = await image.resize(w, h, { fit: "fill" }).removeAlpha().greyscale().raw().toBuffer();
              return { width: w, height: h, data };
            }
          })),
          action === "refine" ? configStitch.items : undefined,
          progress => {
            if (job.cancelRequested) throw new StitchCancelled();
            update({ phase: "aligning", message: "Matching overlaps", progress });
          }
        );
        update({ status: "done", phase: "aligned", progress: 100, message: "Layout ready", items, elapsedMs: Date.now() - started });
        return;
      }
      const layout = stitchOutput(
        prepared.map((p) => ({ id: p.source.id, width: p.width, height: p.height })),
        configStitch
      );
      if (!layout.ok) {
        throw new WorkspaceError(400, `Stitch layout rejected: ${layout.error}`, layout.error);
      }
      const background = parseHexColor(layout.config.background);
      const canvas = createRenderCanvas(layout.width, layout.height, background);
      const weights = configStitch.layout === "manual" && configStitch.featherPx > 0
        ? new Uint8Array(layout.width * layout.height) : undefined;

      for (let index = 0; index < prepared.length; index += 1) {
        if (job.cancelRequested) throw new StitchCancelled();
        const input = prepared[index];
        const placement = layout.placements[index];
        const baseProgress = 10 + Math.floor((index / prepared.length) * 80);
        update({
          phase: `rendering ${index + 1}/${prepared.length}`,
          progress: baseProgress,
          message: `Rendering ${input.source.name}`
        });
        const rgba = await loadSourceRgba(input.filePath, input.format, layout.scale);
        if (job.cancelRequested) throw new StitchCancelled();
        compositeTransformedLayer(canvas, rgba, placement.transform, {
          featherAxis: placement.featherAxis,
          featherLength: weights ? configStitch.featherPx * layout.scale : placement.featherLength,
          weights
        });
      }
      if (job.cancelRequested) throw new StitchCancelled();
      update({ phase: "encoding", progress: 92, message: "Encoding stitched image" });
      const jpeg = await encodeRenderCanvas(canvas, "jpeg");
      if (job.cancelRequested) throw new StitchCancelled();
      update({ phase: "archiving", progress: 96, message: "Archiving into project library" });
      const tmpDir = path.join(config.dataRoot, "tmp");
      await fs.mkdir(tmpDir, { recursive: true });
      const tmpPath = path.join(tmpDir, `workspace-stitch-${crypto.randomBytes(6).toString("hex")}.jpg`);
      try {
        await fs.writeFile(tmpPath, jpeg);
        const libraryRoot = projectLibraryDirForDir(projectKey);
        const baseName = session.name?.trim() || "stitch";
        const archived = await addImageToLibrary(
          libraryRoot,
          tmpPath,
          `${baseName}.stitched.jpg`,
          {
            name: `${baseName} stitched`,
            provenance: {
              kind: "stitch-render",
              createdAt: new Date().toISOString(),
              sessionId: session.id,
              sessionName: session.name,
              sourceAssetIds: Array.from(new Set(session.sources.map((s) => s.assetId))).slice(0, 32),
              exportFrame: "stitch",
              width: layout.width,
              height: layout.height,
              rendererVersion: 2,
              modelParameters: {
                layout: layout.config.layout,
                featherPx: layout.config.featherPx,
                outputMaxEdge: layout.config.outputMaxEdge,
                scale: layout.scale ?? 1
              }
            }
          }
        );
        if (!archived) throw new WorkspaceError(500, "Unable to archive stitched image", "archive_failed");
        update({
          status: "done",
          phase: "done",
          progress: 100,
          message: "Stitch complete",
          resultAssetId: archived.asset.id,
          width: layout.width,
          height: layout.height,
          elapsedMs: Date.now() - started
        });
      } finally {
        await fs.rm(tmpPath, { force: true }).catch(() => undefined);
      }
    } catch (error) {
      if (error instanceof StitchCancelled || job.cancelRequested) {
        update({
          status: "cancelled",
          phase: "cancelled",
          message: "Stitch cancelled",
          elapsedMs: Date.now() - started
        });
      } else {
        const message = error instanceof Error ? error.message : "Stitch failed";
        update({
          status: "error",
          phase: "error",
          message,
          error: message,
          elapsedMs: Date.now() - started
        });
      }
    }
  }

  return {
    submit(dieId, session, action = "render") {
      prune();
      const jobId = `st-${crypto.randomBytes(8).toString("hex")}`;
      const now = Date.now();
      const job: StitchJobInternal = {
        jobId,
        dieId,
        status: "queued",
        phase: "queued",
        progress: 0,
        message: "Queued",
        createdAt: now,
        updatedAt: now,
        cancelRequested: false
      };
      jobs.set(jobId, job);
      const previous = queues.get(projectKeyOf(dieId)) ?? Promise.resolve();
      const next = previous
        .catch(() => undefined)
        .then(() => runJob(job, session, action))
        .catch(() => undefined);
      queues.set(projectKeyOf(dieId), next);
      void next.finally(() => {
        if (queues.get(projectKeyOf(dieId)) === next) queues.delete(projectKeyOf(dieId));
      });
      return jobId;
    },
    get(dieId, jobId) {
      prune();
      const job = jobs.get(jobId);
      if (!job || job.dieId !== dieId) return null;
      return view(job);
    },
    cancel(dieId, jobId) {
      const job = jobs.get(jobId);
      if (!job || job.dieId !== dieId) return false;
      if (job.status === "done" || job.status === "error" || job.status === "cancelled") return true;
      job.cancelRequested = true;
      job.updatedAt = Date.now();
      if (job.status === "queued") {
        job.status = "cancelled";
        job.phase = "cancelled";
        job.message = "Stitch cancelled";
      }
      return true;
    }
  };
}

class StitchCancelled extends Error {}

function projectKeyOf(dieId: string): string {
  return `stitch-${dieId}`;
}

// ── Router ──────────────────────────────────────────────────────

function sendWorkspaceError(response: Response, error: unknown, next: (err: unknown) => void): void {
  if (error instanceof WorkspaceError) {
    response.status(error.status).json({ error: error.code, message: error.message });
    return;
  }
  next(error);
}

export function createImageWorkspaceRouter(config: {
  dataRoot: string;
  stitchJobs?: StitchJobManager;
}) {
  const router = Router();
  const jobs = config.stitchJobs ?? createStitchJobManager({ dataRoot: config.dataRoot });

  async function loadSessionForRequest(dieId: string, project: WorkspaceProject, request: Request): Promise<WorkspaceSession> {
    const body = (request.body ?? {}) as Record<string, unknown>;
    if (typeof body.sessionId === "string") {
      const file = await readWorkspaceSessions(project.projectDir);
      const existing = file.sessions.find((s) => s.id === body.sessionId);
      if (!existing) throw new WorkspaceError(404, "Session not found", "session_not_found");
      return existing;
    }
    if (isRecord(body.session)) {
      if (
        Array.isArray(body.session.sources) &&
        body.session.sources.length > WORKSPACE_MAX_SOURCES
      ) {
        throw new WorkspaceError(400, "Too many sources", "too_many_sources");
      }
      return sanitizeWorkspaceSession(body.session);
    }
    throw new WorkspaceError(400, "Missing session or sessionId", "invalid_request");
  }

  // GET sessions
  router.get("/api/dies/:dieId/image-workspace/sessions", async (request, response, next) => {
    try {
      const project = await requireProject(config.dataRoot, String(request.params.dieId));
      response.json(await readWorkspaceSessions(project.projectDir));
    } catch (error) {
      sendWorkspaceError(response, error, next);
    }
  });

  // PUT session (upsert)
  router.put("/api/dies/:dieId/image-workspace/sessions", async (request, response, next) => {
    try {
      const dieId = String(request.params.dieId);
      const project = await requireProject(config.dataRoot, dieId);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const raw = isRecord(body.session) ? body.session : body;
      const result = await withProjectLock(`sessions-${project.projectDir}`, async () => {
        const file = await readWorkspaceSessions(project.projectDir);
        const rawId = typeof raw.id === "string" && SESSION_ID.test(raw.id) ? raw.id : undefined;
        const existing = rawId ? file.sessions.find((s) => s.id === rawId) : undefined;
        const session = sanitizeWorkspaceSession(raw, { existing });
        const index = file.sessions.findIndex((s) => s.id === session.id);
        if (index >= 0) file.sessions[index] = session;
        else {
          if (file.sessions.length >= MAX_SESSIONS) {
            throw new WorkspaceError(400, "Session limit reached", "too_many_sessions");
          }
          file.sessions.push(session);
        }
        await writeWorkspaceSessions(project.projectDir, file);
        return session;
      });
      response.json({ session: result });
    } catch (error) {
      sendWorkspaceError(response, error, next);
    }
  });

  // DELETE session
  router.delete("/api/dies/:dieId/image-workspace/sessions/:sessionId", async (request, response, next) => {
    try {
      const project = await requireProject(config.dataRoot, String(request.params.dieId));
      const sessionId = String(request.params.sessionId);
      if (!SESSION_ID.test(sessionId)) throw new WorkspaceError(400, "Invalid session id", "invalid_session");
      const deleted = await withProjectLock(`sessions-${project.projectDir}`, async () => {
        const file = await readWorkspaceSessions(project.projectDir);
        const before = file.sessions.length;
        file.sessions = file.sessions.filter((s) => s.id !== sessionId);
        if (file.sessions.length === before) return false;
        await writeWorkspaceSessions(project.projectDir, file);
        return true;
      });
      if (!deleted) {
        response.status(404).json({ error: "session_not_found", message: "Session not found" });
        return;
      }
      response.json({ ok: true });
    } catch (error) {
      sendWorkspaceError(response, error, next);
    }
  });

  // Auto registration
  router.post("/api/dies/:dieId/image-workspace/register", async (request, response, next) => {
    try {
      const project = await requireProject(config.dataRoot, String(request.params.dieId));
      const body = (request.body ?? {}) as Record<string, unknown>;
      let reference: { scope: WorkspaceScope; assetId: string } | null = null;
      let moving: { scope: WorkspaceScope; assetId: string } | null = null;
      const descriptor = (value: unknown): { scope: WorkspaceScope; assetId: string } | null => {
        if (!isRecord(value)) return null;
        const scope = value.scope === "global" || value.scope === "project" ? value.scope : null;
        const assetId = typeof value.assetId === "string" ? value.assetId : "";
        return scope && ASSET_ID.test(assetId) ? { scope, assetId } : null;
      };
      if (isRecord(body.session)) {
        const session = sanitizeWorkspaceSession(body.session);
        const ref = session.sources.find((s) => s.id === session.referenceId);
        const mov = session.sources.find((s) => s.id === session.moveId);
        if (ref) reference = { scope: ref.scope, assetId: ref.assetId };
        if (mov) moving = { scope: mov.scope, assetId: mov.assetId };
      } else {
        reference = descriptor(body.reference);
        moving = descriptor(body.moving);
      }
      if (!reference || !moving) {
        throw new WorkspaceError(400, "Reference and moving sources are required", "invalid_request");
      }
      const refResolved = await resolveWorkspaceSource(config.dataRoot, project.projectDir, reference);
      const moveResolved = await resolveWorkspaceSource(config.dataRoot, project.projectDir, moving);
      const result = await autoRegisterFiles({
        referencePath: refResolved.filePath,
        referenceFormat: refResolved.format,
        movingPath: moveResolved.filePath,
        movingFormat: moveResolved.format
      });
      response.json({ result });
    } catch (error) {
      sendWorkspaceError(response, error, next);
    }
  });

  // Render registered copy into the project library
  router.post("/api/dies/:dieId/image-workspace/render", async (request, response, next) => {
    try {
      const dieId = String(request.params.dieId);
      const project = await requireProject(config.dataRoot, dieId);
      const session = await loadSessionForRequest(dieId, project, request);
      const result = await renderRegisteredCopy(config.dataRoot, project, session);
      response.status(201).json({ ok: true, ...result });
    } catch (error) {
      sendWorkspaceError(response, error, next);
    }
  });

  // Start stitch job
  router.post("/api/dies/:dieId/image-workspace/stitch", async (request, response, next) => {
    try {
      const dieId = String(request.params.dieId);
      const project = await requireProject(config.dataRoot, dieId);
      const session = await loadSessionForRequest(dieId, project, request);
      // Fail fast on malformed requests the job would reject synchronously.
      if (session.sources.length === 0) throw new WorkspaceError(400, "No stitch inputs selected", "no_sources");
      if (session.sources.length > WORKSPACE_MAX_SOURCES) {
        throw new WorkspaceError(400, "Too many stitch inputs", "too_many_sources");
      }
      const action = request.body?.action;
      const jobId = jobs.submit(dieId, session, action === "auto" || action === "refine" ? action : "render");
      response.status(202).json({ jobId, status: "queued" });
    } catch (error) {
      sendWorkspaceError(response, error, next);
    }
  });

  // Stitch job status
  router.get("/api/dies/:dieId/image-workspace/stitch/:jobId", async (request, response, next) => {
    try {
      const dieId = String(request.params.dieId);
      await requireProject(config.dataRoot, dieId);
      const job = jobs.get(dieId, String(request.params.jobId));
      if (!job) {
        response.status(404).json({ error: "job_not_found", message: "Stitch job not found" });
        return;
      }
      response.json(job);
    } catch (error) {
      sendWorkspaceError(response, error, next);
    }
  });

  // Cancel stitch job
  router.delete("/api/dies/:dieId/image-workspace/stitch/:jobId", async (request, response, next) => {
    try {
      const dieId = String(request.params.dieId);
      await requireProject(config.dataRoot, dieId);
      const ok = jobs.cancel(dieId, String(request.params.jobId));
      if (!ok) {
        response.status(404).json({ error: "job_not_found", message: "Stitch job not found" });
        return;
      }
      response.json({ ok: true });
    } catch (error) {
      sendWorkspaceError(response, error, next);
    }
  });

  return router;
}

export const WORKSPACE_DEFAULTS = {
  featherPx: WORKSPACE_DEFAULT_FEATHER_PX,
  outputMaxEdge: WORKSPACE_DEFAULT_OUTPUT_MAX_EDGE,
  background: WORKSPACE_DEFAULT_BACKGROUND,
  maxOutputPixels: STITCH_MAX_PIXELS
};
