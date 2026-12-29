import { describe, expect, test } from "vitest";
import { mapOperatingPointToHints } from "./nodeMapping";
import {
  analyzeOperatingPointReliability,
  applyReliabilityToMapping,
  reliabilityMessages,
} from "./reliability";
import type { DcSetupConfig } from "./types";

const divider = `.subckt div VDD GND OUT
R1 VDD OUT 1k
R2 OUT GND 1k
.ends div`;

const dividerConfig: DcSetupConfig = {
  mode: "dcSetup",
  excitations: [
    { terminal: "GND", kind: "reference" },
    { terminal: "VDD", kind: "dc_voltage", value: 5 },
    { terminal: "OUT", kind: "high_z" },
  ],
};

function baseInput(overrides: Partial<Parameters<typeof analyzeOperatingPointReliability>[0]> = {}) {
  const namedNets: Array<[number, string]> = [[1, "VDD"], [2, "OUT"], [3, "GND"]];
  const nodeVoltages = { "v(vdd)": 5, "v(out)": 2.5 };
  const mapping = mapOperatingPointToHints({
    namedNets,
    nodeVoltages,
    exportedNames: { "1": "VDD", "2": "OUT", "3": "0" },
    globals: { "3": "0" },
  });
  return {
    dutNetlist: divider,
    config: dividerConfig,
    terminals: ["VDD", "GND", "OUT"],
    nodeVoltages,
    deviceCurrents: { "i(v_op_vdd)": -0.0025 },
    mapping,
    ...overrides,
  };
}

function codes(input: ReturnType<typeof baseInput>): string[] {
  return analyzeOperatingPointReliability(input).findings.map((f) => f.code);
}

describe("operating-point reliability heuristics", () => {
  test("default divider has no heuristic findings and keeps mapping hints untouched", () => {
    const input = baseInput();
    const reliability = analyzeOperatingPointReliability(input);
    expect(reliability.findings).toEqual([]);
    expect(reliability.netWarnings).toEqual({});
    const applied = applyReliabilityToMapping(input.mapping, reliability);
    expect(applied).toBe(input.mapping);
    expect(applied.hints.VDD).toEqual({ voltage: 5, confidence: 1 });
  });

  test("devices tied to reference node 0 still form DC paths (no false no_dc_path)", () => {
    const flatNetlist = `.model nch nmos level=1 vto=0.7 kp=120u
V1 vdd 0 10
R1 vdd mid 1k
R2 mid out 1k
R3 out 0 1k
M1 out vdd 0 0 nch w=10u l=1u
.op
.end`;
    const flatMapping = mapOperatingPointToHints({
      namedNets: [[1, "vdd"], [2, "mid"], [3, "out"], [4, "0"]],
      nodeVoltages: { vdd: 10, mid: 6.667, out: 3.333, "0": 0 },
      exportedNames: { "4": "0" },
      globals: { "4": "0" },
    });
    const reliability = analyzeOperatingPointReliability({
      dutNetlist: flatNetlist,
      config: { mode: "customTestbench", excitations: [] },
      nodeVoltages: { vdd: 10, mid: 6.667, out: 3.333, "0": 0 },
      mapping: flatMapping,
      terminals: [],
    });
    expect(reliability.findings.map((f) => f.code)).not.toContain("no_dc_path");
    expect(reliability.findings.map((f) => f.code)).not.toContain("floating_nodes");
    expect(reliability.netConfidenceFactors).toEqual({});
  });

  test("marks every finding as heuristic and converts them to diagnostic messages", () => {
    const input = baseInput({ nodeVoltages: { "v(vdd)": Number.NaN } });
    const reliability = analyzeOperatingPointReliability(input);
    expect(reliability.findings.length).toBeGreaterThan(0);
    for (const finding of reliability.findings) {
      expect(finding.heuristic).toBe(true);
    }
    for (const message of reliabilityMessages(reliability)) {
      expect(message.heuristic).toBe(true);
    }
    expect(codes(input)).toContain("non_finite_vectors");
  });

  test("detects missing models, missing supply and unset inputs", () => {
    expect(codes(baseInput({
      models: {
        models: [],
        missingModels: ["nmos1"],
        requiredModels: ["nmos1"],
        hasGenericModels: false,
        warnings: [],
        errors: [],
      },
    }))).toContain("missing_models");

    const unpoweredConfig: DcSetupConfig = {
      mode: "dcSetup",
      excitations: [
        { terminal: "GND", kind: "reference" },
        { terminal: "VDD", kind: "high_z" },
        { terminal: "OUT", kind: "high_z" },
      ],
    };
    expect(codes(baseInput({ config: unpoweredConfig }))).toContain("missing_supply");

    const amp = `.subckt amp IN OUT VDD GND
M1 OUT IN GND GND nmos1 W=1u L=1u
R1 VDD OUT 1k
.ends amp`;
    const ampMapping = mapOperatingPointToHints({
      namedNets: [[1, "VDD"], [2, "IN"], [3, "OUT"], [4, "GND"]],
      nodeVoltages: { "v(vdd)": 5, "v(out)": 2.5, "v(in)": 0.7 },
      exportedNames: { "1": "VDD", "2": "IN", "3": "OUT", "4": "0" },
      globals: { "4": "0" },
    });
    const ampReliability = analyzeOperatingPointReliability({
      dutNetlist: amp,
      config: {
        mode: "dcSetup",
        excitations: [
          { terminal: "GND", kind: "reference" },
          { terminal: "VDD", kind: "dc_voltage", value: 5 },
          { terminal: "IN", kind: "high_z" },
          { terminal: "OUT", kind: "high_z" },
        ],
      },
      terminals: ["IN", "OUT", "VDD", "GND"],
      nodeVoltages: { "v(vdd)": 5, "v(out)": 2.5, "v(in)": 0.7 },
      mapping: ampMapping,
    });
    const unset = ampReliability.findings.find((f) => f.code === "unset_inputs");
    expect(unset?.nets).toEqual(["in"]);
  });

  test("detects floating nodes, missing DC path, invalid reference and conflicting names", () => {
    const floatingNetlist = `.subckt div VDD GND OUT
R1 VDD OUT 1k
R2 OUT GND 1k
C1 OUT FLT 1p
.ends div`;
    const floating = analyzeOperatingPointReliability(baseInput({ dutNetlist: floatingNetlist }));
    const floatingFinding = floating.findings.find((f) => f.code === "floating_nodes");
    expect(floatingFinding?.nets).toEqual(["flt"]);

    const isolatedNetlist = `.subckt div VDD GND OUT
R1 VDD OUT 1k
R2 OUT GND 1k
R3 ISO1 ISO2 1k
.ends div`;
    const isolated = analyzeOperatingPointReliability(baseInput({ dutNetlist: isolatedNetlist }));
    expect(isolated.findings.find((f) => f.code === "no_dc_path")?.nets).toEqual(["iso1", "iso2"]);

    const wrongRefMapping = mapOperatingPointToHints({
      namedNets: [[1, "VDD"], [2, "OUT"], [3, "GND"]],
      nodeVoltages: { "v(vdd)": 5, "v(out)": 2.5, "v(gnd)": 1.2 },
    });
    const invalidRef = analyzeOperatingPointReliability(baseInput({ mapping: wrongRefMapping }));
    expect(invalidRef.findings.some((f) => f.code === "invalid_reference" && f.message.includes("GND"))).toBe(true);

    // Conflicting duplicate vectors exclude the net and surface a diagnostic.
    const conflictMapping = mapOperatingPointToHints({
      namedNets: [[1, "VDD"]],
      nodeVoltages: { "v(VDD)": 5, "v(vdd)": 3.3 },
    });
    expect(conflictMapping.entries[0].status).toBe("conflicting");
    const conflicts = analyzeOperatingPointReliability(baseInput({ mapping: conflictMapping }));
    expect(conflicts.findings.some((f) => f.code === "conflicting_names")).toBe(true);
  });

  test("detects zero span, zero operating point, dead bias and self-biased zero OP", () => {
    const equalMapping = mapOperatingPointToHints({
      namedNets: [[1, "VDD"], [2, "OUT"], [3, "GND"]],
      nodeVoltages: { "v(vdd)": 2, "v(out)": 2 },
    });
    const equal = analyzeOperatingPointReliability(baseInput({
      nodeVoltages: { "v(vdd)": 2, "v(out)": 2 },
      mapping: equalMapping,
      deviceCurrents: {},
    }));
    expect(equal.findings.some((f) => f.code === "zero_voltage_span")).toBe(true);

    const zeroMapping = mapOperatingPointToHints({
      namedNets: [[1, "VDD"], [2, "OUT"]],
      nodeVoltages: { "v(vdd)": 0, "v(out)": 0 },
    });
    const zero = analyzeOperatingPointReliability(baseInput({
      nodeVoltages: { "v(vdd)": 0, "v(out)": 0 },
      mapping: zeroMapping,
      deviceCurrents: {},
    }));
    expect(zero.findings.some((f) => f.code === "zero_operating_point")).toBe(true);

    const deadBias = analyzeOperatingPointReliability(baseInput({
      deviceCurrents: { "i(v_op_vdd)": 0 },
    }));
    expect(deadBias.findings.some((f) => f.code === "dead_bias_branches")).toBe(true);

    const selfBiasedMapping = mapOperatingPointToHints({
      namedNets: [[1, "VDD"], [2, "OUT"], [3, "GND"]],
      nodeVoltages: { "v(vdd)": 5, "v(out)": 0 },
      exportedNames: { "1": "VDD", "2": "OUT", "3": "0" },
      globals: { "3": "0" },
    });
    const selfBiased = analyzeOperatingPointReliability(baseInput({
      nodeVoltages: { "v(vdd)": 5, "v(out)": 0 },
      mapping: selfBiasedMapping,
      deviceCurrents: { "i(v_op_vdd)": -0.001 },
    }));
    expect(selfBiased.findings.some((f) => f.code === "self_biased_zero_op")).toBe(true);
  });

  test("reports multiple supply domains and switched-capacitor atypically as heuristics", () => {
    const twoDomains = mapOperatingPointToHints({
      namedNets: [[1, "VDD"], [2, "VCC"], [3, "OUT"], [4, "GND"]],
      nodeVoltages: { "v(vdd)": 5, "v(vcc)": 3.3, "v(out)": 2.5 },
      exportedNames: { "1": "VDD", "2": "VCC", "3": "OUT", "4": "0" },
      globals: { "4": "0" },
    });
    const multi = analyzeOperatingPointReliability({
      dutNetlist: `.subckt t VDD VCC OUT GND
R1 VDD OUT 1k
R2 OUT GND 1k
R3 VCC OUT 10k
.ends t`,
      config: {
        mode: "dcSetup",
        excitations: [
          { terminal: "GND", kind: "reference" },
          { terminal: "VDD", kind: "dc_voltage", value: 5 },
          { terminal: "VCC", kind: "dc_voltage", value: 3.3 },
          { terminal: "OUT", kind: "high_z" },
        ],
      },
      terminals: ["VDD", "VCC", "OUT", "GND"],
      nodeVoltages: { "v(vdd)": 5, "v(vcc)": 3.3, "v(out)": 2.5 },
      mapping: twoDomains,
    });
    const domains = multi.findings.find((f) => f.code === "multiple_supply_domains");
    expect(domains?.severity).toBe("info");
    expect(domains?.message).toContain("VDD=5V");

    const switchedNetlist = `.subckt sc CLK IN OUT GND
C1 CLK N1 1p
C2 N1 OUT 1p
M1 OUT IN GND GND nmos1 W=1u L=1u
.ends sc`;
    const switched = analyzeOperatingPointReliability({
      dutNetlist: switchedNetlist,
      config: { mode: "dcSetup", excitations: [{ terminal: "GND", kind: "reference" }] },
      terminals: ["CLK", "IN", "OUT", "GND"],
      nodeVoltages: { "v(out)": 1 },
      mapping: mapOperatingPointToHints({ namedNets: [[1, "OUT"], [2, "GND"]], nodeVoltages: { "v(out)": 1, "v(gnd)": 0 } }),
    });
    expect(switched.findings.some((f) => f.code === "switched_capacitor_op")).toBe(true);
  });

  test("lowers confidence for affected nets but only warns informationally outside supply range", () => {
    const netlist = `.subckt div VDD GND OUT
R1 VDD OUT 1k
R2 OUT GND 1k
C1 OUT FLT 1p
.ends div`;
    const mapping = mapOperatingPointToHints({
      namedNets: [[1, "VDD"], [2, "OUT"], [3, "GND"], [4, "FLT"]],
      nodeVoltages: { "v(vdd)": 5, "v(out)": 2.5, "v(flt)": 2.5 },
      exportedNames: { "1": "VDD", "2": "OUT", "3": "0", "4": "FLT" },
      globals: { "3": "0" },
    });
    const reliability = analyzeOperatingPointReliability(baseInput({
      dutNetlist: netlist,
      nodeVoltages: { "v(vdd)": 5, "v(out)": 2.5, "v(flt)": 2.5 },
      mapping,
      deviceCurrents: { "i(v_op_vdd)": -0.0025 },
    }));
    expect(reliability.netWarnings.FLT?.length).toBeGreaterThan(0);
    const applied = applyReliabilityToMapping(mapping, reliability);
    expect(applied.hints.FLT.confidence).toBeLessThan(mapping.hints.FLT.confidence);
    expect(applied.hints.FLT.warnings?.length).toBeGreaterThan(0);
    expect(applied.hints.VDD.confidence).toBe(1);

    const outsideMapping = mapOperatingPointToHints({
      namedNets: [[1, "VDD"], [2, "OUT"], [3, "GND"]],
      nodeVoltages: { "v(vdd)": 5, "v(out)": -3 },
      exportedNames: { "1": "VDD", "2": "OUT", "3": "0" },
      globals: { "3": "0" },
    });
    const outside = analyzeOperatingPointReliability(baseInput({
      nodeVoltages: { "v(vdd)": 5, "v(out)": -3 },
      mapping: outsideMapping,
      deviceCurrents: { "i(v_op_vdd)": -0.0025 },
    }));
    const finding = outside.findings.find((f) => f.code === "voltage_outside_supply_range");
    expect(finding?.severity).toBe("info");
    expect(finding?.message).toContain("not necessarily an error");
    expect(outside.findings.some((f) => f.severity === "error")).toBe(false);
  });
});
