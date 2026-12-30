/**
 * Self-contained local HTML gallery for Gate 7.
 *
 * The page reads ./data.json and ./svg/... from the same loopback server
 * (serve.mjs). It never fetches external resources or uploads data.
 */
export function renderGalleryHtml(): string {
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Supply-oriented placement v2 — Gate 6/7 A/B gallery</title>
<style>
  :root {
    --bg: #0f1216; --panel: #171c23; --panel2: #1e252f; --border: #2b3542;
    --text: #e6edf5; --muted: #93a1b3; --accent: #6cb6ff; --good: #5dd39e; --bad: #ff7b72; --warn: #e3b341;
    font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif;
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font-size: 13px; }
  header { padding: 10px 14px; background: #11161d; border-bottom: 1px solid var(--border); display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; }
  header h1 { font-size: 15px; margin: 0; font-weight: 600; }
  header .note { color: var(--muted); font-size: 12px; }
  .app { display: grid; grid-template-columns: 320px 1fr; min-height: calc(100vh - 52px); }
  .sidebar { border-right: 1px solid var(--border); background: var(--panel); padding: 10px; overflow: auto; max-height: calc(100vh - 52px); }
  .main { padding: 10px; overflow: auto; }
  .card { background: var(--panel); border: 1px solid var(--border); border-radius: 6px; margin-bottom: 10px; padding: 8px; }
  .card h2 { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); margin: 0 0 6px; }
  label { display: block; color: var(--muted); font-size: 11px; margin: 6px 0 2px; }
  select, input, button { background: var(--panel2); color: var(--text); border: 1px solid var(--border); border-radius: 4px; padding: 4px 6px; font-size: 12px; }
  select { width: 100%; }
  button { cursor: pointer; }
  button:hover { border-color: var(--accent); }
  button.primary { background: #1d3a57; border-color: #2f5f8c; }
  .row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
  .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
  .grid3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
  .pill { display: inline-block; padding: 1px 6px; border-radius: 10px; border: 1px solid var(--border); font-size: 11px; color: var(--muted); }
  .pass { color: var(--good); border-color: #2c5b46; }
  .fail { color: var(--bad); border-color: #6a3430; }
  .warn { color: var(--warn); border-color: #66512a; }
  .toolbar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-bottom: 8px; }
  .panes { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .paneWrap { background: var(--panel); border: 1px solid var(--border); border-radius: 6px; overflow: hidden; }
  .paneHead { display: flex; justify-content: space-between; align-items: center; gap: 6px; padding: 6px 8px; background: #141a21; border-bottom: 1px solid var(--border); font-size: 12px; }
  .paneHead .title { font-weight: 600; }
  .paneHead .meta { color: var(--muted); font-size: 11px; }
  .pane { position: relative; height: 500px; overflow: hidden; cursor: grab; background-color: #0b0e12; background-image: linear-gradient(#171d26 1px, transparent 1px), linear-gradient(90deg, #171d26 1px, transparent 1px); background-size: 20px 20px; user-select: none; }
  .pane.dragging { cursor: grabbing; }
  .viewport { position: absolute; left: 0; top: 0; transform-origin: 0 0; will-change: transform; }
  .viewport svg { display: block; }
  .paneEmpty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: var(--muted); padding: 20px; text-align: center; }
  .metricsTable { width: 100%; border-collapse: collapse; font-size: 12px; }
  .metricsTable th, .metricsTable td { border-bottom: 1px solid var(--border); padding: 4px 6px; text-align: right; }
  .metricsTable th:first-child, .metricsTable td:first-child { text-align: left; color: var(--muted); }
  .metricsTable thead th { color: var(--muted); font-weight: 600; }
  .deltaGood { color: var(--good); }
  .deltaBad { color: var(--bad); }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  pre { white-space: pre-wrap; word-break: break-word; background: #0b0e12; border: 1px solid var(--border); border-radius: 4px; padding: 8px; max-height: 320px; overflow: auto; font-size: 11px; }
  details { margin: 6px 0; }
  summary { cursor: pointer; color: var(--accent); }
  .worstList { list-style: none; padding: 0; margin: 0; max-height: 260px; overflow: auto; }
  .worstList li { padding: 4px 6px; border-bottom: 1px solid var(--border); cursor: pointer; display: flex; justify-content: space-between; gap: 8px; }
  .worstList li:hover { background: var(--panel2); }
  .worstList .score { color: var(--bad); font-variant-numeric: tabular-nums; }
  .checkList { display: grid; grid-template-columns: 1fr auto; gap: 3px 8px; }
  .hint { color: var(--muted); font-size: 11px; margin: 4px 0; }
  .statusLine { font-size: 12px; color: var(--muted); margin: 4px 0; }
  @media (max-width: 1100px) { .app { grid-template-columns: 1fr; } .sidebar { max-height: none; } .panes { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<header>
  <div>
    <h1>Supply-oriented semantic placement &amp; OP-guided layout v2 — A/B gallery</h1>
    <div class="note">Local-only Gate 6/7 evidence. No external uploads or network resources. SVG snapshots are NetlistDraw scenes rendered from the same netlist, options, and real ngspice OP data as the benchmark.</div>
  </div>
  <div class="row">
    <span class="pill" id="statusPill">loading…</span>
    <button id="fitBoth">Fit both (same scale)</button>
    <button id="fitLeft">Fit left</button>
    <button id="fitRight">Fit right</button>
    <button id="resetZoom">100%</button>
  </div>
</header>
<div class="app">
  <aside class="sidebar">
    <div class="card">
      <h2>Circuit / scheme</h2>
      <label for="sortBy">Sort circuits</label>
      <select id="sortBy">
        <option value="worst" selected>Worst deterioration (default pair)</option>
        <option value="id">Circuit id</option>
        <option value="category">Category / id</option>
        <option value="length">Length ratio</option>
        <option value="suite">Suite (historical / fixtures)</option>
      </select>
      <label for="circuitSelect">Circuit</label>
      <select id="circuitSelect"></select>
      <div class="hint" id="circuitMeta"></div>
      <label>Quick scenarios</label>
      <div class="row">
        <button data-scenario="ota-off">OTA fresh / Analog no OP</button>
        <button data-scenario="ota-op">OTA OP Off → Balanced</button>
        <button data-scenario="p12-sweep">14×8 row sweep</button>
        <button data-scenario="dual">Dual domain</button>
        <button data-scenario="negative">Negative supply</button>
      </div>
    </div>
    <div class="card">
      <h2>Mode filters</h2>
      <div class="grid3">
        <div>
          <label for="filterKind">Family</label>
          <select id="filterKind">
            <option value="all">all</option>
            <option value="old">old (historical/old semantic)</option>
            <option value="v2">new v2</option>
            <option value="limit">v2 limit (Soft/Strict)</option>
          </select>
        </div>
        <div>
          <label for="filterOp">OP</label>
          <select id="filterOp">
            <option value="all">all</option>
            <option value="off">Off</option>
            <option value="low">Low</option>
            <option value="balanced">Balanced</option>
            <option value="high">High</option>
          </select>
        </div>
        <div>
          <label for="filterRails">Rails</label>
          <select id="filterRails">
            <option value="all">all</option>
            <option value="auto">Auto</option>
            <option value="continuous">Continuous</option>
            <option value="distributed">Distributed</option>
          </select>
        </div>
        <div>
          <label for="filterShape">Shape</label>
          <select id="filterShape">
            <option value="all">all</option>
            <option value="analog">Analog</option>
            <option value="compact">Compact</option>
            <option value="wide">Wide</option>
          </select>
        </div>
        <div>
          <label for="filterRowMode">Row mode</label>
          <select id="filterRowMode">
            <option value="all">all</option>
            <option value="soft">Soft</option>
            <option value="strict">Strict</option>
            <option value="none">no limit</option>
          </select>
        </div>
        <div>
          <label for="filterLimit">Limit</label>
          <select id="filterLimit"><option value="all">all</option></select>
        </div>
      </div>
      <label for="leftMode">Left (old / control)</label>
      <select id="leftMode"></select>
      <label for="rightMode">Right (new / candidate)</label>
      <select id="rightMode"></select>
      <div class="row" style="margin-top:6px">
        <button id="swapModes">Swap L/R</button>
        <label style="margin:0;display:flex;gap:4px;align-items:center"><input type="checkbox" id="overlayToggle"> right pane voltage overlay</label>
      </div>
    </div>
    <div class="card">
      <h2>Gate summary</h2>
      <div id="gateSummary"></div>
    </div>
    <div class="card">
      <h2>Worst deterioration (default pair)</h2>
      <ul class="worstList" id="worstList"></ul>
      <div class="hint">Score = max(length growth, width growth, crossings +/5, row growth, electrical/structural/rail/OP violation signals); positive is worse on the right.</div>
    </div>
  </aside>
  <main class="main">
    <div class="toolbar">
      <span class="statusLine" id="scaleLabel">scale: 1.00 px/px</span>
      <span class="statusLine" id="selectionLabel"></span>
    </div>
    <div class="panes">
      <div class="paneWrap">
        <div class="paneHead">
          <div><div class="title" id="leftTitle">Left</div><div class="meta" id="leftMeta"></div></div>
          <div class="row"><button id="fitLeft2">Fit L</button><a id="leftSvgLink" target="_blank">SVG</a></div>
        </div>
        <div class="pane" id="leftPane"><div class="viewport" id="leftViewport"></div><div class="paneEmpty" id="leftEmpty">select a mode</div></div>
      </div>
      <div class="paneWrap">
        <div class="paneHead">
          <div><div class="title" id="rightTitle">Right</div><div class="meta" id="rightMeta"></div></div>
          <div class="row"><button id="fitRight2">Fit R</button><a id="rightSvgLink" target="_blank">SVG</a></div>
        </div>
        <div class="pane" id="rightPane"><div class="viewport" id="rightViewport"></div><div class="paneEmpty" id="rightEmpty">select a mode</div></div>
      </div>
    </div>
    <div class="card" style="margin-top:10px">
      <h2>Metrics &amp; checks (same netlist, same real ngspice OP, same scale)</h2>
      <table class="metricsTable" id="metricsTable"></table>
      <div class="hint" id="definitionsHint">Total length is independent merged collinear wire length (rail bus + rail leads + signal). Device shell dimensions are separate from full scene bbox. OP relations use a fixed independent denominator per circuit; rail-position is reported separately. See metrics definitions in results.json for exact formulas.</div>
    </div>
    <div class="card">
      <h2>Circuit metadata / selection diagnostics</h2>
      <div id="metaBox"></div>
    </div>
    <div class="card">
      <h2>Raw data (local files)</h2>
      <details open><summary>Netlist</summary><pre class="mono" id="rawNetlist"></pre></details>
      <details><summary>Left settings (request options)</summary><pre class="mono" id="leftSettings"></pre></details>
      <details><summary>Right settings (request options)</summary><pre class="mono" id="rightSettings"></pre></details>
      <details><summary>OP type / hints / voltages</summary><pre class="mono" id="rawOp"></pre></details>
      <details><summary>Right diagnostics search / debug JSON (candidates, costs, rejections, timings)</summary><pre class="mono" id="rightDebug"></pre></details>
      <details><summary>Left diagnostics</summary><pre class="mono" id="leftDebug"></pre></details>
    </div>
  </main>
</div>
<script>
(function () {
  var data = null;
  var state = { circuitId: null, leftId: null, rightId: null, scale: 1, tx: 0, ty: 0, loading: 0, overlay: false };
  var svgCache = {};
  var el = function (id) { return document.getElementById(id); };
  var esc = function (value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch];
    });
  };
  var fmt = function (value, digits) {
    if (typeof value !== "number" || !isFinite(value)) return value == null ? "—" : String(value);
    return (digits == null ? 2 : digits).toString() === "" ? String(value) : value.toFixed(digits == null ? 2 : digits);
  };
  var defaultLeft = "old:semantic-continuous";
  var defaultRight = "v2:analog:continuous:off:none:none";

  function circuit() {
    return data.circuits.find(function (c) { return c.id === state.circuitId; });
  }
  function mode(circuitObj, id) {
    return circuitObj && circuitObj.modes ? circuitObj.modes[id] : null;
  }
  function modeMetrics(circuitObj, id) {
    var m = mode(circuitObj, id);
    return m ? m.metrics : null;
  }
  function countViolations(m) {
    if (!m) return 99;
    var mets = m.metrics || {};
    var violations = 0;
    violations += (mets.connectivityViolations || 0) + (mets.wireIntrusions || 0) + (mets.foreignContacts || 0) + (mets.symbolOverlaps || 0);
    if (mets.graphPass === false) violations += 1;
    if (mets.structuralPass === false) violations += 1;
    if (mets.railPass === false) violations += 1;
    return violations;
  }
  function deteriorationScore(circuitObj) {
    var left = modeMetrics(circuitObj, defaultLeft);
    var right = modeMetrics(circuitObj, defaultRight);
    if (!left || !right) return -999;
    var score = 0;
    if (left.totalLength > 0) score = Math.max(score, (right.totalLength - left.totalLength) / left.totalLength);
    if (left.sceneWidth > 0) score = Math.max(score, (right.sceneWidth - left.sceneWidth) / left.sceneWidth * 0.5);
    score = Math.max(score, (right.wireCrossings - left.wireCrossings) / 5);
    score = Math.max(score, (right.deviceRows - left.deviceRows) * 0.1);
    score = Math.max(score, countViolations(mode(circuitObj, defaultRight)) - countViolations(mode(circuitObj, defaultLeft)));
    return Math.max(-999, Math.min(999, score));
  }
  function sortedCircuits() {
    var list = data.circuits.slice();
    var by = el("sortBy").value;
    if (by === "worst") list.sort(function (a, b) { return deteriorationScore(b) - deteriorationScore(a) || a.id.localeCompare(b.id); });
    else if (by === "id") list.sort(function (a, b) { return a.id.localeCompare(b.id); });
    else if (by === "category") list.sort(function (a, b) { return String(a.category).localeCompare(String(b.category)) || a.id.localeCompare(b.id); });
    else if (by === "length") list.sort(function (a, b) {
      var la = modeMetrics(a, defaultRight), lb = modeMetrics(b, defaultRight);
      var oa = modeMetrics(a, defaultLeft), ob = modeMetrics(b, defaultLeft);
      var ra = la && oa && oa.totalLength ? la.totalLength / oa.totalLength : 0;
      var rb = lb && ob && ob.totalLength ? lb.totalLength / ob.totalLength : 0;
      return rb - ra;
    });
    else if (by === "suite") list.sort(function (a, b) { return String(a.suite).localeCompare(String(b.suite)) || a.id.localeCompare(b.id); });
    return list;
  }
  function modeOptionLabel(id, m) {
    var label = m.label || id;
    return label + (m.svgPath ? "" : " [no SVG]");
  }
  function parseModeHint(id, m) {
    // Mode metadata is enough for filters; historical/old ids are explicit.
    var spec = m.options || {};
    return {
      kind: m.kind,
      op: m.kind === "v2" || m.kind === "limit" ? (spec.influence || "off") : "off",
      rails: spec.rails || "auto",
      shape: spec.layoutShape || (m.kind === "limit" ? "analog" : null),
      rowMode: m.kind === "limit" ? (spec.rowMode || "soft") : "none",
      limit: spec.maxRows == null ? null : spec.maxRows,
    };
  }
  function filteredModes(circuitObj) {
    var kind = el("filterKind").value;
    var op = el("filterOp").value;
    var rails = el("filterRails").value;
    var shape = el("filterShape").value;
    var rowMode = el("filterRowMode").value;
    var limit = el("filterLimit").value;
    var modes = Object.keys(circuitObj.modes || {}).map(function (id) {
      var m = circuitObj.modes[id];
      return { id: id, m: m, hint: parseModeHint(id, m) };
    }).filter(function (entry) {
      if (!entry.m.svgPath) return false;
      var h = entry.hint;
      if (kind === "old" && !(h.kind === "historical" || h.kind === "old")) return false;
      if (kind === "v2" && h.kind !== "v2") return false;
      if (kind === "limit" && h.kind !== "limit") return false;
      if (op !== "all" && h.op !== op) return false;
      if (rails !== "all" && h.rails !== rails) return false;
      if (shape !== "all" && h.shape !== shape) return false;
      if (rowMode !== "all" && h.rowMode !== rowMode) return false;
      if (limit !== "all" && String(h.limit) !== String(limit)) return false;
      return true;
    });
    return modes;
  }
  function refreshLimitOptions(circuitObj) {
    var select = el("filterLimit");
    var current = select.value;
    var values = {};
    Object.keys(circuitObj.modes || {}).forEach(function (id) {
      var m = circuitObj.modes[id];
      if (!m.svgPath) return;
      var h = parseModeHint(id, m);
      if (h.limit != null) values[String(h.limit)] = true;
    });
    var numeric = Object.keys(values).map(Number).sort(function (a, b) { return b - a; });
    select.innerHTML = '<option value="all">all</option>' + numeric.map(function (v) {
      return '<option value="' + v + '">' + v + '</option>';
    }).join("");
    select.value = values[current] || current === "all" ? current : "all";
    if (select.value !== current && current !== "all") select.value = "all";
  }
  function populateModeSelect(select, entries, selectedId, fallbackId) {
    var values = entries.map(function (e) { return e.id; });
    var selected = values.indexOf(selectedId) >= 0 ? selectedId : (values.indexOf(fallbackId) >= 0 ? fallbackId : (values[0] || ""));
    select.innerHTML = entries.map(function (e) {
      return '<option value="' + esc(e.id) + '">' + esc(modeOptionLabel(e.id, e.m)) + '</option>';
    }).join("");
    select.value = selected;
    return selected;
  }
  function refreshModeSelects() {
    var c = circuit();
    if (!c) return;
    refreshLimitOptions(c);
    var entries = filteredModes(c);
    state.leftId = populateModeSelect(el("leftMode"), entries, state.leftId, defaultLeft);
    state.rightId = populateModeSelect(el("rightMode"), entries, state.rightId, defaultRight);
    if (!state.leftId) state.leftId = Object.keys(c.modes)[0] || null;
    if (!state.rightId) state.rightId = Object.keys(c.modes)[0] || null;
  }
  function refreshCircuitList() {
    var list = sortedCircuits();
    var select = el("circuitSelect");
    select.innerHTML = list.map(function (c) {
      var score = deteriorationScore(c);
      var badge = score > 0.0001 ? " [Δ+" + score.toFixed(2) + "]" : "";
      return '<option value="' + esc(c.id) + '">' + esc(c.id + " — " + c.title + badge) + '</option>';
    }).join("");
    if (!list.some(function (c) { return c.id === state.circuitId; })) state.circuitId = list[0].id;
    select.value = state.circuitId;
  }
  function renderWorstList() {
    var list = data.circuits.slice().sort(function (a, b) { return deteriorationScore(b) - deteriorationScore(a); }).slice(0, 20);
    el("worstList").innerHTML = list.map(function (c) {
      return '<li data-id="' + esc(c.id) + '"><span>' + esc(c.id) + '</span><span class="score">' + esc((deteriorationScore(c) >= 0 ? "+" : "") + deteriorationScore(c).toFixed(3)) + '</span></li>';
    }).join("");
    Array.prototype.forEach.call(el("worstList").querySelectorAll("li"), function (li) {
      li.addEventListener("click", function () { selectCircuit(li.dataset.id); });
    });
  }
  function renderGateSummary() {
    var s = data.summary || {};
    var p0 = s.p0 || {};
    var p1 = s.p1 || {};
    var lines = [];
    lines.push('<div class="checkList">');
    lines.push('<span>Circuits</span><span>' + esc(s.counts ? s.counts.circuits + " (" + s.counts.historical + " old + " + s.counts.fixtures + " fixtures)" : "—") + '</span>');
    if (p0 && p0.newElectricalErrors) lines.push('<span>P0 new electrical/overlap errors</span><span class="' + (p0.newElectricalErrors.pass ? "pass" : "fail") + '">' + (p0.newElectricalErrors.pass ? "PASS" : "FAIL") + '</span>');
    if (p0 && p0.controlPointPreservation) lines.push('<span>P0 inactive-limit control point</span><span class="' + (p0.controlPointPreservation.pass ? "pass" : "fail") + '">' + (p0.controlPointPreservation.pass ? "PASS" : "FAIL") + '</span>');
    if (p0 && p0.strictNoFalseSuccess) lines.push('<span>P0 Strict no false success</span><span class="' + (p0.strictNoFalseSuccess.pass ? "pass" : "fail") + '">' + (p0.strictNoFalseSuccess.pass ? "PASS" : "FAIL") + '</span>');
    if (p0 && p0.p12Transition) lines.push('<span>P0 14×8 16→15 / R→R−1</span><span class="' + (p0.p12Transition.pass ? "pass" : "fail") + '">' + (p0.p12Transition.pass ? "PASS" : "FAIL") + '</span>');
    if (p0 && p0.railsGlobalOutside) lines.push('<span>P0 global rails outside domain</span><span class="' + (p0.railsGlobalOutside.pass ? "pass" : "fail") + '">' + (p0.railsGlobalOutside.pass ? "PASS" : "FAIL") + '</span>');
    if (p0 && p0.unusableOpIdentity) lines.push('<span>P0 unusable OP identity</span><span class="' + (p0.unusableOpIdentity.pass ? "pass" : "fail") + '">' + (p0.unusableOpIdentity.pass ? "PASS" : "FAIL") + '</span>');
    if (p0 && p0.structuralBaseline) lines.push('<span>P0 structural relations</span><span class="' + (p0.structuralBaseline.pass ? "pass" : "fail") + '">' + (p0.structuralBaseline.pass ? "PASS" : "FAIL") + '</span>');
    if (p0 && p0.opImprovementExamples) lines.push('<span>P0 OP improvement examples</span><span class="' + (p0.opImprovementExamples.pass ? "pass" : "fail") + '">' + (p0.opImprovementExamples.pass ? "PASS" : "FAIL") + '</span>');
    if (p1 && p1.largeAnalogLength) lines.push('<span>P1 large analog length median ' + esc(p1.largeAnalogLength.medianLengthRatio) + '</span><span class="' + (p1.largeAnalogLength.pass ? "pass" : "fail") + '">' + (p1.largeAnalogLength.pass ? "PASS" : "FAIL") + '</span>');
    if (p1 && p1.crossings) lines.push('<span>P1 crossings growth</span><span class="' + (p1.crossings.pass ? "pass" : "fail") + '">' + (p1.crossings.pass ? "PASS" : "FAIL") + '</span>');
    if (p1 && p1.wideParallelDepth) lines.push('<span>P1 wide parallel depth</span><span class="' + (p1.wideParallelDepth.pass ? "pass" : "fail") + '">' + (p1.wideParallelDepth.pass ? "PASS" : "FAIL") + '</span>');
    if (p1 && p1.opBenefit) lines.push('<span>P1 OP benefit (' + esc(p1.opBenefit.offViolations) + '→' + esc(p1.opBenefit.balancedViolations) + ')</span><span class="' + (p1.opBenefit.pass ? "pass" : "fail") + '">' + (p1.opBenefit.pass ? "PASS" : "FAIL") + '</span>');
    if (p1 && p1.timing) lines.push('<span>P1 timing median ratio ' + esc(p1.timing.medianRatio) + '</span><span class="' + (p1.timing.pass ? "pass" : "fail") + '">' + (p1.timing.pass ? "PASS" : "FAIL") + '</span>');
    lines.push('<span>Determinism 3 runs incl fresh</span><span class="' + (s.determinism && s.determinism.pass ? "pass" : "fail") + '">' + (s.determinism && s.determinism.pass ? "PASS" : "FAIL") + '</span>');
    lines.push('</div>');
    el("gateSummary").innerHTML = lines.join("");
  }
  function selectCircuit(id) {
    state.circuitId = id;
    state.leftId = defaultLeft;
    state.rightId = defaultRight;
    el("circuitSelect").value = id;
    afterCircuitChange(true);
  }
  function afterCircuitChange(fit) {
    var c = circuit();
    if (!c) return;
    el("circuitMeta").innerHTML = esc(c.suite + " · " + c.category + " · " + c.devices + " devices (" + c.nonSourceDevices + " non-source) · " + c.nets + " nets" + (c.holdout ? " · HOLDOUT" : "") + " · OP " + c.op.status + (c.op.hintsAvailable ? " (hints " + c.op.mappedCount + "/" + c.op.totalCount + ")" : " (fallback / no hints)"));
    refreshModeSelects();
    renderMeta();
    renderMetrics();
    renderRaw();
    loadSvgs(fit);
  }
  function renderMeta() {
    var c = circuit();
    var left = mode(c, state.leftId);
    var right = mode(c, state.rightId);
    if (!c || !right) return;
    var html = "";
    html += '<div class="row">';
    html += '<span class="pill">' + esc(c.id) + '</span>';
    html += '<span class="pill">' + esc(c.title) + '</span>';
    html += '<span class="pill ' + (c.holdout ? "warn" : "") + '">' + (c.holdout ? "holdout" : "matrix") + '</span>';
    html += '<span class="pill">OP ' + esc(c.op.status) + '</span>';
    html += '<span class="pill">' + esc(c.op.hintsAvailable ? "real ngspice hints" : "no usable hints") + '</span>';
    html += '</div>';
    html += '<div class="statusLine"><b>Left:</b> ' + esc(left ? left.selectionReason : "—") + '</div>';
    html += '<div class="statusLine"><b>Right:</b> ' + esc(right ? right.selectionReason : "—") + '</div>';
    if (right && right.diagnostics && right.diagnostics.search) {
      var search = right.diagnostics.search;
      html += '<div class="statusLine"><b>Request:</b> ' + esc(JSON.stringify(search.request)) + '</div>';
      html += '<div class="statusLine"><b>Selected candidate:</b> ' + esc(search.selectedCandidate || "—") + ' · candidates ' + esc(search.candidateCount) + ' · routed finalists ' + esc(search.routedFinalists) + ' · dominance filtered ' + esc(search.dominanceFiltered) + '</div>';
      html += '<div class="statusLine"><b>Cost breakdown:</b> <span class="mono">' + esc(JSON.stringify(search.cost)) + '</span></div>';
      html += '<div class="statusLine"><b>Timings:</b> <span class="mono">' + esc(JSON.stringify(search.timings)) + '</span></div>';
      html += '<div class="statusLine"><b>Warnings:</b> ' + esc((search.warnings || []).join(" | ") || "none") + '</div>';
    }
    html += '<div class="statusLine"><b>Expectation (predefined keys):</b> <span class="mono">' + esc(JSON.stringify(c.expectation)) + '</span></div>';
    html += '<div class="statusLine"><b>Old baseline defects:</b> <span class="mono">' + esc(JSON.stringify(c.oldDefects || {})) + '</span></div>';
    if (c.sweepSummary) html += '<div class="statusLine"><b>Sweep:</b> runs ' + esc(c.sweepSummary.okRuns) + '/' + esc(c.sweepSummary.totalRuns) + ', strict success ' + esc(c.sweepSummary.strictSuccess) + ', strict failure ' + esc(c.sweepSummary.strictFailure) + ', false success ' + esc(c.sweepSummary.strictFalseSuccess) + ', soft exceed ' + esc(c.sweepSummary.softExceedCount) + '</div>';
    el("metaBox").innerHTML = html;
  }
  function metricRows(left, right) {
    var lm = left ? left.metrics : {};
    var rm = right ? right.metrics : {};
    return [
      ["scene W×H (px)", fmt(lm.sceneWidth, 1) + " × " + fmt(lm.sceneHeight, 1), fmt(rm.sceneWidth, 1) + " × " + fmt(rm.sceneHeight, 1), "w×h"],
      ["scene area (px²)", fmt(lm.sceneArea, 0), fmt(rm.sceneArea, 0), "area"],
      ["scene W/H", fmt(lm.sceneAspect, 3), fmt(rm.sceneAspect, 3), "aspect"],
      ["device shell W×H (px)", fmt(lm.deviceShellWidth, 1) + " × " + fmt(lm.deviceShellHeight, 1), fmt(rm.deviceShellWidth, 1) + " × " + fmt(rm.deviceShellHeight, 1), "shell"],
      ["actual device rows", fmt(lm.deviceRows, 0), fmt(rm.deviceRows, 0), "rows"],
      ["total merged length (px)", fmt(lm.totalLength, 1), fmt(rm.totalLength, 1), "length"],
      ["rail bus length (px)", fmt(lm.railBusLength, 1), fmt(rm.railBusLength, 1), "railbus"],
      ["rail leads (px)", fmt(lm.railLeadLength, 1), fmt(rm.railLeadLength, 1), "raillead"],
      ["signal length (px)", fmt(lm.signalLength, 1), fmt(rm.signalLength, 1), "signal"],
      ["wire crossings", fmt(lm.wireCrossings, 0), fmt(rm.wireCrossings, 0), "cross"],
      ["wire bends", fmt(lm.wireBends, 0), fmt(rm.wireBends, 0), "bends"],
      ["label overlaps", fmt(lm.labelOverlaps, 0), fmt(rm.labelOverlaps, 0), "label"],
      ["symbol/body overlaps", fmt(lm.symbolOverlaps, 0), fmt(rm.symbolOverlaps, 0), "overlap"],
      ["wire intrusions", fmt(lm.wireIntrusions, 0), fmt(rm.wireIntrusions, 0), "intrusion"],
      ["foreign contacts", fmt(lm.foreignContacts, 0), fmt(rm.foreignContacts, 0), "contact"],
      ["connectivity violations", fmt(lm.connectivityViolations, 0), fmt(rm.connectivityViolations, 0), "conn"],
      ["min device gap (px)", fmt(lm.minDeviceGapPx, 1), fmt(rm.minDeviceGapPx, 1), "gap"],
      ["structural pass", String(lm.structuralPass), String(rm.structuralPass), "struct"],
      ["graph/scene pass", String(lm.graphPass), String(rm.graphPass), "graph"],
      ["rail pass", String(lm.railPass), String(rm.railPass), "rail"],
      ["OP violations / denominator", (lm.opRelations ? lm.opRelations.numeratorViolations.total + " / " + lm.opRelations.fixedDenominator.total : "—"), (rm.opRelations ? rm.opRelations.numeratorViolations.total + " / " + rm.opRelations.fixedDenominator.total : "—"), "op"],
      ["OP categories local/branch/group", lm.opRelations ? [lm.opRelations.violationsByCategory["local-orientation"], lm.opRelations.violationsByCategory["branch-order"], lm.opRelations.violationsByCategory["group-order"]].join("/") : "—", rm.opRelations ? [rm.opRelations.violationsByCategory["local-orientation"], rm.opRelations.violationsByCategory["branch-order"], rm.opRelations.violationsByCategory["group-order"]].join("/") : "—", "opcat"],
      ["rail position evaluated/violations", lm.opRelations && lm.opRelations.railPosition ? lm.opRelations.railPosition.evaluated + " / " + lm.opRelations.railPosition.violations : "—", rm.opRelations && rm.opRelations.railPosition ? rm.opRelations.railPosition.evaluated + " / " + rm.opRelations.railPosition.violations : "—", "railpos"],
      ["backend", String(lm.backend), String(rm.backend), "backend"],
      ["layout shape / version", String(lm.layoutShape) + " / " + String(lm.placementVersion), String(rm.layoutShape) + " / " + String(rm.placementVersion), "shape"],
      ["placement / routing ms", fmt(lm.placementMs, 1) + " / " + fmt(lm.routingMs, 1), fmt(rm.placementMs, 1) + " / " + fmt(rm.routingMs, 1), "time"],
      ["requested / actual rows", String(left && left.diagnostics ? left.diagnostics.requestedRows : "—") + " / " + fmt(lm.deviceRows, 0), String(right && right.diagnostics ? right.diagnostics.requestedRows : "—") + " / " + fmt(rm.deviceRows, 0), "reqrows"],
      ["satisfied / geometry changed", left && left.diagnostics && left.diagnostics.search ? String(left.diagnostics.search.request.satisfied) + " / " + String(left.diagnostics.search.request.geometryChanged) : "—", right && right.diagnostics && right.diagnostics.search ? String(right.diagnostics.search.request.satisfied) + " / " + String(right.diagnostics.search.request.geometryChanged) : "—", "sat"],
      ["strict failure", String(rm.strictFailure === true), String(rm.strictFailure === true), "strict"],
      ["selection reason", left ? left.selectionReason : "—", right ? right.selectionReason : "—", "reason"],
    ];
  }
  function renderMetrics() {
    var c = circuit();
    var left = mode(c, state.leftId);
    var right = mode(c, state.rightId);
    var rows = metricRows(left, right);
    var html = '<thead><tr><th>Metric</th><th>Left</th><th>Right</th><th>Δ / note</th></tr></thead><tbody>';
    var lm = left ? left.metrics : {};
    var rm = right ? right.metrics : {};
    rows.forEach(function (row) {
      var delta = "";
      var cls = "";
      if (row[3] === "length" || row[3] === "cross" || row[3] === "rows" || row[3] === "label" || row[3] === "overlap" || row[3] === "conn" || row[3] === "intrusion" || row[3] === "contact") {
        var a = Number(lm[row[3] === "length" ? "totalLength" : row[3] === "cross" ? "wireCrossings" : row[3] === "rows" ? "deviceRows" : row[3] === "label" ? "labelOverlaps" : row[3] === "overlap" ? "symbolOverlaps" : row[3] === "intrusion" ? "wireIntrusions" : row[3] === "contact" ? "foreignContacts" : "connectivityViolations"]);
        var b = Number(rm[row[3] === "length" ? "totalLength" : row[3] === "cross" ? "wireCrossings" : row[3] === "rows" ? "deviceRows" : row[3] === "label" ? "labelOverlaps" : row[3] === "overlap" ? "symbolOverlaps" : row[3] === "intrusion" ? "wireIntrusions" : row[3] === "contact" ? "foreignContacts" : "connectivityViolations"]);
        if (isFinite(a) && isFinite(b)) {
          if (row[3] === "length" && a > 0) delta = (b >= a ? "+" : "") + (((b - a) / a) * 100).toFixed(1) + "%";
          else delta = (b - a >= 0 ? "+" : "") + (b - a);
          cls = b > a ? "deltaBad" : b < a ? "deltaGood" : "";
        }
      } else if (row[3] === "w×h") {
        delta = "left " + row[1] + " → right " + row[2];
      } else if (row[3] === "area" && isFinite(Number(lm.sceneArea)) && Number(lm.sceneArea) > 0) {
        delta = ((Number(rm.sceneArea) / Number(lm.sceneArea) - 1) * 100).toFixed(1) + "%";
      }
      html += '<tr><td>' + esc(row[0]) + '</td><td>' + esc(row[1]) + '</td><td>' + esc(row[2]) + '</td><td class="' + cls + '">' + esc(delta) + '</td></tr>';
    });
    html += '</tbody>';
    el("metricsTable").innerHTML = html;
  }
  function renderRaw() {
    var c = circuit();
    var left = mode(c, state.leftId);
    var right = mode(c, state.rightId);
    el("rawNetlist").textContent = c.netlistText || "";
    el("leftSettings").textContent = JSON.stringify(left ? left.options : null, null, 2);
    el("rightSettings").textContent = JSON.stringify(right ? right.options : null, null, 2);
    el("rawOp").textContent = JSON.stringify({
      status: c.op.status,
      type: c.op.type,
      hintsAvailable: c.op.hintsAvailable,
      mappedCount: c.op.mappedCount,
      totalCount: c.op.totalCount,
      referenceVoltage: c.op.referenceVoltage,
      supplyVoltage: c.op.supplyVoltage,
      hints: c.op.hints,
      nodeVoltages: c.op.nodeVoltages,
      messages: c.op.messages,
      deckValid: c.op.deckValid,
      deckErrors: c.op.deckErrors,
    }, null, 2);
    el("rightDebug").textContent = JSON.stringify(right ? {
      selectionReason: right.selectionReason,
      fingerprint: right.fingerprint,
      diagnostics: right.diagnostics,
      metrics: right.metrics,
    } : null, null, 2);
    el("leftDebug").textContent = JSON.stringify(left ? {
      selectionReason: left.selectionReason,
      fingerprint: left.fingerprint,
      diagnostics: left.diagnostics,
      metrics: left.metrics,
    } : null, null, 2);
    var leftLink = el("leftSvgLink");
    var rightLink = el("rightSvgLink");
    leftLink.href = left && left.svgPath ? left.svgPath : "#";
    leftLink.download = left && left.svgPath ? left.svgPath.split("/").pop() : "";
    rightLink.href = right && right.svgPath ? right.svgPath : "#";
    rightLink.download = right && right.svgPath ? right.svgPath.split("/").pop() : "";
  }
  function loadSvg(path) {
    if (!path) return Promise.resolve("");
    if (svgCache[path]) return Promise.resolve(svgCache[path]);
    return fetch(path).then(function (resp) {
      if (!resp.ok) throw new Error("HTTP " + resp.status + " for " + path);
      return resp.text();
    }).then(function (text) { svgCache[path] = text; return text; });
  }
  function setPane(which, modeObj, svgPath, title, meta) {
    var viewport = el(which + "Viewport");
    var empty = el(which + "Empty");
    var titleEl = el(which + "Title");
    var metaEl = el(which + "Meta");
    titleEl.textContent = title || "—";
    metaEl.textContent = meta || "";
    if (!modeObj || !svgPath) {
      viewport.innerHTML = "";
      empty.style.display = "flex";
      empty.textContent = modeObj ? "SVG not generated for this mode" : "select a mode";
      return;
    }
    empty.style.display = "flex";
    empty.textContent = "loading SVG…";
    loadSvg(svgPath).then(function (text) {
      viewport.innerHTML = text;
      var svg = viewport.querySelector("svg");
      if (svg) {
        svg.removeAttribute("style");
        svg.style.display = "block";
      }
      empty.style.display = "none";
      applyTransform();
    }).catch(function (error) {
      viewport.innerHTML = "";
      empty.style.display = "flex";
      empty.textContent = String(error && error.message ? error.message : error);
    });
  }
  function applyTransform() {
    ["leftViewport", "rightViewport"].forEach(function (id) {
      var node = el(id);
      if (node) node.style.transform = "translate(" + state.tx + "px," + state.ty + "px) scale(" + state.scale + ")";
    });
    el("scaleLabel").textContent = "scale: " + state.scale.toFixed(3) + " px/px (shared) · pan " + state.tx.toFixed(1) + "," + state.ty.toFixed(1);
  }
  function sceneSize(which) {
    var node = el(which + "Viewport").querySelector("svg");
    if (!node) return null;
    var rect = node.getBoundingClientRect();
    var attrW = parseFloat(node.getAttribute("width"));
    var attrH = parseFloat(node.getAttribute("height"));
    var vb = (node.getAttribute("viewBox") || "").split(/[ ,]+/).map(Number);
    var w = attrW || rect.width / (state.scale || 1) || (vb[2] || 0);
    var h = attrH || rect.height / (state.scale || 1) || (vb[3] || 0);
    if (!w || !h) {
      var bb = node.getBBox ? node.getBBox() : null;
      if (bb) { w = bb.width; h = bb.height; }
    }
    return { w: w || 1, h: h || 1 };
  }
  function fitPane(which, otherWhich) {
    var size = sceneSize(which);
    var pane = el(which + "Pane");
    if (!size || !pane) return;
    var rect = pane.getBoundingClientRect();
    var pad = 24;
    var scaleByThis = Math.min((rect.width - pad) / size.w, (rect.height - pad) / size.h);
    var scale = Math.max(0.02, Math.min(scaleByThis, 4));
    if (otherWhich) {
      var other = sceneSize(otherWhich);
      if (other) scale = Math.min(scale, Math.min((rect.width - pad) / other.w, (rect.height - pad) / other.h));
    }
    state.scale = scale;
    state.tx = (rect.width - size.w * scale) / 2;
    state.ty = (rect.height - size.h * scale) / 2;
    applyTransform();
  }
  function loadSvgs(fit) {
    var c = circuit();
    var left = mode(c, state.leftId);
    var right = mode(c, state.rightId);
    var leftPath = left ? left.svgPath : null;
    var rightPath = right ? right.svgPath : null;
    if (state.overlay && c.overlaySvgPath) rightPath = c.overlaySvgPath;
    setPane("left", left, leftPath, "LEFT · " + (left ? left.label : "—"), left ? "backend=" + left.metrics.backend + " · shape=" + left.metrics.layoutShape + " · rows=" + left.metrics.deviceRows + " · len=" + fmt(left.metrics.totalLength, 1) : "");
    setPane("right", right, rightPath, "RIGHT · " + (right ? right.label : "—") + (state.overlay && c.overlaySvgPath ? " (voltage overlay, same geometry)" : ""), right ? "backend=" + right.metrics.backend + " · shape=" + right.metrics.layoutShape + " · rows=" + right.metrics.deviceRows + " · len=" + fmt(right.metrics.totalLength, 1) : "");
    Promise.all([loadSvg(leftPath).catch(function () { return ""; }), loadSvg(rightPath).catch(function () { return ""; })]).then(function () {
      if (fit) fitPane("left", "right");
      else applyTransform();
    });
    el("selectionLabel").textContent = c.id + " · L=" + (left ? left.label : "none") + " · R=" + (right ? right.label : "none");
  }
  function setMode(which, id) {
    if (which === "left") state.leftId = id; else state.rightId = id;
    renderMeta();
    renderMetrics();
    renderRaw();
    loadSvgs(false);
  }
  function initInteractions() {
    el("circuitSelect").addEventListener("change", function (e) { selectCircuit(e.target.value); });
    el("sortBy").addEventListener("change", function () { refreshCircuitList(); renderWorstList(); });
    el("leftMode").addEventListener("change", function (e) { setMode("left", e.target.value); });
    el("rightMode").addEventListener("change", function (e) { setMode("right", e.target.value); });
    ["filterKind", "filterOp", "filterRails", "filterShape", "filterRowMode", "filterLimit"].forEach(function (id) {
      el(id).addEventListener("change", function () {
        var entries = filteredModes(circuit());
        if (entries.length) {
          state.leftId = populateModeSelect(el("leftMode"), entries, state.leftId, defaultLeft);
          state.rightId = populateModeSelect(el("rightMode"), entries, state.rightId, defaultRight);
          renderMeta(); renderMetrics(); renderRaw(); loadSvgs(false);
        }
      });
    });
    el("swapModes").addEventListener("click", function () {
      var tmp = state.leftId; state.leftId = state.rightId; state.rightId = tmp;
      var c = circuit();
      var entries = Object.keys(c.modes || {}).map(function (id) { return { id: id, m: c.modes[id] }; });
      el("leftMode").value = state.leftId;
      el("rightMode").value = state.rightId;
      renderMeta(); renderMetrics(); renderRaw(); loadSvgs(false);
    });
    el("overlayToggle").addEventListener("change", function (e) { state.overlay = e.target.checked; loadSvgs(false); });
    el("fitLeft").addEventListener("click", function () { fitPane("left", null); });
    el("fitLeft2").addEventListener("click", function () { fitPane("left", null); });
    el("fitRight").addEventListener("click", function () { fitPane("right", null); });
    el("fitRight2").addEventListener("click", function () { fitPane("right", null); });
    el("fitBoth").addEventListener("click", function () { fitPane("left", "right"); });
    el("resetZoom").addEventListener("click", function () { state.scale = 1; state.tx = 10; state.ty = 10; applyTransform(); });
    ["leftPane", "rightPane"].forEach(function (id) {
      var pane = el(id);
      var dragging = false, lastX = 0, lastY = 0;
      pane.addEventListener("pointerdown", function (e) {
        if (e.button !== 0) return;
        dragging = true; lastX = e.clientX; lastY = e.clientY;
        pane.classList.add("dragging");
        if (pane.setPointerCapture) pane.setPointerCapture(e.pointerId);
      });
      pane.addEventListener("pointermove", function (e) {
        if (!dragging) return;
        state.tx += e.clientX - lastX; state.ty += e.clientY - lastY;
        lastX = e.clientX; lastY = e.clientY;
        applyTransform();
      });
      var end = function (e) {
        if (!dragging) return;
        dragging = false; pane.classList.remove("dragging");
        if (pane.releasePointerCapture) { try { pane.releasePointerCapture(e.pointerId); } catch (err) {} }
      };
      pane.addEventListener("pointerup", end);
      pane.addEventListener("pointercancel", end);
      pane.addEventListener("wheel", function (e) {
        e.preventDefault();
        var rect = pane.getBoundingClientRect();
        var mx = e.clientX - rect.left, my = e.clientY - rect.top;
        var factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        var next = Math.max(0.02, Math.min(8, state.scale * factor));
        var ratio = next / state.scale;
        state.tx = mx - (mx - state.tx) * ratio;
        state.ty = my - (my - state.ty) * ratio;
        state.scale = next;
        applyTransform();
      }, { passive: false });
    });
    Array.prototype.forEach.call(document.querySelectorAll("[data-scenario]"), function (button) {
      button.addEventListener("click", function () {
        var scenario = button.dataset.scenario;
        var choose = function (circuitId, leftId, rightId, overlay) {
          state.circuitId = circuitId;
          state.leftId = leftId; state.rightId = rightId;
          state.overlay = !!overlay;
          el("overlayToggle").checked = !!overlay;
          el("circuitSelect").value = circuitId;
          afterCircuitChange(true);
        };
        if (scenario === "ota-off") choose("p23-large-ota-bias-mirror-60", "old:semantic-continuous", "v2:analog:auto:off:none:none", false);
        else if (scenario === "ota-op") choose("p23-large-ota-bias-mirror-60", "v2:analog:continuous:off:none:none", "v2:analog:continuous:balanced:none:none", false);
        else if (scenario === "p12-sweep") choose("p12-par-14-d8", "v2:analog:continuous:off:none:none", "v2:analog:continuous:off:limit7:soft", false);
        else if (scenario === "dual") choose("p19-dual-domain-ota-pair", "old:semantic-continuous", "v2:analog:continuous:off:none:none", false);
        else if (scenario === "negative") choose("12-negative-supply", "old:semantic-continuous", "v2:analog:continuous:off:none:none", false);
      });
    });
  }
  function init() {
    fetch("data.json").then(function (response) {
      if (!response.ok) throw new Error("HTTP " + response.status);
      return response.json();
    }).then(function (json) {
      data = json;
      el("statusPill").textContent = "loaded " + data.circuits.length + " circuits";
      initInteractions();
      var params = new URLSearchParams(location.search);
      state.circuitId = params.get("circuit") || "p23-large-ota-bias-mirror-60";
      if (!data.circuits.some(function (c) { return c.id === state.circuitId; })) state.circuitId = data.circuits[0].id;
      state.leftId = params.get("left") || defaultLeft;
      state.rightId = params.get("right") || defaultRight;
      if (params.get("overlay") === "1") { state.overlay = true; el("overlayToggle").checked = true; }
      refreshCircuitList();
      renderWorstList();
      renderGateSummary();
      afterCircuitChange(true);
    }).catch(function (error) {
      el("statusPill").textContent = "load error: " + error.message;
      document.body.insertAdjacentHTML("afterbegin", '<div style="padding:12px;color:#ff7b72">Failed to load data.json: ' + esc(error.message) + '. Serve this folder through serve.mjs (not file://).</div>');
    });
  }
  init();
})();
</script>
</body>
</html>
`;
}
