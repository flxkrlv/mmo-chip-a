/**
 * settingsTiers.ts — frontend preference registry.
 *
 * One metadata row per preference key: tier, UI group, value kind, validation
 * rules and export/sync flags. Defaults come from `usePreferences` initial
 * state (single source of truth — no duplicated numbers).
 *
 * Tiers and key ownership live in `shared/settings` so the backend routes
 * validate against the same lists.
 */

import {
  GLOBAL_SETTING_KEYS,
  PROJECT_SETTING_KEYS,
  PROJECT_GRID_KEYS,
  PROJECT_COLOR_KEYS,
  USER_SETTING_KEYS,
  USER_PROJECT_SETTING_KEYS,
  SESSION_SETTING_KEYS,
  SECRET_SETTING_PATHS,
  MACHINE_PATH_SETTING_KEYS,
  isGlobalSetting,
  isProjectSetting,
  isUserProjectSetting,
  isSessionSetting,
  isUserSetting,
  type SettingsTier
} from "shared/settings";
import { usePreferences } from "../state/preferences";

export {
  GLOBAL_SETTING_KEYS,
  PROJECT_SETTING_KEYS,
  PROJECT_GRID_KEYS,
  PROJECT_COLOR_KEYS,
  USER_SETTING_KEYS,
  USER_PROJECT_SETTING_KEYS,
  SESSION_SETTING_KEYS,
  SECRET_SETTING_PATHS,
  MACHINE_PATH_SETTING_KEYS,
  isGlobalSetting,
  isProjectSetting,
  isUserSetting,
  isUserProjectSetting,
  isSessionSetting
};
export type { SettingsTier };

export type SettingGroup =
  | "appearance"
  | "dieViewer"
  | "editor"
  | "netlist"
  | "workspace"
  | "ai"
  | "simulation"
  | "project"
  | "session";

export type SettingValueKind =
  | "boolean"
  | "number"
  | "numberOrNull"
  | "string"
  | "enum"
  | "array"
  | "object"
  | "unknown";

export interface SettingMeta {
  key: string;
  tier: SettingsTier;
  group: SettingGroup;
  kind: SettingValueKind;
  persisted: boolean;
  exported: boolean;
  secret: boolean;
  machinePath: boolean;
  enumValues?: readonly string[];
  min?: number;
  max?: number;
}

const GROUP_DIE_VIEWER = new Set<string>([
  "deviceOverlayOn",
  "perfHudOn",
  "showTermNetIds",
  "showFloorplanIO",
  "showCellRelations",
  "viaLabelsVisible",
  "pinNamesVisible",
  "floorplanOverlayOn",
  "rulersHidden",
  "guidesHidden",
  "guidesLocked",
  "cellsLocked",
  "cellShowShapes",
  "cellSnapToGuides",
  "hiddenKinds",
  "expandedSections",
  "roiClasses",
  "mergeMode",
  "mergeOpacity",
  "mergeShowAnno",
  "mergeShowMlVias",
  "mlResultsHidden",
  "mlTracesHidden",
  "traceShapesVisible",
  "vectorOverlayHidden",
  "vectorLayerHidden",
  "vectorOutlineAlpha",
  "vectorMinContacts",
  "vectorPreprocessPreview",
  "vectorDropIrregular",
  "vectorRespectUserNets",
  "vectorMaxBranchLen",
  "vectorParams",
  "vectorPresets",
  "cellDetectionThreshold",
  "cellDetectionsHidden",
  "cellDetectAllowFlipX",
  "cellDetectAllowFlipY",
  "cellDetectAvoidExisting",
  "cellDetectAllDies",
  "specimensAllDies",
  "wireMapHidden",
  "wireMapOpacity",
  "useCleanSpecimens",
  "analogCellLast",
  "analogInstancesCollapsed",
  "netNodeSize",
  "netNodeVisible",
  "netNodeJunctionsOnly",
  "netNodeJunctionCross",
  "resistorOpacity",
  "reDeviceLabelsVisible",
  "reTerminalLabelsVisible",
  "reAnalogLabelScale",
  "showUpperMetals",
  "autoViaEnabled",
  "viaPlaceMode",
  "viaSize",
  "viaConfidenceThreshold",
  "traceConfidenceThreshold",
  "wireAutoEndOnVia",
  "autoEndOnContact",
  "snapToVias",
  "snapGridVisible",
  "snapGridOn",
  // personal per-project visibility / overlays
  "hiddenNetIds",
  "hiddenCellTypeIds",
  "hiddenFloorplanTypeNames",
  "rulerVisibilityOverrides",
  "baseImageHidden",
  "baseImageOpacity",
  "reLayerHidden",
  "reLayerSelectable",
  "analogOverrides",
  "overlayLayerSettings"
]);

const GROUP_EDITOR = new Set<string>([
  "netWidth",
  "screenshotScale",
  "inspectorTab",
  "gdsLayerMaps",
  "netWidthByDie",
  "angleModesByDie",
  "ercByDie",
  "gdsLayerMapByDie"
]);

const GROUP_NETLIST = new Set<string>([
  "netlistLayoutStrategy",
  "netlistLayoutDirection",
  "netlistCompaction",
  "netlistNodeNode",
  "netlistBetweenLayers",
  "netlistEdgeEdge",
  "netlistEdgeNode",
  "netlistFavorStraightEdges",
  "netlistShowIoPins",
  "netlistShowMosBulk",
  "netlistShowSemanticOverlay",
  "netlistShowHierarchy",
  "netlistShowLegacyStatic",
  "netlistDragMode",
  "useOperatingPoint",
  "voltageInfluence",
  "showNodeVoltages",
  "showOperatingRegions",
  "colorByOperatingRegion",
  "separateIndependentGroups",
  "experimentalV4",
  "layoutShape",
  "maxDeviceRows",
  "lastCustomMaxDeviceRows",
  "rowLimitMode"
]);

const GROUP_WORKSPACE = new Set<string>([
  "windowAnchors",
  "savedViewports"
]);

const GROUP_APPEARANCE = new Set<string>([
  "siteTheme",
  "language",
  "netLabelStepPx",
  "netLabelColor",
  "rulerColor"
]);

const ENUM_VALUES: Record<string, readonly string[]> = {
  siteTheme: ["dark", "light"],
  language: ["en", "ru"],
  snapGridUnit: ["um", "px"],
  mergeMode: ["overlay", "sxs", "diff", "specimen", "candidate", "multi"],
  ngspiceMode: ["wasm", "server"],
  viaPlaceMode: ["cursor", "wire-end"],
  netlistDragMode: ["surgical", "full"],
  voltageInfluence: ["low", "balanced", "high"],
  rowLimitMode: ["soft", "strict"],
  layoutShape: ["legacy", "analog", "compact", "wide", "custom"],
  assistantClarificationMode: ["off", "auto", "always"]
};

const COLOR_KEYS = new Set<string>([
  "netColor",
  "cellColor",
  "viaColor",
  "netLabelColor",
  "rulerColor"
]);

const COLOR_MAP_KEYS = new Set<string>([
  "netColors",
  "viaLayerColors",
  "wireLayerColors",
  "vectorLayerColors"
]);

const NUMERIC_RANGES: Record<string, { min?: number; max?: number }> = {
  netLabelStepPx: { min: 40, max: 800 },
  assistantMaxHypotheses: { min: 1, max: 20 },
  viaConfidenceThreshold: { min: 0, max: 1 },
  traceConfidenceThreshold: { min: 0, max: 1 },
  cellDetectionThreshold: { min: 0, max: 1 },
  snapGridUm: { min: 0 },
  netNodeSize: { min: 0, max: 5 },
  resistorOpacity: { min: 0, max: 1 },
  vectorOutlineAlpha: { min: 0, max: 1 },
  wireMapOpacity: { min: 0, max: 1 },
  mergeOpacity: { min: 0, max: 1 },
  screenshotScale: { min: 1, max: 8 }
};

const NULLABLE_NUMBER_KEYS = new Set<string>([
  "netlistNodeNode",
  "netlistBetweenLayers",
  "netlistEdgeEdge",
  "netlistEdgeNode",
  "maxDeviceRows",
  "lastCustomMaxDeviceRows"
]);

/** Nullable numeric keys whose stored value must be a positive integer. */
const POSITIVE_INTEGER_OR_NULL_KEYS = new Set<string>([
  "maxDeviceRows",
  "lastCustomMaxDeviceRows"
]);

function pickGroup(key: string, tier: SettingsTier): SettingGroup {
  if (tier === "global") {
    if (key.startsWith("assistant") || key === "llmProvider") return "ai";
    return "simulation";
  }
  if (tier === "project") return "project";
  if (tier === "session") return "session";
  if (GROUP_APPEARANCE.has(key)) return "appearance";
  if (GROUP_WORKSPACE.has(key)) return "workspace";
  if (GROUP_NETLIST.has(key)) return "netlist";
  if (GROUP_EDITOR.has(key)) return "editor";
  if (GROUP_DIE_VIEWER.has(key)) return "dieViewer";
  // Anything added to preferences later still gets a stable exportable
  // home instead of disappearing from the registry.
  return "editor";
}

function valueKind(key: string, initial: unknown): SettingValueKind {
  if (key in ENUM_VALUES) return "enum";
  if (NULLABLE_NUMBER_KEYS.has(key)) return "numberOrNull";
  if (COLOR_KEYS.has(key) || COLOR_MAP_KEYS.has(key)) return "string";
  if (typeof initial === "boolean") return "boolean";
  if (typeof initial === "number") return "number";
  if (typeof initial === "string") return "string";
  if (Array.isArray(initial)) return "array";
  if (initial !== null && typeof initial === "object") return "object";
  return "unknown";
}

function initialPrefs(): Record<string, unknown> {
  return usePreferences.getInitialState() as unknown as Record<string, unknown>;
}

function buildRegistry(): Map<string, SettingMeta> {
  const initial = initialPrefs();
  const registry = new Map<string, SettingMeta>();

  const add = (key: string, tier: SettingsTier, persisted: boolean) => {
    const secret = SECRET_SETTING_PATHS.some((path) => key === path.split(".")[0]);
    const machinePath = (MACHINE_PATH_SETTING_KEYS as readonly string[]).includes(key);
    const exported =
      persisted && (tier === "user" || tier === "userProject") && !secret && !machinePath;
    const range = NUMERIC_RANGES[key];
    const meta: SettingMeta = {
      key,
      tier,
      group: pickGroup(key, tier),
      kind: persisted ? valueKind(key, initial[key]) : "unknown",
      persisted,
      exported,
      secret,
      machinePath
    };
    if (key in ENUM_VALUES) meta.enumValues = ENUM_VALUES[key];
    if (range?.min !== undefined) meta.min = range.min;
    if (range?.max !== undefined) meta.max = range.max;
    registry.set(key, meta);
  };

  for (const key of Object.keys(initial)) {
    if (typeof initial[key] === "function") continue;
    let tier: SettingsTier = "user";
    if (isGlobalSetting(key)) tier = "global";
    else if (isProjectSetting(key)) tier = "project";
    else if (isUserProjectSetting(key)) tier = "userProject";
    add(key, tier, true);
  }
  for (const key of SESSION_SETTING_KEYS) add(key, "session", false);

  return registry;
}

const REGISTRY = buildRegistry();

export const SETTINGS_REGISTRY: readonly SettingMeta[] = [...REGISTRY.values()];

export function getSettingMeta(key: string): SettingMeta | undefined {
  return REGISTRY.get(key);
}

export function isExportableKey(key: string): boolean {
  return REGISTRY.get(key)?.exported === true;
}

export function getSettingDefault(key: string): unknown {
  const initial = initialPrefs();
  const value = initial[key];
  if (value === null || typeof value !== "object") return value;
  return structuredClone(value);
}

/** Distinct UI groups that carry exportable keys, in a stable order. */
export function exportableGroups(): SettingGroup[] {
  const order: SettingGroup[] = [
    "appearance",
    "dieViewer",
    "editor",
    "netlist",
    "workspace",
    "ai",
    "simulation",
    "project"
  ];
  const present = new Set<SettingGroup>();
  for (const meta of REGISTRY.values()) {
    if (meta.exported) present.add(meta.group);
  }
  return order.filter((group) => present.has(group));
}

export function registryKeysForTier(tier: SettingsTier): string[] {
  const out: string[] = [];
  for (const meta of REGISTRY.values()) {
    if (meta.tier === tier) out.push(meta.key);
  }
  return out;
}

export interface ValidationResult {
  ok: boolean;
  reason?: string;
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/** Validate one preference value against its registry metadata. */
export function validateSettingValue(key: string, value: unknown): ValidationResult {
  const meta = REGISTRY.get(key);
  if (!meta) return { ok: false, reason: "unknown setting key" };
  if (value === undefined) return { ok: false, reason: "value is undefined" };

  if (meta.enumValues) {
    if (typeof value !== "string" || !meta.enumValues.includes(value)) {
      return { ok: false, reason: `expected one of: ${meta.enumValues.join(", ")}` };
    }
    return { ok: true };
  }

  if (COLOR_KEYS.has(key)) {
    return typeof value === "string" && HEX_COLOR.test(value)
      ? { ok: true }
      : { ok: false, reason: "expected #rrggbb colour" };
  }

  if (COLOR_MAP_KEYS.has(key)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return { ok: false, reason: "expected colour map" };
    }
    for (const entry of Object.values(value as Record<string, unknown>)) {
      if (typeof entry !== "string" || !HEX_COLOR.test(entry)) {
        return { ok: false, reason: "colour map values must be #rrggbb" };
      }
    }
    return { ok: true };
  }

  if (meta.kind === "numberOrNull") {
    if (value === null) return { ok: true };
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return { ok: false, reason: "expected number or null" };
    }
    if (POSITIVE_INTEGER_OR_NULL_KEYS.has(key)) {
      if (!Number.isInteger(value) || value < 1) {
        return { ok: false, reason: "expected a positive integer or null" };
      }
    }
    return { ok: true };
  }

  switch (meta.kind) {
    case "boolean":
      return typeof value === "boolean"
        ? { ok: true }
        : { ok: false, reason: "expected boolean" };
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return { ok: false, reason: "expected finite number" };
      }
      if (meta.min !== undefined && value < meta.min) {
        return { ok: false, reason: `must be >= ${meta.min}` };
      }
      if (meta.max !== undefined && value > meta.max) {
        return { ok: false, reason: `must be <= ${meta.max}` };
      }
      return { ok: true };
    }
    case "string":
      return typeof value === "string"
        ? { ok: true }
        : { ok: false, reason: "expected string" };
    case "array":
      return Array.isArray(value) ? { ok: true } : { ok: false, reason: "expected array" };
    case "object":
      return value !== null && typeof value === "object" && !Array.isArray(value)
        ? { ok: true }
        : { ok: false, reason: "expected object" };
    default:
      return { ok: true };
  }
}

/** True when the key's default value lives in the user/project-tier store. */
export function isPersistedRegistryKey(key: string): boolean {
  return REGISTRY.get(key)?.persisted === true;
}
