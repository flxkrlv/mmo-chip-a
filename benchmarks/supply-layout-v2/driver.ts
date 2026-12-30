/**
 * Shared helpers for the Gate 6 benchmark runner and fresh-process worker.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildScene,
  layoutCircuit,
  loadCircuit,
  type CircuitModel,
  type ElectricalLayoutHints,
  type ElectricalInfluence,
  type LayoutOptions,
  type LayoutShape,
  type RowLimitMode,
  type SchematicScene,
} from "netlistdraw";
import {
  FIXTURE_EXPECTATION_EXTRAS,
  OLD_EXPECTATIONS,
  type CircuitExpectation,
} from "./expectations";
import { geometryFingerprint } from "./independent";

export const here = path.dirname(fileURLToPath(import.meta.url));
export const suiteRoot = path.resolve(here, "..");
export const opBenchmarkDir = path.join(suiteRoot, "op-guided-layout");

export interface CircuitRecord {
  id: string;
  suite: "historical" | "fixtures";
  title: string;
  category: string;
  description: string;
  file: string;
  netlistPath: string;
  netlistText: string;
  circuit: CircuitModel;
  expectation: CircuitExpectation;
  holdout: boolean;
  manifestExpected?: unknown;
}

export type OpLabel = "off" | "low" | "balanced" | "high";
export type RailsLabel = "auto" | "continuous" | "distributed";

export interface V2ModeSpec {
  shape: LayoutShape;
  rails: RailsLabel;
  op: OpLabel;
  /** undefined = no active limit ("none") */
  limit?: number;
  rowMode?: RowLimitMode;
}

export function v2ModeId(spec: V2ModeSpec): string {
  return [
    "v2",
    spec.shape,
    spec.rails,
    spec.op,
    spec.limit === undefined ? "none" : `limit${spec.limit}`,
    spec.limit === undefined ? "none" : (spec.rowMode ?? "soft"),
  ].join(":");
}

export function v2Options(
  spec: V2ModeSpec,
  hints: ElectricalLayoutHints | null | undefined,
): LayoutOptions {
  const options: LayoutOptions = {
    engine: "semantic",
    layoutShape: spec.shape,
  };
  if (spec.rails !== "auto") options.rails = spec.rails;
  if (spec.op !== "off" && hints) {
    options.electricalHints = { ...hints, influence: spec.op as ElectricalInfluence };
  }
  if (spec.limit !== undefined) {
    options.verticalPlacement = {
      maxRows: spec.limit,
      mode: spec.rowMode ?? "soft",
    };
  }
  return options;
}

export function sanitizedV2Options(spec: V2ModeSpec) {
  return {
    engine: "semantic",
    layoutShape: spec.shape,
    rails: spec.rails === "auto" ? undefined : spec.rails,
    influence: spec.op === "off" ? undefined : spec.op,
    maxRows: spec.limit,
    rowMode: spec.limit !== undefined ? (spec.rowMode ?? "soft") : undefined,
  };
}

export function loadCircuitRecords(): CircuitRecord[] {
  const records: CircuitRecord[] = [];
  const oldDir = path.join(opBenchmarkDir, "circuits");
  const oldManifest = JSON.parse(
    readFileSync(path.join(opBenchmarkDir, "manifest.json"), "utf8"),
  ) as { circuits: Array<Record<string, any>> };
  for (const entry of oldManifest.circuits) {
    const file = path.join(oldDir, path.basename(entry.file));
    const netlistText = readFileSync(file, "utf8");
    records.push({
      id: entry.id,
      suite: "historical",
      title: entry.title,
      category: entry.category,
      description: entry.description,
      file: `benchmarks/op-guided-layout/circuits/${path.basename(entry.file)}`,
      netlistPath: file,
      netlistText,
      circuit: loadCircuit(netlistText),
      expectation: OLD_EXPECTATIONS[entry.id] ?? {},
      holdout: false,
      manifestExpected: entry.expected,
    });
  }
  const fixturesDir = path.join(here, "fixtures");
  const fixtures = JSON.parse(
    readFileSync(path.join(here, "fixtures.json"), "utf8"),
  ) as {
    holdout?: string[];
    circuits: Array<Record<string, any>>;
  };
  const holdoutSet = new Set(fixtures.holdout ?? []);
  for (const entry of fixtures.circuits) {
    const file = path.join(fixturesDir, path.basename(entry.file));
    const netlistText = readFileSync(file, "utf8");
    const extra = FIXTURE_EXPECTATION_EXTRAS[entry.id] ?? {};
    const expectation = { ...(entry.expected ?? {}), ...extra } as CircuitExpectation;
    records.push({
      id: entry.id,
      suite: "fixtures",
      title: entry.title,
      category: entry.category,
      description: entry.description,
      file: `benchmarks/supply-layout-v2/fixtures/${path.basename(entry.file)}`,
      netlistPath: file,
      netlistText,
      circuit: loadCircuit(netlistText),
      expectation,
      holdout: holdoutSet.has(entry.id),
      manifestExpected: entry.expected,
    });
  }
  return records;
}

export async function runV2Layout(
  circuit: CircuitModel,
  spec: V2ModeSpec,
  hints?: ElectricalLayoutHints | null,
): Promise<{
  scene: SchematicScene;
  fingerprint: string;
  wallMs: number;
  options: LayoutOptions;
}> {
  const options = v2Options(spec, hints);
  const startedAt = performance.now();
  const layout = await layoutCircuit(circuit, options);
  const scene = buildScene(circuit, layout);
  const wallMs = performance.now() - startedAt;
  return {
    scene,
    fingerprint: geometryFingerprint(scene),
    wallMs,
    options,
  };
}

export function loadFixtureNetlist(name: string): string {
  return readFileSync(path.join(here, "fixtures", name), "utf8");
}
