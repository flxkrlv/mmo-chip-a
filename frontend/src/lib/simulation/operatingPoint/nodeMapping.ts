/**
 * nodeMapping.ts — explicit, exact-safe mapping from MMO nets to simulated
 * ngspice vectors and NetlistDraw circuit net names.
 *
 * Chain:
 *   MMO net ID → exported netlist name → normalized ngspice node name
 *              → simulation result vector → NetlistDraw net ID / net name
 *
 * Rules:
 *   - SPICE is case-insensitive; names are canonicalized before lookup.
 *   - `v(...)` / `i(...)` wrappers, escapes and surrounding whitespace are
 *     stripped for keys, but never via substring or suffix matching.
 *   - Unknown nets never default to 0 V. Only the explicit SPICE reference
 *     node `0` maps to 0 V.
 *   - Ambiguous or conflicting candidates are excluded and diagnosed.
 */

import type {
  ElectricalNodeHint,
  MappedNetEntry,
  NodeMappingResult,
} from "./types";

/**
 * Canonical exact net key — intentionally identical to NetlistDraw's
 * `canonicalNetKey`: strips up to three layers of `v(...)`/`i(...)`/`(...)`,
 * unescapes SPICE backslash escapes, trims and folds case.
 */
export function canonicalNetKey(name: string): string {
  let s = String(name ?? "").trim();
  for (let i = 0; i < 3; i += 1) {
    const wrapped = /^[vi]\s*\(\s*(.*?)\s*\)$/i.exec(s) ?? /^\(\s*(.*?)\s*\)$/.exec(s);
    if (!wrapped) break;
    s = wrapped[1].trim();
  }
  s = s.replace(/\\(.)/g, "$1");
  return s.trim().toLowerCase();
}

/** Same sanitization as MMO's SPICE exporter (`lib/export/spice.ts`). */
export function sanitizeSpiceNetName(name: string): string {
  const s = String(name ?? "").replace(/[^A-Za-z0-9_]/g, "_");
  return /^[0-9]/.test(s) ? `n_${s}` : s || "n_";
}

export type NamedNetsInput =
  | Map<number, string>
  | Record<string, string>
  | Array<[number, string]>;

export interface NodeMappingInput {
  namedNets: NamedNetsInput;
  /** Voltage vectors from the operating point (raw vector name → volts). */
  nodeVoltages: Record<string, number>;
  /** Current vectors from the operating point (raw vector name → amps). */
  deviceCurrents?: Record<string, number>;
  /** Optional per-vector types (`voltage`/`current`/`time`/`frequency`). */
  vectorTypes?: Record<string, string>;
  /** Explicit MMO net id/name → exported SPICE net name. */
  exportedNames?: Record<string, string>;
  /**
   * Explicit aliases: simulator/exported node name → MMO net name(s).
   * A source mapping to several targets is ignored as ambiguous.
   */
  aliases?: Record<string, string | string[]>;
  /** Optional global/forced net bindings: MMO net id/name → SPICE node name. */
  globals?: Record<string, string>;
  /** Collapse equivalents: net id/name → canonical net id/name. */
  equivalents?: Record<string, string | number>;
  /** Hierarchical instance path for local subcircuit nodes (`x1`). */
  instancePath?: string;
}

interface NamedNet {
  rawId: string;
  netId?: number;
  name: string;
}

interface VoltageVector {
  key: string;
  rawName: string;
  voltage: number;
}

interface VoltageIndexEntry {
  key: string;
  vectors: VoltageVector[];
  conflict: boolean;
  conflictNames: string[];
}

type CandidateKind = "exact" | "hierarchical" | "sanitized" | "alias";

interface Candidate {
  key: string;
  confidence: number;
  kind: CandidateKind;
  label: string;
}

const SAME_VOLTAGE_REL = 1e-9;
function sameVoltage(a: number, b: number): boolean {
  const scale = Math.max(1, Math.abs(a), Math.abs(b));
  return Math.abs(a - b) <= SAME_VOLTAGE_REL * scale;
}

function toNamedNetList(input: NamedNetsInput): NamedNet[] {
  const out: NamedNet[] = [];
  if (input instanceof Map) {
    for (const [id, name] of input) {
      out.push({ rawId: String(id), netId: typeof id === "number" ? id : undefined, name: String(name ?? "") });
    }
  } else if (Array.isArray(input)) {
    for (const [id, name] of input) {
      out.push({ rawId: String(id), netId: typeof id === "number" ? id : undefined, name: String(name ?? "") });
    }
  } else {
    for (const [id, name] of Object.entries(input ?? {})) {
      const numeric = /^\d+$/.test(id) ? Number(id) : undefined;
      out.push({ rawId: id, netId: numeric, name: String(name ?? "") });
    }
  }
  return out.sort((a, b) => {
    const an = a.netId ?? Number.POSITIVE_INFINITY;
    const bn = b.netId ?? Number.POSITIVE_INFINITY;
    if (an !== bn) return an - bn;
    return a.rawId.localeCompare(b.rawId, "en");
  });
}

function normalizeHierarchy(path: string | undefined): string {
  return String(path ?? "")
    .trim()
    .replace(/^\.+|\.+$/g, "")
    .replace(/\.+/g, ".")
    .toLowerCase();
}

function looksLikeCurrentName(name: string): boolean {
  return /^i\s*\(/i.test(name.trim()) || /#branch$/i.test(name.trim());
}

function isNonVoltageType(type: string | undefined): boolean {
  if (!type) return false;
  const t = type.toLowerCase();
  return t === "current" || t === "time" || t === "frequency";
}

function buildVoltageIndex(input: NodeMappingInput): {
  index: Map<string, VoltageIndexEntry>;
  currents: Record<string, number>;
  ignored: Array<{ name: string; reason: string }>;
  warnings: string[];
} {
  const index = new Map<string, VoltageIndexEntry>();
  const currents: Record<string, number> = {};
  const ignored: Array<{ name: string; reason: string }> = [];
  const warnings: string[] = [];

  const addCurrent = (rawName: string, value: number) => {
    if (!Number.isFinite(value)) {
      ignored.push({ name: rawName, reason: "non-finite current vector" });
      return;
    }
    if (!(rawName in currents)) currents[rawName] = value;
  };

  for (const [rawName, value] of Object.entries(input.nodeVoltages ?? {})) {
    if (!Number.isFinite(value)) {
      ignored.push({ name: rawName, reason: "non-finite voltage vector" });
      continue;
    }
    const type = input.vectorTypes?.[rawName];
    if (type && isNonVoltageType(type)) {
      const low = type.toLowerCase();
      if (low === "current" || looksLikeCurrentName(rawName)) {
        addCurrent(rawName, value);
      } else {
        ignored.push({ name: rawName, reason: `non-node vector type "${type}"` });
      }
      continue;
    }
    if (!type && looksLikeCurrentName(rawName)) {
      addCurrent(rawName, value);
      continue;
    }
    const key = canonicalNetKey(rawName);
    if (!key) {
      ignored.push({ name: rawName, reason: "empty canonical net key" });
      continue;
    }
    const vector: VoltageVector = { key, rawName, voltage: value };
    const existing = index.get(key);
    if (!existing) {
      index.set(key, { key, vectors: [vector], conflict: false, conflictNames: [] });
    } else if (existing.vectors.some((v) => sameVoltage(v.voltage, value))) {
      existing.vectors.push(vector);
      warnings.push(`duplicate simulation vector for node "${key}": ${existing.vectors.map((v) => v.rawName).join(", ")}`);
    } else {
      existing.conflict = true;
      existing.conflictNames = [...existing.vectors.map((v) => v.rawName), rawName];
    }
  }

  for (const [rawName, value] of Object.entries(input.deviceCurrents ?? {})) {
    addCurrent(rawName, value);
  }

  return { index, currents, ignored, warnings };
}

interface AliasIndex {
  reverse: Map<string, string[]>;
  sources: Set<string>;
  ambiguous: string[];
}

function buildAliasIndex(aliases: NodeMappingInput["aliases"]): AliasIndex {
  const reverse = new Map<string, string[]>();
  const sources = new Set<string>();
  const ambiguous: string[] = [];
  for (const [from, to] of Object.entries(aliases ?? {})) {
    const sourceKey = canonicalNetKey(from);
    if (!sourceKey) continue;
    const targets = (Array.isArray(to) ? to : [to])
      .map((raw) => canonicalNetKey(raw))
      .filter((raw) => raw.length > 0);
    const uniqueTargets = [...new Set(targets)];
    if (uniqueTargets.length !== 1) {
      ambiguous.push(from);
      continue;
    }
    const target = uniqueTargets[0];
    const list = reverse.get(target) ?? [];
    if (!list.includes(sourceKey)) list.push(sourceKey);
    reverse.set(target, list);
    sources.add(sourceKey);
  }
  return { reverse, sources, ambiguous: ambiguous.sort((a, b) => a.localeCompare(b, "en")) };
}

function equivalentTargetName(
  net: NamedNet,
  netsById: Map<string, NamedNet>,
  netsByName: Map<string, NamedNet>,
  equivalents: NodeMappingInput["equivalents"],
): { name: string; explicit: boolean } | undefined {
  if (!equivalents) return undefined;
  const byIdOrName = equivalents[net.rawId] ?? equivalents[net.name] ?? equivalents[net.name.toLowerCase()];
  if (byIdOrName === undefined || byIdOrName === null) return undefined;
  const target = String(byIdOrName).trim();
  if (!target) return undefined;
  const targetNet = netsById.get(target) ?? netsByName.get(target.toLowerCase());
  if (targetNet) return { name: targetNet.name, explicit: true };
  return { name: target, explicit: true };
}

/**
 * Map a simulated operating point onto MMO nets. Deterministic, side-effect
 * free, never defaults unknown nets to zero.
 */
export function mapOperatingPointToHints(input: NodeMappingInput): NodeMappingResult {
  const nets = toNamedNetList(input.namedNets);
  const netsById = new Map<string, NamedNet>();
  const netsByName = new Map<string, NamedNet>();
  for (const net of nets) {
    if (net.netId !== undefined) netsById.set(String(net.netId), net);
    netsById.set(net.rawId, net);
    netsByName.set(net.name.toLowerCase(), net);
  }

  const { index, currents, ignored, warnings: indexWarnings } = buildVoltageIndex(input);
  const aliasInfo = buildAliasIndex(input.aliases);
  const warnings = [...indexWarnings];
  for (const alias of aliasInfo.ambiguous) {
    warnings.push(`Alias "${alias}" maps to multiple targets and was ignored.`);
  }

  const hierarchy = normalizeHierarchy(input.instancePath);
  const entries: MappedNetEntry[] = [];

  for (const net of nets) {
    const mmoNetName = net.name;
    const base = (status: MappedNetEntry["status"], reason?: string): MappedNetEntry => ({
      mmoNetId: net.rawId,
      ...(net.netId !== undefined ? { netId: net.netId } : {}),
      mmoNetName,
      status,
      ...(reason ? { reason } : {}),
      warnings: [],
    });

    if (!mmoNetName.trim()) {
      entries.push(base("invalid", "empty MMO net name"));
      ignored.push({ name: net.rawId, reason: "empty MMO net name" });
      continue;
    }

    const rawName = mmoNetName.trim();
    const rawKey = canonicalNetKey(rawName);
    if (!rawKey) {
      entries.push(base("invalid", "empty canonical MMO net name"));
      ignored.push({ name: mmoNetName, reason: "empty canonical MMO net name" });
      continue;
    }

    const exportedOverride =
      input.exportedNames?.[net.rawId] ?? input.exportedNames?.[rawName] ?? input.exportedNames?.[rawKey];
    const exportedName = exportedOverride ?? rawName;

    const candidates: Candidate[] = [];
    const seenCandidate = new Set<string>();
    const addCandidate = (
      key: string,
      confidence: number,
      kind: CandidateKind,
      label: string,
    ) => {
      if (!key) return;
      if (seenCandidate.has(key)) {
        // Keep the higher-confidence reason for the same key.
        const existing = candidates.find((c) => c.key === key);
        if (existing && confidence > existing.confidence) {
          existing.confidence = confidence;
          existing.kind = kind;
          existing.label = label;
        }
        return;
      }
      seenCandidate.add(key);
      candidates.push({ key, confidence, kind, label });
    };

    if (exportedOverride !== undefined) {
      const exportedKey = canonicalNetKey(exportedOverride);
      addCandidate(exportedKey, 1, "exact", `explicit export mapping "${exportedOverride}"`);
    } else {
      addCandidate(rawKey, 1, "exact", `exact net "${rawName}"`);
      const sanitized = sanitizeSpiceNetName(rawName);
      addCandidate(canonicalNetKey(sanitized), 0.85, "sanitized", `sanitized net "${sanitized}"`);
    }
    const exportedSanitized = sanitizeSpiceNetName(exportedName);
    if (canonicalNetKey(exportedSanitized) !== canonicalNetKey(exportedName)) {
      addCandidate(canonicalNetKey(exportedSanitized), 0.85, "sanitized", `sanitized exported net "${exportedSanitized}"`);
    }

    if (hierarchy) {
      addCandidate(canonicalNetKey(`${hierarchy}.${exportedName}`), 0.9, "hierarchical", `hierarchical node "${hierarchy}.${exportedName}"`);
      addCandidate(canonicalNetKey(`${hierarchy}.${rawName}`), 0.9, "hierarchical", `hierarchical node "${hierarchy}.${rawName}"`);
      const hierSanitized = sanitizeSpiceNetName(exportedName);
      addCandidate(canonicalNetKey(`${hierarchy}.${hierSanitized}`), 0.85, "hierarchical", `hierarchical node "${hierarchy}.${hierSanitized}"`);
    }

    // Explicit global binding (MMO net id/name → simulated node name).
    const globalBinding =
      input.globals?.[net.rawId] ?? input.globals?.[rawName] ?? input.globals?.[rawKey];
    if (globalBinding !== undefined) {
      const globalKey = canonicalNetKey(globalBinding);
      addCandidate(globalKey, 0.9, "alias", `global binding "${globalBinding}"`);
    }

    // Collapse equivalents: follow one level to the canonical net name.
    const eq = equivalentTargetName(net, netsById, netsByName, input.equivalents);
    if (eq) {
      const eqKey = canonicalNetKey(eq.name);
      addCandidate(eqKey, 0.85, "alias", `equivalent net "${eq.name}"`);
      const eqSanitized = sanitizeSpiceNetName(eq.name);
      addCandidate(canonicalNetKey(eqSanitized), 0.85, "sanitized", `equivalent sanitized net "${eqSanitized}"`);
      if (hierarchy) {
        addCandidate(canonicalNetKey(`${hierarchy}.${eq.name}`), 0.85, "hierarchical", `equivalent hierarchical net "${hierarchy}.${eq.name}"`);
      }
    }

    // Reverse user aliases: simulator/exported name → this MMO net.
    for (const aliasSource of aliasInfo.reverse.get(rawKey) ?? []) {
      addCandidate(aliasSource, 0.85, "alias", `user alias "${aliasSource}"`);
    }
    if (rawKey !== canonicalNetKey(exportedName)) {
      for (const aliasSource of aliasInfo.reverse.get(canonicalNetKey(exportedName)) ?? []) {
        addCandidate(aliasSource, 0.85, "alias", `user alias "${aliasSource}"`);
      }
    }

    // Resolve candidates against the simulated voltage index.
    interface Resolved {
      candidate: Candidate;
      vector?: VoltageVector;
      reference?: boolean;
    }
    const resolved: Resolved[] = [];
    const conflictDetails: string[] = [];

    for (const candidate of candidates) {
      if (candidate.key === "0") {
        resolved.push({ candidate, reference: true });
        continue;
      }
      const hit = index.get(candidate.key);
      if (!hit) continue;
      if (hit.conflict) {
        conflictDetails.push(`conflicting vectors ${hit.conflictNames.join(", ")} for "${candidate.key}"`);
        continue;
      }
      const vector = hit.vectors[0];
      resolved.push({ candidate, vector });
    }

    if (resolved.length === 0) {
      if (conflictDetails.length > 0) {
        entries.push({
          ...base("conflicting", conflictDetails.join("; ")),
          exportedName,
          warnings: conflictDetails,
        });
        ignored.push({ name: mmoNetName, reason: conflictDetails.join("; ") });
      } else {
        const entry = base("missing", "no exact simulation vector match");
        entry.exportedName = exportedName;
        entry.canonicalKey = rawKey;
        entries.push(entry);
      }
      continue;
    }

    const withValues = resolved.map((r) => ({
      ...r,
      voltage: r.reference ? 0 : r.vector!.voltage,
    }));

    // Distinct voltages across candidates mean two different simulator nodes
    // matched this MMO net — ambiguous, exclude rather than guess.
    const first = withValues[0];
    const conflict = withValues.some((r) => !sameVoltage(r.voltage, first.voltage));
    if (conflict) {
      const names = withValues
        .map((r) => r.reference ? "0 (reference)" : `${r.vector!.rawName} (${r.candidate.label})`)
        .join(", ");
      const reason = `ambiguous simulation node match: ${names}`;
      entries.push({
        ...base("ambiguous", reason),
        exportedName,
        warnings: [reason],
      });
      ignored.push({ name: mmoNetName, reason });
      continue;
    }

    withValues.sort((a, b) => {
      if (b.candidate.confidence !== a.candidate.confidence) return b.candidate.confidence - a.candidate.confidence;
      const ar = a.reference ? 0 : 1;
      const br = b.reference ? 0 : 1;
      if (ar !== br) return br - ar;
      return a.candidate.key.localeCompare(b.candidate.key, "en");
    });
    const chosen = withValues[0];
    const entryWarnings: string[] = [];
    if (withValues.length > 1) {
      entryWarnings.push(
        `multiple exact matches with the same voltage: ${withValues.map((r) => r.reference ? "0" : r.vector!.rawName).join(", ")}`,
      );
    }
    if (chosen.candidate.kind !== "exact") {
      entryWarnings.push(`mapped via ${chosen.candidate.label}`);
    }

    const entry: MappedNetEntry = {
      ...base(chosen.reference ? "reference" : "mapped", chosen.reference ? "SPICE node 0 (reference)" : undefined),
      exportedName,
      canonicalKey: chosen.candidate.key,
      ...(chosen.vector?.rawName ? { vectorName: chosen.vector.rawName } : {}),
      voltage: chosen.voltage,
      confidence: chosen.candidate.confidence,
      warnings: entryWarnings,
    };
    entries.push(entry);
  }

  // Build hints keyed by MMO net name. Two different MMO net ids with the same
  // name and different voltages are ambiguous — exclude the hint.
  const hintsByName = new Map<string, { voltage: number; confidence: number; warnings: string[] }>();
  const conflictingNames = new Set<string>();
  for (const entry of entries) {
    if (entry.status !== "mapped" && entry.status !== "reference") continue;
    if (entry.voltage === undefined || entry.confidence === undefined) continue;
    const name = entry.mmoNetName;
    const existing = hintsByName.get(name);
    if (!existing) {
      hintsByName.set(name, {
        voltage: entry.voltage,
        confidence: entry.confidence,
        warnings: [...entry.warnings],
      });
    } else if (sameVoltage(existing.voltage, entry.voltage)) {
      existing.confidence = Math.max(existing.confidence, entry.confidence);
      existing.warnings.push(...entry.warnings);
    } else {
      conflictingNames.add(name);
    }
  }
  for (const name of conflictingNames) {
    hintsByName.delete(name);
    const reason = "conflicting voltages mapped to the same MMO net name";
    warnings.push(`Net "${name}": ${reason}`);
    ignored.push({ name, reason });
    for (const entry of entries) {
      if (entry.mmoNetName === name && (entry.status === "mapped" || entry.status === "reference")) {
        entry.status = "conflicting";
        entry.reason = reason;
        delete entry.voltage;
        delete entry.confidence;
        entry.warnings.push(reason);
      }
    }
  }

  const hints: Record<string, ElectricalNodeHint> = {};
  for (const [name, hint] of [...hintsByName.entries()].sort((a, b) => a[0].localeCompare(b[0], "en"))) {
    const warningsList = [...new Set(hint.warnings)];
    hints[name] = {
      voltage: hint.voltage,
      confidence: hint.confidence,
      ...(warningsList.length > 0 ? { warnings: warningsList } : {}),
    };
  }

  const mappedCount = Object.keys(hints).length;
  const values = Object.values(hints).map((h) => h.voltage);
  const referenceVoltage = entries.some((e) => e.status === "reference") || entries.some((e) => e.canonicalKey === "0")
    ? 0
    : undefined;
  const supplyVoltage = values.length > 0 ? Math.max(...values) : undefined;

  return {
    hints,
    deviceCurrents: currents,
    entries,
    mappedCount,
    totalCount: nets.length,
    warnings,
    ignored,
    ...(referenceVoltage !== undefined ? { referenceVoltage } : {}),
    ...(supplyVoltage !== undefined ? { supplyVoltage } : {}),
  };
}
