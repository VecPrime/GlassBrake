//! Tools around a single recording: loud moments, stills and a quality check.
use crate::{plan::unique_path, ffmpeg_runner::WorkDir};
use serde::Serialize;
use std::path::Path;
use tauri::AppHandle;
use tauri_plugin_shell::ShellExt;

async fn ffmpeg(app: &AppHandle, args: Vec<String>, dir: Option<&Path>) -> Result<(Vec<u8>, String), String> {
    let mut command = app.shell().sidecar("ffmpeg").map_err(|e| e.to_string())?.args(args);
    if let Some(dir) = dir {
        command = command.current_dir(dir);
    }
    let out = command.output().await.map_err(|e| e.to_string())?;
    let log = String::from_utf8_lossy(&out.stderr).into_owned();
    if !out.status.success() {
        return Err(log.lines().rev().take(3).collect::<Vec<_>>().join("\n"));
    }
    Ok((out.stdout, log))
}

fn words(line: &str) -> Vec<String> {
    line.split_whitespace().map(String::from).collect()
}

/// Times, in seconds, where the sound stands well above the rest of the recording.
pub fn loud_moments(levels: &[(f64, f64)]) -> Vec<f64> {
    const APART: f64 = 20.0;
    let mut sorted: Vec<f64> = levels.iter().map(|l| l.1).filter(|v| v.is_finite()).collect();
    if sorted.is_empty() {
        return Vec::new();
    }
    sorted.sort_by(f64::total_cmp);
    let floor = sorted[sorted.len() / 2] + 6.0;
    let mut peaks: Vec<(f64, f64)> = levels.iter().copied().filter(|l| l.1.is_finite() && l.1 >= floor).collect();
    peaks.sort_by(|a, b| b.1.total_cmp(&a.1));
    let mut found: Vec<f64> = Vec::new();
    for (at, _) in peaks {
        if found.len() < 10 && found.iter().all(|t| (t - at).abs() >= APART) {
            found.push(at);
        }
    }
    found.sort_by(f64::total_cmp);
    found
}

fn parse_levels(text: &str) -> Vec<(f64, f64)> {
    let mut at = 0.0;
    let mut levels = Vec::new();
    for line in text.lines() {
        if let Some((_, t)) = line.split_once("pts_time:") {
            at = t.trim().parse().unwrap_or(at);
        } else if let Some((_, v)) = line.split_once("RMS_level=") {
            levels.push((at, v.trim().parse().unwrap_or(f64::NEG_INFINITY)));
        }
    }
    levels
}

pub async fn highlights(app: &AppHandle, path: &str) -> Result<Vec<f64>, String> {
    let mut args = words("-hide_banner -nostdin -loglevel error -vn -sn -dn -i");
    args.push(path.into());
    args.extend(words("-map 0:a:0 -af aresample=8000,asetnsamples=4000,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=- -f null -"));
    let (out, _) = ffmpeg(app, args, None).await.map_err(|e| format!("Could not read the sound: {e}"))?;
    Ok(loud_moments(&parse_levels(&String::from_utf8_lossy(&out))))
}

/// Saves one full-size frame as a PNG next to the video.
pub async fn save_frame(app: &AppHandle, path: &str, time: f64) -> Result<String, String> {
    let source = Path::new(path);
    let stem = source.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "video".into());
    let out = unique_path(source.parent().unwrap_or(Path::new(".")), &format!("{stem}_frame"), "png", |_| false);
    let mut args = words("-hide_banner -nostdin -loglevel error -n -ss");
    args.extend([format!("{time:.3}"), "-i".into(), path.into()]);
    args.extend(words("-frames:v 1 -update 1"));
    args.push(out.to_string_lossy().into_owned());
    ffmpeg(app, args, None).await?;
    if out.exists() { Ok(out.to_string_lossy().into_owned()) } else { Err("No picture at that point".into()) }
}

#[derive(Debug, Serialize)]
pub struct Score {
    /// vmaf (0 to 100) or ssim (0 to 1)
    pub kind: &'static str,
    pub value: f64,
}

/// Compares short stretches of a finished copy with the same moments of its source.
pub async fn quality(app: &AppHandle, source: &str, output: &str, offset: f64, duration: f64, width: u32, height: u32) -> Result<Score, String> {
    let dir = WorkDir::new()?;
    let spots: Vec<f64> = if duration <= 12.0 { vec![0.0] } else { [0.2, 0.5, 0.8].iter().map(|f| duration * f).collect() };
    let length = if duration <= 12.0 { duration } else { 3.0 };
    let prep = format!("fps=30,scale={}:{}:flags=bicubic,format=yuv420p,settb=AVTB,setpts=PTS-STARTPTS", width / 2 * 2, height / 2 * 2);
    for (kind, filter, mark) in [("vmaf", "libvmaf=n_threads=4", "VMAF score:"), ("ssim", "ssim", " All:")] {
        let mut values = Vec::new();
        for spot in &spots {
            let mut args = words("-hide_banner -nostdin -ss");
            args.extend([format!("{spot:.3}"), "-t".into(), format!("{length:.3}"), "-i".into(), output.into()]);
            args.extend(["-ss".into(), format!("{:.3}", offset + spot), "-t".into(), format!("{length:.3}"), "-i".into(), source.into()]);
            args.extend(["-lavfi".into(), format!("[0:v]{prep}[d];[1:v]{prep}[r];[d][r]{filter}")]);
            args.extend(words("-an -sn -f null -"));
            let Ok((_, log)) = ffmpeg(app, args, Some(&dir.0)).await else { break };
            let value = log.rsplit_once(mark).and_then(|(_, rest)| rest.split_whitespace().next()?.parse::<f64>().ok());
            values.extend(value);
        }
        if values.len() == spots.len() {
            return Ok(Score { kind, value: values.iter().sum::<f64>() / values.len() as f64 });
        }
    }
    Err("The two files could not be compared".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_separate_loud_moments() {
        let text: String = (0..200).map(|n| {
            let level = match n { 40 => "-8", 41 => "-9", 150 => "-12", 7 => "-inf", _ => "-30" };
            format!("frame:{n} pts:0 pts_time:{n}\nlavfi.astats.Overall.RMS_level={level}\n")
        }).collect();
        assert_eq!(loud_moments(&parse_levels(&text)), vec![40.0, 150.0]);
    }
}
