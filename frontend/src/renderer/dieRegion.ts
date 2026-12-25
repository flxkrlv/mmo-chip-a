import type { DieMetadata } from "shared";
import type { Rect } from "../lib/geometry";
import { fetchQoiImage } from "./qoi/qoiClient";

/**
 * Die pixels for an arbitrary region (a cell's footprint) straight from the
 * die's tile pyramid — the same tiles the die viewer shows — instead of a
 * crop cut from the original image per cell. Tiles are shared by every
 * consumer (cell-RE canvas, merge canvas, thumbnails) through one cache, and
 * neighbouring cells share tiles.
 *
 * A region is composed once into an offscreen canvas at its level's native
 * resolution (tiles land on whole pixels, so no seams), and callers draw that
 * canvas in one `drawImage` — alpha / blend modes apply to the cell as a
 * whole, not tile by tile.
 */

export interface DieRegion {
  /** Level pixels covering `rect`. */
  canvas: HTMLCanvasElement;
  /** Die-space rect the canvas covers (the requested one, snapped out to the
   *  level's pixel grid). */
  rect: Rect;
  /** Every tile of the chosen level had arrived (else coarser stand-ins, or
   *  nothing, show through). */
  complete: boolean;
}

/** Tiles kept decoded-on-demand across consumers (LRU). */
const MAX_TILES = 384;
/** Composed regions kept (LRU) — thumbnails of a long candidate list. */
const MAX_REGIONS = 256;
/** Coarser levels (already cached) drawn under the target while it loads. */
const STANDIN_LEVELS = 3;
const MAX_PREVIEW_REQUESTS = 2;
const previewWaiters = new Set<() => void>();
let previewRequests = 0;

export interface RegionPyramid {
  key: string;
  levels: DieMetadata["levels"];
  tileSize: number;
  tileFormat: DieMetadata["tileFormat"];
  tileUrl: (z: number, x: number, y: number) => string;
}

export function diePyramid(die: DieMetadata): RegionPyramid {
  return {
    key: `die:${die.id}`,
    levels: die.levels,
    tileSize: die.tileSize,
    tileFormat: die.tileFormat,
    tileUrl: (z, x, y) => `/api/dies/${encodeURIComponent(die.id)}/tiles/${z}/${x}/${y}`
  };
}

export function overlayPyramid(dieId: string, source: Pick<DieMetadata, "levels" | "tileSize" | "tileFormat"> & { id: string }): RegionPyramid {
  const url = `/api/dies/${encodeURIComponent(dieId)}/overlay-images/${encodeURIComponent(source.id)}/tiles`;
  return { ...source, key: url, tileUrl: (z, x, y) => `${url}/${z}/${x}/${y}` };
}

interface TileEntry {
  /** HTMLImageElement (jpg/png tiles) or ImageBitmap/canvas (qoi tiles). */
  image: CanvasImageSource | null;
  width: number;
  height: number;
  settled: boolean;
  failed: boolean;
  release?: () => void;
  waiters: Set<() => void>;
  lastUsed: number;
}

const tiles = new Map<string, TileEntry>();
const regions = new Map<string, DieRegion>();
let useCounter = 0;

/** Coarsest level whose pixels are no bigger than a display pixel, given
 *  `pxPerDiePx` display pixels per die pixel (the die viewer's rule). */
export function levelForScale(die: Pick<DieMetadata, "levels">, pxPerDiePx: number): number {
  const maxScale = 1 / Math.max(pxPerDiePx, 1e-6);
  for (let z = 0; z < die.levels.length; z++) {
    if (die.levels[z].scale <= maxScale) return z;
  }
  return die.levels.length - 1;
}

/**
 * The die pixels of `want` (die coords) at the level `pxPerDiePx` calls for.
 * Missing tiles of that level are requested and `onLoad` fires as each one
 * lands — call again to get the fuller composition. Null for a region
 * entirely off the die.
 */
export function dieRegion(
  die: DieMetadata,
  want: Rect,
  pxPerDiePx: number,
  onLoad: () => void
): DieRegion | null {
  return imageRegion(diePyramid(die), want, pxPerDiePx, onLoad);
}

/** Reuse the same tile cache for other photo pyramids. A preview owns one
 * scratch canvas and never adds every transient pan position to the LRU. */
export function imageRegion(
  source: RegionPyramid,
  want: Rect,
  pxPerDiePx: number,
  onLoad: () => void,
  previewCanvas?: HTMLCanvasElement
): DieRegion | null {
  let z = levelForScale(source, pxPerDiePx);
  if (previewCanvas) {
    // At very low zoom even the desired level can cover many screen pixels
    // when the stored pyramid starts finer than the preview's backing store.
    while (z > 0 && Math.max(want.width, want.height) / source.levels[z].scale > 1024) z--;
  }
  const level = source.levels[z];
  if (!level) return null;
  const s = level.scale;
  // Level-pixel rect covering `want`, clamped to the level.
  const lx0 = Math.max(0, Math.floor(want.x / s));
  const ly0 = Math.max(0, Math.floor(want.y / s));
  const lx1 = Math.min(level.width, Math.ceil((want.x + want.width) / s));
  const ly1 = Math.min(level.height, Math.ceil((want.y + want.height) / s));
  if (lx1 <= lx0 || ly1 <= ly0) return null;
  const w = lx1 - lx0;
  const h = ly1 - ly0;

  if (previewCanvas && (w > 1024 || h > 1024)) return null;
  const key = `${source.key}|${z}|${lx0},${ly0},${w}x${h}`;
  const cached = regions.get(key);
  if (cached?.complete) {
    regions.delete(key); // refresh LRU position
    regions.set(key, cached);
    return cached;
  }

  const canvas = previewCanvas ?? cached?.canvas ?? document.createElement("canvas");
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.clearRect(0, 0, w, h);

  let complete = true;
  for (let lz = Math.max(0, z - STANDIN_LEVELS); lz <= z; lz++) {
    const lv = source.levels[lz];
    // Target-level pixels per pixel of this level.
    const f = lv.scale / s;
    const span = source.tileSize * lv.scale; // source px per tile
    const tx0 = Math.max(0, Math.floor((lx0 * s) / span));
    const ty0 = Math.max(0, Math.floor((ly0 * s) / span));
    const tx1 = Math.min(lv.columns - 1, Math.floor((lx1 * s - 1e-6) / span));
    const ty1 = Math.min(lv.rows - 1, Math.floor((ly1 * s - 1e-6) / span));
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const url = source.tileUrl(lv.z, tx, ty);
        const entry = lz === z
          ? requestTile(url, onLoad, source.tileFormat === "qoi", !!previewCanvas)
          : tiles.get(url);
        if (!entry || !entry.settled) {
          if (lz === z) complete = false;
          continue;
        }
        entry.lastUsed = ++useCounter;
        if (entry.failed || !entry.image) continue;
        ctx.drawImage(
          entry.image,
          tx * source.tileSize * f - lx0,
          ty * source.tileSize * f - ly0,
          entry.width * f,
          entry.height * f
        );
      }
    }
  }

  const region: DieRegion = {
    canvas,
    rect: { x: lx0 * s, y: ly0 * s, width: w * s, height: h * s },
    complete
  };
  if (!previewCanvas) {
    regions.delete(key);
    regions.set(key, region);
  }
  evict();
  return region;
}

/** Discard callbacks from a previous viewport or an unmounted preview. */
export function forgetRegionListener(onLoad: () => void): void {
  previewWaiters.delete(onLoad);
  for (const tile of tiles.values()) tile.waiters.delete(onLoad);
}

function requestTile(url: string, onLoad: () => void, qoi: boolean, preview: boolean): TileEntry | undefined {
  let entry = tiles.get(url);
  if (!entry) {
    if (preview && previewRequests >= MAX_PREVIEW_REQUESTS) {
      previewWaiters.add(onLoad);
      return;
    }
    if (preview) previewRequests++;
    const created: TileEntry = {
      image: null,
      width: 0,
      height: 0,
      settled: false,
      failed: false,
      waiters: new Set(),
      lastUsed: ++useCounter
    };
    const settle = (failed: boolean) => {
      created.settled = true;
      created.failed = failed;
      const waiters = [...created.waiters];
      created.waiters.clear();
      if (preview) {
        previewRequests--;
        for (const waiter of previewWaiters) waiters.push(waiter);
        previewWaiters.clear();
      }
      for (const w of waiters) w();
    };
    if (qoi) {
      // QOI cannot go through <img>: fetch bytes, decode in the worker pool.
      fetchQoiImage(url)
        .then((tile) => {
          created.image = tile.image;
          created.width = tile.width;
          created.height = tile.height;
          created.release = tile.release;
          settle(false);
        })
        .catch(() => settle(true));
    } else {
      const image = new Image();
      image.decoding = "async";
      if (preview) image.fetchPriority = "low";
      created.image = image;
      image.addEventListener("load", () => {
        created.width = image.naturalWidth;
        created.height = image.naturalHeight;
        settle(false);
      });
      image.addEventListener("error", () => settle(true));
      image.src = url;
    }
    tiles.set(url, created);
    entry = created;
  }
  if (!entry.settled) entry.waiters.add(onLoad);
  return entry;
}

function evict(): void {
  // Map iteration is insertion order: regions are re-inserted on use, so the
  // first ones are the least recently used.
  while (regions.size > MAX_REGIONS) {
    const oldest = regions.keys().next().value;
    if (oldest === undefined) break;
    regions.delete(oldest);
  }
  if (tiles.size <= MAX_TILES) return;
  const settled = [...tiles.entries()]
    .filter(([, t]) => t.settled)
    .sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  for (let i = 0; i < settled.length && tiles.size > MAX_TILES; i++) {
    settled[i][1].release?.();
    tiles.delete(settled[i][0]);
  }
}
