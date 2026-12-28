//! Small OS integrations: reveal files, open folders, sleep and shut down.
use std::{path::Path, process::Command};

fn spawn(mut cmd: Command) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

pub fn reveal(path: &str) -> Result<(), String> {
    let p = Path::new(path);
    if !p.exists() {
        return Err("That file no longer exists".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = Command::new("explorer");
        if p.is_dir() {
            cmd.arg(p);
        } else {
            // Explorer wants the quotes around the path only, not around "/select,".
            cmd.raw_arg(format!("/select,\"{}\"", path.replace('/', "\\")));
        }
        spawn(cmd)
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("open");
        if !p.is_dir() {
            cmd.arg("-R");
        }
        cmd.arg(p);
        spawn(cmd)
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let mut cmd = Command::new("xdg-open");
        cmd.arg(if p.is_dir() { p } else { p.parent().unwrap_or(p) });
        spawn(cmd)
    }
}

/// The UI shows a cancellable countdown before calling this.
pub fn power(action: &str) -> Result<(), String> {
    let (program, args): (&str, &[&str]) = match (action, std::env::consts::OS) {
        ("shutdown", "windows") => ("shutdown", &["/s", "/t", "0"]),
        ("sleep", "windows") => ("powershell", &[
            "-NoProfile", "-Command",
            "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)",
        ]),
        ("shutdown", "macos") => ("osascript", &["-e", "tell app \"System Events\" to shut down"]),
        ("sleep", "macos") => ("pmset", &["sleepnow"]),
        ("shutdown", _) => ("systemctl", &["poweroff"]),
        ("sleep", _) => ("systemctl", &["suspend"]),
        _ => return Err("Unknown power action".into()),
    };
    let mut cmd = Command::new(program);
    cmd.args(args);
    spawn(cmd)
}
