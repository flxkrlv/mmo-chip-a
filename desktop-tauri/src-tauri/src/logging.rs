//! File + console logging for the desktop shell.
//!
//! Matches the Electron shell's log file contract: `<userData>/logs/mmo-chip.log`,
//! one ISO-8601 UTC line per entry, rotated to `.old` once the live file passes
//! 2 MB. Double-click launches have no console, so the file is the only trace.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_LOG_BYTES: u64 = 2_000_000;

struct LogState {
  file: Option<PathBuf>,
}

pub struct Logger {
  state: Mutex<LogState>,
}

static LOGGER: OnceLock<Logger> = OnceLock::new();

pub fn logger() -> &'static Logger {
  LOGGER.get_or_init(|| Logger {
    state: Mutex::new(LogState { file: None }),
  })
}

pub fn log(message: &str) {
  logger().log(message);
}

impl Logger {
  /// Pin the log file inside `dir`. Returns the chosen path, or `None` when
  /// the directory cannot be created/written (the shell then logs to stderr
  /// only and continues).
  pub fn init_file(&self, dir: &Path) -> Option<PathBuf> {
    if fs::create_dir_all(dir).is_err() {
      return None;
    }
    let path = dir.join("mmo-chip.log");
    match OpenOptions::new().create(true).append(true).open(&path) {
      Ok(_) => {
        if let Ok(mut state) = self.state.lock() {
          state.file = Some(path.clone());
        }
        Some(path)
      }
      Err(_) => None,
    }
  }

  pub fn log(&self, message: &str) {
    let line = format!("[{}] {}", iso8601_utc_now(), message);
    if let Ok(state) = self.state.lock() {
      if let Some(path) = state.file.as_ref() {
        append_line(path, &line);
      }
    }
    // Harmless no-op in the GUI subsystem; useful when launched from a console.
    eprintln!("{line}");
  }
}

fn append_line(path: &Path, line: &str) {
  let too_large = fs::metadata(path).map(|m| m.len() > MAX_LOG_BYTES).unwrap_or(false);
  if too_large {
    let old = PathBuf::from(format!("{}.old", path.display()));
    let _ = fs::remove_file(&old);
    let _ = fs::rename(path, &old);
  }
  if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
    let _ = file.write_all(line.as_bytes());
    let _ = file.write_all(b"\n");
  }
}

pub fn iso8601_utc_now() -> String {
  let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
  let secs = now.as_secs() as i64;
  let millis = now.subsec_millis();
  let days = secs.div_euclid(86_400);
  let rem = secs.rem_euclid(86_400);
  let (year, month, day) = civil_from_days(days);
  let hour = rem / 3_600;
  let minute = (rem % 3_600) / 60;
  let second = rem % 60;
  format!(
    "{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z"
  )
}

/// Howard Hinnant's civil-from-days algorithm (days since 1970-01-01).
fn civil_from_days(days: i64) -> (i64, u32, u32) {
  let z = days + 719_468;
  let era = (if z >= 0 { z } else { z - 146_096 }) / 146_097;
  let doe = (z - era * 146_097) as i64; // [0, 146096]
  let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
  let y = yoe + era * 400;
  let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
  let mp = (5 * doy + 2) / 153;
  let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
  let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
  (if m <= 2 { y + 1 } else { y }, m, d)
}

#[cfg(test)]
mod tests {
  use super::civil_from_days;

  #[test]
  fn epoch_and_known_dates() {
    assert_eq!(civil_from_days(0), (1970, 1, 1));
    assert_eq!(civil_from_days(19_723), (2024, 1, 1));
    assert_eq!(civil_from_days(20_812), (2026, 12, 25));
    assert_eq!(civil_from_days(11_016), (2000, 2, 29));
  }
}
