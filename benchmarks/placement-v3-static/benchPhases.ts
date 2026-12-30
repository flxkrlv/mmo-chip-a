/**
 * Gate E phases beyond the main comparison: timing, determinism, balanced OP
 * evidence, Wide branch floors and individual trigger evidence.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  buildScene,
  layoutCircuit,
  renderSchematicSvg,
  type CircuitModel,
  type LayoutOptions,
  type SchematicScene,
} from "netlistdraw";
import {
  evaluateOpRelations,
  buildOpRelationModel,
  geometryFingerprint,
  graphSceneCheck,
  structuralCheck,
  railCheck,
} from "../supply-layout-v2/independent";
import { buildFanoutAwareOpRelationModel } from "./fanoutRelations";
import {
  LEGACY_OPTIONS,
  RENDER_OPTIONS,
  V2_OPTIONS,
  V3_OPTIONS,
  WIDE_V3_OPTIONS,
  cleanNumber,
  diagTimings,
  round1,
  round2,
  runFull,
  type LimitedRun,
  type OpBundle,
  type RawMainRecord,
  type RawModeResult,
  type UniverseRecord,
} from "./benchLib";
import { here, repoRoot } from "./paths";

// ───────────────────────────── Timing ─────────────────────────────

export interface TimingMode {
  placementMs: number;
  routingMs: number;
  sumMs: number;
  wallMs: number;
  renderMs?: number;
  rows?: number;
}

export interface TimingCircuit {
  id: string;
  legacy: TimingMode;
  v2: TimingMode;
  v3: TimingMode;
}

export interface TimingRaw {
  ran: boolean;
  reason?: string;
  warmupRuns: number;
  repeats: number;
  renderRepeats: number;
  fixedIds: string[];
  circuits: TimingCircuit[];
}

export async function collectTiming(
  records: UniverseRecord[],
  criteria: any,
  log?: (msg: string) => void,
): Promise<TimingRaw> {
  const thresholds = criteria?.thresholds?.p1?.fixedLargeAnalog ?? {};
  const warmupRuns = Math.max(1, Number(thresholds.warmupRuns ?? 1));
  const repeats = Math.max(5, Number(thresholds.repeatsMin ?? 5));
  const renderRepeats = 3;
  const fixedIds: string[] = criteria?.sets?.largeAnalogFixed?.ids ?? [];
  const byId = new Map(records.map((r) => [r.id, r]));
  const selected = fixedIds.map((id) => byId.get(id)).filter((r): r is UniverseRecord => !!r);
  const circuits: TimingCircuit[] = [];
  const modes: Array<{ key: "legacy" | "v2" | "v3"; options: LayoutOptions }> = [
    { key: "legacy", options: LEGACY_OPTIONS },
    { key: "v2", options: V2_OPTIONS },
    { key: "v3", options: V3_OPTIONS },
  ];
  for (const record of selected) {
    const out: Record<string, TimingMode> = {};
    const scenes: Partial<Record<"legacy" | "v2" | "v3", SchematicScene>> = {};
    for (const m of modes) {
      let lastLayout: any = null;
      for (let w = 0; w < warmupRuns; w++) {
        lastLayout = await layoutCircuit(record.circuit, m.options);
        const scene = buildScene(record.circuit, lastLayout, { title: record.circuit.moduleName });
        if (w === warmupRuns - 1) scenes[m.key] = scene;
      }
      const placement: number[] = [];
      const routing: number[] = [];
      const sums: number[] = [];
      const walls: number[] = [];
      for (let i = 0; i < repeats; i++) {
        const started = performance.now();
        const layout = await layoutCircuit(record.circuit, m.options);
        buildScene(record.circuit, layout, { title: record.circuit.moduleName });
        const wall = performance.now() - started;
        const t = diagTimings(layout);
        placement.push(t.placementMs);
        routing.push(t.routingMs);
        sums.push(round2(t.placementMs + t.routingMs));
        walls.push(round2(wall));
      }
      const rows = (lastLayout?.diagnostics as any)?.actualRows;
      out[m.key] = {
        placementMs: round2(medianOrZero(placement)),
        routingMs: round2(medianOrZero(routing)),
        sumMs: round2(medianOrZero(sums)),
        wallMs: round2(medianOrZero(walls)),
        rows,
      };
    }
    // Renderer measured separately from layout/routing.
    for (const key of ["legacy", "v3"] as const) {
      const scene = scenes[key];
      if (!scene) continue;
      const renderOnce = () => {
        const started = performance.now();
        renderSchematicSvg(scene, { ...RENDER_OPTIONS, title: `${record.title} — ${key}` });
        return performance.now() - started;
      };
      renderOnce();
      const samples: number[] = [];
      for (let i = 0; i < renderRepeats; i++) samples.push(round2(renderOnce()));
      out[key].renderMs = round2(medianOrZero(samples));
    }
    circuits.push({ id: record.id, legacy: out.legacy, v2: out.v2, v3: out.v3 });
    log?.(`timing ${record.id}: legacy=${out.legacy.sumMs}ms v2=${out.v2.sumMs}ms v3=${out.v3.sumMs}ms`);
  }
  return { ran: circuits.length > 0, warmupRuns, repeats, renderRepeats, fixedIds, circuits };
}

function medianOrZero(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// ───────────────────────────── Determinism ─────────────────────────────

export interface DeterminismRaw {
  ran: boolean;
  error?: string;
  total: number;
  circuits: Array<{ id: string; main: string; secondInProcess: string; freshProcess: string; matchInProcess: boolean; matchFresh: boolean }>;
  mismatches: string[];
  pass: boolean;
}

export async function collectDeterminism(
  records: UniverseRecord[],
  rawMain: Record<string, RawMainRecord>,
  resultsDir: string,
  log?: (msg: string) => void,
): Promise<DeterminismRaw> {
  const selected = records.filter((r) => rawMain[r.id]?.modes?.v3?.status === "ok" && rawMain[r.id].modes.v3.fingerprint);
  const second: Record<string, string> = {};
  for (const record of selected) {
    const layout = await layoutCircuit(record.circuit, V3_OPTIONS);
    const scene = buildScene(record.circuit, layout, { title: record.circuit.moduleName });
    second[record.id] = geometryFingerprint(scene);
  }
  let fresh: Record<string, string> = {};
  let error: string | undefined;
  try {
    mkdirSync(resultsDir, { recursive: true });
    const reqPath = path.join(resultsDir, "determinism-request.json");
    const resPath = path.join(resultsDir, "determinism-response.json");
    const requests = selected.map((record) => ({
      id: record.id,
      netlistText: record.netlistText,
      options: V3_OPTIONS,
    }));
    writeFileSync(reqPath, JSON.stringify({ requests }), "utf8");
    const tsxCli = path.join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs");
    const worker = path.join(repoRoot, "benchmarks", "supply-layout-v2", "fingerprint-worker.ts");
    if (!existsSync(tsxCli) || !existsSync(worker)) throw new Error("tsx CLI or fingerprint worker missing");
    execFileSync(process.execPath, [tsxCli, worker, reqPath, resPath], {
      cwd: repoRoot,
      timeout: 900_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    fresh = JSON.parse(readFileSync(resPath, "utf8")).results ?? {};
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  const circuits: DeterminismRaw["circuits"] = [];
  const mismatches: string[] = [];
  for (const record of selected) {
    const main = rawMain[record.id].modes.v3.fingerprint!;
    const secondFp = second[record.id] ?? "";
    const freshFp = fresh[record.id] ?? "";
    const matchInProcess = main === secondFp;
    const matchFresh = main === freshFp;
    if (!matchInProcess || !matchFresh) mismatches.push(record.id);
    circuits.push({ id: record.id, main, secondInProcess: secondFp, freshProcess: freshFp, matchInProcess, matchFresh });
  }
  const pass = !error && selected.length > 0 && mismatches.length === 0 && circuits.every((c) => c.freshProcess.length > 0);
  log?.(`determinism: ${circuits.length} circuits, fresh=${error ? "error" : "ok"}, mismatches=${mismatches.length}`);
  return { ran: true, error, total: circuits.length, circuits, mismatches, pass };
}

// ───────────────────────────── Balanced OP ─────────────────────────────

export interface RelationEvalSummary {
  denominator: { local: number; branch: number; group: number; total: number };
  violations: { local: number; branch: number; group: number; total: number };
  violationsByCategory: Record<string, number>;
  violatedIds: string[];
  exclusions: Record<string, number>;
}

export interface BalancedModeSummary {
  status: "ok" | "error" | "n/a";
  error?: string;
  reason?: string;
  rows?: number;
  measuredSceneRows?: number;
  width?: number;
  height?: number;
  length?: number;
  crossings?: number;
  graphPass?: boolean;
  graphViolations?: string[];
  newGraphViolations?: string[];
  structuralPass?: boolean;
  structuralViolations?: string[];
  railPass?: boolean;
  railViolations?: string[];
  electricalEquivalenceViolations?: string[];
  newConcreteViolations?: string[];
  concreteViolationCount?: number;
  fingerprint?: string;
  influence?: string;
  operatingPoint?: string;
  newModel?: RelationEvalSummary;
  oldModel?: RelationEvalSummary;
}

export interface LowBalancedComparison {
  centroidDelta: { dx: number; dy: number };
  orientationChanged: string[];
  classification: {
    orientationChangedDevices: string[];
    unchangedOrientationPairChanges: number;
    rotationCoupledPairChanges: number;
    globalEffectProven: boolean;
    translationRemoved: boolean;
    sampleGlobalPairs: Array<Record<string, unknown>>;
  };
}

export interface BalancedCircuitRaw {
  id: string;
  op: {
    status: string;
    reason?: string;
    opStatus?: string;
    mappedCount?: number;
    totalCount?: number;
    referenceVoltage?: number;
    supplyVoltage?: number;
  };
  off: BalancedModeSummary;
  low: BalancedModeSummary;
  balanced: BalancedModeSummary;
  high: BalancedModeSummary;
  lowVsBalanced?: LowBalancedComparison;
}

export interface BalancedFixedRaw {
  ran: boolean;
  runnerAvailable: boolean;
  runnerError?: string;
  fixedIds: string[];
  circuits: Record<string, BalancedCircuitRaw>;
  p28?: Record<string, unknown>;
}

function evaluateModel(scene: SchematicScene, model: any): RelationEvalSummary {
  const ev = evaluateOpRelations(scene, model);
  const violated = ev.details.filter((d) => !d.satisfied).map((d) => String(d.id));
  return {
    denominator: ev.fixedDenominator,
    violations: ev.numeratorViolations,
    violationsByCategory: ev.violationsByCategory as Record<string, number>,
    violatedIds: violated,
    exclusions: ev.exclusions as Record<string, number>,
  };
}

function deviceGeometry(scene: SchematicScene, circuit: CircuitModel) {
  const keys = circuit.devices.map((d: any) => d.instanceName ?? String(d.id)).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const info: Record<string, { center: { x: number; y: number }; orient: { rot: number; flip: string } }> = {};
  for (const key of keys) {
    const pos = scene.positions[key];
    const node = scene.nodes.find((n) => n.key === key);
    const size = node?.size ?? { w: 0, h: 0 };
    if (!pos) continue;
    const o: any = scene.orientations?.[key] ?? { rot: 0, flip: "none" };
    info[key] = {
      center: { x: pos.x + size.w / 2, y: pos.y + size.h / 2 },
      orient: { rot: o.rot ?? 0, flip: o.flip ?? "none" },
    };
  }
  return { keys, info };
}

function compareLowBalanced(circuit: CircuitModel, lowScene: SchematicScene, balScene: SchematicScene, includeFullPairs: boolean): LowBalancedComparison {
  const gl = deviceGeometry(lowScene, circuit);
  const gb = deviceGeometry(balScene, circuit);
  const keys = gl.keys.filter((k) => gl.info[k] && gb.info[k]);
  const mean = (values: number[]) => values.reduce((s, v) => s + v, 0) / Math.max(1, values.length);
  const centroidLow = { x: mean(keys.map((k) => gl.info[k].center.x)), y: mean(keys.map((k) => gl.info[k].center.y)) };
  const centroidBal = { x: mean(keys.map((k) => gb.info[k].center.x)), y: mean(keys.map((k) => gb.info[k].center.y)) };
  const orientationChanged: string[] = [];
  for (const key of keys) {
    const a = gl.info[key], b = gb.info[key];
    if (a.orient.rot !== b.orient.rot || a.orient.flip !== b.orient.flip) orientationChanged.push(key);
  }
  let unchanged = 0;
  let rotationCoupled = 0;
  const samples: Array<Record<string, unknown>> = [];
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      const a = keys[i], b = keys[j];
      const lowDx = round1(gl.info[b].center.x - gl.info[a].center.x);
      const lowDy = round1(gl.info[b].center.y - gl.info[a].center.y);
      const balDx = round1(gb.info[b].center.x - gb.info[a].center.x);
      const balDy = round1(gb.info[b].center.y - gb.info[a].center.y);
      const changed = Math.abs(lowDx - balDx) > 0.5 || Math.abs(lowDy - balDy) > 0.5;
      const involvesRotation = gl.info[a].orient.rot !== gb.info[a].orient.rot
        || gl.info[a].orient.flip !== gb.info[a].orient.flip
        || gl.info[b].orient.rot !== gb.info[b].orient.rot
        || gl.info[b].orient.flip !== gb.info[b].orient.flip;
      if (changed && !involvesRotation) {
        unchanged++;
        if (samples.length < 8) samples.push({ pair: `${a}|${b}`, low: [lowDx, lowDy], balanced: [balDx, balDy], delta: [round1(balDx - lowDx), round1(balDy - lowDy)] });
      }
      if (changed && involvesRotation) rotationCoupled++;
    }
  }
  void includeFullPairs;
  return {
    centroidDelta: { dx: round1(centroidBal.x - centroidLow.x), dy: round1(centroidBal.y - centroidLow.y) },
    orientationChanged,
    classification: {
      orientationChangedDevices: orientationChanged,
      unchangedOrientationPairChanges: unchanged,
      rotationCoupledPairChanges: rotationCoupled,
      globalEffectProven: unchanged > 0,
      translationRemoved: true,
      sampleGlobalPairs: samples,
    },
  };
}

function summarizeBalancedMode(
  run: RawModeResult,
  scene: SchematicScene | undefined,
  newModel: any,
  oldModel: any,
  legacyGraphViolations: string[],
): BalancedModeSummary {
  if (run.status !== "ok" || !scene || !run.metrics) {
    return { status: "error", error: run.error ?? "layout failed" };
  }
  const legacySet = new Set(legacyGraphViolations);
  return {
    status: "ok",
    rows: run.metrics.rows,
    measuredSceneRows: run.diag.measuredSceneRows,
    width: run.metrics.bboxWidth,
    height: run.metrics.bboxHeight,
    length: run.metrics.wireLengthTotal,
    crossings: run.metrics.crossings,
    graphPass: run.graphPass,
    graphViolations: run.graphViolations,
    newGraphViolations: run.graphViolations.filter((v) => !legacySet.has(v)),
    structuralPass: run.structuralPass,
    structuralViolations: run.structuralViolations,
    railPass: run.railPass,
    railViolations: run.railViolations,
    electricalEquivalenceViolations: run.electricalEquivalenceViolations,
    newConcreteViolations: run.newConcreteViolations,
    concreteViolationCount: run.concreteViolations.length,
    fingerprint: run.fingerprint,
    influence: run.diag.influence,
    operatingPoint: run.diag.operatingPoint,
    newModel: evaluateModel(scene, newModel),
    oldModel: evaluateModel(scene, oldModel),
  };
}

export async function collectBalancedFixed(args: {
  records: UniverseRecord[];
  bundles: Map<string, OpBundle>;
  criteria: any;
  runnerAvailable: boolean;
  runnerError?: string;
  log?: (msg: string) => void;
}): Promise<BalancedFixedRaw> {
  const { records, bundles, criteria, runnerAvailable, runnerError, log } = args;
  const fixedIds: string[] = criteria?.sets?.balancedOpFixed?.ids ?? [];
  const byId = new Map(records.map((r) => [r.id, r]));
  const circuits: Record<string, BalancedCircuitRaw> = {};
  for (const id of fixedIds) {
    const record = byId.get(id);
    if (!record) continue;
    const bundle = bundles.get(id);
    const opSummary = {
      status: bundle?.status ?? "n/a",
      reason: bundle?.reason,
      opStatus: bundle?.opStatus,
      mappedCount: bundle?.mappedCount,
      totalCount: bundle?.totalCount,
      referenceVoltage: bundle?.referenceVoltage,
      supplyVoltage: bundle?.supplyVoltage,
    };
    if (!bundle || bundle.status !== "ok" || !bundle.hints) {
      const na: BalancedModeSummary = { status: "n/a", reason: bundle?.reason ?? "OP hints unavailable" };
      circuits[id] = { id, op: opSummary, off: na, low: na, balanced: na, high: na };
      log?.(`balanced ${id}: n/a (${bundle?.reason ?? "no hints"})`);
      continue;
    }
    const hints = bundle.hints;
    const oldModel = buildOpRelationModel(record.circuit, hints, record.expectation);
    const newModel = buildFanoutAwareOpRelationModel(record.circuit, hints, record.expectation);
    const legacyRun = await runFull(record, "legacy", "legacy baseline", LEGACY_OPTIONS);
    const legacyScene = legacyRun.scene;
    const offRun = await runFull(record, "v3", "v3 Off", V3_OPTIONS, legacyScene);
    const lowRun = await runFull(record, "v3", "v3 Low", { ...V3_OPTIONS, electricalHints: { ...hints, influence: "low" } }, legacyScene);
    const balRun = await runFull(record, "v3", "v3 Balanced", { ...V3_OPTIONS, electricalHints: { ...hints, influence: "balanced" } }, legacyScene);
    const highRun = await runFull(record, "v3", "v3 High", { ...V3_OPTIONS, electricalHints: { ...hints, influence: "high" } }, legacyScene);
    const comparison = lowRun.scene && balRun.scene
      ? compareLowBalanced(record.circuit, lowRun.scene, balRun.scene, ["p22-boosted-node", "p13-pmos-diffpair-active-load", "p14-cascode-mirror-multi-output"].includes(id))
      : undefined;
    const legacyGraph = legacyRun.run.graphViolations;
    circuits[id] = {
      id,
      op: opSummary,
      off: summarizeBalancedMode(offRun.run, offRun.scene, newModel, oldModel, legacyGraph),
      low: summarizeBalancedMode(lowRun.run, lowRun.scene, newModel, oldModel, legacyGraph),
      balanced: summarizeBalancedMode(balRun.run, balRun.scene, newModel, oldModel, legacyGraph),
      high: summarizeBalancedMode(highRun.run, highRun.scene, newModel, oldModel, legacyGraph),
      lowVsBalanced: comparison,
    };
    log?.(`balanced ${id}: offViol=${circuits[id].off.newModel?.violations.total} balViol=${circuits[id].balanced.newModel?.violations.total} global=${comparison?.classification.globalEffectProven}`);
  }
  // p28 historical v2 3->4 reproduction (new + old independent models).
  let p28: Record<string, unknown> | undefined;
  const p28Record = byId.get("p28-cascode-mirror-bank6");
  const p28Bundle = bundles.get("p28-cascode-mirror-bank6");
  if (p28Record && p28Bundle?.status === "ok" && p28Bundle.hints) {
    const hints = p28Bundle.hints;
    const oldModel = buildOpRelationModel(p28Record.circuit, hints, p28Record.expectation);
    const newModel = buildFanoutAwareOpRelationModel(p28Record.circuit, hints, p28Record.expectation);
    const v2Off = await runFull(p28Record, "v2", "v2 Off", V2_OPTIONS);
    const v2Bal = await runFull(p28Record, "v2", "v2 Balanced", { ...V2_OPTIONS, electricalHints: { ...hints, influence: "balanced" } });
    const v3Off = await runFull(p28Record, "v3", "v3 Off", V3_OPTIONS);
    const v3Bal = await runFull(p28Record, "v3", "v3 Balanced", { ...V3_OPTIONS, electricalHints: { ...hints, influence: "balanced" } });
    const evalOf = (run: { run: RawModeResult; scene?: SchematicScene }) => run.run.status === "ok" && run.scene && run.run.metrics
      ? {
        rows: run.run.metrics.rows,
        length: run.run.metrics.wireLengthTotal,
        crossings: run.run.metrics.crossings,
        oldModel: evaluateModel(run.scene, oldModel),
        newModel: evaluateModel(run.scene, newModel),
      }
      : null;
    p28 = {
      v2: { off: evalOf(v2Off), balanced: evalOf(v2Bal) },
      v3: { off: evalOf(v3Off), balanced: evalOf(v3Bal) },
    };
  }
  return { ran: true, runnerAvailable, runnerError, fixedIds, circuits, p28 };
}

// ───────────────────────────── Wide ─────────────────────────────

export interface WideEntry {
  id: string;
  expectedDepth: number | null;
  rows: number | null;
  measuredSceneRows: number | null;
  width: number | null;
  length: number | null;
  crossings: number | null;
  shape: string | null;
  placementVersion: string | null;
  backend: string | null;
  fallbackReason?: string | null;
  graphPass: boolean;
  structuralPass?: boolean;
  railPass?: boolean;
  fingerprint?: string;
  pass: boolean;
  error?: string;
}

export function expectedBranchDepth(netlistText: string): number | null {
  const issues: string[] = [];
  void issues;
  const branchMax = new Map<string, number>();
  for (const rawLine of netlistText.split(/\r?\n/)) {
    const line = rawLine.trim();
    const m = line.match(/^R(\d+)_(\d+)\s+/);
    if (!m) continue;
    const branch = m[1];
    const idx = Number(m[2]) + 1;
    branchMax.set(branch, Math.max(branchMax.get(branch) ?? 0, idx));
  }
  if (!branchMax.size) return null;
  return Math.max(...branchMax.values());
}

export async function collectWide(records: UniverseRecord[], rawMain: Record<string, RawMainRecord>, log?: (msg: string) => void): Promise<{ entries: WideEntry[]; allPassed: boolean }> {
  const entries: WideEntry[] = [];
  const targets = records.filter((r) => r.universe === "fixtures" && /^p(0[1-9]|1[0-2])-/.test(r.id));
  for (const record of targets) {
    const expectedDepth = expectedBranchDepth(record.netlistText);
    const legacyViolations = new Set(rawMain[record.id]?.legacyGraphViolations ?? []);
    const { run } = await runFull(record, "v3", "v3 Wide", WIDE_V3_OPTIONS);
    if (run.status !== "ok" || !run.metrics) {
      entries.push({
        id: record.id, expectedDepth, rows: null, measuredSceneRows: null, width: null, length: null, crossings: null,
        shape: null, placementVersion: null, backend: null, graphPass: false, pass: false, error: run.error ?? "layout failed",
      });
      continue;
    }
    const newViolations = run.graphViolations.filter((v) => !legacyViolations.has(v));
    const shapeOk = run.backend === "semantic" && run.placementVersion === "v3" && run.diag.layoutShape === "wide" && !run.fallbackReason;
    const rows = run.metrics.rows;
    const pass = expectedDepth !== null && rows <= expectedDepth && shapeOk && run.graphPass && newViolations.length === 0
      && run.structuralPass !== false && run.railPass !== false;
    entries.push({
      id: record.id,
      expectedDepth,
      rows,
      measuredSceneRows: run.diag.measuredSceneRows ?? null,
      width: run.metrics.bboxWidth,
      length: run.metrics.wireLengthTotal,
      crossings: run.metrics.crossings,
      shape: run.diag.layoutShape ?? null,
      placementVersion: run.placementVersion ?? null,
      backend: run.backend ?? null,
      fallbackReason: run.fallbackReason ?? null,
      graphPass: run.graphPass && newViolations.length === 0,
      structuralPass: run.structuralPass,
      railPass: run.railPass,
      fingerprint: run.fingerprint,
      pass,
    });
    log?.(`wide ${record.id}: depth=${expectedDepth} rows=${rows} shape=${run.diag.layoutShape} pass=${pass}`);
  }
  return { entries, allPassed: entries.length > 0 && entries.every((e) => e.pass) };
}

// ───────────────────────────── Triggers ─────────────────────────────

export interface TriggerSvgInfo {
  mode: "legacy" | "v2" | "v3";
  path?: string;
  width?: number;
  height?: number;
  bytes?: number;
  valid?: boolean;
  issues?: string[];
  error?: string;
}

export interface TriggerEntry {
  key: string;
  id: string;
  universe: string;
  metric: "wireLength" | "bboxWidth" | "crossings";
  threshold: { kind: "growth"; value: number } | { kind: "increase"; value: number };
  growthPct?: number | null;
  increase?: number;
  legacy: Record<string, number>;
  v2: Record<string, number>;
  v3: Record<string, number>;
  note?: string;
  svgs: Partial<Record<"legacy" | "v2" | "v3", TriggerSvgInfo>>;
}

export function detectTriggers(
  records: UniverseRecord[],
  rawMain: Record<string, RawMainRecord>,
  criteria: any,
): Array<Omit<TriggerEntry, "svgs">> {
  const cfg = criteria?.thresholds?.p1?.separateAnalysisTriggers ?? {};
  const maxLen = Number(cfg.wireLengthGrowthOverLegacyPct ?? 0.20);
  const maxWidth = Number(cfg.bboxWidthGrowthOverLegacyPct ?? 0.50);
  const crossingInc = Number(cfg.crossingsIncreaseAtLeast ?? 3);
  const out: Array<Omit<TriggerEntry, "svgs">> = [];
  for (const record of records) {
    const rec = rawMain[record.id];
    if (!rec) continue;
    const l = rec.modes.legacy, b = rec.modes.v2, c = rec.modes.v3;
    if (l?.status !== "ok" || c?.status !== "ok" || !l.metrics || !c.metrics) continue;
    const lm = l.metrics, cm = c.metrics;
    const bm = b?.status === "ok" ? b.metrics : undefined;
    const pick = (m: any) => m ? {
      wireLengthTotal: m.wireLengthTotal,
      bboxWidth: m.bboxWidth,
      bboxHeight: m.bboxHeight,
      crossings: m.crossings,
      rows: m.rows,
    } : {};
    if (lm.wireLengthTotal > 0) {
      const g = (cm.wireLengthTotal - lm.wireLengthTotal) / lm.wireLengthTotal;
      if (g > maxLen) {
        out.push({
          key: `${record.id}:wireLength`,
          id: record.id,
          universe: record.universe,
          metric: "wireLength",
          threshold: { kind: "growth", value: maxLen },
          growthPct: Math.round(g * 1000) / 10,
          legacy: pick(lm), v2: pick(bm), v3: pick(cm),
        });
      }
    } else if (cm.wireLengthTotal > 0) {
      out.push({
        key: `${record.id}:wireLength`,
        id: record.id,
        universe: record.universe,
        metric: "wireLength",
        threshold: { kind: "growth", value: maxLen },
        growthPct: null,
        note: "zero legacy wire length baseline; absolute delta reported",
        legacy: pick(lm), v2: pick(bm), v3: pick(cm),
      });
    }
    if (lm.bboxWidth > 0) {
      const g = (cm.bboxWidth - lm.bboxWidth) / lm.bboxWidth;
      if (g > maxWidth) {
        out.push({
          key: `${record.id}:bboxWidth`,
          id: record.id,
          universe: record.universe,
          metric: "bboxWidth",
          threshold: { kind: "growth", value: maxWidth },
          growthPct: Math.round(g * 1000) / 10,
          legacy: pick(lm), v2: pick(bm), v3: pick(cm),
        });
      }
    }
    const inc = cm.crossings - lm.crossings;
    if (inc >= crossingInc) {
      out.push({
        key: `${record.id}:crossings`,
        id: record.id,
        universe: record.universe,
        metric: "crossings",
        threshold: { kind: "increase", value: crossingInc },
        increase: inc,
        legacy: pick(lm), v2: pick(bm), v3: pick(cm),
      });
    }
  }
  return out;
}

export async function collectTriggerEvidence(args: {
  records: UniverseRecord[];
  rawMain: Record<string, RawMainRecord>;
  criteria: any;
  resultsDir: string;
  log?: (msg: string) => void;
}): Promise<TriggerEntry[]> {
  const { records, rawMain, criteria, resultsDir, log } = args;
  const detected = detectTriggers(records, rawMain, criteria);
  const triggersDir = path.join(resultsDir, "triggers");
  rmSync(triggersDir, { recursive: true, force: true });
  mkdirSync(triggersDir, { recursive: true });
  const byId = new Map(records.map((r) => [r.id, r]));
  const ids = [...new Set(detected.map((d) => d.id))];
  const svgsByCircuit: Record<string, Partial<Record<"legacy" | "v2" | "v3", TriggerSvgInfo>>> = {};
  for (const id of ids) {
    const record = byId.get(id);
    if (!record) continue;
    const modes: Array<{ key: "legacy" | "v2" | "v3"; label: string; options: LayoutOptions }> = [
      { key: "legacy", label: "Legacy", options: LEGACY_OPTIONS },
      { key: "v2", label: "v2 Analog", options: V2_OPTIONS },
      { key: "v3", label: "v3 Analog", options: V3_OPTIONS },
    ];
    const out: Partial<Record<"legacy" | "v2" | "v3", TriggerSvgInfo>> = {};
    for (const m of modes) {
      try {
        const layout = await layoutCircuit(record.circuit, m.options);
        const scene = buildScene(record.circuit, layout, { title: record.circuit.moduleName });
        const rendered = renderSchematicSvg(scene, { ...RENDER_OPTIONS, title: `${record.title} — ${m.label}` });
        const safe = id.replace(/[^A-Za-z0-9._-]/g, "_");
        const abs = path.join(resultsDir, "triggers", `${safe}-${m.key}.svg`);
        const rel = path.relative(here, abs).replace(/\\/g, "/");
        writeFileSync(abs, rendered.svg, "utf8");
        const issues: string[] = [];
        if (!/viewBox="[^"]+"/.test(rendered.svg)) issues.push("missing viewBox");
        if (/NaN|Infinity|undefined|null/.test(rendered.svg)) issues.push("contains NaN/Infinity/undefined/null");
        if (/<canvas\b/i.test(rendered.svg)) issues.push("contains canvas");
        if (/<image\b/i.test(rendered.svg)) issues.push("contains raster image");
        out[m.key] = {
          mode: m.key,
          path: rel,
          width: round2(rendered.width),
          height: round2(rendered.height),
          bytes: Buffer.byteLength(rendered.svg, "utf8"),
          valid: issues.length === 0,
          issues,
        };
      } catch (error) {
        out[m.key] = { mode: m.key, error: error instanceof Error ? error.message : String(error) };
      }
    }
    svgsByCircuit[id] = out;
    log?.(`trigger svgs ${id}: ${Object.keys(out).join(",")}`);
  }
  return detected.map((d) => ({ ...d, svgs: svgsByCircuit[d.id] ?? {} }));
}
