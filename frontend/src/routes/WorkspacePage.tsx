import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode
} from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import type { DieSummary } from "shared";
import type { ImageLibraryAsset, ImageLibraryScope } from "../api/imageLibrary";
import {
  libraryOriginalUrl,
  libraryPreviewUrl,
  libraryThumbnailUrl,
  listLibraryImages
} from "../api/imageLibrary";
import {
  autoRegisterWorkspace,
  cancelWorkspaceStitchJob,
  deleteWorkspaceSession,
  getWorkspaceStitchJob,
  listWorkspaceSessions,
  putWorkspaceSession,
  renderWorkspaceCopy,
  startWorkspaceStitch,
  type StitchJobView
} from "../api/imageWorkspace";
import { useDies } from "../api/dies";
import { useDialog } from "../components/Dialog";
import { NumberField } from "../components/NumberField";
import { ImagesWorkspaceTabs } from "../components/ImagesWorkspaceTabs";
import { AppShell } from "../components/shell/AppShell";
import { StatusBar } from "../components/shell/StatusBar";
import { useToast } from "../components/Toast";
import { useI18n } from "../i18n/useI18n";
import { Ic } from "../icons";
import { eventKey } from "../lib/hotkeys";
import { shouldIgnoreShortcut } from "../lib/keyboard";
import { usePageStatus } from "../lib/useUserStatus";
import { useSession } from "../state/session";
import {
  createWorkspaceHistory,
  nudgeTransform,
  pushWorkspaceHistory,
  redoWorkspaceHistory,
  undoWorkspaceHistory,
  type WorkspaceHistory
} from "../lib/workspaceHistory";
import {
  buildWorkspaceSessionSnapshot,
  drawRegistrationPreview,
  drawStitchPreview,
  fitTransformToReference,
  fitWorkspaceViewport,
  manualStitchItemTransform,
  panWorkspaceViewport,
  setManualStitchItem,
  stitchPreviewLayout,
  transformFromAutoResult,
  viewportToNative,
  zoomWorkspaceViewportAt,
  type DrawablePreviewImage,
  type WorkspaceViewport
} from "../lib/workspacePreview";
import { WorkspaceTileManager } from "../lib/workspaceTiles";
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
  WORKSPACE_DEFAULT_BACKGROUND,
  WORKSPACE_MAX_OUTPUT_EDGE,
  WORKSPACE_MAX_SCALE,
  WORKSPACE_MAX_SOURCES,
  WORKSPACE_MIN_SCALE,
  fitTransformFromControlPoints,
  identityTransform,
  invertTransform,
  normalizeStitchConfig,
  normalizeTransform,
  type WorkspaceAutoResult,
  type WorkspaceControlPoint,
  type WorkspaceMode,
  type WorkspacePoint,
  type WorkspaceSession,
  type WorkspaceSource,
  type WorkspaceStitchConfig,
  type WorkspaceTransform
} from "shared/imageWorkspace";

const MAX_CONTROL_POINTS = 512;
const LIBRARY_PAGE_LIMIT = 200;
const PREVIEW_FALLBACK_DIM = 512;
const GIZMO_ACCENT = "#4da3ff";
const GIZMO_PIVOT = "#ffc857";

type CanvasDrag =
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
      startPointer: WorkspacePoint;
      viewport: WorkspaceViewport;
    }
  | {
      kind: "pivot";
      pointerId: number;
      start: WorkspaceTransform;
      viewport: WorkspaceViewport;
    };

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

function sourceKeyOf(source: Pick<WorkspaceSource, "id" | "scope" | "assetId">): string {
  return `${source.id}:${source.scope}:${source.assetId}`;
}

function ProgressBar({ value, tone }: { value: number; tone: string }) {
  return (
    <div
      style={{
        height: 6,
        background: "var(--l1)",
        borderRadius: 3,
        overflow: "hidden",
        marginTop: 4
      }}
    >
      <div
        style={{
          height: "100%",
          width: `${Math.max(0, Math.min(100, value))}%`,
          background: tone,
          transition: "width 0.2s"
        }}
      />
    </div>
  );
}

export function WorkspacePage() {
  const [searchParams] = useSearchParams();
  const sessionDieId = useSession((s) => s.dieId);
  const dies = useDies();
  const dieId = searchParams.get("die") ?? sessionDieId ?? null;
  usePageStatus(dieId);

  if (!dieId) {
    return <ProjectGate dies={dies.data ?? []} loading={dies.isLoading} />;
  }
  const dieName = dies.data?.find((die) => die.id === dieId)?.name ?? null;
  return <WorkspaceEditor key={dieId} dieId={dieId} dieName={dieName} />;
}

function ProjectGate({ dies, loading }: { dies: DieSummary[]; loading: boolean }) {
  const navigate = useNavigate();
  const { t } = useI18n();
  return (
    <AppShell breadcrumb={t("workspace:breadcrumb")} meta={t("workspace:meta.noProject")}>
      <div style={{ flex: "1 1 auto", overflow: "auto", padding: "20px 24px 28px" }}>
        <div className="u" style={{ marginBottom: 6 }}>
          {t("workspace:gate.eyebrow")}
        </div>
        <div style={{ fontSize: 13, color: "var(--ink)", marginBottom: 4 }}>
          {t("workspace:gate.title")}
        </div>
        <div
          className="m"
          style={{ fontSize: 11, color: "var(--ink3)", marginBottom: 16, lineHeight: 1.6 }}
        >
          {t("workspace:gate.note")}
        </div>
        {loading && (
          <div className="m" style={{ fontSize: 11, color: "var(--ink3)" }}>
            {t("workspace:gate.loading")}
          </div>
        )}
        {!loading && dies.length === 0 && (
          <div className="m" style={{ fontSize: 11, color: "var(--ink3)" }}>
            {t("workspace:gate.empty")}
          </div>
        )}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))",
            gap: 10,
            maxWidth: 960
          }}
        >
          {dies.map((die) => (
            <button
              key={die.id}
              className="btn"
              onClick={() => navigate(`/workspace?die=${encodeURIComponent(die.id)}`)}
              style={{
                height: "auto",
                padding: "10px 12px",
                alignItems: "flex-start",
                flexDirection: "column",
                gap: 3,
                textAlign: "left"
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink)" }}>{die.name}</span>
              <span className="m" style={{ fontSize: 10, color: "var(--ink3)" }}>
                {die.id} - {die.width} x {die.height} px
              </span>
            </button>
          ))}
        </div>
      </div>
      <StatusBar
        items={[
          t("workspace:gate.statusWorkspace"),
          t("workspace:gate.statusRequired"),
          t("workspace:gate.statusPick")
        ]}
      />
    </AppShell>
  );
}

function WorkspaceEditor({ dieId, dieName }: { dieId: string; dieName: string | null }) {
  const toast = useToast();
  const dialog = useDialog();
  const navigate = useNavigate();
  const { t } = useI18n();

  // Library picker
  const [pickerScope, setPickerScope] = useState<ImageLibraryScope>("project");
  const [libraryAssets, setLibraryAssets] = useState<ImageLibraryAsset[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [libraryRefresh, setLibraryRefresh] = useState(0);

  // Sessions list
  const [sessions, setSessions] = useState<WorkspaceSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);

  // Draft session
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessionCreatedAt, setSessionCreatedAt] = useState<string | null>(null);
  const [name, setName] = useState(t("workspace:untitled"));
  const [mode, setMode] = useState<WorkspaceMode>("registration");
  const [sources, setSources] = useState<WorkspaceSource[]>([]);
  const [referenceId, setReferenceId] = useState<string | null>(null);
  const [moveId, setMoveId] = useState<string | null>(null);
  const [transform, setTransform] = useState<WorkspaceTransform>(() => identityTransform());
  const [history, setHistory] = useState<WorkspaceHistory>(() => createWorkspaceHistory());
  const [controlPoints, setControlPoints] = useState<WorkspaceControlPoint[]>([]);
  const [method, setMethod] = useState<WorkspaceSession["method"]>("manual");
  const [autoResult, setAutoResult] = useState<WorkspaceAutoResult | null>(null);
  const [stitch, setStitch] = useState<WorkspaceStitchConfig>(() =>
    normalizeStitchConfig(undefined)
  );
  const [fitInfo, setFitInfo] = useState<{ method: string; rms: number } | null>(null);

  // Preview / view state
  const [previewMode, setPreviewMode] = useState<"overlay" | "sxs" | "diff">("overlay");
  const [blend, setBlend] = useState(1);
  const [viewport, setViewport] = useState<WorkspaceViewport>({ scale: 1, offsetX: 0, offsetY: 0 });
  const [canvasSize, setCanvasSize] = useState({ width: 800, height: 520 });
  const [fitNonce, setFitNonce] = useState(0);
  const [images, setImages] = useState<Map<string, DrawablePreviewImage>>(() => new Map());

  // Busy state
  const [saving, setSaving] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [stitchStarting, setStitchStarting] = useState(false);
  const [stitchJob, setStitchJob] = useState<StitchJobView | null>(null);
  const [resultImage, setResultImage] = useState<{
    assetId: string;
    name: string;
    width: number;
    height: number;
    kind: "registered" | "stitch";
  } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<CanvasDrag | null>(null);
  const transformRef = useRef(transform);
  const sourceSeqRef = useRef(0);
  const cpSeqRef = useRef(0);
  const tileManagerRef = useRef<WorkspaceTileManager | null>(null);
  if (!tileManagerRef.current) tileManagerRef.current = new WorkspaceTileManager();
  const tileManager = tileManagerRef.current;
  const [tileTick, setTileTick] = useState(0);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [canvasCursor, setCanvasCursor] = useState("default");

  // Dispose tile manifests, pending requests and retry timers on unmount.
  useEffect(
    () => () => {
      tileManager.dispose();
    },
    [tileManager]
  );

  // Coalesce tile-ready notifications into one redraw per animation frame.
  useEffect(() => {
    let frame = 0;
    const unsubscribe = tileManager.subscribe(() => {
      if (frame) return;
      const bump = () => {
        frame = 0;
        setTileTick((tick) => tick + 1);
      };
      frame =
        typeof requestAnimationFrame === "function"
          ? requestAnimationFrame(bump)
          : window.setTimeout(bump, 16);
    });
    return () => {
      unsubscribe();
      if (frame) {
        if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
        else window.clearTimeout(frame);
      }
    };
  }, [tileManager]);

  // Keep the tile manager's source set in sync with the session sources.
  const tileSourceKey = useMemo(
    () => sources.map((source) => `${source.scope}:${source.assetId}:${source.sha256}`).join("|"),
    [sources]
  );
  const tileSourceKeys = useMemo(() => {
    const keys = new Map<string, string>();
    for (const source of sources) {
      keys.set(
        source.id,
        WorkspaceTileManager.sourceKey({
          scope: source.scope,
          assetId: source.assetId,
          dieId: source.scope === "project" ? dieId : null
        })
      );
    }
    return keys;
  }, [sources, dieId]);
  useEffect(() => {
    tileManager.setSources(
      sources.map((source) => ({
        scope: source.scope,
        assetId: source.assetId,
        dieId: source.scope === "project" ? dieId : null,
        version: source.sha256
      }))
    );
    // tileSourceKey captures the source identities that matter here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tileManager, dieId, tileSourceKey]);

  useEffect(() => {
    transformRef.current = transform;
  }, [transform]);

  const referenceSource = useMemo(
    () => sources.find((source) => source.id === referenceId) ?? null,
    [sources, referenceId]
  );
  const moveSource = useMemo(
    () => sources.find((source) => source.id === moveId) ?? null,
    [sources, moveId]
  );

  const previewLayout = useMemo(
    () => stitchPreviewLayout(sources, stitch),
    [sources, stitch]
  );

  const gizmoDims = useMemo(() => {
    if (!moveSource) return null;
    const drawable = images.get(moveSource.id);
    return drawable ? { width: drawable.width, height: drawable.height } : null;
  }, [images, moveSource]);

  const gizmoGeometry = useMemo(() => {
    if (mode !== "registration" || previewMode === "sxs" || !gizmoDims) return null;
    return computeTransformGizmoGeometry(
      gizmoDims.width,
      gizmoDims.height,
      transform,
      viewport
    );
  }, [gizmoDims, mode, previewMode, transform, viewport]);

  const fitContent = useMemo(() => {
    if (mode === "registration") {
      return {
        width: Math.max(1, referenceSource?.width ?? PREVIEW_FALLBACK_DIM),
        height: Math.max(1, referenceSource?.height ?? PREVIEW_FALLBACK_DIM)
      };
    }
    if (previewLayout.ok) return { width: previewLayout.width, height: previewLayout.height };
    return { width: PREVIEW_FALLBACK_DIM, height: PREVIEW_FALLBACK_DIM };
  }, [mode, referenceSource, previewLayout]);

  const fitViewport = useMemo(
    () => fitWorkspaceViewport(fitContent.width, fitContent.height, canvasSize.width, canvasSize.height),
    [fitContent.width, fitContent.height, canvasSize.width, canvasSize.height]
  );
  const zoomPercent = Math.max(1, Math.round((viewport.scale / fitViewport.scale) * 100));

  const buildSnapshot = useCallback((): WorkspaceSession => {
    return buildWorkspaceSessionSnapshot({
      sessionId,
      name,
      mode,
      createdAt: sessionCreatedAt,
      sources,
      referenceId,
      moveId,
      transform,
      controlPoints,
      method,
      auto: autoResult,
      stitch: normalizeStitchConfig(stitch)
    });
  }, [
    sessionId,
    name,
    mode,
    sessionCreatedAt,
    sources,
    referenceId,
    moveId,
    transform,
    controlPoints,
    method,
    autoResult,
    stitch
  ]);

  // ---- Load sessions ----
  const refreshSessions = useCallback(async () => {
    setSessionsLoading(true);
    try {
      const file = await listWorkspaceSessions(dieId);
      setSessions(file.sessions);
    } catch (error) {
      toast.error(t("workspace:toasts.couldNotLoadSessions"), (error as Error).message);
    } finally {
      setSessionsLoading(false);
    }
  }, [dieId, toast, t]);

  useEffect(() => {
    void refreshSessions();
  }, [refreshSessions]);

  // ---- Load library picker ----
  useEffect(() => {
    let cancelled = false;
    setLibraryLoading(true);
    setLibraryError(null);
    listLibraryImages(
      pickerScope,
      { sort: "name", order: "asc", limit: LIBRARY_PAGE_LIMIT, offset: 0 },
      pickerScope === "project" ? dieId : null
    )
      .then((response) => {
        if (cancelled) return;
        setLibraryAssets(response.images);
        setLibraryLoading(false);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLibraryError((error as Error).message);
        setLibraryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [pickerScope, dieId, libraryRefresh]);

  // ---- Load preview images for all session sources ----
  const sourceKey = useMemo(() => sources.map(sourceKeyOf).join("|"), [sources]);

  useEffect(() => {
    let cancelled = false;
    const next = new Map<string, DrawablePreviewImage>();
    if (sources.length === 0) {
      setImages(next);
      return;
    }
    const loadOne = (source: WorkspaceSource) =>
      new Promise<void>((resolve) => {
        const img = new Image();
        img.onload = () => {
          if (!cancelled) {
            next.set(source.id, {
              image: img,
              width: Math.max(1, source.width ?? img.naturalWidth),
              height: Math.max(1, source.height ?? img.naturalHeight)
            });
          }
          resolve();
        };
        img.onerror = () => resolve();
        img.src = libraryPreviewUrl(
          source.scope,
          source.assetId,
          source.scope === "project" ? dieId : null,
          source.sha256
        );
      });
    Promise.all(sources.map(loadOne)).then(() => {
      if (!cancelled) setImages(next);
    });
    return () => {
      cancelled = true;
    };
    // sourceKey captures the sources that matter for loading.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey, dieId]);

  // ---- Transform edits / history ----
  const applyTransformEdit = useCallback(
    (next: WorkspaceTransform, markManual = true) => {
      const normalized = normalizeTransform(next);
      if (transformsEqual(transform, normalized)) return;
      setHistory((current) => pushWorkspaceHistory(current, transform, normalized));
      transformRef.current = normalized;
      setTransform(normalized);
      if (markManual) setMethod("manual");
    },
    [transform]
  );

  const updateTransform = useCallback(
    (patch: Partial<WorkspaceTransform>) => {
      applyTransformEdit(normalizeTransform({ ...transform, ...patch }));
    },
    [applyTransformEdit, transform]
  );

  // Live pointer edits update the preview without pushing history; the drag
  // gesture commits one history entry on pointerup.
  const applyLiveTransform = useCallback((next: WorkspaceTransform) => {
    const normalized = normalizeTransform(next);
    transformRef.current = normalized;
    setTransform(normalized);
  }, []);

  const canUndo = history.past.length > 0;
  const canRedo = history.future.length > 0;

  const undo = useCallback(() => {
    const result = undoWorkspaceHistory(history, transform);
    if (!result) return;
    setHistory(result.history);
    transformRef.current = result.transform;
    setTransform(result.transform);
    setMethod("manual");
  }, [history, transform]);

  const redo = useCallback(() => {
    const result = redoWorkspaceHistory(history, transform);
    if (!result) return;
    setHistory(result.history);
    transformRef.current = result.transform;
    setTransform(result.transform);
    setMethod("manual");
  }, [history, transform]);

  const nudge = useCallback(
    (dx: number, dy: number) => {
      if (mode !== "registration") return;
      applyTransformEdit(nudgeTransform(transform, dx, dy));
    },
    [applyTransformEdit, mode, transform]
  );

  const resetTransform = useCallback(() => {
    const center = {
      x: (moveSource?.width ?? 0) / 2,
      y: (moveSource?.height ?? 0) / 2
    };
    applyTransformEdit(identityTransform(center));
  }, [applyTransformEdit, moveSource]);

  const invertTransformNow = useCallback(() => {
    applyTransformEdit(invertTransform(transform));
  }, [applyTransformEdit, transform]);

  const fitToReference = useCallback(() => {
    if (
      !referenceSource?.width ||
      !referenceSource?.height ||
      !moveSource?.width ||
      !moveSource?.height
    ) {
      toast.warning(
        t("workspace:toasts.missingDimensions"),
        t("workspace:toasts.missingDimensionsDetail")
      );
      return;
    }
    applyTransformEdit(
      fitTransformToReference(
        moveSource.width,
        moveSource.height,
        referenceSource.width,
        referenceSource.height
      )
    );
  }, [applyTransformEdit, moveSource, referenceSource, toast, t]);

  // ---- Session actions ----
  const resetDraft = useCallback(() => {
    setSessionId(null);
    setSessionCreatedAt(null);
    setName(t("workspace:untitled"));
    setMode("registration");
    setSources([]);
    setReferenceId(null);
    setMoveId(null);
    setTransform(identityTransform());
    setHistory(createWorkspaceHistory());
    setControlPoints([]);
    setMethod("manual");
    setAutoResult(null);
    setStitch(normalizeStitchConfig(undefined));
    setFitInfo(null);
    setStitchJob(null);
    setResultImage(null);
    setPreviewMode("overlay");
    setBlend(1);
    setFitNonce((nonce) => nonce + 1);
  }, [t]);

  const handleNewSession = useCallback(async () => {
    if (sources.length > 0) {
      const ok = await dialog.confirm(t("workspace:toasts.newSessionConfirm"));
      if (!ok) return;
    }
    resetDraft();
  }, [dialog, resetDraft, sources.length, t]);

  const loadSession = useCallback(
    (id: string) => {
      const session = sessions.find((entry) => entry.id === id);
      if (!session) {
        resetDraft();
        return;
      }
      setSessionId(session.id);
      setSessionCreatedAt(session.createdAt);
      setName(session.name);
      setMode(session.mode);
      setSources(session.sources);
      setReferenceId(session.referenceId);
      setMoveId(session.moveId);
      setTransform(normalizeTransform(session.transform));
      setHistory(createWorkspaceHistory());
      setControlPoints(session.controlPoints);
      setMethod(session.method);
      setAutoResult(session.auto ?? null);
      setStitch(normalizeStitchConfig(session.stitch));
      setFitInfo(null);
      setStitchJob(null);
      setResultImage(null);
      setPreviewMode("overlay");
      setBlend(1);
      setFitNonce((nonce) => nonce + 1);
    },
    [resetDraft, sessions]
  );

  const saveSession = useCallback(async () => {
    setSaving(true);
    try {
      const saved = await putWorkspaceSession(dieId, buildSnapshot());
      setSessionId(saved.id);
      setSessionCreatedAt(saved.createdAt);
      setName(saved.name);
      setSessions((prev) => {
        const index = prev.findIndex((entry) => entry.id === saved.id);
        if (index >= 0) {
          const copy = [...prev];
          copy[index] = saved;
          return copy;
        }
        return [...prev, saved];
      });
      setLibraryRefresh((n) => n + 1);
      toast.success(t("workspace:toasts.sessionSaved"), saved.name);
    } catch (error) {
      toast.error(t("workspace:toasts.saveFailed"), (error as Error).message);
    } finally {
      setSaving(false);
    }
  }, [buildSnapshot, dieId, toast, t]);

  const deleteCurrentSession = useCallback(async () => {
    if (!sessionId) {
      resetDraft();
      return;
    }
    const ok = await dialog.confirm(
      t("workspace:toasts.deleteSessionConfirm", { name: name.trim() || t("workspace:untitled") })
    );
    if (!ok) return;
    try {
      await deleteWorkspaceSession(dieId, sessionId);
      setSessions((prev) => prev.filter((entry) => entry.id !== sessionId));
      resetDraft();
      toast.success(t("workspace:toasts.sessionDeleted"));
    } catch (error) {
      toast.error(t("workspace:toasts.deleteFailed"), (error as Error).message);
    }
  }, [dialog, dieId, name, resetDraft, sessionId, toast, t]);

  // ---- Sources ----
  const addSource = useCallback(
    (asset: ImageLibraryAsset) => {
      if (sources.length >= WORKSPACE_MAX_SOURCES) {
        toast.warning(
          t("workspace:toasts.sourceLimit"),
          t("workspace:toasts.sourceLimitDetail", { max: WORKSPACE_MAX_SOURCES })
        );
        return;
      }
      if (sources.some((source) => source.scope === pickerScope && source.assetId === asset.id)) {
        toast.warning(t("workspace:toasts.alreadyInSession"), asset.name);
        return;
      }
      const id = `src-${Date.now().toString(36)}-${(++sourceSeqRef.current).toString(36)}`;
      const source: WorkspaceSource = {
        id,
        scope: pickerScope,
        assetId: asset.id,
        sha256: asset.id,
        name: asset.name,
        width: asset.width,
        height: asset.height,
        format: asset.format
      };
      const next = [...sources, source];
      setSources(next);
      setAutoResult(null);
      setFitInfo(null);
      if (!referenceId) {
        setReferenceId(id);
        if (!moveId) {
          const other = next.find((candidate) => candidate.id !== id);
          if (other) setMoveId(other.id);
        }
      } else if (!moveId && referenceId !== id) {
        setMoveId(id);
      }
    },
    [moveId, pickerScope, referenceId, sources, toast, t]
  );

  const removeSource = useCallback(
    (id: string) => {
      const next = sources.filter((source) => source.id !== id);
      setSources(next);
      setAutoResult(null);
      setFitInfo(null);
      let nextReference = referenceId === id ? null : referenceId;
      if (!next.some((source) => source.id === nextReference)) nextReference = next[0]?.id ?? null;
      let nextMove = moveId === id ? null : moveId;
      if (!next.some((source) => source.id === nextMove) || nextMove === nextReference) {
        nextMove = next.find((source) => source.id !== nextReference)?.id ?? null;
      }
      setReferenceId(nextReference);
      setMoveId(nextMove);
    },
    [moveId, referenceId, sources]
  );

  const setReferenceSource = useCallback(
    (id: string) => {
      if (id === referenceId) return;
      const previousReference = referenceId;
      setReferenceId(id);
      if (moveId === id) {
        setMoveId(previousReference && previousReference !== id ? previousReference : null);
      }
      setAutoResult(null);
      setFitInfo(null);
    },
    [moveId, referenceId]
  );

  const setMoveSource = useCallback(
    (id: string) => {
      if (id === moveId) return;
      const previousMove = moveId;
      setMoveId(id);
      if (referenceId === id) {
        setReferenceId(previousMove && previousMove !== id ? previousMove : null);
      }
      setAutoResult(null);
      setFitInfo(null);
    },
    [moveId, referenceId]
  );

  const moveSourceOrder = useCallback(
    (id: string, delta: number) => {
      setSources((prev) => {
        const index = prev.findIndex((source) => source.id === id);
        const target = index + delta;
        if (index < 0 || target < 0 || target >= prev.length) return prev;
        const next = [...prev];
        [next[index], next[target]] = [next[target], next[index]];
        return next;
      });
    },
    []
  );

  // ---- Control points ----
  const addControlPoint = useCallback(() => {
    if (controlPoints.length >= MAX_CONTROL_POINTS) {
      toast.warning(
        t("workspace:toasts.controlPointLimit"),
        t("workspace:toasts.controlPointLimitDetail", { max: MAX_CONTROL_POINTS })
      );
      return;
    }
    const id = `cp-${Date.now().toString(36)}-${++cpSeqRef.current}`;
    setControlPoints((prev) => [
      ...prev,
      {
        id,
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
  }, [controlPoints.length, moveSource, referenceSource, toast, t]);

  const updateControlPoint = useCallback(
    (id: string, role: "ref" | "move", axis: "x" | "y", value: number) => {
      setControlPoints((prev) =>
        prev.map((point) => {
          if (point.id !== id) return point;
          const updated = { ...point[role], [axis]: value };
          return role === "ref" ? { ...point, ref: updated } : { ...point, move: updated };
        })
      );
    },
    []
  );

  const removeControlPoint = useCallback((id: string) => {
    setControlPoints((prev) => prev.filter((point) => point.id !== id));
    setFitInfo(null);
  }, []);

  const fitControlPoints = useCallback(() => {
    const result = fitTransformFromControlPoints(
      controlPoints.map((point) => ({ ref: point.ref, move: point.move }))
    );
    if (!result) {
      toast.warning(t("workspace:toasts.noControlPoints"), t("workspace:toasts.noControlPointsDetail"));
      return;
    }
    applyTransformEdit(result.transform, false);
    setMethod("control-points");
    setFitInfo({ method: result.method, rms: result.rms });
    toast.success(
      t("workspace:toasts.transformFitted"),
      t("workspace:toasts.transformFittedDetail", { method: result.method, rms: result.rms.toFixed(3) })
    );
  }, [applyTransformEdit, controlPoints, toast, t]);

  // ---- Auto registration ----
  const runAutoRegister = useCallback(async () => {
    if (!referenceSource || !moveSource || referenceSource.id === moveSource.id) {
      toast.warning(t("workspace:toasts.pickTwoSources"), t("workspace:toasts.pickTwoSourcesDetail"));
      return;
    }
    setRegistering(true);
    try {
      const result = await autoRegisterWorkspace(dieId, buildSnapshot());
      setAutoResult(result);
      if (result.lowConfidence) {
        toast.warning(
          t("workspace:toasts.lowConfidence"),
          t("workspace:toasts.lowConfidenceDetail", { score: result.score.toFixed(3) })
        );
      } else {
        toast.success(
          t("workspace:toasts.autoComplete"),
          t("workspace:toasts.autoCompleteDetail", {
            score: result.score.toFixed(3),
            ms: Math.round(result.elapsedMs ?? 0)
          })
        );
      }
    } catch (error) {
      toast.error(t("workspace:toasts.registrationFailed"), (error as Error).message);
    } finally {
      setRegistering(false);
    }
  }, [buildSnapshot, dieId, moveSource, referenceSource, toast, t]);

  const applyAutoResult = useCallback(() => {
    if (!autoResult) return;
    applyTransformEdit(transformFromAutoResult(autoResult), false);
    setMethod("auto");
    toast.success(
      t("workspace:toasts.autoApplied"),
      t("workspace:toasts.autoAppliedDetail", { score: autoResult.score.toFixed(3) })
    );
  }, [applyTransformEdit, autoResult, toast, t]);

  // ---- Render registered copy ----
  const renderCopy = useCallback(async () => {
    if (!moveSource) {
      toast.warning(t("workspace:toasts.noMovingSource"), t("workspace:toasts.noMovingSourceDetail"));
      return;
    }
    setRendering(true);
    try {
      const response = await renderWorkspaceCopy(dieId, buildSnapshot());
      setResultImage({
        assetId: response.asset.id,
        name: response.asset.name,
        width: response.width,
        height: response.height,
        kind: "registered"
      });
      setLibraryRefresh((n) => n + 1);
      toast.success(
        t("workspace:toasts.registeredSaved"),
        t("workspace:toasts.registeredSavedDetail", {
          name: response.asset.name,
          width: response.width,
          height: response.height
        })
      );
    } catch (error) {
      toast.error(t("workspace:toasts.renderFailed"), (error as Error).message);
    } finally {
      setRendering(false);
    }
  }, [buildSnapshot, dieId, moveSource, toast, t]);

  // ---- Stitch config / job ----
  const updateStitch = useCallback((patch: Partial<WorkspaceStitchConfig>) => {
    setStitch((prev) => normalizeStitchConfig({ ...prev, ...patch }));
  }, []);

  const updateManualItem = useCallback(
    (sourceId: string, patch: Partial<WorkspaceTransform>) => {
      setStitch((prev) => {
        const current = manualStitchItemTransform(prev.items, sourceId);
        const nextTransform = normalizeTransform({ ...current, ...patch });
        return normalizeStitchConfig({
          ...prev,
          items: setManualStitchItem(prev.items, sourceId, nextTransform)
        });
      });
    },
    []
  );

  const runStitch = useCallback(async () => {
    if (sources.length === 0) {
      toast.warning(t("workspace:toasts.noStitchInputs"), t("workspace:toasts.noStitchInputsDetail"));
      return;
    }
    if (!previewLayout.ok) {
      toast.error(t("workspace:toasts.layoutRejected"), previewLayout.error);
      return;
    }
    setStitchStarting(true);
    try {
      const started = await startWorkspaceStitch(dieId, buildSnapshot());
      setStitchJob({
        jobId: started.jobId,
        status: started.status,
        phase: "queued",
        progress: 0,
        message: t("workspace:stitch.queued")
      });
    } catch (error) {
      toast.error(t("workspace:toasts.stitchStartFailed"), (error as Error).message);
    } finally {
      setStitchStarting(false);
    }
  }, [buildSnapshot, dieId, previewLayout, sources.length, toast, t]);

  const cancelStitch = useCallback(async () => {
    if (!stitchJob) return;
    try {
      await cancelWorkspaceStitchJob(dieId, stitchJob.jobId);
      const view = await getWorkspaceStitchJob(dieId, stitchJob.jobId).catch(() => null);
      if (view) setStitchJob(view);
    } catch (error) {
      toast.error(t("workspace:toasts.cancelFailed"), (error as Error).message);
    }
  }, [dieId, stitchJob, toast, t]);

  // ---- Canvas size observer ----
  useEffect(() => {
    const element = wrapperRef.current;
    if (!element) return;
    const update = () => {
      const rect = element.getBoundingClientRect();
      setCanvasSize({
        width: Math.max(160, Math.floor(rect.width)),
        height: Math.max(160, Math.floor(rect.height))
      });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // ---- Fit view when content / mode / canvas changes ----
  useEffect(() => {
    setViewport(
      fitWorkspaceViewport(
        fitContent.width,
        fitContent.height,
        canvasSize.width,
        canvasSize.height
      )
    );
    // fitNonce lets Reset view / double-click force a re-fit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitContent.width, fitContent.height, canvasSize.width, canvasSize.height, fitNonce, mode, referenceId]);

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
    if (mode === "registration") {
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
      return;
    }
    if (previewLayout.ok) {
      drawStitchPreview(ctx, {
        cssWidth: canvasSize.width,
        cssHeight: canvasSize.height,
        dpr,
        viewport,
        layout: previewLayout,
        images,
        background: stitch.background,
        tiles: tileManager,
        tileKeys: tileSourceKeys
      });
      return;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvasSize.width, canvasSize.height);
    ctx.fillStyle = "#121214";
    ctx.fillRect(0, 0, canvasSize.width, canvasSize.height);
  }, [
    mode,
    previewMode,
    blend,
    viewport,
    transform,
    referenceSource,
    moveSource,
    images,
    canvasSize,
    previewLayout,
    stitch.background,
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
      if (mode === "registration" && previewMode === "sxs") return;
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const anchor = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      setViewport((current) => zoomWorkspaceViewportAt(current, anchor, factor));
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [mode, previewMode]);

  // ---- Keyboard shortcuts ----
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (shouldIgnoreShortcut(event)) return;
      if (event.code === "Space") {
        const target = event.target as HTMLElement | null;
        if (target?.closest?.("button, a, [role='button']")) return;
        event.preventDefault();
        if (!event.repeat) setSpaceHeld(true);
        return;
      }
      const mod = event.metaKey || event.ctrlKey;
      if (mod && !event.altKey) {
        const key = eventKey(event);
        if (key === "z") {
          event.preventDefault();
          if (event.shiftKey) redo();
          else undo();
          return;
        }
        if (key === "y") {
          event.preventDefault();
          redo();
          return;
        }
      }
      if (mode !== "registration" || mod || event.altKey) return;
      const step = event.shiftKey ? 10 : 1;
      switch (event.key) {
        case "ArrowLeft":
          event.preventDefault();
          nudge(-step, 0);
          break;
        case "ArrowRight":
          event.preventDefault();
          nudge(step, 0);
          break;
        case "ArrowUp":
          event.preventDefault();
          nudge(0, -step);
          break;
        case "ArrowDown":
          event.preventDefault();
          nudge(0, step);
          break;
        default:
          break;
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") setSpaceHeld(false);
    };
    const onBlur = () => setSpaceHeld(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [mode, nudge, redo, undo]);

  // Reset the hover cursor when the preview mode changes.
  useEffect(() => {
    setCanvasCursor(mode === "registration" && previewMode !== "sxs" ? "default" : "grab");
  }, [mode, previewMode]);

  // ---- Stitch polling ----
  const activeJobId = stitchJob && (stitchJob.status === "queued" || stitchJob.status === "running")
    ? stitchJob.jobId
    : null;
  const activeJobStatus = stitchJob?.status ?? null;

  useEffect(() => {
    if (!activeJobId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      try {
        const view = await getWorkspaceStitchJob(dieId, activeJobId);
        if (cancelled) return;
        setStitchJob(view);
        if (view.status === "done" && view.resultAssetId) {
          setResultImage({
            assetId: view.resultAssetId,
            name: t("workspace:result.stitchName", {
              name: name.trim() || t("workspace:stitch.defaultName")
            }),
            width: view.width ?? 0,
            height: view.height ?? 0,
            kind: "stitch"
          });
          setLibraryRefresh((n) => n + 1);
          toast.success(
            t("workspace:toasts.stitchComplete"),
            t("workspace:toasts.stitchCompleteDetail", {
              width: view.width ?? 0,
              height: view.height ?? 0
            }) + (view.elapsedMs != null ? ` - ${view.elapsedMs} ms` : "")
          );
          return;
        }
        if (view.status === "error") {
          toast.error(t("workspace:toasts.stitchFailed"), view.error ?? view.message);
          return;
        }
        if (view.status === "cancelled") {
          toast.warning(t("workspace:toasts.stitchCancelled"));
          return;
        }
      } catch (error) {
        if (cancelled) return;
        const message = (error as Error).message;
        setStitchJob((prev) =>
          prev && prev.jobId === activeJobId
            ? { ...prev, status: "error", phase: "error", message, error: message }
            : prev
        );
        toast.error(t("workspace:toasts.stitchStatusFailed"), message);
        return;
      }
      if (!cancelled) timer = setTimeout(tick, 350);
    };
    timer = setTimeout(tick, 120);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // activeJobStatus re-arms polling when queued -> running; other deps are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeJobId, activeJobStatus, dieId]);

  // ---- Canvas pointer tools: layer gizmo + non-primary pan ----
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
      if (mode !== "registration" || previewMode === "sxs" || !gizmoDims) return;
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
    [gizmoDims, mode, previewMode, spaceHeld, viewport]
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) {
        if (mode === "registration" && previewMode !== "sxs" && gizmoDims) {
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
        applyLiveTransform(
          moveTransformByScreenDelta(
            drag.start,
            event.clientX - drag.startX,
            event.clientY - drag.startY,
            drag.viewport,
            event.shiftKey
          )
        );
      } else if (drag.kind === "scale") {
        applyLiveTransform(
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
        applyLiveTransform(
          rotateTransformByPointer(drag.start, drag.startPointer, pointerNative, snapDeg)
        );
      } else {
        applyLiveTransform(pivotTransformToLocal(drag.start, pointerNative));
      }
    },
    [applyLiveTransform, gizmoDims, mode, previewMode, viewport]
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
          setHistory((current) => pushWorkspaceHistory(current, drag.start, end));
          setMethod("manual");
        }
      }
      setCanvasCursor(
        spaceHeld ? "grab" : mode === "registration" && previewMode !== "sxs" ? "default" : "grab"
      );
    },
    [mode, previewMode, spaceHeld]
  );

  const stitchRunning = stitchJob !== null && (stitchJob.status === "queued" || stitchJob.status === "running");

  const statusItems: ReactNode[] = [
    t("workspace:status.sources", { count: sources.length, max: WORKSPACE_MAX_SOURCES }),
    mode === "registration"
      ? t("workspace:status.registration", {
          dx: transform.dx.toFixed(1),
          dy: transform.dy.toFixed(1),
          rot: transform.rotationDeg.toFixed(2),
          scale: transform.scale.toFixed(3)
        })
      : t("workspace:status.stitch", { layout: stitch.layout }) +
        (previewLayout.ok
          ? t("workspace:status.stitchSize", { width: previewLayout.width, height: previewLayout.height })
          : t("workspace:status.stitchError", { error: previewLayout.error })),
    mode === "registration"
      ? t("workspace:status.blend", { percent: Math.round(blend * 100) })
      : t("workspace:status.feather", { feather: stitch.featherPx }),
    resultImage
      ? t("workspace:status.lastOutput", { name: resultImage.name })
      : t("workspace:status.noOutput")
  ];

  const usedAssetKeys = useMemo(
    () => new Set(sources.map((source) => `${source.scope}:${source.assetId}`)),
    [sources]
  );

  return (
    <AppShell
      breadcrumb={t("workspace:breadcrumb")}
      meta={dieName ?? dieId}
      onUndo={undo}
      onRedo={redo}
      canUndo={canUndo}
      canRedo={canRedo}
    >
      <ImagesWorkspaceTabs active="workspace" dieId={dieId} />
      <div style={{ display: "flex", flexDirection: "column", flex: "1 1 auto", minHeight: 0 }}>
        {/* Toolbar */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "7px 12px",
            borderBottom: "1px solid var(--l1)",
            flexWrap: "wrap",
            flex: "0 0 auto"
          }}
        >
          <div className="row" style={{ gap: 0 }}>
            <button
              className={"btn" + (mode === "registration" ? " on" : "")}
              onClick={() => setMode("registration")}
            >
              {t("workspace:toolbar.registration")}
            </button>
            <button
              className={"btn" + (mode === "stitch" ? " on" : "")}
              onClick={() => setMode("stitch")}
            >
              {t("workspace:toolbar.photoStitch")}
            </button>
          </div>

          <select
            className="input m"
            aria-label={t("workspace:toolbar.savedSessionsAria")}
            value={sessionId ?? ""}
            onChange={(event) => {
              if (event.target.value === "") {
                resetDraft();
              } else {
                loadSession(event.target.value);
              }
            }}
            style={{ height: 24, minWidth: 180, maxWidth: 260 }}
          >
            <option value="">
              {sessionsLoading
                ? t("workspace:toolbar.loadingSessions")
                : t("workspace:toolbar.newUnsaved")}
            </option>
            {sessions.map((session) => (
              <option key={session.id} value={session.id}>
                {session.name} [{session.mode}]
              </option>
            ))}
          </select>

          <input
            className="input"
            aria-label={t("workspace:toolbar.sessionNameAria")}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t("workspace:toolbar.sessionNamePlaceholder")}
            style={{ width: 170, height: 24 }}
          />

          <button className="btn accent" onClick={() => void saveSession()} disabled={saving}>
            {Ic.check} {saving ? t("common:actions.saving") : t("workspace:toolbar.save")}
          </button>
          <button
            className="btn"
            onClick={() => void deleteCurrentSession()}
            disabled={saving}
            title={sessionId ? t("workspace:toolbar.deleteTitle") : t("workspace:toolbar.clearTitle")}
          >
            {Ic.trash} {sessionId ? t("workspace:toolbar.delete") : t("workspace:toolbar.clear")}
          </button>
          <button
            className="btn ghost"
            onClick={() => void handleNewSession()}
            title={t("workspace:toolbar.newTitle")}
          >
            {Ic.plus} {t("workspace:toolbar.new")}
          </button>

          <div style={{ flex: 1 }} />

          <span className="chip" title={t("workspace:toolbar.fitStatus")}>
            {referenceSource ? t("workspace:toolbar.ref") : t("workspace:toolbar.noRef")} /{" "}
            {moveSource ? t("workspace:toolbar.move") : t("workspace:toolbar.noMove")}
          </span>
          <button
            className="btn sm"
            onClick={undo}
            disabled={!canUndo}
            title={t("workspace:toolbar.undoTitle")}
          >
            {Ic.undo} {t("workspace:toolbar.undo")}
          </button>
          <button
            className="btn sm"
            onClick={redo}
            disabled={!canRedo}
            title={t("workspace:toolbar.redoTitle")}
          >
            {Ic.redo} {t("workspace:toolbar.redo")}
          </button>
        </div>

        <div style={{ display: "flex", flex: "1 1 auto", minHeight: 0 }}>
          {/* Left column: library picker + sources */}
          <aside
            style={{
              width: 252,
              flex: "0 0 252px",
              borderRight: "1px solid var(--l1)",
              display: "flex",
              flexDirection: "column",
              minHeight: 0,
              overflow: "auto",
              padding: 10
            }}
          >
            <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
              <SectionTitle>{t("workspace:library.title")}</SectionTitle>
              <button
                className="btn ghost sm"
                onClick={() => setLibraryRefresh((n) => n + 1)}
                title={t("workspace:library.refreshTitle")}
              >
                {Ic.refresh}
              </button>
            </div>
            <div className="row" style={{ gap: 0, marginBottom: 6 }}>
              <button
                className={"btn sm" + (pickerScope === "project" ? " on" : "")}
                onClick={() => setPickerScope("project")}
              >
                {t("workspace:library.project")}
              </button>
              <button
                className={"btn sm" + (pickerScope === "global" ? " on" : "")}
                onClick={() => setPickerScope("global")}
              >
                {t("workspace:library.global")}
              </button>
              <div style={{ flex: 1 }} />
              <span className="m" style={{ fontSize: 10, color: "var(--ink3)" }}>
                {libraryAssets.length}
              </span>
            </div>
            {libraryError && (
              <div
                className="m"
                style={{
                  fontSize: 10.5,
                  color: "var(--err)",
                  background: "var(--errBg)",
                  border: "1px solid var(--l2)",
                  borderRadius: 3,
                  padding: "6px 8px",
                  marginBottom: 8
                }}
              >
                {libraryError}
              </div>
            )}
            {libraryLoading && libraryAssets.length === 0 && (
              <div className="m" style={{ fontSize: 10.5, color: "var(--ink3)", padding: "8px 0" }}>
                {t("workspace:library.loading")}
              </div>
            )}
            {!libraryLoading && !libraryError && libraryAssets.length === 0 && (
              <div className="m" style={{ fontSize: 10.5, color: "var(--ink3)", padding: "8px 0", lineHeight: 1.6 }}>
                {t("workspace:library.empty", {
                  scope:
                    pickerScope === "project"
                      ? t("workspace:library.project")
                      : t("workspace:library.global")
                })}
              </div>
            )}
            <div style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: 12 }}>
              {libraryAssets.map((asset) => {
                const used = usedAssetKeys.has(`${pickerScope}:${asset.id}`);
                return (
                  <div
                    key={asset.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "4px 5px",
                      border: "1px solid var(--l1)",
                      borderRadius: 3,
                      background: "var(--card)"
                    }}
                  >
                    <img
                      src={libraryThumbnailUrl(
                        pickerScope,
                        asset.id,
                        pickerScope === "project" ? dieId : null,
                        asset.updatedAt
                      )}
                      alt=""
                      loading="lazy"
                      style={{
                        width: 36,
                        height: 36,
                        objectFit: "contain",
                        background: "#18181a",
                        borderRadius: 2,
                        flex: "0 0 36px"
                      }}
                    />
                    <div style={{ minWidth: 0, flex: "1 1 auto" }}>
                      <div
                        title={asset.name}
                        style={{
                          fontSize: 11,
                          color: "var(--ink)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap"
                        }}
                      >
                        {asset.name}
                      </div>
                      <div className="m" style={{ fontSize: 9.5, color: "var(--ink3)" }}>
                        {asset.width} x {asset.height} - {asset.format.toUpperCase()}
                      </div>
                    </div>
                    <button
                      className="btn sm"
                      disabled={used || sources.length >= WORKSPACE_MAX_SOURCES}
                      title={
                        used
                          ? t("workspace:library.alreadyInSession")
                          : sources.length >= WORKSPACE_MAX_SOURCES
                            ? t("workspace:library.limitReached")
                            : t("workspace:library.addToSession")
                      }
                      onClick={() => addSource(asset)}
                    >
                      {used ? Ic.check : Ic.plus}
                    </button>
                  </div>
                );
              })}
            </div>

            <SectionTitle>
              {t("workspace:library.sourcesTitle", {
                count: sources.length,
                max: WORKSPACE_MAX_SOURCES
              })}
            </SectionTitle>
            {sources.length === 0 && (
              <div className="m" style={{ fontSize: 10.5, color: "var(--ink3)", lineHeight: 1.6 }}>
                {t("workspace:library.sourcesEmpty")}
              </div>
            )}
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {sources.map((source, index) => {
                const isReference = source.id === referenceId;
                const isMove = source.id === moveId;
                return (
                  <div
                    key={source.id}
                    style={{
                      padding: "5px 6px",
                      border: `1px solid ${
                        mode === "registration" && (isReference || isMove)
                          ? isReference
                            ? "var(--accent)"
                            : "var(--ok)"
                          : "var(--l1)"
                      }`,
                      borderRadius: 3,
                      background: "var(--card)"
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span className="m" style={{ fontSize: 9.5, color: "var(--ink3)", flex: "0 0 14px" }}>
                        {index + 1}
                      </span>
                      <img
                        src={libraryThumbnailUrl(
                          source.scope,
                          source.assetId,
                          source.scope === "project" ? dieId : null,
                          source.sha256
                        )}
                        alt=""
                        loading="lazy"
                        style={{
                          width: 30,
                          height: 30,
                          objectFit: "contain",
                          background: "#18181a",
                          borderRadius: 2,
                          flex: "0 0 30px"
                        }}
                      />
                      <div style={{ minWidth: 0, flex: "1 1 auto" }}>
                        <div
                          title={source.name}
                          style={{
                            fontSize: 11,
                            color: "var(--ink)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap"
                          }}
                        >
                          {source.name}
                        </div>
                        <div className="m" style={{ fontSize: 9, color: "var(--ink3)" }}>
                          {source.scope} {source.width && source.height ? `- ${source.width}x${source.height}` : ""}
                        </div>
                      </div>
                      {mode === "stitch" && (
                        <>
                          <button
                            className="btn ghost sm"
                            disabled={index === 0}
                            title={t("workspace:library.moveUp")}
                            onClick={() => moveSourceOrder(source.id, -1)}
                          >
                            {"\u2191"}
                          </button>
                          <button
                            className="btn ghost sm"
                            disabled={index === sources.length - 1}
                            title={t("workspace:library.moveDown")}
                            onClick={() => moveSourceOrder(source.id, 1)}
                          >
                            {"\u2193"}
                          </button>
                        </>
                      )}
                      <button
                        className="btn ghost sm"
                        title={t("workspace:library.remove")}
                        onClick={() => removeSource(source.id)}
                      >
                        {Ic.trash}
                      </button>
                    </div>
                    {mode === "registration" && (
                      <div className="row" style={{ gap: 4, marginTop: 4 }}>
                        <button
                          className={"btn sm" + (isReference ? " on" : "")}
                          onClick={() => setReferenceSource(source.id)}
                        >
                          {t("workspace:library.ref")}
                        </button>
                        <button
                          className={"btn sm" + (isMove ? " on" : "")}
                          onClick={() => setMoveSource(source.id)}
                        >
                          {t("workspace:library.move")}
                        </button>
                        {isReference && <span className="chip">{t("workspace:library.reference")}</span>}
                        {isMove && <span className="chip ok">{t("workspace:library.moving")}</span>}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>

          {/* Center column: preview */}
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
              {mode === "registration" ? (
                <>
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
                      onChange={(event) => setBlend(Number(event.target.value))}
                      style={{ width: 110, padding: 0, border: 0, background: "transparent" }}
                    />
                    <span style={{ color: "var(--ink2)", width: 34 }}>
                      {Math.round(blend * 100)}%
                    </span>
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
                </>
              ) : (
                <>
                  <span className="chip">
                    {previewLayout.ok
                      ? t("workspace:preview.layoutSize", {
                          width: previewLayout.width,
                          height: previewLayout.height
                        })
                      : t("workspace:preview.layoutError", { error: previewLayout.error })}
                  </span>
                  {previewLayout.ok && (
                    <span className="m" style={{ fontSize: 10, color: "var(--ink3)" }}>
                      {t("workspace:preview.inputsSummary", {
                        count: previewLayout.placements.length,
                        layout: stitch.layout
                      })}
                    </span>
                  )}
                  <div style={{ flex: 1 }} />
                  <button
                    className="btn accent"
                    onClick={() => void runStitch()}
                    disabled={stitchStarting || stitchRunning || sources.length === 0 || !previewLayout.ok}
                  >
                    {Ic.play}{" "}
                    {stitchStarting
                      ? t("workspace:preview.starting")
                      : stitchRunning
                        ? t("workspace:preview.stitching")
                        : t("workspace:preview.runStitch")}
                  </button>
                  {stitchRunning && (
                    <button className="btn" onClick={() => void cancelStitch()}>
                      {t("workspace:preview.cancel")}
                    </button>
                  )}
                  <button
                    className="btn sm"
                    onClick={() => setFitNonce((n) => n + 1)}
                    title={t("workspace:preview.fitViewTitleShort")}
                  >
                    {Ic.fit}
                  </button>
                </>
              )}
            </div>

            <div
              ref={wrapperRef}
              style={{
                position: "relative",
                flex: "1 1 auto",
                minHeight: 180,
                background: "#121214",
                overflow: "hidden"
              }}
            >
              <canvas
                ref={canvasRef}
                tabIndex={-1}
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
                <span className="chip dark">
                  {mode === "registration"
                    ? t("workspace:preview.chipRegistration")
                    : t("workspace:preview.chipStitch")}
                </span>
                {mode === "registration" && (
                  <span className="chip dark">
                    {previewMode === "overlay"
                      ? t("workspace:preview.modeOverlay")
                      : previewMode === "sxs"
                        ? t("workspace:preview.modeSxs")
                        : t("workspace:preview.modeDiff")}
                  </span>
                )}
                {mode === "registration" && referenceSource && moveSource && (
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
                {mode === "registration"
                  ? t("workspace:preview.hintRegistration", { zoom: zoomPercent })
                  : t("workspace:preview.hintStitch", { zoom: zoomPercent })}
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
                    {mode === "registration"
                      ? t("workspace:preview.emptyRegistration")
                      : t("workspace:preview.emptyStitch")}
                  </div>
                </div>
              )}

              {sources.length > 0 && mode === "registration" && (!referenceSource || !moveSource) && (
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

              {mode === "stitch" && !previewLayout.ok && sources.length > 0 && (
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
                      color: "#e5c07b",
                      background: "rgba(18,18,20,0.86)",
                      border: "1px solid rgba(255,255,255,0.09)",
                      borderRadius: 3,
                      padding: "8px 12px"
                    }}
                  >
                    {t("workspace:preview.layoutRejected", { error: previewLayout.error })}
                  </div>
                </div>
              )}
            </div>

            {mode === "stitch" && stitchJob && (
              <div
                style={{
                  flex: "0 0 auto",
                  borderTop: "1px solid var(--l1)",
                  padding: "6px 10px",
                  background: "var(--panel)"
                }}
              >
                <div className="row" style={{ justifyContent: "space-between", fontSize: 10.5 }}>
                  <span className="m" style={{ color: "var(--ink2)" }}>
                    {stitchJob.status} - {stitchJob.phase}
                  </span>
                  <span className="m" style={{ color: "var(--ink3)" }}>
                    {Math.round(stitchJob.progress)}%
                  </span>
                </div>
                <ProgressBar
                  value={stitchJob.progress}
                  tone={
                    stitchJob.status === "error"
                      ? "var(--err)"
                      : stitchJob.status === "cancelled"
                        ? "var(--warn)"
                        : stitchJob.status === "done"
                          ? "var(--ok)"
                          : "var(--accent)"
                  }
                />
                <div className="m" style={{ fontSize: 10, color: "var(--ink3)", marginTop: 4 }}>
                  {stitchJob.message}
                  {stitchJob.error ? `: ${stitchJob.error}` : ""}
                  {stitchJob.elapsedMs != null ? ` - ${stitchJob.elapsedMs} ms` : ""}
                  {stitchJob.jobId ? ` - ${stitchJob.jobId}` : ""}
                </div>
              </div>
            )}

            {resultImage && (
              <div
                style={{
                  flex: "0 0 auto",
                  borderTop: "1px solid var(--l1)",
                  padding: "6px 10px",
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  background: "var(--card)"
                }}
              >
                <img
                  src={libraryPreviewUrl("project", resultImage.assetId, dieId, resultImage.assetId)}
                  alt=""
                  style={{
                    height: 40,
                    width: 64,
                    objectFit: "contain",
                    background: "#121214",
                    border: "1px solid var(--l1)",
                    borderRadius: 3,
                    flex: "0 0 64px"
                  }}
                />
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: 11,
                      color: "var(--ink)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap"
                    }}
                  >
                    {resultImage.name}
                  </div>
                  <div className="m" style={{ fontSize: 10, color: "var(--ink3)" }}>
                    {resultImage.kind === "stitch"
                      ? t("workspace:result.stitched")
                      : t("workspace:result.registered")}{" "}
                    - {t("workspace:result.projectLibrary")} - {resultImage.width} x{" "}
                    {resultImage.height} px
                  </div>
                </div>
                <div style={{ flex: 1 }} />
                <a
                  className="btn sm"
                  href={libraryOriginalUrl("project", resultImage.assetId, dieId, resultImage.assetId)}
                  download
                >
                  {Ic.download} {t("workspace:result.download")}
                </a>
                <button
                  className="btn sm"
                  onClick={() => navigate(`/images?die=${encodeURIComponent(dieId)}`)}
                >
                  {Ic.image} {t("workspace:result.openLibrary")}
                </button>
              </div>
            )}
          </section>

          {/* Right column: mode controls */}
          <aside
            style={{
              width: 312,
              flex: "0 0 312px",
              borderLeft: "1px solid var(--l1)",
              overflow: "auto",
              padding: 10
            }}
          >
            {mode === "registration" ? (
              <>
                <div style={{ marginBottom: 12 }}>
                  <SectionTitle>{t("workspace:registration.transformTitle")}</SectionTitle>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                    <NumberField
                      label={t("workspace:registration.dx")}
                      value={displayNumber(transform.dx)}
                      onChange={(value) => updateTransform({ dx: value })}
                      step={1}
                      width={96}
                    />
                    <NumberField
                      label={t("workspace:registration.dy")}
                      value={displayNumber(transform.dy)}
                      onChange={(value) => updateTransform({ dy: value })}
                      step={1}
                      width={96}
                    />
                    <NumberField
                      label={t("workspace:registration.rotDeg")}
                      value={displayNumber(transform.rotationDeg)}
                      onChange={(value) => updateTransform({ rotationDeg: value })}
                      step={0.1}
                      width={96}
                    />
                    <NumberField
                      label={t("workspace:registration.scale")}
                      value={displayNumber(transform.scale)}
                      onChange={(value) => updateTransform({ scale: value })}
                      step={0.01}
                      min={WORKSPACE_MIN_SCALE}
                      max={WORKSPACE_MAX_SCALE}
                      width={96}
                    />
                    <NumberField
                      label={t("workspace:registration.pivotX")}
                      value={displayNumber(transform.pivotX)}
                      onChange={(value) => updateTransform({ pivotX: value })}
                      step={1}
                      width={96}
                    />
                    <NumberField
                      label={t("workspace:registration.pivotY")}
                      value={displayNumber(transform.pivotY)}
                      onChange={(value) => updateTransform({ pivotY: value })}
                      step={1}
                      width={96}
                    />
                  </div>
                  <div className="row" style={{ flexWrap: "wrap", gap: 4, marginTop: 6 }}>
                    <button
                      className={"btn sm" + (transform.flipX ? " on" : "")}
                      onClick={() => updateTransform({ flipX: !transform.flipX })}
                    >
                      {t("workspace:registration.flipX")}
                    </button>
                    <button
                      className={"btn sm" + (transform.flipY ? " on" : "")}
                      onClick={() => updateTransform({ flipY: !transform.flipY })}
                    >
                      {t("workspace:registration.flipY")}
                    </button>
                    <button className="btn sm" onClick={resetTransform} title={t("workspace:registration.resetTitle")}>
                      {t("workspace:registration.reset")}
                    </button>
                    <button className="btn sm" onClick={invertTransformNow} title={t("workspace:registration.inverseTitle")}>
                      {t("workspace:registration.inverse")}
                    </button>
                    <button className="btn sm" onClick={fitToReference} disabled={!referenceSource || !moveSource}>
                      {t("workspace:registration.fitToRef")}
                    </button>
                  </div>
                  <div className="row" style={{ gap: 4, marginTop: 6 }}>
                    <span className="m" style={{ fontSize: 9.5, color: "var(--ink3)" }}>
                      {t("workspace:registration.nudge")}
                    </span>
                    <button className="btn sm" onClick={() => nudge(-1, 0)} title={t("workspace:registration.nudgeLeft")}>
                      {"\u2190"}
                    </button>
                    <button className="btn sm" onClick={() => nudge(0, -1)} title={t("workspace:registration.nudgeUp")}>
                      {"\u2191"}
                    </button>
                    <button className="btn sm" onClick={() => nudge(0, 1)} title={t("workspace:registration.nudgeDown")}>
                      {"\u2193"}
                    </button>
                    <button className="btn sm" onClick={() => nudge(1, 0)} title={t("workspace:registration.nudgeRight")}>
                      {"\u2192"}
                    </button>
                    <span className="m" style={{ fontSize: 9.5, color: "var(--ink3)" }}>
                      {t("workspace:registration.nudgeHint")}
                    </span>
                  </div>
                  <div className="m" style={{ fontSize: 9.5, color: "var(--ink3)", marginTop: 5, lineHeight: 1.55 }}>
                    {t("workspace:registration.formula")}
                  </div>
                </div>

                <div style={{ marginBottom: 12 }}>
                  <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                    <SectionTitle>
                      {t("workspace:registration.controlPoints", { count: controlPoints.length })}
                    </SectionTitle>
                    <button
                      className="btn sm"
                      onClick={addControlPoint}
                      disabled={controlPoints.length >= MAX_CONTROL_POINTS}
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
                  <button
                    className="btn accent"
                    onClick={() => void runAutoRegister()}
                    disabled={
                      registering ||
                      !referenceSource ||
                      !moveSource ||
                      referenceSource.id === moveSource.id
                    }
                    style={{ width: "100%", justifyContent: "center" }}
                  >
                    {Ic.play}{" "}
                    {registering
                      ? t("workspace:registration.registering")
                      : t("workspace:registration.autoRegister")}
                  </button>
                  {autoResult && (
                    <div
                      style={{
                        marginTop: 6,
                        border: "1px solid var(--l1)",
                        borderRadius: 3,
                        padding: 8,
                        background: "var(--card)"
                      }}
                    >
                      <div className="row" style={{ justifyContent: "space-between", marginBottom: 4 }}>
                        <span className="chip">
                          {t("workspace:registration.score", { score: autoResult.score.toFixed(3) })}
                        </span>
                        {autoResult.lowConfidence ? (
                          <span className="chip warn">{t("workspace:registration.lowConfidence")}</span>
                        ) : (
                          <span className="chip ok">{t("workspace:registration.confident")}</span>
                        )}
                      </div>
                      <div className="m" style={{ fontSize: 10, color: "var(--ink2)", lineHeight: 1.65 }}>
                        {autoResult.method}
                        <br />
                        {t("workspace:registration.autoDxDy", {
                          dx: autoResult.dx.toFixed(3),
                          dy: autoResult.dy.toFixed(3)
                        })}
                        <br />
                        {t("workspace:registration.autoRotScale", {
                          rot: autoResult.rotationDeg.toFixed(3),
                          scale: autoResult.scale.toFixed(5)
                        })}
                        <br />
                        {t("workspace:registration.autoScoreTime", {
                          score: autoResult.score.toFixed(4),
                          ms: Math.round(autoResult.elapsedMs ?? 0)
                        })}
                      </div>
                      <button
                        className="btn accent"
                        onClick={applyAutoResult}
                        style={{ width: "100%", justifyContent: "center", marginTop: 6 }}
                      >
                        {t("workspace:registration.applyToTransform")}
                      </button>
                    </div>
                  )}
                </div>

                <div>
                  <SectionTitle>{t("workspace:registration.output")}</SectionTitle>
                  <button
                    className="btn accent"
                    onClick={() => void renderCopy()}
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
              </>
            ) : (
              <>
                <div style={{ marginBottom: 12 }}>
                  <SectionTitle>{t("workspace:stitch.configTitle")}</SectionTitle>
                  <div className="row" style={{ gap: 0, marginBottom: 8 }}>
                    {(["row", "col", "manual"] as const).map((layout) => (
                      <button
                        key={layout}
                        className={"btn sm" + (stitch.layout === layout ? " on" : "")}
                        onClick={() => updateStitch({ layout })}
                      >
                        {layout === "row"
                          ? t("workspace:stitch.row")
                          : layout === "col"
                            ? t("workspace:stitch.col")
                            : t("workspace:stitch.manual")}
                      </button>
                    ))}
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                    <NumberField
                      label={t("workspace:stitch.overlapPx")}
                      value={stitch.overlapPx ?? 0}
                      onChange={(value) => updateStitch({ overlapPx: value })}
                      min={0}
                      step={8}
                      width={72}
                      disabled={stitch.layout === "manual"}
                    />
                    <NumberField
                      label={t("workspace:stitch.featherPx")}
                      value={stitch.featherPx}
                      onChange={(value) => updateStitch({ featherPx: value })}
                      min={0}
                      max={1024}
                      step={8}
                      width={72}
                      disabled={stitch.layout === "manual"}
                    />
                    <NumberField
                      label={t("workspace:stitch.maxEdge")}
                      value={stitch.outputMaxEdge}
                      onChange={(value) => updateStitch({ outputMaxEdge: value })}
                      min={64}
                      max={WORKSPACE_MAX_OUTPUT_EDGE}
                      step={256}
                      width={72}
                    />
                    <label
                      className="m"
                      style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 10 }}
                    >
                      <span style={{ color: "var(--ink3)", whiteSpace: "nowrap" }}>
                        {t("workspace:stitch.bg")}
                      </span>
                      <input
                        type="color"
                        aria-label={t("workspace:stitch.backgroundAria")}
                        value={stitch.background}
                        onChange={(event) => updateStitch({ background: event.target.value.toUpperCase() })}
                        style={{ width: 34, height: 22, padding: 0, border: "1px solid var(--l2)", background: "var(--card)" }}
                      />
                      <span style={{ color: "var(--ink2)" }}>{stitch.background}</span>
                    </label>
                  </div>
                  <label
                    className="row m"
                    style={{ fontSize: 10.5, color: "var(--ink2)", gap: 6, marginTop: 8 }}
                  >
                    <input
                      type="checkbox"
                      checked={stitch.fullResolution === true}
                      onChange={(event) => updateStitch({ fullResolution: event.target.checked })}
                    />
                    {t("workspace:stitch.fullResolution")}
                  </label>
                  <div className="m" style={{ fontSize: 9.5, color: "var(--ink3)", marginTop: 5, lineHeight: 1.6 }}>
                    {t("workspace:stitch.limits", {
                      feather: Math.min(stitch.featherPx, stitch.overlapPx ?? 0)
                    })}
                  </div>
                </div>

                {stitch.layout === "manual" && (
                  <div style={{ marginBottom: 12 }}>
                    <SectionTitle>{t("workspace:stitch.manualTitle")}</SectionTitle>
                    {sources.length === 0 && (
                      <div className="m" style={{ fontSize: 10, color: "var(--ink3)" }}>
                        {t("workspace:stitch.manualEmpty")}
                      </div>
                    )}
                    {sources.map((source) => {
                      const itemTransform = manualStitchItemTransform(stitch.items, source.id);
                      return (
                        <div
                          key={source.id}
                          style={{
                            border: "1px solid var(--l1)",
                            borderRadius: 3,
                            padding: 6,
                            marginBottom: 6,
                            background: "var(--card)"
                          }}
                        >
                          <div
                            title={source.name}
                            style={{
                              fontSize: 10.5,
                              color: "var(--ink)",
                              marginBottom: 4,
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap"
                            }}
                          >
                            {source.name}
                          </div>
                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 }}>
                            <NumberField
                              stacked
                              label={t("workspace:registration.dx")}
                              value={displayNumber(itemTransform.dx)}
                              onChange={(value) => updateManualItem(source.id, { dx: value })}
                              width={112}
                            />
                            <NumberField
                              stacked
                              label={t("workspace:registration.dy")}
                              value={displayNumber(itemTransform.dy)}
                              onChange={(value) => updateManualItem(source.id, { dy: value })}
                              width={112}
                            />
                            <NumberField
                              stacked
                              label={t("workspace:stitch.rotationDeg")}
                              value={displayNumber(itemTransform.rotationDeg)}
                              onChange={(value) => updateManualItem(source.id, { rotationDeg: value })}
                              step={0.1}
                              width={112}
                            />
                            <NumberField
                              stacked
                              label={t("workspace:registration.scale")}
                              value={displayNumber(itemTransform.scale)}
                              onChange={(value) => updateManualItem(source.id, { scale: value })}
                              min={WORKSPACE_MIN_SCALE}
                              max={WORKSPACE_MAX_SCALE}
                              step={0.01}
                              width={112}
                            />
                            <NumberField
                              stacked
                              label={t("workspace:registration.pivotX")}
                              value={displayNumber(itemTransform.pivotX)}
                              onChange={(value) => updateManualItem(source.id, { pivotX: value })}
                              width={112}
                            />
                            <NumberField
                              stacked
                              label={t("workspace:registration.pivotY")}
                              value={displayNumber(itemTransform.pivotY)}
                              onChange={(value) => updateManualItem(source.id, { pivotY: value })}
                              width={112}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div>
                  <SectionTitle>{t("workspace:stitch.jobTitle")}</SectionTitle>
                  <div className="m" style={{ fontSize: 10, color: "var(--ink2)", lineHeight: 1.65, marginBottom: 6 }}>
                    {previewLayout.ok
                      ? t("workspace:stitch.jobSummary", {
                          width: previewLayout.width,
                          height: previewLayout.height,
                          count: previewLayout.placements.length
                        })
                      : t("workspace:stitch.jobRejected", { error: previewLayout.error })}
                    <br />
                    {t("workspace:stitch.jobNote")}
                  </div>
                  <div className="row" style={{ gap: 4 }}>
                    <button
                      className="btn accent"
                      onClick={() => void runStitch()}
                      disabled={
                        stitchStarting ||
                        stitchRunning ||
                        sources.length === 0 ||
                        !previewLayout.ok
                      }
                      style={{ flex: "1 1 auto", justifyContent: "center" }}
                    >
                      {Ic.play}{" "}
                      {stitchStarting
                        ? t("workspace:preview.starting")
                        : stitchRunning
                          ? t("workspace:preview.stitching")
                          : t("workspace:preview.runStitch")}
                    </button>
                    {stitchRunning && (
                      <button className="btn" onClick={() => void cancelStitch()}>
                        {t("workspace:preview.cancel")}
                      </button>
                    )}
                  </div>
                  {stitchJob && (
                    <div style={{ marginTop: 8 }}>
                      <div className="row" style={{ justifyContent: "space-between", fontSize: 10.5 }}>
                        <span className="m" style={{ color: "var(--ink2)" }}>
                          {stitchJob.status} - {stitchJob.phase}
                        </span>
                        <span className="m" style={{ color: "var(--ink3)" }}>
                          {Math.round(stitchJob.progress)}%
                        </span>
                      </div>
                      <ProgressBar
                        value={stitchJob.progress}
                        tone={
                          stitchJob.status === "error"
                            ? "var(--err)"
                            : stitchJob.status === "cancelled"
                              ? "var(--warn)"
                              : stitchJob.status === "done"
                                ? "var(--ok)"
                                : "var(--accent)"
                        }
                      />
                      <div className="m" style={{ fontSize: 10, color: "var(--ink3)", marginTop: 4, lineHeight: 1.55 }}>
                        {stitchJob.message}
                        {stitchJob.error ? `: ${stitchJob.error}` : ""}
                        {stitchJob.elapsedMs != null ? ` - ${stitchJob.elapsedMs} ms` : ""}
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
          </aside>
        </div>
      </div>
      <StatusBar items={statusItems} />
    </AppShell>
  );
}
