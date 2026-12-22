import type { Cell, CellWarp } from "shared";
import { applyOrientation, toCanonical, type Orientation, type Point } from "../../lib/geometry";
import { axisKnots, unwarpValue } from "../../lib/cellWarp";

interface Box {
  w: number;
  h: number;
}

export interface MergePhotoSource {
  /** Source member, or the top-left of the original template crop. */
  source: Point;
  cell?: Cell | null;
  /** Comparison pixels per source die pixel. */
  ratio: number;
}

export interface MergePhotoFrame extends MergePhotoSource {
  origin: Point;
  box: Box;
  sourceBox: Box;
  warp?: CellWarp;
  align?: { orientation: Orientation; dx: number; dy: number; scale: number };
}

export type MergePreviewSide = "specimen" | "candidate";

export interface MergePreviewSnapshot {
  center: Point;
  origin: Point;
  zoom: number;
  /** Side-by-side uses the same camera in each half. */
  halfWidth: number | null;
  frames: Partial<Record<MergePreviewSide, MergePhotoFrame>>;
}

export function mergePreviewCamera(snapshot: MergePreviewSnapshot, cursor: Point | null, side: MergePreviewSide) {
  const frame = snapshot.frames[side];
  if (!frame) return null;
  const { center, origin, zoom, halfWidth } = snapshot;
  const paneX = cursor && halfWidth !== null && cursor.x >= halfWidth ? halfWidth : 0;
  const point = cursor && {
    x: origin.x + (cursor.x - paneX) / zoom,
    y: origin.y + cursor.y / zoom
  };
  return {
    center: mergePointToDie(center, frame),
    cursor: point ? mergePointToDie(point, frame) : null,
    zoom: zoom * frame.ratio * (frame.align?.scale ?? 1)
  };
}

/** Undo the Merge canvas transforms in the opposite order from painting. */
export function mergePointToDie(point: Point, frame: MergePhotoFrame): Point {
  let x = point.x - frame.origin.x;
  let y = point.y - frame.origin.y;
  const { w, h } = frame.sourceBox;

  if (frame.align) {
    const align = frame.align;
    const local = toCanonical(
      { x: x - frame.box.w / 2 - align.dx, y: y - frame.box.h / 2 - align.dy },
      align.orientation, 0, 0
    );
    x = local.x / align.scale + w / 2;
    y = local.y / align.scale + h / 2;
  } else if (frame.warp) {
    x = unwarpValue(axisKnots(frame.warp.x, w), x);
    y = unwarpValue(axisKnots(frame.warp.y, h), y);
  }

  const local = { x: x / frame.ratio, y: y / frame.ratio };
  const oriented = frame.cell
    ? applyOrientation(local, frame.cell, w / frame.ratio, h / frame.ratio)
    : local;
  return { x: frame.source.x + oriented.x, y: frame.source.y + oriented.y };
}
