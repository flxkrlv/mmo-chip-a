# Gate 3 — Final Performance Report

**Date:** 2026-12-23
**Branch:** `integration/analog-re-wip`
**Baseline commit:** `5662cfb` (per raw meta; harness committed at `a37fd76`)
**Final Gate 3 commit:** `3a047c0` (F019 `62228a3`, F017 `bd54fba`, F029 `3a047c0`; Gate 4/F031 `8d0ee8c`, not pushed)
**Status:** Complete locally; awaiting acceptance; Gate 5 not started.
**Raw data:** `testdata/performance/.out/results/g30-base2/` (baseline),
`testdata/performance/.out/results/g33-after2/` (after packages)
**Harness:** `testdata/performance/run-bench.mjs`, `prepare-data.mjs`,
`summarize-results.mjs`, `lib/cdp.mjs`, `profile-zoom-freeze.mjs`

Baseline numbers come from `g30-base2` (HEAD `5662cfb`, 3 repeats, fixtures
small/medium/large/wires). After numbers come from `g33-after2` (HEAD
`3a047c0`, 3 repeats, fixtures small/large/wires — medium was not re-run).
Same machine (Ryzen 5 5600, 32 GB), Node `v24.22.3`, Edge `159.0.4402.78`
headless, 1440×900, DPR 1, fresh profile per repeat, `JWT_SECRET` empty,
isolated `CHIPTOOL_DATA_ROOT`.

## 1. Packages shipped

| Package | Commit | Change | Files |
|---|---|---|---|
| G3.0 | `a37fd76` | Measured baseline, harness, bottleneck list, rolling decision notes | `docs/reports/gate3-performance-baseline.md`, `testdata/performance/**` |
| G3.1 / F019 | `62228a3` | Annotations GET `ETag: W/"rev-N"` + `Cache-Control: no-cache` + `If-None-Match` → `304` empty; analog-layers PUT goes through `withDieLock`/`readAnnotations`/`writeAnnotations` and `onAnnotationsChanged(dieId, rev, originClientId)`; tests | `backend/src/api/annotations.ts`, `analogExport.ts`, `app.ts`, `annotationsPersistence.test.ts`, `package.json` |
| G3.2 / F017 | `bd54fba` | Async Brotli/gzip compression middleware (`httpCompression.ts`), q-value/wildcard `Accept-Encoding` parser, `Vary`, weak ETags for encoded representations, bounded static LRU keyed path+mtime+size+encoding; tests + measurements | `backend/src/httpCompression.ts`, `httpCompression.test.ts`, `app.ts`, `annotationsPersistence.test.ts`, `package.json` |
| G3.3 / F029 | `3a047c0` | All 9 pages lazy-loaded via `React.lazy` + `Suspense` (`RouteFallback`); Vite `manualChunks` splits `vendor-react` / `vendor-tanstack` | `frontend/src/App.tsx`, `frontend/vite.config.ts` |
| G3.4 / F057 | not applied | No code change; evidence showed current clamp fix already removes 2% zoom freeze and gesture paths already 60 fps; DPR=1/cache/smoothing changes rejected for default quality | — |
| G3.5 / F020 | research only | Deferred; no baseline evidence of upload queue stalls | note only |

## 2. Optimization table

Numbers are medians of 3 repeats unless noted; `/` separates small/large/wires
fixtures. `before → after` values from summary tables. Because post-change
startup runs showed high variance (see §4), treat latency deltas as
directional unless explicitly called confirmed.

| Optimization | Bottleneck | Before | After | Delta | Commit | Rollback | Limitations |
|---|---|---|---|---|---|---|---|
| F029 lazy routes + vendor chunks | Single `index` chunk loaded all route/RE/Analog/SPICE code at startup (4,281,789 B) | Initial `index`: 4,281,789 B; cold-start request bytes ~4.50 MB (17 req) | `index`: 99,314 B; `DieViewerPage` 1,663,545 B lazy, `AnalogNetlistPage` 534,238 B, `RECellPage` 175,576 B; vendor-react 232,445 B, vendor-tanstack 45,429 B | Initial entry −97.7%; cold-start transferred bytes 4,503,631 → 652,148 B (small), encoded 221,582 B | `3a047c0` | `git revert 3a047c0` | 20,195,925 B `spiceWorker` still dominates total bundle; Vite >500 kB warning remains (pre-existing large chunk; `manualChunks` warning text includes config hint); lazy route chunks load on navigation; all 9 route URLs smoke-tested previously |
| F019 ETag/304 + analogExport broadcast | Repeated annotations GET always 200 with full body (wires 3,085,646 B); analog-layers PUT bypassed writer lock/rev/broadcast | GET always 200 full body; no ETag/304; analog layers not incrementing `rev`/notifying | `ETag: W/"rev-N"`, `Cache-Control: no-cache`; matching `If-None-Match` returns 304 empty; analog layers write under die lock, bump rev, broadcast excluding origin client | Repeat unchanged GET becomes empty 304; rev-consistent conditional protocol verified by tests | `62228a3` | `git revert 62228a3` | Weak ETag; clients must revalidate (no-cache, no max-age); isolated latency gain not separately benchmarked; tests cover GET/PUT/analogExport/write-path rev increments |
| F017 async Brotli/gzip + static LRU | Uncompressed JSON/static responses; synchronous contributor implementation rejected | Wires annotations GET ×20 identity: 1,973,086 B, median 20.94 ms, p95 25.64 ms; static bundle 4.50 MB uncompressed | gzip: 554,767 B, median 55.92 ms, p95 59.74 ms; Brotli: 539,963 B, median 35.96 ms, p95 57.36 ms (~73% smaller on wires annotations) | Annotation payload ~73% smaller with br; compression adds ~15–35 ms median on that fixture; cold-start encoded bytes 4,493,561 → 221,582 B | `bd54fba` | `git revert bd54fba` | CPU cost on large uncompressed JSON; static cache bounded LRU; request `Accept-Encoding` required; root `/` SPA fallback HTML (1.2 KB) remains uncompressed, direct `/index.html` compressed; weak encoded ETags vary by representation |
| F057 performance mode | Suspected renderer/gesture freeze at ~2% zoom; editing fps dips below 60 on large/wires | 2% zoom freeze reproduced only without clamp fix `96d967a` (3/3 hang on prefix variant, 0/3 on fixed); gesture scenarios 60 fps baseline; wires editing 43.6 fps, large 45.6 fps | Fixed variant already completes (3/3, ~56 fps, no timeout); renderer already has rAF scheduling and `TiledCanvas` has `ResizeObserver` | No change | n/a | n/a | Default DPR=1, cache shrink or image smoothing off would violate default quality requirement; Performance Mode not justified by baseline (no memory ceiling breach); optional toggle deferred unless future profiling proves a win |
| F020 background upload queue | Hypothesized upload queue stall | Not observed in baseline scenarios | Not implemented | — | n/a | n/a | Research note only, Deferred per plan; revisit with targeted upload profiling |

## 3. Baseline vs after benchmark summary

Medians of 3 repeats (`after` run from HEAD `3a047c0`). Table: action latency
ms / fps / long tasks total / median JS heap MB. Network columns: requests,
request bytes, encoded bytes.

### Startup

| fixture | scenario | before | after | request bytes | encoded bytes |
|---|---|---:|---:|---:|---:|
| small | cold-start | 1933 / 31.4 / 3 / 18.0 | 1853 / 60 / 0 / 3.4 | 4,503,631→652,148 | 4,493,561→221,582 |
| large | cold-start | 1947 / 31.3 / 3 / 18.0 | 2467 / 60 / 0 / 3.4 | 4,503,547→652,148 | 4,493,477→221,582 |
| wires | cold-start | 1896 / 30.0 / 3 / 18.1 | 2554 / 60 / 0 / 3.4 | 4,503,631→652,232 | 4,493,561→221,666 |
| small | warm-start | 728 / 42.1 / 3 / 18.0 | 724 / 60 / 0 / 3.3 | cache hits | 1430→1483 |
| large | warm-start | 929 / 48.0 / 3 / 18.0 | 596 / 60 / 0 / 3.4 | cache hits | 1346→1567 |
| wires | warm-start | 710 / 45.7 / 3 / 18.1 | 647 / 60 / 0 / 3.4 | cache hits | 1430→1567 |

### Viewer, editing, sync, persistence (selected)

| scenario | fixture | before (ms / fps / LT / heap) | after (ms / fps / LT / heap) |
|---|---|---|---|
| open-die | small | 982 / 53.6 / 0 / 20.6 | 1398 / 55.6 / 4 / 13.8 |
| open-die | large | 1468 / 39.5 / 8 / 35.8 | 1469 / 38.5 / 8 / 21.5 |
| open-die | wires | 1395 / 40.8 / 6 / 46.7 | 1443 / 41.6 / 9 / 23.2 |
| pan-large-micrograph | small / large / wires | 1173/60/0/33.3, 1052/60/0/46.8, 1033/60/0/67.5 | 1025/60/0/21.8, 1121/60/0/28.6, 1121/60/0/47.1 |
| zoom-overview-to-devices | small / large / wires | 911/60/0/36.3, 757/60/0/36.4, 762/60/0/76.5 | 759/60/0/26.0, 1035/60/0/35.2, 1071/59/0/79.5 |
| zoom-to-2pct-and-back | small / large / wires | 2298/60/0/49.6, 1472/60/0/62.6, 1453/57.9/0/90.9 | 1994/60/0/15.7, 1486/60/0/42.0, 1477/58.5/0/70.5 |
| layer-toggle | small / large / wires | 651/60/0/49.3, 1014/60/0/59.4, 1245/55.8/1/136.7 | 653/60/0/18.7, 1107/60/0/43.5, 1232/55/2/113.2 |
| overlays-toggle | small / large / wires | 878/60/0/60.4, 1043/60/0/87.3, 1406/58.6/0/145.8 | 876/60/0/21.4, 1014/60/0/47.7, 1031/57.1/1/136.1 |
| multi-layer-preview | small / large / wires | 599/60/0/32.6, 610/60/0/60.1, 753/57.3/0/177.3 | 714/60/0/38.6, 599/60/0/61.4, 1045/58.9/0/155.8 |
| wire-create-edit | small / large / wires | 893/60/0/49.6, 1202/45.6/6/79.2, 1229/43.6/6/220.4 | 608/60/0/31.1, 928/37.2/6/70.1, 1257/42.4/7/167.0 |
| move-cell-instances | small / large | 968/60/0/41.9, 1201/48.2/6/82.5 | 988/60/0/16.4, 824/41.3/6/38.8 |
| open-cell-re | small / large | 436/60/0/52.1, 884/60/0/106.4 | 445/60/0/35.8, 491/60/0/49.8 |
| many-net-labels | small / large / wires | 927/60/0/46.3, 605/56.7/3/81.5, 1013/53/3/247.4 | 613/60/0/24.5, 847/57.6/3/35.0, 1075/53.3/3/177.8 |
| circle-text | small / large | 1098/60/0/59.3, 765/60/0/82.9 | 1120/60/0/39.2, 788/60/0/41.7 |
| ws-sync-two-client | small / large / wires | n/a / 58.9/0/50.0, 32.6/6/87.4, 35.8/12/218.7 | n/a / 60/0/35.7, 38.4/6/65.1, 36/13/210.2 |
| save-reopen | small / large / wires | 1515/54.2/0/67.3, 1744/32.3/4/101.6, 2388/40.3/6/281.4 | 2030/58.3/0/45.4, 1935/38.9/4/53.6, 1936/43.9/7/208.3 |

Network changes observed:

- Cold-start request count rose 17 → 26 because lazy route/vendor chunks load
  as separate requests, but bytes transferred dropped ~85% (request bytes) and
  ~95% (encoded bytes); HTTP encoding became effective (`encoded` close to
  `requestBytes` baseline vs ~220 KB after).
- `open-die` request bytes dropped from ~4.6–6.6 MB to ~3.2–5.2 MB; encoded
  bytes ~0.79–1.33 MB; request count 27–30 → 52–55 due to additional chunk and
  revalidation requests.
- `save-reopen` request bytes dropped ~29–34%; encoded bytes 30 KB/395 KB/
  1.98 MB → 7 KB/114 KB/545 KB.

## 4. Variance, unconfirmed scenarios, regressions

The post-change benchmark run (`g33-after2`) was materially noisier than the
baseline. Raw repeats show:

- large cold-start: 1691, 2467, 18150 ms (one extreme outlier; median 2467 vs
  baseline tight 1873–1953 ms). Excluding the outlier the other two are at or
  below baseline, but with n=2 no win is claimed.
- wires cold-start: 1650, 2554, 3081 ms vs baseline 1880–1916 ms. Scattered
  startup variance; no confirmed regression cause proven. Browser launch/CPU
  contention or cache/disk behavior may contribute; a clean repeat is needed
  before claiming either win or loss.
- small cold-start: 1845–1857 ms after vs 1858–2347 ms before — suggests
  improvement, but not enough to claim statistical significance.
- open-die small: 1398 ms after vs 982 ms before with 4 long tasks vs 0;
  large/wires essentially flat. Small open-die regression is unconfirmed as
  causal to F029/F017 (increased request count / chunk fetch timing under
  headless harness) and should be re-measured.
- `wire-create-edit` small improved 893→608 ms, but large fps fell 45.6→37.2
  and wires latency/FPS slightly worse; `move-cell-instances` large fps
  48.2→41.3 during same run. These editing-duty numbers may be dominated by
  runtime variance rather than network packages (those scenarios issue only
  one request); no claim of editing FPS improvement.
- `multi-layer-preview` wires 753→1045 ms (all fps ~58–59); `many-net-labels`
  large 605→847 ms but 56.7→57.6 fps and heap 81.5→35.0 MB; treat latency
  deltas as noise unless repeated.
- Heap medians consistently lower after (JS heap on startup 18 → 3.4 MB, save
  reopen wires 281 → 208 MB) likely due smaller startup chunk and lazy routes,
  but `performance.memory` also varies with V8 GC timing; directional only.

Confirmed results (not dependent on noisy latency medians):

- F019 protocol tests: ETag/304/rev increment/broadcast; annotations write and
  analog layers write paths tested.
- F017 behavior: compression negotiation, q=0, Vary, HEAD, 304/ETag, async
  compression tests; isolated annotation payload measurement (73% smaller,
  ~15–35 ms added median cost).
- F029 production build + all 9 route direct-URL smoke passed; initial entry
  chunk 4.28 MB → 99 kB verified from built assets.
- F057: zoom-freeze A/B (fixed completes all 3, prefix hangs all 3); no
  renderer change needed.
- Test suites after final Gate 3/4 tree: frontend 697 tests + new theme test
  (698 total when included), backend 320 tests (313 pass, 7 pre-existing skip,
  0 fail), typecheck/build clean.

## 5. Verification after Gate 3 packages

- `npm test -w backend`: 320 tests, 313 pass, 7 skipped (pre-existing: vips CLI,
  lm2937 real-world fixture, clipper-dependent analog-extraction, etc.), 0 fail.
- `npm test -w frontend`: 85 files, 697 passed (plus theme unit test added in
  Gate 4 → 86 files / 698 tests).
- `npx tsc --noEmit -p frontend/tsconfig.json`: clean.
- `npm run build -w backend`: clean.
- `npm run build -w frontend`: clean production build; only pre-existing
  chunk-size warning remains.
- ZIP/project round-trip and fixture tests pass within backend suite
  (`projectRoundTrip.test.ts`, `annotationsPersistence.test.ts`, etc.).
- No destructive git operations; Gate 3–4 commits remain local until explicit
  permission to push.

## 6. Deferred / open items

- F020 background upload queue: research only, no implementation.
- Optional F057 Performance Mode: not implemented; quality-preserving default
  kept. Revisit only if new profiling identifies a specific user-visible gap.
- Rerun clean startup/open-die benchmarks (ideally longer repeats, separate
  cold-start machine warmup, outlier handling) if acceptance requires
  statistical proof of cold-start improvement.
- Gate 5 not started; pending separate approval and checklist.
