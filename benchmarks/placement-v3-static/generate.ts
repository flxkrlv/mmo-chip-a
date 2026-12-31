/**
 * Static HTML/CSS/SVG gallery generator for placement v3 (Gate B) and the
 * public demo set from Gate A.
 *
 * Usage (from repository root):
 *   npx tsx benchmarks/placement-v3-static/generate.ts            # full gallery
 *   npx tsx benchmarks/placement-v3-static/generate.ts --demo-only
 *
 * The generator never modifies inputs. Heavy output goes to
 * benchmarks/placement-v3-static/dist/ (gitignored, outside git).
 * ngspice / eecircuit-engine is imported lazily only when an item has a real
 * model deck for the OP detail section; OP Off never depends on it.
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  DEMO_EXAMPLES,
  buildCellScenes,
  buildScene,
  layoutCircuit,
  loadCircuit,
  renderSchematicSvg,
  type CircuitModel,
  type LayoutOptions,
  type SchematicScene,
} from "netlistdraw";
import {
  computeBenchmarkMetrics,
  countLabelOverlaps,
  countLabelWireOverlaps,
  electricalEquivalenceViolations,
} from "../../frontend/src/lib/simulation/operatingPoint/layoutBenchmark";
import {
  geometryFingerprint,
  graphSceneCheck,
  wireBreakdown,
} from "../supply-layout-v2/independent";
import {
  AS_IN_DEMO_ID,
  AS_IN_DEMO_LABEL,
  AS_IN_DEMO_LAYOUT,
  MAIN_MODE_SPECS,
  OP_DETAIL_SPECS,
  RAIL_DETAIL_SPECS,
  RENDER_OPTIONS,
  SHAPE_DETAIL_SPECS,
} from "./modes";
import {
  STYLE_CSS,
  renderDetailPage,
  renderIndex,
  renderMethodologyPage,
  renderRegressionPage,
  renderSchemaPage,
  renderWidePage,
} from "./html";
import { generateV4Gallery } from "./galleryV4";
import {
  detailHref,
  fileId,
  sourceFileName,
  svgHref,
  svgWritePath,
  wideHref,
} from "./naming";
import {
  distDir,
  here,
  manifestPath,
  readJson,
  repoInfo,
  repoRoot,
  requireDependencies,
} from "./paths";
import type {
  CellResult,
  DetailResult,
  ItemData,
  ModeMetrics,
  ModeResult,
  StaticReportMeta,
} from "./types";

const round2 = (value: number) => Math.round(value * 100) / 100;

function sha256(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

interface ManifestEntry {
  id: string;
  displayName: string;
  order: number;
  source: string;
  inline: boolean;
  sha256: string;
  bytes: number;
  format: string;
  top: string;
  subckt: string;
  hierarchy: { mode: string; blocks: number; blockModules: string[]; flattened: boolean };
  components: number;
  devices: number;
  nets: number;
  ports: number;
  provenance: string;
  license: string;
}

interface LoadedItem {
  item: ItemData;
  text: string;
  bytes: Buffer;
  circuit: CircuitModel;
  originalPath?: string;
}

function describeOptions(o: LayoutOptions): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const keys: Array<keyof LayoutOptions> = [
    "engine",
    "rails",
    "layoutShape",
    "placementVersion",
    "strategy",
    "direction",
    "compaction",
    "nodeNode",
    "betweenLayers",
    "edgeEdge",
    "edgeNode",
    "favorStraightEdges",
    "hideStandardMosBulk",
  ];
  for (const k of keys) {
    if (o[k] !== undefined) out[k as string] = o[k];
  }
  if (o.verticalPlacement) out.verticalPlacement = { ...o.verticalPlacement };
  if (o.electricalHints) {
    out.electricalHints = {
      influence: o.electricalHints.influence,
      referenceVoltage: o.electricalHints.referenceVoltage,
      supplyVoltage: o.electricalHints.supplyVoltage,
      available: true,
    };
  }
  if (o.lockedPositions) out.lockedPositions = Object.fromEntries(Object.entries(o.lockedPositions).map(([k, v]) => [k, { x: round2(v.x), y: round2(v.y) }]));
  if (o.excludeKeys) out.excludeKeys = [...o.excludeKeys];
  return out;
}

function collectRailNetIds(scene: SchematicScene): Set<number> {
  const set = new Set<number>();
  const search = (scene.layout.diagnostics as any)?.search;
  if (Array.isArray(search?.supplyRails)) {
    for (const rail of search.supplyRails) {
      const id = Number(rail?.netId);
      if (Number.isFinite(id)) set.add(id);
    }
  }
  const power = scene.circuit?.power;
  if (power) {
    for (const [id, name] of scene.namedNets) {
      if (name === power.vdd || name === power.gnd) set.add(id);
    }
  }
  for (const [id, name] of scene.namedNets) {
    if (/^(?:[ad]?v(?:dd|cc|ss|ee)|[ad]?gnd|vpp|vbb|agnd|dgnd)$/i.test(name.trim())) set.add(id);
  }
  return set;
}

function countExplicitMosBulkLeads(scene: SchematicScene): number {
  let count = 0;
  for (const node of scene.nodes) {
    if (node.kind !== "device" || node.device?.kind !== "mos") continue;
    const pins = node.template?.pins?.length ?? 0;
    const hasBulkTerminal = node.device.terminals.some((t) => String(t.name).toUpperCase() === "B" || String(t.name).toUpperCase() === "BODY");
    if (pins >= 4 || (hasBulkTerminal && pins >= 4)) count += 1;
  }
  return count;
}

function buildMetrics(scene: SchematicScene, elapsedMs: number): { metrics: ModeMetrics; connectivityErrors: string[] } {
  const bm = computeBenchmarkMetrics(scene);
  const wb = wireBreakdown(scene, collectRailNetIds(scene));
  const d: any = scene.layout.diagnostics ?? {};
  return {
    metrics: {
      wireLengthTotal: wb.totalLength,
      wireLengthSignal: wb.signalLength,
      railBusLength: wb.railBusLength,
      railLeadLength: wb.railLeadLength,
      railTotalLength: wb.railTotalLength,
      crossings: bm.wireCrossings,
      bends: bm.wireBends,
      bboxWidth: bm.bboxWidth,
      bboxHeight: bm.bboxHeight,
      aspectRatio: bm.aspectRatio,
      rows: d.actualRows ?? bm.placementRows ?? 0,
      symbolOverlaps: bm.symbolOverlaps,
      wireIntrusions: bm.wireIntrusions,
      foreignContacts: bm.foreignContacts,
      connectivityViolations: bm.connectivityViolations,
      labelOverlaps: countLabelOverlaps(scene),
      labelWireOverlaps: countLabelWireOverlaps(scene),
      semanticGroups: bm.semanticGroups,
      semanticGroupsPreserved: bm.semanticGroupsPreserved,
      explicitMosBulkLeads: countExplicitMosBulkLeads(scene),
      deviceCount: scene.devices.length,
      blockCount: scene.blocks.length,
      placementMs: round2(
        typeof d.search?.timings?.candidatesMs === "number"
          ? (d.search.timings.analysisMs ?? 0) + d.search.timings.candidatesMs
          : typeof d.placementMs === "number" ? d.placementMs : 0,
      ),
      routingMs: round2(
        typeof d.search?.timings?.routingMs === "number"
          ? d.search.timings.routingMs
          : typeof d.routingMs === "number" ? d.routingMs : 0,
      ),
      totalMs: round2(elapsedMs),
    },
    connectivityErrors: bm.connectivityErrors,
  };
}

function cleanJsonNumber(value: unknown): unknown {
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (Array.isArray(value)) return value.map(cleanJsonNumber);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) out[k] = cleanJsonNumber(v);
    }
    return out;
  }
  return value;
}

function sanitizeDiagnostics(layout: { diagnostics?: unknown }): Record<string, unknown> | null {
  const d: any = layout.diagnostics;
  if (!d) return null;
  const searchIn = d.search;
  let search: Record<string, unknown> | undefined;
  if (searchIn) {
    const candidatesIn: any[] = Array.isArray(searchIn.candidates) ? searchIn.candidates : [];
    search = {
      shape: searchIn.shape,
      requestedShape: searchIn.requestedShape,
      backendRequested: searchIn.backendRequested,
      backendSelected: searchIn.backendSelected,
      backendFallbackReason: searchIn.backendFallbackReason,
      naturalHeight: searchIn.naturalHeight,
      baselineRows: searchIn.baselineRows,
      selectedHeight: searchIn.selectedHeight,
      logicalRows: searchIn.logicalRows,
      candidateCount: searchIn.candidateCount,
      routedFinalists: searchIn.routedFinalists,
      selectedCandidate: searchIn.selectedCandidate,
      dominanceFiltered: searchIn.dominanceFiltered,
      request: searchIn.request,
      cost: searchIn.cost,
      strictFailureKind: searchIn.strictFailureKind,
      strictFailureReason: searchIn.strictFailureReason,
      targetRowsSearched: searchIn.targetRowsSearched,
      distinctGeometries: searchIn.distinctGeometries,
      searchedAboveNatural: searchIn.searchedAboveNatural,
      timings: searchIn.timings,
      railModeEffective: searchIn.railModeEffective,
      railReasons: searchIn.railReasons,
      supplyRails: Array.isArray(searchIn.supplyRails) ? searchIn.supplyRails.slice(0, 24) : undefined,
      softGuard: searchIn.softGuard ? (Array.isArray(searchIn.softGuard) ? searchIn.softGuard.slice(0, 40) : searchIn.softGuard) : undefined,
      refinement: searchIn.refinement,
      candidates: candidatesIn.slice(0, 80).map((c: any) => ({
        id: c.id,
        targetRows: c.targetRows,
        actualRows: c.actualRows,
        width: c.width,
        height: c.height,
        accepted: c.accepted,
        routed: c.routed,
        reason: c.reason,
        rejectedReason: c.rejectedReason,
        geometrySignature: c.geometrySignature,
        cost: c.cost,
      })),
      candidatesTotal: candidatesIn.length,
    };
  }
  const payload = {
    strategy: d.strategy,
    operatingPoint: d.operatingPoint,
    backend: d.backend,
    mappedNets: d.mappedNets,
    totalNets: d.totalNets,
    usableHints: d.usableHints,
    ignoredHints: d.ignoredHints,
    influence: d.influence,
    requestedRows: d.requestedRows,
    actualRows: d.actualRows,
    rowLimitMode: d.rowLimitMode,
    rowLimitSatisfied: d.rowLimitSatisfied,
    rowLimitApplied: d.rowLimitApplied,
    rowViolations: d.rowViolations,
    opOrientations: d.opOrientations,
    opOrderingRelations: d.opOrderingRelations,
    semanticGroups: d.semanticGroups,
    semanticGroupsPreserved: d.semanticGroupsPreserved,
    layoutShape: d.layoutShape,
    placementVersion: d.placementVersion,
    strictFailure: d.strictFailure,
    strictFailureKind: searchIn?.strictFailureKind,
    strictFailureReason: searchIn?.strictFailureReason,
    fallbackReason: d.fallbackReason ?? searchIn?.backendFallbackReason,
    warnings: Array.isArray(d.warnings) ? d.warnings.slice(0, 30) : undefined,
    confidenceWarnings: Array.isArray(d.confidenceWarnings) ? d.confidenceWarnings.slice(0, 30) : undefined,
    search,
  };
  return cleanJsonNumber(payload) as Record<string, unknown>;
}

interface RunModeArgs {
  item: ItemData;
  circuit: CircuitModel;
  modeId: string;
  label: string;
  options: LayoutOptions;
  writeSvg: boolean;
  baselineScene?: SchematicScene;
}

interface RunModeResult {
  result: ModeResult;
  scene?: SchematicScene;
}

async function runMode(args: RunModeArgs): Promise<RunModeResult> {
  const { item, circuit, modeId, label, options, writeSvg, baselineScene } = args;
  const started = performance.now();
  const base: ModeResult = {
    id: modeId,
    label,
    status: "ok",
    options: describeOptions(options),
  };
  try {
    const layout = await layoutCircuit(circuit, options);
    const scene = buildScene(circuit, layout, { title: circuit.moduleName });
    const elapsed = performance.now() - started;
    const d: any = layout.diagnostics ?? {};
    const { metrics, connectivityErrors } = buildMetrics(scene, elapsed);
    const graphCheck = graphSceneCheck(circuit, scene);
    const graphViolations = graphCheck.violations;
    const electricalViolations = baselineScene ? electricalEquivalenceViolations(baselineScene, scene) : [];
    const sourceErrors = circuit.diagnostics.filter((diag) => diag.severity === "error").map((diag) => diag.message);
    const strictFailure = !!d.strictFailure;
    const strictFailureKind: string | undefined =
      d.search?.strictFailureKind ??
      (strictFailure
        ? String(d.search?.strictFailureReason ?? "").startsWith("proven-conflict")
          ? "proven-conflict"
          : String(d.search?.strictFailureReason ?? "").startsWith("missing-locked-coords")
            ? "missing-locked-coords"
            : String(d.search?.strictFailureReason ?? "").startsWith("unsupported-backend")
              ? "unsupported-backend"
              : "search-exhausted"
        : undefined);
    const strictFailureReason: string | undefined = d.search?.strictFailureReason;
    const backend: string | undefined = d.backend ?? layout.engine;
    const placementVersion: string | undefined = d.placementVersion ?? (d.layoutShape ? undefined : "legacy");
    const fallbackReason: string | undefined = d.fallbackReason ?? d.search?.backendFallbackReason ?? (d.placementVersion === "v1" ? d.search?.backendFallbackReason ?? "legacy fallback" : undefined);
    const diagnostics = sanitizeDiagnostics(layout);

    if (strictFailure) {
      return {
        result: {
          ...base,
          status: "strict-failed",
          reason: strictFailureReason ?? "Strict row limit failed",
          strictFailure: true,
          strictFailureKind,
          strictFailureReason,
          diagnostics,
          backend,
          placementVersion,
          fallbackReason,
          actualRows: d.actualRows,
          selectedRows: d.search?.selectedHeight,
          checks: {
            graphViolations,
            electricalEquivalenceViolations: electricalViolations,
            connectivityErrors,
            sourceErrors,
          },
          generationMs: round2(performance.now() - started),
        },
        scene,
      };
    }

    let svgPath: string | undefined;
    let svgWidth: number | undefined;
    let svgHeight: number | undefined;
    if (writeSvg) {
      const rendered = renderSchematicSvg(scene, { ...RENDER_OPTIONS, title: `${item.displayName} — ${label}` });
      svgPath = svgWritePath(item.id, modeId);
      const outFile = path.join(distDir, svgPath);
      mkdirSync(path.dirname(outFile), { recursive: true });
      writeFileSync(outFile, rendered.svg, "utf8");
      svgWidth = round2(rendered.width);
      svgHeight = round2(rendered.height);
    }

    return {
      result: {
        ...base,
        status: "ok",
        m: metrics,
        diagnostics,
        checks: {
          graphViolations,
          electricalEquivalenceViolations: electricalViolations,
          connectivityErrors,
          sourceErrors,
        },
        backend,
        placementVersion,
        fingerprint: geometryFingerprint(scene),
        fallbackReason: fallbackReason && d.placementVersion === "v1" ? fallbackReason : undefined,
        actualRows: d.actualRows ?? metrics.rows,
        selectedRows: d.search?.selectedHeight,
        svgPath,
        svgWidth,
        svgHeight,
        generationMs: round2(performance.now() - started),
      },
      scene,
    };
  } catch (error) {
    return {
      result: {
        ...base,
        status: "error",
        error: error instanceof Error ? error.message : String(error),
        generationMs: round2(performance.now() - started),
      },
    };
  }
}

function applyBaselineChecks(modes: Record<string, ModeResult>, scenes: Record<string, SchematicScene | undefined>, baselineScene: SchematicScene | undefined): void {
  if (!baselineScene) return;
  for (const [id, result] of Object.entries(modes)) {
    if (result.status !== "ok") continue;
    const scene = scenes[id];
    if (!scene || !result.checks) continue;
    result.checks.electricalEquivalenceViolations = electricalEquivalenceViolations(baselineScene, scene);
  }
}

function loadDemoItems(): LoadedItem[] {
  requireDependencies();
  const manifest = readJson<{ schema: string; count: number; examples: ManifestEntry[] }>(manifestPath);
  const ndRoot = requireDependencies().netlistdrawRoot;
  if (DEMO_EXAMPLES.length !== manifest.examples.length) {
    throw new Error(`Demo registry has ${DEMO_EXAMPLES.length} demos but manifest.json has ${manifest.examples.length}. Run \`npm run benchmark:v3:manifest\` to refresh the manifest.`);
  }
  const items: LoadedItem[] = [];
  for (const entry of manifest.examples) {
    const demo = DEMO_EXAMPLES.find((d) => d.id === entry.id);
    if (!demo) throw new Error(`Manifest demo ${entry.id} is missing from the shared demo registry.`);
    if (demo.displayName !== entry.displayName || demo.order !== entry.order) {
      throw new Error(`Manifest metadata mismatch for ${entry.id} (${demo.displayName} vs ${entry.displayName}). Re-run the manifest generator.`);
    }
    let bytes: Buffer;
    let originalPath: string | undefined;
    if (demo.inlineSource !== undefined) {
      bytes = Buffer.from(demo.inlineSource, "utf8");
    } else {
      originalPath = path.join(ndRoot, demo.source);
      if (!existsSync(originalPath)) throw new Error(`Demo source missing: ${originalPath}`);
      bytes = readFileSync(originalPath);
    }
    const actualSha = sha256(bytes);
    if (actualSha !== entry.sha256) {
      throw new Error(`Input bytes changed for ${entry.id}: expected ${entry.sha256}, got ${actualSha}. Public inputs must not change; re-run manifest only if the result is intentional.`);
    }
    const text = bytes.toString("utf8");
    const circuit = loadCircuit(text);
    const sourceFile = demo.inlineSource !== undefined
      ? `${entry.id}.${entry.format === "spectre" ? "scs" : "sp"}`
      : demo.source;
    const item: ItemData = {
      id: entry.id,
      kind: "demo",
      displayName: entry.displayName,
      order: entry.order,
      suite: "demo",
      category: demo.format === "spectre" ? "AMSchem Spectre demo" : demo.origin === "builtin" ? "Built-in SPICE demo" : "SPICE demo",
      description: demo.provenance,
      sourceLabel: entry.source,
      sourceFile,
      format: entry.format,
      sha256: entry.sha256,
      components: entry.components,
      blocks: entry.hierarchy.blocks,
      nets: entry.nets,
      ports: entry.ports,
      provenance: entry.provenance,
      license: entry.license,
      main: {},
    };
    items.push({ item, text, bytes, circuit, originalPath });
  }
  return items;
}

function loadRegressionItems(): { historical: LoadedItem[]; fixtures: LoadedItem[] } {
  const fixturesRoot = path.join(repoRoot, "benchmarks", "supply-layout-v2");
  const fixturesDoc = readJson<{ circuits: any[]; holdout?: string[]; suite?: string }>(path.join(fixturesRoot, "fixtures.json"));
  const fixtures: LoadedItem[] = [];
  for (const entry of fixturesDoc.circuits) {
    const rel = `benchmarks/supply-layout-v2/${entry.file}`;
    const file = path.join(fixturesRoot, entry.file);
    if (!existsSync(file)) throw new Error(`Fixture source missing: ${rel}`);
    const bytes = readFileSync(file);
    const text = bytes.toString("utf8");
    const circuit = loadCircuit(text);
    const item: ItemData = {
      id: entry.id,
      kind: "regression",
      displayName: entry.title ?? entry.id,
      order: null,
      suite: "fixtures",
      category: entry.category ?? "fixture",
      description: entry.description,
      sourceLabel: rel,
      sourceFile: rel,
      format: circuit.format,
      sha256: sha256(bytes),
      components: circuit.devices.length,
      blocks: circuit.blocks.length,
      nets: circuit.nets.length,
      ports: circuit.ports.length,
      provenance: entry.source ?? "Open synthetic benchmark fixture (benchmarks/supply-layout-v2/fixtures)",
      license: "Repository synthetic benchmark (open source repository)",
      main: {},
    };
    fixtures.push({ item, text, bytes, circuit, originalPath: file });
  }
  const histDir = path.join(repoRoot, "benchmarks", "op-guided-layout");
  const histManifest = readJson<{ circuits: any[] }>(path.join(histDir, "manifest.json"));
  const historical: LoadedItem[] = [];
  for (const entry of histManifest.circuits) {
    const file = path.join(histDir, entry.file);
    const rel = `benchmarks/op-guided-layout/${entry.file}`;
    if (!existsSync(file)) throw new Error(`Historical circuit source missing: ${rel}`);
    const bytes = readFileSync(file);
    const text = bytes.toString("utf8");
    const circuit = loadCircuit(text);
    const item: ItemData = {
      id: entry.id,
      kind: "regression",
      displayName: entry.title ?? entry.id,
      order: null,
      suite: "historical",
      category: entry.category ?? "historical",
      description: entry.description,
      sourceLabel: rel,
      sourceFile: rel,
      format: circuit.format,
      sha256: sha256(bytes),
      components: circuit.devices.length,
      blocks: circuit.blocks.length,
      nets: circuit.nets.length,
      ports: circuit.ports.length,
      provenance: "Historical Gate 8 benchmark circuit (benchmarks/op-guided-layout)",
      license: "Repository synthetic benchmark (open source repository)",
      main: {},
    };
    historical.push({ item, text, bytes, circuit, originalPath: file });
  }
  return { historical, fixtures };
}

async function generateMain(loaded: LoadedItem, baselineScenes: Map<string, SchematicScene>, log: (msg: string) => void): Promise<void> {
  const { item, circuit } = loaded;
  const scenes: Record<string, SchematicScene | undefined> = {};
  for (const spec of MAIN_MODE_SPECS) {
    const run = await runMode({ item, circuit, modeId: spec.id, label: spec.label, options: spec.options, writeSvg: true });
    item.main[spec.id] = run.result;
    scenes[spec.id] = run.scene;
  }
  const baselineScene = scenes["legacy"] ?? scenes["v2-analog"] ?? scenes["v3-analog"];
  if (baselineScene) baselineScenes.set(item.id, baselineScene);
  applyBaselineChecks(item.main, scenes, baselineScene);

  const autoRun = await runMode({
    item,
    circuit,
    modeId: AS_IN_DEMO_ID,
    label: AS_IN_DEMO_LABEL,
    options: { ...AS_IN_DEMO_LAYOUT },
    writeSvg: true,
  });
  item.auto = autoRun.result;
  if (autoRun.result.status === "ok" && autoRun.result.checks && baselineScene && autoRun.scene) {
    autoRun.result.checks.electricalEquivalenceViolations = electricalEquivalenceViolations(baselineScene, autoRun.scene);
  }
  item.main[AS_IN_DEMO_ID] = item.auto;
  if (autoRun.scene) scenes[AS_IN_DEMO_ID] = autoRun.scene;
  const v3 = item.main["v3-analog"];
  log(
    `${item.id}: legacy=${item.main.legacy?.status}/${item.main.legacy?.backend} v2=${item.main["v2-analog"]?.status}/${item.main["v2-analog"]?.backend} v3=${v3?.status}/${v3?.backend}/${v3?.placementVersion ?? "-"} rows=${v3?.m?.rows ?? "?"} ${v3?.m ? `${Math.round(v3.m.bboxWidth)}x${Math.round(v3.m.bboxHeight)}` : ""}`,
  );
  if (!v3 || v3.status !== "ok") {
    log(`  WARNING v3 failed for ${item.id}: ${v3?.error ?? v3?.reason ?? "unknown"}`);
  }
}

// ── OP runner (lazy dynamic import so OP Off generation never requires it) ──

let opRunnerPromise: Promise<{ run: (record: any) => Promise<any> }> | null = null;
let opRunnerError: string | null = null;

async function getOpRunner(): Promise<{ run: (record: any) => Promise<any> } | null> {
  if (opRunnerError) return null;
  if (!opRunnerPromise) {
    opRunnerPromise = (async () => {
      const mod = await import("../supply-layout-v2/op");
      return mod.createOpRunner();
    })();
  }
  try {
    return await opRunnerPromise;
  } catch (error) {
    opRunnerError = error instanceof Error ? error.message : String(error);
    opRunnerPromise = null;
    return null;
  }
}

function opEligibility(item: ItemData, text: string, circuit: CircuitModel): { eligible: boolean; reason?: string } {
  const isSpectre = item.format === "spectre" || circuit.format === "spectre" || /^\s*simulator\s+lang\s*=\s*spectre/im.test(text);
  if (isSpectre) {
    return { eligible: false, reason: "Spectre input has no ngspice-compatible model deck; OP is not run (OP Off is unaffected)." };
  }
  if (!/^\s*\.model\b/im.test(text)) {
    return { eligible: false, reason: "No .model cards in the source netlist; no valid real OP deck exists and models are not invented (OP Off is unaffected)." };
  }
  return { eligible: true };
}

async function runRealOp(item: ItemData, text: string, circuit: CircuitModel): Promise<{
  status: "ok" | "n/a" | "error";
  reason: string;
  mapped?: string;
  hintsAvailable?: boolean;
  hints?: any;
}> {
  const runner = await getOpRunner();
  if (!runner) {
    return { status: "n/a", reason: `OP unavailable: eecircuit-engine / ngspice runner could not be loaded${opRunnerError ? ` (${opRunnerError})` : ""}. OP Off remains unaffected.` };
  }
  try {
    const record = {
      id: item.id,
      title: item.displayName,
      suite: item.suite ?? "demo",
      category: item.category,
      description: item.description ?? "",
      file: item.sourceFile,
      netlistPath: item.sourceLabel,
      netlistText: text,
      circuit,
      expectation: {},
      holdout: false,
    };
    const op = await runner.run(record);
    const mapped = `${op.mappedCount}/${op.totalCount}`;
    if (!op.hintsAvailable || !op.hints) {
      const detail = [
        `status ${op.status}`,
        op.deckErrors?.length ? `deck errors: ${op.deckErrors.slice(0, 2).join("; ")}` : "",
        op.ngspiceErrors?.length ? `ngspice: ${op.ngspiceErrors.slice(0, 2).join("; ")}` : "",
        op.messages?.length ? `messages: ${op.messages.slice(0, 2).map((m: any) => m.message).join("; ")}` : "",
      ].filter(Boolean).join(" · ");
      return { status: "n/a", reason: `Real ngspice OP produced no usable hints (${detail || "no mapped signal nets"}). OP Off remains unaffected.`, mapped, hintsAvailable: false };
    }
    return {
      status: "ok",
      reason: `Real ngspice OP via eecircuit-engine (WASM); mapped ${mapped} nets; reference ${op.referenceVoltage ?? "n/a"} V, supply ${op.supplyVoltage ?? "n/a"} V.`,
      mapped,
      hintsAvailable: true,
      hints: op.hints,
    };
  } catch (error) {
    return { status: "n/a", reason: `Real ngspice OP unavailable for this netlist: ${error instanceof Error ? error.message : String(error)}. OP Off remains unaffected.` };
  }
}

const MANDATORY_REGRESSION_DETAIL_PREFIXES = ["p12-", "p15-", "p17-", "p19-", "p23-", "p25-", "p26-", "p27-", "p28-"];

function isMandatoryRegressionDetail(id: string): boolean {
  return MANDATORY_REGRESSION_DETAIL_PREFIXES.some((prefix) => id.startsWith(prefix));
}

const V3_ANALOG_BASE: LayoutOptions = {
  engine: "semantic",
  layoutShape: "analog",
  placementVersion: "v3",
  rails: "continuous",
};

function detailModeLabel(label: string): string {
  return label;
}

async function generateDetails(loaded: LoadedItem, baselineScene: SchematicScene | undefined, log: (msg: string) => void): Promise<void> {
  const { item, circuit, text } = loaded;
  const writeSvg = true;
  const shapes: Record<string, ModeResult> = {};
  for (const spec of SHAPE_DETAIL_SPECS) {
    const run = await runMode({
      item,
      circuit,
      modeId: spec.id,
      label: spec.label,
      options: { ...V3_ANALOG_BASE, layoutShape: spec.shape },
      writeSvg,
      baselineScene,
    });
    shapes[spec.id] = run.result;
  }
  const rails: Record<string, ModeResult> = {};
  for (const spec of RAIL_DETAIL_SPECS) {
    const run = await runMode({
      item,
      circuit,
      modeId: spec.id,
      label: spec.label,
      options: { ...V3_ANALOG_BASE, rails: spec.rails },
      writeSvg,
      baselineScene,
    });
    rails[spec.id] = run.result;
  }

  // OP Off / Low / Balanced / High using real ngspice hints only.
  const opModes: Record<string, ModeResult> = {};
  const offClone: ModeResult = {
    ...shapes["v3-analog-shape"],
    id: "op-off",
    label: "v3 Analog / OP Off",
    options: describeOptions({ ...V3_ANALOG_BASE }),
  };
  opModes["op-off"] = offClone;
  const eligibility = opEligibility(item, text, circuit);
  let opStatus: "ok" | "n/a" | "error" = "n/a";
  let opReason = eligibility.reason ?? "OP not run.";
  let opMapped: string | undefined;
  let hintsAvailable: boolean | undefined;
  if (eligibility.eligible) {
    const op = await runRealOp(item, text, circuit);
    opStatus = op.status;
    opReason = op.reason;
    opMapped = op.mapped;
    hintsAvailable = op.hintsAvailable;
    if (op.status === "ok" && op.hints) {
      for (const spec of OP_DETAIL_SPECS) {
        if (spec.op === "off") continue;
        const run = await runMode({
          item,
          circuit,
          modeId: spec.id,
          label: spec.label,
          options: { ...V3_ANALOG_BASE, electricalHints: { ...op.hints, influence: spec.op } },
          writeSvg,
          baselineScene,
        });
        opModes[spec.id] = run.result;
      }
      log(`  OP ok for ${item.id}: ${op.mapped}`);
    } else {
      for (const spec of OP_DETAIL_SPECS) {
        if (spec.op === "off") continue;
        opModes[spec.id] = {
          id: spec.id,
          label: spec.label,
          status: "n/a",
          reason: op.reason,
          options: describeOptions({ ...V3_ANALOG_BASE, electricalHints: { influence: spec.op } as any }),
        };
      }
      log(`  OP n/a for ${item.id}: ${op.reason.slice(0, 120)}`);
    }
  } else {
    for (const spec of OP_DETAIL_SPECS) {
      if (spec.op === "off") continue;
      opModes[spec.id] = {
        id: spec.id,
        label: spec.label,
        status: "n/a",
        reason: opReason,
        options: describeOptions({ ...V3_ANALOG_BASE, electricalHints: { influence: spec.op } as any }),
      };
    }
    log(`  OP n/a for ${item.id}: ${opReason.slice(0, 120)}`);
  }

  // Row limit boundary R → R−1 (Soft / Strict, OP Off, continuous rails).
  const baseMode = item.main["v3-analog"];
  const baselineRows = baseMode?.m?.rows ?? baseMode?.actualRows ?? 0;
  const boundaryLimit = baselineRows > 0 ? baselineRows - 1 : null;
  let boundarySoft: ModeResult | undefined;
  let boundaryStrict: ModeResult | undefined;
  let rowLimitNote = "";
  if (boundaryLimit !== null && boundaryLimit >= 1) {
    const baseOptions: LayoutOptions = { ...V3_ANALOG_BASE };
    const softRun = await runMode({
      item,
      circuit,
      modeId: `limit-soft-${boundaryLimit}`,
      label: `v3 Analog / Soft maxRows=${boundaryLimit}`,
      options: { ...baseOptions, verticalPlacement: { maxRows: boundaryLimit, mode: "soft" } },
      writeSvg,
      baselineScene,
    });
    boundarySoft = softRun.result;
    const strictRun = await runMode({
      item,
      circuit,
      modeId: `limit-strict-${boundaryLimit}`,
      label: `v3 Analog / Strict maxRows=${boundaryLimit}`,
      options: { ...baseOptions, verticalPlacement: { maxRows: boundaryLimit, mode: "strict" } },
      writeSvg,
      baselineScene,
    });
    boundaryStrict = strictRun.result;
    rowLimitNote = `Boundary is v3's free row count R=${baselineRows} reduced to R−1=${boundaryLimit} rows. Soft checks each candidate before dominance/selection and may keep the baseline with an explicit reason; Strict only accepts a valid scene with measured rows ≤ ${boundaryLimit} and otherwise reports a failure kind and reason (never counted as success).`;
  } else {
    rowLimitNote = baselineRows > 0
      ? `R=${baselineRows}; after reducing by one the limit is 0 rows, which is below any valid single-row schematic, so no boundary request is generated.`
      : "Baseline v3 result did not produce rows; boundary limit not available.";
    boundarySoft = undefined;
    boundaryStrict = undefined;
  }

  // p12 (14×8) full row sweep 20..1 on the detail page. Other sweeps live in the benchmark report.
  let sweep: DetailResult["sweep"];
  if (item.id === "p12-par-14-d8") {
    const targets = Array.from({ length: 20 }, (_, i) => 20 - i);
    const rows: Array<{ target: number; soft?: ModeResult; strict?: ModeResult }> = [];
    for (const target of targets) {
      const softRun = await runMode({
        item,
        circuit,
        modeId: `sweep-soft-${target}`,
        label: `v3 Analog / Soft maxRows=${target}`,
        options: { ...V3_ANALOG_BASE, verticalPlacement: { maxRows: target, mode: "soft" } },
        writeSvg: false,
        baselineScene,
      });
      const strictRun = await runMode({
        item,
        circuit,
        modeId: `sweep-strict-${target}`,
        label: `v3 Analog / Strict maxRows=${target}`,
        options: { ...V3_ANALOG_BASE, verticalPlacement: { maxRows: target, mode: "strict" } },
        writeSvg: false,
        baselineScene,
      });
      rows.push({ target, soft: softRun.result, strict: strictRun.result });
    }
    sweep = { targets, rows };
    log(`  p12 sweep 20..1 complete`);
  }

  const details: DetailResult = {
    shapes,
    rails,
    op: {
      status: opStatus,
      reason: opReason,
      mapped: opMapped,
      hintsAvailable,
      modes: opModes,
    },
    rowLimit: {
      baselineRows,
      boundaryLimit,
      baseline: baseMode ? { ...baseMode, label: "v3 baseline (no limit)" } : undefined,
      soft: boundarySoft,
      strict: boundaryStrict,
      note: rowLimitNote,
    },
    sweep,
  };
  item.details = details;
}

async function generateCells(loaded: LoadedItem, log: (msg: string) => void): Promise<void> {
  const { item, circuit } = loaded;
  if (!circuit.blocks.length) return;
  try {
    const cells = await buildCellScenes(circuit, { layout: { ...V3_ANALOG_BASE } });
    const out: CellResult[] = [];
    for (const cell of cells) {
      const started = performance.now();
      const scene = cell.scene;
      const elapsed = performance.now() - started;
      const { metrics } = buildMetrics(scene, elapsed);
      const rendered = renderSchematicSvg(scene, { ...RENDER_OPTIONS, title: `${item.displayName} — ${cell.name}` });
      const modeId = `cell-${fileId(cell.id)}`;
      const svgPath = svgWritePath(item.id, modeId);
      const outFile = path.join(distDir, svgPath);
      mkdirSync(path.dirname(outFile), { recursive: true });
      writeFileSync(outFile, rendered.svg, "utf8");
      const d: any = scene.layout.diagnostics ?? {};
      out.push({
        id: cell.id,
        name: cell.name,
        netlistName: cell.netlistName,
        svgPath,
        svgWidth: round2(rendered.width),
        svgHeight: round2(rendered.height),
        m: metrics,
        backend: d.backend ?? scene.layout.engine,
        placementVersion: d.placementVersion,
      });
    }
    item.cells = out;
    log(`  cells for ${item.id}: ${out.map((c) => `${c.name}(${c.backend}/${c.placementVersion ?? "-"})`).join(", ")}`);
  } catch (error) {
    log(`  WARNING cell generation failed for ${item.id}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function worstTriggerDescription(item: ItemData): string[] {
  const l = item.main.legacy?.m;
  const v3 = item.main["v3-analog"]?.m;
  const v2 = item.main["v2-analog"]?.m;
  const out: string[] = [];
  if (!l) return out;
  if (v3) {
    if (v3.wireLengthTotal > l.wireLengthTotal * 1.2) out.push(`v3 wire +${((v3.wireLengthTotal / l.wireLengthTotal - 1) * 100).toFixed(1)}%`);
    if (v3.bboxWidth > l.bboxWidth * 1.5) out.push(`v3 width +${((v3.bboxWidth / l.bboxWidth - 1) * 100).toFixed(1)}%`);
    if (v3.crossings >= l.crossings + 3) out.push(`v3 crossings ${l.crossings}→${v3.crossings}`);
  }
  if (v2) {
    if (v2.wireLengthTotal > l.wireLengthTotal * 1.2) out.push(`v2 wire +${((v2.wireLengthTotal / l.wireLengthTotal - 1) * 100).toFixed(1)}%`);
  }
  return out;
}

async function run() {
  const startedAll = performance.now();
  const log = (msg: string) => console.log(`[v3-static] ${msg}`);
  const demoOnly = process.argv.includes("--demo-only");
  requireDependencies();
  const metaInfo = repoInfo() as any;
  const linkedIndex = path.join(repoRoot, "node_modules", "netlistdraw", "dist", "index.js");
  const packageHash = existsSync(linkedIndex) ? sha256(readFileSync(linkedIndex)) : null;
  const meta: StaticReportMeta = {
    title: "NetlistDraw placement v3 — static schematic benchmark",
    generatedAt: new Date().toISOString(),
    mmo: metaInfo.mmo,
    netlistdraw: { ...metaInfo.netlistdraw, packageHash },
    node: metaInfo.node,
    platform: metaInfo.platform,
    manifestSchema: readJson<{ schema: string }>(manifestPath).schema,
    demoCount: 21,
    regressionCounts: { historical: demoOnly ? 0 : 18, fixtures: demoOnly ? 0 : 28 },
    generationMs: 0,
    generationMode: demoOnly ? "demo-only" : "full",
  };

  if (existsSync(distDir)) rmSync(distDir, { recursive: true, force: true });
  mkdirSync(distDir, { recursive: true });
  writeFileSync(path.join(distDir, "style.css"), STYLE_CSS, "utf8");
  copyFileSync(manifestPath, path.join(distDir, "manifest.json"));

  log(`generating ${demoOnly ? "demo-only" : "full"} gallery into ${distDir}`);
  const demos = loadDemoItems();
  meta.demoCount = demos.length;
  const regression = demoOnly
    ? { historical: [] as LoadedItem[], fixtures: [] as LoadedItem[] }
    : loadRegressionItems();
  const all = [...demos, ...regression.historical, ...regression.fixtures];
  const baselineScenes = new Map<string, SchematicScene>();

  // 1) Main modes for all items (sequential; deterministic; OP not loaded here).
  for (const loaded of all) {
    log(`main ${loaded.item.id} (${loaded.item.kind}${loaded.item.suite ? "/" + loaded.item.suite : ""})`);
    await generateMain(loaded, baselineScenes, log);
  }

  // 2) Determine detail set.
  const detailIds = new Set<string>();
  for (const loaded of demos) detailIds.add(loaded.item.id);
  if (!demoOnly) {
    for (const loaded of [...regression.historical, ...regression.fixtures]) {
      if (isMandatoryRegressionDetail(loaded.item.id)) detailIds.add(loaded.item.id);
      if (worstTriggerDescription(loaded.item).length > 0) detailIds.add(loaded.item.id);
    }
    // Always include the worst few by v3-vs-Legacy wire ratio among regression items.
    const ratios = [...regression.historical, ...regression.fixtures]
      .map((l) => {
        const lw = l.item.main.legacy?.m?.wireLengthTotal;
        const v3 = l.item.main["v3-analog"]?.m?.wireLengthTotal;
        return { id: l.item.id, ratio: lw && v3 ? v3 / lw : 0 };
      })
      .sort((a, b) => b.ratio - a.ratio)
      .slice(0, 5);
    for (const r of ratios) detailIds.add(r.id);
  }
  log(`details set (${detailIds.size}): ${[...detailIds].join(", ")}`);

  // 3) Details + hierarchy cells.
  for (const loaded of all) {
    if (detailIds.has(loaded.item.id)) {
      log(`details ${loaded.item.id}`);
      await generateDetails(loaded, baselineScenes.get(loaded.item.id), log);
    }
    await generateCells(loaded, log);
  }
  baselineScenes.clear();

  // 4) Write sources, JSON, HTML.
  const writeFiles = (loaded: LoadedItem) => {
    const { item } = loaded;
    // exact input copy
    const sourceOut = path.join(distDir, "sources", sourceFileName(item.id, item.sourceFile));
    mkdirSync(path.dirname(sourceOut), { recursive: true });
    if (loaded.originalPath) copyFileSync(loaded.originalPath, sourceOut);
    else writeFileSync(sourceOut, loaded.bytes);
    // item JSON
    const jsonOut = path.join(distDir, "json", `${fileId(item.id)}.json`);
    mkdirSync(path.dirname(jsonOut), { recursive: true });
    const { main: mainModes, auto, ...rest } = item;
    writeFileSync(jsonOut, JSON.stringify({ ...rest, main: Object.fromEntries(Object.entries(mainModes).filter(([k]) => k !== AS_IN_DEMO_ID)), auto }, null, 2) + "\n", "utf8");
    // schema page
    const demoIndex = demos.findIndex((l) => l.item.id === item.id);
    let prev: ItemData | undefined;
    let next: ItemData | undefined;
    if (item.kind === "demo") {
      prev = demoIndex > 0 ? demos[demoIndex - 1].item : undefined;
      next = demoIndex >= 0 && demoIndex < demos.length - 1 ? demos[demoIndex + 1].item : undefined;
    } else {
      const siblings = item.suite === "historical" ? regression.historical : regression.fixtures;
      const idx = siblings.findIndex((l) => l.item.id === item.id);
      prev = idx > 0 ? siblings[idx - 1].item : undefined;
      next = idx >= 0 && idx < siblings.length - 1 ? siblings[idx + 1].item : undefined;
    }
    const schemaOut = path.join(distDir, "pages", `${fileId(item.id)}.html`);
    mkdirSync(path.dirname(schemaOut), { recursive: true });
    writeFileSync(schemaOut, renderSchemaPage({ item, prev, next, meta }), "utf8");
    // wide page
    const wideOut = path.join(distDir, "wide", `${fileId(item.id)}.html`);
    mkdirSync(path.dirname(wideOut), { recursive: true });
    writeFileSync(wideOut, renderWidePage({ item, prev, next, meta }), "utf8");
    // detail page: prev/next must only point at items that actually have a detail page
    if (item.details) {
      const detailSiblings = item.kind === "demo"
        ? demos.map((l) => l.item).filter((i) => !!i.details)
        : (item.suite === "historical" ? regression.historical.map((l) => l.item) : regression.fixtures.map((l) => l.item)).filter((i) => !!i.details);
      const detailIdx = detailSiblings.findIndex((i) => i.id === item.id);
      const detailPrev = detailIdx > 0 ? detailSiblings[detailIdx - 1] : undefined;
      const detailNext = detailIdx >= 0 && detailIdx < detailSiblings.length - 1 ? detailSiblings[detailIdx + 1] : undefined;
      const detailOut = path.join(distDir, "details", `${fileId(item.id)}.html`);
      mkdirSync(path.dirname(detailOut), { recursive: true });
      writeFileSync(detailOut, renderDetailPage({ item, prev: detailPrev, next: detailNext, meta }), "utf8");
    }
  };
  for (const loaded of all) writeFiles(loaded);

  const indexData = {
    meta,
    demos: demos.map((l) => l.item),
    regression: {
      historical: regression.historical.map((l) => l.item),
      fixtures: regression.fixtures.map((l) => l.item),
    },
    manifestPresent: true,
  };
  writeFileSync(path.join(distDir, "index.html"), renderIndex(indexData), "utf8");
  if (demoOnly) {
    // Keep the link valid; explain the fast mode instead of showing an empty regression set.
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Regression set not generated (demo-only run)</title><link rel="stylesheet" href="style.css"></head><body><div class="wrap"><nav class="nav"><a href="index.html">Gallery index</a></nav><div class="note warn"><b>Demo-only fast generation.</b> The 18 historical + 28 fixture regression section is generated only by the full command (<code>npm run benchmark:v3:generate</code>). All 21 public demo pages, SVGs, details and JSON files were generated.</div></div></body></html>\n`;
    writeFileSync(path.join(distDir, "regression.html"), html, "utf8");
  } else {
    writeFileSync(path.join(distDir, "regression.html"), renderRegressionPage(indexData), "utf8");
  }

  const v4 = await generateV4Gallery({ distDir, log });
  meta.generationMs = Math.round(performance.now() - startedAll);
  const versionInfo = {
    meta,
    mainModes: MAIN_MODE_SPECS.map((s) => ({ id: s.id, label: s.label, options: describeOptions(s.options) })),
    asInDemo: { id: AS_IN_DEMO_ID, label: AS_IN_DEMO_LABEL, options: describeOptions(AS_IN_DEMO_LAYOUT) },
    render: RENDER_OPTIONS,
    details: {
      shapes: SHAPE_DETAIL_SPECS,
      rails: RAIL_DETAIL_SPECS,
      op: OP_DETAIL_SPECS,
    },
    v4: {
      regionsFixture: "fixtures/v4-operating-regions.sp",
      groupsFixtures: ["fixtures/v4-groups-two-regions-separated.sp", "fixtures/v4-groups-two-regions-bridged.sp"],
      regions: v4.regions,
      groups: v4.groups,
    },
    counts: {
      demos: demos.length,
      historical: regression.historical.length,
      fixtures: regression.fixtures.length,
      detailPages: all.filter((l) => l.item.details).length,
    },
  };
  writeFileSync(path.join(distDir, "versions.json"), JSON.stringify(versionInfo, null, 2) + "\n", "utf8");
  const methodology = renderMethodologyPage({
    meta,
    optionsText: [
      { label: "Legacy", value: JSON.stringify(describeOptions(MAIN_MODE_SPECS[0].options)) },
      { label: "v2 Analog", value: JSON.stringify(describeOptions(MAIN_MODE_SPECS[1].options)) },
      { label: "v3 Analog", value: JSON.stringify(describeOptions(MAIN_MODE_SPECS[2].options)) },
      { label: "As in demo (Auto)", value: JSON.stringify(describeOptions(AS_IN_DEMO_LAYOUT)) },
      { label: "Detail shapes", value: SHAPE_DETAIL_SPECS.map((s) => s.id).join(", ") },
      { label: "Detail rails", value: RAIL_DETAIL_SPECS.map((s) => s.id).join(", ") },
      { label: "Detail OP", value: OP_DETAIL_SPECS.map((s) => s.id).join(", ") },
      { label: "Row limit", value: "verticalPlacement = { maxRows: R-1, mode: 'soft' | 'strict' } on v3 Analog (OP Off, continuous rails), plus p12 sweep 20..1" },
      { label: "Renderer", value: JSON.stringify(RENDER_OPTIONS) + " (light theme, explicit SVG width/height/viewBox)" },
    ],
  });
  writeFileSync(path.join(distDir, "methodology.html"), methodology, "utf8");

  const failures: string[] = [];
  for (const loaded of all) {
    const { item } = loaded;
    for (const spec of MAIN_MODE_SPECS) {
      const mode = item.main[spec.id];
      if (!mode || mode.status !== "ok") failures.push(`${item.id} ${spec.id}: ${mode?.status ?? "missing"} ${mode?.error ?? mode?.reason ?? ""}`.trim());
    }
  }
  const generationReport = {
    generatedAt: meta.generatedAt,
    generationMode: meta.generationMode,
    generationMs: meta.generationMs,
    counts: versionInfo.counts,
    detailIds: [...detailIds],
    mainFailures: failures,
    warnings: [],
  };
  writeFileSync(path.join(distDir, "generation.json"), JSON.stringify(generationReport, null, 2) + "\n", "utf8");
  log(`done in ${meta.generationMs} ms: ${demos.length} demos, ${regression.historical.length} historical, ${regression.fixtures.length} fixtures, ${versionInfo.counts.detailPages} detail pages, ${failures.length} main failures`);
  if (failures.length) log(`failures: ${failures.join(" | ")}`);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(here, "generate.ts");
if (invokedDirectly) {
  run().catch((error) => {
    console.error(error instanceof Error ? error.stack : String(error));
    process.exit(1);
  });
}

export { run };
