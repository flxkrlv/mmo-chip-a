//! Launch mode resolution, connection persistence and shared app state.
//!
//! Mode precedence matches `desktop/main.cjs`:
//!   serve (--serve or MMOCHECK_ROLE=server) > --dev-vite > --local >
//!   --connect <url> > persisted connection.json > local.
//! `connection.json` stays byte-compatible with the Electron shell:
//!   {"mode": "local"}  /  {"mode": "remote", "url": "http://host:3101/"}.
//! `window.json` stays compatible too: {maximized: true} or
//!   {maximized: false, x, y, width, height}.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc::Sender, Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::cli::{normalize_server_url, Args, DEFAULT_SERVER_PORT};
use crate::logging::log;
use crate::paths::Resources;
use crate::process::ManagedChild;
use crate::sidecar_install::SidecarInstall;

pub const WINDOW_FILE: &str = "window.json";
pub const CONNECTION_FILE: &str = "connection.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LaunchMode {
  Local,
  Serve,
  Connect,
  Dev,
}

impl LaunchMode {
  pub fn as_str(self) -> &'static str {
    match self {
      LaunchMode::Local => "local",
      LaunchMode::Serve => "serve",
      LaunchMode::Connect => "connect",
      LaunchMode::Dev => "dev",
    }
  }

  /// The privileged window/titlebar bridge is exposed only when the shell
  /// itself serves the page (local backend, serve-mode window, Vite dev).
  /// `--connect` renders a third-party server: no bridge, no capability, and
  /// the Rust commands fail closed.
  pub fn bridge_enabled(self) -> bool {
    !matches!(self, LaunchMode::Connect)
  }
}

#[derive(Debug, Clone)]
pub struct ResolvedLaunch {
  pub mode: LaunchMode,
  /// Normalized remote URL when `mode == Connect`.
  pub connect_url: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(tag = "mode", rename_all = "lowercase")]
pub enum ConnectionFile {
  Local,
  Remote { url: String },
}

/// Read connection.json. Unknown shapes or a remote entry whose URL cannot be
/// normalized are ignored (the shell falls back to local), as in Electron.
pub fn load_connection(user_data: &Path) -> Option<ConnectionFile> {
  let raw = fs::read_to_string(user_data.join(CONNECTION_FILE)).ok()?;
  let parsed: ConnectionFile = serde_json::from_str(&raw).ok()?;
  match &parsed {
    ConnectionFile::Local => Some(parsed),
    ConnectionFile::Remote { url } => {
      if normalize_server_url(url).is_some() {
        Some(parsed)
      } else {
        None
      }
    }
  }
}

/// Persist connection.json; failures are logged and never fatal, matching the
/// Electron shell's `saveConnection`.
pub fn save_connection(user_data: &Path, entry: &ConnectionFile) {
  if let Err(error) = fs::create_dir_all(user_data) {
    log(&format!("connection.json save failed: {error}"));
    return;
  }
  let pretty = match serde_json::to_string_pretty(entry) {
    Ok(text) => text,
    Err(error) => {
      log(&format!("connection.json save failed: {error}"));
      return;
    }
  };
  if let Err(error) = fs::write(user_data.join(CONNECTION_FILE), format!("{pretty}\n")) {
    log(&format!("connection.json save failed: {error}"));
  }
}

pub fn resolve_launch(
  user_data: &Path,
  args: &Args,
  serve_env: bool,
) -> Result<ResolvedLaunch, String> {
  if args.serve || serve_env {
    return Ok(ResolvedLaunch {
      mode: LaunchMode::Serve,
      connect_url: None,
    });
  }
  if args.dev_vite {
    return Ok(ResolvedLaunch {
      mode: LaunchMode::Dev,
      connect_url: None,
    });
  }
  if args.local {
    save_connection(user_data, &ConnectionFile::Local);
    return Ok(ResolvedLaunch {
      mode: LaunchMode::Local,
      connect_url: None,
    });
  }
  if let Some(raw) = &args.connect {
    if raw.trim().is_empty() {
      return Err(format!(
        "--connect: не указан адрес сервера (пример: --connect 10.0.0.5:{DEFAULT_SERVER_PORT})"
      ));
    }
    let Some(url) = normalize_server_url(raw) else {
      return Err(format!("--connect: не удалось разобрать адрес «{raw}»"));
    };
    save_connection(
      user_data,
      &ConnectionFile::Remote { url: url.clone() },
    );
    return Ok(ResolvedLaunch {
      mode: LaunchMode::Connect,
      connect_url: Some(url),
    });
  }
  if let Some(ConnectionFile::Remote { url }) = load_connection(user_data) {
    if let Some(normalized) = normalize_server_url(&url) {
      return Ok(ResolvedLaunch {
        mode: LaunchMode::Connect,
        connect_url: Some(normalized),
      });
    }
  }
  Ok(ResolvedLaunch {
    mode: LaunchMode::Local,
    connect_url: None,
  })
}

// ── window.json ─────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
pub struct SavedBounds {
  #[serde(default)]
  pub maximized: Option<bool>,
  #[serde(default)]
  pub x: Option<i32>,
  #[serde(default)]
  pub y: Option<i32>,
  #[serde(default)]
  pub width: Option<u32>,
  #[serde(default)]
  pub height: Option<u32>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct BoundsRecord {
  pub maximized: bool,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub x: Option<i32>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub y: Option<i32>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub width: Option<u32>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub height: Option<u32>,
}

/// Missing or unreadable window.json yields defaults (1600x960, maximized).
pub fn load_window_bounds(user_data: &Path) -> SavedBounds {
  fs::read_to_string(user_data.join(WINDOW_FILE))
    .ok()
    .and_then(|raw| serde_json::from_str::<SavedBounds>(&raw).ok())
    .unwrap_or_default()
}

pub fn write_window_bounds(user_data: &Path, bounds: &BoundsRecord) {
  if let Ok(json) = serde_json::to_string(bounds) {
    let _ = fs::write(user_data.join(WINDOW_FILE), json);
  }
}

// ── shared state ────────────────────────────────────────────────────────────

pub struct AppState {
  pub mode: LaunchMode,
  pub target_url: String,
  /// Serialized scheme://host[:port] of `target_url`; the only origin the
  /// main window may render and the only origin the bridge trusts.
  pub origin: String,
  pub bridge_enabled: bool,
  pub user_data: PathBuf,
  pub log_file: Option<PathBuf>,
  pub resources: Resources,
  pub backend_port: u16,
  pub backend: Mutex<Option<ManagedChild>>,
  pub sidecar: Mutex<Option<ManagedChild>>,
  pub sidecar_probe_stop: Arc<AtomicBool>,
  pub sidecar_install: Arc<Mutex<SidecarInstall>>,
  pub lan_urls: Vec<String>,
  /// Debounced window.json writer job queue (see `window::spawn_bounds_writer`).
  pub bounds_tx: Mutex<Option<Sender<crate::window::BoundsJob>>>,
  /// Last maximized state pushed to the page, so drag/move noise does not eval.
  pub last_maximized: AtomicBool,
  pub tray: Mutex<Option<tauri::tray::TrayIcon<tauri::Wry>>>,
}

impl AppState {
  pub fn platform_name() -> &'static str {
    #[cfg(target_os = "windows")]
    {
      "win32"
    }
    #[cfg(target_os = "macos")]
    {
      "darwin"
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
      "linux"
    }
  }

  pub fn app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
  }

  /// Tear down both managed children in Electron's before-quit order
  /// (backend first, then sidecar). Idempotent: a second call finds `None`.
  pub fn stop_children(&self) {
    self.sidecar_probe_stop.store(true, Ordering::SeqCst);
    crate::sidecar_install::stop(&self.sidecar_install);
    let backend = self
      .backend
      .lock()
      .ok()
      .and_then(|mut slot| slot.take());
    drop(backend);
    let sidecar = self
      .sidecar
      .lock()
      .ok()
      .and_then(|mut slot| slot.take());
    drop(sidecar);
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::cli::parse_args;

  fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
      "mmochip-state-{tag}-{}-{}",
      std::process::id(),
      std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
  }

  #[test]
  fn mode_precedence_matches_electron() {
    let dir = temp_dir("modes");
    let serve = parse_args(&["--serve".into(), "--local".into()]);
    assert_eq!(resolve_launch(&dir, &serve, false).unwrap().mode, LaunchMode::Serve);
    let env_serve = parse_args(&["--connect".into(), "10.0.0.5".into()]);
    assert_eq!(resolve_launch(&dir, &env_serve, true).unwrap().mode, LaunchMode::Serve);
    let dev = parse_args(&["--dev-vite".into(), "--local".into()]);
    let resolved = resolve_launch(&dir, &dev, false).unwrap();
    assert_eq!(resolved.mode, LaunchMode::Dev);
    let _ = fs::remove_dir_all(&dir);
  }

  #[test]
  fn local_persists_and_connect_beats_saved_remote() {
    let dir = temp_dir("persist");
    let connect = parse_args(&["--connect".into(), "10.0.0.5".into()]);
    let resolved = resolve_launch(&dir, &connect, false).unwrap();
    assert_eq!(resolved.mode, LaunchMode::Connect);
    assert_eq!(resolved.connect_url.as_deref(), Some("http://10.0.0.5:3101/"));
    let saved = fs::read_to_string(dir.join(CONNECTION_FILE)).unwrap();
    assert!(saved.contains("\"mode\": \"remote\""));
    assert!(saved.contains("\"url\": \"http://10.0.0.5:3101/\""));

    // Plain launch reconnects to the persisted remote URL.
    let plain = parse_args(&[]);
    let again = resolve_launch(&dir, &plain, false).unwrap();
    assert_eq!(again.mode, LaunchMode::Connect);
    assert_eq!(again.connect_url.as_deref(), Some("http://10.0.0.5:3101/"));

    // --local forgets the remote connection.
    let local = parse_args(&["--local".into()]);
    assert_eq!(resolve_launch(&dir, &local, false).unwrap().mode, LaunchMode::Local);
    assert_eq!(
      fs::read_to_string(dir.join(CONNECTION_FILE)).unwrap(),
      "{\n  \"mode\": \"local\"\n}\n"
    );
    assert_eq!(resolve_launch(&dir, &plain, false).unwrap().mode, LaunchMode::Local);
    let _ = fs::remove_dir_all(&dir);
  }

  #[test]
  fn invalid_connect_arguments_are_errors() {
    let dir = temp_dir("connect");
    let empty = parse_args(&["--connect".into()]);
    assert!(resolve_launch(&dir, &empty, false).unwrap_err().contains("--connect"));
    let bad = parse_args(&["--connect".into(), "ftp://host".into()]);
    assert!(resolve_launch(&dir, &bad, false).unwrap_err().contains("ftp://host"));
    assert!(!dir.join(CONNECTION_FILE).exists());
    let _ = fs::remove_dir_all(&dir);
  }

  #[test]
  fn window_bounds_roundtrip_and_electron_compat() {
    let dir = temp_dir("bounds");
    assert_eq!(load_window_bounds(&dir), SavedBounds::default());
    fs::write(dir.join(WINDOW_FILE), r#"{"maximized":true}"#).unwrap();
    let saved = load_window_bounds(&dir);
    assert_eq!(saved.maximized, Some(true));
    assert_eq!(saved.width, None);
    fs::write(
      dir.join(WINDOW_FILE),
      r#"{"maximized":false,"x":120,"y":80,"width":1400,"height":900}"#,
    )
    .unwrap();
    let saved = load_window_bounds(&dir);
    assert_eq!(saved.maximized, Some(false));
    assert_eq!(saved.x, Some(120));
    assert_eq!(saved.width, Some(1400));

    write_window_bounds(
      &dir,
      &BoundsRecord {
        maximized: true,
        x: None,
        y: None,
        width: None,
        height: None,
      },
    );
    assert_eq!(fs::read_to_string(dir.join(WINDOW_FILE)).unwrap(), r#"{"maximized":true}"#);
    write_window_bounds(
      &dir,
      &BoundsRecord {
        maximized: false,
        x: Some(1),
        y: Some(2),
        width: Some(1600),
        height: Some(960),
      },
    );
    assert_eq!(
      fs::read_to_string(dir.join(WINDOW_FILE)).unwrap(),
      r#"{"maximized":false,"x":1,"y":2,"width":1600,"height":960}"#
    );
    let _ = fs::remove_dir_all(&dir);
  }
}
