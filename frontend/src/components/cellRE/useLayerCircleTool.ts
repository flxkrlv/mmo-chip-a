import { useCallback, useEffect, useRef, useState } from "react";
import type { CellType, LayerType } from "shared";
import type { ActionDispatcher } from "../../api/actions";
import type { Point } from "../../lib/geometry";
import {
  buildUpsertShapeAction,
  isValidCircle,
  makeCircle,
  MIN_CIRCLE_RADIUS_PX
} from "../../lib/cellLayers";

/**
 * Pure circle-drawing state machine. Coordinates are cell-local and already
 * snapped by the canvas when Grid & Snap is active.
 *
 * Gesture rules:
 * - pointer down with no pending centre starts a centre drag;
 * - dragging away from that centre commits on pointer-up;
 * - a click without movement leaves the pending centre for a second click;
 * - with a pending centre, pointer-up anywhere valid commits that radius;
 * - invalid/non-finite input never commits.
 */
export interface CircleToolSnapshot {
  center: Point | null;
  cursor: Point | null;
  radius: number;
  dragging: boolean;
}

export interface CircleToolCommit {
  center: Point;
  radius: number;
}

export interface CircleToolCore {
  getSnapshot(): CircleToolSnapshot;
  pointerDown(point: Point): void;
  pointerMove(point: Point): void;
  pointerUp(point: Point, moved: boolean): CircleToolCommit | null;
  cancel(): void;
}

const finitePoint = (p: Point): boolean =>
  Number.isFinite(p.x) && Number.isFinite(p.y);

export function createCircleToolCore(): CircleToolCore {
  let center: Point | null = null;
  let cursor: Point | null = null;
  let dragging = false;
  let beganWithCenter = false;

  const radius = (): number => {
    if (!center || !cursor) return 0;
    const r = Math.hypot(cursor.x - center.x, cursor.y - center.y);
    return Number.isFinite(r) ? r : 0;
  };

  const copy = (p: Point | null): Point | null => (p ? { x: p.x, y: p.y } : null);

  return {
    getSnapshot() {
      return {
        center: copy(center),
        cursor: copy(cursor),
        radius: radius(),
        dragging
      };
    },

    pointerDown(point) {
      if (!finitePoint(point)) return;
      if (!center) {
        center = { x: point.x, y: point.y };
        cursor = { x: point.x, y: point.y };
        beganWithCenter = false;
        dragging = true;
        return;
      }
      cursor = { x: point.x, y: point.y };
      beganWithCenter = true;
      dragging = true;
    },

    pointerMove(point) {
      if (!center || !dragging || !finitePoint(point)) return;
      cursor = { x: point.x, y: point.y };
    },

    pointerUp(point, moved) {
      if (!dragging || !center) return null;
      dragging = false;
      if (!finitePoint(point)) {
        cursor = null;
        return null;
      }
      cursor = { x: point.x, y: point.y };
      const r = Math.hypot(point.x - center.x, point.y - center.y);
      // A click that created the centre only arms the two-click gesture.
      if (!beganWithCenter && !moved) return null;
      if (!isValidCircle(center.x, center.y, r) || r < MIN_CIRCLE_RADIUS_PX) {
        return null;
      }
      const committed = { center: { x: center.x, y: center.y }, radius: r };
      center = null;
      cursor = null;
      dragging = false;
      beganWithCenter = false;
      return committed;
    },

    cancel() {
      center = null;
      cursor = null;
      dragging = false;
      beganWithCenter = false;
    }
  };
}

export interface LayerCircleTool {
  /** Pending centre, or null while idle. Preview radius is derived on the
   *  canvas from the current snapped cursor so pointer motion does not
   *  trigger React renders or full layer redraws. */
  center: Point | null;
  pointerDown: (point: Point) => void;
  pointerMove: (point: Point) => void;
  pointerUp: (point: Point, moved: boolean) => void;
  cancel: () => void;
}

export function useLayerCircleTool(opts: {
  dispatcher: ActionDispatcher;
  cellType: CellType | null;
  activeLayer: LayerType;
  active: boolean;
}): LayerCircleTool {
  const { dispatcher, cellType, activeLayer, active } = opts;
  const [center, setCenter] = useState<Point | null>(null);
  const coreRef = useRef<CircleToolCore | null>(null);
  if (!coreRef.current) coreRef.current = createCircleToolCore();

  const latest = useRef({ dispatcher, cellType, activeLayer });
  latest.current = { dispatcher, cellType, activeLayer };

  const syncCenter = useCallback(() => {
    const next = coreRef.current!.getSnapshot().center;
    setCenter((prev) => {
      if (prev == null && next == null) return prev;
      if (prev && next && prev.x === next.x && prev.y === next.y) return prev;
      return next ? { x: next.x, y: next.y } : null;
    });
  }, []);

  const pointerDown = useCallback((point: Point) => {
    coreRef.current!.pointerDown(point);
  }, []);

  const pointerMove = useCallback((point: Point) => {
    coreRef.current!.pointerMove(point);
  }, []);

  const pointerUp = useCallback((point: Point, moved: boolean) => {
    const commit = coreRef.current!.pointerUp(point, moved);
    if (commit) {
      const { dispatcher: d, cellType: ct, activeLayer: layer } = latest.current;
      if (ct && isValidCircle(commit.center.x, commit.center.y, commit.radius)) {
        const shape = makeCircle(commit.center.x, commit.center.y, commit.radius);
        void d.dispatch(buildUpsertShapeAction(ct, layer, shape));
      }
    }
    syncCenter();
  }, [syncCenter]);

  const cancel = useCallback(() => {
    coreRef.current!.cancel();
    syncCenter();
  }, [syncCenter]);

  // Tool, layer or cell switch cancels the pending centre without writing.
  useEffect(() => {
    coreRef.current!.cancel();
    syncCenter();
  }, [active, activeLayer, cellType?.id, syncCenter]);

  return { center, pointerDown, pointerMove, pointerUp, cancel };
}
