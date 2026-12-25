//! Filesystem layout: bundled resources, user-data location, runtime lookup.
//!
//! User data stays compatible with the Electron shell: `%APPDATA%/mmo-chip`
//! (`~/.config/mmo-chip` on Linux), containing `data/`, `window.json`,
//! `connection.json`, `logs/`. `--user-data-dir=` overrides it and
//! `--portable` / `MMOCHECK_PORTABLE=1` keeps everything in
//! `<exe dir>/portable-data`; an unwritable profile falls back to
//! `<resources>/portable-data`, exactly like the Electron launcher.

use std::env;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct Resources {
  pub root: PathBuf,
  pub app_root: PathBuf,
  pub bin_dir: PathBuf,
  pub runtime_dir: PathBuf,
}

impl Resources {
  pub fn new(root: PathBuf) -> Self {
    Self {
      app_root: root.join("app"),
      bin_dir: root.join("bin"),
      runtime_dir: root.join("runtime"),
      root,
    }
  }

  pub fn backend_entry(&self) -> PathBuf {
    self.app_root.join("backend").join("dist").join("index.js")
  }

  pub fn frontend_dist(&self) -> PathBuf {
    self.app_root.join("frontend").join("dist")
  }

  pub fn has_backend_bundle(&self) -> bool {
    self.backend_entry().is_file()
  }
}

fn absolute(path: &Path) -> PathBuf {
  if path.is_absolute() {
    path.to_path_buf()
  } else {
    env::current_dir()
      .map(|cwd| cwd.join(path))
      .unwrap_or_else(|_| path.to_path_buf())
  }
}

fn looks_like_resources(dir: &Path) -> bool {
  dir.join("app").is_dir() && dir.join("app").join("backend").is_dir()
}

/// Resolve the staged resources root.
///
/// Order: explicit `MMOCHECK_RESOURCES`, packaged `resource_dir()/resources`,
/// `resource_dir()` itself, then the dev staging tree next to this crate's
/// manifest (`desktop-tauri/build/staging/resources`).
pub fn resolve_resources(resource_dir: Option<&Path>) -> Resources {
  let mut candidates: Vec<PathBuf> = Vec::new();
  if let Ok(raw) = env::var("MMOCHECK_RESOURCES") {
    if !raw.trim().is_empty() {
      candidates.push(absolute(Path::new(raw.trim())));
    }
  }
  if let Some(rd) = resource_dir {
    candidates.push(rd.join("resources"));
    if looks_like_resources(rd) {
      candidates.push(rd.to_path_buf());
    }
  }
  let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
    .join("..")
    .join("build")
    .join("staging")
    .join("resources");
  let has_env = !candidates.is_empty();
  candidates.push(dev.clone());

  if let Some(found) = candidates
    .iter()
    .find(|dir| Resources::new((*dir).clone()).has_backend_bundle())
  {
    return Resources::new(found.clone());
  }
  if has_env {
    return Resources::new(candidates[0].clone());
  }
  if let Some(found) = candidates.iter().find(|dir| looks_like_resources(dir)) {
    return Resources::new(found.clone());
  }
  // Last resort: packaged resource dir if it exists, else dev staging path.
  if let Some(rd) = resource_dir {
    let installed = rd.join("resources");
    if installed.is_dir() {
      return Resources::new(installed);
    }
  }
  Resources::new(dev)
}

#[derive(Debug, Clone)]
pub struct DataDir {
  pub path: PathBuf,
  /// Human-readable provenance for the log line.
  pub choice: String,
}

fn probe_writable(dir: &Path) -> bool {
  if fs::create_dir_all(dir).is_err() {
    return false;
  }
  let probe = dir.join(format!(".write-test-{}", std::process::id()));
  match fs::write(&probe, b"ok") {
    Ok(()) => {
      let _ = fs::remove_file(&probe);
      true
    }
    Err(_) => false,
  }
}

fn default_app_data_root() -> Option<PathBuf> {
  #[cfg(target_os = "windows")]
  {
    env::var_os("APPDATA")
      .filter(|v| !v.is_empty())
      .map(|v| PathBuf::from(v).join("mmo-chip"))
  }
  #[cfg(target_os = "macos")]
  {
    env::var_os("HOME").map(|home| {
      PathBuf::from(home)
        .join("Library")
        .join("Application Support")
        .join("mmo-chip")
    })
  }
  #[cfg(all(unix, not(target_os = "macos")))]
  {
    env::var_os("XDG_CONFIG_HOME")
      .filter(|v| !v.is_empty())
      .map(PathBuf::from)
      .or_else(|| env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")))
      .map(|base| base.join("mmo-chip"))
  }
}

fn exe_dir() -> Option<PathBuf> {
  env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf()))
}

/// Resolve the user-data directory. `--user-data-dir=` wins; then explicit
/// portable mode (which errors when not writable); then the profile directory
/// with the Electron-compatible fallback.
pub fn resolve_data_dir(
  args: &[String],
  resources_root: &Path,
  env_portable: Option<&str>,
) -> Result<DataDir, String> {
  if let Some(raw) = crate::cli::user_data_dir_arg(args) {
    if !raw.trim().is_empty() {
      let portable = absolute(Path::new(raw.trim()));
      if !probe_writable(&portable) {
        return Err(format!(
          "user data directory is not writable: {}",
          portable.display()
        ));
      }
      return Ok(DataDir {
        choice: format!("{} (from --user-data-dir)", portable.display()),
        path: portable,
      });
    }
  }

  if crate::cli::portable_flag(args, env_portable) {
    let base = exe_dir().unwrap_or_else(|| resources_root.to_path_buf());
    let portable = base.join("portable-data");
    if !probe_writable(&portable) {
      return Err(format!(
        "portable mode cannot write next to the executable: {}",
        portable.display()
      ));
    }
    return Ok(DataDir {
      choice: format!("{} (portable --portable)", portable.display()),
      path: portable,
    });
  }

  if let Some(preferred) = default_app_data_root() {
    if probe_writable(&preferred) {
      return Ok(DataDir {
        path: preferred.clone(),
        choice: preferred.display().to_string(),
      });
    }
  }

  let portable = resources_root.join("portable-data");
  if !probe_writable(&portable) {
    return Err(format!(
      "user profile is not writable and portable fallback failed: {}",
      portable.display()
    ));
  }
  Ok(DataDir {
    choice: format!("{} (portable fallback — user profile not writable)", portable.display()),
    path: portable,
  })
}

pub fn bundled_binary(bin_dir: &Path, names: &[&str]) -> Option<PathBuf> {
  names
    .iter()
    .map(|name| bin_dir.join(name))
    .find(|candidate| candidate.is_file())
}

pub fn ngspice_binary(resources: &Resources) -> Option<PathBuf> {
  bundled_binary(
    &resources.bin_dir,
    &[
      "Spice64/bin/ngspice_con.exe",
      "ngspice_con.exe",
      "ngspice_con",
      "ngspice.exe",
      "ngspice",
    ],
  )
}

pub fn lvs_binary(resources: &Resources) -> Option<PathBuf> {
  bundled_binary(&resources.bin_dir, &["vyges-lvs.exe", "vyges-lvs"])
}

fn find_on_path(names: &[&str]) -> Option<PathBuf> {
  let path = env::var_os("PATH")?;
  for dir in env::split_paths(&path) {
    for name in names {
      let candidate = dir.join(name);
      if candidate.is_file() {
        return Some(candidate);
      }
    }
  }
  None
}

/// Bundled Node LTS first (`resources/runtime/node.exe` on Windows,
/// `runtime/bin/node` on Unix); `MMOCHECK_NODE_BIN` overrides for lab runs;
/// a system `node` on PATH is the dev-only fallback.
pub fn node_binary(resources: &Resources) -> Option<PathBuf> {
  if let Ok(raw) = env::var("MMOCHECK_NODE_BIN") {
    let candidate = PathBuf::from(raw.trim());
    if candidate.is_file() {
      return Some(candidate);
    }
  }
  #[cfg(target_os = "windows")]
  let bundled = resources.runtime_dir.join("node.exe");
  #[cfg(not(target_os = "windows"))]
  let bundled = {
    let a = resources.runtime_dir.join("bin").join("node");
    if a.is_file() {
      return Some(a);
    }
    resources.runtime_dir.join("node")
  };
  if bundled.is_file() {
    return Some(bundled);
  }
  #[cfg(target_os = "windows")]
  return find_on_path(&["node.exe", "node"]);
  #[cfg(not(target_os = "windows"))]
  find_on_path(&["node"])
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn resources_layout_matches_bundle() {
    let r = Resources::new(PathBuf::from("C:/app/resources"));
    assert_eq!(
      r.backend_entry(),
      PathBuf::from("C:/app/resources/app/backend/dist/index.js")
    );
    assert_eq!(r.frontend_dist(), PathBuf::from("C:/app/resources/app/frontend/dist"));
    assert_eq!(r.runtime_dir, PathBuf::from("C:/app/resources/runtime"));
  }
}
