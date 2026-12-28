//! Photo compression. No Tauri types here, so it is testable on real files.
use fast_image_resize::{images::Image as FirImage, PixelType, ResizeOptions, Resizer};
use image::{codecs::jpeg::JpegDecoder, metadata::Orientation, DynamicImage, ImageDecoder, ImageFormat, ImageReader, RgbaImage};
use img_parts::{jpeg::{Jpeg, JpegSegment}, png::{Png, PngChunk}, riff::{RiffChunk, RiffContent}, webp::WebP, Bytes, ImageEXIF, ImageICC};
use serde::{Deserialize, Serialize};
use std::{io::Cursor, path::{Path, PathBuf}};

pub const EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "webp", "avif", "bmp", "tif", "tiff"];
const MARK: &str = "GlassBrake";
/// Folders the app writes into, so a second scan does not pick its own output up again.
pub const OWN_FOLDERS: &[&str] = &["compressed", "_originals"];
const MAX_EDGE: u32 = 16_384;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PhotoInfo {
    pub path: String,
    pub file_name: String,
    /// jpeg | png | webp | avif | bmp | tiff
    pub format: String,
    /// As displayed, with camera rotation applied.
    pub width: u32,
    pub height: u32,
    pub size_bytes: u64,
    /// Rough quality setting a JPEG was saved with.
    pub jpeg_quality: Option<u32>,
    pub lossy: bool,
    /// Carries this app's marker.
    pub marked: bool,
    pub hash: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PhotoSettings {
    /// keep | jpeg | png | webp | avif
    pub format: String,
    pub quality: u32,
    pub lossless: bool,
    pub target_bytes: Option<u64>,
    /// Exact canvas of a platform preset, used with `fit`.
    pub width: Option<u32>,
    pub height: Option<u32>,
    /// cover (crop to fill) | contain (fit within)
    pub fit: String,
    pub max_width: Option<u32>,
    pub max_height: Option<u32>,
    pub scale: Option<u32>,
    pub strip_metadata: bool,
    pub keep_icc: bool,
    pub srgb: bool,
    pub smart_skip: bool,
    /// Percent.
    pub min_savings: f64,
    pub skip_low_quality: bool,
    /// subfolder | folder | suffix | replace
    pub output: String,
    pub folder: Option<String>,
    pub suffix: String,
    pub backup: bool,
    /// Per-image override of every skip rule.
    pub force: bool,
}

impl Default for PhotoSettings {
    fn default() -> Self {
        Self {
            format: "keep".into(), quality: 80, lossless: false, target_bytes: None, width: None, height: None,
            fit: "cover".into(), max_width: None, max_height: None, scale: None, strip_metadata: true, keep_icc: true,
            srgb: false, smart_skip: true, min_savings: 5.0, skip_low_quality: true, output: "subfolder".into(),
            folder: None, suffix: "_min".into(), backup: false, force: false,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoPlan {
    pub width: u32,
    pub height: u32,
    pub format: String,
    pub estimated_bytes: u64,
    /// optimized | low-quality | savings
    pub skip: Option<String>,
}

/// Something that turns an AVIF file into PNG bytes (FFmpeg in the app).
pub type AvifDecoder<'a> = dyn Fn(&Path) -> Result<Vec<u8>, String> + 'a;

pub fn extension_of(path: &Path) -> String {
    path.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default()
}

pub fn is_photo(path: &Path) -> bool {
    EXTENSIONS.contains(&extension_of(path).as_str())
}

struct Decoded {
    image: DynamicImage,
    format: &'static str,
    icc: Option<Vec<u8>>,
    exif: Option<Vec<u8>>,
}

fn format_name(format: ImageFormat) -> Option<&'static str> {
    Some(match format {
        ImageFormat::Jpeg => "jpeg",
        ImageFormat::Png => "png",
        ImageFormat::WebP => "webp",
        ImageFormat::Bmp => "bmp",
        ImageFormat::Tiff => "tiff",
        ImageFormat::Avif => "avif",
        _ => return None,
    })
}

/// Lossy WebP stores its pixels in a "VP8 " chunk, lossless in "VP8L".
fn webp_is_lossy(data: &[u8]) -> bool {
    data.windows(4).take(64 * 1024).any(|w| w == b"VP8 ")
}

fn decode(path: &Path, data: &[u8], avif: &AvifDecoder) -> Result<Decoded, String> {
    let unreadable = |e: image::ImageError| format!("Unreadable image: {e}");
    let is_avif = data.len() > 12 && &data[4..8] == b"ftyp" && data[8..12].starts_with(b"avi");
    if is_avif {
        let png = avif(path)?;
        let image = image::load_from_memory_with_format(&png, ImageFormat::Png).map_err(unreadable)?;
        return Ok(Decoded { image, format: "avif", icc: None, exif: None });
    }
    let reader = ImageReader::new(Cursor::new(data)).with_guessed_format().map_err(|e| e.to_string())?;
    let format = reader.format().and_then(format_name).ok_or("Unsupported image type")?;
    let mut decoder = reader.into_decoder().map_err(unreadable)?;
    let icc = decoder.icc_profile().ok().flatten();
    let exif = decoder.exif_metadata().ok().flatten();
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut image = DynamicImage::from_decoder(decoder).map_err(unreadable)?;
    image.apply_orientation(orientation);
    Ok(Decoded { image, format, icc, exif })
}

/// Estimates the quality a JPEG was saved with from its brightness quantisation table.
pub fn jpeg_quality(data: &[u8]) -> Option<u32> {
    // Sum of the reference table from the JPEG standard.
    const REFERENCE: f64 = 3681.0;
    let mut i = 2;
    while i + 4 <= data.len() && data[i] == 0xFF {
        let marker = data[i + 1];
        let length = usize::from(data[i + 2]) << 8 | usize::from(data[i + 3]);
        if marker == 0xDB {
            let table = data.get(i + 4..i + 2 + length)?;
            if table.first()? & 0xF0 == 0 && table.len() >= 65 {
                let sum: u32 = table[1..65].iter().map(|v| u32::from(*v)).sum();
                let scale = f64::from(sum) * 100.0 / REFERENCE;
                let quality = if scale <= 100.0 { (200.0 - scale) / 2.0 } else { 5000.0 / scale };
                return Some(quality.round().clamp(1.0, 100.0) as u32);
            }
        }
        if marker == 0xDA {
            break;
        }
        i += 2 + length;
    }
    None
}

fn has_mark(format: &str, data: &[u8]) -> bool {
    let bytes = Bytes::copy_from_slice(data);
    match format {
        "jpeg" => Jpeg::from_bytes(bytes).is_ok_and(|j| j.segments().iter().any(|s| s.marker() == 0xFE && s.contents().as_ref() == MARK.as_bytes())),
        "png" => Png::from_bytes(bytes).is_ok_and(|p| p.chunks().iter().any(|c| c.kind() == *b"tEXt" && c.contents().ends_with(MARK.as_bytes()))),
        "webp" => WebP::from_bytes(bytes).is_ok_and(|w| w.chunks().iter().any(|c| c.id() == *b"GBRK")),
        _ => false,
    }
}

/// Reads what the queue needs without decoding all the pixels.
pub fn scan(path: &Path, avif: &AvifDecoder) -> PhotoInfo {
    let mut info = PhotoInfo {
        path: path.to_string_lossy().into_owned(),
        file_name: path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        ..Default::default()
    };
    let result = (|| -> Result<(), String> {
        let data = std::fs::read(path).map_err(|e| e.to_string())?;
        info.size_bytes = data.len() as u64;
        info.hash = blake3::hash(&data).to_hex().to_string();
        let is_avif = data.len() > 12 && &data[4..8] == b"ftyp";
        if is_avif {
            let decoded = decode(path, &data, avif)?;
            (info.width, info.height) = (decoded.image.width(), decoded.image.height());
            info.format = "avif".into();
            info.lossy = true;
            return Ok(());
        }
        let reader = ImageReader::new(Cursor::new(&data)).with_guessed_format().map_err(|e| e.to_string())?;
        let format = reader.format().and_then(format_name).ok_or("Unsupported image type")?;
        let mut decoder = reader.into_decoder().map_err(|e| format!("Unreadable image: {e}"))?;
        let (w, h) = decoder.dimensions();
        let turned = matches!(
            decoder.orientation().unwrap_or(Orientation::NoTransforms),
            Orientation::Rotate90 | Orientation::Rotate270 | Orientation::Rotate90FlipH | Orientation::Rotate270FlipH
        );
        (info.width, info.height) = if turned { (h, w) } else { (w, h) };
        info.format = format.into();
        info.lossy = format == "jpeg" || (format == "webp" && webp_is_lossy(&data));
        info.jpeg_quality = (format == "jpeg").then(|| jpeg_quality(&data)).flatten();
        info.marked = has_mark(format, &data);
        // A truncated file has a good header; catch it now instead of halfway through a batch.
        let tail_ok = match format {
            "jpeg" => data.windows(2).rev().take(64 * 1024).any(|w| w == [0xFF, 0xD9]),
            "png" => data.windows(4).rev().take(64).any(|w| w == b"IEND"),
            _ => true,
        };
        tail_ok.then_some(()).ok_or_else(|| "The file is cut off or damaged".to_string())
    })();
    info.error = result.err();
    info
}

pub fn thumbnail(path: &Path, size: u32, avif: &AvifDecoder) -> Result<Vec<u8>, String> {
    let data = std::fs::read(path).map_err(|e| e.to_string())?;
    // JPEG can decode at a fraction of its size, which is much faster for big photos.
    let image = if let Ok(mut decoder) = JpegDecoder::new(Cursor::new(&data)) {
        let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
        let mut image = DynamicImage::from_decoder(decoder).map_err(|e| e.to_string())?;
        image.apply_orientation(orientation);
        image
    } else {
        decode(path, &data, avif)?.image
    };
    let small = image.thumbnail(size, size).to_rgba8();
    encode_jpeg(&small, 75)
}

/// The output size for a source of `w` x `h`, plus the centred source region that is used.
pub fn geometry(w: u32, h: u32, s: &PhotoSettings) -> ((u32, u32), (u32, u32, u32, u32)) {
    let whole = (0, 0, w, h);
    let round = |v: f64| (v.round() as u32).clamp(1, MAX_EDGE);
    let within = |w: u32, h: u32, max_w: u32, max_h: u32| {
        let k = (f64::from(max_w) / f64::from(w)).min(f64::from(max_h) / f64::from(h));
        (round(f64::from(w) * k), round(f64::from(h) * k))
    };
    if let (Some(tw), Some(th)) = (s.width.filter(|v| *v > 0), s.height.filter(|v| *v > 0)) {
        let (tw, th) = (tw.min(MAX_EDGE), th.min(MAX_EDGE));
        if s.fit == "contain" {
            let size = if w <= tw && h <= th { (w, h) } else { within(w, h, tw, th) };
            return (size, whole);
        }
        let target = f64::from(tw) / f64::from(th);
        let (cw, ch) = if f64::from(w) / f64::from(h) > target {
            (round(f64::from(h) * target).min(w), h)
        } else {
            (w, round(f64::from(w) / target).min(h))
        };
        return ((tw, th), ((w - cw) / 2, (h - ch) / 2, cw, ch));
    }
    let mut size = (w, h);
    if let Some(p) = s.scale.filter(|p| *p > 0 && *p != 100) {
        let k = f64::from(p.min(400)) / 100.0;
        size = (round(f64::from(w) * k), round(f64::from(h) * k));
    }
    let max_w = s.max_width.filter(|v| *v > 0).unwrap_or(u32::MAX);
    let max_h = s.max_height.filter(|v| *v > 0).unwrap_or(u32::MAX);
    if size.0 > max_w || size.1 > max_h {
        size = within(size.0, size.1, max_w.min(MAX_EDGE), max_h.min(MAX_EDGE));
    }
    (size, whole)
}

pub fn output_format(source: &str, s: &PhotoSettings) -> &'static str {
    match s.format.as_str() {
        "jpeg" => "jpeg",
        "png" => "png",
        "webp" => "webp",
        "avif" => "avif",
        _ => match source {
            "jpeg" => "jpeg",
            "webp" => "webp",
            "avif" => "avif",
            // BMP and TIFF have no worthwhile compression of their own.
            _ => "png",
        },
    }
}

/// Typical bits per pixel of a photograph at a quality setting.
fn bits_per_pixel(format: &str, quality: u32, lossless: bool) -> f64 {
    let q = f64::from(quality.clamp(1, 100));
    let jpeg = if q <= 80.0 { 0.15 + q * 0.0105 } else { 0.99 + (q - 80.0).powf(1.6) * 0.022 };
    match format {
        "png" => if quality < 80 && !lossless { 3.5 } else { 11.0 },
        "webp" => if lossless { 8.0 } else { jpeg * 0.72 },
        "avif" => if lossless { 8.0 } else { jpeg * 0.55 },
        _ => jpeg,
    }
}

pub fn has_app_suffix(path: &Path, suffix: &str) -> bool {
    let stem = path.file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
    let own = suffix.trim().to_lowercase();
    stem.ends_with("_min") || stem.ends_with("_yt") || (!own.is_empty() && stem.ends_with(&own))
}

/// Predicts the result and decides whether the image needs work at all.
pub fn plan(info: &PhotoInfo, s: &PhotoSettings) -> PhotoPlan {
    let (size, crop) = geometry(info.width.max(1), info.height.max(1), s);
    let format = output_format(&info.format, s);
    let pixels = f64::from(size.0) * f64::from(size.1);
    let same_shape = size == (info.width, info.height) && crop.2 == info.width && crop.3 == info.height;
    let area = pixels / (f64::from(info.width.max(1)) * f64::from(info.height.max(1)));
    let original = info.size_bytes as f64;
    let lossless = s.lossless && format != "jpeg";
    let mut estimate = pixels * bits_per_pixel(format, s.quality, lossless) / 8.0;
    if format == info.format {
        // Re-saving in the same format rarely grows a file; optimising still trims a little.
        let ceiling = original * area * if format == "png" { 0.85 } else { 0.97 };
        estimate = estimate.min(ceiling);
    }
    if let Some(limit) = s.target_bytes.filter(|v| *v > 0) {
        estimate = estimate.min(limit as f64 * 0.95);
    }
    let estimate = estimate.max(200.0) as u64;

    let over_limit = s.target_bytes.is_some_and(|limit| info.size_bytes >= limit);
    let must_change = !same_shape || over_limit;
    let skip = if !s.smart_skip || s.force || must_change {
        None
    } else if info.marked || has_app_suffix(Path::new(&info.path), &s.suffix) {
        Some("optimized")
    } else if s.skip_low_quality && info.lossy && format == info.format && {
        let bpp = original * 8.0 / pixels.max(1.0);
        info.jpeg_quality.is_some_and(|q| q <= 65) || bpp < 0.5
    } {
        Some("low-quality")
    } else if estimate as f64 > original * (1.0 - s.min_savings / 100.0) {
        Some("savings")
    } else {
        None
    };
    PhotoPlan { width: size.0, height: size.1, format: format.into(), estimated_bytes: estimate, skip: skip.map(String::from) }
}

fn resize(image: &RgbaImage, size: (u32, u32), crop: (u32, u32, u32, u32)) -> Result<RgbaImage, String> {
    let (w, h) = image.dimensions();
    if size == (w, h) && crop == (0, 0, w, h) {
        return Ok(image.clone());
    }
    let source = FirImage::from_vec_u8(w, h, image.as_raw().clone(), PixelType::U8x4).map_err(|e| e.to_string())?;
    let mut out = FirImage::new(size.0, size.1, PixelType::U8x4);
    let options = ResizeOptions::new().crop(f64::from(crop.0), f64::from(crop.1), f64::from(crop.2), f64::from(crop.3));
    Resizer::new().resize(&source, &mut out, &options).map_err(|e| e.to_string())?;
    RgbaImage::from_raw(size.0, size.1, out.into_vec()).ok_or_else(|| "Resize failed".into())
}

/// Converts pixels from an embedded profile to sRGB. Returns false if the profile cannot be used.
fn to_srgb(image: &mut RgbaImage, icc: &[u8]) -> bool {
    let Ok(source) = lcms2::Profile::new_icc(icc) else { return false };
    let srgb = lcms2::Profile::new_srgb();
    let Ok(transform) = lcms2::Transform::<[u8; 4], [u8; 4]>::new_flags(
        &source, lcms2::PixelFormat::RGBA_8, &srgb, lcms2::PixelFormat::RGBA_8,
        lcms2::Intent::Perceptual, lcms2::Flags::COPY_ALPHA,
    ) else {
        return false;
    };
    let pixels: &mut [[u8; 4]] = bytemuck_cast(image);
    transform.transform_in_place(pixels);
    true
}

fn bytemuck_cast(image: &mut RgbaImage) -> &mut [[u8; 4]] {
    let raw: &mut [u8] = image;
    let (chunks, _) = raw.as_chunks_mut::<4>();
    chunks
}

fn is_rgb_profile(icc: &[u8]) -> bool {
    icc.get(16..20) == Some(b"RGB ")
}

fn opaque(image: &RgbaImage) -> bool {
    image.pixels().all(|p| p[3] == 255)
}

/// JPEG has no transparency: lay the picture over white.
fn flatten(image: &RgbaImage) -> Vec<u8> {
    let mut rgb = Vec::with_capacity(image.as_raw().len() / 4 * 3);
    for p in image.pixels() {
        let a = u32::from(p[3]);
        rgb.extend((0..3).map(|c| ((u32::from(p[c]) * a + 255 * (255 - a) + 127) / 255) as u8));
    }
    rgb
}

fn encode_jpeg(image: &RgbaImage, quality: u32) -> Result<Vec<u8>, String> {
    let rgb = flatten(image);
    std::panic::catch_unwind(|| -> std::io::Result<Vec<u8>> {
        let mut jpeg = mozjpeg::Compress::new(mozjpeg::ColorSpace::JCS_RGB);
        jpeg.set_size(image.width() as usize, image.height() as usize);
        jpeg.set_quality(quality as f32);
        jpeg.set_progressive_mode();
        jpeg.set_optimize_coding(true);
        // Keep full colour resolution at high quality so text and edges stay clean.
        if quality >= 90 {
            jpeg.set_chroma_sampling_pixel_sizes((1, 1), (1, 1));
        }
        let mut writer = jpeg.start_compress(Vec::new())?;
        writer.write_scanlines(&rgb)?;
        writer.finish()
    })
    .map_err(|_| "The JPEG encoder failed".to_string())?
    .map_err(|e| e.to_string())
}

fn encode_png(image: &RgbaImage, palette: bool) -> Result<Vec<u8>, String> {
    let (w, h) = image.dimensions();
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, w, h);
        encoder.set_depth(png::BitDepth::Eight);
        let data: Vec<u8> = if palette {
            let quant = color_quant::NeuQuant::new(10, 256, image.as_raw());
            let map = quant.color_map_rgba();
            encoder.set_color(png::ColorType::Indexed);
            encoder.set_palette(map.chunks(4).flat_map(|c| [c[0], c[1], c[2]]).collect::<Vec<_>>());
            encoder.set_trns(map.chunks(4).map(|c| c[3]).collect::<Vec<_>>());
            image.as_raw().chunks(4).map(|p| quant.index_of(p) as u8).collect()
        } else if opaque(image) {
            encoder.set_color(png::ColorType::Rgb);
            flatten(image)
        } else {
            encoder.set_color(png::ColorType::Rgba);
            image.as_raw().clone()
        };
        let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
        writer.write_image_data(&data).map_err(|e| e.to_string())?;
    }
    // Level 2 is nearly as small as the slower levels.
    oxipng::optimize_from_memory(&out, &oxipng::Options::from_preset(2)).map_err(|e| e.to_string())
}

fn encode_webp(image: &RgbaImage, quality: u32, lossless: bool) -> Result<Vec<u8>, String> {
    let (w, h) = image.dimensions();
    if w > 16_383 || h > 16_383 {
        return Err("WebP cannot be larger than 16383 pixels. Resize it or pick another format.".into());
    }
    let encoder = webp::Encoder::from_rgba(image.as_raw(), w, h);
    let out = if lossless { encoder.encode_lossless() } else { encoder.encode(quality as f32) };
    Ok(out.to_vec())
}

fn encode_avif(image: &RgbaImage, quality: u32) -> Result<Vec<u8>, String> {
    let pixels: Vec<rgb::RGBA8> = image.pixels().map(|p| rgb::RGBA8::new(p[0], p[1], p[2], p[3])).collect();
    let view = ravif::Img::new(pixels.as_slice(), image.width() as usize, image.height() as usize);
    ravif::Encoder::new()
        .with_quality(quality as f32)
        .with_alpha_quality(quality as f32)
        .with_speed(7)
        .encode_rgba(view)
        .map(|r| r.avif_file)
        .map_err(|e| e.to_string())
}

fn encode_as(image: &RgbaImage, format: &str, quality: u32, lossless: bool) -> Result<Vec<u8>, String> {
    match format {
        "jpeg" => encode_jpeg(image, quality),
        "png" => encode_png(image, !lossless && quality < 80),
        "webp" => encode_webp(image, quality, lossless),
        _ => encode_avif(image, if lossless { 100 } else { quality }),
    }
}

/// The highest quality that fits, shrinking the picture only if the lowest quality does not.
fn fit_target(image: &RgbaImage, format: &str, ceiling: u32, limit: u64) -> Result<(Vec<u8>, (u32, u32)), String> {
    let mut current = image.clone();
    for _ in 0..12 {
        let size = current.dimensions();
        if format == "png" {
            for quality in [100, 50] {
                let data = encode_as(&current, format, quality, quality == 100)?;
                if (data.len() as u64) < limit {
                    return Ok((data, size));
                }
            }
        } else {
            let top = encode_as(&current, format, ceiling, false)?;
            if (top.len() as u64) < limit {
                return Ok((top, size));
            }
            let (mut low, mut high, mut best) = (20, ceiling.saturating_sub(1), None);
            while low <= high {
                let mid = (low + high) / 2;
                let data = encode_as(&current, format, mid, false)?;
                if (data.len() as u64) < limit {
                    best = Some(data);
                    low = mid + 1;
                } else {
                    high = mid - 1;
                }
            }
            if let Some(data) = best {
                return Ok((data, size));
            }
        }
        let next = (size.0 * 17 / 20, size.1 * 17 / 20);
        if next.0 < 16 || next.1 < 16 {
            break;
        }
        current = resize(&current, next, (0, 0, size.0, size.1))?;
    }
    Err("That size limit is too small for this picture.".into())
}

/// Sets the camera-rotation tag to "normal", because the pixels have already been turned.
fn reset_orientation(exif: &mut [u8]) {
    if exif.len() < 8 {
        return;
    }
    let little = &exif[..2] == b"II";
    let u16_at = |d: &[u8], i: usize| d.get(i..i + 2).map(|b| if little { u16::from_le_bytes([b[0], b[1]]) } else { u16::from_be_bytes([b[0], b[1]]) });
    let u32_at = |d: &[u8], i: usize| d.get(i..i + 4).map(|b| {
        let b = [b[0], b[1], b[2], b[3]];
        if little { u32::from_le_bytes(b) } else { u32::from_be_bytes(b) }
    });
    let Some(start) = u32_at(exif, 4).map(|v| v as usize) else { return };
    let Some(count) = u16_at(exif, start) else { return };
    for n in 0..usize::from(count) {
        let entry = start + 2 + n * 12;
        if u16_at(exif, entry) == Some(0x0112) && entry + 10 <= exif.len() {
            let one = if little { 1u16.to_le_bytes() } else { 1u16.to_be_bytes() };
            exif[entry + 8..entry + 10].copy_from_slice(&one);
        }
    }
}

/// Adds the colour profile, camera data and this app's marker to an encoded file.
fn tag(format: &str, data: Vec<u8>, icc: Option<&[u8]>, exif: Option<&[u8]>) -> Result<Vec<u8>, String> {
    let bytes = Bytes::from(data);
    let icc = icc.map(Bytes::copy_from_slice);
    let exif = exif.map(Bytes::copy_from_slice);
    let mut out = Vec::new();
    let bad = |e: img_parts::Error| format!("Could not write metadata: {e}");
    match format {
        "jpeg" => {
            let mut jpeg = Jpeg::from_bytes(bytes).map_err(bad)?;
            jpeg.set_icc_profile(icc);
            jpeg.set_exif(exif);
            let at = jpeg.segments().len().saturating_sub(1).min(1);
            jpeg.segments_mut().insert(at, JpegSegment::new_with_contents(0xFE, Bytes::from_static(MARK.as_bytes())));
            jpeg.encoder().write_to(&mut out).map_err(|e| e.to_string())?;
        }
        "png" => {
            let mut png = Png::from_bytes(bytes).map_err(bad)?;
            png.set_icc_profile(icc);
            png.set_exif(exif);
            let mut text = b"Software\0".to_vec();
            text.extend_from_slice(MARK.as_bytes());
            let at = png.chunks().len().saturating_sub(1);
            png.chunks_mut().insert(at, PngChunk::new(*b"tEXt", Bytes::from(text)));
            png.encoder().write_to(&mut out).map_err(|e| e.to_string())?;
        }
        "webp" => {
            let mut webp = WebP::from_bytes(bytes).map_err(bad)?;
            if icc.is_some() {
                webp.set_icc_profile(icc);
            }
            if exif.is_some() {
                webp.set_exif(exif);
            }
            webp.chunks_mut().push(RiffChunk::new(*b"GBRK", RiffContent::Data(Bytes::from_static(MARK.as_bytes()))));
            webp.encoder().write_to(&mut out).map_err(|e| e.to_string())?;
        }
        _ => return Ok(bytes.to_vec()),
    }
    Ok(out)
}

pub struct Encoded {
    pub data: Vec<u8>,
    pub format: &'static str,
    pub width: u32,
    pub height: u32,
    /// The source after the same crop and resize, for side-by-side comparison.
    pub reference: RgbaImage,
}

/// Compresses one image in memory.
pub fn encode(path: &Path, s: &PhotoSettings, avif: &AvifDecoder) -> Result<Encoded, String> {
    let data = std::fs::read(path).map_err(|e| e.to_string())?;
    let source = decode(path, &data, avif)?;
    let format = output_format(source.format, s);
    let rgba = source.image.to_rgba8();
    let (size, crop) = geometry(rgba.width(), rgba.height(), s);
    let mut picture = resize(&rgba, size, crop)?;

    // A profile only travels with RGB pixels; CMYK and grey ones were converted on the way in.
    let mut icc = source.icc.filter(|p| is_rgb_profile(p));
    if let Some(profile) = icc.as_deref() {
        // AVIF output carries no profile here, so its pixels are converted instead.
        if (s.srgb || !s.keep_icc || format == "avif") && to_srgb(&mut picture, profile) {
            icc = None;
        }
    }
    let exif = source.exif.filter(|_| !s.strip_metadata).map(|mut e| {
        reset_orientation(&mut e);
        e
    });

    let (out, (width, height)) = match s.target_bytes.filter(|v| *v > 0) {
        Some(limit) => {
            // Leave room for the metadata added afterwards.
            let extra = icc.as_ref().map_or(0, Vec::len) + exif.as_ref().map_or(0, Vec::len) + 512;
            let room = limit.saturating_sub(extra as u64);
            fit_target(&picture, format, if s.lossless { 100 } else { s.quality.max(1) }, room)?
        }
        None => (encode_as(&picture, format, s.quality, s.lossless)?, size),
    };
    let data = tag(format, out, icc.as_deref(), exif.as_deref())?;
    Ok(Encoded { data, format, width, height, reference: picture })
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PhotoResult {
    pub output_path: Option<String>,
    pub output_bytes: u64,
    pub source_bytes: u64,
    pub width: u32,
    pub height: u32,
    pub replaced: bool,
    /// optimized | low-quality | savings
    pub skipped: Option<String>,
}

fn unique(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let mut path = dir.join(format!("{stem}.{ext}"));
    let mut n = 2;
    while path.exists() {
        path = dir.join(format!("{stem} ({n}).{ext}"));
        n += 1;
    }
    path
}

/// Compresses one file and writes it where the settings say. `recycle` must never delete permanently.
pub fn process(
    path: &Path,
    s: &PhotoSettings,
    avif: &AvifDecoder,
    recycle: &dyn Fn(&Path) -> Result<(), String>,
) -> Result<PhotoResult, String> {
    let info = scan(path, avif);
    if let Some(error) = info.error {
        return Err(error);
    }
    let plan = plan(&info, s);
    let skipped = |reason: &str| PhotoResult {
        skipped: Some(reason.into()), source_bytes: info.size_bytes, output_bytes: info.size_bytes,
        width: info.width, height: info.height, ..Default::default()
    };
    // "Savings" is only a guess at this stage; the other two are facts about the file.
    if let Some(reason @ ("optimized" | "low-quality")) = plan.skip.as_deref() {
        return Ok(skipped(reason));
    }
    let encoded = encode(path, s, avif)?;
    let bytes = encoded.data.len() as u64;
    let same_shape = (encoded.width, encoded.height) == (info.width, info.height);
    let over_limit = s.target_bytes.is_some_and(|limit| info.size_bytes >= limit);
    let saved = 100.0 * (1.0 - bytes as f64 / info.size_bytes.max(1) as f64);
    if s.smart_skip && !s.force && same_shape && !over_limit && saved < s.min_savings {
        return Ok(skipped("savings"));
    }
    let replace = s.output == "replace";
    if replace && bytes >= info.size_bytes {
        return Ok(skipped("savings"));
    }

    let dir = path.parent().unwrap_or(Path::new("."));
    let out_dir = match s.output.as_str() {
        "folder" => s.folder.as_deref().filter(|f| !f.is_empty()).map(PathBuf::from).ok_or("Choose an output folder first")?,
        "subfolder" => dir.join("compressed"),
        _ => dir.to_path_buf(),
    };
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("Output folder: {e}"))?;
    let stem = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "image".into());
    let ext = match encoded.format {
        "jpeg" if extension_of(path) == "jpeg" => "jpeg",
        "jpeg" => "jpg",
        other => other,
    };
    let part = out_dir.join(format!("{stem}.{}.part", &uuid::Uuid::new_v4().simple().to_string()[..8]));
    std::fs::write(&part, &encoded.data).map_err(|e| format!("Could not write the output: {e}"))?;

    let finish = || -> Result<PathBuf, String> {
        if !replace {
            let suffix: String = if s.output == "suffix" {
                s.suffix.chars().filter(|c| !c.is_control() && !"<>:\"/\\|?*".contains(*c)).collect()
            } else {
                String::new()
            };
            let target = unique(&out_dir, &format!("{stem}{suffix}"), ext);
            std::fs::rename(&part, &target).map_err(|e| e.to_string())?;
            return Ok(target);
        }
        if s.backup {
            let backups = dir.join("_originals");
            std::fs::create_dir_all(&backups).map_err(|e| format!("Backup folder: {e}"))?;
            let name = unique(&backups, &stem, &extension_of(path));
            std::fs::copy(path, name).map_err(|e| format!("Backup failed, so nothing was replaced: {e}"))?;
        }
        recycle(path)?;
        let target = unique(dir, &stem, ext);
        std::fs::rename(&part, &target).map_err(|e| e.to_string())?;
        Ok(target)
    };
    let target = finish().inspect_err(|_| {
        let _ = std::fs::remove_file(&part);
    })?;
    Ok(PhotoResult {
        output_path: Some(target.to_string_lossy().into_owned()), output_bytes: bytes, source_bytes: info.size_bytes,
        width: encoded.width, height: encoded.height, replaced: replace, skipped: None,
    })
}
