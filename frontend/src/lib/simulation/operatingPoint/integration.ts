/**
 * integration.ts — glue between MMO-CHIP-A's die data and the operating-point
 * infrastructure. Pure and framework-independent so it can be unit tested and
 * reused by the Spice Sim workspace and the layout settings panel.
 */

import type { AnalogDevice } from "shared";
import type { SpiceModelSelection } from "shared/spiceModels";
import { buildPrimitiveBindings } from "./bindings";
import { discoverDutTerminals } from "./deck";
import { canonicalNetKey, sanitizeSpiceNetName } from "./nodeMapping";
import { runOperatingPoint, type OpRunnerDeps, type RunOperatingPointResult } from "./runner";
import type { DcOperatingPointStore } from "./store";
import type {
  DcSetupConfig,
  OperatingPointBackend,
  OperatingPointScope,
} from "./types";
import type { NamedNetsInput } from "./nodeMapping";

export interface DutMappingContext {
  namedNets: Map<number, string>;
  /** Explicit MMO net id → exported/simulated node name (`0` for reference). */
  exportedNames: Record<string, string>;
  /** Explicit global binding for the selected reference terminal. */
  globals: Record<string, string>;
  terminals: string[];
  /** Reference terminal found in the DUT netlist (if any). */
  referenceTerminal?: string;
}

export interface BuildDutMappingInput {
  scope: OperatingPointScope;
  dutNetlist: string;
  namedNets: NamedNetsInput;
  /** Explicit deck net aliases (net id → exported alias, e.g. `VCC_1`). */
  netAliases?: Map<number, string>;
  /** Device instance names that belong to the selected scope (optional). */
  selectedDeviceNames?: string[];
  config?: Pick<DcSetupConfig, "mode" | "excitations" | "customReferenceTerminal">;
}

/** Active reference terminal for a config (custom ref or DC Setup reference). */
export function referenceTerminalOfConfig(
  config?: Pick<DcSetupConfig, "mode" | "excitations" | "customReferenceTerminal">,
): string | undefined {
  if (!config) return undefined;
  if (config.mode === "customTestbench") {
    const custom = String(config.customReferenceTerminal ?? "").trim();
    if (custom) return custom;
  }
  const ref = (config.excitations ?? []).find(
    (e) => e.kind === "reference" && String(e.terminal ?? "").trim().length > 0,
  );
  return ref ? String(ref.terminal).trim() : undefined;
}

function toEntries(namedNets: NamedNetsInput): Array<[number, string]> {
  const out: Array<[number, string]> = [];
  if (namedNets instanceof Map) {
    for (const [id, name] of namedNets) {
      if (typeof id === "number") out.push([id, String(name ?? "")]);
    }
  } else if (Array.isArray(namedNets)) {
    for (const [id, name] of namedNets) out.push([Number(id), String(name ?? "")]);
  } else {
    for (const [id, name] of Object.entries(namedNets ?? {})) {
      const n = Number(id);
      if (Number.isFinite(n)) out.push([n, String(name ?? "")]);
    }
  }
  return out.sort((a, b) => a[0] - b[0]);
}

function addNode(tokens: string[], index: number, out: string[]): void {
  const t = tokens[index]?.trim();
  if (!t || t.includes("=") || t.startsWith("(")) return;
  const letter = t.charAt(0).toLowerCase();
  if (letter === "v" || letter === "i") {
    // Voltage/current source lines are devices, their tokens are nodes after index 0.
  }
  out.push(t);
}

/**
 * Collect the net tokens referenced by device lines of a DUT netlist. Used to
 * keep node mapping scoped to the selected block's nets.
 */
export function collectDutNetTokens(dutNetlist: string): string[] {
  const tokens: string[] = [];
  const isParam = (t: string) =>
    !t || t.includes("=") || t.startsWith("(") || /^(dc|ac|sin|pulse|exp|pwl|sffm|am|trnoise)\b/i.test(t) || /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(t);
  for (const raw of String(dutNetlist ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("*") || line.startsWith(".") || line.startsWith("+")) continue;
    const parts = line.split(/\s+/);
    const letter = parts[0]?.charAt(0).toLowerCase() ?? "";
    if (!letter) continue;
    if (letter === "v" || letter === "i") {
      addNode(parts, 1, tokens);
      addNode(parts, 2, tokens);
      continue;
    }
    if (letter === "x") {
      const firstParam = parts.findIndex((t, i) => i > 0 && isParam(t));
      const end = firstParam === -1 ? parts.length : firstParam;
      for (let i = 1; i < end - 1; i += 1) addNode(parts, i, tokens);
      continue;
    }
    if (letter === "q" || letter === "m" || letter === "j") {
      const firstParam = parts.findIndex((t, i) => i > 0 && isParam(t));
      const end = firstParam === -1 ? parts.length : firstParam;
      for (let i = 1; i < end - 1; i += 1) addNode(parts, i, tokens);
      continue;
    }
    if (letter === "d" || letter === "r" || letter === "c" || letter === "l") {
      addNode(parts, 1, tokens);
      addNode(parts, 2, tokens);
      continue;
    }
    for (let i = 1; i < parts.length; i += 1) {
      if (isParam(parts[i])) break;
      addNode(parts, i, tokens);
    }
  }
  return [...new Set(tokens)];
}

export function buildDutMappingContext(input: BuildDutMappingInput): DutMappingContext {
  const discovery = discoverDutTerminals(input.dutNetlist, input.scope);
  const terminals = discovery.terminals;
  const entries = toEntries(input.namedNets);
  const allNets = new Map<number, string>(entries);
  const tokenKeys = new Set<string>();
  for (const token of [...collectDutNetTokens(input.dutNetlist), ...terminals]) {
    const key = canonicalNetKey(token);
    if (key) tokenKeys.add(key);
    const sanitized = sanitizeSpiceNetName(token);
    tokenKeys.add(canonicalNetKey(sanitized));
  }
  const deviceNameSet = new Set(
    (input.selectedDeviceNames ?? []).map((n) => String(n ?? "").trim().toLowerCase()).filter(Boolean),
  );

  let scopeNets: Map<number, string>;
  if (input.scope.kind === "full") {
    scopeNets = allNets;
  } else {
    // Prefer nets named by the block's own netlist/terminals; when device
    // instance names are available, intersect with their net IDs.
    const byToken = new Map<number, string>();
    for (const [id, name] of entries) {
      const candidates = [name];
      const alias = input.netAliases?.get(id);
      if (alias) candidates.push(alias);
      const matches = candidates.some((candidate) => {
        const key = canonicalNetKey(candidate);
        const sanitizedKey = canonicalNetKey(sanitizeSpiceNetName(candidate));
        return tokenKeys.has(key) || tokenKeys.has(sanitizedKey);
      });
      if (matches) byToken.set(id, name);
    }
    scopeNets = byToken.size > 0 ? byToken : new Map<number, string>();
    if (deviceNameSet.size > 0) {
      // Keep byToken; when it is empty but device names were resolved, fall back
      // to the union of terminal net IDs is not available here without devices.
    }
  }

  const referenceTerminal = referenceTerminalOfConfig(input.config);
  const referenceKey = referenceTerminal ? canonicalNetKey(referenceTerminal) : "";
  const referenceSanitizedKey = referenceTerminal
    ? canonicalNetKey(sanitizeSpiceNetName(referenceTerminal))
    : "";

  const namedNets = new Map<number, string>();
  const exportedNames: Record<string, string> = {};
  const globals: Record<string, string> = {};
  for (const [id, name] of scopeNets) {
    namedNets.set(id, name);
    const key = canonicalNetKey(name);
    const sanitizedKey = canonicalNetKey(sanitizeSpiceNetName(name));
    const isReference = !!referenceKey && (
      key === referenceKey ||
      sanitizedKey === referenceKey ||
      (referenceSanitizedKey !== "" && (key === referenceSanitizedKey || sanitizedKey === referenceSanitizedKey))
    );
    if (isReference) {
      exportedNames[String(id)] = "0";
      globals[String(id)] = "0";
    } else {
      exportedNames[String(id)] = sanitizeSpiceNetName(input.netAliases?.get(id) ?? name);
    }
  }

  return {
    namedNets,
    exportedNames,
    globals,
    terminals,
    ...(referenceTerminal ? { referenceTerminal } : {}),
  };
}

/** Scope descriptor for the currently selected DUT. */
export function scopeForDut(input: {
  selectedSubcircuit: string | null;
  fullName: string;
  instancePath?: string;
}): OperatingPointScope {
  const path = input.instancePath?.trim();
  if (input.selectedSubcircuit) {
    return {
      kind: "subcircuit",
      name: input.selectedSubcircuit,
      ...(path ? { instancePath: path } : {}),
    };
  }
  return {
    kind: "full",
    name: input.fullName,
    ...(path ? { instancePath: path } : {}),
  };
}

export interface RunDcOperatingPointForDutInput {
  primitiveBindings?: import("./regions").PrimitiveBinding[];
  projectId?: string;
  dieId: string;
  backend: OperatingPointBackend;
  binPath?: string;
  scope: OperatingPointScope;
  dutNetlist: string;
  dutName?: string;
  dutLabel?: string;
  config: DcSetupConfig;
  /** Required for customTestbench mode: the current composed/edited netlist. */
  composedNetlist?: string;
  selection?: SpiceModelSelection;
  customModels?: string;
  mapping: Pick<DutMappingContext, "namedNets" | "exportedNames" | "globals">;
  terminals?: string[];
  timeoutMs?: number;
  signal?: AbortSignal;
  deps?: OpRunnerDeps;
  store?: DcOperatingPointStore;
  persist?: boolean;
}

/** Run `.op` for a DUT and persist the snapshot in the per-die/scope store. */
export async function runDcOperatingPointForDut(
  input: RunDcOperatingPointForDutInput,
): Promise<RunOperatingPointResult> {
  const terminals = input.terminals ?? discoverDutTerminals(input.dutNetlist, input.scope).terminals;
  return runOperatingPoint({
    primitiveBindings: input.primitiveBindings,
    projectId: input.projectId ?? input.dieId,
    dieId: input.dieId,
    scope: input.scope,
    backend: input.backend,
    binPath: input.binPath,
    dutNetlist: input.dutNetlist,
    dutName: input.dutName,
    dutLabel: input.dutLabel,
    terminals,
    config: input.config,
    composedNetlist: input.composedNetlist,
    selection: input.selection,
    customModels: input.customModels,
    namedNets: input.mapping.namedNets,
    exportedNames: input.mapping.exportedNames,
    globals: input.mapping.globals,
    timeoutMs: input.timeoutMs,
    signal: input.signal,
    deps: input.deps,
    store: input.store,
    persist: input.persist,
  });
}

export interface RunDcSetupOperatingPointInput
  extends Omit<RunDcOperatingPointForDutInput, "primitiveBindings"> {
  /** Derived `.op` deck shown in the DC Setup preview. */
  deck: string;
  /** Die-wide extracted analog devices used to bind deck primitives. */
  devices?: AnalogDevice[];
  /** Devices belonging to the selected DUT scope, when scoped. */
  selectedDeviceNames?: string[];
}

/**
 * Run a DC Setup operating point and attach exporter-confirmed primitive
 * bindings so the persisted snapshot carries per-device regions. Both the
 * Spice Sim DC Setup workspace and the schematic overlay consume this mode.
 */
export async function runDcSetupOperatingPoint(
  input: RunDcSetupOperatingPointInput,
): Promise<RunOperatingPointResult> {
  const { deck, devices, selectedDeviceNames, ...rest } = input;
  const primitiveBindings = deck && devices?.length
    ? buildPrimitiveBindings({ deck, devices, selectedDeviceNames }).bindings
    : undefined;
  return runDcOperatingPointForDut({ ...rest, primitiveBindings });
}

/** True when a config has enough explicit settings to build a DC Setup deck. */
export function isDcSetupConfigured(config: DcSetupConfig | undefined): boolean {
  if (!config) return false;
  if (config.mode === "customTestbench") return true;
  const excitations = config.excitations ?? [];
  const hasReference = excitations.some((e) => e.kind === "reference" && String(e.terminal ?? "").trim());
  const hasSource = excitations.some(
    (e) => (e.kind === "dc_voltage" || e.kind === "dc_current") && String(e.terminal ?? "").trim() && e.value !== undefined && Number.isFinite(e.value),
  );
  return hasReference && hasSource;
}
