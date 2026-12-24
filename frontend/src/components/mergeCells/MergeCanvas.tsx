import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  forwardRef,
  type CSSProperties
} from "react";
import type { Cell, CellType, CellWarp, DieMetadata, MLPrediction } from "shared";
import { drawCellLayers } from "../../renderer/annotations/shapes";
import { COLOR_VIA, COLOR_VIA_FILL } from "../../renderer/annotations/style";
import { enterCellDieFrame } from "../../renderer/annotations/cellFrame";
import { dieRegion } from "../../renderer/dieRegion";
import type { TileBounds } from "../../renderer/types";
import { orientOf, type Orient } from "../../lib/mergeCells";
import { cellFootprint } from "../../lib/cellDetection";
import { dieToTypeMatrix } from "../../lib/cellFootprint";
import { shouldIgnoreShortcut } from "../../lib/keyboard";
import { drawCellCrop, drawWarped } from "../../lib/cellCrop";
import {
  addWarpLine,
  axisKnots,
  moveWarpKnot,
  normalizeWarp,
  removeWarpKnot,
  segmentScales,
  type WarpAxis
} from "../../lib/cellWarp";
import { applyOrientation, type Point } from "../../lib/geometry";
import { withAlpha } from "../../lib/color";
import { useOverlayLayers } from "../../state/overlayLayers";
import { createProgressiveImageCache } from "../../lib/progressiveImage";
import type { LiveValue } from "../../lib/liveValue";
import { getWorkspaceTheme, subscribeWorkspaceTheme, type WorkspaceTheme } from "../../lib/workspaceTheme";
import type {
  MergePhotoFrame, MergePhotoSource, MergePreviewSide, MergePreviewSnapshot
} from "../preview/mergePreviewFrame";

export interface CellView {
  cell: Cell | null;
  cellType: CellType | null;
  /** A canonical image shown instead of the instance's own pixels (which
   *  come from the die's tile pyramid): the type's clean specimen, or its
   *  template crop when there's no instance. Overlays still follow `cell`. */
  imageUrl: string | null;
  /** ML via predictions for this cell's die bbox. Drawn as small markers
   *  inside the same orientation transform as the image so they stay pinned
   *  to image features (and move with a live drag-align). Null/absent ⇒
   *  no overlay (either disabled or not loaded yet). */
  mlVias?: MLPrediction | null;
  /** Set for a whole-type candidate: drawn lined up in `cellType`'s box (the
   *  specimen's) instead of as an instance. */
  align?: TypeAlignView;
  /** Original photo backing a template/reference without a local instance. */
  photoSource?: MergePhotoSource;
}

/** A whole cell type shown lined up in another type's box (merging two
 *  types): its canonical content — `imageUrl`, else an instance's pixels —
 *  mapped into the view's box by `orient` about the two boxes' centres, then
 *  shifted by (dx, dy). All in this die's pixels. */
export interface TypeAlignView {
  cellType: CellType;
  orient: Orient;
  dx: number;
  dy: number;
  /** An instance to take the pixels from, on `die` — whose pixels are
   *  1/`scale` of this die's. */
  member: { cell: Cell; die: DieMetadata; scale: number } | null;
  /** Its pixels come from another die: corner handles scale it (which
   *  sets this die's scale — see `onScaleCandidate`). */
  scalable?: boolean;
}

export interface MergeCanvasHandle {
  /** Re-fit both crops to the viewport. */
  fit: () => void;
  zoomBy: (factor: number) => void;
}

export type MergeMode =
  | "overlay"
  | "sxs"
  | "diff"
  | "specimen"
  | "candidate"
  | "multi";

interface Props {
  mode: MergeMode;
  /** Candidate opacity 0..1 (overlay mode only). */
  opacity: number;
  showAnno: boolean;
  /** Master toggle for the ML-via overlay. When false the canvas ignores any
   *  vias passed in via the CellViews (so the page can keep the query alive
   *  and avoid a re-fetch when the user flips the toggle). */
  showMlVias: boolean;
  specimen: CellView | null;
  candidate: CellView | null;
  /** The die's tile pyramid, which instances' pixels are drawn from. */
  die: DieMetadata | null;
  /** Multi-overlay mode: every enabled instance of the specimen type, each
   *  drawn at 1/N opacity so the stack averages to a single mean image. */
  multi?: CellView[];
  /** Commit a drag-align: source-pixel delta to apply to the candidate x/y. */
  onAlign: (dxSrc: number, dySrc: number) => void;
  /** Commit a drag-align of a whole-type candidate: the shift in the
   *  specimen's canonical frame. */
  onAlignCanonical?: (dx: number, dy: number) => void;
  /** Commit a corner drag of a scalable type candidate: the factor its size
   *  should change by (about its centre). */
  onScaleCandidate?: (factor: number) => void;
  /** Stretch-line editing on the candidate: dragging draws a vertical /
   *  horizontal line, lines and box edges get handles to stretch with. */
  warpEdit?: boolean;
  /** Commit a new candidate stretch (undefined = none). One call per gesture. */
  onWarp?: (warp: CellWarp | undefined) => void;
  preview?: {
    snapshot: LiveValue<MergePreviewSnapshot | null>;
    pointer: LiveValue<Point | null>;
  };
  /** Floating UI rendered over the canvas (e.g. the multi-overlay list). */
  children?: React.ReactNode;
}

const GAP = 24; // world-unit gap between the two boxes in side-by-side
/** Scale-handle size / grab radius, css px. */
const HANDLE_PX = 8;
const HANDLE_GRAB_PX = 10;
/** Screen px within which a stretch line / edge is grabbed. */
const WARP_HIT_PX = 6;
/** Screen px a stroke must travel before it becomes a stretch line. */
const WARP_MIN_STROKE_PX = 4;
// Stretch-line chrome is theme-dependent; colour comes from the workspace
// snapshot inside drawWarpHandles.

/** Modes where the candidate sits alone on the stacked canvas (editable). */
const warpEditableMode = (m: MergeMode) => m === "overlay" || m === "diff" || m === "candidate";

type WarpGesture =
  | { kind: "knot"; axis: WarpAxis; index: number; warp: CellWarp | undefined; base: CellWarp | undefined }
  | { kind: "line"; sx: number; sy: number; start: { x: number; y: number }; axis: WarpAxis | null };
/** Matches the die viewer (useCanvasGestures) so trackpad zoom feels the same
 *  — the old 0.0015 was ~7× too slow. */
const WHEEL_ZOOM_FACTOR = 0.01;

interface View {
  ox: number;
  oy: number;
  zoom: number;
}

/** Fit a cell box centred inside a pane of `pw × ph` css px. */
function fitBox(
  b: { w: number; h: number } | null,
  pw: number,
  ph: number
): View {
  const bw = Math.max(b?.w ?? 1, 1);
  const bh = Math.max(b?.h ?? 1, 1);
  const pad = 24;
  const zoom = Math.max(
    1e-3,
    Math.min((pw - pad * 2) / bw, (ph - pad * 2) / bh)
  );
  return { zoom, ox: bw / 2 - pw / 2 / zoom, oy: bh / 2 - ph / 2 / zoom };
}

function boxOf(v: CellView | null): { w: number; h: number } | null {
  if (!v || !v.cellType) return null;
  const { width, height } = v.cellType.cropRect;
  if (width <= 0 || height <= 0) return null;
  return { w: width, h: height };
}

/** Combined content extent (world units) for the current mode. */
function contentExtent(
  mode: MergeMode,
  sp: { w: number; h: number } | null,
  cd: { w: number; h: number } | null
): { w: number; h: number } {
  if (mode === "specimen" || mode === "multi") {
    return { w: Math.max(sp?.w ?? 0, 1), h: Math.max(sp?.h ?? 0, 1) };
  }
  if (mode === "candidate") {
    return { w: Math.max(cd?.w ?? 0, 1), h: Math.max(cd?.h ?? 0, 1) };
  }
  if (mode !== "sxs") {
    const w = Math.max(sp?.w ?? 0, cd?.w ?? 0, 1);
    const h = Math.max(sp?.h ?? 0, cd?.h ?? 0, 1);
    return { w, h };
  }
  const w = (sp?.w ?? 0) + GAP + (cd?.w ?? 0);
  const h = Math.max(sp?.h ?? 0, cd?.h ?? 0, 1);
  return { w: Math.max(w, 1), h };
}

export const MergeCanvas = forwardRef<MergeCanvasHandle, Props>(function MergeCanvas(
  { mode, opacity, showAnno, showMlVias, specimen, candidate, die, multi, onAlign, onAlignCanonical, onScaleCandidate, warpEdit = false, onWarp, preview, children },
  ref
) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // One shared view for every mode. In side-by-side both panes render with
  // this same view, so panning / zooming over either pane moves both in
  // lock-step (linked comparison).
  const viewRef = useRef<View>({ ox: 0, oy: 0, zoom: 1 });
  const sizeRef = useRef({ w: 1, h: 1 });
  const dragRef = useRef<{
    kind: "pan" | "align" | "scale";
    sx: number;
    sy: number;
    startOx: number;
    startOy: number;
    dx: number;
    dy: number;
    /** Scale drags: the candidate's centre and the grabbed corner (canvas css
     *  px), and the live factor. */
    centre?: { x: number; y: number };
    corner?: { x: number; y: number };
    factor?: number;
  } | null>(null);
  const [overHandle, setOverHandle] = useState<null | "nwse" | "nesw">(null);
  const spaceRef = useRef(false);
  const [, force] = useState(0);
  const redraw = useCallback(() => force((n) => n + 1), []);

  // Latest props mirrored into a ref so the canvas callbacks/effects can stay
  // referentially stable (no ResizeObserver churn during a pan/align drag).
  const propsRef = useRef({ mode, opacity, showAnno, showMlVias, specimen, candidate, onAlign, onAlignCanonical, onScaleCandidate, warpEdit, onWarp });
  propsRef.current = { mode, opacity, showAnno, showMlVias, specimen, candidate, onAlign, onAlignCanonical, onScaleCandidate, warpEdit, onWarp };

  /** A scalable type candidate's box on screen (canvas css px) in the single-
   *  view modes — its centre and corners — else null. */
  const scalableBox = useCallback((): {
    centre: { x: number; y: number };
    corners: Array<{ x: number; y: number }>;
  } | null => {
    const p = propsRef.current;
    const a = p.candidate?.align;
    if (!a?.scalable || p.mode === "sxs" || p.mode === "specimen" || p.mode === "multi") return null;
    const sp = boxOf(p.specimen);
    const cd = boxOf(p.candidate);
    if (!cd) return null;
    const ext = contentExtent(p.mode, sp, cd);
    const v = viewRef.current;
    const quarter = a.orient.rotation === 90 || a.orient.rotation === 270;
    const hw = (quarter ? a.cellType.cropRect.height : a.cellType.cropRect.width) / 2;
    const hh = (quarter ? a.cellType.cropRect.width : a.cellType.cropRect.height) / 2;
    const wx = (ext.w - cd.w) / 2 + cd.w / 2 + a.dx;
    const wy = (ext.h - cd.h) / 2 + cd.h / 2 + a.dy;
    const at = (x: number, y: number) => ({ x: (x - v.ox) * v.zoom, y: (y - v.oy) * v.zoom });
    return {
      centre: at(wx, wy),
      corners: [at(wx - hw, wy - hh), at(wx + hw, wy - hh), at(wx + hw, wy + hh), at(wx - hw, wy + hh)]
    };
  }, []);
  const handleAt = useCallback(
    (x: number, y: number) => {
      const box = scalableBox();
      if (!box) return null;
      const i = box.corners.findIndex(
        (c) => Math.abs(c.x - x) <= HANDLE_GRAB_PX && Math.abs(c.y - y) <= HANDLE_GRAB_PX
      );
      return i < 0
        ? null
        : { centre: box.centre, corner: box.corners[i], cursor: i % 2 === 0 ? ("nwse" as const) : ("nesw" as const) };
    },
    [scalableBox]
  );

  // ── Stretch (warp) editing ─────────────────────────────────────────
  const warpRef = useRef<WarpGesture | null>(null);
  // A committed stretch, shown until the candidate's own `warp` changes
  // (the optimistic update) so the release doesn't flash the old one.
  const pendingWarpRef = useRef<{ cellId: string; base: CellWarp | undefined; warp: CellWarp | undefined } | null>(null);
  const [hoverCursor, setHoverCursor] = useState<CSSProperties["cursor"] | null>(null);
  const warpOn = warpEdit && warpEditableMode(mode) && !!candidate?.cell;

  /** The stretch to draw for `cell`: a live drag, a pending commit, else its own. */
  const warpOf = useCallback((cell: Cell | null): CellWarp | undefined => {
    if (!cell) return undefined;
    const g = warpRef.current;
    const cand = propsRef.current.candidate?.cell;
    if (cand && cell.id === cand.id) {
      if (g?.kind === "knot") return g.warp;
      const pend = pendingWarpRef.current;
      if (pend && pend.cellId === cell.id) {
        if (cell.warp === pend.base) return pend.warp;
        pendingWarpRef.current = null;
      }
    }
    return cell.warp;
  }, []);

  // ── Image cache ────────────────────────────────────────────────────
  // Preview first, full resolution once it arrives (see lib/progressiveImage).
  const getImage = useMemo(() => createProgressiveImageCache(redraw), [redraw]);

  // Last successfully-loaded image per cell id + a "pending visual offset"
  // (canonical px) accumulated by drag-align commits that haven't yet been
  // mirrored by a fresh crop from the backend. After a release the new
  // `cellCropUrl` changes (the URL embeds `cell.x / cell.y` so the browser
  // cache busts when the bbox moves) and there's a 0.5–2 s gap before the
  // server returns a fresh JPG. Without this we'd paint blank during the
  // gap; with just the image fallback we'd paint the *un-dragged* old
  // image at the original position — misleading. So we stash the canonical
  // drag delta too and translate the fallback image by it: the user sees
  // the cell sitting at the position they dragged it to, then content
  // silently swaps when the new crop arrives (which visually has the same
  // features at the same place, just sourced from the new bbox).
  //
  // Keyed by cell id (not URL): switching to a different candidate gives
  // us no fallback for the new one (correct — we shouldn't show old cell
  // pixels in a new cell's slot). Capped to keep the map bounded over
  // long sessions; Map's insertion-order semantics give us a cheap LRU.
  interface CellImgState {
    img: HTMLImageElement;
    /** Canvas-coord canonical offset to add when drawing this image as a
     *  fallback. Cleared whenever a fresh image for this cell loads. */
    pendingOffset: { dx: number; dy: number };
  }
  const lastImgByCellRef = useRef<Map<string, CellImgState>>(new Map());
  const LAST_IMG_CAP = 32;
  const resolveImg = useCallback(
    (
      view: CellView
    ): { img: HTMLImageElement | null; offset: { dx: number; dy: number } } => {
      const cellId = view.cell?.id ?? null;
      const fresh = getImage(view.imageUrl);
      if (fresh && cellId) {
        const map = lastImgByCellRef.current;
        const existing = map.get(cellId);
        // Only re-stamp the entry (and clear `pendingOffset`) when the
        // *image identity* changes — i.e. a genuinely new crop just loaded.
        // Renders that hit a cached same-URL image must NOT touch the
        // pending offset: drag-release fires a sync re-render *before* the
        // optimistic cellType update lands, so this render still sees the
        // old URL — we'd otherwise wipe the drag delta we just stashed and
        // the cell would snap back to its original position for one frame.
        // Right after a drag-align the fresh URL first yields a coarse
        // preview; the previous sharp image, shifted by the drag, is the
        // better picture until the new full-resolution crop lands.
        const keepShiftedSharp =
          !!existing &&
          (existing.pendingOffset.dx !== 0 || existing.pendingOffset.dy !== 0) &&
          existing.img.naturalWidth > fresh.naturalWidth;
        if (keepShiftedSharp) return { img: existing.img, offset: existing.pendingOffset };
        if (!existing || existing.img !== fresh) {
          if (existing) map.delete(cellId);
          map.set(cellId, { img: fresh, pendingOffset: { dx: 0, dy: 0 } });
          while (map.size > LAST_IMG_CAP) {
            const oldest = map.keys().next().value;
            if (oldest === undefined) break;
            map.delete(oldest);
          }
          return { img: fresh, offset: { dx: 0, dy: 0 } };
        }
        return { img: existing.img, offset: existing.pendingOffset };
      }
      if (cellId) {
        const state = lastImgByCellRef.current.get(cellId);
        if (state) return { img: state.img, offset: state.pendingOffset };
      }
      return { img: null, offset: { dx: 0, dy: 0 } };
    },
    [getImage]
  );

  // CSS-x offset of the pane the cursor is over (0 unless side-by-side and
  // over the right half) — used to anchor cursor-centred zoom correctly.
  const paneOffsetX = useCallback((cssX: number): number => {
    if (propsRef.current.mode !== "sxs") return 0;
    const half = sizeRef.current.w / 2;
    return cssX < half ? 0 : half;
  }, []);

  // ── Fit ────────────────────────────────────────────────────────────
  const fit = useCallback(() => {
    const p = propsRef.current;
    const sp = boxOf(p.specimen);
    const cd = boxOf(p.candidate);
    const { w: cw, h: ch } = sizeRef.current;
    if (p.mode === "sxs") {
      // Linked: one shared view sized so the larger of the two cells fits a
      // half-pane; both panes then render at the same scale/region.
      const box = {
        w: Math.max(sp?.w ?? 0, cd?.w ?? 0, 1),
        h: Math.max(sp?.h ?? 0, cd?.h ?? 0, 1)
      };
      viewRef.current = fitBox(box, cw / 2, ch);
      redraw();
      return;
    }
    const ext = contentExtent(p.mode, sp, cd);
    const pad = 32;
    const zoom = Math.max(
      1e-3,
      Math.min((cw - pad * 2) / ext.w, (ch - pad * 2) / ext.h)
    );
    viewRef.current = {
      zoom,
      ox: ext.w / 2 - cw / 2 / zoom,
      oy: ext.h / 2 - ch / 2 / zoom
    };
    redraw();
  }, [redraw]);

  useImperativeHandle(ref, () => ({
    fit,
    zoomBy: (factor: number) => {
      const v = viewRef.current;
      const { w, h } = sizeRef.current;
      const cx = v.ox + w / 2 / v.zoom;
      const cy = v.oy + h / 2 / v.zoom;
      const zoom = Math.min(64, Math.max(1e-3, v.zoom * factor));
      viewRef.current = {
        zoom,
        ox: cx - w / 2 / zoom,
        oy: cy - h / 2 / zoom
      };
      redraw();
    }
  }));

  // Re-fit when the content identity, a box's shape (a type turned a
  // quarter turn) or the mode changes (stable string key).
  const sizeKey = (v: CellView | null) => {
    const b = boxOf(v);
    return b ? `${b.w}x${b.h}` : "-";
  };
  const fitKey = `${mode}|${specimen?.cell?.id ?? specimen?.cellType?.id ?? "-"}|${
    candidate?.cell?.id ?? "-"
  }|${sizeKey(specimen)}|${sizeKey(candidate)}`;
  const fitKeyRef = useRef("");
  useEffect(() => {
    if (fitKey !== fitKeyRef.current) {
      fitKeyRef.current = fitKey;
      fit();
    }
  }, [fitKey, fit]);

  // ── Resize observer (stable: subscribes once) ──────────────────────
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const ro = new ResizeObserver(() => {
      const r = host.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        const first = sizeRef.current.w === 1 && sizeRef.current.h === 1;
        sizeRef.current = { w: r.width, h: r.height };
        if (first) fit();
        else redraw();
      }
    });
    ro.observe(host);
    return () => ro.disconnect();
  }, [fit, redraw]);

  // ── Keyboard (space = pan modifier) ─────────────────────────────────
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

  // ── Overlay layer changes → redraw ───────────────────────────────
  useEffect(() => {
    return useOverlayLayers.subscribe(redraw);
  }, [redraw]);

  // Theme switch repaints all chrome from the cached snapshot.
  useEffect(() => subscribeWorkspaceTheme(redraw), [redraw]);

  // ── Draw ───────────────────────────────────────────────────────────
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
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const sp = boxOf(specimen);
    const cd = boxOf(candidate);
    const previewFrames: Partial<Record<MergePreviewSide, MergePhotoFrame>> | undefined = preview ? {} : undefined;
    const recordPhoto = (view: CellView, box: { w: number; h: number }, origin: Point, scale = 1) => {
      if (!previewFrames) return;
      const align = view.align;
      const member = align?.member;
      const photo: MergePhotoSource | undefined = member
        ? { source: member.cell, cell: member.cell, ratio: member.scale }
        : view.cell
          ? { source: view.cell, cell: view.cell, ratio: 1 }
          : view.photoSource;
      if (!photo) return;
      const side = view === specimen ? "specimen" : "candidate";
      previewFrames[side] = {
        ...photo,
        origin,
        box,
        sourceBox: align ? { w: align.cellType.cropRect.width, h: align.cellType.cropRect.height } : box,
        warp: align || !view.cell ? undefined : warpOf(view.cell),
        align: align ? { orientation: align.orient, dx: align.dx, dy: align.dy, scale } : undefined
      };
    };

    const mkBounds = (zoom: number): TileBounds => ({
      size: 0,
      i: 0,
      j: 0,
      world: { x: 0, y: 0, width: 0, height: 0 },
      dpr,
      zoom
    });

    // Place the world transform for a pane offset `pxX` css px from the left.
    const setWorld = (view: View, pxX: number) => {
      ctx.setTransform(
        dpr * view.zoom,
        0,
        0,
        dpr * view.zoom,
        (pxX - view.ox * view.zoom) * dpr,
        -view.oy * view.zoom * dpr
      );
    };

    /** A whole-type candidate, lined up in the specimen's `box`. */
    const drawAligned = (
      view: CellView,
      a: TypeAlignView,
      box: { w: number; h: number },
      originX: number,
      originY: number,
      alpha: number,
      live: { dx: number; dy: number; scale?: number },
      zoom: number,
      composite: GlobalCompositeOperation
    ) => {
      const cw = a.cellType.cropRect.width;
      const ch = a.cellType.cropRect.height;
      const img = getImage(view.imageUrl);
      const m = a.member;
      // The instance's footprint on its own die, in that die's pixels.
      const region =
        !img && m
          ? dieRegion(
              m.die,
              cellFootprint(m.cell, {
                cropRect: { x: 0, y: 0, width: cw / m.scale, height: ch / m.scale }
              }),
              zoom * dpr * m.scale,
              redraw
            )
          : null;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(originX + live.dx, originY + live.dy);
      ctx.globalCompositeOperation = composite;
      ctx.imageSmoothingEnabled = zoom < 3;
      // Specimen frame → the candidate's canonical frame.
      ctx.translate(box.w / 2 + a.dx, box.h / 2 + a.dy);
      ctx.rotate((a.orient.rotation * Math.PI) / 180);
      ctx.scale(a.orient.flippedH ? -1 : 1, a.orient.flippedV ? -1 : 1);
      // A corner drag in flight scales it about its centre.
      if (live.scale) ctx.scale(live.scale, live.scale);
      ctx.translate(-cw / 2, -ch / 2);
      if (img) {
        ctx.drawImage(img, 0, 0, cw, ch);
      } else if (region && m) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, cw, ch);
        ctx.clip();
        ctx.scale(m.scale, m.scale);
        enterCellDieFrame(ctx, m.cell, cw / m.scale, ch / m.scale);
        const r = region.rect;
        ctx.drawImage(region.canvas, r.x, r.y, r.width, r.height);
        ctx.restore();
      } else if (composite === "source-over") {
        ctx.fillStyle = theme.gridMinor;
        ctx.fillRect(0, 0, cw, ch);
      }
      ctx.globalCompositeOperation = "source-over";
      if (showAnno) drawCellLayers(ctx, a.cellType.layers, mkBounds(zoom), { outline: false });
      // Its own box, dashed (the specimen's gets the usual outline).
      ctx.globalAlpha = 1;
      ctx.strokeStyle = theme.hoverIndicator;
      ctx.lineWidth = 1 / zoom;
      ctx.setLineDash([4 / zoom, 3 / zoom]);
      ctx.strokeRect(0, 0, cw, ch);
      ctx.restore();
    };

    const drawCell = (
      view: CellView,
      box: { w: number; h: number },
      originX: number,
      originY: number,
      alpha: number,
      live: { dx: number; dy: number; scale?: number },
      zoom: number,
      composite: GlobalCompositeOperation = "source-over"
    ) => {
      if (view.align) {
        recordPhoto(view, box, { x: originX + live.dx, y: originY + live.dy }, live.scale);
        drawAligned(view, view.align, box, originX, originY, alpha, live, zoom, composite);
        return;
      }
      const { img, offset: pendingOffset } = resolveImg(view);
      // `pendingOffset` is the canonical-canvas delta accumulated by a
      // drag-align commit whose fresh crop hasn't arrived yet. Composed
      // additively with the in-progress `live` offset so the user sees the
      // cell at exactly the position they dragged it to throughout the
      // commit → load → swap cycle.
      const effDx = live.dx + pendingOffset.dx;
      const effDy = live.dy + pendingOffset.dy;
      recordPhoto(view, box, { x: originX + effDx, y: originY + effDy });
      // Local frame = the cell type's frame (box at 0,0): the die crop is
      // un-oriented into it, so every instance shows upright like its type.
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(originX + effDx, originY + effDy);
      ctx.globalCompositeOperation = composite;
      const warp = warpOf(view.cell);
      if (img) {
        ctx.imageSmoothingEnabled = zoom < 3;
        drawWarped(ctx, warp, box, () => drawCellCrop(ctx, img, view.cell, box));
      } else if (composite === "source-over") {
        ctx.fillStyle = theme.gridMinor;
        ctx.fillRect(0, 0, box.w, box.h);
      }
      // Annotations + outline always composite normally on top of the image.
      ctx.globalCompositeOperation = "source-over";
      if (showAnno) {
        // Merge-cells compares two cell crops side-by-side; outlining each
        // little shape muddies that visual diff. Keep the translucent fills,
        // skip the strokes — the RE page keeps both for individual editing.
        drawCellLayers(ctx, view.cellType?.layers, mkBounds(zoom), {
          outline: false
        });
      }
      // ML via overlay. Drawn in die-coord space (translated so the cell's
      // die origin sits at the local frame's origin) so vias stay pinned to
      // the underlying image features and visibly move with a live drag.
      if (showMlVias && view.mlVias && view.cell) {
        const { cell, mlVias } = view;
        drawWarped(ctx, warp, box, () => {
          ctx.save();
          ctx.transform(...dieToTypeMatrix(cell, box.w, box.h));
          drawMlVias(ctx, mlVias, cell.x, cell.y, zoom);
          ctx.restore();
        });
      }
      // Box outline (in the type's own color when it has one).
      ctx.globalAlpha = 1;
      ctx.strokeStyle = outlineColor(view.cellType, theme);
      ctx.lineWidth = 1 / zoom;
      ctx.strokeRect(0, 0, box.w, box.h);
      ctx.restore();
    };

    const v = viewRef.current;
    if (mode === "multi") {
      // Every enabled instance of the type, oriented into the canonical frame
      // and summed with "lighter" at alpha 1/N — i.e. each contributes
      // 100/N %, so the result is the per-pixel mean of the stack. Aligned
      // features stay sharp; misaligned instances show up as ghosting.
      setWorld(v, 0);
      const views = multi ?? [];
      const n = views.length;
      if (sp && n > 0) {
        for (const cv of views) {
          const img = getImage(cv.imageUrl);
          if (!img) continue;
          ctx.save();
          ctx.globalCompositeOperation = "lighter";
          ctx.globalAlpha = 1 / n;
          ctx.imageSmoothingEnabled = v.zoom < 3;
          drawWarped(ctx, warpOf(cv.cell), sp, () => drawCellCrop(ctx, img, cv.cell, sp));
          ctx.restore();
        }
      }
      // Annotations + outline once, in the type frame.
      if (sp && specimen) {
        ctx.save();
        if (showAnno) {
          drawCellLayers(ctx, specimen.cellType?.layers, mkBounds(v.zoom), {
            outline: false
          });
        }
        ctx.strokeStyle = outlineColor(specimen.cellType, theme);
        ctx.lineWidth = 1 / v.zoom;
        ctx.strokeRect(0, 0, sp.w, sp.h);
        ctx.restore();
      }
    } else if (mode === "sxs") {
      // Two independent panes: specimen left, candidate right. Each clipped
      // to its half, each with its own pan/zoom view.
      const half = cw / 2;
      const drawPane = (
        pxX: number,
        pw: number,
        view: View,
        cell: CellView | null,
        box: { w: number; h: number } | null
      ) => {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.beginPath();
        ctx.rect(
          Math.round(pxX * dpr),
          0,
          Math.round(pw * dpr),
          Math.round(ch * dpr)
        );
        ctx.clip();
        setWorld(view, pxX);
        if (cell && box)
          drawCell(cell, box, 0, 0, 1, { dx: 0, dy: 0 }, view.zoom);
        ctx.restore();
      };
      // Same shared view in both panes → linked pan/zoom.
      // Candidate on the left, target/specimen on the right.
      drawPane(0, half, v, candidate, cd);
      drawPane(half, cw - half, v, specimen, sp);
    } else {
      // Stacked / single layout. overlay+diff draw both (diff with the
      // "difference" blend — black where they agree, bright where they
      // disagree); specimen / candidate draw just one.
      setWorld(v, 0);
      const drag = dragRef.current;
      const live =
        drag && drag.kind === "align"
          ? {
              dx: drag.dx / v.zoom,
              dy: drag.dy / v.zoom
            }
          : { dx: 0, dy: 0, scale: drag?.kind === "scale" ? drag.factor : undefined };
      const ext = contentExtent(mode, sp, cd);
      const showSpecimen = mode !== "candidate";
      const showCandidate = mode !== "specimen";
      if (showSpecimen && sp && specimen)
        drawCell(
          specimen,
          sp,
          (ext.w - sp.w) / 2,
          (ext.h - sp.h) / 2,
          1,
          { dx: 0, dy: 0 },
          v.zoom
        );
      if (showCandidate && cd && candidate)
        drawCell(
          candidate,
          cd,
          (ext.w - cd.w) / 2,
          (ext.h - cd.h) / 2,
          mode === "diff" ? 1 : mode === "overlay" ? opacity : 1,
          live,
          v.zoom,
          mode === "diff" ? "difference" : "source-over"
        );
      // Scale handles on a type candidate whose pixels come from another die.
      const handles = showCandidate && (!drag || drag.kind === "scale") ? scalableBox() : null;
      if (handles) {
        const f = drag?.kind === "scale" ? (drag.factor ?? 1) : 1;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.globalAlpha = 1;
        ctx.fillStyle = theme.selectionHandle;
        ctx.strokeStyle = theme.selectionOutline;
        ctx.lineWidth = 1.5;
        for (const c of handles.corners) {
          const x = handles.centre.x + (c.x - handles.centre.x) * f;
          const y = handles.centre.y + (c.y - handles.centre.y) * f;
          ctx.beginPath();
          ctx.rect(x - HANDLE_PX / 2, y - HANDLE_PX / 2, HANDLE_PX, HANDLE_PX);
          ctx.fill();
          ctx.stroke();
        }
      }
    }

    // ── Overlay images ───────────────────────────────────────────
    // Draw non-hidden overlay images at their world offset, composited
    // on top of the cell renders as a semi-transparent background.
    // Only in non-sxs modes (sxs has two independent panes).
    if (mode !== "sxs") {
      setWorld(v, 0);
      const overlayLayerList = useOverlayLayers.getState().layers;
      for (const entry of overlayLayerList) {
        if (!entry.image || entry.hidden || entry.opacity <= 0) continue;
        const img = entry.image;
        ctx.save();
        ctx.globalAlpha = entry.opacity;
        ctx.drawImage(
          img,
          entry.offsetX,
          entry.offsetY,
          img.naturalWidth,
          img.naturalHeight
        );
        ctx.restore();
      }
    }

    // ── Stretch lines + handles (candidate frame, on top) ─────────────
    if (preview && previewFrames) {
      const extent = contentExtent(mode, sp, cd);
      if (!previewFrames.specimen && specimen && sp) {
        recordPhoto(specimen, sp, { x: (extent.w - sp.w) / 2, y: (extent.h - sp.h) / 2 });
      }
      if (!previewFrames.candidate && candidate && cd) {
        recordPhoto(candidate, cd, { x: (extent.w - cd.w) / 2, y: (extent.h - cd.h) / 2 });
      }
      preview.snapshot.set({
        origin: { x: v.ox, y: v.oy },
        center: { x: v.ox + cw / (mode === "sxs" ? 4 : 2) / v.zoom, y: v.oy + ch / 2 / v.zoom },
        zoom: v.zoom,
        halfWidth: mode === "sxs" ? cw / 2 : null,
        frames: previewFrames
      });
    }

    const frame = warpFrame();
    if (warpOn && frame && candidate?.cell) {
      setWorld(v, 0);
      ctx.save();
      ctx.translate(frame.ox, frame.oy);
      drawWarpHandles(ctx, warpOf(candidate.cell), frame.box, v.zoom, warpRef.current, theme);
      ctx.restore();
    }
  });

  /** Candidate type frame origin (world) + box while stretch editing applies. */
  const warpFrame = useCallback((): { ox: number; oy: number; box: { w: number; h: number } } | null => {
    const p = propsRef.current;
    if (!warpEditableMode(p.mode) || !p.candidate?.cell) return null;
    const cd = boxOf(p.candidate);
    if (!cd) return null;
    const ext = contentExtent(p.mode, boxOf(p.specimen), cd);
    return { ox: (ext.w - cd.w) / 2, oy: (ext.h - cd.h) / 2, box: cd };
  }, []);

  /** Pointer → candidate type-frame point. */
  const toCandidateLocal = useCallback(
    (clientX: number, clientY: number) => {
      const canvas = canvasRef.current;
      const frame = warpFrame();
      if (!canvas || !frame) return null;
      const r = canvas.getBoundingClientRect();
      const v = viewRef.current;
      return {
        x: v.ox + (clientX - r.left) / v.zoom - frame.ox,
        y: v.oy + (clientY - r.top) / v.zoom - frame.oy,
        frame
      };
    },
    [warpFrame]
  );

  /** Stretch line / edge under the pointer, nearest first. */
  const hitWarpKnot = useCallback(
    (clientX: number, clientY: number): { axis: WarpAxis; index: number } | null => {
      const cell = propsRef.current.candidate?.cell;
      const l = toCandidateLocal(clientX, clientY);
      if (!cell || !l) return null;
      const zoom = viewRef.current.zoom;
      const tol = WARP_HIT_PX / zoom;
      const reach = WARP_HANDLE_OUT_PX / zoom + tol;
      const warp = warpOf(cell);
      let best: { axis: WarpAxis; index: number; d: number } | null = null;
      const xs = axisKnots(warp?.x, l.frame.box.w);
      const ys = axisKnots(warp?.y, l.frame.box.h);
      const yLo = Math.min(ys[0].dst, 0) - reach;
      const yHi = Math.max(ys[ys.length - 1].dst, l.frame.box.h) + reach;
      const xLo = Math.min(xs[0].dst, 0) - reach;
      const xHi = Math.max(xs[xs.length - 1].dst, l.frame.box.w) + reach;
      if (l.y >= yLo && l.y <= yHi)
        xs.forEach((k, index) => {
          const d = Math.abs(l.x - k.dst);
          if (d <= tol && (!best || d < best.d)) best = { axis: "x", index, d };
        });
      if (l.x >= xLo && l.x <= xHi)
        ys.forEach((k, index) => {
          const d = Math.abs(l.y - k.dst);
          if (d <= tol && (!best || d < best.d)) best = { axis: "y", index, d };
        });
      const b = best as { axis: WarpAxis; index: number; d: number } | null;
      return b ? { axis: b.axis, index: b.index } : null;
    },
    [toCandidateLocal, warpOf]
  );

  /** Hand a finished stretch to the page (skipping no-ops). */
  const commitWarp = useCallback((next: CellWarp | undefined) => {
    const p = propsRef.current;
    const cell = p.candidate?.cell;
    if (!cell || !p.onWarp) return;
    const norm = normalizeWarp(next);
    if (JSON.stringify(norm ?? null) === JSON.stringify(cell.warp ?? null)) return;
    pendingWarpRef.current = { cellId: cell.id, base: cell.warp, warp: norm };
    p.onWarp(norm);
  }, []);

  // ── Pointer interaction ────────────────────────────────────────────
  const onPointerDown = (e: React.PointerEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    const v = viewRef.current;
    const panMode = spaceRef.current || e.button === 1 || e.button === 2;
    // Stretch editing: grab a line / edge, else start drawing a new line.
    if (warpOn && !panMode && e.button === 0) {
      const cell = propsRef.current.candidate?.cell ?? null;
      const hit = hitWarpKnot(e.clientX, e.clientY);
      const l = toCandidateLocal(e.clientX, e.clientY);
      if (hit) {
        const base = warpOf(cell);
        warpRef.current = { kind: "knot", axis: hit.axis, index: hit.index, warp: base, base };
      } else if (l) {
        warpRef.current = { kind: "line", sx: e.clientX, sy: e.clientY, start: { x: l.x, y: l.y }, axis: null };
      }
      redraw();
      return;
    }
    // Aligning is single-view only (you need the specimen behind the
    // candidate to judge it); side-by-side just pans the shared view.
    const m = propsRef.current.mode;
    const canAlign =
      m !== "sxs" &&
      m !== "multi" &&
      !!propsRef.current.candidate &&
      m !== "specimen";
    // A corner handle of a scalable type candidate: scale it.
    const rect = canvas.getBoundingClientRect();
    const grab = !panMode && canAlign ? handleAt(e.clientX - rect.left, e.clientY - rect.top) : null;
    dragRef.current = {
      kind: grab ? "scale" : panMode || !canAlign ? "pan" : "align",
      sx: e.clientX,
      sy: e.clientY,
      startOx: v.ox,
      startOy: v.oy,
      dx: 0,
      dy: 0,
      ...(grab ? { centre: grab.centre, corner: grab.corner, factor: 1 } : {})
    };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (preview) {
      const rect = e.currentTarget.getBoundingClientRect();
      preview.pointer.set({ x: e.clientX - rect.left, y: e.clientY - rect.top });
    }
    const g = warpRef.current;
    if (g) {
      if (g.kind === "knot") {
        const l = toCandidateLocal(e.clientX, e.clientY);
        if (l) {
          const size = g.axis === "x" ? l.frame.box.w : l.frame.box.h;
          g.warp = moveWarpKnot(g.base, g.axis, g.index, g.axis === "x" ? l.x : l.y, size);
        }
      } else {
        const dx = e.clientX - g.sx;
        const dy = e.clientY - g.sy;
        // A stroke along x draws a horizontal line (splits y), and vice versa.
        g.axis =
          Math.hypot(dx, dy) < WARP_MIN_STROKE_PX ? null : Math.abs(dx) >= Math.abs(dy) ? "y" : "x";
      }
      redraw();
      return;
    }
    if (warpOn && !dragRef.current) {
      const hit = hitWarpKnot(e.clientX, e.clientY);
      const cur = hit ? (hit.axis === "x" ? "col-resize" : "row-resize") : null;
      if (cur !== hoverCursor) setHoverCursor(cur);
    }
    const d = dragRef.current;
    const canvas = canvasRef.current;
    if (!d) {
      // Hover over a scale handle → resize cursor.
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const over = handleAt(e.clientX - rect.left, e.clientY - rect.top)?.cursor ?? null;
      if (over !== overHandle) setOverHandle(over);
      return;
    }
    const v = viewRef.current;
    if (d.kind === "scale" && d.centre && d.corner && canvas) {
      // Uniform: the pointer projected onto the centre → corner diagonal.
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left - d.centre.x;
      const py = e.clientY - rect.top - d.centre.y;
      const kx = d.corner.x - d.centre.x;
      const ky = d.corner.y - d.centre.y;
      const len2 = kx * kx + ky * ky;
      d.factor = len2 > 0 ? Math.min(20, Math.max(0.05, (px * kx + py * ky) / len2)) : 1;
      redraw();
      return;
    }
    if (d.kind === "pan") {
      viewRef.current = {
        ...v,
        ox: d.startOx - (e.clientX - d.sx) / v.zoom,
        oy: d.startOy - (e.clientY - d.sy) / v.zoom
      };
    } else {
      d.dx = e.clientX - d.sx;
      d.dy = e.clientY - d.sy;
    }
    redraw();
  };
  const endDrag = (e: React.PointerEvent) => {
    const g = warpRef.current;
    if (g) {
      warpRef.current = null;
      canvasRef.current?.releasePointerCapture(e.pointerId);
      const cell = propsRef.current.candidate?.cell;
      const frame = warpFrame();
      if (e.type === "pointerup" && cell && frame) {
        if (g.kind === "knot") commitWarp(g.warp);
        else if (g.axis) {
          const size = g.axis === "x" ? frame.box.w : frame.box.h;
          const next = addWarpLine(warpOf(cell), g.axis, g.axis === "x" ? g.start.x : g.start.y, size);
          if (next) commitWarp(next);
        }
      }
      redraw();
      return;
    }
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    canvasRef.current?.releasePointerCapture(e.pointerId);
    if (d.kind === "scale") {
      if (d.factor && Math.abs(d.factor - 1) > 1e-4) propsRef.current.onScaleCandidate?.(d.factor);
      redraw();
      return;
    }
    if (d.kind === "align" && (d.dx !== 0 || d.dy !== 0)) {
      const v = viewRef.current;
      // Drag vector in screen-aligned world units.
      const wx = d.dx / v.zoom;
      const wy = d.dy / v.zoom;
      // A whole-type candidate moves in the specimen's frame directly.
      if (propsRef.current.candidate?.align) {
        propsRef.current.onAlignCanonical?.(wx, wy);
        redraw();
        return;
      }
      // The view is the type frame, showing the die crop through M⁻¹ (M =
      // the instance orientation). Shifting the shown content by Δ needs the
      // cell origin to move by δ = −M·Δ on the die.
      const o = propsRef.current.candidate?.cell
        ? orientOf(propsRef.current.candidate.cell)
        : { flippedH: false, flippedV: false, rotation: 0 as const };
      const m = applyOrientation({ x: wx, y: wy }, o, 0, 0);
      // Stash the canonical drag delta onto the candidate's cached image
      // BEFORE dispatching: the optimistic update fires next, switching the
      // `cellCropUrl` to one whose image isn't loaded yet — `resolveImg`
      // will fall back to this entry and translate by the pending offset
      // so the user sees the cell at exactly the dragged position until
      // the fresh crop arrives. Accumulates across rapid successive drags
      // (e.g. drag → release → drag again before the first crop lands).
      const cellId = propsRef.current.candidate?.cell?.id;
      if (cellId) {
        const state = lastImgByCellRef.current.get(cellId);
        if (state) {
          state.pendingOffset = {
            dx: state.pendingOffset.dx + wx,
            dy: state.pendingOffset.dy + wy
          };
        }
      }
      onAlign(-m.x, -m.y);
    }
    redraw();
  };
  // Wheel/trackpad: bound natively & non-passively (like the die viewer's
  // useCanvasGestures) so preventDefault actually suppresses the horizontal
  // overscroll back-swipe and the ctrl/⌘-wheel browser page zoom. Safari
  // pinch `gesture*` events are swallowed too.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const cssX = e.clientX - rect.left;
      const cssY = e.clientY - rect.top;
      const v = viewRef.current;
      // Cursor px relative to the pane the pointer is over (so zoom anchors
      // on the same cell-local point in the shared/linked view).
      const px = cssX - paneOffsetX(cssX);
      const py = cssY;
      if (e.ctrlKey || e.metaKey) {
        // Zoom about the cursor — shared view, so both panes follow.
        const wx = v.ox + px / v.zoom;
        const wy = v.oy + py / v.zoom;
        const zoom = Math.min(
          64,
          Math.max(1e-3, v.zoom * Math.exp(-e.deltaY * WHEEL_ZOOM_FACTOR))
        );
        viewRef.current = { zoom, ox: wx - px / zoom, oy: wy - py / zoom };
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
  }, [redraw, paneOffsetX]);

  const cursor: CSSProperties["cursor"] = spaceRef.current
    ? "grab"
    : overHandle
      ? `${overHandle}-resize`
    : warpOn
      ? hoverCursor ?? "crosshair"
    : mode === "sxs"
      ? "grab"
      : candidate && mode !== "specimen" && mode !== "multi"
        ? "move"
      : "default";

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
        style={{
          display: "block",
          cursor,
          touchAction: "none",
          overscrollBehavior: "none"
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerLeave={preview ? () => preview.pointer.set(null) : undefined}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={(e) => {
          // Double-click a line removes it; on a box edge, resets the edge.
          if (!warpOn) return;
          const hit = hitWarpKnot(e.clientX, e.clientY);
          const cell = propsRef.current.candidate?.cell;
          const frame = warpFrame();
          if (!hit || !cell || !frame) return;
          const size = hit.axis === "x" ? frame.box.w : frame.box.h;
          commitWarp(removeWarpKnot(warpOf(cell), hit.axis, hit.index, size));
          redraw();
        }}
        onContextMenu={(e) => e.preventDefault()}
      />
      {mode === "sxs" && (
        <>
          <PaneHeader side="left" tone="accent">
            {candidate?.cell
              ? `Candidate · cell ${candidate.cell.id.slice(0, 6)}`
              : "Candidate · —"}
          </PaneHeader>
          <PaneHeader side="right" tone="ok">
            {specimen?.cellType
              ? `Merge into · ${specimen.cellType.name}`
              : "Merge into · —"}
          </PaneHeader>
          <div
            style={{
              position: "absolute",
              top: 0,
              bottom: 0,
              left: "calc(50% - 1px)",
              width: 2,
              background: "var(--l2)",
              boxShadow: "0 0 0 1px rgba(0,0,0,0.4)",
              pointerEvents: "none"
            }}
          />
        </>
      )}
      {children}
      {!specimen && (
        <div
          className="m"
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "var(--canvas-muted)",
            fontSize: 11,
            letterSpacing: 0.5,
            pointerEvents: "none"
          }}
        >
          select a cell type to begin
        </div>
      )}
    </div>
  );
});

/** Screen px the line handles stick out past the box. */
const WARP_HANDLE_OUT_PX = 10;

/**
 * Stretch lines of the candidate in its type frame: every knot (box edges
 * included) as a line with a handle at both ends, the stretch factor of each
 * segment that isn't 1, and the line being drawn.
 */
function drawWarpHandles(
  ctx: CanvasRenderingContext2D,
  warp: CellWarp | undefined,
  box: { w: number; h: number },
  zoom: number,
  gesture: WarpGesture | null,
  theme: WorkspaceTheme
): void {
  const px = 1 / zoom;
  const out = WARP_HANDLE_OUT_PX * px;
  const hs = 3.5 * px;
  const xs = axisKnots(warp?.x, box.w);
  const ys = axisKnots(warp?.y, box.h);
  const top = Math.min(0, ys[0].dst);
  const bottom = Math.max(box.h, ys[ys.length - 1].dst);
  const left = Math.min(0, xs[0].dst);
  const right = Math.max(box.w, xs[xs.length - 1].dst);
  const active = gesture?.kind === "knot" ? gesture : null;
  ctx.save();
  ctx.lineWidth = px;
  ctx.font = `${10 * px}px ui-monospace, monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const line = (x0: number, y0: number, x1: number, y1: number, edge: boolean, on: boolean) => {
    ctx.strokeStyle = theme.canvasGuide;
    ctx.globalAlpha = on ? 1 : edge ? 0.5 : 0.85;
    ctx.setLineDash(edge ? [] : [4 * px, 3 * px]);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = on ? theme.selectionHandle : theme.canvasGuide;
    for (const [hx, hy] of [[x0, y0], [x1, y1]]) ctx.fillRect(hx - hs, hy - hs, hs * 2, hs * 2);
  };
  xs.forEach((k, i) =>
    line(k.dst, top - out, k.dst, bottom + out, i === 0 || i === xs.length - 1, active?.axis === "x" && active.index === i)
  );
  ys.forEach((k, i) =>
    line(left - out, k.dst, right + out, k.dst, i === 0 || i === ys.length - 1, active?.axis === "y" && active.index === i)
  );
  // Stretch factor per segment, outside the box (above / left of it).
  ctx.globalAlpha = 1;
  const label = (text: string, x: number, y: number) => {
    const w = ctx.measureText(text).width + 6 * px;
    ctx.fillStyle = theme.dataLabelBg;
    ctx.fillRect(x - w / 2, y - 7 * px, w, 14 * px);
    ctx.fillStyle = theme.dataLabelText;
    ctx.fillText(text, x, y);
  };
  const fmt = (k: number) => `×${k.toFixed(3)}`;
  segmentScales(xs).forEach((k, i) => {
    if (Math.abs(k - 1) > 5e-4) label(fmt(k), (xs[i].dst + xs[i + 1].dst) / 2, top - out - 10 * px);
  });
  ctx.save();
  segmentScales(ys).forEach((k, i) => {
    if (Math.abs(k - 1) <= 5e-4) return;
    const y = (ys[i].dst + ys[i + 1].dst) / 2;
    ctx.save();
    ctx.translate(left - out - 10 * px, y);
    ctx.rotate(-Math.PI / 2);
    label(fmt(k), 0, 0);
    ctx.restore();
  });
  ctx.restore();
  // Line being drawn: full span, where it will land.
  if (gesture?.kind === "line" && gesture.axis) {
    ctx.globalAlpha = 0.9;
    ctx.strokeStyle = theme.selectionOutline;
    ctx.setLineDash([2 * px, 2 * px]);
    ctx.beginPath();
    if (gesture.axis === "x") {
      ctx.moveTo(gesture.start.x, top - out);
      ctx.lineTo(gesture.start.x, bottom + out);
    } else {
      ctx.moveTo(left - out, gesture.start.y);
      ctx.lineTo(right + out, gesture.start.y);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function outlineColor(ct: CellType | null, theme: WorkspaceTheme): string {
  return ct?.color ? withAlpha(ct.color, 0.8) : theme.selectionOutline;
}

/** Screen-px sizes for the ML-via markers — kept constant on screen by
 *  dividing by zoom so they stay legible at every magnification. */
const ML_POINT_VIA_PX = 3;
const ML_IRREGULAR_STROKE_PX = 1;
/** Drop point-vias whose score is below this — the server already filters
 *  by `threshold` but at the merge canvas we want only obvious hits. */
const ML_MIN_SCORE = 0.5;

/**
 * Paint ML via predictions inside the current cell-local frame. The caller
 * has already placed the transform such that (0, 0) is the cell's image
 * top-left at die coords (`cell.x, cell.y`); we translate by `(-cellX, -cellY)`
 * inside our own save/restore so the helper can iterate the raw die-coord
 * predictions without modifying caller state.
 */
function drawMlVias(
  ctx: CanvasRenderingContext2D,
  vias: MLPrediction,
  cellX: number,
  cellY: number,
  zoom: number
): void {
  ctx.save();
  ctx.translate(-cellX, -cellY);
  // Point vias: filled green dot with a thin opaque ring for pop against
  // dark imagery. Score gates suppress weak detections.
  const r = ML_POINT_VIA_PX / zoom;
  ctx.fillStyle = COLOR_VIA;
  ctx.strokeStyle = COLOR_VIA;
  ctx.lineWidth = ML_IRREGULAR_STROKE_PX / zoom;
  for (const v of vias.pointVias) {
    if (v.score < ML_MIN_SCORE) continue;
    ctx.beginPath();
    ctx.arc(v.x, v.y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  // Irregular vias: bbox outline + translucent fill.
  ctx.fillStyle = COLOR_VIA_FILL;
  for (const reg of vias.irregularVias) {
    if (reg.score < ML_MIN_SCORE) continue;
    const [x, y, w, h] = reg.bbox;
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
  }
  ctx.restore();
}

/** Floating label at the top of one side-by-side pane. */
function PaneHeader({
  side,
  tone,
  children
}: {
  side: "left" | "right";
  tone: "ok" | "accent";
  children: React.ReactNode;
}) {
  return (
    <div
      style={{
        position: "absolute",
        top: 8,
        left: side === "left" ? 0 : "50%",
        width: "50%",
        display: "flex",
        justifyContent: "center",
        pointerEvents: "none"
      }}
    >
      <span
        className="m"
        style={{
          fontSize: 10.5,
          fontWeight: 600,
          color: tone === "ok" ? "var(--ok)" : "var(--accent)",
          background: "rgba(20,20,18,0.78)",
          border: "1px solid var(--l2)",
          borderRadius: 4,
          padding: "3px 8px",
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
          maxWidth: "92%"
        }}
      >
        {children}
      </span>
    </div>
  );
}
