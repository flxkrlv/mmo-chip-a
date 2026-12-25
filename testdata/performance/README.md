# Gate 3.0 performance harness

Reproducible browser benchmark for the die viewer, used to produce
`docs/reports/gate3-performance-baseline.md`. Everything runs locally against built
`backend/dist` + `frontend/dist`, with fixture copies under
`testdata/performance/.out/` (gitignored). No machine-specific paths are baked
into fixtures or scripts.

## Prerequisites

- Node 24 (`node --version`; built with v24.22.3), npm install done at repo root.
- `npm run build -w backend` and `npm run build -w frontend` already run.
- Microsoft Edge or Chrome installed (auto-detected by `lib/cdp.mjs`, or set
  `BENCH_BROWSER` to an executable path).
- Clear `JWT_SECRET` before any test/bench command:
  `$env:JWT_SECRET=''` (PowerShell).
- ML sidecar not required; the runner points `CHIPTOOL_ML_SIDECAR_URL` at a
  closed local port (`http://127.0.0.1:1`).
- Backend is spawned as `node --import tsx backend/dist/index.js` because the
  shared workspace exports `.ts` modules (same loader the desktop launcher uses).

## Files

| file | purpose |
|---|---|
| `prepare-data.mjs` | Builds isolated fixture dies under `.out/data/dies/<id>` and `.out/fixtures.json` (copies real dies from `data/`, never modifies originals). |
| `run-bench.mjs` | Runs 16 scenarios × fixture × repeats in headless Edge over CDP; writes `.out/results/<tag>/`. |
| `summarize-results.mjs` | Aggregates `results.json` to per-scenario medians (`summary.json`) and markdown tables. |
| `profile-zoom-freeze.mjs` | A/B in-browser profile of the ~2% zoom freeze with fixed vs `96d967a^` `nets.ts`. |
| `lib/cdp.mjs` | Minimal CDP driver: browser launch with fresh profile, page helpers, network/console capture, heap usage, process cleanup. |
| `lib/instrumentation.js` | Injected into every document: rAF cadence, longtask/event observers, wrapped `fetch` / `WebSocket` / 2D canvas counters, errors, scenario reset/snapshot. |
| `.out/` | Gitignored generated data, browser profiles, dists, raw and aggregated results. |

## Fixtures

Produced by `node testdata/performance/prepare-data.mjs` (run once, or whenever
the source dies change). `.out/fixtures.json` records dimensions, nets, cells,
cell types, tile counts and annotation sizes.

| slug | kind | source | die id |
|---|---|---|---|
| `small` | synthetic | generated 2048×1536 pyramid, 12 nets, 20 cells, 8 types, 2 rulers | `bench-small-0001` |
| `medium` | real copy | `0f76cd51-7ffd-402a-85db-952045223ce3` (mos_detection) | same |
| `large` | real copy | `import-e534d00912e9` (lm2937_stud) | same |
| `wires` | real copy | `1878f0e5-97a5-4a0e-a4fa-04c151b0848d` (opa547, 839 nets) | same |

Each fixture also gets a synthetic alpha overlay pyramid so overlay toggling
has real tile data. Copies keep `annotations.json`; the runner backs up and
restores it after every repeat, so mutations never accumulate.

## Running the benchmark

```powershell
$env:JWT_SECRET=''
node testdata/performance/prepare-data.mjs
node testdata/performance/run-bench.mjs --fixtures all --repeats 3 --tag g30-base
node testdata/performance/summarize-results.mjs g30-base
```

Options:

- `--fixtures small,medium,large,wires` — subset; default all.
- `--repeats N` — default 3.
- `--scenarios a,b` — subset of the 16 below; default all.
- `--tag name` — output folder under `.out/results/`.
- `--headful` — reserved for local debugging (default headless).

Runner behaviour:

- Fresh browser profile per fixture/repeat. Cold start is measured on the
  first launch; the browser is then closed gracefully (`Browser.close`, flushes
  the disk cache) and relaunched on the same profile for warm start. Remaining
  scenarios run sequentially on that second browser, resetting preferences
  (`mmo-chip-preferences`) and scenario metrics before each.
- Backend is started once per fixture on a free port with
  `CHIPTOOL_DATA_ROOT=.out/data`, `CHIPTOOL_FRONTEND_DIST=frontend/dist`,
  `JWT_SECRET=''`, `NODE_ENV=production`.
- Two-client WebSocket sync launches a second Edge instance on its own profile
  for the duration of that scenario only.
- Fixtures with zero cells (`wires`) record `N/A` skip entries for
  `move-cell-instances`, `open-cell-re`, `circle-text`.

## Scenarios

1. `cold-start` — first load of the library on a fresh profile until `.thumb-card` renders.
2. `warm-start` — same profile, second launch until `.thumb-card` renders.
3. `open-die` — click the die card; records time to viewer ready, then time until tile requests go quiet (`visibleAreaTilesLoadedMs`).
4. `pan-large-micrograph` — 1:1 viewport, middle-button drag, settle.
5. `zoom-overview-to-devices` — fit view, Ctrl+wheel in ~2× per tick ×3, settle; records zoom text before/after.
6. `zoom-to-2pct-and-back` — Ctrl+wheel out to ≤2.2% (or minZoom clamp), then Ctrl+wheel back to overview; records `zoomLow`, `zoomAfter`.
7. `layer-toggle` — toggle Nets/Cells eye buttons off/on twice.
8. `overlays-toggle` — expand Overlay Layers and toggle the fixture overlay off/on.
9. `multi-layer-preview` — open Multi-layer Preview, wait for aside canvas/panel, close.
10. `wire-create-edit` — Draw wire, two clicks + Enter, wait for mutation API response.
11. `move-cell-instances` — drag first cell at 1:1 by (+60,+30) px, wait for mutation. N/A on `wires`.
12. `open-cell-re` — expand Cells tree, click "Open in RE Cell", wait for RE canvas. N/A on `wires`.
13. `many-net-labels` — open settings (toggle-settings event), enable "Net ID overlay", settle.
14. `circle-text` — in RE, draw a layer circle, then place+save a text annotation; both wait for PUT. N/A on `wires`.
15. `ws-sync-two-client` — second browser on same die; client A draws a wire; client B waits for the WS `annotations` frame; records both clients.
16. `save-reopen` — create wire, wait for save, reload die page, wait ready.

## Metric definitions

- **Action latency (ms)** — wall clock from scenario start to collection, includes settle frames and mutation waits where applicable.
- **FPS / frame times** — from injected `requestAnimationFrame` cadence: average FPS, median/p95/p99 inter-frame intervals, max gap, counts over 32/50/100 ms.
- **Long tasks** — `PerformanceObserver` `longtask` entries inside the scenario window (count and max duration in summary); `event` timing entries also captured.
- **Requests / bytes / cache** — CDP Network events: request count, transferred (`encodedDataLength`) and decoded bytes, cache hits from `fromDiskCache` / `fromMemoryCache` / `requestServedFromCache`. Cache hit rate = cacheHits / requests.
- **Tiles loaded/reloaded** — requests whose path contains `/tiles/` (plus overlay tile asset paths), bytes, cache hits, and `tileServerLoads = tileRequests − tileCacheHits` (network-served tiles). `x-tile-cache` response headers are tallied per scenario.
- **Backend op time** — `apiRequests[].durationMs` captured from CDP Network request timing for `/api/*` calls; summary reports count, median and max.
- **JS heap** — `Runtime.getHeapUsage().usedSize` after the scenario (MB).
- **Process memory / CPU** — PowerShell `Win32_Process` sampled every 1 s over the closure of backend + browser PIDs: peak `WorkingSetSize` (MB) and CPU-seconds delta normalized to a percentage (approximate, multi-core not normalized).
- **Request cache headers** — `cache-control`, `etag` and `x-tile-cache` captured per API/tile/static asset for the baseline audit.
- **Frontend bundle size** — recorded once in `meta.json` from `frontend/dist/assets` (sizes before compression).
- **Browser** — headless Edge (`--headless=new --disable-gpu`), 1440×900, deviceScaleFactor 1, per-run fresh profile. Software rendering path; CPU timing is relative, not representative of a workstation GPU.

Raw per-scenario JSON files are under `.out/results/<tag>/raw/`, plus
`fixture-<slug>-repeat-<n>.json`, `meta.json` and combined `results.json`.

## Zoom freeze A/B profiler

```powershell
$env:JWT_SECRET=''
node testdata/performance/profile-zoom-freeze.mjs --repeats 3 --tag g30-zoom
```

- Captures current `frontend/dist` as `.out/dists/fixed`, swaps
  `frontend/src/renderer/annotations/nets.ts` for
  `git show 96d967a^:frontend/src/renderer/annotations/nets.ts`, rebuilds the
  frontend into `.out/dists/prefix`, then restores both source and dist.
- Runs sessions against the `wires` fixture (839 nets) with a saved 2% viewport.
  Each session: pan at 2%, zoom out to ~0.8% and pan, zoom back to 2%, pan,
  second low-zoom dip/return, 6-tick zoom wobble, 24-point pointer sweep.
- Records rAF gaps ≥40 ms, `long-animation-frame` entries, long tasks, per-step
  wall time, a background CDP evaluate probe (200 ms cadence, 1.5 s timeout)
  to detect main-thread stalls, and a 1 ms CDP CPU profile summarized to top
  self-time functions. A wedged session is killed at `--timeout` (default 60 s)
  and records the step where it stalled.
- Outputs per-session raw JSON and `sessions.json` under
  `.out/profiles/zoom-freeze-<tag>/`.

## Desktop shell benchmark (Electron vs Tauri)

`desktop-bench.mjs` compares the packaged Electron and Tauri shells in local
mode: backend health, DOM readiness, `window.chipDesktop` bridge and IPC
latency, idle working/private memory and process count, and close-to-exit time
including backend port release. Each shell runs cold (fresh isolated profile)
then warm (same profile reused) for `--runs` iterations.

```powershell
$env:JWT_SECRET=''
node testdata/performance/desktop-bench.mjs --runs 5 --tag gate10
```

Options: `--runs N` (default 5), `--tag name` (output folder under
`.out/desktop-bench/`), `--electron-exe <path>` / `--tauri-exe <path>` to
override the default packaged executables
(`desktop/build/dist/win-unpacked/mmo-chip.exe` and
`desktop-tauri/build/testdata/portable-extracted/mmo-chip.exe`), and
`--out <dir>` to override the output folder.
Results are written to `.out/desktop-bench/<tag>/results.json`; both
executables must already be built and local mode must be usable. This measures
launch/bridge/idle/close only; it does not replace `run-bench.mjs` for die
viewer scenarios.

## Cleanliness

- `data/` originals are never opened for write; all mutations happen in
  `.out/data` and annotations are restored from backup after every repeat.
- `profile-zoom-freeze.mjs` restores `nets.ts` in a `finally` block and verifies
  `git status` is clean for that file.
- Every spawned backend/browser is killed at the end of its fixture/session;
  browser close has a forced `taskkill /T /F` fallback when the renderer wedges.
