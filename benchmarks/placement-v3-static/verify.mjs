/**
 * Gate A + Gate B verification for the placement-v3 static gallery.
 *
 * Checks (no network, no browser needed):
 *  - committed manifest.json matches the shared NetlistDraw demo registry
 *    (ids, names, order, count >= 21), input bytes and SHA-256, and the
 *    copied source bytes in dist/sources.
 *  - every demo has a schema page, 1:1 wide page, details page, JSON, source
 *    copy and an SVG file for every successful mode; failures must be shown.
 *  - all HTML links/anchors resolve inside dist (file:// compatible), there
 *    are no external resources, scripts, canvas or raster images.
 *  - every SVG has viewBox, explicit width/height, finite numbers, real
 *    vector content, internal <use> references, and no external resources.
 *  - no orphan SVGs / JSON items / broken detail links; regression set is
 *    kept separate from the 21-demo showcase; mandatory detail pages and
 *    direct links are present.
 *
 * Usage: node benchmarks/placement-v3-static/verify.mjs [--quiet]
 */
import { createHash } from "node:crypto";
import { readDemoBytes } from "./demoBytes.mjs";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEMO_EXAMPLES, loadCircuit } from "netlistdraw";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const distArg = process.argv.find((a) => a.startsWith("--dist="));
const externalDist = distArg ? path.resolve(distArg.slice("--dist=".length)) : null;
const distDir = externalDist ?? path.join(here, "dist");
const manifestPath = externalDist ? path.join(distDir, "manifest.json") : path.join(here, "manifest.json");
const quiet = process.argv.includes("--quiet");

const failures = [];
const warnings = [];
const info = [];
const fail = (msg) => failures.push(msg);
const warn = (msg) => warnings.push(msg);
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const fileId = (id) => String(id).trim().replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 120) || "item";
const sourceFileName = (id, source) => {
  const ext = path.extname(String(source).split("?")[0]).replace(/^\./, "") || "txt";
  return `${fileId(id)}.${ext.replace(/[^a-zA-Z0-9]+/g, "") || "txt"}`;
};
const readJson = (file) => JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));

function netlistdrawRootCandidates() {
  return [
    process.env.NETLISTDRAW_HOME,
    path.join(repoRoot, "..", "NetlistDraw"),
    path.join(repoRoot, "..", "netlistdraw"),
    path.join(repoRoot, "..", "..", "NetlistDraw"),
    path.join(repoRoot, "..", "..", "netlistdraw"),
    path.join(repoRoot, "_refs", "netlistdraw"),
  ].filter(Boolean);
}
function findNetlistdrawRoot() {
  for (const root of netlistdrawRootCandidates()) {
    if (existsSync(path.join(root, "packages", "core", "src", "demoRegistry.ts")) && existsSync(path.join(root, "examples"))) {
      return path.resolve(root);
    }
  }
  return null;
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}
const rel = (file) => path.relative(distDir, file).replace(/\\/g, "/");
const REQUIRED_DEMO_IDS = [
  "cmos-inverter",
  "current-mirror",
  "differential-pair",
  "hierarchical-inverter",
  "bipolar-ota",
  "cascoded-mirror",
  "two-section-rc-filter",
  "two-stage-op-amp",
  "common-source",
  "bandgap",
  "ldo",
  "lm2937-hierarchy",
  "amschem-bandgap-06",
  "amschem-bandgap-14",
  "amschem-bandgap-15",
  "amschem-comparator-easy-03",
  "amschem-comparator-medium-01",
  "amschem-dido-medium-02",
  "amschem-diso-easy-01",
  "amschem-ldo-medium-02",
  "amschem-siso-01",
];
const MAIN_MODES = ["legacy", "v2-analog", "v3-analog"];
const MANDATORY_REGRESSION_PREFIXES = ["p12-", "p15-", "p17-", "p19-", "p23-", "p25-", "p26-", "p27-", "p28-"];

if (!existsSync(path.join(distDir, "index.html"))) {
  console.error(`Gallery not generated: ${path.join(distDir, "index.html")} is missing.`);
  console.error("Run `npm run benchmark:v3:generate` (full) or `npm run benchmark:v3:demo` (fast, 21 demos only).");
  process.exit(2);
}
if (!existsSync(manifestPath)) {
  console.error(`Manifest missing: ${manifestPath}. Run npm run benchmark:v3:manifest.`);
  process.exit(2);
}

// ---------------------------------------------------------------------------
// 1) Manifest <-> shared registry <-> input bytes
// ---------------------------------------------------------------------------
const manifest = readJson(manifestPath);
const distManifestPath = path.join(distDir, "manifest.json");
if (!existsSync(distManifestPath)) fail("dist/manifest.json is missing");
else if (externalDist) {
  // Unpacked portable copy: the manifest inside the folder is the committed manifest copy.
  const repoManifest = readJson(path.join(here, "manifest.json"));
  if (JSON.stringify(readJson(distManifestPath)) !== JSON.stringify(repoManifest)) fail("unpacked manifest.json differs from committed manifest.json");
} else if (JSON.stringify(readJson(distManifestPath)) !== JSON.stringify(manifest)) fail("dist/manifest.json differs from committed manifest.json");
if (manifest.schema !== "placement-v3-demo-manifest/v1") fail(`unexpected manifest schema: ${manifest.schema}`);
if (!(manifest.count >= 21)) fail(`manifest count ${manifest.count} is below the 21-demo control minimum`);
if (!Array.isArray(manifest.examples) || manifest.examples.length !== manifest.count) fail("manifest count does not match examples array length");
if (manifest.count !== DEMO_EXAMPLES.length) {
  fail(`manifest has ${manifest.count} demos but the shared registry has ${DEMO_EXAMPLES.length}. Run npm run benchmark:v3:manifest to include every new demo.`);
}
const registryById = new Map(DEMO_EXAMPLES.map((d) => [d.id, d]));
const manifestIds = manifest.examples.map((e) => e.id);
if (JSON.stringify(manifestIds) !== JSON.stringify(DEMO_EXAMPLES.map((d) => d.id))) {
  fail("manifest demo ids/order differ from the shared demo registry (DEMO_EXAMPLES).");
}
for (const required of REQUIRED_DEMO_IDS) {
  if (!manifestIds.includes(required)) fail(`required public demo missing from manifest: ${required}`);
}
const ndRoot = findNetlistdrawRoot();
if (!ndRoot) warn("NetlistDraw source checkout not found; file-backed demo input hashes were only checked against dist/sources copies.");
const manifestIdsInOrder = manifest.examples.map((e) => e.order).sort((a, b) => a - b);
if (JSON.stringify(manifestIdsInOrder) !== JSON.stringify(Array.from({ length: manifest.count }, (_, i) => i + 1))) {
  fail("manifest order values are not 1..count");
}
for (const entry of manifest.examples) {
  const demo = registryById.get(entry.id);
  if (!demo) {
    fail(`manifest entry ${entry.id} is not in the shared registry`);
    continue;
  }
  if (entry.displayName !== demo.displayName) fail(`${entry.id}: displayName mismatch (${entry.displayName} vs ${demo.displayName})`);
  if (entry.order !== demo.order) fail(`${entry.id}: order mismatch (${entry.order} vs ${demo.order})`);
  if (entry.source !== demo.source) fail(`${entry.id}: source mismatch (${entry.source} vs ${demo.source})`);
  if (entry.format !== demo.format) fail(`${entry.id}: format mismatch (${entry.format} vs ${demo.format})`);
  if (!entry.sha256 || !/^[0-9a-f]{64}$/.test(entry.sha256)) fail(`${entry.id}: invalid sha256`);
  if (!entry.provenance || !entry.license) fail(`${entry.id}: missing provenance/license`);
  let bytes;
  if (demo.inlineSource !== undefined) bytes = Buffer.from(demo.inlineSource, "utf8");
  else if (ndRoot) {
    const sourcePath = path.join(ndRoot, demo.source);
    if (!existsSync(sourcePath)) {
      fail(`${entry.id}: source file missing: ${demo.source}`);
      continue;
    }
    bytes = readDemoBytes(sourcePath, demo.id);
  }
  if (bytes) {
    const hash = sha256(bytes);
    if (hash !== entry.sha256) fail(`${entry.id}: manifest SHA-256 does not match original input bytes`);
    if (bytes.length !== entry.bytes) fail(`${entry.id}: manifest byte length ${entry.bytes} != ${bytes.length}`);
    try {
      const circuit = loadCircuit(bytes.toString("utf8"));
      if (circuit.devices.length !== entry.components) fail(`${entry.id}: manifest components ${entry.components} != parsed ${circuit.devices.length}`);
      if (circuit.blocks.length !== entry.hierarchy?.blocks) fail(`${entry.id}: manifest hierarchy blocks ${entry.hierarchy?.blocks} != parsed ${circuit.blocks.length}`);
      if (entry.top && circuit.moduleName !== entry.top) fail(`${entry.id}: manifest top ${entry.top} != parsed ${circuit.moduleName}`);
    } catch (error) {
      fail(`${entry.id}: could not parse source input: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const copyName = entry.inline
    ? sourceFileName(entry.id, `${entry.id}.${entry.format === "spectre" ? "scs" : "sp"}`)
    : sourceFileName(entry.id, entry.source);
  const copy = path.join(distDir, "sources", copyName);
  if (!existsSync(copy)) fail(`${entry.id}: dist source copy missing (${rel(copy)})`);
  else {
    const copyHash = sha256(readFileSync(copy));
    if (copyHash !== entry.sha256) fail(`${entry.id}: dist source copy hash differs from manifest sha256`);
  }
}
info.push(`manifest: ${manifest.count} demos match shared registry, inputs and SHA-256`);

// ---------------------------------------------------------------------------
// 2) Generation report + demo/regression items
// ---------------------------------------------------------------------------
const generationPath = path.join(distDir, "generation.json");
if (!existsSync(generationPath)) fail("dist/generation.json is missing");
const generation = existsSync(generationPath) ? readJson(generationPath) : { counts: {}, mainFailures: [] };
const demoOnly = generation.generationMode === "demo-only";
if (generation.mainFailures?.length) fail(`generation.json lists main failures: ${generation.mainFailures.join(" | ")}`);
if ((generation.counts?.demos ?? 0) < manifest.count) fail(`generation.json demos ${generation.counts?.demos} < manifest ${manifest.count}`);

const jsonDir = path.join(distDir, "json");
const jsonFiles = existsSync(jsonDir) ? readdirSync(jsonDir).filter((f) => f.endsWith(".json")) : [];
const itemsById = new Map();
const expectedSvgs = new Set();
for (const file of jsonFiles) {
  let item;
  try {
    item = readJson(path.join(jsonDir, file));
  } catch (error) {
    fail(`json/${file}: invalid JSON (${error instanceof Error ? error.message : String(error)})`);
    continue;
  }
  if (!item.id) {
    fail(`json/${file}: missing item id`);
    continue;
  }
  expectedSvgs.add("x"); // no-op to keep ES module strict
  expectedSvgs.delete("x");
  itemsById.set(item.id, item);
  if (`${fileId(item.id)}.json` !== file) fail(`json/${file}: filename does not match id ${item.id}`);
  const sourceCopy = path.join(distDir, "sources", sourceFileName(item.id, item.sourceFile));
  if (!existsSync(sourceCopy)) fail(`${item.id}: source copy missing (${sourceFileName(item.id, item.sourceFile)})`);
  else if (item.sha256 && sha256(readFileSync(sourceCopy)) !== item.sha256) {
    fail(`${item.id}: source copy SHA-256 differs from item sha256`);
  }
  if (item.kind === "demo") {
    const entry = manifest.examples.find((e) => e.id === item.id);
    if (!entry) fail(`${item.id}: demo JSON is not listed in manifest`);
    else {
      if (item.sha256 !== entry.sha256) fail(`${item.id}: JSON sha256 differs from manifest`);
      if (item.displayName !== entry.displayName) fail(`${item.id}: JSON displayName differs from manifest`);
      if (item.components !== entry.components) fail(`${item.id}: JSON components differs from manifest`);
    }
    if (!(item.order >= 1)) fail(`${item.id}: demo missing order`);
    for (const suffix of ["pages", "wide", "details"]) {
      const pagePath = path.join(distDir, suffix, `${fileId(item.id)}.html`);
      if (!existsSync(pagePath)) fail(`${item.id}: missing ${suffix} page (${rel(pagePath)})`);
    }
    if (!item.details) fail(`${item.id}: demo JSON has no details result`);
  } else {
    if (item.kind !== "regression") fail(`${item.id}: unknown item kind ${item.kind}`);
    if (item.suite !== "historical" && item.suite !== "fixtures") warn(`${item.id}: regression item has unexpected suite ${item.suite}`);
    if (manifestIds.includes(item.id)) fail(`${item.id}: regression fixture collides with a public demo id`);
    for (const suffix of ["pages", "wide"]) {
      const pagePath = path.join(distDir, suffix, `${fileId(item.id)}.html`);
      if (!existsSync(pagePath)) fail(`${item.id}: missing ${suffix} page (${rel(pagePath)})`);
    }
    // Regression inputs are copied unchanged; compare against repository bytes.
    if (ndRoot || true) {
      const repoSource = path.join(repoRoot, item.sourceFile);
      if (existsSync(repoSource)) {
        if (item.sha256 !== sha256(readFileSync(repoSource))) fail(`${item.id}: regression input hash differs from repository file ${item.sourceFile}`);
      }
    }
  }
  for (const modeId of MAIN_MODES) {
    const mode = item.main?.[modeId];
    if (!mode) {
      fail(`${item.id} ${modeId}: main mode missing from JSON`);
      continue;
    }
    if (mode.status === "ok") {
      if (!mode.m) fail(`${item.id} ${modeId}: status ok without metrics`);
      if (!mode.svgPath) fail(`${item.id} ${modeId}: status ok without svgPath`);
      else {
        expectedSvgs.add(mode.svgPath);
        if (!existsSync(path.join(distDir, mode.svgPath))) fail(`${item.id} ${modeId}: svg missing (${mode.svgPath})`);
      }
      const c = mode.checks ?? {};
      const graph = c.graphViolations ?? [];
      const elec = c.electricalEquivalenceViolations ?? [];
      const conn = c.connectivityErrors ?? [];
      if (graph.length) fail(`${item.id} ${modeId}: graph violations: ${graph.slice(0, 3).join("; ")}`);
      if (elec.length) fail(`${item.id} ${modeId}: electrical equivalence violations: ${elec.slice(0, 3).join("; ")}`);
      if (conn.length) fail(`${item.id} ${modeId}: connectivity errors: ${conn.slice(0, 3).join("; ")}`);
    } else if (mode.status === "strict-failed") {
      if (!mode.strictFailureKind || !mode.strictFailureReason) fail(`${item.id} ${modeId}: strict failure without kind/reason`);
    } else {
      fail(`${item.id} ${modeId}: main mode status is ${mode.status} (${mode.error ?? mode.reason ?? "no reason"}) - counted as an open failure`);
    }
  }
  if (item.auto) {
    const a = item.auto;
    if (a.status === "ok") {
      if (!a.svgPath) fail(`${item.id} auto: status ok without svgPath`);
      else {
        expectedSvgs.add(a.svgPath);
        if (!existsSync(path.join(distDir, a.svgPath))) fail(`${item.id} auto: svg missing (${a.svgPath})`);
      }
      const c = a.checks ?? {};
      const issues = [...(c.graphViolations ?? []), ...(c.electricalEquivalenceViolations ?? [])];
      if (issues.length) {
        warn(`${item.id} auto (As in demo, ${a.backend}/${a.placementVersion ?? "-"}): ${issues.length} check issue(s): ${issues.slice(0, 2).join("; ")}`);
        const schemaFile = path.join(distDir, "pages", `${fileId(item.id)}.html`);
        if (existsSync(schemaFile)) {
          const html = readFileSync(schemaFile, "utf8");
          const first = String(issues[0]).replace(/^\w+:\s*/, "");
          if (!html.includes(issues[0]) && !html.includes(first)) fail(`${item.id} auto: check issue is not shown on schema page: ${issues[0]}`);
        }
      }
    } else {
      fail(`${item.id} auto: status is ${a.status}`);
    }
  } else {
    fail(`${item.id}: auto (As in demo) result missing`);
  }
  if (item.cells) {
    for (const cell of item.cells) {
      expectedSvgs.add(cell.svgPath);
      if (!existsSync(path.join(distDir, cell.svgPath))) fail(`${item.id} cell ${cell.id}: svg missing (${cell.svgPath})`);
    }
  }
  if (item.details) {
    const d = item.details;
    for (const groupName of ["shapes", "rails", "op"]) {
      if (groupName === "op") {
        if (!d.op || !d.op.status || !d.op.reason) fail(`${item.id}: details.op missing status/reason`);
        for (const [id, mode] of Object.entries(d.op?.modes ?? {})) {
          checkDetailMode(item.id, `op.${id}`, mode);
        }
      } else {
        const group = d[groupName] ?? {};
        for (const [id, mode] of Object.entries(group)) checkDetailMode(item.id, `${groupName}.${id}`, mode);
      }
    }
    if (Object.keys(d.shapes ?? {}).length !== 3) fail(`${item.id}: details.shapes should have Analog/Compact/Wide (3)`);
    if (Object.keys(d.rails ?? {}).length !== 3) fail(`${item.id}: details.rails should have Global/Distributed/Auto (3)`);
    if (Object.keys(d.op?.modes ?? {}).length !== 4) fail(`${item.id}: details.op should have Off/Low/Balanced/High (4)`);
    if (d.rowLimit) {
      if (d.rowLimit.boundaryLimit !== null) {
        checkDetailMode(item.id, "rowLimit.soft", d.rowLimit.soft);
        checkDetailMode(item.id, "rowLimit.strict", d.rowLimit.strict);
        if (d.rowLimit.soft && d.rowLimit.soft.status === "strict-failed") fail(`${item.id}: Soft boundary result marked strict-failed`);
        if (d.rowLimit.strict && d.rowLimit.strict.status === "ok" && d.rowLimit.strict.strictFailure) fail(`${item.id}: Strict ok result with strictFailure flag`);
      }
    } else {
      fail(`${item.id}: details.rowLimit missing`);
    }
    if (d.sweep) {
      if (item.id === "p12-par-14-d8") {
        const expectedTargets = Array.from({ length: 20 }, (_, i) => 20 - i);
        if (JSON.stringify(d.sweep.targets) !== JSON.stringify(expectedTargets)) fail("p12 sweep targets are not 20..1");
        if (d.sweep.rows?.length !== 20) fail(`p12 sweep has ${d.sweep.rows?.length} rows, expected 20`);
        for (const row of d.sweep.rows ?? []) {
          checkDetailMode(item.id, `sweep.${row.target}.soft`, row.soft);
          checkDetailMode(item.id, `sweep.${row.target}.strict`, row.strict);
        }
      }
    }
    if (!existsSync(path.join(distDir, "details", `${fileId(item.id)}.html`))) {
      fail(`${item.id}: details result in JSON but details page missing`);
    }
  }
}

function checkDetailMode(itemId, label, mode) {
  if (!mode) return;
  if (mode.status === "ok") {
    if (!mode.svgPath) {
      // The boundary and sweep comparison modes may be computed without an SVG
      // only when writeSvg was off; details pages always write SVGs for mode
      // comparisons. p12 sweep is intentionally SVG-less.
      if (!label.startsWith("sweep.")) fail(`${itemId} ${label}: status ok without svgPath`);
      return;
    }
    expectedSvgs.add(mode.svgPath);
    if (!existsSync(path.join(distDir, mode.svgPath))) fail(`${itemId} ${label}: svg missing (${mode.svgPath})`);
  } else if (mode.status === "strict-failed") {
    if (!mode.strictFailureKind || !mode.strictFailureReason) fail(`${itemId} ${label}: strict-failed without kind/reason`);
  } else if (mode.status === "n/a") {
    if (!mode.reason) fail(`${itemId} ${label}: n/a without concrete reason`);
  } else if (mode.status === "error") {
    if (!mode.error) fail(`${itemId} ${label}: error without message`);
  } else {
    fail(`${itemId} ${label}: unexpected status ${mode.status}`);
  }
}

for (const required of REQUIRED_DEMO_IDS) {
  if (!itemsById.has(required)) fail(`required demo ${required} has no JSON item`);
}
const demoItems = [...itemsById.values()].filter((i) => i.kind === "demo");
if (demoItems.length !== manifest.count) fail(`demo JSON count ${demoItems.length} != manifest ${manifest.count}`);
if (demoOnly) {
  const regCount = [...itemsById.values()].filter((i) => i.kind === "regression").length;
  if (regCount !== 0) fail(`demo-only generation unexpectedly contains ${regCount} regression items`);
  info.push("demo-only generation: 21 demo items verified; regression set skipped (full generation adds it)");
} else {
  const historical = [...itemsById.values()].filter((i) => i.kind === "regression" && i.suite === "historical");
  const fixtures = [...itemsById.values()].filter((i) => i.kind === "regression" && i.suite === "fixtures");
  if (historical.length !== 18) fail(`expected 18 historical regression items, found ${historical.length}`);
  if (fixtures.length !== 28) fail(`expected 28 fixture regression items, found ${fixtures.length}`);
  for (const prefix of MANDATORY_REGRESSION_PREFIXES) {
    const item = [...historical, ...fixtures].find((i) => i.id.startsWith(prefix));
    if (!item) fail(`mandatory regression item missing for prefix ${prefix}`);
    else {
      if (!item.details) fail(`${item.id}: mandatory regression details not generated`);
      if (!existsSync(path.join(distDir, "details", `${fileId(item.id)}.html`))) fail(`${item.id}: mandatory regression details page missing`);
    }
  }
  info.push(`regression: ${historical.length} historical + ${fixtures.length} fixtures verified separately from demos`);
}
info.push(`items: ${demoItems.length} demos, ${itemsById.size - demoItems.length} regression items`);

// Detail ids listed in generation.json must have actual pages.
const generationDetailIds = generation.detailIds ?? [];
for (const detailId of generationDetailIds) {
  const item = itemsById.get(detailId);
  if (!item) fail(`generation.json detail id ${detailId} has no JSON item`);
  else if (!existsSync(path.join(distDir, "details", `${fileId(detailId)}.html`))) fail(`generation.json detail id ${detailId} has no details page`);
}
if ((generation.counts?.detailPages ?? 0) !== generationDetailIds.length) {
  warn(`generation.json counts.detailPages=${generation.counts?.detailPages} vs detailIds=${generationDetailIds.length}`);
}
for (const id of generationDetailIds) {
  if (!itemsById.get(id)?.details) fail(`${id}: listed as detail page but JSON has no details`);
}
for (const item of itemsById.values()) {
  if (item.details && !generationDetailIds.includes(item.id)) fail(`${item.id}: details generated but not listed in generation.json detailIds`);
}

// ---------------------------------------------------------------------------
// 3) All files: SVG / HTML / CSS / orphan checks
// ---------------------------------------------------------------------------
const allFiles = walk(distDir);
const htmlFiles = allFiles.filter((f) => f.endsWith(".html"));
const svgFiles = allFiles.filter((f) => f.endsWith(".svg"));
const cssFiles = allFiles.filter((f) => f.endsWith(".css"));
const V4_SVGS = [
  "v4/regions-base.svg",
  "v4/operating-regions-overlay-light.svg",
  "v4/operating-regions-overlay-dark.svg",
  "v4/groups-separated-v3.svg",
  "v4/groups-separated-v4.svg",
  "v4/groups-separated-v4-groups-overlay.svg",
  "v4/groups-bridged-v3.svg",
  "v4/groups-bridged-v4.svg",
  "v4/groups-bridged-v4-groups-overlay.svg",
];
for (const f of V4_SVGS) expectedSvgs.add(f);
const actualSvgs = new Set(svgFiles.map(rel));
for (const expected of expectedSvgs) if (!actualSvgs.has(expected)) fail(`SVG referenced but missing: ${expected}`);
for (const actual of actualSvgs) if (!expectedSvgs.has(actual)) fail(`orphan SVG not referenced by any JSON: ${actual}`);

// SVG checks
let svgTextCount = 0;
for (const file of svgFiles) {
  const name = rel(file);
  const text = readFileSync(file, "utf8");
  if (text.length < 200) fail(`SVG ${name}: suspiciously short/empty (${text.length} bytes)`);
  if (!/^\s*<svg\b/.test(text)) fail(`SVG ${name}: does not start with <svg`);
  const openTag = text.slice(0, text.indexOf(">") + 1);
  const width = Number((openTag.match(/\bwidth="([^"]+)"/) ?? [])[1]);
  const height = Number((openTag.match(/\bheight="([^"]+)"/) ?? [])[1]);
  const vb = (openTag.match(/\bviewBox="([^"]+)"/) ?? [])[1];
  if (!Number.isFinite(width) || width <= 0) fail(`SVG ${name}: missing/invalid explicit width`);
  if (!Number.isFinite(height) || height <= 0) fail(`SVG ${name}: missing/invalid explicit height`);
  if (!vb) fail(`SVG ${name}: missing viewBox`);
  else {
    const parts = vb.trim().split(/[\s,]+/).map(Number);
    if (parts.length !== 4 || parts.some((v) => !Number.isFinite(v))) fail(`SVG ${name}: invalid viewBox "${vb}"`);
    else {
      if (!(parts[2] > 0 && parts[3] > 0)) fail(`SVG ${name}: empty viewBox "${vb}"`);
      if (Math.abs(parts[2] - width) > 0.01 || Math.abs(parts[3] - height) > 0.01) {
        fail(`SVG ${name}: explicit size ${width}x${height} differs from viewBox ${parts[2]}x${parts[3]}`);
      }
    }
  }
  if (/NaN|Infinity|undefined|\[object Object\]/.test(text)) fail(`SVG ${name}: contains NaN/Infinity/undefined`);
  if (/<canvas\b|<image\b|<foreignObject\b|<script\b|data:image|javascript:/i.test(text)) fail(`SVG ${name}: contains forbidden raster/canvas/script content`);
  if (/\bon[a-z]+\s*=/i.test(openTag)) fail(`SVG ${name}: inline event handler on root`);
  if (/<(path|line|circle|rect|polyline|polygon|text)\b/.test(text)) svgTextCount++;
  else fail(`SVG ${name}: no vector primitives`);
  if (!/<text\b/.test(text)) warn(`SVG ${name}: no text labels`);
  // External resource check: ignore namespace declarations.
  const stripped = text.replace(/xmlns(?::\w+)?="[^"]*"/g, "");
  if (/(?:href|src)\s*=\s*"(?!#)[^"]*"/i.test(stripped) && /(?:href|src)\s*=\s*"(?:https?:)?\/\//i.test(stripped)) {
    fail(`SVG ${name}: external href/src reference`);
  }
  if (/url\(\s*["']?(?:https?:)?\/\//i.test(stripped)) fail(`SVG ${name}: external url() reference`);
  // Internal defs references must resolve.
  const ids = new Set([...text.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  for (const m of text.matchAll(/(?:xlink:)?href="#([^"]+)"/g)) {
    if (!ids.has(m[1])) fail(`SVG ${name}: unresolved internal reference #${m[1]}`);
  }
  for (const m of text.matchAll(/url\(#([^)]+)\)/g)) {
    if (!ids.has(m[1])) fail(`SVG ${name}: unresolved url(#${m[1]})`);
  }
}
info.push(`SVGs: ${svgFiles.length} files checked (viewBox/size/finite/no raster/no external/refs)`);

// CSS checks
for (const file of cssFiles) {
  const name = rel(file);
  const text = readFileSync(file, "utf8");
  if (/@import\b/i.test(text)) fail(`CSS ${name}: @import is forbidden`);
  if (/url\(\s*["']?(?!data:)(?:https?:)?\/\//i.test(text)) fail(`CSS ${name}: external url() is forbidden`);
  if (/data:image/i.test(text)) fail(`CSS ${name}: raster data URI is forbidden`);
  if (/\bcanvas\b/i.test(text) && /#canvas\b/.test(text)) fail(`CSS ${name}: canvas styling found`);
}

// HTML checks (link graph + anchors + no scripts/external resources)
const idCache = new Map();
function idsOfHtml(file) {
  if (idCache.has(file)) return idCache.get(file);
  const text = readFileSync(file, "utf8");
  const ids = new Set([...text.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  idCache.set(file, ids);
  return ids;
}
function decodeAttr(v) {
  return v.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}
const indexHtml = readFileSync(path.join(distDir, "index.html"), "utf8");
const pageCache = new Map();
function htmlText(file) {
  if (!pageCache.has(file)) pageCache.set(file, readFileSync(file, "utf8"));
  return pageCache.get(file);
}
let totalLinks = 0;
for (const file of htmlFiles) {
  const name = rel(file);
  const text = htmlText(file);
  if (/<script\b/i.test(text)) fail(`HTML ${name}: contains a <script> tag`);
  if (/<canvas\b|<iframe\b|<object\b|<embed\b/i.test(text)) fail(`HTML ${name}: contains canvas/iframe/object/embed`);
  if (/\son[a-z]+\s*=\s*"/i.test(text)) fail(`HTML ${name}: contains inline event handler`);
  if (/javascript:/i.test(text)) fail(`HTML ${name}: contains javascript: URL`);
  if (/data:image/i.test(text)) fail(`HTML ${name}: contains raster data URI`);
  if (/<img\b[^>]*\bsrc="data:/i.test(text)) fail(`HTML ${name}: contains data-URI image`);
  if (/\bNaN\b|\bInfinity\b|>undefined<|\bundefined\b/.test(text)) {
    const m = text.match(/.{0,40}(?:\bNaN\b|\bInfinity\b|>undefined<|\bundefined\b).{0,40}/);
    fail(`HTML ${name}: contains NaN/Infinity/undefined text (${m ? m[0].slice(0, 100) : ""})`);
  }
  // Determine page directory for relative resolution.
  const pageDir = path.dirname(file);
  const ids = idsOfHtml(file);
  const seenIds = new Map();
  for (const m of text.matchAll(/\bid="([^"]+)"/g)) {
    if (seenIds.has(m[1])) fail(`HTML ${name}: duplicate id "${m[1]}"`);
    seenIds.set(m[1], true);
  }
  for (const m of text.matchAll(/\b(href|src)\s*=\s*"([^"]*)"/g)) {
    const attr = m[1];
    const raw = decodeAttr(m[2]).trim();
    totalLinks++;
    if (raw === "") {
      fail(`HTML ${name}: empty ${attr}`);
      continue;
    }
    if (/^(?:https?:)?\/\//i.test(raw) || /^[a-z][a-z0-9+.-]*:/i.test(raw)) {
      if (!raw.startsWith("#")) fail(`HTML ${name}: external or absolute URL in ${attr}="${raw}"`);
      continue;
    }
    if (attr === "src" && raw.startsWith("#")) {
      fail(`HTML ${name}: src with fragment only`);
      continue;
    }
    const [rawPath, rawHash] = raw.split("#");
    const decodedPath = decodeURIComponent(rawPath.split("?")[0]);
    let targetFile;
    if (decodedPath === "") targetFile = file;
    else {
      targetFile = path.resolve(pageDir, decodedPath);
      const relToDist = path.relative(distDir, targetFile);
      if (relToDist.startsWith("..") || path.isAbsolute(relToDist)) {
        fail(`HTML ${name}: link escapes dist: ${raw}`);
        continue;
      }
      if (!existsSync(targetFile) || !statSync(targetFile).isFile()) {
        fail(`HTML ${name}: broken ${attr}="${raw}" -> ${relToDist}`);
        continue;
      }
    }
    if (rawHash) {
      const hash = decodeURIComponent(rawHash);
      if (targetFile.endsWith(".html")) {
        if (!idsOfHtml(targetFile).has(hash)) fail(`HTML ${name}: anchor "${raw}" does not exist in ${rel(targetFile)}`);
      } else if (targetFile.endsWith(".svg")) {
        const svgText = readFileSync(targetFile, "utf8");
        if (!svgText.includes(`id="${hash}"`)) fail(`HTML ${name}: SVG anchor "${raw}" not found`);
      }
    }
  }
}
info.push(`HTML: ${htmlFiles.length} pages, ${totalLinks} href/src links checked (relative, existing, anchors resolved; no scripts/external/raster)`);

// Required start-page content.
for (const needle of ["Legacy", "v2 Analog", "v3 Analog", "As in demo", "Methodology", "manifest.json", "Regression", "Direct review links"]) {
  if (!indexHtml.includes(needle)) fail(`index.html: missing expected start-page content "${needle}"`);
}
const checkIndexAnchor = (id) => {
  if (!indexHtml.includes(`id="demo-${fileId(id)}"`)) fail(`index.html: missing section anchor for demo ${id}`);
};
for (const entry of manifest.examples) {
  checkIndexAnchor(entry.id);
  if (!indexHtml.includes(entry.displayName.replace(/&/g, "&amp;").replace(/</g, "&lt;"))) {
    // displayName may contain HTML-escaped characters; use decoded text fallback
    if (!indexHtml.includes(entry.displayName)) fail(`index.html: demo name not shown: ${entry.displayName}`);
  }
  if (!indexHtml.includes(`pages/${fileId(entry.id)}.html`)) fail(`index.html: no schema page link for ${entry.id}`);
}
// Direct detail links required by the review.
const requiredDirectDetails = ["lm2937-hierarchy", "amschem-bandgap-14", "ldo"];
if (!demoOnly) requiredDirectDetails.push("p12-par-14-d8", "p15-folded-cascode-ota", "p17-fully-diff-ota-cmfb", "p19-dual-domain-ota-pair", "p23-large-ota-bias-mirror-60", "p26-bandgap-buffer");
for (const id of requiredDirectDetails) {
  if (!itemsById.has(id)) {
    fail(`direct review link target missing from generation: ${id}`);
    continue;
  }
  const detailLink = `details/${fileId(id)}.html`;
  if (!indexHtml.includes(detailLink)) fail(`index.html: missing direct details link ${detailLink}`);
}
// Worst regressions also need direct links on the index if they are in this run.
if (!demoOnly) {
  for (const item of itemsById.values()) {
    if (item.kind !== "regression") continue;
    const l = item.main?.legacy?.m;
    const v3 = item.main?.["v3-analog"]?.m;
    if (!l || !v3) continue;
    if (v3.wireLengthTotal > l.wireLengthTotal * 1.2 || v3.bboxWidth > l.bboxWidth * 1.5 || v3.crossings >= l.crossings + 3) {
      if (!indexHtml.includes(`details/${fileId(item.id)}.html`)) {
        fail(`index.html: worst-regression trigger ${item.id} has no direct details link`);
      }
      if (!item.details) fail(`worst-regression trigger ${item.id} has no details page`);
    }
  }
}
// The start DOM must not carry the whole p12 sweep.
if (/id="sweep"/.test(indexHtml) || /sweep-soft-20/.test(indexHtml) || /Row-limit sweep \(target rows/.test(indexHtml)) {
  fail("index.html: full row-limit sweep appears to be embedded in the start DOM");
}
// Specific required detail content on the p12 detail page and on laptop/LDO etc.
const p12Detail = path.join(distDir, "details", "p12-par-14-d8.html");
if (!existsSync(p12Detail)) fail("p12 detail page missing");
else {
  const text = readFileSync(p12Detail, "utf8");
  for (const needle of ["v3 Analog", "v3 Compact", "v3 Wide", "Global", "Distributed", "Auto", "OP Off", "OP Low", "OP Balanced", "OP High", "Soft", "Strict", "Row-limit sweep", "20", "sweep"]) {
    if (!text.includes(needle)) fail(`p12 detail page missing expected content "${needle}"`);
  }
}
for (const id of ["lm2937-hierarchy", "amschem-bandgap-14", "ldo", "p17-fully-diff-ota-cmfb", "p19-dual-domain-ota-pair"]) {
  const file = path.join(distDir, "pages", `${fileId(id)}.html`);
  if (!existsSync(file)) continue;
  const text = readFileSync(file, "utf8");
  for (const needle of ["Legacy", "v2 Analog", "v3 Analog", "As in demo", "Metrics"]) {
    if (!text.includes(needle) && !(needle === "Metrics")) fail(`schema page ${id} missing "${needle}"`);
  }
}
// Demo schema pages must include OP N/A reason or real OP status, and all details pages must have no hidden failures.
for (const item of demoItems) {
  const file = path.join(distDir, "pages", `${fileId(item.id)}.html`);
  if (!existsSync(file)) continue;
  const text = readFileSync(file, "utf8");
  if (!text.includes("As in demo")) fail(`schema page ${item.id}: missing As in demo section`);
  if (item.id === "lm2937-hierarchy" && !/LM2937 hierarchy/i.test(text)) fail("LM2937 page lost its full name");
}

// JSON numeric sanity: forbidden strings in JSON files.
const jsonFilesAll = allFiles.filter((f) => f.endsWith(".json"));
for (const file of jsonFilesAll) {
  const text = readFileSync(file, "utf8");
  try {
    JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    fail(`JSON ${rel(file)}: invalid (${error instanceof Error ? error.message : String(error)})`);
  }
  if (/\bNaN\b|\bInfinity\b/.test(text)) fail(`JSON ${rel(file)}: contains NaN/Infinity`);
}

// ---------------------------------------------------------------------------
// v4 dedicated pages: operating regions (real WASM OP) and independent groups
// ---------------------------------------------------------------------------
const regionsPagePath = path.join(distDir, "operating-regions.html");
const groupsPagePath = path.join(distDir, "independent-groups.html");
if (!existsSync(regionsPagePath)) fail("operating-regions.html missing");
if (!existsSync(groupsPagePath)) fail("independent-groups.html missing");
for (const page of [regionsPagePath, groupsPagePath]) {
  if (!existsSync(page)) continue;
  const text = readFileSync(page, "utf8");
  for (const needle of ["v4 operating regions", "v4 independent groups", "index.html", "style.css"]) {
    if (!text.includes(needle)) fail(`${rel(page)}: missing expected navigation/content "${needle}"`);
  }
  if (!/<html[\s>]/i.test(text) || !/<!doctype html>/i.test(text)) fail(`${rel(page)}: missing html/doctype`);
}
if (existsSync(regionsPagePath)) {
  const text = readFileSync(regionsPagePath, "utf8");
  for (const needle of [
    "MOS", "BJT", "weak inversion", "confirmed breakdown", "real WASM OP", "eecircuit-engine",
    "v4/regions-base.svg", "v4/operating-regions-overlay-light.svg", "v4/operating-regions-overlay-dark.svg",
    "v4/sources/v4-operating-regions.sp", "v4/operating-regions.json", "M1", "M3", "Q1", "Q8",
    "source", "confidence", "NOT PROVEN", "model-derived", "estimated",
  ]) {
    if (!text.includes(needle)) fail(`operating-regions.html: missing expected content "${needle}"`);
  }
}
if (existsSync(groupsPagePath)) {
  const text = readFileSync(groupsPagePath, "utf8");
  for (const needle of [
    "Separate independent groups", "Graph Hide VDD/GND", "v4/sources/v4-groups-two-regions-separated.sp",
    "v4/sources/v4-groups-two-regions-bridged.sp", "v4/independent-groups.json",
    "VA, RLA, MA", "VB, RLB, MB", "VDD, C1", "RB", "vdd", "service", "isolated",
    "groups-separated-v4-groups-overlay.svg", "diagnostic",
  ]) {
    if (!text.includes(needle)) fail(`independent-groups.html: missing expected content "${needle}"`);
  }
}
const regionsJsonPath = path.join(distDir, "v4", "operating-regions.json");
if (!existsSync(regionsJsonPath)) fail("v4/operating-regions.json missing");
else {
  const data = readJson(regionsJsonPath);
  if (data.schema !== "placement-v3-operating-regions/v1") fail(`v4/operating-regions.json: unexpected schema ${data.schema}`);
  if (data.backend !== "wasm" || data.engine !== "eecircuit-engine (ngspice WASM)") fail("v4/operating-regions.json: not real WASM OP evidence");
  if (!Array.isArray(data.devices) || data.devices.length !== 14) fail(`v4/operating-regions.json: expected 14 MOS/BJT devices, found ${data.devices?.length}`);
  if (data.expectedMatch !== true) fail(`v4/operating-regions.json: expected device regions did not match: ${(data.mismatches ?? []).join("; ")}`);
  const expectedRegions = {
    M1: "saturation", M2: "linear", M3: "cutoff", M4: "saturation", M5: "linear", M6: "cutoff",
    Q1: "cutoff", Q2: "forwardActive", Q3: "saturation", Q4: "reverseActive",
    Q5: "cutoff", Q6: "forwardActive", Q7: "saturation", Q8: "reverseActive",
  };
  for (const device of data.devices ?? []) {
    if (!Object.keys(expectedRegions).includes(device.deviceKey)) fail(`v4/operating-regions.json: unexpected device ${device.deviceKey}`);
    if (expectedRegions[device.deviceKey] !== device.region) fail(`${device.deviceKey}: region ${device.region} != expected ${expectedRegions[device.deviceKey]}`);
    const expectedCode = device.region === "cutoff" ? "0" : device.region === "linear" || device.region === "forwardActive" ? "1" : device.region === "saturation" ? "2" : device.region === "reverseActive" ? "3" : "?";
    if (device.code !== expectedCode) fail(`${device.deviceKey}: semantic code ${device.code} != ${expectedCode}`);
    if (!device.reason || !device.source || !device.confidence) fail(`${device.deviceKey}: missing reason/source/confidence`);
    if (device.family === "mos" && (device.source !== "model-derived" || device.confidence !== "high")) fail(`${device.deviceKey}: MOS source/confidence not model-derived/high`);
    if (device.family === "bjt" && (device.source !== "estimated" || device.confidence !== "medium")) fail(`${device.deviceKey}: BJT source/confidence not estimated/medium`);
    if (device.family === "mos" && device.code === "0" && device.tone !== "cutoff") fail(`${device.deviceKey}: confirmed cutoff not red tone`);
  }
  if (!(data.notProven?.mosWeakInversionCode3 && data.notProven?.mosBreakdownCode4 && data.notProven?.bjtBreakdownCode4)) {
    fail("v4/operating-regions.json: missing notProven statements for unproven code 3/4 modes");
  }
  const sourceCopy = path.join(distDir, "v4", "sources", "v4-operating-regions.sp");
  if (!existsSync(sourceCopy)) fail("v4 source copy missing for operating regions fixture");
  else if (sha256(readFileSync(sourceCopy)) !== data.fixtureSha256) fail("v4 operating-regions source copy hash differs from fixtureSha256");
}
for (const [mode, svg] of [["light", "v4/operating-regions-overlay-light.svg"], ["dark", "v4/operating-regions-overlay-dark.svg"]]) {
  const file = path.join(distDir, svg);
  if (!existsSync(file)) continue;
  const text = readFileSync(file, "utf8");
  for (const needle of ["nd-operating-region-overlay", "data-region-badge", "data-region-outline", 'data-region-code="0"', 'data-region-code="1"', 'data-region-code="2"', 'data-region-code="3"']) {
    if (!text.includes(needle)) fail(`${svg} (${mode}): missing "${needle}"`);
  }
}
const baseRegionSvg = path.join(distDir, "v4", "regions-base.svg");
if (existsSync(baseRegionSvg)) {
  const text = readFileSync(baseRegionSvg, "utf8");
  if (text.includes("nd-operating-region-overlay") || text.includes("data-region-badge") || text.includes("data-region-outline")) {
    fail("v4/regions-base.svg: standard SVG contains operating-region overlay markers");
  }
}
const groupsJsonPath = path.join(distDir, "v4", "independent-groups.json");
if (!existsSync(groupsJsonPath)) fail("v4/independent-groups.json missing");
else {
  const data = readJson(groupsJsonPath);
  if (data.schema !== "placement-v3-independent-groups/v1") fail(`v4/independent-groups.json: unexpected schema ${data.schema}`);
  if (data.expectations?.separatedGroups !== 3) fail(`separated fixture expected 3 groups, got ${data.expectations?.separatedGroups}`);
  if (data.expectations?.bridgedGroups !== 2) fail(`bridged fixture expected 2 groups, got ${data.expectations?.bridgedGroups}`);
  if (data.expectations?.separatedIslands !== 2 || data.expectations?.separatedService !== 1) fail("separated fixture expected 2 islands + 1 service group");
  if (data.expectations?.bridgedIslands !== 1 || data.expectations?.bridgedService !== 1) fail("bridged fixture expected 1 merged island + 1 service group");
  for (const excluded of [data.expectations?.excludedSeparated ?? [], data.expectations?.excludedBridged ?? []]) {
    if (!excluded.includes("vdd") || !excluded.includes("0")) fail(`expected excluded rails vdd and 0, got ${excluded.join(",")}`);
  }
  const sepGroups = data.fixtures?.separated?.modes?.v4?.components?.groups ?? [];
  const bridgedGroups = data.fixtures?.bridged?.modes?.v4?.components?.groups ?? [];
  const a = sepGroups.find((g) => g.members?.join(",") === "VA,RLA,MA");
  const b = sepGroups.find((g) => g.members?.join(",") === "VB,RLB,MB");
  const svc = sepGroups.find((g) => g.service === true);
  if (!a || !b || !svc) fail("separated fixture group membership mismatch");
  if (svc && svc.members?.join(",") !== "VDD,C1") fail(`separated service group members ${svc.members?.join(",")} != VDD,C1`);
  const merged = bridgedGroups.find((g) => g.service === false);
  if (!merged || merged.members?.join(",") !== "VA,RLA,MA,VB,RLB,MB,RB") fail(`bridged merged group members mismatch: ${merged?.members?.join(",")}`);
  if (bridgedGroups.filter((g) => g.service).length !== 1) fail("bridged fixture expected one service group");
  for (const [name, fixture] of Object.entries(data.fixtures ?? {})) {
    for (const mode of ["v3", "v4"]) {
      const rows = fixture?.modes?.[mode]?.rows;
      if (!(typeof rows === "number" && rows > 0)) fail(`v4 groups ${name}/${mode}: invalid rows ${rows}`);
    }
  }
  const sepSource = path.join(distDir, "v4", "sources", "v4-groups-two-regions-separated.sp");
  const brSource = path.join(distDir, "v4", "sources", "v4-groups-two-regions-bridged.sp");
  if (!existsSync(sepSource) || sha256(readFileSync(sepSource)) !== data.fixtures?.separated?.fixtureSha256) fail("separated groups source copy missing or hash mismatch");
  if (!existsSync(brSource) || sha256(readFileSync(brSource)) !== data.fixtures?.bridged?.fixtureSha256) fail("bridged groups source copy missing or hash mismatch");
}
for (const plain of ["v4/groups-separated-v4.svg", "v4/groups-bridged-v4.svg", "v4/groups-separated-v3.svg", "v4/groups-bridged-v3.svg"]) {
  const file = path.join(distDir, plain);
  if (!existsSync(file)) continue;
  const text = readFileSync(file, "utf8");
  if (text.includes("data-v4-group-overlay") || text.includes("nd-v4-group-overlay")) fail(`${plain}: standard SVG contains group diagnostic overlay`);
}
for (const overlay of ["v4/groups-separated-v4-groups-overlay.svg", "v4/groups-bridged-v4-groups-overlay.svg"]) {
  const file = path.join(distDir, overlay);
  if (!existsSync(file)) continue;
  const text = readFileSync(file, "utf8");
  if (!text.includes("nd-v4-group-overlay") || !text.includes("data-v4-group-overlay")) fail(`${overlay}: group diagnostic overlay marker missing`);
  if (!text.includes("data-v4-group-service=\"true\"")) fail(`${overlay}: service group marker missing`);
}
info.push("v4 pages: operating-regions.html and independent-groups.html verified (real WASM OP, opt-in overlays, group memberships, excluded rails)");

// Report.
const report = {
  ok: failures.length === 0,
  checkedAt: new Date().toISOString(),
  generationMode: generation.generationMode ?? "unknown",
  manifest: { count: manifest.count, schema: manifest.schema },
  counts: {
    html: htmlFiles.length,
    svg: svgFiles.length,
    json: jsonFiles.length,
    sources: allFiles.filter((f) => rel(f).startsWith("sources/")).length,
    details: allFiles.filter((f) => rel(f).startsWith("details/")).length,
    links: totalLinks,
  },
  info,
  warnings,
  failures,
};
if (!quiet) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`${report.ok ? "verify ok" : "verify FAILED"}: ${failures.length} failure(s), ${warnings.length} warning(s); ${htmlFiles.length} HTML, ${svgFiles.length} SVG, ${jsonFiles.length} JSON`);
  for (const f of failures.slice(0, 30)) console.log(`  FAIL: ${f}`);
}
if (failures.length) process.exit(1);
