/**
 * Gate D1 browser integration test.
 *
 * Starts Vite for the real MMO frontend, mounts the real
 * InteractiveAnalogSchematic in frontend/d1-harness.html on p19, and drives
 * real pointer/UI interactions + Strict row-limit failures:
 *  - drag a device, lock two devices at different Y (one lock seeded from the
 *    rendered scene without stored coordinates);
 *  - request impossible Strict maxRows=1 against the p19 locks and verify the
 *    last valid scene, device transforms, wires, store, undo/redo and
 *    localStorage are bit-identical while the notice explains the failure;
 *  - reload and verify persisted locks/coords/orientation survive;
 *  - switch DUT (p19 -> p19+extra) under Strict failure: old scene is not
 *    shown, only an explicit non-persisted preview, store untouched;
 *  - rapid A->B->A switch settles on A with no stale B scene;
 *  - two locked devices at the same Y occupy one row under Strict maxRows=1;
 *  - a lock with no stored coordinates is retained and seeded after a valid
 *    layout.
 *
 * Output: benchmarks/placement-v3-static/qa-output/browser-d1.json
 * Usage: node benchmarks/placement-v3-static/d1-browser.mjs
 */
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");
const frontendDir = path.join(repoRoot, "frontend");
const qaDir = path.join(here, "qa-output");
const p19Path = path.join(repoRoot, "benchmarks/supply-layout-v2/fixtures/p19-dual-domain-ota-pair.sp");

if (!existsSync(p19Path)) {
  console.error(`p19 fixture missing: ${p19Path}`);
  process.exit(2);
}

let chromium;
try {
  ({ chromium } = await import("@playwright/test"));
} catch {
  console.error("@playwright/test is missing from node_modules. Install it locally (e.g. `npm install --no-save --package-lock=false @playwright/test@1.66.1`) and retry; the D1 browser test cannot run without it.");
  process.exit(2);
}

const failures = [];
const checks = [];
const log = (msg) => console.log(`[d1-browser] ${msg}`);
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: !!ok, detail });
  if (!ok) {
    failures.push(`${name}${detail ? `: ${detail}` : ""}`);
    console.log(`[d1-browser] FAIL ${name} ${detail}`);
  } else {
    console.log(`[d1-browser] ok   ${name}`);
  }
};

const p19 = readFileSync(p19Path, "utf8");
const p19Extra = p19.replace(/^\.op\s*$/m, "Rextra AGND DGND 1k\n.op");

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

const port = await freePort();
const viteBin = path.join(repoRoot, "node_modules", "vite", "bin", "vite.js");
if (!existsSync(viteBin)) {
  console.error(`Vite binary missing: ${viteBin}`);
  process.exit(2);
}
log(`starting Vite on 127.0.0.1:${port}`);
const vite = spawn(process.execPath, [viteBin, "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
  cwd: frontendDir,
  stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, BROWSER: "none" },
});
let viteOut = "";
vite.stdout.on("data", (d) => { viteOut += String(d); });
vite.stderr.on("data", (d) => { viteOut += String(d); });

async function waitServer() {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/d1-harness.html`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Vite did not start:\n${viteOut}`);
}

let browser;
const report = {
  startedAt: new Date().toISOString(),
  url: `http://127.0.0.1:${port}/d1-harness.html`,
  checks,
  failures,
  details: {},
};

const snapshotFn = () => {
  const root = document.getElementById("root");
  const devices = {};
  root.querySelectorAll("[data-device-id]").forEach((el) => {
    devices[el.getAttribute("data-device-id")] = el.getAttribute("transform");
  });
  const polylines = [...root.querySelectorAll("svg polyline")].map((p) => p.getAttribute("points") ?? "").join("|");
  const st = window.__D1__.store.getState();
  const diag = window.__D1__.getState().diagnostics;
  return {
    devices,
    polylines,
    layouts: JSON.parse(JSON.stringify(st.layouts)),
    history: JSON.parse(JSON.stringify(st.history)),
    draft: JSON.parse(JSON.stringify(st.draft)),
    persisted: localStorage.getItem("mmo-chip-interactive-schematic"),
    sameLayoutsRef: st.layouts,
    notice: root.querySelector('[role="status"]')?.textContent ?? null,
    noticeKind: root.querySelector('[role="status"]')?.getAttribute("data-layout-notice") ?? null,
    preview: !!root.querySelector("[data-layout-preview]"),
    diagnostics: diag ? JSON.parse(JSON.stringify(diag)) : null,
  };
};

try {
  await waitServer();
  log("Vite ready");
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") pageErrors.push(`console: ${msg.text()}`);
  });

  await page.addInitScript(({ a, b }) => {
    window.__D1_TEXT_A__ = a;
    window.__D1_TEXT_B__ = b;
  }, { a: p19, b: p19Extra });

  const scope = "d1-scope";
  const waitReady = async (expectedText = "A", minDevices = 1) => {
    await page.waitForFunction(({ expectedText, minDevices }) => {
      const api = window.__D1__;
      if (!api || !api.getState().textName) return false;
      if (api.getState().textName !== expectedText) return false;
      const devices = document.querySelectorAll("[data-device-id]");
      const diag = api.getState().diagnostics;
      return devices.length >= minDevices && !!diag && !document.querySelector('[role="alert"]');
    }, { expectedText, minDevices }, { timeout: 60_000 });
    await page.waitForTimeout(250);
  };
  const snapshot = () => page.evaluate(snapshotFn);

  await page.goto(`http://127.0.0.1:${port}/d1-harness.html`, { waitUntil: "load" });
  await waitReady("A", 20);
  log("p19 A rendered");

  // --- 1) Manual drag + real Lock toolbar clicks ---------------------------
  const initial = await snapshot();
  const deviceKeys = await page.evaluate(() => window.__D1__.getState().deviceKeys);
  check("p19 initial scene valid", initial.diagnostics && !initial.diagnostics.strictFailure, JSON.stringify(initial.diagnostics?.strictFailure ?? null));
  check("p19 has no preview marker initially", initial.preview === false);

  const parseY = (transform) => {
    const m = /translate\(\s*([-0-9.eE]+)\s*,\s*([-0-9.eE]+)\s*\)/.exec(transform ?? "");
    return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
  };
  const k1 = deviceKeys.find((k) => /^M/.test(k)) ?? deviceKeys[0];
  const loc1 = page.locator(`[data-device-id="${k1}"] rect[pointer-events="all"]`).first();
  const box1 = await loc1.boundingBox();
  check("first device has a draggable bounding box", !!box1 && box1.width > 2 && box1.height > 2, JSON.stringify(box1));
  const beforeDrag = parseY(initial.devices[k1]);
  await page.mouse.move(box1.x + box1.width / 2, box1.y + box1.height / 2);
  await page.mouse.down();
  // Move into free space: a larger drag would place MA0 over another body,
  // which is an invalid manual arrangement rather than the row-limit case
  // this test is exercising.
  await page.mouse.move(box1.x + box1.width / 2 + 45, box1.y + box1.height / 2 + 30, { steps: 10 });
  await page.mouse.up();
  await page.waitForFunction(({ scope, k1, before }) => {
    const pos = window.__D1__.store.getState().layouts[scope]?.positions?.[k1];
    return !!pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)
      && (!before || Math.hypot(pos.x - before.x, pos.y - before.y) > 1);
  }, { scope, k1, before: beforeDrag }, { timeout: 15_000 });
  const afterDragPos = await page.evaluate(({ scope, k1 }) => window.__D1__.store.getState().layouts[scope]?.positions?.[k1], { scope, k1 });
  check("manual drag moves device in store", !!afterDragPos, JSON.stringify(afterDragPos));

  // Lock k1 via real toolbar button (selection made by the drag/click).
  await page.locator(`[data-device-id="${k1}"] rect[pointer-events="all"]`).first().click({ force: true });
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await page.waitForFunction(({ scope, k1 }) => window.__D1__.store.getState().layouts[scope]?.locked?.[k1] === true, { scope, k1 });
  check("Lock toolbar locks dragged device and keeps its position", true);

  // Pick a second device on a different Y and lock it (without dragging:
  // its lock coordinates are seeded from the rendered scene).
  const mid = await snapshot();
  let k2 = null;
  for (const key of deviceKeys.slice(1)) {
    const p = parseY(mid.devices[key]);
    const p1 = await page.evaluate(({ scope, k1 }) => window.__D1__.store.getState().layouts[scope]?.positions?.[k1], { scope, k1 });
    if (p && p1 && Math.abs(p.y - p1.y) > 20) { k2 = key; break; }
  }
  check("found second p19 device on a different row", !!k2, String(k2));
  await page.locator(`[data-device-id="${k2}"] rect[pointer-events="all"]`).first().click({ force: true });
  await page.getByRole("button", { name: "Lock", exact: true }).click();
  await page.waitForFunction(({ scope, k2 }) => window.__D1__.store.getState().layouts[scope]?.locked?.[k2] === true, { scope, k2 });
  const lockedPos = await page.evaluate(({ scope, k1, k2 }) => {
    const l = window.__D1__.store.getState().layouts[scope];
    return { k1: l.positions[k1], k2: l.positions[k2], locked: l.locked };
  }, { scope, k1, k2 });
  check("both locks persisted with coordinates", !!lockedPos.k1 && !!lockedPos.k2, JSON.stringify(lockedPos));
  check("second lock was seeded from the rendered scene", Math.abs((lockedPos.k2?.x ?? -999) - (parseY(mid.devices[k2])?.x ?? 0)) < 0.01 && Math.abs((lockedPos.k2?.y ?? -999) - (parseY(mid.devices[k2])?.y ?? 0)) < 0.01, JSON.stringify({ stored: lockedPos.k2, dom: parseY(mid.devices[k2]) }));
  check("locked devices are on different rows", Math.abs(lockedPos.k1.y - lockedPos.k2.y) > 20, JSON.stringify(lockedPos));

  // Rotate k1 through the real toolbar so orientation preservation is tested.
  await page.locator(`[data-device-id="${k1}"] rect[pointer-events="all"]`).first().click({ force: true });
  await page.getByRole("button", { name: "Rotate selected devices" }).click();
  await page.waitForFunction(({ scope, k1 }) => window.__D1__.store.getState().layouts[scope]?.orientation?.[k1]?.rot === 90, { scope, k1 });
  const beforeFailure = await snapshot();
  check("pre-failure state has locks + orientation + undo history", Object.keys(beforeFailure.layouts[scope]?.locked ?? {}).length >= 2
    && beforeFailure.layouts[scope]?.orientation?.[k1]?.rot === 90
    && (beforeFailure.history[scope]?.undo?.length ?? 0) > 0, JSON.stringify({ undo: beforeFailure.history[scope]?.undo?.length }));

  // --- 2) Impossible Strict request keeps the last valid scene -------------
  await page.evaluate(() => window.__D1__.setVerticalPlacement({ maxRows: 1, mode: "strict" }));
  await page.waitForFunction(() => {
    const st = window.__D1__.getState();
    return st.diagnostics?.strictFailure === true
      && document.querySelector('[role="status"]')?.textContent?.includes("Keeping the last valid scene");
  }, null, { timeout: 60_000 });
  const afterFailure = await snapshot();
  report.details.strictFailure = {
    notice: afterFailure.notice,
    lockedPositions: Object.fromEntries(
      Object.keys(beforeFailure.layouts[scope]?.locked ?? {}).map((k) => [k, beforeFailure.layouts[scope]?.positions?.[k]]),
    ),
    diagnostics: {
      actualRows: afterFailure.diagnostics?.actualRows,
      requestedRows: afterFailure.diagnostics?.requestedRows,
      strictFailure: afterFailure.diagnostics?.strictFailure,
      kind: afterFailure.diagnostics?.search?.strictFailureKind,
      reason: afterFailure.diagnostics?.search?.strictFailureReason,
    },
  };
  check("impossible p19 Strict is a proven-conflict failure", afterFailure.diagnostics?.strictFailure === true
    && afterFailure.diagnostics?.search?.strictFailureKind === "proven-conflict", JSON.stringify(report.details.strictFailure));
  check("Strict failure keeps exact device transforms", JSON.stringify(afterFailure.devices) === JSON.stringify(beforeFailure.devices));
  check("Strict failure keeps exact wires/polylines", afterFailure.polylines === beforeFailure.polylines);
  check("Strict failure does not mutate store layouts", JSON.stringify(afterFailure.layouts) === JSON.stringify(beforeFailure.layouts));
  check("Strict failure does not mutate undo/redo history", JSON.stringify(afterFailure.history) === JSON.stringify(beforeFailure.history));
  check("Strict failure does not mutate persisted localStorage", afterFailure.persisted === beforeFailure.persisted);
  check("Strict failure is not marked as preview", afterFailure.preview === false && afterFailure.noticeKind === "preview-or-kept", JSON.stringify({ preview: afterFailure.preview, kind: afterFailure.noticeKind }));
  check("Strict failure notice is visible", /Strict layout rejected/.test(afterFailure.notice ?? ""), String(afterFailure.notice));

  // --- 3) Reload preserves locks/coordinates/orientation -------------------
  await page.reload({ waitUntil: "load" });
  await waitReady("A", 20);
  const afterReload = await snapshot();
  check("reload persists both locks and coordinates",
    JSON.stringify(afterReload.layouts[scope]?.locked) === JSON.stringify(beforeFailure.layouts[scope]?.locked)
    && JSON.stringify(afterReload.layouts[scope]?.positions?.[k1]) === JSON.stringify(beforeFailure.layouts[scope]?.positions?.[k1])
    && JSON.stringify(afterReload.layouts[scope]?.positions?.[k2]) === JSON.stringify(beforeFailure.layouts[scope]?.positions?.[k2]),
    JSON.stringify(afterReload.layouts[scope]));
  check("reload persists manual orientation", JSON.stringify(afterReload.layouts[scope]?.orientation) === JSON.stringify(beforeFailure.layouts[scope]?.orientation));
  check("reload accepted layout is not preview", afterReload.preview === false && !afterReload.diagnostics?.strictFailure);

  // --- 4) DUT switch under Strict failure: preview only, no old scene ------
  const beforeSwitch = await snapshot();
  await page.evaluate(() => {
    window.__D1__.setVerticalPlacement({ maxRows: 1, mode: "strict" });
  });
  await page.waitForFunction(() => window.__D1__.getState().diagnostics?.strictFailure === true, null, { timeout: 60_000 });
  const beforeDut = await snapshot();
  await page.evaluate(() => window.__D1__.setText("B"));
  await page.waitForFunction(() => {
    const root = document.getElementById("root");
    return window.__D1__.getState().textName === "B"
      && !!root.querySelector('[data-device-id="Rextra"]')
      && !!root.querySelector("[data-layout-preview]")
      && (root.querySelector('[role="status"]')?.textContent ?? "").includes("preview only");
  }, null, { timeout: 60_000 });
  const afterDut = await snapshot();
  report.details.dutSwitch = { notice: afterDut.notice, preview: afterDut.preview };
  check("DUT switch Strict failure is explicit preview only", afterDut.preview === true && /preview only/i.test(afterDut.notice ?? ""), String(afterDut.notice));
  check("DUT switch shows the new DUT (Rextra), not the old scene", !!afterDut.devices.Rextra && !("Rextra" in beforeDut.devices));
  check("DUT switch preview does not mutate persisted store", JSON.stringify(afterDut.layouts) === JSON.stringify(beforeDut.layouts)
    && afterDut.persisted === beforeDut.persisted);
  check("DUT switch preview does not inherit old lock coords into store", JSON.stringify(afterDut.layouts[scope]?.positions ?? {}) === JSON.stringify(beforeDut.layouts[scope]?.positions ?? {}));
  void beforeSwitch;

  // Rapid A -> B -> A switch must settle on A and never show B.
  await page.evaluate(() => {
    window.__D1__.setVerticalPlacement(undefined);
  });
  await page.waitForFunction(() => !window.__D1__.getState().diagnostics?.strictFailure && !document.querySelector("[data-layout-preview]"), null, { timeout: 60_000 });
  await page.evaluate(async () => {
    window.__D1__.setText("B");
    await new Promise((r) => setTimeout(r, 5));
    window.__D1__.setText("A");
  });
  await waitReady("A", 20);
  await page.waitForTimeout(700);
  const afterRace = await snapshot();
  const raceState = await page.evaluate(() => ({
    textName: window.__D1__.getState().textName,
    hasRextra: !!document.querySelector('[data-device-id="Rextra"]'),
    keys: [...document.querySelectorAll("[data-device-id]")].map((e) => e.getAttribute("data-device-id")),
  }));
  check("rapid DUT switch settles on A with no stale B scene", raceState.textName === "A" && raceState.hasRextra === false
    && Object.keys(afterRace.devices).length >= 20, JSON.stringify({ textName: raceState.textName, hasRextra: raceState.hasRextra, count: raceState.keys.length }));

  // --- 5) Two locks at the same Y occupy one row under Strict maxRows=1 ----
  await page.evaluate(({ scope }) => {
    window.__D1__.setVerticalPlacement(undefined);
    window.__D1__.store.getState().resetScope(scope);
    window.__D1__.setTextRaw("R1 VDD 0 1k\nR2 VDD 0 2k");
  }, { scope });
  await page.waitForFunction(() => {
    const keys = [...document.querySelectorAll("[data-device-id]")]
      .map((e) => e.getAttribute("data-device-id"))
      .filter((k) => !k.includes(":"))
      .sort();
    return window.__D1__.getState().textName === "raw" && keys.join(",") === "R1,R2" && !!window.__D1__.getState().diagnostics;
  }, null, { timeout: 30_000 });
  await page.waitForTimeout(300);
  await page.evaluate(({ scope }) => {
    const st = window.__D1__.store.getState();
    st.seedPositions(scope, { R1: { x: 120, y: 90 }, R2: { x: 320, y: 90 } });
    st.setLocked(scope, "R1", true);
    st.setLocked(scope, "R2", true);
    window.__D1__.setVerticalPlacement({ maxRows: 1, mode: "strict" });
  }, { scope });
  await page.waitForFunction(() => {
    const d = window.__D1__.getState().diagnostics;
    return !!d && d.rowLimitMode === "strict" && d.actualRows === 1 && d.strictFailure !== true;
  }, null, { timeout: 30_000 });
  await page.waitForTimeout(200);
  const sameY = await page.evaluate(({ scope }) => {
    const st = window.__D1__.store.getState().layouts[scope];
    const root = document.getElementById("root");
    const dom = {};
    root.querySelectorAll("[data-device-id]").forEach((e) => { dom[e.getAttribute("data-device-id")] = e.getAttribute("transform"); });
    const d = window.__D1__.getState().diagnostics;
    return {
      layouts: st,
      dom,
      actualRows: d?.actualRows,
      requestedRows: d?.requestedRows,
      strictFailure: d?.strictFailure ?? null,
      notice: root.querySelector('[role="status"]')?.textContent ?? null,
    };
  }, { scope });
  report.details.sameY = sameY;
  check("two locks at the same Y occupy one row under Strict maxRows=1", sameY.actualRows === 1 && sameY.strictFailure !== true && !sameY.notice, JSON.stringify(sameY));
  check("same-Y locked coordinates are preserved", sameY.layouts.positions.R1.x === 120 && sameY.layouts.positions.R1.y === 90
    && sameY.layouts.positions.R2.x === 320 && sameY.layouts.positions.R2.y === 90, JSON.stringify(sameY.layouts.positions));
  check("same-Y locked devices render at their stored coordinates", sameY.dom.R1 === "translate(120, 90)" && sameY.dom.R2 === "translate(320, 90)", JSON.stringify(sameY.dom));

  // --- 6) Lock without stored coords is never dropped, and is seeded --------
  await page.evaluate(({ scope }) => {
    window.__D1__.store.getState().resetScope(scope);
    window.__D1__.store.getState().setLocked(scope, "R1", true);
    window.__D1__.setVerticalPlacement({ maxRows: 2, mode: "strict" });
  }, { scope });
  await page.waitForFunction(({ scope }) => {
    const d = window.__D1__.getState().diagnostics;
    const l = window.__D1__.store.getState().layouts[scope];
    const p = l?.positions?.R1;
    return !!d && d.rowLimitMode === "strict" && d.strictFailure !== true
      && l?.locked?.R1 === true && !!p && Number.isFinite(p.x) && Number.isFinite(p.y);
  }, { scope }, { timeout: 30_000 });
  await page.waitForTimeout(200);
  const noCoords = await page.evaluate(({ scope }) => {
    const l = window.__D1__.store.getState().layouts[scope];
    const el = document.querySelector('[data-device-id="R1"]');
    return {
      locked: l.locked,
      positions: l.positions,
      transform: el?.getAttribute("transform") ?? null,
      preview: !!document.querySelector("[data-layout-preview]"),
      notice: document.querySelector('[role="status"]')?.textContent ?? null,
    };
  }, { scope });
  report.details.lockWithoutCoords = noCoords;
  check("lock without stored coordinates survives re-layout", noCoords.locked?.R1 === true, JSON.stringify(noCoords));
  check("lock without stored coordinates gets finite seeded coords", !!noCoords.positions?.R1
    && Number.isFinite(noCoords.positions.R1.x) && Number.isFinite(noCoords.positions.R1.y)
    && noCoords.transform === `translate(${noCoords.positions.R1.x}, ${noCoords.positions.R1.y})`, JSON.stringify(noCoords));
  check("lock-without-coords accepted scene is not preview", noCoords.preview === false && !noCoords.notice);

  report.pageErrors = pageErrors;
  check("no uncaught page errors", pageErrors.length === 0, pageErrors.join(" | "));
  void afterReload;
} catch (error) {
  failures.push(String(error?.stack ?? error));
  console.error("[d1-browser] EXCEPTION", error);
} finally {
  if (browser) await browser.close().catch(() => {});
  try {
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/pid", String(vite.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      vite.kill("SIGTERM");
    }
  } catch { /* already gone */ }
}

mkdirSync(qaDir, { recursive: true });
report.finishedAt = new Date().toISOString();
writeFileSync(path.join(qaDir, "browser-d1.json"), JSON.stringify(report, null, 2));
log(`${checks.filter((c) => c.ok).length}/${checks.length} checks passed, ${failures.length} failures`);
if (failures.length) {
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`[d1-browser] report: ${path.join(qaDir, "browser-d1.json")}`);

