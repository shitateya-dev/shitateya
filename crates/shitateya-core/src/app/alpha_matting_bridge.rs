//! Composition Root bridge for pure-Rust color-guided alpha matting and
//! foreground boundary color decontamination.
//!
//! Unifies bounded PNG/JPEG/WebP/AVIF decoding (strict pixel budget, magic-byte
//! consistency, and SVG disguise rejection), trimap luminance decoding with
//! exact dimension verification, Straight Alpha PNG and optional grayscale L8
//! matte PNG encoding, deterministic spill diagnostics, strict path / traversal
//! / symlink / hardlink safety, and atomic single/two-file output commitment
//! with full backup rollback across same or distinct parent directories.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Cursor, Read, Write};
use std::panic::{self, AssertUnwindSafe};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use image::codecs::png::PngEncoder;
use image::{ExtendedColorType, ImageEncoder, ImageFormat, ImageReader, RgbaImage};
use serde::{Deserialize, Serialize};

use crate::app::CoreError;
use crate::features::render::domain::{
    extract_guided_alpha_matte, AlphaMattingConfig, RenderError, DEFAULT_GUIDED_EPS,
    DEFAULT_GUIDED_RADIUS, DEFAULT_MATTING_ITERATIONS, MAX_ALPHA_MATTING_PIXELS,
    MAX_FEATHER_RADIUS, MAX_GUIDED_EPS, MAX_GUIDED_RADIUS, MAX_MATTING_ITERATIONS, MIN_GUIDED_EPS,
    MIN_GUIDED_RADIUS, MIN_MATTING_ITERATIONS, TRIMAP_BACKGROUND,
};
use crate::shared::image_io::{is_avif_bytes, reject_disguised_svg_file};

/// Maximum allowed encoded input image / trimap size (128 MiB).
pub const MAX_ENCODED_ALPHA_MATTING_IMAGE_BYTES: u64 = 128 * 1024 * 1024;
const MAX_EXCLUSIVE_TMP_ATTEMPTS: usize = 1024;

static TEMP_ALPHA_MATTING_SEQ: AtomicU64 = AtomicU64::new(1);

/// Supported raster formats for alpha matting input image and trimap files.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AlphaMattingInputFormat {
    Png,
    Jpeg,
    Webp,
    Avif,
}

impl AlphaMattingInputFormat {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpeg",
            Self::Webp => "webp",
            Self::Avif => "avif",
        }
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
}

/// Request payload for end-to-end file-based color-guided alpha matting.
#[derive(Debug, Clone, Default)]
pub struct AlphaMattingImageRequest {
    pub input_path: PathBuf,
    pub trimap_path: PathBuf,
    pub output_path: PathBuf,
    pub output_matte_path: Option<PathBuf>,
    pub radius: Option<u32>,
    pub epsilon: Option<f64>,
    pub iterations: Option<u32>,
    pub edge_shift: Option<f64>,
    pub feather_radius: Option<u32>,
    pub contrast_boost: Option<f64>,
    pub decontaminate_strength: Option<f64>,
    pub overwrite: bool,
}

/// Deterministic diagnostics and quantitative report returned after alpha matting.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AlphaMattingImageReport {
    pub output_path: String,
    pub output_matte_path: Option<String>,
    pub width: u32,
    pub height: u32,
    pub input_format: String,
    pub trimap_format: String,
    pub output_format: String,
    pub radius: u32,
    pub epsilon: f64,
    pub iterations: u32,
    pub edge_shift: f64,
    pub feather_radius: u32,
    pub contrast_boost: f64,
    pub decontaminate_strength: f64,
    pub foreground_pixels: u64,
    pub background_pixels: u64,
    pub unknown_pixels: u64,
    pub semi_transparent_pixels: u64,
    pub decontaminated_pixels: u64,
    pub transparent_normalized_pixels: u64,
    pub mean_unknown_alpha: f64,
    pub spill_green_mean_after: f64,
    pub spill_blue_mean_after: f64,
    pub output_bytes: u64,
    pub matte_bytes: Option<u64>,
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

struct ResolvedRequest {
    input_fmt: AlphaMattingInputFormat,
    trimap_fmt: AlphaMattingInputFormat,
    config: AlphaMattingConfig,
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

fn is_png_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("png"))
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

fn is_same_file_identity(path_a: &Path, path_b: &Path) -> bool {
    if resolve_comparison_path(path_a) == resolve_comparison_path(path_b) {
        return true;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if let (Ok(ma), Ok(mb)) = (fs::symlink_metadata(path_a), fs::symlink_metadata(path_b)) {
            if ma.dev() == mb.dev() && ma.ino() == mb.ino() {
                return true;
            }
        }
    }
    false
}

fn validate_regular_input_meta(path: &Path, label: &str, max_bytes: u64) -> Result<(), CoreError> {
    let meta = fs::symlink_metadata(path).map_err(|err| {
        invalid(format!(
            "{label} ファイルが見つかりません: '{}' ({err})",
            path.display()
        ))
    })?;
    if meta.file_type().is_symlink() {
        return Err(invalid(format!(
            "{label} がシンボリックリンクです。通常ファイルパスを指定してください: '{}'",
            path.display()
        )));
    }
    if !meta.file_type().is_file() {
        return Err(invalid(format!(
            "{label} が通常ファイルではありません: '{}'",
            path.display()
        )));
    }
    if meta.len() > max_bytes {
        return Err(invalid(format!(
            "{label} のファイルサイズが上限（{} MB）を超えています。",
            max_bytes / (1024 * 1024)
        )));
    }
    Ok(())
}

fn validate_output_path_guard(
    excluded_paths: &[&Path],
    output_path: &Path,
    overwrite: bool,
    label: &str,
) -> Result<bool, CoreError> {
    let parent = match output_path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let parent_meta = fs::metadata(parent).map_err(|err| {
        invalid(format!(
            "{label} の出力先ディレクトリが存在しません: '{}' ({err})",
            parent.display()
        ))
    })?;
    if !parent_meta.is_dir() {
        return Err(invalid(format!(
            "{label} の親パスがディレクトリではありません: '{}'",
            parent.display()
        )));
    }

    let existed = match fs::symlink_metadata(output_path) {
        Ok(out_meta) => {
            let ft = out_meta.file_type();
            if ft.is_symlink() {
                return Err(invalid(format!(
                    "{label} がシンボリックリンクです。通常ファイルパスを指定してください: '{}'",
                    output_path.display()
                )));
            }
            if ft.is_dir() {
                return Err(invalid(format!(
                    "{label} がディレクトリです。ファイルパスを指定してください: '{}'",
                    output_path.display()
                )));
            }
            if !ft.is_file() {
                return Err(invalid(format!(
                    "{label} が通常ファイルではありません: '{}'",
                    output_path.display()
                )));
            }
            for excluded in excluded_paths {
                if is_same_file_identity(excluded, output_path) {
                    return Err(invalid(format!(
                        "{label} を入力または別の出力と同一のファイルへ上書き出力することはできません: '{}'",
                        output_path.display()
                    )));
                }
            }
            if !overwrite {
                return Err(invalid(format!(
                    "{label} はすでに存在します（上書きする場合は overwrite/--overwrite を指定してください）: '{}'",
                    output_path.display()
                )));
            }
            true
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            for excluded in excluded_paths {
                if is_same_file_identity(excluded, output_path) {
                    return Err(invalid(format!(
                        "{label} を入力または別の出力と同一のファイルへ上書き出力することはできません: '{}'",
                        output_path.display()
                    )));
                }
            }
            false
        }
        Err(err) => {
            return Err(invalid(format!(
                "{label} の状態を確認できません: '{}' ({err})",
                output_path.display()
            )));
        }
    };

    Ok(existed)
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

fn resolve_request(req: &AlphaMattingImageRequest) -> Result<ResolvedRequest, CoreError> {
    validate_non_empty_no_traversal(&req.input_path, "入力画像パス（input_path）")?;
    validate_non_empty_no_traversal(&req.trimap_path, "トライマップパス（trimap_path）")?;
    validate_non_empty_no_traversal(&req.output_path, "出力画像パス（output_path）")?;

    let input_fmt = AlphaMattingInputFormat::from_extension(&req.input_path).ok_or_else(|| {
        invalid(format!(
            "非対応の入力画像拡張子です（.png, .jpg, .jpeg, .webp, .avif のみ対応）: '{}'",
            req.input_path.display()
        ))
    })?;
    let trimap_fmt =
        AlphaMattingInputFormat::from_extension(&req.trimap_path).ok_or_else(|| {
            invalid(format!(
                "非対応のトライマップ拡張子です（.png, .jpg, .jpeg, .webp, .avif のみ対応）: '{}'",
                req.trimap_path.display()
            ))
        })?;
    if !is_png_extension(&req.output_path) {
        return Err(invalid(format!(
            "output_path は透過 RGBA8 保持のため .png 拡張子のみ対応しています: '{}'",
            req.output_path.display()
        )));
    }

    if let Some(ref matte_path) = req.output_matte_path {
        validate_non_empty_no_traversal(matte_path, "出力マットパス（output_matte_path）")?;
        if !is_png_extension(matte_path) {
            return Err(invalid(format!(
                "output_matte_path はグレースケール PNG のため .png 拡張子のみ対応しています: '{}'",
                matte_path.display()
            )));
        }
    }

    let radius = validate_u32_opt("radius", req.radius, MIN_GUIDED_RADIUS, MAX_GUIDED_RADIUS)?
        .unwrap_or(DEFAULT_GUIDED_RADIUS);
    let epsilon = norm_zero(
        validate_f64_opt("epsilon", req.epsilon, MIN_GUIDED_EPS, MAX_GUIDED_EPS)?
            .unwrap_or(DEFAULT_GUIDED_EPS),
    );
    let iterations = validate_u32_opt(
        "iterations",
        req.iterations,
        MIN_MATTING_ITERATIONS,
        MAX_MATTING_ITERATIONS,
    )?
    .unwrap_or(DEFAULT_MATTING_ITERATIONS);
    let edge_shift =
        norm_zero(validate_f64_opt("edge_shift", req.edge_shift, -1.0, 1.0)?.unwrap_or(0.0));
    let feather_radius =
        validate_u32_opt("feather_radius", req.feather_radius, 0, MAX_FEATHER_RADIUS)?.unwrap_or(0);
    let contrast_boost =
        norm_zero(validate_f64_opt("contrast_boost", req.contrast_boost, 0.0, 1.0)?.unwrap_or(0.0));
    let decontaminate_strength = norm_zero(
        validate_f64_opt(
            "decontaminate_strength",
            req.decontaminate_strength,
            0.0,
            1.0,
        )?
        .unwrap_or(1.0),
    );

    let config = AlphaMattingConfig {
        radius,
        epsilon,
        iterations,
        edge_shift,
        feather_radius,
        contrast_boost,
        decontaminate_strength,
    };
    config.validate()?;

    validate_regular_input_meta(
        &req.input_path,
        "入力画像（input_path）",
        MAX_ENCODED_ALPHA_MATTING_IMAGE_BYTES,
    )?;
    validate_regular_input_meta(
        &req.trimap_path,
        "トライマップ（trimap_path）",
        MAX_ENCODED_ALPHA_MATTING_IMAGE_BYTES,
    )?;

    if let Some(ref matte_path) = req.output_matte_path {
        validate_output_path_guard(
            &[
                req.input_path.as_path(),
                req.trimap_path.as_path(),
                req.output_path.as_path(),
            ],
            matte_path,
            req.overwrite,
            "出力マットパス（output_matte_path）",
        )?;
        validate_output_path_guard(
            &[
                req.input_path.as_path(),
                req.trimap_path.as_path(),
                matte_path.as_path(),
            ],
            &req.output_path,
            req.overwrite,
            "出力画像パス（output_path）",
        )?;
    } else {
        validate_output_path_guard(
            &[req.input_path.as_path(), req.trimap_path.as_path()],
            &req.output_path,
            req.overwrite,
            "出力画像パス（output_path）",
        )?;
    }

    Ok(ResolvedRequest {
        input_fmt,
        trimap_fmt,
        config,
    })
}

fn read_bounded_bytes(path: &Path, label: &str, max_bytes: u64) -> Result<Vec<u8>, CoreError> {
    let file = File::open(path).map_err(|err| {
        invalid(format!(
            "{label} ファイルを開けません: '{}' ({err})",
            path.display()
        ))
    })?;
    let meta = file.metadata().map_err(|err| {
        invalid(format!(
            "{label} ファイルの情報を取得できません: '{}' ({err})",
            path.display()
        ))
    })?;
    if !meta.file_type().is_file() {
        return Err(invalid(format!(
            "{label} が通常ファイルではありません: '{}'",
            path.display()
        )));
    }
    if meta.len() > max_bytes {
        return Err(invalid(format!(
            "{label} のファイルサイズが上限（{} MB）を超えています。",
            max_bytes / (1024 * 1024)
        )));
    }
    let mut buf = Vec::with_capacity((meta.len() as usize).min(4 * 1024 * 1024));
    file.take(max_bytes + 1)
        .read_to_end(&mut buf)
        .map_err(|err| {
            invalid(format!(
                "{label} ファイルの読み込みに失敗しました: '{}' ({err})",
                path.display()
            ))
        })?;
    if (buf.len() as u64) > max_bytes {
        return Err(invalid(format!(
            "{label} のファイルサイズが上限（{} MB）を超えています。",
            max_bytes / (1024 * 1024)
        )));
    }
    Ok(buf)
}

fn detect_image_format_from_bytes(bytes: &[u8]) -> Option<AlphaMattingInputFormat> {
    if is_avif_bytes(bytes) {
        return Some(AlphaMattingInputFormat::Avif);
    }
    match image::guess_format(bytes).ok()? {
        ImageFormat::Png => Some(AlphaMattingInputFormat::Png),
        ImageFormat::Jpeg => Some(AlphaMattingInputFormat::Jpeg),
        ImageFormat::WebP => Some(AlphaMattingInputFormat::Webp),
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
    if px > MAX_ALPHA_MATTING_PIXELS {
        return Err(invalid(format!(
            "{label} の画素数（{px}）が上限（{MAX_ALPHA_MATTING_PIXELS}）を超えています。"
        )));
    }
    Ok(())
}

fn decode_image_bounded(
    path: &Path,
    expected_fmt: AlphaMattingInputFormat,
    label: &str,
) -> Result<RgbaImage, CoreError> {
    reject_disguised_svg_file(path).map_err(invalid)?;
    let bytes = read_bounded_bytes(path, label, MAX_ENCODED_ALPHA_MATTING_IMAGE_BYTES)?;
    let detected = detect_image_format_from_bytes(&bytes).ok_or_else(|| {
        invalid(format!(
            "{label} の内容が非対応または破損しています: '{}'",
            path.display()
        ))
    })?;
    if detected != expected_fmt {
        return Err(invalid(format!(
            "{label} の拡張子（{}）と実データ形式（{}）が一致しません: '{}'",
            expected_fmt.as_str(),
            detected.as_str(),
            path.display()
        )));
    }

    if detected == AlphaMattingInputFormat::Avif {
        let options = heifer::Options::new().with_max_pixels(MAX_ALPHA_MATTING_PIXELS as u64);
        let decoded = panic::catch_unwind(AssertUnwindSafe(|| {
            heifer::decode_srgb_rgba8(&bytes, &options).map_err(|err| err.to_string())
        }))
        .map_err(|_| invalid(format!("{label} AVIF デコーダーが予期せず終了しました。")))?
        .map_err(|err| {
            invalid(format!(
                "{label} AVIF 画像をデコードできません（上限超過または破損）: {err}"
            ))
        })?;
        verify_pixel_budget(decoded.width, decoded.height, label)?;
        return RgbaImage::from_raw(decoded.width, decoded.height, decoded.data).ok_or_else(|| {
            invalid(format!(
                "{label} AVIF デコード後の画素バッファ長が寸法と一致しません。"
            ))
        });
    }

    let img_fmt = match detected {
        AlphaMattingInputFormat::Png => ImageFormat::Png,
        AlphaMattingInputFormat::Jpeg => ImageFormat::Jpeg,
        AlphaMattingInputFormat::Webp => ImageFormat::WebP,
        AlphaMattingInputFormat::Avif => unreachable!(),
    };

    let (w, h) = panic::catch_unwind(AssertUnwindSafe(|| {
        let mut reader = ImageReader::new(Cursor::new(&bytes));
        reader.set_format(img_fmt);
        reader.into_dimensions().map_err(|err| err.to_string())
    }))
    .map_err(|_| {
        invalid(format!(
            "{label} 画像ヘッダー解析中に予期せず終了しました。"
        ))
    })?
    .map_err(|err| {
        invalid(format!(
            "{label} のヘッダーが破損しています: '{}' ({err})",
            path.display()
        ))
    })?;
    verify_pixel_budget(w, h, label)?;

    let decoded = panic::catch_unwind(AssertUnwindSafe(|| {
        let mut reader = ImageReader::new(Cursor::new(&bytes));
        reader.set_format(img_fmt);
        reader.decode().map_err(|err| err.to_string())
    }))
    .map_err(|_| invalid(format!("{label} 画像デコーダーが予期せず終了しました。")))?
    .map_err(|err| {
        invalid(format!(
            "{label} をデコードできません（破損または非対応形式）: '{}' ({err})",
            path.display()
        ))
    })?;
    verify_pixel_budget(decoded.width(), decoded.height(), label)?;
    Ok(decoded.to_rgba8())
}

fn trimap_rgba_to_labels(trimap_rgba: &[u8]) -> Vec<u8> {
    trimap_rgba
        .as_chunks::<4>()
        .0
        .iter()
        .map(|px| {
            if px[3] == 0 {
                TRIMAP_BACKGROUND
            } else {
                // Exact integer luma: for grayscale (r == g == b == v), (256 * v + 128) >> 8 == v.
                let y =
                    (u32::from(px[0]) * 77 + u32::from(px[1]) * 150 + u32::from(px[2]) * 29 + 128)
                        >> 8;
                y.min(255) as u8
            }
        })
        .collect()
}

fn encode_rgba8_png(rgba8: &[u8], width: u32, height: u32) -> Result<Vec<u8>, CoreError> {
    let mut out = Vec::new();
    PngEncoder::new(&mut out)
        .write_image(rgba8, width, height, ExtendedColorType::Rgba8)
        .map_err(|err| backend(format!("出力透過 PNG のエンコードに失敗しました: {err}")))?;
    Ok(out)
}

fn encode_l8_png(luma: &[u8], width: u32, height: u32) -> Result<Vec<u8>, CoreError> {
    let mut out = Vec::new();
    PngEncoder::new(&mut out)
        .write_image(luma, width, height, ExtendedColorType::L8)
        .map_err(|err| backend(format!("出力マット PNG のエンコードに失敗しました: {err}")))?;
    Ok(out)
}

/// Computes `(transparent_normalized_pixels, spill_green_mean_after, spill_blue_mean_after)`
/// directly from Straight Alpha RGBA8 output pixels using deterministic sequential `f64` math.
fn measure_output_diagnostics(output_rgba8: &[u8]) -> (u64, f64, f64) {
    let mut transparent_normalized_pixels = 0_u64;
    let mut semi_count = 0_u64;
    let mut spill_green_sum = 0.0_f64;
    let mut spill_blue_sum = 0.0_f64;

    for px in output_rgba8.as_chunks::<4>().0 {
        let a = px[3];
        if a == 0 {
            if px[0] == 0 && px[1] == 0 && px[2] == 0 {
                transparent_normalized_pixels += 1;
            }
        } else if a < 255 {
            semi_count += 1;
            let r = px[0];
            let g = px[1];
            let b = px[2];
            spill_green_sum += f64::from(g.saturating_sub(r.max(b))) / 255.0;
            spill_blue_sum += f64::from(b.saturating_sub(r.max(g))) / 255.0;
        }
    }

    if semi_count > 0 {
        let inv = semi_count as f64;
        (
            transparent_normalized_pixels,
            norm_zero(spill_green_sum / inv),
            norm_zero(spill_blue_sum / inv),
        )
    } else {
        (transparent_normalized_pixels, 0.0, 0.0)
    }
}

fn create_exclusive_temp_file(
    target_path: &Path,
    tag: &str,
) -> Result<(TempFileGuard, File), CoreError> {
    let parent = match target_path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let file_name = target_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("output");
    let pid = std::process::id();

    (0..MAX_EXCLUSIVE_TMP_ATTEMPTS)
        .find_map(|_| {
            let seq = TEMP_ALPHA_MATTING_SEQ.fetch_add(1, Ordering::Relaxed);
            let tmp_path = parent.join(format!(
                ".{file_name}.shitateya-matte-{tag}-{pid}-{seq}.tmp"
            ));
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
                target_path.display()
            )))
        })
}

fn stage_bytes_to_temp(
    target_path: &Path,
    bytes: &[u8],
    tag: &str,
    label: &str,
) -> Result<TempFileGuard, CoreError> {
    let (guard, mut file) = create_exclusive_temp_file(target_path, tag)?;
    file.write_all(bytes)
        .map_err(|err| backend(format!("{label} の書き込みに失敗しました: {err}")))?;
    file.flush()
        .map_err(|err| backend(format!("{label} のフラッシュに失敗しました: {err}")))?;
    file.sync_all()
        .map_err(|err| backend(format!("{label} のディスク同期に失敗しました: {err}")))?;
    drop(file);
    Ok(guard)
}

fn commit_single_file_atomic(
    excluded_paths: &[&Path],
    output_path: &Path,
    bytes: &[u8],
    overwrite: bool,
    label: &str,
) -> Result<(), CoreError> {
    let mut tmp_guard = stage_bytes_to_temp(output_path, bytes, "fg", label)?;
    let _ = validate_output_path_guard(excluded_paths, output_path, overwrite, label)?;
    fs::rename(&tmp_guard.path, output_path).map_err(|err| {
        backend(format!(
            "{label} の確定配置に失敗しました: '{}' ({err})",
            output_path.display()
        ))
    })?;
    tmp_guard.disarm();
    Ok(())
}

fn commit_foreground_and_matte_atomic(
    fg_excluded: &[&Path],
    fg_path: &Path,
    fg_bytes: &[u8],
    matte_excluded: &[&Path],
    matte_path: &Path,
    matte_bytes: &[u8],
    overwrite: bool,
) -> Result<(), CoreError> {
    commit_foreground_and_matte_atomic_with_rename(
        fg_excluded,
        fg_path,
        fg_bytes,
        matte_excluded,
        matte_path,
        matte_bytes,
        overwrite,
        |from, to| fs::rename(from, to),
    )
}

#[allow(clippy::too_many_arguments)]
fn commit_foreground_and_matte_atomic_with_rename<F>(
    fg_excluded: &[&Path],
    fg_path: &Path,
    fg_bytes: &[u8],
    matte_excluded: &[&Path],
    matte_path: &Path,
    matte_bytes: &[u8],
    overwrite: bool,
    mut rename_fn: F,
) -> Result<(), CoreError>
where
    F: FnMut(&Path, &Path) -> io::Result<()>,
{
    let mut fg_tmp = stage_bytes_to_temp(fg_path, fg_bytes, "fg", "出力透過 PNG")?;
    let mut matte_tmp = stage_bytes_to_temp(matte_path, matte_bytes, "matte", "出力マット PNG")?;

    let fg_existed = validate_output_path_guard(
        fg_excluded,
        fg_path,
        overwrite,
        "出力画像パス（output_path）",
    )?;
    let _ = validate_output_path_guard(
        matte_excluded,
        matte_path,
        overwrite,
        "出力マットパス（output_matte_path）",
    )?;

    // Back up any existing foreground PNG so a second-rename failure restores its exact bytes.
    // If restoration itself fails, disarm the backup guard to preserve the backup on disk.
    let mut fg_backup: Option<TempFileGuard> = if fg_existed {
        let (bak_guard, bak_file) = create_exclusive_temp_file(fg_path, "fgbak")?;
        drop(bak_file);
        rename_fn(fg_path, &bak_guard.path).map_err(|err| {
            backend(format!(
                "既存出力透過 PNG の退避に失敗しました: '{}' ({err})",
                fg_path.display()
            ))
        })?;
        Some(bak_guard)
    } else {
        None
    };

    if let Err(err) = rename_fn(&fg_tmp.path, fg_path) {
        if let Some(ref mut bak) = fg_backup {
            let _ = fs::rename(&bak.path, fg_path);
            // Always disarm so a failed restore preserves the backup file instead of deleting it.
            bak.disarm();
        }
        return Err(backend(format!(
            "出力透過 PNG の確定配置に失敗しました: '{}' ({err})",
            fg_path.display()
        )));
    }
    fg_tmp.disarm();

    if let Err(err) = rename_fn(&matte_tmp.path, matte_path) {
        if let Some(ref mut bak) = fg_backup {
            let _ = fs::rename(&bak.path, fg_path);
            // Always disarm so a failed restore preserves the backup file instead of deleting it.
            bak.disarm();
        } else {
            let _ = fs::remove_file(fg_path);
        }
        return Err(backend(format!(
            "出力マット PNG の確定配置に失敗しました: '{}' ({err})",
            matte_path.display()
        )));
    }
    matte_tmp.disarm();
    // `fg_backup` drops here and removes the obsolete backup file after both commits succeed.
    Ok(())
}

/// Executes pure-Rust color-guided alpha matting and foreground boundary color
/// decontamination from disk to atomic Straight Alpha PNG (and optional L8 matte PNG).
pub fn execute_alpha_matting_image_file(
    req: &AlphaMattingImageRequest,
) -> Result<AlphaMattingImageReport, CoreError> {
    let started = Instant::now();
    let ResolvedRequest {
        input_fmt,
        trimap_fmt,
        config,
    } = resolve_request(req)?;

    let input_img = decode_image_bounded(&req.input_path, input_fmt, "入力画像（input_path）")?;
    let trimap_img =
        decode_image_bounded(&req.trimap_path, trimap_fmt, "トライマップ（trimap_path）")?;

    let (width, height) = input_img.dimensions();
    let (tw, th) = trimap_img.dimensions();
    if width != tw || height != th {
        return Err(invalid(format!(
            "入力画像（{width}x{height}）とトライマップ（{tw}x{th}）の寸法が一致しません。"
        )));
    }

    let trimap_labels = trimap_rgba_to_labels(trimap_img.as_raw());
    let result =
        extract_guided_alpha_matte(width, height, input_img.as_raw(), &trimap_labels, &config)?;

    let (transparent_normalized_pixels, spill_green_mean_after, spill_blue_mean_after) =
        measure_output_diagnostics(&result.foreground_rgba8);

    let fg_png_bytes = encode_rgba8_png(&result.foreground_rgba8, width, height)?;
    let output_bytes = fg_png_bytes.len() as u64;

    let (output_matte_path, matte_bytes) = if let Some(ref matte_path) = req.output_matte_path {
        let matte_png_bytes = encode_l8_png(&result.alpha_matte, width, height)?;
        let len = matte_png_bytes.len() as u64;
        commit_foreground_and_matte_atomic(
            &[
                req.input_path.as_path(),
                req.trimap_path.as_path(),
                matte_path.as_path(),
            ],
            &req.output_path,
            &fg_png_bytes,
            &[
                req.input_path.as_path(),
                req.trimap_path.as_path(),
                req.output_path.as_path(),
            ],
            matte_path,
            &matte_png_bytes,
            req.overwrite,
        )?;
        (Some(matte_path.to_string_lossy().to_string()), Some(len))
    } else {
        commit_single_file_atomic(
            &[req.input_path.as_path(), req.trimap_path.as_path()],
            &req.output_path,
            &fg_png_bytes,
            req.overwrite,
            "出力画像パス（output_path）",
        )?;
        (None, None)
    };

    let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    Ok(AlphaMattingImageReport {
        output_path: req.output_path.to_string_lossy().to_string(),
        output_matte_path,
        width,
        height,
        input_format: input_fmt.as_str().to_string(),
        trimap_format: trimap_fmt.as_str().to_string(),
        output_format: "png".to_string(),
        radius: config.radius,
        epsilon: norm_zero(config.epsilon),
        iterations: config.iterations,
        edge_shift: norm_zero(config.edge_shift),
        feather_radius: config.feather_radius,
        contrast_boost: norm_zero(config.contrast_boost),
        decontaminate_strength: norm_zero(config.decontaminate_strength),
        foreground_pixels: result.report.foreground_pixels as u64,
        background_pixels: result.report.background_pixels as u64,
        unknown_pixels: result.report.unknown_pixels as u64,
        semi_transparent_pixels: result.report.semi_transparent_pixels as u64,
        decontaminated_pixels: result.report.decontaminated_pixels as u64,
        transparent_normalized_pixels,
        mean_unknown_alpha: norm_zero(result.report.mean_unknown_alpha),
        spill_green_mean_after,
        spill_blue_mean_after,
        output_bytes,
        matte_bytes,
        elapsed_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn count_matte_tmp(dir: &Path) -> usize {
        fs::read_dir(dir)
            .expect("read dir")
            .filter_map(Result::ok)
            .filter(|e| {
                e.file_name()
                    .to_string_lossy()
                    .contains(".shitateya-matte-")
            })
            .count()
    }

    #[test]
    fn two_file_commit_rolls_back_all_combinations_including_distinct_dirs() {
        let root = std::env::temp_dir().join(format!(
            "shitateya-matte-rollback-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        let dir_fg = root.join("fg_dir");
        let dir_matte = root.join("matte_dir");
        fs::create_dir_all(&dir_fg).expect("create fg dir");
        fs::create_dir_all(&dir_matte).expect("create matte dir");

        let src_in = root.join("src.png");
        fs::write(&src_in, b"src").expect("write src");

        // (a) Second rename fails: new fg + new matte (distinct parent dirs).
        let fg_a = dir_fg.join("a_out.png");
        let matte_a = dir_matte.join("a_matte.png");
        let res_a = commit_foreground_and_matte_atomic_with_rename(
            &[src_in.as_path(), matte_a.as_path()],
            &fg_a,
            b"new-fg",
            &[src_in.as_path(), fg_a.as_path()],
            &matte_a,
            b"new-matte",
            false,
            |from, to| {
                if to == matte_a {
                    Err(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        "simulated matte rename failure",
                    ))
                } else {
                    fs::rename(from, to)
                }
            },
        );
        assert!(res_a.is_err());
        assert!(!fg_a.exists());
        assert!(!matte_a.exists());
        assert_eq!(count_matte_tmp(&dir_fg), 0);
        assert_eq!(count_matte_tmp(&dir_matte), 0);

        // (b) Second rename fails: existing fg + existing matte.
        let fg_b = dir_fg.join("b_out.png");
        let matte_b = dir_matte.join("b_matte.png");
        fs::write(&fg_b, b"orig-fg-b").expect("write orig fg b");
        fs::write(&matte_b, b"orig-matte-b").expect("write orig matte b");
        let res_b = commit_foreground_and_matte_atomic_with_rename(
            &[src_in.as_path(), matte_b.as_path()],
            &fg_b,
            b"updated-fg-b",
            &[src_in.as_path(), fg_b.as_path()],
            &matte_b,
            b"updated-matte-b",
            true,
            |from, to| {
                if to == matte_b {
                    Err(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        "simulated matte overwrite failure",
                    ))
                } else {
                    fs::rename(from, to)
                }
            },
        );
        assert!(res_b.is_err());
        assert_eq!(fs::read(&fg_b).expect("read restored fg b"), b"orig-fg-b");
        assert_eq!(
            fs::read(&matte_b).expect("read untouched matte b"),
            b"orig-matte-b"
        );
        assert_eq!(count_matte_tmp(&dir_fg), 0);
        assert_eq!(count_matte_tmp(&dir_matte), 0);

        // (c) Second rename fails: existing fg + new matte.
        let fg_c = dir_fg.join("c_out.png");
        let matte_c = dir_matte.join("c_matte.png");
        fs::write(&fg_c, b"orig-fg-c").expect("write orig fg c");
        let res_c = commit_foreground_and_matte_atomic_with_rename(
            &[src_in.as_path(), matte_c.as_path()],
            &fg_c,
            b"updated-fg-c",
            &[src_in.as_path(), fg_c.as_path()],
            &matte_c,
            b"new-matte-c",
            true,
            |from, to| {
                if to == matte_c {
                    Err(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        "simulated matte new failure",
                    ))
                } else {
                    fs::rename(from, to)
                }
            },
        );
        assert!(res_c.is_err());
        assert_eq!(fs::read(&fg_c).expect("read restored fg c"), b"orig-fg-c");
        assert!(!matte_c.exists());
        assert_eq!(count_matte_tmp(&dir_fg), 0);
        assert_eq!(count_matte_tmp(&dir_matte), 0);

        // (d) Second rename fails: new fg + existing matte.
        let fg_d = dir_fg.join("d_out.png");
        let matte_d = dir_matte.join("d_matte.png");
        fs::write(&matte_d, b"orig-matte-d").expect("write orig matte d");
        let res_d = commit_foreground_and_matte_atomic_with_rename(
            &[src_in.as_path(), matte_d.as_path()],
            &fg_d,
            b"new-fg-d",
            &[src_in.as_path(), fg_d.as_path()],
            &matte_d,
            b"updated-matte-d",
            true,
            |from, to| {
                if to == matte_d {
                    Err(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        "simulated matte overwrite failure d",
                    ))
                } else {
                    fs::rename(from, to)
                }
            },
        );
        assert!(res_d.is_err());
        assert!(!fg_d.exists());
        assert_eq!(
            fs::read(&matte_d).expect("read untouched matte d"),
            b"orig-matte-d"
        );
        assert_eq!(count_matte_tmp(&dir_fg), 0);
        assert_eq!(count_matte_tmp(&dir_matte), 0);

        // (e) First rename fails after backup: existing fg restored, existing matte untouched.
        let fg_e = dir_fg.join("e_out.png");
        let matte_e = dir_matte.join("e_matte.png");
        fs::write(&fg_e, b"orig-fg-e").expect("write orig fg e");
        fs::write(&matte_e, b"orig-matte-e").expect("write orig matte e");
        let res_e = commit_foreground_and_matte_atomic_with_rename(
            &[src_in.as_path(), matte_e.as_path()],
            &fg_e,
            b"updated-fg-e",
            &[src_in.as_path(), fg_e.as_path()],
            &matte_e,
            b"updated-matte-e",
            true,
            |from, to| {
                if to == fg_e {
                    Err(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        "simulated first fg rename failure",
                    ))
                } else {
                    fs::rename(from, to)
                }
            },
        );
        assert!(res_e.is_err());
        assert_eq!(fs::read(&fg_e).expect("read restored fg e"), b"orig-fg-e");
        assert_eq!(
            fs::read(&matte_e).expect("read untouched matte e"),
            b"orig-matte-e"
        );
        assert_eq!(count_matte_tmp(&dir_fg), 0);
        assert_eq!(count_matte_tmp(&dir_matte), 0);

        let _ = fs::remove_dir_all(&root);
    }
}
