# Gate 8 — Lightweight i18n (EN/RU)

Date: 2026-12-24
Branch: `integration/analog-re-wip` (local only, not pushed/merged)
Scope: lightweight in-house i18n runtime, namespaced EN/RU dictionaries, live language
switch with persistence and settings export/import compatibility, full migration of the
Gate 5–7 and shell routes, EN/RU × Light/Dark visual verification.

## 1. Runtime design

No new npm dependency. `frontend/src/i18n/index.ts` (runtime) and
`frontend/src/i18n/useI18n.ts` (React binding) provide:

- **Namespaces** under `frontend/src/i18n/<lang>/<namespace>.json`:
  `common`, `shell`, `login`, `dialogs`, `library`, `settings`, `images`, `workspace`.
- **Typed keys:** `TranslationKey` is derived from the English dictionary JSON shape
  (`Namespace:dot.path`), so a typo or a removed key is a TypeScript error.
- **Interpolation:** `{{name}}` replaced from `TranslationParams` (`string | number`).
  Missing params leave the placeholder unchanged (not silently blanked).
- **Pluralization:** pass `{ count }`. `Intl.PluralRules` selects
  `<key>_<one|few|many|other>` per active language (with `_other` fallback and English
  fallback). EN and RU dictionaries define all four variants for each plural base.
- **Fallback chain:** active language → English → raw key. Active-language hits return
  immediately; English/raw misses are recorded in `getMissingKeys()` for the missing-key
  check (`checkDictionaryParity` also compares flattened leaf keys and empty values).
- **Extensible languages:** `LANGUAGES` holds the built-ins (`en`, `ru`);
  `registerLanguage(code, meta, dictionaries)` adds a language at runtime with metadata
  (`label`, `nativeLabel`, `dir`) and optional dictionary overrides;
  `resetRegisteredLanguages()` restores the built-ins. Invalid codes are rejected;
  `getLanguageMeta` falls back to English metadata.
- **Document sync:** `applyLanguageToDocument` sets `<html lang dir>`; called from
  `main.tsx` and `useI18n`.

`useI18n()` exposes `{ language, setLanguage, t, languages }`; `TFunction` is exported
from `useI18n.ts`.

## 2. Dictionaries

| Namespace | EN leaf keys | RU leaf keys | Notes |
|---|---:|---:|---|
| `common` | 22 | 22 | actions, language label, app-wide statuses |
| `shell` | 22 | 22 | tabs, top bar, presence, tooltips |
| `login` | 9 | 9 | login/register form |
| `dialogs` | 19 | 19 | dialog buttons/prompts, MCP access prompt |
| `library` | 110 | 110 | project/library page, folder picker, thumb cards, plural `chips` |
| `settings` | 122 | 122 | all six Settings tabs, provider names, import/export |
| `images` | 80 | 80 | `/images` page, scope/collections, plural `images` |
| `workspace` | 199 | 199 | Registration + Stitch page, transforms, control points, status |
| **Total** | **583** | **583** | exact leaf parity, no empty values |

`checkDictionaryParity("ru")` returns `{ missingInLanguage: [], extraInLanguage: [],
emptyValues: [] }`. Technical identifiers remain untranslated where appropriate:
`dx`, `dy`, `rot deg` labels use localized `rot deg` wording but formulas/units keep
`Ω/□`, `fF/μm²`, `µm`, `px`, `WASM`, `MCP`, `NCC`, `OpenRouter`, `ngspice`,
`model-id`, `sk-...`, `https://...`, format names, layout enum values, and raw stitch
job status/phase/message text.

## 3. Persistence, live switch, export/import

- `shared/src/settings.ts` `USER_SETTING_KEYS` includes `"language"`.
- `frontend/src/lib/settingsTiers.ts` registers `language` in the `appearance` group
  with enum `["en", "ru"]` in the settings registry.
- `frontend/src/state/preferences.ts` adds `language: string` (default `"en"`) and
  `setLanguage` validating through `isRegisteredLanguage` (invalid values fall back to
  `"en"`); persisted in `mmo-chip-preferences` and hydrates legacy snapshots as `"en"`.
- `frontend/src/components/LanguageSelect.tsx` renders options from the i18n registry
  (so runtime-registered languages appear automatically), wired into Settings → Appearance
  only. The language selector is intentionally not shown in TopBar or Login.
- `frontend/src/lib/userSettingsFile.ts` export/import already covers the user tier,
  so `language` round-trips through the v2 settings file (and legacy import shapes)
  without special-case code.

## 4. Migrated surfaces

Fully translated with `useI18n`/`t(...)`:

- Shell/navigation: `shell/TopBar.tsx` (tabs, tooltips, user menu), `PanelToggle.tsx`,
  `OnlineUsersPanel.tsx`; route-level tab labels and loading fallback.
- Auth/overlays: `routes/LoginPage.tsx`, `components/Dialog.tsx`, `components/Toast.tsx`,
  `components/McpAccessPrompt.tsx` (plain-text interpolation, no `<b>` markup),
  `components/dieViewer/ImageLibraryPickerDialog.tsx`, `components/library/FolderPicker.tsx`.
- Library: `routes/LibraryPage.tsx` (build status, error state, project transfer status,
  duplicate/overwrite prompts), `components/library/ThumbCard.tsx` (composite/preview
  progress keys with `{{done}}`).
- Images: `routes/ImagesPage.tsx` (scope switch, filters, sorting, upload/drop, cards,
  detail modal, delete/usage dialogs, collection prompts).
- Settings: `components/dieViewer/SettingsPanel.tsx` fully migrated across General,
  Appearance, Editor, Hotkeys, Project, Import/Export tabs. Registry metadata is
  localized; `ImportExportTab` round-trips `language`.
- Workspace: `routes/WorkspacePage.tsx` fully migrated across Registration and Photo
  Stitch (transforms, history/nudge, control points, auto-registration result, output,
  stitch config/manual placements/job lines/result panel, preview hints and gate).

Test coverage added:

- `frontend/src/i18n/i18n.test.ts` (9 tests): parity/no-empty, namespace/interpolation/
  technical identifiers, EN/RU pluralization, missing-key fallback recording, runtime
  language registration/reset/metadata, document lang/dir, persisted preference fallback,
  settings export/import round-trip, registry-rendered `LanguageSelect`.
- `frontend/src/state/preferences.language.test.ts` (1 test): legacy hydration default,
  persist `"ru"`, rehydrate survival, invalid code fallback.

## 5. Visual verification (EN/RU × Light/Dark)

Captured locally with headless Chrome (1440×900, DPR 1) against an isolated backend on
port 3002 with `JWT_SECRET=''` and a copy of the local demo data root (including project
`import-e534d00912e9`, `lm2937_stud`), with a temporary Vite dev server on 5175. The
capture exercised real API reads; `document.documentElement.lang` and `class` were
verified for each combo, and DOM text confirmed Russian labels in RU runs.

Ignored artifacts (not committed):
`testdata/performance/.out/gate8/shots/{en,ru}-{dark,light}-{library,images,workspace,settings}.png`
(16 PNGs: four views × four combos). Settings is the Die Viewer with the Settings modal
opened via the `toggle-settings` event.

| Combo | `lang` | `html.class` | Captured views |
|---|---|---|---|
| EN / Dark | `en` | `dark` | library, images, workspace, settings |
| RU / Dark | `ru` | `dark` | library, images, workspace, settings |
| EN / Light | `en` | `` (no `dark`) | library, images, workspace, settings |
| RU / Light | `ru` | `` (no `dark`) | library, images, workspace, settings |

For a fresh reproducible fixture, use the existing Gate 3 harness:
`$env:JWT_SECRET=''; node testdata/performance/prepare-data.mjs` (isolated fixture data
root under `testdata/performance/.out/data`), then run the backend with
`CHIPTOOL_DATA_ROOT` pointing at it and `JWT_SECRET=''`. The Gate 8 shots used the same
data shape (existing local `data/` copied to `.out/gate8/demo-data`, originals untouched).

## 6. Verification

| Check | Result |
|---|---|
| `npx tsc --noEmit -p frontend/tsconfig.json` | clean |
| `npm test -w frontend` | 97 files / 765 tests pass |
| `npm test -w backend` (`JWT_SECRET=''`) | 345 tests: 338 pass, 7 pre-existing skips, 0 fail |
| `npm run build -w backend` | clean |
| `npm run build -w frontend` | clean (existing chunk-size warnings only) |
| `checkDictionaryParity("ru")` | empty missing/extra/empty lists |
| Visual EN/RU × Light/Dark | 16 PNG captures, lang/theme class verified per combo |

No existing tests were weakened; the pre-existing partial-transform typing errors in
`frontend/src/lib/imageWorkspaceMath.test.ts` were fixed with type assertions without
changing runtime assertions.

## 7. Limitations / deferred

- `ShortcutsPanel.tsx` static `SHORTCUT_GROUPS` reference table, `SheetRConfigPanel.tsx`
  and `CapDensityConfigPanel.tsx` remain English (technical reference/editor subpanels
  inside the localized Settings modal). They are candidates for a later i18n expansion;
  all three are documented here rather than silently presenting incomplete translations.
- Plural rules use `Intl.PluralRules` for EN/RU; other languages are supported through
  registration and English fallback, but only EN/RU ship complete dictionaries.
- Raw server-provided strings (some API error messages, stitch job status/phase/message
  payloads, technical file names/format tags) remain as returned; UI chrome around them
  is localized.
- `language` is typed as `string` (extensible registry) rather than a closed union;
  validation happens at the preference setter and settings registry boundary.
- Gate 9 (Multi-user administration/RBAC) has not been started.

## 8. Changed files (Gate 8)

- Shared: `shared/src/settings.ts` (`language` user setting key).
- Frontend runtime/dicts: `frontend/src/i18n/index.ts`, `frontend/src/i18n/useI18n.ts`,
  `frontend/src/i18n/en/*.json` (8), `frontend/src/i18n/ru/*.json` (8),
  `frontend/src/components/LanguageSelect.tsx`.
- Frontend wiring: `frontend/src/main.tsx`, `frontend/src/state/preferences.ts`,
  `frontend/src/lib/settingsTiers.ts`, `frontend/src/components/shell/TopBar.tsx`,
  `frontend/src/components/shell/PanelToggle.tsx`,
  `frontend/src/components/shell/OnlineUsersPanel.tsx`,
  `frontend/src/components/Dialog.tsx`, `frontend/src/components/Toast.tsx`,
  `frontend/src/components/McpAccessPrompt.tsx`,
  `frontend/src/components/library/FolderPicker.tsx`,
  `frontend/src/components/library/ThumbCard.tsx`,
  `frontend/src/components/dieViewer/ImageLibraryPickerDialog.tsx`,
  `frontend/src/components/dieViewer/SettingsPanel.tsx`,
  `frontend/src/routes/LoginPage.tsx`, `frontend/src/routes/LibraryPage.tsx`,
  `frontend/src/routes/ImagesPage.tsx`, `frontend/src/routes/WorkspacePage.tsx`.
- Tests: `frontend/src/i18n/i18n.test.ts` (new),
  `frontend/src/state/preferences.language.test.ts` (new),
  `frontend/src/lib/imageWorkspaceMath.test.ts` (type assertions only).
- Docs/plan: `docs/reports/gate8-i18n-report.md`, `docs/archive/CONTRIBUTOR_INTEGRATION_PLAN.md`.
- Ignored local artifacts: `testdata/performance/.out/gate8/` (screenshots, logs,
  temporary demo copy/config/shoot script).
- Excluded untracked noise: `CONTRIBUTOR_CODE_AUDIT.md`,
  `session-723cae9a-7eac-4c72-a3e4-de078878525f.md`.
