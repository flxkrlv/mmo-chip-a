import { expect, test } from "vitest";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import type { CellTexts, CellType, DieAnnotations, LayerText } from "shared";
import { collectDieWideAnalogDevices } from "../api/dieWideAnalog";
import { loadClipperWithBinary } from "./extraction/clipper";
import { extractCell } from "./extraction/cell";
import { inferDieNetlist } from "./extraction/netlist";
import { runErc } from "./erc/rules";

const text = (id: string, over: Partial<LayerText> = {}): LayerText => ({
  id, x: 5, y: 6, text: "LABEL", heightUm: 3, angle: 0,
  mirror: false, font: 0, align: "left", valign: "bottom", ...over
});

const mos: CellType = {
  id: "mos", name: "MOS", cropRect: { x: 0, y: 0, width: 40, height: 24 },
  layers: {
    pwell: [{ id: "well", kind: "rect", x: 0, y: 0, width: 40, height: 24 }],
    diffusion: [{ id: "diff", kind: "rect", x: 0, y: 4, width: 40, height: 16, forcedType: "n" }],
    polysilicon: [{ id: "poly", kind: "rect", x: 18, y: 0, width: 4, height: 24 }],
    contact: [
      { id: "a", kind: "rect", x: 4, y: 10, width: 2, height: 2 },
      { id: "b", kind: "rect", x: 34, y: 10, width: 2, height: 2 }
    ]
  }
};

const texts: CellTexts = {
  metal1: [
    text("t1"),
    text("t2", { x: 20, y: 10, text: "GATE", heightUm: 2, angle: 90, mirror: true, font: 2, align: "center", valign: "middle" })
  ],
  metal2: [text("t3", { x: 30, y: 30, text: "VDD", heightUm: 4, angle: 180, font: 1, align: "right", valign: "top" })]
};

const annotations = (withTexts: boolean): DieAnnotations => ({
  version: 2, rev: 0, grids: [], nets: [],
  cellTypes: [{ ...mos, ...(withTexts ? { texts } : {}) }],
  cells: [{ id: "m", cellTypeId: "mos", x: 10, y: 10 }]
});

test("texts do not change extraction, netlist, ERC or N2N input", async () => {
  const require = createRequire(import.meta.url);
  await loadClipperWithBinary(await readFile(require.resolve("clipper2-wasm/dist/es/clipper2z.wasm")));

  const plain = annotations(false);
  const labelled = annotations(true);

  // Extraction sees only CellType.layers, so the same cell type with or
  // without texts yields byte-for-byte identical devices and warnings.
  expect(extractCell(labelled.cellTypes[0]!)).toEqual(extractCell(plain.cellTypes[0]!));

  const plainAnalog = collectDieWideAnalogDevices(plain, 0.1);
  const textAnalog = collectDieWideAnalogDevices(labelled, 0.1);
  expect(textAnalog.devices).toEqual(plainAnalog.devices);
  expect(textAnalog.devices).toHaveLength(1);
  expect(textAnalog.warnings).toEqual(plainAnalog.warnings);
  expect(textAnalog.ercFindings).toEqual(plainAnalog.ercFindings);

  const extractions = new Map([["mos", extractCell(labelled.cellTypes[0]!)]]);
  expect(inferDieNetlist(labelled, extractions, "top"))
    .toEqual(inferDieNetlist(plain, extractions, "top"));

  // ERC inputs come from the same extracted devices; N2N compares exported
  // netlist text, which is derived from those devices. Identical electrical
  // inputs above therefore produce identical ERC and N2N results.
  const reverseIds = (map: Map<string, number>) =>
    new Map<number, string>([...map].map(([uuid, id]) => [id, uuid]));
  const ercInput = {
    annotations: labelled,
    devices: textAnalog.devices,
    netNames: textAnalog.namedNets,
    netIds: reverseIds(textAnalog.netIdMap),
    metalStack: null,
    extracted: textAnalog.ercFindings
  };
  const plainErcInput = {
    ...ercInput,
    annotations: plain,
    devices: plainAnalog.devices,
    netIds: reverseIds(plainAnalog.netIdMap)
  };
  expect(runErc(ercInput, {})).toEqual(runErc(plainErcInput, {}));
});

test("a text-only cell extracts to zero devices and zero shapes", async () => {
  const require = createRequire(import.meta.url);
  await loadClipperWithBinary(await readFile(require.resolve("clipper2-wasm/dist/es/clipper2z.wasm")));
  const onlyText: CellType = {
    id: "only", name: "ONLY", cropRect: { x: 0, y: 0, width: 60, height: 30 },
    texts
  };
  const ann: DieAnnotations = {
    version: 2, rev: 0, grids: [], nets: [],
    cellTypes: [onlyText], cells: [{ id: "c", cellTypeId: "only", x: 0, y: 0 }]
  };
  const extraction = extractCell(onlyText);
  expect(extraction.kind === "inferred" ? extraction.shapes.length : 0).toBe(0);
  const analog = collectDieWideAnalogDevices(ann, 0.1);
  expect(analog.devices).toEqual([]);
  const netlist = inferDieNetlist(ann, new Map([["only", extraction]]), "top");
  // The instance still exists as a hierarchy node, but carries no ports or
  // electrical connections; a text record cannot create either.
  expect(netlist.cellInstances).toHaveLength(1);
  expect(netlist.cellInstances[0]?.portToWire.size).toBe(0);
  expect(netlist.warnings).toEqual([]);
});
