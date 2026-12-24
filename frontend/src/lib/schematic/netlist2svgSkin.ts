/**
 * netlist2svgSkin.ts — custom SVG skin and ELK placement presets.
 *
 * The implementation lives in the `netlistdraw` package; this module keeps
 * the historical import paths inside mmo-chip-a.
 */

import { buildSkin } from "netlistdraw";
import type { LayoutStrategy, LayoutDirection, CompactionLevel } from "netlistdraw";

export {
  CUSTOM_ANALOG_SKIN,
  LAYOUT_STRATEGIES,
  LAYOUT_DIRECTIONS,
  COMPACTION_LEVELS,
  POWER_COLORS,
  buildSkin,
} from "netlistdraw";

export type { LayoutStrategy, LayoutDirection, CompactionLevel } from "netlistdraw";

/**
 * Display-only CSS class attached to the rendered SVG. The skin carries both
 * variants, so switching classes swaps chrome without touching geometry or
 * re-running the layout.
 */
export const NETLIST2SVG_DISPLAY_CLASSES = {
  dark: "n2s-svg",
  light: "n2s-light",
} as const;

/** Exports always serialize with the neutral light skin, never the app theme. */
export const NETLIST2SVG_EXPORT_CLASS = NETLIST2SVG_DISPLAY_CLASSES.light;
export const NETLIST2SVG_EXPORT_BACKGROUND = "#ffffff";
export const NETLIST2SVG_EXPORT_STYLE =
  ".n2s-light{fill:none!important}.n2s-light .symbol{stroke-width:2}.n2s-light .detail,.n2s-light .symbol{stroke-linejoin:round;stroke-linecap:round}";

export function displaySvgClass(mode: "dark" | "light"): string {
  return mode === "light" ? NETLIST2SVG_DISPLAY_CLASSES.light : NETLIST2SVG_DISPLAY_CLASSES.dark;
}

/** Layout skin depends only on the ELK placement options, never on the theme. */
export function buildDisplaySkin(
  layoutStrategy?: LayoutStrategy,
  layoutDirection?: LayoutDirection,
  compactionLevel?: CompactionLevel
): string {
  return buildSkin(layoutStrategy, layoutDirection, compactionLevel);
}
