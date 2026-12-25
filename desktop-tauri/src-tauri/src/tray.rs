//! Serve-mode tray icon: the window is optional, the server keeps running.
//!
//! Mirrors `desktop/main.cjs` `createTray()`: a 16x16 green dot, tooltip with
//! the backend port, and a context menu listing the backend + LAN URLs,
//! "copy link", "open window" and "quit". Left-clicking the icon opens the
//! window instead of the menu.

use arboard::Clipboard;
use tauri::image::Image;
use tauri::menu::{IsMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};

use crate::logging::log;
use crate::state::AppState;
use crate::window;

pub const TRAY_ID: &str = "mmo-chip-tray";

const ID_STATUS: &str = "status";
const ID_BACKEND: &str = "backend";
const ID_COPY: &str = "copy";
const ID_OPEN: &str = "open";
const ID_QUIT: &str = "quit";
const LAN_ID_PREFIX: &str = "lan-";

/// 16x16 RGBA green dot, same silhouette as Electron's embedded PNG.
fn green_dot() -> Image<'static> {
  const SIZE: u32 = 16;
  const CENTER: f64 = 7.5;
  const RADIUS: f64 = 6.0;
  let mut rgba = vec![0u8; (SIZE * SIZE * 4) as usize];
  for y in 0..SIZE {
    for x in 0..SIZE {
      let dx = x as f64 - CENTER;
      let dy = y as f64 - CENTER;
      if dx * dx + dy * dy <= RADIUS * RADIUS {
        let offset = ((y * SIZE + x) * 4) as usize;
        rgba[offset..offset + 4].copy_from_slice(&[52, 199, 89, 255]);
      }
    }
  }
  Image::new_owned(rgba, SIZE, SIZE)
}

fn copy_link(state: &AppState) {
  let link = state
    .lan_urls
    .first()
    .cloned()
    .unwrap_or_else(|| state.target_url.clone());
  match Clipboard::new().and_then(|mut clipboard| clipboard.set_text(link.clone())) {
    Ok(()) => log(&format!("tray: copied {link}")),
    Err(error) => log(&format!("tray: clipboard copy failed: {error}")),
  }
}

fn on_menu_event(app: &AppHandle, event: MenuEvent) {
  let id = event.id().0.as_str();
  let Some(state) = app.try_state::<AppState>() else {
    return;
  };
  match id {
    ID_COPY => copy_link(&state),
    ID_OPEN => {
      window::show_or_create_main(app);
    }
    ID_QUIT => {
      log("tray: quit requested");
      app.exit(0);
    }
    _ => {}
  }
}

fn on_tray_event(tray: &tauri::tray::TrayIcon<Wry>, event: TrayIconEvent) {
  if let TrayIconEvent::Click {
    button: MouseButton::Left,
    button_state: MouseButtonState::Up,
    ..
  } = event
  {
    let app = tray.app_handle();
    window::show_or_create_main(app);
  }
}

/// Build the tray icon and keep it alive in `AppState.tray` (dropping the
/// handle removes the icon). Only called in serve mode.
pub fn create_tray(app: &AppHandle) -> Result<(), String> {
  let state = app.state::<AppState>();
  let tooltip = format!("mmo-chip — сервер на :{}", state.backend_port);

  let mut items: Vec<Box<dyn IsMenuItem<Wry>>> = Vec::new();
  let push_item = |items: &mut Vec<Box<dyn IsMenuItem<Wry>>>, id: &str, text: String, enabled: bool| -> Result<(), String> {
    let item = MenuItem::with_id(app, id, text, enabled, None::<&str>)
      .map_err(|error| format!("tray menu item {id}: {error}"))?;
    items.push(Box::new(item));
    Ok(())
  };

  push_item(&mut items, ID_STATUS, "mmo-chip: сервер запущен".to_string(), false)?;
  push_item(&mut items, ID_BACKEND, state.target_url.clone(), false)?;
  for (index, url) in state.lan_urls.iter().enumerate() {
    push_item(&mut items, &format!("{LAN_ID_PREFIX}{index}"), url.clone(), false)?;
  }
  let separator = PredefinedMenuItem::separator(app)
    .map_err(|error| format!("tray menu separator: {error}"))?;
  items.push(Box::new(separator));
  push_item(&mut items, ID_COPY, "Копировать ссылку".to_string(), true)?;
  push_item(&mut items, ID_OPEN, "Открыть окно".to_string(), true)?;
  let separator = PredefinedMenuItem::separator(app)
    .map_err(|error| format!("tray menu separator: {error}"))?;
  items.push(Box::new(separator));
  push_item(&mut items, ID_QUIT, "Выход".to_string(), true)?;

  let refs: Vec<&dyn IsMenuItem<Wry>> = items.iter().map(|item| item.as_ref()).collect();
  let menu = Menu::with_items(app, &refs).map_err(|error| format!("tray menu: {error}"))?;

  let tray = TrayIconBuilder::with_id(TRAY_ID)
    .icon(green_dot())
    .tooltip(tooltip)
    .menu(&menu)
    .show_menu_on_left_click(false)
    .on_menu_event(|app, event| on_menu_event(app, event))
    .on_tray_icon_event(|tray, event| on_tray_event(tray, event))
    .build(app)
    .map_err(|error| format!("tray icon: {error}"))?;

  *state
    .tray
    .lock()
    .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(tray);
  Ok(())
}

/// Drop the tray icon handle. Called from `RunEvent::Exit`.
pub fn destroy_tray(app: &AppHandle) {
  if let Some(state) = app.try_state::<AppState>() {
    if let Ok(mut guard) = state.tray.lock() {
      let _ = guard.take();
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn dot_is_16_square_rgba() {
    let image = green_dot();
    assert_eq!(image.width(), 16);
    assert_eq!(image.height(), 16);
    assert_eq!(image.rgba().len(), 16 * 16 * 4);
  }
}
