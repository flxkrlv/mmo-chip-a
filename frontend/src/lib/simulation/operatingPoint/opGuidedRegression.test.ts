import { describe, expect, test } from "vitest";
import {
  buildScene,
  buildVoltageOverlay,
  circuitFromDevices,
  convertLayoutToProject,
  deviceKey,
  layoutCircuit,
  loadCircuit,
  renderSchematicSvg,
  sceneToLayoutDocument,
  voltageOverlayColor,
  type ElectricalLayoutHints,
  type SchematicScene,
} from "netlistdraw";
import {
  electricalEquivalenceViolations,
  inspectVisibleGeometry,
} from "./layoutBenchmark";
import {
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
} from "./types";
import { collapseEquivalentDevices } from "../../schematic/equivalentDevices";

const divider = "V1 VDD 0 5\nR1 VDD out 1k\nR2 out 0 1k";
const chain = [
  "V1 VDD 0 5",
  "R1 VDD n1 1k",
  "R2 n1 n2 1k",
  "R3 n2 n3 1k",
  "R4 n3 n4 1k",
  "R5 n4 n5 1k",
  "R6 n5 n6 1k",
  "R7 n6 0 1k",
].join("\n");

/**
 * Explicitly synthetic fixture potentials for deterministic layout tests.
 * These are NOT ngspice results.
 */
function syntheticHints(
  circuit: ReturnType<typeof loadCircuit>,
  influence: ElectricalLayoutHints["influence"] = "balanced",
  confidence = 0.95,
): ElectricalLayoutHints {
  const nodes: NonNullable<ElectricalLayoutHints["nodes"]> = {};
  const sorted = [...circuit.namedNets.entries()].sort((a, b) => a[0] - b[0]);
  for (const [id, name] of sorted) {
    const folded = name.toLowerCase();
    const voltage =
      folded === "0" || folded === "vss" || folded === "gnd" ? 0
        : folded === "vdd" || folded === "vcc" ? 5
          : Number((((id * 37) % 41) / 10 + 0.2).toFixed(1));
    nodes[name] = { voltage, confidence };
  }
  return { nodes, influence, referenceVoltage: 0, supplyVoltage: 5 };
}

function checkScene(scene: SchematicScene, hiddenBulk = new Set<string>()) {
  const report = inspectVisibleGeometry(scene);
  const errors = report.connectivityErrors.filter((error) =>
    ![...hiddenBulk].some((key) => error === `${key}.B missing anchor`));
  expect(errors).toEqual([]);
  expect(report.contacts).toBe(0);
  expect(report.symbolOverlaps).toBe(0);
  expect(report.wireIntrusions).toBe(0);
  return report;
}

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

function context(): OperatingPointLayoutContext {
  return {
    dieId: "die-1",
    scope,
    dutName: "div",
    dutLabel: "DUT: div",
    dutNetlist,
    customTestbenchNetlist: dutNetlist,
    namedNets,
    backend: "wasm",
  };
}

function storeWithSnapshot(options: {
  nodeVoltages?: Record<string, number>;
  status?: DcOperatingPointSnapshot["status"];
  scopeOverride?: OperatingPointScope;
  outdated?: boolean;
} = {}) {
  const storage = new MemoryStorage();
  const store = new DcOperatingPointStore({ storage });
  const ctx = context();
  const sc = options.scopeOverride ?? ctx.scope;
  store.setDcSetupConfig({ projectId: "die-1", dieId: ctx.dieId, scope: sc }, validConfig);
  const mapping = buildDutMappingContext({
    scope: sc,
    dutNetlist: ctx.dutNetlist,
    namedNets: ctx.namedNets,
    config: validConfig,
  });
  const fingerprints = computeOperatingPointFingerprints({
    scope: sc,
    dutNetlist: ctx.dutNetlist,
    config: validConfig,
    mapping: { exportedNames: mapping.exportedNames, instancePath: sc.instancePath },
  });
  store.setSnapshot({
    id: "op-1",
    projectId: "die-1",
    dieId: ctx.dieId,
    scope: sc,
    backend: "wasm",
    netlistFingerprint: options.outdated ? "outdated-netlist" : fingerprints.netlist,
    modelsFingerprint: fingerprints.models,
    excitationFingerprint: fingerprints.excitation,
    mappingFingerprint: fingerprints.mapping,
    createdAt: "2026-01-01T00:00:00.000Z",
    status: options.status ?? "valid",
    nodeVoltages: options.nodeVoltages ?? { "v(vdd)": 5, "v(out)": 2.5 },
    diagnostics: { messages: [] },
  });
  return store;
}

describe("Gate 8.1 MMO regression — equivalents, nodes, geometry and layout", () => {
  test("collapse equivalents keeps device terminals and layout guarantees under OP and row budget", async () => {
    const circuit = loadCircuit("R1 a out 12\nR2 out a 6\nR3 b out 4\nR4 out b 8");
    const reduced = collapseEquivalentDevices(circuit.devices, {
      namedNets: circuit.namedNets,
      protectedNets: [...circuit.namedNets.entries()]
        .filter(([, name]) => name === "out")
        .map(([id]) => id),
      vdd: "VDD",
      gnd: "GND",
    });
    expect(reduced.equivalents.size).toBe(2);
    expect(reduced.devices).toHaveLength(2);

    const reducedCircuit = circuitFromDevices({
      moduleName: "equivalents",
      devices: reduced.devices,
      namedNets: circuit.namedNets,
      ports: [],
      vdd: "VDD",
      gnd: "GND",
    });
    const hints = syntheticHints(reducedCircuit, "balanced");
    const baselineLayout = await layoutCircuit(reducedCircuit);
    const baselineScene = buildScene(reducedCircuit, baselineLayout);
    const layout = await layoutCircuit(reducedCircuit, {
      electricalHints: hints,
      verticalPlacement: { maxRows: 3, mode: "strict" },
    });
    const scene = buildScene(reducedCircuit, layout);

    expect(scene.nodes.filter((node) => node.kind === "device").map((node) => node.key).sort())
      .toEqual(reduced.devices.map(deviceKey).sort());
    expect(electricalEquivalenceViolations(baselineScene, scene)).toEqual([]);
    expect(layout.diagnostics?.operatingPoint).toBe("valid");
    expect(layout.diagnostics?.requestedRows).toBe(3);
    expect(layout.diagnostics?.rowLimitMode).toBe("strict");
    expect(layout.diagnostics?.rowLimitSatisfied).toBe(true);
    expect(layout.diagnostics?.strictFailure).toBeUndefined();
    checkScene(scene);
  }, 30_000);

  test("row budgets 3/4/6 are independent of OP hints and preserve geometry guarantees", async () => {
    const circuit = loadCircuit(chain);
    const baselineLayout = await layoutCircuit(circuit);
    const baselineRows = baselineLayout.diagnostics?.actualRows ?? 0;
    expect(baselineRows).toBeGreaterThan(6);
    const baselineScene = buildScene(circuit, baselineLayout);
    const hints = syntheticHints(circuit, "high");

    for (const maxRows of [3, 4, 6]) {
      for (const engine of ["semantic", "elk"] as const) {
        for (const withHints of [false, true]) {
          const layout = await layoutCircuit(circuit, {
            engine,
            ...(withHints ? { electricalHints: hints } : {}),
            verticalPlacement: { maxRows, mode: "strict" },
          });
          expect(layout.diagnostics?.requestedRows).toBe(maxRows);
          expect(layout.diagnostics?.rowLimitMode).toBe("strict");
          expect(layout.diagnostics?.rowLimitSatisfied).toBe(true);
          expect(layout.diagnostics?.strictFailure).toBeUndefined();
          expect(layout.diagnostics?.rowViolations).toBe(0);
          expect(layout.diagnostics?.actualRows).toBeLessThanOrEqual(maxRows);
          expect(layout.diagnostics?.operatingPoint).toBe(withHints ? "valid" : "off");
          if (engine === "semantic") {
            const scene = buildScene(circuit, layout);
            expect(electricalEquivalenceViolations(baselineScene, scene)).toEqual([]);
            checkScene(scene);
          }
        }
      }
    }
  }, 60_000);

  test("vertical OP placement puts supply-referenced mirrors on top and 0 V/0.7 V bias near the bottom", async () => {
    const text = [
      "V1 VCC_1 GND_1 20",
      "M1 d1 d1 VCC_1 VCC_1 pch w=4u l=1u",
      "M2 out d1 VCC_1 VCC_1 pch w=4u l=1u",
      "I1 VCC_1 bias 10u",
      "Q1 bias bias GND_1 npn",
      "R1 d1 GND_1 10k",
      "R2 out GND_1 10k",
      "R3 bias GND_1 1k",
      "R0 n0 GND_1 1k",
    ].join("\n");
    const circuit = loadCircuit(text, { format: "spice" });
    const railOptions = { vdd: "VCC", gnd: "GND" };
    const nodes: NonNullable<ElectricalLayoutHints["nodes"]> = {
      VCC_1: { voltage: 20 },
      GND_1: { voltage: 0 },
      d1: { voltage: 18 },
      out: { voltage: 10 },
      bias: { voltage: 0.7 },
      n0: { voltage: 0 },
    };
    const baselineLayout = await layoutCircuit(circuit, { engine: "semantic", ...railOptions });
    const baselineScene = buildScene(circuit, baselineLayout);

    for (const influence of ["balanced", "high"] as const) {
      const layout = await layoutCircuit(circuit, {
        engine: "semantic",
        ...railOptions,
        electricalHints: { nodes, influence, referenceVoltage: 0, supplyVoltage: 20 },
      });
      const scene = buildScene(circuit, layout);
      const centerY = (key: string) =>
        scene.positions[key].y + scene.nodes.find((node) => node.key === key)!.size.h / 2;
      expect(layout.diagnostics?.operatingPoint).toBe("valid");
      expect(electricalEquivalenceViolations(baselineScene, scene)).toEqual([]);

      expect(centerY("V1")).toBeLessThan(centerY("R1"));
      expect(centerY("M1")).toBeCloseTo(centerY("M2"), 1);
      expect(centerY("M1")).toBeLessThanOrEqual(centerY("V1") + 1);
      expect(centerY("Q1")).toBeCloseTo(centerY("R3"), 1);
      expect(centerY("Q1")).toBeGreaterThan(centerY("R1") + 1);
      const belowBias = circuit.devices
        .map((device) => device.instanceName ?? device.id)
        .filter((key) => centerY(key) > centerY("Q1") + 1);
      expect(belowBias).toEqual(["R0"]);

      const supplies = scene.nodes
        .filter((node) => node.kind === "power")
        .map((node) => ({ key: node.key, kind: node.powerKind, label: node.label }))
        .sort((a, b) => a.key.localeCompare(b.key, "en"));
      expect(supplies).toEqual([
        { key: "GND_1:2", kind: "gnd", label: "GND_1" },
        { key: "VCC_1:1", kind: "vcc", label: "VCC_1" },
      ]);
      checkScene(scene);

      const folded = await layoutCircuit(circuit, {
        engine: "semantic",
        ...railOptions,
        electricalHints: { nodes, influence, referenceVoltage: 0, supplyVoltage: 20 },
        verticalPlacement: { maxRows: 3, mode: "strict" },
      });
      expect(folded.diagnostics?.rowLimitSatisfied).toBe(true);
      expect(folded.diagnostics?.strictFailure).toBeUndefined();
      expect(folded.diagnostics?.actualRows).toBeLessThanOrEqual(3);
      const foldedScene = buildScene(circuit, folded);
      expect(electricalEquivalenceViolations(baselineScene, foldedScene)).toEqual([]);
      checkScene(foldedScene);
    }

    // Low influence stays orientation-only and never promotes suffix-named
    // rails into OP-derived supply symbols.
    const low = await layoutCircuit(circuit, {
      engine: "semantic",
      ...railOptions,
      electricalHints: { nodes, influence: "low", referenceVoltage: 0, supplyVoltage: 20 },
    });
    const lowScene = buildScene(circuit, low);
    expect(lowScene.nodes.filter((node) => node.kind === "power")).toEqual([]);
  }, 30_000);

  test("MOS bulk visibility stays correct with hints and row budgets", async () => {
    const text = [
      "VDD vdd 1 1.8",
      "VSS vss 1 0",
      "MN out gate source vss nch w=1u l=0.18u",
      "MP outp gatep sourcep vdd pch w=2u l=0.18u",
      "MX xout xgate xsource body_bias nch w=1u l=0.18u",
      "R1 body_bias 0 1k",
    ].join("\n");
    const circuit = loadCircuit(text, { format: "spice" });
    const hints = syntheticHints(circuit, "balanced");
    for (const hideStandardMosBulk of [false, true]) {
      const layout = await layoutCircuit(circuit, {
        hideStandardMosBulk,
        electricalHints: hints,
        verticalPlacement: { maxRows: 2, mode: "strict" },
      });
      const scene = buildScene(circuit, layout, { hideStandardMosBulk });
      const template = (name: string) =>
        scene.nodes.find((node) => node.key === name)!.template!;
      if (hideStandardMosBulk) {
        expect(template("MN").type).toBe("transistor_nmos_3terminal");
        expect(template("MP").type).toBe("transistor_pmos_3terminal");
        expect(template("MN").pins.some((pin) => pin.pid === "B")).toBe(false);
        expect(template("MP").pins.some((pin) => pin.pid === "B")).toBe(false);
      } else {
        expect(template("MN").pins.some((pin) => pin.pid === "B")).toBe(true);
        expect(template("MP").pins.some((pin) => pin.pid === "B")).toBe(true);
      }
      // Non-standard body bias must always remain visible and electrically present.
      expect(template("MX").pins.some((pin) => pin.pid === "B")).toBe(true);
      expect(scene.devices.find((device) => device.instanceName === "MN")!.terminals
        .some((terminal) => terminal.name === "B")).toBe(true);
      checkScene(scene, hideStandardMosBulk ? new Set(["MN", "MP"]) : new Set());
    }
  }, 30_000);

  test("hierarchical block layout and manual saved positions survive hints and row budget", async () => {
    const circuit = circuitFromDevices({
      moduleName: "hierarchy",
      devices: loadCircuit("Rtop in out 1k").devices,
      namedNets: new Map([[1, "in"], [2, "out"]]),
      blocks: [{
        regionId: "core",
        name: "core",
        nets: [
          { netId: 1, name: "in", direction: "input" },
          { netId: 2, name: "out", direction: "output" },
        ],
      }],
      ports: [
        { netId: 1, name: "in", direction: "input" },
        { netId: 2, name: "out", direction: "output" },
      ],
      vdd: "VDD",
      gnd: "GND",
    });
    const hints: ElectricalLayoutHints = {
      nodes: { in: { voltage: 5 }, out: { voltage: 1.2 } },
      referenceVoltage: 0,
      supplyVoltage: 5,
    };
    const baselineLayout = await layoutCircuit(circuit);
    const baselineScene = buildScene(circuit, baselineLayout);
    const layout = await layoutCircuit(circuit, {
      electricalHints: hints,
      verticalPlacement: { maxRows: 2, mode: "strict" },
    });
    const scene = buildScene(circuit, layout);
    expect(electricalEquivalenceViolations(baselineScene, scene)).toEqual([]);
    expect(scene.blocks.map((block) => block.regionId)).toEqual(["core"]);
    expect(scene.nodes.some((node) => node.kind === "block" && node.key === "blk:core"))
      .toBe(true);
    expect(layout.diagnostics?.rowLimitSatisfied).toBe(true);
    expect(layout.diagnostics?.strictFailure).toBeUndefined();
    checkScene(scene);

    const savedPosition = {
      x: scene.positions.Rtop.x + 47.4,
      y: scene.positions.Rtop.y + 23.6,
    };
    const manualOrientation = { rot: 90 as const, flip: "h" as const };
    const manual = buildScene(circuit, layout, {
      positions: { Rtop: savedPosition },
      orientations: { Rtop: manualOrientation },
    });
    expect(manual.positions.Rtop).toEqual(savedPosition);
    expect(manual.orientations.Rtop).toEqual(manualOrientation);
    expect(electricalEquivalenceViolations(baselineScene, manual)).toEqual([]);
    checkScene(manual);

    expect(verticalPlacementFromPreferences({ maxDeviceRows: 2, rowLimitMode: "strict" }))
      .toEqual({ maxRows: 2, mode: "strict" });
    expect(verticalPlacementFromPreferences({ maxDeviceRows: null, rowLimitMode: "strict" }))
      .toEqual({});
    expect(verticalPlacementFromPreferences({ maxDeviceRows: 2.5, rowLimitMode: "soft" }))
      .toEqual({});
  }, 30_000);

  test("vertical row budget redraws schematic geometry without DC operating point", async () => {
    const circuit = loadCircuit(chain);
    const baselineLayout = await layoutCircuit(circuit, {
      electricalHints: undefined,
      verticalPlacement: undefined,
    });
    const baselineScene = buildScene(circuit, baselineLayout);
    const baselineSvg = renderSchematicSvg(baselineScene).svg;
    expect(baselineLayout.diagnostics?.operatingPoint).toBe("off");
    expect(baselineLayout.diagnostics?.actualRows).toBeGreaterThan(3);

    for (const mode of ["soft", "strict"] as const) {
      const verticalPlacement = verticalPlacementFromPreferences({
        maxDeviceRows: 3,
        rowLimitMode: mode,
      });
      const layout = await layoutCircuit(circuit, { verticalPlacement });
      const scene = buildScene(circuit, layout);
      expect(layout.diagnostics?.operatingPoint).toBe("off");
      expect(layout.diagnostics?.requestedRows).toBe(3);
      expect(layout.diagnostics?.rowLimitMode).toBe(mode);
      expect(layout.diagnostics?.rowLimitApplied).toBe(true);
      expect(layout.diagnostics?.rowLimitSatisfied).toBe(true);
      expect(layout.diagnostics?.strictFailure).toBeUndefined();
      expect(layout.diagnostics?.actualRows).toBeLessThanOrEqual(3);
      expect(scene.positions).not.toEqual(baselineScene.positions);
      expect(renderSchematicSvg(scene).svg).not.toBe(baselineSvg);
      expect(electricalEquivalenceViolations(baselineScene, scene)).toEqual([]);
      checkScene(scene);
    }

    // Auto maps to no verticalPlacement and must restore the baseline drawing.
    const auto = await layoutCircuit(circuit, {
      verticalPlacement: verticalPlacementFromPreferences({
        maxDeviceRows: null,
        rowLimitMode: "strict",
      }),
    });
    const autoScene = buildScene(circuit, auto);
    expect(auto.diagnostics?.requestedRows).toBeUndefined();
    expect(auto.diagnostics?.rowLimitApplied).toBe(false);
    expect(autoScene.positions).toEqual(baselineScene.positions);
    expect(renderSchematicSvg(autoScene).svg).toBe(baselineSvg);
  }, 30_000);

  test("layout exchange and Analog Canvas exports keep every terminal connected", async () => {
    const circuit = loadCircuit(divider);
    const hints = syntheticHints(circuit, "balanced");
    const baselineLayout = await layoutCircuit(circuit);
    const baselineScene = buildScene(circuit, baselineLayout);
    const layout = await layoutCircuit(circuit, {
      electricalHints: hints,
      verticalPlacement: { maxRows: 3, mode: "strict" },
    });
    const scene = buildScene(circuit, layout);
    expect(electricalEquivalenceViolations(baselineScene, scene)).toEqual([]);

    const doc = sceneToLayoutDocument(scene);
    const baseDoc = sceneToLayoutDocument(baselineScene);
    expect(doc.format).toBe("mmo.schematic-layout");
    const netMembership = (layoutDoc: typeof doc) =>
      layoutDoc.nets
        .map((net) => ({
          id: net.id,
          terminals: net.terminals
            .map((terminal) => `${terminal.instance}:${terminal.pin}`)
            .sort(),
        }))
        .sort((a, b) => a.id.localeCompare(b.id, "en"));
    expect(netMembership(doc)).toEqual(netMembership(baseDoc));

    const converted = convertLayoutToProject(doc);
    expect(converted.project.schemaVersion).toBe(58);
    expect(converted.project.documents).toHaveLength(1);
  }, 30_000);
});

describe("Gate 8.1 MMO regression — OP isolation, overlay and themes", () => {
  test("fresh snapshots drive placement and overlay; disabled keeps overlay layout-neutral", async () => {
    const store = storeWithSnapshot();
    const disabled = resolveOperatingPointLayout({
      enabled: false,
      context: context(),
      voltageInfluence: "balanced",
      store,
    });
    expect(disabled.status).toBe("disabled");
    expect(disabled.canApplyHints).toBe(false);
    expect(disabled.hints).toBeUndefined();
    expect(disabled.overlayHints?.nodes.VDD?.voltage).toBe(5);
    expect(disabled.overlayHints?.nodes.OUT?.voltage).toBe(2.5);
    expect(disabled.overlayHints?.nodes.GND?.voltage).toBe(0);

    const enabled = resolveOperatingPointLayout({
      enabled: true,
      context: context(),
      voltageInfluence: "balanced",
      store,
    });
    expect(enabled.status).toBe("valid");
    expect(enabled.canApplyHints).toBe(true);
    expect(enabled.hints?.nodes.OUT?.voltage).toBe(2.5);

    const circuit = loadCircuit("V1 VDD 0 5\nR1 VDD OUT 10k\nR2 OUT GND 10k");
    const baselineLayout = await layoutCircuit(circuit);
    const baselineScene = buildScene(circuit, baselineLayout);
    const placementLayout = await layoutCircuit(circuit, {
      electricalHints: enabled.hints,
      verticalPlacement: { maxRows: 2, mode: "strict" },
    });
    const placementScene = buildScene(circuit, placementLayout);
    expect(electricalEquivalenceViolations(baselineScene, placementScene)).toEqual([]);
    expect(placementLayout.diagnostics?.operatingPoint).toBe("valid");
    expect(placementLayout.diagnostics?.requestedRows).toBe(2);
    expect(placementLayout.diagnostics?.rowLimitSatisfied).toBe(true);
    checkScene(placementScene);

    // Disabled placement does not alter the layout; overlay hints are independent.
    const disabledLayout = await layoutCircuit(circuit, {});
    const disabledScene = buildScene(circuit, disabledLayout);
    expect(electricalEquivalenceViolations(baselineScene, disabledScene)).toEqual([]);
    const labels = buildVoltageOverlay(disabledScene, disabled.overlayHints);
    const labeled = new Map(labels.map((label) => [label.netName, label.text]));
    expect(labeled.get("VDD")).toBe("5.000 V");
    expect(labeled.get("OUT")).toBe("2.500 V");
    expect(labeled.get("GND")).toBe("0 V");
    expect(labels.some((label) => !Number.isFinite(label.x) || !Number.isFinite(label.y)))
      .toBe(false);
  }, 30_000);

  test("stale and foreign-block snapshots expose no placement or overlay hints", async () => {
    const staleStore = storeWithSnapshot({ outdated: true });
    const stale = resolveOperatingPointLayout({
      enabled: true,
      context: context(),
      voltageInfluence: "balanced",
      store: staleStore,
    });
    expect(stale.status).toBe("stale");
    expect(stale.canApplyHints).toBe(false);
    expect(stale.hints).toBeUndefined();
    expect(stale.overlayHints).toBeUndefined();

    const foreignScope: OperatingPointScope = { kind: "subcircuit", name: "bandgap" };
    const foreignStore = storeWithSnapshot({ scopeOverride: foreignScope });
    const foreign = resolveOperatingPointLayout({
      enabled: true,
      context: context(),
      voltageInfluence: "balanced",
      store: foreignStore,
    });
    expect(foreign.status).toBe("unavailable");
    expect(foreign.reason).toBe("otherBlock");
    expect(foreign.canApplyHints).toBe(false);
    expect(foreign.hints).toBeUndefined();
    expect(foreign.overlayHints).toBeUndefined();

    // With stale/foreign resolved hints absent, the layout is the plain baseline.
    const circuit = loadCircuit(divider);
    const baseline = buildScene(circuit, await layoutCircuit(circuit));
    const noHints = buildScene(circuit, await layoutCircuit(circuit, {
      electricalHints: stale.hints ?? foreign.hints,
    }));
    expect(electricalEquivalenceViolations(baseline, noHints)).toEqual([]);
    expect(buildVoltageOverlay(noHints, stale.overlayHints)).toEqual([]);
    expect(buildVoltageOverlay(noHints, foreign.overlayHints)).toEqual([]);
  }, 30_000);

  test("DC voltage overlay omits unknown nodes and respects Light/Dark themes", async () => {
    const circuit = loadCircuit(divider);
    const scene = buildScene(circuit, await layoutCircuit(circuit));
    const hints: ElectricalLayoutHints = {
      nodes: {
        VDD: { voltage: 5 },
        out: { voltage: 0.7124 },
        unknown_net: { voltage: 3.3 },
        GND: { voltage: Number.NaN },
      },
    };
    const labels = buildVoltageOverlay(scene, hints);
    expect(labels.map((label) => label.netName).sort()).toEqual(["VDD", "out"]);
    expect(labels.find((label) => label.netName === "unknown_net")).toBeUndefined();
    expect(labels.find((label) => label.netName === "GND")).toBeUndefined();
    expect(labels.find((label) => label.netName === "out")!.text).toBe("712.4 mV");
    expect(voltageOverlayColor("light")).toBe("#0f766e");
    expect(voltageOverlayColor("dark")).toBe("#5eead4");

    for (const theme of ["light", "dark"] as const) {
      const shown = renderSchematicSvg(scene, {
        theme,
        showNodeVoltages: true,
        electricalHints: hints,
      }).svg;
      expect(shown).toContain("nd-voltage-overlay");
      expect(shown).toContain(voltageOverlayColor(theme));
      expect(shown).toContain("712.4 mV");
      expect(shown).not.toContain("unknown_net");
      expect(shown).not.toContain("NaN");
    }
    for (const theme of ["light", "dark"] as const) {
      expect(renderSchematicSvg(scene, { theme }).svg).not.toContain("nd-voltage-overlay");
    }
  }, 30_000);
});
