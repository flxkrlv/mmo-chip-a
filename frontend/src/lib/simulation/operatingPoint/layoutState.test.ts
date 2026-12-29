import { describe, expect, test } from "vitest";
import {
  LAYOUT_REASON_KEYS,
  LAYOUT_STATUS_KEYS,
  resolveOperatingPointLayout,
  verticalPlacementFromPreferences,
  type OperatingPointLayoutContext,
} from "./layoutState";
import { computeOperatingPointFingerprints } from "./fingerprints";
import { buildDutMappingContext } from "./integration";
import { DcOperatingPointStore, MemoryStorage } from "./store";
import type {
  DcOperatingPointSnapshot,
  DcSetupConfig,
  OperatingPointScope,
  OperatingPointStatus,
} from "./types";

const dutNetlist = `.subckt div VDD GND OUT
R1 VDD OUT 10k
R2 OUT GND 10k
.ends div`;

const scope: OperatingPointScope = { kind: "subcircuit", name: "div" };

const namedNets = new Map<number, string>([
  [1, "VDD"],
  [2, "OUT"],
  [3, "GND"],
]);

const validConfig: DcSetupConfig = {
  mode: "dcSetup",
  excitations: [
    { terminal: "GND", kind: "reference" },
    { terminal: "VDD", kind: "dc_voltage", value: 5 },
  ],
};

function context(overrides: Partial<OperatingPointLayoutContext> = {}): OperatingPointLayoutContext {
  return {
    dieId: "die-1",
    scope,
    dutName: "div",
    dutLabel: "DUT: div",
    dutNetlist,
    customTestbenchNetlist: dutNetlist,
    namedNets,
    backend: "wasm",
    ...overrides,
  };
}

function storeWithSnapshot(input: {
  status?: OperatingPointStatus;
  nodeVoltages?: Record<string, number>;
  /** undefined = validConfig, null = no stored config. */
  config?: DcSetupConfig | null;
  snapshot?: boolean;
  fingerprintOverride?: Partial<ReturnType<typeof computeOperatingPointFingerprints>>;
  scopeOverride?: OperatingPointScope;
  ctx?: OperatingPointLayoutContext;
} = {}) {
  const storage = new MemoryStorage();
  const store = new DcOperatingPointStore({ storage });
  const ctx = input.ctx ?? context();
  const sc = input.scopeOverride ?? ctx.scope;
  const config = input.config === undefined ? validConfig : input.config;
  if (config) store.setDcSetupConfig({ projectId: "die-1", dieId: ctx.dieId, scope: sc }, config);
  if (input.snapshot !== false) {
    const mapping = buildDutMappingContext({
      scope: sc,
      dutNetlist: ctx.dutNetlist,
      namedNets: ctx.namedNets,
      ...(config ? { config } : {}),
    });
    const fingerprints = {
      ...computeOperatingPointFingerprints({
        scope: sc,
        dutNetlist: ctx.dutNetlist,
        config: config ?? { mode: "dcSetup", excitations: [] },
        mapping: { exportedNames: mapping.exportedNames, instancePath: sc.instancePath },
      }),
      ...(input.fingerprintOverride ?? {}),
    };
    const snapshot: DcOperatingPointSnapshot = {
      id: "op-1",
      projectId: "die-1",
      dieId: ctx.dieId,
      scope: sc,
      backend: "wasm",
      netlistFingerprint: fingerprints.netlist,
      modelsFingerprint: fingerprints.models,
      excitationFingerprint: fingerprints.excitation,
      mappingFingerprint: fingerprints.mapping,
      createdAt: "2026-01-01T00:00:00.000Z",
      status: input.status ?? "valid",
      nodeVoltages: input.nodeVoltages ?? { "v(vdd)": 5, "v(out)": 2.5 },
      diagnostics: { messages: [] },
    };
    store.setSnapshot(snapshot);
  }
  return store;
}

function resolve(
  store: DcOperatingPointStore,
  overrides: Partial<Parameters<typeof resolveOperatingPointLayout>[0]> = {},
) {
  return resolveOperatingPointLayout({
    enabled: true,
    context: context(),
    voltageInfluence: "balanced",
    store,
    ...overrides,
  });
}

describe("resolveOperatingPointLayout — statuses and reasons", () => {
  test("disabled is the default, never exposes placement hints, but keeps overlay hints", () => {
    const store = storeWithSnapshot();
    const out = resolve(store, { enabled: false });
    expect(out.status).toBe("disabled");
    expect(out.statusKey).toBe(LAYOUT_STATUS_KEYS.disabled);
    expect(out.canApplyHints).toBe(false);
    expect(out.hints).toBeUndefined();
    expect(out.reason).toBeNull();
    // Gate 7.3: DC voltage overlay works independently of OP-guided placement.
    expect(out.overlayHints?.nodes.VDD?.voltage).toBe(5);
    expect(out.overlayHints?.nodes.OUT?.voltage).toBe(2.5);
  });

  test("unavailable when there is no usable context", () => {
    const store = storeWithSnapshot();
    for (const ctx of [null, undefined]) {
      const out = resolve(store, { context: ctx });
      expect(out.status).toBe("unavailable");
      expect(out.reason).toBe("noOperatingPoint");
      expect(out.reasonKey).toBe(LAYOUT_REASON_KEYS.noOperatingPoint);
    }
    const noNetlist = resolve(store, { context: context({ dutNetlist: "  " }) });
    expect(noNetlist.status).toBe("unavailable");
    expect(noNetlist.reason).toBe("noOperatingPoint");
  });

  test("notConfigured with modelsRequired when device models are missing", () => {
    const store = new DcOperatingPointStore({ storage: new MemoryStorage() });
    const mosNetlist = `.subckt amp IN OUT
M1 OUT IN GND GND nmos W=2u L=1u
R1 VDD OUT 10k
.ends amp`;
    const out = resolve(store, {
      context: context({
        scope: { kind: "subcircuit", name: "amp" },
        dutNetlist: mosNetlist,
        customTestbenchNetlist: mosNetlist,
        namedNets: new Map<number, string>([[1, "OUT"], [2, "IN"], [3, "GND"], [4, "VDD"]]),
      }),
    });
    expect(out.status).toBe("notConfigured");
    expect(out.reason).toBe("modelsRequired");
    expect(out.reasonKey).toBe(LAYOUT_REASON_KEYS.modelsRequired);
    expect(out.deckResult?.diagnostics.modelValidation.missingModels.length).toBeGreaterThan(0);
  });

  test("notConfigured without config or with incomplete excitation", () => {
    const empty = new DcOperatingPointStore({ storage: new MemoryStorage() });
    const noConfig = resolve(empty);
    expect(noConfig.status).toBe("notConfigured");
    expect(noConfig.reason).toBe("notConfigured");

    const refOnly = new DcOperatingPointStore({ storage: new MemoryStorage() });
    refOnly.setDcSetupConfig(
      { projectId: "die-1", dieId: "die-1", scope },
      { mode: "dcSetup", excitations: [{ terminal: "GND", kind: "reference" }] },
    );
    const incomplete = resolve(refOnly);
    expect(incomplete.status).toBe("notConfigured");
    expect(incomplete.reason).toBe("excitationRequired");
    expect(incomplete.reasonKey).toBe(LAYOUT_REASON_KEYS.excitationRequired);
  });

  test("readyToRun when models, DC excitation and deck are valid but no snapshot exists", () => {
    const store = storeWithSnapshot({ snapshot: false });
    const out = resolve(store);
    expect(out.status).toBe("readyToRun");
    expect(out.reason).toBeNull();
    expect(out.configured).toBe(true);
    expect(out.deckResult?.valid).toBe(true);
    expect(out.canApplyHints).toBe(false);
    expect(out.hints).toBeUndefined();
  });

  test("valid exposes placement hints and overlay hints", () => {
    const store = storeWithSnapshot();
    const out = resolve(store);
    expect(out.status).toBe("valid");
    expect(out.reason).toBeNull();
    expect(out.canApplyHints).toBe(true);
    expect(out.hints?.influence).toBe("balanced");
    expect(out.hints?.nodes.VDD?.voltage).toBe(5);
    expect(out.hints?.nodes.OUT?.voltage).toBe(2.5);
    expect(out.hints?.nodes.GND?.voltage).toBe(0);
    expect(out.overlayHints).toEqual(out.hints);
    expect(out.mappedCount).toBe(3);
    expect(out.totalCount).toBe(3);
  });

  test("partial snapshot still yields hints when some nets map", () => {
    const store = storeWithSnapshot({
      status: "partial",
      nodeVoltages: { "v(vdd)": 5 },
    });
    const out = resolve(store);
    expect(out.status).toBe("partial");
    expect(out.reason).toBeNull();
    expect(out.canApplyHints).toBe(true);
    expect(out.hints?.nodes.VDD?.voltage).toBe(5);
    expect(out.hints?.nodes.OUT).toBeUndefined();
    expect(out.mappedCount).toBeLessThan(out.totalCount);
  });

  test("stale snapshot with changed electrical inputs is never applied", () => {
    const store = storeWithSnapshot({ fingerprintOverride: { netlist: "outdated-netlist" } });
    const out = resolve(store);
    expect(out.status).toBe("stale");
    expect(out.reason).toBe("outdated");
    expect(out.reasonKey).toBe(LAYOUT_REASON_KEYS.outdated);
    expect(out.canApplyHints).toBe(false);
    expect(out.hints).toBeUndefined();
    expect(out.overlayHints).toBeUndefined();
    expect(out.snapshotFresh).toBe(false);
    expect(out.staleReasons).toContain("netlist changed");
    expect(out.diagnostics.some((m) => m.code === "stale_snapshot")).toBe(true);
  });

  test("failed snapshot reports simulation failure", () => {
    const store = storeWithSnapshot({ status: "failed", nodeVoltages: {} });
    const out = resolve(store);
    expect(out.status).toBe("failed");
    expect(out.reason).toBe("simulationFailed");
    expect(out.reasonKey).toBe(LAYOUT_REASON_KEYS.simulationFailed);
    expect(out.hints).toBeUndefined();
    expect(out.canApplyHints).toBe(false);
  });

  test("zero mapped nets reports insufficientMapping", () => {
    const store = storeWithSnapshot({ nodeVoltages: {}, config: null });
    const out = resolve(store);
    expect(out.status).toBe("unavailable");
    expect(out.reason).toBe("insufficientMapping");
    expect(out.reasonKey).toBe(LAYOUT_REASON_KEYS.insufficientMapping);
    expect(out.hints).toBeUndefined();
    expect(out.overlayHints).toBeUndefined();
  });

  test("snapshot from another block/scope reports otherBlock", () => {
    const store = new DcOperatingPointStore({ storage: new MemoryStorage() });
    const otherScope: OperatingPointScope = { kind: "subcircuit", name: "bandgap" };
    store.setSnapshot({
      id: "op-other",
      projectId: "die-1",
      dieId: "die-1",
      scope: otherScope,
      backend: "wasm",
      netlistFingerprint: "a",
      modelsFingerprint: "b",
      excitationFingerprint: "c",
      createdAt: "2026-01-01T00:00:00.000Z",
      status: "valid",
      nodeVoltages: { "v(vdd)": 5 },
      diagnostics: { messages: [] },
    });
    const out = resolve(store);
    expect(out.status).toBe("unavailable");
    expect(out.reason).toBe("otherBlock");
    expect(out.reasonKey).toBe(LAYOUT_REASON_KEYS.otherBlock);
    expect(out.otherBlockSnapshot?.scope.name).toBe("bandgap");
    expect(out.hints).toBeUndefined();
  });

  test("snapshots are isolated per die", () => {
    const store = storeWithSnapshot();
    const out = resolve(store, {
      context: context({ dieId: "die-2" }),
    });
    // No snapshot and no config on die-2.
    expect(out.status).toBe("notConfigured");
    expect(out.reason).toBe("notConfigured");
  });

  test("running state overrides ready/valid and keeps hints off", () => {
    const store = storeWithSnapshot();
    const running = resolve(store, { running: true });
    expect(running.status).toBe("running");
    expect(running.reason).toBeNull();
    expect(running.running).toBe(true);
    expect(running.hints).toBeUndefined();
    const local = resolve(store, { localRunning: true });
    expect(local.status).toBe("running");
  });

  test("every status has an i18n key", () => {
    for (const status of [
      "disabled",
      "notConfigured",
      "readyToRun",
      "running",
      "valid",
      "partial",
      "stale",
      "failed",
      "unavailable",
    ] as const) {
      expect(LAYOUT_STATUS_KEYS[status]).toMatch(/^operatingPoint:status\./);
    }
  });
});

describe("resolveOperatingPointLayout — independent DC voltage overlay", () => {
  test("overlay hints are available while OP-guided placement is disabled", () => {
    const store = storeWithSnapshot();
    const out = resolve(store, { enabled: false });
    expect(out.status).toBe("disabled");
    expect(out.hints).toBeUndefined();
    expect(out.canApplyHints).toBe(false);
    expect(out.overlayHints?.nodes.VDD?.voltage).toBe(5);
    expect(out.overlayHints?.nodes.OUT?.voltage).toBe(2.5);
  });

  test("overlay hints are available for a partial fresh snapshot too", () => {
    const store = storeWithSnapshot({
      status: "partial",
      nodeVoltages: { "v(vdd)": 5 },
    });
    const out = resolve(store, { enabled: false });
    expect(out.status).toBe("disabled");
    expect(out.overlayHints?.nodes.VDD?.voltage).toBe(5);
    expect(out.overlayHints?.nodes.OUT).toBeUndefined();
  });

  test("overlay does not use stale, failed or missing snapshots", () => {
    const stale = resolve(storeWithSnapshot({ fingerprintOverride: { excitation: "other" } }), {
      enabled: false,
    });
    expect(stale.overlayHints).toBeUndefined();

    const failed = resolve(storeWithSnapshot({ status: "failed", nodeVoltages: {} }), {
      enabled: false,
    });
    expect(failed.overlayHints).toBeUndefined();

    const empty = resolve(new DcOperatingPointStore({ storage: new MemoryStorage() }), {
      enabled: false,
    });
    expect(empty.overlayHints).toBeUndefined();
  });

  test("unknown/unmapped nets are absent from overlay hints (never defaulted to 0 V)", () => {
    const store = storeWithSnapshot({
      nodeVoltages: { "v(vdd)": 5 },
    });
    const out = resolve(store, { enabled: false });
    expect(out.overlayHints?.nodes.VDD?.voltage).toBe(5);
    expect(out.overlayHints?.nodes.GND?.voltage).toBe(0);
    expect(out.overlayHints?.nodes.OUT).toBeUndefined();
    expect(Object.keys(out.overlayHints?.nodes ?? {}).sort()).toEqual(["GND", "VDD"]);
  });

  test("influence is carried into overlay hints even when placement is disabled", () => {
    const store = storeWithSnapshot();
    const out = resolve(store, { enabled: false, voltageInfluence: "high" });
    expect(out.overlayHints?.influence).toBe("high");
  });
});

describe("resolveOperatingPointLayout — hierarchical mapping", () => {
  test("remaps stored nested vectors onto MMO nets using the derived deck hierarchy", () => {
    const nestedDut = `.subckt inner GND ref VCC_1 GND_1
R1 ref GND 10k
R2 ref GND_1 5k
.ends inner
.subckt top GND VCC
X1 GND ref VCC_1 GND_1 inner
R4 VCC Net_35 1k
.ends top`;
    const nestedScope: OperatingPointScope = { kind: "full", name: "top" };
    const nestedCtx = context({
      scope: nestedScope,
      dutName: "top",
      dutLabel: "DUT: top",
      dutNetlist: nestedDut,
      customTestbenchNetlist: nestedDut,
      namedNets: new Map<number, string>([
        [1, "GND"],
        [2, "VCC"],
        [3, "ref"],
        [4, "GND_1"],
        [5, "Net 35"],
      ]),
    });
    const store = storeWithSnapshot({
      ctx: nestedCtx,
      nodeVoltages: {
        "v(vcc)": 5,
        "v(x1.ref)": 0.72,
        "v(x1.gnd_1)": 4.64,
        "v(x1.net_35)": 0.64,
      },
    });
    const out = resolve(store, { context: nestedCtx });
    expect(out.status).toBe("valid");
    expect(out.mappedCount).toBe(5);
    expect(out.totalCount).toBe(5);
    expect(out.hints?.nodes.GND?.voltage).toBe(0);
    expect(out.hints?.nodes.VCC?.voltage).toBe(5);
    expect(out.hints?.nodes.ref?.voltage).toBe(0.72);
    expect(out.hints?.nodes.GND_1?.voltage).toBe(4.64);
    expect(out.hints?.nodes["Net 35"]?.voltage).toBe(0.64);
  });
});

describe("verticalPlacementFromPreferences", () => {
  test("auto/undefined/invalid values disable the budget", () => {
    expect(verticalPlacementFromPreferences({ maxDeviceRows: null, rowLimitMode: "soft" })).toEqual({});
    expect(
      verticalPlacementFromPreferences({ maxDeviceRows: 0, rowLimitMode: "strict" } as never),
    ).toEqual({});
    expect(
      verticalPlacementFromPreferences({ maxDeviceRows: -2, rowLimitMode: "soft" } as never),
    ).toEqual({});
    expect(
      verticalPlacementFromPreferences({ maxDeviceRows: 3.5, rowLimitMode: "soft" } as never),
    ).toEqual({});
    expect(
      verticalPlacementFromPreferences({ maxDeviceRows: Number.NaN, rowLimitMode: "soft" }),
    ).toEqual({});
  });

  test("valid positive integer rows produce soft/strict placement options", () => {
    expect(verticalPlacementFromPreferences({ maxDeviceRows: 4, rowLimitMode: "soft" })).toEqual({
      maxRows: 4,
      mode: "soft",
    });
    expect(verticalPlacementFromPreferences({ maxDeviceRows: 12, rowLimitMode: "strict" })).toEqual({
      maxRows: 12,
      mode: "strict",
    });
  });
});
