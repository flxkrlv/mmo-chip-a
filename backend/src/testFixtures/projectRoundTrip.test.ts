import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import test, { afterEach } from "node:test";
import sharp from "sharp";
import type { DieAnnotations } from "shared";
import { createApp } from "../app.js";
import { ensureDataStore } from "../store.js";

// Never cache open input files: a pyramidal TIFF read through a stored level
// stays locked (fs.rm hangs / EBUSY on cleanup) on Windows.
sharp.cache({ memory: 256, files: 0, items: 200 });

const tempRoots: string[] = [];
const tempServers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    tempServers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        })
    )
  );
  await Promise.all(
    tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true }))
  );
});

interface FixtureServer {
  base: string;
  dataRoot: string;
}

async function startFixtureServer(): Promise<FixtureServer> {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), "mmo-chip-fixture-"));
  tempRoots.push(dataRoot);
  await ensureDataStore(dataRoot);
  const server = createServer(
    createApp({
      dataRoot,
      tileSize: 128,
      limitInputPixels: false,
      tileConcurrency: 2,
      mlSidecarUrl: "http://127.0.0.1:9",
      mlPredictPad: 0
    })
  );
  tempServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { base: `http://127.0.0.1:${address.port}`, dataRoot };
}

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${response.status} ${init?.method ?? "GET"} ${url}: ${text}`);
  }
  return JSON.parse(text) as T;
}

async function waitFor<T>(
  label: string,
  fn: () => Promise<T | null | undefined | false>
): Promise<T> {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function waitForImportJob(base: string, jobId: string) {
  return waitFor(`import job ${jobId}`, async () => {
    const job = await jsonFetch<{
      status: string;
      dieId?: string;
      error?: string;
    }>(`${base}/api/import-jobs/${jobId}`);
    if (job.status === "failed") throw new Error(`Import failed: ${job.error}`);
    return job.status === "completed" ? job : null;
  });
}

async function waitForTilePyramids(base: string, dieId: string): Promise<void> {
  await waitFor(`base tiles for ${dieId}`, async () => {
    const die = await jsonFetch<{
      tileProgress?: { completedTiles: number; totalTiles: number };
    }>(`${base}/api/dies/${dieId}`);
    const progress = die.tileProgress;
    return progress && progress.completedTiles === progress.totalTiles ? true : null;
  });
  await waitFor(`overlay tiles for ${dieId}`, async () => {
    const info = await jsonFetch<{
      overlayTileProgress: {
        sources: Array<{ status: string; completedTiles: number; totalTiles: number }>;
      };
    }>(`${base}/api/dies/${dieId}/tile-info`);
    return info.overlayTileProgress.sources.every(
      (source) => source.status === "completed" && source.completedTiles === source.totalTiles
    );
  });
}

async function renderPng(width: number, height: number, rgb: [number, number, number]): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: rgb[0], g: rgb[1], b: rgb[2] }
    }
  })
    .png()
    .toBuffer();
}

async function uploadFile<T>(url: string, data: Buffer, filename: string, mimeType: string): Promise<T> {
  const form = new FormData();
  form.append("file", new Blob([data], { type: mimeType }), filename);
  return jsonFetch<T>(url, { method: "POST", body: form });
}

test("ZIP export/import round-trip preserves DIE, images, annotations and preferences", async () => {
  const source = await startFixtureServer();
  const preferences = JSON.stringify({
    fixture: "gate-0.1",
    theme: "dark",
    minimap: true
  });

  const basePng = await renderPng(256, 192, [30, 90, 180]);
  const importJob = await uploadFile<{ id: string }>(
    `${source.base}/api/dies/import`,
    basePng,
    "fixture-die.png",
    "image/png"
  );
  const completedImport = await waitForImportJob(source.base, importJob.id);
  const dieId = completedImport.dieId;
  assert.ok(dieId, "import job must return a dieId");
  await waitForTilePyramids(source.base, dieId);

  const existing = await jsonFetch<DieAnnotations>(`${source.base}/api/dies/${dieId}/annotations`);
  const seeded: DieAnnotations = {
    ...existing,
    version: 2,
    nets: [
      {
        id: "net-vdd",
        name: "VDD",
        nodes: [
          { id: "n1", x: 20, y: 20 },
          { id: "n2", x: 100, y: 20 }
        ],
        edges: [{ id: "e1", from: "n1", to: "n2", layer: "metal1" }]
      }
    ],
    cellTypes: [
      {
        id: "ct-inv",
        name: "Inverter",
        cropRect: { x: 0, y: 0, width: 64, height: 64 },
        layers: {
          metal1: [
            { id: "circle-1", kind: "circle", x: 30, y: 32, radius: 6 },
            { id: "rect-1", kind: "rect", x: 8, y: 8, width: 12, height: 10 }
          ]
        },
        texts: {
          metal1: [
            {
              id: "text-1",
              x: 10,
              y: 12,
              text: "INV",
              heightUm: 2.5,
              angle: 90,
              mirror: true,
              font: 2,
              align: "center",
              valign: "middle"
            }
          ],
          metal2: [
            {
              id: "text-2",
              x: 50,
              y: 54,
              text: "A",
              heightUm: 5,
              angle: 0,
              mirror: false,
              font: 0,
              align: "left",
              valign: "bottom"
            }
          ]
        }
      }
    ],
    cells: [{ id: "cell-inv-1", cellTypeId: "ct-inv", x: 32, y: 48 }],
    comments: [
      {
        id: "comment-1",
        x: 40,
        y: 50,
        text: "fixture comment survives ZIP round-trip",
        authorId: "fixture",
        authorName: "Fixture",
        createdAt: "2026-01-01T00:00:00.000Z",
        replies: []
      }
    ],
    rulers: [
      {
        id: "ruler-1",
        x1: 4,
        y1: 8,
        x2: 104,
        y2: 8,
        lengthPx: 100,
        lengthUm: 10
      }
    ]
  };
  const putResponse = await fetch(`${source.base}/api/dies/${dieId}/annotations`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(seeded)
  });
  assert.equal(putResponse.status, 200, await putResponse.text());
  const sourceAnnotations = await jsonFetch<DieAnnotations>(
    `${source.base}/api/dies/${dieId}/annotations`
  );
  assert.equal(sourceAnnotations.version, 2);
  assert.equal(sourceAnnotations.rev, seeded.rev + 1);

  const overlayPng = await renderPng(128, 96, [200, 50, 40]);
  const overlayUpload = await uploadFile<{ image: { id: string } }>(
    `${source.base}/api/dies/${dieId}/overlay-images/upload`,
    overlayPng,
    "fixture-overlay.png",
    "image/png"
  );
  const overlayId = overlayUpload.image.id;
  await waitForTilePyramids(source.base, dieId);

  const exportResponse = await fetch(`${source.base}/api/dies/${dieId}/export-project`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ mode: "full", preferences })
  });
  if (exportResponse.status !== 200) {
    throw new Error(`Export failed: ${exportResponse.status} ${await exportResponse.text()}`);
  }
  const zip = Buffer.from(await exportResponse.arrayBuffer());
  assert.ok(zip.length > 0, "export must produce a ZIP payload");

  const target = await startFixtureServer();
  const imported = await uploadFile<{
    dieId: string;
    preferences: string | null;
  }>(
    `${target.base}/api/dies/import-project`,
    zip,
    "fixture-project.zip",
    "application/zip"
  );
  assert.equal(imported.dieId, dieId, "import must preserve the DIE id");

  const detail = await jsonFetch<{
    name: string;
    width: number;
    height: number;
  }>(`${target.base}/api/dies/${imported.dieId}`);
  assert.equal(detail.width, 256);
  assert.equal(detail.height, 192);

  // Base image survives as a readable original-backed preview.
  const imageResponse = await fetch(`${target.base}/api/dies/${imported.dieId}/image`);
  assert.equal(imageResponse.status, 200);
  const imageMeta = await sharp(Buffer.from(await imageResponse.arrayBuffer())).metadata();
  assert.deepEqual([imageMeta.width, imageMeta.height], [256, 192]);
  const tileResponse = await fetch(`${target.base}/api/dies/${imported.dieId}/tiles/0/0/0`);
  assert.equal(tileResponse.status, 200);
  const tileMeta = await sharp(Buffer.from(await tileResponse.arrayBuffer())).metadata();
  assert.ok(tileMeta.width && tileMeta.height);

  const annotations = await jsonFetch<DieAnnotations>(
    `${target.base}/api/dies/${imported.dieId}/annotations`
  );
  assert.equal(annotations.version, sourceAnnotations.version);
  assert.equal(annotations.rev, sourceAnnotations.rev);
  assert.deepEqual(annotations.nets, sourceAnnotations.nets);
  assert.deepEqual(annotations.cellTypes, sourceAnnotations.cellTypes);
  assert.deepEqual(annotations.cellTypes[0]?.layers?.metal1?.[0], {
    id: "circle-1",
    kind: "circle",
    x: 30,
    y: 32,
    radius: 6
  });
  assert.deepEqual(annotations.cellTypes[0]?.texts, sourceAnnotations.cellTypes[0]?.texts);
  assert.deepEqual(annotations.cells, sourceAnnotations.cells);
  assert.deepEqual(annotations.comments, sourceAnnotations.comments);
  assert.deepEqual(annotations.rulers, sourceAnnotations.rulers);

  const overlays = await jsonFetch<{
    images: Array<{ id: string; width: number; height: number }>;
  }>(`${target.base}/api/dies/${imported.dieId}/overlay-images/list`);
  assert.equal(overlays.images.length, 1);
  assert.equal(overlays.images[0]?.id, overlayId);
  assert.deepEqual([overlays.images[0]?.width, overlays.images[0]?.height], [128, 96]);
  const overlayOriginal = await fetch(
    `${target.base}/api/dies/${imported.dieId}/overlay-images/${overlayId}/original`
  );
  assert.equal(overlayOriginal.status, 200);
  const overlayMeta = await sharp(Buffer.from(await overlayOriginal.arrayBuffer())).metadata();
  assert.deepEqual([overlayMeta.width, overlayMeta.height], [128, 96]);

  assert.equal(imported.preferences, preferences);
  await waitForTilePyramids(target.base, imported.dieId);
});
