import type { Cell, CellType, DieAnnotations, MetalStack } from "shared";
import { DEFAULT_METAL_STACK } from "../../frontend/src/state/session";
import { collectGdsGeometry, type GdsExportOptions, type GdsGeometry } from "../../frontend/src/lib/export/gdsExport";
import { withGdsSources, type GdsLayerMap } from "../../frontend/src/lib/export/gdsLayerMap";

export const simple: DieAnnotations = {
  version: 2, rev: 0, grids: [], nets: [], cells: [], cellTypes: [], umPerPx: 0.1,
  analogLayers: {
    nwell: [{ id: "p", kind: "polygon", points: [{ x: 2, y: 1 }, { x: 11, y: 1 }, { x: 8, y: 7 }] }]
  }
};

const type: CellType = {
  id: "type", name: "logic/cell", cropRect: { x: 1200, y: 2200, width: 60, height: 40 },
  layers: {
    diffusion: [{
      id: "asymmetric", kind: "polygon",
      points: [{ x: 3, y: 5 }, { x: 21, y: 5 }, { x: 21, y: 9 }, { x: 7, y: 9 }, { x: 7, y: 16 }, { x: 3, y: 16 }]
    }],
    contact: [{ id: "contact", kind: "point", x: 5, y: 7, size: 2 }],
    wire_hitbox: [{ id: "nonphysical", kind: "rect", x: 0, y: 0, width: 60, height: 40 }]
  }
};
const cell: Cell = { id: "0", cellTypeId: type.id, x: 50, y: 100 };
export const hierarchy: DieAnnotations = {
  ...simple,
  cells: [
    cell,
    { ...cell, id: "90", x: 150, rotation: 90, bounds: { x: -12, y: -3, width: 100, height: 50 } },
    { ...cell, id: "180", x: 250, rotation: 180 },
    { ...cell, id: "270", x: 350, rotation: 270 },
    { ...cell, id: "mirror-h", x: 450, flippedH: true },
    { ...cell, id: "mirror-v", x: 550, flippedV: true, warp: { x: [{ src: 0, dst: 2 }, { src: 60, dst: 64 }] } },
    { ...cell, id: "both-rotated", x: 650, rotation: 90, flippedH: true, flippedV: true },
    { ...cell, id: "variant", x: 750, scale: 2 },
    { ...cell, id: "variant-mirror", x: 950, scale: 2, flippedH: true }
  ],
  cellTypes: [type, { ...type, id: "unused" }],
  nets: [
    { id: "east-west", name: "M1", nodes: [{ id: "n0", x: 400, y: 50 }, { id: "n1", x: 500, y: 50 }], edges: [{ id: "w0", from: "n0", to: "n1", layer: "metal1" }] },
    { id: "north-south", name: "M2", nodes: [
      { id: "n0", x: 450, y: 10 }, { id: "n1", x: 450, y: 90 },
      { id: "n2", x: 480, y: 30 }, { id: "n3", x: 480, y: 70 }
    ], edges: [
      { id: "w1", from: "n0", to: "n1", layer: "metal2" },
      { id: "w2", from: "n2", to: "n3", layer: "metal2" }
    ] }
  ],
  annotations: [{ id: "via1", class: "point_via", layer: "VIA12", geometry: { kind: "point", x: 480, y: 50 } }],
  pins: [{ id: "pin", x: 400, y: 50, name: "IN", pin: 1 }],
  rulers: [{ id: "r", x1: 0, y1: 0, x2: 100, y2: 0, lengthPx: 100, lengthUm: 10 }]
};

export function fixtureMap(geometry: GdsGeometry): GdsLayerMap {
  const targets = new Map([
    ["nwell", [4, 2]], ["diffusion", [11, 3]], ["contact", [12, 0]],
    ["metal1", [21, 8]], ["metal2", [22, 7]], ["via1", [30, 9]]
  ]);
  const draft = withGdsSources({ version: 1, name: "Acceptance fixture", layers: [] }, geometry.sources);
  return {
    ...draft,
    layers: draft.layers.map((row) => {
      const target = targets.get(row.source);
      if (!target) throw new Error(`Unexpected test source ${row.source}`);
      return {
        ...row, layer: target[0], datatype: target[1],
        ...(row.source === "nwell" ? { name: 'N & "well"', fill: "#123456", frame: "#654321" } : {}),
        visible: row.source !== "metal2"
      };
    })
  };
}

export function gdsFixture(annotations: DieAnnotations, stack: MetalStack = DEFAULT_METAL_STACK) {
  const geometry = collectGdsGeometry(annotations, stack);
  const options: GdsExportOptions = {
    map: fixtureMap(geometry), umPerPx: annotations.umPerPx ?? 0,
    dbuUm: 0.001, origin: { x: 0, y: 0 }, wireWidthUm: 0.6,
    viaRadiusUm: 0.2, cellScale: 1
  };
  return { geometry, options };
}
