//! Tauri commands for photo mode. The interface decides how many run at once.
use crate::{ffprobe, photo::*, AppState};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{
    io::Cursor,
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::Ordering,
};
use tauri::{AppHandle, Manager, State};

/// The ffmpeg sidecar sits next to the app's own executable.
fn ffmpeg_path() -> PathBuf {
    let dir = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)).unwrap_or_default();
    dir.join(if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" })
}

fn decode_avif(path: &Path) -> Result<Vec<u8>, String> {
    let mut command = Command::new(ffmpeg_path());
    command.args(["-hide_banner", "-loglevel", "error", "-nostdin", "-i"]).arg(path);
    command.args(["-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-"]);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000); // no console window
    let out = command.output().map_err(|e| format!("Could not run ffmpeg: {e}"))?;
    if out.status.success() {
        Ok(out.stdout)
    } else {
        Err(format!("Unreadable AVIF: {}", String::from_utf8_lossy(&out.stderr).trim()))
    }
}

/// Image work is CPU bound: keep it off the threads that serve the interface.
async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(work)).unwrap_or_else(|_| Err("This image could not be processed".into()))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
pub struct SortedPaths {
    videos: Vec<String>,
    photos: Vec<String>,
}

fn walk(path: &Path, depth: u32, out: &mut SortedPaths) {
    if path.is_dir() {
        let Ok(entries) = std::fs::read_dir(path) else { return };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else { continue };
            let name = entry.file_name().to_string_lossy().to_lowercase();
            // Symlinks are skipped so a loop cannot trap the scan.
            if kind.is_symlink() || (kind.is_dir() && (depth >= 24 || OWN_FOLDERS.contains(&name.as_str()))) {
                continue;
            }
            walk(&entry.path(), depth + 1, out);
        }
    } else if is_photo(path) {
        out.photos.push(path.to_string_lossy().into_owned());
    } else if ffprobe::is_video(path) {
        out.videos.push(path.to_string_lossy().into_owned());
    }
}

/// Expands folders and separates videos from photos.
#[tauri::command]
pub async fn sort_paths(paths: Vec<String>) -> Result<SortedPaths, String> {
    blocking(move || {
        let mut out = SortedPaths { videos: Vec::new(), photos: Vec::new() };
        for path in &paths {
            walk(Path::new(path), 0, &mut out);
        }
        out.photos.sort();
        out.videos.sort();
        Ok(out)
    })
    .await
}

#[tauri::command]
pub async fn scan_photos(paths: Vec<String>) -> Result<Vec<PhotoInfo>, String> {
    blocking(move || Ok(paths.iter().map(|p| scan(Path::new(p), &decode_avif)).collect())).await
}

fn jpeg_url(data: &[u8]) -> String {
    format!("data:image/jpeg;base64,{}", STANDARD.encode(data))
}

#[tauri::command]
pub async fn photo_thumbnail(path: String) -> Result<String, String> {
    blocking(move || thumbnail(Path::new(&path), 224, &decode_avif).map(|d| jpeg_url(&d))).await
}

#[tauri::command]
pub fn plan_photos(infos: Vec<PhotoInfo>, settings: PhotoSettings) -> Vec<PhotoPlan> {
    infos.iter().map(|i| plan(i, &settings)).collect()
}

struct Active<'a>(&'a AppState);

impl Drop for Active<'_> {
    fn drop(&mut self) {
        self.0.photos_active.fetch_sub(1, Ordering::SeqCst);
    }
}

#[tauri::command]
pub async fn process_photo(app: AppHandle, state: State<'_, AppState>, path: String, settings: PhotoSettings) -> Result<PhotoResult, String> {
    state.photos_active.fetch_add(1, Ordering::SeqCst);
    let _active = Active(app.state::<AppState>().inner());
    blocking(move || {
        process(Path::new(&path), &settings, &decode_avif, &|p| {
            trash::delete(p).map_err(|e| format!("Original kept: it could not be moved to the Recycle Bin ({e})."))
        })
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoPreview {
    original: String,
    compressed: String,
    width: u32,
    height: u32,
    bytes: u64,
    source_bytes: u64,
    format: String,
}

#[tauri::command]
pub async fn preview_photo(path: String, settings: PhotoSettings) -> Result<PhotoPreview, String> {
    blocking(move || {
        let source_bytes = std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
        let encoded = encode(Path::new(&path), &settings, &decode_avif)?;
        // The reference is shown losslessly so only the real compression differs.
        let mut reference = image::DynamicImage::ImageRgba8(encoded.reference);
        if (reference.width(), reference.height()) != (encoded.width, encoded.height) {
            reference = reference.resize_exact(encoded.width, encoded.height, image::imageops::FilterType::Triangle);
        }
        let mut png = Vec::new();
        reference
            .write_with_encoder(image::codecs::png::PngEncoder::new_with_quality(
                Cursor::new(&mut png), image::codecs::png::CompressionType::Fast, image::codecs::png::FilterType::Adaptive,
            ))
            .map_err(|e| e.to_string())?;
        Ok(PhotoPreview {
            original: format!("data:image/png;base64,{}", STANDARD.encode(png)),
            compressed: format!("data:image/{};base64,{}", encoded.format, STANDARD.encode(&encoded.data)),
            width: encoded.width,
            height: encoded.height,
            bytes: encoded.data.len() as u64,
            source_bytes,
            format: encoded.format.into(),
        })
    })
    .await
}
