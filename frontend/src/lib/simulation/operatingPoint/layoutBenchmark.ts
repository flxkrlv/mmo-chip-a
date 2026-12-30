/**
 * layoutBenchmark.ts — deterministic, framework-free metrics and mode
 * definitions for the Gate 8 op-guided layout benchmark.
 *
 * This module is intentionally free of simulator or filesystem imports. The
 * benchmark runner feeds a rendered NetlistDraw scene and (optionally) real
 * ngspice-derived electrical hints; unit tests feed predefined synthetic
 * potentials. Geometric inspection mirrors the independent visible
 * connectivity inspection used by NetlistDraw's regression tests but lives
 * here so the benchmark metrics stay self-contained.
 */

import {
  electricalDeadband,
  nodeLabels,
  pinForTerminal,
  principalTerminalNames,
  recognizeAnalogStructures,
  resolveElectricalHints,
  transformPin,
  voltageOrder,
  type ElectricalInfluence,
  type ElectricalLayoutHints,
  type LayoutOptions,
  type RowLimitMode,
  type SchematicScene,
  type SceneNode,
} from "netlistdraw";

export type BenchmarkModeGroup = "baseline" | "row" | "op" | "op-row" | "elk";

export interface BenchmarkModeSpec {
  id: string;
  label: string;
  group: BenchmarkModeGroup;
  description: string;
  engine?: "semantic" | "elk";
  influence?: ElectricalInfluence;
  maxRows?: number;
  rowMode?: RowLimitMode;
  requiresHints?: boolean;
}

/**
 * The mode matrix from Gate 8.3. A–G with the row budget tested at 3, 4 and 6.
 * B/F use soft mode so oversize/locked cases remain laid out; strict failure
 * is covered by the deterministic unit/integration tests and manual plan.
 */
export const BENCHMARK_MODES: readonly BenchmarkModeSpec[] = [
  {
    id: "A",
    label: "A — Existing Semantic / Auto",
    group: "baseline",
    description: "layoutCircuit with default options (auto selects semantic or ELK).",
  },
  {
    id: "B-3",
    label: "B-3 — Semantic + rows ≤ 3 (soft)",
    group: "row",
    description: "Row budget 3, soft mode, no operating-point hints.",
    maxRows: 3,
    rowMode: "soft",
  },
  {
    id: "B-4",
    label: "B-4 — Semantic + rows ≤ 4 (soft)",
    group: "row",
    description: "Row budget 4, soft mode, no operating-point hints.",
    maxRows: 4,
    rowMode: "soft",
  },
  {
    id: "B-6",
    label: "B-6 — Semantic + rows ≤ 6 (soft)",
    group: "row",
    description: "Row budget 6, soft mode, no operating-point hints.",
    maxRows: 6,
    rowMode: "soft",
  },
  {
    id: "C",
    label: "C — Semantic + OP low",
    group: "op",
    description: "Electrical hints with influence=low (only high-confidence hints act).",
    influence: "low",
    requiresHints: true,
  },
  {
    id: "D",
    label: "D — Semantic + OP balanced",
    group: "op",
    description: "Electrical hints with influence=balanced.",
    influence: "balanced",
    requiresHints: true,
  },
  {
    id: "E",
    label: "E — Semantic + OP high",
    group: "op",
    description: "Electrical hints with influence=high (accepts weaker hints).",
    influence: "high",
    requiresHints: true,
  },
  {
    id: "F-3",
    label: "F-3 — OP balanced + rows ≤ 3 (soft)",
    group: "op-row",
    description: "Balanced electrical hints combined with a soft row budget of 3.",
    influence: "balanced",
    maxRows: 3,
    rowMode: "soft",
    requiresHints: true,
  },
  {
    id: "F-4",
    label: "F-4 — OP balanced + rows ≤ 4 (soft)",
    group: "op-row",
    description: "Balanced electrical hints combined with a soft row budget of 4.",
    influence: "balanced",
    maxRows: 4,
    rowMode: "soft",
    requiresHints: true,
  },
  {
    id: "F-6",
    label: "F-6 — OP balanced + rows ≤ 6 (soft)",
    group: "op-row",
    description: "Balanced electrical hints combined with a soft row budget of 6.",
    influence: "balanced",
    maxRows: 6,
    rowMode: "soft",
    requiresHints: true,
  },
  {
    id: "G",
    label: "G — ELK baseline",
    group: "elk",
    description: "Explicit ELK layered layout with no hints and no row budget.",
    engine: "elk",
  },
] as const;

export function benchmarkModeById(id: string): BenchmarkModeSpec | undefined {
  return BENCHMARK_MODES.find((mode) => mode.id === id);
}

/**
 * Build the `layoutCircuit` options for a mode. Returns `undefined` when the
 * mode needs real operating-point hints and none are available, so the runner
 * can mark the cell skipped instead of silently running a different mode.
 */
export function buildBenchmarkModeOptions(
  spec: BenchmarkModeSpec,
  hints?: ElectricalLayoutHints | null,
): LayoutOptions | undefined {
  if (spec.requiresHints && !hints) return undefined;
  const options: LayoutOptions = {};
  if (spec.engine) options.engine = spec.engine;
  if (spec.influence !== undefined && hints) {
    options.electricalHints = { ...hints, influence: spec.influence };
  }
  if (spec.maxRows !== undefined) {
    options.verticalPlacement = {
      maxRows: spec.maxRows,
      ...(spec.rowMode ? { mode: spec.rowMode } : {}),
    };
  }
  return options;
}

/** Combine a host's mapped node hints with rail metadata for NetlistDraw. */
export function buildElectricalLayoutHints(input: {
  nodes: Record<string, { voltage: number; confidence?: number; warnings?: string[] }>;
  referenceVoltage?: number;
  supplyVoltage?: number;
  aliases?: Record<string, string | string[]>;
}): ElectricalLayoutHints {
  return {
    nodes: input.nodes,
    ...(input.referenceVoltage !== undefined ? { referenceVoltage: input.referenceVoltage } : {}),
    ...(input.supplyVoltage !== undefined ? { supplyVoltage: input.supplyVoltage } : {}),
    ...(input.aliases ? { aliases: input.aliases } : {}),
  };
}

export interface VisibleGeometryReport {
  crossings: number;
  bends: number;
  totalWireLength: number;
  symbolOverlaps: number;
  wireIntrusions: number;
  contacts: number;
  connectivityErrors: string[];
  connectivityViolations: number;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

function nodeTerms(scene: SchematicScene, node: SceneNode): Array<{ name: string; netId: number }> {
  if (node.device?.terminals) return node.device.terminals;
  if (node.terminals) return node.terminals;
  if (node.kind === "power" || node.kind === "io") {
    const id = Number(node.key.replace(/^[^:]+:/, ""));
    return Number.isFinite(id) ? [{ name: "Y", netId: id }] : [];
  }
  return [];
}

function nodePin(
  scene: SchematicScene,
  node: SceneNode,
  terminalName: string,
): { x: number; y: number } | undefined {
  const position = scene.positions[node.key];
  if (!position) return undefined;
  let local: { dx?: number; dy?: number } | undefined;
  if (node.kind === "block") {
    local = node.blockPorts?.find((port) => port.terminal === terminalName) as
      | { dx?: number; dy?: number }
      | undefined;
  } else if (node.kind === "device" && node.device && node.template) {
    local = pinForTerminal(node.device, terminalName, node.template) as
      | { dx?: number; dy?: number }
      | undefined;
  } else {
    local = node.template?.pins[0];
  }
  if (!local || local.dx === undefined || local.dy === undefined) return undefined;
  const { dx, dy } = transformPin(
    local as { dx: number; dy: number },
    node.size.w,
    node.size.h,
    scene.orientations[node.key],
  );
  return { x: position.x + dx, y: position.y + dy };
}

function nodeBox(scene: SchematicScene, node: SceneNode) {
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

/**
 * Geometric wire/connectivity inspection independent of router edge metadata.
 * Collinear overdraw is merged per (net, track) before counting crossings,
 * bends, total length and foreign-net contacts.
 */
export function inspectVisibleGeometry(scene: SchematicScene): VisibleGeometryReport {
  const { nodes, wires, devices } = scene;
  const round = (value: number) => Math.round(value * 100) / 100;
  const errors: string[] = [];
  const nodeKeys = new Set(nodes.map((node) => node.key));
  for (const device of devices) {
    const key = device.instanceName ?? device.id;
    if (!nodeKeys.has(key)) errors.push(`missing device ${device.id}`);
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
        if (!horizontal && !vertical) {
          errors.push(`diagonal net ${net}`);
          continue;
        }
        const c = round(horizontal ? a.y : a.x);
        const x = round(horizontal ? a.x : a.y);
        const y = round(horizontal ? b.x : b.y);
        if (x === y) continue;
        const id = [net, horizontal, c].join();
        let track = tracks.get(id);
        if (!track) tracks.set(id, (track = []));
        track.push({ net, h: horizontal, c, lo: Math.min(x, y), hi: Math.max(x, y) });
      }
    }
  }
  const segments: Segment[] = [];
  for (const track of tracks.values()) {
    let previous: Segment | undefined;
    for (const segment of track.sort((a, b) => a.lo - b.lo)) {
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

  const boxes: Array<{ x: number; y: number; r: number; b: number }> = [];
  const pins = new Map<number, Array<{ x: number; y: number; key: string; supply: boolean }>>();
  let symbolOverlaps = 0;
  let wireIntrusions = 0;

  for (const node of nodes) {
    if (!scene.positions[node.key]) continue;
    const box = nodeBox(scene, node);
    for (const other of boxes) {
      if (box.x < other.r && box.r > other.x && box.y < other.b && box.b > other.y) symbolOverlaps += 1;
    }
    boxes.push(box);
    const terms = nodeTerms(scene, node);
    if (node.kind === "power" && node.label !== undefined) {
      const termNet = terms[0]?.netId;
      if (termNet !== undefined && node.label !== scene.namedNets.get(termNet)) {
        errors.push(`wrong supply label ${node.key}`);
      }
    }
    for (const segment of segments) {
      if (terms.some((term) => term.netId === segment.net)) continue;
      const hits = segment.h
        ? segment.c > box.y && segment.c < box.b && segment.hi > box.x && segment.lo < box.r
        : segment.c > box.x && segment.c < box.r && segment.hi > box.y && segment.lo < box.b;
      if (hits) wireIntrusions += 1;
    }
    for (const term of terms) {
      const pin = nodePin(scene, node, term.name);
      if (!pin) {
        errors.push(`${node.key}.${term.name} missing anchor`);
        continue;
      }
      const list = pins.get(term.netId) ?? [];
      list.push({ x: round(pin.x), y: round(pin.y), key: node.key, supply: node.kind === "power" });
      pins.set(term.netId, list);
    }
  }

  let crossings = 0;
  let bends = 0;
  let contacts = 0;
  const hasDot = (net: number, x: number, y: number) =>
    wires.get(net)?.junctions.some((point) => Math.abs(point.x - x) < 0.51 && Math.abs(point.y - y) < 0.51) ?? false;

  for (let i = 0; i < segments.length; i += 1) {
    const a = segments[i];
    for (let j = 0; j < i; j += 1) {
      const b = segments[j];
      if (a.h === b.h) {
        if (a.c === b.c && a.net !== b.net && a.lo <= b.hi && b.lo <= a.hi) contacts += 1;
        continue;
      }
      const h = a.h ? a : b;
      const v = a.h ? b : a;
      if (!covers(h, v.c, h.c) || !covers(v, v.c, h.c)) continue;
      const endH = h.lo === v.c || h.hi === v.c;
      const endV = v.lo === h.c || v.hi === h.c;
      if (a.net !== b.net) {
        if (endH || endV || hasDot(a.net, v.c, h.c) || hasDot(b.net, v.c, h.c)) contacts += 1;
        else crossings += 1;
      } else {
        if (endH && endV) bends += 1;
        else if (!hasDot(a.net, v.c, h.c)) errors.push(`missing junction ${a.net} at ${v.c},${h.c}`);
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
        errors.push(`foreign wire at ${pin.key} net ${net}`);
      }
      if (!segment && list.length > 1) errors.push(`open ${pin.key} net ${net}`);
      else if (segment && pin.supply) marked.add(root(segment));
    }
    if (components.size > 1 && components.size !== marked.size) errors.push(`split net ${net}`);
  }

  const totalWireLength = round2(segments.reduce((sum, segment) => sum + (segment.hi - segment.lo), 0));
  return {
    crossings,
    bends,
    totalWireLength,
    symbolOverlaps,
    wireIntrusions,
    contacts,
    connectivityErrors: errors,
    connectivityViolations: errors.length + contacts,
  };
}

type Box = { left: number; top: number; right: number; bottom: number };

function labelBoxes(scene: SchematicScene): Box[] {
  const boxes: Box[] = [];
  const charWidth = 0.6;
  for (const node of scene.nodes) {
    const position = scene.positions[node.key];
    if (!position) continue;
    const lines = nodeLabels(node, scene.orientations[node.key], scene.values);
    for (const line of lines) {
      if (!line.text) continue;
      const width = line.text.length * line.size * charWidth;
      const x = position.x + line.x;
      const y = position.y + line.y;
      const left = line.anchor === "start" ? x : line.anchor === "end" ? x - width : x - width / 2;
      boxes.push({
        left,
        right: left + width,
        top: y - line.size * 0.8,
        bottom: y + line.size * 0.2,
      });
    }
    if (node.kind === "block") {
      if (node.blockName) {
        const size = 10;
        const width = node.blockName.length * size * charWidth;
        const x = position.x + node.size.w / 2;
        const y = position.y + node.size.h / 2;
        boxes.push({
          left: x - width / 2,
          right: x + width / 2,
          top: y - size * 0.8,
          bottom: y + size * 0.2,
        });
      }
      for (const port of node.blockPorts ?? []) {
        const size = 8;
        const width = port.netName.length * size * charWidth;
        const x = position.x + (port.isInput ? 4 : node.size.w - 4);
        const y = position.y + port.dy + 3;
        const left = port.isInput ? x : x - width;
        boxes.push({ left, right: left + width, top: y - size * 0.8, bottom: y + size * 0.2 });
      }
    }
  }
  return boxes;
}

export function countLabelOverlaps(scene: SchematicScene): number {
  const boxes = labelBoxes(scene);
  let overlaps = 0;
  for (let i = 0; i < boxes.length; i += 1) {
    const a = boxes[i];
    for (let j = 0; j < i; j += 1) {
      const b = boxes[j];
      const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (overlapX > 0.1 && overlapY > 0.1) overlaps += 1;
    }
  }
  return overlaps;
}

/**
 * Number of node/device labels whose estimated ink box intersects at least one
 * orthogonally routed wire segment (labels vs wires, separate from labels vs
 * labels/devices counted by countLabelOverlaps).
 */
export function countLabelWireOverlaps(scene: SchematicScene): number {
  const boxes = labelBoxes(scene);
  let overlaps = 0;
  for (const box of boxes) {
    let hit = false;
    for (const wire of scene.wires.values()) {
      for (const line of wire.polylines) {
        for (let i = 1; i < line.length && !hit; i += 1) {
          const a = line[i - 1];
          const b = line[i];
          if (Math.abs(a.y - b.y) < 0.01) {
            if (a.y > box.top && a.y < box.bottom) {
              const lo = Math.min(a.x, b.x);
              const hi = Math.max(a.x, b.x);
              if (hi > box.left && lo < box.right) hit = true;
            }
          } else if (Math.abs(a.x - b.x) < 0.01) {
            if (a.x > box.left && a.x < box.right) {
              const lo = Math.min(a.y, b.y);
              const hi = Math.max(a.y, b.y);
              if (hi > box.top && lo < box.bottom) hit = true;
            }
          }
        }
        if (hit) break;
      }
      if (hit) break;
    }
    if (hit) overlaps += 1;
  }
  return overlaps;
}

type Center = { x: number; y: number };

function deviceCenters(scene: SchematicScene): Map<string, Center> {
  const centers = new Map<string, Center>();
  for (const node of scene.nodes) {
    if (node.kind !== "device") continue;
    const position = scene.positions[node.key];
    if (!position) continue;
    centers.set(node.key, {
      x: position.x + node.size.w / 2,
      y: position.y + node.size.h / 2,
    });
  }
  return centers;
}

/**
 * Symmetry deviation in pixels across recognized symmetric structures.
 * - current-mirror / cascode-mirror: vertical spread of member centers;
 * - differential-pair / cross-coupled: vertical spread of the input pair plus
 *   the horizontal offset of the pair midpoint from the tail device (if any);
 * - active-load: vertical spread of both pairs plus the horizontal offset
 *   between pair midpoints.
 * Returns null when no symmetric structure was recognized.
 */
export function computeSymmetryDeviation(scene: SchematicScene): {
  deviationPx: number | null;
  structures: number;
} {
  const structures = recognizeAnalogStructures(scene.devices, scene.namedNets, scene.circuit.power);
  const centers = deviceCenters(scene);
  const symmetricKinds = new Set([
    "current-mirror",
    "cascode-mirror",
    "differential-pair",
    "cross-coupled",
    "active-load",
  ]);
  const deviations: number[] = [];
  for (const structure of structures) {
    if (!symmetricKinds.has(structure.kind)) continue;
    const members = structure.devices.map((key) => centers.get(key)).filter((c): c is Center => !!c);
    if (members.length < 2) continue;
    const ys = members.map((center) => center.y);
    const verticalSpread = Math.max(...ys) - Math.min(...ys);
    let deviation = verticalSpread;
    if (structure.kind === "differential-pair" || structure.kind === "cross-coupled") {
      const a = members[0];
      const b = members[1];
      deviation = Math.abs(a.y - b.y);
      const tail = members[2];
      if (structure.kind === "differential-pair" && tail) {
        deviation += Math.abs((a.x + b.x) / 2 - tail.x);
      }
    } else if (structure.kind === "active-load") {
      const a = members[0];
      const b = members[1];
      const l = members[2];
      const r = members[3];
      if (l && r) {
        deviation = Math.max(Math.abs(a.y - b.y), Math.abs(l.y - r.y)) +
          Math.abs((a.x + b.x) / 2 - (l.x + r.x) / 2);
      }
    }
    deviations.push(deviation);
  }
  return {
    deviationPx: deviations.length
      ? round2(deviations.reduce((sum, value) => sum + value, 0) / deviations.length)
      : null,
    structures: deviations.length,
  };
}

export interface VoltageOrderReport {
  evaluated: number;
  inversions: number | null;
}

/**
 * Compare the geometric top/bottom ordering of each device's principal
 * current-carrying terminals with real (or test-supplied) node potentials.
 * The higher-voltage terminal should be above the lower-voltage terminal.
 * Only decisive voltage pairs whose principal pins have a vertical separation
 * > 1 px are evaluated; inversions is null when nothing could be evaluated.
 */
export function computeVoltageOrderInversions(
  scene: SchematicScene,
  hints?: ElectricalLayoutHints | null,
): VoltageOrderReport {
  if (!hints) return { evaluated: 0, inversions: null };
  const resolved = resolveElectricalHints(hints, scene.devices, scene.namedNets);
  if (!resolved.active) return { evaluated: 0, inversions: null };
  let evaluated = 0;
  let inversions = 0;
  for (const node of scene.nodes) {
    if (node.kind !== "device" || !node.device) continue;
    const pair = principalTerminalNames(node.device);
    if (!pair) continue;
    const terminals = pair.map((name) =>
      node.device!.terminals.find((term) => term.name.toUpperCase() === name.toUpperCase()),
    );
    if (!terminals[0] || !terminals[1]) continue;
    const v1 = resolved.nodes.get(terminals[0].netId)?.voltage;
    const v2 = resolved.nodes.get(terminals[1].netId)?.voltage;
    if (v1 === undefined || v2 === undefined) continue;
    if (voltageOrder(v1, v2) === 0) continue;
    if (Math.abs(v1 - v2) <= electricalDeadband(v1, v2)) continue;
    const pin1 = nodePin(scene, node, terminals[0].name);
    const pin2 = nodePin(scene, node, terminals[1].name);
    if (!pin1 || !pin2) continue;
    if (Math.abs(pin1.y - pin2.y) <= 1) continue;
    evaluated += 1;
    const highY = v1 > v2 ? pin1.y : pin2.y;
    const lowY = v1 > v2 ? pin2.y : pin1.y;
    if (highY > lowY) inversions += 1;
  }
  return { evaluated, inversions: evaluated > 0 ? inversions : null };
}

export interface BenchmarkMetrics {
  wireCrossings: number;
  wireBends: number;
  totalWireLength: number;
  bboxWidth: number;
  bboxHeight: number;
  aspectRatio: number;
  placementRows: number;
  rowLimitViolations: number;
  symbolOverlaps: number;
  labelOverlaps: number;
  semanticGroupPreservation: number | null;
  semanticGroups: number;
  semanticGroupsPreserved: number;
  symmetryDeviationPx: number | null;
  symmetryStructures: number;
  voltageOrderEvaluated: number;
  voltageOrderInversions: number | null;
  connectivityViolations: number;
  connectivityErrors: string[];
  foreignContacts: number;
  wireIntrusions: number;
  placementMs: number;
  routingMs: number;
}

export interface ComputeBenchmarkMetricsOptions {
  /** Real/ngspice-derived hints used only to evaluate voltage order. */
  hints?: ElectricalLayoutHints | null;
}

export function computeBenchmarkMetrics(
  scene: SchematicScene,
  options: ComputeBenchmarkMetricsOptions = {},
): BenchmarkMetrics {
  const geometry = inspectVisibleGeometry(scene);
  const symmetry = computeSymmetryDeviation(scene);
  const voltageOrder = computeVoltageOrderInversions(scene, options.hints);
  const diagnostics = scene.layout.diagnostics;
  const bboxWidth = round2(scene.layout.bbox.width);
  const bboxHeight = round2(scene.layout.bbox.height);
  const semanticGroups = diagnostics?.semanticGroups ?? 0;
  const semanticGroupsPreserved = diagnostics?.semanticGroupsPreserved ?? 0;
  return {
    wireCrossings: geometry.crossings,
    wireBends: geometry.bends,
    totalWireLength: geometry.totalWireLength,
    bboxWidth,
    bboxHeight,
    aspectRatio: bboxHeight > 0 ? round2(bboxWidth / bboxHeight) : 0,
    placementRows: diagnostics?.actualRows ?? 0,
    rowLimitViolations: diagnostics?.rowViolations ?? 0,
    symbolOverlaps: geometry.symbolOverlaps,
    labelOverlaps: countLabelOverlaps(scene),
    semanticGroupPreservation: semanticGroups > 0
      ? round2(semanticGroupsPreserved / semanticGroups)
      : null,
    semanticGroups,
    semanticGroupsPreserved,
    symmetryDeviationPx: symmetry.deviationPx,
    symmetryStructures: symmetry.structures,
    voltageOrderEvaluated: voltageOrder.evaluated,
    voltageOrderInversions: voltageOrder.inversions,
    connectivityViolations: geometry.connectivityViolations,
    connectivityErrors: geometry.connectivityErrors,
    foreignContacts: geometry.contacts,
    wireIntrusions: geometry.wireIntrusions,
    placementMs: round2(diagnostics?.placementMs ?? 0),
    routingMs: round2(diagnostics?.routingMs ?? 0),
  };
}

/**
 * Verify that a layout mode did not change the electrical model: device keys,
 * terminal names/net ids, named nets, ports and hierarchy blocks must match
 * the baseline scene exactly.
 */
export function electricalEquivalenceViolations(
  baseline: SchematicScene,
  candidate: SchematicScene,
): string[] {
  const violations: string[] = [];
  const deviceSignature = (scene: SchematicScene) =>
    scene.devices
      .map((device) => ({
        key: device.instanceName ?? device.id,
        kind: device.kind,
        terminals: device.terminals.map((term) => ({
          name: term.name,
          netId: term.netId,
        })),
      }))
      .sort((a, b) => a.key.localeCompare(b.key, "en"));
  const beforeDevices = deviceSignature(baseline);
  const afterDevices = deviceSignature(candidate);
  if (JSON.stringify(beforeDevices) !== JSON.stringify(afterDevices)) {
    violations.push("device list or terminal net mapping changed");
  }
  const nets = (scene: SchematicScene) =>
    [...scene.namedNets.entries()].sort((a, b) => a[0] - b[0]);
  if (JSON.stringify(nets(baseline)) !== JSON.stringify(nets(candidate))) {
    violations.push("named net table changed");
  }
  const ports = (scene: SchematicScene) =>
    scene.ports
      .map((port) => ({ netId: port.netId, name: port.name, direction: port.direction }))
      .sort((a, b) => a.netId - b.netId || (a.name ?? "").localeCompare(b.name ?? ""));
  if (JSON.stringify(ports(baseline)) !== JSON.stringify(ports(candidate))) {
    violations.push("port list changed");
  }
  const blockSignature = (scene: SchematicScene) =>
    scene.blocks
      .map((block) => ({
        regionId: block.regionId,
        name: block.name,
        nets: block.nets,
      }))
      .sort((a, b) => a.regionId.localeCompare(b.regionId));
  if (JSON.stringify(blockSignature(baseline)) !== JSON.stringify(blockSignature(candidate))) {
    violations.push("hierarchy block model changed");
  }
  const keys = new Set(candidate.nodes.map((node) => node.key));
  for (const device of baseline.devices) {
    const key = device.instanceName ?? device.id;
    if (!keys.has(key)) violations.push(`missing device node ${key}`);
  }
  return violations;
}
