use std::fs;
use std::io::Cursor;
use std::panic::{self, AssertUnwindSafe};
use std::path::Path;
use std::process::Command;

use image::imageops::FilterType;
use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
use psd::Psd;
use serde_json::Value;

use crate::features::project::application::ports::MediaProbePort;
use crate::features::project::domain::{MediaAssetKind, ProbedMediaMetadata, ProjectError};
use crate::media_binaries::{media_command, resolve_media_binary, MediaBinary};
use crate::shared::image_io::{
    decode_image_file, decode_svg_fit_image_file, inspect_image_file_metadata,
};

const DEFAULT_STILL_DURATION_MS: u32 = 3_000;
const WAVEFORM_BUCKET_COUNT: usize = 64;

const IMAGE_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "avif", "svg", "bmp", "tif", "tiff", "gif",
];
const VIDEO_EXTENSIONS: &[&str] = &["mp4", "mov", "mkv", "webm", "avi", "m4v", "ts", "mts"];
const AUDIO_EXTENSIONS: &[&str] = &["mp3", "wav", "flac", "m4a", "aac", "ogg", "opus", "aiff"];
const MODEL3D_EXTENSIONS: &[&str] = &["glb", "gltf", "obj", "stl"];

/// Real media prober backed by `image`, `psd`, `ffprobe`, and `ffmpeg`.
#[derive(Default)]
pub struct HostMediaProbeAdapter;

impl MediaProbePort for HostMediaProbeAdapter {
    fn probe_media(&self, path: &str) -> Result<ProbedMediaMetadata, ProjectError> {
        let target = Path::new(path);
        let metadata = fs::metadata(target).map_err(|err| {
            ProjectError::MediaProbe(format!("Media file not accessible '{path}': {err}"))
        })?;
        if !metadata.is_file() {
            return Err(ProjectError::MediaProbe(format!(
                "Media path is not a regular file: '{path}'"
            )));
        }
        let file_size_bytes = metadata.len();
        let name = target
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|n| !n.trim().is_empty())
            .unwrap_or("media")
            .to_string();
        let ext = target
            .extension()
            .and_then(|e| e.to_str())
            .map(str::to_ascii_lowercase)
            .unwrap_or_default();

        if MODEL3D_EXTENSIONS.contains(&ext.as_str()) {
            validate_model3d_file(target, &ext)?;
            return Ok(ProbedMediaMetadata {
                name,
                path: path.to_string(),
                kind: MediaAssetKind::Model3d,
                width: None,
                height: None,
                duration_ms: Some(DEFAULT_STILL_DURATION_MS),
                fps: None,
                waveform_peaks: Vec::new(),
                file_size_bytes,
                has_alpha: None,
            });
        }

        if ext == "psd" {
            let bytes = fs::read(target).map_err(|err| {
                ProjectError::MediaProbe(format!("Failed to read PSD '{path}': {err}"))
            })?;
            let parsed = panic::catch_unwind(AssertUnwindSafe(|| Psd::from_bytes(&bytes)))
                .map_err(|_| {
                    ProjectError::MediaProbe(format!("PSD '{path}' is corrupted or unsupported"))
                })?
                .map_err(|err| {
                    ProjectError::MediaProbe(format!("Failed to parse PSD '{path}': {err}"))
                })?;
            return Ok(ProbedMediaMetadata {
                name,
                path: path.to_string(),
                kind: MediaAssetKind::Psd,
                width: Some(parsed.width()),
                height: Some(parsed.height()),
                duration_ms: Some(DEFAULT_STILL_DURATION_MS),
                fps: None,
                waveform_peaks: Vec::new(),
                file_size_bytes,
                has_alpha: None,
            });
        }

        if IMAGE_EXTENSIONS.contains(&ext.as_str()) {
            let (width, height, has_alpha) =
                inspect_image_metadata_safe(target).map_err(|err| {
                    ProjectError::MediaProbe(format!("Failed to inspect image '{path}': {err}"))
                })?;
            return Ok(ProbedMediaMetadata {
                name,
                path: path.to_string(),
                kind: MediaAssetKind::Image,
                width: Some(width),
                height: Some(height),
                duration_ms: Some(DEFAULT_STILL_DURATION_MS),
                fps: None,
                waveform_peaks: Vec::new(),
                file_size_bytes,
                has_alpha: Some(has_alpha),
            });
        }

        if AUDIO_EXTENSIONS.contains(&ext.as_str()) {
            let probed = probe_with_ffprobe(path);
            let duration_ms = probed.as_ref().and_then(|info| info.duration_ms);
            let waveform_peaks = extract_waveform_peaks(path, WAVEFORM_BUCKET_COUNT);
            return Ok(ProbedMediaMetadata {
                name,
                path: path.to_string(),
                kind: MediaAssetKind::Audio,
                width: None,
                height: None,
                duration_ms,
                fps: None,
                waveform_peaks,
                file_size_bytes,
                has_alpha: None,
            });
        }

        if VIDEO_EXTENSIONS.contains(&ext.as_str()) {
            let probed = probe_with_ffprobe(path);
            let has_audio = probed.as_ref().is_some_and(|info| info.has_audio);
            let waveform_peaks = if has_audio {
                extract_waveform_peaks(path, WAVEFORM_BUCKET_COUNT)
            } else {
                Vec::new()
            };
            return Ok(ProbedMediaMetadata {
                name,
                path: path.to_string(),
                kind: MediaAssetKind::Video,
                width: probed.as_ref().and_then(|info| info.width),
                height: probed.as_ref().and_then(|info| info.height),
                duration_ms: probed.as_ref().and_then(|info| info.duration_ms),
                fps: probed.as_ref().and_then(|info| info.fps),
                waveform_peaks,
                file_size_bytes,
                has_alpha: None,
            });
        }

        // Unknown extension fallback: try image dimensions, then ffprobe.
        if let Ok((width, height, has_alpha)) = inspect_image_metadata_safe(target) {
            return Ok(ProbedMediaMetadata {
                name,
                path: path.to_string(),
                kind: MediaAssetKind::Image,
                width: Some(width),
                height: Some(height),
                duration_ms: Some(DEFAULT_STILL_DURATION_MS),
                fps: None,
                waveform_peaks: Vec::new(),
                file_size_bytes,
                has_alpha: Some(has_alpha),
            });
        }
        if let Some(info) = probe_with_ffprobe(path) {
            let kind = if info.width.is_some() && info.height.is_some() {
                MediaAssetKind::Video
            } else {
                MediaAssetKind::Audio
            };
            let waveform_peaks = if info.has_audio {
                extract_waveform_peaks(path, WAVEFORM_BUCKET_COUNT)
            } else {
                Vec::new()
            };
            return Ok(ProbedMediaMetadata {
                name,
                path: path.to_string(),
                kind,
                width: info.width,
                height: info.height,
                duration_ms: info.duration_ms,
                fps: info.fps,
                waveform_peaks,
                file_size_bytes,
                has_alpha: None,
            });
        }

        Err(ProjectError::MediaProbe(format!(
            "Unsupported or unreadable media file: '{path}'"
        )))
    }

    fn render_thumbnail_png(
        &self,
        path: &str,
        max_width: u32,
        max_height: u32,
    ) -> Result<Vec<u8>, ProjectError> {
        let target = Path::new(path);
        if !target.is_file() {
            return Err(ProjectError::MediaProbe(format!(
                "Media file not found for thumbnail: '{path}'"
            )));
        }
        let ext = target
            .extension()
            .and_then(|e| e.to_str())
            .map(str::to_ascii_lowercase)
            .unwrap_or_default();

        let dynamic = if ext == "svg" {
            decode_svg_fit_image_file(target, max_width.max(1), max_height.max(1)).map_err(
                |err| {
                    ProjectError::MediaProbe(format!(
                        "Failed to decode SVG thumbnail '{path}': {err}"
                    ))
                },
            )?
        } else if IMAGE_EXTENSIONS.contains(&ext.as_str()) {
            decode_image_safe(target).map_err(|err| {
                ProjectError::MediaProbe(format!("Failed to decode thumbnail '{path}': {err}"))
            })?
        } else if ext == "psd" {
            let bytes = fs::read(target).map_err(|err| {
                ProjectError::MediaProbe(format!("Failed to read PSD '{path}': {err}"))
            })?;
            let psd = panic::catch_unwind(AssertUnwindSafe(|| Psd::from_bytes(&bytes)))
                .map_err(|_| ProjectError::MediaProbe("PSD thumbnail parse panic".to_string()))?
                .map_err(|err| ProjectError::MediaProbe(err.to_string()))?;
            let rgba = panic::catch_unwind(AssertUnwindSafe(|| psd.rgba()))
                .map_err(|_| ProjectError::MediaProbe("PSD RGBA flatten panic".to_string()))?;
            let img = RgbaImage::from_raw(psd.width(), psd.height(), rgba).ok_or_else(|| {
                ProjectError::MediaProbe("Invalid PSD thumbnail pixel buffer".to_string())
            })?;
            DynamicImage::ImageRgba8(img)
        } else if VIDEO_EXTENSIONS.contains(&ext.as_str()) {
            extract_video_thumbnail_image(path)?
        } else {
            // Audio fallback badge PNG
            let badge = RgbaImage::from_pixel(
                max_width.min(160),
                max_height.min(90),
                Rgba([28, 36, 48, 255]),
            );
            DynamicImage::ImageRgba8(badge)
        };

        let thumb = dynamic.resize(max_width, max_height, FilterType::Triangle);
        let mut cursor = Cursor::new(Vec::new());
        thumb
            .write_to(&mut cursor, ImageFormat::Png)
            .map_err(|err| {
                ProjectError::MediaProbe(format!("PNG thumbnail encode failed: {err}"))
            })?;
        Ok(cursor.into_inner())
    }
}

struct FfprobeSummary {
    width: Option<u32>,
    height: Option<u32>,
    duration_ms: Option<u32>,
    fps: Option<f64>,
    has_audio: bool,
}

fn probe_with_ffprobe(path: &str) -> Option<FfprobeSummary> {
    let output = media_command(MediaBinary::Ffprobe)
        .ok()?
        .args([
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            path,
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let root: Value = serde_json::from_slice(&output.stdout).ok()?;
    let streams = root.get("streams").and_then(Value::as_array);

    let mut width = None;
    let mut height = None;
    let mut fps = None;
    let mut has_audio = false;
    let mut stream_duration_sec: Option<f64> = None;

    if let Some(streams) = streams {
        for stream in streams {
            let codec_type = stream.get("codec_type").and_then(Value::as_str);
            if codec_type == Some("video") && width.is_none() {
                width = stream
                    .get("width")
                    .and_then(Value::as_u64)
                    .and_then(|v| u32::try_from(v).ok());
                height = stream
                    .get("height")
                    .and_then(Value::as_u64)
                    .and_then(|v| u32::try_from(v).ok());
                fps = stream
                    .get("avg_frame_rate")
                    .and_then(Value::as_str)
                    .and_then(parse_ffprobe_rate)
                    .or_else(|| {
                        stream
                            .get("r_frame_rate")
                            .and_then(Value::as_str)
                            .and_then(parse_ffprobe_rate)
                    });
            }
            if codec_type == Some("audio") {
                has_audio = true;
            }
            if stream_duration_sec.is_none() {
                stream_duration_sec = stream
                    .get("duration")
                    .and_then(Value::as_str)
                    .and_then(|s| s.parse::<f64>().ok())
                    .filter(|v| v.is_finite() && *v > 0.0);
            }
        }
    }

    let format_duration_sec = root
        .get("format")
        .and_then(|f| f.get("duration"))
        .and_then(Value::as_str)
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v > 0.0);

    let duration_ms = format_duration_sec
        .or(stream_duration_sec)
        .map(|sec| (sec * 1_000.0).round().clamp(1.0, f64::from(u32::MAX)) as u32);

    Some(FfprobeSummary {
        width,
        height,
        duration_ms,
        fps,
        has_audio,
    })
}

fn parse_ffprobe_rate(rate: &str) -> Option<f64> {
    if let Some((num, den)) = rate.split_once('/') {
        let n = num.parse::<f64>().ok()?;
        let d = den.parse::<f64>().ok()?;
        if d > 0.0 && n > 0.0 {
            let val = n / d;
            if val.is_finite() && val <= 480.0 {
                return Some((val * 1_000.0).round() / 1_000.0);
            }
        }
        None
    } else {
        rate.parse::<f64>()
            .ok()
            .filter(|v| v.is_finite() && *v > 0.0 && *v <= 480.0)
    }
}

fn extract_waveform_peaks(path: &str, buckets: usize) -> Vec<f64> {
    if buckets == 0 {
        return Vec::new();
    }
    let Ok(mut cmd) = media_command(MediaBinary::Ffmpeg) else {
        return Vec::new();
    };
    let _ffmpeg_guard = crate::shared::observability::enter_ffmpeg_process();
    let output = cmd
        .args([
            "-v", "error", "-i", path, "-vn", "-ac", "1", "-ar", "4000", "-f", "s16le", "pipe:1",
        ])
        .output();
    let Ok(output) = output else {
        return Vec::new();
    };
    if !output.status.success() || output.stdout.len() < 2 {
        return Vec::new();
    }

    let (chunks, _) = output.stdout.as_chunks::<2>();
    let sample_count = chunks.len();
    let mut peaks = vec![0.0_f64; buckets];
    for (idx, chunk) in chunks.iter().enumerate() {
        let sample = i16::from_le_bytes(*chunk);
        let amplitude = (f64::from(sample.unsigned_abs()) / 32_768.0).clamp(0.0, 1.0);
        let bucket = (idx * buckets) / sample_count.max(1);
        if bucket < buckets && amplitude > peaks[bucket] {
            peaks[bucket] = amplitude;
        }
    }
    for peak in &mut peaks {
        *peak = (*peak * 1_000.0).round() / 1_000.0;
    }
    peaks
}

fn extract_video_thumbnail_image(path: &str) -> Result<DynamicImage, ProjectError> {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg)
        .map_err(|err| ProjectError::MediaProbe(err.to_string()))?;
    let output = {
        let _ffmpeg_guard = crate::shared::observability::enter_ffmpeg_process();
        Command::new(&ffmpeg.path)
            .args([
                "-v",
                "error",
                "-ss",
                "0.2",
                "-i",
                path,
                "-frames:v",
                "1",
                "-f",
                "image2pipe",
                "-vcodec",
                "png",
                "pipe:1",
            ])
            .output()
    }
    .map_err(|err| {
        ProjectError::MediaProbe(format!(
            "サムネイル生成用 ffmpeg ({}) の起動に失敗しました: {err}",
            ffmpeg.path.display()
        ))
    })?;
    if !output.status.success() || output.stdout.is_empty() {
        // Retry at t=0 for very short clips (< 0.2s)
        let _ffmpeg_guard = crate::shared::observability::enter_ffmpeg_process();
        let retry = Command::new(&ffmpeg.path)
            .args([
                "-v",
                "error",
                "-i",
                path,
                "-frames:v",
                "1",
                "-f",
                "image2pipe",
                "-vcodec",
                "png",
                "pipe:1",
            ])
            .output()
            .map_err(|err| {
                ProjectError::MediaProbe(format!(
                    "サムネイル生成用 ffmpeg ({}) の起動に失敗しました: {err}",
                    ffmpeg.path.display()
                ))
            })?;
        if !retry.status.success() || retry.stdout.is_empty() {
            return Err(ProjectError::MediaProbe(format!(
                "Could not extract video thumbnail from '{path}'"
            )));
        }
        return image::load_from_memory_with_format(&retry.stdout, ImageFormat::Png)
            .map_err(|err| ProjectError::MediaProbe(format!("Decode video thumb failed: {err}")));
    }
    image::load_from_memory_with_format(&output.stdout, ImageFormat::Png)
        .map_err(|err| ProjectError::MediaProbe(format!("Decode video thumb failed: {err}")))
}

fn inspect_image_metadata_safe(target: &Path) -> Result<(u32, u32, bool), String> {
    inspect_image_file_metadata(target)
}

fn decode_image_safe(target: &Path) -> Result<DynamicImage, String> {
    decode_image_file(target)
}

fn validate_model3d_file(target: &Path, ext: &str) -> Result<(), ProjectError> {
    let bytes = fs::read(target).map_err(|err| {
        ProjectError::MediaProbe(format!(
            "Failed to read 3D model '{}': {err}",
            target.display()
        ))
    })?;
    if ext == "glb" {
        if bytes.len() < 12 || &bytes[0..4] != b"glTF" {
            return Err(ProjectError::MediaProbe(format!(
                "Invalid GLB 3D model header in '{}'",
                target.display()
            )));
        }
        let version = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
        if version != 2 {
            return Err(ProjectError::MediaProbe(format!(
                "Unsupported GLB version {version} in '{}' (expected glTF 2.0)",
                target.display()
            )));
        }
    } else if ext == "obj" {
        let text = std::str::from_utf8(&bytes).map_err(|err| {
            ProjectError::MediaProbe(format!(
                "OBJ 3D model '{}' is not valid UTF-8: {err}",
                target.display()
            ))
        })?;
        let has_vertex = text.lines().any(|line| {
            let trimmed = line.trim_start();
            trimmed.starts_with("v ") || trimmed.starts_with("v\t")
        });
        let has_face = text.lines().any(|line| {
            let trimmed = line.trim_start();
            trimmed.starts_with("f ") || trimmed.starts_with("f\t")
        });
        if !has_vertex || !has_face {
            return Err(ProjectError::MediaProbe(format!(
                "OBJ 3D model '{}' contains no renderable vertices/faces",
                target.display()
            )));
        }
    } else if ext == "gltf" {
        let text = std::str::from_utf8(&bytes).map_err(|err| {
            ProjectError::MediaProbe(format!(
                "glTF 3D model '{}' is not valid UTF-8: {err}",
                target.display()
            ))
        })?;
        let parsed: Value = serde_json::from_str(text).map_err(|err| {
            ProjectError::MediaProbe(format!(
                "Invalid glTF JSON in '{}': {err}",
                target.display()
            ))
        })?;
        let has_meshes = parsed
            .get("meshes")
            .and_then(Value::as_array)
            .is_some_and(|arr| !arr.is_empty());
        if !has_meshes {
            return Err(ProjectError::MediaProbe(format!(
                "glTF 3D model '{}' contains no meshes",
                target.display()
            )));
        }
    } else if ext == "stl" {
        let is_valid_binary = bytes.len() >= 84 && {
            let tri_count =
                u32::from_le_bytes([bytes[80], bytes[81], bytes[82], bytes[83]]) as usize;
            tri_count > 0
                && tri_count
                    .checked_mul(50)
                    .and_then(|n| n.checked_add(84))
                    .is_some_and(|expected| expected == bytes.len())
        };
        if !is_valid_binary {
            let text = std::str::from_utf8(&bytes).map_err(|err| {
                ProjectError::MediaProbe(format!(
                    "STL 3D model '{}' is neither valid binary STL nor UTF-8 ASCII STL: {err}",
                    target.display()
                ))
            })?;
            let lower = text.to_ascii_lowercase();
            if !lower.contains("solid") || !lower.contains("facet") || !lower.contains("vertex") {
                return Err(ProjectError::MediaProbe(format!(
                    "STL 3D model '{}' contains no renderable facets",
                    target.display()
                )));
            }
        }
    }
    Ok(())
}
