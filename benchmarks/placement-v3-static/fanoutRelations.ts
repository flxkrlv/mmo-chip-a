/**
 * Independent fanout-aware OP relation model for Gate D2 evidence.
 *
 * The historical model in benchmarks/supply-layout-v2/independent.ts skips
 * every non-rail net with more than 8 members and has no terminal-role
 * filter. That model is kept frozen and is still evaluated separately so old
 * and new methodology are published side by side.
 *
 * This model:
 *  - never drops a structurally important relation only because fanout > 8;
 *    above 12 members it compares each device with a bounded set of nearest
 *    potential neighbours (K = 4, deterministic tie-break);
 *  - rejects G-G / B-B / bulk-only ties and same-role conduction ties;
 *  - keeps D-S / C-E / A-K / PLUS-MINUS and contextual control-conduction
 *    evidence (diode-connected or transistor bias/feedback).
 *
 * It returns the same shape as buildOpRelationModel so the existing
 * evaluateOpRelations() checker can be used unchanged.
 */
import {
  type CircuitModel,
  type ElectricalLayoutHints,
  deviceKey,
} from "netlistdraw";
import { canonicalNet } from "../supply-layout-v2/independent";
import { normalizeRails, type CircuitExpectation } from "../supply-layout-v2/expectations";

interface DeviceRef {
  key: string;
  kind: string;
  terminals: Array<{ name: string; netId: number }>;
  domain?: string;
}

interface OpRelation {
  category: "local-orientation" | "branch-order" | "group-order";
  id: string;
  devices: string[];
  nets: number[];
  domain: string;
  expected: string;
  high: string;
  low: string;
}

const deadband = (a: number, b: number) => Math.max(1e-4, Math.max(Math.abs(a), Math.abs(b)) * 1e-4);
const naturalCompare = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

function principalPair(kind: string, terminals: Array<{ name: string }>): [string, string] | undefined {
  switch (kind) {
    case "mos":
    case "jfet_n":
    case "jfet_p":
      return ["D", "S"];
    case "bjt_npn":
    case "bjt_pnp":
      return ["C", "E"];
    case "resistor":
    case "capacitor":
    case "inductor":
    case "voltage_source":
    case "current_source":
      return ["PLUS", "MINUS"];
    case "diode":
    case "zener":
    case "schottky": {
      const names = new Set(terminals.map((t) => t.name.toUpperCase()));
      return names.has("A") || names.has("K") ? ["A", "K"] : ["PLUS", "MINUS"];
    }
    default:
      return undefined;
  }
}

function netDomain(netId: number, name: string, railsByDomain: Map<string, Set<string>>): string | undefined {
  const lower = canonicalNet(name);
  for (const [domain, names] of railsByDomain) if (names.has(lower)) return domain;
  return undefined;
}

function roleOf(kind: string, terminal: string): { role: "control" | "bulk" | "conduction" | "other"; token: string } {
  const up = terminal.toUpperCase();
  if (kind === "mos" || kind === "jfet_n" || kind === "jfet_p") {
    if (up === "G") return { role: "control", token: up };
    if (up === "B") return { role: "bulk", token: up };
    if (up === "D" || up === "S") return { role: "conduction", token: up };
    return { role: "other", token: up };
  }
  if (kind === "bjt_npn" || kind === "bjt_pnp") {
    if (up === "B") return { role: "control", token: up };
    if (up === "C" || up === "E") return { role: "conduction", token: up };
    return { role: "other", token: up };
  }
  if (kind === "diode" || kind === "zener" || kind === "schottky") {
    if (up === "A" || up === "K" || up === "PLUS" || up === "MINUS") {
      return { role: "conduction", token: up === "PLUS" ? "A" : up === "MINUS" ? "K" : up };
    }
    return { role: "other", token: up };
  }
  if (kind === "resistor" || kind === "capacitor" || kind === "inductor"
    || kind === "voltage_source" || kind === "current_source") {
    if (up === "PLUS" || up === "MINUS") return { role: "conduction", token: up };
    return { role: "other", token: up };
  }
  return { role: "other", token: up };
}

function diodeConnected(dev: DeviceRef): boolean {
  const kind = dev.kind;
  const ctrl = kind === "mos" || kind === "jfet_n" || kind === "jfet_p" ? "G"
    : kind === "bjt_npn" || kind === "bjt_pnp" ? "B" : undefined;
  if (!ctrl) return false;
  const ctrlNet = dev.terminals.find((t) => t.name.toUpperCase() === ctrl)?.netId;
  if (ctrlNet === undefined || ctrlNet < 0) return false;
  const cond = dev.terminals.filter((t) => {
    const up = t.name.toUpperCase();
    const role = roleOf(kind, up);
    return role.role === "conduction" && t.netId === ctrlNet;
  });
  return cond.length > 0;
}

const CONTROL_KINDS = new Set(["mos", "jfet_n", "jfet_p", "bjt_npn", "bjt_pnp"]);

function pairRoleAllowed(
  a: DeviceRef,
  termsA: string[],
  b: DeviceRef,
  termsB: string[],
): { ok: boolean; reason?: string } {
  const rolesA = termsA.map((t) => roleOf(a.kind, t)).filter((r) => r.role !== "bulk");
  const rolesB = termsB.map((t) => roleOf(b.kind, t)).filter((r) => r.role !== "bulk");
  if (!rolesA.length || !rolesB.length) return { ok: false, reason: "bulk-only" };
  const aControl = rolesA.filter((r) => r.role === "control");
  const bControl = rolesB.filter((r) => r.role === "control");
  const aCond = rolesA.filter((r) => r.role === "conduction");
  const bCond = rolesB.filter((r) => r.role === "conduction");
  const aOther = rolesA.some((r) => r.role === "other");
  const bOther = rolesB.some((r) => r.role === "other");
  if (aControl.length && !aCond.length && bControl.length && !bCond.length) {
    return { ok: false, reason: "control-control" };
  }
  if (aCond.length && bCond.length) {
    const different = aCond.some((ra) => bCond.some((rb) => ra.token !== rb.token));
    return different ? { ok: true } : { ok: false, reason: "same-conduction-role" };
  }
  const controlToConduction = (ctrl: DeviceRef, cond: DeviceRef, condRoles: typeof aCond): boolean => {
    const contextual = condRoles.some((r) =>
      r.token === "D" || r.token === "C" || r.token === "A" || r.token === "PLUS");
    if (!contextual) return false;
    if (diodeConnected(cond)) return true;
    return CONTROL_KINDS.has(ctrl.kind);
  };
  if (aControl.length && bCond.length) {
    return controlToConduction(a, b, bCond) ? { ok: true } : { ok: false, reason: "control-conduction-unproven" };
  }
  if (bControl.length && aCond.length) {
    return controlToConduction(b, a, aCond) ? { ok: true } : { ok: false, reason: "control-conduction-unproven" };
  }
  if (aOther || bOther) return { ok: false, reason: "irrelevant-terminal" };
  return { ok: false, reason: "no-conduction-role" };
}

export interface FanoutModelStats {
  highFanoutNets: Array<{ net: number; name: string; members: number; pairsCompared: number; bounded: boolean }>;
}

export function buildFanoutAwareOpRelationModel(
  circuit: CircuitModel,
  hints: ElectricalLayoutHints | null,
  expectation: CircuitExpectation,
): {
  relations: OpRelation[];
  exclusions: Record<string, number>;
  devicePotentials: Map<string, { v: number; confidence: number }>;
  voltsByNet: Map<number, number>;
  fanoutStats: FanoutModelStats;
} {
  const exclusions: Record<string, number> = {
    "hints-unavailable": 0,
    "unmapped-terminal": 0,
    "same-net": 0,
    "equal-potentials": 0,
    "domain-mismatch": 0,
    "structural-pair": 0,
    "group-not-disjoint": 0,
    "non-principal-device": 0,
    "role-rejected": 0,
    "fanout-bounded-nets": 0,
  };
  const fanoutStats: FanoutModelStats = { highFanoutNets: [] };
  if (!hints || Object.keys(hints.nodes ?? {}).length === 0) {
    return {
      relations: [],
      exclusions,
      devicePotentials: new Map(),
      voltsByNet: new Map(),
      fanoutStats,
    };
  }
  const canonicalHints = new Map<string, { voltage: number; confidence: number }>();
  for (const [name, hint] of Object.entries(hints.nodes)) {
    if (!Number.isFinite(hint.voltage)) continue;
    canonicalHints.set(canonicalNet(name), {
      voltage: hint.voltage,
      confidence: hint.confidence ?? 1,
    });
  }
  const nodeVoltages = new Map<number, { voltage: number; confidence: number }>();
  for (const [netId, name] of circuit.namedNets) {
    const hint = canonicalHints.get(canonicalNet(name));
    if (hint) nodeVoltages.set(netId, hint);
  }
  const { flat, byDomain } = normalizeRails(expectation.rails);
  const railsByDomain = new Map<string, Set<string>>();
  if (Object.keys(byDomain).length) {
    for (const [domain, rails] of Object.entries(byDomain)) {
      const set = new Set<string>();
      for (const list of [rails.top, rails.bottom, rails.reference]) {
        for (const name of list ?? []) set.add(canonicalNet(name));
      }
      railsByDomain.set(domain, set);
    }
  }
  const nameToNet = new Map<string, number>();
  for (const [id, name] of circuit.namedNets) nameToNet.set(canonicalNet(name), id);
  const railNetIds = new Set<number>();
  for (const rails of [flat, ...Object.values(byDomain)]) {
    for (const name of [...(rails.top ?? []), ...(rails.bottom ?? []), ...(rails.reference ?? [])]) {
      const id = nameToNet.get(canonicalNet(name));
      if (id !== undefined) railNetIds.add(id);
    }
  }
  // Domains start from the rails a device touches, then propagate across
  // non-rail signal nets only. Shared rails are never traversed, so analog
  // and digital domains that share 0/GND remain separate.
  const devices: DeviceRef[] = circuit.devices.map((d) => {
    const key = deviceKey(d);
    let domain: string | undefined;
    for (const t of d.terminals) {
      if (t.netId < 0) continue;
      const name = circuit.namedNets.get(t.netId) ?? "";
      if (Object.keys(byDomain).length) {
        const found = netDomain(t.netId, name, railsByDomain);
        if (found) {
          domain = domain ?? found;
        }
      } else {
        for (const nameExp of [...(flat.top ?? []), ...(flat.bottom ?? []), ...(flat.reference ?? [])]) {
          if (canonicalNet(nameExp) === canonicalNet(name)) domain = domain ?? expectation.domains?.[0] ?? "main";
        }
      }
    }
    return { key, kind: d.kind, terminals: d.terminals, domain };
  });
  const deviceByKey = new Map(devices.map((d) => [d.key, d]));
  if (Object.keys(byDomain).length) {
    const nonRailAdjacency = new Map<string, Set<string>>();
    for (const dev of devices) nonRailAdjacency.set(dev.key, new Set());
    const netMembers = new Map<number, string[]>();
    for (const dev of devices) {
      for (const t of dev.terminals) {
        if (t.netId < 0 || railNetIds.has(t.netId)) continue;
        const list = netMembers.get(t.netId) ?? [];
        if (!list.includes(dev.key)) list.push(dev.key);
        netMembers.set(t.netId, list);
      }
    }
    for (const members of netMembers.values()) {
      if (members.length < 2 || members.length > 40) continue;
      for (let i = 0; i < members.length; i++) for (let j = i + 1; j < members.length; j++) {
        nonRailAdjacency.get(members[i])!.add(members[j]);
        nonRailAdjacency.get(members[j])!.add(members[i]);
      }
    }
    const queue = devices
      .filter((d) => d.domain !== undefined)
      .map((d) => d.key)
      .sort(naturalCompare);
    for (let head = 0; head < queue.length; head++) {
      const key = queue[head];
      const domain = deviceByKey.get(key)!.domain!;
      const neighbors = [...(nonRailAdjacency.get(key) ?? [])].sort(naturalCompare);
      for (const next of neighbors) {
        const target = deviceByKey.get(next)!;
        if (target.domain !== undefined) continue;
        target.domain = domain;
        queue.push(next);
      }
    }
  }
  for (const dev of devices) {
    if (!dev.domain) dev.domain = expectation.domains?.[0] ?? "main";
  }
  const domainByDevice = new Map(devices.map((d) => [d.key, d.domain ?? expectation.domains?.[0] ?? "main"]));
  const devicePotentials = new Map<string, { v: number; confidence: number }>();
  for (const dev of devices) {
    const pair = principalPair(dev.kind, dev.terminals);
    if (!pair) {
      exclusions["non-principal-device"]++;
      continue;
    }
    const t1 = dev.terminals.find((t) => t.name.toUpperCase() === pair[0]);
    const t2 = dev.terminals.find((t) => t.name.toUpperCase() === pair[1]);
    const v1 = t1 ? nodeVoltages.get(t1.netId) : undefined;
    const v2 = t2 ? nodeVoltages.get(t2.netId) : undefined;
    if (!v1 || !v2 || v1.confidence < 0.5 || v2.confidence < 0.5) {
      exclusions["unmapped-terminal"]++;
      continue;
    }
    devicePotentials.set(dev.key, {
      v: (v1.voltage + v2.voltage) / 2,
      confidence: Math.min(v1.confidence, v2.confidence),
    });
  }
  const relations: OpRelation[] = [];
  const structuralPairs = new Set<string>();
  for (const structure of expectation.structures ?? []) {
    if (structure.kind === "differential-pair" || structure.kind === "current-mirror") {
      const keys = structure.members;
      for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) {
        structuralPairs.add(keys[i] < keys[j] ? `${keys[i]}|${keys[j]}` : `${keys[j]}|${keys[i]}`);
      }
    }
  }
  for (const dev of devices) {
    const pair = principalPair(dev.kind, dev.terminals);
    if (!pair) continue;
    const t1 = dev.terminals.find((t) => t.name.toUpperCase() === pair[0]);
    const t2 = dev.terminals.find((t) => t.name.toUpperCase() === pair[1]);
    if (!t1 || !t2) continue;
    if (t1.netId === t2.netId) {
      exclusions["same-net"]++;
      continue;
    }
    const v1 = nodeVoltages.get(t1.netId);
    const v2 = nodeVoltages.get(t2.netId);
    if (!v1 || !v2 || v1.confidence < 0.5 || v2.confidence < 0.5) continue;
    const diff = v1.voltage - v2.voltage;
    if (Math.abs(diff) <= deadband(v1.voltage, v2.voltage)) {
      exclusions["equal-potentials"]++;
      continue;
    }
    const highTerm = diff > 0 ? t1.name : t2.name;
    const lowTerm = diff > 0 ? t2.name : t1.name;
    relations.push({
      category: "local-orientation",
      id: `local:${dev.key}`,
      devices: [dev.key],
      nets: [t1.netId, t2.netId],
      domain: dev.domain ?? expectation.domains?.[0] ?? "main",
      expected: `${highTerm} above ${lowTerm}`,
      high: highTerm,
      low: lowTerm,
    });
  }
  const netMembers = new Map<number, Array<{ key: string; terminals: string[] }>>();
  for (const dev of devices) {
    for (const t of dev.terminals) {
      if (t.netId < 0 || railNetIds.has(t.netId)) continue;
      const list = netMembers.get(t.netId) ?? [];
      let entry = list.find((x) => x.key === dev.key);
      if (!entry) {
        entry = { key: dev.key, terminals: [] };
        list.push(entry);
      }
      const up = t.name.toUpperCase();
      if (!entry.terminals.includes(up)) entry.terminals.push(up);
      netMembers.set(t.netId, list);
    }
  }
  const seenPairs = new Set<string>();
  for (const [net, members] of netMembers) {
    if (members.length < 2) continue;
    const entry = (a: { key: string; terminals: string[] }, b: { key: string; terminals: string[] }) => {
      const ka = a.key, kb = b.key;
      if (ka === kb) return;
      const pairKey = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      if (seenPairs.has(pairKey)) return;
      seenPairs.add(pairKey);
      const da = domainByDevice.get(ka);
      const db = domainByDevice.get(kb);
      if (da !== db) {
        exclusions["domain-mismatch"]++;
        return;
      }
      if (structuralPairs.has(pairKey)) {
        exclusions["structural-pair"]++;
        return;
      }
      const pa = devicePotentials.get(ka);
      const pb = devicePotentials.get(kb);
      if (!pa || !pb) {
        exclusions["unmapped-terminal"]++;
        return;
      }
      const devA = deviceByKey.get(ka)!;
      const devB = deviceByKey.get(kb)!;
      const role = pairRoleAllowed(devA, a.terminals, devB, b.terminals);
      if (!role.ok) {
        exclusions["role-rejected"]++;
        return;
      }
      if (Math.abs(pa.v - pb.v) <= deadband(pa.v, pb.v)) {
        exclusions["equal-potentials"]++;
        return;
      }
      const upper = pa.v > pb.v ? ka : kb;
      const lower = upper === ka ? kb : ka;
      relations.push({
        category: "branch-order",
        id: `branch:${upper}>${lower}`,
        devices: [upper, lower],
        nets: [net],
        domain: da,
        expected: `${upper} above ${lower}`,
        high: upper,
        low: lower,
      });
    };
    if (members.length <= 12) {
      const sorted = [...members].sort((x, y) => naturalCompare(x.key, y.key));
      const before = seenPairs.size;
      for (let i = 0; i < sorted.length; i++) {
        for (let j = i + 1; j < sorted.length; j++) entry(sorted[i], sorted[j]);
      }
      const compared = seenPairs.size - before;
      if (members.length >= 8) {
        fanoutStats.highFanoutNets.push({
          net,
          name: circuit.namedNets.get(net) ?? `net${net}`,
          members: members.length,
          pairsCompared: compared,
          bounded: false,
        });
      }
    } else {
      exclusions["fanout-bounded-nets"]++;
      const K = 4;
      const SCAN = 32;
      const before = seenPairs.size;
      const sorted = [...members].sort((x, y) => naturalCompare(x.key, y.key));
      for (const a of sorted) {
        const pa = devicePotentials.get(a.key);
        if (!pa) continue;
        const devA = deviceByKey.get(a.key)!;
        const ordered = sorted
          .filter((b) => b.key !== a.key && devicePotentials.has(b.key))
          .sort((b, c) => {
            const pb = devicePotentials.get(b.key)!;
            const pc = devicePotentials.get(c.key)!;
            return Math.abs(pa.v - pb.v) - Math.abs(pa.v - pc.v)
              || naturalCompare(b.key, c.key);
          });
        let taken = 0;
        for (const b of ordered.slice(0, SCAN)) {
          if (taken >= K) break;
          const devB = deviceByKey.get(b.key)!;
          if (!pairRoleAllowed(devA, a.terminals, devB, b.terminals).ok) continue;
          const first = naturalCompare(a.key, b.key) <= 0 ? a : b;
          const second = first === a ? b : a;
          const pairKey = first.key < second.key ? `${first.key}|${second.key}` : `${second.key}|${first.key}`;
          if (seenPairs.has(pairKey)) continue;
          const da = domainByDevice.get(first.key);
          const db = domainByDevice.get(second.key);
          if (da !== db) {
            exclusions["domain-mismatch"]++;
            // Still mark as compared? Count only actual evaluation reads.
            seenPairs.add(pairKey);
            continue;
          }
          if (structuralPairs.has(pairKey)) {
            exclusions["structural-pair"]++;
            seenPairs.add(pairKey);
            continue;
          }
          const pFirst = devicePotentials.get(first.key);
          const pSecond = devicePotentials.get(second.key);
          if (!pFirst || !pSecond) {
            exclusions["unmapped-terminal"]++;
            seenPairs.add(pairKey);
            continue;
          }
          seenPairs.add(pairKey);
          if (Math.abs(pFirst.v - pSecond.v) <= deadband(pFirst.v, pSecond.v)) {
            exclusions["equal-potentials"]++;
            taken++;
            continue;
          }
          const upper = pFirst.v > pSecond.v ? first.key : second.key;
          const lower = upper === first.key ? second.key : first.key;
          relations.push({
            category: "branch-order",
            id: `branch:${upper}>${lower}`,
            devices: [upper, lower],
            nets: [net],
            domain: da,
            expected: `${upper} above ${lower}`,
            high: upper,
            low: lower,
          });
          taken++;
        }
      }
      fanoutStats.highFanoutNets.push({
        net,
        name: circuit.namedNets.get(net) ?? `net${net}`,
        members: members.length,
        pairsCompared: seenPairs.size - before,
        bounded: true,
      });
    }
  }
  const groups = (expectation.structures ?? []).filter((s) => s.members.length >= 2);
  for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) {
    const ga = groups[i];
    const gb = groups[j];
    const overlap = ga.members.some((k) => gb.members.includes(k));
    if (overlap) {
      exclusions["group-not-disjoint"]++;
      continue;
    }
    const doms = new Set([...ga.members, ...gb.members].map((k) => domainByDevice.get(k)));
    if (doms.size !== 1) {
      exclusions["domain-mismatch"]++;
      continue;
    }
    const potentials = (group: { members: string[] }) => {
      const values = group.members.map((k) => devicePotentials.get(k)).filter(Boolean) as Array<{ v: number; confidence: number }>;
      if (values.length !== group.members.length) return undefined;
      return {
        v: values.reduce((sum, x) => sum + x.v, 0) / values.length,
        confidence: Math.min(...values.map((x) => x.confidence)),
      };
    };
    const pa = potentials(ga);
    const pb = potentials(gb);
    if (!pa || !pb) {
      exclusions["unmapped-terminal"]++;
      continue;
    }
    if (Math.abs(pa.v - pb.v) <= deadband(pa.v, pb.v)) {
      exclusions["equal-potentials"]++;
      continue;
    }
    const high = pa.v > pb.v ? ga : gb;
    const low = high === ga ? gb : ga;
    relations.push({
      category: "group-order",
      id: `group:${high.kind}:${high.members.join(",")}>${low.kind}:${low.members.join(",")}`,
      devices: [...high.members, ...low.members],
      nets: [],
      domain: [...doms][0] ?? "main",
      expected: `${high.kind} group above ${low.kind} group`,
      high: high.members.join(","),
      low: low.members.join(","),
    });
  }
  return {
    relations,
    exclusions,
    devicePotentials,
    voltsByNet: new Map([...nodeVoltages.entries()].map(([id, value]) => [id, value.voltage])),
    fanoutStats,
  };
}
