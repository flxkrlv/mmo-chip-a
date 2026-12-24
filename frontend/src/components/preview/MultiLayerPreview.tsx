import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { DieMetadata } from "shared";
import { fetchOverlayImageList } from "../../api/overlayImages";
import { useOverlayLayers } from "../../state/overlayLayers";
import { usePreferences, type OverlayLayerPersistedSettings } from "../../state/preferences";
import { diePyramid, forgetRegionListener, imageRegion, type RegionPyramid } from "../../renderer/dieRegion";
import type { Point } from "../../lib/geometry";

export interface PreviewCamera {
  center: Point;
  cursor: Point | null;
  zoom: number;
}

export interface PreviewContext {
  id: string;
  label: string;
  die: DieMetadata | null;
  getCamera: () => PreviewCamera | null;
  subscribe: (callback: () => void) => () => void;
}

interface Photo {
  id: string;
  name: string;
  offset: Point;
  pyramid?: RegionPyramid;
  image?: HTMLImageElement;
  legacy?: { url: string; width: number; height: number };
}

const NO_SETTINGS: Record<string, OverlayLayerPersistedSettings> = {};
const MAX_PANES = 3;
const MAX_BITMAP_SIDE = 512;
const ZERO = { x: 0, y: 0 };

function usePhotos(die: DieMetadata | null, currentDieId: string): Photo[] {
  const dieId = die?.id;
  const local = dieId === currentDieId;
  const layers = useOverlayLayers((s) => s.layers);
  const settings = usePreferences((s) => s.overlayLayerSettings[dieId ?? ""] ?? NO_SETTINGS);
  const remote = useQuery({
    queryKey: ["preview-overlay-images", dieId],
    queryFn: () => fetchOverlayImageList(dieId!),
    enabled: !!dieId && !local,
    staleTime: 30_000
  });
  return useMemo(() => {
    if (!die) return [];
    const photos: Photo[] = [{
      id: "base",
      name: die.originalFilename || die.name,
      offset: ZERO,
      pyramid: diePyramid(die)
    }];
    const folder = `/api/dies/${encodeURIComponent(die.id)}/overlay-images`;
    if (local) {
      for (const entry of layers) {
        const offset = { x: entry.offsetX, y: entry.offsetY };
        const source = entry.source;
        if (source?.ready && source.levels.length) {
          const url = `${folder}/${encodeURIComponent(source.id)}/tiles`;
          photos.push({
            id: `overlay:${source.id}`, name: entry.name, offset,
            pyramid: { ...source, key: url, tileUrl: (z, x, y) => `${url}/${z}/${x}/${y}` }
          });
        } else if (entry.image) {
          photos.push({
            id: `overlay:${entry.serverFilename ?? entry.id}`, name: entry.name,
            offset, image: entry.image
          });
        }
      }
    } else {
      for (const source of remote.data?.images ?? []) {
        const saved = settings[source.id];
        const offset = { x: saved?.offsetX ?? 0, y: saved?.offsetY ?? 0 };
        const photo = { id: `overlay:${source.id}`, name: saved?.name ?? source.name, offset };
        const url = `${folder}/${encodeURIComponent(source.id)}`;
        if (source.ready && source.levels.length) {
          photos.push({
            ...photo, pyramid: { ...source, key: url, tileUrl: (z, x, y) => `${url}/tiles/${z}/${x}/${y}` }
          });
        } else if (source.legacy && source.width > 0 && source.height > 0) {
          photos.push({ ...photo, legacy: { url: `${url}/original`, width: source.width, height: source.height } });
        }
      }
    }
    return photos;
  }, [die, layers, local, remote.data, settings]);
}

export function PreviewToggle({ open, onClick }: { open: boolean; onClick: () => void }) {
  return (
    <button type="button" className={`chip preview-toggle${open ? " on" : ""}`} aria-pressed={open} onClick={onClick}>
      Multi-layer Preview
    </button>
  );
}

export function MultiLayerPreview({
  contexts, currentDieId, onClose
}: {
  contexts: PreviewContext[];
  currentDieId: string;
  onClose: () => void;
}) {
  const [panes, setPanes] = useState([0, 1]);
  const nextId = useRef(2);
  const [syncZoom, setSyncZoom] = useState(true);
  return (
    <aside aria-label="Multi-layer Preview" style={{ background: "var(--card)", borderTop: "1px solid var(--l2)", flexShrink: 0 }}>
      <div className="ph row" style={{ gap: 8, flexWrap: "wrap" }}>
        <span className="u">Multi-layer Preview</span>
        <label className="check"><input type="checkbox" checked={syncZoom} onChange={(e) => setSyncZoom(e.target.checked)} /> Sync zoom</label>
        <button type="button" className="btn ghost" disabled={panes.length >= MAX_PANES} onClick={() => {
          const id = nextId.current++;
          setPanes((list) => [...list, id]);
        }}>Add view</button>
        <button type="button" className="btn ghost" onClick={onClose}>Close</button>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: `repeat(${panes.length}, minmax(0, 1fr))`, gap: 4, padding: 4 }}>
        {panes.map((id) => (
          <PreviewPane
            key={id}
            contexts={contexts}
            currentDieId={currentDieId}
            alternate={id > 0}
            syncZoom={syncZoom}
            onRemove={panes.length > 1 ? () => setPanes((list) => list.filter((pane) => pane !== id)) : undefined}
          />
        ))}
      </div>
    </aside>
  );
}

function PreviewPane({
  contexts, currentDieId, alternate, syncZoom, onRemove
}: {
  contexts: PreviewContext[];
  currentDieId: string;
  alternate: boolean;
  syncZoom: boolean;
  onRemove?: () => void;
}) {
  const [contextId, setContextId] = useState(() => contexts[alternate && contexts.length > 1 ? 1 : 0].id);
  const context = contexts.find((entry) => entry.id === contextId) ?? contexts[0];
  const photos = usePhotos(context.die, currentDieId);
  const [photoId, setPhotoId] = useState<string | null>(null);
  const photo = photoId === null
    ? photos[alternate && photos.length > 1 ? 1 : 0]
    : photos.find((entry) => entry.id === photoId) ?? photos[0];
  const [manualZoom, setManualZoom] = useState(1);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const crossRef = useRef<HTMLSpanElement>(null);
  const scratchRef = useRef<HTMLCanvasElement | null>(null);
  const lastZoom = useRef(1);

  useEffect(() => {
    const canvas = canvasRef.current;
    const cross = crossRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !cross || !ctx) return;
    let raf = 0;
    let lastImageKey = "";
    let legacy: HTMLImageElement | undefined;
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(paint);
    };
    const imageChanged = () => {
      lastImageKey = "";
      schedule();
    };
    const paint = () => {
      raf = 0;
      const camera = context.getCamera();
      const { clientWidth: width, clientHeight: height } = canvas;
      if (!width || !height) return;
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_BITMAP_SIDE / Math.max(width, height));
      const backingW = Math.max(1, Math.round(width * dpr));
      const backingH = Math.max(1, Math.round(height * dpr));
      if (canvas.width !== backingW || canvas.height !== backingH) {
        canvas.width = backingW;
        canvas.height = backingH;
        lastImageKey = "";
      }
      if (!camera || !photo) {
        ctx.clearRect(0, 0, backingW, backingH);
        cross.hidden = true;
        lastImageKey = "";
        return;
      }
      const zoom = syncZoom ? camera.zoom : manualZoom;
      lastZoom.current = zoom;
      const left = camera.center.x - width / (2 * zoom);
      const top = camera.center.y - height / (2 * zoom);
      const pointer = camera.cursor ?? camera.center;
      const px = (pointer.x - left) * zoom;
      const py = (pointer.y - top) * zoom;
      cross.hidden = px < 0 || px >= width || py < 0 || py >= height;
      cross.style.transform = `translate(${px}px, ${py}px)`;

      const imageKey = `${left}:${top}:${zoom}:${width}:${height}`;
      if (imageKey === lastImageKey) return;
      lastImageKey = imageKey;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, backingW, backingH);
      ctx.setTransform(zoom * dpr, 0, 0, zoom * dpr, (photo.offset.x - left) * zoom * dpr, (photo.offset.y - top) * zoom * dpr);
      ctx.imageSmoothingEnabled = zoom < 3;
      if (photo.pyramid) {
        forgetRegionListener(imageChanged);
        const region = imageRegion(photo.pyramid, {
          x: left - photo.offset.x, y: top - photo.offset.y,
          width: width / zoom, height: height / zoom
        }, zoom * dpr, imageChanged, (scratchRef.current ??= document.createElement("canvas")));
        if (region) {
          const { x, y, width: w, height: h } = region.rect;
          ctx.drawImage(region.canvas, x, y, w, h);
        }
      } else if (photo.image) {
        ctx.drawImage(photo.image, 0, 0);
      } else if (legacy?.complete && legacy.naturalWidth && photo.legacy) {
        ctx.drawImage(legacy, 0, 0, photo.legacy.width, photo.legacy.height);
      }
      ctx.resetTransform();
    };
    if (photo?.legacy) {
      legacy = new Image();
      legacy.decoding = "async";
      legacy.fetchPriority = "low";
      legacy.onload = imageChanged;
      legacy.src = photo.legacy.url;
    }
    const size = new ResizeObserver(schedule);
    size.observe(canvas);
    const unsubscribe = context.subscribe(schedule);
    schedule();
    return () => {
      unsubscribe();
      size.disconnect();
      cancelAnimationFrame(raf);
      forgetRegionListener(imageChanged);
      if (legacy) legacy.onload = null;
    };
  }, [context, photo, syncZoom, manualZoom]);

  useEffect(() => {
    if (!syncZoom) setManualZoom(lastZoom.current);
  }, [syncZoom]);

  return (
    <section style={{ border: "1px solid var(--l2)", minWidth: 0 }}>
      <div className="row" style={{ gap: 4, padding: 3, flexWrap: "wrap" }}>
        {contexts.length > 1 && (
          <select aria-label="Preview cell" value={context.id} onChange={(e) => { setContextId(e.target.value); setPhotoId(null); }}>
            {contexts.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
          </select>
        )}
        <select aria-label="Preview photo" style={{ flex: "1 1 5em", minWidth: 0, maxWidth: "100%" }} value={photo?.id ?? ""} onChange={(e) => setPhotoId(e.target.value)}>
          {!photo && <option value="">No source photo</option>}
          {photos.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
        </select>
        {!syncZoom && (
          <>
            <button type="button" className="btn ghost" aria-label="Zoom preview out" onClick={() => setManualZoom((z) => Math.max(0.001, z / 1.4))}>−</button>
            <button type="button" className="btn ghost" aria-label="Zoom preview in" onClick={() => setManualZoom((z) => Math.min(64, z * 1.4))}>+</button>
          </>
        )}
        {onRemove && <button type="button" className="btn ghost" aria-label="Remove preview" onClick={onRemove}>×</button>}
      </div>
      <div style={{ position: "relative", height: "clamp(72px, 20vh, 185px)", overflow: "hidden", background: "var(--canvas-bg)" }}>
        <canvas aria-label={`${context.label} preview`} ref={canvasRef} style={{ display: "block", width: "100%", height: "100%" }} />
        <span ref={crossRef} hidden aria-hidden="true" style={{ position: "absolute", top: 0, left: 0, pointerEvents: "none" }}>
          <span style={{ position: "absolute", left: -9, top: -1, width: 19, height: 2, background: "var(--canvas-crosshair)", boxShadow: "0 0 2px var(--data-label-stroke)" }} />
          <span style={{ position: "absolute", left: -1, top: -9, width: 2, height: 19, background: "var(--canvas-crosshair)", boxShadow: "0 0 2px var(--data-label-stroke)" }} />
        </span>
      </div>
    </section>
  );
}
