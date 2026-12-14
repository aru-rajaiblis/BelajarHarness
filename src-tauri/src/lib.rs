use std::net::TcpStream;
use std::path::PathBuf;
use std::process::{Child, Command};
use std::sync::Mutex;
use tauri::{Manager, RunEvent};

struct SidecarState(Mutex<Option<Child>>);

fn resolve_sidecar_script() -> PathBuf {
    if let Ok(explicit) = std::env::var("LEARN_HARNESS_SIDECAR") {
        return PathBuf::from(explicit);
    }
    // In dev or running from repo root, src/sidecar/server.ts sits next to src-tauri/.
    let cwd_candidate = PathBuf::from("src/sidecar/server.ts");
    if cwd_candidate.exists() {
        return cwd_candidate;
    }
    let parent_candidate = PathBuf::from("../src/sidecar/server.ts");
    if parent_candidate.exists() {
        return parent_candidate;
    }
    PathBuf::from("/mnt/workspace/BelajarHarness/src/sidecar/server.ts")
}

fn spawn_sidecar_if_needed() -> Option<Child> {
    // Skip spawning if a dev sidecar is already listening on 47821.
    if TcpStream::connect("127.0.0.1:47821").is_ok() {
        return None;
    }

    let script = resolve_sidecar_script();
    match Command::new("node").arg(&script).spawn() {
        Ok(child) => Some(child),
        Err(err) => {
            eprintln!(
                "[belajar-harness] gagal menjalankan Node sidecar ({}): {}",
                script.display(),
                err
            );
            None
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(SidecarState(Mutex::new(None)))
        .setup(|app| {
            let child = spawn_sidecar_if_needed();
            if let Some(state) = app.try_state::<SidecarState>() {
                if let Ok(mut guard) = state.0.lock() {
                    *guard = child;
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building BelajarHarness");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<SidecarState>() {
                if let Ok(mut guard) = state.0.lock() {
                    if let Some(mut child) = guard.take() {
                        let _ = child.kill();
                    }
                }
            }
        }
    });
}
