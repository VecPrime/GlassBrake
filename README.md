<div align="center">

<img src="src-tauri/icons/128x128.png" width="96" alt="GlassBrake logo">

# GlassBrake

**Shrink videos and photos fast, with a glass interface.**
A HandBrake-inspired transcoder and batch photo compressor for Windows.

[![Latest release](https://img.shields.io/github/v/release/VecPrime/GlassBrake?style=for-the-badge&color=38bdf8&label=download)](https://github.com/VecPrime/GlassBrake/releases/latest)
[![Build](https://img.shields.io/github/actions/workflow/status/VecPrime/GlassBrake/build.yml?branch=main&style=for-the-badge)](https://github.com/VecPrime/GlassBrake/actions)
![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-8b5cf6?style=for-the-badge)

<img src="docs/queue.png" width="900" alt="The GlassBrake queue with two finished encodes and the filmstrip">

</div>

## Highlights

| | |
|---|---|
| ⚡ **GPU encoding** | NVIDIA NVENC, AMD AMF and Intel Quick Sync, detected automatically. Switch to CPU in Settings. |
| 📱 **Shorts maker** | Lays a clip out as 9:16, with your facecam stacked over the gameplay. |
| ✂️ **Multi-clip cutter** | Mark several moments in one recording and export each without re-encoding. Suggests the loud ones. |
| 🖼️ **Frame to thumbnail** | Send any frame straight to Photo mode with the YouTube preset. |
| 🏁 **Speed comparison** | Tries all four speed settings on your own video and shows the time and size of each. |
| 🔬 **Quality check** | Compares a finished copy with the original. |
| 🖱️ **Right-click convert** | "Convert for Premiere" on videos and folders in Explorer. |
| 🎬 **Premiere Ready** | Point it at a folder and it queues only the videos Premiere Pro cannot open, as H.264. |
| 📏 **Measured sizes** | Encodes a few seconds of each video to show a real estimate, and can hold the copy under the original's size. |
| ✅ **No double work** | Videos that already have an H.264 copy are marked and skipped. |
| ⏱️ **Queue at a glance** | Finish time, low disk space warning, a notification when done, drag to reorder, and the queue is still there after a restart. |
| 🎯 **Target file size** | Fit a clip into 10, 25, 50, 100 MB or any size you type. |
| 🪶 **Lossless remux** | Change the container without touching the video. |
| 📊 **Bloat score** | Scan a folder and queue only the files that are wasting space. |
| 🎞️ **Filmstrip** | Flip through frames and set the trim start and end from what you see. |
| 🔍 **A/B preview** | Drag a divider between original and compressed before committing. |
| ✂️ **Trim, merge, filters** | Detelecine, deblock, denoise, sharpen, rotate, automatic crop, constant frame rate and loudness. |
| 🛠️ **HandBrake-level control** | Encoder tune, profile and level, colour range and space, custom size, borders, and per-track audio. |
| 👀 **Watch folder** | Drop a video in and it encodes itself. |
| 🎨 **Make it yours** | Light and dark modes, any background colour, or a picture or GIF, with buttons and highlights matched to it. |
| 🔄 **Auto-update** | New versions are offered inside the app. |

## Photo mode

Switch to **Photos** in the top bar, or just drop images on the window.

| | |
|---|---|
| 🗂️ **Folder audit** | Scans subfolders, flags oversized and heavy files, and shows what you could recover before you start. |
| 🧠 **Smart skip** | Leaves alone images that are already optimized, heavily compressed, barely shrinkable or exact copies. Override any of them. |
| 📐 **Platform presets** | YouTube thumbnail and banner, Shorts / Reels / TikTok cover, Instagram, X / Discord and web. |
| 🎚️ **Quality or size** | A 1 to 100 slider, lossless, or a size limit it searches to fit. |
| 🖼️ **Formats** | Reads JPEG, PNG, WebP, AVIF, BMP and TIFF. Writes JPEG, PNG, WebP and AVIF. |
| 🔍 **Safe-zone preview** | Zoom and pan the A/B split with YouTube and Shorts guides, plus a phone-size view. Guides are never saved. |
| 🔒 **Privacy** | Strips EXIF and GPS by default while keeping the colour profile. |

<div align="center"><img src="docs/photos.png" width="900" alt="Photo mode after compressing a folder"></div>

## Install

1. Download the `-setup.exe` from the [latest release](https://github.com/VecPrime/GlassBrake/releases/latest).
2. Run it. The app is unsigned, so Windows may warn you: choose **More info**, then **Run anyway**.

FFmpeg is included. There is nothing else to install.

## Screenshots

| Compare before you encode | Choose GPU or CPU |
|---|---|
| <img src="docs/preview.png" alt="Preview window"> | <img src="docs/settings.png" alt="Performance settings"> |

<div align="center"><img src="docs/appearance.png" width="700" alt="Light mode and appearance settings"></div>

## Good to know

| Topic | Behavior |
|---|---|
| Quality number | On a graphics card it is passed through as CQ, the same as in HandBrake. |
| Keep smaller than original | On by default. Caps the bitrate at 75% of the source, so busy scenes can lose a little quality. Turn it off for the full quality setting, which can make an H.264 copy of an AV1 video larger. |
| Speed | **Turbo** and **Fast** are quickest. **Best** gives smaller files and takes longer. CPU encoding is far slower than GPU. |
| GPU drivers | If the GPU is not used, Settings says why. Updating the graphics driver is the usual fix. |
| Target size | Decimal MB with a 5% margin. If a result comes out over, it is redone at a lower bitrate. |
| Replace original | Only if smaller and the output checks out. It goes to the Recycle Bin, never permanently deleted. |
| Pause | Running encodes finish and no new ones start. |
| Trim with Remux | Cuts snap to keyframes. |
| Watch folder | Top level only, new files only. |
| Merge | Stream copy when clips match, otherwise re-encoded to the first clip's size. No subtitles. |
| Preview | Does not show burned-in subtitles. Not available for merged items. |
| HDR | Kept in 10-bit for H.265 and AV1. There is no HDR to SDR tone mapping. |
| Photo estimates | Marked with `~` and approximate, especially for PNG. The finished size is exact. |
| PNG | Lossless at quality 80 and above. Below that it is reduced to 256 colours. |
| Replacing photos | Only when smaller. The original goes to the Recycle Bin, with an optional copy in `_originals`. |
| AVIF | Slow to encode, and carries no "already optimized" tag. |

<details>
<summary><b>For developers</b></summary>

Built with Tauri v2, Rust, React, TypeScript and Tailwind CSS.

```powershell
npm install
npm run sidecars   # downloads FFmpeg
npm run tauri dev
```

```
src/                 React UI
src-tauri/src/
  plan.rs            job -> FFmpeg arguments
  ffmpeg_runner.rs   processes, progress, preview, thumbnails
  queue.rs           workers, GPU fallback, safe replacement
  encoders.rs        GPU detection
  ffprobe.rs         probing, folder scan, bloat score
  watcher.rs         watch folder
  photo.rs           image scan, encode, skip rules, safe replace
```

Tests: `cargo test` in `src-tauri/` (needs `ffmpeg` and `ffprobe` on PATH).

**Releasing**

1. Set the new version in `package.json` and `src-tauri/Cargo.toml`.
2. Publish a GitHub release with a matching new tag, such as `v0.2.0`. The workflow builds, signs and attaches the installer.

The `TAURI_SIGNING_PRIVATE_KEY` repository secret must hold the updater's private key.

The bundled FFmpeg is a GPL build from [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds).

</details>
