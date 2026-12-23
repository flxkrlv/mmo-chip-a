import { describe, expect, it } from "vitest";
import type { AnnotationNet } from "shared";
import { buildNetAnnotation } from "./nets";
import { createLabelSlots } from "./labelSlots";
import { contrastColor } from "./style";

const net: AnnotationNet = {
  id: "n1",
  name: "Net 1",
  nodes: [
    { id: "a", x: 10, y: 10 },
    { id: "b", x: 30, y: 10 },
    { id: "c", x: 50, y: 10 },
  ],
  edges: [
    { id: "ab", from: "a", to: "b" },
    { id: "bc", from: "b", to: "c" },
  ],
};

describe("net marquee parts", () => {  it("selects only fully contained segments left-to-right", () => {
    const annotation = buildNetAnnotation(net, () => 10, () => "#fff");
    expect(annotation.rectPickParts?.({ x: 5, y: 5, width: 30, height: 10 }, true)).toEqual([
      "net:n1/edge:ab",
    ]);
  });

  it("selects crossing segments right-to-left", () => {
    const annotation = buildNetAnnotation(net, () => 10, () => "#fff");
    expect(annotation.rectPickParts?.({ x: 25, y: 5, width: 10, height: 10 }, false)).toEqual([
      "net:n1/edge:ab",
      "net:n1/edge:bc",
    ]);
  });
});

describe("junction-only node drawing", () => {
  const midNet: AnnotationNet = {
    id: "n2",
    name: "Net 2",
    nodes: [
      { id: "a", x: 0, y: 0 },
      { id: "b", x: 50, y: 0 },
      { id: "c", x: 100, y: 0 },
    ],
    edges: [
      { id: "ab", from: "a", to: "b" },
      { id: "bc", from: "b", to: "c" },
    ],
  };

  function drawnNodeKeys(annotation: ReturnType<typeof buildNetAnnotation>): string[] {
    const arcs: string[] = [];
    const ctx = {
      lineCap: "", lineJoin: "", lineWidth: 0, strokeStyle: "", fillStyle: "",
      beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fill() {},
      arc(x: number, y: number) { arcs.push(`${x},${y}`); },
    } as unknown as CanvasRenderingContext2D;
    annotation.draw(ctx, { zoom: 1 } as never, { selected: false, isSelected: () => false } as never);
    return arcs.sort();
  }

  it("hides a plain mid-net bend (degree 2)", () => {
    const annotation = buildNetAnnotation(
      midNet, () => 2, () => "#fff", () => false, undefined, undefined,
      () => 1, () => true,
    );
    expect(drawnNodeKeys(annotation)).toEqual(["0,0", "100,0"]);
  });

  it("shows a mid-net vertex that is a device-electrode connection point", () => {
    const annotation = buildNetAnnotation(
      midNet, () => 2, () => "#fff", () => false, undefined, undefined,
      () => 1, () => true,
      (netId, x, y) => netId === "n2" && x === 50 && y === 0,
    );
    expect(drawnNodeKeys(annotation)).toEqual(["0,0", "100,0", "50,0"]);
  });

  it("ignores a connection point belonging to another net", () => {
    const annotation = buildNetAnnotation(
      midNet, () => 2, () => "#fff", () => false, undefined, undefined,
      () => 1, () => true,
      (netId, x, y) => netId === "other" && x === 50 && y === 0,
    );
    expect(drawnNodeKeys(annotation)).toEqual(["0,0", "100,0"]);
  });
});

describe("junction cross", () => {
  const branch: AnnotationNet = {
    id: "n3",
    name: "Net 3",
    nodes: [
      { id: "a", x: 0, y: 0 },
      { id: "b", x: 50, y: 0 },
      { id: "c", x: 100, y: 0 },
      { id: "d", x: 50, y: 50 },
    ],
    edges: [
      { id: "ab", from: "a", to: "b" },
      { id: "bc", from: "b", to: "c" },
      { id: "bd", from: "b", to: "d" },
    ],
  };
  const bend: AnnotationNet = {
    id: "n5",
    name: "Net 5",
    nodes: [
      { id: "a", x: 0, y: 0 },
      { id: "b", x: 50, y: 0 },
      { id: "c", x: 100, y: 0 },
    ],
    edges: [
      { id: "ab", from: "a", to: "b" },
      { id: "bc", from: "b", to: "c" },
    ],
  };

  function strokeCount(annotation: ReturnType<typeof buildNetAnnotation>): number {
    let strokes = 0;
    const ctx = {
      lineCap: "", lineJoin: "", lineWidth: 0, strokeStyle: "", fillStyle: "",
      beginPath() {}, moveTo() {}, lineTo() {}, fill() {}, arc() {},
      stroke() { strokes++; },
    } as unknown as CanvasRenderingContext2D;
    annotation.draw(ctx, { zoom: 1 } as never, { selected: false, isSelected: () => false } as never);
    return strokes;
  }

  it("draws an extra cross on a branching junction", () => {
    const annotation = buildNetAnnotation(
      branch, () => 2, () => "#fff", () => false, undefined, undefined,
      () => 1, () => false,
    );
    // One batched stroke for the edges + one for the cross at node b.
    expect(strokeCount(annotation)).toBe(2);
  });

  it("adds no cross to a plain degree-2 bend", () => {
    const annotation = buildNetAnnotation(
      bend, () => 2, () => "#fff", () => false, undefined, undefined,
      () => 1, () => false,
    );
    expect(strokeCount(annotation)).toBe(1);
  });

  it("omits the junction cross when it is toggled off", () => {
    const annotation = buildNetAnnotation(
      branch, () => 2, () => "#fff", () => false, undefined, undefined,
      () => 1, () => false, undefined, () => false,
    );
    expect(strokeCount(annotation)).toBe(1);
  });
});

describe("node hitbox matches the drawn dot", () => {
  const lineNet: AnnotationNet = {
    id: "n4",
    name: "Net 4",
    nodes: [
      { id: "a", x: 0, y: 0 },
      { id: "b", x: 200, y: 0 },
    ],
    edges: [{ id: "ab", from: "a", to: "b" }],
  };

  function drawAt(annotation: ReturnType<typeof buildNetAnnotation>, zoom: number): void {
    const ctx = {
      lineCap: "", lineJoin: "", lineWidth: 0, strokeStyle: "", fillStyle: "",
      beginPath() {}, moveTo() {}, lineTo() {}, fill() {}, stroke() {}, arc() {},
    } as unknown as CanvasRenderingContext2D;
    annotation.draw(ctx, { zoom } as never, { selected: false, isSelected: () => false } as never);
  }

  it("uses the screen-clamped dot radius at low zoom", () => {
    const annotation = buildNetAnnotation(
      lineNet, () => 10, () => "#fff", () => false, undefined, undefined,
      () => 1.6, () => false,
    );
    drawAt(annotation, 0.02);
    // netScreenWidth(0.02, 10) clamps to 0.5 -> world radius 0.5*1.6/0.02 = 40.
    expect(annotation.hitTest?.({ x: 0, y: 30 }, 0.01)).toBe("net:n4/node:a");
    expect(annotation.hitTest?.({ x: 0, y: 50 }, 0.01)).toBeNull();
  });
});

describe("only visible dots get the enlarged grab area", () => {
  const midNet: AnnotationNet = {
    id: "n6",
    name: "Net 6",
    nodes: [
      { id: "a", x: 0, y: 0 },
      { id: "b", x: 50, y: 0 },
      { id: "c", x: 100, y: 0 },
    ],
    edges: [
      { id: "ab", from: "a", to: "b" },
      { id: "bc", from: "b", to: "c" },
    ],
  };

  function drawAt(annotation: ReturnType<typeof buildNetAnnotation>, zoom: number): void {
    const ctx = {
      lineCap: "", lineJoin: "", lineWidth: 0, strokeStyle: "", fillStyle: "",
      beginPath() {}, moveTo() {}, lineTo() {}, fill() {}, stroke() {}, arc() {},
    } as unknown as CanvasRenderingContext2D;
    annotation.draw(ctx, { zoom } as never, { selected: false, isSelected: () => false } as never);
  }

  it("enlarges only the drawn dots in junction-only mode", () => {
    const annotation = buildNetAnnotation(
      midNet, () => 10, () => "#fff", () => false, undefined, undefined,
      () => 1.6, () => true,
    );
    drawAt(annotation, 1);
    // a is a visible end (degree 1) → grabbable 12 units out (radius 16).
    expect(annotation.hitTest?.({ x: 0, y: 12 }, 0.01)).toBe("net:n6/node:a");
    // b is a filtered-out mid bend (degree 2) → no dot → only the tiny slop.
    expect(annotation.hitTest?.({ x: 50, y: 12 }, 0.01)).toBeNull();
  });

  it("enlarges a mid bend once it is a visible connection point", () => {
    const annotation = buildNetAnnotation(
      midNet, () => 10, () => "#fff", () => false, undefined, undefined,
      () => 1.6, () => true,
      (_netId, x, y) => x === 50 && y === 0,
    );
    drawAt(annotation, 1);
    expect(annotation.hitTest?.({ x: 50, y: 12 }, 0.01)).toBe("net:n6/node:b");
  });
});

describe("contrastColor", () => {
  it("picks black on bright dots and white on dark ones", () => {
    expect(contrastColor("#2dd4bf")).toBe("#000000");
    expect(contrastColor("#101010")).toBe("#ffffff");
    expect(contrastColor("rgba(255, 255, 255, 0.8)")).toBe("#000000");
  });
});

describe("die-wide meganet spatial index", () => {
  // A 40×40 grid over a 4.7k × 4.7k px "die" — the size class the Trace
  // pipeline materializes. This used to scan the WHOLE net on every cursor
  // move (the net bbox always contains the cursor) and stroke it in full
  // into every overlapping tile — the "vectorize → sluggish UI" report.
  function megaNet(): AnnotationNet {
    const nodes: AnnotationNet["nodes"] = [];
    const edges: AnnotationNet["edges"] = [];
    const nid = (r: number, c: number) => `n${r * 40 + c}`;
    for (let r = 0; r < 40; r++) {
      for (let c = 0; c < 40; c++) {
        nodes.push({ id: nid(r, c), x: c * 120, y: r * 120 });
        if (c > 0) edges.push({ id: `e${edges.length}`, from: nid(r, c - 1), to: nid(r, c), layer: "metal1" });
        if (r > 0) edges.push({ id: `e${edges.length}`, from: nid(r - 1, c), to: nid(r, c) });
      }
    }
    return { id: "mega", name: "Mega", nodes, edges };
  }

  const mega = buildNetAnnotation(megaNet(), () => 4, () => "#fff");

  it("hit-tests vertices and edges with the same results as before", () => {
    // Exact node (600, 600) = row 5, col 5.
    expect(mega.hitTest?.({ x: 600, y: 600 }, 5)).toBe("net:mega/node:n205");
    // Mid-edge of the row-5 horizontal segment 600→720.
    const edge = mega.hitTest?.({ x: 660, y: 600 }, 4);
    expect(edge).toMatch(/^net:mega\/edge:/);
    // Far beyond the net's extent (broad phase misses) → no hit.
    expect(mega.hitTest?.({ x: 90000, y: 90000 }, 5)).toBeNull();
  });

  it("finds the un-bucketed long jumper edge", () => {
    // One edge spanning ~8000 grid cells → routed to the `longEdges` list
    // (not bucketed); the midpoint probe must still hit it. Nodes are kept
    // far from the probe so the always-wins vertex pass can't shadow it.
    const longOnly: AnnotationNet = {
      id: "lone", name: "Lone",
      nodes: [
        { id: "p1", x: 0, y: 0 },
        { id: "p2", x: 4800, y: 4800 }
      ],
      edges: [{ id: "eLong", from: "p1", to: "p2", layer: "metal1" }]
    };
    const a = buildNetAnnotation(longOnly, () => 4, () => "#fff");
    expect(a.hitTest?.({ x: 2400, y: 2400 }, 6)).toBe("net:lone/edge:eLong");
    // And the whole span still picks in a marquee (rect deliberately NOT a
    // diagonal square — that one meets the line exactly at its corners).
    expect(
      a.rectPickParts?.({ x: 100, y: 60, width: 4400, height: 4600 }, false)
    ).toEqual(["net:lone/edge:eLong"]);
  });

  it("strokes only the tile-visible fraction of the net", () => {
    let lineTo = 0;
    const ctx = {
      lineCap: "", lineJoin: "", lineWidth: 0, strokeStyle: "", fillStyle: "",
      beginPath() {}, moveTo() {}, lineTo() { lineTo++; }, stroke() {}, fill() {}, arc() {},
    } as unknown as CanvasRenderingContext2D;
    // A 240×240 world-unit tile in the middle of the 4.7k die (padding grows
    // it slightly) — far fewer segments than the net's ~3120.
    mega.draw(ctx, { zoom: 1, world: { x: 600, y: 600, width: 240, height: 240 } } as never, {
      selected: false,
      isSelected: () => false
    });
    expect(lineTo).toBeGreaterThan(0);
    expect(lineTo).toBeLessThan(200);
  });
});

describe("AnnotationLayer pass semantics", () => {
  // The layer drives the net through several passes: conductor passes carry
  // { pass: undefined, layerFilter }, then one "select" and one "dots"
  // pass. Each pass must paint ONLY its share — the empty-pass skip and the
  // loose ends of the earlier dots/selection extraction broke the frame
  // cost back up to ×8 as soon as anything was selected.
  function makeCtx(tally: { strokes: number; arcs: number }) {
    return {
      lineCap: "", lineJoin: "", lineWidth: 0, strokeStyle: "", fillStyle: "",
      beginPath() {}, moveTo() {}, lineTo() {}, fill() {},
      arc() { tally.arcs++; },
      stroke() { tally.strokes++; },
    } as unknown as CanvasRenderingContext2D;
  }
  const drawState = (extra: Record<string, unknown>) =>
    ({
      selected: false,
      isSelected: (id: string) => id === "net:n1/edge:ab",
      selectedEmpty: false,
      ...extra,
    }) as never;
  const bounds = { zoom: 1, world: { x: 0, y: 0, width: 100, height: 100 } } as never;

  it("a conductor pass for a layer the net has no edges on paints NOTHING", () => {
    const annotation = buildNetAnnotation(net, () => 4, () => "#fff");
    // net edges carry no `layer`, so only the UNTAGGED pass has content.
    const tally = { strokes: 0, arcs: 0 };
    annotation.draw(makeCtx(tally), bounds, drawState({ layerFilter: "metal2" }));
    expect(tally.strokes).toBe(0);
    expect(tally.arcs).toBe(0);
  });

  it("conductor passes never paint node dots — dots only in their pass", () => {
    const annotation = buildNetAnnotation(net, () => 4, () => "#fff");
    const tally = { strokes: 0, arcs: 0 };
    annotation.draw(makeCtx(tally), bounds, drawState({ layerFilter: "__untagged__" }));
    expect(tally.arcs).toBe(0); // junction dots do NOT run per conductor pass

    const dotPass = { strokes: 0, arcs: 0 };
    annotation.draw(makeCtx(dotPass), bounds, drawState({ pass: "dots" }));
    expect(dotPass.arcs).toBeGreaterThan(0);
  });

  it("the select pass paints only selected edges; the select skip survives selection", () => {
    const annotation = buildNetAnnotation(net, () => 4, () => "#fff");
    // Selection is live (selectedEmpty=false) — an unfocused conductor pass
    // over an absent layer still must paint nothing.
    const s = { strokes: 0, arcs: 0 };
    annotation.draw(makeCtx(s), bounds, drawState({ layerFilter: "metal2" }));
    expect(s.strokes).toBe(0);

    // The dedicated select pass paints ONLY the hit edge (one stroke batch),
    // not every edge.
    const sel = { strokes: 0, arcs: 0 };
    annotation.draw(makeCtx(sel), bounds, drawState({ pass: "select" }));
    expect(sel.strokes).toBe(1);
  });
});

describe("net label LOD and anti-overlap", () => {
  const labelNet: AnnotationNet = {
    id: "n7",
    name: "NET_A",
    nodes: [
      { id: "a", x: 0, y: 0 },
      { id: "b", x: 1000, y: 0 },
    ],
    edges: [{ id: "ab", from: "a", to: "b" }],
  };

  function labelCtx() {
    const calls: { text: string; font: string; stroked: boolean }[] = [];
    const ctx = {
      font: "", fillStyle: "", strokeStyle: "", textAlign: "", textBaseline: "",
      lineJoin: "", lineWidth: 0,
      save() {}, restore() {}, translate() {}, rotate() {},
      fillText(text: string) { calls.push({ text, font: ctx.font, stroked: false }); },
      strokeText(text: string) { calls.push({ text, font: ctx.font, stroked: true }); },
    } as unknown as CanvasRenderingContext2D;
    return { ctx, calls };
  }

  const style = () => ({ color: "#fff", stepPx: 1000, fontPx: 11 });
  const annotation = (getStyle: () => { color: string; stepPx: number; fontPx: number } | null = style) =>
    buildNetAnnotation(
      labelNet, () => 2, () => "#fff", () => false,
      undefined, undefined, undefined, undefined, undefined, undefined,
      getStyle,
    );
  const bounds = (zoom: number) =>
    ({ world: { x: -2000, y: -2000, width: 8000, height: 8000 }, zoom } as never);
  const state = () =>
    ({ selected: false, isSelected: () => false, pass: "netlabel" as const } as never);

  it("shrinks the font with zoom and drops labels when the name no longer fits", () => {
    const full = labelCtx();
    annotation().draw(full.ctx, bounds(1), state());
    expect(full.calls).toHaveLength(2); // fill + contrast outline
    expect(full.calls[0].text).toBe("NET_A");
    expect(full.calls[0].stroked).toBe(true);
    expect(full.calls[1].stroked).toBe(false);
    expect(full.calls[0].font).toContain("11px");

    const mid = labelCtx();
    annotation().draw(mid.ctx, bounds(0.05), state());
    expect(mid.calls).toHaveLength(2);
    // 50 screen px edge / (5 chars × 0.58em + padding) ≈ 10.2 px font,
    // already smaller than the 11 px maximum.
    const midPx = parseFloat(mid.calls[0].font.match(/^600 ([\d.]+)px/)?.[1] ?? "0");
    expect(midPx * 0.05).toBeGreaterThan(9);
    expect(midPx * 0.05).toBeLessThan(10.5);

    const tiny = labelCtx();
    annotation().draw(tiny.ctx, bounds(0.01), state());
    expect(tiny.calls).toHaveLength(0);
  });

  it("paints no label when the getter returns null or the name is empty", () => {
    const off = labelCtx();
    annotation(() => null).draw(off.ctx, bounds(1), state());
    expect(off.calls).toHaveLength(0);

    const empty = buildNetAnnotation(
      { ...labelNet, name: "   " }, () => 2, () => "#fff", () => false,
      undefined, undefined, undefined, undefined, undefined, undefined,
      style,
    );
    const blank = labelCtx();
    empty.draw(blank.ctx, bounds(1), state());
    expect(blank.calls).toHaveLength(0);
  });

  it("skips a label that would overlap one already painted in this tile", () => {
    const { ctx, calls } = labelCtx();
    const slots = createLabelSlots();
    const ann = annotation();
    ann.draw(ctx, bounds(1), { ...(state() as object), labelSlots: slots } as never);
    ann.draw(ctx, bounds(1), { ...(state() as object), labelSlots: slots } as never);
    expect(calls).toHaveLength(2); // one label = fill + outline
  });

  it("paints deterministically for the same viewport with fresh slots", () => {
    const first = labelCtx();
    annotation().draw(first.ctx, bounds(1), { ...(state() as object), labelSlots: createLabelSlots() } as never);
    const second = labelCtx();
    annotation().draw(second.ctx, bounds(1), { ...(state() as object), labelSlots: createLabelSlots() } as never);
    expect(second.calls).toEqual(first.calls);
  });

  it("paints both labels when anti-overlap is not supplied", () => {
    const { ctx, calls } = labelCtx();
    const ann = annotation();
    ann.draw(ctx, bounds(1), state());
    ann.draw(ctx, bounds(1), state());
    expect(calls).toHaveLength(4);
  });

  it("keeps low-zoom tile queries bounded to the net instead of the tile world area", () => {
    // At 2% zoom a 256 px tile spans 12800 world units; with many nets that
    // rect is far larger than each net's own bbox. Every pass must query only
    // the net's cells (or its edge list) rather than walking the empty grid
    // across the whole tile world rect.
    const nodes = Array.from({ length: 21 }, (_, i) => ({
      id: `n${i}`,
      x: i * 100,
      y: 0,
    }));
    const edges = Array.from({ length: 20 }, (_, i) => ({
      id: `e${i}`,
      from: `n${i}`,
      to: `n${i + 1}`,
    }));
    const ann = buildNetAnnotation(
      { id: "n9", name: "PERF_NET", nodes, edges },
      () => 2,
      () => "#fff",
      () => false,
      undefined, undefined, undefined, undefined, undefined, undefined,
      style,
    );
    const { ctx } = labelCtx();
    const hugeTile = {
      world: { x: -50_000, y: -50_000, width: 100_000, height: 100_000 },
      zoom: 0.02,
    } as never;
    const started = performance.now();
    for (let i = 0; i < 20; i += 1) ann.draw(ctx, hugeTile, state());
    expect(performance.now() - started).toBeLessThan(250);
  });

  it("caps repeated labels on a very long edge", () => {
    const longNet: AnnotationNet = {
      id: "n8",
      name: "LONG_NET",
      nodes: [
        { id: "a", x: 0, y: 0 },
        { id: "b", x: 20_000_000, y: 0 },
      ],
      edges: [{ id: "ab", from: "a", to: "b" }],
    };
    const ann = buildNetAnnotation(
      longNet, () => 2, () => "#fff", () => false,
      undefined, undefined, undefined, undefined, undefined, undefined,
      () => ({ color: "#fff", stepPx: 40, fontPx: 11 }),
    );
    const { ctx, calls } = labelCtx();
    // No occupancy grid: every candidate would paint. The per-edge cap keeps
    // this bounded. World x spans 20M; zoom 10 puts it across many tiles, so
    // use bounds spanning the whole net.
    ann.draw(ctx, { world: { x: -100, y: -100, width: 20_000_200, height: 200 }, zoom: 1 } as never, state());
    expect(calls.length).toBeLessThanOrEqual(256 * 2);
    expect(calls.length).toBeGreaterThan(2);
  });
});
