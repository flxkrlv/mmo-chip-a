/**
 * Gate E row-limit sweep summary: coverage, inactive limits, Strict
 * taxonomy/no-false-success, measured rows, Soft guard/excess, p12 16→15
 * behavior and transition explanations.
 */
import type { LimitedRun, OpBundle, RawMainRecord } from "./benchLib";
import {
  sweepTargetsFromCriteria,
  type OldV2Run,
  type SweepTransition,
  type SweepsRaw,
} from "./benchSweeps";

export interface MetaRecord {
  id: string;
  universe: string;
  title: string;
  category: string;
  file: string;
}

const VALID_STRICT_KINDS = new Set([
  "proven-conflict",
  "search-exhausted",
  "missing-locked-coords",
  "unsupported-backend",
]);

interface RunRef {
  circuit: string;
  op: "off" | "balanced";
  mode: "soft" | "strict";
  target: number;
  run: LimitedRun;
}

function inactiveIssues(
  run: LimitedRun | undefined,
  expect: { fingerprint?: string; backend?: string; placementVersion?: string; rows?: number; measuredRows?: number },
): string[] {
  if (!run) return ["missing run"];
  const issues: string[] = [];
  if (run.status !== "ok") issues.push(`status ${run.status}${run.error ? `: ${run.error}` : ""}`);
  if (expect.fingerprint && run.fingerprint !== expect.fingerprint) issues.push("fingerprint differs from unbounded control");
  if (expect.backend && run.backend !== expect.backend) issues.push(`backend ${run.backend} != ${expect.backend}`);
  if (expect.placementVersion && run.placementVersion !== expect.placementVersion) {
    issues.push(`placementVersion ${run.placementVersion} != ${expect.placementVersion}`);
  }
  if (run.fallbackReason) issues.push(`fallback ${run.fallbackReason}`);
  if (run.rowLimitSatisfied === false) issues.push("rowLimitSatisfied false");
  if (run.strictFailure) issues.push("strictFailure set");
  if (expect.rows !== undefined && run.actualRows !== undefined && run.actualRows !== expect.rows) {
    issues.push(`rows ${run.actualRows} != ${expect.rows}`);
  }
  if (expect.measuredRows !== undefined && run.measuredSceneRows !== undefined && run.measuredSceneRows !== expect.measuredRows) {
    issues.push(`measuredRows ${run.measuredSceneRows} != ${expect.measuredRows}`);
  }
  return issues;
}

interface P12Compare {
  from16: Record<string, unknown> | null;
  from15: Record<string, unknown> | null;
  deltaRows: number | null;
  jump: boolean;
  worsening: boolean;
  softStatusChanged: boolean;
  reversalOfFailure: boolean;
  missing: boolean;
}

function compare1615V3(table: Record<string, { soft: LimitedRun; strict: LimitedRun }> | undefined, mode: "soft" | "strict"): P12Compare {
  const a = table?.["16"]?.[mode];
  const b = table?.["15"]?.[mode];
  const compact = (run: LimitedRun | undefined) => run ? {
    status: run.status,
    rows: run.actualRows ?? null,
    measuredSceneRows: run.measuredSceneRows ?? null,
    strictFailure: !!run.strictFailure,
    strictFailureKind: run.strictFailureKind ?? null,
    strictFailureReason: run.strictFailureReason ?? null,
    rowLimitSatisfied: run.rowLimitSatisfied ?? null,
  } : null;
  const bothOk = a?.status === "ok" && b?.status === "ok";
  const deltaRows = bothOk && typeof a?.actualRows === "number" && typeof b?.actualRows === "number"
    ? b.actualRows - a.actualRows
    : null;
  return {
    from16: compact(a),
    from15: compact(b),
    deltaRows,
    jump: bothOk && deltaRows !== null && Math.abs(deltaRows) >= 2,
    worsening: bothOk && deltaRows !== null && deltaRows > 0,
    softStatusChanged: mode === "soft" && !!a && !!b && a.status !== b.status,
    reversalOfFailure: a?.status === "strict-failed" && b?.status === "ok",
    missing: !a || !b,
  };
}

function compare1615Old(rows: Record<string, OldV2Run> | undefined): P12Compare {
  const a = rows?.["16"];
  const b = rows?.["15"];
  const compact = (run: OldV2Run | undefined) => run ? {
    status: run.status,
    rows: run.actualRows ?? null,
    strictFailure: !!run.strictFailure,
    baselineRows: run.baselineRows ?? null,
    selectedCandidate: run.selectedCandidate ?? null,
  } : null;
  const bothOk = a?.status === "ok" && b?.status === "ok";
  const deltaRows = bothOk && typeof a?.actualRows === "number" && typeof b?.actualRows === "number"
    ? b.actualRows - a.actualRows
    : null;
  return {
    from16: compact(a),
    from15: compact(b),
    deltaRows,
    jump: bothOk && deltaRows !== null && Math.abs(deltaRows) >= 2,
    worsening: bothOk && deltaRows !== null && deltaRows > 0,
    softStatusChanged: false,
    reversalOfFailure: a?.status === "strict-failed" && b?.status === "ok",
    missing: !a || !b,
  };
}

function v3Table(
  runs: Record<string, { soft: LimitedRun; strict: LimitedRun }> | undefined,
  targets: number[],
  mode: "soft" | "strict",
) {
  return targets.map((target) => {
    const run = runs?.[String(target)]?.[mode];
    if (!run) return { target, status: "missing" };
    return {
      target,
      status: run.status,
      rows: run.actualRows ?? null,
      measuredSceneRows: run.measuredSceneRows ?? null,
      strictFailure: !!run.strictFailure,
      strictFailureKind: run.strictFailureKind ?? null,
      strictFailureReason: run.strictFailureReason ?? null,
      rowLimitSatisfied: run.rowLimitSatisfied ?? null,
      warnings: run.warnings.filter((w) => /soft|strict|row limit|exceeded/i.test(w)).slice(0, 2),
    };
  });
}

function oldTable(runs: Record<string, OldV2Run> | undefined, targets: number[]) {
  return targets.map((target) => {
    const run = runs?.[String(target)];
    if (!run) return { target, status: "missing" };
    return {
      target,
      status: run.status,
      rows: run.actualRows ?? null,
      strictFailure: !!run.strictFailure,
      baselineRows: run.baselineRows ?? null,
      selectedCandidate: run.selectedCandidate ?? null,
      warnings: run.warnings.filter((w) => /soft|strict|row limit|exceeded/i.test(w)).slice(0, 2),
    };
  });
}

function compactTable(
  runs: Record<string, { soft: LimitedRun; strict: LimitedRun }> | undefined,
  targets: number[],
  mode: "soft" | "strict",
) {
  const rows: Record<string, number | null> = {};
  const nonOk: Array<Record<string, unknown>> = [];
  for (const target of targets) {
    const run = runs?.[String(target)]?.[mode];
    rows[String(target)] = run ? (run.actualRows ?? null) : null;
    if (!run || run.status !== "ok") {
      nonOk.push({
        target,
        status: run?.status ?? "missing",
        rows: run?.actualRows ?? null,
        kind: run?.strictFailureKind ?? null,
        reason: run?.strictFailureReason ?? run?.error ?? null,
      });
    }
  }
  return { rows, nonOk };
}

function requiredExplanation(t: SweepTransition, fullSweepId: string): boolean {
  if (t.severity !== "normal") return true;
  if (t.circuit.startsWith("old-v2-") && t.mode === "strict" && t.op === "off") {
    if ((t.fromRows === 7 && t.toRows === 4) || (t.fromRows === 6 && t.toRows === 5)) return true;
    if (t.fromTarget === 7 && t.toTarget === 6) return true;
    if (t.fromTarget === 6 && t.toTarget === 5) return true;
    if (t.fromTarget === 16 && t.toTarget === 15) return true;
  }
  if (t.circuit === fullSweepId && t.fromTarget === 16 && t.toTarget === 15) return true;
  return false;
}

function lookupExplanation(t: SweepTransition, explanations: Record<string, string>): { key: string; text: string } | null {
  const keys = [
    t.key,
    `${t.circuit}:${t.op}:${t.mode}:${t.fromTarget}->${t.toTarget}`,
    `${t.circuit}:${t.op}:${t.mode}`,
    t.circuit,
  ];
  for (const key of keys) {
    const value = explanations[key];
    if (typeof value === "string" && value.trim().length > 0) return { key, text: value.trim() };
  }
  return null;
}

export function summarizeSweeps(
  sweeps: SweepsRaw | undefined,
  criteria: any,
  explanations: Record<string, string>,
  records: MetaRecord[],
  rawMain: Record<string, RawMainRecord>,
  opBundles: Record<string, OpBundle>,
): Record<string, unknown> {
  const fullSweepId = String(criteria?.sets?.sweep?.fullSweepCircuitId ?? "p12-par-14-d8");
  const expectedTargets = new Map<string, number[]>();
  const missingOff: string[] = [];
  const missingBalanced: Array<Record<string, unknown>> = [];
  const targetMismatches: string[] = [];
  const baselineRowMismatches: Array<Record<string, unknown>> = [];
  const invalidTargets: Array<Record<string, unknown>> = [];
  const balancedUnavailable: Array<Record<string, unknown>> = [];
  const coverageRecords: string[] = [];

  for (const record of records) {
    const rec = rawMain[record.id];
    const v3 = rec?.modes?.v3;
    if (!v3 || v3.status !== "ok" || !v3.metrics) continue;
    coverageRecords.push(record.id);
    const R = v3.metrics.rows;
    const expected = sweepTargetsFromCriteria(R, record.id === fullSweepId, criteria);
    expectedTargets.set(record.id, expected);
    const targetShapeOk = expected.length > 0
      && expected.every((n) => Number.isInteger(n) && n > 0)
      && new Set(expected).size === expected.length
      && expected.every((n, i) => i === 0 || expected[i - 1] > n);
    if (!targetShapeOk) invalidTargets.push({ id: record.id, targets: expected });
    if (record.id === fullSweepId) {
      const full = Array.from({ length: 20 }, (_, i) => 20 - i);
      if (expected.join(",") !== full.join(",")) invalidTargets.push({ id: record.id, expectedFullSweep: full, targets: expected });
    }
    if (!sweeps) {
      missingOff.push(record.id);
      continue;
    }
    if (sweeps.baselineRows[record.id] !== R) {
      baselineRowMismatches.push({ id: record.id, mainRows: R, sweepBaseline: sweeps.baselineRows[record.id] ?? null });
    }
    const storedTargets = sweeps.targetsByCircuit[record.id] ?? [];
    if (storedTargets.join(",") !== expected.join(",")) {
      targetMismatches.push(`${record.id}: stored [${storedTargets.join(",")}] != expected [${expected.join(",")}]`);
    }
    const off = sweeps.off[record.id];
    if (!off) missingOff.push(record.id);
    else {
      if (off.targets.join(",") !== expected.join(",")) {
        targetMismatches.push(`${record.id}: off targets [${off.targets.join(",")}] != expected [${expected.join(",")}]`);
      }
      for (const target of expected) {
        const pair = off.runs[String(target)];
        if (!pair?.soft || !pair?.strict) missingOff.push(`${record.id}@${target}`);
      }
    }
    const bundle = opBundles[record.id];
    const hasHints = !!bundle && bundle.status === "ok" && !!bundle.hintsAvailable && !!bundle.hints;
    if (!hasHints) {
      balancedUnavailable.push({
        id: record.id,
        status: bundle?.status ?? "missing",
        reason: bundle?.reason ?? "no real OP hints available; OP Off is unaffected",
      });
    } else {
      const bal = sweeps.balanced[record.id];
      if (!bal) missingBalanced.push({ id: record.id, reason: "balanced sweep missing" });
      else {
        if (bal.baseline?.status !== "ok") {
          missingBalanced.push({
            id: record.id,
            reason: `unbounded balanced baseline ${bal.baseline?.status}${bal.baseline?.error ? `: ${bal.baseline.error}` : ""}`,
          });
        }
        if (bal.targets.join(",") !== expected.join(",")) {
          targetMismatches.push(`${record.id}: balanced targets [${bal.targets.join(",")}] != expected [${expected.join(",")}]`);
        }
        for (const target of expected) {
          const pair = bal.runs[String(target)];
          if (!pair?.soft || !pair?.strict) missingBalanced.push({ id: record.id, target });
        }
      }
    }
  }

  const p12Targets = sweeps?.targetsByCircuit[fullSweepId] ?? [];
  const p12Expected = Array.from({ length: 20 }, (_, i) => 20 - i);
  const p12Off = sweeps?.off[fullSweepId];
  const p12FullOk = p12Targets.join(",") === p12Expected.join(",")
    && p12Expected.every((t) => !!p12Off?.runs[String(t)]?.soft && !!p12Off?.runs[String(t)]?.strict);
  const oldV2P12 = sweeps?.oldV2P12 ?? null;
  const oldV2Ok = !!oldV2P12
    && oldV2P12.targets.join(",") === p12Expected.join(",")
    && p12Expected.every((t) => !!oldV2P12.soft[String(t)] && !!oldV2P12.strict[String(t)]);
  const coveragePass = !!sweeps
    && sweeps.complete
    && coverageRecords.length > 0
    && missingOff.length === 0
    && missingBalanced.length === 0
    && targetMismatches.length === 0
    && baselineRowMismatches.length === 0
    && invalidTargets.length === 0
    && p12FullOk
    && oldV2Ok;

  // ── Run collection ──────────────────────────────────────────────────────
  const allRuns: RunRef[] = [];
  for (const [circuit, entry] of Object.entries(sweeps?.off ?? {})) {
    for (const target of entry.targets) {
      for (const mode of ["soft", "strict"] as const) {
        const run = entry.runs[String(target)]?.[mode];
        if (run) allRuns.push({ circuit, op: "off", mode, target, run });
      }
    }
  }
  for (const [circuit, entry] of Object.entries(sweeps?.balanced ?? {})) {
    for (const target of entry.targets) {
      for (const mode of ["soft", "strict"] as const) {
        const run = entry.runs[String(target)]?.[mode];
        if (run) allRuns.push({ circuit, op: "balanced", mode, target, run });
      }
    }
  }

  // ── Inactive limit invariance ───────────────────────────────────────────
  const inactiveViolations: Array<Record<string, unknown>> = [];
  let inactiveChecked = 0;
  for (const [id, expected] of expectedTargets) {
    const main = rawMain[id]?.modes?.v3;
    if (!main || main.status !== "ok" || !main.metrics) continue;
    const R = main.metrics.rows;
    for (const target of expected.filter((t) => t >= R)) {
      for (const mode of ["soft", "strict"] as const) {
        const run = sweeps?.off[id]?.runs[String(target)]?.[mode];
        inactiveChecked += 1;
        const issues = inactiveIssues(run, {
          fingerprint: main.fingerprint,
          backend: main.backend,
          placementVersion: main.placementVersion,
          rows: R,
          measuredRows: main.diag.measuredSceneRows,
        });
        if (issues.length) inactiveViolations.push({ id, op: "off", mode, target, baselineRows: R, issues });
      }
    }
    const bal = sweeps?.balanced[id];
    const bundle = opBundles[id];
    const hasHints = !!bundle && bundle.status === "ok" && !!bundle.hintsAvailable && !!bundle.hints;
    if (hasHints && bal?.baseline?.status === "ok" && typeof bal.baseline.rows === "number") {
      const B = bal.baseline.rows;
      for (const target of expected.filter((t) => t >= B)) {
        for (const mode of ["soft", "strict"] as const) {
          const run = bal.runs[String(target)]?.[mode];
          inactiveChecked += 1;
          const issues = inactiveIssues(run, {
            fingerprint: bal.baseline.fingerprint,
            backend: bal.baseline.backend,
            placementVersion: bal.baseline.placementVersion,
            rows: B,
            measuredRows: bal.baseline.measuredSceneRows,
          });
          if (issues.length) inactiveViolations.push({ id, op: "balanced", mode, target, baselineRows: B, issues });
        }
      }
    }
  }
  const inactivePass = inactiveChecked > 0 && inactiveViolations.length === 0;

  // ── Strict taxonomy and no false success ───────────────────────────────
  const strictCountsByKind: Record<string, number> = {};
  const invalidStrictFailures: Array<Record<string, unknown>> = [];
  const strictFalseSuccess: Array<Record<string, unknown>> = [];
  const errorRuns: Array<Record<string, unknown>> = [];
  let strictOkCount = 0;
  let strictFailedCount = 0;
  let softOkCount = 0;
  for (const ref of allRuns) {
    const { circuit, op, mode, target, run } = ref;
    if (run.status === "error") {
      errorRuns.push({ circuit, op, mode, target, error: run.error ?? "unknown error" });
      continue;
    }
    if (run.status === "strict-failed") {
      const issues: string[] = [];
      if (mode !== "strict") issues.push("Soft run reported strict-failed");
      if (run.strictFailure !== true) issues.push("strictFailure flag missing");
      if (!run.strictFailureKind || !VALID_STRICT_KINDS.has(run.strictFailureKind)) {
        issues.push(`strictFailureKind invalid: ${String(run.strictFailureKind)}`);
      }
      if (!run.strictFailureReason || !run.strictFailureReason.trim()) issues.push("strictFailureReason missing");
      if (typeof run.actualRows === "number" && run.actualRows <= target) {
        issues.push(`failed although actualRows ${run.actualRows} <= target ${target}`);
      }
      if (issues.length) {
        invalidStrictFailures.push({
          circuit, op, mode, target, issues,
          kind: run.strictFailureKind ?? null, reason: run.strictFailureReason ?? null, rows: run.actualRows ?? null,
        });
      } else {
        strictFailedCount += 1;
        const kind = run.strictFailureKind!;
        strictCountsByKind[kind] = (strictCountsByKind[kind] ?? 0) + 1;
      }
      continue;
    }
    const issues: string[] = [];
    if (run.strictFailure === true) issues.push("status ok but strictFailure true");
    if (run.actualRows === undefined) issues.push("actualRows missing");
    if (mode === "strict") {
      if (run.rowLimitSatisfied === false) issues.push("rowLimitSatisfied false");
      if (typeof run.actualRows === "number" && run.actualRows > target) {
        issues.push(`rows ${run.actualRows} > strict target ${target}`);
      }
    } else if (run.rowLimitSatisfied === false && !(typeof run.actualRows === "number" && run.actualRows > target)) {
      // Soft overshoot is a guarded warning, not a fake success: only flag a
      // false negative when the limit is reported unsatisfied within budget.
      issues.push("rowLimitSatisfied false although rows <= target");
    }
    if (run.fallbackReason) issues.push(`fallback ${run.fallbackReason}`);
    if (run.backend !== "semantic") issues.push(`backend ${run.backend}`);
    if (run.placementVersion !== "v3") issues.push(`placementVersion ${run.placementVersion}`);
    if (!run.graphPass) issues.push("graph failed");
    if (run.newViolations.length) issues.push(`new graph violations: ${run.newViolations.slice(0, 3).join("; ")}`);
    if (issues.length) strictFalseSuccess.push({ circuit, op, mode, target, rows: run.actualRows ?? null, issues });
    if (mode === "strict") strictOkCount += 1;
    else softOkCount += 1;
  }
  const strictPass = errorRuns.length === 0
    && invalidStrictFailures.length === 0
    && strictFalseSuccess.length === 0
    && (strictOkCount + strictFailedCount) > 0;

  // ── measuredRows matches final scene ────────────────────────────────────
  const measuredMismatches: Array<Record<string, unknown>> = [];
  let measuredChecked = 0;
  for (const { circuit, op, mode, target, run } of allRuns) {
    if (run.status !== "ok" || typeof run.actualRows !== "number" || typeof run.measuredSceneRows !== "number") continue;
    measuredChecked += 1;
    if (run.actualRows !== run.measuredSceneRows) {
      measuredMismatches.push({ circuit, op, mode, target, actualRows: run.actualRows, measuredSceneRows: run.measuredSceneRows });
    }
  }
  const measuredPass = measuredChecked > 0 && measuredMismatches.length === 0;

  // ── Soft guard and excess warnings ──────────────────────────────────────
  const excess: Array<Record<string, unknown>> = [];
  const guardRejections: Array<Record<string, unknown>> = [];
  const selectedAmongRejected: Array<Record<string, unknown>> = [];
  const guardCircuits = new Set<string>();
  let guardAcceptedCount = 0;
  for (const { circuit, op, target, run } of allRuns.filter((r) => r.mode === "soft")) {
    if (run.status !== "ok") continue;
    if (typeof run.actualRows === "number" && run.actualRows > target) {
      const warning = /Soft row limit|exceeded|row limit/i.test(run.warnings.join(" | "));
      excess.push({
        circuit, op, target, actualRows: run.actualRows,
        warning, warnings: run.warnings.slice(0, 4),
        guardRejections: run.softGuardRejections.length,
      });
    }
    if (run.softGuardRejections.length > 0) {
      guardCircuits.add(circuit);
      guardRejections.push({
        circuit, op, target,
        rejected: run.softGuardRejections.slice(0, 4),
        acceptedCount: run.softGuardAccepted ?? 0,
        selectedCandidate: run.selectedCandidate ?? null,
      });
      if (run.selectedCandidate && run.softGuardRejections.some((r) => r.candidateId && r.candidateId === run.selectedCandidate)) {
        selectedAmongRejected.push({ circuit, op, target, selectedCandidate: run.selectedCandidate, rejected: run.softGuardRejections.slice(0, 4) });
      }
    }
    guardAcceptedCount += run.softGuardAccepted ?? 0;
  }
  const unexplainedExcess = excess.filter((e) => !e.warning);
  const softPass = unexplainedExcess.length === 0 && selectedAmongRejected.length === 0;

  // ── p12 16→15 and full sweep tables ─────────────────────────────────────
  const p12OffTable = sweeps?.off[fullSweepId];
  const p12BalTable = sweeps?.balanced[fullSweepId];
  const p12Compare = {
    off: {
      soft: compare1615V3(p12OffTable?.runs, "soft"),
      strict: compare1615V3(p12OffTable?.runs, "strict"),
    },
    balanced: p12BalTable ? {
      baselineStatus: p12BalTable.baseline.status,
      baselineRows: p12BalTable.baseline.rows ?? null,
      soft: compare1615V3(p12BalTable.runs, "soft"),
      strict: compare1615V3(p12BalTable.runs, "strict"),
    } : null,
    oldV2: oldV2P12 ? {
      soft: compare1615Old(oldV2P12.soft),
      strict: compare1615Old(oldV2P12.strict),
    } : null,
  };
  const p12Violations: Array<Record<string, unknown>> = [];
  const checkP12 = (op: "off" | "balanced", mode: "soft" | "strict", cmp: P12Compare | undefined) => {
    if (!cmp) return;
    const issues: string[] = [];
    if (cmp.missing) issues.push("missing 16 or 15 run");
    if (cmp.jump) issues.push(`rows jump ${String(cmp.from16?.rows)}→${String(cmp.from15?.rows)}`);
    if (cmp.worsening) issues.push(`rows worsened by ${cmp.deltaRows}`);
    if (cmp.softStatusChanged) issues.push(`Soft status changed ${String(cmp.from16?.status)}→${String(cmp.from15?.status)}`);
    if (cmp.reversalOfFailure) issues.push("Strict failed at 16 but succeeded at 15");
    if (issues.length) p12Violations.push({ op, mode, issues, from16: cmp.from16, from15: cmp.from15 });
  };
  if (p12OffTable) {
    checkP12("off", "soft", p12Compare.off.soft);
    checkP12("off", "strict", p12Compare.off.strict);
  }
  if (p12BalTable) {
    checkP12("balanced", "soft", p12Compare.balanced!.soft);
    checkP12("balanced", "strict", p12Compare.balanced!.strict);
  }
  const p12Pass = p12FullOk && !!p12OffTable && p12Compare.off.soft.from16 !== null && p12Compare.off.soft.from15 !== null
    && p12Compare.off.strict.from16 !== null && p12Compare.off.strict.from15 !== null
    && p12Violations.length === 0;

  // ── Transitions and explanations ────────────────────────────────────────
  const transitions = sweeps?.transitions ?? [];
  const severityCounts: Record<string, number> = {};
  const transitionItems: Array<Record<string, unknown>> = [];
  const requiredKeys: string[] = [];
  const unexplainedKeys: string[] = [];
  for (const t of transitions) {
    severityCounts[t.severity] = (severityCounts[t.severity] ?? 0) + 1;
    const isRequired = requiredExplanation(t, fullSweepId);
    const explanation = lookupExplanation(t, explanations);
    if (isRequired) {
      requiredKeys.push(t.key);
      if (!explanation) unexplainedKeys.push(t.key);
    }
    const include = t.severity !== "normal"
      || isRequired
      || !!explanation
      || (t.circuit.startsWith("old-v2-") && t.mode === "strict");
    if (!include) continue;
    transitionItems.push({
      key: t.key,
      circuit: t.circuit,
      op: t.op,
      mode: t.mode,
      fromTarget: t.fromTarget,
      toTarget: t.toTarget,
      fromStatus: t.fromStatus,
      toStatus: t.toStatus,
      fromRows: t.fromRows,
      toRows: t.toRows,
      deltaRows: t.deltaRows,
      severity: t.severity,
      requiredExplanation: isRequired,
      explained: !!explanation,
      explanationKey: explanation?.key ?? null,
      explanation: explanation?.text ?? null,
      fromDetail: t.fromDetail,
      toDetail: t.toDetail,
    });
  }
  const transitionsPass = requiredKeys.length > 0 && unexplainedKeys.length === 0;

  // ── Circuit sweep compact table ─────────────────────────────────────────
  const circuitSweeps: Record<string, Record<string, unknown>> = {};
  for (const record of records) {
    const id = record.id;
    const expected = expectedTargets.get(id);
    if (!expected) continue;
    const off = sweeps?.off[id];
    const bal = sweeps?.balanced[id];
    const bundle = opBundles[id];
    const hasHints = !!bundle && bundle.status === "ok" && !!bundle.hintsAvailable && !!bundle.hints;
    circuitSweeps[id] = {
      R: rawMain[id]?.modes?.v3?.metrics?.rows ?? null,
      targets: expected,
      off: {
        soft: compactTable(off?.runs, expected, "soft"),
        strict: compactTable(off?.runs, expected, "strict"),
      },
      balanced: bal ? {
        baselineRows: bal.baseline.rows ?? null,
        baselineStatus: bal.baseline.status,
        soft: compactTable(bal.runs, expected, "soft"),
        strict: compactTable(bal.runs, expected, "strict"),
      } : null,
      balancedUnavailable: hasHints ? null : (bundle?.reason ?? "no real OP hints available; OP Off is unaffected"),
    };
  }

  const p12Summary = {
    id: fullSweepId,
    targets: p12Expected,
    v3OffSoft: p12OffTable ? v3Table(p12OffTable.runs, p12Expected, "soft") : [],
    v3OffStrict: p12OffTable ? v3Table(p12OffTable.runs, p12Expected, "strict") : [],
    v3BalancedSoft: p12BalTable ? v3Table(p12BalTable.runs, p12Expected, "soft") : [],
    v3BalancedStrict: p12BalTable ? v3Table(p12BalTable.runs, p12Expected, "strict") : [],
    oldV2Soft: oldV2P12 ? oldTable(oldV2P12.soft, p12Expected) : [],
    oldV2Strict: oldV2P12 ? oldTable(oldV2P12.strict, p12Expected) : [],
    compare1615: p12Compare,
    no1615Jump: p12Pass,
    violations: p12Violations,
  };

  const pass = coveragePass && inactivePass && strictPass && measuredPass && softPass && p12Pass && transitionsPass;

  return {
    ran: !!sweeps,
    complete: !!sweeps?.complete,
    coverage: {
      expectedCircuits: coverageRecords.length,
      targetsByCircuit: Object.fromEntries([...expectedTargets.entries()].map(([id, t]) => [id, t])),
      missingOff: missingOff.slice(0, 60),
      missingBalanced: missingBalanced.slice(0, 60),
      targetMismatches: targetMismatches.slice(0, 40),
      baselineRowMismatches: baselineRowMismatches.slice(0, 40),
      invalidTargets: invalidTargets.slice(0, 20),
      p12Full20to1: p12FullOk,
      oldV2P12Full20to1: oldV2Ok,
      balancedUnavailable: balancedUnavailable.slice(0, 60),
      pass: coveragePass,
    },
    inactiveLimit: {
      checked: inactiveChecked,
      violations: inactiveViolations.slice(0, 80),
      pass: inactivePass,
    },
    strict: {
      okRuns: strictOkCount,
      softOkRuns: softOkCount,
      strictFailedRuns: strictFailedCount,
      countsByKind: strictCountsByKind,
      taxonomy: [...VALID_STRICT_KINDS],
      invalidFailures: invalidStrictFailures.slice(0, 60),
      falseSuccess: strictFalseSuccess.slice(0, 60),
      errors: errorRuns.slice(0, 40),
      pass: strictPass,
    },
    measuredRows: {
      checked: measuredChecked,
      mismatches: measuredMismatches.slice(0, 60),
      pass: measuredPass,
    },
    soft: {
      excessCount: excess.length,
      excessWithWarning: excess.filter((e) => e.warning).length,
      unexplainedExcess: unexplainedExcess.slice(0, 60),
      excess: excess.slice(0, 120),
      guardRejectionCount: guardRejections.reduce((sum, r) => sum + (r.rejected as any[]).length, 0),
      guardAcceptedCount,
      guardCircuits: [...guardCircuits].sort(),
      guardRejections: guardRejections.slice(0, 60),
      selectedAmongRejected: selectedAmongRejected.slice(0, 40),
      pass: softPass,
    },
    p12: p12Summary,
    transitions: {
      severityCounts,
      total: transitions.length,
      requiredCount: requiredKeys.length,
      requiredExplained: requiredKeys.length - unexplainedKeys.length,
      unexplained: unexplainedKeys,
      items: transitionItems,
      pass: transitionsPass,
    },
    circuitSweeps,
    oldV2P12: oldV2P12 ? {
      targets: oldV2P12.targets,
      soft: oldTable(oldV2P12.soft, oldV2P12.targets),
      strict: oldTable(oldV2P12.strict, oldV2P12.targets),
    } : null,
    pass,
  };
}
