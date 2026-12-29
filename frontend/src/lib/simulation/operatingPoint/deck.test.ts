import { describe, expect, test } from "vitest";
import {
  buildDerivedOpDeck,
  discoverDutTerminals,
  generateDcSources,
  postProcessDerivedDeck,
  validateDcSetup,
  validateModels,
} from "./deck";
import type { DcSetupConfig, OperatingPointScope } from "./types";

const subcktNetlist = `* extracted amplifier
.subckt amp VDD VSS IN OUT
M1 OUT IN VSS VSS nmos W=2u L=1u
R1 VDD OUT 10k
.ends amp`;

const scope: OperatingPointScope = { kind: "subcircuit", name: "amp" };

describe("discoverDutTerminals", () => {
  test("extracts subcircuit ports for the selected scope", () => {
    const netlist = `.subckt other A B
R1 A B 1k
.ends other

.subckt amp VDD VSS IN OUT
R1 VDD OUT 1k
.ends amp`;
    expect(discoverDutTerminals(netlist, { kind: "subcircuit", name: "AMP" })).toEqual({
      terminals: ["VDD", "VSS", "IN", "OUT"],
      subcircuitName: "amp",
      source: "subcircuit",
    });
  });

  test("falls back to the first subcircuit when scope name does not match", () => {
    const got = discoverDutTerminals(subcktNetlist, { kind: "full", name: "chip" });
    expect(got.subcircuitName).toBe("amp");
    expect(got.terminals).toEqual(["VDD", "VSS", "IN", "OUT"]);
  });

  test("discovers flat DUT nets while skipping values and model names", () => {
    const flat = `R1 IN OUT 1k
C1 OUT 0 1p
M1 OUT IN 0 0 nmos W=2u
Q1 C B E npn`;
    expect(discoverDutTerminals(flat).terminals).toEqual(["IN", "OUT", "C", "B", "E"]);
  });

  test("ignores node 0 and duplicate ports", () => {
    const got = discoverDutTerminals(`.subckt amp A 0 a B
R1 A B 1k
.ends`);
    expect(got.terminals).toEqual(["A", "B"]);
  });

  test("stops parsing ports at params: and prefers a matching scope name in full mode", () => {
    const netlist = `.subckt first A B
R1 A B 1k
.ends first

.subckt bandgap VDD GND VBGOUT params: w=2u l=1u
R1 VDD VBGOUT 100k
.ends bandgap`;
    const got = discoverDutTerminals(netlist, { kind: "full", name: "bandgap" });
    expect(got.subcircuitName).toBe("bandgap");
    expect(got.terminals).toEqual(["VDD", "GND", "VBGOUT"]);
  });

  test("stops parsing ports at params: in subcircuit mode too", () => {
    const netlist = `.subckt amp IN OUT PARAMS: W=1u L=2u
R1 IN OUT 1k
.ends`;
    expect(discoverDutTerminals(netlist, { kind: "subcircuit", name: "amp" }).terminals)
      .toEqual(["IN", "OUT"]);
  });
});

describe("validateDcSetup", () => {
  const terminals = ["VDD", "GND", "Vbias", "Vref"];

  test("requires exactly one reference in DC Setup mode", () => {
    const none = validateDcSetup({ mode: "dcSetup", excitations: [] }, terminals);
    expect(none.errors.map((e) => e.code)).toContain("reference_required");
    expect(none.warnings.filter((w) => w.code === "unconfigured_terminal")).toHaveLength(4);
  });

  test("rejects multiple references and unknown terminals", () => {
    const config: DcSetupConfig = {
      mode: "dcSetup",
      excitations: [
        { terminal: "GND", kind: "reference" },
        { terminal: "vdd", kind: "reference" },
        { terminal: "NOPE", kind: "high_z" },
      ],
    };
    const res = validateDcSetup(config, terminals);
    const codes = res.errors.map((e) => e.code);
    expect(codes).toContain("multiple_references");
    expect(codes).toContain("unknown_terminal");
  });

  test("case-insensitive terminal matching and duplicate detection", () => {
    const res = validateDcSetup({
      mode: "dcSetup",
      excitations: [
        { terminal: "gnd", kind: "reference" },
        { terminal: "VDD", kind: "dc_voltage", value: 5 },
        { terminal: "vdd", kind: "dc_voltage", value: 3.3 },
      ],
    }, terminals);
    expect(res.errors.map((e) => e.code)).toContain("duplicate_terminal");
    expect(res.referenceTerminal).toBe("gnd");
  });

  test("validates finite values, self-connection and whitespace", () => {
    const res = validateDcSetup({
      mode: "dcSetup",
      excitations: [
        { terminal: "GND", kind: "reference" },
        { terminal: "VDD", kind: "dc_voltage", value: Number.NaN },
        { terminal: "Vbias", kind: "dc_current", value: 1e-6, referenceNode: "Vbias" },
        { terminal: "bad net", kind: "high_z" },
      ],
    }, terminals);
    const codes = res.errors.map((e) => e.code);
    expect(codes).toContain("invalid_excitation_value");
    expect(codes).toContain("source_short");
    expect(codes).toContain("invalid_terminal");
  });

  test("warns on unconfigured and external terminals in DC Setup", () => {
    const res = validateDcSetup({
      mode: "dcSetup",
      excitations: [
        { terminal: "GND", kind: "reference" },
        { terminal: "Vbias", kind: "external" },
      ],
    }, terminals);
    expect(res.errors).toEqual([]);
    expect(res.warnings.map((w) => w.code)).toContain("external_terminal");
    expect(res.warnings.map((w) => w.code)).toContain("unconfigured_terminal");
  });

  test("validates temperature bounds", () => {
    const res = validateDcSetup({ mode: "dcSetup", excitations: [], temperature: -300 }, terminals);
    expect(res.errors.map((e) => e.code)).toContain("invalid_temperature");
  });
});

describe("generateDcSources", () => {
  test("generates deterministic sources with positive, negative and multiple supplies", () => {
    const config: DcSetupConfig = {
      mode: "dcSetup",
      excitations: [
        { terminal: "GND", kind: "reference" },
        { terminal: "VDD", kind: "dc_voltage", value: 5 },
        { terminal: "VSS", kind: "dc_voltage", value: -5 },
        { terminal: "Vbias", kind: "dc_voltage", value: 1.2 },
        { terminal: "Ibias", kind: "dc_current", value: 1e-5, referenceNode: "VDD" },
        { terminal: "Vref", kind: "high_z" },
      ],
    };
    const got = generateDcSources(config, ["VDD", "VSS", "Vbias", "Ibias", "Vref", "GND"]);
    expect(got.errors).toEqual([]);
    expect(got.referenceTerminal).toBe("GND");
    expect(got.sources).toEqual([
      "V_op_VDD VDD 0 DC 5",
      "V_op_VSS VSS 0 DC -5",
      "V_op_Vbias Vbias 0 DC 1.2",
      "I_op_Ibias Ibias VDD DC 0.00001",
    ]);
  });

  test("rewires a non-zero reference node choice to node 0", () => {
    const got = generateDcSources({
      mode: "dcSetup",
      excitations: [
        { terminal: "GND", kind: "reference" },
        { terminal: "Vbias", kind: "dc_voltage", value: 1.2, referenceNode: "gnd" },
      ],
    }, ["GND", "Vbias"]);
    expect(got.sources).toEqual(["V_op_Vbias Vbias 0 DC 1.2"]);
  });

  test("avoids colliding with existing device names", () => {
    const got = generateDcSources({
      mode: "dcSetup",
      excitations: [
        { terminal: "GND", kind: "reference" },
        { terminal: "VDD", kind: "dc_voltage", value: 3.3 },
      ],
    }, ["GND", "VDD"], ["v_op_vdd"]);
    expect(got.sources).toEqual(["V_op_VDD_2 VDD 0 DC 3.3"]);
  });

  test("does not emit a source for a self-connected or duplicate terminal", () => {
    const got = generateDcSources({
      mode: "dcSetup",
      excitations: [
        { terminal: "GND", kind: "reference" },
        { terminal: "VDD", kind: "dc_voltage", value: 5 },
        { terminal: "VDD", kind: "dc_voltage", value: 3 },
        { terminal: "Vx", kind: "dc_voltage", value: 1, referenceNode: "Vx" },
      ],
    }, ["GND", "VDD", "Vx"]);
    expect(got.errors.length).toBeGreaterThan(0);
    expect(got.sources).toEqual(["V_op_VDD VDD 0 DC 5"]);
  });
});

describe("postProcessDerivedDeck", () => {
  test("strips conflicting analyses, save/print/measure/step and emits exactly one .op before .end", () => {
    const input = `* title
V1 in 0 DC 1
R1 in out 1k
.save v(out)
.print tran v(out)
.measure tran t1 trig v(in) val=0.5 rise=1
.dc V1 0 5 0.1
.tran 1n 10n
.ac dec 10 1 1meg
.step param R 1 2
.op
.end`;
    const res = postProcessDerivedDeck(input);
    expect(res.deck).not.toMatch(/^\.save/im);
    expect(res.deck).not.toMatch(/^\.print/im);
    expect(res.deck).not.toMatch(/^\.measure/im);
    expect(res.deck).not.toMatch(/^\.step/im);
    expect(res.deck).not.toMatch(/^\.dc/im);
    expect(res.deck).not.toMatch(/^\.tran/im);
    expect(res.deck).not.toMatch(/^\.ac/im);
    expect(res.deck.match(/^\.op\s*$/gim)).toHaveLength(1);
    expect(res.deck.match(/^\.end\s*$/gim)).toHaveLength(1);
    expect(res.deck.trimEnd().split("\n").at(-1)).toBe(".end");
    expect(res.insertedOp).toBe(true);
    expect(res.strippedDirectives.length).toBe(8);
  });

  test("strips continuation lines of stripped directives", () => {
    const res = postProcessDerivedDeck(`* title
.measure tran avg avg v(out)
+ from=0 to=10n
R1 out 0 1k
.end`);
    expect(res.deck).not.toContain("from=0");
    expect(res.strippedDirectives).toHaveLength(1);
  });

  test("removes .control blocks and reports their commands", () => {
    const res = postProcessDerivedDeck(`* title
.control
run
print v(out)
.endc
V1 in 0 1
.end`);
    expect(res.deck).not.toMatch(/\.control/i);
    expect(res.deck).not.toMatch(/^run$/im);
    expect(res.controlBlocks.count).toBe(1);
    expect(res.controlBlocks.complex).toBe(false);
    expect(res.controlBlocks.commands).toEqual(["run", "print v(out)"]);
    expect(res.messages.some((m) => m.code === "control_blocks_removed")).toBe(true);
    expect(res.deck.match(/^\.op$/m)).toHaveLength(1);
  });

  test("flags complex control logic as an error", () => {
    const res = postProcessDerivedDeck(`* title
.control
set temp=100
alter @v1[dc] = 2
run
.endc
V1 in 0 1
.end`);
    expect(res.controlBlocks.complex).toBe(true);
    expect(res.messages.some((m) => m.code === "complex_control_block" && m.severity === "error")).toBe(true);
  });

  test("flags unterminated .control as complex", () => {
    const res = postProcessDerivedDeck(`* title
.control
run
V1 in 0 1`);
    expect(res.controlBlocks.complex).toBe(true);
    expect(res.messages.some((m) => m.code === "complex_control_block")).toBe(true);
  });

  test("rewires the selected reference terminal to node 0 in top-level only", () => {
    const input = `* title
.subckt amp VDD GND OUT
R1 VDD GND 1k
R2 VDD OUT 2k
.ends amp
X1 VDD GND OUT amp
V1 VDD 0 DC 5
Vbad GND 0 DC 1
Rshort GND 0 10
Rload OUT GND 1k
.global VDD GND
.end`;
    const res = postProcessDerivedDeck(input, { referenceTerminal: "GND" });
    // Subcircuit internal net keeps its local name; the instance pin is rewired.
    expect(res.deck).toContain("R1 VDD GND 1k");
    expect(res.deck).toContain("X1 VDD 0 OUT amp");
    expect(res.deck).toContain("V1 VDD 0 DC 5");
    expect(res.deck).toContain("Rload OUT 0 1k");
    // Conflicting source/device between reference and 0 are removed.
    expect(res.deck).not.toContain("Vbad");
    expect(res.deck).not.toContain("Rshort");
    // Reference removed from .global.
    expect(res.deck).toContain(".global VDD");
    expect(res.deck).not.toContain(".global VDD GND");
    expect(res.strippedDirectives).toEqual([
      "Vbad GND 0 DC 1",
      "Rshort GND 0 10",
      ".global VDD GND",
    ]);
    expect(res.messages.some((m) => m.code === "redundant_reference_connection")).toBe(true);
  });

  test("does not rewire local nodes inside subcircuits and handles quotes/case", () => {
    const input = `* title
.subckt amp vdd gnd
R1 vdd gnd 1k
.ends amp
X1 vdd GND out amp
V1 vdd 0 5
.end`;
    const res = postProcessDerivedDeck(input, { referenceTerminal: "gnd" });
    expect(res.deck).toContain("R1 vdd gnd 1k");
    expect(res.deck).toContain("X1 vdd 0 out amp");
  });

  test("strips existing .temp when a temperature directive is generated", () => {
    const res = postProcessDerivedDeck(`* title
V1 in 0 1
R1 in 0 1k
.temp 27
.end`, { temperature: 85 });
    expect(res.deck).not.toContain(".temp 27");
    expect(res.deck).toContain(".temp 85");
    expect(res.generatedTemp).toBe(".temp 85");
  });

  test("ensures a comment title line when input begins with a directive", () => {
    const res = postProcessDerivedDeck(".model npn NPN (BF=100)\nV1 c 0 1\n.end");
    expect(res.deck.startsWith("*")).toBe(true);
  });

  test("does not mutate its input", () => {
    const input = "* title\r\nV1 in 0 1\r\n.tran 1n 2n\r\n.end";
    const snapshot = input;
    postProcessDerivedDeck(input);
    expect(input).toBe(snapshot);
  });
});

describe("validateModels", () => {
  test("flags missing models referenced by devices", () => {
    const res = validateModels({
      dutNetlist: ".subckt amp A B\nM1 B A B B my_mos W=1u\n.ends amp",
    });
    expect(res.missingModels).toEqual(["my_mos"]);
    expect(res.errors.join(" ")).toContain("my_mos");
  });

  test("recognizes own, selected and custom cards and flags generic cards", () => {
    const res = validateModels({
      dutNetlist: ".subckt amp A B\nM1 B A B B nmos W=1u\nQ1 A B 0 qmod\n.ends amp\n.model nmos NMOS (LEVEL=1)\n.model qmod NPN (BF=100)",
      selection: { nmos: "nmos-bsim4" },
      customModels: ".model extra D (IS=1e-12)",
    });
    expect(res.missingModels).toEqual([]);
    const byName = Object.fromEntries(res.models.map((m) => [m.name, m]));
    expect(byName.nmos.source).toBe("library");
    expect(byName.nmos.generic).toBe(true);
    expect(byName.qmod.source).toBe("extracted");
    expect(byName.qmod.generic).toBe(false);
    expect(byName.extra.source).toBe("custom");
    expect(res.hasGenericModels).toBe(true);
    expect(res.warnings.length).toBeGreaterThan(0);
  });

  test("rejects non-numeric model parameters and skips simulation in the derived deck", () => {
    const res = validateModels({
      dutNetlist: ".model broken nmos level=notalevel vto=notanumber kp=notakp\nM1 out vdd 0 0 broken w=10u l=1u",
    });
    expect(res.errors.join(" ")).toContain("broken");
    expect(res.errors.join(" ")).toContain("level=notalevel");
    expect(res.errors.join(" ")).toContain("vto=notanumber");
    expect(res.models.find((m) => m.name === "broken")?.warning).toContain("Malformed");
    const deck = buildDerivedOpDeck({
      scope: { kind: "full", name: "chip" },
      dutNetlist: ".model broken nmos level=notalevel vto=notanumber kp=notakp\nM1 out vdd 0 0 broken w=10u l=1u\nR1 vdd out 10k",
      terminals: ["vdd", "0", "out"],
      config: { mode: "customTestbench", excitations: [] },
      composedNetlist: ".model broken nmos level=notalevel vto=notanumber kp=notakp\nV1 vdd 0 5\nM1 out vdd 0 0 broken w=10u l=1u\nR1 vdd out 10k\n.op\n.end",
    });
    expect(deck.valid).toBe(false);
    expect(deck.errors.some((e) => e.code === "model_validation")).toBe(true);
  });

  test("accepts numeric, brace and quoted model parameters", () => {
    const res = validateModels({
      dutNetlist: ".model good nmos (level=1 vto=0.7 kp={2*60u} tnom='27')\nM1 out vdd 0 0 good w=1u l=1u",
    });
    expect(res.errors).toEqual([]);
    expect(res.models[0].warning).toBeUndefined();
  });

  test("custom card overrides a generic library card and is not generic by default", () => {
    const res = validateModels({
      dutNetlist: ".subckt amp A B\nD1 A B diode\n.ends amp",
      selection: { diode: "diode-generic" },
      customModels: ".model diode D (IS=2e-14 N=1.2 RS=0.5)",
    });
    expect(res.hasGenericModels).toBe(false);
    const diode = res.models.find((m) => m.name === "diode")!;
    expect(diode.source).toBe("custom");
    expect(diode.generic).toBe(false);
    expect(diode.card).toContain("RS=0.5");
  });
});

describe("buildDerivedOpDeck", () => {
  test("DC Setup mode connects DUT, generates sources and inserts .op", () => {
    const config: DcSetupConfig = {
      mode: "dcSetup",
      excitations: [
        { terminal: "VSS", kind: "reference" },
        { terminal: "VDD", kind: "dc_voltage", value: 5 },
        { terminal: "IN", kind: "dc_voltage", value: 1.2 },
        { terminal: "OUT", kind: "high_z" },
      ],
      temperature: 27,
    };
    const dut = `.subckt amp VDD VSS IN OUT
M1 OUT IN VSS VSS nmos W=2u L=1u
.ends amp`;
    const res = buildDerivedOpDeck({
      scope,
      dutNetlist: dut,
      dutName: "amp",
      terminals: ["VDD", "VSS", "IN", "OUT"],
      config,
      selection: { nmos: "nmos-level1" },
    });
    expect(res.valid).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.generatedSources).toEqual([
      "V_op_VDD VDD 0 DC 5",
      "V_op_IN IN 0 DC 1.2",
    ]);
    expect(res.referenceTerminal).toBe("VSS");
    expect(res.deck).toMatch(/\.model nmos NMOS \(/i);
    expect(res.deck).toContain("X");
    // Instance reference pin VSS rewired to 0 while model card remains.
    expect(res.deck).toMatch(/^X\S+ VDD 0 IN OUT amp/im);
    expect(res.deck).not.toContain("V_op_VSS");
    expect(res.deck).toMatch(/^\.op$/m);
    expect(res.deck).toMatch(/^\.end$/m);
    expect(res.deck).toContain(".temp 27");
    expect(res.diagnostics.generatedSources).toEqual(res.generatedSources);
    expect(res.diagnostics.modelValidation.missingModels).toEqual([]);
    // Generic built-in model warning is surfaced.
    expect(res.warnings.some((w) => w.code === "generic_models")).toBe(true);
    // Source DUT is untouched.
    expect(dut).toContain("M1 OUT IN VSS VSS nmos");
  });

  test("flat DUT is wrapped into a subcircuit and reference rewired", () => {
    const config: DcSetupConfig = {
      mode: "dcSetup",
      excitations: [
        { terminal: "GND", kind: "reference" },
        { terminal: "VDD", kind: "dc_voltage", value: 3.3 },
      ],
    };
    const res = buildDerivedOpDeck({
      scope: { kind: "full", name: "chip" },
      dutNetlist: "R1 VDD GND 1k\nR2 VDD OUT 2k\nR3 GND OUT 1k",
      dutName: "chip",
      terminals: ["VDD", "GND", "OUT"],
      config,
    });
    expect(res.valid).toBe(true);
    expect(res.deck).toContain(".subckt chip");
    // Flat DUT pins are inferred in first-appearance order: GND, VDD, OUT.
    expect(res.deck).toMatch(/^Xchip 0 VDD OUT chip$/m);
    expect(res.deck).toContain("R1 VDD GND 1k");
    expect(res.deck).toContain("V_op_VDD VDD 0 DC 3.3");
  });

  test("custom testbench mode preserves the source text and only derives a copy", () => {
    const composed = `* simulation netlist
.subckt amp VDD GND OUT
R1 VDD OUT 1k
R2 OUT GND 1k
.ends amp
X1 VDD GND OUT amp
V1 VDD 0 DC 5
.print dc v(out)
.tran 1n 10n
.end
`;
    const res = buildDerivedOpDeck({
      scope,
      dutNetlist: ".subckt amp VDD GND OUT\nR1 VDD OUT 1k\nR2 OUT GND 1k\n.ends amp",
      terminals: ["VDD", "GND", "OUT"],
      config: {
        mode: "customTestbench",
        excitations: [{ terminal: "GND", kind: "reference" }],
      },
      composedNetlist: composed,
    });
    expect(res.valid).toBe(true);
    expect(res.deck).toContain("V1 VDD 0 DC 5");
    expect(res.deck).toContain("X1 VDD 0 OUT amp");
    expect(res.deck).not.toContain(".print");
    expect(res.deck).not.toContain(".tran");
    expect(res.deck).toMatch(/^\.op$/m);
    expect(composed).toContain(".print dc v(out)");
    expect(composed).toContain(".tran 1n 10n");
    expect(composed).toContain("X1 VDD GND OUT amp");
  });

  test("custom testbench mode rejects empty text and complex control blocks", () => {
    const empty = buildDerivedOpDeck({
      scope,
      dutNetlist: subcktNetlist,
      terminals: ["VDD", "VSS", "IN", "OUT"],
      config: { mode: "customTestbench", excitations: [] },
      composedNetlist: "",
    });
    expect(empty.valid).toBe(false);
    expect(empty.errors.map((e) => e.code)).toContain("custom_testbench_missing");

    const complex = buildDerivedOpDeck({
      scope,
      dutNetlist: subcktNetlist,
      terminals: ["VDD", "VSS", "IN", "OUT"],
      config: { mode: "customTestbench", excitations: [] },
      composedNetlist: "* t\n.control\nalter @v1[dc]=1\nrun\n.endc\nV1 VDD 0 1\n.end",
    });
    expect(complex.valid).toBe(false);
    expect(complex.errors.map((e) => e.code)).toContain("complex_control_block");
  });

  test("strips user .save/.print and still requests all node voltages via .op", () => {
    const res = buildDerivedOpDeck({
      scope,
      dutNetlist: subcktNetlist,
      terminals: ["VDD", "VSS", "IN", "OUT"],
      config: {
        mode: "dcSetup",
        excitations: [
          { terminal: "VSS", kind: "reference" },
          { terminal: "VDD", kind: "dc_voltage", value: 5 },
          { terminal: "IN", kind: "dc_voltage", value: 1 },
        ],
      },
    });
    // The temporary .print op in DC Setup is only used to infer flat-DUT pins
    // and must be stripped from the runnable derived deck.
    expect(res.deck).not.toMatch(/^\.print/im);
    expect(res.deck).toMatch(/^\.op$/m);
    expect(res.diagnostics.strippedDirectives.some((d) => d.startsWith(".print"))).toBe(true);
  });

  test("reports missing models and invalidates the deck", () => {
    const res = buildDerivedOpDeck({
      scope,
      dutNetlist: ".subckt amp A B\nM1 B A B B unknown_model W=1u\n.ends amp",
      terminals: ["A", "B"],
      config: {
        mode: "dcSetup",
        excitations: [
          { terminal: "B", kind: "reference" },
          { terminal: "A", kind: "dc_voltage", value: 1 },
        ],
      },
    });
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.code === "model_validation")).toBe(true);
    expect(res.diagnostics.modelValidation.missingModels).toEqual(["unknown_model"]);
  });

  test("invalid DC Setup does not produce runnable errors silently", () => {
    const res = buildDerivedOpDeck({
      scope,
      dutNetlist: subcktNetlist,
      terminals: ["VDD", "VSS", "IN", "OUT"],
      config: { mode: "dcSetup", excitations: [] },
    });
    expect(res.valid).toBe(false);
    expect(res.errors.map((e) => e.code)).toContain("reference_required");
  });
});
