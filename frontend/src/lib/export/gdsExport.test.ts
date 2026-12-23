import { expect, test } from "vitest";
import type { CellType, DieAnnotations } from "shared";
import { gdsFixture, hierarchy, simple } from "../../../../testdata/gdsii/fixtures";
import { approximateGdsCircle, buildGdsExport, collectGdsGeometry, serializeGdsExport } from "./gdsExport";
import { readGdsLayerMap, resolveGdsLayerMap, withGdsSources } from "./gdsLayerMap";
import { gdsReal8, writeGds, type GdsLibrary } from "./gdsWriter";
import { DEFAULT_METAL_STACK } from "../../state/session";

test("exports a polygon on its assigned layer with explicit units and Y up", () => {
  const { geometry, options } = gdsFixture(simple);
  const output = buildGdsExport(geometry, { ...options, origin: { x: 2, y: 1 } });
  expect(output.library.structures).toEqual([{
    name: "TOP",
    boundaries: [{ layer: 4, datatype: 2, points: [{ x: 0, y: 0 }, { x: 900, y: 0 }, { x: 600, y: -600 }] }],
    paths: [], texts: [], references: []
  }]);
  expect([...gdsReal8(0.001)]).toEqual([0x3e, 0x41, 0x89, 0x37, 0x4b, 0xc6, 0xa7, 0xf0]);
  const { gds, lyp } = serializeGdsExport(output, true);
  expect([...gds.slice(0, 6)]).toEqual([0, 6, 0, 2, 2, 88]);
  expect(lyp).toContain("4/2@1");
  expect(lyp).toContain("N &amp; &quot;well&quot;");
  expect(lyp).toContain("<frame-color>#654321</frame-color>");
});

test("keeps local geometry, all orientations, one structure per scale and direct TOP geometry", () => {
  const { geometry, options } = gdsFixture(hierarchy);
  const snapshot = JSON.stringify(hierarchy);
  const result = buildGdsExport(geometry, options);
  expect(JSON.stringify(hierarchy)).toBe(snapshot);
  expect(result.counts).toEqual({ structures: 3, references: 9, boundaries: 6, paths: 3, texts: 0 });
  const [top, standard, variant] = result.library.structures;
  expect([top.name, standard.name, variant.name]).toEqual(["TOP", "logic_cell", "logic_cell_V2"]);
  expect(standard.boundaries[0].points[0]).toEqual({ x: 300, y: -500 });
  expect(variant.boundaries[0].points[0]).toEqual({ x: 600, y: -1000 });
  expect(top.references?.map(({ x, y, angle, mirror }) => [x, y, angle, mirror])).toEqual([
    [5000, -10000, 0, false], [20000, -9000, 270, false],
    [31000, -14000, 180, false], [36000, -15000, 90, false],
    [51000, -10000, 180, true], [55000, -14000, 0, true],
    [66000, -15000, 90, false], [75000, -10000, 0, false], [107000, -10000, 180, true]
  ]);
  expect(top.paths?.every(({ width }) => width === 600)).toBe(true);
  expect(top.boundaries.filter((shape) => shape.layer === 30)).toHaveLength(1);
  const lyp = serializeGdsExport(result, true).lyp!;
  expect(lyp).toContain("<visible>false</visible>");
  expect(lyp).toContain("22/7@1");
});

test("rejects incomplete or invalid maps, requires shared-target acknowledgement, and excludes explicit rows", () => {
  const { geometry, options } = gdsFixture(hierarchy);
  const empty = withGdsSources({ version: 1, name: "New", layers: [] }, geometry.sources);
  expect(() => buildGdsExport(geometry, { ...options, map: empty })).toThrow(/assign layer\/datatype/);
  const rows = options.map.layers.map((row) => ({ ...row }));
  const [first, second] = rows;
  first.layer = 1.5;
  const map = { ...options.map, layers: rows };
  expect(() => readGdsLayerMap(JSON.stringify(map))).toThrow(/invalid/);
  expect(() => buildGdsExport(geometry, { ...options, map })).toThrow(/0 to 255/);
  first.layer = second.layer;
  first.datatype = second.datatype;
  expect(resolveGdsLayerMap(map, geometry.sources).conflicts).toHaveLength(1);
  expect(() => buildGdsExport(geometry, { ...options, map })).toThrow(/Confirm shared/);
  expect(buildGdsExport(geometry, { ...options, map, allowSharedLayers: true }).layers).toHaveLength(6);
  first.excluded = true;
  expect(buildGdsExport(geometry, { ...options, map }).layers).toHaveLength(5);
  expect(readGdsLayerMap(JSON.stringify(map))).toEqual(map);
});

test("missing calibration, physical size, reference or an overflowing coordinate fails explicitly", () => {
  const { geometry, options } = gdsFixture(hierarchy);
  expect(() => buildGdsExport(geometry, { ...options, umPerPx: 0 })).toThrow(/physical scale/);
  expect(() => buildGdsExport(geometry, { ...options, wireWidthUm: undefined })).toThrow(/physical width/);
  expect(() => buildGdsExport(geometry, { ...options, viaRadiusUm: undefined })).toThrow(/physical radius/);
  expect(() => buildGdsExport(geometry, { ...options, dbuUm: 1e-10 })).toThrow(/32-bit/);
  const missing = collectGdsGeometry({ ...hierarchy, cellTypes: [] }, DEFAULT_METAL_STACK);
  expect(() => buildGdsExport(missing, options)).toThrow(/Cell definition type is not available/);
});

test("adaptive circle approximation bounds sagitta and respects vertex limits", () => {
  const tiny = approximateGdsCircle(0, 0, 1);
  expect(tiny.segments).toBe(8);
  expect(tiny.capped).toBe(false);
  expect(tiny.points).toHaveLength(8);

  const small = approximateGdsCircle(0, 0, 10);
  expect(small.segments).toBeGreaterThanOrEqual(8);
  expect(small.segments).toBeLessThan(16);
  expect(small.points).toHaveLength(small.segments);

  const large = approximateGdsCircle(100, -50, 1000);
  expect(large.segments).toBeGreaterThan(16);
  expect(large.capped).toBe(false);
  const tolerance = Math.max(0.5, 0.001 * 1000);
  const sagittaBound = 1000 * (1 - Math.cos(Math.PI / large.segments));
  expect(sagittaBound).toBeLessThanOrEqual(tolerance + 1e-9);
  for (const p of large.points) {
    expect(Number.isInteger(p.x)).toBe(true);
    expect(Number.isInteger(p.y)).toBe(true);
  }

  const capped = approximateGdsCircle(0, 0, 1000, 16);
  expect(capped.segments).toBe(16);
  expect(capped.capped).toBe(true);
  expect(capped.points).toHaveLength(16);

  expect(() => approximateGdsCircle(0, 0, 0)).toThrow(/Invalid/);
  expect(() => approximateGdsCircle(NaN, 0, 1)).toThrow(/Invalid/);
});

test("explicit LayerCircle uses adaptive approximation while via circles stay unchanged", () => {
  const annotations = {
    ...simple,
    analogLayers: {
      metal1: [{ id: "c", kind: "circle" as const, x: 20, y: 10, radius: 15 }]
    }
  };
  const withVia = {
    ...annotations,
    annotations: [{
      id: "via1", class: "point_via" as const, layer: "VIA12",
      geometry: { kind: "point" as const, x: 20, y: 10 }
    }]
  };
  const { geometry, options } = gdsFixture(withVia);
  const output = buildGdsExport(geometry, { ...options, viaRadiusUm: 0.2 });
  const circleRing = output.library.structures[0].boundaries.find((b) => b.layer === 21)!;
  const viaRing = output.library.structures[0].boundaries.find((b) => b.layer === 30)!;
  expect(circleRing.points.length).toBeGreaterThan(16);
  expect(viaRing.points.length).toBe(16);
  const minX = Math.min(...circleRing.points.map((p) => p.x));
  const maxX = Math.max(...circleRing.points.map((p) => p.x));
  // Radius 15 px = 1500 DBU at 0.1 um/px and 0.001 um DBU.
  expect(Math.abs(minX - 500)).toBeLessThanOrEqual(1);
  expect(Math.abs(maxX - 3500)).toBeLessThanOrEqual(1);
});

test("writer accepts nested SREF and rejects cycles and dangling names", () => {
  const ref = (structure: string) => ({ structure, x: 0, y: 0, angle: 90, mirror: false });
  const lib: GdsLibrary = {
    name: "NESTED", dbuUm: 0.001,
    structures: [
      { name: "TOP", boundaries: [], references: [ref("MID")] },
      { name: "MID", boundaries: [], references: [ref("LEAF")] },
      { name: "LEAF", boundaries: [] }
    ]
  };
  expect(writeGds(lib).byteLength).toBeGreaterThan(100);
  lib.structures[2].references = [ref("TOP")];
  expect(() => writeGds(lib)).toThrow(/Cyclic/);
  lib.structures[2].references = [ref("UNKNOWN")];
  expect(() => writeGds(lib)).toThrow(/Missing/);
});

interface GdsRecord {
  tag: number;
  dt: number;
  payload: Uint8Array;
}

function gdsRecords(gds: Uint8Array): GdsRecord[] {
  const view = new DataView(gds.buffer, gds.byteOffset, gds.byteLength);
  const out: GdsRecord[] = [];
  for (let offset = 0; offset < gds.byteLength;) {
    const length = view.getUint16(offset);
    out.push({
      tag: gds[offset + 2],
      dt: gds[offset + 3],
      payload: gds.slice(offset + 4, offset + length)
    });
    offset += length;
  }
  return out;
}

function int16(payload: Uint8Array): number {
  return new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getInt16(0);
}

test("writer emits native GDSII TEXT records with explicit transforms in element order", () => {
  const textA = {
    layer: 5, datatype: 7, x: 1000, y: -2000, text: "HELLO", height: 25,
    angle: 90, mirror: false, font: 2 as const, align: "center" as const, valign: "middle" as const
  };
  const textB = {
    layer: 6, datatype: 1, x: -5, y: 6, text: "M", height: 10,
    angle: 180, mirror: true, font: 3 as const, align: "right" as const, valign: "bottom" as const
  };
  const lib: GdsLibrary = {
    name: "TEXTLIB", dbuUm: 0.001,
    structures: [
      { name: "TOP", boundaries: [], references: [{ structure: "LEAF", x: 0, y: 0, angle: 0, mirror: false }] },
      {
        name: "LEAF",
        boundaries: [{ layer: 1, datatype: 0, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }] }],
        paths: [{ layer: 2, datatype: 0, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], width: 2, endStyle: 0 }],
        texts: [textA, textB],
        references: [{ structure: "LEAF2", x: 0, y: 0, angle: 0, mirror: false }]
      },
      { name: "LEAF2", boundaries: [] }
    ]
  };
  const records = gdsRecords(writeGds(lib));
  const strName = records.findIndex((r) => r.tag === 0x06 && new TextDecoder().decode(r.payload) === "LEAF");
  const body = records.slice(strName + 1);
  const tags: number[] = [];
  for (const r of body) {
    if ([0x08, 0x09, 0x0c, 0x0a].includes(r.tag)) tags.push(r.tag);
    if (r.tag === 0x07) break;
  }
  expect(tags).toEqual([0x08, 0x09, 0x0c, 0x0c, 0x0a]);

  const first = body.slice(body.findIndex((r) => r.tag === 0x0c));
  const firstEnd = first.findIndex((r) => r.tag === 0x11);
  const t1 = first.slice(0, firstEnd);
  // Slice stops before ENDEL so indices line up with the record fields.
  expect(t1.map((r) => r.tag)).toEqual([
    0x0c, 0x0d, 0x16, 0x17, 0x1a, 0x1b, 0x1c, 0x10, 0x19
  ]);
  expect(t1[0].payload).toHaveLength(0);
  expect(int16(t1[1].payload)).toBe(5);
  expect(int16(t1[2].payload)).toBe(7);
  // Presentation: font 2 (<<4), middle vertical 1 (<<2), center horizontal 1.
  expect([...t1[3].payload]).toEqual([0, (2 << 4) | (1 << 2) | 1]);
  expect([...t1[4].payload]).toEqual([0, 0]);
  expect([...t1[5].payload]).toEqual([...gdsReal8(25)]);
  expect([...t1[6].payload]).toEqual([...gdsReal8(90)]);
  const xy = new DataView(t1[7].payload.buffer, t1[7].payload.byteOffset, 8);
  expect([xy.getInt32(0), xy.getInt32(4)]).toEqual([1000, -2000]);
  // GDSII pads odd-length ASCII records with a NUL byte.
  expect(new TextDecoder().decode(t1[8].payload).replace(/\0+$/, "")).toBe("HELLO");

  const second = first.slice(firstEnd + 1);
  const t2 = second.slice(0, second.findIndex((r) => r.tag === 0x11) + 1);
  expect(t2.map((r) => r.tag)).toEqual([
    0x0c, 0x0d, 0x16, 0x17, 0x1a, 0x1b, 0x1c, 0x10, 0x19, 0x11
  ]);
  expect([...t2[3].payload]).toEqual([0, (3 << 4) | (2 << 2) | 2]);
  expect([...t2[4].payload]).toEqual([0x80, 0]);
  expect([...t2[5].payload]).toEqual([...gdsReal8(10)]);
  expect([...t2[6].payload]).toEqual([...gdsReal8(180)]);
  expect(int16(t2[1].payload)).toBe(6);
  expect(int16(t2[2].payload)).toBe(1);

  // No ANGLE/MAG/STRANS omitted on the SREF either? SREF is outside the
  // text element and still follows the unchanged conditional transform path.
  expect(body.some((r) => r.tag === 0x0a)).toBe(true);
});

test("writer rejects malformed GDSII text records", () => {
  const base = {
    layer: 1, datatype: 0, x: 0, y: 0, text: "OK", height: 10,
    angle: 0, mirror: false, font: 0 as const, align: "left" as const, valign: "bottom" as const
  };
  const write = (over: Record<string, unknown>) => writeGds({
    name: "T", dbuUm: 0.001,
    structures: [{ name: "TOP", boundaries: [], texts: [{ ...base, ...over } as never] }]
  });
  expect(() => write({ text: "" })).toThrow(/1\.\.512/);
  expect(() => write({ text: "x".repeat(513) })).toThrow(/1\.\.512/);
  expect(() => write({ text: "µ" })).toThrow(/printable ASCII/);
  expect(() => write({ text: "a\nb" })).toThrow(/printable ASCII/);
  expect(() => write({ height: 0 })).toThrow(/greater than 0/);
  expect(() => write({ height: NaN })).toThrow(/greater than 0/);
  expect(() => write({ angle: Infinity })).toThrow(/finite/);
  expect(() => write({ font: 4 })).toThrow(/font/);
  expect(() => write({ align: "justify" })).toThrow(/horizontal alignment/);
  expect(() => write({ valign: "baseline" })).toThrow(/vertical alignment/);
  expect(() => write({ mirror: "no" })).toThrow(/boolean/);
  expect(() => write({ layer: 256 })).toThrow(/layer\/datatype/);
  expect(() => write({ datatype: -1 })).toThrow(/layer\/datatype/);
  expect(() => write({ x: 2 ** 40 })).toThrow(/coordinate out of range/);
});

const textAnnotations: DieAnnotations = {
  ...simple,
  umPerPx: 0.1,
  analogLayers: undefined,
  nets: [],
  cells: [
    { id: "c1", cellTypeId: "rich", x: 10, y: 20 },
    { id: "c2", cellTypeId: "rich", x: 200, y: 20, scale: 2 },
    { id: "c3", cellTypeId: "rich", x: 400, y: 20, rotation: 90, flippedH: true },
    { id: "c4", cellTypeId: "txtonly", x: 500, y: 20 }
  ],
  cellTypes: [
    {
      id: "rich", name: "rich", cropRect: { x: 0, y: 0, width: 100, height: 80 },
      layers: { metal1: [{ id: "circ", kind: "circle", x: 20, y: 10, radius: 5 }] },
      texts: {
        metal1: [
          {
            id: "t1", x: 5, y: 7, text: "VDD", heightUm: 10, angle: 0,
            mirror: false, font: 1, align: "center", valign: "top"
          },
          {
            id: "t2", x: -3, y: -4, text: "ROT", heightUm: 2.5, angle: 270,
            mirror: true, font: 3, align: "right", valign: "middle"
          }
        ],
        metal2: [{ id: "t3", x: 9, y: 11, text: "M2", heightUm: 4, angle: 90 }]
      }
    },
    {
      id: "txtonly", name: "txtonly", cropRect: { x: 0, y: 0, width: 40, height: 20 },
      texts: {
        metal2: [{ id: "t4", x: 4, y: 6, text: "ONLY", heightUm: 5, angle: 180, align: "center", valign: "bottom" }]
      }
    },
    { id: "unused", name: "unused", cropRect: { x: 0, y: 0, width: 1, height: 1 }, texts: { metal1: [] } }
  ]
};

test("exports native texts with scale-once structure transforms and text-only cells", () => {
  const snapshot = JSON.stringify(textAnnotations);
  const { geometry, options } = gdsFixture(textAnnotations);
  const result = buildGdsExport(geometry, options);
  expect(JSON.stringify(textAnnotations)).toBe(snapshot);
  expect(result.counts).toEqual({
    structures: 4, references: 4, boundaries: 2, paths: 0, texts: 7
  });
  const [top, rich, rich2, only] = result.library.structures;
  expect([top.name, rich.name, rich2.name, only.name]).toEqual(["TOP", "rich", "rich_V2", "txtonly"]);
  expect(only.boundaries).toEqual([]);
  expect(only.texts).toHaveLength(1);

  // TOP: pixel (5,7) at 0.1 µm/px, 0.001 µm DBU -> (500,-700); Y-up flip.
  expect(rich.texts?.[0]).toEqual({
    layer: 21, datatype: 8, x: 500, y: -700, text: "VDD", height: 10,
    angle: 0, mirror: false, font: 1, align: "center", valign: "top"
  });
  expect(rich.texts?.[1]).toMatchObject({
    layer: 21, datatype: 8, x: -300, y: 400, height: 2.5,
    angle: 270, mirror: true, font: 3, align: "right", valign: "middle"
  });
  expect(rich.texts?.[2]).toEqual({
    layer: 22, datatype: 7, x: 900, y: -1100, text: "M2", height: 4,
    angle: 90, mirror: false, font: 0, align: "left", valign: "bottom"
  });
  // Scale 2 structure carries geometry and height exactly once (SREF mag 1).
  expect(rich2.texts?.[0]).toMatchObject({ layer: 21, datatype: 8, x: 1000, y: -1400, height: 20 });
  expect(rich2.texts?.[1]).toMatchObject({ x: -600, y: 800, height: 5, angle: 270, mirror: true });
  expect(rich2.boundaries[0].points[0]).toEqual({ x: 5000, y: -2000 });
  expect(only.texts?.[0]).toEqual({
    layer: 22, datatype: 7, x: 400, y: -600, text: "ONLY", height: 5,
    angle: 180, mirror: false, font: 0, align: "center", valign: "bottom"
  });
  // Instances carry rotation/mirror in SREF only; text stays canonical.
  expect(top.references?.[2]).toMatchObject({ angle: 90, mirror: true });
  expect(top.references?.[1]).toMatchObject({ angle: 0, mirror: false });
  expect(top.references?.every((ref) => ref.magnification === undefined)).toBe(true);

  const records = gdsRecords(serializeGdsExport(result, false).gds);
  expect(records.filter((r) => r.tag === 0x0c)).toHaveLength(7);
  // Every text record writes explicit STRANS, MAG and ANGLE.
  for (let i = 0; i < records.length; i++) {
    if (records[i].tag !== 0x0c) continue;
    const tags = records.slice(i, i + 12).map((r) => r.tag);
    expect(tags.slice(0, 10)).toEqual([0x0c, 0x0d, 0x16, 0x17, 0x1a, 0x1b, 0x1c, 0x10, 0x19, 0x11]);
  }
  // Circle boundary and texts coexist in the same structure element list.
  const richStart = records.findIndex((r) => r.tag === 0x06 && new TextDecoder().decode(r.payload) === "rich");
  const richEnd = records.findIndex((r, i) => i > richStart && r.tag === 0x07);
  const richTags = records.slice(richStart, richEnd).map((r) => r.tag);
  const firstBoundary = richTags.indexOf(0x08);
  const firstText = richTags.indexOf(0x0c);
  expect(firstBoundary).toBeGreaterThan(-1);
  expect(firstText).toBeGreaterThan(firstBoundary);
});

test("text collection skips markers and fails closed on invalid or duplicate records", () => {
  const text = (over: Record<string, unknown> = {}) => ({
    id: "t1", x: 1, y: 2, text: "OK", heightUm: 10, angle: 0, ...over
  });
  const make = (texts: Record<string, unknown>, layers?: CellType["layers"]): DieAnnotations => ({
    ...simple,
    analogLayers: undefined,
    cells: [{ id: "c", cellTypeId: "t", x: 0, y: 0 }],
    cellTypes: [{
      id: "t", name: "t", cropRect: { x: 0, y: 0, width: 10, height: 10 },
      ...(layers ? { layers } : {}),
      texts: texts as CellType["texts"]
    }]
  });

  const invalid = collectGdsGeometry(make({
    metal1: [text({ id: "a", text: "" })],
    metal2: [text({ id: "b", heightUm: 0 })]
  }), DEFAULT_METAL_STACK);
  expect(invalid.errors).toHaveLength(2);
  expect(() => buildGdsExport(
    collectGdsGeometry(make({ metal1: [text({ text: "µ" })] }), DEFAULT_METAL_STACK),
    gdsFixture(make({ metal1: [text({ text: "µ" })] })).options
  )).toThrow(/printable ASCII/);

  const duplicate = collectGdsGeometry(make({
    metal1: [text({ id: "dup" })],
    metal2: [text({ id: "dup" })]
  }), DEFAULT_METAL_STACK);
  expect(duplicate.errors.some((e) => /Duplicate cell text id dup/.test(e))).toBe(true);
  expect(() => buildGdsExport(duplicate, gdsFixture(make({ metal1: [text()] })).options))
    .toThrow(/Duplicate cell text id dup/);

  const nonArray = collectGdsGeometry(make({ metal1: "nope" as never }), DEFAULT_METAL_STACK);
  expect(nonArray.errors.some((e) => /must be a list/.test(e))).toBe(true);

  const marked = collectGdsGeometry(make(
    { wire_hitbox: [text({ id: "m1" })], metal1: [text({ id: "ok" })] },
    { metal1: [{ id: "r", kind: "rect", x: 0, y: 0, width: 2, height: 2 }] }
  ), DEFAULT_METAL_STACK);
  expect(marked.errors).toEqual([]);
  expect(marked.sources.map((s) => s.id)).toEqual(["metal1"]);
  expect(marked.warnings.some((w) => /marker.*shapes or texts/.test(w))).toBe(true);

  const textOnly = collectGdsGeometry(make({ metal1: [text()] }), DEFAULT_METAL_STACK);
  expect(textOnly.errors).toEqual([]);
  expect(textOnly.sources).toEqual([expect.objectContaining({ id: "metal1", count: 1 })]);
  const fixture = gdsFixture(make({ metal1: [text()] }));
  const output = buildGdsExport(fixture.geometry, fixture.options);
  expect(output.counts.texts).toBe(1);
  expect(output.counts.boundaries + output.counts.paths).toBe(0);

  // Excluding the only text layer leaves nothing to export.
  const excluded = {
    ...fixture.options,
    map: {
      ...fixture.options.map,
      layers: fixture.options.map.layers.map((row) => ({ ...row, excluded: true }))
    }
  };
  expect(() => buildGdsExport(fixture.geometry, excluded)).toThrow(/No mapped physical geometry/);
});
