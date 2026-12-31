/**
 * Shared helpers and types for the Gate E placement v3 benchmark.
 * Kept separate from benchmark.ts so the runner, phases and summary builder
 * stay small and independently testable.
 */
import { createHash } from "node:crypto";
import { readDemoBytes } from "./demoBytes.mjs";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  DEMO_EXAMPLES,
  buildScene,
  layoutCircuit,
  loadCircuit,
  measureRowsFromScene,
  pinForTerminal,
  transformPin,
  type CircuitModel,
  type ElectricalLayoutHints,
  type LayoutOptions,
  type SchematicScene,
} from "netlistdraw";
import {
  computeBenchmarkMetrics,
  countLabelOverlaps,
  countLabelWireOverlaps,
  electricalEquivalenceViolations,
} from "../../frontend/src/lib/simulation/operatingPoint/layoutBenchmark";
import { loadCircuitRecords, type CircuitRecord } from "../supply-layout-v2/driver";
import type { CircuitExpectation } from "../supply-layout-v2/expectations";
import {
  geometryFingerprint,
  graphSceneCheck,
  railCheck,
  structuralCheck,
  wireBreakdown,
} from "../supply-layout-v2/independent";
import { manifestPath, netlistdrawRoot, readJson, requireDependencies } from "./paths";
import type { ModeMetrics } from "./types";

export type Universe = "demo" | "historical" | "fixtures";

export interface ManifestEntry {
  id: string;
  displayName: string;
  order: number;
  source: string;
  inline: boolean;
  sha256: string;
  bytes: number;
  format: string;
  top: string;
  subckt: string;
  hierarchy: { mode: string; blocks: number; blockModules: string[]; flattened: boolean };
  components: number;
  devices: number;
  nets: number;
  ports: number;
  provenance: string;
  license: string;
}

export interface UniverseRecord {
  id: string;
  universe: Universe;
  title: string;
  category: string;
  file: string;
  netlistText: string;
  circuit: CircuitModel;
  expectation: CircuitExpectation;
  format: string;
  origin?: "builtin-inline" | "repository-example" | "amschem-spectre";
  complexity?: "small" | "medium" | "large";
  complexDemo?: boolean;
  manifestEntry?: ManifestEntry;
}

export interface CompactDiag {
  backend?: string;
  placementVersion?: string;
  layoutShape?: string;
  requestedRows?: number;
  actualRows?: number;
  measuredSceneRows?: number;
  rowLimitMode?: string;
  rowLimitSatisfied?: boolean;
  rowLimitApplied?: boolean;
  rowViolations?: number;
  strictFailure?: boolean;
  strictFailureKind?: string;
  strictFailureReason?: string;
  fallbackReason?: string;
  influence?: string;
  operatingPoint?: string;
  mappedNets?: number;
  totalNets?: number;
  naturalHeight?: number;
  baselineRows?: number;
  selectedHeight?: number;
  logicalRows?: number;
  targetRowsSearched?: number[];
  distinctGeometries?: number;
  searchedAboveNatural?: boolean;
  refinement?: Record<string, unknown>;
  softGuard?: unknown[];
  candidateCount?: number;
  routedFinalists?: number;
  dominanceFiltered?: number;
  selectedCandidate?: string;
  railModeEffective?: Record<string, string>;
  railReasons?: Record<string, string>;
  semanticGroups?: number;
  semanticGroupsPreserved?: number;
  timings?: { analysisMs?: number; candidatesMs?: number; routingMs?: number; totalMs?: number };
  placementMs?: number;
  routingMs?: number;
  warnings: string[];
}

export interface RawModeResult {
  id: string;
  label: string;
  options: LayoutOptions;
  status: "ok" | "error";
  error?: string;
  backend?: string;
  placementVersion?: string;
  fallbackReason?: string;
  metrics?: ModeMetrics;
  fingerprint?: string;
  graphPass: boolean;
  graphViolations: string[];
  electricalEquivalenceViolations: string[];
  concreteViolations: string[];
  newConcreteViolations: string[];
  railPass?: boolean;
  railViolations?: string[];
  structuralPass?: boolean;
  structuralViolations?: string[];
  diag: CompactDiag;
  wallMs: number;
}

export interface RawMainRecord {
  id: string;
  universe: Universe;
  title: string;
  category: string;
  file: string;
  origin?: string;
  complexity?: string;
  complexDemo?: boolean;
  modes: Record<"legacy" | "v2" | "v3", RawModeResult>;
  legacyGraphViolations: string[];
}

export interface OpBundle {
  id: string;
  status: "ok" | "n/a" | "error";
  reason?: string;
  opStatus?: string;
  deckValid?: boolean;
  mappedCount?: number;
  totalCount?: number;
  hintsAvailable: boolean;
  hints?: ElectricalLayoutHints | null;
  referenceVoltage?: number;
  supplyVoltage?: number;
}

export interface LimitedRun {
  target: number;
  mode: "soft" | "strict";
  op: "off" | "balanced";
  status: "ok" | "strict-failed" | "error";
  error?: string;
  actualRows?: number;
  measuredSceneRows?: number;
  fingerprint?: string;
  backend?: string;
  placementVersion?: string;
  fallbackReason?: string;
  strictFailure?: boolean;
  strictFailureKind?: string;
  strictFailureReason?: string;
  rowLimitSatisfied?: boolean;
  warnings: string[];
  softGuardRejections: Array<{ candidateId?: string; reason?: string }>;
  softGuardAccepted?: number;
  refinement?: Record<string, unknown>;
  selectedCandidate?: string;
  candidateCount?: number;
  routedFinalists?: number;
  dominanceFiltered?: number;
  searchedAboveNatural?: boolean;
  targetRowsSearched?: number[];
  distinctGeometries?: number;
  logicalRows?: number;
  naturalHeight?: number;
  baselineRows?: number;
  selectedHeight?: number;
  graphPass: boolean;
  newViolations: string[];
  influence?: string;
  wallMs: number;
}

export const LEGACY_OPTIONS: LayoutOptions = { engine: "semantic", rails: "continuous" };
export const V2_OPTIONS: LayoutOptions = {
  engine: "semantic",
  layoutShape: "analog",
  placementVersion: "v2",
  rails: "continuous",
};
export const V3_OPTIONS: LayoutOptions = {
  engine: "semantic",
  layoutShape: "analog",
  placementVersion: "v3",
  rails: "continuous",
};
export const WIDE_V3_OPTIONS: LayoutOptions = {
  engine: "semantic",
  layoutShape: "wide",
  placementVersion: "v3",
  rails: "continuous",
};
export const RENDER_OPTIONS = { theme: "light" as const, padding: 24, labelFontSize: 10, valueFontSize: 9 };

export const round1 = (v: number) => Math.round(v * 10) / 10;
export const round2 = (v: number) => Math.round(v * 100) / 100;
export const cleanNumber = (v: number) => Number.isFinite(v) ? v : String(v);
export const naturalCompare = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
export const sha256Hex = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function formatClock(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

export function loadUniverse(): { records: UniverseRecord[]; manifest: { schema: string; count: number; examples: ManifestEntry[] } } {
  requireDependencies();
  const manifest = readJson<{ schema: string; count: number; examples: ManifestEntry[] }>(manifestPath);
  const ndRoot = netlistdrawRoot();
  if (DEMO_EXAMPLES.length !== manifest.examples.length) {
    throw new Error(`Demo registry has ${DEMO_EXAMPLES.length} entries but manifest.json has ${manifest.examples.length}. Run npm run benchmark:v3:manifest.`);
  }
  const records: UniverseRecord[] = [];
  for (const entry of manifest.examples) {
    const demo = DEMO_EXAMPLES.find((d) => d.id === entry.id);
    if (!demo) throw new Error(`Manifest demo ${entry.id} is missing from shared demo registry.`);
    if (demo.displayName !== entry.displayName || demo.order !== entry.order) {
      throw new Error(`Manifest metadata mismatch for ${entry.id}; run npm run benchmark:v3:manifest.`);
    }
    let bytes: Buffer;
    if (demo.inlineSource !== undefined) bytes = Buffer.from(demo.inlineSource, "utf8");
    else {
      const file = path.join(ndRoot, demo.source);
      if (!existsSync(file)) throw new Error(`Demo source missing: ${file}`);
      bytes = readDemoBytes(file, demo.id);
    }
    const sha = sha256Hex(bytes);
    if (sha !== entry.sha256) throw new Error(`Input bytes changed for ${entry.id}: expected ${entry.sha256}, got ${sha}`);
    const text = bytes.toString("utf8");
    const circuit = loadCircuit(text);
    const complexity: "small" | "medium" | "large" = entry.components <= 8 ? "small" : entry.components <= 17 ? "medium" : "large";
    records.push({
      id: entry.id,
      universe: "demo",
      title: entry.displayName,
      category: entry.format === "spectre" ? "AMSchem Spectre demo" : demo.origin === "builtin" ? "Built-in SPICE demo" : "SPICE demo",
      file: demo.inlineSource !== undefined ? entry.source : entry.source,
      netlistText: text,
      circuit,
      expectation: {},
      format: entry.format,
      origin: entry.inline ? "builtin-inline" : entry.format === "spectre" ? "amschem-spectre" : "repository-example",
      complexity,
      complexDemo: entry.hierarchy.blocks > 0 || entry.components >= 10,
      manifestEntry: entry,
    });
  }
  for (const rec of loadCircuitRecords()) {
    records.push({
      id: rec.id,
      universe: rec.suite,
      title: rec.title,
      category: rec.category,
      file: rec.file,
      netlistText: rec.netlistText,
      circuit: rec.circuit,
      expectation: rec.expectation,
      format: rec.circuit.format,
    });
  }
  const seen = new Set<string>();
  for (const r of records) {
    if (seen.has(r.id)) throw new Error(`Duplicate universe id ${r.id}`);
    seen.add(r.id);
  }
  return { records, manifest };
}

export function hasExpectation(record: UniverseRecord): boolean {
  return Object.keys(record.expectation ?? {}).length > 0;
}

export function collectRailNetIds(scene: SchematicScene): Set<number> {
  const set = new Set<number>();
  const search = (scene.layout.diagnostics as any)?.search;
  if (Array.isArray(search?.supplyRails)) {
    for (const rail of search.supplyRails) {
      const id = Number(rail?.netId);
      if (Number.isFinite(id)) set.add(id);
    }
  }
  const power = scene.circuit?.power;
  if (power) {
    for (const [id, name] of scene.namedNets) {
      if (name === power.vdd || name === power.gnd) set.add(id);
    }
  }
  for (const [id, name] of scene.namedNets) {
    if (/^(?:[ad]?v(?:dd|cc|ss|ee)|[ad]?gnd|vpp|vbb|agnd|dgnd)$/i.test(name.trim())) set.add(id);
  }
  return set;
}

export function countExplicitMosBulkLeads(scene: SchematicScene): number {
  let count = 0;
  for (const node of scene.nodes) {
    if (node.kind !== "device" || node.device?.kind !== "mos") continue;
    const pins = node.template?.pins?.length ?? 0;
    const hasBulk = node.device.terminals.some((t) => {
      const n = String(t.name).toUpperCase();
      return n === "B" || n === "BODY";
    });
    if (pins >= 4 || (hasBulk && pins >= 4)) count += 1;
  }
  return count;
}

export function diagTimings(layout: any): { placementMs: number; routingMs: number } {
  const d: any = layout?.diagnostics ?? {};
  const s: any = d.search;
  const placementMs = typeof s?.timings?.candidatesMs === "number"
    ? (s.timings.analysisMs ?? 0) + s.timings.candidatesMs
    : typeof d.placementMs === "number" ? d.placementMs : 0;
  const routingMs = typeof s?.timings?.routingMs === "number"
    ? s.timings.routingMs
    : typeof d.routingMs === "number" ? d.routingMs : 0;
  return { placementMs: round2(placementMs), routingMs: round2(routingMs) };
}

export function buildMetrics(
  scene: SchematicScene,
  elapsedMs: number,
  layout: any,
): ModeMetrics {
  const bm = computeBenchmarkMetrics(scene);
  const wb = wireBreakdown(scene, collectRailNetIds(scene));
  const d: any = scene.layout.diagnostics ?? layout?.diagnostics ?? {};
  const t = diagTimings(layout ?? scene.layout);
  return {
    wireLengthTotal: wb.totalLength,
    wireLengthSignal: wb.signalLength,
    railBusLength: wb.railBusLength,
    railLeadLength: wb.railLeadLength,
    railTotalLength: wb.railTotalLength,
    crossings: bm.wireCrossings,
    bends: bm.wireBends,
    bboxWidth: bm.bboxWidth,
    bboxHeight: bm.bboxHeight,
    aspectRatio: bm.aspectRatio,
    rows: d.actualRows ?? bm.placementRows ?? 0,
    symbolOverlaps: bm.symbolOverlaps,
    wireIntrusions: bm.wireIntrusions,
    foreignContacts: bm.foreignContacts,
    connectivityViolations: bm.connectivityViolations,
    labelOverlaps: countLabelOverlaps(scene),
    labelWireOverlaps: countLabelWireOverlaps(scene),
    semanticGroups: bm.semanticGroups,
    semanticGroupsPreserved: bm.semanticGroupsPreserved,
    explicitMosBulkLeads: countExplicitMosBulkLeads(scene),
    deviceCount: scene.devices.length,
    blockCount: scene.blocks.length,
    placementMs: t.placementMs,
    routingMs: t.routingMs,
    totalMs: round2(elapsedMs),
  };
}

export function compactDiag(layout: any): CompactDiag {
  const d: any = layout?.diagnostics ?? {};
  const s: any = d.search ?? {};
  const t: any = s.timings;
  const warnings = Array.isArray(d.warnings) ? d.warnings.map(String) : [];
  return {
    backend: d.backend ?? (layout?.engine as string | undefined),
    placementVersion: d.placementVersion,
    layoutShape: d.layoutShape,
    requestedRows: d.requestedRows,
    actualRows: d.actualRows,
    rowLimitMode: d.rowLimitMode,
    rowLimitSatisfied: d.rowLimitSatisfied,
    rowLimitApplied: d.rowLimitApplied,
    rowViolations: d.rowViolations,
    strictFailure: d.strictFailure,
    strictFailureKind: s.strictFailureKind,
    strictFailureReason: s.strictFailureReason,
    fallbackReason: d.fallbackReason ?? s.backendFallbackReason ?? undefined,
    influence: d.influence,
    operatingPoint: d.operatingPoint,
    mappedNets: d.mappedNets,
    totalNets: d.totalNets,
    naturalHeight: s.naturalHeight,
    baselineRows: s.baselineRows,
    selectedHeight: s.selectedHeight,
    logicalRows: s.logicalRows,
    targetRowsSearched: Array.isArray(s.targetRowsSearched) ? s.targetRowsSearched : undefined,
    distinctGeometries: s.distinctGeometries,
    searchedAboveNatural: s.searchedAboveNatural,
    refinement: s.refinement,
    softGuard: Array.isArray(s.softGuard) ? s.softGuard : undefined,
    candidateCount: s.candidateCount,
    routedFinalists: s.routedFinalists,
    dominanceFiltered: s.dominanceFiltered,
    selectedCandidate: s.selectedCandidate,
    railModeEffective: s.railModeEffective,
    railReasons: s.railReasons,
    semanticGroups: d.semanticGroups,
    semanticGroupsPreserved: d.semanticGroupsPreserved,
    timings: t,
    placementMs: diagTimings(layout).placementMs,
    routingMs: diagTimings(layout).routingMs,
    warnings,
  };
}

// ─── Concrete visible-geometry violation identities ─────────────────────────
// Mirrors frontend inspectVisibleGeometry but records concrete object/net
// signatures so a new v2/v3 error is detected by identity, not by count
// coincidence with an existing legacy error.

function concreteTerms(scene: any, node: any): Array<{ name: string; netId: number }> {
  if (node.device?.terminals) return node.device.terminals;
  if (node.terminals) return node.terminals;
  if (node.kind === "power" || node.kind === "io") {
    const id = Number(node.key.replace(/^[^:]+:/, ""));
    return Number.isFinite(id) ? [{ name: "Y", netId: id }] : [];
  }
  return [];
}

function concretePin(scene: any, node: any, terminalName: string): { x: number; y: number } | undefined {
  const position = scene.positions[node.key];
  if (!position) return undefined;
  let local: { dx?: number; dy?: number } | undefined;
  if (node.kind === "block") {
    local = node.blockPorts?.find((port: any) => port.terminal === terminalName);
  } else if (node.kind === "device" && node.device && node.template) {
    local = pinForTerminal(node.device, terminalName, node.template) as { dx?: number; dy?: number } | undefined;
  } else {
    local = node.template?.pins?.[0];
  }
  if (!local || local.dx === undefined || local.dy === undefined) return undefined;
  const transformed = transformPin(
    local as { dx: number; dy: number },
    node.size.w,
    node.size.h,
    scene.orientations[node.key],
  );
  return { x: position.x + transformed.dx, y: position.y + transformed.dy };
}

function concreteBox(scene: any, node: any) {
  const position = scene.positions[node.key];
  const { w, h } = node.size;
  const swap = [90, 270].includes(scene.orientations[node.key]?.rot ?? 0);
  const dx = swap ? (w - h) / 2 : 0;
  return {
    x: position.x + dx,
    y: position.y - dx,
    r: position.x + w - dx,
    b: position.y + h + dx,
  };
}

/** Concrete visible errors: identities include devices, nets, pins and coordinates. */
export function concreteViolations(scene: SchematicScene): string[] {
  const { nodes, wires, devices } = scene as any;
  const out = new Set<string>();
  const round = (value: number) => Math.round(value * 100) / 100;
  const nodeKeys = new Set(nodes.map((n: any) => n.key));
  for (const device of devices) {
    const key = device.instanceName ?? device.id;
    if (!nodeKeys.has(key)) out.add(`missing device ${device.id}`);
  }
  type Segment = { net: number; h: boolean; c: number; lo: number; hi: number };
  const tracks = new Map<string, Segment[]>();
  for (const [net, wire] of wires) {
    for (const line of wire.polylines) {
      for (let i = 1; i < line.length; i += 1) {
        const a = line[i - 1];
        const b = line[i];
        const horizontal = round(a.y) === round(b.y);
        const vertical = round(a.x) === round(b.x);
        if (!horizontal && !vertical) { out.add(`diagonal net ${net}`); continue; }
        const c = round(horizontal ? a.y : a.x);
        const x = round(horizontal ? a.x : a.y);
        const y = round(horizontal ? b.x : b.y);
        if (x === y) continue;
        const id = [net, horizontal, c].join();
        let track = tracks.get(id);
        if (!track) tracks.set(id, (track = []));
        track.push({ net: Number(net), h: horizontal, c, lo: Math.min(x, y), hi: Math.max(x, y) });
      }
    }
  }
  const segments: Segment[] = [];
  for (const track of tracks.values()) {
    let previous: Segment | undefined;
    for (const segment of [...track].sort((a, b) => a.lo - b.lo)) {
      if (previous && segment.lo <= previous.hi + 0.01) {
        previous.hi = Math.max(previous.hi, segment.hi);
      } else {
        segments.push(segment);
        previous = segment;
      }
    }
  }
  const covers = (segment: Segment, x: number, y: number) =>
    Math.abs(segment.c - (segment.h ? y : x)) < 0.02 &&
    (segment.h ? x : y) >= segment.lo - 0.02 &&
    (segment.h ? x : y) <= segment.hi + 0.02;
  const parent = new Map<Segment, Segment>();
  const root = (segment: Segment): Segment => {
    let current = segment;
    while (parent.has(current)) current = parent.get(current)!;
    return current;
  };
  const boxes: Array<{ x: number; y: number; r: number; b: number; key: string }> = [];
  const pins = new Map<number, Array<{ x: number; y: number; key: string; supply: boolean }>>();
  for (const node of nodes) {
    if (!scene.positions[node.key]) continue;
    const box = { ...concreteBox(scene, node), key: String(node.key) };
    for (const other of boxes) {
      if (box.x < other.r && box.r > other.x && box.y < other.b && box.b > other.y) {
        const pair = naturalCompare(other.key, box.key) <= 0 ? [other.key, box.key] : [box.key, other.key];
        out.add(`symbol overlap ${pair[0]}|${pair[1]}`);
      }
    }
    boxes.push(box);
    const terms = concreteTerms(scene, node);
    if (node.kind === "power" && node.label !== undefined) {
      const termNet = terms[0]?.netId;
      if (termNet !== undefined && node.label !== scene.namedNets.get(termNet)) {
        out.add(`wrong supply label ${node.key}`);
      }
    }
    const intrusions = new Set<number>();
    for (const segment of segments) {
      if (terms.some((term: any) => term.netId === segment.net)) continue;
      const hits = segment.h
        ? segment.c > box.y && segment.c < box.b && segment.hi > box.x && segment.lo < box.r
        : segment.c > box.x && segment.c < box.r && segment.hi > box.y && segment.lo < box.b;
      if (hits) intrusions.add(segment.net);
    }
    for (const net of [...intrusions].sort((a, b) => a - b)) {
      out.add(`wire intrusion net ${net} through ${node.key}`);
    }
    for (const term of terms) {
      const pin = concretePin(scene, node, term.name);
      if (!pin) { out.add(`${node.key}.${term.name} missing anchor`); continue; }
      const list = pins.get(term.netId) ?? [];
      list.push({ x: round(pin.x), y: round(pin.y), key: String(node.key), supply: node.kind === "power" });
      pins.set(term.netId, list);
    }
  }
  const hasDot = (net: number, x: number, y: number) =>
    wires.get(net)?.junctions?.some((point: any) => Math.abs(point.x - x) < 0.51 && Math.abs(point.y - y) < 0.51) ?? false;
  for (let i = 0; i < segments.length; i += 1) {
    const a = segments[i];
    for (let j = 0; j < i; j += 1) {
      const b = segments[j];
      if (a.h === b.h) {
        if (a.c === b.c && a.net !== b.net && a.lo <= b.hi && b.lo <= a.hi) {
          const nets = a.net < b.net ? [a.net, b.net] : [b.net, a.net];
          const overlap = `${round(Math.max(a.lo, b.lo))}..${round(Math.min(a.hi, b.hi))}`;
          out.add(`foreign contact nets ${nets[0]}|${nets[1]} at ${a.h ? "y" : "x"}=${a.c} ${overlap}`);
        }
        continue;
      }
      const h = a.h ? a : b;
      const v = a.h ? b : a;
      if (!covers(h, v.c, h.c) || !covers(v, v.c, h.c)) continue;
      const endH = h.lo === v.c || h.hi === v.c;
      const endV = v.lo === h.c || v.hi === h.c;
      if (a.net !== b.net) {
        if (endH || endV || hasDot(a.net, v.c, h.c) || hasDot(b.net, v.c, h.c)) {
          const nets = a.net < b.net ? [a.net, b.net] : [b.net, a.net];
          out.add(`foreign contact nets ${nets[0]}|${nets[1]} at ${v.c},${h.c}`);
        }
      } else {
        if (!(endH && endV) && !hasDot(a.net, v.c, h.c)) {
          out.add(`missing junction ${a.net} at ${v.c},${h.c}`);
        }
        if (root(a) !== root(b)) parent.set(root(a), root(b));
      }
    }
  }
  for (const [net, list] of pins) {
    const components = new Set(segments.filter((segment) => segment.net === net).map(root));
    const marked = new Set<Segment>();
    for (const pin of list) {
      const segment = segments.find((candidate) => candidate.net === net && covers(candidate, pin.x, pin.y));
      if (segments.some((candidate) => candidate.net !== net && covers(candidate, pin.x, pin.y))) {
        out.add(`foreign wire at ${pin.key} net ${net}`);
      }
      if (!segment && list.length > 1) out.add(`open ${pin.key} net ${net}`);
      else if (segment && pin.supply) marked.add(root(segment));
    }
    if (components.size > 1 && components.size !== marked.size) out.add(`split net ${net}`);
  }
  return [...out].sort();
}

export function measureSceneRows(record: UniverseRecord, scene: SchematicScene, layout: any): number {
  try {
    const sizes = layout?.sizes ?? scene.layout.sizes ?? {};
    return measureRowsFromScene(record.circuit.devices as any, scene.positions, sizes, 120);
  } catch {
    const entries = scene.nodes
      .filter((n) => n.kind === "device" && scene.positions[n.key])
      .map((n) => ({ key: n.key, y: scene.positions[n.key].y + (n.size?.h ?? 40) / 2 }))
      .sort((a, b) => a.y - b.y || naturalCompare(a.key, b.key));
    if (!entries.length) return 0;
    let rows = 1;
    let last = entries[0].y;
    for (let i = 1; i < entries.length; i++) {
      if (entries[i].y - last > 40) { rows++; last = entries[i].y; }
    }
    return rows;
  }
}

export async function runFull(
  record: UniverseRecord,
  modeId: "legacy" | "v2" | "v3",
  label: string,
  options: LayoutOptions,
  baselineScene?: SchematicScene,
): Promise<{ run: RawModeResult; scene?: SchematicScene }> {
  const started = performance.now();
  try {
    const layout = await layoutCircuit(record.circuit, options);
    const scene = buildScene(record.circuit, layout, { title: record.circuit.moduleName });
    const elapsed = performance.now() - started;
    const diag = compactDiag(layout);
    const measuredSceneRows = measureSceneRows(record, scene, layout);
    diag.measuredSceneRows = measuredSceneRows;
    const metrics = buildMetrics(scene, elapsed, layout);
    const graph = graphSceneCheck(record.circuit, scene);
    const electrical = baselineScene ? electricalEquivalenceViolations(baselineScene, scene) : [];
    const concrete = concreteViolations(scene);
    const baselineConcrete = baselineScene ? new Set(concreteViolations(baselineScene)) : new Set<string>();
    const newConcrete = baselineScene ? concrete.filter((item) => !baselineConcrete.has(item)) : [];
    const expectation = record.expectation ?? {};
    const structural = hasExpectation(record) ? structuralCheck(scene, expectation) : undefined;
    const rails = hasExpectation(record) && (expectation.rails || expectation.domains || expectation.notRails)
      ? railCheck(scene, record.circuit, expectation)
      : undefined;
    const d: any = layout.diagnostics ?? {};
    return {
      run: {
        id: modeId,
        label,
        options,
        status: "ok",
        backend: d.backend ?? layout.engine,
        placementVersion: d.placementVersion,
        fallbackReason: d.fallbackReason ?? d.search?.backendFallbackReason ?? undefined,
        metrics,
        fingerprint: geometryFingerprint(scene),
        graphPass: graph.pass,
        graphViolations: graph.violations,
        electricalEquivalenceViolations: electrical,
        concreteViolations: concrete,
        newConcreteViolations: newConcrete,
        railPass: rails?.pass,
        railViolations: rails?.violations,
        structuralPass: structural?.pass,
        structuralViolations: structural?.violations,
        diag,
        wallMs: round2(elapsed),
      },
      scene,
    };
  } catch (error) {
    return {
      run: {
        id: modeId,
        label,
        options,
        status: "error",
        error: error instanceof Error ? error.message : String(error),
        graphPass: false,
        graphViolations: [],
        electricalEquivalenceViolations: [],
        concreteViolations: [],
        newConcreteViolations: [],
        diag: { warnings: [] },
        wallMs: round2(performance.now() - started),
      },
    };
  }
}

export function opEligibility(record: UniverseRecord): { eligible: boolean; reason?: string } {
  const isSpectre = record.format === "spectre" || record.circuit.format === "spectre"
    || /^\s*simulator\s+lang\s*=\s*spectre/im.test(record.netlistText);
  if (isSpectre) {
    return { eligible: false, reason: "Spectre input has no ngspice-compatible model deck; OP is not run (OP Off unaffected)." };
  }
  if (!/^\s*\.model\b/im.test(record.netlistText)) {
    return { eligible: false, reason: "No .model cards in source netlist; no valid real OP deck exists and models are not invented." };
  }
  return { eligible: true };
}

export function toCircuitRecord(record: UniverseRecord): CircuitRecord {
  return {
    id: record.id,
    suite: record.universe === "historical" ? "historical" : "fixtures",
    title: record.title,
    category: record.category,
    description: "",
    file: record.file,
    netlistPath: record.file,
    netlistText: record.netlistText,
    circuit: record.circuit,
    expectation: record.expectation,
    holdout: false,
  };
}

export async function collectOpBundles(records: UniverseRecord[]): Promise<{
  runnerAvailable: boolean;
  runnerError?: string;
  bundles: Map<string, OpBundle>;
}> {
  const bundles = new Map<string, OpBundle>();
  let runner: { run: (record: CircuitRecord) => Promise<any> } | null = null;
  let runnerError: string | undefined;
  try {
    const mod = await import("../supply-layout-v2/op");
    runner = await mod.createOpRunner();
  } catch (error) {
    runnerError = error instanceof Error ? error.message : String(error);
  }
  for (const record of records) {
    const eligibility = opEligibility(record);
    if (!eligibility.eligible) {
      bundles.set(record.id, {
        id: record.id,
        status: "n/a",
        reason: eligibility.reason,
        hintsAvailable: false,
        hints: null,
      });
      continue;
    }
    if (!runner) {
      bundles.set(record.id, {
        id: record.id,
        status: "n/a",
        reason: `OP runner unavailable${runnerError ? `: ${runnerError}` : ""}. OP Off unaffected.`,
        hintsAvailable: false,
        hints: null,
      });
      continue;
    }
    try {
      const op = await runner.run(toCircuitRecord(record));
      if (!op.hintsAvailable || !op.hints) {
        const detail = [
          `status ${op.status}`,
          op.deckErrors?.length ? `deck errors: ${op.deckErrors.slice(0, 2).join("; ")}` : "",
          op.ngspiceErrors?.length ? `ngspice: ${op.ngspiceErrors.slice(0, 2).join("; ")}` : "",
          op.messages?.length ? `messages: ${op.messages.slice(0, 2).map((m: any) => m.message).join("; ")}` : "",
        ].filter(Boolean).join(" · ");
        bundles.set(record.id, {
          id: record.id,
          status: "n/a",
          opStatus: op.status,
          deckValid: op.deckValid,
          mappedCount: op.mappedCount,
          totalCount: op.totalCount,
          reason: `Real ngspice OP produced no usable hints (${detail || "no mapped signal nets"}).`,
          hintsAvailable: false,
          hints: null,
          referenceVoltage: op.referenceVoltage,
          supplyVoltage: op.supplyVoltage,
        });
        continue;
      }
      bundles.set(record.id, {
        id: record.id,
        status: "ok",
        opStatus: op.status,
        deckValid: op.deckValid,
        mappedCount: op.mappedCount,
        totalCount: op.totalCount,
        hintsAvailable: true,
        hints: op.hints,
        referenceVoltage: op.referenceVoltage,
        supplyVoltage: op.supplyVoltage,
      });
    } catch (error) {
      bundles.set(record.id, {
        id: record.id,
        status: "error",
        reason: `Real ngspice OP failed for this netlist: ${error instanceof Error ? error.message : String(error)}`,
        hintsAvailable: false,
        hints: null,
      });
    }
  }
  return { runnerAvailable: !!runner, runnerError, bundles };
}

export async function runLimited(
  record: UniverseRecord,
  args: {
    target: number;
    mode: "soft" | "strict";
    op: "off" | "balanced";
    hints?: ElectricalLayoutHints | null;
    legacyGraphViolations: string[];
  },
): Promise<LimitedRun> {
  const started = performance.now();
  const options: LayoutOptions = {
    ...V3_OPTIONS,
    verticalPlacement: { maxRows: args.target, mode: args.mode },
  };
  if (args.op === "balanced" && args.hints) {
    options.electricalHints = { ...args.hints, influence: "balanced" };
  }
  try {
    const layout = await layoutCircuit(record.circuit, options);
    const scene = buildScene(record.circuit, layout, { title: record.circuit.moduleName });
    const d: any = layout.diagnostics ?? {};
    const s: any = d.search ?? {};
    const warnings = Array.isArray(d.warnings) ? d.warnings.map(String) : [];
    const softGuard = Array.isArray(s.softGuard) ? s.softGuard : [];
    const softGuardRejections = softGuard
      .filter((g: any) => g.decision === "rejected")
      .map((g: any) => ({ candidateId: g.candidateId ?? g.id, reason: g.reason }));
    const graph = graphSceneCheck(record.circuit, scene);
    const legacySet = new Set(args.legacyGraphViolations);
    const newViolations = graph.violations.filter((v) => !legacySet.has(v));
    const strictFailure = !!d.strictFailure;
    const status: LimitedRun["status"] = strictFailure ? "strict-failed" : "ok";
    const actualRows = typeof d.actualRows === "number" ? d.actualRows : undefined;
    const measuredSceneRows = measureSceneRows(record, scene, layout);
    const strictFailureKind = s.strictFailureKind ?? (strictFailure ? (
      String(s.strictFailureReason ?? "").startsWith("proven-conflict") ? "proven-conflict"
        : String(s.strictFailureReason ?? "").startsWith("missing-locked-coords") ? "missing-locked-coords"
          : String(s.strictFailureReason ?? "").startsWith("unsupported-backend") ? "unsupported-backend"
            : "search-exhausted"
    ) : undefined);
    return {
      target: args.target,
      mode: args.mode,
      op: args.op,
      status,
      actualRows,
      measuredSceneRows,
      fingerprint: geometryFingerprint(scene),
      backend: d.backend ?? layout.engine,
      placementVersion: d.placementVersion,
      fallbackReason: d.fallbackReason ?? s.backendFallbackReason ?? undefined,
      strictFailure,
      strictFailureKind,
      strictFailureReason: s.strictFailureReason,
      rowLimitSatisfied: d.rowLimitSatisfied,
      warnings,
      softGuardRejections,
      softGuardAccepted: softGuard.filter((g: any) => g.decision === "accepted").length,
      refinement: s.refinement,
      selectedCandidate: s.selectedCandidate,
      candidateCount: s.candidateCount,
      routedFinalists: s.routedFinalists,
      dominanceFiltered: s.dominanceFiltered,
      searchedAboveNatural: s.searchedAboveNatural,
      targetRowsSearched: Array.isArray(s.targetRowsSearched) ? s.targetRowsSearched : undefined,
      distinctGeometries: s.distinctGeometries,
      logicalRows: s.logicalRows,
      naturalHeight: s.naturalHeight,
      baselineRows: s.baselineRows,
      selectedHeight: s.selectedHeight,
      graphPass: graph.pass,
      newViolations,
      influence: d.influence,
      wallMs: round2(performance.now() - started),
    };
  } catch (error) {
    return {
      target: args.target,
      mode: args.mode,
      op: args.op,
      status: "error",
      error: error instanceof Error ? error.message : String(error),
      warnings: [],
      softGuardRejections: [],
      graphPass: false,
      newViolations: [],
      wallMs: round2(performance.now() - started),
    };
  }
}
