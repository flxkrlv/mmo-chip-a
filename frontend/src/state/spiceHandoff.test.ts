import { describe, expect, test } from "vitest";
import {
  canApplySpiceHandoff,
  handoffFromNetlist,
  isDcSetupConfig,
  isSpiceHandoffView,
  type SpiceHandoffReadyState,
} from "./spiceHandoff";

const readyState: SpiceHandoffReadyState = {
  engineReady: true,
  dieId: "die",
  loadedDieId: "die",
  spiceConfigLoaded: true,
  hasAnnotations: true,
  hasNetlist: true,
  activeProjectDieId: "die",
  projectNamesLoaded: true,
};

const dcSetup = {
  mode: "dcSetup" as const,
  excitations: [
    { terminal: "GND", kind: "reference" as const },
    { terminal: "VDD", kind: "dc_voltage" as const, value: 3.3 },
  ],
};

describe("spice handoff demo fields", () => {
  test("handoffFromNetlist omits optional fields unless supplied", () => {
    const plain = handoffFromNetlist({ dieId: "die", netlist: "* test\n.end", at: 1 });
    expect(plain.view).toBeUndefined();
    expect(plain.autoOpen).toBeUndefined();
    expect(plain.autoRunOp).toBeUndefined();
    expect(plain.dcSetup).toBeUndefined();

    const demo = handoffFromNetlist({
      dieId: "die",
      netlist: "* test\n.end",
      at: 1,
      view: "schematic",
      autoOpen: true,
      autoRunOp: true,
      dcSetup,
    });
    expect(demo.view).toBe("schematic");
    expect(demo.autoOpen).toBe(true);
    expect(demo.autoRunOp).toBe(true);
    expect(demo.dcSetup).toEqual(dcSetup);
  });

  test("handoff views are strictly recognized", () => {
    expect(isSpiceHandoffView("waveforms")).toBe(true);
    expect(isSpiceHandoffView("testbench")).toBe(true);
    expect(isSpiceHandoffView("schematic")).toBe(true);
    expect(isSpiceHandoffView("netlist")).toBe(true);
    expect(isSpiceHandoffView("other")).toBe(false);
    expect(isSpiceHandoffView(undefined)).toBe(false);
  });

  test("handoff applies only once every project prerequisite is loaded", () => {
    expect(canApplySpiceHandoff(readyState)).toBe(true);
    const blocked: Array<Partial<SpiceHandoffReadyState>> = [
      { engineReady: false },
      { loadedDieId: null },
      { loadedDieId: "other-die" },
      { spiceConfigLoaded: false },
      { hasAnnotations: false },
      { hasNetlist: false },
      { activeProjectDieId: null },
      { activeProjectDieId: "other-die" },
      { projectNamesLoaded: false },
    ];
    for (const patch of blocked) {
      expect(canApplySpiceHandoff({ ...readyState, ...patch }), JSON.stringify(patch)).toBe(false);
    }
  });

  test("DC Setup payload validation rejects malformed configs", () => {
    expect(isDcSetupConfig(dcSetup)).toBe(true);
    expect(isDcSetupConfig({ ...dcSetup, temperature: 27 })).toBe(true);
    expect(isDcSetupConfig({ ...dcSetup, mode: "customTestbench", customReferenceTerminal: "GND" })).toBe(true);

    expect(isDcSetupConfig(null)).toBe(false);
    expect(isDcSetupConfig({ mode: "dcSetup" })).toBe(false);
    expect(isDcSetupConfig({ mode: "other", excitations: [] })).toBe(false);
    expect(isDcSetupConfig({ mode: "dcSetup", excitations: [{ terminal: "", kind: "reference" }] })).toBe(false);
    expect(isDcSetupConfig({ mode: "dcSetup", excitations: [{ terminal: "VDD", kind: "spike" }] })).toBe(false);
    expect(isDcSetupConfig({ mode: "dcSetup", excitations: [{ terminal: "VDD", kind: "dc_voltage", value: NaN }] })).toBe(false);
    expect(isDcSetupConfig({ mode: "dcSetup", excitations: [], temperature: Infinity })).toBe(false);
    expect(isDcSetupConfig({ mode: "dcSetup", excitations: [], customReferenceTerminal: 3 })).toBe(false);
  });
});
