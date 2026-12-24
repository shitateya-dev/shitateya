//! Composition Root bridge for pure-Rust CIELAB optimal transport color transfer
//! and Adobe/DaVinci `.cube` 3D LUT distillation / tetrahedral interpolation.
//!
//! Unifies bounded PNG/JPEG/WebP/AVIF decoding (strict pixel budget, magic-byte
//! consistency, and SVG disguise rejection), strict `.cube` reading/writing,
//! two mutually exclusive modes (color match transfer with optional `.cube`
//! distillation, and standalone `.cube` application), Straight Alpha isolation
//! (without bypassing the engine at `strength == 0.0`), quantitative reporting,
//! strict path/traversal/symlink/hardlink safety, and atomic single/two-file
//! output commitment with backup rollback.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Cursor, Read, Write};
use std::panic::{self, AssertUnwindSafe};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::PngEncoder;
use image::codecs::webp::WebPEncoder;
use image::{ExtendedColorType, ImageEncoder, ImageFormat, ImageReader, Rgb, RgbImage, RgbaImage};
use serde::{Deserialize, Serialize};

use crate::app::CoreError;
use crate::features::render::domain::{
    apply_cube_lut_tetrahedral, fit_color_transfer_model, generate_color_transfer_cube_lut,
    parse_cube_lut, serialize_cube_lut, transfer_color_look, ColorTransferConfig,
    ColorTransferMode, RenderError, DEFAULT_AVIF_QUALITY, DEFAULT_AVIF_SPEED,
    DEFAULT_COLOR_TRANSFER_MAX_GAIN, DEFAULT_COVARIANCE_EPS, DEFAULT_CUBE_LUT_SIZE,
    DEFAULT_JPEG_QUALITY, MAX_COLOR_TRANSFER_MAX_GAIN, MAX_COLOR_TRANSFER_PIXELS,
    MAX_COVARIANCE_EPS, MAX_CUBE_LUT_SIZE, MAX_CUBE_LUT_TEXT_BYTES, MIN_COLOR_TRANSFER_MAX_GAIN,
    MIN_COVARIANCE_EPS, MIN_CUBE_LUT_SIZE,
};
use crate::shared::image_io::{encode_avif_rgba8, is_avif_bytes, reject_disguised_svg_file};

/// Maximum allowed encoded input image size (128 MiB).
pub const MAX_ENCODED_COLOR_TRANSFER_IMAGE_BYTES: u64 = 128 * 1024 * 1024;
const MAX_EXCLUSIVE_TMP_ATTEMPTS: usize = 1024;
const DEFAULT_LUT_TITLE: &str = "Shitateya Color Transfer";
const DELTA_E_EPS: f64 = 1e-12;

static TEMP_COLOR_TRANSFER_SEQ: AtomicU64 = AtomicU64::new(1);

/// Supported raster formats for color transfer file I/O.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ColorTransferImageFormat {
    Png,
    Jpeg,
    Webp,
    Avif,
}

impl ColorTransferImageFormat {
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

/// Request payload for end-to-end file-based color transfer and `.cube` LUT operations.
#[derive(Debug, Clone, Default)]
pub struct ColorTransferLutFileRequest {
    pub source_path: PathBuf,
    pub reference_path: Option<PathBuf>,
    pub apply_cube_lut_path: Option<PathBuf>,
    pub output_path: PathBuf,
    pub method: Option<String>,
    pub strength: Option<f64>,
    pub preserve_luminance: Option<bool>,
    pub max_gain: Option<f64>,
    pub covariance_eps: Option<f64>,
    pub lut_grid_size: Option<usize>,
    pub output_cube_lut_path: Option<PathBuf>,
    pub lut_title: Option<String>,
    pub output_format: Option<String>,
    pub quality: Option<u32>,
    pub speed: Option<u32>,
    pub overwrite: bool,
}

/// Quantitative before/after report returned after color transfer or `.cube` LUT application.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ColorTransferLutFileReport {
    pub operation: String,
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub source_format: String,
    pub reference_format: Option<String>,
    pub output_format: String,
    pub method: Option<String>,
    pub strength: f64,
    pub preserve_luminance: bool,
    pub max_gain: Option<f64>,
    pub covariance_eps: Option<f64>,
    pub valid_src_pixels: u64,
    pub valid_ref_pixels: Option<u64>,
    pub transparent_pixels: u64,
    pub alpha_preserved: bool,
    pub delta_e_before: Option<f64>,
    pub delta_e_after: Option<f64>,
    pub delta_e_reduction_pct: Option<f64>,
    pub cov_frobenius_before: Option<f64>,
    pub cov_frobenius_after: Option<f64>,
    pub mean_abs_delta_rgb: f64,
    pub lut_generated: bool,
    pub lut_applied: bool,
    pub lut_grid_size: Option<u32>,
    pub lut_bytes: Option<u64>,
    pub output_cube_lut_path: Option<String>,
    pub lut_title: Option<String>,
    pub output_bytes: u64,
    pub elapsed_ms: u64,
}

enum ExecutionMode {
    Transfer {
        reference_path: PathBuf,
        mode: ColorTransferMode,
        method_name: &'static str,
        preserve_luminance: bool,
        max_gain: f64,
        covariance_eps: f64,
        cube_output: Option<CubeOutputPlan>,
    },
    ApplyCubeLut {
        cube_lut_path: PathBuf,
    },
}

struct CubeOutputPlan {
    path: PathBuf,
    grid_size: usize,
    title: String,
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

fn has_cube_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("cube"))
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

fn parse_method_strict(raw: Option<&str>) -> Result<(ColorTransferMode, &'static str), CoreError> {
    match raw {
        None | Some("optimal_transport") => Ok((
            ColorTransferMode::OptimalTransportCovariance,
            "optimal_transport",
        )),
        Some("reinhard_diagonal") => {
            Ok((ColorTransferMode::ReinhardDiagonal, "reinhard_diagonal"))
        }
        Some(other) => Err(invalid(format!(
            "未知の method '{other}' です（optimal_transport または reinhard_diagonal を指定してください）。"
        ))),
    }
}

struct ResolvedRequest {
    mode: ExecutionMode,
    source_fmt: ColorTransferImageFormat,
    output_fmt: ColorTransferImageFormat,
    ref_fmt: Option<ColorTransferImageFormat>,
    strength: f64,
    quality_opt: u8,
    speed: u8,
}

fn resolve_request(req: &ColorTransferLutFileRequest) -> Result<ResolvedRequest, CoreError> {
    validate_non_empty_no_traversal(&req.source_path, "元画像パス（source_path）")?;
    validate_non_empty_no_traversal(&req.output_path, "出力画像パス（output_path）")?;

    let source_fmt =
        ColorTransferImageFormat::from_extension(&req.source_path).ok_or_else(|| {
            invalid(format!(
                "非対応の元画像拡張子です（.png, .jpg, .jpeg, .webp, .avif のみ対応）: '{}'",
                req.source_path.display()
            ))
        })?;
    let output_fmt =
        ColorTransferImageFormat::from_extension(&req.output_path).ok_or_else(|| {
            invalid(format!(
                "非対応の出力画像拡張子です（.png, .jpg, .jpeg, .webp, .avif のみ対応）: '{}'",
                req.output_path.display()
            ))
        })?;

    if let Some(raw_fmt) = req.output_format.as_deref() {
        let parsed = ColorTransferImageFormat::parse_strict(raw_fmt)?;
        if parsed != output_fmt {
            return Err(invalid(format!(
                "指定された output_format（{}）が出力ファイル拡張子（{}）と一致しません。",
                parsed.as_str(),
                output_fmt.as_str()
            )));
        }
    }

    let strength = norm_zero(validate_f64_opt("strength", req.strength, 0.0, 1.0)?.unwrap_or(1.0));
    let quality_opt = validate_u32_opt("quality", req.quality, 1, 100)?
        .map(|v| v as u8)
        .unwrap_or(u8::MAX);
    let speed = validate_u32_opt("speed", req.speed, 1, 10)?
        .map(|v| v as u8)
        .unwrap_or(DEFAULT_AVIF_SPEED);

    validate_regular_input_meta(
        &req.source_path,
        "元画像（source_path）",
        MAX_ENCODED_COLOR_TRANSFER_IMAGE_BYTES,
    )?;

    match (&req.reference_path, &req.apply_cube_lut_path) {
        (Some(_), Some(_)) => Err(invalid(
            "reference_path と apply_cube_lut_path は同時に指定できません。どちらか一方を指定してください。",
        )),
        (None, None) => Err(invalid(
            "reference_path（色味転写）または apply_cube_lut_path（既存 .cube 適用）のいずれかを指定してください。",
        )),
        (None, Some(cube_path)) => {
            if req.method.is_some()
                || req.preserve_luminance.is_some()
                || req.max_gain.is_some()
                || req.covariance_eps.is_some()
                || req.lut_grid_size.is_some()
                || req.output_cube_lut_path.is_some()
                || req.lut_title.is_some()
            {
                return Err(invalid(
                    "apply_cube_lut_path 適用モードでは method / preserve_luminance / max_gain / covariance_eps / lut_grid_size / output_cube_lut_path / lut_title を併用できません。",
                ));
            }
            validate_non_empty_no_traversal(cube_path, "入力 .cube パス（apply_cube_lut_path）")?;
            if !has_cube_extension(cube_path) {
                return Err(invalid(format!(
                    "apply_cube_lut_path は .cube 拡張子のみ対応しています: '{}'",
                    cube_path.display()
                )));
            }
            validate_regular_input_meta(
                cube_path,
                "入力 .cube ファイル（apply_cube_lut_path）",
                MAX_CUBE_LUT_TEXT_BYTES as u64,
            )?;
            validate_output_path_guard(
                &[req.source_path.as_path(), cube_path.as_path()],
                &req.output_path,
                req.overwrite,
                "出力画像パス（output_path）",
            )?;
            Ok(ResolvedRequest {
                mode: ExecutionMode::ApplyCubeLut {
                    cube_lut_path: cube_path.clone(),
                },
                source_fmt,
                output_fmt,
                ref_fmt: None,
                strength,
                quality_opt,
                speed,
            })
        }
        (Some(ref_path), None) => {
            validate_non_empty_no_traversal(ref_path, "参照画像パス（reference_path）")?;
            let ref_fmt = ColorTransferImageFormat::from_extension(ref_path).ok_or_else(|| {
                invalid(format!(
                    "非対応の参照画像拡張子です（.png, .jpg, .jpeg, .webp, .avif のみ対応）: '{}'",
                    ref_path.display()
                ))
            })?;
            let (mode, method_name) = parse_method_strict(req.method.as_deref())?;
            let preserve_luminance = req.preserve_luminance.unwrap_or(false);
            let max_gain = norm_zero(
                validate_f64_opt(
                    "max_gain",
                    req.max_gain,
                    MIN_COLOR_TRANSFER_MAX_GAIN,
                    MAX_COLOR_TRANSFER_MAX_GAIN,
                )?
                .unwrap_or(DEFAULT_COLOR_TRANSFER_MAX_GAIN),
            );
            let covariance_eps = norm_zero(
                validate_f64_opt(
                    "covariance_eps",
                    req.covariance_eps,
                    MIN_COVARIANCE_EPS,
                    MAX_COVARIANCE_EPS,
                )?
                .unwrap_or(DEFAULT_COVARIANCE_EPS),
            );

            let cfg = ColorTransferConfig {
                mode,
                strength,
                preserve_luminance,
                max_gain,
                covariance_eps,
            };
            cfg.validate()?;

            validate_regular_input_meta(
                ref_path,
                "参照画像（reference_path）",
                MAX_ENCODED_COLOR_TRANSFER_IMAGE_BYTES,
            )?;

            let cube_output = match &req.output_cube_lut_path {
                None => {
                    if req.lut_grid_size.is_some() || req.lut_title.is_some() {
                        return Err(invalid(
                            "lut_grid_size / lut_title を指定する場合は output_cube_lut_path も指定してください。",
                        ));
                    }
                    None
                }
                Some(cube_out_path) => {
                    validate_non_empty_no_traversal(
                        cube_out_path,
                        "出力 .cube パス（output_cube_lut_path）",
                    )?;
                    if !has_cube_extension(cube_out_path) {
                        return Err(invalid(format!(
                            "output_cube_lut_path は .cube 拡張子のみ対応しています: '{}'",
                            cube_out_path.display()
                        )));
                    }
                    let grid_size = req.lut_grid_size.unwrap_or(DEFAULT_CUBE_LUT_SIZE);
                    if !(MIN_CUBE_LUT_SIZE..=MAX_CUBE_LUT_SIZE).contains(&grid_size) {
                        return Err(invalid(format!(
                            "lut_grid_size は {MIN_CUBE_LUT_SIZE}..={MAX_CUBE_LUT_SIZE} の整数で指定してください（指定値: {grid_size}）。"
                        )));
                    }
                    let title = req
                        .lut_title
                        .clone()
                        .unwrap_or_else(|| DEFAULT_LUT_TITLE.to_string());
                    validate_output_path_guard(
                        &[
                            req.source_path.as_path(),
                            ref_path.as_path(),
                            req.output_path.as_path(),
                        ],
                        cube_out_path,
                        req.overwrite,
                        "出力 .cube パス（output_cube_lut_path）",
                    )?;
                    Some(CubeOutputPlan {
                        path: cube_out_path.clone(),
                        grid_size,
                        title,
                    })
                }
            };

            let mut img_excluded: Vec<&Path> =
                vec![req.source_path.as_path(), ref_path.as_path()];
            if let Some(ref cube) = cube_output {
                img_excluded.push(cube.path.as_path());
            }
            validate_output_path_guard(
                &img_excluded,
                &req.output_path,
                req.overwrite,
                "出力画像パス（output_path）",
            )?;

            Ok(ResolvedRequest {
                mode: ExecutionMode::Transfer {
                    reference_path: ref_path.clone(),
                    mode,
                    method_name,
                    preserve_luminance,
                    max_gain,
                    covariance_eps,
                    cube_output,
                },
                source_fmt,
                output_fmt,
                ref_fmt: Some(ref_fmt),
                strength,
                quality_opt,
                speed,
            })
        }
    }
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

fn detect_image_format_from_bytes(bytes: &[u8]) -> Option<ColorTransferImageFormat> {
    if is_avif_bytes(bytes) {
        return Some(ColorTransferImageFormat::Avif);
    }
    match image::guess_format(bytes).ok()? {
        ImageFormat::Png => Some(ColorTransferImageFormat::Png),
        ImageFormat::Jpeg => Some(ColorTransferImageFormat::Jpeg),
        ImageFormat::WebP => Some(ColorTransferImageFormat::Webp),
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
    if px > MAX_COLOR_TRANSFER_PIXELS {
        return Err(invalid(format!(
            "{label} の画素数（{px}）が上限（{MAX_COLOR_TRANSFER_PIXELS}）を超えています。"
        )));
    }
    Ok(())
}

fn decode_image_bounded(
    path: &Path,
    expected_fmt: ColorTransferImageFormat,
    label: &str,
) -> Result<RgbaImage, CoreError> {
    reject_disguised_svg_file(path).map_err(invalid)?;
    let bytes = read_bounded_bytes(path, label, MAX_ENCODED_COLOR_TRANSFER_IMAGE_BYTES)?;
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

    if detected == ColorTransferImageFormat::Avif {
        let options = heifer::Options::new().with_max_pixels(MAX_COLOR_TRANSFER_PIXELS as u64);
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
        ColorTransferImageFormat::Png => ImageFormat::Png,
        ColorTransferImageFormat::Jpeg => ImageFormat::Jpeg,
        ColorTransferImageFormat::Webp => ImageFormat::WebP,
        ColorTransferImageFormat::Avif => unreachable!(),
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

fn read_bounded_cube_text(path: &Path) -> Result<(String, u64), CoreError> {
    let bytes = read_bounded_bytes(
        path,
        "入力 .cube ファイル（apply_cube_lut_path）",
        MAX_CUBE_LUT_TEXT_BYTES as u64,
    )?;
    let byte_len = bytes.len() as u64;
    let text = String::from_utf8(bytes).map_err(|err| {
        invalid(format!(
            "入力 .cube ファイルが有効な UTF-8 テキストではありません: '{}' ({err})",
            path.display()
        ))
    })?;
    Ok((text, byte_len))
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

fn encode_image_bytes(
    rgba8: &[u8],
    width: u32,
    height: u32,
    output_format: ColorTransferImageFormat,
    quality_opt: u8,
    speed: u8,
) -> Result<Vec<u8>, CoreError> {
    let mut out = Vec::new();
    match output_format {
        ColorTransferImageFormat::Png => {
            PngEncoder::new(&mut out)
                .write_image(rgba8, width, height, ExtendedColorType::Rgba8)
                .map_err(|err| backend(format!("出力 PNG のエンコードに失敗しました: {err}")))?;
        }
        ColorTransferImageFormat::Jpeg => {
            let img = RgbaImage::from_raw(width, height, rgba8.to_vec())
                .ok_or_else(|| backend("出力 RGBA バッファ長が寸法と一致しません。"))?;
            let rgb = flatten_rgba_on_white(&img);
            let q = if quality_opt == u8::MAX {
                DEFAULT_JPEG_QUALITY
            } else {
                quality_opt
            };
            let mut cursor = Cursor::new(&mut out);
            JpegEncoder::new_with_quality(&mut cursor, q)
                .encode_image(&rgb)
                .map_err(|err| backend(format!("出力 JPEG のエンコードに失敗しました: {err}")))?;
        }
        ColorTransferImageFormat::Webp => {
            WebPEncoder::new_lossless(&mut out)
                .encode(rgba8, width, height, ExtendedColorType::Rgba8)
                .map_err(|err| {
                    backend(format!(
                        "出力 WebP（可逆）のエンコードに失敗しました: {err}"
                    ))
                })?;
        }
        ColorTransferImageFormat::Avif => {
            let q = if quality_opt == u8::MAX {
                DEFAULT_AVIF_QUALITY
            } else {
                quality_opt
            };
            out = encode_avif_rgba8(width, height, rgba8, q, speed)
                .map_err(|err| backend(format!("出力 AVIF のエンコードに失敗しました: {err}")))?;
        }
    }
    Ok(out)
}

fn measure_pixel_metrics(input_rgba: &[u8], output_rgba: &[u8]) -> (u64, u64, f64) {
    let mut valid_src_pixels = 0_u64;
    let mut transparent_pixels = 0_u64;
    let mut abs_delta_sum = 0.0_f64;

    for (inp, out) in input_rgba
        .as_chunks::<4>()
        .0
        .iter()
        .zip(output_rgba.as_chunks::<4>().0)
    {
        let a = inp[3];
        if a > 0 {
            valid_src_pixels += 1;
            let dr = (i32::from(out[0]) - i32::from(inp[0])).unsigned_abs();
            let dg = (i32::from(out[1]) - i32::from(inp[1])).unsigned_abs();
            let db = (i32::from(out[2]) - i32::from(inp[2])).unsigned_abs();
            abs_delta_sum += f64::from(dr + dg + db) / 3.0;
        }
        if a < 255 {
            transparent_pixels += 1;
        }
    }

    let mean_abs_delta_rgb = if valid_src_pixels > 0 {
        norm_zero(abs_delta_sum / (valid_src_pixels as f64))
    } else {
        0.0
    };
    (valid_src_pixels, transparent_pixels, mean_abs_delta_rgb)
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
            let seq = TEMP_COLOR_TRANSFER_SEQ.fetch_add(1, Ordering::Relaxed);
            let tmp_path = parent.join(format!(".{file_name}.shitateya-lut-{tag}-{pid}-{seq}.tmp"));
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
    let mut tmp_guard = stage_bytes_to_temp(output_path, bytes, "img", label)?;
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

fn commit_image_and_cube_atomic(
    image_excluded: &[&Path],
    image_path: &Path,
    image_bytes: &[u8],
    cube_excluded: &[&Path],
    cube_path: &Path,
    cube_bytes: &[u8],
    overwrite: bool,
) -> Result<(), CoreError> {
    commit_image_and_cube_atomic_with_rename(
        image_excluded,
        image_path,
        image_bytes,
        cube_excluded,
        cube_path,
        cube_bytes,
        overwrite,
        |from, to| fs::rename(from, to),
    )
}

#[allow(clippy::too_many_arguments)]
fn commit_image_and_cube_atomic_with_rename<F>(
    image_excluded: &[&Path],
    image_path: &Path,
    image_bytes: &[u8],
    cube_excluded: &[&Path],
    cube_path: &Path,
    cube_bytes: &[u8],
    overwrite: bool,
    mut rename_fn: F,
) -> Result<(), CoreError>
where
    F: FnMut(&Path, &Path) -> io::Result<()>,
{
    let mut cube_tmp = stage_bytes_to_temp(cube_path, cube_bytes, "cube", "出力 .cube ファイル")?;
    let mut img_tmp = stage_bytes_to_temp(image_path, image_bytes, "img", "出力画像ファイル")?;

    let cube_existed = validate_output_path_guard(
        cube_excluded,
        cube_path,
        overwrite,
        "出力 .cube パス（output_cube_lut_path）",
    )?;
    let _ = validate_output_path_guard(
        image_excluded,
        image_path,
        overwrite,
        "出力画像パス（output_path）",
    )?;

    // Back up any existing .cube file so a second-rename failure restores its exact bytes.
    let mut cube_backup: Option<TempFileGuard> = if cube_existed {
        let (bak_guard, bak_file) = create_exclusive_temp_file(cube_path, "cubebak")?;
        drop(bak_file);
        rename_fn(cube_path, &bak_guard.path).map_err(|err| {
            backend(format!(
                "既存 .cube ファイルの退避に失敗しました: '{}' ({err})",
                cube_path.display()
            ))
        })?;
        Some(bak_guard)
    } else {
        None
    };

    if let Err(err) = rename_fn(&cube_tmp.path, cube_path) {
        if let Some(ref mut bak) = cube_backup {
            if fs::rename(&bak.path, cube_path).is_ok() {
                bak.disarm();
            }
        }
        return Err(backend(format!(
            "出力 .cube ファイルの確定配置に失敗しました: '{}' ({err})",
            cube_path.display()
        )));
    }
    cube_tmp.disarm();

    if let Err(err) = rename_fn(&img_tmp.path, image_path) {
        if let Some(ref mut bak) = cube_backup {
            if fs::rename(&bak.path, cube_path).is_ok() {
                bak.disarm();
            }
        } else {
            let _ = fs::remove_file(cube_path);
        }
        return Err(backend(format!(
            "出力画像ファイルの確定配置に失敗しました: '{}' ({err})",
            image_path.display()
        )));
    }
    img_tmp.disarm();
    // `cube_backup` drops here and removes the obsolete backup file after both commits succeed.
    Ok(())
}

/// Executes pure-Rust CIELAB color match transfer (with optional `.cube` 3D LUT distillation)
/// or standalone `.cube` 3D LUT tetrahedral application from disk to atomic output file(s).
pub fn execute_color_transfer_lut_file(
    req: &ColorTransferLutFileRequest,
) -> Result<ColorTransferLutFileReport, CoreError> {
    let started = Instant::now();
    let ResolvedRequest {
        mode,
        source_fmt,
        output_fmt,
        ref_fmt,
        strength,
        quality_opt,
        speed,
    } = resolve_request(req)?;

    let src_img = decode_image_bounded(&req.source_path, source_fmt, "元画像（source_path）")?;
    let (width, height) = src_img.dimensions();
    let src_rgba = src_img.as_raw();

    match mode {
        ExecutionMode::ApplyCubeLut { cube_lut_path } => {
            let (cube_text, cube_bytes) = read_bounded_cube_text(&cube_lut_path)?;
            let lut = parse_cube_lut(&cube_text)?;
            // Always run through the engine even when strength == 0.0 so Straight Alpha
            // normalization (`alpha == 0` -> `[0,0,0,0]`) is strictly honored.
            let final_rgba = apply_cube_lut_tetrahedral(src_rgba, width, height, &lut, strength)?;
            let (valid_src_pixels, transparent_pixels, mean_abs_delta_rgb) =
                measure_pixel_metrics(src_rgba, &final_rgba);
            let encoded =
                encode_image_bytes(&final_rgba, width, height, output_fmt, quality_opt, speed)?;
            let output_bytes = encoded.len() as u64;

            commit_single_file_atomic(
                &[req.source_path.as_path(), cube_lut_path.as_path()],
                &req.output_path,
                &encoded,
                req.overwrite,
                "出力画像パス（output_path）",
            )?;

            let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
            Ok(ColorTransferLutFileReport {
                operation: "apply_cube_lut".to_string(),
                output_path: req.output_path.to_string_lossy().to_string(),
                width,
                height,
                source_format: source_fmt.as_str().to_string(),
                reference_format: None,
                output_format: output_fmt.as_str().to_string(),
                method: None,
                strength,
                preserve_luminance: false,
                max_gain: None,
                covariance_eps: None,
                valid_src_pixels,
                valid_ref_pixels: None,
                transparent_pixels,
                alpha_preserved: output_fmt.preserves_alpha(),
                delta_e_before: None,
                delta_e_after: None,
                delta_e_reduction_pct: None,
                cov_frobenius_before: None,
                cov_frobenius_after: None,
                mean_abs_delta_rgb,
                lut_generated: false,
                lut_applied: true,
                lut_grid_size: Some(u32::try_from(lut.grid_size).unwrap_or(u32::MAX)),
                lut_bytes: Some(cube_bytes),
                output_cube_lut_path: None,
                lut_title: Some(lut.title),
                output_bytes,
                elapsed_ms,
            })
        }
        ExecutionMode::Transfer {
            reference_path,
            mode: transfer_mode,
            method_name,
            preserve_luminance,
            max_gain,
            covariance_eps,
            cube_output,
        } => {
            let expected_ref_fmt =
                ref_fmt.ok_or_else(|| invalid("参照画像フォーマットが解決できませんでした。"))?;
            let ref_img = decode_image_bounded(
                &reference_path,
                expected_ref_fmt,
                "参照画像（reference_path）",
            )?;
            let (ref_w, ref_h) = ref_img.dimensions();
            let ref_rgba = ref_img.as_raw();

            let cfg = ColorTransferConfig {
                mode: transfer_mode,
                strength,
                preserve_luminance,
                max_gain,
                covariance_eps,
            };

            // Always invoke the domain engine (even at strength == 0.0) so all-transparent
            // rejection and Straight Alpha `[0,0,0,0]` normalization are enforced consistently.
            let result = transfer_color_look(src_rgba, width, height, ref_rgba, ref_w, ref_h, cfg)?;
            let (_, transparent_pixels, mean_abs_delta_rgb) =
                measure_pixel_metrics(src_rgba, &result.rgba);

            let encoded_image =
                encode_image_bytes(&result.rgba, width, height, output_fmt, quality_opt, speed)?;
            let output_bytes = encoded_image.len() as u64;

            let (lut_generated, lut_grid_size, lut_bytes, output_cube_lut_path, lut_title) =
                if let Some(plan) = cube_output {
                    let model = fit_color_transfer_model(
                        src_rgba, width, height, ref_rgba, ref_w, ref_h, cfg,
                    )?;
                    let cube = generate_color_transfer_cube_lut(
                        &model,
                        plan.grid_size,
                        &plan.title,
                        preserve_luminance,
                        strength,
                    )?;
                    let cube_text = serialize_cube_lut(&cube)?;
                    let cube_bytes_vec = cube_text.into_bytes();
                    let cube_byte_len = cube_bytes_vec.len() as u64;

                    commit_image_and_cube_atomic(
                        &[
                            req.source_path.as_path(),
                            reference_path.as_path(),
                            plan.path.as_path(),
                        ],
                        &req.output_path,
                        &encoded_image,
                        &[
                            req.source_path.as_path(),
                            reference_path.as_path(),
                            req.output_path.as_path(),
                        ],
                        &plan.path,
                        &cube_bytes_vec,
                        req.overwrite,
                    )?;

                    (
                        true,
                        Some(u32::try_from(plan.grid_size).unwrap_or(u32::MAX)),
                        Some(cube_byte_len),
                        Some(plan.path.to_string_lossy().to_string()),
                        Some(cube.title),
                    )
                } else {
                    commit_single_file_atomic(
                        &[req.source_path.as_path(), reference_path.as_path()],
                        &req.output_path,
                        &encoded_image,
                        req.overwrite,
                        "出力画像パス（output_path）",
                    )?;
                    (false, None, None, None, None)
                };

            let delta_e_before = norm_zero(result.report.delta_e_before);
            let delta_e_after = norm_zero(result.report.delta_e_after);
            let delta_e_reduction_pct = if delta_e_before > DELTA_E_EPS {
                norm_zero(
                    ((delta_e_before - delta_e_after) / delta_e_before * 100.0)
                        .clamp(-1000.0, 1000.0),
                )
            } else {
                0.0
            };

            let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
            Ok(ColorTransferLutFileReport {
                operation: "transfer".to_string(),
                output_path: req.output_path.to_string_lossy().to_string(),
                width,
                height,
                source_format: source_fmt.as_str().to_string(),
                reference_format: Some(expected_ref_fmt.as_str().to_string()),
                output_format: output_fmt.as_str().to_string(),
                method: Some(method_name.to_string()),
                strength,
                preserve_luminance,
                max_gain: Some(max_gain),
                covariance_eps: Some(covariance_eps),
                valid_src_pixels: result.report.valid_src_pixels as u64,
                valid_ref_pixels: Some(result.report.valid_ref_pixels as u64),
                transparent_pixels,
                alpha_preserved: output_fmt.preserves_alpha(),
                delta_e_before: Some(delta_e_before),
                delta_e_after: Some(delta_e_after),
                delta_e_reduction_pct: Some(delta_e_reduction_pct),
                cov_frobenius_before: Some(norm_zero(result.report.cov_frobenius_before)),
                cov_frobenius_after: Some(norm_zero(result.report.cov_frobenius_after)),
                mean_abs_delta_rgb,
                lut_generated,
                lut_applied: false,
                lut_grid_size,
                lut_bytes,
                output_cube_lut_path,
                lut_title,
                output_bytes,
                elapsed_ms,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn count_lut_tmp(dir: &Path) -> usize {
        fs::read_dir(dir)
            .expect("read dir")
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().contains(".shitateya-lut-"))
            .count()
    }

    #[test]
    fn two_file_commit_rolls_back_new_and_existing_cube_on_image_rename_failure() {
        let dir = std::env::temp_dir().join(format!(
            "shitateya-lut-rollback-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create test dir");

        let src_in = dir.join("src.png");
        fs::write(&src_in, b"src").expect("write src");

        // (a) New .cube file is removed when the second (image) rename fails.
        let new_img = dir.join("new_out.png");
        let new_cube = dir.join("new_out.cube");
        let res_new = commit_image_and_cube_atomic_with_rename(
            &[src_in.as_path()],
            &new_img,
            b"new-img-bytes",
            &[src_in.as_path(), new_img.as_path()],
            &new_cube,
            b"new-cube-bytes",
            false,
            |from, to| {
                if to == new_img {
                    Err(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        "simulated second rename failure",
                    ))
                } else {
                    fs::rename(from, to)
                }
            },
        );
        assert!(res_new.is_err());
        assert!(!new_cube.exists(), "new .cube must be rolled back");
        assert!(!new_img.exists(), "failed image output must not appear");
        assert_eq!(count_lut_tmp(&dir), 0, "no temp remnants allowed");

        // (b) Existing .cube and image keep their exact original bytes when overwrite fails on image rename.
        let exist_img = dir.join("exist_out.png");
        let exist_cube = dir.join("exist_out.cube");
        fs::write(&exist_img, b"orig-img").expect("write orig img");
        fs::write(&exist_cube, b"orig-cube").expect("write orig cube");
        let res_exist = commit_image_and_cube_atomic_with_rename(
            &[src_in.as_path()],
            &exist_img,
            b"updated-img-bytes",
            &[src_in.as_path(), exist_img.as_path()],
            &exist_cube,
            b"updated-cube-bytes",
            true,
            |from, to| {
                if to == exist_img {
                    Err(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        "simulated overwrite second rename failure",
                    ))
                } else {
                    fs::rename(from, to)
                }
            },
        );
        assert!(res_exist.is_err());
        assert_eq!(
            fs::read(&exist_cube).expect("read restored cube"),
            b"orig-cube",
            "existing .cube must be restored from backup"
        );
        assert_eq!(
            fs::read(&exist_img).expect("read untouched img"),
            b"orig-img",
            "existing image must remain untouched"
        );
        assert_eq!(count_lut_tmp(&dir), 0, "no temp remnants allowed");

        let _ = fs::remove_dir_all(&dir);
    }
}
