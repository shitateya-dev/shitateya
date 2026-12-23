mod asset_files;
mod hub_store;
mod media_probe;

use std::collections::HashMap;
use std::fs;
use std::io::{ErrorKind, Write};
use std::panic::{self, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::RwLock;
use std::time::{SystemTime, UNIX_EPOCH};

use image::{ImageFormat, RgbaImage};
use psd::{ColorMode, Psd};

pub use asset_files::LocalAssetFileStore;
pub use hub_store::FsProjectHubStore;
pub use media_probe::HostMediaProbeAdapter;

use crate::features::project::application::ports::{
    ClockPort, IdGeneratorPort, ProjectRepositoryPort, PsdImporterPort,
};
use crate::features::project::domain::{
    format_corrupt_project_file_error, BlendMode, Layer, LayerKind, ProjectDocument, ProjectError,
    ProjectHistory,
};

static GLOBAL_PROJECT_WRITE_SEQ: AtomicU64 = AtomicU64::new(1);
const MAX_PROJECT_TMP_ATTEMPTS: usize = 32;

struct ProjectTempFileGuard {
    path: PathBuf,
    published: bool,
}

impl Drop for ProjectTempFileGuard {
    fn drop(&mut self) {
        if !self.published {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn create_unique_project_temp(
    target: &Path,
) -> Result<(fs::File, ProjectTempFileGuard), ProjectError> {
    let file_name = target
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("project.sht");
    let pid = std::process::id();
    for _ in 0..MAX_PROJECT_TMP_ATTEMPTS {
        let seq = GLOBAL_PROJECT_WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp_path = target.with_file_name(format!(".{file_name}.shitateya-tmp-{pid}-{seq}"));
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
        {
            Ok(file) => {
                return Ok((
                    file,
                    ProjectTempFileGuard {
                        path: tmp_path,
                        published: false,
                    },
                ));
            }
            Err(err) if err.kind() == ErrorKind::AlreadyExists => continue,
            Err(err) => {
                return Err(ProjectError::Storage(format!(
                    "Create temp file failed: {err}"
                )));
            }
        }
    }
    Err(ProjectError::Storage(
        "Failed to allocate a unique temporary project file path".to_string(),
    ))
}

pub struct InMemoryProjectRepository {
    store: RwLock<HashMap<String, ProjectHistory>>,
}

impl Default for InMemoryProjectRepository {
    fn default() -> Self {
        Self {
            store: RwLock::new(HashMap::new()),
        }
    }
}

impl ProjectRepositoryPort for InMemoryProjectRepository {
    fn save_history(&self, history: ProjectHistory) -> Result<(), ProjectError> {
        let mut guard = self
            .store
            .write()
            .map_err(|_| ProjectError::Storage("Project store lock poisoned".to_string()))?;
        guard.insert(history.current().id.clone(), history);
        Ok(())
    }

    fn load_history(&self, project_id: &str) -> Result<ProjectHistory, ProjectError> {
        let guard = self
            .store
            .read()
            .map_err(|_| ProjectError::Storage("Project store lock poisoned".to_string()))?;
        guard
            .get(project_id)
            .cloned()
            .ok_or_else(|| ProjectError::NotFound(project_id.to_string()))
    }

    fn save_document_to_path(
        &self,
        document: &ProjectDocument,
        path: &str,
    ) -> Result<(), ProjectError> {
        let json = serde_json::to_string_pretty(document)
            .map_err(|err| ProjectError::Storage(format!("Serialize failed: {err}")))?;
        self.save_raw_bundle_to_path(&json, path)
    }

    fn load_document_from_path(&self, path: &str) -> Result<ProjectDocument, ProjectError> {
        let content = self.load_raw_bundle_from_path(path)?;
        serde_json::from_str(&content).map_err(|err| {
            ProjectError::Storage(format_corrupt_project_file_error(path, &err.to_string()))
        })
    }

    fn save_raw_bundle_to_path(&self, content: &str, path: &str) -> Result<(), ProjectError> {
        let target = Path::new(path);
        if let Some(parent) = target.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)
                    .map_err(|err| ProjectError::Storage(format!("Create dir failed: {err}")))?;
            }
        }

        let (mut file, mut guard) = create_unique_project_temp(target)?;
        file.write_all(content.as_bytes())
            .map_err(|err| ProjectError::Storage(format!("Write temp file failed: {err}")))?;
        file.flush()
            .map_err(|err| ProjectError::Storage(format!("Flush temp file failed: {err}")))?;
        drop(file);
        fs::rename(&guard.path, target)
            .map_err(|err| ProjectError::Storage(format!("Atomic save rename failed: {err}")))?;
        guard.published = true;
        Ok(())
    }

    fn load_raw_bundle_from_path(&self, path: &str) -> Result<String, ProjectError> {
        fs::read_to_string(path).map_err(|err| {
            if err.kind() == std::io::ErrorKind::InvalidData {
                ProjectError::Storage(format_corrupt_project_file_error(
                    path,
                    "文字コード（UTF-8）が不正です",
                ))
            } else {
                ProjectError::Storage(format!("Read '{path}' failed: {err}"))
            }
        })
    }

    fn list_project_ids(&self) -> Result<Vec<String>, ProjectError> {
        let guard = self
            .store
            .read()
            .map_err(|_| ProjectError::Storage("Project store lock poisoned".to_string()))?;
        let mut ids: Vec<String> = guard.keys().cloned().collect();
        ids.sort();
        Ok(ids)
    }
}

/// Real `.psd` importer powered by the `psd` and `image` crates.
/// Extracts each PSD layer (name, visibility, opacity, blend mode, RGBA pixels)
/// into persistent PNG assets alongside the PSD (or temp dir fallback).
pub struct PsdFileImporter {
    counter: AtomicU32,
}

/// Preserves the Composition Root symbol name without modifying `app/mod.rs`.
pub use PsdFileImporter as WalkingSkeletonPsdImporter;

impl Default for PsdFileImporter {
    fn default() -> Self {
        Self {
            counter: AtomicU32::new(1),
        }
    }
}

impl PsdImporterPort for PsdFileImporter {
    fn import_layers(&self, psd_path: &str) -> Result<Vec<Layer>, ProjectError> {
        let path = Path::new(psd_path);
        let is_psd = path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("psd"));
        if !is_psd {
            return Err(ProjectError::PsdImport(format!(
                "Expected a .psd file path, got: {psd_path}"
            )));
        }

        let bytes = fs::read(path).map_err(|err| {
            ProjectError::PsdImport(format!("Failed to read PSD '{psd_path}': {err}"))
        })?;

        let psd = parse_psd_safely(&bytes, psd_path)?;
        validate_psd_header(&psd, psd_path)?;

        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("imported_psd");
        let import_seq = self.counter.fetch_add(1, Ordering::Relaxed);
        let asset_dir = prepare_psd_asset_dir(path, stem, import_seq)?;

        let width = psd.width();
        let height = psd.height();
        let expected_rgba_len = (width as usize)
            .checked_mul(height as usize)
            .and_then(|n| n.checked_mul(4))
            .ok_or_else(|| {
                ProjectError::PsdImport(format!(
                    "PSD '{psd_path}' dimensions {width}x{height} exceed supported buffer size"
                ))
            })?;
        let raw_visibilities = extract_psd_layer_visibilities(&bytes)
            .filter(|flags| flags.len() == psd.layers().len());
        let mut extracted_layers = Vec::new();

        // `psd::Psd::layers()` stores layers top-to-bottom; reverse into Shitateya's
        // bottom-to-top painter's order so compositing matches Photoshop stacking.
        // Note: `psd` crate 0.3.5 inverts Adobe's Layer Record `flags` bit 1 (`0x02` = hidden),
        // so read raw PSD Layer Record `flags` directly (`(flags & 0x02) == 0` means visible).
        for (idx, psd_layer) in psd.layers().iter().rev().enumerate() {
            let rgba_result = panic::catch_unwind(AssertUnwindSafe(|| psd_layer.rgba()));
            let Ok(rgba) = rgba_result else {
                continue;
            };
            if rgba.len() != expected_rgba_len {
                continue;
            }

            let raw_name = psd_layer
                .name()
                .trim_matches(|ch: char| ch.is_whitespace() || ch == '\0');
            let layer_name = if raw_name.is_empty() {
                format!("{stem} Layer {}", idx + 1)
            } else {
                raw_name.to_string()
            };

            let file_name = format!(
                "layer_{:03}_{}.png",
                idx + 1,
                sanitize_file_segment(&layer_name)
            );
            let out_path = asset_dir.join(file_name);
            write_rgba_png(&out_path, width, height, rgba)?;

            let opacity = (f64::from(psd_layer.opacity()) / 255.0).clamp(0.0, 1.0);
            let blend_mode = map_psd_blend_mode(&format!("{:?}", psd_layer.blend_mode()));

            let mut layer = Layer::new_basic(
                format!("psd_{import_seq}_layer_{}", idx + 1),
                layer_name,
                LayerKind::Image,
                Some(out_path.to_string_lossy().into_owned()),
            );
            layer.visible = raw_visibilities
                .as_ref()
                .and_then(|flags| flags.get(idx).copied())
                .unwrap_or_else(|| !psd_layer.visible());
            layer.opacity = opacity;
            layer.blend_mode = blend_mode;
            extracted_layers.push(layer);
        }

        if !extracted_layers.is_empty() {
            return Ok(extracted_layers);
        }

        // Flattened PSD fallback (when the PSD has no individual layer records or
        // none of the individual layer channels could be extracted safely).
        let flattened = panic::catch_unwind(AssertUnwindSafe(|| psd.rgba())).map_err(|_| {
            ProjectError::PsdImport(format!(
                "PSD '{psd_path}' contains unsupported or corrupted image channel data"
            ))
        })?;
        if flattened.len() != expected_rgba_len {
            return Err(ProjectError::PsdImport(format!(
                "PSD '{psd_path}' flattened image buffer size is invalid"
            )));
        }

        let fallback_path =
            asset_dir.join(format!("flattened_{}.png", sanitize_file_segment(stem)));
        write_rgba_png(&fallback_path, width, height, flattened)?;

        Ok(vec![Layer::new_basic(
            format!("psd_{import_seq}_flattened"),
            format!("{stem} (Flattened PSD)"),
            LayerKind::Image,
            Some(fallback_path.to_string_lossy().into_owned()),
        )])
    }
}

fn parse_psd_safely(bytes: &[u8], psd_path: &str) -> Result<Psd, ProjectError> {
    let parsed =
        panic::catch_unwind(AssertUnwindSafe(|| Psd::from_bytes(bytes))).map_err(|_| {
            ProjectError::PsdImport(format!(
                "PSD '{psd_path}' is corrupted or uses an unsupported compression/layout"
            ))
        })?;

    parsed
        .map_err(|err| ProjectError::PsdImport(format!("Failed to parse PSD '{psd_path}': {err}")))
}

/// Adobe Photoshop Layer Record `flags` bit 1 (`0x02`):
/// `0` = visible, `1` = hidden.
const PSD_LAYER_FLAG_HIDDEN_BIT: u8 = 1 << 1;

struct RawPsdCursor<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> RawPsdCursor<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, pos: 0 }
    }

    fn remaining(&self) -> usize {
        self.bytes.len().saturating_sub(self.pos)
    }

    fn read_slice(&mut self, len: usize) -> Option<&'a [u8]> {
        let end = self.pos.checked_add(len)?;
        let slice = self.bytes.get(self.pos..end)?;
        self.pos = end;
        Some(slice)
    }

    fn skip(&mut self, len: usize) -> Option<()> {
        let end = self.pos.checked_add(len)?;
        if end > self.bytes.len() {
            return None;
        }
        self.pos = end;
        Some(())
    }

    fn read_u8(&mut self) -> Option<u8> {
        let b = *self.bytes.get(self.pos)?;
        self.pos += 1;
        Some(b)
    }

    fn read_u16(&mut self) -> Option<u16> {
        let slice = self.read_slice(2)?;
        Some(u16::from_be_bytes([slice[0], slice[1]]))
    }

    fn read_i16(&mut self) -> Option<i16> {
        let slice = self.read_slice(2)?;
        Some(i16::from_be_bytes([slice[0], slice[1]]))
    }

    fn read_u32(&mut self) -> Option<u32> {
        let slice = self.read_slice(4)?;
        Some(u32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]]))
    }
}

/// Reads each non-divider Layer Record's visibility directly from raw PSD Version 1 bytes
/// (in bottom-to-top file order matching `psd.layers().iter().rev()`), using Adobe's spec:
/// `(flags & 0x02) == 0` means visible, `(flags & 0x02) == 0x02` means hidden.
fn extract_psd_layer_visibilities(bytes: &[u8]) -> Option<Vec<bool>> {
    let mut cursor = RawPsdCursor::new(bytes);

    // 1. File Header Section (26 bytes)
    if cursor.read_slice(4)? != b"8BPS" {
        return None;
    }
    if cursor.read_u16()? != 1 {
        return None;
    }
    cursor.skip(20)?;

    // 2. Color Mode Data Section
    let color_mode_len = cursor.read_u32()? as usize;
    cursor.skip(color_mode_len)?;

    // 3. Image Resources Section
    let image_resources_len = cursor.read_u32()? as usize;
    cursor.skip(image_resources_len)?;

    // 4. Layer and Mask Information Section
    let section_len = cursor.read_u32()? as usize;
    if section_len == 0 {
        return Some(Vec::new());
    }
    let section_bytes = cursor.read_slice(section_len)?;
    let mut section = RawPsdCursor::new(section_bytes);

    let layer_info_len = section.read_u32()? as usize;
    if layer_info_len == 0 {
        return Some(Vec::new());
    }
    let layer_info_bytes = section.read_slice(layer_info_len)?;
    let mut layer_info = RawPsdCursor::new(layer_info_bytes);

    let signed_count = layer_info.read_i16()?;
    let layer_count = usize::from(signed_count.unsigned_abs());
    let mut visibilities = Vec::with_capacity(layer_count);

    for _ in 0..layer_count {
        layer_info.skip(16)?; // top, left, bottom, right
        let channel_count = usize::from(layer_info.read_u16()?);
        layer_info.skip(channel_count.checked_mul(6)?)?; // channel id (2) + length (4)
        layer_info.skip(8)?; // blend mode signature ('8BIM') + blend key
        layer_info.skip(2)?; // opacity (1) + clipping (1)
        let flags = layer_info.read_u8()?;
        let visible = (flags & PSD_LAYER_FLAG_HIDDEN_BIT) == 0;
        layer_info.skip(1)?; // filler

        let extra_len = layer_info.read_u32()? as usize;
        let extra_bytes = layer_info.read_slice(extra_len)?;
        if !extra_data_is_group_divider(extra_bytes) {
            visibilities.push(visible);
        }
    }

    Some(visibilities)
}

fn extra_data_is_group_divider(extra_bytes: &[u8]) -> bool {
    let mut extra = RawPsdCursor::new(extra_bytes);

    let Some(mask_len) = extra.read_u32() else {
        return false;
    };
    if extra.skip(mask_len as usize).is_none() {
        return false;
    }

    let Some(blending_len) = extra.read_u32() else {
        return false;
    };
    if extra.skip(blending_len as usize).is_none() {
        return false;
    }

    let Some(name_len) = extra.read_u8() else {
        return false;
    };
    let padded_pascal_len = ((1 + usize::from(name_len)) + 3) & !3;
    if extra.skip(padded_pascal_len - 1).is_none() {
        return false;
    }

    while extra.remaining() >= 12 {
        let Some(sig) = extra.read_slice(4) else {
            break;
        };
        if sig != b"8BIM" && sig != b"8B64" {
            break;
        }
        let Some(key) = extra.read_slice(4) else {
            break;
        };
        let Some(block_len) = extra.read_u32() else {
            break;
        };
        let Some(block_data) = extra.read_slice(block_len as usize) else {
            break;
        };
        if block_len % 2 == 1 && extra.remaining() > 0 {
            let _ = extra.skip(1);
        }
        if key == b"lsct" && block_data.len() >= 4 {
            let divider =
                i32::from_be_bytes([block_data[0], block_data[1], block_data[2], block_data[3]]);
            if matches!(divider, 1..=3) {
                return true;
            }
        }
    }

    false
}

const PSD_MAX_DIMENSION: u32 = 30_000;

fn validate_psd_header(psd: &Psd, psd_path: &str) -> Result<(), ProjectError> {
    if psd.width() == 0 || psd.height() == 0 {
        return Err(ProjectError::PsdImport(format!(
            "PSD '{psd_path}' has invalid zero dimensions"
        )));
    }
    if psd.width() > PSD_MAX_DIMENSION || psd.height() > PSD_MAX_DIMENSION {
        return Err(ProjectError::PsdImport(format!(
            "PSD '{psd_path}' dimensions {}x{} exceed maximum supported limit of {PSD_MAX_DIMENSION}px",
            psd.width(),
            psd.height()
        )));
    }
    match psd.color_mode() {
        ColorMode::Rgb | ColorMode::Grayscale => Ok(()),
        other => Err(ProjectError::PsdImport(format!(
            "Unsupported PSD color mode '{other:?}' in '{psd_path}' (supported: RGB, Grayscale)"
        ))),
    }
}

fn prepare_psd_asset_dir(
    psd_path: &Path,
    stem: &str,
    import_seq: u32,
) -> Result<PathBuf, ProjectError> {
    let folder_name = format!(
        "{}_{}_{}",
        sanitize_file_segment(stem),
        std::process::id(),
        import_seq
    );

    if let Some(parent) = psd_path.parent().filter(|p| !p.as_os_str().is_empty()) {
        let adjacent = parent.join(".shitateya-psd-assets").join(&folder_name);
        if fs::create_dir_all(&adjacent).is_ok() {
            return Ok(adjacent);
        }
    }

    let fallback = std::env::temp_dir()
        .join("shitateya-psd-assets")
        .join(&folder_name);
    fs::create_dir_all(&fallback).map_err(|err| {
        ProjectError::PsdImport(format!(
            "Failed to create PSD asset directory '{}': {err}",
            fallback.display()
        ))
    })?;
    Ok(fallback)
}

fn write_rgba_png(path: &Path, width: u32, height: u32, rgba: Vec<u8>) -> Result<(), ProjectError> {
    let img = RgbaImage::from_raw(width, height, rgba).ok_or_else(|| {
        ProjectError::PsdImport(format!(
            "Extracted PSD layer buffer does not match {}x{} RGBA",
            width, height
        ))
    })?;
    img.save_with_format(path, ImageFormat::Png).map_err(|err| {
        ProjectError::PsdImport(format!(
            "Failed to write extracted PSD layer PNG '{}': {err}",
            path.display()
        ))
    })
}

fn map_psd_blend_mode(debug_name: &str) -> BlendMode {
    match debug_name {
        "Multiply" => BlendMode::Multiply,
        "Screen" => BlendMode::Screen,
        "Overlay" => BlendMode::Overlay,
        "Darken" => BlendMode::Darken,
        "Lighten" => BlendMode::Lighten,
        "SoftLight" => BlendMode::SoftLight,
        "HardLight" => BlendMode::HardLight,
        "ColorDodge" => BlendMode::ColorDodge,
        "ColorBurn" => BlendMode::ColorBurn,
        "LinearDodge" => BlendMode::LinearDodge,
        "LinearBurn" => BlendMode::LinearBurn,
        "Difference" => BlendMode::Difference,
        "Exclusion" => BlendMode::Exclusion,
        "Hue" => BlendMode::Hue,
        "Saturation" => BlendMode::Saturation,
        "Color" => BlendMode::Color,
        "Luminosity" => BlendMode::Luminosity,
        _ => BlendMode::Normal,
    }
}

fn sanitize_file_segment(raw: &str) -> String {
    let sanitized: String = raw
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
                ch
            } else {
                '_'
            }
        })
        .take(40)
        .collect();
    if sanitized.is_empty() {
        "layer".to_string()
    } else {
        sanitized
    }
}

#[derive(Default)]
pub struct SystemClock;

impl ClockPort for SystemClock {
    fn now_iso8601(&self) -> String {
        let secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|dur| dur.as_secs())
            .unwrap_or(0);
        format_unix_secs_iso8601(secs)
    }
}

pub(super) fn format_unix_secs_iso8601(unix_secs: u64) -> String {
    let days = (unix_secs / 86_400) as i64;
    let rem = unix_secs % 86_400;
    let hour = rem / 3_600;
    let minute = (rem % 3_600) / 60;
    let second = rem % 60;

    // Howard Hinnant's civil-from-days algorithm (UTC, proleptic Gregorian)
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(month <= 2);

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

pub struct SequentialIdGenerator {
    counter: AtomicU32,
}

impl Default for SequentialIdGenerator {
    fn default() -> Self {
        Self {
            counter: AtomicU32::new(1),
        }
    }
}

impl IdGeneratorPort for SequentialIdGenerator {
    fn next_id(&self, prefix: &str) -> String {
        let next = self.counter.fetch_add(1, Ordering::Relaxed);
        format!("{prefix}_{next:04}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extra_data_is_group_divider_skips_odd_length_tagged_block_padding() {
        let mut extra = Vec::new();
        extra.extend_from_slice(&0u32.to_be_bytes()); // mask len
        extra.extend_from_slice(&0u32.to_be_bytes()); // blending ranges len
        extra.extend_from_slice(&[0u8, 0, 0, 0]); // empty Pascal name padded to 4 bytes
        extra.extend_from_slice(b"8BIMtest");
        extra.extend_from_slice(&3u32.to_be_bytes()); // odd length = 3
        extra.extend_from_slice(&[1u8, 2, 3, 0]); // 3 data bytes + 1 even-padding byte
        extra.extend_from_slice(b"8BIMlsct");
        extra.extend_from_slice(&4u32.to_be_bytes());
        extra.extend_from_slice(&1u32.to_be_bytes()); // OpenFolder divider
        assert!(extra_data_is_group_divider(&extra));
    }
}
