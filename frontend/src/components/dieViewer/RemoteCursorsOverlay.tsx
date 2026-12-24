/**
 * RemoteCursorsOverlay — ephemeral collaborator cursors in the Die Viewer.
 *
 * Subscribes to cursor messages for the current die on the shared WS,
 * transforms world/project coordinates through the live viewport (so
 * pan/zoom updates immediately without new network traffic), and expires
 * stale cursors after REMOTE_CURSOR_TTL_MS. Purely presentational: cursor
 * state never touches annotations, rev, undo or the project.
 */
import { useEffect, useRef } from "react";
import { subscribeToDie, sendCursorLeave } from "../../api/annotationsWebSocket";
import {
  useRemoteCursors,
  ingestRemoteCursor,
  clearRemoteCursorsForDie
} from "../../state/remoteCursors";
import {
  cursorToScreen,
  isCursorNearViewport,
  REMOTE_CURSOR_PRUNE_MS
} from "../../lib/remoteCursors";
import { userColor } from "../../lib/userColor";
import type { LiveValue } from "../../lib/liveValue";
import type { Viewport } from "../../renderer/types";
import { getWorkspaceTheme, subscribeWorkspaceTheme } from "../../lib/workspaceTheme";

interface RemoteCursorsOverlayProps {
  dieId: string;
  viewportStore: LiveValue<Viewport | null>;
  visible: boolean;
}

const FONT = "11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const LABEL_MAX = 24;

export function RemoteCursorsOverlay({
  dieId,
  viewportStore,
  visible
}: RemoteCursorsOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!dieId) return;
    const unsub = subscribeToDie(dieId, (msg) => {
      if (msg.type === "cursor:move" || msg.type === "cursor:leave") {
        ingestRemoteCursor(dieId, msg);
      }
    });
    return () => {
      unsub();
      sendCursorLeave(dieId);
      clearRemoteCursorsForDie(dieId);
    };
  }, [dieId]);

  useEffect(() => {
    if (!visible || !dieId) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    const draw = () => {
      const parent = canvas.parentElement;
      const vp = viewportStore.get();
      if (!parent || !vp) return;
      const width = parent.clientWidth;
      const height = parent.clientHeight;
      if (width <= 0 || height <= 0) return;
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, width, height);

      useRemoteCursors.getState().pruneExpired(Date.now());
      const cursors = useRemoteCursors.getState().byDie[dieId];
      if (!cursors) return;
      const theme = getWorkspaceTheme();
      ctx.font = FONT;
      ctx.textBaseline = "alphabetic";
      for (const cursor of Object.values(cursors)) {
        const screen = cursorToScreen(cursor, vp);
        if (!isCursorNearViewport(screen, width, height)) continue;
        const color = userColor(cursor.userId);
        ctx.save();
        ctx.translate(screen.x, screen.y);

        // Pointer arrow with dark outline so it reads on any die image.
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(0, 14);
        ctx.lineTo(4.2, 10.4);
        ctx.lineTo(7.6, 17);
        ctx.lineTo(10.2, 15.7);
        ctx.lineTo(6.8, 9.4);
        ctx.lineTo(12, 9.4);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.strokeStyle = theme.dataLabelStroke;
        ctx.lineWidth = 1;
        ctx.fill();
        ctx.stroke();

        const label =
          cursor.username.length > LABEL_MAX
            ? `${cursor.username.slice(0, LABEL_MAX - 1)}…`
            : cursor.username;
        const textWidth = ctx.measureText(label).width;
        const labelX = 14;
        const labelY = -3;
        ctx.fillStyle = theme.dataLabelBg;
        ctx.fillRect(labelX, labelY, textWidth + 8, 15);
        ctx.fillStyle = color;
        ctx.fillText(label, labelX + 4, labelY + 11);
        ctx.restore();
      }
    };

    const unsubscribeViewport = viewportStore.subscribe(draw);
    const unsubscribeStore = useRemoteCursors.subscribe(draw);
    const unsubscribeTheme = subscribeWorkspaceTheme(draw);
    const pruneTimer = window.setInterval(() => {
      useRemoteCursors.getState().pruneExpired(Date.now());
    }, REMOTE_CURSOR_PRUNE_MS);
    const observer =
      typeof ResizeObserver !== "undefined" && canvas.parentElement
        ? new ResizeObserver(draw)
        : null;
    if (observer && canvas.parentElement) observer.observe(canvas.parentElement);
    draw();

    return () => {
      unsubscribeViewport();
      unsubscribeStore();
      unsubscribeTheme();
      observer?.disconnect();
      window.clearInterval(pruneTimer);
    };
  }, [dieId, viewportStore, visible]);

  if (!visible) return null;
  return (
    <canvas
      ref={canvasRef}
      style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 30 }}
    />
  );
}
