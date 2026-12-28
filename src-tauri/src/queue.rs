//! Multi-worker job queue, output naming, verification and safe replacement.
use crate::{ffmpeg_runner::*, ffprobe, models::*, plan::*, AppState};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{AppHandle, Emitter, Manager};
use uuid::Uuid;

#[derive(Default)]
struct Inner {
    pending: VecDeque<(Uuid, TranscodeJob)>,
    running: HashMap<Uuid, Arc<AtomicBool>>,
    concurrency: usize,
    paused: bool,
}

#[derive(Default)]
pub struct Queue {
    inner: Mutex<Inner>,
    pub children: Children,
    /// Output names claimed by running jobs.
    reserved: Mutex<HashSet<PathBuf>>,
    /// Everything this session has written, so the watcher never re-queues our own output.
    pub produced: Mutex<HashSet<PathBuf>>,
}

impl Queue {
    pub fn add(&self, jobs: Vec<TranscodeJob>, concurrency: usize) -> Result<(), String> {
        let mut inner = self.inner.lock().unwrap();
        inner.concurrency = concurrency.clamp(1, 3);
        inner.paused = false;
        for job in jobs {
            let id = Uuid::parse_str(&job.id).map_err(|_| "Invalid job id")?;
            if !inner.running.contains_key(&id) && !inner.pending.iter().any(|(p, _)| *p == id) {
                inner.pending.push_back((id, job));
            }
        }
        Ok(())
    }

    /// Waiting jobs follow the order given; anything not listed stays at the end.
    pub fn reorder(&self, ids: &[String]) {
        let rank: HashMap<&str, usize> = ids.iter().enumerate().map(|(n, id)| (id.as_str(), n)).collect();
        let mut inner = self.inner.lock().unwrap();
        inner.pending.make_contiguous().sort_by_cached_key(|(id, _)| rank.get(id.to_string().as_str()).copied().unwrap_or(usize::MAX));
    }

    pub fn set_concurrency(&self, n: usize) {
        self.inner.lock().unwrap().concurrency = n.clamp(1, 3);
    }

    pub fn set_paused(&self, paused: bool) {
        self.inner.lock().unwrap().paused = paused;
    }

    pub fn busy(&self) -> bool {
        !self.inner.lock().unwrap().running.is_empty()
    }

    pub fn cancel(&self, app: &AppHandle, id: Uuid) {
        let mut inner = self.inner.lock().unwrap();
        if let Some(flag) = inner.running.get(&id) {
            flag.store(true, Ordering::SeqCst);
            drop(inner);
            kill_child(&self.children, &id);
            return;
        }
        let before = inner.pending.len();
        inner.pending.retain(|(p, _)| *p != id);
        if inner.pending.len() != before {
            let _ = app.emit("job:cancelled", JobEvent { job_id: id.to_string(), message: None, log: None });
        }
    }

    pub fn cancel_all(&self, app: &AppHandle) {
        let ids: Vec<Uuid> = {
            let inner = self.inner.lock().unwrap();
            // Pending first, so a finishing job cannot start one we are about to cancel.
            inner.pending.iter().map(|(id, _)| *id).chain(inner.running.keys().copied()).collect()
        };
        for id in ids {
            self.cancel(app, id);
        }
    }
}

/// Starts as many pending jobs as the concurrency limit allows.
pub fn dispatch(app: &AppHandle) {
    let state = app.state::<AppState>();
    loop {
        let next = {
            let mut inner = state.queue.inner.lock().unwrap();
            if inner.paused || inner.running.len() >= inner.concurrency.max(1) {
                None
            } else {
                inner.pending.pop_front().map(|(id, job)| {
                    let flag = Arc::new(AtomicBool::new(false));
                    inner.running.insert(id, flag.clone());
                    (id, job, flag)
                })
            }
        };
        let Some((id, job, flag)) = next else { break };
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            run_and_report(&app, id, job, &flag).await;
            let state = app.state::<AppState>();
            let idle = {
                let mut inner = state.queue.inner.lock().unwrap();
                inner.running.remove(&id);
                inner.running.is_empty() && inner.pending.is_empty()
            };
            if idle {
                let _ = app.emit("queue:idle", ());
            } else {
                dispatch(&app);
            }
        });
    }
}

async fn run_and_report(app: &AppHandle, id: Uuid, job: TranscodeJob, cancel: &AtomicBool) {
    let job_id = id.to_string();
    let _ = app.emit("job:started", JobEvent { job_id: job_id.clone(), message: None, log: None });
    let log = Mutex::new(String::new());
    let _ = match run_job(app, id, &job, cancel, &log).await {
        Ok(done) => app.emit("job:complete", done),
        Err(RunError::Cancelled) => app.emit("job:cancelled", JobEvent { job_id, message: None, log: None }),
        Err(RunError::Failed(message)) => {
            let log = Some(log.lock().unwrap().clone());
            app.emit("job:error", JobEvent { job_id, message: Some(message), log })
        }
    };
}

/// Deletes the in-progress file unless the job got far enough to keep it.
struct PartFile(PathBuf, bool);

impl Drop for PartFile {
    fn drop(&mut self) {
        if !self.1 {
            let _ = std::fs::remove_file(&self.0);
        }
    }
}

struct Reservation<'a>(&'a Queue, PathBuf);

impl Drop for Reservation<'_> {
    fn drop(&mut self) {
        self.0.reserved.lock().unwrap().remove(&self.1);
    }
}

fn reserve<'a>(queue: &'a Queue, dir: &Path, stem: &str, ext: &str) -> Reservation<'a> {
    let mut reserved = queue.reserved.lock().unwrap();
    let path = unique_path(dir, stem, ext, |p| reserved.contains(p));
    reserved.insert(path.clone());
    Reservation(queue, path)
}

async fn run_job(
    app: &AppHandle,
    id: Uuid,
    job: &TranscodeJob,
    cancel: &AtomicBool,
    log: &Mutex<String>,
) -> Result<CompleteEvent, RunError> {
    let state = app.state::<AppState>();
    let queue = &state.queue;
    let mut media = Vec::new();
    for input in &job.inputs {
        media.push(ffprobe::probe_one(app, &state.probes, &input.path).await?);
    }
    let source = PathBuf::from(&job.inputs.first().ok_or_else(|| "No input".to_string())?.path);
    let source_dir = source.parent().unwrap_or(Path::new(".")).to_path_buf();
    let dir = job.output_dir.as_deref().filter(|d| !d.is_empty()).map(PathBuf::from).unwrap_or(source_dir);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Output folder: {e}"))?;

    let stem = source.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "video".into());
    // Converting a converted file must not stack "_glassbrake_glassbrake".
    let stem = stem.strip_suffix("_glassbrake").filter(|s| !s.is_empty()).unwrap_or(&stem).to_string();
    let ext = output_extension(&job.preset);
    let trimmed = job.inputs.iter().any(|i| i.trim_start.is_some() || i.trim_end.is_some());
    let suffix = match () {
        _ if job.short.is_some() => "short",
        _ if job.inputs.len() > 1 => "merged",
        _ if trimmed && job.preset.mode == Mode::Remux => "clip",
        _ => "glassbrake",
    };
    // A Short must never be mistaken for a converted copy of the whole video.
    let template = job.name_template.as_deref().filter(|_| job.short.is_none());
    let name = output_name(template, &stem, &job.preset.id, suffix);
    let reservation = reserve(queue, &dir, &name, ext);
    let target = reservation.1.clone();
    let part = dir.join(format!("{stem}.{}.part.{ext}", &id.simple().to_string()[..8]));
    let mut part = PartFile(part, false);
    queue.produced.lock().unwrap().extend([part.0.clone(), target.clone()]);

    let caps = state.capabilities(app).await?;
    let mut job = job.clone();
    if let ([only], None) = (media.as_slice(), &job.short) {
        state.auto_crop(app, only, &mut job.preset).await;
    }
    let job = &job;
    let limit = job.preset.target_size_mb.filter(|_| job.preset.mode == Mode::Target).map(|mb| (mb * MB) as u64);
    let mut scale = 1.0;
    let mut software_only = false;
    let mut zero_copy = true;
    let mut fallback: Option<String> = None;
    let mut duration;
    let mut attempt = 0;
    loop {
        attempt += 1;
        let work = WorkDir::new()?;
        let mut job_now = job.clone();
        job_now.preset.use_hardware &= !software_only;
        let ctx = PlanContext { caps: &caps, output: part.0.clone(), bitrate_scale: scale, budget_duration: None, allow_zero_copy: zero_copy };
        let plan = build_plan(&media, &job_now, &ctx)?;
        if let Some(w) = plan.blocking() {
            return Err(RunError::Failed(w.message.clone()));
        }
        duration = plan.duration;
        let run = JobRun { app, children: &queue.children, id, cancel, log: Mutex::default() };
        let result = run.execute(&plan, &work.0).await;
        log.lock().unwrap().push_str(&run.log.lock().unwrap());
        match result {
            // Some sources cannot be decoded on the GPU: first retry with frames copied through
            // system memory, and only then give up on the GPU.
            Err(RunError::Failed(_)) if plan.zero_copy => {
                zero_copy = false;
                attempt -= 1;
                continue;
            }
            Err(RunError::Failed(reason)) if plan.hardware && !software_only => {
                software_only = true;
                attempt -= 1;
                fallback = Some(format!("GPU encoding failed, so the CPU was used: {}", reason.lines().last().unwrap_or("")));
                continue;
            }
            other => other?,
        }
        let bytes = std::fs::metadata(&part.0).map(|m| m.len()).unwrap_or(0);
        match limit {
            Some(limit) if bytes > limit => {
                if attempt >= 4 {
                    return Err(RunError::Failed(format!(
                        "Could not get under the size limit (reached {:.1} MB). Trim the clip or raise the target.",
                        bytes as f64 / MB
                    )));
                }
                scale = retry_scale(scale, limit, bytes);
            }
            _ => break,
        }
    }

    // Verify before the output gets its final name.
    let output_bytes = std::fs::metadata(&part.0).map(|m| m.len()).unwrap_or(0);
    if output_bytes == 0 {
        return Err(RunError::Failed("FFmpeg produced an empty file".into()));
    }
    let check = ffprobe::probe_one(app, &state.probes, &part.0.to_string_lossy()).await?;
    let tolerance = (duration * 0.02).max(1.0) + if job.preset.mode == Mode::Remux { 9.0 } else { 0.0 };
    if (check.duration - duration).abs() > tolerance {
        return Err(RunError::Failed(format!(
            "Output check failed: expected {duration:.1} s, got {:.1} s. The original was not touched.",
            check.duration
        )));
    }
    std::fs::rename(&part.0, &target).map_err(|e| format!("Could not name the output: {e}"))?;
    part.1 = true;

    let source_bytes: u64 = media.iter().map(|m| m.size_bytes).sum();
    let mut done = CompleteEvent {
        job_id: id.to_string(),
        output_path: target.to_string_lossy().into_owned(),
        output_bytes,
        source_bytes,
        output_codec: check.video_codec.clone(),
        replaced: false,
        note: fallback,
        log: log.lock().unwrap().clone(),
    };
    // A part of a video, or a new layout of it, is not a replacement for the whole thing.
    if job.replace_original && job.inputs.len() == 1 && !trimmed && job.short.is_none() {
        replace_original(queue, &source, &target, ext, &mut done);
    }
    Ok(done)
}

/// Builds a safe file name from the user's template, falling back to "name_glassbrake".
fn output_name(template: Option<&str>, stem: &str, preset: &str, suffix: &str) -> String {
    let filled = template.unwrap_or("").replace("{name}", stem).replace("{preset}", preset);
    let clean: String = filled.chars().filter(|c| !c.is_control() && !"<>:\"/\\|?*".contains(*c)).collect();
    let clean = clean.trim().trim_end_matches('.').to_string();
    if clean.is_empty() || clean == stem {
        format!("{stem}_{suffix}")
    } else {
        clean
    }
}

/// Moves the original to the Recycle Bin and gives the new file its name. Never deletes permanently.
fn replace_original(queue: &Queue, source: &Path, output: &Path, ext: &str, done: &mut CompleteEvent) {
    if done.output_bytes >= done.source_bytes {
        done.note = Some("Output was not smaller, so both files were kept.".into());
        return;
    }
    if let Err(e) = trash::delete(source) {
        done.note = Some(format!("Original kept: it could not be moved to the Recycle Bin ({e})."));
        return;
    }
    done.replaced = true;
    let dir = source.parent().unwrap_or(Path::new("."));
    // Stay in the output folder the user chose; only take over the original's name.
    let dir = output.parent().unwrap_or(dir);
    let stem = source.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let renamed = unique_path(dir, &stem, ext, |_| false);
    queue.produced.lock().unwrap().insert(renamed.clone());
    if std::fs::rename(output, &renamed).is_ok() {
        done.output_path = renamed.to_string_lossy().into_owned();
    }
}
