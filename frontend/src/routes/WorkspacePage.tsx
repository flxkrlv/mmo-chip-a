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
import { AppShell } from "../components/shell/AppShell";
import { StatusBar } from "../components/shell/StatusBar";
import { useToast } from "../components/Toast";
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
  zoomWorkspaceViewportAt,
  type DrawablePreviewImage,
  type WorkspaceViewport
} from "../lib/workspacePreview";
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
  type WorkspaceSession,
  type WorkspaceSource,
  type WorkspaceStitchConfig,
  type WorkspaceTransform
} from "shared/imageWorkspace";

const MAX_CONTROL_POINTS = 512;
const LIBRARY_PAGE_LIMIT = 200;
const PREVIEW_FALLBACK_DIM = 512;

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
  return (
    <AppShell breadcrumb="Image Workspace" meta="no project">
      <div style={{ flex: "1 1 auto", overflow: "auto", padding: "20px 24px 28px" }}>
        <div className="u" style={{ marginBottom: 6 }}>
          IMAGE WORKSPACE
        </div>
        <div style={{ fontSize: 13, color: "var(--ink)", marginBottom: 4 }}>
          Choose a project to open Registration + Photo Stitch.
        </div>
        <div
          className="m"
          style={{ fontSize: 11, color: "var(--ink3)", marginBottom: 16, lineHeight: 1.6 }}
        >
          Saved sessions, render/stitch outputs and project library sources live inside the
          project folder and travel with its ZIP.
        </div>
        {loading && (
          <div className="m" style={{ fontSize: 11, color: "var(--ink3)" }}>
            loading projects...
          </div>
        )}
        {!loading && dies.length === 0 && (
          <div className="m" style={{ fontSize: 11, color: "var(--ink3)" }}>
            No projects yet. Import a die from the Library first.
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
      <StatusBar items={["Image Workspace", "project required", "pick a project"]} />
    </AppShell>
  );
}

function WorkspaceEditor({ dieId, dieName }: { dieId: string; dieName: string | null }) {
  const toast = useToast();
  const dialog = useDialog();
  const navigate = useNavigate();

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
  const [name, setName] = useState("Untitled session");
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
  const dragRef = useRef<{ pointerId: number; lastX: number; lastY: number } | null>(null);
  const sourceSeqRef = useRef(0);
  const cpSeqRef = useRef(0);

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
      toast.error("Could not load sessions", (error as Error).message);
    } finally {
      setSessionsLoading(false);
    }
  }, [dieId, toast]);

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

  const canUndo = history.past.length > 0;
  const canRedo = history.future.length > 0;

  const undo = useCallback(() => {
    const result = undoWorkspaceHistory(history, transform);
    if (!result) return;
    setHistory(result.history);
    setTransform(result.transform);
    setMethod("manual");
  }, [history, transform]);

  const redo = useCallback(() => {
    const result = redoWorkspaceHistory(history, transform);
    if (!result) return;
    setHistory(result.history);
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
      toast.warning("Missing image dimensions", "Pick a reference and moving source with dimensions.");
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
  }, [applyTransformEdit, moveSource, referenceSource, toast]);

  // ---- Session actions ----
  const resetDraft = useCallback(() => {
    setSessionId(null);
    setSessionCreatedAt(null);
    setName("Untitled session");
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
  }, []);

  const handleNewSession = useCallback(async () => {
    if (sources.length > 0) {
      const ok = await dialog.confirm("Start a new session? Unsaved changes to this draft are lost.");
      if (!ok) return;
    }
    resetDraft();
  }, [dialog, resetDraft, sources.length]);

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
      toast.success("Session saved", saved.name);
    } catch (error) {
      toast.error("Save failed", (error as Error).message);
    } finally {
      setSaving(false);
    }
  }, [buildSnapshot, dieId, toast]);

  const deleteCurrentSession = useCallback(async () => {
    if (!sessionId) {
      resetDraft();
      return;
    }
    const ok = await dialog.confirm(
      `Delete saved session "${name.trim() || "Untitled session"}" from this project?`
    );
    if (!ok) return;
    try {
      await deleteWorkspaceSession(dieId, sessionId);
      setSessions((prev) => prev.filter((entry) => entry.id !== sessionId));
      resetDraft();
      toast.success("Session deleted");
    } catch (error) {
      toast.error("Delete failed", (error as Error).message);
    }
  }, [dialog, dieId, name, resetDraft, sessionId, toast]);

  // ---- Sources ----
  const addSource = useCallback(
    (asset: ImageLibraryAsset) => {
      if (sources.length >= WORKSPACE_MAX_SOURCES) {
        toast.warning("Source limit reached", `Image Workspace accepts up to ${WORKSPACE_MAX_SOURCES} sources.`);
        return;
      }
      if (sources.some((source) => source.scope === pickerScope && source.assetId === asset.id)) {
        toast.warning("Already in session", asset.name);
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
    [moveId, pickerScope, referenceId, sources, toast]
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
      toast.warning("Control point limit", `Maximum ${MAX_CONTROL_POINTS} pairs per session.`);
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
  }, [controlPoints.length, moveSource, referenceSource, toast]);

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
      toast.warning("No control points", "Add at least one reference/moving pair.");
      return;
    }
    applyTransformEdit(result.transform, false);
    setMethod("control-points");
    setFitInfo({ method: result.method, rms: result.rms });
    toast.success("Transform fitted", `${result.method} - RMS ${result.rms.toFixed(3)} px`);
  }, [applyTransformEdit, controlPoints, toast]);

  // ---- Auto registration ----
  const runAutoRegister = useCallback(async () => {
    if (!referenceSource || !moveSource || referenceSource.id === moveSource.id) {
      toast.warning("Pick two sources", "Reference and moving sources must be different.");
      return;
    }
    setRegistering(true);
    try {
      const result = await autoRegisterWorkspace(dieId, buildSnapshot());
      setAutoResult(result);
      if (result.lowConfidence) {
        toast.warning(
          "Low confidence match",
          `score ${result.score.toFixed(3)} - review before applying.`
        );
      } else {
        toast.success(
          "Auto-registration complete",
          `score ${result.score.toFixed(3)} - ${Math.round(result.elapsedMs ?? 0)} ms`
        );
      }
    } catch (error) {
      toast.error("Registration failed", (error as Error).message);
    } finally {
      setRegistering(false);
    }
  }, [buildSnapshot, dieId, moveSource, referenceSource, toast]);

  const applyAutoResult = useCallback(() => {
    if (!autoResult) return;
    applyTransformEdit(transformFromAutoResult(autoResult), false);
    setMethod("auto");
    toast.success("Auto result applied", `score ${autoResult.score.toFixed(3)}`);
  }, [applyTransformEdit, autoResult, toast]);

  // ---- Render registered copy ----
  const renderCopy = useCallback(async () => {
    if (!moveSource) {
      toast.warning("No moving source", "Add a moving image before saving a registered copy.");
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
        "Registered copy saved",
        `${response.asset.name} - ${response.width} x ${response.height} px`
      );
    } catch (error) {
      toast.error("Render failed", (error as Error).message);
    } finally {
      setRendering(false);
    }
  }, [buildSnapshot, dieId, moveSource, toast]);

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
      toast.warning("No stitch inputs", "Add sources from the library first.");
      return;
    }
    if (!previewLayout.ok) {
      toast.error("Stitch layout rejected", previewLayout.error);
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
        message: "Queued"
      });
    } catch (error) {
      toast.error("Stitch failed to start", (error as Error).message);
    } finally {
      setStitchStarting(false);
    }
  }, [buildSnapshot, dieId, previewLayout, sources.length, toast]);

  const cancelStitch = useCallback(async () => {
    if (!stitchJob) return;
    try {
      await cancelWorkspaceStitchJob(dieId, stitchJob.jobId);
      const view = await getWorkspaceStitchJob(dieId, stitchJob.jobId).catch(() => null);
      if (view) setStitchJob(view);
    } catch (error) {
      toast.error("Cancel failed", (error as Error).message);
    }
  }, [dieId, stitchJob, toast]);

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
        transform
      });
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
        background: stitch.background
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
    stitch.background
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
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, nudge, redo, undo]);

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
            name: `${name.trim() || "stitch"} stitched`,
            width: view.width ?? 0,
            height: view.height ?? 0,
            kind: "stitch"
          });
          setLibraryRefresh((n) => n + 1);
          toast.success(
            "Stitch complete",
            `${view.width ?? 0} x ${view.height ?? 0} px${view.elapsedMs != null ? ` - ${view.elapsedMs} ms` : ""}`
          );
          return;
        }
        if (view.status === "error") {
          toast.error("Stitch failed", view.error ?? view.message);
          return;
        }
        if (view.status === "cancelled") {
          toast.warning("Stitch cancelled");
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
        toast.error("Stitch status failed", message);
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

  // ---- Pointer pan handlers ----
  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      if (event.button !== 0) return;
      if (mode === "registration" && previewMode === "sxs") return;
      event.currentTarget.setPointerCapture(event.pointerId);
      dragRef.current = {
        pointerId: event.pointerId,
        lastX: event.clientX,
        lastY: event.clientY
      };
    },
    [mode, previewMode]
  );

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.lastX;
    const dy = event.clientY - drag.lastY;
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    setViewport((current) => panWorkspaceViewport(current, dx, dy));
  }, []);

  const onPointerUp = useCallback((event: ReactPointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Pointer capture may already be gone after cancel/blur.
    }
  }, []);

  const stitchRunning = stitchJob !== null && (stitchJob.status === "queued" || stitchJob.status === "running");

  const statusItems: ReactNode[] = [
    `${sources.length}/${WORKSPACE_MAX_SOURCES} sources`,
    mode === "registration"
      ? `dx ${transform.dx.toFixed(1)} dy ${transform.dy.toFixed(1)} rot ${transform.rotationDeg.toFixed(2)} deg scale ${transform.scale.toFixed(3)}`
      : `stitch ${stitch.layout}${previewLayout.ok ? ` ${previewLayout.width}x${previewLayout.height} px` : ` (${previewLayout.error})`}`,
    mode === "registration" ? `blend ${Math.round(blend * 100)}%` : `feather ${stitch.featherPx} px`,
    resultImage ? `last output: ${resultImage.name}` : "no output yet"
  ];

  const usedAssetKeys = useMemo(
    () => new Set(sources.map((source) => `${source.scope}:${source.assetId}`)),
    [sources]
  );

  return (
    <AppShell
      breadcrumb="Image Workspace"
      meta={dieName ?? dieId}
      onUndo={undo}
      onRedo={redo}
      canUndo={canUndo}
      canRedo={canRedo}
    >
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
              Registration
            </button>
            <button
              className={"btn" + (mode === "stitch" ? " on" : "")}
              onClick={() => setMode("stitch")}
            >
              Photo Stitch
            </button>
          </div>

          <select
            className="input m"
            aria-label="Saved sessions"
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
              {sessionsLoading ? "loading sessions..." : "New session (unsaved)"}
            </option>
            {sessions.map((session) => (
              <option key={session.id} value={session.id}>
                {session.name} [{session.mode}]
              </option>
            ))}
          </select>

          <input
            className="input"
            aria-label="Session name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Session name"
            style={{ width: 170, height: 24 }}
          />

          <button className="btn accent" onClick={() => void saveSession()} disabled={saving}>
            {Ic.check} {saving ? "saving..." : "Save session"}
          </button>
          <button
            className="btn"
            onClick={() => void deleteCurrentSession()}
            disabled={saving}
            title={sessionId ? "Delete saved session" : "Clear draft"}
          >
            {Ic.trash} {sessionId ? "Delete" : "Clear"}
          </button>
          <button className="btn ghost" onClick={() => void handleNewSession()} title="New unsaved session">
            {Ic.plus} New
          </button>

          <div style={{ flex: 1 }} />

          <span className="chip" title="Current fit status">
            {referenceSource ? "ref" : "no ref"} / {moveSource ? "move" : "no move"}
          </span>
          <button className="btn sm" onClick={undo} disabled={!canUndo} title="Undo transform (Ctrl+Z)">
            {Ic.undo} Undo
          </button>
          <button
            className="btn sm"
            onClick={redo}
            disabled={!canRedo}
            title="Redo transform (Ctrl+Shift+Z / Ctrl+Y)"
          >
            {Ic.redo} Redo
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
              <SectionTitle>LIBRARY</SectionTitle>
              <button
                className="btn ghost sm"
                onClick={() => setLibraryRefresh((n) => n + 1)}
                title="Refresh library"
              >
                {Ic.refresh}
              </button>
            </div>
            <div className="row" style={{ gap: 0, marginBottom: 6 }}>
              <button
                className={"btn sm" + (pickerScope === "project" ? " on" : "")}
                onClick={() => setPickerScope("project")}
              >
                Project
              </button>
              <button
                className={"btn sm" + (pickerScope === "global" ? " on" : "")}
                onClick={() => setPickerScope("global")}
              >
                Global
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
                loading library...
              </div>
            )}
            {!libraryLoading && !libraryError && libraryAssets.length === 0 && (
              <div className="m" style={{ fontSize: 10.5, color: "var(--ink3)", padding: "8px 0", lineHeight: 1.6 }}>
                No {pickerScope} library images. Upload some on the Images page.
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
                          ? "Already in this session"
                          : sources.length >= WORKSPACE_MAX_SOURCES
                            ? "Source limit reached"
                            : "Add to session"
                      }
                      onClick={() => addSource(asset)}
                    >
                      {used ? Ic.check : Ic.plus}
                    </button>
                  </div>
                );
              })}
            </div>

            <SectionTitle>SESSION SOURCES ({sources.length}/{WORKSPACE_MAX_SOURCES})</SectionTitle>
            {sources.length === 0 && (
              <div className="m" style={{ fontSize: 10.5, color: "var(--ink3)", lineHeight: 1.6 }}>
                Add images from the library above. The first source becomes reference, the
                second moving.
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
                            title="Move up"
                            onClick={() => moveSourceOrder(source.id, -1)}
                          >
                            {"\u2191"}
                          </button>
                          <button
                            className="btn ghost sm"
                            disabled={index === sources.length - 1}
                            title="Move down"
                            onClick={() => moveSourceOrder(source.id, 1)}
                          >
                            {"\u2193"}
                          </button>
                        </>
                      )}
                      <button
                        className="btn ghost sm"
                        title="Remove source"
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
                          Ref
                        </button>
                        <button
                          className={"btn sm" + (isMove ? " on" : "")}
                          onClick={() => setMoveSource(source.id)}
                        >
                          Move
                        </button>
                        {isReference && <span className="chip">reference</span>}
                        {isMove && <span className="chip ok">moving</span>}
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
                        {item === "overlay" ? "Overlay" : item === "sxs" ? "Side-by-side" : "Difference"}
                      </button>
                    ))}
                  </div>
                  <label className="row m" style={{ fontSize: 10, color: "var(--ink3)", gap: 4 }}>
                    moving opacity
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
                    title="Fit view (double-click canvas)"
                  >
                    {Ic.fit} Fit view
                  </button>
                  <span className="m" style={{ fontSize: 10, color: "var(--ink3)", width: 42, textAlign: "right" }}>
                    {zoomPercent}%
                  </span>
                </>
              ) : (
                <>
                  <span className="chip">
                    {previewLayout.ok
                      ? `${previewLayout.width} x ${previewLayout.height} px`
                      : `layout: ${previewLayout.error}`}
                  </span>
                  {previewLayout.ok && (
                    <span className="m" style={{ fontSize: 10, color: "var(--ink3)" }}>
                      {previewLayout.placements.length} inputs - {stitch.layout}
                    </span>
                  )}
                  <div style={{ flex: 1 }} />
                  <button
                    className="btn accent"
                    onClick={() => void runStitch()}
                    disabled={stitchStarting || stitchRunning || sources.length === 0 || !previewLayout.ok}
                  >
                    {Ic.play} {stitchStarting ? "starting..." : stitchRunning ? "stitching..." : "Run stitch"}
                  </button>
                  {stitchRunning && (
                    <button className="btn" onClick={() => void cancelStitch()}>
                      Cancel
                    </button>
                  )}
                  <button
                    className="btn sm"
                    onClick={() => setFitNonce((n) => n + 1)}
                    title="Fit view"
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
                aria-label="Image workspace preview"
                style={{
                  width: "100%",
                  height: "100%",
                  display: "block",
                  cursor:
                    mode === "registration" && previewMode === "sxs" ? "default" : "grab",
                  touchAction: "none"
                }}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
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
                <span className="chip dark">{mode === "registration" ? "registration" : "photo stitch"}</span>
                {mode === "registration" && (
                  <span className="chip dark">
                    {previewMode === "overlay" ? "overlay" : previewMode === "sxs" ? "side-by-side" : "difference"}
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
                  ? `${zoomPercent}% - drag pan / wheel zoom / double-click fit`
                  : `${zoomPercent}% - drag pan / wheel zoom`}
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
                    Add a reference and a moving image from the library on the left.
                    <br />
                    {mode === "registration"
                      ? "Registration aligns the moving image onto the reference."
                      : "Photo Stitch lays the ordered sources out into one project-library image."}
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
                  Assign one source as reference and another as moving.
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
                    Stitch layout rejected: {previewLayout.error}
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
                    {resultImage.kind === "stitch" ? "stitched" : "registered"} - project library -{" "}
                    {resultImage.width} x {resultImage.height} px
                  </div>
                </div>
                <div style={{ flex: 1 }} />
                <a
                  className="btn sm"
                  href={libraryOriginalUrl("project", resultImage.assetId, dieId, resultImage.assetId)}
                  download
                >
                  {Ic.download} Download
                </a>
                <button
                  className="btn sm"
                  onClick={() => navigate(`/images?die=${encodeURIComponent(dieId)}`)}
                >
                  {Ic.image} Open library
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
                  <SectionTitle>TRANSFORM (MOVING -&gt; REFERENCE)</SectionTitle>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                    <NumberField
                      label="dx"
                      value={displayNumber(transform.dx)}
                      onChange={(value) => updateTransform({ dx: value })}
                      step={1}
                      width={96}
                    />
                    <NumberField
                      label="dy"
                      value={displayNumber(transform.dy)}
                      onChange={(value) => updateTransform({ dy: value })}
                      step={1}
                      width={96}
                    />
                    <NumberField
                      label="rot deg"
                      value={displayNumber(transform.rotationDeg)}
                      onChange={(value) => updateTransform({ rotationDeg: value })}
                      step={0.1}
                      width={96}
                    />
                    <NumberField
                      label="scale"
                      value={displayNumber(transform.scale)}
                      onChange={(value) => updateTransform({ scale: value })}
                      step={0.01}
                      min={WORKSPACE_MIN_SCALE}
                      max={WORKSPACE_MAX_SCALE}
                      width={96}
                    />
                    <NumberField
                      label="pivot x"
                      value={displayNumber(transform.pivotX)}
                      onChange={(value) => updateTransform({ pivotX: value })}
                      step={1}
                      width={96}
                    />
                    <NumberField
                      label="pivot y"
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
                      flip X
                    </button>
                    <button
                      className={"btn sm" + (transform.flipY ? " on" : "")}
                      onClick={() => updateTransform({ flipY: !transform.flipY })}
                    >
                      flip Y
                    </button>
                    <button className="btn sm" onClick={resetTransform} title="Reset transform (pivot centred on the moving image)">
                      Reset
                    </button>
                    <button className="btn sm" onClick={invertTransformNow} title="Invert transform (moving -> reference becomes reference -> moving)">
                      Inverse
                    </button>
                    <button className="btn sm" onClick={fitToReference} disabled={!referenceSource || !moveSource}>
                      Fit to ref
                    </button>
                  </div>
                  <div className="row" style={{ gap: 4, marginTop: 6 }}>
                    <span className="m" style={{ fontSize: 9.5, color: "var(--ink3)" }}>
                      nudge
                    </span>
                    <button className="btn sm" onClick={() => nudge(-1, 0)} title="Nudge left 1 px (arrow keys; Shift+arrow = 10 px)">
                      {"\u2190"}
                    </button>
                    <button className="btn sm" onClick={() => nudge(0, -1)} title="Nudge up 1 px (Shift+arrow = 10 px)">
                      {"\u2191"}
                    </button>
                    <button className="btn sm" onClick={() => nudge(0, 1)} title="Nudge down 1 px (Shift+arrow = 10 px)">
                      {"\u2193"}
                    </button>
                    <button className="btn sm" onClick={() => nudge(1, 0)} title="Nudge right 1 px (Shift+arrow = 10 px)">
                      {"\u2192"}
                    </button>
                    <span className="m" style={{ fontSize: 9.5, color: "var(--ink3)" }}>
                      arrows 1 px, Shift 10 px
                    </span>
                  </div>
                  <div className="m" style={{ fontSize: 9.5, color: "var(--ink3)", marginTop: 5, lineHeight: 1.55 }}>
                    T(p) = pivot + scale * R(rot) * (p - pivot) + (dx, dy); pixel centres at
                    (i + 0.5, j + 0.5).
                  </div>
                </div>

                <div style={{ marginBottom: 12 }}>
                  <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                    <SectionTitle>CONTROL POINTS ({controlPoints.length})</SectionTitle>
                    <button
                      className="btn sm"
                      onClick={addControlPoint}
                      disabled={controlPoints.length >= MAX_CONTROL_POINTS}
                    >
                      {Ic.plus} Add pair
                    </button>
                  </div>
                  {controlPoints.length === 0 && (
                    <div className="m" style={{ fontSize: 10, color: "var(--ink3)", lineHeight: 1.6, marginBottom: 6 }}>
                      Add matched pairs (moving point -&gt; reference point). 1 pair = translation,
                      2 = exact similarity, 3+ = least-squares Procrustes.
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
                          pair #{index + 1}
                        </span>
                        <button
                          className="btn ghost sm"
                          onClick={() => removeControlPoint(point.id)}
                          title="Remove control point"
                        >
                          {Ic.trash}
                        </button>
                      </div>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 }}>
                        <NumberField
                          stacked
                          label="move x"
                          value={displayNumber(point.move.x)}
                          onChange={(value) => updateControlPoint(point.id, "move", "x", value)}
                          width={112}
                        />
                        <NumberField
                          stacked
                          label="move y"
                          value={displayNumber(point.move.y)}
                          onChange={(value) => updateControlPoint(point.id, "move", "y", value)}
                          width={112}
                        />
                        <NumberField
                          stacked
                          label="ref x"
                          value={displayNumber(point.ref.x)}
                          onChange={(value) => updateControlPoint(point.id, "ref", "x", value)}
                          width={112}
                        />
                        <NumberField
                          stacked
                          label="ref y"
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
                    Fit transform from points
                  </button>
                  {fitInfo && (
                    <div className="m" style={{ fontSize: 10, color: "var(--ink2)", marginTop: 5 }}>
                      fitted: {fitInfo.method} - RMS {fitInfo.rms.toFixed(3)} px
                    </div>
                  )}
                </div>

                <div style={{ marginBottom: 12 }}>
                  <SectionTitle>AUTOMATIC REGISTRATION</SectionTitle>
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
                    {Ic.play} {registering ? "registering..." : "Auto-register (NCC)"}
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
                        <span className="chip">score {autoResult.score.toFixed(3)}</span>
                        {autoResult.lowConfidence ? (
                          <span className="chip warn">low confidence</span>
                        ) : (
                          <span className="chip ok">confident</span>
                        )}
                      </div>
                      <div className="m" style={{ fontSize: 10, color: "var(--ink2)", lineHeight: 1.65 }}>
                        {autoResult.method}
                        <br />
                        dx {autoResult.dx.toFixed(3)} - dy {autoResult.dy.toFixed(3)}
                        <br />
                        rot {autoResult.rotationDeg.toFixed(3)} deg - scale {autoResult.scale.toFixed(5)}
                        <br />
                        score {autoResult.score.toFixed(4)} - {Math.round(autoResult.elapsedMs ?? 0)} ms
                      </div>
                      <button
                        className="btn accent"
                        onClick={applyAutoResult}
                        style={{ width: "100%", justifyContent: "center", marginTop: 6 }}
                      >
                        Apply to transform
                      </button>
                    </div>
                  )}
                </div>

                <div>
                  <SectionTitle>OUTPUT</SectionTitle>
                  <button
                    className="btn accent"
                    onClick={() => void renderCopy()}
                    disabled={rendering || !moveSource}
                    style={{ width: "100%", justifyContent: "center" }}
                  >
                    {Ic.download} {rendering ? "rendering..." : "Save registered copy"}
                  </button>
                  <div className="m" style={{ fontSize: 9.5, color: "var(--ink3)", marginTop: 5, lineHeight: 1.6 }}>
                    Renders the moving image through T to a transparent PNG (bounds shifted to
                    origin) and archives it in the project library. Originals never change.
                  </div>
                </div>
              </>
            ) : (
              <>
                <div style={{ marginBottom: 12 }}>
                  <SectionTitle>STITCH CONFIG</SectionTitle>
                  <div className="row" style={{ gap: 0, marginBottom: 8 }}>
                    {(["row", "col", "manual"] as const).map((layout) => (
                      <button
                        key={layout}
                        className={"btn sm" + (stitch.layout === layout ? " on" : "")}
                        onClick={() => updateStitch({ layout })}
                      >
                        {layout === "row" ? "Row" : layout === "col" ? "Column" : "Manual"}
                      </button>
                    ))}
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                    <NumberField
                      label="overlap px"
                      value={stitch.overlapPx ?? 0}
                      onChange={(value) => updateStitch({ overlapPx: value })}
                      min={0}
                      step={8}
                      width={72}
                      disabled={stitch.layout === "manual"}
                    />
                    <NumberField
                      label="feather px"
                      value={stitch.featherPx}
                      onChange={(value) => updateStitch({ featherPx: value })}
                      min={0}
                      max={1024}
                      step={8}
                      width={72}
                      disabled={stitch.layout === "manual"}
                    />
                    <NumberField
                      label="max edge"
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
                      <span style={{ color: "var(--ink3)", whiteSpace: "nowrap" }}>bg</span>
                      <input
                        type="color"
                        aria-label="Stitch background"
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
                    fullResolution (no 4096 px working fallback)
                  </label>
                  <div className="m" style={{ fontSize: 9.5, color: "var(--ink3)", marginTop: 5, lineHeight: 1.6 }}>
                    limits: 32 inputs, 16384 px source edge, 8192 px output edge, 64 MP output.
                    Feather {Math.min(stitch.featherPx, stitch.overlapPx ?? 0)} px on overlap only.
                  </div>
                </div>

                {stitch.layout === "manual" && (
                  <div style={{ marginBottom: 12 }}>
                    <SectionTitle>MANUAL PLACEMENTS</SectionTitle>
                    {sources.length === 0 && (
                      <div className="m" style={{ fontSize: 10, color: "var(--ink3)" }}>
                        Add sources to place them manually.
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
                              label="dx"
                              value={displayNumber(itemTransform.dx)}
                              onChange={(value) => updateManualItem(source.id, { dx: value })}
                              width={112}
                            />
                            <NumberField
                              stacked
                              label="dy"
                              value={displayNumber(itemTransform.dy)}
                              onChange={(value) => updateManualItem(source.id, { dy: value })}
                              width={112}
                            />
                            <NumberField
                              stacked
                              label="rotation deg"
                              value={displayNumber(itemTransform.rotationDeg)}
                              onChange={(value) => updateManualItem(source.id, { rotationDeg: value })}
                              step={0.1}
                              width={112}
                            />
                            <NumberField
                              stacked
                              label="scale"
                              value={displayNumber(itemTransform.scale)}
                              onChange={(value) => updateManualItem(source.id, { scale: value })}
                              min={WORKSPACE_MIN_SCALE}
                              max={WORKSPACE_MAX_SCALE}
                              step={0.01}
                              width={112}
                            />
                            <NumberField
                              stacked
                              label="pivot x"
                              value={displayNumber(itemTransform.pivotX)}
                              onChange={(value) => updateManualItem(source.id, { pivotX: value })}
                              width={112}
                            />
                            <NumberField
                              stacked
                              label="pivot y"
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
                  <SectionTitle>STITCH JOB</SectionTitle>
                  <div className="m" style={{ fontSize: 10, color: "var(--ink2)", lineHeight: 1.65, marginBottom: 6 }}>
                    {previewLayout.ok
                      ? `output ${previewLayout.width} x ${previewLayout.height} px, ${previewLayout.placements.length} inputs`
                      : `output rejected: ${previewLayout.error}`}
                    <br />
                    server-rendered with premultiplied bilinear sampling, archived as JPEG q90
                    into the project library.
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
                      {Ic.play} {stitchStarting ? "starting..." : stitchRunning ? "stitching..." : "Run stitch"}
                    </button>
                    {stitchRunning && (
                      <button className="btn" onClick={() => void cancelStitch()}>
                        Cancel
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
