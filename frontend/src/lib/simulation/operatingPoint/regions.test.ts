import { describe, expect, it } from "vitest";
import { Simulation } from "eecircuit-engine";
import { instancePoint, regionCodes } from "netlistdraw";
import { freshRegions, planRegions, type PrimitiveBinding } from "./regions";
import { runOperatingPoint, type RunOperatingPointInput } from "./runner";
import type { SimulationResult } from "../types";
import { buildPrimitiveBindings } from "./bindings";

const deck = `* physical terminals
V1 d 0 2
V2 b 0 1.3
X1 d b cell
X2 b d cell
.subckt cell d b
M1 0 0 d d p
Q1 0 b d q
.ends
.model p pmos level=1 vto=-0.6
.model q pnp
.op
.end`;
const bindings: PrimitiveBinding[] = [
  { path: "X1.M1", deviceKey: "M1", polarity: "pmos", netIds: [0, 0, 1, 1], model: "p" },
  { path: "X2.M1", deviceKey: "M1", polarity: "pmos", netIds: [0, 0, 2, 2], model: "p" },
  { path: "X1.Q1", deviceKey: "Q1", polarity: "pnp", netIds: [0, 2, 1], model: "q" },
];
const scope = { kind: "full", name: "test" } as const;
const input: RunOperatingPointInput = {
  projectId: "test", dieId: "test", scope, backend: "wasm", terminals: [],
  config: { mode: "customTestbench", customReferenceTerminal: "0", excitations: [] },
  dutNetlist: deck, composedNetlist: deck, namedNets: [[1, "d"], [2, "b"]], primitiveBindings: bindings,
};

describe("instance OP", () => {
  it("reads the model after the Spectre substrate and queries the actual nested BJT", async () => {
    const text = deck.replace("Q1 0 b d q", "Q1 0 b d 0 q m=1").replace("X2 b d cell", "");
    const result = buildPrimitiveBindings({ deck: text, devices: [{
      id: "local", instanceName: "Q1", modelName: "q", kind: "bjt_pnp", cellTypeId: "test",
      geometry: {} as never, terminals: ["C", "B", "E"].map((name, i) => ({ name, netId: [0, 2, 1][i] })),
    }] });
    expect(result.bindings).toEqual([{ ...bindings[2], path: "x1.Q1" }]);
    const sim = new Simulation();
    const { snapshot } = await runOperatingPoint({ ...input, dutNetlist: text, composedNetlist: text,
      primitiveBindings: result.bindings, deps: {
        initSimulation: async () => { await sim.start(); },
        getErrors: async () => sim.getError(),
        runSimulation: async netlist => {
          sim.setNetList(netlist);
          return await sim.runSim() as SimulationResult;
        },
      } });
    expect(snapshot.regions?.points[0]).toMatchObject({ region: "forwardActive", model: "q",
      contacts: { C: { voltage: 0 }, B: { voltage: 1.3 }, E: { voltage: 2 } } });
  });
  it("runs one extended WASM deck and keeps node mapping and signed device parameters separate", async () => {
    const sim = new Simulation();
    let runs = 0;
    const { snapshot: s } = await runOperatingPoint({ ...input, deps: {
      initSimulation: async () => { await sim.start(); },
      getErrors: async () => sim.getError(),
      runSimulation: async text => {
        runs++;
        sim.setNetList(text);
        return await sim.runSim() as SimulationResult;
      },
    } });
    expect(s.diagnostics.error).toBeUndefined();
    expect(runs).toBe(1);
    expect(s.nodeVoltages).toEqual({ "v(d)": 2, "v(b)": 1.3 });
    expect(Object.keys(s.deviceCurrents!).every(k => !k.includes("@"))).toBe(true);
    const points = s.regions!.points;
    expect(instancePoint(points, JSON.stringify(scope), "M1")).toBeUndefined();
    const p = instancePoint(points, JSON.stringify(scope), "M1", "x1.m1")!;
    expect(p.region).toBe("saturation");
    expect(p.parameters.von).toBeCloseTo(-0.6);
    expect(p.parameters.vdsat).toBeCloseTo(-1.4);
    expect(p.parameters.id).toBeGreaterThan(0);
    expect(points[1].contacts.S.voltage).toBeCloseTo(1.3);
    expect(points[1].parameters.id).toBeLessThan(p.parameters.id);
    expect(points[2].parameters.ic).toBeLessThan(0);
    expect(points[2].differences.VBE).toBeCloseTo(-0.7);
    expect(points[2].parameters.vbe).toBeCloseTo(0.7);
    expect(points[2].region).toBe("forwardActive");
    const fp = { netlist: s.netlistFingerprint, models: s.modelsFingerprint,
      excitation: s.excitationFingerprint, mapping: s.mappingFingerprint };
    expect(freshRegions(s, fp, bindings, "wasm", scope)).toEqual(points);
    expect(freshRegions(s, fp, bindings, "server", scope)).toBeUndefined();
    expect(freshRegions(s, { ...fp, excitation: "changed" }, bindings, "wasm", scope)).toBeUndefined();
    expect(freshRegions({ ...s, regions: undefined }, fp, bindings, "wasm", scope)).toBeUndefined();
  });

  it("falls back once without losing voltages", async () => {
    const { snapshot } = await runOperatingPoint({ ...input, deps: {
      initSimulation: async () => {}, getErrors: async () => [],
      runSimulation: async text => {
        if (text.includes(".save")) throw new Error("unsupported");
        return { numPoints: 1, data: [{ name: "v(d)", type: "voltage", values: [2] }] } as SimulationResult;
      },
    } });
    expect(snapshot.nodeVoltages["v(d)"]).toBe(2);
    expect(snapshot.regions!.points[0].region).toBe("unknown");
    expect(snapshot.diagnostics.messages.some(m => m.code === "region_fallback")).toBe(true);
  });

  it.each([1, -1])("checks boundaries and directions, sign %i", s => {
    const polarity = s > 0 ? "nmos" : "pmos";
    const bjt = s > 0 ? "npn" : "pnp";
    const plan = planRegions(`* test
M1 d g 0 0 p
Q1 c b 0 q
.model p ${polarity}
.model q ${bjt}
.op
.end`, [{ ...bindings[0], path: "M1", polarity, netIds: [1, 2, 0, 0] },
      { ...bindings[2], path: "Q1", polarity: bjt, netIds: [3, 4, 0] }], scope, [], "wasm");
    const read = (ds: number, be: number, bc: number, gate = 1.5) => plan.read({
      d: s * ds, g: s * gate, c: s * (be - bc), b: s * be,
    }, new Map(Object.entries({
      "@m1[temp]": 27, "@q1[temp]": 27, "@q1[gpi]": be > 0 ? .001 : 1e-12, "@q1[gmu]": bc > 0 ? .001 : 1e-12,
      "@m1[von]": s * .5, "@m1[vdsat]": s, "@m1[id]": gate > .5 ? 1e-4 : 0,
      "@m1[gm]": gate > .5 ? 1e-3 : 0, "@m1[gds]": 0, "@q1[gm]": .01,
      "@q1[vbe]": be, "@q1[vbc]": bc, "@q1[ic]": be > 0 ? s * .001 : bc > 0 ? -s * .001 : 0,
      "@q1[ib]": Math.max(be, bc) > 0 ? s * .00001 : 0,
    })));
    expect(read(.3, .7, -.5).map(p => p.region)).toEqual(["linear", "forwardActive"]);
    expect(read(2, -.5, .7).map(p => p.region)).toEqual(["saturation", "reverseActive"]);
    expect(read(1, .7, 0).every(p => p.boundary)).toBe(true);
    expect(read(-1, .7, .6).map(p => regionCodes[p.region])).toEqual(["?", 2]);
    expect(read(.3, -.7, -.4, 0).map(p => p.region)).toEqual(["cutoff", "cutoff"]);
    expect(read(.3, .1, -.4, .5).every(p => p.region === "unknown")).toBe(true);
    const quiet = new Map(Object.entries({ "@q1[temp]": 27, "@q1[vbe]": 0, "@q1[vbc]": -.45,
      "@q1[gm]": 1e-14, "@q1[gpi]": 4e-12, "@q1[gmu]": 4e-12, "@q1[ib]": -s * 2e-12, "@q1[ic]": s * 2e-12 }));
    expect(plan.read({ c: s * .45, b: 0 }, quiet)[1]).toMatchObject({ region: "cutoff", confidence: "low" });
    quiet.set("@q1[gm]", 1e-3);
    expect(plan.read({ c: s * .45, b: 0 }, quiet)[1].region).toBe("unknown");
  });
});
