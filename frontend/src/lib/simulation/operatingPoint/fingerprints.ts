/**
 * fingerprints.ts — deterministic electrical fingerprints for OP caching.
 *
 * Only electrical inputs participate: connectivity, device parameters,
 * models, excitations, temperature and node mapping. View/layout preferences
 * and UI state are deliberately excluded so panning, zooming, theme changes,
 * symbol dragging and layout tweaks never invalidate a valid operating point.
 */

import {
  extractModelCards,
  mergeModelCards,
  modelNameOfCard,
  optionById,
  type SpiceModelSelection,
} from "shared/spiceModels";
import type {
  DcOperatingPointSnapshot,
  DcSetupConfig,
  OperatingPointFingerprints,
  OperatingPointScope,
  TerminalExcitation,
} from "./types";

/** 64-bit FNV-1a over UTF-16 code units -> 16 lowercase hex chars. */
export function stableHash64(text: string): string {
  let hash = 0xcbf29ce484222325n;
  const mask = 0xffffffffffffffffn;
  const prime = 0x100000001b3n;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= BigInt(text.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

/**
 * Normalize SPICE-like text for hashing: drop blank lines and comments,
 * collapse whitespace and fold case (SPICE is case-insensitive).
 */
export function normalizeTextForFingerprint(text: string): string {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("*") && !line.startsWith(";"))
    .map((line) => line.replace(/[ \t]+/g, " ").trim().toLowerCase())
    .join("\n");
}

export function normalizeModelCardForFingerprint(card: string): string {
  return String(card ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\s*([(),=])\s*/g, "$1")
    .trim();
}

function numberKey(value: number | undefined): string {
  if (value === undefined) return "";
  if (Number.isNaN(value)) return "nan";
  if (!Number.isFinite(value)) return value > 0 ? "inf" : "-inf";
  if (Object.is(value, -0) || value === 0) return "0";
  return String(value);
}

function canonicalScope(scope: OperatingPointScope): string {
  return [
    scope.kind,
    String(scope.name ?? "").trim().toLowerCase(),
    scope.instancePath ? String(scope.instancePath).trim().toLowerCase().replace(/\.+$/, "") : "",
  ].join("|");
}

/**
 * Netlist fingerprint: scope + normalized DUT netlist. Comments, blank lines,
 * whitespace and case are ignored; connectivity and values are preserved.
 */
export function fingerprintNetlist(scope: OperatingPointScope, dutNetlist: string): string {
  return stableHash64(`netlist|${canonicalScope(scope)}|${normalizeTextForFingerprint(dutNetlist)}`);
}

export interface ModelFingerprintInput {
  dutNetlist?: string;
  selection?: SpiceModelSelection;
  customModels?: string;
}

/**
 * Models fingerprint: final normalized `.model` cards (own + selected library
 * + custom cards) plus the selected option ids.
 */
export function fingerprintModels(input: ModelFingerprintInput): string {
  const { dutNetlist = "", selection = {}, customModels = "" } = input;
  const own = extractModelCards(dutNetlist);
  const selected: Record<string, string> = {};
  for (const [deviceType, optionId] of Object.entries(selection)) {
    if (!optionId) continue;
    const option = optionById(optionId);
    if (!option) continue;
    const name = modelNameOfCard(option.card);
    if (name) selected[name] = option.card;
  }
  const final = mergeModelCards(own, selected, extractModelCards(customModels));
  const cardPart = Object.keys(final)
    .sort()
    .map((name) => `${name.toLowerCase()}=${normalizeModelCardForFingerprint(final[name])}`)
    .join("\n");
  const selectionPart = Object.keys(selection)
    .sort()
    .map((key) => `${key}=${selection[key as keyof SpiceModelSelection] ?? ""}`)
    .join(",");
  return stableHash64(`models|${selectionPart}|${cardPart}`);
}

function canonicalExcitation(excitation: TerminalExcitation): string {
  return [
    String(excitation.terminal ?? "").trim().toLowerCase(),
    excitation.kind,
    numberKey(excitation.value),
    excitation.referenceNode ? String(excitation.referenceNode).trim().toLowerCase() : "",
  ].join("|");
}

/**
 * Excitation fingerprint: mode, temperature, sorted terminal excitations and,
 * for `customTestbench`, the normalized custom testbench text.
 */
export function fingerprintExcitation(
  config: DcSetupConfig,
  customTestbenchText = "",
): string {
  const excitations = [...(config.excitations ?? [])]
    .map(canonicalExcitation)
    .sort()
    .join("\n");
  const temp = config.temperature === undefined ? "" : numberKey(config.temperature);
  const custom = config.mode === "customTestbench"
    ? normalizeTextForFingerprint(customTestbenchText)
    : "";
  const customRef = config.customReferenceTerminal
    ? String(config.customReferenceTerminal).trim().toLowerCase()
    : "";
  return stableHash64(`excitation|${config.mode}|${temp}|${excitations}|${custom}|${customRef}`);
}

export interface MappingFingerprintInput {
  /** MMO net id / name → explicit exported net name. */
  exportedNames?: Record<string, string>;
  /** Simulator/exported node name → MMO net name(s). */
  aliases?: Record<string, string | string[]>;
  /** Collapse equivalents: net id/name → canonical net id/name. */
  equivalents?: Record<string, string | number>;
  instancePath?: string;
}

/**
 * Mapping fingerprint: explicit exported names, aliases, collapse equivalents
 * and the hierarchical instance path used for local-node lookup.
 */
export function fingerprintMapping(input: MappingFingerprintInput = {}): string {
  const normalizeAlias = (value: string | string[]) =>
    (Array.isArray(value) ? value : [value])
      .map((v) => String(v).trim().toLowerCase())
      .sort()
      .join(",");
  const exported = Object.entries(input.exportedNames ?? {})
    .map(([k, v]) => `${String(k).trim().toLowerCase()}=${String(v).trim().toLowerCase()}`)
    .sort()
    .join("\n");
  const aliases = Object.entries(input.aliases ?? {})
    .map(([k, v]) => `${String(k).trim().toLowerCase()}=${normalizeAlias(v)}`)
    .sort()
    .join("\n");
  const equivalents = Object.entries(input.equivalents ?? {})
    .map(([k, v]) => `${String(k).trim().toLowerCase()}=${String(v).trim().toLowerCase()}`)
    .sort()
    .join("\n");
  const path = String(input.instancePath ?? "")
    .trim()
    .toLowerCase()
    .replace(/^\.+|\.+$/g, "")
    .replace(/\.+/g, ".");
  return stableHash64(`mapping|v2|${path}|${exported}|${aliases}|${equivalents}`);
}

export interface ComputeFingerprintsInput {
  scope: OperatingPointScope;
  dutNetlist: string;
  config: DcSetupConfig;
  selection?: SpiceModelSelection;
  customModels?: string;
  customTestbenchText?: string;
  mapping?: MappingFingerprintInput;
}

export function computeOperatingPointFingerprints(
  input: ComputeFingerprintsInput,
): OperatingPointFingerprints {
  return {
    netlist: fingerprintNetlist(input.scope, input.dutNetlist),
    models: fingerprintModels({
      dutNetlist: input.dutNetlist,
      selection: input.selection,
      customModels: input.customModels,
    }),
    excitation: fingerprintExcitation(input.config, input.customTestbenchText),
    mapping: fingerprintMapping({
      ...(input.mapping ?? {}),
      instancePath: input.mapping?.instancePath ?? input.scope.instancePath,
    }),
  };
}

export interface FreshnessResult {
  fresh: boolean;
  staleReasons: string[];
}

/** Compare a snapshot's fingerprints with the current electrical state. */
export function checkSnapshotFreshness(
  snapshot: Pick<
    DcOperatingPointSnapshot,
    | "netlistFingerprint"
    | "modelsFingerprint"
    | "excitationFingerprint"
    | "mappingFingerprint"
  >,
  current: OperatingPointFingerprints,
): FreshnessResult {
  const reasons: string[] = [];
  if (snapshot.netlistFingerprint !== current.netlist) reasons.push("netlist changed");
  if (snapshot.modelsFingerprint !== current.models) reasons.push("models changed");
  if (snapshot.excitationFingerprint !== current.excitation) reasons.push("DC excitation changed");
  if (
    snapshot.mappingFingerprint !== undefined
    && current.mapping !== undefined
    && snapshot.mappingFingerprint !== current.mapping
  ) {
    reasons.push("node mapping changed");
  }
  return { fresh: reasons.length === 0, staleReasons: reasons };
}

export function isSnapshotFresh(
  snapshot: Pick<
    DcOperatingPointSnapshot,
    | "netlistFingerprint"
    | "modelsFingerprint"
    | "excitationFingerprint"
    | "mappingFingerprint"
  >,
  current: OperatingPointFingerprints,
): boolean {
  return checkSnapshotFreshness(snapshot, current).fresh;
}
