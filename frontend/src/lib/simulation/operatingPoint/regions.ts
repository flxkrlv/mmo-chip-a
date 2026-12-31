import type { DeviceOperatingPoint as Point } from "netlistdraw";
import type { AnalogDevice } from "shared";
import { buildHierarchyNodeMap } from "./nodeMapping";
import { checkSnapshotFreshness, stableHash64 } from "./fingerprints";
import type { DcOperatingPointSnapshot, OperatingPointBackend, OperatingPointFingerprints, OperatingPointScope } from "./types";

/** Exporter identity, in physical SPICE order D G S B / C B E. Include the testbench X prefix. */
export interface PrimitiveBinding {
  path: string;
  deviceKey: string;
  netIds: number[];
  model: string;
  polarity: Point["polarity"];
}

/** Call only with an exporter-confirmed parent path (empty for a flat deck). */
export function bindPrimitive(device: Pick<AnalogDevice, "instanceName" | "id" | "terminals">,
  parent: string, model: string, polarity: Point["polarity"]): PrimitiveBinding {
  const deviceKey = device.instanceName ?? device.id;
  const pins = polarity.endsWith("mos") ? "DGSB" : "CBE";
  const netIds = [...pins].map(pin => {
    const matches = device.terminals.filter(t => t.name.toUpperCase() === pin);
    return matches.length === 1 ? matches[0].netId : -1;
  });
  return { path: [parent, deviceKey].filter(Boolean).join("."), deviceKey, netIds, model, polarity };
}

export function regionFingerprint(bindings: PrimitiveBinding[], backend: OperatingPointBackend, scope: OperatingPointScope) {
  return stableHash64(JSON.stringify([2, backend, scope, bindings]));
}

export function freshRegions(snapshot: DcOperatingPointSnapshot, current: OperatingPointFingerprints,
  bindings: PrimitiveBinding[], backend: OperatingPointBackend, scope: OperatingPointScope) {
  const data = snapshot.regions;
  if (!data || data.version !== 1 || !Array.isArray(data.points) || !["valid", "partial"].includes(snapshot.status)
    || snapshot.backend !== backend || snapshot.mappingFingerprint !== current.mapping
    || !checkSnapshotFreshness(snapshot, current).fresh
    || data.fingerprint !== regionFingerprint(bindings, backend, scope)) return undefined;
  return data.points;
}

const mosNames = ["id", "von", "vdsat", "gm", "gds", "temp"];
const bjtNames = ["ic", "ib", "vbe", "vbc", "gm", "gpi", "gmu", "temp"];

/** Identical interpretation for binding and .save planning. The Spectre exporter
 * appends substrate 0 after C B E. A positional area after a 3-pin model is numeric. */
export function primitiveModel(tokens: string[]): string | undefined {
  const mos = /^m/i.test(tokens[0]);
  const extra = tokens[5];
  const substrate = !mos && extra && !extra.includes("=") && !/^(?:off|ic|temp|area|m)$/i.test(extra)
    && !/^[+-]?(?:\d|\.)/.test(extra);
  const name = tokens[mos || substrate ? 5 : 4];
  return name && !name.includes("=") ? name.toLowerCase() : undefined;
}

export function planRegions(deck: string, bindings: PrimitiveBinding[], scope: OperatingPointScope,
  generic: string[], backend: OperatingPointBackend) {
  const primitives = new Map<string, { tokens: string[]; nodes: (string | undefined)[] }[]>();
  const hierarchy = buildHierarchyNodeMap(deck, bindings.length ? (path, tokens, resolve) => {
    const list = primitives.get(path) ?? [];
    list.push({ tokens, nodes: tokens.slice(1, 5).map(resolve) });
    primitives.set(path, list);
  } : undefined);
  const cards = deck.replace(/\r?\n\s*\+/g, " ").split(/\r?\n/).filter(l => /^\s*\.model\s/i.test(l));
  const saves = new Set<string>();
  const plans = bindings.map(binding => {
    const path = binding.path.toLowerCase();
    const mos = binding.polarity.endsWith("mos");
    const pins = mos ? "DGSB" : "CBE";
    const names = mos ? mosNames : bjtNames;
    const matches = primitives.get(path);
    const primitive = matches?.length === 1 ? matches[0] : undefined;
    const model = binding.model.toLowerCase();
    const found = cards.filter(c => c.trim().split(/\s+/)[1]?.toLowerCase() === model);
    const card = found.length === 1 ? found[0].toLowerCase() : "";
    const levels = card.match(/\blevel\b/g) ?? [];
    const supported = card.trim().split(/[\s(]+/)[2] === binding.polarity &&
      (!levels.length || (levels.length === 1 && /\blevel\s*=\s*1(?=[\s)]|$)/.test(card)));
    const valid = primitive && /^(?:x[\w-]+\.)*[mq][\w-]+$/.test(path)
      && primitive.tokens[0][0].toLowerCase() === (mos ? "m" : "q")
      && primitiveModel(primitive.tokens) === model
      && binding.netIds.length === pins.length && binding.netIds.every(n => Number.isInteger(n) && n >= 0);
    const vector = path.includes(".") ? `${mos ? "m" : "q"}.${path}` : path;
    const problem = !valid ? "Unverified primitive path or pin order" : !supported ? "Unsupported or ambiguous model"
      : backend !== "wasm" && backend !== "server" ? "Unverified backend convention" : "";
    if (!problem) for (const name of names) saves.add(`@${vector}[${name}]`);
    return { binding, pins, names, primitive, vector, problem, valid };
  });
  const extended = saves.size ? deck.replace(/^\.op\s*$/im,
    () => [".save all", ...Array.from(saves, v => `.save ${v}`), ".op"].join("\n")) : deck;
  return { hierarchy, extended, read(voltages: Record<string, number>, params: Map<string, number>) {
    const nodes = new Map(Object.entries(voltages).map(([k, v]) => [k.toLowerCase().replace(/^v\((.*)\)$/, "$1"), v]));
    nodes.set("0", 0);
    return plans.map(({ binding, pins, names, primitive, vector, problem, valid }) => {
      const p: Point = {
        scope: JSON.stringify(scope), path: binding.path, deviceKey: binding.deviceKey,
        polarity: binding.polarity, model: binding.model, contacts: {}, differences: {}, parameters: {},
        region: "unknown", confidence: "none", source: "unknown", reason: problem, missing: [],
        warnings: generic.some(m => m.toLowerCase() === binding.model.toLowerCase()) ? ["Generic placeholder model"] : [],
      };
      if (!valid || !primitive) return p;
      for (const [i, pin] of [...pins].entries()) {
        const voltage = nodes.get(primitive.nodes[i] ?? "");
        p.contacts[pin] = { netId: binding.netIds[i], voltage };
        if (voltage === undefined) p.missing.push(pin);
      }
      for (const name of names) {
        const value = params.get(`@${vector}[${name}]`);
        if (value === undefined || problem) p.missing.push(name);
        else if (name === "temp") p.parameters.temperatureK = value + 273.15;
        else p.parameters[name] = value;
      }
      for (const pair of pins === "DGSB" ? ["GS", "DS", "BS"] : ["BE", "BC", "CE"]) {
        const a = p.contacts[pair[0]].voltage, b = p.contacts[pair[1]].voltage;
        if (a !== undefined && b !== undefined) p.differences[`V${pair}`] = a - b;
      }
      return problem ? p : classifyRegion(p);
    });
  } };
}

/** ngspice 45.2 WASM / 47 native, MOS1 and Gummel-Poon level 1 only. */
function classifyRegion(p: Point): Point {
  const s = p.polarity.startsWith("p") ? -1 : 1;
  const vt = 8.617333262e-5 * p.parameters.temperatureK;
  const unknown = (reason: string, boundary = false) => ({ ...p, reason, boundary });
  if (!(vt > 0) || p.missing.length) return unknown("Incomplete operating point");
  if (p.polarity.endsWith("mos")) {
    const { von, vdsat, gm, id } = p.parameters;
    const ds = s * p.differences.VDS, overdrive = s * (p.differences.VGS - von);
    if (ds < 0) return unknown("Reverse direction; effective source unverified");
    if (s * p.differences.VBS > 3 * vt) return unknown("Possible body diode conduction");
    if (Math.abs(overdrive) <= vt) return unknown("Threshold boundary", true);
    if (overdrive < 0) {
      if (gm !== 0 || Math.abs(id) > 1e-10) return unknown("Unexpected below-threshold current");
      p.region = "cutoff";
      p.reason = "MOS1 hard cutoff below working VON; no subthreshold model";
    } else {
      if (s * vdsat <= 0 || (ds > vt && !(gm > 0 && id > 0))) return unknown("Inconsistent MOS1 channel data");
      p.saturationMargin = ds - s * vdsat;
      if (Math.abs(p.saturationMargin) <= vt) {
        p.channel = "boundary";
        return unknown("VDSAT boundary", true);
      }
      p.region = p.channel = p.saturationMargin > 0 ? "saturation" : "linear";
      p.reason = "MOS1 signed VON and VDSAT; margin exceeds one thermal voltage";
    }
    p.source = "model-derived";
    p.confidence = "high";
  } else {
    // Internal junction voltages are already polarity-normalized by ngspice.
    const { vbe, vbc, ib, ic, gpi, gmu, gm } = p.parameters;
    const lo = Math.min(vbe, vbc), hi = Math.max(vbe, vbc);
    // Near zero bias the *sign* alone is unstable. Require both small
    // terminal currents and negligible incremental current over one VT.
    // Keep a diode connection and appreciably conducting boundaries unknown.
    const floor = 1e-10;
    const quiet = Math.max(Math.abs(ib), Math.abs(ic), Math.abs(ib + ic),
      vt * Math.abs(gm), vt * Math.abs(gpi), vt * Math.abs(gmu)) < floor;
    if (quiet && hi < 14 * vt && hi >= -vt && p.contacts.B.netId !== p.contacts.C.netId
      && Math.abs(p.differences.VBC) > vt) {
      return { ...p, region: "cutoff", source: "estimated", confidence: "low",
        reason: "≈ Both junctions below 14 kT/q; terminal currents and incremental currents over kT/q below 100 pA" };
    }
    if (Math.abs(p.differences.VBC) < vt || Math.abs(lo) <= vt || Math.abs(hi) <= vt)
      return unknown("Junction boundary", true);
    if (hi < 0) {
      if (Math.abs(ib) + Math.abs(ic) > floor) return unknown("Significant reverse current");
      p.region = "cutoff";
    } else {
      // Require each forward junction to show incremental conductance
      // above the simulator leakage floor, including the BC junction in saturation.
      if (hi < 16 * vt || (lo > 0 && lo < 16 * vt) || s * ib <= 1e-12
        || (vbe > 0 && gpi * vt < 1e-12) || (vbc > 0 && gmu * vt < 1e-12))
        return unknown("Insufficient evidence of forward conduction");
      if (lo < 0 && (vbe > 0 ? s * ic <= 0 : s * ic >= 0)) return unknown("Collector current conflicts with junctions");
      p.region = lo > 0 ? "saturation" : vbe > 0 ? "forwardActive" : "reverseActive";
    }
    p.reason = p.region === "cutoff"
      ? "≈ Both junctions reverse biased; combined base and collector current below 100 pA"
      : "≈ Internal junctions: forward >16 kT/q, reverse below −kT/q; checked terminal currents";
    p.source = "estimated";
    p.confidence = "medium";
  }
  return p;
}
