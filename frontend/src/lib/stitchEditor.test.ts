import { describe, expect, it } from "vitest";
import { identityTransform, stitchOutput, type WorkspaceSource } from "shared/imageWorkspace";
import { gridItems, newStitchConfig, stitchHit } from "./stitchEditor";

function source(name: string): WorkspaceSource & { width: number; height: number } {
  return { id: name, name, scope: "project", assetId: name, sha256: name, width: 4096, height: 3536 };
}

describe("Photo Stitch editor", () => {
  const config = { ...newStitchConfig(), overlapX: 25, overlapY: 0 };
  it("uses original filenames even when the asset was renamed and the list is shuffled", () => {
    const sources = ["23", "11", "14", "12", "21", "22", "24", "13"].map(id =>
      ({ ...source(id), originalFilename: `${id}.TIF`, name: "Tile" }));
    const grid = gridItems(sources, config, true);
    if (!grid.ok) throw Error(grid.error);
    expect(grid.items[0].transform).toMatchObject({ dx: 6144, dy: 3536 });
    expect(grid.items[1].transform).toMatchObject({ dx: 0, dy: 0 });
    const stitch = { ...config, items: grid.items };
    expect(stitchOutput(sources, stitch)).toMatchObject({ width: 13312, height: 7072, scale: 1 });
    expect(stitchOutput(sources, { ...stitch, fullResolution: false })).toMatchObject({ width: 4096, height: 2176 });
  });

  it("supports column first, fixed widths, literal punctuation and variable digits", () => {
    const sources = ["[a].05_3.png", "[a].06_10.png"].map(source);
    const grid = gridItems(sources, { ...config, pattern: "[a].{cc}_{r}.png" }, true);
    if (!grid.ok) throw Error(grid.error);
    expect(grid.items[1].transform).toMatchObject({ dx: 3072, dy: 24752 });
    expect(gridItems(sources, config, true)).toMatchObject({ error: "unmatchedName" });
    expect(gridItems(sources, { ...config, pattern: "{c}{c}" }, true)).toMatchObject({ error: "badPattern" });
    expect(gridItems(["11.png", "11.tif"].map(source), config, true)).toMatchObject({ error: "duplicateCell" });
  });

  it("uses list order without relying on names and validates native and reduced sizes separately", () => {
    const sources = Array.from({ length: 10 }, (_, n) => source(`photo${n}`));
    const grid = gridItems(sources, { ...config, columns: 10, overlapX: 0 }, false);
    if (!grid.ok) throw Error(grid.error);
    expect(stitchOutput(sources, { ...config, items: grid.items })).toMatchObject({ error: "output_too_large" });
    const small = stitchOutput(sources, { ...config, items: grid.items, fullResolution: false });
    if (!small.ok) throw Error(small.error);
    expect(small.width).toBe(4096);
    expect(small.placements[5].transform.dx).toBe(2048);
  });

  it("hit-tests rotated and overlapping tiles in world coordinates", () => {
    const sources = ["a", "b"].map(source);
    const placements = [
      { sourceId: "a", transform: { ...identityTransform(), dx: -2000 } },
      { sourceId: "b", transform: { ...identityTransform(), rotationDeg: 90 } }
    ];
    expect(stitchHit(placements, sources, { x: -3000, y: 1200 }, null)?.sourceId).toBe("b");
    expect(stitchHit(placements, sources, { x: -1500, y: 1200 }, "a")?.sourceId).toBe("a");
    expect(stitchHit(placements, sources, { x: -4000, y: 1200 }, null)).toBeUndefined();
  });
});
