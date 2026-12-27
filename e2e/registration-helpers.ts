/**
 * Gate 7 Playwright helpers for the Workspace → Align scenarios.
 *
 * Everything here is read-only against the app (apart from normal pointer and
 * keyboard input) and works in native source-image pixel coordinates. Canvas
 * digests are sampled directly from the rendered backing stores so comparison
 * and split-pane output can be asserted without screenshots alone.
 */
import { expect, type Locator, type Page } from "@playwright/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

export const REPO_ROOT = process.cwd();
export const FIXTURES_DIR = path.join(REPO_ROOT, "dist", "registration-fixtures");
export const SCREENSHOT_DIR = path.join(
  REPO_ROOT,
  "docs",
  "reports",
  "screenshots",
  "advanced-image-registration"
);
export const METRICS_PATH = path.join(SCREENSHOT_DIR, "metrics.json");

export const DIE_ID = "registration-e2e";
export const API_BASE = "http://127.0.0.1:3001";

export interface FixturePoint {
  id: string;
  role: "fit" | "check" | "disabled";
  ref: { x: number; y: number };
  move: { x: number; y: number };
}

export interface FixtureFile {
  format: string;
  version: number;
  coordinateSpace: string;
  scenario?: string;
  width: number;
  height: number;
  description?: string;
  points: FixturePoint[];
}

let cachedFixture: FixtureFile | null = null;

export async function readFixture(): Promise<FixtureFile> {
  if (!cachedFixture) {
    const text = await fs.readFile(path.join(FIXTURES_DIR, "affine-landmarks.json"), "utf8");
    cachedFixture = JSON.parse(text) as FixtureFile;
  }
  return cachedFixture;
}

export async function readFixtureCsv(): Promise<string> {
  return fs.readFile(path.join(FIXTURES_DIR, "affine-landmarks.csv"), "utf8");
}

export async function readFixtureJsonText(): Promise<string> {
  return fs.readFile(path.join(FIXTURES_DIR, "affine-landmarks.json"), "utf8");
}

/** Aggregated evidence written next to the screenshots after the run. */
export const registrationMetrics: {
  generatedAt: string;
  environment: Record<string, unknown>;
  tests: Record<string, unknown>;
} = {
  generatedAt: new Date().toISOString(),
  environment: {
    node: process.version,
    platform: process.platform,
    playwrightViewport: "1600x1000 @ dpr 2",
    dataRoot: path.join(os.tmpdir(), "mmo-chip-registration-e2e-data")
  },
  tests: {}
};

export async function writeMetrics(): Promise<void> {
  registrationMetrics.generatedAt = new Date().toISOString();
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
  await fs.writeFile(METRICS_PATH, JSON.stringify(registrationMetrics, null, 2) + "\n", "utf8");
}

export async function ensureScreenshotDir(): Promise<void> {
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
}

export async function shot(page: Page, name: string): Promise<void> {
  await ensureScreenshotDir();
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, name), scale: "css" });
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ───────────────────────── Canvas digests ─────────────────────────

export interface CanvasDigest {
  hash: number;
  colors: number;
  w: number;
  h: number;
}

/**
 * FNV-1a over the canvas backing store (every 13th byte) plus a coarse count of
 * distinct sampled RGBA colours. Cheap enough to poll, sensitive enough that a
 * one-marker selection ring or residual dot changes the hash.
 */
export async function canvasDigest(canvas: Locator): Promise<CanvasDigest> {
  return canvas.evaluate((el) => {
    const c = el as HTMLCanvasElement;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx || c.width <= 0 || c.height <= 0) {
      return { hash: 0, colors: 0, w: c.width, h: c.height };
    }
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    let hash = 2166136261;
    for (let i = 0; i < data.length; i += 13) {
      hash ^= data[i];
      hash = Math.imul(hash, 16777619);
    }
    const colors = new Set<number>();
    const stride = 4 * 499;
    for (let i = 0; i + 3 < data.length; i += stride) {
      colors.add(
        ((data[i] << 24) | (data[i + 1] << 16) | (data[i + 2] << 8) | data[i + 3]) >>> 0
      );
    }
    return { hash: hash >>> 0, colors: colors.size, w: c.width, h: c.height };
  });
}

export interface StableOptions {
  timeout?: number;
  interval?: number;
  confirmations?: number;
  initialWaitMs?: number;
}

export async function waitStableDigest(
  canvas: Locator,
  options: StableOptions = {}
): Promise<CanvasDigest> {
  const timeout = options.timeout ?? 30000;
  const interval = options.interval ?? 80;
  const confirmations = options.confirmations ?? 3;
  if (options.initialWaitMs) {
    await canvas.page().waitForTimeout(options.initialWaitMs);
  }
  const start = Date.now();
  let previous = await canvasDigest(canvas);
  let stable = 0;
  while (Date.now() - start < timeout) {
    await canvas.page().waitForTimeout(interval);
    const next = await canvasDigest(canvas);
    if (
      next.hash === previous.hash &&
      next.w === previous.w &&
      next.h === previous.h
    ) {
      stable += 1;
      if (stable >= confirmations) return next;
    } else {
      stable = 0;
    }
    previous = next;
  }
  throw new Error(
    `Canvas digest did not stabilize within ${timeout} ms (last hash ${previous.hash}, colors ${previous.colors}, ${previous.w}x${previous.h})`
  );
}

export async function sampleDigests(
  canvas: Locator,
  count: number,
  intervalMs: number
): Promise<CanvasDigest[]> {
  const samples: CanvasDigest[] = [];
  for (let i = 0; i < count; i++) {
    samples.push(await canvasDigest(canvas));
    if (i < count - 1 && intervalMs > 0) {
      await canvas.page().waitForTimeout(intervalMs);
    }
  }
  return samples;
}

export function distinctHashes(samples: CanvasDigest[]): number[] {
  const set = new Set<number>();
  for (const sample of samples) set.add(sample.hash);
  return [...set];
}

export function countTransitions(samples: CanvasDigest[]): number {
  let transitions = 0;
  for (let i = 1; i < samples.length; i++) {
    if (samples[i].hash !== samples[i - 1].hash) transitions += 1;
  }
  return transitions;
}

export function expectDigestEqual(
  actual: CanvasDigest,
  expected: CanvasDigest,
  message: string
): void {
  expect(actual.w, `${message} (width)`).toBe(expected.w);
  expect(actual.h, `${message} (height)`).toBe(expected.h);
  expect(actual.hash, message).toBe(expected.hash);
}

export function expectDigestDifferent(
  actual: CanvasDigest,
  other: CanvasDigest,
  message: string
): void {
  expect(actual.hash, message).not.toBe(other.hash);
}

// ───────────────────────── Workspace structure ─────────────────────────

export function libraryAside(page: Page): Locator {
  return page.locator("aside.workspace-library-aside");
}

export function sidebar(page: Page): Locator {
  return page.locator("aside.registration-sidebar");
}

/** Center workbench `<section>` (the sibling immediately before the sidebar). */
export function workbenchSection(page: Page): Locator {
  return sidebar(page).locator("xpath=preceding-sibling::section[1]");
}

export function workbenchToolbar(page: Page): Locator {
  return workbenchSection(page).locator("xpath=./div[1]");
}

export function toolbarChips(page: Page): Locator {
  return workbenchToolbar(page).locator("span.chip");
}

export function toolbarZoomLabel(page: Page): Locator {
  return workbenchToolbar(page)
    .locator("span.m")
    .filter({ hasText: /^\d+%$/ })
    .last();
}

export function toolbarCursorLabel(page: Page): Locator {
  return workbenchToolbar(page).locator("span.m").last();
}

export function pointsTable(page: Page): Locator {
  return sidebar(page).locator("table").first();
}

export function pointRows(page: Page): Locator {
  return pointsTable(page).locator("tbody tr");
}

export function pointRowByNumber(page: Page, pairNo: number): Locator {
  return sidebar(page)
    .locator(`select[aria-label="Role ${pairNo}"]`)
    .locator("xpath=ancestor::tr[1]");
}

export interface PointRowValues {
  role: string;
  refX: string;
  refY: string;
  moveX: string;
  moveY: string;
}

export async function readPointRow(page: Page, pairNo: number): Promise<PointRowValues> {
  const bar = sidebar(page);
  const read = async (label: string) => {
    const input = bar.locator(`input[aria-label="${label} ${pairNo}"]`);
    await expect(input).toHaveCount(1);
    return input.inputValue();
  };
  return {
    role: await bar.locator(`select[aria-label="Role ${pairNo}"]`).inputValue(),
    refX: await read("ref x"),
    refY: await read("ref y"),
    moveX: await read("move x"),
    moveY: await read("move y")
  };
}

/** Fill a NumberField and commit with Enter (which also blurs it). */
export async function fillNumber(input: Locator, value: number | string): Promise<void> {
  await input.click();
  await input.fill(String(value));
  await input.press("Enter");
  await input.page().waitForTimeout(50);
}

export async function toolbarChipTexts(page: Page): Promise<string[]> {
  return toolbarChips(page).allInnerTexts().then((texts) => texts.map((text) => text.trim()));
}

export function numberInput(scope: Locator, label: string): Locator {
  return scope.locator(`input[aria-label="${label}"]`);
}

export function buttonExact(scope: Locator, text: string): Locator {
  const pattern = new RegExp(`^\\s*${escapeRegex(text)}\\s*$`);
  return scope.locator("button").filter({ hasText: pattern });
}

export function buttonContaining(scope: Locator, text: string): Locator {
  return scope.locator("button").filter({ hasText: text });
}

export function sectionToggle(page: Page, title: string): Locator {
  return sidebar(page)
    .locator("button[aria-expanded]")
    .filter({ hasText: title })
    .first();
}

export async function ensureSectionOpen(page: Page, title: string): Promise<Locator> {
  const toggle = sectionToggle(page, title);
  await expect(toggle).toBeVisible();
  const expanded = await toggle.getAttribute("aria-expanded");
  if (expanded !== "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  return toggle;
}

export async function ensureSectionClosed(page: Page, title: string): Promise<Locator> {
  const toggle = sectionToggle(page, title);
  if ((await toggle.getAttribute("aria-expanded")) === "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  return toggle;
}

export function checkboxByLabel(scope: Locator, label: string): Locator {
  const pattern = new RegExp(`^\\s*${escapeRegex(label)}\\s*$`);
  return scope
    .locator("label")
    .filter({ hasText: pattern })
    .locator('input[type="checkbox"]');
}

export async function setCheckbox(
  scope: Locator,
  label: string,
  checked: boolean
): Promise<void> {
  const box = checkboxByLabel(scope, label);
  await expect(box).toHaveCount(1);
  if ((await box.isChecked()) !== checked) {
    await box.setChecked(checked);
  }
  if (checked) await expect(box).toBeChecked();
  else await expect(box).not.toBeChecked();
}

// ───────────────────────── Toasts / alerts ─────────────────────────

export async function expectToast(
  page: Page,
  message: string,
  timeout = 30000
): Promise<Locator> {
  const toast = page
    .locator(".toast-container .toast")
    .filter({ hasText: message })
    .last();
  await expect(toast).toBeVisible({ timeout });
  await expect(toast.locator(".toast-msg")).toHaveText(message);
  return toast;
}

export async function dismissToasts(page: Page): Promise<void> {
  const closeButtons = page.locator(".toast-container .toast .toast-close");
  const count = await closeButtons.count();
  for (let i = 0; i < count; i++) {
    await closeButtons.nth(0).click({ force: true }).catch(() => undefined);
    await page.waitForTimeout(25);
  }
  await expect(page.locator(".toast-container .toast")).toHaveCount(0);
}

// ───────────────────────── Inputs ─────────────────────────

/** Set a React-controlled range input via the native value setter. */
export async function setRange(locator: Locator, value: number | string): Promise<void> {
  await locator.evaluate((el, next) => {
    const input = el as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!;
    setter.call(input, String(next));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, value);
}

export async function importPointsContent(
  page: Page,
  name: string,
  mimeType: string,
  content: string | Buffer
): Promise<void> {
  const input = sidebar(page).locator('input[type="file"]');
  await expect(input).toHaveCount(1);
  await input.setInputFiles({
    name,
    mimeType,
    buffer: typeof content === "string" ? Buffer.from(content, "utf8") : content
  });
}

export async function downloadPoints(
  page: Page,
  format: "CSV" | "JSON"
): Promise<{ text: string; suggestedFilename: string }> {
  const button = sidebar(page).locator(`button[title="${format}"]`);
  await expect(button).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    button.click()
  ]);
  const file = await download.path();
  if (!file) throw new Error(`No download path for ${format} export`);
  const text = await fs.readFile(file, "utf8");
  return { text, suggestedFilename: download.suggestedFilename() };
}

// ───────────────────────── App readiness ─────────────────────────

export async function gotoWorkspace(page: Page): Promise<void> {
  await page.goto("/workspace?die=registration-e2e");
  await expect(
    libraryAside(page).locator('div[title="Affine Reference"]').first()
  ).toBeVisible({ timeout: 60000 });
}

export async function addAsset(page: Page, name: string): Promise<void> {
  const aside = libraryAside(page);
  const title = aside.locator(`div[title="${name}"]`).first();
  await expect(title).toBeVisible({ timeout: 30000 });
  const row = title.locator("xpath=../..");
  const button = row.locator("button");
  await expect(button).toBeEnabled({ timeout: 30000 });
  await button.click();
  await expect
    .poll(async () => aside.locator(`div[title="${name}"]`).count(), {
      timeout: 15000
    })
    .toBeGreaterThanOrEqual(2);
}

export function assertNoHorizontalOverflow(page: Page): Promise<void> {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const body = document.body;
    const docOverflow = doc.scrollWidth - doc.clientWidth;
    const bodyOverflow = body.scrollWidth - doc.clientWidth;
    if (docOverflow > 1 || bodyOverflow > 1) {
      throw new Error(
        `Horizontal overflow: documentElement.scrollWidth=${doc.scrollWidth} clientWidth=${doc.clientWidth}, body.scrollWidth=${body.scrollWidth}`
      );
    }
  });
}

export async function expectInsideViewport(
  locator: Locator,
  page: Page,
  label: string,
  tolerance = 1
): Promise<void> {
  const box = await locator.boundingBox();
  expect(box, `${label} bounding box`).not.toBeNull();
  const viewport = page.viewportSize();
  expect(viewport, "viewport size").not.toBeNull();
  const vw = viewport!.width;
  const vh = viewport!.height;
  if (!box) return;
  expect(box.x, `${label} left`).toBeGreaterThanOrEqual(-tolerance);
  expect(box.y, `${label} top`).toBeGreaterThanOrEqual(-tolerance);
  expect(box.x + box.width, `${label} right`).toBeLessThanOrEqual(vw + tolerance);
  expect(box.y + box.height, `${label} bottom`).toBeLessThanOrEqual(vh + tolerance);
  expect(box.width, `${label} width`).toBeGreaterThan(0);
  expect(box.height, `${label} height`).toBeGreaterThan(0);
}

// ───────────────────────── Geometry ─────────────────────────

export interface PaneFit {
  rect: { x: number; y: number; width: number; height: number };
  sizeW: number;
  sizeH: number;
  scale: number;
  offX: number;
  offY: number;
}

/**
 * Mirrors the workbench fit: viewport sizes are `floor(rect)` and fit uses
 * up to 24 CSS px padding per side on the 320x240 native image.
 */
export async function paneFit(
  canvas: Locator,
  contentWidth: number,
  contentHeight: number
): Promise<PaneFit> {
  const rect = await canvas.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  const sizeW = Math.max(1, Math.floor(rect.width));
  const sizeH = Math.max(1, Math.floor(rect.height));
  const availW = Math.max(1, sizeW - Math.min(24, sizeW / 3) * 2);
  const availH = Math.max(1, sizeH - Math.min(24, sizeH / 3) * 2);
  const scale = Math.max(
    0.0001,
    Math.min(availW / contentWidth, availH / contentHeight)
  );
  return {
    rect,
    sizeW,
    sizeH,
    scale,
    offX: (sizeW - contentWidth * scale) / 2,
    offY: (sizeH - contentHeight * scale) / 2
  };
}

export function fitToPage(
  fit: PaneFit,
  nativeX: number,
  nativeY: number
): { x: number; y: number } {
  return {
    x: fit.rect.x + fit.offX + nativeX * fit.scale,
    y: fit.rect.y + fit.offY + nativeY * fit.scale
  };
}

export async function nativePointOnCanvas(
  canvas: Locator,
  contentWidth: number,
  contentHeight: number,
  nativeX: number,
  nativeY: number
): Promise<{ page: { x: number; y: number }; fit: PaneFit }> {
  const fit = await paneFit(canvas, contentWidth, contentHeight);
  return { page: fitToPage(fit, nativeX, nativeY), fit };
}

export async function parkMouse(page: Page): Promise<void> {
  await page.mouse.move(2, 2);
  await page.waitForTimeout(40);
}

export async function dragMouse(
  page: Page,
  from: { x: number; y: number },
  dx: number,
  dy: number
): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.waitForTimeout(30);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 8 });
  await page.waitForTimeout(30);
  await page.mouse.up();
  await page.waitForTimeout(40);
}

export async function spaceDrag(
  page: Page,
  canvas: Locator,
  fromCss: { x: number; y: number },
  dx: number,
  dy: number
): Promise<void> {
  await canvas.focus();
  await page.keyboard.down("Space");
  await page.waitForTimeout(90);
  const box = await canvas.boundingBox();
  if (!box) throw new Error("spaceDrag: canvas has no bounding box");
  const x = box.x + fromCss.x;
  const y = box.y + fromCss.y;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await page.waitForTimeout(30);
  await page.mouse.up();
  await page.keyboard.up("Space");
  await page.waitForTimeout(40);
}

// ───────────────────────── Readiness waiters ─────────────────────────

const OVERLAY_LOADING = "Rendering deformed preview...";
const OVERLAY_ERROR_PREFIX = "Preview failed";

export async function waitSplitReady(
  page: Page,
  refName: string,
  moveName: string
): Promise<void> {
  const ref = page.getByTestId("registration-ref-canvas");
  const move = page.getByTestId("registration-move-canvas");
  await expect(ref).toBeVisible({ timeout: 30000 });
  await expect(move).toBeVisible({ timeout: 30000 });
  const waitPane = async (canvas: Locator, name: string) => {
    const pattern = new RegExp(`^${escapeRegex(name)}\\|\\d+%$`);
    await expect
      .poll(
        async () => {
          const chips = await canvas
            .locator("xpath=..")
            .locator("span.chip")
            .allTextContents();
          if (chips.length < 2) return "";
          return `${chips[0]}|${chips[1]}`;
        },
        { timeout: 60000 }
      )
      .toMatch(pattern);
    await expect
      .poll(
        async () => {
          const digest = await canvasDigest(canvas);
          return digest.colors > 2;
        },
        { timeout: 60000 }
      )
      .toBe(true);
    await waitStableDigest(canvas, { timeout: 30000, confirmations: 3, interval: 100 });
  };
  await waitPane(ref, refName);
  await waitPane(move, moveName);
}

export async function waitCompareReady(
  page: Page,
  options: { settleMs?: number; timeout?: number } = {}
): Promise<CanvasDigest> {
  const settleMs = options.settleMs ?? 90;
  const timeout = options.timeout ?? 45000;
  const canvas = page.getByTestId("registration-compare-canvas");
  await expect(canvas).toBeVisible({ timeout: 30000 });
  if (settleMs > 0) await page.waitForTimeout(settleMs);
  const start = Date.now();
  let lastText = "";
  while (Date.now() - start < timeout) {
    const text = await canvas
      .locator("xpath=..")
      .evaluate((el) => (el as HTMLElement).innerText)
      .catch(() => "");
    lastText = text;
    if (text.includes(OVERLAY_ERROR_PREFIX)) {
      throw new Error(`Compare preview failed: ${text.slice(-300)}`);
    }
    if (!text.includes(OVERLAY_LOADING)) {
      const digest = await canvasDigest(canvas);
      if (digest.colors > 2) {
        return waitStableDigest(canvas, {
          timeout: 15000,
          confirmations: 3,
          interval: 70
        });
      }
    }
    await page.waitForTimeout(50);
  }
  throw new Error(
    `Compare preview did not become ready within ${timeout} ms (last text: ${lastText.slice(-300)})`
  );
}

export async function clearCompareSelection(page: Page): Promise<void> {
  const canvas = page.getByTestId("registration-compare-canvas");
  const box = await canvas.boundingBox();
  if (!box) throw new Error("Compare canvas has no bounding box");
  await page.mouse.click(box.x + 6, box.y + box.height - 6);
  await page.waitForTimeout(40);
}

export async function selectCompareMode(page: Page, mode: string): Promise<void> {
  const toolbar = workbenchToolbar(page);
  await toolbar.locator('select[aria-label="Comparison mode"]').selectOption(mode);
  await page.waitForTimeout(40);
}

export async function selectSplitNavigation(
  page: Page,
  mode: "sync" | "independent" | "overlay",
  label = "Split navigation"
): Promise<void> {
  const select = sidebar(page).locator(`select[aria-label="${label}"]`);
  await expect(select).toHaveCount(1);
  await select.selectOption(mode);
  await expect(select).toHaveValue(mode);
  await page.waitForTimeout(40);
}

export async function readPreferences(
  page: Page
): Promise<{ siteTheme?: string; language?: string } | null> {
  return page.evaluate(() => {
    const raw = localStorage.getItem("mmo-chip-preferences");
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as { state?: Record<string, unknown> };
      return {
        siteTheme: parsed.state?.siteTheme as string | undefined,
        language: parsed.state?.language as string | undefined
      };
    } catch {
      return null;
    }
  });
}

export async function htmlState(
  page: Page
): Promise<{ lang: string; dark: boolean; dir: string }> {
  return page.evaluate(() => ({
    lang: document.documentElement.lang,
    dark: document.documentElement.classList.contains("dark"),
    dir: document.documentElement.dir
  }));
}

export async function fetchLibrary(
  page: Page
): Promise<{ images: Array<Record<string, unknown>>; total: number }> {
  const response = await page.request.get(
    `${API_BASE}/api/dies/${DIE_ID}/image-library?limit=100`
  );
  expect(response.ok(), "image library list response").toBeTruthy();
  return (await response.json()) as { images: Array<Record<string, unknown>>; total: number };
}
