import { describe, expect, test } from "vitest";
import {
  buildScene,
  layoutCircuit,
  loadCircuit,
  type ElectricalLayoutHints,
  type SchematicScene,
} from "netlistdraw";
import {
  BENCHMARK_MODES,
  benchmarkModeById,
  buildBenchmarkModeOptions,
  computeBenchmarkMetrics,
  computeSymmetryDeviation,
  computeVoltageOrderInversions,
  countLabelOverlaps,
  electricalEquivalenceViolations,
  inspectVisibleGeometry,
} from "./layoutBenchmark";

const dividerText = `* synthetic divider for benchmark unit tests
.model nch nmos level=1 vto=0.7 kp=120u
V1 vdd 0 5
R1 vdd out 1k
R2 out 0 1k
M1 out vdd 0 0 nch w=10u l=1u
.op
.end`;

const chainText = `* synthetic long resistor chain for row-budget unit tests
V1 vdd 0 5
R1 vdd n1 1k
R2 n1 n2 1k
R3 n2 n3 1k
R4 n3 n4 1k
R5 n4 n5 1k
R6 n5 0 1k
.op
.end`;

const mirrorText = `* synthetic current mirror for semantic/symmetry metric unit tests
.model nch nmos level=1 vto=0.7 kp=120u
VDD vdd 0 5
Iref vdd d1 10u
M1 d1 d1 0 nch w=4u l=1u
M2 out d1 0 nch w=4u l=1u
Rload vdd out 10k
.op
.end`;

/** Explicitly synthetic fixed potentials; these are NOT ngspice results. */
const syntheticHints: ElectricalLayoutHints = {
  nodes: {
    vdd: { voltage: 5, confidence: 1 },
    out: { voltage: 2.5, confidence: 1 },
    "0": { voltage: 0, confidence: 1 },
    d1: { voltage: 1.2, confidence: 1 },
  },
  referenceVoltage: 0,
  supplyVoltage: 5,
};

async function sceneFor(text: string, options = {}): Promise<SchematicScene> {
  const circuit = loadCircuit(text);
  const layout = await layoutCircuit(circuit, options);
  return buildScene(circuit, layout);
}

describe("benchmark modes", () => {
  test("defines A–G with row budgets 3, 4 and 6 and keeps options hint-independent", () => {
    const ids = BENCHMARK_MODES.map((mode) => mode.id);
    for (const required of ["A", "B-3", "B-4", "B-6", "C", "D", "E", "F-3", "F-4", "F-6", "G"]) {
      expect(ids).toContain(required);
    }
    const b3 = benchmarkModeById("B-3")!;
    expect(buildBenchmarkModeOptions(b3, undefined)).toEqual({
      verticalPlacement: { maxRows: 3, mode: "soft" },
    });
    const f4 = benchmarkModeById("F-4")!;
    expect(buildBenchmarkModeOptions(f4, syntheticHints)).toMatchObject({
      electricalHints: { influence: "balanced" },
      verticalPlacement: { maxRows: 4, mode: "soft" },
    });
    expect(buildBenchmarkModeOptions(f4, null)).toBeUndefined();
    const g = benchmarkModeById("G")!;
    expect(buildBenchmarkModeOptions(g, syntheticHints)).toEqual({ engine: "elk" });
    // Building options must not mutate the host hints.
    expect(syntheticHints.influence).toBeUndefined();
  });
});

describe("synthetic-scene metrics", () => {
  test("baseline mode A matches default layoutCircuit deterministically", async () => {
    const circuit = loadCircuit(dividerText);
    const first = buildScene(circuit, await layoutCircuit(circuit, {}));
    const second = buildScene(circuit, await layoutCircuit(circuit, buildBenchmarkModeOptions(benchmarkModeById("A")!)));
    expect(electricalEquivalenceViolations(first, second)).toEqual([]);
    const geometryOnly = (scene: SchematicScene) => {
      const { placementMs: _p, routingMs: _r, ...rest } = computeBenchmarkMetrics(scene);
      return rest;
    };
    expect(geometryOnly(first)).toEqual(geometryOnly(second));
    expect(first.positions).toEqual(second.positions);
    expect(first.orientations).toEqual(second.orientations);
    expect([...first.wires.entries()].map(([net, wire]) => [net, wire.polylines])).toEqual(
      [...second.wires.entries()].map(([net, wire]) => [net, wire.polylines]),
    );
  });

  test("reports geometry, rows, overlaps, semantic preservation and timing fields", async () => {
    const scene = await sceneFor(dividerText);
    const metrics = computeBenchmarkMetrics(scene);
    expect(metrics.wireCrossings).toBeGreaterThanOrEqual(0);
    expect(metrics.wireBends).toBeGreaterThanOrEqual(0);
    expect(metrics.totalWireLength).toBeGreaterThan(0);
    expect(metrics.bboxWidth).toBeGreaterThan(0);
    expect(metrics.bboxHeight).toBeGreaterThan(0);
    expect(metrics.aspectRatio).toBeCloseTo(metrics.bboxWidth / metrics.bboxHeight, 1);
    expect(metrics.placementRows).toBeGreaterThanOrEqual(1);
    expect(metrics.connectivityViolations).toBe(0);
    expect(metrics.connectivityErrors).toEqual([]);
    expect(metrics.symbolOverlaps).toBe(0);
    expect(metrics.labelOverlaps).toBeGreaterThanOrEqual(0);
    expect(metrics.semanticGroupPreservation).toBeNull();
    expect(metrics.symmetryDeviationPx).toBeNull();
    expect(metrics.placementMs).toBeGreaterThanOrEqual(0);
    expect(metrics.routingMs).toBeGreaterThanOrEqual(0);
  });

  test("row budget applies without OP and combines with OP hints", async () => {
    const circuit = loadCircuit(chainText);
    const baseline = await sceneFor(chainText, {});
    const unbudgetedRows = baseline.layout.diagnostics?.actualRows ?? 0;
    expect(unbudgetedRows).toBeGreaterThan(3);
    for (const id of ["B-3", "B-4", "B-6", "F-3", "F-4", "F-6"]) {
      const spec = benchmarkModeById(id)!;
      const options = buildBenchmarkModeOptions(spec, syntheticHints)!;
      const scene = await sceneFor(chainText, options);
      const metrics = computeBenchmarkMetrics(scene, { hints: syntheticHints });
      expect(metrics.placementRows).toBeLessThanOrEqual(spec.maxRows!);
      expect(metrics.rowLimitViolations).toBe(0);
      expect(metrics.connectivityViolations).toBe(0);
      expect(electricalEquivalenceViolations(baseline, scene)).toEqual([]);
      expect(scene.layout.diagnostics?.rowLimitMode).toBe("soft");
    }
  });

  test("semantic structures and symmetry are measured for a current mirror", async () => {
    const semantic = await sceneFor(mirrorText, { electricalHints: syntheticHints });
    const metrics = computeBenchmarkMetrics(semantic, { hints: syntheticHints });
    expect(metrics.semanticGroups).toBeGreaterThan(0);
    expect(metrics.semanticGroupPreservation).toBe(1);
    const symmetry = computeSymmetryDeviation(semantic);
    expect(symmetry.structures).toBeGreaterThan(0);
    expect(symmetry.deviationPx).toBeGreaterThanOrEqual(0);
    const elk = await sceneFor(mirrorText, { engine: "elk" });
    const elkMetrics = computeBenchmarkMetrics(elk);
    expect(elkMetrics.semanticGroupPreservation).toBeNull();
    expect(elkMetrics.semanticGroups).toBe(0);
  });

  test("voltage-order inversions use supplied potentials and detect flipped orientation", async () => {
    const scene = await sceneFor(dividerText, { electricalHints: syntheticHints });
    const before = computeBenchmarkMetrics(scene, { hints: syntheticHints });
    // The semantic OP layout should orient the divider/device terminals with high voltage above low.
    expect(before.voltageOrderEvaluated).toBeGreaterThan(0);
    expect(before.voltageOrderInversions).toBeLessThanOrEqual(before.voltageOrderEvaluated);

    // Flip every node 180° geometrically: terminal names/nets stay identical but y order reverses.
    const flipped: SchematicScene = {
      ...scene,
      orientations: Object.fromEntries(
        scene.nodes.map((node) => {
          const orient = scene.orientations[node.key];
          return [
            node.key,
            {
              rot: (((orient?.rot ?? 0) + 180) % 360) as 0 | 90 | 180 | 270,
              flip: orient?.flip ?? "none",
            },
          ];
        }),
      ),
    };
    const flippedMetrics = computeBenchmarkMetrics(flipped, { hints: syntheticHints });
    expect(flippedMetrics.voltageOrderEvaluated).toBe(before.voltageOrderEvaluated);
    expect(flippedMetrics.voltageOrderInversions).toBe(flippedMetrics.voltageOrderEvaluated);
    expect(flippedMetrics.connectivityViolations).toBeGreaterThanOrEqual(0);
  });

  test("voltage-order metric is null when no potential maps", async () => {
    const scene = await sceneFor(dividerText);
    expect(computeVoltageOrderInversions(scene, null)).toEqual({ evaluated: 0, inversions: null });
    const unrelated: ElectricalLayoutHints = {
      nodes: { nonexistent: { voltage: 3, confidence: 1 } },
    };
    expect(computeVoltageOrderInversions(scene, unrelated)).toEqual({ evaluated: 0, inversions: null });
    const metrics = computeBenchmarkMetrics(scene);
    expect(metrics.voltageOrderEvaluated).toBe(0);
    expect(metrics.voltageOrderInversions).toBeNull();
  });

  test("detects foreign-net wire contacts and diagonal errors geometrically", async () => {
    const scene = await sceneFor(dividerText);
    expect(inspectVisibleGeometry(scene).connectivityViolations).toBe(0);
    const netIds = [...scene.wires.keys()];
    expect(netIds.length).toBeGreaterThanOrEqual(2);
    const [a, b] = netIds;
    const original = scene.wires.get(a)!;
    const point = original.polylines[0]?.[0] ?? { x: 0, y: 100 };
    // Add a diagonal segment and an overlapping foreign-net segment on net b.
    const broken: SchematicScene = {
      ...scene,
      wires: new Map(scene.wires).set(b, {
        ...scene.wires.get(b)!,
        polylines: [
          ...scene.wires.get(b)!.polylines,
          [point, { x: point.x + 10, y: point.y + 10 }],
          [point, { x: point.x + 30, y: point.y }],
        ],
      }),
    };
    const report = inspectVisibleGeometry(broken);
    expect(report.connectivityErrors.some((error) => error.startsWith("diagonal"))).toBe(true);
    expect(report.connectivityViolations).toBeGreaterThan(0);
  });

  test("detects overlapping labels and electrical-model changes", async () => {
    const scene = await sceneFor(dividerText);
    const deviceNode = scene.nodes.find((node) => node.kind === "device")!;
    const overlapping: SchematicScene = {
      ...scene,
      nodes: [
        ...scene.nodes,
        { ...deviceNode, key: "duplicate_device_label" },
      ],
      positions: {
        ...scene.positions,
        duplicate_device_label: scene.positions[deviceNode.key],
      },
    };
    const metrics = computeBenchmarkMetrics(overlapping);
    expect(metrics.labelOverlaps).toBeGreaterThan(0);
    expect(countLabelOverlaps(overlapping)).toBeGreaterThan(0);

    const changed: SchematicScene = {
      ...scene,
      devices: scene.devices.map((device, index) =>
        index === 0
          ? {
            ...device,
            terminals: device.terminals.map((term, termIndex) =>
              termIndex === 0 ? { ...term, netId: term.netId + 100 } : term,
            ),
          }
          : device,
      ),
    };
    expect(electricalEquivalenceViolations(scene, changed).length).toBeGreaterThan(0);
  });
});
