import { describe, expect, test } from "vitest";
import { Simulation } from "eecircuit-engine";
import type { AnalogDevice } from "shared";
import type { SimulationResult } from "../types";
import {
  buildDutMappingContext,
  collectDutNetTokens,
  isDcSetupConfigured,
  referenceTerminalOfConfig,
  runDcOperatingPointForDut,
  runDcSetupOperatingPoint,
  scopeForDut,
} from "./integration";
import { buildDerivedOpDeck } from "./deck";
import { MemoryStorage, DcOperatingPointStore } from "./store";
import type { DcSetupConfig } from "./types";

const subckt = `.subckt amp VDD GND IN OUT
M1 OUT IN GND GND nmos W=2u L=1u
R1 VDD OUT 10k
.ends amp`;

describe("integration helpers", () => {
  test("scopeForDut builds subcircuit and full scopes", () => {
    expect(scopeForDut({ selectedSubcircuit: "amp", fullName: "chip" })).toEqual({ kind: "subcircuit", name: "amp" });
    expect(scopeForDut({ selectedSubcircuit: null, fullName: "chip", instancePath: "x1" }))
      .toEqual({ kind: "full", name: "chip", instancePath: "x1" });
  });

  test("collects net tokens from device lines", () => {
    expect(new Set(collectDutNetTokens(subckt))).toEqual(new Set(["VDD", "GND", "IN", "OUT"]));
  });

  test("filters scope nets and maps explicit reference to SPICE node 0", () => {
    const namedNets = new Map<number, string>([
      [1, "VDD"],
      [2, "GND"],
      [3, "IN"],
      [4, "OUT"],
      [5, "UNRELATED"],
    ]);
    const config: DcSetupConfig = {
      mode: "dcSetup",
      excitations: [{ terminal: "GND", kind: "reference" }, { terminal: "VDD", kind: "dc_voltage", value: 5 }],
    };
    const ctx = buildDutMappingContext({
      scope: { kind: "subcircuit", name: "amp" },
      dutNetlist: subckt,
      namedNets,
      selectedDeviceNames: ["M1", "R1"],
      config,
    });
    expect([...ctx.namedNets.keys()]).toEqual([1, 2, 3, 4]);
    expect(ctx.terminals).toEqual(["VDD", "GND", "IN", "OUT"]);
    expect(ctx.exportedNames["2"]).toBe("0");
    expect(ctx.globals["2"]).toBe("0");
    expect(ctx.exportedNames["1"]).toBe("VDD");
    expect(ctx.referenceTerminal).toBe("GND");
  });

  test("custom mode reference is separate from DC Setup reference", () => {
    const config: DcSetupConfig = {
      mode: "customTestbench",
      excitations: [{ terminal: "VDD", kind: "reference" }],
      customReferenceTerminal: "GND",
    };
    expect(referenceTerminalOfConfig(config)).toBe("GND");
    expect(referenceTerminalOfConfig({ ...config, customReferenceTerminal: undefined })).toBe("VDD");
  });

  test("namespace sanitization mismatch maps explicitly", () => {
    const namedNets = new Map<number, string>([[7, "net-out.1"]]);
    const ctx = buildDutMappingContext({
      scope: { kind: "full", name: "chip" },
      dutNetlist: "R1 net-out.1 0 1k",
      namedNets,
    });
    expect(ctx.exportedNames["7"]).toBe("net_out_1");
  });

  test("explicit net aliases filter subcircuit scope and export aliased deck names", () => {
    const bandgap = `.subckt bandgap GND ref VCC_1 GND_1
Q10 Net_35 Net_35 GND 0 npn
R1 ref VCC_1 1k
.ends bandgap`;
    const namedNets = new Map<number, string>([
      [1, "GND"],
      [113, "Net 54"],
      [126, "Net 116"],
      [169, "Net 70"],
      [200, "Unrelated"],
    ]);
    const netAliases = new Map<number, string>([
      [113, "VCC_1"],
      [126, "ref"],
      [169, "GND_1"],
    ]);
    const config: DcSetupConfig = {
      mode: "dcSetup",
      excitations: [
        { terminal: "GND", kind: "reference" },
        { terminal: "VCC_1", kind: "dc_voltage", value: 5 },
      ],
    };
    const ctx = buildDutMappingContext({
      scope: { kind: "subcircuit", name: "bandgap" },
      dutNetlist: bandgap,
      namedNets,
      netAliases,
      config,
    });
    // Net 113/126/169 only match the bandgap netlist through their aliases.
    expect([...ctx.namedNets.keys()]).toEqual([1, 113, 126, 169]);
    expect(ctx.exportedNames["1"]).toBe("0");
    expect(ctx.globals["1"]).toBe("0");
    expect(ctx.exportedNames["113"]).toBe("VCC_1");
    expect(ctx.exportedNames["126"]).toBe("ref");
    expect(ctx.exportedNames["169"]).toBe("GND_1");
  });

  test("isDcSetupConfigured requires reference and at least one value", () => {
    expect(isDcSetupConfigured(undefined)).toBe(false);
    expect(isDcSetupConfigured({ mode: "dcSetup", excitations: [{ terminal: "GND", kind: "reference" }] })).toBe(false);
    expect(isDcSetupConfigured({
      mode: "dcSetup",
      excitations: [
        { terminal: "GND", kind: "reference" },
        { terminal: "VDD", kind: "dc_voltage" },
      ],
    })).toBe(false);
    expect(isDcSetupConfigured({
      mode: "dcSetup",
      excitations: [
        { terminal: "GND", kind: "reference" },
        { terminal: "VDD", kind: "dc_voltage", value: 5 },
      ],
    })).toBe(true);
  });

  test("run wrapper persists per-die/scope snapshot with mapped reference", async () => {
    const storage = new MemoryStorage();
    const store = new DcOperatingPointStore({ storage, now: () => "2026-01-01T00:00:00.000Z" });
    const mapping = buildDutMappingContext({
      scope: { kind: "subcircuit", name: "amp" },
      dutNetlist: subckt,
      namedNets: new Map<number, string>([[1, "VDD"], [2, "GND"], [3, "IN"], [4, "OUT"]]),
      config: {
        mode: "dcSetup",
        excitations: [{ terminal: "GND", kind: "reference" }, { terminal: "VDD", kind: "dc_voltage", value: 5 }],
      },
    });
    const result = await runDcOperatingPointForDut({
      dieId: "die-1",
      backend: "wasm",
      scope: { kind: "subcircuit", name: "amp" },
      dutNetlist: subckt,
      dutName: "amp",
      terminals: ["VDD", "GND", "IN", "OUT"],
      config: {
        mode: "dcSetup",
        excitations: [{ terminal: "GND", kind: "reference" }, { terminal: "VDD", kind: "dc_voltage", value: 5 }],
      },
      mapping,
      selection: { nmos: "nmos-level1" },
      store,
      deps: {
        runSimulation: async () => ({
          header: "",
          numVariables: 3,
          variableNames: ["v(vdd)", "v(out)", "v(in)"],
          numPoints: 1,
          dataType: "real",
          data: [
            { name: "v(vdd)", type: "voltage", values: [5] },
            { name: "v(out)", type: "voltage", values: [2.5] },
            { name: "v(in)", type: "voltage", values: [1.2] },
          ],
        }),
        initSimulation: async () => {},
        getErrors: async () => [],
      },
    });
    expect(result.snapshot.status).toBe("valid");
    expect(result.mapping.entries.find((e) => e.mmoNetName === "GND")?.status).toBe("reference");
    expect(result.mapping.hints["GND"].voltage).toBe(0);
    expect(result.mapping.hints["VDD"].voltage).toBe(5);
    expect(result.snapshot.projectId).toBe("die-1");
    expect(store.getSnapshotForScope("die-1", "die-1", { kind: "subcircuit", name: "amp" })).toBeDefined();
  });

  test("DC Setup run binds extracted devices and persists operating regions", async () => {
    const dut = `.subckt amp VDD GND IN OUT
R1 VDD OUT 10k
M1 OUT IN GND GND NMOS W=2u L=1u
.ends amp`;
    const config: DcSetupConfig = {
      mode: "dcSetup",
      excitations: [
        { terminal: "GND", kind: "reference" },
        { terminal: "VDD", kind: "dc_voltage", value: 2 },
        { terminal: "IN", kind: "dc_voltage", value: 1.2 },
      ],
    };
    const scope = { kind: "subcircuit" as const, name: "amp" };
    const namedNets = new Map<number, string>([[1, "VDD"], [2, "GND"], [3, "IN"], [4, "OUT"]]);
    const customModels = ".model NMOS NMOS level=1 vto=0.7 kp=120u lambda=0.02";
    const mapping = buildDutMappingContext({ scope, dutNetlist: dut, namedNets, config });
    const device = {
      id: "cell:M1",
      kind: "mos",
      instanceName: "M1",
      modelName: "NMOS",
      geometry: { L_um: 1, W_um: 2, fingers: 1, multiplier: 1, mosType: "nmos" },
      cellTypeId: "ct",
      terminals: [
        { name: "D", netId: 4 },
        { name: "G", netId: 3 },
        { name: "S", netId: 2 },
        { name: "B", netId: 2 },
      ],
    } as unknown as AnalogDevice;
    const deckResult = buildDerivedOpDeck({
      scope,
      dutNetlist: dut,
      dutName: "amp",
      terminals: mapping.terminals,
      config,
      selection: {},
      customModels,
    });
    const storage = new MemoryStorage();
    const store = new DcOperatingPointStore({ storage });
    const sim = new Simulation();
    const result = await runDcSetupOperatingPoint({
      dieId: "die-1",
      backend: "wasm",
      scope,
      dutNetlist: dut,
      dutName: "amp",
      terminals: mapping.terminals,
      config,
      deck: deckResult.deck,
      devices: [device],
      mapping: {
        namedNets: mapping.namedNets,
        exportedNames: mapping.exportedNames,
        globals: mapping.globals,
      },
      selection: {},
      customModels,
      store,
      deps: {
        initSimulation: async () => { await sim.start(); },
        getErrors: async () => sim.getError(),
        runSimulation: async (text) => {
          sim.setNetList(text);
          return await sim.runSim() as SimulationResult;
        },
      },
    });
    expect(result.snapshot.status).toBe("valid");
    expect(result.snapshot.regions?.points).toHaveLength(1);
    const point = result.snapshot.regions!.points[0];
    expect(point.deviceKey).toBe("M1");
    expect(point.region).toBe("saturation");
    expect(point.parameters.id).toBeGreaterThan(0);
    expect(store.getSnapshotForCurrent({ projectId: "die-1", dieId: "die-1", scope }, {
      netlist: result.snapshot.netlistFingerprint,
      models: result.snapshot.modelsFingerprint,
      excitation: result.snapshot.excitationFingerprint,
      mapping: result.snapshot.mappingFingerprint,
    }).snapshot?.regions?.points).toHaveLength(1);
  });
});
