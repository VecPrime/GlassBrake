//! Running FFmpeg sidecars: progress parsing, cancellation, previews and thumbnails.
use crate::{models::*, plan::*};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    collections::{HashMap, VecDeque},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};
use tauri_plugin_shell::{
    process::{CommandChild, CommandEvent},
    ShellExt,
};
use uuid::Uuid;

/// Live FFmpeg processes, keyed by job. The shell plugin already spawns sidecars
/// with CREATE_NO_WINDOW on Windows, so no console windows flash up.
pub type Children = Arc<Mutex<HashMap<Uuid, CommandChild>>>;

#[derive(Debug)]
pub enum RunError {
    Cancelled,
    Failed(String),
}

impl From<String> for RunError {
    fn from(s: String) -> Self {
        RunError::Failed(s)
    }
}

pub fn kill_child(children: &Children, id: &Uuid) {
    if let Some(child) = children.lock().unwrap().remove(id) {
        let _ = child.kill();
    }
}

#[derive(Default)]
struct Progress {
    out_time: f64,
    fps: f64,
    speed: f64,
    size: u64,
}

impl Progress {
    /// Feeds one `key=value` line; returns true when a block is complete.
    fn feed(&mut self, line: &str) -> bool {
        let Some((key, value)) = line.trim().split_once('=') else { return false };
        let value = value.trim();
        match key {
            // Both are microseconds; "out_time_ms" is a long-standing FFmpeg misnomer.
            "out_time_us" | "out_time_ms" => {
                if let Ok(us) = value.parse::<f64>() {
                    self.out_time = (us / 1e6).max(0.0);
                }
            }
            "fps" => self.fps = value.parse().unwrap_or(self.fps),
            "speed" => self.speed = value.trim_end_matches('x').parse().unwrap_or(self.speed),
            "total_size" => self.size = value.parse().unwrap_or(self.size),
            "progress" => return true,
            _ => {}
        }
        false
    }
}

pub struct JobRun<'a> {
    pub app: &'a AppHandle,
    pub children: &'a Children,
    pub id: Uuid,
    pub cancel: &'a AtomicBool,
    /// Commands and FFmpeg messages, shown as the job's activity log.
    pub log: Mutex<String>,
}

impl JobRun<'_> {
    pub fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }

    /// Runs every step of a plan inside `work_dir`, emitting throttled progress.
    pub async fn execute(&self, plan: &Plan, work_dir: &Path) -> Result<(), RunError> {
        for (name, content) in &plan.files {
            std::fs::write(work_dir.join(name), content).map_err(|e| format!("Temp file: {e}"))?;
        }
        for step in &plan.steps {
            self.run_step(step, plan, work_dir).await?;
        }
        Ok(())
    }

    async fn run_step(&self, step: &Step, plan: &Plan, work_dir: &Path) -> Result<(), RunError> {
        if self.cancelled() {
            return Err(RunError::Cancelled);
        }
        self.log.lock().unwrap().push_str(&format!("$ ffmpeg {}\n", step.args.join(" ")));
        let (mut rx, child) = self
            .app
            .shell()
            .sidecar("ffmpeg")
            .map_err(|e| format!("ffmpeg sidecar missing: {e}"))?
            .args(&step.args)
            .current_dir(work_dir)
            .spawn()
            .map_err(|e| format!("Could not start ffmpeg: {e}"))?;
        self.children.lock().unwrap().insert(self.id, child);
        // A cancel that landed between the check above and the insert still takes effect.
        if self.cancelled() {
            kill_child(self.children, &self.id);
        }

        let mut progress = Progress::default();
        let mut errors: VecDeque<String> = VecDeque::new();
        let mut code = None;
        let mut last_emit: Option<Instant> = None;
        // Drain until Terminated so partial files are unlocked before anyone deletes them.
        while let Some(event) = rx.recv().await {
            match event {
                CommandEvent::Stdout(line) => {
                    if progress.feed(&String::from_utf8_lossy(&line))
                        && step.pass > 0
                        && last_emit.is_none_or(|t| t.elapsed() >= Duration::from_millis(200))
                    {
                        last_emit = Some(Instant::now());
                        self.emit_progress(&progress, step.pass, plan);
                    }
                }
                CommandEvent::Stderr(line) => {
                    let text = String::from_utf8_lossy(&line).trim().to_string();
                    let mut log = self.log.lock().unwrap();
                    if log.len() < 20_000 && !text.is_empty() {
                        log.push_str(&text);
                        log.push('\n');
                    }
                    errors.push_back(text);
                    if errors.len() > 12 {
                        errors.pop_front();
                    }
                }
                CommandEvent::Error(message) => errors.push_back(message),
                CommandEvent::Terminated(status) => code = status.code,
                _ => {}
            }
        }
        self.children.lock().unwrap().remove(&self.id);
        if self.cancelled() {
            return Err(RunError::Cancelled);
        }
        if code != Some(0) {
            let tail: Vec<_> = errors.into_iter().filter(|l| !l.is_empty()).collect();
            let tail = tail[tail.len().saturating_sub(5)..].join("\n");
            return Err(RunError::Failed(if tail.is_empty() { format!("ffmpeg exited with {code:?}") } else { tail }));
        }
        Ok(())
    }

    fn emit_progress(&self, p: &Progress, pass: u8, plan: &Plan) {
        let fraction = (p.out_time / plan.duration).clamp(0.0, 1.0);
        let done = (f64::from(pass - 1) + fraction) / f64::from(plan.passes);
        let remaining = (1.0 - fraction + f64::from(plan.passes - pass)) * plan.duration;
        let _ = self.app.emit(
            "job:progress",
            ProgressEvent {
                job_id: self.id.to_string(),
                percent: (done * 100.0).min(99.5),
                fps: p.fps,
                speed: p.speed,
                eta_seconds: (p.speed > 0.0).then(|| remaining / p.speed),
                output_bytes: p.size,
                current_pass: pass,
                total_passes: plan.passes,
                encoder: plan.encoder.clone(),
            },
        );
    }
}

/// A scratch directory that is removed when dropped.
pub struct WorkDir(pub PathBuf);

impl WorkDir {
    pub fn new() -> Result<Self, String> {
        let path = std::env::temp_dir().join("glassbrake").join(Uuid::new_v4().to_string());
        std::fs::create_dir_all(&path).map_err(|e| format!("Temp folder: {e}"))?;
        Ok(Self(path))
    }
}

impl Drop for WorkDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn data_url(path: &Path, mime: &str) -> Result<String, String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

async fn extract_frame(app: &AppHandle, input: &str, time: f64, filter: &str, out: &Path) -> Result<(), String> {
    let mut error = String::new();
    // Decoding on the graphics card makes seeking big AV1 recordings much quicker. Cards that cannot
    // decode the format make FFmpeg fail, so the processor gets a second go.
    for hardware in [true, false] {
        let mut args: Vec<String> = ["-hide_banner", "-nostdin", "-y", "-loglevel", "error"].map(String::from).to_vec();
        if hardware {
            args.extend(["-hwaccel".into(), "auto".into()]);
        }
        args.extend(["-ss".into(), format!("{time:.3}"), "-i".into(), input.to_string(), "-frames:v".into(), "1".into()]);
        args.extend(["-vf".into(), filter.to_string(), "-q:v".into(), "3".into(), out.to_string_lossy().into_owned()]);
        let result = app.shell().sidecar("ffmpeg").map_err(|e| e.to_string())?.args(args).output().await.map_err(|e| e.to_string())?;
        if result.status.success() && out.exists() {
            return Ok(());
        }
        error = String::from_utf8_lossy(&result.stderr).trim().to_string();
    }
    Err(format!("Frame extraction failed: {error}"))
}

pub async fn thumbnail(app: &AppHandle, path: &str, time: f64, width: u32) -> Result<String, String> {
    let dir = WorkDir::new()?;
    let out = dir.0.join("thumb.jpg");
    extract_frame(app, path, time, &format!("scale={}:-2", width.clamp(64, 1280)), &out).await?;
    data_url(&out, "image/jpeg")
}

/// Reads "crop=w:h:x:y" suggestions and returns the edges that are black in every one of them.
fn parse_crop(log: &str, width: u32, height: u32) -> Option<Crop> {
    let mut found: Option<Crop> = None;
    for line in log.lines() {
        let Some(rest) = line.split("crop=").nth(1) else { continue };
        let n: Vec<u32> = rest.split_whitespace().next()?.split(':').filter_map(|v| v.parse().ok()).collect();
        let [w, h, x, y] = n[..] else { continue };
        if w == 0 || h == 0 || x + w > width || y + h > height {
            continue;
        }
        let crop = Crop { left: x, top: y, right: width - x - w, bottom: height - y - h };
        found = Some(match found {
            None => crop,
            Some(c) => Crop { left: c.left.min(crop.left), top: c.top.min(crop.top), right: c.right.min(crop.right), bottom: c.bottom.min(crop.bottom) },
        });
    }
    found
}

/// Looks for black bars at several points of the video.
pub async fn detect_crop(app: &AppHandle, media: &MediaInfo) -> Crop {
    let mut log = String::new();
    for i in 0..6 {
        let at = media.duration * (f64::from(i) + 0.5) / 6.0;
        let at = format!("{at:.3}");
        let args = ["-hide_banner", "-nostdin", "-ss", &at, "-i", &media.path, "-frames:v", "8", "-vf",
            "cropdetect=limit=24:round=2:reset=0", "-an", "-sn", "-f", "null", "-"];
        let Ok(command) = app.shell().sidecar("ffmpeg") else { break };
        if let Ok(out) = command.args(args).output().await {
            // The last suggestion of each run has seen the most frames.
            if let Some(line) = String::from_utf8_lossy(&out.stderr).lines().rev().find(|l| l.contains("crop=")) {
                log.push_str(line);
                log.push('\n');
            }
        }
    }
    let crop = parse_crop(&log, media.width, media.height).unwrap_or_default();
    // Slivers are noise, and removing most of the picture means a dark scene fooled the detector.
    let clean = |v: u32| if v < 4 { 0 } else { v };
    let crop = Crop { top: clean(crop.top), bottom: clean(crop.bottom), left: clean(crop.left), right: clean(crop.right) };
    if crop.left + crop.right > media.width / 2 || crop.top + crop.bottom > media.height / 2 {
        Crop::default()
    } else {
        crop
    }
}

/// Encodes a 5 second sample and returns matching frames from the source and the sample.
pub async fn preview(
    app: &AppHandle,
    children: &Children,
    caps: &HardwareCapabilities,
    media: MediaInfo,
    preset: PresetConfig,
    timestamp: f64,
) -> Result<PreviewResult, String> {
    const SAMPLE: f64 = 5.0;
    let start = (timestamp - SAMPLE / 2.0).clamp(0.0, (media.duration - SAMPLE).max(0.0));
    let length = SAMPLE.min(media.duration - start);
    let dir = WorkDir::new()?;
    let sample = dir.0.join(format!("sample.{}", output_extension(&preset)));
    let job = TranscodeJob {
        short: None,
        id: Uuid::new_v4().to_string(),
        inputs: vec![JobInput { path: media.path.clone(), trim_start: Some(start), trim_end: Some(start + length) }],
        preset: preset.clone(),
        audio_tracks: None,
        audio_settings: HashMap::new(),
        subtitles: media.subtitles.iter().map(|s| (s.index, "off".to_string())).collect(),
        output_dir: None,
        replace_original: false,
        name_template: None,
    };
    let ctx = PlanContext { caps, output: sample.clone(), bitrate_scale: 1.0, budget_duration: Some(media.duration), allow_zero_copy: false };
    let plan = build_plan(std::slice::from_ref(&media), &job, &ctx)?;
    if let Some(w) = plan.blocking() {
        return Err(w.message.clone());
    }

    let estimated_bytes = if preset.mode == Mode::Remux {
        media.size_bytes
    } else {
        let cancel = AtomicBool::new(false);
        let run = JobRun { app, children, id: Uuid::new_v4(), cancel: &cancel, log: Mutex::default() };
        run.execute(&plan, &dir.0).await.map_err(|e| match e {
            RunError::Failed(m) => m,
            RunError::Cancelled => "Preview cancelled".into(),
        })?;
        match preset.mode {
            Mode::Target => (preset.target_size_mb.unwrap_or(0.0) * MB * 0.95) as u64,
            _ => {
                let bytes = std::fs::metadata(&sample).map_err(|e| e.to_string())?.len();
                (bytes as f64 * media.duration / length) as u64
            }
        }
    };

    // Show both sides at the same geometry, capped to keep the data URLs small.
    let c = &preset.crop;
    let mut source_filter = String::new();
    if preset.mode != Mode::Remux && c.top + c.bottom + c.left + c.right > 0 {
        source_filter = format!("crop=iw-{}:ih-{}:{}:{},", c.left + c.right, c.top + c.bottom, c.left, c.top);
    }
    let width = media.width.saturating_sub(if preset.mode == Mode::Remux { 0 } else { c.left + c.right }).min(1600) / 2 * 2;
    let scale = format!("scale={width}:-2:flags=bicubic");
    source_filter.push_str(&scale);

    let mut frames = Vec::new();
    for (i, fraction) in [0.15, 0.5, 0.85].into_iter().enumerate() {
        let offset = length * fraction;
        let original = dir.0.join(format!("o{i}.jpg"));
        extract_frame(app, &media.path, start + offset, &source_filter, &original).await?;
        let original = data_url(&original, "image/jpeg")?;
        let compressed = if preset.mode == Mode::Remux {
            original.clone()
        } else {
            let out = dir.0.join(format!("c{i}.jpg"));
            extract_frame(app, &sample.to_string_lossy(), offset, &scale, &out).await?;
            data_url(&out, "image/jpeg")?
        };
        frames.push(PreviewFrame { time: start + offset, original, compressed });
    }
    Ok(PreviewResult {
        frames,
        estimated_bytes,
        source_bytes: media.size_bytes,
        encoder: plan.encoder,
        warnings: plan.warnings,
    })
}

#[derive(Debug, serde::Serialize)]
pub struct SpeedResult {
    pub speed: &'static str,
    /// Projected for the whole video.
    pub seconds: f64,
    pub bytes: u64,
}

/// Encodes the same stretch at every speed setting and projects each to the full length.
pub async fn compare_speeds(
    app: &AppHandle,
    children: &Children,
    caps: &HardwareCapabilities,
    media: &MediaInfo,
    job: &TranscodeJob,
) -> Result<Vec<SpeedResult>, String> {
    const SAMPLE: f64 = 15.0;
    let Some(input) = job.inputs.first() else { return Err("No input".into()) };
    let from = input.trim_start.unwrap_or(0.0).clamp(0.0, media.duration);
    let to = input.trim_end.unwrap_or(media.duration).clamp(from, media.duration);
    let start = from + ((to - from - SAMPLE) / 2.0).max(0.0);
    let end = (start + SAMPLE).min(to);
    let length = (end - start).max(0.1);
    let mut results = Vec::new();
    for speed in ["veryfast", "fast", "medium", "slow"] {
        let dir = WorkDir::new()?;
        let output = dir.0.join(format!("speed.{}", output_extension(&job.preset)));
        let mut sample = job.clone();
        sample.preset.speed = speed.into();
        sample.inputs = vec![JobInput { path: input.path.clone(), trim_start: Some(start), trim_end: Some(end) }];
        let mut zero_copy = true;
        let (plan, took) = loop {
            let ctx = PlanContext { caps, output: output.clone(), bitrate_scale: 1.0, budget_duration: Some(media.duration), allow_zero_copy: zero_copy };
            let plan = build_plan(std::slice::from_ref(media), &sample, &ctx)?;
            if let Some(w) = plan.blocking() {
                return Err(w.message.clone());
            }
            let cancel = AtomicBool::new(false);
            let run = JobRun { app, children, id: Uuid::new_v4(), cancel: &cancel, log: Mutex::default() };
            let began = Instant::now();
            match run.execute(&plan, &dir.0).await {
                Ok(()) => break (plan, began.elapsed().as_secs_f64()),
                Err(_) if zero_copy && plan.zero_copy => zero_copy = false,
                Err(RunError::Failed(m)) => return Err(m),
                Err(RunError::Cancelled) => return Err("Cancelled".into()),
            }
        };
        let scale = (to - from) / length;
        let measured = std::fs::metadata(&output).map_err(|e| e.to_string())?.len() as f64 * scale;
        let ceiling = plan.ceiling_bytes.map_or(f64::MAX, |b| b as f64 / plan.duration.max(0.001) * (to - from));
        results.push(SpeedResult { speed, seconds: took * scale, bytes: measured.min(ceiling) as u64 });
    }
    Ok(results)
}

/// Encodes a few seconds from around the video and scales the result up: a measured size, not a guess.
pub async fn measure(
    app: &AppHandle,
    children: &Children,
    caps: &HardwareCapabilities,
    media: &MediaInfo,
    job: &TranscodeJob,
) -> Result<u64, String> {
    const SAMPLE: f64 = 3.0;
    let Some(input) = job.inputs.first() else { return Err("No input".into()) };
    let from = input.trim_start.unwrap_or(0.0).clamp(0.0, media.duration);
    let to = input.trim_end.unwrap_or(media.duration).clamp(from, media.duration);
    let length = to - from;
    let windows: Vec<(f64, f64)> = if length <= SAMPLE * 4.0 {
        vec![(from, to)]
    } else {
        [0.2, 0.5, 0.8].iter().map(|f| (from + length * f, from + length * f + SAMPLE)).collect()
    };
    let (mut bytes, mut seconds) = (0.0, 0.0);
    let mut ceiling = None;
    for (start, end) in windows {
        let dir = WorkDir::new()?;
        let output = dir.0.join(format!("sample.{}", output_extension(&job.preset)));
        let mut sample = job.clone();
        sample.inputs = vec![JobInput { path: input.path.clone(), trim_start: Some(start), trim_end: Some(end) }];
        let mut attempt = true;
        loop {
            let ctx = PlanContext { caps, output: output.clone(), bitrate_scale: 1.0, budget_duration: Some(media.duration), allow_zero_copy: attempt };
            let plan = build_plan(std::slice::from_ref(media), &sample, &ctx)?;
            if let Some(w) = plan.blocking() {
                return Err(w.message.clone());
            }
            let cancel = AtomicBool::new(false);
            let run = JobRun { app, children, id: Uuid::new_v4(), cancel: &cancel, log: Mutex::default() };
            ceiling = plan.ceiling_bytes.map(|b| (b, plan.duration.max(0.001)));
            match run.execute(&plan, &dir.0).await {
                Ok(()) => break,
                Err(_) if attempt && plan.zero_copy => attempt = false,
                Err(RunError::Failed(m)) => return Err(m),
                Err(RunError::Cancelled) => return Err("Cancelled".into()),
            }
        }
        bytes += std::fs::metadata(&output).map_err(|e| e.to_string())?.len() as f64;
        seconds += end - start;
    }
    let total: f64 = job.inputs.iter().map(|i| i.trim_end.unwrap_or(media.duration) - i.trim_start.unwrap_or(0.0)).sum();
    let scaled = (bytes * total / seconds.max(0.001)) as u64;
    // The ceiling was worked out for one sample window; rescale it to the whole video.
    Ok(ceiling.map_or(scaled, |(bytes, window)| scaled.min((bytes as f64 * total / window) as u64)))
}

#[cfg(test)]
mod tests {
    use super::{parse_crop, Progress};

    #[test]
    fn keeps_only_edges_black_everywhere() {
        let log = "x crop=1920:800:0:140\ny crop=1920:808:0:136\n";
        let c = parse_crop(log, 1920, 1080).unwrap();
        assert_eq!((c.top, c.bottom, c.left, c.right), (136, 136, 0, 0));
    }

    #[test]
    fn parses_progress_blocks() {
        let mut p = Progress::default();
        for line in ["fps=59.5", "total_size=1024", "out_time_us=2500000", "speed=1.98x", "speed=N/A"] {
            assert!(!p.feed(line));
        }
        assert!(p.feed("progress=continue"));
        assert_eq!((p.out_time, p.fps, p.speed, p.size), (2.5, 59.5, 1.98, 1024));
    }
}
