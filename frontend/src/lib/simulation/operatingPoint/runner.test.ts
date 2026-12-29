import { describe, expect, test, vi } from "vitest";
import type { SimulationResult } from "../types";
import {
  composeModelDiagnostics,
  remapSnapshot,
  runOperatingPoint,
  type OpRunnerDeps,
  type RunOperatingPointInput,
} from "./runner";
import { DcOperatingPointStore, MemoryStorage } from "./store";
import type { DcSetupConfig, OperatingPointBackend } from "./types";

const dut = `.subckt div VDD GND OUT
R1 VDD OUT 1k
R2 OUT GND 1k
.ends div`;

const baseConfig: DcSetupConfig = {
  mode: "dcSetup",
  excitations: [
    { terminal: "GND", kind: "reference" },
    { terminal: "VDD", kind: "dc_voltage", value: 5 },
    { terminal: "OUT", kind: "high_z" },
  ],
};

function makeResult(entries: Array<{ name: string; type: string; value: number }>): SimulationResult {
  return {
    header: "",
    numVariables: entries.length,
    variableNames: entries.map((e) => e.name),
    numPoints: 1,
    dataType: "real",
    data: entries.map((e) => ({
      name: e.name,
      type: e.type as "voltage" | "current" | "time" | "frequency" | "notype",
      values: [e.value],
    })),
  };
}

const defaultResult = makeResult([
  { name: "v(vdd)", type: "voltage", value: 5 },
  { name: "v(out)", type: "voltage", value: 2.5 },
  { name: "i(v_op_vdd)", type: "current", value: -0.0025 },
]);

function makeInput(overrides: Partial<RunOperatingPointInput> = {}): RunOperatingPointInput {
  return {
    projectId: "die-1",
    dieId: "die-1",
    scope: { kind: "subcircuit", name: "div" },
    backend: "wasm",
    dutNetlist: dut,
    dutName: "div",
    terminals: ["VDD", "GND", "OUT"],
    config: baseConfig,
    namedNets: [[1, "VDD"], [2, "OUT"], [3, "GND"]],
    globals: { GND: "0" },
    ...overrides,
  };
}

function makeDeps(overrides: Partial<OpRunnerDeps> = {}) {
  const runSimulation = vi.fn(
    async (
      _netlist: string,
      _mode: OperatingPointBackend,
      _binPath?: string,
      _options?: { signal?: AbortSignal },
    ): Promise<SimulationResult> => defaultResult,
  );
  const initSimulation = vi.fn(async () => "ok");
  const getErrors = vi.fn(async () => [] as string[]);
  const cancelSimulation = vi.fn(() => {});
  const mocks = {
    runSimulation,
    initSimulation,
    getErrors,
    cancelSimulation,
  };
  return { ...mocks, ...overrides } as typeof mocks & OpRunnerDeps;
}

describe("runOperatingPoint — success paths", () => {
  test("runs derived .op deck in WASM mode, maps nets, stores snapshot", async () => {
    const storage = new MemoryStorage();
    const store = new DcOperatingPointStore({
      storage,
      now: () => "2026-05-01T12:00:00.000Z",
      createId: () => "op-42",
    });
    const deps = makeDeps();
    const res = await runOperatingPoint(makeInput({ store, deps }));

    expect(deps.initSimulation).toHaveBeenCalledWith("wasm");
    expect(deps.runSimulation).toHaveBeenCalledTimes(1);
    const [deckArg, modeArg, binArg, optionsArg] = deps.runSimulation.mock.calls[0];
    expect(deckArg).toContain("V_op_VDD VDD 0 DC 5");
    expect(deckArg).toMatch(/^\.op$/m);
    expect(deckArg).toMatch(/^X1 VDD 0 OUT div$/m);
    expect(modeArg).toBe("wasm");
    expect(binArg).toBeUndefined();
    expect(optionsArg?.signal).toBeInstanceOf(AbortSignal);
    expect(deps.getErrors).toHaveBeenCalledWith("wasm");

    expect(res.deckResult.valid).toBe(true);
    expect(res.snapshot.id).toBe("op-42");
    expect(res.snapshot.createdAt).toBe("2026-05-01T12:00:00.000Z");
    expect(res.snapshot.backend).toBe("wasm");
    expect(res.snapshot.status).toBe("valid");
    expect(res.snapshot.nodeVoltages).toEqual({ "v(vdd)": 5, "v(out)": 2.5 });
    expect(res.snapshot.deviceCurrents).toEqual({ "i(v_op_vdd)": -0.0025 });
    expect(res.mapping.hints).toEqual({
      GND: { voltage: 0, confidence: 0.9, warnings: ['mapped via global binding "0"'] },
      OUT: { voltage: 2.5, confidence: 1 },
      VDD: { voltage: 5, confidence: 1 },
    });
    expect(res.mapping.mappedCount).toBe(3);
    expect(res.snapshot.diagnostics.nodeMapping?.hints.VDD.voltage).toBe(5);
    expect(res.snapshot.diagnostics.models?.missingModels).toEqual([]);
    expect(res.snapshot.netlistFingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(res.snapshot.modelsFingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(res.snapshot.excitationFingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(res.snapshot.mappingFingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(res.snapshot.diagnostics.durationMs).toBeGreaterThanOrEqual(0);

    // Persisted into per-die/scope storage, retrievable from a fresh store.
    expect(store.getSnapshot({ projectId: "die-1", dieId: "die-1", scope: { kind: "subcircuit", name: "div" } }))
      .toEqual(res.snapshot);
    const reopened = new DcOperatingPointStore({ storage });
    expect(reopened.getSnapshot({ projectId: "die-1", dieId: "die-1", scope: { kind: "subcircuit", name: "div" } })?.id)
      .toBe("op-42");
  });

  test("supports server backend without WASM init and without persistence when no store", async () => {
    const deps = makeDeps();
    const res = await runOperatingPoint(makeInput({
      backend: "server",
      binPath: "/usr/bin/ngspice",
      deps: { runSimulation: deps.runSimulation },
    }));
    expect(res.snapshot.backend).toBe("server");
    expect(res.snapshot.status).toBe("valid");
    expect(deps.runSimulation).toHaveBeenCalledWith(expect.any(String), "server", "/usr/bin/ngspice", expect.any(Object));
  });

  test("propagates heuristic reliability findings and lower confidence to snapshot hints", async () => {
    const floatingDut = `.subckt div VDD GND OUT
R1 VDD OUT 1k
R2 OUT GND 1k
C1 OUT FLT 1p
.ends div`;
    const deps = makeDeps({
      runSimulation: vi.fn(async () => makeResult([
        { name: "v(vdd)", type: "voltage", value: 5 },
        { name: "v(out)", type: "voltage", value: 2.5 },
        { name: "v(flt)", type: "voltage", value: 2.5 },
        { name: "i(v_op_vdd)", type: "current", value: -0.0025 },
      ])),
    });
    const res = await runOperatingPoint(makeInput({
      dutNetlist: floatingDut,
      namedNets: [[1, "VDD"], [2, "OUT"], [3, "GND"], [4, "FLT"]],
      deps,
    }));
    const reliability = res.snapshot.diagnostics.reliability;
    expect(reliability?.heuristic).toBe(true);
    expect(reliability?.findings.some((f) => f.code === "floating_nodes" && f.heuristic)).toBe(true);
    expect(res.snapshot.diagnostics.messages.some((m) => m.code === "floating_nodes" && m.heuristic)).toBe(true);
    expect(res.mapping.hints.FLT.confidence).toBeLessThan(1);
    expect(res.mapping.hints.FLT.warnings?.some((w) => w.includes("DC-conducting"))).toBe(true);
    expect(res.snapshot.diagnostics.nodeMapping?.hints.FLT.confidence).toBeLessThan(1);
    expect(res.snapshot.diagnostics.nodeMapping?.hints.FLT.warnings?.length).toBeGreaterThan(0);
    expect(res.mapping.hints.VDD.confidence).toBe(1);
  });

  test("respects persist: false and does not write the store", async () => {
    const store = new DcOperatingPointStore({ storage: new MemoryStorage() });
    const res = await runOperatingPoint(makeInput({ store, deps: makeDeps(), persist: false }));
    expect(res.snapshot.status).toBe("valid");
    expect(store.getSnapshot({ projectId: "die-1", dieId: "die-1", scope: res.snapshot.scope })).toBeUndefined();
  });

  test("custom testbench mode uses the provided composed testbench in a derived deck", async () => {
    const composed = `* simulation netlist
.subckt div VDD GND OUT
R1 VDD OUT 1k
R2 OUT GND 1k
.ends div
X1 VDD GND OUT div
V1 VDD 0 DC 5
.tran 1n 2n
.print tran v(out)
.end`;
    const deps = makeDeps();
    const res = await runOperatingPoint(makeInput({
      config: { mode: "customTestbench", excitations: [{ terminal: "GND", kind: "reference" }] },
      composedNetlist: composed,
      deps,
    }));
    expect(res.snapshot.status).toBe("valid");
    const deckArg = deps.runSimulation.mock.calls[0][0] as string;
    expect(deckArg).toContain("V1 VDD 0 DC 5");
    expect(deckArg).toContain("X1 VDD 0 OUT div");
    expect(deckArg).not.toContain(".tran");
    expect(deckArg).not.toContain(".print");
    expect(deckArg).toMatch(/^\.op$/m);
    expect(composed).toContain(".tran 1n 2n");
  });

  test("marks snapshot partial when some vectors are non-finite but others are usable", async () => {
    const result: SimulationResult = {
      header: "",
      numVariables: 3,
      variableNames: ["v(vdd)", "v(out)", "i(v_op_vdd)"],
      numPoints: 1,
      dataType: "real",
      data: [
        { name: "v(vdd)", type: "voltage", values: [5] },
        { name: "v(out)", type: "voltage", values: [Number.NaN] },
        { name: "i(v_op_vdd)", type: "current", values: [-0.001] },
      ],
    };
    const deps = makeDeps({ runSimulation: vi.fn(async () => result) });
    const res = await runOperatingPoint(makeInput({ deps }));
    expect(res.snapshot.status).toBe("partial");
    expect(res.snapshot.nodeVoltages).toEqual({ "v(vdd)": 5 });
    expect(res.snapshot.diagnostics.nonFiniteVectors).toEqual(["v(out)"]);
    expect(res.mapping.hints.VDD.voltage).toBe(5);
    expect(res.mapping.hints.OUT).toBeUndefined();
    expect(res.mapping.hints.GND.voltage).toBe(0);
    expect(res.snapshot.diagnostics.messages.some((m) => m.code === "non_finite_vectors")).toBe(true);
    expect(res.snapshot.diagnostics.messages.some((m) => m.code === "partial_node_mapping")).toBe(true);
  });

  test("emits heuristic warning when all node voltages are equal or zero", async () => {
    const equalDeps = makeDeps({
      runSimulation: vi.fn(async () => makeResult([
        { name: "v(vdd)", type: "voltage", value: 5 },
        { name: "v(out)", type: "voltage", value: 5 },
      ])),
    });
    const equal = await runOperatingPoint(makeInput({ deps: equalDeps }));
    expect(equal.snapshot.status).toBe("valid");
    expect(equal.snapshot.diagnostics.zeroVoltageSpanSuspected).toBe(true);
    expect(equal.snapshot.diagnostics.heuristicWarnings?.[0]).toContain("zero voltage span");
    const msg = equal.snapshot.diagnostics.messages.find((m) => m.code === "zero_voltage_span");
    expect(msg?.heuristic).toBe(true);

    const zeroDeps = makeDeps({
      runSimulation: vi.fn(async () => makeResult([
        { name: "v(vdd)", type: "voltage", value: 0 },
        { name: "v(out)", type: "voltage", value: 0 },
      ])),
    });
    const zero = await runOperatingPoint(makeInput({ deps: zeroDeps }));
    expect(zero.snapshot.diagnostics.zeroVoltageSpanSuspected).toBe(true);
    expect(zero.snapshot.diagnostics.heuristicWarnings?.[0]).toContain("all simulated node voltages are zero");
  });

  test("reports insufficient mapping when no MMO net matches", async () => {
    const deps = makeDeps({
      runSimulation: vi.fn(async () => makeResult([
        { name: "v(other1)", type: "voltage", value: 1 },
        { name: "v(other2)", type: "voltage", value: 2 },
      ])),
    });
    const res = await runOperatingPoint(makeInput({
      deps,
      namedNets: [[1, "VDD"], [2, "OUT"]],
      globals: {},
    }));
    expect(res.mapping.hints).toEqual({});
    expect(res.mapping.mappedCount).toBe(0);
    expect(res.snapshot.diagnostics.messages.some((m) => m.code === "insufficient_node_mapping")).toBe(true);
  });
});

describe("runOperatingPoint — validation and failures", () => {
  test("invalid DC Setup returns invalid snapshot without launching ngspice", async () => {
    const deps = makeDeps();
    const res = await runOperatingPoint(makeInput({
      deps,
      config: { mode: "dcSetup", excitations: [] },
    }));
    expect(deps.runSimulation).not.toHaveBeenCalled();
    expect(deps.initSimulation).not.toHaveBeenCalled();
    expect(res.snapshot.status).toBe("invalid");
    expect(res.snapshot.nodeVoltages).toEqual({});
    expect(res.deckResult.valid).toBe(false);
    expect(res.snapshot.diagnostics.messages.some((m) => m.code === "reference_required")).toBe(true);
    expect(res.snapshot.diagnostics.messages.some((m) => m.code === "deck_invalid")).toBe(true);
  });

  test("complex control logic in custom testbench returns invalid snapshot with diagnostics", async () => {
    const deps = makeDeps();
    const res = await runOperatingPoint(makeInput({
      deps,
      config: { mode: "customTestbench", excitations: [] },
      composedNetlist: "* t\n.control\nalter @v1[dc]=1\nrun\n.endc\nV1 VDD 0 1\n.end",
    }));
    expect(deps.runSimulation).not.toHaveBeenCalled();
    expect(res.snapshot.status).toBe("invalid");
    expect(res.snapshot.diagnostics.messages.some((m) => m.code === "complex_control_block")).toBe(true);
  });

  test("already aborted signal does not launch simulation", async () => {
    const deps = makeDeps();
    const controller = new AbortController();
    controller.abort();
    const res = await runOperatingPoint(makeInput({ deps, signal: controller.signal }));
    expect(deps.runSimulation).not.toHaveBeenCalled();
    expect(res.snapshot.status).toBe("failed");
    expect(res.snapshot.diagnostics.cancelled).toBe(true);
    expect(res.snapshot.diagnostics.messages.some((m) => m.code === "cancelled")).toBe(true);
  });

  test("times out a hanging simulation and cancels it", async () => {
    const cancelSimulation = vi.fn();
    const runSimulation = vi.fn(() => new Promise<SimulationResult>(() => {}));
    const res = await runOperatingPoint(makeInput({
      timeoutMs: 15,
      deps: { runSimulation, initSimulation: vi.fn(async () => "ok"), getErrors: vi.fn(async () => []), cancelSimulation },
    }));
    expect(res.snapshot.status).toBe("failed");
    expect(res.snapshot.diagnostics.timedOut).toBe(true);
    expect(res.snapshot.diagnostics.error).toContain("timed out after 15 ms");
    expect(res.snapshot.diagnostics.messages.some((m) => m.code === "timeout" && m.severity === "error")).toBe(true);
    expect(cancelSimulation).toHaveBeenCalledWith("wasm");
  });

  test("external abort cancels a running simulation", async () => {
    const cancelSimulation = vi.fn();
    const runSimulation = vi.fn(() => new Promise<SimulationResult>(() => {}));
    const controller = new AbortController();
    const promise = runOperatingPoint(makeInput({
      signal: controller.signal,
      deps: { runSimulation, initSimulation: vi.fn(async () => "ok"), getErrors: vi.fn(async () => []), cancelSimulation },
    }));
    // Abort after the run has started.
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();
    const res = await promise;
    expect(res.snapshot.status).toBe("failed");
    expect(res.snapshot.diagnostics.cancelled).toBe(true);
    expect(res.snapshot.diagnostics.timedOut).toBeUndefined();
    expect(res.snapshot.diagnostics.error).toBe("DC operating point run was cancelled.");
    expect(cancelSimulation).toHaveBeenCalledWith("wasm");
  });

  test("simulation error is reported with ngspice diagnostics", async () => {
    const deps = makeDeps({
      runSimulation: vi.fn(async () => { throw new Error("ngspice crashed: singular matrix"); }),
      getErrors: vi.fn(async () => ["Error: singular matrix"]),
    });
    const res = await runOperatingPoint(makeInput({ deps }));
    expect(res.snapshot.status).toBe("failed");
    expect(res.snapshot.diagnostics.error).toContain("singular matrix");
    expect(res.snapshot.diagnostics.ngspiceErrors).toEqual(["Error: singular matrix"]);
    expect(res.snapshot.diagnostics.messages.some((m) => m.code === "ngspice_error")).toBe(true);
    expect(res.snapshot.diagnostics.messages.some((m) => m.code === "simulation_failed")).toBe(true);
  });

  test("rejects multi-point results instead of guessing a point", async () => {
    const deps = makeDeps({
      runSimulation: vi.fn(async () => ({
        ...makeResult([{ name: "v(vdd)", type: "voltage", value: 5 }]),
        numPoints: 2,
        data: [{ name: "v(vdd)", type: "voltage", values: [1, 2] }],
      } as SimulationResult)),
    });
    const res = await runOperatingPoint(makeInput({ deps }));
    expect(res.snapshot.status).toBe("failed");
    expect(res.snapshot.diagnostics.error).toContain("Expected a single operating point");
    expect(res.snapshot.diagnostics.messages.some((m) => m.code === "not_single_point")).toBe(true);
  });

  test("rejects results with no operating-point data or no node voltages", async () => {
    const emptyDeps = makeDeps({
      runSimulation: vi.fn(async () => ({
        header: "",
        numVariables: 0,
        variableNames: [],
        numPoints: 0,
        dataType: "real",
        data: [],
      } as SimulationResult)),
    });
    const empty = await runOperatingPoint(makeInput({ deps: emptyDeps }));
    expect(empty.snapshot.status).toBe("failed");
    expect(empty.snapshot.diagnostics.messages.some((m) => m.code === "no_operating_point_data")).toBe(true);

    const currentOnlyDeps = makeDeps({
      runSimulation: vi.fn(async () => makeResult([
        { name: "i(v1)", type: "current", value: 0.001 },
      ])),
    });
    const currentOnly = await runOperatingPoint(makeInput({ deps: currentOnlyDeps }));
    expect(currentOnly.snapshot.status).toBe("failed");
    expect(currentOnly.snapshot.diagnostics.messages.some((m) => m.code === "no_node_voltages")).toBe(true);
  });
});

describe("remapSnapshot / composeModelDiagnostics", () => {
  test("remaps stored raw vectors without rerunning simulation", async () => {
    const deps = makeDeps();
    const res = await runOperatingPoint(makeInput({ deps }));
    const remapped = remapSnapshot(res.snapshot, {
      namedNets: [[1, "TOP_VDD"]],
      aliases: { vdd: "TOP_VDD" },
    });
    expect(remapped.hints.TOP_VDD.voltage).toBe(5);
    expect(remapped.hints.TOP_VDD.confidence).toBe(0.85);
    expect(deps.runSimulation).toHaveBeenCalledTimes(1);
  });

  test("builds model diagnostics for a composed netlist", () => {
    const diag = composeModelDiagnostics({
      dutNetlist: ".subckt amp A B\nM1 B A B B nmos W=1u\n.ends amp",
      selection: { nmos: "nmos-level1" },
    });
    expect(diag.missingModels).toEqual([]);
    expect(diag.hasGenericModels).toBe(true);
    expect(diag.warnings.length).toBeGreaterThan(0);
  });
});

describe("runOperatingPoint — hierarchical node mapping", () => {
  test("maps nested subcircuit nodes and collapsed ports from the derived deck", async () => {
    const nestedDut = `.subckt inner GND ref VCC_1 GND_1
R1 ref GND 10k
R2 ref GND_1 5k
.ends inner
.subckt top GND VCC
X1 GND ref VCC_1 GND_1 inner
R4 VCC Net_35 1k
.ends top`;
    const deps = makeDeps({
      runSimulation: vi.fn(async () => makeResult([
        { name: "v(vcc)", type: "voltage", value: 5 },
        { name: "v(x1.ref)", type: "voltage", value: 0.72 },
        { name: "v(x1.gnd_1)", type: "voltage", value: 4.64 },
        { name: "v(x1.net_35)", type: "voltage", value: 0.64 },
        { name: "v(x1.x1.net_35)", type: "voltage", value: 0.63 },
      ])),
    });
    const res = await runOperatingPoint(makeInput({
      scope: { kind: "full", name: "top" },
      dutNetlist: nestedDut,
      dutName: "top",
      terminals: ["GND", "VCC"],
      config: {
        mode: "dcSetup",
        excitations: [
          { terminal: "GND", kind: "reference" },
          { terminal: "VCC", kind: "dc_voltage", value: 5 },
        ],
      },
      namedNets: [
        [1, "GND"],
        [2, "VCC"],
        [3, "ref"],
        [4, "GND_1"],
        [5, "Net 35"],
        [6, "VCC_1"],
      ],
      exportedNames: { 1: "0", 5: "Net_35" },
      globals: {},
      deps,
    }));
    expect(res.snapshot.status).toBe("valid");
    expect(res.mapping.hints.GND?.voltage).toBe(0);
    expect(res.mapping.hints.VCC?.voltage).toBe(5);
    expect(res.mapping.hints.ref?.voltage).toBe(0.72);
    expect(res.mapping.hints.GND_1?.voltage).toBe(4.64);
    expect(res.mapping.hints["Net 35"]?.voltage).toBe(0.64);
    // VCC_1 is a top-level local net that also matches x1.x1.vcc_1 in the
    // deck; only x1.vcc_1 is actually driven here, so no guessed leaf match.
    expect(res.mapping.hints.VCC_1).toBeUndefined();
    expect(res.mapping.mappedCount).toBe(5);
    expect(res.mapping.totalCount).toBe(6);
  });
});
