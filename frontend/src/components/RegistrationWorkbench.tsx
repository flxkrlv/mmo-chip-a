import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode
} from "react";
import {
  applyRegistrationModel,
  defaultModelSpec,
  invertRegistrationModel,
  legacySimilarityFromTransform,
  normalizeModelSpec,
  REGISTRATION_MODEL_KINDS,
  sampleDeformationGrid,
  type ControlPointRole,
  type RegistrationModel,
  type RegistrationModelKind,
  type RegistrationModelSpec
} from "shared/registration";
import {
  normalizeExportConfig,
  normalizeRegistrationDisplay,
  normalizeTransform,
  WORKSPACE_MAX_OUTPUT_EDGE,
  WORKSPACE_MAX_OUTPUT_PIXELS,
  type WorkspaceAppliedRegistration,
  type WorkspaceComparisonMode,
  type WorkspaceControlPoint,
  type WorkspaceExportConfig,
  type WorkspacePoint,
  type WorkspaceRegistration,
  type WorkspaceRegistrationDisplay,
  type WorkspaceSource,
  type WorkspaceSplitNavigationMode,
  type WorkspaceTransform
} from "shared/imageWorkspace";
import { useI18n } from "../i18n/useI18n";
import { Ic } from "../icons";
import { eventKey } from "../lib/hotkeys";
import { shouldIgnoreShortcut } from "../lib/keyboard";
import {
  blinkShowAfter,
  comparisonPaneLayout,
  displayFilterString,
  drawRegistrationComparison,
  swipeSplitX,
  type ComparisonLayer
} from "../lib/registrationComparison";
import {
  CONTROL_POINT_ROLES,
  CONTROL_POINTS_MAX,
  cloneControlPoint,
  downloadTextFile,
  filterControlPoints,
  mergeControlPoints,
  nudgeControlPoint,
  parseControlPointsCsv,
  parseControlPointsJson,
  serializeControlPointsCsv,
  serializeControlPointsJson,
  setControlPointRole,
  sortControlPoints,
  updateControlPointCoords,
  type ControlPointSortKey
} from "../lib/registrationControlPoints";
import {
  DEFERRED_PREVIEW_MAX_EDGE,
  DeformedPreviewEngine,
  rasterizePreviewImage
} from "../lib/registrationPreview";
import {
  cloneWorkbenchSnapshot,
  compareRegistrationModels,
  compareSpecsEqual,
  createRegistrationDraft,
  defaultCompareModelSpecs,
  deformationRenderKey,
  draftToApplied,
  estimateRegistrationOutput,
  isDraftStale,
  minimumFitPoints,
  resolveActiveRegistration,
  type ActiveRegistration,
  type RegistrationDraft,
  type WorkbenchSnapshot
} from "../lib/registrationWorkbench";
import {
  fitWorkspaceViewport,
  nativeToViewport,
  panWorkspaceViewport,
  viewportToNative,
  zoomWorkspaceViewportAt,
  type DrawablePreviewImage,
  type WorkspaceViewport
} from "../lib/workspacePreview";
import type { WorkspaceTileManager } from "../lib/workspaceTiles";
import { NumberField } from "./NumberField";
import { useToast } from "./Toast";

export interface RegistrationWorkbenchSummary {
  source: ActiveRegistration["source"];
  modelKind: RegistrationModelKind;
  fitRms: number;
  rmse: number;
  checkRms: number | null;
  checkCount: number;
  pointCount: number;
  draftStale: boolean;
  appliedStale: boolean;
  hasDraft: boolean;
  hasApplied: boolean;
}

export interface RegistrationWorkbenchHandle {
  getSnapshot(): WorkbenchSnapshot;
  undo(): boolean;
  redo(): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
  handleKeyDown(event: KeyboardEvent): boolean;
  handleKeyUp(event: KeyboardEvent): void;
  handleBlur(): void;
}

export interface RegistrationWorkbenchProps {
  sources: WorkspaceSource[];
  referenceSource: WorkspaceSource | null;
  moveSource: WorkspaceSource | null;
  images: Map<string, DrawablePreviewImage>;
  tileManager: WorkspaceTileManager | null;
  tileSourceKeys: Map<string, string>;
  tileTick: number;
  baseTransform: WorkspaceTransform;
  seed: { token: number; snapshot: WorkbenchSnapshot };
  busy: boolean;
  rendering: boolean;
  basePanel: ReactNode;
  autoPanel: ReactNode;
  resultBanner: ReactNode;
  onStateChange: (snapshot: WorkbenchSnapshot) => void;
  onSummaryChange: (summary: RegistrationWorkbenchSummary | null) => void;
  onHistoryChange: (state: { canUndo: boolean; canRedo: boolean }) => void;
  onRenderCopy: (snapshot: WorkbenchSnapshot) => void;
}

type PaneKey = "ref" | "move" | "compare";
type Side = "ref" | "move";
type PlacePending = { ref?: WorkspacePoint; move?: WorkspacePoint };
type ViewMode = "split" | "compare";

interface WorkbenchData {
  controlPoints: WorkspaceControlPoint[];
  registration: WorkspaceRegistration;
  exportConfig: WorkspaceExportConfig;
  draft: RegistrationDraft | null;
}

interface HistoryEntry {
  controlPoints: WorkspaceControlPoint[];
  appliedModel: WorkspaceAppliedRegistration | null;
}

interface PreviewState {
  key: string | null;
  status: "idle" | "loading" | "ready" | "error";
  width: number;
  height: number;
  error?: string;
}

type WorkbenchDrag =
  | {
      kind: "pan";
      pane: PaneKey;
      pointerId: number;
      lastX: number;
      lastY: number;
      moved: boolean;
      clearSelection: boolean;
    }
  | {
      kind: "marker";
      pane: PaneKey;
      pointerId: number;
      id: string;
      side: "ref" | "move" | "mapped";
      startPoints: WorkspaceControlPoint[];
      startApplied: WorkspaceAppliedRegistration | null;
      model: RegistrationModel | null;
      offsetX: number;
      offsetY: number;
      moved: boolean;
    }
  | {
      kind: "divider";
      pane: "compare";
      pointerId: number;
      moved: boolean;
    };

const ROLE_COLORS: Record<ControlPointRole, string> = {
  fit: "#4da3ff",
  check: "#7bd88f",
  disabled: "#8d8a82"
};
const SELECTED_COLOR = "#ffc857";
const HOVER_COLOR = "#ffffff";
const MARKER_HIT_RADIUS = 10;
const PANE_BACKGROUND = "#121214";
const COMPARE_MODES: WorkspaceComparisonMode[] = [
  "overlay",
  "difference",
  "sideBySide",
  "checkerboard",
  "swipe",
  "blink",
  "beforeAfter"
];
const PRESET_BACKGROUNDS = ["#121214", "#000000", "#ffffff"];

function roleOf(point: WorkspaceControlPoint): ControlPointRole {
  return point.role === "check" || point.role === "disabled" ? point.role : "fit";
}

function samePoint(a: WorkspacePoint | undefined | null, b: WorkspacePoint | undefined | null): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;
}

function sameControlPoints(a: WorkspaceControlPoint[], b: WorkspaceControlPoint[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x.id !== y.id || roleOf(x) !== roleOf(y)) return false;
    if (!samePoint(x.ref, y.ref) || !samePoint(x.move, y.move)) return false;
  }
  return true;
}

function cloneHistoryEntry(data: Pick<WorkbenchData, "controlPoints" | "registration">): HistoryEntry {
  return {
    controlPoints: data.controlPoints.map(cloneControlPoint),
    appliedModel: data.registration.appliedModel
      ? {
          ...data.registration.appliedModel,
          spec: normalizeModelSpec(data.registration.appliedModel.spec),
          fitPointIds: [...data.registration.appliedModel.fitPointIds],
          model: JSON.parse(JSON.stringify(data.registration.appliedModel.model)) as RegistrationModel
        }
      : null
  };
}

function dataFromSnapshot(snapshot: WorkbenchSnapshot): WorkbenchData {
  const cloned = cloneWorkbenchSnapshot(snapshot);
  return {
    controlPoints: cloned.controlPoints,
    registration: cloned.registration,
    exportConfig: cloned.exportConfig,
    draft: cloned.draft
  };
}

function finiteDims(source: WorkspaceSource | null, image: DrawablePreviewImage | null): { width: number; height: number } {
  const width = source ? source.width ?? image?.width ?? 0 : 0;
  const height = source ? source.height ?? image?.height ?? 0 : 0;
  if (width > 0 && height > 0) return { width, height };
  if (image && image.width > 0 && image.height > 0) return { width: image.width, height: image.height };
  return { width: 0, height: 0 };
}

function clampText(value: number): string {
  if (!Number.isFinite(value)) return "\u221e";
  return (Math.round(value * 1000) / 1000).toString();
}

function drawLabel(ctx: CanvasRenderingContext2D, text: string, x: number, y: number): void {
  ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textAlign = "left";
  ctx.textBaseline = "bottom";
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = "rgba(10,10,12,0.85)";
  ctx.strokeText(text, x + 6, y - 6);
  ctx.fillStyle = "rgba(255,255,255,0.95)";
  ctx.fillText(text, x + 6, y - 6);
}

function drawCircleMarker(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  color: string,
  selected: boolean,
  hovered: boolean,
  label: string
): void {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, 5, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = "rgba(8,8,10,0.9)";
  ctx.stroke();
  if (hovered && !selected) {
    ctx.beginPath();
    ctx.arc(x, y, 8.5, 0, Math.PI * 2);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = HOVER_COLOR;
    ctx.stroke();
  }
  if (selected) {
    ctx.beginPath();
    ctx.arc(x, y, 9.5, 0, Math.PI * 2);
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = SELECTED_COLOR;
    ctx.stroke();
  }
  drawLabel(ctx, label, x, y);
  ctx.restore();
}

function drawDiamondMarker(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  color: string,
  selected: boolean,
  hovered: boolean,
  label: string
): void {
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x, y - 6);
  ctx.lineTo(x + 6, y);
  ctx.lineTo(x, y + 6);
  ctx.lineTo(x - 6, y);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = "rgba(8,8,10,0.9)";
  ctx.stroke();
  if (hovered && !selected) {
    ctx.beginPath();
    ctx.moveTo(x, y - 10);
    ctx.lineTo(x + 10, y);
    ctx.lineTo(x, y + 10);
    ctx.lineTo(x - 10, y);
    ctx.closePath();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = HOVER_COLOR;
    ctx.stroke();
  }
  if (selected) {
    ctx.beginPath();
    ctx.arc(x, y, 10.5, 0, Math.PI * 2);
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = SELECTED_COLOR;
    ctx.stroke();
  }
  drawLabel(ctx, label, x, y);
  ctx.restore();
}

function drawPendingCrosshair(ctx: CanvasRenderingContext2D, x: number, y: number): void {
  ctx.save();
  ctx.strokeStyle = SELECTED_COLOR;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(x - 12, y);
  ctx.lineTo(x + 12, y);
  ctx.moveTo(x, y - 12);
  ctx.lineTo(x, y + 12);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y, 6, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function clipX(ctx: CanvasRenderingContext2D, clip: { x0: number; x1: number } | null, height: number): void {
  if (!clip) return;
  ctx.beginPath();
  ctx.rect(clip.x0, 0, Math.max(0, clip.x1 - clip.x0), height);
  ctx.clip();
}

function paintNativePane(
  ctx: CanvasRenderingContext2D,
  cssW: number,
  cssH: number,
  dpr: number,
  viewport: WorkspaceViewport,
  image: DrawablePreviewImage | null,
  width: number,
  height: number,
  tiles: WorkspaceTileManager | null,
  sourceKey: string | null,
  filter: string
): void {
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  ctx.fillStyle = PANE_BACKGROUND;
  ctx.fillRect(0, 0, cssW, cssH);
  if (image && width > 0 && height > 0) {
    ctx.save();
    if (filter) ctx.filter = filter;
    ctx.translate(viewport.offsetX, viewport.offsetY);
    ctx.scale(viewport.scale, viewport.scale);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image.image, 0, 0, width, height);
    ctx.restore();
    ctx.restore();
    if (tiles && sourceKey) {
      ctx.save();
      if (filter) ctx.filter = filter;
      tiles.draw(ctx, {
        sourceId: sourceKey,
        width,
        height,
        cssWidth: cssW,
        cssHeight: cssH,
        dpr,
        viewport
      });
      ctx.restore();
    }
  } else {
    ctx.restore();
  }
}

function drawSplitAnnotations(
  ctx: CanvasRenderingContext2D,
  cssW: number,
  cssH: number,
  dpr: number,
  pane: "ref" | "move",
  viewport: WorkspaceViewport,
  points: WorkspaceControlPoint[],
  hiddenIds: Set<string>,
  selectedId: string | null,
  hoverId: string | null,
  display: WorkspaceRegistrationDisplay,
  active: ActiveRegistration,
  moveWidth: number,
  moveHeight: number,
  pending: PlacePending | null
): void {
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const showMarkers = display.showMarkers;
  if (showMarkers) {
    points.forEach((point, index) => {
      if (hiddenIds.has(point.id)) return;
      const native = pane === "ref" ? point.ref : point.move;
      const screen = nativeToViewport(native, viewport);
      const selected = selectedId === point.id;
      const hovered = hoverId === point.id;
      const color = ROLE_COLORS[roleOf(point)];
      if (pane === "ref") {
        drawCircleMarker(ctx, screen.x, screen.y, color, selected, hovered, String(index + 1));
      } else {
        drawDiamondMarker(ctx, screen.x, screen.y, color, selected, hovered, String(index + 1));
      }
    });
  }
  if (pane === "ref" && display.showGrid && moveWidth > 0 && moveHeight > 0) {
    const grid = sampleDeformationGrid(
      active.model,
      moveWidth,
      moveHeight,
      display.gridColumns,
      display.gridRows
    );
    ctx.save();
    ctx.strokeStyle = "rgba(77,163,255,0.55)";
    ctx.lineWidth = 1;
    for (const line of grid.lines) {
      ctx.beginPath();
      let penDown = false;
      for (const point of line) {
        if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
          penDown = false;
          continue;
        }
        const screen = nativeToViewport(point, viewport);
        if (!penDown) {
          ctx.moveTo(screen.x, screen.y);
          penDown = true;
        } else {
          ctx.lineTo(screen.x, screen.y);
        }
      }
      ctx.stroke();
    }
    ctx.restore();
  }
  if (pane === "ref" && display.showResiduals) {
    ctx.save();
    for (const residual of active.stats.residuals) {
      if (hiddenIds.has(residual.id)) continue;
      if (!residual.mapped) continue;
      if (!Number.isFinite(residual.mapped.x) || !Number.isFinite(residual.mapped.y)) continue;
      const from = nativeToViewport(residual.mapped, viewport);
      const to = nativeToViewport(residual.ref, viewport);
      ctx.strokeStyle = "rgba(255,107,107,0.9)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(to.x, to.y, 2, 0, Math.PI * 2);
      ctx.fillStyle = "#ff6b6b";
      ctx.fill();
    }
    ctx.restore();
  }
  const pendingPoint = pending ? (pane === "ref" ? pending.ref : pending.move) : undefined;
  if (pendingPoint) {
    const screen = nativeToViewport(pendingPoint, viewport);
    drawPendingCrosshair(ctx, screen.x, screen.y);
  }
  ctx.restore();
}

interface CompareGeometry {
  refVp: WorkspaceViewport;
  mappedVp: WorkspaceViewport;
  refClip: { x0: number; x1: number } | null;
  mappedClip: { x0: number; x1: number } | null;
  baseClip: { x0: number; x1: number } | null;
  dividerX: number | null;
}

function compareGeometry(
  cssW: number,
  cssH: number,
  viewport: WorkspaceViewport,
  mode: WorkspaceComparisonMode,
  swipePosition: number,
  contentWidth: number,
  contentHeight: number
): CompareGeometry {
  if (mode === "sideBySide") {
    const layout = comparisonPaneLayout(
      cssW,
      cssH,
      Math.max(1, contentWidth),
      Math.max(1, contentHeight)
    );
    const leftEnd = Math.max(0, layout.splitX - layout.gap / 2);
    const rightStart = layout.splitX + layout.gap / 2;
    return {
      refVp: layout.left,
      mappedVp: layout.right,
      refClip: { x0: 0, x1: leftEnd },
      mappedClip: { x0: rightStart, x1: cssW },
      baseClip: null,
      dividerX: layout.splitX
    };
  }
  if (mode === "swipe") {
    const split = swipeSplitX(cssW, swipePosition);
    return {
      refVp: viewport,
      mappedVp: viewport,
      refClip: { x0: 0, x1: split },
      mappedClip: { x0: split, x1: cssW },
      baseClip: null,
      dividerX: split
    };
  }
  if (mode === "beforeAfter") {
    const split = swipeSplitX(cssW, swipePosition);
    return {
      refVp: viewport,
      mappedVp: viewport,
      refClip: { x0: split, x1: cssW },
      mappedClip: { x0: split, x1: cssW },
      baseClip: { x0: 0, x1: split },
      dividerX: split
    };
  }
  return {
    refVp: viewport,
    mappedVp: viewport,
    refClip: null,
    mappedClip: null,
    baseClip: null,
    dividerX: null
  };
}

function drawCompareAnnotations(
  ctx: CanvasRenderingContext2D,
  cssW: number,
  cssH: number,
  dpr: number,
  geometry: CompareGeometry,
  active: ActiveRegistration,
  baseTransform: WorkspaceTransform,
  points: WorkspaceControlPoint[],
  hiddenIds: Set<string>,
  selectedId: string | null,
  hoverId: string | null,
  display: WorkspaceRegistrationDisplay,
  moveWidth: number,
  moveHeight: number
): void {
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  if (display.showMarkers) {
    const drawRefs = (clip: { x0: number; x1: number } | null): void => {
      ctx.save();
      clipX(ctx, clip, cssH);
      points.forEach((point, index) => {
        if (hiddenIds.has(point.id)) return;
        const screen = nativeToViewport(point.ref, geometry.refVp);
        drawCircleMarker(
          ctx,
          screen.x,
          screen.y,
          ROLE_COLORS[roleOf(point)],
          selectedId === point.id,
          hoverId === point.id,
          String(index + 1)
        );
      });
      ctx.restore();
    };
    const drawMapped = (
      clip: { x0: number; x1: number } | null,
      mapPoint: (point: WorkspaceControlPoint) => WorkspacePoint
    ): void => {
      ctx.save();
      clipX(ctx, clip, cssH);
      points.forEach((point, index) => {
        if (hiddenIds.has(point.id)) return;
        const mapped = mapPoint(point);
        if (!mapped || !Number.isFinite(mapped.x) || !Number.isFinite(mapped.y)) return;
        const screen = nativeToViewport(mapped, geometry.mappedVp);
        drawDiamondMarker(
          ctx,
          screen.x,
          screen.y,
          ROLE_COLORS[roleOf(point)],
          selectedId === point.id,
          hoverId === point.id,
          String(index + 1)
        );
      });
      ctx.restore();
    };

    drawRefs(geometry.refClip);
    const legacy = legacySimilarityFromTransform(normalizeTransform(baseTransform));
    drawMapped(geometry.baseClip, (point) => applyRegistrationModel(legacy, point.move));
    drawMapped(geometry.mappedClip, (point) => applyRegistrationModel(active.model, point.move));
  }

  if (display.showGrid && moveWidth > 0 && moveHeight > 0) {
    ctx.save();
    clipX(ctx, geometry.mappedClip, cssH);
    const grid = sampleDeformationGrid(
      active.model,
      moveWidth,
      moveHeight,
      display.gridColumns,
      display.gridRows
    );
    ctx.strokeStyle = "rgba(77,163,255,0.55)";
    ctx.lineWidth = 1;
    for (const line of grid.lines) {
      ctx.beginPath();
      let penDown = false;
      for (const point of line) {
        if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
          penDown = false;
          continue;
        }
        const screen = nativeToViewport(point, geometry.mappedVp);
        if (!penDown) {
          ctx.moveTo(screen.x, screen.y);
          penDown = true;
        } else {
          ctx.lineTo(screen.x, screen.y);
        }
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  if (display.showResiduals) {
    ctx.save();
    clipX(ctx, geometry.mappedClip, cssH);
    for (const residual of active.stats.residuals) {
      if (hiddenIds.has(residual.id)) continue;
      if (!residual.mapped) continue;
      if (!Number.isFinite(residual.mapped.x) || !Number.isFinite(residual.mapped.y)) continue;
      const from = nativeToViewport(residual.mapped, geometry.mappedVp);
      const to = nativeToViewport(residual.ref, geometry.mappedVp);
      ctx.strokeStyle = "rgba(255,107,107,0.9)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(to.x, to.y, 2, 0, Math.PI * 2);
      ctx.fillStyle = "#ff6b6b";
      ctx.fill();
    }
    ctx.restore();
  }

  ctx.restore();
}

function CollapsibleSection({
  title,
  children,
  right,
  defaultOpen = true
}: {
  title: ReactNode;
  children: ReactNode;
  right?: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div style={{ marginBottom: 12 }}>
      <div className="row" style={{ justifyContent: "space-between", gap: 6, marginBottom: open ? 6 : 0 }}>
        <button
          className="btn ghost sm"
          style={{ paddingLeft: 2, paddingRight: 4, color: "var(--ink3)", fontSize: 10.5, letterSpacing: 0.5, fontWeight: 600 }}
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? Ic.caretD : Ic.caretR}
          <span>{title}</span>
        </button>
        {right}
      </div>
      {open && <div>{children}</div>}
    </div>
  );
}

function checkboxRow(
  label: string,
  checked: boolean,
  onChange: (checked: boolean) => void,
  disabled = false
): ReactNode {
  return (
    <label className="row" style={{ gap: 5, fontSize: 10.5, color: "var(--ink2)", lineHeight: 1.5, opacity: disabled ? 0.55 : 1 }}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
}

function cloneApplied(applied: WorkspaceAppliedRegistration): WorkspaceAppliedRegistration {
  return {
    ...applied,
    spec: normalizeModelSpec(applied.spec),
    fitPointIds: [...applied.fitPointIds],
    model: JSON.parse(JSON.stringify(applied.model)) as RegistrationModel
  };
}

export const RegistrationWorkbench = forwardRef<RegistrationWorkbenchHandle, RegistrationWorkbenchProps>(
  function RegistrationWorkbench(
    {
      sources,
      referenceSource,
      moveSource,
      images,
      tileManager,
      tileSourceKeys,
      tileTick,
      baseTransform,
      seed,
      busy,
      rendering,
      basePanel,
      autoPanel,
      resultBanner,
      onStateChange,
      onSummaryChange,
      onHistoryChange,
      onRenderCopy
    },
    ref
  ) {
    const { t } = useI18n();
    const toast = useToast();

    const callbacksRef = useRef({
      onStateChange,
      onSummaryChange,
      onHistoryChange,
      onRenderCopy
    });
    callbacksRef.current = { onStateChange, onSummaryChange, onHistoryChange, onRenderCopy };

    const [data, setData] = useState<WorkbenchData>(() => dataFromSnapshot(seed.snapshot));
    const dataRef = useRef(data);

    const historyRef = useRef<{ past: HistoryEntry[]; future: HistoryEntry[] }>({ past: [], future: [] });
    const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });

    const notifyHistory = useCallback(() => {
      const state = {
        canUndo: historyRef.current.past.length > 0,
        canRedo: historyRef.current.future.length > 0
      };
      setHistoryState(state);
      callbacksRef.current.onHistoryChange(state);
    }, []);

    const pushHistorySnapshot = useCallback(
      (entry: HistoryEntry) => {
        const history = historyRef.current;
        historyRef.current = {
          past: [...history.past.slice(-(100 - 1)), entry],
          future: []
        };
        notifyHistory();
      },
      [notifyHistory]
    );

    const pushHistoryFromData = useCallback(
      (prev: WorkbenchData) => {
        pushHistorySnapshot(cloneHistoryEntry(prev));
      },
      [pushHistorySnapshot]
    );

    const commitData = useCallback((updater: (prev: WorkbenchData) => WorkbenchData, pushHistory = false) => {
      const prev = dataRef.current;
      const next = updater(prev);
      if (next === prev) return;
      if (pushHistory) pushHistoryFromData(prev);
      dataRef.current = next;
      setData(next);
      callbacksRef.current.onStateChange(cloneWorkbenchSnapshot(next));
    }, [pushHistoryFromData]);

    const applyHistoryEntry = useCallback((entry: HistoryEntry) => {
      const prev = dataRef.current;
      const next: WorkbenchData = {
        ...prev,
        controlPoints: entry.controlPoints.map(cloneControlPoint),
        registration: {
          ...prev.registration,
          appliedModel: entry.appliedModel ? cloneApplied(entry.appliedModel) : null
        }
      };
      dataRef.current = next;
      setData(next);
      callbacksRef.current.onStateChange(cloneWorkbenchSnapshot(next));
    }, []);

    const undo = useCallback((): boolean => {
      const history = historyRef.current;
      const previous = history.past[history.past.length - 1];
      if (!previous) return false;
      const current = cloneHistoryEntry(dataRef.current);
      historyRef.current = {
        past: history.past.slice(0, -1),
        future: [...history.future.slice(-(100 - 1)), current]
      };
      applyHistoryEntry(previous);
      notifyHistory();
      return true;
    }, [applyHistoryEntry, notifyHistory]);

    const redo = useCallback((): boolean => {
      const history = historyRef.current;
      const nextEntry = history.future[history.future.length - 1];
      if (!nextEntry) return false;
      const current = cloneHistoryEntry(dataRef.current);
      historyRef.current = {
        past: [...history.past.slice(-(100 - 1)), current],
        future: history.future.slice(0, -1)
      };
      applyHistoryEntry(nextEntry);
      notifyHistory();
      return true;
    }, [applyHistoryEntry, notifyHistory]);

    // ---- UI state ----
    const [view, setView] = useState<ViewMode>("split");
    const [placing, setPlacing] = useState(false);
    const [pending, setPending] = useState<PlacePending | null>(null);
    const [pairFitToken, setPairFitToken] = useState(0);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [hoverId, setHoverId] = useState<string | null>(null);
    const [nudgeSide, setNudgeSide] = useState<Side>("ref");
    const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => new Set());
    const [fitError, setFitError] = useState<string | null>(null);
    const [compareOpen, setCompareOpen] = useState(false);
    const [loo, setLoo] = useState(false);
    const [search, setSearch] = useState("");
    const [roleFilter, setRoleFilter] = useState<"all" | ControlPointRole>("all");
    const [sortKey, setSortKey] = useState<ControlPointSortKey>("index");
    const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
    const [importError, setImportError] = useState<string | null>(null);
    const [customBg, setCustomBg] = useState("#808080");
    const [cursor, setCursor] = useState<{ pane: PaneKey; screen: WorkspacePoint; native: WorkspacePoint } | null>(null);
    const [blinkHold, setBlinkHold] = useState<"before" | "after" | null>(null);
    const [blinkAfter, setBlinkAfter] = useState(true);
    const [spaceHeld, setSpaceHeld] = useState(false);
    const [sizes, setSizes] = useState<Record<PaneKey, { width: number; height: number }>>({
      ref: { width: 0, height: 0 },
      move: { width: 0, height: 0 },
      compare: { width: 0, height: 0 }
    });
    const viewportsRef = useRef<Record<PaneKey, WorkspaceViewport>>({
      ref: { scale: 1, offsetX: 0, offsetY: 0 },
      move: { scale: 1, offsetX: 0, offsetY: 0 },
      compare: { scale: 1, offsetX: 0, offsetY: 0 }
    });
    const [vpTick, setVpTick] = useState(0);
    const dragRef = useRef<WorkbenchDrag | null>(null);
    const refCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const moveCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const compareCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const loupeRef = useRef<HTMLCanvasElement | null>(null);
    const importInputRef = useRef<HTMLInputElement | null>(null);

    const engineRef = useRef<DeformedPreviewEngine | null>(null);
    const previewCanvasRef = useRef<{ key: string; canvas: HTMLCanvasElement } | null>(null);
    const rasterRef = useRef<{
      key: string;
      source: NonNullable<ReturnType<typeof rasterizePreviewImage>>;
    } | null>(null);
    const [previewState, setPreviewState] = useState<PreviewState>({
      key: null,
      status: "idle",
      width: 0,
      height: 0
    });
    const [previewRetry, setPreviewRetry] = useState(0);

    // ---- Seed resets (new/loaded session or mode switch) ----
    useEffect(() => {
      const nextData = dataFromSnapshot(seed.snapshot);
      dataRef.current = nextData;
      setData(nextData);
      historyRef.current = { past: [], future: [] };
      setHistoryState({ canUndo: false, canRedo: false });
      callbacksRef.current.onHistoryChange({ canUndo: false, canRedo: false });
      setSelectedId(null);
      setHoverId(null);
      setPending(null);
      setPlacing(false);
      setHiddenIds(new Set());
      setFitError(null);
      setImportError(null);
      setCompareOpen(false);
      setLoo(false);
      setCursor(null);
      setBlinkHold(null);
      setSearch("");
      setRoleFilter("all");
      setSortKey("index");
      setSortDir("asc");
      previewCanvasRef.current = null;
      engineRef.current?.clearCache();
      setPreviewState({ key: null, status: "idle", width: 0, height: 0 });
      setView("split");
      const bg = nextData.exportConfig.background;
      if (bg !== "transparent" && !PRESET_BACKGROUNDS.includes(bg)) setCustomBg(bg);
      callbacksRef.current.onStateChange(cloneWorkbenchSnapshot(nextData));
      // Only a new seed token resets workbench state.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [seed.token]);

    useEffect(
      () => () => {
        engineRef.current?.dispose();
        engineRef.current = null;
      },
      []
    );

    // ---- Derived state ----
    const points = data.controlPoints;
    const display = data.registration.display;
    const selectedSpec = useMemo(
      () => normalizeModelSpec(data.registration.selectedModel),
      [data.registration.selectedModel]
    );
    const active = useMemo(
      () =>
        resolveActiveRegistration({
          transform: baseTransform,
          points,
          registration: {
            selectedModel: data.registration.selectedModel,
            appliedModel: data.registration.appliedModel
          },
          draft: data.draft,
          pixelSizeUm: null,
          loo
        }),
      [
        baseTransform,
        points,
        data.registration.selectedModel,
        data.registration.appliedModel,
        data.draft,
        loo
      ]
    );
    const draftStale = active.draftStale;
    const appliedStale = active.appliedStale;

    const refImage = referenceSource ? images.get(referenceSource.id) ?? null : null;
    const moveImage = moveSource ? images.get(moveSource.id) ?? null : null;
    const refDims = finiteDims(referenceSource, refImage);
    const moveDims = finiteDims(moveSource, moveImage);
    const refW = refDims.width;
    const refH = refDims.height;
    const moveW = moveDims.width;
    const moveH = moveDims.height;
    const refTileKey = referenceSource ? tileSourceKeys.get(referenceSource.id) ?? referenceSource.id : null;
    const moveTileKey = moveSource ? tileSourceKeys.get(moveSource.id) ?? moveSource.id : null;

    const previewKey = useMemo(() => {
      if (
        !referenceSource ||
        !moveSource ||
        !refImage ||
        !moveImage ||
        !(refW > 0 && refH > 0 && moveW > 0 && moveH > 0)
      ) {
        return null;
      }
      return deformationRenderKey({
        sourceKey: moveTileKey ?? moveSource.id,
        refWidth: refW,
        refHeight: refH,
        moveWidth: moveW,
        moveHeight: moveH,
        model: active.model,
        interpolation: "bilinear"
      });
    }, [
      referenceSource,
      moveSource,
      refImage,
      moveImage,
      refW,
      refH,
      moveW,
      moveH,
      moveTileKey,
      active.model
    ]);

    const visiblePoints = useMemo(() => {
      const filtered = filterControlPoints(points, {
        query: search,
        roles: roleFilter === "all" ? [] : [roleFilter]
      });
      return sortControlPoints(filtered, sortKey, sortDir);
    }, [points, search, roleFilter, sortKey, sortDir]);

    const selectedIndex = selectedId ? points.findIndex((point) => point.id === selectedId) : -1;
    const selectedPoint = selectedIndex >= 0 ? points[selectedIndex] : null;

    const compareLoo = loo;
    const compareRows = useMemo(
      () =>
        compareOpen
          ? compareRegistrationModels(points, defaultCompareModelSpecs(), {
              pixelSizeUm: null,
              loo: compareLoo
            })
          : [],
      [compareOpen, points, compareLoo]
    );

    const exportModel = useMemo(
      () =>
        data.registration.appliedModel
          ? data.registration.appliedModel.model
          : legacySimilarityFromTransform(normalizeTransform(baseTransform)),
      [data.registration.appliedModel, baseTransform]
    );
    const estimate = useMemo(
      () =>
        estimateRegistrationOutput({
          frame: data.exportConfig.frame,
          refWidth: referenceSource ? refW : 0,
          refHeight: referenceSource ? refH : 0,
          moveWidth: moveSource ? moveW : 0,
          moveHeight: moveSource ? moveH : 0,
          model: exportModel
        }),
      [
        data.exportConfig.frame,
        referenceSource,
        refW,
        refH,
        moveSource,
        moveW,
        moveH,
        exportModel
      ]
    );
    const outputPixels = estimate.width * estimate.height;
    const overLimit =
      estimate.valid &&
      (estimate.width > WORKSPACE_MAX_OUTPUT_EDGE ||
        estimate.height > WORKSPACE_MAX_OUTPUT_EDGE ||
        outputPixels > WORKSPACE_MAX_OUTPUT_PIXELS);

    // ---- Summary to parent ----
    useEffect(() => {
      callbacksRef.current.onSummaryChange({
        source: active.source,
        modelKind: active.spec.kind,
        fitRms: active.fitRms,
        rmse: active.stats.rmse,
        checkRms: active.stats.checkCountUsed > 0 ? active.stats.checkRms : null,
        checkCount: active.stats.checkCountUsed,
        pointCount: points.filter((point) => roleOf(point) !== "disabled").length,
        draftStale,
        appliedStale,
        hasDraft: !!data.draft,
        hasApplied: !!data.registration.appliedModel
      });
    }, [active, points, draftStale, appliedStale, data.draft, data.registration.appliedModel]);

    // Clear a vanished selection.
    useEffect(() => {
      if (selectedId && !points.some((point) => point.id === selectedId)) {
        setSelectedId(null);
      }
    }, [selectedId, points]);

    // ---- Deformed preview worker ----
    useEffect(() => {
      if (
        view !== "compare" ||
        !previewKey ||
        !referenceSource ||
        !moveSource ||
        !refImage ||
        !moveImage
      ) {
        setPreviewState((prev) =>
          prev.key === null && prev.status === "idle"
            ? prev
            : { key: null, status: "idle", width: 0, height: 0 }
        );
        return;
      }
      const existing = previewCanvasRef.current;
      if (existing && existing.key === previewKey) {
        setPreviewState((prev) =>
          prev.key === previewKey && prev.status === "ready"
            ? prev
            : {
                key: previewKey,
                status: "ready",
                width: existing.canvas.width,
                height: existing.canvas.height
              }
        );
        return;
      }
      const controller = new AbortController();
      let cancelled = false;
      setPreviewState((prev) =>
        prev.key === previewKey && prev.status === "loading"
          ? prev
          : { key: previewKey, status: "loading", width: 0, height: 0 }
      );
      const run = async () => {
        try {
          const sourceKey = moveTileKey ?? moveSource.id;
          const rasterKey = `${sourceKey}|${moveImage.width}x${moveImage.height}`;
          let raster =
            rasterRef.current && rasterRef.current.key === rasterKey
              ? rasterRef.current.source
              : null;
          if (!raster) {
            raster = rasterizePreviewImage(
              moveImage.image,
              moveImage.width,
              moveImage.height,
              DEFERRED_PREVIEW_MAX_EDGE
            );
            if (!raster) throw new Error("source_unavailable");
            rasterRef.current = { key: rasterKey, source: raster };
          }
          if (!engineRef.current) {
            engineRef.current = new DeformedPreviewEngine({ maxEdge: DEFERRED_PREVIEW_MAX_EDGE });
          }
          const preview = await engineRef.current.render({
            sourceKey,
            source: raster,
            movingWidth: moveW,
            movingHeight: moveH,
            model: active.model,
            refWidth: refW,
            refHeight: refH,
            maxEdge: DEFERRED_PREVIEW_MAX_EDGE,
            interpolation: "bilinear",
            signal: controller.signal
          });
          if (cancelled || controller.signal.aborted) return;
          if (!preview) throw new Error("preview_failed");
          const canvas = document.createElement("canvas");
          canvas.width = preview.width;
          canvas.height = preview.height;
          const ctx = canvas.getContext("2d");
          if (!ctx) throw new Error("preview_canvas_unavailable");
          ctx.putImageData(
            new ImageData(new Uint8ClampedArray(preview.data), preview.width, preview.height),
            0,
            0
          );
          previewCanvasRef.current = { key: previewKey, canvas };
          setPreviewState({
            key: previewKey,
            status: "ready",
            width: preview.width,
            height: preview.height
          });
        } catch (error) {
          if (cancelled || controller.signal.aborted) return;
          const message = (error as Error)?.message ?? "preview_failed";
          if (message === "registration_preview_disposed") return;
          setPreviewState({
            key: previewKey,
            status: "error",
            width: 0,
            height: 0,
            error: message
          });
        }
      };
      void run();
      return () => {
        cancelled = true;
        controller.abort();
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [view, previewKey, previewRetry]);

    // ---- Blink phase timer ----
    useEffect(() => {
      if (view !== "compare" || display.comparisonMode !== "blink") return;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let cancelled = false;
      const interval = Math.max(100, display.blinkIntervalMs);
      const tick = () => {
        if (cancelled) return;
        const now = performance.now();
        const showAfter = blinkShowAfter(now, interval, blinkHold);
        setBlinkAfter((prev) => (prev === showAfter ? prev : showAfter));
        const boundary = interval - (now % interval);
        timer = setTimeout(tick, blinkHold ? 120 : Math.max(16, boundary + 12));
      };
      tick();
      return () => {
        cancelled = true;
        if (timer) clearTimeout(timer);
      };
    }, [view, display.comparisonMode, display.blinkIntervalMs, blinkHold]);

    // ---- Data patch helpers ----
    const patchDisplay = useCallback(
      (patch: Partial<WorkspaceRegistrationDisplay>) => {
        commitData((prev) => ({
          ...prev,
          registration: {
            ...prev.registration,
            display: normalizeRegistrationDisplay({ ...prev.registration.display, ...patch })
          }
        }));
      },
      [commitData]
    );

    const patchExport = useCallback(
      (patch: Partial<WorkspaceExportConfig>) => {
        commitData((prev) => ({
          ...prev,
          exportConfig: normalizeExportConfig({ ...prev.exportConfig, ...patch }, 2)
        }));
      },
      [commitData]
    );

    const patchSelectedSpec = useCallback(
      (patch: Partial<RegistrationModelSpec>) => {
        commitData((prev) => ({
          ...prev,
          registration: {
            ...prev.registration,
            selectedModel: normalizeModelSpec({ ...prev.registration.selectedModel, ...patch })
          }
        }));
      },
      [commitData]
    );

    const fitSelected = useCallback(() => {
      const current = dataRef.current;
      const fitted = createRegistrationDraft(
        current.registration.selectedModel,
        current.controlPoints,
        null
      );
      if (!fitted.ok) {
        setFitError(fitted.error);
        return;
      }
      setFitError(null);
      commitData((prev) => ({ ...prev, draft: fitted.draft }));
    }, [commitData]);

    const applyDraft = useCallback(() => {
      commitData((prev) => {
        if (!prev.draft) return prev;
        if (isDraftStale(prev.draft, prev.controlPoints)) return prev;
        return {
          ...prev,
          registration: {
            ...prev.registration,
            appliedModel: draftToApplied(prev.draft)
          },
          draft: null
        };
      }, true);
    }, [commitData]);

    const discardDraft = useCallback(() => {
      commitData((prev) => (prev.draft ? { ...prev, draft: null } : prev));
    }, [commitData]);

    const resetCorrection = useCallback(() => {
      commitData(
        (prev) => ({
          ...prev,
          draft: null,
          registration: { ...prev.registration, appliedModel: null }
        }),
        true
      );
    }, [commitData]);

    const revertToBase = useCallback(() => {
      commitData(
        (prev) => ({
          ...prev,
          draft: null,
          registration: {
            ...prev.registration,
            appliedModel: null,
            selectedModel: defaultModelSpec("similarity")
          }
        }),
        true
      );
    }, [commitData]);

    // ---- Control point helpers ----
    const deletePoint = useCallback(
      (id: string) => {
        if (!dataRef.current.controlPoints.some((point) => point.id === id)) return;
        setSelectedId((current) => (current === id ? null : current));
        setHoverId((current) => (current === id ? null : current));
        commitData(
          (prev) => ({
            ...prev,
            controlPoints: prev.controlPoints.filter((point) => point.id !== id)
          }),
          true
        );
      },
      [commitData]
    );

    const beginPointEdit = useCallback(
      (id: string, side: Side) => {
        setSelectedId(id);
        setNudgeSide(side);
        pushHistoryFromData(dataRef.current);
      },
      [pushHistoryFromData]
    );

    const updatePointCoord = useCallback(
      (id: string, side: Side, axis: "x" | "y", value: number) => {
        commitData((prev) => ({
          ...prev,
          controlPoints: updateControlPointCoords(prev.controlPoints, id, side, axis, value)
        }));
      },
      [commitData]
    );

    const changePointRole = useCallback(
      (id: string, role: ControlPointRole) => {
        commitData(
          (prev) => ({
            ...prev,
            controlPoints: setControlPointRole(prev.controlPoints, id, role)
          }),
          true
        );
      },
      [commitData]
    );

    const toggleHidden = useCallback((id: string) => {
      setHiddenIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    }, []);

    const nudgeSelected = useCallback(
      (dx: number, dy: number): boolean => {
        if (!selectedId) return false;
        if (!dataRef.current.controlPoints.some((point) => point.id === selectedId)) return false;
        commitData(
          (prev) => ({
            ...prev,
            controlPoints: prev.controlPoints.map((point) =>
              point.id === selectedId ? nudgeControlPoint(point, nudgeSide, dx, dy) : point
            )
          }),
          true
        );
        return true;
      },
      [commitData, nudgeSide, selectedId]
    );

    const handleImportFile = useCallback(
      async (file: File) => {
        try {
          const text = await file.text();
          const trimmed = text.trim();
          const result =
            trimmed.startsWith("{") || trimmed.startsWith("[")
              ? parseControlPointsJson(text)
              : parseControlPointsCsv(text);
          if (!result.ok) {
            const code = result.error ?? "invalid_point";
            setImportError(
              t(`workspace:workbench.points.parseErrors.${code}`, {
                line: result.line ?? 0,
                message: result.message ?? "",
                max: CONTROL_POINTS_MAX
              })
            );
            return;
          }
          const merged = mergeControlPoints(dataRef.current.controlPoints, result.points);
          if (!merged.ok) {
            setImportError(
              t("workspace:workbench.points.importTooMany", { max: CONTROL_POINTS_MAX })
            );
            return;
          }
          setImportError(null);
          commitData((prev) => ({ ...prev, controlPoints: merged.points }), true);
          if (merged.added > 0) {
            toast.success(t("workspace:workbench.points.importOk", { count: merged.added }));
          }
        } catch (error) {
          setImportError((error as Error).message);
        }
      },
      [commitData, t, toast]
    );

    const exportPoints = useCallback(
      (format: "csv" | "json") => {
        const current = dataRef.current.controlPoints;
        if (current.length === 0) {
          toast.warning(t("workspace:workbench.points.exportEmpty"));
          return;
        }
        if (format === "csv") {
          downloadTextFile(
            "control-points.csv",
            serializeControlPointsCsv(current),
            "text/csv;charset=utf-8"
          );
        } else {
          downloadTextFile(
            "control-points.json",
            serializeControlPointsJson(current),
            "application/json"
          );
        }
        toast.success(t("workspace:workbench.points.exported"), format.toUpperCase());
      },
      [t, toast]
    );

    // Apply a viewport edit to a pane. In exact-sync mode the active pane's
    // resulting scale and offset are copied verbatim to the other pane.
    const applyPaneViewport = useCallback((pane: PaneKey, next: WorkspaceViewport) => {
      const current = viewportsRef.current;
      if (pane === "compare") {
        viewportsRef.current = { ...current, compare: next };
      } else {
        const nav = dataRef.current.registration.display.splitNavigation;
        if (nav === "sync" || nav === "overlay") {
          viewportsRef.current = {
            ...current,
            ref: { ...next },
            move: { ...next }
          };
        } else {
          viewportsRef.current = { ...current, [pane]: next };
        }
      }
      setVpTick((tick) => tick + 1);
    }, []);

    const panPanes = useCallback(
      (pane: PaneKey, dx: number, dy: number) => {
        const current = viewportsRef.current;
        if (pane === "compare") {
          applyPaneViewport("compare", panWorkspaceViewport(current.compare, dx, dy));
          return;
        }
        applyPaneViewport(pane, panWorkspaceViewport(current[pane], dx, dy));
      },
      [applyPaneViewport]
    );

    const zoomPaneAt = useCallback(
      (pane: PaneKey, anchor: WorkspacePoint, factor: number) => {
        const current = viewportsRef.current;
        if (pane === "compare") {
          applyPaneViewport("compare", zoomWorkspaceViewportAt(current.compare, anchor, factor));
          return;
        }
        applyPaneViewport(pane, zoomWorkspaceViewportAt(current[pane], anchor, factor));
      },
      [applyPaneViewport]
    );

    const fitPane = useCallback(
      (pane: PaneKey) => {
        // Prefer the live DOM box so a fit requested immediately after a
        // layout change (for example the pending-warning chip clearing on
        // pair completion) uses the already-committed pane size.
        const canvas =
          pane === "ref"
            ? refCanvasRef.current
            : pane === "move"
              ? moveCanvasRef.current
              : compareCanvasRef.current;
        const rect = canvas?.getBoundingClientRect();
        const size =
          rect && rect.width > 0 && rect.height > 0
            ? {
                width: Math.max(1, Math.floor(rect.width)),
                height: Math.max(1, Math.floor(rect.height))
              }
            : sizes[pane];
        if (pane === "compare") {
          applyPaneViewport(
            "compare",
            fitWorkspaceViewport(
              Math.max(1, refW),
              Math.max(1, refH),
              Math.max(1, size.width),
              Math.max(1, size.height)
            )
          );
          return;
        }
        const contentW = pane === "move" ? moveW : refW;
        const contentH = pane === "move" ? moveH : refH;
        applyPaneViewport(
          pane,
          fitWorkspaceViewport(
            Math.max(1, contentW),
            Math.max(1, contentH),
            Math.max(1, size.width),
            Math.max(1, size.height)
          )
        );
      },
      [applyPaneViewport, moveH, moveW, refH, refW, sizes]
    );

    const fitAllActive = useCallback(() => {
      if (view === "split") {
        if (dataRef.current.registration.display.splitNavigation === "independent") {
          fitPane("ref");
          fitPane("move");
        } else {
          fitPane("ref");
        }
      } else {
        fitPane("compare");
      }
    }, [fitPane, view]);

    const fitAllActiveRef = useRef(fitAllActive);
    fitAllActiveRef.current = fitAllActive;

    // Completing a pair clears the pending-warning chip, which can reflow
    // the toolbar and resize the panes. Fit after that DOM commit so the
    // resulting viewport matches the settled panes, not the pending layout.
    useLayoutEffect(() => {
      if (pairFitToken === 0) return;
      fitAllActiveRef.current();
    }, [pairFitToken]);

    const zoomPaneOneToOne = useCallback(
      (pane: PaneKey) => {
        const size = sizes[pane];
        const anchor = { x: size.width / 2, y: size.height / 2 };
        const current = viewportsRef.current[pane];
        applyPaneViewport(
          pane,
          zoomWorkspaceViewportAt(current, anchor, 1 / (current.scale > 0 ? current.scale : 1))
        );
      },
      [applyPaneViewport, sizes]
    );

    // ---- Resize observer for the active canvases ----
    useEffect(() => {
      const targets: Array<[HTMLCanvasElement | null, PaneKey]> =
        view === "split"
          ? [
              [refCanvasRef.current, "ref"],
              [moveCanvasRef.current, "move"]
            ]
          : [[compareCanvasRef.current, "compare"]];
      const cleanups: Array<() => void> = [];
      for (const [element, pane] of targets) {
        if (!element) continue;
        const update = () => {
          const rect = element.getBoundingClientRect();
          const width = Math.max(1, Math.floor(rect.width));
          const height = Math.max(1, Math.floor(rect.height));
          setSizes((prev) =>
            prev[pane].width === width && prev[pane].height === height
              ? prev
              : { ...prev, [pane]: { width, height } }
          );
        };
        update();
        const observer = new ResizeObserver(update);
        observer.observe(element);
        cleanups.push(() => observer.disconnect());
      }
      return () => {
        for (const cleanup of cleanups) cleanup();
      };
    }, [view]);

    // ---- Fit viewport when panes mount or content changes ----
    // Layout-only resizes must preserve the user's current pan/zoom, so the
    // fit depends on size readiness booleans instead of raw pane dimensions.
    const refPaneReady = sizes.ref.width > 0 && sizes.ref.height > 0;
    const movePaneReady = sizes.move.width > 0 && sizes.move.height > 0;
    const comparePaneReady = sizes.compare.width > 0 && sizes.compare.height > 0;
    useEffect(() => {
      const current = { ...viewportsRef.current };
      if (view === "split") {
        if (refPaneReady) {
          current.ref = fitWorkspaceViewport(
            Math.max(1, refW),
            Math.max(1, refH),
            sizes.ref.width,
            sizes.ref.height
          );
        }
        if (movePaneReady) {
          const sync = dataRef.current.registration.display.splitNavigation !== "independent";
          current.move =
            sync && refPaneReady
              ? { ...current.ref }
              : fitWorkspaceViewport(
                  Math.max(1, moveW),
                  Math.max(1, moveH),
                  sizes.move.width,
                  sizes.move.height
                );
        }
      } else if (comparePaneReady) {
        current.compare = fitWorkspaceViewport(
          Math.max(1, refW),
          Math.max(1, refH),
          sizes.compare.width,
          sizes.compare.height
        );
      }
      viewportsRef.current = current;
      setVpTick((tick) => tick + 1);
      // Refit only on view/session/content changes or when pane sizes first
      // become available, not on later resizes, pan/zoom or point edits.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
      view,
      refPaneReady,
      movePaneReady,
      comparePaneReady,
      refW,
      refH,
      moveW,
      moveH,
      referenceSource?.id,
      moveSource?.id,
      seed.token
    ]);

    // ---- Wheel zoom (non-passive) ----
    useEffect(() => {
      const targets: Array<[HTMLCanvasElement | null, PaneKey]> =
        view === "split"
          ? [
              [refCanvasRef.current, "ref"],
              [moveCanvasRef.current, "move"]
            ]
          : [[compareCanvasRef.current, "compare"]];
      const cleanups: Array<() => void> = [];
      for (const [canvas, pane] of targets) {
        if (!canvas) continue;
        const handler = (event: WheelEvent) => {
          if (
            pane === "compare" &&
            dataRef.current.registration.display.comparisonMode === "sideBySide"
          ) {
            return;
          }
          event.preventDefault();
          const rect = canvas.getBoundingClientRect();
          const anchor = { x: event.clientX - rect.left, y: event.clientY - rect.top };
          const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
          zoomPaneAt(pane, anchor, factor);
        };
        canvas.addEventListener("wheel", handler, { passive: false });
        cleanups.push(() => canvas.removeEventListener("wheel", handler));
      }
      return () => {
        for (const cleanup of cleanups) cleanup();
      };
    }, [view, zoomPaneAt]);

    // ---- Draw: split panes ----
    useEffect(() => {
      if (view !== "split") return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const filter = displayFilterString({ grayscale: display.grayscale, invert: display.invert });
      const paintPane = (
        canvas: HTMLCanvasElement | null,
        pane: "ref" | "move",
        image: DrawablePreviewImage | null,
        width: number,
        height: number,
        tileKey: string | null
      ) => {
        if (!canvas) return;
        const size = sizes[pane];
        if (!(size.width > 1 && size.height > 1)) return;
        const pixelWidth = Math.max(1, Math.round(size.width * dpr));
        const pixelHeight = Math.max(1, Math.round(size.height * dpr));
        if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
          canvas.width = pixelWidth;
          canvas.height = pixelHeight;
        }
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        const viewport = viewportsRef.current[pane];
        paintNativePane(
          ctx,
          size.width,
          size.height,
          dpr,
          viewport,
          image,
          width,
          height,
          tileManager,
          tileKey,
          filter
        );
        drawSplitAnnotations(
          ctx,
          size.width,
          size.height,
          dpr,
          pane,
          viewport,
          points,
          hiddenIds,
          selectedId,
          hoverId,
          display,
          active,
          moveW,
          moveH,
          pending
        );
      };
      paintPane(refCanvasRef.current, "ref", refImage, refW, refH, refTileKey);
      paintPane(moveCanvasRef.current, "move", moveImage, moveW, moveH, moveTileKey);
    }, [
      view,
      data,
      display,
      active,
      points,
      vpTick,
      sizes.ref.width,
      sizes.ref.height,
      sizes.move.width,
      sizes.move.height,
      hiddenIds,
      selectedId,
      hoverId,
      pending,
      tileManager,
      tileTick,
      refImage,
      moveImage,
      refW,
      refH,
      moveW,
      moveH,
      refTileKey,
      moveTileKey
    ]);

    // ---- Draw: compare canvas ----
    useEffect(() => {
      if (view !== "compare") return;
      const canvas = compareCanvasRef.current;
      if (!canvas) return;
      const size = sizes.compare;
      if (!(size.width > 1 && size.height > 1)) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const pixelWidth = Math.max(1, Math.round(size.width * dpr));
      const pixelHeight = Math.max(1, Math.round(size.height * dpr));
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const viewport = viewportsRef.current.compare;
      const previewReady =
        previewState.status === "ready" &&
        previewState.key === previewKey &&
        previewCanvasRef.current !== null &&
        previewCanvasRef.current.key === previewKey;
      const referenceLayer: ComparisonLayer | null =
        refImage && refW > 0 && refH > 0
          ? {
              image: refImage.image,
              width: refW,
              height: refH,
              sourceId: refTileKey,
              tiles: tileManager
            }
          : null;
      const movingLayer: ComparisonLayer | null = previewReady
        ? {
            image: previewCanvasRef.current!.canvas,
            width: Math.max(1, refW),
            height: Math.max(1, refH),
            sourceId: null,
            tiles: null
          }
        : null;
      const beforeLayer: ComparisonLayer | null =
        moveImage && moveW > 0 && moveH > 0
          ? {
              image: moveImage.image,
              width: moveW,
              height: moveH,
              transform: normalizeTransform(baseTransform),
              sourceId: moveTileKey,
              tiles: tileManager
            }
          : null;
      drawRegistrationComparison(ctx, {
        cssWidth: size.width,
        cssHeight: size.height,
        dpr,
        viewport,
        mode: display.comparisonMode,
        blend: display.blend,
        checkerSize: display.checkerSize,
        swipePosition: display.swipePosition,
        blinkShowAfter: blinkAfter,
        background: PANE_BACKGROUND,
        reference: referenceLayer,
        moving: movingLayer,
        before: beforeLayer,
        contentWidth: Math.max(1, refW),
        contentHeight: Math.max(1, refH),
        grayscale: display.grayscale,
        invert: display.invert
      });
      const geometry = compareGeometry(
        size.width,
        size.height,
        viewport,
        display.comparisonMode,
        display.swipePosition,
        Math.max(1, refW),
        Math.max(1, refH)
      );
      drawCompareAnnotations(
        ctx,
        size.width,
        size.height,
        dpr,
        geometry,
        active,
        baseTransform,
        points,
        hiddenIds,
        selectedId,
        hoverId,
        display,
        moveW,
        moveH
      );
    }, [
      view,
      data,
      display,
      active,
      baseTransform,
      points,
      vpTick,
      sizes.compare.width,
      sizes.compare.height,
      hiddenIds,
      selectedId,
      hoverId,
      previewState,
      previewKey,
      blinkAfter,
      tileManager,
      tileTick,
      refImage,
      moveImage,
      refW,
      refH,
      moveW,
      moveH,
      refTileKey,
      moveTileKey
    ]);

    // ---- Loupe (2x sample from the active main canvas) ----
    useEffect(() => {
      if (!display.showLoupe || !cursor) return;
      const loupe = loupeRef.current;
      if (!loupe) return;
      const main =
        cursor.pane === "ref"
          ? refCanvasRef.current
          : cursor.pane === "move"
            ? moveCanvasRef.current
            : compareCanvasRef.current;
      if (!main) return;
      const lctx = loupe.getContext("2d");
      if (!lctx) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const sampleCss = 66;
      const sx = (cursor.screen.x - sampleCss / 2) * dpr;
      const sy = (cursor.screen.y - sampleCss / 2) * dpr;
      const sw = sampleCss * dpr;
      const sh = sampleCss * dpr;
      lctx.setTransform(1, 0, 0, 1, 0, 0);
      lctx.clearRect(0, 0, 132, 132);
      lctx.fillStyle = "#0b0b0c";
      lctx.fillRect(0, 0, 132, 132);
      lctx.imageSmoothingEnabled = false;
      try {
        lctx.drawImage(main, sx, sy, sw, sh, 0, 0, 132, 132);
      } catch {
        // Ignore transient source rectangles outside the canvas while dragging.
      }
      lctx.strokeStyle = "rgba(255,200,87,0.85)";
      lctx.lineWidth = 1;
      lctx.beginPath();
      lctx.moveTo(66, 0);
      lctx.lineTo(66, 132);
      lctx.moveTo(0, 66);
      lctx.lineTo(132, 66);
      lctx.stroke();
    }, [
      display.showLoupe,
      cursor,
      view,
      data,
      active,
      previewState,
      blinkAfter,
      hiddenIds,
      selectedId,
      hoverId,
      tileTick,
      vpTick,
      sizes
    ]);

    // ---- Pointer interaction ----
    const activeRef = useRef(active);
    activeRef.current = active;
    const cpSeqRef = useRef(0);

    const nextPointId = () => `cp-${Date.now().toString(36)}-${++cpSeqRef.current}`;

    const updateCursor = (
      pane: PaneKey,
      screen: WorkspacePoint,
      native: WorkspacePoint
    ) => {
      setCursor((prev) => {
        if (
          prev &&
          prev.pane === pane &&
          Math.abs(prev.screen.x - screen.x) < 0.01 &&
          Math.abs(prev.screen.y - screen.y) < 0.01 &&
          Math.abs(prev.native.x - native.x) < 0.01 &&
          Math.abs(prev.native.y - native.y) < 0.01
        ) {
          return prev;
        }
        return { pane, screen, native };
      });
    };

    const hitPaneMarker = (
      pane: "ref" | "move",
      screen: WorkspacePoint,
      viewport: WorkspaceViewport
    ): { id: string; side: "ref" | "move" } | null => {
      const current = dataRef.current;
      if (!current.registration.display.showMarkers) return null;
      for (let index = current.controlPoints.length - 1; index >= 0; index--) {
        const point = current.controlPoints[index];
        if (hiddenIds.has(point.id)) continue;
        const native = pane === "ref" ? point.ref : point.move;
        const pos = nativeToViewport(native, viewport);
        if (Math.hypot(pos.x - screen.x, pos.y - screen.y) <= MARKER_HIT_RADIUS) {
          return { id: point.id, side: pane };
        }
      }
      return null;
    };

    const hitRefMarker = (
      screen: WorkspacePoint,
      viewport: WorkspaceViewport,
      clip: { x0: number; x1: number } | null
    ): { id: string; side: "ref" } | null => {
      const current = dataRef.current;
      if (!current.registration.display.showMarkers) return null;
      if (clip && (screen.x < clip.x0 || screen.x > clip.x1)) return null;
      for (let index = current.controlPoints.length - 1; index >= 0; index--) {
        const point = current.controlPoints[index];
        if (hiddenIds.has(point.id)) continue;
        const pos = nativeToViewport(point.ref, viewport);
        if (Math.hypot(pos.x - screen.x, pos.y - screen.y) <= MARKER_HIT_RADIUS) {
          return { id: point.id, side: "ref" };
        }
      }
      return null;
    };

    const hitMappedMarker = (
      screen: WorkspacePoint,
      viewport: WorkspaceViewport,
      clip: { x0: number; x1: number } | null,
      model: RegistrationModel
    ): { id: string; side: "mapped" } | null => {
      const current = dataRef.current;
      if (!current.registration.display.showMarkers) return null;
      if (clip && (screen.x < clip.x0 || screen.x > clip.x1)) return null;
      for (let index = current.controlPoints.length - 1; index >= 0; index--) {
        const point = current.controlPoints[index];
        if (hiddenIds.has(point.id)) continue;
        const mapped = applyRegistrationModel(model, point.move);
        if (!mapped || !Number.isFinite(mapped.x) || !Number.isFinite(mapped.y)) continue;
        const pos = nativeToViewport(mapped, viewport);
        if (Math.hypot(pos.x - screen.x, pos.y - screen.y) <= MARKER_HIT_RADIUS) {
          return { id: point.id, side: "mapped" };
        }
      }
      return null;
    };

    const startMarkerDrag = (
      event: ReactPointerEvent<HTMLCanvasElement>,
      pane: PaneKey,
      id: string,
      side: "ref" | "move" | "mapped",
      model: RegistrationModel | null,
      offsetX: number,
      offsetY: number
    ) => {
      const current = dataRef.current;
      event.currentTarget.setPointerCapture(event.pointerId);
      dragRef.current = {
        kind: "marker",
        pane,
        pointerId: event.pointerId,
        id,
        side,
        startPoints: current.controlPoints.map(cloneControlPoint),
        startApplied: current.registration.appliedModel
          ? cloneApplied(current.registration.appliedModel)
          : null,
        model,
        offsetX,
        offsetY,
        moved: false
      };
    };

    const onSplitPointerDown = (
      pane: "ref" | "move",
      event: ReactPointerEvent<HTMLCanvasElement>
    ) => {
      const canvas = event.currentTarget;
      const rect = canvas.getBoundingClientRect();
      const cssPoint = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const viewport = viewportsRef.current[pane];
      const current = dataRef.current;

      const panIntent = event.button === 1 || (event.button === 0 && spaceHeld);
      if (panIntent) {
        event.preventDefault();
        canvas.focus({ preventScroll: true });
        canvas.setPointerCapture(event.pointerId);
        dragRef.current = {
          kind: "pan",
          pane,
          pointerId: event.pointerId,
          lastX: event.clientX,
          lastY: event.clientY,
          moved: false,
          clearSelection: false
        };
        return;
      }
      if (event.button !== 0) return;
      canvas.focus({ preventScroll: true });

      if (placing) {
        const width = pane === "ref" ? refW : moveW;
        const height = pane === "ref" ? refH : moveH;
        if (!(width > 0 && height > 0)) return;
        const native = viewportToNative(cssPoint, viewport);
        if (native.x < 0 || native.y < 0 || native.x > width || native.y > height) return;
        if (current.controlPoints.length >= CONTROL_POINTS_MAX) {
          toast.warning(
            t("workspace:workbench.points.limitWarning", { max: CONTROL_POINTS_MAX })
          );
          return;
        }
        const point = { x: native.x, y: native.y };
        if (pane === "ref") {
          const existingMove = pending?.move;
          if (existingMove) {
            const id = nextPointId();
            commitData(
              (prev) => ({
                ...prev,
                controlPoints: [
                  ...prev.controlPoints,
                  { id, role: "fit", ref: point, move: existingMove }
                ]
              }),
              true
            );
            setSelectedId(id);
            setNudgeSide("ref");
            setPending(null);
            setPairFitToken((token) => token + 1);
          } else {
            setPending({ ref: point });
          }
        } else {
          const existingRef = pending?.ref;
          if (existingRef) {
            const id = nextPointId();
            commitData(
              (prev) => ({
                ...prev,
                controlPoints: [
                  ...prev.controlPoints,
                  { id, role: "fit", ref: existingRef, move: point }
                ]
              }),
              true
            );
            setSelectedId(id);
            setNudgeSide("move");
            setPending(null);
            setPairFitToken((token) => token + 1);
          } else {
            setPending({ move: point });
          }
        }
        return;
      }

      const hit = hitPaneMarker(pane, cssPoint, viewport);
      if (hit) {
        event.preventDefault();
        const point = current.controlPoints.find((entry) => entry.id === hit.id);
        const anchor = point ? (hit.side === "ref" ? point.ref : point.move) : { x: 0, y: 0 };
        const native = viewportToNative(cssPoint, viewport);
        setSelectedId(hit.id);
        setNudgeSide(pane);
        startMarkerDrag(event, pane, hit.id, hit.side, null, native.x - anchor.x, native.y - anchor.y);
        return;
      }

      canvas.setPointerCapture(event.pointerId);
      dragRef.current = {
        kind: "pan",
        pane,
        pointerId: event.pointerId,
        lastX: event.clientX,
        lastY: event.clientY,
        moved: false,
        clearSelection: true
      };
    };

    const onSplitPointerMove = (
      pane: "ref" | "move",
      event: ReactPointerEvent<HTMLCanvasElement>
    ) => {
      const canvas = event.currentTarget;
      const rect = canvas.getBoundingClientRect();
      const cssPoint = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const viewport = viewportsRef.current[pane];
      const native = viewportToNative(cssPoint, viewport);
      updateCursor(pane, cssPoint, native);

      const drag = dragRef.current;
      if (drag && drag.pointerId === event.pointerId) {
        if (drag.kind === "pan") {
          const dx = event.clientX - drag.lastX;
          const dy = event.clientY - drag.lastY;
          if (dx !== 0 || dy !== 0) {
            drag.lastX = event.clientX;
            drag.lastY = event.clientY;
            drag.moved = true;
            panPanes(drag.pane, dx, dy);
          }
          return;
        }
        if (drag.kind === "marker") {
          drag.moved = true;
          const target = {
            x: native.x - drag.offsetX,
            y: native.y - drag.offsetY
          };
          commitData((prev) => ({
            ...prev,
            controlPoints: prev.controlPoints.map((point) =>
              point.id === drag.id
                ? drag.side === "ref"
                  ? { ...point, ref: target }
                  : { ...point, move: target }
                : point
            )
          }));
          return;
        }
      }

      if (dataRef.current.registration.display.showMarkers) {
        const hit = hitPaneMarker(pane, cssPoint, viewport);
        setHoverId(hit ? hit.id : null);
      } else if (hoverId !== null) {
        setHoverId(null);
      }
    };

    const finishDrag = (event: ReactPointerEvent<HTMLCanvasElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      dragRef.current = null;
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Pointer capture may already be released.
      }
      if (drag.kind === "marker" && drag.moved) {
        pushHistorySnapshot({
          controlPoints: drag.startPoints,
          appliedModel: drag.startApplied
        });
      } else if (drag.kind === "pan" && drag.clearSelection && !drag.moved) {
        setSelectedId(null);
      }
    };

    const onPanePointerLeave = (pane: PaneKey) => {
      if (dragRef.current) return;
      setHoverId(null);
      setCursor((prev) => (prev && prev.pane === pane ? null : prev));
    };

    const onComparePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
      const canvas = event.currentTarget;
      const rect = canvas.getBoundingClientRect();
      const cssPoint = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const current = dataRef.current;
      const disp = current.registration.display;
      const vp = viewportsRef.current.compare;
      const geo = compareGeometry(
        sizes.compare.width,
        sizes.compare.height,
        vp,
        disp.comparisonMode,
        disp.swipePosition,
        Math.max(1, refW),
        Math.max(1, refH)
      );

      const panIntent = event.button === 1 || (event.button === 0 && spaceHeld);
      if (panIntent) {
        event.preventDefault();
        canvas.focus({ preventScroll: true });
        if (disp.comparisonMode === "sideBySide") return;
        canvas.setPointerCapture(event.pointerId);
        dragRef.current = {
          kind: "pan",
          pane: "compare",
          pointerId: event.pointerId,
          lastX: event.clientX,
          lastY: event.clientY,
          moved: false,
          clearSelection: false
        };
        return;
      }
      if (event.button !== 0) return;
      canvas.focus({ preventScroll: true });

      if (
        geo.dividerX !== null &&
        (disp.comparisonMode === "swipe" || disp.comparisonMode === "beforeAfter") &&
        Math.abs(cssPoint.x - geo.dividerX) <= 8
      ) {
        event.preventDefault();
        canvas.setPointerCapture(event.pointerId);
        dragRef.current = {
          kind: "divider",
          pane: "compare",
          pointerId: event.pointerId,
          moved: false
        };
        return;
      }

      if (placing) {
        if (!(refW > 0 && refH > 0 && moveW > 0 && moveH > 0)) return;
        const placementVp =
          disp.comparisonMode === "sideBySide" &&
          geo.dividerX !== null &&
          cssPoint.x > geo.dividerX
            ? geo.mappedVp
            : geo.refVp;
        const nativeRef = viewportToNative(cssPoint, placementVp);
        if (
          nativeRef.x < 0 ||
          nativeRef.y < 0 ||
          nativeRef.x > refW ||
          nativeRef.y > refH
        ) {
          return;
        }
        if (current.controlPoints.length >= CONTROL_POINTS_MAX) {
          toast.warning(
            t("workspace:workbench.points.limitWarning", { max: CONTROL_POINTS_MAX })
          );
          return;
        }
        const inverted = invertRegistrationModel(activeRef.current.model, nativeRef);
        const movePoint = inverted ?? { x: nativeRef.x, y: nativeRef.y };
        const id = nextPointId();
        commitData(
          (prev) => ({
            ...prev,
            controlPoints: [
              ...prev.controlPoints,
              { id, role: "fit", ref: nativeRef, move: movePoint }
            ]
          }),
          true
        );
        setSelectedId(id);
        setNudgeSide("ref");
        setPending(null);
        setPairFitToken((token) => token + 1);
        return;
      }

      const mappedHit = hitMappedMarker(cssPoint, geo.mappedVp, geo.mappedClip, activeRef.current.model);
      const refHit = mappedHit ? null : hitRefMarker(cssPoint, geo.refVp, geo.refClip);
      const hit = mappedHit ?? refHit;
      if (hit) {
        event.preventDefault();
        const point = current.controlPoints.find((entry) => entry.id === hit.id);
        let offsetX = 0;
        let offsetY = 0;
        if (point) {
          if (hit.side === "ref") {
            const anchor = viewportToNative(cssPoint, geo.refVp);
            offsetX = anchor.x - point.ref.x;
            offsetY = anchor.y - point.ref.y;
          } else {
            const mapped = applyRegistrationModel(activeRef.current.model, point.move);
            if (mapped && Number.isFinite(mapped.x) && Number.isFinite(mapped.y)) {
              const anchor = viewportToNative(cssPoint, geo.mappedVp);
              offsetX = anchor.x - mapped.x;
              offsetY = anchor.y - mapped.y;
            }
          }
        }
        setSelectedId(hit.id);
        setNudgeSide(hit.side === "mapped" ? "move" : "ref");
        startMarkerDrag(
          event,
          "compare",
          hit.id,
          hit.side,
          hit.side === "mapped" ? activeRef.current.model : null,
          offsetX,
          offsetY
        );
        return;
      }

      if (disp.comparisonMode === "sideBySide") {
        setSelectedId(null);
        return;
      }
      canvas.setPointerCapture(event.pointerId);
      dragRef.current = {
        kind: "pan",
        pane: "compare",
        pointerId: event.pointerId,
        lastX: event.clientX,
        lastY: event.clientY,
        moved: false,
        clearSelection: true
      };
    };

    const onComparePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
      const canvas = event.currentTarget;
      const rect = canvas.getBoundingClientRect();
      const cssPoint = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const current = dataRef.current;
      const disp = current.registration.display;
      const vp = viewportsRef.current.compare;
      const geo = compareGeometry(
        sizes.compare.width,
        sizes.compare.height,
        vp,
        disp.comparisonMode,
        disp.swipePosition,
        Math.max(1, refW),
        Math.max(1, refH)
      );
      const cursorVp =
        disp.comparisonMode === "sideBySide" &&
        geo.dividerX !== null &&
        cssPoint.x > geo.dividerX
          ? geo.mappedVp
          : geo.refVp;
      updateCursor("compare", cssPoint, viewportToNative(cssPoint, cursorVp));

      const drag = dragRef.current;
      if (drag && drag.pointerId === event.pointerId) {
        if (drag.kind === "divider") {
          const position = Math.max(
            0,
            Math.min(1, cssPoint.x / Math.max(1, sizes.compare.width))
          );
          drag.moved = true;
          patchDisplay({ swipePosition: position });
          return;
        }
        if (drag.kind === "pan") {
          if (disp.comparisonMode === "sideBySide") return;
          const dx = event.clientX - drag.lastX;
          const dy = event.clientY - drag.lastY;
          if (dx !== 0 || dy !== 0) {
            drag.lastX = event.clientX;
            drag.lastY = event.clientY;
            drag.moved = true;
            panPanes("compare", dx, dy);
          }
          return;
        }
        if (drag.kind === "marker") {
          drag.moved = true;
          if (drag.side === "ref") {
            const native = viewportToNative(cssPoint, geo.refVp);
            const target = {
              x: native.x - drag.offsetX,
              y: native.y - drag.offsetY
            };
            commitData((prev) => ({
              ...prev,
              controlPoints: prev.controlPoints.map((point) =>
                point.id === drag.id ? { ...point, ref: target } : point
              )
            }));
          } else {
            const native = viewportToNative(cssPoint, geo.mappedVp);
            const referenceTarget = {
              x: native.x - drag.offsetX,
              y: native.y - drag.offsetY
            };
            const model = drag.model ?? activeRef.current.model;
            commitData((prev) => ({
              ...prev,
              controlPoints: prev.controlPoints.map((point) => {
                if (point.id !== drag.id) return point;
                const inverted = invertRegistrationModel(model, referenceTarget);
                if (inverted) return { ...point, move: inverted };
                const mapped = applyRegistrationModel(model, point.move);
                if (!mapped || !Number.isFinite(mapped.x) || !Number.isFinite(mapped.y)) {
                  return point;
                }
                return {
                  ...point,
                  move: {
                    x: point.move.x + (referenceTarget.x - mapped.x),
                    y: point.move.y + (referenceTarget.y - mapped.y)
                  }
                };
              })
            }));
          }
          return;
        }
      }

      if (disp.showMarkers) {
        const mappedHit = hitMappedMarker(
          cssPoint,
          geo.mappedVp,
          geo.mappedClip,
          activeRef.current.model
        );
        const hit = mappedHit ?? hitRefMarker(cssPoint, geo.refVp, geo.refClip);
        setHoverId(hit ? hit.id : null);
      } else if (hoverId !== null) {
        setHoverId(null);
      }
    };

    // ---- Keyboard + imperative handle ----
    const handleKeyDown = useCallback(
      (event: KeyboardEvent): boolean => {
        if (shouldIgnoreShortcut(event)) return false;
        if (event.code === "Space") {
          const target = event.target as HTMLElement | null;
          if (target?.closest?.("button, a, [role='button']")) return false;
          if (!event.repeat) setSpaceHeld(true);
          event.preventDefault();
          return true;
        }
        const mod = event.metaKey || event.ctrlKey;
        if (mod && !event.altKey) {
          const key = eventKey(event);
          if (key === "z") {
            const handled = event.shiftKey ? redo() : undo();
            if (!handled) return false;
            event.preventDefault();
            return true;
          }
          if (key === "y") {
            if (!redo()) return false;
            event.preventDefault();
            return true;
          }
          return false;
        }
        if (mod || event.altKey) return false;
        if (event.key === "Escape") {
          if (pending) {
            setPending(null);
            event.preventDefault();
            return true;
          }
          if (placing) {
            setPlacing(false);
            event.preventDefault();
            return true;
          }
          if (selectedId) {
            setSelectedId(null);
            event.preventDefault();
            return true;
          }
          return false;
        }
        if (event.key === "Delete" || event.key === "Backspace") {
          if (busy || !selectedId) return false;
          event.preventDefault();
          deletePoint(selectedId);
          return true;
        }
        if (
          view === "compare" &&
          dataRef.current.registration.display.comparisonMode === "blink" &&
          (eventKey(event) === "b" || event.key.toLowerCase() === "b")
        ) {
          if (!event.repeat) setBlinkHold("after");
          event.preventDefault();
          return true;
        }
        const deltas: Record<string, [number, number]> = {
          ArrowLeft: [-1, 0],
          ArrowRight: [1, 0],
          ArrowUp: [0, -1],
          ArrowDown: [0, 1]
        };
        const delta = deltas[event.key];
        if (delta) {
          const step = event.shiftKey ? 10 : 1;
          if (nudgeSelected(delta[0] * step, delta[1] * step)) {
            event.preventDefault();
            return true;
          }
        }
        return false;
      },
      [undo, redo, pending, placing, selectedId, busy, deletePoint, view, nudgeSelected]
    );

    const handleKeyUp = useCallback((event: KeyboardEvent) => {
      if (event.code === "Space") {
        setSpaceHeld(false);
        return;
      }
      if (eventKey(event) === "b" || event.key.toLowerCase() === "b") {
        setBlinkHold(null);
      }
    }, []);

    const handleBlur = useCallback(() => {
      setSpaceHeld(false);
      setBlinkHold(null);
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        getSnapshot: () => cloneWorkbenchSnapshot(dataRef.current),
        undo,
        redo,
        canUndo: () => historyRef.current.past.length > 0,
        canRedo: () => historyRef.current.future.length > 0,
        handleKeyDown,
        handleKeyUp,
        handleBlur
      }),
      [undo, redo, handleKeyDown, handleKeyUp, handleBlur]
    );

    const round3 = (value: number): number =>
      Number.isFinite(value) ? Math.round(value * 1000) / 1000 : 0;

    const fitPointCount = useMemo(
      () =>
        points.filter(
          (point) =>
            roleOf(point) === "fit" &&
            Number.isFinite(point.ref.x) &&
            Number.isFinite(point.ref.y) &&
            Number.isFinite(point.move.x) &&
            Number.isFinite(point.move.y)
        ).length,
      [points]
    );
    const requiredFitPoints = minimumFitPoints(selectedSpec.kind);
    const indexById = useMemo(() => {
      const map = new Map<string, number>();
      points.forEach((point, index) => map.set(point.id, index));
      return map;
    }, [points]);

    const previewPending =
      previewKey !== null &&
      (previewState.key !== previewKey || previewState.status === "loading");
    const previewFailed =
      previewKey !== null &&
      previewState.key === previewKey &&
      previewState.status === "error";

    const togglePlacing = () => {
      if (points.length >= CONTROL_POINTS_MAX) {
        toast.warning(t("workspace:workbench.points.limitWarning", { max: CONTROL_POINTS_MAX }));
        return;
      }
      setPlacing((value) => {
        const next = !value;
        if (!next) setPending(null);
        else setPending(null);
        if (next) setSelectedId(null);
        return next;
      });
    };

    const stopPlacing = () => {
      setPlacing(false);
      setPending(null);
    };

    const oneToOneAll = () => {
      if (view === "split") {
        if (dataRef.current.registration.display.splitNavigation === "independent") {
          zoomPaneOneToOne("ref");
          zoomPaneOneToOne("move");
        } else {
          zoomPaneOneToOne("ref");
        }
      } else {
        zoomPaneOneToOne("compare");
      }
    };

    const toggleSort = (key: ControlPointSortKey) => {
      if (sortKey === key) {
        setSortDir((dir) => (dir === "asc" ? "desc" : "asc"));
      } else {
        setSortKey(key);
        setSortDir("asc");
      }
    };

    const sortArrow = (key: ControlPointSortKey): string =>
      sortKey === key ? (sortDir === "asc" ? " \u25b2" : " \u25bc") : "";

    const metricText = (value: number, um: number | null, hasData: boolean): string => {
      if (!hasData) return "\u2014";
      const base = `${value.toFixed(3)} px`;
      return um === null ? base : `${base} / ${um.toFixed(3)} \u00b5m`;
    };

    const warningText = (warning: { code: string; value?: number }): string => {
      const base = `workspace:workbench.diagnostics.warnings.${warning.code}`;
      if (warning.code === "foldover") {
        return t(base, { value: Math.round(warning.value ?? active.stats.foldoverCount) });
      }
      if (warning.code === "extrapolation") {
        const fraction = warning.value ?? active.stats.extrapolationFraction;
        return t(base, { percent: (fraction * 100).toFixed(1) });
      }
      if (warning.code === "local_scale_distortion") {
        return t(base, { value: (warning.value ?? 0).toFixed(2) });
      }
      if (warning.code === "high_residual") {
        return t(base, { value: (warning.value ?? active.stats.fitRms).toFixed(3) });
      }
      return t(base);
    };

    const backgroundPreset =
      data.exportConfig.background === "transparent" ||
      data.exportConfig.background === "#000000" ||
      data.exportConfig.background === "#ffffff"
        ? data.exportConfig.background
        : "custom";

    const splitPaneNode = (pane: "ref" | "move"): ReactNode => {
      const isRef = pane === "ref";
      const source = isRef ? referenceSource : moveSource;
      const image = isRef ? refImage : moveImage;
      const width = isRef ? refW : moveW;
      const height = isRef ? refH : moveH;
      const canvasRef = isRef ? refCanvasRef : moveCanvasRef;
      const hasImage = !!image && width > 0 && height > 0;
      const zoom = viewportsRef.current[pane].scale;
      const paneTitle = t(
        isRef ? "workspace:workbench.overlay.refPane" : "workspace:workbench.overlay.movePane"
      );
      return (
        <div
          key={pane}
          style={{
            position: "relative",
            flex: "1 1 0",
            minWidth: 0,
            minHeight: 0,
            overflow: "hidden",
            background: PANE_BACKGROUND
          }}
        >
          <canvas
            ref={canvasRef}
            className="registration-canvas"
            tabIndex={0}
            aria-label={paneTitle}
            data-testid={isRef ? "registration-ref-canvas" : "registration-move-canvas"}
            style={{
              position: "absolute",
              inset: 0,
              width: "100%",
              height: "100%",
              display: "block",
              touchAction: "none",
              cursor: spaceHeld
                ? "grab"
                : placing
                  ? "crosshair"
                  : hoverId
                    ? "pointer"
                    : "default"
            }}
            onPointerDown={(event) => onSplitPointerDown(pane, event)}
            onPointerMove={(event) => onSplitPointerMove(pane, event)}
            onPointerUp={finishDrag}
            onPointerCancel={finishDrag}
            onPointerLeave={() => onPanePointerLeave(pane)}
            onMouseDown={(event) => {
              if (event.button === 1) event.preventDefault();
            }}
          />
          <div
            style={{
              position: "absolute",
              top: 6,
              left: 8,
              display: "flex",
              gap: 4,
              alignItems: "center",
              pointerEvents: "none"
            }}
          >
            <span className="chip dark">{source ? source.name : paneTitle}</span>
            {source && <span className="chip dark">{Math.round(zoom * 100)}%</span>}
            {placing && pending?.[pane] && (
              <span className="chip warn">{t("workspace:workbench.points.escHint")}</span>
            )}
          </div>
          <div style={{ position: "absolute", top: 6, right: 8, display: "flex", gap: 4 }}>
            {source && (
              <>
                <button
                  className="btn sm"
                  onClick={() => fitPane(pane)}
                  title={t("workspace:workbench.controls.fitPane")}
                  aria-label={t("workspace:workbench.controls.fitPane")}
                >
                  {Ic.fit}
                </button>
                <button
                  className="btn sm"
                  onClick={() => zoomPaneOneToOne(pane)}
                  title={t("workspace:workbench.controls.oneToOnePane")}
                  aria-label={t("workspace:workbench.controls.oneToOnePane")}
                >
                  1:1
                </button>
              </>
            )}
          </div>
          {!source ? (
            <div
              style={{
                position: "absolute",
                inset: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                pointerEvents: "none",
                padding: 16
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
                  padding: "8px 12px",
                  textAlign: "center",
                  lineHeight: 1.6
                }}
              >
                {sources.length === 0
                  ? t("workspace:workbench.overlay.empty")
                  : t("workspace:workbench.overlay.assign")}
              </div>
            </div>
          ) : !hasImage ? (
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
              <span className="chip dark">{t("workspace:workbench.overlay.loading")}</span>
            </div>
          ) : null}
          {placing && pending?.[pane] && (
            <div
              className="m"
              style={{
                position: "absolute",
                bottom: 8,
                left: "50%",
                transform: "translateX(-50%)",
                fontSize: 10,
                color: "#e5c07b",
                background: "rgba(18,18,20,0.85)",
                border: "1px solid rgba(255,255,255,0.09)",
                borderRadius: 3,
                padding: "3px 8px",
                pointerEvents: "none",
                whiteSpace: "nowrap"
              }}
            >
              {t(
                pane === "ref"
                  ? "workspace:workbench.points.pendingRef"
                  : "workspace:workbench.points.pendingMove"
              )}
            </div>
          )}
          {display.showLoupe && cursor && cursor.pane === pane && (
            <canvas
              ref={loupeRef}
              width={132}
              height={132}
              style={{
                position: "absolute",
                right: 10,
                bottom: 10,
                width: 132,
                height: 132,
                border: "1px solid var(--l2)",
                borderRadius: 3,
                background: "#0b0b0c",
                pointerEvents: "none",
                boxShadow: "0 4px 16px rgba(0,0,0,0.45)"
              }}
            />
          )}
        </div>
      );
    };

    const activeZoom = viewportsRef.current[view === "split" ? "ref" : "compare"].scale;

    return (
      <>
        <section
          style={{
            display: "flex",
            flexDirection: "column",
            flex: "1 1 auto",
            minWidth: 0,
            minHeight: 0
          }}
        >
          {/* Center toolbar */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              padding: "5px 8px",
              borderBottom: "1px solid var(--l1)",
              flexWrap: "wrap",
              flex: "0 0 auto",
              background: "var(--panel)"
            }}
          >
            <div className="row" style={{ gap: 0 }}>
              <button
                className={"btn sm" + (view === "split" ? " on" : "")}
                onClick={() => {
                  setView("split");
                  setBlinkHold(null);
                }}
              >
                {t("workspace:workbench.tabs.split")}
              </button>
              <button
                className={"btn sm" + (view === "compare" ? " on" : "")}
                onClick={() => {
                  setView("compare");
                  setPending(null);
                  setBlinkHold(null);
                }}
              >
                {t("workspace:workbench.tabs.compare")}
              </button>
            </div>
            <button
              className={"btn sm" + (placing ? " on" : "")}
              onClick={togglePlacing}
              disabled={!referenceSource || !moveSource || points.length >= CONTROL_POINTS_MAX}
              title={placing ? t("workspace:workbench.points.stopPlacing") : t("workspace:workbench.points.addPair")}
            >
              {Ic.plus}{" "}
              {placing
                ? t("workspace:workbench.points.stopPlacing")
                : t("workspace:workbench.points.addPair")}
            </button>
            {view === "split" && placing && (
              <span className="chip dark">{t("workspace:workbench.points.placing")}</span>
            )}
            {view === "split" && pending?.ref && (
              <span className="chip warn">{t("workspace:workbench.points.pendingRef")}</span>
            )}
            {view === "split" && pending?.move && (
              <span className="chip warn">{t("workspace:workbench.points.pendingMove")}</span>
            )}
            {view === "compare" && (
              <>
                <select
                  className="input m"
                  aria-label={t("workspace:workbench.controls.compareMode")}
                  value={display.comparisonMode}
                  onChange={(event) =>
                    patchDisplay({
                      comparisonMode: event.target.value as WorkspaceComparisonMode
                    })
                  }
                  style={{ width: 118, fontSize: 10.5, padding: "2px 4px" }}
                >
                  {COMPARE_MODES.map((mode) => (
                    <option key={mode} value={mode}>
                      {t(`workspace:workbench.comparisonModes.${mode}`)}
                    </option>
                  ))}
                </select>
                {display.comparisonMode === "overlay" && (
                  <label
                    className="row"
                    style={{ gap: 4, fontSize: 10, color: "var(--ink2)" }}
                  >
                    <span>{t("workspace:workbench.controls.blend")}</span>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.01}
                      value={display.blend}
                      aria-label={t("workspace:workbench.controls.blend")}
                      onChange={(event) =>
                        patchDisplay({ blend: Number(event.target.value) })
                      }
                      style={{ width: 80 }}
                    />
                    <span className="m" style={{ fontSize: 9.5, width: 30 }}>
                      {Math.round(display.blend * 100)}%
                    </span>
                  </label>
                )}
                {display.comparisonMode === "checkerboard" && (
                  <NumberField
                    hideLabel
                    ariaLabel={t("workspace:workbench.controls.checker")}
                    label={t("workspace:workbench.controls.checker")}
                    value={round3(display.checkerSize)}
                    onChange={(value) => patchDisplay({ checkerSize: value })}
                    step={4}
                    min={4}
                    max={512}
                    width={48}
                    title={t("workspace:workbench.controls.checker")}
                  />
                )}
                {(display.comparisonMode === "swipe" ||
                  display.comparisonMode === "beforeAfter") && (
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={display.swipePosition}
                    aria-label={t("workspace:workbench.controls.swipe")}
                    title={t("workspace:workbench.controls.swipe")}
                    onChange={(event) =>
                      patchDisplay({ swipePosition: Number(event.target.value) })
                    }
                    style={{ width: 96 }}
                  />
                )}
                {display.comparisonMode === "blink" && (
                  <>
                    <NumberField
                      hideLabel
                      ariaLabel={t("workspace:workbench.display.blinkInterval")}
                      label={t("workspace:workbench.display.blinkInterval")}
                      value={round3(display.blinkIntervalMs)}
                      onChange={(value) => patchDisplay({ blinkIntervalMs: value })}
                      step={50}
                      min={100}
                      max={5000}
                      width={56}
                      title={t("workspace:workbench.display.blinkInterval")}
                    />
                    <span className="chip dark">
                      {t("workspace:workbench.controls.holdBlink")}
                    </span>
                  </>
                )}
              </>
            )}
            <div style={{ flex: 1 }} />
            <span className={"chip" + (active.source === "legacy" ? " dark" : "")}>
              {t(`workspace:workbench.sources.${active.source}`)}
            </span>
            <span className="chip dark">
              {t(`workspace:workbench.modelKinds.${active.spec.kind}`)}
            </span>
            {draftStale && (
              <span className="chip warn">{t("workspace:workbench.controls.stale")}</span>
            )}
            {appliedStale && (
              <span className="chip warn">{t("workspace:workbench.controls.appliedStale")}</span>
            )}
            <span className="m" style={{ fontSize: 9.5, color: "var(--ink3)" }}>
              {t("workspace:workbench.controls.zoom", {
                zoom: Math.round(activeZoom * 100)
              })}
            </span>
            <span
              className="m"
              style={{
                fontSize: 9.5,
                color: "var(--ink3)",
                minWidth: 112,
                textAlign: "right",
                fontVariantNumeric: "tabular-nums"
              }}
            >
              {cursor
                ? t("workspace:workbench.controls.cursorNative", {
                    x: clampText(cursor.native.x),
                    y: clampText(cursor.native.y)
                  })
                : "\u2014"}
            </span>
            <button
              className="btn sm"
              onClick={fitAllActive}
              title={t("workspace:workbench.controls.fitView")}
              aria-label={t("workspace:workbench.controls.fitView")}
            >
              {Ic.fit}
            </button>
            <button
              className="btn sm"
              onClick={oneToOneAll}
              title={t("workspace:workbench.controls.oneToOne")}
            >
              1:1
            </button>
            <button
              className="btn sm"
              onClick={() => undo()}
              disabled={!historyState.canUndo || busy}
              title={t("workspace:workbench.controls.undo")}
              aria-label={t("workspace:workbench.controls.undo")}
            >
              {Ic.undo}
            </button>
            <button
              className="btn sm"
              onClick={() => redo()}
              disabled={!historyState.canRedo || busy}
              title={t("workspace:workbench.controls.redo")}
              aria-label={t("workspace:workbench.controls.redo")}
            >
              {Ic.redo}
            </button>
          </div>

          {/* Stage */}
          <div
            style={{
              position: "relative",
              flex: "1 1 auto",
              minHeight: 180,
              background: PANE_BACKGROUND,
              overflow: "hidden"
            }}
          >
            {view === "split" ? (
              <div
                style={{
                  display: "flex",
                  height: "100%",
                  width: "100%",
                  gap: 1,
                  background: "var(--l1)"
                }}
              >
                {splitPaneNode("ref")}
                {splitPaneNode("move")}
              </div>
            ) : (
              <div
                style={{
                  position: "relative",
                  width: "100%",
                  height: "100%",
                  background: PANE_BACKGROUND,
                  overflow: "hidden"
                }}
              >
                <canvas
                  ref={compareCanvasRef}
                  className="registration-canvas"
                  tabIndex={0}
                  aria-label={t("workspace:workbench.tabs.compare")}
                  data-testid="registration-compare-canvas"
                  style={{
                    position: "absolute",
                    inset: 0,
                    width: "100%",
                    height: "100%",
                    display: "block",
                    touchAction: "none",
                    cursor: spaceHeld
                      ? "grab"
                      : placing
                        ? "crosshair"
                        : "default"
                  }}
                  onPointerDown={onComparePointerDown}
                  onPointerMove={onComparePointerMove}
                  onPointerUp={finishDrag}
                  onPointerCancel={finishDrag}
                  onPointerLeave={() => onPanePointerLeave("compare")}
                  onMouseDown={(event) => {
                    if (event.button === 1) event.preventDefault();
                  }}
                />
                <div
                  style={{
                    position: "absolute",
                    top: 6,
                    left: 8,
                    display: "flex",
                    gap: 4,
                    alignItems: "center",
                    pointerEvents: "none"
                  }}
                >
                  <span className="chip dark">
                    {t(`workspace:workbench.comparisonModes.${display.comparisonMode}`)}
                  </span>
                  {referenceSource && (
                    <span className="chip dark">{referenceSource.name}</span>
                  )}
                  {moveSource && <span className="chip dark">{moveSource.name}</span>}
                  {placing && (
                    <span className="chip warn">
                      {t("workspace:workbench.overlay.comparePlacementHint")}
                    </span>
                  )}
                </div>
                <div
                  style={{
                    position: "absolute",
                    top: 6,
                    right: 8,
                    display: "flex",
                    gap: 4
                  }}
                >
                  {referenceSource && moveSource && (
                    <>
                      <button
                        className="btn sm"
                        onClick={() => fitPane("compare")}
                        title={t("workspace:workbench.controls.fitPane")}
                        aria-label={t("workspace:workbench.controls.fitPane")}
                      >
                        {Ic.fit}
                      </button>
                      <button
                        className="btn sm"
                        onClick={() => zoomPaneOneToOne("compare")}
                        title={t("workspace:workbench.controls.oneToOnePane")}
                        aria-label={t("workspace:workbench.controls.oneToOnePane")}
                      >
                        1:1
                      </button>
                    </>
                  )}
                </div>
                {(!referenceSource || !moveSource) && (
                  <div
                    style={{
                      position: "absolute",
                      inset: 0,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      pointerEvents: "none",
                      padding: 16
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
                        padding: "8px 12px",
                        textAlign: "center",
                        lineHeight: 1.6
                      }}
                    >
                      {sources.length === 0
                        ? t("workspace:workbench.overlay.empty")
                        : t("workspace:workbench.overlay.assign")}
                    </div>
                  </div>
                )}
                {referenceSource && moveSource && previewFailed && (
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
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        fontSize: 11,
                        color: "#ff8f8f",
                        background: "rgba(18,18,20,0.88)",
                        border: "1px solid rgba(255,107,107,0.35)",
                        borderRadius: 3,
                        padding: "8px 12px"
                      }}
                    >
                      <span>
                        {t("workspace:workbench.overlay.error", {
                          message: previewState.error ?? "preview_failed"
                        })}
                      </span>
                      <button
                        className="btn sm"
                        style={{ pointerEvents: "auto" }}
                        onClick={() => {
                          previewCanvasRef.current = null;
                          engineRef.current?.clearCache();
                          setPreviewRetry((value) => value + 1);
                        }}
                      >
                        {Ic.refresh} {t("workspace:workbench.overlay.retry")}
                      </button>
                    </div>
                  </div>
                )}
                {referenceSource && moveSource && previewPending && !previewFailed && (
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
                    <span className="chip dark">
                      {t("workspace:workbench.overlay.loading")}
                    </span>
                  </div>
                )}
                {placing && (
                  <div
                    className="m"
                    style={{
                      position: "absolute",
                      bottom: 8,
                      left: "50%",
                      transform: "translateX(-50%)",
                      fontSize: 10,
                      color: "#e5c07b",
                      background: "rgba(18,18,20,0.85)",
                      border: "1px solid rgba(255,255,255,0.09)",
                      borderRadius: 3,
                      padding: "3px 8px",
                      pointerEvents: "none",
                      whiteSpace: "nowrap"
                    }}
                  >
                    {t("workspace:workbench.overlay.comparePlacementHint")} -{" "}
                    {t("workspace:workbench.points.escHint")}
                  </div>
                )}
                {display.showLoupe &&
                  cursor &&
                  cursor.pane === "compare" &&
                  previewState.status === "ready" && (
                    <canvas
                      ref={loupeRef}
                      width={132}
                      height={132}
                      style={{
                        position: "absolute",
                        right: 10,
                        bottom: 10,
                        width: 132,
                        height: 132,
                        border: "1px solid var(--l2)",
                        borderRadius: 3,
                        background: "#0b0b0c",
                        pointerEvents: "none",
                        boxShadow: "0 4px 16px rgba(0,0,0,0.45)"
                      }}
                    />
                  )}
              </div>
            )}
          </div>
          {resultBanner}
        </section>

        {/* Right column */}
        <aside
          className="registration-sidebar"
          aria-label={t("workspace:workbench.controls.sidebarAria")}
        >
          <CollapsibleSection
            title={t("workspace:workbench.sections.model")}
            right={
              <span className="chip dark">
                {t(`workspace:workbench.sources.${active.source}`)}
              </span>
            }
          >
            <label className="m" style={{ display: "block", fontSize: 10, color: "var(--ink3)", marginBottom: 3 }}>
              {t("workspace:workbench.fit.modelLabel")}
            </label>
            <select
              className="input"
              aria-label={t("workspace:workbench.fit.modelLabel")}
              value={selectedSpec.kind}
              onChange={(event) =>
                patchSelectedSpec({ kind: event.target.value as RegistrationModelKind })
              }
              style={{ width: "100%", fontSize: 11, padding: "3px 5px" }}
            >
              {REGISTRATION_MODEL_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {t(`workspace:workbench.modelKinds.${kind}`)}
                </option>
              ))}
            </select>
            <div style={{ marginTop: 6 }}>
              {selectedSpec.kind === "similarity" &&
                checkboxRow(
                  t("workspace:workbench.fit.allowReflection"),
                  selectedSpec.allowReflection === true,
                  (checked) => patchSelectedSpec({ allowReflection: checked })
                )}
              {selectedSpec.kind === "tps" && (
                <NumberField
                  label={t("workspace:workbench.fit.tpsSmoothing")}
                  value={round3(selectedSpec.tpsSmoothing ?? 0)}
                  onChange={(value) => patchSelectedSpec({ tpsSmoothing: value })}
                  step={0.05}
                  min={0}
                  max={100}
                  width={70}
                />
              )}
              {selectedSpec.kind === "piecewiseAffine" &&
                checkboxRow(
                  t("workspace:workbench.fit.piecewiseClamp"),
                  selectedSpec.piecewiseClamp !== false,
                  (checked) => patchSelectedSpec({ piecewiseClamp: checked })
                )}
            </div>
            {fitPointCount < requiredFitPoints && (
              <div
                className="m"
                style={{ fontSize: 10, color: "var(--warn)", marginTop: 5, lineHeight: 1.5 }}
              >
                {t("workspace:workbench.fit.minPoints", {
                  count: requiredFitPoints,
                  have: fitPointCount
                })}
              </div>
            )}
            <button
              className="btn accent sm"
              onClick={fitSelected}
              disabled={fitPointCount < requiredFitPoints || busy}
              style={{ width: "100%", justifyContent: "center", marginTop: 7 }}
            >
              {Ic.play} {t("workspace:workbench.fit.calculate")}
            </button>
            {fitError && (
              <div
                className="m"
                role="alert"
                style={{
                  marginTop: 6,
                  fontSize: 10,
                  color: "var(--err)",
                  background: "var(--errBg)",
                  border: "1px solid rgba(255,107,107,0.3)",
                  borderRadius: 3,
                  padding: "5px 7px",
                  lineHeight: 1.5
                }}
              >
                {t(`workspace:workbench.fit.errors.${fitError}`)}
              </div>
            )}
            {data.draft && (
              <div
                style={{
                  marginTop: 7,
                  border: "1px solid var(--l1)",
                  borderRadius: 3,
                  padding: 7,
                  background: "var(--card)"
                }}
              >
                <div className="row" style={{ justifyContent: "space-between", gap: 4 }}>
                  <span style={{ fontSize: 10.5, fontWeight: 600, color: "var(--ink)" }}>
                    {t("workspace:workbench.fit.draftTitle")}
                  </span>
                  <span className="chip warn">{t("workspace:workbench.sources.draft")}</span>
                </div>
                <div className="m" style={{ fontSize: 10, color: "var(--ink2)", marginTop: 4, lineHeight: 1.55 }}>
                  {t("workspace:workbench.fit.draftMeta", {
                    model: t(`workspace:workbench.modelKinds.${data.draft.spec.kind}`),
                    points: data.draft.fitPointCount,
                    rms: data.draft.fitRms.toFixed(3)
                  })}
                  <br />
                  {data.draft.checkPointCount && data.draft.checkRms !== null && data.draft.checkRms !== undefined
                    ? t("workspace:workbench.fit.draftCheck", {
                        rms: data.draft.checkRms.toFixed(3),
                        count: data.draft.checkPointCount
                      })
                    : t("workspace:workbench.fit.draftNoCheck")}
                </div>
                {draftStale && (
                  <div className="m" style={{ fontSize: 10, color: "var(--warn)", marginTop: 5, lineHeight: 1.5 }}>
                    {t("workspace:workbench.fit.draftStale")}
                  </div>
                )}
                <div className="row" style={{ gap: 4, marginTop: 6 }}>
                  <button
                    className="btn accent sm"
                    onClick={applyDraft}
                    disabled={draftStale || busy}
                    style={{ flex: "1 1 auto", justifyContent: "center" }}
                  >
                    {Ic.check} {t("workspace:workbench.fit.apply")}
                  </button>
                  <button className="btn sm" onClick={discardDraft} disabled={busy}>
                    {t("workspace:workbench.fit.discard")}
                  </button>
                </div>
              </div>
            )}
            {data.registration.appliedModel && (
              <div
                style={{
                  marginTop: 7,
                  border: "1px solid var(--l1)",
                  borderRadius: 3,
                  padding: 7,
                  background: "var(--card)"
                }}
              >
                <div className="row" style={{ justifyContent: "space-between", gap: 4 }}>
                  <span style={{ fontSize: 10.5, fontWeight: 600, color: "var(--ink)" }}>
                    {t("workspace:workbench.fit.appliedTitle")}
                  </span>
                  <span className="chip ok">{t("workspace:workbench.sources.applied")}</span>
                </div>
                <div className="m" style={{ fontSize: 10, color: "var(--ink2)", marginTop: 4, lineHeight: 1.55 }}>
                  {t("workspace:workbench.fit.appliedMeta", {
                    model: t(
                      `workspace:workbench.modelKinds.${data.registration.appliedModel.spec.kind}`
                    ),
                    points: data.registration.appliedModel.fitPointCount,
                    rms: data.registration.appliedModel.fitRms.toFixed(3)
                  })}
                  <br />
                  {(data.registration.appliedModel.checkPointCount ?? 0) > 0 &&
                  data.registration.appliedModel.checkRms !== null &&
                  data.registration.appliedModel.checkRms !== undefined
                    ? t("workspace:workbench.fit.draftCheck", {
                        rms: data.registration.appliedModel.checkRms.toFixed(3),
                        count: data.registration.appliedModel.checkPointCount ?? 0
                      })
                    : t("workspace:workbench.fit.draftNoCheck")}
                </div>
                {appliedStale && (
                  <div className="m" style={{ fontSize: 10, color: "var(--warn)", marginTop: 5, lineHeight: 1.5 }}>
                    {t("workspace:workbench.fit.appliedStale")}
                  </div>
                )}
                <div className="row" style={{ gap: 4, marginTop: 6 }}>
                  <button
                    className="btn sm"
                    onClick={resetCorrection}
                    disabled={busy}
                    style={{ flex: "1 1 auto", justifyContent: "center" }}
                  >
                    {t("workspace:workbench.fit.resetCorrection")}
                  </button>
                  <button
                    className="btn sm"
                    onClick={revertToBase}
                    disabled={busy}
                    style={{ flex: "1 1 auto", justifyContent: "center" }}
                  >
                    {t("workspace:workbench.fit.revert")}
                  </button>
                </div>
              </div>
            )}
            {active.source === "legacy" && (
              <div className="m" style={{ fontSize: 9.5, color: "var(--ink3)", marginTop: 7, lineHeight: 1.55 }}>
                {t("workspace:workbench.fit.legacyNote")}
              </div>
            )}
          </CollapsibleSection>

          <CollapsibleSection
            title={`${t("workspace:workbench.sections.points")} (${points.length} / ${CONTROL_POINTS_MAX})`}
            right={
              <button
                className={"btn sm" + (placing ? " on" : "")}
                onClick={togglePlacing}
                disabled={!referenceSource || !moveSource || points.length >= CONTROL_POINTS_MAX}
                title={placing ? t("workspace:workbench.points.stopPlacing") : t("workspace:workbench.points.addPair")}
              >
                {Ic.plus}{" "}
                {placing
                  ? t("workspace:workbench.points.stopPlacing")
                  : t("workspace:workbench.points.addPair")}
              </button>
            }
          >
            {placing && (
              <div
                className="row"
                style={{
                  gap: 6,
                  justifyContent: "space-between",
                  marginBottom: 6,
                  padding: "5px 7px",
                  border: "1px solid rgba(255,200,87,0.35)",
                  background: "rgba(255,200,87,0.08)",
                  borderRadius: 3
                }}
              >
                <span className="m" style={{ fontSize: 10, color: "var(--warn)", lineHeight: 1.45 }}>
                  {t("workspace:workbench.points.placing")}
                </span>
                <button className="btn sm" onClick={stopPlacing}>
                  {t("workspace:workbench.points.stopPlacing")}
                </button>
              </div>
            )}
            {(pending?.ref || pending?.move) && (
              <div className="row" style={{ gap: 4, marginBottom: 6, flexWrap: "wrap" }}>
                <span className="chip warn">
                  {pending?.ref
                    ? t("workspace:workbench.points.pendingRef")
                    : t("workspace:workbench.points.pendingMove")}
                </span>
                <span className="chip dark">{t("workspace:workbench.points.escHint")}</span>
                <button
                  className="btn ghost sm"
                  onClick={() => setPending(null)}
                >
                  {t("workspace:workbench.points.escHint")}
                </button>
              </div>
            )}
            {points.length >= CONTROL_POINTS_MAX && (
              <div
                className="m"
                style={{ fontSize: 10, color: "var(--warn)", marginBottom: 6 }}
              >
                {t("workspace:workbench.points.limitWarning", { max: CONTROL_POINTS_MAX })}
              </div>
            )}
            <div className="row" style={{ gap: 4, marginBottom: 6, flexWrap: "wrap" }}>
              <input
                className="input m"
                type="search"
                aria-label={t("workspace:workbench.points.search")}
                placeholder={t("workspace:workbench.points.search")}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                style={{ flex: "1 1 100px", minWidth: 80, fontSize: 10.5, padding: "3px 5px" }}
              />
              <select
                className="input m"
                aria-label={t("workspace:workbench.points.roleFilter")}
                value={roleFilter}
                onChange={(event) =>
                  setRoleFilter(event.target.value as "all" | ControlPointRole)
                }
                style={{ width: 88, fontSize: 10.5, padding: "3px 4px" }}
              >
                <option value="all">{t("workspace:workbench.points.allRoles")}</option>
                {CONTROL_POINT_ROLES.map((role) => (
                  <option key={role} value={role}>
                    {t(`workspace:workbench.roles.${role}`)}
                  </option>
                ))}
              </select>
              <button
                className="btn sm"
                onClick={() => importInputRef.current?.click()}
                title={t("workspace:workbench.points.import")}
              >
                {Ic.upload} {t("workspace:workbench.points.import")}
              </button>
              <button
                className="btn sm"
                onClick={() => exportPoints("csv")}
                title={t("workspace:workbench.points.exportCsv")}
              >
                {Ic.download} {t("workspace:workbench.points.exportCsv")}
              </button>
              <button
                className="btn sm"
                onClick={() => exportPoints("json")}
                title={t("workspace:workbench.points.exportJson")}
              >
                {Ic.download} {t("workspace:workbench.points.exportJson")}
              </button>
              <input
                ref={importInputRef}
                type="file"
                accept=".json,.csv,application/json,text/csv"
                style={{ display: "none" }}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void handleImportFile(file);
                }}
              />
            </div>
            {importError && (
              <div
                className="m"
                role="alert"
                style={{
                  fontSize: 10,
                  color: "var(--err)",
                  background: "var(--errBg)",
                  border: "1px solid rgba(255,107,107,0.3)",
                  borderRadius: 3,
                  padding: "5px 7px",
                  marginBottom: 6,
                  lineHeight: 1.5
                }}
              >
                {importError}
              </div>
            )}
            {points.length === 0 ? (
              <div className="m" style={{ fontSize: 10, color: "var(--ink3)", lineHeight: 1.55 }}>
                {t("workspace:workbench.points.empty")}
              </div>
            ) : (
              <div
                style={{
                  overflow: "auto",
                  maxHeight: 260,
                  border: "1px solid var(--l1)",
                  borderRadius: 3
                }}
              >
                <table
                  style={{
                    width: "100%",
                    borderCollapse: "collapse",
                    fontSize: 10,
                    fontVariantNumeric: "tabular-nums"
                  }}
                >
                  <thead>
                    <tr style={{ background: "var(--panel)" }}>
                      {(
                        [
                          ["index", "#"],
                          ["role", t("workspace:workbench.points.sort.role")],
                          ["refX", t("workspace:workbench.points.sort.refX")],
                          ["refY", t("workspace:workbench.points.sort.refY")],
                          ["moveX", t("workspace:workbench.points.sort.moveX")],
                          ["moveY", t("workspace:workbench.points.sort.moveY")]
                        ] as Array<[ControlPointSortKey, string]>
                      ).map(([key, label]) => (
                        <th key={key} style={{ padding: "2px 2px", textAlign: "left" }}>
                          <button
                            className="btn ghost sm"
                            onClick={() => toggleSort(key)}
                            title={`${label} - ${
                              sortKey === key && sortDir === "desc"
                                ? t("workspace:workbench.points.sortDesc")
                                : t("workspace:workbench.points.sortAsc")
                            }`}
                            style={{
                              padding: "1px 2px",
                              fontSize: 9.5,
                              color: "var(--ink2)",
                              fontWeight: 600
                            }}
                          >
                            {label}
                            {sortArrow(key)}
                          </button>
                        </th>
                      ))}
                      <th style={{ width: 44 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {visiblePoints.map((point) => {
                      const pairNo = (indexById.get(point.id) ?? 0) + 1;
                      const role = roleOf(point);
                      const selected = selectedId === point.id;
                      const hidden = hiddenIds.has(point.id);
                      return (
                        <tr
                          key={point.id}
                          onClick={() => {
                            setSelectedId(point.id);
                            setNudgeSide("ref");
                          }}
                          style={{
                            background: selected ? "var(--accentBg)" : "transparent",
                            opacity: hidden ? 0.55 : 1,
                            cursor: "pointer"
                          }}
                        >
                          <td style={{ padding: "1px 3px", color: "var(--ink3)" }}>
                            {pairNo}
                          </td>
                          <td style={{ padding: "1px 2px" }}>
                            <select
                              className="input m"
                              aria-label={`${t("workspace:workbench.points.sort.role")} ${pairNo}`}
                              value={role}
                              onChange={(event) =>
                                changePointRole(point.id, event.target.value as ControlPointRole)
                              }
                              onClick={(event) => event.stopPropagation()}
                              style={{ width: 62, fontSize: 9.5, padding: "1px 2px" }}
                            >
                              {CONTROL_POINT_ROLES.map((entry) => (
                                <option key={entry} value={entry}>
                                  {t(`workspace:workbench.roles.${entry}`)}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td style={{ padding: "1px 1px" }}>
                            <NumberField
                              hideLabel
                              ariaLabel={`${t("workspace:registration.refX")} ${pairNo}`}
                              label={t("workspace:registration.refX")}
                              value={round3(point.ref.x)}
                              onChange={(value) =>
                                updatePointCoord(point.id, "ref", "x", value)
                              }
                              onEditStart={() => beginPointEdit(point.id, "ref")}
                              step={0.25}
                              width={42}
                            />
                          </td>
                          <td style={{ padding: "1px 1px" }}>
                            <NumberField
                              hideLabel
                              ariaLabel={`${t("workspace:registration.refY")} ${pairNo}`}
                              label={t("workspace:registration.refY")}
                              value={round3(point.ref.y)}
                              onChange={(value) =>
                                updatePointCoord(point.id, "ref", "y", value)
                              }
                              onEditStart={() => beginPointEdit(point.id, "ref")}
                              step={0.25}
                              width={42}
                            />
                          </td>
                          <td style={{ padding: "1px 1px" }}>
                            <NumberField
                              hideLabel
                              ariaLabel={`${t("workspace:registration.moveX")} ${pairNo}`}
                              label={t("workspace:registration.moveX")}
                              value={round3(point.move.x)}
                              onChange={(value) =>
                                updatePointCoord(point.id, "move", "x", value)
                              }
                              onEditStart={() => beginPointEdit(point.id, "move")}
                              step={0.25}
                              width={42}
                            />
                          </td>
                          <td style={{ padding: "1px 1px" }}>
                            <NumberField
                              hideLabel
                              ariaLabel={`${t("workspace:registration.moveY")} ${pairNo}`}
                              label={t("workspace:registration.moveY")}
                              value={round3(point.move.y)}
                              onChange={(value) =>
                                updatePointCoord(point.id, "move", "y", value)
                              }
                              onEditStart={() => beginPointEdit(point.id, "move")}
                              step={0.25}
                              width={42}
                            />
                          </td>
                          <td style={{ padding: "1px 1px", whiteSpace: "nowrap" }}>
                            <button
                              className="btn ghost sm"
                              onClick={(event) => {
                                event.stopPropagation();
                                toggleHidden(point.id);
                              }}
                              title={
                                hidden
                                  ? t("workspace:workbench.points.show")
                                  : t("workspace:workbench.points.hide")
                              }
                              aria-label={
                                hidden
                                  ? t("workspace:workbench.points.show")
                                  : t("workspace:workbench.points.hide")
                              }
                              style={{ padding: 2 }}
                            >
                              {hidden ? Ic.eyeOff : Ic.eye}
                            </button>
                            <button
                              className="btn ghost sm"
                              onClick={(event) => {
                                event.stopPropagation();
                                deletePoint(point.id);
                              }}
                              title={t("workspace:workbench.points.delete")}
                              aria-label={t("workspace:workbench.points.delete")}
                              disabled={busy}
                              style={{ padding: 2 }}
                            >
                              {Ic.trash}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {visiblePoints.length === 0 && (
                  <div
                    className="m"
                    style={{ fontSize: 10, color: "var(--ink3)", padding: "8px 6px", textAlign: "center" }}
                  >
                    {t("workspace:workbench.points.filteredEmpty")}
                  </div>
                )}
              </div>
            )}
            <div style={{ marginTop: 6 }}>
              {selectedPoint ? (
                <>
                  <div className="row" style={{ justifyContent: "space-between", gap: 4 }}>
                    <span className="chip">
                      {t("workspace:workbench.points.selected", {
                        index: (selectedIndex >= 0 ? selectedIndex : 0) + 1
                      })}
                    </span>
                    <div className="row" style={{ gap: 3 }}>
                      <span className="m" style={{ fontSize: 9.5, color: "var(--ink3)" }}>
                        {t("workspace:workbench.points.nudgeSide")}
                      </span>
                      <button
                        className={"btn sm" + (nudgeSide === "ref" ? " on" : "")}
                        onClick={() => setNudgeSide("ref")}
                      >
                        {t("workspace:workbench.points.nudgeRef")}
                      </button>
                      <button
                        className={"btn sm" + (nudgeSide === "move" ? " on" : "")}
                        onClick={() => setNudgeSide("move")}
                      >
                        {t("workspace:workbench.points.nudgeMove")}
                      </button>
                    </div>
                  </div>
                  <div className="row" style={{ gap: 3, marginTop: 5 }}>
                    <button
                      className="btn sm"
                      onClick={() => nudgeSelected(-1, 0)}
                      title={t("workspace:workbench.points.nudgeHint")}
                      aria-label={t("workspace:workbench.points.nudgeLeft")}
                    >
                      {"\u2190"}
                    </button>
                    <button
                      className="btn sm"
                      onClick={() => nudgeSelected(0, -1)}
                      title={t("workspace:workbench.points.nudgeHint")}
                      aria-label={t("workspace:workbench.points.nudgeUp")}
                    >
                      {"\u2191"}
                    </button>
                    <button
                      className="btn sm"
                      onClick={() => nudgeSelected(0, 1)}
                      title={t("workspace:workbench.points.nudgeHint")}
                      aria-label={t("workspace:workbench.points.nudgeDown")}
                    >
                      {"\u2193"}
                    </button>
                    <button
                      className="btn sm"
                      onClick={() => nudgeSelected(1, 0)}
                      title={t("workspace:workbench.points.nudgeHint")}
                      aria-label={t("workspace:workbench.points.nudgeRight")}
                    >
                      {"\u2192"}
                    </button>
                    <button
                      className="btn ghost sm"
                      onClick={() => deletePoint(selectedPoint.id)}
                      disabled={busy}
                      title={t("workspace:workbench.points.delete")}
                    >
                      {Ic.trash} {t("workspace:workbench.points.delete")}
                    </button>
                  </div>
                  <div className="m" style={{ fontSize: 9.5, color: "var(--ink3)", marginTop: 4 }}>
                    {t("workspace:workbench.points.nudgeHint")}
                  </div>
                </>
              ) : (
                <div className="m" style={{ fontSize: 10, color: "var(--ink3)" }}>
                  {t("workspace:workbench.points.noneSelected")}
                </div>
              )}
            </div>
          </CollapsibleSection>

          <CollapsibleSection title={t("workspace:workbench.sections.diagnostics")}>
            <div className="row" style={{ gap: 4, marginBottom: 6, flexWrap: "wrap" }}>
              <span className="chip dark">{t(`workspace:workbench.sources.${active.source}`)}</span>
              <span className="chip dark">{t(`workspace:workbench.modelKinds.${active.spec.kind}`)}</span>
            </div>
            <div className="m" style={{ fontSize: 9.5, color: "var(--ink3)", marginBottom: 5 }}>
              {t("workspace:workbench.diagnostics.counts", {
                fit: active.stats.fitCountUsed,
                check: active.stats.checkCountUsed,
                disabled: active.stats.disabledCount
              })}
            </div>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr 1fr",
                gap: 4,
                marginBottom: 6
              }}
            >
              {(
                [
                  [
                    t("workspace:workbench.diagnostics.rmse"),
                    metricText(active.stats.rmse, active.stats.rmseUm, active.stats.count > 0)
                  ],
                  [
                    t("workspace:workbench.diagnostics.mean"),
                    metricText(active.stats.mean, active.stats.meanUm, active.stats.count > 0)
                  ],
                  [
                    t("workspace:workbench.diagnostics.median"),
                    metricText(active.stats.median, active.stats.medianUm, active.stats.count > 0)
                  ],
                  [
                    t("workspace:workbench.diagnostics.max"),
                    metricText(active.stats.max, active.stats.maxUm, active.stats.count > 0)
                  ],
                  [
                    t("workspace:workbench.diagnostics.p95"),
                    metricText(active.stats.p95, active.stats.p95Um, active.stats.count > 0)
                  ],
                  [
                    t("workspace:workbench.diagnostics.fitRms"),
                    metricText(
                      active.stats.fitRms,
                      active.stats.fitRmsUm,
                      active.stats.fitCountUsed > 0
                    )
                  ]
                ] as Array<[string, string]>
              ).map(([label, value]) => (
                <div
                  key={label}
                  style={{
                    border: "1px solid var(--l1)",
                    borderRadius: 3,
                    padding: "4px 5px",
                    background: "var(--card)",
                    minWidth: 0
                  }}
                >
                  <div className="m" style={{ fontSize: 8.5, color: "var(--ink3)", textTransform: "uppercase", letterSpacing: 0.3 }}>
                    {label}
                  </div>
                  <div
                    className="m"
                    style={{
                      fontSize: 10,
                      color: "var(--ink)",
                      fontVariantNumeric: "tabular-nums",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap"
                    }}
                    title={value}
                  >
                    {value}
                  </div>
                </div>
              ))}
            </div>
            <div className="m" style={{ fontSize: 10, color: "var(--ink2)", lineHeight: 1.55 }}>
              {active.stats.checkCountUsed > 0
                ? `${t("workspace:workbench.diagnostics.checkRms")}: ${metricText(
                    active.stats.checkRms,
                    active.stats.checkRmsUm,
                    true
                  )} (${t("workspace:workbench.diagnostics.checkCount", {
                    count: active.stats.checkCountUsed
                  })})`
                : t("workspace:workbench.diagnostics.noCheck")}
            </div>
            {active.stats.pixelSizeUm === null && (
              <div className="m" style={{ fontSize: 9.5, color: "var(--ink3)", marginTop: 3, lineHeight: 1.5 }}>
                {t("workspace:workbench.diagnostics.notCalibrated")}
              </div>
            )}
            <div style={{ marginTop: 6 }}>
              {checkboxRow(
                t("workspace:workbench.diagnostics.loo"),
                loo,
                (checked) => setLoo(checked)
              )}
              {loo && active.stats.looRms !== null && (
                <div className="m" style={{ fontSize: 10, color: "var(--ink2)", marginTop: 3 }}>
                  {t("workspace:workbench.diagnostics.looValue", {
                    rms: active.stats.looRms.toFixed(3),
                    count: active.stats.looCount
                  })}
                </div>
              )}
              {loo && active.stats.looRms === null && active.stats.looHint && (
                <div className="m" style={{ fontSize: 9.5, color: "var(--warn)", marginTop: 3 }}>
                  {t(`workspace:workbench.diagnostics.looHints.${active.stats.looHint}`)}
                </div>
              )}
            </div>
            {active.stats.warnings.length > 0 && (
              <div style={{ marginTop: 7, display: "flex", flexDirection: "column", gap: 3 }}>
                {active.stats.warnings.map((warning, index) => {
                  const color =
                    warning.severity === "error"
                      ? "var(--err)"
                      : warning.severity === "warn"
                        ? "var(--warn)"
                        : "var(--ink2)";
                  return (
                    <div
                      key={`${warning.code}-${index}`}
                      className="m"
                      style={{ fontSize: 9.5, color, lineHeight: 1.45, display: "flex", gap: 4 }}
                    >
                      <span style={{ flex: "0 0 auto", marginTop: 1 }}>
                        {warning.severity === "info" ? "\u2022" : Ic.warn}
                      </span>
                      <span>{warningText(warning)}</span>
                    </div>
                  );
                })}
              </div>
            )}
            <div className="m" style={{ fontSize: 9.5, color: "var(--ink3)", marginTop: 6, lineHeight: 1.55 }}>
              {t("workspace:workbench.diagnostics.localScale", {
                min: active.stats.localScaleMin.toFixed(4),
                max: active.stats.localScaleMax.toFixed(4)
              })}
              <br />
              {t("workspace:workbench.diagnostics.extrapolationCount", {
                count: active.stats.extrapolationCount
              })}{" "}
              -{" "}
              {t("workspace:workbench.diagnostics.foldoverCount", {
                count: active.stats.foldoverCount
              })}
              {active.stats.reflected ? ` - ${t("workspace:workbench.diagnostics.reflected")}` : ""}
            </div>
            <button
              className="btn sm"
              onClick={() => setCompareOpen((value) => !value)}
              disabled={fitPointCount === 0}
              style={{ width: "100%", justifyContent: "center", marginTop: 7 }}
            >
              {t("workspace:workbench.diagnostics.compareModels")}
            </button>
            {compareOpen && (
              <div
                style={{
                  marginTop: 6,
                  overflow: "auto",
                  border: "1px solid var(--l1)",
                  borderRadius: 3
                }}
              >
                <table
                  style={{
                    width: "100%",
                    borderCollapse: "collapse",
                    fontSize: 9.5,
                    fontVariantNumeric: "tabular-nums"
                  }}
                >
                  <thead>
                    <tr style={{ background: "var(--panel)" }}>
                      <th style={{ textAlign: "left", padding: "2px 4px" }}>
                        {t("workspace:workbench.diagnostics.table.model")}
                      </th>
                      <th style={{ textAlign: "right", padding: "2px 3px" }}>
                        {t("workspace:workbench.diagnostics.table.fitRms")}
                      </th>
                      <th style={{ textAlign: "right", padding: "2px 3px" }}>
                        {t("workspace:workbench.diagnostics.table.checkRms")}
                      </th>
                      <th style={{ textAlign: "right", padding: "2px 3px" }}>
                        {t("workspace:workbench.diagnostics.table.rmse")}
                      </th>
                      <th style={{ padding: "2px 2px" }} />
                    </tr>
                  </thead>
                  <tbody>
                    {compareRows.map((row) => (
                      <tr
                        key={row.modelKind}
                        style={{
                          borderTop: "1px solid var(--l1)",
                          background:
                            row.ok && compareSpecsEqual(row.spec, selectedSpec)
                              ? "var(--accentBg)"
                              : "transparent"
                        }}
                      >
                        <td style={{ padding: "2px 4px", whiteSpace: "nowrap" }}>
                          {t(`workspace:workbench.modelKinds.${row.modelKind}`)}
                        </td>
                        {row.ok ? (
                          <>
                            <td style={{ textAlign: "right", padding: "2px 3px" }}>
                              {row.fitRms.toFixed(3)}
                            </td>
                            <td style={{ textAlign: "right", padding: "2px 3px" }}>
                              {row.checkRms === null
                                ? "\u2014"
                                : row.checkRms.toFixed(3)}
                            </td>
                            <td style={{ textAlign: "right", padding: "2px 3px" }}>
                              {row.rmse.toFixed(3)}
                            </td>
                            <td style={{ padding: "2px 2px" }}>
                              <button
                                className="btn sm"
                                onClick={() => patchSelectedSpec(row.spec)}
                                title={t("workspace:workbench.diagnostics.use")}
                              >
                                {t("workspace:workbench.diagnostics.use")}
                              </button>
                            </td>
                          </>
                        ) : (
                          <td colSpan={4} style={{ padding: "2px 4px", color: "var(--err)" }}>
                            {t(`workspace:workbench.fit.errors.${row.error ?? "fit_failed"}`)}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {compareOpen && (
              <div className="m" style={{ fontSize: 9, color: "var(--ink3)", marginTop: 4, lineHeight: 1.45 }}>
                {t("workspace:workbench.diagnostics.compareHint")}
              </div>
            )}
          </CollapsibleSection>

          <CollapsibleSection title={t("workspace:workbench.sections.display")} defaultOpen={false}>
            {checkboxRow(
              t("workspace:workbench.display.markers"),
              display.showMarkers,
              (checked) => patchDisplay({ showMarkers: checked })
            )}
            {checkboxRow(
              t("workspace:workbench.display.grid"),
              display.showGrid,
              (checked) => patchDisplay({ showGrid: checked })
            )}
            {checkboxRow(
              t("workspace:workbench.display.residuals"),
              display.showResiduals,
              (checked) => patchDisplay({ showResiduals: checked })
            )}
            {checkboxRow(
              t("workspace:workbench.display.grayscale"),
              display.grayscale,
              (checked) => patchDisplay({ grayscale: checked })
            )}
            {checkboxRow(
              t("workspace:workbench.display.invert"),
              display.invert,
              (checked) => patchDisplay({ invert: checked })
            )}
            <label style={{ display: "block", marginBottom: 5 }}>
              <span className="m" style={{ display: "block", fontSize: 10, color: "var(--ink3)", marginBottom: 3 }}>
                {t("workspace:workbench.display.splitNavigation")}
              </span>
              <select
                className="input m"
                aria-label={t("workspace:workbench.display.splitNavigation")}
                value={display.splitNavigation}
                onChange={(event) => {
                  const next = event.target.value as WorkspaceSplitNavigationMode;
                  if (next === "overlay") {
                    patchDisplay({ splitNavigation: "overlay", comparisonMode: "overlay" });
                    setView("compare");
                    setPending(null);
                    setBlinkHold(null);
                    return;
                  }
                  patchDisplay({ splitNavigation: next });
                  if (next === "sync" && view === "split") {
                    const vp = viewportsRef.current.ref;
                    viewportsRef.current = {
                      ...viewportsRef.current,
                      move: { ...vp }
                    };
                    setVpTick((tick) => tick + 1);
                  }
                }}
                style={{ width: "100%", fontSize: 10.5, padding: "2px 4px" }}
              >
                {(["sync", "independent", "overlay"] as const).map((mode) => (
                  <option key={mode} value={mode}>
                    {t(`workspace:workbench.splitNavigation.${mode}`)}
                  </option>
                ))}
              </select>
            </label>
            {checkboxRow(
              t("workspace:workbench.display.loupe"),
              display.showLoupe,
              (checked) => patchDisplay({ showLoupe: checked })
            )}
            <div className="row" style={{ gap: 6, marginTop: 5 }}>
              <NumberField
                label={t("workspace:workbench.display.gridColumns")}
                value={round3(display.gridColumns)}
                onChange={(value) => patchDisplay({ gridColumns: value })}
                step={1}
                min={2}
                max={64}
                width={46}
              />
              <NumberField
                label={t("workspace:workbench.display.gridRows")}
                value={round3(display.gridRows)}
                onChange={(value) => patchDisplay({ gridRows: value })}
                step={1}
                min={2}
                max={64}
                width={46}
              />
            </div>
          </CollapsibleSection>

          <CollapsibleSection title={t("workspace:workbench.sections.base")} defaultOpen={false}>
            {basePanel}
          </CollapsibleSection>

          <CollapsibleSection title={t("workspace:workbench.sections.auto")} defaultOpen={false}>
            {autoPanel}
          </CollapsibleSection>

          <CollapsibleSection title={t("workspace:workbench.sections.export")}>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: 6,
                marginBottom: 6
              }}
            >
              <label className="m" style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 9.5, color: "var(--ink3)" }}>
                {t("workspace:workbench.export.frame")}
                <select
                  className="input m"
                  value={data.exportConfig.frame}
                  onChange={(event) =>
                    patchExport({
                      frame: event.target.value as WorkspaceExportConfig["frame"]
                    })
                  }
                  style={{ width: "100%", fontSize: 10.5, padding: "2px 4px" }}
                >
                  <option value="reference">
                    {t("workspace:workbench.export.frameReference")}
                  </option>
                  <option value="movingBounds">
                    {t("workspace:workbench.export.frameMoving")}
                  </option>
                </select>
              </label>
              <label className="m" style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 9.5, color: "var(--ink3)" }}>
                {t("workspace:workbench.export.interpolation")}
                <select
                  className="input m"
                  value={data.exportConfig.interpolation}
                  onChange={(event) =>
                    patchExport({
                      interpolation: event.target.value as WorkspaceExportConfig["interpolation"]
                    })
                  }
                  style={{ width: "100%", fontSize: 10.5, padding: "2px 4px" }}
                >
                  {(["nearest", "bilinear", "bicubic"] as const).map((mode) => (
                    <option key={mode} value={mode}>
                      {t(`workspace:workbench.export.interpolations.${mode}`)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="row" style={{ gap: 6, flexWrap: "wrap", marginBottom: 6 }}>
              <NumberField
                label={t("workspace:workbench.export.bandRows")}
                value={round3(data.exportConfig.bandRows)}
                onChange={(value) => patchExport({ bandRows: value })}
                step={16}
                min={16}
                max={2048}
                width={58}
              />
              <NumberField
                label={t("workspace:workbench.export.tileSize")}
                value={round3(data.exportConfig.tileSize)}
                onChange={(value) => patchExport({ tileSize: value })}
                step={32}
                min={64}
                max={4096}
                width={58}
              />
            </div>
            <div className="row" style={{ gap: 6, marginBottom: 6, flexWrap: "wrap" }}>
              <label className="m" style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 9.5, color: "var(--ink3)" }}>
                {t("workspace:workbench.export.background")}
                <select
                  className="input m"
                  value={backgroundPreset}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value === "custom") {
                      patchExport({ background: customBg });
                    } else {
                      patchExport({ background: value });
                    }
                  }}
                  style={{ width: 132, fontSize: 10.5, padding: "2px 4px" }}
                >
                  <option value="transparent">
                    {t("workspace:workbench.export.backgroundTransparent")}
                  </option>
                  <option value="#000000">
                    {t("workspace:workbench.export.backgroundBlack")}
                  </option>
                  <option value="#ffffff">
                    {t("workspace:workbench.export.backgroundWhite")}
                  </option>
                  <option value="custom">
                    {t("workspace:workbench.export.backgroundCustom")}
                  </option>
                </select>
              </label>
              {backgroundPreset === "custom" && (
                <label className="m" style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 9.5, color: "var(--ink3)" }}>
                  {t("workspace:workbench.export.backgroundCustom")}
                  <input
                    type="color"
                    value={customBg}
                    aria-label={t("workspace:workbench.export.backgroundCustom")}
                    onChange={(event) => {
                      setCustomBg(event.target.value);
                      patchExport({ background: event.target.value });
                    }}
                    style={{ width: 48, height: 24, padding: 0, border: "1px solid var(--l1)", background: "transparent" }}
                  />
                </label>
              )}
            </div>
            <div
              className="m"
              style={{
                fontSize: 10,
                color: "var(--ink2)",
                lineHeight: 1.5,
                marginBottom: 6
              }}
            >
              {estimate.valid
                ? t("workspace:workbench.export.estimate", {
                    width: estimate.width,
                    height: estimate.height
                  })
                : t("workspace:workbench.export.estimateInvalid")}
              {!estimate.valid && estimate.reason && (
                <>
                  {" "}
                  {t(`workspace:workbench.export.reasons.${estimate.reason}`)}
                </>
              )}
              <br />
              {t("workspace:workbench.export.modelLabel", {
                model: t(`workspace:workbench.modelKinds.${exportModel.kind}`)
              })}
            </div>
            {overLimit && (
              <div
                className="m"
                style={{
                  fontSize: 10,
                  color: "var(--err)",
                  background: "var(--errBg)",
                  border: "1px solid rgba(255,107,107,0.3)",
                  borderRadius: 3,
                  padding: "5px 7px",
                  marginBottom: 6,
                  lineHeight: 1.5
                }}
              >
                {t("workspace:workbench.export.overLimit", {
                  edge: WORKSPACE_MAX_OUTPUT_EDGE,
                  megapixels: Math.round(WORKSPACE_MAX_OUTPUT_PIXELS / 1_000_000)
                })}
              </div>
            )}
            {data.draft && (
              <div
                className="m"
                style={{
                  fontSize: 10,
                  color: "var(--warn)",
                  background: "var(--warnBg)",
                  border: "1px solid rgba(255,200,87,0.3)",
                  borderRadius: 3,
                  padding: "5px 7px",
                  marginBottom: 6,
                  lineHeight: 1.5
                }}
              >
                {t("workspace:workbench.export.draftWarning", {
                  model: t(`workspace:workbench.modelKinds.${exportModel.kind}`)
                })}
              </div>
            )}
            {appliedStale && data.registration.appliedModel && (
              <div
                className="m"
                style={{
                  fontSize: 10,
                  color: "var(--warn)",
                  background: "var(--warnBg)",
                  border: "1px solid rgba(255,200,87,0.3)",
                  borderRadius: 3,
                  padding: "5px 7px",
                  marginBottom: 6,
                  lineHeight: 1.5
                }}
              >
                {t("workspace:workbench.export.staleAppliedWarning")}
              </div>
            )}
            <button
              className="btn accent"
              onClick={() =>
                callbacksRef.current.onRenderCopy(cloneWorkbenchSnapshot(dataRef.current))
              }
              disabled={rendering || busy || !moveSource || !estimate.valid || overLimit}
              style={{ width: "100%", justifyContent: "center" }}
            >
              {Ic.download}{" "}
              {rendering
                ? t("workspace:workbench.export.rendering")
                : t("workspace:workbench.export.save")}
            </button>
            <div className="m" style={{ fontSize: 9.5, color: "var(--ink3)", marginTop: 5, lineHeight: 1.55 }}>
              {t("workspace:workbench.export.note")}
            </div>
          </CollapsibleSection>
        </aside>
      </>
    );
  }
);

