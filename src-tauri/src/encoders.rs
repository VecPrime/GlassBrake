//! Hardware encoder detection. An encoder counts only if a tiny test encode succeeds.
use crate::models::HardwareCapabilities;
use tauri::AppHandle;
use tauri_plugin_shell::ShellExt;

const HARDWARE: &[&str] = &[
    "h264_nvenc", "hevc_nvenc", "av1_nvenc", "h264_amf", "hevc_amf", "av1_amf", "h264_qsv", "hevc_qsv", "av1_qsv",
];
const SOFTWARE: &[&str] = &["libx264", "libx265", "libsvtav1", "prores_ks"];

async fn run(app: &AppHandle, args: &[&str]) -> Option<(bool, String)> {
    let cmd = app.shell().sidecar("ffmpeg").ok()?.args(args);
    let out = tokio::time::timeout(std::time::Duration::from_secs(15), cmd.output()).await.ok()?.ok()?;
    let text = if out.status.success() { &out.stdout } else { &out.stderr };
    Some((out.status.success(), String::from_utf8_lossy(text).into_owned()))
}

pub async fn detect(app: &AppHandle) -> Result<HardwareCapabilities, String> {
    let (_, list) = run(app, &["-hide_banner", "-encoders"])
        .await
        .ok_or("Could not run the bundled ffmpeg. See the README for sidecar setup.")?;
    let listed = |name: &str| list.lines().any(|l| l.split_whitespace().nth(1) == Some(name));
    let mut caps = HardwareCapabilities {
        software: SOFTWARE.iter().filter(|e| listed(e)).map(|e| e.to_string()).collect(),
        ..Default::default()
    };
    caps.gpus = tauri::async_runtime::spawn_blocking(crate::system::gpu_names).await.unwrap_or_default();
    let mut failures: Vec<(&str, String)> = Vec::new();
    for enc in HARDWARE.iter().filter(|e| listed(e)) {
        let args = [
            "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=black:s=640x360:r=30", "-frames:v", "5",
            "-pix_fmt", "yuv420p", "-c:v", enc, "-f", "null", "-",
        ];
        match run(app, &args).await {
            Some((true, _)) => caps.hardware.push(enc.to_string()),
            Some((false, error)) => failures.push((enc, error)),
            None => failures.push((enc, "The test encode timed out.".into())),
        }
    }
    let has = |suffix: &str| caps.hardware.iter().any(|e| e.ends_with(suffix));
    caps.label = if has("_nvenc") {
        "NVIDIA NVENC"
    } else if has("_amf") {
        "AMD AMF"
    } else if has("_qsv") {
        "Intel Quick Sync"
    } else {
        "CPU only"
    }
    .into();
    if caps.hardware.is_empty() {
        caps.problem = explain(&caps.gpus, &failures);
    }
    Ok(caps)
}

/// Turns the failed test of the installed card's encoder into something a person can act on.
fn explain(gpus: &[String], failures: &[(&str, String)]) -> Option<String> {
    let names = gpus.join(" ").to_lowercase();
    let (vendor, suffix) = if names.contains("nvidia") {
        ("NVIDIA", "_nvenc")
    } else if names.contains("amd") || names.contains("radeon") {
        ("AMD", "_amf")
    } else if names.contains("intel") {
        ("Intel", "_qsv")
    } else {
        return None;
    };
    let error = failures.iter().find(|(e, _)| e.ends_with(suffix)).map(|(_, m)| m.trim())?;
    let detail = error.lines().find(|l| l.contains("driver") || l.contains("API")).or_else(|| error.lines().next()).unwrap_or("");
    Some(format!("Your {vendor} encoder did not start. Updating the graphics driver usually fixes this. ({detail})"))
}
