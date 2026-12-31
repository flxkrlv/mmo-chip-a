/**
 * InteractiveAnalogSchematic.tsx — adapter between mmo-chip-a's data model and
 * the shared `@netlistdraw/react` canvas.
 *
 * The canvas, toolbar, editing, routing and exports all come from NetlistDraw,
 * so both applications run one rendering algorithm. This file only translates
 * mmo-chip-a's props (raw devices, floorplan blocks, hierarchy cells) into the
 * neutral `CircuitModel`/`SchematicScene` the canvas consumes, and wires the
 * app's preferences and persistence store into it.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  InteractiveAnalogSchematic as SharedInteractiveSchematic,
  type OperatingRegionStrings,
} from "@netlistdraw/react";
import {
  buildScene,
  circuitFromDevices,
  deviceKey,
  layoutCircuit,
  type AnalogDevice,
  type CellScene,
  type CircuitPort,
  type CompactionLevel,
  type DeviceOperatingPoint,
  type HierarchyBlock,
  type HierarchyCellInput,
  type ElectricalLayoutHints,
  type LayoutDiagnostics,
  type LayoutDirection,
  type LayoutShape,
  type LayoutStrategy,
  type SchematicScene,
  type VerticalPlacementOptions,
} from "netlistdraw";
import { usePreferences } from "../../state/preferences";
import { useWorkspaceTheme } from "../../lib/workspaceTheme";
import {
  analogContextKey,
  evaluateAnalogLayout,
  resolveLockedPositions,
} from "./analogLayoutGuard";
import { useInteractiveSchematic } from "../../state/interactiveSchematic";
import { collapseEquivalentDevices, type EquivalentConnection } from "../../lib/schematic/equivalentDevices";

interface Props {
  devices: AnalogDevice[];
  namedNets: Map<number, string>;
  ioNetIds?: Set<number>;
  /** Preserve the parsed interface for loaded or manually edited netlists. */
  sourcePorts?: CircuitPort[];
  /** Scope slot key for position persistence (see scopeKey()). */
  scopeKey: string;
  vdd?: string;
  gnd?: string;
  /** Layout engine: semantic recognition (auto), semantic only, or plain ELK. */
  engine?: "auto" | "semantic" | "elk";
  /** Power rail wiring: shared trunks, one tree per supply, or local groups. */
  rails?: "auto" | "continuous" | "distributed";
  /** ELK placement strategy — same selector as the static view. */
  layoutStrategy?: LayoutStrategy;
  /** Layout flow direction — same selector as the static view. */
  layoutDirection?: LayoutDirection;
  /** Post-compaction level 0-4 — same selector as the static view. */
  compactionLevel?: CompactionLevel;
  /** Fine-tuning (Netlist Settings) — undefined keeps layouts stable. */
  nodeNode?: number;
  betweenLayers?: number;
  edgeEdge?: number;
  edgeNode?: number;
  favorStraightEdges?: boolean;
  /** Drag re-route mode: "surgical" re-routes only edges touching the moved
   *  device; "full" re-routes the whole net. */
  dragMode?: "surgical" | "full";
  compactToolbar?: boolean;
  showSemanticOverlay?: boolean;
  focusDevice?: { name: string };
  onDeviceSelect?: (names: string[]) => void;
  collapseEquivalents?: boolean;
  protectedNetIds?: ReadonlySet<number>;
  spiceMultipliers?: boolean;
  /** Hierarchy blocks (floorplan regions as subcircuit rectangles). */
  blocks?: HierarchyBlock[];
  /** Child Cells the hierarchy blocks stand for, for the export. */
  blockCells?: HierarchyCellInput[];
  /** Double-click on a hierarchy block — drill into that region's schematic. */
  onOpenBlock?: (regionId: string) => void;
  /** Boundary pins for the currently-open region (shown as labeled pins at edges). */
  regionPins?: Array<{ netId: number; name: string; direction?: "input" | "output" }>;
  /** Hand the built analog-canvas project to the RNL tab. */
  onRnlExport?: (project: unknown, projectName: string) => void | Promise<void>;
  /** Show the B pin when it is tied to an unambiguous standard rail. */
  showMosBulk?: boolean;
  onShowMosBulkChange?: (show: boolean) => void;
  /** Precomputed DC operating-point hints for placement (optional). */
  electricalHints?: ElectricalLayoutHints;
  /** Precomputed hints for the independent DC voltage overlay. */
  overlayHints?: ElectricalLayoutHints;
  /** Show the DC voltage overlay when hints are available. */
  showNodeVoltages?: boolean;
  /** Placement-stage vertical row budget (independent of operating point). */
  verticalPlacement?: VerticalPlacementOptions;
  /** Supply-oriented placement shape (v2). Omitted keeps legacy placement. */
  layoutShape?: LayoutShape;
  /** Independent-group separation (v4 experiment); applies on next explicit Arrange. */
  separateIndependentGroups?: boolean;
  /** Experimental Analog v4 candidate; applies on next explicit Arrange. */
  experimentalV4?: boolean;
  /** Notice shown while grouping/v4 flags await the next explicit Arrange. */
  pendingLayoutNotice?: string | null;
  /** Reports whether changed grouping/v4 flags await the next explicit Arrange. */
  onPendingArrangeChange?: (pending: boolean) => void;
  /** Show numeric operating-region badges on MOS/BJT symbols (independent, default off). */
  showOperatingRegions?: boolean;
  /** Tint MOS/BJT symbols by operating region (independent, default off). */
  colorByOperatingRegion?: boolean;
  /** Fresh operating-region points for the current scope. */
  operatingRegionPoints?: readonly DeviceOperatingPoint[];
  /** Exact scope string stored on the region points. */
  operatingRegionScope?: string;
  /** Localized card/legend strings. */
  operatingRegionStrings?: Partial<OperatingRegionStrings>;
  /** Localized reason/notice shown in the region legend when no fresh points apply. */
  operatingRegionNotice?: string | null;
  /** Explicit opt-in to include operating-region overlays in SVG/PNG export. */
  includeOperatingRegionsInExport?: boolean;
  /** Receives the real layout diagnostics from the canvas. */
  onDiagnostics?: (diagnostics: LayoutDiagnostics | null) => void;
}

/** Pad annotations identify external nets without declaring a direction. */
function portsFrom(
  netIds: Set<number> | undefined,
  namedNets: Map<number, string>,
): CircuitPort[] {
  if (!netIds) return [];
  const ports: CircuitPort[] = [];
  for (const netId of netIds) {
    ports.push({ netId, name: namedNets.get(netId) ?? `net${netId}` });
  }
  return ports;
}

function ConnectionDetails({ connection, nets }: { connection: EquivalentConnection; nets: Map<number, string> }) {
  if ("device" in connection) {
    const { device } = connection;
    const pins = device.terminals.map(pin => `${pin.name}: ${nets.get(pin.netId) ?? `net${pin.netId}`}`).join(" · ");
    return <span><strong>{deviceKey(device)}</strong> — {pins}</span>;
  }
  return <>
    {connection.operation === "parallel" ? "Parallel" : "Series"}
    <ul style={{ margin: "2px 0", paddingLeft: 18 }}>
      {connection.parts.map((part, i) => <li key={i}><ConnectionDetails connection={part} nets={nets} /></li>)}
    </ul>
  </>;
}

export function InteractiveAnalogSchematic({
  devices,
  namedNets,
  ioNetIds,
  sourcePorts,
  scopeKey,
  vdd = "VDD",
  gnd = "GND",
  engine = "auto",
  rails = "auto",
  layoutStrategy,
  layoutDirection,
  compactionLevel,
  nodeNode,
  betweenLayers,
  edgeEdge,
  edgeNode,
  favorStraightEdges,
  dragMode,
  compactToolbar,
  showSemanticOverlay,
  focusDevice,
  onDeviceSelect,
  collapseEquivalents = false,
  protectedNetIds,
  spiceMultipliers,
  blocks,
  blockCells,
  onOpenBlock,
  regionPins,
  onRnlExport,
  showMosBulk = false,
  onShowMosBulkChange,
  electricalHints,
  overlayHints,
  showNodeVoltages = false,
  verticalPlacement,
  layoutShape,
  separateIndependentGroups = false,
  experimentalV4 = false,
  pendingLayoutNotice,
  onPendingArrangeChange,
  showOperatingRegions = false,
  colorByOperatingRegion = false,
  operatingRegionPoints,
  operatingRegionScope,
  operatingRegionStrings,
  operatingRegionNotice,
  includeOperatingRegionsInExport = false,
  onDiagnostics,
}: Props) {
  const reportDiagnostics = useCallback(
    (diagnostics: LayoutDiagnostics | null) => onDiagnostics?.(diagnostics),
    [onDiagnostics],
  );
  const capDensity = usePreferences((s) => s.capDensity);
  const sheetR = usePreferences((s) => s.sheetR);
  const themeMode = useWorkspaceTheme().mode;

  const ports = useMemo(() => regionPins?.map(({ netId, name }) => ({ netId, name }))
    ?? sourcePorts ?? portsFrom(ioNetIds, namedNets),
    [regionPins, sourcePorts, ioNetIds, namedNets]);
  const visiblePortIds = useMemo(() => new Set(ports.map(port => port.netId)), [ports]);
  const sceneEngine = engine === "auto" && regionPins ? "semantic" : engine;
  const layoutScope = collapseEquivalents ? `${scopeKey}:equivalent` : scopeKey;
  const reduced = useMemo(() => collapseEquivalents ? collapseEquivalentDevices(devices, {
    namedNets, vdd, gnd, capDensity, sheetR, spiceMultipliers,
    protectedNets: [
      ...(protectedNetIds ?? []),
      ...ports.map(port => port.netId),
      ...(blocks ?? []).flatMap(block => block.nets.map(net => net.netId)),
    ],
  }) : undefined, [collapseEquivalents, devices, namedNets, vdd, gnd, capDensity, sheetR, spiceMultipliers, protectedNetIds, ports, blocks]);
  const visibleDevices = reduced?.devices ?? devices;
  const visiblePoints = useMemo(() => reduced
    ? operatingRegionPoints?.filter(p => !reduced.equivalents.has(p.deviceKey))
    : operatingRegionPoints, [reduced, operatingRegionPoints]);
  const focusedSymbol = useMemo(() => {
    if (!focusDevice || !reduced) return focusDevice;
    for (const [name, equivalent] of reduced.equivalents) {
      if (equivalent.members.some(device => deviceKey(device) === focusDevice.name || device.id === focusDevice.name)) {
        return { name };
      }
    }
    return focusDevice;
  }, [focusDevice, reduced]);
  const notifyDeviceSelect = useCallback((device: AnalogDevice) => {
    const key = deviceKey(device);
    const equivalent = reduced?.equivalents.get(key);
    onDeviceSelect?.(equivalent ? equivalent.members.map(deviceKey) : [key]);
  }, [onDeviceSelect, reduced]);
  const [hoveredKey, setHoveredKey] = useState<string>();
  const hovered = hoveredKey ? reduced?.equivalents.get(hoveredKey) : undefined;

  const contextKey = useMemo(() => analogContextKey({
    scopeKey: layoutScope,
    devices: visibleDevices,
    namedNets,
    ports,
    blocks,
    vdd,
    gnd,
  }), [layoutScope, visibleDevices, namedNets, ports, blocks, vdd, gnd]);

  const [scene, setScene] = useState<SchematicScene | null>(null);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const [layoutNotice, setLayoutNotice] = useState<string | null>(null);
  const [layoutPreview, setLayoutPreview] = useState(false);
  const requestedGroups = separateIndependentGroups === true;
  const requestedV4 = experimentalV4 === true;
  // Latching: toggling prefs alone never triggers a layout. The values below
  // change only on context switch or an explicit Arrange request.
  const [appliedGroups, setAppliedGroups] = useState(requestedGroups);
  const [appliedV4, setAppliedV4] = useState(requestedV4);
  const [arrangeToken, setArrangeToken] = useState(0);
  const arrangeSeqRef = useRef(0);
  const pendingArrangeRef = useRef<number | null>(null);
  const lastArrangeTokenRef = useRef(0);
  const drawings = useRef(new WeakMap<SchematicScene, SchematicScene>());
  // Bumped when the inputs change so a stale async build cannot win.
  const buildSeq = useRef(0);
  /** Last accepted scene and its context; never replaced by a Strict rejection. */
  const validSceneRef = useRef<{ contextKey: string; scene: SchematicScene } | null>(null);
  const activeContextKeyRef = useRef(contextKey);
  activeContextKeyRef.current = contextKey;
  const [prevContextKey, setPrevContextKey] = useState(contextKey);
  if (prevContextKey !== contextKey) {
    // A project/block/input (DUT) switch must never show the old DUT.
    setPrevContextKey(contextKey);
    setScene(null);
    setLayoutError(null);
    setLayoutNotice(null);
    setLayoutPreview(false);
    setAppliedGroups(requestedGroups);
    setAppliedV4(requestedV4);
    arrangeSeqRef.current = 0;
    pendingArrangeRef.current = null;
    lastArrangeTokenRef.current = 0;
    setArrangeToken(0);
  }

  // Pending grouping/v4 flags wait for the next explicit Arrange.
  useEffect(() => {
    onPendingArrangeChange?.(requestedGroups !== appliedGroups || requestedV4 !== appliedV4);
  }, [requestedGroups, requestedV4, appliedGroups, appliedV4, onPendingArrangeChange]);

  const handleArrangeRequest = useCallback(() => {
    const token = ++arrangeSeqRef.current;
    pendingArrangeRef.current = token;
    setAppliedGroups(requestedGroups);
    setAppliedV4(requestedV4);
    setArrangeToken(token);
    return true;
  }, [requestedGroups, requestedV4]);

  useEffect(() => {
    const seq = ++buildSeq.current;
    const requestContextKey = contextKey;
    // Only the effect run caused by the Arrange click itself counts as an
    // explicit arrange. A later effect triggered by another input while that
    // request is in flight must not clear manual positions.
    const explicitArrange = arrangeToken !== 0
      && pendingArrangeRef.current === arrangeToken
      && lastArrangeTokenRef.current !== arrangeToken;
    if (explicitArrange) lastArrangeTokenRef.current = arrangeToken;
    const consumeArrange = () => {
      if (explicitArrange && pendingArrangeRef.current === arrangeToken) {
        pendingArrangeRef.current = null;
      }
    };
    setLayoutError(null);
    const circuit = circuitFromDevices({
      moduleName: scopeKey,
      devices: visibleDevices,
      namedNets,
      ports,
      blocks,
      vdd,
      gnd,
    });
    void (async () => {
      // Locked devices keep their explicit scene coordinates so v3 honors
      // them and verifies Strict row counts against actual locked rows.
      // A lock is never dropped: missing stored coordinates fall back to the
      // last valid scene of the same context, then to the accepted result.
      const scopeState = useInteractiveSchematic.getState().layouts[layoutScope];
      const fallbackPositions = validSceneRef.current?.contextKey === requestContextKey
        ? validSceneRef.current.scene.layout.positions
        : undefined;
      const locked = layoutShape
        ? resolveLockedPositions({
            visibleKeys: visibleDevices.map(deviceKey),
            locked: scopeState?.locked,
            positions: scopeState?.positions,
            fallbackPositions,
          })
        : { lockedKeys: [], lockedPositions: undefined, missingCoords: [], fallbackCoords: {} };
      const layout = await layoutCircuit(circuit, {
        engine: sceneEngine,
        rails,
        hideStandardMosBulk: !showMosBulk,
        strategy: layoutStrategy,
        direction: layoutDirection,
        compaction: compactionLevel,
        nodeNode,
        betweenLayers,
        edgeEdge,
        edgeNode,
        favorStraightEdges,
        vdd,
        gnd,
        electricalHints,
        verticalPlacement,
        layoutShape,
        separateIndependentGroups: appliedGroups,
        experimentalV4: appliedV4,
        ...(locked.lockedPositions ? { lockedPositions: locked.lockedPositions } : {}),
      });
      if (buildSeq.current !== seq) return;
      const build = () => buildScene(circuit, layout, {
        title: scopeKey,
        hideStandardMosBulk: !showMosBulk,
        values: { capDensity, sheetR },
      });
      const outcome = evaluateAnalogLayout<SchematicScene>({
        store: useInteractiveSchematic,
        scopeKey: layoutScope,
        contextKey: requestContextKey,
        request: { seq, contextKey: requestContextKey },
        current: { seq: buildSeq.current, contextKey: activeContextKeyRef.current },
        validScene: validSceneRef.current,
        layout,
        lockedKeys: locked.lockedKeys,
        buildScene: build,
      });
      if (outcome.status === "stale") return;
      if (outcome.status === "keep-last-valid") {
        // Failure: keep the last accepted scene, coordinates, wires and locks.
        consumeArrange();
        if (outcome.nextScene) setScene(outcome.nextScene);
        setLayoutPreview(false);
        setLayoutNotice(outcome.notice);
        reportDiagnostics(outcome.diagnostics);
        return;
      }
      if (outcome.status === "preview") {
        // No prior valid scene for this context: explicitly marked preview,
        // never persisted as an accepted layout.
        consumeArrange();
        setScene(outcome.nextScene);
        setLayoutPreview(true);
        setLayoutNotice(outcome.notice);
        reportDiagnostics(outcome.diagnostics);
        return;
      }
      if (!outcome.nextScene) return;
      consumeArrange();
      if (explicitArrange) {
        // Explicit Arrange applies the new automatic layout over prior manual
        // positions; locks are preserved. Strict failures never reach here.
        useInteractiveSchematic.getState().clearUnlockedPositions(layoutScope);
      }
      validSceneRef.current = { contextKey: requestContextKey, scene: outcome.nextScene };
      setScene(outcome.nextScene);
      setLayoutPreview(false);
      setLayoutNotice(null);
      reportDiagnostics(outcome.diagnostics);
    })().catch((error: unknown) => {
      if (buildSeq.current !== seq) return;
      setLayoutError(error instanceof Error ? error.message : String(error));
    });
    return () => { buildSeq.current++; };
  }, [
    scopeKey, layoutScope, contextKey, visibleDevices, namedNets, ports, blocks, vdd, gnd, sceneEngine, rails,
    layoutStrategy, layoutDirection, compactionLevel, nodeNode, betweenLayers,
    edgeEdge, edgeNode, favorStraightEdges, capDensity, sheetR,
    showMosBulk, electricalHints, verticalPlacement, layoutShape, reportDiagnostics,
    appliedGroups, appliedV4, arrangeToken,
  ]);

  /**
   * Build the child-cell documents on demand, when the user exports. Each
   * region gets its own layout and reuses the region canvas's saved positions
   * and orientations when the user has arranged it.
   */
  const buildCells = useCallback(async (): Promise<CellScene[]> => {
    if (!blockCells || blockCells.length === 0) return [];
    const layouts = useInteractiveSchematic.getState().layouts;
    const cells: CellScene[] = [];
    for (const cell of blockCells) {
      const cellPorts: CircuitPort[] = cell.pins.map((pin) => ({
        netId: pin.netId,
        name: pin.name,
      }));
      const childCircuit = circuitFromDevices({
        moduleName: cell.name,
        devices: collapseEquivalents ? collapseEquivalentDevices(cell.devices, {
          namedNets, protectedNets: cellPorts.map(port => port.netId), vdd, gnd, capDensity, sheetR,
        }).devices : cell.devices,
        namedNets,
        ports: cellPorts,
        vdd,
        gnd,
      });
      const childLayout = await layoutCircuit(childCircuit, {
        engine: engine === "auto" ? "semantic" : engine,
        rails, vdd, gnd, strategy: layoutStrategy, direction: layoutDirection,
        compaction: compactionLevel, nodeNode, betweenLayers, edgeEdge, edgeNode, favorStraightEdges,
        hideStandardMosBulk: !showMosBulk,
        electricalHints,
        verticalPlacement,
        layoutShape,
        separateIndependentGroups: appliedGroups,
        experimentalV4: appliedV4,
      });
      const saved = layouts[collapseEquivalents ? `${cell.layoutScopeKey}:equivalent` : cell.layoutScopeKey];
      cells.push({
        id: cell.id,
        name: cell.name,
        netlistName: cell.name,
        scene: buildScene(childCircuit, childLayout, {
          title: cell.name,
          hideStandardMosBulk: !showMosBulk,
          values: { capDensity, sheetR },
          positions: saved?.positions,
          orientations: saved?.orientation,
          // Remembered routes belong to the auto positions; when the user
          // arranged the region, drop them and let the converter link nets.
          ...(saved && Object.keys(saved.positions).length > 0 ? { wires: new Map() } : {}),
        }),
      });
    }
    return cells;
  }, [blockCells, namedNets, vdd, gnd, capDensity, sheetR, collapseEquivalents, engine, rails, layoutStrategy,
    layoutDirection, compactionLevel, nodeNode, betweenLayers, edgeEdge, edgeNode, favorStraightEdges,
    showMosBulk, electricalHints, verticalPlacement, layoutShape, appliedGroups, appliedV4]);

  if (layoutError) {
    return (
      <div
        role="alert"
        style={{
          display: "flex", flexDirection: "column", gap: 6,
          alignItems: "center", justifyContent: "center", height: "100%",
          padding: 16, color: "var(--err)", fontSize: 12, textAlign: "center",
          background: "var(--canvas-bg)",
        }}
      >
        <strong>Schematic layout failed</strong>
        <span>{layoutError}</span>
      </div>
    );
  }
  if (!scene) {
    return (
      <div
        style={{
          display: "flex", alignItems: "center", justifyContent: "center",
          height: "100%", color: "var(--ink3)", fontSize: 12, background: "var(--canvas-bg)",
        }}
      >
        laying out…
      </div>
    );
  }

  return (
    <div style={{ height: "100%", position: "relative" }}
      data-layout-preview={layoutPreview ? "true" : undefined}
      onPointerOver={event => {
        if (!reduced || !(event.target instanceof Element)) return;
        const key = event.target.closest("[data-device-id]")?.getAttribute("data-device-id") ?? undefined;
        setHoveredKey(key && reduced.equivalents.has(key) ? key : undefined);
      }}
      onPointerLeave={() => setHoveredKey(undefined)}>
    <SharedInteractiveSchematic
      key={layoutScope}
      scene={scene}
      useSceneLayout
      compactToolbar={compactToolbar}
      showSemanticOverlay={showSemanticOverlay}
      focusDevice={focusedSymbol}
      onDeviceSelect={notifyDeviceSelect}
      onArrangeRequest={handleArrangeRequest}
      drawings={drawings.current}
      devices={scene.devices}
      namedNets={scene.circuit.namedNets}
      ioNetIds={visiblePortIds}
      scopeKey={layoutScope}
      vdd={vdd}
      gnd={gnd}
      theme={themeMode}
      engine={engine}
      rails={rails}
      layoutStrategy={layoutStrategy}
      layoutDirection={layoutDirection}
      compactionLevel={compactionLevel}
      nodeNode={nodeNode}
      betweenLayers={betweenLayers}
      edgeEdge={edgeEdge}
      edgeNode={edgeNode}
      favorStraightEdges={favorStraightEdges}
      dragMode={dragMode}
      blocks={blocks}
      buildCells={blockCells && blockCells.length > 0 ? buildCells : undefined}
      onOpenBlock={onOpenBlock}
      onRnlExport={onRnlExport}
      showMosBulk={showMosBulk}
      onShowMosBulkChange={onShowMosBulkChange}
      electricalHints={electricalHints}
      overlayHints={overlayHints}
      showNodeVoltages={showNodeVoltages}
      verticalPlacement={verticalPlacement}
      layoutShape={layoutShape}
      layoutNotice={layoutNotice ?? pendingLayoutNotice ?? null}
      separateIndependentGroups={appliedGroups}
      experimentalV4={appliedV4}
      showOperatingRegions={showOperatingRegions}
      colorByOperatingRegion={colorByOperatingRegion}
      operatingRegionPoints={visiblePoints}
      operatingRegionScope={operatingRegionScope}
      operatingRegionStrings={operatingRegionStrings}
      operatingRegionNotice={operatingRegionNotice}
      includeOperatingRegionsInExport={includeOperatingRegionsInExport === true}
      store={useInteractiveSchematic}
      capDensity={capDensity}
      sheetR={sheetR}
    />
    {hovered && <div role="tooltip" style={{
      position: "absolute", bottom: 30, right: 12, zIndex: 5, maxWidth: "min(400px, 85%)",
      maxHeight: "66%", overflow: "hidden", pointerEvents: "none", overflowWrap: "anywhere",
      padding: "8px 12px", borderRadius: 6, background: "var(--card)", border: "1px solid var(--l2)",
    }}>
      <strong>{deviceKey(hovered.device)} · {hovered.value}</strong>
      <div><ConnectionDetails connection={hovered.connection} nets={namedNets} /></div>
    </div>}
    </div>
  );
}
