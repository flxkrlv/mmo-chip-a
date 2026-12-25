/**
 * Workspace tile layer: lazy 512 px pyramid tiles drawn over the existing
 * <=1024 px preview so zoomed-in alignment shows real image detail.
 *
 * - One shared bounded LRU cache (<= MAX_CACHED_TILES bitmaps, ~96 MiB worst
 *   case) across every Workspace instance and every source in the session.
 * - Requests go through the process-wide `overlayTileQueue` (6 concurrent) so
 *   panning/zooming does not flood the browser connection pool.
 * - Each frame recomputes the visible native rect, requests missing tiles of
 *   the level matching the current device scale, cancels pending work that
 *   left the viewport, and draws every cached level coarse -> fine (progressive
 *   detail while the target level streams in).
 * - Below `PREVIEW_COVERAGE_LIMIT` the preview already has at least one screen
 *   pixel per preview pixel, so no tiles are requested at fit view.
 * - The manager never touches the server while a source has no manifest yet;
 *   the caller keeps drawing the preview fallback and redraws on `subscribe`.
 */
import { transformMatrix, type WorkspaceTransform } from "shared/imageWorkspace";
import { requestHeaders } from "../api/client";
import {
  libraryTileManifestUrl,
  libraryTileUrl,
  type ImageLibraryScope,
  type ImageLibraryTileLevel,
  type ImageLibraryTileManifest
} from "../api/imageLibrary";
import { overlayTileQueue, type OverlayTileRequest } from "../renderer/layers/overlayTileQueue";

export interface TileViewport {
  scale: number;
  offsetX: number;
  offsetY: number;
}

export interface WorkspaceTileSourceRef {
  scope: ImageLibraryScope;
  assetId: string;
  dieId?: string | null;
  /** Cache-busting version (asset sha256 / updatedAt). */
  version?: string;
}

export interface WorkspaceTileDrawLayer {
  sourceId: string;
  width: number;
  height: number;
  cssWidth: number;
  cssHeight: number;
  dpr: number;
  viewport: TileViewport;
  transform?: WorkspaceTransform | null;
  alpha?: number;
  operation?: CanvasRenderingContext2D["globalCompositeOperation"];
  /** CSS-pixel rectangle of the canvas this layer is visible in (sxs panels). */
  clip?: { x: number; y: number; width: number; height: number };
}

export interface WorkspaceTileDrawer {
  /** Draws cached tiles for the layer and schedules missing ones. Returns true if any tile was drawn. */
  draw(ctx: CanvasRenderingContext2D, layer: WorkspaceTileDrawLayer): boolean;
}

/** Bitmaps kept in memory across all Workspace tile managers. */
export const MAX_WORKSPACE_CACHED_TILES = 96;
/** Device pixels per preview pixel below which the <=1024 px preview is enough. */
export const WORKSPACE_PREVIEW_COVERAGE_LIMIT = 1280;
/** Target tile-pixel to device-pixel ratio; slight over-resolution avoids blur. */
const TILE_DEVICE_RATIO = 1.35;
const TILE_RETRY_MS = 10_000;

interface CachedTile {
  key: string;
  level: number;
  x: number;
  y: number;
  bitmap: ImageBitmap;
}

const tileCache = new Map<string, CachedTile>();

function cacheGet(key: string): CachedTile | null {
  const tile = tileCache.get(key);
  if (!tile) return null;
  // Refresh LRU position.
  tileCache.delete(key);
  tileCache.set(key, tile);
  return tile;
}

function cachePut(tile: CachedTile): void {
  const existing = tileCache.get(tile.key);
  if (existing) {
    tileCache.delete(tile.key);
    if (existing.bitmap !== tile.bitmap) existing.bitmap.close?.();
  }
  tileCache.set(tile.key, tile);
  while (tileCache.size > MAX_WORKSPACE_CACHED_TILES) {
    const oldestKey = tileCache.keys().next().value as string | undefined;
    if (oldestKey === undefined) break;
    const oldest = tileCache.get(oldestKey);
    tileCache.delete(oldestKey);
    oldest?.bitmap.close?.();
  }
}

/** Drop every cached tile bitmap (used by tests and on full workspace teardown). */
export function clearWorkspaceTileCache(): void {
  for (const tile of tileCache.values()) tile.bitmap.close?.();
  tileCache.clear();
}

export function workspaceTileCacheSize(): number {
  return tileCache.size;
}

/**
 * Pick the pyramid level whose pixels map closest to one device pixel.
 * Levels run z=0 (coarsest, largest `scale`) to `maxZoomLevel` (`scale` 1).
 */
export function pickWorkspaceTileLevel(
  manifest: Pick<ImageLibraryTileManifest, "levels">,
  deviceScale: number
): ImageLibraryTileLevel {
  const levels = manifest.levels;
  const scale = Number.isFinite(deviceScale) && deviceScale > 0 ? deviceScale : 1;
  // Coarsest level whose pixels stay at or below the target device density:
  // walking coarse -> fine and taking the first hit avoids cutting full-res
  // tiles for a half-size view while keeping zoomed views crisp.
  for (let index = 0; index < levels.length; index += 1) {
    const level = levels[index];
    if (level.scale * scale <= TILE_DEVICE_RATIO) return level;
  }
  return levels[levels.length - 1];
}

export interface VisibleNativeRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const IDENTITY_MATRIX = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/**
 * Native-pixel rectangle visible in `clip` for a layer drawn at `viewport`
 * (optionally through a similarity `transform`). Null when nothing intersects.
 */
export function visibleNativeRect(params: {
  width: number;
  height: number;
  viewport: TileViewport;
  transform?: WorkspaceTransform | null;
  clip: { x: number; y: number; width: number; height: number };
}): VisibleNativeRect | null {
  const { width, height, viewport, clip } = params;
  const m = params.transform ? transformMatrix(params.transform) : IDENTITY_MATRIX;
  const a = viewport.scale * m.a;
  const b = viewport.scale * m.b;
  const c = viewport.scale * m.c;
  const d = viewport.scale * m.d;
  const e = viewport.scale * m.e + viewport.offsetX;
  const f = viewport.scale * m.f + viewport.offsetY;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const toNative = (sx: number, sy: number) => {
    const px = sx - e;
    const py = sy - f;
    return { x: (d * px - c * py) / det, y: (-b * px + a * py) / det };
  };
  const corners = [
    toNative(clip.x, clip.y),
    toNative(clip.x + clip.width, clip.y),
    toNative(clip.x + clip.width, clip.y + clip.height),
    toNative(clip.x, clip.y + clip.height)
  ];
  const minX = Math.max(0, Math.min(...corners.map((point) => point.x)));
  const maxX = Math.min(width, Math.max(...corners.map((point) => point.x)));
  const minY = Math.max(0, Math.min(...corners.map((point) => point.y)));
  const maxY = Math.min(height, Math.max(...corners.map((point) => point.y)));
  if (!(maxX > minX) || !(maxY > minY)) return null;
  return { x0: minX, y0: minY, x1: maxX, y1: maxY };
}

/** Tile index range of `rect` on one level, clamped to the level grid. */
export function visibleTileRange(
  manifest: Pick<ImageLibraryTileManifest, "tileSize">,
  level: ImageLibraryTileLevel,
  rect: VisibleNativeRect
): { x0: number; y0: number; x1: number; y1: number } | null {
  const tileNative = Math.max(1, manifest.tileSize * level.scale);
  const clampCell = (value: number, count: number) => Math.max(0, Math.min(count - 1, value));
  const x0 = clampCell(Math.floor(rect.x0 / tileNative), level.columns);
  const x1 = clampCell(Math.floor((rect.x1 - 1e-6) / tileNative), level.columns);
  const y0 = clampCell(Math.floor(rect.y0 / tileNative), level.rows);
  const y1 = clampCell(Math.floor((rect.y1 - 1e-6) / tileNative), level.rows);
  if (x1 < x0 || y1 < y0) return null;
  return { x0, y0, x1, y1 };
}

export function workspaceTileKey(sourceKey: string, z: number, x: number, y: number): string {
  return `${sourceKey}|${z}/${x}/${y}`;
}

interface PendingTile {
  request: OverlayTileRequest;
  abort: AbortController;
}

interface SourceState {
  key: string;
  ref: WorkspaceTileSourceRef;
  manifest: ImageLibraryTileManifest | null;
  manifestState: "idle" | "loading" | "ready" | "failed";
  manifestAttempt: number;
  manifestAbort: AbortController | null;
  manifestRetry: ReturnType<typeof setTimeout> | null;
  pending: Map<string, PendingTile>;
  failed: Map<string, number>;
}

export class WorkspaceTileManager implements WorkspaceTileDrawer {
  private readonly sources = new Map<string, SourceState>();
  private readonly listeners = new Set<() => void>();
  private disposed = false;

  static sourceKey(ref: Pick<WorkspaceTileSourceRef, "scope" | "assetId" | "dieId">): string {
    return `${ref.scope}:${ref.dieId ?? ""}:${ref.assetId}`;
  }

  subscribe(listener: () => void): () => void {
    // StrictMode re-mounts effects: allow a disposed manager to be reused.
    this.disposed = false;
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    if (this.disposed) return;
    for (const listener of this.listeners) listener();
  }

  /** Register the session's current sources; drops and cancels the rest. */
  setSources(refs: WorkspaceTileSourceRef[]): void {
    this.disposed = false;
    const wanted = new Map<string, WorkspaceTileSourceRef>();
    for (const ref of refs) wanted.set(WorkspaceTileManager.sourceKey(ref), ref);
    for (const [key, state] of this.sources) {
      if (wanted.has(key)) continue;
      this.dropSource(state);
      this.sources.delete(key);
    }
    for (const [key, ref] of wanted) {
      const existing = this.sources.get(key);
      if (existing) {
        if (existing.ref.version !== ref.version) {
          existing.ref = ref;
          existing.manifest = null;
          existing.manifestState = "idle";
          existing.failed.clear();
          this.dropPending(existing);
          void this.loadManifest(existing);
        }
        continue;
      }
      const state: SourceState = {
        key,
        ref,
        manifest: null,
        manifestState: "idle",
        manifestAttempt: 0,
        manifestAbort: null,
        manifestRetry: null,
        pending: new Map(),
        failed: new Map()
      };
      this.sources.set(key, state);
      void this.loadManifest(state);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const state of this.sources.values()) this.dropSource(state);
    this.sources.clear();
    this.listeners.clear();
  }

  private dropPending(state: SourceState): void {
    for (const pending of state.pending.values()) {
      pending.request.cancelled = true;
      pending.abort.abort();
      overlayTileQueue.cancel(pending.request);
    }
    state.pending.clear();
  }

  private dropSource(state: SourceState): void {
    if (state.manifestRetry) clearTimeout(state.manifestRetry);
    state.manifestRetry = null;
    state.manifestAbort?.abort();
    state.manifestAbort = null;
    this.dropPending(state);
  }

  private async loadManifest(state: SourceState): Promise<void> {
    if (this.disposed || state.manifestState === "ready" || state.manifestState === "loading") return;
    state.manifestState = "loading";
    state.manifestAttempt += 1;
    const abort = new AbortController();
    state.manifestAbort = abort;
    const url = libraryTileManifestUrl(
      state.ref.scope,
      state.ref.assetId,
      state.ref.dieId ?? null,
      state.ref.version
    );
    try {
      const response = await fetch(url, { signal: abort.signal, headers: requestHeaders(url) });
      if (!response.ok) throw new Error(`Tile manifest HTTP ${response.status}`);
      const manifest = (await response.json()) as ImageLibraryTileManifest;
      if (this.disposed || state.manifestAbort !== abort || state.manifestState !== "loading") return;
      if (!manifest || !Array.isArray(manifest.levels) || manifest.levels.length === 0) {
        throw new Error("Invalid tile manifest");
      }
      state.manifest = manifest;
      state.manifestState = "ready";
      state.manifestAbort = null;
      this.notify();
    } catch {
      if (this.disposed || state.manifestAbort !== abort || abort.signal.aborted) return;
      state.manifestAbort = null;
      state.manifestState = "failed";
      const delay = Math.min(30_000, 5_000 * Math.min(4, state.manifestAttempt));
      state.manifestRetry = setTimeout(() => {
        state.manifestRetry = null;
        if (this.disposed || this.sources.get(state.key) !== state) return;
        if (state.manifestState === "failed") void this.loadManifest(state);
      }, delay);
    }
  }

  draw(ctx: CanvasRenderingContext2D, layer: WorkspaceTileDrawLayer): boolean {
    if (this.disposed) return false;
    const state = this.sources.get(layer.sourceId);
    const manifest = state?.manifest ?? null;
    if (!state || !manifest) return false;
    const { width, height, cssWidth, cssHeight, dpr, viewport } = layer;
    if (!(width > 0) || !(height > 0)) return false;

    const m = layer.transform ? transformMatrix(layer.transform) : IDENTITY_MATRIX;
    const a = viewport.scale * m.a;
    const b = viewport.scale * m.b;
    const c = viewport.scale * m.c;
    const d = viewport.scale * m.d;
    const e = viewport.scale * m.e + viewport.offsetX;
    const f = viewport.scale * m.f + viewport.offsetY;
    const det = a * d - b * c;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return false;

    const clip = layer.clip ?? { x: 0, y: 0, width: cssWidth, height: cssHeight };
    const rect = visibleNativeRect({ width, height, viewport, transform: layer.transform, clip });
    if (!rect) {
      this.cancelUnwanted(state, new Set());
      return false;
    }

    const deviceScale = Math.sqrt(Math.abs(det)) * dpr;
    // Fit view (and small images) are already covered by the preview bitmap.
    if (Math.max(width, height) * deviceScale <= WORKSPACE_PREVIEW_COVERAGE_LIMIT) {
      this.cancelUnwanted(state, new Set());
      return false;
    }

    const targetLevel = pickWorkspaceTileLevel(manifest, deviceScale);
    const range = visibleTileRange(manifest, targetLevel, rect);
    const wantedKeys = new Set<string>();
    if (range) {
      const tileNative = Math.max(1, manifest.tileSize * targetLevel.scale);
      const centerX = (rect.x0 + rect.x1) / 2;
      const centerY = (rect.y0 + rect.y1) / 2;
      for (let y = range.y0; y <= range.y1; y += 1) {
        for (let x = range.x0; x <= range.x1; x += 1) {
          const key = workspaceTileKey(state.key, targetLevel.z, x, y);
          wantedKeys.add(key);
          if (cacheGet(key) || state.pending.has(key)) continue;
          const failedAt = state.failed.get(key);
          if (failedAt !== undefined && Date.now() - failedAt < TILE_RETRY_MS) continue;
          const tileCenterX = (x + 0.5) * tileNative;
          const tileCenterY = (y + 0.5) * tileNative;
          const distance =
            Math.hypot((tileCenterX - centerX) / tileNative, (tileCenterY - centerY) / tileNative);
          const priority = Math.round(1000 - distance * 20);
          this.requestTile(state, targetLevel, x, y, key, priority);
        }
      }
    }
    this.cancelUnwanted(state, wantedKeys);

    let drew = false;
    // Affine2D maps (x, y) -> (a*x + b*y + e, c*x + d*y + f); canvas
    // transform() takes the transposed linear entries (a, c, b, d).
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.transform(a, c, b, d, e, f);
    ctx.globalAlpha = layer.alpha ?? 1;
    ctx.globalCompositeOperation = layer.operation ?? "source-over";
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    for (const level of manifest.levels) {
      const levelRange = visibleTileRange(manifest, level, rect);
      if (!levelRange) continue;
      const tileNative = Math.max(1, manifest.tileSize * level.scale);
      for (let y = levelRange.y0; y <= levelRange.y1; y += 1) {
        for (let x = levelRange.x0; x <= levelRange.x1; x += 1) {
          const tile = cacheGet(workspaceTileKey(state.key, level.z, x, y));
          if (!tile) continue;
          const nativeLeft = x * tileNative;
          const nativeTop = y * tileNative;
          const destWidth = Math.min(width - nativeLeft, tile.bitmap.width * level.scale);
          const destHeight = Math.min(height - nativeTop, tile.bitmap.height * level.scale);
          if (!(destWidth > 0) || !(destHeight > 0)) continue;
          ctx.drawImage(
            tile.bitmap,
            0,
            0,
            tile.bitmap.width,
            tile.bitmap.height,
            nativeLeft,
            nativeTop,
            destWidth,
            destHeight
          );
          drew = true;
        }
      }
    }
    ctx.restore();
    return drew;
  }

  private cancelUnwanted(state: SourceState, wanted: Set<string>): void {
    for (const [key, pending] of state.pending) {
      if (wanted.has(key)) continue;
      pending.request.cancelled = true;
      pending.abort.abort();
      overlayTileQueue.cancel(pending.request);
      state.pending.delete(key);
    }
  }

  private requestTile(
    state: SourceState,
    level: ImageLibraryTileLevel,
    x: number,
    y: number,
    key: string,
    priority: number
  ): void {
    const abort = new AbortController();
    const url = libraryTileUrl(
      state.ref.scope,
      state.ref.assetId,
      level.z,
      x,
      y,
      state.ref.dieId ?? null,
      state.ref.version,
      priority
    );
    const pending: PendingTile = {
      abort,
      request: {
        priority,
        cancelled: false,
        started: false,
        run: (finish) => {
          if (abort.signal.aborted || pending.request.cancelled) {
            finish();
            return;
          }
          void (async () => {
            try {
              const response = await fetch(url, { signal: abort.signal, headers: requestHeaders(url) });
              if (!response.ok) throw new Error(`Tile HTTP ${response.status}`);
              const blob = await response.blob();
              if (abort.signal.aborted || pending.request.cancelled) return;
              const bitmap = await createImageBitmap(blob);
              if (
                abort.signal.aborted ||
                pending.request.cancelled ||
                state.pending.get(key) !== pending ||
                this.disposed
              ) {
                bitmap.close?.();
                return;
              }
              cachePut({ key, level: level.z, x, y, bitmap });
              state.failed.delete(key);
              this.notify();
            } catch {
              if (!abort.signal.aborted && !pending.request.cancelled) {
                state.failed.set(key, Date.now());
              }
            } finally {
              if (state.pending.get(key) === pending) state.pending.delete(key);
              finish();
            }
          })();
        }
      }
    };
    state.pending.set(key, pending);
    overlayTileQueue.enqueue(pending.request);
  }
}
