# v2.1.0 — Image Workspace, Settings Sync, i18n & Theme

> **Changes since v2.0 (`b705cfe`).** The image workflow is now a first-class
> part of the app: an image library, Photo Stitch and Align in the Workspace
> tab, and a shared layer-transform gizmo. Settings became tabbed and
> synchronised, the UI gained persisted Light/Dark themes and EN/RU
> localization, and Die Viewer / RE Cell received a round of interaction and
> export improvements.

## Image library and Workspace

- New **Images** page with an image library, composite preview, DIE/ZIP
  integration and per-project image management.
- **Workspace** tab with **Photo Stitch** and **Align**:
  - Photo Stitch places up to 32 sources automatically, by filename pattern or
    by list order, refines translations and exports a JPEG mosaic (up to
    32,768 px per side and 160 MP) into the project library.
  - Automatic registration uses normalized mutual information for robust layer
    auto-registration; tiled zoom detail and full-turn (0–360°) / scale
    (0.5–2.0×) search are supported.
  - Non-destructive stitching and saved registered PNG copies keep the
    originals untouched; control points, NCC alignment and a transform editor
    are available for manual refinement.
- Canvas **transform gizmo** for moving a layer directly in the workspace.
- **Images** and **Workspace** are grouped under one navigation tab.

## Die Viewer and RE Cell

- **Double-click a cell** to open it in RE Cell; **Ctrl/Cmd+double-click** a
  cell (or right-click → **Change cell type**) opens the cell-type picker.
- Press-and-hold on a net now selects and fits the whole net after **500 ms**;
  the progress ring fills within the shorter hold.
- RE Cell shares multi-layer preview, composites overlay layers and fits the
  selected cell with its surroundings.
- Circle and text tools with explicit transforms; GDSII export gained adaptive
  geometry and native `TEXT` elements.
- Ruler draft readout, configurable ruler color, DPR-scaled ruler overlay, grid
  snapping, scale calibration and a visible grid overlay.
- Deterministic net label placement with collision slots.
- Layout-independent hotkeys via physical key codes work on non-Latin keyboard
  layouts.
- Multi-layer preview, ERC, N2N and GDSII export additions.
- BMP import support and hardened overlay-tile handling.

## UI, settings and localization

- Persisted **Light/Dark** CAD theme extended across all canvas editors;
  browser scrollbars follow the app palette.
- Lightweight **EN/RU localization** with a language selector in Settings.
- Tabbed Settings UI with tiered settings sync and project/settings
  export/import v2.
- Numeric field widgets and compatible small UX fixes.
- Global settings and canvas interaction fixes.

## Collaboration and realtime

- Presence strip and ephemeral remote cursors on the die canvas.
- WebSocket `clientId` echo suppression, debounced invalidation and revision
  adoption.
- Annotation revision ETag / `304` responses and broadcast of analog layer
  writes.

## Performance and reliability

- Async Brotli/gzip HTTP compression and a static LRU cache.
- Lazy-loaded frontend routes and vendor chunk splitting.
- Stabilised backend tests with reproducible project fixtures.

## Documentation

- README (EN and RU) rewritten and synced; previous feature screenshots
  restored.
- New bilingual user guide (`docs/user-guide.md`, `docs/user-guide.ru.md`).
- Analog device detection and MOS detection docs aligned with the current
  extractor implementation.
- Release notes for v2.1.0 added.

## Upgrade notes

- `main` is the default branch and carries the integration history previously
  developed on `integration/analog-re-wip` and `analog-re-wip`.
- Application, workspace packages, desktop package and the MCP server version
  (`serverInfo.version`) are now **2.1.0**.
- Node.js 20.18+ (20.x), 22.x or 24.16+ is required for running from source;
  Windows Node 24.0–24.15 has a Vite proxy crash fixed in 24.16.
- Desktop binaries are not included in this release: build locally with
  `npm run desktop:build:win` / `npm run desktop:build:linux`, or run the
  `desktop` workflow by manual dispatch / `desktop-v*` tag.
