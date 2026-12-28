//! Runs every planned command line against a real `ffmpeg` on PATH.
use glassbrake_lib::{ffprobe::parse_probe, models::*, plan::*};
use std::{collections::HashMap, path::*, process::Command};

fn ff(dir: &Path, args: &[&str]) {
    let out = Command::new("ffmpeg").args(["-hide_banner", "-loglevel", "error", "-y"]).args(args).current_dir(dir).output().unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
}

fn probe(path: &Path) -> MediaInfo {
    let out = Command::new("ffprobe")
        .args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams"])
        .arg(path).output().unwrap();
    parse_probe(&path.to_string_lossy(), std::fs::metadata(path).unwrap().len(), &out.stdout).unwrap()
}

fn job(inputs: &[&MediaInfo], preset: PresetConfig) -> TranscodeJob {
    TranscodeJob {
        short: None,
        id: uuid::Uuid::new_v4().to_string(),
        inputs: inputs.iter().map(|m| JobInput { path: m.path.clone(), trim_start: None, trim_end: None }).collect(),
        preset, audio_tracks: None, audio_settings: HashMap::new(), subtitles: HashMap::new(), output_dir: None, replace_original: false, name_template: None,
    }
}

fn run(dir: &Path, name: &str, media: &[&MediaInfo], job: &TranscodeJob) -> MediaInfo {
    run_scaled(dir, name, media, job, 1.0)
}

fn run_scaled(dir: &Path, name: &str, media: &[&MediaInfo], job: &TranscodeJob, scale: f64) -> MediaInfo {
    let refs = media;
    let media: Vec<MediaInfo> = media.iter().map(|m| (*m).clone()).collect();
    let caps = HardwareCapabilities::default();
    let out = dir.join(format!("{name}.{}", output_extension(&job.preset)));
    let ctx = PlanContext { caps: &caps, output: out.clone(), bitrate_scale: scale, budget_duration: None, allow_zero_copy: true };
    let plan = build_plan(&media, job, &ctx).unwrap();
    assert!(plan.blocking().is_none(), "{name}: {:?}", plan.warnings);
    let work = dir.join(format!("work-{name}"));
    std::fs::create_dir_all(&work).unwrap();
    for (file, text) in &plan.files {
        std::fs::write(work.join(file), text).unwrap();
    }
    for step in &plan.steps {
        let out = Command::new("ffmpeg").args(&step.args).current_dir(&work).output().unwrap();
        assert!(out.status.success(), "{name}: {:?}\n{}", step.args, String::from_utf8_lossy(&out.stderr));
    }
    let info = probe(&out);
    assert!((info.duration - plan.duration).abs() < 1.2, "{name}: {} vs {}", info.duration, plan.duration);
    if let Some(limit) = job.preset.target_size_mb.filter(|_| job.preset.mode == Mode::Target).map(|m| (m * MB) as u64) {
        if info.size_bytes > limit {
            println!("retry {name}: {} > {limit}", info.size_bytes);
            std::fs::remove_dir_all(&work).unwrap();
            assert!(scale > 0.5, "{name} never got under the limit");
            return run_scaled(dir, name, refs, job, retry_scale(scale, limit, info.size_bytes));
        }
    }
    println!("ok {name}: {} {}x{} {:.2}s {} bytes, audio {:?}, subs {}", info.video_codec, info.width, info.height,
        info.duration, info.size_bytes, info.audio.iter().map(|a| &a.codec).collect::<Vec<_>>(), info.subtitles.len());
    info
}

#[test]
fn every_mode_produces_a_valid_file() {
    let dir = std::env::temp_dir().join(format!("gb-test {}'q", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("s.srt"), "1\n00:00:01,000 --> 00:00:05,000\nHello\n").unwrap();
    ff(&dir, &["-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=8", "-f", "lavfi", "-i", "sine=d=8", "-i", "s.srt",
        "-map", "0", "-map", "1", "-map", "2", "-c:v", "libx264", "-preset", "ultrafast", "-b:v", "20M", "-c:a", "flac", "-c:s", "srt", "it's a.mkv"]);
    ff(&dir, &["-f", "lavfi", "-i", "testsrc=s=640x481:r=25:d=3", "-c:v", "mpeg4", "b.avi"]);
    let a = probe(&dir.join("it's a.mkv"));
    let b = probe(&dir.join("b.avi"));
    let base = PresetConfig { speed: "veryfast".into(), ..Default::default() };

    // Remux to MP4 warns about FLAC, then succeeds once only the audio is re-encoded.
    let strict = PresetConfig { mode: Mode::Remux, audio_mode: "copy".into(), ..base.clone() };
    let caps = HardwareCapabilities::default();
    let ctx = PlanContext { caps: &caps, output: dir.join("x.mp4"), bitrate_scale: 1.0, budget_duration: None, allow_zero_copy: true };
    let plan = build_plan(std::slice::from_ref(&a), &job(&[&a], strict.clone()), &ctx).unwrap();
    assert_eq!(plan.blocking().unwrap().code, "audio_incompatible");
    let out = run(&dir, "remux", &[&a], &job(&[&a], PresetConfig { audio_mode: "auto".into(), ..strict.clone() }));
    assert_eq!((out.video_codec.as_str(), out.audio[0].codec.as_str(), out.subtitles.len()), ("h264", "aac", 1));
    run(&dir, "remux-mkv", &[&a], &job(&[&a], PresetConfig { container: "mkv".into(), ..strict.clone() }));

    for codec in ["h264", "hevc", "av1", "prores"] {
        run(&dir, codec, &[&a], &job(&[&a], PresetConfig { video_codec: codec.into(), ..base.clone() }));
    }
    run(&dir, "ten-bit-crop", &[&a], &job(&[&a], PresetConfig {
        pixel_format: "yuv420p10le".into(), max_height: Some(360), deinterlace: true,
        crop: Crop { top: 10, bottom: 10, left: 0, right: 0 }, audio_channels: Some(1), ..base.clone() }));
    run(&dir, "odd-size", &[&b], &job(&[&b], base.clone()));
    let mut all_intra = job(&[&a], PresetConfig { video_codec: "h264".into(), all_intra: true, container: "mov".into(), ..base.clone() });
    all_intra.inputs[0].trim_start = Some(2.0);
    all_intra.inputs[0].trim_end = Some(5.0);
    run(&dir, "trim-intra", &[&a], &all_intra);

    let mut burn = job(&[&a], base.clone());
    burn.subtitles.insert(a.subtitles[0].index, "burn".into());
    burn.inputs[0].trim_start = Some(1.0);
    assert_eq!(run(&dir, "burn", &[&a], &burn).subtitles.len(), 0);

    for codec in ["h264", "hevc", "av1"] {
        let preset = PresetConfig { mode: Mode::Target, video_codec: codec.into(), target_size_mb: Some(1.0), ..base.clone() };
        let out = run(&dir, &format!("target-{codec}"), &[&a], &job(&[&a], preset));
        assert!(out.size_bytes <= 1_000_000, "{codec} overshot: {}", out.size_bytes);
    }

    // Every filter at once, plus loudness and volume on the audio.
    let all = PresetConfig { denoise: "light".into(), sharpen: true, grayscale: true, rotate: 90, flip: true,
        fps: Some(24), normalize_audio: true, volume_db: 3.0, ..base.clone() };
    let out = run(&dir, "filters", &[&a], &job(&[&a], all.clone()));
    assert_eq!((out.width, out.height, out.fps.round() as u32), (720, 1280, 24));
    run(&dir, "merge-filters", &[&a, &b], &job(&[&a, &b], all));

    // The rest of HandBrake's picture options, each of which must produce a playable file.
    let extras = PresetConfig { video_codec: "h264".into(), detelecine: false, deinterlace: true, interlace_detect: true,
        deblock: "strong".into(), chroma_smooth: "light".into(), colorspace: "smpte170m".into(), color_range: "full".into(),
        tune: "film".into(), profile: "high".into(), level: "4.0".into(), advanced: "keyint=60:bframes=2".into(),
        par: "custom".into(), par_num: 4, par_den: 3, scale_width: Some(640), border: Crop { top: 8, bottom: 8, left: 16, right: 16 },
        border_color: "#ff8800".into(), constant_fps: true, fps: Some(60), ..base.clone() };
    let out = run(&dir, "extras", &[&a], &job(&[&a], extras));
    assert_eq!((out.width, out.height, out.fps.round() as u32), (672, 376, 60));
    run(&dir, "detelecine", &[&a], &job(&[&a], PresetConfig { detelecine: true, par: "square".into(), ..base.clone() }));
    for (codec, level) in [("hevc", "4.0"), ("av1", "")] {
        run(&dir, &format!("adv-{codec}"), &[&a], &job(&[&a], PresetConfig {
            video_codec: codec.into(), level: level.into(), advanced: "keyint=60".into(), ..base.clone() }));
    }
    let low = PresetConfig { video_codec: "h264".into(), level: "3.0".into(), ..base.clone() };
    let plan = build_plan(std::slice::from_ref(&a), &job(&[&a], low), &ctx).unwrap();
    assert_eq!(plan.blocking().unwrap().code, "level_too_low");

    // Per-track audio: codec, mixdown, sample rate, gain and compression.
    for (codec, ext, expected) in [("opus", "mp4", "opus"), ("mp3", "mp4", "mp3"), ("ac3", "mkv", "ac3"), ("flac", "mkv", "flac"), ("default", "mp4", "aac")] {
        let mut tracks = job(&[&a], PresetConfig { container: ext.into(), ..base.clone() });
        tracks.audio_settings.insert(a.audio[0].index, TrackSettings {
            codec: codec.into(), bitrate: 96, channels: 2, sample_rate: 44_100, gain_db: -3.0, drc: 2.0 });
        let out = run(&dir, &format!("track-{codec}"), &[&a], &tracks);
        assert_eq!((out.audio[0].codec.as_str(), out.audio[0].channels), (expected, 2));
    }

    // With an NVIDIA encoder available the frames must be decoded on the GPU too.
    let nvidia = HardwareCapabilities { hardware: vec!["hevc_nvenc".into(), "h264_nvenc".into()], ..Default::default() };
    let gpu_ctx = PlanContext { caps: &nvidia, output: dir.join("g.mp4"), bitrate_scale: 1.0, budget_duration: None, allow_zero_copy: true };
    for preset in [base.clone(), PresetConfig { mode: Mode::Target, video_codec: "h264".into(), target_size_mb: Some(5.0), ..base.clone() }] {
        let plan = build_plan(std::slice::from_ref(&a), &job(&[&a], preset), &gpu_ctx).unwrap();
        let args = plan.steps.last().unwrap().args.join(" ");
        assert!(plan.hardware && plan.zero_copy && plan.passes == 1, "{args}");
        assert!(args.contains("-hwaccel cuda -hwaccel_output_format cuda -i") && !args.contains("-pix_fmt"), "{args}");
    }
    // Constant frame rate must not push frames off the GPU, and CQ is passed through as typed.
    let dkay = PresetConfig { video_codec: "h264".into(), crf: 20, speed: "slow".into(), constant_fps: true, fps: Some(60), ..base.clone() };
    let plan = build_plan(std::slice::from_ref(&a), &job(&[&a], dkay), &gpu_ctx).unwrap();
    let args = plan.steps.last().unwrap().args.join(" ");
    assert!(plan.zero_copy && args.contains("-preset p6") && args.contains("-cq 20") && args.contains("-fps_mode:v cfr -r:v 60.000"), "{args}");
    let scaled = PresetConfig { max_height: Some(360), ..base.clone() };
    let plan = build_plan(std::slice::from_ref(&a), &job(&[&a], scaled), &gpu_ctx).unwrap();
    assert!(plan.hardware && !plan.zero_copy);

    // Identical clips use the concat demuxer (stream copy); different ones go through the filter graph.
    let mut same = job(&[&a, &a], PresetConfig { container: "mkv".into(), ..strict.clone() });
    same.inputs[1].trim_end = Some(4.0);
    run(&dir, "merge-copy", &[&a, &a], &same);
    run(&dir, "merge-mixed", &[&a, &b], &job(&[&a, &b], base.clone()));
    run(&dir, "merge-mixed-target", &[&a, &b], &job(&[&a, &b], PresetConfig {
        mode: Mode::Target, video_codec: "h264".into(), target_size_mb: Some(2.0), ..base.clone() }));

    // Shorts: a plain 9:16 window, and the facecam stacked on top of it.
    let layouts = [None, Some(Frac { x: 0.7, y: 0.6, w: 0.3, h: 0.4 })];
    for (n, cam) in layouts.into_iter().enumerate() {
        let mut short = job(&[&a], PresetConfig { video_codec: "h264".into(), ..base.clone() });
        short.short = Some(Short { x: 0.5, cam });
        let out = run(&dir, &format!("short-{n}"), &[&a], &short);
        assert_eq!((out.width, out.height), (1080, 1920));
    }

    std::fs::remove_dir_all(&dir).unwrap();
}
