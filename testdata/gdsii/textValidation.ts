import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CellTexts, CellType, DieAnnotations, LayerText } from "shared";
import { gdsFixture } from "./fixtures";
import { buildGdsExport, serializeGdsExport } from "../../frontend/src/lib/export/gdsExport";
import { writeGds, type GdsLibrary } from "../../frontend/src/lib/export/gdsWriter";

const round = (v: number) => Math.round(v * 1000) / 1000;

const ALIGNS = ["left", "center", "right"] as const;
const VALIGNS = ["top", "middle", "bottom"] as const;
const ANGLES = [0, 90, 180, 270] as const;

const text = (
  id: string,
  x: number,
  y: number,
  string: string,
  over: Partial<LayerText> = {}
): LayerText => ({
  id, x, y, text: string, heightUm: 2.5, angle: 0,
  mirror: false, font: 0, align: "left", valign: "bottom", ...over
});

const alignTexts: LayerText[] = [];
for (const [row, valign] of VALIGNS.entries()) {
  for (const [col, align] of ALIGNS.entries()) {
    const label = `${align[0].toUpperCase()}-${valign[0].toUpperCase()}`;
    alignTexts.push(text(
      `align-${row}-${col}`,
      15 + col * 40,
      15 + row * 25,
      label,
      { align, valign }
    ));
  }
}

const styleTexts: LayerText[] = [];
let style = 0;
for (const angle of ANGLES) {
  for (const mirror of [false, true]) {
    const font = style % 4;
    styleTexts.push(text(
      `style-${style}`,
      15 + style * 23,
      25 + (style % 2) * 35,
      `S${style}F${font}A${angle}${mirror ? "M" : "N"}`,
      {
        angle, mirror, font: font as LayerText["font"],
        heightUm: round((style + 1) * 2.5)
      }
    ));
    style++;
  }
}

const cellTypes: CellType[] = [
  {
    id: "align", name: "align",
    cropRect: { x: 0, y: 0, width: 130, height: 90 },
    texts: { metal1: alignTexts }
  },
  {
    id: "styles", name: "styles",
    cropRect: { x: 0, y: 0, width: 200, height: 100 },
    texts: { metal1: styleTexts }
  },
  {
    id: "mixed", name: "mixed",
    cropRect: { x: 0, y: 0, width: 40, height: 30 },
    layers: {
      metal1: [{ id: "circle", kind: "circle", x: 20, y: 15, radius: 5 }]
    },
    texts: {
      metal1: [text("mix-1", 6, 4, "MIX1", { heightUm: 3 })],
      metal2: [text("mix-2", 30, 25, "MIX2", {
        heightUm: 4, angle: 90, mirror: true, font: 2, align: "center", valign: "middle"
      })]
    } satisfies CellTexts
  },
  {
    id: "textonly", name: "textonly",
    cropRect: { x: 0, y: 0, width: 60, height: 35 },
    texts: {
      metal1: [text("only-1", 5, 5, "ONLY1", { heightUm: 2 })],
      metal2: [text("only-2", 20, 18, "ONLY2", {
        heightUm: 8, angle: 180, mirror: true, font: 1, align: "right", valign: "top"
      })]
    }
  }
];

const annotations: DieAnnotations = {
  version: 2, rev: 0, grids: [], nets: [],
  umPerPx: 0.1,
  cells: [
    { id: "a1", cellTypeId: "align", x: 20, y: 20 },
    { id: "a2", cellTypeId: "align", x: 180, y: 20 },
    { id: "s1", cellTypeId: "styles", x: 340, y: 20 },
    { id: "m1", cellTypeId: "mixed", x: 20, y: 160 },
    { id: "a-scale", cellTypeId: "align", x: 180, y: 160, scale: 2 },
    { id: "a-r90", cellTypeId: "align", x: 420, y: 160, rotation: 90 },
    { id: "a-r180", cellTypeId: "align", x: 520, y: 160, rotation: 180 },
    { id: "a-r270", cellTypeId: "align", x: 620, y: 160, rotation: 270 },
    { id: "m-fh", cellTypeId: "mixed", x: 720, y: 160, flippedH: true },
    { id: "m-fv", cellTypeId: "mixed", x: 820, y: 160, flippedV: true },
    { id: "m-r90-fh", cellTypeId: "mixed", x: 920, y: 160, rotation: 90, flippedH: true },
    { id: "m-r180", cellTypeId: "mixed", x: 1020, y: 160, rotation: 180 },
    { id: "t1", cellTypeId: "textonly", x: 20, y: 300 },
    { id: "t-scale", cellTypeId: "textonly", x: 180, y: 300, scale: 2 }
  ],
  cellTypes
};

const rawLibrary: GdsLibrary = {
  name: "TEXTBIN", dbuUm: 0.001,
  structures: [
    {
      name: "RAW",
      boundaries: [{
        layer: 1, datatype: 0,
        points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 100 }]
      }],
      paths: [{
        layer: 2, datatype: 0,
        points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], width: 10, endStyle: 0
      }],
      texts: [
        {
          layer: 5, datatype: 7, x: 1000, y: -2000, text: "BIN1",
          height: 7.5, angle: 0, mirror: false, font: 0, align: "left", valign: "top"
        },
        {
          layer: 6, datatype: 3, x: -300, y: 400, text: "BIN2",
          height: 12.25, angle: 270, mirror: true, font: 3, align: "right", valign: "middle"
        }
      ],
      references: [{ structure: "LEAF", x: 500, y: 600, angle: 90, mirror: true }]
    },
    { name: "LEAF", boundaries: [] }
  ]
};

async function main() {
  const directory = process.argv[2];
  if (!directory) throw new Error("Specify an output directory");
  await mkdir(directory, { recursive: true });
  const { geometry, options } = gdsFixture(annotations);
  const result = buildGdsExport(geometry, options);
  const { gds, lyp } = serializeGdsExport(result, true);
  await writeFile(path.join(directory, "text-validation.gds"), gds);
  await writeFile(path.join(directory, "text-validation.lyp"), lyp!);
  await writeFile(path.join(directory, "text-records.gds"), writeGds(rawLibrary));
  await writeFile(path.join(directory, "manifest.json"), JSON.stringify({
    counts: result.counts,
    library: result.library,
    rawLibrary
  }, null, 2));
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
