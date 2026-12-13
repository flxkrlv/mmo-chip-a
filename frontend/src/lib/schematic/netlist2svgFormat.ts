/**
 * netlist2svgFormat.ts — device list → netlist2svg view format.
 *
 * The implementation lives in the `netlistdraw` package; this module keeps
 * the historical import paths inside mmo-chip-a.
 */

export {
  DEVICE_PORT_MAP,
  cellTypeForDevice,
  deviceAttributes,
  formatDevicesAsNetlist2Svg,
  generateNetlist2SvgViews,
  serializeNetlist2Svg,
} from "netlistdraw";

export type { SchematicValues, Netlist2SvgConfig, YosysNetlist } from "netlistdraw";
