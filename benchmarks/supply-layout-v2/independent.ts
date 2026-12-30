/**
 * Independent benchmark checks for Gate 6.
 *
 * These functions inspect the input CircuitModel, the rendered
 * SchematicScene, the public diagnostics and the real ngspice hints. They do
 * not reuse the v2 placement model or its structural/OP relation objects.
 */

import { createHash } from "node:crypto";
import {
  pinForTerminal,
  transformPin,
  type CircuitModel,
  type ElectricalLayoutHints,
  type SchematicScene,
} from "netlistdraw";
import {
  inspectVisibleGeometry,
} from "../../frontend/src/lib/simulation/operatingPoint/layoutBenchmark";
import {
  normalizeRails,
  type CircuitExpectation,
  type ExpectedStructure,
} from "./expectations";

const round = (value: number, digits = 2) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};
const deadband = (a: number, b: number) => Math.max(1e-4, Math.max(Math.abs(a), Math.abs(b)) * 1e-4);

export function canonicalNet(name: string): string {
  return String(name ?? "").trim().replace(/^[vi]\s*\(\s*(.*?)\s*\)$/i, "$1").toLowerCase();
}

export function geometryFingerprint(scene: SchematicScene): string {
  const d = scene.layout.diagnostics;
  const nodes = scene.nodes
    .map((node) => ({
      key: node.key,
      kind: node.kind,
      pos: scene.positions[node.key],
      size: node.size,
      orient: scene.orientations[node.key] ?? null,
    }))
    .sort((a, b) => a.key.localeCompare(b.key, "en"));
  const wires = [...scene.wires.entries()]
    .map(([net, wire]) => ({
      net,
      name: scene.namedNets.get(net) ?? String(net),
      polylines: wire.polylines,
      junctions: wire.junctions,
    }))
    .sort((a, b) => a.net - b.net);
  const rails = (d?.search?.supplyRails ?? [])
    .map((rail) => ({
      netId: rail.netId,
      name: rail.name,
      role: rail.role,
    }))
    .sort((a, b) => a.netId - b.netId);
  const payload = JSON.stringify({
    bbox: scene.layout.bbox,
    backend: d?.backend ?? null,
    layoutShape: d?.layoutShape ?? null,
    placementVersion: d?.placementVersion ?? null,
    railModeEffective: d?.search?.railModeEffective ?? null,
    rails,
    nodes,
    wires,
  });
  return createHash("sha256").update(payload).digest("hex");
}

export function graphSceneCheck(circuit: CircuitModel, scene: SchematicScene) {
  const violations: string[] = [];
  const sceneDevices = new Map(scene.nodes.filter((n) => n.kind === "device").map((n) => [n.key, n]));
  for (const device of circuit.devices) {
    const key = device.instanceName ?? String(device.id);
    const node = sceneDevices.get(key);
    if (!node) {
      violations.push(`missing device node ${key}`);
      continue;
    }
    const expected = device.terminals
      .map((t) => `${t.name.toUpperCase()}:${t.netId}`)
      .sort();
    const actual = (node.device?.terminals ?? [])
      .map((t) => `${t.name.toUpperCase()}:${t.netId}`)
      .sort();
    if (JSON.stringify(expected) !== JSON.stringify(actual)) {
      violations.push(`terminal/net mismatch on ${key}`);
    }
    if (node.device?.kind !== device.kind) violations.push(`kind mismatch on ${key}`);
  }
  const sceneDeviceKeys = new Set(circuit.devices.map((d) => d.instanceName ?? String(d.id)));
  for (const key of sceneDevices.keys()) {
    if (!sceneDeviceKeys.has(key)) violations.push(`unexpected scene device ${key}`);
  }
  for (const block of circuit.blocks ?? []) {
    const key = `blk:${block.regionId}`;
    if (!scene.nodes.some((n) => n.key === key)) violations.push(`missing block node ${key}`);
  }
  const graph = inspectVisibleGeometry(scene);
  for (const error of graph.connectivityErrors) violations.push(`visible: ${error}`);
  if (graph.symbolOverlaps > 0) violations.push(`symbol overlaps ${graph.symbolOverlaps}`);
  if (graph.wireIntrusions > 0) violations.push(`wire intrusions ${graph.wireIntrusions}`);
  if (graph.contacts > 0) violations.push(`foreign contacts ${graph.contacts}`);
  return {
    pass: violations.length === 0,
    violations,
    deviceNodeCount: sceneDevices.size,
    inputDeviceCount: circuit.devices.length,
    symbolOverlaps: graph.symbolOverlaps,
    wireIntrusions: graph.wireIntrusions,
    foreignContacts: graph.contacts,
    connectivityViolations: graph.connectivityViolations,
  };
}

interface AxisSegments {
  horizontal: Array<{ track: number; start: number; end: number }>;
  vertical: Array<{ track: number; start: number; end: number }>;
  diagonal: number;
}

/** Merge overlapping/touching collinear segments on the same track. */
function mergeSegments(segments: Array<{ track: number; start: number; end: number }>) {
  const groups = new Map<number, Array<{ start: number; end: number }>>();
  const trackKey = (track: number) => Math.round(track * 1000) / 1000;
  for (const seg of segments) {
    const key = trackKey(seg.track);
    const list = groups.get(key) ?? [];
    list.push({ start: Math.min(seg.start, seg.end), end: Math.max(seg.start, seg.end) });
    groups.set(key, list);
  }
  const merged: Array<{ track: number; start: number; end: number }> = [];
  for (const [track, list] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
    list.sort((a, b) => a.start - b.start || a.end - b.end);
    let cur = { ...list[0] };
    for (let i = 1; i < list.length; i++) {
      const next = list[i];
      if (next.start <= cur.end + 1e-6) {
        cur.end = Math.max(cur.end, next.end);
      } else {
        merged.push({ track, ...cur });
        cur = { ...next };
      }
    }
    merged.push({ track, ...cur });
  }
  return merged;
}

function collectAxisSegments(wire: { polylines: Array<Array<{ x: number; y: number }>> }): AxisSegments {
  const horizontal: AxisSegments["horizontal"] = [];
  const vertical: AxisSegments["vertical"] = [];
  let diagonal = 0;
  for (const line of wire.polylines) {
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1];
      const b = line[i];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      if (Math.abs(dy) < 1e-6) horizontal.push({ track: a.y, start: a.x, end: b.x });
      else if (Math.abs(dx) < 1e-6) vertical.push({ track: a.x, start: a.y, end: b.y });
      else diagonal += Math.abs(dx) + Math.abs(dy);
    }
  }
  return { horizontal, vertical, diagonal };
}

export function wireBreakdown(scene: SchematicScene, railNetIds: Set<number>) {
  let railBusLength = 0;
  let railLeadLength = 0;
  let signalLength = 0;
  const railFragments: Record<string, number> = {};
  for (const [net, wire] of scene.wires) {
    const axis = collectAxisSegments(wire);
    const mergedH = mergeSegments(axis.horizontal);
    const mergedV = mergeSegments(axis.vertical);
    const horizontal = mergedH.reduce((sum, seg) => sum + (seg.end - seg.start), 0);
    const vertical = mergedV.reduce((sum, seg) => sum + (seg.end - seg.start), 0);
    const verticalOrOther = vertical + axis.diagonal;
    if (railNetIds.has(net)) {
      railBusLength += horizontal;
      railLeadLength += verticalOrOther;
      const name = scene.namedNets.get(net) ?? String(net);
      // Count merged horizontal runs as global bus fragments.
      railFragments[name] = mergedH.length;
    } else {
      signalLength += horizontal + verticalOrOther;
    }
  }
  return {
    railBusLength: round(railBusLength),
    railLeadLength: round(railLeadLength),
    signalLength: round(signalLength),
    railTotalLength: round(railBusLength + railLeadLength),
    totalLength: round(railBusLength + railLeadLength + signalLength),
    railFragments,
  };
}

export function dimensionsReport(scene: SchematicScene, circuit: CircuitModel) {
  const deviceBoxes: Array<{ key: string; x: number; y: number; r: number; b: number }> = [];
  for (const d of circuit.devices) {
    const key = d.instanceName ?? String(d.id);
    const pos = scene.positions[key];
    const node = scene.nodes.find((n) => n.key === key);
    const size = node?.size ?? scene.layout.sizes?.[key];
    if (!pos || !size) continue;
    deviceBoxes.push({ key, x: pos.x, y: pos.y, r: pos.x + size.w, b: pos.y + size.h });
  }
  const minX = Math.min(...deviceBoxes.map((b) => b.x));
  const maxX = Math.max(...deviceBoxes.map((b) => b.r));
  const minY = Math.min(...deviceBoxes.map((b) => b.y));
  const maxY = Math.max(...deviceBoxes.map((b) => b.b));
  let minGap = Infinity;
  for (let i = 0; i < deviceBoxes.length; i++) {
    for (let j = i + 1; j < deviceBoxes.length; j++) {
      const a = deviceBoxes[i];
      const b = deviceBoxes[j];
      const dx = Math.max(a.x - b.r, b.x - a.r, 0);
      const dy = Math.max(a.y - b.b, b.y - a.b, 0);
      minGap = Math.min(minGap, Math.hypot(dx, dy));
    }
  }
  const d = scene.layout.diagnostics;
  return {
    sceneWidth: round(scene.layout.bbox.width),
    sceneHeight: round(scene.layout.bbox.height),
    sceneArea: round(scene.layout.bbox.width * scene.layout.bbox.height),
    sceneAspect: scene.layout.bbox.height > 0 ? round(scene.layout.bbox.width / scene.layout.bbox.height) : 0,
    deviceShellWidth: round(maxX - minX),
    deviceShellHeight: round(maxY - minY),
    deviceShellArea: round((maxX - minX) * (maxY - minY)),
    deviceShellAspect: maxY - minY > 0 ? round((maxX - minX) / (maxY - minY)) : 0,
    deviceRows: d?.actualRows ?? 0,
    minDeviceGapPx: Number.isFinite(minGap) ? round(minGap) : null,
    deviceCount: deviceBoxes.length,
  };
}

function sceneNodeBox(scene: SchematicScene, key: string) {
  const pos = scene.positions[key];
  const node = scene.nodes.find((n) => n.key === key);
  if (!pos || !node) return undefined;
  return { x: pos.x, y: pos.y, r: pos.x + node.size.w, b: pos.y + node.size.h };
}

export function railCheck(
  scene: SchematicScene,
  circuit: CircuitModel,
  expectation: CircuitExpectation,
) {
  const d = scene.layout.diagnostics;
  const search = d?.search;
  const { flat, byDomain } = normalizeRails(expectation.rails);
  const nameToNet = new Map<string, number>();
  for (const [id, name] of circuit.namedNets) {
    if (!nameToNet.has(name.toLowerCase())) nameToNet.set(name.toLowerCase(), id);
  }
  const violations: string[] = [];
  const rails: Array<Record<string, unknown>> = [];
  const mode = search?.railMode;
  const effective = search?.railModeEffective ?? {};
  const diagnosticsRails = search?.supplyRails ?? [];
  const diagnosticsByName = new Map(diagnosticsRails.map((r) => [r.name.toLowerCase(), r]));
  const diagnosticsAvailable = !!search && (Array.isArray(search.supplyRails) || Array.isArray(search.supplyDomains));
  const expectedDomains = expectation.domains ?? [];
  const actualDomainIds = new Set((search?.supplyDomains ?? []).map((dom) => dom.id));
  if (diagnosticsAvailable) {
    for (const domain of expectedDomains) {
      if (!actualDomainIds.has(domain)) violations.push(`missing expected domain ${domain}`);
    }
  }
  for (const name of expectation.notRails ?? []) {
    if (diagnosticsByName.has(name.toLowerCase())) {
      violations.push(`non-rail net ${name} classified as rail`);
    }
  }
  for (const name of expectation.distinctNets ?? []) {
    const matches = [...circuit.namedNets.values()].filter((n) => n.toLowerCase() === name.toLowerCase());
    if (matches.length === 0) violations.push(`distinct net expectation missing ${name}`);
  }
  const domainExpectations: Array<[string, ReturnType<typeof normalizeRails>["flat"]]> = [];
  if (Object.keys(byDomain).length > 0) {
    for (const [domain, railsExp] of Object.entries(byDomain)) domainExpectations.push([domain, railsExp]);
  } else {
    // A flat expectation applies to the single expected domain, or to the
    // only domain reported by the layout when domains were not specified.
    const domain = expectedDomains[0] ?? (search?.supplyDomains?.[0]?.id ?? "main");
    domainExpectations.push([domain, flat]);
  }
  // Effective rail mode keys are `<name>:<netId>`; build a netId lookup so
  // multi-colon or duplicated names never mask distributed mode.
  const effectiveByNet = new Map<number, string>();
  for (const [key, value] of Object.entries(effective)) {
    const tail = key.slice(key.lastIndexOf(":") + 1);
    const id = Number(tail);
    if (Number.isFinite(id)) effectiveByNet.set(id, String(value));
  }
  for (const [key, value] of Object.entries(effective)) {
    const id = Number(key);
    if (Number.isFinite(id) && !effectiveByNet.has(id)) effectiveByNet.set(id, String(value));
  }
  const flatMode = Object.keys(byDomain).length === 0;
  for (const [domain, railExp] of domainExpectations) {
    const domainInfo = search?.supplyDomains?.find((dom) => dom.id === domain);
    const fallbackDevices = diagnosticsAvailable
      ? []
      : (flatMode ? circuit.devices.map((d) => d.instanceName ?? String(d.id)) : []);
    const domainDevices = domainInfo?.devices ?? fallbackDevices;
    const boxes = domainDevices.map((key) => sceneNodeBox(scene, key)).filter(Boolean) as Array<{ x: number; y: number; r: number; b: number }>;
    const bodyMinY = boxes.length ? Math.min(...boxes.map((box) => box.y)) : undefined;
    const bodyMaxY = boxes.length ? Math.max(...boxes.map((box) => box.b)) : undefined;
    let bottomBusMax: number | undefined;
    for (const role of ["top", "bottom", "reference"] as const) {
      for (const railName of railExp[role] ?? []) {
        const netId = nameToNet.get(railName.toLowerCase());
        const reportedRail = diagnosticsByName.get(railName.toLowerCase());
        // Legacy layouts do not emit supply diagnostics. For the historical
        // control we still check geometry against expected roles, but mark
        // provenance as legacy-unknown instead of inventing a role match.
        const railInfo = reportedRail ?? (diagnosticsAvailable
          ? undefined
          : { role, provenance: [{ kind: "legacy-unknown", confidence: 0, detail: "no supply diagnostics in legacy layout" }], connections: 0 });
        const entry: Record<string, unknown> = {
          name: railName,
          domain,
          expectedRole: role,
          netId: netId ?? null,
          actualRole: railInfo?.role ?? null,
          actualDomain: diagnosticsAvailable
            ? (search?.supplyDomains?.find((dom) => dom.topRails.includes(netId ?? -1) || dom.bottomRails.includes(netId ?? -1) || dom.referenceRails.includes(netId ?? -1))?.id ?? null)
            : domain,
          provenance: railInfo?.provenance ?? [],
          connections: railInfo?.connections ?? 0,
          mode: mode ?? "legacy",
          diagnosticsAvailable,
        };
        if (netId === undefined) {
          violations.push(`rail ${railName} not found in circuit nets`);
          rails.push({ ...entry, applicable: false, pass: false });
          continue;
        }
        if (!railInfo) violations.push(`rail ${railName} not reported in diagnostics`);
        else if (reportedRail && reportedRail.role !== role) {
          violations.push(`rail ${railName} reported role ${reportedRail.role}, expected ${role}`);
        }
        const wrongDomain = (search?.supplyDomains ?? []).some((dom) => dom.id !== domain
          && (dom.topRails.includes(netId) || dom.bottomRails.includes(netId) || dom.referenceRails.includes(netId)));
        if (wrongDomain) violations.push(`rail ${railName} assigned to more than one domain`);
        const wire = scene.wires.get(netId);
        const mergedHorizontal = wire ? mergeSegments(collectAxisSegments(wire).horizontal) : [];
        const trackTotals = new Map<number, { length: number; segments: number; y: number }>();
        for (const seg of mergedHorizontal) {
          const current = trackTotals.get(seg.track) ?? { length: 0, segments: 0, y: seg.track };
          current.length += seg.end - seg.start;
          current.segments += 1;
          trackTotals.set(seg.track, current);
        }
        const busTrack = [...trackTotals.values()].sort((a, b) =>
          b.length - a.length || a.y - b.y,
        )[0];
        const busY = busTrack?.y;
        const busSegments = busTrack?.segments ?? 0;
        const horizontalSegments = mergedHorizontal.length;
        // Explicit distributed rails have no single global trunk; global
        // clearance is N/A there (requirement 6.3.3). Identity/role still
        // checked above and no bus/shell violations are emitted.
        const isDistributed = mode === "distributed" || effectiveByNet.get(netId) === "distributed";
        if (!isDistributed && busY === undefined) violations.push(`rail ${railName} has no horizontal wire bus`);
        let pass = !!railInfo && railInfo.role === role && (isDistributed || busY !== undefined);
        if (!isDistributed && busY !== undefined && busSegments !== 1) {
          pass = false;
          violations.push(`rail ${railName} has ${busSegments} global bus fragments at its bus track`);
        }
        if (busY !== undefined && bodyMinY !== undefined && bodyMaxY !== undefined && !isDistributed) {
          if (role === "top" && !(busY < bodyMinY)) {
            pass = false;
            violations.push(`top rail ${railName} y=${busY} is not above domain body y=${bodyMinY}`);
          }
          if (role === "bottom" && !(busY > bodyMaxY)) {
            pass = false;
            violations.push(`bottom rail ${railName} y=${busY} is not below domain body y=${bodyMaxY}`);
          }
          if (role === "bottom") {
            bottomBusMax = bottomBusMax === undefined ? busY : Math.max(bottomBusMax, busY);
          }
          if (role === "reference" && bottomBusMax !== undefined && !(busY > bottomBusMax)) {
            pass = false;
            violations.push(`reference rail ${railName} y=${busY} is not below bottom rails y=${bottomBusMax}`);
          }
        }
        // Power symbols: check any power node for this net sits outside the
        // domain device shell.
        let powerSymbolsOutside = true;
        let powerSymbols = 0;
        for (const node of scene.nodes) {
          if (node.kind !== "power") continue;
          const termNet = node.device?.terminals?.[0]?.netId;
          const parsedNet = Number(node.key.replace(/^[^:]+:/, ""));
          const nodeNet = termNet ?? (Number.isFinite(parsedNet) ? parsedNet : -1);
          if (nodeNet !== netId) continue;
          const box = sceneNodeBox(scene, node.key);
          if (!box) continue;
          powerSymbols++;
          if (!isDistributed && bodyMinY !== undefined && bodyMaxY !== undefined) {
            if (box.b > bodyMinY && box.y < bodyMaxY) powerSymbolsOutside = false;
          }
        }
        if (!isDistributed && !powerSymbolsOutside) {
          pass = false;
          violations.push(`power symbol for rail ${railName} overlaps domain device shell`);
        }
        rails.push({
          ...entry,
          applicable: !isDistributed,
          busY: busY ?? null,
          busSegments,
          horizontalSegments,
          bodyMinY: bodyMinY ?? null,
          bodyMaxY: bodyMaxY ?? null,
          clearance: busY !== undefined && bodyMinY !== undefined && bodyMaxY !== undefined
            ? round(role === "top" ? bodyMinY - busY : busY - bodyMaxY)
            : null,
          fragments: wire?.polylines.length ?? 0,
          powerSymbols,
          powerSymbolsOutside,
          pass,
        });
      }
    }
  }
  const pass = violations.length === 0;
  return {
    pass,
    violations,
    mode: mode ?? "legacy",
    railModeEffective: effective,
    rails,
  };
}

export function structuralCheck(scene: SchematicScene, expectation: CircuitExpectation) {
  const center = (key: string) => {
    const pos = scene.positions[key];
    const node = scene.nodes.find((n) => n.key === key);
    if (!pos || !node) return undefined;
    return { x: pos.x + node.size.w / 2, y: pos.y + node.size.h / 2 };
  };
  const principalAxisX = (key: string): number | undefined => {
    const pos = scene.positions[key];
    const node = scene.nodes.find((n) => n.key === key);
    if (!pos || !node || !node.device || !node.template) return undefined;
    const kind = node.device.kind;
    const pair = kind === "mos" || kind === "jfet_n" || kind === "jfet_p"
      ? ["D", "S"]
      : kind === "bjt_npn" || kind === "bjt_pnp"
        ? ["C", "E"]
        : ["PLUS", "MINUS"];
    const xs: number[] = [];
    for (const name of pair) {
      const local = pinForTerminal(node.device, name, node.template);
      if (!local) continue;
      const tp = transformPin(local, node.size.w, node.size.h, scene.orientations[key]);
      xs.push(pos.x + tp.dx);
    }
    if (!xs.length) return undefined;
    return xs.reduce((sum, x) => sum + x, 0) / xs.length;
  };
  const results: Array<Record<string, unknown>> = [];
  const violations: string[] = [];
  for (const structure of expectation.structures ?? []) {
    const members = structure.members.map((key) => ({ key, c: center(key) }));
    const missing = members.filter((m) => !m.c).map((m) => m.key);
    if (missing.length) {
      violations.push(`${structure.kind} missing devices [${missing.join(", ")}]`);
      results.push({ ...structure, found: false, pass: false, missing, violations: ["missing devices"] });
      continue;
    }
    const point = (key: string) => center(key)!;
    const structureViolations: string[] = [];
    const metrics: Record<string, unknown> = {};
    if (structure.kind === "differential-pair") {
      const [aKey, bKey] = structure.pairAxis ?? structure.members;
      const a = point(aKey);
      const b = point(bKey);
      const aAxisX = principalAxisX(aKey) ?? a.x;
      const bAxisX = principalAxisX(bKey) ?? b.x;
      const axisDeviation = Math.abs(a.y - b.y);
      metrics.pairDistanceX = round(Math.abs(aAxisX - bAxisX));
      metrics.axisDeviationPx = round(axisDeviation);
      if (axisDeviation > 1) structureViolations.push(`pair axis deviation ${round(axisDeviation)}px > 1px`);
      const tailKey = structure.members.find((k) => k !== aKey && k !== bKey);
      if (tailKey) {
        const tail = point(tailKey);
        const tailAxisX = principalAxisX(tailKey) ?? tail.x;
        const midX = (aAxisX + bAxisX) / 2;
        const tailOffset = Math.abs(tailAxisX - midX);
        metrics.tailKey = tailKey;
        metrics.tailOffsetPx = round(tailOffset);
        metrics.tailSideObserved = tail.y < a.y ? "top" : tail.y > a.y ? "bottom" : "same";
        if (tailOffset > 1) structureViolations.push(`tail offset ${round(tailOffset)}px > 1px`);
        if (structure.tailSide && metrics.tailSideObserved !== structure.tailSide) {
          structureViolations.push(`tail on ${metrics.tailSideObserved}, expected ${structure.tailSide}`);
        }
      }
    } else if (structure.kind === "current-mirror" || structure.kind === "cascode-mirror") {
      const cos = members.map((m) => m.c!);
      const ys = cos.map((c) => c.y);
      const xs = cos.map((c) => c.x);
      const rowSpread = Math.max(...ys) - Math.min(...ys);
      const xSpread = Math.max(...xs) - Math.min(...xs);
      const distinctRows = new Set(ys.map((y) => Math.round(y))).size;
      const maxDy = Math.max(...cos.flatMap((a) => cos.map((b) => Math.abs(a.y - b.y))));
      metrics.rowSpreadPx = round(rowSpread);
      metrics.xSpreadPx = round(xSpread);
      metrics.distinctRows = distinctRows;
      metrics.maxDyPx = round(maxDy);
      const allowedRows = structure.cascode ? 2 : 1;
      if (distinctRows > allowedRows) {
        structureViolations.push(`mirror members occupy ${distinctRows} rows > ${allowedRows}`);
      }
      // Mirrored branches may span many columns; each same-row adjacent
      // mirror member should stay within one symbol pitch (180 px).
      const maxAdjacentGap = Math.max(0, ...cos.map((c) => {
        const sameRow = cos.filter((other) => Math.abs(other.y - c.y) < 1)
          .map((other) => other.x).sort((a, b) => a - b);
        let gap = 0;
        for (let i = 1; i < sameRow.length; i++) gap = Math.max(gap, sameRow[i] - sameRow[i - 1]);
        return gap;
      }));
      metrics.maxSameRowXSpread = round(maxAdjacentGap);
      if (maxAdjacentGap > 180) {
        structureViolations.push(`mirror adjacent same-row gap ${round(maxAdjacentGap)}px > 180px`);
      }
    } else if (structure.kind === "cascode" || structure.kind === "stack") {
      for (let i = 1; i < members.length; i++) {
        if (!(members[i - 1].c!.y < members[i].c!.y - 1)) {
          structureViolations.push(`stack order ${members[i - 1].key} above ${members[i].key} not satisfied`);
        }
      }
    }
    if (structure.kind === "differential-pair") {
      const distances = members.flatMap((m, i) => members.slice(i + 1).map((n) => round(Math.hypot(m.c!.x - n.c!.x, m.c!.y - n.c!.y))));
      metrics.pairwiseDistances = distances;
    }
    if (structureViolations.length) violations.push(...structureViolations.map((v) => `${structure.kind} [${structure.members.join(",")}]: ${v}`));
    results.push({
      ...structure,
      found: true,
      pass: structureViolations.length === 0,
      metrics,
      violations: structureViolations,
    });
  }
  for (const stack of expectation.stacks ?? []) {
    const points = stack.map((key) => ({ key, c: center(key) }));
    const missing = points.filter((p) => !p.c).map((p) => p.key);
    const stackViolations: string[] = [];
    if (missing.length) stackViolations.push(`missing ${missing.join(", ")}`);
    else {
      for (let i = 1; i < points.length; i++) {
        if (!(points[i - 1].c!.y < points[i].c!.y - 1)) {
          stackViolations.push(`${points[i - 1].key} is not above ${points[i].key}`);
        }
      }
    }
    if (stackViolations.length) violations.push(...stackViolations.map((v) => `stack: ${v}`));
    results.push({
      kind: "stack",
      members: stack,
      found: missing.length === 0,
      pass: stackViolations.length === 0,
      metrics: {
        chainLength: stack.length,
        ySpanPx: missing.length ? null : round(Math.max(...points.map((p) => p.c!.y)) - Math.min(...points.map((p) => p.c!.y))),
      },
      violations: stackViolations,
    });
  }
  return {
    expectedCount: results.length,
    foundCount: results.filter((r) => r.found).length,
    pass: violations.length === 0,
    violations,
    structures: results,
  };
}

// ── Independent OP relation model ─────────────────────────────────────────

interface DeviceRef {
  key: string;
  kind: string;
  terminals: Array<{ name: string; netId: number }>;
  domain: string;
}

interface OpRelation {
  category: "local-orientation" | "branch-order" | "group-order";
  id: string;
  devices: string[];
  nets: number[];
  domain: string;
  expected: string;
  high: string;
  low: string;
}

function devicePrincipalPair(device: { kind: string; terminals: Array<{ name: string; netId: number }> }): [string, string] | undefined {
  switch (device.kind) {
    case "mos":
    case "jfet_n":
    case "jfet_p":
      return ["D", "S"];
    case "bjt_npn":
    case "bjt_pnp":
      return ["C", "E"];
    case "resistor":
    case "capacitor":
    case "inductor":
    case "voltage_source":
    case "current_source":
      return ["PLUS", "MINUS"];
    case "diode":
    case "zener":
    case "schottky": {
      const names = new Set(device.terminals.map((t) => t.name.toUpperCase()));
      return names.has("A") || names.has("K") ? ["A", "K"] : ["PLUS", "MINUS"];
    }
    default:
      return undefined;
  }
}

function netDomain(netId: number, name: string, railsByDomain: Map<string, Set<string>>): string | undefined {
  const lower = canonicalNet(name);
  for (const [domain, names] of railsByDomain) if (names.has(lower)) return domain;
  return undefined;
}

export function buildOpRelationModel(
  circuit: CircuitModel,
  hints: ElectricalLayoutHints | null,
  expectation: CircuitExpectation,
) {
  const exclusions: Record<string, number> = {
    "hints-unavailable": 0,
    "unmapped-terminal": 0,
    "same-net": 0,
    "equal-potentials": 0,
    "domain-mismatch": 0,
    "structural-pair": 0,
    "group-not-disjoint": 0,
    "non-principal-device": 0,
  };
  if (!hints || Object.keys(hints.nodes ?? {}).length === 0) {
    return {
      relations: [] as OpRelation[],
      exclusions,
      devicePotentials: new Map<string, { v: number; confidence: number }>(),
      voltsByNet: new Map<number, number>(),
    };
  }
  const canonicalHints = new Map<string, { voltage: number; confidence: number }>();
  for (const [name, hint] of Object.entries(hints.nodes)) {
    if (!Number.isFinite(hint.voltage)) continue;
    canonicalHints.set(canonicalNet(name), {
      voltage: hint.voltage,
      confidence: hint.confidence ?? 1,
    });
  }
  const nodeVoltages = new Map<number, { voltage: number; confidence: number }>();
  for (const [netId, name] of circuit.namedNets) {
    const hint = canonicalHints.get(canonicalNet(name));
    if (hint) nodeVoltages.set(netId, hint);
  }
  const { flat, byDomain } = normalizeRails(expectation.rails);
  const railsByDomain = new Map<string, Set<string>>();
  if (Object.keys(byDomain).length) {
    for (const [domain, rails] of Object.entries(byDomain)) {
      const set = new Set<string>();
      for (const list of [rails.top, rails.bottom, rails.reference]) {
        for (const name of list ?? []) set.add(canonicalNet(name));
      }
      railsByDomain.set(domain, set);
    }
  }
  const nameToNet = new Map<string, number>();
  for (const [id, name] of circuit.namedNets) nameToNet.set(canonicalNet(name), id);
  const devices: DeviceRef[] = circuit.devices.map((d) => {
    const key = d.instanceName ?? String(d.id);
    let domain: string | undefined;
    for (const t of d.terminals) {
      if (t.netId < 0) continue;
      const name = circuit.namedNets.get(t.netId) ?? "";
      if (Object.keys(byDomain).length) {
        domain = netDomain(t.netId, name, railsByDomain);
        if (domain) break;
      } else {
        for (const nameExp of [...(flat.top ?? []), ...(flat.bottom ?? []), ...(flat.reference ?? [])]) {
          if (canonicalNet(nameExp) === canonicalNet(name)) domain = expectation.domains?.[0] ?? "main";
        }
      }
    }
    if (!domain) domain = expectation.domains?.[0] ?? "main";
    return { key, kind: d.kind, terminals: d.terminals, domain };
  });
  const deviceByKey = new Map(devices.map((d) => [d.key, d]));
  const domainByDevice = new Map(devices.map((d) => [d.key, d.domain]));
  const devicePotentials = new Map<string, { v: number; confidence: number }>();
  for (const dev of devices) {
    const pair = devicePrincipalPair(dev);
    if (!pair) {
      exclusions["non-principal-device"]++;
      continue;
    }
    const t1 = dev.terminals.find((t) => t.name.toUpperCase() === pair[0]);
    const t2 = dev.terminals.find((t) => t.name.toUpperCase() === pair[1]);
    const v1 = t1 ? nodeVoltages.get(t1.netId) : undefined;
    const v2 = t2 ? nodeVoltages.get(t2.netId) : undefined;
    if (!v1 || !v2 || v1.confidence < 0.5 || v2.confidence < 0.5) {
      exclusions["unmapped-terminal"]++;
      continue;
    }
    devicePotentials.set(dev.key, {
      v: (v1.voltage + v2.voltage) / 2,
      confidence: Math.min(v1.confidence, v2.confidence),
    });
  }
  const relations: OpRelation[] = [];
  const structuralPairs = new Set<string>();
  for (const structure of expectation.structures ?? []) {
    if (structure.kind === "differential-pair" || structure.kind === "current-mirror") {
      const keys = structure.members;
      for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) {
        structuralPairs.add(keys[i] < keys[j] ? `${keys[i]}|${keys[j]}` : `${keys[j]}|${keys[i]}`);
      }
    }
  }
  for (const dev of devices) {
    const pair = devicePrincipalPair(dev);
    if (!pair) continue;
    const t1 = dev.terminals.find((t) => t.name.toUpperCase() === pair[0]);
    const t2 = dev.terminals.find((t) => t.name.toUpperCase() === pair[1]);
    if (!t1 || !t2) continue;
    if (t1.netId === t2.netId) {
      exclusions["same-net"]++;
      continue;
    }
    const v1 = nodeVoltages.get(t1.netId);
    const v2 = nodeVoltages.get(t2.netId);
    if (!v1 || !v2 || v1.confidence < 0.5 || v2.confidence < 0.5) continue;
    const diff = v1.voltage - v2.voltage;
    if (Math.abs(diff) <= deadband(v1.voltage, v2.voltage)) {
      exclusions["equal-potentials"]++;
      continue;
    }
    const highTerm = diff > 0 ? t1.name : t2.name;
    const lowTerm = diff > 0 ? t2.name : t1.name;
    relations.push({
      category: "local-orientation",
      id: `local:${dev.key}`,
      devices: [dev.key],
      nets: [t1.netId, t2.netId],
      domain: dev.domain,
      expected: `${highTerm} above ${lowTerm}`,
      high: highTerm,
      low: lowTerm,
    });
  }
  // Branch-order relations: pairs of devices sharing a non-rail net in the
  // same domain with decisive average principal potentials.
  const railNetIds = new Set<number>();
  for (const rails of [flat, ...Object.values(byDomain)]) {
    for (const name of [...(rails.top ?? []), ...(rails.bottom ?? []), ...(rails.reference ?? [])]) {
      const id = nameToNet.get(canonicalNet(name));
      if (id !== undefined) railNetIds.add(id);
    }
  }
  const netMembers = new Map<number, string[]>();
  for (const dev of devices) {
    for (const t of dev.terminals) {
      if (t.netId < 0 || railNetIds.has(t.netId)) continue;
      const list = netMembers.get(t.netId) ?? [];
      if (!list.includes(dev.key)) list.push(dev.key);
      netMembers.set(t.netId, list);
    }
  }
  const seenPairs = new Set<string>();
  for (const [net, members] of netMembers) {
    if (members.length < 2 || members.length > 8) continue;
    const sorted = [...members].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    for (let i = 0; i < sorted.length; i++) for (let j = i + 1; j < sorted.length; j++) {
      const ka = sorted[i];
      const kb = sorted[j];
      const pairKey = `${ka}|${kb}`;
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);
      const da = domainByDevice.get(ka);
      const db = domainByDevice.get(kb);
      if (da !== db) {
        exclusions["domain-mismatch"]++;
        continue;
      }
      if (structuralPairs.has(pairKey)) {
        exclusions["structural-pair"]++;
        continue;
      }
      const pa = devicePotentials.get(ka);
      const pb = devicePotentials.get(kb);
      if (!pa || !pb) {
        exclusions["unmapped-terminal"]++;
        continue;
      }
      if (Math.abs(pa.v - pb.v) <= deadband(pa.v, pb.v)) {
        exclusions["equal-potentials"]++;
        continue;
      }
      const upper = pa.v > pb.v ? ka : kb;
      const lower = upper === ka ? kb : ka;
      relations.push({
        category: "branch-order",
        id: `branch:${upper}>${lower}`,
        devices: [upper, lower],
        nets: [net],
        domain: da,
        expected: `${upper} above ${lower}`,
        high: upper,
        low: lower,
      });
    }
  }
  // Inter-group relations: average potential of disjoint expected groups in
  // the same domain; compare group mean center y.
  const groups = (expectation.structures ?? []).filter((s) => s.members.length >= 2);
  for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) {
    const ga = groups[i];
    const gb = groups[j];
    const overlap = ga.members.some((k) => gb.members.includes(k));
    if (overlap) {
      exclusions["group-not-disjoint"]++;
      continue;
    }
    const doms = new Set([...ga.members, ...gb.members].map((k) => domainByDevice.get(k)));
    if (doms.size !== 1) {
      exclusions["domain-mismatch"]++;
      continue;
    }
    const potentials = (group: ExpectedStructure) => {
      const values = group.members.map((k) => devicePotentials.get(k)).filter(Boolean) as Array<{ v: number; confidence: number }>;
      if (values.length !== group.members.length) return undefined;
      return {
        v: values.reduce((sum, x) => sum + x.v, 0) / values.length,
        confidence: Math.min(...values.map((x) => x.confidence)),
      };
    };
    const pa = potentials(ga);
    const pb = potentials(gb);
    if (!pa || !pb) {
      exclusions["unmapped-terminal"]++;
      continue;
    }
    if (Math.abs(pa.v - pb.v) <= deadband(pa.v, pb.v)) {
      exclusions["equal-potentials"]++;
      continue;
    }
    const high = pa.v > pb.v ? ga : gb;
    const low = high === ga ? gb : ga;
    relations.push({
      category: "group-order",
      id: `group:${high.kind}:${high.members.join(",")}>${low.kind}:${low.members.join(",")}`,
      devices: [...high.members, ...low.members],
      nets: [],
      domain: [...doms][0] ?? "main",
      expected: `${high.kind} group above ${low.kind} group`,
      high: high.members.join(","),
      low: low.members.join(","),
    });
  }
  return {
    relations,
    exclusions,
    devicePotentials,
    voltsByNet: new Map([...nodeVoltages.entries()].map(([id, value]) => [id, value.voltage])),
  };
}

function nodePinY(scene: SchematicScene, key: string, terminal: string): number | undefined {
  const node = scene.nodes.find((n) => n.key === key);
  const pos = scene.positions[key];
  if (!node || !pos || !node.device || !node.template) return undefined;
  const local = pinForTerminal(node.device, terminal, node.template);
  if (!local) return undefined;
  const p = transformPin(local, node.size.w, node.size.h, scene.orientations[key]);
  return pos.y + p.dy;
}

function nodeCenter(scene: SchematicScene, key: string): { x: number; y: number } | undefined {
  const node = scene.nodes.find((n) => n.key === key);
  const pos = scene.positions[key];
  if (!node || !pos) return undefined;
  return { x: pos.x + node.size.w / 2, y: pos.y + node.size.h / 2 };
}

export function evaluateOpRelations(
  scene: SchematicScene,
  model: ReturnType<typeof buildOpRelationModel>,
) {
  let localEvaluated = 0;
  let localViolations = 0;
  let branchEvaluated = 0;
  let branchViolations = 0;
  let groupEvaluated = 0;
  let groupViolations = 0;
  const details: Array<Record<string, unknown>> = [];
  for (const relation of model.relations) {
    let satisfied = false;
    let evaluable = true;
    if (relation.category === "local-orientation") {
      const yHigh = nodePinY(scene, relation.devices[0], relation.high);
      const yLow = nodePinY(scene, relation.devices[0], relation.low);
      if (yHigh === undefined || yLow === undefined) evaluable = false;
      else satisfied = yHigh < yLow - 1;
      if (evaluable) {
        localEvaluated++;
        if (!satisfied) localViolations++;
      }
    } else if (relation.category === "branch-order") {
      const a = nodeCenter(scene, relation.high);
      const b = nodeCenter(scene, relation.low);
      if (!a || !b) evaluable = false;
      else if (Math.abs(a.y - b.y) <= 1) satisfied = a.x < b.x - 1;
      else satisfied = a.y < b.y - 1;
      if (evaluable) {
        branchEvaluated++;
        if (!satisfied) branchViolations++;
      }
    } else {
      const highKeys = relation.high.split(",");
      const lowKeys = relation.low.split(",");
      const meanY = (keys: string[]) => {
        const centers = keys.map((k) => nodeCenter(scene, k));
        if (centers.some((c) => !c)) return undefined;
        return (centers as Array<{ x: number; y: number }>).reduce((sum, c) => sum + c.y, 0) / centers.length;
      };
      const yHigh = meanY(highKeys);
      const yLow = meanY(lowKeys);
      if (yHigh === undefined || yLow === undefined) evaluable = false;
      else satisfied = yHigh < yLow - 1;
      if (evaluable) {
        groupEvaluated++;
        if (!satisfied) groupViolations++;
      }
    }
    if (!evaluable) continue;
    details.push({
      category: relation.category,
      id: relation.id,
      expected: relation.expected,
      satisfied,
    });
  }
  return {
    fixedDenominator: {
      local: localEvaluated,
      branch: branchEvaluated,
      group: groupEvaluated,
      total: localEvaluated + branchEvaluated + groupEvaluated,
    },
    numeratorViolations: {
      local: localViolations,
      branch: branchViolations,
      group: groupViolations,
      total: localViolations + branchViolations + groupViolations,
    },
    violationsByCategory: {
      "local-orientation": localViolations,
      "branch-order": branchViolations,
      "group-order": groupViolations,
    },
    exclusions: model.exclusions,
    details,
  };
}

export function emptyOpEvaluation(exclusions: Record<string, number> = {}) {
  return {
    fixedDenominator: { local: 0, branch: 0, group: 0, total: 0 },
    numeratorViolations: { local: 0, branch: 0, group: 0, total: 0 },
    violationsByCategory: { "local-orientation": 0, "branch-order": 0, "group-order": 0 },
    exclusions,
    details: [] as Array<Record<string, unknown>>,
  };
}
