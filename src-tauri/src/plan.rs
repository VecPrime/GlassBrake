//! Pure planning: turns a job plus probe data into FFmpeg argument lists and warnings.
//! No Tauri types here, so it is unit-testable against a real ffmpeg.
use crate::models::*;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct Step {
    pub args: Vec<String>,
    /// 0 = preparation (subtitle extraction), otherwise the encode pass number.
    pub pass: u8,
}

#[derive(Debug, Clone)]
pub struct Plan {
    pub steps: Vec<Step>,
    /// Small text files to write into the work directory before running.
    pub files: Vec<(String, String)>,
    pub passes: u8,
    pub duration: f64,
    pub estimated_bytes: u64,
    /// The most a capped encode should produce. Short samples run over the cap, so their estimate is held to this.
    pub ceiling_bytes: Option<u64>,
    pub encoder: String,
    pub hardware: bool,
    /// Frames stay on the GPU from decode to encode.
    pub zero_copy: bool,
    pub warnings: Vec<PlanWarning>,
}

impl Plan {
    pub fn blocking(&self) -> Option<&PlanWarning> {
        self.warnings.iter().find(|w| w.blocking)
    }
}

pub struct PlanContext<'a> {
    pub caps: &'a HardwareCapabilities,
    /// Absolute output file. Every step runs with the work directory as its cwd.
    pub output: PathBuf,
    /// Lowers the target-size bitrate on a retry.
    pub bitrate_scale: f64,
    /// Full duration to budget bits against when encoding only a preview sample.
    pub budget_duration: Option<f64>,
    /// Off after a zero-copy attempt failed (unsupported source for the GPU decoder).
    pub allow_zero_copy: bool,
}

/// Decimal megabytes, so "10 MB" is safely under a 10 MiB upload limit too.
pub const MB: f64 = 1_000_000.0;

pub fn output_extension(preset: &PresetConfig) -> &'static str {
    if preset.video_codec == "prores" && preset.mode != Mode::Remux {
        return "mov";
    }
    match preset.container.as_str() {
        "mkv" => "mkv",
        "mov" => "mov",
        _ => "mp4",
    }
}

fn video_fits(codec: &str, ext: &str) -> bool {
    match ext {
        "mp4" => matches!(codec, "h264" | "hevc" | "av1" | "vp9" | "mpeg4" | "mpeg2video"),
        "mov" => matches!(codec, "h264" | "hevc" | "mpeg4" | "mpeg2video" | "prores" | "mjpeg" | "dnxhd"),
        _ => true,
    }
}

pub fn audio_fits(codec: &str, ext: &str) -> bool {
    match ext {
        "mp4" => matches!(codec, "aac" | "mp3" | "ac3" | "eac3" | "alac"),
        "mov" => matches!(codec, "aac" | "mp3" | "ac3" | "alac") || codec.starts_with("pcm_"),
        _ => true,
    }
}

fn warn(list: &mut Vec<PlanWarning>, code: &'static str, blocking: bool, message: impl Into<String>) {
    list.push(PlanWarning { code, message: message.into(), blocking });
}

fn clip_range(input: &JobInput, media: &MediaInfo) -> (f64, f64) {
    let start = input.trim_start.unwrap_or(0.0).clamp(0.0, media.duration);
    let end = input.trim_end.unwrap_or(media.duration).clamp(start, media.duration);
    (start, end)
}

fn trim_args(input: &JobInput, media: &MediaInfo) -> Vec<String> {
    let (start, end) = clip_range(input, media);
    let mut args = Vec::new();
    if start > 0.001 {
        args.extend(["-ss".into(), format!("{start:.3}")]);
    }
    if input.trim_end.is_some() && end < media.duration - 0.001 {
        args.extend(["-to".into(), format!("{end:.3}")]);
    }
    args
}

/// True when the concat demuxer can join the clips without decoding them.
pub fn clips_compatible(media: &[MediaInfo]) -> bool {
    let first = &media[0];
    media.iter().all(|m| {
        m.video_codec == first.video_codec
            && m.width == first.width
            && m.height == first.height
            && m.pix_fmt == first.pix_fmt
            && (m.fps - first.fps).abs() < 0.01
            && m.audio.len() == first.audio.len()
            && m.audio
                .iter()
                .zip(&first.audio)
                .all(|(a, b)| a.codec == b.codec && a.channels == b.channels && a.sample_rate == b.sample_rate)
    })
}

fn pick_encoder(codec: &str, use_hw: bool, caps: &HardwareCapabilities) -> (String, bool) {
    if use_hw {
        for vendor in ["nvenc", "amf", "qsv"] {
            let name = format!("{codec}_{vendor}");
            if caps.hardware.contains(&name) {
                return (name, true);
            }
        }
    }
    let soft = match codec {
        "h264" => "libx264",
        "av1" => "libsvtav1",
        "prores" => "prores_ks",
        _ => "libx265",
    };
    (soft.to_string(), false)
}

fn speed_value(encoder: &str, speed: &str) -> String {
    let i = ["veryfast", "fast", "medium", "slow", "slower"].iter().position(|s| *s == speed).unwrap_or(2);
    if encoder == "libsvtav1" {
        ["10", "8", "6", "4", "3"][i].into()
    } else if encoder.ends_with("_nvenc") {
        ["p2", "p3", "p4", "p6", "p7"][i].into()
    } else if encoder.ends_with("_amf") {
        ["speed", "speed", "balanced", "quality", "quality"][i].into()
    } else {
        ["veryfast", "fast", "medium", "slow", "slower"][i].into()
    }
}

const LEVELS: &[&str] = &["3.0", "3.1", "4.0", "4.1", "4.2", "5.0", "5.1", "5.2", "6.0", "6.1", "6.2"];

fn valid_level(level: &str) -> Option<&str> {
    LEVELS.contains(&level).then_some(level)
}

/// Explains why a chosen H.264 / H.265 level cannot hold this picture size and frame rate.
fn level_problem(codec: &str, level: &str, w: u32, h: u32, fps: f64) -> Option<String> {
    let index = LEVELS.iter().position(|l| *l == level)?;
    // (frame size, size per second): macroblocks for H.264, luma samples for H.265.
    let (size, limits): (f64, [(f64, f64); 11]) = match codec {
        "h264" => (
            (f64::from(w) / 16.0).ceil() * (f64::from(h) / 16.0).ceil(),
            [(1620., 40500.), (3600., 108000.), (8192., 245760.), (8192., 245760.), (8704., 522240.), (22080., 589824.),
             (36864., 983040.), (36864., 2073600.), (139264., 4177920.), (139264., 8355840.), (139264., 16711680.)],
        ),
        "hevc" => (
            f64::from(w) * f64::from(h),
            [(552960., 16588800.), (983040., 33177600.), (2228224., 66846720.), (2228224., 133693440.), (2228224., 133693440.),
             (8912896., 267386880.), (8912896., 534773760.), (8912896., 1069547520.), (35651584., 1069547520.),
             (35651584., 2139095040.), (35651584., 4278190080.)],
        ),
        _ => return None,
    };
    let (max_size, max_rate) = limits[index];
    (size > max_size || size * fps > max_rate * 1.001)
        .then(|| format!("Level {level} is too low for {w}x{h} at {fps:.0} fps. Pick a higher level or Auto."))
}

/// Tune, profile and level, limited to what each encoder accepts.
fn tuning(encoder: &str, preset: &PresetConfig) -> Vec<(&'static str, String)> {
    let allowed = |value: &str, list: &[&str]| list.contains(&value).then(|| value.to_string());
    let nvenc = encoder.ends_with("_nvenc");
    let (tunes, profiles): (&[&str], &[&str]) = match encoder {
        "libx264" => (&["film", "animation", "grain", "stillimage", "fastdecode", "zerolatency"], &["baseline", "main", "high"]),
        "libx265" => (&["grain", "animation", "fastdecode", "zerolatency"], &["main", "main10"]),
        "h264_nvenc" => (&["hq", "ll", "ull", "lossless"], &["baseline", "main", "high"]),
        "hevc_nvenc" => (&["hq", "ll", "ull", "lossless"], &["main", "main10"]),
        "av1_nvenc" => (&["hq", "ll", "ull", "lossless"], &[]),
        _ => (&[], &[]),
    };
    let mut out = Vec::new();
    if let Some(tune) = allowed(&preset.tune, tunes) {
        out.push(("-tune", tune));
    }
    let ten_bit = preset.pixel_format == "yuv420p10le";
    // A profile that cannot carry the chosen bit depth is left to the encoder.
    let fits_depth = if ten_bit { preset.profile == "main10" } else { preset.profile != "main10" };
    if let Some(profile) = allowed(&preset.profile, profiles).filter(|_| fits_depth) {
        out.push(("-profile:v", profile));
    }
    if let Some(level) = valid_level(&preset.level).filter(|_| nvenc || encoder == "libx264") {
        // NVENC names whole levels "5", not "5.0".
        out.push(("-level:v", if nvenc { level.trim_end_matches(".0").to_string() } else { level.to_string() }));
    }
    out
}

/// Parses "key=value:key=value", dropping anything that is not a plain option.
fn advanced_options(text: &str) -> Vec<(String, String)> {
    text.split(':')
        .filter_map(|part| {
            let (key, value) = part.trim().split_once('=')?;
            let (key, value) = (key.trim(), value.trim());
            let plain_key = !key.is_empty() && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
            let plain_value = !value.is_empty() && value.chars().all(|c| c.is_ascii_alphanumeric() || "-_.,+".contains(c));
            (plain_key && plain_value).then(|| (key.to_string(), value.to_string()))
        })
        .collect()
}

fn join_options(options: &[(String, String)]) -> String {
    options.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join(":")
}

/// The filter that turns a wide frame into 1080x1920, optionally with the facecam on top.
fn vertical(short: &Short, width: u32, height: u32) -> String {
    let (w, h) = (f64::from(width), f64::from(height));
    let even = |v: f64| ((v / 2.0).floor() as u32).max(8) * 2;
    let window = |tall: u32| {
        let cw = even((h * 1080.0 / f64::from(tall)).min(w));
        let ch = even((f64::from(cw) * f64::from(tall) / 1080.0).min(h));
        let x = ((w - f64::from(cw)).max(0.0) * short.x.clamp(0.0, 1.0)) as u32;
        let y = ((h - f64::from(ch)).max(0.0) / 2.0) as u32;
        format!("crop={cw}:{ch}:{x}:{y},scale=1080:{tall},setsar=1")
    };
    let Some(cam) = short.cam else { return window(1920) };
    let cw = even(cam.w.clamp(0.05, 1.0) * w);
    let ch = even(cam.h.clamp(0.05, 1.0) * h);
    let x = (cam.x.clamp(0.0, 1.0) * w).min(w - f64::from(cw)).max(0.0) as u32;
    let y = (cam.y.clamp(0.0, 1.0) * h).min(h - f64::from(ch)).max(0.0) as u32;
    let top = even((1080.0 * f64::from(ch) / f64::from(cw)).clamp(384.0, 960.0));
    format!(
        "split[sc][sg];[sc]crop={cw}:{ch}:{x}:{y},scale=1080:{top}:force_original_aspect_ratio=increase,crop=1080:{top},setsar=1[st];\
         [sg]{}[sb];[st][sb]vstack",
        window(1920 - top)
    )
}

/// How much of the source's video bitrate a capped encode may use.
const SOURCE_SHARE: f64 = 0.75;

/// Rough size model for constant-quality encodes (the preview sample gives a measured figure).
fn estimate_quality_bitrate(codec: &str, crf: u32, w: u32, h: u32, fps: f64, source: u64) -> f64 {
    let pixels = f64::from(w.max(2)) * f64::from(h.max(2));
    let base = 5_000_000.0 * (pixels / 2_073_600.0).powf(0.8) * (fps.max(1.0) / 30.0).powf(0.6);
    let (factor, reference) = match codec {
        "hevc" => (0.6, 23.0),
        "av1" => (0.5, 30.0),
        _ => (1.0, 23.0),
    };
    let estimate = base * factor * 2f64.powf((reference - f64::from(crf)) / 6.0);
    if source > 0 { estimate.min(source as f64) } else { estimate }
}

struct AudioOut {
    /// Input stream specifier index.
    index: u32,
    /// None = stream copy.
    encode: Option<(String, u32)>,
    estimate_bps: f64,
    channels: Option<u32>,
    sample_rate: Option<u32>,
    filters: Vec<String>,
}

pub fn build_plan(media: &[MediaInfo], job: &TranscodeJob, ctx: &PlanContext) -> Result<Plan, String> {
    if media.is_empty() || media.len() != job.inputs.len() {
        return Err("Job has no readable inputs".into());
    }
    let preset = &job.preset;
    let first = &media[0];
    let ext = output_extension(preset);
    let merging = media.len() > 1;
    let filter_merge = merging && !clips_compatible(media);
    let remux = preset.mode == Mode::Remux;
    let mut warnings = Vec::new();

    let duration: f64 = job.inputs.iter().zip(media).map(|(i, m)| { let (s, e) = clip_range(i, m); e - s }).sum();
    if duration <= 0.05 {
        return Err("The trimmed clip is empty".into());
    }
    let budget_duration = ctx.budget_duration.unwrap_or(duration);
    let trimmed = job.inputs.iter().any(|i| i.trim_start.is_some_and(|v| v > 0.0) || i.trim_end.is_some());

    if filter_merge && remux {
        warn(&mut warnings, "merge_needs_encode", true,
            "These clips differ in codec, resolution, frame rate or audio layout, so merging them needs a re-encode. Pick an encoding preset.");
    }
    if remux && !video_fits(&first.video_codec, ext) {
        warn(&mut warnings, "video_incompatible", true,
            format!("{} video cannot be copied into .{ext}. Choose MKV or an encoding preset.", first.video_codec));
    }
    if remux && trimmed {
        warn(&mut warnings, "keyframe_trim", false, "Stream copy can only cut on keyframes, so the trim may start slightly early.");
    }
    if merging && job.replace_original {
        warn(&mut warnings, "merge_keeps_originals", false, "Originals are always kept when merging.");
    }

    // ---- audio selection -------------------------------------------------
    let mut audio: Vec<AudioOut> = Vec::new();
    let mut incompatible: Vec<String> = Vec::new();
    for track in &first.audio {
        if job.audio_tracks.as_ref().is_some_and(|keep| !keep.contains(&track.index)) {
            continue;
        }
        let source_bps = if track.bitrate > 0 { track.bitrate as f64 } else { 160_000.0 };
        let settings = job.audio_settings.get(&track.index).filter(|_| !remux);
        let channels = settings.map(|s| s.channels).filter(|c| *c > 0);
        let gain = settings.map_or(0.0, |s| s.gain_db);
        let drc = settings.map_or(0.0, |s| s.drc.clamp(0.0, 4.0));
        let sample_rate = settings.map(|s| s.sample_rate).filter(|r| *r > 0);
        let bitrate = settings.map(|s| s.bitrate).filter(|b| *b > 0).unwrap_or(preset.audio_bitrate_kbps);
        let chosen = settings.map(|s| s.codec.as_str()).filter(|c| !c.is_empty() && *c != "default");
        let processed = gain.abs() > 0.05 || drc > 0.0 || sample_rate.is_some() || channels.is_some();
        let plain = |encode: Option<(String, u32)>, estimate_bps: f64| AudioOut {
            index: track.index, encode, estimate_bps, channels, sample_rate, filters: Vec::new(),
        };
        let aac = |kbps: u32| plain(Some(("aac".into(), kbps)), f64::from(kbps) * 1000.0);
        let fits = audio_fits(&track.codec, ext);
        let mut out = if let Some(codec) = chosen.filter(|c| *c != "copy") {
            let name = match codec { "mp3" => "libmp3lame", "opus" => "libopus", "ac3" => "ac3", "eac3" => "eac3", "flac" => "flac", _ => "aac" };
            let allowed = match ext {
                "mp4" => true,
                "mov" => matches!(codec, "aac" | "ac3" | "mp3"),
                _ => true,
            };
            if !allowed {
                warn(&mut warnings, "audio_codec", true, format!("{codec} audio cannot be put in .{ext}. Pick another codec for that track."));
            }
            let kbps = if codec == "flac" { 0 } else { bitrate };
            let mut out = plain(Some((name.into(), kbps)), if kbps == 0 { 900_000.0 } else { f64::from(kbps) * 1000.0 });
            // Each codec has limits of its own.
            if codec == "mp3" && out.channels.unwrap_or(track.channels) > 2 {
                out.channels = Some(2);
            }
            if codec == "opus" {
                out.sample_rate = Some(48_000);
                if out.channels.unwrap_or(track.channels) == 6 {
                    out.filters.push("aformat=channel_layouts=5.1".into());
                }
            }
            if matches!(codec, "mp3" | "ac3" | "eac3") && out.sample_rate.is_some_and(|r| r > 48_000) {
                out.sample_rate = Some(48_000);
            }
            out
        } else if ext == "mov" && preset.video_codec == "prores" && !remux {
            plain(Some(("pcm_s16le".into(), 0)), f64::from(track.channels.max(1)) * 768_000.0)
        } else if chosen == Some("copy") {
            if !fits {
                incompatible.push(track.codec.clone());
            }
            if processed {
                warn(&mut warnings, "copy_untouched", false, "A passed-through track ignores its mixdown, sample rate, gain and compression.");
            }
            AudioOut { index: track.index, encode: None, estimate_bps: source_bps, channels: None, sample_rate: None, filters: Vec::new() }
        } else if preset.audio_mode == "aac" || preset.audio_channels.is_some() || processed {
            aac(bitrate)
        } else if fits {
            plain(None, source_bps)
        } else if preset.audio_mode == "copy" {
            incompatible.push(track.codec.clone());
            plain(None, source_bps)
        } else {
            aac(bitrate)
        };
        if out.encode.is_some() {
            if drc > 0.0 {
                out.filters.push(format!("acompressor=threshold=0.1:ratio={:.1}:attack=20:release=250:makeup={:.1}", 1.0 + drc * 1.5, 1.0 + drc * 0.4));
            }
            if gain.abs() > 0.05 {
                out.filters.push(format!("volume={gain:.1}dB"));
            }
        }
        audio.push(out);
    }
    if !incompatible.is_empty() {
        warn(&mut warnings, "audio_incompatible", true,
            format!("{} audio is not supported in .{ext}. Re-encode just the audio to AAC (video stays untouched).", incompatible.join(", ")));
    }

    // ---- target size budget ---------------------------------------------
    let mut video_kbps = 0.0;
    let mut max_height = preset.max_height;
    if preset.mode == Mode::Target {
        let target = preset.target_size_mb.filter(|v| *v > 0.0).ok_or("Enter a target size in MB")?;
        let total_bps = target * MB * 8.0 * 0.95 / budget_duration;
        let per_track: u32 = if total_bps > 1_000_000.0 { 128 } else if total_bps > 400_000.0 { 96 } else { 48 };
        if audio.len() > 1 && f64::from(per_track) * 1000.0 * audio.len() as f64 > total_bps * 0.3 {
            audio.truncate(1);
            warn(&mut warnings, "audio_dropped", false, "Only the first audio track is kept so the video has enough bits.");
        }
        for a in &mut audio {
            a.encode = Some(("aac".into(), per_track));
            a.sample_rate = None;
            a.estimate_bps = f64::from(per_track) * 1000.0;
        }
        let audio_bps: f64 = audio.iter().map(|a| a.estimate_bps).sum();
        video_kbps = (total_bps - audio_bps) / 1000.0 * ctx.bitrate_scale;
        // A target is a ceiling: never spend more bits than the source has.
        let source_bits: f64 = job.inputs.iter().zip(media).map(|(i, m)| {
            let (s, e) = clip_range(i, m);
            // H.264 needs more bits than newer codecs for the same picture.
            let allowance = if preset.video_codec == "h264" && matches!(m.video_codec.as_str(), "hevc" | "av1" | "vp9") { 1.6 } else { 1.0 };
            m.video_bitrate as f64 * allowance * (e - s)
        }).sum();
        if source_bits > 0.0 {
            video_kbps = video_kbps.min(source_bits / duration / 1000.0);
        }
        if video_kbps < 30.0 {
            warn(&mut warnings, "target_too_small", true,
                format!("{target} MB is too small for {:.0} s of video. Trim the clip or raise the target.", budget_duration));
            video_kbps = 30.0;
        }
        if max_height.is_none() && first.width > 0 {
            let aspect = f64::from(first.width) / f64::from(first.height.max(1));
            let fps = first.fps.clamp(1.0, 120.0);
            let bpp = |h: f64| video_kbps * 1000.0 / (h * h * aspect * fps);
            let mut h = f64::from(first.height);
            for step in [1080.0, 720.0, 540.0, 360.0] {
                if bpp(h) >= 0.04 {
                    break;
                }
                if step < h {
                    h = step;
                }
            }
            if h < f64::from(first.height) {
                max_height = Some(h as u32);
                warn(&mut warnings, "downscaled", false, format!("Scaling to {h:.0}p so the picture stays clean at this size."));
            }
        }
    }

    // ---- subtitles -------------------------------------------------------
    let mut soft: Vec<(u32, String)> = Vec::new();
    let mut burn: Option<&SubtitleTrack> = None;
    if merging {
        if first.subtitles.iter().any(|s| job.subtitles.get(&s.index).map(String::as_str) != Some("off")) {
            warn(&mut warnings, "merge_drops_subs", false, "Subtitles are not carried into merged files.");
        }
    } else {
        for sub in &first.subtitles {
            match job.subtitles.get(&sub.index).map(String::as_str).unwrap_or("soft") {
                "off" => {}
                "burn" if remux => warn(&mut warnings, "burn_needs_encode", true, "Burned-in subtitles need an encoding preset."),
                "burn" if burn.is_some() => warn(&mut warnings, "one_burn", true, "Only one subtitle track can be burned in."),
                "burn" => burn = Some(sub),
                _ => match ext {
                    "mkv" => soft.push((sub.index, if sub.codec == "mov_text" { "srt" } else { "copy" }.into())),
                    _ if sub.bitmap => warn(&mut warnings, "sub_dropped", false,
                        format!("Image subtitle ({}) cannot be embedded in .{ext}. Use MKV to keep it, or burn it in.", sub.codec)),
                    _ => soft.push((sub.index, "mov_text".into())),
                },
            }
        }
    }

    if job.short.is_some() && (remux || merging) {
        warn(&mut warnings, "short_needs_encode", true, "A Short is re-laid out, so pick an encoding preset for it.");
    }

    // ---- video encoder ---------------------------------------------------
    let copy_video = remux;
    let use_hw = preset.use_hardware && preset.video_codec != "prores";
    let (encoder, hardware) = if copy_video {
        ("copy".to_string(), false)
    } else {
        pick_encoder(&preset.video_codec, use_hw, ctx.caps)
    };

    let mut ten_bit = preset.pixel_format == "yuv420p10le";
    if !copy_video && first.hdr && !ten_bit {
        if matches!(preset.video_codec.as_str(), "hevc" | "av1") {
            ten_bit = true;
            warn(&mut warnings, "hdr_10bit", false, "HDR source: encoding in 10-bit to keep the colors.");
        } else if preset.video_codec == "h264" {
            warn(&mut warnings, "hdr_flat", false, "HDR source: H.264 output will look washed out. Use H.265 or AV1.");
        }
    }
    let pix_fmt = if encoder == "prores_ks" {
        "yuv422p10le"
    } else if ten_bit && !encoder.starts_with("h264_") {
        if hardware { "p010le" } else { "yuv420p10le" }
    } else {
        "yuv420p"
    };

    // ---- filters ---------------------------------------------------------
    let mut filters: Vec<String> = Vec::new();
    let mut out_w = first.width;
    let mut out_h = first.height;
    if !copy_video {
        if preset.detelecine {
            filters.push("fieldmatch,yadif=deint=interlaced,decimate".into());
        }
        if preset.deinterlace {
            filters.push(if preset.interlace_detect { "idet,yadif=deint=interlaced" } else { "yadif" }.into());
        }
        match preset.denoise.as_str() {
            "light" => filters.push("hqdn3d=2:1.5:3:3".into()),
            "strong" => filters.push("hqdn3d=6:4:8:8".into()),
            _ => {}
        }
        match preset.deblock.as_str() {
            "light" => filters.push("deblock=filter=weak:block=4".into()),
            "strong" => filters.push("deblock=filter=strong:block=4:alpha=0.12:beta=0.07:gamma=0.06:delta=0.05".into()),
            _ => {}
        }
        match preset.chroma_smooth.as_str() {
            "light" => filters.push("chromanr=thres=20:sizew=5:sizeh=5".into()),
            "strong" => filters.push("chromanr=thres=45:sizew=9:sizeh=9".into()),
            _ => {}
        }
        if burn.is_some_and(|s| !s.bitmap) {
            filters.push("subtitles=burn.ass".into());
        }
        let none = Crop::default();
        let c = if job.short.is_some() { &none } else { &preset.crop };
        if c.top + c.bottom + c.left + c.right > 0 {
            if c.left + c.right + 16 >= first.width || c.top + c.bottom + 16 >= first.height {
                return Err("Crop removes the whole picture".into());
            }
            out_w = (first.width - c.left - c.right) / 2 * 2;
            out_h = (first.height - c.top - c.bottom) / 2 * 2;
            filters.push(format!("crop={out_w}:{out_h}:{}:{}", c.left, c.top));
        }
        let custom = (preset.scale_width.filter(|v| *v >= 16), preset.scale_height.filter(|v| *v >= 16));
        // A custom size wins over the height limit, except when a target size had to shrink the picture.
        let custom = if preset.mode == Mode::Target && max_height.is_some() { (None, None) } else { custom };
        let even = |v: f64| ((v / 2.0).round() as u32).max(8) * 2;
        match max_height {
            _ if job.short.is_some() => {
                filters.push(vertical(job.short.as_ref().unwrap(), out_w, out_h));
                (out_w, out_h) = (1080, 1920);
            }
            _ if custom != (None, None) => {
                let (w, h) = match custom {
                    (Some(w), Some(h)) => (even(f64::from(w)), even(f64::from(h))),
                    (Some(w), None) => (even(f64::from(w)), even(f64::from(out_h) * f64::from(w) / f64::from(out_w.max(1)))),
                    (None, h) => {
                        let h = h.unwrap_or(out_h);
                        (even(f64::from(out_w) * f64::from(h) / f64::from(out_h.max(1))), even(f64::from(h)))
                    }
                };
                (out_w, out_h) = (w.min(8192), h.min(8192));
                filters.push(format!("scale={out_w}:{out_h}"));
            }
            Some(h) if h > 0 && h < out_h => {
                out_w = (f64::from(out_w) * f64::from(h) / f64::from(out_h) / 2.0).round() as u32 * 2;
                out_h = h / 2 * 2;
                filters.push(format!("scale={out_w}:{out_h}"));
            }
            // 4:2:0 encoders reject odd dimensions.
            _ if out_w % 2 == 1 || out_h % 2 == 1 => filters.push("scale=trunc(iw/2)*2:trunc(ih/2)*2".into()),
            _ => {}
        }
        match preset.rotate {
            90 => filters.push("transpose=clock".into()),
            180 => filters.push("hflip,vflip".into()),
            270 => filters.push("transpose=cclock".into()),
            _ => {}
        }
        if matches!(preset.rotate, 90 | 270) {
            std::mem::swap(&mut out_w, &mut out_h);
        }
        if preset.flip {
            filters.push("hflip".into());
        }
        if preset.sharpen {
            filters.push("unsharp=5:5:0.8".into());
        }
        if preset.grayscale {
            filters.push("hue=s=0".into());
        }
        if preset.colorspace != "source" {
            // Untagged video is assumed to follow the usual convention for its size.
            let from = match first.color_space.as_str() {
                "bt709" => "bt709",
                "smpte170m" => "smpte170m",
                "bt470bg" => "bt470bg",
                "bt2020nc" | "bt2020c" => "bt2020",
                _ if first.height >= 720 => "bt709",
                _ => "smpte170m",
            };
            if matches!(preset.colorspace.as_str(), "bt709" | "smpte170m" | "bt2020") && preset.colorspace != from {
                filters.push(format!("colorspace=all={}:iall={from}", preset.colorspace));
            }
        }
        let source_range = if first.color_range == "pc" || first.pix_fmt.starts_with("yuvj") { "pc" } else { "tv" };
        let wanted_range = match preset.color_range.as_str() { "limited" => Some("tv"), "full" => Some("pc"), _ => None };
        if let Some(range) = wanted_range {
            if range != source_range {
                filters.push(format!("scale=in_range={source_range}:out_range={range}"));
            }
        }
        let none = Crop::default();
        let b = if job.short.is_some() { &none } else { &preset.border };
        if b.top + b.bottom + b.left + b.right > 0 {
            let colour = preset.border_color.strip_prefix('#').filter(|c| c.len() == 6 && c.chars().all(|c| c.is_ascii_hexdigit())).unwrap_or("000000");
            let (w, h) = ((out_w + b.left + b.right).div_ceil(2) * 2, (out_h + b.top + b.bottom).div_ceil(2) * 2);
            filters.push(format!("pad={w}:{h}:{}:{}:color=0x{colour}", b.left, b.top));
            (out_w, out_h) = (w, h);
        }
        match preset.par.as_str() {
            "square" => filters.push("scale=trunc(iw*sar/2)*2:ih,setsar=1".into()),
            "custom" if preset.par_num > 0 && preset.par_den > 0 => filters.push(format!("setsar={}/{}", preset.par_num, preset.par_den)),
            _ => {}
        }
        // Without "constant" the rate is only ever lowered; inventing frames would just bloat the file.
        if !preset.constant_fps {
            if let Some(fps) = preset.fps.filter(|f| *f > 0 && f64::from(*f) < first.fps - 0.5) {
                filters.push(format!("fps={fps}"));
            }
        }
    }
    // Set on the output rather than as a filter, so frames can stay on the GPU.
    let constant_rate = (!copy_video && preset.constant_fps)
        .then(|| preset.fps.map(f64::from).unwrap_or(first.fps))
        .filter(|f| *f > 0.0);
    if !copy_video {
        let rate = constant_rate.unwrap_or_else(|| preset.fps.map_or(first.fps, |f| first.fps.min(f64::from(f))));
        if let Some(message) = level_problem(&preset.video_codec, &preset.level, out_w, out_h, rate) {
            warn(&mut warnings, "level_too_low", true, message);
        }
    }

    // ---- audio filters -----------------------------------------------------
    let mut audio_filters: Vec<String> = Vec::new();
    if !remux && preset.normalize_audio {
        audio_filters.push("loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000".into());
    }
    if !remux && preset.volume_db.abs() > 0.05 {
        audio_filters.push(format!("volume={:.1}dB", preset.volume_db));
    }
    if !audio_filters.is_empty() && !filter_merge {
        let aac = preset.audio_bitrate_kbps;
        for a in &mut audio {
            if a.encode.is_none() {
                a.encode = Some(("aac".into(), aac));
            }
        }
    }

    // ---- bitrate ceiling -------------------------------------------------
    // Constant quality alone can turn an efficient source (AV1) into a much bigger H.264 file.
    let cap_bps = (preset.cap_to_source && preset.mode == Mode::Quality && !preset.all_intra && encoder != "prores_ks" && !remux)
        .then(|| {
            let (bits, seconds) = job.inputs.iter().zip(media).fold((0.0, 0.0), |(bits, seconds), (i, m)| {
                let (s, e) = clip_range(i, m);
                (bits + m.video_bitrate as f64 * (e - s), seconds + (e - s))
            });
            bits / f64::max(seconds, 0.001) * SOURCE_SHARE
        })
        .filter(|cap| *cap > 100_000.0);

    // ---- GPU decoding ------------------------------------------------------
    // Decoding on the GPU too is most of the speed. Frames can stay there when nothing touches them.
    let zero_copy = ctx.allow_zero_copy
        && encoder.ends_with("_nvenc")
        && !merging
        && filters.is_empty()
        && burn.is_none()
        && pix_fmt == "yuv420p"
        && matches!(first.pix_fmt.as_str(), "yuv420p" | "yuvj420p" | "nv12");
    let decode: Vec<String> = match (hardware, encoder.rsplit('_').next()) {
        (true, Some("nvenc")) if zero_copy => vec!["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"],
        (true, Some("nvenc")) => vec!["-hwaccel", "cuda"],
        (true, _) => vec!["-hwaccel", "auto"],
        _ => vec![],
    }
    .into_iter()
    .map(String::from)
    .collect();

    // ---- inputs ----------------------------------------------------------
    let mut files = Vec::new();
    let mut input_args: Vec<String> = Vec::new();
    let mut map_args: Vec<String> = Vec::new();
    let mut complex: Option<String> = None;
    let mut audio_codec_args: Vec<String> = Vec::new();

    if filter_merge {
        if !job.audio_settings.is_empty() {
            warn(&mut warnings, "merge_ignores_tracks", false, "Per-track audio settings are not used when merged clips have to be re-encoded.");
        }
        let (w, h) = (first.width / 2 * 2, first.height / 2 * 2);
        let fps = if first.fps > 0.0 { first.fps } else { 30.0 };
        let has_audio = !audio.is_empty() && media.iter().any(|m| !m.audio.is_empty());
        let mut graph = Vec::new();
        let mut pads = String::new();
        for (i, (input, m)) in job.inputs.iter().zip(media).enumerate() {
            input_args.extend(decode.clone());
            input_args.extend(trim_args(input, m));
            input_args.extend(["-i".into(), input.path.clone()]);
            graph.push(format!(
                "[{i}:{}]scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={fps:.3},format={pix_fmt}[v{i}]",
                m.video_index
            ));
            pads.push_str(&format!("[v{i}]"));
            if has_audio {
                let (s, e) = clip_range(input, m);
                let len = e - s;
                match m.audio.first() {
                    Some(a) => graph.push(format!(
                        "[{i}:{}]aresample=48000,aformat=channel_layouts=stereo,apad,atrim=duration={len:.3}[a{i}]", a.index)),
                    None => graph.push(format!("anullsrc=r=48000:cl=stereo,atrim=duration={len:.3}[a{i}]")),
                }
                pads.push_str(&format!("[a{i}]"));
            }
        }
        let joined_audio = if !has_audio { "" } else if audio_filters.is_empty() { "[ca]" } else { "[joined]" };
        graph.push(format!("{pads}concat=n={}:v=1:a={}[cv]{joined_audio}", media.len(), u8::from(has_audio)));
        if has_audio && !audio_filters.is_empty() {
            graph.push(format!("[joined]{}[ca]", audio_filters.join(",")));
        }
        let tail = if filters.is_empty() { "null".into() } else { filters.join(",") };
        graph.push(format!("[cv]{tail}[vout]"));
        complex = Some(graph.join(";"));
        map_args.extend(["-map".into(), "[vout]".into()]);
        if has_audio {
            map_args.extend(["-map".into(), "[ca]".into()]);
            let kbps = audio.first().and_then(|a| a.encode.as_ref()).map(|e| e.1).filter(|k| *k > 0).unwrap_or(preset.audio_bitrate_kbps);
            let codec = if encoder == "prores_ks" { "pcm_s16le" } else { "aac" };
            audio_codec_args.extend(["-c:a".into(), codec.into()]);
            if codec == "aac" {
                audio_codec_args.extend(["-b:a".into(), format!("{kbps}k")]);
            }
        }
    } else {
        if merging {
            let mut list = String::from("ffconcat version 1.0\n");
            for (input, m) in job.inputs.iter().zip(media) {
                let (s, e) = clip_range(input, m);
                list.push_str(&format!("file '{}'\n", input.path.replace('\'', "'\\''")));
                if input.trim_start.is_some() {
                    list.push_str(&format!("inpoint {s:.3}\n"));
                }
                if input.trim_end.is_some() {
                    list.push_str(&format!("outpoint {e:.3}\n"));
                }
            }
            files.push(("concat.txt".to_string(), list));
            input_args.extend(["-f".into(), "concat".into(), "-safe".into(), "0".into(), "-i".into(), "concat.txt".into()]);
        } else {
            input_args.extend(decode.clone());
            input_args.extend(trim_args(&job.inputs[0], first));
            input_args.extend(["-i".into(), job.inputs[0].path.clone()]);
        }
        match burn.filter(|s| s.bitmap) {
            Some(sub) => {
                let mut graph = format!("[0:{}][0:{}]overlay", first.video_index, sub.index);
                if !filters.is_empty() {
                    graph.push(',');
                    graph.push_str(&filters.join(","));
                }
                graph.push_str("[vout]");
                complex = Some(graph);
                map_args.extend(["-map".into(), "[vout]".into()]);
            }
            None => map_args.extend(["-map".into(), format!("0:{}", first.video_index)]),
        }
        for (n, a) in audio.iter().enumerate() {
            map_args.extend(["-map".into(), format!("0:{}", a.index)]);
            match &a.encode {
                None => audio_codec_args.extend([format!("-c:a:{n}"), "copy".into()]),
                Some((codec, kbps)) => {
                    audio_codec_args.extend([format!("-c:a:{n}"), codec.clone()]);
                    if *kbps > 0 {
                        audio_codec_args.extend([format!("-b:a:{n}"), format!("{kbps}k")]);
                    }
                    let chain: Vec<String> = audio_filters.iter().chain(&a.filters).cloned().collect();
                    if !chain.is_empty() {
                        audio_codec_args.extend([format!("-filter:a:{n}"), chain.join(",")]);
                    }
                    if let Some(ch) = a.channels.or(preset.audio_channels) {
                        audio_codec_args.extend([format!("-ac:a:{n}"), ch.to_string()]);
                    }
                    if let Some(rate) = a.sample_rate {
                        audio_codec_args.extend([format!("-ar:a:{n}"), rate.to_string()]);
                    }
                }
            }
        }
        for (n, (index, codec)) in soft.iter().enumerate() {
            map_args.extend(["-map".into(), format!("0:{index}")]);
            audio_codec_args.extend([format!("-c:s:{n}"), codec.clone()]);
        }
        if ext == "mkv" && !merging {
            map_args.extend(["-map".into(), "0:t?".into()]);
            audio_codec_args.extend(["-c:t".into(), "copy".into()]);
        }
    }

    // ---- video codec arguments ------------------------------------------
    let two_pass = !hardware && preset.mode == Mode::Target && matches!(encoder.as_str(), "libx264" | "libx265") && ctx.budget_duration.is_none();
    let video_args = |pass: u8| -> Vec<String> {
        let mut v: Vec<String> = vec!["-c:v".into(), encoder.clone()];
        let mut push = |k: &str, val: String| v.extend([k.to_string(), val]);
        if encoder == "copy" {
            if first.video_codec == "hevc" && ext != "mkv" {
                push("-tag:v", "hvc1".into());
            }
            return v;
        }
        if encoder == "prores_ks" {
            push("-profile:v", "3".into());
        } else {
            let speed = speed_value(&encoder, &preset.speed);
            push(if encoder.ends_with("_amf") { "-quality" } else { "-preset" }, speed);
            if preset.mode == Mode::Target {
                push("-b:v", format!("{video_kbps:.0}k"));
                if encoder.ends_with("_nvenc") {
                    push("-rc", "vbr".into());
                    push("-multipass", "fullres".into());
                }
                // SVT-AV1 rejects a bitrate cap outside CRF mode.
                if !two_pass && encoder != "libsvtav1" {
                    push("-maxrate", format!("{:.0}k", video_kbps * 1.2));
                    push("-bufsize", format!("{:.0}k", video_kbps * 2.0));
                }
            } else {
                let crf = preset.crf.to_string();
                if encoder.ends_with("_nvenc") {
                    // Passed through unchanged, so it means the same as HandBrake's CQ.
                    push("-rc", "vbr".into());
                    push("-cq", preset.crf.min(51).to_string());
                    push("-b:v", "0".into());
                } else if encoder.ends_with("_qsv") {
                    push("-global_quality", crf);
                } else if encoder.ends_with("_amf") {
                    push("-rc", "cqp".into());
                    push("-qp_i", crf.clone());
                    push("-qp_p", crf);
                } else {
                    push("-crf", crf);
                }
                if let Some(cap) = cap_bps {
                    push("-maxrate", format!("{:.0}k", cap / 1000.0));
                    push("-bufsize", format!("{:.0}k", cap / 500.0));
                }
            }
        }
        if preset.all_intra && encoder != "prores_ks" {
            push("-g", "1".into());
        }
        if !zero_copy && (complex.is_none() || !filter_merge) {
            push("-pix_fmt", pix_fmt.into());
        }
        for (key, value) in tuning(&encoder, preset) {
            push(key, value);
        }
        if let Some(range) = match preset.color_range.as_str() { "limited" => Some("tv"), "full" => Some("pc"), _ => None } {
            push("-color_range", range.into());
        }
        if preset.colorspace != "source" {
            push("-colorspace", if preset.colorspace == "bt2020" { "bt2020nc".into() } else { preset.colorspace.clone() });
        }
        if let Some(rate) = constant_rate {
            push("-fps_mode:v", "cfr".into());
            push("-r:v", format!("{rate:.3}"));
        }
        let extra = advanced_options(&preset.advanced);
        match encoder.as_str() {
            "libx264" if !extra.is_empty() => push("-x264-params", join_options(&extra)),
            "libsvtav1" if !extra.is_empty() => push("-svtav1-params", join_options(&extra)),
            e if e.ends_with("_nvenc") => {
                for (key, value) in &extra {
                    v.extend([format!("-{key}:v"), value.clone()]);
                }
            }
            _ => {}
        }
        let mut push = |k: &str, val: String| v.extend([k.to_string(), val]);
        if encoder == "libx265" {
            // A relative stats name (cwd = work dir) avoids "C:" clashing with x265's ':' separator.
            let mut params = "log-level=error".to_string();
            if two_pass {
                params.push_str(&format!(":pass={pass}:stats=x265.log"));
            }
            if let Some(level) = valid_level(&preset.level) {
                params.push_str(&format!(":level-idc={level}"));
            }
            if !extra.is_empty() {
                params.push(':');
                params.push_str(&join_options(&extra));
            }
            push("-x265-params", params);
        } else if two_pass {
            push("-pass:v", pass.to_string());
            push("-passlogfile:v", "x264pass".into());
        }
        if preset.video_codec == "hevc" && ext != "mkv" {
            push("-tag:v", "hvc1".into());
        }
        v
    };

    let base: Vec<String> = ["-hide_banner", "-nostdin", "-y", "-loglevel", "warning"].map(String::from).to_vec();
    let mut steps = Vec::new();
    if let Some(sub) = burn.filter(|s| !s.bitmap) {
        // Extracting first sidesteps filter-path escaping, and the same trim keeps timing aligned.
        let mut args = base.clone();
        args.extend(input_args.clone());
        args.extend(["-map".into(), format!("0:{}", sub.index), "burn.ass".into()]);
        steps.push(Step { args, pass: 0 });
    }

    let passes: u8 = if two_pass { 2 } else { 1 };
    for pass in 1..=passes {
        let mut args = base.clone();
        args.extend(["-progress", "pipe:1", "-nostats"].map(String::from));
        args.extend(input_args.clone());
        if let Some(graph) = &complex {
            args.extend(["-filter_complex".into(), graph.clone()]);
        }
        let first_of_two = two_pass && pass == 1;
        if first_of_two {
            // Analysis pass: video only, discarded output.
            let video_map = map_args.iter().position(|a| a == "-map").map(|i| map_args[i + 1].clone()).unwrap_or_default();
            args.extend(["-map".into(), video_map]);
            if filter_merge && map_args.iter().any(|a| a == "[ca]") {
                args.extend(["-map".into(), "[ca]".into()]);
            }
        } else {
            args.extend(map_args.clone());
        }
        args.extend(video_args(pass));
        if complex.is_none() && !filters.is_empty() {
            args.extend(["-vf".into(), filters.join(",")]);
        }
        if first_of_two {
            args.extend(["-f".into(), "null".into(), "-".into()]);
        } else {
            args.extend(audio_codec_args.clone());
            args.extend(["-map_metadata", "0"].map(String::from));
            if !merging {
                args.extend(["-map_chapters", "0"].map(String::from));
            }
            if ext != "mkv" {
                args.extend(["-movflags", "+faststart"].map(String::from));
            }
            args.push(ctx.output.to_string_lossy().into_owned());
        }
        steps.push(Step { args, pass });
    }

    // ---- size estimate ---------------------------------------------------
    let source_total: u64 = media.iter().map(|m| m.size_bytes).sum();
    let audio_bps: f64 = audio.iter().map(|a| a.estimate_bps).sum();
    let estimated_bytes = match preset.mode {
        Mode::Remux => {
            let kept: f64 = job.inputs.iter().zip(media).map(|(i, m)| {
                let (s, e) = clip_range(i, m);
                m.size_bytes as f64 * (e - s) / m.duration.max(0.001)
            }).sum();
            kept as u64
        }
        Mode::Target => ((video_kbps * 1000.0 + audio_bps) * duration / 8.0) as u64,
        Mode::Quality => {
            let video = if encoder == "prores_ks" {
                220e6 * f64::from(out_w * out_h) / 2_073_600.0 * first.fps.max(1.0) / 30.0
            } else {
                let base = estimate_quality_bitrate(&preset.video_codec, preset.crf, out_w, out_h, first.fps,
                    if preset.all_intra { 0 } else { first.video_bitrate });
                if preset.all_intra { base * 4.0 } else { cap_bps.map_or(base, |cap| base.min(cap)) }
            };
            ((video + audio_bps) * duration / 8.0) as u64
        }
    };

    let ceiling_bytes = cap_bps.map(|cap| ((cap + audio_bps) * duration / 8.0) as u64);

    Ok(Plan { ceiling_bytes, steps, files, passes, duration, estimated_bytes: estimated_bytes.min(if remux { source_total } else { u64::MAX }), encoder, hardware, zero_copy, warnings })
}

/// Bitrate scale for the next attempt when a target-size encode came out too big.
pub fn retry_scale(scale: f64, limit: u64, actual: u64) -> f64 {
    scale * (limit as f64 / actual.max(1) as f64) * 0.93
}

/// A path in `dir` named after `stem` that neither exists nor is reserved: "name.ext", "name (2).ext", ...
pub fn unique_path(dir: &Path, stem: &str, ext: &str, taken: impl Fn(&Path) -> bool) -> PathBuf {
    let mut candidate = dir.join(format!("{stem}.{ext}"));
    let mut n = 2;
    while candidate.exists() || taken(&candidate) {
        candidate = dir.join(format!("{stem} ({n}).{ext}"));
        n += 1;
    }
    candidate
}
