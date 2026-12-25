# Gate 10 — Electron vs Tauri Benchmark Report

Date: 2026-12-25 (local build host, Windows x64).
Branch: `integration/tauri-desktop`.
Scope: packaged desktop shell comparison (launch, DOM readiness, bridge, IPC,
idle resources, close) plus engineering/electrical regression checks. Full
die-viewer image benchmarks were not run because the real `data/` die fixtures
are not present in this checkout (see Limitations).

## 1. Environment and inputs

| Item | Value |
| --- | --- |
| Host | win32 x64, Windows 10.0.26100, 12 logical CPUs, 31.9 GB RAM |
| Harness Node | v24.22.3 |
| Date | 2026-12-25T17:09:13.217Z |
| Runs | 5 per shell, cold + warm = 20 launches, all OK, 0 forced kills |
| Electron binary | `desktop/build/dist/win-unpacked/mmo-chip.exe` (built after final backend changes) |
| Tauri binary | `desktop-tauri/build/testdata/portable-extracted/mmo-chip.exe` (extracted from `dist-tauri/...-portable.zip`) |
| Idle settle | 2500 ms after DOM/bridge ready |
| IPC samples | 30 per launch |
| Harness | `testdata/performance/desktop-bench.mjs --runs 5 --tag gate10` |

Each shell runs in local mode against the packaged backend with an isolated
temporary profile. Cold uses a fresh profile each run; warm reuses the same
profile immediately after the cold run. CDP measures backend health, DOM
readiness, `window.chipDesktop` bridge readiness, bridge IPC round-trip, idle
working/private memory and process count, and close-to-exit time while checking
that the backend port is released.

Raw data: `testdata/performance/.out/desktop-bench/gate10/results.json`
(gitignored). Console log kept at `desktop-tauri/build/desktop-bench-final.log`
(gitignored).

## 2. Results — timings (milliseconds, median with min–max where shown)

| Metric | Phase | Electron | Tauri | Delta (Tauri − Electron) |
| --- | --- | --- | --- | --- |
| Backend health | cold | 923.2 (919.4–950.2) | 702.2 (699.0–731.9) | −221.0 ms (−23.9%) |
| Backend health | warm | 918.6 (910.0–945.0) | 695.7 (690.1–697.0) | −222.9 ms (−24.3%) |
| DOM ready | cold | 2290.6 (2245.1–2343.4) | 2330.7 (2323.4–2385.8) | +40.1 ms (+1.8%) |
| DOM ready | warm | 1462.2 (1447.6–1473.2) | 1474.0 (1454.3–1495.4) | +11.8 ms (+0.8%) |
| Bridge ready | cold | 2300.7 (2249.5–2348.8) | 2340.2 (2333.3–2401.9) | +39.5 ms (+1.7%) |
| Bridge ready | warm | 1466.1 (1448.9–1482.9) | 1482.1 (1471.1–1506.6) | +16.0 ms (+1.1%) |
| Bridge IPC round-trip | cold | 0.5 (0.5–0.6) | 1.2 (1.2–1.3) | +0.7 ms |
| Bridge IPC round-trip | warm | 0.5 (0.5–0.6) | 1.3 (1.2–1.3) | +0.8 ms |
| Close to process exit | cold | 140.5 (133.6–142.5) | 242.2 (164.1–244.6) | +101.7 ms |
| Close to process exit | warm | 122.0 (116.7–138.0) | 103.8 (92.2–260.8) | −18.2 ms |

Observations:

- Tauri reaches backend health about 220 ms sooner in both phases (smaller
  shell startup before spawning the backend).
- Once the Node backend's `/api/health/` responds, the remaining time to DOM
  and bridge readiness is within ~40 ms cold and ~16 ms warm; the bulk of the
  launch is backend start plus WebView/Chromium page load.
- Warmed profile cuts DOM-ready time by ~0.83–0.86 s for both shells
  (Electron 2290.6 → 1462.2; Tauri 2330.7 → 1474.0).
- Bridge IPC is async Tauri command dispatch (~1.2–1.3 ms) vs Electron
  `ipcRenderer.invoke` (~0.5 ms), still sub-2 ms.
- Tauri close is bimodal and noisy: warm samples were 92.2, 260.8, 250.1,
  103.8, 97.7 ms (three fast, two slow), cold 164.1–244.6 ms. Electron close
  was stable at 116.7–142.5 ms. All 20 runs exited cleanly without forced
  kills and with the backend port closed; no forced-kill fallback was used.

## 3. Results — idle memory and process count

| Metric | Phase | Electron | Tauri | Delta |
| --- | --- | --- | --- | --- |
| Working set (MB) | cold | 453.3 (451.9–457.1) | 448.7 (448.1–452.4) | −4.6 MB (−1.0%) |
| Working set (MB) | warm | 449.6 (449.2–451.7) | 461.1 (454.9–462.7) | +11.5 MB (+2.6%) |
| Private bytes (MB) | cold | 352.3 (345.3–360.0) | 421.7 (420.7–426.4) | +69.4 MB (+19.7%) |
| Private bytes (MB) | warm | 351.7 (350.3–353.0) | 419.9 (418.5–421.3) | +68.2 MB (+19.4%) |
| Process count | cold/warm | 5 | 8 | +3 processes |

Process-tree composition (harness samples named processes; the root shell
executable itself is excluded from the per-name tree sums):

- Electron: all five processes are `mmo-chip-app.exe`; working set ≈450 MB,
  private ≈350 MB.
- Tauri cold: `node.exe` 109.9–110.7 MB, `msedgewebview2.exe`
  328.3–331.9 MB, `conhost.exe` 9.7 MB; warm: `node.exe` 105.7–106.9 MB,
  `msedgewebview2.exe` 338.9–347.2 MB, `conhost.exe` 9.7–9.8 MB.

Tauri working set is comparable (slightly lower cold, slightly higher warm),
but private bytes are ~19–20% higher and there are three more processes because
the app's Node backend is a separate bundled `node.exe` (plus WebView2
processes) instead of sharing Electron's app process tree. Electron's preload
and renderer run inside its Chromium processes; Tauri relies on the
system-installed WebView2 Runtime.

## 4. Results — artifact sizes

| Artifact | Bytes | MiB | Notes |
| --- | --- | --- | --- |
| Tauri NSIS setup `mmo-chip-a-windows-x64-setup.exe` | 73,799,054 | 70.4 | Current-user installer; WebView2 bootstrapper |
| Tauri portable ZIP `mmo-chip-a-windows-x64-portable.zip` | 125,544,345 | 119.7 | Extract-and-run tree |
| Tauri MSI `mmo-chip-a-windows-x64.msi` | 122,122,976 | 116.5 | WiX en-US |
| Electron ZIP `desktop/build/dist/mmo-chip-2.1.0-win.zip` | 193,906,237 | 184.9 | Zip of unpacked Electron app |
| Tauri extracted portable tree (clean ZIP payload) | — | 358.4 | 5,657 files (profiles generated at run time add files) |
| Electron unpacked `win-unpacked` | — | 534.9 | 5,724 files |
| Tauri `mmo-chip.exe` | 4,761,600 | 4.54 | Needs `WebView2Loader.dll` (160,880 bytes) + resources + Node runtime |
| Electron `mmo-chip-app.exe` | 188,784,128 | 180.0 | Chromium embedded |

Relative to the Electron distribution ZIP, the Tauri NSIS setup is 61.9%
smaller (70.4 vs 184.9 MiB) and the Tauri portable ZIP is 35.3% smaller
(119.7 vs 184.9 MiB). The comparison is between a Tauri installer/portable ZIP
and an Electron ZIP of the unpacked app, with Tauri using the system WebView2
Runtime instead of bundling Chromium. The extracted Tauri tree is smaller than
Electron (358.4 vs 534.9 MiB, 5,657 vs 5,724 files) despite bundling Node.js,
because Chromium/Electron is not duplicated.

## 5. Engineering and electrical regression checks

| Check | Result |
| --- | --- |
| Backend tests (`npm test -w backend`, `JWT_SECRET` cleared) | 355 tests: 348 pass, 7 skipped, 0 fail (baseline 353: 346 pass, 7 skipped) |
| Frontend tests (`npm test -w frontend`) | 101 files, 789 tests pass |
| Typecheck + production build (`npm run build`) | Pass; Vite reports only the existing >500 kB chunk warnings |
| Rust tests (`cargo test` with `1.97.0-x86_64-pc-windows-gnu`) | 17 passed, 0 failed |
| Electron rebuild (`npm run desktop:build:win`) | Pass after final backend changes; staged backend contains `instanceLock.js` and health instance header |
| Tauri release build (`npm run desktop:tauri:build:win`) | Pass; `mmo-chip.exe` + `WebView2Loader.dll`, NSIS and MSI produced |
| Tauri `spiceSimTool.test.ts` against packaged Tauri ngspice | 24/24 pass |
| Tauri `spiceSimTool.test.ts` against packaged Electron ngspice | 24/24 pass |
| Packaged ngspice run comparison | Both exit 0; normalized output 890 lines each, 0 line differences |
| Bandgap operating-point row (both) | `0 9.109818e-01 2.769030e-02 4.980103e+00 5.000000e+00` |

Electrical comparison logs are in `desktop-tauri/build/testdata/electrical/`
(`electron-op.txt`, `tauri-op.txt`; gitignored). No frontend or backend test
was modified or weakened; the two new backend tests cover the data-root lock.

## 6. Packaged smoke tests

| Scenario | Result |
| --- | --- |
| NSIS silent install, launch, health/API, bridge `info()`, `window("close")`, uninstall | Pass |
| Installed exe with `--local --user-data-dir=<temp>` | Backend on requested port 3178; clean exit and backend port closed |
| MSI administrative extraction (`msiexec /a ... TARGETDIR=...`) | Exit 0; extracted `mmo-chip.exe`, `WebView2Loader.dll`, `resources/`, `installers/`; extracted exe booted on 3176 and spawned `resources/runtime/node.exe` |
| Portable ZIP extraction (`tar -xf`) and `--local --portable` | Pass; created `portable-data/{data,logs,webview,connection.json,window.json}`; backend on 3177; bridge `info()` returned `{platform:"win32",version:"2.1.0",backendUrl:"http://127.0.0.1:3177/",frameless:true,mlSidecar:false}`; `window("close")` exited and released port |
| Modes/CDP checks during development | local, port fallback, `--serve` + tray + single instance, `--connect` persisted remote with no bridge/IPC capability, unreachable `--connect` preflight, `--dev-vite`, portable mode, data-root lock conflict, off-screen window clamp |

Full MSI install/uninstall UI was not exercised; only administrative extraction
and launch. Linux bundles were not built or run on a Linux host in this
session.

## 7. Limitations and threats to validity

- Single host, five runs per phase. Timings include OS cache and background
  noise; medians and ranges are reported instead of a single number.
- Tauri uses the machine's WebView2 Runtime; Electron bundles Chromium. Version
  differences and shared WebView2 processes affect memory and startup numbers.
- The harness measures launch, bridge, idle resources and close. It does not
  run the 16-scenario die viewer benchmark because the real die fixtures under
  `data/` are absent; `prepare-data.mjs` requires them for medium/large/wires
  fixtures.
- `workingSetMB` in per-name `byNameMB` excludes the root shell process by
  design, so named sums can be lower than the sampled total working set.
- Tauri close latency variance is real on this host; no forced kills occurred,
  but close should be watched in manual acceptance.

## 8. Recommendation

Tauri is a workable replacement for the shell, not a drop-in performance win in
every dimension:

- Gains: ~220 ms faster backend readiness, near-parity DOM/bridge start, ~62%
  smaller installer and ~35% smaller portable download, smaller extracted tree,
  no sandbox-disable workaround, no Chromium bundle.
- Costs: ~19–20% more idle private memory, 8 vs 5 processes, slightly higher
  warm working set, higher and noisier close latency, a bundled Node.js runtime
  and WebView2 dependency, plus unsigned-installer and Linux-unverified gaps.

Recommended path: keep Tauri as the migration candidate and proceed to manual
GUI acceptance on Windows and a real Linux CI run before switching the default
download; keep Electron in `desktop/` until those pass. Re-run the electrical
and (with real fixtures present) the 16-scenario UI benchmark after any shell
change.
