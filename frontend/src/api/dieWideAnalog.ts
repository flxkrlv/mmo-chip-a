/**
 * dieWideAnalog.ts — Die-wide analog device collection and export.
 *
 * Collects all analog devices across every cell type on a die,
 * matches terminals to die-level wires via segment-rectangle intersection,
 * and generates CDL/Spectre.
 *
 * ── Device detection architecture ─────────────────────────────────
 * Each device kind defines its terminal-to-layout-layer mapping in
 * DEVICE_TERMINAL_DEFS.  The resolveDeviceContacts() function then
 * handles all matching uniformly:
 *
 *   • point-in-shape: contact center must fall inside a layer shape
 *   • priority: for overlapping layers (BJT emitter⊂base), lowest
 *     priority number wins  (E=0, C=1, B=2)
 *   • shared layers: when two terminals map to the same layer (MOS
 *     D+S both on "diffusion"), contacts are round-robined among them
 *   • bulk exclusion (MOS): a contact on nwell/pwell counts as B only
 *     when it is NOT also on diffusion or polysilicon
 *   • no bbox gating: all contacts in the cell type are considered;
 *     well-cross contamination is harmless because all devices in the
 *     same well share the same bulk potential
 *
 * Adding a new device kind: just add a TerminalDef[] to DEVICE_TERMINAL_DEFS.
 */

import type {
  AnalogDevice, AnnotationNet, Cell, CellType,
  DeviceGeometryMOS, DeviceKind, DieAnnotations, IOPin,
  LayerShape, SpiceConfig, WireLayer,
} from "shared";
import { extractMarkedDevices, detectMOSFromLayers, consumeSegmentShapes, mergeMetalConnectedTerminals, resolveDeviceContacts, applyBulkHeuristic, applySourceOverride, propagateMultiFingerDS } from "../lib/extraction/simpleAnalog";
import { CellTypeDeviceCache, extractDevicesForCellType, computeCellTypeHash, fnv1a64 } from "../lib/extraction/deviceCache";
import { runChunked, type ChunkedRunnerOptions } from "../lib/extraction/chunkedRunner";
import { applyOrientation, polygonBounds } from "../lib/geometry";
import { isClipperLoaded } from "../lib/extraction/clipper";
import { generateSpiceNetlist } from "../lib/export/spice";
import { ercDeviceTarget } from "../lib/erc/rules";
import type { ErcReportedFinding, ExtractionWarning } from "../lib/erc/types";
import { matchOrCreateDevice, reconcileWithLiveDevices, compactFingerprints, setLegacyOverrides, getLegacyOverrides, clearLegacyOverrides, getDeviceRecord } from "../state/deviceRegistry";
import {
  collectUsedNameNumbers,
  getActiveProjectDieId,
  getAnalogNamesVersion,
  isProjectNamesLoaded,
  nextFreeInstanceName,
  setProjectDeviceName,
  syncLiveProjectDevices,
  validateProjectDeviceName,
} from "../state/analogDeviceNames";

// ═════════════════════════════════════════════════════════════════
// Wire-to-terminal matching
// ═════════════════════════════════════════════════════════════════

/** Check if any wire segment passes within `tol` px of a point. */
function matchWireToPoint(
  nets: AnnotationNet[],
  px:number, py:number, tol:number,
  netIdMap: Map<string,number>,
  nextId: {v:number},
  allowedLayer?: WireLayer,
): number|null {
  const tol2 = tol*tol;
  for (const net of nets) {
    for (const edge of net.edges) {
      const a = net.nodes.find(n=>n.id===edge.from);
      const b = net.nodes.find(n=>n.id===edge.to);
      if (!a||!b) continue;
      // Layer check: if allowedLayer is set and edge has a defined layer,
      // it must match.  Undefined layer (legacy) is allowed regardless.
      if (allowedLayer && edge.layer && edge.layer !== allowedLayer) continue;
      const dx=b.x-a.x, dy=b.y-a.y;
      const len2=dx*dx+dy*dy;
      let t = len2===0 ? 0 : ((px-a.x)*dx+(py-a.y)*dy)/len2;
      t = Math.max(0,Math.min(1,t));
      const cx=a.x+t*dx, cy=a.y+t*dy;
      const dist2 = (cx-px)*(cx-px)+(cy-py)*(cy-py);
      if (dist2 <= tol2) {
        if (!netIdMap.has(net.id)) netIdMap.set(net.id, nextId.v++);
        return netIdMap.get(net.id)!;
      }
    }
  }
  return null;
}

// ═════════════════════════════════════════════════════════════════
// Device extraction (marker + well-based)
// ═════════════════════════════════════════════════════════════════
// MOS is well-based only (nwell/pwell + diffusion + polysilicon).
// BJT, resistor, capacitor, diode are marker-based.

export function extractAnalogDevicesFromCellType(
  cellType: CellType, umPerPx: number,
): AnalogDevice[] {
  if (!cellType.layers || Object.keys(cellType.layers).length === 0) return [];
  const marker = extractMarkedDevices(cellType.layers, cellType.id, umPerPx);
  const well = detectMOSFromLayers(cellType.layers, cellType.id, umPerPx);
  const all = [...well, ...marker];
  mergeMetalConnectedTerminals(all, cellType.layers as Record<string, LayerShape[]>);

  // ── Build ctLayers with injected segment shapes ────────────────
  // resolveDeviceContacts needs the Clipper2 diffusion segments so it
  // can match D/S contacts to the correct segment polygon (shapeIds).
  // Without injection, the segment shapes aren't visible and contacts
  // landing on them won't resolve to the right terminal.
  // This is the same injection the die-level pipeline does per-instance.
  const ctLayersBase = cellType.layers as Record<string, LayerShape[] | undefined>;
  const segShapeIds = new Set<string>();
  const allSegShapes: LayerShape[] = [];
  for (const dev of all) {
    if (dev.id.startsWith("mos_well_")) {
      for (const s of consumeSegmentShapes(dev.id)) {
        if (!segShapeIds.has(s.id)) {
          segShapeIds.add(s.id);
          allSegShapes.push(s);
        }
      }
    }
  }
  const ctLayers = allSegShapes.length > 0
    ? {
        ...ctLayersBase,
        diffusion: [
          ...((ctLayersBase.diffusion ?? []) as LayerShape[]),
          ...allSegShapes,
        ],
      }
    : ctLayersBase;

  // Resolve contact-to-terminal mapping for every device.
  // This populates _termPoints used by both RE Cell and die viewer overlays.
  // At cell level (cx=0,cy=0) — the die-level pipeline re-resolves with
  // the instance offset, but terminal NAMES are identical.
  for (const dev of all) {
    const { termPoints } = resolveDeviceContacts(dev, ctLayers, 0, 0);
    (dev as any)._termPoints = termPoints;
  }

  // ── D/S assignment: bulk heuristic, then force SOURCE override ──
  // Priority: force SOURCE > bulk heuristic > default "S/D".
  // Run bulk heuristic FIRST so source override can correct any
  // mis-assignment if the user explicitly marked a contact.
  applyBulkHeuristic(all);
  const forcedSourceSet = cellType.forcedSourceContacts?.length
    ? new Set(cellType.forcedSourceContacts)
    : undefined;
  applySourceOverride(all, forcedSourceSet);
  // Propagate across multi-finger groups (S/D always alternate)
  propagateMultiFingerDS(all);

  // ── Deduplicate instance names for the per-cell view ─────────────
  // Multi-finger MOS devices emit N sub-devices with the SAME
  // `instanceName` (e.g. `M_1`, `M_1`, `M_1`, `M_1` — the counter advances
  // once per physical transistor, not per finger). Without dedup the
  // canvas would paint the same label on every finger and the right
  // panel would show four identical rows.
  //
  // The dedup scheme matches the netlist2svg format pass exactly: the
  // first occurrence keeps its bare name (`M_1`); subsequent collisions
  // get `_1`, `_2`, … appended. Order is preserved so canvas labels and
  // the schematic view agree on which device is `M_1_1` vs `M_1_2`.
  {
    const used = new Set<string>();
    for (const d of all) {
      const base = d.instanceName ?? d.id.slice(0, 8);
      let unique = base;
      let c = 1;
      while (used.has(unique)) {
        unique = `${base}_${c++}`;
      }
      used.add(unique);
      if (unique !== d.instanceName) {
        d.instanceName = unique;
      }
    }
  }

  // ── Compute position-based cell-level key + template UUID ─────────
  // The position key is a *fingerprint* used by the device registry to
  // re-attach the same UUID to this device across re-extractions (with
  // a small tolerance for internal layer edits). For multi-finger MOS the
  // fingerprint is anchored on the gate poly centroid (_gateAnchor), not
  // the diffusion body, so each finger has a unique fingerprint.
  //
  // The UUID assigned here is the *template UUID* — it identifies the
  // device in the cell type. It is used by Cell RE for override storage
  // (overrides are shared across all instances of the same cell type by
  // default). The die-level pipeline creates a separate per-instance UUID
  // in `collectDieWideAnalogDevices` so each cell instance gets its own
  // identity and instance name.
  for (const d of all) {
    const anchor = (d as any)._gateAnchor as { x: number; y: number } | undefined;
    const bxc = anchor ? Math.round(anchor.x * 100) : d.bbox ? Math.round((d.bbox.x + d.bbox.width / 2) * 100) : 0;
    const byc = anchor ? Math.round(anchor.y * 100) : d.bbox ? Math.round((d.bbox.y + d.bbox.height / 2) * 100) : 0;
    const typeTag = d.kind === "mos" ? `:${(d.geometry as DeviceGeometryMOS).mosType}` : "";
    const fingerprint = `${d.kind}:${bxc}:${byc}${typeTag}`;
    (d as any)._cellLevelKey = fingerprint;
    const legacyOverrides = getLegacyOverrides();
    const legacy = legacyOverrides?.[cellType.id]?.[fingerprint];
    const { uuid: templateUuid } = matchOrCreateDevice(fingerprint, legacy);
    (d as any)._templateUuid = templateUuid;
    // Deterministic template identity, derived from the cell type's layer shape
    // ids (marker / well+diffusion+gate). Stable across re-extraction, ZIP
    // round-trips and layer nudges — unlike the position-based fingerprint.
    const deviceAnchor = (d as any)._deviceAnchor as string | undefined;
    (d as any)._templateId = deviceAnchor ?? fingerprint;
  }

  return all;
}

// ═════════════════════════════════════════════════════════════════
// Device-level warnings
// ═════════════════════════════════════════════════════════════════

/**
 * Detect device-level electrical warnings: shorted pins,
 * polarity mismatches, floating terminals, dummy passives.
 */
function detectDeviceWarnings(
  devices: AnalogDevice[],
  namedNets: Map<number, string>,
  spiceConfig?: SpiceConfig,
): ExtractionWarning[] {
  const w: ExtractionWarning[] = [];

  // Resolve power net ids by name
  const vddNames = [
    spiceConfig?.vdd ?? "VDD",
    "VCC", "vcc", "VDD", "vdd",
  ];
  const gndNames = [
    spiceConfig?.gnd ?? "GND",
    "VSS", "vss", "GND", "gnd",
  ];

  function netName(id: number): string {
    return namedNets.get(id) ?? `NET${id}`;
  }

  for (const d of devices) {
    const inst = d.instanceName ?? d.id;
    const terms = new Map(d.terminals.map((t) => [t.name, t]));
    const report = (rule: string, text: string) => w.push({ ruleId: `analog.${rule}`, text, device: d });

    // ── Helper: short check ──────────────────────────────
    function isShort(nameA: string, nameB: string): boolean {
      const a = terms.get(nameA);
      const b = terms.get(nameB);
      return a !== undefined && b !== undefined && a.netId === b.netId;
    }

    // ── 2T devices (resistor, capacitor) ─────────────────
    if (d.kind === "resistor" || d.kind === "capacitor") {
      if (isShort("PLUS", "MINUS")) {
        report(`${d.kind}-short`, `[INFO] ${inst} (${d.kind}): both pins shorted — dummy ${d.kind}`);
      }
      continue;
    }

    // ── Diode ────────────────────────────────────────────
    if (d.kind === "diode" || d.kind === "zener" || d.kind === "schottky") {
      if (isShort("PLUS", "MINUS")) {
        report("diode-short", `[WARN] ${inst} (${d.kind}): anode=PLUS and cathode=MINUS are shorted`);
      }
      continue;
    }

    // ── BJT ──────────────────────────────────────────────
    if (d.kind === "bjt_npn" || d.kind === "bjt_pnp") {
      const bjtType = (d.geometry as any).bjtType ?? "unknown";

      // C=E → error (shorted transistor)
      if (isShort("C", "E")) {
        report("bjt-ce-short", `[WARN] ${inst} (${d.kind}): collector and emitter shorted (same net ${netName(terms.get("C")!.netId)})`);
      }

      // E=B → strange (diode-connected is C=B, which is normal)
      if (isShort("E", "B")) {
        report("bjt-eb-short", `[WARN] ${inst} (${d.kind}): emitter and base shorted (same net ${netName(terms.get("E")!.netId)})`);
      }

      // Polarity
      const eNet = terms.get("E")?.netId;
      if (eNet != null) {
        const eName = netName(eNet);
        if (bjtType === "npn" && vddNames.includes(eName)) {
          report("bjt-emitter-supply", `[WARN] ${inst} (NPN): emitter on VDD (${eName}) — will not work`);
        }
        if (bjtType === "pnp" && gndNames.includes(eName)) {
          report("bjt-emitter-supply", `[WARN] ${inst} (PNP): emitter on GND (${eName}) — will not work`);
        }
      }

      // Floating base
      const bNet = terms.get("B")?.netId;
      if (bNet != null && bNet >= 2000) {
        report("bjt-floating-base", `[INFO] ${inst} (${d.kind}): base is floating (no connection)`);
      }

      continue;
    }

    // ── MOS ──────────────────────────────────────────────
    if (d.kind === "mos") {
      const mosType = (d.geometry as any).mosType ?? "unknown";

      // D=S → shorted transistor
      if (isShort("D", "S")) {
        report("mos-ds-short", `[WARN] ${inst} (${mosType.toUpperCase()}): drain and source shorted (same net ${netName(terms.get("D")!.netId)})`);
      }

      // D=B — we don't reliably know which is D vs S, so this might
      // actually be source=bulk (normal). Flag as INFO only.
      if (isShort("D", "B")) {
        report("mos-drain-bulk", `[INFO] ${inst} (${mosType.toUpperCase()}): D and bulk shorted (same net ${netName(terms.get("D")!.netId)}) — may be normal (source=bulk)`);
      }

      // Polarity: both D and S on the same supply suggests wrong type
      const dNet = terms.get("D")?.netId;
      const sNet = terms.get("S")?.netId;
      if (dNet != null && sNet != null && dNet === sNet) {
        const bothName = netName(dNet);
        if (mosType === "nmos" && (vddNames.includes(bothName))) {
          report("mos-rail-polarity", `[WARN] ${inst} (NMOS): both D and S on VDD (${bothName}) — possibly wrong type (should be PMOS?)`);
        }
        if (mosType === "pmos" && (gndNames.includes(bothName))) {
          report("mos-rail-polarity", `[WARN] ${inst} (PMOS): both D and S on GND (${bothName}) — possibly wrong type (should be NMOS?)`);
        }
      }

      // D/S not resolved (default positional, "S/D" shown)
      if ((d as any)._dsResolved !== true) {
        report("mos-unresolved-ds", `[INFO] ${inst} (${mosType.toUpperCase()}): D/S not resolved — defaulting to positional assignment. Use force SOURCE or bulk connection to assign.`);
      }

      // Floating gate
      const gNet = terms.get("G")?.netId;
      if (gNet != null && gNet >= 2000) {
        report("mos-floating-gate", `[INFO] ${inst} (${mosType.toUpperCase()}): gate is floating (no connection)`);
      }

      continue;
    }
  }

  return w;
}

// ═════════════════════════════════════════════════════════════════
// Main collection
// ═════════════════════════════════════════════════════════════════

export interface DieWideAnalogResult {
  devices: AnalogDevice[];
  /** netId → human-readable name (from IO pins and pin labels) */
  namedNets: Map<number, string>;
  /** Annotation-net UUID → numerical netId used in devices' terminals. */
  netIdMap: Map<string, number>;
  /** Warnings (unconnected terminals, auto-connected bulk, etc.) */
  warnings: string[];
  ercFindings: ErcReportedFinding[];
  /** Net IDs that correspond to die-level IO pins (from ann.pins) */
  ioNetIds: Set<number>;
}

// ── Module-level full result cache ──────────────────────────
// Caches the DieWideAnalogResult keyed by a structural hash of annotations.
// This makes ALL callers (synchronous + async) return instantly on re-render
// when nothing structurally changed. The cache is invalidated when any
// annotation (cellType layers, cells, nets, pins, umPerPx) changes.
let _fullResultKey: string | null = null;
let _fullResult: DieWideAnalogResult | null = null;

const clipperWarning: ExtractionWarning = {
  ruleId: "integrity.clipper-unavailable",
  text: "Clipper2 is not loaded — polysilicon gate net grouping uses shapeId-only " +
    "fallback. Connected poly shapes may not share a gate net. " +
    "Reload the page if Clipper was expected to be available."
};

function _computeResultKey(
  ann: DieAnnotations,
  umPerPx: number,
  spiceConfig?: SpiceConfig,
): string {
  const ctKeys = (ann.cellTypes ?? [])
    .map((ct) => computeCellTypeHash(ct.id, ct.layers as Record<string, LayerShape[] | undefined> | undefined, umPerPx))
    .sort()
    .join(",");
  const cellsKey = (ann.cells ?? [])
    .map((c) => `${c.id}:${c.cellTypeId}:${c.x ?? 0}:${c.y ?? 0}:fv:${!!c.flippedV}:fh:${!!c.flippedH}:r:${c.rotation ?? 0}`)
    .join("|");
  const spiceKey = spiceConfig ? `${spiceConfig.vdd ?? ""}|${spiceConfig.gnd ?? ""}` : "";
  // Include net GEOMETRY (not just counts): moving a wire endpoint away from a
  // device electrode leaves node/edge counts unchanged but must invalidate the
  // cached result so the terminal re-resolves to a fresh (unconnected) net and
  // the red "unconnected" glow appears immediately, without a page reload.
  const netContentKey = (ann.nets ?? [])
    .map(n => {
      const nodes = n.nodes.map(nd => `${Math.round(nd.x)},${Math.round(nd.y)}`).join(";");
      const edges = n.edges.map(e => `${e.from}>${e.to}:${e.layer ?? ""}`).join(";");
      return `${n.id}[${nodes}][${edges}]`;
    })
    .join("|");
  const data = JSON.stringify({
    ctH: ctKeys,
    ck: cellsKey,
    nc: netContentKey,
    pc: ann.pins?.length ?? 0,
    u: umPerPx,
    s: spiceKey,
    clipper: isClipperLoaded(),
    // The active project owns the name store; two projects with identical
    // annotations (e.g. copies) must never share a cached named result.
    proj: getActiveProjectDieId(),
    // Names change independently of annotations (load / rename / auto-assign),
    // so the version is part of the key.
    nv: getAnalogNamesVersion(),
  });
  const bytes = new TextEncoder().encode(data);
  return fnv1a64(bytes);
}

export function collectDieWideAnalogDevices(
  annotations: DieAnnotations,
  umPerPx: number = 1.0,
  _spiceConfig?: SpiceConfig,
  deviceCache?: CellTypeDeviceCache,
  bottomMetalLayer?: string,
): DieWideAnalogResult {
  const ann = annotations as DieAnnotations;

  // Full result cache: return immediately if annotations haven't structurally changed.
  // This makes all sync callers (8+ on the page) take 0ms on re-render.
  const key = _computeResultKey(ann, umPerPx, _spiceConfig);
  if (_fullResultKey === key && _fullResult !== null) {
    return _fullResult!;
  }
  const allDevices: AnalogDevice[] = [];
  const nets = ann.nets ?? [];

  const cells = ann.cells ?? [];
  const instancesByCt = new Map<string, Cell[]>();
  for (const cell of cells) {
    const list = instancesByCt.get(cell.cellTypeId) ?? [];
    list.push(cell);
    instancesByCt.set(cell.cellTypeId, list);
  }

  const warnings: ExtractionWarning[] = isClipperLoaded() ? [] : [{ ...clipperWarning }];

  const netIdMap = new Map<string, number>();
  const nextNetId = { v: 100 };
  const cellNetCache = new Map<string, number>();
  const perCtDevices = new Map<string, { cellType: CellType; devices: AnalogDevice[] }>();
  const counters: Record<string,number> = {};
  const pref: Record<string,string> = {
    bjt_npn:"Q",bjt_pnp:"Q",mos:"M",resistor:"R",capacitor:"C",diode:"D",
    jfet_n:"J",jfet_p:"J",unknown:"X",
  };

  const shared: CellTypeProcessingShared = { allDevices, counters, netIdMap, nextNetId, cellNetCache, warnings, perCtDevices, bottomMetalLayer: bottomMetalLayer ?? "metal1" };

  for (const ct of ann.cellTypes) {
    const instanceList = instancesByCt.get(ct.id)??[];
    if (instanceList.length===0) continue;
    _processOneCellType(ct, instanceList, nets, umPerPx, _spiceConfig, deviceCache, pref, shared);
  }

  const result = _finishDieWidePipeline(ann, allDevices, netIdMap, nextNetId, nets, warnings, _spiceConfig);

  _fullResultKey = key;
  _fullResult = result;

  return result;
}

interface CellTypeProcessingShared {
  allDevices: AnalogDevice[];
  counters: Record<string, number>;
  netIdMap: Map<string, number>;
  nextNetId: { v: number };
  cellNetCache: Map<string, number>;
  warnings: ExtractionWarning[];
  perCtDevices: Map<string, { cellType: CellType; devices: AnalogDevice[] }>;
  bottomMetalLayer: string;
}

function _processOneCellType(
  ct: CellType,
  instanceList: Cell[],
  nets: AnnotationNet[],
  umPerPx: number,
  spiceConfig: SpiceConfig | undefined,
  deviceCache: CellTypeDeviceCache | undefined,
  pref: Record<string, string>,
  shared: CellTypeProcessingShared,
): void {
  let ctDevices: AnalogDevice[];
  try {
    if (deviceCache) {
      ctDevices = extractDevicesForCellType(ct, umPerPx, deviceCache, extractAnalogDevicesFromCellType);
    } else {
      ctDevices = extractAnalogDevicesFromCellType(ct, umPerPx);
    }
  } catch(e) { console.warn(`extractAnalogDevicesFromCellType("${ct.name}") failed:`,e); return; }
  if (ctDevices.length===0) return;
  shared.perCtDevices.set(ct.id, { cellType: ct, devices: ctDevices });

  try {
  const { allDevices, counters, netIdMap, nextNetId, cellNetCache, warnings } = shared;

  for (let inst=0; inst<instanceList.length; inst++) {
    const instCell = instanceList[inst];
    for (const dev of ctDevices) {
      const prefx = pref[dev.kind]??"X";
      counters[prefx] = (counters[prefx]??0) + 1;
      const instName = `${prefx}${counters[prefx]}`;
      const cx = instCell?.x??0, cy = instCell?.y??0;

      const worldBbox: typeof dev.bbox | undefined = (() => {
        if (!dev.bbox) return undefined;
        const cw = ct.cropRect.width || 1;
        const ch = ct.cropRect.height || 1;
        const corners: { x: number; y: number }[] = [
          { x: dev.bbox.x, y: dev.bbox.y },
          { x: dev.bbox.x + dev.bbox.width, y: dev.bbox.y },
          { x: dev.bbox.x + dev.bbox.width, y: dev.bbox.y + dev.bbox.height },
          { x: dev.bbox.x, y: dev.bbox.y + dev.bbox.height },
        ].map((p) => applyOrientation(p, instCell, cw, ch));
        const ob = polygonBounds(corners);
        return ob
          ? { ...ob, x: ob.x + cx, y: ob.y + cy }
          : { ...dev.bbox, x: dev.bbox.x + cx, y: dev.bbox.y + cy };
      })();

      // Prefer the segment shapes carried on the device (survives the cell-type
      // device cache). Fall back to the global cache for older callers.
      const segShapes = ((dev as any)._segmentShapes as LayerShape[] | undefined) ?? consumeSegmentShapes(dev.id);
      const layersWithSegs = segShapes.length > 0
        ? {
            ...ct.layers,
            diffusion: [
              ...((ct.layers as Record<string, LayerShape[] | undefined>).diffusion ?? []),
              ...segShapes,
            ],
          } as Record<string, LayerShape[] | undefined>
        : (ct.layers as Record<string, LayerShape[] | undefined>);

      const { termPoints: rawTermPoints, termContacts: rawTermContacts } = resolveDeviceContacts(
        dev, layersWithSegs, cx, cy,
      );

      const cw = ct.cropRect.width || 1;
      const ch = ct.cropRect.height || 1;
      const orientPoint = <T extends { x: number; y: number }>(p: T): T => ({
        ...p,
        x: applyOrientation({ x: p.x - cx, y: p.y - cy }, instCell, cw, ch).x + cx,
        y: applyOrientation({ x: p.x - cx, y: p.y - cy }, instCell, cw, ch).y + cy,
      });
      const termPoints = rawTermPoints.map(orientPoint);
      const termContacts = rawTermContacts.map((arr) => arr.map(orientPoint));

      const matchedTerms = dev.terminals.map((t,ti)=>{
        if (dev.kind === "mos" && t.name === "B") {
          // 1. If a wire is drawn to the bulk contact (well tap), use THAT net —
          //    never force the bulk to a supply when the user wired it elsewhere.
          for (const cp of termContacts[ti]) {
            const wid = matchWireToPoint(nets, cp.x, cp.y, cp.tol ?? 10, netIdMap, nextNetId, shared.bottomMetalLayer as WireLayer);
            if (wid != null) return { ...t, netId: wid };
          }
          // 2. Nothing connected to the bulk → default to the supply rail
          //    (GND for NMOS, VDD for PMOS).
          const mosType = (dev.geometry as DeviceGeometryMOS)?.mosType;
          const vddNames = [spiceConfig?.vdd ?? "VDD", "VCC", "vcc", "VDD", "vdd"];
          const gndNames = [spiceConfig?.gnd ?? "GND", "VSS", "vss", "GND", "gnd"];
          const targetNames = mosType === "pmos" ? vddNames : gndNames;
          const supplyName = targetNames[0];
          let foundNetId: number | null = null;
          for (const n of nets) {
            if (n.name && targetNames.includes(n.name)) {
              if (!netIdMap.has(n.id)) netIdMap.set(n.id, nextNetId.v++);
              foundNetId = netIdMap.get(n.id)!;
              break;
            }
          }
          if (foundNetId == null) {
            for (const n of nets) {
              if (!n.name) continue;
              const lo = n.name.toLowerCase().replace(/[^a-z0-9]/g, "");
              if (targetNames.some(t => lo === t.toLowerCase().replace(/[^a-z0-9]/g, ""))) {
                if (!netIdMap.has(n.id)) netIdMap.set(n.id, nextNetId.v++);
                foundNetId = netIdMap.get(n.id)!;
                break;
              }
            }
          }
          warnings.push({
            ruleId: "analog.mos-auto-bulk",
            instanceName: instName,
            text: `[INFO] ${instName} (${mosType.toUpperCase()}): bulk not connected — auto-connected to global ${supplyName}`
          });
          if (foundNetId != null) {
            return {...t, netId: foundNetId};
          }
          let freshId = netIdMap.get(`_global_${supplyName}`);
          if (freshId == null) {
            freshId = nextNetId.v++;
            netIdMap.set(`_global_${supplyName}`, freshId);
          }
          return {...t, netId: freshId};
        }
        if (t.netId < 0) {
          const fresh = 2000 + allDevices.length*10 + ti;
          return {...t, netId: fresh};
        }
        const cacheKey = `${instCell.id}:${t.netId}`;
        const cachedDieNet = cellNetCache.get(cacheKey);
        if (cachedDieNet !== undefined) {
          return {...t, netId: cachedDieNet};
        }
        const contacts = termContacts[ti];
        for (const cp of contacts) {
          const wid = matchWireToPoint(nets, cp.x, cp.y, cp.tol ?? 10, netIdMap, nextNetId, shared.bottomMetalLayer as WireLayer);
          if (wid!=null) {
            cellNetCache.set(cacheKey, wid);
            return {...t, netId: wid};
          }
        }
        const fresh = 2000 + allDevices.length*10 + ti;
        cellNetCache.set(cacheKey, fresh);
        return {...t, netId: fresh};
      });

      const templateUuid = (dev as any)._templateUuid as string | undefined;
      const templateId = (dev as any)._templateId as string | undefined;
      const cellLevelKey = (dev as any)._cellLevelKey as string ?? "unknown:0:0";
      const instanceFingerprint = `${cellLevelKey}:${instCell.id}`;
      const dieLevelKey = `${instCell.id}:${cellLevelKey}`;
      const templateRecord = templateUuid ? getDeviceRecord(templateUuid) : null;
      const seedOverride = templateRecord?.overrides;
      const result = matchOrCreateDevice(instanceFingerprint, seedOverride);
      const devUuid = result.uuid;
      // Deterministic per-instance identity: the cell-level anchor plus the
      // stable cell-instance id. Used to key the per-project name store.
      const instanceId = templateId ? `${templateId}@${instCell.id}` : undefined;

      allDevices.push({
        ...dev, instanceName: instName, terminals: matchedTerms, bbox: worldBbox,
        _termPoints: termPoints, _cellId: instCell.id, _cellBbox: dev.bbox,
        _cellLevelKey: cellLevelKey, _dieLevelKey: dieLevelKey,
        _templateUuid: templateUuid, _uuid: devUuid,
        _templateId: templateId, _instanceId: instanceId,
      } as any);
    }
  }
  } catch(e) { console.warn(`_processOneCellType("${ct.name}") instance processing failed:`,e); }
}

function _finishDieWidePipeline(
  ann: DieAnnotations,
  allDevices: AnalogDevice[],
  netIdMap: Map<string, number>,
  nextNetId: { v: number },
  nets: AnnotationNet[],
  warnings: ExtractionWarning[],
  spiceConfig?: SpiceConfig,
): DieWideAnalogResult {
  const namedNets = new Map<number, string>();
  for (const aNet of nets) {
    const spiceId = netIdMap.get(aNet.id);
    if (spiceId != null && aNet.name) {
      namedNets.set(spiceId, aNet.name);
    }
  }
  const ioNetIds = new Set<number>();
  const pins = ann.pins ?? [];
  for (const pin of pins) {
    const netId = matchWireToPoint(nets, pin.x, pin.y, 10, netIdMap, nextNetId);
    if (netId != null) {
      ioNetIds.add(netId);
      if (!namedNets.has(netId)) namedNets.set(netId, pin.name);
    }
  }
  for (const [key, id] of netIdMap) {
    if (key.startsWith("_global_")) {
      const name = key.slice("_global_".length);
      if (!namedNets.has(id)) namedNets.set(id, name);
    }
  }
  applyBulkHeuristic(allDevices);
  propagateMultiFingerDS(allDevices);
  for (const d of allDevices) (d as any)._origName = d.instanceName;
  assignStableInstanceNames(allDevices);
  const byProvisionalName = new Map<string, AnalogDevice>();
  for (const d of allDevices) {
    const old = (d as any)._origName as string | undefined;
    const cur = d.instanceName;
    if (old) byProvisionalName.set(old, d);
    if (old && cur && old !== cur) {
      const re = new RegExp(`(^|\\[WARN\\] |\\[INFO\\] )${old}(?= )`);
      for (let i = 0; i < warnings.length; i++) {
        warnings[i].text = warnings[i].text.replace(re, `$1${cur}`);
      }
    }
  }
  const devWarn = detectDeviceWarnings(allDevices, namedNets, spiceConfig);
  warnings.push(...devWarn);
  const ercFindings = warnings.map((warning): ErcReportedFinding => {
    const device = warning.device ?? (warning.instanceName ? byProvisionalName.get(warning.instanceName) : undefined);
    return {
      ruleId: warning.ruleId,
      label: device?.instanceName ?? device?.id ?? warning.instanceName ?? "Extraction",
      detail: warning.text.replace(/^\[(?:WARN|INFO)\]\s+.*?(?=\s+\()/, "").trim(),
      target: device ? ercDeviceTarget(device) : undefined
    };
  });
  return { devices: allDevices, namedNets, netIdMap, warnings: warnings.map((w) => w.text), ercFindings, ioNetIds };
}

export async function collectDieWideChunked(
  annotations: DieAnnotations,
  umPerPx: number = 1.0,
  spiceConfig?: SpiceConfig,
  deviceCache?: CellTypeDeviceCache,
  options?: ChunkedRunnerOptions,
  bottomMetalLayer?: string,
): Promise<DieWideAnalogResult> {
  const ann = annotations as DieAnnotations;

  const key = _computeResultKey(ann, umPerPx, spiceConfig);
  if (_fullResultKey === key && _fullResult !== null) {
    return _fullResult!;
  }
  const allDevices: AnalogDevice[] = [];
  const nets = ann.nets ?? [];

  const cells = ann.cells ?? [];
  const instancesByCt = new Map<string, Cell[]>();
  for (const cell of cells) {
    const list = instancesByCt.get(cell.cellTypeId) ?? [];
    list.push(cell);
    instancesByCt.set(cell.cellTypeId, list);
  }

  const warnings: ExtractionWarning[] = isClipperLoaded() ? [] : [{ ...clipperWarning }];

  const netIdMap = new Map<string, number>();
  const nextNetId = { v: 100 };
  const cellNetCache = new Map<string, number>();
  const perCtDevices = new Map<string, { cellType: CellType; devices: AnalogDevice[] }>();
  const counters: Record<string,number> = {};
  const pref: Record<string,string> = {
    bjt_npn:"Q",bjt_pnp:"Q",mos:"M",resistor:"R",capacitor:"C",diode:"D",
    jfet_n:"J",jfet_p:"J",unknown:"X",
  };

  const shared: CellTypeProcessingShared = { allDevices, counters, netIdMap, nextNetId, cellNetCache, warnings, perCtDevices, bottomMetalLayer: bottomMetalLayer ?? "metal1" };
  const cellTypesToProcess = ann.cellTypes.filter(ct => (instancesByCt.get(ct.id) ?? []).length > 0);

  await runChunked(cellTypesToProcess, (ct) => {
    const instanceList = instancesByCt.get(ct.id)!;
    _processOneCellType(ct, instanceList, nets, umPerPx, spiceConfig, deviceCache, pref, shared);
    return ct.id;
  }, options);

  const result = _finishDieWidePipeline(ann, allDevices, netIdMap, nextNetId, nets, warnings, spiceConfig);
  _fullResultKey = key;
  _fullResult = result;
  return result;
}

// ── Stable instance naming using deterministic ids + per-project store ──
// Lives here so ALL consumers (DieViewer, AnalogNetlistPage) get stable names.

const INSTANCE_PREFIXES: Record<string, string> = {
  mos: "M", bjt_npn: "Q", bjt_pnp: "Q", jfet_n: "J", jfet_p: "J",
  resistor: "R", capacitor: "C", diode: "D", zener: "D", schottky: "D",
  inductor: "L", unknown: "X",
};

/**
 * Assign stable instance names from the current project's name store.
 *
 * Each device's `_instanceId` is a deterministic id (`<cellAnchor>@<cellId>`)
 * derived from the cell type's layer shape ids, so the name is bound to the
 * device — not to a browser-global registry. Names are looked up in the
 * per-project `analog-devices.json` store; brand-new devices are auto-named
 * and persisted (only once the store is loaded, so a slow load can never
 * overwrite user-assigned names). Names of devices that no longer exist are
 * dropped from the store, freeing them for re-use.
 *
 * The legacy `deviceRegistry` is still reconciled below purely so device
 * *override* records keep their soft-delete behaviour.
 */
export function assignStableInstanceNames(devices: AnalogDevice[]): void {
  const loaded = isProjectNamesLoaded();

  // Deterministic set of device instances present in the current extraction.
  const liveInstanceIds = new Set<string>();
  for (const d of devices) {
    const instanceId = (d as any)._instanceId as string | undefined;
    if (instanceId) liveInstanceIds.add(instanceId);
  }

  // Drop names of devices that no longer exist so a deleted device's name is
  // freed for re-use; live devices keep their stored names.
  const projectNames = syncLiveProjectDevices(liveInstanceIds);

  // Seed per-prefix used numbers from LIVE names only, so a freed number can
  // be reused by a new device while no live name is ever duplicated.
  const usedNumbers = collectUsedNameNumbers(projectNames);

  // Keep override records reconciled (soft-delete devices no longer live).
  const liveFingerprints = new Set<string>();
  const liveUuids = new Set<string>();
  for (const d of devices) {
    const fp = (d as any)._cellLevelKey as string | undefined;
    const uu = (d as any)._uuid as string | undefined;
    if (fp) liveFingerprints.add(fp);
    if (uu) liveUuids.add(uu);
  }
  reconcileWithLiveDevices(liveFingerprints, liveUuids);

  for (const d of devices) {
    const instanceId = (d as any)._instanceId as string | undefined;
    if (!instanceId) continue;
    const prefix = INSTANCE_PREFIXES[d.kind] || "X";
    const stored = projectNames[instanceId];
    if (stored) {
      d.instanceName = stored;
      continue;
    }
    const used = usedNumbers[prefix] ?? (usedNumbers[prefix] = new Set<number>());
    const newName = nextFreeInstanceName(prefix, used);
    used.add(parseInt(newName.slice(prefix.length), 10));
    d.instanceName = newName;
    if (loaded) setProjectDeviceName(instanceId, newName);
  }

  compactFingerprints();
}

/** Exported for rename UI (DeviceInspector / InstanceOutline). */
// Module-level version counter — incremented on every rename.
// Hooks can depend on `getRenameVersion()` to force pipeline re-computation.
let _renameVersion = 0;
function bumpRenameVersion(): void { _renameVersion++; }
export function getRenameVersion(): number { return _renameVersion; }

export function renameDeviceInstance(instanceId: string, newName: string): void {
  bumpRenameVersion();
  if (!instanceId) { return; }
  setProjectDeviceName(instanceId, newName);
}

/** Validate a rename against the current project's name store. */
export function validateDeviceName(instanceId: string, newName: string): string | null {
  return validateProjectDeviceName(instanceId, newName);
}

// ═════════════════════════════════════════════════════════════════
// Export pipeline
// ═════════════════════════════════════════════════════════════════

export function detectAndExportDieWide(
  annotations: DieAnnotations,
  moduleName: string,
  dialect: "cdl"|"spectre"|"hspice" = "cdl",
  spiceConfig?: SpiceConfig,
) {
  const { devices, namedNets, ioNetIds, warnings: deviceWarnings } = collectDieWideAnalogDevices(annotations, spiceConfig?.umPerPx??1.0, spiceConfig);
  const result = generateSpiceNetlist(devices, moduleName, spiceConfig??{}, dialect, namedNets, ioNetIds);
  return { devices, text: result.text, byKind: result.byKind, totalDevices: result.totalDevices, warnings: [...deviceWarnings, ...result.warnings] };
}
