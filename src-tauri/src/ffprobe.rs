//! Media probing, folder scanning and the bloat heuristic.
use crate::models::*;
use serde_json::Value;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::SystemTime,
};
use tauri::AppHandle;
use tauri_plugin_shell::ShellExt;
use tokio::{sync::Semaphore, task::JoinSet};

pub const VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "mkv", "mov", "avi", "wmv", "flv", "webm", "m4v", "mpg", "mpeg", "ts", "m2ts", "mts", "3gp", "vob", "ogv",
];

type CacheKey = (String, u64, Option<SystemTime>);

#[derive(Default)]
pub struct ProbeCache(Mutex<HashMap<CacheKey, MediaInfo>>);

pub fn is_video(path: &Path) -> bool {
    let ext_ok = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| VIDEO_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()));
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    ext_ok && !name.contains(".part.")
}

/// Expands folders (recursively, without following links) into a sorted list of video files.
pub fn collect_videos(paths: &[String]) -> Vec<PathBuf> {
    fn walk(dir: &Path, depth: u8, out: &mut Vec<PathBuf>) {
        if depth > 12 {
            return;
        }
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else { continue };
            let path = entry.path();
            if kind.is_dir() {
                walk(&path, depth + 1, out);
            } else if kind.is_file() && is_video(&path) {
                out.push(path);
            }
        }
    }
    let mut out = Vec::new();
    for p in paths {
        let path = PathBuf::from(p);
        if path.is_dir() {
            let start = out.len();
            walk(&path, 0, &mut out);
            out[start..].sort();
        } else if path.is_file() && is_video(&path) {
            out.push(path);
        }
    }
    out
}

fn num(v: &Value) -> f64 {
    v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse().ok())).unwrap_or(0.0)
}

fn text(v: &Value) -> String {
    v.as_str().unwrap_or("").to_string()
}

fn ratio(v: &Value) -> f64 {
    let s = v.as_str().unwrap_or("");
    let mut it = s.split('/');
    let n: f64 = it.next().and_then(|x| x.parse().ok()).unwrap_or(0.0);
    let d: f64 = it.next().and_then(|x| x.parse().ok()).unwrap_or(1.0);
    if d > 0.0 { n / d } else { 0.0 }
}

/// Compares the source video bitrate with what a good encode at this resolution/FPS needs.
/// `codec_factor` is how many bits the source codec needs relative to H.264.
pub fn bloat_score(codec: &str, width: u32, height: u32, fps: f64, video_bitrate: u64) -> (Bloat, f64) {
    if width == 0 || height == 0 || video_bitrate == 0 {
        return (Bloat::Average, 1.0);
    }
    let pixels = f64::from(width) * f64::from(height);
    let fps = if fps > 0.0 { fps } else { 30.0 };
    // ~5 Mbps for 1080p30 H.264; larger frames need fewer bits per pixel, and
    // doubling the frame rate costs much less than double the bitrate.
    let h264_ref = 5_000_000.0 * (pixels / 2_073_600.0).powf(0.8) * (fps / 30.0).powf(0.6);
    let codec_factor = match codec {
        "hevc" | "vp9" => 0.65,
        "av1" => 0.55,
        "mpeg2video" => 1.6,
        "mpeg4" | "msmpeg4v3" | "wmv3" => 1.3,
        _ => 1.0,
    };
    let r = video_bitrate as f64 / (h264_ref * codec_factor);
    let class = if r >= 2.0 {
        Bloat::Bloated
    } else if r >= 1.15 {
        Bloat::Average
    } else {
        Bloat::Efficient
    };
    (class, r)
}

pub fn parse_probe(path: &str, size_on_disk: u64, json: &[u8]) -> Result<MediaInfo, String> {
    let root: Value = serde_json::from_slice(json).map_err(|e| format!("Unreadable ffprobe output: {e}"))?;
    let streams = root["streams"].as_array().cloned().unwrap_or_default();
    let video = streams
        .iter()
        .find(|s| s["codec_type"] == "video" && num(&s["disposition"]["attached_pic"]) == 0.0)
        .ok_or("No video stream found")?;

    let mut info = MediaInfo {
        path: path.to_string(),
        file_name: Path::new(path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        duration: num(&root["format"]["duration"]),
        width: num(&video["width"]) as u32,
        height: num(&video["height"]) as u32,
        fps: ratio(&video["avg_frame_rate"]),
        video_index: num(&video["index"]) as u32,
        video_codec: text(&video["codec_name"]),
        pix_fmt: text(&video["pix_fmt"]),
        hdr: matches!(video["color_transfer"].as_str(), Some("smpte2084" | "arib-std-b67")),
        color_space: text(&video["color_space"]),
        color_range: text(&video["color_range"]),
        size_bytes: size_on_disk,
        ..Default::default()
    };
    if info.fps <= 0.0 || info.fps > 1000.0 {
        info.fps = ratio(&video["r_frame_rate"]);
    }

    for s in &streams {
        let index = num(&s["index"]) as u32;
        let codec = text(&s["codec_name"]);
        let language = text(&s["tags"]["language"]);
        let title = text(&s["tags"]["title"]);
        match s["codec_type"].as_str() {
            Some("audio") => {
                let mut bitrate = num(&s["bit_rate"]) as u64;
                if bitrate == 0 {
                    bitrate = num(&s["tags"]["BPS"]) as u64;
                }
                info.audio.push(AudioTrack {
                    index,
                    channels: num(&s["channels"]) as u32,
                    sample_rate: num(&s["sample_rate"]) as u32,
                    codec,
                    bitrate,
                    language,
                    title,
                });
            }
            Some("subtitle") => {
                let bitmap = matches!(codec.as_str(), "hdmv_pgs_subtitle" | "dvd_subtitle" | "dvb_subtitle" | "xsub");
                info.subtitles.push(SubtitleTrack { index, codec, language, title, bitmap });
            }
            _ => {}
        }
    }

    if info.duration > 0.0 {
        let total = size_on_disk as f64 * 8.0 / info.duration;
        info.mbps = total / 1e6;
        info.mb_per_min = size_on_disk as f64 / 1e6 / (info.duration / 60.0);
        info.video_bitrate = num(&video["bit_rate"]) as u64;
        if info.video_bitrate == 0 {
            let audio: f64 = info.audio.iter().map(|a| if a.bitrate > 0 { a.bitrate as f64 } else { 160_000.0 }).sum();
            info.video_bitrate = (total - audio).max(total * 0.5) as u64;
        }
    }
    (info.bloat, info.bloat_ratio) =
        bloat_score(&info.video_codec, info.width, info.height, info.fps, info.video_bitrate);
    Ok(info)
}

pub async fn probe_one(app: &AppHandle, cache: &ProbeCache, path: &str) -> Result<MediaInfo, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("{path}: {e}"))?;
    let key = (path.to_string(), meta.len(), meta.modified().ok());
    if let Some(hit) = cache.0.lock().unwrap().get(&key) {
        return Ok(hit.clone());
    }
    let output = app
        .shell()
        .sidecar("ffprobe")
        .map_err(|e| format!("ffprobe sidecar missing: {e}"))?
        .args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams", path])
        .output()
        .await
        .map_err(|e| format!("Could not run ffprobe: {e}"))?;
    if !output.status.success() {
        return Err(format!("{path}: {}", String::from_utf8_lossy(&output.stderr).trim()));
    }
    let info = parse_probe(path, meta.len(), &output.stdout)?;
    cache.0.lock().unwrap().insert(key, info.clone());
    Ok(info)
}

/// Probes up to four files at once, keeping the input order. Unreadable files are skipped.
pub async fn probe_many(app: &AppHandle, cache: Arc<ProbeCache>, files: Vec<PathBuf>) -> Vec<MediaInfo> {
    let limit = Arc::new(Semaphore::new(4));
    let mut set = JoinSet::new();
    for (i, file) in files.into_iter().enumerate() {
        let (app, cache, limit) = (app.clone(), cache.clone(), limit.clone());
        set.spawn(async move {
            let _permit = limit.acquire_owned().await;
            (i, probe_one(&app, &cache, &file.to_string_lossy()).await)
        });
    }
    let mut out = Vec::new();
    while let Some(res) = set.join_next().await {
        if let Ok((i, Ok(info))) = res {
            out.push((i, info));
        }
    }
    out.sort_by_key(|(i, _)| *i);
    out.into_iter().map(|(_, m)| m).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_bloat() {
        assert_eq!(bloat_score("h264", 1920, 1080, 60.0, 50_000_000).0, Bloat::Bloated);
        assert_eq!(bloat_score("h264", 1920, 1080, 30.0, 8_000_000).0, Bloat::Average);
        assert_eq!(bloat_score("hevc", 1920, 1080, 30.0, 2_500_000).0, Bloat::Efficient);
        assert_eq!(bloat_score("prores", 1920, 1080, 30.0, 180_000_000).0, Bloat::Bloated);
    }
}
