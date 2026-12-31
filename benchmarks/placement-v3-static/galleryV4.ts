/**
 * v4 static pages: real WASM operating-region evidence and independent-group
 * placement evidence. All files are plain HTML/SVG/JSON with relative links.
 *
 * Standard SVG files stay untouched export-like drawings. Operating-region
 * and group overlays are written as separate, explicitly opt-in diagnostic
 * SVGs and are never embedded into normal exports.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Simulation } from "eecircuit-engine";
import {
  buildScene,
  instancePoint,
  layoutCircuit,
  loadCircuit,
  operatingRegionCode,
  operatingRegionColor,
  operatingRegionPalette,
  operatingRegionTone,
  regionCodes,
  renderSchematicSvg,
  type DeviceOperatingPoint,
  type SchematicScene,
} from "netlistdraw";
import { runOperatingPoint } from "../../frontend/src/lib/simulation/operatingPoint/runner";
import type { PrimitiveBinding } from "../../frontend/src/lib/simulation/operatingPoint/regions";
import type { SimulationResult } from "../../frontend/src/lib/simulation/types";
import { computeBenchmarkMetrics } from "../../frontend/src/lib/simulation/operatingPoint/layoutBenchmark";
import { RENDER_OPTIONS, sha256Hex } from "./benchLib";
import { here } from "./paths";

const V3_OPTIONS = {
  engine: "semantic",
  layoutShape: "analog",
  placementVersion: "v3",
  rails: "continuous",
} as const;
const V4_GROUP_OPTIONS = {
  ...V3_OPTIONS,
  separateIndependentGroups: true,
  experimentalV4: true,
} as const;

const FIXTURES_DIR = path.join(here, "fixtures");
const REGION_FIXTURE = "v4-operating-regions.sp";
const GROUP_SEPARATED_FIXTURE = "v4-groups-two-regions-separated.sp";
const GROUP_BRIDGED_FIXTURE = "v4-groups-two-regions-bridged.sp";

const SCOPE = { kind: "full", name: "v4-operating-regions-gallery" } as const;

const EXPECTED_REGION_KEYS: Record<string, string> = {
  M1: "saturation", M2: "linear", M3: "cutoff",
  M4: "saturation", M5: "linear", M6: "cutoff",
  Q1: "cutoff", Q2: "forwardActive", Q3: "saturation", Q4: "reverseActive",
  Q5: "cutoff", Q6: "forwardActive", Q7: "saturation", Q8: "reverseActive",
};

const REGION_ROWS = [
  { code: "0", mos: "cutoff", bjt: "cutoff", en: "Cutoff (confirmed only red)", ru: "Отсечка (красный только для подтверждённой)" },
  { code: "1", mos: "linear / triode", bjt: "forward active", en: "Conducting channel / forward-active mode", ru: "Линейный режим / активный режим" },
  { code: "2", mos: "saturation", bjt: "saturation", en: "Saturation (MOS gain / BJT saturation)", ru: "Насыщение (усиление MOS / насыщение BJT)" },
  { code: "3", mos: "weak inversion", bjt: "reverse active", en: "Weak inversion / reverse-active mode", ru: "Слабая инверсия / обратная активность" },
  { code: "4", mos: "confirmed breakdown", bjt: "confirmed breakdown", en: "Confirmed breakdown (distinct warning, not cutoff)", ru: "Подтверждённый пробой (отдельное предупреждение, не отсечка)" },
  { code: "?", mos: "unknown", bjt: "unknown", en: "Unknown / boundary / insufficient evidence", ru: "Неизвестно / граница / недостаточно данных" },
];

function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function roundNum(value: number, digits = 6): number {
  if (!Number.isFinite(value)) return 0;
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

function cleanDeep(value: unknown): unknown {
  if (typeof value === "number") return Number.isFinite(value) ? roundNum(value, 6) : null;
  if (Array.isArray(value)) return value.map(cleanDeep);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, cleanDeep(v)]));
  }
  return value;
}

function fmtNum(value: unknown, digits = 4): string {
  return typeof value === "number" && Number.isFinite(value)
    ? String(roundNum(value, digits))
    : "—";
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<link rel="stylesheet" href="style.css">
</head>
<body><div class="wrap">
${body}
<footer>Generated locally from the committed v4 fixtures. No scripts, no external resources, no backend.</footer>
</div></body></html>
`;
}

function navHtml(): string {
  return `<nav class="nav">
<a href="index.html">Gallery index</a>
<a href="methodology.html">Methodology &amp; reproduction</a>
<a href="regression.html">Regression set (18 historical + 28 fixtures)</a>
<a href="operating-regions.html">v4 operating regions</a>
<a href="independent-groups.html">v4 independent groups</a>
<a href="manifest.json">manifest.json</a>
</nav>`;
}

function figBlock(title: string, svgPath: string, width: number, height: number, caption: string, cls = "native-scroll"): string {
  return `<figure class="fig" style="margin:0">
<figcaption class="fig-head"><span class="title">${esc(title)}</span><span>${Math.round(width)}×${Math.round(height)} px · <a href="${esc(svgPath)}" target="_blank" rel="noopener">open SVG</a></span></figcaption>
<div class="${cls}" style="max-height:620px"><a href="${esc(svgPath)}" target="_blank" rel="noopener"><img src="${esc(svgPath)}" width="${Math.round(width)}" height="${Math.round(height)}" alt="${esc(title)}" loading="eager"></a></div>
<div class="small" style="padding:6px 10px">${esc(caption)}</div>
</figure>`;
}

function parseModelTypes(deck: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const match of deck.matchAll(/^\s*\.model\s+(\S+)\s+(nmos|pmos|npn|pnp)\b/gim)) {
    map.set(match[1].toLowerCase(), match[2].toLowerCase());
  }
  return map;
}

function buildRegionBindings(deck: string, circuit: any): PrimitiveBinding[] {
  const modelTypes = parseModelTypes(deck);
  const bindings: PrimitiveBinding[] = [];
  for (const device of circuit.devices ?? []) {
    const kind = String(device.kind ?? "");
    const isMos = kind === "mos";
    const isBjt = kind === "bjt_npn" || kind === "bjt_pnp";
    if (!isMos && !isBjt) continue;
    const model = String(device.modelName ?? "");
    let polarity = modelTypes.get(model.toLowerCase());
    if (!polarity) polarity = isMos ? "nmos" : kind === "bjt_pnp" ? "pnp" : "npn";
    if (!["nmos", "pmos", "npn", "pnp"].includes(polarity)) continue;
    const netIds = (device.terminals ?? []).map((t: any) => Number(t.netId));
    if (netIds.length !== (isMos ? 4 : 3) || netIds.some((n: number) => !Number.isInteger(n))) continue;
    const key = String(device.instanceName ?? device.id);
    bindings.push({ path: key, deviceKey: key, netIds, model, polarity: polarity as PrimitiveBinding["polarity"] });
  }
  return bindings;
}

async function runRealWasmRegions(deck: string, circuit: any, bindings: PrimitiveBinding[]): Promise<{
  snapshot: any;
  points: DeviceOperatingPoint[];
  scopeKey: string;
}> {
  const sim = new Simulation();
  const scopeKey = JSON.stringify(SCOPE);
  const namedNets = (circuit.nets ?? [])
    .filter((n: any) => Number.isInteger(n.id) && n.name)
    .map((n: any) => [Number(n.id), String(n.name)] as [number, string]);
  const result = await runOperatingPoint({
    projectId: "v4-gallery",
    dieId: "v4-gallery",
    scope: SCOPE,
    backend: "wasm",
    dutNetlist: deck,
    composedNetlist: deck,
    name: "v4-regions",
    terminals: [],
    namedNets,
    config: { mode: "customTestbench", customReferenceTerminal: "0", excitations: [] },
    primitiveBindings: bindings,
    deps: {
      initSimulation: async () => { await (sim as any).start(); },
      getErrors: async () => (sim as any).getError(),
      runSimulation: async (netlist: string) => {
        (sim as any).setNetList(netlist);
        return await (sim as any).runSim() as SimulationResult;
      },
    },
  });
  const snapshot = result.snapshot;
  const points = snapshot.regions?.points;
  if (!Array.isArray(points) || !points.length) {
    const messages = (snapshot.diagnostics?.messages ?? []).map((m: any) => m.message).join("; ");
    throw new Error(`Real WASM OP produced no operating-region points (status ${snapshot.status}${messages ? `: ${messages}` : ""})`);
  }
  return { snapshot, points, scopeKey };
}

function regionFacts(point: DeviceOperatingPoint, namedNets: Map<number, string>, theme: "light" | "dark"): Record<string, unknown> {
  const contacts: Record<string, unknown> = {};
  for (const [pin, contact] of Object.entries(point.contacts ?? {})) {
    contacts[pin] = {
      netId: contact.netId,
      net: namedNets.get(contact.netId) ?? `net${contact.netId}`,
      voltage: contact.voltage === undefined ? null : roundNum(contact.voltage, 6),
    };
  }
  return {
    path: point.path,
    deviceKey: point.deviceKey,
    model: point.model,
    polarity: point.polarity,
    family: point.polarity === "nmos" || point.polarity === "pmos" ? "mos" : "bjt",
    region: point.region,
    code: operatingRegionCode(point),
    tone: operatingRegionTone(point),
    color: operatingRegionColor(point, theme),
    channel: point.channel ?? null,
    boundary: Boolean(point.boundary),
    saturationMargin: point.saturationMargin === undefined ? null : roundNum(point.saturationMargin, 6),
    source: point.source,
    confidence: point.confidence,
    reason: point.reason,
    missing: point.missing ?? [],
    warnings: point.warnings ?? [],
    contacts,
    differences: Object.fromEntries(Object.entries(point.differences ?? {}).map(([k, v]) => [k, roundNum(v, 6)])),
    parameters: Object.fromEntries(Object.entries(point.parameters ?? {}).map(([k, v]) => [k, roundNum(v, 9)])),
  };
}

async function generateRegionsPage(distDir: string, log: (msg: string) => void): Promise<Record<string, unknown>> {
  const fixturePath = path.join(FIXTURES_DIR, REGION_FIXTURE);
  const deck = readFileSync(fixturePath, "utf8");
  const circuit: any = loadCircuit(deck);
  const layout: any = await layoutCircuit(circuit, { ...V3_OPTIONS } as any);
  const scene = buildScene(circuit, layout, { title: "v4 operating regions fixture" });
  const namedNets: Map<number, string> = new Map((circuit.nets ?? []).map((n: any) => [Number(n.id), String(n.name)]));
  const bindings = buildRegionBindings(deck, circuit);
  const { snapshot, points, scopeKey } = await runRealWasmRegions(deck, circuit, bindings);
  const base = renderSchematicSvg(scene, { ...RENDER_OPTIONS, title: "v4 operating regions — standard export (no overlay)" });
  const overlayLight = renderSchematicSvg(scene, {
    ...RENDER_OPTIONS,
    title: "v4 operating regions — opt-in light overlay",
    operatingRegions: { points, scope: scopeKey, showCodes: true, color: true },
  });
  const overlayDark = renderSchematicSvg(scene, {
    ...RENDER_OPTIONS,
    theme: "dark",
    title: "v4 operating regions — opt-in dark overlay",
    operatingRegions: { points, scope: scopeKey, showCodes: true, color: true },
  });
  const devices = bindings.map((binding) => {
    const point = instancePoint(points, scopeKey, binding.deviceKey, binding.path);
    if (!point) throw new Error(`Missing operating-region point for ${binding.deviceKey}`);
    return regionFacts(point, namedNets, "light");
  });
  const mismatches: string[] = [];
  for (const d of devices) {
    const expected = EXPECTED_REGION_KEYS[String(d.deviceKey)];
    if (expected && d.region !== expected) mismatches.push(`${d.deviceKey}: expected ${expected}, got ${d.region}`);
  }
  const regions = [...new Set(devices.map((d) => String(d.region)))].sort();
  const data = {
    schema: "placement-v3-operating-regions/v1",
    fixture: REGION_FIXTURE,
    fixtureSha256: sha256Hex(readFileSync(fixturePath)),
    scope: scopeKey,
    backend: "wasm",
    engine: "eecircuit-engine (ngspice WASM)",
    snapshotStatus: snapshot.status,
    diagnosticMessages: (snapshot.diagnostics?.messages ?? []).map((m: any) => ({ code: m.code, message: m.message })),
    regionCodes,
    codeContract: REGION_ROWS,
    palette: { light: operatingRegionPalette("light"), dark: operatingRegionPalette("dark") },
    devices,
    observedRegions: regions,
    expectedRegionKeys: EXPECTED_REGION_KEYS,
    expectedMatch: mismatches.length === 0,
    mismatches,
    notProven: {
      mosWeakInversionCode3: "Not produced by this level-1 fixture / current classifier; code 3 remains part of the MOS contract but is NOT PROVEN by real OP data here.",
      mosBreakdownCode4: "Not produced by this fixture / current classifier; code 4 remains a confirmed-breakdown warning contract, NOT PROVEN here.",
      bjtBreakdownCode4: "Not produced by this fixture / current classifier; NOT PROVEN here.",
    },
    note: "Codes are application semantic codes only. Raw simulator region hints are never interpreted directly in the UI.",
    files: {
      baseSvg: "v4/regions-base.svg",
      overlayLightSvg: "v4/operating-regions-overlay-light.svg",
      overlayDarkSvg: "v4/operating-regions-overlay-dark.svg",
      sourceCopy: "v4/sources/v4-operating-regions.sp",
    },
  };

  mkdirSync(path.join(distDir, "v4", "sources"), { recursive: true });
  writeFileSync(path.join(distDir, "v4", "regions-base.svg"), base.svg, "utf8");
  writeFileSync(path.join(distDir, "v4", "operating-regions-overlay-light.svg"), overlayLight.svg, "utf8");
  writeFileSync(path.join(distDir, "v4", "operating-regions-overlay-dark.svg"), overlayDark.svg, "utf8");
  copyFileSync(fixturePath, path.join(distDir, "v4", "sources", REGION_FIXTURE));
  writeFileSync(path.join(distDir, "v4", "operating-regions.json"), JSON.stringify(cleanDeep(data), null, 2) + "\n", "utf8");

  const lightPalette = operatingRegionPalette("light");
  const darkPalette = operatingRegionPalette("dark");
  const swatches = (Object.keys(lightPalette) as Array<keyof typeof lightPalette>).map((tone) =>
    `<tr><td><code>${esc(tone)}</code></td><td><span style="display:inline-block;width:22px;height:12px;border:1px solid #15181c;background:${lightPalette[tone]}"></span> <code>${lightPalette[tone]}</code></td><td><span style="display:inline-block;width:22px;height:12px;border:1px solid #999;background:${darkPalette[tone]}"></span> <code>${darkPalette[tone]}</code></td></tr>`,
  ).join("");
  const tableRows = devices.map((d: any) => {
    const diffs = Object.entries(d.differences).map(([k, v]) => `${k}=${fmtNum(v, 4)}`).join(", ");
    const params = d.family === "mos"
      ? `id=${fmtNum(d.parameters.id, 4)}, von=${fmtNum(d.parameters.von, 4)}, vdsat=${fmtNum(d.parameters.vdsat, 4)}, gm=${fmtNum(d.parameters.gm, 4)}, gds=${fmtNum(d.parameters.gds, 4)}`
      : `ic=${fmtNum(d.parameters.ic, 4)}, ib=${fmtNum(d.parameters.ib, 4)}, vbe=${fmtNum(d.parameters.vbe, 4)}, vbc=${fmtNum(d.parameters.vbc, 4)}, gpi=${fmtNum(d.parameters.gpi, 4)}, gmu=${fmtNum(d.parameters.gmu, 4)}`;
    const contacts = Object.entries(d.contacts as Record<string, any>)
      .map(([pin, c]) => `${pin}:${c.net}${c.voltage !== null ? `=${fmtNum(c.voltage, 4)}V` : ""}`)
      .join(" · ");
    return `<tr>
<td><code>${esc(d.deviceKey)}</code></td><td>${esc(d.polarity)}</td><td>${esc(d.family.toUpperCase())}</td>
<td>${esc(d.region)}</td><td><span class="badge" style="border-color:${esc(d.color)};color:${esc(d.color)}"><b>${esc(d.code)}</b></span></td>
<td>${esc(d.tone)}</td><td>${esc(d.source)} / ${esc(d.confidence)}</td>
<td><code>${esc(diffs)}</code></td><td><code>${esc(params)}</code></td>
<td class="small">${esc(contacts)}</td>
<td class="small">${esc(d.reason)}${d.boundary ? " · boundary" : ""}${d.channel ? ` · channel ${esc(d.channel)}` : ""}${d.missing?.length ? ` · missing ${esc(d.missing.join(","))}` : ""}</td>
</tr>`;
  }).join("\n");

  const body = `${navHtml()}
<header class="hero">
<h1>v4 operating regions — real WASM OP evidence</h1>
<div class="sub">Committed fixture <code>${esc(REGION_FIXTURE)}</code> with explicit level-1 models and a real <code>.op</code>. The fixture was solved by eecircuit-engine (ngspice WASM); every badge and parameter below comes from that snapshot, not from a mock table.</div>
<div class="badges">
<span class="badge ${data.expectedMatch ? "ok" : "fail"}">${data.expectedMatch ? "expected device modes matched" : `MISMATCH: ${esc(mismatches.join("; "))}`}</span>
<span class="badge ok">snapshot ${esc(snapshot.status)} · ${devices.length} MOS/BJT primitives</span>
<span class="badge">observed: ${esc(regions.join(", "))}</span>
<span class="badge">MOS source: model-derived/high · BJT source: estimated/medium</span>
</div>
</header>
<section class="block" id="legend">
<h2>Semantic codes and family-specific legend (EN / RU)</h2>
<p>The numbers are application semantic codes, identical across MOS and BJT only where the meaning is shared. Raw ngspice/Spectre region values are never interpreted by the UI. Red is reserved for a confirmed cutoff (estimated, low-confidence or boundary cutoff stays neutral). Confirmed breakdown uses a distinct orange warning marker with <code>!</code>, not cutoff red.</p>
<div class="table-scroll"><table>
<thead><tr><th>Code</th><th>MOS meaning</th><th>BJT meaning</th><th>Description (EN)</th><th>Описание (RU)</th></tr></thead>
<tbody>${REGION_ROWS.map((r) => `<tr><td><b>${esc(r.code)}</b></td><td>${esc(r.mos)}</td><td>${esc(r.bjt)}</td><td>${esc(r.en)}</td><td lang="ru">${esc(r.ru)}</td></tr>`).join("")}</tbody>
</table></div>
<div class="table-scroll"><table>
<thead><tr><th>Tone</th><th>Light palette</th><th>Dark palette</th></tr></thead>
<tbody>${swatches}</tbody>
</table></div>
<div class="note warn"><b>NOT PROVEN in this fixture:</b> MOS weak inversion (code 3), MOS confirmed breakdown (code 4) and BJT confirmed breakdown (code 4) are part of the contract but are not produced by the current level-1 classifier/fixture. They are not simulated or faked here. The fixture directly covers MOS saturation/linear/cutoff and BJT cutoff/forward-active/saturation/reverse-active for both N and P polarities.</div>
</section>
<section class="block" id="figures">
<h2>Standard export vs opt-in overlays</h2>
<p class="small">The standard SVG contains the plain schematic only. The two overlay SVGs are separate diagnostic files requested explicitly by the gallery; normal SVG export and the default app stay unchanged. Overlays show a numeric badge on MOS/BJT only, with reserved badge positions from <code>placeOperatingRegionBadges</code> and optional tinted outlines from <code>operatingRegionDeviceBoxes</code> / the renderer region layer.</p>
<div class="grid2">
${figBlock("Standard SVG — no operating-region overlay", "v4/regions-base.svg", base.width, base.height, "Plain export path; contains no region overlay markers.")}
${figBlock("Opt-in overlay — light theme", "v4/operating-regions-overlay-light.svg", overlayLight.width, overlayLight.height, "Numeric badges and color outlines; interaction details live in the editor hover/focus card.")}
</div>
${figBlock("Opt-in overlay — dark theme", "v4/operating-regions-overlay-dark.svg", overlayDark.width, overlayDark.height, "Same data, dark palette; red only for confirmed cutoff.")}
</section>
<section class="block" id="devices">
<h2>Device readouts from the real snapshot</h2>
<p class="small">Contacts, terminal differences (V) and raw backend parameters are exported directly by the operating-point runner; the region/code/tone columns are produced by the application classifier. nMOS M1–M3 and pMOS M4–M6, NPN Q1–Q4 and PNP Q5–Q8.</p>
<div class="table-scroll"><table>
<thead><tr><th>Device</th><th>Polarity</th><th>Family</th><th>Region</th><th>Code</th><th>Tone</th><th>Source / confidence</th><th>Terminal differences</th><th>Parameters (SI)</th><th>Contacts</th><th>Criterion / reason</th></tr></thead>
<tbody>${tableRows}</tbody>
</table></div>
</section>
<section class="block" id="files">
<h2>Files and data</h2>
<ul>
<li><a href="v4/sources/v4-operating-regions.sp">Exact fixture source copy</a> (SHA-256 <code>${esc(data.fixtureSha256)}</code>)</li>
<li><a href="v4/operating-regions.json">Raw snapshot-derived JSON (all devices, parameters, messages, limitations)</a></li>
<li><a href="v4/regions-base.svg">Standard SVG (no overlay)</a> · <a href="v4/operating-regions-overlay-light.svg">light overlay</a> · <a href="v4/operating-regions-overlay-dark.svg">dark overlay</a></li>
<li><a href="independent-groups.html">Independent-groups v4 page</a> · <a href="index.html">Gallery index</a></li>
</ul>
<div class="note">Diagnostic messages from the real runner: ${esc((data.diagnosticMessages as any[]).map((m) => `${m.code}: ${m.message}`).join(" | ") || "none")}</div>
</section>`;
  writeFileSync(path.join(distDir, "operating-regions.html"), page("v4 operating regions — placement v3 static gallery", body), "utf8");
  log(`v4 operating regions page: ${devices.length} devices, expectedMatch=${data.expectedMatch}`);
  return { expectedMatch: data.expectedMatch, devices: devices.length };
}

function groupReport(layout: any, scene: SchematicScene, namedNets: Map<number, string>): Record<string, unknown> | null {
  const comps = (layout.diagnostics as any)?.components;
  if (!comps) return null;
  const names = (ids: number[]) => ids.map((id) => namedNets.get(id) ?? `net${id}`);
  return {
    groups: (comps.groups ?? []).map((g: any, i: number) => ({
      id: `G${i + 1}`,
      label: `G${i + 1}${g.service ? " (service)" : ""}`,
      service: Boolean(g.service),
      members: g.members ?? [],
      signals: names(g.signals ?? []),
      signalIds: g.signals ?? [],
      bbox: g.bbox ?? null,
    })),
    excluded: names(comps.excluded ?? []),
    excludedIds: comps.excluded ?? [],
    violations: comps.violations ?? [],
    elapsedMs: roundNum(Number(comps.elapsedMs ?? 0), 3),
  };
}

function modeSummary(layout: any, scene: SchematicScene, rendered: { width: number; height: number }, namedNets: Map<number, string>): Record<string, unknown> {
  const metrics = computeBenchmarkMetrics(scene);
  const diag: any = layout.diagnostics ?? {};
  return {
    rows: diag.actualRows ?? metrics.placementRows,
    bbox: { width: roundNum(layout.bbox?.width ?? 0, 2), height: roundNum(layout.bbox?.height ?? 0, 2) },
    svg: { width: roundNum(rendered.width, 2), height: roundNum(rendered.height, 2) },
    wireLength: roundNum(metrics.totalWireLength, 2),
    crossings: metrics.wireCrossings,
    bends: metrics.wireBends,
    labelOverlaps: metrics.labelOverlaps,
    connectivityViolations: metrics.connectivityViolations,
    backend: diag.backend ?? layout.engine,
    placementVersion: diag.placementVersion ?? null,
    components: groupReport(layout, scene, namedNets),
  };
}

function injectGroupOverlay(svg: string, groups: any[], bounds: { x: number; y: number; width: number; height: number }): string {
  const colors = ["#0f766e", "#7e22ce", "#b45309", "#1d4ed8"];
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
  const pad = 3;
  const minX = bounds.x + pad;
  const minY = bounds.y + pad;
  const maxX = bounds.x + bounds.width - pad;
  const maxY = bounds.y + bounds.height - pad;
  const parts = groups.map((g, index) => {
    const b = g.bbox;
    if (!b) return "";
    const color = colors[index % colors.length];
    const label = `${g.id}${g.service ? " (service)" : ""}: ${g.members.join(", ")}`;
    const left = clamp(b.left, minX, maxX - 10);
    const top = clamp(b.top, minY, maxY - 10);
    const right = clamp(b.right, left + 10, maxX);
    const bottom = clamp(b.bottom, top + 10, maxY);
    const estWidth = label.length * 6.1 + 8;
    const x = clamp(left + 5, minX + 2, Math.max(minX + 2, maxX - estWidth));
    const y = clamp(top + 13, minY + 12, maxY - 4);
    return `<g data-v4-group="${esc(g.id)}" data-v4-group-members="${esc(g.members.join(","))}" data-v4-group-service="${g.service ? "true" : "false"}">` +
      `<rect x="${fmtNum(left, 2)}" y="${fmtNum(top, 2)}" width="${fmtNum(right - left, 2)}" height="${fmtNum(bottom - top, 2)}" rx="6" fill="${color}" fill-opacity="0.05" stroke="${color}" stroke-width="1.5" stroke-dasharray="${g.service ? "5 3" : "8 4"}"/>` +
      `<text x="${fmtNum(x, 2)}" y="${fmtNum(y, 2)}" font-size="10" font-weight="700" fill="${color}" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" paint-order="stroke" stroke="#ffffff" stroke-width="3" stroke-linejoin="round">${esc(label)}</text>` +
      `</g>`;
  }).join("");
  return svg.replace(/<\/svg>\s*$/, `<g id="nd-v4-group-overlay" data-v4-group-overlay="diagnostic">${parts}</g></svg>`);
}

async function runGroupFixture(distDir: string, file: string, key: string, title: string): Promise<Record<string, any>> {
  const fixturePath = path.join(FIXTURES_DIR, file);
  const deck = readFileSync(fixturePath, "utf8");
  const circuit: any = loadCircuit(deck);
  const namedNets: Map<number, string> = new Map((circuit.nets ?? []).map((n: any) => [Number(n.id), String(n.name)]));
  const result: Record<string, any> = {
    key,
    file,
    title,
    fixtureSha256: sha256Hex(readFileSync(fixturePath)),
    modes: {} as Record<string, unknown>,
    svg: {} as Record<string, { path: string; width: number; height: number }>,
  };
  for (const [mode, options] of [["v3", V3_OPTIONS], ["v4", V4_GROUP_OPTIONS]] as const) {
    const layout: any = await layoutCircuit(circuit, { ...options } as any);
    const scene = buildScene(circuit, layout, { title: `${title} — ${mode}` });
    const rendered = renderSchematicSvg(scene, { ...RENDER_OPTIONS, title: `${title} — ${mode}` });
    const summary = modeSummary(layout, scene, rendered, namedNets);
    result.modes[mode] = summary;
    const relPath = `v4/groups-${key}-${mode}.svg`;
    writeFileSync(path.join(distDir, relPath), rendered.svg, "utf8");
    result.svg[mode] = { path: relPath, width: rendered.width, height: rendered.height };
    if (mode === "v4") {
      const groups = (summary.components as any)?.groups ?? [];
      const overlay = injectGroupOverlay(rendered.svg, groups, rendered.bounds);
      const overlayRel = `v4/groups-${key}-v4-groups-overlay.svg`;
      writeFileSync(path.join(distDir, overlayRel), overlay, "utf8");
      result.svg.overlay = { path: overlayRel, width: rendered.width, height: rendered.height };
    }
  }
  return result;
}

async function generateGroupsPage(distDir: string, log: (msg: string) => void): Promise<Record<string, unknown>> {
  const separated = await runGroupFixture(distDir, GROUP_SEPARATED_FIXTURE, "separated", "Two input islands on shared VDD/GND — separated");
  const bridged = await runGroupFixture(distDir, GROUP_BRIDGED_FIXTURE, "bridged", "Same islands plus signal bridge RB outa–outb — bridged");

  mkdirSync(path.join(distDir, "v4", "sources"), { recursive: true });
  copyFileSync(path.join(FIXTURES_DIR, GROUP_SEPARATED_FIXTURE), path.join(distDir, "v4", "sources", GROUP_SEPARATED_FIXTURE));
  copyFileSync(path.join(FIXTURES_DIR, GROUP_BRIDGED_FIXTURE), path.join(distDir, "v4", "sources", GROUP_BRIDGED_FIXTURE));

  const separatedV4Groups = (separated.modes.v4.components as any)?.groups ?? [];
  const bridgedV4Groups = (bridged.modes.v4.components as any)?.groups ?? [];
  const data = {
    schema: "placement-v3-independent-groups/v1",
    v3Options: V3_OPTIONS,
    v4Options: V4_GROUP_OPTIONS,
    fixtures: { separated, bridged },
    expectations: {
      separatedGroups: separatedV4Groups.length,
      separatedIslands: separatedV4Groups.filter((g: any) => !g.service).length,
      separatedService: separatedV4Groups.filter((g: any) => g.service).length,
      bridgedGroups: bridgedV4Groups.length,
      bridgedIslands: bridgedV4Groups.filter((g: any) => !g.service).length,
      bridgedService: bridgedV4Groups.filter((g: any) => g.service).length,
      excludedSeparated: (separated.modes.v4.components as any)?.excluded ?? [],
      excludedBridged: (bridged.modes.v4.components as any)?.excluded ?? [],
    },
    semantics: {
      toggle: "Separate independent groups (experimental v4)",
      scope: "Explicit next automatic layout only. Does not move locked devices, does not auto-relayout on load or when unrelated settings change; diagnostics are observational.",
      connectivity: "Groups are connected components of the primitive signal incidence graph after confirmed supply rails are excluded. There is no voltage/conduction test; sharing VDD/GND does not merge separate signal islands.",
      graphHideDistinction: "Graph Hide VDD/GND is a visual filter that hides rail drawing without changing electrical connectivity or the confirmed rail classification. Grouping uses confirmed rail classification to exclude rails from group connectivity, but the rails still physically connect their primitive terminals and are not declared electrically isolated. These two mechanisms remain distinct.",
      normalExport: "Standard SVG exports contain no group borders or labels. Group overlays are separate diagnostic SVGs requested explicitly by this page.",
    },
    files: {
      sources: ["v4/sources/v4-groups-two-regions-separated.sp", "v4/sources/v4-groups-two-regions-bridged.sp"],
    },
  };
  writeFileSync(path.join(distDir, "v4", "independent-groups.json"), JSON.stringify(cleanDeep(data), null, 2) + "\n", "utf8");

  const modeRow = (mode: string, summary: any) => {
    const comps = summary.components;
    return `<tr>
<td>${esc(mode)}</td><td class="num">${esc(summary.rows)}</td>
<td class="num">${fmtNum(summary.bbox.width, 1)}×${fmtNum(summary.bbox.height, 1)}</td>
<td class="num">${fmtNum(summary.wireLength, 1)}</td><td class="num">${esc(summary.crossings)}</td><td class="num">${esc(summary.bends)}</td>
<td class="num">${esc(summary.labelOverlaps)}</td>
<td>${comps ? `${comps.groups.length} (${comps.groups.filter((g: any) => !g.service).length} islands + ${comps.groups.filter((g: any) => g.service).length} service)` : "not decomposed (baseline)"}</td>
<td>${comps ? esc(comps.excluded.join(", ") || "none") : "—"}</td>
<td>${comps ? esc(comps.violations.join("; ") || "none") : "—"}</td>
</tr>`;
  };
  const groupMembersTable = (fixture: any) => {
    const comps = fixture.modes.v4.components;
    return `<div class="table-scroll"><table>
<thead><tr><th>Group</th><th>Kind</th><th>Members</th><th>Signal nets</th><th>BBox (scene units)</th></tr></thead>
<tbody>${comps.groups.map((g: any) => `<tr><td><code>${esc(g.label)}</code></td><td>${g.service ? "service" : "signal island"}</td><td><code>${esc(g.members.join(", "))}</code></td><td>${esc(g.signals.join(", ") || "—")}</td><td><code>${g.bbox ? `${fmtNum(g.bbox.left, 0)},${fmtNum(g.bbox.top, 0)} → ${fmtNum(g.bbox.right, 0)},${fmtNum(g.bbox.bottom, 0)}` : "—"}</code></td></tr>`).join("")}</tbody>
</table></div>`;
  };
  const groupFixtureSection = (fixture: any) => `<section class="block" id="${esc(fixture.key)}">
<h2>${esc(fixture.title)}</h2>
<div class="sub"><code>${esc(fixture.file)}</code> · input SHA-256 <code>${esc(fixture.fixtureSha256)}</code> · excluded rails: <code>${esc((fixture.modes.v4.components?.excluded ?? []).join(", "))}</code></div>
<div class="table-scroll"><table>
<thead><tr><th>Layout</th><th class="num">Rows</th><th class="num">Layout bbox</th><th class="num">Wire length</th><th class="num">Crossings</th><th class="num">Bends</th><th class="num">Label overlaps</th><th>Groups</th><th>Excluded rails</th><th>Violations</th></tr></thead>
<tbody>${modeRow("v3 baseline (no grouping)", fixture.modes.v3)}${modeRow("v4 separate groups", fixture.modes.v4)}</tbody>
</table></div>
${groupMembersTable(fixture)}
<div class="grid2">
${figBlock(`${fixture.title} — v3 baseline (plain SVG)`, fixture.svg.v3.path, fixture.svg.v3.width, fixture.svg.v3.height, "Standard export, no group decomposition or overlay.")}
${figBlock(`${fixture.title} — v4 (plain SVG)`, fixture.svg.v4.path, fixture.svg.v4.width, fixture.svg.v4.height, "Standard export remains plain; no borders are baked into normal SVG export.")}
</div>
${figBlock(`${fixture.title} — v4 diagnostic group overlay (opt-in)`, fixture.svg.overlay.path, fixture.svg.overlay.width, fixture.svg.overlay.height, "Separate diagnostic SVG with colored group bboxes/labels. Not part of normal export.")}
</section>`;

  const body = `${navHtml()}
<header class="hero">
<h1>v4 independent groups — separated islands vs switchable signal bridge</h1>
<div class="sub">Same two input islands on shared VDD/GND, with a switchable signal bridge. Group decomposition uses <code>separateIndependentGroups</code> only in experimental v4 and is applied only on an explicit next automatic layout (not on load, not automatically when unrelated state changes, and never moving locked devices).</div>
<div class="badges">
<span class="badge ok">separated: ${separatedV4Groups.length} groups (${separatedV4Groups.filter((g: any) => !g.service).length} islands + ${separatedV4Groups.filter((g: any) => g.service).length} service)</span>
<span class="badge">bridged: ${bridgedV4Groups.length} groups (${bridgedV4Groups.filter((g: any) => !g.service).length} islands + ${bridgedV4Groups.filter((g: any) => g.service).length} service)</span>
<span class="badge">excluded rails: ${esc(((separated.modes.v4.components as any)?.excluded ?? []).join(", "))}</span>
</div>
</header>
<section class="block" id="semantics">
<h2>What the toggle does — and what it does not do</h2>
<ul>
<li><b>Toggle:</b> one checkbox <code>Separate independent groups</code> with explanatory text beside it; experimental Analog v4 defaults are local-only and off in the public default.</li>
<li><b>When it applies:</b> explicit next automatic layout only (Arrange button / confirm). Requested and applied flags are separate; an explicit Arrange clears unlocked positions for that layout scope while locks are preserved, and is consumed by the experimental layout. Strict failure or preview consumes the request without mutating positions.</li>
<li><b>Grouping rule:</b> connected components of the primitive signal incidence graph after excluding confirmed supply rails. No new subcircuits, cells, aliases or broken nets are created. Service groups contain parts that connect only to excluded rails (for example VDD and decoupling C1).</li>
<li><b>Graph Hide VDD/GND is different:</b> it is a visual filter that hides rail drawing; it does not change electrical connectivity, and it is not the same as confirmed rail classification used for grouping. Excluded rails still physically connect primitive terminals; the two islands are not declared electrically isolated.</li>
<li><b>Normal exports:</b> standard SVG files above contain no group borders or labels. The diagnostic overlay SVG is generated separately and is opt-in for review/tests only.</li>
</ul>
<div class="note">Diagnostics show groups, members, signal nets, service flag, excluded rails, reasons/violations, bbox, locked count and graph-filter distinction. All group records come from the layout diagnostics, not from React or a parallel simulation.</div>
</section>
<section class="block" id="comparison">
<h2>Separated vs bridged connectivity</h2>
<div class="table-scroll"><table>
<thead><tr><th>Fixture</th><th>Signal bridge</th><th class="num">v3 layout rows</th><th class="num">v4 layout rows</th><th>v3 groups</th><th>v4 groups</th><th>v4 membership</th></tr></thead>
<tbody>
<tr><td><code>${esc(GROUP_SEPARATED_FIXTURE)}</code></td><td>none</td><td class="num">${esc(separated.modes.v3.rows)}</td><td class="num">${esc(separated.modes.v4.rows)}</td><td>—</td><td>${separatedV4Groups.length}</td><td>${esc(separatedV4Groups.map((g: any) => `${g.label}: ${g.members.join(", ")}`).join(" | "))}</td></tr>
<tr><td><code>${esc(GROUP_BRIDGED_FIXTURE)}</code></td><td><code>RB outa outb 100k</code></td><td class="num">${esc(bridged.modes.v3.rows)}</td><td class="num">${esc(bridged.modes.v4.rows)}</td><td>—</td><td>${bridgedV4Groups.length}</td><td>${esc(bridgedV4Groups.map((g: any) => `${g.label}: ${g.members.join(", ")}`).join(" | "))}</td></tr>
</tbody>
</table></div>
<p class="small">Expected controlled difference: the separated fixture has two signal islands (A: <code>VA, RLA, MA</code>; B: <code>VB, RLB, MB</code>) plus a service group (<code>VDD, C1</code>), while adding the <code>RB</code> signal bridge merges A and B into one group with B included, leaving the service group separate. Excluded rails are <code>vdd</code> and <code>0</code> in both cases.</p>
</section>
${groupFixtureSection(separated)}
${groupFixtureSection(bridged)}
<section class="block" id="files">
<h2>Files and data</h2>
<ul>
<li><a href="v4/sources/${esc(GROUP_SEPARATED_FIXTURE)}">Separated fixture source copy</a> · <a href="v4/sources/${esc(GROUP_BRIDGED_FIXTURE)}">Bridged fixture source copy</a></li>
<li><a href="v4/independent-groups.json">Raw before/after JSON (options, metrics, group memberships, excluded rails, bboxes, diagnostics)</a></li>
<li>${["groups-separated-v3.svg", "groups-separated-v4.svg", "groups-separated-v4-groups-overlay.svg", "groups-bridged-v3.svg", "groups-bridged-v4.svg", "groups-bridged-v4-groups-overlay.svg"].map((f) => `<a href="v4/${f}">${f}</a>`).join(" · ")}</li>
<li><a href="operating-regions.html">Operating-regions v4 page</a> · <a href="index.html">Gallery index</a></li>
</ul>
</section>`;
  writeFileSync(path.join(distDir, "independent-groups.html"), page("v4 independent groups — placement v3 static gallery", body), "utf8");
  log(`v4 independent groups page: separated ${separatedV4Groups.length} groups, bridged ${bridgedV4Groups.length} groups`);
  return {
    separatedGroups: separatedV4Groups.length,
    bridgedGroups: bridgedV4Groups.length,
    excluded: (separated.modes.v4.components as any)?.excluded ?? [],
  };
}

export async function generateV4Gallery(input: {
  distDir: string;
  log: (msg: string) => void;
}): Promise<{ regions: Record<string, unknown>; groups: Record<string, unknown> }> {
  const { distDir, log } = input;
  if (!existsSync(path.join(FIXTURES_DIR, REGION_FIXTURE))) {
    throw new Error(`Missing v4 fixture ${REGION_FIXTURE} in ${FIXTURES_DIR}`);
  }
  const regions = await generateRegionsPage(distDir, log);
  const groups = await generateGroupsPage(distDir, log);
  return { regions, groups };
}
