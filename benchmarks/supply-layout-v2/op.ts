/**
 * Real ngspice operating-point acquisition for the Gate 6 benchmark.
 *
 * Uses eecircuit-engine (WASM ngspice) through MMO-CHIP-A's public
 * runOperatingPoint runner, exactly like the historical op-guided-layout
 * benchmark. No synthetic voltages are produced here.
 */

import { Simulation } from "eecircuit-engine";
import type { ElectricalLayoutHints } from "netlistdraw";
import { buildElectricalLayoutHints } from "../../frontend/src/lib/simulation/operatingPoint/layoutBenchmark";
import { runOperatingPoint } from "../../frontend/src/lib/simulation/operatingPoint/runner";
import type { SimulationResult } from "../../frontend/src/lib/simulation/types";
import type { CircuitRecord } from "./driver";

export interface OpRecord {
  status: string;
  durationMs: number;
  wallMs: number;
  simulationMs: number;
  simulationCalls: number;
  mappedCount: number;
  totalCount: number;
  hintsAvailable: boolean;
  hints: ElectricalLayoutHints | null;
  referenceVoltage?: number;
  supplyVoltage?: number;
  nodeVoltages: Record<string, number>;
  messages: Array<{ code: string; severity: string; message: string }>;
  deckValid: boolean;
  deckErrors: string[];
  ngspiceErrors?: string[];
  mappingEntries: Array<{ net?: string; name?: string; status?: string; confidence?: number }>;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

export async function createOpRunner() {
  const sim = new Simulation();
  await sim.start();
  let simulationMs = 0;
  let simulationCalls = 0;
  let lastErrors: string[] = [];

  const readSimErrors = (): string[] => {
    try {
      const raw = (sim as unknown as { getError?: () => unknown }).getError?.();
      if (Array.isArray(raw)) return raw.map(String).filter((item) => item.trim().length > 0);
      if (typeof raw === "string") return raw.split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
    } catch {
      /* ignore simulator diagnostics access errors */
    }
    return [];
  };

  const runSimulation = async (netlist: string): Promise<SimulationResult> => {
    const startedAt = performance.now();
    try {
      sim.setNetList(netlist);
      const raw = (await sim.runSim()) as {
        header?: string;
        numPoints?: number;
        data?: Array<{ name?: string; type?: string; values?: ArrayLike<number> }>;
      };
      simulationMs = performance.now() - startedAt;
      simulationCalls += 1;
      lastErrors = readSimErrors();
      const data = (raw.data ?? []).map((entry) => ({
        name: String(entry.name ?? ""),
        type: String(entry.type ?? "notype") as SimulationResult["data"][number]["type"],
        values: Array.from(entry.values ?? [], (value) => Number(value)),
      }));
      if (!data.length) {
        throw new Error(`ngspice returned no data vectors${lastErrors.length ? `: ${lastErrors.join("; ")}` : ""}`);
      }
      const numPoints = typeof raw.numPoints === "number"
        ? raw.numPoints
        : (data[0]?.values.length ?? 0);
      return {
        header: String(raw.header ?? ""),
        numVariables: data.length,
        variableNames: data.map((entry) => entry.name),
        numPoints,
        dataType: "real",
        data,
      };
    } catch (error) {
      simulationMs = performance.now() - startedAt;
      simulationCalls += 1;
      lastErrors = readSimErrors();
      throw error;
    }
  };

  const run = async (record: CircuitRecord): Promise<OpRecord> => {
    simulationMs = 0;
    simulationCalls = 0;
    lastErrors = [];
    const startedAt = performance.now();
    const opResult = await runOperatingPoint({
      projectId: "supply-layout-v2-benchmark",
      dieId: record.id,
      scope: { kind: "full", name: record.id },
      backend: "wasm",
      dutNetlist: record.netlistText,
      terminals: [],
      config: { mode: "customTestbench", excitations: [] },
      composedNetlist: record.netlistText,
      namedNets: record.circuit.namedNets,
      timeoutMs: 10_000,
      persist: false,
      deps: {
        initSimulation: async () => undefined,
        cancelSimulation: () => undefined,
        runSimulation: (netlist) => runSimulation(netlist),
        getErrors: async () => lastErrors,
        createId: () => `op-bench-${record.id}`,
      },
    });
    const wallMs = performance.now() - startedAt;
    const snapshot = opResult.snapshot;
    const mapping = opResult.mapping;
    const messages = snapshot.diagnostics.messages.map((message) => ({
      code: message.code,
      severity: message.severity,
      message: message.message,
    }));
    // Only a valid/partial snapshot with at least one genuinely mapped signal
    // net may guide layout. An invalid deck's empty mapping still echoes the
    // reference node; that must not unlock OP-guided modes.
    const hasSignalMapping = (snapshot.status === "valid" || snapshot.status === "partial")
      && mapping.entries.some((entry) => entry.status === "mapped");
    const hintsRecord = hasSignalMapping ? mapping.hints : {};
    const hints: ElectricalLayoutHints | null = Object.keys(hintsRecord).length > 0
      ? buildElectricalLayoutHints({
        nodes: hintsRecord,
        referenceVoltage: mapping.referenceVoltage,
        supplyVoltage: mapping.supplyVoltage,
      })
      : null;
    const hintsAvailable = !!hints && Object.keys(hints.nodes).length > 0;
    return {
      status: snapshot.status,
      durationMs: round2(snapshot.diagnostics.durationMs ?? wallMs),
      wallMs: round2(wallMs),
      simulationMs: simulationCalls > 0 ? round2(simulationMs) : 0,
      simulationCalls,
      mappedCount: mapping.mappedCount,
      totalCount: mapping.totalCount,
      hintsAvailable,
      hints,
      ...(mapping.referenceVoltage !== undefined ? { referenceVoltage: mapping.referenceVoltage } : {}),
      ...(mapping.supplyVoltage !== undefined ? { supplyVoltage: mapping.supplyVoltage } : {}),
      nodeVoltages: snapshot.nodeVoltages,
      messages,
      deckValid: opResult.deckResult.valid,
      deckErrors: opResult.deckResult.errors.map((error) => error.message),
      ...(snapshot.diagnostics.ngspiceErrors?.length ? { ngspiceErrors: snapshot.diagnostics.ngspiceErrors } : {}),
      mappingEntries: mapping.entries.map((entry) => ({
        net: (entry as unknown as { net?: string; name?: string }).net ?? (entry as unknown as { name?: string }).name,
        name: (entry as unknown as { name?: string }).name,
        status: entry.status,
        confidence: (entry as unknown as { confidence?: number }).confidence,
      })),
    };
  };

  return { run };
}
