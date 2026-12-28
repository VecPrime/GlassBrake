//! Hardware encoder detection. An encoder counts only if a tiny test encode succeeds.
use crate::models::HardwareCapabilities;
use tauri::AppHandle;
use tauri_plugin_shell::ShellExt;

const HARDWARE: &[&str] = &["h264_nvenc", "hevc_nvenc", "av1_nvenc", "h264_qsv", "hevc_qsv", "h264_amf", "hevc_amf"];
const SOFTWARE: &[&str] = &["libx264", "libx265", "libsvtav1", "prores_ks"];

async fn run(app: &AppHandle, args: &[&str]) -> Option<(bool, String)> {
    let cmd = app.shell().sidecar("ffmpeg").ok()?.args(args);
    let out = tokio::time::timeout(std::time::Duration::from_secs(15), cmd.output()).await.ok()?.ok()?;
    Some((out.status.success(), String::from_utf8_lossy(&out.stdout).into_owned()))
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
    for enc in HARDWARE.iter().filter(|e| listed(e)) {
        let args = [
            "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=black:s=256x256:r=30", "-frames:v", "5",
            "-pix_fmt", "yuv420p", "-c:v", enc, "-f", "null", "-",
        ];
        if run(app, &args).await.is_some_and(|(ok, _)| ok) {
            caps.hardware.push(enc.to_string());
        }
    }
    let has = |suffix: &str| caps.hardware.iter().any(|e| e.ends_with(suffix));
    caps.label = if has("_nvenc") {
        "NVENC Ready"
    } else if has("_qsv") {
        "Quick Sync Ready"
    } else if has("_amf") {
        "AMD AMF Ready"
    } else {
        "CPU Encoding"
    }
    .into();
    Ok(caps)
}
