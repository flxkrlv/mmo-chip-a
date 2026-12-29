import { describe, expect, test } from "vitest";
import {
  checkSnapshotFreshness,
  computeOperatingPointFingerprints,
  fingerprintExcitation,
  fingerprintMapping,
  fingerprintModels,
  fingerprintNetlist,
  isSnapshotFresh,
  normalizeTextForFingerprint,
  stableHash64,
} from "./fingerprints";
import type { DcSetupConfig, OperatingPointScope } from "./types";

const scope: OperatingPointScope = { kind: "subcircuit", name: "amp" };

const baseConfig: DcSetupConfig = {
  mode: "dcSetup",
  excitations: [
    { terminal: "GND", kind: "reference" },
    { terminal: "VDD", kind: "dc_voltage", value: 5 },
  ],
};

describe("stableHash64 / normalization", () => {
  test("64-bit hash is deterministic and formatted as 16 hex chars", () => {
    const a = stableHash64("hello");
    const b = stableHash64("hello");
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(stableHash64("hello!")).not.toBe(a);
    expect(stableHash64("")).toMatch(/^[0-9a-f]{16}$/);
  });

  test("normalizes comments, blank lines, case and repeated whitespace", () => {
    const a = normalizeTextForFingerprint(`* comment
R1  A   B 1k

.END`);
    const b = normalizeTextForFingerprint("r1 a b 1k\n.end");
    expect(a).toBe(b);
    expect(normalizeTextForFingerprint("; c\nX  Y")).toBe("x y");
  });
});

describe("fingerprintNetlist", () => {
  const netlist = `.subckt amp VDD GND OUT
R1 VDD OUT 1k
R2 OUT GND 2k
.ends amp`;

  test("ignores formatting/comments/case but tracks connectivity and parameters", () => {
    const base = fingerprintNetlist(scope, netlist);
    expect(fingerprintNetlist(scope, `* note\n${netlist.toUpperCase()}\n`)).toBe(base);
    expect(fingerprintNetlist(scope, netlist.replace("R2 OUT GND 2k", "R2 OUT GND 3k"))).not.toBe(base);
    expect(fingerprintNetlist(scope, netlist.replace("OUT GND 2k", "OUT VDD 2k"))).not.toBe(base);
  });

  test("includes the scope (kind, name, instance path)", () => {
    const base = fingerprintNetlist(scope, netlist);
    expect(fingerprintNetlist({ kind: "full", name: "amp" }, netlist)).not.toBe(base);
    expect(fingerprintNetlist({ kind: "subcircuit", name: "amp2" }, netlist)).not.toBe(base);
    expect(fingerprintNetlist({ ...scope, instancePath: "x1" }, netlist)).not.toBe(base);
  });
});

describe("fingerprintModels", () => {
  const dut = `.subckt amp VDD GND OUT
M1 OUT VDD GND GND nmos W=1u L=1u
.ends amp`;

  test("changes with model cards, selection and custom models", () => {
    const base = fingerprintModels({ dutNetlist: dut, selection: { nmos: "nmos-level1" } });
    expect(fingerprintModels({ dutNetlist: dut.toUpperCase(), selection: { nmos: "nmos-level1" } })).toBe(base);
    expect(fingerprintModels({ dutNetlist: dut, selection: { nmos: "nmos-bsim4" } })).not.toBe(base);
    expect(fingerprintModels({ dutNetlist: dut, selection: { nmos: "nmos-level1" }, customModels: ".model foo D (IS=1e-12)" })).not.toBe(base);
    const withOwn = fingerprintModels({
      dutNetlist: `${dut}\n.model qmod NPN (BF=100)`,
      selection: { nmos: "nmos-level1" },
    });
    expect(withOwn).not.toBe(base);
    expect(fingerprintModels({
      dutNetlist: `${dut}\n.model qmod NPN (BF=200)`,
      selection: { nmos: "nmos-level1" },
    })).not.toBe(withOwn);
  });

  test("normalizes card whitespace/case and selection key order", () => {
    const a = fingerprintModels({
      selection: { nmos: "nmos-level1", pmos: "pmos-level1" },
      customModels: ".MODEL extra D (IS=1e-12)",
    });
    const b = fingerprintModels({
      selection: { pmos: "pmos-level1", nmos: "nmos-level1" },
      customModels: ".model  extra   D ( IS=1e-12 )",
    });
    expect(a).toBe(b);
  });
});

describe("fingerprintExcitation", () => {
  test("changes with mode, temperature, values, references and excitation order is normalized", () => {
    const base = fingerprintExcitation(baseConfig);
    expect(fingerprintExcitation({ ...baseConfig, temperature: 85 })).not.toBe(base);
    expect(fingerprintExcitation({ ...baseConfig, temperature: 27 })).not.toBe(base);
    expect(fingerprintExcitation({
      ...baseConfig,
      excitations: [
        { terminal: "GND", kind: "reference" },
        { terminal: "VDD", kind: "dc_voltage", value: 3.3 },
      ],
    })).not.toBe(base);
    expect(fingerprintExcitation({
      ...baseConfig,
      excitations: [
        { terminal: "VDD", kind: "dc_voltage", value: 5 },
        { terminal: "gnd", kind: "reference" },
      ],
    })).toBe(base);
    expect(fingerprintExcitation({
      ...baseConfig,
      excitations: [
        { terminal: "GND", kind: "reference" },
        { terminal: "VDD", kind: "dc_voltage", value: 5, referenceNode: "GND" },
      ],
    })).not.toBe(base);
  });

  test("custom testbench text only affects customTestbench mode", () => {
    const dc = fingerprintExcitation(baseConfig, ".tran 1n 2n");
    expect(fingerprintExcitation(baseConfig, ".tran 1n 9n")).toBe(dc);

    const custom: DcSetupConfig = { mode: "customTestbench", excitations: [] };
    const a = fingerprintExcitation(custom, "* tb\nV1 in 0 5\n.tran 1n 2n");
    const b = fingerprintExcitation(custom, "v1   IN 0 5\n.TRAN 1n 2n");
    const c = fingerprintExcitation(custom, "V1 in 0 5\n.tran 1n 3n");
    expect(a).toBe(b);
    expect(c).not.toBe(a);
    expect(fingerprintExcitation(custom, "")).not.toBe(a);
  });
});

describe("fingerprintMapping", () => {
  test("tracks explicit mappings and is order/format insensitive", () => {
    const base = fingerprintMapping({
      exportedNames: { 1: "VDD" },
      aliases: { vdd: "VDD" },
      equivalents: { 2: 1 },
      instancePath: "x1",
    });
    expect(fingerprintMapping({
      exportedNames: { 1: "vdd" },
      aliases: { VDD: "vdd" },
      equivalents: { 2: "1" },
      instancePath: ".X1.",
    })).toBe(base);
    expect(fingerprintMapping({ exportedNames: { 1: "VCC" }, aliases: { vdd: "VDD" }, equivalents: { 2: 1 }, instancePath: "x1" })).not.toBe(base);
    expect(fingerprintMapping({ exportedNames: { 1: "VDD" }, aliases: { vdd: "VDD" }, equivalents: { 2: 1 }, instancePath: "x2" })).not.toBe(base);
  });

  test("alias arrays are normalized independent of order", () => {
    const a = fingerprintMapping({ aliases: { src: ["A", "B"] } });
    const b = fingerprintMapping({ aliases: { src: ["b", "a"] } });
    expect(a).toBe(b);
  });
});

describe("computeOperatingPointFingerprints / freshness", () => {
  const fingerprints = computeOperatingPointFingerprints({
    scope,
    dutNetlist: ".subckt amp VDD GND OUT\nR1 VDD OUT 1k\n.ends amp",
    config: baseConfig,
    selection: { nmos: "nmos-level1" },
    mapping: { aliases: { vdd: "VDD" } },
  });
  const snapshot = {
    netlistFingerprint: fingerprints.netlist,
    modelsFingerprint: fingerprints.models,
    excitationFingerprint: fingerprints.excitation,
    mappingFingerprint: fingerprints.mapping,
  };

  test("includes mapping and scope instance path", () => {
    expect(fingerprints.mapping).toMatch(/^[0-9a-f]{16}$/);
    const withPath = computeOperatingPointFingerprints({
      scope: { ...scope, instancePath: "x1" },
      dutNetlist: "",
      config: baseConfig,
    });
    expect(withPath.mapping).not.toBe(
      computeOperatingPointFingerprints({ scope, dutNetlist: "", config: baseConfig }).mapping,
    );
  });

  test("reports fresh when all electrical fingerprints match", () => {
    expect(isSnapshotFresh(snapshot, fingerprints)).toBe(true);
    expect(checkSnapshotFreshness(snapshot, fingerprints)).toEqual({ fresh: true, staleReasons: [] });
  });

  test("reports every stale reason without mutating the snapshot", () => {
    const changed = { ...fingerprints, netlist: "a", models: "b", excitation: "c", mapping: "d" };
    const res = checkSnapshotFreshness(snapshot, changed);
    expect(res.fresh).toBe(false);
    expect(res.staleReasons).toEqual([
      "netlist changed",
      "models changed",
      "DC excitation changed",
      "node mapping changed",
    ]);
    expect(snapshot.netlistFingerprint).toBe(fingerprints.netlist);
  });

  test("ignores mapping fingerprint when the snapshot has none", () => {
    const oldSnapshot = { ...snapshot, mappingFingerprint: undefined };
    const changed = { ...fingerprints, mapping: "other" };
    expect(isSnapshotFresh(oldSnapshot, changed)).toBe(true);
  });
});
