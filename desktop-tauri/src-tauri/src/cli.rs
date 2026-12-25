//! Launch argument parsing and mode resolution.
//!
//! Mirrors `desktop/main.cjs`:
//!   --serve / MMOCHECK_ROLE=server  >  --dev-vite  >  --local  >  --connect  >
//!   persisted remote connection.json  >  local.
//! Windows shells often forward single-dash flags, so flags are canonicalized
//! to `--flag` before matching.

use url::Url;

pub const DEFAULT_SERVER_PORT: u16 = 3101;
pub const VITE_URL: &str = "http://localhost:5173";

/// Windows shells often pass single-dash flags (`-connect`); canonicalize to
/// `--flag` before matching. Values (URLs, paths) never start with `-`, so
/// they pass through untouched.
pub fn canonicalize_argv(argv: &[String]) -> Vec<String> {
  argv
    .iter()
    .map(|a| {
      if a.starts_with('-') && a != "-" {
        format!("--{}", a.trim_start_matches('-'))
      } else {
        a.clone()
      }
    })
    .collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Args {
  pub dev_vite: bool,
  pub serve: bool,
  pub local: bool,
  /// `None` = flag absent; `Some("")` = flag present without a usable value.
  pub connect: Option<String>,
}

pub fn parse_args(argv: &[String]) -> Args {
  let argv = canonicalize_argv(argv);
  let mut connect = None;
  for (index, arg) in argv.iter().enumerate() {
    if arg == "--connect" {
      let value = argv
        .get(index + 1)
        .filter(|next| !next.starts_with("--"))
        .cloned()
        .unwrap_or_default();
      connect = Some(value);
      break;
    }
    if let Some(value) = arg.strip_prefix("--connect=") {
      connect = Some(value.to_string());
      break;
    }
  }
  Args {
    dev_vite: argv.iter().any(|a| a == "--dev-vite"),
    serve: argv.iter().any(|a| a == "--serve"),
    local: argv.iter().any(|a| a == "--local"),
    connect,
  }
}

/// `--user-data-dir=<path>` from the original argv (values unaffected by
/// canonicalization).
pub fn user_data_dir_arg(argv: &[String]) -> Option<String> {
  argv
    .iter()
    .find_map(|a| a.strip_prefix("--user-data-dir=").map(|v| v.to_string()))
}

pub fn portable_flag(argv: &[String], env_portable: Option<&str>) -> bool {
  let argv = canonicalize_argv(argv);
  argv.iter().any(|a| a == "--portable")
    || matches!(env_portable, Some(v) if v == "1" || v.eq_ignore_ascii_case("true"))
}

fn has_scheme(value: &str) -> bool {
  let Some(pos) = value.find("://") else {
    return false;
  };
  if pos == 0 {
    return false;
  }
  let mut chars = value[..pos].chars();
  let Some(first) = chars.next() else {
    return false;
  };
  if !first.is_ascii_alphabetic() {
    return false;
  }
  chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
}

/// Accept what humans actually type: "10.0.0.5:3101", "host:3101", full
/// "http(s)://..." URLs. Scheme-less input gets http://; an http URL without
/// an explicit port gets the default one. Returns normalized href or None.
pub fn normalize_server_url(raw: &str) -> Option<String> {
  let value = raw.trim();
  let candidate = if has_scheme(value) {
    value.to_string()
  } else {
    format!("http://{value}")
  };
  let mut url = Url::parse(&candidate).ok()?;
  if url.scheme() != "http" && url.scheme() != "https" {
    return None;
  }
  if url.host_str().map(|h| h.is_empty()).unwrap_or(true) {
    return None;
  }
  if url.scheme() == "http" && url.port().is_none() {
    url.set_port(Some(DEFAULT_SERVER_PORT)).ok()?;
  }
  Some(url.to_string())
}

/// Port from MMOCHECK_PORT ?? PORT ?? 3101. Rejects unparseable values so a
/// typo never silently lands the backend on a different port.
pub fn preferred_port() -> Result<u16, String> {
  let raw = std::env::var("MMOCHECK_PORT")
    .ok()
    .filter(|v| !v.trim().is_empty())
    .or_else(|| std::env::var("PORT").ok().filter(|v| !v.trim().is_empty()));
  match raw {
    None => Ok(DEFAULT_SERVER_PORT),
    Some(value) => value
      .trim()
      .parse::<u16>()
      .map_err(|_| format!("invalid port value: {value}")),
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn args(items: &[&str]) -> Vec<String> {
    let mut all = vec!["mmo-chip.exe".to_string()];
    all.extend(items.iter().map(|s| s.to_string()));
    all
  }

  #[test]
  fn canonicalizes_single_dash_flags_only() {
    let parsed = parse_args(&args(&["-serve", "-connect", "10.0.0.5:3101"]));
    assert!(parsed.serve);
    assert_eq!(parsed.connect.as_deref(), Some("10.0.0.5:3101"));
    let parsed = parse_args(&args(&["--connect=-local", "--local"]));
    assert!(parsed.local);
    assert_eq!(parsed.connect.as_deref(), Some("-local"));
  }

  #[test]
  fn connect_arg_without_value_is_empty() {
    assert_eq!(parse_args(&args(&["--connect"])).connect.as_deref(), Some(""));
    assert_eq!(
      parse_args(&args(&["--connect", "--serve"])).connect.as_deref(),
      Some("")
    );
    assert_eq!(parse_args(&args(&[])).connect, None);
  }

  #[test]
  fn normalizes_server_urls() {
    assert_eq!(
      normalize_server_url("10.0.0.5"),
      Some("http://10.0.0.5:3101/".to_string())
    );
    assert_eq!(
      normalize_server_url("host:3200"),
      Some("http://host:3200/".to_string())
    );
    assert_eq!(
      normalize_server_url("https://chip.example.com/app"),
      Some("https://chip.example.com/app".to_string())
    );
    assert_eq!(
      normalize_server_url("  http://127.0.0.1:4000/x  "),
      Some("http://127.0.0.1:4000/x".to_string())
    );
    assert_eq!(normalize_server_url("ftp://host"), None);
    assert_eq!(normalize_server_url(""), None);
    assert_eq!(normalize_server_url("   "), None);
  }

  #[test]
  fn user_data_dir_argument() {
    assert_eq!(
      user_data_dir_arg(&args(&["--user-data-dir=F:\\data\\profile"])),
      Some("F:\\data\\profile".to_string())
    );
    assert_eq!(user_data_dir_arg(&args(&[])), None);
  }
}
