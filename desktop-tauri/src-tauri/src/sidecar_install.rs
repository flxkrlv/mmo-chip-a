//! GUI-driven ML sidecar installer supervision.
//!
//! The packaged app ships the platform installer scripts next to the resources
//! tree (`installers/setup_ml.ps1` on Windows, `installers/setup_ml.sh` on
//! Linux/macOS). This module locates the script for the current host, spawns it
//! with the explicit app directory, captures stdout/stderr into a bounded log
//! shown in Settings, and tracks the phase/exit status. Only one install runs
//! at a time; closing the app kills the in-flight installer tree.

use std::env;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde::Serialize;

use crate::logging::log;
use crate::paths::Resources;

/// Keep the tail of the installer output bounded; torch/pip logs can be long.
pub const MAX_LOG_BYTES: usize = 48 * 1024;
const MAX_LINE_BYTES: usize = 4096;
const POLL_INTERVAL: Duration = Duration::from_millis(150);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallPhase {
  Idle,
  Running,
  Succeeded,
  Failed,
}

impl InstallPhase {
  pub fn as_str(self) -> &'static str {
    match self {
      InstallPhase::Idle => "idle",
      InstallPhase::Running => "running",
      InstallPhase::Succeeded => "succeeded",
      InstallPhase::Failed => "failed",
    }
  }
}

pub struct SidecarInstall {
  pub phase: InstallPhase,
  pub exit_code: Option<i32>,
  pub message: Option<String>,
  pub log: String,
  pub child: Option<Child>,
}

impl SidecarInstall {
  pub fn new() -> Self {
    Self {
      phase: InstallPhase::Idle,
      exit_code: None,
      message: None,
      log: String::new(),
      child: None,
    }
  }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SidecarStatus {
  pub platform: String,
  pub installed: bool,
  pub running: bool,
  pub python_available: bool,
  pub install_script_available: bool,
  pub install_script: Option<String>,
  pub phase: String,
  pub exit_code: Option<i32>,
  pub message: Option<String>,
  pub log: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstallerLocation {
  pub app_dir: PathBuf,
  pub script: PathBuf,
}

/// Platform-appropriate script names ordered from packaged Tauri layout to the
/// flat legacy layout shipped next to the executable.
fn script_candidates() -> &'static [&'static str] {
  #[cfg(target_os = "windows")]
  {
    &["installers/setup_ml.ps1", "setup_ml.ps1"]
  }
  #[cfg(not(target_os = "windows"))]
  {
    &["installers/setup_ml.sh", "setup_ml.sh"]
  }
}

/// Tauri's `resource_dir()` is a verbatim path (`\\?\C:\...`) on Windows.
/// PowerShell 5.1 `Join-Path` rejects verbatim paths ("drive is null"), so
/// strip the prefix before handing paths to the installer script.
fn strip_verbatim_prefix(path: &Path) -> PathBuf {
  #[cfg(target_os = "windows")]
  {
    let raw = path.as_os_str().to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
      return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
      return PathBuf::from(rest);
    }
  }
  path.to_path_buf()
}

/// Locate the installer script and the app directory passed to `-AppDir`.
///
/// Packaged layout: `<install>/resources/{app,bin,runtime}` and
/// `<install>/installers/setup_ml.*`; the resources root's parent is the app
/// directory. Dev staging has the same shape under `desktop-tauri/build/staging`.
pub fn find_installer(resources: &Resources, platform: &str) -> Option<InstallerLocation> {
  if !platform_script_matches(platform) {
    return None;
  }
  let root = strip_verbatim_prefix(&resources.root);
  let mut app_dirs: Vec<PathBuf> = Vec::new();
  if let Some(parent) = root.parent() {
    app_dirs.push(parent.to_path_buf());
  }
  app_dirs.push(root);
  for app_dir in app_dirs {
    for relative in script_candidates() {
      let script = app_dir.join(relative);
      if script.is_file() {
        return Some(InstallerLocation { app_dir, script });
      }
    }
  }
  None
}

fn platform_script_matches(platform: &str) -> bool {
  let is_windows = platform == "win32";
  let wants_windows = cfg!(target_os = "windows");
  is_windows == wants_windows
}

fn path_has_command(names: &[&str]) -> bool {
  let Some(path) = env::var_os("PATH") else {
    return false;
  };
  for dir in env::split_paths(&path) {
    for name in names {
      let candidate = dir.join(name);
      if candidate.is_file() {
        return true;
      }
    }
  }
  false
}

pub fn python_available() -> bool {
  #[cfg(target_os = "windows")]
  {
    path_has_command(&["python.exe", "python3.exe", "py.exe"])
  }
  #[cfg(not(target_os = "windows"))]
  {
    path_has_command(&["python3", "python"])
  }
}

pub fn build_install_command(script: &Path, app_dir: &Path) -> Command {
  #[cfg(target_os = "windows")]
  {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mut command = Command::new("powershell.exe");
    command.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"]);
    command.arg(script);
    command.arg("-AppDir").arg(app_dir);
    command.creation_flags(CREATE_NO_WINDOW);
    command
  }
  #[cfg(not(target_os = "windows"))]
  {
    let mut command = Command::new("bash");
    command.arg(script);
    command.arg(app_dir);
    command
  }
}

fn append_log(log: &mut String, line: &str) {
  if !log.is_empty() {
    log.push('\n');
  }
  log.push_str(line);
  if log.len() > MAX_LOG_BYTES {
    let mut cut = log.len() - MAX_LOG_BYTES;
    while cut < log.len() && !log.is_char_boundary(cut) {
      cut += 1;
    }
    if let Some(offset) = log[cut..].find('\n') {
      cut += offset + 1;
    }
    log.drain(..cut);
  }
}

fn lock_install(shared: &Arc<Mutex<SidecarInstall>>) -> std::sync::MutexGuard<'_, SidecarInstall> {
  match shared.lock() {
    Ok(guard) => guard,
    Err(poisoned) => poisoned.into_inner(),
  }
}

fn spawn_reader<R: Read + Send + 'static>(
  label: &'static str,
  pipe: R,
  shared: Arc<Mutex<SidecarInstall>>,
) -> thread::JoinHandle<()> {
  thread::Builder::new()
    .name(format!("{label}-reader"))
    .spawn(move || {
      let mut reader = BufReader::new(pipe);
      let mut buf: Vec<u8> = Vec::new();
      loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf) {
          Ok(0) => break,
          Ok(_) => {
            if buf.len() > MAX_LINE_BYTES {
              buf.truncate(MAX_LINE_BYTES);
            }
            let text = String::from_utf8_lossy(&buf);
            let line = text.trim_end_matches(['\r', '\n']);
            if line.is_empty() {
              continue;
            }
            {
              let mut guard = lock_install(&shared);
              append_log(&mut guard.log, line);
            }
            log(&format!("ml installer: {line}"));
          }
          Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
          Err(_) => break,
        }
      }
    })
    .unwrap_or_else(|error| {
      log(&format!("ml installer {label} reader spawn failed: {error}"));
      thread::spawn(|| {})
    })
}

fn finish(
  shared: &Arc<Mutex<SidecarInstall>>,
  exit_code: Option<i32>,
  message: String,
) {
  let mut guard = lock_install(shared);
  guard.child = None;
  guard.exit_code = exit_code;
  guard.message = Some(message);
  guard.phase = if exit_code == Some(0) {
    InstallPhase::Succeeded
  } else {
    InstallPhase::Failed
  };
}

fn monitor(
  shared: Arc<Mutex<SidecarInstall>>,
  readers: Vec<thread::JoinHandle<()>>,
) {
  let code: Option<i32> = loop {
    let waited: Result<Option<Option<i32>>, String> = {
      let mut guard = lock_install(&shared);
      match guard.child.as_mut() {
        Some(child) => match child.try_wait() {
          Ok(Some(status)) => Ok(Some(status.code())),
          Ok(None) => Ok(None),
          Err(error) => Err(error.to_string()),
        },
        None => Ok(Some(None)),
      }
    };
    match waited {
      Ok(Some(code)) => break code,
      Ok(None) => thread::sleep(POLL_INTERVAL),
      Err(error) => {
        log(&format!("ml installer wait failed: {error}"));
        let mut guard = lock_install(&shared);
        if let Some(mut child) = guard.child.take() {
          let _ = child.kill();
          let _ = child.wait();
        }
        break None;
      }
    }
  };
  for handle in readers {
    let _ = handle.join();
  }
  let message = if code == Some(0) {
    "ML sidecar installed. Restart mmo-chip.exe to start it.".to_string()
  } else {
    format!(
      "Installer exited with code {}. See the log below.",
      code.map(|c| c.to_string()).unwrap_or_else(|| "unknown".to_string())
    )
  };
  finish(&shared, code, message.clone());
  log(&format!("ml installer finished: {message}"));
}

/// Start the platform installer. Returns an error for a missing script, an
/// already-running install, or a spawn failure; the failure is also recorded
/// in the shared status so the UI can display it.
pub fn start_install(
  resources: &Resources,
  shared: &Arc<Mutex<SidecarInstall>>,
) -> Result<(), String> {
  let platform = crate::state::AppState::platform_name();
  let location = find_installer(resources, platform).ok_or_else(|| {
    let script = if platform == "win32" {
      "installers/setup_ml.ps1"
    } else {
      "installers/setup_ml.sh"
    };
    let message = format!(
      "ML installer script not found ({script} next to resources). Reinstall or re-extract the app package."
    );
    let mut guard = lock_install(shared);
    guard.phase = InstallPhase::Failed;
    guard.message = Some(message.clone());
    append_log(&mut guard.log, &message);
    message
  })?;

  {
    let guard = lock_install(shared);
    if guard.phase == InstallPhase::Running {
      return Err("ML sidecar installation is already running".to_string());
    }
  }

  let mut command = build_install_command(&location.script, &location.app_dir);
  command
    .current_dir(&location.app_dir)
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .env("PYTHONUNBUFFERED", "1")
    .env("PYTHONIOENCODING", "utf-8");

  let mut child = match command.spawn() {
    Ok(child) => child,
    Err(error) => {
      let message = format!(
        "Failed to start ML installer {}: {error}",
        location.script.display()
      );
      let mut guard = lock_install(shared);
      guard.phase = InstallPhase::Failed;
      guard.exit_code = None;
      guard.message = Some(message.clone());
      guard.child = None;
      append_log(&mut guard.log, &message);
      log(&message);
      return Err(message);
    }
  };

  let stdout = child.stdout.take();
  let stderr = child.stderr.take();
  {
    let mut guard = lock_install(shared);
    guard.phase = InstallPhase::Running;
    guard.exit_code = None;
    guard.message = None;
    guard.log.clear();
    guard.child = Some(child);
  }
  log(&format!(
    "ml installer: started {} (app dir {})",
    location.script.display(),
    location.app_dir.display()
  ));

  let mut readers = Vec::new();
  if let Some(pipe) = stdout {
    readers.push(spawn_reader("stdout", pipe, shared.clone()));
  }
  if let Some(pipe) = stderr {
    readers.push(spawn_reader("stderr", pipe, shared.clone()));
  }
  let monitor_shared = shared.clone();
  if let Err(error) = thread::Builder::new()
    .name("ml-installer-monitor".to_string())
    .spawn(move || monitor(monitor_shared, readers))
  {
    let message = format!("Failed to start installer monitor: {error}");
    let mut guard = lock_install(shared);
    if let Some(mut child) = guard.child.take() {
      let _ = child.kill();
      let _ = child.wait();
    }
    guard.phase = InstallPhase::Failed;
    guard.message = Some(message.clone());
    return Err(message);
  }
  Ok(())
}

/// Kill an in-flight installer on app shutdown. Idempotent.
pub fn stop(shared: &Arc<Mutex<SidecarInstall>>) {
  let mut guard = lock_install(shared);
  if let Some(mut child) = guard.child.take() {
    let _ = child.kill();
    let _ = child.wait();
    guard.phase = InstallPhase::Failed;
    guard.exit_code = None;
    guard.message = Some("ML sidecar installation was cancelled.".to_string());
    append_log(&mut guard.log, "Installation cancelled (app shutting down).");
  }
}

/// Snapshot for the Settings UI. Installed/running are read live so the panel
/// updates as soon as the installer finishes or a restarted shell spawns the
/// sidecar.
pub fn status(
  resources: &Resources,
  shared: &Arc<Mutex<SidecarInstall>>,
  running: bool,
) -> SidecarStatus {
  let platform = crate::state::AppState::platform_name().to_string();
  let location = find_installer(resources, &platform);
  let guard = lock_install(shared);
  SidecarStatus {
    platform,
    installed: crate::sidecar::find_plugin(resources).is_some(),
    running,
    python_available: python_available(),
    install_script_available: location.is_some(),
    install_script: location.map(|found| found.script.display().to_string()),
    phase: guard.phase.as_str().to_string(),
    exit_code: guard.exit_code,
    message: guard.message.clone(),
    log: guard.log.clone(),
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn append_log_keeps_tail_within_bound() {
    let mut log = String::new();
    for index in 0..5000 {
      append_log(&mut log, &format!("line {index} {}", "x".repeat(40)));
    }
    assert!(log.len() <= MAX_LOG_BYTES);
    assert!(log.contains("line 4999"));
    assert!(!log.contains("line 0 "));
  }

  #[test]
  fn append_log_preserves_utf8_boundaries() {
    let mut log = String::new();
    for _ in 0..400 {
      append_log(&mut log, "привет мир ".repeat(10).trim());
    }
    assert!(log.len() <= MAX_LOG_BYTES);
    assert!(log.is_char_boundary(0));
  }

  #[test]
  fn packaged_layout_finds_installer_in_parent() {
    let root = env::temp_dir().join(format!(
      "mmochip-installer-test-{}-{}",
      std::process::id(),
      std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default()
    ));
    let resources = root.join("resources");
    let installers = root.join("installers");
    std::fs::create_dir_all(&installers).unwrap();
    let script_name = if cfg!(target_os = "windows") {
      "setup_ml.ps1"
    } else {
      "setup_ml.sh"
    };
    let script = installers.join(script_name);
    std::fs::write(&script, "#!/bin/sh\nexit 0\n").unwrap();
    let found = find_installer(&Resources::new(resources.clone()), crate::state::AppState::platform_name())
      .expect("installer should be found next to resources");
    assert_eq!(found.app_dir, root);
    assert_eq!(found.script, script);
    let _ = std::fs::remove_dir_all(&root);
  }

  #[test]
  fn install_lifecycle_captures_output_and_completes() {
    let root = env::temp_dir().join(format!(
      "mmochip-installer-run-{}-{}",
      std::process::id(),
      std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default()
    ));
    let resources_dir = root.join("resources");
    std::fs::create_dir_all(resources_dir.join("app").join("ml")).unwrap();
    let installers = root.join("installers");
    std::fs::create_dir_all(&installers).unwrap();
    let marker = "mmochip-installer-marker";
    if cfg!(target_os = "windows") {
      std::fs::write(
        installers.join("setup_ml.ps1"),
        format!(
          "param([string]$AppDir)\r\nWrite-Host '{marker}'\r\nWrite-Host \"app=$AppDir\"\r\n"
        ),
      )
      .unwrap();
    } else {
      std::fs::write(
        installers.join("setup_ml.sh"),
        format!("#!/usr/bin/env bash\necho '{marker}'\necho \"app=$1\"\n"),
      )
      .unwrap();
    }
    let resources = Resources::new(resources_dir);
    let shared = Arc::new(Mutex::new(SidecarInstall::new()));
    start_install(&resources, &shared).expect("installer should start");
    let deadline = std::time::Instant::now() + Duration::from_secs(15);
    loop {
      let snapshot = status(&resources, &shared, false);
      if snapshot.phase != "running" {
        assert_eq!(snapshot.phase, "succeeded", "message={:?} log={:?}", snapshot.message, snapshot.log);
        assert!(snapshot.log.contains(marker), "log={:?}", snapshot.log);
        assert!(snapshot.log.contains(&format!("app={}", root.display())), "log={:?}", snapshot.log);
        assert_eq!(snapshot.exit_code, Some(0));
        break;
      }
      assert!(std::time::Instant::now() < deadline, "installer timed out");
      thread::sleep(Duration::from_millis(50));
    }
    let _ = std::fs::remove_dir_all(&root);
  }

  #[cfg(target_os = "windows")]
  #[test]
  fn verbatim_resources_path_is_normalized_for_installer() {
    let root = env::temp_dir().join(format!(
      "mmochip-installer-verbatim-{}-{}",
      std::process::id(),
      std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default()
    ));
    let resources_dir = root.join("resources");
    std::fs::create_dir_all(resources_dir.join("app").join("ml")).unwrap();
    let installers = root.join("installers");
    std::fs::create_dir_all(&installers).unwrap();
    std::fs::write(installers.join("setup_ml.ps1"), "param([string]$AppDir)\r\n").unwrap();
    let verbatim = PathBuf::from(format!(r"\\?\{}", resources_dir.display()));
    let found = find_installer(
      &Resources::new(verbatim),
      crate::state::AppState::platform_name(),
    )
    .expect("installer should be found from verbatim resources path");
    assert_eq!(found.app_dir, root);
    assert_eq!(found.script, installers.join("setup_ml.ps1"));
    assert!(!found.app_dir.to_string_lossy().starts_with(r"\\?\"));
    let _ = std::fs::remove_dir_all(&root);
  }

  #[test]
  fn command_passes_explicit_app_dir() {
    let script = PathBuf::from("installers/setup_ml");
    let app_dir = PathBuf::from("C:/tools/mmo-chip");
    let command = build_install_command(&script, &app_dir);
    #[cfg(target_os = "windows")]
    {
      assert_eq!(command.get_program(), "powershell.exe");
      let args: Vec<std::ffi::OsString> = command.get_args().map(|a| a.to_os_string()).collect();
      assert!(args.iter().any(|a| a == "-ExecutionPolicy"));
      assert!(args.iter().any(|a| a == "Bypass"));
      assert!(args.iter().any(|a| a == "-AppDir"));
      assert!(args.iter().any(|a| a == script.as_os_str()));
    }
    #[cfg(not(target_os = "windows"))]
    {
      assert_eq!(command.get_program(), "bash");
      let args: Vec<std::ffi::OsString> = command.get_args().map(|a| a.to_os_string()).collect();
      assert_eq!(args[0], script.as_os_str());
      assert_eq!(args[1], app_dir.as_os_str());
    }
  }
}
