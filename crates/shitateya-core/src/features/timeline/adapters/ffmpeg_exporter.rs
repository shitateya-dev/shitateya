use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use super::subtitle_renderer::render_subtitle_cues_to_pngs;
use crate::features::timeline::application::ports::VideoExporterPort;
use crate::features::timeline::domain::{
    subtitle_overlay_duration_sec, TimelineError, TimelineRenderPlan, VideoExportOutcome,
};
use crate::media_binaries::{is_media_binary_available, resolve_media_binary, MediaBinary};

static TEMP_OVERLAY_COUNTER: AtomicU64 = AtomicU64::new(1);

/// Concrete FFmpeg video exporter that turns a pure `TimelineRenderPlan`
/// into an `ffmpeg` invocation. When all referenced source assets exist on
/// disk and `ffmpeg` is available, renders a real H.264/AAC MP4 with
/// subtitles burned in from the same pictures the preview frame draws.
///
/// No separate text subtitle track is muxed: MP4 cannot mark it "off by
/// default" (FFmpeg always enables the first subtitle track), so players
/// would show every subtitle twice. Text subtitles are exported as SRT.
/// When assets are virtual paths (e.g. dry-run / unit planning), safely returns
/// the verified filter plan without failing.
#[derive(Default)]
pub struct FfmpegVideoExporter;

impl FfmpegVideoExporter {
    pub fn is_ffmpeg_available() -> bool {
        is_media_binary_available(MediaBinary::Ffmpeg)
    }

    /// FFmpeg arguments for `plan`. `subtitle_pngs` are the burned-in subtitle
    /// pictures, one per `plan.subtitle_cues` entry (empty for no burn-in).
    pub fn build_ffmpeg_args(plan: &TimelineRenderPlan, subtitle_pngs: &[PathBuf]) -> Vec<String> {
        let mut args = vec![
            "-y".to_string(),
            "-hide_banner".to_string(),
            "-loglevel".to_string(),
            "error".to_string(),
        ];

        for input in &plan.inputs {
            let dur_sec = f64::from(input.duration_ms) / 1_000.0;
            if input.is_still_image {
                args.push("-loop".to_string());
                args.push("1".to_string());
                args.push("-t".to_string());
                args.push(format!("{dur_sec:.3}"));
                args.push("-i".to_string());
                args.push(input.source_path.clone());
            } else {
                if input.source_in_ms > 0 {
                    args.push("-ss".to_string());
                    args.push(format!("{:.3}", f64::from(input.source_in_ms) / 1_000.0));
                }
                args.push("-t".to_string());
                args.push(format!("{dur_sec:.3}"));
                args.push("-i".to_string());
                args.push(input.source_path.clone());
            }
        }

        let mut overlay_input_indices = Vec::new();
        for (input_idx, (cue, png_path)) in
            (plan.inputs.len()..).zip(plan.subtitle_cues.iter().zip(subtitle_pngs))
        {
            args.push("-loop".to_string());
            args.push("1".to_string());
            args.push("-framerate".to_string());
            args.push(plan.fps.to_string());
            args.push("-t".to_string());
            args.push(format!("{:.3}", subtitle_overlay_duration_sec(cue)));
            args.push("-i".to_string());
            args.push(png_path.to_string_lossy().to_string());
            overlay_input_indices.push(input_idx);
        }

        let active_filter_graph = if overlay_input_indices.is_empty() {
            plan.filter_complex.clone()
        } else {
            plan.build_filter_complex_with_subtitle_overlays(&overlay_input_indices)
        };

        args.push("-filter_complex".to_string());
        args.push(active_filter_graph);

        args.push("-map".to_string());
        args.push("[vout]".to_string());

        if plan.has_audio_output {
            args.push("-map".to_string());
            args.push("[aout]".to_string());
        }

        args.push("-c:v".to_string());
        args.push("libx264".to_string());
        args.push("-pix_fmt".to_string());
        args.push("yuv420p".to_string());
        args.push("-r".to_string());
        args.push(plan.fps.to_string());
        args.push("-preset".to_string());
        args.push("veryfast".to_string());
        args.push("-crf".to_string());
        args.push("20".to_string());

        if plan.has_audio_output {
            args.push("-c:a".to_string());
            args.push("aac".to_string());
            args.push("-b:a".to_string());
            args.push("192k".to_string());
        }

        args.push("-movflags".to_string());
        args.push("+faststart".to_string());
        args.push(plan.output_path.clone());
        args
    }
}

impl VideoExporterPort for FfmpegVideoExporter {
    fn export_video(&self, plan: &TimelineRenderPlan) -> Result<VideoExportOutcome, TimelineError> {
        let media_paths = plan.referenced_media_paths();
        let missing_paths: Vec<&str> = media_paths
            .iter()
            .copied()
            .filter(|path| !Path::new(path).is_file())
            .collect();

        let all_virtual_or_empty =
            media_paths.is_empty() || missing_paths.len() == media_paths.len();
        if all_virtual_or_empty {
            let planned_args = Self::build_ffmpeg_args(plan, &[]);
            return Ok(VideoExportOutcome {
                output_path: plan.output_path.clone(),
                mix_preset: plan.mix_preset,
                duration_ms: plan.total_duration_ms,
                audible_track_ids: plan.audible_track_ids.clone(),
                ffmpeg_filter_summary: plan.summary.clone(),
                executed_ffmpeg: false,
                subtitles_burned_in: false,
                ffmpeg_args: planned_args,
            });
        }

        if !missing_paths.is_empty() {
            return Err(TimelineError::Export(format!(
                "Missing media source file(s): {}",
                missing_paths.join(", ")
            )));
        }

        let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg)
            .map_err(|err| TimelineError::Export(err.to_string()))?;

        let output_path = Path::new(&plan.output_path);
        if let Some(parent) = output_path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|err| {
                    TimelineError::Export(format!("Failed to create output directory: {err}"))
                })?;
            }
        }

        let mut temp_overlay_dir: Option<PathBuf> = None;
        let subtitle_pngs = if plan.include_subtitles && !plan.subtitle_cues.is_empty() {
            let overlay_dir = create_temp_overlay_dir(&plan.project_id);
            let rendered = match render_subtitle_cues_to_pngs(
                &plan.subtitle_cues,
                plan.width,
                plan.height,
                &overlay_dir,
            ) {
                Ok(paths) => paths,
                Err(err) => {
                    let _ = fs::remove_dir_all(&overlay_dir);
                    return Err(err);
                }
            };
            temp_overlay_dir = Some(overlay_dir);
            rendered
        } else {
            Vec::new()
        };

        let subtitles_burned_in = !subtitle_pngs.is_empty();
        let args = Self::build_ffmpeg_args(plan, &subtitle_pngs);
        let command_result = Command::new(&ffmpeg.path).args(&args).output();

        if let Some(ref overlay_dir) = temp_overlay_dir {
            let _ = fs::remove_dir_all(overlay_dir);
        }

        let output = command_result.map_err(|err| {
            TimelineError::Export(format!(
                "動画書き出し用 ffmpeg ({}) の起動に失敗しました: {err}",
                ffmpeg.path.display()
            ))
        })?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(TimelineError::Export(format!(
                "ffmpeg exited with status {}: {}",
                output.status,
                if stderr.is_empty() {
                    "unknown ffmpeg error"
                } else {
                    &stderr
                }
            )));
        }

        let metadata = fs::metadata(output_path)
            .map_err(|err| TimelineError::Export(format!("Exported MP4 was not created: {err}")))?;
        if metadata.len() == 0 {
            return Err(TimelineError::Export(
                "ffmpeg produced an empty output file".to_string(),
            ));
        }

        Ok(VideoExportOutcome {
            output_path: plan.output_path.clone(),
            mix_preset: plan.mix_preset,
            duration_ms: plan.total_duration_ms,
            audible_track_ids: plan.audible_track_ids.clone(),
            ffmpeg_filter_summary: plan.summary.clone(),
            executed_ffmpeg: true,
            subtitles_burned_in,
            ffmpeg_args: args,
        })
    }
}

fn create_temp_overlay_dir(project_id: &str) -> PathBuf {
    let seq = TEMP_OVERLAY_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let safe_id: String = project_id
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '_' })
        .collect();
    std::env::temp_dir().join(format!("shitateya_sub_overlays_{safe_id}_{pid}_{seq}"))
}
