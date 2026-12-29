import { describe, expect, test } from "vitest";
import {
  applyTerminalSuggestion,
  clearTerminalExcitation,
  findTerminalExcitation,
  parsePositiveInteger,
  setCustomReferenceTerminal,
  setSimulationTemperature,
  setTerminalKind,
  setTerminalReferenceNode,
  setTerminalValue,
  summarizeDcExcitation,
  switchDcSetupMode,
} from "./dcSetupState";
import type { DcSetupConfig } from "./types";

const base: DcSetupConfig = {
  mode: "dcSetup",
  excitations: [
    { terminal: "GND", kind: "reference" },
    { terminal: "VDD", kind: "dc_voltage", value: 5 },
  ],
};

describe("dcSetupState", () => {
  test("setTerminalKind preserves value for the same kind and clears it otherwise", () => {
    expect(findTerminalExcitation(base, "vdd")?.value).toBe(5);
    const same = setTerminalKind(base, "VDD", "dc_voltage");
    expect(findTerminalExcitation(same, "VDD")?.value).toBe(5);
    const switched = setTerminalKind(base, "VDD", "dc_current");
    expect(findTerminalExcitation(switched, "VDD")?.kind).toBe("dc_current");
    expect(findTerminalExcitation(switched, "VDD")?.value).toBeUndefined();
  });

  test("selecting a second reference demotes the previous one to high_z", () => {
    const next = setTerminalKind(base, "VREF", "reference");
    expect(findTerminalExcitation(next, "VREF")?.kind).toBe("reference");
    expect(findTerminalExcitation(next, "GND")?.kind).toBe("high_z");
    expect(next.excitations.filter((e) => e.kind === "reference")).toHaveLength(1);
  });

  test("values, second node and clearing never mutate input", () => {
    const withValue = setTerminalValue(base, "VDD", -5);
    expect(findTerminalExcitation(withValue, "VDD")?.value).toBe(-5);
    expect(findTerminalExcitation(base, "VDD")?.value).toBe(5);
    const withRef = setTerminalReferenceNode(withValue, "VDD", "VSS");
    expect(findTerminalExcitation(withRef, "VDD")?.referenceNode).toBe("VSS");
    const clearedRef = setTerminalReferenceNode(withRef, "VDD", "");
    expect(findTerminalExcitation(clearedRef, "VDD")?.referenceNode).toBeUndefined();
    const cleared = clearTerminalExcitation(clearedRef, "VDD");
    expect(findTerminalExcitation(cleared, "VDD")).toBeUndefined();
  });

  test("applying a suggestion never fills a voltage or current value", () => {
    const suggested = applyTerminalSuggestion({ mode: "dcSetup", excitations: [] }, "VDD", "dc_voltage");
    const e = findTerminalExcitation(suggested, "VDD");
    expect(e?.kind).toBe("dc_voltage");
    expect(e?.value).toBeUndefined();
  });

  test("temperature, custom reference and mode switch preserve configuration and text state", () => {
    const withTemp = setSimulationTemperature(base, 85);
    expect(withTemp.temperature).toBe(85);
    expect(setSimulationTemperature(withTemp, undefined).temperature).toBeUndefined();
    const custom = switchDcSetupMode(withTemp, "customTestbench");
    expect(custom.mode).toBe("customTestbench");
    expect(custom.excitations).toEqual(withTemp.excitations);
    expect(custom.temperature).toBe(85);
    const withCustomRef = setCustomReferenceTerminal(custom, "GND");
    expect(withCustomRef.customReferenceTerminal).toBe("GND");
    expect(withCustomRef.excitations).toEqual(withTemp.excitations);
    expect(setCustomReferenceTerminal(withCustomRef, undefined).customReferenceTerminal).toBeUndefined();
  });

  test("summarizes negative supplies and multiple sources", () => {
    const cfg: DcSetupConfig = {
      mode: "dcSetup",
      excitations: [
        { terminal: "GND", kind: "reference" },
        { terminal: "VDD", kind: "dc_voltage", value: 5 },
        { terminal: "VEE", kind: "dc_voltage", value: -5 },
        { terminal: "IB", kind: "dc_current", value: 1e-6 },
      ],
    };
    const summary = summarizeDcExcitation(cfg);
    expect(summary).toContain("VDD = 5 V");
    expect(summary).toContain("VEE = -5 V");
    expect(summary).toContain("IB = 0.000001 A");
    expect(summary).toContain("GND = 0 V");
  });

  test("positive integer parser accepts only positive integers", () => {
    expect(parsePositiveInteger("1")).toBe(1);
    expect(parsePositiveInteger(" 12 ")).toBe(12);
    expect(parsePositiveInteger("0")).toBeNull();
    expect(parsePositiveInteger("-2")).toBeNull();
    expect(parsePositiveInteger("2.5")).toBeNull();
    expect(parsePositiveInteger("abc")).toBeNull();
    expect(parsePositiveInteger("")).toBeNull();
  });
});
