import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { DcSetupWorkspace } from "./DcSetupWorkspace";
import { DcOperatingPointStore, MemoryStorage } from "../../lib/simulation/operatingPoint";

const dutNetlist = `.subckt amp VDD GND OUT
R1 VDD OUT 10k
R2 OUT GND 10k
.ends amp`;

const scope = { kind: "subcircuit" as const, name: "amp" };

function renderWorkspace(overrides: Partial<Parameters<typeof DcSetupWorkspace>[0]> = {}) {
  const storage = new MemoryStorage();
  const store = new DcOperatingPointStore({ storage });
  store.setDcSetupConfig({ projectId: "die-1", dieId: "die-1", scope }, {
    mode: "dcSetup",
    excitations: [
      { terminal: "GND", kind: "reference" },
      { terminal: "VDD", kind: "dc_voltage", value: 5 },
    ],
  });
  const markup = renderToStaticMarkup(
    <DcSetupWorkspace
      dieId="die-1"
      scope={scope}
      dutLabel="DUT: amp"
      dutName="amp"
      dutNetlist={dutNetlist}
      customNetlist={dutNetlist}
      selection={{}}
      customModels=""
      namedNets={new Map<number, string>([[1, "VDD"], [2, "GND"], [3, "OUT"]])}
      backend="wasm"
      onBackendChange={() => {}}
      onEditModels={() => {}}
      customEditor={<div data-testid="custom-editor">custom editor text</div>}
      store={store}
      {...overrides}
    />,
  );
  return { markup, store };
}

describe("DcSetupWorkspace", () => {
  test("renders DC Setup terminal table and generated sources from stored config", () => {
    const { markup } = renderWorkspace();
    expect(markup).toContain("DC operating point setup");
    expect(markup).toContain("DUT: amp");
    expect(markup).toContain("VDD");
    expect(markup).toContain("GND");
    expect(markup).toContain("V_op_VDD VDD 0 DC 5");
    expect(markup).not.toContain("V_op_GND");
    expect(markup).toContain("Generated SPICE sources");
    // existing testbench editor is not rendered in DC Setup mode
    expect(markup).not.toContain("custom editor text");
  });

  test("custom testbench tab renders the preserved editor and uses the custom deck", () => {
    const { markup } = renderWorkspace();
    const store = new DcOperatingPointStore({ storage: new MemoryStorage() });
    store.setDcSetupConfig({ projectId: "die-1", dieId: "die-1", scope }, {
      mode: "customTestbench",
      excitations: [{ terminal: "VDD", kind: "reference" }],
      customReferenceTerminal: "GND",
    });
    const customMarkup = renderToStaticMarkup(
      <DcSetupWorkspace
        dieId="die-1"
        scope={scope}
        dutLabel="DUT: amp"
        dutName="amp"
        dutNetlist={dutNetlist}
        customNetlist={dutNetlist}
        selection={{}}
        customModels=""
        namedNets={new Map<number, string>([[1, "VDD"], [2, "GND"], [3, "OUT"]])}
        backend="wasm"
        onBackendChange={() => {}}
        onEditModels={() => {}}
        customEditor={<div>custom editor text</div>}
        store={store}
      />,
    );
    expect(customMarkup).toContain("custom editor text");
    expect(customMarkup).toContain("Custom testbench");
    expect(customMarkup).toContain("GND");
    expect(markup).not.toBe(customMarkup);
  });

  test("focusMode opens DC Setup while restoring the stored excitations", () => {
    const store = new DcOperatingPointStore({ storage: new MemoryStorage() });
    store.setDcSetupConfig({ projectId: "die-1", dieId: "die-1", scope }, {
      mode: "customTestbench",
      excitations: [{ terminal: "VDD", kind: "reference" }],
      customReferenceTerminal: "GND",
      temperature: 60,
    });
    const markup = renderToStaticMarkup(
      <DcSetupWorkspace
        dieId="die-1"
        scope={scope}
        dutLabel="DUT: amp"
        dutName="amp"
        dutNetlist={dutNetlist}
        customNetlist={dutNetlist}
        selection={{}}
        customModels=""
        namedNets={new Map<number, string>([[1, "VDD"], [2, "GND"], [3, "OUT"]])}
        backend="wasm"
        onBackendChange={() => {}}
        onEditModels={() => {}}
        store={store}
        focusMode="dcSetup"
      />,
    );
    expect(markup).toContain("No sources generated yet.");
    expect(markup).toContain("60");
  });

  test("flags generic and missing model cards explicitly", () => {
    const dut = `.subckt amp VDD GND OUT
M1 OUT VDD GND GND nmos W=2u L=1u
.ends amp`;
    const { markup } = renderWorkspace({
      dutNetlist: dut,
      customNetlist: dut,
      selection: { nmos: "nmos-level1" },
    });
    expect(markup).toContain("Generic model cards are in use");
    expect(markup).toContain("generic");
    const missing = renderWorkspace({ dutNetlist: dut, customNetlist: dut, selection: {} });
    expect(missing.markup).toContain("Device models required");
    expect(missing.markup).toContain("nmos");
  });
});
