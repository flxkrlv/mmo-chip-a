# Gate 4 — Persisted Dark/Light Theme Across CAD Editors (F031)

**Date:** 2026-12-24
**Branch:** `integration/analog-re-wip`
**Scope:** Gate 4 / F031 refinement only — persisted Dark/Light theme applied across every canvas editor, with tests, comparison screenshots and revised acceptance criteria. No push, no merge, no Gate 5 work.
**Status:** Refinement implemented, built, tested and captured; ready for final GUI acceptance. Base F031 is `8d0ee8c`; this refinement is committed locally atop `7f2fb4e` on `integration/analog-re-wip` (not pushed).

## 1. What changed

### 1.1 Base F031 (preserved)

- **Preference:** `siteTheme: "dark" | "light"` in the existing persisted
  preferences store (`frontend/src/state/preferences.ts`), default `"dark"`,
  persisted through existing `partialize` and restored through existing
  migration/merge. Legacy v2 snapshots lacking `siteTheme` hydrate as Dark;
  invalid values fall back to Dark.
- **No-flash theme boot:** inline script in `frontend/index.html` reads the
  persisted theme before paint and toggles `html.dark`; `<html lang="en"
  class="dark">` is the initial document state. `main.tsx` keeps the root class
  in sync with the store and the shared workspace-theme snapshot.
- **Token-only Light palette:** `tokens.css` keeps `:root` as Light and
  `.dark` as the Dark reference override; `color-scheme` is fixed at root.
- **Appearance control:** existing Project Settings dialog in Die Viewer
  exposes Dark/Light buttons with `aria-pressed`, wired to `setSiteTheme`.
  Default remains Dark. No new shell chrome or layout changes.
- **Rejected contributor scope remains rejected:** six themes, JetBrains Mono /
  `@font-face`, AI-style surfaces, new storage/workspace or admin subsystem.

### 1.2 Gate 4 refinement (this pass)

- **One shared theme source for every editor:**
  `frontend/src/lib/workspaceTheme.ts` exposes `WORKSPACE_THEME_TOKENS`, cached
  snapshot, `applyWorkspaceTheme` / `refreshWorkspaceTheme` /
  `getWorkspaceTheme` / `subscribeWorkspaceTheme` / `useWorkspaceTheme` and
  Light/Dark fallback palettes. CSS custom properties in `tokens.css` remain
  the single source of truth; the module reads them once per theme change
  (never per frame or per primitive) and notifies subscribers. `main.tsx`
  applies the snapshot on boot and on every theme change.
- **Chrome vs engineering data split:** `tokens.css` now carries semantic
  editor-chrome tokens (workspace/canvas background, grid minor/major, axes,
  crosshair, selection outline/fill/handles, hover indicator, guides, draft,
  helper chips, data-label backing, snap ring/fill, schematic chrome) with
  separate Light and Dark values. Engineering data colors — micrograph pixels,
  layer/process colors, project/user net and annotation colors, geometry and
  coordinates — never read these tokens and are not modified by a theme switch.
- **Every canvas/editor wired to the shared snapshot:**
  - Die Viewer: `TiledCanvas`, `TiledRenderer`, annotation renderers (cells,
    nets, texts, cell detections), `GridOverlay`, `GuidesOverlay`,
    `RulerOverlay`, `SelectionHandlesOverlay`, `WireDraftOverlay`,
    `PolyDraftOverlay`, `MultiWireOverlay`, `RectDraftOverlay`,
    `FloorplanOverlay`, `FloorplanPolyDraft`, `FloorplanEditHandles`,
    `LibraryCellOverlay`, `AnalogCellOverlay`, `AnalogDeviceHighlights`,
    `SubcircuitHighlightsOverlay`, `RemoteCursorsOverlay`, `snapHalo`,
    `DieViewerUI`, `AssistantPanel`, `DieViewerPage`, plus
    `MLViasLayer` / `PackageOutlineLayer` / `VectorizeLayer`.
  - Cell RE: `CellRECanvas`, `SchematicCanvas`, `LogicSchematicCanvas`,
    `AnalogDeviceLayer`.
  - Merge Cells and Multi-layer Preview: `MergeCanvas`, `MultiLayerPreview`.
  - Analog library previews and schematic editors:
    `InteractiveAnalogSchematic`, `SpiceSchematicPrototype`,
    `lib/schematic/logicSymbols.tsx`, `lib/schematic/netlist.tsx`,
    `NetGraphView` (in-place Cytoscape style update on theme change).
  - IC Package Pin Planner: `IcPackageCanvas`.
  - NetlistDraw / Schematic Canvas: `Netlist2SvgView` uses the existing
    NetlistDraw `theme` API; display styling toggles the `n2s-svg` /
    `n2s-light` class on the rendered SVG without re-running layout.
    `lib/schematic/netlist2svgSkin.ts` names `NETLIST2SVG_DISPLAY_CLASSES`,
    `NETLIST2SVG_EXPORT_CLASS` (always `n2s-light`),
    `NETLIST2SVG_EXPORT_BACKGROUND` (`#ffffff`), `NETLIST2SVG_EXPORT_STYLE`,
    `displaySvgClass` and `buildDisplaySkin`. SVG/PNG export always serializes
    the neutral light skin and never depends on the active display theme;
    electrical data and layout options are untouched. No upstream fork.
  - Waveform Viewer: display theme follows workspace mode; export always uses
    the fixed white `EXPORT_THEME` moved to
    `frontend/src/lib/simulation/waveform/theme.ts`.
- **Adaptive outline/halo/backing instead of filters:** selection
  outline/handles, data-label backing, snap halos and helper chips use
  theme-dependent tokens while preserving source/project colors. No image
  inversion and no global CSS `filter` anywhere in the themed UI.
- **Instant, state-preserving switch:** switching Dark <-> Light updates
  `html.dark`, CSS tokens, the cached snapshot and subscribed canvases in place.
  No page reload, no canvas remount; viewport/zoom, selection, active tool and
  undo/redo state survive. Measured switch time 28 ms (two animation frames).
- **Persisted across restart:** real browser restart on the same Edge profile
  applies persisted Light before first paint (`html` has no `dark`, body
  `rgb(245, 243, 238)`), with no Dark flash.
- **Tests added:**
  - `frontend/src/lib/workspaceTheme.test.ts` — fallback mirror, `html.dark`
    toggle, CSS read/cache, notifier and refresh behaviour.
  - `frontend/src/lib/schematic/netlist2svgSkin.test.ts` — dual display classes,
    fixed power colors, export class/background independent of display mode,
    layout-skin determinism.
  - `frontend/src/lib/simulation/waveform/theme.test.ts` — display themes follow
    workspace mode, export stays white, palettes not mutated.
  - Existing `frontend/src/state/preferences.theme.test.ts` retained (default,
    legacy migration, Light persist/rehydrate, invalid fallback).
- **Harness upgraded:**
  `testdata/performance/capture-theme-shots.mjs` now verifies state-preserving
  runtime switch, no reload, no CSS filters, chrome-token change, engineering
  canvas pixel identity, engineering-data fingerprints (project, annotations,
  analog devices, SPICE config, `/image` and `/tiles/*` response bytes with
  HTTP 200), and persisted theme across a real browser restart. When the data
  root lives under a dot-directory (`.out`), the harness junctions it to a
  temp path before launching the backend so Express `res.sendFile` can serve
  image/tile responses normally (same reason the dist copy already exists).

## 2. Verification evidence

Evidence directories (gitignored local artifacts):
`testdata/performance/.out/theme/`

| Run | Dist | Theme / purpose | Shots | Pages | Result |
|---|---|---|---:|---:|---|
| `dark-final` | `frontend/dist` (final refinement build) | Dark reference | 24 | 24 | Same Dark reference surfaces/tokens; contrast audit records pre-existing Dark deficits (954 failures, min 2.16) |
| `light-after` | `frontend/dist` (final refinement build) | Light + functional checks | 24 | 24 | All contrast checks pass (0 failures on every page, min 4.72); functional 12/12 PASS |

Both runs use the same fixture (`bench-small-0001`), viewport 1440×900, DPR 1,
fresh profile and deterministic seeded theme, so paired Dark/Light screenshots
show identical projects, zoom and state.

Commands:

```powershell
$env:JWT_SECRET=''
node testdata/performance/capture-theme-shots.mjs --dist frontend/dist --theme dark --tag dark-final --out testdata/performance/.out/theme/dark-final
node testdata/performance/capture-theme-shots.mjs --dist frontend/dist --theme light --tag light-after --out testdata/performance/.out/theme/light-after --functional-theme
```

### 2.1 Screenshot coverage (same fixture, 1440×900, DPR 1)

| Section | Dark final | Light after |
|---|---|---|
| Library (list, menu, tile info, folder picker, rename dialog, toast) | 01–06 | 01–06 |
| Die Viewer (canvas, context menu, settings, shortcuts, GDSII Export, multi-layer preview, grid presets, screenshot panel, ERC, AnalogLib) | 10–19 | 10–19 |
| Cell RE (`re-cell`) | 20 | 20 |
| Merge Cells + merge multi-layer preview | 21–22 | 21–22 |
| Analog schematic / Netlist (`analog-netlist`) | 23 | 23 |
| N2N Compare | 24 | 24 |
| Code page (NetlistDraw/code) | 25 | 25 |
| SPICE Simulation | 26 | 26 |
| IC Package Pin Planner | 27 | 27 |

All 24 pages per theme produced PNGs + `audit.json`. Light screenshots confirm
the neutral light CAD environment (compact layout, typography, icons, toolbar,
inspector and navigation unchanged) with engineering canvas colors preserved;
Dark screenshots remain the visual reference. Native `<select>` popups are
OS/browser-rendered; tooltip/hover and multi-user presence states are not
separately screenshot-frozen, they inherit the same tokens and are covered by
component tests.

### 2.2 Contrast audit results (2075 text elements per theme across 24 pages)

- **Light after:** 24/24 pages **0 failures**, overall minimum **4.72**;
  minimums range 4.72–5.39. Lowest views: `viewer-screenshot-panel` 4.72,
  `analog-netlist` 4.72, `n2n-compare` 4.72, `spice-simulation` 4.72,
  `viewer-analog-lib` 4.87, `re-cell` 4.87, merge views 5.03, Library 5.08,
  Viewer 5.39.
- **Dark final:** Dark token values were intentionally left as the existing
  reference, so pre-existing contrast deficits remain documented: 954 failures
  across 24 pages, minimum 2.16. Examples: white `D` avatar on accent
  `rgb(127,178,255)` at 2.16; `--ink3` `rgb(126,122,110)` on dark surfaces at
  4.02 / 3.43; `--muted` `#5a574e` "unused" at 2.39; white N2N label on accent
  at 2.16. These are identical in kind to the pre-F031 reference and are not
  introduced by the refinement.
- Light chrome tokens changed in all checked variables
  (`--canvas-background` `#0c0c08` -> `#f4f2ec`, `--grid-minor`
  `rgba(255,255,255,.04)` -> `rgba(28,28,26,.055)`, `--selection-outline`
  `#f3b351` -> `#9a5b00`, `--schematic-background` `#0c0c08` -> `#f7f5f0`).

### 2.3 Functional checks — 12/12 PASS (`light-after`)

| Check | Result | Evidence |
|---|---|---|
| `legacy_pref_first_paint_dark` | PASS | Legacy v2 prefs without `siteTheme`; first rAF has `html.dark`, body bg `rgb(21, 20, 15)` |
| `legacy_pref_runtime_dark` | PASS | Runtime store keeps Dark; stored legacy JSON preserved/merged |
| `settings_default_dark_pressed` | PASS | Settings Dark `aria-pressed=true`, Light `false` |
| `toggle_to_light_updates_root_and_persists` | PASS | Root class cleared, stored `siteTheme:"light"`, Light pressed, bg `rgb(245, 243, 238)`, ink `#1c1c1a` |
| `light_persists_across_reload_no_dark_flash` | PASS | Reload first rAF already Light (`rgb(245, 243, 238)`) |
| `toggle_back_to_dark_persists` | PASS | Root `dark`, stored `dark` |
| `viewer_theme_tokens_change_engineering_canvas_unchanged` | PASS | Dark/Light root tokens differ; die canvas clip SHA-256 identical in both: `5573c8847d2960349604df4ff72d2e75cecee23c10ba5dbe2d9f0748bcbbd0c3` |
| `viewer_no_global_css_filters` | PASS | Computed `filter: none` on root, body, sections, canvases and images in both themes |
| `viewer_runtime_switch_state_preserved` | PASS | Zoom `91%`, tool `Draw wire (W)`, selected row `VCC4 edges`, undo/redo state, same canvas DOM node and load count `4` before/after |
| `viewer_theme_switch_instant_no_reload` | PASS | Switch measured **28 ms** (under 1000 ms), stored `light`, no reload |
| `viewer_engineering_data_unchanged` | PASS | All endpoints HTTP 200 and identical SHA-256 before/after (see 2.4) |
| `theme_persists_across_browser_restart_no_dark_flash` | PASS | Same Edge profile restarted: first rAF Light (`rgb(245, 243, 238)`), stored `light`, no Dark flash |

### 2.4 Engineering-data invariance

Before and after the runtime Dark -> Light switch:

| Endpoint | Status | Bytes | SHA-256 |
|---|---|---:|---|
| `/api/dies/bench-small-0001` | 200 | 865 | `270045d4e7772b28938381af8a97439e93825bdf58597d903599b1303e69b35d` |
| `/api/dies/bench-small-0001/annotations` | 200 | 25168 | `b858cd44a5647c61def685949a95298aff51b6a6e5fd48d4a6b367548f2eefac` |
| `/api/dies/bench-small-0001/analog-devices` | 200 | 26 | `bcd565f1d2e6506fc0df61c0fe07369757ff4a5e292503dee43b95485183eb20` |
| `/api/dies/bench-small-0001/spice-config` | 200 | 114 | `9fdb6b20e3a4bc1747058d3f43335b24f7863d88f4c43e9c9bfaa903b8444c67` |
| `/api/dies/bench-small-0001/image` | 200 | 202058 | `2092d15a30b149501b0dffb40ae0b8a2fbc751fa64b1d5beffbe3b3345caca38` |
| `/api/dies/bench-small-0001/tiles/2/0/0` | 200 | 17762 | `d70325f9ee81f953a30cc10f6cb7aba763caf772dbd4904350c72913a4e1e42b` |

Micrograph pixels, project annotations, process/user colors, geometry,
coordinates, extraction config and SPICE config are unchanged. NetlistDraw
export params are fixed to the light skin/`#ffffff`; waveform export uses the
fixed white theme; N2N/ERC/GDSII code paths were not modified by theme work.

### 2.5 Build, tests and performance

- `npx vitest run src/lib/workspaceTheme.test.ts src/state/preferences.theme.test.ts src/lib/schematic/netlist2svgSkin.test.ts src/lib/simulation/waveform/theme.test.ts`: 4 files / 7 tests passed.
- `npm test` (frontend): **89 files / 704 tests passed**.
- `$env:JWT_SECRET=''; npm test` (backend): **320 tests, 313 pass, 7 pre-existing skips, 0 fail**.
- `npm run build` (frontend): production build clean (`tsc --noEmit && vite build`); only the pre-existing large-chunk warning (`spiceWorker` etc.) remains.
- No performance regression observed: theme snapshot is cached and refreshed only
  on theme change (no per-frame/per-primitive `getComputedStyle`); switch is
  28 ms; production bundle asset set unchanged in kind.

## 3. Changed files (refinement commit atop `7f2fb4e`)

Theme infrastructure and tokens:

- `frontend/src/lib/workspaceTheme.ts` (new) — shared cached theme snapshot,
  token map, fallbacks, subscription/hooks.
- `frontend/src/styles/tokens.css` — semantic workspace/canvas/schematic
  chrome tokens for Light and Dark; engineering data tokens untouched.
- `frontend/src/main.tsx` — apply/refresh workspace theme snapshot on boot and
  store changes.

Canvas/editor components:

- Die Viewer/renderer: `frontend/src/components/dieViewer/AnalogCellOverlay.tsx`,
  `AnalogDeviceHighlights.tsx`, `AssistantPanel.tsx`, `DieViewerUI.tsx`,
  `FloorplanEditHandles.tsx`, `FloorplanOverlay.tsx`,
  `FloorplanPolyDraft.tsx`, `GridOverlay.tsx`, `GuidesOverlay.tsx`,
  `LibraryCellOverlay.tsx`, `MultiWireOverlay.tsx`, `PolyDraftOverlay.tsx`,
  `RectDraftOverlay.tsx`, `RemoteCursorsOverlay.tsx`, `RulerOverlay.tsx`,
  `SelectionHandlesOverlay.tsx`, `SubcircuitHighlightsOverlay.tsx`,
  `WireDraftOverlay.tsx`, `snapHalo.ts`; `frontend/src/renderer/TiledCanvas.tsx`,
  `TiledRenderer.ts`, `annotations/cellDetections.ts`,
  `annotations/dieAnnotations.ts`, `annotations/nets.ts`,
  `annotations/texts.ts`, `layers/MLViasLayer.ts`,
  `layers/PackageOutlineLayer.ts`, `layers/VectorizeLayer.ts`;
  `frontend/src/routes/DieViewerPage.tsx`.
- Cell RE: `frontend/src/components/cellRE/AnalogDeviceLayer.tsx`,
  `CellRECanvas.tsx`, `LogicSchematicCanvas.tsx`, `SchematicCanvas.tsx`.
- Merge/Preview: `frontend/src/components/mergeCells/MergeCanvas.tsx`,
  `frontend/src/components/preview/MultiLayerPreview.tsx`.
- Schematics/NetlistDraw/graph: `frontend/src/components/netlist/InteractiveAnalogSchematic.tsx`,
  `NetGraphView.tsx`, `Netlist2SvgView.tsx`, `SpiceSchematicPrototype.tsx`,
  `frontend/src/lib/schematic/logicSymbols.tsx`, `netlist.tsx`,
  `netlist2svgSkin.ts`.
- IC Package: `frontend/src/components/ic-package/IcPackageCanvas.tsx`.
- Waveform: `frontend/src/components/simulation/WaveformViewer.tsx`,
  `frontend/src/lib/simulation/waveform/theme.ts`.

Tests and harness:

- `frontend/src/lib/workspaceTheme.test.ts` (new)
- `frontend/src/lib/schematic/netlist2svgSkin.test.ts` (new)
- `frontend/src/lib/simulation/waveform/theme.test.ts` (new)
- `frontend/src/state/preferences.theme.test.ts` (retained)
- `testdata/performance/capture-theme-shots.mjs` — runtime switch/data
  fingerprint/restart checks and dot-directory data-root junction.

Docs:

- `docs/reports/gate4-theme-report.md` (this file)
- `docs/archive/CONTRIBUTOR_INTEGRATION_PLAN.md` — Gate 4 status/results updated.

## 4. Acceptance criteria (updated — replaces byte-identical canvas requirement)

Gate 4 is accepted when all of the following hold for the final build:

1. **Engineering data unchanged:** micrographs, project data, process/user
   colors, geometry, coordinates, extraction, ERC, N2N and GDSII outputs are
   unchanged by the theme. Functional fingerprint before/after switch matches
   byte-for-byte; the die engineering canvas pixels are identical across
   Dark/Light; NetlistDraw export and waveform export remain fixed light/white
   independent of display theme.
2. **Chrome contrast correct:** Light passes contrast audit on all 24 audited
   pages with 0 failures (min 4.72). Dark remains the default visual reference;
   its pre-existing deficits are documented above and unchanged in kind.
3. **No performance regression:** shared cached theme snapshot (no per-frame /
   per-primitive `getComputedStyle`); production build and existing performance
   behavior remain green.
4. **Instant, state-preserving switch:** switching Dark <-> Light is immediate
   (28 ms measured, no reload), preserves viewport/zoom, selection, active
   tool and undo/redo state, and keeps the same canvas DOM nodes.
5. **Persisted theme across restart:** theme selection persists across reload
   and real browser restart on the same profile, applied before first paint
   with no Dark flash in Light mode.
6. **No global filters/inversion:** no global CSS filters, no image inversion;
   adaptive outline/halo/backing only.

## 5. Deliberate exclusions / notes

- Only Dark/Light on existing CAD tokens; contributor's 6 themes, font
  families/@font-face/JetBrains Mono and AI-style surfaces remain rejected.
- Dark token values were not changed; pre-existing Dark contrast deficits are
  documented, identical in kind before/after the refinement. Light has no
  contrast failures on audited views.
- Native `<select>` dropdown popups are browser/OS-rendered; closed controls
  are audited and readable.
- Engineering canvas/micrograph/overlay colors and schematic/waveform data
  colors are intentionally theme-invariant; only chrome/helper/selection
  tokens adapt so Light reads on dark micrographs without changing data.
- Appearance toggle stays in the existing Project Settings dialog; Library
  displays the persisted theme without new shell chrome.
- Tooltip/hover and multi-user presence-strip states are not separately
  screenshot-frozen; they inherit the shared tokens and existing tests.
- Gate 5 (Stitch/Paint research) not started; no code for it added.
