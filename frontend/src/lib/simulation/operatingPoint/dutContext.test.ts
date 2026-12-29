import { describe, expect, test } from "vitest";
import type { FloorplanRegion, SpiceConfig } from "shared";
import {
  buildConfigureOperatingPointUrl,
  buildGeneratorNetAliases,
  buildOperatingPointDutContext,
  buildOperatingPointDutInventory,
  findRegionForSubcircuit,
  mergeOperatingPointSpiceConfig,
  resolveRegionScopeSelection,
  subcircuitNameForRegion,
  type OperatingPointDutInventory,
} from "./dutContext";
import { resolveOperatingPointLayout, type OperatingPointLayoutContext } from "./layoutState";
import { computeOperatingPointFingerprints } from "./fingerprints";
import { buildDutMappingContext } from "./integration";
import { DcOperatingPointStore, MemoryStorage } from "./store";
import type {
  DcOperatingPointSnapshot,
  DcSetupConfig,
  OperatingPointScope,
  OperatingPointStatus,
} from "./types";

const DIE_ID = "die-new-test-2937";
const MODULE_NAME = "new_test_2937";
const REGION_ID = "2f0f8a10-1d2e-4c5b-9a70-7b6c5d4e3f21";

const spectreFixture = [
  `.subckt ${MODULE_NAME} (GND VCC ref)`,
  `Xbg (GND VCC ref) bandgap`,
  `.ends ${MODULE_NAME}`,
  `.subckt bandgap (GND VCC ref)`,
  `R1 (VCC ref) resistor r=10k`,
  `R2 (ref GND) resistor r=10k`,
  `.ends bandgap`,
].join("\n");

const namedNets = new Map<number, string>([
  [1, "GND"],
  [2, "VCC"],
  [3, "ref"],
]);

const validConfig: DcSetupConfig = {
  mode: "dcSetup",
  excitations: [
    { terminal: "GND", kind: "reference" },
    { terminal: "VCC", kind: "dc_voltage", value: 5 },
  ],
};

function region(overrides: Partial<FloorplanRegion> = {}): FloorplanRegion {
  return {
    id: REGION_ID,
    name: "bandgap",
    kind: "rect",
    geometry: [
      { x: 0, y: 0 },
      { x: 100, y: 100 },
    ],
    color: "#4f8cff",
    createdBy: null,
    createdByName: null,
    createdAt: null,
    reservedBy: null,
    reservedByName: null,
    reservedAt: null,
    ...overrides,
  };
}

function fixtureInventory(): OperatingPointDutInventory {
  const base = buildOperatingPointDutInventory({
    annotations: undefined,
    fullNetlistSpectre: spectreFixture,
    mergedConfig: {},
  });
  return { ...base, namedNets };
}

const modelState = {
  modelSelection: {},
  customModels: "* models\n",
  directives: "* testbench\n.op\n",
};

function contextFor(
  selectedSubcircuit: string | null,
  overrides: Partial<{
    inventory: OperatingPointDutInventory;
    backend: "wasm" | "server";
    binPath: string;
  }> = {},
) {
  return buildOperatingPointDutContext({
    dieId: DIE_ID,
    moduleName: MODULE_NAME,
    inventory: overrides.inventory ?? fixtureInventory(),
    selectedSubcircuit,
    modelSelection: modelState.modelSelection,
    customModels: modelState.customModels,
    directives: modelState.directives,
    backend: overrides.backend ?? "wasm",
    binPath: overrides.binPath,
  });
}

function analogDutContext(input: {
  inventory?: OperatingPointDutInventory;
  regions?: FloorplanRegion[];
  selectedRegion: string | null;
  dutParam?: string | null;
}) {
  const inventory = input.inventory ?? fixtureInventory();
  const scope = resolveRegionScopeSelection({
    regions: input.regions ?? [region()],
    allSubcircuits: inventory.allSubcircuits,
    selectedRegion: input.selectedRegion,
    dutParam: input.dutParam,
    moduleName: MODULE_NAME,
  });
  return {
    scope,
    dut: contextFor(scope.selectedSubcircuit, { inventory }),
  };
}

function storeWith(input: {
  ctx: OperatingPointLayoutContext;
  config?: DcSetupConfig | null;
  snapshot?: boolean;
  status?: OperatingPointStatus;
  stale?: boolean;
  nodeVoltages?: Record<string, number>;
  snapshotScope?: OperatingPointScope;
}) {
  const storage = new MemoryStorage();
  const store = new DcOperatingPointStore({ storage });
  const config = input.config === undefined ? validConfig : input.config;
  if (config) {
    store.setDcSetupConfig(
      { projectId: DIE_ID, dieId: input.ctx.dieId, scope: input.ctx.scope },
      config,
    );
  }
  if (input.snapshot !== false) {
    const snapshotScope = input.snapshotScope ?? input.ctx.scope;
    const mapping = buildDutMappingContext({
      scope: snapshotScope,
      dutNetlist: input.ctx.dutNetlist,
      namedNets: input.ctx.namedNets,
      ...(config ? { config } : {}),
    });
    const fingerprints = computeOperatingPointFingerprints({
      scope: snapshotScope,
      dutNetlist: input.ctx.dutNetlist,
      config: config ?? { mode: "dcSetup", excitations: [] },
      mapping: { exportedNames: mapping.exportedNames, instancePath: snapshotScope.instancePath },
    });
    const snapshot: DcOperatingPointSnapshot = {
      id: "op-1",
      projectId: DIE_ID,
      dieId: input.ctx.dieId,
      scope: snapshotScope,
      backend: "wasm",
      netlistFingerprint: input.stale ? "outdated-netlist" : fingerprints.netlist,
      modelsFingerprint: fingerprints.models,
      excitationFingerprint: fingerprints.excitation,
      mappingFingerprint: fingerprints.mapping,
      createdAt: "2026-01-01T00:00:00.000Z",
      status: input.status ?? "valid",
      nodeVoltages: input.nodeVoltages ?? { "v(vcc)": 5, "v(ref)": 2.5, "v(gnd)": 0 },
      diagnostics: { messages: [] },
    };
    store.setSnapshot(snapshot);
  }
  return store;
}

describe("mergeOperatingPointSpiceConfig", () => {
  test("merges live global preferences over the raw backend config without mutating it", () => {
    const backend: SpiceConfig = {
      vdd: "VCC",
      gnd: "GND",
      resistorFormat: "ohms",
      sheetR_ohms: { film: 500, poly: 1000, pb: 250 },
      capDensity_fF_um2: 10,
      matchTolerancePercent: 0,
    };
    const merged = mergeOperatingPointSpiceConfig(backend, { poly: 1200, npl: 10 }, 12);
    expect(merged).toEqual({
      vdd: "VCC",
      gnd: "GND",
      resistorFormat: "ohms",
      sheetR_ohms: { film: 500, poly: 1200, pb: 250, npl: 10 },
      capDensity_fF_um2: 12,
      matchTolerancePercent: 0,
    });
    expect(backend.sheetR_ohms).toEqual({ film: 500, poly: 1000, pb: 250 });
    expect(backend.capDensity_fF_um2).toBe(10);
  });
});

describe("Analog Netlist vs Spice Sim DUT context parity", () => {
  test("full and subcircuit scopes produce identical OP contexts", () => {
    const inventory = fixtureInventory();
    expect(inventory.allSubcircuits.map((s) => s.name)).toEqual(["bandgap"]);

    const spiceFull = contextFor(null, { inventory });
    const analogFull = analogDutContext({ inventory, selectedRegion: "" });
    expect(analogFull.scope).toEqual({
      selectedRegion: "",
      selectedSubcircuit: null,
      autoSelectRegionId: null,
    });
    expect(spiceFull.opScope).toEqual({ kind: "full", name: MODULE_NAME });
    expect(analogFull.dut.opScope).toEqual(spiceFull.opScope);
    expect(analogFull.dut.context).toEqual(spiceFull.context);

    const spiceBandgap = contextFor("bandgap", { inventory });
    const analogBandgap = analogDutContext({ inventory, selectedRegion: REGION_ID });
    expect(analogBandgap.scope).toEqual({
      selectedRegion: REGION_ID,
      selectedSubcircuit: "bandgap",
      autoSelectRegionId: null,
    });
    expect(spiceBandgap.opScope).toEqual({ kind: "subcircuit", name: "bandgap" });
    expect(analogBandgap.dut.opScope).toEqual(spiceBandgap.opScope);
    expect(analogBandgap.dut.context).toEqual(spiceBandgap.context);
    expect(analogBandgap.dut.dutNetlist).toBe(spiceBandgap.dutNetlist);
    expect(analogBandgap.dut.customTestbenchNetlist).toBe(spiceBandgap.customTestbenchNetlist);
  });

  test("both entry points resolve the same status for full and bandgap scopes", () => {
    for (const selectedRegion of ["", REGION_ID] as const) {
      const analog = analogDutContext({ selectedRegion });
      const spice = contextFor(analog.scope.selectedSubcircuit);
      const empty = new DcOperatingPointStore({ storage: new MemoryStorage() });
      const analogResolved = resolveOperatingPointLayout({
        enabled: true,
        context: analog.dut.context,
        voltageInfluence: "balanced",
        store: empty,
      });
      const spiceResolved = resolveOperatingPointLayout({
        enabled: true,
        context: spice.context,
        voltageInfluence: "balanced",
        store: empty,
      });
      // No config yet: both report the same notConfigured state rather than
      // Analog Netlist defaulting to unavailable/noOperatingPoint.
      expect(analogResolved.status).toBe("notConfigured");
      expect(analogResolved.reason).toBe(spiceResolved.reason);
      expect(analogResolved.diagnostics).toEqual(spiceResolved.diagnostics);

      const configuredStore = storeWith({ ctx: analog.dut.context, snapshot: false });
      const analogReady = resolveOperatingPointLayout({
        enabled: true,
        context: analog.dut.context,
        voltageInfluence: "balanced",
        store: configuredStore,
      });
      const spiceReady = resolveOperatingPointLayout({
        enabled: true,
        context: spice.context,
        voltageInfluence: "balanced",
        store: configuredStore,
      });
      expect(analogReady.status).toBe("readyToRun");
      expect(analogReady.status).toBe(spiceReady.status);
      expect(analogReady.configured).toBe(true);
      expect(analogReady.deckResult?.diagnostics.modelValidation.missingModels).toEqual([]);
    }
  });
});

describe("resolveRegionScopeSelection", () => {
  test("maps a Spice Sim subcircuit back to its floorplan region id", () => {
    const regions = [region(), region({ id: "other-region", name: "amp" })];
    expect(findRegionForSubcircuit(regions, "bandgap")?.id).toBe(REGION_ID);
    expect(findRegionForSubcircuit(regions, "BANDGAP")?.id).toBe(REGION_ID);
    expect(findRegionForSubcircuit(regions, null)).toBeNull();
    expect(findRegionForSubcircuit(regions, "")).toBeNull();
    expect(findRegionForSubcircuit(regions, "no_such_block")).toBeNull();
  });

  test("maps region ids through the generated subcircuit name", () => {
    expect(subcircuitNameForRegion(region())).toBe("bandgap");
    expect(subcircuitNameForRegion(region({ id: "12345678-aaaa", name: "" })))
      .toBe("Region_12345678");
    const inventory = fixtureInventory();
    const emptyName = resolveRegionScopeSelection({
      regions: [region({ id: "12345678-aaaa", name: "" })],
      allSubcircuits: inventory.allSubcircuits,
      selectedRegion: "12345678-aaaa",
      moduleName: MODULE_NAME,
    });
    expect(emptyName.selectedSubcircuit).toBeNull();
    expect(emptyName.selectedRegion).toBe("12345678-aaaa");

    const caseInsensitive = resolveRegionScopeSelection({
      regions: [region({ name: "BandGap" })],
      allSubcircuits: inventory.allSubcircuits,
      selectedRegion: REGION_ID,
      moduleName: MODULE_NAME,
    });
    expect(caseInsensitive.selectedSubcircuit).toBe("bandgap");
  });

  test("?dut=bandgap deep link auto-selects the matching region", () => {
    const inventory = fixtureInventory();
    for (const dutParam of ["bandgap", "BANDGAP"]) {
      const out = resolveRegionScopeSelection({
        regions: [region()],
        allSubcircuits: inventory.allSubcircuits,
        selectedRegion: null,
        dutParam,
        moduleName: MODULE_NAME,
      });
      expect(out).toEqual({
        selectedRegion: REGION_ID,
        selectedSubcircuit: "bandgap",
        autoSelectRegionId: REGION_ID,
      });
    }
  });

  test("full module name, unknown values and explicit All stay full", () => {
    const inventory = fixtureInventory();
    const regions = [region(), region({ id: "same-name-region", name: MODULE_NAME })];
    const fullByModule = resolveRegionScopeSelection({
      regions,
      allSubcircuits: inventory.allSubcircuits,
      selectedRegion: null,
      dutParam: MODULE_NAME,
      moduleName: MODULE_NAME,
    });
    expect(fullByModule).toEqual({
      selectedRegion: null,
      selectedSubcircuit: null,
      autoSelectRegionId: null,
    });

    const unknown = resolveRegionScopeSelection({
      regions: [region()],
      allSubcircuits: inventory.allSubcircuits,
      selectedRegion: null,
      dutParam: "no_such_block",
      moduleName: MODULE_NAME,
    });
    expect(unknown).toEqual({
      selectedRegion: null,
      selectedSubcircuit: null,
      autoSelectRegionId: null,
    });

    const explicitAll = resolveRegionScopeSelection({
      regions: [region()],
      allSubcircuits: inventory.allSubcircuits,
      selectedRegion: "",
      dutParam: "bandgap",
      moduleName: MODULE_NAME,
    });
    expect(explicitAll).toEqual({
      selectedRegion: "",
      selectedSubcircuit: null,
      autoSelectRegionId: null,
    });

    const staleRegion = resolveRegionScopeSelection({
      regions: [region()],
      allSubcircuits: inventory.allSubcircuits,
      selectedRegion: "removed-region",
      dutParam: "bandgap",
      moduleName: MODULE_NAME,
    });
    expect(staleRegion).toEqual({
      selectedRegion: "removed-region",
      selectedSubcircuit: null,
      autoSelectRegionId: null,
    });
  });
});

describe("buildConfigureOperatingPointUrl", () => {
  test("full DUT uses the module scope name and preserves return parameters", () => {
    const url = new URL(
      buildConfigureOperatingPointUrl({
        dieId: DIE_ID,
        pathname: "/analog-netlist",
        search: `?die=${DIE_ID}&view=schematic`,
        scope: { name: MODULE_NAME },
        dutName: "chip",
        moduleName: MODULE_NAME,
      }),
      "http://localhost",
    );
    expect(url.pathname).toBe("/spice-sim");
    expect(url.searchParams.get("die")).toBe(DIE_ID);
    expect(url.searchParams.get("dut")).toBe(MODULE_NAME);
    expect(url.searchParams.get("dcsetup")).toBe("1");
    const returnTo = new URL(url.searchParams.get("returnTo")!, "http://localhost");
    expect(returnTo.pathname).toBe("/analog-netlist");
    expect(returnTo.searchParams.get("die")).toBe(DIE_ID);
    expect(returnTo.searchParams.get("view")).toBe("schematic");
    expect(returnTo.searchParams.get("dut")).toBe(MODULE_NAME);
  });

  test("subcircuit scope sets dut=bandgap in both URL and returnTo", () => {
    const url = new URL(
      buildConfigureOperatingPointUrl({
        dieId: DIE_ID,
        pathname: "/analog-netlist",
        search: `?die=${DIE_ID}&dut=old&assistantView=code`,
        scope: { name: "bandgap" },
        dutName: "bandgap",
        moduleName: MODULE_NAME,
      }),
      "http://localhost",
    );
    expect(url.searchParams.get("dut")).toBe("bandgap");
    const returnTo = new URL(url.searchParams.get("returnTo")!, "http://localhost");
    expect(returnTo.searchParams.get("dut")).toBe("bandgap");
    expect(returnTo.searchParams.get("assistantView")).toBe("code");
  });
});

describe("OP layout resolver over Analog Netlist contexts", () => {
  test("valid snapshot yields placement and overlay hints for both scopes", () => {
    for (const selectedRegion of ["", REGION_ID] as const) {
      const { dut } = analogDutContext({ selectedRegion });
      const store = storeWith({ ctx: dut.context });
      const enabled = resolveOperatingPointLayout({
        enabled: true,
        context: dut.context,
        voltageInfluence: "balanced",
        store,
      });
      expect(enabled.status).toBe("valid");
      expect(enabled.canApplyHints).toBe(true);
      expect(enabled.hints?.nodes.VCC?.voltage).toBe(5);
      expect(enabled.hints?.nodes.ref?.voltage).toBe(2.5);
      expect(enabled.overlayHints).toEqual(enabled.hints);

      const disabled = resolveOperatingPointLayout({
        enabled: false,
        context: dut.context,
        voltageInfluence: "balanced",
        store,
      });
      expect(disabled.status).toBe("disabled");
      expect(disabled.hints).toBeUndefined();
      expect(disabled.overlayHints?.nodes.VCC?.voltage).toBe(5);
    }
  });

  test("stale snapshot is reported as outdated and never applied", () => {
    const { dut } = analogDutContext({ selectedRegion: REGION_ID });
    const store = storeWith({ ctx: dut.context, stale: true });
    const out = resolveOperatingPointLayout({
      enabled: true,
      context: dut.context,
      voltageInfluence: "balanced",
      store,
    });
    expect(out.status).toBe("stale");
    expect(out.reason).toBe("outdated");
    expect(out.canApplyHints).toBe(false);
    expect(out.hints).toBeUndefined();
    expect(out.overlayHints).toBeUndefined();
  });

  test("missing snapshot reports readyToRun when config and models are valid", () => {
    for (const selectedRegion of ["", REGION_ID] as const) {
      const { dut } = analogDutContext({ selectedRegion });
      const store = storeWith({ ctx: dut.context, snapshot: false });
      const out = resolveOperatingPointLayout({
        enabled: true,
        context: dut.context,
        voltageInfluence: "balanced",
        store,
      });
      expect(out.status).toBe("readyToRun");
      expect(out.reason).toBeNull();
      expect(out.configured).toBe(true);
      expect(out.canApplyHints).toBe(false);
    }
  });

  test("missing config reports notConfigured rather than unavailable", () => {
    for (const selectedRegion of ["", REGION_ID] as const) {
      const { dut } = analogDutContext({ selectedRegion });
      const store = storeWith({ ctx: dut.context, config: null, snapshot: false });
      const out = resolveOperatingPointLayout({
        enabled: true,
        context: dut.context,
        voltageInfluence: "balanced",
        store,
      });
      expect(out.status).toBe("notConfigured");
      expect(out.reason).toBe("notConfigured");
    }
  });

  test("snapshot from the other block is reported and never applied", () => {
    const full = analogDutContext({ selectedRegion: "" });
    const bandgap = analogDutContext({ selectedRegion: REGION_ID });

    // Only a bandgap snapshot exists; resolving the full DUT must report
    // otherBlock instead of borrowing it.
    const onlyBandgap = storeWith({
      ctx: bandgap.dut.context,
      config: null,
      snapshotScope: bandgap.dut.opScope,
    });
    const fullOut = resolveOperatingPointLayout({
      enabled: true,
      context: full.dut.context,
      voltageInfluence: "balanced",
      store: onlyBandgap,
    });
    expect(fullOut.status).toBe("unavailable");
    expect(fullOut.reason).toBe("otherBlock");
    expect(fullOut.otherBlockSnapshot?.scope).toEqual({ kind: "subcircuit", name: "bandgap" });
    expect(fullOut.hints).toBeUndefined();

    // A stored config for bandgap does not configure the full DUT either.
    const bandgapConfig = storeWith({
      ctx: bandgap.dut.context,
      snapshot: false,
    });
    const fullNoConfig = resolveOperatingPointLayout({
      enabled: true,
      context: full.dut.context,
      voltageInfluence: "balanced",
      store: bandgapConfig,
    });
    expect(fullNoConfig.status).toBe("notConfigured");
    expect(fullNoConfig.reason).toBe("notConfigured");
    expect(fullNoConfig.configured).toBe(false);
  });
});

describe("buildGeneratorNetAliases", () => {
  test("mirrors the generator alias rename while skipping VDD/GND/reference aliases", () => {
    const nets = new Map<number, string>([
      [1, "GND"],
      [2, "VCC"],
      [113, "Net 54"],
      [126, "Net 116"],
      [169, "Net 70"],
      [170, "Already there"],
    ]);
    const regions = [
      region({
        portAliases: {
          "1": "GND_1",
          "2": "VCC_1",
          "113": "VCC_1",
          "126": "ref",
          "169": "GND_1",
          "170": "raw.alias",
        },
      }),
    ];
    const aliases = buildGeneratorNetAliases(regions, nets, { vdd: "VCC", gnd: "GND" });
    expect([...aliases.entries()]).toEqual([
      [113, "VCC_1"],
      [126, "ref"],
      [169, "GND_1"],
      [170, "raw_alias"],
    ]);
  });

  test("returns an empty map without regions or aliases", () => {
    expect(buildGeneratorNetAliases(undefined, namedNets, {}).size).toBe(0);
    expect(buildGeneratorNetAliases([region()], namedNets, {}).size).toBe(0);
  });
});
