# Gate 3.0 — Performance Baseline

**Date:** 2026-12-23
**Branch:** `integration/analog-re-wip`
**Baseline commit:** `5662cfb` (clean tree for tracked sources)
**Harness:** `testdata/performance/` (untracked at capture time; committed with G3.0)
**Raw data:** `testdata/performance/.out/results/g30-base2/` (gitignored, local)

This document records the pre-optimization state for Gate 3. All numbers below are
medians of three repeats per fixture unless stated otherwise, measured on the same
machine with the same built frontend/backend used by the benchmark.

## 1. Method

- Node `v24.22.3`, Windows x64, Microsoft Edge `159.0.4402.78` headless
  (`--headless=new --disable-gpu`), viewport `1440x900`, DPR `1`.
- Backend spawned from `backend/dist/index.js` via `node --import tsx`,
  isolated `CHIPTOOL_DATA_ROOT=testdata/performance/.out/data`,
  `CHIPTOOL_FRONTEND_DIST=frontend/dist`, `JWT_SECRET` cleared.
- Fresh browser profile per repeat; cold-start uses a fresh cache, warm-start
  reuses the profile cache.
- 16 scenarios per fixture/repeat: startup (`cold-start`, `warm-start`),
  viewer (`open-die`, `pan-large-micrograph`, `zoom-overview-to-devices`,
  `zoom-to-2pct-and-back`, `layer-toggle`, `overlays-toggle`,
  `multi-layer-preview`), editing (`wire-create-edit`, `move-cell-instances`,
  `open-cell-re`, `many-net-labels`, `circle-text`), sync (`ws-sync-two-client`),
  persistence (`save-reopen`).
- Frame metrics come from `requestAnimationFrame` deltas inside the page;
  long tasks from PerformanceObserver (`longtask`); memory from
  `performance.memory`; network from CDP request/response events.
- Commands:
  ```powershell
  $env:JWT_SECRET=''
  node testdata/performance/prepare-data.mjs
  node testdata/performance/run-bench.mjs --fixtures all --repeats 3 --tag g30-base2
  node testdata/performance/summarize-results.mjs testdata/performance/.out/results/g30-base2
  ```

### Fixtures

| fixture | source | die id | size | tiles (base/overlay) | nets | cells | cell types | rulers | annotations |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|
| small | synthetic | `bench-small-0001` | 2048×1536 | 17 / 17 | 12 | 20 | 8 | 2 | 43,008 B |
| medium | real-copy | `0f76cd51-7ffd-402a-85db-952045223ce3` | 9422×6260 | 346 / 346 | 24 | 24 | 9 | 4 | 220,052 B |
| large | real-copy | `import-e534d00912e9` | 6929×8288 | 330 / 330 | 85 | 90 | 75 | 8 | 648,441 B |
| wires | real-copy | `1878f0e5-97a5-4a0e-a4fa-04c151b0848d` | 9246×6063 | 312 / 312 | 839 | 0 | 0 | 0 | 3,085,646 B |

Base tile bytes (total): 345,823 / 16,659,234 / 12,616,530 / 18,375,155 B.
Overlay tile bytes: 233,398 / 1,930,343 / 1,677,219 / 1,702,531 B.

### Baseline bundle (production build)

| asset | bytes |
|---|---:|
| `spiceWorker-*.js` | 20,195,925 |
| `index-*.js` | 4,281,789 |
| `clipper2z-*.wasm` | 183,223 |
| `index-*.css` | 19,422 |
| `qoi.worker-*.js` | 2,302 |
| **total** | **24,682,661** |

All routes are statically imported into the single `index` chunk; `spiceWorker`
is a separate worker asset. No HTTP compression is enabled: `index.js` is sent
uncompressed (encoded bytes ≈ request bytes on cold-start).

## 2. Baseline results

Each cell: action latency / average FPS / total long tasks across 3 runs /
median JS heap. `N/A` means the fixture has no cells or requests for that
scenario.

### Startup and viewer

| scenario | small | medium | large | wires |
|---|---:|---:|---:|---:|
| cold-start | 1933 ms / 31.4 fps / 3 LT / 18.0 MB | 1929 ms / 30.0 fps / 3 LT / 18.0 MB | 1947 ms / 31.3 fps / 3 LT / 18.0 MB | 1896 ms / 30.0 fps / 3 LT / 18.1 MB |
| warm-start | 728 ms / 42.1 fps / 3 LT / 18.0 MB | 876 ms / 47.0 fps / 3 LT / 18.0 MB | 929 ms / 48.0 fps / 3 LT / 18.0 MB | 710 ms / 45.7 fps / 3 LT / 18.1 MB |
| open-die | 982 ms / 53.6 fps / 0 LT / 20.6 MB | 1438 ms / 45.4 fps / 5 LT / 33.0 MB | 1468 ms / 39.5 fps / 8 LT / 35.8 MB | 1395 ms / 40.8 fps / 6 LT / 46.7 MB |
| pan-large-micrograph | 1173 ms / 60.0 fps / 0 LT / 33.3 MB | 1095 ms / 60.0 fps / 0 LT / 51.7 MB | 1052 ms / 60.0 fps / 0 LT / 46.8 MB | 1033 ms / 60.0 fps / 0 LT / 67.5 MB |
| zoom-overview-to-devices | 911 ms / 60.0 fps / 0 LT / 36.3 MB | 747 ms / 60.0 fps / 0 LT / 47.7 MB | 757 ms / 60.0 fps / 0 LT / 36.4 MB | 762 ms / 60.0 fps / 0 LT / 76.5 MB |
| zoom-to-2pct-and-back | 2298 ms / 60.0 fps / 0 LT / 49.6 MB | 1362 ms / 60.0 fps / 0 LT / 48.2 MB | 1472 ms / 60.0 fps / 0 LT / 62.6 MB | 1453 ms / 57.9 fps / 0 LT / 90.9 MB |
| layer-toggle | 651 ms / 60.0 fps / 0 LT / 49.3 MB | 1044 ms / 60.0 fps / 0 LT / 69.1 MB | 1014 ms / 60.0 fps / 0 LT / 59.4 MB | 1245 ms / 55.8 fps / 1 LT / 136.7 MB |
| overlays-toggle | 878 ms / 60.0 fps / 0 LT / 60.4 MB | 1089 ms / 60.0 fps / 0 LT / 68.4 MB | 1043 ms / 60.0 fps / 0 LT / 87.3 MB | 1406 ms / 58.6 fps / 0 LT / 145.8 MB |
| multi-layer-preview | 599 ms / 60.0 fps / 0 LT / 32.6 MB | 597 ms / 60.0 fps / 0 LT / 86.4 MB | 610 ms / 60.0 fps / 0 LT / 60.1 MB | 753 ms / 57.3 fps / 0 LT / 177.3 MB |

### Editing and sync

| scenario | small | medium | large | wires |
|---|---:|---:|---:|---:|
| wire-create-edit | 893 ms / 60.0 fps / 0 LT / 49.6 MB | 1011 ms / 53.0 fps / 3 LT / 96.1 MB | 1202 ms / 45.6 fps / 6 LT / 79.2 MB | 1229 ms / 43.6 fps / 6 LT / 220.4 MB |
| move-cell-instances | 968 ms / 60.0 fps / 0 LT / 41.9 MB | 670 ms / 48.9 fps / 3 LT / 61.4 MB | 1201 ms / 48.2 fps / 6 LT / 82.5 MB | N/A |
| open-cell-re | 436 ms / 60.0 fps / 0 LT / 52.1 MB | 596 ms / 50.3 fps / 3 LT / 70.4 MB | 884 ms / 60.0 fps / 0 LT / 106.4 MB | N/A |
| many-net-labels | 927 ms / 60.0 fps / 0 LT / 46.3 MB | 729 ms / 60.0 fps / 1 LT / 90.8 MB | 605 ms / 56.7 fps / 3 LT / 81.5 MB | 1013 ms / 53.0 fps / 3 LT / 247.4 MB |
| circle-text | 1098 ms / 60.0 fps / 0 LT / 59.3 MB | 1272 ms / 55.2 fps / 6 LT / 90.4 MB | 765 ms / 60.0 fps / 0 LT / 82.9 MB | N/A |
| ws-sync-two-client | — / 58.9 fps / 0 LT / 50.0 MB | — / 51.3 fps / 3 LT / 102.4 MB | — / 32.6 fps / 6 LT / 87.4 MB | — / 35.8 fps / 12 LT / 218.7 MB |
| save-reopen | 1515 ms / 54.2 fps / 0 LT / 67.3 MB | 2179 ms / 46.6 fps / 4 LT / 76.4 MB | 1744 ms / 32.3 fps / 4 LT / 101.6 MB | 2388 ms / 40.3 fps / 6 LT / 281.4 MB |

`ws-sync-two-client` reports `broadcastSeen=true` on every fixture; its latency
is not meaningful because it measures round-trip across two clients.

### Network observations

- `cold-start`: 17 requests, ~4.5 MB transferred (the full `index` bundle,
  uncompressed). HTTP cache hit rate 0%.
- `warm-start`: same 17 requests, 4 cached (23.5% hit rate on small; the
  remaining bytes are largely revalidated or fetched fresh). No `ETag`/304 on
  annotations; annotations GET returns 200 every time.
- `open-die`: 27–31 requests, 5–7 cache hits, 30–35 KB extra beyond the bundle.
- `save-reopen`: 32 requests, 9 cache hits; annotations writes re-fetch
  annotations on reopen without validation.
- Tile requests in this harness are mostly cache-served from the harness's
  injected tile counters; real tile counts are in the fixture table.

## 3. Zoom-freeze A/B at ~2% zoom

Reproduction script: `testdata/performance/profile-zoom-freeze.mjs`
(`--repeats 3 --tag g30-base2`). It builds two frontend bundles from the same
tree, swapping `frontend/src/renderer/annotations/nets.ts`:
`fixed` = current clamp/AABB reject (`96d967a`), `prefix` = pre-fix version.
It serves each via `CHIPTOOL_FRONTEND_DIST` and drives the wire-heavy fixture
at 2% zoom through pan, zoom-out, zoom-back, wobble, and pointer sweep.

| variant | sessions | outcome |
|---|---:|---|
| fixed | 3 | all 3 completed; phase 4.6 s; ~56 fps; max rAF gap 300 ms (single startup gap at ~307 ms); 22 probes, max 45 ms, 0 timeouts; 1–2 long-animation-frames |
| prefix | 3 | all 3 hung: `Runtime.evaluate: CDP timeout after 30000ms` (frozen `requestAnimationFrame`/main thread) |

Conclusion: the 2% zoom freeze is reproducible without `96d967a` and is not
reproducible with the current clamp fix. No renderer fix is needed for freeze;
any F057 work should target gesture coalescing/resize/perf-mode only if its own
measurements show a win.

## 4. Bottlenecks and priorities

Measured bottlenecks, highest individual impact first:

1. **Startup payload / main-thread parse (cold-start ~1.9 s, 4.28 MB JS, 0%
   compression).** The single `index` chunk contains every route including
   heavy RE/Analog/SPICE code. F029 (lazy routes + vendor chunks) and F017
   (async compression) directly target this. Expected: large initial JS
   transfer reduction; lazy chunks load only on navigation.
2. **Repeated annotations GETs without validators (F019).** GET always returns
   200 with full body; no `ETag`/`Cache-Control`. Worth measuring on wires
   (3.08 MB annotations). ETag `"rev-N"` + `304` removes body transfer on
   unchanged reopen/poll. `analogExport` PUT of analog layers also currently
   bypasses `withDieLock`/`writeAnnotations`/broadcast, so RE-layer edits do
   not increment `rev` or notify other clients.
3. **Textual response compression (F017).** No `br`/`gzip` for JSON or static
   assets. JSON annotations on wires are 3 MB; static JS is 4.28 MB. Async
   compression + bounded static LRU is required (contributor's synchronous
   implementation is not acceptable).
4. **Editing path FPS/long tasks (wire-create-edit, move-cells, circle-text,
   save-reopen).** Large/wires drop to 32–48 fps with 6 long tasks on the
   heaviest fixtures; heap climbs to 281 MB on wires after save-reopen and
   281 MB during many-net-labels. These are mostly renderer/React costs, not
   network. F057 rAF coalescing may shave gesture churn; profile after simpler
   packages land before deciding. Performance Mode (DPR=1/cache shrink) is not
   justified by baseline: no memory ceiling breach, no global quality loss is
   acceptable by default, and profiler shows fixed build stable. ResizeObserver
   already handles container resize in `TiledCanvas`.
5. **F020 background upload queue — research only.** No baseline evidence of
   upload queue stalls in these scenarios; defer implementation.

Contributor package assessment:

| package | decision | notes |
|---|---|---|
| F057 | ADAPT / partial | rAF coalescing + resize already partially present; skip DPR=1/cache shrink unless measured; no performance-mode toggle unless needed |
| F019 | ADAPT | adopt ETag/304 + analogExport lock/notify; add tests and verify all rev paths |
| F017 | REIMPLEMENT | contributor uses sync `brotliCompressSync`/`gzipSync`; rebuild async with q-values, Vary, length, ETag compatibility, static LRU |
| F029 | ADAPT | lazy routes + vendor `manualChunks`; keep all current routes, no Stitch/Admin |
| F020 | DEFER | research note in final report only |
| F031 | Gate 4 | minimal dark/light via existing tokens/preferences; not part of Gate 3 |

## 5. Next steps (Gate 3)

Planned commits, one per independent package:

1. G3.0 docs + harness + plan update (control point).
2. F019 ETag/304 + analogExport write path/lock/broadcast + tests.
3. F017 async compression middleware + static cache + tests + latency/size
   measurements.
4. F029 lazy routes + vendor chunks + build/smoke verification.
5. F057 only if warranted by re-profiling (rAF coalescing); otherwise document
   recorded decision and keep code unchanged.
6. Re-run benchmark (`small`, `large`, `wires`, 3 repeats) and capture
   before/after table in `docs/reports/gate3-final-report.md`; note unconfirmed gains
   and deferred items.
