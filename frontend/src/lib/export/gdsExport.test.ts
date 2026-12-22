import { expect, test } from "vitest";
import { gdsFixture, hierarchy, simple } from "../../../../testdata/gdsii/fixtures";
import { buildGdsExport, collectGdsGeometry, serializeGdsExport } from "./gdsExport";
import { readGdsLayerMap, resolveGdsLayerMap, withGdsSources } from "./gdsLayerMap";
import { gdsReal8, writeGds, type GdsLibrary } from "./gdsWriter";
import { DEFAULT_METAL_STACK } from "../../state/session";

test("exports a polygon on its assigned layer with explicit units and Y up", () => {
  const { geometry, options } = gdsFixture(simple);
  const output = buildGdsExport(geometry, { ...options, origin: { x: 2, y: 1 } });
  expect(output.library.structures).toEqual([{
    name: "TOP",
    boundaries: [{ layer: 4, datatype: 2, points: [{ x: 0, y: 0 }, { x: 900, y: 0 }, { x: 600, y: -600 }] }],
    paths: [], references: []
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
  expect(result.counts).toEqual({ structures: 3, references: 9, boundaries: 6, paths: 3 });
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
