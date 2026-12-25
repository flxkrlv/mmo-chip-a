import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  forwardRef
} from "react";
import type {
  Cell,
  CellType,
  DieAnnotations,
  DieMetadata,
  LayerLine,
  LayerShape,
  LayerText,
  LayerType,
  ShapeLabel,
  AnalogDevice,
} from "shared";
import type { AnnotationAction } from "../../api/actions";
import { shouldIgnoreShortcut } from "../../lib/keyboard";
import {
  buildRemoveShapesAction,
  buildScaleShapesAction,
  buildUpsertShapeAction,
  cornerScale,
  makePoint,
  makeRect,
  moveShapeVertex,
  scaleShape,
  shapeHandleAt,
  shapeHandles,
  shapeHit,
  shapeIntersectsRect,
  shapeInRect,
  shapesBounds,
  translateShape
} from "../../lib/cellLayers";
import {
  type Point,
  type Rect,
  applyOrientation,
  normalizeRect,
  pointInPolygon,
  pointInRect,
  polygonBounds,
  rectCorners,
  rectsIntersect,
  segmentIntersectsRect,
  toCanonical
} from "../../lib/geometry";
import {
  LAYER_DRAW_ORDER,
  applyShapeStyle,
  drawCellLayers,
  drawShape
} from "../../renderer/annotations/shapes";
import {
  drawCellTexts,
  drawText,
  strokeTextBounds,
  textHeightFor
} from "../../renderer/annotations/texts";
import {
  buildRemoveTextsAction,
  buildUpsertTextAction,
  isValidLayerText,
  makeDefaultLayerText,
  textBounds,
  textHeightPx,
  textHit,
  textInRect,
  textIntersectsRect,
  translateText,
  validTextsForLayer
} from "../../lib/cellTexts";
import {
  COLOR_LAYER,
  COLOR_VIA,
  COLOR_VIA_FILL,
  NET_COLOR,
  WIRE_LAYER_COLOR
} from "../../renderer/annotations/style";
import { enterCellDieFrame } from "../../renderer/annotations/cellFrame";
import { diePyramid, dieRegion, forgetRegionListener, imageRegion, overlayPyramid } from "../../renderer/dieRegion";
import type { TileBounds } from "../../renderer/types";
import { cellFootprint } from "../../lib/cellDetection";
import {
  shapeKey,
  parseShapeKey,
  type ReToolKind
} from "../../state/cellRE";
import type { CellExtraction, InferredCellExtraction } from "../../lib/extraction";
import { uuid } from "../../lib/uuid";
import { useCellREStore } from "../../state/cellRE";
import { useOverlayLayers } from "../../state/overlayLayers";
import { usePreferences } from "../../state/preferences";
import {
  GRID_MIN_SCREEN_STEP,
  gridStepPx,
  shouldBypassGridSnap,
  snapGridPx,
  snapWorldPoint
} from "../../lib/gridSnap";
import { createProgressiveImageCache } from "../../lib/progressiveImage";
import { drawCellCrop } from "../../lib/cellCrop";
import { clampLabelScale, labelPlate } from "../../lib/labelScale";
import { getWorkspaceTheme, subscribeWorkspaceTheme } from "../../lib/workspaceTheme";
import type { LiveValue } from "../../lib/liveValue";
import type { PreviewCamera } from "../preview/MultiLayerPreview";

export interface CellRECanvasHandle {
  /** Re-fit the cell into the viewport. */
  fit: () => void;
  fitDie: () => void;
  zoomBy: (factor: number) => void;
  /** Read the current cursor's world (cell-local) point — for the page's
   *  status bar readout. */
  getCursor: () => Point | null;
}

interface Props {
  cellType: CellType;
  /** Instance loaded in the canvas (null ⇒ no member exists yet). */
  cell: Cell | null;
  /** The die's tile pyramid, which the instance's pixels are drawn from. */
  die: DieMetadata | null;
  /** When `cell` is on another die of the cell library (`die` is then that
   *  die): this die's pixels per that die's pixel. Default 1. */
  cellScale?: number;
  /** A canonical image instead of the instance's own pixels: the type's
   *  clean specimen (`imageCanonical`), or its template crop when it has no
   *  instance yet. */
  imageUrl: string | null;
  /** `imageUrl` is a clean specimen already in canonical orientation — show
   *  it instead of the instance's pixels (the die overlay still follows
   *  `cell`). */
  imageCanonical?: boolean;
  /** Position of a type's template on its source die when no instance exists. */
  templateOrigin?: Pick<Cell, "x" | "y" | "rotation" | "flippedH" | "flippedV">;
  showEnvironment?: boolean;
  environmentOverlayId?: string;
  previewCamera?: LiveValue<PreviewCamera | null>;
  /** Full die annotations — used to draw the die-viewer overlay (wires +
   *  vias clipped to the cell's die rect). Absent ⇒ no overlay. */
  annotations?: DieAnnotations;
  activeTool: ReToolKind;
  activeLayer: LayerType;
  /** Visibility map. Editable cell-layer keys plus the virtual keys for the
   *  die-viewer overlay rows (`_dvWires`, `_dvVias`) and the placeholder
   *  inferred / dv group rows. Absent keys = visible. */
  layerHidden: Record<string, boolean>;
  /** Per-layer selectability (absent ⇒ selectable). When false, shapes on
   *  that layer can't be picked by the Select tool. */
  layerSelectable: Record<string, boolean>;
  selectedShapeIds: Set<string>;
  selectedTextIds: Set<string>;
  onSelectTexts: (next: Set<string>) => void;
  /** Open the text editor for a new draft or an existing text. `clientX/Y`
   *  are the click position for popover placement. */
  onEditText: (
    target: { layer: LayerType; text: LayerText; isNew: boolean },
    clientX: number,
    clientY: number
  ) => void;
  /** Transient highlight from right-panel row hover. Same key format as
   *  `selectedShapeIds`. The canvas paints a softer halo for these. */
  hoveredShapeIds?: Set<string>;
  /** When true, fade everything outside `hoveredShapeIds` to background
   *  alpha so the hovered set pops. Default true. The page turns this OFF
   *  when the hover originated from the canvas cursor itself — dimming the
   *  whole image while the user is just mousing over the canvas is too
   *  jarring; the steel-blue halo on the hovered shape is sufficient
   *  feedback in that case. */
  dimNonHovered?: boolean;
  /** Structural extraction for the current cell — drives the diffusion
   *  type overlay (sub-region outlines + P/N labels). `null` while loading
   *  or when extraction failed. */
  extraction?: CellExtraction | null;
  onSelect: (next: Set<string>) => void;
  dispatch: (action: AnnotationAction) => void;
  /** In-progress polygon (points the user has clicked so far). Page-level so
   *  ⌘Z while drafting can pop the last vertex via the global undo override. */
  polyDraft: Point[];
  onPolyAddVertex: (p: Point, preserveFraction?: boolean) => void;
  onPolyCommit: () => void;
  onPolyCancel: () => void;
  /** In-progress polyline (same pattern as polygon, open path). */
  polylineDraft: Point[];
  onPolylineAddVertex: (p: Point, preserveFraction?: boolean) => void;
  onPolylineCommit: () => void;
  onPolylineCancel: () => void;
  polylineWidth: number;
  /** In-progress circle centre (handled by `useLayerCircleTool`). */
  circleCenter: Point | null;
  onCirclePointerDown: (p: Point) => void;
  onCirclePointerMove: (p: Point) => void;
  onCirclePointerUp: (p: Point, moved: boolean) => void;
  onCircleCancel: () => void;
  /** µm per pixel — for converting polyline width from µm to px. */
  umPerPx?: number;
  /** Esc with no draft cancels the active tool back to select. */
  onEscape: () => void;
  /** Right-click on a shape. Canvas has already hit-tested + (re-)selected the
   *  shape so the menu's actions can read `selectedShapeIds`. `null` is sent
   *  when the user right-clicked on empty canvas (so the page can dismiss any
   *  open menu). Coordinates are client-space for portal positioning. */
  onShapeContextMenu?: (
    target: { layer: LayerType; shape: LayerShape } | null,
    clientX: number,
    clientY: number
  ) => void;
  /** Right-click inside a multi-selection's bounding box but off any shape:
   *  the page opens the menu for the selection as a whole. */
  onSelectionContextMenu?: (clientX: number, clientY: number) => void;
  /** Cursor moved over (or off) a shape. Fires only when the resolved
   *  target changes — moving the cursor within the same shape doesn't
   *  trigger. Drives the status bar's hover-info + right-panel row
   *  highlighting. `subRegionId` is set when the cursor is over a specific
   *  diffusion sub-region (requires `extraction` to be loaded). */
  onCanvasHover?: (target: CanvasHoverTarget | null) => void;
}

/** Public shape of the canvas hover callback's payload. */
export interface CanvasHoverTarget {
  layer: LayerType;
  shape: LayerShape;
  /** Synthetic id of the diffusion sub-region under the cursor, if any. */
  subRegionId?: string;
}

interface View {
  ox: number; // world x at canvas left
  oy: number; // world y at canvas top
  zoom: number;
}

/** Wheel zoom step. Matches the merge canvas and the die viewer so trackpad
 *  zoom feels identical across pages. */
const WHEEL_ZOOM_FACTOR = 0.01;
/** CSS-px tolerance for handle / shape picks. Translated to world units via
 *  the current zoom at pick time. */
const PICK_TOL_PX = 6;
const HANDLE_PX = 10;
const HANDLE_HIT_TOL_PX = 8;
/** CSS-px gap between a multi-selection's shapes and its group box, so the
 *  box and its corner handles don't sit on top of the selection halos. */
const GROUP_PAD_PX = 6;

function fitBox(w: number, h: number, pw: number, ph: number): View {
  const bw = Math.max(w, 1);
  const bh = Math.max(h, 1);
  const pad = 32;
  const zoom = Math.max(
    1e-3,
    Math.min((pw - pad * 2) / bw, (ph - pad * 2) / bh)
  );
  return { zoom, ox: bw / 2 - pw / 2 / zoom, oy: bh / 2 - ph / 2 / zoom };
}

type DragKind =
  | "pan"
  | "marquee"
  | "move"
  | "vertex"
  | "scale"
  | "rect-draw"
  | "circle-draw"
  | null;

/** A box grown by `pad` on every side. */
function inflate(r: Rect, pad: number): Rect {
  return { x: r.x - pad, y: r.y - pad, width: r.width + pad * 2, height: r.height + pad * 2 };
}

/**
 * The reverse-engineering canvas. One single-image cell crop, oriented to the
 * cell-type canonical view via `cell.flippedH/V/rotation`, with cell-type
 * layer shapes drawn on top in cell-local coordinates. All drawing tools live
 * here (rect, polygon, point) with select supporting marquee, drag-move,
 * alt-duplicate, shift-axis-lock, and per-vertex / per-corner edit handles.
 */
export const CellRECanvas = forwardRef<CellRECanvasHandle, Props>(function CellRECanvas(
  {
    cellType,
    cell,
    die,
    cellScale = 1,
    imageUrl,
    imageCanonical = false,
    templateOrigin,
    showEnvironment = false,
    environmentOverlayId,
    previewCamera,
    annotations,
    extraction,
    activeTool,
    activeLayer,
    layerHidden,
    layerSelectable = {},
    selectedShapeIds,
    selectedTextIds,
    onSelectTexts,
    onEditText,
    hoveredShapeIds,
    dimNonHovered = true,
    onSelect,
    dispatch,
    polyDraft,
    onPolyAddVertex,
    onPolyCommit,
    onPolyCancel,
    polylineDraft,
    onPolylineAddVertex,
    onPolylineCommit,
    onPolylineCancel,
    polylineWidth,
    circleCenter,
    onCirclePointerDown,
    onCirclePointerMove,
    onCirclePointerUp,
    onCircleCancel,
    umPerPx,
    onEscape,
    onShapeContextMenu,
    onSelectionContextMenu,
    onCanvasHover
  },
  ref
) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewRef = useRef<View>({ ox: 0, oy: 0, zoom: 1 });
  const sizeRef = useRef({ w: 1, h: 1 });
  const cursorRef = useRef<Point | null>(null);
  const pointerScreenRef = useRef<Point | null>(null);
  const snappedCursorRef = useRef<Point | null>(null);
  /** Last value passed to `onCanvasHover`, encoded as a stable key — drives
   *  change-detection so we only fire the callback when the cursor crosses
   *  into a different shape (or sub-region). `null` means "currently off
   *  any shape". */
  const lastHoverKeyRef = useRef<string | null>(null);
  // Live "preview" state pushed during a drag — held outside React state to
  // avoid re-rendering during the hot path. The draw effect reads these refs.
  const liveRectRef = useRef<Rect | null>(null);
  const liveMarqueeRef = useRef<Rect | null>(null);
  // Per-selected-shape live offset (drag-move) and per-shape live vertex move.
  const liveMoveRef = useRef<{ dx: number; dy: number } | null>(null);
  const liveVertexRef = useRef<{
    key: string;
    shape: LayerShape;
  } | null>(null);
  // Live group scale (dragging a multi-selection's corner handle).
  const liveScaleRef = useRef<{ anchor: Point; sx: number; sy: number } | null>(null);
  /** Group-box corner under the cursor (index into `rectCorners`) — drives
   *  the resize cursor. */
  const hoverCornerRef = useRef<number | null>(null);
  // Drag bookkeeping.
  const dragRef = useRef<{
    kind: DragKind;
    /** Pointer-down in CSS px (client coords). */
    sx: number;
    sy: number;
    /** Pointer-down in world (cell-local) coords. */
    wx: number;
    wy: number;
    startView: View;
    /** "move" drag: vertex index when the drag started on a single-shape
     *  handle (otherwise null = body-move). */
    vertex: { key: string; vIdx: number } | null;
    /** "move" drag: alt+drag duplicates → fresh ids created up-front. */
    duplicateIds: Map<string, string> | null;
    /** "move" / "scale" drag: original shapes snapshot keyed by shape-key. */
    movingSnapshot: Map<string, { layer: LayerType; shape: LayerShape }> | null;
    /** Text records selected for the same move drag. */
    movingTextSnapshot?: Map<string, { layer: LayerType; text: LayerText }> | null;
    duplicateTextIds?: Map<string, string> | null;
    /** "scale" drag: the grabbed corner of the group bounds and the fixed
     *  opposite one. `uniformOnly` forces aspect lock when a circle is in
     *  the selection. */
    scale: { corner: Point; anchor: Point; uniformOnly?: boolean } | null;
    /** Pointer has actually moved (a tiny wiggle still reads as a click). */
    moved: boolean;
  } | null>(null);
  const spaceRef = useRef(false);

  // Mirror dynamic props into a ref so the pointer/keyboard handlers stay
  // referentially stable (no ResizeObserver / wheel re-subscription churn).
  type PropsRef = {
    cellType: Props["cellType"];
    cell: Props["cell"];
    activeTool: Props["activeTool"];
    activeLayer: Props["activeLayer"];
    layerHidden: Props["layerHidden"];
    layerSelectable: Props["layerSelectable"];
    selectedShapeIds: Props["selectedShapeIds"];
    selectedTextIds: Props["selectedTextIds"];
    onSelectTexts: Props["onSelectTexts"];
    onEditText: Props["onEditText"];
    hoveredShapeIds: Set<string> | undefined;
    extraction: Props["extraction"];
    onSelect: Props["onSelect"];
    dispatch: Props["dispatch"];
    polyDraft: Props["polyDraft"];
    onPolyAddVertex: Props["onPolyAddVertex"];
    onPolyCommit: Props["onPolyCommit"];
    onPolyCancel: Props["onPolyCancel"];
    polylineDraft: Props["polylineDraft"];
    onPolylineAddVertex: Props["onPolylineAddVertex"];
    onPolylineCommit: Props["onPolylineCommit"];
    onPolylineCancel: Props["onPolylineCancel"];
    polylineWidth: Props["polylineWidth"];
    circleCenter: Props["circleCenter"];
    onCirclePointerDown: Props["onCirclePointerDown"];
    onCirclePointerMove: Props["onCirclePointerMove"];
    onCirclePointerUp: Props["onCirclePointerUp"];
    onCircleCancel: Props["onCircleCancel"];
    umPerPx: Props["umPerPx"];
    onEscape: Props["onEscape"];
    onShapeContextMenu: Props["onShapeContextMenu"];
    onSelectionContextMenu: Props["onSelectionContextMenu"];
    onCanvasHover: Props["onCanvasHover"];
  };
  const propsRef = useRef<PropsRef>({
    cellType,
    cell,
    activeTool,
    activeLayer,
    layerHidden,
    layerSelectable: layerSelectable as Props["layerSelectable"],
    selectedShapeIds,
    selectedTextIds,
    onSelectTexts,
    onEditText,
    hoveredShapeIds: hoveredShapeIds as Set<string> | undefined,
    extraction: extraction as Props["extraction"],
    onSelect,
    dispatch,
    polyDraft,
    onPolyAddVertex,
    onPolyCommit,
    onPolyCancel,
    polylineDraft,
    onPolylineAddVertex,
    onPolylineCommit,
    onPolylineCancel,
    polylineWidth,
    circleCenter,
    onCirclePointerDown,
    onCirclePointerMove,
    onCirclePointerUp,
    onCircleCancel,
    umPerPx,
    onEscape,
    onShapeContextMenu: undefined as Props["onShapeContextMenu"],
    onSelectionContextMenu: undefined as Props["onSelectionContextMenu"],
    onCanvasHover: undefined as Props["onCanvasHover"]
  });
  propsRef.current = {
    cellType,
    cell,
    activeTool,
    activeLayer,
    layerHidden,
    layerSelectable,
    selectedShapeIds,
    selectedTextIds,
    onSelectTexts,
    onEditText,
    hoveredShapeIds,
    extraction,
    onSelect,
    dispatch,
    polyDraft,
    onPolyAddVertex,
    onPolyCommit,
    onPolyCancel,
    polylineDraft,
    onPolylineAddVertex,
    onPolylineCommit,
    onPolylineCancel,
    polylineWidth,
    circleCenter,
    onCirclePointerDown,
    onCirclePointerMove,
    onCirclePointerUp,
    onCircleCancel,
    umPerPx,
    onEscape,
    onShapeContextMenu,
    onSelectionContextMenu,
    onCanvasHover
  };

  const [, force] = useState(0);
  const redraw = useCallback(() => force((n) => n + 1), []);

  // ── Subscribe to overlay prefs ────────────────────────────────────
  // The draw effect reads overlay toggles + label scale via `getState()`
  // inside the rAF, but the effect itself doesn't re-run on prefs change
  // — only on `redraw` counter / fit / pan-zoom. Without this subscription
  // toggling the toolbar checkboxes would not visibly update the canvas
  // until the user hovers (which fires a hover-induced redraw).
  //
  // We fold the four overlay-relevant fields into a single tuple so the
  // subscription fires once when ANY of them changes — three separate
  // subscriptions would double-count when multiple fields flip in one
  // zustand `set()` (e.g. `set({ reDeviceLabelsVisible, labelScale })`).
  // The tuple is recreated only on change so the default Object.is
  // equality check works.
  const overlayKey = usePreferences((s) =>
    `${s.reDeviceLabelsVisible ? 1 : 0}|${s.reTerminalLabelsVisible ? 1 : 0}|${s.reAnalogLabelScale}|${s.snapGridVisible ? 1 : 0}|${s.snapGridUm}|${s.snapGridUnit}|${s.snapGridOn ? 1 : 0}` as const,
  );
  // Trigger a redraw whenever any overlay-related preference flips. Using
  // the `force` counter (not redraw directly) keeps React's render
  // scheduling consistent with the rest of the component's draw loop.
  useEffect(() => {
    force((n) => n + 1);
    // We intentionally want this to run on every change of `overlayKey`.
    // `force` is stable; React's setState bail-out is skipped because we
    // always pass a fresh number.
  }, [overlayKey]);

  // Theme switches repaint the imperative canvas with the new snapshot; all
  // code below reads `getWorkspaceTheme()` and nothing calls getComputedStyle.
  useEffect(() => subscribeWorkspaceTheme(redraw), [redraw]);

  // ── Image cache ────────────────────────────────────────────────────
  // Preview first, full resolution once it arrives (see lib/progressiveImage).
  const getImage = useMemo(() => createProgressiveImageCache(redraw), [redraw]);
  const overlayLayers = useOverlayLayers((s) => s.layers);
  const baseVisible = useOverlayLayers((s) => s.baseImageVisible);
  const environmentScratch = useRef<HTMLCanvasElement | null>(null);
  const redrawEnvironment = useCallback(() => redraw(), [redraw]);
  const photoOrigin = cell ?? templateOrigin;
  const environmentOn = !!(showEnvironment && die && photoOrigin);
  useEffect(() => () => forgetRegionListener(redrawEnvironment), [environmentOn, redrawEnvironment]);
  useLayoutEffect(() => () => previewCamera?.set(null), [previewCamera]);

  // ── Fit ────────────────────────────────────────────────────────────
  const fit = useCallback((frameScale = 1) => {
    const { w: cw, h: ch } = sizeRef.current;
    const { width, height } = propsRef.current.cellType.cropRect;
    const view = fitBox(width * frameScale, height * frameScale, cw, ch);
    viewRef.current = {
      ...view,
      ox: view.ox - width * (frameScale - 1) / 2,
      oy: view.oy - height * (frameScale - 1) / 2
    };
    redraw();
  }, [redraw]);
  const initialFrameScale = environmentOn ? 3 : 1;

  useImperativeHandle(
    ref,
    () => ({
      fit,
      fitDie: () => {
        if (!die || !photoOrigin) return;
        const w = cellType.cropRect.width / cellScale;
        const h = cellType.cropRect.height / cellScale;
        const center = toCanonical({
          x: die.width / 2 - photoOrigin.x,
          y: die.height / 2 - photoOrigin.y
        }, photoOrigin, w, h);
        const turned = cell?.rotation === 90 || cell?.rotation === 270;
        const { w: cw, h: ch } = sizeRef.current;
        const width = (turned ? die.height : die.width) * cellScale;
        const height = (turned ? die.width : die.height) * cellScale;
        const view = fitBox(width, height, cw, ch);
        viewRef.current = {
          ...view,
          ox: view.ox + center.x * cellScale - width / 2,
          oy: view.oy + center.y * cellScale - height / 2
        };
        redraw();
      },
      zoomBy: (factor: number) => {
        const v = viewRef.current;
        const { w, h } = sizeRef.current;
        const cx = v.ox + w / 2 / v.zoom;
        const cy = v.oy + h / 2 / v.zoom;
        const zoom = Math.min(64, Math.max(1e-3, v.zoom * factor));
        viewRef.current = { zoom, ox: cx - w / 2 / zoom, oy: cy - h / 2 / zoom };
        redraw();
      },
      getCursor: () => cursorRef.current
    }),
    [fit, redraw, die, photoOrigin, cellType.cropRect, cellScale, cell?.rotation]
  );

  // Re-fit when the canonical box changes (a different cell type, or the
  // type turned a quarter turn). Don't re-fit on other same-type edits
  // (would yank zoom).
  const fitKey = `${cellType.id}|${cellType.cropRect.width}x${cellType.cropRect.height}|${environmentOn}`;
  const fitKeyRef = useRef("");
  useEffect(() => {
    if (fitKey !== fitKeyRef.current) {
      fitKeyRef.current = fitKey;
      fit(initialFrameScale);
    }
  }, [fitKey, fit, initialFrameScale]);

  // ── Resize ─────────────────────────────────────────────────────────
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const ro = new ResizeObserver(() => {
      const r = host.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        const previous = sizeRef.current;
        const first = previous.w === 1 && previous.h === 1;
        sizeRef.current = { w: r.width, h: r.height };
        if (first) fit(initialFrameScale);
        else {
          const v = viewRef.current;
          viewRef.current = {
            ...v,
            ox: v.ox + (previous.w - r.width) / (2 * v.zoom),
            oy: v.oy + (previous.h - r.height) / (2 * v.zoom)
          };
          redraw();
        }
      }
    });
    ro.observe(host);
    return () => ro.disconnect();
  }, [fit, initialFrameScale, redraw]);

  // ── Keyboard (space pan; Esc / Enter / Delete) ─────────────────────
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === "Space" && !shouldIgnoreShortcut(e)) spaceRef.current = true;
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") spaceRef.current = false;
    };
    const onBlur = () => { spaceRef.current = false; };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  // ── Coordinate helpers ──────────────────────────────────────────────
  // Convert canvas-local CSS px → cell-local (canonical) world coords. The
  // image is drawn with a forward-orientation transform inside the canonical
  // box, so the box itself stays in canonical coords — clicks on layer
  // geometry (which is stored canonical) need only the pan/zoom inverse.
  const toWorld = useCallback((cssX: number, cssY: number): Point => {
    const v = viewRef.current;
    return { x: cssX / v.zoom + v.ox, y: cssY / v.zoom + v.oy };
  }, []);

  const isGridSnapActive = useCallback((alt = false): boolean => {
    if (shouldBypassGridSnap({ alt })) return false;
    return snapGridPx(propsRef.current.umPerPx, viewRef.current.zoom) > 0;
  }, []);

  /** Snap a cell-local point to the grid. Raw point is returned when grid
   *  snapping is off or Alt bypasses it. */
  const snapCellPoint = useCallback((pt: Point, alt = false): Point => {
    if (shouldBypassGridSnap({ alt })) return pt;
    const um = propsRef.current.umPerPx;
    const zoom = viewRef.current.zoom;
    if (!(snapGridPx(um, zoom) > 0)) return pt;
    return snapWorldPoint(pt, um, zoom, { alt });
  }, []);

  /** Cell-local hit-test for shapes — returns the deepest-paint match (later
   *  paint = on top). Respects layer visibility. */
  const hitShape = useCallback(
    (pt: Point): { layer: LayerType; shape: LayerShape } | null => {
      const { cellType, layerHidden, layerSelectable } = propsRef.current;
      const tol = PICK_TOL_PX / viewRef.current.zoom;
      // Iterate in reverse paint order so the top-most shape wins.
      for (let i = LAYER_DRAW_ORDER.length - 1; i >= 0; i--) {
        const layer = LAYER_DRAW_ORDER[i];
        if (layerHidden[layer]) continue;
        if (layerSelectable[layer] === false) continue;
        const shapes = cellType.layers?.[layer];
        if (!shapes) continue;
        for (let j = shapes.length - 1; j >= 0; j--) {
          if (shapeHit(shapes[j], pt, tol)) {
            return { layer, shape: shapes[j] };
          }
        }
      }
      return null;
    },
    []
  );

  /** Cell-local hit-test for texts. Texts paint above shapes, so they are
   *  tested first. Invalid records are skipped like the renderer. */
  const hitText = useCallback(
    (pt: Point): { layer: LayerType; text: LayerText } | null => {
      const { cellType, layerHidden, layerSelectable, umPerPx } = propsRef.current;
      const texts = cellType.texts;
      if (!texts) return null;
      const tol = PICK_TOL_PX / viewRef.current.zoom;
      const layers = Object.keys(texts) as LayerType[];
      for (let i = layers.length - 1; i >= 0; i--) {
        const layer = layers[i];
        if (layerHidden[layer]) continue;
        if (layerSelectable[layer] === false) continue;
        const list = texts[layer];
        if (!Array.isArray(list)) continue;
        for (let j = list.length - 1; j >= 0; j--) {
          const t = list[j];
          if (!isValidLayerText(t)) continue;
          if (textHit(t, pt, tol, textHeightFor(t, umPerPx))) {
            return { layer, text: t };
          }
        }
      }
      return null;
    },
    []
  );

  /** Resolve a shape-key back to its current layer + shape. */
  const resolveKey = useCallback(
    (key: string): { layer: LayerType; shape: LayerShape } | null => {
      const parsed = parseShapeKey(key);
      if (!parsed) return null;
      const shapes = propsRef.current.cellType.layers?.[parsed.layer];
      const shape = shapes?.find((s) => s.id === parsed.id);
      return shape ? { layer: parsed.layer, shape } : null;
    },
    []
  );

  const resolveTextKey = useCallback(
    (key: string): { layer: LayerType; text: LayerText } | null => {
      const parsed = parseShapeKey(key);
      if (!parsed) return null;
      const list = propsRef.current.cellType.texts?.[parsed.layer];
      const text = Array.isArray(list) ? list.find((t) => t && t.id === parsed.id) : undefined;
      return text ? { layer: parsed.layer, text } : null;
    },
    []
  );

  /** Among the currently-selected shapes, find a corner/vertex handle within
   *  `tol` of `pt`. Returns null if `pt` lands on no handle. Single-shape
   *  selection only (multi-select drags the bodies, not vertices). */
  const hitHandle = useCallback(
    (pt: Point): { key: string; vIdx: number } | null => {
      const sel = propsRef.current.selectedShapeIds;
      if (sel.size !== 1) return null;
      const only = sel.values().next().value as string;
      const r = resolveKey(only);
      if (!r) return null;
      const tol = HANDLE_HIT_TOL_PX / viewRef.current.zoom;
      const v = shapeHandleAt(r.shape, pt, tol);
      return v == null ? null : { key: only, vIdx: v };
    },
    [resolveKey]
  );

  /** Bounds of a multi-selection's vertices — the group box a corner drag
   *  scales. Null unless 2+ selected shapes still exist. */
  const selectionBox = useCallback((): Rect | null => {
    const sel = propsRef.current.selectedShapeIds;
    if (sel.size < 2) return null;
    const shapes: LayerShape[] = [];
    for (const key of sel) {
      const r = resolveKey(key);
      if (r) shapes.push(r.shape);
    }
    return shapes.length < 2 ? null : shapesBounds(shapes);
  }, [resolveKey]);

  /** Group-box corner handle under `pt` (index into `rectCorners` of the
   *  padded box: TL, TR, BR, BL), or null. */
  const hitGroupCorner = useCallback(
    (pt: Point): number | null => {
      const box = selectionBox();
      if (!box) return null;
      const zoom = viewRef.current.zoom;
      const tol = HANDLE_HIT_TOL_PX / zoom;
      const corners = rectCorners(inflate(box, GROUP_PAD_PX / zoom));
      const i = corners.findIndex(
        (c) => Math.abs(pt.x - c.x) <= tol && Math.abs(pt.y - c.y) <= tol
      );
      return i < 0 ? null : i;
    },
    [selectionBox]
  );

  // ── Pointer handling ───────────────────────────────────────────────
  const onPointerDown = (e: React.PointerEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    canvas.focus();
    const rect = canvas.getBoundingClientRect();
    const cssX = e.clientX - rect.left;
    const cssY = e.clientY - rect.top;
    const v = viewRef.current;
    const world = toWorld(cssX, cssY);
    const panKey = spaceRef.current || e.button === 1 || e.button === 2;
    const tool = propsRef.current.activeTool;

    // Pan beats everything else: dedicated pan tool or modifier-pan.
    if (tool === "pan" || panKey) {
      dragRef.current = {
        kind: "pan",
        sx: e.clientX,
        sy: e.clientY,
        wx: world.x,
        wy: world.y,
        startView: v,
        vertex: null,
        duplicateIds: null,
        movingSnapshot: null,
        scale: null,
        moved: false
      };
      return;
    }

    if (tool === "select") {
      // Group corner (multi-select scale) > handle pick (single-shape vertex
      // edit) > body pick (move) > marquee.
      const corner = hitGroupCorner(world);
      const box = corner == null ? null : selectionBox();
      if (corner != null && box) {
        const snap = new Map<string, { layer: LayerType; shape: LayerShape }>();
        for (const k of propsRef.current.selectedShapeIds) {
          const r = resolveKey(k);
          if (r) snap.set(k, r);
        }
        const cs = rectCorners(box);
        const anchor = cs[(corner + 2) % 4];
        const uniformOnly = [...snap.values()].some(({ shape }) => shape.kind === "circle");
        dragRef.current = {
          kind: "scale",
          sx: e.clientX,
          sy: e.clientY,
          wx: world.x,
          wy: world.y,
          startView: v,
          vertex: null,
          duplicateIds: null,
          movingSnapshot: snap,
          scale: { corner: cs[corner], anchor, uniformOnly },
          moved: false
        };
        liveScaleRef.current = { anchor, sx: 1, sy: 1 };
        return;
      }
      const handle = hitHandle(world);
      if (handle) {
        const cur = resolveKey(handle.key);
        if (cur) {
          liveVertexRef.current = { key: handle.key, shape: cur.shape };
        }
        dragRef.current = {
          kind: "vertex",
          sx: e.clientX,
          sy: e.clientY,
          wx: world.x,
          wy: world.y,
          startView: v,
          vertex: handle,
          duplicateIds: null,
          movingSnapshot: null,
          scale: null,
          moved: false
        };
        return;
      }
      const hitT = hitText(world);
      if (hitT) {
        const key = shapeKey(hitT.layer, hitT.text.id);
        const currentT = propsRef.current.selectedTextIds;
        let selT: Set<string>;
        if (e.shiftKey) {
          selT = new Set(currentT);
          if (selT.has(key)) selT.delete(key); else selT.add(key);
        } else if (currentT.has(key)) {
          selT = new Set(currentT);
        } else {
          selT = new Set([key]);
        }
        const keepShapes = e.shiftKey ? propsRef.current.selectedShapeIds : new Set<string>();
        if (!e.shiftKey && propsRef.current.selectedShapeIds.size > 0) {
          propsRef.current.onSelect(new Set());
        }
        useCellREStore.getState().setSelectedTextIds(selT);
        propsRef.current.onSelectTexts(selT);
        const snapT = new Map<string, { layer: LayerType; text: LayerText }>();
        for (const k of selT) {
          const r = resolveTextKey(k);
          if (r) snapT.set(k, r);
        }
        const snap = new Map<string, { layer: LayerType; shape: LayerShape }>();
        for (const k of keepShapes) {
          const r = resolveKey(k);
          if (r) snap.set(k, r);
        }
        const duplicateIds = e.altKey ? new Map<string, string>() : null;
        const duplicateTextIds = e.altKey ? new Map<string, string>() : null;
        if (duplicateIds) for (const k of snap.keys()) duplicateIds.set(k, uuid());
        if (duplicateTextIds) for (const k of snapT.keys()) duplicateTextIds.set(k, uuid());
        dragRef.current = {
          kind: "move",
          sx: e.clientX,
          sy: e.clientY,
          wx: world.x,
          wy: world.y,
          startView: v,
          vertex: null,
          duplicateIds,
          movingSnapshot: snap,
          movingTextSnapshot: snapT,
          duplicateTextIds,
          scale: null,
          moved: false
        };
        liveMoveRef.current = { dx: 0, dy: 0 };
        return;
      }
      const hit = hitShape(world);
      if (hit) {
        const key = shapeKey(hit.layer, hit.shape.id);
        //
        const current = propsRef.current.selectedShapeIds;
        let sel: Set<string>;
        if (e.shiftKey) {
          sel = new Set(current);
          if (sel.has(key)) sel.delete(key); else sel.add(key);
        } else if (hit.shape.kind === "line") {
          // Line shape: select ALL connected segments in this layer.
          sel = getConnectedLines(propsRef.current.cellType, hit.layer, hit.shape);
          //
        } else if (current.has(key)) {
          // Clicking a shape that is already part of the multi-selection keeps
          // the selection, so the whole group can be dragged from any member
          // (matches the die viewer).
          sel = new Set(current);
        } else {
          sel = new Set([key]);
        }
        if (!e.shiftKey && propsRef.current.selectedTextIds.size > 0) {
          useCellREStore.getState().setSelectedTextIds(new Set());
          propsRef.current.onSelectTexts(new Set());
        }
        // Direct Zustand update for reliable store synchronisation.
        useCellREStore.getState().setSelectedShapeIds(sel);
        propsRef.current.onSelect(sel);
        // Snapshot the (now) selected shapes so a move drag can translate
        // them in lock-step from the original positions.
        const snap = new Map<string, { layer: LayerType; shape: LayerShape }>();
        for (const k of sel) {
          const r = resolveKey(k);
          if (r) snap.set(k, r);
        }
        const snapT = new Map<string, { layer: LayerType; text: LayerText }>();
        if (e.shiftKey) {
          for (const k of propsRef.current.selectedTextIds) {
            const r = resolveTextKey(k);
            if (r) snapT.set(k, r);
          }
        }
        // Cut lines: never allow drag-move (would break the resistor).
        // Fall through to marquee instead.
        const hasLines = [...sel].some((k) => {
          const p = parseShapeKey(k);
          if (!p) return false;
          const s = propsRef.current.cellType.layers?.[p.layer]?.find(
            (sh) => sh.id === p.id
          );
          return s?.kind === "line";
        });
        if (hasLines) {
          // Don't start a move drag — fall through to empty-space marquee.
        } else {
          // Alt = duplicate the selection into the same layer(s), and move
          // the *copies*.
          const duplicateIds = e.altKey ? new Map<string, string>() : null;
          const duplicateTextIds = e.altKey ? new Map<string, string>() : null;
          if (duplicateIds) {
            for (const k of snap.keys()) duplicateIds.set(k, uuid());
          }
          if (duplicateTextIds) {
            for (const k of snapT.keys()) duplicateTextIds.set(k, uuid());
          }
          dragRef.current = {
            kind: "move",
            sx: e.clientX,
            sy: e.clientY,
            wx: world.x,
            wy: world.y,
            startView: v,
            vertex: null,
            duplicateIds,
            movingSnapshot: snap,
            movingTextSnapshot: snapT,
            duplicateTextIds,
            scale: null,
            moved: false
          };
          liveMoveRef.current = { dx: 0, dy: 0 };
          return;
        }
      }
      // Empty space → marquee.
      if (!e.shiftKey) {
        propsRef.current.onSelect(new Set());
        if (propsRef.current.selectedTextIds.size > 0) {
          useCellREStore.getState().setSelectedTextIds(new Set());
          propsRef.current.onSelectTexts(new Set());
        }
      }
      dragRef.current = {
        kind: "marquee",
        sx: e.clientX,
        sy: e.clientY,
        wx: world.x,
        wy: world.y,
        startView: v,
        vertex: null,
        duplicateIds: null,
        movingSnapshot: null,
        scale: null,
        moved: false
      };
      liveMarqueeRef.current = { x: world.x, y: world.y, width: 0, height: 0 };
      redraw();
      return;
    }

    if (tool === "rect") {
      const start = snapCellPoint(world, e.altKey);
      dragRef.current = {
        kind: "rect-draw",
        sx: e.clientX,
        sy: e.clientY,
        wx: start.x,
        wy: start.y,
        startView: v,
        vertex: null,
        duplicateIds: null,
        movingSnapshot: null,
        scale: null,
        moved: false
      };
      liveRectRef.current = { x: start.x, y: start.y, width: 0, height: 0 };
      redraw();
      return;
    }

    if (tool === "circle") {
      const start = snapCellPoint(world, e.altKey);
      dragRef.current = {
        kind: "circle-draw",
        sx: e.clientX,
        sy: e.clientY,
        wx: start.x,
        wy: start.y,
        startView: v,
        vertex: null,
        duplicateIds: null,
        movingSnapshot: null,
        scale: null,
        moved: false
      };
      cursorRef.current = world;
      snappedCursorRef.current = start;
      propsRef.current.onCirclePointerDown(start);
      redraw();
      return;
    }

    if (tool === "point" || tool === "text") {
      // Single click drops a point / opens the text editor on pointer-up;
      // track to suppress click on drag (so a tiny wiggle still places).
      dragRef.current = {
        kind: null,
        sx: e.clientX,
        sy: e.clientY,
        wx: world.x,
        wy: world.y,
        startView: v,
        vertex: null,
        duplicateIds: null,
        movingSnapshot: null,
        scale: null,
        moved: false
      };
      return;
    }

    if (tool === "polygon" || tool === "polyline") {
      dragRef.current = {
        kind: null,
        sx: e.clientX,
        sy: e.clientY,
        wx: world.x,
        wy: world.y,
        startView: v,
        vertex: null,
        duplicateIds: null,
        movingSnapshot: null,
        scale: null,
        moved: false
      };
      return;
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cssX = e.clientX - rect.left;
    const cssY = e.clientY - rect.top;
    const rawWorld = toWorld(cssX, cssY);
    pointerScreenRef.current = { x: cssX, y: cssY };
    cursorRef.current = rawWorld;
    snappedCursorRef.current = snapCellPoint(rawWorld, e.altKey);

    const d = dragRef.current;
    if (!d) {
      // No drag in flight → this is plain hover. Resolve the shape under
      // the cursor (and, when extraction is loaded, the specific diffusion
      // sub-region) and fire `onCanvasHover` only when the resolved target
      // changes. We avoid the dispatch on every mouse-move so the page can
      // do real work (status bar / row highlight) without throttling.
      const worldHover = cursorRef.current ?? rawWorld;
      hoverCornerRef.current =
        propsRef.current.activeTool === "select" && !spaceRef.current
          ? hitGroupCorner(worldHover)
          : null;
      const hit = hitShape(worldHover);
      let subId: string | undefined;
      const ext = propsRef.current.extraction;
      if (hit?.layer === "diffusion" && ext && ext.kind === "inferred") {
        for (const sub of ext.shapes) {
          if (sub.parentDiffId !== hit.shape.id) continue;
          if (pointInPolygon(worldHover, sub.polygon)) {
            subId = sub.id;
            break;
          }
        }
      }
      const key = hit ? `${hit.layer}:${hit.shape.id}#${subId ?? ""}` : null;
      if (key !== lastHoverKeyRef.current) {
        lastHoverKeyRef.current = key;
        propsRef.current.onCanvasHover?.(
          hit ? { layer: hit.layer, shape: hit.shape, subRegionId: subId } : null,
        );
      }
      redraw();
      return;
    }
    if (!d.moved && (Math.abs(e.clientX - d.sx) > 1 || Math.abs(e.clientY - d.sy) > 1)) {
      d.moved = true;
    }
    const v = viewRef.current;
    const world = rawWorld;

    if (d.kind === "pan") {
      viewRef.current = {
        ...v,
        ox: d.startView.ox - (e.clientX - d.sx) / v.zoom,
        oy: d.startView.oy - (e.clientY - d.sy) / v.zoom
      };
      redraw();
      return;
    }

    if (d.kind === "marquee") {
      liveMarqueeRef.current = {
        x: d.wx,
        y: d.wy,
        width: world.x - d.wx,
        height: world.y - d.wy
      };
      redraw();
      return;
    }

    if (d.kind === "rect-draw") {
      const end = snapCellPoint(world, e.altKey);
      liveRectRef.current = {
        x: d.wx,
        y: d.wy,
        width: end.x - d.wx,
        height: end.y - d.wy
      };
      redraw();
      return;
    }

    if (d.kind === "circle-draw") {
      propsRef.current.onCirclePointerMove(snapCellPoint(world, e.altKey));
      redraw();
      return;
    }

    if (d.kind === "move") {
      let dx = world.x - d.wx;
      let dy = world.y - d.wy;
      // Shift = constrain to dominant axis (horizontal or vertical only).
      let lockY = false;
      let lockX = false;
      if (e.shiftKey) {
        if (Math.abs(dx) > Math.abs(dy)) {
          dy = 0;
          lockY = true;
        } else {
          dx = 0;
          lockX = true;
        }
      }
      if (isGridSnapActive(e.altKey) && d.movingSnapshot && d.movingSnapshot.size > 0) {
        const first = d.movingSnapshot.values().next().value?.shape;
        if (first) {
          const bounds = shapesBounds([first]);
          if (bounds) {
            const snapped = snapCellPoint(
              { x: bounds.x + dx, y: bounds.y + dy },
              false
            );
            dx = snapped.x - bounds.x;
            dy = snapped.y - bounds.y;
            if (lockY) dy = 0;
            if (lockX) dx = 0;
          }
        }
      } else if (isGridSnapActive(e.altKey) && d.movingTextSnapshot && d.movingTextSnapshot.size > 0) {
        const first = d.movingTextSnapshot.values().next().value?.text;
        if (first) {
          const h = textHeightPx(first.heightUm ?? 10, propsRef.current.umPerPx);
          const bounds = textBounds(first, h);
          const snapped = snapCellPoint({ x: bounds.x + dx, y: bounds.y + dy }, false);
          dx = snapped.x - bounds.x;
          dy = snapped.y - bounds.y;
          if (lockY) dy = 0;
          if (lockX) dx = 0;
        }
      }
      liveMoveRef.current = { dx, dy };
      redraw();
      return;
    }

    if (d.kind === "vertex" && d.vertex) {
      const r = resolveKey(d.vertex.key);
      if (r) {
        const next = moveShapeVertex(
          r.shape,
          d.vertex.vIdx,
          snapCellPoint(world, e.altKey)
        );
        liveVertexRef.current = { key: d.vertex.key, shape: next };
        redraw();
      }
      return;
    }

    if (d.kind === "scale" && d.scale) {
      // The grabbed corner follows the pointer; the opposite corner holds.
      // Shift keeps the group's aspect ratio.
      const { corner, anchor } = d.scale;
      const target = snapCellPoint(
        { x: corner.x + world.x - d.wx, y: corner.y + world.y - d.wy },
        e.altKey
      );
      liveScaleRef.current = {
        anchor,
        ...cornerScale(anchor, corner, target, e.shiftKey || d.scale.uniformOnly === true)
      };
      redraw();
      return;
    }
  };

  const endDrag = (e: React.PointerEvent) => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) {
      cursorRef.current = null;
      redraw();
      return;
    }
    const canvas = canvasRef.current;
    canvas?.releasePointerCapture(e.pointerId);
    const rect = canvas?.getBoundingClientRect();
    const cssX = rect ? e.clientX - rect.left : 0;
    const cssY = rect ? e.clientY - rect.top : 0;
    const world = toWorld(cssX, cssY);
    const gridActive = isGridSnapActive(e.altKey);
    const snappedWorld = snapCellPoint(world, e.altKey);
    const tool = propsRef.current.activeTool;
    const { cellType, dispatch } = propsRef.current;

    if (d.kind === "pan") {
      redraw();
      return;
    }

    if (d.kind === "marquee") {
      const m = liveMarqueeRef.current;
      liveMarqueeRef.current = null;
      if (!d.moved || !m || m.width === 0 || m.height === 0) {
        redraw();
        return;
      }
      const r = normalizeRect(m);
      // Die-viewer semantics: dragging left→right selects only fully-enclosed
      // shapes; right→left also picks up partial overlaps.
      const fullyContained = m.width >= 0;
      const next = new Set(
        e.shiftKey ? propsRef.current.selectedShapeIds : new Set<string>()
      );
      for (const layer of LAYER_DRAW_ORDER) {
        if (propsRef.current.layerHidden[layer]) continue;
        if (propsRef.current.layerSelectable[layer] === false) continue;
        const shapes = cellType.layers?.[layer];
        if (!shapes) continue;
        for (const s of shapes) {
          if (fullyContained ? shapeInRect(s, r) : shapeIntersectsRect(s, r)) {
            next.add(shapeKey(layer, s.id));
          }
        }
      }
      propsRef.current.onSelect(next);
      const nextT = new Set(
        e.shiftKey ? propsRef.current.selectedTextIds : new Set<string>()
      );
      const um = propsRef.current.umPerPx;
      for (const layer of Object.keys(cellType.texts ?? {}) as LayerType[]) {
        if (propsRef.current.layerHidden[layer]) continue;
        if (propsRef.current.layerSelectable[layer] === false) continue;
        for (const t of validTextsForLayer(cellType, layer)) {
          const h = textHeightFor(t, um);
          if (fullyContained ? textInRect(t, r, h) : textIntersectsRect(t, r, h)) {
            nextT.add(shapeKey(layer, t.id));
          }
        }
      }
      if (nextT.size !== propsRef.current.selectedTextIds.size ||
          [...nextT].some((k) => !propsRef.current.selectedTextIds.has(k))) {
        propsRef.current.onSelectTexts(nextT);
      }
      redraw();
      return;
    }

    if (d.kind === "rect-draw") {
      const r = liveRectRef.current;
      liveRectRef.current = null;
      const tooSmall = gridActive
        ? !r || !(Math.abs(r.width) > 0) || !(Math.abs(r.height) > 0)
        : !r || Math.abs(r.width) < 1 || Math.abs(r.height) < 1;
      if (tooSmall) {
        redraw();
        return;
      }
      const layer = propsRef.current.activeLayer;
      const shape = makeRect(r!, gridActive);
      dispatch(buildUpsertShapeAction(cellType, layer, shape));
      redraw();
      return;
    }

    if (d.kind === "circle-draw") {
      propsRef.current.onCirclePointerUp(snappedWorld, d.moved);
      redraw();
      return;
    }

    if (d.kind === "move") {
      const live = liveMoveRef.current;
      liveMoveRef.current = null;
      const snap = d.movingSnapshot;
      const snapT = d.movingTextSnapshot;
      const hasShapes = !!snap && snap.size > 0;
      const hasTexts = !!snapT && snapT.size > 0;
      if ((!hasShapes && !hasTexts) || !live || !d.moved ||
          (live.dx === 0 && live.dy === 0)) {
        redraw();
        return;
      }
      // Build one atomic batch: moved shapes/texts are replaced with their
      // translated copies; alt-drag inserts fresh-id duplicates and leaves
      // the originals where they were.
      const actions: AnnotationAction[] = [];
      let working = cellType;
      const newKeys = new Set<string>();
      const newTextKeys = new Set<string>();
      if (hasShapes && snap) {
        if (d.duplicateIds) {
          const byLayer = new Map<LayerType, LayerShape[]>();
          for (const [key, item] of snap) {
            const moved = translateShape(item.shape, live.dx, live.dy);
            const id = d.duplicateIds.get(key)!;
            const dup = { ...moved, id } as LayerShape;
            const arr = byLayer.get(item.layer) ?? [];
            arr.push(dup);
            byLayer.set(item.layer, arr);
            newKeys.add(shapeKey(item.layer, id));
          }
          for (const layer of LAYER_DRAW_ORDER) {
            const arr = byLayer.get(layer);
            if (!arr) continue;
            for (const s of arr) {
              const a = buildUpsertShapeAction(working, layer, s);
              actions.push(a);
              if (a.kind === "upsertCellType") working = a.cellType;
            }
          }
        } else {
          for (const [, item] of snap) {
            const moved = translateShape(item.shape, live.dx, live.dy);
            const a = buildUpsertShapeAction(working, item.layer, moved);
            actions.push(a);
            if (a.kind === "upsertCellType") working = a.cellType;
          }
        }
      }
      if (hasTexts && snapT) {
        for (const [key, item] of snapT) {
          const moved = translateText(item.text, live.dx, live.dy);
          let next = moved;
          if (d.duplicateTextIds) {
            const id = d.duplicateTextIds.get(key)!;
            next = { ...moved, id };
            newTextKeys.add(shapeKey(item.layer, id));
          }
          const a = buildUpsertTextAction(working, item.layer, next);
          if (!a) continue;
          actions.push(a);
          if (a.kind === "upsertCellType") working = a.cellType;
        }
      }
      if (actions.length === 1) dispatch(actions[0]);
      else if (actions.length > 1) dispatch({ kind: "batch", actions });
      if (d.duplicateIds) propsRef.current.onSelect(newKeys);
      if (d.duplicateTextIds) propsRef.current.onSelectTexts(newTextKeys);
      redraw();
      return;
    }

    if (d.kind === "vertex" && d.vertex) {
      const live = liveVertexRef.current;
      liveVertexRef.current = null;
      if (!live || !d.moved) {
        redraw();
        return;
      }
      const parsed = parseShapeKey(d.vertex.key);
      const current = parsed
        ? cellType.layers?.[parsed.layer]?.find((s) => s.id === parsed.id)
        : undefined;
      if (parsed && current && live.shape !== current) {
        dispatch(buildUpsertShapeAction(cellType, parsed.layer, live.shape));
      }
      redraw();
      return;
    }

    if (d.kind === "scale") {
      const live = liveScaleRef.current;
      liveScaleRef.current = null;
      const snap = d.movingSnapshot;
      if (!snap || !live || !d.moved || (live.sx === 1 && live.sy === 1)) {
        redraw();
        return;
      }
      const action = buildScaleShapesAction(cellType, [...snap.values()], live.anchor, live.sx, live.sy);
      if (action) dispatch(action);
      redraw();
      return;
    }

    // Click (no drag) branches by tool. Reaching here means kind was null —
    // i.e. the pointer-down landed on a click-only tool (point / polygon).
    if (!d.moved) {
      if (tool === "point") {
        const layer = propsRef.current.activeLayer;
        const shape = makePoint(snappedWorld, 4, gridActive);
        dispatch(buildUpsertShapeAction(cellType, layer, shape));
      } else if (tool === "text") {
        const layer = propsRef.current.activeLayer;
        const text = makeDefaultLayerText(snappedWorld.x, snappedWorld.y);
        propsRef.current.onEditText({ layer, text, isNew: true }, e.clientX, e.clientY);
      } else if (tool === "polygon") {
        propsRef.current.onPolyAddVertex(snappedWorld, gridActive);
      } else if (tool === "polyline") {
        propsRef.current.onPolylineAddVertex(snappedWorld, gridActive);
      }
    }
    redraw();
  };

  // ── Wheel zoom (non-passive so trackpad pinch doesn't paginate) ────
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const cssX = e.clientX - rect.left;
      const cssY = e.clientY - rect.top;
      const v = viewRef.current;
      if (e.ctrlKey || e.metaKey) {
        // Zoom about the cursor.
        const wx = v.ox + cssX / v.zoom;
        const wy = v.oy + cssY / v.zoom;
        const zoom = Math.min(
          64,
          Math.max(1e-3, v.zoom * Math.exp(-e.deltaY * WHEEL_ZOOM_FACTOR))
        );
        viewRef.current = { zoom, ox: wx - cssX / zoom, oy: wy - cssY / zoom };
      } else {
        viewRef.current = {
          ...v,
          ox: v.ox + e.deltaX / v.zoom,
          oy: v.oy + e.deltaY / v.zoom
        };
      }
      redraw();
    };
    const preventGesture = (e: Event) => e.preventDefault();
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("gesturestart", preventGesture, { passive: false });
    canvas.addEventListener("gesturechange", preventGesture, { passive: false });
    canvas.addEventListener("gestureend", preventGesture, { passive: false });
    return () => {
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("gesturestart", preventGesture);
      canvas.removeEventListener("gesturechange", preventGesture);
      canvas.removeEventListener("gestureend", preventGesture);
    };
  }, [redraw]);

  // ── Local keyboard (Esc / Enter / Delete / ⌘C ⌘V) ──────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (shouldIgnoreShortcut(e)) return;
      const { activeTool, polyDraft, polylineDraft } = propsRef.current;
      if (e.key === "Escape") {
        // Cancel order: rect-draft > polygon-draft > clear selection > leave
        // tool to select.
        if (liveRectRef.current) {
          liveRectRef.current = null;
          redraw();
          return;
        }
        if (
          activeTool === "circle" &&
          (propsRef.current.circleCenter != null ||
            (dragRef.current?.kind === "circle-draw" && dragRef.current.moved))
        ) {
          dragRef.current = null;
          propsRef.current.onCircleCancel();
          redraw();
          return;
        }
        if (activeTool === "polygon" && polyDraft.length > 0) {
          propsRef.current.onPolyCancel();
          return;
        }
        if (activeTool === "polyline" && polylineDraft.length > 0) {
          propsRef.current.onPolylineCancel();
          return;
        }
        if (propsRef.current.selectedShapeIds.size > 0 ||
            propsRef.current.selectedTextIds.size > 0) {
          if (propsRef.current.selectedShapeIds.size > 0) {
            propsRef.current.onSelect(new Set());
          }
          if (propsRef.current.selectedTextIds.size > 0) {
            useCellREStore.getState().setSelectedTextIds(new Set());
            propsRef.current.onSelectTexts(new Set());
          }
          return;
        }
        propsRef.current.onEscape();
        return;
      }
      if (e.key === "Enter" && activeTool === "polygon" && polyDraft.length >= 3) {
        e.preventDefault();
        propsRef.current.onPolyCommit();
        return;
      }
      if (e.key === "Enter" && activeTool === "polyline" && polylineDraft.length >= 2) {
        e.preventDefault();
        propsRef.current.onPolylineCommit();
        return;
      }
      if (e.key === "Enter" && activeTool === "select" &&
          propsRef.current.selectedTextIds.size === 1) {
        const only = propsRef.current.selectedTextIds.values().next().value as string;
        const cur = resolveTextKey(only);
        if (cur) {
          e.preventDefault();
          propsRef.current.onEditText(
            { layer: cur.layer, text: cur.text, isNew: false },
            window.innerWidth / 2,
            window.innerHeight / 2
          );
        }
        return;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && !e.metaKey && !e.ctrlKey) {
        const sel = propsRef.current.selectedShapeIds;
        const selT = propsRef.current.selectedTextIds;
        if (sel.size === 0 && selT.size === 0) return;
        e.preventDefault();
        const removals: Array<{ layer: LayerType; id: string }> = [];
        for (const k of sel) {
          const p = parseShapeKey(k);
          if (p) removals.push(p);
        }
        const textRemovals: Array<{ layer: LayerType; id: string }> = [];
        for (const k of selT) {
          const p = parseShapeKey(k);
          if (p) textRemovals.push(p);
        }
        const actions: AnnotationAction[] = [];
        let working = propsRef.current.cellType;
        const shapeAction = buildRemoveShapesAction(working, removals);
        if (shapeAction) {
          actions.push(shapeAction);
          if (shapeAction.kind === "upsertCellType") working = shapeAction.cellType;
        }
        const textAction = buildRemoveTextsAction(working, textRemovals);
        if (textAction) actions.push(textAction);
        if (actions.length === 1) propsRef.current.dispatch(actions[0]);
        else if (actions.length > 1) propsRef.current.dispatch({ kind: "batch", actions });
        if (sel.size > 0) propsRef.current.onSelect(new Set());
        if (selT.size > 0) {
          useCellREStore.getState().setSelectedTextIds(new Set());
          propsRef.current.onSelectTexts(new Set());
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [redraw]);

  // ── Drawing ────────────────────────────────────────────────────────
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const theme = getWorkspaceTheme();
    const dpr = window.devicePixelRatio || 1;
    const { w: cw, h: ch } = sizeRef.current;
    canvas.width = Math.max(1, Math.round(cw * dpr));
    canvas.height = Math.max(1, Math.round(ch * dpr));
    canvas.style.width = `${cw}px`;
    canvas.style.height = `${ch}px`;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = theme.canvasBackground;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const v = viewRef.current;
    const box = {
      w: cellType.cropRect.width,
      h: cellType.cropRect.height
    };

    // World → device transform (no per-instance rotation here: layer shapes
    // are stored in the canonical, un-rotated cell-local frame and the image
    // is rotated in-place inside that frame).
    ctx.setTransform(dpr * v.zoom, 0, 0, dpr * v.zoom, -v.ox * v.zoom * dpr, -v.oy * v.zoom * dpr);

    // ── Hover dim setup ───────────────────────────────────────────────
    //
    // When the user is hovering a right-panel row (or a schematic element),
    // dim everything that ISN'T a hover target so the highlighted shapes
    // pop. We compute the hover set once here and skip dimming once a drag
    // has ACTUALLY moved (the sub-region cache and live-edit transforms
    // wouldn't line up at the drag offset). Importantly: a stationary
    // pointer-down without movement also primes liveMove/liveVertex refs,
    // but the cached extraction is still valid in that state — gating on
    // `drag.moved` instead of `liveMove != null` keeps the inferred
    // colours visible across a normal click-select.
    //
    // `dimNonHovered` lets the page disable the dim pass when the hover
    // source is the canvas cursor itself (the steel-blue halo alone is
    // enough feedback — full-image dim while mousing across is jarring).
    // When false: `hovering` is held false, so the dim pass is skipped
    // AND the bright re-draw is skipped (everything renders normally in
    // the first pass), while the halo stroke below still paints because
    // it's gated on `hoveredShapeIds?.size > 0`, not on `hovering`.
    const inflightForDim = dragRef.current?.moved === true;
    const hoveredKeys = hoveredShapeIds ?? new Set<string>();
    const hoveredParentDiffIds = new Set<string>();
    for (const key of hoveredKeys) {
      const p = parseShapeKey(key);
      if (p?.layer === "diffusion") hoveredParentDiffIds.add(p.id);
    }
    const hovering = !inflightForDim && dimNonHovered && hoveredKeys.size > 0;
    const DIM_ALPHA = 0.35;

    // ── Image (die pixels shown in the canonical frame) ───────────────
    // An instance comes straight from the die's tile pyramid, at the level
    // the zoom needs, seen through its orientation and clipped to the box.
    // A URL image is canonical already: the clean specimen, or the type's
    // template crop when there's no instance to orient through — and the
    // fork's oriented crop as the fallback. The base-image toggle (Space+B)
    // still hides it, leaving only the overlays below.
    // An instance on another die is read in that die's pixels (its box is
    // 1/cellScale of this one's) and drawn scaled up to this die's.
    const k = cellScale;
    const instanceBox = { cropRect: { x: 0, y: 0, width: box.w / k, height: box.h / k } };
    const environmentOverlay = environmentOn && environmentOverlayId
      ? overlayLayers.find((entry) => entry.serverFilename === environmentOverlayId)
      : undefined;
    const alignedOverlay = !!(environmentOverlay?.source?.ready || environmentOverlay?.image);
    if (die && photoOrigin && (previewCamera || environmentOn)) {
      const photoPoint = (x: number, y: number) => {
        const p = applyOrientation({ x: x / k, y: y / k }, photoOrigin, box.w / k, box.h / k);
        return { x: p.x + photoOrigin.x, y: p.y + photoOrigin.y };
      };
      const right = v.ox + cw / v.zoom;
      const bottom = v.oy + ch / v.zoom;
      if (previewCamera) {
        const pointer = pointerScreenRef.current;
        previewCamera.set({
          center: photoPoint((v.ox + right) / 2, (v.oy + bottom) / 2),
          cursor: pointer ? photoPoint(v.ox + pointer.x / v.zoom, v.oy + pointer.y / v.zoom) : null,
          zoom: v.zoom * k
        });
      }

      if (environmentOn && (alignedOverlay || v.ox < 0 || v.oy < 0 || right > box.w || bottom > box.h)) {
        const a = photoPoint(v.ox, v.oy);
        const b = photoPoint(right, bottom);
        const offsetX = environmentOverlay?.offsetX ?? 0;
        const offsetY = environmentOverlay?.offsetY ?? 0;
        const visible = normalizeRect({ x: a.x - offsetX, y: a.y - offsetY, width: b.x - a.x, height: b.y - a.y });
        const source = environmentOverlay?.source?.ready
          ? overlayPyramid(die.id, environmentOverlay.source)
          : baseVisible && !alignedOverlay ? diePyramid(die) : null;
        ctx.save();
        // A selected overlay uses the same alignment on both sides of the
        // boundary. For the base image leave the existing cell image intact.
        if (!alignedOverlay) {
          ctx.beginPath();
          ctx.rect(v.ox, v.oy, cw / v.zoom, ch / v.zoom);
          ctx.rect(0, 0, box.w, box.h);
          ctx.clip("evenodd");
        }
        if (k !== 1) ctx.scale(k, k);
        enterCellDieFrame(ctx, photoOrigin, box.w / k, box.h / k);
        ctx.translate(offsetX, offsetY);
        ctx.imageSmoothingEnabled = v.zoom * k < 3;
        if (source) {
          // Compose only what the viewport can display; panning never loads a
          // full-resolution bitmap of the whole die.
          forgetRegionListener(redrawEnvironment);
          const scale = Math.min(v.zoom * dpr * k, 1024 / Math.max(visible.width, visible.height));
          const context = imageRegion(source, visible, scale, redrawEnvironment,
            (environmentScratch.current ??= document.createElement("canvas")));
          if (context) {
            const r = context.rect;
            ctx.drawImage(context.canvas, r.x, r.y, r.width, r.height);
          }
        } else if (environmentOverlay?.image) {
          ctx.drawImage(environmentOverlay.image, 0, 0);
        }
        ctx.restore();
      }
    }
    const region =
      baseVisible && cell && die && !imageCanonical && !alignedOverlay
        ? dieRegion(die, cellFootprint(cell, instanceBox), v.zoom * dpr * k, redraw)
        : null;
    const img = alignedOverlay ? null : getImage(imageUrl);
    ctx.save();
    if (hovering) ctx.globalAlpha = DIM_ALPHA;
    ctx.imageSmoothingEnabled = v.zoom < 3;
    if (region && cell) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, box.w, box.h);
      ctx.clip();
      if (k !== 1) ctx.scale(k, k);
      enterCellDieFrame(ctx, cell, box.w / k, box.h / k);
      const r = region.rect;
      ctx.drawImage(region.canvas, r.x, r.y, r.width, r.height);
      ctx.restore();
    } else if (img) {
       // Canonical crops can be selected overlays. They must remain visible
       // when Space+B hides the underlying die image.
       if (baseVisible || imageCanonical) {
        if (cell) drawCellCrop(ctx, img, cell, box);
        else ctx.drawImage(img, 0, 0, box.w, box.h);
      }
      // else: base image hidden via Space+B — show only overlays below.
    } else if (!alignedOverlay) {
      ctx.fillStyle = theme.gridMinor;
      ctx.fillRect(0, 0, box.w, box.h);
    }
    // Die-viewer overlay (wires, vias) is drawn in die coordinates through
    // the same frame as the image, so items stay pinned to the image features.
    if (cell && annotations) {
      ctx.save();
      if (k !== 1) ctx.scale(k, k);
      enterCellDieFrame(ctx, cell, box.w / k, box.h / k);
      drawDieOverlay(ctx, annotations, cellFootprint(cell, instanceBox), v.zoom * k, {
        hideWires: layerHidden["_dvWires"] === true,
        hideVias: layerHidden["_dvVias"] === true
      });
      ctx.restore();
    }
    ctx.restore();
    // ── Overlay images (clipped to cell area) ────────────────────────
    // Draw each non-hidden overlay composited at its world offset,
    // clipped to the cell's die rect so it aligns with the crop image.
    if (cell && !imageCanonical) {
      for (const entry of overlayLayers) {
        if (!entry.image || entry.hidden || entry.opacity <= 0) continue;
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, box.w, box.h);
        ctx.clip();
        ctx.globalAlpha = entry.opacity;
        if (k !== 1) ctx.scale(k, k);
        enterCellDieFrame(ctx, cell, box.w / k, box.h / k);
        ctx.drawImage(entry.image, entry.offsetX, entry.offsetY);
        ctx.restore();
      }
    }

    // Cell-type bounding rect (constant-screen-px stroke).
    ctx.strokeStyle = theme.selectionOutline;
    ctx.lineWidth = 1 / v.zoom;
    ctx.strokeRect(0, 0, box.w, box.h);

    // ── Visible snap grid (origin 0,0; independent of snapping) ───────
    {
      const prefs = usePreferences.getState();
      const stepPx = gridStepPx(propsRef.current.umPerPx);
      if (prefs.snapGridVisible && stepPx > 0) {
        const stride = Math.max(
          1,
          Math.ceil(GRID_MIN_SCREEN_STEP / (stepPx * v.zoom))
        );
        const gap = stepPx * stride;
        if (gap > 0 && Number.isFinite(gap)) {
          const x0 = v.ox;
          const y0 = v.oy;
          const x1 = v.ox + cw / v.zoom;
          const y1 = v.oy + ch / v.zoom;
          const startX = Math.ceil(x0 / gap) * gap;
          const startY = Math.ceil(y0 / gap) * gap;
          ctx.save();
          ctx.strokeStyle = theme.gridMajor;
          ctx.lineWidth = 1 / v.zoom;
          ctx.beginPath();
          for (let x = startX; x <= x1; x += gap) {
            ctx.moveTo(x, y0);
            ctx.lineTo(x, y1);
          }
          for (let y = startY; y <= y1; y += gap) {
            ctx.moveTo(x0, y);
            ctx.lineTo(x1, y);
          }
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    // ── Layer shapes ──────────────────────────────────────────────────
    const tile: TileBounds = {
      size: 0,
      i: 0,
      j: 0,
      world: { x: 0, y: 0, width: 0, height: 0 },
      dpr,
      zoom: v.zoom
    };
    const liveMove = liveMoveRef.current;
    const liveVertex = liveVertexRef.current;
    const liveScale = liveScaleRef.current;
    const drag = dragRef.current;
    const moving = drag?.kind === "move" ? drag.movingSnapshot : null;
    const duplicating = drag?.kind === "move" ? drag.duplicateIds : null;
    const movingTexts = drag?.kind === "move" ? drag.movingTextSnapshot ?? null : null;
    const duplicatingTexts = drag?.kind === "move" ? drag.duplicateTextIds ?? null : null;
    const scaling = drag?.kind === "scale" ? drag.movingSnapshot : null;
    /** A shape as the in-flight drag shows it: mid vertex-edit, moved, or
     *  scaled with its group. */
    const preview = (key: string, s: LayerShape): LayerShape => {
      if (liveVertex && liveVertex.key === key) return liveVertex.shape;
      if (moving && moving.has(key) && !duplicating && liveMove) {
        return translateShape(s, liveMove.dx, liveMove.dy);
      }
      if (scaling && scaling.has(key) && liveScale) {
        return scaleShape(s, liveScale.anchor, liveScale.sx, liveScale.sy);
      }
      return s;
    };
    /** A text as the in-flight move drag shows it. */
    const previewText = (key: string, t: LayerText): LayerText => {
      if (movingTexts && movingTexts.has(key) && !duplicatingTexts && liveMove) {
        return translateText(t, liveMove.dx, liveMove.dy);
      }
      return t;
    };

    // ── Extraction-driven coloring hints ──────────────────────────────
    //
    // Two sources of inferred colour, both routed through the existing
    // `shape.label` → `COLOR_LABEL` path so the cell uses the same red/blue
    // palette the user already sees from "Force P/N":
    //
    //   1. Any shape in a net that resolved to label "vcc"/"gnd"/"io" gets
    //      that label injected for rendering (only when the shape doesn't
    //      already carry one — user-set labels always win).
    //   2. The diffusion sub-regions returned by step 1 of the pipeline
    //      replace the original diffusion shape: same fill colour as the
    //      net-label propagation would produce, but each S/D pad becomes a
    //      separate visual region so the gate cuts are obvious.
    //
    // Both are suppressed once the drag has actually moved — the cached
    // sub-region polygons are stale at the drag offset, so we'd be painting
    // at the old location. A pointer-down without movement (a normal
    // click-to-select) leaves the inferred view intact: `inflightForDim`
    // above gates on the same `drag.moved` flag.
    const inferred =
      !inflightForDim && extraction && extraction.kind === "inferred"
        ? (extraction as InferredCellExtraction)
        : null;
    // Terminal labels: contact-point markers for analog devices.
    // Extracted devices carry _termPoints from the shared pipeline
    // (extractAnalogDevicesFromCellType → resolveDeviceContacts).
    // Draw them on top of everything when zoom is sufficient.
    const analogDevices: (AnalogDevice & { _termPoints?: Array<{x:number;y:number;name:string}> })[] =
      (inferred as any)?.analogDevices ?? [];
    const inferredLabel = new Map<string, ShapeLabel>();
    const hideOriginalDiff = new Set<string>();
    const subRegionDraws: Array<{
      id: string;
      parentDiffId: string;
      polygon: Point[];
      label?: ShapeLabel;
    }> = [];
    // Sub-region role colouring (VCC/GND tint from diffusion P/N type) is
    // intentionally always-on: it's the primary visual signal for the cell's
    // power structure, and the per-device overlay toggles above already
    // give users a way to unclutter the device labels independently.
    if (inferred) {
      // Non-diffusion shape colouring comes from the net's propagated label:
      // a metal/poly/contact/via that ended up in the VCC net should display
      // as VCC. Sub-regions don't go through this branch — even when a
      // middle sub-region's net is an internal stack node, the whole
      // diffusion body sits in a single well biased to VCC or GND, so per-
      // sub-region net labels would only colour the rail-touching ones and
      // leave the middle pads orange. Those use the parent-type rule below.
      const labelByNetId = new Map<number, ShapeLabel>();
      for (const n of inferred.nets) {
        if (n.label) labelByNetId.set(n.id, n.label);
      }
      for (const s of inferred.shapes) {
        if (s.parentDiffId) continue;
        const l = labelByNetId.get(s.netId);
        if (l) inferredLabel.set(s.id, l);
      }
      // Sub-regions: colour is driven by the parent diffusion's inferred
      // P/N type (P → "vcc" red, N → "gnd" blue, unknown → no override).
      // This way EVERY sub-region of one diffusion reads the same colour,
      // regardless of which transistor S/D net each one ended up on.
      const typeByDiff = new Map(
        inferred.diffusions.map((d) => [d.shapeId, d.type]),
      );
      for (const s of inferred.shapes) {
        if (!s.parentDiffId) continue;
        hideOriginalDiff.add(s.parentDiffId);
        const type = typeByDiff.get(s.parentDiffId);
        const label: "vcc" | "gnd" | undefined =
          type === "p" ? "vcc" : type === "n" ? "gnd" : undefined;
        if (label) inferredLabel.set(s.id, label);
        subRegionDraws.push({
          id: s.id,
          parentDiffId: s.parentDiffId,
          polygon: s.polygon,
          label,
        });
      }
    }

    // Main pass — wrapped in a save so the optional hover dim doesn't leak
    // into the halos / handles drawn afterwards. Hovered shapes are skipped
    // here (so they don't render at dim alpha) and re-drawn at full alpha
    // in the bright pass further down.
    ctx.save();
    if (hovering) ctx.globalAlpha = DIM_ALPHA;
    const resistorOpacity = usePreferences.getState().resistorOpacity;
    drawCellLayers(ctx, cellType.layers, tile, {
      isHidden: (layer) => layerHidden[layer] === true,
      layerAlpha: (layer) => {
        if (resistorOpacity < 1 && (
          layer === "resistor_body" || layer === "polysilicon" ||
          layer === "base" || layer === "emitter" ||
          layer === "hsr" || layer === "film"
        )) return resistorOpacity;
        return undefined;
      },
      replaceShape: (_layer, s) => {
        if (_layer === "diffusion" && hideOriginalDiff.has(s.id)) return null;
        if (hovering && hoveredKeys.has(shapeKey(_layer, s.id))) return null;
        let shape = preview(shapeKey(_layer, s.id), s);
        if (!shape.label) {
          const l = inferredLabel.get(s.id);
          if (l) shape = { ...shape, label: l } as LayerShape;
        }
        return shape;
      }
    });

    // Cell-type texts paint above layer shapes. Invalid records are skipped
    // here; GDS export fails closed instead.
    drawCellTexts(ctx, cellType.texts, tile, {
      isHidden: (layer) => layerHidden[layer] === true,
      umPerPx: () => propsRef.current.umPerPx,
      replaceText: (layer, t) => previewText(shapeKey(layer, t.id), t)
    });

    // Diffusion sub-region overlays. Sit at the same z-order as the original
    // diffusion they replace. Sub-regions whose parent is hovered are
    // skipped here and redrawn at full alpha below.
    if (inferred && !layerHidden["diffusion"]) {
      for (const sub of subRegionDraws) {
        if (hovering && hoveredParentDiffIds.has(sub.parentDiffId)) continue;
        const polyShape = {
          id: sub.id,
          kind: "polygon",
          points: sub.polygon,
          label: sub.label,
        } as LayerShape;
        applyShapeStyle(ctx, "diffusion", polyShape);
        drawShape(ctx, polyShape, tile);
      }
    }
    ctx.restore();

    // ── Bright re-draw of hovered shapes ──────────────────────────────
    //
    // Paint every hovered shape (and the sub-regions of any hovered
    // diffusion) at full opacity so they pop above the faded background.
    // Mirrors the dim pass's per-shape transform + label injection so the
    // same shape renders identically in both passes, only at different alpha.
    if (hovering) {
      for (const key of hoveredKeys) {
        const r = resolveKey(key);
        if (!r) continue;
        // Originals hidden in favour of sub-regions — those are repainted
        // in the sub-region block below.
        if (r.layer === "diffusion" && hideOriginalDiff.has(r.shape.id)) continue;
        let shape = preview(key, r.shape);
        if (!shape.label) {
          const l = inferredLabel.get(r.shape.id);
          if (l) shape = { ...shape, label: l } as LayerShape;
        }
        applyShapeStyle(ctx, r.layer, shape);
        drawShape(ctx, shape, tile);
      }
      if (inferred && !layerHidden["diffusion"]) {
        for (const sub of subRegionDraws) {
          if (!hoveredParentDiffIds.has(sub.parentDiffId)) continue;
          const polyShape = {
            id: sub.id,
            kind: "polygon",
            points: sub.polygon,
            label: sub.label,
          } as LayerShape;
          applyShapeStyle(ctx, "diffusion", polyShape);
          drawShape(ctx, polyShape, tile);
        }
      }
    }
    // Alt-drag duplicates: fresh-id copies painted at the dragged offset, in
    // their source layer's color. Grouped by layer so we don't churn the
    // canvas fill/stroke between shapes.
    if (duplicating && moving && liveMove) {
      const byLayer = new Map<LayerType, LayerShape[]>();
      for (const [key, item] of moving) {
        const dupId = duplicating.get(key);
        if (!dupId) continue;
        const moved = translateShape(item.shape, liveMove.dx, liveMove.dy);
        const list = byLayer.get(item.layer) ?? [];
        list.push({ ...moved, id: dupId } as LayerShape);
        byLayer.set(item.layer, list);
      }
      for (const [layer, shapes] of byLayer) {
        if (layerHidden[layer]) continue;
        for (const s of shapes) {
          applyShapeStyle(ctx, layer, s);
          drawShape(ctx, s, tile);
        }
      }
    }
    // Alt-drag text duplicates preview.
    if (duplicatingTexts && movingTexts && liveMove) {
      for (const [key, item] of movingTexts) {
        const id = duplicatingTexts.get(key);
        if (!id || layerHidden[item.layer]) continue;
        const dup: LayerText = {
          ...translateText(item.text, liveMove.dx, liveMove.dy),
          id
        };
        drawText(ctx, item.layer, dup, tile, {
          heightPx: textHeightFor(dup, propsRef.current.umPerPx)
        });
      }
    }

    // ── Hover halos (right-panel row highlight) ──────────────────────
    //
    // Painted BEFORE the selection halos so selection visually dominates
    // when both fire on the same shape. Steel-blue + thinner stroke so it
    // reads as "look here" without competing with the amber selection.
    if (hoveredShapeIds && hoveredShapeIds.size > 0) {
      ctx.strokeStyle = theme.hoverIndicator;
      ctx.lineWidth = 1.5 / v.zoom;
      for (const key of hoveredShapeIds) {
        const r = resolveKey(key);
        if (!r) continue;
        strokeShape(ctx, r.shape, v.zoom);
      }
    }

    // ── Selection halos (amber outline) ───────────────────────────────
    ctx.strokeStyle = theme.selectionOutline;
    ctx.lineWidth = 2 / v.zoom;
    for (const key of selectedShapeIds) {
      const r = resolveKey(key);
      if (!r) continue;
      strokeShape(ctx, preview(key, r.shape), v.zoom);
    }
    // Selected texts: amber rectangle over the deterministic text box.
    ctx.strokeStyle = theme.selectionOutline;
    ctx.lineWidth = 2 / v.zoom;
    for (const key of selectedTextIds) {
      const r = resolveTextKey(key);
      if (!r) continue;
      const t = previewText(key, r.text);
      strokeTextBounds(ctx, t, textHeightFor(t, propsRef.current.umPerPx));
    }
    // For alt-drag duplicates: outline the *duplicates* in the active accent
    // (they're the things that will be selected after release).
    if (duplicating && moving && liveMove) {
      for (const [, item] of moving) {
        const moved = translateShape(item.shape, liveMove.dx, liveMove.dy);
        strokeShape(ctx, moved, v.zoom);
      }
    }

    // ── Group box + corner (scale) handles for a multi-selection ──────
    // Hidden during an alt-drag duplicate: what moves then is the copies.
    if (selectedShapeIds.size >= 2 && !duplicating) {
      const shapes: LayerShape[] = [];
      for (const key of selectedShapeIds) {
        const r = resolveKey(key);
        if (r) shapes.push(preview(key, r.shape));
      }
      const groupBox = shapes.length >= 2 ? shapesBounds(shapes) : null;
      if (groupBox) {
        const outer = inflate(groupBox, GROUP_PAD_PX / v.zoom);
        ctx.strokeStyle = theme.selectionOutline;
        ctx.lineWidth = 1 / v.zoom;
        ctx.setLineDash([4 / v.zoom, 3 / v.zoom]);
        ctx.strokeRect(outer.x, outer.y, outer.width, outer.height);
        ctx.setLineDash([]);
        const r = HANDLE_PX / v.zoom / 2;
        ctx.fillStyle = theme.selectionHandle;
        ctx.lineWidth = 1.5 / v.zoom;
        for (const c of rectCorners(outer)) {
          ctx.beginPath();
          ctx.rect(c.x - r, c.y - r, r * 2, r * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    }

    // ── Drag handles for single-shape selection ───────────────────────
    if (selectedShapeIds.size === 1) {
      const only = selectedShapeIds.values().next().value as string;
      const cur = resolveKey(only);
      if (cur) {
        const handles = shapeHandles(preview(only, cur.shape));
        const r = HANDLE_PX / v.zoom / 2;
        ctx.fillStyle = theme.selectionHandle;
        ctx.strokeStyle = theme.selectionOutline;
        ctx.lineWidth = 1.5 / v.zoom;
        for (const h of handles) {
          ctx.beginPath();
          ctx.rect(h.x - r, h.y - r, r * 2, r * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    }

    // ── In-progress rect (rubber-band) ────────────────────────────────
    const liveR = liveRectRef.current;
    if (liveR && (Math.abs(liveR.width) > 0 || Math.abs(liveR.height) > 0)) {
      const n = normalizeRect(liveR);
      ctx.strokeStyle = COLOR_LAYER[activeLayer] ?? theme.canvasDraft;
      ctx.fillStyle = COLOR_LAYER[activeLayer] ?? theme.selectionFill;
      ctx.globalAlpha = 0.4;
      ctx.fillRect(n.x, n.y, n.width, n.height);
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1.5 / v.zoom;
      ctx.strokeRect(n.x, n.y, n.width, n.height);
    }

    // ── In-progress polygon ───────────────────────────────────────────
    if (activeTool === "polygon" && polyDraft.length > 0) {
      ctx.strokeStyle = COLOR_LAYER[activeLayer] ?? theme.canvasDraft;
      ctx.lineWidth = 1.5 / v.zoom;
      ctx.beginPath();
      ctx.moveTo(polyDraft[0].x, polyDraft[0].y);
      for (let i = 1; i < polyDraft.length; i++) {
        ctx.lineTo(polyDraft[i].x, polyDraft[i].y);
      }
      if (polyDraft.length >= 3) {
        ctx.closePath();
        ctx.fillStyle = COLOR_LAYER[activeLayer] ?? theme.selectionFill;
        ctx.globalAlpha = 0.25;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.stroke();
      // Cursor preview edge.
      const cur = snappedCursorRef.current ?? cursorRef.current;
      if (cur) {
        const last = polyDraft[polyDraft.length - 1];
        ctx.setLineDash([6 / v.zoom, 4 / v.zoom]);
        ctx.beginPath();
        ctx.moveTo(last.x, last.y);
        ctx.lineTo(cur.x, cur.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      // Vertex dots.
      ctx.fillStyle = COLOR_LAYER[activeLayer] ?? theme.canvasDraft;
      const dotR = 3 / v.zoom;
      for (const p of polyDraft) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // ── In-progress circle ────────────────────────────────────────────
    {
      const snapCenter =
        activeTool === "circle"
          ? circleCenter ??
            (drag?.kind === "circle-draw" ? { x: drag.wx, y: drag.wy } : null)
          : null;
      if (snapCenter) {
        const cur =
          drag?.kind === "circle-draw" || circleCenter
            ? snappedCursorRef.current ?? cursorRef.current
            : null;
        const r = cur ? Math.hypot(cur.x - snapCenter.x, cur.y - snapCenter.y) : 0;
        const color = COLOR_LAYER[activeLayer] ?? theme.canvasDraft;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5 / v.zoom;
        ctx.beginPath();
        ctx.arc(snapCenter.x, snapCenter.y, Math.max(0, r), 0, Math.PI * 2);
        if (r > 0) {
          ctx.fillStyle = color;
          ctx.globalAlpha = 0.15;
          ctx.fill();
          ctx.globalAlpha = 1;
        }
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(snapCenter.x, snapCenter.y, 3 / v.zoom, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        if (cur && r > 0) {
          ctx.beginPath();
          ctx.moveTo(snapCenter.x, snapCenter.y);
          ctx.lineTo(cur.x, cur.y);
          ctx.setLineDash([5 / v.zoom, 4 / v.zoom]);
          ctx.stroke();
          ctx.setLineDash([]);
          const um = propsRef.current.umPerPx;
          const label = um && Number.isFinite(um) && um > 0
            ? `${r.toFixed(1)} px · ${(r * um).toFixed(2)} µm`
            : `${r.toFixed(1)} px`;
          const sx = (cur.x - v.ox) * v.zoom;
          const sy = (cur.y - v.oy) * v.zoom;
          ctx.save();
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
          ctx.textBaseline = "middle";
          const w = ctx.measureText(label).width + 10;
          const lx = Math.min(cw - w - 4, Math.max(4, sx + 12));
          const ly = Math.min(ch - 14, Math.max(10, sy - 12));
          ctx.fillStyle = theme.dataLabelBg;
          ctx.fillRect(lx, ly - 8, w, 16);
          ctx.fillStyle = theme.dataLabelText;
          ctx.fillText(label, lx + 5, ly);
          ctx.restore();
        }
      }
    }

    // ── In-progress polyline ──────────────────────────────────────────
    if (activeTool === "polyline" && polylineDraft.length > 0) {
      // Convert µm to px; fallback to store value if no umPerPx
      const umPerPxLocal = propsRef.current.umPerPx ?? 1;
      const lwPx = polylineWidth / umPerPxLocal;
      const finalLineWidth = Math.max(lwPx, 0.5);
      ctx.strokeStyle = COLOR_LAYER[activeLayer] ?? theme.canvasDraft;
      ctx.lineWidth = finalLineWidth;
      ctx.lineCap = "butt"; ctx.lineJoin = "round";
      // Draw committed segments (solid)
      ctx.beginPath();
      ctx.moveTo(polylineDraft[0].x, polylineDraft[0].y);
      for (let i = 1; i < polylineDraft.length; i++) ctx.lineTo(polylineDraft[i].x, polylineDraft[i].y);
      ctx.stroke();
      // Draw preview segment (dashed line to cursor, snapped to H/V)
      const cur = snappedCursorRef.current ?? cursorRef.current;
      if (cur) {
        const last = polylineDraft[polylineDraft.length - 1];
        const dx = cur.x - last.x, dy = cur.y - last.y;
        // Snap to nearest 90° axis — uses Math.abs so all 4 quadrants work
        const prevSnapped = Math.abs(dx) > Math.abs(dy)
          ? { x: cur.x, y: last.y }
          : { x: last.x, y: cur.y };
        ctx.beginPath();
        ctx.moveTo(last.x, last.y);
        ctx.lineTo(prevSnapped.x, prevSnapped.y);
        ctx.setLineDash([6 / v.zoom, 4 / v.zoom]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.lineCap = "butt"; ctx.lineJoin = "miter";
      ctx.fillStyle = COLOR_LAYER[activeLayer] ?? theme.canvasDraft;
      const dotR = 3 / v.zoom;
      for (const p of polylineDraft) { ctx.beginPath(); ctx.arc(p.x, p.y, dotR, 0, Math.PI * 2); ctx.fill(); }
    }

    // ── Analog device overlay ───────────────────────────────────────
    // Painted on top of everything — at sufficient zoom only. Composed of
    // up to two passes, each gated by its own preference:
    //   1. Instance labels (M1, Q12, R34…) — `reDeviceLabelsVisible`.
    //      Anchored to a per-finger reference point: gate poly centroid
    //      for MOS, gate terminal for BJT, bbox centre for passives.
    //   2. Terminal labels (G/S/D/B/C/E/+/−) — `reTerminalLabelsVisible`.
    //
    // Both overlay toggles + label scale fold into `overlayKey` upstream
    // so this block re-runs on every flip without a remount.
    const prefs = usePreferences.getState();
    const showDeviceLabels = prefs.reDeviceLabelsVisible;
    const showTerminalLabels = prefs.reTerminalLabelsVisible;
    if (analogDevices.length > 0 && v.zoom >= 0.8 && (showDeviceLabels || showTerminalLabels)) {
      const TERM_FONT_SIZE_BASE = 7;
      const TERM_RADIUS = 2.2;
      const TERM_COLORS: Record<string, string> = {
        D: "#ffcc44", S: "#66ee66", G: "#ffffff", B: "#aaaaaa",
        C: "#ff8844", E: "#44dd88",
        PLUS: "#44ddff", MINUS: "#ff6666",
      };
      const DEVICE_COLORS: Record<string, string> = {
        mos: "#4488ff", bjt_npn: "#22cc66", bjt_pnp: "#ff8844",
        resistor: "#ffaa44", capacitor: "#44ddff", diode: "#ff4444",
      };
      // The label size is a multiplier of the base font sizes — 0.2 was the
      // old "S", 0.5 "M", 1.0 "L"; anything above 1 makes the labels
      // bigger. The overlay stays readable in dense layouts without
      // dominating the cell image.
      const SCALE = clampLabelScale(prefs.reAnalogLabelScale);
      const TERM_FONT_SIZE = TERM_FONT_SIZE_BASE * SCALE;
      const INST_FONT_SIZE = 8 * SCALE;
      const TYPE_FONT_SIZE = 6 * SCALE;
      // The black plate behind a label shrinks with the text, so a small
      // label does not cover the layout around it.
      const plate = labelPlate(SCALE);
      // Physical-type label shared between instance-label pass and the row
      // renderer (kept here so the canvas reads identical strings to the
      // panel — reduces drift between the two surfaces).
      const physicalType = (dev: AnalogDevice): string => {
        const g = dev.geometry as unknown as Record<string, unknown>;
        switch (dev.kind) {
          case "mos": {
            const t = g.mosType as string | undefined;
            return t === "pmos" ? "pmos" : t === "nmos" ? "nmos" : "mos";
          }
          case "bjt_npn": return "npn";
          case "bjt_pnp": return "pnp";
          case "jfet_n": return "n-jfet";
          case "jfet_p": return "p-jfet";
          default: return dev.kind;
        }
      };
      for (const dev of analogDevices) {
        const color = DEVICE_COLORS[dev.kind] ?? "#888888";
        const typeStr = physicalType(dev);
        const points = (dev as any)._termPoints as Array<{x:number;y:number;name:string}> | undefined;

        // ── Pass 1: instance labels (per-finger) ───────────────
        // Pick per-finger anchor points so each finger gets its own
        // label. MOS/BJT use terminal contact positions (G/B), passive
        // devices (resistor/capacitor/diode) fall back to bbox centre.
        //
        // Naming: `extractAnalogDevicesFromCellType` already runs a
        // global dedup pass on `instanceName` (so multi-finger sub-
        // devices end up as `M_1`, `M_1_1`, `M_1_2`, `M_1_3`), and the
        // same dedup logic lives in `netlist2svgFormat.ts`. Both
        // surfaces therefore see identical strings — the canvas just
        // prints `dev.instanceName` verbatim, no further suffixing here.
        if (showDeviceLabels) {
          const name = dev.instanceName ?? dev.id.slice(0, 6);
          // Gate-name set is device-kind-specific on purpose: in MOS the
          // terminal `B` means BULK (well-tap contact) and would be picked
          // up by a generic {"G","B"} set, painting a stray instance label
          // on every well tap. BJT uses `B` for base; JFET uses `G`. The
          // set is per-kind so each device type only matches its own
          // control terminal(s).
          const gateNames: Set<string> = (() => {
            switch (dev.kind) {
              case "mos":       return new Set(["G"]);
              case "bjt_npn":
              case "bjt_pnp":   return new Set(["B"]);
              case "jfet_n":
              case "jfet_p":    return new Set(["G"]);
              default:          return new Set();
            }
          })();
          // Prefer the per-sub-device gate poly centroid when available
          // (set by `detectMOSFromLayers` for multi-finger MOS): each
          // finger has its own gate poly even when several fingers share
          // a poly run and one common well-tap contact, so the centroid
          // gives every label a unique anchor and they don't pile up on
          // the same gate-tap point.
          const gateAnchor = (dev as any)._gateAnchor as { x: number; y: number } | undefined;
          const anchors: Array<{ x: number; y: number }> = [];
          if (gateAnchor) {
            anchors.push(gateAnchor);
          } else if (points && points.length > 0) {
            for (const pt of points) {
              if (gateNames.has(pt.name)) anchors.push({ x: pt.x, y: pt.y });
            }
          }
          if (anchors.length === 0 && dev.bbox) {
            anchors.push({
              x: dev.bbox.x + dev.bbox.width / 2,
              y: dev.bbox.y + dev.bbox.height / 2,
            });
          }
          ctx.textBaseline = "alphabetic";
          for (const a of anchors) {
            // Measure with the very font the text is drawn in — a stale
            // font sizes the plate for the previous label and the plate
            // then sticks out of the text.
            ctx.font = `700 ${INST_FONT_SIZE}px monospace`;
            const nameMetrics = ctx.measureText(name);
            ctx.font = `400 ${TYPE_FONT_SIZE}px monospace`;
            const typeMetrics = ctx.measureText(typeStr);
            const padX = plate.instancePadX;
            const gap = plate.instanceGap;
            const w = Math.max(nameMetrics.width, typeMetrics.width) + padX * 2;
            const h = INST_FONT_SIZE + TYPE_FONT_SIZE + gap + plate.instanceExtra;
            const bx = a.x + plate.instanceOffsetX / v.zoom;
            const by = a.y - plate.instanceOffsetY / v.zoom - h;
            ctx.fillStyle = theme.dataLabelBg;
            ctx.fillRect(bx, by, w, h);
            ctx.fillStyle = color;
            ctx.font = `700 ${INST_FONT_SIZE}px monospace`;
            ctx.fillText(name, bx + padX, by + INST_FONT_SIZE);
            ctx.fillStyle = theme.dataLabelText;
            ctx.font = `400 ${TYPE_FONT_SIZE}px monospace`;
            ctx.fillText(typeStr, bx + padX, by + INST_FONT_SIZE + TYPE_FONT_SIZE + gap);
          }
        }

        // ── Pass 2: terminal labels (dots + letters) ────────────
        if (!showTerminalLabels) continue;
        if (!points || points.length === 0) continue;
        ctx.font = `600 ${TERM_FONT_SIZE}px monospace`;
        ctx.textBaseline = "middle";
        for (const pt of points) {
          const sx = pt.x, sy = pt.y;
          const dsResolved = (dev as any)._dsResolved === true;
          const displayName = pt.name === "D" || pt.name === "S"
            ? (dsResolved ? pt.name : "S/D")
            : pt.name;
          const tm = ctx.measureText(displayName);
          const tw = tm.width + plate.terminalPad;
          const th = TERM_FONT_SIZE + plate.terminalPad;
          // Dot
          ctx.beginPath();
          ctx.arc(sx, sy, TERM_RADIUS / v.zoom, 0, Math.PI * 2);
          ctx.fillStyle = TERM_COLORS[pt.name] ?? color;
          ctx.fill();
          ctx.strokeStyle = theme.dataLabelStroke;
          ctx.lineWidth = 0.5 / v.zoom;
          ctx.stroke();
          // Background rect
          ctx.fillStyle = theme.dataLabelBg;
          ctx.fillRect(sx + plate.terminalPad * 0.75, sy - th / 2, tw, th);
          // Label text
          ctx.fillStyle = color;
          ctx.fillText(displayName, sx + plate.terminalPad * 1.25, sy);
        }
      }
    }

    // ── Marquee rectangle ─────────────────────────────────────────────
    const liveM = liveMarqueeRef.current;
    if (liveM && (Math.abs(liveM.width) > 0 || Math.abs(liveM.height) > 0)) {
      const n = normalizeRect(liveM);
      ctx.fillStyle = theme.selectionFill;
      ctx.strokeStyle = theme.selectionOutline;
      ctx.lineWidth = 1 / v.zoom;
      ctx.fillRect(n.x, n.y, n.width, n.height);
      ctx.strokeRect(n.x, n.y, n.width, n.height);
    }
  });

  // ── Cursor styling per tool ────────────────────────────────────────
  const cursor = (() => {
    if (spaceRef.current) return "grab" as const;
    if (activeTool === "pan") return "grab" as const;
    // Over (or dragging) a group-box corner: TL / BR vs TR / BL diagonal.
    const corner =
      dragRef.current?.kind === "scale" || !dragRef.current ? hoverCornerRef.current : null;
    if (activeTool === "select" && selectedShapeIds.size >= 2 && corner != null) {
      return corner % 2 === 0 ? ("nwse-resize" as const) : ("nesw-resize" as const);
    }
    if (activeTool === "rect" || activeTool === "polygon" || activeTool === "circle" || activeTool === "point" || activeTool === "polyline" || activeTool === "text") {
      return "crosshair" as const;
    }
    return "default" as const;
  })();

  return (
    <div
      ref={hostRef}
      style={{
        position: "relative",
        flex: "1 1 auto",
        minHeight: 0,
        background: "var(--canvas-bg)",
        overflow: "hidden",
        overscrollBehavior: "none"
      }}
    >
      <canvas
        ref={canvasRef}
        tabIndex={0}
        style={{
          display: "block",
          cursor,
          touchAction: "none",
          overscrollBehavior: "none",
          outline: "none"
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onPointerLeave={() => {
          pointerScreenRef.current = null;
          if (previewCamera) redraw();
          if (!dragRef.current) hoverCornerRef.current = null;
          // Cursor left the canvas — clear status/highlight. Only fire if we
          // had a hover (avoids redundant null callbacks while dragging in
          // and out of empty regions).
          if (lastHoverKeyRef.current !== null) {
            lastHoverKeyRef.current = null;
            propsRef.current.onCanvasHover?.(null);
          }
        }}
        onDoubleClick={(e) => {
          if (propsRef.current.activeTool !== "select") return;
          const canvas = canvasRef.current;
          if (!canvas) return;
          const r = canvas.getBoundingClientRect();
          const world = toWorld(e.clientX - r.left, e.clientY - r.top);
          const hit = hitText(world);
          if (hit) {
            propsRef.current.onEditText(
              { layer: hit.layer, text: hit.text, isNew: false },
              e.clientX,
              e.clientY
            );
          }
        }}
        onContextMenu={(e) => {
          // We always preempt the OS menu. Then: if we're in select mode and
          // the click landed on a shape, ensure that shape is part of the
          // selection (replace if not, keep multi-select intact otherwise) and
          // notify the page so it can pop the shape menu. Outside select mode
          // — or on empty canvas — we just dismiss any open menu.
          e.preventDefault();
          const cb = propsRef.current.onShapeContextMenu;
          if (!cb) return;
          const tool = propsRef.current.activeTool;
          // Pan / draw tools don't have a useful per-shape menu; respect the
          // current tool's modality and skip the menu entirely.
          if (tool !== "select") {
            cb(null, e.clientX, e.clientY);
            return;
          }
          const canvas = canvasRef.current;
          if (!canvas) return;
          const r = canvas.getBoundingClientRect();
          const world = toWorld(e.clientX - r.left, e.clientY - r.top);
          if (hitText(world)) {
            cb(null, e.clientX, e.clientY);
            return;
          }
          const hit = hitShape(world);
          if (!hit) {
            // Off any shape but inside a multi-selection's group box: a menu
            // for the selection as a whole.
            const box = selectionBox();
            const onSelection = propsRef.current.onSelectionContextMenu;
            if (
              box &&
              onSelection &&
              pointInRect(world, inflate(box, GROUP_PAD_PX / viewRef.current.zoom))
            ) {
              onSelection(e.clientX, e.clientY);
              return;
            }
            cb(null, e.clientX, e.clientY);
            return;
          }
          // If the right-clicked shape isn't already selected, replace-select
          // it (Photoshop-style). Otherwise leave the existing multi-select
          // alone — the menu's plural-aware labels handle the rest.
          const key = shapeKey(hit.layer, hit.shape.id);
          const sel = propsRef.current.selectedShapeIds;
          if (!sel.has(key)) {
            propsRef.current.onSelect(new Set([key]));
          }
          cb(hit, e.clientX, e.clientY);
        }}
      />
    </div>
  );
});

// Tiny re-export shim: the orientation helper lives with `mergeCells` because
// merge owns the flip/rotate workflow, but the RE canvas wants the same
// `(flippedH, flippedV, rotation)` triple when drawing instances oriented to
// the canonical cell-type frame.

/**
 * Find all line segments connected to `seed` in the given layer.
 * Two segments are "connected" if they share an endpoint.
 * Returns a Set of shape keys (layer:id).
 */
function getConnectedLines(
  cellType: CellType,
  layer: LayerType,
  seed: LayerShape
): Set<string> {
  const allShapes = cellType.layers?.[layer] ?? [];
  const lines = allShapes.filter((s) => s.kind === "line") as LayerLine[];
  if (lines.length === 0) return new Set([shapeKey(layer, seed.id)]);
  // Build adjacency: lineId -> Set<neighborId>
  const adj = new Map<string, Set<string>>();
  for (const l of lines) {
    if (!adj.has(l.id)) adj.set(l.id, new Set());
  }
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const a = lines[i], b = lines[j];
      const share =
        (a.x1 === b.x1 && a.y1 === b.y1) ||
        (a.x1 === b.x2 && a.y1 === b.y2) ||
        (a.x2 === b.x1 && a.y2 === b.y1) ||
        (a.x2 === b.x2 && a.y2 === b.y2);
      if (share) {
        adj.get(a.id)!.add(b.id);
        adj.get(b.id)!.add(a.id);
      }
    }
  }
  // BFS from seed.
  const comp = new Set<string>();
  const queue = [seed.id];
  while (queue.length > 0) {
    const id = queue.pop()!;
    if (comp.has(id)) continue;
    comp.add(id);
    for (const n of adj.get(id) ?? []) if (!comp.has(n)) queue.push(n);
  }
  return new Set([...comp].map((id) => shapeKey(layer, id)));
}

/** Stroke (outline) a shape for the selection halo. Caller has already set
 *  strokeStyle / lineWidth. */
function strokeShape(
  ctx: CanvasRenderingContext2D,
  shape: LayerShape,
  zoom: number
): void {
  switch (shape.kind) {
    case "rect":
      ctx.strokeRect(shape.x, shape.y, shape.width, shape.height);
      return;
    case "point": {
      const r = Math.max(shape.size / 2, 3 / zoom);
      ctx.beginPath();
      ctx.arc(shape.x, shape.y, r + 1.5 / zoom, 0, Math.PI * 2);
      ctx.stroke();
      return;
    }
    case "polygon":
      if (shape.points.length === 0) return;
      ctx.beginPath();
      ctx.moveTo(shape.points[0].x, shape.points[0].y);
      for (let i = 1; i < shape.points.length; i++) {
        ctx.lineTo(shape.points[i].x, shape.points[i].y);
      }
      ctx.closePath();
      ctx.stroke();
      return;
    case "circle":
      ctx.beginPath();
      ctx.arc(shape.x, shape.y, shape.radius, 0, Math.PI * 2);
      ctx.stroke();
      return;
    case "line":
      ctx.beginPath();
      ctx.moveTo(shape.x1, shape.y1);
      ctx.lineTo(shape.x2, shape.y2);
      ctx.stroke();
      return;
  }
}

// ── Die-viewer overlay ─────────────────────────────────────────────────

/** Screen-px stroke for overlay wires — kept thin so they don't dominate the
 *  imagery, and constant on-screen via the `/zoom` factor. */
const DV_WIRE_PX = 1.5;
const DV_NODE_PX = 2.5;
const DV_POINT_VIA_PX = 3;

/**
 * Paint die-viewer wires + vias clipped to `cellDieRect` (so we only draw
 * the items actually intersecting this cell). Caller has already placed the
 * transform into die-coord space (`enterCellDieFrame`), so this function
 * just iterates `annotations` and draws raw die coordinates.
 *
 * Visibility is per-feature (wires / vias) rather than a single die-viewer
 * toggle so the user can keep the wire skeleton on while turning off via
 * dots when annotating a noisy cell, and vice versa.
 */
function drawDieOverlay(
  ctx: CanvasRenderingContext2D,
  annotations: DieAnnotations,
  cellDieRect: Rect,
  zoom: number,
  options: { hideWires?: boolean; hideVias?: boolean } = {}
): void {
  // ── Wires ─────────────────────────────────────────────────────────
  if (!options.hideWires) {
    const prevCap = ctx.lineCap;
    ctx.lineCap = "round";
    ctx.lineWidth = DV_WIRE_PX / zoom;
    const nodeRadius = DV_NODE_PX / zoom;
    for (const net of annotations.nets) {
      // Skip nets whose entire bbox sits outside the cell — cheap reject
      // before the per-node lookup.
      let any = false;
      for (const n of net.nodes) {
        if (pointInRect(n, cellDieRect)) {
          any = true;
          break;
        }
      }
      // Also check edge intersection in case a long wire passes through
      // without an endpoint in the cell.
      if (!any) {
        const nodeMap = new Map(net.nodes.map((n) => [n.id, n]));
        for (const e of net.edges) {
          const a = nodeMap.get(e.from);
          const b = nodeMap.get(e.to);
          if (a && b && segmentIntersectsRect(a, b, cellDieRect)) {
            any = true;
            break;
          }
        }
      }
      if (!any) continue;

      const nodeById = new Map(net.nodes.map((n) => [n.id, n]));
      // Edges first so node dots sit on top of the wire ends.
      for (const edge of net.edges) {
        const from = nodeById.get(edge.from);
        const to = nodeById.get(edge.to);
        if (!from || !to) continue;
        if (!segmentIntersectsRect(from, to, cellDieRect)) continue;
        ctx.strokeStyle =
          (edge.layer && WIRE_LAYER_COLOR[edge.layer]) || NET_COLOR;
        ctx.beginPath();
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(to.x, to.y);
        ctx.stroke();
      }
      ctx.fillStyle = NET_COLOR;
      for (const node of net.nodes) {
        if (!pointInRect(node, cellDieRect)) continue;
        ctx.beginPath();
        ctx.arc(node.x, node.y, nodeRadius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.lineCap = prevCap;
  }

  // ── Vias (ML / human annotations) ─────────────────────────────────
  if (!options.hideVias && annotations.annotations) {
    ctx.lineWidth = 1 / zoom;
    for (const a of annotations.annotations) {
      const g = a.geometry;
      if (g.kind === "point") {
        if (!pointInRect(g, cellDieRect)) continue;
        const r = DV_POINT_VIA_PX / zoom;
        ctx.fillStyle = COLOR_VIA;
        ctx.beginPath();
        ctx.arc(g.x, g.y, r, 0, Math.PI * 2);
        ctx.fill();
      } else if (g.kind === "rectangle") {
        if (!rectsIntersect(g, cellDieRect)) continue;
        ctx.fillStyle = COLOR_VIA_FILL;
        ctx.strokeStyle = COLOR_VIA;
        ctx.fillRect(g.x, g.y, g.width, g.height);
        ctx.strokeRect(g.x, g.y, g.width, g.height);
      } else if (g.kind === "polygon") {
        const b = polygonBounds(g.points);
        if (!b || !rectsIntersect(b, cellDieRect)) continue;
        ctx.fillStyle = COLOR_VIA_FILL;
        ctx.strokeStyle = COLOR_VIA;
        ctx.beginPath();
        ctx.moveTo(g.points[0].x, g.points[0].y);
        for (let i = 1; i < g.points.length; i++) {
          ctx.lineTo(g.points[i].x, g.points[i].y);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
      // polyline geometry only occurs for `trace`, which isn't persisted.
    }
  }
}

