// Gate 3.0 zoom-freeze profiler: in-browser reproduction at ~2% zoom.
//
// Builds two frontend dists from the same tree:
//   fixed  — current frontend/src/renderer/annotations/nets.ts (clamp fix 96d967a)
//   prefix — 96d967a^ version of nets.ts (no clamp / no AABB reject)
// then drives headless Edge over CDP against the Wire-heavy fixture with a
// saved 2% viewport, sweeps pan + zoom-out/back + pointer moves, and records
// rAF gaps, long tasks, long-animation-frames, CDP CPU self-time, and probe
// round-trip latency. Source file and frontend/dist are restored afterwards.
//
//   $env:JWT_SECRET=''; node testdata/performance/profile-zoom-freeze.mjs
//   $env:JWT_SECRET=''; node testdata/performance/profile-zoom-freeze.mjs --no-build --repeats 1
import fs from "node:fs";
import os from "node:os";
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
// express.static ignores dotfile path segments by default, so .out/dists
// would 404 index.html. Keep variant builds in a dot-free temp directory.
const DISTS_DIR = path.join(os.tmpdir(), "mmo-chip-perf-dists");
const INSTRUMENTATION = fs.readFileSync(path.join(HERE, "lib", "instrumentation.js"), "utf8");
const NETS_TS = path.join(ROOT, "frontend", "src", "renderer", "annotations", "nets.ts");

const FREEZE_SCRIPT = `(() => {
  if (window.__freeze) return;
  const F = { t0: 0, gaps: [], loaf: [] };
  let last = performance.now();
  const tick = (t) => {
    const d = t - last;
    last = t;
    if (F.t0 && d > 40) F.gaps.push({ t: Number((t - F.t0).toFixed(1)), d: Number(d.toFixed(1)) });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (!F.t0) continue;
        F.loaf.push({
          t: Number((e.startTime - F.t0).toFixed(1)),
          dur: Number(e.duration.toFixed(1)),
          blocking: e.blockingDuration == null ? null : Number(e.blockingDuration.toFixed(1)),
          scripts: (e.scripts || []).slice(0, 6).map((s) => ({
            fn: s.sourceFunctionName || "(anonymous)",
            file: String(s.sourceURL || "").split("/").pop(),
            invoker: s.invoker || null,
            dur: Number((s.duration || 0).toFixed(1))
          }))
        });
      }
    }).observe({ type: "long-animation-frame", buffered: false });
  } catch {
    // long-animation-frame unsupported
  }
  F.start = () => {
    F.t0 = performance.now();
    F.gaps = [];
    F.loaf = [];
    return true;
  };
  F.snap = () => ({ gaps: F.gaps.slice(), loaf: F.loaf.slice() });
  window.__freeze = F;
})();`;

// ── CLI ───────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
};
const hasFlag = (name) => argv.includes(`--${name}`);
const REPEATS = Math.max(1, Number(flag("repeats", "3")));
const TIMEOUT_MS = Math.max(5000, Number(flag("timeout", "60000")));
const NO_BUILD = hasFlag("no-build");
const VARIANT_FILTER = flag("variants", "fixed,prefix")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const nowStamp = () => {
  const d = new Date();
  const p = (v, n = 2) => String(v).padStart(n, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};
const RUN_DIR = path.join(OUT_ROOT, "profiles", `zoom-freeze-${flag("tag", nowStamp())}`);
fs.mkdirSync(RUN_DIR, { recursive: true });

const log = (...args) => console.log("[freeze]", ...args);
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
};

// ── Variant builds ────────────────────────────────────────────────────────────
function bundleSizes(dir) {
  const assetsDir = path.join(dir, "assets");
  if (!fs.existsSync(assetsDir)) return null;
  const entries = fs
    .readdirSync(assetsDir)
    .map((name) => ({ name, bytes: fs.statSync(path.join(assetsDir, name)).size }))
    .sort((a, b) => b.bytes - a.bytes);
  return { totalBytes: entries.reduce((s, e) => s + e.bytes, 0), files: entries };
}

function copyDist(src, dst) {
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true });
}

function buildVariants() {
  const fixedDir = path.join(DISTS_DIR, "fixed");
  const prefixDir = path.join(DISTS_DIR, "prefix");
  if (NO_BUILD) {
    for (const dir of [fixedDir, prefixDir]) {
      if (!fs.existsSync(path.join(dir, "index.html"))) {
        throw new Error(`--no-build set but variant dist missing: ${dir}`);
      }
    }
    return {
      fixed: { dist: fixedDir, bundle: bundleSizes(fixedDir) },
      prefix: { dist: prefixDir, bundle: bundleSizes(prefixDir) }
    };
  }

  // Verify the tracked source is clean before swapping anything.
  const status = spawnSync("git", ["status", "--porcelain", "--", "frontend/src/renderer/annotations/nets.ts"], {
    cwd: ROOT,
    encoding: "utf8"
  });
  if (status.stdout.trim()) {
    throw new Error(`nets.ts has uncommitted changes, refusing to swap:\n${status.stdout}`);
  }
  if (!fs.existsSync(path.join(FRONTEND_DIST, "index.html"))) {
    throw new Error("frontend/dist missing; run npm run build first");
  }
  copyDist(FRONTEND_DIST, fixedDir);

  const original = fs.readFileSync(NETS_TS);
  const prefixSource = spawnSync("git", ["show", "96d967a^:frontend/src/renderer/annotations/nets.ts"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024
  });
  if (prefixSource.status !== 0 || !prefixSource.stdout.trim()) {
    throw new Error(`git show pre-fix nets.ts failed: ${prefixSource.stderr}`);
  }
  if (Buffer.compare(original, Buffer.from(prefixSource.stdout, "utf8")) === 0) {
    throw new Error("current nets.ts matches pre-fix; nothing to A/B");
  }
  try {
    fs.writeFileSync(NETS_TS, prefixSource.stdout, "utf8");
    log("building pre-fix frontend dist ...");
    const r = spawnSync("npm", ["run", "build", "-w", "frontend"], {
      cwd: ROOT,
      env: { ...process.env, JWT_SECRET: "" },
      stdio: "inherit",
      shell: true,
      windowsHide: true,
      timeout: 300000
    });
    if (r.status !== 0) throw new Error(`frontend build failed (${r.status})`);
    copyDist(FRONTEND_DIST, prefixDir);
  } finally {
    // Always restore source and the fixed dist, even on build failure.
    fs.writeFileSync(NETS_TS, original);
    copyDist(fixedDir, FRONTEND_DIST);
  }
  const after = spawnSync("git", ["status", "--porcelain", "--", "frontend/src/renderer/annotations/nets.ts"], {
    cwd: ROOT,
    encoding: "utf8"
  });
  if (after.stdout.trim()) throw new Error("nets.ts not restored cleanly");
  log("restored nets.ts and fixed frontend/dist");
  return {
    fixed: { dist: fixedDir, bundle: bundleSizes(fixedDir) },
    prefix: { dist: prefixDir, bundle: bundleSizes(prefixDir) }
  };
}

// ── Backend ───────────────────────────────────────────────────────────────────
async function startBackend(distDir) {
  const port = await freePort();
  const env = {
    ...process.env,
    PORT: String(port),
    JWT_SECRET: "",
    CHIPTOOL_DATA_ROOT: DATA_ROOT,
    CHIPTOOL_FRONTEND_DIST: distDir,
    CHIPTOOL_ML_SIDECAR_URL: "http://127.0.0.1:1",
    NODE_ENV: "production"
  };
  const proc = spawn(process.execPath, ["--import", "tsx", BACKEND_ENTRY], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true
  });
  let stderr = "";
  proc.stderr.on("data", (c) => {
    stderr = (stderr + c.toString()).slice(-8000);
  });
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error(`backend exited early (${proc.exitCode}): ${stderr}`);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) break;
    } catch {
      // not up yet
    }
    await sleep(100);
  }
  if (Date.now() >= deadline) throw new Error("backend health timeout");
  return {
    port,
    proc,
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

// ── CPU profile summary ───────────────────────────────────────────────────────
function summarizeCpuProfile(profile) {
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = new Map();
  let totalUs = 0;
  for (let i = 0; i < profile.samples.length; i += 1) {
    const dt = profile.timeDeltas[i] || 0;
    if (dt <= 0) continue;
    const node = nodes.get(profile.samples[i]);
    if (!node) continue;
    totalUs += dt;
    const cf = node.callFrame;
    const file = String(cf.url || "").split("/").pop() || "(native)";
    const key = `${cf.functionName || "(anonymous)"} @ ${file}:${cf.lineNumber + 1}`;
    self.set(key, (self.get(key) || 0) + dt);
  }
  const sorted = [...self.entries()].sort((a, b) => b[1] - a[1]);
  return {
    totalSampledMs: Number((totalUs / 1000).toFixed(1)),
    topSelfMs: sorted.slice(0, 25).map(([fn, us]) => ({ fn, ms: Number((us / 1000).toFixed(1)) }))
  };
}

// ── One profiling session ─────────────────────────────────────────────────────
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

async function runSession({ variant, distDir, fixture, repeat, sessionIndex }) {
  const die = { id: fixture.id, width: fixture.width, height: fixture.height };
  const backend = await startBackend(distDir);
  const base = `http://127.0.0.1:${backend.port}`;
  const profileDir = path.join(OUT_ROOT, "profiles", `zoom-freeze-${variant}-r${repeat}-${Date.now()}`);
  fs.mkdirSync(profileDir, { recursive: true });
  const browser = await launchBrowser({ profile: profileDir, width: 1440, height: 900 });
  const { Page } = await import("./lib/cdp.mjs");
  const page = new Page(browser, { width: 1440, height: 900 });
  const progress = { currentStep: "boot", steps: [], probes: [] };
  let timedOut = false;
  let result = null;

  try {
    await page.init();
    await page.addInitScript(INSTRUMENTATION);
    await page.addInitScript(FREEZE_SCRIPT);
    await page.navigate(`${base}/`);
    await page.waitFor(`document.readyState === "complete"`, { timeoutMs: 20000, label: "library load" }).catch(() => {});
    const canvas = await page.boundingRect(`document.querySelector("section canvas")`).catch(() => null);
    void canvas;
    const vp = { zoom: 0.02, originX: 0, originY: 0 };
    // Viewport world center near the die center; at 2% the whole die is tiny.
    vp.originX = die.width / 2 - 720 / vp.zoom;
    vp.originY = die.height / 2 - 450 / vp.zoom;
    const prefs = JSON.stringify({
      state: { savedViewports: { [die.id]: vp } },
      version: 2
    });
    await page.evaluate(`localStorage.setItem("mmo-chip-preferences", ${JSON.stringify(prefs)})`);
    await page.navigate(`${base}/die/${encodeURIComponent(die.id)}`);
    await waitForDieReady(page);
    await sleep(900); // let annotations, tiles and net labels settle

    const rect = await page.boundingRect(`document.querySelector("section canvas")`);
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;

    await page.evaluate(`window.__bench.reset("zoom-freeze")`);
    await page.evaluate(`window.__freeze.start()`);
    await page.cdp.send("Profiler.enable", {});
    await page.cdp.send("Profiler.setSamplingInterval", { interval: 1000 });
    await page.cdp.send("Profiler.start", {});

    // Background responsiveness probe: a 1+1 evaluate round-trip. If the
    // renderer main thread is frozen the probe times out or spikes.
    let probing = true;
    const probePromise = (async () => {
      while (probing) {
        const t = Date.now();
        try {
          await page.cdp.send(
            "Runtime.evaluate",
            { expression: "1", returnByValue: true },
            { timeoutMs: 1500 }
          );
          progress.probes.push(Date.now() - t);
        } catch {
          progress.probes.push(-1);
        }
        await sleep(200);
      }
    })();

    const phaseStart = Date.now();
    const steps = progress.steps;
    const markStep = async (name, fn) => {
      progress.currentStep = name;
      const t = Date.now();
      try {
        await fn();
        steps.push({ name, ms: Date.now() - t, ok: true });
      } catch (error) {
        steps.push({ name, ms: Date.now() - t, ok: false, error: String(error.message || error) });
        throw error;
      }
    };

    const actions = (async () => {
      // 1. Pan at 2% with middle-button drags across the die.
      await markStep("pan-2pct-a", async () => {
        await page.drag(cx + 260, cy + 120, cx - 320, cy - 180, { steps: 16, button: "middle" });
        await sleep(80);
      });
      await markStep("pan-2pct-b", async () => {
        await page.drag(cx - 300, cy - 140, cx + 280, cy + 160, { steps: 16, button: "middle" });
        await sleep(80);
      });
      // 2. Zoom out from 2% (~0.8%) and pan there.
      await markStep("zoom-out-to-low", async () => {
        await page.wheel(cx, cy, 90, { modifiers: 2 });
        await sleep(160);
      });
      await markStep("pan-low-a", async () => {
        await page.drag(cx + 200, cy + 100, cx - 260, cy - 120, { steps: 12, button: "middle" });
        await sleep(80);
      });
      // 3. Zoom back to ~2% and sweep sideways.
      await markStep("zoom-back-to-2pct", async () => {
        await page.wheel(cx, cy, -90, { modifiers: 2 });
        await sleep(160);
      });
      await markStep("pan-2pct-c", async () => {
        await page.drag(cx - 220, cy + 80, cx + 240, cy - 100, { steps: 14, button: "middle" });
        await sleep(80);
      });
      // 4. Second low-zoom dip and return.
      await markStep("zoom-out-low-2", async () => {
        await page.wheel(cx, cy, 90, { modifiers: 2 });
        await sleep(160);
      });
      await markStep("zoom-back-2pct-2", async () => {
        await page.wheel(cx, cy, -90, { modifiers: 2 });
        await sleep(160);
      });
      // 5. Small zoom wobble around 2% (gesture coalescing / redraw churn).
      await markStep("zoom-wobble", async () => {
        for (let i = 0; i < 6; i += 1) {
          await page.wheel(cx, cy, i % 2 === 0 ? 35 : -35, { modifiers: 2 });
          await sleep(70);
        }
      });
      // 6. Pointer sweep across the canvas.
      await markStep("pointer-sweep", async () => {
        for (let i = 0; i < 24; i += 1) {
          const px = rect.x + rect.width * (0.15 + 0.7 * (i / 23));
          const py = rect.y + rect.height * (0.25 + 0.5 * ((i * 7) % 24) / 23);
          await page.mouseMove(px, py);
          await sleep(30);
        }
      });
      await page.settleFrames(4);
      await sleep(300);
    })();

    let timeoutHandle;
    const timeoutPromise = new Promise((_, reject) => {
      timeoutHandle = setTimeout(() => reject(Object.assign(new Error("session-timeout"), { code: "timeout" })), TIMEOUT_MS);
    });
    try {
      await Promise.race([actions, timeoutPromise]);
    } catch (error) {
      if (error && error.code === "timeout") {
        timedOut = true;
      } else {
        throw error;
      }
    } finally {
      clearTimeout(timeoutHandle);
    }

    probing = false;
    await Promise.race([probePromise, sleep(2500)]);
    const phaseMs = Date.now() - phaseStart;

    if (!timedOut) {
      let profile = null;
      try {
        profile = await page.cdp.send("Profiler.stop", {}, { timeoutMs: 15000 });
      } catch {
        profile = null;
      }
      const freezeSnap = await page.evaluate(`window.__freeze ? window.__freeze.snap() : null`).catch(() => null);
      const benchSnap = await page.snapshotBench().catch(() => null);
      const heap = await page.heapUsage().catch(() => null);
      const zoomText = await page
        .evaluate(`(() => {
          const chips = [...document.querySelectorAll(".chip")];
          const z = chips.find((el) => /^[0-9]+(\\.[0-9]+)?%$/.test((el.textContent || "").trim()));
          return z ? z.textContent.trim() : null;
        })()`)
        .catch(() => null);
      result = {
        variant,
        repeat,
        sessionIndex,
        timedOut: false,
        phaseMs,
        finalZoomText: zoomText,
        steps,
        probes: {
          count: progress.probes.length,
          timedOut: progress.probes.filter((v) => v < 0).length,
          maxMs: progress.probes.length ? Math.max(...progress.probes) : null,
          p95Ms: progress.probes.length
            ? (() => {
                const s = progress.probes.filter((v) => v >= 0).sort((a, b) => a - b);
                return s.length ? s[Math.min(s.length - 1, Math.floor(0.95 * (s.length - 1)))] : null;
              })()
            : null
        },
        freezes: freezeSnap,
        bench: benchSnap,
        cpuProfile: profile && profile.profile ? summarizeCpuProfile(profile.profile) : null,
        heap
      };
    } else {
      result = {
        variant,
        repeat,
        sessionIndex,
        timedOut: true,
        timeoutMs: TIMEOUT_MS,
        phaseMs,
        timeoutAtStep: progress.currentStep,
        steps,
        probes: {
          count: progress.probes.length,
          timedOut: progress.probes.filter((v) => v < 0).length,
          maxMs: progress.probes.length ? Math.max(...progress.probes) : null
        }
      };
    }
  } catch (error) {
    const debug = await page
      .evaluate(
        `JSON.stringify({ href: location.href, text: (document.body.innerText || "").slice(0, 600), canvas: !!document.querySelector("section canvas"), zoomBtn: !!document.querySelector('button[title^="Zoom out"]') })`
      )
      .catch(() => null);
    result = {
      variant,
      repeat,
      sessionIndex,
      timedOut,
      error: String(error.stack || error),
      debug,
      phaseMs: null,
      steps: progress.steps,
      probes: {
        count: progress.probes.length,
        timedOut: progress.probes.filter((v) => v < 0).length,
        maxMs: progress.probes.length ? Math.max(...progress.probes) : null
      }
    };
  } finally {
    // Browser.close can hang when the renderer is wedged; force kill after a
    // short grace period.
    try {
      await Promise.race([browser.close(), sleep(3500)]);
    } catch {
      // ignore
    }
    if (browser.proc && browser.proc.exitCode === null) killTree(browser.pid);
    await backend.stop().catch(() => {});
  }
  return result;
}

// ── Main ──────────────────────────────────────────────────────────────────────
const fixturesDoc = JSON.parse(fs.readFileSync(FIXTURES_JSON, "utf8"));
const fixtureSlug = flag("fixture", "wires");
const fixture = fixturesDoc.fixtures.find((f) => f.slug === fixtureSlug);
if (!fixture) throw new Error(`fixture not found: ${fixtureSlug}`);

log(`building variants (repeats=${REPEATS}, timeout=${TIMEOUT_MS}ms, fixture=${fixture.slug})`);
const variants = buildVariants();
const meta = {
  startedAt: new Date().toISOString(),
  fixture: { slug: fixture.slug, id: fixture.id, width: fixture.width, height: fixture.height, kind: fixture.kind },
  browser: BROWSER_PATH,
  viewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
  repeats: REPEATS,
  timeoutMs: TIMEOUT_MS,
  variants: {
    fixed: { dist: variants.fixed.dist, bundle: variants.fixed.bundle },
    prefix: { dist: variants.prefix.dist, bundle: variants.prefix.bundle }
  },
  gitHead: spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).stdout.trim()
};
writeJson(path.join(RUN_DIR, "meta.json"), meta);

const sessions = [];
let idx = 0;
for (let rep = 1; rep <= REPEATS; rep += 1) {
  // Alternate variant order per repeat to spread any thermal drift.
  const order = rep % 2 === 1 ? ["fixed", "prefix"] : ["prefix", "fixed"];
  for (const variant of order) {
    if (!VARIANT_FILTER.includes(variant)) continue;
    idx += 1;
    log(`session ${idx}: ${variant} repeat ${rep}/${REPEATS}`);
    const res = await runSession({
      variant,
      distDir: variants[variant].dist,
      fixture,
      repeat: rep,
      sessionIndex: idx
    });
    sessions.push(res);
    writeJson(path.join(RUN_DIR, `raw-${variant}-r${rep}.json`), res);
    if (res.timedOut) {
      log(
        `  TIMEOUT at ${res.timeoutAtStep} after ${res.timeoutMs}ms; completed steps=${res.steps.map((s) => `${s.name}:${s.ms}ms`).join(", ")} probes=${res.probes.count} timedOutProbes=${res.probes.timedOut}`
      );
    } else if (res.error) {
      log(`  ERROR ${res.error.split("\n")[0]}`);
    } else {
      const f = res.bench?.frames ?? {};
      const gaps = res.freezes?.gaps ?? [];
      const bigGaps = gaps.filter((g) => g.d >= 100).length;
      const cpu = res.cpuProfile?.topSelfMs?.slice(0, 3).map((x) => `${x.fn}=${x.ms}ms`).join(" | ");
      log(
        `  phase=${res.phaseMs}ms fps=${f.fpsAvg} maxGap=${f.maxGapMs} over100=${f.over100} gaps>=100=${bigGaps} longTasks=${res.bench?.longTasks?.length} loaf=${res.freezes?.loaf?.length} probesMax=${res.probes.maxMs}ms probeTO=${res.probes.timedOut} zoom=${res.finalZoomText}`
      );
      log(`  cpu: ${cpu || "n/a"}`);
    }
    // Keep an incremental aggregate on disk in case a later session hangs.
    writeJson(path.join(RUN_DIR, "sessions.json"), { meta, sessions, partial: true });
  }
}
writeJson(path.join(RUN_DIR, "sessions.json"), {
  meta,
  sessions,
  finishedAt: new Date().toISOString(),
  partial: false
});
log(`wrote ${path.join(RUN_DIR, "sessions.json")}`);
