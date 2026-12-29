import { describe, expect, test } from "vitest";
import { suggestTerminalExcitation, suggestTerminalExcitations } from "./setup";

describe("suggestTerminalExcitations", () => {
  test.each([
    ["VDD", "dc_voltage"],
    ["VCC", "dc_voltage"],
    ["AVDD", "dc_voltage"],
    ["DVDD", "dc_voltage"],
    ["vdd_1", "dc_voltage"],
    ["GND", "reference"],
    ["VSS", "reference"],
    ["AGND", "reference"],
    ["DGND", "reference"],
    ["VBIAS", "dc_voltage"],
    ["IBIAS", "dc_current"],
    ["VIN", "external"],
    ["VOUT", "high_z"],
    ["unknown_pin", "high_z"],
  ])("suggests %s -> %s without confirming it", (terminal, kind) => {
    const s = suggestTerminalExcitation(terminal);
    expect(s.terminal).toBe(terminal);
    expect(s.kind).toBe(kind);
    expect(s.confirmed).toBe(false);
    expect(s.label.length).toBeGreaterThan(0);
    expect(s.reason.length).toBeGreaterThan(0);
  });

  test("never invents numeric bias/supply values", () => {
    for (const terminal of ["VDD", "VCC", "VBIAS", "IBIAS", "GND", "VIN", "VOUT"]) {
      const s = suggestTerminalExcitation(terminal) as unknown as Record<string, unknown>;
      expect(s.value).toBeUndefined();
      expect(Object.values(s).some((v) => typeof v === "number")).toBe(false);
    }
  });

  test("is case-insensitive and preserves terminal order", () => {
    const list = suggestTerminalExcitations(["vdd", "gnd", "out"]);
    expect(list.map((s) => s.terminal)).toEqual(["vdd", "gnd", "out"]);
    expect(list.map((s) => s.kind)).toEqual(["dc_voltage", "reference", "high_z"]);
  });
});
