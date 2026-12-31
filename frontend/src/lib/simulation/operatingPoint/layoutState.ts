/**
 * layoutState.ts — pure resolution of the DC operating-point state shown in
 * NetlistDraw layout settings.
 *
 * The resolver never applies a stale or insufficiently mapped snapshot. Its
 * output is a serializable description of the status, exact reason, preview
 * diagnostics and the precomputed NetlistDraw hints (only when usable).
 */

import type { AnalogDevice } from "shared";
import type { SpiceModelSelection } from "shared/spiceModels";
import type {
  DeviceOperatingPoint,
  ElectricalInfluence,
  ElectricalLayoutHints,
  RowLimitMode,
} from "netlistdraw";
import { buildPrimitiveBindings, type PrimitiveBindingDiagnostic } from "./bindings";
import { freshRegions, type PrimitiveBinding } from "./regions";
import {
  buildDerivedOpDeck,
  type DeckBuildResult,
} from "./deck";
import { computeOperatingPointFingerprints } from "./fingerprints";
import {
  buildDutMappingContext,
  isDcSetupConfigured,
  type DutMappingContext,
} from "./integration";
import { buildHierarchyNodeMap } from "./nodeMapping";
import { remapSnapshot } from "./runner";
import type { DcOperatingPointStore } from "./store";
import type {
  DcOperatingPointSnapshot,
  DcSetupConfig,
  DiagnosticMessage,
  NodeMappingResult,
  OperatingPointBackend,
  OperatingPointScope,
} from "./types";
import { operatingPointRunKey } from "./runs";

export type OperatingPointLayoutStatus =
  | "disabled"
  | "notConfigured"
  | "readyToRun"
  | "running"
  | "valid"
  | "partial"
  | "stale"
  | "failed"
  | "unavailable";

export const LAYOUT_STATUS_KEYS: Record<OperatingPointLayoutStatus, string> = {
  disabled: "operatingPoint:status.disabled",
  notConfigured: "operatingPoint:status.notConfigured",
  readyToRun: "operatingPoint:status.readyToRun",
  running: "operatingPoint:status.running",
  valid: "operatingPoint:status.valid",
  partial: "operatingPoint:status.partial",
  stale: "operatingPoint:status.stale",
  failed: "operatingPoint:status.failed",
  unavailable: "operatingPoint:status.unavailable",
};

/** Exact i18n keys for each reason required by the layout UI. */
export const LAYOUT_REASON_KEYS = {
  modelsRequired: "operatingPoint:layout.reasonModelsRequired",
  excitationRequired: "operatingPoint:layout.reasonExcitationRequired",
  noOperatingPoint: "operatingPoint:layout.reasonNoOperatingPoint",
  outdated: "operatingPoint:layout.reasonOutdated",
  simulationFailed: "operatingPoint:layout.reasonSimulationFailed",
  insufficientMapping: "operatingPoint:layout.reasonInsufficientMapping",
  otherBlock: "operatingPoint:layout.reasonOtherBlock",
  notConfigured: "operatingPoint:layout.reasonNotConfigured",
} as const;

export type OperatingPointLayoutReason = keyof typeof LAYOUT_REASON_KEYS | null;

export interface OperatingPointLayoutContext {
  dieId: string;
  projectId?: string;
  scope: OperatingPointScope;
  dutLabel?: string;
  dutName?: string;
  dutNetlist: string;
  customTestbenchNetlist: string;
  selection?: SpiceModelSelection;
  customModels?: string;
  namedNets: Map<number, string>;
  /** Explicit deck net aliases (net id → exported alias). */
  netAliases?: Map<number, string>;
  /** Extracted analog devices used to bind deck primitives to schematic symbols. */
  devices?: AnalogDevice[];
  selectedDeviceNames?: string[];
  backend: OperatingPointBackend;
  binPath?: string;
}

export interface ResolveOperatingPointLayoutInput {
  enabled: boolean;
  context: OperatingPointLayoutContext | null | undefined;
  voltageInfluence: ElectricalInfluence;
  store: DcOperatingPointStore;
  /** Set when a run is in flight from this component (before the store notifies). */
  localRunning?: boolean;
  /** True/false when the shared in-flight run registry recognizes the scope. */
  running?: boolean;
}

export interface OperatingPointLayoutResolution {
  status: OperatingPointLayoutStatus;
  statusKey: string;
  reason: OperatingPointLayoutReason;
  reasonKey: string | null;
  /** True only when fresh, sufficiently mapped hints may be handed to NetlistDraw. */
  canApplyHints: boolean;
  /** Placement hints — present only when enabled and fresh/mapped. */
  hints?: ElectricalLayoutHints;
  /** Hints for the independent DC voltage overlay (independent of `enabled`). */
  overlayHints?: ElectricalLayoutHints;
  /** Exporter-confirmed primitive bindings used for this resolution. */
  primitiveBindings?: PrimitiveBinding[];
  /** Fresh per-instance operating region points (independent of `enabled`). */
  regionPoints?: DeviceOperatingPoint[];
  /** Binding diagnostics explaining unbound or ambiguous devices. */
  bindingDiagnostics?: PrimitiveBindingDiagnostic[];
  snapshot?: DcOperatingPointSnapshot;
  snapshotFresh: boolean;
  staleReasons: string[];
  config?: DcSetupConfig;
  configured: boolean;
  deckResult?: DeckBuildResult;
  mapping?: DutMappingContext;
  nodeMapping?: NodeMappingResult;
  otherBlockSnapshot?: DcOperatingPointSnapshot;
  diagnostics: DiagnosticMessage[];
  mappedCount: number;
  totalCount: number;
  running: boolean;
}

function dedupeMessages(messages: DiagnosticMessage[]): DiagnosticMessage[] {
  const seen = new Set<string>();
  const out: DiagnosticMessage[] = [];
  for (const message of messages) {
    const key = `${message.severity}|${message.code}|${message.message}|${message.detail ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(message);
  }
  return out;
}

function scopeMatches(a: OperatingPointScope, b: OperatingPointScope): boolean {
  return a.kind === b.kind
    && a.name === b.name
    && (a.instancePath ?? "") === (b.instancePath ?? "");
}

function deckMessagesOf(deck: DeckBuildResult): DiagnosticMessage[] {
  const messages: DiagnosticMessage[] = [
    ...deck.messages,
    ...deck.errors,
    ...deck.warnings,
    ...(deck.diagnostics.controlBlocks.warnings ?? []).map((warning) => ({
      code: "control_warning",
      severity: "warning" as const,
      message: warning,
    })),
  ];
  return messages;
}

function mappingMessagesOf(mapping: NodeMappingResult | undefined): DiagnosticMessage[] {
  if (!mapping) return [];
  const messages: DiagnosticMessage[] = [];
  for (const warning of mapping.warnings) {
    messages.push({ code: "node_mapping", severity: "warning", message: warning });
  }
  for (const ignored of mapping.ignored) {
    messages.push({
      code: "node_mapping_ignored",
      severity: "warning",
      message: `Net "${ignored.name}" excluded from hints: ${ignored.reason}.`,
    });
  }
  return messages;
}

const EMPTY: Omit<OperatingPointLayoutResolution, "status" | "statusKey" | "reason" | "reasonKey"> = {
  canApplyHints: false,
  snapshotFresh: false,
  staleReasons: [],
  configured: false,
  diagnostics: [],
  mappedCount: 0,
  totalCount: 0,
  running: false,
};

function result(
  status: OperatingPointLayoutStatus,
  reason: OperatingPointLayoutReason,
  extra: Partial<OperatingPointLayoutResolution> = {},
): OperatingPointLayoutResolution {
  return {
    ...EMPTY,
    status,
    statusKey: LAYOUT_STATUS_KEYS[status],
    reason,
    reasonKey: reason ? LAYOUT_REASON_KEYS[reason] : null,
    ...extra,
  };
}

/**
 * Resolve the operating-point layout state from persisted config/snapshot and
 * current electrical inputs. Pure with respect to the store (read-only).
 */
export function resolveOperatingPointLayout(
  input: ResolveOperatingPointLayoutInput,
): OperatingPointLayoutResolution {
  const outcome = resolveOperatingPointLayoutEnabled(input);
  if (input.enabled) return outcome;
  const overlayHints =
    outcome.status === "valid" || outcome.status === "partial"
      ? outcome.hints ?? outcome.overlayHints
      : outcome.overlayHints;
  return {
    ...outcome,
    status: "disabled",
    statusKey: LAYOUT_STATUS_KEYS.disabled,
    reason: null,
    reasonKey: null,
    canApplyHints: false,
    hints: undefined,
    ...(overlayHints ? { overlayHints } : {}),
  };
}

function resolveOperatingPointLayoutEnabled(
  input: ResolveOperatingPointLayoutInput,
): OperatingPointLayoutResolution {
  const context = input.context;
  if (!context || !context.dieId || !context.scope?.name || !String(context.dutNetlist ?? "").trim()) {
    return result("unavailable", "noOperatingPoint", {
      running: !!input.localRunning || !!input.running,
    });
  }

  const projectId = context.projectId ?? context.dieId;
  const storeKey = { projectId, dieId: context.dieId, scope: context.scope };
  const runKey = operatingPointRunKey({ projectId, dieId: context.dieId, scope: context.scope });
  const running = !!input.localRunning || !!input.running;

  const config = input.store.getDcSetupConfig(storeKey);
  const effectiveConfig: DcSetupConfig = config ?? { mode: "dcSetup", excitations: [] };
  const mapping = buildDutMappingContext({
    scope: context.scope,
    dutNetlist: context.dutNetlist,
    namedNets: context.namedNets,
    netAliases: context.netAliases,
    selectedDeviceNames: context.selectedDeviceNames,
    config: effectiveConfig,
  });
  const deckResult = buildDerivedOpDeck({
    scope: context.scope,
    dutNetlist: context.dutNetlist,
    dutName: context.dutName,
    dutLabel: context.dutLabel,
    terminals: mapping.terminals,
    config: effectiveConfig,
    composedNetlist: effectiveConfig.mode === "customTestbench"
      ? context.customTestbenchNetlist
      : undefined,
    selection: context.selection,
    customModels: context.customModels,
  });
  const fingerprints = computeOperatingPointFingerprints({
    scope: context.scope,
    dutNetlist: context.dutNetlist,
    config: effectiveConfig,
    selection: context.selection,
    customModels: context.customModels,
    customTestbenchText: effectiveConfig.mode === "customTestbench"
      ? context.customTestbenchNetlist
      : "",
    mapping: {
      exportedNames: mapping.exportedNames,
      instancePath: context.scope.instancePath,
    },
  });
  const lookup = input.store.getSnapshotForCurrent(storeKey, fingerprints);
  const snapshot = lookup.snapshot;
  const modelsMissing = deckResult.diagnostics.modelValidation.missingModels.length > 0;
  const configured = !!config && isDcSetupConfigured(config);
  const bindingResult = buildPrimitiveBindings({
    deck: deckResult.deck,
    devices: context.devices ?? [],
    selectedDeviceNames: context.selectedDeviceNames,
  });
  const primitiveBindings = bindingResult.bindings;
  const regionPoints = snapshot && primitiveBindings.length > 0
    ? freshRegions(snapshot, fingerprints, primitiveBindings, context.backend, context.scope)
    : undefined;

  const base = {
    config,
    configured,
    deckResult,
    mapping,
    running,
    totalCount: mapping.namedNets.size,
    primitiveBindings,
    bindingDiagnostics: bindingResult.diagnostics,
    ...(regionPoints ? { regionPoints } : {}),
  } satisfies Partial<OperatingPointLayoutResolution>;

  if (running) {
    return result("running", null, {
      ...base,
      ...(snapshot ? { snapshot, snapshotFresh: lookup.fresh, staleReasons: lookup.staleReasons } : {}),
      diagnostics: dedupeMessages([
        ...deckMessagesOf(deckResult),
        ...(snapshot?.diagnostics.messages ?? []),
      ]),
    });
  }

  if (snapshot) {
    const snapshotMessages = snapshot.diagnostics.messages ?? [];
    const snapshotMapping = remapSnapshot(snapshot, {
      namedNets: mapping.namedNets,
      exportedNames: mapping.exportedNames,
      globals: mapping.globals,
      hierarchyNodes: buildHierarchyNodeMap(deckResult.deck),
    });
    const diagnostics = dedupeMessages([
      ...deckMessagesOf(deckResult),
      ...snapshotMessages,
      ...mappingMessagesOf(snapshotMapping),
    ]);

    if (!lookup.fresh) {
      return result("stale", "outdated", {
        ...base,
        snapshot,
        snapshotFresh: false,
        staleReasons: lookup.staleReasons,
        nodeMapping: snapshotMapping,
        mappedCount: snapshotMapping.mappedCount,
        totalCount: snapshotMapping.totalCount || mapping.namedNets.size,
        diagnostics,
      });
    }

    if (snapshot.status === "failed" || snapshot.status === "invalid") {
      return result("failed", "simulationFailed", {
        ...base,
        snapshot,
        snapshotFresh: true,
        nodeMapping: snapshotMapping,
        mappedCount: snapshotMapping.mappedCount,
        totalCount: snapshotMapping.totalCount || mapping.namedNets.size,
        diagnostics,
      });
    }

    const total = snapshotMapping.totalCount || mapping.namedNets.size;
    const mapped = snapshotMapping.mappedCount;
    if (total > 0 && mapped === 0) {
      return result("unavailable", "insufficientMapping", {
        ...base,
        snapshot,
        snapshotFresh: true,
        nodeMapping: snapshotMapping,
        mappedCount: mapped,
        totalCount: total,
        diagnostics,
      });
    }

    const partial = snapshot.status === "partial"
      || (total > 0 && mapped < total)
      || snapshotMapping.ignored.length > 0
      || snapshot.diagnostics.ngspiceErrors !== undefined && snapshot.diagnostics.ngspiceErrors.length > 0;

    if (mapped > 0 && Object.keys(snapshotMapping.hints).length > 0) {
      const hints: ElectricalLayoutHints = {
        nodes: snapshotMapping.hints,
        influence: input.voltageInfluence,
        ...(snapshotMapping.referenceVoltage !== undefined ? { referenceVoltage: snapshotMapping.referenceVoltage } : {}),
        ...(snapshotMapping.supplyVoltage !== undefined ? { supplyVoltage: snapshotMapping.supplyVoltage } : {}),
      };
      return result(partial ? "partial" : "valid", null, {
        ...base,
        snapshot,
        snapshotFresh: true,
        nodeMapping: snapshotMapping,
        mappedCount: mapped,
        totalCount: total,
        hints,
        overlayHints: hints,
        canApplyHints: true,
        diagnostics,
      });
    }

    return result("unavailable", "insufficientMapping", {
      ...base,
      snapshot,
      snapshotFresh: true,
      nodeMapping: snapshotMapping,
      mappedCount: mapped,
      totalCount: total,
      diagnostics,
    });
  }

  // No snapshot for the current scope yet.
  const other = input.store.listSnapshotsForDie(projectId, context.dieId)
    .find((candidate) => !scopeMatches(candidate.scope, context.scope));
  const diagnostics = dedupeMessages(deckMessagesOf(deckResult));

  if (modelsMissing) {
    return result("notConfigured", "modelsRequired", {
      ...base,
      ...(other ? { otherBlockSnapshot: other } : {}),
      diagnostics,
    });
  }

  if (!config) {
    if (other) {
      return result("unavailable", "otherBlock", {
        ...base,
        otherBlockSnapshot: other,
        diagnostics,
      });
    }
    return result("notConfigured", "notConfigured", { ...base, diagnostics });
  }

  if (!configured || !deckResult.valid) {
    return result("notConfigured", configured ? "excitationRequired" : "excitationRequired", {
      ...base,
      ...(other ? { otherBlockSnapshot: other } : {}),
      diagnostics,
    });
  }

  return result("readyToRun", null, {
    ...base,
    ...(other ? { otherBlockSnapshot: other } : {}),
    diagnostics,
  });
}

/** Vertical placement options derived from preferences (independent of OP). */
export function verticalPlacementFromPreferences(input: {
  maxDeviceRows: number | null;
  rowLimitMode: RowLimitMode;
}): { maxRows?: number; mode?: RowLimitMode } {
  if (
    typeof input.maxDeviceRows !== "number"
    || !Number.isInteger(input.maxDeviceRows)
    || input.maxDeviceRows < 1
  ) {
    return {};
  }
  return { maxRows: input.maxDeviceRows, mode: input.rowLimitMode === "strict" ? "strict" : "soft" };
}
