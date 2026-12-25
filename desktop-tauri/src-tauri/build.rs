use std::env;
use std::fs;
use std::path::{Path, PathBuf};

fn main() {
    let attributes = tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "desktop_info",
            "desktop_window",
            "desktop_drag",
            "desktop_sidecar_status",
            "desktop_sidecar_install",
        ]),
    );
    tauri_build::try_build(attributes).expect("failed to run tauri-build");
    copy_webview2_loader_for_gnu();
}

/// GNU-built binaries import `WebView2Loader.dll` dynamically. `webview2-com-sys`
/// (declared as a GNU build-dependency in Cargo.toml, so it is built before this
/// script runs) emits the DLL under `<target>/<profile>/build/webview2-com-sys-*/out/x64`.
/// tauri-build attempts the copy too, but it can run before that output exists on a
/// clean build; doing it here makes the copy deterministic.
fn copy_webview2_loader_for_gnu() {
    let target_env = env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let target_arch = env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
    if target_os != "windows" || target_env != "gnu" || target_arch != "x86_64" {
        return;
    }

    let out_dir = PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR not set"));
    let target_dir = out_dir
        .ancestors()
        .find(|path| path.file_name().map(|name| name == "build").unwrap_or(false))
        .and_then(Path::parent)
        .expect("could not resolve target dir from OUT_DIR")
        .to_path_buf();
    let build_dir = target_dir.join("build");

    let mut loader: Option<PathBuf> = None;
    if let Ok(entries) = fs::read_dir(&build_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if !name.starts_with("webview2-com-sys-") {
                continue;
            }
            // Stable layout: build/webview2-com-sys-<hash>/out/x64/WebView2Loader.dll
            // (older nightlies used build/webview2-com-sys/<hash>/out/x64).
            let candidate = entry.path().join("out").join("x64").join("WebView2Loader.dll");
            println!("cargo:rerun-if-changed={}", candidate.display());
            if candidate.is_file() {
                loader = Some(candidate);
                break;
            }
        }
    }

    let source = loader.expect(
        "WebView2Loader.dll was not produced by webview2-com-sys; check the build-dependency",
    );
    let destination = target_dir.join("WebView2Loader.dll");
    if let Err(error) = fs::copy(&source, &destination) {
        panic!(
            "failed to copy WebView2Loader.dll to {}: {error}",
            destination.display()
        );
    }
}
