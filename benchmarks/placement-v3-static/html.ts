/**
 * Static HTML renderer for the placement v3 gallery.
 *
 * Everything produced here is plain HTML + relative links to real SVG files.
 * No scripts, no fetch, no external fonts, no CDN.
 */
import { AS_IN_DEMO_ID, MAIN_MODE_SPECS } from "./modes";
import {
  detailHref,
  fileId,
  jsonHref,
  schemaHref,
  sourceHref,
  svgHref,
  wideHref,
} from "./naming";
import type { DetailResult, ItemData, ModeResult, ModeMetrics, StaticReportMeta } from "./types";

export const STYLE_CSS = `:root { color-scheme: light; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #ffffff; color: #15181c; font: 14px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; }
a { color: #124a9c; text-decoration: none; }
a:hover { text-decoration: underline; }
code, .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace; font-size: 12px; }
.wrap { max-width: 1560px; margin: 0 auto; padding: 20px 24px 72px; }
header.hero { border-bottom: 2px solid #15181c; padding-bottom: 14px; margin-bottom: 18px; }
header.hero h1 { margin: 0 0 6px; font-size: 26px; line-height: 1.2; }
.sub { color: #4a5560; font-size: 13px; }
.badges { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 0; }
.badge { display: inline-block; border: 1px solid #c7ced6; border-radius: 4px; padding: 2px 7px; background: #f6f8fa; font-size: 12px; }
.badge.ok { border-color: #2e7d32; background: #eef7ee; color: #1e5221; }
.badge.fail { border-color: #b3261e; background: #fdeeee; color: #8c1d18; }
.badge.warn { border-color: #9a6700; background: #fff8e1; color: #6b4b00; }
.nav { display: flex; flex-wrap: wrap; gap: 12px; margin: 8px 0 4px; font-size: 13px; }
.nav a { border-bottom: 1px solid transparent; }
section.block { margin: 26px 0; }
h2 { font-size: 20px; margin: 26px 0 10px; padding-top: 4px; border-top: 1px solid #d8dde3; }
h3 { font-size: 16px; margin: 18px 0 8px; }
h4 { font-size: 14px; margin: 14px 0 6px; }
p { margin: 6px 0; }
ul, ol { margin: 6px 0 6px 22px; padding: 0; }
li { margin: 3px 0; }
.grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 440px), 1fr)); gap: 16px; }
.meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap: 4px 18px; font-size: 12.5px; margin: 8px 0; }
.meta div { overflow-wrap: anywhere; }
.meta b { color: #444d57; font-weight: 600; }
table { border-collapse: collapse; width: 100%; margin: 8px 0 12px; font-size: 12.5px; }
th, td { border: 1px solid #d8dde3; padding: 4px 7px; vertical-align: top; text-align: left; }
th { background: #f3f5f8; font-weight: 600; }
td.num, th.num { text-align: right; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: nowrap; }
tr.metric-group td { background: #f8f9fb; font-weight: 600; }
.table-scroll { overflow-x: auto; }
.toc { columns: 2; column-gap: 28px; font-size: 13px; }
.toc li { break-inside: avoid; }
.note { background: #f6f8fa; border-left: 3px solid #7a8794; padding: 8px 11px; margin: 8px 0; font-size: 12.5px; }
.note.warn { background: #fff8e1; border-left-color: #9a6700; }
.note.fail { background: #fdeeee; border-left-color: #b3261e; }
.note.ok { background: #eef7ee; border-left-color: #2e7d32; }
.preview-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 560px), 1fr)); gap: 14px; }
.fig { border: 1px solid #c7ced6; border-radius: 5px; background: #fff; overflow: hidden; }
.fig-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 10px; padding: 6px 9px; border-bottom: 1px solid #d8dde3; background: #f6f8fa; font-size: 12px; }
.fig-head .title { font-weight: 600; }
.fig-body { background: #fff; }
.native-scroll { overflow: auto; max-height: 560px; background: #fff; }
.native-scroll img { display: block; max-width: none; background: #fff; }
.full-scroll { overflow-x: auto; overflow-y: visible; background: #fff; border: 1px solid #d8dde3; border-radius: 4px; padding: 4px; margin: 6px 0 14px; }
.full-scroll img { display: block; max-width: none; background: #fff; }
.wide-scroll { overflow-x: auto; overflow-y: visible; background: #fff; border: 1px solid #d8dde3; border-radius: 4px; padding: 4px; margin: 6px 0 14px; }
.wide-scroll img { display: block; max-width: none; background: #fff; }
.fit-box { border: 1px solid #d8dde3; border-radius: 4px; padding: 6px; margin: 6px 0 14px; background: #fff; }
.fit-box img { display: block; width: 100%; max-width: 1100px; height: auto; background: #fff; }
.small { font-size: 11.5px; color: #4a5560; }
.mono-json { white-space: pre-wrap; overflow-wrap: anywhere; background: #f6f8fa; border: 1px solid #d8dde3; border-radius: 4px; padding: 8px; font-size: 11.5px; max-height: 340px; overflow: auto; }
.anchor-links { font-size: 12.5px; margin: 4px 0 10px; display: flex; flex-wrap: wrap; gap: 10px; }
footer { margin-top: 40px; border-top: 1px solid #d8dde3; padding-top: 10px; color: #4a5560; font-size: 12px; }
@media (max-width: 720px) {
  .wrap { padding: 12px 12px 48px; }
  header.hero h1 { font-size: 21px; }
  .toc { columns: 1; }
  .native-scroll { max-height: 420px; }
}
@media print {
  a { color: #000; }
  .fig, .full-scroll, .wide-scroll { break-inside: avoid; }
}
`;

const escHtml = (value: unknown): string =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const round1 = (v: number) => Math.round(v * 10) / 10;
const round2 = (v: number) => Math.round(v * 100) / 100;
const fmt = (v: number | undefined | null, digits = 1): string => {
  if (v === undefined || v === null || !Number.isFinite(v)) return "—";
  return digits === 0 ? String(Math.round(v)) : String(Number(v.toFixed(digits)));
};
const pctChange = (next: number | undefined, base: number | undefined): string => {
  if (next === undefined || base === undefined || !Number.isFinite(next) || !Number.isFinite(base) || base === 0) return "—";
  const p = (next / base - 1) * 100;
  return `${p >= 0 ? "+" : ""}${p.toFixed(1)}%`;
};

export function modeStatusBadge(mode: ModeResult | undefined): string {
  if (!mode) return `<span class="badge">not generated</span>`;
  if (mode.status === "ok") return `<span class="badge ok">ok</span>`;
  if (mode.status === "strict-failed") return `<span class="badge fail">strict failed</span>`;
  if (mode.status === "n/a") return `<span class="badge warn">n/a</span>`;
  return `<span class="badge fail">error</span>`;
}

function page(title: string, body: string, base = ""): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escHtml(title)}</title>
<link rel="stylesheet" href="${base}style.css">
</head>
<body>
<div class="wrap">
${body}
</div>
</body>
</html>
`;
}

function errorBlock(mode: ModeResult): string {
  const msg = mode.error || mode.reason || mode.strictFailureReason || "unknown failure";
  return `<div class="note fail"><b>${escHtml(mode.label)}:</b> ${mode.status === "strict-failed" ? "Strict row limit failed: " : "Error: "}${escHtml(msg)}</div>`;
}

function svgFigure(item: ItemData, mode: ModeResult, base: string, opts: { fit?: boolean; scrollClass?: string; containerWidth?: number } = {}): string {
  if (mode.status !== "ok" || !mode.svgPath) return errorBlock(mode);
  const href = `${base}${mode.svgPath}`;
  const w = Math.round(mode.svgWidth ?? 0);
  const h = Math.round(mode.svgHeight ?? 0);
  const alt = `${item.displayName} — ${mode.label}`;
  if (opts.fit) {
    const scale = opts.containerWidth && w > 0 ? Math.round((opts.containerWidth / w) * 100) : null;
    return `<figure class="fig" style="margin:0">
<figcaption class="fig-head"><span class="title">${escHtml(mode.label)}</span><span>Fit preview · ${scale !== null ? `scaled to ${scale}% of native` : "individually scaled to container"} · native ${w}×${h}px</span></figcaption>
<div class="fit-box"><a href="${href}"><img src="${href}" width="${w}" height="${h}" alt="${escHtml(alt)}" loading="eager"></a></div>
</figure>`;
  }
  const scroll = opts.scrollClass ?? "full-scroll";
  return `<figure class="fig" style="margin:0">
<figcaption class="fig-head"><span class="title">${escHtml(mode.label)}</span><span><span class="badge ok">${escHtml(mode.backend ?? "layout")}${mode.placementVersion ? ` · ${escHtml(mode.placementVersion)}` : ""}</span> · ${w}×${h}px · <a href="${href}" target="_blank" rel="noopener">open SVG</a></span></figcaption>
<div class="${scroll}"><a href="${href}" target="_blank" rel="noopener"><img src="${href}" width="${w}" height="${h}" alt="${escHtml(alt)}" loading="eager"></a></div>
</figure>`;
}

function metricCell(mode: ModeResult | undefined, pick: (m: ModeMetrics) => number, digits = 1): string {
  if (!mode || mode.status !== "ok" || !mode.m) {
    const text = mode ? (mode.status === "strict-failed" ? "strict failed" : mode.status === "n/a" ? "n/a" : "error") : "—";
    return `<td class="num">${escHtml(text)}</td>`;
  }
  return `<td class="num">${escHtml(fmt(pick(mode.m), digits))}</td>`;
}

interface MetricRowDef {
  group?: string;
  label: string;
  unit?: string;
  value?: (m: ModeMetrics) => number;
  digits?: number;
  raw?: (mode: ModeResult) => string;
}

const METRIC_ROWS: MetricRowDef[] = [
  { label: "Status", raw: (m) => m.status === "ok" ? "ok" : m.status },
  {
    label: "Backend / placement / fallback",
    raw: (m) => `${m.backend ?? "?"}${m.placementVersion ? ` / ${m.placementVersion}` : ""}${m.fallbackReason ? ` / fallback: ${m.fallbackReason}` : ""}`,
  },
  { label: "Logical rows (measured on final scene)", unit: "rows", value: (m) => m.rows, digits: 0 },
  { group: "Geometry" },
  { label: "Scene bbox width", unit: "px", value: (m) => m.bboxWidth },
  { label: "Scene bbox height", unit: "px", value: (m) => m.bboxHeight },
  { label: "Aspect ratio W/H", value: (m) => m.aspectRatio, digits: 2 },
  { label: "Wire length, merged total", unit: "px", value: (m) => m.wireLengthTotal },
  { label: "Wire length, signals only", unit: "px", value: (m) => m.wireLengthSignal },
  { label: "Rail bus length (horizontal)", unit: "px", value: (m) => m.railBusLength },
  { label: "Rail leads (vertical/other)", unit: "px", value: (m) => m.railLeadLength },
  { label: "Wire crossings", unit: "count", value: (m) => m.crossings, digits: 0 },
  { label: "Wire bends", unit: "count", value: (m) => m.bends, digits: 0 },
  { group: "Checks" },
  { label: "Symbol/body overlaps", unit: "count", value: (m) => m.symbolOverlaps, digits: 0 },
  { label: "Wire intrusions through foreign bodies", unit: "count", value: (m) => m.wireIntrusions, digits: 0 },
  { label: "Foreign contacts (T-junctions/overlaps)", unit: "count", value: (m) => m.foreignContacts, digits: 0 },
  { label: "Connectivity violations", unit: "count", value: (m) => m.connectivityViolations, digits: 0 },
  { label: "Label vs wire intersections", unit: "count", value: (m) => m.labelWireOverlaps, digits: 0 },
  { label: "Label vs label/device overlaps", unit: "count", value: (m) => m.labelOverlaps, digits: 0 },
  { label: "Explicit MOS bulk leads", unit: "count", value: (m) => m.explicitMosBulkLeads, digits: 0 },
  { label: "Semantic groups preserved", raw: (m) => (m.m ? `${m.m.semanticGroupsPreserved}/${m.m.semanticGroups}` : "—") },
  { label: "Electrical/graph check", raw: (m) => {
      const c = m.checks;
      if (!c) return "—";
      const n = c.graphViolations.length + c.electricalEquivalenceViolations.length;
      return n === 0 ? "pass (0 violations)" : `${n} violation(s)`;
    } },
  { group: "Timing (this run)" },
  { label: "Placement", unit: "ms", value: (m) => m.placementMs, digits: 2 },
  { label: "Routing", unit: "ms", value: (m) => m.routingMs, digits: 2 },
  { label: "Layout + scene total", unit: "ms", value: (m) => m.totalMs, digits: 1 },
];

export function metricsTable(modes: Array<{ label: string; mode?: ModeResult }>, opts: { relative?: boolean; baseMode?: ModeResult } = {}): string {
  const head = modes.map((m) => `<th class="num">${escHtml(m.label)}${opts.relative && m.mode?.m && opts.baseMode?.m ? " (Δ vs Legacy)" : ""}</th>`).join("");
  const rows: string[] = [];
  for (const row of METRIC_ROWS) {
    if (row.group) {
      rows.push(`<tr class="metric-group"><td colspan="${modes.length + 2}">${escHtml(row.group)}</td></tr>`);
      continue;
    }
    const cells = modes.map(({ mode }) => {
      if (row.raw) return `<td class="num" style="white-space:normal">${escHtml(row.raw(mode ?? ({ status: "error" } as ModeResult)))}</td>`;
      const pick = row.value!;
      const cell = metricCell(mode, pick, row.digits ?? 1);
      if (!opts.relative || !mode?.m || !opts.baseMode?.m) return cell;
      const delta = pctChange(pick(mode.m), pick(opts.baseMode.m));
      return `<td class="num">${escHtml(fmt(pick(mode.m), row.digits ?? 1))} <span class="small">(${escHtml(delta)})</span></td>`;
    }).join("");
    rows.push(`<tr><td>${escHtml(row.label)}${row.unit ? ` <span class="small">[${escHtml(row.unit)}]</span>` : ""}</td><td></td>${cells}</tr>`);
  }
  return `<div class="table-scroll"><table>
<thead><tr><th>Metric</th><th>Unit</th>${head}</tr></thead>
<tbody>${rows.join("\n")}</tbody>
</table></div>`;
}

function checksSummary(mode: ModeResult | undefined): string {
  if (!mode || !mode.checks) return "";
  const c = mode.checks;
  const issues = [
    ...c.graphViolations.map((v) => `graph: ${v}`),
    ...c.electricalEquivalenceViolations.map((v) => `electrical: ${v}`),
    ...c.connectivityErrors.map((v) => `connectivity: ${v}`),
    ...(c.sourceErrors ?? []).map((v) => `source: ${v}`),
  ];
  if (!issues.length) return "";
  return `<div class="note fail"><b>${escHtml(mode.label)} check issues:</b><ul>${issues.slice(0, 30).map((i) => `<li>${escHtml(i)}</li>`).join("")}${issues.length > 30 ? `<li>… ${issues.length - 30} more in JSON</li>` : ""}</ul></div>`;
}

function directSvgLinks(item: ItemData, base: string, includeAuto = true): string {
  const modes = [...MAIN_MODE_SPECS.map((s) => ({ label: s.short, mode: item.main[s.id] }))];
  if (includeAuto && item.auto) modes.push({ label: "As in demo", mode: item.auto });
  return modes
    .filter(({ mode }) => mode?.status === "ok" && mode.svgPath)
    .map(({ label, mode }) => `<a href="${base}${mode!.svgPath}" target="_blank" rel="noopener">SVG ${escHtml(label)}</a>`)
    .join(" · ");
}

function metaBlock(item: ItemData, base: string): string {
  const source = `${escHtml(item.sourceFile)} → <a href="${sourceHref(item, base)}">${escHtml(item.sourceLabel)}</a>`;
  return `<div class="meta">
<div><b>ID:</b> <code>${escHtml(item.id)}</code></div>
<div><b>Source:</b> ${source}</div>
<div><b>Format:</b> ${escHtml(item.format)}</div>
<div><b>Size:</b> ${item.components} devices, ${item.blocks} hierarchy blocks, ${item.nets} nets, ${item.ports} ports</div>
<div><b>SHA-256:</b> <code title="${escHtml(item.sha256)}">${escHtml(item.sha256.slice(0, 16))}…</code></div>
<div><b>Provenance:</b> ${escHtml(item.provenance)}</div>
<div><b>License:</b> ${escHtml(item.license)}</div>
<div><b>Category:</b> ${escHtml(item.category)}</div>
</div>`;
}

function itemLinks(item: ItemData, base: string, opts: { detail?: boolean } = {}): string {
  const links = [
    `<a href="${schemaHref(item.id, base)}">Schema page</a>`,
    `<a href="${wideHref(item.id, base)}">1:1 page</a>`,
    opts.detail !== false && item.details ? `<a href="${detailHref(item.id, base)}">Details: shapes / rails / OP / row limit</a>` : "",
    `<a href="${sourceHref(item, base)}">Source netlist</a>`,
    `<a href="${jsonHref(item.id, base)}">JSON</a>`,
    directSvgLinks(item, base),
  ].filter(Boolean);
  return `<div class="anchor-links">${links.join(" · ")}</div>`;
}

function compactSummaryRow(item: ItemData, base: string): string {
  const cell = (id: string, pick: (m: ModeMetrics) => string) => {
    const m = item.main[id];
    if (!m || m.status !== "ok" || !m.m) return `<td class="num">${m ? escHtml(m.status === "strict-failed" ? "strict failed" : "error") : "—"}</td>`;
    return `<td class="num">${escHtml(pick(m.m))}</td>`;
  };
  const dims = (id: string) => cell(id, (m) => `${fmt(m.bboxWidth, 0)}×${fmt(m.bboxHeight, 0)}`);
  const wire = (id: string) => cell(id, (m) => fmt(m.wireLengthTotal, 0));
  const rows = (id: string) => cell(id, (m) => `${fmt(m.rows, 0)}`);
  const cross = (id: string) => cell(id, (m) => fmt(m.crossings, 0));
  const links = [
    `<a href="${schemaHref(item.id, base)}">schema</a>`,
    `<a href="${wideHref(item.id, base)}">1:1</a>`,
    item.details ? `<a href="${detailHref(item.id, base)}">details</a>` : "",
    `<a href="${sourceHref(item, base)}">source</a>`,
    `<a href="${jsonHref(item.id, base)}">json</a>`,
  ].filter(Boolean).join(" · ");
  return `<tr>
<td>${item.order !== null ? `${item.order}. ` : ""}<a href="${schemaHref(item.id, base)}">${escHtml(item.displayName)}</a><br><span class="small"><code>${escHtml(item.id)}</code> · ${item.components}d/${item.blocks}b · ${escHtml(item.format)}</span></td>
<td class="num">${dims("legacy")}</td><td class="num">${rows("legacy")}</td><td class="num">${wire("legacy")}</td>
<td class="num">${dims("v2-analog")}</td><td class="num">${rows("v2-analog")}</td><td class="num">${wire("v2-analog")}</td>
<td class="num">${dims("v3-analog")}</td><td class="num">${rows("v3-analog")}</td><td class="num">${wire("v3-analog")}</td>
<td class="num">${cross("legacy")} / ${cross("v2-analog")} / ${cross("v3-analog")}</td>
<td>${modeStatusBadge(item.main["legacy"])} ${modeStatusBadge(item.main["v2-analog"])} ${modeStatusBadge(item.main["v3-analog"])}</td>
<td>${links}</td>
</tr>`;
}

function failureCount(items: ItemData[]): { ok: number; failed: number; errors: string[] } {
  let ok = 0;
  const errors: string[] = [];
  for (const item of items) {
    let itemOk = true;
    for (const spec of MAIN_MODE_SPECS) {
      const mode = item.main[spec.id];
      if (!mode || mode.status !== "ok") {
        itemOk = false;
        errors.push(`${item.id} ${spec.id}: ${mode?.status ?? "missing"} ${mode?.error ?? mode?.reason ?? ""}`.trim());
      }
    }
    if (itemOk) ok += 1;
  }
  return { ok, failed: items.length - ok, errors };
}

function electricalSummary(items: ItemData[]): { checked: number; violations: number; details: string[] } {
  let checked = 0;
  let violations = 0;
  const details: string[] = [];
  for (const item of items) {
    for (const spec of MAIN_MODE_SPECS) {
      const mode = item.main[spec.id];
      if (!mode || !mode.checks) continue;
      checked += 1;
      const list = [...mode.checks.graphViolations, ...mode.checks.electricalEquivalenceViolations];
      if (list.length) {
        violations += list.length;
        details.push(`${item.id} ${spec.id}: ${list.join("; ")}`);
      }
    }
  }
  return { checked, violations, details };
}

function observations(items: ItemData[]): string[] {
  const out: string[] = [];
  let v3LessWidth = 0;
  let v3LessWire = 0;
  let v3LessCross = 0;
  let v3MoreWire = 0;
  let v3MoreWidth = 0;
  for (const item of items) {
    const l = item.main["legacy"]?.m;
    const v3 = item.main["v3-analog"]?.m;
    if (!l || !v3) continue;
    if (v3.bboxWidth < l.bboxWidth) v3LessWidth += 1;
    if (v3.wireLengthTotal < l.wireLengthTotal) v3LessWire += 1;
    if (v3.crossings < l.crossings) v3LessCross += 1;
    if (v3.wireLengthTotal > l.wireLengthTotal) v3MoreWire += 1;
    if (v3.bboxWidth > l.bboxWidth) v3MoreWidth += 1;
  }
  out.push(`In the shared Semantic / OP Off / continuous comparison on this run, v3 Analog has smaller width than Legacy on ${v3LessWidth}/${items.length} items, smaller merged wire length on ${v3LessWire}/${items.length}, fewer crossings on ${v3LessCross}/${items.length}; larger width on ${v3MoreWidth} and longer wire on ${v3MoreWire}. These counts are descriptive only; per-item ratios and thresholds are in the benchmark report.`);
  const fallbacks = items.filter((i) => i.main["v3-analog"]?.fallbackReason || i.main["v3-analog"]?.placementVersion === "v1");
  if (fallbacks.length) {
    out.push(`Explicit non-v3 fallbacks in v3 Analog: ${fallbacks.map((i) => `${i.id} (${i.main["v3-analog"]?.fallbackReason ?? i.main["v3-analog"]?.diagnostics?.strategy ?? "fallback"})`).join("; ")}. The fallback is shown in the table and is not counted as a v3 placement result.`);
  }
  const missingChecks = items.filter((i) => Object.values(i.main).some((m) => m.checks && (m.checks.graphViolations.length || m.checks.electricalEquivalenceViolations.length)));
  out.push(missingChecks.length ? `Items with graph/electrical check violations: ${missingChecks.map((i) => i.id).join(", ")}.` : "Graph/electrical checks passed for every main mode result in this gallery (device keys, kinds, terminal net maps, named nets, ports and hierarchy blocks compared against the source-baseline scene).");
  out.push("Readability: captions use the existing vector renderer at explicit CSS px sizes with the same symbol templates, font sizes and renderer options in all three comparison columns. Long schemas scroll horizontally at native size; the separate Fit blocks are labelled individually scaled and must not be used for size comparisons.");
  return out;
}

export interface IndexData {
  meta: StaticReportMeta;
  demos: ItemData[];
  regression: { historical: ItemData[]; fixtures: ItemData[] };
  manifestPresent: boolean;
}

export function renderIndex(data: IndexData): string {
  const { meta, demos } = data;
  const counts = failureCount(demos);
  const elec = electricalSummary(demos);
  const obs = observations(demos);
  const nav = `<nav class="nav">
<a href="index.html">Gallery index</a>
<a href="methodology.html">Methodology &amp; reproduction</a>
<a href="regression.html">Regression set (18 historical + 28 fixtures)</a>
<a href="operating-regions.html">v4 operating regions</a>
<a href="independent-groups.html">v4 independent groups</a>
<a href="manifest.json">manifest.json</a>
</nav>`;
  const hero = `<header class="hero">
<h1>NetlistDraw placement v3 — static SVG schematic gallery</h1>
<div class="sub">Public demo set: all ${demos.length} examples from the shared demo registry, in demo-menu order, plus separate shape/rail/OP/row-limit and regression pages. Plain HTML + CSS + vector SVG; no JavaScript, fetch, CDN or backend required.</div>
<div class="badges">
<span class="badge">generated ${escHtml(meta.generatedAt)}</span>
<span class="badge">mmo-chip-a ${escHtml((meta.mmo.sha ?? "unknown").slice(0, 12))}${meta.mmo.dirty ? " (dirty)" : ""} · v${escHtml(meta.mmo.version ?? "?")}</span>
<span class="badge">NetlistDraw ${escHtml((meta.netlistdraw.sha ?? "unknown").slice(0, 12))}${meta.netlistdraw.dirty ? " (dirty)" : ""} · v${escHtml(meta.netlistdraw.version ?? "?")}</span>
<span class="badge">Node ${escHtml(meta.node)} · ${escHtml(meta.platform)}</span>
<span class="badge">${meta.generationMode === "full" ? "full generation" : "demo-only fast generation"}</span>
<span class="badge ${counts.failed === 0 ? "ok" : "fail"}">${counts.ok}/${demos.length} demo schemas fully rendered (3/3 main modes)</span>
<span class="badge ${elec.violations === 0 ? "ok" : "fail"}">electrical/graph checks: ${elec.checked - elec.violations}/${elec.checked} mode results clean</span>
${meta.netlistdraw.packageHash ? `<span class="badge">linked package SHA-256 ${escHtml(meta.netlistdraw.packageHash.slice(0, 16))}…</span>` : ""}
</div>
${nav}
</header>`;

  const failures = counts.errors.length
    ? `<div class="note fail"><b>Rendering failures (${counts.errors.length}) - counted in the denominator, not hidden:</b><ul>${counts.errors.map((e) => `<li>${escHtml(e)}</li>`).join("")}</ul></div>`
    : `<div class="note ok">All ${demos.length} demo schemas rendered successfully for Legacy, v2 Analog and v3 Analog. Any single-mode failure would remain listed here and in its section.</div>`;

  // Direct review links: featured demos plus the mandatory regression detail breakdowns
  // (14x8, p15, p17, p19, p23, p26) and the worst-regression triggers, if present in this run.
  const regressionItems = [...data.regression.historical, ...data.regression.fixtures];
  const allItems = [...demos, ...regressionItems];
  const findItem = (prefix: string) => allItems.find((i) => i.id === prefix || i.id.startsWith(prefix));
  const detailLinkFor = (item: ItemData) => {
    const links = [
      item.details ? `<a href="${detailHref(item.id)}">details</a>` : "",
      `<a href="${schemaHref(item.id)}">schema</a>`,
      item.main["v3-analog"]?.svgPath ? `<a href="${item.main["v3-analog"]!.svgPath}">v3 SVG</a>` : "",
    ].filter(Boolean).join(" � ");
    return `<li><b>${escHtml(item.displayName)}</b> <code>${escHtml(item.id)}</code> - ${links}</li>`;
  };
  const featuredDemoItems = ["lm2937-hierarchy", "amschem-bandgap-14", "ldo"]
    .map((id) => demos.find((d) => d.id === id))
    .filter((d): d is ItemData => !!d);
  const featuredRegression = ["p12-", "p15-", "p17-", "p19-", "p23-", "p26-"]
    .map((prefix) => findItem(prefix))
    .filter((d, idx, arr): d is ItemData => !!d && arr.indexOf(d) === idx);
  const worstTriggerItems: ItemData[] = [];
  for (const item of regressionItems) {
    const l = item.main["legacy"]?.m;
    const v3 = item.main["v3-analog"]?.m;
    if (!l || !v3) continue;
    if (
      v3.wireLengthTotal > l.wireLengthTotal * 1.2 ||
      v3.bboxWidth > l.bboxWidth * 1.5 ||
      v3.crossings >= l.crossings + 3
    ) {
      worstTriggerItems.push(item);
    }
  }
  const featured = `<section class="block" id="review-links">
<h2>Direct review links</h2>
<p class="small">The 10-minute review route: featured public demos, then the mandatory regression detail breakdowns (14x8 = p12, p15, p17, p19, p23, p26), then any worst-regression triggers from this generation. Details pages hold v3 Analog/Compact/Wide, Global/Distributed/Auto, OP Off/Low/Balanced/High and Soft/Strict boundary evidence; the full 20..1 p12 sweep lives only on its details page, not in this start DOM.</p>
<div class="grid2">
<div><h3>Featured public demos</h3><ul>${featuredDemoItems.map(detailLinkFor).join("") || `<li>No featured demos generated.</li>`}</ul></div>
<div><h3>Mandatory regression breakdowns</h3>${featuredRegression.length ? `<ul>${featuredRegression.map(detailLinkFor).join("")}</ul>` : `<p class="small">Regression detail pages are generated only by the full command (<code>npm run benchmark:v3:generate</code>). See <a href="regression.html">regression.html</a>.</p>`}</div>
</div>
${worstTriggerItems.length ? `<h3>Worst-regression triggers</h3><ul>${worstTriggerItems.map(detailLinkFor).join("")}</ul>` : ""}
<div class="anchor-links"><a href="regression.html">Regression set and trigger table</a> � <a href="methodology.html">Methodology, versions and P0/P1</a> � <a href="operating-regions.html">v4 operating regions (real WASM OP)</a> � <a href="independent-groups.html">v4 independent groups</a> � <a href="manifest.json">manifest.json</a></div>
</section>`;
  const elecDetails = elec.details.length
    ? `<div class="note fail"><b>Electrical/graph violations:</b><ul>${elec.details.slice(0, 40).map((d) => `<li>${escHtml(d)}</li>`).join("")}</ul></div>`
    : "";

  const summaryTable = `<div class="table-scroll"><table>
<thead><tr>
<th rowspan="2"># / Demo</th>
<th colspan="3" class="num">Legacy</th>
<th colspan="3" class="num">v2 Analog</th>
<th colspan="3" class="num">v3 Analog</th>
<th rowspan="2" class="num">Crossings L / v2 / v3</th>
<th rowspan="2">Status</th>
<th rowspan="2">Links</th>
</tr><tr>
<th class="num">W×H px</th><th class="num">rows</th><th class="num">wire px</th>
<th class="num">W×H px</th><th class="num">rows</th><th class="num">wire px</th>
<th class="num">W×H px</th><th class="num">rows</th><th class="num">wire px</th>
</tr></thead>
<tbody>${demos.map((item) => compactSummaryRow(item, "")).join("\n")}</tbody>
</table></div>`;

  const toc = `<ol class="toc">${demos.map((item) => `<li><a href="#demo-${fileId(item.id)}">${escHtml(item.displayName)}</a></li>`).join("")}</ol>`;

  const sections = demos.map((item) => {
    const modeCols = MAIN_MODE_SPECS.map((s) => ({ label: s.short, mode: item.main[s.id] }));
    const mainPreviews = MAIN_MODE_SPECS.map((s) => {
      const mode = item.main[s.id];
      return mode && mode.status === "ok"
        ? svgFigure(item, { ...mode, label: s.short }, "", { scrollClass: "native-scroll" })
        : `<div class="note fail"><b>${escHtml(s.short)}:</b> ${escHtml(mode?.error ?? mode?.reason ?? "missing result")}</div>`;
    }).join("\n");
    const autoRow = item.auto
      ? `<div class="note"><b>As in demo (Auto):</b> ${modeStatusBadge(item.auto)} backend <code>${escHtml(item.auto.backend ?? "?")}</code>${item.auto.placementVersion ? ` / <code>${escHtml(item.auto.placementVersion)}</code>` : ""}${item.auto.fallbackReason ? ` · fallback reason: ${escHtml(item.auto.fallbackReason)}` : ""} · rows ${escHtml(fmt(item.auto.m?.rows, 0))} · ${escHtml(fmt(item.auto.m?.bboxWidth, 0))}×${escHtml(fmt(item.auto.m?.bboxHeight, 0))} px · wire ${escHtml(fmt(item.auto.m?.wireLengthTotal, 0))} px · <a href="${schemaHref(item.id)}">open schema page</a> · ${directSvgLinks(item, "", true)}</div>`
      : "";
    const checks = MAIN_MODE_SPECS.map((s) => checksSummary(item.main[s.id])).join("");
    const autoChecks = item.auto ? checksSummary(item.auto) : "";
    return `<section class="block" id="demo-${fileId(item.id)}">
<h2>${item.order ?? "?"}. ${escHtml(item.displayName)}</h2>
<div class="sub">${escHtml(item.category)} · ${escHtml(item.format)} · ${item.components} devices · ${item.blocks} blocks · ${item.nets} nets</div>
${metaBlock(item, "")}
${itemLinks(item, "")}
${metricsTable(modeCols)}
${checks}
${autoRow}
${autoChecks}
<div class="preview-grid">${mainPreviews}</div>
</section>`;
  }).join("\n");

  const body = `${hero}
<section class="block" id="summary">
<h2>Summary table</h2>
<p class="small">Shared comparison: Semantic engine, OP Off, continuous rails, same skin/symbol renderer, same renderer options (light theme, 24px padding, label font 10, value font 9). Wire length is merged collinear wire length per net (rail bus + rail leads + signal), in SVG user units (= CSS px at 1:1). Bbox is the final scene layout bbox before CSS Fit or scrolling. Crossings, bends, overlaps and contacts are counted on the source geometry before display scaling.</p>
${summaryTable}
</section>
<section class="block" id="observations">
<h2>Observations and readability</h2>
<ul>${obs.map((o) => `<li>${escHtml(o)}</li>`).join("")}</ul>
${failures}
${elecDetails}
<div class="note">Electrical equivalence check compares every generated scene with the source baseline: device keys/kinds, terminal-to-net maps, named nets, ports and hierarchy blocks. It does not claim electrical simulation sign-off; see OP section per schema page and the benchmark report for the independent OP relation checks.</div>
</section>
${featured}
<section class="block" id="limitations">
<h2>Limitations of this gallery</h2>
<ul>
<li>Public demo inputs are never modified and no models are invented. OP comparisons are only shown where a real ngspice-compatible deck exists; otherwise the schema detail page shows N/A with the concrete reason.</li>
<li>Timing values in the tables are single-run measurements from this generation; statistically repeated timing (warm-up + ≥5 repeats) lives in the companion benchmark report.</li>
<li>The interactive MMO/NetlistDraw editor remains separate; this gallery is the static evidence and requires no backend.</li>
<li>See <a href="methodology.html">Methodology &amp; reproduction</a> for commands, versions, fallback rules, P0/P1 status and what was not verified.</li>
</ul>
</section>
<section class="block" id="toc">
<h2>Contents — all ${demos.length} public demos</h2>
${toc}
</section>
${sections}
<footer>Generated locally from mmo-chip-a and NetlistDraw working trees. No external resources, no scripts. Regenerate with the commands on <a href="methodology.html">Methodology</a>.</footer>`;
  return page("NetlistDraw placement v3 — static SVG schematic gallery", body);
}

export interface SchemaPageContext {
  item: ItemData;
  prev?: ItemData;
  next?: ItemData;
  meta: StaticReportMeta;
}

export function renderSchemaPage(ctx: SchemaPageContext): string {
  const { item, prev, next, meta } = ctx;
  const modeCols = MAIN_MODE_SPECS.map((s) => ({ label: s.short, mode: item.main[s.id] }));
  const nativeFigs = MAIN_MODE_SPECS.map((s) => `<h3 id="${s.id}">${escHtml(s.short)}</h3>${item.main[s.id]?.status === "ok" ? svgFigure(item, { ...item.main[s.id], label: s.short }, "../", { scrollClass: "full-scroll" }) : errorBlock(item.main[s.id] ?? ({ label: s.short, status: "error", options: {}, error: "missing" } as ModeResult))}`).join("\n");
  const fits = MAIN_MODE_SPECS.map((s) => {
    const mode = item.main[s.id];
    return mode && mode.status === "ok" ? svgFigure(item, { ...mode, label: s.short }, "../", { fit: true, containerWidth: 1100 }) : errorBlock(mode ?? ({ label: s.short, status: "error", options: {}, error: "missing" } as ModeResult));
  }).join("\n");
  const auto = item.auto;
  const autoSection = auto
    ? `<section class="block" id="as-in-demo">
<h2>As in demo — actual Auto / fallbacks</h2>
<div class="note">This is the exact default-app option set (engine <code>auto</code>, rails <code>auto</code>, strategy BRANDES_KOEPF, direction DOWN, compaction 2, spacing 50, favorStraightEdges, hierarchy preserved, cells). It is kept separate from the shared comparison; its backend/fallback is <code>${escHtml(auto.backend ?? "?")}</code>${auto.placementVersion ? ` / <code>${escHtml(auto.placementVersion)}</code>` : ""}${auto.fallbackReason ? ` — ${escHtml(auto.fallbackReason)}` : ""}. ${auto.status === "ok" ? `Actual SVG size ${Math.round(auto.svgWidth ?? 0)}×${Math.round(auto.svgHeight ?? 0)} px.` : `Status: ${escHtml(auto.status)} ${escHtml(auto.error ?? auto.reason ?? "")}`}</div>
${metricsTable([{ label: "As in demo (Auto)", mode: auto }])}
${checksSummary(auto)}
${auto.status === "ok" ? `<h3 id="as-in-demo-native">As in demo — native 1:1</h3>${svgFigure(item, { ...auto, label: "As in demo (Auto)" }, "../", { scrollClass: "full-scroll" })}` : errorBlock(auto)}
</section>`
    : "";

  const cells = item.cells && item.cells.length
    ? `<section class="block" id="cells">
<h2>Hierarchy child cells</h2>
<p class="small">Child subcircuit drawings built from the same source hierarchy (hierarchy preserved in the primary result). Each cell is rendered as its own vector SVG.</p>
<div class="grid2">${item.cells.map((cell) => `<figure class="fig" style="margin:0">
<figcaption class="fig-head"><span class="title">${escHtml(cell.name)} <span class="small">(${escHtml(cell.netlistName)})</span></span><span>${escHtml(cell.backend ?? "layout")}${cell.placementVersion ? ` · ${escHtml(cell.placementVersion)}` : ""} · ${Math.round(cell.svgWidth)}×${Math.round(cell.svgHeight)} px · <a href="../${cell.svgPath}" target="_blank" rel="noopener">open SVG</a></span></figcaption>
<div class="full-scroll"><a href="../${cell.svgPath}" target="_blank" rel="noopener"><img src="../${cell.svgPath}" width="${Math.round(cell.svgWidth)}" height="${Math.round(cell.svgHeight)}" alt="${escHtml(cell.name)}" loading="eager"></a></div>
</figure>`).join("\n")}</div>
</section>`
    : "";

  const navPrevNext = `<div class="nav">
${prev ? `<a href="${schemaHref(prev.id, "../")}">← Previous: ${escHtml(prev.displayName)}</a>` : ""}
<a href="../index.html">Gallery index</a>
${next ? `<a href="${schemaHref(next.id, "../")}">Next: ${escHtml(next.displayName)} →</a>` : ""}
</div>`;

  const body = `${navPrevNext}
<header class="hero">
<h1>${item.order !== null ? `${item.order}. ` : ""}${escHtml(item.displayName)}</h1>
<div class="sub">${item.kind === "demo" ? "Public demo" : `Regression ${item.suite === "historical" ? "historical fixture" : "fixture"}`} · ${escHtml(item.category)}</div>
${metaBlock(item, "../")}
${itemLinks(item, "../")}
</header>
<section class="block" id="main">
<h2>Main comparison — Semantic, OP Off, continuous rails</h2>
${metricsTable(modeCols)}
${MAIN_MODE_SPECS.map((s) => checksSummary(item.main[s.id])).join("")}
<div class="anchor-links">${MAIN_MODE_SPECS.map((s) => `<a href="#${s.id}">${escHtml(s.short)} 1:1 preview</a>`).join(" · ")} · <a href="#fit">Fit previews (individually scaled)</a> · <a href="#as-in-demo">As in demo</a> · <a href="${wideHref(item.id, "../")}">separate 1:1 page</a></div>
</section>
<section class="block" id="native">
<h2>Native 1:1 figures — SVG user units at explicit CSS px</h2>
<p class="small">Each SVG is rendered with the same symbol templates and renderer options for all three versions; 1 SVG user unit maps to 1 CSS px (no per-figure scaling). Wide drawings scroll horizontally inside their box; the SVG itself opens at full resolution.</p>
${nativeFigs}
</section>
<section class="block" id="fit">
<h2>Fit previews — individually scaled</h2>
<div class="note warn">These previews are scaled to fit a 1100px column and are individually scaled per version. Use them for overview only, not for comparing size or stroke/text scale. Native 1:1 figures are above.</div>
${fits}
</section>
${autoSection}
${cells}
<section class="block" id="files">
<h2>Files and raw data</h2>
<ul>
<li><a href="${sourceHref(item, "../")}">Exact input copy (${escHtml(item.sourceLabel)})</a></li>
<li><a href="${jsonHref(item.id, "../")}">Item JSON (all modes, metrics, diagnostics)</a></li>
<li><a href="${wideHref(item.id, "../")}">1:1 wide page with horizontal scrolling</a></li>
${item.details ? `<li><a href="${detailHref(item.id, "../")}">Details: v3 Analog/Compact/Wide, Global/Distributed/Auto, OP Off/Low/Balanced/High, Soft/Strict</a></li>` : ""}
<li><a href="../manifest.json">manifest.json</a></li>
</ul>
</section>
${item.kind === "regression" ? `<div class="note">This page belongs to the separate regression set, not the 21-demo showcase.</div>` : ""}
${navPrevNext}
<footer>Generated ${escHtml(meta.generatedAt)} · mmo ${escHtml((meta.mmo.sha ?? "unknown").slice(0, 12))} · NetlistDraw ${escHtml((meta.netlistdraw.sha ?? "unknown").slice(0, 12))}</footer>`;
  return page(`${item.displayName} — ${item.kind === "demo" ? "demo" : "regression"} schema`, body, "../");
}

export function renderWidePage(ctx: SchemaPageContext): string {
  const { item, prev, next } = ctx;
  const figures = [
    ...MAIN_MODE_SPECS.map((s) => ({ id: s.id, label: s.short, mode: item.main[s.id] })),
    ...(item.auto ? [{ id: AS_IN_DEMO_ID, label: "As in demo (Auto)", mode: item.auto }] : []),
  ];
  const blocks = figures.map(({ id, label, mode }) => {
    if (!mode || mode.status !== "ok" || !mode.svgPath) {
      return `<h3 id="${escHtml(id)}">${escHtml(label)}</h3>${mode ? errorBlock({ ...mode, label }) : `<div class="note fail">Missing result for ${escHtml(label)}</div>`}`;
    }
    const w = Math.round(mode.svgWidth ?? 0);
    const h = Math.round(mode.svgHeight ?? 0);
    return `<h3 id="${escHtml(id)}">${escHtml(label)}</h3>
<div class="sub">Native SVG ${w}×${h}px · <a href="../${mode.svgPath}" target="_blank" rel="noopener">open SVG</a> · backend ${escHtml(mode.backend ?? "?")}${mode.placementVersion ? ` / ${escHtml(mode.placementVersion)}` : ""}</div>
<div class="wide-scroll"><a href="../${mode.svgPath}" target="_blank" rel="noopener"><img src="../${mode.svgPath}" width="${w}" height="${h}" alt="${escHtml(item.displayName)} — ${escHtml(label)}" loading="eager"></a></div>`;
  }).join("\n");
  const body = `<nav class="nav">
<a href="../index.html">Gallery index</a>
<a href="${schemaHref(item.id, "../")}">← Schema page</a>
${prev ? `<a href="${wideHref(prev.id, "../")}">← ${escHtml(prev.displayName)}</a>` : ""}
${next ? `<a href="${wideHref(next.id, "../")}">${escHtml(next.displayName)} →</a>` : ""}
</nav>
<header class="hero">
<h1>1:1 native page — ${escHtml(item.displayName)}</h1>
<div class="sub">Common scale system: every SVG on this page is displayed at its explicit native CSS px size (1 SVG user unit = 1 CSS px), same symbol template size for all modes; scroll horizontally and vertically instead of shrinking. Use the <a href="${schemaHref(item.id, "../")}#fit">Fit section on the schema page</a> for overview only.</div>
${metaBlock(item, "../")}
</header>
<section class="block">
<h2>Native figures</h2>
${blocks}
</section>
<div class="nav"><a href="${schemaHref(item.id, "../")}">← Back to schema page</a> <a href="../index.html">Gallery index</a></div>`;
  return page(`1:1 ${item.displayName} — placement v3 static benchmark`, body, "../");
}

function diagnosticsPretty(value: unknown): string {
  return escHtml(JSON.stringify(value, null, 2));
}

function searchDiagnosticsSection(mode: ModeResult | undefined): string {
  if (!mode || mode.status !== "ok" || !mode.diagnostics) return "";
  const d = mode.diagnostics as any;
  const search = d.search;
  if (!search) return "";
  const candidates: any[] = Array.isArray(search.candidates) ? search.candidates : [];
  const candidateRows = candidates.slice(0, 60).map((c) => `<tr>
<td><code>${escHtml(c.id)}</code></td><td class="num">${escHtml(fmt(c.targetRows, 0))}</td><td class="num">${escHtml(fmt(c.actualRows, 0))}</td>
<td class="num">${escHtml(fmt(c.width, 0))}</td><td class="num">${escHtml(fmt(c.height, 0))}</td><td>${c.accepted ? "accepted" : "rejected"}</td>
<td>${escHtml(c.routed === false ? "not routed" : "routed")}</td><td>${escHtml(c.reason ?? c.rejectedReason ?? "")}</td>
<td class="mono">${escHtml(String(c.geometrySignature ?? c.signature ?? "").slice(0, 16))}</td>
</tr>`).join("");
  return `<section class="block" id="search">
<h2>v3 placement/search diagnostics</h2>
<div class="meta">
<div><b>Shape:</b> ${escHtml(String(search.shape ?? ""))}</div>
<div><b>Selected candidate:</b> <code>${escHtml(String(search.selectedCandidate ?? ""))}</code></div>
<div><b>Candidate count:</b> ${escHtml(String(search.candidateCount ?? "?"))} · routed finalists ${escHtml(String(search.routedFinalists ?? "?"))} · dominance filtered ${escHtml(String(search.dominanceFiltered ?? "?"))}</div>
<div><b>Natural / baseline / selected rows:</b> ${escHtml(String(search.naturalHeight ?? d.structRows ?? "?"))} / ${escHtml(String(search.baselineRows ?? "?"))} / ${escHtml(String(search.selectedHeight ?? d.actualRows ?? "?"))}</div>
<div><b>Targets searched:</b> ${escHtml(Array.isArray(search.targetRowsSearched) ? search.targetRowsSearched.join(", ") : "n/a")}</div>
<div><b>Distinct normalized geometries:</b> ${escHtml(String(search.distinctGeometries ?? search.distinctGeometryCount ?? "n/a"))}${search.searchedAboveNatural !== undefined ? ` · searched above natural: ${escHtml(String(search.searchedAboveNatural))}` : ""}</div>
</div>
${search.routedFinalists === 1 ? `<div class="note warn"><b>Single routed finalist.</b> See the candidate table: every alternative carries its explicit rejection reason (dominance, Soft guard, height limit or routing failure). For p17/p19/p23 this page records whether the other candidates were rejected by proven constraints or only by the search budget.</div>` : ""}
${search.cost ? `<details><summary>Selected placement cost breakdown</summary><pre class="mono-json">${diagnosticsPretty(search.cost)}</pre></details>` : ""}
${search.refinement ? `<details><summary>Refinement evidence (before/after)</summary><pre class="mono-json">${diagnosticsPretty(search.refinement)}</pre></details>` : ""}
${search.softGuard ? `<details><summary>Soft guard per-candidate decisions</summary><pre class="mono-json">${diagnosticsPretty(search.softGuard)}</pre></details>` : ""}
<div class="table-scroll"><table>
<thead><tr><th>Candidate</th><th class="num">Target rows</th><th class="num">Actual rows</th><th class="num">W</th><th class="num">H</th><th>Decision</th><th>Routed?</th><th>Reason</th><th>Geometry signature</th></tr></thead>
<tbody>${candidateRows || `<tr><td colspan="9">No candidate list recorded.</td></tr>`}</tbody>
</table></div>
${candidates.length > 60 ? `<p class="small">Showing first 60 of ${candidates.length} candidates; full list in item JSON.</p>` : ""}
</section>`;
}

function railDiagnosticsSection(modes: Record<string, ModeResult>, autoKey: string): string {
  const all: string[] = [];
  let autoInfo = "";
  for (const [key, mode] of Object.entries(modes)) {
    const search = (mode.diagnostics as any)?.search;
    if (!search) continue;
    const effective = search.railModeEffective;
    const reasons = search.railReasons;
    const rails = search.supplyRails;
    if (key === autoKey && (effective || reasons || rails)) {
      autoInfo = `<details open><summary>Per-net rail decision (${escHtml(mode.label)})</summary>
${effective ? `<p><b>Effective rail mode:</b> <code>${escHtml(JSON.stringify(effective))}</code></p>` : ""}
${reasons ? `<p><b>Reasons:</b> <code>${escHtml(JSON.stringify(reasons))}</code></p>` : ""}
${Array.isArray(rails) && rails.length ? `<div class="table-scroll"><table><thead><tr><th>Rail net</th><th>Role/domain</th><th>Selected mode</th><th>Reason</th></tr></thead><tbody>${rails.map((r: any) => `<tr><td>${escHtml(r.name ?? r.netId)}</td><td>${escHtml(r.role ?? r.domain ?? r.kind ?? "")}</td><td>${escHtml(r.mode ?? r.selected ?? "")}</td><td>${escHtml(r.reason ?? "")}</td></tr>`).join("")}</tbody></table></div>` : ""}
</details>`;
      continue;
    }
    if (effective || reasons || rails) {
      all.push(`<li><code>${escHtml(key)}</code>: ${escHtml(JSON.stringify({ effective, reasons, rails })).slice(0, 1200)}</li>`);
    }
  }
  return `<section class="block" id="rails">
<h2>Rail policy: Global / Distributed / Auto</h2>
<p class="small">Global is v3's continuous/global rails; Distributed asks for separate local rails; Auto is the explicit-option-unset v3 default (per-net decisions and reasons shown below). Explicit Global/Distributed choices take priority.</p>
${autoInfo}
${all.length ? `<details><summary>Other rail diagnostics</summary><ul>${all.join("")}</ul></details>` : ""}
</section>`;
}

function detailModeTable(modes: Array<{ label: string; mode?: ModeResult }>): string {
  const rows = modes.map(({ label, mode }) => {
    if (!mode) return `<tr><td>${escHtml(label)}</td><td>missing</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td></tr>`;
    const m = mode.m;
    const note = mode.status === "ok"
      ? ""
      : `${mode.status}${mode.error ? `: ${mode.error}` : ""}${mode.reason ? ` — ${mode.reason}` : ""}${mode.strictFailureKind ? ` [${mode.strictFailureKind}]` : ""}${mode.strictFailureReason ? `: ${mode.strictFailureReason}` : ""}`;
    return `<tr>
<td>${escHtml(label)}</td>
<td>${modeStatusBadge(mode)} ${escHtml(mode.backend ?? "")}${mode.placementVersion ? ` / ${escHtml(mode.placementVersion)}` : ""}${mode.fallbackReason ? `<br><span class="small">${escHtml(mode.fallbackReason)}</span>` : ""}</td>
<td class="num">${escHtml(fmt(mode.actualRows ?? ((mode.diagnostics as any)?.actualRows as number | undefined), 0))}</td>
<td class="num">${escHtml(m?.bboxWidth !== undefined ? `${fmt(m.bboxWidth, 0)}×${fmt(m.bboxHeight, 0)}` : "—")}</td>
<td class="num">${escHtml(m ? fmt(m.wireLengthTotal, 0) : "—")}</td>
<td class="num">${escHtml(m ? fmt(m.crossings, 0) : "—")}</td>
<td class="num">${escHtml(m ? fmt(m.bends, 0) : "—")}</td>
<td class="num">${escHtml(m ? fmt(m.totalMs, 1) : "—")}</td>
<td style="white-space:normal">${note ? escHtml(note) : (mode.svgPath ? `<a href="../${mode.svgPath}" target="_blank" rel="noopener">SVG</a>` : "")}</td>
</tr>`;
  }).join("\n");
  return `<div class="table-scroll"><table>
<thead><tr><th>Mode</th><th>Status / backend</th><th class="num">Rows</th><th class="num">W×H</th><th class="num">Wire</th><th class="num">Crossings</th><th class="num">Bends</th><th class="num">Total ms</th><th>Note / SVG</th></tr></thead>
<tbody>${rows}</tbody>
</table></div>`;
}

function detailPreviews(modes: Array<{ label: string; mode?: ModeResult }>, base: string, item: ItemData): string {
  const figs = modes.map(({ label, mode }) => {
    if (!mode || mode.status !== "ok" || !mode.svgPath) {
      return mode
        ? `<div class="note ${mode.status === "strict-failed" ? "fail" : mode.status === "n/a" ? "warn" : "fail"}"><b>${escHtml(label)}:</b> ${escHtml(mode.status)}${mode.strictFailureKind ? ` [${escHtml(mode.strictFailureKind)}]` : ""} — ${escHtml(mode.strictFailureReason ?? mode.reason ?? mode.error ?? "")}</div>`
        : "";
    }
    const w = Math.round(mode.svgWidth ?? 0);
    const h = Math.round(mode.svgHeight ?? 0);
    return `<figure class="fig" style="margin:0">
<figcaption class="fig-head"><span class="title">${escHtml(label)}</span><span>${w}×${h}px · <a href="${base}${mode.svgPath}" target="_blank" rel="noopener">open SVG</a></span></figcaption>
<div class="native-scroll" style="max-height:420px"><a href="${base}${mode.svgPath}" target="_blank" rel="noopener"><img src="${base}${mode.svgPath}" width="${w}" height="${h}" alt="${escHtml(item.displayName)} — ${escHtml(label)}" loading="eager"></a></div>
</figure>`;
  }).filter(Boolean).join("\n");
  return figs ? `<div class="preview-grid">${figs}</div>` : "";
}

export function renderDetailPage(ctx: SchemaPageContext): string {
  const { item, prev, next } = ctx;
  const details = item.details;
  const main = item.main["v3-analog"];
  const header = `<nav class="nav">
<a href="../index.html">Gallery index</a>
<a href="${schemaHref(item.id, "../")}">← Schema page</a>
<a href="${wideHref(item.id, "../")}">1:1 page</a>
${prev ? `<a href="${detailHref(prev.id, "../")}">← ${escHtml(prev.displayName)}</a>` : ""}
${next ? `<a href="${detailHref(next.id, "../")}">${escHtml(next.displayName)} →</a>` : ""}
</nav>
<header class="hero">
<h1>Details — ${escHtml(item.displayName)}</h1>
<div class="sub">${item.kind === "demo" ? "Public demo" : `Regression ${item.suite === "historical" ? "historical" : "fixture"}`} · v3 shape, rail policy, OP influence and Soft/Strict row-limit evidence</div>
${metaBlock(item, "../")}
</header>`;
  if (!details) {
    return page(`Details — ${item.displayName}`, `${header}<div class="note">Detailed comparisons were not generated for this item in this run. Main comparison is on the <a href="${schemaHref(item.id, "../")}">schema page</a>.</div>`, "../");
  }
  const shapes = Object.entries(details.shapes).map(([id, mode]) => ({ id, label: mode.label || id, mode }));
  const rails = Object.entries(details.rails).map(([id, mode]) => ({ id, label: mode.label || id, mode }));
  const opModes = Object.entries(details.op.modes).map(([id, mode]) => ({ id, label: mode.label || id, mode }));
  const rowLimit = details.rowLimit;
  const strict = rowLimit.strict;
  const soft = rowLimit.soft;
  const strictNote = strict
    ? strict.status === "strict-failed"
      ? `Strict failed honestly: kind <code>${escHtml(strict.strictFailureKind ?? "?")}</code> — ${escHtml(strict.strictFailureReason ?? strict.reason ?? strict.error ?? "")}. Failure is not presented as success; the GUI must not apply it.`
      : `Strict status: ${escHtml(strict.status)}${strict.actualRows !== undefined ? `, measured rows ${escHtml(String(strict.actualRows))}` : ""}${strict.strictFailureReason ? ` — ${escHtml(strict.strictFailureReason)}` : ""}`
    : "Strict result missing.";
  const sweepSection = details.sweep
    ? `<section class="block" id="sweep">
<h2>Row-limit sweep (target rows ${escHtml(details.sweep.targets.join(", "))})</h2>
<p class="small">Soft keeps the free baseline / near alternatives with per-candidate guard; Strict only accepts valid heights ≤ N and reports failures with a kind and reason. Actual rows are measured on the final scene.</p>
<div class="table-scroll"><table>
<thead><tr><th>Target N</th><th>Soft status</th><th class="num">Soft rows</th><th class="num">Soft W×H</th><th class="num">Soft wire</th><th>Strict status</th><th class="num">Strict rows</th><th>Strict reason / kind</th><th>SVG (Soft/Strict)</th></tr></thead>
<tbody>${details.sweep.rows.map((row) => {
      const s = row.soft;
      const t = row.strict;
      const cell = (m?: ModeResult) => m ? (m.status === "ok" ? `ok` : m.status === "strict-failed" ? `strict failed [${escHtml(m.strictFailureKind ?? "?")}]` : escHtml(m.status)) : "—";
      const rows = (m?: ModeResult) => m?.actualRows !== undefined ? fmt(m.actualRows, 0) : "—";
      const dims = (m?: ModeResult) => m?.m ? `${fmt(m.m.bboxWidth, 0)}×${fmt(m.m.bboxHeight, 0)}` : "—";
      const wire = (m?: ModeResult) => m?.m ? fmt(m.m.wireLengthTotal, 0) : "—";
      const svgs = [s, t].filter((m) => m?.status === "ok" && m.svgPath).map((m) => `<a href="../${m!.svgPath}" target="_blank" rel="noopener">${escHtml(m!.label.replace(/^v3 /, ""))}</a>`).join(" · ");
      return `<tr><td class="num">${row.target}</td><td>${cell(s)}</td><td class="num">${rows(s)}</td><td class="num">${dims(s)}</td><td class="num">${wire(s)}</td><td>${cell(t)}</td><td class="num">${rows(t)}</td><td>${escHtml(t?.strictFailureReason ?? t?.reason ?? t?.error ?? "")}</td><td>${svgs || "—"}</td></tr>`;
    }).join("")}</tbody>
</table></div>
</section>`
    : "";
  const body = `${header}
<section class="block" id="shapes">
<h2>v3 shapes: Analog / Compact / Wide (OP Off, continuous rails)</h2>
<p class="small">Analog balances structure, length, crossings and height; Compact may use additional rows to reduce width/area; Wide prefers low height while preserving structures. Identical drawings are allowed if a policy finds the same optimum; no fake 10px step change.</p>
${detailModeTable(shapes)}
${detailPreviews(shapes, "../", item)}
</section>
<section class="block" id="rail-detail">
<h2>Rail policy (v3)</h2>
${detailModeTable(rails)}
${railDiagnosticsSection(details.rails, "v3-rails-auto")}
${detailPreviews(rails, "../", item)}
</section>
<section class="block" id="op">
<h2>Operating-point influence: Off / Low / Balanced / High</h2>
<div class="note ${details.op.status === "ok" ? "ok" : "warn"}"><b>OP status:</b> ${escHtml(details.op.status)} — ${escHtml(details.op.reason)}${details.op.mapped ? ` · net mapping ${escHtml(details.op.mapped)}` : ""}${details.op.hintsAvailable !== undefined ? ` · usable hints: ${details.op.hintsAvailable ? "yes" : "no"}` : ""}</div>
${detailModeTable(opModes)}
${detailPreviews(opModes, "../", item)}
</section>
<section class="block" id="row-limit">
<h2>Row limit boundary R→R−1: Soft / Strict</h2>
<div class="meta">
<div><b>v3 baseline free rows (R):</b> ${escHtml(String(rowLimit.baselineRows))}</div>
<div><b>Boundary limit (R−1):</b> ${escHtml(rowLimit.boundaryLimit === null ? "none (R=1)" : String(rowLimit.boundaryLimit))}</div>
</div>
<p>${escHtml(rowLimit.note)}</p>
${detailModeTable([
    { label: "v3 baseline (no limit)", mode: rowLimit.baseline },
    ...(rowLimit.boundaryLimit !== null ? [
      { label: `Soft maxRows=${rowLimit.boundaryLimit}`, mode: soft },
      { label: `Strict maxRows=${rowLimit.boundaryLimit}`, mode: strict },
    ] : []),
  ])}
<div class="note ${strict?.status === "ok" ? "ok" : strict ? "fail" : "warn"}">${strictNote}</div>
${detailPreviews(rowLimit.boundaryLimit !== null ? [
    { label: `Soft maxRows=${rowLimit.boundaryLimit}`, mode: soft },
    { label: `Strict maxRows=${rowLimit.boundaryLimit}`, mode: strict },
  ] : [], "../", item)}
${rowLimit.boundaryLimit === null && soft ? `<p class="small">Soft at 0 rows is not applicable; baseline is shown above.</p>` : ""}
</section>
${sweepSection}
${searchDiagnosticsSection(main)}
<section class="block" id="files">
<h2>Files</h2>
<ul>
<li><a href="${sourceHref(item, "../")}">Input netlist copy</a></li>
<li><a href="${jsonHref(item.id, "../")}">Item JSON (all detail modes, metrics, diagnostics)</a></li>
<li><a href="${schemaHref(item.id, "../")}">Schema page with main comparison</a></li>
<li><a href="${wideHref(item.id, "../")}">1:1 wide page</a></li>
</ul>
</section>
${item.kind === "regression" ? `<div class="note">Regression item — kept separate from the 21-demo showcase.</div>` : ""}
<footer>Generated ${escHtml(ctx.meta.generatedAt)}</footer>`;
  return page(`Details — ${item.displayName}`, body, "../");
}

export function renderRegressionPage(data: IndexData): string {
  const { meta, regression, demos } = data;
  const all = [...regression.historical, ...regression.fixtures];
  const counts = failureCount(all);
  const worst: Array<{ item: ItemData; kind: string; detail: string }> = [];
  for (const item of all) {
    const l = item.main["legacy"]?.m;
    const v2 = item.main["v2-analog"]?.m;
    const v3 = item.main["v3-analog"]?.m;
    if (!l || !v3) continue;
    if (v3.wireLengthTotal > l.wireLengthTotal * 1.2) worst.push({ item, kind: "v3 length >20% vs Legacy", detail: `wire ${fmt(l.wireLengthTotal, 0)} → ${fmt(v3.wireLengthTotal, 0)} (${pctChange(v3.wireLengthTotal, l.wireLengthTotal)})` });
    if (v3.bboxWidth > l.bboxWidth * 1.5) worst.push({ item, kind: "v3 width >50% vs Legacy", detail: `${fmt(l.bboxWidth, 0)} → ${fmt(v3.bboxWidth, 0)} px (${pctChange(v3.bboxWidth, l.bboxWidth)})` });
    if (v3.crossings >= l.crossings + 3) worst.push({ item, kind: "v3 crossings +≥3 vs Legacy", detail: `${l.crossings} → ${v3.crossings}` });
    if (v2 && v2.wireLengthTotal > l.wireLengthTotal * 1.2) worst.push({ item, kind: "v2 length >20% vs Legacy", detail: `wire ${fmt(l.wireLengthTotal, 0)} → ${fmt(v2.wireLengthTotal, 0)} (${pctChange(v2.wireLengthTotal, l.wireLengthTotal)})` });
  }
  const table = (items: ItemData[]) => `<div class="table-scroll"><table>
<thead><tr>
<th>Fixture</th><th>Category</th>
<th class="num">Legacy W×H / rows / wire</th>
<th class="num">v2 Analog W×H / rows / wire</th>
<th class="num">v3 Analog W×H / rows / wire</th>
<th class="num">Cross L/v2/v3</th><th>Status</th><th>Links</th>
</tr></thead>
<tbody>${items.map((item) => {
    const fmtMode = (id: string) => {
      const m = item.main[id];
      if (!m || m.status !== "ok" || !m.m) return m ? escHtml(m.status === "strict-failed" ? "strict failed" : m.status) : "—";
      return `${fmt(m.m.bboxWidth, 0)}×${fmt(m.m.bboxHeight, 0)} / ${fmt(m.m.rows, 0)} / ${fmt(m.m.wireLengthTotal, 0)}`;
    };
    const cross = (id: string) => {
      const m = item.main[id];
      return m && m.status === "ok" && m.m ? fmt(m.m.crossings, 0) : "—";
    };
    const links = [
      `<a href="${schemaHref(item.id)}">schema</a>`,
      `<a href="${wideHref(item.id)}">1:1</a>`,
      item.details ? `<a href="${detailHref(item.id)}">details</a>` : "",
      `<a href="${sourceHref(item)}">source</a>`,
      `<a href="${jsonHref(item.id)}">json</a>`,
    ].filter(Boolean).join(" · ");
    return `<tr>
<td><code>${escHtml(item.id)}</code><br><span class="small">${escHtml(item.displayName)}</span></td>
<td>${escHtml(item.category)}</td>
<td class="num">${fmtMode("legacy")}</td><td class="num">${fmtMode("v2-analog")}</td><td class="num">${fmtMode("v3-analog")}</td>
<td class="num">${cross("legacy")} / ${cross("v2-analog")} / ${cross("v3-analog")}</td>
<td>${modeStatusBadge(item.main["legacy"])} ${modeStatusBadge(item.main["v2-analog"])} ${modeStatusBadge(item.main["v3-analog"])}</td>
<td>${links}</td>
</tr>`;
  }).join("\n")}</tbody>
</table></div>`;

  const body = `<nav class="nav">
<a href="index.html">Gallery index</a>
<a href="methodology.html">Methodology &amp; reproduction</a>
<a href="operating-regions.html">v4 operating regions</a>
<a href="independent-groups.html">v4 independent groups</a>
<a href="manifest.json">manifest.json</a>
</nav>
<header class="hero">
<h1>Regression set — 18 historical + 28 fixtures (separate from the demo showcase)</h1>
<div class="sub">These synthetic/historical circuits are not part of the 21 public demo list and are kept on this separate page and under separate pages/ URLs. Same shared comparison modes (Semantic, OP Off, continuous rails, same renderer).</div>
<div class="badges">
<span class="badge">generated ${escHtml(meta.generatedAt)}</span>
<span class="badge ${counts.failed === 0 ? "ok" : "fail"}">${counts.ok}/${all.length} regression schemas rendered (3/3 main modes)</span>
<span class="badge">historical: ${regression.historical.length} · fixtures: ${regression.fixtures.length}</span>
</div>
</header>
<section class="block" id="notes">
<h2>Notes on this set</h2>
<ul>
<li>p15 and p23 were already reviewed during v2; they are not blind holdouts.</li>
<li>p21 uses the corrected <code>p21-plusminus-reference.sp</code> fixture (reference 0 with ±2.5V supplies). The original failing version is preserved under <code>benchmarks/supply-layout-v2/fixtures/p21-plusminus-reference.original-failing.sp</code> in the repository.</li>
<li>The old 17-circuit reproduction set is not mixed into the Large Analog P1 set; only the fixed six {p19, p23, p25, p26, p27, p28} and the extended +p15/p17 sets are used in the benchmark report.</li>
<li>No fixture input was modified for this gallery.</li>
</ul>
${counts.errors.length ? `<div class="note fail"><b>Failures:</b><ul>${counts.errors.map((e) => `<li>${escHtml(e)}</li>`).join("")}</ul></div>` : ""}
</section>
<section class="block" id="worst">
<h2>Worst-regression triggers (v3 or v2 vs Legacy)</h2>
${worst.length ? `<div class="table-scroll"><table><thead><tr><th>Fixture</th><th>Trigger</th><th>Detail</th><th>Detail page</th></tr></thead><tbody>${worst.map((w) => `<tr><td><code>${escHtml(w.item.id)}</code></td><td>${escHtml(w.kind)}</td><td>${escHtml(w.detail)}</td><td>${w.item.details ? `<a href="${detailHref(w.item.id)}">open details</a>` : "details not generated"}</td></tr>`).join("")}</tbody></table></div>` : `<div class="note ok">No fixture crossed the >20% length, >50% width or crossings +≥3 trigger thresholds versus Legacy on this run.</div>`}
</section>
<section class="block" id="historical">
<h2>Historical 18 circuits</h2>
${table(regression.historical)}
</section>
<section class="block" id="fixtures">
<h2>Fixtures 28 (including 14×8, p15, p17, p19, p23, p26)</h2>
${table(regression.fixtures)}
</section>
<footer>Generated ${escHtml(meta.generatedAt)}. Demo showcase remains on <a href="index.html">index.html</a>.</footer>`;
  return page("Regression set — placement v3 static benchmark", body);
}

export interface MethodologyData {
  meta: StaticReportMeta;
  optionsText: Array<{ label: string; value: string }>;
  statusFile?: string | null;
  p0p1Html?: string;
}

export function renderMethodologyPage(data: MethodologyData): string {
  const { meta } = data;
  const body = `<nav class="nav">
<a href="index.html">Gallery index</a>
<a href="regression.html">Regression set</a>
<a href="operating-regions.html">v4 operating regions</a>
<a href="independent-groups.html">v4 independent groups</a>
</nav>
<header class="hero">
<h1>Methodology, versions and reproduction</h1>
<div class="sub">Static export of the placement v3 comparison and review gallery. No JavaScript, network or backend is used by any page.</div>
</header>
<section class="block" id="versions">
<h2>Versions and environment</h2>
<div class="meta">
<div><b>Generated at:</b> ${escHtml(meta.generatedAt)}</div>
<div><b>Generation mode:</b> ${escHtml(meta.generationMode)} (${escHtml(String(meta.generationMs))} ms)</div>
<div><b>mmo-chip-a:</b> ${escHtml(meta.mmo.sha ?? "unknown")} · branch ${escHtml(meta.mmo.branch ?? "unknown")}${meta.mmo.dirty ? " (dirty working tree)" : ""} · v${escHtml(meta.mmo.version ?? "?")}</div>
<div><b>NetlistDraw:</b> ${escHtml(meta.netlistdraw.sha ?? "unknown")} · branch ${escHtml(meta.netlistdraw.branch ?? "unknown")}${meta.netlistdraw.dirty ? " (dirty working tree)" : ""} · v${escHtml(meta.netlistdraw.version ?? "?")}</div>
<div><b>Linked package path:</b> <code>${escHtml(meta.netlistdraw.linkedPath)}</code></div>
<div><b>Linked package content SHA-256:</b> <code>${escHtml(meta.netlistdraw.packageHash ?? "n/a")}</code></div>
<div><b>Node / platform:</b> ${escHtml(meta.node)} / ${escHtml(meta.platform)}</div>
<div><b>Demo manifest schema:</b> ${escHtml(meta.manifestSchema)} · ${meta.demoCount} examples</div>
</div>
<div class="note">The local package link is created with <code>node scripts/link-netlistdraw-local.mjs</code>; the linked NetlistDraw checkout path, version and built-package content hash are recorded above. Generated gallery output, ZIP and QA screenshots stay outside git.</div>
</section>
<section class="block" id="options">
<h2>Layout and render options</h2>
<table><thead><tr><th>Mode / setting</th><th>Value</th></tr></thead><tbody>
${data.optionsText.map((o) => `<tr><td>${escHtml(o.label)}</td><td><code>${escHtml(o.value)}</code></td></tr>`).join("\n")}
</tbody></table>
</section>
<section class="block" id="metrics">
<h2>Metric definitions and units</h2>
<ul>
<li><b>Wire length</b> is merged collinear wire length per net from the final scene, split into rail bus (horizontal on supply nets), rail leads (vertical/other on supply nets) and signal length; reported in SVG user units (= CSS px at 1:1). Figures are measured before CSS Fit.</li>
<li><b>Crossings, bends, symbol overlaps, wire intrusions, foreign contacts, connectivity violations</b> are independent visible-geometry inspections of the final scene (frontend layoutBenchmark inspection), not placement-model counters.</li>
<li><b>Label vs wire</b> counts node/device labels whose estimated ink box intersects a routed wire; <b>label vs label/device</b> counts overlapping label/device boxes. They use the same approximation as the MMO benchmark and are reported separately.</li>
<li><b>Rows</b> are logical rows reported by the final layout diagnostics; row-limit pages additionally show the measured row count and strict failure kind.</li>
<li><b>BBox W×H</b> is <code>scene.layout.bbox</code> before rendering padding/Fit. SVG pixel size adds the 24px render padding.</li>
<li><b>Electrical/graph check</b> compares device keys/kinds, terminal net maps, named nets, ports and hierarchy blocks against the source baseline scene, plus the independent scene graph/connectivity inspection.</li>
<li><b>Explicit bulk leads</b> counts MOS device nodes whose active template exposes the B terminal; renderer/symbol defaults are identical across Legacy/v2/v3 so a placement win cannot come from hiding leads.</li>
<li><b>Timing</b> in this gallery is one generation run; repeated timing (warm-up + ≥5 repeats) is in the benchmark report/compact summary, separate from SVG rendering.</li>
</ul>
</section>
<section class="block" id="p0p1">
<h2>Gate status and honest limitations</h2>
${data.p0p1Html ?? `<p>See the companion benchmark report for P0/P1 status. In this static gallery, OP comparisons are shown only with real ngspice-compatible decks; unrelated modes show N/A with a concrete reason.</p>`}
<ul>
<li>Public demo inputs are used unchanged; no models were invented. Synthetic fixtures remain in the separate regression section.</li>
<li>The interactive editor remains separate; this gallery does not replace the app and does not switch the public default.</li>
<li>If a mode failed it is shown as failed in place and counted in its denominator; no failure is silently dropped.</li>
</ul>
</section>
<section class="block" id="commands">
<h2>Reproduction commands</h2>
<pre class="mono-json"># In NetlistDraw:
npm run build:core && npm run build:react
npm test -- --run packages/core/test/demo-registry.test.ts packages/core/test/v3-placement.test.ts packages/core/test/v2-placement.test.ts
npm run typecheck
npm run build

# In mmo-chip-a:
node scripts/link-netlistdraw-local.mjs
npm run benchmark:v3:manifest      # regenerate committed manifest from shared registry + input bytes
npm run benchmark:v3:verify        # manifest/registry/input/page/SVG/link checks
npm run benchmark:v3:demo          # fast gallery for the 21 demo examples
npm run benchmark:v3:generate      # full gallery including regression detail set
npm run benchmark:v3:qa            # Playwright file:// offline/no-JS/zoom checks
npm run benchmark:v3:zip           # portable ZIP + unpack verification
npm run benchmark:v3:benchmark     # repeated timing, sweeps, P0/P1 report
</pre>
<div class="note">From a clean copy: install dependencies, build and link NetlistDraw, then run <code>npm run benchmark:v3:generate</code>. Missing dependencies are reported with an explicit message; ngspice/eecircuit-engine is imported lazily only for OP-enabled detail comparisons and never blocks OP Off generation.</div>
</section>
<footer>Generated ${escHtml(meta.generatedAt)}.</footer>`;
  return page("Methodology — placement v3 static benchmark", body);
}
