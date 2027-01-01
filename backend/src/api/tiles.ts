import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { Router, type Request, type Response } from "express";
import { getOverlayCropSource } from "./overlayImages.js";
import { ensurePreviewImage } from "../imagePreview.js";
import { ensureDiePreview } from "../diePreview.js";
import { resolveCellType } from "../cellLibrary.js";
import { readAnnotations, readDieRecord } from "../store.js";
import { resolveProjectDir } from "../projectLayout.js";
import {
  ensureCrop,
  pickCropScale,
  renderCropFromOriginal,
  renderCropFromTiles,
  tilesAvailable,
  type CropRect,
  type PyramidSource
} from "../tileCrop.js";
import type { createTileScheduler } from "../tileScheduler.js";
import type { DieRecord } from "../types.js";
import type { Cell } from "shared";

const SAFE_ID = /^[a-zA-Z0-9_-]+$/;

function assertSafeId(value: string): void {
  if (!SAFE_ID.test(value)) throw new Error("Invalid id");
}

export class CropSourceMissing extends Error {}

function cropCachePath(params: {
  projectDir: string;
  overlaySourceId: string | undefined;
  basename: string;
}): string {
  const cacheDir = path.join(
    params.projectDir,
    "cell-crops"
  );
  // Long cell/type ids plus a full 32-char source id push the cache file past
  // Windows' 260-char MAX_PATH. A stable hash prefix keeps distinct overlay
  // sources apart without echoing the id's length; base crops keep their names.
  const sourcePrefix = params.overlaySourceId
    ? `ov-${createHash("sha256").update(params.overlaySourceId).digest("hex").slice(0, 12)}-`
    : "base-";
  return path.join(cacheDir, `${sourcePrefix}${params.basename}`);
}

/**
 * Render (or reuse from the project's crop cache) `rect` of the die, with an
 * optional overlay composited on top. `minPx` asks for a quick preview: the
 * coarsest pyramid level whose output long side is still >= minPx. Returns
 * the cached JPEG and the pyramid scale it was rendered at (output pixel =
 * `scale` die pixels).
 */
export async function renderDieCrop(params: {
  dataRoot: string;
  dieId: string;
  record: DieRecord;
  /** Cache basename prefix (cell / type id). */
  key: string;
  rect: CropRect;
  minPx?: number;
  /** Extract at the requested scale if only lower-resolution tiles are ready. */
  requireRequestedScale?: boolean;
  overlaySourceId?: string;
}): Promise<{ path: string; scale: number }> {
  const { record, rect, overlaySourceId } = params;
  const requestedScale = pickCropScale(record.levels, rect, params.minPx);
  const { dir: projectDir } = await resolveProjectDir(params.dataRoot, params.dieId);
  const overlay = overlaySourceId
    ? await getOverlayCropSource({
        dataRoot: params.dataRoot,
        dieId: params.dieId,
        sourceId: overlaySourceId
      })
    : null;
  const tilesDir = path.join(projectDir, "tiles");
  const base: PyramidSource = {
    levels: record.levels,
    tileSize: record.tileSize,
    peekTile: async (z, x, y) => {
      const tilePath = path.join(tilesDir, String(z), `${x}_${y}.${record.tileFormat}`);
      try {
        await fs.access(tilePath);
        return tilePath;
      } catch {
        return null;
      }
    }
  };

  // Tiles are used only where they are already built. A preview may come
  // from any coarser complete level (the client stretches it to the cell
  // box); a full-resolution crop needs the scale-1 tiles. Otherwise one
  // direct extract from the original at the requested scale.
  const candidates = [requestedScale];
  if (!params.requireRequestedScale && requestedScale > 1) {
    candidates.push(...record.levels.map((l) => l.scale).filter((s) => s > requestedScale).sort((a, b) => a - b));
  }
  let scale = requestedScale;
  let fromTiles = false;
  for (const s of candidates) {
    if (await tilesAvailable({ base, overlay: overlay?.pyramid, rect, scale: s })) {
      scale = s;
      fromTiles = true;
      break;
    }
  }

  // Position, size and scale are all in the key: moving or resizing a cell
  // yields a fresh crop, and a preview never masquerades as the full crop.
  const cachePath = cropCachePath({
    projectDir,
    overlaySourceId,
    basename: `${params.key}-${rect.left}-${rect.top}-${rect.width}x${rect.height}-s${scale}.jpg`
  });

  await ensureCrop(cachePath, async () => {
    if (fromTiles && await renderCropFromTiles({ base, overlay: overlay?.pyramid, rect, scale, target: cachePath })) {
      return;
    }
    const originalDir = path.join(projectDir, "original");
    const originalFiles = await fs.readdir(originalDir);
    if (originalFiles.length === 0) throw new CropSourceMissing();
    await renderCropFromOriginal({
      basePath: path.join(originalDir, originalFiles[0]),
      overlayPath: overlay?.originalPath,
      imageSize: { width: record.width, height: record.height },
      rect,
      scale,
      target: cachePath
    });
  });
  return { path: cachePath, scale };
}

export function createTilesRouter(config: {
  dataRoot: string;
  tileScheduler: ReturnType<typeof createTileScheduler>;
}) {
  const router = Router();

  /**
   * Shared crop response. `?px=N` asks for a quick preview: the coarsest
   * pyramid level whose output long side is still >= N pixels. Without it
   * the crop is full resolution. Both are assembled from pyramid tiles.
   */
  async function serveCrop(params: {
    request: Request;
    response: Response;
    dieId: string;
    record: DieRecord;
    /** Cache basename prefix (cell / type id). */
    key: string;
    rect: CropRect;
  }): Promise<void> {
    const { request, response, record, rect } = params;
    if (rect.width <= 0 || rect.height <= 0) {
      response.status(400).json({ error: "Invalid crop region" });
      return;
    }
    const rawOverlaySourceId = request.query.overlaySourceId;
    const minPx = Number(request.query.px);
    const { path: cachePath } = await renderDieCrop({
      dataRoot: config.dataRoot,
      dieId: params.dieId,
      record,
      key: params.key,
      rect,
      minPx: Number.isFinite(minPx) ? minPx : undefined,
      overlaySourceId: typeof rawOverlaySourceId === "string" ? rawOverlaySourceId : undefined
    });
    response.sendFile(cachePath);
  }

  function clampRect(record: DieRecord, x: number, y: number, w: number, h: number): CropRect {
    const left = Math.max(0, Math.round(x));
    const top = Math.max(0, Math.round(y));
    return {
      left,
      top,
      width: Math.min(Math.round(w), record.width - left),
      height: Math.min(Math.round(h), record.height - top)
    };
  }

  router.get("/api/dies/:dieId/cells/:cellId/crop", async (request, response, next) => {
    try {
      const { dieId, cellId } = request.params;
      assertSafeId(dieId);
      const record = await readDieRecord(config.dataRoot, dieId);
      const annotations = await readAnnotations(config.dataRoot, dieId);

      const cell = annotations.cells.find((c) => c.id === cellId);
      if (!cell) { console.warn(`[crop] cell ${cellId} not found in annotations`); response.status(404).json({ error: "Cell not found" }); return; }
      // Own type, or a library type owned by another die (in this die's px).
      const cellType = (
        await resolveCellType(config.dataRoot, record, annotations, cell.cellTypeId, cell.cellTypeDieId)
      )?.type;
      if (!cellType) { response.status(404).json({ error: "Cell type not found" }); return; }

      await serveCrop({
        request,
        response,
        dieId,
        record,
        key: cellId,
        rect: (() => {
          const r = cellDieRect(cell, cellType.cropRect.width, cellType.cropRect.height);
          return clampRect(record, r.x, r.y, r.width, r.height);
        })()
      });
    } catch (error) {
      if (error instanceof CropSourceMissing) {
        response.status(404).json({ error: "Crop source image not found" });
        return;
      }
      next(error);
    }
  });

  router.get("/api/dies/:dieId/cell-types/:cellTypeId/crop", async (request, response, next) => {
    try {
      const { dieId, cellTypeId } = request.params;
      assertSafeId(dieId);
      const record = await readDieRecord(config.dataRoot, dieId);
      const annotations = await readAnnotations(config.dataRoot, dieId);

      const cellType = annotations.cellTypes.find((ct) => ct.id === cellTypeId);
      if (!cellType) { response.status(404).json({ error: "Cell type not found" }); return; }

      // For cell types created via "extract cell type", cropRect has the actual image position.
      // For cell types from "add cell", cropRect is at (0,0) — use the first cell instance.
      let cropX = cellType.cropRect.x;
      let cropY = cellType.cropRect.y;
      if (cropX === 0 && cropY === 0 && cellType.cropRect.width > 0) {
        const cell = annotations.cells.find((c) => c.cellTypeId === cellTypeId);
        if (cell) { cropX = cell.x; cropY = cell.y; }
      }

      await serveCrop({
        request,
        response,
        dieId,
        record,
        key: `ct-${cellTypeId}`,
        rect: clampRect(record, cropX, cropY, cellType.cropRect.width, cellType.cropRect.height)
      });
    } catch (error) {
      if (error instanceof CropSourceMissing) {
        response.status(404).json({ error: "Crop source image not found" });
        return;
      }
      next(error);
    }
  });

  // Crop an arbitrary source rect — thumbnails for ML cell proposals, which
  // have no cell id yet. Cached like cell crops (keyed by the rect).
  router.get("/api/dies/:dieId/crop", async (request, response, next) => {
    try {
      const { dieId } = request.params;
      assertSafeId(dieId);
      const q = request.query;
      const x = Math.round(Number(q.x));
      const y = Math.round(Number(q.y));
      const w = Math.round(Number(q.w));
      const h = Math.round(Number(q.h));
      if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0 || w > 4096 || h > 4096) {
        response.status(400).json({ error: "x, y, w, h (source px, w/h ≤ 4096) required" });
        return;
      }
      const record = await readDieRecord(config.dataRoot, dieId);
      const rect = clampRect(record, x, y, w, h);
      if (rect.width <= 0 || rect.height <= 0) {
        response.status(400).json({ error: "Invalid crop region" });
        return;
      }
      await serveCrop({ request, response, dieId, record, key: "rect", rect });
    } catch (error) {
      if (error instanceof CropSourceMissing) {
        response.status(404).json({ error: "Crop source image not found" });
        return;
      }
      next(error);
    }
  });

  router.get("/api/dies/:dieId/tiles/:z/:x/:y", async (request, response, next) => {
    try {
      const { dieId, z, x, y } = request.params;
      assertSafeId(dieId);
      const record = await readDieRecord(config.dataRoot, dieId);
      const zIndex = Number(z);
      const xIndex = Number(x);
      const yIndex = Number(y);

      if (
        !Number.isInteger(zIndex) ||
        !Number.isInteger(xIndex) ||
        !Number.isInteger(yIndex)
      ) {
        response.status(400).json({ error: "Invalid tile coordinates" });
        return;
      }

      const tilePath = await config.tileScheduler.requestTile(record, zIndex, xIndex, yIndex);
      // sendFile's content-type sniffing does not know QOI.
      if (record.tileFormat === "qoi") response.type("image/qoi");
      response.sendFile(tilePath);
    } catch (error) {
      if (
        error instanceof Error &&
        /Tile (level|coordinates) out of range/.test(error.message)
      ) {
        response.status(404).json({ error: "Tile not found" });
        return;
      }

      next(error);
    }
  });

  // Serve a downscaled preview of the die image for the IC Package view.
  // The full original is cached on disk as a JPEG (max 4096px edge) so the
  // browser never downloads/decodes the full-resolution file.
  router.get("/api/dies/:dieId/image", async (request, response, next) => {
    try {
      const { dieId } = request.params;
      assertSafeId(dieId);
      const record = await readDieRecord(config.dataRoot, dieId);
      const { dir: projectDir, overlayDir } = await resolveProjectDir(config.dataRoot, dieId);
      const previewPath = await ensureDiePreview({
        dataRoot: config.dataRoot,
        dieId,
        record,
        projectDir,
        overlayDir
      });
      if (!previewPath) {
        response.status(404).json({ error: "Image not found" });
        return;
      }
      response.setHeader("Cache-Control", "public, max-age=86400");
      response.type("image/jpeg");
      response.sendFile(previewPath);
    } catch (error) {
      next(error);
    }
  });

  return router;
}

/**
 * A placed cell's footprint on the die (mirror of the frontend's
 * `lib/cellFootprint.cellWorldRect`): its type-frame box (`bounds`, else the
 * type box) mirrored, then rotated clockwise about the type-box centre, at
 * the cell origin. A 90°/270° cell of a W×H type covers H×W. The crop is this
 * region as it sits on the die; clients un-orient it for display.
 */
export function cellDieRect(
  cell: Pick<Cell, "x" | "y" | "bounds" | "flippedH" | "flippedV" | "rotation">,
  typeW: number,
  typeH: number
): { x: number; y: number; width: number; height: number } {
  const b = cell.bounds ?? { x: 0, y: 0, width: typeW, height: typeH };
  const map = (px: number, py: number): [number, number] => {
    let qx = px - typeW / 2;
    let qy = py - typeH / 2;
    if (cell.flippedH) qx = -qx;
    if (cell.flippedV) qy = -qy;
    switch (cell.rotation ?? 0) {
      case 90: [qx, qy] = [-qy, qx]; break;
      case 180: [qx, qy] = [-qx, -qy]; break;
      case 270: [qx, qy] = [qy, -qx]; break;
    }
    return [qx + typeW / 2, qy + typeH / 2];
  };
  const [ax, ay] = map(b.x, b.y);
  const [bx, by] = map(b.x + b.width, b.y + b.height);
  return {
    x: cell.x + Math.min(ax, bx),
    y: cell.y + Math.min(ay, by),
    width: Math.abs(bx - ax),
    height: Math.abs(by - ay)
  };
}
