import { test, expect, type Locator, type Page } from "@playwright/test";
import { promises as fs } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import {
  API_BASE,
  DIE_ID,
  FIXTURES_DIR,
  REPO_ROOT,
  addAsset,
  assertNoHorizontalOverflow,
  buttonContaining,
  buttonExact,
  canvasDigest,
  countTransitions,
  dismissToasts,
  distinctHashes,
  downloadPoints,
  dragMouse,
  ensureSectionOpen,
  expectDigestDifferent,
  expectDigestEqual,
  expectInsideViewport,
  expectToast,
  fetchLibrary,
  fillNumber,
  fitToPage,
  gotoWorkspace,
  htmlState,
  importPointsContent,
  nativePointOnCanvas,
  numberInput,
  paneFit,
  parkMouse,
  pointRowByNumber,
  pointRows,
  readFixture,
  readFixtureCsv,
  readFixtureJsonText,
  readPointRow,
  readPreferences,
  registrationMetrics,
  sampleDigests,
  selectCompareMode,
  selectSplitNavigation,
  setCheckbox,
  setRange,
  shot,
  sidebar,
  spaceDrag,
  toolbarChipTexts,
  toolbarCursorLabel,
  toolbarZoomLabel,
  waitCompareReady,
  waitSplitReady,
  waitStableDigest,
  workbenchSection,
  workbenchToolbar,
  writeMetrics
} from "./registration-helpers";
import {
  FIXTURE_HEIGHT,
  FIXTURE_WIDTH,
  analyzeExportedPng,
  fitSimilarityLsq,
  fitTranslationLsq,
  imageMad,
  leaveOneOutAffineRms,
  residualStats,
  summarizeAffineFit,
  type AnalysisPoint
} from "./registration-analysis";

test.setTimeout(300000);
test.afterAll(async () => {
  await writeMetrics();
});

const ARTIFACTS_DIR = path.join(REPO_ROOT, "dist", "playwright-artifacts");

function trackPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(error.stack ?? String(error));
  });
  return errors;
}

async function openFixturePair(page: Page): Promise<void> {
  await gotoWorkspace(page);
  await addAsset(page, "Affine Reference");
  await addAsset(page, "Affine Moving");
  await waitSplitReady(page, "Affine Reference", "Affine Moving");
}

async function fitAndApply(
  page: Page,
  kind = "affine",
  labels: {
    modelLabel?: string;
    fitLabel?: string;
    applyLabel?: string;
    draftTitle?: string;
  } = {}
): Promise<void> {
  const bar = sidebar(page);
  const modelLabel = labels.modelLabel ?? "Registration model";
  const fitLabel = labels.fitLabel ?? "Fit / Calculate";
  const applyLabel = labels.applyLabel ?? "Apply";
  const draftTitle = labels.draftTitle ?? "Draft (not applied)";
  await bar.locator(`select[aria-label="${modelLabel}"]`).selectOption(kind);
  const fit = buttonContaining(bar, fitLabel);
  await expect(fit).toBeEnabled();
  await fit.click();
  await expect(bar.getByText(draftTitle, { exact: true })).toBeVisible({ timeout: 20000 });
  const apply = buttonExact(bar, applyLabel);
  await expect(apply).toBeVisible();
  await apply.click();
  await expect(apply).toHaveCount(0);
}

async function waitForToastMatching(page: Page, regex: RegExp, timeout = 120000): Promise<Locator> {
  const toast = page.locator(".toast-container .toast").filter({ hasText: regex }).last();
  await expect(toast).toBeVisible({ timeout });
  return toast;
}

async function fetchSessions(page: Page): Promise<Array<Record<string, unknown>>> {
  const response = await page.request.get(
    `${API_BASE}/api/dies/${DIE_ID}/image-workspace/sessions`
  );
  expect(response.ok(), "sessions GET response").toBeTruthy();
  const body = (await response.json()) as { sessions: Array<Record<string, unknown>> };
  return body.sessions;
}

async function libraryByName(
  page: Page,
  name: string
): Promise<Record<string, unknown> | undefined> {
  const library = await fetchLibrary(page);
  return library.images.find((image) => image.name === name);
}

async function saveHrefBody(
  page: Page,
  href: string,
  filename: string
): Promise<string> {
  const response = await page.request.get(`${API_BASE}${href}`);
  expect(response.ok(), `download ${href}`).toBeTruthy();
  await fs.mkdir(ARTIFACTS_DIR, { recursive: true });
  const dest = path.join(ARTIFACTS_DIR, filename);
  await fs.writeFile(dest, await response.body());
  return dest;
}

async function resultBannerLocators(
  page: Page
): Promise<{ anchor: Locator; name: Locator; meta: Locator }> {
  const anchor = page.locator("a[download]").last();
  await expect(anchor).toBeVisible({ timeout: 30000 });
  return {
    anchor,
    name: anchor.locator("xpath=../div[1]/div[1]"),
    meta: anchor.locator("xpath=../div[1]/div[2]")
  };
}

async function paneZoomText(canvas: Locator): Promise<string> {
  const chips = await canvas.locator("xpath=..").locator("span.chip").allInnerTexts();
  return (chips[1] ?? "").trim();
}

async function readComparisonRows(page: Page): Promise<string[][]> {
  const table = sidebar(page).locator("table").filter({ hasText: "RMSE" }).first();
  await expect(table).toBeVisible();
  return table.locator("tbody tr").evaluateAll((rows) =>
    rows.map((row) =>
      Array.from(row.querySelectorAll("td")).map((cell) => (cell.textContent ?? "").trim())
    )
  );
}

function makePoint(
  id: string,
  role: "fit" | "check" | "disabled" = "fit",
  seed = 1
): Record<string, unknown> {
  const x = 30 + ((seed * 17) % 250);
  const y = 25 + ((seed * 11) % 190);
  return {
    id,
    role,
    ref: { x: x + 2.5, y: y + 1.25 },
    move: { x, y }
  };
}

function pointsJson(points: Array<Record<string, unknown>>): string {
  return JSON.stringify(
    {
      format: "mmo-chip-control-points",
      version: 1,
      coordinateSpace: "native-source-pixels",
      points
    },
    null,
    2
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// T1: workbench, accurate fit, sessions, exact export + reload + NCC preserve
// ─────────────────────────────────────────────────────────────────────────────

test("T1 workbench: landmarks, fit/apply, session/save copy, reload, NCC preserves registration", async ({
  page
}) => {
  const pageErrors = trackPageErrors(page);
  const metrics: Record<string, unknown> = {};
  registrationMetrics.tests.workbench = metrics;

  const fixture = await readFixture();
  const fixtureCsv = await readFixtureCsv();
  const fixtureJson = await readFixtureJsonText();
  const independent = summarizeAffineFit(fixture.points as AnalysisPoint[]);
  const looRms = leaveOneOutAffineRms(fixture.points as AnalysisPoint[]);
  const translation = fitTranslationLsq(fixture.points as AnalysisPoint[]);
  const translationStats = residualStats(fixture.points as AnalysisPoint[], translation);
  const similarity = fitSimilarityLsq(fixture.points as AnalysisPoint[]);
  const similarityStats = residualStats(fixture.points as AnalysisPoint[], similarity);
  metrics.independent = {
    affine: independent,
    looRms,
    translation: translationStats,
    similarity: similarityStats
  };

  await openFixturePair(page);
  const chipsAtStart = await toolbarChipTexts(page);
  expect(chipsAtStart).toContain("Base transform");
  expect(chipsAtStart).not.toContain("Applied");
  metrics.initialChips = chipsAtStart;

  await importPointsContent(page, "affine-landmarks.json", "application/json", fixtureJson);
  await expectToast(page, "Imported 30 control points.");
  await dismissToasts(page);
  await expect(pointRows(page)).toHaveCount(30);

  const row1 = await readPointRow(page, 1);
  const row30 = await readPointRow(page, 30);
  expect(row1.role).toBe("fit");
  expect(Number(row1.refX)).toBeCloseTo(fixture.points[0].ref.x, 2);
  expect(Number(row1.refY)).toBeCloseTo(fixture.points[0].ref.y, 2);
  expect(Number(row30.refX)).toBeCloseTo(fixture.points[29].ref.x, 2);
  expect(Number(row30.refY)).toBeCloseTo(fixture.points[29].ref.y, 2);

  const csvExport = await downloadPoints(page, "CSV");
  expect(csvExport.suggestedFilename).toBe("control-points.csv");
  expect(csvExport.text).toBe(fixtureCsv);
  const jsonExport = await downloadPoints(page, "JSON");
  expect(jsonExport.suggestedFilename).toBe("control-points.json");
  const parsedExport = JSON.parse(jsonExport.text) as Record<string, unknown>;
  const parsedFixture = JSON.parse(fixtureJson) as Record<string, unknown>;
  expect(parsedExport.format).toBe("mmo-chip-control-points");
  expect(parsedExport.version).toBe(1);
  expect(parsedExport.coordinateSpace).toBe("native-source-pixels");
  expect(parsedExport.points).toEqual(parsedFixture.points);
  await dismissToasts(page);

  // Split navigation: cursor native coordinates, wheel zoom, linked panes, pan, 1:1, fit.
  const refCanvas = page.getByTestId("registration-ref-canvas");
  const moveCanvas = page.getByTestId("registration-move-canvas");
  const refPoint = await nativePointOnCanvas(refCanvas, FIXTURE_WIDTH, FIXTURE_HEIGHT, 100, 80);
  await page.mouse.move(refPoint.page.x, refPoint.page.y);
  await page.waitForTimeout(80);
  const cursorText = (await toolbarCursorLabel(page).innerText()).trim();
  const cursorMatch = cursorText.match(/native (-?\d+(?:\.\d+)?), (-?\d+(?:\.\d+)?) px/);
  expect(cursorMatch, `cursor label ${cursorText}`).not.toBeNull();
  expect(Number(cursorMatch![1])).toBeCloseTo(100, 0);
  expect(Number(cursorMatch![2])).toBeCloseTo(80, 0);
  metrics.cursorText = cursorText;

  const initialZoom = Number(((await toolbarZoomLabel(page).innerText()).match(/\d+/) ?? ["0"])[0]);
  expect(initialZoom).toBeGreaterThan(20);
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(180);
  const zoomAfterWheel = Number(((await toolbarZoomLabel(page).innerText()).match(/\d+/) ?? ["0"])[0]);
  expect(zoomAfterWheel).toBeGreaterThan(initialZoom);
  metrics.zoom = { initial: initialZoom, afterWheel: zoomAfterWheel };

  await waitStableDigest(refCanvas, { timeout: 15000, confirmations: 2 });
  const refBeforePan = await waitStableDigest(refCanvas, { timeout: 15000, confirmations: 2 });
  const refBox = await refCanvas.boundingBox();
  expect(refBox).not.toBeNull();
  await spaceDrag(
    page,
    refCanvas,
    { x: refBox!.width * 0.65, y: refBox!.height * 0.65 },
    36,
    24
  );
  const refAfterPan = await waitStableDigest(refCanvas, { timeout: 15000, confirmations: 2 });
  expectDigestDifferent(refAfterPan, refBeforePan, "Space+drag must pan the reference pane");

  await ensureSectionOpen(page, "DISPLAY");
  await selectSplitNavigation(page, "independent");
  const refBeforeSoloWheel = Number(
    ((await paneZoomText(refCanvas)).match(/\d+/) ?? ["0"])[0]
  );
  const moveBeforeSoloWheel = Number(
    ((await paneZoomText(moveCanvas)).match(/\d+/) ?? ["0"])[0]
  );
  const zoomAnchor = await nativePointOnCanvas(refCanvas, FIXTURE_WIDTH, FIXTURE_HEIGHT, 160, 120);
  await page.mouse.move(zoomAnchor.page.x, zoomAnchor.page.y);
  await page.mouse.wheel(0, -240);
  await page.waitForTimeout(180);
  const refAfterSoloWheel = Number(
    ((await paneZoomText(refCanvas)).match(/\d+/) ?? ["0"])[0]
  );
  const moveAfterSoloWheel = Number(
    ((await paneZoomText(moveCanvas)).match(/\d+/) ?? ["0"])[0]
  );
  expect(refAfterSoloWheel).toBeGreaterThan(refBeforeSoloWheel);
  expect(moveAfterSoloWheel).toBe(moveBeforeSoloWheel);

  await selectSplitNavigation(page, "sync");
  const refBeforeLinked = refAfterSoloWheel;
  const moveBeforeLinked = moveAfterSoloWheel;
  const moveAnchor = await nativePointOnCanvas(moveCanvas, FIXTURE_WIDTH, FIXTURE_HEIGHT, 160, 120);
  await page.mouse.move(moveAnchor.page.x, moveAnchor.page.y);
  await page.mouse.wheel(0, -200);
  await page.waitForTimeout(180);
  expect(Number(((await paneZoomText(moveCanvas)).match(/\d+/) ?? ["0"])[0])).toBeGreaterThan(
    moveBeforeLinked
  );
  expect(Number(((await paneZoomText(refCanvas)).match(/\d+/) ?? ["0"])[0])).not.toBe(
    refBeforeLinked
  );

  // Overlay-check split preset switches to Compare with the overlay mode active.
  await selectSplitNavigation(page, "overlay");
  await expect(page.getByTestId("registration-compare-canvas")).toBeVisible({ timeout: 30000 });
  await expect(
    workbenchToolbar(page).locator('select[aria-label="Comparison mode"]')
  ).toHaveValue("overlay");
  await expect(sidebar(page).locator('select[aria-label="Split navigation"]')).toHaveValue(
    "overlay"
  );
  await waitCompareReady(page);
  await buttonExact(workbenchSection(page), "Split").click();
  await waitSplitReady(page, "Affine Reference", "Affine Moving");
  await selectSplitNavigation(page, "sync");

  await buttonExact(workbenchToolbar(page), "1:1").click();
  await page.waitForTimeout(160);
  expect(await paneZoomText(refCanvas)).toBe("100%");
  expect(await paneZoomText(moveCanvas)).toBe("100%");
  const fitButton = workbenchToolbar(page).locator('button[aria-label="Fit view"]');
  await fitButton.click();
  await page.waitForTimeout(200);
  const expectedFit = Math.round(
    (await paneFit(refCanvas, FIXTURE_WIDTH, FIXTURE_HEIGHT)).scale * 100
  );
  const fitZoomText = await paneZoomText(refCanvas);
  expect(Math.abs(Number(fitZoomText.replace("%", "")) - expectedFit)).toBeLessThanOrEqual(2);
  expect(await paneZoomText(moveCanvas)).toBe(fitZoomText);
  metrics.fitZoom = fitZoomText;

  // Fit affine draft: diagnostics, LOO and Compare models against independent math.
  await sidebar(page).locator('select[aria-label="Registration model"]').selectOption("affine");
  await buttonContaining(sidebar(page), "Fit / Calculate").click();
  await expect(sidebar(page).getByText("Draft (not applied)", { exact: true })).toBeVisible({
    timeout: 20000
  });
  await expect(sidebar(page)).toContainText("Affine - fit 24 pts - RMS 0.000 px");
  await expect(sidebar(page)).toContainText("Check RMS 0.000 px (6 pts)");
  await expect(sidebar(page)).toContainText("24 fit - 6 check - 0 disabled");
  await expect(sidebar(page)).toContainText(
    "No pixel calibration in this session; distances are shown in reference pixels."
  );
  const draftChips = await toolbarChipTexts(page);
  expect(draftChips).toContain("Draft");
  expect(draftChips).toContain("Affine");
  expect(draftChips).not.toContain("Applied");

  await setCheckbox(sidebar(page), "Leave-one-out cross-validation", true);
  await expect(sidebar(page)).toContainText("LOO RMS 0.000 px (24 pts)");

  await buttonExact(sidebar(page), "Compare models").click();
  const comparisonRows = await readComparisonRows(page);
  expect(comparisonRows).toHaveLength(8);
  expect(comparisonRows.map((row) => row[0])).toEqual([
    "Translation",
    "Similarity",
    "Affine",
    "Homography",
    "Polynomial 2",
    "Polynomial 3",
    "Thin-plate spline",
    "Piecewise affine"
  ]);
  const translationRow = comparisonRows.find((row) => row[0] === "Translation")!;
  expect(Number(translationRow[1])).toBeCloseTo(translationStats.fit.rms, 2);
  expect(Number(translationRow[2])).toBeCloseTo(translationStats.check.rms, 2);
  expect(Number(translationRow[3])).toBeCloseTo(translationStats.all.rms, 2);
  const affineRow = comparisonRows.find((row) => row[0] === "Affine")!;
  expect(Number(affineRow[1])).toBeCloseTo(independent.fit.rms, 2);
  expect(Number(affineRow[2])).toBeCloseTo(independent.check.rms, 2);
  expect(Number(affineRow[3])).toBeCloseTo(independent.all.rms, 2);
  metrics.comparisonRows = comparisonRows;
  await buttonExact(sidebar(page), "Compare models").click();

  // Homography and TPS drafts also fit the exact synthetic affine truth, then
  // return to the affine draft for application/export.
  await sidebar(page).locator('select[aria-label="Registration model"]').selectOption("homography");
  await buttonContaining(sidebar(page), "Fit / Calculate").click();
  await expect(sidebar(page).getByText("Draft (not applied)", { exact: true })).toBeVisible({
    timeout: 20000
  });
  await expect(sidebar(page)).toContainText("Homography - fit 24 pts - RMS 0.000 px");
  await expect(sidebar(page)).toContainText("Check RMS 0.000 px (6 pts)");
  const homographyChips = await toolbarChipTexts(page);
  expect(homographyChips).toContain("Draft");
  expect(homographyChips).toContain("Homography");
  expect(homographyChips).not.toContain("Applied");

  await sidebar(page).locator('select[aria-label="Registration model"]').selectOption("tps");
  await buttonContaining(sidebar(page), "Fit / Calculate").click();
  await expect(sidebar(page).getByText("Draft (not applied)", { exact: true })).toBeVisible({
    timeout: 20000
  });
  await expect(sidebar(page)).toContainText("Thin-plate spline - fit 24 pts - RMS 0.000 px");
  await expect(sidebar(page)).toContainText("Check RMS 0.000 px (6 pts)");
  const tpsChips = await toolbarChipTexts(page);
  expect(tpsChips).toContain("Draft");
  expect(tpsChips).toContain("Thin-plate spline");
  expect(tpsChips).not.toContain("Applied");
  metrics.otherModels = {
    homography: { chips: homographyChips },
    tps: { chips: tpsChips }
  };

  await sidebar(page).locator('select[aria-label="Registration model"]').selectOption("affine");
  await buttonContaining(sidebar(page), "Fit / Calculate").click();
  await expect(sidebar(page)).toContainText("Affine - fit 24 pts - RMS 0.000 px");
  const affineAgainChips = await toolbarChipTexts(page);
  expect(affineAgainChips).toContain("Draft");
  expect(affineAgainChips).toContain("Affine");
  expect(affineAgainChips).not.toContain("Applied");

  // Apply the draft and confirm the export uses the applied model, not the draft.
  await buttonExact(sidebar(page), "Apply").click();
  await expect(sidebar(page).getByText("Applied model", { exact: true })).toBeVisible();
  await expect(sidebar(page)).not.toContainText("Draft (not applied)");
  const appliedChips = await toolbarChipTexts(page);
  expect(appliedChips).toContain("Applied");
  expect(appliedChips).not.toContain("Draft");
  await expect(sidebar(page)).toContainText("24 fit - 6 check - 0 disabled");

  // Export section defaults: reference frame 1:1, transparent, bilinear, tiled.
  await ensureSectionOpen(page, "OUTPUT");
  const frameSelect = sidebar(page)
    .locator("select")
    .filter({ has: page.locator('option[value="reference"]') });
  const interpolationSelect = sidebar(page)
    .locator("select")
    .filter({ has: page.locator('option[value="bilinear"]') });
  const backgroundSelect = sidebar(page)
    .locator("select")
    .filter({ has: page.locator('option[value="transparent"]') });
  expect(await frameSelect.inputValue()).toBe("reference");
  expect(await interpolationSelect.inputValue()).toBe("bilinear");
  expect(await backgroundSelect.inputValue()).toBe("transparent");
  expect(await numberInput(sidebar(page), "Band rows").inputValue()).toBe("128");
  expect(await numberInput(sidebar(page), "Tile size").inputValue()).toBe("512");
  await expect(sidebar(page)).toContainText("Output 320 x 240 px");
  await expect(sidebar(page)).toContainText("Export model: Affine");
  await expect(
    sidebar(page).getByText(/A fitted draft is not applied/)
  ).toHaveCount(0);

  // Save extended schema v2 session and verify its persisted contract.
  await page.locator('input[aria-label="Session name"]').fill("Gate 7 Affine");
  await buttonContaining(page.locator("body"), "Save session").click();
  const savedToast = await expectToast(page, "Session saved");
  await expect(savedToast.locator(".toast-detail")).toHaveText("Gate 7 Affine");
  await dismissToasts(page);
  await expect
    .poll(async () => (await fetchSessions(page)).some((entry) => entry.name === "Gate 7 Affine"))
    .toBe(true);
  const saved = (await fetchSessions(page)).find((entry) => entry.name === "Gate 7 Affine")!;
  expect(saved.schemaVersion).toBe(2);
  expect(saved.mode).toBe("registration");
  expect(saved).not.toHaveProperty("draft");
  const savedSources = saved.sources as Array<Record<string, unknown>>;
  expect(savedSources).toHaveLength(2);
  const savedPoints = saved.controlPoints as Array<Record<string, unknown>>;
  expect(savedPoints).toHaveLength(30);
  const savedRegistration = saved.registration as Record<string, any>;
  expect(savedRegistration.selectedModel.kind).toBe("affine");
  expect(savedRegistration.appliedModel).toBeTruthy();
  expect(savedRegistration.appliedModel.fitPointCount).toBe(24);
  expect(savedRegistration.appliedModel.checkPointCount).toBe(6);
  expect(savedRegistration.appliedModel.fitRms).toBeLessThan(1e-6);
  expect(savedRegistration.appliedModel.checkRms).toBeLessThan(1e-6);
  expect(savedRegistration.appliedModel.model.kind).toBe("affine");
  expect(saved.exportConfig).toEqual({
    frame: "reference",
    interpolation: "bilinear",
    bandRows: 128,
    tileSize: 512,
    background: "transparent"
  });
  metrics.session = {
    id: saved.id,
    schemaVersion: saved.schemaVersion,
    controlPoints: savedPoints.length,
    applied: savedRegistration.appliedModel,
    exportConfig: saved.exportConfig
  };

  // Exact server-side PNG export, saved copy provenance and independent pixel check.
  await buttonContaining(sidebar(page), "Save registered copy").click();
  const renderToast = await expectToast(page, "Registered copy saved");
  await expect(renderToast.locator(".toast-detail")).toHaveText(
    "Gate 7 Affine registered - 320 x 240 px"
  );
  await dismissToasts(page);
  const banner = await resultBannerLocators(page);
  await expect(banner.name).toHaveText("Gate 7 Affine registered");
  await expect(banner.meta).toHaveText(
    "registered - project library - 320 x 240 px - frame reference 1:1 - model Affine - Bilinear"
  );
  const copyHref = await banner.anchor.getAttribute("href");
  expect(copyHref).toBeTruthy();
  const copyAsset = await libraryByName(page, "Gate 7 Affine registered");
  expect(copyAsset, "registered copy in project library").toBeTruthy();
  expect(copyAsset!.format).toBe("png");
  expect(copyAsset!.width).toBe(320);
  expect(copyAsset!.height).toBe(240);
  expect(String(copyAsset!.originalFilename)).toMatch(/\.registered\.png$/);
  const provenance = copyAsset!.provenance as Record<string, any>;
  const savedRef = savedSources.find((source) => source.id === saved.referenceId)!;
  const savedMove = savedSources.find((source) => source.id === saved.moveId)!;
  expect(provenance.kind).toBe("registration-render");
  expect(provenance.sessionName).toBe("Gate 7 Affine");
  expect(provenance.sessionId).toBe(saved.id);
  expect(provenance.referenceAssetId).toBe(savedRef.assetId);
  expect(provenance.movingAssetId).toBe(savedMove.assetId);
  expect(provenance.sourceAssetIds).toEqual([savedRef.assetId, savedMove.assetId]);
  expect(provenance.modelKind).toBe("affine");
  expect(provenance.modelSummary).toBe(
    "[1.0280, -0.0260, 9.2000, 0.0210, 0.9780, -6.4000]"
  );
  expect(provenance.modelParameters.spec.kind).toBe("affine");
  expect(provenance.modelParameters.fitPointCount).toBe(24);
  expect(provenance.modelParameters.fitRms).toBeLessThan(1e-6);
  expect(provenance.modelParameters.checkRms).toBeLessThan(1e-6);
  expect(provenance.exportFrame).toBe("reference");
  expect(provenance.interpolation).toBe("bilinear");
  expect(provenance.width).toBe(320);
  expect(provenance.height).toBe(240);
  expect(provenance.rendererVersion).toBe(2);

  const exportedPath = await saveHrefBody(page, copyHref!, "exported-affine.png");
  const png = await analyzeExportedPng(
    exportedPath,
    path.join(FIXTURES_DIR, "affine-reference.png"),
    path.join(FIXTURES_DIR, "affine-moving.png")
  );
  expect(png.width).toBe(320);
  expect(png.height).toBe(240);
  expect(png.partialAlpha).toBe(0);
  expect(png.leftColumnAlpha0).toBe(true);
  expect(png.alpha0).toBeGreaterThan(1000);
  expect(png.alpha255).toBeGreaterThan(20000);
  expect(png.exteriorTotal).toBeGreaterThan(1000);
  expect(png.exteriorAlpha0).toBe(png.exteriorTotal);
  expect(png.interiorTotal).toBeGreaterThan(20000);
  expect(png.interiorAlpha255).toBe(png.interiorTotal);
  expect(png.boxAlpha255).toBe(png.boxTotal);
  expect(png.boxMovingVsReferenceRgbMad).toBeGreaterThan(40);
  expect(png.boxExportedVsReferenceRgbMad).toBeLessThan(8);
  expect(png.boxExportedVsReferenceRgbMad).toBeLessThan(
    png.boxMovingVsReferenceRgbMad * 0.5
  );
  expect(png.boxExportedVsReferenceRedMad).toBeLessThan(
    png.boxMovingVsReferenceRedMad * 0.5
  );
  metrics.exportPng = png;
  metrics.exportAsset = {
    id: copyAsset!.id,
    name: copyAsset!.name,
    originalFilename: copyAsset!.originalFilename,
    provenance
  };

  // Optional non-destructive application to Die Viewer: the result becomes a
  // new overlay source while the registered asset and originals stay intact.
  await buttonContaining(page.locator("body"), "Add to Die Viewer").click();
  const overlayToast = await expectToast(page, "Added to Die Viewer");
  await expect(overlayToast.locator(".toast-detail")).toHaveText(
    "Gate 7 Affine registered is now an overlay source; originals are unchanged."
  );
  await dismissToasts(page);
  const overlayResponse = await page.request.get(
    `${API_BASE}/api/dies/${DIE_ID}/overlay-images/list`
  );
  expect(overlayResponse.ok(), "overlay list response").toBeTruthy();
  const overlayList = (await overlayResponse.json()) as {
    images: Array<Record<string, unknown>>;
  };
  const addedOverlay = overlayList.images.find(
    (image) => image.name === "Gate 7 Affine registered"
  );
  expect(addedOverlay, "registered PNG added as Die Viewer overlay").toBeTruthy();
  expect(addedOverlay!.width).toBe(320);
  expect(addedOverlay!.height).toBe(240);
  expect(await libraryByName(page, "Gate 7 Affine registered")).toBeTruthy();
  metrics.dieViewerOverlay = {
    id: addedOverlay!.id,
    name: addedOverlay!.name,
    width: addedOverlay!.width,
    height: addedOverlay!.height,
    originalFilename: addedOverlay!.originalFilename
  };

  // Reload and load the saved session from the server; model/state must reopen.
  await page.reload();
  await gotoWorkspace(page);
  const savedSelect = page.locator('select[aria-label="Saved sessions"]');
  await expect(savedSelect.locator("option", { hasText: "Gate 7 Affine" })).toHaveCount(1, {
    timeout: 30000
  });
  await savedSelect.selectOption(String(saved.id));
  await waitSplitReady(page, "Affine Reference", "Affine Moving");
  await expect(pointRows(page)).toHaveCount(30);
  await expect(sidebar(page).getByText("Applied model", { exact: true })).toBeVisible();
  await expect(sidebar(page)).toContainText("24 fit - 6 check - 0 disabled");
  await expect(sidebar(page)).toContainText("Check RMS 0.000 px (6 pts)");
  await expect(sidebar(page)).toContainText("Export model: Affine");
  await shot(page, "10-reopened.png");

  // NCC auto-align applies only the legacy base transform and preserves landmarks + applied model.
  await ensureSectionOpen(page, "AUTOMATIC ALIGNMENT");
  const autoButton = buttonContaining(sidebar(page), "Auto-align (NCC)");
  await expect(autoButton).toBeEnabled();
  await autoButton.click();
  const autoToast = await waitForToastMatching(
    page,
    /Auto-align complete|Low confidence match/
  );
  metrics.nccToast = (await autoToast.innerText()).trim();
  const applyAuto = buttonContaining(sidebar(page), "Apply to transform");
  await expect(applyAuto).toBeVisible({ timeout: 120000 });
  await applyAuto.click();
  await expectToast(page, "Auto result applied");
  await dismissToasts(page);
  await expect(pointRows(page)).toHaveCount(30);
  await expect(sidebar(page).getByText("Applied model", { exact: true })).toBeVisible();
  await expect(sidebar(page)).toContainText("24 fit - 6 check - 0 disabled");
  const afterNccChips = await toolbarChipTexts(page);
  expect(afterNccChips).toContain("Applied");
  expect(afterNccChips).toContain("Affine");
  metrics.afterNccChips = afterNccChips;
  expect(pageErrors, "uncaught page errors").toEqual([]);
});

// ─────────────────────────────────────────────────────────────────────────────
// T2: editing/state: nudge, drag, roles, delete, placements, undo/redo, imports
// ─────────────────────────────────────────────────────────────────────────────

test("T2 editing: nudge/drag/role/delete/placement, undo/redo, input semantics and import limits", async ({
  page
}) => {
  const pageErrors = trackPageErrors(page);
  const metrics: Record<string, unknown> = {};
  registrationMetrics.tests.editing = metrics;
  const fixture = await readFixture();
  const fixtureCsv = await readFixtureCsv();

  await openFixturePair(page);
  await importPointsContent(
    page,
    "affine-landmarks.csv",
    "text/csv",
    fixtureCsv
  );
  await expectToast(page, "Imported 30 control points.");
  await dismissToasts(page);
  await expect(pointRows(page)).toHaveCount(30);
  await fitAndApply(page, "affine");
  await expect(sidebar(page)).toContainText("24 fit - 6 check - 0 disabled");
  await expect(sidebar(page)).toContainText("Check RMS 0.000 px (6 pts)");

  const refCanvas = page.getByTestId("registration-ref-canvas");
  const moveCanvas = page.getByTestId("registration-move-canvas");
  const selectRow = async (pairNo: number) => {
    await pointRowByNumber(page, pairNo).locator("td").first().click();
    await expect(sidebar(page)).toContainText(`Selected: pair #${pairNo}`);
  };

  // Selected marker p05 (row 5) nudges the default Ref side 1 px / Shift 10 px.
  await selectRow(5);
  const p5Start = await readPointRow(page, 5);
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(async () => Number((await readPointRow(page, 5)).refX))
    .toBeCloseTo(Number(p5Start.refX) + 1, 2);
  await page.keyboard.press("Shift+ArrowDown");
  await expect
    .poll(async () => Number((await readPointRow(page, 5)).refY))
    .toBeCloseTo(Number(p5Start.refY) + 10, 2);
  const afterRefNudge = await readPointRow(page, 5);
  expect(Number(afterRefNudge.moveX)).toBeCloseTo(Number(p5Start.moveX), 3);
  expect(Number(afterRefNudge.moveY)).toBeCloseTo(Number(p5Start.moveY), 3);

  await sidebar(page).getByRole("button", { name: "Move", exact: true }).click();
  await page.keyboard.press("Shift+ArrowLeft");
  await expect
    .poll(async () => Number((await readPointRow(page, 5)).moveX))
    .toBeCloseTo(Number(p5Start.moveX) - 10, 2);
  await page.keyboard.press("ArrowUp");
  await expect
    .poll(async () => Number((await readPointRow(page, 5)).moveY))
    .toBeCloseTo(Number(p5Start.moveY) - 1, 2);
  const afterMoveNudge = await readPointRow(page, 5);
  expect(Number(afterMoveNudge.refX)).toBeCloseTo(Number(afterRefNudge.refX), 3);
  expect(Number(afterMoveNudge.refY)).toBeCloseTo(Number(afterRefNudge.refY), 3);
  metrics.nudge = { start: p5Start, afterRef: afterRefNudge, afterMove: afterMoveNudge };

  // Drag p05 marker on the reference pane and verify undo/redo snapshots.
  const hit = await nativePointOnCanvas(
    refCanvas,
    FIXTURE_WIDTH,
    FIXTURE_HEIGHT,
    Number(afterMoveNudge.refX),
    Number(afterMoveNudge.refY)
  );
  const dragDx = 44;
  const dragDy = 28;
  await parkMouse(page);
  await dragMouse(page, hit.page, dragDx, dragDy);
  await page.waitForTimeout(120);
  const expectedRefX = Number(afterMoveNudge.refX) + dragDx / hit.fit.scale;
  const expectedRefY = Number(afterMoveNudge.refY) + dragDy / hit.fit.scale;
  const afterDrag = await readPointRow(page, 5);
  expect(Math.abs(Number(afterDrag.refX) - expectedRefX)).toBeLessThan(1.0);
  expect(Math.abs(Number(afterDrag.refY) - expectedRefY)).toBeLessThan(1.0);
  expect(Number(afterDrag.refX)).not.toBeCloseTo(Number(afterMoveNudge.refX), 1);
  expect(await sidebar(page).innerText()).toContain("Selected: pair #5");
  metrics.drag = {
    deltaNative: [dragDx / hit.fit.scale, dragDy / hit.fit.scale],
    actual: afterDrag,
    expected: { refX: expectedRefX, refY: expectedRefY }
  };

  await page.keyboard.press("Control+z");
  await expect
    .poll(async () => Number((await readPointRow(page, 5)).refX))
    .toBeCloseTo(Number(afterMoveNudge.refX), 2);
  await expect
    .poll(async () => Number((await readPointRow(page, 5)).refY))
    .toBeCloseTo(Number(afterMoveNudge.refY), 2);
  await page.keyboard.press("Control+Shift+z");
  await expect
    .poll(async () => Number((await readPointRow(page, 5)).refX))
    .toBeCloseTo(Number(afterDrag.refX), 2);
  await expect
    .poll(async () => Number((await readPointRow(page, 5)).refY))
    .toBeCloseTo(Number(afterDrag.refY), 2);

  // Refit so the applied model matches current fit points, then verify the
  // role change staleness round trip ("reverting role clears stale").
  await fitAndApply(page, "affine");
  await expect(
    workbenchToolbar(page).locator("span.chip.warn").filter({ hasText: "applied stale" })
  ).toHaveCount(0);
  await sidebar(page)
    .locator('select[aria-label="Role 5"]')
    .selectOption("disabled");
  await expect(sidebar(page)).toContainText("23 fit - 6 check - 1 disabled");
  await expect(
    workbenchToolbar(page).locator("span.chip.warn").filter({ hasText: "applied stale" })
  ).toHaveCount(1);
  await expect(sidebar(page)).toContainText(
    "Stale: fit points changed since this model was applied. Diagnostics reflect the current points."
  );
  await sidebar(page)
    .locator('select[aria-label="Role 5"]')
    .selectOption("fit");
  await expect(sidebar(page)).toContainText("24 fit - 6 check - 0 disabled");
  await expect(
    workbenchToolbar(page).locator("span.chip.warn").filter({ hasText: "applied stale" })
  ).toHaveCount(0);

  // Delete p30 via the selected-point panel, then undo/redo.
  await selectRow(30);
  await sidebar(page)
    .locator("button")
    .filter({ hasText: /^\s*Delete point\s*$/ })
    .click();
  await expect(pointRows(page)).toHaveCount(29);
  await page.keyboard.press("Control+z");
  await expect(pointRows(page)).toHaveCount(30);
  await page.keyboard.press("Control+Shift+z");
  await expect(pointRows(page)).toHaveCount(29);

  // Continuous pair placement from either side, then Escape layering.
  const addPair = () => buttonContaining(workbenchToolbar(page), "Add pair");
  // Toggling placement adds a toolbar chip and reflows the canvases without
  // refitting the preserved viewport, so map clicks through the fitted
  // viewport captured before the layout change and the current canvas rect.
  await workbenchToolbar(page).locator('button[aria-label="Fit view"]').click();
  await page.waitForTimeout(80);
  let placementFit = await paneFit(refCanvas, FIXTURE_WIDTH, FIXTURE_HEIGHT);
  await addPair().click();
  await expect(buttonContaining(workbenchToolbar(page), "Stop placing")).toBeVisible();
  const clickNative = async (canvas: Locator, x: number, y: number) => {
    const rect = await canvas.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    });
    const target = fitToPage({ ...placementFit, rect }, x, y);
    await page.mouse.move(target.x, target.y);
    await page.mouse.click(target.x, target.y);
    await page.waitForTimeout(120);
  };
  const pendingWarning = workbenchToolbar(page)
    .locator("span.chip.warn")
    .filter({ hasText: /point placed/ });

  await clickNative(refCanvas, 100, 50);
  await expect(pendingWarning).toContainText(
    "Reference point placed - click the moving image."
  );
  await clickNative(moveCanvas, 95, 55);
  await expect(pointRows(page)).toHaveCount(30);
  const placedRefFirst = await readPointRow(page, 30);
  expect(Math.abs(Number(placedRefFirst.refX) - 100)).toBeLessThan(0.75);
  expect(Math.abs(Number(placedRefFirst.refY) - 50)).toBeLessThan(0.75);
  expect(Math.abs(Number(placedRefFirst.moveX) - 95)).toBeLessThan(0.75);
  expect(Math.abs(Number(placedRefFirst.moveY) - 55)).toBeLessThan(0.75);
  expect(placedRefFirst.role).toBe("fit");
  await expect(buttonContaining(workbenchToolbar(page), "Stop placing")).toBeVisible();
  // Pair completion refits the viewport to the settled placement layout.
  await page.waitForTimeout(80);
  placementFit = await paneFit(refCanvas, FIXTURE_WIDTH, FIXTURE_HEIGHT);

  await clickNative(moveCanvas, 150, 80);
  await expect(pendingWarning).toContainText(
    "Moving point placed - click the reference image."
  );
  await clickNative(refCanvas, 155, 85);
  await expect(pointRows(page)).toHaveCount(31);
  const placedMoveFirst = await readPointRow(page, 31);
  expect(Math.abs(Number(placedMoveFirst.refX) - 155)).toBeLessThan(0.75);
  expect(Math.abs(Number(placedMoveFirst.refY) - 85)).toBeLessThan(0.75);
  expect(Math.abs(Number(placedMoveFirst.moveX) - 150)).toBeLessThan(0.75);
  expect(Math.abs(Number(placedMoveFirst.moveY) - 80)).toBeLessThan(0.75);
  metrics.placement = {
    refFirst: placedRefFirst,
    moveFirst: placedMoveFirst
  };

  await clickNative(refCanvas, 200, 100);
  await expect(pendingWarning).toContainText(
    "Reference point placed - click the moving image."
  );
  await page.keyboard.press("Escape");
  await expect(pendingWarning).toHaveCount(0);
  await expect(buttonContaining(workbenchToolbar(page), "Stop placing")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(buttonContaining(workbenchToolbar(page), "Add pair")).toBeVisible();
  await selectRow(3);
  await page.keyboard.press("Escape");
  await expect(sidebar(page)).not.toContainText("Selected: pair #3");
  await expect(sidebar(page)).toContainText("No point selected");

  // Fit behavior: the first half of a pair preserves the current pan/zoom;
  // completing the pair fits both panes again.
  await workbenchToolbar(page).locator('button[aria-label="Fit view"]').click();
  await page.waitForTimeout(80);
  const fitZoom = Math.round(
    (await paneFit(refCanvas, FIXTURE_WIDTH, FIXTURE_HEIGHT)).scale * 100
  );
  await buttonExact(workbenchToolbar(page), "1:1").click();
  await page.waitForTimeout(160);
  expect(await paneZoomText(refCanvas)).toBe("100%");
  expect(await paneZoomText(moveCanvas)).toBe("100%");
  await addPair().click();
  const clickCenter = async (target: Locator) => {
    const box = await target.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.waitForTimeout(120);
  };
  const countBeforeFitPair = await pointRows(page).count();
  await clickCenter(refCanvas);
  await expect(pendingWarning).toContainText(
    "Reference point placed - click the moving image."
  );
  expect(await paneZoomText(refCanvas)).toBe("100%");
  expect(await paneZoomText(moveCanvas)).toBe("100%");
  const fitBehaviorMetrics: Record<string, unknown> = {
    fitZoom,
    afterFirstHalf: "100%"
  };
  metrics.fitBehavior = fitBehaviorMetrics;
  await clickCenter(moveCanvas);
  await expect(pointRows(page)).toHaveCount(countBeforeFitPair + 1);
  await expect
    .poll(
      async () => {
        const refZoom = Number((await paneZoomText(refCanvas)).replace("%", ""));
        const moveZoom = Number((await paneZoomText(moveCanvas)).replace("%", ""));
        return Math.abs(refZoom - fitZoom) <= 2 && refZoom === moveZoom;
      },
      { timeout: 5000 }
    )
    .toBe(true);
  fitBehaviorMetrics.afterPair = await paneZoomText(refCanvas);
  await page.keyboard.press("Escape");
  await expect(buttonContaining(workbenchToolbar(page), "Add pair")).toBeVisible();

  // Shortcuts must not steal keys from editable fields.
  await selectRow(1);
  const p1BeforeInputs = await readPointRow(page, 1);
  const search = sidebar(page).locator('input[aria-label="Search points"]');
  const rowsBeforeSearch = await pointRows(page).count();
  await search.click();
  await search.fill("p");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Delete");
  await page.keyboard.press("ArrowRight");
  const p1DuringSearch = await readPointRow(page, 1);
  expect(p1DuringSearch).toEqual(p1BeforeInputs);
  await search.fill("");
  await expect(pointRows(page)).toHaveCount(rowsBeforeSearch);

  const refXInput = sidebar(page).locator('input[aria-label="ref x 1"]');
  await refXInput.click();
  const beforeEscape = await refXInput.inputValue();
  await page.keyboard.press("ArrowUp");
  await expect
    .poll(async () => Number(await refXInput.inputValue()))
    .toBeCloseTo(Number(beforeEscape) + 0.25, 3);
  await page.keyboard.press("Escape");
  await expect(sidebar(page)).toContainText("Selected: pair #1");
  const afterFieldStep = await readPointRow(page, 1);
  expect(Number(afterFieldStep.refX)).toBeCloseTo(Number(beforeEscape) + 0.25, 2);
  await page.keyboard.press("Control+z");
  await expect
    .poll(async () => Number((await readPointRow(page, 1)).refX))
    .toBeCloseTo(Number(p1BeforeInputs.refX), 2);
  await expect(sidebar(page)).toContainText("Selected: pair #1");
  metrics.inputSemantics = {
    searchUnchanged: true,
    fieldArrowStep: 0.25,
    selectionPreserved: true
  };

  // Reset correction and Revert to base both preserve the selection.
  await selectRow(3);
  await buttonContaining(sidebar(page), "Reset correction").click();
  const chipsAfterReset = await toolbarChipTexts(page);
  expect(chipsAfterReset).toContain("Base transform");
  expect(chipsAfterReset).not.toContain("Applied");
  await expect(sidebar(page)).toContainText("Selected: pair #3");

  await fitAndApply(page, "affine");
  await expect(sidebar(page)).toContainText("Selected: pair #3");
  await buttonContaining(sidebar(page), "Revert to base").click();
  const chipsAfterRevert = await toolbarChipTexts(page);
  expect(chipsAfterRevert).toContain("Base transform");
  expect(chipsAfterRevert).not.toContain("Applied");
  expect(
    await sidebar(page).locator('select[aria-label="Registration model"]').inputValue()
  ).toBe("similarity");
  await expect(sidebar(page)).toContainText("Selected: pair #3");
  metrics.resetRevert = {
    selectedPreserved: true,
    afterResetChips: chipsAfterReset,
    afterRevertChips: chipsAfterRevert
  };

  // Import error cases + 512 limit (parse refusal and merge refusal).
  const alert = sidebar(page).locator('div[role="alert"]');
  const countBeforeErrors = await pointRows(page).count();
  await importPointsContent(page, "bad.json", "application/json", '{"points": [');
  await expect(alert).toContainText("Invalid JSON:");
  await importPointsContent(
    page,
    "bad-header.csv",
    "text/csv",
    "id,role,ref_x,ref_y,move_x\nx,fit,1,2,3\n"
  );
  await expect(alert).toContainText("Invalid CSV at 1: missing column move_y");
  const tooMany = Array.from({ length: 513 }, (_, index) => makePoint(`too-${index}`, "fit", index + 1));
  await importPointsContent(page, "513.json", "application/json", pointsJson(tooMany));
  await expect(alert).toContainText("Too many control points (max 512).");
  const mergeCount = 513 - countBeforeErrors;
  const mergePoints = Array.from({ length: mergeCount }, (_, index) =>
    makePoint(`merge-${index}`, "fit", index + 3)
  );
  await importPointsContent(page, "merge.json", "application/json", pointsJson(mergePoints));
  await expect(alert).toContainText("Import refused: more than 512 control points.");
  expect(await pointRows(page).count()).toBe(countBeforeErrors);
  metrics.importErrors = {
    invalidJson: true,
    invalidCsv: true,
    tooManyParse: true,
    mergeOverflow: true,
    countBeforeErrors,
    mergeCount
  };

  const okPoint = makePoint("ok-extra", "check", 7);
  await importPointsContent(page, "ok.json", "application/json", pointsJson([okPoint]));
  await expectToast(page, "Imported 1 control points.");
  await dismissToasts(page);
  await expect(alert).toHaveCount(0);
  await expect(pointRows(page)).toHaveCount(countBeforeErrors + 1);
  const okRow = await readPointRow(page, countBeforeErrors + 1);
  expect(okRow.role).toBe("check");
  expect(Number(okRow.refX)).toBeCloseTo((okPoint.ref as { x: number }).x, 2);
  expect(pageErrors, "uncaught page errors").toEqual([]);
});

// ─────────────────────────────────────────────────────────────────────────────
// T3: comparison modes, display filters, grid, loupe and restoration
// ─────────────────────────────────────────────────────────────────────────────

test("T3 compare/display: modes, blend/checker/swipe/blink, filters, grid, loupe and restore", async ({
  page
}) => {
  const pageErrors = trackPageErrors(page);
  const metrics: Record<string, unknown> = {};
  registrationMetrics.tests.compareDisplay = metrics;

  await openFixturePair(page);
  await importPointsContent(
    page,
    "affine-landmarks.json",
    "application/json",
    await readFixtureJsonText()
  );
  await expectToast(page, "Imported 30 control points.");
  await dismissToasts(page);
  await fitAndApply(page, "affine");

  const refCanvas = page.getByTestId("registration-ref-canvas");
  const moveCanvas = page.getByTestId("registration-move-canvas");
  const splitRef = await waitStableDigest(refCanvas, { timeout: 30000 });
  const splitMove = await waitStableDigest(moveCanvas, { timeout: 30000 });

  await buttonExact(workbenchSection(page), "Compare").click();
  const compare = page.getByTestId("registration-compare-canvas");
  await expect(compare).toBeVisible({ timeout: 30000 });

  const modes: Array<{ mode: string; screenshot: string }> = [
    { mode: "overlay", screenshot: "02-compare-overlay.png" },
    { mode: "difference", screenshot: "03-compare-difference.png" },
    { mode: "sideBySide", screenshot: "02-compare-sideBySide.png" },
    { mode: "checkerboard", screenshot: "03-compare-checkerboard.png" },
    { mode: "swipe", screenshot: "03-compare-swipe.png" },
    { mode: "blink", screenshot: "03-compare-blink.png" },
    { mode: "beforeAfter", screenshot: "03-compare-beforeAfter.png" }
  ];
  const baseline: Record<string, { hash: number; colors: number; w: number; h: number }> = {};
  for (const entry of modes) {
    await selectCompareMode(page, entry.mode);
    if (entry.mode === "blink") {
      // Blink intentionally alternates; capture one loaded sample instead of requiring stability.
      await page.waitForTimeout(900);
      baseline[entry.mode] = await canvasDigest(compare);
    } else {
      baseline[entry.mode] = await waitCompareReady(page, { settleMs: 120 });
    }
    // Side-by-side is intentionally static; make sure each mode has pixels.
    expect(baseline[entry.mode].colors).toBeGreaterThan(2);
    await shot(page, entry.screenshot);
  }
  const modeHashes = modes.map((entry) => baseline[entry.mode].hash);
  expect(new Set(modeHashes).size, "all comparison modes must render distinctly").toBe(7);
  metrics.modes = Object.fromEntries(modes.map((entry) => [entry.mode, baseline[entry.mode]]));

  // Overlay blend changes output.
  await selectCompareMode(page, "overlay");
  const blend = workbenchToolbar(page).locator('input[aria-label="Blend"]');
  await expect(blend).toHaveValue("0.5");
  const overlayBase = await waitCompareReady(page, { settleMs: 120 });
  await setRange(blend, 0.2);
  await expect(workbenchToolbar(page)).toContainText("20%");
  const overlay20 = await waitStableDigest(compare, { timeout: 15000, confirmations: 2 });
  expectDigestDifferent(overlay20, overlayBase, "Overlay blend must change rendering");
  await setRange(blend, 0.5);
  await waitStableDigest(compare, { timeout: 15000, confirmations: 2 });

  // Checkerboard cell size changes output.
  await selectCompareMode(page, "checkerboard");
  const checkerBase = await waitCompareReady(page, { settleMs: 120 });
  const checker = numberInput(workbenchToolbar(page), "Checker cell");
  await expect(checker).toHaveValue("32");
  await fillNumber(checker, 64);
  const checker64 = await waitStableDigest(compare, { timeout: 15000, confirmations: 2 });
  expectDigestDifferent(checker64, checkerBase, "Checker cell size must change rendering");
  await fillNumber(checker, 32);
  await waitStableDigest(compare, { timeout: 15000, confirmations: 2 });
  metrics.checker = { base: checkerBase, cell64: checker64 };

  // Swipe position changes output and the divider can be dragged.
  await selectCompareMode(page, "swipe");
  await waitCompareReady(page, { settleMs: 120 });
  const swipe = workbenchToolbar(page).locator('input[aria-label="Swipe position"]');
  await expect(swipe).toHaveValue("0.5");
  const swipe50 = await waitStableDigest(compare, { timeout: 15000, confirmations: 2 });
  await setRange(swipe, 0.25);
  const swipe25 = await waitStableDigest(compare, { timeout: 15000, confirmations: 2 });
  expectDigestDifferent(swipe25, swipe50, "Swipe position must change rendering");

  await setRange(swipe, 0.5);
  await waitStableDigest(compare, { timeout: 15000, confirmations: 2 });
  const compareBox = await compare.boundingBox();
  expect(compareBox).not.toBeNull();
  const dividerX = compareBox!.x + compareBox!.width * 0.5;
  const dividerY = compareBox!.y + compareBox!.height * 0.5;
  await dragMouse(page, { x: dividerX, y: dividerY }, 120, 0);
  const draggedPosition = Number(await swipe.inputValue());
  expect(draggedPosition).toBeGreaterThan(0.5);
  expect(draggedPosition).toBeLessThan(0.95);
  const swipeDragged = await waitStableDigest(compare, { timeout: 15000, confirmations: 2 });
  expectDigestDifferent(swipeDragged, swipe50, "Dragging the swipe divider must move it");
  metrics.swipe = { position50: swipe50, position25: swipe25, draggedPosition, dragged: swipeDragged };
  await setRange(swipe, 0.5);
  await waitStableDigest(compare, { timeout: 15000, confirmations: 2 });

  // Blink: interval samples alternate, holding B freezes the after phase.
  await selectCompareMode(page, "blink");
  const blinkInterval = numberInput(workbenchToolbar(page), "Blink interval ms");
  await fillNumber(blinkInterval, 200);
  await page.waitForTimeout(180);
  const blinkSamples = await sampleDigests(compare, 18, 45);
  expect(distinctHashes(blinkSamples).length).toBeGreaterThanOrEqual(2);
  expect(countTransitions(blinkSamples)).toBeGreaterThanOrEqual(2);
  const blinkHashes = distinctHashes(blinkSamples);

  await compare.focus();
  await page.keyboard.down("b");
  await page.waitForTimeout(260);
  const heldSamples = await sampleDigests(compare, 6, 55);
  expect(countTransitions(heldSamples)).toBe(0);
  expect(blinkHashes).toContain(heldSamples[0].hash);
  await page.keyboard.up("b");
  await page.waitForTimeout(120);
  const releasedSamples = await sampleDigests(compare, 12, 50);
  expect(distinctHashes(releasedSamples).length).toBeGreaterThanOrEqual(2);
  metrics.blink = {
    intervalMs: 200,
    samples: blinkHashes.length,
    transitions: countTransitions(blinkSamples),
    heldTransitions: countTransitions(heldSamples),
    releasedTransitions: countTransitions(releasedSamples)
  };
  await fillNumber(blinkInterval, 700);

  // Side-by-side is static: wheel zoom and drag pan are ignored.
  await selectCompareMode(page, "sideBySide");
  const sbsBase = await waitCompareReady(page, { settleMs: 150 });
  const sbsBox = await compare.boundingBox();
  expect(sbsBox).not.toBeNull();
  await page.mouse.move(sbsBox!.x + sbsBox!.width / 2, sbsBox!.y + sbsBox!.height / 2);
  await page.mouse.wheel(0, -300);
  await dragMouse(
    page,
    { x: sbsBox!.x + sbsBox!.width / 2, y: sbsBox!.y + sbsBox!.height / 2 },
    60,
    30
  );
  await page.waitForTimeout(160);
  const sbsAfter = await waitStableDigest(compare, { timeout: 15000, confirmations: 2 });
  expectDigestEqual(sbsAfter, sbsBase, "Side-by-side must ignore wheel zoom and pan");
  metrics.sideBySideStatic = true;

  // Display filters: grayscale, invert, markers, residuals each affect compare.
  await selectCompareMode(page, "overlay");
  const overlayReady = await waitCompareReady(page, { settleMs: 150 });
  await ensureSectionOpen(page, "DISPLAY");
  await setCheckbox(sidebar(page), "Grayscale", true);
  const gray = await waitStableDigest(compare, { timeout: 15000, confirmations: 2 });
  expectDigestDifferent(gray, overlayReady, "Grayscale must change preview");
  await setCheckbox(sidebar(page), "Invert", true);
  const grayInvert = await waitStableDigest(compare, { timeout: 15000, confirmations: 2 });
  expectDigestDifferent(grayInvert, gray, "Invert must change preview");
  await setCheckbox(sidebar(page), "Grayscale", false);
  const invertOnly = await waitStableDigest(compare, { timeout: 15000, confirmations: 2 });
  expectDigestDifferent(invertOnly, grayInvert, "Turning grayscale off must change preview");
  await setCheckbox(sidebar(page), "Invert", false);
  await waitStableDigest(compare, { timeout: 15000, confirmations: 2 });

  await setCheckbox(sidebar(page), "Control point markers", false);
  const noMarkers = await waitStableDigest(compare, { timeout: 15000, confirmations: 2 });
  expectDigestDifferent(noMarkers, overlayReady, "Hiding markers must change compare");
  await setCheckbox(sidebar(page), "Control point markers", true);
  const markersBack = await waitStableDigest(compare, { timeout: 15000, confirmations: 2 });
  expectDigestEqual(markersBack, overlayReady, "Restoring markers must restore compare");

  await setCheckbox(sidebar(page), "Residual vectors", false);
  const noResiduals = await waitStableDigest(compare, { timeout: 15000, confirmations: 2 });
  expectDigestDifferent(noResiduals, overlayReady, "Hiding residual vectors must change compare");
  await setCheckbox(sidebar(page), "Residual vectors", true);
  const residualsBack = await waitStableDigest(compare, { timeout: 15000, confirmations: 2 });
  expectDigestEqual(residualsBack, overlayReady, "Restoring residuals must restore compare");
  metrics.filters = {
    gray,
    grayInvert,
    invertOnly,
    noMarkers,
    markersBack,
    noResiduals,
    residualsBack
  };

  // Split grid is reference-only and restoring it returns both hashes.
  await buttonExact(workbenchSection(page), "Split").click();
  await waitSplitReady(page, "Affine Reference", "Affine Moving");
  const splitRefBase = await waitStableDigest(refCanvas, { timeout: 30000 });
  const splitMoveBase = await waitStableDigest(moveCanvas, { timeout: 30000 });
  expectDigestEqual(
    splitRefBase,
    splitRef,
    "Compare/display round trip must restore reference split view"
  );
  expectDigestEqual(
    splitMoveBase,
    splitMove,
    "Compare/display round trip must restore moving split view"
  );

  await ensureSectionOpen(page, "DISPLAY");
  await setCheckbox(sidebar(page), "Deformation grid", true);
  await page.waitForTimeout(120);
  const splitRefGrid = await waitStableDigest(refCanvas, { timeout: 15000 });
  const splitMoveGrid = await waitStableDigest(moveCanvas, { timeout: 15000 });
  expectDigestDifferent(splitRefGrid, splitRefBase, "Deformation grid must draw on reference");
  expectDigestEqual(splitMoveGrid, splitMoveBase, "Deformation grid must be reference-only");
  await setCheckbox(sidebar(page), "Deformation grid", false);
  await page.waitForTimeout(120);
  const splitRefRestored = await waitStableDigest(refCanvas, { timeout: 15000 });
  const splitMoveRestored = await waitStableDigest(moveCanvas, { timeout: 15000 });
  expectDigestEqual(splitRefRestored, splitRefBase, "Grid off restores reference digest");
  expectDigestEqual(splitMoveRestored, splitMoveBase, "Grid off restores moving digest");
  metrics.grid = { refGrid: splitRefGrid, moveGrid: splitMoveGrid };

  // Loupe magnifier appears at 132x132 CSS px while hovering a pane.
  await setCheckbox(sidebar(page), "Loupe magnifier", true);
  const refRect = await refCanvas.boundingBox();
  expect(refRect).not.toBeNull();
  const hover = await nativePointOnCanvas(refCanvas, FIXTURE_WIDTH, FIXTURE_HEIGHT, 140, 110);
  await page.mouse.move(hover.page.x, hover.page.y);
  await page.waitForTimeout(180);
  const loupe = refCanvas.locator("xpath=..").locator("canvas:not([data-testid])");
  await expect(loupe).toBeVisible({ timeout: 5000 });
  expect(await loupe.getAttribute("width")).toBe("132");
  expect(await loupe.getAttribute("height")).toBe("132");
  const loupeRect = await loupe.boundingBox();
  expect(loupeRect).not.toBeNull();
  expect(Math.round(loupeRect!.width)).toBe(132);
  expect(Math.round(loupeRect!.height)).toBe(132);
  await shot(page, "04-loupe.png");
  await parkMouse(page);
  await expect(loupe).toHaveCount(0);
  await setCheckbox(sidebar(page), "Loupe magnifier", false);
  metrics.loupe = { width: 132, height: 132 };

  // Restore display defaults.
  await setCheckbox(sidebar(page), "Grayscale", false);
  await setCheckbox(sidebar(page), "Invert", false);
  await setCheckbox(sidebar(page), "Control point markers", true);
  await setCheckbox(sidebar(page), "Residual vectors", true);
  await setCheckbox(sidebar(page), "Deformation grid", false);
  await setCheckbox(sidebar(page), "Loupe magnifier", false);
  await selectSplitNavigation(page, "sync");
  expect(pageErrors, "uncaught page errors").toEqual([]);
});

// ─────────────────────────────────────────────────────────────────────────────
// T4: settings tabs, RU + light theme, responsive, stitch regression
// ─────────────────────────────────────────────────────────────────────────────

test("T4 settings/localization/responsive: RU+light, restore EN+dark, 1366/1920 layouts, Photo Stitch", async ({
  page
}) => {
  const pageErrors = trackPageErrors(page);
  const metrics: Record<string, unknown> = {};
  registrationMetrics.tests.settingsLocalization = metrics;

  await gotoWorkspace(page);
  const settingsButton = page.locator(
    'button[title^="Project settings"], button[title^="Настройки проекта"]'
  ).first();
  await expect(settingsButton).toBeVisible();
  await settingsButton.click();

  let dialog = page.locator('[role="dialog"][aria-label="Settings"]');
  await expect(dialog).toBeVisible();
  const expectedEnTabs = [
    "General",
    "Appearance",
    "Editor",
    "Hotkeys",
    "Project",
    "ML Sidecar",
    "Import / Export",
    "About"
  ];
  const tabs = dialog.getByRole("tab");
  await expect(tabs).toHaveCount(expectedEnTabs.length);
  for (const label of expectedEnTabs) {
    const tab = dialog.getByRole("tab", { name: label, exact: true });
    await expect(tab).toBeVisible();
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
  }
  metrics.settingsTabsEn = expectedEnTabs;

  await dialog.getByRole("tab", { name: "Appearance", exact: true }).click();
  const languageSelect = dialog.locator('select[aria-label="Language"]');
  await expect(languageSelect).toBeVisible();
  await languageSelect.selectOption("ru");
  await page.waitForTimeout(120);
  let prefs = await readPreferences(page);
  expect(prefs?.language).toBe("ru");
  expect(prefs?.siteTheme).toBe("dark");
  let state = await htmlState(page);
  expect(state.lang).toBe("ru");
  expect(state.dark).toBe(true);
  dialog = page.locator('[role="dialog"][aria-label="Настройки"]');
  await expect(dialog).toBeVisible();
  const lightButton = dialog.getByRole("button", { name: "Светлая", exact: true });
  await expect(lightButton).toBeVisible();
  await lightButton.click();
  await page.waitForTimeout(120);
  prefs = await readPreferences(page);
  expect(prefs).toEqual({ siteTheme: "light", language: "ru" });
  state = await htmlState(page);
  expect(state).toEqual({ lang: "ru", dark: false, dir: state.dir });
  await expect(lightButton).toHaveAttribute("aria-pressed", "true");
  const expectedRuTabs = [
    "Общие",
    "Оформление",
    "Редактор",
    "Горячие клавиши",
    "Проект",
    "ML Sidecar",
    "Импорт / Экспорт",
    "О приложении"
  ];
  await expect(dialog.getByRole("tab")).toHaveCount(expectedRuTabs.length);
  for (const label of expectedRuTabs) {
    await expect(dialog.getByRole("tab", { name: label, exact: true })).toBeVisible();
  }
  await shot(page, "07-settings-ru-light.png");

  // Restore EN + dark in the same dialog.
  await dialog.locator('select[aria-label="Язык"]').selectOption("en");
  await page.waitForTimeout(120);
  dialog = page.locator('[role="dialog"][aria-label="Settings"]');
  await dialog.getByRole("button", { name: "Dark", exact: true }).click();
  await page.waitForTimeout(120);
  prefs = await readPreferences(page);
  expect(prefs).toEqual({ siteTheme: "dark", language: "en" });
  state = await htmlState(page);
  expect(state.lang).toBe("en");
  expect(state.dark).toBe(true);
  await dialog.getByRole("tab", { name: "Appearance", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator('[role="dialog"]')).toHaveCount(0);

  // Reload: preferences persist, settings tab state resets to the default General tab.
  await page.reload();
  await gotoWorkspace(page);
  await settingsButton.click();
  dialog = page.locator('[role="dialog"][aria-label="Settings"]');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("tab", { name: "General", exact: true })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  await expect(dialog.getByRole("tab", { name: "Appearance", exact: true })).toHaveAttribute(
    "aria-selected",
    "false"
  );
  await page.keyboard.press("Escape");
  await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  metrics.settingsResetOnReload = true;

  // RU workspace strings + fit/apply in Russian.
  await settingsButton.click();
  dialog = page.locator('[role="dialog"][aria-label="Settings"]');
  await dialog.getByRole("tab", { name: "Appearance", exact: true }).click();
  await dialog.locator('select[aria-label="Language"]').selectOption("ru");
  await page.waitForTimeout(100);
  dialog = page.locator('[role="dialog"][aria-label="Настройки"]');
  await dialog.getByRole("tab", { name: "Оформление", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator('[role="dialog"]')).toHaveCount(0);

  await expect(page.getByRole("button", { name: "Совмещение", exact: true })).toBeVisible();
  await expect(page.locator('aside[aria-label="Настройки регистрации"]')).toBeVisible();
  await expect(workbenchSection(page).getByRole("button", { name: "Раздельно", exact: true })).toBeVisible();
  await expect(workbenchSection(page).getByRole("button", { name: "Сравнение", exact: true })).toBeVisible();

  await addAsset(page, "Affine Reference");
  await addAsset(page, "Affine Moving");
  await waitSplitReady(page, "Affine Reference", "Affine Moving");
  await importPointsContent(
    page,
    "affine-landmarks.json",
    "application/json",
    await readFixtureJsonText()
  );
  await expectToast(page, "Импортировано контрольных точек: 30.");
  await dismissToasts(page);
  await fitAndApply(page, "affine", {
    modelLabel: "Модель регистрации",
    fitLabel: "Рассчитать",
    applyLabel: "Применить",
    draftTitle: "Черновик (не применён)"
  });
  await expect(sidebar(page).getByText("Применённая модель", { exact: true })).toBeVisible();
  await expect(sidebar(page)).toContainText("Модель экспорта: Аффинное");
  await expect(sidebar(page)).toContainText("Кадр опорного (1:1)");
  await expect(sidebar(page)).toContainText("Сохранить выровненную копию");
  await expect(sidebar(page)).toContainText("опорных точек: 24");
  await expect(sidebar(page)).toContainText("Проверочная RMS");
  metrics.ru = {
    language: (await readPreferences(page))?.language,
    appliedTitle: "Применённая модель",
    exportModelLabel: "Модель экспорта: Аффинное",
    fitApplied: true
  };

  // Responsive 1366x768 and 1920x1080: no horizontal overflow, panes stay in viewport.
  const refCanvas = page.getByTestId("registration-ref-canvas");
  const moveCanvas = page.getByTestId("registration-move-canvas");
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.waitForTimeout(300);
  await assertNoHorizontalOverflow(page);
  for (const [label, locator] of [
    ["registration sidebar", sidebar(page)],
    ["reference pane", refCanvas],
    ["moving pane", moveCanvas]
  ] as Array<[string, Locator]>) {
    await expectInsideViewport(locator, page, `1366 ${label}`);
  }
  await shot(page, "08-responsive-1366.png");

  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.waitForTimeout(300);
  await assertNoHorizontalOverflow(page);
  for (const [label, locator] of [
    ["registration sidebar", sidebar(page)],
    ["reference pane", refCanvas],
    ["moving pane", moveCanvas]
  ] as Array<[string, Locator]>) {
    await expectInsideViewport(locator, page, `1920 ${label}`);
  }
  await shot(page, "09-responsive-1920.png");
  metrics.responsive = {
    "1366x768": { noHorizontalOverflow: true, panesInViewport: true },
    "1920x1080": { noHorizontalOverflow: true, panesInViewport: true }
  };

  // Restore EN+dark and default 1600x1000 viewport, reload to a clean workspace for Photo Stitch.
  await page.setViewportSize({ width: 1600, height: 1000 });
  await settingsButton.click();
  dialog = page.locator('[role="dialog"][aria-label="Настройки"]');
  await expect(dialog).toBeVisible();
  await dialog.getByRole("tab", { name: "Оформление", exact: true }).click();
  await dialog.locator('select[aria-label="Язык"]').selectOption("en");
  await page.waitForTimeout(100);
  dialog = page.locator('[role="dialog"][aria-label="Settings"]');
  await dialog.getByRole("button", { name: "Dark", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  expect(await readPreferences(page)).toEqual({ siteTheme: "dark", language: "en" });

  await page.reload();
  await gotoWorkspace(page);
  await page.getByRole("button", { name: "Photo Stitch", exact: true }).click();

  await addAsset(page, "Stitch Left");
  await addAsset(page, "Stitch Right");
  const stitchAside = page
    .locator("aside")
    .filter({ has: page.locator('button:has-text("Arrange in grid")') });
  await expect(stitchAside).toBeVisible();
  await stitchAside.getByRole("button", { name: "By list order", exact: true }).click();
  await fillNumber(numberInput(stitchAside, "Grid columns"), 2);
  await fillNumber(numberInput(stitchAside, "X overlap, %"), 73);
  await fillNumber(numberInput(stitchAside, "Y overlap, %"), 0);
  await stitchAside.getByRole("button", { name: "Arrange in grid", exact: true }).click();
  await expect(page.getByText("279 × 200 px", { exact: true }).first()).toBeVisible({
    timeout: 30000
  });

  const libraryBeforeStitch = await fetchLibrary(page);
  const leftAsset = libraryBeforeStitch.images.find((asset) => asset.name === "Stitch Left")!;
  const rightAsset = libraryBeforeStitch.images.find((asset) => asset.name === "Stitch Right")!;
  expect(leftAsset, "Stitch Left asset").toBeTruthy();
  expect(rightAsset, "Stitch Right asset").toBeTruthy();

  await page.locator('input[aria-label="Session name"]').fill("Gate 7 Mosaic");
  const stitchButton = buttonContaining(stitchAside, "Stitch to JPEG");
  await expect(stitchButton).toContainText("279 × 200");
  await stitchButton.click();
  const stitchToast = await expectToast(page, "Stitch complete", 120000);
  const stitchDetail = (await stitchToast.locator(".toast-detail").innerText()).trim();
  expect(stitchDetail).toMatch(/^279 x 200 px(?: - \d+ ms)?$/);
  metrics.stitchToast = { title: "Stitch complete", detail: stitchDetail };

  const stitchBanner = await resultBannerLocators(page);
  await expect(stitchBanner.name).toHaveText("Gate 7 Mosaic stitched");
  await expect(stitchBanner.meta).toHaveText(
    "stitched - project library - 279 x 200 px"
  );
  const stitchHref = await stitchBanner.anchor.getAttribute("href");
  expect(stitchHref).toBeTruthy();
  const stitchedAsset = await libraryByName(page, "Gate 7 Mosaic stitched");
  expect(stitchedAsset, "stitched asset in project library").toBeTruthy();
  expect(stitchedAsset!.format).toBe("jpeg");
  expect(stitchedAsset!.width).toBe(279);
  expect(stitchedAsset!.height).toBe(200);
  expect(stitchedAsset!.originalFilename).toBe("Gate 7 Mosaic.stitched.jpg");
  const stitchProv = stitchedAsset!.provenance as Record<string, any>;
  expect(stitchProv.kind).toBe("stitch-render");
  expect(stitchProv.sessionName).toBe("Gate 7 Mosaic");
  expect(stitchProv.sourceAssetIds).toEqual([leftAsset.id, rightAsset.id]);
  expect(stitchProv.exportFrame).toBe("stitch");
  expect(stitchProv.width).toBe(279);
  expect(stitchProv.height).toBe(200);
  expect(stitchProv.rendererVersion).toBe(2);
  expect(stitchProv.modelParameters.layout).toBe("manual");
  expect(stitchProv.modelParameters.featherPx).toBeGreaterThan(0);
  expect(stitchProv.modelParameters.outputMaxEdge).toBeGreaterThan(0);
  expect(stitchProv.modelParameters.scale).toBe(1);

  await shot(page, "11-stitch.png");
  const stitchPath = await saveHrefBody(page, stitchHref!, "stitched-mosaic.jpg");
  await fs.mkdir(ARTIFACTS_DIR, { recursive: true });
  const cropPath = path.join(ARTIFACTS_DIR, "stitch-reference-crop.png");
  await sharp(path.join(FIXTURES_DIR, "affine-reference.png"))
    .extract({ left: 10, top: 16, width: 279, height: 200 })
    .png()
    .toFile(cropPath);
  const stitchMad = await imageMad(stitchPath, cropPath);
  expect(stitchMad.width).toBe(279);
  expect(stitchMad.height).toBe(200);
  expect(stitchMad.rgbMad).toBeLessThan(20);
  metrics.stitch = {
    width: 279,
    height: 200,
    detail: stitchDetail,
    mad: stitchMad,
    asset: {
      id: stitchedAsset!.id,
      name: stitchedAsset!.name,
      originalFilename: stitchedAsset!.originalFilename,
      provenance: stitchProv
    }
  };

  expect(pageErrors, "uncaught page errors").toEqual([]);
});

// ─────────────────────────────────────────────────────────────────────────────
// T5: restored manual mode alongside the automatic registration workbench
// ─────────────────────────────────────────────────────────────────────────────

test("T5 manual mode: classic canvas, transform/control points, save copy and Auto round-trip", async ({
  page
}) => {
  const pageErrors = trackPageErrors(page);
  const metrics: Record<string, unknown> = {};
  registrationMetrics.tests.manualMode = metrics;

  await openFixturePair(page);
  await expect(page.getByTestId("registration-ref-canvas")).toBeVisible();

  await page.getByRole("button", { name: "Manual", exact: true }).click();
  const canvas = page.getByTestId("registration-manual-canvas");
  await expect(canvas).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId("registration-ref-canvas")).toHaveCount(0);

  const bar = sidebar(page);
  await expect(bar.getByText("TRANSFORM (MOVING -> REFERENCE)", { exact: true })).toBeVisible();
  await expect(bar.getByText("AUTOMATIC ALIGNMENT", { exact: true })).toBeVisible();
  await expect(buttonContaining(bar, "Auto-align (NCC)")).toBeVisible();
  await expect(buttonContaining(bar, "Save registered copy")).toBeVisible();
  await expect(buttonExact(workbenchToolbar(page), "Overlay")).toBeVisible();
  await expect(buttonExact(workbenchToolbar(page), "Side-by-side")).toBeVisible();
  await expect(buttonExact(workbenchToolbar(page), "Difference")).toBeVisible();

  const overlayDigest = await waitStableDigest(canvas, { timeout: 30000 });
  expect(overlayDigest.colors).toBeGreaterThan(2);
  await buttonExact(workbenchToolbar(page), "Side-by-side").click();
  await page.waitForTimeout(120);
  const sxsDigest = await waitStableDigest(canvas, { timeout: 15000, confirmations: 2 });
  expectDigestDifferent(sxsDigest, overlayDigest, "Manual preview modes must render differently");
  await buttonExact(workbenchToolbar(page), "Overlay").click();
  await waitStableDigest(canvas, { timeout: 15000, confirmations: 2 });
  metrics.previewModes = { overlay: overlayDigest, sideBySide: sxsDigest };

  // Numeric transform panel + transform history.
  const dxInput = bar.locator('input[aria-label="dx"]');
  await expect(dxInput).toHaveValue("0");
  await fillNumber(dxInput, 12.5);
  await expect(dxInput).toHaveValue("12.5");
  await page.locator('button[title="Undo transform (Ctrl+Z)"]').click();
  await expect(dxInput).toHaveValue("0");

  // Manual control-point pair + fit from points.
  await buttonContaining(bar, "Add pair").click();
  await expect(bar.getByText("CONTROL POINTS (1)", { exact: true })).toBeVisible();
  await fillNumber(bar.locator('input[aria-label="move x"]'), 100);
  await fillNumber(bar.locator('input[aria-label="move y"]'), 80);
  await fillNumber(bar.locator('input[aria-label="ref x"]'), 150);
  await fillNumber(bar.locator('input[aria-label="ref y"]'), 110);
  await buttonExact(bar, "Fit transform from points").click();
  await expect(bar.getByText("fitted: translation - RMS 0.000 px", { exact: true })).toBeVisible();
  await expect(dxInput).toHaveValue("50");
  await expect(bar.locator('input[aria-label="dy"]')).toHaveValue("30");

  // Save a registered copy using the legacy base transform.
  await buttonContaining(bar, "Save registered copy").click();
  const renderToast = await expectToast(page, "Registered copy saved");
  await expect(renderToast.locator(".toast-detail")).toHaveText(
    "Untitled session registered - 320 x 240 px"
  );
  await dismissToasts(page);
  const banner = await resultBannerLocators(page);
  await expect(banner.name).toHaveText("Untitled session registered");
  await expect(banner.meta).toContainText("registered - project library - 320 x 240 px");
  await expect(banner.meta).toContainText("legacy base transform");
  const copyAsset = await libraryByName(page, "Untitled session registered");
  expect(copyAsset, "manual registered copy in project library").toBeTruthy();
  expect(copyAsset!.format).toBe("png");
  expect(copyAsset!.width).toBe(320);
  expect(copyAsset!.height).toBe(240);
  expect(String(copyAsset!.originalFilename)).toMatch(/\.registered\.png$/);
  metrics.registeredCopy = { id: copyAsset!.id, name: copyAsset!.name };

  // Persist the manual session with its alignment mode and control point.
  await page.locator('input[aria-label="Session name"]').fill("Manual Check");
  await buttonContaining(page.locator("body"), "Save session").click();
  await expectToast(page, "Session saved");
  await dismissToasts(page);
  const sessions = await fetchSessions(page);
  const saved = sessions.find((entry) => entry.name === "Manual Check");
  expect(saved, "saved manual session").toBeTruthy();
  expect(saved!.alignmentMode).toBe("manual");
  expect((saved!.registration as Record<string, any>).appliedModel).toBeNull();
  expect((saved!.controlPoints as Array<Record<string, any>>).length).toBe(1);
  expect((saved!.transform as Record<string, any>).dx).toBe(50);
  metrics.saved = {
    alignmentMode: saved!.alignmentMode,
    appliedModel: (saved!.registration as Record<string, any>).appliedModel,
    controlPoints: (saved!.controlPoints as Array<Record<string, any>>).length
  };

  // Switching back to Auto preserves the manual control points in the workbench.
  await page.getByRole("button", { name: "Auto", exact: true }).click();
  await expect(page.getByTestId("registration-ref-canvas")).toBeVisible({ timeout: 30000 });
  await expect(canvas).toHaveCount(0);
  await waitSplitReady(page, "Affine Reference", "Affine Moving");
  await expect(pointRows(page)).toHaveCount(1);

  expect(pageErrors, "uncaught page errors").toEqual([]);
});
