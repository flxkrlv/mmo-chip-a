/**
 * Gate 8 benchmark runner for the op-guided layout feature.
 *
 * - Reads the 18 synthetic circuits listed in manifest.json.
 * - Runs each circuit's DC operating point with a REAL ngspice executable
 *   (eecircuit-engine WASM) through MMO-CHIP-A's `runOperatingPoint` runner,
 *   so node mapping, validation and reliability diagnostics are exercised too.
 * - Compares NetlistDraw layout modes A–G (including row budgets 3/4/6).
 * - Writes results.json and a self-contained local HTML gallery.
 *
 * Run from the repository root:
 *   npx tsx benchmarks/op-guided-layout/run.ts
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Simulation } from "eecircuit-engine";
import {
  buildScene,
  layoutCircuit,
  loadCircuit,
  renderSchematicSvg,
  type CircuitModel,
  type ElectricalLayoutHints,
  type SchematicScene,
} from "netlistdraw";
import { runOperatingPoint } from "../../frontend/src/lib/simulation/operatingPoint/runner";
import type { SimulationResult } from "../../frontend/src/lib/simulation/types";
import {
  BENCHMARK_MODES,
  buildBenchmarkModeOptions,
  buildElectricalLayoutHints,
  computeBenchmarkMetrics,
  electricalEquivalenceViolations,
  type BenchmarkMetrics,
  type BenchmarkModeSpec,
} from "../../frontend/src/lib/simulation/operatingPoint/layoutBenchmark";
import { renderGalleryHtml } from "./gallery";

interface ManifestCircuit {
  id: string;
  file: string;
  title: string;
  category: string;
  description: string;
  expected: string;
}

interface Manifest {
  suite: string;
  description: string;
  simulation: string;
  circuits: ManifestCircuit[];
}

const here = path.dirname(fileURLToPath(import.meta.url));
const round2 = (value: number) => Math.round(value * 100) / 100;

const METRIC_DEFINITIONS: Record<string, string> = {
  wireCrossings:
    "Perpendicular intersections between different-net merged wire segments that are not endpoint touches or junction dots; collinear overdraw is collapsed per net/track.",
  wireBends:
    "Same-net perpendicular merged wire segments where both segments end at the corner (L corners), counted after collinear overdraw collapse.",
  totalWireLength:
    "Sum of merged horizontal/vertical wire segment lengths across all nets in px; same-net collinear overdraw is collapsed.",
  bboxWidth: "LayoutResult.bbox.width reported by the NetlistDraw layout engine, px.",
  bboxHeight: "LayoutResult.bbox.height reported by the NetlistDraw layout engine, px.",
  aspectRatio: "bboxWidth / bboxHeight; 0 when height is 0.",
  placementRows:
    "layout.diagnostics.actualRows: semantic placement rows between rails, or clustered device rows for ELK/grid placement.",
  rowLimitViolations:
    "max(0, actualRows - requestedRows) from layout.diagnostics.rowViolations; 0 when no row budget was requested.",
  symbolOverlaps:
    "Number of intersecting pairs of oriented node bounding boxes (devices, power symbols, I/O and hierarchy blocks).",
  labelOverlaps:
    "Number of intersecting pairs of estimated text boxes from nodeLabels/labelPlacement and block name/port labels; text width is estimated as 0.6 x font size per character.",
  semanticGroupPreservation:
    "diagnostics.semanticGroupsPreserved / diagnostics.semanticGroups; null when no semantic group was recognized (e.g. ELK/grid baseline).",
  semanticGroups: "Number of recognized analog semantic groups reported by semantic placement (0 for non-semantic layouts).",
  semanticGroupsPreserved: "Number of recognized groups whose relative placement/alignment survived placement.",
  symmetryDeviationPx:
    "Mean pixel deviation across recognized symmetric structures: vertical spread of member centers for mirrors, input-pair vertical spread plus tail-centroid offset for differential pairs, and pair spreads plus midpoint offset for active loads; null when none recognized.",
  symmetryStructures: "Number of recognized symmetric structures included in symmetryDeviationPx.",
  voltageOrderEvaluated:
    "Number of devices whose principal current-carrying terminal pair has decisive real ngspice voltages and >1 px vertical pin separation.",
  voltageOrderInversions:
    "Of voltageOrderEvaluated pairs, count where the higher-voltage principal terminal is geometrically below the lower-voltage terminal (larger y); null when nothing was evaluated.",
  connectivityViolations:
    "Geometric visible-connectivity errors (missing device/anchors, diagonal wire, open/split net, foreign wire at pin, missing junction, wrong supply label) plus foreign-net wire contacts/shorts.",
  foreignContacts: "Different-net collinear overlaps or touching/junction contacts between wire segments.",
  wireIntrusions: "Wire segments passing through a node bounding box that does not own that net.",
  placementMs: "layout.diagnostics.placementMs reported by NetlistDraw for the mode, ms.",
  routingMs: "layout.diagnostics.routingMs reported by NetlistDraw for the mode, ms.",
  simulationMs:
    "Wall-clock time of the actual eecircuit-engine ngspice runSim() call for the circuit's single real DC operating-point acquisition, ms (0 when validation prevented simulation).",
  totalMs: "Wall-clock time of layoutCircuit + buildScene + metric computation for the selected mode, ms.",
};

function bridgeMode(spec: BenchmarkModeSpec) {
  return {
    id: spec.id,
    label: spec.label,
    group: spec.group,
    description: spec.description,
    ...(spec.engine ? { engine: spec.engine } : {}),
    ...(spec.influence ? { influence: spec.influence } : {}),
    ...(spec.maxRows !== undefined ? { maxRows: spec.maxRows } : {}),
    ...(spec.rowMode ? { rowMode: spec.rowMode } : {}),
    ...(spec.requiresHints ? { requiresHints: true } : {}),
  };
}

function sanitizedOptions(options: ReturnType<typeof buildBenchmarkModeOptions>) {
  if (!options) return undefined;
  return {
    ...(options.engine ? { engine: options.engine } : {}),
    ...(options.electricalHints?.influence ? { influence: options.electricalHints.influence } : {}),
    ...(options.verticalPlacement?.maxRows !== undefined
      ? {
        maxRows: options.verticalPlacement.maxRows,
        rowMode: options.verticalPlacement.mode ?? "soft",
      }
      : {}),
  };
}

function sanitizedDiagnostics(scene: SchematicScene) {
  const d = scene.layout.diagnostics;
  if (!d) return undefined;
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
    warnings: d.warnings,
    confidenceWarnings: d.confidenceWarnings,
    ...(d.strictFailure ? { strictFailure: true } : {}),
  };
}

function geometryFingerprint(scene: SchematicScene): string {
  return JSON.stringify({
    nodes: scene.nodes.map((node) => node.key),
    positions: scene.positions,
    orientations: scene.orientations,
    bbox: scene.layout.bbox,
    wires: [...scene.wires.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([net, wire]) => ({
        net,
        polylines: wire.polylines,
        junctions: wire.junctions,
      })),
  });
}

async function main() {
  const manifest = JSON.parse(
    readFileSync(path.join(here, "manifest.json"), "utf8"),
  ) as Manifest;

  const sim = new Simulation();
  await sim.start();
  let simulationMs = 0;
  let simulationCalls = 0;
  let lastErrors: string[] = [];

  const readSimErrors = (): string[] => {
    try {
      const raw = (sim as unknown as { getError?: () => unknown }).getError?.();
      if (Array.isArray(raw)) return raw.map(String).filter((item) => item.trim().length > 0);
      if (typeof raw === "string") return raw.split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
    } catch {
      /* ignore */
    }
    return [];
  };

  const runSimulation = async (netlist: string): Promise<SimulationResult> => {
    const startedAt = performance.now();
    try {
      sim.setNetList(netlist);
      const raw = (await sim.runSim()) as {
        header?: string;
        numPoints?: number;
        data?: Array<{ name?: string; type?: string; values?: ArrayLike<number> }>;
      };
      simulationMs = performance.now() - startedAt;
      simulationCalls += 1;
      lastErrors = readSimErrors();
      const data = (raw.data ?? []).map((entry) => ({
        name: String(entry.name ?? ""),
        type: String(entry.type ?? "notype") as SimulationResult["data"][number]["type"],
        values: Array.from(entry.values ?? [], (value) => Number(value)),
      }));
      if (!data.length) {
        throw new Error(`ngspice returned no data vectors${lastErrors.length ? `: ${lastErrors.join("; ")}` : ""}`);
      }
      const numPoints = typeof raw.numPoints === "number"
        ? raw.numPoints
        : (data[0]?.values.length ?? 0);
      return {
        header: String(raw.header ?? ""),
        numVariables: data.length,
        variableNames: data.map((entry) => entry.name),
        numPoints,
        dataType: "real",
        data,
      };
    } catch (error) {
      simulationMs = performance.now() - startedAt;
      simulationCalls += 1;
      lastErrors = readSimErrors();
      throw error;
    }
  };

  const results: {
    generatedAt: string;
    environment: Record<string, unknown>;
    simulation: string;
    modes: Array<Record<string, unknown>>;
    metricDefinitions: Record<string, string>;
    circuits: Array<Record<string, unknown>>;
    summary: Record<string, unknown>;
  } = {
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      ngspice: "eecircuit-engine WASM (ngspice-45.2)",
      netlistdraw: "local linked workspace package (feature/op-guided-layout)",
      mmoOperatingPointRunner: "frontend/src/lib/simulation/operatingPoint/runner.ts",
      voltagesNote:
        "All OP values come from real ngspice runs through MMO-CHIP-A runOperatingPoint; no synthetic potentials are used in benchmark results.",
    },
    simulation: manifest.simulation,
    modes: BENCHMARK_MODES.map(bridgeMode),
    metricDefinitions: METRIC_DEFINITIONS,
    circuits: [],
    summary: {},
  };

  const svgs: Record<string, Record<string, string>> = {};
  const overlays: Record<string, string> = {};
  const failures: string[] = [];

  for (const entry of manifest.circuits) {
    const netlistText = readFileSync(path.join(here, "circuits", path.basename(entry.file)), "utf8");
    const circuit: CircuitModel = loadCircuit(netlistText);
    console.log(`[${entry.id}] devices=${circuit.devices.length} blocks=${circuit.blocks.length} nets=${circuit.namedNets.size}`);

    simulationMs = 0;
    simulationCalls = 0;
    lastErrors = [];
    const opStartedAt = performance.now();
    const opResult = await runOperatingPoint({
      projectId: "op-guided-layout-benchmark",
      dieId: entry.id,
      scope: { kind: "full", name: entry.id },
      backend: "wasm",
      dutNetlist: netlistText,
      terminals: [],
      config: { mode: "customTestbench", excitations: [] },
      composedNetlist: netlistText,
      namedNets: circuit.namedNets,
      timeoutMs: 10_000,
      persist: false,
      deps: {
        // The benchmark drives eecircuit-engine's ngspice directly in Node,
        // so skip the browser WASM worker bootstrap/cancel hooks.
        initSimulation: async () => undefined,
        cancelSimulation: () => undefined,
        runSimulation: (netlist) => runSimulation(netlist),
        getErrors: async () => lastErrors,
        createId: () => `op-bench-${entry.id}`,
      },
    });
    const opWallMs = round2(performance.now() - opStartedAt);
    const snapshot = opResult.snapshot;
    const mapping = opResult.mapping;
    const messages = snapshot.diagnostics.messages.map((message) => ({
      code: message.code,
      severity: message.severity,
      message: message.message,
    }));
    // Only a valid/partial snapshot with at least one genuinely mapped signal
    // net may guide layout. An invalid deck's empty mapping still echoes the
    // reference node; that must not unlock OP-guided modes.
    const hasSignalMapping =
      (snapshot.status === "valid" || snapshot.status === "partial") &&
      mapping.entries.some((entry) => entry.status === "mapped");
    const hintsRecord = hasSignalMapping ? mapping.hints : {};
    const hints: ElectricalLayoutHints | null = Object.keys(hintsRecord).length > 0
      ? buildElectricalLayoutHints({
        nodes: hintsRecord,
        referenceVoltage: mapping.referenceVoltage,
        supplyVoltage: mapping.supplyVoltage,
      })
      : null;
    const hintsAvailable = !!hints && Object.keys(hints.nodes).length > 0;
    const op = {
      status: snapshot.status,
      durationMs: round2(snapshot.diagnostics.durationMs ?? opWallMs),
      wallMs: opWallMs,
      simulationMs: simulationCalls > 0 ? round2(simulationMs) : 0,
      simulationCalled: simulationCalls > 0,
      mappedCount: mapping.mappedCount,
      totalCount: mapping.totalCount,
      hintsAvailable,
      ...(mapping.referenceVoltage !== undefined ? { referenceVoltage: mapping.referenceVoltage } : {}),
      ...(mapping.supplyVoltage !== undefined ? { supplyVoltage: mapping.supplyVoltage } : {}),
      ...(hintsAvailable ? { hints: hints!.nodes } : {}),
      nodeVoltages: snapshot.nodeVoltages,
      ...(snapshot.deviceCurrents ? { deviceCurrents: snapshot.deviceCurrents } : {}),
      messages,
      ...(snapshot.diagnostics.ngspiceErrors?.length ? { ngspiceErrors: snapshot.diagnostics.ngspiceErrors } : {}),
      ...(snapshot.diagnostics.reliability ? { reliability: snapshot.diagnostics.reliability } : {}),
      deckValid: opResult.deckResult.valid,
      deckErrors: opResult.deckResult.errors.map((error) => error.message),
    };
    console.log(
      `  OP status=${op.status} sim=${op.simulationMs}ms hintedNets=${hintsAvailable ? Object.keys(hints!.nodes).length : 0}` +
      `${op.deckValid ? "" : ` invalid-deck: ${op.deckErrors.join("; ")}`}`,
    );

    const modes: Record<string, Record<string, unknown>> = {};
    let baselineScene: SchematicScene | null = null;
    let baselineDeterministic: boolean | null = null;
    svgs[entry.id] = {};

    for (const modeSpec of BENCHMARK_MODES) {
      const options = buildBenchmarkModeOptions(modeSpec, hints);
      if (!options) {
        modes[modeSpec.id] = {
          status: "skipped",
          reason: "No usable real ngspice operating point for hint-requiring mode.",
        };
        continue;
      }
      try {
        const startedAt = performance.now();
        const layout = await layoutCircuit(circuit, options);
        const scene = buildScene(circuit, layout);
        const metrics: BenchmarkMetrics = computeBenchmarkMetrics(scene, { hints });
        const totalMs = round2(performance.now() - startedAt);
        if (modeSpec.id === "A") {
          baselineScene = scene;
          const layoutAgain = await layoutCircuit(circuit, options);
          const sceneAgain = buildScene(circuit, layoutAgain);
          baselineDeterministic = geometryFingerprint(scene) === geometryFingerprint(sceneAgain);
        }
        const preservationViolations = baselineScene
          ? electricalEquivalenceViolations(baselineScene, scene)
          : [];
        svgs[entry.id][modeSpec.id] = renderSchematicSvg(scene, { theme: "dark" }).svg;
        if (modeSpec.id === "A" && hints) {
          overlays[entry.id] = renderSchematicSvg(scene, {
            theme: "dark",
            showNodeVoltages: true,
            electricalHints: hints,
          }).svg;
        }
        modes[modeSpec.id] = {
          status: "ok",
          options: sanitizedOptions(options),
          diagnostics: sanitizedDiagnostics(scene),
          metrics,
          totalMs,
          electricalEquivalenceViolations: preservationViolations,
        };
        console.log(
          `  ${modeSpec.id.padEnd(4)} rows=${metrics.placementRows} viol=${metrics.rowLimitViolations} ` +
          `cross=${metrics.wireCrossings} bends=${metrics.wireBends} len=${metrics.totalWireLength} ` +
          `conn=${metrics.connectivityViolations} metricsMs=${metrics.placementMs}/${metrics.routingMs} total=${totalMs}ms`,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        modes[modeSpec.id] = { status: "error", error: message };
        failures.push(`${entry.id} ${modeSpec.id}: ${message}`);
        console.log(`  ${modeSpec.id} ERROR ${message}`);
      }
    }
    if (baselineDeterministic === false) failures.push(`${entry.id}: baseline mode A is not deterministic`);

    results.circuits.push({
      id: entry.id,
      file: entry.file,
      title: entry.title,
      category: entry.category,
      description: entry.description,
      expected: entry.expected,
      source: "open synthetic SPICE circuit with explicit models and sources",
      op,
      baselineDeterministic,
      modes,
    });
  }

  // ── summary ────────────────────────────────────────────────────
  const numericKeys: Array<keyof BenchmarkMetrics> = [
    "wireCrossings",
    "wireBends",
    "totalWireLength",
    "bboxWidth",
    "bboxHeight",
    "aspectRatio",
    "placementRows",
    "rowLimitViolations",
    "symbolOverlaps",
    "labelOverlaps",
    "semanticGroupPreservation",
    "symmetryDeviationPx",
    "voltageOrderInversions",
    "connectivityViolations",
    "placementMs",
    "routingMs",
  ];
  const mean = (values: number[]) => values.length
    ? round2(values.reduce((sum, value) => sum + value, 0) / values.length)
    : null;
  const byMode: Record<string, Record<string, unknown>> = {};
  for (const modeSpec of BENCHMARK_MODES) {
    const ok: Array<{ circuit: Record<string, any>; metrics: BenchmarkMetrics }> = [];
    let skipped = 0;
    for (const circuit of results.circuits) {
      const mode = (circuit.modes as Record<string, any>)[modeSpec.id];
      if (mode?.status === "ok") ok.push({ circuit, metrics: mode.metrics });
      else if (mode?.status === "skipped") skipped += 1;
    }
    const means: Record<string, number | null> = {};
    const meanDeltaVsA: Record<string, number | null> = {};
    for (const key of numericKeys) {
      const values = ok
        .map(({ metrics }) => metrics[key])
        .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
      means[key] = mean(values);
      const deltas: number[] = [];
      for (const { circuit, metrics } of ok) {
        const baseline = (circuit.modes as Record<string, any>).A;
        if (!baseline || baseline.status !== "ok") continue;
        const baseValue = baseline.metrics[key];
        const value = metrics[key];
        if (typeof baseValue === "number" && typeof value === "number") deltas.push(value - baseValue);
      }
      meanDeltaVsA[key] = mean(deltas);
    }
    byMode[modeSpec.id] = {
      count: ok.length,
      skipped,
      means,
      meanDeltaVsA,
      totalConnectivityViolations: ok.reduce((sum, { metrics }) => sum + metrics.connectivityViolations, 0),
      totalRowLimitViolations: ok.reduce((sum, { metrics }) => sum + metrics.rowLimitViolations, 0),
      totalSymbolOverlaps: ok.reduce((sum, { metrics }) => sum + metrics.symbolOverlaps, 0),
      totalLabelOverlaps: ok.reduce((sum, { metrics }) => sum + metrics.labelOverlaps, 0),
      totalVoltageOrderInversions: ok.reduce((sum, { metrics }) => sum + (metrics.voltageOrderInversions ?? 0), 0),
      totalVoltageOrderEvaluated: ok.reduce((sum, { metrics }) => sum + metrics.voltageOrderEvaluated, 0),
    };
  }
  const allModeEntries = results.circuits.flatMap((circuit) =>
    Object.values((circuit.modes as Record<string, any>)),
  );
  const invariants = {
    circuits: results.circuits.length,
    baselineDeterministic: results.circuits.filter((circuit) => circuit.baselineDeterministic === true).length,
    nonDeterministicBaselines: results.circuits.filter((circuit) => circuit.baselineDeterministic === false).length,
    modeErrorCount: allModeEntries.filter((mode) => mode?.status === "error").length,
    modeSkippedCount: allModeEntries.filter((mode) => mode?.status === "skipped").length,
    totalConnectivityViolations: allModeEntries.reduce(
      (sum, mode) => sum + (mode?.status === "ok" ? mode.metrics.connectivityViolations : 0),
      0,
    ),
    totalElectricalPreservationViolations: allModeEntries.reduce(
      (sum, mode) => sum + (mode?.electricalEquivalenceViolations?.length ?? 0),
      0,
    ),
  };
  results.summary = { byMode, invariants };

  mkdirSync(path.join(here, "gallery"), { recursive: true });
  writeFileSync(path.join(here, "results.json"), `${JSON.stringify(results, null, 2)}\n`, "utf8");
  writeFileSync(
    path.join(here, "gallery", "index.html"),
    renderGalleryHtml({ results: results as unknown as Record<string, unknown>, svgs, overlays }),
    "utf8",
  );
  console.log("Wrote benchmarks/op-guided-layout/results.json");
  console.log("Wrote benchmarks/op-guided-layout/gallery/index.html");
  console.log(`Summary invariants: ${JSON.stringify(invariants)}`);
  if (failures.length > 0) {
    console.error(`Benchmark failures:\n  ${failures.join("\n  ")}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
