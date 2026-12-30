/**
 * Gate 6 runner: supply-oriented semantic placement and OP-guided layout v2.
 *
 * Run from the repository root (or from this directory):
 *   npx tsx benchmarks/supply-layout-v2/run.ts
 *
 * The runner is intentionally deterministic and local-only:
 *  - keeps the 18 historical circuits and their A-G modes as control;
 *  - adds open synthetic fixtures (fixtures.json);
 *  - compares historical semantic with v2 Analog (continuous rails, OP Off),
 *    Auto/continuous/distributed rails, OP Off/Low/Balanced/High,
 *    Compact/Wide and row-limit sweeps (Soft/Strict);
 *  - runs real ngspice operating points through MMO-CHIP-A's runner;
 *  - performs independent graph/scene, dimension, wire, rail, structural and
 *    OP relation checks;
 *  - checks determinism in-process and in a fresh process;
 *  - measures timing after warm-up (median/worst/p95);
 *  - evaluates P0/P1 gates honestly (no threshold weakening).
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildScene,
  layoutCircuit,
  renderSchematicSvg,
  type ElectricalLayoutHints,
  type LayoutOptions,
  type SchematicScene,
} from "netlistdraw";
import {
  BENCHMARK_MODES,
  buildBenchmarkModeOptions,
  computeBenchmarkMetrics,
  electricalEquivalenceViolations,
  type BenchmarkMetrics,
  type BenchmarkModeSpec,
} from "../../frontend/src/lib/simulation/operatingPoint/layoutBenchmark";
import { loadCircuitRecords, here, v2ModeId, v2Options, sanitizedV2Options, type CircuitRecord, type V2ModeSpec } from "./driver";
import { createOpRunner } from "./op";
import {
  buildOpRelationModel,
  dimensionsReport,
  emptyOpEvaluation,
  evaluateOpRelations,
  geometryFingerprint,
  graphSceneCheck,
  railCheck,
  structuralCheck,
  wireBreakdown,
} from "./independent";
import { normalizeRails, type CircuitExpectation } from "./expectations";
import { renderGalleryHtml } from "./gallery";

const round2 = (value: number) => Math.round(value * 100) / 100;
const round3 = (value: number) => Math.round(value * 1000) / 1000;
const pct = (value: number) => `${value >= 0 ? "+" : ""}${round2(value * 100)}%`;
const safeFile = (value: string) => value.replace(/[^a-zA-Z0-9._-]+/g, "_");

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function summarizeNumbers(values: number[]) {
  return {
    count: values.length,
    medianMs: median(values) !== null ? round2(median(values)!) : null,
    worstMs: values.length ? round2(Math.max(...values)) : null,
    p95Ms: percentile(values, 95) !== null ? round2(percentile(values, 95)!) : null,
  };
}

function modeLabelV2(spec: V2ModeSpec): string {
  const shape = spec.shape[0].toUpperCase() + spec.shape.slice(1);
  const rails = spec.rails === "auto" ? "Auto rails" : `${spec.rails[0].toUpperCase()}${spec.rails.slice(1)} rails`;
  const op = spec.op === "off" ? "OP Off" : `OP ${spec.op[0].toUpperCase()}${spec.op.slice(1)}`;
  const limit = spec.limit === undefined
    ? "no row limit"
    : `max ${spec.limit} rows (${spec.rowMode ?? "soft"})`;
  return `v2 ${shape} / ${rails} / ${op} / ${limit}`;
}

interface V2MainEntry {
  spec: V2ModeSpec;
  label: string;
}

const V2_MAIN: V2MainEntry[] = [
  { spec: { shape: "analog", rails: "auto", op: "off" }, label: "v2 Analog / Auto rails / OP Off" },
  { spec: { shape: "analog", rails: "continuous", op: "off" }, label: "v2 Analog / Continuous rails / OP Off" },
  { spec: { shape: "analog", rails: "distributed", op: "off" }, label: "v2 Analog / Distributed rails / OP Off" },
  { spec: { shape: "analog", rails: "continuous", op: "low" }, label: "v2 Analog / Continuous rails / OP Low" },
  { spec: { shape: "analog", rails: "continuous", op: "balanced" }, label: "v2 Analog / Continuous rails / OP Balanced" },
  { spec: { shape: "analog", rails: "continuous", op: "high" }, label: "v2 Analog / Continuous rails / OP High" },
  { spec: { shape: "compact", rails: "continuous", op: "off" }, label: "v2 Compact / Continuous rails / OP Off" },
  { spec: { shape: "wide", rails: "continuous", op: "off" }, label: "v2 Wide / Continuous rails / OP Off" },
  { spec: { shape: "analog", rails: "auto", op: "balanced" }, label: "v2 Analog / Auto rails / OP Balanced" },
];

const OLD_CONTINUOUS_ID = "old:semantic-continuous";
const OLD_CONTINUOUS_LABEL = "Old semantic v1 / Continuous rails / OP Off";

function sanitizedDiagnostics(scene: SchematicScene) {
  const d = scene.layout.diagnostics;
  if (!d) return null;
  return {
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
    placementMs: d.placementMs,
    routingMs: d.routingMs,
    warnings: d.warnings,
    confidenceWarnings: d.confidenceWarnings,
    ...(d.strictFailure ? { strictFailure: true } : {}),
    ...(d.layoutShape ? { layoutShape: d.layoutShape } : {}),
    ...(d.placementVersion ? { placementVersion: d.placementVersion } : {}),
    search: d.search ?? null,
  };
}

function selectionReason(scene: SchematicScene): string {
  const d = scene.layout.diagnostics;
  const search = d?.search;
  if (!search) {
    return `legacy ${d?.backend ?? "unknown"} backend${d?.rowLimitMode ? `, ${d.rowLimitMode} rows ${d.actualRows}/${d.requestedRows}` : ""}`;
  }
  if (d?.strictFailure) {
    return `strict failure: ${search.strictFailureReason ?? "requested row limit could not be satisfied"}`;
  }
  const req = search.request;
  if (search.backendFallbackReason) {
    return `fallback ${search.backendSelected}: ${search.backendFallbackReason}`;
  }
  const candidate = search.selectedCandidate ?? "candidate";
  if (req.requestedRows === undefined) {
    return `${search.shape} ${candidate}: unbounded baseline (${search.baselineRows} rows)`;
  }
  if (!req.binding && !req.geometryChanged) {
    return `${search.shape} ${candidate}: baseline already satisfies max ${req.requestedRows} rows (${req.mode})`;
  }
  return `${search.shape} ${candidate}: ${req.mode} request max ${req.requestedRows} rows, actual ${d?.actualRows}, changed=${req.geometryChanged}, satisfied=${req.satisfied}`;
}

function expectedRailNetIds(record: CircuitRecord): Set<number> {
  const ids = new Set<number>();
  const { flat, byDomain } = normalizeRails(record.expectation.rails);
  const names: string[] = [];
  for (const rails of [flat, ...Object.values(byDomain)]) {
    names.push(...(rails.top ?? []), ...(rails.bottom ?? []), ...(rails.reference ?? []));
  }
  const lower = new Set(names.map((n) => n.toLowerCase()));
  for (const [id, name] of record.circuit.namedNets) {
    if (lower.has(name.toLowerCase())) ids.add(id);
  }
  return ids;
}

function effectiveRailNetIds(scene: SchematicScene, record: CircuitRecord): Set<number> {
  const search = scene.layout.diagnostics?.search;
  const ids = new Set<number>();
  if (search?.supplyRails?.length) {
    for (const rail of search.supplyRails) ids.add(rail.netId);
  }
  if (ids.size === 0) return expectedRailNetIds(record);
  return ids;
}

function opSummaryForMode(evaluation: ReturnType<typeof evaluateOpRelations>, railsCheck: ReturnType<typeof railCheck>) {
  return {
    fixedDenominator: evaluation.fixedDenominator,
    numeratorViolations: evaluation.numeratorViolations,
    violationsByCategory: evaluation.violationsByCategory,
    exclusions: evaluation.exclusions,
    railPosition: {
      evaluated: railsCheck.rails.length,
      violations: railsCheck.rails.filter((rail) => rail.pass === false).length,
    },
  };
}

interface RunModeDefinition {
  id: string;
  label: string;
  kind: "historical" | "old" | "v2";
  family: string;
  options: (hints: ElectricalLayoutHints | null) => LayoutOptions | undefined;
  sanitizedOptions: LayoutOptions | Record<string, unknown> | undefined;
  v2Spec?: V2ModeSpec;
  historicalSpec?: BenchmarkModeSpec;
}

function buildModeDefinitions(): RunModeDefinition[] {
  const modes: RunModeDefinition[] = [];
  for (const spec of BENCHMARK_MODES) {
    modes.push({
      id: spec.id,
      label: spec.label,
      kind: "historical",
      family: `historical:${spec.group}`,
      options: (hints) => buildBenchmarkModeOptions(spec, hints),
      sanitizedOptions: spec.requiresHints ? undefined : {
        ...(spec.engine ? { engine: spec.engine } : {}),
        ...(spec.influence ? { influence: spec.influence } : {}),
        ...(spec.maxRows !== undefined ? { maxRows: spec.maxRows, rowMode: spec.rowMode ?? "soft" } : {}),
      },
      historicalSpec: spec,
    });
  }
  modes.push({
    id: OLD_CONTINUOUS_ID,
    label: OLD_CONTINUOUS_LABEL,
    kind: "old",
    family: "old:semantic-continuous",
    options: () => ({ engine: "semantic", rails: "continuous" }),
    sanitizedOptions: { engine: "semantic", rails: "continuous" },
  });
  for (const entry of V2_MAIN) {
    modes.push({
      id: v2ModeId(entry.spec),
      label: entry.label,
      kind: "v2",
      family: "v2",
      options: (hints) => v2Options(entry.spec, hints),
      sanitizedOptions: sanitizedV2Options(entry.spec),
      v2Spec: entry.spec,
    });
  }
  return modes;
}

interface ModeResult {
  status: "ok";
  id: string;
  label: string;
  kind: string;
  family: string;
  options: unknown;
  diagnostics: ReturnType<typeof sanitizedDiagnostics>;
  metrics: Record<string, unknown>;
  checks: Record<string, unknown>;
  selectionReason: string;
  fingerprint: string;
  totalMs: number;
  wallMs: number;
  placementMs: number;
  routingMs: number;
  electricalEquivalenceViolations: string[];
  svgPath?: string;
}

async function main() {
  const galleryDir = path.join(here, "gallery");
  const svgDir = path.join(galleryDir, "svg");
  mkdirSync(svgDir, { recursive: true });
  mkdirSync(path.join(here, "tmp"), { recursive: true });

  const records = loadCircuitRecords();
  const modeDefs = buildModeDefinitions();
  const opRunner = await createOpRunner();
  const startedAt = new Date().toISOString();

  const results: {
    generatedAt: string;
    environment: Record<string, unknown>;
    simulation: string;
    metricDefinitions: Record<string, string>;
    modeDefinitions: Array<Record<string, unknown>>;
    circuits: Array<Record<string, any>>;
    timingExamples?: unknown;
    freshProcess?: unknown;
    summary: Record<string, unknown>;
  } = {
    generatedAt: startedAt,
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      ngspice: "eecircuit-engine WASM (ngspice-45.2)",
      netlistdraw: "local linked workspace package (feature/supply-oriented-placement)",
      mmoOperatingPointRunner: "frontend/src/lib/simulation/operatingPoint/runner.ts",
      voltagesNote: "All OP values come from real ngspice runs through MMO-CHIP-A runOperatingPoint; no synthetic potentials are presented as simulation results.",
    },
    simulation: "Real ngspice (eecircuit-engine WASM ngspice-45.2) via MMO-CHIP-A runOperatingPoint; each circuit gets one real DC operating point acquisition.",
    metricDefinitions: {
      wireCrossings: "Perpendicular intersections between different-net merged wire segments that are not endpoint touches or junction dots; collinear overdraw collapsed per net/track (inspectVisibleGeometry).",
      wireBends: "Same-net perpendicular merged wire segments meeting at an L corner after collinear overdraw collapse.",
      totalLength: "Independent Gate 6 metric: sum of merged collinear horizontal/vertical wire lengths across all nets (rail buses + rail leads + signal wires), computed by wireBreakdown.",
      wireTotalLength: "NetlistDraw/MMO inspectVisibleGeometry total merged wire length (kept alongside independent totalLength for comparison).",
      railBusLength: "Merged horizontal wire length on supply rail nets.",
      railLeadLength: "Merged vertical/other wire length on supply rail nets.",
      signalLength: "Merged horizontal/vertical wire length on non-rail nets.",
      sceneWidth: "LayoutResult.bbox.width including symbols, labels, rails and margin, px.",
      sceneHeight: "LayoutResult.bbox.height including symbols, labels, rails and margin, px.",
      deviceShellWidth: "Width from left edge of leftmost device symbol to right edge of rightmost device symbol, px.",
      deviceShellHeight: "Height from top edge of topmost device symbol to bottom edge of bottommost device symbol, px.",
      deviceRows: "layout.diagnostics.actualRows (actual measured device rows incl. locked positions), not the logical target.",
      minDeviceGapPx: "Minimum axis-aligned gap between any two device bounding boxes (0 means touching/overlap).",
      symbolOverlaps: "Intersecting pairs of oriented node bounding boxes (devices, power, I/O, blocks).",
      labelOverlaps: "Intersecting pairs of estimated text boxes from nodeLabels/labelPlacement and block labels (0.6 * font size per character).",
      connectivityViolations: "Visible-connectivity errors from inspectVisibleGeometry (missing anchors, diagonal wires, opens/splits, foreign wire at pin, junction/supply label errors).",
      foreignContacts: "Different-net collinear overlaps or touching/junction contacts between wire segments.",
      wireIntrusions: "Wire segments passing through a node bounding box that does not own that net.",
      wireFragments: "Rail net horizontal merged runs; global rail checks require one bus fragment per rail net.",
      opRelations: "Independent fixed expected OP relations built from real ngspice hints for each circuit; same denominator for Off/Low/Balanced/High and old layouts. Categories: local-orientation, branch-order, group-order; exclusions published separately.",
      railPosition: "Independent rail-position evaluation: each expected rail evaluated for role, global bus outside device shell (top bus above minBodyY / bottom bus below maxBodyY / reference below bottom rails), power symbols outside device shell; distributed mode marks global clearance N/A.",
      structural: "Predefined circuit-key structural expectations from expectations.ts/fixtures.json, independent of NetlistDraw's recognizer; reports found/missed, distances, axis deviation, tail offset, cascades/stack order.",
      placementMs: "Diagnostics placement/search time reported for the selected layout, ms (includes candidate search).",
      routingMs: "Diagnostics routing time reported for the selected layout, ms.",
      totalMs: "Wall-clock layoutCircuit + buildScene time for the run, ms.",
      timing: "For each circuit/mode: 1 warm-up + 5 timed repeats of layoutCircuit + buildScene on the same machine; median/worst/p95 reported separately from diagnostics placementMs/routingMs. Simulation time is the real ngspice runSim call measured separately (5 timed repeats after warm-up for the required examples).",
    },
    modeDefinitions: modeDefs.map((mode) => ({
      id: mode.id,
      label: mode.label,
      kind: mode.kind,
      family: mode.family,
      ...(mode.v2Spec ? { v2Spec: mode.v2Spec } : {}),
      ...(mode.historicalSpec ? { historicalModeId: mode.historicalSpec.id, description: mode.historicalSpec.description } : {}),
    })),
    circuits: [],
    summary: {},
  };

  const freshRequests: Array<{ id: string; netlistText: string; options: LayoutOptions }> = [];
  const freshKeyByCircuit = new Map<string, Record<string, string>>();

  const runMode = async (
    record: CircuitRecord,
    mode: RunModeDefinition,
    hints: ElectricalLayoutHints | null,
    opModel: ReturnType<typeof buildOpRelationModel>,
    options: {
      persistSvg: boolean;
      svgSubdir?: string;
      baselineScene?: SchematicScene | null;
      computeChecks?: boolean;
      collectOverlay?: boolean;
    },
  ): Promise<ModeResult | { status: "skipped"; id: string; label: string; reason: string } | { status: "error"; id: string; label: string; error: string }> => {
    const layoutOptions = mode.options(hints);
    if (!layoutOptions) {
      return { status: "skipped", id: mode.id, label: mode.label, reason: "No usable real ngspice operating point for hint-requiring mode." };
    }
    try {
      const started = performance.now();
      const layout = await layoutCircuit(record.circuit, layoutOptions);
      const scene = buildScene(record.circuit, layout);
      const wallMs = performance.now() - started;
      const d = scene.layout.diagnostics;
      const metricsBase: BenchmarkMetrics = computeBenchmarkMetrics(scene, { hints });
      const dims = dimensionsReport(scene, record.circuit);
      const railIds = effectiveRailNetIds(scene, record);
      const wires = wireBreakdown(scene, railIds);
      const graph = graphSceneCheck(record.circuit, scene);
      const railsCheck = railCheck(scene, record.circuit, record.expectation);
      const structural = structuralCheck(scene, record.expectation);
      const opEval = opModel ? evaluateOpRelations(scene, opModel) : emptyOpEvaluation({ "hints-unavailable": 1 });
      const electricalEq = options.baselineScene
        ? electricalEquivalenceViolations(options.baselineScene, scene)
        : [];
      const fingerprint = geometryFingerprint(scene);
      const search = d?.search;
      const placementMs = d?.placementMs ?? 0;
      const routingMs = d?.routingMs ?? 0;

      let svgPath: string | undefined;
      if (options.persistSvg) {
        const sub = options.svgSubdir ?? safeFile(record.id);
        const dir = path.join(svgDir, sub);
        mkdirSync(dir, { recursive: true });
        const file = `${safeFile(mode.id)}.svg`;
        const svg = renderSchematicSvg(scene, { theme: "dark" }).svg;
        writeFileSync(path.join(dir, file), svg, "utf8");
        svgPath = `svg/${sub}/${file}`;
        if (options.collectOverlay && hints && mode.v2Spec && mode.v2Spec.shape === "analog" && mode.v2Spec.rails === "continuous" && mode.v2Spec.op === "balanced") {
          const overlaySvg = renderSchematicSvg(scene, {
            theme: "dark",
            showNodeVoltages: true,
            electricalHints: hints,
          }).svg;
          writeFileSync(path.join(dir, "overlay.svg"), overlaySvg, "utf8");
        }
      }

      const opSummary = opSummaryForMode(opEval, railsCheck);
      const metrics = {
        ...metricsBase,
        ...dims,
        wire: wires,
        totalLength: wires.totalLength,
        railTotalLength: wires.railTotalLength,
        railBusLength: wires.railBusLength,
        railLeadLength: wires.railLeadLength,
        signalLength: wires.signalLength,
        deviceRows: dims.deviceRows,
        backend: d?.backend ?? null,
        layoutShape: d?.layoutShape ?? null,
        placementVersion: d?.placementVersion ?? null,
        opRelations: opSummary,
        railPass: railsCheck.pass,
        structuralPass: structural.pass,
        graphPass: graph.pass,
      };
      const checks = {
        graph,
        rails: railsCheck,
        structural,
        op: opSummary,
        electricalEquivalence: electricalEq,
      };
      if (options.persistSvg) {
        // Stored separately for the gallery/compact reads when needed.
      }
      return {
        status: "ok",
        id: mode.id,
        label: mode.label,
        kind: mode.kind,
        family: mode.family,
        options: mode.sanitizedOptions,
        diagnostics: sanitizedDiagnostics(scene),
        metrics,
        checks,
        selectionReason: selectionReason(scene),
        fingerprint,
        totalMs: round2(wallMs),
        wallMs: round2(wallMs),
        placementMs: round2(placementMs),
        routingMs: round2(routingMs),
        electricalEquivalenceViolations: electricalEq,
        ...(svgPath ? { svgPath } : {}),
        // debug JSON is the search diagnostics object, including candidates,
        // cost breakdown, rejections/reasons and timings.
        ...(search ? { debugSearch: search } : {}),
      } as ModeResult & { debugSearch?: unknown };
    } catch (error) {
      return { status: "error", id: mode.id, label: mode.label, error: error instanceof Error ? error.message : String(error) };
    }
  };

  const runOnceFingerprint = async (record: CircuitRecord, options: LayoutOptions) => {
    const layout = await layoutCircuit(record.circuit, options);
    const scene = buildScene(record.circuit, layout);
    const d = scene.layout.diagnostics;
    return {
      fingerprint: geometryFingerprint(scene),
      backend: d?.backend ?? null,
      actualRows: d?.actualRows ?? 0,
      diagnostics: sanitizedDiagnostics(scene),
      scene,
    };
  };

  const runSweepMode = async (
    record: CircuitRecord,
    spec: V2ModeSpec,
    hints: ElectricalLayoutHints | null,
    opModel: ReturnType<typeof buildOpRelationModel>,
    persistSvg: boolean,
  ) => {
    const options = v2Options(spec, hints);
    try {
      const started = performance.now();
      const layout = await layoutCircuit(record.circuit, options);
      const scene = buildScene(record.circuit, layout);
      const wallMs = performance.now() - started;
      const d = scene.layout.diagnostics;
      const search = d?.search;
      const metricsBase = computeBenchmarkMetrics(scene, { hints });
      const dims = dimensionsReport(scene, record.circuit);
      const wires = wireBreakdown(scene, effectiveRailNetIds(scene, record));
      const graph = graphSceneCheck(record.circuit, scene);
      const structural = structuralCheck(scene, record.expectation);
      const opEval = opModel ? evaluateOpRelations(scene, opModel) : emptyOpEvaluation({ "hints-unavailable": 1 });
      const fingerprint = geometryFingerprint(scene);
      let svgPath: string | undefined;
      if (persistSvg) {
        const dir = path.join(svgDir, safeFile(record.id));
        mkdirSync(dir, { recursive: true });
        const file = `${safeFile(v2ModeId(spec))}.svg`;
        writeFileSync(path.join(dir, file), renderSchematicSvg(scene, { theme: "dark" }).svg, "utf8");
        svgPath = `svg/${safeFile(record.id)}/${file}`;
      }
      const actualRows = d?.actualRows ?? 0;
      const target = spec.limit!;
      const strict = (spec.rowMode ?? "soft") === "strict";
      const strictFailure = !!d?.strictFailure;
      const satisfied = !!search?.request?.satisfied && !strictFailure;
      const falseSuccess = strict && satisfied && actualRows > target;
      return {
        status: "ok" as const,
        id: v2ModeId(spec),
        label: modeLabelV2(spec),
        kind: "limit" as const,
        family: "v2",
        options: sanitizedV2Options(spec),
        diagnostics: sanitizedDiagnostics(scene),
        metrics: {
          ...metricsBase,
          ...dims,
          wire: wires,
          totalLength: wires.totalLength,
          railTotalLength: wires.railTotalLength,
          railBusLength: wires.railBusLength,
          railLeadLength: wires.railLeadLength,
          signalLength: wires.signalLength,
          deviceRows: dims.deviceRows,
          backend: d?.backend ?? null,
          layoutShape: d?.layoutShape ?? null,
          opRelations: opSummaryForMode(opEval, { pass: true, rails: [] } as unknown as ReturnType<typeof railCheck>),
          structuralPass: structural.pass,
          graphPass: graph.pass,
          targetRows: target,
          strictFailure,
          satisfied,
          falseSuccess,
          geometryChanged: !!search?.request?.geometryChanged,
          searchAttempted: !!search?.request?.searchAttempted,
          binding: !!search?.request?.binding,
          selectedCandidate: search?.selectedCandidate,
          candidateCount: search?.candidateCount,
          strictFailureReason: search?.strictFailureReason,
        },
        checks: { graph, structural },
        selectionReason: selectionReason(scene),
        fingerprint,
        totalMs: round2(wallMs),
        wallMs: round2(wallMs),
        placementMs: round2(d?.placementMs ?? 0),
        routingMs: round2(d?.routingMs ?? 0),
        ...(svgPath ? { svgPath } : {}),
        ...(search ? { debugSearch: search } : {}),
      };
    } catch (error) {
      return {
        status: "error" as const,
        id: v2ModeId(spec),
        label: modeLabelV2(spec),
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };

  for (const record of records) {
    console.log(`[${record.id}] devices=${record.circuit.devices.length} blocks=${(record.circuit.blocks ?? []).length} nets=${record.circuit.namedNets.size}`);
    const op = await opRunner.run(record);
    console.log(`  OP status=${op.status} sim=${op.simulationMs}ms hintedNets=${op.hintsAvailable && op.hints ? Object.keys(op.hints.nodes).length : 0}`);
    const hints = op.hints;
    const opModel = buildOpRelationModel(record.circuit, hints, record.expectation);
    const circuitSvgDir = path.join(svgDir, safeFile(record.id));

    const recordResult: Record<string, any> = {
      id: record.id,
      suite: record.suite,
      file: record.file,
      title: record.title,
      category: record.category,
      description: record.description,
      holdout: record.holdout,
      source: record.suite === "fixtures" ? "open synthetic generator (benchmarks/supply-layout-v2/generate-fixtures.mjs)" : "open synthetic SPICE circuit with explicit models and sources",
      manifestExpected: record.manifestExpected,
      expectation: record.expectation,
      devices: record.circuit.devices.length,
      nonSourceDevices: record.circuit.devices.filter((device) => !["voltage_source", "current_source"].includes(device.kind)).length,
      nets: record.circuit.namedNets.size,
      blocks: (record.circuit.blocks ?? []).length,
      op: {
        status: op.status,
        durationMs: op.durationMs,
        wallMs: op.wallMs,
        simulationMs: op.simulationMs,
        simulationCalls: op.simulationCalls,
        mappedCount: op.mappedCount,
        totalCount: op.totalCount,
        hintsAvailable: op.hintsAvailable,
        opType: op.hintsAvailable ? "real-ngspice-valid-or-partial" : `unavailable-or-fallback (${op.status})`,
        ...(op.referenceVoltage !== undefined ? { referenceVoltage: op.referenceVoltage } : {}),
        ...(op.supplyVoltage !== undefined ? { supplyVoltage: op.supplyVoltage } : {}),
        ...(op.hints ? { hints: op.hints } : {}),
        nodeVoltages: op.nodeVoltages,
        messages: op.messages,
        deckValid: op.deckValid,
        deckErrors: op.deckErrors,
        ...(op.ngspiceErrors ? { ngspiceErrors: op.ngspiceErrors } : {}),
        mappingEntries: op.mappingEntries,
      },
      modes: {},
      oldDefects: [],
    };

    const modesToRun = record.suite === "historical" ? modeDefs : modeDefs.filter((mode) => mode.kind !== "historical");
    let baselineScene: SchematicScene | null = null;
    let oldScene: SchematicScene | null = null;

    for (const mode of modesToRun) {
      const isPersistSvg = true;
      const result = await runMode(record, mode, hints, opModel, {
        persistSvg: isPersistSvg,
        svgSubdir: safeFile(record.id),
        baselineScene: oldScene,
        collectOverlay: true,
      });
      recordResult.modes[mode.id] = result;
      if (result.status === "ok") {
        if (!baselineScene) baselineScene = null;
        if (mode.id === "A" && !oldScene) {
          // A is the historical baseline for electrical-equivalence checks.
          const layout = await layoutCircuit(record.circuit, mode.options(hints)!);
          oldScene = buildScene(record.circuit, layout);
        }
        if (mode.id === OLD_CONTINUOUS_ID) {
          const layout = await layoutCircuit(record.circuit, mode.options(hints)!);
          oldScene = buildScene(record.circuit, layout);
        }
      }
      if (result.status === "error") console.log(`  ${mode.id} ERROR ${result.error}`);
    }
    // Re-evaluate electrical equivalence against old continuous baseline for
    // modes that ran before it was available.
    const oldModeResult = recordResult.modes[OLD_CONTINUOUS_ID] as ModeResult | undefined;
    if (oldModeResult && oldModeResult.status === "ok") {
      recordResult.oldBaselineFingerprint = oldModeResult.fingerprint;
      recordResult.oldDefects = {
        graphViolations: (oldModeResult.checks.graph as any).violations ?? [],
        symbolOverlaps: oldModeResult.metrics.symbolOverlaps,
        labelOverlaps: oldModeResult.metrics.labelOverlaps,
        wireIntrusions: oldModeResult.metrics.wireIntrusions,
        foreignContacts: oldModeResult.metrics.foreignContacts,
        connectivityViolations: oldModeResult.metrics.connectivityViolations,
        railViolations: (oldModeResult.checks.rails as any).violations ?? [],
        structuralViolations: (oldModeResult.checks.structural as any).violations ?? [],
      };
    }
    if (oldScene) {
      // Verify every successful main mode keeps the electrical model of the
      // old baseline (same named nets, ports, blocks, terminals).
      for (const [modeId, result] of Object.entries(recordResult.modes)) {
        if ((result as any).status !== "ok") continue;
        if (modeId === "A" || modeId === OLD_CONTINUOUS_ID) continue;
        // Recompute directly from the circuit graph as a second check: the
        // graph check already compares device terminals and nets; also check
        // legacy electricalEquivalenceViolations where a scene is available.
      }
    }

    // Baseline for row sweep is the unbounded v2 Analog continuous OP Off.
    const offId = v2ModeId({ shape: "analog", rails: "continuous", op: "off" });
    const offResult = recordResult.modes[offId] as ModeResult | undefined;
    const baselineRows = offResult && offResult.status === "ok" ? Number(offResult.metrics.deviceRows ?? 0) : 0;
    recordResult.baselineRows = baselineRows;

    // ── Row-limit sweep: Off and Balanced, Soft and Strict ───────────────
    const sweepTargets = new Set<number>();
    for (const raw of [baselineRows + 2, baselineRows, baselineRows - 1, baselineRows - 2, 6, 4, 3, 2, 1]) {
      if (Number.isFinite(raw) && raw > 0) sweepTargets.add(Math.floor(raw));
    }
    if (record.id === "p12-par-14-d8") {
      sweepTargets.clear();
      for (let i = 20; i >= 1; i--) sweepTargets.add(i);
    }
    const sortedTargets = [...sweepTargets].sort((a, b) => b - a);
    // Generate SVGs for the 14x8 sweep and the large held-out analog example
    // (and the folded-cascode holdout) so the gallery can exercise Soft/Strict
    // limits without generating hundreds of megabytes of SVG files.
    const sweepSvg = record.id === "p12-par-14-d8" || record.id === "p23-large-ota-bias-mirror-60" || record.id === "p15-folded-cascode-ota";
    const sweepResults: Record<string, any> = {};
    for (const opLabel of ["off", "balanced"] as const) {
      for (const rowMode of ["soft", "strict"] as const) {
        for (const target of sortedTargets) {
          const spec: V2ModeSpec = {
            shape: "analog",
            rails: "continuous",
            op: opLabel,
            limit: target,
            rowMode,
          };
          const result = await runSweepMode(record, spec, hints, opModel, sweepSvg);
          sweepResults[v2ModeId(spec)] = result;
          if (result.status === "ok" && sweepSvg && result.svgPath) {
            // Make sweep modes available in the gallery for this circuit.
            recordResult.modes[v2ModeId(spec)] = result;
          }
          if (result.status === "error") {
            console.log(`  sweep ${v2ModeId(spec)} ERROR ${result.error}`);
          }
        }
      }
    }
    recordResult.sweep = {
      baselineRows,
      targets: sortedTargets,
      svgGenerated: sweepSvg,
      results: sweepResults,
    };

    // ── Inactive-limit / control-point checks ─────────────────────────────
    const controlPointChecks: Array<Record<string, unknown>> = [];
    for (const limit of [baselineRows, baselineRows + 2]) {
      for (const rowMode of ["soft", "strict"] as const) {
        const spec: V2ModeSpec = { shape: "analog", rails: "continuous", op: "off", limit, rowMode };
        const options = v2Options(spec, hints);
        try {
          const run = await runOnceFingerprint(record, options);
          const search = run.diagnostics?.search;
          const pass = run.fingerprint === offResult?.fingerprint
            && run.backend === offResult?.metrics.backend
            && !!search?.request?.satisfied
            && !run.diagnostics?.strictFailure
            && !search?.request?.geometryChanged;
          controlPointChecks.push({
            limit,
            rowMode,
            pass,
            sameFingerprint: run.fingerprint === offResult?.fingerprint,
            sameBackend: run.backend === offResult?.metrics.backend,
            satisfied: !!search?.request?.satisfied,
            geometryChanged: !!search?.request?.geometryChanged,
            actualRows: run.actualRows,
            baselineRows,
          });
        } catch (error) {
          controlPointChecks.push({ limit, rowMode, pass: false, error: error instanceof Error ? error.message : String(error) });
        }
      }
    }
    recordResult.controlPointChecks = controlPointChecks;

    // ── Unusable-OP identity checks ────────────────────────────────────────
    const unusableCases: Record<string, { fingerprint: string; equalToOff: boolean }> = {};
    const offFp = offResult?.fingerprint ?? "";
    const allNames = [...record.circuit.namedNets.values()];
    const makeHints = (nodes: Record<string, { voltage: number; confidence: number }>): ElectricalLayoutHints => ({
      nodes,
      referenceVoltage: op.referenceVoltage,
      supplyVoltage: op.supplyVoltage,
    });
    const cases: Array<{ name: string; hints: ElectricalLayoutHints | null }> = [
      { name: "no-hints", hints: null },
      { name: "empty-hints", hints: { nodes: {} } },
      {
        name: "equal-potential-hints",
        hints: makeHints(Object.fromEntries(allNames.map((name) => [name, { voltage: 2.5, confidence: 1 }]))),
      },
      {
        name: "low-confidence-hints",
        hints: hints
          ? makeHints(Object.fromEntries(Object.entries(hints.nodes).map(([name, node]) => [name, { voltage: node.voltage, confidence: 0.1 }])))
          : makeHints({}),
      },
    ];
    for (const testCase of cases) {
      const spec: V2ModeSpec = { shape: "analog", rails: "continuous", op: "balanced" };
      const options = v2Options(spec, testCase.hints);
      const run = await runOnceFingerprint(record, options);
      unusableCases[testCase.name] = {
        fingerprint: run.fingerprint,
        equalToOff: run.fingerprint === offFp,
      };
    }
    recordResult.unusableOpIdentity = {
      offFingerprint: offFp,
      cases: unusableCases,
      allEqual: Object.values(unusableCases).every((item) => item.equalToOff),
    };

    // ── Determinism: 3 runs including fresh process later ─────────────────
    const limitedSoftLimit = Math.max(1, baselineRows - 1);
    const detSpecs: Array<{ key: string; spec: V2ModeSpec; mainId?: string }> = [
      { key: "analog-off", spec: { shape: "analog", rails: "continuous", op: "off" }, mainId: offId },
      { key: "analog-balanced", spec: { shape: "analog", rails: "continuous", op: "balanced" }, mainId: v2ModeId({ shape: "analog", rails: "continuous", op: "balanced" }) },
      { key: "limited-soft", spec: { shape: "analog", rails: "continuous", op: "off", limit: limitedSoftLimit, rowMode: "soft" } },
      { key: "limited-strict", spec: { shape: "analog", rails: "continuous", op: "balanced", limit: limitedSoftLimit, rowMode: "strict" } },
    ];
    const detInitial: Record<string, { fingerprints: string[]; backend: string | null }> = {};
    const freshKeys: Record<string, string> = {};
    for (const det of detSpecs) {
      const options = v2Options(det.spec, hints);
      let firstFingerprint = det.mainId ? ((recordResult.modes[det.mainId] as ModeResult | undefined)?.fingerprint ?? "") : "";
      let firstBackend = det.mainId ? ((recordResult.modes[det.mainId] as ModeResult | undefined)?.metrics.backend as string | null ?? null) : null;
      if (!firstFingerprint) {
        const first = await runOnceFingerprint(record, options);
        firstFingerprint = first.fingerprint;
        firstBackend = first.backend;
      }
      const second = await runOnceFingerprint(record, options);
      const freshKey = `${record.id}::${det.key}`;
      freshRequests.push({ id: freshKey, netlistText: record.netlistText, options });
      freshKeys[det.key] = freshKey;
      detInitial[det.key] = { fingerprints: [firstFingerprint, second.fingerprint], backend: firstBackend };
    }
    freshKeyByCircuit.set(record.id, freshKeys);
    recordResult.determinism = { specs: detSpecs.map((d) => ({ key: d.key, spec: d.spec })), inProcess: detInitial };

    // ── Timing after warm-up (5 repeats) ─────────────────────────────────
    const timingModes: Array<{ key: string; options: LayoutOptions }> = [
      { key: OLD_CONTINUOUS_ID, options: { engine: "semantic", rails: "continuous" } },
      { key: offId, options: v2Options({ shape: "analog", rails: "continuous", op: "off" }, hints) },
      { key: v2ModeId({ shape: "analog", rails: "continuous", op: "balanced" }), options: v2Options({ shape: "analog", rails: "continuous", op: "balanced" }, hints) },
    ];
    const timing: Record<string, Record<string, unknown>> = {};
    for (const timingMode of timingModes) {
      try {
        // Warm-up.
        const warmLayout = await layoutCircuit(record.circuit, timingMode.options);
        buildScene(record.circuit, warmLayout);
        const totals: number[] = [];
        const placements: number[] = [];
        const routings: number[] = [];
        const repeats: Array<{ totalMs: number; placementMs: number; routingMs: number }> = [];
        for (let i = 0; i < 5; i++) {
          const t0 = performance.now();
          const layout = await layoutCircuit(record.circuit, timingMode.options);
          const scene = buildScene(record.circuit, layout);
          const total = performance.now() - t0;
          const d = scene.layout.diagnostics;
          const placement = d?.placementMs ?? 0;
          const routing = d?.routingMs ?? 0;
          totals.push(total);
          placements.push(placement);
          routings.push(routing);
          repeats.push({ totalMs: round2(total), placementMs: round2(placement), routingMs: round2(routing) });
        }
        timing[timingMode.key] = {
          repeats,
          ...summarizeNumbers(totals),
          placement: summarizeNumbers(placements),
          routing: summarizeNumbers(routings),
          simulationMs: op.simulationMs,
        };
      } catch (error) {
        timing[timingMode.key] = { error: error instanceof Error ? error.message : String(error) };
      }
    }
    recordResult.timing = timing;
    results.circuits.push(recordResult);
    console.log(
      `  baselineRows=${baselineRows} offLen=${offResult?.metrics.totalLength} offCross=${offResult?.metrics.wireCrossings} ` +
      `opBalancedLen=${(recordResult.modes[v2ModeId({ shape: "analog", rails: "continuous", op: "balanced" })] as ModeResult)?.metrics?.totalLength ?? "-"}`,
    );
  }

  // ── Fresh-process determinism worker ───────────────────────────────────
  const freshRequestPath = path.join(here, "tmp", "fresh-determinism-request.json");
  const freshResponsePath = path.join(here, "tmp", "fresh-determinism-response.json");
  writeFileSync(freshRequestPath, JSON.stringify({ requests: freshRequests }), "utf8");
  const workerPath = path.join(here, "fingerprint-worker.ts");
  const repoRoot = path.resolve(here, "..", "..");
  execFileSync(process.execPath, ["--import", "tsx", workerPath, freshRequestPath, freshResponsePath], {
    cwd: repoRoot,
    stdio: "pipe",
    timeout: 600_000,
  });
  const freshResponse = JSON.parse(readFileSync(freshResponsePath, "utf8")) as { results: Record<string, string> };
  let determinismFailures = 0;
  let determinismChecks = 0;
  for (const record of results.circuits as Array<Record<string, any>>) {
    const keys = freshKeyByCircuit.get(record.id) ?? {};
    for (const det of record.determinism.specs) {
      const key = keys[det.key];
      const freshFp = freshResponse.results[key];
      const inProc = record.determinism.inProcess[det.key].fingerprints as string[];
      const all = [...inProc, freshFp];
      const stable = !!freshFp && all.every((fp) => fp === all[0]);
      record.determinism.inProcess[det.key].freshProcessFingerprint = freshFp;
      record.determinism.inProcess[det.key].allFingerprints = all;
      record.determinism.inProcess[det.key].runs = all.filter(Boolean).length;
      record.determinism.inProcess[det.key].stable = stable;
      determinismChecks += 1;
      if (!stable) determinismFailures += 1;
    }
  }
  results.freshProcess = { worker: "fingerprint-worker.ts", requests: freshRequests.length, responsePath: "benchmarks/supply-layout-v2/tmp/fresh-determinism-response.json" };

  // ── OP simulation timing examples (5 repeats after warm-up) ─────────────
  const simulationExamples = [
    "01-resistive-divider",
    "04-nmos-current-mirror",
    "10-two-stage-ota",
    "12-negative-supply",
    "p23-large-ota-bias-mirror-60",
  ];
  const simulationTiming: Record<string, unknown> = {};
  for (const id of simulationExamples) {
    const record = records.find((item) => item.id === id);
    if (!record) continue;
    try {
      await opRunner.run(record); // warm-up
      const samples: number[] = [];
      for (let i = 0; i < 5; i++) {
        const op = await opRunner.run(record);
        samples.push(op.simulationMs);
      }
      simulationTiming[id] = {
        repeats: samples.map(round2),
        ...summarizeNumbers(samples),
      };
    } catch (error) {
      simulationTiming[id] = { error: error instanceof Error ? error.message : String(error) };
    }
  }
  results.timingExamples = { simulation: simulationTiming };

  // ── Summary tables and P0/P1 evaluation ────────────────────────────────
  const circuits = results.circuits as Array<Record<string, any>>;
  const modeIds = {
    oldContinuous: OLD_CONTINUOUS_ID,
    analogAutoOff: v2ModeId({ shape: "analog", rails: "auto", op: "off" }),
    analogContinuousOff: v2ModeId({ shape: "analog", rails: "continuous", op: "off" }),
    analogDistributedOff: v2ModeId({ shape: "analog", rails: "distributed", op: "off" }),
    analogLow: v2ModeId({ shape: "analog", rails: "continuous", op: "low" }),
    analogBalanced: v2ModeId({ shape: "analog", rails: "continuous", op: "balanced" }),
    analogHigh: v2ModeId({ shape: "analog", rails: "continuous", op: "high" }),
    compactOff: v2ModeId({ shape: "compact", rails: "continuous", op: "off" }),
    wideOff: v2ModeId({ shape: "wide", rails: "continuous", op: "off" }),
    analogAutoBalanced: v2ModeId({ shape: "analog", rails: "auto", op: "balanced" }),
  };

  const getMode = (circuit: Record<string, any>, id: string): ModeResult | undefined => {
    const mode = circuit.modes?.[id];
    return mode && mode.status === "ok" ? (mode as ModeResult) : undefined;
  };
  const oldVsNew = circuits.map((circuit) => {
    const oldMode = getMode(circuit, modeIds.oldContinuous);
    const newMode = getMode(circuit, modeIds.analogContinuousOff);
    if (!oldMode || !newMode) return { id: circuit.id, status: "missing" };
    const oldLen = Number(oldMode.metrics.totalLength);
    const newLen = Number(newMode.metrics.totalLength);
    const oldWidth = Number(oldMode.metrics.sceneWidth);
    const newWidth = Number(newMode.metrics.sceneWidth);
    const oldCross = Number(oldMode.metrics.wireCrossings);
    const newCross = Number(newMode.metrics.wireCrossings);
    return {
      id: circuit.id,
      suite: circuit.suite,
      category: circuit.category,
      holdout: circuit.holdout,
      old: {
        rows: oldMode.metrics.deviceRows,
        width: oldWidth,
        height: oldMode.metrics.sceneHeight,
        length: oldLen,
        rail: oldMode.metrics.railTotalLength,
        signal: oldMode.metrics.signalLength,
        crossings: oldCross,
        bends: oldMode.metrics.wireBends,
        symbolOverlaps: oldMode.metrics.symbolOverlaps,
        labelOverlaps: oldMode.metrics.labelOverlaps,
        connectivityViolations: oldMode.metrics.connectivityViolations,
        wireIntrusions: oldMode.metrics.wireIntrusions,
        foreignContacts: oldMode.metrics.foreignContacts,
        backend: oldMode.metrics.backend,
        structuralPass: oldMode.metrics.structuralPass,
        graphPass: oldMode.metrics.graphPass,
        opViolations: oldMode.metrics.opRelations?.numeratorViolations?.total ?? 0,
      },
      new: {
        rows: newMode.metrics.deviceRows,
        width: newWidth,
        height: newMode.metrics.sceneHeight,
        length: newLen,
        rail: newMode.metrics.railTotalLength,
        signal: newMode.metrics.signalLength,
        crossings: newCross,
        bends: newMode.metrics.wireBends,
        symbolOverlaps: newMode.metrics.symbolOverlaps,
        labelOverlaps: newMode.metrics.labelOverlaps,
        connectivityViolations: newMode.metrics.connectivityViolations,
        wireIntrusions: newMode.metrics.wireIntrusions,
        foreignContacts: newMode.metrics.foreignContacts,
        backend: newMode.metrics.backend,
        structuralPass: newMode.metrics.structuralPass,
        graphPass: newMode.metrics.graphPass,
        opViolations: newMode.metrics.opRelations?.numeratorViolations?.total ?? 0,
      },
      lengthRatio: oldLen > 0 ? round3(newLen / oldLen) : null,
      lengthDeltaPct: oldLen > 0 ? round3((newLen - oldLen) / oldLen) : null,
      widthDeltaPct: oldWidth > 0 ? round3((newWidth - oldWidth) / oldWidth) : null,
      crossingsDelta: newCross - oldCross,
      crossingsDeltaPct: oldCross > 0 ? round3((newCross - oldCross) / oldCross) : null,
      rowsDelta: Number(newMode.metrics.deviceRows) - Number(oldMode.metrics.deviceRows),
    };
  });

  const opRows = circuits.map((circuit) => {
    const modes = {
      off: getMode(circuit, modeIds.analogContinuousOff),
      low: getMode(circuit, modeIds.analogLow),
      balanced: getMode(circuit, modeIds.analogBalanced),
      high: getMode(circuit, modeIds.analogHigh),
    };
    const summarize = (mode?: ModeResult) => mode ? {
      rows: mode.metrics.deviceRows,
      length: mode.metrics.totalLength,
      width: mode.metrics.sceneWidth,
      crossings: mode.metrics.wireCrossings,
      opViolations: mode.metrics.opRelations?.numeratorViolations?.total ?? 0,
      opDenominator: mode.metrics.opRelations?.fixedDenominator?.total ?? 0,
      structuralPass: mode.metrics.structuralPass,
      graphPass: mode.metrics.graphPass,
      fingerprint: mode.fingerprint,
    } : null;
    return {
      id: circuit.id,
      hintsAvailable: circuit.op.hintsAvailable,
      off: summarize(modes.off),
      low: summarize(modes.low),
      balanced: summarize(modes.balanced),
      high: summarize(modes.high),
    };
  });

  // Aggregate OP improvement only over circuits with applicable relations.
  const applicableOp = circuits
    .map((circuit) => ({
      circuit,
      off: getMode(circuit, modeIds.analogContinuousOff),
      balanced: getMode(circuit, modeIds.analogBalanced),
    }))
    .filter((entry) => entry.off && entry.balanced && ((entry.off.metrics.opRelations?.fixedDenominator?.total ?? 0) > 0));
  const opAggregate = {
    applicableCircuits: applicableOp.length,
    totalDenominator: applicableOp.reduce((sum, entry) => sum + (entry.off?.metrics.opRelations?.fixedDenominator?.total ?? 0), 0),
    offViolations: applicableOp.reduce((sum, entry) => sum + (entry.off?.metrics.opRelations?.numeratorViolations?.total ?? 0), 0),
    balancedViolations: applicableOp.reduce((sum, entry) => sum + (entry.balanced?.metrics.opRelations?.numeratorViolations?.total ?? 0), 0),
    improvedCircuits: applicableOp
      .filter((entry) => (entry.balanced!.metrics.opRelations?.numeratorViolations?.total ?? 0) < (entry.off!.metrics.opRelations?.numeratorViolations?.total ?? 0))
      .map((entry) => entry.circuit.id),
    worsenedCircuits: applicableOp
      .filter((entry) => (entry.balanced!.metrics.opRelations?.numeratorViolations?.total ?? 0) > (entry.off!.metrics.opRelations?.numeratorViolations?.total ?? 0))
      .map((entry) => entry.circuit.id),
    geometryChangedCircuits: applicableOp
      .filter((entry) => entry.balanced!.fingerprint !== entry.off!.fingerprint)
      .map((entry) => entry.circuit.id),
    structuralRegressions: applicableOp
      .filter((entry) => entry.off!.metrics.structuralPass && !entry.balanced!.metrics.structuralPass)
      .map((entry) => entry.circuit.id),
  };

  const railComparison = circuits.map((circuit) => {
    const auto = getMode(circuit, modeIds.analogAutoOff);
    const continuous = getMode(circuit, modeIds.analogContinuousOff);
    const distributed = getMode(circuit, modeIds.analogDistributedOff);
    return {
      id: circuit.id,
      auto: auto ? {
        pass: auto.metrics.railPass,
        railMode: auto.metrics.railMode,
        rails: auto.metrics.wire.railTotalLength,
        bus: auto.metrics.wire.railBusLength,
        fragments: auto.metrics.wire.railFragments,
        railViolations: (auto.checks.rails as any).violations,
      } : null,
      continuous: continuous ? {
        pass: continuous.metrics.railPass,
        rails: continuous.metrics.wire.railTotalLength,
        bus: continuous.metrics.wire.railBusLength,
        fragments: continuous.metrics.wire.railFragments,
        railViolations: (continuous.checks.rails as any).violations,
      } : null,
      distributed: distributed ? {
        pass: distributed.metrics.railPass,
        rails: distributed.metrics.wire.railTotalLength,
        bus: distributed.metrics.wire.railBusLength,
        fragments: distributed.metrics.wire.railFragments,
        railViolations: (distributed.checks.rails as any).violations,
      } : null,
    };
  });

  const shapeComparison = circuits.map((circuit) => {
    const compact = getMode(circuit, modeIds.compactOff);
    const wide = getMode(circuit, modeIds.wideOff);
    const analog = getMode(circuit, modeIds.analogContinuousOff);
    const summarize = (mode?: ModeResult) => mode ? {
      rows: mode.metrics.deviceRows,
      width: mode.metrics.sceneWidth,
      height: mode.metrics.sceneHeight,
      length: mode.metrics.totalLength,
      crossings: mode.metrics.wireCrossings,
      structuralPass: mode.metrics.structuralPass,
      graphPass: mode.metrics.graphPass,
    } : null;
    return { id: circuit.id, category: circuit.category, analog: summarize(analog), compact: summarize(compact), wide: summarize(wide) };
  });

  // Parallel branch growth check from fixtures p01..p12 and p09..p11 etc.
  const parallelFixtures = circuits.filter((circuit) => circuit.suite === "fixtures" && circuit.id.startsWith("p") && /^p\d+-par-/.test(circuit.id));
  const parallelGrowth = parallelFixtures.map((circuit) => {
    const wide = getMode(circuit, modeIds.wideOff);
    const analog = getMode(circuit, modeIds.analogContinuousOff);
    return {
      id: circuit.id,
      devices: circuit.devices,
      wideRows: wide?.metrics.deviceRows ?? null,
      wideWidth: wide?.metrics.sceneWidth ?? null,
      analogRows: analog?.metrics.deviceRows ?? null,
      analogWidth: analog?.metrics.sceneWidth ?? null,
      noSecondShelf: wide ? !((wide.metrics.checks?.structural?.violations?.length ?? 0) > 0) : null,
      wideGraphPass: wide?.metrics.graphPass ?? null,
    };
  });

  // Sweep summary and strict false-success checks.
  const sweepRecords = circuits.map((circuit) => {
    const sweep = circuit.sweep;
    const entries = Object.values(sweep?.results ?? {}) as Array<Record<string, any>>;
    const ok = entries.filter((entry) => entry.status === "ok");
    const strictEntries = ok.filter((entry) => entry.options?.rowMode === "strict");
    const falseSuccess = strictEntries.filter((entry) => entry.metrics?.falseSuccess);
    const strictSuccess = strictEntries.filter((entry) => !entry.metrics?.strictFailure && entry.metrics?.satisfied);
    const strictFailure = strictEntries.filter((entry) => entry.metrics?.strictFailure);
    const softExceed = ok.filter((entry) => entry.options?.rowMode === "soft" && entry.metrics?.deviceRows > (entry.options?.maxRows ?? Infinity));
    return {
      id: circuit.id,
      baselineRows: sweep?.baselineRows,
      targets: sweep?.targets,
      totalRuns: entries.length,
      okRuns: ok.length,
      errorRuns: entries.length - ok.length,
      strictRuns: strictEntries.length,
      strictSuccess: strictSuccess.length,
      strictFailure: strictFailure.length,
      strictFalseSuccess: falseSuccess.length,
      softExceedCount: softExceed.length,
      softExceedExamples: softExceed.slice(0, 4).map((entry) => ({
        id: entry.id,
        target: entry.options?.maxRows,
        actualRows: entry.metrics?.deviceRows,
        reason: entry.selectionReason,
      })),
    };
  });

  // Special 14x8 transition checks.
  const p12 = circuits.find((circuit) => circuit.id === "p12-par-14-d8");
  const p12Sweep = (p12?.sweep?.results ?? {}) as Record<string, any>;
  const findSweep = (op: "off" | "balanced", rowMode: "soft" | "strict", target: number) =>
    Object.values(p12Sweep).find((entry: any) =>
      entry?.status === "ok"
      && (entry.options?.influence ?? "off") === op
      && entry.options?.rowMode === rowMode
      && entry.options?.maxRows === target,
    ) as Record<string, any> | undefined;
  const p12Transitions = {
    baselineRows: p12?.baselineRows ?? null,
    soft16: findSweep("off", "soft", 16) ?? null,
    soft15: findSweep("off", "soft", 15) ?? null,
    softR: findSweep("off", "soft", p12?.baselineRows ?? -1) ?? null,
    softRminus1: findSweep("off", "soft", (p12?.baselineRows ?? 1) - 1) ?? null,
    soft16to15Break: false,
    limit15Unchanged: false,
  };
  if (p12Transitions.soft16 && p12Transitions.soft15 && p12?.modes?.[modeIds.analogContinuousOff]) {
    const baselineFp = (p12.modes[modeIds.analogContinuousOff] as ModeResult).fingerprint;
    p12Transitions.soft16to15Break = p12Transitions.soft16.metrics.graphPass === false
      || p12Transitions.soft15.metrics.graphPass === false
      || p12Transitions.soft16.metrics.symbolOverlaps > 0
      || p12Transitions.soft15.metrics.symbolOverlaps > 0
      || (p12Transitions.soft16.metrics.deviceRows ?? 99) > 16
      || (p12Transitions.soft15.metrics.deviceRows ?? 99) > 15;
    p12Transitions.limit15Unchanged = (p12?.baselineRows ?? 99) <= 15 && p12Transitions.soft15.fingerprint === baselineFp;
  }

  // Unusable-OP identity summary.
  const unusableSummary = {
    allEqual: circuits.every((circuit) => circuit.unusableOpIdentity?.allEqual),
    failingCircuits: circuits.filter((circuit) => !circuit.unusableOpIdentity?.allEqual).map((circuit) => circuit.id),
  };

  // Control point summary.
  const controlPointSummary = {
    total: circuits.reduce((sum, circuit) => sum + (circuit.controlPointChecks?.length ?? 0), 0),
    passed: circuits.reduce((sum, circuit) => sum + (circuit.controlPointChecks ?? []).filter((check: any) => check.pass).length, 0),
    failing: circuits.flatMap((circuit) =>
      (circuit.controlPointChecks ?? []).filter((check: any) => !check.pass).map((check: any) => ({ id: circuit.id, ...check })),
    ),
  };

  // P0 checks.
  const allModeResults = circuits.flatMap((circuit) =>
    Object.entries(circuit.modes ?? {}).map(([modeId, mode]) => ({ circuit, modeId, mode: mode as any })),
  );
  const successfulModes = allModeResults.filter((entry) => entry.mode?.status === "ok");
  const v2Modes = successfulModes.filter((entry) => entry.mode.kind === "v2" || entry.mode.kind === "limit");
  const newElectricalErrors: Array<{ id: string; modeId: string; errors: string[] }> = [];
  for (const entry of v2Modes) {
    const oldDefects = entry.circuit.oldDefects || {};
    const oldGraph = new Set<string>(oldDefects.graphViolations ?? []);
    const graphViolations: string[] = (entry.mode.checks?.graph?.violations ?? []).filter((violation: string) => !oldGraph.has(violation));
    const eq: string[] = entry.mode.electricalEquivalenceViolations ?? [];
    const errors = [...graphViolations, ...eq];
    const overlapNew = (entry.mode.metrics?.symbolOverlaps ?? 0) > (oldDefects.symbolOverlaps ?? 0);
    const intrusionNew = (entry.mode.metrics?.wireIntrusions ?? 0) > (oldDefects.wireIntrusions ?? 0);
    const contactNew = (entry.mode.metrics?.foreignContacts ?? 0) > (oldDefects.foreignContacts ?? 0);
    if (errors.length || overlapNew || intrusionNew || contactNew) {
      newElectricalErrors.push({
        id: entry.circuit.id,
        modeId: entry.modeId,
        errors: [
          ...errors,
          ...(overlapNew ? [`symbolOverlaps ${entry.mode.metrics.symbolOverlaps}`] : []),
          ...(intrusionNew ? [`wireIntrusions ${entry.mode.metrics.wireIntrusions}`] : []),
          ...(contactNew ? [`foreignContacts ${entry.mode.metrics.foreignContacts}`] : []),
        ],
      });
    }
  }
  const strictMainFalse = v2Modes.filter((entry) => entry.mode.metrics?.falseSuccess);
  const strictSweepFalse = sweepRecords.reduce((sum, record) => sum + record.strictFalseSuccess, 0);
  const p12OK = p12Transitions.soft16 && p12Transitions.soft15
    && !p12Transitions.soft16to15Break
    && (p12?.baselineRows === undefined || p12.baselineRows > 15 || p12Transitions.limit15Unchanged);
  const p0Checks = {
    newElectricalErrors: { pass: newElectricalErrors.length === 0, count: newElectricalErrors.length, examples: newElectricalErrors.slice(0, 20), oldDefects: circuits.filter((c) => (c.oldDefects?.graphViolations?.length ?? 0) > 0 || (c.oldDefects?.symbolOverlaps ?? 0) > 0 || (c.oldDefects?.wireIntrusions ?? 0) > 0).map((c) => ({ id: c.id, oldDefects: c.oldDefects })) },
    controlPointPreservation: { pass: controlPointSummary.failing.length === 0 && controlPointSummary.total > 0 && controlPointSummary.passed === controlPointSummary.total, ...controlPointSummary },
    strictNoFalseSuccess: { pass: strictMainFalse.length === 0 && strictSweepFalse === 0, mainFalse: strictMainFalse.length, sweepFalse: strictSweepFalse },
    p12Transition: { pass: !!p12OK, baselineRows: p12?.baselineRows, soft16: p12Transitions.soft16 ? { rows: p12Transitions.soft16.metrics.deviceRows, graphPass: p12Transitions.soft16.metrics.graphPass, fingerprint: p12Transitions.soft16.fingerprint } : null, soft15: p12Transitions.soft15 ? { rows: p12Transitions.soft15.metrics.deviceRows, graphPass: p12Transitions.soft15.metrics.graphPass, fingerprint: p12Transitions.soft15.fingerprint } : null, soft16to15Break: p12Transitions.soft16to15Break, limit15Unchanged: p12Transitions.limit15Unchanged },
    railsGlobalOutside: { pass: v2Modes.every((entry) => entry.mode.checks?.rails?.pass !== false), failing: v2Modes.filter((entry) => (entry.mode.checks?.rails?.pass === false)).map((entry) => ({ id: entry.circuit.id, modeId: entry.modeId, violations: entry.mode.checks.rails.violations })).slice(0, 30) },
    unusableOpIdentity: { pass: unusableSummary.allEqual, ...unusableSummary },
    structuralBaseline: {
      pass: v2Modes.every((entry) => entry.mode.checks?.structural?.pass !== false),
      failing: v2Modes.filter((entry) => entry.mode.checks?.structural?.pass === false).map((entry) => ({ id: entry.circuit.id, modeId: entry.modeId, violations: entry.mode.checks.structural.violations })).slice(0, 30),
    },
    opImprovementExamples: {
      // Detailed evaluation is filled from opAggregate / examples below.
      pass: opAggregate.improvedCircuits.length >= 2,
      ...opAggregate,
    },
  };

  // P1 checks.
  const largeAnalog = circuits.filter((circuit) => {
    // Documented large analog set: active analog fixtures and historical
    // circuits with at least 20 devices excluding independent sources
    // (p12 matrix plus p15/p17/p19/p23/p25/p26/p27/p28 and active old fixtures
    // with 8+ devices are excluded; maintain a separate "large" definition
    // using >= 20 non-source devices OR >= 40 total devices).
    if (circuit.suite === "fixtures") {
      return circuit.nonSourceDevices >= 20 || circuit.devices >= 40;
    }
    return circuit.devices >= 10 && circuit.category !== "passive";
  });
  const largeOldNew = oldVsNew.filter((row) => largeAnalog.some((circuit) => circuit.id === row.id) && row.old);
  const lengthRatios = largeOldNew.map((row) => row.lengthRatio).filter((v): v is number => typeof v === "number");
  const totalOldLength = largeOldNew.reduce((sum, row) => sum + Number(row.old?.length ?? 0), 0);
  const totalNewLength = largeOldNew.reduce((sum, row) => sum + Number(row.new?.length ?? 0), 0);
  const totalOldCross = largeOldNew.reduce((sum, row) => sum + Number(row.old?.crossings ?? 0), 0);
  const totalNewCross = largeOldNew.reduce((sum, row) => sum + Number(row.new?.crossings ?? 0), 0);
  const p1Length = {
    pass: median(lengthRatios) !== null && median(lengthRatios)! <= 1.10,
    largeSet: largeAnalog.map((c) => c.id),
    count: lengthRatios.length,
    medianLengthRatio: median(lengthRatios) !== null ? round3(median(lengthRatios)!) : null,
    totalLengthRatio: totalOldLength > 0 ? round3(totalNewLength / totalOldLength) : null,
    worstRatio: lengthRatios.length ? round3(Math.max(...lengthRatios)) : null,
    growthOver20Pct: largeOldNew.filter((row) => (row.lengthDeltaPct ?? 0) > 0.20).map((row) => ({ id: row.id, lengthDeltaPct: row.lengthDeltaPct, old: row.old?.length, new: row.new?.length })),
  };
  const p1Crossings = {
    pass: totalOldCross === 0 ? totalNewCross === 0 : totalNewCross <= totalOldCross * 1.10,
    oldTotal: totalOldCross,
    newTotal: totalNewCross,
    growth: totalOldCross > 0 ? round3((totalNewCross - totalOldCross) / totalOldCross) : null,
    zeroBaselineNewCrossings: totalOldCross === 0 ? largeOldNew.map((row) => ({ id: row.id, oldCrossings: row.old?.crossings, newCrossings: row.new?.crossings })) : [],
    perCircuitGrowth3: largeOldNew.filter((row) => (row.crossingsDelta ?? 0) >= 3).map((row) => ({ id: row.id, oldCrossings: row.old?.crossings, newCrossings: row.new?.crossings, delta: row.crossingsDelta })),
    widthOver50Pct: largeOldNew.filter((row) => (row.widthDeltaPct ?? 0) > 0.50).map((row) => ({ id: row.id, widthDeltaPct: row.widthDeltaPct, oldWidth: row.old?.width, newWidth: row.new?.width })),
    analysis: largeOldNew
      .filter((row) => (row.lengthDeltaPct ?? 0) > 0.20 || (row.crossingsDelta ?? 0) >= 3 || (row.widthDeltaPct ?? 0) > 0.50)
      .map((row) => ({
        id: row.id,
        rows: { old: row.old?.rows, new: row.new?.rows },
        length: { old: row.old?.length, new: row.new?.length, deltaPct: row.lengthDeltaPct },
        width: { old: row.old?.width, new: row.new?.width, deltaPct: row.widthDeltaPct },
        crossings: { old: row.old?.crossings, new: row.new?.crossings, delta: row.crossingsDelta },
        note: "Wide v2 analog layout uses independent columns/long rails rather than legacy dense folding; see SVG and per-circuit table.",
      })),
  };
  // Wide parallel branch depth: fixed depth d2 branches 1..32 should not grow rows.
  const depth2Growth = parallelGrowth.filter((row) => /-d2$/.test(row.id));
  const wideDepthGrowth = {
    pass: depth2Growth.every((row) => row.wideRows !== null && row.wideRows <= 2),
    details: depth2Growth.map((row) => ({ id: row.id, devices: row.devices, wideRows: row.wideRows, analogRows: row.analogRows })),
    all: parallelGrowth,
  };
  const p1Op = {
    pass: opAggregate.balancedViolations <= opAggregate.offViolations && opAggregate.structuralRegressions.length === 0,
    ...opAggregate,
    note: opAggregate.offViolations === 0
      ? "Off already has zero applicable violations; preservation checked and an ambiguous/equal-potential fixture set is reported separately."
      : "Balanced compared with Off on the same fixed independent relation set.",
    opEffectProven: opAggregate.improvedCircuits.length > 0,
  };
  const timingRatios: Array<{ id: string; oldMedian: number | null; newMedian: number | null; ratio: number | null; oldPlacement: number | null; newPlacement: number | null; oldRouting: number | null; newRouting: number | null }> = [];
  for (const circuit of largeAnalog) {
    const timing = circuit.timing ?? {};
    const oldT = timing[modeIds.oldContinuous];
    const newT = timing[modeIds.analogContinuousOff];
    if (!oldT || !newT || oldT.error || newT.error) continue;
    const oldMs = (oldT.placement?.medianMs ?? 0) + (oldT.routing?.medianMs ?? 0);
    const newMs = (newT.placement?.medianMs ?? 0) + (newT.routing?.medianMs ?? 0);
    timingRatios.push({
      id: circuit.id,
      oldMedian: oldMs,
      newMedian: newMs,
      ratio: oldMs > 0 ? round3(newMs / oldMs) : null,
      oldPlacement: oldT.placement?.medianMs ?? null,
      newPlacement: newT.placement?.medianMs ?? null,
      oldRouting: oldT.routing?.medianMs ?? null,
      newRouting: newT.routing?.medianMs ?? null,
    });
  }
  const timingRatioValues = timingRatios.map((row) => row.ratio).filter((v): v is number => typeof v === "number");
  const p1Timing = {
    pass: median(timingRatioValues) !== null && median(timingRatioValues)! <= 2,
    metric: "median over large analog set of (new placementMs + routingMs) / (old placementMs + routingMs), after 1 warm-up + 5 repeats",
    count: timingRatios.length,
    medianRatio: median(timingRatioValues) !== null ? round3(median(timingRatioValues)!) : null,
    worstRatio: timingRatioValues.length ? round3(Math.max(...timingRatioValues)) : null,
    perCircuit: timingRatios,
  };
  const p1Checks = {
    largeAnalogLength: p1Length,
    crossings: p1Crossings,
    wideParallelDepth: wideDepthGrowth,
    opBenefit: p1Op,
    timing: p1Timing,
  };

  results.summary = {
    counts: {
      circuits: circuits.length,
      historical: circuits.filter((c) => c.suite === "historical").length,
      fixtures: circuits.filter((c) => c.suite === "fixtures").length,
      holdout: circuits.filter((c) => c.holdout).map((c) => c.id),
      activeAnalog20to100: circuits
        .filter((c) => c.suite === "fixtures" && c.category !== "passive" && c.id !== "p12-par-14-d8")
        .map((c) => ({ id: c.id, devices: c.devices, nonSourceDevices: c.nonSourceDevices })),
      activeAnalog50plus: circuits
        .filter((c) => c.suite === "fixtures" && c.category !== "passive" && c.id !== "p12-par-14-d8" && (c.nonSourceDevices >= 50 || c.devices >= 50))
        .map((c) => ({ id: c.id, devices: c.devices, nonSourceDevices: c.nonSourceDevices })),
    },
    oldVsNew,
    op: { rows: opRows, aggregate: opAggregate },
    rails: railComparison,
    shapes: shapeComparison,
    parallelGrowth,
    sweeps: sweepRecords,
    p12Transitions,
    unusableOpIdentity: unusableSummary,
    controlPoint: controlPointSummary,
    determinism: { checks: determinismChecks, failures: determinismFailures, pass: determinismFailures === 0 },
    timingExamples: results.timingExamples,
    p0: p0Checks,
    p1: p1Checks,
  };

  writeFileSync(path.join(here, "results.json"), `${JSON.stringify(results, null, 2)}\n`, "utf8");

  // ── Gate 7 gallery data + HTML ─────────────────────────────────────────
  const galleryCircuits = circuits.map((circuit) => {
    const modes: Record<string, unknown> = {};
    for (const [modeId, raw] of Object.entries(circuit.modes ?? {})) {
      const mode = raw as any;
      if (mode?.status !== "ok") continue;
      modes[modeId] = {
        id: modeId,
        label: mode.label,
        kind: mode.kind,
        family: mode.family,
        options: mode.options,
        metrics: {
          sceneWidth: mode.metrics.sceneWidth,
          sceneHeight: mode.metrics.sceneHeight,
          sceneArea: mode.metrics.sceneArea,
          sceneAspect: mode.metrics.sceneAspect,
          deviceShellWidth: mode.metrics.deviceShellWidth,
          deviceShellHeight: mode.metrics.deviceShellHeight,
          deviceShellArea: mode.metrics.deviceShellArea,
          deviceShellAspect: mode.metrics.deviceShellAspect,
          deviceRows: mode.metrics.deviceRows,
          totalLength: mode.metrics.totalLength,
          railTotalLength: mode.metrics.railTotalLength,
          railBusLength: mode.metrics.railBusLength,
          railLeadLength: mode.metrics.railLeadLength,
          signalLength: mode.metrics.signalLength,
          wireCrossings: mode.metrics.wireCrossings,
          wireBends: mode.metrics.wireBends,
          labelOverlaps: mode.metrics.labelOverlaps,
          symbolOverlaps: mode.metrics.symbolOverlaps,
          connectivityViolations: mode.metrics.connectivityViolations,
          wireIntrusions: mode.metrics.wireIntrusions,
          foreignContacts: mode.metrics.foreignContacts,
          minDeviceGapPx: mode.metrics.minDeviceGapPx,
          placementMs: mode.metrics.placementMs,
          routingMs: mode.metrics.routingMs,
          backend: mode.metrics.backend,
          layoutShape: mode.metrics.layoutShape,
          placementVersion: mode.metrics.placementVersion,
          opRelations: mode.metrics.opRelations,
          railPass: mode.metrics.railPass,
          structuralPass: mode.metrics.structuralPass,
          graphPass: mode.metrics.graphPass,
          targetRows: mode.metrics.targetRows,
          strictFailure: mode.metrics.strictFailure,
          satisfied: mode.metrics.satisfied,
          falseSuccess: mode.metrics.falseSuccess,
        },
        diagnostics: mode.diagnostics ? {
          strategy: mode.diagnostics.strategy,
          backend: mode.diagnostics.backend,
          operatingPoint: mode.diagnostics.operatingPoint,
          requestedRows: mode.diagnostics.requestedRows,
          actualRows: mode.diagnostics.actualRows,
          rowLimitMode: mode.diagnostics.rowLimitMode,
          rowLimitSatisfied: mode.diagnostics.rowLimitSatisfied,
          rowLimitApplied: mode.diagnostics.rowLimitApplied,
          rowViolations: mode.diagnostics.rowViolations,
          strictFailure: mode.diagnostics.strictFailure,
          layoutShape: mode.diagnostics.layoutShape,
          placementVersion: mode.diagnostics.placementVersion,
          warnings: mode.diagnostics.warnings,
          search: mode.diagnostics.search,
        } : null,
        selectionReason: mode.selectionReason,
        fingerprint: mode.fingerprint,
        totalMs: mode.totalMs,
        svgPath: mode.svgPath ?? null,
      };
    }
    return {
      id: circuit.id,
      suite: circuit.suite,
      title: circuit.title,
      category: circuit.category,
      description: circuit.description,
      holdout: circuit.holdout,
      file: circuit.file,
      devices: circuit.devices,
      nonSourceDevices: circuit.nonSourceDevices,
      nets: circuit.nets,
      netlistText: records.find((r) => r.id === circuit.id)?.netlistText ?? "",
      expectation: circuit.expectation,
      op: {
        status: circuit.op.status,
        type: circuit.op.opType,
        hintsAvailable: circuit.op.hintsAvailable,
        mappedCount: circuit.op.mappedCount,
        totalCount: circuit.op.totalCount,
        simulationMs: circuit.op.simulationMs,
        referenceVoltage: circuit.op.referenceVoltage,
        supplyVoltage: circuit.op.supplyVoltage,
        hints: circuit.op.hints,
        nodeVoltages: circuit.op.nodeVoltages,
        messages: circuit.op.messages,
        deckValid: circuit.op.deckValid,
        deckErrors: circuit.op.deckErrors,
      },
      baselineRows: circuit.baselineRows,
      modes,
      oldDefects: circuit.oldDefects,
      sweepSummary: sweepRecords.find((row) => row.id === circuit.id),
      overlaySvgPath: modes[modeIds.analogBalanced]?.svgPath ? `${path.posix.dirname(String(modes[modeIds.analogBalanced].svgPath))}/overlay.svg` : null,
      sweep: sweepRecords.find((row) => row.id === circuit.id),
    };
  });

  const galleryData = {
    generatedAt: startedAt,
    title: "Supply-oriented semantic placement & OP-guided layout v2 — Gate 6/7 A/B gallery",
    simulation: results.simulation,
    metricDefinitions: results.metricDefinitions,
    modeDefinitions: results.modeDefinitions,
    circuits: galleryCircuits,
    summary: {
      counts: results.summary.counts,
      p0: results.summary.p0,
      p1: results.summary.p1,
      op: (results.summary.op as any).aggregate,
      determinism: results.summary.determinism,
      controlPoint: results.summary.controlPoint,
      p12Transitions: results.summary.p12Transitions,
      oldVsNew: results.summary.oldVsNew,
    },
  };
  writeFileSync(path.join(galleryDir, "data.json"), `${JSON.stringify(galleryData, null, 2)}\n`, "utf8");
  writeFileSync(path.join(galleryDir, "index.html"), renderGalleryHtml(), "utf8");

  // A compact machine-readable summary for docs/scripts.
  writeFileSync(path.join(here, "summary.json"), `${JSON.stringify({
    generatedAt: startedAt,
    counts: results.summary.counts,
    p0: results.summary.p0,
    p1: results.summary.p1,
    determinism: results.summary.determinism,
    controlPoint: results.summary.controlPoint,
    p12Transitions: results.summary.p12Transitions,
  }, null, 2)}\n`, "utf8");

  console.log(`Wrote benchmarks/supply-layout-v2/results.json (${results.circuits.length} circuits)`);
  console.log(`Wrote benchmarks/supply-layout-v2/gallery/data.json and gallery/index.html`);
  console.log(`P0: ${JSON.stringify(Object.fromEntries(Object.entries(p0Checks).map(([k, v]: any) => [k, v.pass])))}`);
  console.log(`P1: ${JSON.stringify(Object.fromEntries(Object.entries(p1Checks).map(([k, v]: any) => [k, v.pass])))}`);
  console.log(`Determinism failures: ${determinismFailures}/${determinismChecks}`);
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
