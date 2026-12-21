use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use super::subtitle_renderer::{render_subtitle_cues_to_pngs, resolve_system_font_path};
use crate::features::timeline::application::ports::VideoExporterPort;
use crate::features::timeline::domain::{
    cue_requires_cjk_font, TimelineError, TimelineRenderPlan, VideoExportOutcome,
};
use crate::media_binaries::{is_media_binary_available, resolve_media_binary, MediaBinary};

static TEMP_SRT_COUNTER: AtomicU64 = AtomicU64::new(1);
static DRAWTEXT_AVAILABLE_CACHE: OnceLock<Mutex<Option<(PathBuf, bool)>>> = OnceLock::new();

#[derive(Debug, Clone)]
enum SubtitleBurnInPlan {
    None,
    Drawtext { fontfile: Option<String> },
    OverlayPngs { paths: Vec<PathBuf> },
}

/// Concrete FFmpeg video exporter that turns a pure `TimelineRenderPlan`
/// into an `ffmpeg` invocation. When all referenced source assets exist on
/// disk and `ffmpeg` is available, renders a real H.264/AAC MP4 (with optional
/// timed `mov_text` subtitles and styled `drawtext` burn-in when supported).
/// When assets are virtual paths (e.g. dry-run / unit planning), safely returns
/// the verified filter plan without failing.
#[derive(Default)]
pub struct FfmpegVideoExporter;

impl FfmpegVideoExporter {
    pub fn is_ffmpeg_available() -> bool {
        is_media_binary_available(MediaBinary::Ffmpeg)
    }

    pub fn is_drawtext_available() -> bool {
        let Ok(resolved) = resolve_media_binary(MediaBinary::Ffmpeg) else {
            return false;
        };
        let cache = DRAWTEXT_AVAILABLE_CACHE.get_or_init(|| Mutex::new(None));
        if let Ok(guard) = cache.lock() {
            if let Some((cached_path, cached_available)) = guard.as_ref() {
                if cached_path == &resolved.path {
                    return *cached_available;
                }
            }
        }
        let available = Command::new(&resolved.path)
            .args(["-hide_banner", "-filters"])
            .output()
            .ok()
            .filter(|out| out.status.success())
            .is_some_and(|out| {
                String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .any(|line| line.contains(" drawtext "))
            });
        if let Ok(mut guard) = cache.lock() {
            *guard = Some((resolved.path, available));
        }
        available
    }

    pub fn build_ffmpeg_args(
        plan: &TimelineRenderPlan,
        srt_path: Option<&Path>,
        enable_drawtext: bool,
    ) -> Vec<String> {
        let burn_in = if enable_drawtext && !plan.subtitle_cues.is_empty() {
            let needs_cjk = plan.subtitle_cues.iter().any(cue_requires_cjk_font);
            let fontfile = plan
                .subtitle_cues
                .first()
                .and_then(|cue| resolve_system_font_path(&cue.style.font_family, needs_cjk))
                .map(|p| p.to_string_lossy().to_string());
            SubtitleBurnInPlan::Drawtext { fontfile }
        } else {
            SubtitleBurnInPlan::None
        };
        Self::build_ffmpeg_args_with_burn_in(plan, srt_path, &burn_in)
    }

    fn build_ffmpeg_args_with_burn_in(
        plan: &TimelineRenderPlan,
        srt_path: Option<&Path>,
        burn_in: &SubtitleBurnInPlan,
    ) -> Vec<String> {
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

        let mut next_input_idx = plan.inputs.len();
        let mut overlay_input_indices = Vec::new();
        if let SubtitleBurnInPlan::OverlayPngs { paths } = burn_in {
            for png_path in paths {
                args.push("-i".to_string());
                args.push(png_path.to_string_lossy().to_string());
                overlay_input_indices.push(next_input_idx);
                next_input_idx += 1;
            }
        }

        let srt_input_idx = if let Some(path) = srt_path {
            let idx = next_input_idx;
            args.push("-i".to_string());
            args.push(path.to_string_lossy().to_string());
            Some(idx)
        } else {
            None
        };

        let active_filter_graph = match burn_in {
            SubtitleBurnInPlan::Drawtext { fontfile } if !plan.subtitle_cues.is_empty() => {
                plan.build_filter_complex_with_drawtext_font(fontfile.as_deref())
            }
            SubtitleBurnInPlan::OverlayPngs { .. } if !overlay_input_indices.is_empty() => {
                plan.build_filter_complex_with_subtitle_overlays(&overlay_input_indices)
            }
            _ => plan.filter_complex.clone(),
        };

        args.push("-filter_complex".to_string());
        args.push(active_filter_graph);

        args.push("-map".to_string());
        args.push("[vout]".to_string());

        if plan.has_audio_output {
            args.push("-map".to_string());
            args.push("[aout]".to_string());
        }
        if let Some(idx) = srt_input_idx {
            args.push("-map".to_string());
            args.push(format!("{idx}:s"));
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

        if srt_input_idx.is_some() {
            args.push("-c:s".to_string());
            args.push("mov_text".to_string());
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
            let planned_args = Self::build_ffmpeg_args(plan, None, false);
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

        let temp_srt_path = match plan.render_srt() {
            Some(srt_body) => {
                let path = create_temp_srt_path(&plan.project_id);
                fs::write(&path, srt_body).map_err(|err| {
                    TimelineError::Export(format!("Failed to write temporary subtitle SRT: {err}"))
                })?;
                Some(path)
            }
            None => None,
        };

        let mut temp_overlay_dir: Option<PathBuf> = None;
        let burn_in_plan = if plan.include_subtitles && !plan.subtitle_cues.is_empty() {
            let needs_cjk = plan.subtitle_cues.iter().any(cue_requires_cjk_font);
            let drawtext_font = plan
                .subtitle_cues
                .first()
                .and_then(|cue| resolve_system_font_path(&cue.style.font_family, needs_cjk));

            if Self::is_drawtext_available() && drawtext_font.is_some() {
                SubtitleBurnInPlan::Drawtext {
                    fontfile: drawtext_font.map(|p| p.to_string_lossy().to_string()),
                }
            } else {
                let overlay_dir = create_temp_overlay_dir(&plan.project_id);
                let png_paths = render_subtitle_cues_to_pngs(
                    &plan.subtitle_cues,
                    plan.width,
                    plan.height,
                    &overlay_dir,
                )?;
                temp_overlay_dir = Some(overlay_dir);
                SubtitleBurnInPlan::OverlayPngs { paths: png_paths }
            }
        } else {
            SubtitleBurnInPlan::None
        };

        let subtitles_burned_in = !matches!(burn_in_plan, SubtitleBurnInPlan::None);
        let args =
            Self::build_ffmpeg_args_with_burn_in(plan, temp_srt_path.as_deref(), &burn_in_plan);
        let command_result = Command::new(&ffmpeg.path).args(&args).output();

        if let Some(ref srt_file) = temp_srt_path {
            let _ = fs::remove_file(srt_file);
        }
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

fn create_temp_srt_path(project_id: &str) -> PathBuf {
    let seq = TEMP_SRT_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let safe_id: String = project_id
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '_' })
        .collect();
    std::env::temp_dir().join(format!("shitateya_subtitles_{safe_id}_{pid}_{seq}.srt"))
}

fn create_temp_overlay_dir(project_id: &str) -> PathBuf {
    let seq = TEMP_SRT_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let safe_id: String = project_id
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '_' })
        .collect();
    std::env::temp_dir().join(format!("shitateya_sub_overlays_{safe_id}_{pid}_{seq}"))
}
