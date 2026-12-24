/**
 * GridOverlay — the visible snap grid.
 *
 * The grid is normalised from the project's fixed coordinate origin (0, 0),
 * so it never moves when Images resize the die. The visual spacing never
 * drops below ~6 screen px (every Nth line is drawn when zoomed out) so the
 * overlay stays cheap.
 */
import { useEffect, useRef } from "react";
import type { LiveValue } from "../../lib/liveValue";
import type { Viewport } from "../../renderer/types";
import { GRID_MIN_SCREEN_STEP } from "../../lib/gridSnap";
import { getWorkspaceTheme, subscribeWorkspaceTheme } from "../../lib/workspaceTheme";

interface GridOverlayProps {
  viewportStore: LiveValue<Viewport | null>;
  /** Grid step in world pixels (µm / umPerPx or source px); 0 disables drawing. */
  gridPx: number;
  visible: boolean;
}

export function GridOverlay({
  viewportStore,
  gridPx,
  visible
}: GridOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!visible || !(gridPx > 0)) {
      canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    const draw = () => {
      const parent = canvas.parentElement;
      const vp = viewportStore.get();
      if (!parent || !vp) return;
      const w = parent.clientWidth;
      const h = parent.clientHeight;
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);

      const stepScreen = gridPx * vp.zoom;
      if (!(stepScreen > 0)) return;
      // Zoomed far out → draw every Nth line instead of a solid block.
      const stride = Math.max(1, Math.ceil(GRID_MIN_SCREEN_STEP / stepScreen));
      const stepWorld = gridPx * stride;

      const left = vp.originX;
      const right = left + w / vp.zoom;
      const top = vp.originY;
      const bottom = top + h / vp.zoom;

      const toScreenX = (x: number) => (x - vp.originX) * vp.zoom;
      const toScreenY = (y: number) => (y - vp.originY) * vp.zoom;

      // Vertical lines: world x = k·stepWorld.
      const firstI = Math.ceil(left / stepWorld);
      const lastI = Math.floor(right / stepWorld);
      const firstJ = Math.ceil(top / stepWorld);
      const lastJ = Math.floor(bottom / stepWorld);
      if (firstI > lastI && firstJ > lastJ) return;

      const theme = getWorkspaceTheme();
      ctx.lineWidth = 1;

      // Minor lines first, then every 5th line + coordinate axes on top.
      ctx.strokeStyle = theme.gridMinor;
      ctx.beginPath();
      for (let i = firstI; i <= lastI; i += 1) {
        if (i % 5 === 0) continue;
        const x = Math.round(toScreenX(i * stepWorld)) + 0.5;
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
      }
      for (let j = firstJ; j <= lastJ; j += 1) {
        if (j % 5 === 0) continue;
        const y = Math.round(toScreenY(j * stepWorld)) + 0.5;
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
      }
      ctx.stroke();

      ctx.strokeStyle = theme.gridMajor;
      ctx.beginPath();
      for (let i = firstI; i <= lastI; i += 1) {
        if (i % 5 !== 0 || i === 0) continue;
        const x = Math.round(toScreenX(i * stepWorld)) + 0.5;
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
      }
      for (let j = firstJ; j <= lastJ; j += 1) {
        if (j % 5 !== 0 || j === 0) continue;
        const y = Math.round(toScreenY(j * stepWorld)) + 0.5;
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
      }
      ctx.stroke();

      // Coordinate axes through world origin (0, 0).
      const ax = Math.round(toScreenX(0)) + 0.5;
      const ay = Math.round(toScreenY(0)) + 0.5;
      ctx.strokeStyle = theme.canvasAxis;
      ctx.beginPath();
      if (ax >= 0 && ax <= w) {
        ctx.moveTo(ax, 0);
        ctx.lineTo(ax, h);
      }
      if (ay >= 0 && ay <= h) {
        ctx.moveTo(0, ay);
        ctx.lineTo(w, ay);
      }
      ctx.stroke();
    };

    const unsubscribe = viewportStore.subscribe(draw);
    const unsubscribeTheme = subscribeWorkspaceTheme(draw);
    draw();
    return () => {
      unsubscribe();
      unsubscribeTheme();
    };
  }, [viewportStore, gridPx, visible]);

  if (!visible || !(gridPx > 0)) return null;
  return (
    <canvas
      ref={canvasRef}
      style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 19 }}
    />
  );
}
