//! WebView2 download handling.
//!
//! Without an `on_download` handler Tauri never calls `SetHandled(true)`, so
//! anchor/blob downloads triggered by the web app (PNG screenshots, schematic
//! exports, GDS, settings JSON) are silently swallowed by the embedded
//! WebView. This handler mirrors browser behaviour: save to the user's
//! Downloads folder with a sanitized, deduplicated filename. Only downloads
//! from the launch origin (plus same-origin blob/data URLs) are accepted.

use std::path::{Path, PathBuf};

use tauri::webview::DownloadEvent;
use url::Url;

use crate::logging::log;
use crate::security;

const MAX_FILENAME_CHARS: usize = 180;

/// Download callback installed on the main window. Returns `false` to cancel.
pub fn handle_download(event: DownloadEvent<'_>, allowed_origin: &str, downloads_dir: &Path) -> bool {
  match event {
    DownloadEvent::Requested { url, destination } => {
      if !is_allowed_download_url(allowed_origin, &url) {
        log(&format!("download refused (origin/scheme): {url}"));
        return false;
      }
      if let Err(error) = std::fs::create_dir_all(downloads_dir) {
        log(&format!(
          "download refused (cannot create {}): {error}",
          downloads_dir.display()
        ));
        return false;
      }
      let suggested = destination
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("download");
      let name = sanitize_filename(suggested);
      let target = unique_destination(downloads_dir, &name);
      log(&format!("download: {url} -> {}", target.display()));
      *destination = target;
      true
    }
    DownloadEvent::Finished { url, path, success } => {
      let location = path
        .map(|value| value.display().to_string())
        .unwrap_or_else(|| "unknown path".to_string());
      log(&format!(
        "download finished (success={success}): {url} -> {location}"
      ));
      true
    }
    _ => true,
  }
}

/// Same-origin http(s), same-origin blob URLs and data URLs are allowed.
/// Everything else (file:, other origins) is refused.
pub fn is_allowed_download_url(allowed_origin: &str, url: &Url) -> bool {
  match url.scheme() {
    "data" => true,
    "blob" => {
      let raw = url.as_str();
      let prefix = format!("blob:{allowed_origin}/");
      raw == format!("blob:{allowed_origin}") || raw.starts_with(&prefix)
    }
    _ => security::is_http(url) && security::origin_matches(allowed_origin, url),
  }
}

/// Strip path components and characters Windows forbids, avoid reserved
/// device names and bound length while keeping the extension.
pub fn sanitize_filename(raw: &str) -> String {
  let base = raw.rsplit(['/', '\\']).next().unwrap_or(raw);
  let cleaned: String = base
    .chars()
    .map(|ch| {
      if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
        '_'
      } else {
        ch
      }
    })
    .collect();
  let trimmed = cleaned.trim_matches(|ch| ch == ' ' || ch == '.');
  let mut name = if trimmed.is_empty() {
    "download".to_string()
  } else {
    trimmed.to_string()
  };

  let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
  let reserved = matches!(
    stem.as_str(),
    "CON" | "PRN" | "AUX" | "NUL"
      | "COM1" | "COM2" | "COM3" | "COM4" | "COM5" | "COM6" | "COM7" | "COM8" | "COM9"
      | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5" | "LPT6" | "LPT7" | "LPT8" | "LPT9"
  );
  if reserved {
    name.insert(0, '_');
  }

  if name.chars().count() > MAX_FILENAME_CHARS {
    let extension = Path::new(&name)
      .extension()
      .and_then(|value| value.to_str())
      .map(|value| format!(".{value}"))
      .unwrap_or_default();
    let keep = MAX_FILENAME_CHARS.saturating_sub(extension.chars().count());
    let stem: String = name.chars().take(keep).collect();
    name = format!("{}{}", stem, extension);
  }
  name
}

/// `name`, or `stem (1).ext`, `stem (2).ext`, ... when the file already exists.
pub fn unique_destination(dir: &Path, filename: &str) -> PathBuf {
  let candidate = dir.join(filename);
  if !candidate.exists() {
    return candidate;
  }
  let path = Path::new(filename);
  let stem = path
    .file_stem()
    .and_then(|value| value.to_str())
    .unwrap_or(filename);
  let extension = path
    .extension()
    .and_then(|value| value.to_str())
    .map(|value| format!(".{value}"))
    .unwrap_or_default();
  for index in 1..10_000u32 {
    let next = dir.join(format!("{stem} ({index}){extension}"));
    if !next.exists() {
      return next;
    }
  }
  dir.join(format!("{stem} (overflow){}", extension))
}

#[cfg(test)]
mod tests {
  use super::*;

  fn url(raw: &str) -> Url {
    Url::parse(raw).unwrap()
  }

  #[test]
  fn download_urls_are_restricted_to_the_launch_origin() {
    let origin = "http://127.0.0.1:3188";
    assert!(is_allowed_download_url(
      origin,
      &url("http://127.0.0.1:3188/api/files/export.png")
    ));
    assert!(is_allowed_download_url(
      origin,
      &url("blob:http://127.0.0.1:3188/6f0c8a3e-1b2c")
    ));
    assert!(is_allowed_download_url(
      origin,
      &url("data:image/png;base64,AAAA")
    ));
    assert!(!is_allowed_download_url(
      origin,
      &url("http://127.0.0.1:3189/other.png")
    ));
    assert!(!is_allowed_download_url(
      origin,
      &url("blob:http://127.0.0.1:3189/6f0c8a3e")
    ));
    assert!(!is_allowed_download_url(
      origin,
      &url("file:///C:/Windows/win.ini")
    ));
  }

  #[test]
  fn filename_sanitizes_paths_and_reserved_names() {
    assert_eq!(sanitize_filename("..\\..\\evil.png"), "evil.png");
    assert_eq!(sanitize_filename("a/b/c.svg"), "c.svg");
    assert_eq!(sanitize_filename("bad:name?.png"), "bad_name_.png");
    assert_eq!(sanitize_filename("CON.txt"), "_CON.txt");
    assert_eq!(sanitize_filename("   ...  "), "download");
    let long = format!("{}.png", "x".repeat(300));
    let shortened = sanitize_filename(&long);
    assert!(shortened.chars().count() <= MAX_FILENAME_CHARS);
    assert!(shortened.ends_with(".png"));
  }

  #[test]
  fn duplicate_names_get_numeric_suffix() {
    let dir = std::env::temp_dir().join(format!(
      "mmo-chip-download-test-{}",
      std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("die.png"), b"one").unwrap();
    let second = unique_destination(&dir, "die.png");
    assert_eq!(second, dir.join("die (1).png"));
    std::fs::write(&second, b"two").unwrap();
    let third = unique_destination(&dir, "die.png");
    assert_eq!(third, dir.join("die (2).png"));
    let _ = std::fs::remove_dir_all(&dir);
  }
}
