/**
 * Gate E placement v3 benchmark runner.
 *
 * Full run:
 *   npx tsx benchmarks/placement-v3-static/benchmark.ts
 *   -> results/full-evidence.json, results/sweeps.json, results/triggers/*.svg (gitignored)
 *   -> summary.json (committed compact summary)
 *
 * Fast development subset:
 *   npx tsx benchmarks/placement-v3-static/benchmark.ts --no-sweep --skip-timing --skip-determinism --only=p19-dual-domain-ota-pair
 *   -> results/dev/dev-evidence.json, results/dev/dev-sweeps.json, results/dev/dev-summary.json
 *
 * Re-summarize after editing trigger-analysis.json / sweep-explanations.json:
 *   npx tsx benchmarks/placement-v3-static/benchmark.ts --finalize
 *
 * OP Off never depends on ngspice: if the OP runner is unavailable every
 * circuit is marked OP n/a and the OP Off main comparison still runs.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  LEGACY_OPTIONS,
  V2_OPTIONS,
  V3_OPTIONS,
  collectOpBundles,
  loadUniverse,
  runFull,
  sha256Hex,
  type OpBundle,
  type RawMainRecord,
} from "./benchLib";
import {
  collectBalancedFixed,
  collectDeterminism,
  collectTiming,
  collectTriggerEvidence,
  collectWide,
  type BalancedFixedRaw,
  type DeterminismRaw,
  type TimingRaw,
  type TriggerEntry,
  type WideEntry,
} from "./benchPhases";
import { collectSweeps, type SweepsRaw } from "./benchSweeps";
import { summarizeEvidence, type AnalysisNote, type RawEvidence } from "./benchSummary";
import { here, manifestPath, readJson, repoInfo, requireDependencies, summaryPath } from "./paths";

const criteriaPath = path.join(here, "criteria.json");
const triggerAnalysisPath = path.join(here, "trigger-analysis.json");
const sweepExplanationsPath = path.join(here, "sweep-explanations.json");

function parseArgs(argv: string[]) {
  const has = (name: string) => argv.some((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  const value = (name: string) => {
    const prefix = `--${name}=`;
    const hit = argv.find((a) => a.startsWith(prefix));
    return hit ? hit.slice(prefix.length) : undefined;
  };
  const onlyRaw = value("only");
  return {
    noSweep: has("no-sweep"),
    only: onlyRaw ? onlyRaw.split(",").map((s) => s.trim()).filter(Boolean) : undefined,
    skipTiming: has("skip-timing"),
    skipDeterminism: has("skip-determinism"),
    skipBalanced: has("skip-balanced"),
    skipWide: has("skip-wide"),
    skipTriggers: has("skip-triggers"),
    skipOp: has("skip-op"),
    finalize: has("finalize"),
  };
}

function log(message: string) {
  console.log(`[v3-bench] ${message}`);
}

function readAnalysisFile(file: string): Record<string, AnalysisNote> {
  if (!existsSync(file)) return {};
  try {
    const parsed = readJson<Record<string, AnalysisNote>>(file);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (error) {
    log(`warning: could not parse ${path.basename(file)}: ${error instanceof Error ? error.message : String(error)}`);
    return {};
  }
}

function readExplanations(file: string): Record<string, string> {
  if (!existsSync(file)) return {};
  try {
    const parsed = readJson<Record<string, unknown>>(file);
    const out: Record<string, string> = {};
    if (parsed && typeof parsed === "object") {
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value === "string") out[key] = value;
      }
    }
    return out;
  } catch (error) {
    log(`warning: could not parse ${path.basename(file)}: ${error instanceof Error ? error.message : String(error)}`);
    return {};
  }
}

function printVerdict(summary: any, summaryFile: string) {
  const verdict = summary.verdict ?? {};
  log(`summary written: ${summaryFile}`);
  for (const phase of ["p0", "p1"] as const) {
    const section = summary[phase] ?? {};
    const failed = (section.checks ?? []).filter((c: any) => !c.pass);
    log(`${phase.toUpperCase()}: ${section.pass ? "PASS" : "FAIL"} (${(section.checks ?? []).length - failed.length}/${(section.checks ?? []).length} checks)`);
    for (const c of failed) log(`  FAIL ${c.id}: ${c.detail ?? ""}`);
  }
  log(`verdict: ${verdict.status}${verdict.level ? ` (${verdict.level})` : ""} — ${verdict.recommendation ?? ""}`);
}

async function runBenchmark() {
  const flags = parseArgs(process.argv.slice(2));
  const dev = !!(flags.noSweep || flags.only?.length || flags.skipTiming || flags.skipDeterminism
    || flags.skipBalanced || flags.skipWide || flags.skipTriggers || flags.skipOp);
  const outDir = dev ? path.join(here, "results", "dev") : path.join(here, "results");
  const evidenceFile = path.join(outDir, dev ? "dev-evidence.json" : "full-evidence.json");
  const sweepsFile = path.join(outDir, dev ? "dev-sweeps.json" : "sweeps.json");
  const summaryFile = dev ? path.join(outDir, "dev-summary.json") : summaryPath;

  requireDependencies();
  const criteriaBytes = readFileSync(criteriaPath);
  const manifestBytes = readFileSync(manifestPath);
  const criteriaSha256 = sha256Hex(criteriaBytes);
  const manifestSha256 = sha256Hex(manifestBytes);
  const criteria = JSON.parse(criteriaBytes.toString("utf8").replace(/^\uFEFF/, ""));
  const manifestShaMatchesCriteria = criteria?.manifestSha256 === manifestSha256;
  if (!manifestShaMatchesCriteria) {
    throw new Error(
      `manifest.json SHA mismatch: criteria.json expects ${criteria?.manifestSha256}, actual ${manifestSha256}. `
      + "Run `npm run benchmark:v3:manifest` before benchmarking.",
    );
  }
  const { records: allRecords, manifest } = loadUniverse();
  let records = allRecords;
  if (flags.only?.length) {
    const missing = flags.only.filter((id) => !allRecords.some((r) => r.id === id));
    if (missing.length) throw new Error(`--only ids not found in universe: ${missing.join(", ")}`);
    const wanted = new Set(flags.only);
    records = allRecords.filter((r) => wanted.has(r.id));
  }
  mkdirSync(outDir, { recursive: true });
  log(`mode=${dev ? "dev" : "full"} records=${records.length}/${allRecords.length} out=${path.relative(here, outDir)}`);
  log(`criteria ${criteriaSha256.slice(0, 12)}… manifest ${manifestSha256.slice(0, 12)}… (match criteria)`);

  // ── Main comparison: legacy / v2 / v3 on the same inputs ────────────────
  const rawMain: Record<string, RawMainRecord> = {};
  let done = 0;
  for (const record of records) {
    const legacy = await runFull(record, "legacy", "Legacy", LEGACY_OPTIONS);
    const v2 = await runFull(record, "v2", "v2 Analog", V2_OPTIONS, legacy.scene);
    const v3 = await runFull(record, "v3", "v3 Analog", V3_OPTIONS, legacy.scene);
    rawMain[record.id] = {
      id: record.id,
      universe: record.universe,
      title: record.title,
      category: record.category,
      file: record.file,
      origin: record.origin,
      complexity: record.complexity,
      complexDemo: record.complexDemo,
      modes: { legacy: legacy.run, v2: v2.run, v3: v3.run },
      legacyGraphViolations: legacy.run.graphViolations,
    };
    done += 1;
    const fmt = (r: typeof legacy.run) => r.status === "ok" && r.metrics
      ? `len=${r.metrics.wireLengthTotal} w=${r.metrics.bboxWidth} rows=${r.metrics.rows} cross=${r.metrics.crossings}`
      : `ERROR ${r.error ?? r.status}`;
    log(`[${done}/${records.length}] ${record.id}: legacy ${fmt(legacy.run)} | v2 ${fmt(v2.run)} | v3 ${fmt(v3.run)}`);
  }

  // ── OP bundles (OP Off does not depend on ngspice) ──────────────────────
  let op: RawEvidence["op"];
  const bundles: Record<string, OpBundle> = {};
  if (flags.skipOp) {
    for (const record of records) {
      bundles[record.id] = {
        id: record.id, status: "n/a", reason: "OP skipped by --skip-op flag", hintsAvailable: false, hints: null,
      };
    }
    op = { runnerAvailable: false, runnerError: "skipped by --skip-op flag", bundles };
    log("OP bundles skipped by flag");
  } else {
    const started = Date.now();
    const collected = await collectOpBundles(records);
    for (const [id, bundle] of collected.bundles) bundles[id] = bundle;
    op = {
      runnerAvailable: collected.runnerAvailable,
      runnerError: collected.runnerError,
      bundles,
    };
    const okCount = Object.values(bundles).filter((b) => b.status === "ok" && b.hintsAvailable).length;
    log(`OP bundles: runner=${collected.runnerAvailable ? "available" : `unavailable${collected.runnerError ? ` (${collected.runnerError})` : ""}`}, usable=${okCount}/${records.length}, ${((Date.now() - started) / 1000).toFixed(1)}s`);
  }
  const bundleMap = new Map<string, OpBundle>(Object.entries(bundles));

  // ── Timing ──────────────────────────────────────────────────────────────
  let timing: TimingRaw;
  if (!flags.skipTiming && !flags.only?.length) {
    const started = Date.now();
    timing = await collectTiming(records, criteria, log);
    log(`timing done in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  } else {
    timing = {
      ran: false,
      reason: flags.skipTiming ? "skipped by --skip-timing" : "skipped for --only subset run",
      warmupRuns: 0,
      repeats: 0,
      renderRepeats: 0,
      fixedIds: criteria?.sets?.largeAnalogFixed?.ids ?? [],
      circuits: [],
    };
  }

  // ── Determinism (main, second in-process, fresh process) ────────────────
  let determinism: DeterminismRaw;
  if (!flags.skipDeterminism) {
    determinism = await collectDeterminism(records, rawMain, outDir, log);
  } else {
    determinism = {
      ran: false,
      error: "skipped by --skip-determinism",
      total: 0,
      circuits: [],
      mismatches: [],
      pass: false,
    };
  }

  // ── Balanced OP fixed set ───────────────────────────────────────────────
  let balanced: BalancedFixedRaw;
  if (!flags.skipBalanced) {
    const started = Date.now();
    balanced = await collectBalancedFixed({
      records,
      bundles: bundleMap,
      criteria,
      runnerAvailable: op.runnerAvailable,
      runnerError: op.runnerError,
      log,
    });
    log(`balanced fixed done in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  } else {
    balanced = {
      ran: false,
      runnerAvailable: op.runnerAvailable,
      runnerError: op.runnerError ?? "skipped by --skip-balanced",
      fixedIds: criteria?.sets?.balancedOpFixed?.ids ?? [],
      circuits: {},
    };
  }

  // ── Wide branch floors ──────────────────────────────────────────────────
  let wide: { entries: WideEntry[]; allPassed: boolean };
  if (!flags.skipWide) {
    wide = await collectWide(records, rawMain, log);
  } else {
    wide = { entries: [], allPassed: false };
    log("wide skipped by flag");
  }

  // ── Trigger evidence (SVG legacy/v2/v3 per trigger) ─────────────────────
  let triggers: TriggerEntry[] | undefined;
  if (!flags.skipTriggers) {
    triggers = await collectTriggerEvidence({ records, rawMain, criteria, resultsDir: outDir, log });
    log(`triggers detected: ${triggers.length}`);
  } else {
    log("triggers skipped by flag");
  }

  // ── Row-limit sweeps ────────────────────────────────────────────────────
  let sweeps: SweepsRaw | undefined;
  if (!flags.noSweep) {
    const started = Date.now();
    sweeps = await collectSweeps({ records, rawMain, bundles: bundleMap, criteria, log });
    log(`sweeps done in ${((Date.now() - started) / 1000).toFixed(1)}s (transitions=${sweeps.transitions.length})`);
  }

  const evidence: RawEvidence = {
    schema: "placement-v3-benchmark-evidence/v1",
    flags: { ...flags, dev },
    meta: {
      repoInfo: repoInfo(),
      criteriaSha256,
      manifestSha256,
      manifestShaMatchesCriteria,
      criteria,
      manifest: { schema: manifest.schema, count: manifest.count, examples: manifest.examples },
      records: records.map((r) => ({
        id: r.id,
        universe: r.universe,
        title: r.title,
        category: r.category,
        file: r.file,
        origin: r.origin,
        complexity: r.complexity,
        complexDemo: r.complexDemo,
      })),
    },
    main: rawMain,
    op,
    timing,
    determinism,
    balanced,
    wide,
    triggers,
  };

  // Heavy evidence stays in gitignored results/; sweeps are split into their own file.
  writeFileSync(evidenceFile, JSON.stringify({ ...evidence, sweeps: undefined }, null, 2), "utf8");
  if (sweeps) writeFileSync(sweepsFile, JSON.stringify(sweeps, null, 2), "utf8");
  log(`evidence written: ${path.relative(here, evidenceFile)}${sweeps ? ` + ${path.relative(here, sweepsFile)}` : ""}`);

  const triggerAnalysis = readAnalysisFile(triggerAnalysisPath);
  const sweepExplanations = readExplanations(sweepExplanationsPath);
  const summary = summarizeEvidence({ ...evidence, sweeps, triggerAnalysis, sweepExplanations });
  mkdirSync(path.dirname(summaryFile), { recursive: true });
  writeFileSync(summaryFile, JSON.stringify(summary, null, 2), "utf8");
  printVerdict(summary, path.relative(here, summaryFile));
}

function finalize() {
  const evidenceFile = path.join(here, "results", "full-evidence.json");
  const sweepsFile = path.join(here, "results", "sweeps.json");
  if (!existsSync(evidenceFile)) {
    throw new Error(`Missing ${path.relative(here, evidenceFile)}. Run the full benchmark first.`);
  }
  const criteriaBytes = readFileSync(criteriaPath);
  const manifestBytes = readFileSync(manifestPath);
  const criteriaSha256 = sha256Hex(criteriaBytes);
  const manifestSha256 = sha256Hex(manifestBytes);
  const evidence = readJson<RawEvidence>(evidenceFile);
  if (evidence.meta?.criteriaSha256 !== criteriaSha256) {
    throw new Error("criteria.json changed since the full evidence was generated; rerun the full benchmark.");
  }
  if (evidence.meta?.manifestSha256 !== manifestSha256) {
    throw new Error("manifest.json changed since the full evidence was generated; rerun the full benchmark.");
  }
  evidence.meta.manifestShaMatchesCriteria = evidence.meta.criteria?.manifestSha256 === manifestSha256;
  // The measurements were produced from the working tree; refresh provenance
  // to the local commit being handed off (paths are stripped on summary write).
  evidence.meta.repoInfo = repoInfo();
  const sweeps = existsSync(sweepsFile) ? readJson<SweepsRaw>(sweepsFile) : undefined;
  const triggerAnalysis = readAnalysisFile(triggerAnalysisPath);
  const sweepExplanations = readExplanations(sweepExplanationsPath);
  const summary = summarizeEvidence({ ...evidence, sweeps, triggerAnalysis, sweepExplanations });
  writeFileSync(summaryPath, JSON.stringify(summary, null, 2), "utf8");
  printVerdict(summary, path.relative(here, summaryPath));
}

const cliFlags = parseArgs(process.argv.slice(2));
if (cliFlags.finalize) {
  finalize();
} else {
  runBenchmark().catch((error) => {
    console.error(`[v3-bench] fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
