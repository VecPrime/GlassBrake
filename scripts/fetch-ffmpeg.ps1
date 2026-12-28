# Downloads a static Windows FFmpeg build and installs it as the two Tauri sidecars.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
$bin = Join-Path $root 'src-tauri\binaries'
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('gb-ffmpeg-' + [guid]::NewGuid())
New-Item -ItemType Directory -Force $tmp, $bin | Out-Null
try {
    $zip = Join-Path $tmp 'ffmpeg.zip'
    Write-Host 'Downloading FFmpeg (GPL build from github.com/BtbN/FFmpeg-Builds)...'
    Invoke-WebRequest 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip' -OutFile $zip
    Expand-Archive $zip -DestinationPath $tmp
    foreach ($name in 'ffmpeg', 'ffprobe') {
        $exe = Get-ChildItem $tmp -Recurse -Filter "$name.exe" | Select-Object -First 1
        Copy-Item $exe.FullName (Join-Path $bin "$name-x86_64-pc-windows-msvc.exe") -Force
    }
    Write-Host "Sidecars installed in $bin"
} finally {
    Remove-Item $tmp -Recurse -Force
}
