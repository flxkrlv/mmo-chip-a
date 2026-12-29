/**
 * SubcircuitPicker — left panel listing all .subckt blocks from the netlist,
 * the full netlist, and AI-generated subcircuit fragments.
 *
 * Clicking a subcircuit selects it as the DUT and loads its netlist
 * into the directive editor.
 */

import { useMemo } from "react";
import { extractDeviceNames } from "../../lib/simulation/findingsToSubcircuits";

export type SubcircuitEntry = {
  name: string;
  /** Lines of the .subckt ... .ends block */
  netlist: string;
  /** Number of devices inside */
  deviceCount: number;
  source: "netlist" | "ai" | "manual";
  /** Instance names of devices in this subcircuit (for schematic filtering). */
  deviceNames?: string[];
};

type Props = {
  subcircuits: SubcircuitEntry[];
  selected: string | null;
  onSelect: (name: string | null) => void;
};

type OpenBlock = { name: string; lines: string[] };

const SUBCKT_RE = /^(\.?subckt)\b\s+(\S+)/i;
const ENDS_RE = /^(\.?ends)(?:\s+(\S+))?\s*$/i;

function isSkippable(line: string): boolean {
  const t = line.trim();
  return !t || t.startsWith("*") || t.startsWith("//");
}

/**
 * Parse .subckt blocks from a full SPICE/Spectre netlist.
 *
 * Handles SPICE `.subckt/.ends`, native Spectre `subckt/ends`, mixed case,
 * named and unnamed `ends`, and nested blocks. A block ends only on a matching
 * named `ends` (when the name is given) or on the next unnamed `ends`.
 */
export function parseSubcircuits(netlist: string): SubcircuitEntry[] {
  const entries: SubcircuitEntry[] = [];
  const stack: OpenBlock[] = [];

  const close = (open: OpenBlock, endLine: string) => {
    const lines = [...open.lines, endLine];
    const joined = lines.join("\n");
    entries.push({
      name: open.name,
      netlist: joined,
      deviceCount: lines.filter((l) => {
        const t = l.trim().toUpperCase();
        return !t.startsWith(".") && !t.startsWith("*") && !t.startsWith("//") && t.length > 0;
      }).length,
      source: "netlist",
      deviceNames: extractDeviceNames(joined),
    });
  };

  for (const line of netlist.split(/\r?\n/)) {
    const trimmed = line.trim();
    const start = SUBCKT_RE.exec(trimmed);
    if (start) {
      stack.push({ name: start[2] ?? "unknown", lines: [line] });
      continue;
    }
    if (stack.length === 0) continue;
    const end = ENDS_RE.exec(trimmed);
    if (end) {
      const endName = end[2];
      let index = stack.length - 1;
      if (endName) {
        for (let i = stack.length - 1; i >= 0; i--) {
          if (stack[i].name.toLowerCase() === endName.toLowerCase()) {
            index = i;
            break;
          }
        }
      }
      while (stack.length - 1 > index) {
        const inner = stack.pop()!;
        close(inner, `ends ${inner.name}`);
      }
      close(stack.pop()!, line);
      continue;
    }
    for (const open of stack) open.lines.push(line);
  }

  // Unterminated blocks are still shown (e.g. while the user is editing).
  while (stack.length > 0) {
    const open = stack.pop()!;
    const joined = open.lines.join("\n");
    entries.push({
      name: open.name,
      netlist: joined,
      deviceCount: open.lines.filter((l) => {
        const t = l.trim().toUpperCase();
        return !t.startsWith(".") && !t.startsWith("*") && !t.startsWith("//") && t.length > 0;
      }).length,
      source: "netlist",
      deviceNames: extractDeviceNames(joined),
    });
  }

  return entries;
}

/** Names of subcircuits instantiated by `text` (X lines with a known child). */
function instantiatedSubcircuits(text: string, names: Set<string>): Set<string> {
  const found = new Set<string>();
  let inControl = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^\.control\b/i.test(line)) { inControl = true; continue; }
    if (/^\.endc\b/i.test(line)) { inControl = false; continue; }
    if (inControl || isSkippable(line)) continue;
    if (/^ends?\b/i.test(line) || /^\.(subckt|model)\b/i.test(line)) continue;
    if (!/^x/i.test(line)) continue;
    // X instances: Xname n1 n2 ... subcktName [p=...], or parenthesised
    // Spectre form Xname (n1 n2) subcktName. Compare whole tokens only.
    const tokens = line
      .replace(/[()]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .split(" ");
    for (const token of tokens.slice(1)) {
      const clean = token.replace(/^\\/, "");
      if (names.has(clean.toLowerCase())) found.add(clean.toLowerCase());
    }
  }
  return found;
}

/**
 * Filter out the top-level module.
 *
 * The top module is the subcircuit that no other netlist subcircuit (or
 * top-level X line) instantiates. If instantiation evidence is absent or
 * ambiguous, keep the historical rule: the last netlist subcircuit is the
 * top-level module. AI/manual entries are never removed.
 */
export function filterTopLevel(entries: SubcircuitEntry[]): SubcircuitEntry[] {
  const netlist = entries.filter((e) => e.source === "netlist");
  if (entries.length <= 1 || netlist.length === 0) return entries;

  const names = new Set(netlist.map((e) => e.name.toLowerCase()));
  const referenced = new Set<string>();
  for (const entry of netlist) {
    // Nested declarations are not instantiations.
    const body = entry.netlist
      .split(/\r?\n/)
      .filter((l) => !SUBCKT_RE.test(l.trim()) && !ENDS_RE.test(l.trim()))
      .join("\n");
    for (const name of instantiatedSubcircuits(body, names)) referenced.add(name);
  }
  const topCandidates = netlist.filter((e) => !referenced.has(e.name.toLowerCase()));
  let removeName: string | undefined;
  if (topCandidates.length === 1) {
    removeName = topCandidates[0].name;
  } else {
    // Preserve legacy behavior for ambiguous/flat collections: remove last
    // netlist entry (matching by object identity, not index in mixed array).
    removeName = undefined;
    const last = netlist[netlist.length - 1];
    return entries.filter((e) => e !== last);
  }
  return entries.filter((e) => !(e.source === "netlist" && e.name.toLowerCase() === removeName!.toLowerCase()));
}

export function SubcircuitPicker({ subcircuits, selected, onSelect }: Props) {
  const grouped = useMemo(() => {
    const bySource: Record<string, SubcircuitEntry[]> = {
      netlist: [],
      ai: [],
      manual: [],
    };
    for (const s of subcircuits) {
      (bySource[s.source] ?? bySource.netlist).push(s);
    }
    return bySource;
  }, [subcircuits]);

  const totalDevices = subcircuits.reduce((sum, s) => sum + s.deviceCount, 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2, overflow: "auto", flex: 1 }}>
      {/* Full netlist option */}
      <div
        onClick={() => onSelect(null)}
        style={{
          padding: "6px 10px",
          cursor: "pointer",
          fontSize: 11,
          background: selected === null ? "var(--l1, #1a1a2e)" : "transparent",
          borderLeft: selected === null ? "2px solid var(--accent, #4a9eff)" : "2px solid transparent",
          color: "var(--ink, #ccc)",
        }}
      >
        <div style={{ fontWeight: 600 }}>Full Netlist</div>
        <div style={{ fontSize: 10, color: "var(--ink3, #666)" }}>
          {subcircuits.length} subcircuits · {totalDevices} devices
        </div>
      </div>

      {grouped.netlist.length > 0 && (
        <GroupSection title="From Netlist" entries={grouped.netlist} selected={selected} onSelect={onSelect} />
      )}
      {grouped.ai.length > 0 && (
        <GroupSection title="AI Hypotheses" entries={grouped.ai} selected={selected} onSelect={onSelect} />
      )}
      {grouped.manual.length > 0 && (
        <GroupSection title="Manual" entries={grouped.manual} selected={selected} onSelect={onSelect} />
      )}

      {subcircuits.length === 0 && (
        <div style={{ padding: 12, fontSize: 11, color: "var(--ink3, #666)", textAlign: "center" }}>
          No .subckt blocks found. Load a netlist first.
        </div>
      )}
    </div>
  );
}

function GroupSection({
  title,
  entries,
  selected,
  onSelect,
}: {
  title: string;
  entries: SubcircuitEntry[];
  selected: string | null;
  onSelect: (name: string) => void;
}) {
  return (
    <div>
      <div
        style={{
          fontSize: 9,
          fontWeight: 600,
          textTransform: "uppercase",
          letterSpacing: 0.5,
          color: "var(--ink3, #666)",
          padding: "8px 10px 2px",
        }}
      >
        {title}
      </div>
      {entries.map((entry) => (
        <div
          key={entry.name}
          onClick={() => onSelect(entry.name)}
          style={{
            padding: "5px 10px",
            cursor: "pointer",
            fontSize: 11,
            fontFamily: "var(--font-mono, monospace)",
            background: selected === entry.name ? "var(--l1, #1a1a2e)" : "transparent",
            borderLeft: selected === entry.name
              ? "2px solid var(--accent, #4a9eff)"
              : "2px solid transparent",
            color: "var(--ink, #ccc)",
          }}
        >
          <div style={{ fontWeight: 500 }}>{entry.name}</div>
          <div style={{ fontSize: 10, color: "var(--ink3, #666)" }}>
            {entry.deviceCount} devices
          </div>
        </div>
      ))}
    </div>
  );
}
