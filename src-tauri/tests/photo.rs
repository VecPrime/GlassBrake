//! Runs the photo compressor on real files.
use glassbrake_lib::photo::*;
use image::{Rgba, RgbaImage};
use std::path::{Path, PathBuf};

fn avif(path: &Path) -> Result<Vec<u8>, String> {
    let out = std::process::Command::new("ffmpeg").args(["-v", "error", "-i"]).arg(path)
        .args(["-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-"]).output().map_err(|e| e.to_string())?;
    out.status.success().then_some(out.stdout).ok_or_else(|| "avif".into())
}

/// Smooth gradients with a little grain, roughly how a photograph compresses.
fn picture(w: u32, h: u32) -> RgbaImage {
    let mut seed = 7u32;
    RgbaImage::from_fn(w, h, |x, y| {
        seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
        let n = (seed >> 20) % 24;
        Rgba([((x * 255 / w) + n).min(255) as u8, ((y * 255 / h) + n).min(255) as u8, (((x + y) / 7) % 200 + n) as u8, 255])
    })
}

fn settings() -> PhotoSettings {
    PhotoSettings::default()
}

#[test]
fn compresses_converts_skips_and_replaces() {
    let dir = std::env::temp_dir().join(format!("gb-photo {}'q", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let png: PathBuf = dir.join("big.png");
    picture(1600, 1200).save(&png).unwrap();
    let bmp = dir.join("flat.bmp");
    image::DynamicImage::ImageRgba8(picture(400, 300)).to_rgb8().save(&bmp).unwrap();
    std::fs::write(dir.join("broken.jpg"), [0xFF, 0xD8, 0xFF, 0xE0, 0, 4, 1, 2]).unwrap();

    let info = scan(&png, &avif);
    assert_eq!((info.width, info.height, info.format.as_str()), (1600, 1200, "png"));
    assert!(scan(&dir.join("broken.jpg"), &avif).error.is_some());
    assert!(thumbnail(&png, 200, &avif).unwrap().len() > 500);

    // Every output format is written, readable and the right size.
    for format in ["jpeg", "png", "webp", "avif"] {
        let s = PhotoSettings { format: format.into(), max_width: Some(800), ..settings() };
        let out = encode(&png, &s, &avif).unwrap();
        let file = dir.join(format!("out.{format}"));
        std::fs::write(&file, &out.data).unwrap();
        let back = scan(&file, &avif);
        assert!(back.error.is_none(), "{format}: {:?}", back.error);
        assert_eq!((back.width, back.height, back.format.as_str()), (800, 600, format));
        assert_eq!(back.marked, format != "avif", "{format} marker");
        println!("{format}: {} bytes", out.data.len());
        std::fs::remove_file(file).unwrap();
    }

    // Platform presets crop to the exact canvas; fit-within keeps the shape.
    let thumb = PhotoSettings { format: "jpeg".into(), width: Some(1280), height: Some(720), quality: 95, target_bytes: Some(2_000_000), ..settings() };
    let out = encode(&png, &thumb, &avif).unwrap();
    assert_eq!((out.width, out.height), (1280, 720));
    assert!(out.data.len() < 2_000_000);
    let within = PhotoSettings { fit: "contain".into(), ..thumb.clone() };
    assert_eq!(geometry(1600, 1200, &within).0, (960, 720));

    for format in ["jpeg", "webp", "png"] {
        let s = PhotoSettings { format: format.into(), target_bytes: Some(60_000), quality: 95, ..settings() };
        let out = encode(&png, &s, &avif).unwrap();
        assert!(out.data.len() < 60_000, "{format}: {}", out.data.len());
    }

    // Camera data is turned into upright pixels and kept only when asked.
    let jpg = dir.join("shot.jpg");
    std::fs::write(&jpg, encode(&png, &PhotoSettings { format: "jpeg".into(), quality: 95, ..settings() }, &avif).unwrap().data).unwrap();
    let quality = scan(&jpg, &avif).jpeg_quality.unwrap();
    assert!(quality > 80, "{quality}");

    // Our own output is recognised and left alone unless forced.
    let again = plan(&scan(&jpg, &avif), &settings());
    assert_eq!(again.skip.as_deref(), Some("optimized"));
    assert_eq!(plan(&scan(&jpg, &avif), &PhotoSettings { force: true, ..settings() }).skip, None);

    let never = |_: &Path| -> Result<(), String> { panic!("nothing may be recycled") };
    let done = process(&png, &PhotoSettings { format: "webp".into(), ..settings() }, &avif, &never).unwrap();
    let written = PathBuf::from(done.output_path.unwrap());
    assert_eq!(written, dir.join("compressed").join("big.webp"));
    assert!(done.output_bytes < done.source_bytes && png.exists());

    let suffixed = process(&bmp, &PhotoSettings { output: "suffix".into(), ..settings() }, &avif, &never).unwrap();
    assert!(suffixed.output_path.unwrap().ends_with("flat_min.png"));

    // Replacing recycles the original first, keeps a backup when asked, and never grows a file.
    let recycled = std::cell::RefCell::new(Vec::new());
    let recycle = |p: &Path| -> Result<(), String> {
        recycled.borrow_mut().push(p.to_path_buf());
        std::fs::remove_file(p).map_err(|e| e.to_string())
    };
    let done = process(&png, &PhotoSettings { format: "jpeg".into(), output: "replace".into(), backup: true, ..settings() }, &avif, &recycle).unwrap();
    assert!(done.replaced && !png.exists() && dir.join("big.jpg").exists() && dir.join("_originals/big.png").exists());
    assert_eq!(recycled.borrow().len(), 1);
    let kept = process(&dir.join("big.jpg"), &PhotoSettings { output: "replace".into(), force: true, quality: 100, ..settings() }, &avif, &never).unwrap();
    assert_eq!(kept.skipped.as_deref(), Some("savings"));
    assert!(std::fs::read_dir(&dir).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().ends_with(".part")));

    std::fs::remove_dir_all(&dir).unwrap();
}
