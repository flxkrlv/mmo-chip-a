/**
 * analogCanvasProject.ts — Analog Canvas project conversion.
 *
 * The implementation lives in the `netlistdraw` package; this module keeps
 * the historical import paths inside mmo-chip-a.
 */

export {
  ANALOG_CANVAS_SCHEMA_VERSION,
  hierarchicalSymbolId,
  convertLayoutToProject,
} from "netlistdraw";

export type { ConvertOptions, ConvertStats, ConvertResult } from "netlistdraw";
