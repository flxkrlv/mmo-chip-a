import { describe, expect, test } from "vitest";
import {
  canonicalNetKey,
  mapOperatingPointToHints,
  sanitizeSpiceNetName,
} from "./nodeMapping";

describe("canonicalNetKey / sanitizeSpiceNetName", () => {
  test("canonicalizes v()/i() wrappers, brackets, escapes, whitespace and case", () => {
    expect(canonicalNetKey("v(VDD)")).toBe("vdd");
    expect(canonicalNetKey("  V( x1.Out ) ")).toBe("x1.out");
    expect(canonicalNetKey("i(V1)")).toBe("v1");
    expect(canonicalNetKey("v(net\\[1\\])")).toBe("net[1]");
    expect(canonicalNetKey("(v(out))")).toBe("out");
    expect(canonicalNetKey("v()")).toBe("");
  });

  test("sanitizes names like MMO's SPICE exporter", () => {
    expect(sanitizeSpiceNetName("net[1]")).toBe("net_1_");
    expect(sanitizeSpiceNetName("1st")).toBe("n_1st");
    expect(sanitizeSpiceNetName("")).toBe("n_");
    expect(sanitizeSpiceNetName("A/B")).toBe("A_B");
  });
});

describe("mapOperatingPointToHints — exact matching", () => {
  test("maps v() vectors case-insensitively with full confidence", () => {
    const res = mapOperatingPointToHints({
      namedNets: new Map<number, string>([[1, "VDD"], [2, "OUT"], [3, "GND"]]),
      nodeVoltages: { "v(vdd)": 5, "V(OUT)": 2.5, "v(gnd)": 0 },
    });
    expect(res.hints).toEqual({
      GND: { voltage: 0, confidence: 1 },
      OUT: { voltage: 2.5, confidence: 1 },
      VDD: { voltage: 5, confidence: 1 },
    });
    expect(res.mappedCount).toBe(3);
    expect(res.totalCount).toBe(3);
    expect(res.entries.every((e) => e.status === "mapped" && e.confidence === 1)).toBe(true);
    expect(res.referenceVoltage).toBeUndefined();
    expect(res.supplyVoltage).toBe(5);
  });

  test("never maps unknown nets to zero or by substring", () => {
    const res = mapOperatingPointToHints({
      namedNets: { 1: "VDD", 2: "VDD_CORE", 3: "MYSTERY" },
      nodeVoltages: { "v(vdd)": 5 },
    });
    expect(res.hints).toEqual({ VDD: { voltage: 5, confidence: 1 } });
    const byName = Object.fromEntries(res.entries.map((e) => [e.mmoNetName, e]));
    expect(byName.VDD.status).toBe("mapped");
    expect(byName.VDD_CORE.status).toBe("missing");
    expect(byName.VDD_CORE.voltage).toBeUndefined();
    expect(byName.MYSTERY.status).toBe("missing");
    expect(byName.MYSTERY.voltage).toBeUndefined();
    expect(res.mappedCount).toBe(1);
    expect(res.totalCount).toBe(3);
  });

  test("only SPICE node 0 maps to reference zero without a simulated vector", () => {
    const res = mapOperatingPointToHints({
      namedNets: [[1, "0"], [2, "GND"]],
      nodeVoltages: {},
    });
    expect(res.hints["0"]).toEqual({ voltage: 0, confidence: 1 });
    expect(res.entries.find((e) => e.mmoNetName === "0")?.status).toBe("reference");
    expect(res.hints.GND).toBeUndefined();
    expect(res.entries.find((e) => e.mmoNetName === "GND")?.status).toBe("missing");
  });

  test("maps an explicit global binding to node 0 as reference voltage", () => {
    const res = mapOperatingPointToHints({
      namedNets: [[1, "GND"]],
      nodeVoltages: { "v(vdd)": 5 },
      globals: { GND: "0" },
    });
    expect(res.hints.GND).toEqual({
      voltage: 0,
      confidence: 0.9,
      warnings: ['mapped via global binding "0"'],
    });
    expect(res.entries[0].status).toBe("reference");
    expect(res.entries[0].canonicalKey).toBe("0");
    expect(res.referenceVoltage).toBe(0);
  });

  test("explicit exportedNames overrides raw name lookup", () => {
    const res = mapOperatingPointToHints({
      namedNets: new Map([[7, "NET_OUT"]]),
      nodeVoltages: { "v(out)": 1.8, "v(net_out)": 9 },
      exportedNames: { 7: "OUT" },
    });
    expect(res.hints.NET_OUT.voltage).toBe(1.8);
    expect(res.hints.NET_OUT.confidence).toBe(1);
    expect(res.entries[0].exportedName).toBe("OUT");
  });

  test("treats empty net names as invalid", () => {
    const res = mapOperatingPointToHints({
      namedNets: [[1, "  "]],
      nodeVoltages: { "v(x)": 1 },
    });
    expect(res.hints).toEqual({});
    expect(res.entries[0].status).toBe("invalid");
  });
});

describe("mapOperatingPointToHints — hierarchy, sanitization, aliases, equivalents", () => {
  test("maps local subcircuit nodes through the explicit instance path", () => {
    const res = mapOperatingPointToHints({
      namedNets: { 1: "OUT", 2: "NP" },
      nodeVoltages: { "v(x1.out)": 1.2, "v(x2.out)": 2.2, "v(x1.np)": 0.7 },
      instancePath: "x1",
    });
    expect(res.hints.NP.voltage).toBe(0.7);
    expect(res.hints.OUT.voltage).toBe(1.2);
    expect(res.hints.NP.confidence).toBe(0.9);
    expect(res.hints.OUT.confidence).toBe(0.9);
    expect(res.hints.OUT.warnings?.join(" ")).toContain("hierarchical node");
    expect(res.hints.OUT.warnings?.join(" ").toLowerCase()).toContain("x1.out");
    expect(res.hints.OUT.voltage).not.toBe(2.2);
  });

  test("maps sanitized names with reduced confidence and diagnostic", () => {
    const res = mapOperatingPointToHints({
      namedNets: { 1: "net[1]", 2: "1st" },
      nodeVoltages: { "v(net_1_)": 1.5, "v(n_1st)": 0.4 },
    });
    expect(res.hints["net[1]"].voltage).toBe(1.5);
    expect(res.hints["net[1]"].confidence).toBe(0.85);
    expect(res.hints["net[1]"].warnings?.join(" ")).toContain("sanitized");
    expect(res.hints["1st"].voltage).toBe(0.4);
    expect(res.hints["1st"].confidence).toBe(0.85);
  });

  test("handles escaped simulator names", () => {
    const res = mapOperatingPointToHints({
      namedNets: { 1: "net[2]" },
      nodeVoltages: { "v(net\\[2\\])": 0.9 },
    });
    expect(res.hints["net[2]"]).toEqual({ voltage: 0.9, confidence: 1 });
  });

  test("resolves one-level collapse equivalents", () => {
    const res = mapOperatingPointToHints({
      namedNets: { 1: "VDD", 2: "VDD_A" },
      nodeVoltages: { "v(vdd_a)": 3.3 },
      equivalents: { VDD: "VDD_A" },
    });
    expect(res.hints.VDD_A.voltage).toBe(3.3);
    expect(res.hints.VDD.voltage).toBe(3.3);
    expect(res.hints.VDD.confidence).toBe(0.85);
    expect(res.hints.VDD.warnings?.join(" ")).toContain("equivalent net");
    expect(res.mappedCount).toBe(2);
  });

  test("applies explicit user aliases in reverse", () => {
    const res = mapOperatingPointToHints({
      namedNets: { 1: "VREF" },
      nodeVoltages: { "v(sim_ref)": 1.25 },
      aliases: { sim_ref: "VREF" },
    });
    expect(res.hints.VREF.voltage).toBe(1.25);
    expect(res.hints.VREF.confidence).toBe(0.85);
    expect(res.entries[0].warnings.join(" ")).toContain('user alias "sim_ref"');
  });

  test("rejects aliases that map to multiple targets as ambiguous", () => {
    const res = mapOperatingPointToHints({
      namedNets: { 1: "VREF", 2: "VBG" },
      nodeVoltages: { "v(sim_ref)": 1.25 },
      aliases: { sim_ref: ["VREF", "VBG"] },
    });
    expect(res.hints).toEqual({});
    expect(res.warnings.join(" ")).toContain('Alias "sim_ref" maps to multiple targets');
  });
});

describe("mapOperatingPointToHints — ambiguity and conflicts", () => {
  test("excludes a hint when exact and sanitized candidates disagree", () => {
    const res = mapOperatingPointToHints({
      namedNets: { 1: "net[3]" },
      nodeVoltages: { "v(net[3])": 1, "v(net_3_)": 2 },
    });
    expect(res.hints).toEqual({});
    const entry = res.entries[0];
    expect(entry.status).toBe("ambiguous");
    expect(entry.reason).toContain("ambiguous simulation node match");
    expect(entry.voltage).toBeUndefined();
    expect(res.ignored.some((i) => i.name === "net[3]")).toBe(true);
  });

  test("excludes duplicates of the same canonical node with conflicting voltages", () => {
    const res = mapOperatingPointToHints({
      namedNets: { 1: "OUT" },
      nodeVoltages: { "v(out)": 1, out: 2 },
    });
    expect(res.hints).toEqual({});
    expect(res.entries[0].status).toBe("conflicting");
    expect(res.entries[0].warnings.join(" ")).toContain("conflicting vectors");
  });

  test("accepts duplicate vectors with the same voltage and records a warning", () => {
    const res = mapOperatingPointToHints({
      namedNets: { 1: "OUT" },
      nodeVoltages: { "v(out)": 1.5, OUT: 1.5 },
    });
    expect(res.hints.OUT.voltage).toBe(1.5);
    expect(res.warnings.join(" ")).toContain("duplicate simulation vector");
  });

  test("excludes different MMO nets sharing a name with conflicting voltages", () => {
    const res = mapOperatingPointToHints({
      namedNets: [[1, "OUT"], [2, "OUT"]],
      nodeVoltages: { "v(out_a)": 1, "v(out_b)": 2 },
      exportedNames: { 1: "OUT_A", 2: "OUT_B" },
    });
    expect(res.hints.OUT).toBeUndefined();
    expect(res.entries.map((e) => e.status)).toEqual(["conflicting", "conflicting"]);
    expect(res.warnings.join(" ")).toContain("conflicting voltages mapped to the same MMO net name");
  });

  test("ignores non-finite and non-node vectors with diagnostics", () => {
    const res = mapOperatingPointToHints({
      namedNets: { 1: "OUT" },
      nodeVoltages: { "v(out)": 1, "v(bad)": Number.NaN, time: 0 },
      vectorTypes: { time: "time" },
    });
    expect(res.hints.OUT.voltage).toBe(1);
    expect(res.ignored.map((i) => i.name)).toEqual(expect.arrayContaining(["v(bad)", "time"]));
  });
});

describe("mapOperatingPointToHints — currents", () => {
  test("separates currents from node voltages and keeps explicit device currents", () => {
    const res = mapOperatingPointToHints({
      namedNets: { 1: "VDD" },
      nodeVoltages: {
        "v(vdd)": 5,
        "i(v1)": -0.002,
        "v1#branch": -0.003,
        "v(out)": { bad: true } as unknown as number,
      },
      vectorTypes: { "v1#branch": "current", "v(out)": "voltage" },
      deviceCurrents: { "i(q1)": 0.001 },
    });
    expect(res.hints.VDD.voltage).toBe(5);
    expect(res.deviceCurrents).toEqual({
      "i(v1)": -0.002,
      "v1#branch": -0.003,
      "i(q1)": 0.001,
    });
    expect(res.ignored.some((i) => i.name === "v(out)")).toBe(true);
  });
});
