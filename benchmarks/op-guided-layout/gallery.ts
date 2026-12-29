/**
 * Self-contained local HTML gallery for the op-guided layout benchmark.
 * No external scripts, fonts or network requests are used.
 */

export interface GalleryData {
  results: Record<string, unknown>;
  svgs: Record<string, Record<string, string>>;
  overlays: Record<string, string>;
}

export function renderGalleryHtml(data: GalleryData): string {
  const json = JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>OP-guided layout benchmark gallery</title>
<style>
  :root { color-scheme: dark; --bg:#0b1118; --panel:#111a24; --panel2:#172331; --line:#243445; --text:#e6edf3; --muted:#90a4b8; --accent:#58a6ff; --good:#3fb950; --bad:#f85149; --warn:#d29922; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--text); font:14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
  header { padding:16px 22px; border-bottom:1px solid var(--line); background:var(--panel); position:sticky; top:0; z-index:2; }
  header h1 { margin:0 0 4px; font-size:18px; }
  header p { margin:0; color:var(--muted); font-size:12.5px; }
  .layout { display:grid; grid-template-columns:260px minmax(0,1fr); min-height:calc(100vh - 72px); }
  aside { border-right:1px solid var(--line); padding:12px; overflow:auto; max-height:calc(100vh - 72px); position:sticky; top:72px; }
  aside h2 { font-size:12px; text-transform:uppercase; letter-spacing:.06em; color:var(--muted); margin:10px 4px 6px; }
  .circuit-btn { display:block; width:100%; text-align:left; border:1px solid transparent; background:transparent; color:var(--text); padding:7px 9px; border-radius:6px; cursor:pointer; font-size:12.5px; }
  .circuit-btn:hover { background:var(--panel2); }
  .circuit-btn.active { background:#17335a; border-color:#2f6fbd; }
  .circuit-btn .cat { display:block; color:var(--muted); font-size:11px; }
  main { padding:16px 20px 40px; min-width:0; }
  .card { background:var(--panel); border:1px solid var(--line); border-radius:8px; padding:12px 14px; margin-bottom:12px; }
  h2.title { margin:0 0 4px; font-size:17px; }
  .muted { color:var(--muted); }
  .badges { display:flex; flex-wrap:wrap; gap:6px; margin:8px 0 0; }
  .badge { border:1px solid var(--line); background:var(--panel2); border-radius:999px; padding:2px 8px; font-size:11.5px; color:var(--muted); }
  .badge.ok { color:var(--good); border-color:#245c31; }
  .badge.bad { color:var(--bad); border-color:#6d2624; }
  .badge.warn { color:var(--warn); border-color:#5d4715; }
  .mode-buttons { display:flex; flex-wrap:wrap; gap:6px; }
  .mode-btn { border:1px solid var(--line); background:var(--panel2); color:var(--text); border-radius:6px; padding:6px 10px; cursor:pointer; font-size:12.5px; }
  .mode-btn.active { border-color:var(--accent); background:#17335a; }
  .mode-btn:disabled { opacity:.45; cursor:not-allowed; }
  .svg-wrap { background:#0b1118; border:1px solid var(--line); border-radius:8px; padding:8px; overflow:auto; max-height:72vh; }
  .svg-wrap svg { display:block; max-width:100%; height:auto; margin:0 auto; }
  .op-controls { display:flex; align-items:center; gap:8px; margin:8px 0; font-size:12.5px; }
  table { border-collapse:collapse; width:100%; font-size:12px; }
  th, td { border:1px solid var(--line); padding:5px 7px; text-align:right; vertical-align:top; }
  th:first-child, td:first-child { text-align:left; position:sticky; left:0; background:var(--panel); min-width:190px; }
  th { background:var(--panel2); color:var(--muted); font-weight:600; }
  td.selected, th.selected { background:#132b47; }
  .table-scroll { overflow:auto; max-height:62vh; border:1px solid var(--line); border-radius:8px; }
  .muted-cell { color:var(--muted); }
  .good { color:var(--good); }
  .bad { color:var(--bad); }
  .warn { color:var(--warn); }
  details { margin-top:10px; }
  summary { cursor:pointer; color:var(--accent); }
  code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size:11.5px; }
  pre { white-space:pre-wrap; background:var(--panel2); padding:8px; border-radius:6px; max-height:260px; overflow:auto; }
  .grid2 { display:grid; grid-template-columns:minmax(0,1.1fr) minmax(320px,.9fr); gap:12px; }
  @media (max-width:1100px) { .grid2 { grid-template-columns:1fr; } .layout { grid-template-columns:1fr; } aside { position:static; max-height:300px; border-right:0; border-bottom:1px solid var(--line); } }
</style>
</head>
<body>
<header>
  <h1>OP-guided analog layout — локальная галерея сравнения</h1>
  <p>18 синтетических схем · режимы A–G · бюджеты строк 3/4/6 · OP-напряжения получены реальным ngspice (eecircuit-engine WASM). Геометрические метрики — вспомогательные; читаемость оценивайте визуально.</p>
</header>
<div class="layout">
  <aside>
    <h2>Схемы</h2>
    <div id="circuit-list"></div>
  </aside>
  <main id="main"></main>
</div>
<script id="benchmark-data" type="application/json">${json}</script>
<script>
const DATA = JSON.parse(document.getElementById('benchmark-data').textContent);
const RESULTS = DATA.results;
const SVGS = DATA.svgs || {};
const OVERLAYS = DATA.overlays || {};
const state = { circuit: RESULTS.circuits[0].id, mode: 'A', overlay: false };

const METRIC_LABELS = {
  wireCrossings: 'wire crossings',
  wireBends: 'wire bends',
  totalWireLength: 'total wire length (px)',
  bboxWidth: 'bbox width',
  bboxHeight: 'bbox height',
  aspectRatio: 'aspect ratio',
  placementRows: 'placement rows',
  rowLimitViolations: 'row limit violations',
  symbolOverlaps: 'symbol overlaps',
  labelOverlaps: 'label overlaps',
  semanticGroupPreservation: 'semantic group preservation',
  semanticGroups: 'semantic groups (n)',
  semanticGroupsPreserved: 'semantic groups preserved (n)',
  symmetryDeviationPx: 'symmetry deviation (px)',
  symmetryStructures: 'symmetry structures (n)',
  voltageOrderEvaluated: 'voltage-order pairs evaluated',
  voltageOrderInversions: 'voltage-order inversions',
  connectivityViolations: 'electrical connectivity violations',
  foreignContacts: 'foreign-net contacts',
  wireIntrusions: 'wire intrusions into symbols',
  placementMs: 'placement time (ms)',
  routingMs: 'routing time (ms)'
};

function esc(v) { return String(v ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }
function fmt(v) {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : v.toFixed(2);
  return String(v);
}
function currentCircuit() { return RESULTS.circuits.find(c => c.id === state.circuit); }
function sortedModes() { return RESULTS.modes || []; }

function renderCircuitList() {
  const list = document.getElementById('circuit-list');
  const byCat = {};
  for (const c of RESULTS.circuits) (byCat[c.category] ||= []).push(c);
  const h = [];
  for (const [cat, circuits] of Object.entries(byCat)) {
    h.push('<h2>' + esc(cat) + '</h2>');
    for (const c of circuits) {
      h.push('<button class="circuit-btn ' + (c.id === state.circuit ? 'active' : '') + '" data-circuit="' + esc(c.id) + '">' +
        esc(c.title) + '<span class="cat">' + esc((c.op && c.op.status) || '') + ' · OP ' + (c.op && c.op.hintsAvailable ? 'ready' : 'n/a') + '</span></button>');
    }
  }
  list.innerHTML = h.join('');
  list.querySelectorAll('button[data-circuit]').forEach(b => b.addEventListener('click', () => {
    state.circuit = b.dataset.circuit; state.mode = 'A'; state.overlay = false; render();
  }));
}

function opSummary(c) {
  const op = c.op || {};
  const h = [];
  if (!op.hintsAvailable) {
    h.push('<span class="badge warn">OP недоступен: ' + esc((op.messages || []).map(m => m.message).join('; ').slice(0, 220) || op.status) + '</span>');
  } else {
    h.push('<span class="badge ok">ngspice: ' + esc(op.status) + '</span>');
    h.push('<span class="badge">mapped ' + esc(op.mappedCount) + '/' + esc(op.totalCount) + ' nets</span>');
    h.push('<span class="badge">sim ' + fmt(op.simulationMs) + ' ms</span>');
    h.push('<span class="badge">run ' + fmt(op.durationMs) + ' ms</span>');
    if (op.ngspiceErrors && op.ngspiceErrors.length) h.push('<span class="badge warn">ngspice warnings: ' + op.ngspiceErrors.length + '</span>');
    if (op.reliability && op.reliability.warningCount) h.push('<span class="badge warn">reliability warnings: ' + op.reliability.warningCount + '</span>');
  }
  return h.join('');
}

function renderMetricsTable(c) {
  const modes = sortedModes();
  const rows = Object.keys(METRIC_LABELS);
  const h = ['<div class="table-scroll"><table><thead><tr><th>metric</th>'];
  for (const m of modes) {
    const entry = c.modes[m.id];
    h.push('<th class="' + (state.mode === m.id ? 'selected' : '') + '" title="' + esc(m.label) + '">' + esc(m.id) + (entry && entry.status === 'ok' ? '' : '<br><span class="muted-cell small">' + esc(entry ? entry.status : 'n/a') + '</span>') + '</th>');
  }
  h.push('</tr></thead><tbody>');
  for (const key of rows) {
    h.push('<tr><td><code>' + esc(key) + '</code><br><span class="muted">' + esc(key === 'semanticGroupPreservation' ? 'ratio (null if no groups)' : '') + '</span></td>');
    for (const m of modes) {
      const entry = c.modes[m.id];
      const value = entry && entry.status === 'ok' && entry.metrics ? entry.metrics[key] : null;
      let cls = state.mode === m.id ? 'selected' : '';
      if (entry && entry.status === 'ok' && ['connectivityViolations','symbolOverlaps','rowLimitViolations'].includes(key) && value > 0) cls += ' bad';
      h.push('<td class="' + cls.trim() + '">' + fmt(value) + '</td>');
    }
    h.push('</tr>');
  }
  h.push('</tbody></table></div>');
  return h.join('');
}

function renderModeDetails(c, modeSpec) {
  const entry = c.modes[modeSpec.id] || {};
  const h = ['<div class="card"><div class="muted">' + esc(modeSpec.description) + '</div>'];
  if (entry.status !== 'ok') {
    h.push('<p class="warn">Режим пропущен/ошибка: ' + esc(entry.reason || entry.error || entry.status) + '</p></div>');
    return h.join('');
  }
  const d = entry.diagnostics || {};
  const items = [
    ['backend', d.backend], ['strategy', d.strategy], ['OP status', d.operatingPoint],
    ['requested / actual rows', fmt(d.requestedRows) + ' / ' + fmt(d.actualRows)],
    ['row mode / satisfied / applied', fmt(d.rowLimitMode) + ' / ' + fmt(d.rowLimitSatisfied) + ' / ' + fmt(d.rowLimitApplied)],
    ['influence', d.influence], ['OP orientations', d.opOrientations],
    ['semantic groups', fmt(d.semanticGroupsPreserved) + ' / ' + fmt(d.semanticGroups)],
    ['total runtime (layout+scene+metrics, ms)', fmt(entry.totalMs)]
  ];
  h.push('<div class="badges">' + items.map(([k,v]) => '<span class="badge">' + esc(k) + ': ' + esc(v ?? '—') + '</span>').join('') + '</div>');
  if ((entry.electricalEquivalenceViolations || []).length) {
    h.push('<p class="bad">Electrical preservation: ' + esc(entry.electricalEquivalenceViolations.join('; ')) + '</p>');
  } else {
    h.push('<p class="good">Electrical model / terminal identity preserved vs baseline A.</p>');
  }
  if ((d.warnings || []).length) h.push('<pre class="warn">' + esc(d.warnings.join('\\n')) + '</pre>');
  if ((d.confidenceWarnings || []).length) h.push('<pre class="warn">' + esc(d.confidenceWarnings.join('\\n')) + '</pre>');
  if ((entry.metrics.connectivityErrors || []).length) h.push('<pre class="bad">' + esc(entry.metrics.connectivityErrors.join('\\n')) + '</pre>');
  h.push('</div>');
  return h.join('');
}

function renderOpPanel(c) {
  const op = c.op || {};
  const h = ['<div class="card"><h3 style="margin:0 0 6px;font-size:14px">DC operating point (real ngspice via MMO-CHIP-A runner)</h3>'];
  if (op.messages && op.messages.length) {
    h.push('<details><summary>Диагностика runner (' + op.messages.length + ')</summary><pre>' + esc(op.messages.map(m => '[' + m.severity + '] ' + m.code + ': ' + m.message).join('\\n')) + '</pre></details>');
  }
  if (op.hints && Object.keys(op.hints).length) {
    const rows = Object.entries(op.hints).sort((a,b) => a[0].localeCompare(b[0]));
    h.push('<details><summary>Сопоставленные узлы и напряжения (' + rows.length + ')</summary><table><thead><tr><th>net</th><th>voltage (V)</th><th>confidence</th></tr></thead><tbody>' +
      rows.map(([name, hint]) => '<tr><td>' + esc(name) + '</td><td>' + fmt(hint.voltage) + '</td><td>' + fmt(hint.confidence) + '</td></tr>').join('') +
      '</tbody></table></details>');
  } else {
    h.push('<p class="muted">Нет сопоставленных узлов; OP-режимы требуют реальной рабочей точки.</p>');
  }
  if (op.nodeVoltages && Object.keys(op.nodeVoltages).length) {
    const rows = Object.entries(op.nodeVoltages).sort((a,b) => a[0].localeCompare(b[0]));
    h.push('<details><summary>Сырые ngspice voltage vectors (' + rows.length + ')</summary><pre>' + esc(rows.map(([n,v]) => n + ' = ' + v).join('\\n')) + '</pre></details>');
  }
  h.push('</div>');
  return h.join('');
}

function renderSummary() {
  const s = RESULTS.summary || {};
  const modes = s.byMode || {};
  const h = ['<details class="card"><summary>Сводка по режимам (средние и разница к baseline A)</summary>'];
  const keys = ['wireCrossings','wireBends','totalWireLength','bboxWidth','bboxHeight','placementRows','rowLimitViolations','symbolOverlaps','labelOverlaps','semanticGroupPreservation','symmetryDeviationPx','voltageOrderInversions','connectivityViolations','placementMs','routingMs'];
  h.push('<div class="table-scroll"><table><thead><tr><th>mode</th><th>ok</th><th>skipped</th>' +
    keys.map(k => '<th>' + esc(k) + '</th>').join('') + '</tr></thead><tbody>');
  for (const m of sortedModes()) {
    const b = modes[m.id] || {};
    h.push('<tr><td>' + esc(m.id) + '</td><td>' + fmt(b.count) + '</td><td>' + fmt(b.skipped) + '</td>' +
      keys.map(k => {
        const mean = b.means ? b.means[k] : null;
        const delta = b.meanDeltaVsA ? b.meanDeltaVsA[k] : null;
        return '<td>' + fmt(mean) + (delta !== null && delta !== undefined ? '<br><span class="muted">Δ ' + (delta > 0 ? '+' : '') + fmt(delta) + '</span>' : '') + '</td>';
      }).join('') + '</tr>');
  }
  h.push('</tbody></table></div>');
  h.push('<p class="muted">Invariants: connectivity violations total ' + fmt(s.invariants && s.invariants.totalConnectivityViolations) +
    ', electrical preservation violations ' + fmt(s.invariants && s.invariants.totalElectricalPreservationViolations) +
    ', non-deterministic baselines ' + fmt(s.invariants && s.invariants.nonDeterministicBaselines) + '.</p>');
  h.push('</details>');
  return h.join('');
}

function renderDefinitions() {
  const defs = RESULTS.metricDefinitions || {};
  const h = ['<details class="card"><summary>Определения метрик</summary><table><thead><tr><th>metric</th><th style="text-align:left">definition</th></tr></thead><tbody>'];
  for (const [k, v] of Object.entries(defs)) h.push('<tr><td><code>' + esc(k) + '</code></td><td style="text-align:left">' + esc(v) + '</td></tr>');
  h.push('</tbody></table></details>');
  return h.join('');
}

function render() {
  const c = currentCircuit();
  const modes = sortedModes();
  renderCircuitList();
  const main = document.getElementById('main');
  const entry = c.modes[state.mode] || {};
  const svg = state.overlay && state.mode === 'A' && OVERLAYS[c.id] ? OVERLAYS[c.id] : (SVGS[c.id] && SVGS[c.id][state.mode]);
  const h = [];
  h.push('<div class="card"><h2 class="title">' + esc(c.title) + '</h2>' +
    '<div>' + esc(c.description) + '</div>' +
    '<div class="muted" style="margin-top:4px">Ожидание: ' + esc(c.expected) + '</div>' +
    '<div class="badges">' + opSummary(c) +
    '<span class="badge ' + (c.baselineDeterministic ? 'ok' : 'bad') + '">A deterministic: ' + esc(c.baselineDeterministic) + '</span>' +
    '</div></div>');
  h.push('<div class="card"><div class="mode-buttons">' + modes.map(m => {
    const e = c.modes[m.id];
    const ok = e && e.status === 'ok';
    return '<button class="mode-btn ' + (state.mode === m.id ? 'active' : '') + '" data-mode="' + esc(m.id) + '"' + (ok ? '' : ' disabled') + ' title="' + esc(m.description) + '">' + esc(m.label) + (ok ? '' : ' — n/a') + '</button>';
  }).join('') + '</div></div>');
  h.push('<div class="grid2"><div>');
  h.push('<div class="card"><div class="op-controls"><strong>' + esc(state.mode) + '</strong> — ' +
    esc((modes.find(m => m.id === state.mode) || {}).label || '') + '</div>' +
    (c.op && c.op.hintsAvailable ? '<label class="op-controls"><input type="checkbox" id="overlay-toggle" ' + (state.overlay ? 'checked' : '') + ' ' + (state.mode === 'A' ? '' : 'disabled') + '> Показать DC-напряжения (overlay, геометрия режима A' + (state.mode === 'A' ? '' : ' — переключитесь на A') + ')</label>' : '') +
    '<div class="svg-wrap">' + (svg || '<p class="muted">SVG недоступен</p>') + '</div></div>');
  h.push('<div class="card"><h3 style="margin:0 0 8px;font-size:14px">Метрики: все режимы</h3>' + renderMetricsTable(c) + '</div>');
  h.push('</div><div>');
  h.push(renderModeDetails(c, modes.find(m => m.id === state.mode) || {}));
  h.push(renderOpPanel(c));
  h.push('</div></div>');
  h.push(renderSummary());
  h.push(renderDefinitions());
  main.innerHTML = h.join('');
  main.querySelectorAll('button[data-mode]').forEach(b => b.addEventListener('click', () => {
    state.mode = b.dataset.mode; state.overlay = false; render();
  }));
  const toggle = document.getElementById('overlay-toggle');
  if (toggle) toggle.addEventListener('change', () => { state.overlay = toggle.checked; render(); });
}

render();
</script>
</body>
</html>`;
}
