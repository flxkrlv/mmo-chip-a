//! `window.chipDesktop` bridge: init script plus the three Rust commands it
//! calls. Every command fails closed unless the bridge is enabled for this
//! launch (never in `--connect`), the caller is the main window, and the
//! caller's URL is still on the allowed origin. The runtime capability grants
//! `allow-desktop-info` / `allow-desktop-window` / `allow-desktop-drag` only
//! to that origin, so the check is belt and braces, not the only guard.

use serde::Serialize;
use tauri::{State, WebviewWindow};

use crate::security::{is_http, origin_matches};
use crate::state::AppState;

const INIT_TEMPLATE: &str = include_str!("bridge.js");

/// Init script for the main window. Only installed when `bridge_enabled`.
pub fn init_script(platform: &str) -> String {
  INIT_TEMPLATE.replace("__PLATFORM__", platform)
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopInfo {
  pub platform: String,
  pub version: String,
  /// URL the window actually talks to: local backend, Vite dev server, or
  /// the remote server in `--connect` mode.
  pub backend_url: String,
  pub frameless: bool,
  pub ml_sidecar: bool,
}

fn verify_caller(window: &WebviewWindow, state: &AppState) -> Result<(), String> {
  if !state.bridge_enabled {
    return Err("desktop bridge is disabled for this launch".to_string());
  }
  if window.label() != "main" {
    return Err("desktop bridge is only available to the main window".to_string());
  }
  let url = window
    .url()
    .map_err(|error| format!("cannot resolve caller URL: {error}"))?;
  if !is_http(&url) || !origin_matches(&state.origin, &url) {
    return Err("desktop bridge caller is not on the allowed origin".to_string());
  }
  Ok(())
}

#[tauri::command]
pub fn desktop_info(window: WebviewWindow, state: State<'_, AppState>) -> Result<DesktopInfo, String> {
  verify_caller(&window, &state)?;
  Ok(DesktopInfo {
    platform: AppState::platform_name().to_string(),
    version: AppState::app_version().to_string(),
    backend_url: state.target_url.clone(),
    frameless: true,
    ml_sidecar: state.sidecar_installed,
  })
}

#[tauri::command]
pub fn desktop_window(
  window: WebviewWindow,
  state: State<'_, AppState>,
  action: String,
) -> Result<(), String> {
  verify_caller(&window, &state)?;
  let result = match action.as_str() {
    "minimize" => window.minimize(),
    "toggle-maximize" => {
      if window.is_maximized().unwrap_or(false) {
        window.unmaximize()
      } else {
        window.maximize()
      }
    }
    "close" => window.close(),
    other => return Err(format!("unknown window action: {other}")),
  };
  result.map_err(|error| format!("window action {action} failed: {error}"))
}

#[tauri::command]
pub fn desktop_drag(window: WebviewWindow, state: State<'_, AppState>) -> Result<(), String> {
  verify_caller(&window, &state)?;
  if !state.bridge_enabled {
    return Err("desktop drag is disabled for this launch".to_string());
  }
  window
    .start_dragging()
    .map_err(|error| format!("start dragging failed: {error}"))
}
