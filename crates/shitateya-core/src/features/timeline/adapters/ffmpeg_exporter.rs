mod frame_stream;
use crate::features::timeline::domain::TimelineSequence;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Instant;

use super::audio_decoder::FfmpegAudioClipDecoder;
#[cfg(unix)]
use super::depth_camera_renderer::DepthCameraFifoSession;
use super::export_finishing::{
    finishing_video_chain, prepare_loudness_from_pcm, prepare_loudness_without_audio,
    video_encoding_args, PartialOutput, COMPOSED_AUDIO, FINISHED_AUDIO, FINISHED_VIDEO,
};
#[cfg(unix)]
use super::particle_renderer::ParticleFifoSession;
#[cfg(unix)]
use super::smooth_zoom_renderer::SmoothZoomExportSession;
#[cfg(not(unix))]
use super::subtitle_renderer::render_subtitle_cues_to_pngs;
use super::subtitle_renderer::SubtitleOverlayMedia;
#[cfg(unix)]
use super::subtitle_renderer::{
    animated_subtitle_frame_count, animated_subtitle_timeline_ms, KaraokeSubtitleFifoSession,
};
#[cfg(unix)]
use super::trim_path_renderer::TrimPathFifoSession;
use crate::features::timeline::application::ports::{
    TimelineModel3dRendererPort, VideoExporterPort,
};
use crate::features::timeline::domain::{
    format_missing_media_error, format_unreadable_media_error, ms_to_frames,
    particles_active_frame_span_rational, subtitle_overlay_duration_sec,
    trim_paths_active_frame_span_rational, AppliedVideoEncoding, AudioMixPlan, FfmpegInputSpec,
    ParticleLayerDepth, ReferencedMediaAsset, ResolvedVideoEncoding, TimelineError,
    TimelineRenderPlan, VideoExportOutcome, VideoExportProgress, AUDIO_CHANNELS, AUDIO_SAMPLE_RATE,
};
use crate::media_binaries::{is_media_binary_available, resolve_media_binary, MediaBinary};

static TEMP_OVERLAY_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Default)]
struct OverlayFifoPaths<'a> {
    trim_path: Option<&'a Path>,
    particle_behind: Option<&'a Path>,
    particle_front: Option<&'a Path>,
    depth_camera: Option<&'a Path>,
}
static TEMP_AUDIO_COUNTER: AtomicU64 = AtomicU64::new(1);
const MAX_EXCLUSIVE_SCRATCH_ATTEMPTS: usize = 1024;

/// 合成の出口の後ろの仕上げと、書き出す先（成功するまでは一時ファイル）。
struct OutputFinish<'a> {
    encoding: &'a ResolvedVideoEncoding,
    /// 音の大きさをそろえる段（指定がなければ `None` で、ミックスどおり）。
    audio_chain: Option<&'a str>,
    /// プレビューキャッシュ向けのキーフレーム間隔（通常書き出しは `None`）。
    gop_frames: Option<u32>,
    output_path: &'a str,
}

/// Concrete FFmpeg video exporter that turns a pure `TimelineRenderPlan`
/// into an `ffmpeg` invocation. When all referenced source assets exist on
/// disk and `ffmpeg` is available, renders a real H.264/AAC MP4 with
/// subtitles burned in from the same pictures the preview frame draws.
///
/// No separate text subtitle track is muxed: MP4 cannot mark it "off by
/// default" (FFmpeg always enables the first subtitle track), so players
/// would show every subtitle twice. Text subtitles are exported as SRT.
/// If any active referenced media asset is missing or unreadable, export fails
/// immediately with a Japanese error naming the missing asset(s) and creates no
/// output file.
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

    /// Exports using a shared `FfmpegAudioClipDecoder` cache (used by `ShitateyaApp`
    /// so preview chunks and exports share decoded clip PCM).
    pub fn export_video_encoded_with_decoder(
        &self,
        plan: &TimelineRenderPlan,
        encoding: &ResolvedVideoEncoding,
        audio_decoder: &FfmpegAudioClipDecoder,
    ) -> Result<VideoExportOutcome, TimelineError> {
        let mut noop = |_progress: VideoExportProgress| {};
        self.export_video_encoded_with_decoder_and_model3d_and_progress(
            plan,
            encoding,
            audio_decoder,
            None,
            &mut noop,
        )
    }

    pub fn export_video_encoded_with_decoder_and_model3d(
        &self,
        plan: &TimelineRenderPlan,
        encoding: &ResolvedVideoEncoding,
        audio_decoder: &FfmpegAudioClipDecoder,
        model3d_renderer: Option<Arc<dyn TimelineModel3dRendererPort>>,
    ) -> Result<VideoExportOutcome, TimelineError> {
        let mut noop = |_progress: VideoExportProgress| {};
        self.export_video_encoded_with_decoder_and_model3d_and_progress(
            plan,
            encoding,
            audio_decoder,
            model3d_renderer,
            &mut noop,
        )
    }

    /// Exports using a shared `FfmpegAudioClipDecoder` cache while emitting real, strictly
    /// monotonic `0..=100` progress updates parsed from FFmpeg's `-progress pipe:1` output.
    pub fn export_video_encoded_with_decoder_and_progress(
        &self,
        plan: &TimelineRenderPlan,
        encoding: &ResolvedVideoEncoding,
        audio_decoder: &FfmpegAudioClipDecoder,
        on_progress: &mut (dyn FnMut(VideoExportProgress) + Send),
    ) -> Result<VideoExportOutcome, TimelineError> {
        self.export_video_encoded_with_decoder_and_model3d_and_progress(
            plan,
            encoding,
            audio_decoder,
            None,
            on_progress,
        )
    }

    pub fn export_video_encoded_with_decoder_and_model3d_and_progress(
        &self,
        plan: &TimelineRenderPlan,
        encoding: &ResolvedVideoEncoding,
        audio_decoder: &FfmpegAudioClipDecoder,
        model3d_renderer: Option<Arc<dyn TimelineModel3dRendererPort>>,
        on_progress: &mut (dyn FnMut(VideoExportProgress) + Send),
    ) -> Result<VideoExportOutcome, TimelineError> {
        self.export_project(
            None,
            plan,
            encoding,
            audio_decoder,
            model3d_renderer,
            on_progress,
        )
    }

    pub(super) fn export_project(
        &self,
        sequence: Option<&TimelineSequence>,
        plan: &TimelineRenderPlan,
        encoding: &ResolvedVideoEncoding,
        audio_decoder: &FfmpegAudioClipDecoder,
        model3d_renderer: Option<Arc<dyn TimelineModel3dRendererPort>>,
        on_progress: &mut (dyn FnMut(VideoExportProgress) + Send),
    ) -> Result<VideoExportOutcome, TimelineError> {
        let stream = sequence.filter(|seq| frame_stream::needed(seq, plan));
        let export_duration_ms = plan.export_duration_ms();
        let mut progress = ProgressEmitter::new(on_progress, export_duration_ms);
        progress.emit(0, "書き出し準備中...", 0, None);

        let media_assets = plan.referenced_media_assets();
        let mut missing_assets: Vec<ReferencedMediaAsset<'_>> = Vec::new();
        let mut unreadable_assets: Vec<(&ReferencedMediaAsset<'_>, String)> = Vec::new();
        for asset in &media_assets {
            let path = Path::new(asset.source_path);
            if !path.is_file() {
                missing_assets.push(asset.clone());
            } else if let Err(err) = fs::File::open(path) {
                unreadable_assets.push((asset, err.to_string()));
            }
        }
        if !missing_assets.is_empty() {
            return Err(TimelineError::Export(format_missing_media_error(
                &missing_assets,
            )));
        }
        if !unreadable_assets.is_empty() {
            return Err(TimelineError::Export(format_unreadable_media_error(
                &unreadable_assets,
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
        // 一時ファイルと字幕・音声ミックスの作業ファイルは、以降のどの失敗経路でも片付く。
        let partial = PartialOutput::reserve(&output_path)?;
        let mut scratch = SubtitleScratch::default();

        let (subtitle_overlays, karaoke_session) =
            if stream.is_none() && plan.include_subtitles && !plan.subtitle_cues.is_empty() {
                progress.emit(5, "字幕オーバーレイを生成中...", 0, None);
                let overlay_dir = create_temp_overlay_dir(&plan.project_id)?;
                scratch.overlay_dir = Some(overlay_dir.clone());
                prepare_subtitle_overlays(plan, &overlay_dir)?
            } else {
                (Vec::new(), None)
            };

        let mut mixed_audio_scratch = MixedAudioScratch::default();
        let loudness_step = if plan.has_audio_output {
            progress.emit(10, "音声ミックスを準備中...", 0, None);
            let audio_plan = AudioMixPlan::from_render_plan(plan);
            if let Some(rendered_audio) = audio_decoder.render_export_mix(&audio_plan)? {
                let pcm_slice =
                    slice_pcm_for_range(&rendered_audio.samples, plan.active_range_ms());
                let pcm_path = write_mixed_pcm_temp(&plan.project_id, pcm_slice)?;
                mixed_audio_scratch.pcm_path = Some(pcm_path.clone());
                let has_trim_path_stream = cfg!(unix)
                    && trim_paths_active_frame_span_rational(&plan.trim_paths, plan.rational_fps())
                        .is_some();
                let has_particles_behind = cfg!(unix)
                    && !plan.composites_behind_particles_in_depth_stage()
                    && particles_active_frame_span_rational(
                        &plan.particle_layers,
                        ParticleLayerDepth::Behind,
                        plan.rational_fps(),
                    )
                    .is_some();
                let has_particles_front = cfg!(unix)
                    && particles_active_frame_span_rational(
                        &plan.particle_layers,
                        ParticleLayerDepth::Front,
                        plan.rational_fps(),
                    )
                    .is_some();
                let has_depth_camera_stream = cfg!(unix) && plan.has_active_depth_camera();
                let audio_input_idx = if stream.is_some() {
                    1
                } else {
                    plan.video_inputs().len()
                        + subtitle_overlays.len()
                        + usize::from(has_trim_path_stream)
                        + usize::from(has_particles_behind)
                        + usize::from(has_particles_front)
                        + usize::from(has_depth_camera_stream)
                };
                let audio_input_label = format!("[{audio_input_idx}:a]");
                prepare_loudness_from_pcm(&ffmpeg.path, &pcm_path, &audio_input_label, encoding)?
            } else {
                prepare_loudness_without_audio(encoding)
            }
        } else {
            prepare_loudness_without_audio(encoding)
        };

        progress.emit(15, "映像と音声をエンコード中...", 0, None);
        let subtitles_burned_in = plan.include_subtitles && !plan.subtitle_cues.is_empty();
        let partial_str = partial.path().to_string_lossy().to_string();
        let finish = OutputFinish {
            encoding,
            audio_chain: loudness_step.audio_chain(),
            gop_frames: None,
            output_path: &partial_str,
        };
        let (args, command_result) = if let Some(sequence) = stream {
            frame_stream::encode(
                &ffmpeg.path,
                sequence,
                plan,
                mixed_audio_scratch.pcm_path.as_deref(),
                &finish,
                model3d_renderer.as_deref(),
                &mut progress,
            )?
        } else {
            run_export_ffmpeg(
                &ffmpeg.path,
                plan,
                &subtitle_overlays,
                karaoke_session,
                mixed_audio_scratch.pcm_path.as_deref(),
                &finish,
                model3d_renderer,
                &mut progress,
            )?
        };
        drop(mixed_audio_scratch);
        drop(scratch);

        check_ffmpeg_finished(command_result, &ffmpeg.path, partial.path())?;
        progress.emit(98, "出力ファイルを検証中...", export_duration_ms, Some(0.0));
        let loudness = loudness_step.into_applied(&ffmpeg.path, partial.path());
        partial.publish(&output_path)?;
        let file_size_bytes = verify_published_output(&output_path)?;
        progress.emit(100, "書き出し完了", export_duration_ms, Some(0.0));

        // 利用者へ返す引数は、一時ファイルではなく実際の出力先で終わる形にする（引数の最後が出力先）。
        let mut reported_args = args;
        if let Some(last) = reported_args.last_mut() {
            last.clone_from(&plan.output_path);
        }

        Ok(VideoExportOutcome {
            output_path: plan.output_path.clone(),
            mix_preset: plan.mix_preset,
            duration_ms: export_duration_ms,
            audible_track_ids: plan.audible_track_ids.clone(),
            ffmpeg_filter_summary: plan.summary.clone(),
            executed_ffmpeg: true,
            subtitles_burned_in,
            ffmpeg_args: reported_args,
            encoding: Some(AppliedVideoEncoding::from_resolved(encoding, loudness)),
            file_size_bytes,
        })
    }

    /// Renders a single video-only preview cache segment MP4 using the exact same
    /// authoritative `TimelineRenderPlan` pipeline (including 3D model clips, smooth zoom,
    /// adjustment clips, transitions, and burned-in subtitles) with ultrafast seek-friendly
    /// H.264 settings (`-preset ultrafast -crf 24 -g 15 -pix_fmt yuv420p -movflags +faststart`).
    pub fn export_preview_segment_with_model3d(
        &self,
        plan: &TimelineRenderPlan,
        output_path: &Path,
        model3d_renderer: Option<Arc<dyn TimelineModel3dRendererPort>>,
    ) -> Result<(), TimelineError> {
        let media_assets = plan.referenced_media_assets();
        let mut missing_assets: Vec<ReferencedMediaAsset<'_>> = Vec::new();
        let mut unreadable_assets: Vec<(&ReferencedMediaAsset<'_>, String)> = Vec::new();
        for asset in &media_assets {
            let path = Path::new(asset.source_path);
            if !path.is_file() {
                missing_assets.push(asset.clone());
            } else if let Err(err) = fs::File::open(path) {
                unreadable_assets.push((asset, err.to_string()));
            }
        }
        if !missing_assets.is_empty() {
            return Err(TimelineError::Export(format_missing_media_error(
                &missing_assets,
            )));
        }
        if !unreadable_assets.is_empty() {
            return Err(TimelineError::Export(format_unreadable_media_error(
                &unreadable_assets,
            )));
        }

        let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg)
            .map_err(|err| TimelineError::Export(err.to_string()))?;

        if let Some(parent) = output_path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|err| {
                    TimelineError::Export(format!(
                        "Failed to create preview cache directory: {err}"
                    ))
                })?;
            }
        }

        let partial = PartialOutput::reserve(output_path)?;
        let mut scratch = SubtitleScratch::default();
        let (subtitle_overlays, karaoke_session) =
            if plan.include_subtitles && !plan.subtitle_cues.is_empty() {
                let overlay_dir = create_temp_overlay_dir(&plan.project_id)?;
                scratch.overlay_dir = Some(overlay_dir.clone());
                prepare_subtitle_overlays(plan, &overlay_dir)?
            } else {
                (Vec::new(), None)
            };

        let preview_settings = crate::features::timeline::domain::VideoEncodingSettings {
            quality: crate::features::timeline::domain::ExportQuality::Draft,
            crf: Some(24),
            encoder_preset: Some(crate::features::timeline::domain::EncoderSpeed::Ultrafast),
            ..Default::default()
        };
        let encoding = preview_settings.resolve(plan.fps.max(1), None);
        let partial_str = partial.path().to_string_lossy().to_string();
        let finish = OutputFinish {
            encoding: &encoding,
            audio_chain: None,
            gop_frames: Some(15),
            output_path: &partial_str,
        };
        let mut noop = |_progress: VideoExportProgress| {};
        let mut progress = ProgressEmitter::new(&mut noop, plan.export_duration_ms());
        let (_args, command_result) = run_export_ffmpeg(
            &ffmpeg.path,
            plan,
            &subtitle_overlays,
            karaoke_session,
            None,
            &finish,
            model3d_renderer,
            &mut progress,
        )?;
        drop(scratch);

        check_ffmpeg_finished(command_result, &ffmpeg.path, partial.path())?;
        partial.publish(output_path)?;
        let _ = verify_published_output(output_path)?;
        Ok(())
    }

    /// FFmpeg arguments for `plan` (dry-run / declarative plan inspection).
    /// `subtitle_pngs` are the burned-in subtitle pictures, one per `plan.subtitle_cues`.
    pub fn build_ffmpeg_args(
        plan: &TimelineRenderPlan,
        subtitle_pngs: &[PathBuf],
        encoding: &ResolvedVideoEncoding,
    ) -> Vec<String> {
        let finish = OutputFinish {
            encoding,
            audio_chain: None,
            gop_frames: None,
            output_path: &plan.output_path,
        };
        Self::build_ffmpeg_args_with_finish(plan, subtitle_pngs, &finish)
    }

    /// Inspect animated subtitle FIFO total frame count using the exact export timing helper.
    #[cfg(unix)]
    pub fn inspect_animated_subtitle_frame_count(
        dur_ms: u32,
        rate: crate::features::timeline::domain::RationalFps,
    ) -> u32 {
        animated_subtitle_frame_count(dur_ms, rate)
    }

    /// Inspect animated subtitle FIFO timestamp (ms) using the exact export timing helper.
    #[cfg(unix)]
    pub fn inspect_animated_subtitle_timeline_ms(
        start_ms: u32,
        frame_idx: u32,
        rate: crate::features::timeline::domain::RationalFps,
    ) -> u32 {
        animated_subtitle_timeline_ms(start_ms, frame_idx, rate)
    }

    fn format_media_inputs_with_overrides(
        inputs: &[FfmpegInputSpec],
        width: u32,
        height: u32,
        fps_rate: &str,
        smooth_zoom_fifos: &[(usize, PathBuf)],
    ) -> Vec<String> {
        let mut args = Vec::new();
        for (input_idx, input) in inputs.iter().enumerate() {
            if let Some((_, fifo_path)) = smooth_zoom_fifos
                .iter()
                .find(|(layer_idx, _)| *layer_idx == input_idx)
            {
                args.extend([
                    "-f".to_string(),
                    "rawvideo".to_string(),
                    "-pixel_format".to_string(),
                    "rgba".to_string(),
                    "-video_size".to_string(),
                    format!("{width}x{height}"),
                    "-framerate".to_string(),
                    fps_rate.to_string(),
                    "-i".to_string(),
                    fifo_path.to_string_lossy().to_string(),
                ]);
                continue;
            }
            let dur_sec = f64::from(input.duration_ms) / 1_000.0;
            if input.is_still_image {
                args.push("-loop".to_string());
                args.push("1".to_string());
                args.push("-framerate".to_string());
                args.push(fps_rate.to_string());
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

    fn media_input_args_with_overrides(
        plan: &TimelineRenderPlan,
        smooth_zoom_fifos: &[(usize, PathBuf)],
    ) -> Vec<String> {
        let fps_rate = plan.rational_fps().ffmpeg_rate_string();
        Self::format_media_inputs_with_overrides(
            &plan.inputs,
            plan.width,
            plan.height,
            &fps_rate,
            smooth_zoom_fifos,
        )
    }

    /// 実書き出し用の FFmpeg 引数を組む（スムーズズーム FIFO 差し替えにも対応）。
    /// 映像・字幕は FFmpeg で合成し、音は Rust 統一エンジンで混ぜた 48kHz ステレオ
    /// `f32le` PCM（`mixed_audio_pcm`）を 1 本の入力としてそのまま受け取る。
    fn build_unified_export_args_with_overrides(
        plan: &TimelineRenderPlan,
        subtitle_overlays: &[SubtitleOverlayMedia],
        smooth_zoom_fifos: &[(usize, usize, PathBuf)],
        overlay_fifos: OverlayFifoPaths<'_>,
        mixed_audio_pcm: Option<&Path>,
        finish: &OutputFinish<'_>,
    ) -> Vec<String> {
        let mut args = vec![
            "-y".to_string(),
            "-hide_banner".to_string(),
            "-loglevel".to_string(),
            "error".to_string(),
        ];

        let fps_rate = plan.rational_fps().ffmpeg_rate_string();
        let video_inputs = plan.video_inputs();
        let input_fifos: Vec<(usize, PathBuf)> = smooth_zoom_fifos
            .iter()
            .map(|&(_, input_idx, ref path)| (input_idx, path.clone()))
            .collect();
        args.extend(Self::format_media_inputs_with_overrides(
            video_inputs,
            plan.width,
            plan.height,
            &fps_rate,
            &input_fifos,
        ));

        let mut overlay_input_indices = Vec::new();
        for (input_idx, (cue, media)) in
            (video_inputs.len()..).zip(plan.subtitle_cues.iter().zip(subtitle_overlays))
        {
            match media {
                SubtitleOverlayMedia::StaticPng(png_path) => {
                    args.push("-loop".to_string());
                    args.push("1".to_string());
                    args.push("-framerate".to_string());
                    args.push(fps_rate.clone());
                    args.push("-t".to_string());
                    args.push(format!("{:.3}", subtitle_overlay_duration_sec(cue)));
                    args.push("-i".to_string());
                    args.push(png_path.to_string_lossy().to_string());
                }
                SubtitleOverlayMedia::AnimatedRawFifo(fifo_path) => {
                    args.extend([
                        "-f".to_string(),
                        "rawvideo".to_string(),
                        "-pixel_format".to_string(),
                        "rgba".to_string(),
                        "-video_size".to_string(),
                        format!("{}x{}", plan.width, plan.height),
                        "-framerate".to_string(),
                        fps_rate.clone(),
                        "-i".to_string(),
                        fifo_path.to_string_lossy().to_string(),
                    ]);
                }
            }
            overlay_input_indices.push(input_idx);
        }

        let trim_path_input_idx = if let Some(fifo_path) = overlay_fifos.trim_path {
            let idx = video_inputs.len() + overlay_input_indices.len();
            args.extend([
                "-f".to_string(),
                "rawvideo".to_string(),
                "-pixel_format".to_string(),
                "rgba".to_string(),
                "-video_size".to_string(),
                format!("{}x{}", plan.width, plan.height),
                "-framerate".to_string(),
                fps_rate.clone(),
                "-i".to_string(),
                fifo_path.to_string_lossy().to_string(),
            ]);
            Some(idx)
        } else {
            None
        };

        let mut next_extra_idx = video_inputs.len()
            + overlay_input_indices.len()
            + usize::from(trim_path_input_idx.is_some());
        let particle_behind_input_idx = if let Some(fifo_path) = overlay_fifos.particle_behind {
            let idx = next_extra_idx;
            next_extra_idx += 1;
            args.extend([
                "-f".to_string(),
                "rawvideo".to_string(),
                "-pixel_format".to_string(),
                "rgba".to_string(),
                "-video_size".to_string(),
                format!("{}x{}", plan.width, plan.height),
                "-framerate".to_string(),
                fps_rate.clone(),
                "-i".to_string(),
                fifo_path.to_string_lossy().to_string(),
            ]);
            Some(idx)
        } else {
            None
        };
        let particle_front_input_idx = if let Some(fifo_path) = overlay_fifos.particle_front {
            let idx = next_extra_idx;
            next_extra_idx += 1;
            args.extend([
                "-f".to_string(),
                "rawvideo".to_string(),
                "-pixel_format".to_string(),
                "rgba".to_string(),
                "-video_size".to_string(),
                format!("{}x{}", plan.width, plan.height),
                "-framerate".to_string(),
                fps_rate.clone(),
                "-i".to_string(),
                fifo_path.to_string_lossy().to_string(),
            ]);
            Some(idx)
        } else {
            None
        };
        let depth_camera_input_idx = if let Some(fifo_path) = overlay_fifos.depth_camera {
            let idx = next_extra_idx;
            next_extra_idx += 1;
            args.extend([
                "-f".to_string(),
                "rawvideo".to_string(),
                "-pixel_format".to_string(),
                "rgba".to_string(),
                "-video_size".to_string(),
                format!("{}x{}", plan.width, plan.height),
                "-framerate".to_string(),
                fps_rate.clone(),
                "-i".to_string(),
                fifo_path.to_string_lossy().to_string(),
            ]);
            Some(idx)
        } else {
            None
        };

        let smooth_zoom_indices: Vec<usize> = smooth_zoom_fifos
            .iter()
            .map(|(layer_idx, _, _)| *layer_idx)
            .collect();
        let finished_graph = plan.build_video_filter_complex_with_overlays(
            &smooth_zoom_indices,
            &overlay_input_indices,
            trim_path_input_idx,
            particle_behind_input_idx,
            particle_front_input_idx,
            depth_camera_input_idx,
        );
        Self::finish_inputs(
            args,
            finished_graph,
            next_extra_idx,
            mixed_audio_pcm,
            finish,
        )
    }

    fn finish_inputs(
        mut args: Vec<String>,
        mut finished_graph: String,
        next_extra_idx: usize,
        mixed_audio_pcm: Option<&Path>,
        finish: &OutputFinish<'_>,
    ) -> Vec<String> {
        let audio_input_idx = if let Some(pcm_path) = mixed_audio_pcm {
            let idx = next_extra_idx;
            args.extend([
                "-f".to_string(),
                "f32le".to_string(),
                "-ar".to_string(),
                AUDIO_SAMPLE_RATE.to_string(),
                "-ac".to_string(),
                "2".to_string(),
                "-i".to_string(),
                pcm_path.to_string_lossy().to_string(),
            ]);
            Some(idx)
        } else {
            None
        };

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

        if let Some(audio_idx) = audio_input_idx {
            args.push("-map".to_string());
            if finish.audio_chain.is_some() {
                args.push(FINISHED_AUDIO.to_string());
            } else {
                args.push(format!("{audio_idx}:a"));
            }
        }

        args.extend(video_encoding_args(finish.encoding));
        if let Some(gop) = finish.gop_frames {
            args.extend([
                "-g".to_string(),
                gop.to_string(),
                "-keyint_min".to_string(),
                gop.to_string(),
                "-sc_threshold".to_string(),
                "0".to_string(),
            ]);
        }

        if audio_input_idx.is_some() {
            args.push("-c:a".to_string());
            args.push("aac".to_string());
            args.push("-b:a".to_string());
            args.push("192k".to_string());
        }

        args.push("-movflags".to_string());
        args.push("+faststart".to_string());
        args.push(finish.output_path.to_string());
        args
    }

    /// テスト・診断用: 実書き出し引数構築関数をそのまま呼び、背面・前面パーティクル FIFO 入力の
    /// `-framerate` 文字列を返す。
    pub fn inspect_particle_fifo_framerates(
        plan: &TimelineRenderPlan,
        behind_fifo: &Path,
        front_fifo: &Path,
    ) -> (Option<String>, Option<String>) {
        let encoding = ResolvedVideoEncoding::defaults_for(plan.fps);
        let finish = OutputFinish {
            output_path: "out.mp4",
            encoding: &encoding,
            audio_chain: None,
            gop_frames: None,
        };
        let args = Self::build_unified_export_args_with_overrides(
            plan,
            &[],
            &[],
            OverlayFifoPaths {
                trim_path: None,
                particle_behind: Some(behind_fifo),
                particle_front: Some(front_fifo),
                depth_camera: None,
            },
            None,
            &finish,
        );
        let find_rate = |needle: &Path| -> Option<String> {
            let needle_str = needle.to_string_lossy();
            let pos = args.iter().position(|a| a == needle_str.as_ref())?;
            if pos >= 3 && args[pos - 3] == "-framerate" {
                Some(args[pos - 2].clone())
            } else {
                None
            }
        };
        (find_rate(behind_fifo), find_rate(front_fifo))
    }

    fn build_ffmpeg_args_with_finish(
        plan: &TimelineRenderPlan,
        subtitle_pngs: &[PathBuf],
        finish: &OutputFinish<'_>,
    ) -> Vec<String> {
        Self::build_ffmpeg_args_with_finish_and_smooth_zoom(plan, subtitle_pngs, finish, &[])
    }

    fn build_ffmpeg_args_with_finish_and_smooth_zoom(
        plan: &TimelineRenderPlan,
        subtitle_pngs: &[PathBuf],
        finish: &OutputFinish<'_>,
        smooth_zoom_fifos: &[(usize, PathBuf)],
    ) -> Vec<String> {
        let mut args = vec![
            "-y".to_string(),
            "-hide_banner".to_string(),
            "-loglevel".to_string(),
            "error".to_string(),
        ];

        args.extend(Self::media_input_args_with_overrides(
            plan,
            smooth_zoom_fifos,
        ));

        let fps_rate = plan.rational_fps().ffmpeg_rate_string();
        let mut overlay_input_indices = Vec::new();
        for (input_idx, (cue, png_path)) in
            (plan.inputs.len()..).zip(plan.subtitle_cues.iter().zip(subtitle_pngs))
        {
            args.push("-loop".to_string());
            args.push("1".to_string());
            args.push("-framerate".to_string());
            args.push(fps_rate.clone());
            args.push("-t".to_string());
            args.push(format!("{:.3}", subtitle_overlay_duration_sec(cue)));
            args.push("-i".to_string());
            args.push(png_path.to_string_lossy().to_string());
            overlay_input_indices.push(input_idx);
        }

        let smooth_zoom_indices: Vec<usize> =
            smooth_zoom_fifos.iter().map(|(idx, _)| *idx).collect();
        let active_filter_graph =
            plan.build_filter_complex_with_overrides(&smooth_zoom_indices, &overlay_input_indices);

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

        args.extend(video_encoding_args(finish.encoding));
        if let Some(gop) = finish.gop_frames {
            args.extend([
                "-g".to_string(),
                gop.to_string(),
                "-keyint_min".to_string(),
                gop.to_string(),
                "-sc_threshold".to_string(),
                "0".to_string(),
            ]);
        }

        if plan.has_audio_output {
            args.push("-c:a".to_string());
            args.push("aac".to_string());
            args.push("-b:a".to_string());
            args.push("192k".to_string());
        }

        args.push("-movflags".to_string());
        args.push("+faststart".to_string());
        args.push(finish.output_path.to_string());
        args
    }
}

impl VideoExporterPort for FfmpegVideoExporter {
    fn export_sequence_with_progress(
        &self,
        sequence: &TimelineSequence,
        plan: &TimelineRenderPlan,
        encoding: &ResolvedVideoEncoding,
        on_progress: &mut (dyn FnMut(VideoExportProgress) + Send),
    ) -> Result<VideoExportOutcome, TimelineError> {
        FfmpegVideoExporter.export_project(
            Some(sequence),
            plan,
            encoding,
            &FfmpegAudioClipDecoder::new(),
            None,
            on_progress,
        )
    }

    /// 計画と決めた設定で書き出す。手順は [`FfmpegVideoExporter`] の説明のとおり。
    fn export_video_encoded(
        &self,
        plan: &TimelineRenderPlan,
        encoding: &ResolvedVideoEncoding,
    ) -> Result<VideoExportOutcome, TimelineError> {
        let decoder = FfmpegAudioClipDecoder::new();
        self.export_video_encoded_with_decoder(plan, encoding, &decoder)
    }

    fn export_video_encoded_with_progress(
        &self,
        plan: &TimelineRenderPlan,
        encoding: &ResolvedVideoEncoding,
        on_progress: &mut (dyn FnMut(VideoExportProgress) + Send),
    ) -> Result<VideoExportOutcome, TimelineError> {
        let decoder = FfmpegAudioClipDecoder::new();
        self.export_video_encoded_with_decoder_and_progress(plan, encoding, &decoder, on_progress)
    }
}

struct ProgressEmitter<'a> {
    callback: &'a mut (dyn FnMut(VideoExportProgress) + Send),
    total_duration_ms: u32,
    max_percent: u8,
    started_at: Instant,
}

impl<'a> ProgressEmitter<'a> {
    fn new(
        callback: &'a mut (dyn FnMut(VideoExportProgress) + Send),
        total_duration_ms: u32,
    ) -> Self {
        Self {
            callback,
            total_duration_ms,
            max_percent: 0,
            started_at: Instant::now(),
        }
    }

    fn emit(&mut self, percent: u8, stage: &str, out_time_ms: u32, eta_seconds: Option<f64>) {
        let clamped = percent.min(100).max(self.max_percent);
        self.max_percent = clamped;
        (self.callback)(VideoExportProgress {
            percent: clamped,
            stage: stage.to_string(),
            eta_seconds,
            out_time_ms: out_time_ms.min(self.total_duration_ms),
            total_duration_ms: self.total_duration_ms,
        });
    }

    fn emit_ffmpeg_out_time_us(&mut self, out_time_us: i64) {
        if out_time_us < 0 {
            return;
        }
        let total_ms = self.total_duration_ms.max(1);
        let out_ms = ((out_time_us as u64) / 1_000).min(u64::from(total_ms)) as u32;
        let ratio = (f64::from(out_ms) / f64::from(total_ms)).clamp(0.0, 1.0);
        let percent = 15_u8.saturating_add((ratio * 80.0).round() as u8).min(95);
        let eta = if ratio > 0.02 {
            let elapsed = self.started_at.elapsed().as_secs_f64();
            Some((elapsed * (1.0 - ratio) / ratio).max(0.0))
        } else {
            None
        };
        self.emit(percent, "映像と音声をエンコード中...", out_ms, eta);
    }
}

fn slice_pcm_for_range(samples: &[f32], active_range_ms: Option<(u32, u32)>) -> &[f32] {
    let Some((start_ms, end_ms)) = active_range_ms else {
        return samples;
    };
    let start_idx = (ms_to_frames(start_ms) as usize)
        .saturating_mul(AUDIO_CHANNELS)
        .min(samples.len());
    let end_idx = (ms_to_frames(end_ms) as usize)
        .saturating_mul(AUDIO_CHANNELS)
        .min(samples.len());
    if end_idx <= start_idx {
        &[]
    } else {
        &samples[start_idx..end_idx]
    }
}

fn with_ffmpeg_progress_args(base_args: &[String]) -> Vec<String> {
    let mut spawn_args = Vec::with_capacity(base_args.len() + 3);
    spawn_args.push("-nostats".to_string());
    spawn_args.push("-progress".to_string());
    spawn_args.push("pipe:1".to_string());
    spawn_args.extend(base_args.iter().cloned());
    spawn_args
}

fn parse_ffmpeg_out_time_us(line: &str) -> Option<i64> {
    if let Some(val) = line.strip_prefix("out_time_us=") {
        return val.trim().parse::<i64>().ok();
    }
    if let Some(val) = line.strip_prefix("out_time_ms=") {
        // FFmpeg reports `out_time_ms` in microseconds despite the legacy name.
        return val.trim().parse::<i64>().ok();
    }
    if let Some(val) = line.strip_prefix("out_time=") {
        let mut parts = val.trim().split(':');
        let hours: f64 = parts.next()?.parse().ok()?;
        let mins: f64 = parts.next()?.parse().ok()?;
        let secs: f64 = parts.next()?.parse().ok()?;
        if hours.is_finite() && mins.is_finite() && secs.is_finite() {
            return Some(((hours * 3600.0 + mins * 60.0 + secs) * 1_000_000.0).round() as i64);
        }
    }
    None
}

fn wait_ffmpeg_with_progress(
    mut child: std::process::Child,
    progress: &mut ProgressEmitter<'_>,
) -> std::io::Result<Output> {
    let stderr_handle = child.stderr.take().map(|mut stderr| {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = stderr.read_to_end(&mut buf);
            buf
        })
    });

    if let Some(stdout) = child.stdout.take() {
        let reader = BufReader::new(stdout);
        let mut latest_out_time_us: Option<i64> = None;
        for line in reader.lines().map_while(Result::ok) {
            let trimmed = line.trim();
            if let Some(us) = parse_ffmpeg_out_time_us(trimmed) {
                latest_out_time_us = Some(us);
            } else if trimmed == "progress=continue" {
                if let Some(us) = latest_out_time_us {
                    progress.emit_ffmpeg_out_time_us(us);
                }
            } else if trimmed == "progress=end" {
                progress.emit(
                    96,
                    "出力ファイルを最終確認中...",
                    progress.total_duration_ms,
                    Some(0.0),
                );
            }
        }
    }

    let status = child.wait()?;
    let stderr = stderr_handle
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();
    Ok(Output {
        status,
        stdout: Vec::new(),
        stderr,
    })
}

#[cfg(unix)]
type KaraokeSessionOpt = Option<KaraokeSubtitleFifoSession>;

#[cfg(not(unix))]
type KaraokeSessionOpt = Option<()>;

fn prepare_subtitle_overlays(
    plan: &TimelineRenderPlan,
    out_dir: &Path,
) -> Result<(Vec<SubtitleOverlayMedia>, KaraokeSessionOpt), TimelineError> {
    #[cfg(unix)]
    {
        KaraokeSubtitleFifoSession::prepare(
            &plan.subtitle_cues,
            plan.width,
            plan.height,
            plan.rational_fps(),
            out_dir,
        )
    }
    #[cfg(not(unix))]
    {
        let pngs =
            render_subtitle_cues_to_pngs(&plan.subtitle_cues, plan.width, plan.height, out_dir)?;
        Ok((
            pngs.into_iter()
                .map(SubtitleOverlayMedia::StaticPng)
                .collect(),
            None,
        ))
    }
}

#[allow(clippy::too_many_arguments)]
fn run_export_ffmpeg(
    ffmpeg_path: &Path,
    plan: &TimelineRenderPlan,
    subtitle_overlays: &[SubtitleOverlayMedia],
    #[allow(unused_mut)] mut karaoke_session: KaraokeSessionOpt,
    mixed_audio_pcm: Option<&Path>,
    finish: &OutputFinish<'_>,
    model3d_renderer: Option<Arc<dyn TimelineModel3dRendererPort>>,
    progress: &mut ProgressEmitter<'_>,
) -> Result<(Vec<String>, std::io::Result<Output>), TimelineError> {
    #[cfg(unix)]
    {
        let raw_stream_layers = plan.raw_rgba_stream_layer_indices();
        let mut video_session = if !raw_stream_layers.is_empty() {
            Some(SmoothZoomExportSession::prepare(
                ffmpeg_path,
                plan,
                &raw_stream_layers,
                model3d_renderer.clone(),
            )?)
        } else {
            None
        };
        let mut trim_path_session = if !plan.trim_paths.is_empty() {
            TrimPathFifoSession::prepare(
                &plan.trim_paths,
                plan.width,
                plan.height,
                plan.rational_fps(),
                plan.trim_path_scale,
            )?
        } else {
            None
        };
        let mut particle_behind_session = if !plan.particle_layers.is_empty()
            && !plan.composites_behind_particles_in_depth_stage()
        {
            ParticleFifoSession::prepare(
                &plan.particle_layers,
                ParticleLayerDepth::Behind,
                plan.width,
                plan.height,
                plan.rational_fps(),
                plan.trim_path_scale,
            )?
        } else {
            None
        };
        let mut particle_front_session = if !plan.particle_layers.is_empty() {
            ParticleFifoSession::prepare(
                &plan.particle_layers,
                ParticleLayerDepth::Front,
                plan.width,
                plan.height,
                plan.rational_fps(),
                plan.trim_path_scale,
            )?
        } else {
            None
        };
        let mut depth_camera_session =
            DepthCameraFifoSession::prepare(plan, model3d_renderer.clone())?;
        if video_session.is_some()
            || karaoke_session.is_some()
            || trim_path_session.is_some()
            || particle_behind_session.is_some()
            || particle_front_session.is_some()
            || depth_camera_session.is_some()
        {
            let fifos: Vec<(usize, usize, PathBuf)> = video_session
                .as_ref()
                .map(|session| {
                    raw_stream_layers
                        .iter()
                        .filter_map(|&layer_idx| {
                            let input_idx = plan.video_input_index_for_layer(layer_idx)?;
                            session
                                .fifo_path_for_layer(layer_idx)
                                .map(|path| (layer_idx, input_idx, path.to_path_buf()))
                        })
                        .collect()
                })
                .unwrap_or_default();
            let trim_fifo_path = trim_path_session
                .as_ref()
                .map(|session| session.fifo_path());
            let particle_behind_fifo_path = particle_behind_session
                .as_ref()
                .map(|session| session.fifo_path());
            let particle_front_fifo_path = particle_front_session
                .as_ref()
                .map(|session| session.fifo_path());
            let depth_fifo_path = depth_camera_session
                .as_ref()
                .map(|session| session.fifo_path());
            let args = FfmpegVideoExporter::build_unified_export_args_with_overrides(
                plan,
                subtitle_overlays,
                &fifos,
                OverlayFifoPaths {
                    trim_path: trim_fifo_path,
                    particle_behind: particle_behind_fifo_path,
                    particle_front: particle_front_fifo_path,
                    depth_camera: depth_fifo_path,
                },
                mixed_audio_pcm,
                finish,
            );
            let spawn_args = with_ffmpeg_progress_args(&args);
            let _ffmpeg_guard = crate::shared::observability::enter_ffmpeg_process();
            let child = Command::new(ffmpeg_path)
                .args(&spawn_args)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn();
            let child = match child {
                Ok(child) => child,
                Err(err) => return Ok((args, Err(err))),
            };
            if let Some(ref mut session) = video_session {
                session.start_feeders();
            }
            if let Some(ref mut k_session) = karaoke_session {
                k_session.start_feeders();
            }
            if let Some(ref mut tp_session) = trim_path_session {
                tp_session.start_feeders();
            }
            if let Some(ref mut pb_session) = particle_behind_session {
                pb_session.start_feeders();
            }
            if let Some(ref mut pf_session) = particle_front_session {
                pf_session.start_feeders();
            }
            if let Some(ref mut dc_session) = depth_camera_session {
                dc_session.start_feeders();
            }
            let output_res = wait_ffmpeg_with_progress(child, progress);
            let ffmpeg_ok = output_res.as_ref().is_ok_and(|out| out.status.success());
            if let Some(session) = video_session {
                session.finish(ffmpeg_ok)?;
            }
            if let Some(k_session) = karaoke_session {
                k_session.finish(ffmpeg_ok)?;
            }
            if let Some(tp_session) = trim_path_session {
                tp_session.finish(ffmpeg_ok)?;
            }
            if let Some(pb_session) = particle_behind_session {
                pb_session.finish(ffmpeg_ok)?;
            }
            if let Some(pf_session) = particle_front_session {
                pf_session.finish(ffmpeg_ok)?;
            }
            if let Some(dc_session) = depth_camera_session {
                dc_session.finish(ffmpeg_ok)?;
            }
            return Ok((args, output_res));
        }
    }

    #[cfg(not(unix))]
    {
        let _ = model3d_renderer;
        let _ = karaoke_session;
        if !plan.model3d_layer_indices().is_empty() {
            return Err(TimelineError::Export(
                "3D モデルクリップのストリーミング書き出しはこのプラットフォームでは未対応です"
                    .to_string(),
            ));
        }
        if !plan.particle_layers.is_empty() {
            return Err(TimelineError::Export(
                "パーティクル演出のストリーミング書き出しはこのプラットフォームでは未対応です"
                    .to_string(),
            ));
        }
    }

    let args = FfmpegVideoExporter::build_unified_export_args_with_overrides(
        plan,
        subtitle_overlays,
        &[],
        OverlayFifoPaths::default(),
        mixed_audio_pcm,
        finish,
    );
    let spawn_args = with_ffmpeg_progress_args(&args);
    let _ffmpeg_guard = crate::shared::observability::enter_ffmpeg_process();
    let child = Command::new(ffmpeg_path)
        .args(&spawn_args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let output_res = match child {
        Ok(child) => wait_ffmpeg_with_progress(child, progress),
        Err(err) => Err(err),
    };
    Ok((args, output_res))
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
    overlay_dir: Option<PathBuf>,
}

impl Drop for SubtitleScratch {
    fn drop(&mut self) {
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
    let metadata = fs::metadata(written).map_err(|err| {
        TimelineError::Export(format!(
            "書き出した動画ファイルが作成されませんでした（{}）: {err}",
            written.display()
        ))
    })?;
    if !metadata.is_file() || metadata.len() == 0 {
        return Err(TimelineError::Export(format!(
            "書き出した動画ファイルが空（0 バイト）のため失敗しました（{}）",
            written.display()
        )));
    }
    Ok(())
}

fn verify_published_output(output_path: &Path) -> Result<u64, TimelineError> {
    let metadata = fs::metadata(output_path).map_err(|err| {
        TimelineError::Export(format!(
            "書き出した動画ファイル（{}）が見つかりません: {err}",
            output_path.display()
        ))
    })?;
    if !metadata.is_file() || metadata.len() == 0 {
        return Err(TimelineError::Export(format!(
            "書き出した動画ファイル（{}）が空（0 バイト）のため失敗しました",
            output_path.display()
        )));
    }
    Ok(metadata.len())
}
fn create_temp_overlay_dir(project_id: &str) -> Result<PathBuf, TimelineError> {
    let pid = std::process::id();
    let safe_id: String = project_id
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '_' })
        .collect();
    let temp_root = std::env::temp_dir();
    for _ in 0..MAX_EXCLUSIVE_SCRATCH_ATTEMPTS {
        let seq = TEMP_OVERLAY_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = temp_root.join(format!("shitateya_sub_overlays_{safe_id}_{pid}_{seq}"));
        match fs::create_dir(&dir) {
            Ok(()) => return Ok(dir),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => {
                return Err(TimelineError::Export(format!(
                    "字幕オーバーレイ用の一時フォルダを作成できませんでした: {err}"
                )));
            }
        }
    }
    Err(TimelineError::Export(
        "字幕オーバーレイ用の一時フォルダを確保できませんでした".to_string(),
    ))
}

#[derive(Default)]
struct MixedAudioScratch {
    pcm_path: Option<PathBuf>,
}

impl Drop for MixedAudioScratch {
    fn drop(&mut self) {
        if let Some(path) = &self.pcm_path {
            let _ = fs::remove_file(path);
        }
    }
}

fn reserve_mixed_pcm_temp(project_id: &str) -> Result<(PathBuf, fs::File), TimelineError> {
    let pid = std::process::id();
    let safe_id: String = project_id
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '_' })
        .collect();
    let temp_root = std::env::temp_dir();
    for _ in 0..MAX_EXCLUSIVE_SCRATCH_ATTEMPTS {
        let seq = TEMP_AUDIO_COUNTER.fetch_add(1, Ordering::Relaxed);
        let candidate = temp_root.join(format!("shitateya_audio_mix_{safe_id}_{pid}_{seq}.f32"));
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(file) => return Ok((candidate, file)),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => {
                return Err(TimelineError::Export(format!(
                    "音声ミックス一時ファイルを作成できませんでした: {err}"
                )));
            }
        }
    }
    Err(TimelineError::Export(
        "音声ミックス一時ファイルを確保できませんでした".to_string(),
    ))
}

fn write_mixed_pcm_temp(project_id: &str, samples: &[f32]) -> Result<PathBuf, TimelineError> {
    let (path, mut file) = reserve_mixed_pcm_temp(project_id)?;
    let mut bytes = Vec::with_capacity(std::mem::size_of_val(samples));
    for &sample in samples {
        bytes.extend_from_slice(&sample.to_le_bytes());
    }
    file.write_all(&bytes).map_err(|err| {
        let _ = fs::remove_file(&path);
        TimelineError::Export(format!(
            "音声ミックス一時ファイルへ書き込めませんでした: {err}"
        ))
    })?;
    Ok(path)
}
