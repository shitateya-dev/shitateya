//! Shared RGBA compositor and lossless FFmpeg MP4 exporter for cel timesheets (Issue #490).
//!
//! Both preview PNG frames and real FFmpeg MP4 exports call `composite_cel_timesheet_frame_rgba`
//! so every frame is evaluated identically with strict step (non-interpolated) cell selection.

use std::collections::{BTreeMap, BTreeSet};
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

use image::{imageops::FilterType, RgbaImage};

use crate::features::timeline::domain::cel_timesheet::{
    map_output_frame_to_source_frame, CelTimesheetSpec,
};
use crate::features::timeline::domain::TimelineError;
use crate::media_binaries::{resolve_media_binary, MediaBinary};

/// Single shared RGBA compositor used by BOTH preview PNG generation and FFmpeg MP4 export.
pub fn composite_cel_timesheet_frame_rgba(
    sheet: &CelTimesheetSpec,
    frame_index: u32,
    width: u32,
    height: u32,
) -> Result<RgbaImage, TimelineError> {
    if width == 0 || height == 0 {
        return Err(TimelineError::InvalidSpec(
            "Render dimensions must be positive".to_string(),
        ));
    }
    let hits = sheet.evaluate_frame(frame_index)?;
    let mut canvas = RgbaImage::from_pixel(width, height, image::Rgba([0, 0, 0, 255]));
    for hit in hits {
        let loaded = image::open(&hit.asset_path).map_err(|err| {
            TimelineError::InvalidSpec(format!(
                "Failed to decode cel image '{}': {err}",
                hit.asset_path
            ))
        })?;
        let rgba = if loaded.width() == width && loaded.height() == height {
            loaded.to_rgba8()
        } else {
            loaded
                .resize_exact(width, height, FilterType::Nearest)
                .to_rgba8()
        };
        alpha_over_in_place(&mut canvas, &rgba);
    }
    Ok(canvas)
}

/// Exports an MP4 directly from `composite_cel_timesheet_frame_rgba`, mapping speed changes via
/// floored integer frame indices so adjacent drawings never blend or interpolate.
pub fn export_cel_timesheet_mp4_with_speed(
    sheet: &CelTimesheetSpec,
    output_path: &Path,
    width: u32,
    height: u32,
    output_frame_count: u32,
    speed_factor: f64,
) -> Result<(), TimelineError> {
    sheet.validate()?;
    if width == 0 || height == 0 {
        return Err(TimelineError::InvalidSpec(
            "Render dimensions must be positive".to_string(),
        ));
    }
    if output_frame_count == 0 {
        return Err(TimelineError::InvalidSpec(
            "output_frame_count must be positive".to_string(),
        ));
    }
    let mut source_indices: Vec<u32> = Vec::with_capacity(output_frame_count as usize);
    let mut checked_src_indices: BTreeSet<u32> = BTreeSet::new();
    for out_idx in 0..output_frame_count {
        let src_idx = map_output_frame_to_source_frame(out_idx, speed_factor, sheet.total_frames)?;
        if checked_src_indices.insert(src_idx) {
            for hit in sheet.evaluate_frame(src_idx)? {
                if !Path::new(&hit.asset_path).is_file() {
                    return Err(TimelineError::InvalidSpec(format!(
                        "Failed to decode cel image '{}': file not found",
                        hit.asset_path
                    )));
                }
            }
        }
        source_indices.push(src_idx);
    }
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg)
        .map_err(|err| TimelineError::InvalidSpec(format!("ffmpeg binary unavailable: {err}")))?;
    if let Some(parent) = output_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let size_arg = format!("{width}x{height}");
    let fps_arg = sheet.fps.to_string();
    let mut child = Command::new(&ffmpeg.path)
        .args([
            "-y",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgba",
            "-s",
            &size_arg,
            "-r",
            &fps_arg,
            "-i",
            "-",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "0",
            "-pix_fmt",
            "yuv444p",
        ])
        .arg(output_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| TimelineError::InvalidSpec(format!("Failed to spawn ffmpeg: {err}")))?;

    let mut cache: BTreeMap<u32, Vec<u8>> = BTreeMap::new();
    let write_result: Result<(), TimelineError> = (|| {
        let stdin = child
            .stdin
            .as_mut()
            .ok_or_else(|| TimelineError::InvalidSpec("Failed to open ffmpeg stdin".to_string()))?;
        for (out_idx, src_idx) in source_indices.into_iter().enumerate() {
            let raw_buf = if let Some(cached) = cache.get(&src_idx) {
                cached
            } else {
                let img = composite_cel_timesheet_frame_rgba(sheet, src_idx, width, height)?;
                cache.insert(src_idx, img.into_raw());
                cache.get(&src_idx).expect("just inserted")
            };
            stdin.write_all(raw_buf).map_err(|err| {
                TimelineError::InvalidSpec(format!("Failed to write frame {out_idx}: {err}"))
            })?;
        }
        Ok(())
    })();
    if let Err(err) = write_result {
        let _ = child.stdin.take();
        let _ = child.kill();
        let _ = child.wait();
        let _ = std::fs::remove_file(output_path);
        return Err(err);
    }
    let output = child.wait_with_output().map_err(|err| {
        let _ = std::fs::remove_file(output_path);
        TimelineError::InvalidSpec(format!("Failed to wait on ffmpeg: {err}"))
    })?;
    if !output.status.success() {
        let _ = std::fs::remove_file(output_path);
        return Err(TimelineError::InvalidSpec(format!(
            "ffmpeg failed: {}",
            String::from_utf8_lossy(&output.stderr)
        )));
    }
    Ok(())
}

fn alpha_over_in_place(dst: &mut RgbaImage, src: &RgbaImage) {
    for (d, s) in dst.pixels_mut().zip(src.pixels()) {
        let sa = f32::from(s.0[3]) / 255.0;
        if sa <= 0.0 {
            continue;
        }
        if sa >= 1.0 {
            *d = *s;
            continue;
        }
        let inv = 1.0 - sa;
        for c in 0..3 {
            let v = f32::from(s.0[c]) * sa + f32::from(d.0[c]) * inv;
            d.0[c] = v.round().clamp(0.0, 255.0) as u8;
        }
        d.0[3] = 255;
    }
}
