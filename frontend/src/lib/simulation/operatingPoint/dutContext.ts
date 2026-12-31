/**
 * dutContext.ts — shared pure builders for the DC operating-point DUT
 * context used by schematic layout settings.
 *
 * Spice Sim and Analog Netlist can present the same circuit through different
 * editing surfaces (subcircuit picker vs. floorplan region selection), but
 * layout settings must resolve the same scope, DUT netlist, models and
 * excitation for the same block. Keeping the derivation here makes that parity
 * explicit and unit-testable without React.
 */

import type {
  AnalogDevice,
  AssistantFinding,
  DieAnnotations,
  FloorplanRegion,
  SpiceConfig,
} from "shared";
import { composeSimulationNetlist, type SpiceModelSelection } from "shared/spiceModels";
import { collectDieWideAnalogDevices } from "../../../api/dieWideAnalog";
import {
  filterTopLevel,
  parseSubcircuits,
  type SubcircuitEntry,
} from "../../../components/simulation/SubcircuitPicker";
import { sanitizeSpiceName } from "../../export/spice";
import { resolveGlobalPortAliases } from "../../export/hierarchical";
import { findingsToSubcircuits } from "../findingsToSubcircuits";
import { spectreToNgspice } from "../spectreToNgspice";
import { scopeForDut } from "./integration";
import type { OperatingPointLayoutContext } from "./layoutState";
import type { OperatingPointBackend, OperatingPointScope } from "./types";

/** Merge backend SpiceConfig with the user's live global preferences. */
export function mergeOperatingPointSpiceConfig(
  backendConfig: SpiceConfig,
  sheetRPrefs: Record<string, number> | undefined,
  capDensityPref: number,
): SpiceConfig {
  return {
    ...backendConfig,
    sheetR_ohms: { ...(backendConfig.sheetR_ohms ?? {}), ...(sheetRPrefs ?? {}) },
    capDensity_fF_um2: capDensityPref,
  };
}

export interface OperatingPointDutInventory {
  /** Hierarchical Spectre netlist generated from the die data. */
  fullNetlistSpectre: string;
  /** Same netlist converted to ngspice for OP/deck use and subcircuit parsing. */
  fullNetlist: string;
  aiSubcircuits: SubcircuitEntry[];
  allSubcircuits: SubcircuitEntry[];
  allDevices: AnalogDevice[];
  namedNets: Map<number, string>;
  /**
   * Net id → explicit floorplan port alias used by the hierarchical netlist
   * generator. Only aliases that actually rename a net in the generated deck
   * are present (VDD/GND/reference aliases are ignored like the generator).
   */
  netAliases: Map<number, string>;
}

export interface BuildOperatingPointDutInventoryInput {
  annotations?: DieAnnotations;
  fullNetlistSpectre: string;
  mergedConfig: SpiceConfig;
  findings?: AssistantFinding[];
}

/**
 * Build the shared die-wide DUT inventory. Both pages call this with their
 * Spectre hierarchical netlist and the same merged config/findings.
 */
export function buildOperatingPointDutInventory(
  input: BuildOperatingPointDutInventoryInput,
): OperatingPointDutInventory {
  const findings = input.findings ?? [];
  const fullNetlist = spectreToNgspice(input.fullNetlistSpectre);
  if (!input.annotations) {
    return {
      fullNetlistSpectre: input.fullNetlistSpectre,
      fullNetlist,
      aiSubcircuits: [],
      allSubcircuits: filterTopLevel(parseSubcircuits(fullNetlist)),
      allDevices: [],
      namedNets: new Map<number, string>(),
      netAliases: new Map<number, string>(),
    };
  }
  const { devices: allDevices, namedNets } = collectDieWideAnalogDevices(
    input.annotations,
    input.mergedConfig.umPerPx ?? input.annotations.umPerPx ?? 1.0,
    input.mergedConfig,
  );
  const netAliases = buildGeneratorNetAliases(
    input.annotations.floorplanRegions,
    namedNets,
    input.mergedConfig,
  );
  const aiSubcircuits = findingsToSubcircuits(findings, allDevices, namedNets, input.mergedConfig);
  const allSubcircuits = [
    ...aiSubcircuits,
    ...filterTopLevel(parseSubcircuits(fullNetlist)),
  ];
  return {
    fullNetlistSpectre: input.fullNetlistSpectre,
    fullNetlist,
    aiSubcircuits,
    allSubcircuits,
    allDevices,
    namedNets,
    netAliases,
  };
}

/**
 * Mirror `generateHierarchicalNetlist`'s global port-alias rename: aliases
 * for VDD/GND/reference nets are skipped there, so they must be skipped here
 * too. The resulting map gives the exact exported node names of the deck.
 */
export function buildGeneratorNetAliases(
  floorplanRegions: FloorplanRegion[] | undefined,
  namedNets: Map<number, string>,
  config: SpiceConfig,
): Map<number, string> {
  const { aliases } = resolveGlobalPortAliases(floorplanRegions);
  const vdd = config.vdd ?? "VDD";
  const gnd = config.gnd ?? "GND";
  const out = new Map<number, string>();
  for (const [netId, alias] of aliases) {
    const currentName = sanitizeSpiceName(namedNets.get(netId) ?? `n${netId}`);
    if (currentName === vdd || currentName === gnd || currentName === "0") continue;
    out.set(netId, sanitizeSpiceName(alias));
  }
  return out;
}

export interface BuildOperatingPointDutContextInput {
  dieId: string;
  moduleName: string;
  inventory: Pick<OperatingPointDutInventory, "fullNetlist" | "allSubcircuits" | "namedNets" | "netAliases"> & Partial<Pick<OperatingPointDutInventory, "allDevices">>;
  selectedSubcircuit: string | null;
  modelSelection: SpiceModelSelection;
  customModels: string;
  directives: string;
  backend: OperatingPointBackend;
  binPath?: string;
  /** Optional hand-edited simulation netlist (Spice Sim Netlist tab). */
  netlistOverride?: string | null;
  /** Optional DUT handed over by an assistant run (Spice Sim only). */
  handedDut?: { netlist: string; name: string | null } | null;
}

export interface OperatingPointDutContext {
  selectedSubckt: SubcircuitEntry | null;
  selectedDeviceNames?: string[];
  dutNetlist: string;
  simulationNetlist: string;
  effectiveNetlist: string;
  opScope: OperatingPointScope;
  dutLabel: string;
  dutName: string;
  customTestbenchNetlist: string;
  context: OperatingPointLayoutContext;
}

export function buildOperatingPointDutContext(
  input: BuildOperatingPointDutContextInput,
): OperatingPointDutContext {
  const selectedSubckt = input.selectedSubcircuit
    ? input.inventory.allSubcircuits.find((s) => s.name === input.selectedSubcircuit) ?? null
    : null;
  const selectedDeviceNames = selectedSubckt?.deviceNames;
  const handedDut = input.handedDut ?? null;

  const dutNetlist = (() => {
    if (handedDut && (!selectedSubckt || selectedSubckt.name === handedDut.name)) {
      return handedDut.netlist;
    }
    const raw = selectedSubckt ? selectedSubckt.netlist : input.inventory.fullNetlist;
    return selectedSubckt?.source === "ai" ? spectreToNgspice(raw) : raw;
  })();

  const dutLabel = selectedSubckt ? `DUT: ${selectedSubckt.name}` : "Full Netlist";
  const dutName = selectedSubckt?.name ?? "chip";
  const simulationNetlist = composeSimulationNetlist({
    dutNetlist,
    directives: input.directives,
    selection: input.modelSelection,
    customModels: input.customModels,
    dutLabel,
    // A flat DUT is wrapped into a .subckt of this name, so the testbench
    // always has a block to connect the sources to.
    dutName,
  });
  const effectiveNetlist = input.netlistOverride ?? simulationNetlist;
  const opScope = scopeForDut({
    selectedSubcircuit: input.selectedSubcircuit,
    fullName: input.moduleName,
  });
  const context: OperatingPointLayoutContext = {
    dieId: input.dieId,
    scope: opScope,
    dutLabel,
    dutName,
    dutNetlist,
    customTestbenchNetlist: effectiveNetlist,
    selection: input.modelSelection,
    customModels: input.customModels,
    namedNets: input.inventory.namedNets,
    netAliases: input.inventory.netAliases,
    devices: input.inventory.allDevices,
    selectedDeviceNames,
    backend: input.backend,
    binPath: input.binPath,
  };
  return {
    selectedSubckt,
    selectedDeviceNames,
    dutNetlist,
    simulationNetlist,
    effectiveNetlist,
    opScope,
    dutLabel,
    dutName,
    customTestbenchNetlist: effectiveNetlist,
    context,
  };
}

/** Subcircuit name generated for a floorplan region by the hierarchical netlist. */
export function subcircuitNameForRegion(region: FloorplanRegion): string {
  return sanitizeSpiceName(region.name || `Region_${region.id.slice(0, 8)}`);
}

export function findSubcircuitForRegion(
  allSubcircuits: SubcircuitEntry[],
  region: FloorplanRegion,
): SubcircuitEntry | null {
  const name = subcircuitNameForRegion(region);
  return allSubcircuits.find((s) => s.name.toLowerCase() === name.toLowerCase()) ?? null;
}

/** Inverse of `subcircuitNameForRegion`: the floorplan region shown for a
 *  selected subcircuit, or null for the full DUT / non-region subcircuits. */
export function findRegionForSubcircuit(
  regions: FloorplanRegion[] | undefined,
  subcircuitName: string | null | undefined,
): FloorplanRegion | null {
  const wanted = (subcircuitName ?? "").trim().toLowerCase();
  if (!wanted) return null;
  return (regions ?? []).find(
    (region) => subcircuitNameForRegion(region).toLowerCase() === wanted,
  ) ?? null;
}

export interface DutParamRegionMatch {
  regionId: string;
  subcircuitName: string;
}

/**
 * Resolve a `?dut=<name>` URL parameter to a floorplan region. The full
 * module name wins over a same-named region; unknown values stay unresolved.
 */
export function resolveDutParamRegion(input: {
  regions?: FloorplanRegion[];
  allSubcircuits: SubcircuitEntry[];
  moduleName: string;
  dutParam?: string | null;
}): DutParamRegionMatch | null {
  const param = (input.dutParam ?? "").trim();
  if (!param) return null;
  const lower = param.toLowerCase();
  if (lower === input.moduleName.trim().toLowerCase()) return null;
  for (const region of input.regions ?? []) {
    const subName = subcircuitNameForRegion(region);
    if (subName.toLowerCase() !== lower) continue;
    const subckt = findSubcircuitForRegion(input.allSubcircuits, region);
    if (!subckt) return null;
    return { regionId: region.id, subcircuitName: subckt.name };
  }
  return null;
}

export interface RegionScopeSelection {
  /** Region id to show in the schematic (null/"" = full). */
  selectedRegion: string | null;
  /** Subcircuit name for OP scope, or null for the full DUT. */
  selectedSubcircuit: string | null;
  /** Region id to persist into page state when it came from the URL fallback. */
  autoSelectRegionId: string | null;
}

/**
 * Resolve Analog Netlist's floorplan selection into the same OP scope name
 * Spice Sim's subcircuit picker uses.
 *
 * - `selectedRegion === ""` means the full DUT (flat / block overview).
 * - `selectedRegion === null` allows the `?dut=` deep-link fallback.
 * - A region id maps through `sanitizeSpiceName(region.name || Region_<id8>)`
 *   to a parsed netlist subcircuit, case-insensitively.
 */
export function resolveRegionScopeSelection(input: {
  regions?: FloorplanRegion[];
  allSubcircuits: SubcircuitEntry[];
  selectedRegion: string | null | undefined;
  dutParam?: string | null;
  moduleName: string;
}): RegionScopeSelection {
  const regions = input.regions ?? [];
  if (input.selectedRegion === "") {
    return { selectedRegion: "", selectedSubcircuit: null, autoSelectRegionId: null };
  }
  if (input.selectedRegion == null) {
    const match = resolveDutParamRegion({
      regions,
      allSubcircuits: input.allSubcircuits,
      moduleName: input.moduleName,
      dutParam: input.dutParam,
    });
    if (!match) {
      return { selectedRegion: input.selectedRegion ?? null, selectedSubcircuit: null, autoSelectRegionId: null };
    }
    return {
      selectedRegion: match.regionId,
      selectedSubcircuit: match.subcircuitName,
      autoSelectRegionId: match.regionId,
    };
  }
  const region = regions.find((r) => r.id === input.selectedRegion);
  if (!region) {
    return { selectedRegion: input.selectedRegion, selectedSubcircuit: null, autoSelectRegionId: null };
  }
  const subckt = findSubcircuitForRegion(input.allSubcircuits, region);
  return {
    selectedRegion: input.selectedRegion,
    selectedSubcircuit: subckt?.name ?? null,
    autoSelectRegionId: null,
  };
}

/**
 * Build the Spice Sim "Configure" URL with scope-preserving return link.
 * The full DUT uses the module/scope name (not the flat wrapper name `chip`).
 */
export function buildConfigureOperatingPointUrl(input: {
  dieId?: string | null;
  pathname: string;
  search: string;
  scope?: Pick<OperatingPointScope, "name"> | null;
  dutName?: string;
  moduleName: string;
}): string {
  const query = new URLSearchParams();
  if (input.dieId) query.set("die", input.dieId);
  const scopeName = (input.scope?.name ?? "").trim();
  const dut = scopeName || input.dutName || input.moduleName;
  if (dut) query.set("dut", dut);
  query.set("dcsetup", "1");
  const returnParams = new URLSearchParams(input.search);
  if (dut) returnParams.set("dut", dut);
  else returnParams.delete("dut");
  const returnQuery = returnParams.toString();
  const returnTo = `${input.pathname}${returnQuery ? `?${returnQuery}` : ""}`;
  query.set("returnTo", returnTo);
  return `/spice-sim?${query.toString()}`;
}
