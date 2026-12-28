# GlassBrake

A HandBrake-inspired video transcoder and batch compressor for Windows.

## Get it

Download the `-setup.exe` from the [latest release](https://github.com/VecPrime/GlassBrake/releases/latest) and run it.
The app is unsigned, so Windows may warn you: choose **More info**, then **Run anyway**.
It checks for new versions by itself and offers to install them.

## How it behaves

| Topic | Behavior |
|---|---|
| Target size | Decimal MB with a 5% margin. If an encode still comes out over, it is redone at a lower bitrate. |
| Target size and GPU | Always CPU (2-pass x264/x265) for accuracy. AV1 is single pass. |
| Size estimates | Before encoding they are rough (`~`). Generate Preview gives a measured figure. |
| Replace original | Only if smaller and the output's duration checks out. Recycle Bin only, never permanent delete. |
| Pause | Running encodes finish, no new ones start. |
| Trim with Remux | Cuts snap to keyframes. |
| Watch folder | Top level only, new files only. |
| Merge | Stream copy when clips match, otherwise re-encoded to the first clip's size. No subtitles; one audio track when re-encoding. |
| Preview | Does not show burned-in subtitles. Not available for merged items. |
| Burn-in | Text subtitles use default fonts, not fonts embedded in MKV. |
| HDR | Kept in 10-bit for H.265/AV1. There is no HDR to SDR tone mapping. |

## Layout

```
src/                 React UI (components/, lib/store.ts, lib/presets.ts)
src-tauri/src/
  plan.rs            job -> FFmpeg arguments (pure, tested)
  ffmpeg_runner.rs   processes, progress, preview, thumbnails
  queue.rs           workers, verification, safe replacement
  ffprobe.rs         probing, folder scan, bloat score
  encoders.rs        GPU detection
  watcher.rs         watch folder
  system.rs          reveal, sleep, shutdown
  models.rs, lib.rs  types and commands
```

## Tests

`cargo test` in `src-tauri/` (needs `ffmpeg` and `ffprobe` on PATH, and the sidecars in place).

## Development

```powershell
npm install
npm run sidecars
npm run tauri dev
```

## Releasing

1. Set the new version in `package.json`.
2. On GitHub, publish a release with a new tag matching it, such as `v0.2.0`.
   The workflow builds and signs the installer and adds it to that release.

The `TAURI_SIGNING_PRIVATE_KEY` repository secret must hold the updater's private key.

The bundled FFmpeg is a GPL build from [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds).

## Hardening note

`capabilities/default.json` grants the webview permission to run the sidecars, as the build spec asked.
The UI never uses it (all FFmpeg calls are made from Rust), so you can remove the `shell:allow-execute`
block to narrow what the webview can do.
