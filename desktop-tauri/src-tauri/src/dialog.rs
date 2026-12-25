//! Native dialogs (rfd, blocking native MessageBox on Windows) used before
//! the event loop starts and from tray / connect-retry paths.

use std::path::Path;

use rfd::{MessageButtons, MessageDialog, MessageDialogResult, MessageLevel};

/// Fatal launch error, matching the Electron shell's showError shape:
/// title, detail, then the log path.
pub fn show_error(title: &str, detail: &str, log_file: Option<&Path>) {
  let log_line = log_file
    .map(|path| path.display().to_string())
    .unwrap_or_else(|| "(log unavailable)".to_string());
  let _ = MessageDialog::new()
    .set_level(MessageLevel::Error)
    .set_title("mmo-chip")
    .set_description(format!("{title}\n\n{detail}\n\nLog: {log_line}"))
    .set_buttons(MessageButtons::Ok)
    .show();
}

/// `--connect` preflight failed: offer Retry or Close instead of leaving a
/// blank window on an unreachable server. Mirrors Electron's did-fail-load
/// dialog buttons.
pub fn connect_failed(url: &str) -> bool {
  let retry = "Повторить";
  let close = "Закрыть окно";
  let result = MessageDialog::new()
    .set_level(MessageLevel::Warning)
    .set_title("mmo-chip")
    .set_description(format!(
      "Не удалось подключиться к серверу\n\n{url}\n\nПроверьте, что сервер запущен (--serve) и доступен по сети."
    ))
    .set_buttons(MessageButtons::OkCancelCustom(retry.to_string(), close.to_string()))
    .show();
  match result {
    MessageDialogResult::Custom(label) => label == retry,
    MessageDialogResult::Ok => true,
    _ => false,
  }
}
