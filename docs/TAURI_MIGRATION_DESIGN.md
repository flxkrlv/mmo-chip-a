# Tauri 2 Desktop Shell — Migration Design (Gate 10)

Status: implemented on `integration/tauri-desktop`, local Windows build verified;
Linux pipeline documented but not runtime-verified. Electron remains in `desktop/`
for comparison and rollback.

## 1. Objective

Replace the Electron desktop shell with a Tauri 2 shell that keeps the existing
frontend, Node backend, staging payload, launch modes, user data, and desktop
JavaScript contract intact. The migration is a shell replacement, not a rewrite:

- the React SPA and Express/WebSocket backend are unchanged in behaviour;
- no Rust backend rewrite, no Bun, no Node Single Executable Application (SEA);
- no duplicate frontend/backend sources;
- Windows x64 artifacts: NSIS installer, portable ZIP, and WiX MSI;
- Linux AppImage/deb/rpm build path added and wired into CI, explicitly marked
  unverified until built and exercised on a Linux host.

## 2. Architecture

```
mmo-chip.exe  (Rust, Tauri 2.13.1)
  |
  |-- CLI / environment resolution (cli.rs, state.rs)
  |     default | --local | --serve | --connect <url> | --dev-vite
  |
  |-- user data (paths.rs)
  |     %APPDATA%\mmo-chip  (or ~/.config/mmo-chip on Linux)
  |       data\  logs\  window.json  connection.json  webview\
  |
  |-- local / serve modes
  |     \-- spawns resources\runtime\node.exe --import tsx backend\dist\index.js
  |           env: PORT, CHIPTOOL_HOST (local only), CHIPTOOL_DATA_ROOT,
  |                CHIPTOOL_FRONTEND_DIST, CHIPTOOL_APP_ROOT,
  |                CHIPTOOL_DESKTOP_INSTANCE, NGSPICE_BIN, LVS_CLI_PATH
  |           child tree contained in a Windows Job Object / Unix process group
  |     \-- optional ML sidecar (resources\app\ml\.venv + sidecar.py)
  |
  |-- window (window.rs)
  |     WebView2 (Windows) / WebKitGTK (Linux), created at runtime on the
  |     backend URL, Vite URL, or remote URL
  |     navigation restricted to the launch origin; external http(s) links
  |     open in the system browser; new in-app windows denied
  |
  |-- bridge (bridge.rs + bridge.js)
        window.chipDesktop -> Tauri commands desktop_info / desktop_window /
        desktop_drag, granted only to the main window on the launch origin
```

`desktop-tauri/src-tauri/tauri.conf.json` intentionally declares no startup
windows: the target URL and window decorations depend on the resolved launch
mode. `frontendDist` points at a tiny `ui-fallback/index.html` only to satisfy
the Tauri build; `withGlobalTauri` is `false`, the asset protocol is disabled,
and the application page is always served over HTTP by the backend, Vite, or the
remote server. Consequently the backend continues to own HTTP security headers
and the SPA fallback; Tauri's `csp: null` does not apply to those external HTTP
documents.

## 3. Shell modules

| Module | Responsibility |
|---|---|
| `cli.rs` | Mirrors Electron argument handling: canonicalises single-dash flags, parses `--serve`, `--dev-vite`, `--local`, `--connect`, `--user-data-dir=`, `--portable`; normalises server URLs; resolves `MMOCHECK_PORT`/`PORT` (default 3101). |
| `state.rs` | Launch mode precedence, `connection.json` read/write, `window.json` bounds format, shared `AppState`, child shutdown order. |
| `paths.rs` | Resource resolution, Electron-compatible data directory, explicit portable mode, unwritable-profile fallback, bundled Node/ngspice/vyges-lvs lookup. |
| `backend.rs` | Port selection, backend spawn, instance token verification, HTTP health parsing, TCP preflight for `--connect`, LAN address discovery for serve mode. |
| `process.rs` | `ManagedChild`: piped log readers, exit monitor, Windows Job Object with `KILL_ON_JOB_CLOSE`, Unix process group with SIGTERM/SIGKILL, ordered drop. |
| `sidecar.rs` | Optional ML plugin discovery, spawn, health probing with the same 600 s startup grace as Electron. |
| `window.rs` | Runtime main-window creation, bounds restore/clamp, debounced `window.json` writes, page-load reveal, maximized-state push, serve-mode hide-on-close. |
| `bridge.rs`, `bridge.js` | `window.chipDesktop` init script and the three Rust IPC commands with caller checks. |
| `security.rs` | Origin comparison, navigation allow/deny, external http(s) link handoff. |
| `tray.rs` | Serve-mode tray icon and menu (status, backend/LAN URLs, copy link, open window, quit). |
| `logging.rs` | `<userData>/logs/mmo-chip.log`, ISO-8601 UTC lines, 2 MB rotation to `.log.old`. |
| `dialog.rs` | Native fatal-error dialog and `--connect` Retry/Close dialog. |

## 4. Launch modes

Mode precedence matches `desktop/main.cjs`:

```
--serve / MMOCHECK_ROLE=server  >  --dev-vite  >  --local  >  --connect <url>
  >  persisted connection.json (remote)  >  local
```

| Mode | Backend | Window | Bridge / IPC capability |
|---|---|---|---|
| default / `--local` | Spawned on `127.0.0.1`; preferred port falls back to a free loopback port. `--local` writes `connection.json` `{"mode":"local"}`. | Frameless, `http://127.0.0.1:<port>/`, bounds restored from `window.json`, maximized by default on first run. | Enabled for that origin only. |
| `--serve` (`MMOCHECK_ROLE=server`) | Spawned on all interfaces, preferred port conflict is an error. | No window at startup; created from tray/second launch, closing hides it. | Enabled for the local origin; tray exposed. |
| `--connect <url>` | None; no ML sidecar. Normalises `host:port` to `http://host:3101/`; persists `connection.json` `{"mode":"remote","url":"..."}`. | Native decorations, loads remote URL. Preflight shows Retry/Close if unreachable. | Disabled: no capability registered, no init script; commands fail closed even if invoked. |
| `--dev-vite` | None. | Frameless, loads `http://localhost:5173`. | Enabled for the Vite origin. |

## 5. Backend lifecycle and single-writer safety

### 5.1 Instance verification

The shell generates a 128-bit random hex token per launch, passes it as
`CHIPTOOL_DESKTOP_INSTANCE`, and attaches only when `/api/health/` answers 200
with the matching `X-ChipTool-Instance` header while the spawned child is still
alive. A stale process on the preferred port therefore cannot be mistaken for
the newly spawned backend. The backend change is additive: `/api/health/` still
returns `{ "ok": true }`, now with an optional instance header when the
environment variable is present.

### 5.2 Loopback binding

`backend/src/config.ts` now reads `CHIPTOOL_HOST`; when empty the backend keeps
Node's existing all-interfaces default. Tauri local mode sets
`CHIPTOOL_HOST=127.0.0.1`, so local desktop sessions are loopback-only. Serve
mode removes `CHIPTOOL_HOST` from the child environment, preventing an inherited
value from accidentally narrowing or changing the server bind.

### 5.3 Data-root lock

`backend/src/instanceLock.ts` takes an exclusive `<dataRoot>/.instance.lock`
file (`openSync(..., "wx")`) before `ensureDataStore` initialises stores. The
file records the owner PID and start time; a live owner causes startup to fail
with a readable error, while a dead PID's stale lock is reclaimed once. The lock
is released on normal exit and explicit SIGINT/SIGTERM. This runs in the common
backend, so it protects Electron-vs-Electron, Tauri-vs-Tauri, Electron-vs-Tauri,
and direct backend launches against the same writable data root. PID-reuse
detection is best-effort and intended for accidental concurrent launches.

### 5.4 Process-tree teardown

Both backend and sidecar are spawned through `ManagedChild`:

- Windows: each child is assigned to its own Job Object with
  `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`; dropping the handle terminates the
  backend, netlist-export/ngspice/vyges-lvs grandchildren, and sidecar workers.
- Unix: child starts a new process group; drop sends SIGTERM, waits up to 3 s,
  then SIGKILL.
- stdout/stderr are drained on reader threads and written to the shell log.

Shutdown is ordered and idempotent: tray handle is dropped, backend child is
dropped first, then the sidecar, matching Electron's before-quit order.
`RunEvent::Exit` performs the final cleanup.

## 6. Desktop bridge contract

`window.chipDesktop` preserves the Electron preload surface used by the SPA:

| Member | Tauri implementation |
|---|---|
| `platform` | `"win32"` / `"linux"` / `"darwin"` from compile target. |
| `frameless` | `true` (the object is only injected where the frameless bridge is enabled). |
| `isDesktop` | `true`. |
| `info()` | Invokes `desktop_info`; resolves `{ platform, version, backendUrl, frameless, mlSidecar }`. |
| `window(action)` | Fire-and-forget `minimize`, `toggle-maximize`, or `close`; unknown actions are ignored in JS and rejected in Rust. |
| `onState(listener)` | Registers `{ maximized }` listener; returns an unsubscribe function. Rust pushes state after page load and on resize/move changes. |

There are no scattered Tauri checks in frontend code: the SPA continues to use
`window.chipDesktop`.

Because WebView2 does not implement Electron's `-webkit-app-region: drag`, the
init script handles left-button `mousedown` on the titlebar host, its
flex-grow spacer, or the login page drag strip and calls `desktop_drag`; a
titlebar double-click calls `toggle-maximize`. Controls and titlebar tabs/menus
are excluded, matching the Electron no-drag regions.

Compatibility detail: `info().backendUrl` includes a trailing slash in Tauri
(`http://127.0.0.1:<port>/`) while the Electron preload returned it without
one. The SPA's URL concatenation handles both; automated bridge probes compared
the resolved origin and successful API startup.

## 7. Security model

- **Capabilities are minimal and runtime-registered.** No static capability is
  present in `tauri.conf.json`. After mode resolution, local/serve/dev register
  one capability for `window: main`, local `false`, remote pattern
  `<launch-origin>/*`, granting only `allow-desktop-info`,
  `allow-desktop-window`, and `allow-desktop-drag`. `--connect` registers none.
- **Defence in depth in Rust commands.** Every command re-checks that the bridge
  is enabled, the caller window label is `main`, and the caller URL is http(s)
  on the configured origin. Unknown window actions fail closed.
- **Navigation.** Same-origin http(s) and `about:blank` are allowed in the main
  window. Other http(s) URLs open in the system browser as a single argv entry
  (never through a shell); every other scheme (`file:`, `javascript:`, etc.) is
  blocked. New windows are always denied in-app; http(s) `window.open` targets go
  to the external browser.
- **No sandbox-disable workaround.** The Tauri shell does not set
  `ELECTRON_DISABLE_SANDBOX` or equivalent; WebView2/WebKitGTK run with their
  normal process isolation.
- **Remote pages receive no privileged surface.** In `--connect`, there is no
  bridge init script, no capability, and the Rust commands reject calls even if
  a page reaches `__TAURI_INTERNALS__`.
- **Local backend isolation.** Local mode binds to `127.0.0.1`; `--serve` is the
  explicit path that exposes the backend on the network.
- **No automatic secret/session copying.** The shell copies no cookies, tokens,
  or credentials between profiles or between Electron and Tauri; each WebView
  keeps its own `webview/` storage inside the shared data directory.

## 8. User data compatibility

Tauri resolves the same profile root as Electron:

| Platform | Default root |
|---|---|
| Windows | `%APPDATA%\mmo-chip` |
| Linux | `$XDG_CONFIG_HOME/mmo-chip` or `~/.config/mmo-chip` |
| macOS | `~/Library/Application Support/mmo-chip` |

Layout:

```
<root>/
  data/                 shared backend data root (CHIPTOOL_DATA_ROOT)
  logs/mmo-chip.log     shell + backend/sidecar stdout/stderr
  window.json           Electron-compatible bounds JSON
  connection.json       Electron-compatible mode/URL JSON
  webview/              WebView2/WebKitGTK profile for the Tauri shell
```

Resolution order: `--user-data-dir=<dir>` (must be writable) >
`--portable` / `MMOCHECK_PORTABLE=1` (`<exe dir>/portable-data`, must be
writable) > default profile if writable > `<resources>/portable-data` fallback.
Portable mode is explicit; nothing is migrated, copied, or deleted
automatically. Existing Electron `data/`, `window.json`, and `connection.json`
can be used directly by Tauri. Electron/Chromium browser caches are not read;
Tauri builds its WebView profile under `webview/` beside them.

Top-level `MMOCHECK_DATA_ROOT` used by development/test tooling is not consumed
by the Tauri shell; `CHIPTOOL_DATA_ROOT` is set explicitly from the resolved
user-data path.

## 9. Bundled runtime and resources

The Electron shell used its own binary as Node (`ELECTRON_RUN_AS_NODE=1`).
Tauri has no embedded Node, so `scripts/fetch-node-runtime.mjs` downloads and
verifies the official Node.js **v24.24.0 LTS (Krypton)** binary for the host:

- Windows x64 zip SHA-256
  `97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc`
- Linux x64 tar.xz SHA-256
  `e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17`
  (tar.gz fallback
  `dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937`)

Only `node(.exe)`, `LICENSE`, and a `VERSION` stamp are staged under
`resources/runtime/`; the download cache is `desktop-tauri/.node-cache/`
(gitignored). `resources/app/` and `resources/bin/` are assembled by the shared
`scripts/stage-desktop.mjs --target tauri` pipeline (same compiled backend,
shared TS sources, built SPA with `src/`, netlist-export script, runtime
`node_modules`, ML sidecar sources, and simulators). The optional ML plugin
install scripts are placed under `installers/` in the package instead of the
portable app root.

## 10. Packaging and versioning

- Tauri config: product `mmo-chip`, identifier `dev.flxkrlv.mmo-chip`, binary
  `mmo-chip.exe`, category `DeveloperTool`.
- Windows: NSIS current-user installer with WebView2 `downloadBootstrapper`
  (silent), and WiX MSI (en-US). `WebView2Loader.dll` sits beside `mmo-chip.exe`
  in the release directory, NSIS install, MSI-extracted layout, and portable ZIP.
- `scripts/package-tauri-artifacts.mjs` copies versioned NSIS/MSI outputs to
  stable release names and builds the portable ZIP from the release exe,
  `WebView2Loader.dll`, staged `resources/`, `installers/`, and a short README.
  Outputs go to gitignored `dist-tauri/` with `SHA256SUMS.txt`.
- Linux: `npm run desktop:tauri:build:linux` runs
  `tauri build --bundles appimage,deb,rpm`; deb declares WebKitGTK 4.1 and GTK 3
  dependencies. Native WebKitGTK, GTK, AppIndicator, librsvg, patchelf, rpm, and
  related build packages are CI prerequisites.
- `scripts/set-version.mjs` now also updates `desktop-tauri/package.json`,
  `package-lock.json`, `tauri.conf.json`, and the `[package]` version in
  `Cargo.toml`.

### GNU toolchain note

On the build host the MSVC Rust toolchain had no linker/Windows SDK and the
default GNU stable toolchain crashed; the working toolchain is
`1.97.0-x86_64-pc-windows-gnu`. GNU builds link WebView2Loader dynamically.
The crate declares `webview2-com-sys = "=0.39.1"` as a GNU-only build dependency
and `build.rs` deterministically copies its `out/x64/WebView2Loader.dll` to the
Cargo target profile directory, so the DLL is present for debug and release
builds even on a clean tree. No repository-wide toolchain override is committed.

## 11. Rejected alternatives

| Alternative | Why not chosen |
|---|---|
| Rewrite backend in Rust | Violates gate scope; would fork extraction, simulation, MCP, LVS, and persistence behaviour. |
| Node SEA / pkg single binary | Adds packaging complexity and native-module extraction issues; not required once a pinned official Node runtime is bundled. |
| Bun runtime | Different runtime semantics and native module support; the gate requires preserving Electron's Node backend. |
| Duplicate frontend or backend in Tauri | Creates two sources of truth and drift; staging reuses the existing payload. |
| Extra Electron `--user-data-dir` migration | Electron-compatible paths plus explicit portable mode already preserve data without destructive migration. |
| Disable WebView/Chromium sandbox | Not needed for Tauri and explicitly out of scope. |

## 12. Known limitations

- Linux bundles are configured but were not built or run on a Linux host here.
- The Windows MSI was extracted administratively and the extracted app was
  launched; the full MSI install/uninstall UI path was not exercised. NSIS
  silent install, launch, and uninstall were exercised.
- No code signing, notarization, or auto-update plumbing; installers are unsigned.
- WebView2 Runtime is required; the installer bootstrapper needs network access
  if WebView2 is absent, and the portable ZIP expects an existing runtime.
- Manual human GUI acceptance remains pending; automated CDP checks cover mode
  startup, DOM readiness, bridge calls, window state/actions, and teardown.
- Electron remains in `desktop/` and is not removed by this work.
