# Tauri 2 Desktop Build (main desktop version)

The Tauri shell lives in `desktop-tauri/` and is the main desktop version.
Electron (`desktop/`) is retained as legacy. The frontend and Node backend are
the same sources used by the web app and the legacy Electron shell;
`scripts/stage-desktop.mjs --target tauri` assembles the payload, and the shell
bundles a pinned official Node.js runtime to run the backend. See
[TAURI_MIGRATION_DESIGN.md](TAURI_MIGRATION_DESIGN.md) for the architecture and
security model.

Status: Windows x64 build, installers, portable ZIP and smoke tests verified
locally. Linux packaging commands and CI job are provided but have not been run
on a Linux host.

## Prerequisites

- Node.js 24.x (the repository uses npm workspaces; the shell bundles Node.js
  24.24.0 LTS at build time).
- Rust stable with Cargo. Tauri 2.13.1 is pinned by `Cargo.lock`.
- Windows: WebView2 Runtime (present on Windows 10/11), Microsoft C++ build
  tools or a working MinGW-w64 toolchain, 7-Zip on PATH for the bundled
  ngspice extraction, WiX/NSIS tooling downloaded automatically by Tauri.
- Linux (see CI): `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`,
  `libayatana-appindicator3-dev`, `librsvg2-dev`, `patchelf`, `rpm`,
  `libfuse2`, `build-essential`, `pkg-config`, `libxdo-dev`, `libssl-dev`,
  `ngspice` (optional, for the bundled CLI simulator) and `cargo install
  vyges-lvs` (optional). `libwebkit2gtk-4.1-0` and `libgtk-3-0` are declared as
  deb dependencies in `tauri.conf.json`.

Install repository and shell dependencies:

```sh
npm ci
npm ci --prefix desktop-tauri
```

## Build commands

Run from the repository root:

| Command | Result |
| --- | --- |
| `npm run desktop:tauri:stage` | Stages backend, frontend, shared sources, `node_modules`, ML sidecar sources and optional binaries into `desktop-tauri/build/staging/`. |
| `npm run desktop:tauri:bins` | Downloads/bundles ngspice (Windows) and copies `vyges-lvs` if present. |
| `npm run desktop:tauri:node` | Downloads Node.js v24.24.0 LTS, verifies its SHA-256 and stages `resources/runtime/`. |
| `npm run build` | Builds backend and frontend (TypeScript + Vite). |
| `npm run desktop:tauri:build` | Full default Tauri build (NSIS on Windows). |
| `npm run desktop:tauri:build:win` | Full Windows build with `nsis,msi` bundles. |
| `npm run desktop:tauri:build:linux` | Full Linux build with `appimage,deb,rpm` bundles. |
| `npm run desktop:tauri:portable` | Windows-only post-step: copies installers to `dist-tauri/`, writes the portable ZIP and `SHA256SUMS.txt`. |
| `npm run desktop:tauri:dev` | Runs the Tauri shell against the dev staging tree (`tauri dev`). Usually pair with a running backend/Vite dev server. |

`desktop:tauri:build:win` and `desktop:tauri:build:linux` run `npm run build`
followed by staging, bins, runtime and the Tauri CLI build. Tauri writes the
binary and bundles under `desktop-tauri/src-tauri/target/release/`.

Rust tests:

```sh
cargo test --manifest-path desktop-tauri/src-tauri/Cargo.toml
```

The shell needs the staged resources even for `tauri dev`; run
`npm run desktop:tauri:stage`, `desktop:tauri:bins` and `desktop:tauri:node`
once first.

### Toolchain note (Windows GNU)

Tauri's default Windows target is `x86_64-pc-windows-msvc`. On the build host
used for Gate 10 the MSVC Rust toolchain lacked the linker and Windows SDK and
the default GNU stable toolchain crashed, so the working build used
`1.97.0-x86_64-pc-windows-gnu`:

```powershell
$env:RUSTUP_TOOLCHAIN = "1.97.0-x86_64-pc-windows-gnu"
npm run desktop:tauri:build:win
```

With that toolchain Tauri links WebView2 dynamically, so `WebView2Loader.dll`
must sit next to `mmo-chip.exe`. `src-tauri/build.rs` copies it from the
`webview2-com-sys` build output deterministically, including on clean builds;
`webview2-com-sys = "=0.39.1"` is declared as a GNU-only build-dependency in
`Cargo.toml`. Commit `2dd1158` includes this setup. No repository-wide toolchain
override is committed; MSVC stable works with the standard Tauri prerequisites.

## Staged layout and bundled runtime

`scripts/fetch-node-runtime.mjs` pins Node.js **v24.24.0 LTS (Krypton)**:

| Host | Archive | SHA-256 |
| --- | --- | --- |
| win32-x64 | `node-v24.24.0-win-x64.zip` | `97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc` |
| linux-x64 | `node-v24.24.0-linux-x64.tar.xz` (`.tar.gz` fallback) | `e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17` / `dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937` |

Only `node(.exe)`, `LICENSE` and a `VERSION` stamp are staged into
`resources/runtime/`; downloads are cached in gitignored
`desktop-tauri/.node-cache/`. `scripts/stage-desktop.mjs --target tauri` writes
`desktop-tauri/build/staging/resources/{app,bin,runtime}` and
`desktop-tauri/build/staging/installers/` (optional ML plugins). Tauri packages
them as:

```
mmo-chip.exe
WebView2Loader.dll        (installed/portable layout)
resources/app/            frontend, backend/dist, shared, scripts, node_modules, ml sources
resources/bin/            ngspice (Spice64 on Windows) and optional vyges-lvs
resources/runtime/        bundled Node.js 24.24.0 LTS
installers/               optional ML sidecar install scripts
```

## Downloads, About, ML sidecar and MCP

The main window installs a WebView2 `on_download` handler (`src-tauri/src/download.rs`).
Anchor/Blob exports from the web app - die screenshots and PNG/SVG/JSON schematic
exports, GDSII, settings JSON, image library downloads and so on - are saved to
the OS Downloads folder (`%USERPROFILE%\Downloads` on Windows,
`$XDG_DOWNLOAD_DIR` / `~/Downloads` on Linux) with a sanitized filename and
automatic `name (1).ext` deduplication. Same-origin `http(s)`, same-origin
`blob:` and `data:` URLs are allowed; other origins and schemes are refused.
Each accepted download logs `download: <url> -> <path>` and
`download finished ...` in `logs/mmo-chip.log`. Browser builds are unchanged.

Settings → **About** shows the running app version plus repository,
documentation, user-guide, MCP and Tauri-build links (opened in the default
browser). The version comes from the native shell's `desktop_info().version`,
falling back to `/api/health` (`{ ok: true, version }`) and then the
compile-time frontend version. The health endpoint is additive for existing
clients.

**ML sidecar is an optional plugin, not bundled ready-to-run.** Staging copies
`ml/sidecar.py` sources and `installers/setup_ml.{bat,ps1,sh}` but no Python
venv, so a fresh install has `mlSidecar: false` and ML features answer
"sidecar unreachable".

Install it from the GUI: open **Settings → ML Sidecar**. The panel shows live
Sidecar Status (platform, plugin installed, sidecar running, system Python
3.10+ availability, installer script path, install state and a bounded log).
Press **Run Install script** and the Tauri shell picks the platform script
automatically - `installers/setup_ml.ps1` through PowerShell on Windows,
`installers/setup_ml.sh` through bash on Linux/macOS - and passes the explicit
app directory. It runs in the background, streams stdout/stderr into
`logs/mmo-chip.log` and the panel log, and blocks duplicate installs while one
is running. Closing the app cancels an in-flight installer. After it succeeds,
restart `mmo-chip.exe` so the shell starts the sidecar. The native commands are
`desktop_sidecar_status` and `desktop_sidecar_install`, exposed through
`window.chipDesktop.sidecarStatus()` / `sidecarInstall()`; like the other
desktop commands they fail closed in `--connect` mode and for non-main-window
callers.

The installer creates `resources/app/ml/.venv` with Python, PyTorch and the ML
dependencies (system Python 3.10+ on PATH and network access are required; the
download can be several GB). The manual scripts remain available as a fallback:
run `installers/setup_ml.bat` (double-click) or `installers/setup_ml.ps1` on
Windows and `installers/setup_ml.sh` on Linux/macOS from the app folder; the
scripts also detect the Tauri `installers/` layout when launched without an
explicit app directory.

On the next launch in local or `--serve` mode the shell starts the sidecar and
probes `/health` in the background (up to 10 minutes for the first torch
import). `--connect` and `--dev-vite` never start it. Without the plugin the
shell still probes an already-running sidecar on `127.0.0.1:8001` (or the port
in `CHIPTOOL_ML_SIDECAR_URL`), so an external install can answer. Reinstalling
or replacing the app folder wipes `.venv`; re-run the installer afterwards.

**MCP is the same backend endpoint, not a separate Electron feature.** The
backend serves `POST /mcp` and `/api/mcp/*` in every mode. In Tauri local mode
the default backend port is `3101` (`MMOCHECK_PORT` overrides it and the shell
may pick the next free port if occupied), so the endpoint is
`http://127.0.0.1:<backend-port>/mcp` — shown in the die viewer's **MCP** tab
and logged as `chiptool backend listening on ...` at startup. `--serve` uses
the same endpoint on the selected port. There is no separate Electron-only MCP
implementation; `opencode.json`'s `mmo-chip-desktop` entry points at `:3101`.

## Windows packaging

`npm run desktop:tauri:build:win` produces under
`desktop-tauri/src-tauri/target/release/`:

- `mmo-chip.exe`
- `bundle/nsis/mmo-chip_<version>_x64-setup.exe`
- `bundle/msi/mmo-chip_<version>_x64_en-US.msi`

Then `npm run desktop:tauri:portable` copies them to gitignored `dist-tauri/`
under stable names and creates the portable ZIP:

- `dist-tauri/mmo-chip-a-windows-x64-setup.exe`
- `dist-tauri/mmo-chip-a-windows-x64.msi`
- `dist-tauri/mmo-chip-a-windows-x64-portable.zip`
- `dist-tauri/SHA256SUMS.txt`

The NSIS installer is current-user and installs WebView2 via the silent
`downloadBootstrapper` if it is missing. The portable ZIP is an extracted-layout
tree: extract to a writable folder and run `mmo-chip.exe`; it does not install
WebView2. There is no single-file EXE artifact; single-file packaging is
experimental only and is not part of this build.

Installers are unsigned; Windows SmartScreen may warn on first run. No
auto-update or notarization is wired.

## Linux packaging

`npm run desktop:tauri:build:linux` runs
`tauri build --bundles appimage,deb,rpm` and writes `.AppImage`, `.deb` and
`.rpm` files under `desktop-tauri/src-tauri/target/release/bundle/`. WebKitGTK
4.1 and GTK 3 are required at runtime (deb depends declared); the CI workflow
installs the build packages above on `ubuntu-22.04`. Linux bundles have not
been runtime-verified by this Gate 10 work; run them on a Linux host before
claiming support.

## Launch modes and data

```
mmo-chip.exe                 default local mode: backend on 127.0.0.1, frameless window
mmo-chip.exe --local         explicit local mode (persists {"mode":"local"})
mmo-chip.exe --serve         backend on all interfaces, tray icon, no window at start
MMOCHECK_ROLE=server         same as --serve
mmo-chip.exe --connect <url> remote server; no backend/ML; no bridge capability
mmo-chip.exe --dev-vite      load http://localhost:5173; no backend/ML
```

Useful overrides: `MMOCHECK_PORT`/`PORT` (default 3101), `--user-data-dir=<dir>`,
`--portable` or `MMOCHECK_PORTABLE=1` (data in `<exe dir>/portable-data`),
`MMOCHECK_RESOURCES` for tests, `CHIPTOOL_ML_SIDECAR_URL` for the ML port.
Local mode binds only to loopback; `--serve` is the explicit network-exposed
mode.

Default user data stays Electron-compatible:

```
Windows: %APPDATA%\mmo-chip\
Linux:   $XDG_CONFIG_HOME/mmo-chip or ~/.config/mmo-chip
  data/                 backend data root
  logs/mmo-chip.log     shell/backend/sidecar log (rotates at 2 MB to .log.old)
  window.json           bounds JSON, same format as Electron
  connection.json       local/remote connection state, same format as Electron
  webview/              Tauri WebView profile (separate from Chromium's cache)
```

Existing Electron `data/`, `window.json` and `connection.json` are reused
directly; nothing is migrated or deleted. The backend takes
`<dataRoot>/.instance.lock` so two backends cannot write the same data root at
once. A live owner makes the second launch fail with a readable message; a
stale lock from a dead PID is reclaimed.

## Tests and CI

Shell/backend checks used locally on Windows:

```powershell
$env:JWT_SECRET = $null
$env:MMOCHIP_TOKEN = $null
# Required for the source-backed NetlistDraw gallery tests.
$env:NETLISTDRAW_HOME = "<path to NetlistDraw checkout>"
npm test
npm run build
cargo +1.97.0-x86_64-pc-windows-gnu test --manifest-path desktop-tauri/src-tauri/Cargo.toml
npm run desktop:tauri:build:win
npm run desktop:tauri:portable
```

`.github/workflows/tauri-desktop.yml` provides a Windows job (tests, full
NSIS/MSI build, artifact packaging and upload) and a Linux job (tests and
AppImage/deb/rpm bundles). It runs on `workflow_dispatch`, `tauri-v*` tags, and
pull requests touching the relevant paths. The Linux job is the first runtime
validation path for Linux bundles.

## Known limitations

- Linux bundles are configured and wired into CI, not yet runtime-verified.
- Full MSI install/uninstall UI was not exercised; the MSI was extracted with
  `msiexec /a` and the extracted app was run. NSIS silent install, launch and
  uninstall were exercised.
- WebView2 Runtime is required on Windows. The installer can fetch it; offline
  installs need WebView2 preinstalled. The portable ZIP expects an existing
  runtime.
- Unsigned installers; no auto-update.
- Manual GUI acceptance remains a separate checklist item (see
  [gate10-final-report.md](reports/gate10-final-report.md)).
- Full Electron-vs-Tauri die/image benchmarking needs the real `data/` fixtures
  and was not part of this run; see the benchmark report for what was measured.
