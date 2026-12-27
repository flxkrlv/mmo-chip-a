import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode
} from "react";
import {
  WORKSPACE_DEFAULT_BACKGROUND,
  normalizeTransform,
  type WorkspaceControlPoint,
  type WorkspaceSource,
  type WorkspaceTransform
} from "shared/imageWorkspace";
import { useI18n } from "../i18n/useI18n";
import { Ic } from "../icons";
import { CONTROL_POINTS_MAX } from "../lib/registrationControlPoints";
import {
  computeTransformGizmoGeometry,
  cursorForGizmoHit,
  drawTransformGizmo,
  hitTestTransformGizmo,
  moveTransformByScreenDelta,
  pivotTransformToLocal,
  rotateTransformByPointer,
  scaleTransformToPointer,
  type GizmoScaleHandle
} from "../lib/workspaceTransformGizmo";
import {
  drawRegistrationPreview,
  fitWorkspaceViewport,
  panWorkspaceViewport,
  viewportToNative,
  zoomWorkspaceViewportAt,
  type DrawablePreviewImage,
  type WorkspaceViewport
} from "../lib/workspacePreview";
import type { WorkspaceTileManager } from "../lib/workspaceTiles";
import { NumberField } from "./NumberField";
import { useToast } from "./Toast";

const PREVIEW_FALLBACK_DIM = 512;
const GIZMO_ACCENT = "#4da3ff";
const GIZMO_PIVOT = "#ffc857";

type ManualPreviewMode = "overlay" | "sxs" | "diff";

type ManualCanvasDrag =
  | { kind: "pan"; pointerId: number; lastX: number; lastY: number }
  | {
      kind: "move";
      pointerId: number;
      start: WorkspaceTransform;
      startX: number;
      startY: number;
      viewport: WorkspaceViewport;
    }
  | {
      kind: "scale";
      pointerId: number;
      start: WorkspaceTransform;
      handle: GizmoScaleHandle;
      width: number;
      height: number;
      viewport: WorkspaceViewport;
    }
  | {
      kind: "rotate";
      pointerId: number;
      start: WorkspaceTransform;
      startPointer: { x: number; y: number };
      viewport: WorkspaceViewport;
    }
  | {
      kind: "pivot";
      pointerId: number;
      start: WorkspaceTransform;
      viewport: WorkspaceViewport;
    };

export interface ManualRegistrationModeProps {
  sources: WorkspaceSource[];
  referenceSource: WorkspaceSource | null;
  moveSource: WorkspaceSource | null;
  images: Map<string, DrawablePreviewImage>;
  tileManager: WorkspaceTileManager | null;
  tileSourceKeys: Map<string, string>;
  tileTick: number;
  transform: WorkspaceTransform;
  blend: number;
  onBlendChange: (value: number) => void;
  basePanel: ReactNode;
  autoPanel: ReactNode;
  resultBanner: ReactNode;
  spaceHeld: boolean;
  rendering: boolean;
  controlPoints: WorkspaceControlPoint[];
  resetKey: number;
  onUpdateTransform: (patch: Partial<WorkspaceTransform>) => void;
  onResetTransform: () => void;
  onInvertTransform: () => void;
  onFitToReference: () => void;
  onNudge: (dx: number, dy: number) => void;
  onApplyLiveTransform: (next: WorkspaceTransform) => void;
  onCommitTransformDrag: (start: WorkspaceTransform, end: WorkspaceTransform) => void;
  onControlPointsChange: (points: WorkspaceControlPoint[]) => void;
  onApplyControlPointFit: (
    points: WorkspaceControlPoint[]
  ) => { method: string; rms: number } | null;
  onRenderCopy: () => void;
}

function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <div
      className="m"
      style={{
        fontSize: 10.5,
        letterSpacing: 0.7,
        color: "var(--ink3)",
        marginBottom: 6
      }}
    >
      {children}
    </div>
  );
}

function displayNumber(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10000) / 10000;
}

function transformsEqual(a: WorkspaceTransform, b: WorkspaceTransform): boolean {
  const x = normalizeTransform(a);
  const y = normalizeTransform(b);
  return (
    x.dx === y.dx &&
    x.dy === y.dy &&
    x.rotationDeg === y.rotationDeg &&
    x.scale === y.scale &&
    x.pivotX === y.pivotX &&
    x.pivotY === y.pivotY &&
    x.flipX === y.flipX &&
    x.flipY === y.flipY
  );
}

/**
 * Restored pre-workbench manual registration surface: single canvas preview
 * with transform gizmo, overlay/side-by-side/difference modes, numeric
 * transform panel, control-point pairs and the classic NCC auto-align panel.
 */
export function ManualRegistrationMode({
  sources,
  referenceSource,
  moveSource,
  images,
  tileManager,
  tileSourceKeys,
  tileTick,
  transform,
  blend,
  onBlendChange,
  basePanel,
  autoPanel,
  resultBanner,
  spaceHeld,
  rendering,
  controlPoints,
  resetKey,
  onUpdateTransform,
  onResetTransform,
  onInvertTransform,
  onFitToReference,
  onNudge,
  onApplyLiveTransform,
  onCommitTransformDrag,
  onControlPointsChange,
  onApplyControlPointFit,
  onRenderCopy
}: ManualRegistrationModeProps) {
  const { t } = useI18n();
  const toast = useToast();

  const [previewMode, setPreviewMode] = useState<ManualPreviewMode>("overlay");
  const [viewport, setViewport] = useState<WorkspaceViewport>({
    scale: 1,
    offsetX: 0,
    offsetY: 0
  });
  const [canvasSize, setCanvasSize] = useState({ width: 800, height: 520 });
  const [fitNonce, setFitNonce] = useState(0);
  const [canvasCursor, setCanvasCursor] = useState("default");
  const [fitInfo, setFitInfo] = useState<{ method: string; rms: number } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<ManualCanvasDrag | null>(null);
  const transformRef = useRef(transform);
  const cpSeqRef = useRef(0);
  const measuredSizeRef = useRef<{ width: number; height: number } | null>(null);
  const fittedRef = useRef<{ key: string; nonce: number } | null>(null);

  useEffect(() => {
    transformRef.current = transform;
  }, [transform]);

  // New/loaded session resets the local preview state.
  useEffect(() => {
    setPreviewMode("overlay");
    setFitInfo(null);
    setCanvasCursor("default");
    setFitNonce((nonce) => nonce + 1);
  }, [resetKey]);

  const gizmoDims = useMemo(() => {
    if (!moveSource) return null;
    const drawable = images.get(moveSource.id);
    return drawable ? { width: drawable.width, height: drawable.height } : null;
  }, [images, moveSource]);

  const gizmoGeometry = useMemo(() => {
    if (previewMode === "sxs" || !gizmoDims) return null;
    return computeTransformGizmoGeometry(
      gizmoDims.width,
      gizmoDims.height,
      transform,
      viewport
    );
  }, [gizmoDims, previewMode, transform, viewport]);

  const fitContent = useMemo(
    () => ({
      width: Math.max(1, referenceSource?.width ?? PREVIEW_FALLBACK_DIM),
      height: Math.max(1, referenceSource?.height ?? PREVIEW_FALLBACK_DIM)
    }),
    [referenceSource]
  );

  const fitViewport = useMemo(
    () =>
      fitWorkspaceViewport(
        fitContent.width,
        fitContent.height,
        canvasSize.width,
        canvasSize.height
      ),
    [fitContent.width, fitContent.height, canvasSize.width, canvasSize.height]
  );
  const zoomPercent = Math.max(1, Math.round((viewport.scale / fitViewport.scale) * 100));

  // ---- Canvas size observer ----
  useEffect(() => {
    const element = wrapperRef.current;
    if (!element) return;
    const update = () => {
      const rect = element.getBoundingClientRect();
      const next = {
        width: Math.max(160, Math.floor(rect.width)),
        height: Math.max(160, Math.floor(rect.height))
      };
      measuredSizeRef.current = next;
      setCanvasSize((prev) =>
        prev.width === next.width && prev.height === next.height ? prev : next
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Fit the reference image into the canvas on content/session changes or
  // explicit Fit actions. Layout-only resizes keep the user's pan/zoom.
  const fitKey = `${fitContent.width}:${fitContent.height}:${referenceSource?.id ?? ""}`;
  useEffect(() => {
    const measured = measuredSizeRef.current;
    if (
      !measured ||
      measured.width !== canvasSize.width ||
      measured.height !== canvasSize.height
    ) {
      return;
    }
    const last = fittedRef.current;
    if (last && last.key === fitKey && last.nonce === fitNonce) return;
    fittedRef.current = { key: fitKey, nonce: fitNonce };
    setViewport({ ...fitViewport });
    // fitNonce lets Fit view / double-click / session reset force a re-fit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey, fitNonce, fitViewport, canvasSize.width, canvasSize.height]);

  // ---- Draw preview ----
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pixelWidth = Math.max(1, Math.round(canvasSize.width * dpr));
    const pixelHeight = Math.max(1, Math.round(canvasSize.height * dpr));
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    drawRegistrationPreview(ctx, {
      cssWidth: canvasSize.width,
      cssHeight: canvasSize.height,
      dpr,
      viewport,
      mode: previewMode,
      blend,
      background: WORKSPACE_DEFAULT_BACKGROUND,
      reference: referenceSource ? images.get(referenceSource.id) ?? null : null,
      moving: moveSource ? images.get(moveSource.id) ?? null : null,
      transform,
      tiles: tileManager,
      referenceId: referenceSource ? tileSourceKeys.get(referenceSource.id) ?? null : null,
      movingId: moveSource ? tileSourceKeys.get(moveSource.id) ?? null : null
    });
    if (gizmoGeometry && previewMode !== "sxs") {
      drawTransformGizmo(ctx, gizmoGeometry, {
        dpr,
        accent: GIZMO_ACCENT,
        pivotColor: GIZMO_PIVOT
      });
    }
  }, [
    previewMode,
    blend,
    viewport,
    transform,
    referenceSource,
    moveSource,
    images,
    canvasSize,
    gizmoGeometry,
    tileManager,
    tileSourceKeys,
    tileTick
  ]);

  // ---- Wheel zoom (non-passive) ----
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (event: WheelEvent) => {
      if (previewMode === "sxs") return;
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const anchor = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      setViewport((current) => zoomWorkspaceViewportAt(current, anchor, factor));
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [previewMode]);

  // Reset the hover cursor when the preview mode changes.
  useEffect(() => {
    setCanvasCursor(previewMode !== "sxs" ? "default" : "grab");
  }, [previewMode]);

  // ---- Canvas pointer tools: layer gizmo + pan ----
  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      const canvas = event.currentTarget;
      const rect = canvas.getBoundingClientRect();
      const cssPoint = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const panIntent = event.button === 1 || (event.button === 0 && spaceHeld);
      if (panIntent) {
        event.preventDefault();
        canvas.focus({ preventScroll: true });
        canvas.setPointerCapture(event.pointerId);
        dragRef.current = {
          kind: "pan",
          pointerId: event.pointerId,
          lastX: event.clientX,
          lastY: event.clientY
        };
        setCanvasCursor("grabbing");
        return;
      }
      if (event.button !== 0) return;
      canvas.focus({ preventScroll: true });
      if (previewMode === "sxs" || !gizmoDims) return;
      const start = transformRef.current;
      const geometry = computeTransformGizmoGeometry(
        gizmoDims.width,
        gizmoDims.height,
        start,
        viewport
      );
      const hit = hitTestTransformGizmo(cssPoint, geometry);
      if (!hit) return;
      event.preventDefault();
      canvas.setPointerCapture(event.pointerId);
      if (hit.kind === "body") {
        dragRef.current = {
          kind: "move",
          pointerId: event.pointerId,
          start,
          startX: event.clientX,
          startY: event.clientY,
          viewport
        };
        setCanvasCursor("move");
      } else if (hit.kind === "handle") {
        dragRef.current = {
          kind: "scale",
          pointerId: event.pointerId,
          start,
          handle: hit.handle,
          width: gizmoDims.width,
          height: gizmoDims.height,
          viewport
        };
      } else if (hit.kind === "rotate") {
        dragRef.current = {
          kind: "rotate",
          pointerId: event.pointerId,
          start,
          startPointer: viewportToNative(cssPoint, viewport),
          viewport
        };
        setCanvasCursor("grabbing");
      } else {
        dragRef.current = {
          kind: "pivot",
          pointerId: event.pointerId,
          start,
          viewport
        };
        setCanvasCursor("crosshair");
      }
    },
    [gizmoDims, previewMode, spaceHeld, viewport]
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) {
        if (previewMode !== "sxs" && gizmoDims) {
          const rect = event.currentTarget.getBoundingClientRect();
          const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
          const geometry = computeTransformGizmoGeometry(
            gizmoDims.width,
            gizmoDims.height,
            transformRef.current,
            viewport
          );
          const hit = hitTestTransformGizmo(point, geometry);
          const current = transformRef.current;
          const nextCursor = cursorForGizmoHit(
            hit,
            current.rotationDeg,
            current.flipX,
            current.flipY
          );
          setCanvasCursor((cursor) => (cursor === nextCursor ? cursor : nextCursor));
        }
        return;
      }
      if (drag.kind === "pan") {
        const dx = event.clientX - drag.lastX;
        const dy = event.clientY - drag.lastY;
        drag.lastX = event.clientX;
        drag.lastY = event.clientY;
        setViewport((current) => panWorkspaceViewport(current, dx, dy));
        return;
      }
      const rect = event.currentTarget.getBoundingClientRect();
      const cssPoint = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const pointerNative = viewportToNative(cssPoint, drag.viewport);
      if (drag.kind === "move") {
        onApplyLiveTransform(
          moveTransformByScreenDelta(
            drag.start,
            event.clientX - drag.startX,
            event.clientY - drag.startY,
            drag.viewport,
            event.shiftKey
          )
        );
      } else if (drag.kind === "scale") {
        onApplyLiveTransform(
          scaleTransformToPointer(
            drag.start,
            drag.handle,
            drag.width,
            drag.height,
            pointerNative
          )
        );
      } else if (drag.kind === "rotate") {
        const snapDeg = event.ctrlKey || event.metaKey ? 15 : 0;
        onApplyLiveTransform(
          rotateTransformByPointer(drag.start, drag.startPointer, pointerNative, snapDeg)
        );
      } else {
        onApplyLiveTransform(pivotTransformToLocal(drag.start, pointerNative));
      }
    },
    [gizmoDims, onApplyLiveTransform, previewMode, viewport]
  );

  const onPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      dragRef.current = null;
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Pointer capture may already be gone after cancel/blur.
      }
      if (drag.kind !== "pan") {
        const end = transformRef.current;
        if (!transformsEqual(drag.start, end)) {
          onCommitTransformDrag(drag.start, end);
        }
      }
      setCanvasCursor(
        spaceHeld ? "grab" : previewMode !== "sxs" ? "default" : "grab"
      );
    },
    [onCommitTransformDrag, previewMode, spaceHeld]
  );

  // ---- Control points ----
  const addControlPoint = useCallback(() => {
    if (controlPoints.length >= CONTROL_POINTS_MAX) {
      toast.warning(
        t("workspace:toasts.controlPointLimit"),
        t("workspace:toasts.controlPointLimitDetail", { max: CONTROL_POINTS_MAX })
      );
      return;
    }
    const id = `cp-manual-${Date.now().toString(36)}-${++cpSeqRef.current}`;
    onControlPointsChange([
      ...controlPoints,
      {
        id,
        role: "fit",
        ref: {
          x: (referenceSource?.width ?? 0) / 2,
          y: (referenceSource?.height ?? 0) / 2
        },
        move: {
          x: (moveSource?.width ?? 0) / 2,
          y: (moveSource?.height ?? 0) / 2
        }
      }
    ]);
    setFitInfo(null);
  }, [controlPoints, moveSource, onControlPointsChange, referenceSource, toast, t]);

  const updateControlPoint = useCallback(
    (id: string, role: "ref" | "move", axis: "x" | "y", value: number) => {
      onControlPointsChange(
        controlPoints.map((point) => {
          if (point.id !== id) return point;
          const updated = { ...point[role], [axis]: value };
          return role === "ref" ? { ...point, ref: updated } : { ...point, move: updated };
        })
      );
    },
    [controlPoints, onControlPointsChange]
  );

  const removeControlPoint = useCallback(
    (id: string) => {
      onControlPointsChange(controlPoints.filter((point) => point.id !== id));
      setFitInfo(null);
    },
    [controlPoints, onControlPointsChange]
  );

  const fitControlPoints = useCallback(() => {
    const result = onApplyControlPointFit(controlPoints);
    if (!result) {
      toast.warning(t("workspace:toasts.noControlPoints"), t("workspace:toasts.noControlPointsDetail"));
      return;
    }
    setFitInfo(result);
    toast.success(
      t("workspace:toasts.transformFitted"),
      t("workspace:toasts.transformFittedDetail", {
        method: result.method,
        rms: result.rms.toFixed(3)
      })
    );
  }, [controlPoints, onApplyControlPointFit, toast, t]);

  return (
    <>
      <section
        style={{
          flex: "1 1 auto",
          minWidth: 0,
          minHeight: 0,
          display: "flex",
          flexDirection: "column"
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
            padding: "6px 10px",
            borderBottom: "1px solid var(--l1)",
            flex: "0 0 auto"
          }}
        >
          <div className="row" style={{ gap: 0 }}>
            {(["overlay", "sxs", "diff"] as const).map((item) => (
              <button
                key={item}
                className={"btn sm" + (previewMode === item ? " on" : "")}
                onClick={() => setPreviewMode(item)}
              >
                {item === "overlay"
                  ? t("workspace:preview.modeOverlay")
                  : item === "sxs"
                    ? t("workspace:preview.modeSxs")
                    : t("workspace:preview.modeDiff")}
              </button>
            ))}
          </div>
          <label className="row m" style={{ fontSize: 10, color: "var(--ink3)", gap: 4 }}>
            {t("workspace:preview.movingOpacity")}
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={blend}
              onChange={(event) => onBlendChange(Number(event.target.value))}
              style={{ width: 110, padding: 0, border: 0, background: "transparent" }}
            />
            <span style={{ color: "var(--ink2)", width: 34 }}>{Math.round(blend * 100)}%</span>
          </label>
          <div style={{ flex: 1 }} />
          <button
            className="btn sm"
            onClick={() => setFitNonce((n) => n + 1)}
            title={t("workspace:preview.fitViewTitle")}
          >
            {Ic.fit} {t("workspace:preview.fitView")}
          </button>
          <span className="m" style={{ fontSize: 10, color: "var(--ink3)", width: 42, textAlign: "right" }}>
            {zoomPercent}%
          </span>
        </div>

        <div
          ref={wrapperRef}
          style={{
            position: "relative",
            flex: "1 1 auto",
            minHeight: 180,
            background: WORKSPACE_DEFAULT_BACKGROUND,
            overflow: "hidden"
          }}
        >
          <canvas
            ref={canvasRef}
            className="registration-canvas"
            data-testid="registration-manual-canvas"
            tabIndex={0}
            aria-label={t("workspace:preview.aria")}
            style={{
              width: "100%",
              height: "100%",
              display: "block",
              outline: "none",
              cursor: spaceHeld ? "grab" : canvasCursor,
              touchAction: "none"
            }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onMouseDown={(event) => {
              if (event.button === 1) event.preventDefault();
            }}
            onDoubleClick={() => setFitNonce((n) => n + 1)}
          />

          <div
            style={{
              position: "absolute",
              top: 8,
              left: 10,
              display: "flex",
              gap: 6,
              pointerEvents: "none"
            }}
          >
            <span className="chip dark">{t("workspace:preview.chipRegistration")}</span>
            <span className="chip dark">
              {previewMode === "overlay"
                ? t("workspace:preview.modeOverlay")
                : previewMode === "sxs"
                  ? t("workspace:preview.modeSxs")
                  : t("workspace:preview.modeDiff")}
            </span>
            {referenceSource && moveSource && (
              <span className="chip dark">
                {referenceSource.name} / {moveSource.name}
              </span>
            )}
          </div>
          <div
            className="m"
            style={{
              position: "absolute",
              bottom: 8,
              right: 10,
              fontSize: 10,
              color: "#cfcbc0",
              background: "rgba(18,18,20,0.72)",
              border: "1px solid rgba(255,255,255,0.08)",
              borderRadius: 3,
              padding: "2px 6px",
              pointerEvents: "none"
            }}
          >
            {t("workspace:preview.hintRegistration", { zoom: zoomPercent })}
          </div>

          {sources.length === 0 && (
            <div
              style={{
                position: "absolute",
                inset: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                pointerEvents: "none"
              }}
            >
              <div
                className="m"
                style={{
                  fontSize: 11,
                  color: "#8d8a82",
                  background: "rgba(18,18,20,0.78)",
                  border: "1px solid rgba(255,255,255,0.09)",
                  borderRadius: 3,
                  padding: "10px 14px",
                  textAlign: "center",
                  lineHeight: 1.7
                }}
              >
                {t("workspace:preview.emptyLead")}
                <br />
                {t("workspace:preview.emptyRegistration")}
              </div>
            </div>
          )}

          {sources.length > 0 && (!referenceSource || !moveSource) && (
            <div
              className="m"
              style={{
                position: "absolute",
                left: 10,
                bottom: 10,
                fontSize: 10,
                color: "#e5c07b",
                background: "rgba(18,18,20,0.82)",
                border: "1px solid rgba(255,255,255,0.09)",
                borderRadius: 3,
                padding: "4px 7px",
                pointerEvents: "none"
              }}
            >
              {t("workspace:preview.assignHint")}
            </div>
          )}
        </div>

        {resultBanner}
      </section>

      <aside
        className="registration-sidebar"
        aria-label={t("workspace:workbench.controls.sidebarAria")}
      >
        <div style={{ marginBottom: 12 }}>
          <SectionTitle>{t("workspace:registration.transformTitle")}</SectionTitle>
          {basePanel}
        </div>

        <div style={{ marginBottom: 12 }}>
          <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
            <SectionTitle>
              {t("workspace:registration.controlPoints", { count: controlPoints.length })}
            </SectionTitle>
            <button
              className="btn sm"
              onClick={addControlPoint}
              disabled={controlPoints.length >= CONTROL_POINTS_MAX}
            >
              {Ic.plus} {t("workspace:registration.addPair")}
            </button>
          </div>
          {controlPoints.length === 0 && (
            <div className="m" style={{ fontSize: 10, color: "var(--ink3)", lineHeight: 1.6, marginBottom: 6 }}>
              {t("workspace:registration.controlPointsEmpty")}
            </div>
          )}
          {controlPoints.map((point, index) => (
            <div
              key={point.id}
              style={{
                border: "1px solid var(--l1)",
                borderRadius: 3,
                padding: 6,
                marginBottom: 6,
                background: "var(--card)"
              }}
            >
              <div className="row" style={{ justifyContent: "space-between", marginBottom: 4 }}>
                <span className="m" style={{ fontSize: 10, color: "var(--ink3)" }}>
                  {t("workspace:registration.pair", { index: index + 1 })}
                </span>
                <button
                  className="btn ghost sm"
                  onClick={() => removeControlPoint(point.id)}
                  title={t("workspace:registration.removeControlPoint")}
                >
                  {Ic.trash}
                </button>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 }}>
                <NumberField
                  stacked
                  label={t("workspace:registration.moveX")}
                  value={displayNumber(point.move.x)}
                  onChange={(value) => updateControlPoint(point.id, "move", "x", value)}
                  width={112}
                />
                <NumberField
                  stacked
                  label={t("workspace:registration.moveY")}
                  value={displayNumber(point.move.y)}
                  onChange={(value) => updateControlPoint(point.id, "move", "y", value)}
                  width={112}
                />
                <NumberField
                  stacked
                  label={t("workspace:registration.refX")}
                  value={displayNumber(point.ref.x)}
                  onChange={(value) => updateControlPoint(point.id, "ref", "x", value)}
                  width={112}
                />
                <NumberField
                  stacked
                  label={t("workspace:registration.refY")}
                  value={displayNumber(point.ref.y)}
                  onChange={(value) => updateControlPoint(point.id, "ref", "y", value)}
                  width={112}
                />
              </div>
            </div>
          ))}
          <button
            className="btn sm"
            onClick={fitControlPoints}
            disabled={controlPoints.length === 0}
            style={{ width: "100%", justifyContent: "center" }}
          >
            {t("workspace:registration.fitFromPoints")}
          </button>
          {fitInfo && (
            <div className="m" style={{ fontSize: 10, color: "var(--ink2)", marginTop: 5 }}>
              {t("workspace:registration.fitted", {
                method: fitInfo.method,
                rms: fitInfo.rms.toFixed(3)
              })}
            </div>
          )}
        </div>

        <div style={{ marginBottom: 12 }}>
          <SectionTitle>{t("workspace:registration.autoTitle")}</SectionTitle>
          {autoPanel}
        </div>

        <div>
          <SectionTitle>{t("workspace:registration.output")}</SectionTitle>
          <button
            className="btn accent"
            onClick={onRenderCopy}
            disabled={rendering || !moveSource}
            style={{ width: "100%", justifyContent: "center" }}
          >
            {Ic.download}{" "}
            {rendering
              ? t("workspace:registration.rendering")
              : t("workspace:registration.saveRegisteredCopy")}
          </button>
          <div className="m" style={{ fontSize: 9.5, color: "var(--ink3)", marginTop: 5, lineHeight: 1.6 }}>
            {t("workspace:registration.outputNote")}
          </div>
        </div>
      </aside>
    </>
  );
}
