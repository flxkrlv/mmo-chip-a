import { afterEach, describe, expect, it } from "vitest";
import type { ImageLibraryTileManifest } from "../api/imageLibrary";
import {
  MAX_WORKSPACE_CACHED_TILES,
  WORKSPACE_PREVIEW_COVERAGE_LIMIT,
  WorkspaceTileManager,
  clearWorkspaceTileCache,
  pickWorkspaceTileLevel,
  visibleNativeRect,
  visibleTileRange,
  workspaceTileCacheSize,
  workspaceTileKey
} from "./workspaceTiles";

function makeManifest(width: number, height: number): ImageLibraryTileManifest {
  const tileSize = 512;
  const maxZoomLevel = Math.max(0, Math.ceil(Math.log2(Math.max(width, height) / tileSize)));
  const levels = Array.from({ length: maxZoomLevel + 1 }, (_, z) => {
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
  return { id: "a".repeat(64), width, height, tileSize, tileFormat: "png", maxZoomLevel, levels };
}

describe("workspace tile level selection", () => {
  const manifest = {
    levels: [
      { z: 0, width: 20, height: 10, columns: 1, rows: 1, scale: 8 },
      { z: 1, width: 40, height: 20, columns: 1, rows: 1, scale: 4 },
      { z: 2, width: 80, height: 40, columns: 1, rows: 1, scale: 2 },
      { z: 3, width: 160, height: 80, columns: 1, rows: 1, scale: 1 }
    ]
  };

  it("picks the coarsest level whose pixels stay below the device ratio", () => {
    // 1.35 target ratio: a level is acceptable while scale * deviceScale <= 1.35.
    expect(pickWorkspaceTileLevel(manifest, 0.1).z).toBe(0);
    expect(pickWorkspaceTileLevel(manifest, 0.16).z).toBe(0);
    expect(pickWorkspaceTileLevel(manifest, 0.17).z).toBe(1);
    expect(pickWorkspaceTileLevel(manifest, 0.5).z).toBe(2);
    expect(pickWorkspaceTileLevel(manifest, 1).z).toBe(3);
  });

  it("falls back to the most detailed level when zoomed past it", () => {
    expect(pickWorkspaceTileLevel(manifest, 2).z).toBe(3);
    expect(pickWorkspaceTileLevel(manifest, 16).z).toBe(3);
    expect(pickWorkspaceTileLevel(manifest, Number.NaN).z).toBe(3);
    expect(pickWorkspaceTileLevel(manifest, -4).z).toBe(3);
  });
});

describe("visible native rect and tile range", () => {
  it("inverts the viewport transform into native pixel bounds", () => {
    const rect = visibleNativeRect({
      width: 1000,
      height: 800,
      viewport: { scale: 10, offsetX: -100, offsetY: -50 },
      clip: { x: 0, y: 0, width: 400, height: 300 }
    });
    expect(rect).not.toBeNull();
    expect(rect!.x0).toBeCloseTo(10, 9);
    expect(rect!.x1).toBeCloseTo(50, 9);
    expect(rect!.y0).toBeCloseTo(5, 9);
    expect(rect!.y1).toBeCloseTo(35, 9);
  });

  it("clamps to image bounds and returns null when nothing intersects", () => {
    const inside = visibleNativeRect({
      width: 100,
      height: 100,
      viewport: { scale: 1, offsetX: 0, offsetY: 0 },
      clip: { x: 0, y: 0, width: 500, height: 500 }
    });
    expect(inside).toEqual({ x0: 0, y0: 0, x1: 100, y1: 100 });
    const outside = visibleNativeRect({
      width: 100,
      height: 100,
      viewport: { scale: 1, offsetX: 200, offsetY: 0 },
      clip: { x: 0, y: 0, width: 50, height: 50 }
    });
    expect(outside).toBeNull();
    const singular = visibleNativeRect({
      width: 100,
      height: 100,
      viewport: { scale: 0, offsetX: 0, offsetY: 0 },
      clip: { x: 0, y: 0, width: 50, height: 50 }
    });
    expect(singular).toBeNull();
  });

  it("applies a similarity transform from the shared model", () => {
    const rect = visibleNativeRect({
      width: 400,
      height: 400,
      viewport: { scale: 2, offsetX: 0, offsetY: 0 },
      transform: {
        dx: 10,
        dy: 0,
        rotationDeg: 0,
        scale: 0.5,
        pivotX: 200,
        pivotY: 200,
        flipX: false,
        flipY: false
      },
      clip: { x: 120, y: 200, width: 200, height: 100 }
    });
    // Moving image maps to viewport scale * 0.5 = 1, offset +220/+200 css px:
    // clip x 120..320 -> native -100..100 (clamped at 0), y 200..300 -> 0..100.
    expect(rect!.x0).toBeCloseTo(0, 9);
    expect(rect!.x1).toBeCloseTo(100, 9);
    expect(rect!.y0).toBeCloseTo(0, 9);
    expect(rect!.y1).toBeCloseTo(100, 9);
  });

  it("maps a native rect to the clamped tile index range of a level", () => {
    const manifest = makeManifest(1200, 800);
    const deepest = manifest.levels[manifest.maxZoomLevel];
    expect(deepest.scale).toBe(1);
    expect(deepest.columns).toBe(3);
    expect(deepest.rows).toBe(2);
    const range = visibleTileRange(manifest, deepest, { x0: 0, y0: 0, x1: 513, y1: 770 });
    expect(range).toEqual({ x0: 0, y0: 0, x1: 1, y1: 1 });
    const edge = visibleTileRange(manifest, deepest, { x0: 1024, y0: 512, x1: 1200, y1: 800 });
    expect(edge).toEqual({ x0: 2, y0: 1, x1: 2, y1: 1 });
    // Coarse level (z=0): one tile covers the whole image.
    const coarse = manifest.levels[0];
    expect(coarse.columns).toBe(1);
    expect(visibleTileRange(manifest, coarse, { x0: 0, y0: 0, x1: 1200, y1: 800 })).toEqual({
      x0: 0,
      y0: 0,
      x1: 0,
      y1: 0
    });
  });

  it("builds cache keys from source, level and tile index", () => {
    expect(workspaceTileKey("global::abc", 3, 2, 1)).toBe("global::abc|3/2/1");
  });
});

interface FakeBitmap {
  width: number;
  height: number;
  closed: boolean;
  close(): void;
}

interface FakeContext {
  drawCalls: number;
  save(): void;
  restore(): void;
  setTransform(): void;
  transform(): void;
  drawImage(): void;
  globalAlpha: number;
  globalCompositeOperation: string;
  imageSmoothingEnabled: boolean;
  imageSmoothingQuality: string;
}

function makeContext(): FakeContext {
  const ctx: FakeContext = {
    drawCalls: 0,
    save() {},
    restore() {},
    setTransform() {},
    transform() {},
    drawImage() {
      ctx.drawCalls += 1;
    },
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    imageSmoothingEnabled: true,
    imageSmoothingQuality: "high"
  };
  return ctx;
}

const originalFetch = globalThis.fetch;
const originalCreateImageBitmap = (globalThis as { createImageBitmap?: unknown }).createImageBitmap;

afterEach(() => {
  globalThis.fetch = originalFetch;
  (globalThis as { createImageBitmap?: unknown }).createImageBitmap = originalCreateImageBitmap;
  clearWorkspaceTileCache();
});

describe("WorkspaceTileManager", () => {
  it("loads the manifest, requests and caches the target tile, then draws it", async () => {
    const manifest = makeManifest(12201, 5896);
    const requested: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      requested.push(url);
      if (url.includes("/tiles/manifest")) {
        return new Response(JSON.stringify(manifest), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    }) as typeof fetch;
    (globalThis as { createImageBitmap?: unknown }).createImageBitmap = async () => {
      const bitmap: FakeBitmap = {
        width: 512,
        height: 512,
        closed: false,
        close() {
          bitmap.closed = true;
        }
      };
      return bitmap;
    };

    const manager = new WorkspaceTileManager();
    const sources = [{ scope: "global" as const, assetId: "a".repeat(64), version: "v1" }];
    const sourceKey = WorkspaceTileManager.sourceKey(sources[0]);
    await new Promise<void>((resolve) => {
      const unsubscribe = manager.subscribe(() => {
        unsubscribe();
        resolve();
      });
      manager.setSources(sources);
    });
    expect(requested.some((url) => url.includes("/tiles/manifest"))).toBe(true);

    const layer = {
      sourceId: sourceKey,
      width: 12201,
      height: 5896,
      cssWidth: 1200,
      cssHeight: 580,
      dpr: 1,
      viewport: { scale: 4, offsetX: 0, offsetY: 0 }
    };
    const ctx = makeContext();
    // First draw requests the visible z=5 tile 0/0; nothing cached yet.
    expect(manager.draw(ctx as unknown as CanvasRenderingContext2D, layer)).toBe(false);
    expect(ctx.drawCalls).toBe(0);

    const deadline = Date.now() + 2000;
    while (workspaceTileCacheSize() === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(workspaceTileCacheSize()).toBe(1);
    expect(requested.some((url) => url.includes(`/tiles/5/0/0`))).toBe(true);

    expect(manager.draw(ctx as unknown as CanvasRenderingContext2D, layer)).toBe(true);
    expect(ctx.drawCalls).toBeGreaterThanOrEqual(1);
    manager.dispose();
  });

  it("does not request tiles while the preview already covers the device pixels", async () => {
    const manifest = makeManifest(12201, 5896);
    let tileRequests = 0;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/tiles/manifest")) {
        return new Response(JSON.stringify(manifest), { status: 200 });
      }
      tileRequests += 1;
      return new Response(new Uint8Array([1]), { status: 200 });
    }) as typeof fetch;

    const manager = new WorkspaceTileManager();
    const sources = [{ scope: "global" as const, assetId: "a".repeat(64) }];
    const sourceKey = WorkspaceTileManager.sourceKey(sources[0]);
    await new Promise<void>((resolve) => {
      const unsubscribe = manager.subscribe(() => {
        unsubscribe();
        resolve();
      });
      manager.setSources(sources);
    });
    const ctx = makeContext();
    const layer = {
      sourceId: sourceKey,
      width: 600,
      height: 400,
      cssWidth: 600,
      cssHeight: 400,
      dpr: 1,
      viewport: { scale: 2, offsetX: 0, offsetY: 0 }
    };
    // 600 * 2 = 1200 device px <= 1280: preview pixels are still dense enough.
    expect(WORKSPACE_PREVIEW_COVERAGE_LIMIT).toBe(1280);
    expect(600 * 2).toBeLessThanOrEqual(WORKSPACE_PREVIEW_COVERAGE_LIMIT);
    expect(manager.draw(ctx as unknown as CanvasRenderingContext2D, layer)).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(tileRequests).toBe(0);
    manager.dispose();
  });

  it("keeps the shared tile cache bounded", () => {
    expect(MAX_WORKSPACE_CACHED_TILES).toBe(96);
    expect(workspaceTileCacheSize()).toBe(0);
  });
});
