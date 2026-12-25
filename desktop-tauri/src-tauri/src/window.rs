//! Main window: creation from window.json bounds, navigation/external-link
//! policy, page-load reveal, maximized-state pushes and debounced bounds
//! persistence. Frameless for local/serve/dev (bridge enabled); native
//! decorations and no bridge for `--connect` (third-party server pages).

use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::thread;
use std::time::Duration;

use tauri::webview::{Color, NewWindowResponse, PageLoadEvent};

use crate::download;
use tauri::{
  AppHandle, Manager, PhysicalPosition, PhysicalSize, State, Url, WebviewUrl, WebviewWindow,
  WebviewWindowBuilder, WindowEvent,
};

use crate::bridge;
use crate::dialog;
use crate::logging::log;
use crate::security;
use crate::state::{
  load_window_bounds, write_window_bounds, AppState, BoundsRecord, LaunchMode,
};

pub const MAIN_WINDOW_LABEL: &str = "main";
pub const DEFAULT_WIDTH: u32 = 1600;
pub const DEFAULT_HEIGHT: u32 = 960;
pub const MIN_WIDTH: u32 = 900;
pub const MIN_HEIGHT: u32 = 600;
/// Electron `backgroundColor: "#0b0d10"`.
pub const BACKGROUND: Color = Color(11, 13, 16, 255);
const BOUNDS_DEBOUNCE: Duration = Duration::from_millis(400);

/// One debounced persistence job for the bounds writer thread.
#[derive(Debug)]
pub struct BoundsJob {
  pub user_data: PathBuf,
  pub record: BoundsRecord,
}

/// Start the single debounce writer thread. Jobs newer than 400 ms replace
/// older ones, so dragging the window does not spawn a thread per resize.
pub fn spawn_bounds_writer() -> Sender<BoundsJob> {
  let (tx, rx) = mpsc::channel::<BoundsJob>();
  let _ = thread::Builder::new()
    .name("bounds-writer".to_string())
    .spawn(move || bounds_writer_loop(rx));
  tx
}

fn bounds_writer_loop(rx: Receiver<BoundsJob>) {
  loop {
    let Ok(mut job) = rx.recv() else {
      return;
    };
    loop {
      match rx.recv_timeout(BOUNDS_DEBOUNCE) {
        Ok(newer) => job = newer,
        Err(RecvTimeoutError::Timeout) => {
          write_window_bounds(&job.user_data, &job.record);
          break;
        }
        Err(RecvTimeoutError::Disconnected) => {
          write_window_bounds(&job.user_data, &job.record);
          return;
        }
      }
    }
  }
}

fn is_on_some_monitor(window: &WebviewWindow, position: PhysicalPosition<i32>, size: PhysicalSize<u32>) -> bool {
  let Ok(monitors) = window.available_monitors() else {
    return true;
  };
  if monitors.is_empty() {
    return true;
  }
  monitors.iter().any(|monitor| {
    let origin = monitor.position();
    let bounds = monitor.size();
    let overlap_x = position.x < origin.x + bounds.width as i32
      && origin.x < position.x + size.width as i32;
    let overlap_y = position.y < origin.y + bounds.height as i32
      && origin.y < position.y + size.height as i32;
    overlap_x && overlap_y
  })
}

/// Create the main window, or reveal the existing one. Called from setup
/// (local/serve/dev/connect) and from the tray / second-instance callbacks
/// (serve mode's "open window").
pub fn create_main_window(app: &AppHandle) -> Result<WebviewWindow, String> {
  if let Some(existing) = app.get_webview_window(MAIN_WINDOW_LABEL) {
    reveal(&existing);
    return Ok(existing);
  }

  let state = app.state::<AppState>();
  let target = Url::parse(&state.target_url)
    .map_err(|error| format!("invalid target URL {}: {error}", state.target_url))?;
  let saved = load_window_bounds(&state.user_data);
  let width = saved
    .width
    .map(|value| value.clamp(MIN_WIDTH, 16384))
    .unwrap_or(DEFAULT_WIDTH);
  let height = saved
    .height
    .map(|value| value.clamp(MIN_HEIGHT, 16384))
    .unwrap_or(DEFAULT_HEIGHT);
  let maximized = saved.maximized.unwrap_or(true);
  let saved_position = saved.x.zip(saved.y);
  let bridge_enabled = state.bridge_enabled;
  let allowed_origin = state.origin.clone();
  let download_origin_handler = state.origin.clone();
  let downloads_dir = app
    .path()
    .download_dir()
    .unwrap_or_else(|_| state.user_data.join("downloads"));
  let webview_data = state.user_data.join("webview");

  log(&format!(
    "window: creating ({}x{}, maximized={maximized}, saved_position={saved_position:?}, bridge={bridge_enabled})",
    width, height
  ));

  let mut builder = WebviewWindowBuilder::new(app, MAIN_WINDOW_LABEL, WebviewUrl::External(target))
    .title("mmo-chip")
    .inner_size(width as f64, height as f64)
    .min_inner_size(MIN_WIDTH as f64, MIN_HEIGHT as f64)
    .resizable(true)
    .visible(false)
    .background_color(BACKGROUND)
    .decorations(!bridge_enabled)
    .disable_drag_drop_handler()
    .browser_accelerator_keys(false)
    .zoom_hotkeys_enabled(false)
    .data_directory(webview_data)
    .on_navigation(move |url| security::allow_navigation(&allowed_origin, url))
    .on_download(move |_webview, event| {
      download::handle_download(event, &download_origin_handler, &downloads_dir)
    })
    .on_new_window(|url, _features| {
      // Electron: http(s) window.open targets go to the real browser; every
      // in-app new window is denied.
      if security::is_http(&url) {
        security::open_external(url.as_str());
      }
      NewWindowResponse::Deny
    })
    .on_page_load(|window, payload| {
      if payload.event() == PageLoadEvent::Finished {
        let was_visible = window.is_visible().unwrap_or(false);
        let _ = window.show();
        if !was_visible {
          let _ = window.set_focus();
        }
        // Always push once after a load: the page's onState listeners may
        // have just been registered, and the init script runs per document.
        push_maximized(&window, true);
      }
    });

  if bridge_enabled {
    builder = builder.initialization_script(bridge::init_script(AppState::platform_name()));
  }

  if let Some((x, y)) = saved_position {
    builder = builder.position(x as f64, y as f64);
  } else {
    builder = builder.center();
  }
  if maximized {
    builder = builder.maximized(true);
  }

  let window = builder
    .build()
    .map_err(|error| format!("failed to create main window: {error}"))?;

  // A saved position from a disconnected monitor must not strand the window
  // off-screen; recenter when the restored rectangle touches no monitor.
  if let (Some((x, y)), Ok(position), Ok(size)) = (
    saved_position,
    window.outer_position(),
    window.outer_size(),
  ) {
    if !is_on_some_monitor(&window, position, size) {
      log(&format!(
        "window: saved position ({x},{y}) is off every monitor - recentering"
      ));
      let _ = window.center();
    }
  }

  Ok(window)
}

/// Bring the existing main window back (restore if minimized, show, focus) or
/// create it when it does not exist yet (serve mode's tray/second-instance).
pub fn show_or_create_main(app: &AppHandle) {
  if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
    reveal(&window);
    return;
  }
  if let Err(error) = create_main_window(app) {
    log(&format!("ERROR: open window failed - {error}"));
    let log_file = app
      .try_state::<AppState>()
      .and_then(|state| state.log_file.clone());
    dialog::show_error("Не удалось открыть окно", &error, log_file.as_deref());
  }
}

fn reveal(window: &WebviewWindow) {
  if window.is_minimized().unwrap_or(false) {
    let _ = window.unminimize();
  }
  let _ = window.show();
  let _ = window.set_focus();
}

/// Push `{maximized}` into the page through the init-script hook. Skipped for
/// `--connect` (no bridge) and when the state did not change unless `force`
/// (page load / explicit reveal).
pub fn push_maximized(window: &WebviewWindow, force: bool) {
  let Some(state) = window.try_state::<AppState>() else {
    return;
  };
  if !state.bridge_enabled {
    return;
  }
  let Ok(maximized) = window.is_maximized() else {
    return;
  };
  if !force && state.last_maximized.load(Ordering::SeqCst) == maximized {
    return;
  }
  state.last_maximized.store(maximized, Ordering::SeqCst);
  let _ = window.eval(format!(
    "window.__chipDesktopEmitState && window.__chipDesktopEmitState({{maximized:{maximized}}})"
  ));
}

fn capture_bounds(window: &WebviewWindow) -> Option<BoundsRecord> {
  let maximized = window.is_maximized().ok()?;
  if maximized {
    return Some(BoundsRecord {
      maximized: true,
      x: None,
      y: None,
      width: None,
      height: None,
    });
  }
  let scale = window.scale_factor().unwrap_or(1.0);
  let position = window.outer_position().ok()?.to_logical::<f64>(scale);
  let inner = window.inner_size().ok()?.to_logical::<f64>(scale);
  Some(BoundsRecord {
    maximized: false,
    x: Some(position.x.round() as i32),
    y: Some(position.y.round() as i32),
    width: Some(inner.width.round().max(1.0) as u32),
    height: Some(inner.height.round().max(1.0) as u32),
  })
}

fn schedule_bounds_save(window: &WebviewWindow, state: &State<AppState>) {
  let Some(record) = capture_bounds(window) else {
    return;
  };
  let job = BoundsJob {
    user_data: state.user_data.clone(),
    record,
  };
  if let Ok(guard) = state.bounds_tx.lock() {
    if let Some(sender) = guard.as_ref() {
      let _ = sender.send(job);
    }
  }
}

/// Route main-window events from the app run loop.
pub fn handle_window_event(app: &AppHandle, label: &str, event: &WindowEvent) {
  if label != MAIN_WINDOW_LABEL {
    return;
  }
  let Some(state) = app.try_state::<AppState>() else {
    return;
  };
  match event {
    WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
      if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        push_maximized(&window, false);
        schedule_bounds_save(&window, &state);
      }
    }
    WindowEvent::CloseRequested { api, .. } => {
      // Serve mode: closing the window keeps the server alive in the tray.
      if state.mode == LaunchMode::Serve {
        api.prevent_close();
        if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
          let _ = window.hide();
        }
        log("main window hidden - server keeps running in the tray");
      }
    }
    _ => {}
  }
}
