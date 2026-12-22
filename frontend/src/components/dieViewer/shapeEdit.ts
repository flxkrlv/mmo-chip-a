import type { DieAnnotations } from "shared";
import type { AnnotationAction } from "../../api/actions";
import {
  polyVertexAt,
  rectCornerAt,
  rectCorners,
  rectFromPoints,
  type Point,
  type Rect
} from "../../lib/geometry";
import {
  buildAnnotation,
  buildIgnore,
  buildRoiRect,
  buildTraceBlockage,
  buildTraceRegion
} from "../../renderer/annotations/dieAnnotations";
import type { Annotation, AnnotationLayer } from "../../renderer/layers/AnnotationLayer";
import type { DragHandler } from "../../renderer/interaction";

/**
 * A selected rect-like / polygon ML entity that supports in-canvas geometry
 * editing (corner-resize + body-move for rects; per-vertex + body-move for
 * polygons). `rebuild` produces the annotation for a live `layer.update`;
 * `toAction` produces the undoable upsert (carrying the previous state).
 * via *points* are intentionally not editable here (nothing to grab).
 */
/** Live geometry of the shape currently being dragged, so the handles
 *  overlay can track the cursor (committed state lags until release). */
export type EditPreview =
  | { kind: "rect"; rect: Rect }
  | { kind: "poly"; points: Point[] }
  // Cell being edge-resized: drawn with side bars instead of corner squares.
  | { kind: "cellRect"; rect: Rect };

export type EditableShape =
  | {
      kind: "rect";
      rect: Rect;
      rebuild: (r: Rect) => Annotation;
      toAction: (r: Rect) => AnnotationAction;
    }
  | {
      kind: "poly";
      points: Point[];
      rebuild: (p: Point[]) => Annotation;
      toAction: (p: Point[]) => AnnotationAction;
    };

const rRect = (r: Rect): Rect => ({
  x: r.x,
  y: r.y,
  width: r.width,
  height: r.height
});

export function resolveEditable(
  id: string,
  ann: DieAnnotations
): EditableShape | null {
  const ci = id.indexOf(":");
  if (ci < 0) return null;
  const prefix = id.slice(0, ci);
  const eid = id.slice(ci + 1);

  if (prefix === "anno") {
    const a = ann.annotations?.find((x) => x.id === eid);
    if (!a) return null;
    if (a.geometry.kind === "rectangle") {
      const g = a.geometry;
      return {
        kind: "rect",
        rect: { x: g.x, y: g.y, width: g.width, height: g.height },
        rebuild: (r) =>
          buildAnnotation({
            ...a,
            geometry: { kind: "rectangle", x: r.x, y: r.y, width: r.width, height: r.height }
          })!,
        toAction: (r) => {
          const n = rRect(r);
          return {
            kind: "upsertAnnotation",
            annotation: {
              ...a,
              geometry: { kind: "rectangle", x: n.x, y: n.y, width: n.width, height: n.height }
            },
            prevAnnotation: a
          };
        }
      };
    }
    if (a.geometry.kind === "polygon") {
      return {
        kind: "poly",
        points: a.geometry.points.map((p) => ({ ...p })),
        rebuild: (pts) =>
          buildAnnotation({ ...a, geometry: { kind: "polygon", points: pts } })!,
        toAction: (pts) => ({
          kind: "upsertAnnotation",
          annotation: {
            ...a,
            geometry: {
              kind: "polygon",
              points: pts.map((p) => ({ x: p.x, y: p.y }))
            }
          },
          prevAnnotation: a
        })
      };
    }
    return null; // point_via — not corner/vertex editable
  }

  if (prefix === "roi") {
    const r0 = ann.rois?.find((x) => x.id === eid);
    if (!r0) return null;
    return {
      kind: "rect",
      rect: { x: r0.x, y: r0.y, width: r0.width, height: r0.height },
      rebuild: (r) => buildRoiRect({ ...r0, ...r }),
      toAction: (r) => ({
        kind: "upsertRoi",
        roi: { ...r0, ...rRect(r) },
        prevRoi: r0
      })
    };
  }

  if (prefix === "ignore") {
    const i0 = ann.ignores?.find((x) => x.id === eid);
    if (!i0) return null;
    return {
      kind: "rect",
      rect: { x: i0.x, y: i0.y, width: i0.width, height: i0.height },
      rebuild: (r) => buildIgnore({ ...i0, ...r }),
      toAction: (r) => ({
        kind: "upsertIgnore",
        ignore: { ...i0, ...rRect(r) },
        prevIgnore: i0
      })
    };
  }

  if (prefix === "traceRegion") {
    const r0 = ann.traceRegions?.find((x) => x.id === eid);
    if (!r0) return null;
    if (r0.kind === "rect") {
      return {
        kind: "rect",
        rect: { x: r0.x ?? 0, y: r0.y ?? 0, width: r0.width ?? 0, height: r0.height ?? 0 },
        rebuild: (r) => buildTraceRegion({ ...r0, ...r, kind: "rect" }),
        toAction: (r) => ({
          kind: "upsertTraceRegion",
          region: { ...r0, kind: "rect", ...rRect(r) },
          prevRegion: r0
        })
      };
    }
    // Polygon region: per-vertex reshape + body move.
    const initial: Point[] = (r0.points ?? []).map(([x, y]) => ({ x, y }));
    return {
      kind: "poly",
      points: initial,
      rebuild: (pts) =>
        buildTraceRegion({ ...r0, kind: "poly", points: pts.map((p) => [p.x, p.y]) }),
      toAction: (pts) => ({
        kind: "upsertTraceRegion",
        region: {
          ...r0,
          kind: "poly",
          points: pts.map((p) => [p.x, p.y] as [number, number])
        },
        prevRegion: r0
      })
    };
  }

  if (prefix === "traceBlockage") {
    const b0 = ann.traceBlockages?.find((x) => x.id === eid);
    if (!b0) return null;
    return {
      kind: "rect",
      rect: { x: b0.x, y: b0.y, width: b0.width, height: b0.height },
      rebuild: (r) => buildTraceBlockage({ ...b0, ...r }),
      toAction: (r) => ({
        kind: "upsertTraceBlockage",
        blockage: { ...b0, ...rRect(r) },
        prevBlockage: b0
      })
    };
  }

  return null;
}

/**
 * Build the select-tool drag handler for an editable shape: grab a corner /
 * vertex to reshape, or the body to move; live-preview via `layer.update`,
 * commit one undoable upsert on release, no-op (just select) on a plain click.
 */
export interface EditSnapModifiers {
  alt?: boolean;
}

/**
 * Selected-shape geometry editing. The optional `snap` hook snaps edit
 * targets (corner / vertex) and aligns a body move's origin to the grid;
 * hit-testing the initial grab stays raw in the caller.
 */
export function shapeDragHandler(opts: {
  ed: EditableShape;
  worldDown: Point;
  tolWorld: number;
  layer: AnnotationLayer;
  dispatch: (a: AnnotationAction) => void;
  selectPart: () => void;
  selectOnClick: (shift: boolean) => void;
  /** Live geometry while dragging (handles overlay tracks the cursor). */
  onPreview?: (p: EditPreview | null) => void;
  snap?: (p: Point, modifiers?: EditSnapModifiers | null) => Point;
}): DragHandler {
  const {
    ed,
    worldDown,
    tolWorld,
    layer,
    dispatch,
    selectPart,
    selectOnClick,
    onPreview,
    snap
  } = opts;
  const snapTarget = (
    p: Point,
    modifiers?: EditSnapModifiers | null
  ): Point => (snap ? snap(p, modifiers) : p);

  if (ed.kind === "rect") {
    const corner = rectCornerAt(ed.rect, worldDown, tolWorld);
    const fixed =
      corner != null ? rectCorners(ed.rect)[(corner + 2) % 4] : null;
    const next = (
      wp: Point,
      sw: Point,
      modifiers?: EditSnapModifiers | null
    ): Rect => {
      if (fixed) {
        return rectFromPoints(fixed, snapTarget(wp, modifiers));
      }
      const rawX = ed.rect.x + (wp.x - sw.x);
      const rawY = ed.rect.y + (wp.y - sw.y);
      const aligned = snapTarget({ x: rawX, y: rawY }, modifiers);
      return {
        x: aligned.x,
        y: aligned.y,
        width: ed.rect.width,
        height: ed.rect.height
      };
    };
    return {
      onDragStart: selectPart,
      onDragMove: ({ worldPoint, startWorld, modifiers }) => {
        const r = next(worldPoint, startWorld, modifiers);
        layer.update(ed.rebuild(r));
        onPreview?.({ kind: "rect", rect: r });
      },
      onPointerUp: ({ dragged, worldPoint, startWorld, modifiers }) => {
        onPreview?.(null);
        if (!dragged) {
          selectOnClick(modifiers.shift);
          return;
        }
        dispatch(ed.toAction(next(worldPoint, startWorld, modifiers)));
      },
      onCancel: () => {
        layer.update(ed.rebuild(ed.rect));
        onPreview?.(null);
      }
    };
  }

  const vIdx = polyVertexAt(ed.points, worldDown, tolWorld);
  const next = (
    wp: Point,
    sw: Point,
    modifiers?: EditSnapModifiers | null
  ): Point[] => {
    if (vIdx != null) {
      const target = snapTarget(wp, modifiers);
      return ed.points.map((p, i) => (i === vIdx ? { x: target.x, y: target.y } : p));
    }
    let dx = wp.x - sw.x;
    let dy = wp.y - sw.y;
    if (snap && ed.points.length > 0) {
      const origin = ed.points[0];
      const aligned = snap({ x: origin.x + dx, y: origin.y + dy }, modifiers);
      dx = aligned.x - origin.x;
      dy = aligned.y - origin.y;
    }
    return ed.points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
  };
  return {
    onDragStart: selectPart,
    onDragMove: ({ worldPoint, startWorld, modifiers }) => {
      const pts = next(worldPoint, startWorld, modifiers);
      layer.update(ed.rebuild(pts));
      onPreview?.({ kind: "poly", points: pts });
    },
    onPointerUp: ({ dragged, worldPoint, startWorld, modifiers }) => {
      onPreview?.(null);
      if (!dragged) {
        selectOnClick(modifiers.shift);
        return;
      }
      dispatch(ed.toAction(next(worldPoint, startWorld, modifiers)));
    },
    onCancel: () => {
      layer.update(ed.rebuild(ed.points));
      onPreview?.(null);
    }
  };
}
