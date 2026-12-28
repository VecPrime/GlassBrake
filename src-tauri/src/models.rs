use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AudioTrack {
    pub index: u32,
    pub codec: String,
    pub channels: u32,
    pub sample_rate: u32,
    pub bitrate: u64,
    pub language: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleTrack {
    pub index: u32,
    pub codec: String,
    pub language: String,
    pub title: String,
    /// PGS / VobSub are pictures: they cannot be converted to text.
    pub bitmap: bool,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Default)]
#[serde(rename_all = "lowercase")]
pub enum Bloat {
    Bloated,
    #[default]
    Average,
    Efficient,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    pub path: String,
    pub file_name: String,
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub video_index: u32,
    pub video_codec: String,
    pub pix_fmt: String,
    pub hdr: bool,
    /// e.g. bt709. Empty when the file does not say.
    pub color_space: String,
    /// tv (limited) or pc (full).
    pub color_range: String,
    pub size_bytes: u64,
    /// Video stream bits per second (estimated from the file size when the container omits it).
    pub video_bitrate: u64,
    pub mbps: f64,
    pub mb_per_min: f64,
    pub audio: Vec<AudioTrack>,
    pub subtitles: Vec<SubtitleTrack>,
    pub bloat: Bloat,
    /// How many times larger the video stream is than a good HEVC-era encode would need.
    pub bloat_ratio: f64,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Crop {
    pub top: u32,
    pub bottom: u32,
    pub left: u32,
    pub right: u32,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Default)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Remux,
    #[default]
    Quality,
    Target,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PresetConfig {
    pub id: String,
    pub mode: Mode,
    /// copy | h264 | hevc | av1 | prores
    pub video_codec: String,
    /// mp4 | mkv | mov
    pub container: String,
    pub crf: u32,
    /// veryfast | fast | medium | slow | slower
    pub speed: String,
    pub pixel_format: String,
    pub use_hardware: bool,
    pub deinterlace: bool,
    pub max_height: Option<u32>,
    pub crop: Crop,
    /// auto (copy if compatible, else AAC) | copy | aac
    pub audio_mode: String,
    pub audio_bitrate_kbps: u32,
    pub audio_channels: Option<u32>,
    pub target_size_mb: Option<f64>,
    pub all_intra: bool,
    /// Frames per second cap. None keeps the source rate.
    pub fps: Option<u32>,
    /// off | light | strong
    pub denoise: String,
    pub sharpen: bool,
    pub grayscale: bool,
    /// 0 | 90 | 180 | 270 degrees clockwise.
    pub rotate: u32,
    pub flip: bool,
    pub volume_db: f64,
    pub normalize_audio: bool,
    /// Force an evenly spaced output frame rate (`fps`, or the source rate).
    pub constant_fps: bool,
    /// Find and remove black bars before encoding.
    pub auto_crop: bool,
    pub detelecine: bool,
    /// Deinterlace only the frames that are detected as interlaced.
    pub interlace_detect: bool,
    /// off | light | strong
    pub deblock: String,
    /// off | light | strong
    pub chroma_smooth: String,
    /// source | bt709 | smpte170m | bt2020
    pub colorspace: String,
    /// source | limited | full
    pub color_range: String,
    /// Encoder tune, profile and level. Empty means automatic.
    pub tune: String,
    pub profile: String,
    pub level: String,
    /// Extra encoder options as "key=value:key=value".
    pub advanced: String,
    /// source | square | custom
    pub par: String,
    pub par_num: u32,
    pub par_den: u32,
    pub scale_width: Option<u32>,
    pub scale_height: Option<u32>,
    pub border: Crop,
    /// #rrggbb
    pub border_color: String,
    /// Hold the bitrate under the source's, so a converted copy does not come out bigger.
    #[serde(default)]
    pub cap_to_source: bool,
}

/// Settings for one audio track. Zero and "default" mean "follow the preset".
#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct TrackSettings {
    /// default | copy | aac | ac3 | eac3 | mp3 | opus | flac
    pub codec: String,
    pub bitrate: u32,
    /// Mixdown: 1, 2 or 6 channels.
    pub channels: u32,
    pub sample_rate: u32,
    pub gain_db: f64,
    /// Dynamic range compression, 0 (off) to 4.
    pub drc: f64,
}

impl Default for PresetConfig {
    fn default() -> Self {
        Self {
            id: "balanced".into(),
            mode: Mode::Quality,
            video_codec: "hevc".into(),
            container: "mp4".into(),
            crf: 23,
            speed: "medium".into(),
            pixel_format: "yuv420p".into(),
            use_hardware: true,
            deinterlace: false,
            max_height: None,
            crop: Crop::default(),
            audio_mode: "auto".into(),
            audio_bitrate_kbps: 192,
            audio_channels: None,
            target_size_mb: None,
            all_intra: false,
            fps: None,
            denoise: "off".into(),
            sharpen: false,
            grayscale: false,
            rotate: 0,
            flip: false,
            volume_db: 0.0,
            normalize_audio: false,
            constant_fps: false,
            auto_crop: false,
            detelecine: false,
            interlace_detect: false,
            deblock: "off".into(),
            chroma_smooth: "off".into(),
            colorspace: "source".into(),
            color_range: "source".into(),
            tune: String::new(),
            profile: String::new(),
            level: String::new(),
            advanced: String::new(),
            par: "source".into(),
            par_num: 1,
            par_den: 1,
            scale_width: None,
            scale_height: None,
            border: Crop::default(),
            cap_to_source: false,
            border_color: "#000000".into(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobInput {
    pub path: String,
    #[serde(default)]
    pub trim_start: Option<f64>,
    #[serde(default)]
    pub trim_end: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscodeJob {
    /// Lay the video out vertically (9:16). Not part of the preset, so choosing another preset keeps it.
    #[serde(default)]
    pub short: Option<Short>,
    pub id: String,
    /// More than one input means "merge into a single file".
    pub inputs: Vec<JobInput>,
    pub preset: PresetConfig,
    /// Stream indexes to keep. None keeps every audio track.
    #[serde(default)]
    pub audio_tracks: Option<Vec<u32>>,
    /// Stream index -> "soft" | "burn" | "off". Missing entries are "soft".
    #[serde(default)]
    pub subtitles: HashMap<u32, String>,
    /// Stream index -> settings for that audio track.
    #[serde(default)]
    pub audio_settings: HashMap<u32, TrackSettings>,
    #[serde(default)]
    pub output_dir: Option<String>,
    #[serde(default)]
    pub replace_original: bool,
    /// Output file name without extension; "{name}" and "{preset}" are replaced.
    #[serde(default)]
    pub name_template: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Short {
    /// Where the gameplay window sits, from 0 (left) to 1 (right).
    pub x: f64,
    /// Facecam box as fractions of the frame, stacked above the gameplay.
    #[serde(default)]
    pub cam: Option<Frac>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Frac {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct PlanWarning {
    pub code: &'static str,
    pub message: String,
    pub blocking: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobAnalysis {
    pub estimated_bytes: u64,
    pub source_bytes: u64,
    pub duration: f64,
    pub encoder: String,
    pub warnings: Vec<PlanWarning>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HardwareCapabilities {
    /// Hardware encoders that passed a real test encode.
    pub hardware: Vec<String>,
    pub software: Vec<String>,
    pub label: String,
    /// Graphics adapters reported by the operating system.
    pub gpus: Vec<String>,
    /// Why GPU encoding is unavailable although a graphics card was found.
    pub problem: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressEvent {
    pub job_id: String,
    pub percent: f64,
    pub fps: f64,
    pub speed: f64,
    pub eta_seconds: Option<f64>,
    pub output_bytes: u64,
    pub current_pass: u8,
    pub total_passes: u8,
    pub encoder: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompleteEvent {
    /// What the finished file actually holds, read back from it.
    pub output_codec: String,
    pub job_id: String,
    pub output_path: String,
    pub output_bytes: u64,
    pub source_bytes: u64,
    pub replaced: bool,
    pub note: Option<String>,
    pub log: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobEvent {
    pub job_id: String,
    pub message: Option<String>,
    pub log: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewFrame {
    pub time: f64,
    pub original: String,
    pub compressed: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewResult {
    pub frames: Vec<PreviewFrame>,
    pub estimated_bytes: u64,
    pub source_bytes: u64,
    pub encoder: String,
    pub warnings: Vec<PlanWarning>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchFolderConfig {
    pub folder: String,
}
