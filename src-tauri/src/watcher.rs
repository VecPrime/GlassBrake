//! Watch folder: reports new videos once they have finished being written.
use crate::{ffprobe, AppState};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::mpsc,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};

/// Size must stay unchanged for this long before a file counts as complete.
const STABLE_FOR: Duration = Duration::from_secs(5);

/// Dropping the returned watcher closes the channel, which ends the worker thread.
pub fn start(app: AppHandle, folder: &str) -> Result<RecommendedWatcher, String> {
    let (tx, rx) = mpsc::channel::<PathBuf>();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        if let Ok(event) = event {
            if matches!(event.kind, EventKind::Create(_) | EventKind::Modify(_)) {
                for path in event.paths {
                    let _ = tx.send(path);
                }
            }
        }
    })
    .map_err(|e| e.to_string())?;
    watcher
        .watch(Path::new(folder), RecursiveMode::NonRecursive)
        .map_err(|e| format!("Cannot watch {folder}: {e}"))?;

    std::thread::spawn(move || {
        let mut pending: HashMap<PathBuf, (u64, Instant)> = HashMap::new();
        let mut reported: HashMap<PathBuf, u64> = HashMap::new();
        loop {
            match rx.recv_timeout(Duration::from_secs(1)) {
                Ok(path) => {
                    let ours = app.state::<AppState>().queue.produced.lock().unwrap().contains(&path);
                    if !ours && ffprobe::is_video(&path) && !is_app_output(&path) {
                        pending.entry(path).or_insert((u64::MAX, Instant::now()));
                    }
                    continue;
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
            let mut ready = Vec::new();
            pending.retain(|path, (size, since)| {
                let Ok(meta) = std::fs::metadata(path) else { return false };
                if meta.len() != *size {
                    (*size, *since) = (meta.len(), Instant::now());
                    true
                } else if *size > 0 && since.elapsed() >= STABLE_FOR && writer_finished(path) {
                    ready.push((path.clone(), *size));
                    false
                } else {
                    true
                }
            });
            for (path, size) in ready {
                if reported.insert(path.clone(), size) == Some(size) {
                    continue;
                }
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    if let Ok(info) = ffprobe::probe_one(&app, &state.probes, &path.to_string_lossy()).await {
                        let _ = app.emit("watch:file", info);
                    }
                });
            }
        }
    });
    Ok(watcher)
}

fn is_app_output(path: &Path) -> bool {
    let stem = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let stem = stem.split(" (").next().unwrap_or("");
    stem.ends_with("_glassbrake") || stem.ends_with("_merged")
}

/// On Windows a file still being written cannot be opened with no sharing.
fn writer_finished(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        std::fs::OpenOptions::new().read(true).share_mode(0).open(path).is_ok()
    }
    #[cfg(not(windows))]
    {
        std::fs::File::open(path).is_ok()
    }
}
