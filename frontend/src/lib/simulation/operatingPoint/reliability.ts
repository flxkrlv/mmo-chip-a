/**
 * reliability.ts — heuristic reliability checks for a converged DC operating
 * point.
 *
 * A successful ngspice convergence does not prove that the operating point is
 * meaningful. Every finding produced here is explicitly marked as heuristic:
 * it is a deterministic hint for the user and for NetlistDraw confidence, not
 * a hard circuit fact. Voltages outside the supply range are reported as an
 * informational observation only and never treated as an error.
 */

import type {
  DiagnosticMessage,
  DcSetupConfig,
  ModelValidationResult,
  NodeMappingResult,
  OperatingPointScope,
} from "./types";
import { canonicalNetKey } from "./nodeMapping";

export interface ReliabilityFinding {
  code: string;
  severity: DiagnosticMessage["severity"];
  message: string;
  heuristic: true;
  /** Canonical MMO net keys affected by the finding (when applicable). */
  nets?: string[];
}

export interface OperatingPointReliability {
  heuristic: true;
  findings: ReliabilityFinding[];
  /** Per MMO net name warnings to attach to electrical hints. */
  netWarnings: Record<string, string[]>;
  /** Per MMO net name confidence multiplier in (0, 1]. */
  netConfidenceFactors: Record<string, number>;
}

export interface ReliabilityInput {
  dutNetlist: string;
  composedNetlist?: string;
  config?: DcSetupConfig;
  scope?: OperatingPointScope;
  nodeVoltages: Record<string, number>;
  deviceCurrents?: Record<string, number>;
  vectorTypes?: Record<string, string>;
  mapping: NodeMappingResult;
  nonFiniteVectors?: string[];
  models?: ModelValidationResult;
  /** Optional role hint for terminals (from the DUT subcircuit). */
  terminals?: string[];
}

interface ParsedDevice {
  name: string;
  letter: string;
  nodes: string[];
}

interface ParsedNetlist {
  devices: ParsedDevice[];
  subcktPins: string[];
  sourceLines: string[];
}

const SUPPLY_NAME_RE = /^(?:[ad]?v?(?:dd|cc|ss|ee)|vpos|vneg|vbat|vbatt|gnd|agnd|dgnd|avss|dvss|v\+|v-)/i;
const CLOCK_NAME_RE = /^(?:clk|ck|phi|ph|clk_|phi\d|ck_|clk\d)/i;

function isParamToken(token: string): boolean {
  return !token || token.includes("=") || token.startsWith("(");
}

function canonicalNode(token: string): string {
  const key = canonicalNetKey(token);
  if (key === "0" || key === "gnd!" || key === "gnd") return key === "gnd" ? "gnd" : key;
  return key;
}

function stripInlineComment(line: string): string {
  const semi = line.indexOf(";");
  return semi >= 0 ? line.slice(0, semi) : line;
}

function joinContinuations(text: string): string[] {
  const out: string[] = [];
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = stripInlineComment(raw).trim();
    if (!line || line.startsWith("*")) continue;
    if (line.startsWith("+") && out.length > 0) {
      out[out.length - 1] = `${out[out.length - 1]} ${line.slice(1).trim()}`;
    } else {
      out.push(line);
    }
  }
  return out;
}

function parseDeviceLine(line: string): ParsedDevice | undefined {
  if (line.startsWith(".")) return undefined;
  const tokens = line.split(/\s+/).filter(Boolean);
  if (tokens.length < 3) return undefined;
  const name = tokens[0];
  const letter = name.charAt(0).toLowerCase();
  const nodes: string[] = [];
  if (letter === "q") {
    // Qname C B E [S] [model]
    for (let i = 1; i <= 3 && i < tokens.length; i += 1) {
      if (isParamToken(tokens[i])) break;
      nodes.push(canonicalNode(tokens[i]));
    }
  } else if (letter === "m") {
    // Mname D G S B [model]
    for (let i = 1; i <= 4 && i < tokens.length; i += 1) {
      if (isParamToken(tokens[i])) break;
      nodes.push(canonicalNode(tokens[i]));
    }
  } else if (letter === "j") {
    // Jname D G S
    for (let i = 1; i <= 3 && i < tokens.length; i += 1) {
      if (isParamToken(tokens[i])) break;
      nodes.push(canonicalNode(tokens[i]));
    }
  } else if (letter === "x" || letter === "e" || letter === "g" || letter === "f" || letter === "h") {
    // Subcircuit / controlled sources: collect leading node-like tokens until
    // the first parameter or model/subckt identifier (best effort).
    const max = letter === "x" ? tokens.length : 5;
    for (let i = 1; i < tokens.length && i < max; i += 1) {
      const t = tokens[i];
      if (isParamToken(t)) break;
      // Stop when tokens look like a subckt/model name (contains no digital
      // ambiguity only for X: the final token is the subckt name).
      nodes.push(canonicalNode(t));
    }
    if (letter === "x" && nodes.length > 0) nodes.pop();
  } else {
    // R, C, L, D, V, I, B, ...: first two tokens are the connected nodes.
    for (let i = 1; i <= 2 && i < tokens.length; i += 1) {
      if (isParamToken(tokens[i])) break;
      nodes.push(canonicalNode(tokens[i]));
    }
  }
  return { name, letter, nodes: nodes.filter(Boolean) };
}

function parseNetlist(dutNetlist: string, scope?: OperatingPointScope): ParsedNetlist {
  const lines = joinContinuations(dutNetlist);
  const allDevices: ParsedDevice[] = [];
  const scopedDevices: ParsedDevice[] = [];
  const topDevices: ParsedDevice[] = [];
  let currentSubckt: string | undefined;
  let currentPins: string[] = [];
  let scopePins: string[] = [];
  const target = scope?.kind === "subcircuit" ? scope.name.trim().toLowerCase() : "";
  let foundTarget = false;

  for (const line of lines) {
    const low = line.toLowerCase();
    if (low.startsWith(".subckt")) {
      const tokens = line.split(/\s+/);
      currentSubckt = (tokens[1] ?? "").trim().toLowerCase();
      currentPins = tokens.slice(2)
        .map((t) => t.split("=")[0])
        .filter((t) => t && !t.startsWith("params:"))
        .map(canonicalNode);
      if (target && currentSubckt === target) {
        foundTarget = true;
        scopePins = [...currentPins];
      }
      continue;
    }
    if (low.startsWith(".ends")) {
      currentSubckt = undefined;
      currentPins = [];
      continue;
    }
    if (low.startsWith(".model") || low.startsWith(".param") || low.startsWith(".option") || low.startsWith(".temp")) {
      continue;
    }
    const device = parseDeviceLine(line);
    if (!device) continue;
    allDevices.push(device);
    if (currentSubckt === undefined) topDevices.push(device);
    else if (target && currentSubckt === target) scopedDevices.push(device);
  }

  let devices: ParsedDevice[];
  if (target) devices = foundTarget ? scopedDevices : allDevices;
  else devices = topDevices.length > 0 ? topDevices : allDevices;
  return { devices, subcktPins: scopePins.length > 0 ? scopePins : currentPins, sourceLines: lines };
}

function addEdge(adjacency: Map<string, Set<string>>, a: string, b: string): void {
  if (!a || !b || a === b) return;
  if (!adjacency.has(a)) adjacency.set(a, new Set());
  if (!adjacency.has(b)) adjacency.set(b, new Set());
  adjacency.get(a)!.add(b);
  adjacency.get(b)!.add(a);
}

function isNonFinite(v: unknown): boolean {
  return typeof v !== "number" || !Number.isFinite(v);
}

/** Deterministic heuristic analysis. Side-effect free. */
export function analyzeOperatingPointReliability(input: ReliabilityInput): OperatingPointReliability {
  const findings: ReliabilityFinding[] = [];
  const mapping = input.mapping;
  const parsed = parseNetlist(input.dutNetlist, input.scope);
  const config = input.config;
  const excitations = config?.excitations ?? [];

  const add = (
    code: string,
    severity: DiagnosticMessage["severity"],
    message: string,
    nets?: string[],
  ) => {
    findings.push({
      code,
      severity,
      message,
      heuristic: true,
      ...(nets && nets.length ? { nets: [...new Set(nets)].sort((a, b) => a.localeCompare(b, "en")) } : {}),
    });
  };

  // ── non-finite values / models / mapping ───────────────────────
  const nonFinite: string[] = [...(input.nonFiniteVectors ?? [])];
  for (const [name, value] of Object.entries(input.nodeVoltages ?? {})) {
    if (isNonFinite(value)) nonFinite.push(name);
  }
  for (const [name, value] of Object.entries(input.deviceCurrents ?? {})) {
    if (isNonFinite(value)) nonFinite.push(name);
  }
  if (nonFinite.length > 0) {
    const unique = [...new Set(nonFinite)].sort((a, b) => a.localeCompare(b, "en"));
    add(
      "non_finite_vectors",
      "warning",
      `Heuristic: ${unique.length} non-finite vector(s) detected (${unique.slice(0, 6).join(", ")}${unique.length > 6 ? ", …" : ""}).`,
    );
  }

  const missingModels = input.models?.missingModels ?? [];
  if (missingModels.length > 0) {
    add(
      "missing_models",
      "warning",
      `Heuristic: device model(s) not defined: ${missingModels.join(", ")}. Results may use placeholders or fail to converge.`,
    );
  }

  if (mapping.totalCount > 0 && mapping.mappedCount < mapping.totalCount) {
    add(
      "insufficient_node_mapping",
      mapping.mappedCount === 0 ? "warning" : "info",
      `Heuristic: only ${mapping.mappedCount} of ${mapping.totalCount} circuit net(s) matched simulated node vectors.`,
    );
  }

  const conflicting = mapping.entries
    .filter((entry) => entry.status === "conflicting" || entry.status === "ambiguous")
    .map((entry) => entry.mmoNetName);
  if (conflicting.length > 0) {
    add(
      "conflicting_names",
      "warning",
      `Heuristic: conflicting/ambiguous node mapping excluded: ${[...new Set(conflicting)].slice(0, 8).join(", ")}.`,
      conflicting.map(canonicalNetKey),
    );
  }

  // ── circuit structure from the DUT netlist ─────────────────────
  const allNodeSet = new Set<string>();
  const conductiveNodes = new Set<string>();
  const capacitorNodes = new Set<string>();
  const gateOnlyCandidates = new Set<string>();
  const adjacency = new Map<string, Set<string>>();
  let capacitorCount = 0;
  let resistorCount = 0;
  let transistorCount = 0;
  const clockNamedNets = new Set<string>();

  for (const device of parsed.devices) {
    const nodes = device.nodes.filter((n) => n && n !== "0");
    for (const n of device.nodes) {
      allNodeSet.add(n);
      if (CLOCK_NAME_RE.test(n)) clockNamedNets.add(n);
    }
    const letter = device.letter;
    switch (letter) {
      case "r": {
        resistorCount += 1;
        // Use device.nodes (not the ground-filtered `nodes`) so a device
        // tied to reference node 0 still contributes its DC edge.
        if (device.nodes.length >= 2) {
          addEdge(adjacency, device.nodes[0], device.nodes[1]);
          conductiveNodes.add(device.nodes[0]).add(device.nodes[1]);
        }
        break;
      }
      case "c": {
        capacitorCount += 1;
        for (const n of nodes) capacitorNodes.add(n);
        break;
      }
      case "v":
      case "i":
      case "l":
      case "d":
      case "b": {
        if (device.nodes.length >= 2) {
          addEdge(adjacency, device.nodes[0], device.nodes[1]);
          conductiveNodes.add(device.nodes[0]).add(device.nodes[1]);
        }
        break;
      }
      case "q": {
        transistorCount += 1;
        if (device.nodes.length >= 3) {
          for (const [a, b] of [[0, 1], [1, 2], [0, 2]] as const) {
            addEdge(adjacency, device.nodes[a], device.nodes[b]);
            conductiveNodes.add(device.nodes[a]).add(device.nodes[b]);
          }
        }
        break;
      }
      case "m": {
        transistorCount += 1;
        // D-S channel and bulk connection are DC paths; the MOS gate is insulated.
        if (device.nodes.length >= 4) {
          for (const [a, b] of [[0, 2], [3, 2], [0, 3]] as const) {
            addEdge(adjacency, device.nodes[a], device.nodes[b]);
            conductiveNodes.add(device.nodes[a]).add(device.nodes[b]);
          }
          if (device.nodes[1] && device.nodes[1] !== "0") gateOnlyCandidates.add(device.nodes[1]);
        }
        break;
      }
      case "j": {
        transistorCount += 1;
        if (device.nodes.length >= 3) {
          for (const [a, b] of [[0, 2], [1, 2]] as const) {
            addEdge(adjacency, device.nodes[a], device.nodes[b]);
            conductiveNodes.add(device.nodes[a]).add(device.nodes[b]);
          }
        }
        break;
      }
      case "e":
      case "g": {
        if (device.nodes.length >= 2) {
          addEdge(adjacency, device.nodes[0], device.nodes[1]);
          conductiveNodes.add(device.nodes[0]).add(device.nodes[1]);
        }
        break;
      }
      case "x":
      case "f":
      case "h":
      default: {
        // Unknown / subcircuit connection: be conservative and treat all
        // extracted pins as DC-connected to avoid false-positive warnings.
        for (const n of nodes) conductiveNodes.add(n);
        for (let i = 1; i < device.nodes.length; i += 1) {
          addEdge(adjacency, device.nodes[0], device.nodes[i]);
        }
        break;
      }
    }
  }

  const referenceTerminal = config?.mode === "customTestbench"
    ? (config.customReferenceTerminal?.trim() || excitations.find((e) => e.kind === "reference")?.terminal)
    : excitations.find((e) => e.kind === "reference")?.terminal;
  const referenceKey = referenceTerminal ? canonicalNetKey(referenceTerminal) : "";
  const graphStartNodes: string[] = [];
  if (referenceKey && allNodeSet.has(referenceKey)) graphStartNodes.push(referenceKey);
  if (allNodeSet.has("0")) graphStartNodes.push("0");
  if (graphStartNodes.length === 0) {
    // No explicit reference node in this netlist fragment: pick the most
    // connected node so connectivity checks still report disconnected islands.
    let best = "";
    let bestDegree = -1;
    for (const [node, edges] of [...adjacency.entries()].sort((a, b) => a[0].localeCompare(b[0], "en"))) {
      if (edges.size > bestDegree) {
        best = node;
        bestDegree = edges.size;
      }
    }
    if (best) graphStartNodes.push(best);
  }
  const reachable = new Set<string>();
  const queue = [...graphStartNodes];
  for (const start of graphStartNodes) reachable.add(start);
  while (queue.length > 0) {
    const node = queue.shift()!;
    for (const next of adjacency.get(node) ?? []) {
      if (!reachable.has(next)) {
        reachable.add(next);
        queue.push(next);
      }
    }
  }

  const excitationByKey = new Map<string, string>();
  for (const excitation of excitations) {
    const key = canonicalNetKey(excitation.terminal);
    if (key) excitationByKey.set(key, excitation.kind);
  }
  const dutTerminalKeys = new Set<string>(
    (input.terminals ?? parsed.subcktPins).map((t) => canonicalNetKey(t)).filter(Boolean),
  );

  const floatingNodes: string[] = [];
  const noDcPathNodes: string[] = [];
  const unsetInputs: string[] = [];
  const referenceKeys = new Set([referenceKey, "0", "gnd", "gnd!"].filter(Boolean));
  for (const node of [...allNodeSet].sort((a, b) => a.localeCompare(b, "en"))) {
    if (!node || referenceKeys.has(node)) continue;
    const conductive = conductiveNodes.has(node) && (adjacency.get(node)?.size ?? 0) > 0;
    if (!conductive) {
      const excitationKind = excitationByKey.get(node);
      if (dutTerminalKeys.has(node) && (excitationKind === "high_z" || excitationKind === "external" || !excitationKind)) {
        unsetInputs.push(node);
      } else if (dutTerminalKeys.has(node) && excitationKind === undefined) {
        unsetInputs.push(node);
      } else if (capacitorNodes.has(node) || gateOnlyCandidates.has(node) || allNodeSet.has(node)) {
        floatingNodes.push(node);
      }
    } else if (reachable.size > 0 && !reachable.has(node)) {
      noDcPathNodes.push(node);
    }
  }
  if (floatingNodes.length > 0) {
    add(
      "floating_nodes",
      "warning",
      `Heuristic: node(s) without any DC-conducting connection: ${floatingNodes.slice(0, 8).join(", ")}.`,
      floatingNodes.map(canonicalNetKey),
    );
  }
  if (noDcPathNodes.length > 0) {
    add(
      "no_dc_path",
      "warning",
      `Heuristic: node(s) have no DC path to the reference node: ${noDcPathNodes.slice(0, 8).join(", ")}.`,
      noDcPathNodes.map(canonicalNetKey),
    );
  }
  if (unsetInputs.length > 0) {
    add(
      "unset_inputs",
      "warning",
      `Heuristic: terminal(s) without DC excitation or DC path: ${unsetInputs.slice(0, 8).join(", ")}.`,
      unsetInputs.map(canonicalNetKey),
    );
  }

  // ── supply / reference / bias checks ───────────────────────────
  let dcVoltageSources = 0;
  const generatedSupplyKeys: string[] = [];
  for (const excitation of excitations) {
    if (excitation.kind === "dc_voltage" && typeof excitation.value === "number" && Number.isFinite(excitation.value) && Math.abs(excitation.value) > 1e-9) {
      dcVoltageSources += 1;
      generatedSupplyKeys.push(canonicalNetKey(excitation.terminal));
    }
  }
  let explicitVoltageSources = 0;
  const textSources = [...parsed.sourceLines, ...(input.composedNetlist ? joinContinuations(input.composedNetlist) : [])];
  for (const line of textSources) {
    if (line.startsWith(".") || line.startsWith("*")) continue;
    const tokens = line.split(/\s+/);
    const name = tokens[0] ?? "";
    if (name.charAt(0).toLowerCase() !== "v") continue;
    // A voltage source with a non-zero numeric DC/transient value counts as a
    // supply/excitation. Pure AC or 0 V sources do not.
    let nonzero = false;
    for (let i = 3; i < tokens.length; i += 1) {
      const tok = tokens[i].toLowerCase();
      if (tok === "ac" || tok === "pulse" || tok === "sin" || tok === "pwl") {
        // Any time-varying source may energize; count it as an excitation.
        nonzero = true;
        break;
      }
      if (tok === "dc") {
        const v = Number(tokens[i + 1]);
        if (Number.isFinite(v) && Math.abs(v) > 1e-9) nonzero = true;
        break;
      }
      const v = Number(tok.replace(/(?:v|a|hz)$/i, ""));
      if (Number.isFinite(v) && Math.abs(v) > 1e-9) {
        nonzero = true;
        break;
      }
    }
    if (nonzero) explicitVoltageSources += 1;
  }
  if (dcVoltageSources === 0 && explicitVoltageSources === 0) {
    add(
      "missing_supply",
      "warning",
      "Heuristic: no non-zero DC voltage source detected. The circuit may be unpowered; check power rails and DC excitation.",
    );
  }

  // Reference node checks.
  if (referenceKey) {
    const derivedRef = mapping.entries.find((entry) => {
      const nameKey = canonicalNetKey(entry.mmoNetName);
      const exportedKey = entry.exportedName ? canonicalNetKey(entry.exportedName) : "";
      return nameKey === referenceKey || exportedKey === "0";
    });
    if (!derivedRef || (derivedRef.status !== "mapped" && derivedRef.status !== "reference")) {
      add(
        "invalid_reference",
        "warning",
        `Heuristic: reference node "${referenceTerminal}" was not mapped to a simulated reference (0 V) node.`,
        [referenceKey],
      );
    } else if (typeof derivedRef.voltage === "number" && Math.abs(derivedRef.voltage) > 1e-3) {
      add(
        "invalid_reference",
        "warning",
        `Heuristic: reference node "${referenceTerminal}" resolved to ${derivedRef.voltage} V instead of 0 V.`,
        [referenceKey],
      );
    }
  } else if (!config || config.mode === "dcSetup") {
    add("invalid_reference", "warning", "Heuristic: no reference (ground) node is defined in the DC Setup.");
  }
  for (const [vectorName, value] of Object.entries(input.nodeVoltages ?? {})) {
    if (canonicalNetKey(vectorName) === "0" && Number.isFinite(value) && Math.abs(value) > 1e-3) {
      add(
        "invalid_reference",
        "warning",
        `Heuristic: simulator reference node 0 has a non-zero voltage (${value} V).`,
      );
    }
  }

  // Supply rails should be mapped when a DC voltage excitation names them.
  if (generatedSupplyKeys.length > 0) {
    const mappedKeys = new Set(
      mapping.entries
        .filter((entry) => entry.status === "mapped" || entry.status === "reference")
        .flatMap((entry) => [canonicalNetKey(entry.mmoNetName), entry.exportedName ? canonicalNetKey(entry.exportedName) : ""]),
    );
    const missingSupplies = [...new Set(generatedSupplyKeys)].filter((key) => !mappedKeys.has(key));
    if (missingSupplies.length > 0) {
      add(
        "missing_supply",
        "warning",
        `Heuristic: DC supply excitation node(s) were not mapped to simulated voltages: ${missingSupplies.join(", ")}.`,
        missingSupplies,
      );
    }
  }

  // ── voltage/current plausibility ───────────────────────────────
  const finiteMapped = mapping.entries
    .filter((entry) => (entry.status === "mapped" || entry.status === "reference") && typeof entry.voltage === "number" && Number.isFinite(entry.voltage))
    .map((entry) => ({
      key: canonicalNetKey(entry.mmoNetName),
      name: entry.mmoNetName,
      voltage: entry.voltage as number,
      status: entry.status,
    }));
  const allValues = Object.values(input.nodeVoltages ?? {}).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const allEqual = allValues.length > 1 && allValues.every((v) => Math.abs(v - allValues[0]) <= 1e-6);
  if (allValues.length > 1 && allEqual) {
    // Runner already emits the zero-span finding; keep a compact reliability
    // entry as well for standalone analyzer callers.
    const allZero = allValues.every((v) => Math.abs(v) <= 1e-9);
    add(
      allZero ? "zero_operating_point" : "zero_voltage_span",
      "warning",
      allZero
        ? "Heuristic: all simulated node voltages are zero. Check the reference node and DC excitation (possible degenerate zero operating point)."
        : "Heuristic: all simulated node voltages have the same value (zero voltage span). Check the reference node and DC excitation.",
    );
  }

  const supplyEntries = finiteMapped.filter((entry) => SUPPLY_NAME_RE.test(entry.name) || SUPPLY_NAME_RE.test(entry.key));
  const referenceVoltage = finiteMapped.find((entry) => entry.status === "reference" || entry.key === "0")?.voltage
    ?? (allValues.length > 0 ? 0 : undefined);
  const energizedSupplies = supplyEntries.filter((entry) => Math.abs(entry.voltage - (referenceVoltage ?? 0)) > 1e-6);
  const internalEntries = finiteMapped.filter((entry) =>
    entry.status !== "reference" && !supplyEntries.some((s) => s.key === entry.key));
  if (energizedSupplies.length > 0 && internalEntries.length > 0) {
    const ref = referenceVoltage ?? 0;
    const allAtReference = internalEntries.every((entry) => Math.abs(entry.voltage - ref) <= 1e-6);
    if (allAtReference) {
      add(
        "self_biased_zero_op",
        "warning",
        `Heuristic: all internal mapped nodes sit at the reference potential (${ref} V) while a supply rail is energized. Self-biased circuits may have converged to a degenerate zero-current operating point.`,
        internalEntries.map((entry) => entry.key),
      );
    }
  }

  // Multiple supply domains / rails.
  const supplyVoltages = new Map<string, number>();
  for (const entry of supplyEntries) {
    if (!/^(?:gnd|agnd|dgnd|vss|vee|avss|dvss)$/i.test(entry.name) && !/^(?:gnd|0)$/i.test(entry.key)) {
      if (Math.abs(entry.voltage - (referenceVoltage ?? 0)) > 1e-6) {
        supplyVoltages.set(entry.name, entry.voltage);
      }
    }
  }
  const distinctSupplyVoltages = [...new Set([...supplyVoltages.values()].map((v) => Number(v.toFixed(4))))];
  if (distinctSupplyVoltages.length >= 2) {
    add(
      "multiple_supply_domains",
      "info",
      `Heuristic: ${distinctSupplyVoltages.length} distinct supply domains detected (${[...supplyVoltages.entries()].map(([n, v]) => `${n}=${v}V`).join(", ")}). Layout voltage normalization should be checked per domain.`,
    );
  }

  // Dead bias branches: all reported branch currents are essentially zero.
  const currentValues = Object.values(input.deviceCurrents ?? {}).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (currentValues.length > 0 && dcVoltageSources + explicitVoltageSources > 0
    && currentValues.every((v) => Math.abs(v) <= 1e-12)) {
    add(
      "dead_bias_branches",
      "warning",
      "Heuristic: all simulated branch currents are approximately zero while voltage sources are energized. Bias branches may be non-conducting or disconnected.",
    );
  }

  // Switched-capacitor / clocked circuits: a DC operating point is not a
  // representative operating state.
  const clockEvidence = clockNamedNets.size > 0;
  if ((capacitorCount >= 2 && clockEvidence) || (capacitorCount >= 2 && transistorCount >= 2 && resistorCount <= 1)) {
    add(
      "switched_capacitor_op",
      "warning",
      `Heuristic: circuit looks switched-capacitor or clocked (${capacitorCount} capacitors${clockEvidence ? `, clock-like net(s) ${[...clockNamedNets].slice(0, 4).join(", ")}` : ""}). A DC operating point may show an atypical static state; verify against transient behaviour.`,
    );
  }

  // Out-of-supply-range values are informational only — never an error.
  if (energizedSupplies.length > 0) {
    const supplyValues = energizedSupplies.map((s) => s.voltage);
    const ref = referenceVoltage ?? 0;
    const lo = Math.min(ref, ...supplyValues);
    const hi = Math.max(ref, ...supplyValues);
    const tol = Math.max(0.5, 0.15 * Math.max(1, Math.abs(hi - lo)));
    const outside = finiteMapped.filter((entry) => entry.status !== "reference"
      && (entry.voltage < lo - tol || entry.voltage > hi + tol));
    if (outside.length > 0) {
      add(
        "voltage_outside_supply_range",
        "info",
        `Heuristic: ${outside.length} node(s) lie outside the estimated supply range ${lo}..${hi} V (${outside.slice(0, 4).map((e) => `${e.name}=${e.voltage}V`).join(", ")}). This is not necessarily an error (inverted/boosted/negative nodes can be valid).`,
        outside.map((entry) => entry.key),
      );
    }
  }

  // Empty / invalid voltage vectors handled above; zero span handled above.
  const netWarnings: Record<string, string[]> = {};
  const netConfidenceFactors: Record<string, number> = {};
  const factorByCode: Record<string, number> = {
    floating_nodes: 0.35,
    no_dc_path: 0.4,
    unset_inputs: 0.5,
    conflicting_names: 0,
    invalid_reference: 0.5,
    missing_supply: 0.6,
    self_biased_zero_op: 0.3,
    zero_voltage_span: 0.3,
    zero_operating_point: 0.2,
    switched_capacitor_op: 0.6,
    voltage_outside_supply_range: 0.8,
  };
  for (const finding of findings) {
    if (!finding.nets?.length) continue;
    const factor = factorByCode[finding.code] ?? 0.8;
    for (const net of finding.nets) {
      if (!net) continue;
      // Attach warnings only to mapped nets (canonical key lookup).
      const entry = mapping.entries.find((e) =>
        (e.status === "mapped" || e.status === "reference")
        && (canonicalNetKey(e.mmoNetName) === net || (e.exportedName ? canonicalNetKey(e.exportedName) === net : false)));
      if (!entry) continue;
      const name = entry.mmoNetName;
      (netWarnings[name] ??= []).push(finding.message);
      netConfidenceFactors[name] = Math.min(netConfidenceFactors[name] ?? 1, factor);
    }
  }

  return { heuristic: true, findings, netWarnings, netConfidenceFactors };
}

/**
 * Apply reliability findings to the node mapping: lower confidence and attach
 * net-level warning strings. Returns the original mapping when there are no
 * net-specific findings so baseline snapshots stay byte-identical.
 */
export function applyReliabilityToMapping(
  mapping: NodeMappingResult,
  reliability: OperatingPointReliability,
): NodeMappingResult {
  const names = Object.keys(reliability.netWarnings).filter((name) => name in mapping.hints);
  if (names.length === 0) return mapping;
  const hints = { ...mapping.hints };
  const entries = mapping.entries.map((entry) => {
    const factor = reliability.netConfidenceFactors[entry.mmoNetName];
    if (factor === undefined || (entry.status !== "mapped" && entry.status !== "reference")) return entry;
    const extra = reliability.netWarnings[entry.mmoNetName] ?? [];
    return {
      ...entry,
      ...(typeof entry.confidence === "number" ? { confidence: Number((entry.confidence * factor).toFixed(4)) } : {}),
      warnings: [...new Set([...entry.warnings, "heuristic reliability: " + extra.join("; ")])],
    };
  });
  for (const name of names) {
    const hint = mapping.hints[name];
    const factor = reliability.netConfidenceFactors[name] ?? 1;
    const confidence = Math.max(0, Math.min(1, Number((hint.confidence * factor).toFixed(4))));
    const warnings = [...new Set([...(hint.warnings ?? []), ...reliability.netWarnings[name]])];
    hints[name] = { ...hint, confidence, warnings };
  }
  return { ...mapping, hints, entries };
}

/** Diagnostic messages derived from reliability findings. */
export function reliabilityMessages(reliability: OperatingPointReliability): DiagnosticMessage[] {
  return reliability.findings.map((finding) => ({
    code: finding.code,
    severity: finding.severity,
    message: finding.message,
    heuristic: true,
  }));
}
