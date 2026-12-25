//! Optional ML sidecar plugin supervision.
//!
//! Mirrors the Electron shell: the sidecar ships as an optional plugin
//! (`scripts/setup_ml_desktop.*` builds a venv inside `resources/app/ml`).
//! When `ml/sidecar.py` and the venv interpreter are present, the shell
//! starts it next to the backend in local and serve modes; without the plugin
//! ML features answer "sidecar unreachable". `--connect` never starts one.

use std::env;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use url::Url;

use crate::backend::http_get_loopback;
use crate::logging::log;
use crate::paths::Resources;
use crate::process::ManagedChild;

pub const SIDECAR_STARTUP_PROBE: Duration = Duration::from_secs(600);
const PROBE_INTERVAL: Duration = Duration::from_millis(500);

pub struct SidecarPlugin {
  pub python: PathBuf,
  pub script: PathBuf,
  pub ml_dir: PathBuf,
}

pub fn find_plugin(resources: &Resources) -> Option<SidecarPlugin> {
  let ml_dir = resources.app_root.join("ml");
  let script = ml_dir.join("sidecar.py");
  #[cfg(target_os = "windows")]
  let python = ml_dir.join(".venv").join("Scripts").join("python.exe");
  #[cfg(not(target_os = "windows"))]
  let python = ml_dir.join(".venv").join("bin").join("python");
  if python.is_file() && script.is_file() {
    Some(SidecarPlugin {
      python,
      script,
      ml_dir,
    })
  } else {
    None
  }
}

/// Port from CHIPTOOL_ML_SIDECAR_URL, default 8001 (Electron parity: only an
/// explicit port in the URL counts; unparseable or portless values fall back).
pub fn sidecar_port() -> u16 {
  env::var("CHIPTOOL_ML_SIDECAR_URL")
    .ok()
    .and_then(|raw| Url::parse(raw.trim()).ok())
    .and_then(|url| url.port())
    .filter(|port| *port > 0)
    .unwrap_or(8001)
}

fn healthy(port: u16) -> bool {
  matches!(
    http_get_loopback(port, "/health", Duration::from_millis(800)),
    Ok(response) if response.status < 500
  )
}

fn wait_for_health(port: u16, timeout: Duration, stop: &AtomicBool) -> bool {
  let started = Instant::now();
  loop {
    if stop.load(Ordering::SeqCst) {
      return false;
    }
    if healthy(port) {
      return true;
    }
    if started.elapsed() >= timeout {
      return false;
    }
    thread::sleep(PROBE_INTERVAL);
  }
}

fn spawn_probe(name: &'static str, port: u16, timeout: Duration, stop: Arc<AtomicBool>, ok: &'static str, fail: &'static str) {
  let _ = thread::Builder::new()
    .name(name.to_string())
    .spawn(move || {
      if wait_for_health(port, timeout, &stop) {
        log(&ok.replace("{port}", &port.to_string()));
      } else if !stop.load(Ordering::SeqCst) {
        log(&fail.replace("{port}", &port.to_string()));
      }
    });
}

/// Start the sidecar when the plugin is installed; otherwise probe whatever
/// already listens on the configured port and record the outcome. Returns the
/// managed child (when spawned) and whether the plugin is installed — the
/// `mlSidecar` flag surfaced through `desktop_info`. The window never waits on
/// torch import: health is probed in the background.
pub fn start_sidecar(
  resources: &Resources,
  user_data: &Path,
  stop: Arc<AtomicBool>,
) -> (Option<ManagedChild>, bool) {
  let port = sidecar_port();
  let Some(plugin) = find_plugin(resources) else {
    log(&format!(
      "ml sidecar: plugin not installed - probing an already-running sidecar on 127.0.0.1:{port}"
    ));
    spawn_probe(
      "sidecar-probe",
      port,
      Duration::from_secs(3),
      stop,
      "ml sidecar: plugin not installed - an existing sidecar answers on 127.0.0.1:{port}",
      "ml sidecar: plugin not installed and nothing answers on 127.0.0.1:{port} - ML features answer sidecar unreachable. Run setup_ml.ps1 / setup_ml.bat near the app to install it.",
    );
    return (None, false);
  };

  log(&format!(
    "ml sidecar: plugin present - starting it on 127.0.0.1:{port}"
  ));
  let mut command = Command::new(&plugin.python);
  command
    .arg(&plugin.script)
    .arg("--host")
    .arg("127.0.0.1")
    .arg("--port")
    .arg(port.to_string())
    // Keep training data / cv dumps in the profile, not inside the app dir.
    .arg("--data-root")
    .arg(user_data.join("data"))
    .current_dir(&plugin.ml_dir)
    // Stream log lines instead of buffering them in the pipe.
    .env("PYTHONUNBUFFERED", "1")
    .env("PYTHONIOENCODING", "utf-8");

  let child = match ManagedChild::spawn("sidecar", command) {
    Ok(child) => Some(child),
    Err(error) => {
      log(&format!("ml sidecar spawn failed: {error}"));
      None
    }
  };
  if child.is_some() {
    // First start imports torch (slow, sometimes minutes) - probe in the
    // background and just record the outcome, the window must not wait.
    spawn_probe(
      "sidecar-probe",
      port,
      SIDECAR_STARTUP_PROBE,
      stop,
      "sidecar up on http://127.0.0.1:{port}",
      "sidecar: /health did not answer within 10 minutes - ML may be unavailable (see [sidecar] log lines)",
    );
  }
  (child, true)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn missing_plugin_is_none() {
    let root = env::temp_dir().join(format!("mmochip-sidecar-test-{}", std::process::id()));
    let resources = Resources::new(root);
    assert!(find_plugin(&resources).is_none());
  }
}
