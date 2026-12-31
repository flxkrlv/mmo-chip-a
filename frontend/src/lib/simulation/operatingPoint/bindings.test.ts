import { describe, expect, test } from "vitest";
import type { AnalogDevice } from "shared";
import { buildPrimitiveBindings, primitivePolarityOf } from "./bindings";

function mos(
  instanceName: string,
  opts: {
    modelName?: string;
    mosType?: "nmos" | "pmos";
    nets?: Partial<Record<"D" | "G" | "S" | "B", number>>;
  } = {},
): AnalogDevice {
  const nets = { D: 1, G: 2, S: 3, B: 4, ...(opts.nets ?? {}) };
  return {
    id: `cell:${instanceName}`,
    kind: "mos",
    instanceName,
    ...(opts.modelName ? { modelName: opts.modelName } : {}),
    geometry: { L_um: 1, W_um: 1, fingers: 1, multiplier: 1, ...(opts.mosType ? { mosType: opts.mosType } : {}) },
    cellTypeId: "ct",
    terminals: (["D", "G", "S", "B"] as const).map((name) => ({ name, netId: nets[name] })),
  } as unknown as AnalogDevice;
}

function bjt(
  instanceName: string,
  kind: "bjt_npn" | "bjt_pnp",
  opts: { modelName?: string; nets?: Partial<Record<"C" | "B" | "E", number>> } = {},
): AnalogDevice {
  const nets = { C: 10, B: 11, E: 12, ...(opts.nets ?? {}) };
  return {
    id: `cell:${instanceName}`,
    kind,
    instanceName,
    ...(opts.modelName ? { modelName: opts.modelName } : {}),
    geometry: { AE_um2: 1, PE_um: 1, multiplier: 1 },
    cellTypeId: "ct",
    terminals: (["C", "B", "E"] as const).map((name) => ({ name, netId: nets[name] })),
  } as unknown as AnalogDevice;
}

const wrappedDeck = `* flat DUT wrapped
.model cmos nmos level=1
.subckt chip VDD IN
M1 VDD IN 0 0 cmos W=1u L=1u
.ends chip
Xchip VDD IN chip
.op
.end`;

describe("buildPrimitiveBindings", () => {
  test("binds flat DUT primitives through the wrapper instance path", () => {
    const device = mos("M1", { mosType: "nmos", nets: { D: 7, G: 8, S: 9, B: 9 } });
    const result = buildPrimitiveBindings({ deck: wrappedDeck, devices: [device] });
    expect(result.diagnostics).toEqual([]);
    expect(result.bindings).toEqual([
      {
        path: "xchip.M1",
        deviceKey: "M1",
        netIds: [7, 8, 9, 9],
        model: "cmos",
        polarity: "nmos",
      },
    ]);
  });

  test("binds selected subcircuit and nested hierarchy paths with BJT pin order", () => {
    const deck = `* selected cell
.model npn npn level=1
.model pnp pnp level=1
X1 in out cell
.subckt top in out
X2 in out cell
.ends
.subckt cell in out
Q1 out in 0 npn
Q2 0 in out pnp
.ends
.op
.end`;
    const npn = bjt("Q1", "bjt_npn", { nets: { C: 21, B: 22, E: 23 } });
    const pnp = bjt("Q2", "bjt_pnp", { nets: { C: 31, B: 32, E: 33 } });
    const result = buildPrimitiveBindings({ deck, devices: [npn, pnp] });
    expect(result.bindings.map((b) => [b.path, b.polarity, b.netIds, b.model])).toEqual([
      ["x1.Q1", "npn", [21, 22, 23], "npn"],
      ["x1.Q2", "pnp", [31, 32, 33], "pnp"],
    ]);

    const nested = buildPrimitiveBindings({
      deck: deck.replace("X1 in out cell", "X1 in out top"),
      devices: [npn, pnp],
    });
    expect(nested.bindings.map((b) => b.path)).toEqual(["x1.x2.Q1", "x1.x2.Q2"]);
  });

  test("drops ambiguous primitives instead of guessing between instances", () => {
    const deck = `* two instances, one device key
.model cmos nmos level=1
X1 d b cell
X2 d b cell
.subckt cell d b
M1 0 0 d d cmos
.ends
.op
.end`;
    const result = buildPrimitiveBindings({
      deck,
      devices: [mos("M1", { mosType: "pmos" })],
    });
    expect(result.bindings).toEqual([]);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0].deviceKey).toBe("M1");
    expect(result.diagnostics[0].reason).toContain("Ambiguous deck path");
    expect(result.diagnostics[0].reason).toContain("x1.m1");
    expect(result.diagnostics[0].reason).toContain("x2.m1");
  });

  test("checks exporter model name and polarity and does not bind mismatches", () => {
    const device = mos("M1", { mosType: "nmos" }); // exporter default model: cmos
    const result = buildPrimitiveBindings({
      deck: `.model p pmos level=1\nM1 1 2 0 4 p\n.op\n.end`,
      devices: [device],
    });
    expect(result.bindings).toEqual([]);
    expect(result.diagnostics[0].reason).toContain("mismatch");

    const noPolarity = buildPrimitiveBindings({
      deck: `.model cmos nmos level=1\nM1 1 2 0 4 cmos\n.op\n.end`,
      devices: [mos("M1")],
    });
    expect(noPolarity.bindings).toEqual([]);
    expect(noPolarity.diagnostics[0].reason).toContain("polarity");
  });

  test("rejects missing, duplicate or negative terminal net IDs", () => {
    const missing = buildPrimitiveBindings({
      deck: `.model cmos nmos level=1\nM1 1 2 0 4 cmos\n.op\n.end`,
      devices: [mos("M1", { mosType: "nmos", nets: { B: -1 } })],
    });
    expect(missing.bindings).toEqual([]);
    expect(missing.diagnostics[0].reason).toContain("net ID");

    const duplicate = mos("M1", { mosType: "nmos" });
    duplicate.terminals = [...duplicate.terminals, { name: "D", netId: 9 }];
    const dup = buildPrimitiveBindings({
      deck: `.model cmos nmos level=1\nM1 1 2 0 4 cmos\n.op\n.end`,
      devices: [duplicate],
    });
    expect(dup.bindings).toEqual([]);
    expect(dup.diagnostics[0].reason).toContain("net ID");
  });

  test("filters devices to the selected DUT scope", () => {
    const deck = `.model cmos nmos level=1\nM1 1 2 0 4 cmos\nM2 1 2 0 4 cmos\n.op\n.end`;
    const result = buildPrimitiveBindings({
      deck,
      devices: [mos("M1", { mosType: "nmos" }), mos("M2", { mosType: "nmos" })],
      selectedDeviceNames: ["M2"],
    });
    expect(result.bindings.map((b) => b.deviceKey)).toEqual(["M2"]);
  });

  test("exposes exporter polarity for supported devices only", () => {
    expect(primitivePolarityOf(mos("M1", { mosType: "pmos" }))).toBe("pmos");
    expect(primitivePolarityOf(mos("M1"))).toBeUndefined();
    expect(primitivePolarityOf(bjt("Q1", "bjt_npn"))).toBe("npn");
    expect(primitivePolarityOf(bjt("Q2", "bjt_pnp"))).toBe("pnp");
  });
});
