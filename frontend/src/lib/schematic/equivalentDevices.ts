import {
  deviceKey,
  effectiveCapacitance,
  effectiveSheetR,
  railKind,
  type AnalogDevice,
  type DeviceGeometryBJT,
  type DeviceGeometryCapacitor,
  type DeviceGeometryJFET,
  type DeviceGeometryMOS,
  type DeviceGeometryResistor,
  type SchematicValues,
} from "netlistdraw";

type Passive = "resistor" | "capacitor";
type Operation = "series" | "parallel";

export type EquivalentConnection =
  | { device: AnalogDevice }
  | { operation: Operation; parts: EquivalentConnection[] };

export interface EquivalentDevice {
  device: AnalogDevice;
  connection: EquivalentConnection;
  members: AnalogDevice[];
  value: string;
}

interface Entry {
  device: AnalogDevice;
  connection: EquivalentConnection;
  members: AnalogDevice[];
  passive?: { kind: Passive; value: number; ends: [number, number] };
}

interface Options extends SchematicValues {
  namedNets: Map<number, string>;
  protectedNets: Iterable<number>;
  vdd: string;
  gnd: string;
  /** SPICE m denotes parallel copies; extracted passive values are resolved. */
  spiceMultipliers?: boolean;
}

function passiveOf(device: AnalogDevice, options: Options): Entry["passive"] {
  const { kind, terminals, geometry } = device;
  if ((kind !== "resistor" && kind !== "capacitor") || terminals.length !== 2) return;
  const ends = terminals.map(t => t.netId) as [number, number];
  if (ends[0] < 0 || ends[1] < 0 || ends[0] === ends[1]) return;
  let value: number | undefined;
  if (kind === "resistor") {
    const r = geometry as DeviceGeometryResistor;
    value = r.squares > 0 ? Math.round(r.squares * effectiveSheetR(r.resistorType, options.sheetR)) : r.resistance_ohms;
    if (value !== undefined && options.spiceMultipliers) value /= r.multiplier || 1;
  } else {
    const c = geometry as DeviceGeometryCapacitor;
    value = effectiveCapacitance(c, options.capDensity);
    if (value !== undefined && options.spiceMultipliers) value *= c.multiplier || 1;
  }
  if (value !== undefined && Number.isFinite(value) && value > 0) return { kind, value, ends };
}

function combine(entries: Entry[], operation: Operation, device: AnalogDevice): Entry {
  return {
    device,
    members: entries.flatMap(entry => entry.members),
    connection: {
      operation,
      parts: entries.flatMap(({ connection }) =>
        "operation" in connection && connection.operation === operation ? connection.parts : [connection]),
    },
  };
}

function combinePassives(entries: Entry[], operation: Operation, ends: [number, number]): Entry | undefined {
  const { kind } = entries[0].passive!;
  const sum = (kind === "resistor") === (operation === "series");
  const values = entries.map(entry => entry.passive!.value);
  // Scale the reciprocal sum by the smallest value to avoid overflow.
  const base = values.reduce((min, value) => Math.min(min, value));
  const value = sum ? values.reduce((a, b) => a + b) : base / values.reduce((n, v) => n + base / v, 0);
  if (!Number.isFinite(value) || value <= 0) return;
  const first = entries[0].device;
  const geometry = kind === "resistor"
    ? { ...first.geometry as DeviceGeometryResistor, squares: 0, resistance_ohms: value, fingers: 1, multiplier: 1 }
    : { ...first.geometry as DeviceGeometryCapacitor, area_um2: 0, capacitance_fF: value, multiplier: 1 };
  const device = {
    ...first,
    geometry,
    modelName: undefined,
    terminals: first.terminals.map((terminal, i) => ({ ...terminal, netId: ends[i] })),
  };
  return { ...combine(entries, operation, device), passive: { kind, value, ends } };
}

function transistorKey(device: AnalogDevice): string | undefined {
  const { kind, terminals, geometry: g } = device;
  const byName = new Map(terminals.map(t => [t.name, t.netId]));
  const bjt = kind === "bjt_npn" || kind === "bjt_pnp";
  if (!bjt && kind !== "mos" && kind !== "jfet_n" && kind !== "jfet_p") return;
  const pins = (bjt ? ["C", "B", "E"] : ["D", "G", "S"]).map(name => byName.get(name) ?? -1);
  if (pins.some(net => net < 0)) return;
  if (!bjt && byName.has("B")) {
    const body = byName.get("B")!;
    if (body < 0) return;
    pins.push(body);
  }
  const model = device.modelName?.toLowerCase() ?? "";
  if (bjt) {
    const b = g as DeviceGeometryBJT;
    return JSON.stringify([kind, model, b.bjtType, pins]);
  }
  const f = g as DeviceGeometryMOS & DeviceGeometryJFET;
  if (!(f.L_um > 0 && f.W_um > 0)) return;
  return JSON.stringify([kind, model, f.mosType ?? f.jfetType, pins, f.L_um]);
}

function combineTransistors(entries: Entry[]): Entry {
  const first = entries[0].device;
  if (first.kind === "bjt_npn" || first.kind === "bjt_pnp") {
    const g = first.geometry as DeviceGeometryBJT;
    const total = { multiplier: 0, area: 0, perimeter: 0, fingers: 0 };
    for (const { device } of entries) {
      const b = device.geometry as DeviceGeometryBJT;
      const multiplier = b.multiplier || 1;
      total.multiplier += multiplier;
      total.area += (b.AE_um2 || 0) * multiplier;
      total.perimeter += (b.PE_um || 0) * multiplier;
      total.fingers += (b.emitterFingers || 1) * multiplier;
    }
    return combine(entries, "parallel", {
      ...first,
      geometry: {
        ...g,
        multiplier: total.multiplier,
        AE_um2: total.area / total.multiplier,
        PE_um: total.perimeter / total.multiplier,
        totalAE_um2: total.area,
        emitterFingers: total.fingers / total.multiplier,
      },
    });
  }
  const g = first.geometry as DeviceGeometryMOS | DeviceGeometryJFET;
  const width = entries.reduce((sum, { device }) => {
    const f = device.geometry as DeviceGeometryMOS | DeviceGeometryJFET;
    return sum + f.W_um * (f.fingers || 1) * (f.multiplier || 1);
  }, 0);
  const geometry = { ...g, W_um: width, fingers: 1, multiplier: 1, totalW_um: width };
  return combine(entries, "parallel", { ...first, geometry });
}

function description(entry: Entry): string {
  const format = (v: number) => Number(v.toPrecision(6));
  if (entry.passive) return `${format(entry.passive.value)} ${entry.passive.kind === "resistor" ? "Ω" : "fF"}`;
  if (entry.device.kind === "bjt_npn" || entry.device.kind === "bjt_pnp") {
    const g = entry.device.geometry as DeviceGeometryBJT;
    return `M=${g.multiplier} · AE=${format(g.AE_um2 * g.multiplier)} µm² · PE=${format(g.PE_um * g.multiplier)} µm`;
  }
  const g = entry.device.geometry as DeviceGeometryMOS | DeviceGeometryJFET;
  return `W=${format(g.W_um)} µm · L=${format(g.L_um)} µm`;
}

/** Reduce only exact two-terminal networks and compatible parallel devices. */
export function collapseEquivalentDevices(devices: AnalogDevice[], options: Options) {
  const protectedNets = new Set(options.protectedNets);
  for (const [id, name] of options.namedNets) {
    if (railKind(name, options)) protectedNets.add(id);
  }
  const active = new Set<Entry>(devices.map(device => ({
    device, members: [device], connection: { device }, passive: passiveOf(device, options),
  })));
  const contacts = new Map<number, Set<Entry>>();
  function index(entry: Entry, add: boolean) {
    const { kind, terminals } = entry.device;
    for (const terminal of terminals) {
      if (terminal.netId < 0) continue;
      if ((kind === "bjt_npn" || kind === "bjt_pnp") && terminal.name === "S") continue;
      const members = contacts.get(terminal.netId) ?? new Set<Entry>();
      if (add) members.add(entry);
      else members.delete(entry);
      contacts.set(terminal.netId, members);
    }
  }
  for (const entry of active) index(entry, true);
  function replace(entries: Entry[], result: Entry) {
    for (const entry of entries) {
      active.delete(entry);
      index(entry, false);
    }
    active.add(result);
    index(result, true);
  }
  let count: number;
  do {
    count = active.size;
    const groups = new Map<string, Entry[]>();
    for (const entry of active) {
      const { passive, device } = entry;
      const key = passive
        ? `${passive.kind}:${Math.min(...passive.ends)}:${Math.max(...passive.ends)}`
        : transistorKey(device);
      if (!key) continue;
      const group = groups.get(key) ?? [];
      group.push(entry);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const first = group[0].passive;
      const result = first ? combinePassives(group, "parallel", first.ends) : combineTransistors(group);
      if (result) replace(group, result);
    }
    for (const [junction, joined] of contacts) {
      if (joined.size !== 2 || protectedNets.has(junction)) continue;
      const [a, b] = joined;
      if (!a.passive || !b.passive || a.passive.kind !== b.passive.kind) continue;
      const ends = [a.passive.ends.find(n => n !== junction)!, b.passive.ends.find(n => n !== junction)!] as [number, number];
      if (ends[0] === ends[1]) continue;
      const result = combinePassives([a, b], "series", ends);
      if (result) replace([a, b], result);
    }
  } while (active.size < count);

  const occupied = new Set(devices.map(deviceKey));
  const equivalents = new Map<string, EquivalentDevice>();
  const result = [...active].map(entry => {
    if (entry.members.length === 1) return entry.device;
    const names = entry.members.map(deviceKey).sort();
    const base = `${names[0]}_eq${names.length}`;
    let name = base;
    for (let suffix = 2; occupied.has(name); suffix++) name = `${base}_${suffix}`;
    occupied.add(name);
    const device = { ...entry.device, id: name, instanceName: name };
    equivalents.set(name, { device, members: entry.members, connection: entry.connection, value: description(entry) });
    return device;
  });
  return { devices: result, equivalents };
}
