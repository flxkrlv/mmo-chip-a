import { describe, expect, it } from "vitest";
import type { Cell, CellType } from "shared";
import { buildCellAnnotation } from "./dieAnnotations";

const type: CellType = {
  id: "t",
  name: "t",
  cropRect: { x: 0, y: 0, width: 40, height: 20 }
};

const cell = (over: Partial<Cell> = {}): Cell => ({
  id: "c",
  cellTypeId: "t",
  x: 100,
  y: 200,
  ...over
});

const build = (c: Cell, dieScale?: number) =>
  buildCellAnnotation(c, type, () => "#fff", () => true, undefined, dieScale);

describe("buildCellAnnotation", () => {
  it("draws a cell at the library's default scale", () => {
    expect(build(cell(), 20).bbox).toEqual({ x: 100, y: 200, width: 40, height: 20 });
  });

  it("grows the footprint with the cell's own scale", () => {
    expect(build(cell({ scale: 40 }), 20).bbox).toEqual({ x: 100, y: 200, width: 80, height: 40 });
    expect(build(cell({ scale: 10 }), 20).bbox).toEqual({ x: 100, y: 200, width: 20, height: 10 });
  });

  it("keeps a generated device at the size it was laid out at", () => {
    const generated: CellType = {
      ...type,
      pcell: {
        template: "pmos",
        params: { kind: "mos", mosType: "pmos", fingers: 1, multiplier: 1, multiplierGap_um: 1, W_um: 10, L_um: 1, bulk: "none" },
        scale: 20,
        rules: {
          spacing: 1, polyOverhang: 0.5, polyStrap: 0.4, contactSize: 0.4,
          metal1Pad: 0.3, wellMargin: 1, baseMargin: 0.5, collectorWidth: 1,
          lpnpEmitterCollectorGap: 0.8, lpnpBaseCollectorGap: 0.8, lpnpCollectorWidth: 1,
          npnEmitterBaseGap: 0.4, npnEmitterCollectorGap: 2, npnCollectorWidth: 1.5, npnCollectorMargin: 0.5, npnBaseClearance: 0.2, lpnpBaseClearance: 0.2
        }
      }
    };
    const a = buildCellAnnotation(
      cell({ scale: 20 }),
      generated,
      () => "#fff",
      () => true,
      undefined,
      20
    );
    expect(a.bbox).toEqual({ x: 100, y: 200, width: 40, height: 20 });
  });

  it("draws text-only cells as text instead of a solid block", () => {
    const calls: string[] = [];
    const ctx = recordingContext(calls);
    const textType: CellType = {
      ...type,
      texts: { metal1: [{
        id: "tx", x: 4, y: 6, text: "ONLY", heightUm: 2, angle: 0,
        mirror: false, font: 0, align: "left", valign: "bottom"
      }] }
    };
    const a = buildCellAnnotation(
      cell(), textType, () => "#fff", () => true, undefined, undefined,
      () => 0.1, () => ({})
    );
    a.draw(ctx, { zoom: 1 } as never, {} as never);
    expect(calls).toContain("fillText:ONLY");
    expect(calls).not.toContain("fillRect");
  });

  it("skips texts on hidden layers and carries instance transforms", () => {
    const calls: string[] = [];
    const ctx = recordingContext(calls);
    const textType: CellType = {
      ...type,
      texts: { metal1: [{
        id: "tx", x: 4, y: 6, text: "HID", heightUm: 2, angle: 0,
        mirror: false, font: 0, align: "left", valign: "bottom"
      }] }
    };
    const hidden = buildCellAnnotation(
      cell(), textType, () => "#fff", () => true, undefined, undefined,
      () => 0.1, () => ({ metal1: true })
    );
    hidden.draw(ctx, { zoom: 1 } as never, {} as never);
    expect(calls.some((c) => c.startsWith("fillText:"))).toBe(false);
    expect(calls).not.toContain("fillRect");

    const shown = buildCellAnnotation(
      cell({ rotation: 90, flippedH: true, scale: 40 }), textType,
      () => "#fff", () => true, undefined, 20, () => 0.1, () => ({})
    );
    shown.draw(ctx, { zoom: 1 } as never, {} as never);
    expect(calls).toContain("scale:-1:1");
    expect(calls).toContain("scale:2:2");
    expect(calls).toContain("fillText:HID");
  });
});

function recordingContext(calls: string[]): CanvasRenderingContext2D {
  const state: Record<string, unknown> = {};
  return new Proxy(state, {
    get(target, prop) {
      if (prop === "fillText") return (text: string) => { calls.push(`fillText:${text}`); };
      if (prop === "fillRect") return () => { calls.push("fillRect"); };
      if (prop === "translate") return (x: number, y: number) => { calls.push(`translate:${x}:${y}`); };
      if (prop === "rotate") return (r: number) => { calls.push(`rotate:${r}`); };
      if (prop === "scale") return (x: number, y: number) => { calls.push(`scale:${x}:${y}`); };
      if (prop in target) return target[prop as string];
      return () => {};
    },
    set(target, prop, value) {
      target[prop as string] = value;
      return true;
    }
  }) as unknown as CanvasRenderingContext2D;
}
