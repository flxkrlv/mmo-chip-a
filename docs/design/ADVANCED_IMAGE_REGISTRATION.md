# Advanced Image Registration — Design (Gate 0)

Status: implemented design and coordinate/session contract for the Workspace → Align upgrade
(Gates 0–8 complete; see [the final report](../reports/advanced-image-registration-report.md)).
This document is the source of truth for conventions, ownership and regression boundaries.

## 1. Scope

The upgrade extends the existing Workspace → Align tab without replacing Photo Stitch or the
Gate 7 NCC auto-registration:

- BigWarp-style landmark placement on split Reference and Moving views, with native source
  pixel coordinates shown everywhere.
- Global models: translation, similarity, affine and homography.
- Nonlinear models: polynomial 2, polynomial 3, thin-plate spline (TPS) and piecewise affine
  (Delaunay triangulation).
- A **selected** model spec, a **fitted draft** and an **applied** model are tracked separately.
  Preview/diagnostics use a non-stale draft, otherwise the applied model, otherwise the legacy
  base similarity; export always uses the applied model (or the legacy base similarity when no
  model is applied) and never a draft or only the selected model.
- Real export: server-side inverse mapping of the full-resolution moving image into the
  reference frame, with pixel interpolation, transparent outside pixels, banded processing and
  no implicit downscale.
- Extended session schema (schema version 2) that stores models, parameters, control-point
  roles, display settings and export settings while still loading schema version 1 sessions.
- Localized EN/RU UI, light/dark theme support, compact layout at 1366×768 and 1920×1080.

Non-goals: editing original library assets, changing DIE project structure, replacing stitch, or
server-side GPU processing.

## 2. Coordinate and pixel contract (unchanged)

- All landmarks are stored in **native source-image pixel coordinates**.
- Pixel `i` covers the continuous interval `[i, i+1]`; its centre is `(i + 0.5, j + 0.5)`.
- Moving → reference model functions map a point in moving native coordinates to reference
  native coordinates. Reference coordinates are the target frame.
- Viewports are display-only: `screen = native * viewport.scale + offset`. Viewport, canvas and
  preview/deformed coordinates are never persisted as landmarks.
- Screen coordinates use y-down orientation. Positive rotation is clockwise in screen space.
- The legacy similarity transform remains:
  `T(p) = pivot + scale * R(rot) * flip * (p - pivot) + (dx, dy)`.
- Sampling: for output pixel `(ox, oy)`, sample at continuous reference position
  `(ox + 0.5, oy + 0.5)`, invert the model to moving continuous coordinates `(mx, my)`, and
  convert to array coordinates `(mx - 0.5, my - 0.5)` before interpolation. This is the same
  convention used by the Gate 7 compositor and NCC registration.

## 3. Architecture

### 3.1 Shared pure math (`shared/src/registration.ts`)

Used by the browser worker, browser synchronous fallback, statistics and backend renderer.
No DOM/node dependencies.

Data types:

- `RegistrationModelKind`: `translation | similarity | affine | homography | polynomial2 |
  polynomial3 | tps | piecewiseAffine`.
- `RegistrationModelSpec`: kind + options (`allowReflection`, `tpsSmoothing`, `piecewiseClamp`).
- `RegistrationModel`: discriminated union with fitted parameters in native coordinates.
  - translation: `tx, ty`.
  - similarity: 2×3 constrained rotation/scale matrix with `reflection` flag.
  - affine: `a,b,c,d,e,f` (least-squares normal equations, two independent 3-parameter rows).
  - homography: 8 normalized DLT coefficients (`h8 = 1`) solved after Hartley-style
    normalization with a rank check.
  - polynomial 2/3: normalized center/scale plus coefficient vectors for x and y, fitted with
    a normalized Vandermonde system and rank check.
  - TPS: landmark coordinates, affine part and weights, radial basis `U(r) = r² log r`
    (`U(0) = 0`), optional smoothing λ added to the kernel diagonal.
  - piecewise affine: Delaunay vertices in moving space and one affine matrix per triangle.
- Fit functions use only points whose role is `fit` and return structured errors for rank
  deficiency, too few points, collinear/degenerate configurations and non-finite data.
- Shared evaluation and inversion:
  - direct inverse for affine and homography;
  - per-triangle inverse for piecewise affine (with optional extrapolation or clamping outside
    the control hull);
  - damped Newton refinement for polynomial and TPS, seeded with the nearest available model
    (translation/affine) or the nearest landmark, with bounded iterations and convergence check.
- Diagnostics: per-point residual vector (mapped position vs reference position), RMSE, mean,
  median, max, P95, separate fit and check (validation) RMSE, optional leave-one-out CV RMSE,
  local scale/Jacobian, foldover signs, extrapolation fraction and warnings. Intentional
  reflection is reported as a reflection, not a foldover. Distances are shown in reference
  pixels, with µm conversions only when pixel calibration is present in the session.
- Resolution of the active preview/diagnostics model: a non-stale draft wins; a stale draft is
  skipped (with a stale warning) so it is never previewed; otherwise `appliedModel` is used even
  when stale (with an applied-stale warning); otherwise the legacy base similarity is used.
  Export/`Export model` ignores drafts and selected specs: `appliedModel` if present, else the
  legacy base similarity.

### 3.2 Session schema version 2

`sessions.json` keeps `version: 1` at file level for backward compatibility. Sessions gain an
optional `schemaVersion: 2` (new sessions write `2`) and optional fields:

- `alignmentMode`: `manual | auto` (optional). New schema v2 sessions and new drafts write and
  open in `auto`; schema v1 sessions without the field load in `manual` so their legacy
  single-canvas workflow stays intact. Switching modes preserves control points, display
  settings and export configuration; in `manual` mode `registration.appliedModel` is saved as
  `null` and the legacy `session.transform` is previewed/exported, while `registration.selectedModel`,
  `registration.display` and `exportConfig` are retained.
- `controlPoints[].role`: `fit | check | disabled` (missing means `fit`).
- `registration.selectedModel`: selected spec (`kind`, `allowReflection`, `tpsSmoothing`,
  `piecewiseClamp`).
- `registration.appliedModel`: applied fitted model + fit metadata (`spec`, `model`,
  `fitPointIds`, `fitPointCount`, `fitRms`, `checkRms`, `checkPointCount`, `signature`,
  `fittedAt`). A fitted draft is transient UI state and is never saved.
- `registration.display`: comparison mode, blend, checker cell size, swipe position, blink
  interval, grayscale/invert, markers/residuals/grid visibility, split navigation, loupe,
  grid columns and grid rows. `splitNavigation` is `sync | independent | overlay`; legacy
  `linkedNavigation` is kept in sync (`false` only for `independent`) and a missing field
  normalizes to `sync` (or `independent` when an older payload has `linkedNavigation: false`).
- `exportConfig`: `frame` (`reference | movingBounds`), `interpolation`
  (`nearest | bilinear | bicubic`), `bandRows`, `tileSize`, `background` (`transparent` or a
  custom `#rrggbb` colour).
- `provenance` on saved outputs is recorded in the Image Library asset metadata:
  `kind` (`registration-render` or `stitch-render`), `createdAt`, `sourceAssetIds`,
  `sessionId`/`sessionName`, `referenceAssetId`/`movingAssetId`, `modelKind`,
  `modelSummary` (`[a, b, tx, c, d, ty]` for affine-family models), `modelParameters`
  (normalized spec and fit/check metadata, or stitch layout/feather/scale), `exportFrame`,
  `interpolation`, `width`, `height` and `rendererVersion: 2`.

Sanitizers accept unknown JSON, cap 512 control points, validate IDs, drop non-finite values and
default missing fields. New schema version 2 sessions default to reference-frame 1:1 export
(`frame: "reference"`, bilinear, transparent background, `bandRows: 128`, `tileSize: 512`) and
the display defaults (overlay, blend 0.5, checker 32 px, swipe 0.5, blink 700 ms, residuals and
markers on, split navigation `sync`, grid off with 12×8 samples, loupe off). Schema version 1
sessions load with the legacy similarity transform, `selectedModel = similarity`,
`appliedModel = null`, all points role `fit`, and legacy moving-bounds export so existing saved
sessions and the Gate 7 render test behave identically. Undo/redo history stores snapshots of
`{ controlPoints, appliedModel }` (max 100 past/future entries); drafts are not history entries,
and applying a model pushes the prior snapshot. `Use` in the compare-models table only patches
the selected spec.

### 3.3 Preview pipeline

- The browser keeps separate Reference and Moving viewports with fit/zoom-at-cursor/pan/1:1 and
  three split-navigation modes: `sync` (full synchronization of scale + X/Y offsets: pan, wheel,
  fit and 1:1 apply the active pane viewport to the other pane), `independent` (each pane
  navigates alone) and `overlay` (switches to Compare with the overlay comparison mode and the
  blend slider as a transparent overlay check). Markers are drawn from native coordinates through
  the viewport transform; cursor and zoom chips report native reference pixels and percentage.
  Auto-fit runs when panes first become ready, when the view/content/source/session changes,
  on explicit fit actions, and immediately after a pair placement completes. Layout-only
  resizes, individual point edits/nudges and placing the first half of a pair preserve the
  current pan/zoom (so the view does not jump while marking points).
- The toolbar **Manual / Auto** switch selects the alignment surface. **Auto** is the advanced
  split/compare workbench described above. **Manual** restores the classic pre-workbench
  single-canvas registration: overlay/side-by-side/difference previews with a moving-opacity
  blend slider, transform gizmo (drag move, scale, rotate and pivot handles), numeric
  dx/dy/rotation/scale/pivot/flip fields, up to 512 numeric control-point pairs with
  **Fit transform from points**, the NCC **Auto-align** panel, and **Save registered copy**.
  Manual transform edits push one history entry per drag/edit and share undo/redo with the
  workspace toolbar; the canvas also supports pan/zoom (`Space`+drag, wheel, fit view).
- For the base similarity transform, preview and lazy tiles continue to use canvas transforms.
- For fitted/applied global affine, homography, polynomial, TPS or piecewise affine models, a
  module Web Worker renders the moving preview into a reference-frame RGBA bitmap by inverse
  mapping through the shared math module. Tiles remain the detail layer for the base image;
  the worker bitmap supplies the deformed preview at preview resolution. A bounded LRU/cache
  keys worker results by source identity, model fingerprint and preview resolution. If workers
  are unavailable the same pure renderer runs on the main thread.
- Comparison modes (display-only): overlay (adjustable blend), difference, side-by-side,
  checkerboard (adjustable cell size), swipe (adjustable divider, draggable), blink (adjustable
  interval, hold `B` on the focused canvas to freeze the after phase), and before/after, plus
  grayscale and invert filters. Side-by-side ignores wheel zoom and drag pan.
- Diagnostics overlays: deformation grid (reference pane only in split view; configurable
  columns/rows) and residual vectors, toggleable with marker visibility. A 132×132 CSS px
  loupe appears over the hovered pane while enabled. The split centre displays one pane at a
  time or both panes; compare renders the selected comparison mode over the full preview.
- Blink, comparison and display settings are persisted inside the session's `registration.display`
  for new sessions; local preference storage only holds language/theme preferences.

### 3.4 Export pipeline (`backend/src/imageWorkspace.ts` + `backend/src/registrationRender.ts`)

- The export model is `appliedModel` when present; otherwise the legacy `session.transform` is
  used, so no transform + landmark model is ever applied twice. Selected specs and fitted
  drafts are never exported; the panel warns when a draft is not applied or when the applied
  model is stale, naming the effective export model.
- New schema version 2 sessions default to reference-frame export: output dimensions are the
  reference source's native dimensions (1:1, no silent downscale), transparent outside the
  moving image, and the model is inverted per output pixel.
- Moving-bounds export remains selectable in export settings and is required for schema v1
  sessions and existing tests.
- Interpolation: nearest, bilinear (premultiplied alpha) and bicubic (Catmull-Rom, clamped,
  premultiplied). Processing is banded (`bandRows`, default 128) and supports cancellation
  checks; `tileSize` (default 512) is saved for tiled preview/export consumers. Limits are
  output edge 32768 px / 160 MP and source edge 16384 px (no implicit downscale).
- Failed inversion (outside domain without extrapolation or non-convergence) yields transparent
  output pixels, never an opaque background. Tiled/banded processing never silently reduces
  output dimensions.
- The saved PNG is archived to the project library (`<session name> registered`, original
  filename derived from the moving source with `.registered.png`) with the provenance metadata
  described in §3.2. Originals are never modified.
- The result banner offers an optional **Add to Die Viewer** action for registered PNG results:
  it calls the existing `/api/dies/:dieId/overlay-images/from-library` route to import the
  archived result as a new tiled overlay source for Die Viewer. This is non-destructive — the
  base image, overlay sources and library originals stay untouched.
- In `manual` alignment mode the export uses only the legacy base similarity transform
  (`registration.appliedModel = null`), while `Auto` uses `appliedModel` when present and falls
  back to the legacy transform otherwise. **Apply** only updates the registration session
  preview/diagnostics/export model; it never overwrites source images or the Die Viewer.

### 3.5 NCC and legacy compatibility

- Gate 7 NCC auto-registration endpoints and numeric transforms stay intact.
- NCC result application updates only the base similarity transform (`session.transform`),
  never deletes or rewrites landmarks, and does not clear `selectedModel` or `appliedModel`.
  A fitted/applied landmark model is kept separate and can be reset (“Reset correction”) or
  reverted (“Revert to base”). Stale warnings appear when fit-role points change after a
  fit/apply.
- Existing Align controls (numeric dx/dy/rotation/scale/pivot, flips, reset, invert, fit to
  reference, nudge, gizmo, auto-register) remain available in a compact collapsible
  base-transform section in Auto mode and as the restored classic manual surface in Manual mode.
- Manual mode keeps the exact pre-Gate-4 registration behavior (single canvas, overlay/sxs/diff,
  gizmo, numeric panel, control-point list + fit, NCC panel, output/save copy) alongside the
  automatic workbench; switching modes carries control points, display/export settings and
  selected/export models across without losing work.
- Photo Stitch code, layouts, job manager and tests are unchanged except shared session
  sanitization that preserves them; stitching still archives a JPEG with `stitch-render`
  provenance.

## 4. UI layout

- Toolbar: mode switch, **Manual / Auto** alignment-mode group (Align mode), saved sessions, name,
  save/delete/new, undo/redo.
- Registration workspace:
  - left app column remains the library/source picker;
  - centre split viewport area: Reference (left) and Moving (right), each with fit / zoom-at-
    cursor / pan / 1:1 / percentage / cursor native coordinates; split navigation select
    (**Linked full sync**, **Independent**, **Overlay check**), loupe, reference-only deformation
    grid and residual vectors; centre toolbar switches Split/Compare, comparison mode and
    mode-specific numeric controls (blend, checker cell, swipe position, blink interval);
  - in the Auto mode right sidebar, **Display** exposes the split-navigation select instead of the
    legacy linked-panes checkbox;
  - Manual mode renders the classic single canvas (overlay / side-by-side / difference, blend
    slider, fit view, zoom %, transform gizmo) and right sidebar with sections Transform (moving
    to reference), Control Points (numeric pairs + fit from points), Automatic Alignment (NCC)
    and Output (save registered copy).
  - comparison view renders overlay, difference, side-by-side, checkerboard, swipe, blink and
    before/after plus display-only grayscale/invert;
  - right collapsible panel sections (DOM order): Model & Fit (model selector, Fit / Calculate,
    draft/apply/discard, applied summary, reset/revert), Control Points (collapsible table with
    editable native ref/move coordinates, role selector, visibility, search, role filter, sort,
    nudge side Ref/Move, delete, CSV/JSON import/export, pair placement), Diagnostics
    (RMSE/mean/median/max/P95, Fit RMS, Check RMS, fit/check/disabled counts, calibration note,
    optional LOO, stale/applied warnings, grid/residual toggles, warnings, Compare models table
    with `Use`), Display, Base transform, Automatic alignment (NCC), Output (frame,
    interpolation, band rows, tile size, background, size estimate, export model, save button).
- Pair placement: click **Add pair**, then place one half from either pane and the other half
  from the opposite pane; placement stays active for continuous pair creation. The pending
  half is shown as a warning chip. `Esc` first cancels a pending half, then stops placing, then
  clears selection. Markers support select, drag (and push a pre-drag history snapshot),
  hover, delete, role change, visibility, nudge 1 px / Shift 10 px (selected Ref or Move side),
  and undo/redo; edits are grouped per focus session.
- Diagnostics are shown on the split reference/compare preview (deformation grid and residual
  vectors) and as stats/warnings; the compare-models table runs every built-in model over
  fit-role points and reports fit/check RMSE and failure reasons. Leave-one-out CV is optional.
- Settings → Appearance provides language (EN/RU) and theme (Dark/Light) persisted in
  `mmo-chip-preferences`; Russian workspace labels, compact responsive layout at 1366×768 and
  1920×1080, focus-visible canvas ring, and keyboard shortcuts ignored while typing in inputs,
  selects or dialogs.

## 5. Limits and tests

- Retain 512 control-point storage limit, 32 sources, 100 sessions, 100 history entries.
- Synthetic fixtures: deterministic IC-like images with known affine, homography and nonlinear
  ground-truth displacement fields, plus noise/outlier points, generated by
  `npm run registration:fixtures` into `dist/registration-fixtures/` (320×240 PNGs + 30-point
  JSON/CSV landmarks with fit/check roles; affine truth `A = [[1.028, -0.026], [0.021, 0.978]]`,
  `t = (9.2, -6.4)`).
- Unit tests: every model fit/apply/invert round trip, rank/degenerate error cases, TPS
  regularization, Delaunay/foldover/extrapolation, diagnostics stats and LOO, renderer pixel
  accuracy/transparency/interpolation, session sanitize/round-trip old/new, provenance.
- GUI Playwright scenario (`npm run registration:e2e`, config `playwright.config.ts`, suite
  `e2e/registration.spec.ts`, isolated seeder `scripts/registration-e2e-seed.ts`): fresh
  backend/frontend servers, 30 imported pairs, split zoom-at-cursor/pan/fit/1:1 and all three
  split navigation modes (sync, independent, overlay check), drag/delete/role/nudge/placement/
  undo/redo, fit/apply Affine/Homography/TPS, diagnostics and compare models vs independent LSQ
  oracle (`e2e/registration-analysis.ts`), all seven comparison modes, blink/hold B, filters,
  grid, loupe, session save/reload, NCC preserving points + applied model, server PNG export
  checked against independent inverse mapping (alpha, exterior/interior, RGB/red MAD), settings
  tabs, RU + light theme, responsive 1366×768/1920×1080, Photo Stitch JPEG regression, and T5
  Manual mode (classic canvas, preview modes, numeric transform + undo, control-point fit,
  registered copy, schema save and Auto round-trip preserving control points). Artifacts: 13
  screenshots and `metrics.json` under
  `docs/reports/screenshots/advanced-image-registration/`.
- Benchmarks: `npm run registration:bench` writes
  [`advanced-image-registration-benchmarks.md`](../reports/advanced-image-registration-benchmarks.md)
  (model fit/inversion and renderer throughput recorded in the final report).

## 6. Gate plan

- Gate 0: this design document. (complete)
- Gate 1: shared registration math + unit tests. (complete)
- Gate 2: session schema + backend exact renderer + provenance + tests. (complete)
- Gate 3: worker/preview engine + comparison rendering. (complete)
- Gate 4: registration workbench UI (markers, split viewports, table, models, diagnostics). (complete)
- Gate 5: i18n, themes, responsive polish, keyboard/a11y. (complete)
- Gate 6: synthetic fixtures, accuracy and benchmark tooling. (complete)
- Gate 7: GUI end-to-end validation, screenshots, regression checks. (complete)
- Gate 8: docs, user guides, final report, local run URL, final commit. (complete)
