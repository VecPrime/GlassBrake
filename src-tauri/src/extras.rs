//! Small conveniences: finding earlier conversions and measuring free space.
use crate::ffprobe;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
pub struct Source {
    pub path: String,
    pub duration: f64,
}

/// File name without the endings this app (or a duplicate-name guard) adds, for matching copies.
pub fn base_name(path: &Path) -> String {
    let mut stem = path.file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
    loop {
        let before = stem.len();
        if let Some(open) = stem.rfind(" (") {
            let inner = &stem[open + 2..];
            if inner.ends_with(')') && inner.len() > 1 && inner[..inner.len() - 1].bytes().all(|b| b.is_ascii_digit()) {
                stem.truncate(open);
            }
        }
        for suffix in ["_glassbrake", "_h264"] {
            if stem.len() > suffix.len() && stem.ends_with(suffix) {
                stem.truncate(stem.len() - suffix.len());
            }
        }
        if stem.len() == before {
            return stem;
        }
    }
}

/// Videos in a folder and up to two levels below it, where converted copies are usually kept.
fn nearby(dir: &Path, depth: u8, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else { continue };
        let path = entry.path();
        if kind.is_dir() && depth < 2 {
            nearby(&path, depth + 1, out);
        } else if kind.is_file() && ffprobe::is_video(&path) && out.len() < 5000 {
            out.push(path);
        }
    }
}

/// Files that might be a converted copy of each source. The caller still has to check the codec.
pub fn candidates(sources: &[Source], output_dir: Option<&str>) -> Vec<Vec<PathBuf>> {
    let mut listed: HashMap<PathBuf, Vec<PathBuf>> = HashMap::new();
    sources
        .iter()
        .map(|source| {
            let path = Path::new(&source.path);
            let wanted = base_name(path);
            let mut dirs = vec![path.parent().unwrap_or(Path::new(".")).to_path_buf()];
            dirs.extend(output_dir.filter(|d| !d.is_empty()).map(PathBuf::from));
            let mut found: Vec<PathBuf> = Vec::new();
            for dir in dirs {
                let files = listed.entry(dir.clone()).or_insert_with(|| {
                    let mut out = Vec::new();
                    nearby(&dir, 0, &mut out);
                    out
                });
                found.extend(files.iter().filter(|f| f.as_path() != path && base_name(f) == wanted).cloned());
            }
            found.sort();
            found.dedup();
            found
        })
        .collect()
}

#[derive(Serialize)]
pub struct Volume {
    /// Folders with the same key share their free space.
    pub key: String,
    pub free: u64,
}

/// Free space where each folder lives, or where it would be created.
pub fn volume(dir: &str) -> Option<Volume> {
    let existing = Path::new(dir).ancestors().find(|p| p.is_dir())?;
    let free = fs4::available_space(existing).ok()?;
    #[cfg(unix)]
    let key = {
        use std::os::unix::fs::MetadataExt;
        std::fs::metadata(existing).ok()?.dev().to_string()
    };
    #[cfg(not(unix))]
    let key = existing
        .components()
        .next()
        .map(|c| c.as_os_str().to_string_lossy().to_uppercase())
        .unwrap_or_default();
    Some(Volume { key, free })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_are_recognised_by_name() {
        for name in ["13K P3-D1.mp4", "13k p3-d1_glassbrake.mp4", "13k p3-d1_glassbrake_glassbrake (2).mov"] {
            assert_eq!(base_name(Path::new(name)), "13k p3-d1", "{name}");
        }
        assert_eq!(base_name(Path::new("match (final).mp4")), "match (final)");
    }
}
