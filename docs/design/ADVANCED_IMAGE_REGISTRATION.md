# Advanced Image Registration — Design (Gate 0)

Status: implementation plan and coordinate/session contract for the Workspace → Align upgrade.
This document is the source of truth for conventions, ownership and regression boundaries.

## 1. Scope

The upgrade extends the existing Workspace → Align tab without replacing Photo Stitch or the
Gate 7 NCC auto-registration:

- BigWarp-style landmark placement on split Reference and Moving views, with native source
  pixel coordinates shown everywhere.
- Global models: translation, similarity, affine and homography.
- Nonlinear models: polynomial 2, polynomial 3, thin-plate spline (TPS) and piecewise affine
  (Delaunay triangulation).
- Explicit separation of the **selected** model, a **fitted draft**, and the **applied**
  model. Diagnostics always evaluate the applied model.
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
- `RegistrationModelSpec`: kind + options (`allowReflection`, `tpsSmoothing`, `piecewiseClamp`,
  `piecewiseAllowFlip`).
- `RegistrationModel`: discriminated union with fitted parameters in native coordinates.
  - translation: `tx, ty`.
  - similarity: 2×3 matrix with constrained form plus `reflection` flag.
  - affine: `a,b,c,d,e,f`.
  - homography: 8 normalized coefficients, `h8 = 1`.
  - polynomial 2/3: normalized center/scale plus coefficient vectors for x and y.
  - TPS: landmark coordinates, affine part and weights, radial basis `U(r) = r² log r`
    (`U(0) = 0`), regularization λ added to the kernel diagonal.
  - piecewise affine: Delaunay vertices in moving space and one affine matrix per triangle.
- Fit functions use only points whose role is `fit` and return structured errors for rank
  deficiency, too few points, collinear/degenerate configurations and non-finite data.
- Shared evaluation and inversion:
  - direct inverse for affine and homography;
  - per-triangle inverse for piecewise affine (with extrapolation fallback);
  - damped Newton refinement for polynomial and TPS, seeded with the nearest available model
    (translation/affine) or the nearest landmark, with bounded iterations and convergence check.
- Diagnostics: per-point residual vector, RMSE, mean, median, max, P95, separate fit and
  check (validation) RMSE, optional leave-one-out CV RMSE, local scale/Jacobian, foldover
  signs, extrapolation fraction and warnings. Intentional reflection is reported as a
  reflection, not a foldover.

### 3.2 Session schema version 2

`sessions.json` keeps `version: 1` at file level for backward compatibility. Sessions gain an
optional `schemaVersion: 2` and optional fields:

- `controlPoints[].role`: `fit | check | disabled` (missing means `fit`).
- `registration.selectedModel`: selected spec.
- `registration.appliedModel`: applied fitted model + fit metadata (`fitPointIds`, `rms`,
  `fittedAt`, stale detection data).
- `registration.display`: comparison mode, blend, checker cell size, swipe position, blink
  interval, grayscale/invert, grid/residuals/markers, linked navigation, loupe.
- `exportConfig`: `referenceFrame`, interpolation, band/tile size, strip/background policy.
- `provenance` on saved outputs is recorded in the Image Library asset metadata.

Sanitizers accept unknown JSON, cap 512 control points, validate IDs, drop non-finite values and
default missing fields. Schema version 1 sessions load with the legacy similarity transform,
`selectedModel = similarity`, `appliedModel = null`, all points role `fit`, and legacy moving-
bounds export so existing saved sessions and the Gate 7 render test behave identically.

### 3.3 Preview pipeline

- The browser keeps separate Reference and Moving viewports with independent fit/zoom-at-cursor/
  pan/1:1 and optional linked navigation. Markers are drawn from native coordinates through
  the viewport transform.
- For the base similarity transform, preview and lazy tiles continue to use canvas transforms.
- For applied/fitted global affine, homography, polynomial, TPS or piecewise affine models, a
  module Web Worker renders the moving preview into a reference-frame RGBA bitmap by inverse
  mapping through the shared math module. Tiles remain the detail layer for the base image;
  the worker bitmap supplies the deformed preview at preview resolution.
- A bounded LRU/cache keys worker results by source identity, model fingerprint and preview
  resolution. If workers are unavailable the same pure renderer runs omitted/chunked on the
  main thread.
- Comparison modes: overlay, difference, side-by-side, checkerboard (adjustable cell size),
  swipe, blink/hold, before/after, grayscale and invert are display-only.

### 3.4 Export pipeline (`backend/src/imageWorkspace.ts` + `backend/src/registrationRender.ts`)

- `appliedModel` wins when present; otherwise the legacy `session.transform` is used, so no
  transform + landmark model is ever applied twice.
- New schema version 2 sessions default to `referenceFrame` export: output dimensions are the
  reference source's native dimensions (1:1, no silent downscale), transparent outside the
  moving image, and the model is inverted per output pixel.
- Moving-bounds export remains available in export settings and is required for schema v1
  sessions and tests.
- Interpolation: nearest, bilinear (premultiplied alpha) and optional bicubic (Catmull-Rom,
  clamped, premultiplied). Processing is banded (configurable rows) and supports cancellation
  checks; limits remain output edge 8192 px / 64 MP and source edge 16384 px.
- Failed inversion (outside domain without extrapolation or non-convergence) yields transparent
  output pixels, never an opaque background.
- The saved PNG is archived to the project library and carries provenance metadata: source
  asset ids, session id/name, model kind/parameters summary, export settings and dimensions.

### 3.5 NCC and legacy compatibility

- Gate 7 auto-registration endpoints and numeric transforms stay intact.
- NCC result application updates only the base similarity transform, never deletes or rewrites
  landmarks. A fitted/applied landmark model is kept separate and can be reset (“Reset
  correction”) or replaced. Stale warnings appear when landmarks change after a fit/apply.
- Existing Align controls (numeric dx/dy/rotation/scale/pivot, flips, reset, invert, fit to
  reference, nudge, gizmo, auto-register) remain available in a compact base-transform section.
- Photo Stitch code, layouts, job manager and tests are not changed except shared session
  sanitization that must preserve them.

## 4. UI layout

- Toolbar: mode switch, saved sessions, name, save/delete/new, undo/redo.
- Registration workspace:
  - left app column remains the library/source picker;
  - split viewport area: Reference (left) and Moving (right), each with fit / 1:1 / zoom readout,
    cursor native coordinates and optional linked navigation; optional loupe; comparison modes
    rendered as split overlays in a dedicated comparison view;
  - right collapsible panel sections: Model & Fit, Control Points table (sortable, collapsible,
    editable, role selector, visibility, nudge, CSV/JSON import/export), Diagnostics and grid,
    Base transform & NCC, Export.
- Pair placement: click a point in either viewport; the pending half is shown and `Esc` cancels
  it. The second click creates a native-coordinate pair. Markers support select, drag, hover,
  delete, nudge and undo/redo. Keyboard shortcuts are ignored while typing in inputs.
- Diagnostics are shown on the comparison preview (deformation grid and residual vectors) and
  as stats/warnings; compare-models table runs fit over fit-role points and reports fit/check
  RMSE and failure reasons.

## 5. Limits and tests

- Retain 512 control-point storage limit, 32 sources, 100 sessions, 100 history entries.
- Synthetic fixtures: deterministic IC-like images with known affine, homography and nonlinear
  ground-truth displacement fields, plus noise/outlier points.
- Unit tests: every model fit/apply/invert round trip, rank/degenerate error cases, TPS
  regularization, Delaunay/foldover/extrapolation, diagnostics stats and LOO, renderer pixel
  accuracy/transparency/interpolation, session sanitize/round-trip old/new, provenance.
- GUI Playwright scenario: 20+ pairs, zoom/pan, drag/delete/undo/redo, check points, Affine/
  Homography/TPS, comparison modes, grid, PNG export, save/reopen, exported PNG check,
  themes/languages, Photo Stitch regression, screenshots.
- Benchmarks: model fit/inversion and renderer throughput recorded in the final report.

## 6. Gate plan

- Gate 0: this design document.
- Gate 1: shared registration math + unit tests.
- Gate 2: session schema + backend exact renderer + provenance + tests.
- Gate 3: worker/preview engine + comparison rendering.
- Gate 4: registration workbench UI (markers, split viewports, table, models, diagnostics).
- Gate 5: i18n, themes, responsive polish, keyboard/a11y.
- Gate 6: synthetic fixtures, accuracy and benchmark tooling.
- Gate 7: GUI end-to-end validation, screenshots, regression checks.
- Gate 8: docs, user guides, final report, local run URL, final commit.
