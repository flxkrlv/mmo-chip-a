/**
 * netlist2svgSkin.ts — custom SVG skin and ELK placement presets.
 *
 * The implementation lives in the `netlistdraw` package; this module keeps
 * the historical import paths inside mmo-chip-a.
 */

export {
  CUSTOM_ANALOG_SKIN,
  LAYOUT_STRATEGIES,
  LAYOUT_DIRECTIONS,
  COMPACTION_LEVELS,
  POWER_COLORS,
  buildSkin,
} from "netlistdraw";

export type { LayoutStrategy, LayoutDirection, CompactionLevel } from "netlistdraw";
