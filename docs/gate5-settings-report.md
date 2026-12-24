# Gate 5 — Settings Architecture, Import/Export, Sync

Date: 2026-12-24
Branch: `integration/analog-re-wip` (local only, not pushed)
Scope: settings inventory, tiered persistence/sync, user settings export/import v2, tabbed Settings UI.

## 1. Settings inventory

| Tier | Storage | Keys (`shared/src/settings.ts`) | Notes |
|---|---|---|---|
| Global | `<dataRoot>/global-settings.json` | `llmProvider`, `assistantDataFlags`, `assistantMaxHypotheses`, `assistantClarificationMode`, `sheetR`, `capDensity`, `ngspiceMode`, `ngspicePath` | `llmProvider.apiKey` stripped before write and never returned; `ngspicePath` is machine-local |
| Project | `<projectDir>/settings.json` (managed `data/dies/<id>` or folder project) | grid: `snapGridUm`, `snapGridProfiles`, `snapGridUnit`; colours: `netColor`, `netColors`, `customNetColorsEnabled`, `cellColor`, `viaColor`, `viaLayerColors`, `wireLayerColors`, `vectorLayerColors`, `netLabelColor`, `rulerColor` | shared with every user on the project; stored in the project folder so it travels with ZIP export/import |
| User | `<dataRoot>/user-settings/<safeUserId>.json` | 88 account-scoped keys (theme, die viewer toggles, vector/ML settings, netlist layout, browser wheel zoom, remote cursors, …) | isolated per authenticated `sub.userId` |
| User × Project | `<dataRoot>/user-project-settings/<safeUserId>/<safeDieId>.json` | 15 per-die map keys: `netWidthByDie`, `angleModesByDie`, `hiddenNetIds`, `hiddenCellTypeIds`, `hiddenFloorplanTypeNames`, `rulerVisibilityOverrides`, `baseImageHidden`, `baseImageOpacity`, `savedViewports`, `reLayerHidden`, `reLayerSelectable`, `analogOverrides`, `overlayLayerSettings`, `ercByDie`, `gdsLayerMapByDie` | lives outside project folder and ZIP; per-die slice collect/apply keeps other dies intact |
| Session | in-memory only | `session.dieId`, `session.tool`, `session.selection` | named for the inventory; never persisted or exported |

Machine-readable lists and classifiers are in `shared/src/settings.ts`, exported as `shared/settings`, and consumed by both the frontend registry and backend routes.

## 2. Persistence and sync protocol

Backend (`backend/src/api/settings.ts`, mounted from `app.ts`):

- `GET /api/global-settings`, `PUT /api/global-settings`
- `GET /api/user-settings`, `PUT /api/user-settings`
- `GET /api/dies/:dieId/project-settings`, `PUT /api/dies/:dieId/project-settings`
- `GET /api/dies/:dieId/user-project-settings`, `PUT /api/dies/:dieId/user-project-settings`

Document shape: `{ rev, updatedAt, updatedBy, settings }`. Response `ETag: W/"rev-N"`, `Cache-Control: no-cache`. `GET` with matching `If-None-Match` → `304`. `PUT` accepts `baseRev` or `If-Match`; stale revision → `409 { error: "Settings revision conflict", current }`. Keys are checked against the tier allowlist (400 otherwise); payload size capped (413); keys normalized through shared classifiers. Any authenticated user may write global settings — RBAC is deliberately deferred to Gate 9. Unknown die/project or unavailable folder project → `404` via guarded `dieExists()`.

WS events (`backend/src/ws.ts`, `frontend/src/api/annotationsWebSocket.ts`):

- `globalSettings { rev }`, `userSettings { userId, rev }`, `projectSettings { dieId, rev }`, `userProjectSettings { userId, dieId, rev }`
- Origin tab skipped via existing `x-client-id`; `user`/`userProject` events filtered by `sub.userId`.

Frontend sync (`frontend/src/components/SettingsSync.tsx`, `api/settings.ts`, `state/settingsSync.ts`, mounted inside `AuthGate` in `App.tsx`):

- Loads global + user per token/userId, project + userProject per active dieId.
- Empty server doc (`rev=0`) is seeded from local state; server wins on load, WS event and 409 conflict response.
- Saves are debounced 600 ms and serialized per tier, carrying `baseRev` and `x-client-id`, with an `applyingRef` guard against echo saves.
- `userProject` is collected/applied per die slice; `netWidthByDie` slot validation expects a finite number, other keys expect objects; absent keys prune that die's slot only.

Local persistence stays in zustand key `mmo-chip-preferences` (version 2). Server personal User×Project files sit outside the project folder and never enter ZIP export/import.

## 3. User settings export/import

Frontend (`frontend/src/lib/settingsTiers.ts`, `userSettingsFile.ts`):

- Export only `user` + `userProject` keys, never global/project/session/machine-path keys, and `llmProvider.apiKey` is stripped (`stripSecretPaths`).
- Format v2: `{ kind: "mca-settings", version: 2, exportedAt, groups, settings }`.
- Import parser accepts v2, legacy contributor `mca-user-settings` v1, zustand `{ state, version }`, and raw preference objects.
- Preview classifies each key as `valid`, `invalid`, `unknown`, `excluded-tier`, `secret`, `machinePath`, or `session`; invalid/unknown entries are never applied.
- Partial apply by explicit keys or by UI group; resets by group or all personal settings only.
- Registry metadata/defaults derive from `usePreferences.getInitialState()`, so defaults cannot drift from the store; validation covers enums, `#rrggbb` colours, finite numeric ranges, nullable netlist numbers, arrays/objects/booleans/strings.

## 4. Settings UI

`SettingsPanel.tsx` is now tabbed on the existing modal shell and tokens; every existing prop and control is preserved:

1. **General** — browser wheel/pinch zoom, remote cursors, perf HUD, ngspice mode/path, AI LLM provider + API key, AI data flags + max hypotheses.
2. **Appearance** — interface theme Dark/Light, net ID colour/step, ruler colour.
3. **Editor** — Die Viewer overlays (devices, cells locked, net IDs, cell relations, via labels, floorplan + I/O) and RE Cell sheet resistance / cap density panels.
4. **Hotkeys** — read-only reference generated from exported `SHORTCUT_GROUPS` in `ShortcutsPanel.tsx`.
5. **Project** — sync status per tier, project-shared snap grid unit/size/presets, project palette (`netColor`, `cellColor`, `viaColor`), engineering data note.
6. **Import / Export** — personal export with group selection, file preview table with per-key checkboxes and statuses, partial apply, per-group / all personal resets.

## 5. Acceptance tests

Backend `backend/src/api/settings.test.ts` (7/7 pass, added to test script):

- 401 on all four tiers without auth (GET/PUT).
- Global: rev 0 initial, ETag `W/"rev-0"`, save rev 1, apiKey stripped on disk and in response, 304 on matching ETag, 409 on stale `If-Match` and `baseRev`, 400 on non-global key, 413 on oversize, callback origin.
- User: per-user isolation and file path `user-settings/u-alice.json`, 304, 400 on wrong tier key.
- Project: unknown die 404, save to project folder `settings.json`, second user reads same doc, wrong-tier key 400, PUT missing die 404.
- User×Project: unknown die 404, sidecar under `user-project-settings/<user>/<die>.json` outside project, Bob sees rev 0, ETag 304, wrong-tier key 400.
- Folder project with unavailable folder → 404.
- Oversized user settings → 413.

Frontend `frontend/src/lib/userSettingsFile.test.ts` (11/11 pass):

- Registry partitions every persisted preference key into exactly one tier; session keys classified.
- Export excludes global/project/secrets/machine path; group subset works.
- Preview statuses valid/invalid/unknown/excluded-tier/secret/machinePath/session.
- Legacy, zustand and raw shapes accepted; future version and malformed JSON rejected.
- Partial apply by key and by group; invalid entries skipped.
- Group and all personal resets leave shared keys and local secrets untouched.
- `stripSecretPaths` removes only the named leaf.
- Tier collect/apply preserves local `apiKey`, rejects unknown/non-tier keys, prunes absent userProject keys per die slice.

## 6. Full verification at Gate 5

| Check | Result |
|---|---|
| `npx tsc --noEmit -p frontend/tsconfig.json` | clean |
| `npm run build -w frontend` | clean (existing chunk-size warnings only) |
| `npm run build -w backend` | clean |
| `npm test -w backend` (`JWT_SECRET` cleared) | 327 tests: 320 pass, 7 pre-existing skips, 0 fail |
| `npm test -w frontend` | 90 files / 715 tests pass |

## 7. Known limitations

- Global settings writes are allowed to any authenticated user; role restrictions await Gate 9.
- Sync conflicts are resolved server-wins on load/WS/409; there is no field-level merge UI.
- Per-die map keys are synced as one userProject document per (user, die); changes on another die do not stream into the current session until reopened.
- Session keys are documented only and remain component-local state.
- `llmProvider.apiKey` stays browser-local by design and is never uploaded or exported.

## 8. Commit

Gate 5 code and docs committed as one local commit on `integration/analog-re-wip` (hash recorded in the final Gate 5–8 report). Not pushed; Gate 9 not started.
