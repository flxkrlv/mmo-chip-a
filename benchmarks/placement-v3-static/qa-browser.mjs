/**
 * Gate B browser QA for the static placement-v3 gallery.
 *
 * Runs Chromium from Playwright against a MOVED copy of the unpacked gallery
 * via file://, with all network blocked and JavaScript disabled, and also
 * against a loopback HTTP server. Verifies:
 *  - every HTML page opens with zero failed/external requests, images load,
 *    no <script>/canvas/raster resources, relative links/anchors work.
 *  - every SVG (655+) has a non-empty viewBox, finite geometry, real vector
 *    content, and its rendered getBBox (including every <text> label) stays
 *    inside the viewBox (no out-of-bounds / clipped text).
 *  - readability at 100%, 200%, 400% zoom and 1366x768 / 1920x1080:
 *    white background, dark readable text, horizontal scrolling inside
 *    figure boxes, no clipped schematic, and screenshots of LM2937,
 *    AMSchem Bandgap 14, LDO, p17 and p19.
 *
 * Output: qa-output/browser-qa.json + qa-output/screenshots/*.png
 * Usage: node benchmarks/placement-v3-static/qa-browser.mjs [--fast]
 */
import { createServer } from "node:http";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(here, "dist");
const qaDir = path.join(here, "qa-output");
const shotDir = path.join(qaDir, "screenshots");
const fast = process.argv.includes("--fast");

if (!existsSync(path.join(distDir, "index.html"))) {
  console.error(`Gallery not generated: ${path.join(distDir, "index.html")} missing. Run benchmark:v3:generate (or :demo) first.`);
  process.exit(2);
}
let chromium;
try {
  ({ chromium } = await import("@playwright/test"));
} catch {
  console.error("@playwright/test is missing from node_modules. Install it locally (e.g. `npm install --no-save --package-lock=false @playwright/test@1.66.1`) and retry; browser QA cannot run without it.");
  process.exit(2);
}

const failures = [];
const warnings = [];
const log = (msg) => console.log(`[qa] ${msg}`);
const fail = (msg) => {
  failures.push(msg);
  console.log(`[qa] FAIL: ${msg}`);
};

mkdirSync(shotDir, { recursive: true });
// Move a fresh copy: prefer the ZIP-unpacked copy if present, else dist.
const sourceForMove = existsSync(path.join(qaDir, "unpacked", "index.html")) ? path.join(qaDir, "unpacked") : distDir;
const movedParent = mkdtempSync(path.join(os.tmpdir(), "mmo-chip-v3-static-moved-"));
const movedDir = path.join(movedParent, "gallery");
cpSync(sourceForMove, movedDir, { recursive: true });
log(`moved gallery copy: ${movedDir} (from ${sourceForMove})`);

const fileUrl = (relPath) => {
  const [rel, hash] = relPath.split("#");
  const url = pathToFileURL(path.join(movedDir, rel)).href;
  return hash ? `${url}#${hash}` : url;
};

// Local loopback server over the moved copy (no external network).
const server = createServer((req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    let rel = decodeURIComponent(url.pathname).replace(/^\/+/, "");
    if (rel === "") rel = "index.html";
    const target = path.resolve(movedDir, rel);
    if (!target.startsWith(path.resolve(movedDir) + path.sep) || !existsSync(target)) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
      return;
    }
    const ext = path.extname(target).toLowerCase();
    const types = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json", ".sp": "text/plain", ".cir": "text/plain", ".scs": "text/plain" };
    res.writeHead(200, { "content-type": types[ext] ?? "application/octet-stream" });
    res.end(readFileSync(target));
  } catch {
    res.writeHead(500);
    res.end("error");
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const loopbackBase = `http://127.0.0.1:${port}/`;
log(`loopback server: ${loopbackBase}`);

let browser;
const report = {
  startedAt: new Date().toISOString(),
  movedGallery: movedDir,
  loopbackPort: port,
  modes: {},
  pages: { total: 0, loaded: 0 },
  svgs: { total: 0, checked: 0, minViewBoxMargin: null, minFontSize: null },
  zoomChecks: [],
  screenshots: [],
  failures,
  warnings,
};

function walk(dir, out = [], base = dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out, base);
    else if (entry.isFile()) out.push(path.relative(base, full).replace(/\\/g, "/"));
  }
  return out;
}
const allFiles = walk(movedDir);
const htmlRel = allFiles.filter((f) => f.endsWith(".html")).sort();
const svgRel = allFiles.filter((f) => f.endsWith(".svg")).sort();

function attachGuards(page, track, { allowLoopback = false } = {}) {
  page.on("pageerror", (error) => track.errors.push(`pageerror: ${error.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") track.errors.push(`console: ${msg.text()}`);
  });
  page.on("requestfailed", (req) => {
    const url = req.url();
    if (!url.startsWith("file:") && !url.startsWith("data:") && !url.startsWith("blob:")) {
      track.failedRequests.push(`${req.method()} ${url} (${req.failure()?.errorText ?? "failed"})`);
    }
  });
  page.on("request", (req) => {
    const url = req.url();
    if (url.startsWith("file:") || url.startsWith("data:") || url.startsWith("blob:")) return;
    if (allowLoopback && url.startsWith(loopbackBase)) return;
    track.externalRequests.push(`${req.method()} ${url}`);
  });
}

async function blockExternal(context, allowLoopback) {
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith("file:") || url.startsWith("data:") || url.startsWith("blob:")) return route.continue();
    if (allowLoopback && url.startsWith(loopbackBase)) return route.continue();
    return route.abort("blockedbyclient");
  });
}

try {
  browser = await chromium.launch({ headless: true });
  log(`chromium ${browser.version()}`);

  // -------------------------------------------------------------------------
  // 1) All HTML pages via file://, JS disabled, network blocked
  // -------------------------------------------------------------------------
  const jsOffCtx = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1366, height: 768 } });
  await blockExternal(jsOffCtx, false);
  const trackOff = { errors: [], failedRequests: [], externalRequests: [] };
  const offPage = await jsOffCtx.newPage();
  attachGuards(offPage, trackOff, { allowLoopback: false });

  // JS must really be disabled on this context.
  await offPage.goto(fileUrl("index.html"), { waitUntil: "load" });
  const vanishedTitle = await offPage.title();
  if (!vanishedTitle) fail("index.html (file://, JS off): empty title");

  const indexChecks = await offPage.evaluate(() => {
    const imgs = [...document.querySelectorAll("img")];
    const sections = [...document.querySelectorAll('section[id^="demo-"]')];
    const bodyStyle = getComputedStyle(document.body);
    const hasSweep = !!document.querySelector("#sweep") || /sweep-soft-20/.test(document.documentElement.innerHTML);
    return {
      title: document.title,
      sections: sections.length,
      imgs: imgs.length,
      brokenImgs: imgs.filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.getAttribute("src")),
      wrongImgSize: imgs.filter((i) => i.naturalWidth !== Number(i.getAttribute("width")) || i.naturalHeight !== Number(i.getAttribute("height"))).slice(0, 5).map((i) => `${i.getAttribute("src")}: ${i.naturalWidth}x${i.naturalHeight} vs ${i.getAttribute("width")}x${i.getAttribute("height")}`),
      scriptTags: document.querySelectorAll("script").length,
      canvas: document.querySelectorAll("canvas").length,
      bg: bodyStyle.backgroundColor,
      color: bodyStyle.color,
      fontSize: bodyStyle.fontSize,
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
      hasSweep,
    };
  });
  log(`index (file://, JS off): ${indexChecks.sections} demo sections, ${indexChecks.imgs} images, bg=${indexChecks.bg}`);
  if (indexChecks.sections !== 21) fail(`index.html: expected 21 demo sections, got ${indexChecks.sections}`);
  if (indexChecks.scriptTags !== 0) fail(`index.html: ${indexChecks.scriptTags} script tag(s) present`);
  if (indexChecks.canvas !== 0) fail(`index.html: canvas element present`);
  if (indexChecks.brokenImgs.length) fail(`index.html: broken images: ${indexChecks.brokenImgs.slice(0, 5).join(", ")}`);
  if (indexChecks.wrongImgSize.length) fail(`index.html: img intrinsic size differs from explicit size: ${indexChecks.wrongImgSize.join("; ")}`);
  if (indexChecks.hasSweep) fail("index.html: p12 sweep content leaked into the start DOM");
  if (indexChecks.bg !== "rgb(255, 255, 255)") fail(`index.html: background is not white (${indexChecks.bg})`);
  if (indexChecks.scrollW > indexChecks.clientW + 2) fail(`index.html: horizontal page overflow at 1366x768 (${indexChecks.scrollW} > ${indexChecks.clientW})`);

  // Check all pages load via file://, no JS, and all images inside are complete.
  for (const rel of htmlRel) {
    report.pages.total++;
    const beforeErr = trackOff.errors.length;
    const beforeReq = trackOff.failedRequests.length;
    try {
      await offPage.goto(fileUrl(rel), { waitUntil: "load", timeout: 30000 });
      const res = await offPage.evaluate(() => {
        const imgs = [...document.querySelectorAll("img")];
        return {
          title: document.title,
          scripts: document.querySelectorAll("script").length,
          canvas: document.querySelectorAll("canvas").length,
          broken: imgs.filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.getAttribute("src")).slice(0, 3),
          sizeMismatch: imgs.filter((i) => i.naturalWidth !== Number(i.getAttribute("width")) || i.naturalHeight !== Number(i.getAttribute("height"))).slice(0, 2).map((i) => i.getAttribute("src")),
        };
      });
      if (!res.title) fail(`${rel}: empty title`);
      if (res.scripts) fail(`${rel}: contains script tag(s)`);
      if (res.canvas) fail(`${rel}: contains canvas`);
      if (res.broken.length) fail(`${rel}: broken image ${res.broken.join(", ")}`);
      if (res.sizeMismatch.length) fail(`${rel}: image intrinsic size mismatch ${res.sizeMismatch.join(", ")}`);
      report.pages.loaded++;
    } catch (error) {
      fail(`${rel}: failed to open via file:// (${error instanceof Error ? error.message.split("\n")[0] : String(error)})`);
    }
    if (trackOff.errors.length > beforeErr) {
      fail(`${rel}: page errors: ${trackOff.errors.slice(beforeErr).join(" | ")}`);
      trackOff.errors.length = beforeErr;
    }
    if (trackOff.failedRequests.length > beforeReq) {
      fail(`${rel}: failed requests: ${trackOff.failedRequests.slice(beforeReq).join(" | ")}`);
      trackOff.failedRequests.length = beforeReq;
    }
  }
  if (trackOff.externalRequests.length) {
    fail(`file:// pages attempted external requests: ${trackOff.externalRequests.slice(0, 5).join(" | ")}`);
  }
  log(`all HTML pages loaded via file:// with JS off: ${report.pages.loaded}/${report.pages.total}`);

  // Spot-check key anchors and direct links via browser navigation.
  const anchorChecks = [
    ["index.html#demo-lm2937-hierarchy", "demo-lm2937-hierarchy"],
    ["index.html#review-links", "review-links"],
    ["pages/p19-dual-domain-ota-pair.html#main", "main"],
    ["details/p19-dual-domain-ota-pair.html#row-limit", "row-limit"],
    ["details/p12-par-14-d8.html#sweep", "sweep"],
    ["details/lm2937-hierarchy.html#op", "op"],
    ["pages/amschem-bandgap-14.html#as-in-demo", "as-in-demo"],
    ["wide/p17-fully-diff-ota-cmfb.html", null],
  ];
  for (const [rel, id] of anchorChecks) {
    await offPage.goto(fileUrl(rel), { waitUntil: "load" });
    if (id) {
      const exists = await offPage.evaluate((anchorId) => !!document.getElementById(anchorId), id);
      if (!exists) fail(`anchor missing in browser: ${rel} (#${id})`);
    }
  }
  log(`anchor spot checks: ${anchorChecks.length} passed`);

  // Screenshots + zoom/readability checks on the 5 manual pages.
  const manualPages = [
    ["lm2937", "pages/lm2937-hierarchy.html"],
    ["amschem-bandgap-14", "pages/amschem-bandgap-14.html"],
    ["ldo", "pages/ldo.html"],
    ["p17", "pages/p17-fully-diff-ota-cmfb.html"],
    ["p19", "pages/p19-dual-domain-ota-pair.html"],
    ["p19-details", "details/p19-dual-domain-ota-pair.html"],
  ];
  for (const [name, rel] of manualPages) {
    for (const viewport of [{ width: 1366, height: 768 }, { width: 1920, height: 1080 }]) {
      await offPage.setViewportSize(viewport);
      await offPage.goto(fileUrl(rel), { waitUntil: "load" });
      for (const zoom of [100, 200, 400]) {
        // CSS zoom simulates browser page zoom in a deterministic way; check that
        // the document remains scrollable and figures are not clipped/hidden.
        await offPage.evaluate((z) => {
          document.documentElement.style.zoom = z === 100 ? "" : `${z}%`;
          window.scrollTo(0, 0);
        }, zoom);
        const check = await offPage.evaluate(() => {
          const imgs = [...document.querySelectorAll("img")];
          const clipped = [];
          for (const img of imgs) {
            const rect = img.getBoundingClientRect();
            if (img.naturalWidth === 0 || rect.width === 0 || rect.height === 0) {
              clipped.push(`zero-size/broken ${img.getAttribute("src")}`);
              continue;
            }
            // Find the nearest scrollable/visible ancestor; a figure may be wider than
            // the viewport only if an ancestor scrolls (overflow-x auto/scroll).
            let el = img.parentElement;
            let inScroller = false;
            while (el && el !== document.body) {
              const cs = getComputedStyle(el);
              if (/(auto|scroll)/.test(cs.overflowX) || /(auto|scroll)/.test(cs.overflow)) {
                inScroller = true;
                if (el.scrollWidth < img.clientWidth - 1 && el.clientWidth < img.clientWidth - 1) {
                  clipped.push(`scroller narrower than image for ${img.getAttribute("src")}`);
                }
                break;
              }
              el = el.parentElement;
            }
            if (!inScroller && document.documentElement.scrollWidth + 2 < Math.round(rect.right)) {
              clipped.push(`image outside page right edge ${img.getAttribute("src")}`);
            }
          }
          const bodyCs = getComputedStyle(document.body);
          const visibleText = document.body.innerText.slice(0, 80);
          return {
            imgs: imgs.length,
            clipped,
            bg: bodyCs.backgroundColor,
            color: bodyCs.color,
            fontSize: bodyCs.fontSize,
            zoom: document.documentElement.style.zoom || "100%",
            scrollW: document.documentElement.scrollWidth,
            clientW: document.documentElement.clientWidth,
            bodyH: document.body.scrollHeight,
            visibleText,
          };
        });
        if (check.imgs === 0) fail(`${name} ${viewport.width}x${viewport.height} ${zoom}%: no images on page`);
        if (check.clipped.length) fail(`${name} ${viewport.width}x${viewport.height} ${zoom}%: clipped/scroll issue: ${check.clipped.slice(0, 2).join("; ")}`);
        if (check.bg !== "rgb(255, 255, 255)") fail(`${name} ${zoom}%: body background is not white (${check.bg})`);
        if (!/rgb\((?:0|1?\d|2[0-5]?\d), /.test(check.color)) fail(`${name}: unexpected text color ${check.color}`);
        report.zoomChecks.push({ page: name, viewport: `${viewport.width}x${viewport.height}`, zoom, ok: check.clipped.length === 0, imgs: check.imgs, scrollW: check.scrollW, clientW: check.clientW });
        if (viewport.width === 1366 || zoom === 100) {
          if (!fast || zoom === 100) {
            const shot = path.join(shotDir, `${name}-${viewport.width}x${viewport.height}-${zoom}.png`);
            await offPage.screenshot({ path: shot, fullPage: false });
            report.screenshots.push(shot);
          }
        }
      }
    }
  }
  await offPage.setViewportSize({ width: 1366, height: 768 });
  // reset zoom for subsequent checks on the same page
  await offPage.goto(fileUrl("index.html"), { waitUntil: "load" });
  report.modes.fileJsOff = {
    pages: report.pages,
    errors: trackOff.errors.slice(0, 10),
    failedRequests: trackOff.failedRequests.slice(0, 10),
    externalRequests: trackOff.externalRequests.slice(0, 10),
  };
  log(`zoom/readability checks: ${report.zoomChecks.length} combinations, screenshots ${report.screenshots.length}`);
  await jsOffCtx.close();

  // -------------------------------------------------------------------------
  // 2) SVG rendered bounding-box check (all SVGs) with JavaScript on, offline
  // -------------------------------------------------------------------------
  const svgCtx = await browser.newContext({ javaScriptEnabled: true, viewport: { width: 1920, height: 1080 } });
  await blockExternal(svgCtx, false);
  const svgPage = await svgCtx.newPage();
  const trackSvg = { errors: [], failedRequests: [], externalRequests: [] };
  attachGuards(svgPage, trackSvg, { allowLoopback: false });
  await svgPage.setContent('<!doctype html><html><body style="margin:0;background:#fff"></body></html>');
  const svgItems = svgRel.map((rel) => ({ rel, text: readFileSync(path.join(movedDir, rel), "utf8") }));
  let minMargin = Infinity;
  let minFont = Infinity;
  const batchSize = 20;
  const svgProblems = [];
  for (let i = 0; i < svgItems.length; i += batchSize) {
    const batch = svgItems.slice(i, i + batchSize);
    const results = await svgPage.evaluate((items) => {
      const out = [];
      for (const item of items) {
        const doc = new DOMParser().parseFromString(item.text, "image/svg+xml");
        const root = doc.documentElement;
        if (doc.querySelector("parsererror")) {
          out.push({ rel: item.rel, error: "XML parse error" });
          continue;
        }
        const vb = (root.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
        if (vb.length !== 4 || vb.some((v) => !Number.isFinite(v)) || vb[2] <= 0 || vb[3] <= 0) {
          out.push({ rel: item.rel, error: `bad viewBox ${root.getAttribute("viewBox")}` });
          continue;
        }
        const svg = document.importNode(root, true);
        svg.style.position = "absolute";
        svg.style.left = "0px";
        svg.style.top = "0px";
        svg.style.visibility = "hidden";
        document.body.appendChild(svg);
        try {
          const bbox = svg.getBBox();
          let margin = Math.min(bbox.x - vb[0], bbox.y - vb[1], vb[0] + vb[2] - (bbox.x + bbox.width), vb[1] + vb[3] - (bbox.y + bbox.height));
          const problems = [];
          if (!(bbox.width > 0 && bbox.height > 0)) problems.push("empty rendered bbox");
          if (margin < -0.75) problems.push(`geometry out of viewBox by ${(-margin).toFixed(2)}px (bbox ${bbox.x.toFixed(1)},${bbox.y.toFixed(1)} ${bbox.width.toFixed(1)}x${bbox.height.toFixed(1)} vs viewBox ${vb.join(" ")})`);
          let localMinFont = null;
          const texts = [...svg.querySelectorAll("text")];
          for (const t of texts) {
            const tb = t.getBBox();
            if (!(tb.width > 0 || tb.height > 0)) continue;
            const tx = t.getAttribute("x") !== null ? Number(t.getAttribute("x")) : null;
            const ty = t.getAttribute("y") !== null ? Number(t.getAttribute("y")) : null;
            // getBBox is in the text element's local coordinates; transform to root via CTM.
            const ctm = t.getCTM();
            const svgCtm = svg.getCTM();
            let x0 = tb.x, y0 = tb.y, x1 = tb.x + tb.width, y1 = tb.y + tb.height;
            if (ctm && svgCtm) {
              const inv = svgCtm.inverse().multiply(ctm);
              const pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ({ x: inv.a * x + inv.c * y + inv.e, y: inv.b * x + inv.d * y + inv.f }));
              x0 = Math.min(...pts.map((p) => p.x)); x1 = Math.max(...pts.map((p) => p.x));
              y0 = Math.min(...pts.map((p) => p.y)); y1 = Math.max(...pts.map((p) => p.y));
            }
            const tm = Math.min(x0 - vb[0], y0 - vb[1], vb[0] + vb[2] - x1, vb[1] + vb[3] - y1);
            if (tm < -1.0) problems.push(`text "${(t.textContent || "").trim().slice(0, 20)}" outside viewBox by ${(-tm).toFixed(2)}px`);
            if (tm < margin) margin = tm;
            const fs = parseFloat(t.getAttribute("font-size") || getComputedStyle(t).fontSize || "0");
            if (Number.isFinite(fs) && fs > 0 && (localMinFont === null || fs < localMinFont)) localMinFont = fs;
            if (tx !== null && ty !== null && (!Number.isFinite(tx) || !Number.isFinite(ty))) problems.push("non-finite text x/y");
          }
          out.push({ rel: item.rel, margin, minFont: localMinFont, problems });
        } finally {
          svg.remove();
        }
      }
      return out;
    }, batch);
    for (const r of results) {
      report.svgs.checked++;
      if (r.error) {
        fail(`SVG ${r.rel}: ${r.error}`);
        if (svgProblems.length < 20) svgProblems.push(`${r.rel}: ${r.error}`);
        continue;
      }
      if (Number.isFinite(r.margin) && r.margin < minMargin) minMargin = r.margin;
      if (r.minFont !== null && r.minFont !== undefined && r.minFont < minFont) minFont = r.minFont;
      if (r.problems.length) {
        for (const p of r.problems) fail(`SVG ${r.rel}: ${p}`);
        if (svgProblems.length < 20) svgProblems.push(`${r.rel}: ${r.problems.join("; ")}`);
      }
    }
  }
  report.svgs.total = svgItems.length;
  report.svgs.minViewBoxMargin = Number.isFinite(minMargin) ? Number(minMargin.toFixed(2)) : null;
  report.svgs.minFontSize = Number.isFinite(minFont) ? minFont : null;
  if (report.svgs.checked !== report.svgs.total) fail(`SVG browser check: checked ${report.svgs.checked} of ${report.svgs.total}`);
  if (trackSvg.errors.length || trackSvg.failedRequests.length || trackSvg.externalRequests.length) {
    fail(`SVG DOM check produced errors/requests: ${[...trackSvg.errors, ...trackSvg.failedRequests, ...trackSvg.externalRequests].slice(0, 3).join(" | ")}`);
  }
  log(`SVGs rendered/measured: ${report.svgs.checked}/${report.svgs.total}, min viewBox margin ${report.svgs.minViewBoxMargin}px, min font ${report.svgs.minFontSize}px`);
  report.modes.svgDom = { checked: report.svgs.checked, total: report.svgs.total, minViewBoxMargin: report.svgs.minViewBoxMargin, minFontSize: report.svgs.minFontSize };
  await svgCtx.close();

  // -------------------------------------------------------------------------
  // 3) Loopback HTTP check (offline, JS off), server stopped at end
  // -------------------------------------------------------------------------
  const loopCtx = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1366, height: 768 } });
  await blockExternal(loopCtx, true);
  const loopPage = await loopCtx.newPage();
  const trackLoop = { errors: [], failedRequests: [], externalRequests: [] };
  attachGuards(loopPage, trackLoop, { allowLoopback: true });
  const loopPaths = [
    "index.html",
    "pages/lm2937-hierarchy.html",
    "pages/p19-dual-domain-ota-pair.html",
    "details/p12-par-14-d8.html",
    "wide/p17-fully-diff-ota-cmfb.html",
    "svg/lm2937-hierarchy/v3-analog.svg",
    "svg/p19-dual-domain-ota-pair/v3-analog.svg",
  ];
  for (const rel of loopPaths) {
    const resp = await loopPage.goto(loopbackBase + rel, { waitUntil: "load" });
    if (!resp || resp.status() !== 200) fail(`loopback ${rel}: status ${resp?.status()}`);
    if (rel.endsWith(".html")) {
      const title = await loopPage.title();
      if (!title) fail(`loopback ${rel}: empty title`);
      const broken = await loopPage.evaluate(() => [...document.querySelectorAll("img")].filter((i) => !i.complete || i.naturalWidth === 0).length);
      if (broken) fail(`loopback ${rel}: ${broken} broken image(s)`);
    } else {
      const okSvg = await loopPage.evaluate(() => document.documentElement.tagName.toLowerCase() === "svg" && document.documentElement.viewBox.baseVal.width > 0);
      if (!okSvg) fail(`loopback ${rel}: SVG did not render`);
    }
  }
  if (trackLoop.externalRequests.length) fail(`loopback pages attempted external requests: ${trackLoop.externalRequests.slice(0, 5).join(" | ")}`);
  if (trackLoop.failedRequests.length) fail(`loopback failed requests: ${trackLoop.failedRequests.slice(0, 5).join(" | ")}`);
  if (trackLoop.errors.length) fail(`loopback page errors: ${trackLoop.errors.slice(0, 5).join(" | ")}`);
  report.modes.loopback = { port, paths: loopPaths.length, externalRequests: trackLoop.externalRequests.length, failedRequests: trackLoop.failedRequests.length };
  log(`loopback checks: ${loopPaths.length} paths on port ${port}`);
  await loopCtx.close();
} catch (error) {
  fail(`QA runner crashed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
} finally {
  if (browser) await browser.close().catch(() => {});
  await new Promise((resolve) => server.close(resolve));
}
// Keep moved copy path in report but do not delete it automatically (manual inspection);
// the OS temp directory can be cleaned by the user. Remove only if QA succeeded?
report.finishedAt = new Date().toISOString();
report.ok = failures.length === 0;
writeFileSync(path.join(qaDir, "browser-qa.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
console.log(`[qa] ${report.ok ? "OK" : "FAILED"}: ${failures.length} failure(s), ${warnings.length} warning(s)`);
console.log(`[qa] report: ${path.join(qaDir, "browser-qa.json")}`);
if (!report.ok) process.exit(1);
