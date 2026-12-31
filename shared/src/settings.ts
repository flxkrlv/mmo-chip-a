/**
 * settings.ts — settings tier key sets shared by the frontend registry and
 * the backend persistence/validation routes.
 *
 * Tiers:
 *   global      — one value for the whole installation (LLM, SPICE defaults)
 *   project     — shared by every user who opens a project (grid, colours)
 *   user        — personal preference, follows the account (theme, toggles)
 *   userProject — personal preference scoped to one project (visibility,
 *                 viewports, per-die widths)
 *   session     — ephemeral UI state, never persisted and never exported
 *
 * User export/import covers `user` + `userProject` only. Global and project
 * values are shared state and live in their own documents.
 */

export type SettingsTier = "global" | "project" | "user" | "userProject" | "session";

export const GLOBAL_SETTING_KEYS = [
  "llmProvider",
  "assistantDataFlags",
  "assistantMaxHypotheses",
  "assistantClarificationMode",
  "sheetR",
  "capDensity",
  "ngspiceMode",
  "ngspicePath"
] as const;

export const PROJECT_GRID_KEYS = [
  "snapGridUm",
  "snapGridProfiles",
  "snapGridUnit"
] as const;

export const PROJECT_COLOR_KEYS = [
  "netColor",
  "netColors",
  "customNetColorsEnabled",
  "cellColor",
  "viaColor",
  "viaLayerColors",
  "wireLayerColors",
  "vectorLayerColors",
  "netLabelColor",
  "rulerColor"
] as const;

export const PROJECT_SETTING_KEYS = [
  ...PROJECT_GRID_KEYS,
  ...PROJECT_COLOR_KEYS
] as const;

/** Personal per-project keys. Each value is a map keyed by dieId. */
export const USER_PROJECT_SETTING_KEYS = [
  "netWidthByDie",
  "angleModesByDie",
  "hiddenNetIds",
  "hiddenCellTypeIds",
  "hiddenFloorplanTypeNames",
  "rulerVisibilityOverrides",
  "baseImageHidden",
  "baseImageOpacity",
  "savedViewports",
  "reLayerHidden",
  "reLayerSelectable",
  "analogOverrides",
  "overlayLayerSettings",
  "ercByDie",
  "gdsLayerMapByDie"
] as const;

/** Account-scoped preference keys (everything not global/project/session). */
export const USER_SETTING_KEYS = [
  "netWidth",
  "cellShowShapes",
  "cellSnapToGuides",
  "windowAnchors",
  "rulersHidden",
  "guidesHidden",
  "guidesLocked",
  "cellsLocked",
  "screenshotScale",
  "roiClasses",
  "hiddenKinds",
  "expandedSections",
  "mergeMode",
  "mergeOpacity",
  "mergeShowAnno",
  "mergeShowMlVias",
  "mlResultsHidden",
  "mlTracesHidden",
  "snapToVias",
  "snapGridVisible",
  "snapGridOn",
  "wireAutoEndOnVia",
  "autoEndOnContact",
  "viaSize",
  "viaConfidenceThreshold",
  "traceConfidenceThreshold",
  "vectorParams",
  "vectorPresets",
  "vectorOverlayHidden",
  "traceShapesVisible",
  "vectorLayerHidden",
  "vectorOutlineAlpha",
  "vectorMinContacts",
  "vectorPreprocessPreview",
  "vectorDropIrregular",
  "vectorRespectUserNets",
  "vectorMaxBranchLen",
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
  "inspectorTab",
  "analogCellLast",
  "analogInstancesCollapsed",
  "showUpperMetals",
  "autoViaEnabled",
  "viaPlaceMode",
  "viaLabelsVisible",
  "pinNamesVisible",
  "deviceOverlayOn",
  "perfHudOn",
  "showTermNetIds",
  "netLabelStepPx",
  "floorplanOverlayOn",
  "showFloorplanIO",
  "showCellRelations",
  "netNodeSize",
  "netNodeVisible",
  "netNodeJunctionsOnly",
  "netNodeJunctionCross",
  "resistorOpacity",
  "reDeviceLabelsVisible",
  "reTerminalLabelsVisible",
  "reAnalogLabelScale",
  "gdsLayerMaps",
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
  "rowLimitMode",
  "browserWheelZoomEnabled",
  "remoteCursorsVisible",
  "siteTheme",
  "language"
] as const;

/** Ephemeral state, named for the inventory table; not in preferences. */
export const SESSION_SETTING_KEYS = [
  "session.dieId",
  "session.tool",
  "session.selection"
] as const;

/** Dot paths whose values must never leave the browser in an export. */
export const SECRET_SETTING_PATHS = ["llmProvider.apiKey"] as const;

/** Keys that describe a machine-local path, excluded from settings export. */
export const MACHINE_PATH_SETTING_KEYS = ["ngspicePath"] as const;

const GLOBAL = new Set<string>(GLOBAL_SETTING_KEYS);
const PROJECT = new Set<string>(PROJECT_SETTING_KEYS);
const USER = new Set<string>(USER_SETTING_KEYS);
const USER_PROJECT = new Set<string>(USER_PROJECT_SETTING_KEYS);
const SESSION = new Set<string>(SESSION_SETTING_KEYS);

export function isGlobalSetting(key: string): boolean {
  return GLOBAL.has(key);
}

export function isProjectSetting(key: string): boolean {
  return PROJECT.has(key);
}

export function isUserProjectSetting(key: string): boolean {
  return USER_PROJECT.has(key);
}

/** True for account-scoped keys (user tier only, not userProject). */
export function isUserSetting(key: string): boolean {
  return USER.has(key);
}

export function isSessionSetting(key: string): boolean {
  return SESSION.has(key);
}

export function tierSettingKeys(tier: Exclude<SettingsTier, "session">): readonly string[] {
  switch (tier) {
    case "global":
      return GLOBAL_SETTING_KEYS;
    case "project":
      return PROJECT_SETTING_KEYS;
    case "user":
      return USER_SETTING_KEYS;
    case "userProject":
      return USER_PROJECT_SETTING_KEYS;
  }
}
