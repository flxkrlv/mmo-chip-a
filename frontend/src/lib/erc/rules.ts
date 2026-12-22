import type { AnalogDevice, DieAnnotations, MetalStack } from "shared";
import RBush from "rbush";
import type { Point } from "../geometry";
import type { ErcCategory, ErcDiagnostic, ErcFinding, ErcReportedFinding, ErcRuleSettings, ErcSettings, ErcSeverity } from "./types";

type PositionedDevice = AnalogDevice & { _cellId?: string };

export interface ErcInputs {
  annotations: DieAnnotations;
  devices: AnalogDevice[];
  netNames: ReadonlyMap<number, string>;
  netIds: ReadonlyMap<number, string>;
  metalStack: MetalStack | null;
  extracted: ErcReportedFinding[];
}

interface Segment {
  from: Point;
  to: Point;
  layer: string;
  netId: string;
  name: string;
}

interface ErcRule {
  id: string;
  category: ErcCategory;
  title: string;
  description: string;
  severity: ErcSeverity;
  thresholdPx?: number;
  check?: (input: ErcInputs, segments: () => Segment[], threshold: number) => ErcFinding[];
}

export function ercDeviceTarget(device: PositionedDevice): ErcFinding["target"] {
  if (device._cellId) return { kind: "cell", id: device._cellId };
  const b = device.bbox;
  return b ? { kind: "point", x: b.x + b.width / 2, y: b.y + b.height / 2 } : undefined;
}

function floatingTerminals({ devices }: ErcInputs): ErcFinding[] {
  return devices.flatMap((device) =>
    device.terminals.filter((t) => t.netId >= 2000).map((t) => ({
      label: `${device.instanceName ?? device.id} · ${t.name}`,
      detail: "Floating",
      target: ercDeviceTarget(device)
    }))
  );
}

function singleDeviceNets({ devices, netNames, netIds }: ErcInputs): ErcFinding[] {
  const counts = new Map<number, number>();
  for (const device of devices) {
    for (const netId of new Set(device.terminals.map((terminal) => terminal.netId))) {
      if (netId >= 100 && netId < 2000) counts.set(netId, (counts.get(netId) ?? 0) + 1);
    }
  }
  const findings: ErcFinding[] = [];
  for (const [netId, count] of counts) {
    if (count > 1) continue;
    const uuid = netIds.get(netId);
    findings.push({
      label: netNames.get(netId) ?? `net${netId}`, detail: "1 device",
      target: uuid ? { kind: "net", id: uuid } : undefined
    });
  }
  return findings;
}

function segmentsOf(annotations: DieAnnotations): Segment[] {
  return annotations.nets.flatMap((net) => {
    const nodes = new Map(net.nodes.map((node) => [node.id, node]));
    return net.edges.flatMap((edge) => {
      const from = nodes.get(edge.from);
      const to = nodes.get(edge.to);
      return from && to && edge.layer ? [{ from, to, layer: edge.layer, netId: net.id, name: net.name }] : [];
    });
  });
}

const distanceSquared = (a: Point, b: Point) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;

function endpointGaps(segments: Segment[], threshold: number): ErcFinding[] {
  type Endpoints = { name: string; points: Point[] };
  const buckets = new Map<string, Map<string, Endpoints>>();
  for (const segment of segments) {
    for (const point of [segment.from, segment.to]) {
      const key = `${Math.round(point.x / threshold)},${Math.round(point.y / threshold)}`;
      let bucket = buckets.get(key);
      if (!bucket) buckets.set(key, (bucket = new Map()));
      let endpoints = bucket.get(segment.netId);
      if (!endpoints) bucket.set(segment.netId, (endpoints = { name: segment.name, points: [] }));
      endpoints.points.push(point);
    }
  }
  const findings: ErcFinding[] = [];
  for (const bucket of buckets.values()) {
    const nets = [...bucket.values()];
    for (const [i, a] of nets.entries()) {
      for (let j = i + 1; j < nets.length; j++) {
        const b = nets[j];
        let best = Infinity;
        let target: ErcFinding["target"];
        for (const p of a.points) {
          for (const q of b.points) {
            const distance = distanceSquared(p, q);
            if (distance < best) {
              best = distance;
              target = { kind: "point", x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
            }
          }
        }
        if (best <= threshold ** 2) {
          findings.push({ label: `${a.name} ↔ ${b.name}`, detail: `${Math.round(Math.sqrt(best))} px`, target });
        }
      }
    }
  }
  return findings;
}

function distanceToSegment(p: Point, { from, to }: Segment): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = dx ** 2 + dy ** 2;
  const t = len ? Math.max(0, Math.min(1, ((p.x - from.x) * dx + (p.y - from.y) * dy) / len)) : 0;
  return distanceSquared(p, { x: from.x + t * dx, y: from.y + t * dy });
}

function danglingVias(input: ErcInputs, segments: Segment[], threshold: number): ErcFinding[] {
  const findings: ErcFinding[] = [];
  for (const item of input.annotations.annotations ?? []) {
    if (item.class !== "point_via" && item.class !== "irregular_via") continue;
    const g = item.geometry;
    let point: Point;
    if (g.kind === "point") point = g;
    else if (g.kind === "rectangle") point = { x: g.x + g.width / 2, y: g.y + g.height / 2 };
    else if (g.kind === "polygon" && g.points.length) {
      point = {
        x: g.points.reduce((sum, p) => sum + p.x, 0) / g.points.length,
        y: g.points.reduce((sum, p) => sum + p.y, 0) / g.points.length
      };
    } else continue;

    const stack = input.metalStack;
    const via = stack?.vias.find((v) => v.id === item.layer || v.layer === item.layer) ?? stack?.vias[0];
    const metals = stack
      ? (via ? [via.from, via.to] : []).flatMap((id) => stack.metals.filter((m) => m.id === id))
      : [{ id: "metal1", layer: "metal1" }, { id: "metal2", layer: "metal2" }];
    const missing = metals.filter((m) =>
      !segments.some((s) => s.layer === m.layer && distanceToSegment(point, s) <= threshold ** 2)
    );
    if (missing.length) {
      findings.push({
        label: `Via #${findings.length + 1}`, detail: `No ${missing.map((m) => m.id).join(", ")}`,
        target: { kind: "point", x: point.x, y: point.y }
      });
    }
  }
  return findings;
}

function pinNames({ annotations }: ErcInputs, threshold: number): ErcFinding[] {
  const findings: ErcFinding[] = [];
  for (const pin of annotations.pins ?? []) {
    let name = "";
    let best = Infinity;
    for (const net of annotations.nets) {
      for (const node of net.nodes) {
        const distance = distanceSquared(pin, node);
        if (distance < best && distance <= threshold ** 2) {
          best = distance;
          name = net.name;
        }
      }
    }
    if (name && name !== pin.name) {
      findings.push({ label: pin.name, detail: `→ ${name}`, target: { kind: "point", x: pin.x, y: pin.y } });
    }
  }
  return findings;
}

function intersect(a: Segment, b: Segment): Point | null {
  const dx = a.to.x - a.from.x;
  const dy = a.to.y - a.from.y;
  const ex = b.to.x - b.from.x;
  const ey = b.to.y - b.from.y;
  const base = dx * ey - dy * ex;
  if (Math.abs(base) < 1e-12) return null;
  const x = b.from.x - a.from.x;
  const y = b.from.y - a.from.y;
  const t = (x * ey - y * ex) / base;
  const u = (x * dy - y * dx) / base;
  return t >= -1e-10 && t <= 1 + 1e-10 && u >= -1e-10 && u <= 1 + 1e-10
    ? { x: a.from.x + t * dx, y: a.from.y + t * dy }
    : null;
}

function crossings(segments: Segment[]): ErcFinding[] {
  const byLayer = new Map<string, Segment[]>();
  for (const s of segments) {
    const list = byLayer.get(s.layer);
    if (list) list.push(s);
    else byLayer.set(s.layer, [s]);
  }
  const findings: ErcFinding[] = [];
  const seen = new Set<string>();
  for (const layer of byLayer.values()) {
    const bounds = layer.map((s, index) => ({
      minX: Math.min(s.from.x, s.to.x) - Math.abs(s.from.x - s.to.x) * 1e-10,
      minY: Math.min(s.from.y, s.to.y) - Math.abs(s.from.y - s.to.y) * 1e-10,
      maxX: Math.max(s.from.x, s.to.x) + Math.abs(s.from.x - s.to.x) * 1e-10,
      maxY: Math.max(s.from.y, s.to.y) + Math.abs(s.from.y - s.to.y) * 1e-10,
      index
    })).filter((b) => Number.isFinite(b.minX) && Number.isFinite(b.minY) && Number.isFinite(b.maxX) && Number.isFinite(b.maxY));
    const tree = new RBush<(typeof bounds)[number]>().load(bounds);
    for (const box of bounds) {
      const a = layer[box.index];
      const matches = tree.search(box).filter((other) => other.index > box.index).sort((a, b) => a.index - b.index);
      for (const match of matches) {
        const b = layer[match.index];
        if (a.netId === b.netId) continue;
        const point = intersect(a, b);
        if (!point) continue;
        const key = `${a.netId}:${b.netId}:${a.layer}:${point.x.toFixed(0)},${point.y.toFixed(0)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        findings.push({ label: `${a.name} ✗ ${b.name}`, detail: a.layer, target: { kind: "point", ...point } });
      }
    }
  }
  return findings;
}

function analog(id: string, title: string, description: string, severity: ErcSeverity): ErcRule {
  return { id: `analog.${id}`, category: "Analog", title, description, severity };
}

export const ERC_RULES: readonly ErcRule[] = [
  { id: "connectivity.floating-terminal", category: "Connectivity", title: "Floating terminal", description: "Device terminal without a resolved connection.", severity: "error", check: floatingTerminals },
  { id: "connectivity.single-device-net", category: "Connectivity", title: "Single-device net", description: "Resolved net connected to only one extracted device.", severity: "error", check: singleDeviceNets },
  { id: "physical.near-wire-endpoints", category: "Physical", title: "Near wire endpoints", description: "Endpoints of different nets in the same proximity bucket.", severity: "error", thresholdPx: 20, check: (_input, segments, px) => endpointGaps(segments(), px) },
  { id: "physical.dangling-via", category: "Physical", title: "Dangling via", description: "Via without nearby wires on both of its configured layers.", severity: "error", thresholdPx: 15, check: (input, segments, px) => danglingVias(input, segments(), px) },
  { id: "connectivity.pin-name-mismatch", category: "Connectivity", title: "I/O pin name mismatch", description: "I/O pin name differs from the nearest annotated net node.", severity: "error", thresholdPx: 20, check: (input, _segments, px) => pinNames(input, px) },
  { id: "physical.same-layer-wire-crossing", category: "Physical", title: "Same-layer wire crossing", description: "Centerlines of different nets cross on the same layer.", severity: "error", check: (_input, segments) => crossings(segments()) },
  analog("resistor-short", "Shorted resistor", "Both terminals share a net; this may be intentional.", "info"),
  analog("capacitor-short", "Shorted capacitor", "Both terminals share a net; this may be intentional.", "info"),
  analog("diode-short", "Shorted diode", "Anode and cathode share a net.", "warning"),
  analog("bjt-ce-short", "BJT collector–emitter short", "Collector and emitter share a net.", "warning"),
  analog("bjt-eb-short", "BJT emitter–base short", "Emitter and base share a net.", "warning"),
  analog("bjt-emitter-supply", "BJT emitter polarity", "NPN emitter is on VDD or PNP emitter is on GND.", "warning"),
  analog("bjt-floating-base", "Floating BJT base", "BJT base has no resolved connection.", "info"),
  analog("mos-ds-short", "MOS drain–source short", "Drain and source share a net.", "warning"),
  analog("mos-drain-bulk", "MOS drain–bulk connection", "Drain and bulk share a net; source and drain may be swapped.", "info"),
  analog("mos-rail-polarity", "MOS supply polarity", "NMOS D/S are on VDD or PMOS D/S are on GND.", "warning"),
  analog("mos-unresolved-ds", "Unresolved MOS drain/source", "Drain and source were assigned by position.", "info"),
  analog("mos-floating-gate", "Floating MOS gate", "The gate has no resolved connection.", "info"),
  analog("mos-auto-bulk", "Automatic MOS bulk connection", "Extraction substitutes a global supply for an unconnected bulk.", "info"),
  { id: "integrity.clipper-unavailable", category: "Project Integrity", title: "Clipper2 unavailable", description: "Extraction fell back to shape-ID-only gate grouping.", severity: "warning" }
];

export function ruleThreshold(rule: ErcRule, settings: ErcRuleSettings | undefined): number {
  const value = settings?.thresholdPx;
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : rule.thresholdPx ?? 0;
}

/** One report for the toolbar, panel and navigation. Disabled checks are not run. */
export function runErc(input: ErcInputs, settings: ErcSettings): ErcDiagnostic[] {
  let segmentCache: Segment[] | undefined;
  const segments = () => (segmentCache ??= segmentsOf(input.annotations));
  const findings: ErcDiagnostic[] = [];
  const extractedByRule = new Map<string, ErcReportedFinding[]>();
  for (const finding of input.extracted) {
    const list = extractedByRule.get(finding.ruleId);
    if (list) list.push(finding);
    else extractedByRule.set(finding.ruleId, [finding]);
  }
  for (const rule of ERC_RULES) {
    const override = settings[rule.id];
    if (override?.enabled === false) continue;
    const severity = override?.severity ?? rule.severity;
    const items = rule.check
      ? rule.check(input, segments, ruleThreshold(rule, override))
      : extractedByRule.get(rule.id) ?? [];
    for (const item of items) findings.push({ ...item, severity, ruleId: rule.id });
  }
  return findings;
}
