use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use super::export_finishing::{
    finishing_video_chain, prepare_loudness, video_encoding_args, PartialOutput, COMPOSED_AUDIO,
    FINISHED_AUDIO, FINISHED_VIDEO,
};
use super::subtitle_renderer::{render_subtitle_cues_to_pngs, resolve_system_font_path};
use crate::features::timeline::application::ports::VideoExporterPort;
use crate::features::timeline::domain::{
    cue_requires_cjk_font, AppliedVideoEncoding, ResolvedVideoEncoding, TimelineError,
    TimelineRenderPlan, VideoExportOutcome,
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

/// 合成の出口の後ろの仕上げと、書き出す先（成功するまでは一時ファイル）。
struct OutputFinish<'a> {
    encoding: &'a ResolvedVideoEncoding,
    /// 音の大きさをそろえる段（指定がなければ `None` で、ミックスどおり）。
    audio_chain: Option<&'a str>,
    output_path: &'a str,
}

/// Concrete FFmpeg video exporter that turns a pure `TimelineRenderPlan`
/// into an `ffmpeg` invocation. When all referenced source assets exist on
/// disk and `ffmpeg` is available, renders a real H.264/AAC MP4 (with optional
/// timed `mov_text` subtitles and styled `drawtext` burn-in when supported).
/// When assets are virtual paths (e.g. dry-run / unit planning), safely returns
/// the verified filter plan (with the requested encoding) without failing.
///
/// 実際に書き出すときは次の順で進める。
/// 1. 音の大きさの指定があれば、完成ミックスを 1 回測る（2 パスの 1 回目）。
/// 2. 出力先と同じフォルダの一時ファイルへ、仕上げの段（色・コマ・音）を足して書き出す。
/// 3. 一時ファイルの音を測り直し、成功したときだけ出力先へ置き換える。
///    途中で失敗したら一時ファイルを消し、出力先の既存ファイルには触れない。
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
        encoding: &ResolvedVideoEncoding,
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
        let finish = OutputFinish {
            encoding,
            audio_chain: None,
            output_path: &plan.output_path,
        };
        Self::build_ffmpeg_args_with_burn_in(plan, srt_path, &burn_in, &finish)
    }

    /// 合成の計画が参照する素材の入力引数（書き出しと音の測定で同じものを使う）。
    fn media_input_args(plan: &TimelineRenderPlan) -> Vec<String> {
        let mut args = Vec::new();
        for input in &plan.inputs {
            let dur_sec = f64::from(input.duration_ms) / 1_000.0;
            if input.is_still_image {
                args.push("-loop".to_string());
                args.push("1".to_string());
            } else if input.source_in_ms > 0 {
                args.push("-ss".to_string());
                args.push(format!("{:.3}", f64::from(input.source_in_ms) / 1_000.0));
            }
            args.push("-t".to_string());
            args.push(format!("{dur_sec:.3}"));
            args.push("-i".to_string());
            args.push(input.source_path.clone());
        }
        args
    }

    fn build_ffmpeg_args_with_burn_in(
        plan: &TimelineRenderPlan,
        srt_path: Option<&Path>,
        burn_in: &SubtitleBurnInPlan,
        finish: &OutputFinish<'_>,
    ) -> Vec<String> {
        let mut args = vec![
            "-y".to_string(),
            "-hide_banner".to_string(),
            "-loglevel".to_string(),
            "error".to_string(),
        ];

        args.extend(Self::media_input_args(plan));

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

        let mut finished_graph = active_filter_graph;
        finished_graph.push(';');
        finished_graph.push_str(&finishing_video_chain(finish.encoding));
        if let Some(audio_chain) = &finish.audio_chain {
            finished_graph.push(';');
            finished_graph.push_str(audio_chain);
        }
        args.push("-filter_complex".to_string());
        args.push(finished_graph);

        args.push("-map".to_string());
        args.push(FINISHED_VIDEO.to_string());

        if plan.has_audio_output {
            args.push("-map".to_string());
            args.push(if finish.audio_chain.is_some() {
                FINISHED_AUDIO.to_string()
            } else {
                COMPOSED_AUDIO.to_string()
            });
        }
        if let Some(idx) = srt_input_idx {
            args.push("-map".to_string());
            args.push(format!("{idx}:s"));
        }

        args.extend(video_encoding_args(finish.encoding));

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
        args.push(finish.output_path.to_string());
        args
    }
}

impl VideoExporterPort for FfmpegVideoExporter {
    /// 計画と決めた設定で書き出す。手順は [`FfmpegVideoExporter`] の説明のとおり。
    fn export_video_encoded(
        &self,
        plan: &TimelineRenderPlan,
        encoding: &ResolvedVideoEncoding,
    ) -> Result<VideoExportOutcome, TimelineError> {
        let media_paths = plan.referenced_media_paths();
        let missing_paths: Vec<&str> = media_paths
            .iter()
            .copied()
            .filter(|path| !Path::new(path).is_file())
            .collect();

        let all_virtual_or_empty =
            media_paths.is_empty() || missing_paths.len() == media_paths.len();
        if all_virtual_or_empty {
            let planned_args = Self::build_ffmpeg_args(plan, None, false, encoding);
            return Ok(VideoExportOutcome {
                output_path: plan.output_path.clone(),
                mix_preset: plan.mix_preset,
                duration_ms: plan.total_duration_ms,
                audible_track_ids: plan.audible_track_ids.clone(),
                ffmpeg_filter_summary: plan.summary.clone(),
                executed_ffmpeg: false,
                subtitles_burned_in: false,
                ffmpeg_args: planned_args,
                encoding: None,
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

        let output_path = resolve_output_destination(&plan.output_path)?;
        if let Some(parent) = output_path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|err| {
                    TimelineError::Export(format!("Failed to create output directory: {err}"))
                })?;
            }
        }
        // 一時ファイルと字幕の作業ファイルは、以降のどの失敗経路でも片付く。
        let partial = PartialOutput::reserve(&output_path)?;
        let mut scratch = SubtitleScratch::default();

        let loudness_step = prepare_loudness(
            &ffmpeg.path,
            &Self::media_input_args(plan),
            &plan.filter_complex,
            plan.has_audio_output,
            encoding,
        )?;

        if let Some(srt_body) = plan.render_srt() {
            let path = create_temp_srt_path(&plan.project_id);
            scratch.srt = Some(path.clone());
            fs::write(&path, srt_body).map_err(|err| {
                TimelineError::Export(format!("Failed to write temporary subtitle SRT: {err}"))
            })?;
        }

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
                scratch.overlay_dir = Some(overlay_dir.clone());
                let png_paths = render_subtitle_cues_to_pngs(
                    &plan.subtitle_cues,
                    plan.width,
                    plan.height,
                    &overlay_dir,
                )?;
                SubtitleBurnInPlan::OverlayPngs { paths: png_paths }
            }
        } else {
            SubtitleBurnInPlan::None
        };

        let subtitles_burned_in = !matches!(burn_in_plan, SubtitleBurnInPlan::None);
        let partial_str = partial.path().to_string_lossy().to_string();
        let finish = OutputFinish {
            encoding,
            audio_chain: loudness_step.audio_chain(),
            output_path: &partial_str,
        };
        let args = Self::build_ffmpeg_args_with_burn_in(
            plan,
            scratch.srt.as_deref(),
            &burn_in_plan,
            &finish,
        );
        let command_result = Command::new(&ffmpeg.path).args(&args).output();
        drop(scratch);

        check_ffmpeg_finished(command_result, &ffmpeg.path, partial.path())?;
        let loudness = loudness_step.into_applied(&ffmpeg.path, partial.path());
        partial.publish(&output_path)?;

        // 利用者へ返す引数は、一時ファイルではなく実際の出力先で終わる形にする（引数の最後が出力先）。
        let mut reported_args = args;
        if let Some(last) = reported_args.last_mut() {
            last.clone_from(&plan.output_path);
        }

        Ok(VideoExportOutcome {
            output_path: plan.output_path.clone(),
            mix_preset: plan.mix_preset,
            duration_ms: plan.total_duration_ms,
            audible_track_ids: plan.audible_track_ids.clone(),
            ffmpeg_filter_summary: plan.summary.clone(),
            executed_ffmpeg: true,
            subtitles_burned_in,
            ffmpeg_args: reported_args,
            encoding: Some(AppliedVideoEncoding::from_resolved(encoding, loudness)),
        })
    }
}

/// 書き出し先を、長い処理の前に確かめて決める。
/// - フォルダの指定（末尾の区切り・既存のフォルダ）は断る。
/// - シンボリックリンクはリンク先の実体へ書く（リンクそのものを通常のファイルに置き換えない）。
/// - 読み取り専用の既存ファイルは置き換えない。
fn resolve_output_destination(output_path: &str) -> Result<PathBuf, TimelineError> {
    let refuse = |reason: &str| {
        TimelineError::Export(format!("出力先（{output_path}）に書き出せません: {reason}"))
    };
    let path = Path::new(output_path);
    if output_path.ends_with('/') || output_path.ends_with(std::path::MAIN_SEPARATOR) {
        return Err(refuse("フォルダではなくファイル名を指定してください"));
    }
    let destination = match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => fs::canonicalize(path)
            .map_err(|err| refuse(&format!("リンク先をたどれません ({err})")))?,
        _ => path.to_path_buf(),
    };
    match fs::metadata(&destination) {
        Ok(meta) if meta.is_dir() => Err(refuse(
            "同じ名前のフォルダがあります。ファイル名を指定してください",
        )),
        Ok(meta) if meta.permissions().readonly() => {
            Err(refuse("既存のファイルが読み取り専用のため置き換えません"))
        }
        _ => Ok(destination),
    }
}

/// 字幕の焼き込みのために作る作業ファイル。成功・失敗にかかわらず、書き出しの後に消す。
#[derive(Default)]
struct SubtitleScratch {
    srt: Option<PathBuf>,
    overlay_dir: Option<PathBuf>,
}

impl Drop for SubtitleScratch {
    fn drop(&mut self) {
        if let Some(srt) = &self.srt {
            let _ = fs::remove_file(srt);
        }
        if let Some(dir) = &self.overlay_dir {
            let _ = fs::remove_dir_all(dir);
        }
    }
}

/// ffmpeg が成功し、空でないファイルを書いたかを確かめる。
fn check_ffmpeg_finished(
    command_result: std::io::Result<std::process::Output>,
    ffmpeg: &Path,
    written: &Path,
) -> Result<(), TimelineError> {
    let output = command_result.map_err(|err| {
        TimelineError::Export(format!(
            "動画書き出し用 ffmpeg ({}) の起動に失敗しました: {err}",
            ffmpeg.display()
        ))
    })?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(TimelineError::Export(format!(
            "書き出しの ffmpeg が失敗しました（{}）: {}",
            output.status,
            if stderr.is_empty() {
                "unknown ffmpeg error"
            } else {
                &stderr
            }
        )));
    }
    let metadata = fs::metadata(written)
        .map_err(|err| TimelineError::Export(format!("Exported MP4 was not created: {err}")))?;
    if metadata.len() == 0 {
        return Err(TimelineError::Export(
            "ffmpeg produced an empty output file".to_string(),
        ));
    }
    Ok(())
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
