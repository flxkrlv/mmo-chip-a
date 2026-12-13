/**
 * layoutExchange.ts — neutral, tool-agnostic schematic layout interchange.
 *
 * The implementation lives in the `netlistdraw` package; this module keeps
 * the historical import paths inside mmo-chip-a.
 */

export {
  buildLayoutExchange,
  parseSvgPath,
  primitivesFromBody,
  orientedOrigin,
} from "netlistdraw";

export type {
  ExchangeDirection,
  ExchangePrimitive,
  ExchangePin,
  ExchangeSymbol,
  ExchangeInstance,
  ExchangeTerminalRef,
  ExchangeNet,
  ExchangeRoute,
  LayoutExchangeCell,
  LayoutExchangeDocument,
  LayoutExchangeNode,
  LayoutExchangeValues,
  LayoutExchangeInput,
} from "netlistdraw";
