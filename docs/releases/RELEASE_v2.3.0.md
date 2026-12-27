# v2.3.0 — Advanced Image Registration, Manual/Auto Modes and Die Viewer Apply

> **Changes since v2.2.1 (`c190069`).** Workspace → Align is now a full
> landmark-registration workbench with split Reference/Moving navigation,
> global and nonlinear models, diagnostics and exact full-resolution export.
> Output limits now match Photo Stitch, registered results can optionally be
> added to Die Viewer as a non-destructive overlay source, and Auto-fit runs
> after a completed landmark pair instead of jumping on every point.

## Advanced image registration (Workspace → Align)

- **Split Reference / Moving workbench** with native source-pixel control
  points, landmark markers, cursor and zoom chips, and three split-navigation
  modes: `sync`, `independent` and `overlay` (switches to Compare with the
  overlay comparison mode).
- **Control points** with `fit` / `check` / `disabled` roles, editable native
  coordinates, nudge and drag, delete, undo/redo, search/sort/filter,
  continuous pair placement from either pane, and CSV/JSON import with merge
  and the 512-point limit.
- **Global models**: translation, similarity, affine and homography.
  **Nonlinear models**: polynomial 2 and 3, thin-plate spline and piecewise
  affine (Delaunay).
- **Selected spec / fitted draft / applied model** are kept separate, with
  fit/check/LOO diagnostics in reference pixels, residual display, model
  comparison table, `draft stale` / `applied stale` chips and explicit
  apply/revert.
- **Compare view** with seven comparison modes (Overlay, Difference, Side by
  side, Checkerboard, Swipe, Blink, Before/after), display filters, loupe and
  reference-only grid.
- **Manual / Auto alignment modes**: Manual restores the pre-Gate manual
  registration workflow; schema v1 sessions open in Manual mode.
- **Fit behavior**: Auto-fit runs when panes become ready, when the view,
  content, source or session changes, on explicit Fit/1:1 actions, and after a
  completed landmark pair. Placing the pending first half of a pair, individual
  point edits/nudges and layout-only resizes preserve the current pan/zoom.
- **Sessions and export**: schema v2 sessions are persisted with control
  points, display state and applied model metadata. The registered copy is
  rendered server-side through the inverse model to a transparent PNG
  (`*.registered.png`) with provenance, without modifying originals.
- **Raised output limits**: Workspace output now allows up to **32,768 px per
  side and 160 MP** (default max edge 32,768 px), matching the Photo Stitch
  ceiling; source edge remains 16,384 px. Limits are enforced by the backend
  before allocation.
- **Optional Die Viewer apply**: the registered-result banner adds an
  **Add to Die Viewer** / **Добавить в Die Viewer** action that inserts the
  archived registered PNG as a new overlay source
  (`POST /api/dies/:dieId/overlay-images/from-library`). The base image,
  originals and project library asset stay intact.

## Documentation and tests

- English and Russian user guides updated for the new Align modes, limits and
  Die Viewer flow; design documents and the Gate 8 final report refreshed.
- Added registration unit, accuracy, benchmark, backend render/integration and
  Playwright E2E coverage with committed screenshots and `metrics.json`.

## Verification

- `npm test` (with `JWT_SECRET` and `MMOCHIP_TOKEN` cleared): backend 361 tests
  (354 passed, 7 skipped, 0 failed); frontend 107 files / 871 tests passed.
- `cargo test` for the Tauri shell: 26 passed.
- `npm run build`: backend TypeScript and frontend Vite build succeeded.
- `npx playwright test`: 5 passed, 0 failed.
- `npm run desktop:tauri:build:win` and `npm run desktop:tauri:portable`
  completed; Windows artifacts are attached to this release.

## Upgrade notes

- Application, workspace packages, desktop packages, Tauri shell and MCP
  `serverInfo.version` are now **2.3.0**.
- `main` carries the complete integration history; no database migration is
  required. Existing schema v1 workspace registration sessions still open and
  are shown in Manual mode.
- Installers are unsigned; Windows SmartScreen may warn on first run. No
  auto-update or notarization is wired. The portable ZIP expects WebView2
  Runtime to be present.

## Windows assets

- `mmo-chip-a-windows-x64-setup.exe` — NSIS installer (current user, downloads
  WebView2 if missing; unsigned).
- `mmo-chip-a-windows-x64.msi` — MSI installer (unsigned).
- `mmo-chip-a-windows-x64-portable.zip` — extract and run `mmo-chip.exe`.
- `SHA256SUMS.txt` — checksums for the artifacts above.
