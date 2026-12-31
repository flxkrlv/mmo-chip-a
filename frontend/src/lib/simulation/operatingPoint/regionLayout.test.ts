import { describe, expect, test } from "vitest";
import type { AnalogDevice } from "shared";
import type { DeviceOperatingPoint } from "netlistdraw";
import { resolveOperatingPointLayout, type OperatingPointLayoutContext } from "./layoutState";
import { computeOperatingPointFingerprints } from "./fingerprints";
import { buildDutMappingContext } from "./integration";
import { regionFingerprint, type PrimitiveBinding } from "./regions";
import { DcOperatingPointStore, MemoryStorage } from "./store";
import type { DcOperatingPointSnapshot, DcSetupConfig, OperatingPointScope } from "./types";

const dutNetlist = `.subckt amp VDD OUT
M1 OUT VDD 0 0 cmos W=1u L=1u
R1 OUT 0 1k
.ends amp`;

const scope: OperatingPointScope = { kind: "subcircuit", name: "amp" };
const namedNets = new Map<number, string>([
  [1, "VDD"],
  [2, "OUT"],
  [3, "0"],
]);
const validConfig: DcSetupConfig = {
  mode: "dcSetup",
  excitations: [
    { terminal: "VDD", kind: "dc_voltage", value: 5 },
    { terminal: "0", kind: "reference" },
  ],
};

function mosDevice(): AnalogDevice {
  return {
    id: "cell:M1",
    kind: "mos",
    instanceName: "M1",
    geometry: { L_um: 1, W_um: 1, fingers: 1, multiplier: 1, mosType: "nmos" },
    cellTypeId: "ct",
    terminals: [
      { name: "D", netId: 2 },
      { name: "G", netId: 1 },
      { name: "S", netId: 3 },
      { name: "B", netId: 3 },
    ],
  } as unknown as AnalogDevice;
}

const point: DeviceOperatingPoint = {
  scope: JSON.stringify(scope),
  path: "x1.M1",
  deviceKey: "M1",
  polarity: "nmos",
  model: "cmos",
  contacts: {
    D: { netId: 2, voltage: 1.2 },
    G: { netId: 1, voltage: 0.85 },
    S: { netId: 3, voltage: 0.1 },
    B: { netId: 3, voltage: 0 },
  },
  differences: { VGS: 0.75, VDS: 1.1, VBS: -0.1 },
  parameters: { id: 1e-4, von: 0.5, vdsat: 0.3, gm: 1e-3, gds: 1e-5, temperatureK: 300.15 },
  region: "saturation",
  channel: "saturation",
  confidence: "high",
  source: "model-derived",
  reason: "test point",
  missing: [],
  warnings: [],
};

function context(): OperatingPointLayoutContext {
  return {
    dieId: "die-1",
    scope,
    dutName: "amp",
    dutLabel: "DUT: amp",
    dutNetlist,
    customTestbenchNetlist: dutNetlist,
    namedNets,
    devices: [mosDevice()],
    backend: "wasm",
  };
}

function makeStore(input: {
  stale?: boolean;
  omitRegions?: boolean;
  bindings?: PrimitiveBinding[];
} = {}) {
  const store = new DcOperatingPointStore({ storage: new MemoryStorage() });
  store.setDcSetupConfig({ projectId: "die-1", dieId: "die-1", scope }, validConfig);
  const ctx = context();
  const mapping = buildDutMappingContext({
    scope,
    dutNetlist,
    namedNets,
    config: validConfig,
  });
  const fingerprints = computeOperatingPointFingerprints({
    scope,
    dutNetlist,
    config: validConfig,
    mapping: { exportedNames: mapping.exportedNames, instancePath: scope.instancePath },
  });
  const bindings = input.bindings ?? [
    { path: "x1.M1", deviceKey: "M1", netIds: [2, 1, 3, 3], model: "cmos", polarity: "nmos" as const },
  ];
  const snapshot: DcOperatingPointSnapshot = {
    id: "op-1",
    projectId: "die-1",
    dieId: ctx.dieId,
    scope,
    backend: "wasm",
    netlistFingerprint: input.stale ? "outdated" : fingerprints.netlist,
    modelsFingerprint: fingerprints.models,
    excitationFingerprint: fingerprints.excitation,
    mappingFingerprint: fingerprints.mapping,
    createdAt: "2026-01-01T00:00:00.000Z",
    status: "valid",
    nodeVoltages: { "v(vdd)": 5, "v(out)": 1.2 },
    diagnostics: { messages: [] },
    ...(input.omitRegions
      ? {}
      : {
          regions: {
            version: 1 as const,
            fingerprint: regionFingerprint(bindings, "wasm", scope),
            points: [point],
          },
        }),
  };
  store.setSnapshot(snapshot);
  return store;
}

describe("operating region resolution through layoutState", () => {
  test("resolves exporter-confirmed bindings and fresh region points independently of OP-guided layout", () => {
    const store = makeStore();
    for (const enabled of [true, false]) {
      const out = resolveOperatingPointLayout({
        enabled,
        context: context(),
        voltageInfluence: "balanced",
        store,
      });
      expect(out.primitiveBindings?.map((b) => b.path)).toEqual(["x1.M1"]);
      expect(out.bindingDiagnostics).toEqual([]);
      expect(out.regionPoints).toHaveLength(1);
      expect(out.regionPoints?.[0].region).toBe("saturation");
    }
  });

  test("drops region points for stale snapshots and snapshots without regions", () => {
    const stale = resolveOperatingPointLayout({
      enabled: true,
      context: context(),
      voltageInfluence: "balanced",
      store: makeStore({ stale: true }),
    });
    expect(stale.status).toBe("stale");
    expect(stale.regionPoints).toBeUndefined();
    // Voltages-only path still works for old snapshots.
    expect(stale.overlayHints).toBeUndefined();

    const old = resolveOperatingPointLayout({
      enabled: false,
      context: context(),
      voltageInfluence: "balanced",
      store: makeStore({ omitRegions: true }),
    });
    expect(old.status).toBe("disabled");
    expect(old.overlayHints?.nodes.VDD?.voltage).toBe(5);
    expect(old.regionPoints).toBeUndefined();
  });

  test("region fingerprint mismatch (bindings changed) invalidates the points", () => {
    const store = makeStore({
      bindings: [
        { path: "x1.M1", deviceKey: "M1", netIds: [9, 9, 9, 9], model: "cmos", polarity: "nmos" },
      ],
    });
    const out = resolveOperatingPointLayout({
      enabled: true,
      context: context(),
      voltageInfluence: "balanced",
      store,
    });
    expect(out.regionPoints).toBeUndefined();
  });
});
