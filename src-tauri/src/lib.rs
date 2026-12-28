pub mod encoders;
pub mod extras;
pub mod ffmpeg_runner;
pub mod ffprobe;
pub mod models;
pub mod photo;
mod photo_cmds;
pub mod plan;
pub mod queue;
pub mod shell_menu;
pub mod studio;
pub mod system;
mod updates;
pub mod watcher;

use models::*;
use std::sync::{Arc, Mutex};
use tauri_plugin_notification::NotificationExt;
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};

#[derive(Default)]
pub struct AppState {
    pub queue: queue::Queue,
    photos_active: std::sync::atomic::AtomicUsize,
    pub probes: Arc<ffprobe::ProbeCache>,
    caps: tokio::sync::Mutex<Option<HardwareCapabilities>>,
    watcher: Mutex<Option<notify::RecommendedWatcher>>,
    update: updates::ReadyUpdate,
    /// Paths sent by Explorer that the page has not collected yet.
    convert: Mutex<Vec<String>>,
    /// Black bars found per source file.
    crops: Mutex<std::collections::HashMap<String, Crop>>,
}

impl AppState {
    /// True while anything is being written, video or photo.
    pub fn busy(&self) -> bool {
        self.queue.busy() || self.photos_active.load(std::sync::atomic::Ordering::SeqCst) > 0
    }

    /// Fills in the crop when the preset asks for automatic cropping.
    pub async fn auto_crop(&self, app: &AppHandle, media: &MediaInfo, preset: &mut PresetConfig) {
        if !preset.auto_crop || preset.mode == Mode::Remux {
            return;
        }
        let known = self.crops.lock().unwrap().get(&media.path).cloned();
        preset.crop = match known {
            Some(crop) => crop,
            None => {
                let crop = ffmpeg_runner::detect_crop(app, media).await;
                self.crops.lock().unwrap().insert(media.path.clone(), crop.clone());
                crop
            }
        };
    }

    pub async fn capabilities(&self, app: &AppHandle) -> Result<HardwareCapabilities, String> {
        let mut slot = self.caps.lock().await;
        if slot.is_none() {
            *slot = Some(encoders::detect(app).await?);
        }
        Ok(slot.clone().unwrap_or_default())
    }
}

#[tauri::command]
async fn probe_files(app: AppHandle, state: State<'_, AppState>, paths: Vec<String>) -> Result<Vec<MediaInfo>, String> {
    let files = ffprobe::collect_videos(&paths);
    Ok(ffprobe::probe_many(&app, state.probes.clone(), files).await)
}

#[tauri::command]
async fn scan_folder(app: AppHandle, state: State<'_, AppState>, folder: String) -> Result<Vec<MediaInfo>, String> {
    let files = ffprobe::collect_videos(&[folder]);
    Ok(ffprobe::probe_many(&app, state.probes.clone(), files).await)
}

/// For each source, an H.264 version of it that already exists, if any.
#[tauri::command]
async fn find_converted(
    app: AppHandle,
    state: State<'_, AppState>,
    sources: Vec<extras::Source>,
    output_dir: Option<String>,
) -> Result<Vec<Option<String>>, String> {
    let mut found = Vec::new();
    for (source, candidates) in sources.iter().zip(extras::candidates(&sources, output_dir.as_deref())) {
        let mut hit = None;
        for path in candidates {
            let path = path.to_string_lossy().into_owned();
            let Ok(media) = ffprobe::probe_one(&app, &state.probes, &path).await else { continue };
            if media.video_codec == "h264" && (media.duration - source.duration).abs() <= (source.duration * 0.02).max(2.0) {
                hit = Some(path);
                break;
            }
        }
        found.push(hit);
    }
    Ok(found)
}

#[tauri::command]
fn free_space(dirs: Vec<String>) -> Vec<Option<extras::Volume>> {
    dirs.iter().map(|d| extras::volume(d)).collect()
}

#[tauri::command]
fn existing_files(paths: Vec<String>) -> Vec<bool> {
    paths.iter().map(|p| std::path::Path::new(p).is_file()).collect()
}

/// Puts waiting jobs in the order shown on screen.
#[tauri::command]
fn reorder_queue(state: State<'_, AppState>, ids: Vec<String>) {
    state.queue.reorder(&ids);
}

#[tauri::command]
fn notify_user(app: AppHandle, title: String, body: String) -> Result<(), String> {
    app.notification().builder().title(title).body(body).show().map_err(|e| e.to_string())
}

#[tauri::command]
async fn detect_encoders(app: AppHandle, state: State<'_, AppState>, rescan: bool) -> Result<HardwareCapabilities, String> {
    if rescan {
        *state.caps.lock().await = None;
    }
    state.capabilities(&app).await
}

#[tauri::command]
async fn analyze_job(app: AppHandle, state: State<'_, AppState>, mut job: TranscodeJob) -> Result<JobAnalysis, String> {
    let mut media = Vec::new();
    for input in &job.inputs {
        media.push(ffprobe::probe_one(&app, &state.probes, &input.path).await?);
    }
    let caps = state.capabilities(&app).await?;
    if let [only] = media.as_slice() {
        state.auto_crop(&app, only, &mut job.preset).await;
    }
    let ctx = plan::PlanContext {
        caps: &caps,
        output: std::env::temp_dir().join("analyze-only"),
        bitrate_scale: 1.0,
        budget_duration: None,
        allow_zero_copy: true,
    };
    let plan = plan::build_plan(&media, &job, &ctx)?;
    Ok(JobAnalysis {
        estimated_bytes: plan.estimated_bytes,
        source_bytes: media.iter().map(|m| m.size_bytes).sum(),
        duration: plan.duration,
        encoder: plan.encoder,
        warnings: plan.warnings,
    })
}

#[tauri::command]
async fn measure_job(app: AppHandle, state: State<'_, AppState>, mut job: TranscodeJob) -> Result<u64, String> {
    let input = job.inputs.first().ok_or("No input")?.path.clone();
    let media = ffprobe::probe_one(&app, &state.probes, &input).await?;
    let caps = state.capabilities(&app).await?;
    state.auto_crop(&app, &media, &mut job.preset).await;
    ffmpeg_runner::measure(&app, &state.queue.children, &caps, &media, &job).await
}

#[tauri::command]
async fn highlights(app: AppHandle, path: String) -> Result<Vec<f64>, String> {
    studio::highlights(&app, &path).await
}

#[tauri::command]
async fn save_frame(app: AppHandle, path: String, time: f64) -> Result<String, String> {
    studio::save_frame(&app, &path, time).await
}

#[tauri::command]
async fn quality_score(app: AppHandle, state: State<'_, AppState>, source: String, output: String, offset: f64, duration: f64) -> Result<studio::Score, String> {
    let media = ffprobe::probe_one(&app, &state.probes, &source).await?;
    studio::quality(&app, &source, &output, offset, duration, media.width, media.height).await
}

#[tauri::command]
fn set_explorer_menu(enabled: bool) -> Result<(), String> {
    shell_menu::set(enabled)
}

#[tauri::command]
fn take_convert_paths(state: State<'_, AppState>) -> Vec<String> {
    std::mem::take(&mut *state.convert.lock().unwrap())
}

#[tauri::command]
async fn compare_speeds(app: AppHandle, state: State<'_, AppState>, mut job: TranscodeJob) -> Result<Vec<ffmpeg_runner::SpeedResult>, String> {
    let input = job.inputs.first().ok_or("No input")?.path.clone();
    let media = ffprobe::probe_one(&app, &state.probes, &input).await?;
    let caps = state.capabilities(&app).await?;
    state.auto_crop(&app, &media, &mut job.preset).await;
    ffmpeg_runner::compare_speeds(&app, &state.queue.children, &caps, &media, &job).await
}

#[tauri::command]
async fn thumbnail(app: AppHandle, path: String, time: f64, width: u32) -> Result<String, String> {
    ffmpeg_runner::thumbnail(&app, &path, time, width).await
}

#[tauri::command]
async fn start_queue(app: AppHandle, state: State<'_, AppState>, jobs: Vec<TranscodeJob>, concurrency: usize) -> Result<(), String> {
    state.queue.add(jobs, concurrency)?;
    queue::dispatch(&app);
    Ok(())
}

#[tauri::command]
fn set_concurrency(app: AppHandle, state: State<'_, AppState>, concurrency: usize) {
    state.queue.set_concurrency(concurrency);
    queue::dispatch(&app);
}

/// Pausing stops new jobs from starting; running encodes finish normally.
#[tauri::command]
fn set_paused(app: AppHandle, state: State<'_, AppState>, paused: bool) {
    state.queue.set_paused(paused);
    queue::dispatch(&app);
}

#[tauri::command]
fn cancel_job(app: AppHandle, state: State<'_, AppState>, job_id: String) -> Result<(), String> {
    let id = uuid::Uuid::parse_str(&job_id).map_err(|_| "Invalid job id")?;
    state.queue.cancel(&app, id);
    Ok(())
}

#[tauri::command]
fn cancel_all(app: AppHandle, state: State<'_, AppState>) {
    state.queue.cancel_all(&app);
}

#[tauri::command]
async fn generate_preview(
    app: AppHandle,
    state: State<'_, AppState>,
    input: String,
    mut preset: PresetConfig,
    timestamp_sec: f64,
) -> Result<PreviewResult, String> {
    let media = ffprobe::probe_one(&app, &state.probes, &input).await?;
    let caps = state.capabilities(&app).await?;
    state.auto_crop(&app, &media, &mut preset).await;
    ffmpeg_runner::preview(&app, &state.queue.children, &caps, media, preset, timestamp_sec).await
}

#[tauri::command]
fn toggle_watch_folder(app: AppHandle, state: State<'_, AppState>, config: Option<WatchFolderConfig>) -> Result<(), String> {
    let mut slot = state.watcher.lock().unwrap();
    *slot = None;
    if let Some(config) = config {
        *slot = Some(watcher::start(app.clone(), &config.folder)?);
    }
    Ok(())
}

#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
    system::reveal(&path)
}

#[tauri::command]
fn power_action(action: String) -> Result<(), String> {
    system::power(&action)
}

/// Downloads a newer release if there is one and returns its version.
#[tauri::command]
async fn check_update(app: AppHandle, state: State<'_, AppState>) -> Result<Option<String>, String> {
    updates::prepare(&app, &state.update).await
}

#[tauri::command]
async fn install_update(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    if state.busy() {
        return Err("Finish or cancel the running encodes first.".into());
    }
    updates::install(&app, &state.update).await
}

async fn stop_everything(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.queue.cancel_all(app);
    // Give jobs a moment to kill FFmpeg and remove their partial files.
    // Photo writes are short and go through a temporary file, so waiting is enough.
    for _ in 0..50 {
        if !state.busy() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
}

#[tauri::command]
async fn force_quit(app: AppHandle) {
    stop_everything(&app).await;
    app.exit(0);
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        // Must come first: a second launch hands its files to the window already open.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            app.state::<AppState>().convert.lock().unwrap().extend(shell_menu::paths_from(&args));
            let _ = app.emit("app:convert", ());
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .manage(AppState::default())
        .setup(|app| {
            let args: Vec<String> = std::env::args().collect();
            app.state::<AppState>().convert.lock().unwrap().extend(shell_menu::paths_from(&args));
            // The page shows the window once it has painted; this is the safety net if it never does.
            if let Some(window) = app.get_webview_window("main") {
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(5));
                    let _ = window.show();
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.state::<AppState>().busy() {
                    api.prevent_close();
                    let _ = window.emit("app:close-requested", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            probe_files, scan_folder, detect_encoders, analyze_job, thumbnail, start_queue, set_concurrency,
            set_paused, cancel_job, cancel_all, generate_preview, toggle_watch_folder, reveal_path,
            power_action, force_quit, check_update, install_update, photo_cmds::sort_paths, photo_cmds::scan_photos,
            photo_cmds::photo_thumbnail, photo_cmds::plan_photos, photo_cmds::process_photo, photo_cmds::preview_photo,
            find_converted, free_space, existing_files, reorder_queue, notify_user, measure_job,
            highlights, save_frame, quality_score, set_explorer_menu, take_convert_paths,
            compare_speeds
        ])
        .run(tauri::generate_context!())
        .expect("error while running GlassBrake");
}
