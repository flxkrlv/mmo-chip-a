import { expect, test } from "vitest";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import type { AnalogDevice, DieAnnotations } from "shared";
import { ERC_RULES, runErc, type ErcInputs } from "./rules";
import { collectDieWideAnalogDevices } from "../../api/dieWideAnalog";
import { loadClipperWithBinary } from "../extraction/clipper";

const annotations: DieAnnotations = {
  version: 2, rev: 0, cells: [], cellTypes: [], grids: [],
  nets: [
    { id: "n1", name: "Signal A", nodes: [{ id: "a1", x: 0, y: 0 }, { id: "a2", x: 8, y: 0 }], edges: [{ id: "a", from: "a1", to: "a2", layer: "metal1" }] },
    { id: "n2", name: "Signal B", nodes: [{ id: "b1", x: 4, y: -2 }, { id: "b2", x: 4, y: 2 }], edges: [{ id: "b", from: "b1", to: "b2", layer: "metal1" }] }
  ],
  pins: [{ id: "pin", x: 0, y: 0, pin: 1, name: "OUT" }],
  annotations: [{ id: "via", class: "point_via", geometry: { kind: "point", x: 3, y: 0 } }]
};
const input: ErcInputs = {
  annotations, devices: [], netNames: new Map(), netIds: new Map(),
  metalStack: null, extracted: []
};

test("geometry and I/O checks run on an annotation-only project, with navigable locations", () => {
  const findings = runErc(input, {});
  expect(findings.map(({ ruleId }) => ruleId)).toEqual([
    "physical.near-wire-endpoints", "physical.dangling-via",
    "connectivity.pin-name-mismatch", "physical.same-layer-wire-crossing"
  ]);
  expect(findings.at(-1)?.target).toEqual({ kind: "point", x: 4, y: 0 });
  expect(runErc({ ...input, metalStack: { metals: [], vias: [], defaultMetalId: "", defaultViaId: "" } }, {})
    .map(({ ruleId }) => ruleId)).not.toContain("physical.dangling-via");
});

test("each check can be disabled or given a new severity without affecting other checks", () => {
  const device = {
    id: "M", instanceName: "M1", _cellId: "cell",
    terminals: [{ name: "D", netId: 100 }, { name: "S", netId: 100 }, { name: "G", netId: 2001 }]
  } as unknown as AnalogDevice;
  const fixture = {
    ...input, devices: [device], netNames: new Map([[100, "Signal A"]]), netIds: new Map([[100, "n1"]]),
    extracted: ERC_RULES.filter((rule) => !rule.check).map((rule) => ({ ruleId: rule.id, label: "M1", detail: rule.title }))
  };
  const standard = runErc(fixture, {});
  expect(standard).toHaveLength(ERC_RULES.length);
  expect(standard[0].target).toEqual({ kind: "cell", id: "cell" });
  expect(standard[1].target).toEqual({ kind: "net", id: "n1" });
  for (const { id } of ERC_RULES) {
    expect(runErc(fixture, { [id]: { enabled: false } })).toEqual(standard.filter((finding) => finding.ruleId !== id));
    const changed = runErc(fixture, { [id]: { severity: "info" } });
    expect(changed.find((finding) => finding.ruleId === id)?.severity).toBe("info");
  }
  expect(runErc(fixture, { "physical.near-wire-endpoints": { thresholdPx: 1 } })
    .some((finding) => finding.ruleId === "physical.near-wire-endpoints")).toBe(false);
  expect(runErc(fixture, { "physical.near-wire-endpoints": { thresholdPx: -1 } })).toEqual(standard);
});

test("the extraction records stable IDs but preserves SPICE warning messages and bulk connectivity", async () => {
  const require = createRequire(import.meta.url);
  await loadClipperWithBinary(await readFile(require.resolve("clipper2-wasm/dist/es/clipper2z.wasm")));
  const result = collectDieWideAnalogDevices({
    version: 2, rev: 0, grids: [], nets: [],
    cellTypes: [{
      id: "t", name: "MOS", cropRect: { x: 0, y: 0, width: 40, height: 24 },
      layers: {
        pwell: [{ id: "well", kind: "rect", x: 0, y: 0, width: 40, height: 24 }],
        diffusion: [{ id: "diff", kind: "rect", x: 0, y: 4, width: 40, height: 16, forcedType: "n" }],
        polysilicon: [{ id: "poly", kind: "rect", x: 18, y: 0, width: 4, height: 24 }],
        contact: [
          { id: "a", kind: "rect", x: 4, y: 10, width: 2, height: 2 },
          { id: "b", kind: "rect", x: 34, y: 10, width: 2, height: 2 }
        ]
      }
    }],
    cells: [{ id: "m", cellTypeId: "t", x: 10, y: 10 }]
  });
  expect(result.devices).toHaveLength(1);
  expect(result.warnings.some((warning) => /^\[INFO\] .+ gate is floating/.test(warning))).toBe(true);
  const gate = result.ercFindings.find((finding) => finding.ruleId === "analog.mos-floating-gate");
  expect(gate?.target).toEqual({ kind: "cell", id: "m" });
  const bulk = result.ercFindings.find((finding) => finding.ruleId === "analog.mos-auto-bulk");
  expect(bulk?.target).toEqual({ kind: "cell", id: "m" });
  expect(result.devices[0].terminals.find(({ name }) => name === "B")?.netId).toBeLessThan(2000);
});
