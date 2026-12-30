/**
 * Gate E row-limit sweeps: Soft/Strict x OP Off/Balanced, p12 full 20..1 for
 * v3 and the historical v2 reproduction, plus transition detection.
 */
import { buildScene, layoutCircuit, type LayoutOptions } from "netlistdraw";
import {
  V2_OPTIONS,
  V3_OPTIONS,
  compactDiag,
  diagTimings,
  runFull,
  runLimited,
  type LimitedRun,
  type RawMainRecord,
  type OpBundle,
  type UniverseRecord,
} from "./benchLib";

export interface SweepTransition {
  key: string;
  circuit: string;
  op: "off" | "balanced";
  mode: "soft" | "strict";
  fromTarget: number;
  toTarget: number;
  fromStatus: string;
  toStatus: string;
  fromRows: number | null;
  toRows: number | null;
  deltaRows: number | null;
  severity: "status" | "jump" | "reversal" | "normal";
  fromDetail?: Record<string, unknown>;
  toDetail?: Record<string, unknown>;
}

export interface BalancedBaseResult {
  status: "ok" | "error";
  error?: string;
  rows?: number;
  measuredSceneRows?: number;
  fingerprint?: string;
  backend?: string;
  placementVersion?: string;
  fallbackReason?: string;
  graphPass: boolean;
  newViolations: string[];
  influence?: string;
  wallMs?: number;
}

export interface OldV2Run {
  target: number;
  mode: "soft" | "strict";
  status: "ok" | "strict-failed" | "error";
  strictFailure?: boolean;
  actualRows?: number;
  selectedHeight?: number;
  baselineRows?: number;
  logicalRows?: number;
  fingerprint?: string;
  warnings: string[];
  selectedCandidate?: string;
  candidateCount?: number;
  candidates?: Array<Record<string, unknown>>;
  diagnostics?: Record<string, unknown>;
  error?: string;
}

export interface SweepsRaw {
  complete: boolean;
  baselineRows: Record<string, number>;
  targetsByCircuit: Record<string, number[]>;
  off: Record<string, { targets: number[]; runs: Record<string, { soft: LimitedRun; strict: LimitedRun }> }>;
  balanced: Record<string, {
    baseline: BalancedBaseResult;
    targets: number[];
    runs: Record<string, { soft: LimitedRun; strict: LimitedRun }>;
  }>;
  oldV2P12: { targets: number[]; soft: Record<string, OldV2Run>; strict: Record<string, OldV2Run> } | null;
  transitions: SweepTransition[];
}

function buildTargets(R: number, isP12: boolean, criteria: any): number[] {
  if (isP12) {
    const spec = String(criteria?.sets?.sweep?.fullSweepTargets ?? "20..1 descending");
    const m = spec.match(/^(\d+)\.\.(\d+)/);
    const hi = m ? Number(m[1]) : 20;
    const lo = m ? Number(m[2]) : 1;
    const out: number[] = [];
    for (let n = hi; n >= lo; n--) out.push(n);
    return out;
  }
  const spec: string[] = criteria?.sets?.sweep?.targets ?? ["R+2", "R", "R-1", "R-2", "6", "4", "3", "2", "1"];
  const nums = spec.map((w) => {
    if (w === "R+2") return R + 2;
    if (w === "R") return R;
    if (w === "R-1") return R - 1;
    if (w === "R-2") return R - 2;
    return Number(w);
  });
  return [...new Set(nums.filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => b - a);
}

export async function runBalancedBase(
  record: UniverseRecord,
  hints: NonNullable<OpBundle["hints"]>,
  legacyGraphViolations: string[],
): Promise<BalancedBaseResult> {
  const options: LayoutOptions = {
    ...V3_OPTIONS,
    electricalHints: { ...hints, influence: "balanced" },
  };
  const { run } = await runFull(record, "v3", "v3 Balanced unbounded", options);
  if (run.status !== "ok" || !run.metrics) {
    return { status: "error", error: run.error ?? "layout unavailable", graphPass: false, newViolations: [] };
  }
  const legacySet = new Set(legacyGraphViolations);
  const newViolations = run.graphViolations.filter((v) => !legacySet.has(v));
  return {
    status: "ok",
    rows: run.metrics.rows,
    measuredSceneRows: run.diag.measuredSceneRows,
    fingerprint: run.fingerprint,
    backend: run.backend,
    placementVersion: run.placementVersion,
    fallbackReason: run.fallbackReason,
    graphPass: run.graphPass,
    newViolations,
    influence: run.diag.influence,
    wallMs: run.wallMs,
  };
}

function transitionDetail(run: LimitedRun | OldV2Run): Record<string, unknown> {
  const r: any = run;
  const warnings = Array.isArray(r.warnings) ? r.warnings.filter((w: string) => /soft|strict|row limit|guard/i.test(w)).slice(0, 4) : [];
  return {
    selectedCandidate: r.selectedCandidate,
    baselineRows: r.baselineRows,
    logicalRows: r.logicalRows,
    candidateCount: r.candidateCount,
    softGuardRejections: Array.isArray(r.softGuardRejections)
      ? r.softGuardRejections.slice(0, 4)
      : Array.isArray(r.candidates)
        ? r.candidates.filter((c: any) => /guard|reject/i.test(String(c.rejectedReason ?? c.reason ?? ""))).slice(0, 4)
        : undefined,
    warnings,
  };
}

function detectTransitions(
  circuit: string,
  op: "off" | "balanced",
  mode: "soft" | "strict",
  entries: Array<{ target: number; status: string; rows: number | null; run: LimitedRun | OldV2Run }>,
): SweepTransition[] {
  const sorted = [...entries].sort((a, b) => b.target - a.target);
  const out: SweepTransition[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    if (prev.status === cur.status && prev.rows === cur.rows) continue;
    const deltaRows = prev.rows !== null && cur.rows !== null ? cur.rows - prev.rows : null;
    let severity: SweepTransition["severity"] = "normal";
    if (prev.status !== cur.status) severity = "status";
    else if (prev.rows !== null && cur.rows !== null && cur.rows > prev.rows) severity = "reversal";
    else if (deltaRows !== null && Math.abs(deltaRows) >= 2) severity = "jump";
    out.push({
      key: `${circuit}:${op}:${mode}:${prev.target}->${cur.target}`,
      circuit,
      op,
      mode,
      fromTarget: prev.target,
      toTarget: cur.target,
      fromStatus: prev.status,
      toStatus: cur.status,
      fromRows: prev.rows,
      toRows: cur.rows,
      deltaRows,
      severity,
      fromDetail: transitionDetail(prev.run),
      toDetail: transitionDetail(cur.run),
    });
  }
  return out;
}

export async function runOldV2P12(record: UniverseRecord): Promise<{ targets: number[]; soft: Record<string, OldV2Run>; strict: Record<string, OldV2Run> }> {
  const targets: number[] = [];
  for (let n = 20; n >= 1; n--) targets.push(n);
  const runOne = async (target: number, mode: "soft" | "strict"): Promise<OldV2Run> => {
    const options: LayoutOptions = { ...V2_OPTIONS, verticalPlacement: { maxRows: target, mode } };
    try {
      const layout = await layoutCircuit(record.circuit, options);
      const scene = buildScene(record.circuit, layout, { title: record.circuit.moduleName });
      const d: any = layout.diagnostics ?? {};
      const s: any = d.search ?? {};
      const diag = compactDiag(layout);
      const candidates = Array.isArray(s.candidates)
        ? s.candidates.map((c: any) => ({
          id: c.id ?? c.candidateId,
          targetRows: c.targetRows,
          actualRows: c.actualRows,
          accepted: c.accepted,
          reason: c.reason,
          rejectedReason: c.rejectedReason,
        }))
        : Array.isArray(s.candidateDiagnostics)
          ? s.candidateDiagnostics
          : undefined;
      const strictFailure = !!d.strictFailure;
      return {
        target,
        mode,
        status: strictFailure ? "strict-failed" : "ok",
        strictFailure,
        actualRows: typeof d.actualRows === "number" ? d.actualRows : undefined,
        selectedHeight: s.selectedHeight,
        baselineRows: s.baselineRows,
        logicalRows: s.logicalRows,
        fingerprint: undefined,
        warnings: Array.isArray(d.warnings) ? d.warnings.map(String) : [],
        selectedCandidate: s.selectedCandidate,
        candidateCount: s.candidateCount,
        candidates,
        diagnostics: diag as unknown as Record<string, unknown>,
      };
    } catch (error) {
      return { target, mode, status: "error", error: error instanceof Error ? error.message : String(error), warnings: [] };
    }
  };
  const soft: Record<string, OldV2Run> = {};
  const strict: Record<string, OldV2Run> = {};
  for (const target of targets) {
    soft[String(target)] = await runOne(target, "soft");
    strict[String(target)] = await runOne(target, "strict");
  }
  return { targets, soft, strict };
}

export async function collectSweeps(args: {
  records: UniverseRecord[];
  rawMain: Record<string, RawMainRecord>;
  bundles: Map<string, OpBundle>;
  criteria: any;
  log?: (msg: string) => void;
}): Promise<SweepsRaw> {
  const { records, rawMain, bundles, criteria, log } = args;
  const baselineRows: Record<string, number> = {};
  const targetsByCircuit: Record<string, number[]> = {};
  const off: SweepsRaw["off"] = {};
  const balanced: SweepsRaw["balanced"] = {};
  const fullSweepId = String(criteria?.sets?.sweep?.fullSweepCircuitId ?? "p12-par-14-d8");
  const transitions: SweepTransition[] = [];
  let done = 0;
  for (const record of records) {
    const mainV3 = rawMain[record.id]?.modes?.v3;
    if (!mainV3 || mainV3.status !== "ok" || !mainV3.metrics) {
      log?.(`sweep skip ${record.id}: no successful unbounded v3 baseline`);
      continue;
    }
    const R = mainV3.metrics.rows;
    baselineRows[record.id] = R;
    const targets = buildTargets(R, record.id === fullSweepId, criteria);
    targetsByCircuit[record.id] = targets;
    const legacyViolations = rawMain[record.id]?.legacyGraphViolations ?? [];
    const bundle = bundles.get(record.id);
    const hasHints = !!bundle && bundle.status === "ok" && !!bundle.hints && bundle.hintsAvailable;
    let balBase: BalancedBaseResult | null = null;
    if (hasHints && bundle.hints) {
      balBase = await runBalancedBase(record, bundle.hints, legacyViolations);
      balanced[record.id] = { baseline: balBase, targets, runs: {} };
    }
    const offRuns: Record<string, { soft: LimitedRun; strict: LimitedRun }> = {};
    const balRuns: Record<string, { soft: LimitedRun; strict: LimitedRun }> = {};
    for (const target of targets) {
      const soft = await runLimited(record, { target, mode: "soft", op: "off", legacyGraphViolations: legacyViolations });
      const strict = await runLimited(record, { target, mode: "strict", op: "off", legacyGraphViolations: legacyViolations });
      offRuns[String(target)] = { soft, strict };
      if (balBase && balBase.status === "ok" && bundle?.hints) {
        const bSoft = await runLimited(record, { target, mode: "soft", op: "balanced", hints: bundle.hints, legacyGraphViolations: legacyViolations });
        const bStrict = await runLimited(record, { target, mode: "strict", op: "balanced", hints: bundle.hints, legacyGraphViolations: legacyViolations });
        balRuns[String(target)] = { soft: bSoft, strict: bStrict };
      }
    }
    off[record.id] = { targets, runs: offRuns };
    if (balBase && balanced[record.id]) balanced[record.id].runs = balRuns;
    for (const mode of ["soft", "strict"] as const) {
      transitions.push(...detectTransitions(record.id, "off", mode, targets.map((t) => {
        const r = offRuns[String(t)][mode];
        return { target: t, status: r.status, rows: r.status === "ok" ? (r.actualRows ?? null) : (r.actualRows ?? null), run: r };
      })));
      if (balanced[record.id]) {
        transitions.push(...detectTransitions(record.id, "balanced", mode, targets.map((t) => {
          const r = balRuns[String(t)]?.[mode];
          if (!r) return { target: t, status: "error", rows: null, run: { target: t, mode, op: "balanced", status: "error", warnings: [], softGuardRejections: [], graphPass: false, newViolations: [], wallMs: 0 } as LimitedRun };
          return { target: t, status: r.status, rows: r.actualRows ?? null, run: r };
        })));
      }
    }
    done++;
    log?.(`sweep ${done}/${records.length} ${record.id}: R=${R} targets=${targets.join(",")}${hasHints ? " +balanced" : ""}`);
  }
  let oldV2P12: SweepsRaw["oldV2P12"] = null;
  const p12 = records.find((r) => r.id === fullSweepId);
  if (p12) {
    oldV2P12 = await runOldV2P12(p12);
    for (const mode of ["soft", "strict"] as const) {
      const table = oldV2P12[mode];
      transitions.push(...detectTransitions(`old-v2-${p12.id}`, "off", mode, oldV2P12.targets.map((t) => {
        const r = table[String(t)];
        return { target: t, status: r.status, rows: r.actualRows ?? null, run: r };
      })));
    }
  }
  return {
    complete: true,
    baselineRows,
    targetsByCircuit,
    off,
    balanced,
    oldV2P12,
    transitions,
  };
}

export function sweepTargetsFromCriteria(R: number, isP12: boolean, criteria: any): number[] {
  return buildTargets(R, isP12, criteria);
}

export function timingsOf(layout: any): { placementMs: number; routingMs: number } {
  return diagTimings(layout);
}
