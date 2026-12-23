# Gate 4 — Minimal Light/Dark Theme Report (F031)

**Date:** 2026-12-23
**Branch:** `integration/analog-re-wip`
**Scope:** Gate 4 / F031 only — minimal persisted Light/Dark UI theme on existing CAD tokens. No Gate 5 work.
**Status:** Implemented, built, functionally verified, ready for acceptance. Committed locally as `8d0ee8c` (Gate 4/F031) on `integration/analog-re-wip`; not pushed.

## 1. What changed

- **Preference:** `siteTheme: "dark" | "light"` added to the existing persisted
  preferences store (`frontend/src/state/preferences.ts`), default `"dark"`,
  persisted through existing `partialize` and restored through existing
  migration/merge. No version bump required: old v2 snapshots lacking
  `siteTheme` hydrate as Dark; any non-`"light"` runtime value falls back to
  Dark. Setter `setSiteTheme` is exposed on the existing store.
- **No-flash theme boot:** inline script in `frontend/index.html` reads
  `localStorage["mmo-chip-preferences"].state.siteTheme` before paint and
  toggles `html.dark` (`theme !== "light"`), defaulting to Dark on parse errors;
  `<html lang="en" class="dark">` is the initial document state. `main.tsx`
  keeps `document.documentElement.classList.toggle("dark", ...)` in sync with
  the store runtime subscriber.
- **Root theme class:** theme moved to root `<html>` so every component, portal,
  popover, dialog and popup inherits one theme state. Removed hardcoded
  `className="dark"` wrappers/strings across AppShell, ErrorBoundary, LoginPage,
  DieViewerPage, ShortcutsPanel, SettingsPanel, CellTypePopover,
  NetlistSettingsPanel, Dialog, FolderPicker, McpAskPrompt, Menu, Toast,
  ErcPanel, GdsExportDialog, SettingsPopover, AssistantPanel and related
  popovers.
- **Token-only Light palette:** existing `tokens.css`/`global.css` token set
  reused; `:root` is light, `.dark` overrides the same variable names. Fixed
  `color-scheme` at root (`light`/`dark`) and removed fixed `color-scheme: dark`
  from base form controls.
- **Legacy compatibility aliases added under `:root`** so hardcoded components
  keep resolving through tokens: `--fg/--ink0`, `--ink4`, `--bg0`, `--bg1`,
  `--bg2`, `--surface`, `--border/--line/--rule`, `--bad/--danger/--red/--errFg`,
  `--okFg`, `--err-bg`, `--warn-bg`, `--font-mono`, `--ring-delay`;
  `--accentFg/--accentInk` with `.dark { --accentInk: #0c1626; }`.
- **Light readability tuning** (contrast audit driven, Light only):
  - `--ink3`: `#8a877f` → `#6b675f`
  - `--muted`: `#b4b1a7` → `#706c64`
  - `--warn`: `#8a6a2a` → `#7e6125`
  - added `--canvas-text: #ece8de` and `--canvas-muted: #a6a297` for
    dark-engineering-canvas text that stays on dark canvas in both themes;
    `.dark { --canvas-muted: var(--ink3); }`
- **Active ghost button fix:** `html:not(.dark) .btn.ghost.on` uses ink
  background + white text so active ghost buttons (notably Waveforms) stay
  visible in Light; Dark reference rule unchanged.
- **Hardcoded UI surfaces tokenised where required:** `NetRenamePopover`,
  `ViaColorPopover`, `ScreenshotPanel`, `FloorplanRegionPopover`, `ThumbCard`
  TileInfoPanel, `PinListPanel`, `LVSComparePanel`, `SpiceSimulationPage` MCP
  agent, `SpiceRunCard`, `AssistantPanel` Vision layer, `RECellPage` active tab
  (`--canvas-text`), `MergeCanvas` placeholder (`--canvas-muted`).
- **Appearance control:** `SettingsPanel` (existing Project Settings dialog,
  available from Die Viewer) gains an Appearance section with Dark and Light
  buttons wired to `setSiteTheme`, `aria-pressed` state, and a note that
  canvas/annotation colors are unchanged. Default remains Dark.
- **Explicitly untouched:** canvas/image rendering, micrographs, layer/net/cell/
  overlay/accent engineering colors, schematic/waveform canvas canvases, modal
  backdrops, evidence image letterbox, merge/preview tinted overlays, layout,
  typography, icon set, toolbar/inspector/navigation structure, spacing, and
  all project data/storage. No new storage/workspace, no admin subsystem, no
  contributor code copied into `contributor/`.

## 2. Verification evidence

Evidence directory (gitignored local artifacts):
`testdata/performance/.out/theme/`

| Run | Dist | Theme / purpose | Shots | Pages | Result |
|---|---|---|---:|---:|---|
| `dark-before` | `testdata/performance/.out/dist-dark-before` (pre-F031 build) | Dark before | 24 | 24 | Reference capture; audit recorded pre-existing Dark contrast deficits |
| `dark-after` | `frontend/dist` (final F031 build) | Dark after + functional theme checks | 24 | 24 | UI surfaces unchanged; same pre-existing Dark deficits; functional 7/7 PASS |
| `light-after` | `frontend/dist` (final F031 build) | Light after + functional theme checks | 24 | 24 | All contrast checks pass (0 failures on every page); functional 7/7 PASS |

Harness: `testdata/performance/capture-theme-shots.mjs` (co-authored for this
gate, drives headless Edge at 1440×900, DPR 1, fresh profile, seeds/verifies
preferences and captures same-state screenshots). Commands:

```powershell
$env:JWT_SECRET=''
node testdata/performance/capture-theme-shots.mjs --dist testdata/performance/.out/dist-dark-before --theme dark --out testdata/performance/.out/theme/dark-before --tag dark-before
node testdata/performance/capture-theme-shots.mjs --dist frontend/dist --theme dark --out testdata/performance/.out/theme/dark-after --tag dark-after --functional-theme
node testdata/performance/capture-theme-shots.mjs --dist frontend/dist --theme light --out testdata/performance/.out/theme/light-after --tag light-after --functional-theme
```

### 2.1 Screenshot coverage (same fixture `bench-small-0001`, 1440×900, DPR1)

| Section | Dark before | Dark after | Light after |
|---|---|---|---|
| Library (list, menu, tile info, folder picker, rename dialog, toast) | 01–06 | 01–06 | 01–06 |
| Die Viewer (canvas, context menu, settings, shortcuts, GDSII Export, multi-layer preview, grid presets, screenshot panel, ERC, AnalogLib) | 10–19 | 10–19 | 10–19 |
| Cell RE (`re-cell`) | 20 | 20 | 20 |
| Merge Cells + merge multi-layer preview | 21–22 | 21–22 | 21–22 |
| Analog schematic / Netlist (`analog-netlist`) | 23 | 23 | 23 |
| N2N Compare | 24 | 24 | 24 |
| Code page (NetlistDraw/code) | 25 | 25 | 25 |
| SPICE Simulation | 26 | 26 | 26 |
| IC Package Pin Planner | 27 | 27 | 27 |

All three runs produced 24 PNGs + `audit.json`. Visual inspection of Light
screenshots confirmed CAD layout/fonts/icons/toolbar/inspector/navigation
unchanged, Light surfaces readable, and engineering canvas colors preserved.
The audit also exercises context menus, dialogs, notifications/toasts,
inspector rows, toolbar buttons, numeric fields, settings controls and tile info
popovers. Native `<select>` popup rendering is OS/browser-controlled; tooltip/
hover states and the multi-user presence strip with remote peers were not
separately frozen as screenshots, they inherit the same UI tokens and are
covered by the existing online-users/component tests.

### 2.2 Contrast audit results

- **Light after:** 24/24 pages **0 failures**. Overall minimum contrast ratio
  **4.72**; per-page minimums 4.72–5.39 (checked elements per page 40–179).
  Examples of minimum-ratio views: `viewer-screenshot-panel` 4.72, `re-cell`
  4.87, `viewer-analog-lib` 4.87, `spice-simulation` 4.72, `n2n-compare` 4.72;
  Library views 5.08; Viewer views 5.39.
- **Dark before vs Dark after:** both have identical pre-existing deficits,
  **945 failures across 24 pages**, minimum 2.16, because Dark tokens were
  intentionally left unchanged to preserve the Dark visual reference. Examples:
  white `D` avatar on accent `rgb(127,178,255)` at 2.16; dark `--ink3`
  `rgb(126,122,110)` on dark surfaces (`#1c1b16`) at 4.02 / on `#2a2823` at
  3.43; `--muted` `#5a574e` "unused" at 2.39; white N2N label on accent at
  2.16. These are pre-existing and not introduced by F031; fixing them would
  alter the current Dark reference and was intentionally left out of this
  minimal theme scope.
- **Dark-before body background note:** pre-F031 dist applied `.dark` on
  interior wrappers, so old `html` had no class and `body` computed background
  was light `rgb(245, 243, 238)`; final F031 puts `.dark` on `<html>` so the
  body/root transition is `rgb(21, 20, 15)` in Dark and `rgb(245, 243, 238)` in
  Light. This removes any light edge/flash behind the app while preserving all
  Dark UI surface tokens and visuals.

### 2.3 Functional theme checks — 7/7 PASS on both final Dark and Light runs

From `audit.json` `functional.checks`:

| Check | Result | Evidence |
|---|---|---|
| `legacy_pref_first_paint_dark` | PASS | Legacy v2 prefs without `siteTheme`; first rAF has `html.dark`, body bg `rgb(21, 20, 15)` |
| `legacy_pref_runtime_dark` | PASS | Runtime store keeps Dark; stored legacy JSON preserved/merged |
| `settings_default_dark_pressed` | PASS | Settings Dark button `aria-pressed=true`, Light `false` |
| `toggle_to_light_updates_root_and_persists` | PASS | Root class cleared, stored `siteTheme:"light"`, Light button pressed, bg `rgb(245, 243, 238)`, ink `#1c1c1a` |
| `light_persists_across_reload_no_dark_flash` | PASS | Reload first rAF already Light (`rgb(245, 243, 238)`), no Dark first frame |
| `toggle_back_to_dark_persists` | PASS | Root `dark`, stored `"dark"` |
| `viewer_canvas_identical_dark_vs_light` | PASS | Viewer canvas clip SHA-256 identical in Dark and Light: `d1c8b786488b76417b53095ce6289dcf16c6bd9292ee9792327031e56cbf5a21` |

Unit test added: `frontend/src/state/preferences.theme.test.ts` covers default
Dark, legacy prefs missing `siteTheme` hydrating Dark, Light persistence,
rehydrating saved Light after cleared store, and invalid values falling back to
Dark.

### 2.4 Build and test status

- `npx tsc --noEmit -p frontend/tsconfig.json`: clean.
- `npm run build --workspace frontend`: production build succeeded
  (`✓ built in 13.63s`); `index` entry 99.52 kB (gzip 34.03 kB); lazy chunks
  emitted; only the pre-existing large-chunk warning (`spiceWorker` etc.) remains.
- `npm test -w frontend`: 86 files / 698 tests passed (including the new theme
  test).
- `npm test -w backend`: 320 tests, 313 pass, 7 pre-existing skips, 0 fail.
- `npm run build -w backend`: clean.

## 3. Changed files (F031)

Runtime/source files:

- `frontend/index.html` — prepaint theme script, root `lang="en" class="dark"`.
- `frontend/src/main.tsx` — runtime root `.dark` synchronization/subscription.
- `frontend/src/state/preferences.ts` — `siteTheme` default/persist/setter.
- `frontend/src/styles/tokens.css` — light/dark token blocks, legacy aliases,
  canvas text/muted tokens, contrast-tuned light values.
- `frontend/src/styles/global.css` — root theme selectors, `color-scheme`,
  active light ghost button rule.
- `frontend/src/components/dieViewer/SettingsPanel.tsx` — Appearance Dark/Light
  control wired to `setSiteTheme`.
- Theme class cleanup in: `AppShell.tsx`, `TopBar.tsx`, `DieViewerPage.tsx`,
  `LoginPage.tsx`, `Dialog.tsx`, `ErrorBoundary.tsx`, `McpAskPrompt.tsx`,
  `Menu.tsx`, `Toast.tsx`, `AssistantPanel.tsx`, `CellTypePopover.tsx`,
  `CommentPopover.tsx`, `ErcPanel.tsx`, `FloorplanRegionPopover.tsx`,
  `GdsExportDialog.tsx`, `NetRenamePopover.tsx`, `OutlineTree.tsx`,
  `ScreenshotPanel.tsx`, `SettingsPopover.tsx`, `ShortcutsPanel.tsx`,
  `SpiceRunCard.tsx`, `ViaColorPopover.tsx`, `PinListPanel.tsx`,
  `FolderPicker.tsx`, `ThumbCard.tsx`, `LVSComparePanel.tsx`,
  `NetlistSettingsPanel.tsx`, `SpiceSimulationPage.tsx`.
- Tokenised canvas-adjacent UI text: `RECellPage.tsx`, `MergeCanvas.tsx`.
- New unit test: `frontend/src/state/preferences.theme.test.ts`.
- Capture/audit harness: `testdata/performance/capture-theme-shots.mjs`.

Docs:

- `docs/gate4-theme-report.md` (this file).
- `docs/gate3-final-report.md`, `CONTRIBUTOR_INTEGRATION_PLAN.md` updated for
  Gate 3–4 status.

## 4. Limitations / deliberate exclusions

- Only Dark/Light on existing CAD tokens; contributor's 6 themes, font
  families/@font-face/JetBrains Mono and AI-style surfaces remain rejected.
- Dark token values were not changed; the pre-existing Dark contrast deficits
  above remain (documented, identical before/after). Light has no contrast
  failures on audited views.
- Native `<select>` dropdown popups are rendered by the browser/OS and cannot
  be styled via CSS tokens; their closed controls are audited and readable.
- Engineering canvas/micrograph/overlay colors and schematic/waveform canvases
  are intentionally theme-invariant; only dark-canvas text tokens were added so
  Light still reads on the dark engineering canvas.
- Appearance toggle lives in the existing Project Settings dialog (Die Viewer);
  Library displays the persisted theme and has no new shell control to keep
  layout/toolbar unchanged.
- Tooltip/hover and multi-user presence-strip states were not separately
  screenshot-frozen; they use the same shared tokens and existing online-users
  logic.
- Gate 5 (Stitch/Paint research) not started; no code for it added.
