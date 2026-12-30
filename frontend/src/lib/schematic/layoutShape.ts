/**
 * layoutShape.ts — pure preference model for supply-oriented placement (v2).
 *
 * GUI preference values vs. the NetlistDraw API options:
 *   - `legacy`  → omit `layoutShape` (previous placement behavior, A/B control)
 *   - `analog`  → `{ layoutShape: "analog" }` (Auto policy; no row limit)
 *   - `compact` → `{ layoutShape: "compact" }`
 *   - `wide`    → `{ layoutShape: "wide" }`
 *   - `custom`  → `{ layoutShape: "analog", verticalPlacement?: { maxRows, mode } }`
 *
 * No positive active `maxDeviceRows` means no `verticalPlacement` is sent.
 * The returned objects are always fresh; callers never mutate preferences.
 */

export type LayoutShapePreference = "legacy" | "analog" | "compact" | "wide" | "custom";
export type LayoutShapeOption = "analog" | "compact" | "wide";
export type RowLimitMode = "soft" | "strict";

export const LAYOUT_SHAPE_PREFERENCES: readonly LayoutShapePreference[] = [
  "legacy",
  "analog",
  "compact",
  "wide",
  "custom",
];

/** Fresh-install default. The public default stays `legacy` until the owner
 *  accepts the GUI; a local `.env.local` with
 *  `VITE_MMO_DEFAULT_LAYOUT_SHAPE=analog` enables the new default for fresh
 *  settings only. */
export const DEFAULT_LAYOUT_SHAPE_PREFERENCE: LayoutShapePreference = "legacy";

const ENV_SHAPES: readonly LayoutShapePreference[] = ["legacy", "analog", "compact", "wide"];

export interface LayoutShapeState {
  layoutShape: LayoutShapePreference;
  maxDeviceRows: number | null;
  lastCustomMaxDeviceRows: number | null;
  rowLimitMode: RowLimitMode;
}

export interface LayoutShapeRequest {
  layoutShape?: LayoutShapeOption;
  verticalPlacement?: { maxRows: number; mode: RowLimitMode };
}

export function normalizeLayoutShapePreference(value: unknown): LayoutShapePreference {
  return typeof value === "string" &&
    (LAYOUT_SHAPE_PREFERENCES as readonly string[]).includes(value)
    ? (value as LayoutShapePreference)
    : DEFAULT_LAYOUT_SHAPE_PREFERENCE;
}

export function normalizePositiveRows(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 1
    ? value
    : null;
}

export function envDefaultLayoutShape(
  env: Record<string, unknown> | undefined = (import.meta as { env?: Record<string, unknown> }).env,
): LayoutShapePreference {
  const viteRaw = typeof env?.VITE_MMO_DEFAULT_LAYOUT_SHAPE === "string"
    ? env.VITE_MMO_DEFAULT_LAYOUT_SHAPE
    : undefined;
  // Vitest exposes stubbed variables through process.env only, so fall back to
  // it when the Vite env object has no explicit value.
  const nodeRaw =
    viteRaw === undefined &&
    typeof process !== "undefined" &&
    process.env &&
    typeof process.env.VITE_MMO_DEFAULT_LAYOUT_SHAPE === "string"
      ? process.env.VITE_MMO_DEFAULT_LAYOUT_SHAPE
      : undefined;
  const raw = (viteRaw ?? nodeRaw ?? "").trim().toLowerCase();
  return (ENV_SHAPES as readonly string[]).includes(raw)
    ? (raw as LayoutShapePreference)
    : DEFAULT_LAYOUT_SHAPE_PREFERENCE;
}

/**
 * Normalize persisted/user values. A positive `maxDeviceRows` always means
 * Custom mode (so old preferences that only stored a positive rows value open
 * with the previous mode intact). Invalid/missing values safely fall back.
 */
export function normalizeLayoutShapeState(input: {
  layoutShape?: unknown;
  maxDeviceRows?: unknown;
  lastCustomMaxDeviceRows?: unknown;
  rowLimitMode?: unknown;
  defaultShape?: LayoutShapePreference;
}): LayoutShapeState {
  const maxDeviceRows = normalizePositiveRows(input.maxDeviceRows);
  const lastCustomMaxDeviceRows =
    normalizePositiveRows(input.lastCustomMaxDeviceRows) ?? maxDeviceRows;
  let layoutShape = input.layoutShape === undefined && input.defaultShape
    ? input.defaultShape
    : normalizeLayoutShapePreference(input.layoutShape);
  if (maxDeviceRows != null) layoutShape = "custom";
  return {
    layoutShape,
    maxDeviceRows,
    lastCustomMaxDeviceRows,
    rowLimitMode: input.rowLimitMode === "strict" ? "strict" : "soft",
  };
}

/** Build the NetlistDraw request from persisted GUI preferences. */
export function layoutRequestFromPreferences(input: {
  layoutShape?: unknown;
  maxDeviceRows?: unknown;
  lastCustomMaxDeviceRows?: unknown;
  rowLimitMode?: unknown;
}): LayoutShapeRequest {
  const state = normalizeLayoutShapeState(input);
  if (state.layoutShape === "legacy") return {};
  if (state.layoutShape === "custom") {
    return state.maxDeviceRows != null
      ? {
          layoutShape: "analog",
          verticalPlacement: { maxRows: state.maxDeviceRows, mode: state.rowLimitMode },
        }
      : { layoutShape: "analog" };
  }
  return { layoutShape: state.layoutShape };
}

/**
 * Pure state transition for choosing a Layout shape in the GUI.
 * - Leaving Custom remembers the active positive limit separately and clears
 *   the active limit.
 * - Entering Custom restores the remembered number (if any).
 */
export function transitionLayoutShapePreference(
  current: LayoutShapeState,
  nextValue: unknown,
): LayoutShapeState {
  const next = normalizeLayoutShapePreference(nextValue);
  const remembered = current.maxDeviceRows ?? current.lastCustomMaxDeviceRows;
  if (next === current.layoutShape) {
    if (next === "custom" && current.maxDeviceRows == null && remembered != null) {
      return { ...current, maxDeviceRows: remembered, lastCustomMaxDeviceRows: remembered };
    }
    return current;
  }
  if (next === "custom") {
    return {
      ...current,
      layoutShape: "custom",
      maxDeviceRows: remembered,
      lastCustomMaxDeviceRows: remembered,
    };
  }
  return {
    ...current,
    layoutShape: next,
    maxDeviceRows: null,
    lastCustomMaxDeviceRows: remembered,
  };
}
