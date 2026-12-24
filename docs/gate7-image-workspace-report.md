# Gate 7 — Image Workspace: Registration + Non-destructive Photo Stitch

Date: 2026-12-24
Branch: `integration/analog-re-wip` (local only, not pushed/merged)
Scope: `/workspace` Registration + Photo Stitch, saved sessions, deterministic automatic
registration, control-point fitting, history/nudge, comparison modes, server-side renderer and
stitch job manager, ZIP session persistence, reproducible measurement tooling.
Deferred: Paint (F043), contributor `StitchPage`/image-only DIE model (F015), RBAC (Gate 9), full
i18n (Gate 8, next commit).

## 1. What ships

- **Route `/workspace`** (lazy-loaded, AuthGate, project required via `?die=` or active session
  `dieId`); grouped under the single TopBar "Images" tab via the shared Images/Workspace subnav,
  hotkey `Shift+7`, `NAV_HOTKEYS["7"] = 9`. Without a
  project the page shows a gate pointing to the Library.
- **Unified mode page**: Registration and Stitch (Paint intentionally not built).
  - Registration: source picker from project/global library, reference/moving roles, numeric
    `dx/dy/rotation/scale/pivot`, flip toggles, nudge buttons, step sizes, fit-to-reference,
    inverse, reset, control-point marker table with Fit, automatic registration trigger,
    comparison Overlay / Side-by-side / Difference, opacity, save session, save registered PNG
    copy into the project library.
  - Stitch: ordered session sources, layout row/col/manual, overlap px, feather px, output max
    edge, background, full-resolution toggle, per-input manual transforms, render job with
    phase/progress/message, cancel, result strip with download and open-library links.
  - Canvas: Inkscape-style transform gizmo on the moving layer (selector frame, 8 uniform scale
    handles anchored on the opposite handle, rotation handle, draggable pivot), wheel zoom,
    double-click fit, middle-mouse or Space+left pan; reference and moving layers,
    control-point markers, stitch preview with result display. Primary drag no longer pans the
    canvas: it edits the selected moving layer in Registration overlay/difference modes.
  - Keyboard: arrows nudge `±1 px`, Shift+arrows `±10 px`, `Ctrl+Z` undo, `Ctrl+Shift+Z`/`Ctrl+Y`
    redo; bounded 100-entry undo/redo history per session.
- **Saved sessions** in `<projectDir>/image-workspace/sessions.json`: sanitized on read/write
  (`ws-<12hex>` ids, max 100 sessions, max 32 sources, control points, transforms normalized),
  full CRUD API; travels in project ZIP (`image-workspace/sessions.json`), validated fail-closed
  on import.
- **Shared pure math** (`shared/src/imageWorkspace.ts`): moving→reference similarity transforms,
  affine matrix/inverse/bounds, control-point fitting (1 pair translation; 2 similarity; 3+
  Procrustes with RMS), angle normalization, stitch config normalization/layout computation,
  limits/constants/defaults, session path helper.
- **Automatic registration** (`backend/src/imageRegistration.ts`): deterministic grayscale NCC
  with translation pyramid, coarse-to-fine angle/scale search, final polish, low-confidence flag,
  per-source decode through `sharp` and shared QOI reader; returns native-resolution transform.
- **Non-destructive renderer** (`backend/src/imageWorkspace.ts`): premultiplied bilinear
  sampling through `T^-1`, transparent/colored canvas creation, registered PNG archive
  `<baseName>.registered.png`, stitched JPEG q90 archive `<session name>.stitched.jpg`, strict
  limits, temp-file cleanup, per-project queue with concurrency 1, bounded in-memory job registry
  (max 50, finished entries pruned after 10 minutes), cooperative cancel between sources.
- **API** under `/api/dies/:dieId/image-workspace`: sessions GET/PUT/DELETE, register POST,
  render POST, stitch POST/GET/DELETE; actual request/response shapes and errors documented in
  `docs/IMAGE_WORKSPACE_DESIGN.md` §7.1.
- **ZIP**: export adds `image-workspace/sessions.json` (validated/rewritten); import extracts the
  exact entry, validates and fails closed; prune/rollback covers the directory; legacy archives
  import unchanged.
- **Reproducible bench**: `testdata/performance/gate7-workspace-bench.mjs` generates deterministic
  PNG fixtures and calls the real registration/stitch modules; outputs to ignored
  `testdata/performance/.out/gate7/`.

## 2. Adapted contributor code vs self-implemented

- **Adapted (concept/workflow from F044 Photo Stitch Editor `stitchRender`)**: non-destructive
  stitch layout/overlap/feather idea, output limits and background fill, server-side job model
  with progress/cancel, and archived project result. Contributor `StitchPage` and image-only DIE
  model rejected (F015), so no contributor UI/file was copied.
- **Self-implemented**: all shared transform/fit/stitch geometry, automatic registration
  algorithm, backend renderer/compositor/job manager, session store/API, ZIP persistence
  integration, `/workspace` page and preview helpers, tests and benchmark script.
- **Not built / deferred**: Image Paint Dialog (F043), region/tiled rendering beyond the
  documented 4096 preview fallback (max edge 16384 sources are supported; explicit
  `fullResolution` within output limits is supported), contributor route structure, Gate 9 RBAC.

## 3. Architecture decisions

- Canvas coordinates follow the existing DIE convention: screen y-down, pixel centres at
  `(i + 0.5, j + 0.5)`; transforms map moving source coordinates into reference/output
  coordinates. Pivot defaults to the moving image centre and is stored numerically.
- Control-point fit pivot is the **moving centroid** (documented and tested), so translation
  solves the centroid mapping exactly and `dx/dy` compose naturally with rotation/scale.
- Automatic registration uses NCC (invariant to mean/variance) without external ML/native
  dependencies, keeping deterministic results and portable builds.
- Stitch row/col feather ramps over `min(featherPx, overlapPx)` on the leading edge of each
  subsequent input; manual layout has no feather and normalizes item transforms.
- Sources larger than 4096 are loaded through an in-memory 4096-edge fallback unless
  `fullResolution` is set; manual item transforms are scaled consistently so layout dimensions
  remain coherent. Output limits are enforced before allocation and again on render.
- Originals are never modified; registration/stitch outputs become new **project-scope** library
  assets. No new DIE, no DIE base image replacement, no electrical/extraction/geometry changes.
- Sessions are project data inside the ZIP; no new WS event or auth/RBAC model was introduced.

## 4. Measured results

Host: Windows `win32 x64`, Node `v24.22.3`, benchmark script
`node --import tsx testdata/performance/gate7-workspace-bench.mjs` (run from repo root; outputs in
`testdata/performance/.out/gate7/summary.json`).

### 4.1 Registration accuracy and timing

Fixture: 640×480 synthetic reference + moving generated as `ref(T(q))`, truth
`dx=+13.4, dy=-7.2, rotationDeg=2.5, scale=1.015`.

| metric | truth | measured (all 5 runs identical) | error |
|---|---|---|---|
| dx (px) | 13.4 | 13.4375 | +0.0375 |
| dy (px) | -7.2 | -7.2500 | -0.0500 |
| rotation (deg) | 2.5 | 2.5 | 0.0 |
| scale | 1.015 | 1.0155 | +0.0005 |
| NCC score | — | 0.99869 | — |

- Determinism: 5/5 runs returned identical numbers; score 0.99869 (> 0.9), not low confidence.
- Elapsed: runs 309, 260, 259, 260, 261 ms → median 260 ms (includes PNG decode/working-scale
  load; `lowConfidence` false).
- Process RSS: ~106.8 MB before → ~134.7 MB after registration (+27.9 MB in this script run).
- Accuracy thresholds in `imageRegistration.test.ts` (translation ≤1 px, rotation ≤0.5°, scale
  ≤0.01) pass by a wide margin.

### 4.2 Stitch timing and memory

| scenario | inputs | output | wall | job | RSS |
|---|---|---|---|---|---|
| two 2048×1536 PNG, row, overlap 0 | texture offset pair | 4096×1536 JPEG q90 | 474 / 408 / 438 ms | 430 / 390 / 399 ms | ~171 MB |
| four 960×720 PNG, row, overlap 24, feather 24 | 4 distinct textures | 3768×720 JPEG q90 | 261 ms | 241 ms | ~178 MB |

- Baseline process RSS before fixtures was ~106.8 MB; after all registration + stitch runs ~170.3 MB
  (total script delta +63.5 MB). `sharp` cache is bounded by its own defaults; the bench uses the
  same modules as production.
- Both stitch runs archived deterministic result assets in the project library; repeated two-input
  runs produced the same 64-hex asset id (dedup within project scope).

## 5. Verification

- `npm test -w backend` with `$env:JWT_SECRET=''`: **345 tests, 338 pass, 7 pre-existing skips,
  0 fail** (~16.3 s); includes `imageRegistration.test.ts` (3/3) and `imageStitch.test.ts` (5/5)
  in the full run.
- `npm test -w frontend`: **95 files / 755 tests pass** (~9.5 s), including the new Gate 7 suite
  (35 tests across `lib/imageWorkspaceMath.test.ts`, `api/imageWorkspace.test.ts`,
  `lib/workspaceHistory.test.ts`, `lib/workspacePreview.test.ts`).
- `npx tsc --noEmit -p frontend/tsconfig.json`: clean.
- `npm run build -w backend`: clean.
- `npm run build -w frontend`: clean; only pre-existing >500 kB chunk-size warnings; `WorkspacePage`
  chunk ~51.3 kB / ~15.2 kB gzip.
- ZIP/session compatibility is covered by the extended `projectIO.test.ts` and workspace session
  API tests in the full backend run; legacy project import checks remain green.
- No existing tests were weakened; no backend/app logic was changed to satisfy new tests.

## 6. Changed files (Gate 7)

- Shared: `shared/src/imageWorkspace.ts` (new), `shared/package.json`.
- Backend: `backend/src/imageRegistration.ts` + `.test.ts` (new), `backend/src/imageWorkspace.ts`
  + `imageStitch.test.ts` (new), `backend/src/api/projectIO.ts`, `backend/src/app.ts`,
  `backend/package.json`.
- Frontend: `frontend/src/routes/WorkspacePage.tsx` (new), `frontend/src/api/imageWorkspace.ts` +
  `.test.ts` (new), `frontend/src/lib/workspacePreview.ts` + `.test.ts` (new),
  `frontend/src/lib/workspaceHistory.ts` + `.test.ts` (new),
  `frontend/src/lib/imageWorkspaceMath.test.ts` (new), `frontend/src/App.tsx`,
  `frontend/src/components/shell/TopBar.tsx`, `frontend/src/lib/hotkeys.ts`.
- Tooling/docs: `testdata/performance/gate7-workspace-bench.mjs` (new),
  `docs/IMAGE_WORKSPACE_DESIGN.md`, `docs/gate7-image-workspace-report.md`,
  `CONTRIBUTOR_INTEGRATION_PLAN.md`.
- Excluded untracked noise: `CONTRIBUTOR_CODE_AUDIT.md`,
  `session-723cae9a-7eac-4c72-a3e4-de078878525f.md`; generated `.out/` remains ignored.

## 7. Limitations

- Automatic registration searches angle `±10°` and scale `0.98..1.02`; larger rotations/scales
  need manual control points or numeric editing. Low-texture images may score low and are flagged
  (`lowConfidence`) rather than auto-applied.
- Stitch manual layout uses explicit numeric item transforms; canvas drag-handle editing currently
  operates on the Registration moving layer (Stitch layout is a separate multi-source placement
  model). The transform model is similarity (uniform scale + rotation + mirror); scale handles
  preserve aspect ratio because the shared transform schema stores one `scale` value.
- Sources larger than 4096 use the scaled fallback by default; `fullResolution` within the output
  limits reads native pixels. Preview canvas is capped at 2048 edge; server render is exact.
- JPEG stitch output is lossy q90 by design; registered copy renders as PNG.
- Paint and Gate 9 RBAC/admin are not part of this gate.

## 8. Rollback

- The Gate 7 commit is self-contained on `integration/analog-re-wip` and was not pushed/merged.
  Revert with `git revert <gate7-commit>`; no data migration was performed. Existing project files
  and legacy ZIPs remain readable without Gate 7. Removing the new `image-workspace/` directory
  in a project drops saved sessions only; image-library assets and DIE data are unaffected.

## 9. Demo / manual acceptance checklist

Capture data and commands use only repo-local tools and the ignored `.out/` directory.

1. Build: `npm run build -w backend` and `npm run build -w frontend`; start the app with
   `$env:JWT_SECRET=''` and existing dev/`desktop` launch scripts. Log in (or use existing dev auth).
2. Open a project (`?die=`/Library → Die), upload two overlapping images in `/images` project
   scope (or global scope), then open `Workspace` (`Shift+7`) with that project.
3. Registration: pick Reference + Move, confirm overlay/side-by-side/difference modes, edit
   numeric dx/dy/rotation/scale/pivot, nudge with arrows/Shift+arrows, press undo/redo
   (`Ctrl+Z` / `Ctrl+Shift+Z`). Add 2–3 control-point pairs, press Fit, verify RMS/transform; press
   Auto-register on the synthetic pair, confirm metrics and low-confidence behavior on blank input.
4. Save session; reload the page and confirm session + roles + transforms survive; Save registered
   copy; verify new project library asset `<baseName>.registered.png` and untouched originals.
5. Stitch: ordered sources, row/col/manual, overlap/feather/max edge/background; Run stitch and
   observe progress; Cancel mid-run and observe `cancelled`; complete a run and open/download the
   stitched JPEG from the result strip.
6. ZIP: export project ZIP with sessions, re-import into a fresh project, confirm session list and
   workspace state; legacy ZIP import still succeeds.
7. Run bench reproducibility: `$env:JWT_SECRET=''; node --import tsx
   testdata/performance/gate7-workspace-bench.mjs` and compare `summary.json` numbers.
8. Visual comparison screenshots for Light/Dark × EN/RU are captured in the Gate 8/final pass
   using the same reproducible demo project; check `/workspace` and `/images` in all four combos.

## 10. Commit

Local commit on `integration/analog-re-wip` (Gate 7), not pushed or merged. Commit hash is recorded
in the final Gate 5–8 report / `git log`.

## 11. Post-Gate-8 GUI follow-up — Inkscape-style layer transform gizmo

Local follow-up on `integration/analog-re-wip` after the Gate 8 language-selector cleanup; not
pushed, merged or counted as Gate 9.

- New pure helper `frontend/src/lib/workspaceTransformGizmo.ts`:
  - geometry: transformed moving-image quad, 8 scale handles, top-centre rotation handle
    (28 CSS px stem), pivot crosshair, all in canvas CSS pixels;
  - hit testing: rotation/pivot first, then corners, then edges, then body;
  - edits: `moveTransformByScreenDelta` (divides by viewport scale, Shift constrains to one axis),
    `rotateTransformByPointer` (pivot-relative, Ctrl/Meta snaps to 15°),
    `scaleTransformToPointer` (uniform scale about the opposite handle anchor),
    `pivotTransformToLocal`/`setTransformPivot` (moves the rotation centre while keeping the
    image stationary), `inverseTransformPoint`;
  - drawing: selector frame, white square scale handles with accent border, rotation stem and
    handle, yellow pivot.
- `frontend/src/routes/WorkspacePage.tsx`: Registration overlay/difference canvas renders the
  gizmo and routes primary drags to layer move/scale/rotate/pivot instead of panning. Each drag
  updates the preview live and pushes one undo history entry on pointerup; mode/role/transform
  changes keep using the existing history paths. Middle-mouse drag or Space+left drag pans in all
  preview modes; wheel zoom and double-click fit remain. Cursor feedback follows handle
  orientation (including mirror flips). Stitch preview and side-by-side mode have no gizmo.
- EN/RU workspace preview hints updated for the new interaction; i18n parity stays at 583 keys
  per language.
- Tests: `frontend/src/lib/workspaceTransformGizmo.test.ts` (9 tests) covers geometry, handle
  anchors, hit-test priority, rotated/flipped cursors, move scaling/axis lock, rotation + snap,
  anchor-preserving scale, pivot stationarity and inverse round-trip.
- Automatic registration: unchanged deterministic server-side grayscale NCC coarse-to-fine
  (8/4/2/1 translation pyramid, coarse angle ±10° in 0.5° steps with uniform scale 0.98–1.02 in
  0.01 steps, half-resolution local refinement, full-resolution polish, lowConfidence threshold
  0.2). Validated only on the synthetic 640×480 fixture (truth dx=13.4, dy=-7.2, rot=2.5°,
  scale=1.015 → measured 13.4375, -7.25, 2.5°, 1.0155, score 0.99869, 5/5 identical, median
  ~260 ms) plus unit tests for determinism/low-confidence/mismatch and QOI/PNG decode; not yet
  validated against real microscope photo pairs.
- Verification after wiring: `npx tsc --noEmit -p frontend/tsconfig.json` clean, frontend tests
  99 files / 774 tests pass, `npm run build -w frontend` clean (pre-existing chunk-size warnings
  only).
- Navigation grouping: `TopBar` now has one `Images` tab matching both `/images` and `/workspace`;
  `ImagesWorkspaceTabs` renders the in-page `Images` / `Workspace` switch on both routes while
  preserving `?die=`. Both routes, `Shift+6`/`Shift+7` and existing links stay unchanged.
