/**
 * interactiveAnalogLayout.ts — layout + routing engine for the interactive
 * analog schematic.
 *
 * The implementation lives in the `netlistdraw` package (single source of
 * truth shared with the NetlistDraw app). This module keeps the historical
 * import paths inside mmo-chip-a.
 */

export {
  runInteractiveLayout,
  buildInteractiveElkGraph,
  elkResultIsSane,
  gridFallback,
  buildNetIndex,
  powerDevices,
  ioNetList,
  terminalPinLookup,
  deviceKey,
  routeNetLocal,
  WireGrid,
  transformPin,
  orientedSize,
  deviceObstacle,
  anchorWorld,
  WIRE_OBSTACLE_PAD,
  blockDevices,
  blockSize,
  blockPortStubs,
  isBlockKey,
  isBlockDevice,
  regionExternalNets,
  INTERACTIVE_ELK_DEFAULTS,
} from "netlistdraw";

export type {
  AnalogLayoutOptions,
  AnchorInfo,
  BlockPortStub,
  DeviceOrientationLike,
  HierarchyBlock,
  HierarchyCellInput,
  InteractiveLayoutResult,
  LocalRouteOptions,
  Obstacle,
  Point,
  PortRole,
  TracedEdge,
  WireData,
} from "netlistdraw";
