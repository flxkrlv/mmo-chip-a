// Gate 4 F031 theme capture + audit harness.
//
//   $env:JWT_SECRET=''
//   node testdata/performance/capture-theme-shots.mjs \
//     --dist testdata/performance/.out/dist-dark-before \
//     --theme dark --out testdata/performance/.out/theme/dark-before --tag dark-before
//   node testdata/performance/capture-theme-shots.mjs \
//     --dist frontend/dist --theme light --tag light-after \
//     --out testdata/performance/.out/theme/light-after --functional-theme
//
// Spawns the built backend against the prepared fixture data root
// (testdata/performance/.out/data), drives one fresh headless Edge profile,
// captures the themed views, and writes screenshots + audit.json. With
// --functional-theme it also runs the pre-paint / legacy-preference /
// Settings toggle / reload + browser-restart persistence checks, plus the
// viewer state-preserving runtime switch: viewport / selection / active tool
// / (enabled) undo-redo survive a Dark<->Light click without a page reload or
// canvas remount, chrome tokens change while the engineering-data canvas keeps
// the same pixels (no inversion / global CSS filters), and the engineering
// data (project JSON, analog devices, SPICE config, image and tile bytes)
// fingerprints identically before and after.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  BROWSER_PATH,
  Page,
  freePort,
  killTree,
  launchBrowser,
  sleep
} from "./lib/cdp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const OUT_ROOT = path.join(HERE, ".out");
const DATA_ROOT = path.join(OUT_ROOT, "data");
const FIXTURES_JSON = path.join(OUT_ROOT, "fixtures.json");
const BACKEND_ENTRY = path.join(ROOT, "backend", "dist", "index.js");

function argValue(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  return process.argv[i + 1] ?? fallback;
}
function hasFlag(name) {
  return process.argv.includes(`--${name}`);
}

const distArg = argValue("dist", path.join(ROOT, "frontend", "dist"));
const distDir = path.resolve(ROOT, distArg);
const outDir = path.resolve(ROOT, argValue("out", path.join(OUT_ROOT, "theme", "capture")));
const tag = argValue("tag", "capture");
const seededTheme = argValue("theme", "dark") === "light" ? "light" : "dark";
const functionalTheme = hasFlag("functional-theme");

fs.mkdirSync(outDir, { recursive: true });
const log = (...args) => console.log("[theme]", ...args);

// Express's res.sendFile refuses paths containing dot-directories (the bench
// saved dist lives under testdata/performance/.out). Copy such a tree to a
// plain temp directory for the backend to serve; the audit names the source.
let serveDistDir = distDir;
let tempServeDir = null;
if (distDir.split(path.sep).some((seg) => seg.startsWith(".") && seg.length > 1)) {
  tempServeDir = path.join(os.tmpdir(), `mmo-theme-dist-${tag}-${Date.now()}`);
  fs.cpSync(distDir, tempServeDir, { recursive: true });
  serveDistDir = tempServeDir;
  log("serving dot-directory dist via temp copy", tempServeDir);
}

// Same constraint for the fixture data: Express res.sendFile refuses paths
// containing a dot-directory, so /image and /tiles/* would 500 with
// "Not Found" when DATA_ROOT lives under .out. Junction the data root to a
// plain temp path; all reads/writes still land in the real fixture tree.
let dataRootDir = DATA_ROOT;
let tempDataLink = null;
if (DATA_ROOT.split(path.sep).some((seg) => seg.startsWith(".") && seg.length > 1)) {
  tempDataLink = path.join(os.tmpdir(), `mmo-theme-data-${tag}-${Date.now()}`);
  try {
    fs.symlinkSync(DATA_ROOT, tempDataLink, "junction");
    dataRootDir = tempDataLink;
    log("serving dot-directory data root via temp junction", tempDataLink);
  } catch (error) {
    log("data junction failed, falling back to direct data root:", String(error && error.message || error));
    tempDataLink = null;
  }
}

const fixture = JSON.parse(fs.readFileSync(FIXTURES_JSON, "utf8")).fixtures.find(
  (f) => f.slug === "small"
);
if (!fixture) throw new Error("small fixture missing from fixtures.json");
const dieId = fixture.id;

// ── Backend ──────────────────────────────────────────────────────────────
async function waitForHealth(port, proc, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error(`backend exited early (${proc.exitCode})`);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await sleep(100);
  }
  throw new Error("backend health timeout");
}

async function startBackend() {
  const port = await freePort();
  const env = {
    ...process.env,
    PORT: String(port),
    JWT_SECRET: "",
    CHIPTOOL_DATA_ROOT: dataRootDir,
    CHIPTOOL_FRONTEND_DIST: serveDistDir,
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
    stderr += c.toString();
    if (stderr.length > 40000) stderr = stderr.slice(-20000);
  });
  await waitForHealth(port, proc);
  return {
    port,
    base: `http://127.0.0.1:${port}`,
    proc,
    stderr: () => stderr.slice(-8000),
    async stop() {
      if (proc.exitCode !== null) return;
      try {
        proc.kill();
      } catch {
        // ignore
      }
      await Promise.race([new Promise((r) => proc.once("exit", r)), sleep(1200)]);
      if (proc.exitCode === null) killTree(proc.pid);
    }
  };
}

// ── Init scripts ─────────────────────────────────────────────────────────
function seedScript(theme, seedOnceKey) {
  const payload =
    theme === "legacy"
      ? { state: { savedViewports: {} }, version: 2 }
      : { state: { siteTheme: theme, savedViewports: {} }, version: 2 };
  return `
    try {
      if (!sessionStorage.getItem(${JSON.stringify(seedOnceKey)})) {
        localStorage.setItem("mmo-chip-preferences", ${JSON.stringify(JSON.stringify(payload))});
        sessionStorage.setItem(${JSON.stringify(seedOnceKey)}, "1");
      }
    } catch (e) {}
  `;
}

const PAINT_PROBE = `
  (function () {
    window.__themeProbe = window.__themeProbe || [];
    requestAnimationFrame(function () {
      var root = document.documentElement;
      var body = document.body;
      window.__themeProbe.push({
        when: "first-raf",
        cls: root ? root.className : "",
        bodyBg: body ? getComputedStyle(body).backgroundColor : "",
        rootBg: root ? getComputedStyle(root).backgroundColor : "",
        ink: root ? getComputedStyle(root).getPropertyValue("--ink").trim() : ""
      });
    });
  })();
`;

// ── In-page contrast audit ───────────────────────────────────────────────
const CONTRAST_AUDIT = `(() => {
  function parseColor(str) {
    const m = /^rgba?\\(([^)]+)\\)$/.exec((str || "").trim());
    if (!m) return null;
    const parts = m[1].split(/[,/ ]+/).filter(Boolean).map(Number);
    if (parts.length < 3 || parts.some((n) => !Number.isFinite(n))) return null;
    return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
  }
  function over(fg, bg) {
    const a = fg[3];
    return [
      fg[0] * a + bg[0] * (1 - a),
      fg[1] * a + bg[1] * (1 - a),
      fg[2] * a + bg[2] * (1 - a),
      1
    ];
  }
  function lum(c) {
    const ch = c.slice(0, 3).map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  }
  function ratio(a, b) {
    const la = lum(a), lb = lum(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }
  function bgFor(el) {
    const layers = [];
    let node = el;
    while (node && node.nodeType === 1) {
      const cs = getComputedStyle(node);
      if (cs.backgroundImage && cs.backgroundImage !== "none") return { unknown: "bg-image" };
      const bg = parseColor(cs.backgroundColor);
      if (bg && bg[3] > 0) layers.push(bg);
      if (node === document.body || node === document.documentElement) break;
      node = node.parentElement;
    }
    let base = [255, 255, 255, 1];
    for (let i = layers.length - 1; i >= 0; i--) base = over(layers[i], base);
    return { bg: base };
  }
  function visible(el) {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    if (r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return false;
    let node = el;
    while (node && node.nodeType === 1) {
      const cs = getComputedStyle(node);
      if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") return false;
      if (parseFloat(cs.opacity) === 0) return false;
      node = node.parentElement;
    }
    return true;
  }
  function selectorOf(el) {
    let s = el.tagName.toLowerCase();
    if (el.id) s += "#" + el.id;
    if (el.className && typeof el.className === "string") {
      const cls = el.className.trim().split(/\\s+/).slice(0, 2).join(".");
      if (cls) s += "." + cls;
    }
    const aria = el.getAttribute("aria-label");
    if (aria) s += '[' + "aria-label=" + JSON.stringify(aria.slice(0, 30)) + ']';
    return s;
  }
  function directText(el) {
    let out = "";
    for (const n of el.childNodes) {
      if (n.nodeType === 3) out += n.textContent;
    }
    return out.replace(/\\s+/g, " ").trim();
  }
  const seen = new Set();
  const rows = [];
  const controls = [];
  const all = document.querySelectorAll("body *");
  for (const el of all) {
    const tag = el.tagName.toLowerCase();
    if (tag === "script" || tag === "style" || tag === "noscript" || tag === "canvas" || tag === "svg") continue;
    if (el.closest("svg")) continue;
    if (el.closest('[aria-hidden="true"]')) continue;
    const isControl = tag === "input" || tag === "select" || tag === "textarea";
    let text = directText(el);
    let fgStr = null;
    if (isControl) {
      const type = (el.getAttribute("type") || "text").toLowerCase();
      if (type === "checkbox" || type === "radio" || type === "range" || type === "color" || type === "file" || type === "hidden") {
        // non-text visuals: record computed colors only
      } else {
        text = (el.value || el.getAttribute("placeholder") || "").trim();
      }
      const cs = getComputedStyle(el);
      fgStr = cs.color;
      if (visible(el)) {
        controls.push({
          tag, type: el.getAttribute("type") || "",
          bg: cs.backgroundColor, color: cs.color, border: cs.borderTopColor,
          radius: cs.borderRadius, fontSize: cs.fontSize,
          aria: el.getAttribute("aria-label") || el.getAttribute("placeholder") || ""
        });
      }
    } else {
      if (!text) continue;
      fgStr = getComputedStyle(el).color;
    }
    if (!text) continue;
    if (!visible(el)) continue;
    if (el.classList.contains("perf-hud")) continue;
    const bgRes = bgFor(el);
    if (bgRes.unknown) continue;
    const fg = parseColor(fgStr);
    if (!fg) continue;
    const fgc = over(fg, bgRes.bg);
    const cs = getComputedStyle(el);
    const fontSize = parseFloat(cs.fontSize) || 12;
    const weight = parseInt(cs.fontWeight, 10) || 400;
    const large = fontSize >= 24 || (fontSize >= 18.66 && weight >= 700);
    const min = large ? 3 : 4.5;
    const r = ratio(fgc, bgRes.bg);
    const key = selectorOf(el) + "|" + text.slice(0, 24);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({
      sel: selectorOf(el),
      text: text.slice(0, 60),
      fg: fgStr,
      bg: "rgb(" + bgRes.bg.slice(0, 3).map((v) => Math.round(v)).join(",") + ")",
      ratio: Number(r.toFixed(2)),
      min,
      fontSize,
      weight,
      pass: r >= min - 0.005
    });
  }
  const fails = rows.filter((r) => !r.pass).sort((a, b) => a.ratio - b.ratio);
  const ratios = rows.map((r) => r.ratio).sort((a, b) => a - b);
  return {
    checked: rows.length,
    failures: fails.length,
    minRatio: ratios.length ? ratios[0] : null,
    failuresList: fails.slice(0, 40),
    controls: controls.slice(0, 60)
  };
})()`;

const TOKENS = [
  "--bg", "--card", "--panel", "--l0", "--l1", "--l2", "--l3",
  "--ink", "--ink2", "--ink3", "--accent", "--accentFg", "--accentInk",
  "--accentBg", "--ok", "--warn", "--err", "--errBg", "--warnBg"
];

async function auditPage(page, audit, name) {
  const data = await page.evaluate(`(() => {
    const cs = getComputedStyle(document.documentElement);
    const tokens = {};
    for (const t of ${JSON.stringify(TOKENS)}) tokens[t] = cs.getPropertyValue(t).trim();
    return {
      url: location.pathname + location.search,
      htmlClass: document.documentElement.className,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      tokens,
      title: document.title
    };
  })()`);
  const contrast = await page.evaluate(CONTRAST_AUDIT);
  audit.pages[name] = { ...data, contrast };
  const c = contrast;
  log(
    `audit ${name}: class="${data.htmlClass}" bg=${data.bodyBg} text=${c.checked} fails=${c.failures} min=${c.minRatio}`
  );
}

async function shot(page, audit, name) {
  await page.settleFrames(3);
  await sleep(160);
  const file = path.join(outDir, `${name}.png`);
  const result = await page.cdp.send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(file, Buffer.from(result.data, "base64"));
  audit.screenshots.push(name);
  log("shot", name);
}

async function clipHash(page, rect, file) {
  const result = await page.cdp.send("Page.captureScreenshot", {
    format: "png",
    clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 }
  });
  const buf = Buffer.from(result.data, "base64");
  if (file) fs.writeFileSync(file, buf);
  return crypto.createHash("sha256").update(buf).digest("hex");
}

// ── Page helpers ─────────────────────────────────────────────────────────
async function waitLibrary(page) {
  await page.waitFor(`document.querySelectorAll(".thumb-card").length > 0`, {
    timeoutMs: 30000,
    label: "library cards"
  });
  await page.settleFrames(4);
  await page.waitFor(`!!document.querySelector('span[title^="dev ("]')`, {
    timeoutMs: 8000,
    label: "presence strip dev"
  }).catch(() => {});
  await page.settleFrames(2);
}

async function waitDieReady(page) {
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
  await page.settleFrames(6);
  await sleep(500);
}

async function dismissOverlay(page) {
  await page.pressKey("Escape");
  await sleep(150);
}

async function closeDialogIfOpen(page, labelFragment) {
  const open = await page.evaluate(
    `!!document.querySelector('[role="dialog"]')`
  );
  if (!open) return;
  await page.pressKey("Escape");
  await sleep(150);
  const still = await page.evaluate(`!!document.querySelector('[role="dialog"]')`);
  if (still) {
    await page.evaluate(`(() => {
      const btns = [...document.querySelectorAll('[role="dialog"] button')];
      const b = btns.find((x) => /^(Close|Cancel|Done)$/i.test((x.textContent || "").trim()));
      if (b) b.click();
    })()`);
    await sleep(150);
  }
  if (labelFragment) {
    await page.waitFor(`!document.querySelector('[role="dialog"]')`, {
      timeoutMs: 4000,
      label: `dialog closed after ${labelFragment}`
    }).catch(() => {});
  }
}

async function getAnnotations(base) {
  const res = await fetch(`${base}/api/dies/${encodeURIComponent(dieId)}/annotations`);
  if (!res.ok) throw new Error(`annotations GET ${res.status}`);
  return res.json();
}

// Engineering-data fingerprint: raw response bytes for every project / die /
// micrograph endpoint the canvas reads. A theme switch must not alter any of
// them (geometry, coords, process + user colors, extraction config, pixels).
async function fetchDataFingerprint(base) {
  const id = encodeURIComponent(dieId);
  const targets = {
    die: `/api/dies/${id}`,
    annotations: `/api/dies/${id}/annotations`,
    analogDevices: `/api/dies/${id}/analog-devices`,
    spiceConfig: `/api/dies/${id}/spice-config`,
    image: `/api/dies/${id}/image`,
    tile: `/api/dies/${id}/tiles/2/0/0`
  };
  const out = {};
  for (const [name, url] of Object.entries(targets)) {
    const res = await fetch(`${base}${url}`);
    const buf = Buffer.from(await res.arrayBuffer());
    out[name] = {
      status: res.status,
      contentType: res.headers.get("content-type"),
      bytes: buf.length,
      sha256: crypto.createHash("sha256").update(buf).digest("hex")
    };
  }
  return out;
}

// ── Main capture pass ───────────────────────────────────────────────────
async function capturePass(base, audit) {
  const profile = path.join(outDir, `profile-${tag}-${Date.now()}`);
  const browser = await launchBrowser({ profile, width: 1440, height: 900 });
  const page = new Page(browser, { width: 1440, height: 900 });
  try {
    await page.init();
    await page.addInitScript(seedScript(seededTheme, "__theme_seed_capture"));
    await page.addInitScript(PAINT_PROBE);

    const annotations = await getAnnotations(base);
    const reCell = annotations.cells?.[0];
    const reType = annotations.cellTypes?.find((t) => t.id === reCell?.cellTypeId);
    if (!reCell || !reType) audit.notes.push("no RE cell in fixture");

    // 1. Library
    await page.navigate(`${base}/`);
    await waitLibrary(page);
    audit.paintProbe = await page.evaluate(`window.__themeProbe && window.__themeProbe[0]`);
    audit.presence = await page.evaluate(`(() => {
      const el = document.querySelector('span[title^="dev ("]');
      return el ? el.title : null;
    })()`);
    await shot(page, audit, "01-library");
    await auditPage(page, audit, "library");

    // Library kebab menu
    await page.clickByExpression(`document.querySelector('button.kebab[aria-label^="actions for"]')`);
    await page.waitFor(`!!document.querySelector('.menu[role="menu"]')`, { label: "library menu" });
    await shot(page, audit, "02-library-menu");
    await auditPage(page, audit, "library-menu");
    await dismissOverlay(page);
    await page.waitFor(`!document.querySelector('.menu[role="menu"]')`, { timeoutMs: 4000, label: "menu closed" }).catch(() => {});

    // Tile cache info
    await page.clickByExpression(`document.querySelector('button[aria-label^="tile cache information for"]')`);
    await page.waitFor(`!!document.querySelector('[role="dialog"][aria-label^="Tile cache information for"]')`, {
      timeoutMs: 10000,
      label: "tile info dialog"
    });
    await sleep(300);
    await shot(page, audit, "03-library-tile-info");
    await auditPage(page, audit, "library-tile-info");
    await page.clickByExpression(`[...document.querySelectorAll('[role="dialog"] button')].find((b) => (b.textContent || "").trim() === "Close")`);
    await page.waitFor(`!document.querySelector('[role="dialog"]')`, { timeoutMs: 5000, label: "tile info closed" }).catch(() => {});

    // Folder picker
    await page.clickByText("button", "Open folder", { exact: false });
    await page.waitFor(`!!document.querySelector('.dialog-box')`, { timeoutMs: 10000, label: "folder picker" });
    await sleep(400);
    await shot(page, audit, "04-library-folder-picker");
    await auditPage(page, audit, "library-folder-picker");
    await page.clickByExpression(`[...document.querySelectorAll('.dialog-box button')].find((b) => (b.textContent || "").trim() === "Cancel")`);
    await page.waitFor(`!document.querySelector('.dialog-box')`, { timeoutMs: 5000, label: "folder picker closed" });

    // Rename dialog (do not confirm — fixture data stays unmodified)
    await page.clickByExpression(`document.querySelector('button.kebab[aria-label^="actions for"]')`);
    await page.waitFor(`!!document.querySelector('.menu[role="menu"]')`, { label: "library menu again" });
    await page.clickByExpression(`[...document.querySelectorAll('.menu [role="menuitem"], [role="menuitem"]')].find((b) => (b.textContent || "").trim() === "Rename")`);
    await page.waitFor(`!!document.querySelector('.dialog-box .dialog-input')`, { timeoutMs: 6000, label: "rename dialog" });
    await sleep(200);
    await shot(page, audit, "05-library-rename-dialog");
    await auditPage(page, audit, "library-rename-dialog");

    // Trigger a rename failure toast via one-shot fetch override, then cancel dialog is gone
    await page.evaluate(`(() => {
      const original = window.fetch;
      window.__restoreFetch = () => { window.fetch = original; };
      let fired = false;
      window.fetch = function (...args) {
        const url = typeof args[0] === "string" ? args[0] : (args[0] && args[0].url) || "";
        const method = (args[1] && args[1].method) || "GET";
        if (!fired && method !== "GET" && url.includes("/api/dies/")) {
          fired = true;
          return Promise.resolve(new Response(JSON.stringify({ error: "Theme audit simulated failure" }), {
            status: 500,
            headers: { "Content-Type": "application/json" }
          }));
        }
        return original.apply(this, args);
      };
    })()`);
    await page.evaluate(`(() => {
      const input = document.querySelector('.dialog-box .dialog-input');
      if (input) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
        setter.call(input, "rename-should-fail");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    })()`);
    await page.clickByExpression(`[...document.querySelectorAll('.dialog-box button')].find((b) => (b.textContent || "").trim() === "OK")`);
    await page.waitFor(`!!document.querySelector('.toast-container .toast')`, { timeoutMs: 6000, label: "toast" });
    await sleep(200);
    await shot(page, audit, "06-library-toast");
    await auditPage(page, audit, "library-toast");
    await page.evaluate(`window.__restoreFetch && window.__restoreFetch()`);

    // 2. Viewer
    await page.navigate(`${base}/die/${encodeURIComponent(dieId)}`);
    await waitDieReady(page);
    await shot(page, audit, "10-viewer");
    await auditPage(page, audit, "viewer");
    const canvasRect = await page.boundingRect(`document.querySelector("section canvas")`);
    audit.canvasHashes.viewerFull = await clipHash(
      page,
      canvasRect,
      path.join(outDir, "canvas-viewer-clip.png")
    );
    const viewerAfter = await page.boundingRect(`document.querySelector("section canvas")`);
    audit.canvasRects = { viewer: canvasRect };

    // Context menu on canvas
    await page.click(canvasRect.x + canvasRect.width * 0.5, canvasRect.y + canvasRect.height * 0.5, { button: "right" });
    await page.waitFor(`!!document.querySelector('.menu')`, { timeoutMs: 5000, label: "die context menu" });
    await sleep(150);
    await shot(page, audit, "11-viewer-context-menu");
    await auditPage(page, audit, "viewer-context-menu");
    await dismissOverlay(page);
    await page.waitFor(`!document.querySelector('.menu')`, { timeoutMs: 3000, label: "context menu closed" }).catch(() => {});

    // Settings (contains Appearance Dark/Light)
    await page.clickByExpression(`[...document.querySelectorAll('button')].find((b) => (b.title || "").startsWith("Project settings"))`);
    await page.waitFor(`!!document.querySelector('[role="dialog"][aria-label="Project Settings"]')`, {
      timeoutMs: 5000,
      label: "settings dialog"
    });
    await sleep(200);
    audit.settingsThemeButtons = await page.evaluate(`(() => {
      return [...document.querySelectorAll('[role="dialog"][aria-label="Project Settings"] button')]
        .filter((b) => ["Dark", "Light"].includes((b.textContent || "").trim()))
        .map((b) => ({
          label: b.textContent.trim(),
          pressed: b.getAttribute("aria-pressed"),
          className: b.className,
          bg: getComputedStyle(b).backgroundColor,
          color: getComputedStyle(b).color
        }));
    })()`);
    await shot(page, audit, "12-viewer-settings");
    await auditPage(page, audit, "viewer-settings");
    await dismissOverlay(page);
    await page.waitFor(`!document.querySelector('[role="dialog"][aria-label="Project Settings"]')`, { timeoutMs: 5000, label: "settings closed" }).catch(() => {});

    // Shortcuts
    await page.evaluate(`window.dispatchEvent(new CustomEvent("toggle-shortcuts"))`);
    await page.waitFor(`!!document.querySelector('[role="dialog"][aria-label="Keyboard Shortcuts"]')`, {
      timeoutMs: 5000,
      label: "shortcuts dialog"
    });
    await sleep(200);
    await shot(page, audit, "13-viewer-shortcuts");
    await auditPage(page, audit, "viewer-shortcuts");
    await dismissOverlay(page);
    await page.waitFor(`!document.querySelector('[role="dialog"][aria-label="Keyboard Shortcuts"]')`, { timeoutMs: 5000, label: "shortcuts closed" }).catch(() => {});

    // Export GDSII dialog
    await page.clickByText("button", "Export GDSII", { exact: false });
    await page.waitFor(`!!document.querySelector('[role="dialog"][aria-labelledby="gds-export-title"]')`, {
      timeoutMs: 8000,
      label: "gds export dialog"
    });
    await sleep(400);
    await shot(page, audit, "14-viewer-gds-export");
    await auditPage(page, audit, "viewer-gds-export");
    await dismissOverlay(page);
    await page.waitFor(`!document.querySelector('[role="dialog"][aria-labelledby="gds-export-title"]')`, { timeoutMs: 5000, label: "gds dialog closed" }).catch(() => {});

    // Multi-layer Preview
    await page.clickByExpression(`[...document.querySelectorAll('button')].find((b) => (b.textContent || "").trim() === "Multi-layer Preview")`);
    await page.waitFor(`!!document.querySelector('aside[aria-label="Multi-layer Preview"]')`, {
      timeoutMs: 8000,
      label: "preview open"
    });
    await sleep(600);
    await shot(page, audit, "15-viewer-multi-preview");
    await auditPage(page, audit, "viewer-multi-preview");
    await page.clickByExpression(`[...document.querySelectorAll('button')].find((b) => (b.textContent || "").trim() === "Multi-layer Preview")`);
    await sleep(250);

    // Grid presets popover
    await page.clickByExpression(`document.querySelector('button[aria-label="Open grid presets"]')`);
    await page.waitFor(`[...document.querySelectorAll('div')].some((d) => (d.textContent || "").includes("Grid presets") && d.querySelector('button'))`, {
      timeoutMs: 5000,
      label: "grid presets"
    });
    await sleep(200);
    await shot(page, audit, "16-viewer-grid-presets");
    await auditPage(page, audit, "viewer-grid-presets");
    await dismissOverlay(page);
    await sleep(150);

    // Screenshot resolution panel (right-click screenshot button)
    const shotBtn = await page.boundingRect(
      `[...document.querySelectorAll('button')].find((b) => (b.title || "").startsWith("Screenshot "))`
    );
    if (shotBtn) {
      await page.click(shotBtn.x + shotBtn.width / 2, shotBtn.y + shotBtn.height / 2, { button: "right" });
      await page.waitFor(
        `[...document.querySelectorAll('span')].some((s) => (s.textContent || "").trim() === "Screenshot resolution")`,
        { timeoutMs: 5000, label: "screenshot panel" }
      );
      await sleep(200);
      await shot(page, audit, "17-viewer-screenshot-panel");
      await auditPage(page, audit, "viewer-screenshot-panel");
      await dismissOverlay(page);
      await sleep(150);
    } else {
      audit.notes.push("screenshot button not found");
    }

    // ERC tab
    const ercPoint = await page.clickByExpression(
      `[...document.querySelectorAll('button')].find((b) => (b.title || "").startsWith("Electrical Rule Check"))`
    ).catch(() => null);
    if (ercPoint) {
      await page.waitFor(`!!document.querySelector('.erc-panel')`, { timeoutMs: 6000, label: "erc panel" });
      await sleep(400);
      await shot(page, audit, "18-viewer-erc");
      await auditPage(page, audit, "viewer-erc");
    } else {
      audit.notes.push("ERC tab button not found");
    }

    // Analog library (I)
    await page.pressKey("i");
    await sleep(500);
    const libReady = await page.evaluate(`document.body.innerText.includes("Analog library")`);
    if (!libReady) {
      await page.clickByExpression(
        `[...document.querySelectorAll('button')].find((b) => (b.title || "").startsWith("Analog library"))`
      ).catch(() => {});
      await sleep(300);
    }
    await shot(page, audit, "19-viewer-analog-lib");
    await auditPage(page, audit, "viewer-analog-lib");

    // 3. RE cell
    if (reCell && reType) {
      await page.navigate(
        `${base}/re?die=${encodeURIComponent(dieId)}&type=${encodeURIComponent(reCell.cellTypeId)}&cell=${encodeURIComponent(reCell.id)}`
      );
      await page.waitFor(
        `(() => {
          const c = document.querySelector("main canvas");
          if (!c) return false;
          const r = c.getBoundingClientRect();
          return r.width > 100 && r.height > 100;
        })()`,
        { timeoutMs: 30000, label: "RE ready" }
      );
      await page.settleFrames(6);
      await sleep(500);
      await shot(page, audit, "20-re-cell");
      await auditPage(page, audit, "re-cell");
    }

    // 4. Merge + preview
    await page.navigate(`${base}/merge?die=${encodeURIComponent(dieId)}`);
    await page.waitFor(
      `(() => {
        const c = document.querySelector("canvas");
        if (!c) return false;
        const r = c.getBoundingClientRect();
        return r.width > 200 && r.height > 200 && document.body.innerText.includes("Multi-layer Preview");
      })()`,
      { timeoutMs: 30000, label: "merge ready" }
    );
    await page.settleFrames(6);
    await sleep(600);
    await shot(page, audit, "21-merge-cells");
    await auditPage(page, audit, "merge-cells");
    await page.clickByExpression(`[...document.querySelectorAll('button')].find((b) => (b.textContent || "").trim() === "Multi-layer Preview")`);
    await page.waitFor(`!!document.querySelector('aside[aria-label="Multi-layer Preview"]')`, {
      timeoutMs: 8000,
      label: "merge preview open"
    });
    await sleep(600);
    await shot(page, audit, "22-merge-multi-preview");
    await auditPage(page, audit, "merge-multi-preview");

    // 5. Analog netlist (schematic) + N2N
    await page.navigate(`${base}/analog-netlist?die=${encodeURIComponent(dieId)}`);
    await page.waitFor(`!!document.querySelector('select[aria-label="Netlist tools"]')`, {
      timeoutMs: 30000,
      label: "netlist ready"
    });
    await page.settleFrames(6);
    await sleep(700);
    await shot(page, audit, "23-analog-netlist");
    await auditPage(page, audit, "analog-netlist");

    await page.navigate(`${base}/analog-netlist?die=${encodeURIComponent(dieId)}&view=n2n`);
    await page.waitFor(
      `!!document.querySelector('[aria-label^="N2N"]') || document.body.innerText.includes("N2N")`,
      { timeoutMs: 30000, label: "n2n ready" }
    );
    await page.settleFrames(6);
    await sleep(600);
    await shot(page, audit, "24-n2n-compare");
    await auditPage(page, audit, "n2n-compare");

    // 6. Code
    await page.navigate(`${base}/code?die=${encodeURIComponent(dieId)}`);
    await page.waitFor(`!!document.querySelector('input[aria-label="search code"]')`, {
      timeoutMs: 30000,
      label: "code ready"
    });
    await page.settleFrames(6);
    await sleep(600);
    await shot(page, audit, "25-code-page");
    await auditPage(page, audit, "code-page");

    // 7. SPICE simulation
    await page.navigate(`${base}/spice-sim?die=${encodeURIComponent(dieId)}`);
    await page.waitFor(
      `document.body.innerText.includes("SPICE") && [...document.querySelectorAll("button")].some((b) => (b.textContent || "").trim() === "Run")`,
      { timeoutMs: 30000, label: "spice ready" }
    );
    await page.settleFrames(4);
    await sleep(500);
    await shot(page, audit, "26-spice-simulation");
    await auditPage(page, audit, "spice-simulation");

    // 8. Pin planner
    await page.navigate(`${base}/ic-package?die=${encodeURIComponent(dieId)}`);
    await page.waitFor(
      `document.body.innerText.includes("Pin planner") || document.body.innerText.includes("Pin list") || document.body.innerText.includes("pins")`,
      { timeoutMs: 30000, label: "pin planner ready" }
    );
    await page.settleFrames(4);
    await sleep(500);
    await shot(page, audit, "27-ic-package-pin-planner");
    await auditPage(page, audit, "ic-package-pin-planner");

    audit.finishedAt = new Date().toISOString();
  } finally {
    await browser.close().catch(() => {});
  }
  return audit;
}

// ── Functional theme checks ──────────────────────────────────────────────
async function setPrefs(page, value) {
  await page.evaluate(
    `localStorage.setItem("mmo-chip-preferences", ${JSON.stringify(JSON.stringify(value))}); sessionStorage.setItem("__theme_seed_func", "1");`
  );
}

async function functionalChecks(base) {
  const audit = { tag, checks: {}, errors: [], pages: {}, screenshots: [] };
  const profile = path.join(outDir, `profile-func-${Date.now()}`);
  let browser = await launchBrowser({ profile, width: 1440, height: 900 });
  let page = new Page(browser, { width: 1440, height: 900 });
  const fail = [];
  const check = (name, ok, detail) => {
    audit.checks[name] = { ok: !!ok, detail };
    log(`functional ${name}: ${ok ? "PASS" : "FAIL"}${detail ? " — " + JSON.stringify(detail) : ""}`);
    if (!ok) fail.push(name);
  };

  const legacySeed = `
    try {
      if (!localStorage.getItem("__audit_seeded")) {
        localStorage.setItem("mmo-chip-preferences", ${JSON.stringify(
          JSON.stringify({ state: { savedViewports: {}, netColor: "#ffffff" }, version: 2 })
        )});
        localStorage.setItem("__audit_seeded", "1");
      }
    } catch (e) {}
  `;

  try {
    await page.init();
    await page.addInitScript(legacySeed);
    await page.addInitScript(PAINT_PROBE);

    // 1. Legacy preferences without siteTheme must default Dark with no light flash.
    await page.navigate(`${base}/`);
    await page.waitFor(`document.querySelectorAll(".thumb-card").length > 0`, {
      timeoutMs: 30000,
      label: "legacy library"
    });
    await page.settleFrames(4);
    const probe = await page.evaluate(`window.__themeProbe && window.__themeProbe[0]`);
    check(
      "legacy_pref_first_paint_dark",
      !!probe && /\bdark\b/.test(probe.cls) && probe.bodyBg === "rgb(21, 20, 15)",
      probe
    );
    const current = await page.evaluate(`({
      cls: document.documentElement.className,
      stored: localStorage.getItem("mmo-chip-preferences"),
      bodyBg: getComputedStyle(document.body).backgroundColor
    })`);
    check("legacy_pref_runtime_dark", /\bdark\b/.test(current.cls), current);

    // Settings dialog lives in the die viewer; open one to exercise it.
    await page.navigate(`${base}/die/${encodeURIComponent(dieId)}`);
    await waitDieReady(page);

    // Open Settings, verify Dark pressed, switch to Light.
    await page.clickByExpression(`[...document.querySelectorAll('button')].find((b) => (b.title || "").startsWith("Project settings"))`);
    await page.waitFor(`!!document.querySelector('[role="dialog"][aria-label="Project Settings"]')`, {
      label: "settings"
    });
    const initialButtons = await page.evaluate(`(() => {
      return [...document.querySelectorAll('[role="dialog"][aria-label="Project Settings"] button')]
        .filter((x) => ["Dark", "Light"].includes((x.textContent || "").trim()))
        .map((x) => ({ label: x.textContent.trim(), pressed: x.getAttribute("aria-pressed") }));
    })()`);
    check(
      "settings_default_dark_pressed",
      initialButtons.find((b) => b.label === "Dark")?.pressed === "true" &&
        initialButtons.find((b) => b.label === "Light")?.pressed === "false",
      initialButtons
    );
    await page.evaluate(`(() => {
      const b = [...document.querySelectorAll('[role="dialog"][aria-label="Project Settings"] button')]
        .find((x) => (x.textContent || "").trim() === "Light");
      if (b) b.click();
    })()`);
    await page.waitFor(`!document.documentElement.classList.contains("dark")`, {
      timeoutMs: 5000,
      label: "light applied"
    });
    await page.settleFrames(3);
    await sleep(150);
    const lightState = await page.evaluate(`(() => {
      const stored = JSON.parse(localStorage.getItem("mmo-chip-preferences") || "{}");
      const btns = [...document.querySelectorAll('[role="dialog"][aria-label="Project Settings"] button')]
        .filter((x) => ["Dark", "Light"].includes((x.textContent || "").trim()))
        .map((x) => ({ label: x.textContent.trim(), pressed: x.getAttribute("aria-pressed") }));
      const cs = getComputedStyle(document.documentElement);
      return {
        cls: document.documentElement.className,
        storedTheme: stored.state && stored.state.siteTheme,
        btns,
        bg: getComputedStyle(document.body).backgroundColor,
        ink: cs.getPropertyValue("--ink").trim()
      };
    })()`);
    check(
      "toggle_to_light_updates_root_and_persists",
      !/\bdark\b/.test(lightState.cls) &&
        lightState.storedTheme === "light" &&
        lightState.btns.find((b) => b.label === "Light")?.pressed === "true",
      lightState
    );
    await page.pressKey("Escape");
    await sleep(120);

    // Persistence: reload; the init seed must not overwrite the persisted theme.
    const loaded = page.waitForEvent("Page.loadEventFired", 30000);
    await page.cdp.send("Page.reload", { ignoreCache: false });
    await loaded;
    await waitDieReady(page);
    await page.settleFrames(4);
    const reloadProbe = await page.evaluate(`window.__themeProbe && window.__themeProbe[0]`);
    const reloadState = await page.evaluate(`(() => {
      const stored = JSON.parse(localStorage.getItem("mmo-chip-preferences") || "{}");
      return {
        cls: document.documentElement.className,
        storedTheme: stored.state && stored.state.siteTheme,
        bodyBg: getComputedStyle(document.body).backgroundColor
      };
    })()`);
    check(
      "light_persists_across_reload_no_dark_flash",
      !!reloadProbe &&
        !/\bdark\b/.test(reloadProbe.cls) &&
        !/\bdark\b/.test(reloadState.cls) &&
        reloadState.storedTheme === "light" &&
        reloadState.bodyBg === "rgb(245, 243, 238)",
      { probe: reloadProbe, after: reloadState }
    );

    // Return to Dark through Settings to leave deterministic state.
    await page.clickByExpression(`[...document.querySelectorAll('button')].find((b) => (b.title || "").startsWith("Project settings"))`);
    await page.waitFor(`!!document.querySelector('[role="dialog"][aria-label="Project Settings"]')`, {
      label: "settings reopen"
    });
    await page.evaluate(`(() => {
      const b = [...document.querySelectorAll('[role="dialog"][aria-label="Project Settings"] button')]
        .find((x) => (x.textContent || "").trim() === "Dark");
      if (b) b.click();
    })()`);
    await page.waitFor(`document.documentElement.classList.contains("dark")`, {
      timeoutMs: 5000,
      label: "dark applied"
    });
    await page.settleFrames(3);
    const darkState = await page.evaluate(`(() => {
      const stored = JSON.parse(localStorage.getItem("mmo-chip-preferences") || "{}");
      return { cls: document.documentElement.className, storedTheme: stored.state && stored.state.siteTheme };
    })()`);
    check(
      "toggle_back_to_dark_persists",
      /\bdark\b/.test(darkState.cls) && darkState.storedTheme === "dark",
      darkState
    );
    await page.pressKey("Escape");
    await sleep(120);

    // 2. Viewer runtime switch: instant theme swap, no reload, no canvas
    // remount, state preserved, chrome tokens + canvas changed, engineering
    // data untouched, no CSS filters.
    await page.navigate(`${base}/die/${encodeURIComponent(dieId)}`);
    await waitDieReady(page);
    const readViewerState = () => page.evaluate(`(() => {
      const zoomIn = document.querySelector('button[title^="Zoom in"]');
      const zoomChip = zoomIn ? zoomIn.nextElementSibling : null;
      const activeTool = document.querySelector('.tool.on');
      const selectedRow = document.querySelector('.trow.sel');
      const undo = document.querySelector('button[title^="Undo"]');
      const redo = document.querySelector('button[title^="Redo"]');
      const canvas = document.querySelector("section canvas");
      return {
        zoomText: zoomChip ? (zoomChip.textContent || "").trim() : null,
        activeTool: activeTool ? (activeTool.title || "") : null,
        selectedRow: selectedRow ? (selectedRow.textContent || "").trim().slice(0, 80) : null,
        undoDisabled: undo ? undo.disabled : null,
        redoDisabled: redo ? redo.disabled : null,
        sameCanvasNode: !!canvas && canvas === window.__viewerCanvasRef,
        marker: window.__themeSwitchMarker || null
      };
    })()`);
    const readRootTokens = () => page.evaluate(`(() => {
      const cs = getComputedStyle(document.documentElement);
      return {
        canvasBackground: cs.getPropertyValue("--canvas-background").trim(),
        gridMinor: cs.getPropertyValue("--grid-minor").trim(),
        selectionOutline: cs.getPropertyValue("--selection-outline").trim(),
        schematicBackground: cs.getPropertyValue("--schematic-background").trim()
      };
    })()`);
    const readCssFilters = () => page.evaluate(`(() => {
      const nodes = [
        document.documentElement,
        document.body,
        ...document.querySelectorAll("section, section canvas, img")
      ];
      return nodes
        .map((el) => ({
          tag: el.tagName.toLowerCase(),
          cls: typeof el.className === "string" ? el.className : "",
          filter: getComputedStyle(el).filter
        }))
        .filter((x) => x.filter && x.filter !== "none");
    })()`);

    const initialState = await readViewerState();
    await page.waitFor(`document.querySelectorAll('.trow').length > 0`, {
      timeoutMs: 15000,
      label: "outline rows"
    });
    // Pick the tool BEFORE selecting the row: switching to a non-select tool
    // clears selection by design (state/dieViewer.ts setActiveTool).
    await page.clickByExpression(
      `[...document.querySelectorAll('.tool')].find((b) => (b.title || '').startsWith('Draw wire'))`
    );
    await page.settleFrames(2);
    await page.clickByExpression(
      `[...document.querySelectorAll('.trow')].find((r) => (r.textContent || '').includes('VCC'))`
    );
    await page.waitFor(`!!document.querySelector('.trow.sel')`, {
      timeoutMs: 5000,
      label: "net row selected"
    });
    await page.clickByExpression(`document.querySelector('button[title^="Zoom in"]')`);
    await sleep(60);
    await page.clickByExpression(`document.querySelector('button[title^="Zoom in"]')`);
    await page.settleFrames(2);
    await page.evaluate(`(() => {
      window.__themeSwitchMarker = "preserved";
      window.__viewerCanvasRef = document.querySelector("section canvas");
    })()`);

    const rect = await page.boundingRect(`document.querySelector("section canvas")`);
    const darkClass = await page.evaluate(`document.documentElement.className`);
    const darkTokens = await readRootTokens();
    const darkFilters = await readCssFilters();
    const preState = await readViewerState();
    const loadsBefore = page.loadEvents;
    const dataBefore = await fetchDataFingerprint(base);
    const darkHash = await clipHash(page, rect, path.join(outDir, "functional-viewer-dark-clip.png"));

    await page.clickByExpression(`[...document.querySelectorAll('button')].find((b) => (b.title || "").startsWith("Project settings"))`);
    await page.waitFor(`!!document.querySelector('[role="dialog"][aria-label="Project Settings"]')`, {
      label: "viewer settings"
    });
    const switchTiming = await page.evaluate(`(async () => {
      const start = performance.now();
      const b = [...document.querySelectorAll('[role="dialog"][aria-label="Project Settings"] button')]
        .find((x) => (x.textContent || "").trim() === "Light");
      if (!b) return { error: "Light button missing" };
      b.click();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const end = performance.now();
      const cs = getComputedStyle(document.documentElement);
      const stored = JSON.parse(localStorage.getItem("mmo-chip-preferences") || "{}");
      return {
        ms: Math.round((end - start) * 100) / 100,
        cls: document.documentElement.className,
        storedTheme: stored.state && stored.state.siteTheme,
        tokens: {
          canvasBackground: cs.getPropertyValue("--canvas-background").trim(),
          gridMinor: cs.getPropertyValue("--grid-minor").trim(),
          selectionOutline: cs.getPropertyValue("--selection-outline").trim(),
          schematicBackground: cs.getPropertyValue("--schematic-background").trim()
        }
      };
    })()`);
    await page.pressKey("Escape");
    await page.settleFrames(4);
    await sleep(300);

    const lightClass = await page.evaluate(`document.documentElement.className`);
    const lightTokens = await readRootTokens();
    const lightFilters = await readCssFilters();
    const postState = await readViewerState();
    const loadsAfter = page.loadEvents;
    const dataAfter = await fetchDataFingerprint(base);
    const lightHash = await clipHash(page, rect, path.join(outDir, "functional-viewer-light-clip.png"));

    audit.viewerSwitch = {
      rect,
      ms: switchTiming.ms,
      darkClass,
      lightClass,
      darkTokens,
      lightTokens,
      darkFilters,
      lightFilters,
      initialState,
      preState,
      postState,
      loadsBefore,
      loadsAfter,
      dataBefore,
      dataAfter
    };

    const tokenChanged = Object.keys(darkTokens).every(
      (k) => darkTokens[k] && lightTokens[k] && darkTokens[k] !== lightTokens[k]
    );
    check(
      "viewer_theme_tokens_change_engineering_canvas_unchanged",
      tokenChanged &&
        !!switchTiming.tokens &&
        switchTiming.tokens.canvasBackground === lightTokens.canvasBackground &&
        // The main die canvas is engineering data (micrograph + fixed project
        // colors + geometry): a theme switch must not repaint/invert it.
        darkHash === lightHash &&
        /\bdark\b/.test(darkClass) &&
        !/\bdark\b/.test(lightClass),
      {
        darkTokens,
        lightTokens,
        darkHash,
        lightHash,
        darkClass,
        lightClass,
        rect
      }
    );
    check(
      "viewer_no_global_css_filters",
      Array.isArray(darkFilters) &&
        darkFilters.length === 0 &&
        Array.isArray(lightFilters) &&
        lightFilters.length === 0,
      { darkFilters, lightFilters }
    );
    const stateFields = ["zoomText", "activeTool", "selectedRow", "undoDisabled", "redoDisabled"];
    const statePreserved = stateFields.every((k) => preState[k] === postState[k]);
    const setupLanded =
      !!preState.zoomText &&
      preState.zoomText !== initialState.zoomText &&
      !!preState.activeTool &&
      /^Draw wire/.test(preState.activeTool) &&
      preState.activeTool !== initialState.activeTool &&
      !!preState.selectedRow &&
      /VCC/.test(preState.selectedRow);
    check(
      "viewer_runtime_switch_state_preserved",
      setupLanded &&
        statePreserved &&
        preState.sameCanvasNode === true &&
        postState.sameCanvasNode === true &&
        preState.marker === "preserved" &&
        postState.marker === "preserved" &&
        loadsAfter === loadsBefore,
      { initialState, preState, postState, loadsBefore, loadsAfter }
    );
    check(
      "viewer_theme_switch_instant_no_reload",
      typeof switchTiming.ms === "number" &&
        switchTiming.ms >= 0 &&
        switchTiming.ms < 1000 &&
        switchTiming.storedTheme === "light" &&
        !/\bdark\b/.test(switchTiming.cls || "") &&
        loadsAfter === loadsBefore,
      { ms: switchTiming.ms, cls: switchTiming.cls, storedTheme: switchTiming.storedTheme, loadsBefore, loadsAfter }
    );
    const dataAllOk =
      Object.values(dataBefore).every((e) => e.status === 200) &&
      Object.values(dataAfter).every((e) => e.status === 200) &&
      /^image\//.test(dataBefore.image.contentType || "") &&
      /^image\//.test(dataBefore.tile.contentType || "");
    check(
      "viewer_engineering_data_unchanged",
      dataAllOk &&
        JSON.stringify(dataBefore) === JSON.stringify(dataAfter) &&
        dataBefore.image.sha256 === dataAfter.image.sha256 &&
        dataBefore.tile.sha256 === dataAfter.tile.sha256 &&
        dataBefore.annotations.sha256 === dataAfter.annotations.sha256,
      { dataAllOk, dataBefore, dataAfter }
    );
    await auditPage(page, audit, "functional-viewer-light");

    // 3. Real browser restart on the same profile: persisted Light must be
    // applied before first paint (no Dark flash), with the same stored prefs.
    await browser.close().catch(() => {});
    browser = await launchBrowser({ profile, width: 1440, height: 900 });
    page = new Page(browser, { width: 1440, height: 900 });
    await page.init();
    await page.addInitScript(legacySeed);
    await page.addInitScript(PAINT_PROBE);
    await page.navigate(`${base}/`);
    await waitLibrary(page);
    await page.settleFrames(4);
    const restartProbe = await page.evaluate(`window.__themeProbe && window.__themeProbe[0]`);
    const restartState = await page.evaluate(`(() => {
      const stored = JSON.parse(localStorage.getItem("mmo-chip-preferences") || "{}");
      return {
        cls: document.documentElement.className,
        storedTheme: stored.state && stored.state.siteTheme,
        bodyBg: getComputedStyle(document.body).backgroundColor
      };
    })()`);
    check(
      "theme_persists_across_browser_restart_no_dark_flash",
      !!restartProbe &&
        !/\bdark\b/.test(restartProbe.cls) &&
        restartProbe.bodyBg === "rgb(245, 243, 238)" &&
        !/\bdark\b/.test(restartState.cls) &&
        restartState.storedTheme === "light" &&
        restartState.bodyBg === "rgb(245, 243, 238)",
      { probe: restartProbe, after: restartState }
    );
  } catch (error) {
    fail.push("functional_exception");
    audit.errors.push(String((error && error.stack) || error));
    log("functional flow error:", String((error && error.stack) || error));
  }

  audit.failed = fail;
  audit.ok = fail.length === 0;
  await browser.close().catch(() => {});
  return audit;
}

// ── Run ──────────────────────────────────────────────────────────────────
const backend = await startBackend();
log(`backend on ${backend.base}; dist=${distDir}`);
let exitCode = 0;
try {
  const audit = {
    tag,
    dist: distDir.replace(ROOT + path.sep, "").replace(/\\/g, "/"),
    seededTheme,
    startedAt: new Date().toISOString(),
    screenshots: [],
    pages: {},
    canvasHashes: {},
    notes: []
  };
  try {
    await capturePass(backend.base, audit);
  } catch (error) {
    log("capture failed:", error && error.stack || error);
    audit.error = String(error && error.stack || error);
    exitCode = 1;
  }
  if (functionalTheme) {
    try {
      audit.functional = await functionalChecks(backend.base);
      if (!audit.functional.ok) exitCode = 1;
    } catch (error) {
      log("functional harness failed:", error && error.stack || error);
      audit.functional = { ok: false, error: String(error && error.stack || error) };
      exitCode = 1;
    }
  }
  audit.backendStderrTail = backend.stderr();
  fs.writeFileSync(path.join(outDir, "audit.json"), JSON.stringify(audit, null, 2));
  log(`wrote ${path.join(outDir, "audit.json")} (exit ${exitCode})`);
  if (audit.pages) {
    for (const [name, p] of Object.entries(audit.pages)) {
      const c = p.contrast;
      console.log(
        `${name.padEnd(28)} class=${(p.htmlClass || "").padEnd(6)} text=${String(c.checked).padStart(4)} fails=${String(c.failures).padStart(3)} min=${c.minRatio}`
      );
      for (const f of c.failuresList.slice(0, 6)) {
        console.log(`   FAIL ${f.ratio} <${f.min} ${f.sel} "${f.text}" ${f.fg} on ${f.bg}`);
      }
    }
  }
} finally {
  await backend.stop();
  if (tempServeDir) fs.rmSync(tempServeDir, { recursive: true, force: true });
  if (tempDataLink) {
    try {
      fs.rmdirSync(tempDataLink);
    } catch {
      // junction removal is best-effort; never touch the target tree
    }
  }
}
process.exit(exitCode);
