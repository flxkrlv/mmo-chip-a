/**
 * P0/P1 check construction for the Gate E summary.
 * Phase summaries live in benchChecksPhases.ts and benchChecksSweeps.ts.
 */
import { median, round2 } from "./benchLib";
import type { AnalysisNote, CircuitSummary, RawEvidence } from "./benchSummary";
import {
  summarizeTiming,
  summarizeDeterminism,
  summarizeWide,
  summarizeBalanced,
  summarizeTriggers,
  type SummaryParts,
} from "./benchChecksPhases";
import { summarizeSweeps } from "./benchChecksSweeps";

export {
  summarizeTiming,
  summarizeDeterminism,
  summarizeWide,
  summarizeBalanced,
  summarizeTriggers,
  summarizeSweeps,
  type SummaryParts,
};

const round4 = (value: number) => Math.round(value * 10000) / 10000;

interface CheckResult {
  id: string;
  pass: boolean;
  detail?: string;
  [key: string]: unknown;
}

function check(id: string, pass: boolean, detail?: string, extra?: Record<string, unknown>): CheckResult {
  return { id, pass: !!pass, ...(detail ? { detail } : {}), ...(extra ?? {}) };
}

const allPass = (checks: CheckResult[]): boolean => checks.length > 0 && checks.every((c) => c.pass);

export function buildChecks(input: {
  raw: RawEvidence;
  circuits: CircuitSummary[];
  byId: Map<string, CircuitSummary>;
  sets: Record<string, any>;
  control: any;
  parts: SummaryParts;
}): { p0: Record<string, unknown>; p1: Record<string, unknown>; verdict: Record<string, unknown> } {
  const { raw, circuits, byId, sets, control, parts } = input;
  const criteria = raw.meta.criteria ?? {};
  const records = raw.meta.records;
  const counts: Record<string, number> = {};
  for (const r of records) counts[r.universe] = (counts[r.universe] ?? 0) + 1;
  const missingMain = records.filter((r) => !raw.main[r.id]).map((r) => r.id);
  const mainEntries = records
    .map((r) => ({ record: r, rec: raw.main[r.id] }))
    .filter((x): x is { record: typeof records[number]; rec: NonNullable<typeof x.rec> } => !!x.rec);
  const fixedIds: string[] = criteria?.sets?.largeAnalogFixed?.ids ?? [];
  const p15p23 = ["p15-folded-cascode-ota", "p23-large-ota-bias-mirror-60"];

  // ───────────────────────────── P0 ─────────────────────────────
  const p0Checks: CheckResult[] = [];

  // 1. Frozen manifest/criteria and record inventory
  const manifestOk = !!raw.meta.manifestShaMatchesCriteria
    && raw.meta.manifestSha256 === criteria?.manifestSha256
    && typeof raw.meta.criteriaSha256 === "string"
    && raw.meta.criteriaSha256.length === 64
    && Number(raw.meta.manifest?.count ?? 0) >= 21
    && Number(raw.meta.manifest?.examples?.length ?? 0) >= 21
    && counts.demo >= 21
    && counts.historical === 18
    && counts.fixtures === 28
    && missingMain.length === 0;
  p0Checks.push(check(
    "manifestCriteriaAndInventory",
    manifestOk,
    manifestOk
      ? `manifest ${raw.meta.manifestSha256.slice(0, 12)}… matches criteria; inventory demo=${counts.demo ?? 0}, historical=${counts.historical ?? 0}, fixtures=${counts.fixtures ?? 0}`
      : `manifest/criteria mismatch or missing records: manifestShaMatch=${raw.meta.manifestShaMatchesCriteria}, counts=${JSON.stringify(counts)}, missingMain=${missingMain.slice(0, 8).join(",")}`,
    {
      manifestSha256: raw.meta.manifestSha256,
      criteriaSha256: raw.meta.criteriaSha256,
      recordCounts: counts,
      p15p23NotBlindHoldouts: p15p23,
      missingMain: missingMain.slice(0, 20),
    },
  ));

  // 2. Required sets complete with explicit N, pairs, failures, fallbacks, missing
  const requiredSetKeys = [
    "demo",
    "historical",
    "fixtures",
    "largeAnalogFixed",
    "largeAnalogExtended",
    "old17ReproductionOnly",
    "balancedOpFixed",
    "passiveNetworks",
    "syntheticStress",
    "demoOrigin:builtin-inline",
    "demoOrigin:repository-example",
    "demoOrigin:amschem-spectre",
    "demoComplexity:small",
    "demoComplexity:medium",
    "demoComplexity:large",
    "demoComplexRule",
  ];
  const setIssues: Array<Record<string, unknown>> = [];
  const setTable: Array<Record<string, unknown>> = [];
  for (const key of requiredSetKeys) {
    const set = sets[key];
    if (!set) {
      setIssues.push({ key, issue: "missing set" });
      continue;
    }
    setTable.push({
      key,
      N: set.N,
      expectedCount: set.expectedCount,
      pairs: set.pairs,
      pass: set.pass,
      failures: (set.failures as any[]).length,
      fallbacks: (set.fallbacks as any[]).length,
      missing: (set.missing as any[]).length,
      newErrorCount: set.newErrorCount,
      v2NewErrorCount: set.v2NewErrorCount,
    });
    if (set.N === 0 || set.N !== set.expectedCount) setIssues.push({ key, issue: `N=${set.N} expected=${set.expectedCount}` });
    if ((set.missing as any[]).length) setIssues.push({ key, issue: `missing ${(set.missing as any[]).join(",")}` });
    if ((set.failures as any[]).length) setIssues.push({ key, issue: `${(set.failures as any[]).length} mode failures`, failures: (set.failures as any[]).slice(0, 5) });
    if ((set.fallbacks as any[]).length) setIssues.push({ key, issue: `${(set.fallbacks as any[]).length} fallbacks` });
    if (set.pairs !== set.N) setIssues.push({ key, issue: `pairs ${set.pairs} != N ${set.N}` });
    if (!set.pass) setIssues.push({ key, issue: "set pass false" });
  }
  // Empty sets must never pass via every([]).
  const emptySets = Object.entries(sets).filter(([, s]: any) => s.N === 0).map(([key]) => key);
  p0Checks.push(check(
    "requiredSets",
    setIssues.length === 0 && emptySets.length === 0 && requiredSetKeys.every((k) => !!sets[k]),
    setIssues.length === 0
      ? `${requiredSetKeys.length} required sets complete and passing (demo N=${sets.demo?.N}, historical N=${sets.historical?.N}, fixtures N=${sets.fixtures?.N})`
      : `set issues: ${setIssues.slice(0, 4).map((i) => `${i.key}: ${i.issue}`).join("; ")}`,
    { sets: setTable, issues: setIssues.slice(0, 40), emptySets },
  ));

  // 3. All modes ok and paired
  const modeFailures: Array<Record<string, unknown>> = [];
  for (const { record, rec } of mainEntries) {
    for (const mode of ["legacy", "v2", "v3"] as const) {
      const run = rec.modes[mode];
      if (run.status !== "ok" || !run.metrics) {
        modeFailures.push({ id: record.id, mode, status: run.status, error: run.error });
      }
    }
  }
  const pairInvalid = circuits.filter((c) => !c.checks.pairValid).map((c) => ({ id: c.id, reasons: c.checks.pairInvalidReasons }));
  const modesOkPass = missingMain.length === 0
    && circuits.length === records.length
    && modeFailures.length === 0
    && pairInvalid.length === 0;
  p0Checks.push(check(
    "allModesOkAndPaired",
    modesOkPass,
    modesOkPass
      ? `all ${circuits.length} circuits have ok legacy/v2/v3 runs and valid pairs`
      : `mode failures=${modeFailures.length}, invalid pairs=${pairInvalid.length}`,
    { modeFailures: modeFailures.slice(0, 40), pairInvalid: pairInvalid.slice(0, 40) },
  ));

  // 4. No fallback on v2/v3
  const fallbackViolations: Array<Record<string, unknown>> = [];
  for (const { record, rec } of mainEntries) {
    for (const [mode, version] of [["v2", "v2"], ["v3", "v3"]] as const) {
      const run = rec.modes[mode];
      if (run.status !== "ok") continue;
      const issues: string[] = [];
      if (run.backend !== "semantic") issues.push(`backend ${String(run.backend)}`);
      if (run.placementVersion !== version) issues.push(`placementVersion ${String(run.placementVersion)}`);
      if (run.fallbackReason) issues.push(`fallbackReason ${run.fallbackReason}`);
      if (issues.length) fallbackViolations.push({ id: record.id, mode, issues });
    }
  }
  p0Checks.push(check(
    "noV3Fallback",
    circuits.length > 0 && fallbackViolations.length === 0,
    fallbackViolations.length === 0
      ? "all v2/v3 runs use semantic backend and exact placementVersion with no fallback"
      : `${fallbackViolations.length} fallback/backend mismatches`,
    { violations: fallbackViolations.slice(0, 40) },
  ));

  // 5. Zero new electrical errors (concrete objects/nets, graph, terminal equivalence)
  const newErrorsV3: Array<Record<string, unknown>> = [];
  const newErrorsV2: Array<Record<string, unknown>> = [];
  for (const { record, rec } of mainEntries) {
    const legacyGraph = new Set(rec.legacyGraphViolations ?? []);
    for (const mode of ["v2", "v3"] as const) {
      const run = rec.modes[mode];
      if (run.status !== "ok") continue;
      const graphNew = run.graphViolations.filter((v) => !legacyGraph.has(v));
      const items = [
        ...(run.graphPass ? [] : ["graph check failed"]),
        ...graphNew.map((item) => `graph: ${item}`),
        ...(run.electricalEquivalenceViolations ?? []).map((item) => `electrical-equivalence: ${item}`),
        ...(run.newConcreteViolations ?? []).map((item) => `visible-geometry: ${item}`),
      ];
      for (const item of items) {
        (mode === "v3" ? newErrorsV3 : newErrorsV2).push({ id: record.id, mode, item });
      }
    }
  }
  p0Checks.push(check(
    "zeroNewElectricalErrors",
    circuits.length > 0 && newErrorsV3.length === 0,
    newErrorsV3.length === 0
      ? `0 new v3 errors by concrete identity across ${circuits.length} circuits (v2 new errors=${newErrorsV2.length}, reported separately)`
      : `${newErrorsV3.length} new v3 electrical/geometry errors`,
    { v3NewErrorCount: newErrorsV3.length, v2NewErrorCount: newErrorsV2.length, v3Errors: newErrorsV3.slice(0, 60), v2Errors: newErrorsV2.slice(0, 30) },
  ));

  // 6. Structural/rail/hidden-bulk/semantic-group preservation
  const bulkMismatches: Array<Record<string, unknown>> = [];
  const structuralFailures: Array<Record<string, unknown>> = [];
  const railFailures: Array<Record<string, unknown>> = [];
  const groupMismatches: Array<Record<string, unknown>> = [];
  let bulkChecked = 0;
  let structuralChecked = 0;
  let railChecked = 0;
  for (const { record, rec } of mainEntries) {
    const legacy = rec.modes.legacy.metrics;
    const v3 = rec.modes.v3.metrics;
    if (!legacy || !v3) continue;
    bulkChecked += 1;
    if (legacy.explicitMosBulkLeads !== v3.explicitMosBulkLeads) {
      bulkMismatches.push({ id: record.id, legacy: legacy.explicitMosBulkLeads, v3: v3.explicitMosBulkLeads });
    }
    if (rec.modes.v3.structuralPass !== undefined) {
      structuralChecked += 1;
      if (rec.modes.v3.structuralPass === false) {
        structuralFailures.push({ id: record.id, violations: rec.modes.v3.structuralViolations ?? [] });
      }
    }
    if (rec.modes.v3.railPass !== undefined) {
      railChecked += 1;
      if (rec.modes.v3.railPass === false) {
        railFailures.push({ id: record.id, violations: rec.modes.v3.railViolations ?? [] });
      }
    }
    if (typeof v3.semanticGroups === "number" && v3.semanticGroups > 0) {
      if (v3.semanticGroupsPreserved !== v3.semanticGroups) {
        groupMismatches.push({ id: record.id, groups: v3.semanticGroups, preserved: v3.semanticGroupsPreserved });
      }
    }
  }
  const structurePass = bulkMismatches.length === 0
    && structuralFailures.length === 0
    && railFailures.length === 0
    && groupMismatches.length === 0
    && bulkChecked === circuits.length;
  p0Checks.push(check(
    "structureRailsBulkAndGroups",
    structurePass,
    structurePass
      ? `hidden bulk preserved on ${bulkChecked} circuits, structural=${structuralChecked}, rail=${railChecked}, semantic groups preserved`
      : `bulk mismatches=${bulkMismatches.length}, structural failures=${structuralFailures.length}, rail failures=${railFailures.length}, group mismatches=${groupMismatches.length}`,
    {
      bulkChecked, structuralChecked, railChecked,
      bulkMismatches: bulkMismatches.slice(0, 30),
      structuralFailures: structuralFailures.slice(0, 30),
      railFailures: railFailures.slice(0, 30),
      groupMismatches: groupMismatches.slice(0, 30),
    },
  ));

  // 7. Search above natural, diverse geometries and refinement evidence
  let searchedAboveNaturalCount = 0;
  let distinctGt1Count = 0;
  let refinementAcceptedTotal = 0;
  let refinementTriedTotal = 0;
  let refinementSwapTotal = 0;
  let refinementCircuits = 0;
  const searchedAboveNaturalIds: string[] = [];
  const refinementIds: string[] = [];
  for (const { record, rec } of mainEntries) {
    const run = rec.modes.v3;
    if (run.status !== "ok") continue;
    const d: any = run.diag ?? {};
    if (d.searchedAboveNatural === true) {
      searchedAboveNaturalCount += 1;
      if (searchedAboveNaturalIds.length < 12) searchedAboveNaturalIds.push(record.id);
    }
    if (typeof d.distinctGeometries === "number" && d.distinctGeometries > 1) distinctGt1Count += 1;
    const ref: any = d.refinement ?? {};
    if (typeof ref.acceptedMoves === "number") {
      refinementCircuits += 1;
      refinementAcceptedTotal += ref.acceptedMoves;
      refinementTriedTotal += Number(ref.triedMoves ?? 0);
      refinementSwapTotal += Number(ref.swapMoves ?? 0);
      if (ref.acceptedMoves > 0 && refinementIds.length < 12) refinementIds.push(record.id);
    }
  }
  const searchEvidencePass = searchedAboveNaturalCount > 0
    && distinctGt1Count > 0
    && refinementAcceptedTotal > 0;
  p0Checks.push(check(
    "searchAboveNaturalAndRefinement",
    searchEvidencePass,
    searchEvidencePass
      ? `searched above natural on ${searchedAboveNaturalCount} circuits; >1 distinct geometry on ${distinctGt1Count}; refinement accepted ${refinementAcceptedTotal}/${refinementTriedTotal} moves (swaps ${refinementSwapTotal})`
      : `missing evidence: searchedAboveNatural=${searchedAboveNaturalCount}, distinctGt1=${distinctGt1Count}, refinementAccepted=${refinementAcceptedTotal}`,
    {
      searchedAboveNaturalCount,
      searchedAboveNaturalIds,
      distinctGt1Count,
      refinementCircuits,
      refinementAcceptedTotal,
      refinementTriedTotal,
      refinementSwapTotal,
      refinementIds,
      c3TestsNote: "Group-based packing tests (two short groups + tall stack on shared X; height 3→5 reduces width/length; neighbor swap improves wire length) live in NetlistDraw packages/core/test/v3-placement.test.ts and are recorded in the final report.",
    },
  ));

  // 8. Sweep phases
  const sweepsRan = !!raw.sweeps && parts.sweeps.ran === true;
  const sweepCoverage = parts.sweeps.coverage as any;
  const nobj = (value: unknown): Record<string, any> => (value && typeof value === "object" ? value as Record<string, any> : {});
  p0Checks.push(check(
    "sweepCoverage",
    sweepsRan && sweepCoverage.pass === true,
    sweepsRan && sweepCoverage.pass === true
      ? `coverage over ${sweepCoverage.expectedCircuits} v3-ok circuits incl. p12 20..1 and old-v2 p12 reproduction`
      : "sweep coverage incomplete or missing",
    { coverage: sweepCoverage },
  ));
  const inactive = nobj(parts.sweeps.inactiveLimit);
  p0Checks.push(check(
    "inactiveLimitInvariance",
    sweepsRan && inactive.pass === true,
    sweepsRan && inactive.pass === true
      ? `inactive limits identical to unbounded control in ${inactive.checked} runs`
      : `${(inactive.violations ?? []).length} inactive-limit violations`,
    { checked: inactive.checked, violations: (inactive.violations ?? []).slice(0, 40) },
  ));
  const strict = nobj(parts.sweeps.strict);
  p0Checks.push(check(
    "strictNoFalseSuccess",
    sweepsRan && strict.pass === true,
    sweepsRan && strict.pass === true
      ? `Strict ok=${strict.okRuns}, strict-failed=${strict.strictFailedRuns} by taxonomy ${JSON.stringify(strict.countsByKind)}; 0 false successes`
      : `Strict validation failed: invalidFailures=${(strict.invalidFailures ?? []).length}, falseSuccess=${(strict.falseSuccess ?? []).length}, errors=${(strict.errors ?? []).length}`,
    {
      countsByKind: strict.countsByKind,
      okRuns: strict.okRuns,
      strictFailedRuns: strict.strictFailedRuns,
      invalidFailures: (strict.invalidFailures ?? []).slice(0, 40),
      falseSuccess: (strict.falseSuccess ?? []).slice(0, 40),
      errors: (strict.errors ?? []).slice(0, 20),
    },
  ));
  const sweepMeasured = nobj(parts.sweeps.measuredRows);
  const mainMeasuredMismatches: Array<Record<string, unknown>> = [];
  let mainMeasuredChecked = 0;
  for (const { record, rec } of mainEntries) {
    const run = rec.modes.v3;
    if (run.status !== "ok") continue;
    const actual = run.diag.actualRows;
    const measured = run.diag.measuredSceneRows;
    mainMeasuredChecked += 1;
    if (typeof actual !== "number" || typeof measured !== "number" || actual !== measured) {
      mainMeasuredMismatches.push({ id: record.id, actualRows: actual ?? null, measuredSceneRows: measured ?? null });
    }
  }
  const balancedMeasuredMismatches: Array<Record<string, unknown>> = [];
  for (const item of (nobj(parts.balanced).items ?? []) as any[]) {
    for (const mode of ["off", "low", "balanced", "high"]) {
      const m = item.modes?.[mode];
      if (m?.status === "ok" && m.rows !== m.measuredSceneRows) {
        balancedMeasuredMismatches.push({ id: item.id, mode, rows: m.rows, measuredSceneRows: m.measuredSceneRows });
      }
    }
  }
  const measuredPass = mainMeasuredChecked > 0
    && mainMeasuredMismatches.length === 0
    && sweepsRan
    && sweepMeasured.pass === true
    && balancedMeasuredMismatches.length === 0;
  p0Checks.push(check(
    "measuredRowsFinalScene",
    measuredPass,
    measuredPass
      ? `measuredRows matches diagnostics.actualRows for ${mainMeasuredChecked} main scenes and ${sweepMeasured.checked} sweep runs`
      : `mismatches main=${mainMeasuredMismatches.length}, sweeps=${(sweepMeasured.mismatches ?? []).length}, balanced=${balancedMeasuredMismatches.length}`,
    {
      main: mainMeasuredMismatches.slice(0, 30),
      sweeps: (sweepMeasured.mismatches ?? []).slice(0, 30),
      balanced: balancedMeasuredMismatches.slice(0, 30),
    },
  ));
  const soft = nobj(parts.sweeps.soft);
  p0Checks.push(check(
    "softGuardAndExcess",
    sweepsRan && soft.pass === true,
    sweepsRan && soft.pass === true
      ? `Soft excess=${soft.excessCount} all warned (${soft.excessWithWarning}); guard rejections=${soft.guardRejectionCount} across ${(soft.guardCircuits ?? []).length} circuits; selected never rejected`
      : `Soft issues: unexplainedExcess=${(soft.unexplainedExcess ?? []).length}, selectedAmongRejected=${(soft.selectedAmongRejected ?? []).length}`,
    {
      excessCount: soft.excessCount,
      excessWithWarning: soft.excessWithWarning,
      unexplainedExcess: (soft.unexplainedExcess ?? []).slice(0, 30),
      guardRejectionCount: soft.guardRejectionCount,
      guardCircuits: soft.guardCircuits,
      selectedAmongRejected: (soft.selectedAmongRejected ?? []).slice(0, 20),
      guardRejections: (soft.guardRejections ?? []).slice(0, 20),
    },
  ));
  const p12 = nobj(parts.sweeps.p12);
  p0Checks.push(check(
    "p12No1615Jump",
    sweepsRan && p12.no1615Jump === true,
    sweepsRan && p12.no1615Jump === true
      ? "p12 v3 Off/Balanced 16→15 has no row jump, worsening or Soft status change"
      : `p12 16→15 violations: ${JSON.stringify((p12.violations ?? []).slice(0, 4))}`,
    {
      compare1615: p12.compare1615,
      violations: (p12.violations ?? []).slice(0, 20),
    },
  ));
  const transitions = nobj(parts.sweeps.transitions);
  p0Checks.push(check(
    "transitionsExplained",
    sweepsRan && transitions.pass === true && Number(transitions.requiredCount ?? 0) > 0,
    sweepsRan && transitions.pass === true && Number(transitions.requiredCount ?? 0) > 0
      ? `${transitions.requiredExplained}/${transitions.requiredCount} required transitions explained (total ${transitions.total}, severity ${JSON.stringify(transitions.severityCounts)})`
      : `unexplained transitions: ${(transitions.unexplained ?? []).join(", ") || "none"} (required=${transitions.requiredCount ?? 0})`,
    {
      severityCounts: transitions.severityCounts,
      requiredCount: transitions.requiredCount,
      requiredExplained: transitions.requiredExplained,
      unexplained: transitions.unexplained,
    },
  ));

  // 9. OP Balanced evidence
  const balanced = nobj(parts.balanced);
  const globalEffect = nobj(balanced.globalEffect);
  const opBalancedChecks = {
    allOpAvailable: balanced.allOpAvailable === true,
    allModesOk: balanced.allModesOk === true,
    allDenominatorsEqual: balanced.allDenominatorsEqual === true,
    allStructureIntact: balanced.allStructureIntact === true,
    twoImprovements: Number(balanced.improvementCountNew ?? 0) >= 2,
    aggregateReducedNew: balanced.aggregateReducedNew === true,
    aggregateReducedOld: balanced.aggregateReducedOld === true,
    globalEffectProven: globalEffect.proven === true,
    p22PlusTwo: balanced.p22PlusTwo === true,
    p28Present: nobj(balanced.p28).present === true,
  };
  const opBalancedPass = Object.values(opBalancedChecks).every(Boolean);
  p0Checks.push(check(
    "opBalancedEvidence",
    opBalancedPass,
    `new-model improvements=${balanced.improvementCountNew ?? 0}, aggregate violations Off→Balanced=${nobj(balanced.aggregate).violations?.offNew ?? "?"}→${nobj(balanced.aggregate).violations?.balancedNew ?? "?"}; global effect: ${globalEffect.status ?? "NOT PROVEN"} (${(globalEffect.provenIds ?? []).join(",") || "none"}); p22+2 comparisons=${balanced.p22PlusTwo}; p28=${nobj(balanced.p28).present}`,
    {
      ...opBalancedChecks,
      globalEffectStatus: globalEffect.status ?? "NOT PROVEN",
      globalEffectProvenIds: globalEffect.provenIds ?? [],
      improvementCountNew: balanced.improvementCountNew,
      improvementCountOld: balanced.improvementCountOld,
      aggregate: balanced.aggregate,
      regressionsNew: balanced.regressionsNew,
      regressionsOld: balanced.regressionsOld,
      zeroInitialErrorCases: balanced.zeroInitialErrorCases,
      denominatorMismatchIds: balanced.denominatorMismatchIds,
      p28Analysis: nobj(balanced.p28).analysis,
    },
  ));

  // 10. Control remeasurement
  const controlRows = Array.isArray(control.rows) ? control.rows : [];
  const controlPass = control.medianSixWithinTolerance === true
    && typeof control.medianSixV2OverLegacy === "number"
    && controlRows.length >= 8
    && controlRows.every((r: any) => r.measured?.legacy && r.measured?.v2);
  p0Checks.push(check(
    "controlReferenceRemeasured",
    controlPass,
    `v2/legacy median six=${control.medianSixV2OverLegacy} (expected ${control.expectedMedianSix}); historical18 median=${control.historical18MedianV2OverLegacy}; p12 legacy/v2=${control.p12Continuous?.legacyLength}/${control.p12Continuous?.v2Length}`,
    {
      medianSixV2OverLegacy: control.medianSixV2OverLegacy,
      medianSixDelta: control.medianSixDelta,
      medianWithinTolerance: control.medianSixWithinTolerance,
      p12Continuous: control.p12Continuous,
      rowDeltas: controlRows.map((r: any) => ({
        id: r.id,
        legacyLengthDelta: r.delta?.legacyLength,
        v2LengthDelta: r.delta?.v2Length,
        legacyRowsDelta: r.delta?.legacyRows,
        v2RowsDelta: r.delta?.v2Rows,
        legacyWidthDelta: r.delta?.legacyWidth,
        v2WidthDelta: r.delta?.v2Width,
      })),
    },
  ));

  // 11. Determinism in three runs incl. fresh process
  const det = nobj(parts.determinism);
  const detPass = det.ran === true
    && det.pass === true
    && Number(det.total ?? 0) > 0
    && det.runsPerCircuit === 3
    && (det.mismatches ?? []).length === 0
    && !det.error;
  p0Checks.push(check(
    "determinismThreeRuns",
    detPass,
    detPass
      ? `${det.total} circuits identical across main, second in-process and fresh-process runs`
      : `determinism failed: total=${det.total ?? 0}, error=${det.error ?? "none"}, mismatches=${(det.mismatches ?? []).join(",")}`,
    { total: det.total, mismatches: det.mismatches, error: det.error },
  ));

  // 12. Triggers and SVG evidence (gate P0 also requires every public render; SVG evidence per trigger belongs to P1 list)
  const triggers = nobj(parts.triggers);
  const triggersCollected = raw.triggers !== undefined;

  // ───────────────────────────── P1 ─────────────────────────────
  const p1Checks: CheckResult[] = [];
  const cfg = criteria?.thresholds?.p1 ?? {};
  const lenThreshold = Number(cfg.fixedLargeAnalog?.medianLengthRatioV3OverLegacyMax ?? 1.10);
  const crossThreshold = Number(cfg.fixedLargeAnalog?.sumCrossingsRatioV3OverLegacyMax ?? 1.10);
  const fixedRows = fixedIds.map((id) => {
    const c = byId.get(id);
    const legacyLength = typeof c?.legacy?.length === "number" ? c.legacy.length as number : null;
    const v2Length = typeof c?.v2?.length === "number" ? c.v2.length as number : null;
    const v3Length = typeof c?.v3?.length === "number" ? c.v3.length as number : null;
    return {
      id,
      legacyLength,
      v2Length,
      v3Length,
      legacyWidth: typeof c?.legacy?.width === "number" ? c.legacy.width : null,
      v2Width: typeof c?.v2?.width === "number" ? c.v2.width : null,
      v3Width: typeof c?.v3?.width === "number" ? c.v3.width : null,
      legacyRows: typeof c?.legacy?.rows === "number" ? c.legacy.rows : null,
      v2Rows: typeof c?.v2?.rows === "number" ? c.v2.rows : null,
      v3Rows: typeof c?.v3?.rows === "number" ? c.v3.rows : null,
      legacyCrossings: typeof c?.legacy?.crossings === "number" ? c.legacy.crossings : null,
      v2Crossings: typeof c?.v2?.crossings === "number" ? c.v2.crossings : null,
      v3Crossings: typeof c?.v3?.crossings === "number" ? c.v3.crossings : null,
      ratioV3OverLegacyLength: legacyLength && v3Length !== null ? round4(v3Length / legacyLength) : null,
      ratioV2OverLegacyLength: legacyLength && v2Length !== null ? round4(v2Length / legacyLength) : null,
      ratioV3OverV2Length: v2Length && v3Length !== null ? round4(v3Length / v2Length) : null,
    };
  });
  const lengthRatios = fixedRows.map((r) => r.ratioV3OverLegacyLength).filter((v): v is number => typeof v === "number");
  const medianLengthRatio = lengthRatios.length ? median(lengthRatios) : null;
  const fixedLengthPass = fixedRows.length === 6
    && lengthRatios.length === 6
    && medianLengthRatio !== null
    && medianLengthRatio <= lenThreshold;
  p1Checks.push(check(
    "fixedLargeAnalogLength",
    fixedLengthPass,
    `median v3/legacy length=${medianLengthRatio === null ? "null" : round4(medianLengthRatio)} (threshold ≤${lenThreshold}) over ${lengthRatios.length}/6 fixed circuits`,
    { threshold: lenThreshold, medianRatio: medianLengthRatio === null ? null : round4(medianLengthRatio), circuits: fixedRows },
  ));

  const legacyCrossSum = fixedRows.reduce((s, r) => s + (r.legacyCrossings ?? 0), 0);
  const v2CrossSum = fixedRows.reduce((s, r) => s + (r.v2Crossings ?? 0), 0);
  const v3CrossSum = fixedRows.reduce((s, r) => s + (r.v3Crossings ?? 0), 0);
  const crossRatio = legacyCrossSum > 0 ? round4(v3CrossSum / legacyCrossSum) : null;
  const fixedCrossPass = fixedRows.length === 6
    && fixedRows.every((r) => r.legacyCrossings !== null && r.v3Crossings !== null)
    && (legacyCrossSum > 0 ? (crossRatio !== null && crossRatio <= crossThreshold) : v3CrossSum === 0);
  p1Checks.push(check(
    "fixedLargeAnalogCrossings",
    fixedCrossPass,
    `sum crossings v3/legacy=${v3CrossSum}/${legacyCrossSum} ratio=${crossRatio === null ? "null" : crossRatio} (threshold ≤${crossThreshold}); v2 sum=${v2CrossSum}`,
    {
      threshold: crossThreshold,
      legacySum: legacyCrossSum,
      v2Sum: v2CrossSum,
      v3Sum: v3CrossSum,
      ratioV3OverLegacy: crossRatio,
      ratioV2OverLegacy: legacyCrossSum > 0 ? round4(v2CrossSum / legacyCrossSum) : null,
    },
  ));

  const timing = nobj(parts.timing);
  p1Checks.push(check(
    "fixedLargeAnalogTiming",
    timing.pass === true,
    `placement+routing median v3/legacy=${timing.medianV3OverLegacySum ?? "null"} (threshold ≤${timing.thresholdMedianV3OverLegacySum}); v2/legacy=${timing.medianV2OverLegacySum ?? "null"}; v3/v2=${timing.medianV3OverV2Sum ?? "null"}; repeats=${timing.repeats ?? 0}`,
    {
      medianV3OverLegacySum: timing.medianV3OverLegacySum,
      medianV2OverLegacySum: timing.medianV2OverLegacySum,
      medianV3OverV2Sum: timing.medianV3OverV2Sum,
      threshold: timing.thresholdMedianV3OverLegacySum,
      repeats: timing.repeats,
      warmupRuns: timing.warmupRuns,
      circuits: (timing.circuits ?? []).map((c: any) => ({
        id: c.id,
        legacySumMs: c.legacy?.sumMs,
        v2SumMs: c.v2?.sumMs,
        v3SumMs: c.v3?.sumMs,
        legacyRenderMs: c.legacy?.renderMs,
        v3RenderMs: c.v3?.renderMs,
        ratios: c.ratios,
      })),
    },
  ));

  p1Checks.push(check(
    "triggersAnalyzed",
    triggersCollected && triggers.pass === true,
    triggersCollected
      ? `${triggers.analyzedCount}/${triggers.count} trigger(s) have cause/rejected alternative/useful result and valid legacy/v2/v3 SVG`
      : "trigger evidence was not collected",
    {
      count: triggers.count,
      analyzedCount: triggers.analyzedCount,
      unanalyzed: triggers.unanalyzed,
      invalidSvgs: triggers.invalidSvgs,
    },
  ));

  const demo = sets.demo;
  const demoPass = !!demo && demo.pass === true
    && demo.improvementCount >= Number(cfg.demoAndExtended?.minImprovements ?? 3)
    && demo.worstCases.length >= Number(cfg.demoAndExtended?.minWorstCases ?? 3);
  p1Checks.push(check(
    "demoImprovementsAndWorstCases",
    demoPass,
    `demo N=${demo?.N}, pass=${demo?.pass}, improvements=${demo?.improvementCount}, worst cases listed=${demo?.worstCases?.length}`,
    {
      improvementCount: demo?.improvementCount,
      improvementVsV2Count: demo?.improvementVsV2Count,
      improvements: demo?.improvements,
      worstCases: demo?.worstCases,
      sums: demo?.sums,
      ratios: demo?.ratios,
    },
  ));

  const extended = sets.largeAnalogExtended;
  const extendedPass = !!extended && extended.pass === true
    && extended.improvementCount >= Number(cfg.demoAndExtended?.minImprovements ?? 3)
    && extended.worstCases.length >= Number(cfg.demoAndExtended?.minWorstCases ?? 3);
  p1Checks.push(check(
    "extendedLargeAnalogImprovementsAndWorstCases",
    extendedPass,
    `extended N=${extended?.N}, pass=${extended?.pass}, improvements=${extended?.improvementCount}, worst cases listed=${extended?.worstCases?.length}`,
    {
      improvementCount: extended?.improvementCount,
      improvementVsV2Count: extended?.improvementVsV2Count,
      improvements: extended?.improvements,
      worstCases: extended?.worstCases,
      sums: extended?.sums,
      ratios: extended?.ratios,
    },
  ));

  const wide = nobj(parts.wide);
  const widePass = wide.pass === true
    && wide.count === 12
    && wide.expectedCount === 12
    && wide.allShapeOk === true
    && wide.allRowsOk === true;
  p1Checks.push(check(
    "wideParallelBranchFloors",
    widePass,
    `Wide ${wide.count}/12 circuits, shape ok=${wide.allShapeOk}, rows ≤ branch depth=${wide.allRowsOk}`,
    {
      entries: (wide.entries ?? []).map((e: any) => ({
        id: e.id, expectedDepth: e.expectedDepth, rows: e.rows, width: e.width, length: e.length,
        shape: e.shape, placementVersion: e.placementVersion, backend: e.backend, pass: e.pass, error: e.error,
      })),
    },
  ));

  const balancedPass = balanced.pass === true
    && balanced.aggregateReducedNew === true
    && balanced.allStructureIntact === true;
  p1Checks.push(check(
    "balancedReducesAndPreservesStructure",
    balancedPass,
    `new-model violations Off→Balanced=${nobj(balanced.aggregate).violations?.offNew ?? "?"}→${nobj(balanced.aggregate).violations?.balancedNew ?? "?"}, improvements=${balanced.improvementCountNew ?? 0}, structure intact=${balanced.allStructureIntact}, zero-error cases reported separately=${(balanced.zeroInitialErrorCases ?? []).length}`,
    {
      aggregate: balanced.aggregate,
      improvementsNew: balanced.improvementsNew,
      improvementsOld: balanced.improvementsOld,
      regressionsNew: balanced.regressionsNew,
      regressionsOld: balanced.regressionsOld,
      zeroInitialErrorCases: balanced.zeroInitialErrorCases,
      allStructureIntact: balanced.allStructureIntact,
      allDenominatorsEqual: balanced.allDenominatorsEqual,
      globalEffect: balanced.globalEffect,
      p28Analysis: nobj(balanced.p28).analysis,
    },
  ));

  const old17 = sets.old17ReproductionOnly;
  const old17Pass = !!old17
    && old17.N === 17
    && old17.expectedCount === 17
    && old17.measuredCount === 17
    && old17.pass === true;
  p1Checks.push(check(
    "old17ReproductionOnly",
    old17Pass,
    `old 17 set N=${old17?.N}/17, pass=${old17?.pass}; used only to reproduce the previous report, never for P1 Large Analog`,
    {
      N: old17?.N,
      pass: old17?.pass,
      usedForP1LargeAnalog: false,
      fixedLargeAnalogIds: fixedIds,
    },
  ));

  const passive = sets.passiveNetworks;
  const synthetic = sets.syntheticStress;
  const separatePass = !!passive && passive.pass === true && passive.N > 0
    && !!synthetic && synthetic.pass === true && synthetic.N > 0;
  p1Checks.push(check(
    "passiveAndSyntheticSeparate",
    separatePass,
    `passive N=${passive?.N} pass=${passive?.pass}; synthetic/stress N=${synthetic?.N} pass=${synthetic?.pass} (kept separate from Large Analog)`,
    {
      passive: { N: passive?.N, pass: passive?.pass, sums: passive?.sums, ratios: passive?.ratios },
      synthetic: { N: synthetic?.N, pass: synthetic?.pass, sums: synthetic?.sums, ratios: synthetic?.ratios },
    },
  ));

  // ───────────────────────────── Verdict ─────────────────────────────
  const p0Pass = allPass(p0Checks);
  const p1Pass = allPass(p1Checks);
  const failedP0 = p0Checks.filter((c) => !c.pass).map((c) => c.id);
  const failedP1 = p1Checks.filter((c) => !c.pass).map((c) => c.id);
  const verdict = {
    status: p0Pass && p1Pass ? "PASS" : "FAIL",
    level: !p0Pass ? "P0" : !p1Pass ? "P1" : null,
    p0Pass,
    p1Pass,
    failedP0,
    failedP1,
    recommendation: p0Pass && p1Pass
      ? "Automated P0 and P1 conditions measured here are met. v3 stays behind its explicit placementVersion option pending manual owner readability review; no public default change."
      : p0Pass
        ? "P0 met, P1 not met. Keep v3 experimental; do not switch the public default."
        : "P0 not met. Do not recommend v3; keep findings experimental.",
    manualReviewRequired: true,
  };

  return {
    p0: { pass: p0Pass, checks: p0Checks },
    p1: { pass: p1Pass, checks: p1Checks },
    verdict,
  };
}
