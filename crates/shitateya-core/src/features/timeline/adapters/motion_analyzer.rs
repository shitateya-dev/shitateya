use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};

use crate::features::timeline::application::ports::MotionAnalyzerPort;
use crate::features::timeline::domain::{
    estimate_camera_motion_across_rgba_frames, track_region_across_rgba_frames, AnalysisRgbaFrame,
    CameraMotionSampleSpec, ClipMotionTrackSpec, ClipStabilizationSpec, MotionTrackAnalysisOptions,
    StabilizationAnalysisOptions, TimelineError, TrackPointSpec, TrackingRegionSpec,
};
use crate::media_binaries::{resolve_media_binary, MediaBinary};

const MAX_ANALYSIS_WIDTH: u32 = 320;
const MAX_ANALYSIS_FRAMES: u32 = 450;

type DecodedAnalysisFrames = (u32, u32, Vec<(f64, Vec<u8>)>);

/// Real decoded-frame motion analyzer using FFmpeg to decode clip video frames into RGBA8
/// buffers and running pure-domain camera shake estimation & 2D template tracking.
#[derive(Default)]
pub struct FfmpegMotionAnalyzer;

impl FfmpegMotionAnalyzer {
    fn probe_video_dimensions(
        ffmpeg_path: &Path,
        source_path: &str,
        source_in_ms: u32,
    ) -> Result<(u32, u32), TimelineError> {
        let probe_once = |with_seek: bool| -> Option<(u32, u32)> {
            let _ffmpeg_guard = crate::shared::observability::enter_ffmpeg_process();
            let mut cmd = Command::new(ffmpeg_path);
            cmd.args(["-hide_banner", "-v", "error"]);
            if with_seek && source_in_ms > 0 {
                cmd.args(["-ss", &format!("{:.3}", f64::from(source_in_ms) / 1_000.0)]);
            }
            let out = cmd
                .args([
                    "-i",
                    source_path,
                    "-frames:v",
                    "1",
                    "-f",
                    "image2pipe",
                    "-vcodec",
                    "png",
                    "pipe:1",
                ])
                .output()
                .ok()?;
            if !out.status.success()
                || out.stdout.len() < 24
                || &out.stdout[0..8] != b"\x89PNG\r\n\x1a\n"
            {
                return None;
            }
            let w = u32::from_be_bytes([
                out.stdout[16],
                out.stdout[17],
                out.stdout[18],
                out.stdout[19],
            ]);
            let h = u32::from_be_bytes([
                out.stdout[20],
                out.stdout[21],
                out.stdout[22],
                out.stdout[23],
            ]);
            (w > 0 && h > 0).then_some((w, h))
        };

        probe_once(true)
            .or_else(|| probe_once(false))
            .ok_or_else(|| {
                TimelineError::Export(format!(
                    "映像解析用の解像度取得に失敗しました: '{source_path}'"
                ))
            })
    }

    fn decode_analysis_frames(
        source_path: &str,
        source_in_ms: u32,
        duration_ms: u32,
        fps: u32,
    ) -> Result<DecodedAnalysisFrames, TimelineError> {
        if source_path.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "Video source path for motion analysis must not be empty".to_string(),
            ));
        }
        if !Path::new(source_path).is_file() {
            return Err(TimelineError::InvalidSpec(format!(
                "Video source file does not exist: {source_path}"
            )));
        }
        let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg)
            .map_err(|err| TimelineError::Export(err.to_string()))?;

        let (src_w, src_h) = Self::probe_video_dimensions(&ffmpeg.path, source_path, source_in_ms)?;
        let (an_w, an_h) = if src_w <= MAX_ANALYSIS_WIDTH {
            (src_w.max(16), src_h.max(16))
        } else {
            let scale = f64::from(MAX_ANALYSIS_WIDTH) / f64::from(src_w);
            let h = ((f64::from(src_h) * scale).round() as u32).max(16);
            let even_h = if h.is_multiple_of(2) { h } else { h + 1 };
            (MAX_ANALYSIS_WIDTH, even_h)
        };

        let base_fps = fps.clamp(1, 30);
        let dur_sec = f64::from(duration_ms.max(100)) / 1_000.0;
        let raw_frame_count = (dur_sec * f64::from(base_fps)).round().max(2.0) as u32;
        let (analysis_fps_f, expected_frames) = if raw_frame_count > MAX_ANALYSIS_FRAMES {
            let eff_fps = (f64::from(MAX_ANALYSIS_FRAMES) / dur_sec).max(1.0);
            (eff_fps, MAX_ANALYSIS_FRAMES)
        } else {
            (f64::from(base_fps), raw_frame_count)
        };

        let vf = format!(
            "fps={analysis_fps_f:.6}:start_time=0:round=up,scale={an_w}:{an_h}:flags=bilinear"
        );
        let _ffmpeg_guard = crate::shared::observability::enter_ffmpeg_process();
        let mut cmd = Command::new(&ffmpeg.path);
        cmd.args(["-hide_banner", "-v", "error"]);
        if source_in_ms > 0 {
            cmd.args(["-ss", &format!("{:.3}", f64::from(source_in_ms) / 1_000.0)]);
        }
        cmd.args([
            "-t",
            &format!("{:.3}", dur_sec + 0.25),
            "-i",
            source_path,
            "-vf",
            &vf,
            "-frames:v",
            &expected_frames.to_string(),
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgba",
            "pipe:1",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

        let mut child = cmd.spawn().map_err(|err| {
            TimelineError::Export(format!(
                "映像解析用 ffmpeg ({}) の起動に失敗しました: {err}",
                ffmpeg.path.display()
            ))
        })?;

        let frame_bytes = (an_w as usize) * (an_h as usize) * 4;
        let mut frames: Vec<(f64, Vec<u8>)> = Vec::with_capacity(expected_frames as usize);

        if let Some(mut stdout) = child.stdout.take() {
            for idx in 0..expected_frames {
                let mut buf = vec![0_u8; frame_bytes];
                match stdout.read_exact(&mut buf) {
                    Ok(()) => {
                        let time_ms = ((f64::from(idx) * 1_000.0 / analysis_fps_f) * 1_000.0)
                            .round()
                            / 1_000.0;
                        frames.push((time_ms, buf));
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::UnexpectedEof => {
                        break;
                    }
                    Err(err) => {
                        let _ = child.kill();
                        let _ = child.wait();
                        return Err(TimelineError::Export(format!(
                            "映像解析フレームの読み込みに失敗しました: {err}"
                        )));
                    }
                }
            }
        }

        let output = child.wait_with_output().map_err(|err| {
            TimelineError::Export(format!("映像解析用 ffmpeg の終了待機に失敗しました: {err}"))
        })?;

        if frames.is_empty() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(TimelineError::Export(format!(
                "映像素材 '{source_path}' から解析用フレームを 1 枚も復号できませんでした{}",
                if stderr.is_empty() {
                    String::new()
                } else {
                    format!(": {stderr}")
                }
            )));
        }

        Ok((an_w, an_h, frames))
    }
}

impl MotionAnalyzerPort for FfmpegMotionAnalyzer {
    fn analyze_clip_stabilization(
        &self,
        source_path: &str,
        source_in_ms: u32,
        duration_ms: u32,
        fps: u32,
        ref_width: u32,
        ref_height: u32,
        options: &StabilizationAnalysisOptions,
    ) -> Result<ClipStabilizationSpec, TimelineError> {
        options.validate()?;
        let (an_w, an_h, decoded) =
            Self::decode_analysis_frames(source_path, source_in_ms, duration_ms, fps)?;
        let refs: Vec<AnalysisRgbaFrame<'_>> = decoded
            .iter()
            .map(|(time_ms, buf)| AnalysisRgbaFrame {
                width: an_w,
                height: an_h,
                time_ms: *time_ms,
                rgba: buf.as_slice(),
            })
            .collect();

        let raw_samples = estimate_camera_motion_across_rgba_frames(&refs);
        let safe_ref_w = ref_width.max(16);
        let safe_ref_h = ref_height.max(16);
        let scale_x = f64::from(safe_ref_w) / f64::from(an_w.max(1));
        let scale_y = f64::from(safe_ref_h) / f64::from(an_h.max(1));

        let samples: Vec<CameraMotionSampleSpec> = raw_samples
            .into_iter()
            .map(|s| CameraMotionSampleSpec {
                frame_index: s.frame_index,
                time_ms: s.time_ms,
                x: (s.x * scale_x * 1_000.0).round() / 1_000.0,
                y: (s.y * scale_y * 1_000.0).round() / 1_000.0,
                rotation_deg: s.rotation_deg,
            })
            .collect();

        let mut spec = ClipStabilizationSpec {
            enabled: true,
            mode: options.mode,
            smoothing_kernel: options.smoothing_kernel,
            strength: options.strength,
            camera_lock: options.camera_lock,
            auto_crop: options.auto_crop,
            max_zoom: options.max_zoom,
            ref_width: safe_ref_w,
            ref_height: safe_ref_h,
            samples,
            applied_zoom: 1.0,
            required_zoom: 1.0,
            bypassed: false,
        };
        spec.recompute_zoom_metrics();
        spec.validate()?;
        Ok(spec)
    }

    fn analyze_clip_motion_track(
        &self,
        source_path: &str,
        source_in_ms: u32,
        duration_ms: u32,
        fps: u32,
        options: &MotionTrackAnalysisOptions,
    ) -> Result<ClipMotionTrackSpec, TimelineError> {
        options.validate()?;
        let (an_w, an_h, decoded) =
            Self::decode_analysis_frames(source_path, source_in_ms, duration_ms, fps)?;
        let refs: Vec<AnalysisRgbaFrame<'_>> = decoded
            .iter()
            .map(|(time_ms, buf)| AnalysisRgbaFrame {
                width: an_w,
                height: an_h,
                time_ms: *time_ms,
                rgba: buf.as_slice(),
            })
            .collect();

        let safe_ref_w = options.ref_width.max(16);
        let safe_ref_h = options.ref_height.max(16);
        let to_an_x = f64::from(an_w) / f64::from(safe_ref_w);
        let to_an_y = f64::from(an_h) / f64::from(safe_ref_h);
        let to_ref_x = f64::from(safe_ref_w) / f64::from(an_w.max(1));
        let to_ref_y = f64::from(safe_ref_h) / f64::from(an_h.max(1));

        let scaled_region = TrackingRegionSpec {
            x: options.region.x * to_an_x,
            y: options.region.y * to_an_y,
            width: (options.region.width * to_an_x).max(4.0),
            height: (options.region.height * to_an_y).max(4.0),
        };
        let scaled_radius = ((f64::from(options.search_radius.max(8)) * to_an_x.max(to_an_y))
            .round() as u32)
            .clamp(8, 64);

        let raw_points = track_region_across_rgba_frames(&refs, scaled_region, scaled_radius);
        let points: Vec<TrackPointSpec> = raw_points
            .into_iter()
            .map(|pt| TrackPointSpec {
                frame_index: pt.frame_index,
                time_ms: pt.time_ms,
                x: (pt.x * to_ref_x * 1_000.0).round() / 1_000.0,
                y: (pt.y * to_ref_y * 1_000.0).round() / 1_000.0,
                center_x: (pt.center_x * to_ref_x * 1_000.0).round() / 1_000.0,
                center_y: (pt.center_y * to_ref_y * 1_000.0).round() / 1_000.0,
                dx: (pt.dx * to_ref_x * 1_000.0).round() / 1_000.0,
                dy: (pt.dy * to_ref_y * 1_000.0).round() / 1_000.0,
                confidence: pt.confidence,
                lost: pt.lost,
            })
            .collect();

        let spec = ClipMotionTrackSpec {
            enabled: true,
            region: options.region,
            ref_width: safe_ref_w,
            ref_height: safe_ref_h,
            points,
            attachment: options.attachment.clone().unwrap_or_default(),
            bypassed: false,
            manual_overrides: Vec::new(),
        };
        spec.validate()?;
        Ok(spec)
    }
}
