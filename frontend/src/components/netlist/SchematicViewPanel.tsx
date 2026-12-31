/**
 * SchematicViewPanel.tsx — Renders schematics and functional block diagrams.
 *
 * Two render modes:
 *   - Analog: transistor-level schematic via netlist2svg (ELK layout)
 *   - Functional: block diagram showing floorplan regions as sub-module rectangles
 *
 * ⚠ We previously experimented with @spice-ts/ui as an alternative SVG schematic
 *   renderer, but its rendering quality was poor and it lacked customisation.
 *   It has been replaced entirely by netlist2svg.  The old import and types
 *   (SpiceSchematicPrototype, SpiceTSResult, generateSpiceTSViews) remain in
 *   the file for reference but are no longer wired into the UI.
 *
 * netlist2svg loads ELK.js (~2MB) on first use.
 */

import { useEffect, useMemo, useState, useRef, useCallback } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { DieAnnotations, FloorplanRegion, SpiceConfig } from "shared";
import { generateSpiceTSViews } from "../../lib/schematic/spiceTSFormat";
import { Netlist2SvgView, type Netlist2SvgHandle } from "./Netlist2SvgView";
import { LAYOUT_STRATEGIES, LAYOUT_DIRECTIONS, COMPACTION_LEVELS, type LayoutStrategy, type LayoutDirection, type CompactionLevel } from "../../lib/schematic/netlist2svgSkin";
import { formatDevicesAsNetlist2Svg } from "../../lib/schematic/netlist2svgFormat";
import { loadCircuit, type LayoutDiagnostics } from "netlistdraw";
import { useI18n } from "../../i18n/useI18n";
import { operatingPointStore } from "../../lib/simulation/operatingPoint/store";
import { useOperatingPointLayout } from "../../lib/simulation/operatingPoint/useOperatingPointLayout";
import type { OperatingPointLayoutContext } from "../../lib/simulation/operatingPoint/layoutState";
import { layoutRequestFromPreferences } from "../../lib/schematic/layoutShape";
import { buildConfigureOperatingPointUrl } from "../../lib/simulation/operatingPoint/dutContext";
import { generateBlockDiagram } from "../../lib/schematic/blockDiagramFormat";
import { NetlistSettingsPanel } from "./NetlistSettingsPanel";
import { LayoutDiagnosticsPanel } from "./LayoutDiagnosticsPanel";
import { collectDieWideAnalogDevices, getRenameVersion } from "../../api/dieWideAnalog";
import { useAnalogNamesVersion } from "../../state/analogDeviceNames";
import { matchGeometry } from "../../lib/export/matching";
import { normalizeBJTM } from "../../lib/export/spice";
import {
  regionExternalNets,
  type HierarchyBlock,
  type HierarchyCellInput,
} from "../../lib/schematic/interactiveAnalogLayout";
import { InteractiveAnalogSchematic } from "./InteractiveAnalogSchematic";
import {
  scopeKey as interactiveScopeKey,
  useInteractiveSchematic,
} from "../../state/interactiveSchematic";
import { useSession } from "../../state/session";
import { usePreferences } from "../../state/preferences";
import { floorplanNameInline } from "../../lib/floorplanName";
import {
  OperatingRegionCard,
  matchRegionPoints,
} from "@netlistdraw/react";
import { buildOperatingRegionStrings } from "../../lib/schematic/operatingRegionStrings";
import { resolveRegionNotice } from "../../lib/simulation/operatingPoint/regionNotice";
import { useWorkspaceTheme } from "../../lib/workspaceTheme";

// ── Props ───────────────────────────────────────────────────────

interface Props {
  annotations: DieAnnotations;
  moduleName: string;
  hierarchical: boolean;
  spiceConfig?: SpiceConfig;
  floorplanRegions?: FloorplanRegion[];
  /** Currently selected region id (controlled from parent for persistence) */
  selectedRegion?: string | null;
  /** Called when user clicks a region button */
  onSelectRegion?: (regionId: string | null) => void;
  /** Optional read-only assistant finding: render this device subset as a schematic fragment. */
  selectedDeviceNames?: string[];
  focusDevice?: { name: string };
  onDeviceSelect?: (names: string[]) => void;
  compact?: boolean;
  collapseEquivalents?: boolean;
  onCollapseEquivalentsChange?: (collapsed: boolean) => void;
  /**
   * Optional hand-edited netlist text (from the Code tab). When present, it
   * fully overrides the die-derived devices below — the schematic renders a
   * tentative sketch parsed straight from this text instead of extraction
   * results. Hierarchy/regions don't apply to a flat hand-typed netlist.
   */
  manualSource?: string | null;
  /** Hand the built analog-canvas project to the RNL tab. */
  onRnlExport?: (project: unknown, projectName: string) => void | Promise<void>;
  /** Current DUT/config needed to resolve DC operating-point layout hints. */
  operatingPointContext?: OperatingPointLayoutContext | null;
  /** Optional handler for "Configure in Spice Sim" (defaults to navigation). */
  onConfigureOperatingPoint?: () => void;
}

// ── Component ───────────────────────────────────────────────────

const NO_SELECTED_DEVICES: string[] = [];

export function SchematicViewPanel({
  annotations,
  moduleName,
  hierarchical,
  spiceConfig,
  floorplanRegions,
  selectedRegion: selectedRegionProp,
  onSelectRegion,
  selectedDeviceNames = NO_SELECTED_DEVICES,
  focusDevice,
  onDeviceSelect,
  compact = false,
  collapseEquivalents,
  onCollapseEquivalentsChange,
  manualSource = null,
  onRnlExport,
  operatingPointContext = null,
  onConfigureOperatingPoint,
}: Props) {
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useI18n();
  const [renderMode, setRenderMode] = useState<"analog" | "functional">("analog");
  /** Schematic engine: static netlist2svg SVG or interactive draggable canvas.
   *  Interactive is the default (legacy static is opt-in). */
  const [engine, setEngine] = useState<"static" | "interactive">("interactive");
  /** Netlist render settings modal. */
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** Analog layout engine and rail mode (NetlistDraw settings). */
  const [layoutEngine, setLayoutEngine] = useState<"auto" | "semantic" | "elk">("auto");
  const [rails, setRails] = useState<"auto" | "continuous" | "distributed">("auto");
  const dieId = useSession((s) => s.dieId);

  // Persisted (user settings) layout + fine ELK tuning.
  const layoutStrategy = usePreferences((s) => s.netlistLayoutStrategy);
  const layoutDirection = usePreferences((s) => s.netlistLayoutDirection);
  const compactionLevel = usePreferences((s) => s.netlistCompaction);
  const nodeNode = usePreferences((s) => s.netlistNodeNode);
  const betweenLayers = usePreferences((s) => s.netlistBetweenLayers);
  const edgeEdge = usePreferences((s) => s.netlistEdgeEdge);
  const edgeNode = usePreferences((s) => s.netlistEdgeNode);
  const favorStraightEdges = usePreferences((s) => s.netlistFavorStraightEdges);
  const showIoPins = usePreferences((s) => s.netlistShowIoPins);
  const showMosBulk = usePreferences((s) => s.netlistShowMosBulk);
  const showSemanticOverlay = usePreferences((s) => s.netlistShowSemanticOverlay);
  const setShowSemanticOverlay = usePreferences((s) => s.setNetlistShowSemanticOverlay);
  const showHierarchy = usePreferences((s) => s.netlistShowHierarchy);
  const showLegacyStatic = usePreferences((s) => s.netlistShowLegacyStatic);
  const dragMode = usePreferences((s) => s.netlistDragMode);
  const useOperatingPoint = usePreferences((s) => s.useOperatingPoint);
  const setUseOperatingPoint = usePreferences((s) => s.setUseOperatingPoint);
  const voltageInfluence = usePreferences((s) => s.voltageInfluence);
  const setVoltageInfluence = usePreferences((s) => s.setVoltageInfluence);
  const showNodeVoltages = usePreferences((s) => s.showNodeVoltages);
  const setShowNodeVoltages = usePreferences((s) => s.setShowNodeVoltages);
  const showOperatingRegions = usePreferences((s) => s.showOperatingRegions);
  const setShowOperatingRegions = usePreferences((s) => s.setShowOperatingRegions);
  const colorByOperatingRegion = usePreferences((s) => s.colorByOperatingRegion);
  const setColorByOperatingRegion = usePreferences((s) => s.setColorByOperatingRegion);
  const separateIndependentGroups = usePreferences((s) => s.separateIndependentGroups);
  const setSeparateIndependentGroups = usePreferences((s) => s.setSeparateIndependentGroups);
  const experimentalV4 = usePreferences((s) => s.experimentalV4);
  const setExperimentalV4 = usePreferences((s) => s.setExperimentalV4);
  const [pendingArrange, setPendingArrange] = useState(false);
  const [selectedCanvasKeys, setSelectedCanvasKeys] = useState<string[]>([]);
  const canvasTheme = useWorkspaceTheme().mode;
  const maxDeviceRows = usePreferences((s) => s.maxDeviceRows);
  const setMaxDeviceRows = usePreferences((s) => s.setMaxDeviceRows);
  const layoutShape = usePreferences((s) => s.layoutShape);
  const setLayoutShape = usePreferences((s) => s.setLayoutShape);
  const lastCustomMaxDeviceRows = usePreferences((s) => s.lastCustomMaxDeviceRows);
  const rowLimitMode = usePreferences((s) => s.rowLimitMode);
  const setRowLimitMode = usePreferences((s) => s.setRowLimitMode);
  const [layoutDiagnostics, setLayoutDiagnostics] = useState<LayoutDiagnostics | null>(null);
  const operatingPoint = useOperatingPointLayout({
    enabled: useOperatingPoint,
    context: operatingPointContext,
    voltageInfluence,
    store: operatingPointStore,
  });
  const layoutRequest = useMemo(
    () => layoutRequestFromPreferences({
      layoutShape,
      maxDeviceRows,
      lastCustomMaxDeviceRows,
      rowLimitMode,
    }),
    [layoutShape, maxDeviceRows, lastCustomMaxDeviceRows, rowLimitMode],
  );
  const placementHints = useOperatingPoint && operatingPoint.resolution.canApplyHints
    ? operatingPoint.resolution.hints
    : undefined;
  const overlayHints = operatingPoint.resolution.overlayHints;
  const handleConfigureOperatingPoint = useCallback(() => {
    if (onConfigureOperatingPoint) {
      onConfigureOperatingPoint();
      return;
    }
    navigate(buildConfigureOperatingPointUrl({
      dieId,
      pathname: location.pathname,
      search: location.search,
      scope: operatingPointContext?.scope ?? null,
      dutName: operatingPointContext?.dutName,
      moduleName,
    }));
  }, [onConfigureOperatingPoint, dieId, operatingPointContext, moduleName, location.pathname, location.search, navigate]);
  const operatingPointScopeLabel = operatingPointContext
    ? `${operatingPointContext.dutLabel ?? operatingPointContext.scope.name}${operatingPointContext.scope.instancePath ? ` · ${operatingPointContext.scope.instancePath}` : ""}`
    : "";
  const regionEnabled = showOperatingRegions || colorByOperatingRegion;
  const regionScope = useMemo(
    () => (operatingPointContext ? JSON.stringify(operatingPointContext.scope) : undefined),
    [operatingPointContext],
  );
  const regionPoints = operatingPoint.resolution.regionPoints;
  const regionStrings = useMemo(() => buildOperatingRegionStrings(t), [t]);
  const regionNotice = useMemo(
    () => resolveRegionNotice({
      enabled: regionEnabled,
      resolution: operatingPoint.resolution,
      scope: regionScope,
    }),
    [regionEnabled, operatingPoint.resolution, regionScope],
  );
  const regionNoticeText = regionNotice ? t(regionNotice.messageKey) : null;
  const runRegionAction = useCallback(() => {
    if (!regionNotice || !regionNotice.actionEnabled) return;
    if (regionNotice.action === "configure") {
      handleConfigureOperatingPoint();
    } else if (regionNotice.action === "runOp" || regionNotice.action === "refreshOp") {
      void operatingPoint.runOp();
    }
  }, [regionNotice, handleConfigureOperatingPoint, operatingPoint.runOp]);
  const {
    setNetlistLayoutStrategy: setLayoutStrategy,
    setNetlistLayoutDirection: setLayoutDirection,
    setNetlistCompaction: setCompactionLevel,
    setNetlistNodeNode: setNodeNode,
    setNetlistBetweenLayers: setBetweenLayers,
    setNetlistEdgeEdge: setEdgeEdge,
    setNetlistEdgeNode: setEdgeNode,
    setNetlistFavorStraightEdges: setFavorStraightEdges,
    setNetlistShowIoPins: setShowIoPins,
    setNetlistShowMosBulk: setShowMosBulk,
    setNetlistShowHierarchy: setShowHierarchy,
    setNetlistShowLegacyStatic: setShowLegacyStatic,
    setNetlistDragMode: setDragMode,
  } = usePreferences.getState();

  const n2sRef = useRef<Netlist2SvgHandle>(null);

  // ══ Generate spice-ts views ═══════════════════════════════════
  const namesVer = useAnalogNamesVersion((s) => s.v);
  const views = useMemo(
    () => generateSpiceTSViews(annotations, moduleName, spiceConfig, hierarchical ? floorplanRegions : undefined),
    [annotations, moduleName, spiceConfig, hierarchical, floorplanRegions, namesVer],
  );

  // ══ Generate netlist2svg views ════════════════════════════════
  const n2sData = useMemo(() => {
    const config: SpiceConfig = { vdd: "VDD", gnd: "GND", ...spiceConfig };
    const { devices, namedNets, ioNetIds } = collectDieWideAnalogDevices(
      annotations,
      spiceConfig?.umPerPx ?? annotations.umPerPx ?? 1.0,
      config,
    );
    // Devices already have stable instance names from assignStableInstanceNames
    // inside collectDieWideAnalogDevices. No need to call assignInstanceNames.
    matchGeometry(devices as any[], config, namedNets);
    const named = normalizeBJTM(devices);

    // Build hierarchical (per-region) device lists
    let floorplanDevices: Map<string, AnalogDevice[]> | undefined;
    if (hierarchical && floorplanRegions && floorplanRegions.length > 0) {
      floorplanDevices = new Map();
      const assignedKeys = new Set<string>();
      const typedDevices = named as (import("shared").AnalogDevice & { instanceName: string })[];
      
      for (const region of floorplanRegions) {
        const inside: typeof typedDevices = [];
        for (const d of typedDevices) {
          const key = d.instanceName ?? d.id;
          if (assignedKeys.has(key)) continue;
          if (deviceInRegion(d, region)) {
            inside.push(d);
            assignedKeys.add(key);
          }
        }
        if (inside.length > 0) {
          floorplanDevices.set(region.id, inside as any);
        }
      }

      // Unassigned devices
      const unassigned = typedDevices.filter((d) => {
        const k = d.instanceName ?? d.id;
        return !assignedKeys.has(k);
      });
      if (unassigned.length > 0) {
        floorplanDevices.set("__unassigned__", unassigned as any);
      }
    }

    const flat = formatDevicesAsNetlist2Svg(
      named,
      namedNets,
      moduleName,
      {
        vdd: config.vdd ?? "VDD",
        gnd: config.gnd ?? "GND",
        hierarchical,
        ioNetIds,
        showNetLabels: false,
        capDensity_fF_um2: config.capDensity_fF_um2,
        sheetR_ohms: config.sheetR_ohms,
      },
    );

    return { flatJson: flat, floorplanDevices, namedNets, ioNetIds, devices: named as import("shared").AnalogDevice[] };
  }, [annotations, moduleName, spiceConfig, hierarchical, floorplanRegions, getRenameVersion(), namesVer]);

  // ══ Manual/tentative override — hand-edited netlist from the Code tab ═
  // When present, this fully replaces the die-derived n2sData below with
  // devices parsed straight from the user's text, so a schematic can be
  // sketched before real layout extraction exists. Flat only — hierarchy
  // and floorplan regions don't apply to hand-typed text.
  const manualData = useMemo(() => {
    if (!manualSource || !manualSource.trim()) return null;
    return loadCircuit(manualSource, { vdd: spiceConfig?.vdd, gnd: spiceConfig?.gnd, flatten: true });
  }, [manualSource, spiceConfig?.vdd, spiceConfig?.gnd]);
  const isManual = manualData !== null;

  const effectiveN2s = useMemo(() => {
    if (!manualData) return n2sData;
    const ioNetIds = new Set(manualData.ports.map(port => port.netId));
    const flat = formatDevicesAsNetlist2Svg(
      manualData.devices,
      manualData.namedNets,
      `${moduleName}.tentative`,
      {
        vdd: spiceConfig?.vdd ?? "VDD",
        gnd: spiceConfig?.gnd ?? "GND",
        hierarchical: false,
        ioNetIds,
        showNetLabels: false,
        capDensity_fF_um2: spiceConfig?.capDensity_fF_um2,
        sheetR_ohms: spiceConfig?.sheetR_ohms,
      },
    );
    return {
      flatJson: flat,
      floorplanDevices: undefined as Map<string, AnalogDevice[]> | undefined,
      namedNets: manualData.namedNets,
      ioNetIds,
      devices: manualData.devices,
    };
  }, [manualData, n2sData, moduleName, spiceConfig]);

  // ══ Functional block diagram ═════════════════════════════════
  const blockDiagramJson = useMemo(() => {
    if (isManual) return null;
    if (!hierarchical || !floorplanRegions || floorplanRegions.length === 0) return null;
    if (!n2sData.floorplanDevices) return null;
    // Separate region blocks from unassigned (top-level) devices
    const regionDevices = new Map<string, AnalogDevice[]>();
    let unassignedDevices: AnalogDevice[] = [];
    for (const [regionId, devices] of n2sData.floorplanDevices) {
      if (regionId === "__unassigned__") {
        unassignedDevices = devices;
      } else {
        regionDevices.set(regionId, devices);
      }
    }
    // At least one real region is needed
    if (regionDevices.size === 0 && unassignedDevices.length === 0) return null;
    if (regionDevices.size === 0) return null; // only unassigned — use analog view instead
    const cfg: SpiceConfig = { vdd: "VDD", gnd: "GND", ...spiceConfig };
    return generateBlockDiagram(
      regionDevices,
      floorplanRegions,
      n2sData.namedNets,
      n2sData.ioNetIds,
      moduleName,
      {
        vdd: cfg.vdd ?? "VDD",
        gnd: cfg.gnd ?? "GND",
        capDensity_fF_um2: cfg.capDensity_fF_um2,
        sheetR_ohms: cfg.sheetR_ohms,
      },
      unassignedDevices.length > 0 ? unassignedDevices : undefined,
    );
  }, [isManual, hierarchical, floorplanRegions, n2sData, moduleName, spiceConfig]);

  /** Is functional mode available? Need hierarchical + regions with devices */
  const functionalAvail = blockDiagramJson !== null;

  // ── Region state ──────────────────────────────────────────────
  const regionIds = useMemo(
    () => [...views.perRegion.keys()],
    [views.perRegion],
  );
  const [internalRegion, setInternalRegion] = useState<string | null>(null);
  const activeRegion = selectedRegionProp === undefined ? internalRegion : selectedRegionProp;

  // ── Download handler (netlist2svg only) ──────────────────────
  const handleDownload = useCallback((format: "svg" | "png" | "json") => {
    const region = activeRegion ? activeRegion.slice(0, 8) : "full";
    const baseName = `${moduleName}_${region}`;

    if (format === "json") {
      const json = n2sRef.current?.getJson();
      if (!json) return;
      const blob = new Blob([JSON.stringify(json, null, 2)], { type: "application/json" });
      downloadBlob(blob, `${baseName}.json`);
      return;
    }

    const svgString = n2sRef.current?.getSvgString();
    if (!svgString) return;

    if (format === "svg") {
      const blob = new Blob([svgString], { type: "image/svg+xml" });
      downloadBlob(blob, `${baseName}.svg`);
      return;
    }

    // PNG: render SVG to canvas
    const size = n2sRef.current?.getSvgSize();
    if (!size) return;
    const scale = 2;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(size.width * scale);
    canvas.height = Math.round(size.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const img = new Image();
    img.onload = () => {
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((blob) => {
        if (blob) downloadBlob(blob, `${baseName}.png`);
      }, "image/png");
    };
    img.src = "data:image/svg+xml;base64," + btoa(unescape(encodeURIComponent(svgString)));
  }, [activeRegion, moduleName]);

  // Return to the top scope when the selected region no longer has a view.
  useEffect(() => {
    if (!activeRegion || regionIds.includes(activeRegion)) return;
    setInternalRegion(null);
    onSelectRegion?.(null);
  }, [activeRegion, regionIds, onSelectRegion]);

  // Legacy static renderer is opt-in: when hidden, force the interactive
  // engine and the analog render mode (a stale persisted "static" choice or
  // hidden "functional" from an earlier session must not override defaults).
  useEffect(() => {
    if (!showLegacyStatic && engine !== "interactive") setEngine("interactive");
    if (!showLegacyStatic && renderMode !== "analog") setRenderMode("analog");
  }, [showLegacyStatic, engine, renderMode]);

  const handleSelectRegion = (id: string) => {
    setInternalRegion(id);
    onSelectRegion?.(id);
  };

  // ── Current data ──────────────────────────────────────────────

  const currentN2sJson = useMemo(() => {
    if (isManual) return effectiveN2s.flatJson;
    if (selectedDeviceNames.length > 0) {
      const selected = n2sData.devices.filter((device) => selectedDeviceNames.includes(device.instanceName ?? device.id));
      if (selected.length > 0) {
        return formatDevicesAsNetlist2Svg(
          selected,
          n2sData.namedNets,
          `${moduleName}.assistant_fragment`,
          {
            vdd: spiceConfig?.vdd ?? "VDD",
            gnd: spiceConfig?.gnd ?? "GND",
            hierarchical: false,
            ioNetIds: n2sData.ioNetIds,
            showNetLabels: true,
            capDensity_fF_um2: spiceConfig?.capDensity_fF_um2,
            sheetR_ohms: spiceConfig?.sheetR_ohms,
          },
        );
      }
    }
    if (hierarchical && activeRegion && n2sData.floorplanDevices) {
      const regionDevices = n2sData.floorplanDevices.get(activeRegion);
      if (regionDevices) {
        return formatDevicesAsNetlist2Svg(
          regionDevices,
          n2sData.namedNets,
          `${moduleName}.${activeRegion.slice(0, 8)}`,
          {
            vdd: spiceConfig?.vdd ?? "VDD",
            gnd: spiceConfig?.gnd ?? "GND",
            hierarchical,
            ioNetIds: n2sData.ioNetIds,
            showNetLabels: false,
            capDensity_fF_um2: spiceConfig?.capDensity_fF_um2,
            sheetR_ohms: spiceConfig?.sheetR_ohms,
          },
        );
      }
      return null;
    }
    return n2sData.flatJson;
  }, [isManual, effectiveN2s, hierarchical, activeRegion, n2sData, moduleName, spiceConfig, selectedDeviceNames]);

  // ── Hierarchy blocks ─────────────────────────────────────────
  // Floorplan regions collapsed into subcircuit rectangles (interactive
  // "show hierarchy"). Defined BEFORE interactiveScope (it keys the slot).
  const hierarchyBlocks: HierarchyBlock[] | undefined = useMemo(() => {
    if (isManual) return undefined;
    if (!showHierarchy || activeRegion) return undefined;
    if (selectedDeviceNames.length > 0) return undefined; // hierarchy only on "All"
    if (!hierarchical || !floorplanRegions || floorplanRegions.length === 0) return undefined;
    if (!n2sData.floorplanDevices) return undefined;
    const regionDevices = new Map<string, AnalogDevice[]>();
    let unassignedDevices: AnalogDevice[] = [];
    for (const [regionId, devs] of n2sData.floorplanDevices) {
      if (regionId === "__unassigned__") unassignedDevices = devs;
      else regionDevices.set(regionId, devs);
    }
    if (regionDevices.size === 0) return undefined;
    const cfg: SpiceConfig = { vdd: "VDD", gnd: "GND", ...spiceConfig };
    // region.name is the readable block label (not the raw regionId).
    const regionNames = new Map<string, string>();
    for (const r of floorplanRegions) regionNames.set(r.id, (r.name && floorplanNameInline(r.name)) || r.id);
    return regionExternalNets(
      regionDevices,
      unassignedDevices,
      n2sData.ioNetIds,
      n2sData.namedNets,
      { vdd: cfg.vdd ?? "VDD", gnd: cfg.gnd ?? "GND" },
      regionNames,
    );
  }, [isManual, showHierarchy, activeRegion, selectedDeviceNames, hierarchical, floorplanRegions, n2sData, spiceConfig]);

  // ── Hierarchy child Cells (for the analog-canvas export) ──────
  // Each block carries the devices it collapses, so the exporter can emit a
  // real subcircuit document instead of dropping the block. The region's own
  // canvas slot supplies its saved positions/orientations when it has them.
  const hierarchyCells: HierarchyCellInput[] | undefined = useMemo(() => {
    if (!hierarchyBlocks) return undefined;
    return hierarchyBlocks.map((block) => ({
      id: block.regionId,
      name: block.name,
      devices: n2sData.floorplanDevices?.get(block.regionId) ?? [],
      pins: [...block.nets, ...(block.supplyNets ?? [])],
      layoutScopeKey: interactiveScopeKey(
        dieId,
        moduleName,
        `region:${block.regionId}`,
      ),
    }));
  }, [hierarchyBlocks, n2sData, dieId, moduleName]);

  // ── Region boundary pins (shown when viewing a subcircuit) ─────
  // When a region is selected (subcircuit view) and hierarchy overview is off,
  // compute the block's external nets so InteractiveAnalogSchematic can render
  // them as labeled pins at the canvas edges (inputs left, outputs right).
  // Works for both floorplan regions AND device subsets (AI/netlist subcircuits).
  const regionPins: HierarchyBlock["nets"] | undefined = useMemo(() => {
    if (isManual || !hierarchical) return undefined;
    // Determine which devices are currently displayed
    let displayedDevices: AnalogDevice[] | undefined;
    if (selectedDeviceNames.length > 0) {
      // Device subset selected (AI/netlist subcircuit from picker)
      displayedDevices = n2sData.devices.filter((d) => selectedDeviceNames.includes(d.instanceName ?? d.id));
    } else if (activeRegion && n2sData.floorplanDevices) {
      // Floorplan region selected
      displayedDevices = n2sData.floorplanDevices.get(activeRegion);
    }
    if (!displayedDevices || displayedDevices.length === 0) return undefined;
    // Compute boundary nets: nets used by displayed devices that also appear
    // in other devices or are die I/O pins.
    const cfg: SpiceConfig = { vdd: "VDD", gnd: "GND", ...spiceConfig };
    const vdd = cfg.vdd ?? "VDD";
    const gnd = cfg.gnd ?? "GND";
    const displayedDeviceKeys = new Set(displayedDevices.map((d) => d.instanceName ?? d.id));
    const displayedNetIds = new Set<number>();
    for (const d of displayedDevices) for (const t of d.terminals) if (t.netId >= 0) displayedNetIds.add(t.netId);
    // Nets used by devices OUTSIDE the selection
    const externalNetIds = new Set<number>();
    for (const d of n2sData.devices) {
      if (displayedDeviceKeys.has(d.instanceName ?? d.id)) continue;
      for (const t of d.terminals) if (t.netId >= 0) externalNetIds.add(t.netId);
    }
    const nets: HierarchyBlock["nets"] = [];
    for (const netId of displayedNetIds) {
      const name = n2sData.namedNets.get(netId);
      if (!name) continue;
      if (name === vdd || name === gnd) continue;
      if (!externalNetIds.has(netId) && !n2sData.ioNetIds.has(netId)) continue;
      // Infer direction: gate/base = input, else output
      let hasGate = false;
      let hasPassive = false;
      for (const d of displayedDevices) {
        for (const t of d.terminals) {
          if (t.netId !== netId) continue;
          if (d.kind === "mos" && t.name === "G") hasGate = true;
          else if ((d.kind === "bjt_npn" || d.kind === "bjt_pnp") && t.name === "B") hasGate = true;
          else if ((d.kind === "jfet_n" || d.kind === "jfet_p") && t.name === "G") hasGate = true;
          else hasPassive = true;
        }
      }
      const direction: "input" | "output" = hasGate && hasPassive ? "output" : hasGate ? "input" : "output";
      nets.push({ netId, name, direction });
    }
    return nets;
  }, [isManual, hierarchical, activeRegion, selectedDeviceNames, n2sData, spiceConfig]);

  // ── Interactive engine data (draggable canvas) ────────────────
  // Scope slot keeps layouts of different datasets (full / region /
  // assistant fragment) apart in the persisted store.
  const interactiveScope = useMemo(() => {
    if (isManual) return "tentative";
    if (selectedDeviceNames.length > 0) return `fragment:${hashFragmentScope(selectedDeviceNames)}`;
    if (showHierarchy && hierarchyBlocks) return "hierarchy";
    if (hierarchical && activeRegion) return `region:${activeRegion}`;
    return "full";
  }, [isManual, selectedDeviceNames, hierarchical, activeRegion, showHierarchy, hierarchyBlocks]);

  const canvasScopeKey = useMemo(
    () => `${interactiveScopeKey(dieId, moduleName, interactiveScope)}${collapseEquivalents ? ":equivalent" : ""}`,
    [dieId, moduleName, interactiveScope, collapseEquivalents],
  );
  const lockedMapForScope = useInteractiveSchematic((s) => s.layouts[canvasScopeKey]?.locked);
  const groupLockedKeys = useMemo(
    () => Object.entries(lockedMapForScope ?? {}).filter(([, locked]) => locked).map(([key]) => key),
    [lockedMapForScope],
  );
  const handleCanvasDeviceSelect = useCallback((names: string[]) => {
    setSelectedCanvasKeys(names);
    onDeviceSelect?.(names);
  }, [onDeviceSelect]);
  useEffect(() => {
    setSelectedCanvasKeys([]);
  }, [canvasScopeKey, regionScope]);
  useEffect(() => {
    if (selectedCanvasKeys.length === 0) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelectedCanvasKeys([]);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedCanvasKeys.length]);
  const selectedRegionPoint = useMemo(() => {
    if (!regionEnabled || selectedCanvasKeys.length === 0 || !regionPoints?.length) return null;
    const map = matchRegionPoints(regionPoints, regionScope, selectedCanvasKeys);
    for (const key of selectedCanvasKeys) {
      const point = map.get(key);
      if (point) return point;
    }
    return null;
  }, [regionEnabled, selectedCanvasKeys, regionPoints, regionScope]);

  const interactiveDevices = useMemo(() => {
    if (isManual) return effectiveN2s.devices;
    if (selectedDeviceNames.length > 0) {
      const selected = n2sData.devices.filter((device) => selectedDeviceNames.includes(device.instanceName ?? device.id));
      if (selected.length > 0) return selected;
    }
    if (hierarchical && activeRegion && n2sData.floorplanDevices) {
      const regionDevices = n2sData.floorplanDevices.get(activeRegion);
      if (regionDevices) return regionDevices;
      return [];
    }
    return n2sData.devices;
  }, [isManual, effectiveN2s, hierarchical, activeRegion, n2sData, selectedDeviceNames]);

  // I/O pin net ids:
  // - "All" view: show all die I/O pins when the toggle is on
  // - Subcircuit view: no die I/O pins (only block I/O pins via regionPins)
  const interactiveIoNetIds = useMemo(() => {
    if (selectedDeviceNames.length > 0) return undefined;
    // When a region is selected (subcircuit view), hide die IO pins —
    // block boundary pins (regionPins) already represent the same nets.
    if (activeRegion && !isManual) return undefined;
    return showIoPins ? effectiveN2s.ioNetIds : undefined;
  }, [showIoPins, selectedDeviceNames, activeRegion, isManual, effectiveN2s.ioNetIds]);

  // When hierarchy is shown (and no subcircuit is selected), the interactive
  // canvas lays out ONLY the top-level (unassigned) devices — region contents
  // collapse into block nodes (passed via `blocks`).  When a subcircuit is
  // selected, show all its devices flat (no block filtering).
  const interactiveDevicesWithHierarchy = useMemo(() => {
    if (selectedDeviceNames.length > 0) return interactiveDevices;
    if (!hierarchyBlocks) return interactiveDevices;
    return n2sData.devices.filter((d) =>
      !hierarchyBlocks.some((b) =>
        (n2sData.floorplanDevices?.get(b.regionId) ?? []).some(
          (rd) => (rd.instanceName ?? rd.id) === (d.instanceName ?? d.id),
        ),
      ),
    );
  }, [hierarchyBlocks, interactiveDevices, n2sData, selectedDeviceNames]);

  // ── Drilling into a hierarchy block ──────────────────────────
  // Double-click on a block (interactive hierarchy) opens that region's
  // schematic: select the region and leave the hierarchy overview, so the
  // interactive canvas shows the region's devices (per-region slot).
  const handleOpenBlock = useCallback((regionId: string) => {
    setInternalRegion(regionId);
    onSelectRegion?.(regionId);
  }, [onSelectRegion]);

  const handledFocus = useRef<typeof focusDevice>(undefined);
  useEffect(() => {
    if (!focusDevice || handledFocus.current === focusDevice) return;
    handledFocus.current = focusDevice;
    if (isManual || selectedDeviceNames.length) return;
    const matches = (d: AnalogDevice) => d.instanceName === focusDevice.name || d.id === focusDevice.name;
    if (interactiveDevicesWithHierarchy.some(matches)) return;
    for (const [region, devices] of n2sData.floorplanDevices ?? []) {
      if (regionIds.includes(region) && devices.some(matches)) {
        handleOpenBlock(region);
        return;
      }
    }
    if (n2sData.devices.some(matches)) handleOpenBlock("");
  }, [focusDevice, interactiveDevicesWithHierarchy, n2sData, selectedDeviceNames, isManual, regionIds, handleOpenBlock]);

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        overflow: "hidden",
      }}
    >
      {/* ── Toolbar: engine toggle + region buttons ────────────── */}
      <div
        style={{
          display: "flex",
          gap: 6,
          padding: "6px 10px",
          background: "var(--l1)",
          borderBottom: "1px solid var(--l2)",
          overflowX: "auto",
          overflowY: "hidden",
          flexShrink: 0,
          flexWrap: "nowrap",
          alignItems: "center",
        }}
      >
        <strong style={{ fontSize: 11, whiteSpace: "nowrap", marginRight: 4 }}>
          Schematic
        </strong>
        <span style={{ fontSize: 10, color: "var(--ink3)", whiteSpace: "nowrap" }}>
          {interactiveDevicesWithHierarchy.length} devices · {new Set(interactiveDevicesWithHierarchy.flatMap((d) => d.terminals.map((t) => t.netId)).filter((id) => id >= 0)).size} nets
        </span>
        <span style={{ width: 1, height: 18, background: "var(--l2)", flexShrink: 0, margin: "0 2px" }} />
        {/* ── Render mode toggle: Analog vs Functional (legacy static only) ── */}
        {!compact && showLegacyStatic && (
        <div
          className="row"
          style={{
            gap: 2,
            background: "var(--l2)",
            borderRadius: 4,
            padding: 2,
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            className={"btn sm" + (renderMode === "analog" ? " on" : "")}
            onClick={() => setRenderMode("analog")}
            style={{ fontSize: 10, fontWeight: 600 }}
            title="Transistor-level analog schematic"
          >
            Analog
          </button>
          <button
            type="button"
            className={"btn sm" + (renderMode === "functional" ? " on" : "")}
            onClick={() => {
              if (functionalAvail) setRenderMode("functional");
            }}
            style={{
              fontSize: 10,
              fontWeight: 600,
              opacity: functionalAvail ? 1 : 0.4,
              cursor: functionalAvail ? "pointer" : "default",
            }}
            title={functionalAvail ? "Functional block diagram (region-based)" : "No floorplan regions available"}
          >
            Functional
          </button>
        </div>
        )}

        {/* ── Engine toggle: Static vs Interactive (legacy static only) ── */}
        {!compact && showLegacyStatic && renderMode === "analog" && (
          <div
            className="row"
            style={{
              gap: 2,
              background: "var(--l2)",
              borderRadius: 4,
              padding: 2,
              flexShrink: 0,
            }}
          >
            <button
              type="button"
              className={"btn sm" + (engine === "static" ? " on" : "")}
              onClick={() => setEngine("static")}
              style={{ fontSize: 10, fontWeight: 600 }}
              title="Static netlist2svg rendering (ELK full layout)"
            >
              Static
            </button>
            <button
              type="button"
              className={"btn sm" + (engine === "interactive" ? " on" : "")}
              onClick={() => setEngine("interactive")}
              style={{ fontSize: 10, fontWeight: 600 }}
              title="Interactive canvas — drag devices, lock positions (persisted)"
            >
              Interactive
            </button>
          </div>
        )}

        {/* ── Hierarchy toggle: show/hide floorplan region blocks ──
            Only shown in "All" view — meaningless for individual subcircuits. */}
        {!compact && !isManual && regionIds.length > 0 && renderMode === "analog" && engine === "interactive" && !activeRegion && selectedDeviceNames.length === 0 && (
          <button
            type="button"
            className={"btn sm" + (showHierarchy ? " on" : "")}
            onClick={() => setShowHierarchy(!showHierarchy)}
            style={{ fontSize: 10, fontWeight: 600 }}
            title={showHierarchy
              ? "Hide hierarchy — expand floorplan regions back into devices"
              : "Show hierarchy — collapse floorplan regions into subcircuit blocks"}
          >
            {showHierarchy ? "Hide hierarchy" : "Show hierarchy"}
          </button>
        )}
        {compact && !isManual && regionIds.length > 0 && !selectedDeviceNames.length && (
          <div className="row" style={{ gap: 6, alignItems: "center" }}>
            {activeRegion ? <>
              <button type="button" className="btn sm" onClick={() => {
                setShowHierarchy(true);
                handleSelectRegion("");
              }}>Block overview</button>
              <span aria-hidden="true">›</span>
            </> : <span>Scope</span>}
            <select
              aria-label="Schematic scope"
              value={activeRegion ? `region:${activeRegion}` : showHierarchy ? "overview" : "flat"}
              onChange={(event) => {
                const value = event.target.value;
                if (value.startsWith("region:")) handleSelectRegion(value.slice(7));
                else {
                  setShowHierarchy(value === "overview");
                  handleSelectRegion("");
                }
              }}
            >
              <option value="overview">Block overview</option>
              <option value="flat">Flat schematic</option>
              {regionIds.map(id => <option key={id} value={`region:${id}`}>Block: {views.perRegion.get(id)!.name}</option>)}
            </select>
          </div>
        )}
        {onCollapseEquivalentsChange && (
          <label className="row" style={{ gap: 5, alignItems: "center", whiteSpace: "nowrap" }}
            title="Combine series/parallel R and C and compatible parallel transistors in the drawing">
            <input type="checkbox" checked={collapseEquivalents ?? false}
              onChange={event => onCollapseEquivalentsChange(event.target.checked)} />
            Collapse equivalents
          </label>
        )}
        {(compact || (renderMode === "analog" && engine === "interactive")) && (
          <label className="row" style={{ gap: 5, alignItems: "center", whiteSpace: "nowrap" }}
            title="Outline recognized analog structures, including current mirrors and differential pairs">
            <input type="checkbox" checked={showSemanticOverlay}
              onChange={event => setShowSemanticOverlay(event.target.checked)} />
            Semantic overlay
          </label>
        )}

        {/* Detailed layout settings live in one dialog, not over the drawing. */}
        <button
          type="button"
          className="btn sm"
          onClick={() => setSettingsOpen(true)}
          style={{ fontSize: 10, fontWeight: 600, flexShrink: 0 }}
          title="Schematic settings — engine, analog rails, spacing and behavior"
        >
          Layout settings
        </button>

        {/* Separator */}
        <span style={{ width: 1, height: 16, background: "var(--l2)", flexShrink: 0 }} />

        {/* Zoom controls + downloads — static netlist2svg only */}
        {!compact && showLegacyStatic && (
        <>
        {/* Zoom controls */}
        <span style={{ width: 1, height: 16, background: "var(--l2)", flexShrink: 0 }} />
        <button
          type="button"
          className="btn sm"
          onClick={() => n2sRef.current?.zoomIn()}
          style={{ fontSize: 10, fontWeight: 600 }}
          title="Zoom in"
        >
          +
        </button>
        <button
          type="button"
          className="btn sm"
          onClick={() => n2sRef.current?.zoomOut()}
          style={{ fontSize: 10, fontWeight: 600 }}
          title="Zoom out"
        >
          −
        </button>
        <button
          type="button"
          className="btn sm"
          onClick={() => n2sRef.current?.zoomReset()}
          style={{ fontSize: 10 }}
          title="Reset zoom to 1:1"
        >
          ⊖
        </button>

        {/* Separator */}
        <span style={{ width: 1, height: 16, background: "var(--l2)", flexShrink: 0 }} />

        {/* Download buttons */}
          <button
            type="button"
            className="btn sm"
            onClick={() => handleDownload("svg")}
            style={{ fontSize: 10 }}
            title="Download SVG (black on white, for documents)"
          >
            ↓ SVG
          </button>
          <button
            type="button"
            className="btn sm"
            onClick={() => handleDownload("png")}
            style={{ fontSize: 10 }}
            title="Download PNG (black on white, 2x resolution)"
          >
            ↓ PNG
          </button>
          <button
            type="button"
            className="btn sm"
            onClick={() => handleDownload("json")}
            style={{ fontSize: 10 }}
            title="Download Yosys JSON (netlist2svg input, for debugging)"
          >
            ↓ JSON
          </button>
        </>
        )}

        {/* Hierarchical region buttons (analog mode only) */}
        {!compact && !isManual && renderMode === "analog" && hierarchical && regionIds.length > 0 && (
          <>
            {/* "All" button (flat view) */}
            <button
              type="button"
              className={"btn sm" + (!activeRegion ? " on" : "")}
              onClick={() => handleSelectRegion("")}
              style={{ fontSize: 10, fontWeight: 600 }}
            >
              All
            </button>
            {regionIds.map((id) => {
              const reg = views.perRegion.get(id)!;
              const active = id === activeRegion;
              return (
                <button
                  key={id}
                  type="button"
                  className={"btn sm" + (active ? " on" : "")}
                  onClick={() => handleSelectRegion(id)}
                  style={{
                    fontSize: 10,
                    fontWeight: 600,
                    display: "flex",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  <span>{reg.name}</span>
                  <span style={{ fontSize: 9, opacity: 0.6 }}>
                    {reg.result.totalDevices} devices
                  </span>
                </button>
              );
            })}
          </>
        )}
      </div>

      {/* ── Schematic canvas ──────────────────────────────────── */}
      <div
        style={{
          flex: "1 1 auto",
          minHeight: 0,
          position: "relative",
        }}
      >
        {!compact && renderMode === "functional" ? (
          // ── Functional block diagram ─────────────────────────
          blockDiagramJson && functionalAvail ? (
            <Netlist2SvgView
              ref={n2sRef}
              netlistJson={blockDiagramJson}
              layoutStrategy={layoutStrategy}
              layoutDirection={layoutDirection}
              compactionLevel={compactionLevel}
            />
          ) : (
            <EmptyView message="No regions to show in block diagram" />
          )
        ) : (
          // ── Analog schematic ─────────────────────────────────
          (compact || engine === "interactive") ? (
            <InteractiveAnalogSchematic
              devices={interactiveDevicesWithHierarchy}
              namedNets={effectiveN2s.namedNets}
              ioNetIds={interactiveIoNetIds}
              sourcePorts={showIoPins ? manualData?.ports : undefined}
              scopeKey={canvasScopeKey}
              compactToolbar={compact}
              showSemanticOverlay={showSemanticOverlay}
              focusDevice={focusDevice}
              onDeviceSelect={handleCanvasDeviceSelect}
              collapseEquivalents={collapseEquivalents}
              protectedNetIds={effectiveN2s.ioNetIds}
              spiceMultipliers={isManual}
              vdd={spiceConfig?.vdd ?? "VDD"}
              gnd={spiceConfig?.gnd ?? "GND"}
              engine={layoutEngine}
              rails={rails}
              layoutStrategy={layoutStrategy}
              layoutDirection={layoutEngine === "elk" ? layoutDirection : "DOWN"}
              compactionLevel={compactionLevel}
              nodeNode={nodeNode}
              betweenLayers={betweenLayers}
              edgeEdge={edgeEdge}
              edgeNode={edgeNode}
              favorStraightEdges={favorStraightEdges}
              dragMode={dragMode}
              blocks={hierarchyBlocks}
              blockCells={hierarchyCells}
              onRnlExport={onRnlExport}
              onOpenBlock={handleOpenBlock}
              regionPins={regionPins}
              showMosBulk={showMosBulk}
              onShowMosBulkChange={setShowMosBulk}
              electricalHints={placementHints}
              overlayHints={overlayHints}
              showNodeVoltages={showNodeVoltages}
              verticalPlacement={layoutRequest.verticalPlacement}
              layoutShape={layoutRequest.layoutShape}
              separateIndependentGroups={separateIndependentGroups}
              experimentalV4={experimentalV4}
              pendingLayoutNotice={pendingArrange ? t("operatingPoint:groups.pendingArrange") : null}
              onPendingArrangeChange={setPendingArrange}
              showOperatingRegions={showOperatingRegions}
              colorByOperatingRegion={colorByOperatingRegion}
              operatingRegionPoints={regionPoints}
              operatingRegionScope={regionScope}
              operatingRegionStrings={regionStrings}
              operatingRegionNotice={regionNoticeText}
              includeOperatingRegionsInExport={false}
              onDiagnostics={setLayoutDiagnostics}
            />
          ) : currentN2sJson ? (
            <Netlist2SvgView ref={n2sRef} netlistJson={currentN2sJson} layoutStrategy={layoutStrategy} layoutDirection={layoutDirection} compactionLevel={compactionLevel} />
          ) : (
            <EmptyView hasRegions={regionIds.length > 0} />
          )
        )}
        {regionEnabled && regionNotice && (
          <div
            role="status"
            data-testid="region-notice-bar"
            data-region-notice-kind={regionNotice.kind}
            style={{
              position: "absolute", top: 40, right: 8, zIndex: 4,
              maxWidth: "min(320px, 50%)", padding: "5px 8px", borderRadius: 5,
              background: "var(--card)", border: "1px solid var(--l2)",
              color: "var(--ink2)", fontSize: 10, lineHeight: 1.4,
              boxShadow: "0 2px 8px rgba(0,0,0,0.25)",
              pointerEvents: regionNotice.action ? "auto" : "none",
              display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap",
            }}
          >
            <span style={{ flex: "1 1 140px" }}>{regionNoticeText}</span>
            {regionNotice.action && (
              <button
                type="button"
                className="btn"
                data-testid="region-notice-action"
                style={{ fontSize: 10 }}
                disabled={!regionNotice.actionEnabled}
                onClick={runRegionAction}
              >
                {t(regionNotice.actionKey ?? "")}
              </button>
            )}
          </div>
        )}
        {regionEnabled && selectedRegionPoint && (
          <div
            data-testid="selected-device-region-panel"
            style={{
              position: "absolute", right: 8, bottom: 36, zIndex: 6,
              width: "min(340px, calc(100% - 16px))", pointerEvents: "auto",
            }}
          >
            <div
              style={{
                display: "flex", alignItems: "center", justifyContent: "space-between",
                gap: 8, padding: "2px 6px 2px 8px", background: "var(--card)",
                border: "1px solid var(--l2)", borderBottom: "none",
                borderRadius: "6px 6px 0 0", fontSize: 10, color: "var(--ink3)",
              }}
            >
              <span>{t("operatingPoint:region.selectedDevice")}</span>
              <button
                type="button"
                aria-label={t("operatingPoint:region.close")}
                data-testid="selected-device-region-close"
                onClick={() => setSelectedCanvasKeys([])}
                style={{
                  background: "transparent", border: "none", color: "var(--ink3)",
                  cursor: "pointer", fontSize: 13, lineHeight: 1, padding: "0 2px",
                }}
              >
                ×
              </button>
            </div>
            <OperatingRegionCard
              point={selectedRegionPoint}
              strings={regionStrings}
              namedNets={effectiveN2s.namedNets}
              theme={canvasTheme}
            />
          </div>
        )}
        <LayoutDiagnosticsPanel
          diagnostics={layoutDiagnostics}
          running={useOperatingPoint && operatingPoint.resolution.running}
          simulationMs={operatingPoint.resolution.snapshot?.diagnostics.durationMs}
          groupLockedKeys={groupLockedKeys}
        />
      </div>

      {/* Render settings modal */}
      <NetlistSettingsPanel
        open={settingsOpen}
        compact={compact}
        onClose={() => setSettingsOpen(false)}
        layoutShape={layoutShape}
        setLayoutShape={setLayoutShape}
        separateIndependentGroups={separateIndependentGroups}
        setSeparateIndependentGroups={setSeparateIndependentGroups}
        experimentalV4={experimentalV4}
        setExperimentalV4={setExperimentalV4}
        groupingPending={pendingArrange}
        maxDeviceRows={maxDeviceRows}
        setMaxDeviceRows={setMaxDeviceRows}
        rowLimitMode={rowLimitMode}
        setRowLimitMode={setRowLimitMode}
        operatingPoint={{
          enabled: useOperatingPoint,
          setEnabled: setUseOperatingPoint,
          voltageInfluence,
          setVoltageInfluence,
          showNodeVoltages,
          setShowNodeVoltages,
          showOperatingRegions,
          setShowOperatingRegions,
          colorByOperatingRegion,
          setColorByOperatingRegion,
          resolution: operatingPoint.resolution,
          scopeLabel: operatingPointScopeLabel,
          runError: operatingPoint.runError,
          onRunOp: () => { void operatingPoint.runOp(); },
          onCancelRun: operatingPoint.cancelRun,
          onConfigure: handleConfigureOperatingPoint,
        }}
        layoutStrategy={layoutStrategy}
        setLayoutStrategy={setLayoutStrategy}
        layoutDirection={layoutDirection}
        setLayoutDirection={setLayoutDirection}
        compactionLevel={compactionLevel}
        setCompactionLevel={setCompactionLevel}
        layoutEngine={layoutEngine}
        setLayoutEngine={setLayoutEngine}
        rails={rails}
        setRails={setRails}
        nodeNode={nodeNode}
        setNodeNode={setNodeNode}
        betweenLayers={betweenLayers}
        setBetweenLayers={setBetweenLayers}
        edgeEdge={edgeEdge}
        setEdgeEdge={setEdgeEdge}
        edgeNode={edgeNode}
        setEdgeNode={setEdgeNode}
        favorStraightEdges={favorStraightEdges}
        setFavorStraightEdges={setFavorStraightEdges}
        showIoPins={showIoPins}
        setShowIoPins={setShowIoPins}
        showMosBulk={showMosBulk}
        setShowMosBulk={setShowMosBulk}
        showHierarchy={showHierarchy}
        setShowHierarchy={setShowHierarchy}
        showLegacyStatic={showLegacyStatic}
        setShowLegacyStatic={setShowLegacyStatic}
        dragMode={dragMode}
        setDragMode={setDragMode}
      />
    </div>
  );
}

// ── Empty view ──────────────────────────────────────────────────

// ── Utility ────────────────────────────────────────────────────

/** Stable short hash of an assistant fragment's device list — used as
 *  the interactive scope slot key so each fragment persists its own
 *  layout. djb2, deterministic across sessions. */
function hashFragmentScope(names: string[]): string {
  const s = [...names].sort().join("|");
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function EmptyView({ hasRegions, message }: { hasRegions?: boolean; message?: string }) {
  const text = message ?? (hasRegions ? "Select a region" : "No analog devices found");
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        height: "100%",
        color: "var(--ink3)",
        fontStyle: "italic",
        fontSize: 12,
      }}
    >
      {text}
    </div>
  );
}

// ── Helpers (duplicated from spiceTSFormat.ts to avoid import cycle) ──

import type { AnalogDevice } from "shared";

function deviceInRegion(
  d: AnalogDevice,
  region: FloorplanRegion,
): boolean {
  const bb = d.bbox;
  if (!bb) return false;
  const cx = bb.x + bb.width / 2;
  const cy = bb.y + bb.height / 2;

  const pts = region.geometry;
  if (pts.length < 2) return false;

  if (region.kind === "rect" && pts.length >= 2) {
    const minX = Math.min(pts[0].x, pts[1].x);
    const maxX = Math.max(pts[0].x, pts[1].x);
    const minY = Math.min(pts[0].y, pts[1].y);
    const maxY = Math.max(pts[0].y, pts[1].y);
    return cx >= minX && cx <= maxX && cy >= minY && cy <= maxY;
  }

  if (pts.length >= 3) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i].x, yi = pts[i].y;
      const xj = pts[j].x, yj = pts[j].y;
      if ((yi > cy) !== (yj > cy) &&
          cx < ((xj - xi) * (cy - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside;
  }

  return false;
}
