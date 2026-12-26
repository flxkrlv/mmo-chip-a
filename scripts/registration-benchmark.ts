/**
 * registration-benchmark.ts — Gate 6 accuracy + performance tooling.
 *
 * Computes:
 *   1. Practical accuracy table: every registration model fit from synthetic
 *      IC landmarks, evaluated against the independent analytic ground-truth
 *      displacement field over the interior of the frame.
 *   2. Performance benchmarks: model fit time, forward/inverse evaluation
 *      throughput and shared inverse-mapping renderer throughput.
 *
 * Usage:
 *   npx tsx scripts/registration-benchmark.ts
 *   npx tsx scripts/registration-benchmark.ts --json
 */
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createSyntheticFixture,
  SYNTHETIC_SCENARIOS,
  type SyntheticFixture
} from "shared/registrationFixtures";
import {
  applyRegistrationModel,
  defaultModelSpec,
  fitRegistrationModel,
  invertRegistrationModel,
  REGISTRATION_MODEL_KINDS,
  renderInverseMappedBand,
  type RegistrationModel,
  type RegistrationModelKind
} from "shared/registration";

const argv = process.argv.slice(2);
const jsonMode = argv.includes("--json");
const outIndex = argv.indexOf("--out");
const outFile =
  outIndex >= 0 && argv[outIndex + 1]
    ? path.resolve(argv[outIndex + 1])
    : argv.find((arg) => arg.startsWith("--out="))
      ? path.resolve(argv.find((arg) => arg.startsWith("--out="))!.slice("--out=".length))
      : null;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}

interface FieldAccuracy {
  samples: number;
  rmse: number;
  mean: number;
  median: number;
  max: number;
  p95: number;
}

function evaluateField(
  model: RegistrationModel,
  fixture: SyntheticFixture
): FieldAccuracy {
  const errors: number[] = [];
  const x0 = 40;
  const x1 = fixture.width - 40;
  const y0 = 36;
  const y1 = fixture.height - 36;
  for (let y = y0; y <= y1; y += 8) {
    for (let x = x0; x <= x1; x += 8) {
      const move = { x, y };
      const truth = fixture.truth.forward(move);
      const predicted = applyRegistrationModel(model, move);
      errors.push(Math.hypot(predicted.x - truth.x, predicted.y - truth.y));
    }
  }
  let sum = 0;
  let sumSq = 0;
  let max = 0;
  for (const error of errors) {
    sum += error;
    sumSq += error * error;
    if (error > max) max = error;
  }
  const sorted = [...errors].sort((a, b) => a - b);
  return {
    samples: errors.length,
    rmse: Math.sqrt(sumSq / errors.length),
    mean: sum / errors.length,
    median: percentile(sorted, 0.5),
    max,
    p95: percentile(sorted, 0.95)
  };
}

function landmarkRms(
  model: RegistrationModel,
  points: SyntheticFixture["points"]
): number {
  if (points.length === 0) return 0;
  let sumSq = 0;
  for (const point of points) {
    const mapped = applyRegistrationModel(model, point.move);
    sumSq += (mapped.x - point.ref.x) ** 2 + (mapped.y - point.ref.y) ** 2;
  }
  return Math.sqrt(sumSq / points.length);
}

function repeatCount(kind: RegistrationModelKind): number {
  return kind === "tps" || kind === "piecewiseAffine" ? 25 : 80;
}

interface FitRow {
  scenario: string;
  kind: RegistrationModelKind;
  ok: boolean;
  error?: string;
  field?: FieldAccuracy;
  fitRms: number;
  checkRms: number;
  fitMs: number;
}

function computeAccuracy(fixtures: SyntheticFixture[]): FitRow[] {
  const rows: FitRow[] = [];
  for (const fixture of fixtures) {
    for (const kind of REGISTRATION_MODEL_KINDS) {
      const spec = defaultModelSpec(kind);
      // Warm up once, then time repeated fits.
      const warm = fitRegistrationModel(spec, fixture.points);
      if (!warm.ok) {
        rows.push({
          scenario: fixture.scenario,
          kind,
          ok: false,
          error: warm.error,
          fitRms: Number.NaN,
          checkRms: Number.NaN,
          fitMs: Number.NaN
        });
        continue;
      }
      const repeats = repeatCount(kind);
      const start = performance.now();
      let model = warm.model;
      for (let i = 1; i < repeats; i++) {
        const fitted = fitRegistrationModel(spec, fixture.points);
        if (fitted.ok) model = fitted.model;
      }
      const elapsed = performance.now() - start;
      rows.push({
        scenario: fixture.scenario,
        kind,
        ok: true,
        field: evaluateField(model, fixture),
        fitRms: landmarkRms(model, fixture.fitPoints),
        checkRms: landmarkRms(model, fixture.checkPoints),
        fitMs: elapsed / repeats
      });
    }
  }
  return rows;
}

interface ThroughputRow {
  kind: RegistrationModelKind;
  applyUsPerPoint: number;
  invertUsPerPoint: number;
  applyMPointsPerSec: number;
  invertMPointsPerSec: number;
}

function measureThroughput(
  fixture: SyntheticFixture
): ThroughputRow[] {
  const points: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < 1000; i++) {
    // Deterministic Halton-like low-discrepancy sampling in the interior.
    const fx = ((i * 0.6180339887498949) % 1 + 1) % 1;
    const fy = ((i * 0.7548776662466927) % 1 + 1) % 1;
    points.push({ x: 8 + fx * (fixture.width - 16), y: 8 + fy * (fixture.height - 16) });
  }
  const rows: ThroughputRow[] = [];
  for (const kind of REGISTRATION_MODEL_KINDS) {
    const fitted = fitRegistrationModel(defaultModelSpec(kind), fixture.points);
    if (!fitted.ok) continue;
    const model = fitted.model;
    const applyReps = kind === "tps" || kind === "piecewiseAffine" ? 5 : 20;
    const invertReps = kind === "tps" || kind === "piecewiseAffine" ? 3 : 10;
    // Warm up.
    for (let i = 0; i < Math.min(points.length, 50); i++) {
      applyRegistrationModel(model, points[i]);
      invertRegistrationModel(model, points[i]);
    }
    let sink = 0;
    const applyStart = performance.now();
    for (let r = 0; r < applyReps; r++) {
      for (const p of points) {
        const q = applyRegistrationModel(model, p);
        sink += q.x;
      }
    }
    const applyMs = performance.now() - applyStart;
    const invertStart = performance.now();
    for (let r = 0; r < invertReps; r++) {
      for (const p of points) {
        const q = invertRegistrationModel(model, p);
        sink += q ? q.x : 0;
      }
    }
    const invertMs = performance.now() - invertStart;
    if (!Number.isFinite(sink)) throw new Error("non-finite benchmark sink");
    const applyCalls = points.length * applyReps;
    const invertCalls = points.length * invertReps;
    rows.push({
      kind,
      applyUsPerPoint: (applyMs * 1000) / applyCalls,
      invertUsPerPoint: (invertMs * 1000) / invertCalls,
      applyMPointsPerSec: applyCalls / applyMs / 1000,
      invertMPointsPerSec: invertCalls / invertMs / 1000
    });
  }
  return rows;
}

interface RenderRow {
  scenario: string;
  kind: RegistrationModelKind;
  width: number;
  height: number;
  interpolation: "nearest" | "bilinear" | "bicubic";
  ms: number;
  mpixelsPerSec: number;
  written: number;
}

function measureRender(
  fixture: SyntheticFixture,
  kind: RegistrationModelKind,
  interpolation: "nearest" | "bilinear" | "bicubic",
  repeats: number
): RenderRow | null {
  const fitted = fitRegistrationModel(defaultModelSpec(kind), fixture.points);
  if (!fitted.ok) return null;
  const model = fitted.model;
  const { width, height } = fixture;
  const output = { width, height, data: new Uint8Array(width * height * 4) };
  // Warm up (also populates any JIT paths).
  output.data.fill(0);
  renderInverseMappedBand(fixture.moving, output, model, { interpolation });
  let written = 0;
  const start = performance.now();
  for (let r = 0; r < repeats; r++) {
    output.data.fill(0);
    written = renderInverseMappedBand(fixture.moving, output, model, { interpolation }).written;
  }
  const ms = (performance.now() - start) / repeats;
  return {
    scenario: fixture.scenario,
    kind,
    width,
    height,
    interpolation,
    ms,
    mpixelsPerSec: width * height / ms / 1000,
    written
  };
}

function formatNumber(value: number, digits = 3): string {
  if (!Number.isFinite(value)) return "n/a";
  return value.toFixed(digits);
}

function buildMarkdown(
  rows: FitRow[],
  throughput: ThroughputRow[],
  renders: RenderRow[]
): string {
  const lines: string[] = [];
  lines.push("# Advanced Image Registration — Synthetic Accuracy & Benchmarks");
  lines.push("");
  lines.push(`- Generated: ${new Date().toISOString()}`);
  lines.push(`- Node: ${process.version}`);
  lines.push(`- Platform: ${process.platform} ${os.arch()}`);
  lines.push(`- CPU: ${os.cpus()[0]?.model ?? "unknown"}`);
  lines.push("- Ground truth: deterministic analytic fields in `shared/src/registrationFixtures.ts`");
  lines.push("- Fixtures: 320×240 IC-like synthetic micrographs, 24 fit + 6 check landmarks");
  lines.push("- Field error: 682 interior moving-space samples at 8 px spacing vs analytic truth");
  lines.push("");
  lines.push("## Accuracy against independent ground truth");
  lines.push("");
  lines.push("| Scenario | Model | Field RMSE (px) | Field P95 (px) | Field max (px) | Fit RMS (px) | Check RMS (px) | Fit ms |");
  lines.push("| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const row of rows) {
    if (!row.ok || !row.field) {
      lines.push(
        `| ${row.scenario} | ${row.kind} | — | — | — | — | — | failed: ${row.error ?? "error"} |`
      );
      continue;
    }
    lines.push(
      `| ${row.scenario} | ${row.kind} | ${formatNumber(row.field.rmse)} | ${formatNumber(
        row.field.p95
      )} | ${formatNumber(row.field.max)} | ${formatNumber(row.fitRms)} | ${formatNumber(
        row.checkRms
      )} | ${formatNumber(row.fitMs, 3)} |`
    );
  }
  lines.push("");
  lines.push("## Model evaluation throughput");
  lines.push("");
  lines.push("Measured on the nonlinear fixture (24 fit landmarks), 1000 sample points.");
  lines.push("");
  lines.push("| Model | Forward µs/pt | Inverse µs/pt | Forward Mpt/s | Inverse Mpt/s |");
  lines.push("| --- | ---: | ---: | ---: | ---: |");
  for (const row of throughput) {
    lines.push(
      `| ${row.kind} | ${formatNumber(row.applyUsPerPoint, 3)} | ${formatNumber(
        row.invertUsPerPoint,
        3
      )} | ${formatNumber(row.applyMPointsPerSec, 2)} | ${formatNumber(
        row.invertMPointsPerSec,
        2
      )} |`
    );
  }
  lines.push("");
  lines.push("## Inverse-mapped renderer throughput");
  lines.push("");
  lines.push("`renderInverseMappedBand` writes the full moving image into the reference frame.");
  lines.push("");
  lines.push("| Fixture | Model | Interpolation | Size | ms/frame | MP/s | Written px |");
  lines.push("| --- | --- | --- | --- | ---: | ---: | ---: |");
  for (const row of renders) {
    lines.push(
      `| ${row.scenario} | ${row.kind} | ${row.interpolation} | ${row.width}×${row.height} | ${formatNumber(
        row.ms,
        2
      )} | ${formatNumber(row.mpixelsPerSec, 2)} | ${row.written} |`
    );
  }
  lines.push("");
  return lines.join("\n");
}

function main(): void {
  const fixtures = SYNTHETIC_SCENARIOS.map((scenario) => createSyntheticFixture(scenario));
  const rows = computeAccuracy(fixtures);
  const throughput = measureThroughput(fixtures[fixtures.length - 1]);

  const renders: RenderRow[] = [];
  const affineFixture = fixtures.find((f) => f.scenario === "affine")!;
  const homographyFixture = fixtures.find((f) => f.scenario === "homography")!;
  const nonlinearFixture = fixtures.find((f) => f.scenario === "nonlinear")!;
  for (const [fixture, kind] of [
    [affineFixture, "affine"],
    [homographyFixture, "homography"],
    [nonlinearFixture, "tps"]
  ] as Array<[SyntheticFixture, RegistrationModelKind]>) {
    for (const interpolation of ["nearest", "bilinear", "bicubic"] as const) {
      const row = measureRender(fixture, kind, interpolation, 3);
      if (row) renders.push(row);
    }
  }
  // Larger 640x480 affine fixture (full-res export path throughput).
  const largeFixture = createSyntheticFixture("affine", { width: 640, height: 480 });
  const largeRow = measureRender(largeFixture, "affine", "bilinear", 2);
  if (largeRow) renders.push(largeRow);

  if (jsonMode) {
    const output = JSON.stringify(
      {
        accuracy: rows,
        throughput,
        renders,
        environment: {
          node: process.version,
          platform: process.platform,
          arch: os.arch(),
          cpu: os.cpus()[0]?.model ?? "unknown"
        }
      },
      null,
      2
    );
    if (outFile) {
      mkdirSync(path.dirname(outFile), { recursive: true });
      writeFileSync(outFile, output + "\n", "utf8");
      console.log(`Wrote ${outFile}`);
    } else {
      console.log(output);
    }
    return;
  }
  const markdown = buildMarkdown(rows, throughput, renders);
  if (outFile) {
    mkdirSync(path.dirname(outFile), { recursive: true });
    writeFileSync(outFile, markdown + "\n", "utf8");
    console.log(`Wrote ${outFile}`);
  } else {
    console.log(markdown);
  }
}

main();
