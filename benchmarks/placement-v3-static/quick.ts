/**
 * Compact paired diagnostic runner (`npm run benchmark:quick`).
 *
 * Examples:
 *   npm run benchmark:quick -- --circuit p19 --compare v3 v4
 *   npm run benchmark:quick -- --regressions-only
 *   npm run benchmark:quick -- --candidate-trace p17
 *
 * The console output is a short screen table. Full JSON and SVG evidence go
 * to the gitignored benchmarks/placement-v3-static/results/quick/ directory.
 * No gallery is generated and no historical variant is rebuilt from changed
 * sources: Legacy/v2/v3 use the same frozen option sets as the full benchmark.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { renderSchematicSvg } from "netlistdraw";
import {
  LEGACY_OPTIONS,
  RENDER_OPTIONS,
  V2_OPTIONS,
  V3_OPTIONS,
  collectOpBundles,
  loadUniverse,
  runFull,
  sha256Hex,
  type UniverseRecord,
} from "./benchLib";
import { here, manifestPath, repoInfo, summaryPath } from "./paths";

export type CompareId = "legacy" | "v2" | "v3" | "v4";

export interface QuickOptions {
  circuits: string[];
  compare: CompareId[];
  traceCircuit?: string;
  regressionsOnly: boolean;
  op: "off" | "balanced";
  help: boolean;
}

export interface QuickRow {
  circuit: string;
  candidate: CompareId;
  status: "ok" | "error";
  backend?: string;
  placementVersion?: string;
  rows?: number;
  width?: number;
  height?: number;
  length?: number;
  crossings?: number;
  bends?: number;
  labelOverlaps?: number;
  labelWireOverlaps?: number;
  opViolations?: number;
  opApplicable?: number;
  opNote?: string;
  groups?: number;
  excludedRails?: number;
  componentViolations?: number;
  wallMs?: number;
  electricalPass: boolean;
  electricalFailures: string[];
  fingerprint?: string;
  options: Record<string, unknown>;
  diagnostics?: Record<string, unknown> | null;
  search?: Record<string, unknown> | null;
}

export interface QuickSnapshotRow {
  id: string;
  universe?: string;
  legacy?: Record<string, unknown>;
  v2?: Record<string, unknown>;
  v3?: Record<string, unknown>;
  v4?: QuickRow;
}

const COMPARE_IDS: CompareId[] = ["legacy", "v2", "v3", "v4"];
const DEFAULT_SMOKE = ["cmos-inverter", "current-mirror", "differential-pair"];
const criteriaPath = path.join(here, "criteria.json");

function fail(message: string): never {
  throw new Error(message);
}

export function parseQuickArgs(argv: string[]): QuickOptions {
  const options: QuickOptions = {
    circuits: [],
    compare: [],
    regressionsOnly: false,
    op: "off",
    help: false,
  };
  const takeValues = (index: number, inline: string | null, flag: string): { values: string[]; next: number } => {
    if (inline !== null) {
      return { values: inline.split(/[,\s]+/).filter(Boolean), next: index };
    }
    const values: string[] = [];
    let i = index + 1;
    for (; i < argv.length; i++) {
      const token = argv[i];
      if (token.startsWith("--")) break;
      for (const part of token.split(/[,\s]+/)) if (part) values.push(part);
    }
    if (!values.length) fail(`${flag} requires a value`);
    return { values, next: i - 1 };
  };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    const eq = raw.indexOf("=");
    const flag = raw.startsWith("--") && eq > 0 ? raw.slice(0, eq) : raw;
    const inline = raw.startsWith("--") && eq > 0 ? raw.slice(eq + 1) : null;
    switch (flag) {
      case "--help":
      case "-h":
        options.help = true;
        break;
      case "--circuit": {
        const { values, next } = takeValues(i, inline, "--circuit");
        options.circuits.push(...values);
        i = next;
        break;
      }
      case "--compare": {
        const { values, next } = takeValues(i, inline, "--compare");
        for (const value of values) {
          if (!COMPARE_IDS.includes(value as CompareId)) {
            fail(`Unknown compare candidate "${value}". Expected one of: ${COMPARE_IDS.join(", ")}`);
          }
          if (!options.compare.includes(value as CompareId)) options.compare.push(value as CompareId);
        }
        i = next;
        break;
      }
      case "--candidate-trace": {
        const { values, next } = takeValues(i, inline, "--candidate-trace");
        if (values.length !== 1) fail("--candidate-trace accepts exactly one circuit ID");
        options.traceCircuit = values[0];
        i = next;
        break;
      }
      case "--regressions-only":
        options.regressionsOnly = true;
        break;
      case "--op": {
        const { values, next } = takeValues(i, inline, "--op");
        if (values.length !== 1 || (values[0] !== "off" && values[0] !== "balanced")) {
          fail("--op accepts exactly one value: off | balanced");
        }
        options.op = values[0];
        i = next;
        break;
      }
      default:
        fail(`Unknown argument "${raw}". Use --help for usage.`);
    }
  }
  if (!options.compare.length) options.compare = ["v3", "v4"];
  if (options.regressionsOnly && (options.traceCircuit || options.circuits.length)) {
    fail("--regressions-only cannot be combined with --circuit or --candidate-trace");
  }
  return options;
}

/** Exact match wins; otherwise a unique prefix is accepted. Ambiguity is an error. */
export function resolveCircuitId(query: string, ids: readonly string[]): string {
  const exact = ids.find((id) => id === query);
  if (exact) return exact;
  const lower = query.toLowerCase();
  const ciExact = ids.find((id) => id.toLowerCase() === lower);
  if (ciExact) return ciExact;
  const matches = ids.filter((id) => id.toLowerCase().startsWith(lower));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    fail(`Ambiguous circuit ID "${query}" matches ${matches.length}: ${matches.slice(0, 12).join(", ")}${matches.length > 12 ? ", ..." : ""}`);
  }
  fail(`Unknown circuit ID "${query}". Try an exact id or unique prefix (for example p19 or p17).`);
}

export function optionsFor(candidate: CompareId): Record<string, unknown> {
  if (candidate === "legacy") return { ...LEGACY_OPTIONS };
  if (candidate === "v2") return { ...V2_OPTIONS };
  if (candidate === "v3") return { ...V3_OPTIONS };
  return { ...V3_OPTIONS, separateIndependentGroups: true, experimentalV4: true };
}

export function quickRowFrom(
  circuit: string,
  candidate: CompareId,
  run: any,
  scene: any,
  opts: { opRequested: boolean; opHintsAvailable: boolean },
): QuickRow {
  const m = run.metrics;
  const d: any = scene?.layout?.diagnostics ?? {};
  const search: any = d.search ?? {};
  const components: any = d.components;
  const relations: any = search.opRelations;
  const opApplicable = relations ? Number(relations.accepted ?? 0) + Number(relations.rejected ?? 0) : 0;
  const opViolations = relations ? Number(relations.violations ?? 0) : undefined;
  let opNote: string | undefined;
  if (!relations) opNote = "core did not report opRelations";
  else if (!opts.opHintsAvailable) opNote = opts.opRequested ? "OP hints unavailable" : "OP off";
  const failures: string[] = [];
  if (run.status !== "ok") failures.push(run.error ?? "run error");
  if (!run.graphPass) failures.push(`graph(${run.graphViolations?.length ?? 0})`);
  if (run.electricalEquivalenceViolations?.length) {
    failures.push(`electrical(${run.electricalEquivalenceViolations.length})`);
  }
  if (run.newConcreteViolations?.length) {
    failures.push(`concrete(${run.newConcreteViolations.length})`);
  }
  const ok = run.status === "ok";
  return {
    circuit,
    candidate,
    status: ok ? "ok" : "error",
    backend: run.backend ?? d.backend,
    placementVersion: run.placementVersion ?? d.placementVersion,
    rows: m ? (run.diag?.measuredSceneRows ?? m.rows) : undefined,
    width: m?.bboxWidth,
    height: m?.bboxHeight,
    length: m?.wireLengthTotal,
    crossings: m?.crossings,
    bends: m?.bends,
    labelOverlaps: m?.labelOverlaps,
    labelWireOverlaps: m?.labelWireOverlaps,
    opViolations,
    opApplicable,
    opNote,
    groups: components ? Number(components.groups?.length ?? 0) : undefined,
    excludedRails: components ? Number(components.excluded?.length ?? 0) : undefined,
    componentViolations: components ? Number(components.violations?.length ?? 0) : undefined,
    wallMs: run.wallMs,
    electricalPass: ok && failures.length === 0,
    electricalFailures: failures,
    fingerprint: run.fingerprint,
    options: run.options ?? {},
    diagnostics: Object.keys(d).length ? d : null,
    search: Object.keys(search).length ? search : null,
  };
}

const pad = (value: unknown, width: number, right = false): string => {
  const s = String(value ?? "");
  return right ? s.padStart(width) : s.padEnd(width);
};

function fmtRow(r: QuickRow): string {
  const dims = r.width !== undefined && r.height !== undefined ? `${r.width}x${r.height}` : "N/A";
  const labels = r.labelOverlaps !== undefined || r.labelWireOverlaps !== undefined
    ? `${r.labelOverlaps ?? "N/A"}/${r.labelWireOverlaps ?? "N/A"}`
    : "N/A";
  const op = r.opNote
    ? `N/A (${r.opNote})`
    : `${r.opViolations}/${r.opApplicable}`;
  const groups = r.groups !== undefined ? `${r.groups}/${r.excludedRails ?? 0}` : "-";
  const elec = r.electricalPass
    ? "PASS"
    : `FAIL(${r.electricalFailures.length ? r.electricalFailures.join(",") : r.status})`;
  return [
    pad(r.circuit, 28),
    pad(r.candidate, 6),
    pad(r.status, 5),
    pad(r.rows ?? "N/A", 4, true),
    pad(dims, 10, true),
    pad(r.length ?? "N/A", 7, true),
    pad(r.crossings ?? "N/A", 4, true),
    pad(r.bends ?? "N/A", 4, true),
    pad(labels, 7, true),
    pad(op, 18),
    pad(groups, 7, true),
    pad(r.wallMs !== undefined ? `${r.wallMs}ms` : "N/A", 9, true),
    pad(elec, 0),
  ].join(" ");
}

export function formatQuickTable(rows: QuickRow[]): string {
  const header = [
    pad("circuit", 28),
    pad("cand", 6),
    pad("state", 5),
    pad("rows", 4, true),
    pad("W x H", 10, true),
    pad("length", 7, true),
    pad("xrs", 4, true),
    pad("bend", 4, true),
    pad("lbl o/w", 7, true),
    pad("OP viol/appl", 18),
    pad("grp/exc", 7, true),
    pad("time", 9, true),
    "electrical",
  ].join(" ");
  return [header, ...rows.map(fmtRow)].join("\n");
}

export function formatTrace(row: QuickRow): string {
  const search: any = row.search ?? {};
  const lines: string[] = [];
  lines.push(`candidate trace: ${row.circuit} · ${row.candidate}`);
  lines.push(
    `selected=${search.selectedCandidate ?? "N/A"} candidates=${search.candidateCount ?? "N/A"} `
    + `routedFinalists=${search.routedFinalists ?? "N/A"} dominanceFiltered=${search.dominanceFiltered ?? "N/A"} `
    + `baselineRows=${search.baselineRows ?? "N/A"} selectedHeight=${search.selectedHeight ?? "N/A"}`,
  );
  if (search.refinement) {
    const ref: any = search.refinement;
    lines.push(
      `refinement: beforeCost=${fmtNum(ref.beforeCost)} afterCost=${fmtNum(ref.afterCost)} `
      + `acceptedMoves=${ref.acceptedMoves ?? "N/A"} triedMoves=${ref.triedMoves ?? "N/A"} swapMoves=${ref.swapMoves ?? "N/A"}`,
    );
  }
  const candidates: any[] = Array.isArray(search.candidates) ? search.candidates : [];
  if (!candidates.length) {
    lines.push("candidates: N/A (core did not expose search.candidates)");
  } else {
    lines.push(
      "id".padEnd(14) + " tgt/act".padEnd(9) + " W x H".padStart(11)
      + " preCost".padStart(12) + " cost".padStart(12) + " costXrs".padStart(9)
      + " rtd".padEnd(5) + " acc".padEnd(5) + " reason",
    );
    for (const c of candidates) {
      const selected = c.id === search.selectedCandidate ? "*" : " ";
      const pre = fmtNum(c.preCost?.total);
      const cost = fmtNum(c.cost?.total);
      const crs = fmtNum(c.cost?.crossings ?? c.preCost?.crossings);
      const reason = c.reason ?? (c.id === search.selectedCandidate
        ? "selected; reason N/A (not exposed by core)"
        : "N/A (no reason reported)");
      lines.push(
        `${selected}${String(c.id ?? "N/A").slice(0, 12).padEnd(13)} `
        + `${String(c.targetRows ?? "?")}/${String(c.actualRows ?? "?")}`.padEnd(9)
        + `${c.width !== undefined && c.height !== undefined ? `${c.width}x${c.height}` : "N/A"}`.padStart(11)
        + pre.padStart(12) + cost.padStart(12) + crs.padStart(9)
        + ` ${String(Boolean(c.routed)).padEnd(4)} ${String(Boolean(c.accepted)).padEnd(4)} ${reason}`,
      );
    }
  }
  if (search.softGuard?.length) {
    const rejected = search.softGuard.filter((g: any) => g.decision === "rejected");
    lines.push(`soft guard rejected: ${rejected.length}${rejected.length ? ` (${rejected.map((g: any) => `${g.candidateId ?? g.id}: ${g.reason ?? "?"}`).join("; ")})` : ""}`);
  }
  if (search.strictFailure || search.strictFailureReason) {
    lines.push(`strict failure: ${search.strictFailureKind ?? "unknown"} · ${search.strictFailureReason ?? "N/A"}`);
  }
  const comps: any = row.diagnostics?.components;
  if (comps) {
    lines.push(
      `groups: ${comps.groups?.length ?? 0} excluded=[${(comps.excluded ?? []).join(",")}] `
      + `violations=[${(comps.violations ?? []).join("; ")}] elapsedMs=${fmtNum(comps.elapsedMs)}`,
    );
    const members = (comps.groups ?? []).map((g: any, i: number) =>
      `G${i + 1}:${g.service ? "service " : ""}[${(g.members ?? []).join(",")}]`);
    if (members.length) lines.push(`group members: ${members.join(" | ")}`);
  } else {
    lines.push("groups: N/A (components diagnostics not reported)");
  }
  return lines.join("\n");
}

function fmtNum(v: unknown): string {
  return typeof v === "number" && Number.isFinite(v) ? v.toFixed(2) : "N/A";
}

export interface Freshness {
  status: "fresh" | "stale" | "unknown";
  version: string;
  generatedAt?: string;
  reasons: string[];
  summaryVerdict?: string;
  criteriaSha256: string;
  manifestSha256: string;
}

export function snapshotFreshness(summary: any, current: {
  criteriaSha256: string;
  manifestSha256: string;
  mmoSha: string | null;
  netlistdrawSha: string | null;
}): Freshness {
  const prov = summary?.provenance ?? {};
  const reasons: string[] = [];
  const schema = summary?.schema ?? "unknown";
  if (prov.criteriaSha256 !== current.criteriaSha256) reasons.push("criteria.json hash differs from snapshot");
  if (prov.manifestSha256 !== current.manifestSha256) reasons.push("manifest.json hash differs from snapshot");
  const mmo = prov.repoInfo?.mmo?.sha ?? null;
  const nd = prov.repoInfo?.netlistdraw?.sha ?? null;
  if (mmo && current.mmoSha && mmo !== current.mmoSha) reasons.push(`MMO SHA differs (snapshot ${mmo.slice(0, 9)}, current ${current.mmoSha.slice(0, 9)})`);
  if (nd && current.netlistdrawSha && nd !== current.netlistdrawSha) reasons.push(`NetlistDraw SHA differs (snapshot ${nd.slice(0, 9)}, current ${current.netlistdrawSha.slice(0, 9)})`);
  if (!prov.criteriaSha256 || !prov.manifestSha256) reasons.push("snapshot lacks provenance hashes");
  return {
    status: !prov.criteriaSha256 || !prov.manifestSha256 ? "unknown" : reasons.length ? "stale" : "fresh",
    version: `${schema} · ${prov.repoInfo?.mmo?.version ?? "?"} MMO / ${prov.repoInfo?.netlistdraw?.version ?? "?"} NetlistDraw`,
    generatedAt: summary?.generatedAt,
    reasons,
    summaryVerdict: summary?.verdict ? `${summary.verdict.status ?? "?"} (P0 ${summary.verdict.p0Pass ? "pass" : "fail"}, P1 ${summary.verdict.p1Pass ? "pass" : "fail"})` : undefined,
    criteriaSha256: current.criteriaSha256,
    manifestSha256: current.manifestSha256,
  };
}

function loadQuickCache(): Map<string, QuickRow> {
  const cachePath = path.join(here, "results", "quick", "cache.json");
  const map = new Map<string, QuickRow>();
  if (!existsSync(cachePath)) return map;
  try {
    const rows = JSON.parse(readFileSync(cachePath, "utf8")) as QuickRow[];
    for (const row of Array.isArray(rows) ? rows : []) map.set(`${row.circuit}|${row.candidate}`, row);
  } catch { /* corrupt cache is ignored, not fatal */ }
  return map;
}

function saveQuickCache(rows: QuickRow[]): void {
  const dir = path.join(here, "results", "quick");
  mkdirSync(dir, { recursive: true });
  const map = loadQuickCache();
  for (const row of rows) map.set(`${row.circuit}|${row.candidate}`, row);
  writeFileSync(path.join(dir, "cache.json"), JSON.stringify([...map.values()], null, 2), "utf8");
}

function regressionRows(summary: any, cache: Map<string, QuickRow>): Array<{
  id: string;
  universe: string;
  legacy: any;
  v3: any;
  v4?: QuickRow;
}> {
  const rows: any[] = Array.isArray(summary?.circuits) ? summary.circuits : [];
  return rows
    .filter((c) => c && c.universe !== "demo")
    .map((c) => ({
      id: String(c.id),
      universe: String(c.universe ?? "?"),
      legacy: c.legacy,
      v3: c.v3,
      v4: cache.get(`${c.id}|v4`),
    }));
}

export function formatRegressionTable(
  rows: Array<{ id: string; universe: string; legacy: any; v3: any; v4?: QuickRow }>,
): string {
  const header = [
    pad("regression id", 34),
    pad("set", 4),
    pad("len v3/leg", 18, true),
    pad("xrs v3/leg", 12, true),
    pad("rows v3", 7, true),
    pad("v3 W x H", 10, true),
    pad("v3 lbl o/w", 10, true),
    pad("v3 ms", 8, true),
    "v4 cache",
  ].join(" ");
  const lines = [header];
  for (const r of rows) {
    const l = r.legacy ?? {};
    const v = r.v3 ?? {};
    const dims = v.width !== undefined && v.height !== undefined ? `${v.width}x${v.height}` : "N/A";
    const labels = v.labelOverlaps !== undefined || v.labelWireOverlaps !== undefined
      ? `${v.labelOverlaps ?? "N/A"}/${v.labelWireOverlaps ?? "N/A"}` : "N/A";
    const v4 = r.v4
      ? `${r.v4.crossings ?? "N/A"}xrs/${r.v4.length ?? "N/A"}len/${r.v4.wallMs ?? "N/A"}ms`
      : "N/A (not cached)";
    lines.push([
      pad(r.id, 34),
      pad(r.universe === "historical" ? "hist" : r.universe === "fixtures" ? "fix" : r.universe, 4),
      pad(`${v.length ?? "N/A"}/${l.length ?? "N/A"}`, 18, true),
      pad(`${v.crossings ?? "N/A"}/${l.crossings ?? "N/A"}`, 12, true),
      pad(v.rows ?? "N/A", 7, true),
      pad(dims, 10, true),
      pad(labels, 10, true),
      pad(v.wallMs ?? v.totalMs ?? "N/A", 8, true),
      v4,
    ].join(" "));
  }
  return lines.join("\n");
}

function usage(): string {
  return [
    "Usage: npm run benchmark:quick -- [options]",
    "",
    "  --circuit <id[,id]>        exact ID or unique prefix; default short smoke (3 demos)",
    "  --compare <v...>           legacy | v2 | v3 | v4 (default: v3 v4)",
    "  --candidate-trace <id>     show candidate order, forecast/actual cost, failures, selection",
    "  --regressions-only         read committed summary.json regressions without recomputing",
    "  --op off|balanced          OP off (default) or real WASM OP hints in balanced mode",
    "  --help                     this text",
    "",
    "Output: concise table on screen; JSON/SVG in benchmarks/placement-v3-static/results/quick/",
  ].join("\n");
}

async function runQuick(options: QuickOptions): Promise<void> {
  const { records } = loadUniverse();
  const ids = records.map((r) => r.id);
  const info = repoInfo();
  const current = {
    criteriaSha256: sha256Hex(readFileSync(criteriaPath)),
    manifestSha256: sha256Hex(readFileSync(manifestPath)),
    mmoSha: (info.mmo as any)?.sha ?? null,
    netlistdrawSha: (info.netlistdraw as any)?.sha ?? null,
  };
  if (options.regressionsOnly) {
    if (!existsSync(summaryPath)) fail(`Missing ${summaryPath}. Run npm run benchmark:v3:benchmark first.`);
    const summary = JSON.parse(readFileSync(summaryPath, "utf8").replace(/^\uFEFF/, ""));
    const fresh = snapshotFreshness(summary, current);
    const rows = regressionRows(summary, loadQuickCache());
    console.log(`regression snapshot: ${fresh.version}`);
    console.log(`generatedAt: ${fresh.generatedAt ?? "unknown"} · freshness: ${fresh.status.toUpperCase()}${fresh.reasons.length ? ` (${fresh.reasons.join("; ")})` : ""}`);
    if (fresh.summaryVerdict) console.log(`stored verdict: ${fresh.summaryVerdict} · source: ${path.relative(process.cwd(), summaryPath)}`);
    console.log(`regression circuits: ${rows.length} (historical + fixtures; demos excluded)`);
    console.log(formatRegressionTable(rows));
    return;
  }

  const requested = options.circuits.length
    ? options.circuits
    : options.traceCircuit ? [options.traceCircuit] : DEFAULT_SMOKE;
  const resolved = requested.map((q) => resolveCircuitId(q, ids));
  if (options.traceCircuit) {
    // The trace target may differ from --circuit only when both are supplied;
    // make sure it is resolved and included in the run.
    const traceId = resolveCircuitId(options.traceCircuit, ids);
    if (!resolved.includes(traceId)) resolved.unshift(traceId);
  }
  if (new Set(resolved).size !== resolved.length) {
    fail("Duplicate circuit ID after resolution");
  }
  const traceId = options.traceCircuit ? resolveCircuitId(options.traceCircuit, ids) : undefined;
  const traceCandidate: CompareId = options.compare.includes("v4") ? "v4" : options.compare[options.compare.length - 1];

  let bundles: Map<string, any> | null = null;
  if (options.op === "balanced") {
    const subset = records.filter((r) => resolved.includes(r.id));
    const op = await collectOpBundles(subset);
    bundles = op.bundles;
  }

  const outDir = path.join(here, "results", "quick");
  const svgDir = path.join(outDir, "svg");
  mkdirSync(svgDir, { recursive: true });
  const evidence: any = {
    schema: "placement-v3-quick/v1",
    generatedAt: new Date().toISOString(),
    repoInfo: info,
    compare: options.compare,
    op: options.op,
    circuits: {},
  };
  const allRows: QuickRow[] = [];
  console.log(`benchmark:quick · compare=${options.compare.join(",")} · op=${options.op} · circuits=${resolved.length}`);
  console.log(formatQuickTableHead());

  for (const circuitId of resolved) {
    const record = records.find((r) => r.id === circuitId) as UniverseRecord;
    const bundle = bundles?.get(circuitId);
    const opHintsAvailable = options.op === "balanced" && !!bundle?.hintsAvailable && !!bundle?.hints;
    // Legacy baseline scene is needed for electrical equivalence of all newer
    // candidates; run it once even when legacy is not in the compare list.
    const legacyOptions: any = { ...LEGACY_OPTIONS };
    const legacy = await runFull(record, "legacy", "legacy", legacyOptions);
    const legacyScene = legacy.scene;
    const circuitEvidence: any = {
      id: circuitId,
      universe: record.universe,
      title: record.title,
      op: bundle
        ? { status: bundle.status, hintsAvailable: bundle.hintsAvailable, reason: bundle.reason, mappedCount: bundle.mappedCount, totalCount: bundle.totalCount }
        : { status: "off" },
      runs: {},
    };
    if (options.compare.includes("legacy")) {
      const row = quickRowFrom(circuitId, "legacy", legacy.run, legacyScene, { opRequested: false, opHintsAvailable: false });
      allRows.push(row);
      circuitEvidence.runs.legacy = { row, run: legacy.run };
      console.log(formatQuickRowLine(row));
    }
    for (const candidate of options.compare) {
      if (candidate === "legacy") continue;
      const opts: any = { ...optionsFor(candidate) };
      if (opHintsAvailable) opts.electricalHints = { ...bundle.hints, influence: "balanced" };
      const modeId = candidate === "v2" ? "v2" : "v3";
      const result = await runFull(record, modeId, candidate, opts, legacyScene);
      const row = quickRowFrom(circuitId, candidate, result.run, result.scene, {
        opRequested: options.op === "balanced",
        opHintsAvailable,
      });
      allRows.push(row);
      circuitEvidence.runs[candidate] = { row, run: result.run, scene: result.scene ? {
        positions: result.scene.positions,
        orientations: (result.scene as any).orientations,
        diagnostics: result.scene.layout.diagnostics,
      } : undefined };
      console.log(formatQuickRowLine(row));
      if (result.scene) {
        try {
          const svg = renderSchematicSvg(result.scene, {
            ...RENDER_OPTIONS,
            title: `${record.title} — ${candidate}`,
          });
          writeFileSync(path.join(svgDir, `${circuitId}.${candidate}.svg`), svg, "utf8");
        } catch (error) {
          circuitEvidence.runs[candidate].svgError = error instanceof Error ? error.message : String(error);
        }
      }
      if (traceId === circuitId && candidate === traceCandidate) {
        console.log(formatTrace(row));
      }
    }
    evidence.circuits[circuitId] = circuitEvidence;
  }
  const evidencePath = path.join(outDir, "quick-evidence.json");
  writeFileSync(evidencePath, JSON.stringify(evidence, null, 2), "utf8");
  saveQuickCache(allRows);
  console.log(`\nevidence: ${path.relative(process.cwd(), evidencePath)} · svg dir: ${path.relative(process.cwd(), svgDir)}`);
}

function formatQuickTableHead(): string {
  return [
    pad("circuit", 28),
    pad("cand", 6),
    pad("state", 5),
    pad("rows", 4, true),
    pad("W x H", 10, true),
    pad("length", 7, true),
    pad("xrs", 4, true),
    pad("bend", 4, true),
    pad("lbl o/w", 7, true),
    pad("OP viol/appl", 18),
    pad("grp/exc", 7, true),
    pad("time", 9, true),
    "electrical",
  ].join(" ");
}

function formatQuickRowLine(row: QuickRow): string {
  return fmtRow(row);
}

export async function main(argv: string[]): Promise<void> {
  const options = parseQuickArgs(argv);
  if (options.help) {
    console.log(usage());
    return;
  }
  await runQuick(options);
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`[quick] error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
