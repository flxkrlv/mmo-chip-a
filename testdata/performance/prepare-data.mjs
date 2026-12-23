// Builds the isolated fixture data root under testdata/performance/.out/data.
//
// - Small: deterministic synthetic project (2048x1536, 17 base tiles,
//   12 nets, 8 cell types, 20 cells, 2 rulers, 1 overlay).
// - Medium / Large / Wire-heavy: wholesale copies of real projects from the
//   repo `data/dies/` (read-only sources, never modified), plus a synthetic
//   alpha overlay so overlay paths are exercised on every fixture.
//
// Nothing under the repo's data/ directory is written. Re-run this script any
// time the harness fixtures need to be rebuilt.
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "../..");
const FIXED_TS = "2026-12-01T00:00:00.000Z";
const TILE_SIZE = 512;

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const outRoot = args.out ? path.resolve(args.out) : path.join(scriptDir, ".out");
const dataRoot = path.join(outRoot, "data");
const sourceDataRoot = args.source ? path.resolve(args.source) : path.join(repoRoot, "data");

function buildLevels(width, height, tileSize, maxZoomLevel) {
  return Array.from({ length: maxZoomLevel + 1 }, (_, z) => {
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
}

function maxZoomFor(width, height, tileSize = TILE_SIZE) {
  return Math.max(0, Math.ceil(Math.log2(Math.max(width, height) / tileSize)));
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeIds(prefix) {
  let counter = 0;
  return () => {
    counter += 1;
    const tail = counter.toString(16).padStart(12, "0");
    return `${prefix}-0000-4000-8000-${tail}`;
  };
}

async function runPool(items, limit, worker) {
  let index = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const current = index;
      index += 1;
      if (current >= items.length) return;
      await worker(items[current], current);
    }
  });
  await Promise.all(runners);
}

async function dirUsage(rootDir, extension = null) {
  let files = 0;
  let bytes = 0;
  async function walk(dir) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (!extension || entry.name.toLowerCase().endsWith(extension)) {
        const stat = await fs.stat(full);
        files += 1;
        bytes += stat.size;
      }
    }
  }
  await walk(rootDir);
  return { files, bytes };
}

async function writeTilesFromBuffer(imageBuffer, { levels, format, tilesRoot }) {
  let count = 0;
  let bytes = 0;
  for (const level of levels) {
    const levelBuffer = await sharp(imageBuffer)
      .resize(level.width, level.height, { fit: "fill" })
      .png()
      .toBuffer();
    const jobs = [];
    for (let y = 0; y < level.rows; y += 1) {
      for (let x = 0; x < level.columns; x += 1) {
        jobs.push({
          x,
          y,
          width: Math.min(TILE_SIZE, level.width - x * TILE_SIZE),
          height: Math.min(TILE_SIZE, level.height - y * TILE_SIZE)
        });
      }
    }
    await runPool(jobs, 8, async (job) => {
      const outPath = path.join(
        tilesRoot,
        String(level.z),
        `${job.x}_${job.y}.${format === "jpg" ? "jpg" : "png"}`
      );
      await fs.mkdir(path.dirname(outPath), { recursive: true });
      let pipeline = sharp(levelBuffer).extract({
        left: job.x * TILE_SIZE,
        top: job.y * TILE_SIZE,
        width: job.width,
        height: job.height
      });
      pipeline =
        format === "jpg"
          ? pipeline.jpeg({ quality: 90, chromaSubsampling: "4:2:0" })
          : pipeline.png({ compressionLevel: 6 });
      await pipeline.toFile(outPath);
      const stat = await fs.stat(outPath);
      count += 1;
      bytes += stat.size;
    });
  }
  return { count, bytes };
}

function syntheticBaseSvg(width, height) {
  const lines = [];
  lines.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`);
  lines.push(`<rect width="${width}" height="${height}" fill="#101218"/>`);
  for (let x = 0; x <= width; x += 128) {
    lines.push(`<line x1="${x}" y1="0" x2="${x}" y2="${height}" stroke="#253040" stroke-width="2"/>`);
  }
  for (let y = 0; y <= height; y += 128) {
    lines.push(`<line x1="0" y1="${y}" x2="${width}" y2="${y}" stroke="#253040" stroke-width="2"/>`);
  }
  const rng = mulberry32(0x51a11);
  for (let i = 0; i < 90; i += 1) {
    const x = Math.floor(rng() * width);
    const y = Math.floor(rng() * height);
    const w = 30 + Math.floor(rng() * 180);
    const h = 12 + Math.floor(rng() * 90);
    const palette = ["#2f6f8f", "#8f5a2f", "#3f8f5a", "#7b4a8f", "#8f8f3a"];
    const color = palette[i % palette.length];
    lines.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${color}" fill-opacity="0.32" stroke="${color}" stroke-width="2"/>`);
  }
  for (let i = 0; i < 18; i += 1) {
    lines.push(`<text x="${80 + i * 105}" y="${70 + (i % 4) * 360}" fill="#9fb4cc" font-family="monospace" font-size="26">DIE ${i + 1}</text>`);
  }
  lines.push("</svg>");
  return lines.join("\n");
}

function syntheticOverlaySvg(width, height, label) {
  const rng = mulberry32(0x0a11ce ^ label.length);
  const lines = [];
  lines.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`);
  const palette = ["#ff5d5d", "#5dff8f", "#5d8fff", "#ffd75d", "#d05dff"];
  for (let i = 0; i < 40; i += 1) {
    const x = rng() * width * 0.92;
    const y = rng() * height * 0.92;
    const w = width * (0.02 + rng() * 0.12);
    const h = height * (0.02 + rng() * 0.1);
    const color = palette[i % palette.length];
    if (i % 2 === 0) {
      lines.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="none" stroke="${color}" stroke-opacity="0.55" stroke-width="${Math.max(2, Math.round(width / 900))}"/>`);
    } else {
      lines.push(`<ellipse cx="${(x + w / 2).toFixed(1)}" cy="${(y + h / 2).toFixed(1)}" rx="${(w / 2).toFixed(1)}" ry="${(h / 2).toFixed(1)}" fill="${color}" fill-opacity="0.12" stroke="${color}" stroke-opacity="0.4" stroke-width="${Math.max(2, Math.round(width / 1200))}"/>`);
    }
  }
  for (let i = 0; i < 12; i += 1) {
    const x = width * (0.05 + (i % 6) * 0.15);
    const y = height * (0.1 + Math.floor(i / 6) * 0.78);
    lines.push(`<text x="${x.toFixed(0)}" y="${y.toFixed(0)}" fill="#ff8a5d" fill-opacity="0.65" font-family="monospace" font-size="${Math.max(18, Math.round(width / 110))}">${label} ${i + 1}</text>`);
  }
  lines.push("</svg>");
  return lines.join("\n");
}

async function createOverlay({ dieId, overlayId, label, width, height }) {
  const overlayDir = path.join(dataRoot, "overlay-images", dieId, overlayId);
  await fs.mkdir(overlayDir, { recursive: true });
  const maxZoomLevel = maxZoomFor(width, height);
  const levels = buildLevels(width, height, TILE_SIZE, maxZoomLevel);
  const svg = syntheticOverlaySvg(width, height, label);
  const originalBuffer = await sharp(Buffer.from(svg), { limitInputPixels: false })
    .png({ compressionLevel: 6 })
    .toBuffer();
  const originalPath = path.join(overlayDir, "original.png");
  await fs.writeFile(originalPath, originalBuffer);
  const tiles = await writeTilesFromBuffer(originalBuffer, {
    levels,
    format: "png",
    tilesRoot: path.join(overlayDir, "tiles")
  });
  const manifest = {
    id: overlayId,
    name: `${label}_overlay`,
    originalFilename: `${overlayId}.png`,
    originalPath,
    size: originalBuffer.byteLength,
    width,
    height,
    tileSize: TILE_SIZE,
    tileFormat: "png",
    hasAlpha: true,
    maxZoomLevel,
    levels,
    ready: true,
    createdAt: FIXED_TS,
    updatedAt: FIXED_TS,
    purpose: null
  };
  const manifestText = JSON.stringify(manifest, null, 2);
  await fs.writeFile(path.join(overlayDir, "manifest.json"), manifestText, "utf8");
  return {
    id: overlayId,
    name: manifest.name,
    width,
    height,
    maxZoomLevel,
    tiles: tiles.count,
    tileBytes: tiles.bytes,
    originalBytes: originalBuffer.byteLength,
    manifestBytes: Buffer.byteLength(manifestText),
    levels
  };
}

function summarizeAnnotations(annotations) {
  const nets = annotations.nets ?? [];
  const cellTypes = annotations.cellTypes ?? [];
  const cells = annotations.cells ?? [];
  let layerShapes = 0;
  let layerTexts = 0;
  for (const type of cellTypes) {
    for (const shapes of Object.values(type.layers ?? {})) {
      if (Array.isArray(shapes)) layerShapes += shapes.length;
    }
    for (const texts of Object.values(type.texts ?? {})) {
      if (Array.isArray(texts)) layerTexts += texts.length;
    }
  }
  let analogShapes = 0;
  for (const shapes of Object.values(annotations.analogLayers ?? {})) {
    if (Array.isArray(shapes)) analogShapes += shapes.length;
  }
  return {
    nets: nets.length,
    netNodes: nets.reduce((sum, net) => sum + (net.nodes?.length ?? 0), 0),
    netEdges: nets.reduce((sum, net) => sum + (net.edges?.length ?? 0), 0),
    cellTypes: cellTypes.length,
    cells: cells.length,
    layerShapes,
    layerTexts,
    analogShapes,
    rulers: annotations.rulers?.length ?? 0,
    floorplanRegions: annotations.floorplanRegions?.length ?? 0,
    hasCells: cellTypes.length > 0 && cells.length > 0
  };
}

async function buildSyntheticSmall() {
  const dieId = "bench-small-0001";
  const dieDir = path.join(dataRoot, "dies", dieId);
  const width = 2048;
  const height = 1536;
  const maxZoomLevel = maxZoomFor(width, height);
  const levels = buildLevels(width, height, TILE_SIZE, maxZoomLevel);

  const originalDir = path.join(dieDir, "original");
  await fs.mkdir(originalDir, { recursive: true });
  const originalSvg = syntheticBaseSvg(width, height);
  const originalBuffer = await sharp(Buffer.from(originalSvg), { limitInputPixels: false })
    .png({ compressionLevel: 6 })
    .toBuffer();
  const originalPath = path.join(originalDir, "bench-small.png");
  await fs.writeFile(originalPath, originalBuffer);
  const baseTiles = await writeTilesFromBuffer(originalBuffer, {
    levels,
    format: "jpg",
    tilesRoot: path.join(dieDir, "tiles")
  });

  const nextId = makeIds("beac5");
  const annotations = {
    version: 2,
    rev: 1,
    nets: [],
    cellTypes: [],
    cells: [],
    grids: [],
    rulers: [],
    umPerPx: 0.5
  };
  const layerPalette = ["#2dd4bf", "#a78bfa", "#4ade80", "#f472b6"];
  for (let i = 0; i < 12; i += 1) {
    const baseX = 130 + (i % 4) * 470;
    const baseY = 140 + Math.floor(i / 4) * 430;
    const nodeCount = 5 + (i % 3);
    const nodes = [];
    const edges = [];
    for (let n = 0; n < nodeCount; n += 1) {
      nodes.push({
        id: nextId(),
        x: baseX + n * 78,
        y: baseY + (n % 2) * 42
      });
    }
    for (let n = 0; n < nodeCount - 1; n += 1) {
      edges.push({
        id: nextId(),
        from: nodes[n].id,
        to: nodes[n + 1].id,
        layer: i % 2 === 0 ? "metal1" : "metal2"
      });
    }
    annotations.nets.push({
      id: nextId(),
      name: i < 2 ? (i === 0 ? "VCC" : "GND") : `Net ${i + 1}`,
      nodes,
      edges
    });
  }

  for (let i = 0; i < 8; i += 1) {
    annotations.cellTypes.push({
      id: nextId(),
      name: `Device_${String.fromCharCode(65 + i)}`,
      matched: true,
      color: layerPalette[i % layerPalette.length],
      cropRect: { x: 0, y: 0, width: 120, height: 80 },
      layers: {
        diffusion: [
          { id: nextId(), kind: "rect", x: 10, y: 15, width: 35, height: 20 },
          { id: nextId(), kind: "rect", x: 70, y: 45, width: 35, height: 20 }
        ],
        polysilicon: [
          { id: nextId(), kind: "line", x1: 45, y1: 4, x2: 45, y2: 76, width: 6 }
        ],
        metal1: [
          { id: nextId(), kind: "rect", x: 4, y: 10, width: 16, height: 30 },
          { id: nextId(), kind: "rect", x: 100, y: 40, width: 16, height: 30 }
        ],
        contact: [
          { id: nextId(), kind: "point", x: 12, y: 18, size: 5 },
          { id: nextId(), kind: "point", x: 104, y: 48, size: 5 }
        ]
      },
      texts: {
        polysilicon: [
          {
            id: nextId(),
            x: 52,
            y: 8,
            text: `G${i + 1}`,
            heightUm: 8,
            angle: 0,
            font: 0,
            align: "left",
            valign: "top"
          }
        ]
      }
    });
  }

  const rotations = [0, 0, 90, 0, 180, 0, 270, 0];
  for (let i = 0; i < 20; i += 1) {
    const cell = {
      id: nextId(),
      cellTypeId: annotations.cellTypes[i % annotations.cellTypes.length].id,
      x: 170 + (i % 5) * 365,
      y: 180 + Math.floor(i / 5) * 335
    };
    if (rotations[i % rotations.length]) cell.rotation = rotations[i % rotations.length];
    if (i % 4 === 0) cell.merged = true;
    annotations.cells.push(cell);
  }

  annotations.rulers.push(
    {
      id: nextId(),
      name: "die width",
      x1: 0,
      y1: height - 40,
      x2: width,
      y2: height - 40,
      lengthPx: width,
      lengthUm: width * 0.5
    },
    {
      id: nextId(),
      name: "pitch",
      x1: 300,
      y1: 900,
      x2: 500,
      y2: 900,
      lengthPx: 200,
      lengthUm: 100
    }
  );

  const annotationsText = JSON.stringify(annotations, null, 2);
  await fs.writeFile(path.join(dieDir, "annotations.json"), annotationsText, "utf8");
  const metadata = {
    id: dieId,
    name: "Bench Small (synthetic)",
    originalFilename: "bench-small.png",
    originalPath,
    width,
    height,
    tileSize: TILE_SIZE,
    tileFormat: "jpg",
    maxZoomLevel,
    levels,
    createdAt: FIXED_TS,
    updatedAt: FIXED_TS
  };
  await fs.writeFile(path.join(dieDir, "metadata.json"), JSON.stringify(metadata, null, 2), "utf8");

  const overlay = await createOverlay({
    dieId,
    overlayId: "ov-bench-small",
    label: "SMALL",
    width,
    height
  });

  return {
    slug: "small",
    label: "Small",
    kind: "synthetic",
    sourceProject: null,
    id: dieId,
    name: metadata.name,
    width,
    height,
    tileSize: TILE_SIZE,
    tileFormat: "jpg",
    maxZoomLevel,
    levels,
    tiles: baseTiles.count,
    tileBytes: baseTiles.bytes,
    originalBytes: originalBuffer.byteLength,
    annotationsBytes: Buffer.byteLength(annotationsText),
    annotationStats: summarizeAnnotations(annotations),
    overlays: [overlay]
  };
}

const REAL_FIXTURES = [
  { slug: "medium", label: "Medium", sourceId: "0f76cd51-7ffd-402a-85db-952045223ce3", overlayId: "ov-bench-medium", overlayLabel: "MEDIUM" },
  { slug: "large", label: "Large", sourceId: "import-e534d00912e9", overlayId: "ov-bench-large", overlayLabel: "LARGE" },
  { slug: "wires", label: "Wire-heavy", sourceId: "1878f0e5-97a5-4a0e-a4fa-04c151b0848d", overlayId: "ov-bench-wires", overlayLabel: "WIRES" }
];

async function buildRealFixture(spec) {
  const srcDir = path.join(sourceDataRoot, "dies", spec.sourceId);
  const dstDir = path.join(dataRoot, "dies", spec.sourceId);
  await fs.cp(srcDir, dstDir, { recursive: true });

  const metadataPath = path.join(dstDir, "metadata.json");
  const metadata = JSON.parse(await fs.readFile(metadataPath, "utf8"));
  const originalDir = path.join(dstDir, "original");
  let originalFile = null;
  for (const entry of await fs.readdir(originalDir)) {
    if (/\.(png|jpe?g|webp|tiff?|bmp)$/i.test(entry)) {
      const stat = await fs.stat(path.join(originalDir, entry));
      if (!stat.isFile()) continue;
      if (!originalFile || entry.toLowerCase() === path.basename(metadata.originalPath ?? "").toLowerCase()) {
        originalFile = entry;
      }
    }
  }
  if (originalFile) {
    metadata.originalPath = path.join(originalDir, originalFile);
  }
  await fs.writeFile(metadataPath, JSON.stringify(metadata, null, 2), "utf8");

  const annotationsPath = path.join(dstDir, "annotations.json");
  const annotationsText = await fs.readFile(annotationsPath, "utf8");
  const annotations = JSON.parse(annotationsText);
  const baseTiles = await dirUsage(path.join(dstDir, "tiles"));
  const originalStat = originalFile
    ? await fs.stat(path.join(originalDir, originalFile))
    : { size: 0 };

  const overlay = await createOverlay({
    dieId: spec.sourceId,
    overlayId: spec.overlayId,
    label: spec.overlayLabel,
    width: metadata.width,
    height: metadata.height
  });

  return {
    slug: spec.slug,
    label: spec.label,
    kind: "real-copy",
    sourceProject: { id: spec.sourceId, name: metadata.name },
    id: spec.sourceId,
    name: metadata.name,
    width: metadata.width,
    height: metadata.height,
    tileSize: metadata.tileSize,
    tileFormat: metadata.tileFormat ?? "jpg",
    maxZoomLevel: metadata.maxZoomLevel,
    levels: metadata.levels,
    tiles: baseTiles.files,
    tileBytes: baseTiles.bytes,
    originalBytes: originalStat.size,
    annotationsBytes: Buffer.byteLength(annotationsText),
    annotationStats: summarizeAnnotations(annotations),
    overlays: [overlay]
  };
}

async function main() {
  if (!(await fs.stat(path.join(sourceDataRoot, "dies")).catch(() => null))) {
    throw new Error(`source data root not found: ${sourceDataRoot}`);
  }
  await fs.rm(dataRoot, { recursive: true, force: true });
  await fs.mkdir(path.join(dataRoot, "dies"), { recursive: true });
  await fs.mkdir(path.join(dataRoot, "overlay-images"), { recursive: true });

  const fixtures = [];
  console.log("[prepare] small synthetic fixture…");
  fixtures.push(await buildSyntheticSmall());
  for (const spec of REAL_FIXTURES) {
    console.log(`[prepare] ${spec.label}: copying ${spec.sourceId} + overlay…`);
    fixtures.push(await buildRealFixture(spec));
  }

  await fs.writeFile(
    path.join(dataRoot, "index.json"),
    JSON.stringify({ dies: fixtures.map((fixture) => fixture.id) }, null, 2),
    "utf8"
  );
  const manifest = {
    generatedAt: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    note: "Small is synthetic; Medium/Large/Wire-heavy are copies of repo data projects with synthetic alpha overlays. Sources are never modified.",
    fixtures
  };
  await fs.writeFile(path.join(outRoot, "fixtures.json"), JSON.stringify(manifest, null, 2), "utf8");

  console.log("\nfixture   kind       size        tiles  tileMB  annKB   nets  cells  cellTypes  overlayTiles  overlayMB");
  for (const f of fixtures) {
    const overlay = f.overlays[0];
    console.log(
      [
        f.slug.padEnd(9),
        f.kind.padEnd(10),
        `${f.width}x${f.height}`.padEnd(11),
        String(f.tiles).padStart(5),
        (f.tileBytes / 1048576).toFixed(1).padStart(7),
        (f.annotationsBytes / 1024).toFixed(0).padStart(6),
        String(f.annotationStats.nets).padStart(5),
        String(f.annotationStats.cells).padStart(6),
        String(f.annotationStats.cellTypes).padStart(10),
        String(overlay.tiles).padStart(13),
        (overlay.tileBytes / 1048576).toFixed(1).padStart(10)
      ].join("  ")
    );
  }
  console.log(`\n[prepare] wrote ${path.join(outRoot, "fixtures.json")}`);
}

main().catch((error) => {
  console.error("[prepare] failed", error);
  process.exitCode = 1;
});
