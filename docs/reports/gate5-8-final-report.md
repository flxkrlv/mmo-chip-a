# Gate 5–8 Final Report (Local Build, Pre-Gate 9)

Date: 2026-12-24
Branch: `integration/analog-re-wip` (local commits only; never pushed or merged)
Baseline accepted/pushed through Gate 4: `f2c6b5e`
Stop point: Gate 9 (Multi-user Administration / RBAC) has **not** been started.

## 1. Commit map

| Gate | Package | Commit | Report |
|---|---|---|---|
| Gate 5 | Settings architecture, tiered sync/ETag/409/WS, export/import v2, tabbed Settings UI | `d3403cb` | `docs/reports/gate5-settings-report.md` |
| Gate 6 | Image Library (global/project), composite preview, DIE/ZIP compatibility, `/images` UI | `1fc818d` | `docs/reports/gate6-image-library-report.md` |
| Gate 7 | Image Workspace: Registration + non-destructive Photo Stitch, sessions, jobs, benchmark | `4cadf0f` | `docs/reports/gate7-image-workspace-report.md` |
| Gate 8 | Lightweight in-house EN/RU i18n, persistence, settings export/import, visual verification | `fb3b18f` | `docs/reports/gate8-i18n-report.md` |

All four are separate commits on `integration/analog-re-wip`; this final report is a separate
docs-only commit on the same branch. Untracked audit/session noise
(`CONTRIBUTOR_CODE_AUDIT.md`, `session-723cae9a-7eac-4c72-a3e4-de078878525f.md`) and generated
`testdata/performance/.out/` artifacts were excluded from every commit.

## 2. Features shipped

### Gate 5 — Settings
- Five-tier model in `shared/src/settings.ts`: Global (8 keys), Project (13: grid + colors),
  User (88), User×Project (15 per-die maps), Session (3 in-memory only). Secrets
  (`llmProvider.apiKey`) and machine-local paths (`ngspicePath`) classified.
- Backend routes for all four persisted tiers (`GET/PUT /api/global-settings`,
  `/api/user-settings`, `/api/dies/:dieId/project-settings`,
  `/api/dies/:dieId/user-project-settings`) with `{rev, updatedAt, updatedBy, settings}`,
  weak ETag `W/"rev-N"`, `If-None-Match` → 304, stale `If-Match`/`baseRev` → 409,
  tier allowlist, payload size limits, secret stripping.
- WS events for global/user/project/userProject settings with origin client filtering and
  userId scoping; frontend `SettingsSync` with 600 ms debounce, serialized saves,
  server-wins on load/WS/409, per-die userProject slices.
- User settings export/import v2 (`mca-settings`) with group selection, preview statuses
  (`valid`/`invalid`/`unknown`/`excluded-tier`/`secret`/`machinePath`/`session`), partial
  apply, per-group/all personal resets; accepts legacy contributor v1, zustand and raw shapes.
- `SettingsPanel` tabbed modal: General, Appearance, Editor, Hotkeys, Project, Import/Export.

### Gate 6 — Image Library
- Project and global scoped image library with SHA-256 asset IDs (bare 64-hex of original
  bytes), scope-isolated dedup, untouched originals, lazy cached thumbnails (JPEG ≤320) and
  previews (JPEG ≤1024), format sniffing by content (PNG/JPEG/WebP/TIFF/QOI/BMP), BMP→PNG
  normalisation.
- Collections (built-in `all` + custom), search, format/collection filters, sorting
  (name/createdAt/size/width/height), limit/offset pagination, PATCH rename/membership,
  usage/dependency check with `409 dependency_in_use`, safe delete, public thumbnail/preview/
  original GETs while list/upload/mutations remain auth-protected.
- Composite DIE preview (`GET /api/dies/:id/image` and card thumbnails) with deterministic
  overlay visibility order, bounded canvas union, cache key over all source metadata and
  invalidation/pruning of stale previews; overlay-from-library import; DIE import archives base
  original into project library.
- ZIP export/import carries `settings.json` and `image-library/index.json` + original assets;
  strict validation/fail-closed/rollback; legacy projects and ZIPs still import unchanged.
- `/images` route (`Shift+6`) with scope switch, filters/sort/pagination, multi-file/drag-drop
  upload, card grid, detail modal, delete/usage display, collection management.
- Die Viewer `ImageLibraryPickerDialog` in Overlay Layers; `ThumbCard` shows composite preview
  and WS presence viewer badge.

### Gate 7 — Image Workspace
- `/workspace` route (`Shift+7`, project required) with Registration and Photo Stitch modes;
  replaces the rejected image-only DIE / contributor `StitchPage` architecture.
- Shared transform math (`shared/src/imageWorkspace.ts`): `T(p) = pivot + scale * R(rot) *
  (p - pivot) + (dx, dy)`, pixel-centre convention, invert/normalize/bounds, control-point
  similarity/Procrustes fit (`fitTransformFromControlPoints`).
- Registration UI: source roles, reference/moving pickers, numeric dx/dy/rotation/scale/pivot,
  flip X/Y, reset, inverse, fit-to-reference, nudge buttons + arrows (1 px / Shift 10 px),
  control points (add/remove/edit/fit with RMS), deterministic NCC auto-registration with
  score/low-confidence result, comparison modes Overlay/Side-by-side/Difference, opacity;
  undo/redo history and saved sessions (`image-workspace/sessions.json`, ZIP-persisted).
- Post-Gate-8 GUI follow-up: Inkscape-style canvas transform gizmo on the selected moving layer
  (selector frame, 8 uniform scale handles with opposite-anchor scaling, rotation handle,
  draggable pivot, Shift axis lock, Ctrl/Meta 15° rotation snap); primary drag edits the layer,
  canvas pan is middle-mouse or Space+left; one undo entry per drag; helper tests and EN/RU
  hints updated.
- Post-Gate-8 navigation grouping: one `Images` TopBar tab matches both `/images` and
  `/workspace`; shared `ImagesWorkspaceTabs` subnav switches between them while preserving
  `?die=`. Both route paths, `Shift+6`/`Shift+7`, and existing deep links remain valid.
- Server-side non-destructive renderer for registered PNG copy and Photo Stitch job manager
  (premultiplied bilinear sampling, row/column/manual placement, overlap/feather/max edge/
  background, progress phases, cancellation, bounded working-set fallback, `fullResolution`
  opt-in). Originals never modified; results archived into project image library.
- Reproducible benchmark `testdata/performance/gate7-workspace-bench.mjs`.

### Gate 8 — i18n
- Zero-dependency in-house runtime (`frontend/src/i18n/index.ts`, `useI18n.ts`):
  8 namespaces, 583 leaf keys per language with exact EN/RU parity and no empty values;
  typed `TranslationKey`, `{{name}}` interpolation, `Intl.PluralRules` plural variants,
  active→English→key fallback with recorded missing keys, `checkDictionaryParity`,
  runtime `registerLanguage`/`resetRegisteredLanguages`, `applyLanguageToDocument`.
- `language` in user settings tier (`appearance` enum `["en","ru"]`), default `en`, persisted
  and rehydrated, invalid values fall back to `en`, export/import v2 round-trip.
- `LanguageSelect` driven by the language registry, wired into Settings → Appearance only
  (not duplicated in TopBar or Login).
- Translated shell, login, dialogs/toasts/MCP prompt, Library, Images, SettingsPanel (all
  six tabs), WorkspacePage (Registration + Stitch), pluralized counts (`images`, `chips`).

## 3. Contributor code: adapted vs self-implemented vs rejected/deferred

| Category | Items | Notes |
|---|---|---|
| **Adapted contributor ideas/code** | F009–F013 (settings tiers, global/project/user settings, overlay/WS settings), F032 (existing preference infrastructure), F044 (Photo Stitch editor concept) | Settings work was rewritten into the unified `shared/src/settings.ts` tier model and existing preference/API architecture, not copied wholesale; F032's existing prefs kept compatible. F044 was accepted only as a non-destructive server-side Stitch inside the current base-image + overlay DIE model; contributor `StitchPage` and image-only DIE data model were not transplanted. |
| **Self-implemented for this repo** | Image Library backend/API/UI/ZIP integration, composite DIE preview and cache invalidation, `/images` page, ThumbCard composite + presence badge, Image Workspace route/UI/sessions, NCC registration, stitch job manager and renderer, workspace benchmark, EN/RU i18n runtime/dictionaries/persistence/language picker, visual capture pass | Implemented against current `DieRecord`/`DieAnnotations`/overlay/tile/annotation APIs; no contributor binary needed. |
| **Rejected (not carried over)** | F004–F008 auth/ACL/backup/JWT changes, F014 `data/projects` flat layout, F015 image-only DIE/base-image model, F034 fixed 40000×40000 work area, plus other Rejected rows in `docs/archive/CONTRIBUTOR_INTEGRATION_PLAN.md` | Preserved current data model, DIE identity and electrical/extraction/UUID/annotation semantics. |
| **Deferred / not started** | F043 Paint dialog; F035–F037 free-form analog conductor tools; F042 overlay transform/crop + tile retry tweaks; F020–F023 ML sidecar work; F026–F028 desktop helper scripts; F041/F046/F047 remaining UI polish; Gate 9 RBAC/admin; remaining English-only i18n reference subpanels (`ShortcutsPanel` `SHORTCUT_GROUPS`, `SheetRConfigPanel`, `CapDensityConfigPanel`) | None block Gates 5–8. Gate 9 is the explicit stop point requested. |

## 4. Architecture decisions

- **Settings as tiers, not one blob:** shared key lists/classifiers drive backend allowlists,
  frontend registry, export filtering and sync; secrets/machine paths never leave the machine.
- **Image library beside DIE, not replacing it:** assets are content-addressed originals with
  derived thumbnails/previews; DIE keeps its base + overlay model. Project library travels in
  ZIP; global library is local to the data root; cross-scope isolation avoids accidental
  cross-project deletion.
- **Deterministic previews:** DIE composite cache key includes every contributing source's
  identity/mtime/size/format plus preview policy version; stale previews pruned after a
  successful render.
- **Non-destructive Workspace:** registration and stitch read originals and emit new library
  assets; session state lives in project `image-workspace/sessions.json` and ZIP; transform
  math is shared between browser preview and Node renderers.
- **Lightweight i18n:** no i18next/react-i18next dependency; JSON dictionaries are imported by
  TypeScript and checked by a runtime parity test. Extensible via `registerLanguage`; English
  remains the fallback and the validation source for typed keys.
- **No API/CLI/MCP or engineering-data contract changes:** all new behavior is additive
  routes/pages/fields; existing extraction, ERC, N2N, GDSII, netlist and annotation semantics
  untouched. No mandatory data migration.

## 5. Verification and regression results

Final verification run at the end of Gate 8, re-run after the post-Gate-8 GUI follow-up
(transform gizmo + Settings-only language selector; backend unchanged):

| Check | Command | Result |
|---|---|---|
| TypeScript (frontend) | `npx tsc --noEmit -p frontend/tsconfig.json` | clean |
| Frontend tests | `npm test -w frontend` | **99 files / 774 tests pass** |
| Backend tests | `$env:JWT_SECRET=''; npm test -w backend` | **345 tests: 338 pass, 7 pre-existing skips, 0 fail** |
| Backend build | `npm run build -w backend` | clean |
| Frontend build | `npm run build -w frontend` | clean; only pre-existing >500 kB chunk-size warnings |

Existing suites remain green and unweakened (only pre-existing type errors in
`imageWorkspaceMath.test.ts` were given type assertions without changing runtime assertions).
Coverage includes:

- Frontend: all existing route/component suites plus Gate 5 export/import, Gate 6 image
  library API, Gate 7 workspace math/history/preview/API (35 tests) + post-Gate-8 transform
  gizmo helper (9 tests) + grouped Images/Workspace nav (1 test), Gate 8 i18n (9 tests) and
  language persistence (1 test).
- Backend: existing app/API/WS/project/import/tiles/ML/ERC/netlist/GDSII/MCP/CLI tests plus
  Gate 5 settings (7 tests), Gate 6 image library (8 tests) + extended projectIO ZIP
  round-trip/validation/legacy tests, Gate 7 registration (3) and stitch (5) tests.
- Regression matrix items from the plan are exercised through the full suites: legacy
  project/ZIP import, Die Viewer, Cell RE, AnalogLib, Merge Cells, Multi-layer Preview,
  Grid/Snap, Circle/Text, Undo/Redo, WS/Presence, ERC, N2N, Extraction, GDSII, NetlistDraw,
  API/CLI/MCP, Light/Dark tokens and EN/RU strings.
- No existing test was deleted or loosened. The 7 backend skips and frontend build chunk
  warnings are pre-existing baseline items.

## 6. Performance and accuracy

- **Gate 7 registration (reproducible synthetic fixture 640×480, truth dx=+13.4, dy=-7.2,
  rot=2.5°, scale=1.015):** measured `dx=13.4375`, `dy=-7.2500`, `rotationDeg=2.5`,
  `scale=1.0155`, NCC score `0.99869`, 5/5 identical; median wall **260 ms** (runs 259–309 ms),
  including PNG decode/working-scale load; RSS delta ~+27.9 MB. Accuracy thresholds in tests
  (translation ≤1 px, rotation ≤0.5°, scale ≤0.01) pass by a wide margin; score > 0.9.
- **Gate 7 stitch (2048×1536 inputs):** two-image row pair → 4096×1536 JPEG q90 wall
  261–474 ms (job 241–430 ms); four 960×720 inputs with overlap 24/feather 24 → 3768×720 wall
  **261 ms**; RSS ~171–178 MB; repeated two-input runs produced identical SHA-256 asset ids
  (dedup inside project scope).
- **Gate 8:** no new npm dependency and no runtime i18n network calls; dictionaries are
  statically imported JSON. Frontend production build remained clean (same warning profile).
- **Gate 5/6:** bounded payload sizes, pagination limits, deterministic caches; server work
  stays inside existing Express/SQLite-free file store and sharp pipeline.

## 7. Limitations / known gaps

- Gate 9 RBAC/admin is not implemented: any authenticated user can mutate global/project
  settings and library assets in this build; presence remains display-only badge, no roles.
- Image Library has no new realtime WS broadcast for asset changes; UI refreshes locally.
- Composite DIE preview uses cached JPEG/PNG max edge 512 at native-union aspect; huge
  overlay sets are bounded by source limits and cache-key recomputation cost.
- Registration auto-alignment searches rotation ±10° and scale 0.98–1.02; larger differences
  require manual control points or numeric editing. Low-texture inputs are flagged
  `lowConfidence`, not auto-applied.
- Stitch manual layout is numeric/transform based (no drag-handle canvas editing); Registration
  has the canvas gizmo for the moving layer, using uniform scale because the shared transform
  schema stores one `scale` value. Sources over 4096 use the scaled fallback unless
  `fullResolution` is enabled; result JPEG q90 is lossy by design while registered copy is PNG.
- i18n: `ShortcutsPanel` reference tables, `SheetRConfigPanel` and `CapDensityConfigPanel`
  remain English technical subpanels; raw server job/error payload strings are passed through.
  Only EN/RU dictionaries ship complete; other languages register with English fallback.
- Settings sync conflict policy is server-wins on load/WS/409; no field-level merge UI.
  `llmProvider.apiKey` stays browser-local by design.
- Paint (F043) and free-form analog conductor tools are not built; they were explicitly
  deferred/rejected in the Gate plan.
- Native `<select>` popups and hover/tooltip states are OS/browser-rendered and not frozen
  in screenshots; token coverage and component tests cover them.

## 8. Rollback

- All changes are local commits on `integration/analog-re-wip`; nothing was pushed or merged.
  Revert individually with `git revert d3403cb` (Gate 5), `1fc818d` (Gate 6), `4cadf0f`
  (Gate 7), `fb3b18f` (Gate 8), or revert this report commit. No production data migration was
  performed.
- Removing Gate 6/7 behavior leaves existing DIE base/overlay files and legacy projects
  readable; optional `settings.json` and `image-library/` content in project folders/ZIPs are
  ignored by older code, and project format fields are unchanged.
- Removing Gate 8 leaves `language` as an inert preference key for older code; missing
  dictionaries do not affect project/API data.
- Generated `.out/` evidence and fixture copies are ignored artifacts and can be deleted
  freely.

## 9. GUI launch (manual acceptance)

From repo root in PowerShell (Node 24, npm install completed):

```powershell
$env:JWT_SECRET=''                          # auth disabled for local demo -> dev user
npm run build                               # backend tsc + frontend tsc/vite
npm run dev -w backend                      # http://localhost:3001
npm run dev -w frontend                     # Vite http://localhost:5173 (proxies /api -> 3001)
```

Alternative all-in-one: `$env:JWT_SECRET=''; npm run dev` (backend + frontend + sidecar;
sidecar optional). Or use the desktop build/start scripts in `docs/DESKTOP_BUILD.md`.
With `JWT_SECRET` set, use the Login page; Gate 8 translates login and brand bar.

Manual GUI acceptance path:

1. Open `http://localhost:5173` → Library shows dies/projects. Theme and language live in
   Settings (gear / `Ctrl+,`): Appearance → Language switches EN↔RU live, Appearance theme
   switches Light/Dark. Both survive reload. The language selector is only in Settings,
   not in TopBar or Login.
2. Open a project → `Images` (`Shift+6`): upload images into Project scope, test filter/
   sort/collection, detail modal, delete protection (409 when referenced).
3. `Workspace` (`Shift+7`, or the `Workspace` sub-tab of the single `Images` top tab) with project: Registration mode — choose reference/moving, drag the
   moving layer body, scale from handles, rotate with the round handle (Ctrl 15°), drag the yellow
   pivot, Shift axis lock, middle-mouse/Space+left pan, wheel zoom; edit transform/nudge/undo/redo,
   add control points and Fit, Auto-register, switch comparison modes, Save session, Save
   registered copy; Photo Stitch mode — row/col/manual, overlap/feather/max edge, Run
   stitch/Cancel, check result appears in project library.
4. Export project ZIP and re-import into a fresh project: confirm settings + image library +
   workspace sessions survive and legacy ZIP still imports.
5. Open Die Viewer (`Shift+1`/die card): settings modal tabs, overlay picker from library,
   ERC/N2N/Extraction/GDSII/NetlistDraw smoke, Light/Dark rendering unchanged on canvas.
6. Settings → Import/Export: export personal settings, reset a key/group, import preview and
   partial apply; confirm `language` round-trips.

## 10. Reproducible demo data

- **Performance/repro fixture root:** `$env:JWT_SECRET=''; node testdata/performance/prepare-data.mjs`
  creates isolated fixtures under `testdata/performance/.out/data` (`bench-small-0001`,
  medium/large/wires copies) and `.out/fixtures.json`; originals under `data/` are untouched.
- **Workspace fixture images/benchmark:** `$env:JWT_SECRET=''; node --import tsx
  testdata/performance/gate7-workspace-bench.mjs` writes deterministic source PNGs under
  `testdata/performance/.out/gate7/sources/` (`registration-reference.png`,
  `registration-moving.png`, `bench-left.png`, `bench-right.png`, `bench-four-*.png`) and
  `summary.json`. Upload those to a project via `/images` for the manual workspace demo.
- **Gate 8 visual captures:** local isolated run used headless Chrome 159 CDP (1440×900,
  DPR 1), a backend on port 3002 with `JWT_SECRET=''` and `CHIPTOOL_DATA_ROOT` pointing to a
  temporary copy of the local demo data root (including project `import-e534d00912e9`), and
  Vite on port 5175; originals were not modified. Capture script and logs are in ignored
  `testdata/performance/.out/gate8/` (`shoot.mjs`, logs, temporary `demo-data/` copy, temp
  Vite config). For a clean-clone demo use `prepare-data.mjs` and/or upload
  `docs/assets/die-viewer-analog-workflow.png` plus a generated source image.

## 11. Comparative screenshots (EN/RU × Light/Dark)

All 16 captures are generated local artifacts under
`testdata/performance/.out/gate8/shots/` (gitignored, not committed). Viewport 1440×900,
real UI with live API data; each run verified `document.documentElement.lang` (`en`/`ru`) and
theme class (`dark` present / absent for Light), and DOM innerText confirmed translated
labels in Russian runs.

| View | EN Dark | RU Dark | EN Light | RU Light | Caption |
|---|---|---|---|---|---|
| Library `/` | `en-dark-library.png` | `ru-dark-library.png` | `en-light-library.png` | `ru-light-library.png` | Chip/project library cards, TopBar tabs translated (language selector lives in Settings only); Light tokens vs Dark reference. |
| Images `/images?die=...` | `en-dark-images.png` | `ru-dark-images.png` | `en-light-images.png` | `ru-light-images.png` | Image Library scope (Global/Project), search/filter/sort chrome and empty/collection state in EN/RU. |
| Workspace `/workspace?die=...` | `en-dark-workspace.png` | `ru-dark-workspace.png` | `en-light-workspace.png` | `ru-light-workspace.png` | Registration + Stitch tabs, transform/control-point/auto-registration/output panels, preview hints. |
| Settings (Die Viewer + `toggle-settings`) | `en-dark-settings.png` | `ru-dark-settings.png` | `en-light-settings.png` | `ru-light-settings.png` | Settings modal tabs (General/Appearance/Editor/Hotkeys/Project/Import-Export) with translated labels over Die Viewer. |

Visual check summary: Russian labels render cleanly in both themes; technical identifiers
(formulas, `µm`, `WASM`, `OpenRouter`, `model-id` placeholders) remain as intended; Light
theme keeps the same compact layout and engineering canvas colors; no clipping/overlap beyond
the existing narrow right-panel behavior at 1440 px.

## 12. Manual acceptance checklist (copy/paste)

- [ ] Builds: backend + frontend clean; frontend tests 99/774; backend 345 (338 pass/7 skip/0 fail); `tsc --noEmit` clean.
- [ ] Gate 5: Settings modal 6 tabs; ETag 304, 409 conflict, WS sync between two tabs; export preview/apply/reset; secret never exported.
- [ ] Gate 6: `/images` project/global scope upload, dedup, collection create/delete, search/filter/sort, detail modal, 409 delete protection, ZIP round-trip, overlay picker from library, ThumbCard composite + presence badge.
- [ ] Gate 7: Registration numeric/nudge/undo/redo/control points/Fit/Auto-register low-confidence; canvas gizmo drag/scale handles/rotate handle/pivot, Shift axis lock, Ctrl 15° snap, middle-mouse/Space+left pan, one undo per drag; save/reload session; rendered copy archived untouched originals; Stitch row/col/manual progress/cancel/result; ZIP preserves sessions.
- [ ] Gate 8: Language select in Settings → Appearance only switches live EN↔RU, persists reload, invalid fallback, settings export/import carries `language`, all four EN/RU × Light/Dark views reviewed.
- [ ] Regression: legacy project/ZIP import, Die Viewer, Cell RE, AnalogLib, Merge Cells, Multi-layer Preview, Grid/Snap, Circle/Text, Undo/Redo, WS/Presence, ERC, N2N, Extraction, GDSII, NetlistDraw, API/CLI/MCP, Light/Dark remain green.
- [ ] Confirm Gate 9 (admin/RBAC/roles) is out of scope and unchanged.

## 13. Gate 9 status

Not started. No administration, role management, RBAC enforcement, audit log or multi-user
management code was added. Branch remains local and unpushed; proceed only on explicit
instruction.
