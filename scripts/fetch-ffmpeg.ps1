# Downloads a static Windows FFmpeg build and installs it as the two Tauri sidecars.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
$bin = Join-Path $root 'src-tauri\binaries'
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('gb-ffmpeg-' + [guid]::NewGuid())
New-Item -ItemType Directory -Force $tmp, $bin | Out-Null
try {
    # Use the 8.1 release branch, not master: master needs a very new NVIDIA driver for NVENC,
    # so GPU encoding silently becomes unavailable on most PCs.
    $zip = Join-Path $tmp 'ffmpeg.zip'
    Write-Host 'Downloading FFmpeg (GPL build from github.com/BtbN/FFmpeg-Builds)...'
    Invoke-WebRequest 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-n8.1-latest-win64-gpl-8.1.zip' -OutFile $zip
    # Windows' own tar reads zips. Expand-Archive breaks when PowerShell 5 is started from PowerShell 7.
    & "$env:SystemRoot\System32\tar.exe" -xf $zip -C $tmp
    if ($LASTEXITCODE -ne 0) { throw 'Could not unpack the FFmpeg download' }
    foreach ($name in 'ffmpeg', 'ffprobe') {
        $exe = Get-ChildItem $tmp -Recurse -Filter "$name.exe" | Select-Object -First 1
        Copy-Item $exe.FullName (Join-Path $bin "$name-x86_64-pc-windows-msvc.exe") -Force
    }
    Write-Host "Sidecars installed in $bin"
} finally {
    Remove-Item $tmp -Recurse -Force
}
