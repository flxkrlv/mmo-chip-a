# Gate 10 — Tauri 2 Desktop Migration Final Report

Date: 2026-12-25
Branch: `integration/tauri-desktop`
Worktree: `F:\MMOCHIP\boron\mmo-chip-a-tauri`
Status: **complete for local Windows build and automated verification; ready
for manual GUI acceptance.** No push, merge, release, or Electron deletion was
performed. Electron remains in `desktop/` untouched.

## 1. Scope and outcome

The Electron desktop shell was ported to a Tauri 2 shell in `desktop-tauri/`
while keeping the existing React frontend, Node backend, staging pipeline,
launch modes, user data layout, and `window.chipDesktop` contract:

- no Rust backend rewrite, no Bun, no Node SEA, no duplicated frontend/backend;
- bundled official **Node.js v24.24.0 LTS** runtime runs the existing backend;
- Tauri windows are created at runtime for the resolved mode (`--local`,
  default, `--serve`, `--connect`, `--dev-vite`);
- local Tauri mode binds the backend to `127.0.0.1`; `--serve` keeps network
  exposure;
- runtime capabilities are minimal and absent in `--connect`; local pages get
  only the three `window.chipDesktop` commands;
- Electron-compatible `%APPDATA%\mmo-chip` data (`data/`, `window.json`,
  `connection.json`, `logs/`) plus explicit `--portable` and
  `--user-data-dir=` modes;
- a shared backend instance lock prevents simultaneous writers to one data
  root across Electron, Tauri, and direct backend launches;
- Windows NSIS installer, WiX MSI, and portable ZIP built and smoke-tested;
- Linux AppImage/deb/rpm build commands and CI job added, not runtime-tested
  on a Linux host;
- Electron was rebuilt after the backend changes for an apples-to-apples
  benchmark and electrical regression comparison.

## 2. Commits

| Package | Commit | Contents |
| --- | --- | --- |
| Backend safety | `a7dd1603e100f536d29b9d5c854f90538938943b` | `X-ChipTool-Instance` health header, `CHIPTOOL_HOST` binding, `<dataRoot>/.instance.lock` with stale-PID reclaim and shutdown release, tests. |
| Tauri shell + tooling | `2dd1158690e4a61f7ef6229740a04cb349d1e38d` | `desktop-tauri/` shell, capabilities, bridge, staging support, pinned Node runtime fetch, Windows artifact packaging, version bump support. |
| Docs, CI, benchmark | See `git log --oneline -3` on `integration/tauri-desktop`; the documentation commit adds this report and the follow-up records its hash. | Migration design, build guide, benchmark/final reports, README updates, CI workflow, desktop benchmark harness. |

The documentation commit hash is recorded in the immediate follow-up commit
and in the handoff message. No history was rewritten and nothing was pushed.

## 3. What changed

### Backend (additive, shared by both shells)

- `backend/src/api/health.ts` returns `X-ChipTool-Instance` when
  `CHIPTOOL_DESKTOP_INSTANCE` is set; the shell only attaches after matching
  this header on `/api/health/` while the spawned child is alive.
- `backend/src/config.ts` reads `CHIPTOOL_HOST`; empty keeps the existing
  all-interfaces default. Tauri local sets `127.0.0.1`; `--serve` removes it.
- `backend/src/instanceLock.ts` takes an exclusive `.instance.lock` under the
  data root before `ensureDataStore`, records owner PID/start time, reclaims a
  stale dead-PID lock once, and releases on normal exit, SIGINT and SIGTERM.
- `backend/src/instanceLock.test.ts` adds two tests.

### Tauri shell (`desktop-tauri/src-tauri/`)

Rust modules: `cli`, `state`, `paths`, `backend`, `process`, `sidecar`,
`window`, `bridge`, `security`, `tray`, `logging`, `dialog`, plus `main.rs`,
`lib.rs` and `bridge.js`; pinned `tauri 2.13.1`, `tauri-build 2.8.1`,
`tauri-plugin-single-instance 2.5.5`, `@tauri-apps/cli 2.13.1`.

Highlights:

- **Launch modes**: precedence mirrors Electron (`--serve` /
  `MMOCHECK_ROLE=server` > `--dev-vite` > `--local` > `--connect` > persisted
  `connection.json` > local). Default local keeps `connection.json` local only
  when `--local` is passed; `--connect` normalises `host:port` and persists
  remote mode.
- **Process management**: backend and optional ML sidecar run through
  `ManagedChild`; Windows Job Objects use `KILL_ON_JOB_CLOSE`, Unix uses a new
  process group with SIGTERM then SIGKILL. Ordered teardown stops the backend
  before the sidecar, matches Electron's tray-then-backend ordering, and is
  idempotent.
- **Window**: frameless local window with Electron-compatible `window.json`
  bounds, clamp for off-screen geometry, debounced saves, maximize state push,
  serve-mode hide-on-close, native decorations in `--connect`.
- **Bridge**: `window.chipDesktop` init script is injected only when bridge is enabled;
  commands re-check enabled flag, window label `main`, and caller origin.
  `window.chipDesktop` surface: `platform`, `frameless`, `isDesktop`, `info()`,
  `window(minimize|toggle-maximize|close)`, `onState(listener)`.
  `info().backendUrl` has a trailing slash in Tauri; the SPA handles both forms.
- **Security**: no static capabilities; one runtime capability for the main
  window's launch origin grants only `allow-desktop-info`,
  `allow-desktop-window`, `allow-desktop-drag`. `--connect` registers none.
  Navigation allows only same-origin http(s) and `about:blank`; external http(s)
  links go to the system browser as a single argv entry; other schemes and new
  in-app windows are blocked. No sandbox-disable workaround. Remote pages get
  no bridge, no capability, and no preload script.
- **Tray/serve**: 16×16 green-dot tray, backend/LAN URLs, copy link, open
  window, quit; single-instance plugin forwards second launches to the primary
  instance.
- **Assets/config**: `tauri.conf.json` has no startup windows, `withGlobalTauri:
  false`, `csp: null`, asset protocol disabled, `frontendDist` is a minimal
  `ui-fallback/index.html`; real pages are served by the backend/Vite/remote.
- **GNU Windows toolchain**: `webview2-com-sys = "=0.39.1"` GNU-only
  build-dependency plus `build.rs` copies `WebView2Loader.dll` next to the
  built exe. On the build host the working toolchain was
  `1.97.0-x86_64-pc-windows-gnu`; no repository-wide override committed.

### Staging, runtime, packaging and scripts

- `scripts/fetch-node-runtime.mjs` pins Node v24.24.0 LTS archives and SHA-256
  hashes for win32-x64 and linux-x64 (tar.xz + tar.gz fallback), verifies on
  every cache hit/download, stages only `node(.exe)`, `LICENSE`, `VERSION`.
- `scripts/stage-desktop.mjs --target tauri` reuses the Electron staging
  pipeline to `desktop-tauri/build/staging/resources/` and separates optional
  ML installers into `desktop-tauri/build/staging/installers/`.
- `scripts/fetch-desktop-bins.mjs --target tauri` shares the ngspice/vyges-lvs
  fetch logic for the Tauri staging tree.
- `scripts/package-tauri-artifacts.mjs` copies NSIS/MSI outputs under stable
  release names into gitignored `dist-tauri/`, builds the portable ZIP, and
  writes `SHA256SUMS.txt`.
- `scripts/set-version.mjs` updates `desktop-tauri/package.json`,
  `package-lock.json`, `tauri.conf.json`, and `Cargo.toml`.
- `package.json` adds `desktop:tauri:*` scripts; `.gitignore` and
  `desktop-tauri/.gitignore` exclude `dist-tauri/`, `.node-cache/`, `build/`,
  `target/`, `gen/` and logs.

### CI and docs

- `.github/workflows/tauri-desktop.yml`: Windows job runs tests, production
  build, Rust tests, NSIS/MSI build, portable packaging and uploads
  `dist-tauri/*`; Linux job installs WebKitGTK/GTK/AppIndicator/patchelf/rpm/
  libfuse2, runs tests/build, builds AppImage/deb/rpm and uploads bundles.
  Triggers: `workflow_dispatch`, `tauri-v*` tags, and pull requests touching
  relevant paths. Workflow was not run on GitHub in this session.
- `docs/TAURI_MIGRATION_DESIGN.md`: architecture, modes, lifecycle, bridge,
  security, data, runtime, packaging, rejected alternatives, limitations.
- `docs/TAURI_BUILD.md`: build commands, prerequisites, toolchain note,
  runtime pin table, packaging layout, modes, user data, CI, limitations.
- `docs/gate10-benchmark-report.md`: methodology, raw medians/ranges, memory,
  artifact sizes, regressions, recommendation.
- `README.md` and `README.ru.md`: Tauri section, docs links, loopback note.
- `docs/DESKTOP_BUILD.md`: Tauri pointer and shared data-lock note; Electron
  content retained.
- `testdata/performance/README.md` and
  `testdata/performance/desktop-bench.mjs`: launch/bridge/memory/close harness
  with a warm-profile fix (cold clears the profile; warm reuses it).

## 4. Verification evidence

| Check | Result |
| --- | --- |
| Backend tests (`npm test -w backend`, `JWT_SECRET` cleared) | 355 tests, 348 pass, 7 skipped, 0 fail (baseline 353: 346 pass/7 skipped; +2 new lock tests) |
| Frontend tests (`npm test -w frontend`) | 101 files, 789 tests passed |
| Full build/typecheck (`npm run build`) | Pass; only Vite's chunk-size warnings |
| Rust tests (`cargo test`, GNU 1.97.0 toolchain) | 17 passed, 0 failed |
| Electron rebuild after backend changes | Pass; `desktop/build/dist/win-unpacked/resources/app/backend/dist/instanceLock.js` and health header present; `mmo-chip-2.1.0-win.zip` rebuilt |
| Tauri debug/release build | Pass; `mmo-chip.exe` 4,761,600 bytes + `WebView2Loader.dll` 160,880 bytes |
| NSIS bundle | `mmo-chip_2.1.0_x64-setup.exe`, 73,799,054 bytes |
| MSI bundle | `mmo-chip_2.1.0_x64_en-US.msi`, 122,122,976 bytes |
| NSIS silent install/launch/close/uninstall smoke | Pass; installed exe with `--local --user-data-dir` booted on 3178, `/api/health/` + bridge `info()` worked, `window("close")` stopped backend and exited; `uninstall.exe /S` removed install dir |
| MSI administrative extraction | `msiexec /a ... TARGETDIR=...` exit 0; extracted exe booted on 3176 and spawned extracted `resources/runtime/node.exe` |
| Portable ZIP extraction + `--local --portable` | Pass; created `portable-data/{data,logs,webview,connection.json,window.json}`; booted on 3177; bridge `info()` returned `{platform:"win32",version:"2.1.0",backendUrl:"http://127.0.0.1:3177/",frameless:true,mlSidecar:false}`; clean close |
| Mode/security checks during implementation | local, port fallback, `--serve` + tray + single instance, `--connect` persisted remote (no bridge/capability/IPC), unreachable preflight, `--dev-vite`, portable, data-root lock conflict, off-screen clamp |
| Electrical comparison | Packaged ngspice runs from Electron and Tauri both exit 0; normalized outputs 890 lines each, 0 differences; `spiceSimTool.test.ts` 24/24 against each; bandgap row `0 9.109818e-01 2.769030e-02 4.980103e+00 5.000000e+00` |
| Benchmark | 5 runs/shell, cold + warm: 20/20 launches OK, 0 forced kills, backend port closed each close; medians in benchmark report |

Test logs and electrical outputs are local under `desktop-tauri/build/`
(gitignored). No test was weakened or skipped to make the gate pass; the 7
skipped backend tests are pre-existing.

## 5. Benchmark summary (details in `docs/gate10-benchmark-report.md`)

Host: win32 x64, Windows 10.0.26100, 12 CPUs, 31.9 GB RAM. Electron vs Tauri
medians:

| Metric | Electron cold / warm | Tauri cold / warm | Read |
| --- | --- | --- | --- |
| Backend health | 923.2 / 918.6 ms | 702.2 / 695.7 ms | Tauri ~221–223 ms faster (−24%) |
| DOM ready | 2290.6 / 1462.2 ms | 2330.7 / 1474.0 ms | Tauri +40.1 / +11.8 ms |
| Bridge ready | 2300.7 / 1466.1 ms | 2340.2 / 1482.1 ms | Tauri +39.5 / +16.0 ms |
| Bridge IPC | 0.5 / 0.5 ms | 1.2 / 1.3 ms | async Tauri dispatch |
| Idle working set | 453.3 / 449.6 MB | 448.7 / 461.1 MB | −4.6 / +11.5 MB |
| Idle private bytes | 352.3 / 351.7 MB | 421.7 / 419.9 MB | Tauri +69.4 / +68.2 MB (+19–20%) |
| Processes | 5 / 5 | 8 / 8 | bundled `node.exe` + WebView2 split |
| Close to exit | 140.5 / 122.0 ms | 242.2 / 103.8 ms | Tauri cold slower, warm bimodal 92–261 ms; no forced kills |

Artifact size: Tauri NSIS setup 70.4 MiB vs Electron zip 184.9 MiB (−61.9%);
Tauri portable ZIP 119.7 MiB vs Electron zip 184.9 MiB (−35.3%); Tauri MSI
116.5 MiB; clean extracted Tauri tree 358.4 MiB / 5,657 files vs Electron
`win-unpacked` 534.9 MiB / 5,724 files. Tauri does not embed Chromium; it uses
the system WebView2 Runtime plus a bundled Node runtime.

## 6. Local artifacts (not committed; `dist-tauri/` gitignored)

Directory: `F:\MMOCHIP\boron\mmo-chip-a-tauri\dist-tauri\`

| File | Bytes | MiB | SHA-256 |
| --- | ---: | ---: | --- |
| `mmo-chip-a-windows-x64-setup.exe` | 73,799,054 | 70.4 | `076f6a93c8889c6128e84e06d3d6342533db4ddeecd6a655db5a1e0acfc737fd` |
| `mmo-chip-a-windows-x64.msi` | 122,122,976 | 116.5 | `7005b591dbb1f339b173762b84ec83733ad344c3775c6f0f2255967bc7245787` |
| `mmo-chip-a-windows-x64-portable.zip` | 125,544,345 | 119.7 | `a6d71855e6b6425b519e1d93c4ae1ac8ad0ed679d09391855a0ef15eb7a3d9e5` |
| `SHA256SUMS.txt` | — | — | lists the three hashes above |

Related local artifacts (gitignored):

- Tauri raw release: `desktop-tauri/src-tauri/target/release/mmo-chip.exe`,
  `WebView2Loader.dll`, and `bundle/nsis/*-setup.exe`, `bundle/msi/*.msi`.
- Tauri portable test extract: `desktop-tauri/build/testdata/portable-extracted/`
  (clean payload 5,657 files / 358.4 MiB; `portable-data/` was created by smoke
  runs).
- Electron rebuilt package: `desktop/build/dist/mmo-chip-2.1.0-win.zip`
  (193,906,237 bytes, SHA-256
  `4b9daeb4e62f0e730d15dbd83b688861e29dbd9f424206033e66756069e5391b`);
  `desktop/build/dist/win-unpacked/` 534.9 MiB / 5,724 files.
- Benchmark JSON: `testdata/performance/.out/desktop-bench/gate10/results.json`.
- Electrical comparison:
  `desktop-tauri/build/testdata/electrical/{electron-op.txt,tauri-op.txt}`.

## 7. Manual GUI acceptance checklist (pending)

Run on Windows 11 with WebView2 present, using the NSIS build and the portable
ZIP after a reboot if practical. Mark each item.

- [ ] **NSIS install**: run `mmo-chip-a-windows-x64-setup.exe` normally
      (current-user install), confirm Start Menu/Desktop entry and launch.
- [ ] **First window**: frameless window loads the SPA; title bar drag works
      from empty titlebar, spacer and login drag strip; minimize, maximize,
      double-click toggle, close buttons behave; maximize state reaches
      `onState` listeners; no white flash longer than expected.
- [ ] **Existing data**: with an existing `%APPDATA%\mmo-chip\data` from
      Electron, open a project and verify dies/annotations appear; confirm no
      migration prompt and `window.json`/`connection.json` are reused.
- [ ] **Persistence**: close and relaunch; window bounds/maximized and any
      `--connect` URL restore; single-instance second launch focuses/opens the
      existing window instead of spawning another backend.
- [ ] **Core UI**: login/local session, die viewer tiles/zoom/pan, cells,
      wires, ERC/N2N, LVS, SPICE simulation with bundled ngspice, netlist export
      (child `node --import tsx scripts/netlist-export.ts`), file open/save
      dialogs, settings.
- [ ] **MCP**: `POST /mcp` initialize responds on the local backend port.
- [ ] **Local network posture**: while in local mode, the backend listens on
      `127.0.0.1` only (`netstat -ano` shows loopback); no LAN bind.
- [ ] **`--serve`**: start with `--serve` (or `MMOCHECK_ROLE=server`); tray
      icon appears with no initial window; menu shows backend/LAN URL, copy
      link works, open window works, close window hides to tray, quit stops
      backend/tray; second launch opens window or reports existing instance;
      backend reachable on LAN.
- [ ] **`--connect`**: launch with `--connect host:port`; native decorations
      appear; remote SPA loads; evaluate `window.chipDesktop` is undefined and
      no Tauri capability/bridge is exposed; navigation is restricted to the
      remote origin; external links open in the system browser; restart
      restores remote connection; unreachable host shows Retry/Close.
- [ ] **`--dev-vite`**: with Vite running on 5173 and no backend spawn, window
      loads Vite origin with frameless bridge.
- [ ] **Portable**: extract ZIP to a writable folder, run
      `mmo-chip.exe --local --portable`; confirm `portable-data/` is created
      beside the exe and nothing new is written under `%APPDATA%\mmo-chip`;
      close cleanly.
- [ ] **Lock conflict**: launch a second backend (Electron or direct) against
      the same data root; second launch fails with a readable error and leaves
      the first untouched; after killing the owner, next launch reclaims lock.
- [ ] **Portable mode error**: run `--portable` from a read-only folder; expect
      readable error, not silent fallback.
- [ ] **Close/teardown**: after ordinary close, confirm `mmo-chip.exe`,
      bundled `node.exe` and WebView2 child processes for this app are gone
      and the port is released; repeat after long-running simulation/export.
- [ ] **Tray/quit ordering**: quit during an active task; no orphan node
      processes remain.
- [ ] **Optional ML plugin**: run `setup_ml.bat`/`setup_ml.ps1` in the installed
      app; restart; log shows plugin found and sidecar healthy on 8001; without
      plugin, app still works and ML endpoints report unreachable.
- [ ] **Windows integration**: file association/icon in Start Menu, taskbar
      grouping, DPI scaling at 125/150/200%, multi-monitor move and restart,
      monitor unplug clamps window on-screen.
- [ ] **Fresh-machine WebView2**: on a VM without WebView2 Runtime, run NSIS
      with network available and confirm bootstrapper installs it; note
      offline behavior. Check the MSI path on a clean VM as well.
- [ ] **Uninstall**: uninstall via Settings/Apps; program files removed;
      confirm expected user data retention/deletion policy (user data under
      `%APPDATA%\mmo-chip` should not be silently destroyed).
- [ ] **MSI**: full interactive install and uninstall (administrative
      extraction was tested, not the UI path).
- [ ] **Linux (requires Linux host)**: on Ubuntu 22.04 build or download CI
      artifacts; install `.deb` and verify launch, local/serve/connect modes,
      tray, close teardown; run AppImage and RPM equivalents; record results.

## 8. Known limitations and open items

- Linux AppImage/deb/rpm bundles are configured and in CI but have not been
  built or run on a Linux host here.
- The MSI was verified by administrative extraction and running the extracted
  binary; full MSI install/uninstall UI was not exercised. NSIS silent
  install/launch/uninstall was exercised.
- Manual human GUI acceptance is still pending; automated checks cover mode
  startup, CDP DOM/bridge/bridge calls/window actions and clean teardown.
- Real die fixtures under `data/` are absent, so the 16-scenario die-viewer
  benchmark was not run; benchmark scope is launch, bridge, idle resources,
  close, and packaged ngspice electrical parity.
- Installers are unsigned; no notarization or auto-update. Windows may show
  SmartScreen warnings.
- WebView2 Runtime is required: the NSIS bootstrapper downloads it if missing
  and needs network; the portable ZIP does not install it. Offline
  fresh-machine installs need preinstalled WebView2. MSI WebView2 bootstrap
  behavior was not exercised end-to-end.
- Tauri idle private memory is ~19–20% higher than Electron and process count
  is 8 vs 5; Tauri warm close latency is bimodal (92–261 ms) though no forced
  kills occurred. Xvfb/GUI rendering differences on Linux may change numbers.
- The bundled Node runtime and staging add files; the portable ZIP is an
  extracted tree, not a single-file EXE. Single-file EXE remains experimental
  and was not produced.
- The data-root lock's dead-PID reclaim is best-effort under PID reuse;
  simultaneous starts perform an exclusive create so one loses cleanly.
- CI workflow has not been executed on GitHub in this session.

## 9. Recommendation

Proceed with Tauri as the Gate 10 migration candidate, conditional on:

1. completing the manual Windows GUI acceptance checklist above on both the
   NSIS and portable artifacts;
2. running the Linux CI job and smoke-testing the AppImage/deb/rpm on a Linux
   host;
3. completing an MSI interactive install/uninstall check;
4. resolving code signing and a WebView2 offline strategy before public
   distribution.

Keep Electron in `desktop/` for at least one release cycle as rollback and
reference. The Tauri shell delivers a substantially smaller installer/portable
download and faster backend readiness with near-parity UI startup and full
electrical parity; the costs are higher idle private memory, more processes,
close-latency variance, and the bundled Node/WebView2 runtime requirements.
Do not delete Electron or switch release distribution until the pending manual
and Linux checks pass.
