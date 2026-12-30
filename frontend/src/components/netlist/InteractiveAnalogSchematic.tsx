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

  const [scene, setScene] = useState<SchematicScene | null>(null);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const drawings = useRef(new WeakMap<SchematicScene, SchematicScene>());
  // Bumped when the inputs change so a stale async build cannot win.
  const buildSeq = useRef(0);

  useEffect(() => {
    const seq = ++buildSeq.current;
    setScene(null);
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
      // Locked devices keep their explicit scene coordinates so v2 can honor
      // them and verify Strict row counts against actual locked rows.
      let lockedPositions: Record<string, { x: number; y: number }> | undefined;
      if (layoutShape) {
        const scopeState = useInteractiveSchematic.getState().layouts[layoutScope];
        if (scopeState) {
          const visibleKeys = new Set(visibleDevices.map(deviceKey));
          const entries = Object.entries(scopeState.locked)
            .filter(([key, locked]) => locked && visibleKeys.has(key))
            .map(([key]) => [key, scopeState.positions[key]] as const)
            .filter(([, pos]) => pos && Number.isFinite(pos.x) && Number.isFinite(pos.y));
          if (entries.length > 0) {
            lockedPositions = Object.fromEntries(
              entries.map(([key, pos]) => [key, { x: pos.x, y: pos.y }]),
            );
          }
        }
      }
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
        ...(lockedPositions ? { lockedPositions } : {}),
      });
      if (buildSeq.current !== seq) return;
      setScene(buildScene(circuit, layout, {
        title: scopeKey,
        hideStandardMosBulk: !showMosBulk,
        values: { capDensity, sheetR },
      }));
    })().catch((error: unknown) => {
      if (buildSeq.current !== seq) return;
      setLayoutError(error instanceof Error ? error.message : String(error));
    });
    return () => { buildSeq.current++; };
  }, [
    scopeKey, visibleDevices, namedNets, ports, blocks, vdd, gnd, sceneEngine, rails,
    layoutStrategy, layoutDirection, compactionLevel, nodeNode, betweenLayers,
    edgeEdge, edgeNode, favorStraightEdges, capDensity, sheetR,
    showMosBulk, electricalHints, verticalPlacement, layoutShape,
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
    showMosBulk, electricalHints, verticalPlacement, layoutShape]);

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
      onDeviceSelect={onDeviceSelect ? notifyDeviceSelect : undefined}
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
      onDiagnostics={reportDiagnostics}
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
