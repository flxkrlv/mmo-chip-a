/**
 * runner.ts — acquire a DC operating point by running a derived `.op` deck.
 *
 * Works with both the existing WASM worker and the server-side ngspice API via
 * injectable dependencies (defaults: `spiceService`). Handles timeout, external
 * cancellation, validation errors, single-point result parsing, node mapping
 * diagnostics and persistence into the framework-independent store.
 */

import type { SpiceModelSelection } from "shared/spiceModels";
import { planRegions, regionFingerprint } from "./regions";
import type { SimulationResult } from "../types";
import { beginOperatingPointRun, operatingPointRunKey } from "./runs";
import {
  getSpiceErrors,
  initSpice,
  runSpiceSimulation,
  terminateSpice,
} from "../spiceService";
import {
  buildDerivedOpDeck,
  validateModels,
  type DeckBuildResult,
} from "./deck";
import {
  computeOperatingPointFingerprints,
  type MappingFingerprintInput,
} from "./fingerprints";
import {
  mapOperatingPointToHints,
  type NamedNetsInput,
} from "./nodeMapping";
import {
  analyzeOperatingPointReliability,
  applyReliabilityToMapping,
  reliabilityMessages,
} from "./reliability";
import type { DcOperatingPointStore } from "./store";
import type {
  DcOperatingPointSnapshot,
  DcSetupConfig,
  DiagnosticMessage,
  NodeMappingResult,
  OperatingPointBackend,
  OperatingPointDiagnostics,
  OperatingPointScope,
  OperatingPointStatus,
} from "./types";

export const DEFAULT_OP_TIMEOUT_MS = 30_000;

export interface OpRunnerDeps {
  runSimulation?: (
    netlist: string,
    mode: OperatingPointBackend,
    binPath?: string,
    options?: { signal?: AbortSignal },
  ) => Promise<SimulationResult>;
  initSimulation?: (mode: OperatingPointBackend) => Promise<unknown>;
  getErrors?: (mode: OperatingPointBackend) => Promise<string[]>;
  cancelSimulation?: (mode: OperatingPointBackend) => void;
  now?: () => number;
  createId?: () => string;
}

export interface RunOperatingPointInput {
  projectId: string;
  dieId: string;
  scope: OperatingPointScope;
  backend: OperatingPointBackend;
  binPath?: string;
  /** DUT netlist in ngspice syntax. */
  dutNetlist: string;
  dutName?: string;
  dutLabel?: string;
  terminals: string[];
  config: DcSetupConfig;
  primitiveBindings?: import("./regions").PrimitiveBinding[];
  /** Required for customTestbench mode. */
  composedNetlist?: string;
  selection?: SpiceModelSelection;
  customModels?: string;
  namedNets: NamedNetsInput;
  exportedNames?: Record<string, string>;
  aliases?: Record<string, string | string[]>;
  globals?: Record<string, string>;
  equivalents?: Record<string, string | number>;
  vectorTypes?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
  deps?: OpRunnerDeps;
  store?: DcOperatingPointStore;
  /** Persist the resulting snapshot into `store` (default true when store given). */
  persist?: boolean;
}

export interface RunOperatingPointResult {
  snapshot: DcOperatingPointSnapshot;
  deck: string;
  deckResult: DeckBuildResult;
  mapping: NodeMappingResult;
}

function createAbortError(): Error {
  const err = new Error("Operating point run aborted");
  err.name = "AbortError";
  return err;
}

function isAbortError(err: unknown): boolean {
  return !!err && typeof err === "object" && (err as { name?: string }).name === "AbortError";
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function looksLikeCurrentVector(rawName: string): boolean {
  return /^i\s*\(/i.test(rawName.trim()) || /#branch$/i.test(rawName.trim());
}

function extractVectorValue(
  entry: SimulationResult["data"][number],
): { ok: boolean; value?: number } {
  const first = entry.values?.[0] as unknown;
  if (first === undefined || first === null) return { ok: false };
  if (typeof first === "number") return Number.isFinite(first) ? { ok: true, value: first } : { ok: false };
  if (typeof first === "object") {
    const real = (first as { real?: unknown }).real;
    if (typeof real === "number" && Number.isFinite(real)) return { ok: true, value: real };
  }
  return { ok: false };
}

function dedupeMessages(messages: DiagnosticMessage[]): DiagnosticMessage[] {
  const seen = new Set<string>();
  const out: DiagnosticMessage[] = [];
  for (const m of messages) {
    const key = `${m.severity}|${m.code}|${m.message}|${m.detail ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(m);
  }
  return out;
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(createAbortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(createAbortError());
    };
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => { cleanup(); resolve(value); },
      (err) => { cleanup(); reject(err); },
    );
  });
}

function emptyMapping(
  input: RunOperatingPointInput,
  hierarchyNodes?: Record<string, string[]>,
): NodeMappingResult {
  return mapOperatingPointToHints({
    namedNets: input.namedNets,
    nodeVoltages: {},
    deviceCurrents: {},
    exportedNames: input.exportedNames,
    aliases: input.aliases,
    globals: input.globals,
    equivalents: input.equivalents,
    instancePath: input.scope.instancePath,
    hierarchyNodes,
  });
}

function mappingInputOf(input: RunOperatingPointInput): MappingFingerprintInput {
  return {
    exportedNames: input.exportedNames,
    aliases: input.aliases,
    equivalents: input.equivalents,
    instancePath: input.scope.instancePath,
  };
}

function makeSnapshot(input: {
  input: RunOperatingPointInput;
  deps: OpRunnerDeps;
  createdAt: string;
  id: string;
  status: OperatingPointStatus;
  nodeVoltages: Record<string, number>;
  deviceCurrents?: Record<string, number>;
  diagnostics: OperatingPointDiagnostics;
  fingerprints: ReturnType<typeof computeOperatingPointFingerprints>;
}): DcOperatingPointSnapshot {
  return {
    id: input.id,
    projectId: input.input.projectId,
    dieId: input.input.dieId,
    scope: input.input.scope,
    backend: input.input.backend,
    netlistFingerprint: input.fingerprints.netlist,
    modelsFingerprint: input.fingerprints.models,
    excitationFingerprint: input.fingerprints.excitation,
    ...(input.fingerprints.mapping ? { mappingFingerprint: input.fingerprints.mapping } : {}),
    createdAt: input.createdAt,
    status: input.status,
    nodeVoltages: input.nodeVoltages,
    ...(input.deviceCurrents && Object.keys(input.deviceCurrents).length > 0
      ? { deviceCurrents: input.deviceCurrents }
      : {}),
    diagnostics: input.diagnostics,
  };
}

/**
 * Build the derived deck, run it (WASM or server), parse the single operating
 * point, map nets and return/persist a snapshot. Never throws for simulation /
 * validation failures — those are represented by `status: invalid | failed`.
 */
export async function runOperatingPoint(input: RunOperatingPointInput): Promise<RunOperatingPointResult> {
  const finishRun = beginOperatingPointRun(operatingPointRunKey({
    projectId: input.projectId,
    dieId: input.dieId,
    scope: input.scope,
  }));
  try {
    return await runOperatingPointInternal(input);
  } finally {
    finishRun();
  }
}

async function runOperatingPointInternal(input: RunOperatingPointInput): Promise<RunOperatingPointResult> {
  const deps = input.deps ?? {};
  const startedAt = deps.now ? deps.now() : Date.now();
  const id = deps.createId
    ? deps.createId()
    : input.store
      ? input.store.createSnapshotId()
      : ((globalThis as unknown as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID
        ? `op-${(globalThis as unknown as { crypto: { randomUUID: () => string } }).crypto.randomUUID()}`
        : `op-${startedAt.toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
  const createdAt = input.store ? input.store.currentTimestamp() : new Date(startedAt).toISOString();
  const fingerprints = computeOperatingPointFingerprints({
    scope: input.scope,
    dutNetlist: input.dutNetlist,
    config: input.config,
    selection: input.selection,
    customModels: input.customModels,
    customTestbenchText: input.config.mode === "customTestbench" ? (input.composedNetlist ?? "") : "",
    mapping: mappingInputOf(input),
  });

  const persist = (snapshot: DcOperatingPointSnapshot) => {
    if (input.store && input.persist !== false) input.store.setSnapshot(snapshot);
  };

  const finish = (snapshot: DcOperatingPointSnapshot, deckResult: DeckBuildResult, mapping: NodeMappingResult): RunOperatingPointResult => {
    persist(snapshot);
    return { snapshot, deck: deckResult.deck, deckResult, mapping };
  };

  const deckResult = buildDerivedOpDeck({
    scope: input.scope,
    dutNetlist: input.dutNetlist,
    dutName: input.dutName,
    dutLabel: input.dutLabel,
    terminals: input.terminals,
    config: input.config,
    composedNetlist: input.composedNetlist,
    selection: input.selection,
    customModels: input.customModels,
  });
  const bindings = input.primitiveBindings ?? [];
  const plan = planRegions(deckResult.deck, bindings, input.scope,
    deckResult.diagnostics.modelValidation?.models.filter(m => m.generic).map(m => m.name) ?? [], input.backend);
  const hierarchyNodes = plan.hierarchy;

  const duration = () => Math.max(0, (deps.now ? deps.now() : Date.now()) - startedAt);
  const deckMessages = dedupeMessages([
    ...deckResult.messages,
    ...deckResult.errors,
    ...deckResult.warnings,
  ]);

  // ── validation failure: do not launch ngspice ──────────────────
  if (!deckResult.valid) {
    const mapping = emptyMapping(input, hierarchyNodes);
    const messages = dedupeMessages([
      ...deckMessages,
      {
        code: "deck_invalid",
        severity: "error",
        message: `DC operating point deck is invalid: ${deckResult.errors.map((e) => e.message).join("; ")}`,
      },
    ]);
    const diagnostics: OperatingPointDiagnostics = {
      messages,
      deck: deckResult.diagnostics,
      models: deckResult.diagnostics.modelValidation,
      nodeMapping: mapping,
      backend: input.backend,
      durationMs: duration(),
    };
    const snapshot = makeSnapshot({
      input,
      deps,
      createdAt,
      id,
      status: "invalid",
      nodeVoltages: {},
      diagnostics,
      fingerprints,
    });
    return finish(snapshot, deckResult, mapping);
  }

  // ── pre-aborted ────────────────────────────────────────────────
  if (input.signal?.aborted) {
    const mapping = emptyMapping(input, hierarchyNodes);
    const diagnostics: OperatingPointDiagnostics = {
      messages: dedupeMessages([
        ...deckMessages,
        { code: "cancelled", severity: "warning", message: "Operating point run was cancelled before it started." },
      ]),
      deck: deckResult.diagnostics,
      models: deckResult.diagnostics.modelValidation,
      nodeMapping: mapping,
      backend: input.backend,
      durationMs: duration(),
      cancelled: true,
      error: "Operating point run cancelled",
    };
    const snapshot = makeSnapshot({
      input, deps, createdAt, id, status: "failed", nodeVoltages: {}, diagnostics, fingerprints,
    });
    return finish(snapshot, deckResult, mapping);
  }

  const timeoutMs = typeof input.timeoutMs === "number" && Number.isFinite(input.timeoutMs) && input.timeoutMs > 0
    ? input.timeoutMs
    : DEFAULT_OP_TIMEOUT_MS;
  const controller = new AbortController();
  let cancelledByUser = false;
  let timedOut = false;
  const onExternalAbort = () => {
    cancelledByUser = true;
    controller.abort();
  };
  input.signal?.addEventListener("abort", onExternalAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const runSimulation = deps.runSimulation ?? runSpiceSimulation;
  const initSimulation = deps.initSimulation
    ?? (input.backend === "wasm" ? () => initSpice() : undefined);
  const getErrors = deps.getErrors
    ?? (input.backend === "wasm" ? () => getSpiceErrors() : undefined);
  const cancelSimulation = deps.cancelSimulation
    ?? (input.backend === "wasm" ? () => terminateSpice() : undefined);

  let rawResult: SimulationResult | null = null;
  let failure: { message: string; aborted: boolean; ngspiceErrors: string[] } | null = null;

  try {
    if (initSimulation) await initSimulation(input.backend);
    if (controller.signal.aborted) throw createAbortError();
    const run = (deck: string) => raceWithAbort(
      runSimulation(deck, input.backend, input.binPath, { signal: controller.signal }), controller.signal);
    try {
      rawResult = await run(plan.extended);
      if (plan.extended !== deckResult.deck && !rawResult.data?.some(e => e.type === "voltage" && !e.name.includes("@")))
        throw new Error("Missing ordinary voltages");
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error) || plan.extended === deckResult.deck) throw error;
      deckMessages.push({ code: "region_fallback", severity: "warning", message: "Device query failed; retrying ordinary OP." });
      rawResult = await run(deckResult.deck);
    }
  } catch (err) {
    const aborted = controller.signal.aborted || isAbortError(err);
    if (aborted) {
      try { cancelSimulation?.(input.backend); } catch { /* ignore */ }
    }
    let ngspiceErrors: string[] = [];
    if (!aborted && getErrors) {
      try { ngspiceErrors = await getErrors(input.backend); } catch { ngspiceErrors = []; }
    }
    const message = timedOut
      ? `DC operating point run timed out after ${timeoutMs} ms.`
      : cancelledByUser
        ? "DC operating point run was cancelled."
        : aborted
          ? "DC operating point run was aborted."
          : errorText(err);
    failure = { message, aborted, ngspiceErrors };
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", onExternalAbort);
  }

  if (failure || !rawResult) {
    const mapping = emptyMapping(input, hierarchyNodes);
    const ngspiceErrors = failure?.ngspiceErrors ?? [];
    const messages: DiagnosticMessage[] = [...deckMessages];
    messages.push({
      code: timedOut ? "timeout" : cancelledByUser || failure?.aborted ? "cancelled" : "simulation_failed",
      severity: "error",
      message: failure?.message ?? "Simulation returned no result.",
    });
    for (const err of ngspiceErrors) {
      messages.push({ code: "ngspice_error", severity: "warning", message: err });
    }
    const diagnostics: OperatingPointDiagnostics = {
      messages: dedupeMessages(messages),
      deck: deckResult.diagnostics,
      models: deckResult.diagnostics.modelValidation,
      nodeMapping: mapping,
      backend: input.backend,
      durationMs: duration(),
      error: failure?.message ?? "Simulation returned no result.",
      ...(timedOut ? { timedOut: true } : {}),
      ...(cancelledByUser || failure?.aborted ? { cancelled: true } : {}),
      ...(ngspiceErrors.length > 0 ? { ngspiceErrors } : {}),
    };
    const snapshot = makeSnapshot({
      input, deps, createdAt, id, status: "failed", nodeVoltages: {}, diagnostics, fingerprints,
    });
    return finish(snapshot, deckResult, mapping);
  }

  // ── parse single-point result ──────────────────────────────────
  const dataEntries = Array.isArray(rawResult.data) ? rawResult.data : [];
  const points = typeof rawResult.numPoints === "number"
    ? rawResult.numPoints
    : (dataEntries[0]?.values?.length ?? 0);

  const baseDiagnostics = (messages: DiagnosticMessage[], extra: Partial<OperatingPointDiagnostics> = {}): OperatingPointDiagnostics => ({
    messages: dedupeMessages(messages),
    deck: deckResult.diagnostics,
    models: deckResult.diagnostics.modelValidation,
    backend: input.backend,
    durationMs: duration(),
    ...extra,
  });

  if (points !== 1 || dataEntries.length === 0) {
    const mapping = emptyMapping(input, hierarchyNodes);
    const code = points === 0 || dataEntries.length === 0 ? "no_operating_point_data" : "not_single_point";
    const text = points === 0 || dataEntries.length === 0
      ? "Simulation produced no operating-point data."
      : `Expected a single operating point, got ${points} points.`;
    const diagnostics = baseDiagnostics(
      [...deckMessages, { code, severity: "error", message: text }],
      { nodeMapping: mapping, error: text },
    );
    const snapshot = makeSnapshot({
      input, deps, createdAt, id, status: "failed", nodeVoltages: {}, diagnostics, fingerprints,
    });
    return finish(snapshot, deckResult, mapping);
  }

  const nodeVoltages: Record<string, number> = {};
  const deviceCurrents: Record<string, number> = {};
  const vectorTypes: Record<string, string> = {};
  const parameters = new Map<string, number>();
  const nonFiniteVectors: string[] = [];
  const ignoredVectors: Array<{ name: string; reason: string }> = [];

  for (const entry of dataEntries) {
    const rawName = String(entry?.name ?? "").trim();
    if (!rawName) continue;
    const type = String(entry.type ?? "notype");
    const extracted = extractVectorValue(entry);
    if (/^(?:[vi]\()?@/i.test(rawName)) {
      if (extracted.ok && extracted.value !== undefined)
        parameters.set(rawName.toLowerCase().replace(/^[vi]\((.*)\)$/, "$1"), extracted.value);
      continue;
    }
    vectorTypes[rawName] = type;
    if (!extracted.ok || extracted.value === undefined) {
      nonFiniteVectors.push(rawName);
      continue;
    }
    const lowType = type.toLowerCase();
    if (lowType === "time" || lowType === "frequency") {
      ignoredVectors.push({ name: rawName, reason: `non-DC vector type "${type}"` });
      continue;
    }
    if (lowType === "current" || (!["voltage", "notype"].includes(lowType) && looksLikeCurrentVector(rawName)) || (lowType === "notype" && looksLikeCurrentVector(rawName))) {
      deviceCurrents[rawName] = extracted.value;
    } else {
      nodeVoltages[rawName] = extracted.value;
    }
  }

  if (Object.keys(nodeVoltages).length === 0) {
    const mapping = emptyMapping(input, hierarchyNodes);
    const text = nonFiniteVectors.length > 0
      ? "Simulation returned only non-finite node voltages."
      : "Simulation returned no finite node voltages.";
    const diagnostics = baseDiagnostics(
      [...deckMessages, { code: "no_node_voltages", severity: "error", message: text }],
      {
        nodeMapping: mapping,
        error: text,
        ...(nonFiniteVectors.length > 0 ? { nonFiniteVectors } : {}),
      },
    );
    const snapshot = makeSnapshot({
      input, deps, createdAt, id, status: "failed", nodeVoltages: {}, ...(Object.keys(deviceCurrents).length > 0 ? { deviceCurrents } : {}), diagnostics, fingerprints,
    });
    return finish(snapshot, deckResult, mapping);
  }

  let mapping = mapOperatingPointToHints({
    namedNets: input.namedNets,
    nodeVoltages,
    deviceCurrents,
    vectorTypes: { ...vectorTypes, ...(input.vectorTypes ?? {}) },
    exportedNames: input.exportedNames,
    aliases: input.aliases,
    globals: input.globals,
    equivalents: input.equivalents,
    instancePath: input.scope.instancePath,
    hierarchyNodes,
  });

  const messages: DiagnosticMessage[] = [...deckMessages];
  if (plan.extended !== deckResult.deck && !parameters.size) {
    messages.push({ code: "missing_device_parameters", severity: "warning",
      message: "No device parameters returned; using ordinary node voltages only." });
  }
  let ngspiceErrors: string[] = [];
  if (getErrors) {
    try { ngspiceErrors = await getErrors(input.backend); } catch { ngspiceErrors = []; }
  }
  for (const err of ngspiceErrors) {
    messages.push({ code: "ngspice_error", severity: "warning", message: err });
  }
  if (nonFiniteVectors.length > 0) {
    messages.push({
      code: "non_finite_vectors",
      severity: "warning",
      message: `Ignored non-finite simulator vector(s): ${nonFiniteVectors.join(", ")}.`,
    });
  }
  for (const ignored of ignoredVectors) {
    messages.push({
      code: "ignored_vector",
      severity: "info",
      message: `Ignored ${ignored.name}: ${ignored.reason}.`,
    });
  }
  for (const warning of mapping.warnings) {
    messages.push({ code: "node_mapping", severity: "warning", message: warning });
  }
  if (mapping.totalCount > 0 && mapping.mappedCount === 0) {
    messages.push({
      code: "insufficient_node_mapping",
      severity: "warning",
      message: "Insufficient node mapping: none of the MMO circuit nets matched the simulated node vectors.",
    });
  } else if (mapping.totalCount > 0 && mapping.mappedCount < mapping.totalCount) {
    messages.push({
      code: "partial_node_mapping",
      severity: "warning",
      message: `Mapped ${mapping.mappedCount} of ${mapping.totalCount} MMO circuit nets to simulated nodes.`,
    });
  }
  for (const entry of mapping.entries) {
    if (entry.status === "ambiguous" || entry.status === "conflicting") {
      messages.push({
        code: "node_mapping_excluded",
        severity: "warning",
        message: `Net "${entry.mmoNetName}" excluded from electrical hints: ${entry.reason ?? entry.status}.`,
      });
    }
  }

  const finiteValues = Object.values(nodeVoltages);
  const heuristicWarnings: string[] = [];
  let zeroVoltageSpanSuspected = false;
  if (finiteValues.length > 1) {
    const min = Math.min(...finiteValues);
    const max = Math.max(...finiteValues);
    if (max - min <= 1e-6) {
      zeroVoltageSpanSuspected = true;
      const allZero = finiteValues.every((v) => Math.abs(v) <= 1e-9);
      const text = allZero
        ? "Heuristic warning: all simulated node voltages are zero. Check the reference node and DC excitation."
        : "Heuristic warning: all simulated node voltages have the same value (zero voltage span). Check the reference node and DC excitation.";
      heuristicWarnings.push(text);
      messages.push({ code: "zero_voltage_span", severity: "warning", message: text, heuristic: true });
    }
  }

  // Gate 7.1/7.2: heuristic reliability diagnostics and per-net confidence.
  const reliability = analyzeOperatingPointReliability({
    dutNetlist: input.dutNetlist,
    composedNetlist: input.composedNetlist,
    config: input.config,
    scope: input.scope,
    nodeVoltages,
    deviceCurrents,
    vectorTypes: { ...vectorTypes, ...(input.vectorTypes ?? {}) },
    mapping,
    nonFiniteVectors,
    models: deckResult.diagnostics.modelValidation,
    terminals: input.terminals,
  });
  mapping = applyReliabilityToMapping(mapping, reliability);
  const relMessages = reliabilityMessages(reliability).filter((m) =>
    // The runner already emits its own zero-span message above.
    m.code !== "zero_voltage_span" && m.code !== "zero_operating_point");
  messages.push(...relMessages);
  for (const m of relMessages) heuristicWarnings.push(m.message);

  const status: OperatingPointStatus = nonFiniteVectors.length > 0 ? "partial" : "valid";
  const diagnostics: OperatingPointDiagnostics = baseDiagnostics(messages, {
    nodeMapping: mapping,
    ...(nonFiniteVectors.length > 0 ? { nonFiniteVectors } : {}),
    ...(ngspiceErrors.length > 0 ? { ngspiceErrors } : {}),
    ...(zeroVoltageSpanSuspected ? { zeroVoltageSpanSuspected } : {}),
    ...(heuristicWarnings.length > 0 ? { heuristicWarnings } : {}),
    reliability,
  });

  const snapshot = makeSnapshot({
    input,
    deps,
    createdAt,
    id,
    status,
    nodeVoltages,
    ...(Object.keys(deviceCurrents).length > 0 ? { deviceCurrents } : {}),
    diagnostics,
    fingerprints,
  });
  if (bindings.length) {
    snapshot.regions = {
      version: 1, fingerprint: regionFingerprint(bindings, input.backend, input.scope),
      points: plan.read(nodeVoltages, parameters),
    };
  }
  return finish(snapshot, deckResult, mapping);
}

/** Re-map an existing snapshot without running ngspice again. */
export function remapSnapshot(
  snapshot: DcOperatingPointSnapshot,
  input: Pick<NodeMappingInputForRemap, "namedNets" | "exportedNames" | "aliases" | "globals" | "equivalents" | "hierarchyNodes">,
): NodeMappingResult {
  return mapOperatingPointToHints({
    namedNets: input.namedNets,
    nodeVoltages: snapshot.nodeVoltages,
    deviceCurrents: snapshot.deviceCurrents,
    exportedNames: input.exportedNames,
    aliases: input.aliases,
    globals: input.globals,
    equivalents: input.equivalents,
    instancePath: snapshot.scope.instancePath,
    hierarchyNodes: input.hierarchyNodes,
  });
}

type NodeMappingInputForRemap = Parameters<typeof mapOperatingPointToHints>[0];

/** Build model validation diagnostics for a composed netlist (UI helper). */
export function composeModelDiagnostics(input: {
  dutNetlist: string;
  composedNetlist?: string;
  selection?: SpiceModelSelection;
  customModels?: string;
}) {
  return validateModels({
    dutNetlist: input.dutNetlist,
    deviceText: input.composedNetlist ?? input.dutNetlist,
    modelText: input.composedNetlist ?? input.dutNetlist,
    selection: input.selection,
    customModels: input.customModels,
  });
}


