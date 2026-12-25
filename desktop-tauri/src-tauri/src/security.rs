//! Origin, navigation and external-link policy for the shell window.
//!
//! The window may only render the origin it was launched against. Anything
//! else that tries to navigate is denied in-window and, if it is a plain
//! http(s) link, handed to the system browser. New windows are never created
//! inside the app.

use std::process::Command;

use url::Url;

use crate::logging::log;

/// Serialized scheme://host[:port] for `url`.
pub fn origin_of(url: &Url) -> String {
  url.origin().ascii_serialization()
}

pub fn is_http(url: &Url) -> bool {
  matches!(url.scheme(), "http" | "https")
}

/// Decide whether `url` may replace the main page. Same-origin http(s) and
/// about:blank are allowed; other http(s) URLs open externally; every other
/// scheme is blocked.
pub fn origin_matches(allowed_origin: &str, url: &Url) -> bool {
  is_http(url) && url.origin().ascii_serialization() == allowed_origin
}

pub fn allow_navigation(allowed_origin: &str, url: &Url) -> bool {
  if url.as_str() == "about:blank" {
    return true;
  }
  if !is_http(url) {
    return false;
  }
  if origin_matches(allowed_origin, url) {
    return true;
  }
  open_external(url.as_str());
  false
}

/// Open an http(s) URL in the user's default browser. The URL is passed as a
/// single argv entry (never through a shell); non-http(s) schemes are refused.
pub fn open_external(raw: &str) {
  let Ok(url) = Url::parse(raw) else {
    log(&format!("external link refused (unparseable): {raw}"));
    return;
  };
  if !is_http(&url) {
    log(&format!("external link refused (scheme): {raw}"));
    return;
  }
  let target = url.as_str();

  #[cfg(target_os = "windows")]
  let spawned = {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    Command::new("rundll32.exe")
      .arg("url.dll,FileProtocolHandler")
      .arg(target)
      .creation_flags(CREATE_NO_WINDOW)
      .spawn()
  };
  #[cfg(target_os = "macos")]
  let spawned = Command::new("open").arg(target).spawn();
  #[cfg(all(unix, not(target_os = "macos")))]
  let spawned = Command::new("xdg-open").arg(target).spawn();

  if let Err(error) = spawned {
    log(&format!("external link failed to open ({error}): {target}"));
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn same_origin_only() {
    let allowed = "http://127.0.0.1:3101";
    assert!(origin_matches(
      allowed,
      &Url::parse("http://127.0.0.1:3101/die/abc").unwrap()
    ));
    assert!(!origin_matches(
      allowed,
      &Url::parse("http://127.0.0.1:3102/").unwrap()
    ));
    assert!(!origin_matches(
      allowed,
      &Url::parse("https://127.0.0.1:3101/").unwrap()
    ));
    assert!(!origin_matches(
      allowed,
      &Url::parse("file:///C:/Windows/win.ini").unwrap()
    ));
    assert!(!origin_matches(
      allowed,
      &Url::parse("javascript:alert(1)").unwrap()
    ));
  }

  #[test]
  fn origin_serialization() {
    let url = Url::parse("https://chip.example.com:8443/x").unwrap();
    assert_eq!(origin_of(&url), "https://chip.example.com:8443");
  }
}
