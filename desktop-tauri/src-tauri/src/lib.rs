//! MMO-CHIP-A desktop shell (Tauri 2).
//!
//! One Rust binary supervises the bundled Node runtime + the existing Node
//! backend, opens the main window on the backend URL, and exposes the same
//! `window.chipDesktop` contract the Electron preload provided. Launch modes
//! mirror `desktop/main.cjs`:
//!
//!   (default)       spawn a local backend on 127.0.0.1, frameless window
//!   --serve         spawn a backend on all interfaces, tray icon, no window
//!                   (MMOCHECK_ROLE=server env does the same)
//!   --connect <url> no backend; native-decorated window on a remote server,
//!                   no bridge and no capability for the remote origin
//!   --dev-vite      no backend; window on the Vite dev server
//!
//! User data stays Electron-compatible: `%APPDATA%/mmo-chip` (`data/`,
//! `window.json`, `connection.json`, `logs/`), with `--user-data-dir=` and
//! explicit `--portable` / `MMOCHECK_PORTABLE=1` modes.

mod backend;
mod bridge;
mod cli;
mod dialog;
mod download;
mod logging;
mod paths;
mod process;
mod security;
mod sidecar;
mod sidecar_install;
mod state;
mod tray;
mod window;

use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::ipc::CapabilityBuilder;
use tauri::{AppHandle, Manager, RunEvent, Url};

use crate::logging::log;
use crate::state::{AppState, LaunchMode};

/// How long the `--connect` preflight waits for a TCP answer before offering
/// Retry / Close.
const CONNECT_PREFLIGHT_TIMEOUT: Duration = Duration::from_secs(3);

/// Debug launch trace: append milestones to `$MMOCHECK_BOOT_TRACE` when set.
/// Only compiled into debug builds; release binaries carry no trace file code.
#[cfg(debug_assertions)]
fn boot_trace(message: &str) {
  if let Ok(path) = std::env::var("MMOCHECK_BOOT_TRACE") {
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
      use std::io::Write;
      let _ = writeln!(file, "{message}");
    }
  }
}

#[cfg(not(debug_assertions))]
fn boot_trace(_message: &str) {}

enum LaunchFailure {
  /// The user closed the connect-retry dialog: exit quietly with code 0.
  Aborted,
  Fatal(String),
}

fn resolve_target(
  handle: &AppHandle,
  resolved: &state::ResolvedLaunch,
  backend_port: u16,
) -> Result<(String, String), LaunchFailure> {
  let raw = match resolved.mode {
    LaunchMode::Local | LaunchMode::Serve => format!("http://127.0.0.1:{backend_port}/"),
    LaunchMode::Dev => cli::VITE_URL.to_string(),
    LaunchMode::Connect => resolved
      .connect_url
      .clone()
      .ok_or_else(|| LaunchFailure::Fatal("--connect: missing server URL".to_string()))?,
  };
  let parsed = Url::parse(&raw)
    .map_err(|error| LaunchFailure::Fatal(format!("invalid target URL {raw}: {error}")))?;
  let origin = security::origin_of(&parsed);
  let _ = handle;
  Ok((parsed.to_string(), origin))
}

fn setup(app: &AppHandle) -> Result<(), LaunchFailure> {
  boot_trace("setup enter");
  let raw_argv = std::env::args().skip(1).collect::<Vec<_>>();
  let args = cli::parse_args(&raw_argv);

  let resource_dir = app.path().resource_dir().ok();
  boot_trace(&format!("resource_dir={resource_dir:?}"));
  let resources = paths::resolve_resources(resource_dir.as_deref());
  log(&format!("resources: {}", resources.root.display()));
  boot_trace(&format!("resources={}", resources.root.display()));

  let env_portable = std::env::var("MMOCHECK_PORTABLE").ok();
  let data_dir = paths::resolve_data_dir(&raw_argv, &resources.root, env_portable.as_deref())
    .map_err(LaunchFailure::Fatal)?;
  boot_trace(&format!("data_dir={}", data_dir.path.display()));
  let user_data = data_dir.path.clone();
  let log_file = logging::logger().init_file(&user_data.join("logs"));
  boot_trace(&format!("log_file={log_file:?}"));
  log(&format!("session start (argv={raw_argv:?})"));
  log(&format!("userData: {}", data_dir.choice));

  let serve_env = std::env::var("MMOCHECK_ROLE")
    .map(|value| value.eq_ignore_ascii_case("server"))
    .unwrap_or(false);
  let resolved = state::resolve_launch(&user_data, &args, serve_env).map_err(|error| {
    log(&format!("ERROR: {error}"));
    LaunchFailure::Fatal(error)
  })?;
  boot_trace(&format!("launch resolved mode={} url={:?}", resolved.mode.as_str(), resolved.connect_url));
  let mode = resolved.mode;
  log(&format!("launch mode: {}", mode.as_str()));

  // â”€â”€ backend lifecycle (local/serve) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  let mut backend_child = None;
  let mut backend_port: u16 = 0;
  if matches!(mode, LaunchMode::Local | LaunchMode::Serve) {
    let serve = mode == LaunchMode::Serve;
    let preferred = cli::preferred_port().map_err(LaunchFailure::Fatal)?;
    let port = backend::choose_port(preferred, serve).map_err(LaunchFailure::Fatal)?;
    boot_trace(&format!("backend port={port}"));
    backend_port = port;
    let token = backend::generate_instance_token().map_err(LaunchFailure::Fatal)?;
    boot_trace("backend spawning");
    let child = backend::start_backend(&resources, &user_data, port, !serve, &token)
      .map_err(LaunchFailure::Fatal)?;
    boot_trace(&format!("backend spawned pid={}", child.pid()));
    log(&format!("backend: pid {} spawned for port {port}", child.pid()));
    boot_trace("backend waiting");
    if let Err(error) = backend::wait_for_backend(port, &token, &child) {
      boot_trace(&format!("backend wait error={error}"));
      log(&format!("ERROR: {error}"));
      drop(child);
      return Err(LaunchFailure::Fatal(error));
    }
    boot_trace("backend ready");
    log(&format!("backend up on http://127.0.0.1:{port}"));
    backend_child = Some(child);
  }

  // â”€â”€ optional ML sidecar (local/serve only, never --connect/dev) â”€â”€â”€â”€â”€â”€â”€â”€â”€
  let probe_stop = Arc::new(AtomicBool::new(false));
  let mut sidecar_child = None;
  if matches!(mode, LaunchMode::Local | LaunchMode::Serve) {
    let (child, _installed) = sidecar::start_sidecar(&resources, &user_data, probe_stop.clone());
    sidecar_child = child;
  }

  // â”€â”€ target URL + connect preflight/retry â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  let (target_url, origin) = match resolve_target(app, &resolved, backend_port) {
    Ok(pair) => pair,
    Err(error) => {
      drop(backend_child);
      drop(sidecar_child);
      return Err(error);
    }
  };
  if mode == LaunchMode::Connect {
    let parsed = Url::parse(&target_url)
      .map_err(|error| LaunchFailure::Fatal(format!("invalid target URL: {error}")))?;
    loop {
      if backend::url_tcp_reachable(&parsed, CONNECT_PREFLIGHT_TIMEOUT) {
        log(&format!("connect: server reachable at {target_url}"));
        break;
      }
      log(&format!("connect: server unreachable at {target_url}"));
      if !dialog::connect_failed(&target_url) {
        log("connect: user closed the retry dialog");
        return Err(LaunchFailure::Aborted);
      }
    }
  }

  let lan_urls = if mode == LaunchMode::Serve {
    let urls = backend::discover_lan_urls(backend_port);
    for url in &urls {
      log(&format!("reachable on {url}"));
    }
    log("serve mode: backend on all interfaces, opening http://<ip>:<port> in any browser works");
    urls
  } else {
    Vec::new()
  };

  let bridge_enabled = mode.bridge_enabled();
  let state = AppState {
    mode,
    target_url: target_url.clone(),
    origin: origin.clone(),
    bridge_enabled,
    user_data,
    log_file: log_file.clone(),
    resources: resources.clone(),
    backend_port,
    backend: Mutex::new(backend_child),
    sidecar: Mutex::new(sidecar_child),
    sidecar_probe_stop: probe_stop,
    sidecar_install: Arc::new(Mutex::new(sidecar_install::SidecarInstall::new())),
    lan_urls,
    bounds_tx: Mutex::new(Some(window::spawn_bounds_writer())),
    last_maximized: AtomicBool::new(false),
    tray: Mutex::new(None),
  };
  app.manage(state);

  // Runtime capability for the bundled origin only. `--connect` adds none:
  // remote pages get no IPC at all, and the Rust commands fail closed.
  if bridge_enabled {
    let capability = CapabilityBuilder::new("desktop-local-bridge")
      .remote(format!("{origin}/*"))
      .local(false)
      .window(window::MAIN_WINDOW_LABEL)
      .permission("allow-desktop-info")
      .permission("allow-desktop-window")
      .permission("allow-desktop-drag")
      .permission("allow-desktop-sidecar-status")
      .permission("allow-desktop-sidecar-install");
    if let Err(error) = app.add_capability(capability) {
      log(&format!("ERROR: capability registration failed: {error}"));
      if let Some(state) = app.try_state::<AppState>() {
        state.stop_children();
      }
      return Err(LaunchFailure::Fatal(format!(
        "failed to register desktop bridge capability: {error}"
      )));
    }
    log(&format!("bridge: enabled for origin {origin} (window {})", window::MAIN_WINDOW_LABEL));
  } else {
    log("bridge: disabled (remote --connect page, native window decorations)");
  }

  if mode == LaunchMode::Serve {
    if let Err(error) = tray::create_tray(app) {
      log(&format!("ERROR: {error}"));
      if let Some(state) = app.try_state::<AppState>() {
        state.stop_children();
      }
      return Err(LaunchFailure::Fatal(error));
    }
    log(&format!(
      "serve mode: no window at startup - tray icon ready, backend {target_url}; open the window from the tray or a second launch"
    ));
  } else if let Err(error) = window::create_main_window(app) {
    log(&format!("ERROR: {error}"));
    if let Some(state) = app.try_state::<AppState>() {
      state.stop_children();
    }
    return Err(LaunchFailure::Fatal(error));
  }
  boot_trace("setup ok");
  Ok(())
}

fn cleanup(app: &AppHandle) {
  tray::destroy_tray(app);
  if let Some(state) = app.try_state::<AppState>() {
    state.stop_children();
  }
  log("session end");
}

/// Entry point called from `main.rs`.
pub fn run() {
  boot_trace("run start");
  let app = tauri::Builder::default()
    .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
      log(&format!("second instance: argv={argv:?} cwd={cwd}"));
      match app.try_state::<AppState>() {
        Some(state) => {
          let has_window = app.get_webview_window(window::MAIN_WINDOW_LABEL).is_some();
          if has_window || state.mode == LaunchMode::Serve {
            window::show_or_create_main(app);
          } else {
            log("second instance ignored: no window in this launch mode");
          }
        }
        None => log("second instance ignored: app state not ready"),
      }
    }))
    .invoke_handler(tauri::generate_handler![
      bridge::desktop_info,
      bridge::desktop_window,
      bridge::desktop_drag,
      bridge::desktop_sidecar_status,
      bridge::desktop_sidecar_install
    ])
    .setup(|app| {
      let handle = app.handle().clone();
      match setup(&handle) {
        Ok(()) => Ok(()),
        Err(LaunchFailure::Aborted) => {
          cleanup(&handle);
          std::process::exit(0);
        }
        Err(LaunchFailure::Fatal(error)) => {
          log(&format!("ERROR: launch failed - {error}"));
          cleanup(&handle);
          let log_file = handle
            .try_state::<AppState>()
            .and_then(|state| state.log_file.clone())
            .or_else(|| {
              // State was never managed (early failure): point at the profile log.
              let resources = paths::resolve_resources(
                handle.path().resource_dir().ok().as_deref(),
              );
              let env_portable = std::env::var("MMOCHECK_PORTABLE").ok();
              let raw_argv = std::env::args().skip(1).collect::<Vec<_>>();
              paths::resolve_data_dir(&raw_argv, &resources.root, env_portable.as_deref())
                .ok()
                .and_then(|data| logging::logger().init_file(&data.path.join("logs")))
            });
          dialog::show_error("ÐÐµ ÑƒÐ´Ð°Ð»Ð¾ÑÑŒ Ð·Ð°Ð¿ÑƒÑÑ‚Ð¸Ñ‚ÑŒ Ð¿Ñ€Ð¸Ð»Ð¾Ð¶ÐµÐ½Ð¸Ðµ", &error, log_file.as_deref());
          std::process::exit(1);
        }
      }
    })
    .build(tauri::generate_context!())
    .expect("error while building mmo-chip desktop");
  boot_trace("app built");

  app.run(|handle, event| match event {
    RunEvent::Exit => cleanup(handle),
    RunEvent::ExitRequested { code, api, .. } => {
      // Tauri emits this when the last window closes; serve mode keeps the
      // backend alive in the tray. Explicit exits (`code: Some`) pass through.
      if code.is_none()
        && handle
          .try_state::<AppState>()
          .map(|state| state.mode == LaunchMode::Serve)
          .unwrap_or(false)
      {
        api.prevent_exit();
      }
    }
    RunEvent::WindowEvent { label, event, .. } => {
      window::handle_window_event(handle, &label, &event);
    }
    _ => {}
  });
}
