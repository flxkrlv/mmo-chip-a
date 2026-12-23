// Gate 3.0 reproducible performance benchmark.
//
//   $env:JWT_SECRET=''; node testdata/performance/run-bench.mjs --fixtures small --repeats 1
//   $env:JWT_SECRET=''; node testdata/performance/run-bench.mjs   (all fixtures, 3 repeats)
//
// Spawns the built backend against the prepared fixture data root
// (testdata/performance/.out/data, built by prepare-data.mjs), drives headless
// Edge over CDP, runs 16 scenarios per fixture/repeat, and writes results to
// testdata/performance/.out/results/<stamp>/.
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  BROWSER_PATH,
  freePort,
  killTree,
  launchBrowser,
  sleep
} from "./lib/cdp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const OUT_ROOT = path.join(HERE, ".out");
const FIXTURES_JSON = path.join(OUT_ROOT, "fixtures.json");
const DATA_ROOT = path.join(OUT_ROOT, "data");
const BACKEND_ENTRY = path.join(ROOT, "backend", "dist", "index.js");
const FRONTEND_DIST = path.join(ROOT, "frontend", "dist");
const INSTRUMENTATION = fs.readFileSync(path.join(HERE, "lib", "instrumentation.js"), "utf8");

// ── CLI ───────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
};
const hasFlag = (name) => argv.includes(`--${name}`);
const REPEATS = Math.max(1, Number(flag("repeats", "3")));
const FIXTURE_FILTER =
  flag("fixtures", "all") === "all"
    ? null
    : flag("fixtures", "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
const SCENARIO_FILTER =
  flag("scenarios", "all") === "all"
    ? null
    : flag("scenarios", "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
const KEEP_OUT = hasFlag("keep");
const HEADFUL = hasFlag("headful");

const ALL_SCENARIOS = [
  "cold-start",
  "warm-start",
  "open-die",
  "pan-large-micrograph",
  "zoom-overview-to-devices",
  "zoom-to-2pct-and-back",
  "layer-toggle",
  "overlays-toggle",
  "multi-layer-preview",
  "wire-create-edit",
  "move-cell-instances",
  "open-cell-re",
  "many-net-labels",
  "circle-text",
  "ws-sync-two-client",
  "save-reopen"
];

const nowStamp = () => {
  const d = new Date();
  const p = (v, n = 2) => String(v).padStart(n, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};
const RUN_DIR = path.join(OUT_ROOT, "results", flag("tag", nowStamp()));
fs.mkdirSync(RUN_DIR, { recursive: true });

const log = (...args) => {
  console.log("[bench]", ...args);
};
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
};

// ── Process helpers ───────────────────────────────────────────────────────────
async function waitForHealth(port, proc, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc && proc.exitCode !== null) {
      throw new Error(`backend exited early (${proc.exitCode})`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return true;
    } catch {
      // not up yet
    }
    await sleep(100);
  }
  throw new Error("backend health timeout");
}

async function startBackend(fixture) {
  const port = await freePort();
  const env = {
    ...process.env,
    PORT: String(port),
    JWT_SECRET: "",
    CHIPTOOL_DATA_ROOT: DATA_ROOT,
    CHIPTOOL_FRONTEND_DIST: FRONTEND_DIST,
    CHIPTOOL_ML_SIDECAR_URL: "http://127.0.0.1:1",
    NODE_ENV: "production"
  };
  const started = Date.now();
  // Shared package exports .ts modules, so the compiled backend still needs the
  // tsx loader at runtime (same as the desktop launcher).
  const proc = spawn(process.execPath, ["--import", "tsx", BACKEND_ENTRY], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true
  });
  let stderr = "";
  let stdout = "";
  proc.stdout.on("data", (chunk) => {
    stdout += chunk.toString();
    if (stdout.length > 100000) stdout = stdout.slice(-50000);
  });
  proc.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
    if (stderr.length > 100000) stderr = stderr.slice(-50000);
  });
  await waitForHealth(port, proc);
  const startupMs = Date.now() - started;
  return {
    port,
    proc,
    startupMs,
    logs: () => ({ stdout: stdout.slice(-10000), stderr: stderr.slice(-10000) }),
    async stop() {
      if (proc.exitCode !== null) return;
      try {
        proc.kill();
      } catch {
        // ignore
      }
      await Promise.race([
        new Promise((resolve) => proc.once("exit", resolve)),
        sleep(1500)
      ]);
      if (proc.exitCode === null) killTree(proc.pid);
    }
  };
}

async function psSampleTree(rootPids) {
  if (process.platform !== "win32" || rootPids.length === 0) return null;
  const script = `
$procs = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize,PrivatePageCount,KernelModeTime,UserModeTime
$procs | ConvertTo-Json -Compress
`;
  const r = spawnSync("powershell", ["-NoProfile", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 15000
  });
  if (r.status !== 0 || !r.stdout.trim()) return null;
  let all;
  try {
    all = JSON.parse(r.stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(all)) all = [all];
  const byParent = new Map();
  for (const p of all) {
    const pid = Number(p.ProcessId);
    const ppid = Number(p.ParentProcessId);
    if (!byParent.has(ppid)) byParent.set(ppid, []);
    byParent.get(ppid).push(pid);
  }
  const wanted = new Set(rootPids.map(Number));
  const queue = [...wanted];
  while (queue.length) {
    const cur = queue.pop();
    for (const child of byParent.get(cur) ?? []) {
      if (!wanted.has(child)) {
        wanted.add(child);
        queue.push(child);
      }
    }
  }
  let workingSet = 0;
  let privateBytes = 0;
  let cpuSeconds = 0;
  let count = 0;
  for (const p of all) {
    if (!wanted.has(Number(p.ProcessId))) continue;
    count += 1;
    workingSet += Number(p.WorkingSetSize ?? 0);
    privateBytes += Number(p.PrivatePageCount ?? 0);
    cpuSeconds += (Number(p.KernelModeTime ?? 0) + Number(p.UserModeTime ?? 0)) / 1e7;
  }
  return { count, workingSetBytes: workingSet, privateBytes, cpuSeconds: Number(cpuSeconds.toFixed(3)) };
}

class ProcessSampler {
  constructor(getPids, intervalMs = 1000) {
    this.getPids = getPids;
    this.intervalMs = intervalMs;
    this.samples = [];
    this.running = false;
  }
  async sampleOnce() {
    const s = await psSampleTree(this.getPids());
    if (s) this.samples.push({ t: Date.now(), ...s });
    return s;
  }
  start() {
    this.running = true;
    const loop = async () => {
      while (this.running) {
        await this.sampleOnce();
        await sleep(this.intervalMs);
      }
    };
    this.loopPromise = loop();
  }
  async stop() {
    this.running = false;
    await this.loopPromise.catch(() => {});
    await this.sampleOnce();
  }
  summary() {
    if (!this.samples.length) return null;
    const cpuFirst = this.samples[0].cpuSeconds;
    const cpuLast = this.samples[this.samples.length - 1].cpuSeconds;
    const maxWs = Math.max(...this.samples.map((s) => s.workingSetBytes));
    const maxPriv = Math.max(...this.samples.map((s) => s.privateBytes));
    return {
      samples: this.samples.length,
      peakWorkingSetBytes: maxWs,
      peakPrivateBytes: maxPriv,
      cpuSecondsDelta: Number((cpuLast - cpuFirst).toFixed(3)),
      cpuPercentApprox: Number(
        (((cpuLast - cpuFirst) / Math.max(0.001, (this.samples[this.samples.length - 1].t - this.samples[0].t) / 1000)) * 100).toFixed(1)
      )
    };
  }
}

async function snapshotProcesses(sampler) {
  return sampler ? sampler.sampleOnce() : null;
}

// ── Page helpers ──────────────────────────────────────────────────────────────
async function waitForLibrary(page) {
  await page.waitFor(`document.querySelectorAll(".thumb-card").length > 0`, {
    timeoutMs: 30000,
    label: "library cards"
  });
  await page.settleFrames(3);
}

async function waitForDieReady(page) {
  await page.waitFor(
    `(() => {
      const c = document.querySelector("section canvas");
      if (!c) return false;
      const r = c.getBoundingClientRect();
      if (r.width < 100 || r.height < 100) return false;
      if (document.body.innerText.includes("loading die")) return false;
      if (!document.querySelector('button[title^="Zoom out"]')) return false;
      return true;
    })()`,
    { timeoutMs: 30000, label: "die ready" }
  );
  await page.settleFrames(4);
}

async function waitForReReady(page) {
  await page.waitFor(
    `(() => {
      const c = document.querySelector("main canvas");
      if (!c) return false;
      const r = c.getBoundingClientRect();
      return r.width > 100 && r.height > 100;
    })()`,
    { timeoutMs: 30000, label: "RE ready" }
  );
  await page.settleFrames(4);
}

async function setPrefsAndNavigate(page, base, die, prefsState) {
  const state = {
    savedViewports: prefsState?.savedViewports ?? {},
    ...prefsState
  };
  const stored = JSON.stringify({ state, version: 2 });
  await page.evaluate(`localStorage.setItem("mmo-chip-preferences", ${JSON.stringify(stored)})`);
  await page.navigate(`${base}/#/die/${encodeURIComponent(die.id)}`).catch(async () => {
    await page.navigate(`${base}/die/${encodeURIComponent(die.id)}`);
  });
}

async function navigateDie(page, base, die, prefsState) {
  const payload = prefsState ?? { savedViewports: {} };
  const stored = JSON.stringify({ state: payload, version: 2 });
  await page.evaluate(`localStorage.setItem("mmo-chip-preferences", ${JSON.stringify(stored)})`);
  await page.navigate(`${base}/die/${encodeURIComponent(die.id)}`);
  await waitForDieReady(page);
}

function fitViewport(die, canvas, padding = 24, zoomOverride = null) {
  const zoom =
    zoomOverride ??
    Math.min((canvas.width - padding * 2) / die.width, (canvas.height - padding * 2) / die.height);
  return {
    zoom,
    originX: die.width / 2 - canvas.width / 2 / zoom,
    originY: die.height / 2 - canvas.height / 2 / zoom
  };
}

async function canvasRect(page, selector = "section canvas") {
  const rect = await page.boundingRect(`document.querySelector(${JSON.stringify(selector)})`);
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    throw new Error(`canvas not found: ${selector}`);
  }
  return rect;
}

async function clickExpr(page, expression, timeoutMs = 10000) {
  return page.clickByExpression(expression, { timeoutMs });
}

async function clickToolbarTitlePrefix(page, prefix) {
  const point = await clickExpr(
    page,
    `[...document.querySelectorAll("button")].find((b) => (b.title || "").startsWith(${JSON.stringify(prefix)}))`
  );
  return point;
}

async function clickRowEye(page, labelPrefix) {
  const point = await clickExpr(
    page,
    `[...document.querySelectorAll(".trow")].find((row) => (row.textContent || "").trim().startsWith(${JSON.stringify(labelPrefix)}))?.querySelector(".trow-eye")`
  );
  return point;
}

async function clickRowLabel(page, labelPrefix) {
  const point = await clickExpr(
    page,
    `(() => {
      const row = [...document.querySelectorAll(".trow")].find((r) => (r.textContent || "").trim().startsWith(${JSON.stringify(labelPrefix)}));
      if (!row) return null;
      return row.querySelector("span");
    })()`
  );
  return point;
}

async function zoomText(page) {
  return page.evaluate(`(() => {
    const chips = [...document.querySelectorAll(".chip")];
    const z = chips.find((el) => /^[0-9]+(\\.[0-9]+)?%$/.test((el.textContent || "").trim()));
    return z ? z.textContent.trim() : null;
  })()`);
}

async function waitZoomAtMost(page, maxPercent, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const text = await zoomText(page);
    if (text) {
      const value = parseFloat(text);
      if (Number.isFinite(value) && value <= maxPercent) return value;
    }
    await sleep(80);
  }
  throw new Error(`zoom did not reach <= ${maxPercent}%`);
}

async function waitForFetch(page, predicate, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snap = await page.snapshotBench();
    if (snap && snap.fetches.some((f) => f.end != null && predicate(f))) return snap;
    await sleep(80);
  }
  throw new Error("waitForFetch timeout");
}

// ── Network / result summarization ────────────────────────────────────────────
function summarizeNetwork(requests) {
  const out = {
    count: requests.length,
    bytes: 0,
    encodedBytes: 0,
    cacheHits: 0,
    diskCacheHits: 0,
    memoryCacheHits: 0,
    failed: 0,
    tileRequests: 0,
    tileBytes: 0,
    tileCacheHits: 0,
    tileCacheHeaders: {},
    apiRequests: [],
    byType: {},
    staticRequests: [],
    cacheControl: {}
  };
  for (const r of requests) {
    const bytes = r.encodedDataLength || 0;
    out.encodedBytes += bytes;
    out.bytes += r.dataLength || 0;
    const cached = r.fromDiskCache || r.fromMemoryCache || r.servedFromCache;
    if (cached) out.cacheHits += 1;
    if (r.fromDiskCache) out.diskCacheHits += 1;
    if (r.fromMemoryCache) out.memoryCacheHits += 1;
    if (r.failed) out.failed += 1;
    out.byType[r.type] = (out.byType[r.type] || 0) + 1;
    let u;
    try {
      u = new URL(r.url);
    } catch {
      continue;
    }
    const p = u.pathname;
    const isTile =
      p.includes("/tiles/") ||
      p.includes("/overlay-images/") && (p.includes("/tiles/") || p.endsWith(".jpg") || p.endsWith(".png"));
    const isApi = p.startsWith("/api/");
    if (isTile) {
      out.tileRequests += 1;
      out.tileBytes += bytes;
      if (cached) out.tileCacheHits += 1;
      const cc = r.headers["cache-control"] || "";
      const etag = r.headers["etag"] || "";
      out.cacheControl[`tile:${cc}`] = (out.cacheControl[`tile:${cc}`] || 0) + 1;
      if (typeof r.headers["x-tile-cache"] === "string") {
        const key = `x-tile-cache:${r.headers["x-tile-cache"]}`;
        out.tileCacheHeaders[key] = (out.tileCacheHeaders[key] || 0) + 1;
      }
      if (etag && out.staticRequests.length < 20) out.staticRequests.push({ path: p, status: r.status, cacheControl: cc, etag });
    }
    if (isApi) {
      out.apiRequests.push({
        method: r.method,
        path: p + u.search,
        status: r.status,
        bytes,
        cacheControl: r.headers["cache-control"] || "",
        etag: r.headers["etag"] || "",
        fromCache: cached,
        durationMs:
          r.startTime && r.endTime ? Number(((r.endTime - r.startTime) * 1000).toFixed(1)) : null
      });
    }
    if (/\.(js|css|woff2?|wasm)(\?|$)/.test(p)) {
      out.cacheControl[`asset:${r.headers["cache-control"] || ""}`] =
        (out.cacheControl[`asset:${r.headers["cache-control"] || ""}`] || 0) + 1;
      if (out.staticRequests.length < 30) {
        out.staticRequests.push({
          path: p,
          status: r.status,
          cacheControl: r.headers["cache-control"] || "",
          etag: r.headers["etag"] || "",
          fromCache: cached,
          bytes
        });
      }
    }
  }
  out.encodedBytes = Math.round(out.encodedBytes);
  out.tileBytes = Math.round(out.tileBytes);
  return out;
}

function summarizeSnapshot(snap, network, heapBefore, heapAfter, proc) {
  if (!snap) return null;
  const fetchByStatus = {};
  for (const f of snap.fetches) {
    const key = `${f.method} ${f.status ?? "ERR"}`;
    fetchByStatus[key] = (fetchByStatus[key] || 0) + 1;
  }
  const fetchMs = snap.fetches.filter((f) => f.ms != null).map((f) => f.ms);
  return {
    page: snap,
    fetchByStatus,
    fetchMsMax: fetchMs.length ? Math.max(...fetchMs) : null,
    network,
    heapBefore,
    heapAfter,
    processes: proc
  };
}

function bundleSizes() {
  const assetsDir = path.join(FRONTEND_DIST, "assets");
  if (!fs.existsSync(assetsDir)) return null;
  const entries = fs
    .readdirSync(assetsDir)
    .map((name) => {
      const st = fs.statSync(path.join(assetsDir, name));
      return { name, bytes: st.size };
    })
    .sort((a, b) => b.bytes - a.bytes);
  return {
    totalBytes: entries.reduce((s, e) => s + e.bytes, 0),
    files: entries
  };
}

// ── Main benchmark ────────────────────────────────────────────────────────────
const fixturesDoc = JSON.parse(fs.readFileSync(FIXTURES_JSON, "utf8"));
const fixtures = fixturesDoc.fixtures.filter((f) => !FIXTURE_FILTER || FIXTURE_FILTER.includes(f.slug));
const scenarioList = ALL_SCENARIOS.filter((s) => !SCENARIO_FILTER || SCENARIO_FILTER.includes(s));

const runMeta = {
  startedAt: new Date().toISOString(),
  branch: (() => {
    try {
      return spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: ROOT, encoding: "utf8" }).stdout.trim();
    } catch {
      return null;
    }
  })(),
  head: (() => {
    try {
      return spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).stdout.trim();
    } catch {
      return null;
    }
  })(),
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  browser: BROWSER_PATH,
  browserVersion: null,
  cpu: (() => {
    try {
      return spawnSync("powershell", ["-NoProfile", "-Command", "(Get-CimInstance Win32_Processor | Select-Object -First 1 Name,NumberOfCores,NumberOfLogicalProcessors,MaxClockSpeed | ConvertTo-Json -Compress)"], { encoding: "utf8", windowsHide: true }).stdout.trim();
    } catch {
      return null;
    }
  })(),
  totalMemoryBytes: (() => {
    try {
      return Number(spawnSync("powershell", ["-NoProfile", "-Command", "[math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory)"], { encoding: "utf8", windowsHide: true }).stdout.trim());
    } catch {
      return null;
    }
  })(),
  repeats: REPEATS,
  scenarios: scenarioList,
  fixtures: fixtures.map((f) => ({ slug: f.slug, label: f.label, kind: f.kind, id: f.id })),
  bundle: bundleSizes(),
  viewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
  backend: { entry: BACKEND_ENTRY, frontendDist: FRONTEND_DIST, dataRoot: DATA_ROOT }
};
writeJson(path.join(RUN_DIR, "meta.json"), runMeta);

const allResults = [];
let browser = null;
let backend = null;

try {
  for (const fixture of fixtures) {
    const slug = fixture.slug;
    const die = {
      id: fixture.id,
      width: fixture.width,
      height: fixture.height,
      name: fixture.name
    };
    const annotationsPath = path.join(DATA_ROOT, "dies", fixture.id, "annotations.json");
    const annotationsBackup = fs.readFileSync(annotationsPath);
    const restoreAnnotations = () => {
      fs.writeFileSync(annotationsPath, annotationsBackup);
    };

    log(`fixture ${slug} (${fixture.kind}) id=${fixture.id}`);
    backend = await startBackend(fixture);
    const base = `http://127.0.0.1:${backend.port}`;
    log(`backend ready on ${backend.port} in ${backend.startupMs}ms`);

    for (let rep = 1; rep <= REPEATS; rep += 1) {
      const profileDir = path.join(OUT_ROOT, "profiles", `${slug}-r${rep}-${Date.now()}`);
      fs.mkdirSync(profileDir, { recursive: true });
      if (HEADFUL) {
        // Headful mode is for local debugging only.
      }
      log(`repeat ${rep}/${REPEATS} profile=${profileDir}`);

      const fixtureResults = [];
      const collect = async (scenarioName, page, actionLatencyMs, extra = {}) => {
        if (!scenarioList.includes(scenarioName)) return;
        const snap = await page.snapshotBench();
        const network = summarizeNetwork(page.requests);
        const heapAfter = await page.heapUsage();
        const proc = await snapshotProcesses(sampler);
        const record = {
          fixture: slug,
          repeat: rep,
          scenario: scenarioName,
          actionLatencyMs:
            actionLatencyMs == null ? null : Number(Number(actionLatencyMs).toFixed(1)),
          ...summarizeSnapshot(snap, network, null, heapAfter, proc),
          ...extra
        };
        fixtureResults.push(record);
        allResults.push(record);
        writeJson(path.join(RUN_DIR, "raw", `${slug}-r${rep}-${scenarioName}.json`), record);
        const frames = snap?.frames ?? {};
        log(
          `  ${scenarioName}: latency=${record.actionLatencyMs}ms fps=${frames.fpsAvg ?? "-"} p95=${frames.intervalP95Ms ?? "-"} longTasks=${snap?.longTasks?.length ?? 0} net=${network.count} cacheHits=${network.cacheHits}`
        );
      };

      const { Page } = await import("./lib/cdp.mjs");

      let page = null;
      const create = async () => {
        const p = new Page(browser, { width: 1440, height: 900 });
        await p.init();
        await p.addInitScript(INSTRUMENTATION);
        return p;
      };

      const sampler = new ProcessSampler(() => [backend.proc.pid, browser?.pid].filter(Boolean));
      sampler.start();

      const recordSkipped = async (scenarioName, reason) => {
        if (!scenarioList.includes(scenarioName)) return;
        const rec = {
          fixture: slug,
          repeat: rep,
          scenario: scenarioName,
          skipped: reason,
          actionLatencyMs: null
        };
        fixtureResults.push(rec);
        allResults.push(rec);
        writeJson(path.join(RUN_DIR, "raw", `${slug}-r${rep}-${scenarioName}.json`), rec);
        log(`  ${scenarioName}: N/A (${reason})`);
      };

      // ── Cold start (fresh profile) ──────────────────────────────────────────
      browser = await launchBrowser({
        profile: profileDir,
        width: 1440,
        height: 900,
        extraArgs: HEADFUL ? [] : []
      });
      runMeta.browserVersion ??= browser.version?.Browser ?? null;
      page = await create();
      await page.clearNodeLogs();
      const coldStartWall = Date.now();
      await page.navigate(`${base}/`);
      await waitForLibrary(page);
      const coldLatency = Date.now() - coldStartWall;
      const coldReadyAt = await page.evaluate(`performance.now()`);
      await collect("cold-start", page, coldLatency, {
        readyAtPerformanceMs: coldReadyAt,
        navigation: await page.evaluate(`(() => {
          const n = performance.getEntriesByType("navigation")[0];
          return n ? { domContentLoaded: n.domContentLoadedEventEnd, load: n.loadEventEnd, responseEnd: n.responseEnd, transferSize: n.transferSize, encodedBodySize: n.encodedBodySize } : null;
        })()`)
      });

      // Graceful close to flush disk cache, then relaunch same profile for warm start.
      await page.cdp.send("Browser.close", {}, { timeoutMs: 5000 }).catch(() => {});
      await Promise.race([
        new Promise((resolve) => browser.proc.once("exit", resolve)),
        sleep(6000)
      ]);
      browser.cdp.close();
      if (browser.proc.exitCode === null) killTree(browser.pid);

      browser = await launchBrowser({ profile: profileDir, width: 1440, height: 900 });
      page = await create();
      await page.clearNodeLogs();
      const warmStartWall = Date.now();
      await page.navigate(`${base}/`);
      await waitForLibrary(page);
      const warmLatency = Date.now() - warmStartWall;
      const warmReadyAt = await page.evaluate(`performance.now()`);
      await collect("warm-start", page, warmLatency, {
        readyAtPerformanceMs: warmReadyAt,
        navigation: await page.evaluate(`(() => {
          const n = performance.getEntriesByType("navigation")[0];
          return n ? { domContentLoaded: n.domContentLoadedEventEnd, load: n.loadEventEnd, responseEnd: n.responseEnd, transferSize: n.transferSize, encodedBodySize: n.encodedBodySize } : null;
        })()`)
      });

      // ── open-die: click card from library ──────────────────────────────────
      if (scenarioList.includes("open-die")) {
        await page.beginScenario("open-die");
        await page.clearNodeLogs();
        const t = Date.now();
        await clickExpr(
          page,
          `document.querySelector('.thumb-card-link[aria-label="open ${fixture.name.replace(/"/g, '\\"')}"]')`
        );
        await waitForDieReady(page);
        const readyMs = Date.now() - t;
        await page.settleFrames(3);
        // Visible-area tiles: wait for tile requests to go quiet (or 4 s cap).
        let quietSince = Date.now();
        let lastTileCount = -1;
        const tileDeadline = Date.now() + 4000;
        while (Date.now() < tileDeadline) {
          const tileCount = page.requests.filter((r) => /\/tiles\//.test(r.url)).length;
          if (tileCount !== lastTileCount) {
            lastTileCount = tileCount;
            quietSince = Date.now();
          } else if (Date.now() - quietSince >= 350) {
            break;
          }
          await sleep(60);
        }
        const visibleLoadedMs = Date.now() - t;
        await collect("open-die", page, Date.now() - t, {
          dieReadyMs: readyMs,
          visibleAreaTilesLoadedMs: visibleLoadedMs,
          tileRequestsAtLoad: lastTileCount
        });
      }

      // Helper state for scenarios that start on the die page.
      const gotoDie = async (prefsState) => {
        await navigateDie(page, base, die, prefsState);
      };

      // Compute default fit viewport after we know canvas dimensions.
      const readCanvas = () => canvasRect(page);
      let cv = await readCanvas().catch(() => null);
      if (!cv) {
        await gotoDie({ savedViewports: {} });
        cv = await readCanvas();
      }
      const overview = fitViewport(die, cv, 24);
      const midView = fitViewport(die, cv, 24, Math.max(overview.zoom * 3, 0.1));

      // ── pan-large-micrograph ───────────────────────────────────────────────
      if (scenarioList.includes("pan-large-micrograph")) {
        // 1:1 view for tile detail.
        const detailed = fitViewport(die, cv, 24, 1);
        await gotoDie({ savedViewports: { [die.id]: detailed } });
        await sleep(300);
        cv = await readCanvas();
        await page.beginScenario("pan-large-micrograph");
        await page.clearNodeLogs();
        const t = Date.now();
        const cx = cv.x + cv.width / 2;
        const cy = cv.y + cv.height / 2;
        await page.drag(cx + 120, cy + 60, cx - 180, cy - 140, { steps: 24, button: "middle" });
        await page.settleFrames(6);
        await sleep(250);
        await collect("pan-large-micrograph", page, Date.now() - t);
      }

      // ── zoom-overview-to-devices ───────────────────────────────────────────
      if (scenarioList.includes("zoom-overview-to-devices")) {
        await gotoDie({ savedViewports: {} });
        await sleep(250);
        cv = await readCanvas();
        const cx = cv.x + cv.width / 2;
        const cy = cv.y + cv.height / 2;
        await page.beginScenario("zoom-overview-to-devices");
        await page.clearNodeLogs();
        const t = Date.now();
        const zoomStart = await zoomText(page);
        // Ctrl + wheel zooms in the viewer; useCanvasGestures uses
        // exp(-deltaY * 0.01), so -70 per tick is ~2x.
        for (let i = 0; i < 3; i += 1) {
          await page.wheel(cx, cy, -70, { modifiers: 2 });
          await sleep(70);
        }
        await page.settleFrames(6);
        await sleep(300);
        await collect("zoom-overview-to-devices", page, Date.now() - t, {
          zoomStart,
          zoomAfter: await zoomText(page)
        });
      }

      // ── zoom-to-2pct-and-back ──────────────────────────────────────────────
      if (scenarioList.includes("zoom-to-2pct-and-back")) {
        await gotoDie({ savedViewports: {} });
        await sleep(250);
        cv = await readCanvas();
        const cx = cv.x + cv.width / 2;
        const cy = cv.y + cv.height / 2;
        await page.beginScenario("zoom-to-2pct-and-back");
        await page.clearNodeLogs();
        const t = Date.now();
        const zoomStartText = await zoomText(page);
        const zoomStart = parseFloat(zoomStartText ?? "0") || 0.4;
        let zoomLow = null;
        // ~0.41x per tick; stop once at/below 2.2% or the viewer's minZoom clamp.
        for (let i = 0; i < 14; i += 1) {
          await page.wheel(cx, cy, 90, { modifiers: 2 });
          await sleep(60);
          const z = await zoomText(page);
          if (z) {
            const value = parseFloat(z);
            if (Number.isFinite(value)) {
              zoomLow = value;
              if (value <= 2.2) break;
            }
          }
        }
        await sleep(250);
        // Wheel back in until at least the starting overview zoom.
        for (let i = 0; i < 16; i += 1) {
          await page.wheel(cx, cy, -90, { modifiers: 2 });
          await sleep(50);
          const z = await zoomText(page);
          const value = z ? parseFloat(z) : NaN;
          if (Number.isFinite(value) && value >= zoomStart * 0.95) break;
        }
        await page.settleFrames(6);
        await sleep(300);
        await collect("zoom-to-2pct-and-back", page, Date.now() - t, {
          zoomStart: zoomStartText,
          zoomLow,
          zoomAfter: await zoomText(page)
        });
      }

      // ── layer-toggle ───────────────────────────────────────────────────────
      if (scenarioList.includes("layer-toggle")) {
        await gotoDie({ savedViewports: {} });
        await sleep(200);
        await page.beginScenario("layer-toggle");
        await page.clearNodeLogs();
        const t = Date.now();
        await clickRowEye(page, "Nets");
        await page.settleFrames(4);
        await sleep(120);
        await clickRowEye(page, "Cells");
        await page.settleFrames(4);
        await sleep(120);
        await clickRowEye(page, "Nets");
        await clickRowEye(page, "Cells");
        await page.settleFrames(4);
        await sleep(150);
        await collect("layer-toggle", page, Date.now() - t);
      }

      // ── overlays-toggle ────────────────────────────────────────────────────
      if (scenarioList.includes("overlays-toggle")) {
        await gotoDie({
          savedViewports: {},
          overlayLayerSettings: {}
        });
        await sleep(600); // overlay list auto-loads from server
        const overlayName = fixture.overlays?.[0]?.name ?? "";
        await page.beginScenario("overlays-toggle");
        await page.clearNodeLogs();
        const t = Date.now();
        await clickRowLabel(page, "Overlay Layers");
        await page.waitFor(
          `[...document.querySelectorAll(".trow")].some((r) => (r.textContent || "").includes(${JSON.stringify(overlayName)}))`,
          { timeoutMs: 10000, label: "overlay layer row" }
        );
        await clickRowEye(page, overlayName);
        await page.settleFrames(4);
        await sleep(500);
        await clickRowEye(page, overlayName);
        await page.settleFrames(4);
        await sleep(200);
        await collect("overlays-toggle", page, Date.now() - t);
      }

      // ── multi-layer-preview ────────────────────────────────────────────────
      if (scenarioList.includes("multi-layer-preview")) {
        await gotoDie({ savedViewports: {} });
        await sleep(200);
        await page.beginScenario("multi-layer-preview");
        await page.clearNodeLogs();
        const t = Date.now();
        await page.clickByText("button", "Multi-layer Preview", { exact: true });
        await page.waitFor(`!!document.querySelector('aside[aria-label="Multi-layer Preview"]')`, {
          timeoutMs: 10000,
          label: "preview aside"
        });
        await page.settleFrames(6);
        await sleep(400);
        const previewInfo = await page.evaluate(`(() => {
          const aside = document.querySelector('aside[aria-label="Multi-layer Preview"]');
          return aside ? { canvases: aside.querySelectorAll("canvas").length, text: (aside.innerText || "").slice(0, 200) } : null;
        })()`);
        await page.clickByText("button", "Multi-layer Preview", { exact: true });
        await page.settleFrames(3);
        await collect("multi-layer-preview", page, Date.now() - t, { previewInfo });
      }

      // ── wire-create-edit ───────────────────────────────────────────────────
      if (scenarioList.includes("wire-create-edit")) {
        await gotoDie({ savedViewports: { [die.id]: overview } });
        await sleep(250);
        cv = await readCanvas();
        await page.beginScenario("wire-create-edit");
        await page.clearNodeLogs();
        const t = Date.now();
        await clickToolbarTitlePrefix(page, "Draw wire");
        const cx = cv.x + cv.width / 2;
        const cy = cv.y + cv.height / 2;
        await page.click(cx - 80, cy - 60);
        await sleep(80);
        await page.click(cx + 60, cy + 40);
        await sleep(80);
        await page.pressEnter();
        let mutationDone = false;
        try {
          await waitForFetch(page, (f) => (f.method === "PUT" || f.method === "PATCH" || f.method === "POST") && f.path.startsWith("/api/dies/"), 12000);
          mutationDone = true;
        } catch {
          mutationDone = false;
        }
        await page.settleFrames(4);
        await sleep(200);
        await collect("wire-create-edit", page, Date.now() - t, { mutationDone });
      }

      // ── move-cell-instances ────────────────────────────────────────────────
      if (scenarioList.includes("move-cell-instances")) {
        const ann = JSON.parse(annotationsBackup.toString("utf8"));
        const cell = ann.cells?.[0];
        const type = ann.cellTypes?.find((ct) => ct.id === cell?.cellTypeId);
        if (!cell || !type) {
          await recordSkipped("move-cell-instances", "no cells in fixture");
        } else {
          const w = type.cropRect?.width ?? 200;
          const h = type.cropRect?.height ?? 200;
          const targetWorld = { x: cell.x + w / 2, y: cell.y + h / 2 };
          const zoom = 1;
          const vp = {
            zoom,
            originX: targetWorld.x - cv.width / 2 / zoom,
            originY: targetWorld.y - cv.height / 2 / zoom
          };
          await gotoDie({ savedViewports: { [die.id]: vp } });
          await sleep(250);
          cv = await readCanvas();
          const sx = cv.x + (targetWorld.x - vp.originX) * zoom;
          const sy = cv.y + (targetWorld.y - vp.originY) * zoom;
          await page.beginScenario("move-cell-instances");
          await page.clearNodeLogs();
          const t = Date.now();
          await page.drag(sx, sy, sx + 60, sy + 30, { steps: 12 });
          let mutationDone = false;
          try {
            await waitForFetch(page, (f) => (f.method === "PUT" || f.method === "PATCH" || f.method === "POST") && f.path.startsWith("/api/dies/"), 12000);
            mutationDone = true;
          } catch {
            mutationDone = false;
          }
          await page.settleFrames(4);
          await sleep(200);
          await collect("move-cell-instances", page, Date.now() - t, { mutationDone, cellId: cell.id });
        }
      }

      // Determine a cell for RE scenarios.
      const annForRe = JSON.parse(annotationsBackup.toString("utf8"));
      const reCell = annForRe.cells?.[0];
      const reType = annForRe.cellTypes?.find((ct) => ct.id === reCell?.cellTypeId);
      const reUrl = reCell
        ? `${base}/re?die=${encodeURIComponent(die.id)}&type=${encodeURIComponent(reCell.cellTypeId)}&cell=${encodeURIComponent(reCell.id)}`
        : null;

      const gotoRe = async () => {
        await page.navigate(reUrl);
        await waitForReReady(page);
      };

      // ── open-cell-re ───────────────────────────────────────────────────────
      if (scenarioList.includes("open-cell-re")) {
        if (!reCell || !reType) {
          await recordSkipped("open-cell-re", "no cells in fixture");
        } else {
          await gotoDie({ savedViewports: {} });
          await sleep(200);
          await page.beginScenario("open-cell-re");
          await page.clearNodeLogs();
          const t = Date.now();
          // Expand the Cells section if collapsed, then the first cell-type group.
          await clickRowLabel(page, "Cells");
          await page.waitFor(
            `[...document.querySelectorAll(".trow")].some((r) => (r.textContent || "").includes(${JSON.stringify(reType.name ?? "")}))`,
            { timeoutMs: 8000, label: "cell type row" }
          ).catch(() => {});
          // Expand the first cell type group row.
          await clickExpr(
            page,
            `(() => {
              const rows = [...document.querySelectorAll(".trow")];
              const target = rows.find((r) => (r.textContent || "").includes(${JSON.stringify(reType.name ?? "Cell")}));
              return target ? target.querySelector("span") : null;
            })()`
          );
          await page.waitFor(`!!document.querySelector('[title="Open in RE Cell"]')`, {
            timeoutMs: 8000,
            label: "open in RE Cell button"
          });
          await clickExpr(page, `document.querySelector('[title="Open in RE Cell"]')`);
          await waitForReReady(page);
          await page.settleFrames(4);
          await sleep(250);
          await collect("open-cell-re", page, Date.now() - t, {
            reUrl: await page.evaluate(`location.pathname + location.search`)
          });
        }
      }

      // ── many-net-labels ────────────────────────────────────────────────────
      if (scenarioList.includes("many-net-labels")) {
        await gotoDie({ savedViewports: {} });
        await sleep(250);
        await page.beginScenario("many-net-labels");
        await page.clearNodeLogs();
        const t = Date.now();
        await page.evaluate(`window.dispatchEvent(new CustomEvent("toggle-settings"))`);
        await page.waitFor(`!!document.querySelector('input[type="checkbox"]')`, {
          timeoutMs: 8000,
          label: "settings panel"
        }).catch(() => {});
        await clickExpr(
          page,
          `[...document.querySelectorAll("label")].find((l) => (l.textContent || "").includes("Net ID overlay"))?.querySelector('input[type="checkbox"]')`
        );
        await page.settleFrames(6);
        await sleep(400);
        const labelsOn = await page.evaluate(`!!document.querySelector("label") && [...document.querySelectorAll("label")].some((l) => (l.textContent || "").includes("Net ID overlay") && l.querySelector('input')?.checked)`);
        await page.evaluate(`window.dispatchEvent(new CustomEvent("toggle-settings"))`);
        await page.settleFrames(2);
        await collect("many-net-labels", page, Date.now() - t, { labelsOn });
      }

      // ── circle-text ────────────────────────────────────────────────────────
      if (scenarioList.includes("circle-text")) {
        if (!reCell || !reType) {
          await recordSkipped("circle-text", "no cells in fixture");
        } else {
          await gotoRe();
          await page.beginScenario("circle-text");
          await page.clearNodeLogs();
          const t = Date.now();
          const rvc = await canvasRect(page, "main canvas");
          const rcx = rvc.x + rvc.width / 2;
          const rcy = rvc.y + rvc.height / 2;
          await clickToolbarTitlePrefix(page, "Draw layer circle");
          await page.click(rcx - 40, rcy - 20);
          await sleep(80);
          await page.click(rcx + 10, rcy + 10);
          await page.settleFrames(4);
          let circleSaved = false;
          try {
            await waitForFetch(page, (f) => f.method !== "GET" && f.path.startsWith("/api/"), 8000);
            circleSaved = true;
          } catch {
            circleSaved = false;
          }
          await clickToolbarTitlePrefix(page, "Place text annotation");
          await page.click(rcx + 40, rcy - 60);
          await page.waitFor(`!!document.querySelector('input[aria-label="Text"]')`, {
            timeoutMs: 8000,
            label: "text editor input"
          });
          const inputRect = await page.boundingRect(`document.querySelector('input[aria-label="Text"]')`);
          await page.click(inputRect.x + inputRect.width / 2, inputRect.y + inputRect.height / 2);
          await page.insertText("PERF");
          await sleep(80);
          await clickExpr(page, `document.querySelector('button[title^="Save (Enter"]')`);
          await page.settleFrames(4);
          await sleep(300);
          let textSaved = false;
          try {
            // Both the circle and the text annotation persist through the same
            // cell-types endpoint; require a second mutation after the circle.
            const deadline = Date.now() + 8000;
            while (Date.now() < deadline) {
              const s = await page.snapshotBench();
              const count = s.fetches.filter(
                (f) => f.method !== "GET" && f.path.startsWith("/api/") && f.end != null
              ).length;
              if (count >= 2) {
                textSaved = true;
                break;
              }
              await sleep(80);
            }
          } catch {
            textSaved = false;
          }
          await collect("circle-text", page, Date.now() - t, { circleSaved, textSaved });
        }
      }

      // ── ws-sync-two-client ─────────────────────────────────────────────────
      if (scenarioList.includes("ws-sync-two-client")) {
        await gotoDie({ savedViewports: {} });
        await sleep(200);
        const browserB = await launchBrowser({
          profile: path.join(OUT_ROOT, "profiles", `${slug}-r${rep}-wsB-${Date.now()}`),
          width: 1440,
          height: 900
        });
        let pageB = null;
        try {
          pageB = new Page(browserB, { width: 1440, height: 900 });
          await pageB.init();
          await pageB.addInitScript(INSTRUMENTATION);
          await pageB.navigate(`${base}/die/${encodeURIComponent(die.id)}`);
          await waitForDieReady(pageB);
          await sleep(500);
          // ensure both are subscribed via WS
          await page.waitFor(
            `window.__bench && window.__bench.snapshot().sockets.some((s) => s.open != null)`,
            { timeoutMs: 8000, label: "client A websocket" }
          ).catch(() => {});
          await pageB.waitFor(
            `window.__bench && window.__bench.snapshot().sockets.some((s) => s.open != null)`,
            { timeoutMs: 8000, label: "client B websocket" }
          ).catch(() => {});
          await page.beginScenario("ws-sync-two-client");
          await pageB.beginScenario("ws-sync-two-client");
          await page.clearNodeLogs();
          await pageB.clearNodeLogs();
          const t = Date.now();
          // Client B makes a small annotation change (toggle a net? use wire draw on A instead)
          // Draw a wire on client A; B should receive the annotations rev broadcast.
          await clickToolbarTitlePrefix(page, "Draw wire");
          const cvA = await canvasRect(page, "section canvas");
          const ax = cvA.x + cvA.width / 2;
          const ay = cvA.y + cvA.height / 2;
          await page.click(ax - 50, ay - 40);
          await sleep(60);
          await page.click(ax + 50, ay + 40);
          await sleep(60);
          await page.pressEnter();
          let broadcastSeen = false;
          try {
            await pageB.waitFor(
              `(() => { const s = window.__bench.snapshot(); return s.sockets.some((sock) => sock.messages.some((m) => m.type === "annotations")); })()`,
              { timeoutMs: 12000, label: "client B annotations broadcast" }
            );
            broadcastSeen = true;
          } catch {
            broadcastSeen = false;
          }
          await page.settleFrames(3);
          await pageB.settleFrames(3);
          const snapA = await page.snapshotBench();
          const snapB = await pageB.snapshotBench();
          const netA = summarizeNetwork(page.requests);
          const netB = summarizeNetwork(pageB.requests);
          const rec = {
            fixture: slug,
            repeat: rep,
            scenario: "ws-sync-two-client",
            actionLatencyMs: Date.now() - t,
            broadcastSeen,
            clientA: summarizeSnapshot(snapA, netA, null, await page.heapUsage(), await snapshotProcesses(sampler)),
            clientB: summarizeSnapshot(snapB, netB, null, await pageB.heapUsage(), null),
            processes: await snapshotProcesses(sampler)
          };
          fixtureResults.push(rec);
          allResults.push(rec);
          writeJson(path.join(RUN_DIR, "raw", `${slug}-r${rep}-ws-sync-two-client.json`), rec);
          log(`  ws-sync-two-client: broadcastSeen=${broadcastSeen} latency=${rec.actionLatencyMs}ms`);
        } finally {
          await browserB.close().catch(() => {});
        }
      }

      // ── save-reopen ────────────────────────────────────────────────────────
      if (scenarioList.includes("save-reopen")) {
        // Make a mutation, then reload the die and verify it persisted.
        await gotoDie({ savedViewports: {} });
        await sleep(200);
        await page.beginScenario("save-reopen");
        await page.clearNodeLogs();
        const t = Date.now();
        // Toggle net visibility or create a wire, wait for save, then reload.
        await clickToolbarTitlePrefix(page, "Draw wire");
        cv = await readCanvas();
        const cx = cv.x + cv.width / 2;
        const cy = cv.y + cv.height / 2;
        await page.click(cx - 70, cy - 50);
        await sleep(60);
        await page.click(cx + 70, cy + 50);
        await sleep(60);
        await page.pressEnter();
        let saveMs = null;
        try {
          await waitForFetch(page, (f) => f.method !== "GET" && f.path.startsWith("/api/dies/"), 12000);
          saveMs = Date.now() - t;
        } catch {
          // ignore
        }
        await sleep(250);
        const reloadStart = Date.now();
        await page.navigate(`${base}/die/${encodeURIComponent(die.id)}`);
        await waitForDieReady(page);
        await page.settleFrames(4);
        await sleep(250);
        await collect("save-reopen", page, Date.now() - t, {
          saveMs,
          reopenMs: Date.now() - reloadStart
        });
      }

      // restore annotations after mutating scenarios for this repeat
      restoreAnnotations();

      await sampler.stop();
      writeJson(path.join(RUN_DIR, `fixture-${slug}-repeat-${rep}.json`), {
        fixture: slug,
        repeat: rep,
        results: fixtureResults,
        backendStartupMs: backend.startupMs
      });

      await page.cdp.send("Browser.close", {}, { timeoutMs: 5000 }).catch(() => {});
      await Promise.race([
        new Promise((resolve) => browser.proc.once("exit", resolve)),
        sleep(5000)
      ]);
      browser.cdp.close();
      if (browser.proc.exitCode === null) killTree(browser.pid);
      browser = null;
      page = null;
    }

    await backend.stop();
    backend = null;
  }
} catch (error) {
  console.error("[bench] FAILED", error);
  process.exitCode = 1;
} finally {
  try {
    if (browser) {
      await browser.close().catch(() => {});
      if (browser.proc.exitCode === null) killTree(browser.pid);
    }
  } catch {
    // ignore cleanup errors
  }
  try {
    if (backend) await backend.stop();
  } catch {
    // ignore cleanup errors
  }
  writeJson(path.join(RUN_DIR, "results.json"), {
    meta: runMeta,
    results: allResults,
    finishedAt: new Date().toISOString()
  });
  log(`wrote ${path.join(RUN_DIR, "results.json")} (${allResults.length} records)`);
}
