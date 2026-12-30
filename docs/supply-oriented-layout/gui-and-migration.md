# MMO-CHIP-A GUI, preferences, migration and manual acceptance

The MMO-CHIP-A integration uses NetlistDraw's shared placement core (v3 for
shape requests, with frozen v2 available via `placementVersion: "v2"`) in the
real schematic path (`SchematicViewPanel` → `InteractiveAnalogSchematic` →
`layoutCircuit`/`runInteractiveLayout`). No placement algorithm is implemented
in the frontend.

## 1. Controls

All controls live in the existing **Layout settings** dialog (no new heavy
panel, existing terminology and themes):

- **Layout engine** — existing select. The shared v3 path is used for Automatic/Analog
  (`auto`/`semantic`) when `layoutShape` is set; ELK remains ELK; Legacy omits
  `layoutShape` and keeps the previous path.
- **Layout shape** (`operatingPoint:layout.layoutShape`) — `Legacy (previous)`,
  `Analog (Auto)`, `Compact`, `Wide`, `Custom`. Legacy omits `layoutShape`
  (old A/B control); the other values pass the matching NetlistDraw option.
- **Power rails** (`operatingPoint:layout.powerRails`) — existing analog rails
  select (`auto` / `continuous` / `distributed`).
- **DC operating point** section — existing independent **Use node voltages for
  placement** toggle, **Voltage influence** Low/Balanced/High, **Show DC
  voltages on schematic**, status/scope/run controls. OP is never enabled
  automatically by choosing a v2 shape or by migration.
- **Custom / Advanced layout** — **Vertical placement** with **Maximum device
  rows** (positive integer), **Prefer limit / Soft** and **Strict limit**
  modes and hints. In `Custom` the row controls appear next to the shape
  selector; otherwise they remain in **Advanced layout** (single instance, no
  duplicate controls). Invalid input shows the positive-integer validation
  message.
- **Diagnostics** (`LayoutDiagnosticsPanel`) — compact summary near the
  schematic shows strategy/backend (and fallback), layout shape, natural vs
  actual rows, rails by domain, row request/mode/status, OP coverage and skip
  counts. Expanded diagnostics expose separate requested/binding/search
  attempted/geometry changed/satisfied flags, supply rails/domains and
  provenance, candidate list with reject reasons, cost breakdown, timings and a
  **Debug JSON** view (dimensions, candidate count, selected height, cost,
  rejections, timings, rails, OP relations).

There is no aspect-ratio control. Existing Save/export/manual schematic
behavior is untouched: preferences only affect new layout requests and never
overwrite saved manual schematics.

## 2. Preference model and migration

Implementation: `frontend/src/lib/schematic/layoutShape.ts` (pure model) and
`frontend/src/state/preferences.ts` (persistence). Schema version is **4**.

| Field | Meaning |
|---|---|
| `layoutShape` | `"legacy" \| "analog" \| "compact" \| "wide" \| "custom"`; default `"legacy"` |
| `maxDeviceRows` | active positive limit, or `null` = no limit |
| `lastCustomMaxDeviceRows` | remembered last positive Custom value |
| `rowLimitMode` | `"soft" \| "strict"`; default `"soft"` |

Request mapping (`layoutRequestFromPreferences`, always returns a fresh object):

- `legacy` → `{}` (no `layoutShape`, no `verticalPlacement`);
- `analog` / `compact` / `wide` → `{ layoutShape }`;
- `custom` → `{ layoutShape: "analog", verticalPlacement: { maxRows, mode } }`
  only when `maxDeviceRows` is a positive integer; with no active limit the
  request is `{ layoutShape: "analog" }` (no `verticalPlacement` key).

Migration and normalization rules:

- Old (schema < 4 / v3) preferences are normalized on load. A **saved positive
  `maxDeviceRows` opens `Custom` with the previous `rowLimitMode` preserved**.
- Absence of a positive `maxDeviceRows` means **no limit** (`null`, not `0`).
- Invalid/missing old values (`layoutShape`, negative/zero/fractional/non-safe
  rows, invalid mode) are normalized safely (`legacy`, `null`, `soft`).
- Custom → another shape clears the active `maxDeviceRows` but remembers the
  last positive number in `lastCustomMaxDeviceRows`; returning to Custom
  restores it. Setting a positive rows value enters Custom and remembers it;
  clearing it sets no active limit.
- Saving the user settings file preserves these fields (`shared/src/settings.ts`,
  `userSettingsFile.test.ts`).
- Migration/preferences **never enable OP**. OP-enabled preference keeps its
  existing explicit persisted value only; defaults remain off.

## 3. Rollout, env toggle and rollback

- Public fresh-install default remains `legacy`; existing behavior is the A/B
  control until the owner decides after reviewing the gallery.
- For local fresh-settings testing, add to `.env.local` (not committed):

  ```
  VITE_MMO_DEFAULT_LAYOUT_SHAPE=analog
  ```

  `envDefaultLayoutShape()` reads `VITE_MMO_DEFAULT_LAYOUT_SHAPE` (via Vite
  `import.meta.env`, with a `process.env` fallback for Vitest/Node). Valid
  values: `legacy`, `analog`, `compact`, `wide`; anything else falls back to
  `legacy`. This affects **only fresh settings** (no saved user settings);
  saved preferences are never overridden by the env value.
- **Rollback**: in Layout settings choose **Layout shape → Legacy (previous)**
  (or remove the env variable / set `VITE_MMO_DEFAULT_LAYOUT_SHAPE=legacy` for
  fresh settings). The request then omits `layoutShape` and the exact previous
  legacy placement runs again. No code change or restart of saved settings is
  needed for the UI toggle; restart Vite after changing `.env.local`.
- The gallery has an independent old/new selector for A/B comparison; the
  default stays old.

## 4. Manual acceptance test plan (10 minutes)

Prerequisites: MMO-CHIP-A frontend/backend running locally
(`http://localhost:5173/`, backend health `http://localhost:3001/api/health`)
with the locally linked NetlistDraw build, and the local gallery at
`http://127.0.0.1:4185/`.

1. **Legacy regression** — open an analog block (e.g. import
   `benchmarks/op-guided-layout/circuits/10-two-stage-ota.sp` or any existing
   analog project). Layout settings → Layout shape = **Legacy (previous)**,
   OP off, click Arrange. Confirm the previous drawing appears; reload and
   Arrange again: identical.
2. **New Analog** — choose **Analog (Auto)**. Arrange. Confirm diagnostics
   show `placementVersion v3` on the linked v3 build (explicit
   `placementVersion: "v2"` reproduces the frozen v2 comparison), shape
   `analog`, no row limit, supply rails by domain, natural/actual rows;
   drawing has no overlaps/open nets and terminals unchanged (compare device
   count/netlist).
3. **Compact / Wide** — switch Compact then Wide; confirm geometry changes,
   diagnostics shape matches, and no electrical errors.
4. **Rails** — with Analog, compare Power rails Automatic vs Continuous vs
   Distributed. Automatic/Continuous rails run outside the device body; supply
   symbols are present and outside; no net shorts.
5. **Row limit (Custom)** — choose Custom, Maximum device rows = 4, Soft =
   Prefer limit, Arrange: check request flags and actual rows; then Strict:
   either actual rows ≤ 4 or a clear Strict failure warning (never false
   success). Try impossible value 1 on a taller circuit: warning appears,
   drawing remains valid.
6. **Migration** — with a saved user settings file containing old
   `maxDeviceRows: 5, rowLimitMode: "strict"` and no shape, reload: Layout
   shape opens as Custom, rows 5, Strict. Switch to Analog: active limit
   clears, remembered value stays; return to Custom: 5 returns. Capture fresh
   settings with `VITE_MMO_DEFAULT_LAYOUT_SHAPE=analog`: fresh default is
   Analog, saved settings unchanged. Remove/legacy env restores old default.
7. **OP independent** — ensure OP stays off unless explicitly enabled. With a
   block whose `.op` was run, enable **Use node voltages for placement**,
   Balanced, Arrange: diagnostics show OP coverage/relations; switch OP off:
   geometry returns to OP-Off result. Low/Balanced/High remain selectable.
   Failed/unavailable OP shows fallback/skip reason and does not crash.
8. **Diagnostics** — expand diagnostics: check shape/backend/fallback, natural
   vs actual height, rails by domain, request binding/search/geometry
   changed/satisfied, candidate table with reject reasons, cost breakdown,
   timings; open Debug JSON and verify the JSON matches the panel.
9. **Manual positions/locks** — drag a device, lock it, Arrange: locked device
   stays put; Strict counts locked rows. Manual schematic saved state is not
   overwritten by changing preferences.
10. **Gallery A/B** — open `http://127.0.0.1:4185/`, pick a scenario/circuit,
    switch old/new, OP Off/Balanced, rails, Soft/Strict and limit; verify
    synchronized pan/zoom, separate Fit, dimensions/rows/length/crossings/
    violations/backend/reason, worst-deterioration sorting, and raw
    netlist/settings/SVG links. English/Russian UI labels remain legible in
    both themes.

## 5. Local URLs and loopback stop commands

While the local stack is running:

- MMO GUI: `http://localhost:5173/`
- Backend health: `http://localhost:3001/api/health`
- v3 static gallery (optional loopback): `http://127.0.0.1:4186/`
- Historical v2 gallery: `http://127.0.0.1:4185/` (`/results.json`,
  `/summary.json`, `/data.json`)

Start from the MMO-CHIP-A repository root:

```powershell
$env:JWT_SECRET=$null; $env:MMOCHIP_TOKEN=$null
npm run dev
npm run benchmark:v3:serve    # optional loopback gallery on 127.0.0.1:4186
node benchmarks/supply-layout-v2/serve.mjs
```

Stop only the recorded v3 loopback server with
`npm run benchmark:v3:stop` (reads `qa-output/serve.pid.json` and stops that
PID). For the dev/historical stack, stop your own processes by port:

```powershell
Get-NetTCPConnection -State Listen -LocalPort 3001,5173,4185 |
  ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }
```

## 6. v3 integration and rollback (Gate C/D/F)

The linked NetlistDraw build now dispatches `layoutShape` to v3 by default;
the MMO Layout shape preferences send `layoutShape` **without**
`placementVersion`, so Analog/Compact/Wide/Custom run v3 in the linked build.
Legacy omits `layoutShape` and runs the previous path unchanged. To compare
against the frozen v2 solver, call NetlistDraw with
`placementVersion: "v2"` (the static gallery has separate v2 mode labels; the
MMO GUI continues to use production v3 for shape requests).

Strict guard behavior (`layoutGuard.ts` / `analogLayoutGuard.ts`):

- A Strict failure keeps the last accepted scene, manual coordinates,
  orientations, wires, locks, zoom, pan, selection, undo/redo and persisted
  localStorage bit-identical; the failure notice is shown separately.
- A DUT/project switch under a Strict failure shows the new DUT as an explicit
  non-persisted preview (never the old scene and never stored as accepted).
- Locks with missing stored coordinates are preserved and seeded after a valid
  layout; same-Y locks count as one row under Strict.
- Gate D1 browser test: `npm run benchmark:v3:d1` (33/33 checks passed).

Rollback commands:

- UI only: Layout settings → Layout shape → **Legacy (previous)** (or remove
  `VITE_MMO_DEFAULT_LAYOUT_SHAPE` / set `legacy` for fresh settings).
- Local packages: `npm run netlistdraw:rollback -- --check` to preview, then
  `npm run netlistdraw:rollback` to restore the published
  `netlistdraw@0.2.3` and `@netlistdraw/react@0.2.5` pinned in
  `package-lock.json` (backup/restore on failure). Re-link later with
  `npm run netlistdraw:link`.

Current Gate E verdict is FAIL (P1) only on fixed Large Analog timing; the
public default remains Legacy until owner acceptance. See
[`v3-final-report.md`](v3-final-report.md) for numbers, tests, links and the
10-minute review route.
