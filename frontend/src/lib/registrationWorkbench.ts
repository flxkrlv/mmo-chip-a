/**
 * Pure workbench state helpers for advanced registration:
 * draft fitting, staleness, active preview model selection, model comparison
 * and export dimension estimates. All coordinates are native pixels.
 */
import {
  computeRegistrationStats,
  defaultModelSpec,
  fitPointsSignature,
  fitRegistrationModel,
  isValidRegistrationModel,
  legacySimilarityFromTransform,
  modelFingerprint,
  normalizeModelSpec,
  transformedBoundsForModel,
  type ControlPointRole,
  type RegistrationModel,
  type RegistrationModelKind,
  type RegistrationModelPoint,
  type RegistrationModelSpec,
  type RegistrationStats
} from "shared/registration";
import {
  defaultExportConfig,
  defaultRegistrationDisplay,
  normalizeExportConfig,
  normalizeRegistrationDisplay,
  normalizeTransform,
  type WorkspaceAppliedRegistration,
  type WorkspaceControlPoint,
  type WorkspaceExportConfig,
  type WorkspaceRegistration,
  type WorkspaceTransform
} from "shared/imageWorkspace";

export interface RegistrationDraft {
  spec: RegistrationModelSpec;
  model: RegistrationModel;
  fitPointIds: string[];
  fitPointCount: number;
  fitRms: number;
  checkRms?: number | null;
  checkPointCount?: number;
  signature: string;
  fittedAt: string;
}

export type FitDraftResult =
  | { ok: true; draft: RegistrationDraft }
  | { ok: false; error: string };

export const MINIMUM_FIT_POINTS: Record<RegistrationModelKind, number> = {
  translation: 1,
  similarity: 2,
  affine: 3,
  homography: 4,
  polynomial2: 6,
  polynomial3: 10,
  tps: 3,
  piecewiseAffine: 3
};

export function minimumFitPoints(kind: RegistrationModelKind): number {
  return MINIMUM_FIT_POINTS[kind] ?? 1;
}

export function toModelPoints(points: WorkspaceControlPoint[]): RegistrationModelPoint[] {
  return points.map((point) => ({
    id: point.id,
    role: (point.role ?? "fit") as ControlPointRole,
    ref: { x: point.ref.x, y: point.ref.y },
    move: { x: point.move.x, y: point.move.y }
  }));
}

export function fitRolePointIds(points: WorkspaceControlPoint[]): string[] {
  return points
    .filter((point) => (point.role ?? "fit") === "fit")
    .filter(
      (point) =>
        Number.isFinite(point.ref.x) &&
        Number.isFinite(point.ref.y) &&
        Number.isFinite(point.move.x) &&
        Number.isFinite(point.move.y)
    )
    .map((point) => point.id);
}

/** Fit a draft model over fit-role points and record its provenance metadata. */
export function createRegistrationDraft(
  rawSpec: RegistrationModelSpec,
  points: WorkspaceControlPoint[],
  pixelSizeUm: number | null = null
): FitDraftResult {
  const spec = normalizeModelSpec(rawSpec);
  const modelPoints = toModelPoints(points);
  const fitIds = fitRolePointIds(points);
  const fit = fitRegistrationModel(spec, modelPoints);
  if (!fit.ok) return { ok: false, error: fit.error };
  const stats = computeRegistrationStats(fit.model, spec, modelPoints, {
    pixelSizeUm
  });
  const draft: RegistrationDraft = {
    spec,
    model: fit.model,
    fitPointIds: fitIds,
    fitPointCount: fitIds.length,
    fitRms: stats.fitRms,
    checkRms: stats.checkCount > 0 ? stats.checkRms : null,
    checkPointCount: stats.checkCount,
    signature: fitPointsSignature(modelPoints, spec),
    fittedAt: new Date().toISOString()
  };
  return { ok: true, draft };
}

export function draftToApplied(draft: RegistrationDraft): WorkspaceAppliedRegistration {
  return {
    spec: normalizeModelSpec(draft.spec),
    model: draft.model,
    fitPointIds: [...draft.fitPointIds],
    fitPointCount: draft.fitPointCount,
    fitRms: draft.fitRms,
    checkRms: draft.checkRms ?? null,
    checkPointCount: draft.checkPointCount ?? 0,
    signature: draft.signature,
    fittedAt: draft.fittedAt
  };
}

/**
 * A fitted draft/applied model is stale when fit-role points changed since
 * it was fitted. Sessions saved before signatures existed fall back to
 * comparing the recorded fit point ids and count.
 */
export function isModelStale(
  fitted: { spec: RegistrationModelSpec; signature?: string; fitPointIds?: string[]; fitPointCount?: number },
  points: WorkspaceControlPoint[]
): boolean {
  const modelPoints = toModelPoints(points);
  if (typeof fitted.signature === "string" && fitted.signature.length > 0) {
    return fitPointsSignature(modelPoints, fitted.spec) !== fitted.signature;
  }
  const currentIds = fitRolePointIds(points);
  if (Array.isArray(fitted.fitPointIds)) {
    if (fitted.fitPointIds.length !== currentIds.length) return true;
    const set = new Set(currentIds);
    return fitted.fitPointIds.some((id) => !set.has(id));
  }
  return currentIds.length !== (fitted.fitPointCount ?? 0);
}

export function isAppliedStale(
  applied: WorkspaceAppliedRegistration | null | undefined,
  points: WorkspaceControlPoint[]
): boolean {
  if (!applied) return false;
  return isModelStale(applied, points);
}

export function isDraftStale(
  draft: RegistrationDraft | null | undefined,
  points: WorkspaceControlPoint[]
): boolean {
  if (!draft) return false;
  return isModelStale(draft, points);
}

export interface ActiveRegistration {
  source: "draft" | "applied" | "legacy";
  model: RegistrationModel;
  spec: RegistrationModelSpec;
  stats: RegistrationStats;
  modelKey: string;
  draftStale: boolean;
  appliedStale: boolean;
  /** Effective fitted RMS for the active model over current fit-role points. */
  fitRms: number;
}

export interface ResolveActiveRegistrationInput {
  transform: WorkspaceTransform;
  points: WorkspaceControlPoint[];
  registration: Pick<WorkspaceRegistration, "selectedModel" | "appliedModel">;
  draft: RegistrationDraft | null;
  pixelSizeUm?: number | null;
  loo?: boolean;
  highResidualPx?: number;
}

/**
 * Choose the model that drives the preview and diagnostics: a non-stale draft
 * wins over the applied model; otherwise the applied model; otherwise the
 * legacy base similarity transform. Stale drafts are not previewed.
 */
export function resolveActiveRegistration(input: ResolveActiveRegistrationInput): ActiveRegistration {
  const points = toModelPoints(input.points);
  const draftStale = isDraftStale(input.draft, input.points);
  const appliedStale = isAppliedStale(input.registration.appliedModel, input.points);
  const statsOptions = {
    pixelSizeUm: input.pixelSizeUm ?? null,
    loo: input.loo === true,
    highResidualPx: input.highResidualPx
  };
  if (input.draft && !draftStale) {
    const spec = normalizeModelSpec(input.draft.spec);
    const stats = computeRegistrationStats(input.draft.model, spec, points, statsOptions);
    return {
      source: "draft",
      model: input.draft.model,
      spec,
      stats,
      modelKey: modelFingerprint(input.draft.model, spec),
      draftStale,
      appliedStale,
      fitRms: stats.fitRms
    };
  }
  const applied = input.registration.appliedModel;
  if (applied) {
    const spec = normalizeModelSpec(applied.spec);
    const stats = computeRegistrationStats(applied.model, spec, points, statsOptions);
    return {
      source: "applied",
      model: applied.model,
      spec,
      stats,
      modelKey: modelFingerprint(applied.model, spec),
      draftStale,
      appliedStale,
      fitRms: stats.fitRms
    };
  }
  const legacy = legacySimilarityFromTransform(normalizeTransform(input.transform));
  const spec: RegistrationModelSpec = {
    ...defaultModelSpec("similarity"),
    allowReflection: true
  };
  const stats = computeRegistrationStats(legacy, spec, points, statsOptions);
  return {
    source: "legacy",
    model: legacy,
    spec,
    stats,
    modelKey: modelFingerprint(legacy, spec),
    draftStale,
    appliedStale,
    fitRms: stats.fitRms
  };
}

export interface ModelComparisonRow {
  spec: RegistrationModelSpec;
  ok: boolean;
  error?: string;
  modelKind: RegistrationModelKind;
  fitCount: number;
  checkCount: number;
  fitRms: number;
  checkRms: number | null;
  rmse: number;
  max: number;
  p95: number;
  looRms: number | null;
  looHint: string | null;
  modelKey?: string;
}

/** Fit each candidate spec on fit-role points and report fit/check RMSE. */
export function compareRegistrationModels(
  points: WorkspaceControlPoint[],
  specs: RegistrationModelSpec[],
  options: { pixelSizeUm?: number | null; loo?: boolean } = {}
): ModelComparisonRow[] {
  const modelPoints = toModelPoints(points);
  return specs.map((rawSpec) => {
    const spec = normalizeModelSpec(rawSpec);
    const fit = fitRegistrationModel(spec, modelPoints);
    if (!fit.ok) {
      return {
        spec,
        ok: false,
        error: fit.error,
        modelKind: spec.kind,
        fitCount: 0,
        checkCount: 0,
        fitRms: 0,
        checkRms: null,
        rmse: 0,
        max: 0,
        p95: 0,
        looRms: null,
        looHint: null
      };
    }
    const stats = computeRegistrationStats(fit.model, spec, modelPoints, {
      pixelSizeUm: options.pixelSizeUm ?? null,
      loo: options.loo === true
    });
    return {
      spec,
      ok: true,
      modelKind: spec.kind,
      fitCount: stats.fitCountUsed,
      checkCount: stats.checkCountUsed,
      fitRms: stats.fitRms,
      checkRms: stats.checkCountUsed > 0 ? stats.checkRms : null,
      rmse: stats.rmse,
      max: stats.max,
      p95: stats.p95,
      looRms: stats.looRms,
      looHint: stats.looHint,
      modelKey: modelFingerprint(fit.model, spec)
    };
  });
}

export function defaultCompareModelSpecs(): RegistrationModelSpec[] {
  return [
    defaultModelSpec("translation"),
    { ...defaultModelSpec("similarity"), allowReflection: true },
    defaultModelSpec("affine"),
    defaultModelSpec("homography"),
    defaultModelSpec("polynomial2"),
    defaultModelSpec("polynomial3"),
    defaultModelSpec("tps"),
    { ...defaultModelSpec("piecewiseAffine"), piecewiseClamp: true }
  ];
}

export function compareSpecsEqual(a: RegistrationModelSpec, b: RegistrationModelSpec): boolean {
  const x = normalizeModelSpec(a);
  const y = normalizeModelSpec(b);
  return (
    x.kind === y.kind &&
    x.allowReflection === y.allowReflection &&
    x.tpsSmoothing === y.tpsSmoothing &&
    x.piecewiseClamp === y.piecewiseClamp
  );
}

export interface OutputSizeEstimate {
  width: number;
  height: number;
  frame: "reference" | "movingBounds";
  valid: boolean;
  reason?: string;
}

/** Estimate registered copy dimensions using the same frame rules as export. */
export function estimateRegistrationOutput(args: {
  frame: WorkspaceExportConfig["frame"];
  refWidth: number;
  refHeight: number;
  moveWidth: number;
  moveHeight: number;
  model: RegistrationModel;
}): OutputSizeEstimate {
  const { frame, refWidth, refHeight, moveWidth, moveHeight, model } = args;
  if (frame === "reference") {
    const width = Math.round(refWidth);
    const height = Math.round(refHeight);
    if (!(width > 0) || !(height > 0)) {
      return { width: 0, height: 0, frame, valid: false, reason: "missing_reference" };
    }
    return { width, height, frame, valid: true };
  }
  if (!(moveWidth > 0) || !(moveHeight > 0)) {
    return { width: 0, height: 0, frame, valid: false, reason: "missing_moving" };
  }
  const bounds = transformedBoundsForModel(model, moveWidth, moveHeight, 64);
  if (!bounds || !Number.isFinite(bounds.width) || !Number.isFinite(bounds.height) || bounds.width <= 0 || bounds.height <= 0) {
    return { width: 0, height: 0, frame, valid: false, reason: "degenerate_model" };
  }
  const x0 = Math.floor(bounds.x);
  const y0 = Math.floor(bounds.y);
  return {
    width: Math.ceil(bounds.x + bounds.width) - x0,
    height: Math.ceil(bounds.y + bounds.height) - y0,
    frame,
    valid: true
  };
}

/** Normalized export settings for a session schema version. */
export function normalizeSessionExportConfig(
  raw: Partial<WorkspaceExportConfig> | null | undefined,
  schemaVersion: 1 | 2
): WorkspaceExportConfig {
  return normalizeExportConfig(raw, schemaVersion);
}

export interface WorkbenchSnapshot {
  controlPoints: WorkspaceControlPoint[];
  registration: WorkspaceRegistration;
  exportConfig: WorkspaceExportConfig;
  draft: RegistrationDraft | null;
}

export function cloneWorkbenchSnapshot(snapshot: WorkbenchSnapshot): WorkbenchSnapshot {
  return {
    controlPoints: snapshot.controlPoints.map((point) => ({
      id: point.id,
      role: point.role,
      ref: { x: point.ref.x, y: point.ref.y },
      move: { x: point.move.x, y: point.move.y }
    })),
    registration: {
      selectedModel: normalizeModelSpec(snapshot.registration.selectedModel),
      appliedModel: snapshot.registration.appliedModel
        ? {
            ...snapshot.registration.appliedModel,
            spec: normalizeModelSpec(snapshot.registration.appliedModel.spec),
            fitPointIds: [...snapshot.registration.appliedModel.fitPointIds],
            model: JSON.parse(JSON.stringify(snapshot.registration.appliedModel.model)) as RegistrationModel
          }
        : null,
      display: normalizeRegistrationDisplay(snapshot.registration.display)
    },
    exportConfig: { ...snapshot.exportConfig },
    draft: snapshot.draft
      ? {
          ...snapshot.draft,
          spec: normalizeModelSpec(snapshot.draft.spec),
          fitPointIds: [...snapshot.draft.fitPointIds],
          model: JSON.parse(JSON.stringify(snapshot.draft.model)) as RegistrationModel
        }
      : null
  };
}

/** Fresh workbench state for a new session (or a legacy session without blocks). */
export function createDefaultWorkbenchSnapshot(schemaVersion: 1 | 2 = 2): WorkbenchSnapshot {
  return {
    controlPoints: [],
    registration: {
      selectedModel: defaultModelSpec("similarity"),
      appliedModel: null,
      display: defaultRegistrationDisplay()
    },
    exportConfig: defaultExportConfig(schemaVersion),
    draft: null
  };
}

/** Build the workbench snapshot from a loaded/saved session. */
export function workbenchSnapshotFromSession(
  session: {
    schemaVersion?: 1 | 2;
    controlPoints?: unknown;
    registration?: unknown;
    exportConfig?: Partial<WorkspaceExportConfig>;
  }
): WorkbenchSnapshot {
  const version: 1 | 2 = session.schemaVersion === 2 ? 2 : 1;
  return {
    controlPoints: normalizeWorkspaceControlPoints(session.controlPoints),
    registration: normalizeWorkspaceRegistration(session.registration),
    exportConfig: normalizeExportConfig(session.exportConfig, version),
    draft: null
  };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Normalize a loaded session registration block defensively. */
export function normalizeWorkspaceRegistration(raw: unknown): WorkspaceRegistration {
  const source = isRecord(raw) ? raw : {};
  const selectedModel = normalizeModelSpec(source.selectedModel);
  const display = normalizeRegistrationDisplay(isRecord(source.display) ? source.display : undefined);
  let appliedModel: WorkspaceAppliedRegistration | null = null;
  const applied = source.appliedModel;
  if (isRecord(applied) && isValidRegistrationModel(applied.model)) {
    const spec = normalizeModelSpec(applied.spec);
    const fitPointIds = Array.isArray(applied.fitPointIds)
      ? applied.fitPointIds.filter((id): id is string => typeof id === "string")
      : [];
    const fitRms = finiteOrNull(applied.fitRms);
    if (fitRms !== null) {
      appliedModel = {
        spec,
        model: applied.model,
        fitPointIds,
        fitPointCount: Math.max(0, Math.round(finiteOrNull(applied.fitPointCount) ?? fitPointIds.length)),
        fitRms,
        fitRmsUm: finiteOrNull(applied.fitRmsUm),
        checkRms: finiteOrNull(applied.checkRms),
        checkRmsUm: finiteOrNull(applied.checkRmsUm),
        checkPointCount: Math.max(0, Math.round(finiteOrNull(applied.checkPointCount) ?? 0)),
        signature: typeof applied.signature === "string" ? applied.signature : undefined,
        fittedAt:
          typeof applied.fittedAt === "string" && applied.fittedAt.length > 0
            ? applied.fittedAt
            : new Date(0).toISOString()
      };
    }
  }
  return { selectedModel, appliedModel, display };
}

/** Clamp and normalize loaded control points to the safe storage contract. */
export function normalizeWorkspaceControlPoints(raw: unknown): WorkspaceControlPoint[] {
  if (!Array.isArray(raw)) return [];
  const out: WorkspaceControlPoint[] = [];
  const used = new Set<string>();
  for (let index = 0; index < raw.length && out.length < 512; index++) {
    const entry = raw[index];
    if (!isRecord(entry)) continue;
    const ref = isRecord(entry.ref) ? entry.ref : null;
    const move = isRecord(entry.move) ? entry.move : null;
    if (!ref || !move) continue;
    const rx = finiteOrNull(ref.x);
    const ry = finiteOrNull(ref.y);
    const mx = finiteOrNull(move.x);
    const my = finiteOrNull(move.y);
    if (rx === null || ry === null || mx === null || my === null) continue;
    let id =
      typeof entry.id === "string" && entry.id.trim().length > 0
        ? entry.id.trim().slice(0, 128)
        : `cp-loaded-${index + 1}`;
    if (used.has(id)) {
      let suffix = 2;
      while (used.has(`${id}-${suffix}`)) suffix++;
      id = `${id}-${suffix}`;
    }
    used.add(id);
    const role = entry.role === "check" || entry.role === "disabled" ? entry.role : "fit";
    out.push({ id, role, ref: { x: rx, y: ry }, move: { x: mx, y: my } });
  }
  return out;
}

/** Shared preview key for the deformed renderer (source + frame + model). */
export function deformationRenderKey(args: {
  sourceKey: string;
  refWidth: number;
  refHeight: number;
  moveWidth: number;
  moveHeight: number;
  model: RegistrationModel;
  interpolation?: string;
}): string {
  return [
    args.sourceKey,
    `${args.refWidth}x${args.refHeight}`,
    `${args.moveWidth}x${args.moveHeight}`,
    args.interpolation ?? "bilinear",
    modelFingerprint(args.model)
  ].join("|");
}
