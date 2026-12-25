#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(debug_assertions)]
    if let Ok(path) = std::env::var("MMOCHECK_BOOT_TRACE") {
        let _ = std::fs::write(&path, "main entered\n");
    }
    mmo_chip_desktop_lib::run();
}
