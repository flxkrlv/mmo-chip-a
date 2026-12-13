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
  layoutCircuit,
  type AnalogDevice,
  type CellScene,
  type CircuitPort,
  type CompactionLevel,
  type HierarchyBlock,
  type HierarchyCellInput,
  type LayoutDirection,
  type LayoutStrategy,
  type SchematicScene,
} from "netlistdraw";
import { usePreferences } from "../../state/preferences";
import { useInteractiveSchematic } from "../../state/interactiveSchematic";

interface Props {
  devices: AnalogDevice[];
  namedNets: Map<number, string>;
  ioNetIds?: Set<number>;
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
  /** Hierarchy blocks (floorplan regions as subcircuit rectangles). */
  blocks?: HierarchyBlock[];
  /** Child Cells the hierarchy blocks stand for, for the export. */
  blockCells?: HierarchyCellInput[];
  /** Double-click on a hierarchy block — drill into that region's schematic. */
  onOpenBlock?: (regionId: string) => void;
  /** Boundary pins for the currently-open region (shown as labeled pins at edges). */
  regionPins?: Array<{ netId: number; name: string; direction: "input" | "output" }>;
  /** Hand the built analog-canvas project to the RNL tab. */
  onRnlExport?: (project: unknown, projectName: string) => void | Promise<void>;
}

/** Ports for the model: die I/O nets as in/out pins (direction defaults to input). */
function portsFrom(
  netIds: Set<number> | undefined,
  namedNets: Map<number, string>,
): CircuitPort[] {
  if (!netIds) return [];
  const ports: CircuitPort[] = [];
  for (const netId of netIds) {
    ports.push({ netId, name: namedNets.get(netId) ?? `net${netId}`, direction: "input" });
  }
  return ports;
}

export function InteractiveAnalogSchematic({
  devices,
  namedNets,
  ioNetIds,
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
  blocks,
  blockCells,
  onOpenBlock,
  regionPins,
  onRnlExport,
}: Props) {
  const capDensity = usePreferences((s) => s.capDensity);
  const sheetR = usePreferences((s) => s.sheetR);

  const ports = useMemo(() => portsFrom(ioNetIds, namedNets), [ioNetIds, namedNets]);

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
      devices,
      namedNets,
      ports,
      blocks,
      vdd,
      gnd,
    });
    void (async () => {
      const layout = await layoutCircuit(circuit, {
        engine,
        rails,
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
      });
      if (buildSeq.current !== seq) return;
      setScene(buildScene(circuit, layout, {
        title: scopeKey,
        values: { capDensity, sheetR },
      }));
    })().catch((error: unknown) => {
      if (buildSeq.current !== seq) return;
      setLayoutError(error instanceof Error ? error.message : String(error));
    });
  }, [
    scopeKey, devices, namedNets, ports, blocks, vdd, gnd, engine, rails,
    layoutStrategy, layoutDirection, compactionLevel, nodeNode, betweenLayers,
    edgeEdge, edgeNode, favorStraightEdges, capDensity, sheetR,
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
        direction: pin.direction,
      }));
      const childCircuit = circuitFromDevices({
        moduleName: cell.name,
        devices: cell.devices,
        namedNets,
        ports: cellPorts,
        vdd,
        gnd,
      });
      const childLayout = await layoutCircuit(childCircuit, { engine: "auto", rails: "auto", vdd, gnd });
      const saved = layouts[cell.layoutScopeKey];
      cells.push({
        id: cell.id,
        name: cell.name,
        netlistName: cell.name,
        scene: buildScene(childCircuit, childLayout, {
          title: cell.name,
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
  }, [blockCells, namedNets, vdd, gnd, capDensity, sheetR]);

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
    <SharedInteractiveSchematic
      scene={scene}
      drawings={drawings.current}
      devices={devices}
      namedNets={namedNets}
      ioNetIds={ioNetIds}
      scopeKey={scopeKey}
      vdd={vdd}
      gnd={gnd}
      theme="dark"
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
      regionPins={regionPins}
      onRnlExport={onRnlExport}
      store={useInteractiveSchematic}
      capDensity={capDensity}
      sheetR={sheetR}
    />
  );
}
