import { Fragment, useCallback, useState, useRef, useEffect } from "react";
import type { SpiceDialect, LvsRawResult, LvsEngine, LvsCombinedResult, VygesEvent } from "shared";
import type { LvsEngineResult } from "shared";
import { compareNetlists, saveLvsSnapshot } from "../../api/lvs";
import { Ic } from "../../icons";

// ── localStorage helpers (split position / active tab) ────────

const LS_SPLIT = "lvs.split.topPct";
const LS_TAB = "lvs.nb.tab";
const LS_NETS_TAB = "lvs.nb.netsTab";
const LS_CMP_FULL = "lvs.nb.cmpFullWidth";
const LS_ENGINE = "lvs.engine";
const LS_SCHEMATIC = "lvs.schematicNetlist";
const LS_RESULTS = "lvs.results";

function readLS(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLS(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* storage unavailable */
  }
}

type NbTab = "device" | "property" | "nets" | "report";
type NetsSubTab = "layout" | "schematic" | "compare";

function emptyHint(text: string): React.ReactNode {
  return (
    <div style={{ fontSize: 11, color: "var(--ink3)", fontStyle: "italic", padding: "8px 2px" }}>
      {text}
    </div>
  );
}

// Measure monospace text width (px) so Compare columns can be content-sized.
let _measureCtx: CanvasRenderingContext2D | null = null;
function monoTextWidth(text: string, px = 11): number {
  if (!text) return 0;
  if (!_measureCtx) {
    try {
      _measureCtx = document.createElement("canvas").getContext("2d");
    } catch {
      _measureCtx = null;
    }
  }
  if (!_measureCtx) return text.length * px * 0.6;
  const stack = getComputedStyle(document.documentElement).getPropertyValue("--mono").trim() || "monospace";
  _measureCtx.font = `${px}px ${stack}`;
  return _measureCtx.measureText(text).width;
}

// ── Styles ────────────────────────────────────────────────────

const textareaBase: React.CSSProperties = {
  width: "100%", fontFamily: "var(--mono)", fontSize: 12, lineHeight: 1.5,
  background: "var(--bg1)", border: "1px solid var(--l2)", borderRadius: 4,
  color: "var(--fg)", padding: 6, resize: "vertical", outline: "none",
};

const panelBase: React.CSSProperties = {
  fontSize: 11, fontFamily: "var(--mono)", lineHeight: 1.5,
  padding: "4px 6px", marginTop: 2, borderRadius: 3,
  background: "var(--l1)",
};

const sectionTitle: React.CSSProperties = {
  fontSize: 11, fontWeight: 600, color: "var(--ink2)", marginBottom: 4,
};

const tableSm: React.CSSProperties = { width: "100%", fontSize: 11, borderCollapse: "collapse" };

// ── Types ────────────────────────────────────────────────────

type DiffCategory = "l-only" | "s-only" | "mismatch" | "type-mismatch";

interface DeviceDiff {
  name: string;
  category: DiffCategory;
  layoutLine: string;
  schematicLine: string;
  collapsedLayout?: number;
  collapsedSchematic?: number;
}

interface LvsResultData {
  engine: LvsEngine;
  matched: boolean;
  json: LvsRawResult;
  report: string;
  devices: DeviceDiff[];
  events?: VygesEvent[];
}

type PanelPhase =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "done"; data: LvsResultData }
  | { phase: "error"; error: string; detail?: string };

/** Persisted comparison results — one per engine, plus the last shown one. */
interface ResultsCache {
  byEngine: Partial<Record<LvsEngine, LvsResultData>>;
  lastEngine?: LvsEngine;
}

const EMPTY_RESULTS: ResultsCache = { byEngine: {} };

function loadResultsCache(): ResultsCache {
  try {
    const raw = readLS(LS_RESULTS);
    if (!raw) return EMPTY_RESULTS;
    const parsed = JSON.parse(raw) as ResultsCache;
    if (!parsed || typeof parsed !== "object" || !parsed.byEngine) return EMPTY_RESULTS;
    return parsed;
  } catch {
    return EMPTY_RESULTS;
  }
}

interface Props {
  dieId: string;
  layoutNetlist: string | null;
  dialect: SpiceDialect;
  moduleName: string;
  deviceToHighlight?: string | null;
}

// ── Report text generator ───────────────────────────────────

function generateReportText(data: LvsResultData, devices: DeviceDiff[]): string {
  const { json, matched, report } = data;
  const lines: string[] = [];

  lines.push(`N2N Report`);
  lines.push(`Status: ${matched ? "MATCH" : "MISMATCH"}`);
  const totalDev = Math.max(json.a_devices, json.b_devices);
  const devs = devices.length;
  lines.push(`Devices: ${totalDev} — ${devs} diff${devs !== 1 ? "s" : ""}  Nets: ${json.a_nets}/${json.b_nets}`);
  const parts: string[] = [];
  const stLOnly = devices.filter(d => d.category === "l-only").length;
  const stSOnly = devices.filter(d => d.category === "s-only").length;
  const stTypeM = devices.filter(d => d.category === "type-mismatch").length;
  const stParamC = devices.filter(d => d.category === "mismatch" && !terminalsDiffer(d.layoutLine, d.schematicLine)).length;
  const stConnM = devices.filter(d => d.category === "mismatch" && terminalsDiffer(d.layoutLine, d.schematicLine)).length;
  if (stLOnly) parts.push(`A-only:${stLOnly}`);
  if (stSOnly) parts.push(`B-only:${stSOnly}`);
  if (stTypeM) parts.push(`Type:${stTypeM}`);
  if (stParamC) parts.push(`Param:${stParamC}`);
  if (stConnM) parts.push(`Conn:${stConnM}`);
  if (parts.length) lines.push(`  diffs — ${parts.join(" ")}`);
  lines.push(`Iterations: ${json.iterations}`);
  if (json.only_in_a_ports.length) lines.push(`Extra A ports: ${json.only_in_a_ports.join(", ")}`);
  if (json.only_in_b_ports.length) lines.push(`Extra B ports: ${json.only_in_b_ports.join(", ")}`);
  lines.push("");

  // Device diffs
  const lOnly = devices.filter((d) => d.category === "l-only");
  const sOnly = devices.filter((d) => d.category === "s-only");
  const typeMism = devices.filter((d) => d.category === "type-mismatch");
  const mism = devices.filter((d) => d.category === "mismatch");

  if (devices.length) {
    lines.push("── Device Diffs ──");
    lines.push("");
    if (lOnly.length) {
      lines.push(`Only in Netlist A (${lOnly.length}):`);
      for (const d of lOnly) lines.push(`  ${d.name}  ${d.layoutLine}`);
      lines.push("");
    }
    if (sOnly.length) {
      lines.push(`Only in Netlist B (${sOnly.length}):`);
      for (const d of sOnly) lines.push(`  ${d.name}  ${d.schematicLine}`);
      lines.push("");
    }
    if (typeMism.length) {
      lines.push(`Device Type Mismatch (${typeMism.length}) — different model type:`);
      for (const d of typeMism) {
        lines.push(`  ${d.name}`);
        lines.push(`    A: ${d.layoutLine}`);
        lines.push(`    B: ${d.schematicLine}`);
      }
      lines.push("");
    }
    if (mism.length) {
      const paramOnly = mism.filter(d => !terminalsDiffer(d.layoutLine, d.schematicLine));
      const connMism = mism.filter(d => terminalsDiffer(d.layoutLine, d.schematicLine));
      if (paramOnly.length) {
        lines.push(`Param Changed (${paramOnly.length}) — same topology, different W/L/R/m:`);
        for (const d of paramOnly) {
          lines.push(`  ${d.name}`);
          lines.push(`    A: ${d.layoutLine}`);
          lines.push(`    B: ${d.schematicLine}`);
        }
        lines.push("");
      }
      if (connMism.length) {
        lines.push(`Connection Mismatch (${connMism.length}) — different terminal connections:`);
        for (const d of connMism) {
          lines.push(`  ${d.name}`);
          lines.push(`    A: ${d.layoutLine}`);
          lines.push(`    B: ${d.schematicLine}`);
        }
        lines.push("");
      }
    }
  }

  // Net count comparison
  if (json.a_nets !== json.b_nets) {
    lines.push(`── Net Counts ──`);
    lines.push(`  A: ${json.a_nets}  B: ${json.b_nets}`);
    lines.push("");
  }

  // Property diffs
  if (json.property_diffs.length) {
    lines.push("── Property Diffs ──");
    for (const d of json.property_diffs) {
      lines.push(`  ${d.kind} ${d.param}  A:${d.a_device}=${fmtVal(d.a_value)}  B:${d.b_device}=${fmtVal(d.b_value)}`);
    }
    lines.push("");
  }

  // Full vyges-lvs report
  if (report) {
    lines.push("── vyges-lvs Report ──");
    lines.push(report);
  }

  return lines.join("\n");
}

// ── Helpers ──────────────────────────────────────────────────

function buildDeviceMap(netlist: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const raw of netlist.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("*") || line.startsWith(".")) continue;
    const first = line.split(/\s+/)[0];
    if (first) map.set(first.toLowerCase(), line);
  }
  return map;
}

/** Strip vyges-lvs side prefix (A/, B/) and collapsed suffix (+N, ⨯-N) */
function stripSide(name: string): string {
  return name
    .replace(/^[AB]\//, "")
    .replace(/\(\+\d+\)$/, "")
    .replace(/\([×⨯]\-?\d+\)$/, "")
    .replace(/\(�-\d+\)$/, "");
}

/** Parse collapsed count from vyges-lvs name suffix: (+N) or (⨯-N) */
function parseCollapsedCount(name: string): { clean: string; count: number | null } {
  const clean = stripSide(name);
  // (+N) → collapsed with N+1 devices total
  const mPlus = name.match(/\(\+(\d+)\)$/);
  if (mPlus) return { clean, count: parseInt(mPlus[1]) + 1 };
  // (⨯-N), (×-N), (�-N) → collapsed N times
  const mMult = name.match(/\([×⨯�]\-?(\d+)\)$/);
  if (mMult) return { clean, count: parseInt(mMult[1]) };
  return { clean, count: null };
}

/** Extract terminal nets from a device line */
function parseTerminals(line: string): string[] {
  const s = line.indexOf("(");
  const e = line.lastIndexOf(")");
  if (s === -1 || e === -1) return [];
  return line.slice(s + 1, e).split(/\s+/).filter(Boolean);
}

/** Extract params (everything after model name) from a device line */
function parseParams(line: string): string {
  const e = line.lastIndexOf(")");
  if (e === -1) return "";
  const rest = line.slice(e + 1).trim();
  // Remove model name (first word after parens)
  const parts = rest.split(/\s+/);
  return parts.slice(1).join(" "); // skip model keyword, return params
}

/** Compare terminals-only (skip params): true if terminals differ */
function terminalsDiffer(layoutLine: string, schematicLine: string): boolean {
  return parseTerminals(layoutLine).join(" ") !== parseTerminals(schematicLine).join(" ");
}

/** Detect netlist dialect from content */
function detectDialect(netlist: string): SpiceDialect | "unknown" {
  for (const raw of netlist.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("//") || line.startsWith("*")) continue;
    if (/^simulator\s+lang\s*=\s*spectre/i.test(line)) return "spectre";
    if (/^\.?\s*(subckt|SUBCKT)\b/.test(line)) {
      return line.includes("(") && line.includes(")") ? "spectre" : "cdl";
    }
  }
  for (const raw of netlist.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("//") || line.startsWith("*") || line.startsWith(".")) continue;
    if (/^\w+\s+\(/.test(line)) return "spectre";
    if (/^\w+\s+\S+\s+\S+/.test(line)) return "cdl";
  }
  return "unknown";
}

function parseModelType(line: string): string {
  const e = line.lastIndexOf(")");
  if (e === -1) return "";
  return line.slice(e + 1).trim().split(/\s+/)[0] || "";
}

function buildDiffs(layoutNetlist: string, schematicNetlist: string, json: LvsRawResult): DeviceDiff[] {
  const layoutMap = buildDeviceMap(layoutNetlist);
  const schematicMap = buildDeviceMap(schematicNetlist);
  const diffs: DeviceDiff[] = [];

  // Extract collapsed counts from raw unbalanced names (before stripSide)
  const collapsedMap = new Map<string, { collapsedLayout?: number; collapsedSchematic?: number }>();
  for (const cls of json.unbalanced) {
    if (cls.what !== "device") continue;
    for (const n of cls.a) {
      const { clean, count } = parseCollapsedCount(n);
      if (count !== null) {
        if (!collapsedMap.has(clean)) collapsedMap.set(clean, {});
        collapsedMap.get(clean)!.collapsedLayout = count;
      }
    }
    for (const n of cls.b) {
      const { clean, count } = parseCollapsedCount(n);
      if (count !== null) {
        if (!collapsedMap.has(clean)) collapsedMap.set(clean, {});
        collapsedMap.get(clean)!.collapsedSchematic = count;
      }
    }
  }

  // Phase 1: collect unbalanced device names from vyges-lvs
  const unbalancedNames = new Set<string>();
  for (const cls of json.unbalanced) {
    if (cls.what !== "device") continue;
    for (const n of cls.a) unbalancedNames.add(stripSide(n).toLowerCase());
    for (const n of cls.b) unbalancedNames.add(stripSide(n).toLowerCase());
  }

  // Phase 2: check each unbalanced name against layoutMap/schematicMap
  for (const name of unbalancedNames) {
    const lLine = layoutMap.get(name);
    const sLine = schematicMap.get(name);
    if (lLine === undefined && sLine === undefined) continue;

    const collapsed = collapsedMap.get(name);

    if (lLine !== undefined && sLine !== undefined) {
      if (lLine === sLine) continue; // cascade artifact (same line both sides)
      const cat = parseModelType(lLine) !== parseModelType(sLine) ? "type-mismatch" : "mismatch";
      diffs.push({ name, category: cat, layoutLine: lLine, schematicLine: sLine, ...collapsed });
    } else if (lLine !== undefined) {
      diffs.push({ name, category: "l-only", layoutLine: lLine, schematicLine: "", ...collapsed });
    } else {
      diffs.push({ name, category: "s-only", layoutLine: "", schematicLine: sLine!, ...collapsed });
    }
  }

  return diffs;
}

function fmtVal(n: number): string {
  const abs = Math.abs(n);
  if (abs === 0) return "0";
  if (abs >= 1e6) return (n / 1e6).toFixed(3) + "M";
  if (abs >= 1e3) return (n / 1e3).toFixed(3) + "k";
  if (abs >= 1) return n.toFixed(3);
  if (abs >= 1e-3) return (n * 1e3).toFixed(2) + "m";
  if (abs >= 1e-6) return (n * 1e6).toFixed(2) + "u";
  if (abs >= 1e-9) return (n * 1e9).toFixed(2) + "n";
  if (abs >= 1e-12) return (n * 1e12).toFixed(2) + "p";
  return n.toExponential(2);
}

function fallbackCopy(text: string): void {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.left = "-9999px";
  ta.style.top = "-9999px";
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand("copy");
  } catch { /* silent */ }
  document.body.removeChild(ta);
}

// ── Component ────────────────────────────────────────────────

const ENGINE_OPTIONS: { value: LvsEngine; label: string }[] = [
  { value: "vyges-lvs", label: "vyges-lvs (name-independent)" },
  { value: "name-based", label: "name-based" },
];

const ENGINE_LABELS: Record<string, string> = {
  "vyges-lvs": "vyges-lvs",
  "name-based": "name-based",
};

export default function N2NComparePanel({ dieId, layoutNetlist, dialect, moduleName, deviceToHighlight }: Props) {
  const [schematicNetlist, setSchematicNetlist] = useState<string>(() => readLS(LS_SCHEMATIC) ?? "");
  const [layoutNetlistOverride, setLayoutNetlistOverride] = useState<string | null>(null);
  const layoutLocked = layoutNetlistOverride === null;
  const [editingB, setEditingB] = useState(false);
  const [results, setResults] = useState<ResultsCache>(loadResultsCache);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<{ error: string; detail?: string } | null>(null);
  const [engine, setEngine] = useState<LvsEngine>(() => (readLS(LS_ENGINE) === "name-based" ? "name-based" : "vyges-lvs"));

  // Derive the panel phase from persisted per-engine results. While a run is in
  // flight the previous result stays visible (only a running banner is added),
  // so results survive engine switches and repeated runs.
  const shownResult =
    results.byEngine[engine] ??
    (results.lastEngine ? results.byEngine[results.lastEngine] : undefined) ??
    null;
  const state: PanelPhase = runError
    ? { phase: "error", error: runError.error, detail: runError.detail }
    : shownResult
      ? { phase: "done", data: shownResult }
      : { phase: "idle" };
  const [highlightedLine, setHighlightedLine] = useState<number | null>(null);
  const [highlightedSchematicLine, setHighlightedSchematicLine] = useState<number | null>(null);
  const reportRef = useRef<HTMLDivElement>(null);
  const layoutScrollRef = useRef<HTMLDivElement>(null);

  // Vertical split between the netlists (top) and the results (bottom).
  const [topPct, setTopPct] = useState<number>(() => {
    const v = parseFloat(readLS(LS_SPLIT) ?? "");
    return Number.isFinite(v) && v >= 15 && v <= 85 ? v : 40;
  });
  const topPctRef = useRef(topPct);
  topPctRef.current = topPct;
  const splitRef = useRef<HTMLDivElement>(null);

  const onSplitDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const onMove = (ev: MouseEvent) => {
      const el = splitRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.height <= 0) return;
      const pct = ((ev.clientY - rect.top) / rect.height) * 100;
      setTopPct(Math.min(85, Math.max(15, pct)));
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      writeLS(LS_SPLIT, String(topPctRef.current));
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }, []);

  // Active results tab (name-based engine only).
  const [nbTab, setNbTab] = useState<NbTab>(() => {
    const v = readLS(LS_TAB);
    return v === "device" || v === "property" || v === "nets" || v === "report" ? v : "device";
  });
  const selectTab = useCallback((tab: NbTab) => {
    setNbTab(tab);
    writeLS(LS_TAB, tab);
  }, []);

  // Unbalanced Nets sub-tab (layout / schematic / compare).
  const [netsSubTab, setNetsSubTab] = useState<NetsSubTab>(() => {
    const v = readLS(LS_NETS_TAB);
    return v === "layout" || v === "schematic" || v === "compare" ? v : "layout";
  });
  const selectNetsSubTab = useCallback((tab: NetsSubTab) => {
    setNetsSubTab(tab);
    writeLS(LS_NETS_TAB, tab);
  }, []);
  // Compare: stretch columns to full width instead of content-sized equal columns.
  const [cmpFullWidth, setCmpFullWidth] = useState<boolean>(() => readLS(LS_CMP_FULL) === "1");
  const selectCmpFullWidth = useCallback((on: boolean) => {
    setCmpFullWidth(on);
    writeLS(LS_CMP_FULL, on ? "1" : "0");
  }, []);
  // Compare sub-tab: selected layout / schematic net (one net at a time).
  // `undefined` = not chosen yet (derive default); `null` = explicitly none.
  const [cmpLayoutNet, setCmpLayoutNet] = useState<string | null | undefined>(undefined);
  const [cmpSchematicNet, setCmpSchematicNet] = useState<string | null | undefined>(undefined);

  // Persist engine + externally pasted netlist program-wide.
  useEffect(() => {
    writeLS(LS_ENGINE, engine);
  }, [engine]);
  useEffect(() => {
    writeLS(LS_SCHEMATIC, schematicNetlist);
  }, [schematicNetlist]);

  const displayLayout = layoutNetlistOverride ?? layoutNetlist;

  const persistResults = useCallback((next: ResultsCache) => {
    setResults(next);
    writeLS(LS_RESULTS, JSON.stringify(next));
  }, []);

  const handleCompare = useCallback(async () => {
    if (!schematicNetlist.trim() || !displayLayout?.trim()) return;
    setRunning(true);
    setRunError(null);
    try {
      const res = await compareNetlists(dieId, {
        layoutNetlist: displayLayout, schematicNetlist, dialect, moduleName, engine,
      });
      if (res.ok && "json" in res.data) {
        const data = res.data as LvsCombinedResult;

        const snapshotJson = data.json;
        // For vyges-lvs: raw unbalanced classes only (no name-matching)
        // For name-based: use buildDiffs which correctly uses device names
        const snapshotDevices = engine === "name-based"
          ? buildDiffs(displayLayout, schematicNetlist, snapshotJson)
          : [];

        // Debug: log property_diffs count
        if (snapshotJson.property_diffs && snapshotJson.property_diffs.length > 0) {
          console.log(`[LVS] property_diffs (${snapshotJson.property_diffs.length}):`,
            snapshotJson.property_diffs.map(d => `${d.a_device} ${d.param} ${d.a_value}→${d.b_value}`).join(", "));
        }

        const result: LvsResultData = {
          engine, matched: data.matched, json: snapshotJson,
          report: data.report, devices: snapshotDevices, events: data.events,
        };
        persistResults({
          byEngine: { ...results.byEngine, [engine]: result },
          lastEngine: engine,
        });

        saveLvsSnapshot({ layoutNetlist: displayLayout, schematicNetlist, matched: data.matched, json: snapshotJson, report: data.report, devices: snapshotDevices });
      } else if (res.ok) {
        setRunError({ error: "Unexpected response format" });
      } else {
        setRunError({ error: res.error, detail: (res as any).detail });
      }
    } catch (err: unknown) {
      setRunError({ error: err instanceof Error ? err.message : "Network error" });
    } finally {
      setRunning(false);
    }
  }, [schematicNetlist, displayLayout, dieId, dialect, moduleName, engine, results.byEngine, persistResults]);

  /** Clear the shown comparison result (and the persisted cache). */
  const cleanResult = useCallback(() => {
    setRunError(null);
    setRunning(false);
    persistResults(EMPTY_RESULTS);
  }, [persistResults]);

  useEffect(() => {
    if (state.phase === "done" && reportRef.current) {
      reportRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [state.phase]);

  // Scroll and highlight device when selected from parent
  useEffect(() => {
    if (!deviceToHighlight || !layoutLocked) return;

    const searchName = deviceToHighlight.toLowerCase();
    const findLine = (text: string | null): number => {
      if (!text) return -1;
      const lines = text.split("\n");
      for (let i = 0; i < lines.length; i++) {
        const first = lines[i].trim().split(/\s+/)[0];
        if (first && first.toLowerCase() === searchName) return i;
      }
      return -1;
    };

    const layoutLine = findLine(displayLayout);
    setHighlightedLine(layoutLine);

    // Name-based: also highlight schematic
    if (engine === "name-based") {
      setHighlightedSchematicLine(findLine(schematicNetlist));
    }

    const centerScroll = (el: HTMLElement, line: number, totalLines: number) => {
      const lineHeight = el.scrollHeight / totalLines;
      el.scrollTop = Math.max(0, line * lineHeight - el.clientHeight / 2 + lineHeight / 2);
    };

    requestAnimationFrame(() => {
      if (layoutLine >= 0 && layoutScrollRef.current && displayLayout) {
        centerScroll(layoutScrollRef.current, layoutLine, displayLayout.split("\n").length);
      }
    });
  }, [deviceToHighlight, engine, layoutLocked, displayLayout]);

  const canCompare = schematicNetlist.trim().length > 0 && !!displayLayout?.trim() && !running;

  // ── Render sections ────────────────────────────────────────

  const renderEngineSelector = () => (
    <div style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 10 }}>
      <span style={{ color: "var(--ink3)" }}>Engine:</span>
      {ENGINE_OPTIONS.map((opt) => (
        <label key={opt.value} style={{
          display: "inline-flex", alignItems: "center", gap: 2, cursor: "pointer",
          padding: "2px 6px", borderRadius: 3,
          background: engine === opt.value ? "var(--accent)" : "var(--l1)",
          color: engine === opt.value ? "var(--accentFg, #fff)" : "var(--ink2)",
          fontWeight: engine === opt.value ? 600 : 400,
        }}>
          <input type="radio" name="lvs-engine" value={opt.value}
            checked={engine === opt.value}
            onChange={() => setEngine(opt.value)}
            style={{ display: "none" }} />
          {opt.label}
        </label>
      ))}
    </div>
  );

  const renderVerdictBadge = (matched: boolean, label?: string) => (
    <span style={{
      display: "inline-flex", alignItems: "center", gap: 4,
      fontSize: 12, fontWeight: 700, padding: "3px 10px", borderRadius: 4,
      background: matched ? "var(--okBg)" : "var(--errBg)",
      color: matched ? "var(--okFg, #4f4)" : "var(--errFg, #f44)",
    }}>
      {label ? `${label}: ` : ""}{matched ? "MATCH" : "MISMATCH"}
    </span>
  );

  const renderSummary = () => {
    const done = state.phase === "done";
    const data = done ? state.data : null;

    // Device count warning: vyges-lvs may collapse parallel/series resistors
    const devCountWarning = data && data.engine === "vyges-lvs"
      ? data.report.includes("vyges-lvs sees") && data.report.match(/vyges-lvs sees (\d+) devices/)
      : null;
    const showDevCountWarning = devCountWarning && data
      && data.json.a_devices < Math.max(data.json.a_devices, data.json.b_devices) + 1;

    return (
      <div style={{
        display: "flex", alignItems: "center", gap: 12,
        padding: "6px 10px", flexWrap: "wrap", borderBottom: "1px solid var(--l2)",
        background: "var(--card)",
      }}>
        {/* Engine selector */}
        {renderEngineSelector()}

        {/* Verdict badge */}
        {data && renderVerdictBadge(data.matched)}

        {/* Device count warning (vyges-lvs) */}
        {data && data.engine === "vyges-lvs" && (() => {
          const rawDev = displayLayout?.split("\n")
            .filter(l => /^\s*[A-Za-z_]/.test(l) && !/^\s*\./.test(l))
            .length ?? 0;
          if (data.json.a_devices < rawDev) {
            return (
              <div style={{ fontSize: 9, color: "var(--warn)", lineHeight: 1.4, width: "100%" }}>
                ⚠ vyges-lvs sees {data.json.a_devices} devices (raw netlist has {rawDev}). Resistors sharing nets may be collapsed — connection mismatches between active devices (BJTs, diodes) may be hidden. Use <strong>name-based</strong> engine for detailed verification.
              </div>
            );
          }
          return null;
        })()}

        {/* Stats — only when done */}
        {data && (() => {
          const { json, devices, engine: eng } = data;
          const totalDev = Math.max(json.a_devices, json.b_devices);
          const netD = Math.abs(json.a_nets - json.b_nets);
          if (eng === "vyges-lvs") {
            const devClasses = json.unbalanced.filter(c => c.what === "device").length;
            return (
              <span style={{ fontSize: 10, color: "var(--ink)", display: "flex", gap: 12, fontWeight: 500, flexWrap: "wrap" }}>
                 <span>Devices: <b>{json.a_devices}</b> / <b>{json.b_devices}</b> A/B</span>
                {devClasses > 0 && <span style={{ color: "var(--warn)" }}>{devClasses} unbalanced classes</span>}
                <span style={{ color: "var(--ink3)" }}>Nets {json.a_nets}/{json.b_nets}{netD > 0 ? ` (Δ${netD})` : ""} | {json.iterations} iters</span>
              </span>
            );
          }
          const devDiffs = devices.length;
          const lOnly = devices.filter(d => d.category === "l-only").length;
          const sOnly = devices.filter(d => d.category === "s-only").length;
          const typeM = devices.filter(d => d.category === "type-mismatch").length;
          const paramC = devices.filter(d => d.category === "mismatch" && !terminalsDiffer(d.layoutLine, d.schematicLine)).length;
          const connM = devices.filter(d => d.category === "mismatch" && terminalsDiffer(d.layoutLine, d.schematicLine)).length;
          return (
            <span style={{ fontSize: 10, color: "var(--ink)", display: "flex", gap: 12, fontWeight: 500, flexWrap: "wrap" }}>
              <span>Devices: <b>{totalDev}</b> — <span style={{ color: devDiffs ? "var(--warn)" : "var(--okFg, #4f4)" }}>{devDiffs} diff{devDiffs !== 1 ? "s" : ""}</span></span>
              {devDiffs > 0 && <span style={{ color: "var(--ink3)" }}>
                A-only:{lOnly} B-only:{sOnly} Type:{typeM} Param:{paramC} Conn:{connM}
              </span>}
              <span style={{ color: "var(--ink3)" }}>Nets {json.a_nets}/{json.b_nets}{netD > 0 ? ` (Δ${netD})` : ""} | {json.iterations} iters</span>
            </span>
          );
        })()}

        {/* Compare button — always visible */}
        <button type="button" disabled={!canCompare} onClick={handleCompare} style={{
          fontSize: 10, fontWeight: 600, padding: "4px 14px", borderRadius: 4,
          cursor: canCompare ? "pointer" : "default", border: "none",
          background: canCompare ? "var(--accent)" : "var(--l1)",
          color: canCompare ? "var(--accentFg, #fff)" : "var(--ink3)",
          opacity: canCompare ? 1 : 0.5,
        }}>
          {running ? `Running ${ENGINE_LABELS[engine] ?? engine}...` : "Compare"}
        </button>

        {/* Copy Report button — only when done */}
        {data && (
          <button type="button" onClick={() => {
            const result = state as { phase: "done"; data: LvsResultData };
            const text = generateReportText(result.data, result.data.devices);
            fallbackCopy(text);
          }} style={{
            fontSize: 10, fontWeight: 600, padding: "4px 10px", borderRadius: 4,
            cursor: "pointer", border: "1px solid var(--l2)",
            background: "transparent", color: "var(--ink2)",
          }}>
            Copy Report
          </button>
        )}

        {/* Clean result button — clears the shown comparison result */}
        {data && (
          <button type="button" onClick={cleanResult} title="Clear the comparison result" style={{
            fontSize: 10, fontWeight: 600, padding: "4px 10px", borderRadius: 4,
            cursor: "pointer", border: "1px solid var(--l2)",
            background: "transparent", color: "var(--ink2)",
          }}>
            Clean result
          </button>
        )}
      </div>
    );
  };

  const renderSideBySide = () => {
    const layoutDialect = displayLayout ? detectDialect(displayLayout) : null;
    const schematicDialect = schematicNetlist ? detectDialect(schematicNetlist) : null;
    const dialectMismatch = layoutDialect && schematicDialect && layoutDialect !== "unknown" && schematicDialect !== "unknown" && layoutDialect !== schematicDialect;

    const dialectBadge = (dialect: SpiceDialect | "unknown" | null) => {
      if (!dialect || dialect === "unknown") return null;
      const color = dialect === "spectre" ? "var(--accent)" : dialect === "cdl" ? "var(--warn)" : "#aaa";
      return (
        <span style={{
          fontSize: 8, fontWeight: 700, padding: "1px 5px", borderRadius: 3,
          background: color, color: "var(--accentInk)", marginLeft: 6, letterSpacing: 0.5,
        }}>
          {dialect.toUpperCase()}
        </span>
      );
    };

    return (
      <div style={{
        display: "flex", gap: 8, padding: "6px 10px", flex: "1 1 auto", minHeight: 0,
        overflow: "hidden", position: "relative",
      }}>
        {dialectMismatch && (
          <div style={{
            position: "absolute", top: 33, left: "50%", transform: "translateX(-50%)",
            zIndex: 2, fontSize: 9, fontWeight: 600, color: "var(--warn)",
            background: "var(--card)", padding: "2px 8px", borderRadius: 3,
            border: "1px solid #fd0", whiteSpace: "nowrap",
          }}>
            ⚠ Dialect mismatch: {layoutDialect} vs {schematicDialect}
          </div>
        )}
        <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
          <div style={{ fontSize: 9, fontWeight: 600, color: "var(--ink2)", marginBottom: 2, display: "flex", alignItems: "center", gap: 4 }}>
            Netlist A ({displayLayout?.split("\n").length ?? 0} lines)
            {dialectBadge(layoutDialect)}
            <button type="button" className="btn ghost" style={{ marginLeft: "auto" }}
              onClick={() => setLayoutNetlistOverride(layoutLocked ? displayLayout ?? "" : null)}>
              {layoutLocked ? "Edit Netlist A" : "Use extracted netlist"}
            </button>
          </div>
          {layoutLocked ? (
            <div ref={layoutScrollRef} style={{
              ...textareaBase, flex: 1, overflow: "auto", cursor: "default", padding: "4px 0",
              whiteSpace: "pre-wrap", wordBreak: "break-all",
              maxWidth: "100%", boxSizing: "border-box",
            }}>
              {(displayLayout ?? "").split("\n").map((line, i) => (
                <div key={i} style={{
                  padding: "0 6px",
                  background: highlightedLine === i ? "var(--accentBg)" : "transparent",
                  borderLeft: highlightedLine === i ? "3px solid var(--accent)" : "3px solid transparent",
                }}>
                  {line || " "}
                </div>
              ))}
            </div>
          ) : (
            <textarea
              aria-label="Netlist A"
              placeholder="Paste any SPICE netlist…"
              value={displayLayout ?? ""}
              onChange={(e) => setLayoutNetlistOverride(e.target.value)}
              style={{
                ...textareaBase, flex: 1, resize: "none",
                cursor: "text",
              }}
              spellCheck={false}
            />
          )}
        </div>
        <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
          <div style={{ fontSize: 9, fontWeight: 600, color: "var(--ink2)", marginBottom: 2, display: "flex", alignItems: "center", gap: 4 }}>
            Netlist B
            {dialectBadge(schematicDialect)}
            {engine === "name-based" && deviceToHighlight && (
              <button type="button" className="btn ghost" style={{ marginLeft: "auto" }} onClick={() => setEditingB((value) => !value)}>
                {editingB ? "Show highlighted device" : "Edit Netlist B"}
              </button>
            )}
          </div>
          {engine === "name-based" && deviceToHighlight && !editingB ? (
            <div style={{
              ...textareaBase, flex: 1, overflow: "auto", cursor: "default", padding: "4px 0",
              whiteSpace: "pre-wrap", wordBreak: "break-all",
              maxWidth: "100%", boxSizing: "border-box",
            }}>
              {schematicNetlist.split("\n").map((line, i) => (
                <div key={i} style={{
                  padding: "0 6px",
                  background: highlightedSchematicLine === i ? "var(--accentBg)" : "transparent",
                  borderLeft: highlightedSchematicLine === i ? "3px solid var(--accent)" : "3px solid transparent",
                }}>
                  {line || " "}
                </div>
              ))}
            </div>
          ) : (
            <textarea
              aria-label="Netlist B"
              placeholder="Paste any SPICE netlist…"
              value={schematicNetlist}
              onChange={(e) => setSchematicNetlist(e.target.value)}
              style={{ ...textareaBase, flex: 1, resize: "none" }}
              spellCheck={false}
            />
          )}
        </div>
      </div>
    );
  };

  const renderJsonNote = () => {
    if (state.phase !== "done") return null;
    const note = state.data.json.note;
    if (!note) return null;
    return (
      <div style={{ margin: "0 10px 8px", fontSize: 10, color: "var(--warn)", lineHeight: 1.5, whiteSpace: "pre-wrap" }}>
        ⓘ {note}
      </div>
    );
  };

  const propertyTableBody = (): React.ReactNode => {
    if (state.phase !== "done") return null;
    const pd = state.data.json.property_diffs;
    if (!pd || !pd.length) return emptyHint("No property diffs.");
    return (
      <table style={tableSm}>
          <thead>
            <tr style={{ color: "var(--ink3)", textAlign: "left" }}>
              <th style={{ padding: "2px 6px" }}>Kind</th>
              <th style={{ padding: "2px 6px" }}>Param</th>
              <th style={{ padding: "2px 6px" }}>Netlist A</th>
              <th style={{ padding: "2px 6px", textAlign: "right" }}>A Value</th>
              <th style={{ padding: "2px 6px" }}>Netlist B</th>
              <th style={{ padding: "2px 6px", textAlign: "right" }}>B Value</th>
              <th style={{ padding: "2px 6px", textAlign: "right" }}>Δ</th>
            </tr>
          </thead>
          <tbody>
            {pd.map((d, i) => {
              const delta = d.a_value !== 0
                ? ((d.b_value - d.a_value) / d.a_value * 100).toFixed(1)
                : "∞";
              const isChange = Math.abs(delta !== "∞" ? parseFloat(delta) : 0) > 1;
              return (
                <tr key={i} style={{ ...panelBase, marginTop: i > 0 ? 1 : 0 }}>
                  <td style={{ padding: "2px 6px", color: "var(--ink)" }}>{d.kind}</td>
                  <td style={{ padding: "2px 6px", fontWeight: 600 }}>{d.param}</td>
                  <td style={{ padding: "2px 6px", color: "var(--ink2)" }}>{stripSide(d.a_device)}{parseCollapsedCount(d.a_device).count ? ` (×${parseCollapsedCount(d.a_device).count})` : ""}</td>
                  <td style={{ padding: "2px 6px", textAlign: "right", color: isChange ? "var(--err)" : "var(--ink2)", fontFamily: "var(--mono)" }}>{fmtVal(d.a_value)}</td>
                  <td style={{ padding: "2px 6px", color: "var(--ink2)" }}>{stripSide(d.b_device)}{parseCollapsedCount(d.b_device).count ? ` (×${parseCollapsedCount(d.b_device).count})` : ""}</td>
                  <td style={{ padding: "2px 6px", textAlign: "right", color: isChange ? "var(--accent)" : "var(--ink2)", fontFamily: "var(--mono)" }}>{fmtVal(d.b_value)}</td>
                  <td style={{
                    padding: "2px 6px", textAlign: "right", fontFamily: "var(--mono)",
                    color: isChange ? "var(--ink)" : "var(--ink3)",
                  }}>
                    {delta}%
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
    );
  };

  const renderPropertyTable = () => {
    if (state.phase !== "done") return null;
    const pd = state.data.json.property_diffs;
    if (!pd || !pd.length) return null;
    const curEngine = state.data.engine;
    const engLabel = ` (${ENGINE_LABELS[curEngine] ?? curEngine})`;
    return (
      <div style={{ margin: "0 10px 8px" }}>
        <div style={sectionTitle}>Property Diffs{engLabel} ({pd.length})</div>
        {propertyTableBody()}
      </div>
    );
  };

  const renderCombinedDevices = () => {
    if (state.phase !== "done" || state.data.json.unbalanced.length === 0) return null;

    // Collect all devices with collapsed info from unbalanced
    const combined: { name: string; side: "L" | "S"; collapsedCount: number; what: string }[] = [];
    for (const cls of state.data.json.unbalanced) {
      for (const n of cls.a) {
        const { clean, count } = parseCollapsedCount(n);
        if (count !== null) combined.push({ name: clean, side: "L", collapsedCount: count, what: cls.what });
      }
      for (const n of cls.b) {
        const { clean, count } = parseCollapsedCount(n);
        if (count !== null) combined.push({ name: clean, side: "S", collapsedCount: count, what: cls.what });
      }
    }
    if (combined.length === 0) return null;

    return (
      <div style={{ margin: "0 10px 8px" }}>
        <div style={sectionTitle}>Combined Devices</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
          {combined.map((c, i) => (
            <div key={i} style={{ ...panelBase, display: "flex", alignItems: "center", gap: 6 }}>
              <span style={{
                fontSize: 9, fontWeight: 700, padding: "1px 4px", borderRadius: 2,
                background: c.side === "L" ? "var(--errBg)" : "var(--accentBg)",
                color: c.side === "L" ? "var(--err)" : "var(--accent)",
              }}>{c.side}</span>
              <span style={{ fontWeight: 600, color: "var(--ink0)" }}>{c.name}</span>
              <span style={{ fontSize: 9, color: "var(--ink3)" }}>
                {c.what === "device" ? `×${c.collapsedCount}` : `net(×${c.collapsedCount})`}
              </span>
            </div>
          ))}
        </div>
        <div style={{ fontSize: 9, color: "var(--ink3)", marginTop: 4, lineHeight: 1.4 }}>
          vyges-lvs collapsed these devices/nets (parallel/series combination).
          Device-level diffs use the individual names; combined info is shown for reference.
        </div>
      </div>
    );
  };

  // (net-level diffs removed — noise for renamed nets)

  const renderPortChips = () => {
    if (state.phase !== "done") return null;
    const curEngine = state.data.engine;
    // Only vyges-lvs reports port diffs; name-based has no port concept
    if (curEngine === "name-based") return null;
    const { only_in_a_ports, only_in_b_ports } = state.data.json;
    if (!only_in_a_ports.length && !only_in_b_ports.length) return null;

    return (
      <div style={{ margin: "0 10px 8px" }}>
        <div style={sectionTitle}>Port Diffs</div>
        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
          {only_in_a_ports.map((p) => (
            <span key={p} style={{
              fontSize: 9, fontFamily: "var(--mono)", padding: "1px 6px", borderRadius: 3,
              background: "var(--errBg)", color: "var(--err)",
            }}>
              A-only: {p}
            </span>
          ))}
          {only_in_b_ports.map((p) => (
            <span key={p} style={{
              fontSize: 9, fontFamily: "var(--mono)", padding: "1px 6px", borderRadius: 3,
              background: "var(--accentBg)", color: "var(--accent)",
            }}>
              B-only: {p}
            </span>
          ))}
        </div>
      </div>
    );
  };

  const deviceDiffsBody = (): React.ReactNode => {
    if (state.phase !== "done") return null;
    const { devices } = state.data;
    if (!devices.length) return emptyHint("No device diffs.");

    const lOnly = devices.filter((d) => d.category === "l-only");
    const sOnly = devices.filter((d) => d.category === "s-only");
    const typeMism = devices.filter((d) => d.category === "type-mismatch");
    const mismatches = devices.filter((d) => d.category === "mismatch");
    const paramOnly = mismatches.filter(d => !terminalsDiffer(d.layoutLine, d.schematicLine));
    const connMism = mismatches.filter(d => terminalsDiffer(d.layoutLine, d.schematicLine));

    const catBlock = (title: string, items: DeviceDiff[], color: string, sub?: string) => {
      if (!items.length) return null;
      return (
        <div style={{ marginBottom: 8 }}>
          <div style={{ ...sectionTitle, color }}>{title} ({items.length}){sub && <span style={{ color: "var(--ink3)", fontWeight: 400 }}> — {sub}</span>}</div>
          {items.map((d, i) => (
            <div key={i} style={{ ...panelBase, borderLeft: `3px solid ${color}` }}>
              <div style={{ fontWeight: 600, color: "var(--ink0)", display: "flex", alignItems: "center", gap: 4 }}>
                {d.name}
                {d.collapsedLayout && <span style={{ fontSize: 8, fontWeight: 700, padding: "1px 4px", borderRadius: 2, background: "var(--err)", color: "var(--accentFg)" }}>A×{d.collapsedLayout}</span>}
                {d.collapsedSchematic && <span style={{ fontSize: 8, fontWeight: 700, padding: "1px 4px", borderRadius: 2, background: "var(--accent)", color: "var(--accentInk)" }}>B×{d.collapsedSchematic}</span>}
              </div>
              <table style={{ width: "100%", fontSize: 11, borderCollapse: "collapse", marginTop: 2 }}>
                <tbody>
                   <tr><td style={{ color: "var(--err)", paddingRight: 8, verticalAlign: "top", whiteSpace: "nowrap", width: 16 }}>A</td>
                    <td style={{ color: "var(--ink2)", wordBreak: "break-all" }}>{d.layoutLine || "—"}</td></tr>
                   <tr><td style={{ color: "var(--accent)", paddingRight: 8, verticalAlign: "top", whiteSpace: "nowrap", width: 16 }}>B</td>
                    <td style={{ color: "var(--ink2)", wordBreak: "break-all" }}>{d.schematicLine || "—"}</td></tr>
                </tbody>
              </table>
            </div>
          ))}
        </div>
      );
    };

    const curEngine = state.data.engine;
    // Cascade warning only for vyges-lvs — name-based engine matches by name, no cascade issue
    const hasCascadeNoise = curEngine !== "name-based" && lOnly.length > 0 && sOnly.length > 0;
    // High iterations warning: 1-WL may struggle on complex graphs
    const highIters = curEngine !== "name-based" && state.data.json.iterations > 4;
    return (
      <>
        {hasCascadeNoise && (
          <div style={{ fontSize: 9, color: "var(--warn)", marginBottom: 6, lineHeight: 1.4 }}>
            ⚠ For circuits with renamed devices/nets, some diffs below may be cascade noise from the 1-WL algorithm, not real errors. Compare with the report for details.
          </div>
        )}
        {highIters && (
          <div style={{ fontSize: 9, color: "var(--warn)", marginBottom: 6, lineHeight: 1.4 }}>
            ⚠ {state.data.json.iterations} refinement iterations (high) — 1-WL may struggle on this graph. Cross-check with name-based engine.
          </div>
        )}
        {catBlock("Only in Netlist A", lOnly, "var(--err)")}
        {catBlock("Only in Netlist B", sOnly, "var(--accent)")}
        {catBlock("Device Type Mismatch", typeMism, "var(--accent)", "different model type (e.g. npn vs pnp)")}
        {catBlock("Param Changed", paramOnly, "var(--warn)", "same topology, different W/L/R/m")}
        {catBlock("Connection Mismatch", connMism, "var(--warn)", "different terminal connections")}
      </>
    );
  };

  /**
   * Unbalanced nets with per-net device/electrode connectivity.
   * Sub-tabs: Layout | Schematic | Compare.
   */
  const renderUnbalancedNetsNameBased = () => {
    if (state.phase !== "done") return null;
    const classes = state.data.json.unbalanced.filter((c) => c.what === "net");
    if (!classes.length) return emptyHint("No unbalanced nets.");
    const conn = state.data.json.net_connectivity;

    const collect = (side: "layout" | "schematic"): string[] => {
      const names = new Set<string>();
      for (const cls of classes) {
        for (const net of (side === "layout" ? cls.a : cls.b)) names.add(net);
      }
      return [...names].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    };

    const layoutNets = collect("layout");
    const schematicNets = collect("schematic");

    const renderNets = (side: "layout" | "schematic", nets: string[]) => (
      <>
        {nets.map((net, i) => {
          const list = conn?.[side]?.[net] ?? [];
          return (
            <div key={net} style={{ ...panelBase, marginTop: i > 0 ? 2 : 0 }}>
              <div style={{ fontWeight: 600, color: "var(--ink0)" }}>{stripSide(net)}</div>
              {list.map((c, j) => (
                <div key={j} style={{ fontFamily: "var(--mono)", color: "var(--ink2)" }}>
                  {c.device}{c.electrodes.length ? ` ${c.electrodes.join(" ")}` : ""}
                </div>
              ))}
            </div>
          );
        })}
      </>
    );

    const netLine = (c: { device: string; electrodes: number[] } | undefined): string =>
      c ? `${c.device}${c.electrodes.length ? " " + c.electrodes.join(" ") : ""}` : "";

    // Layout and schematic nets are chosen independently (no auto-pairing).
    const pickLayout = (net: string | null) => setCmpLayoutNet(net);
    const pickSchematic = (net: string | null) => setCmpSchematicNet(net);

    const renderCompare = () => {
      const layoutSel = cmpLayoutNet === undefined
        ? (layoutNets[0] ?? null)
        : (cmpLayoutNet && layoutNets.includes(cmpLayoutNet) ? cmpLayoutNet : null);
      const schematicSel = cmpSchematicNet === undefined
        ? (schematicNets[0] ?? null)
        : (cmpSchematicNet && schematicNets.includes(cmpSchematicNet) ? cmpSchematicNet : null);

      const lList = layoutSel ? (conn?.layout?.[layoutSel] ?? []) : [];
      const sList = schematicSel ? (conn?.schematic?.[schematicSel] ?? []) : [];

      // Devices are matched by name (case-insensitive), not by position.
      const lByKey = new Map<string, { device: string; electrodes: number[] }>();
      for (const c of lList) lByKey.set(c.device.toLowerCase(), c);
      const sByKey = new Map<string, { device: string; electrodes: number[] }>();
      for (const c of sList) sByKey.set(c.device.toLowerCase(), c);
      const deviceKeys = [...new Set([...lByKey.keys(), ...sByKey.keys()])].sort((a, b) =>
        a.localeCompare(b, undefined, { numeric: true }),
      );

      // Equal, minimally-sufficient column width: fits the longest device line and
      // the widest net label (plus select chrome + arrows) fully.
      let maxDeviceW = 0;
      for (const k of deviceKeys) {
        maxDeviceW = Math.max(maxDeviceW, monoTextWidth(netLine(lByKey.get(k))), monoTextWidth(netLine(sByKey.get(k))));
      }
      let maxNetW = 0;
      for (const n of [...layoutNets, ...schematicNets]) {
        maxNetW = Math.max(maxNetW, monoTextWidth(stripSide(n)));
      }
      const colW = Math.max(96, Math.ceil(Math.max(maxDeviceW + 8, maxNetW + 100)));

      const selectStyle: React.CSSProperties = {
        flex: "1 1 auto", minWidth: 0, fontSize: 11, fontFamily: "var(--mono)",
        background: "var(--card)", border: "1px solid var(--l2)", borderRadius: 3,
        color: "var(--fg)", padding: "2px 4px", outline: "none",
      };
      const optionStyle: React.CSSProperties = { background: "var(--card)", color: "var(--fg)" };
      const arrowStyle: React.CSSProperties = {
        flex: "0 0 auto", fontSize: 10, lineHeight: 1, padding: "3px 7px",
        border: "1px solid var(--l2)", borderRadius: 3, cursor: "pointer",
        background: "var(--l1)", color: "var(--ink0)",
      };
      const rowBorder = "1px solid var(--l2)";

      const stepLayout = (dir: 1 | -1) => {
        if (!layoutNets.length) return;
        const idx = layoutSel ? layoutNets.indexOf(layoutSel) : -1;
        pickLayout(layoutNets[(idx + dir + layoutNets.length) % layoutNets.length]);
      };
      const stepSchematic = (dir: 1 | -1) => {
        if (!schematicNets.length) return;
        const idx = schematicSel ? schematicNets.indexOf(schematicSel) : -1;
        pickSchematic(schematicNets[(idx + dir + schematicNets.length) % schematicNets.length]);
      };

      const side = (
        label: string,
        color: string,
        value: string | null,
        nets: string[],
        onPick: (net: string | null) => void,
        onStep: (dir: 1 | -1) => void,
      ) => (
        <div style={{ minWidth: 0, marginBottom: 6 }}>
          <div style={{ fontSize: 10, fontWeight: 600, color, marginBottom: 2 }}>{label}</div>
          <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
            <select
              value={value ?? ""}
              onChange={(e) => onPick(e.target.value || null)}
              style={selectStyle}
              disabled={!nets.length}
            >
              {!nets.length
                ? <option value="" style={optionStyle}>(no {label.toLowerCase()} nets)</option>
                : (
                  <>
                    <option value="" style={optionStyle}></option>
                    {nets.map((n) => <option key={n} value={n} style={optionStyle}>{stripSide(n)}</option>)}
                  </>
                )}
            </select>
            <button type="button" style={arrowStyle} onClick={() => onStep(-1)} disabled={!nets.length} title="Previous">◀</button>
            <button type="button" style={arrowStyle} onClick={() => onStep(1)} disabled={!nets.length} title="Next">▶</button>
          </div>
        </div>
      );

      // Green: matched + identical electrodes. Yellow: matched, electrodes differ.
      // White: device present on one side only.
      const sameElectrodes = (a: { electrodes: number[] }, b: { electrodes: number[] }): boolean =>
        a.electrodes.length === b.electrodes.length && a.electrodes.every((e, j) => e === b.electrodes[j]);

      const cell = (i: number, text: string, color: string): React.ReactNode => (
        <div
          style={{
            minWidth: 0, padding: "2px 2px", fontSize: 11, fontFamily: "var(--mono)",
            whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
            borderTop: i === 0 ? rowBorder : undefined,
            borderBottom: rowBorder,
            color,
          }}
        >
          {text}
        </div>
      );

      return (
        <div style={{ display: "grid", gridTemplateColumns: cmpFullWidth ? "1fr 1fr" : `${colW}px ${colW}px`, columnGap: 8 }}>
          {side("Netlist A", "var(--err)", layoutSel, layoutNets, pickLayout, stepLayout)}
          {side("Netlist B", "var(--accent)", schematicSel, schematicNets, pickSchematic, stepSchematic)}
          {deviceKeys.map((k, i) => {
            const l = lByKey.get(k);
            const s = sByKey.get(k);
            const color = l && s ? (sameElectrodes(l, s) ? "var(--ok)" : "var(--warn)") : "var(--ink)";
            return (
              <Fragment key={k}>
                {cell(i, netLine(l), color)}
                {cell(i, netLine(s), color)}
              </Fragment>
            );
          })}
        </div>
      );
    };

    const subTabs: { id: NetsSubTab; label: string }[] = [
      { id: "layout", label: `A (${layoutNets.length})` },
      { id: "schematic", label: `B (${schematicNets.length})` },
      { id: "compare", label: "Compare" },
    ];

    return (
      <div>
        <div style={{ display: "flex", alignItems: "center", gap: 2, marginBottom: 8 }}>
          {subTabs.map((t) => {
            const active = netsSubTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => selectNetsSubTab(t.id)}
                style={{
                  fontSize: 10, fontWeight: active ? 600 : 400,
                  padding: "3px 8px", cursor: "pointer",
                  border: "1px solid var(--l2)", borderRadius: 3,
                  background: active ? "var(--accent)" : "var(--l1)",
                  color: active ? "var(--accentFg, #fff)" : "var(--ink2)",
                }}
              >
                {t.label}
              </button>
            );
          })}
          {netsSubTab === "compare" && (
            <label
              title="Stretch the comparison to the full window width"
              style={{
                marginLeft: "auto", display: "flex", alignItems: "center", gap: 4,
                fontSize: 10, color: "var(--ink2)", cursor: "pointer", userSelect: "none",
              }}
            >
              <input
                type="checkbox"
                checked={cmpFullWidth}
                onChange={(e) => selectCmpFullWidth(e.target.checked)}
              />
              Full width
            </label>
          )}
        </div>
        {netsSubTab === "layout" && renderNets("layout", layoutNets)}
        {netsSubTab === "schematic" && renderNets("schematic", schematicNets)}
        {netsSubTab === "compare" && renderCompare()}
      </div>
    );
  };

  /** Render vyges-events — structured events from stderr */
  const renderEvents = () => {
    if (state.phase !== "done" || !state.data.events?.length) return null;
    const severityColor = (sev: string) =>
      sev === "error" ? "var(--err)" : sev === "warn" ? "var(--warn)" : "var(--ok)";
    const severityLabel = (sev: string) =>
      sev === "error" ? "ERR" : sev === "warn" ? "WRN" : "INF";

    return (
      <div style={{ margin: "0 10px 8px" }}>
        <div style={{ ...sectionTitle, fontSize: 12 }}>Events ({state.data.events.length})</div>
        {state.data.events.map((ev, i) => (
          <div key={i} style={{
            ...panelBase,
            borderLeft: `3px solid ${severityColor(ev.severity)}`,
            marginTop: i > 0 ? 2 : 0,
          }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span style={{
                fontSize: 9, fontWeight: 700, padding: "0 4px", borderRadius: 2,
                background: `color-mix(in srgb, ${severityColor(ev.severity)} 18%, transparent)`,
                color: severityColor(ev.severity),
              }}>
                {severityLabel(ev.severity)}
              </span>
              <span style={{ fontSize: 10, fontWeight: 600, color: "var(--ink3)" }}>
                {ev.code}
              </span>
            </div>
            <div style={{ fontSize: 10, color: "var(--ink2)", marginTop: 3, wordBreak: "break-all", fontFamily: "var(--mono)" }}>
              {ev.raw_msg}
            </div>
            {ev.objects && ev.objects.length > 0 && (
              <div style={{ fontSize: 9, color: "var(--ink4)", marginTop: 2 }}>
                {ev.objects.join(", ")}
              </div>
            )}
          </div>
        ))}
      </div>
    );
  };

  /** Render vyges-lvs unbalanced classes directly (no name-matching) */
  const renderUnbalancedVyges = () => {
    if (state.phase !== "done" || state.data.engine !== "vyges-lvs") return null;
    const unbalanced = state.data.json.unbalanced.filter(c => c.what === "device");
    if (!unbalanced.length) return null;

    const lOnly = unbalanced.filter(c => c.a_count > 0 && c.b_count === 0);
    const sOnly = unbalanced.filter(c => c.a_count === 0 && c.b_count > 0);
    const sameCount = unbalanced.filter(c => c.a_count > 0 && c.b_count > 0 && c.a_count === c.b_count);
    const diffCount = unbalanced.filter(c => c.a_count > 0 && c.b_count > 0 && c.a_count !== c.b_count);

    const renderClass = (title: string, classes: typeof unbalanced, color: string) => {
      if (!classes.length) return null;
      return (
        <div style={{ marginBottom: 8 }}>
          <div style={{ ...sectionTitle, color }}>{title} ({classes.length})</div>
          {classes.map((c, i) => (
            <div key={i} style={{ ...panelBase, borderLeft: `3px solid ${color}`, marginTop: i > 0 ? 1 : 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 10, fontWeight: 600, color: "var(--ink3)", marginBottom: 2 }}>
                A {c.a_count} : B {c.b_count}
                {c.a_count !== c.b_count && <span style={{ fontSize: 9, fontWeight: 700, color, padding: "0 4px", borderRadius: 2, background: `color-mix(in srgb, ${color} 18%, transparent)` }}>Δ{c.a_count - c.b_count}</span>}
              </div>
              <table style={{ width: "100%", fontSize: 11, borderCollapse: "collapse" }}>
                <tbody>
                  <tr>
                    <td style={{ color: "var(--err)", paddingRight: 8, verticalAlign: "top", whiteSpace: "nowrap", width: 16, fontSize: 10 }}>L</td>
                    <td style={{ color: "var(--ink2)", wordBreak: "break-all", fontFamily: "var(--mono)", fontSize: 10 }}>
                      {c.a.map(n => stripSide(n)).join(", ") || "—"}
                    </td>
                  </tr>
                  <tr>
                    <td style={{ color: "var(--accent)", paddingRight: 8, verticalAlign: "top", whiteSpace: "nowrap", width: 16, fontSize: 10 }}>S</td>
                    <td style={{ color: "var(--ink2)", wordBreak: "break-all", fontFamily: "var(--mono)", fontSize: 10 }}>
                      {c.b.map(n => stripSide(n)).join(", ") || "—"}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          ))}
        </div>
      );
    };

    const highIters = state.data.json.iterations > 4;
    return (
      <div style={{ flex: "0 0 auto", margin: "0 10px 8px" }}>
        <div style={{ ...sectionTitle, fontSize: 12 }}>Unbalanced Devices ({unbalanced.length} classes, A {state.data.json.a_devices} : B {state.data.json.b_devices})</div>
        {highIters && (
          <div style={{ fontSize: 9, color: "var(--warn)", marginBottom: 6, lineHeight: 1.4 }}>
            ⚠ {state.data.json.iterations} refinement iterations (high) — 1-WL may struggle on this graph.
          </div>
        )}
        <div style={{ fontSize: 9, color: "var(--ink3)", marginBottom: 6, lineHeight: 1.4 }}>
          vyges-lvs is name-independent — unbalanced classes are color groups, not device-by-device matches.
          Devices that share the same connection signature end up in the same class.
          A-only / B-only mean no counterpart existed with matching connectivity.
        </div>
        {renderClass("Only in Netlist A", lOnly, "var(--err)")}
        {renderClass("Only in Netlist B", sOnly, "var(--accent)")}
        {renderClass("Mismatch (same count)", sameCount, "var(--warn)")}
        {renderClass("Count Mismatch", diffCount, "var(--warn)")}
      </div>
    );
  };

  const renderReportInline = () => {
    if (state.phase !== "done" || !state.data.report) return null;
    const engName = ENGINE_LABELS[state.data.engine] ?? state.data.engine;
    const report = state.data.engine === "name-based"
      ? state.data.report
          .replace(/^(\s*)NAME-BASED LVS REPORT$/m, "$1NAME-BASED N2N REPORT")
          .replace(/^([ \t]*)Layout([ \t]+)Source$/m, "$1     A$2     B")
          .replace(/^([ \t]*)(L|S)(?=[: -])/gm, (_line, indent: string, side: string) => `${indent}${side === "L" ? "A" : "B"}`)
          .replace(/^([ \t]*(?:Devices:|Nets:)[ \t]+)L (\d+)([ \t]+)S (?=\d)/gm, "$1A $2$3B ")
          .replace(/^([ \t]*A \d+ connections[ \t]+)S (?=\d)/gm, "$1B ")
      : state.data.report;

    return (
      <div style={{ margin: "0 0 8px", display: "flex", flexDirection: "column", flex: "1 1 auto", minHeight: 0 }}>
        <div style={sectionTitle}>{engName} report</div>
        <textarea
          readOnly
          value={report}
          style={{ ...textareaBase, flex: 1, cursor: "default", whiteSpace: "pre", fontFamily: "var(--mono)", fontSize: 11 }}
          spellCheck={false}
        />
      </div>
    );
  };

  /** vyges-lvs results: two columns (unchanged layout). */
  const renderVygesResults = () => (
    <div style={{ display: "flex", gap: 10, flex: "1 1 auto", minHeight: 0, overflow: "hidden", padding: "6px 10px 0" }}>
      <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "auto", minWidth: 0 }}>
        {renderJsonNote()}
        {renderPortChips()}
        {renderPropertyTable()}
        {renderReportInline()}
      </div>
      <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "auto", minWidth: 0 }}>
        {renderUnbalancedVyges()}
        {renderEvents()}
      </div>
    </div>
  );

  /** name-based results: one tab per result type. */
  const renderNameBasedResults = () => {
    if (state.phase !== "done") return null;
    const tabs: { id: NbTab; label: string; count: number | null }[] = [
      { id: "device", label: "Device Diffs", count: state.data.devices.length },
      { id: "property", label: "Property Diffs", count: state.data.json.property_diffs.length },
      { id: "report", label: "Report", count: null },
      { id: "nets", label: "Unbalanced Nets", count: state.data.json.unbalanced.filter((c) => c.what === "net").length },
    ];
    return (
      <div style={{ display: "flex", flexDirection: "column", flex: "1 1 auto", minHeight: 0, overflow: "hidden" }}>
        {renderJsonNote()}
        <div style={{ display: "flex", gap: 2, padding: "4px 10px 0", borderBottom: "1px solid var(--l2)", flex: "0 0 auto" }}>
          {tabs.map((t) => {
            const active = nbTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => selectTab(t.id)}
                style={{
                  fontSize: 11, fontWeight: active ? 600 : 400,
                  padding: "4px 10px", cursor: "pointer",
                  border: "1px solid var(--l2)", borderBottom: active ? "1px solid var(--card)" : "1px solid var(--l2)",
                  borderTopLeftRadius: 4, borderTopRightRadius: 4, marginBottom: -1,
                  background: active ? "var(--card)" : "var(--l1)",
                  color: active ? "var(--ink0)" : "var(--ink2)",
                }}
              >
                {t.label}{t.count != null ? ` (${t.count})` : ""}
              </button>
            );
          })}
        </div>
        <div style={{ flex: "1 1 auto", minHeight: 0, overflow: "auto", padding: "6px 10px", display: "flex", flexDirection: "column" }}>
          {nbTab === "device" && deviceDiffsBody()}
          {nbTab === "property" && propertyTableBody()}
          {nbTab === "nets" && renderUnbalancedNetsNameBased()}
          {nbTab === "report" && renderReportInline()}
        </div>
      </div>
    );
  };

  // ── Render ────────────────────────────────────────────────

  return (
    <div aria-label="N2N — Netlist-to-Netlist Comparison" style={{ display: "flex", flexDirection: "column", flex: "1 1 auto", minHeight: 0, background: "var(--card)" }}>
      {renderSummary()}

      <div ref={splitRef} style={{ flex: "1 1 auto", minHeight: 0, display: "flex", flexDirection: "column" }}>
        {/* Top: layout + schematic netlists */}
        <div style={{ flex: `0 0 ${topPct}%`, minHeight: 60, display: "flex", flexDirection: "column", overflow: "hidden" }}>
          {renderSideBySide()}
        </div>

        {/* Draggable divider */}
        <div
          onMouseDown={onSplitDown}
          title="Drag to resize"
          style={{
            flex: "0 0 auto", height: 6, cursor: "row-resize",
            background: "var(--l2)", display: "flex", alignItems: "center", justifyContent: "center",
            userSelect: "none",
          }}
        >
          <div style={{ width: 36, height: 2, borderRadius: 2, background: "var(--ink3)", opacity: 0.6 }} />
        </div>

        {/* Bottom: comparison results */}
        <div ref={reportRef} style={{ flex: "1 1 auto", minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        {/* Running banner — the previous result stays visible underneath. */}
        {running && (
          <div className="m" style={{ padding: "6px 20px", fontSize: 11, color: "var(--accent, #60a5fa)", textAlign: "center" }}>
            running {ENGINE_LABELS[engine] ?? engine}...
          </div>
        )}

        {state.phase === "done" && (
          state.data.engine === "name-based" ? renderNameBasedResults() : renderVygesResults()
        )}

        {state.phase === "error" && (
          <div style={{ padding: 16 }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: "var(--err)", display: "flex", alignItems: "center", gap: 6 }}>
              {Ic.warn} {state.error}
            </div>
            {state.detail && (
              <div style={{ fontSize: 10, color: "var(--ink2)", marginTop: 6, lineHeight: 1.5, whiteSpace: "pre-wrap" }}>
                {state.detail}
              </div>
            )}
          </div>
        )}

        {state.phase === "idle" && !running && (
          <div className="m" style={{ padding: 20, fontSize: 11, color: "var(--ink3)", textAlign: "center" }}>
            Enter two netlists and press Compare. Netlist A starts with the extracted netlist.
          </div>
        )}
        </div>
      </div>
    </div>
  );
}
