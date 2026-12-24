//! Composition Root bridge for Photoshop-grade Content-Aware Fill / object removal.
//!
//! Unifies PNG image/mask decoding, strict red/green/single-channel mask parsing,
//! rectangle union validation, safe non-overwriting atomic PNG output, and dispatch
//! to the pure-Rust Criminisi synthesis engine (`content_aware_fill_rgba8`) across
//! Tauri IPC, Headless CLI, and MCP.

use std::fs::{self, File, OpenOptions};
use std::io::{self, BufReader, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use image::codecs::png::PngEncoder;
use image::{ColorType, ImageEncoder, ImageReader, RgbaImage};
use serde::{Deserialize, Serialize};

use crate::app::CoreError;
use crate::features::render::domain::{
    content_aware_fill_rgba8, ContentAwareFillConfig, RenderError, MAX_CONTENT_AWARE_FILL_PIXELS,
};

const MAX_ENCODED_IMAGE_BYTES: u64 = 128 * 1024 * 1024;
const MAX_RECTS_PER_KIND: usize = 256;
static TEMP_CFILL_WRITE_SEQ: AtomicU64 = AtomicU64::new(1);
const MAX_EXCLUSIVE_TMP_ATTEMPTS: usize = 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentAwareFillRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone)]
pub struct ContentAwareFillImageRequest {
    pub input_path: PathBuf,
    pub output_path: PathBuf,
    pub fill_mask_path: Option<PathBuf>,
    pub exclusion_mask_path: Option<PathBuf>,
    pub fill_rects: Vec<ContentAwareFillRect>,
    pub exclusion_rects: Vec<ContentAwareFillRect>,
    pub config: ContentAwareFillConfig,
    pub overwrite: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ContentAwareFillImageReport {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub filled_pixels: u64,
    pub excluded_pixels: u64,
    pub iterations: u32,
    pub candidate_patches: usize,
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
    if let Some(parent) = abs.parent() {
        if let Some(file_name) = abs.file_name() {
            if let Ok(canon_parent) = fs::canonicalize(parent) {
                return canon_parent.join(file_name);
            }
        }
    }
    normalize_lexical(&abs)
}

fn validate_io_paths(
    input_path: &Path,
    output_path: &Path,
    overwrite: bool,
) -> Result<(PathBuf, PathBuf), CoreError> {
    if input_path.as_os_str().is_empty() {
        return Err(invalid("入力画像パス（input_path）が空です。"));
    }
    if output_path.as_os_str().is_empty() {
        return Err(invalid("出力画像パス（output_path）が空です。"));
    }
    if !input_path.exists() {
        return Err(invalid(format!(
            "入力画像ファイルが見つかりません: '{}'",
            input_path.display()
        )));
    }
    let input_meta = fs::metadata(input_path).map_err(|err| {
        invalid(format!(
            "入力画像ファイルの情報を取得できません: '{}' ({err})",
            input_path.display()
        ))
    })?;
    if !input_meta.is_file() {
        return Err(invalid(format!(
            "入力画像パスが通常ファイルではありません: '{}'",
            input_path.display()
        )));
    }
    if input_meta.len() > MAX_ENCODED_IMAGE_BYTES {
        return Err(invalid(format!(
            "入力画像ファイルサイズが上限（{} MB）を超えています。",
            MAX_ENCODED_IMAGE_BYTES / (1024 * 1024)
        )));
    }

    let parent = match output_path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    if !parent.exists() {
        return Err(invalid(format!(
            "出力先ディレクトリが存在しません: '{}'",
            parent.display()
        )));
    }
    if !parent.is_dir() {
        return Err(invalid(format!(
            "出力先の親パスがディレクトリではありません: '{}'",
            parent.display()
        )));
    }
    if output_path.exists() {
        let out_meta = fs::symlink_metadata(output_path).map_err(|err| {
            invalid(format!(
                "出力先の状態を確認できません: '{}' ({err})",
                output_path.display()
            ))
        })?;
        if out_meta.is_dir() {
            return Err(invalid(format!(
                "出力先パスがディレクトリです。ファイルパスを指定してください: '{}'",
                output_path.display()
            )));
        }
    }

    let input_cmp = resolve_comparison_path(input_path);
    let output_cmp = resolve_comparison_path(output_path);
    if input_cmp == output_cmp {
        return Err(invalid(
            "入力画像と同一のファイルへ上書き出力することはできません。別の出力パスを指定してください。",
        ));
    }
    if output_path.exists() && !overwrite {
        return Err(invalid(format!(
            "出力先ファイルはすでに存在します（上書きする場合は overwrite/--overwrite を指定してください）: '{}'",
            output_path.display()
        )));
    }

    Ok((input_path.to_path_buf(), output_path.to_path_buf()))
}

fn decode_rgba8_bounded(path: &Path, label: &str) -> Result<RgbaImage, CoreError> {
    let meta = fs::metadata(path).map_err(|err| {
        invalid(format!(
            "{label} を読み込めません: '{}' ({err})",
            path.display()
        ))
    })?;
    if !meta.is_file() {
        return Err(invalid(format!(
            "{label} が通常ファイルではありません: '{}'",
            path.display()
        )));
    }
    if meta.len() > MAX_ENCODED_IMAGE_BYTES {
        return Err(invalid(format!(
            "{label} のファイルサイズが上限（{} MB）を超えています。",
            MAX_ENCODED_IMAGE_BYTES / (1024 * 1024)
        )));
    }

    // Check image header dimensions before full pixel allocation to enforce 16M px cap safely.
    let dim_reader = ImageReader::open(path)
        .map_err(|err| {
            invalid(format!(
                "{label} を開けません: '{}' ({err})",
                path.display()
            ))
        })?
        .with_guessed_format()
        .map_err(|err| {
            invalid(format!(
                "{label} の画像形式を判定できません: '{}' ({err})",
                path.display()
            ))
        })?;
    let (w, h) = dim_reader.into_dimensions().map_err(|err| {
        invalid(format!(
            "{label} の画像ヘッダーが破損または非対応形式です: '{}' ({err})",
            path.display()
        ))
    })?;
    if w == 0 || h == 0 {
        return Err(invalid(format!(
            "{label} の画像寸法が不正です（{w}x{h}）。"
        )));
    }
    let px = (w as usize).checked_mul(h as usize).ok_or_else(|| {
        invalid(format!(
            "{label} の画像寸法がオーバーフローしました（{w}x{h}）。"
        ))
    })?;
    if px > MAX_CONTENT_AWARE_FILL_PIXELS {
        return Err(invalid(format!(
            "{label} の画素数（{px}）が上限（{MAX_CONTENT_AWARE_FILL_PIXELS}）を超えています。"
        )));
    }

    let file = File::open(path).map_err(|err| {
        invalid(format!(
            "{label} を開けません: '{}' ({err})",
            path.display()
        ))
    })?;
    let mut reader = ImageReader::new(BufReader::new(file))
        .with_guessed_format()
        .map_err(|err| {
            invalid(format!(
                "{label} の画像形式を判定できません: '{}' ({err})",
                path.display()
            ))
        })?;
    reader.no_limits();
    let img = reader.decode().map_err(|err| {
        invalid(format!(
            "{label} をデコードできません（破損または非対応形式）: '{}' ({err})",
            path.display()
        ))
    })?;
    Ok(img.to_rgba8())
}

#[inline]
fn is_red_mask_pixel(r: u8, g: u8, b: u8, a: u8) -> bool {
    a > 0 && r >= 180 && g <= 80 && b <= 80
}

#[inline]
fn is_green_mask_pixel(r: u8, g: u8, b: u8, a: u8) -> bool {
    a > 0 && g >= 180 && r <= 80 && b <= 80
}

fn is_alpha_only_mask(rgba: &[u8]) -> bool {
    let mut any_rgb_nonzero = false;
    let mut any_alpha_zero = false;
    let mut any_alpha_nonzero = false;
    for &[r, g, b, a] in rgba.as_chunks::<4>().0 {
        if r > 0 || g > 0 || b > 0 {
            any_rgb_nonzero = true;
            break;
        }
        if a == 0 {
            any_alpha_zero = true;
        } else {
            any_alpha_nonzero = true;
        }
    }
    !any_rgb_nonzero && any_alpha_zero && any_alpha_nonzero
}

fn parse_combined_fill_mask(
    rgba: &[u8],
    fill_mask: &mut [u8],
    exclusion_mask: &mut [u8],
    allow_green_auto_split: bool,
) {
    let mut has_red = false;
    let mut has_green = false;
    for &[r, g, b, a] in rgba.as_chunks::<4>().0 {
        if is_red_mask_pixel(r, g, b, a) {
            has_red = true;
        } else if is_green_mask_pixel(r, g, b, a) {
            has_green = true;
        }
        if has_red && has_green {
            break;
        }
    }

    if has_red || (allow_green_auto_split && has_green) {
        for (i, &[r, g, b, a]) in rgba.as_chunks::<4>().0.iter().enumerate() {
            if is_red_mask_pixel(r, g, b, a) {
                fill_mask[i] = 255;
            } else if allow_green_auto_split && is_green_mask_pixel(r, g, b, a) {
                exclusion_mask[i] = 255;
            }
        }
        return;
    }

    // Fallback: single-channel mask (either alpha-only black foreground, or RGB luminance > 0 && A > 0).
    if is_alpha_only_mask(rgba) {
        for (i, &[_, _, _, a]) in rgba.as_chunks::<4>().0.iter().enumerate() {
            if a > 0 {
                fill_mask[i] = 255;
            }
        }
        return;
    }
    for (i, &[r, g, b, a]) in rgba.as_chunks::<4>().0.iter().enumerate() {
        // When paired with a separate exclusion mask file, never swallow pure green marker pixels into fill.
        if !allow_green_auto_split && is_green_mask_pixel(r, g, b, a) {
            continue;
        }
        if a > 0 && (r > 0 || g > 0 || b > 0) {
            fill_mask[i] = 255;
        }
    }
}

fn parse_exclusion_mask_pixels(rgba: &[u8], exclusion_mask: &mut [u8]) {
    let has_green = rgba
        .as_chunks::<4>()
        .0
        .iter()
        .any(|&[r, g, b, a]| is_green_mask_pixel(r, g, b, a));

    if has_green {
        for (i, &[r, g, b, a]) in rgba.as_chunks::<4>().0.iter().enumerate() {
            if is_green_mask_pixel(r, g, b, a) {
                exclusion_mask[i] = 255;
            }
        }
        return;
    }

    if is_alpha_only_mask(rgba) {
        for (i, &[_, _, _, a]) in rgba.as_chunks::<4>().0.iter().enumerate() {
            if a > 0 {
                exclusion_mask[i] = 255;
            }
        }
        return;
    }
    for (i, &[r, g, b, a]) in rgba.as_chunks::<4>().0.iter().enumerate() {
        if a > 0 && (r > 0 || g > 0 || b > 0) {
            exclusion_mask[i] = 255;
        }
    }
}

fn apply_rects(
    rects: &[ContentAwareFillRect],
    width: u32,
    height: u32,
    target: &mut [u8],
    label: &str,
) -> Result<(), CoreError> {
    if rects.len() > MAX_RECTS_PER_KIND {
        return Err(invalid(format!(
            "{label} の指定件数が上限（{MAX_RECTS_PER_KIND}）を超えています。"
        )));
    }
    let w_usize = width as usize;
    for (idx, rect) in rects.iter().enumerate() {
        if rect.width == 0 || rect.height == 0 {
            return Err(invalid(format!(
                "{label}[{idx}] の幅・高さは 1 以上を指定してください（width={}, height={}）。",
                rect.width, rect.height
            )));
        }
        let x_end = rect
            .x
            .checked_add(rect.width)
            .ok_or_else(|| invalid(format!("{label}[{idx}] の x + width が桁あふれしました。")))?;
        let y_end = rect
            .y
            .checked_add(rect.height)
            .ok_or_else(|| invalid(format!("{label}[{idx}] の y + height が桁あふれしました。")))?;
        if x_end > width || y_end > height {
            return Err(invalid(format!(
                "{label}[{idx}] が画像範囲（{width}x{height}）を超えています（x={}, y={}, width={}, height={}）。",
                rect.x, rect.y, rect.width, rect.height
            )));
        }
        for y in rect.y..y_end {
            let row = (y as usize) * w_usize;
            for x in rect.x..x_end {
                target[row + x as usize] = 255;
            }
        }
    }
    Ok(())
}

fn write_png_atomic(target: &Path, rgba: &[u8], width: u32, height: u32) -> Result<(), CoreError> {
    let parent = match target.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("output.png");
    let pid = std::process::id();

    let (mut guard, mut file) = (0..MAX_EXCLUSIVE_TMP_ATTEMPTS)
        .find_map(|_| {
            let seq = TEMP_CFILL_WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
            let tmp_path = parent.join(format!(".{file_name}.shitateya-cfill-{pid}-{seq}.tmp"));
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
                target.display()
            )))
        })?;

    let mut encoded = Vec::new();
    PngEncoder::new(&mut encoded)
        .write_image(rgba, width, height, ColorType::Rgba8.into())
        .map_err(|err| backend(format!("補完 PNG のエンコードに失敗しました: {err}")))?;

    file.write_all(&encoded)
        .map_err(|err| backend(format!("補完 PNG の書き込みに失敗しました: {err}")))?;
    file.flush()
        .map_err(|err| backend(format!("補完 PNG のフラッシュに失敗しました: {err}")))?;
    let _ = file.sync_all();
    drop(file);

    fs::rename(&guard.path, target).map_err(|err| {
        backend(format!(
            "出力ファイルの確定配置に失敗しました: '{}' ({err})",
            target.display()
        ))
    })?;
    guard.disarm();
    Ok(())
}

/// Executes Content-Aware Fill end-to-end from disk images/masks/rects to an atomic PNG output.
pub fn execute_content_aware_fill_image(
    req: &ContentAwareFillImageRequest,
) -> Result<ContentAwareFillImageReport, CoreError> {
    req.config.validate()?;
    let (input_path, output_path) =
        validate_io_paths(&req.input_path, &req.output_path, req.overwrite)?;

    let input_rgba = decode_rgba8_bounded(&input_path, "入力画像")?;
    let (width, height) = input_rgba.dimensions();
    let pixel_count = (width as usize) * (height as usize);

    let mut fill_mask = vec![0_u8; pixel_count];
    let mut exclusion_mask = vec![0_u8; pixel_count];
    let has_separate_exclusion = req.exclusion_mask_path.is_some();

    if let Some(ref fm_path) = req.fill_mask_path {
        let fm_rgba = decode_rgba8_bounded(fm_path, "除去マスク画像")?;
        if fm_rgba.dimensions() != (width, height) {
            return Err(invalid(format!(
                "除去マスク画像の寸法（{}x{}）が入力画像（{width}x{height}）と一致しません。",
                fm_rgba.width(),
                fm_rgba.height()
            )));
        }
        parse_combined_fill_mask(
            fm_rgba.as_raw(),
            &mut fill_mask,
            &mut exclusion_mask,
            !has_separate_exclusion,
        );
    }

    if let Some(ref ex_path) = req.exclusion_mask_path {
        let ex_rgba = decode_rgba8_bounded(ex_path, "除外マスク画像")?;
        if ex_rgba.dimensions() != (width, height) {
            return Err(invalid(format!(
                "除外マスク画像の寸法（{}x{}）が入力画像（{width}x{height}）と一致しません。",
                ex_rgba.width(),
                ex_rgba.height()
            )));
        }
        parse_exclusion_mask_pixels(ex_rgba.as_raw(), &mut exclusion_mask);
    }

    apply_rects(&req.fill_rects, width, height, &mut fill_mask, "fill_rects")?;
    apply_rects(
        &req.exclusion_rects,
        width,
        height,
        &mut exclusion_mask,
        "exclusion_rects",
    )?;

    let ex_opt = if exclusion_mask.iter().any(|&v| v > 0) {
        Some(exclusion_mask.as_slice())
    } else {
        None
    };

    let result = content_aware_fill_rgba8(
        input_rgba.as_raw(),
        width,
        height,
        &fill_mask,
        ex_opt,
        &req.config,
    )?;

    write_png_atomic(&output_path, &result.rgba8, result.width, result.height)?;

    Ok(ContentAwareFillImageReport {
        output_path: output_path.to_string_lossy().to_string(),
        width: result.width,
        height: result.height,
        filled_pixels: result.filled_pixels,
        excluded_pixels: result.excluded_pixels,
        iterations: result.iterations,
        candidate_patches: result.candidate_patches,
    })
}
