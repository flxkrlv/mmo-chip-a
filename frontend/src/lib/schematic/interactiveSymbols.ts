/**
 * interactiveSymbols.ts — symbol templates for the interactive analog
 * schematic.
 *
 * The implementation lives in the `netlistdraw` package; this module keeps
 * the historical import paths inside mmo-chip-a.
 */

export {
  parseSymbolSkin,
  templateForDevice,
  pinForTerminal,
  labelForSpec,
  mosType,
  INTERACTIVE_SCHEMATIC_CSS,
} from "netlistdraw";

export type { SymbolPin, SymbolLabelSpec, SymbolTable, SymbolTemplate } from "netlistdraw";
