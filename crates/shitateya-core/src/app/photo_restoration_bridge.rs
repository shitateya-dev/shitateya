//! Composition Root bridge for Photoshop Camera Raw / Lightroom-grade photo restoration.
//!
//! Unifies bounded PNG/JPEG/WebP/AVIF decoding (with strict pixel budget, magic-byte
//! consistency, and SVG disguise rejection), 6 studio-aligned presets plus manual
//! parameters, global `strength` blending with Straight Alpha isolation, post-blend
//! quantitative quality reporting, strict path/traversal/symlink/hardlink safety,
//! and atomic output file replacement on top of `photo_restoration::restore_photo_rgba`.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Cursor, Read, Write};
use std::panic::{self, AssertUnwindSafe};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::PngEncoder;
use image::{
    DynamicImage, ExtendedColorType, ImageEncoder, ImageFormat, ImageReader, Rgb, RgbImage,
    RgbaImage,
};
use serde::{Deserialize, Serialize};

use crate::app::CoreError;
use crate::features::render::domain::{
    restore_photo_rgba, NlmDenoiseConfig, PhotoDetailConfig, PhotoRestorationConfig, RenderError,
    DEFAULT_AVIF_QUALITY, DEFAULT_AVIF_SPEED, DEFAULT_JPEG_QUALITY, MAX_NLM_PATCH_RADIUS,
    MAX_NLM_SEARCH_RADIUS, MAX_PHOTO_RESTORATION_PIXELS, MAX_SHARPEN_AMOUNT, MAX_SHARPEN_RADIUS,
    MAX_SHARPEN_THRESHOLD, MIN_NLM_PATCH_RADIUS, MIN_NLM_SEARCH_RADIUS, MIN_SHARPEN_RADIUS,
};
use crate::shared::image_io::{encode_avif_rgba8, is_avif_bytes, reject_disguised_svg_file};

/// Maximum allowed encoded input image size (128 MiB).
pub const MAX_ENCODED_PHOTO_BYTES: u64 = 128 * 1024 * 1024;
const MAX_EXCLUSIVE_TMP_ATTEMPTS: usize = 1024;
const WEIGHT_EPS: f64 = 1e-12;
const MAX_NOISE_REDUCTION_DB: f64 = 60.0;

// Rec.709 Y/Cb/Cr constants matching `photo_restoration.rs`.
const KR: f64 = 0.2126;
const KG: f64 = 0.7152;
const KB: f64 = 0.0722;
const CB_SCALE: f64 = 2.0 * (1.0 - KB);
const CR_SCALE: f64 = 2.0 * (1.0 - KR);

static TEMP_PHOTO_RESTORE_SEQ: AtomicU64 = AtomicU64::new(1);

/// Supported raster formats for photo restoration file I/O.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PhotoRestoreImageFormat {
    Png,
    Jpeg,
    Webp,
    Avif,
}

impl PhotoRestoreImageFormat {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpeg",
            Self::Webp => "webp",
            Self::Avif => "avif",
        }
    }

    pub fn preserves_alpha(self) -> bool {
        !matches!(self, Self::Jpeg)
    }

    pub fn from_extension(path: &Path) -> Option<Self> {
        let ext = path.extension()?.to_str()?;
        match ext.to_ascii_lowercase().as_str() {
            "png" => Some(Self::Png),
            "jpg" | "jpeg" => Some(Self::Jpeg),
            "webp" => Some(Self::Webp),
            "avif" => Some(Self::Avif),
            _ => None,
        }
    }

    pub fn parse_strict(raw: &str) -> Result<Self, CoreError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "png" => Ok(Self::Png),
            "jpg" | "jpeg" => Ok(Self::Jpeg),
            "webp" => Ok(Self::Webp),
            "avif" => Ok(Self::Avif),
            other => Err(invalid(format!(
                "非対応の出力形式 '{other}' です（png, jpeg, webp, avif のいずれかを指定してください）。"
            ))),
        }
    }
}

/// Six studio-aligned built-in restoration presets (matching `photoRestorationUiEngine.ts`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PhotoRestorePreset {
    NightIso,
    PortraitSkin,
    HazeBacklight,
    ArchSharp,
    ProductMacro,
    FilmClean,
}

impl PhotoRestorePreset {
    pub const ALL: &'static [Self] = &[
        Self::NightIso,
        Self::PortraitSkin,
        Self::HazeBacklight,
        Self::ArchSharp,
        Self::ProductMacro,
        Self::FilmClean,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::NightIso => "night_iso",
            Self::PortraitSkin => "portrait_skin",
            Self::HazeBacklight => "haze_backlight",
            Self::ArchSharp => "arch_sharp",
            Self::ProductMacro => "product_macro",
            Self::FilmClean => "film_clean",
        }
    }

    pub fn parse_strict(raw: &str) -> Result<Self, CoreError> {
        match raw {
            "night_iso" => Ok(Self::NightIso),
            "portrait_skin" => Ok(Self::PortraitSkin),
            "haze_backlight" => Ok(Self::HazeBacklight),
            "arch_sharp" => Ok(Self::ArchSharp),
            "product_macro" => Ok(Self::ProductMacro),
            "film_clean" => Ok(Self::FilmClean),
            other => Err(invalid(format!(
                "未知のプリセット名 '{other}' です（night_iso, portrait_skin, haze_backlight, arch_sharp, product_macro, film_clean のいずれかを指定してください）。"
            ))),
        }
    }

    pub fn to_config(self) -> PhotoRestorationConfig {
        match self {
            Self::NightIso => PhotoRestorationConfig {
                denoise: NlmDenoiseConfig {
                    luma_strength: 0.68,
                    chroma_strength: 0.82,
                    patch_radius: 2,
                    search_radius: 6,
                },
                detail: PhotoDetailConfig {
                    dehaze: 0.18,
                    clarity: 0.12,
                    sharpen_amount: 0.45,
                    sharpen_radius: 1.1,
                    sharpen_threshold: 0.12,
                },
            },
            Self::PortraitSkin => PhotoRestorationConfig {
                denoise: NlmDenoiseConfig {
                    luma_strength: 0.42,
                    chroma_strength: 0.55,
                    patch_radius: 2,
                    search_radius: 6,
                },
                detail: PhotoDetailConfig {
                    dehaze: 0.06,
                    clarity: -0.18,
                    sharpen_amount: 0.38,
                    sharpen_radius: 0.9,
                    sharpen_threshold: 0.14,
                },
            },
            Self::HazeBacklight => PhotoRestorationConfig {
                denoise: NlmDenoiseConfig {
                    luma_strength: 0.16,
                    chroma_strength: 0.24,
                    patch_radius: 1,
                    search_radius: 6,
                },
                detail: PhotoDetailConfig {
                    dehaze: 0.65,
                    clarity: 0.32,
                    sharpen_amount: 0.72,
                    sharpen_radius: 1.5,
                    sharpen_threshold: 0.06,
                },
            },
            Self::ArchSharp => PhotoRestorationConfig {
                denoise: NlmDenoiseConfig {
                    luma_strength: 0.12,
                    chroma_strength: 0.20,
                    patch_radius: 1,
                    search_radius: 6,
                },
                detail: PhotoDetailConfig {
                    dehaze: 0.28,
                    clarity: 0.44,
                    sharpen_amount: 1.25,
                    sharpen_radius: 1.0,
                    sharpen_threshold: 0.08,
                },
            },
            Self::ProductMacro => PhotoRestorationConfig {
                denoise: NlmDenoiseConfig {
                    luma_strength: 0.22,
                    chroma_strength: 0.35,
                    patch_radius: 1,
                    search_radius: 6,
                },
                detail: PhotoDetailConfig {
                    dehaze: 0.20,
                    clarity: 0.38,
                    sharpen_amount: 1.10,
                    sharpen_radius: 0.8,
                    sharpen_threshold: 0.10,
                },
            },
            Self::FilmClean => PhotoRestorationConfig {
                denoise: NlmDenoiseConfig {
                    luma_strength: 0.32,
                    chroma_strength: 0.74,
                    patch_radius: 3,
                    search_radius: 6,
                },
                detail: PhotoDetailConfig {
                    dehaze: 0.14,
                    clarity: 0.16,
                    sharpen_amount: 0.58,
                    sharpen_radius: 1.8,
                    sharpen_threshold: 0.09,
                },
            },
        }
    }
}

/// Request payload for end-to-end file-based photo restoration.
#[derive(Debug, Clone, Default)]
pub struct PhotoRestorationFileRequest {
    pub input_path: PathBuf,
    pub output_path: PathBuf,
    pub preset: Option<String>,
    pub luma_denoise: Option<f64>,
    pub chroma_denoise: Option<f64>,
    pub patch_radius: Option<u32>,
    pub search_radius: Option<u32>,
    pub dehaze: Option<f64>,
    pub clarity: Option<f64>,
    pub sharpen_amount: Option<f64>,
    pub sharpen_radius: Option<f64>,
    pub sharpen_threshold: Option<f64>,
    pub strength: Option<f64>,
    pub output_format: Option<String>,
    pub quality: Option<u32>,
    pub speed: Option<u32>,
    pub overwrite: bool,
}

/// Quantitative before/after report returned after successful photo restoration.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PhotoRestorationFileReport {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub input_format: String,
    pub output_format: String,
    pub applied_preset: Option<String>,
    pub strength: f64,
    pub active_pixels: u64,
    pub transparent_pixels: u64,
    pub alpha_preserved: bool,
    pub luma_noise_reduction_score: f64,
    pub chroma_noise_reduction_score: f64,
    pub noise_reduction_db: f64,
    pub sharpness_delta: f64,
    pub dehaze_contrast_gain: f64,
    pub estimated_atmospheric_light: [f64; 3],
    pub mean_transmission: f64,
    pub mean_abs_delta_rgb: f64,
    pub output_bytes: u64,
    pub elapsed_ms: u64,
}

struct TempFileGuard {
    path: PathBuf,
    armed: bool,
}

impl TempFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn invalid(msg: impl Into<String>) -> CoreError {
    CoreError::Render(RenderError::InvalidRequest(msg.into()))
}

fn backend(msg: impl Into<String>) -> CoreError {
    CoreError::Render(RenderError::Backend(msg.into()))
}

#[inline]
fn norm_zero(v: f64) -> f64 {
    if !v.is_finite() || v == 0.0 {
        0.0
    } else {
        v
    }
}

fn has_parent_dir(path: &Path) -> bool {
    path.components().any(|c| matches!(c, Component::ParentDir))
}

fn validate_non_empty_no_traversal(path: &Path, label: &str) -> Result<(), CoreError> {
    if path.as_os_str().is_empty() || path.to_string_lossy().trim().is_empty() {
        return Err(invalid(format!("{label} が空です。")));
    }
    if has_parent_dir(path) {
        return Err(invalid(format!(
            "{label} に親ディレクトリ参照（..）は使用できません: '{}'",
            path.display()
        )));
    }
    Ok(())
}

fn normalize_lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn resolve_comparison_path(path: &Path) -> PathBuf {
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(path))
            .unwrap_or_else(|_| path.to_path_buf())
    };
    if let Ok(canon) = fs::canonicalize(&abs) {
        return canon;
    }
    if let (Some(parent), Some(file_name)) = (abs.parent(), abs.file_name()) {
        if let Ok(canon_parent) = fs::canonicalize(parent) {
            return canon_parent.join(file_name);
        }
    }
    normalize_lexical(&abs)
}

fn is_same_file_identity(input_path: &Path, output_path: &Path) -> bool {
    if resolve_comparison_path(input_path) == resolve_comparison_path(output_path) {
        return true;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if let (Ok(mi), Ok(mo)) = (
            fs::symlink_metadata(input_path),
            fs::symlink_metadata(output_path),
        ) {
            if mi.dev() == mo.dev() && mi.ino() == mo.ino() {
                return true;
            }
        }
    }
    false
}

fn validate_output_path_guard(
    input_path: &Path,
    output_path: &Path,
    overwrite: bool,
) -> Result<(), CoreError> {
    let parent = match output_path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let parent_meta = fs::metadata(parent).map_err(|err| {
        invalid(format!(
            "出力先ディレクトリが存在しません: '{}' ({err})",
            parent.display()
        ))
    })?;
    if !parent_meta.is_dir() {
        return Err(invalid(format!(
            "出力先の親パスがディレクトリではありません: '{}'",
            parent.display()
        )));
    }

    if let Ok(out_meta) = fs::symlink_metadata(output_path) {
        let ft = out_meta.file_type();
        if ft.is_symlink() {
            return Err(invalid(format!(
                "出力先パスがシンボリックリンクです。通常ファイルパスを指定してください: '{}'",
                output_path.display()
            )));
        }
        if ft.is_dir() {
            return Err(invalid(format!(
                "出力先パスがディレクトリです。ファイルパスを指定してください: '{}'",
                output_path.display()
            )));
        }
        if !ft.is_file() {
            return Err(invalid(format!(
                "出力先パスが通常ファイルではありません: '{}'",
                output_path.display()
            )));
        }
        if is_same_file_identity(input_path, output_path) {
            return Err(invalid(
                "入力画像と同一のファイルへ上書き出力することはできません。別の出力パスを指定してください。",
            ));
        }
        if !overwrite {
            return Err(invalid(format!(
                "出力先ファイルはすでに存在します（上書きする場合は overwrite/--overwrite を指定してください）: '{}'",
                output_path.display()
            )));
        }
    } else if is_same_file_identity(input_path, output_path) {
        return Err(invalid(
            "入力画像と同一のファイルへ上書き出力することはできません。別の出力パスを指定してください。",
        ));
    }

    Ok(())
}

fn validate_io_paths(
    input_path: &Path,
    output_path: &Path,
    explicit_output_format: Option<&str>,
    overwrite: bool,
) -> Result<(PhotoRestoreImageFormat, PhotoRestoreImageFormat), CoreError> {
    validate_non_empty_no_traversal(input_path, "入力画像パス（input_path）")?;
    validate_non_empty_no_traversal(output_path, "出力画像パス（output_path）")?;

    let input_ext_fmt = PhotoRestoreImageFormat::from_extension(input_path).ok_or_else(|| {
        invalid(format!(
            "非対応の入力拡張子です（.png, .jpg, .jpeg, .webp, .avif のみ対応）: '{}'",
            input_path.display()
        ))
    })?;
    let output_ext_fmt = PhotoRestoreImageFormat::from_extension(output_path).ok_or_else(|| {
        invalid(format!(
            "非対応の出力拡張子です（.png, .jpg, .jpeg, .webp, .avif のみ対応）: '{}'",
            output_path.display()
        ))
    })?;

    if let Some(raw_fmt) = explicit_output_format {
        let parsed = PhotoRestoreImageFormat::parse_strict(raw_fmt)?;
        if parsed != output_ext_fmt {
            return Err(invalid(format!(
                "指定された output_format（{}）が出力ファイル拡張子（{}）と一致しません。",
                parsed.as_str(),
                output_ext_fmt.as_str()
            )));
        }
    }

    let input_meta = fs::symlink_metadata(input_path).map_err(|err| {
        invalid(format!(
            "入力画像ファイルが見つかりません: '{}' ({err})",
            input_path.display()
        ))
    })?;
    if input_meta.file_type().is_symlink() {
        return Err(invalid(format!(
            "入力画像パスがシンボリックリンクです。通常ファイルパスを指定してください: '{}'",
            input_path.display()
        )));
    }
    if !input_meta.file_type().is_file() {
        return Err(invalid(format!(
            "入力画像パスが通常ファイルではありません: '{}'",
            input_path.display()
        )));
    }
    if input_meta.len() > MAX_ENCODED_PHOTO_BYTES {
        return Err(invalid(format!(
            "入力画像ファイルサイズが上限（{} MB）を超えています。",
            MAX_ENCODED_PHOTO_BYTES / (1024 * 1024)
        )));
    }

    validate_output_path_guard(input_path, output_path, overwrite)?;
    Ok((input_ext_fmt, output_ext_fmt))
}

fn validate_f64_opt(
    name: &str,
    value: Option<f64>,
    min: f64,
    max: f64,
) -> Result<Option<f64>, CoreError> {
    let Some(v) = value else {
        return Ok(None);
    };
    if !v.is_finite() || v < min || v > max {
        return Err(invalid(format!(
            "{name} は有限数（{min}..={max}）で指定してください（指定値: {v}）。"
        )));
    }
    Ok(Some(v))
}

fn validate_u32_opt(
    name: &str,
    value: Option<u32>,
    min: u32,
    max: u32,
) -> Result<Option<u32>, CoreError> {
    let Some(v) = value else {
        return Ok(None);
    };
    if !(min..=max).contains(&v) {
        return Err(invalid(format!(
            "{name} は {min}..={max} の整数で指定してください（指定値: {v}）。"
        )));
    }
    Ok(Some(v))
}

fn resolve_config_and_options(
    req: &PhotoRestorationFileRequest,
) -> Result<(Option<String>, PhotoRestorationConfig, f64, u8, u8), CoreError> {
    let (applied_preset, mut cfg) = match req.preset.as_deref() {
        Some(raw) => {
            let preset = PhotoRestorePreset::parse_strict(raw)?;
            (Some(preset.as_str().to_string()), preset.to_config())
        }
        None => (None, PhotoRestorationConfig::default()),
    };

    if let Some(v) = validate_f64_opt("luma_denoise", req.luma_denoise, 0.0, 1.0)? {
        cfg.denoise.luma_strength = v as f32;
    }
    if let Some(v) = validate_f64_opt("chroma_denoise", req.chroma_denoise, 0.0, 1.0)? {
        cfg.denoise.chroma_strength = v as f32;
    }
    if let Some(v) = validate_u32_opt(
        "patch_radius",
        req.patch_radius,
        MIN_NLM_PATCH_RADIUS,
        MAX_NLM_PATCH_RADIUS,
    )? {
        cfg.denoise.patch_radius = v;
    }
    if let Some(v) = validate_u32_opt(
        "search_radius",
        req.search_radius,
        MIN_NLM_SEARCH_RADIUS,
        MAX_NLM_SEARCH_RADIUS,
    )? {
        cfg.denoise.search_radius = v;
    }
    if let Some(v) = validate_f64_opt("dehaze", req.dehaze, 0.0, 1.0)? {
        cfg.detail.dehaze = v as f32;
    }
    if let Some(v) = validate_f64_opt("clarity", req.clarity, -1.0, 1.0)? {
        cfg.detail.clarity = v as f32;
    }
    if let Some(v) = validate_f64_opt(
        "sharpen_amount",
        req.sharpen_amount,
        0.0,
        f64::from(MAX_SHARPEN_AMOUNT),
    )? {
        cfg.detail.sharpen_amount = v as f32;
    }
    if let Some(v) = validate_f64_opt(
        "sharpen_radius",
        req.sharpen_radius,
        f64::from(MIN_SHARPEN_RADIUS),
        f64::from(MAX_SHARPEN_RADIUS),
    )? {
        cfg.detail.sharpen_radius = v as f32;
    }
    if let Some(v) = validate_f64_opt(
        "sharpen_threshold",
        req.sharpen_threshold,
        0.0,
        f64::from(MAX_SHARPEN_THRESHOLD),
    )? {
        cfg.detail.sharpen_threshold = v as f32;
    }

    let strength = validate_f64_opt("strength", req.strength, 0.0, 1.0)?.unwrap_or(1.0);
    let quality = validate_u32_opt("quality", req.quality, 1, 100)?.map(|v| v as u8);
    let speed = validate_u32_opt("speed", req.speed, 1, 10)?.map(|v| v as u8);
    cfg.validate()?;

    let resolved_quality = quality.unwrap_or(u8::MAX); // sentinel resolved per format below
    let resolved_speed = speed.unwrap_or(DEFAULT_AVIF_SPEED);
    Ok((
        applied_preset,
        cfg,
        norm_zero(strength),
        resolved_quality,
        resolved_speed,
    ))
}

fn read_bounded_bytes(path: &Path) -> Result<Vec<u8>, CoreError> {
    let file = File::open(path).map_err(|err| {
        invalid(format!(
            "入力画像ファイルを開けません: '{}' ({err})",
            path.display()
        ))
    })?;
    let meta = file.metadata().map_err(|err| {
        invalid(format!(
            "入力画像ファイルの情報を取得できません: '{}' ({err})",
            path.display()
        ))
    })?;
    if !meta.file_type().is_file() {
        return Err(invalid(format!(
            "入力画像パスが通常ファイルではありません: '{}'",
            path.display()
        )));
    }
    if meta.len() > MAX_ENCODED_PHOTO_BYTES {
        return Err(invalid(format!(
            "入力画像ファイルサイズが上限（{} MB）を超えています。",
            MAX_ENCODED_PHOTO_BYTES / (1024 * 1024)
        )));
    }
    let mut buf = Vec::with_capacity((meta.len() as usize).min(4 * 1024 * 1024));
    file.take(MAX_ENCODED_PHOTO_BYTES + 1)
        .read_to_end(&mut buf)
        .map_err(|err| {
            invalid(format!(
                "入力画像ファイルの読み込みに失敗しました: '{}' ({err})",
                path.display()
            ))
        })?;
    if (buf.len() as u64) > MAX_ENCODED_PHOTO_BYTES {
        return Err(invalid(format!(
            "入力画像ファイルサイズが上限（{} MB）を超えています。",
            MAX_ENCODED_PHOTO_BYTES / (1024 * 1024)
        )));
    }
    Ok(buf)
}

fn detect_image_format_from_bytes(bytes: &[u8]) -> Option<PhotoRestoreImageFormat> {
    if is_avif_bytes(bytes) {
        return Some(PhotoRestoreImageFormat::Avif);
    }
    match image::guess_format(bytes).ok()? {
        ImageFormat::Png => Some(PhotoRestoreImageFormat::Png),
        ImageFormat::Jpeg => Some(PhotoRestoreImageFormat::Jpeg),
        ImageFormat::WebP => Some(PhotoRestoreImageFormat::Webp),
        _ => None,
    }
}

fn verify_pixel_budget(width: u32, height: u32, label: &str) -> Result<(), CoreError> {
    if width == 0 || height == 0 {
        return Err(invalid(format!(
            "{label} の画像寸法が不正です（{width}x{height}）。"
        )));
    }
    let px = (width as usize)
        .checked_mul(height as usize)
        .ok_or_else(|| {
            invalid(format!(
                "{label} の画像寸法が桁あふれしました（{width}x{height}）。"
            ))
        })?;
    if px > MAX_PHOTO_RESTORATION_PIXELS {
        return Err(invalid(format!(
            "{label} の画素数（{px}）が上限（{MAX_PHOTO_RESTORATION_PIXELS}）を超えています。"
        )));
    }
    Ok(())
}

fn decode_photo_bounded(
    path: &Path,
    expected_fmt: PhotoRestoreImageFormat,
) -> Result<RgbaImage, CoreError> {
    reject_disguised_svg_file(path).map_err(invalid)?;
    let bytes = read_bounded_bytes(path)?;
    let detected = detect_image_format_from_bytes(&bytes).ok_or_else(|| {
        invalid(format!(
            "入力画像の内容が非対応または破損しています: '{}'",
            path.display()
        ))
    })?;
    if detected != expected_fmt {
        return Err(invalid(format!(
            "入力画像の拡張子（{}）と実データ形式（{}）が一致しません: '{}'",
            expected_fmt.as_str(),
            detected.as_str(),
            path.display()
        )));
    }

    if detected == PhotoRestoreImageFormat::Avif {
        // Enforce MAX_PHOTO_RESTORATION_PIXELS directly via heifer (not image_io's 16384^2 cap).
        let options = heifer::Options::new().with_max_pixels(MAX_PHOTO_RESTORATION_PIXELS as u64);
        let decoded = panic::catch_unwind(AssertUnwindSafe(|| {
            heifer::decode_srgb_rgba8(&bytes, &options).map_err(|err| err.to_string())
        }))
        .map_err(|_| invalid("AVIF デコーダーが予期せず終了しました。"))?
        .map_err(|err| {
            invalid(format!(
                "AVIF 画像をデコードできません（上限超過または破損）: {err}"
            ))
        })?;
        verify_pixel_budget(decoded.width, decoded.height, "入力 AVIF")?;
        return RgbaImage::from_raw(decoded.width, decoded.height, decoded.data)
            .ok_or_else(|| invalid("AVIF デコード後の画素バッファ長が寸法と一致しません。"));
    }

    let img_fmt = match detected {
        PhotoRestoreImageFormat::Png => ImageFormat::Png,
        PhotoRestoreImageFormat::Jpeg => ImageFormat::Jpeg,
        PhotoRestoreImageFormat::Webp => ImageFormat::WebP,
        PhotoRestoreImageFormat::Avif => unreachable!(),
    };

    let (w, h) = panic::catch_unwind(AssertUnwindSafe(|| {
        let mut reader = ImageReader::new(Cursor::new(&bytes));
        reader.set_format(img_fmt);
        reader.into_dimensions().map_err(|err| err.to_string())
    }))
    .map_err(|_| invalid("画像ヘッダー解析中に予期せず終了しました。"))?
    .map_err(|err| {
        invalid(format!(
            "入力画像のヘッダーが破損しています: '{}' ({err})",
            path.display()
        ))
    })?;
    verify_pixel_budget(w, h, "入力画像")?;

    let decoded = panic::catch_unwind(AssertUnwindSafe(|| {
        let mut reader = ImageReader::new(Cursor::new(&bytes));
        reader.set_format(img_fmt);
        reader.decode().map_err(|err| err.to_string())
    }))
    .map_err(|_| invalid("画像デコーダーが予期せず終了しました。"))?
    .map_err(|err| {
        invalid(format!(
            "入力画像をデコードできません（破損または非対応形式）: '{}' ({err})",
            path.display()
        ))
    })?;
    verify_pixel_budget(decoded.width(), decoded.height(), "入力画像")?;
    Ok(decoded.to_rgba8())
}

fn flatten_rgba_on_white(rgba: &RgbaImage) -> RgbImage {
    let (w, h) = rgba.dimensions();
    let mut rgb = RgbImage::new(w, h);
    for (dst, src) in rgb.pixels_mut().zip(rgba.pixels()) {
        let a = f64::from(src[3]) / 255.0;
        let inv = 1.0 - a;
        let r = (f64::from(src[0]) * a + 255.0 * inv)
            .round()
            .clamp(0.0, 255.0) as u8;
        let g = (f64::from(src[1]) * a + 255.0 * inv)
            .round()
            .clamp(0.0, 255.0) as u8;
        let b = (f64::from(src[2]) * a + 255.0 * inv)
            .round()
            .clamp(0.0, 255.0) as u8;
        *dst = Rgb([r, g, b]);
    }
    rgb
}

fn encode_photo_bytes(
    rgba8: &[u8],
    width: u32,
    height: u32,
    output_format: PhotoRestoreImageFormat,
    quality_opt: u8,
    speed: u8,
) -> Result<Vec<u8>, CoreError> {
    let mut out = Vec::new();
    match output_format {
        PhotoRestoreImageFormat::Png => {
            PngEncoder::new(&mut out)
                .write_image(rgba8, width, height, ExtendedColorType::Rgba8)
                .map_err(|err| backend(format!("修復 PNG のエンコードに失敗しました: {err}")))?;
        }
        PhotoRestoreImageFormat::Jpeg => {
            let img = RgbaImage::from_raw(width, height, rgba8.to_vec())
                .ok_or_else(|| backend("修復 RGBA バッファ長が寸法と一致しません。"))?;
            let rgb = flatten_rgba_on_white(&img);
            let q = if quality_opt == u8::MAX {
                DEFAULT_JPEG_QUALITY
            } else {
                quality_opt
            };
            let mut cursor = Cursor::new(&mut out);
            JpegEncoder::new_with_quality(&mut cursor, q)
                .encode_image(&rgb)
                .map_err(|err| backend(format!("修復 JPEG のエンコードに失敗しました: {err}")))?;
        }
        PhotoRestoreImageFormat::Webp => {
            let img = RgbaImage::from_raw(width, height, rgba8.to_vec())
                .ok_or_else(|| backend("修復 RGBA バッファ長が寸法と一致しません。"))?;
            let mut cursor = Cursor::new(&mut out);
            DynamicImage::ImageRgba8(img)
                .write_to(&mut cursor, ImageFormat::WebP)
                .map_err(|err| backend(format!("修復 WebP のエンコードに失敗しました: {err}")))?;
        }
        PhotoRestoreImageFormat::Avif => {
            let q = if quality_opt == u8::MAX {
                DEFAULT_AVIF_QUALITY
            } else {
                quality_opt
            };
            out = encode_avif_rgba8(width, height, rgba8, q, speed)
                .map_err(|err| backend(format!("修復 AVIF のエンコードに失敗しました: {err}")))?;
        }
    }
    Ok(out)
}

fn blend_rgba8_strength(input: &[u8], restored: &[u8], strength: f64) -> Vec<u8> {
    if strength == 0.0 {
        return input.to_vec();
    }
    if strength == 1.0 {
        return restored.to_vec();
    }
    let inv = 1.0 - strength;
    let mut out = Vec::with_capacity(input.len());
    for (inp, res) in input
        .as_chunks::<4>()
        .0
        .iter()
        .zip(restored.as_chunks::<4>().0)
    {
        if inp[3] == 0 {
            out.extend_from_slice(inp);
        } else {
            let r = (f64::from(inp[0]) * inv + f64::from(res[0]) * strength)
                .round()
                .clamp(0.0, 255.0) as u8;
            let g = (f64::from(inp[1]) * inv + f64::from(res[1]) * strength)
                .round()
                .clamp(0.0, 255.0) as u8;
            let b = (f64::from(inp[2]) * inv + f64::from(res[2]) * strength)
                .round()
                .clamp(0.0, 255.0) as u8;
            out.extend_from_slice(&[r, g, b, inp[3]]);
        }
    }
    out
}

#[inline]
fn rgb_to_ycbcr(r: f64, g: f64, b: f64) -> (f64, f64, f64) {
    let y = KR * r + KG * g + KB * b;
    let cb = (b - y) / CB_SCALE;
    let cr = (r - y) / CR_SCALE;
    (y, cb, cr)
}

fn measure_hf_ycbcr_energy(rgba8: &[u8], width: usize, height: usize) -> (f64, f64, bool) {
    if width < 2 || height < 2 {
        return (0.0, 0.0, false);
    }
    let mut sum_y = 0.0;
    let mut sum_c = 0.0;
    let mut count = 0_u64;

    for y in 0..height {
        for x in 0..width {
            let base = (y * width + x) * 4;
            if rgba8[base + 3] == 0 {
                continue;
            }
            let (yc, cbc, crc) = rgb_to_ycbcr(
                f64::from(rgba8[base]) / 255.0,
                f64::from(rgba8[base + 1]) / 255.0,
                f64::from(rgba8[base + 2]) / 255.0,
            );
            let mut ny = 0.0;
            let mut ncb = 0.0;
            let mut ncr = 0.0;
            let mut nc = 0_u32;
            let neighbors = [
                (x.wrapping_sub(1), y, x > 0),
                (x + 1, y, x + 1 < width),
                (x, y.wrapping_sub(1), y > 0),
                (x, y + 1, y + 1 < height),
            ];
            for (nx, nyi, in_bounds) in neighbors {
                if !in_bounds {
                    continue;
                }
                let nbase = (nyi * width + nx) * 4;
                if rgba8[nbase + 3] == 0 {
                    continue;
                }
                let (yn, cbn, crn) = rgb_to_ycbcr(
                    f64::from(rgba8[nbase]) / 255.0,
                    f64::from(rgba8[nbase + 1]) / 255.0,
                    f64::from(rgba8[nbase + 2]) / 255.0,
                );
                ny += yn;
                ncb += cbn;
                ncr += crn;
                nc += 1;
            }
            if nc == 0 {
                continue;
            }
            let inv = 1.0 / f64::from(nc);
            let dy = yc - ny * inv;
            let dcb = cbc - ncb * inv;
            let dcr = crc - ncr * inv;
            sum_y += dy * dy;
            sum_c += dcb * dcb + dcr * dcr;
            count += 1;
        }
    }

    if count == 0 {
        (0.0, 0.0, false)
    } else {
        let inv = 1.0 / (count as f64);
        (sum_y * inv, sum_c * inv, true)
    }
}

fn measure_rms_sobel_magnitude(rgba8: &[u8], width: usize, height: usize) -> f64 {
    if width < 3 || height < 3 {
        return 0.0;
    }
    let sample_luma = |x: usize, y: usize, fallback: f64| -> f64 {
        let base = (y * width + x) * 4;
        if rgba8[base + 3] == 0 {
            fallback
        } else {
            KR * (f64::from(rgba8[base]) / 255.0)
                + KG * (f64::from(rgba8[base + 1]) / 255.0)
                + KB * (f64::from(rgba8[base + 2]) / 255.0)
        }
    };

    let mut sum_sq = 0.0;
    let mut count = 0_u64;
    for y in 1..(height - 1) {
        for x in 1..(width - 1) {
            let base = (y * width + x) * 4;
            if rgba8[base + 3] == 0 {
                continue;
            }
            let c = KR * (f64::from(rgba8[base]) / 255.0)
                + KG * (f64::from(rgba8[base + 1]) / 255.0)
                + KB * (f64::from(rgba8[base + 2]) / 255.0);
            let p00 = sample_luma(x - 1, y - 1, c);
            let p01 = sample_luma(x, y - 1, c);
            let p02 = sample_luma(x + 1, y - 1, c);
            let p10 = sample_luma(x - 1, y, c);
            let p12 = sample_luma(x + 1, y, c);
            let p20 = sample_luma(x - 1, y + 1, c);
            let p21 = sample_luma(x, y + 1, c);
            let p22 = sample_luma(x + 1, y + 1, c);

            let gx = -p00 + p02 - 2.0 * p10 + 2.0 * p12 - p20 + p22;
            let gy = -p00 - 2.0 * p01 - p02 + p20 + 2.0 * p21 + p22;
            sum_sq += gx * gx + gy * gy;
            count += 1;
        }
    }

    if count == 0 {
        0.0
    } else {
        (sum_sq / (count as f64)).sqrt()
    }
}

fn measure_luma_std_dev(rgba8: &[u8]) -> f64 {
    let mut sum = 0.0;
    let mut sum_sq = 0.0;
    let mut count = 0_u64;
    for px in rgba8.as_chunks::<4>().0 {
        if px[3] == 0 {
            continue;
        }
        let y = KR * (f64::from(px[0]) / 255.0)
            + KG * (f64::from(px[1]) / 255.0)
            + KB * (f64::from(px[2]) / 255.0);
        sum += y;
        sum_sq += y * y;
        count += 1;
    }
    if count == 0 {
        return 0.0;
    }
    let inv = 1.0 / (count as f64);
    let mean = sum * inv;
    let var = (sum_sq * inv - mean * mean).max(0.0);
    var.sqrt()
}

struct PostBlendMetrics {
    active_pixels: u64,
    transparent_pixels: u64,
    luma_noise_reduction_score: f64,
    chroma_noise_reduction_score: f64,
    noise_reduction_db: f64,
    sharpness_delta: f64,
    dehaze_contrast_gain: f64,
    mean_abs_delta_rgb: f64,
}

fn compute_post_blend_metrics(
    input_rgba: &[u8],
    final_rgba: &[u8],
    width: usize,
    height: usize,
    config: &PhotoRestorationConfig,
    strength: f64,
) -> PostBlendMetrics {
    let mut active_pixels = 0_u64;
    let mut transparent_pixels = 0_u64;
    let mut abs_delta_sum = 0.0_f64;
    for (inp, out) in input_rgba
        .as_chunks::<4>()
        .0
        .iter()
        .zip(final_rgba.as_chunks::<4>().0)
    {
        let a = inp[3];
        if a > 0 {
            active_pixels += 1;
            let dr = (i32::from(out[0]) - i32::from(inp[0])).unsigned_abs();
            let dg = (i32::from(out[1]) - i32::from(inp[1])).unsigned_abs();
            let db = (i32::from(out[2]) - i32::from(inp[2])).unsigned_abs();
            abs_delta_sum += f64::from(dr + dg + db) / 3.0;
        }
        if a < 255 {
            transparent_pixels += 1;
        }
    }

    if active_pixels == 0 || strength == 0.0 {
        return PostBlendMetrics {
            active_pixels,
            transparent_pixels,
            luma_noise_reduction_score: 0.0,
            chroma_noise_reduction_score: 0.0,
            noise_reduction_db: 0.0,
            sharpness_delta: 0.0,
            dehaze_contrast_gain: 0.0,
            mean_abs_delta_rgb: 0.0,
        };
    }

    let mean_abs_delta_rgb = abs_delta_sum / (active_pixels as f64);

    let denoise_active = config.denoise.luma_strength > 0.0 || config.denoise.chroma_strength > 0.0;
    let (luma_score, chroma_score, noise_reduction_db) = if denoise_active {
        let (ey_in, ec_in, has_pair) = measure_hf_ycbcr_energy(input_rgba, width, height);
        let (ey_out, ec_out, _) = measure_hf_ycbcr_energy(final_rgba, width, height);
        let ly = if config.denoise.luma_strength > 0.0 && has_pair && ey_in > WEIGHT_EPS {
            ((ey_in - ey_out) / ey_in).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let lc = if config.denoise.chroma_strength > 0.0 && has_pair && ec_in > WEIGHT_EPS {
            ((ec_in - ec_out) / ec_in).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let e_in = ey_in + ec_in;
        let e_out = ey_out + ec_out;
        let db = if !has_pair || e_in <= WEIGHT_EPS {
            0.0
        } else if e_out <= WEIGHT_EPS {
            MAX_NOISE_REDUCTION_DB
        } else {
            (10.0 * (e_in / e_out).log10()).clamp(-MAX_NOISE_REDUCTION_DB, MAX_NOISE_REDUCTION_DB)
        };
        (ly, lc, db)
    } else {
        (0.0, 0.0, 0.0)
    };

    let sharp_before = measure_rms_sobel_magnitude(input_rgba, width, height);
    let sharp_after = measure_rms_sobel_magnitude(final_rgba, width, height);
    let sharpness_delta = sharp_after - sharp_before;

    let std_before = measure_luma_std_dev(input_rgba);
    let std_after = measure_luma_std_dev(final_rgba);
    let dehaze_contrast_gain = std_after - std_before;

    PostBlendMetrics {
        active_pixels,
        transparent_pixels,
        luma_noise_reduction_score: norm_zero(luma_score),
        chroma_noise_reduction_score: norm_zero(chroma_score),
        noise_reduction_db: norm_zero(noise_reduction_db),
        sharpness_delta: norm_zero(sharpness_delta),
        dehaze_contrast_gain: norm_zero(dehaze_contrast_gain),
        mean_abs_delta_rgb: norm_zero(mean_abs_delta_rgb),
    }
}

fn write_bytes_atomic(
    input_path: &Path,
    output_path: &Path,
    bytes: &[u8],
    overwrite: bool,
) -> Result<(), CoreError> {
    let parent = match output_path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let file_name = output_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("output.img");
    let pid = std::process::id();

    let (mut guard, mut file) = (0..MAX_EXCLUSIVE_TMP_ATTEMPTS)
        .find_map(|_| {
            let seq = TEMP_PHOTO_RESTORE_SEQ.fetch_add(1, Ordering::Relaxed);
            let tmp_path = parent.join(format!(".{file_name}.shitateya-restore-{pid}-{seq}.tmp"));
            match OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&tmp_path)
            {
                Ok(f) => Some(Ok((TempFileGuard::new(tmp_path), f))),
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists => None,
                Err(err) => Some(Err(backend(format!(
                    "一時ファイルの確保に失敗しました: '{}' ({err})",
                    tmp_path.display()
                )))),
            }
        })
        .unwrap_or_else(|| {
            Err(backend(format!(
                "一時ファイルの作成試行上限に達しました: '{}'",
                output_path.display()
            )))
        })?;

    file.write_all(bytes)
        .map_err(|err| backend(format!("修復画像の書き込みに失敗しました: {err}")))?;
    file.flush()
        .map_err(|err| backend(format!("修復画像のフラッシュに失敗しました: {err}")))?;
    file.sync_all()
        .map_err(|err| backend(format!("修復画像のディスク同期に失敗しました: {err}")))?;
    drop(file);

    // Re-check output guards immediately before atomic commit.
    validate_output_path_guard(input_path, output_path, overwrite)?;
    fs::rename(&guard.path, output_path).map_err(|err| {
        backend(format!(
            "出力ファイルの確定配置に失敗しました: '{}' ({err})",
            output_path.display()
        ))
    })?;
    guard.disarm();
    Ok(())
}

/// Executes pure-Rust photo restoration end-to-end from disk image to atomic output file.
pub fn execute_photo_restoration_file(
    req: &PhotoRestorationFileRequest,
) -> Result<PhotoRestorationFileReport, CoreError> {
    let started = Instant::now();
    let (applied_preset, config, strength, quality_opt, speed) = resolve_config_and_options(req)?;
    let (input_fmt, output_fmt) = validate_io_paths(
        &req.input_path,
        &req.output_path,
        req.output_format.as_deref(),
        req.overwrite,
    )?;

    let input_img = decode_photo_bounded(&req.input_path, input_fmt)?;
    let (width, height) = input_img.dimensions();
    let input_rgba = input_img.as_raw();

    let (final_rgba, estimated_atmospheric_light, mean_transmission) = if strength == 0.0 {
        (input_rgba.to_vec(), [0.0, 0.0, 0.0], 1.0)
    } else {
        let result = restore_photo_rgba(input_rgba, width, height, &config)?;
        let blended = blend_rgba8_strength(input_rgba, &result.rgba8, strength);
        let (atm, trans) = if config.detail.dehaze > 0.0 && result.stats.active_pixels > 0 {
            (
                [
                    norm_zero(result.stats.estimated_atmospheric_light[0]),
                    norm_zero(result.stats.estimated_atmospheric_light[1]),
                    norm_zero(result.stats.estimated_atmospheric_light[2]),
                ],
                norm_zero(result.stats.mean_transmission),
            )
        } else {
            ([0.0, 0.0, 0.0], 1.0)
        };
        (blended, atm, trans)
    };

    let metrics = compute_post_blend_metrics(
        input_rgba,
        &final_rgba,
        width as usize,
        height as usize,
        &config,
        strength,
    );

    let encoded = encode_photo_bytes(&final_rgba, width, height, output_fmt, quality_opt, speed)?;
    let output_bytes = encoded.len() as u64;

    write_bytes_atomic(&req.input_path, &req.output_path, &encoded, req.overwrite)?;

    let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    Ok(PhotoRestorationFileReport {
        output_path: req.output_path.to_string_lossy().to_string(),
        width,
        height,
        input_format: input_fmt.as_str().to_string(),
        output_format: output_fmt.as_str().to_string(),
        applied_preset,
        strength,
        active_pixels: metrics.active_pixels,
        transparent_pixels: metrics.transparent_pixels,
        alpha_preserved: output_fmt.preserves_alpha(),
        luma_noise_reduction_score: metrics.luma_noise_reduction_score,
        chroma_noise_reduction_score: metrics.chroma_noise_reduction_score,
        noise_reduction_db: metrics.noise_reduction_db,
        sharpness_delta: metrics.sharpness_delta,
        dehaze_contrast_gain: metrics.dehaze_contrast_gain,
        estimated_atmospheric_light,
        mean_transmission,
        mean_abs_delta_rgb: metrics.mean_abs_delta_rgb,
        output_bytes,
        elapsed_ms,
    })
}
