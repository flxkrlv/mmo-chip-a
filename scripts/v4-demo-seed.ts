/** Synthetic geometry only. Refuse to overwrite an existing project. */
import fs from "node:fs";
import path from "node:path";
import { buildAnalogPcell, DEFAULT_ANALOG_LIB_RULES, defaultAnalogParams, type AnalogPcellSpec } from "../shared/src/analogLib";
import type { CellType, DieAnnotations, LayerShape, SpiceConfig } from "../shared/src/types";
import { loadClipperWithBinary } from "../frontend/src/lib/extraction/clipper";
import { collectDieWideAnalogDevices, extractAnalogDevicesFromCellType } from "../frontend/src/api/dieWideAnalog";

const root = path.resolve(process.argv[2] ?? "data", "dies");
const rules = { ...DEFAULT_ANALOG_LIB_RULES, metal1Pad: .1, polyOverhang: .1 };
const spice: SpiceConfig = { vdd: "VDD", gnd: "GND", umPerPx: .1, models: {
  NMOS: ".model NMOS NMOS (level=1 vto=0.65 kp=120u lambda=0.02)",
  PMOS: ".model PMOS PMOS (level=1 vto=-0.65 kp=50u lambda=0.02)",
  npn: ".model npn NPN (is=1e-15 bf=100 br=2)",
  pnp: ".model pnp PNP (is=1e-15 bf=100 br=2)",
} };
type Kind = "nmos" | "pmos" | "npn" | "lpnp" | "res" | "cap";
function makeType(kind: Kind): CellType {
  const id = `demo-${kind}`;
  if (kind === "res" || kind === "cap") {
    const rect = (key: string, x: number, y: number, width: number, height: number): LayerShape =>
      ({ kind: "rect", id: id + key, x, y, width, height });
    const layers = kind === "res" ? {
      polysilicon: [rect("poly", 36, 0, 8, 60)],
      metal1: [rect("l", 20, -6, 40, 16), rect("r", 20, 50, 40, 16)],
      contact: [rect("a", 34, 2, 4, 4), rect("b", 42, 54, 4, 4)],
    } : {
      cap_id: [rect("marker", 10, 10, 60, 60)],
      metal1: [rect("l", 14, 30, 16, 16), rect("r", 50, 30, 16, 16)],
      contact: [rect("a", 20, 36, 4, 4), rect("b", 56, 36, 4, 4)],
    };
    return { id, name: kind, cropRect: { x: 0, y: 0, width: 80, height: 80 }, matched: true, layers };
  }
  const mos = kind.endsWith("mos");
  const spec = { template: kind, scale: 10, rules, params: {
    ...defaultAnalogParams(kind), W_um: mos ? 4 : 2, L_um: mos ? 1 : 2, fingers: 1, ...(mos ? { bulk: "tap" } : {}),
  } } as AnalogPcellSpec;
  const { cropRect, layers } = buildAnalogPcell(spec, id);
  return { id, name: kind, cropRect, layers, matched: true, pcell: spec };
}

function seed(suffix: string) {
  const id = `v4-demo-${suffix}`;
  const dir = path.join(root, id);
  if (fs.existsSync(dir)) throw new Error(`Refusing to replace ${dir}`);
  const types = new Map<Kind, CellType>();
  const cells: DieAnnotations["cells"] = [];
  const voltages = new Map<string, number>([["GND", 0], ["VDD", 2]]);
  const pins: DieAnnotations["pins"] = [];
  const nets = new Map<string, { nodes: { id: string; x: number; y: number }[];
    edges: { id: string; from: string; to: string; layer: "metal1" }[] }>();
  function stub(name: string, x: number, y: number, width = 1) {
    const n = nets.get(name) ?? { nodes: [], edges: [] };
    const key = `${name}-${n.nodes.length}`;
    n.nodes.push({ id: `${key}a`, x: x - width / 2, y }, { id: `${key}b`, x: x + width / 2, y });
    n.edges.push({ id: key, from: `${key}a`, to: `${key}b`, layer: "metal1" });
    nets.set(name, n);
  }
  function add(kind: Kind, terms: Record<string, string>) {
    const type = types.get(kind) ?? makeType(kind);
    types.set(kind, type);
    const i = cells.length;
    const cell = { id: `cell-${i}`, cellTypeId: type.id, x: 100 + (i % 5) * 150, y: 150 + Math.floor(i / 5) * 160, merged: true };
    cells.push(cell);
    const dev = extractAnalogDevicesFromCellType(type, .1)[0] as { _termPoints?: { x: number; y: number; name: string }[] };
    if (!dev?._termPoints?.length) throw new Error(`No contacts for ${kind}`);
    for (const p of dev._termPoints) stub(terms[p.name], cell.x + p.x, cell.y + p.y);
  }
  if (suffix === "regions") {
    for (const [name, v] of Object.entries({ LO: .1, HI: 1.9, MID: 1, NBIAS: .7, PBIAS: 1.3 })) voltages.set(name, v);
    for (const [kind, source, drain, near] of [["nmos", "GND", "VDD", "LO"], ["pmos", "VDD", "GND", "HI"]] as const) {
      for (const [d, g] of [[drain, "MID"], [near, "MID"], [drain, source]])
        add(kind, { D: d, G: g, S: source, B: source });
    }
    for (const [kind, low, high, near, bias] of [["npn", "GND", "VDD", "LO", "NBIAS"], ["lpnp", "VDD", "GND", "HI", "PBIAS"]] as const) {
      for (const [c, b, e] of [[high, low, "MID"], [high, bias, low], [near, bias, low], [low, bias, "MID"]])
        add(kind, { C: c, B: b, E: e });
    }
  } else {
    for (const side of ["A", "B"]) {
      voltages.set(`IN${side}`, 1);
      add("res", { PLUS: "VDD", MINUS: `OUT${side}` });
      add("nmos", { D: `OUT${side}`, G: `IN${side}`, S: "GND", B: "GND" });
    }
    add("cap", { PLUS: "VDD", MINUS: "GND" });
    if (suffix.endsWith("-bridged")) add("cap", { PLUS: "OUTA", MINUS: "OUTB" });
  }
  for (const [i, name] of [...voltages.keys()].entries()) {
    const x = 60 + i * 100;
    stub(name, x, 40, 20);
    pins.push({ id: `pin-${name}`, name, x, y: 40, side: "top" });
  }
  const annotations = { version: 2, rev: 1, umPerPx: .1, cells, cellTypes: [...types.values()], grids: [], pins,
    nets: [...nets].map(([name, n]) => ({ id: `net-${name}`, name, ...n })) } as DieAnnotations;
  const { devices, ioNetIds } = collectDieWideAnalogDevices(annotations, .1, spice);
  if (devices.length !== cells.length || ioNetIds.size !== pins.length) throw new Error(`Extraction mismatch: ${devices.length} devices / ${ioNetIds.size} pins`);
  const now = new Date().toISOString();
  fs.mkdirSync(dir);
  fs.mkdirSync(path.join(dir, "spice-runs"));
  const write = (name: string, value: unknown) =>
    fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(value, null, 2), { flag: "wx" });
  write("metadata", { id, name: id, width: 1024, height: 768, tileSize: 1024, tileFormat: "png", maxZoomLevel: 0,
    levels: [], originalFilename: "synthetic", createdAt: now, updatedAt: now });
  write("annotations", annotations);
  write("spice_config", spice);
  write("analog-devices", { version: 1, devices: Object.fromEntries(devices.map(d => [(d as any)._instanceId, d.instanceName])) });
  write("spice-runs/latest", { dieId: id, at: Date.now(), netlist: `* ${id}\n.op\n.end`, autoOpen: true, autoRunOp: true,
    view: "schematic", dcSetup: { mode: "dcSetup", temperature: 27, excitations: [...voltages].map(([terminal, value]) =>
      terminal === "GND" ? { terminal, kind: "reference" } : { terminal, kind: "dc_voltage", value }) } });
  console.log(`/spice-sim?die=${id}: ${devices.length} devices`);
}
async function main() {
  await loadClipperWithBinary(fs.readFileSync("node_modules/clipper2-wasm/dist/umd/clipper2z.wasm"));
  fs.mkdirSync(root, { recursive: true });
  for (const name of ["regions", "groups-separated", "groups-bridged"]) seed(name);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
