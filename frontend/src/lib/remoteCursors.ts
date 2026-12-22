/**
 * Pure helpers for ephemeral remote cursors (F051).
 *
 * Coordinates travel in the project's image/world space (same origin as
 * annotations). The overlay converts them to screen space using the live
 * viewport so pan/zoom never requires re-sending.
 */
export const REMOTE_CURSOR_TTL_MS = 5000;
export const REMOTE_CURSOR_PRUNE_MS = 1000;
export const CURSOR_THROTTLE_MS = 40;

export interface WorldPoint {
  x: number;
  y: number;
}

export interface ScreenViewport {
  originX: number;
  originY: number;
  zoom: number;
}

export function cursorToScreen(point: WorldPoint, viewport: ScreenViewport): WorldPoint {
  return {
    x: (point.x - viewport.originX) * viewport.zoom,
    y: (point.y - viewport.originY) * viewport.zoom
  };
}

export function isCursorNearViewport(
  screenPoint: WorldPoint,
  width: number,
  height: number,
  margin = 120
): boolean {
  return (
    screenPoint.x >= -margin &&
    screenPoint.y >= -margin &&
    screenPoint.x <= width + margin &&
    screenPoint.y <= height + margin
  );
}
