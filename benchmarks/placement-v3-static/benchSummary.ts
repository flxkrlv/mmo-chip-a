/**
 * Gate E compact summary builder.
 *
 * Consumes the raw evidence produced by benchmark.ts and emits a compact,
 * committed summary.json. Heavy raw evidence (hints, sweeps, per-target
 * diagnostics) stays in results/ (gitignored).
 */
import {
  median,
  naturalCompare,
  round1,
  round2,
  hasExpectation,
  type RawMainRecord,
  type RawModeResult,
  type OpBundle,
  type UniverseRecord,
} from "./benchLib";
import type { TimingRaw, DeterminismRaw, BalancedFixedRaw, WideEntry, WideEntry as WideEntryType, TriggerEntry } from "./benchPhases";
import type { SweepsRaw } from "./benchSweeps";
import {
  summarizeTiming,
  summarizeDeterminism,
  summarizeWide,
  summarizeBalanced,
  summarizeSweeps,
  summarizeTriggers,
  buildChecks,
  type SummaryParts,
} from "./benchChecks";

export interface AnalysisNote {
  cause: string;
  rejectedAlternative: string;
  usefulResult: string;
}

export interface RawEvidence {
  schema: string;
  flags: Record<string, unknown>;
  meta: {
    repoInfo: Record<string, unknown>;
    criteriaSha256: string;
    manifestSha256: string;
    manifestShaMatchesCriteria: boolean;
    criteria: any;
    manifest: { schema: string; count: number; examples: any[] };
    records: Array<{
      id: string;
      universe: string;
      title: string;
      category: string;
      file: string;
      origin?: string;
      complexity?: string;
      complexDemo?: boolean;
    }>;
  };
  main: Record<string, RawMainRecord>;
  op: {
    runnerAvailable: boolean;
    runnerError?: string;
    bundles: Record<string, OpBundle>;
  };
  timing?: TimingRaw;
  determinism?: DeterminismRaw;
  balanced?: BalancedFixedRaw;
  wide?: { entries: WideEntryType[]; allPassed: boolean };
  sweeps?: SweepsRaw;
  triggers?: TriggerEntry[];
  triggerAnalysis?: Record<string, AnalysisNote>;
  sweepExplanations?: Record<string, string>;
}

const ratioOrNull = (a: number | undefined, b: number | undefined): number | null => {
  if (a === undefined || b === undefined || !Number.isFinite(a) || !Number.isFinite(b) || b === 0) return null;
  return Math.round((a / b) * 10000) / 10000;
};

function modeSummary(run: RawModeResult) {
  const base = {
    status: run.status,
    error: run.error,
    backend: run.backend,
    placementVersion: run.placementVersion,
    fallbackReason: run.fallbackReason,
    wallMs: run.wallMs,
    graphPass: run.graphPass,
    structuralPass: run.structuralPass,
    railPass: run.railPass,
  };
  if (run.status !== "ok" || !run.metrics) return base;
  const m = run.metrics;
  return {
    ...base,
    length: m.wireLengthTotal,
    signalLength: m.wireLengthSignal,
    railLength: m.railTotalLength,
    width: m.bboxWidth,
    height: m.bboxHeight,
    aspectRatio: m.aspectRatio,
    rows: m.rows,
    measuredSceneRows: run.diag.measuredSceneRows,
    crossings: m.crossings,
    bends: m.bends,
    symbolOverlaps: m.symbolOverlaps,
    wireIntrusions: m.wireIntrusions,
    foreignContacts: m.foreignContacts,
    connectivityViolations: m.connectivityViolations,
    labelOverlaps: m.labelOverlaps,
    labelWireOverlaps: m.labelWireOverlaps,
    semanticGroups: m.semanticGroups,
    semanticGroupsPreserved: m.semanticGroupsPreserved,
    explicitMosBulkLeads: m.explicitMosBulkLeads,
    deviceCount: m.deviceCount,
    blockCount: m.blockCount,
    placementMs: m.placementMs,
    routingMs: m.routingMs,
    totalMs: m.totalMs,
    concreteViolationCount: (run.concreteViolations ?? []).length,
  };
}

function diagSummary(run: RawModeResult) {
  const d: any = run.diag ?? {};
  const guard = Array.isArray(d.softGuard) ? d.softGuard : [];
  return {
    backend: d.backend,
    placementVersion: d.placementVersion,
    layoutShape: d.layoutShape,
    requestedRows: d.requestedRows,
    actualRows: d.actualRows,
    measuredSceneRows: d.measuredSceneRows,
    naturalHeight: d.naturalHeight,
    baselineRows: d.baselineRows,
    logicalRows: d.logicalRows,
    selectedHeight: d.selectedHeight,
    targetRowsSearched: d.targetRowsSearched,
    distinctGeometries: d.distinctGeometries,
    searchedAboveNatural: d.searchedAboveNatural,
    refinement: d.refinement,
    softGuardRejected: guard.filter((g: any) => g.decision === "rejected").length,
    softGuardAccepted: guard.filter((g: any) => g.decision === "accepted").length,
    rawCandidatesAnalyzed: d.rawCandidatesAnalyzed,
    candidateCount: d.candidateCount,
    routedFinalists: d.routedFinalists,
    dominanceFiltered: d.dominanceFiltered,
    selectedCandidate: d.selectedCandidate,
    railModeEffective: d.railModeEffective,
    railReasons: d.railReasons,
    rowLimitMode: d.rowLimitMode,
    rowLimitSatisfied: d.rowLimitSatisfied,
    rowLimitApplied: d.rowLimitApplied,
    rowViolations: d.rowViolations,
    strictFailure: d.strictFailure,
    strictFailureKind: d.strictFailureKind,
    strictFailureReason: d.strictFailureReason,
    fallbackReason: d.fallbackReason,
    influence: d.influence,
    operatingPoint: d.operatingPoint,
    mappedNets: d.mappedNets,
    totalNets: d.totalNets,
    semanticGroups: d.semanticGroups,
    semanticGroupsPreserved: d.semanticGroupsPreserved,
    timings: d.timings,
    warnings: Array.isArray(d.warnings) ? d.warnings.slice(0, 8) : [],
  };
}

export interface CircuitSummary {
  id: string;
  universe: string;
  title: string;
  category: string;
  origin?: string;
  complexity?: string;
  complexDemo?: boolean;
  legacy: ReturnType<typeof modeSummary>;
  v2: ReturnType<typeof modeSummary>;
  v3: ReturnType<typeof modeSummary>;
  diag: { legacy: ReturnType<typeof diagSummary>; v2: ReturnType<typeof diagSummary>; v3: ReturnType<typeof diagSummary> };
  ratios: {
    v2OverLegacyLength: number | null;
    v3OverLegacyLength: number | null;
    v3OverV2Length: number | null;
    v2OverLegacyWidth: number | null;
    v3OverLegacyWidth: number | null;
    v3MinusLegacyLength: number | null;
    v3MinusLegacyCrossings: number | null;
    v3MinusLegacyWidth: number | null;
  };
  checks: {
    pairValid: boolean;
    pairInvalidReasons: string[];
    newGraphViolations: { v2: string[]; v3: string[] };
    electricalEquivalence: { v2: string[]; v3: string[] };
    newConcreteViolations: { v2: string[]; v3: string[] };
    bulkConsistent: boolean;
  };
}

function buildCircuit(record: RawEvidence["meta"]["records"][number], rec: RawMainRecord): CircuitSummary {
  const lm = rec.modes.legacy.metrics;
  const bm = rec.modes.v2.metrics;
  const cm = rec.modes.v3.metrics;
  const legacyGraph = new Set(rec.legacyGraphViolations ?? []);
  const v2GraphNew = rec.modes.v2.graphViolations.filter((v) => !legacyGraph.has(v));
  const v3GraphNew = rec.modes.v3.graphViolations.filter((v) => !legacyGraph.has(v));
  const pairInvalidReasons: string[] = [];
  const expectSemantic = (mode: "legacy" | "v2" | "v3") => {
    const run = rec.modes[mode];
    if (run.status !== "ok") pairInvalidReasons.push(`${mode}: status ${run.status}${run.error ? ` (${run.error})` : ""}`);
    if (run.backend && run.backend !== "semantic") pairInvalidReasons.push(`${mode}: backend ${run.backend}`);
    if (run.fallbackReason) pairInvalidReasons.push(`${mode}: fallback ${run.fallbackReason}`);
    if (mode === "v2" && run.status === "ok" && run.placementVersion !== "v2") {
      pairInvalidReasons.push(`v2: placementVersion ${String(run.placementVersion)}`);
    }
    if (mode === "v3" && run.status === "ok" && run.placementVersion !== "v3") {
      pairInvalidReasons.push(`v3: placementVersion ${String(run.placementVersion)}`);
    }
  };
  expectSemantic("legacy");
  expectSemantic("v2");
  expectSemantic("v3");
  const bulkConsistent = lm && cm ? lm.explicitMosBulkLeads === cm.explicitMosBulkLeads : true;
  return {
    id: record.id,
    universe: record.universe,
    title: record.title,
    category: record.category,
    origin: record.origin,
    complexity: record.complexity,
    complexDemo: record.complexDemo,
    legacy: modeSummary(rec.modes.legacy),
    v2: modeSummary(rec.modes.v2),
    v3: modeSummary(rec.modes.v3),
    diag: {
      legacy: diagSummary(rec.modes.legacy),
      v2: diagSummary(rec.modes.v2),
      v3: diagSummary(rec.modes.v3),
    },
    ratios: {
      v2OverLegacyLength: ratioOrNull(bm?.wireLengthTotal, lm?.wireLengthTotal),
      v3OverLegacyLength: ratioOrNull(cm?.wireLengthTotal, lm?.wireLengthTotal),
      v3OverV2Length: ratioOrNull(cm?.wireLengthTotal, bm?.wireLengthTotal),
      v2OverLegacyWidth: ratioOrNull(bm?.bboxWidth, lm?.bboxWidth),
      v3OverLegacyWidth: ratioOrNull(cm?.bboxWidth, lm?.bboxWidth),
      v3MinusLegacyLength: lm && cm ? Math.round((cm.wireLengthTotal - lm.wireLengthTotal) * 100) / 100 : null,
      v3MinusLegacyCrossings: lm && cm ? cm.crossings - lm.crossings : null,
      v3MinusLegacyWidth: lm && cm ? Math.round((cm.bboxWidth - lm.bboxWidth) * 100) / 100 : null,
    },
    checks: {
      pairValid: pairInvalidReasons.length === 0,
      pairInvalidReasons,
      newGraphViolations: { v2: v2GraphNew, v3: v3GraphNew },
      electricalEquivalence: {
        v2: rec.modes.v2.electricalEquivalenceViolations ?? [],
        v3: rec.modes.v3.electricalEquivalenceViolations ?? [],
      },
      newConcreteViolations: {
        v2: rec.modes.v2.newConcreteViolations ?? [],
        v3: rec.modes.v3.newConcreteViolations ?? [],
      },
      bulkConsistent,
    },
  };
}

interface SetInput {
  key: string;
  label: string;
  ids: string[];
  expectedCount: number;
  note?: string;
}

function summarizeSet(
  input: SetInput,
  raw: RawEvidence,
  circuits: Map<string, CircuitSummary>,
): Record<string, unknown> {
  const { key, label, ids, expectedCount, note } = input;
  const uniqueIds = [...new Set(ids)];
  const N = uniqueIds.length;
  const found: CircuitSummary[] = [];
  const missing: string[] = [];
  for (const id of uniqueIds) {
    const c = circuits.get(id);
    if (c) found.push(c);
    else missing.push(id);
  }
  const failures: Array<Record<string, unknown>> = [];
  const fallbacks: Array<Record<string, unknown>> = [];
  const newErrors: Array<Record<string, unknown>> = [];
  const v2NewErrors: Array<Record<string, unknown>> = [];
  let pairs = 0;
  let graphFailures = 0;
  let structuralFailures = 0;
  let railFailures = 0;
  let v2GraphFailures = 0;
  let v2StructuralFailures = 0;
  let v2RailFailures = 0;
  let legacyStructuralFailures = 0;
  let legacyRailFailures = 0;
  let v3NewErrorCount = 0;
  let v2NewErrorCount = 0;
  for (const c of found) {
    const rec = raw.main[c.id];
    for (const mode of ["legacy", "v2", "v3"] as const) {
      const run = rec.modes[mode];
      if (run.status !== "ok") {
        failures.push({ id: c.id, mode, error: run.error ?? "status error" });
      }
      const expectedVersion = mode === "v2" ? "v2" : mode === "v3" ? "v3" : undefined;
      if (run.status === "ok" && (
        run.fallbackReason
        || (run.backend && run.backend !== "semantic")
        || (expectedVersion && run.placementVersion !== expectedVersion)
      )) {
        fallbacks.push({
          id: c.id, mode, backend: run.backend, placementVersion: run.placementVersion, fallbackReason: run.fallbackReason,
        });
      }
    }
    if (c.checks.pairValid) pairs += 1;
    const graphNew = c.checks.newGraphViolations.v3;
    const elec = c.checks.electricalEquivalence.v3;
    const conc = c.checks.newConcreteViolations.v3;
    if (!rec.modes.v3.graphPass || graphNew.length) graphFailures += 1;
    if (rec.modes.v3.structuralPass === false) structuralFailures += 1;
    if (rec.modes.v3.railPass === false) railFailures += 1;
    if (rec.modes.legacy.structuralPass === false) legacyStructuralFailures += 1;
    if (rec.modes.legacy.railPass === false) legacyRailFailures += 1;
    if (rec.modes.v2.structuralPass === false) v2StructuralFailures += 1;
    if (rec.modes.v2.railPass === false) v2RailFailures += 1;
    if (!rec.modes.v2.graphPass || c.checks.newGraphViolations.v2.length) v2GraphFailures += 1;
    const v3Items = [
      ...graphNew.map((item) => ({ id: c.id, mode: "v3", kind: "graph", item })),
      ...elec.map((item) => ({ id: c.id, mode: "v3", kind: "electrical-equivalence", item })),
      ...conc.map((item) => ({ id: c.id, mode: "v3", kind: "visible-geometry", item })),
    ];
    const v2Items = [
      ...c.checks.newGraphViolations.v2.map((item) => ({ id: c.id, mode: "v2", kind: "graph", item })),
      ...c.checks.electricalEquivalence.v2.map((item) => ({ id: c.id, mode: "v2", kind: "electrical-equivalence", item })),
      ...c.checks.newConcreteViolations.v2.map((item) => ({ id: c.id, mode: "v2", kind: "visible-geometry", item })),
    ];
    v3NewErrorCount += v3Items.length;
    v2NewErrorCount += v2Items.length;
    newErrors.push(...v3Items);
    v2NewErrors.push(...v2Items);
  }

  const paired = found.filter((c) => c.checks.pairValid && c.legacy.status === "ok" && c.v3.status === "ok" && c.v2.status === "ok") as Array<
    CircuitSummary & {
      legacy: any; v2: any; v3: any;
    }
  >;
  const measured = paired.filter((c) => typeof c.legacy.length === "number" && typeof c.v3.length === "number");
  const sum = (pick: (c: any) => number | undefined) =>
    Math.round(measured.reduce((acc, c) => acc + (pick(c) ?? 0), 0) * 100) / 100;
  const sumLegacy = sum((c) => c.legacy.length);
  const sumV2 = sum((c) => c.v2.length);
  const sumV3 = sum((c) => c.v3.length);
  const zeroLegacyBaselines = measured.filter((c) => !c.legacy.length).map((c) => c.id);
  const v2Ratios = measured.filter((c) => c.legacy.length > 0).map((c) => c.v2.length / c.legacy.length);
  const v3Ratios = measured.filter((c) => c.legacy.length > 0).map((c) => c.v3.length / c.legacy.length);
  const v3OverV2Ratios = measured.filter((c) => c.v2.length > 0).map((c) => c.v3.length / c.v2.length);
  const sumCrossingsLegacy = sum((c) => c.legacy.crossings);
  const sumCrossingsV2 = sum((c) => c.v2.crossings);
  const sumCrossingsV3 = sum((c) => c.v3.crossings);
  const sumWidthLegacy = sum((c) => c.legacy.width);
  const sumWidthV2 = sum((c) => c.v2.width);
  const sumWidthV3 = sum((c) => c.v3.width);

  const deltaFor = (c: any) => Math.round((c.v3.length - c.legacy.length) * 100) / 100;
  const improvements = [...measured]
    .filter((c) => deltaFor(c) < 0)
    .sort((a, b) => deltaFor(a) - deltaFor(b) || naturalCompare(a.id, b.id))
    .slice(0, 10)
    .map((c) => ({
      id: c.id,
      legacyLength: c.legacy.length,
      v2Length: c.v2.length,
      v3Length: c.v3.length,
      delta: deltaFor(c),
      ratioV3OverLegacy: ratioOrNull(c.v3.length, c.legacy.length),
      ratioV3OverV2: ratioOrNull(c.v3.length, c.v2.length),
      crossings: { legacy: c.legacy.crossings, v2: c.v2.crossings, v3: c.v3.crossings },
    }));
  const improvementCount = measured.filter((c) => deltaFor(c) < 0).length;
  const improvementVsV2Count = measured.filter((c) => c.v3.length < c.v2.length).length;
  const worstRank = (c: any) => {
    if (c.legacy.length > 0) return c.v3.length / c.legacy.length;
    return c.v3.length > 0 ? Number.MAX_SAFE_INTEGER : 1;
  };
  const worstCases = [...measured]
    .sort((a, b) => worstRank(b) - worstRank(a) || naturalCompare(a.id, b.id))
    .slice(0, 5)
    .map((c) => ({
      id: c.id,
      legacyLength: c.legacy.length,
      v2Length: c.v2.length,
      v3Length: c.v3.length,
      delta: deltaFor(c),
      ratioV3OverLegacy: ratioOrNull(c.v3.length, c.legacy.length),
      ratioV3OverV2: ratioOrNull(c.v3.length, c.v2.length),
      width: { legacy: c.legacy.width, v2: c.v2.width, v3: c.v3.width },
      crossings: { legacy: c.legacy.crossings, v2: c.v2.crossings, v3: c.v3.crossings },
    }));

  const pass = N > 0
    && N === expectedCount
    && missing.length === 0
    && failures.length === 0
    && fallbacks.length === 0
    && pairs === N
    && v3NewErrorCount === 0
    && graphFailures === 0
    && structuralFailures === 0
    && railFailures === 0;
  return {
    key,
    label,
    note,
    expectedCount,
    N,
    ids: uniqueIds,
    measuredCount: found.length,
    pairs,
    failures,
    fallbacks,
    missing,
    newErrorCount: v3NewErrorCount,
    newErrors: newErrors.slice(0, 40),
    v2NewErrorCount,
    v2NewErrors: v2NewErrors.slice(0, 20),
    graphFailures,
    structuralFailures,
    railFailures,
    v2GraphFailures,
    v2StructuralFailures,
    v2RailFailures,
    legacyStructuralFailures,
    legacyRailFailures,
    pass,
    zeroLegacyBaselines,
    sums: {
      legacyLength: sumLegacy,
      v2Length: sumV2,
      v3Length: sumV3,
      legacyWidth: sumWidthLegacy,
      v2Width: sumWidthV2,
      v3Width: sumWidthV3,
      legacyCrossings: sumCrossingsLegacy,
      v2Crossings: sumCrossingsV2,
      v3Crossings: sumCrossingsV3,
    },
    ratios: {
      medianV2OverLegacyLength: median(v2Ratios) === null ? null : Math.round(median(v2Ratios)! * 10000) / 10000,
      medianV3OverLegacyLength: median(v3Ratios) === null ? null : Math.round(median(v3Ratios)! * 10000) / 10000,
      medianV3OverV2Length: median(v3OverV2Ratios) === null ? null : Math.round(median(v3OverV2Ratios)! * 10000) / 10000,
      sumV2OverLegacyLength: ratioOrNull(sumV2, sumLegacy),
      sumV3OverLegacyLength: ratioOrNull(sumV3, sumLegacy),
      sumV3OverLegacyCrossings: sumCrossingsLegacy > 0 ? Math.round((sumCrossingsV3 / sumCrossingsLegacy) * 10000) / 10000 : null,
      sumV3OverLegacyWidth: ratioOrNull(sumWidthV3, sumWidthLegacy),
    },
    improvementCount,
    improvementVsV2Count,
    improvements,
    worstCases,
  };
}

function buildSets(raw: RawEvidence, circuits: Map<string, CircuitSummary>) {
  const criteria = raw.meta.criteria;
  const records = raw.meta.records;
  const fixtureIds = records.filter((r) => r.universe === "fixtures").map((r) => r.id);
  const historicalIds = records.filter((r) => r.universe === "historical").map((r) => r.id);
  const demoIds = criteria?.sets?.demo?.ids ?? records.filter((r) => r.universe === "demo").map((r) => r.id);
  const inputs: SetInput[] = [
    { key: "demo", label: "Public demo set (21 required minimum)", ids: demoIds, expectedCount: Number(criteria?.sets?.demo?.expectedCount ?? 21) },
    { key: "historical", label: "Historical 18 regression", ids: historicalIds, expectedCount: Number(criteria?.sets?.historical?.expectedCount ?? 18) },
    { key: "fixtures", label: "Fixtures 28 regression", ids: fixtureIds, expectedCount: Number(criteria?.sets?.fixtures?.expectedCount ?? 28) },
    { key: "largeAnalogFixed", label: "Fixed Large Analog (P1)", ids: criteria?.sets?.largeAnalogFixed?.ids ?? [], expectedCount: Number(criteria?.sets?.largeAnalogFixed?.expectedCount ?? 6) },
    { key: "largeAnalogExtended", label: "Extended Large Analog (+p15, p17)", ids: criteria?.sets?.largeAnalogExtended?.ids ?? [], expectedCount: Number(criteria?.sets?.largeAnalogExtended?.expectedCount ?? 8) },
    { key: "old17ReproductionOnly", label: "Old 17 reproduction only (not used for P1)", ids: criteria?.sets?.old17ReproductionOnly?.ids ?? [], expectedCount: Number(criteria?.sets?.old17ReproductionOnly?.expectedCount ?? 17), note: "Reproduces the previous report only; never used to declare P1 Large Analog." },
    { key: "balancedOpFixed", label: "Balanced OP fixed set", ids: criteria?.sets?.balancedOpFixed?.ids ?? [], expectedCount: Number(criteria?.sets?.balancedOpFixed?.expectedCount ?? 9) },
  ];
  const regressionRecords = records.filter((r) => r.universe !== "demo");
  const passiveIds = regressionRecords.filter((r) => r.category === "passive").map((r) => r.id);
  const syntheticIds = regressionRecords.filter((r) => ["parallel-matrix", "passive", "edge-case", "supply"].includes(r.category)).map((r) => r.id);
  inputs.push({ key: "passiveNetworks", label: "Passive networks (regression)", ids: passiveIds, expectedCount: passiveIds.length });
  inputs.push({ key: "syntheticStress", label: "Synthetic / stress tests (parallel-matrix, passive, edge-case, supply)", ids: syntheticIds, expectedCount: syntheticIds.length });
  const origins = ["builtin-inline", "repository-example", "amschem-spectre"] as const;
  for (const origin of origins) {
    const ids = records.filter((r) => r.universe === "demo" && r.origin === origin).map((r) => r.id);
    inputs.push({ key: `demoOrigin:${origin}`, label: `Demo origin: ${origin}`, ids, expectedCount: ids.length });
  }
  const complexities = ["small", "medium", "large"] as const;
  for (const complexity of complexities) {
    const ids = records.filter((r) => r.universe === "demo" && r.complexity === complexity).map((r) => r.id);
    inputs.push({ key: `demoComplexity:${complexity}`, label: `Demo complexity: ${complexity}`, ids, expectedCount: ids.length });
  }
  const complexIds = records.filter((r) => r.universe === "demo" && r.complexDemo).map((r) => r.id);
  inputs.push({
    key: "demoComplexRule",
    label: "Complex demo rule: hierarchy.blocks > 0 OR components >= 10",
    ids: complexIds,
    expectedCount: complexIds.length,
  });
  const sets: Record<string, Record<string, unknown>> = {};
  for (const input of inputs) sets[input.key] = summarizeSet(input, raw, circuits);
  return sets;
}

function buildControl(raw: RawEvidence) {
  const criteria = raw.meta.criteria;
  const ref = criteria?.controlReference ?? {};
  const definedRows: any[] = Array.isArray(ref.rows) ? ref.rows : [];
  const recByIdOrPrefix = (id: string) =>
    raw.main[id] ?? Object.values(raw.main).find((rec) => rec.id.startsWith(`${id}-`));
  const measuredRows = definedRows.map((refRow) => {
    const rec = recByIdOrPrefix(refRow.id);
    const lm = rec?.modes?.legacy?.metrics;
    const bm = rec?.modes?.v2?.metrics;
    const cm = rec?.modes?.v3?.metrics;
    const pick = (m: any) => m ? {
      length: m.wireLengthTotal,
      width: m.bboxWidth,
      height: m.bboxHeight,
      rows: m.rows,
      crossings: m.crossings,
    } : null;
    return {
      id: refRow.id,
      expected: {
        legacyLength: refRow.legacyLength,
        v2Length: refRow.v2Length,
        legacyRows: refRow.legacyRows,
        v2Rows: refRow.v2Rows,
        legacyWidth: refRow.legacyWidth,
        v2Width: refRow.v2Width,
      },
      measured: { legacy: pick(lm), v2: pick(bm), v3: pick(cm) },
      ratioV2OverLegacyLength: ratioOrNull(bm?.wireLengthTotal, lm?.wireLengthTotal),
      delta: {
        legacyLength: lm ? round2(lm.wireLengthTotal - refRow.legacyLength) : null,
        v2Length: bm ? round2(bm.wireLengthTotal - refRow.v2Length) : null,
        legacyRows: lm ? lm.rows - refRow.legacyRows : null,
        v2Rows: bm ? bm.rows - refRow.v2Rows : null,
        legacyWidth: lm ? round2(lm.bboxWidth - refRow.legacyWidth) : null,
        v2Width: bm ? round2(bm.bboxWidth - refRow.v2Width) : null,
      },
      exactLengths: {
        legacy: lm ? lm.wireLengthTotal === refRow.legacyLength : false,
        v2: bm ? bm.wireLengthTotal === refRow.v2Length : false,
      },
    };
  });
  const fixedIds: string[] = criteria?.sets?.largeAnalogFixed?.ids ?? [];
  const sixRows = measuredRows.filter((r) =>
    fixedIds.some((fid) => fid === r.id || fid.startsWith(`${r.id}-`)),
  );
  const sixRatios = sixRows.map((r) => r.ratioV2OverLegacyLength).filter((v): v is number => typeof v === "number");
  const allRatios = measuredRows.map((r) => r.ratioV2OverLegacyLength).filter((v): v is number => typeof v === "number");
  const historicalRatios: number[] = [];
  for (const rec of Object.values(raw.main)) {
    if (rec.universe !== "historical") continue;
    const l = rec.modes.legacy.metrics?.wireLengthTotal;
    const b = rec.modes.v2.metrics?.wireLengthTotal;
    if (l && b) historicalRatios.push(b / l);
  }
  const medianSix = median(sixRatios);
  const expectedMedianSix = Number(ref.expectedMedianSixV2OverLegacy ?? 1.39);
  const p12Ref = ref.p12Continuous ?? {};
  const p12 = raw.main["p12-par-14-d8"];
  const p12L = p12?.modes?.legacy?.metrics;
  const p12B = p12?.modes?.v2?.metrics;
  return {
    note: ref.note ?? "Independent review values remeasured on the fixed build; not tuned to.",
    rows: measuredRows,
    medianSixV2OverLegacy: medianSix === null ? null : Math.round(medianSix * 10000) / 10000,
    expectedMedianSix,
    medianSixDelta: medianSix === null ? null : Math.round((medianSix - expectedMedianSix) * 10000) / 10000,
    medianSixWithinTolerance: medianSix === null ? false : Math.abs(medianSix - expectedMedianSix) <= 0.02,
    medianAllEightV2OverLegacy: median(allRatios) === null ? null : Math.round(median(allRatios)! * 10000) / 10000,
    previousMixedSampleMedianFromReview: Number(ref.expectedMixedSampleMedian ?? 1.084),
    historical18MedianV2OverLegacy: historicalRatios.length ? Math.round(median(historicalRatios)! * 10000) / 10000 : null,
    p12Continuous: {
      expectedLegacyLength: p12Ref.legacyLength ?? null,
      expectedV2Length: p12Ref.v2Length ?? null,
      legacyLength: p12L?.wireLengthTotal ?? null,
      v2Length: p12B?.wireLengthTotal ?? null,
      v3Length: p12?.modes?.v3?.metrics?.wireLengthTotal ?? null,
      legacyRows: p12L?.rows ?? null,
      v2Rows: p12B?.rows ?? null,
      v3Rows: p12?.modes?.v3?.metrics?.rows ?? null,
      deltaLegacy: p12L && p12Ref.legacyLength !== undefined ? round2(p12L.wireLengthTotal - p12Ref.legacyLength) : null,
      deltaV2: p12B && p12Ref.v2Length !== undefined ? round2(p12B.wireLengthTotal - p12Ref.v2Length) : null,
    },
  };
}

/** Strip absolute workspace paths from provenance (never commit local paths). */
function sanitizeRepoInfo(info: any): any {
  const out = info && typeof info === "object" ? { ...info } : {};
  for (const key of ["repoRoot", "root", "linkedPath", "cwd", "path"]) {
    if (key in out) delete out[key];
  }
  for (const side of ["mmo", "netlistdraw"]) {
    if (out[side] && typeof out[side] === "object") {
      out[side] = { ...out[side] };
      delete out[side].repoRoot;
      delete out[side].root;
      delete out[side].linkedPath;
      if (side === "netlistdraw") out[side].linkedPath = "node_modules/netlistdraw";
    }
  }
  return out;
}

export function summarizeEvidence(raw: RawEvidence): any {
  const circuits: CircuitSummary[] = [];
  for (const record of raw.meta.records) {
    const rec = raw.main[record.id];
    if (!rec) continue;
    circuits.push(buildCircuit(record, rec));
  }
  const byId = new Map(circuits.map((c) => [c.id, c]));
  const sets = buildSets(raw, byId);
  const control = buildControl(raw);
  const parts: SummaryParts = {
    timing: summarizeTiming(raw.timing, raw.meta.criteria),
    determinism: summarizeDeterminism(raw.determinism),
    wide: summarizeWide(raw.wide),
    balanced: summarizeBalanced(raw.balanced, raw.meta.criteria, raw.op),
    sweeps: summarizeSweeps(
      raw.sweeps,
      raw.meta.criteria,
      raw.sweepExplanations ?? {},
      raw.meta.records,
      raw.main,
      raw.op.bundles,
    ),
    triggers: summarizeTriggers(raw.triggers ?? [], raw.triggerAnalysis ?? {}),
  };
  const checks = buildChecks({ raw, circuits, byId, sets, control, parts });
  const counts: Record<string, number> = {};
  for (const r of raw.meta.records) counts[r.universe] = (counts[r.universe] ?? 0) + 1;
  const summary = {
    schema: "placement-v3-benchmark-summary/v1",
    generatedAt: new Date().toISOString(),
    flags: raw.flags,
    provenance: {
      repoInfo: sanitizeRepoInfo(raw.meta.repoInfo),
      criteriaSha256: raw.meta.criteriaSha256,
      manifestSha256: raw.meta.manifestSha256,
      manifestShaMatchesCriteria: raw.meta.manifestShaMatchesCriteria,
      recordCounts: counts,
      mainComparison: raw.meta.criteria?.mainComparison,
      p15p23Note: "p15 and p23 were visible in the review and are not blind holdouts; they stay in the extended and fixed sets.",
      method: "Wire length = merged collinear segments per net (wireBreakdown); crossings/bbox from computeBenchmarkMetrics on the final scene; rows from diagnostics.actualRows validated against measureRowsFromScene on the final scene; timing primary = diagnostics analysis+candidates placement plus routing, wall/render reported separately.",
      zeroBaselineRule: "Ratios are null when the legacy baseline is zero; the absolute delta is reported instead.",
      emptySetRule: "An empty set never passes (N > 0 is required).",
    },
    control,
    sets,
    circuits,
    timing: parts.timing,
    determinism: parts.determinism,
    wide: parts.wide,
    balanced: parts.balanced,
    sweeps: parts.sweeps,
    triggers: parts.triggers,
    p0: checks.p0,
    p1: checks.p1,
    verdict: checks.verdict,
    externalChecksNote: "Tests, typecheck, production builds, clean-copy verification, browser QA and manual review are recorded separately in docs/supply-oriented-layout/v3-final-report.md; this JSON only claims checks it measured.",
  };
  return summary;
}

export { round1, round2, hasExpectation };
