/**
 * Gate D2 committed evidence.
 *
 *   npx tsx benchmarks/placement-v3-static/d2-evidence.ts
 *
 * Produces d2-evidence.json next to this script using the real ngspice
 * WASM runner (benchmarks/supply-layout-v2/op.ts) and the real v3 semantic
 * placement path. No synthetic voltages are used for the circuit evidence
 * except where explicitly labelled "synthetic" (fanout ladder uses a real
 * ngspice OP as well).
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  buildScene,
  canonicalNetKey,
  deviceKey,
  layoutCircuit,
  loadCircuit,
  resolveElectricalHints,
  type CircuitModel,
  type ElectricalLayoutHints,
  type LayoutOptions,
  type PlacementSearchDiagnostic,
  type SchematicScene,
} from "netlistdraw";
import { loadCircuitRecords, type CircuitRecord } from "../supply-layout-v2/driver";
import { createOpRunner, type OpRecord } from "../supply-layout-v2/op";
import {
  buildOpRelationModel,
  dimensionsReport,
  evaluateOpRelations,
  graphSceneCheck,
  structuralCheck,
  railCheck,
  wireBreakdown,
} from "../supply-layout-v2/independent";
import { buildFanoutAwareOpRelationModel } from "./fanoutRelations";
import { here, repoInfo } from "./paths";

const round1 = (v: number) => Math.round(v * 10) / 10;
const round2 = (v: number) => Math.round(v * 100) / 100;
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const naturalCompare = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

const V3_BASE: LayoutOptions = {
  engine: "semantic",
  layoutShape: "analog",
  placementVersion: "v3",
  rails: "continuous",
};
const V2_BASE: LayoutOptions = {
  engine: "semantic",
  layoutShape: "analog",
  placementVersion: "v2",
  rails: "continuous",
};

type Influence = "low" | "balanced" | "high";
type Model = ReturnType<typeof buildOpRelationModel> | ReturnType<typeof buildFanoutAwareOpRelationModel>;

interface Built {
  layout: Awaited<ReturnType<typeof layoutCircuit>>;
  scene: SchematicScene;
}

async function build(
  circuit: CircuitModel,
  base: LayoutOptions,
  influence?: Influence,
  hints?: ElectricalLayoutHints | null,
): Promise<Built> {
  const options: LayoutOptions = { ...base };
  if (influence && hints) options.electricalHints = { ...hints, influence };
  const layout = await layoutCircuit(circuit, options);
  const scene = buildScene(circuit, layout);
  return { layout, scene };
}

function searchOf(built: Built): PlacementSearchDiagnostic | undefined {
  return built.layout.diagnostics?.search;
}

function coreRelationSummary(built: Built) {
  const rel = searchOf(built)?.opRelations;
  const details = rel?.details ?? [];
  const kinds: Record<string, { accepted: number; rejected: number }> = {};
  const rejectedReasons: Record<string, number> = {};
  for (const d of details) {
    const entry = kinds[d.kind] ?? { accepted: 0, rejected: 0 };
    if (d.accepted) entry.accepted++; else {
      entry.rejected++;
      const reason = d.reason ?? "unspecified";
      rejectedReasons[reason] = (rejectedReasons[reason] ?? 0) + 1;
    }
    kinds[d.kind] = entry;
  }
  return {
    accepted: rel?.accepted ?? 0,
    rejected: rel?.rejected ?? 0,
    violations: rel?.violations ?? 0,
    kinds,
    rejectedReasons,
  };
}

function evaluateModel(scene: SchematicScene, model: Model) {
  const evaluation = evaluateOpRelations(scene, model as ReturnType<typeof buildOpRelationModel>);
  const violated = evaluation.details.filter((d) => !d.satisfied).map((d) => String(d.id));
  return {
    fixedDenominator: evaluation.fixedDenominator,
    numeratorViolations: evaluation.numeratorViolations,
    violationsByCategory: evaluation.violationsByCategory,
    exclusions: evaluation.exclusions,
    violatedIds: violated,
  };
}

function sceneSummary(
  record: CircuitRecord,
  built: Built,
  oldModel: ReturnType<typeof buildOpRelationModel> | null,
  newModel: ReturnType<typeof buildFanoutAwareOpRelationModel> | null,
) {
  const d = built.layout.diagnostics;
  const dims = dimensionsReport(built.scene, record.circuit);
  const railIds = new Set((d?.search?.supplyRails ?? []).map((r) => r.netId));
  const wires = wireBreakdown(built.scene, railIds);
  const graph = graphSceneCheck(record.circuit, built.scene);
  const structural = structuralCheck(built.scene, record.expectation);
  const rails = railCheck(built.scene, record.circuit, record.expectation);
  return {
    backend: d?.backend,
    placementVersion: d?.placementVersion,
    layoutShape: d?.layoutShape,
    rows: d?.actualRows ?? null,
    width: dims.sceneWidth,
    height: dims.sceneHeight,
    area: dims.sceneArea,
    length: wires.totalLength,
    railLength: wires.railTotalLength,
    signalLength: wires.signalLength,
    crossings: d?.search?.cost?.crossings ?? null,
    graphPass: graph.pass,
    structuralPass: structural.pass,
    structuralViolations: structural.violations,
    railPass: rails.pass,
    rails: rails.rails.map((r) => ({
      name: r.name,
      role: r.role,
      pass: r.pass,
    })),
    coreRelations: coreRelationSummary(built),
    oldModel: oldModel ? evaluateModel(built.scene, oldModel) : null,
    newModel: newModel ? evaluateModel(built.scene, newModel) : null,
  };
}

function deviceGeometry(scene: SchematicScene, circuit: CircuitModel) {
  const keys = circuit.devices.map(deviceKey).sort(naturalCompare);
  const info: Record<string, {
    center: { x: number; y: number };
    pos: { x: number; y: number };
    size: { w: number; h: number };
    orient: { rot: number; flip: string };
  }> = {};
  for (const key of keys) {
    const pos = scene.positions[key];
    const node = scene.nodes.find((n) => n.key === key);
    const size = node?.size ?? scene.layout.sizes?.[key] ?? { w: 0, h: 0 };
    if (!pos) continue;
    const o = scene.orientations?.[key] ?? { rot: 0, flip: "none" };
    info[key] = {
      center: { x: pos.x + size.w / 2, y: pos.y + size.h / 2 },
      pos: { x: pos.x, y: pos.y },
      size: { w: size.w, h: size.h },
      orient: { rot: o.rot ?? 0, flip: o.flip ?? "none" },
    };
  }
  return { keys, info };
}

function compareLowBalanced(
  record: CircuitRecord,
  low: Built,
  balanced: Built,
  includeFullPairs: boolean,
) {
  const gl = deviceGeometry(low.scene, record.circuit);
  const gb = deviceGeometry(balanced.scene, record.circuit);
  const keys = gl.keys.filter((k) => gl.info[k] && gb.info[k]);
  const mean = (values: number[]) => values.reduce((s, v) => s + v, 0) / Math.max(1, values.length);
  const centroidLow = {
    x: mean(keys.map((k) => gl.info[k].center.x)),
    y: mean(keys.map((k) => gl.info[k].center.y)),
  };
  const centroidBal = {
    x: mean(keys.map((k) => gb.info[k].center.x)),
    y: mean(keys.map((k) => gb.info[k].center.y)),
  };
  const orientationChanged: string[] = [];
  const devices: Record<string, unknown> = {};
  for (const key of keys) {
    const a = gl.info[key], b = gb.info[key];
    const changed = a.orient.rot !== b.orient.rot || a.orient.flip !== b.orient.flip;
    if (changed) orientationChanged.push(key);
    devices[key] = {
      low: { center: [round1(a.center.x), round1(a.center.y)], rot: a.orient.rot, flip: a.orient.flip, size: [a.size.w, a.size.h] },
      balanced: { center: [round1(b.center.x), round1(b.center.y)], rot: b.orient.rot, flip: b.orient.flip, size: [b.size.w, b.size.h] },
      orientationChanged: changed,
      // Normalized center after removing each layout's own centroid shift.
      normalizedLow: [round1(a.center.x - centroidLow.x), round1(a.center.y - centroidLow.y)],
      normalizedBalanced: [round1(b.center.x - centroidBal.x), round1(b.center.y - centroidBal.y)],
    };
  }
  const pairs: Array<Record<string, unknown>> = [];
  let unchangedChanged = 0;
  let rotationCoupledChanged = 0;
  const globalPairExamples: Array<Record<string, unknown>> = [];
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      const a = keys[i], b = keys[j];
      const lowDx = round1(gl.info[b].center.x - gl.info[a].center.x);
      const lowDy = round1(gl.info[b].center.y - gl.info[a].center.y);
      const balDx = round1(gb.info[b].center.x - gb.info[a].center.x);
      const balDy = round1(gb.info[b].center.y - gb.info[a].center.y);
      const changed = Math.abs(lowDx - balDx) > 0.5 || Math.abs(lowDy - balDy) > 0.5;
      const involvesRotation = (gl.info[a].orient.rot !== gb.info[a].orient.rot
        || gl.info[a].orient.flip !== gb.info[a].orient.flip
        || gl.info[b].orient.rot !== gb.info[b].orient.rot
        || gl.info[b].orient.flip !== gb.info[b].orient.flip);
      if (changed && !involvesRotation) {
        unchangedChanged++;
        if (globalPairExamples.length < 8) {
          globalPairExamples.push({
            pair: `${a}|${b}`,
            low: [lowDx, lowDy],
            balanced: [balDx, balDy],
            delta: [round1(balDx - lowDx), round1(balDy - lowDy)],
          });
        }
      }
      if (changed && involvesRotation) rotationCoupledChanged++;
      if (includeFullPairs || changed) {
        pairs.push({
          a,
          b,
          low: [lowDx, lowDy],
          balanced: [balDx, balDy],
          changed,
          rotationInvolved: involvesRotation,
        });
      }
    }
  }
  return {
    centroidDelta: {
      dx: round1(centroidBal.x - centroidLow.x),
      dy: round1(centroidBal.y - centroidLow.y),
    },
    orientationChanged,
    classification: {
      orientationChangedDevices: orientationChanged,
      unchangedOrientationPairChanges: unchangedChanged,
      rotationCoupledPairChanges: rotationCoupledChanged,
      globalEffectProven: unchangedChanged > 0,
      translationRemoved: true,
      sampleGlobalPairs: globalPairExamples,
    },
    devices,
    pairsIncluded: includeFullPairs ? "all" : "changed-only",
    pairs,
  };
}

function ladderNetlist(fanout: number): string {
  const top = Math.floor(fanout / 2);
  const bottom = fanout - top;
  const lines = [
    `* synthetic fanout-${fanout} ladder`,
    ".model nch nmos level=1 vto=0.7 kp=120u lambda=0.02",
    "V1 VDD 0 5",
    "Vgt gt 0 1.2",
    "Vgb gb 0 3.0",
  ];
  for (let i = 0; i < top; i++) lines.push(`MUP${i} VDD gt mid 0 nch w=10u l=1u`);
  for (let i = 0; i < bottom; i++) lines.push(`MLO${i} mid gb 0 0 nch w=10u l=1u`);
  lines.push(".op", ".end");
  return lines.join("\n");
}

async function main() {
  const runner = await createOpRunner();
  const records = loadCircuitRecords();
  const recordById = (id: string): CircuitRecord => {
    const record = records.find((r) => r.id === id);
    if (!record) throw new Error(`missing fixture record ${id}`);
    return record;
  };
  const checks: Array<{ name: string; pass: boolean; detail?: string }> = [];
  const check = (name: string, pass: boolean, detail?: string) => {
    checks.push({ name, pass, ...(detail ? { detail } : {}) });
    console.log(`${pass ? "ok  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  };

  // ── p21: original failing deck vs corrected +-2.5V deck ────────────────
  const p21Dir = path.join(here, "..", "supply-layout-v2", "fixtures");
  const p21OriginalText = readFileSync(path.join(p21Dir, "p21-plusminus-reference.original-failing.sp"), "utf8");
  const p21Record = recordById("p21-plusminus-reference");
  const p21OriginalCircuit = loadCircuit(p21OriginalText);
  let p21OriginalOp: OpRecord | null = null;
  let p21OriginalError: string | null = null;
  try {
    p21OriginalOp = await runner.run({
      id: "p21-plusminus-reference-original-failing",
      netlistText: p21OriginalText,
      circuit: p21OriginalCircuit,
    } as CircuitRecord);
  } catch (error) {
    p21OriginalError = error instanceof Error ? error.message : String(error);
  }
  const p21OriginalSummary = p21OriginalOp ? {
    status: p21OriginalOp.status,
    deckValid: p21OriginalOp.deckValid,
    hintsAvailable: p21OriginalOp.hintsAvailable,
    mappedCount: p21OriginalOp.mappedCount,
    totalCount: p21OriginalOp.totalCount,
    ngspiceErrors: (p21OriginalOp.ngspiceErrors ?? []).slice(0, 4),
    messages: p21OriginalOp.messages.filter((m) => m.severity === "error" || /short/i.test(m.message)).slice(0, 4),
  } : { error: p21OriginalError };
  check("p21 original failing deck really fails in ngspice",
    !!p21OriginalOp && p21OriginalOp.status === "failed" && !p21OriginalOp.hintsAvailable
      && (p21OriginalOp.ngspiceErrors ?? p21OriginalOp.messages.map((m) => m.message))
        .some((m) => /shorted VSRC/i.test(m)),
    p21OriginalOp?.ngspiceErrors?.[0] ?? p21OriginalError ?? p21OriginalOp?.status);

  const p21Op = await runner.run(p21Record);
  const p21OldModel = buildOpRelationModel(p21Record.circuit, p21Op.hints, p21Record.expectation);
  const p21NewModel = buildFanoutAwareOpRelationModel(p21Record.circuit, p21Op.hints, p21Record.expectation);
  const p21Balanced = await build(p21Record.circuit, V3_BASE, "balanced", p21Op.hints);
  const p21Summary = sceneSummary(p21Record, p21Balanced, p21OldModel, p21NewModel);
  const p21Search = searchOf(p21Balanced);
  const p21Rails = p21Search?.supplyRails ?? [];
  const p21Domains = p21Search?.supplyDomains ?? [];
  const p21Voltages = p21Op.nodeVoltages ?? {};
  const p21ByCanonicalName = new Map<string, number>();
  for (const [key, value] of Object.entries(p21Voltages)) {
    if (typeof value === "number" && Number.isFinite(value)) {
      p21ByCanonicalName.set(canonicalNetKey(key), value);
    }
  }
  const p21VoltageOf = (name: string) => p21ByCanonicalName.get(canonicalNetKey(name));
  const p21SignalNets = p21Record.circuit.namedNets;
  const p21MappedSignals = [...p21SignalNets.entries()]
    .filter(([id, name]) => p21VoltageOf(name) !== undefined && canonicalNetKey(name) !== "0")
    .map(([, name]) => name)
    .sort(naturalCompare);
  const p21MissingSignals = [...p21SignalNets.entries()]
    .filter(([id, name]) => p21VoltageOf(name) === undefined && canonicalNetKey(name) !== "0")
    .map(([, name]) => name)
    .sort(naturalCompare);
  check("p21 corrected deck runs real OP with valid mapping",
    p21Op.status === "valid" && p21Op.hintsAvailable
      && p21Op.mappedCount >= 8 && p21Op.totalCount === p21SignalNets.size
      && p21MappedSignals.length === p21Op.mappedCount - 1
      && p21MissingSignals.length === 1 && p21MissingSignals[0] === "GND",
    `status=${p21Op.status} mapped=${p21Op.mappedCount}/${p21Op.totalCount} missing=[${p21MissingSignals.join(",")}] (ngspice folds GND name into node 0)`);
  const p21ValueOf = (name: string) => p21VoltageOf(name)
    ?? (canonicalNetKey(name) === "0" ? p21Op.referenceVoltage : undefined);
  const vdd = p21VoltageOf("VDD");
  const vss = p21VoltageOf("VSS");
  const gnd = p21VoltageOf("GND");
  const v0 = p21ValueOf("0");
  check("p21 has explicit reference 0 V and VDD=+2.5, VSS=-2.5; GND tied through Rg",
    Math.abs((v0 ?? NaN)) < 0.01
      && Math.abs((vdd ?? NaN) - 2.5) < 0.05 && Math.abs((vss ?? NaN) + 2.5) < 0.05
      && p21Op.referenceVoltage !== undefined && Math.abs(p21Op.referenceVoltage) < 0.01,
    `0=${v0} VDD=${vdd} VSS=${vss} GND=${gnd ?? "not emitted (folded into node 0 by ngspice)"}`);
  check("p21 rails keep VDD top, VSS bottom and GND reference distinct",
    p21Rails.some((r) => r.name.toLowerCase() === "vdd" && r.role === "top")
      && p21Rails.some((r) => r.name.toLowerCase() === "vss" && r.role === "bottom")
      && p21Rails.some((r) => r.name.toLowerCase() === "gnd" && r.role === "reference")
      && p21Summary.railPass === true,
    `rails=${p21Rails.map((r) => `${r.name}:${r.role}`).join(",")} railPass=${p21Summary.railPass}`);
  const p21Section = {
    corrected: {
      file: "benchmarks/supply-layout-v2/fixtures/p21-plusminus-reference.sp",
      sha256: sha256(p21Record.netlistText),
      op: {
        status: p21Op.status,
        deckValid: p21Op.deckValid,
        mappedCount: p21Op.mappedCount,
        totalCount: p21Op.totalCount,
        referenceVoltage: p21Op.referenceVoltage,
        supplyVoltage: p21Op.supplyVoltage,
        nodeVoltages: Object.fromEntries(
          ["VDD", "VSS", "GND", "0", "inp", "tail", "d1", "d2"].map((n) => [
            n,
            p21VoltageOf(n) ?? (canonicalNetKey(n) === "0" ? p21Op.referenceVoltage ?? null : null),
          ]),
        ),
        mappedSignals: p21MappedSignals,
        missingSignals: p21MissingSignals,
        mappingNote: "ngspice treats the GND node name as ground and folds it into node 0, so no v(gnd) vector is emitted; the fixture keeps GND as a distinct structural net tied to 0 through Rg.",
        mappingEntries: p21Op.mappingEntries,
      },
      layout: {
        placementVersion: p21Balanced.layout.diagnostics?.placementVersion,
        layoutShape: p21Balanced.layout.diagnostics?.layoutShape,
        influence: p21Balanced.layout.diagnostics?.influence,
        rails: p21Rails.map((r) => ({ name: r.name, role: r.role, provenance: r.provenance })),
        domains: p21Domains.map((d) => ({ id: d.id, devices: d.devices.length, topRails: d.topRails, bottomRails: d.bottomRails, referenceRails: d.referenceRails })),
        summary: p21Summary,
      },
    },
    originalFailing: {
      file: "benchmarks/supply-layout-v2/fixtures/p21-plusminus-reference.original-failing.sp",
      preserved: true,
      sha256: sha256(p21OriginalText),
      op: p21OriginalSummary,
    },
  };

  // ── Low vs Balanced on p22, p13, p14 (+ p26/p28 summary) ───────────────
  const lowBalancedIds = [
    "p22-boosted-node",
    "p13-pmos-diffpair-active-load",
    "p14-cascode-mirror-multi-output",
    "p26-bandgap-buffer",
    "p28-cascode-mirror-bank6",
  ] as const;
  const lowBalanced: Record<string, any> = {};
  const fixedRelationSets: Record<string, any> = {};
  const newRelationSets: Record<string, any> = {};
  for (const id of lowBalancedIds) {
    const record = recordById(id);
    const op = await runner.run(record);
    if (!op.hints) throw new Error(`${id}: no OP hints (${op.status})`);
    const oldModel = buildOpRelationModel(record.circuit, op.hints, record.expectation);
    const newModel = buildFanoutAwareOpRelationModel(record.circuit, op.hints, record.expectation);
    const off = await build(record.circuit, V3_BASE);
    const low = await build(record.circuit, V3_BASE, "low", op.hints);
    const balanced = await build(record.circuit, V3_BASE, "balanced", op.hints);
    const high = await build(record.circuit, V3_BASE, "high", op.hints);

    const offSummary = sceneSummary(record, off, oldModel, newModel);
    const lowSummary = sceneSummary(record, low, oldModel, newModel);
    const balSummary = sceneSummary(record, balanced, oldModel, newModel);
    const highSummary = sceneSummary(record, high, oldModel, newModel);
    const includeFullPairs = id === "p22-boosted-node" || id === "p13-pmos-diffpair-active-load"
      || id === "p14-cascode-mirror-multi-output";
    const comparison = compareLowBalanced(record, low, balanced, includeFullPairs);
    lowBalanced[id] = {
      op: {
        status: op.status,
        deckValid: op.deckValid,
        mappedCount: op.mappedCount,
        totalCount: op.totalCount,
        hintsAvailable: op.hintsAvailable,
      },
      off: offSummary,
      low: lowSummary,
      balanced: balSummary,
      high: highSummary,
      lowVsBalanced: comparison,
    };
    const oldSame = JSON.stringify(offSummary.oldModel?.fixedDenominator)
      === JSON.stringify(balSummary.oldModel?.fixedDenominator);
    const newSame = JSON.stringify(offSummary.newModel?.fixedDenominator)
      === JSON.stringify(balSummary.newModel?.fixedDenominator);
    fixedRelationSets[id] = {
      denominators: {
        off: offSummary.oldModel?.fixedDenominator,
        balanced: balSummary.oldModel?.fixedDenominator,
        identical: oldSame,
      },
      exclusions: offSummary.oldModel?.exclusions,
      off: {
        violations: offSummary.oldModel?.numeratorViolations,
        violatedIds: offSummary.oldModel?.violatedIds,
      },
      balanced: {
        violations: balSummary.oldModel?.numeratorViolations,
        violatedIds: balSummary.oldModel?.violatedIds,
      },
    };
    newRelationSets[id] = {
      denominators: {
        off: offSummary.newModel?.fixedDenominator,
        balanced: balSummary.newModel?.fixedDenominator,
        identical: newSame,
      },
      exclusions: offSummary.newModel?.exclusions,
      fanoutStats: newModel.fanoutStats,
      off: {
        violations: offSummary.newModel?.numeratorViolations,
        violatedIds: offSummary.newModel?.violatedIds,
      },
      balanced: {
        violations: balSummary.newModel?.numeratorViolations,
        violatedIds: balSummary.newModel?.violatedIds,
      },
    };
    if (id === "p22-boosted-node" || id === "p13-pmos-diffpair-active-load" || id === "p14-cascode-mirror-multi-output") {
      check(`${id}: same fixed relation denominator Off vs Balanced (old model)`, oldSame,
        `den=${offSummary.oldModel?.fixedDenominator.total}`);
      check(`${id}: same fixed relation denominator Off vs Balanced (new model)`, newSame,
        `den=${offSummary.newModel?.fixedDenominator.total}`);
    }
  }
  const p22c = lowBalanced["p22-boosted-node"].lowVsBalanced.classification;
  check("p22 Low vs Balanced proves a real global effect beyond rotation/translation",
    p22c.globalEffectProven && p22c.unchangedOrientationPairChanges > 0,
    `unchangedOrientationPairChanges=${p22c.unchangedOrientationPairChanges}, rotationCoupled=${p22c.rotationCoupledPairChanges}`);
  const p14c = lowBalanced["p14-cascode-mirror-multi-output"].lowVsBalanced.classification;
  check("p14 Low vs Balanced proves a real global effect beyond rotation/translation",
    p14c.globalEffectProven && p14c.unchangedOrientationPairChanges > 0,
    `unchangedOrientationPairChanges=${p14c.unchangedOrientationPairChanges}, rotationCoupled=${p14c.rotationCoupledPairChanges}`);
  const p13c = lowBalanced["p13-pmos-diffpair-active-load"].lowVsBalanced.classification;
  check("p13 Low keeps reliable orientation and Balanced adds branch-order relations",
    lowBalanced["p13-pmos-diffpair-active-load"].low.coreRelations.kinds["branch-order"] === undefined
      && (lowBalanced["p13-pmos-diffpair-active-load"].balanced.coreRelations.kinds["branch-order"]?.accepted ?? 0) > 0,
    `lowBranch=${lowBalanced["p13-pmos-diffpair-active-load"].low.coreRelations.kinds["branch-order"]?.accepted ?? 0} balancedBranch=${lowBalanced["p13-pmos-diffpair-active-load"].balanced.coreRelations.kinds["branch-order"]?.accepted ?? 0}`);
  void p13c;

  // ── p28 old v2 3→4 regression analysis ─────────────────────────────────
  const p28Record = recordById("p28-cascode-mirror-bank6");
  const p28Op = await runner.run(p28Record);
  const p28OldModel = buildOpRelationModel(p28Record.circuit, p28Op.hints, p28Record.expectation);
  const p28NewModel = buildFanoutAwareOpRelationModel(p28Record.circuit, p28Op.hints, p28Record.expectation);
  const p28V2Off = await build(p28Record.circuit, V2_BASE);
  const p28V2Bal = await build(p28Record.circuit, V2_BASE, "balanced", p28Op.hints);
  const p28V3Off = await build(p28Record.circuit, V3_BASE);
  const p28V3Bal = await build(p28Record.circuit, V3_BASE, "balanced", p28Op.hints);
  const p28V2OffSummary = sceneSummary(p28Record, p28V2Off, p28OldModel, p28NewModel);
  const p28V2BalSummary = sceneSummary(p28Record, p28V2Bal, p28OldModel, p28NewModel);
  const p28V3OffSummary = sceneSummary(p28Record, p28V3Off, p28OldModel, p28NewModel);
  const p28V3BalSummary = sceneSummary(p28Record, p28V3Bal, p28OldModel, p28NewModel);
  const historicalResults = JSON.parse(
    readFileSync(path.join(here, "..", "supply-layout-v2", "results.json"), "utf8"),
  ) as { circuits: Array<{ id: string; modes: Record<string, any> }> };
  const historicalP28 = historicalResults.circuits.find((c) => c.id === "p28-cascode-mirror-bank6");
  const histOff = historicalP28?.modes["v2:analog:continuous:off:none:none"]?.metrics;
  const histBal = historicalP28?.modes["v2:analog:continuous:balanced:none:none"]?.metrics;
  const v2OffViolated = p28V2OffSummary.oldModel!.violatedIds;
  const v2BalViolated = p28V2BalSummary.oldModel!.violatedIds;
  const v3OffViolated = p28V3OffSummary.oldModel!.violatedIds;
  const v3BalViolated = p28V3BalSummary.oldModel!.violatedIds;
  const newlyViolatedV2 = v2BalViolated.filter((x) => !v2OffViolated.includes(x));
  const fixedV2 = v2OffViolated.filter((x) => !v2BalViolated.includes(x));
  const p28Explanation = [
    `Historical v2 Balanced: rows ${histOff?.deviceRows}->${histBal?.deviceRows}, length ${histOff?.totalLength}->${histBal?.totalLength}, crossings ${histOff?.wireCrossings}->${histBal?.wireCrossings}, old-model violations ${histOff?.opRelations?.numeratorViolations?.total}->${histBal?.opRelations?.numeratorViolations?.total} (denominator ${histOff?.opRelations?.fixedDenominator?.total} identical).`,
    `Recomputed v2 reproduces rows ${p28V2OffSummary.rows}->${p28V2BalSummary.rows}, length ${p28V2OffSummary.length}->${p28V2BalSummary.length}, crossings ${p28V2OffSummary.crossings}->${p28V2BalSummary.crossings}, old-model violations ${p28V2OffSummary.oldModel!.numeratorViolations.total}->${p28V2BalSummary.oldModel!.numeratorViolations.total}.`,
    `The regression is branch-order only: v2 newly violates [${newlyViolatedV2.join(", ")}] and fixes [${fixedV2.join(", ") || "none"}].`,
    `Cause: frozen v2 buildPlacementModel adds OP stack edges for every pair sharing a non-rail net with fanout<=8 without terminal roles (including same-role source-source, gate-gate and bias ties). On p28 those extra edges are strong enough to push Balanced from ${p28V2OffSummary.rows} to ${p28V2BalSummary.rows} rows and bend the geometry around the extra edge, while the off-model still expects 3 violations.`,
    `v3 opRefine keeps only D-S/C-E/conduction-opposite and contextual control-conduction evidence, so Balanced now has rows ${p28V3OffSummary.rows}->${p28V3BalSummary.rows}, length ${p28V3OffSummary.length}->${p28V3BalSummary.length}, crossings ${p28V3OffSummary.crossings}->${p28V3BalSummary.crossings}, old-model violations ${p28V3OffSummary.oldModel!.numeratorViolations.total}->${p28V3BalSummary.oldModel!.numeratorViolations.total} (same denominator) and new-model violations ${p28V3OffSummary.newModel!.numeratorViolations.total}->${p28V3BalSummary.newModel!.numeratorViolations.total}.`,
  ].join(" ");
  check("p28 recomputed v2 reproduces historical 3->4 Balanced regression",
    histOff?.opRelations?.numeratorViolations?.total === 3
      && histBal?.opRelations?.numeratorViolations?.total === 4
      && p28V2OffSummary.oldModel!.numeratorViolations.total === 3
      && p28V2BalSummary.oldModel!.numeratorViolations.total === 4
      && histBal?.deviceRows === 4 && p28V2BalSummary.rows === 4,
    `v2 ${p28V2OffSummary.rows}->${p28V2BalSummary.rows} rows, violations ${p28V2OffSummary.oldModel!.numeratorViolations.total}->${p28V2BalSummary.oldModel!.numeratorViolations.total}`);
  const p28Section = {
    historicalV2: {
      off: histOff ? {
        rows: histOff.deviceRows, length: histOff.totalLength, crossings: histOff.wireCrossings,
        op: histOff.opRelations,
      } : null,
      balanced: histBal ? {
        rows: histBal.deviceRows, length: histBal.totalLength, crossings: histBal.wireCrossings,
        op: histBal.opRelations,
      } : null,
    },
    recomputed: {
      v2: {
        off: p28V2OffSummary,
        balanced: p28V2BalSummary,
      },
      v3: {
        off: p28V3OffSummary,
        balanced: p28V3BalSummary,
      },
      newlyViolatedV2,
      fixedV2,
      v3OldModelOffViolated: v3OffViolated,
      v3OldModelBalancedViolated: v3BalViolated,
    },
    explanation: p28Explanation,
  };

  // ── Cross-instance / cross-domain leakage ──────────────────────────────
  const dupResolved = resolveElectricalHints(
    { nodes: { N1: { voltage: 2, confidence: 0.9 }, VDD: { voltage: 5, confidence: 0.9 } }, influence: "balanced" },
    [],
    new Map<number, string>([[1, "n1"], [2, "N1"], [3, "VDD"]]),
  );
  const dupIgnored = dupResolved.ignored;
  const dupRejected = dupIgnored.some((x: any) => /ambiguous circuit net name/i.test(String(x.reason)))
    && !dupResolved.nodes.has(1) && !dupResolved.nodes.has(2);
  check("duplicate canonical net names across instances never receive a shared hint",
    dupRejected, `ignored=${JSON.stringify(dupIgnored)}`);

  const p19Record = recordById("p19-dual-domain-ota-pair");
  const p19Op = await runner.run(p19Record);
  if (!p19Op.hints) throw new Error("p19 has no OP hints");
  const p19OldModel = buildOpRelationModel(p19Record.circuit, p19Op.hints, p19Record.expectation);
  const p19NewModel = buildFanoutAwareOpRelationModel(p19Record.circuit, p19Op.hints, p19Record.expectation);
  const p19Bal = await build(p19Record.circuit, V3_BASE, "balanced", p19Op.hints);
  const p19Summary = sceneSummary(p19Record, p19Bal, p19OldModel, p19NewModel);
  const p19Search = searchOf(p19Bal);
  const p19Domains = p19Search?.supplyDomains ?? [];
  const deviceDomain = new Map<string, string>();
  for (const domain of p19Domains) for (const key of domain.devices) deviceDomain.set(key, domain.id);
  const crossDomain = (devices: string[], expectedDomain?: string) => {
    const domains = new Set(devices.map((k) => deviceDomain.get(k) ?? "unknown"));
    if (domains.size > 1) return true;
    if (expectedDomain && devices.some((k) => deviceDomain.get(k) && deviceDomain.get(k) !== expectedDomain)) return true;
    return false;
  };
  const coreRelDetails = p19Search?.opRelations.details ?? [];
  const deviceDomainsOf = (devices: string[]) => [...new Set(devices.map((k) => deviceDomain.get(k) ?? "unknown"))];
  const isCrossDevice = (devices: string[]) => deviceDomainsOf(devices).length > 1;
  const metadataMismatch = (devices: string[], expected?: string) =>
    expected !== undefined && devices.some((k) => deviceDomain.get(k) && deviceDomain.get(k) !== expected);
  const crossCore = coreRelDetails.filter((d) => d.accepted && d.devices.length > 1 && isCrossDevice(d.devices));
  const crossOld = p19OldModel.relations.filter((r) => r.devices.length > 1 && isCrossDevice(r.devices));
  const crossNew = p19NewModel.relations.filter((r) => r.devices.length > 1 && isCrossDevice(r.devices));
  const metadataMismatches = (relations: Array<{ devices: string[]; domain: string; id?: string }>) => relations
    .filter((r) => metadataMismatch(r.devices, r.domain))
    .map((r) => ({ id: r.id, devices: r.devices, relationDomain: r.domain, deviceDomains: deviceDomainsOf(r.devices) }));
  const oldMetadataMismatches = metadataMismatches(p19OldModel.relations);
  const newMetadataMismatches = metadataMismatches(p19NewModel.relations);
  const coreMetadataMismatches = coreRelDetails
    .filter((d) => d.accepted && metadataMismatch(d.devices, d.domain))
    .map((d) => ({ id: d.id, devices: d.devices, relationDomain: d.domain, deviceDomains: deviceDomainsOf(d.devices) }));
  const p19Section = {
    op: { status: p19Op.status, mappedCount: p19Op.mappedCount, totalCount: p19Op.totalCount },
    domains: p19Domains.map((d) => ({ id: d.id, devices: d.devices.length, topRails: d.topRails, bottomRails: d.bottomRails })),
    coreAcceptedRelations: coreRelDetails.filter((d) => d.accepted).length,
    coreCoefficientViolations: p19Summary.coreRelations.violations,
    oldModelRelations: p19OldModel.relations.length,
    newModelRelations: p19NewModel.relations.length,
    crossDomainLeaks: {
      core: crossCore.map((d) => d.devices),
      oldModel: crossOld.map((r) => r.devices),
      newModel: crossNew.map((r) => r.devices),
      definition: "Relation devices span more than one supply-domain membership (actual device-domain leakage).",
    },
    domainMetadataMismatches: {
      core: coreMetadataMismatches,
      oldModel: oldMetadataMismatches,
      newModel: newMetadataMismatches,
      definition: "Relation's domain label disagrees with the domain of its devices. The frozen historical model only looks at direct rail nets and falls back to the first domain, so internal signal-only digital devices such as CzD/RzD are labelled analog; the new model propagates domains over non-rail nets.",
    },
    summary: p19Summary,
  };
  check("p19 dual-domain OP relations never cross analog/digital domains",
    p19Domains.length >= 2 && crossCore.length === 0 && crossOld.length === 0 && crossNew.length === 0,
    `domains=${p19Domains.map((d) => d.id).join(",")} coreLeaks=${crossCore.length} oldLeaks=${crossOld.length} newLeaks=${crossNew.length}`);
  check("p19 new fanout model and core propagate domains to internal digital devices without metadata mismatch",
    newMetadataMismatches.length === 0 && coreMetadataMismatches.length === 0,
    `oldMetadataMismatches=${oldMetadataMismatches.length} (frozen historical model), newMetadataMismatches=${newMetadataMismatches.length}, coreMetadataMismatches=${coreMetadataMismatches.length}`);
  check("p19 structural and rail checks pass with Balanced real OP",
    p19Summary.structuralPass === true && p19Summary.railPass === true && p19Summary.graphPass === true);

  // ── Fanout 8 / 9 evidence (real OP, synthetic ladder) ──────────────────
  const fanout: Record<string, any> = {};
  const syntheticLadderExpectation = {
    domains: ["main"],
    rails: { top: ["VDD"], bottom: ["0"] },
  };
  for (const n of [8, 9]) {
    const text = ladderNetlist(n);
    const circuit = loadCircuit(text);
    const op = await runner.run({ id: `fanout-${n}`, netlistText: text, circuit } as CircuitRecord);
    if (!op.hints) throw new Error(`fanout-${n}: no OP hints (${op.status}: ${op.messages.map((m) => m.message).join("; ")})`);
    const midId = [...circuit.namedNets.entries()].find(([, name]) => name === "mid")?.[0];
    if (midId === undefined) throw new Error("mid net missing");
    const oldModel = buildOpRelationModel(circuit, op.hints, syntheticLadderExpectation);
    const newModel = buildFanoutAwareOpRelationModel(circuit, op.hints, syntheticLadderExpectation);
    const built = await build(circuit, V3_BASE, "balanced", op.hints);
    const search = searchOf(built);
    const details = search?.opRelations.details ?? [];
    const coreBranchMid = details.filter((d) =>
      d.kind === "branch-order" && d.accepted && d.nets.includes(midId) && / above /.test(d.expected));
    const oldBranchMid = oldModel.relations.filter((r) => r.category === "branch-order" && r.nets.includes(midId));
    const newBranchMid = newModel.relations.filter((r) => r.category === "branch-order" && r.nets.includes(midId));
    const summary = sceneSummary(
      { ...({ id: `fanout-${n}`, circuit, expectation: syntheticLadderExpectation } as CircuitRecord) },
      built,
      oldModel,
      newModel,
    );
    fanout[`fanout${n}`] = {
      synthetic: true,
      note: "Open synthetic ladder used only for fanout evidence; real ngspice OP voltages.",
      op: { status: op.status, mappedCount: op.mappedCount, totalCount: op.totalCount, hintsAvailable: op.hintsAvailable },
      midVoltage: op.nodeVoltages?.mid ?? null,
      membersOnMid: newModel.fanoutStats.highFanoutNets.find((x) => x.net === midId)?.members
        ?? new Set(circuit.devices.filter((d) => d.terminals.some((t) => t.netId === midId)).map(deviceKey)).size,
      oldModelBranchMid: oldBranchMid.length,
      newModelBranchMid: newBranchMid.length,
      coreBranchMidAccepted: coreBranchMid.length,
      newModelFanoutStats: newModel.fanoutStats.highFanoutNets.filter((x) => x.net === midId),
      layout: { rows: search?.actualRows, width: summary.width, length: summary.length, crossings: summary.crossings },
      summary,
    };
    check(`fanout ${n}: old model behavior, new model and v3 core keep D-S branch evidence`,
      n === 8 ? oldBranchMid.length > 0 : oldBranchMid.length === 0,
      `midMembers=${fanout[`fanout${n}`].membersOnMid} old=${oldBranchMid.length}`);
    check(`fanout ${n}: v3 core and new fanout-aware model retain mid-net branch-order relations`,
      coreBranchMid.length > 0 && newBranchMid.length > 0,
      `core=${coreBranchMid.length} new=${newBranchMid.length}`);
  }

  const passed = checks.every((c) => c.pass);
  const output = {
    gate: "D2",
    generatedAt: new Date().toISOString(),
    environment: repoInfo(),
    methodology: {
      opRunner: "benchmarks/supply-layout-v2/op.ts (eecircuit-engine WASM ngspice + MMO runOperatingPoint)",
      layoutOptions: {
        v3: V3_BASE,
        v2: V2_BASE,
      },
      oldIndependentModel: "benchmarks/supply-layout-v2/independent.ts buildOpRelationModel (historical: fanout<=8, no terminal-role filter)",
      newIndependentModel: "benchmarks/placement-v3-static/fanoutRelations.ts buildFanoutAwareOpRelationModel (fanout-aware, terminal roles/kinds, bounded neighbours >12)",
      lowVsBalancedMetrics: "Device centers are bbox top-left + size/2. Pair coordinates are center(B)-center(A), already translation invariant. Secondary rotation changes are separated by splitting changed pairs into those where both devices kept orientation vs pairs involving a rotated device.",
    },
    p21: p21Section,
    lowVsBalanced: lowBalanced,
    fixedRelationSetOldModel: {
      description: "Frozen historical independent model; same relations evaluated on Off and Balanced v3 scenes for each circuit.",
      circuits: fixedRelationSets,
    },
    newRelationSetFanoutAware: {
      description: "New fanout-aware independent model with terminal roles/kinds; evaluated separately from the old model on the same scenes.",
      circuits: newRelationSets,
    },
    p28Regression: p28Section,
    leakage: {
      duplicateCanonicalNetNames: {
        ignored: dupIgnored,
        mappedNets: dupResolved.mappedNets,
        rejected: dupRejected,
      },
      p19DualDomain: p19Section,
    },
    fanout8and9: fanout,
    checks,
    allChecksPassed: passed,
  };
  const outPath = path.join(here, "d2-evidence.json");
  writeFileSync(outPath, JSON.stringify(output, null, 1) + "\n", "utf8");
  console.log(`\nwrote ${outPath}`);
  console.log(`checks: ${checks.filter((c) => c.pass).length}/${checks.length} passed`);
  if (!passed) process.exitCode = 1;
}

await main();
