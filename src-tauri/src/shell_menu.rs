//! The "Convert for Premiere" entry in Explorer's right-click menu.

const VIDEOS: [&str; 8] = ["mp4", "mkv", "mov", "webm", "avi", "flv", "ts", "m4v"];

/// The videos and folders Explorer passed after `--premiere`.
pub fn paths_from(args: &[String]) -> Vec<String> {
    args.iter().position(|a| a == "--premiere").map(|n| args[n + 1..].to_vec()).unwrap_or_default()
}

#[cfg(windows)]
pub fn set(enabled: bool) -> Result<(), String> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let user = RegKey::predef(HKEY_CURRENT_USER);
    let exe = std::env::current_exe().map_err(|e| e.to_string())?.to_string_lossy().into_owned();
    let mut roots: Vec<String> = VIDEOS.iter().map(|x| format!(r"Software\Classes\SystemFileAssociations\.{x}\shell")).collect();
    roots.push(r"Software\Classes\Directory\shell".into());
    for root in roots {
        let path = format!(r"{root}\GlassBrake.Premiere");
        if !enabled {
            let _ = user.delete_subkey_all(&path);
            continue;
        }
        let write = || -> std::io::Result<()> {
            let (key, _) = user.create_subkey(&path)?;
            key.set_value("", &"Convert for Premiere")?;
            key.set_value("Icon", &exe)?;
            let (command, _) = key.create_subkey("command")?;
            command.set_value("", &format!("\"{exe}\" --premiere \"%1\""))
        };
        write().map_err(|e| format!("Explorer menu: {e}"))?;
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn set(_enabled: bool) -> Result<(), String> {
    let _ = VIDEOS;
    Ok(())
}
