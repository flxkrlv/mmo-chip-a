# Advanced Image Registration — Final Report (Gate 8)

- Date: 2026-12-27
- Scope: Workspace → Align upgrade (BigWarp-style landmark registration + exact export), Gates 0–8, plus Manual/Auto alignment modes and split-navigation modes
- Status: implementation complete, all verification runs below passed, committed locally (no push/merge/release)
- Design contract: [ADVANCED_IMAGE_REGISTRATION.md](../design/ADVANCED_IMAGE_REGISTRATION.md)
- Benchmarks: [advanced-image-registration-benchmarks.md](advanced-image-registration-benchmarks.md)
- E2E evidence: [screenshots and metrics](screenshots/advanced-image-registration/metrics.json)

## 1. Summary

The Workspace → Align tab now supports split Reference/Moving landmark placement in native source
pixels, global models (translation, similarity, affine, homography), nonlinear models (polynomial
2/3, thin-plate spline, piecewise affine via Delaunay), a clear separation between selected spec,
fitted draft and applied model, diagnostics in reference pixels, seven comparison modes with
display filters, and a full-resolution server-side inverse-mapped PNG export with provenance.
Existing Align base controls, 512-control-point limit, legacy transforms, Gate 7 NCC
auto-registration, Photo Stitch and schema v1 sessions remain backward compatible.

Follow-up additions in the same local series: the Align toolbar now has separate **Manual** and
**Auto** modes. Manual restores the classic pre-workbench single-canvas registration surface
(restored from commit `298e820` lineage) with overlay/side-by-side/difference preview, gizmo,
numeric transform and control points, NCC and save-copy, while preserving the automatic workbench
under Auto. Split view now offers three navigation modes: full synchronized scale + X/Y offsets,
independent panes, and an overlay-check preset that switches to Compare/Overlay. New sessions
default to Auto; schema v1 sessions open in Manual.

Later follow-up in the same local series: Workspace output limits now match Photo Stitch (32,768 px
per side, 160 MP; source edge 16,384 px), the registered-result banner can optionally add the
archived PNG to Die Viewer as a new overlay source without touching originals, and Auto-fit runs
after a completed landmark pair (not after the pending first half, individual point edits or
layout-only resizes).

Local manual check (project dev servers): **http://localhost:5173** (backend `http://localhost:3001`).
Open **Workspace** (`Shift+7`) → choose a project → **Align**.

## 2. Delivered gates

| Gate | Commit | Deliverable |
| --- | --- | --- |
| 0 | `a3c7939` | Design and coordinate/session contract (`docs/design/ADVANCED_IMAGE_REGISTRATION.md`) |
| 1 | `05a3e0b` | Shared pure registration math and unit tests (`shared/src/registration.ts`) |
| 2 | `aad962f` | Schema v2 sessions, exact banded backend renderer, provenance and tests |
| 3 | `298e820` | Worker preview engine and comparison rendering |
| 4 | `bc34210` | Registration workbench UI integrated into Workspace |
| 5 | `3544224` | EN/RU localization, themes, responsive polish, focus and keyboard/a11y |
| 6 | `07c11b6` | Synthetic fixtures, accuracy/benchmark scripts and benchmark report |
| 7 | `deeb513` | Playwright GUI scenario, 13 screenshots and `metrics.json` |
| 8 | current docs commit | Design doc update, EN/RU user guides, this report, docs index, local run |
| 8+ | local follow-up commit | Manual/Auto alignment modes, split navigation (sync/independent/overlay), restored manual canvas UI, T5 E2E and updated docs/tests |

## 3. Architecture and behavior

### 3.1 Shared math (`shared/src/registration.ts`)

- `RegistrationModelSpec`: kind + options `allowReflection`, `tpsSmoothing`, `piecewiseClamp`.
- Robustness: rank checks, structured errors for too-few/degenerate/collinear points, non-finite
  input rejection, Hartley-style (normalized) homography DLT with `h8 = 1`, normalized Vandermonde
  fit for polynomial 2/3, Julia-style affine least squares, TPS kernel `U(r) = r² log r`
  (`U(0) = 0`) with optional smoothing λ, Delaunay piecewise affine.
- Inversion: direct inverse for affine/homography, per-triangle inverse for piecewise affine
  (extrapolation or clamp outside the hull), damped Newton refinement for polynomial/TPS seeded
  from a nearest model/landmark with bounded iterations and convergence checks.
- Diagnostics: per-point residual vectors, RMSE, mean, median, max, P95, separate fit/check RMS
  and counts, optional leave-one-out CV, local-scale range, foldover/extrapolation counts and
  warnings; intentional reflection is reported as reflection, not foldover.
- Active model precedence: non-stale draft → applied model (even if stale, with warning) →
  legacy base similarity. Export: applied model → legacy base similarity; never a draft or only
  a selected spec.

### 3.2 Session schema v2

`sessions.json` keeps file-level `version: 1` for backward compatibility. New sessions write
`schemaVersion: 2` and persist:

- `controlPoints[].role`: `fit | check | disabled` (missing = `fit`).
- `alignmentMode`: `manual | auto` (optional). New schema v2 sessions and drafts default to
  `auto`; schema v1 sessions without the field load as `manual`. Manual sessions save
  `registration.appliedModel: null` and export the legacy `session.transform`, while keeping
  selected model, display and export configuration.
- `registration.selectedModel`, `registration.appliedModel` (spec, model, fit point IDs/count,
  fit/check RMS, signature, `fittedAt`). Drafts are transient and never saved.
- `registration.display`: comparison mode, blend, checker cell, swipe position, blink interval,
  grayscale/invert, markers/residuals/grid visibility, split navigation
  (`splitNavigation`: `sync | independent | overlay`), legacy `linkedNavigation` mirror
  (`false` only for `independent`), loupe, grid columns/rows.
- `exportConfig`: `frame` (`reference | movingBounds`), `interpolation`
  (`nearest | bilinear | bicubic`), `bandRows` (default 128), `tileSize` (default 512),
  `background` (`transparent` or `#rrggbb`).

Sanitizers accept unknown JSON, cap 512 control points, validate IDs, drop non-finite values and
default missing fields. Schema v1 sessions load in Manual with the legacy similarity transform,
moving-bounds export, all points as `fit`, `appliedModel = null`, `selectedModel = similarity`.
Undo/redo history stores `{ controlPoints, appliedModel }` snapshots (max 100 past/future entries)
in Auto and transform history for Manual edits. Compare-models `Use` only patches the selected spec.

### 3.3 Preview and comparison

- Browser keeps separate Reference and Moving viewports with fit, `1:1`, wheel zoom at the
  cursor, pan (drag or `Space`+drag) and three split-navigation modes: **Linked (full sync)**
  copies the active pane's scale and X/Y offsets to the other pane on pan, wheel, fit and 1:1;
  **Independent** keeps panes separate; **Overlay check** switches to Compare with the Overlay
  comparison mode active. Markers and cursor/zoom chips use native pixel coordinates; viewport
  state is never persisted as landmarks.
- Manual mode renders the restored classic single canvas with Overlay / Side-by-side / Difference
  previews, moving-opacity blend, transform gizmo (move/scale/rotate/pivot) and one history entry
  per drag/edit, plus a right sidebar for numeric transform, numeric control-point pairs + fit,
  NCC auto-align and save registered copy. Control points and export/display settings carry over
  when switching Manual ↔ Auto; Manual exports use the legacy base transform.
- Base similarity preview uses canvas transforms; fitted/applied affine, homography, polynomial,
  TPS and piecewise affine previews use a module Web Worker inverse-mapping into a reference-frame
  RGBA bitmap (shared math, bounded LRU/cache keyed by source identity, model fingerprint and
  preview resolution), with a synchronous main-thread fallback when workers are unavailable.
- Comparison modes: Overlay (blend), Difference, Side by side, Checkerboard (cell size), Swipe
  (draggable divider), Blink (interval, hold `B` on focused preview to freeze after frame) and
  Before / after, plus display-only Grayscale/Invert filters; side-by-side ignores pan/zoom.
- Deformation grid (reference pane only in split view, configurable columns/rows) and residual
  vectors overlay the preview; a 132×132 CSS px loupe follows the hovered pane when enabled.

### 3.4 Export pipeline

- `backend/src/imageWorkspace.ts` + `backend/src/registrationRender.ts` invert the applied model
  per output pixel, sampling at continuous `(ox + 0.5, oy + 0.5)` reference coordinates and
  interpolating in moving array space.
- New schema v2 sessions default to **Reference frame (1:1)**: output dimensions equal the
  reference source's native dimensions with transparency outside the moving image. Moving-bounds
  export remains selectable and is required by schema v1 sessions and existing tests.
- Interpolation nearest, bilinear and bicubic (Catmull-Rom, clamped, premultiplied); banded
  processing with cancellation checks; failed inversion produces transparent pixels, never an
  opaque background; no silent downscale.
- Saved PNG (`.registered.png`) is archived in the project library as
  `<session name> registered` with provenance: `kind: registration-render`, `createdAt`,
  `sourceAssetIds`, `sessionId`/`sessionName`, `referenceAssetId`/`movingAssetId`, `modelKind`,
  `modelSummary` (`[a, b, tx, c, d, ty]` for affine-family models), `modelParameters`, `exportFrame`,
  `interpolation`, `width`, `height`, `rendererVersion: 2`. Originals are never modified.

### 3.5 NCC, base transform and Photo Stitch compatibility

- Gate 7 NCC endpoints and numeric base transforms remain available in the collapsible
  **Base transform** / **Automatic alignment (NCC)** sections in Auto mode and in the restored
  classic Manual sidebar. Applying NCC updates only `session.transform`; it never deletes
  landmarks and preserves the selected/applied model.
- Manual mode sessions save `alignmentMode: "manual"` with `appliedModel: null`; switching back
  to Auto restores the workbench with the manual control points intact.
- Photo Stitch code, layouts, job manager and tests are unchanged except shared session
  sanitization; stitching still archives a JPEG with `stitch-render` provenance.

## 4. Accuracy and benchmarks

Generated 2026-12-26 on Windows (Node v24.22.3, AMD Ryzen 5 5600), deterministic analytic
ground-truth fields on 320×240 synthetic micrographs, 24 fit + 6 check landmarks, field error
over 682 interior moving-space samples at 8 px spacing.

| Scenario | Model | Field RMSE (px) | Field P95 (px) | Field max (px) | Fit RMS (px) | Check RMS (px) | Fit ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| affine | translation | 3.052 | 5.710 | 7.294 | 4.248 | 2.562 | 0.005 |
| affine | similarity | 2.085 | 3.073 | 3.542 | 2.943 | 1.703 | 0.009 |
| affine | affine | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.006 |
| affine | homography | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.091 |
| affine | polynomial2 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.044 |
| affine | polynomial3 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.040 |
| affine | tps | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.190 |
| affine | piecewiseAffine | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.189 |
| homography | translation | 6.798 | 11.947 | 15.984 | 9.424 | 6.087 | 0.002 |
| homography | similarity | 3.983 | 6.575 | 7.896 | 5.715 | 3.201 | 0.003 |
| homography | affine | 2.598 | 3.310 | 5.431 | 3.673 | 2.462 | 0.001 |
| homography | homography | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.060 |
| homography | polynomial2 | 0.092 | 0.138 | 0.151 | 0.124 | 0.095 | 0.032 |
| homography | polynomial3 | 0.004 | 0.006 | 0.007 | 0.004 | 0.004 | 0.031 |
| homography | tps | 0.183 | 0.370 | 0.421 | 0.000 | 0.232 | 0.067 |
| homography | piecewiseAffine | 0.491 | 0.849 | 1.124 | 0.000 | 0.835 | 0.079 |
| nonlinear | translation | 4.673 | 7.023 | 8.184 | 5.951 | 3.994 | 0.001 |
| nonlinear | similarity | 4.663 | 7.036 | 8.233 | 5.945 | 3.984 | 0.002 |
| nonlinear | affine | 1.289 | 1.946 | 2.128 | 1.585 | 1.332 | 0.001 |
| nonlinear | homography | 0.961 | 1.503 | 1.581 | 1.230 | 0.937 | 0.077 |
| nonlinear | polynomial2 | 0.561 | 0.754 | 0.813 | 0.496 | 0.632 | 0.028 |
| nonlinear | polynomial3 | 0.014 | 0.020 | 0.024 | 0.005 | 0.011 | 0.028 |
| nonlinear | tps | 0.154 | 0.275 | 0.321 | 0.000 | 0.190 | 0.084 |
| nonlinear | piecewiseAffine | 0.343 | 0.555 | 0.620 | 0.000 | 0.490 | 0.076 |

Key interpretation: affine-family models are exact on an affine truth (residuals at numerical
precision); homography is exact for projective truth; TPS interpolates fit points (Fit RMS 0.000)
and generalizes to the check set; polynomial 3 and TPS are the most accurate nonlinear choices
for the smooth nonlinear fixture, while piecewise affine is local and piecewise linear.

Throughput highlights (full tables in the [benchmark report](advanced-image-registration-benchmarks.md)):

- Model evaluation (nonlinear fixture, 1000 sample points): affine 13.52 Mpt/s forward and
  3.75 Mpt/s inverse; homography 27.04 / 4.96; TPS 2.67 / 0.19; piecewise affine 0.52 / 0.33.
- Inverse-mapped renderer (320×240): affine nearest/bilinear/bicubic 30.24 / 33.24 / 69.53 ms
  (~2.2–2.5 MP/s for nearest/bilinear); homography 29.28 / 35.34 / 68.62 ms; TPS 406.48 /
  403.77 / 437.36 ms (~0.19 MP/s). Affine bilinear at 640×480: 134.20 ms (2.29 MP/s).
- No implicit downscale: limits are output edge 32768 px / 160 MP and source edge 16384 px.

## 5. Gate 7 end-to-end GUI validation

Command: `npx playwright test --reporter=line` (config `playwright.config.ts`, isolated data root
under the OS temp directory, ports 3001/5173). Environment: Chromium via Playwright, 1600×1000
viewport at DPR 2, Node v24.22.3, Windows. **Result: 5 passed (1.6 m), 0 failed, no page errors.**

| Test | Coverage and measured evidence |
| --- | --- |
| T1 workbench | 30 imported pairs (24 fit / 6 check); split navigation `independent` / `sync` zoom propagation and overlay-check preset (switches to Compare with `Comparison mode = overlay` and `Split navigation = overlay`, then returns to Split/sync); independent affine fit `A=[[1.028, -0.026], [0.021, 0.978]]`, `t=(9.2, -6.4)`, residuals ~5e-14 px; LOO RMS ~9.6e-14 px; comparison table rows (Translation 4.248/2.562/3.969, Similarity 2.943/1.703/2.740, Affine 0.000/0.000/0.000); Homography and TPS drafts fit; draft/apply chips, applied summary; reference-frame PNG 320×240 with 72720 opaque interior pixels, 4048 transparent exterior pixels, 0 partial alpha, box exported-vs-reference RGB MAD 7.163 (red 7.711) vs moving-vs-reference 47.760 (red 51.875); schema v2 session save/reload and registered PNG asset provenance `[1.0280, -0.0260, 9.2000, 0.0210, 0.9780, -6.4000]`; optional **Add to Die Viewer** adds the 320×240 registered PNG as a Die Viewer overlay source (`originalFilename` `Gate 7 Affine registered.png`) while the project library asset and originals remain; NCC apply score 0.512 preserves 30 points and `[Applied, Affine]` chips |
| T2 editing | Nudge 1 px / 10 px per side, marker drag delta (31.08, 19.78 px), placement from either pane with native coordinates (100/50 ↔ 95/55 and 150/80 ↔ 155/85, error < 0.75 px), fit behavior (1:1 preserved at 100% after the pending first half; both panes refit to 142% after pair completion), `Esc` semantics (pending → stop placing → clear selection), role change to disabled, delete, undo/redo, reset/revert, search-field input isolation (no shortcut leakage), numeric input stepping, CSV/JSON import errors and 512-point overflow rejection; 32 and 481-point checks |
| T3 compare/display | 7 distinct mode hashes (Overlay, Difference, Side by side, Checkerboard, Swipe, Blink, Before/after); checker cell/swipe position changes; blink transitions: 9 during play, 0 while `B` held, 7 after release; side-by-side static under wheel/pan; filters (grayscale, invert, markers, residuals, grid) change digests; reference-only grid; loupe 132×132; split navigation restored to `sync` |
| T4 settings/localization | Settings tabs EN/RU, preferences persisted via `mmo-chip-preferences` and reset on reload; RU + light theme (`Применённая модель`, `Модель экспорта: Аффинное`); responsive 1366×768 and 1920×1080 with no horizontal overflow and panes in viewport; Photo Stitch regression: 279×200 JPEG (`Gate 7 Mosaic.stitched.jpg`, asset `Gate 7 Mosaic stitched`, `stitch-render` provenance, layout manual, feather 768, outputMaxEdge 32768, scale 1), stitch vs reference MAD 10.959 RGB / 10.623 red |
| T5 manual mode | Toolbar Manual/Auto toggle; classic canvas `registration-manual-canvas` with Overlay/Side-by-side/Difference previews (distinct digests, 2617 vs 2375 colors); numeric transform dx edit + toolbar undo restores `0`; manual control point pair + `Fit transform from points` → `translation`, RMS `0.000 px`, dx 50 dy 30; Save registered copy `Untitled session registered` (320×240 `.registered.png`, legacy base transform provenance); saved session has `alignmentMode: "manual"`, `appliedModel: null`, 1 control point, transform dx 50; switching to Auto restores split workbench with the control point preserved |

Artifacts (13 PNG + metrics): `docs/reports/screenshots/advanced-image-registration/`

- `02-compare-overlay.png`, `02-compare-sideBySide.png`
- `03-compare-difference.png`, `03-compare-checkerboard.png`, `03-compare-swipe.png`,
  `03-compare-blink.png`, `03-compare-beforeAfter.png`
- `04-loupe.png`, `07-settings-ru-light.png`, `08-responsive-1366.png`, `09-responsive-1920.png`,
  `10-reopened.png`, `11-stitch.png`
- `metrics.json`

## 6. Verification runs

| Check | Command | Result |
| --- | --- | --- |
| Frontend typecheck | `npx tsc --noEmit -p frontend/tsconfig.json` | exit 0 |
| E2E/scripts typecheck | `npx tsc --noEmit ... e2e/*.ts playwright.config.ts scripts/registration-e2e-seed.ts` | exit 0 |
| Backend tests (full) | `npm test` (with `JWT_SECRET` and `MMOCHIP_TOKEN` cleared) | 361 tests: 354 pass, 7 skipped, 0 fail |
| Frontend tests (full) | `npm test` (same) | 107 files, 871 tests passed, 0 failed |
| Production build | `npm run build` | backend tsc + frontend Vite build succeeded (only chunk-size warnings) |
| Playwright GUI suite | `npx playwright test --reporter=line` | 5 passed (1.6 m), 0 failed |
| Benchmarks | `npm run registration:bench` | regenerated benchmark report (data above) |

Targeted runs also passed: 9 registration/workspace frontend test files (113 tests) and backend
`imageWorkspaceRegistration`, `imageWorkspace`, `imageRegistration`, `imageStitch` (20 tests).

## 7. Compatibility, limits and known boundaries

- Backward compatibility: schema v1 sessions (opening in Manual mode), legacy similarity
  transform and moving-bounds export, numeric dx/dy/rotation/scale/pivot/flip controls, NCC
  auto-registration, Photo Stitch outputs and provenance, and the 512-control-point limit are
  retained. Legacy `linkedNavigation` in display settings mirrors `splitNavigation = independent`
  (false) or `sync`/`overlay` (true).
- Manual mode uses the legacy base transform for preview/export (`appliedModel` is never set in
  Manual sessions); Auto mode keeps draft/applied model behavior unchanged.
- Export defaults change only for new schema v2 sessions (reference frame 1:1, bilinear,
  transparent, bandRows 128, tileSize 512); v1 sessions keep moving-bounds behavior.
- Pixel distances remain in reference pixels unless the session carries pixel calibration; µm
  conversions appear only when calibration exists.
- Drafts are intentionally not saved; closing/reloading discards them. Stale applied models still
  export with a warning until refitted/reset.
- Benchmark and E2E numbers were measured on a single Windows x64 machine with Chromium; other
  hardware/browsers were not benchmarked in this gate.
- Limits: 512 control points, 32 sources, 100 sessions, 100 history entries, source edge
  16384 px, output edge 32768 px / 160 MP (raised to the Photo Stitch ceiling), Photo Stitch
  output edge 32768 px / 160 MP.
- No push, merge or release was performed; the final commit is local only.

## 8. Reproduce

```powershell
# Dev app (backend 3001, frontend 5173, optional ML sidecar)
Remove-Item Env:JWT_SECRET, Env:MMOCHIP_TOKEN -ErrorAction SilentlyContinue
npm run dev

# Full test suite and build
Remove-Item Env:JWT_SECRET, Env:MMOCHIP_TOKEN -ErrorAction SilentlyContinue
npm test
npm run build

# Synthetic fixtures, benchmarks and GUI E2E
npm run registration:fixtures
npm run registration:bench
npx playwright test --reporter=line
```
