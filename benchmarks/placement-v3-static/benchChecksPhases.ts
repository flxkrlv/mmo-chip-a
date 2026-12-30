/**
 * Gate E phase summaries: timing, determinism, Wide branch floors, OP
 * Balanced evidence and individual trigger analysis.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { median, round2, naturalCompare, type OpBundle } from "./benchLib";
import type {
  TimingRaw,
  DeterminismRaw,
  BalancedFixedRaw,
  BalancedModeSummary,
  BalancedCircuitRaw,
  RelationEvalSummary,
  WideEntry,
  TriggerEntry,
} from "./benchPhases";
import { here } from "./paths";
import type { AnalysisNote } from "./benchSummary";

export interface SummaryParts {
  timing: Record<string, unknown>;
  determinism: Record<string, unknown>;
  wide: Record<string, unknown>;
  balanced: Record<string, unknown>;
  sweeps: Record<string, unknown>;
  triggers: Record<string, unknown>;
}

const round4 = (value: number) => Math.round(value * 10000) / 10000;
const ratioOrNull = (a: number | null | undefined, b: number | null | undefined): number | null => {
  if (a === null || a === undefined || b === null || b === undefined) return null;
  if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) return null;
  return round4(a / b);
};

// ───────────────────────────── Timing ─────────────────────────────

export function summarizeTiming(timing: TimingRaw | undefined, criteria: any): Record<string, unknown> {
  const cfg = criteria?.thresholds?.p1?.fixedLargeAnalog ?? {};
  const threshold = Number(cfg.medianPlacementPlusRoutingRatioV3OverLegacyMax ?? 2.0);
  const warmupMin = Number(cfg.warmupRuns ?? 1);
  const repeatsMin = Number(cfg.repeatsMin ?? 5);
  const fixedIds: string[] = criteria?.sets?.largeAnalogFixed?.ids ?? [];
  const circuits = (timing?.circuits ?? []).map((c) => ({
    id: c.id,
    legacy: { ...c.legacy },
    v2: { ...c.v2 },
    v3: { ...c.v3 },
    ratios: {
      v2OverLegacySum: ratioOrNull(c.v2.sumMs, c.legacy.sumMs),
      v3OverLegacySum: ratioOrNull(c.v3.sumMs, c.legacy.sumMs),
      v3OverV2Sum: ratioOrNull(c.v3.sumMs, c.v2.sumMs),
      renderV3OverLegacy: ratioOrNull(c.v3.renderMs, c.legacy.renderMs),
    },
    deltas: {
      v3MinusLegacySumMs: round2(c.v3.sumMs - c.legacy.sumMs),
      v3MinusV2SumMs: round2(c.v3.sumMs - c.v2.sumMs),
    },
  }));
  const v3OverLegacy = circuits.map((c) => c.ratios.v3OverLegacySum).filter((v): v is number => typeof v === "number");
  const v2OverLegacy = circuits.map((c) => c.ratios.v2OverLegacySum).filter((v): v is number => typeof v === "number");
  const v3OverV2 = circuits.map((c) => c.ratios.v3OverV2Sum).filter((v): v is number => typeof v === "number");
  const covered = fixedIds.length > 0 && fixedIds.every((id) => circuits.some((c) => c.id === id));
  const repeatsOk = !!timing && timing.repeats >= repeatsMin && timing.warmupRuns >= warmupMin;
  const medianV3OverLegacySum = median(v3OverLegacy);
  const pass = !!timing?.ran
    && covered
    && repeatsOk
    && v3OverLegacy.length === fixedIds.length
    && medianV3OverLegacySum !== null
    && medianV3OverLegacySum <= threshold;
  return {
    ran: !!timing?.ran,
    reason: timing?.reason,
    warmupRuns: timing?.warmupRuns ?? 0,
    repeats: timing?.repeats ?? 0,
    renderRepeats: timing?.renderRepeats ?? 0,
    warmupMin,
    repeatsMin,
    fixedIds,
    covered,
    repeatsOk,
    thresholdMedianV3OverLegacySum: threshold,
    medianV3OverLegacySum: medianV3OverLegacySum === null ? null : round4(medianV3OverLegacySum),
    medianV2OverLegacySum: median(v2OverLegacy) === null ? null : round4(median(v2OverLegacy)!),
    medianV3OverV2Sum: median(v3OverV2) === null ? null : round4(median(v3OverV2)!),
    metric: "placement (diagnostics analysis + candidates) + routing, median of repeats; wall and render measured separately",
    pass,
    circuits,
  };
}

// ───────────────────────────── Determinism ─────────────────────────────

export function summarizeDeterminism(det: DeterminismRaw | undefined): Record<string, unknown> {
  const circuits = (det?.circuits ?? []).map((c) => ({
    id: c.id,
    runs: 3,
    matchInProcess: c.matchInProcess,
    matchFreshProcess: c.matchFresh,
    freshFingerprintPresent: c.freshProcess.length > 0,
  }));
  const mismatches = det?.mismatches ?? [];
  const pass = !!det?.ran
    && !det.error
    && det.total > 0
    && det.total === circuits.length
    && mismatches.length === 0
    && circuits.length > 0
    && circuits.every((c) => c.matchInProcess && c.matchFreshProcess && c.freshFingerprintPresent);
  return {
    ran: !!det?.ran,
    error: det?.error,
    runsPerCircuit: 3,
    total: det?.total ?? 0,
    mismatches,
    pass,
    circuits,
  };
}

// ───────────────────────────── Wide ─────────────────────────────

export function summarizeWide(wide: { entries: WideEntry[]; allPassed: boolean } | undefined): Record<string, unknown> {
  const entries: WideEntry[] = wide?.entries ?? [];
  const expectedCount = 12;
  const allShapeOk = entries.length === expectedCount && entries.every((e) =>
    e.shape === "wide" && e.placementVersion === "v3" && e.backend === "semantic" && !e.fallbackReason);
  const allRowsOk = entries.length === expectedCount && entries.every((e) =>
    e.expectedDepth !== null && e.rows !== null && e.rows <= e.expectedDepth);
  const pass = entries.length === expectedCount
    && !!wide?.allPassed
    && entries.every((e) => e.pass && e.graphPass && e.structuralPass !== false && e.railPass !== false)
    && allShapeOk
    && allRowsOk;
  return {
    expectedCount,
    count: entries.length,
    allShapeOk,
    allRowsOk,
    expectedDepth: "Maximum branch depth from R<branch>_<index> names; fixed depth parallel branches must not add floors.",
    pass,
    entries,
  };
}

// ───────────────────────────── Triggers ─────────────────────────────

export function summarizeTriggers(
  triggers: TriggerEntry[],
  analysis: Record<string, AnalysisNote>,
): Record<string, unknown> {
  const items = triggers.map((t) => {
    const note = analysis[t.key];
    const noteOk = !!note
      && typeof note.cause === "string" && note.cause.trim().length > 0
      && typeof note.rejectedAlternative === "string" && note.rejectedAlternative.trim().length > 0
      && typeof note.usefulResult === "string" && note.usefulResult.trim().length > 0;
    const svgStatus: Record<string, unknown> = {};
    const svgIssues: string[] = [];
    for (const mode of ["legacy", "v2", "v3"] as const) {
      const info = t.svgs?.[mode];
      if (!info || info.error || info.valid !== true || !info.path || (info.issues?.length ?? 0) > 0) {
        svgIssues.push(`${mode}: ${info?.error ?? (info?.issues?.join("; ") || "missing or invalid SVG")}`);
        svgStatus[mode] = { valid: false, error: info?.error, issues: info?.issues, path: info?.path };
        continue;
      }
      const exists = existsSync(path.join(here, info.path));
      if (!exists) svgIssues.push(`${mode}: SVG file missing at ${info.path}`);
      svgStatus[mode] = { valid: exists, path: info.path, width: info.width, height: info.height, bytes: info.bytes };
    }
    return {
      key: t.key,
      id: t.id,
      universe: t.universe,
      metric: t.metric,
      threshold: t.threshold,
      growthPct: t.growthPct,
      increase: t.increase,
      legacy: t.legacy,
      v2: t.v2,
      v3: t.v3,
      note: t.note,
      analyzed: noteOk,
      analysis: noteOk ? { cause: note.cause.trim(), rejectedAlternative: note.rejectedAlternative.trim(), usefulResult: note.usefulResult.trim() } : null,
      svgValid: svgIssues.length === 0,
      svgIssues,
      svgs: svgStatus,
    };
  });
  const unanalyzed = items.filter((i) => !i.analyzed).map((i) => i.key);
  const invalidSvgs = items.filter((i) => !i.svgValid).map((i) => i.key);
  const thresholds = "wireLength >20% growth over legacy, bboxWidth >50% growth, crossings increase >=3; zero legacy length is reported with absolute delta";
  return {
    thresholds,
    count: items.length,
    analyzedCount: items.filter((i) => i.analyzed).length,
    unanalyzed,
    invalidSvgs,
    pass: items.length === items.filter((i) => i.analyzed && i.svgValid).length,
    items,
  };
}

// ───────────────────────────── Balanced OP ─────────────────────────────

function compactRelation(rel: RelationEvalSummary | undefined) {
  if (!rel) return null;
  return {
    denominator: rel.denominator,
    violations: rel.violations,
    violationsByCategory: rel.violationsByCategory,
    violatedIds: rel.violatedIds,
    exclusions: rel.exclusions,
  };
}

function compactBalancedMode(m: BalancedModeSummary | undefined) {
  if (!m) return { status: "missing", structureIntact: false, structureIssues: ["mode missing"] };
  const issues: string[] = [];
  if (m.status !== "ok") issues.push(`status ${m.status}${m.error ? `: ${m.error}` : ""}${m.reason ? ` (${m.reason})` : ""}`);
  if (m.status === "ok") {
    if (m.graphPass !== true) issues.push(`graph failed: ${(m.graphViolations ?? []).slice(0, 4).join("; ")}`);
    if ((m.newGraphViolations?.length ?? 0) > 0) issues.push(`new graph violations: ${m.newGraphViolations!.slice(0, 4).join("; ")}`);
    if (m.structuralPass === false) issues.push(`structural: ${(m.structuralViolations ?? []).slice(0, 4).join("; ")}`);
    if (m.railPass === false) issues.push(`rails: ${(m.railViolations ?? []).slice(0, 4).join("; ")}`);
    if ((m.electricalEquivalenceViolations?.length ?? 0) > 0) issues.push(`electrical equivalence: ${m.electricalEquivalenceViolations!.slice(0, 4).join("; ")}`);
    if ((m.newConcreteViolations?.length ?? 0) > 0) issues.push(`new visible geometry: ${m.newConcreteViolations!.slice(0, 4).join("; ")}`);
  }
  return {
    status: m.status,
    error: m.error,
    reason: m.reason,
    rows: m.rows,
    measuredSceneRows: m.measuredSceneRows,
    width: m.width,
    height: m.height,
    length: m.length,
    crossings: m.crossings,
    graphPass: m.graphPass,
    newGraphViolationCount: m.newGraphViolations?.length ?? 0,
    structuralPass: m.structuralPass,
    railPass: m.railPass,
    electricalEquivalenceViolationCount: m.electricalEquivalenceViolations?.length ?? 0,
    concreteViolationCount: m.concreteViolationCount ?? 0,
    fingerprint: m.fingerprint,
    influence: m.influence,
    operatingPoint: m.operatingPoint,
    newModel: compactRelation(m.newModel),
    oldModel: compactRelation(m.oldModel),
    structureIntact: m.status === "ok" && issues.length === 0,
    structureIssues: issues,
  };
}

function denEqual(a?: RelationEvalSummary, b?: RelationEvalSummary): boolean {
  if (!a || !b) return false;
  return a.denominator.local === b.denominator.local
    && a.denominator.branch === b.denominator.branch
    && a.denominator.group === b.denominator.group
    && a.denominator.total === b.denominator.total;
}

const sumViol = (list: any[], mode: string, model: "newModel" | "oldModel") =>
  list.reduce((acc, item) => acc + (item.modes[mode][model]?.violations?.total ?? 0), 0);
const sumDen = (list: any[], mode: string, model: "newModel" | "oldModel") =>
  list.reduce((acc, item) => acc + (item.modes[mode][model]?.denominator?.total ?? 0), 0);

export function summarizeBalanced(
  balanced: BalancedFixedRaw | undefined,
  criteria: any,
  op: { runnerAvailable: boolean; runnerError?: string; bundles: Record<string, OpBundle> },
): Record<string, unknown> {
  const fixedIds: string[] = criteria?.sets?.balancedOpFixed?.ids ?? [];
  const bundles = op?.bundles ?? {};
  const cfg = criteria?.thresholds?.p1?.balanced ?? {};
  const mustReduceAggregate = cfg.mustReduceAggregateViolations !== false;
  const mustPreserve = cfg.mustPreserveMandatoryStructure !== false;
  const items = fixedIds.map((id) => {
    const raw: BalancedCircuitRaw | undefined = balanced?.circuits?.[id];
    const bundle = bundles[id];
    const opAvailable = !!bundle && bundle.status === "ok" && !!bundle.hintsAvailable && !!bundle.hints;
    const modes = {
      off: compactBalancedMode(raw?.off),
      low: compactBalancedMode(raw?.low),
      balanced: compactBalancedMode(raw?.balanced),
      high: compactBalancedMode(raw?.high),
    };
    const newOff = modes.off.newModel?.violations.total;
    const newBal = modes.balanced.newModel?.violations.total;
    const oldOff = modes.off.oldModel?.violations.total;
    const oldBal = modes.balanced.oldModel?.violations.total;
    const denominatorEqualNew = denEqual((raw?.off.newModel), (raw?.balanced.newModel));
    const denominatorEqualOld = denEqual((raw?.off.oldModel), (raw?.balanced.oldModel));
    const improvementNew = typeof newOff === "number" && typeof newBal === "number" && newBal < newOff;
    const improvementOld = typeof oldOff === "number" && typeof oldBal === "number" && oldBal < oldOff;
    const regressionNew = typeof newOff === "number" && typeof newBal === "number" && newBal > newOff;
    const regressionOld = typeof oldOff === "number" && typeof oldBal === "number" && oldBal > oldOff;
    const zeroInitialError = typeof newOff === "number" && newOff === 0;
    const comparison = raw?.lowVsBalanced;
    return {
      id,
      op: {
        available: opAvailable,
        status: bundle?.status ?? "missing",
        reason: bundle?.reason,
        opStatus: bundle?.opStatus,
        mappedCount: bundle?.mappedCount,
        totalCount: bundle?.totalCount,
        referenceVoltage: bundle?.referenceVoltage,
        supplyVoltage: bundle?.supplyVoltage,
      },
      modes,
      deltas: {
        newModelViolations: typeof newOff === "number" && typeof newBal === "number" ? newBal - newOff : null,
        oldModelViolations: typeof oldOff === "number" && typeof oldBal === "number" ? oldBal - oldOff : null,
      },
      denominatorEqualNew,
      denominatorEqualOld,
      improvementNew,
      improvementOld,
      regressionNew,
      regressionOld,
      zeroInitialError,
      zeroInitialErrorStayedZeroNew: zeroInitialError && newBal === 0,
      global: comparison
        ? {
          centroidDelta: comparison.centroidDelta,
          orientationChanged: comparison.orientationChanged,
          orientationChangedCount: comparison.orientationChanged.length,
          unchangedOrientationPairChanges: comparison.classification.unchangedOrientationPairChanges,
          rotationCoupledPairChanges: comparison.classification.rotationCoupledPairChanges,
          globalEffectProven: comparison.classification.globalEffectProven,
          translationRemoved: comparison.classification.translationRemoved,
          sampleGlobalPairs: comparison.classification.sampleGlobalPairs,
        }
        : null,
    };
  });
  const opItems = items.filter((i) => i.op.available);
  const allOpAvailable = fixedIds.length > 0 && items.length === fixedIds.length && opItems.length === fixedIds.length;
  const allModesOk = opItems.length > 0 && opItems.every((i) =>
    (["off", "low", "balanced", "high"] as const).every((m) => i.modes[m].status === "ok"));
  const allStructureIntact = !mustPreserve || (opItems.length > 0 && opItems.every((i) =>
    (["off", "low", "balanced", "high"] as const).every((m) => i.modes[m].structureIntact)));
  const denominatorPairs = opItems.filter((i) => !i.denominatorEqualNew || !i.denominatorEqualOld).map((i) => i.id);
  const allDenominatorsEqual = opItems.length > 0 && denominatorPairs.length === 0;
  const improvementsNew = items.filter((i) => i.improvementNew).map((i) => ({
    id: i.id, off: i.modes.off.newModel?.violations.total ?? null, balanced: i.modes.balanced.newModel?.violations.total ?? null,
    delta: i.deltas.newModelViolations,
  }));
  const improvementsOld = items.filter((i) => i.improvementOld).map((i) => ({
    id: i.id, off: i.modes.off.oldModel?.violations.total ?? null, balanced: i.modes.balanced.oldModel?.violations.total ?? null,
    delta: i.deltas.oldModelViolations,
  }));
  const regressionsNew = items.filter((i) => i.regressionNew).map((i) => ({
    id: i.id, off: i.modes.off.newModel?.violations.total ?? null, balanced: i.modes.balanced.newModel?.violations.total ?? null,
  }));
  const regressionsOld = items.filter((i) => i.regressionOld).map((i) => ({
    id: i.id, off: i.modes.off.oldModel?.violations.total ?? null, balanced: i.modes.balanced.oldModel?.violations.total ?? null,
  }));
  const aggregate = {
    denominators: {
      offNew: sumDen(opItems, "off", "newModel"),
      balancedNew: sumDen(opItems, "balanced", "newModel"),
      offOld: sumDen(opItems, "off", "oldModel"),
      balancedOld: sumDen(opItems, "balanced", "oldModel"),
    },
    violations: {
      offNew: sumViol(opItems, "off", "newModel"),
      lowNew: sumViol(opItems, "low", "newModel"),
      balancedNew: sumViol(opItems, "balanced", "newModel"),
      highNew: sumViol(opItems, "high", "newModel"),
      offOld: sumViol(opItems, "off", "oldModel"),
      lowOld: sumViol(opItems, "low", "oldModel"),
      balancedOld: sumViol(opItems, "balanced", "oldModel"),
      highOld: sumViol(opItems, "high", "oldModel"),
    },
  };
  const aggregateReducedNew = aggregate.violations.balancedNew < aggregate.violations.offNew;
  const aggregateReducedOld = aggregate.violations.balancedOld < aggregate.violations.offOld;
  const lowVsBalancedGlobal = opItems.filter((i) => i.global?.globalEffectProven);
  const comparisons = items.filter((i) => i.global).map((i) => ({
    id: i.id,
    globalEffectProven: i.global?.globalEffectProven ?? false,
    unchangedOrientationPairChanges: i.global?.unchangedOrientationPairChanges ?? 0,
    orientationChangedCount: i.global?.orientationChangedCount ?? 0,
    centroidDelta: i.global?.centroidDelta,
  }));
  const p22PlusTwo = comparisons.some((c) => c.id === "p22-boosted-node")
    && comparisons.filter((c) => c.id !== "p22-boosted-node").length >= 2;
  const zeroInitialErrorCases = items.filter((i) => i.zeroInitialError).map((i) => ({
    id: i.id,
    offNew: i.modes.off.newModel?.violations.total ?? null,
    balancedNew: i.modes.balanced.newModel?.violations.total ?? null,
    lowNew: i.modes.low.newModel?.violations.total ?? null,
    highNew: i.modes.high.newModel?.violations.total ?? null,
    stayedZeroNew: i.zeroInitialErrorStayedZeroNew,
    offOld: i.modes.off.oldModel?.violations.total ?? null,
    balancedOld: i.modes.balanced.oldModel?.violations.total ?? null,
  }));
  const p28Raw = balanced?.p28 as any;
  const p28Present = !!p28Raw && !!p28Raw.v2?.off && !!p28Raw.v2?.balanced && !!p28Raw.v3?.off && !!p28Raw.v3?.balanced;
  let p28Analysis = "p28 evidence missing.";
  if (p28Present) {
    const v2o = p28Raw.v2.off, v2b = p28Raw.v2.balanced, v3o = p28Raw.v3.off, v3b = p28Raw.v3.balanced;
    p28Analysis = [
      `Historical v2 Balanced on p28 reproduces rows ${v2o.rows}→${v2b.rows} `
        + `(old model violations ${v2o.oldModel.violations.total}→${v2b.oldModel.violations.total}; `
        + `new model ${v2o.newModel.violations.total}→${v2b.newModel.violations.total}) — the old 3→4 row rebound is recorded rather than hidden.`,
      `v3 on the same hints moves rows ${v3o.rows}→${v3b.rows}, old model violations ${v3o.oldModel.violations.total}→${v3b.oldModel.violations.total}, `
        + `new model violations ${v3o.newModel.violations.total}→${v3b.newModel.violations.total}; new-model denominators `
        + `${v3o.newModel.denominator.total} (Off) vs ${v3b.newModel.denominator.total} (Balanced).`,
      `The old v2 rebound is evidence against reusing v2 row selection with OP hints; v3 keeps the independent relation set unchanged between Off and Balanced.`,
    ].join(" ");
  }
  const globalEffectProven = lowVsBalancedGlobal.length > 0;
  const twoImprovements = improvementsNew.length >= 2;
  const pass = allOpAvailable
    && allModesOk
    && allDenominatorsEqual
    && allStructureIntact
    && twoImprovements
    && (!mustReduceAggregate || (aggregateReducedNew && aggregateReducedOld))
    && p22PlusTwo
    && p28Present;
  return {
    ran: !!balanced?.ran,
    runnerAvailable: !!op?.runnerAvailable,
    runnerError: op?.runnerError,
    fixedIds,
    count: items.length,
    allOpAvailable,
    allModesOk,
    allDenominatorsEqual,
    denominatorMismatchIds: denominatorPairs,
    allStructureIntact,
    improvementCountNew: improvementsNew.length,
    improvementCountOld: improvementsOld.length,
    improvementsNew,
    improvementsOld,
    twoImprovements,
    regressionsNew,
    regressionsOld,
    aggregate,
    aggregateReducedNew,
    aggregateReducedOld,
    zeroInitialErrorCases,
    globalEffect: {
      proven: globalEffectProven,
      status: globalEffectProven ? "proven" : "NOT PROVEN",
      provenIds: lowVsBalancedGlobal.map((i) => i.id),
      note: "Global effect is proven only when Low vs Balanced changes at least one relative pair whose devices keep the same orientation; translation-only shifts are removed.",
    },
    comparisons,
    p22PlusTwo,
    p28: {
      present: p28Present,
      data: p28Raw ?? null,
      analysis: p28Analysis,
    },
    mustReduceAggregate,
    mustPreserveMandatoryStructure: mustPreserve,
    pass,
    items,
  };
}

export { round4, ratioOrNull, naturalCompare };
