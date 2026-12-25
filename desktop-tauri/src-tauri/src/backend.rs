//! Node backend supervision: port selection, spawn, instance proof, probes.
//!
//! The shell never assumes "something answered on the port" is its backend.
//! It generates a random per-launch token, passes it as
//! `CHIPTOOL_DESKTOP_INSTANCE`, and only attaches once `/api/health/` returns
//! 200 with the matching `X-ChipTool-Instance` header while the spawned child
//! is still alive.

use std::env;
use std::io::{Read, Write};
use std::net::{IpAddr, SocketAddr, TcpListener, TcpStream, ToSocketAddrs};
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

use url::{Host, Url};

use crate::logging::log;
use crate::paths::{lvs_binary, ngspice_binary, node_binary, Resources};
use crate::process::ManagedChild;

pub const HEALTH_PATH: &str = "/api/health/";
pub const BACKEND_READY_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug)]
pub struct HttpResponse {
  pub status: u16,
  pub headers: Vec<(String, String)>,
}

pub fn generate_instance_token() -> Result<String, String> {
  let mut bytes = [0u8; 16];
  getrandom::fill(&mut bytes).map_err(|error| format!("getrandom failed: {error}"))?;
  let mut out = String::with_capacity(32);
  for byte in bytes {
    out.push_str(&format!("{byte:02x}"));
  }
  Ok(out)
}

/// Check whether the preferred port is free, and pick a loopback ephemeral
/// port in local mode when it is occupied. Serve mode reports the conflict.
pub fn choose_port(preferred: u16, serve: bool) -> Result<u16, String> {
  if preferred > 0 {
    let probe_addr: SocketAddr = if serve {
      SocketAddr::from(([0, 0, 0, 0], preferred))
    } else {
      SocketAddr::from(([127, 0, 0, 1], preferred))
    };
    match TcpListener::bind(probe_addr) {
      Ok(listener) => {
        drop(listener);
        return Ok(preferred);
      }
      Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => {
        if serve {
          return Err(format!(
            "port {preferred} is already in use — stop the other server or set MMOCHECK_PORT"
          ));
        }
        log(&format!(
          "local backend: preferred port {preferred} is occupied, picking a free loopback port"
        ));
      }
      Err(error) => return Err(format!("cannot check port {preferred}: {error}")),
    }
  }
  let bind_addr: SocketAddr = if serve {
    SocketAddr::from(([0, 0, 0, 0], 0))
  } else {
    SocketAddr::from(([127, 0, 0, 1], 0))
  };
  let listener = TcpListener::bind(bind_addr)
    .map_err(|error| format!("cannot allocate an ephemeral port: {error}"))?;
  let port = listener
    .local_addr()
    .map_err(|error| format!("cannot read ephemeral port: {error}"))?
    .port();
  drop(listener);
  Ok(port)
}

/// Spawn `node --import tsx <appRoot>/backend/dist/index.js` with the same
/// environment contract as the Electron shell.
pub fn start_backend(
  resources: &Resources,
  user_data: &std::path::Path,
  port: u16,
  local_only: bool,
  instance_token: &str,
) -> Result<ManagedChild, String> {
  let entry = resources.backend_entry();
  if !entry.is_file() {
    return Err(format!(
      "backend bundle missing: {} — stage the desktop resources first",
      entry.display()
    ));
  }
  let node = node_binary(resources)
    .ok_or_else(|| {
      format!(
        "bundled Node runtime not found in {} and no system node on PATH",
        resources.runtime_dir.display()
      )
    })?;
  log(&format!("backend runtime: {}", node.display()));

  let mut command = Command::new(&node);
  command
    .arg("--import")
    .arg("tsx")
    .arg(&entry)
    .current_dir(&resources.app_root)
    .env("PORT", port.to_string())
    .env("CHIPTOOL_DATA_ROOT", user_data.join("data"))
    .env("CHIPTOOL_FRONTEND_DIST", resources.frontend_dist())
    .env("CHIPTOOL_APP_ROOT", &resources.app_root)
    .env("CHIPTOOL_DESKTOP_INSTANCE", instance_token)
    .env("NO_COLOR", "1");

  // Loopback only in local mode; serve mode keeps the backend on all
  // interfaces. An inherited CHIPTOOL_HOST must not leak into serve mode.
  if local_only {
    command.env("CHIPTOOL_HOST", "127.0.0.1");
  } else {
    command.env_remove("CHIPTOOL_HOST");
  }

  if let Some(ngspice) = ngspice_binary(resources) {
    command.env("NGSPICE_BIN", ngspice);
  }
  if let Some(lvs) = lvs_binary(resources) {
    command.env("LVS_CLI_PATH", lvs);
  }

  let old_path = env::var_os("PATH").unwrap_or_default();
  let mut paths = vec![resources.bin_dir.clone()];
  paths.extend(env::split_paths(&old_path));
  if let Ok(joined) = env::join_paths(paths) {
    command.env("PATH", joined);
  }

  ManagedChild::spawn("backend", command)
}

fn parse_http_head(raw: &[u8]) -> Result<HttpResponse, String> {
  let text = String::from_utf8_lossy(raw);
  let mut lines = text.split("\r\n");
  let status_line = lines.next().ok_or_else(|| "empty HTTP response".to_string())?;
  let mut status_parts = status_line.split_whitespace();
  let version = status_parts.next().unwrap_or("");
  if !version.starts_with("HTTP/") {
    return Err(format!("not an HTTP response: {status_line}"));
  }
  let status = status_parts
    .next()
    .and_then(|s| s.parse::<u16>().ok())
    .ok_or_else(|| format!("bad HTTP status line: {status_line}"))?;
  let mut headers = Vec::new();
  for line in lines {
    if line.is_empty() {
      break;
    }
    if let Some((name, value)) = line.split_once(':') {
      headers.push((name.trim().to_ascii_lowercase(), value.trim().to_string()));
    }
  }
  Ok(HttpResponse { status, headers })
}

/// Minimal HTTP/1.1 GET against a loopback port; returns status and headers
/// as soon as the header block finishes. Used for the backend instance proof
/// and the optional sidecar health probe.
pub fn http_get_loopback(port: u16, path: &str, timeout: Duration) -> Result<HttpResponse, String> {
  let addr = SocketAddr::from(([127, 0, 0, 1], port));
  let mut stream = TcpStream::connect_timeout(&addr, timeout)
    .map_err(|error| format!("connect 127.0.0.1:{port} failed: {error}"))?;
  let _ = stream.set_read_timeout(Some(timeout));
  let _ = stream.set_write_timeout(Some(timeout));
  let request = format!(
    "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept: */*\r\nConnection: close\r\n\r\n"
  );
  stream
    .write_all(request.as_bytes())
    .map_err(|error| format!("request write failed: {error}"))?;

  let mut raw = Vec::with_capacity(2048);
  let mut buf = [0u8; 2048];
  loop {
    if raw.len() > 65_536 {
      break;
    }
    match stream.read(&mut buf) {
      Ok(0) => break,
      Ok(n) => {
        raw.extend_from_slice(&buf[..n]);
        if raw.windows(4).any(|w| w == b"\r\n\r\n") {
          break;
        }
      }
      Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
      Err(error) => return Err(format!("response read failed: {error}")),
    }
  }
  if raw.is_empty() {
    return Err("empty response".to_string());
  }
  parse_http_head(&raw)
}

fn backend_is_ours(port: u16, instance_token: &str) -> bool {
  match http_get_loopback(port, HEALTH_PATH, Duration::from_millis(800)) {
    Ok(response) if response.status == 200 => response
      .headers
      .iter()
      .any(|(name, value)| name == "x-chiptool-instance" && value == instance_token),
    _ => false,
  }
}

/// Wait until the child answers health with our token. Fails fast when the
/// child exits (port race, data-root lock conflict, missing dependency).
pub fn wait_for_backend(port: u16, instance_token: &str, child: &ManagedChild) -> Result<(), String> {
  let started = Instant::now();
  loop {
    if backend_is_ours(port, instance_token) {
      return Ok(());
    }
    if child.has_exited() {
      return Err(format!(
        "backend exited before becoming ready on 127.0.0.1:{port} — see the shell log"
      ));
    }
    if started.elapsed() >= BACKEND_READY_TIMEOUT {
      return Err(format!(
        "backend did not become ready within {}s on 127.0.0.1:{port}",
        BACKEND_READY_TIMEOUT.as_secs()
      ));
    }
    thread::sleep(Duration::from_millis(250));
  }
}

pub fn url_socket_addrs(url: &Url) -> Vec<SocketAddr> {
  let Some(port) = url.port_or_known_default() else {
    return Vec::new();
  };
  match url.host() {
    Some(Host::Ipv4(ip)) => vec![SocketAddr::new(IpAddr::V4(ip), port)],
    Some(Host::Ipv6(ip)) => vec![SocketAddr::new(IpAddr::V6(ip), port)],
    Some(Host::Domain(domain)) => (domain, port)
      .to_socket_addrs()
      .map(|iter| iter.collect())
      .unwrap_or_default(),
    None => Vec::new(),
  }
}

pub fn connect_any(addrs: &[SocketAddr], timeout: Duration) -> bool {
  addrs
    .iter()
    .any(|addr| TcpStream::connect_timeout(addr, timeout).is_ok())
}

pub fn url_tcp_reachable(url: &Url, timeout: Duration) -> bool {
  let addrs = url_socket_addrs(url);
  !addrs.is_empty() && connect_any(&addrs, timeout)
}

/// LAN IPv4 addresses to advertise in serve mode (loopback excluded), in the
/// same shape as the Electron shell's networkInterfaces() walk.
pub fn discover_lan_urls(port: u16) -> Vec<String> {
  let mut urls = Vec::new();
  if let Ok(interfaces) = if_addrs::get_if_addrs() {
    for iface in interfaces {
      if iface.is_loopback() {
        continue;
      }
      if let IpAddr::V4(v4) = iface.ip() {
        urls.push(format!("http://{v4}:{port}"));
      }
    }
  }
  urls.sort();
  urls.dedup();
  urls
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn parses_status_and_headers_case_insensitively() {
    let raw = b"HTTP/1.1 200 OK\r\nX-ChipTool-Instance: abc123\r\nContent-Type: application/json\r\n\r\n{\"ok\":true}";
    let parsed = parse_http_head(raw).unwrap();
    assert_eq!(parsed.status, 200);
    assert!(parsed
      .headers
      .iter()
      .any(|(n, v)| n == "x-chiptool-instance" && v == "abc123"));
  }

  #[test]
  fn rejects_non_http_payload() {
    assert!(parse_http_head(b"SSH-2.0-OpenSSH\r\n").is_err());
  }

  #[test]
  fn token_is_32_hex_chars() {
    let token = generate_instance_token().unwrap();
    assert_eq!(token.len(), 32);
    assert!(token.chars().all(|c| c.is_ascii_hexdigit()));
    assert_ne!(token, generate_instance_token().unwrap());
  }
}
