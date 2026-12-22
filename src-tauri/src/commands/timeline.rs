use std::collections::BTreeMap;
use std::sync::Arc;

use shitateya_core::app::{AppendMediaClipRequest, AppendMediaClipsOptions, ClipTrimPatch};
use shitateya_core::features::timeline::application::flows::TrackStatePatch;
use shitateya_core::features::timeline::domain::{
    AdjustmentClip, AudioCompressorSpec, AudioEchoSpec, AudioEqSpec, AudioMixPreset,
    AudioNoiseReductionSpec, AudioPanKeyframe, AudioReverbSpec, AudioSplitEdit,
    AudioVolumeInterpolation, AudioVolumeKeyframe, BeatDetectionOptions, ClipAudioDspSpec,
    ClipColorAdjustment, ClipPlacementMode, ClipTransform, DuckingRule, EasingKind, EffectKind,
    EffectSpec, ExportQuality, KeyframePatch, KeyframeProperty, KeyframeSpec, LoudnessPreset,
    Model3dClipSpec, PreviewCachePlan, PreviewCacheSegmentState, PreviewCacheSegmentStatus,
    SpeedRampSegment, SpeedRampSpec, StyledTransitionSpec, SubtitleAnimation, SubtitleCue,
    SubtitlePosition, SubtitleStyle, TimelineBlendMode, TimelineClip, TimelineMarker,
    TimelineMarkerKind, TimelineSequence, TimelineTrack, TrackKind, TransitionKind, TransitionSpec,
    TransitionStyle, VideoEncodingSettings, VideoExportSpec,
};
use tauri::{AppHandle, Emitter, State};

use crate::commands::photo::MEDIA_PROTOCOL_SCHEME;
use crate::commands::{run_blocking, AppState};
use crate::contracts::{
    AddClipEffectInput, AddClipInput, AddTimelineMarkerInput, AddTrackInput, AdjustmentClipDto,
    AppError, AppendMediaClipsInput, AudioCompressorSpecDto, AudioEchoSpecDto, AudioEqSpecDto,
    AudioMixPresetDto, AudioNoiseReductionSpecDto, AudioPanKeyframeDto, AudioReverbSpecDto,
    AudioSplitEditDto, AudioVolumeInterpolationDto, AudioVolumeKeyframeDto,
    CancelPreviewCacheInput, ClipAudioDspSpecDto, ClipColorAdjustmentDto, ClipPlacementModeDto,
    ClipTransformDto, DetectAudioBeatsInput, DetectAudioBeatsResultDto, DuckingRuleDto,
    EasingKindDto, EffectKindDto, EffectSpecDto, ExportProgressEventDto, ExportSubtitlesSrtInput,
    ExportVideoInput, ExportVideoResultDto, ImportSubtitlesSrtInput, InspectPreviewCacheInput,
    KeyframePropertyDto, KeyframeSpecDto, Model3dCameraKeyframeDto, Model3dClipSpecDto,
    Model3dTransformKeyframeDto, MoveTimelineClipInput, PreparePreviewCacheInput,
    PreviewCachePlanDto, PreviewCacheSegmentStateDto, PreviewCacheSegmentStatusDto,
    RemoveAdjustmentClipInput, RemoveAudioSplitEditInput, RemoveClipEffectInput,
    RemoveClipKeyframeInput, RemoveClipSpeedRampInput, RemoveStyledTransitionInput,
    RemoveSubtitleCueInput, RemoveTimelineClipInput, RemoveTimelineMarkerInput,
    RenderTimelineFrameInput, SetAudioMixPresetInput, SetAudioSplitEditInput, SetClipAudioMixInput,
    SetClipBlendModeInput, SetClipSpeedRampInput, SetStyledTransitionInput, SetTrackAudioMixInput,
    SetTrackStateInput, SetTransitionInput, SnapToNearestMarkerInput, SnapToNearestMarkerResultDto,
    SpeedRampSegmentDto, SpeedRampSpecDto, SplitTimelineClipInput, SplitTimelineClipResultDto,
    StyledTransitionSpecDto, SubtitleAnimationDto, SubtitleCueDto, SubtitlePositionDto,
    SubtitleStyleDto, TimelineBlendModeDto, TimelineClipDto, TimelineFrameMetaDto,
    TimelineMarkerDto, TimelineMarkerKindDto, TimelineSnapshotDto, TimelineTrackDto, TrackKindDto,
    TransitionKindDto, TransitionSpecDto, TransitionStyleDto, TrimTimelineClipInput,
    UpdateClipAdjustmentInput, UpdateClipKeyframeInput, UpdateClipTransformInput,
    UpsertAdjustmentClipInput, UpsertClipKeyframeInput, UpsertDuckingRuleInput,
    UpsertSubtitleCueInput,
};

#[tauri::command]
#[specta::specta]
pub fn get_timeline(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.get_timeline(&project_id)?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn add_timeline_track(
    state: State<'_, AppState>,
    input: AddTrackInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.add_timeline_track(
        &input.project_id,
        input.id,
        input.name,
        from_track_kind_dto(input.kind),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn set_track_state(
    state: State<'_, AppState>,
    input: SetTrackStateInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.set_track_state(
        &input.project_id,
        &input.track_id,
        TrackStatePatch {
            muted: input.muted,
            solo: input.solo,
            visible: input.visible,
            volume_db: input.volume_db,
        },
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn set_track_audio_mix(
    state: State<'_, AppState>,
    input: SetTrackAudioMixInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.set_track_audio_mix(
        &input.project_id,
        &input.track_id,
        input.gain_db,
        input.pan,
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn set_clip_audio_mix(
    state: State<'_, AppState>,
    input: SetClipAudioMixInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let has_dsp_patch = input.volume_keyframes.is_some()
        || input.eq.is_some()
        || input.compressor.is_some()
        || input.noise_reduction.is_some()
        || input.reverb.is_some()
        || input.echo.is_some()
        || input.pan_keyframes.is_some()
        || input.pitch_semitones.is_some()
        || input.crossfade_in_ms.is_some()
        || input.crossfade_out_ms.is_some();

    let seq = if has_dsp_patch {
        let current = state.core.get_timeline(&input.project_id)?;
        let mut dsp = current.clip_audio_dsp(&input.clip_id);
        if let Some(kfs) = input.volume_keyframes {
            dsp.volume_keyframes = kfs
                .into_iter()
                .map(from_audio_volume_keyframe_dto)
                .collect();
        }
        if let Some(eq) = input.eq {
            dsp.eq = from_audio_eq_dto(eq);
        }
        if let Some(comp) = input.compressor {
            dsp.compressor = from_audio_compressor_dto(comp);
        }
        if let Some(nr) = input.noise_reduction {
            dsp.noise_reduction = from_audio_noise_reduction_dto(nr);
        }
        if let Some(reverb) = input.reverb {
            dsp.reverb = from_audio_reverb_dto(reverb);
        }
        if let Some(echo) = input.echo {
            dsp.echo = from_audio_echo_dto(echo);
        }
        if let Some(pan_kfs) = input.pan_keyframes {
            dsp.pan_keyframes = pan_kfs
                .into_iter()
                .map(from_audio_pan_keyframe_dto)
                .collect();
        }
        if let Some(pitch) = input.pitch_semitones {
            dsp.pitch_semitones = pitch;
        }
        if let Some(in_ms) = input.crossfade_in_ms {
            dsp.crossfade_in_ms = in_ms;
        }
        if let Some(out_ms) = input.crossfade_out_ms {
            dsp.crossfade_out_ms = out_ms;
        }
        state.core.set_clip_audio_mix_with_dsp(
            &input.project_id,
            &input.clip_id,
            input.audio_gain_db,
            input.fade_in_ms,
            input.fade_out_ms,
            Some(dsp),
            "gui",
        )?
    } else {
        state.core.set_clip_audio_mix(
            &input.project_id,
            &input.clip_id,
            input.audio_gain_db,
            input.fade_in_ms,
            input.fade_out_ms,
            "gui",
        )?
    };
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn add_timeline_clip(
    state: State<'_, AppState>,
    input: AddClipInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let mode = input
        .placement_mode
        .map_or(ClipPlacementMode::Append, from_placement_mode_dto);
    let requested_blend = input.clip.blend_mode.map(from_blend_mode_dto);
    let requested_dsp = input.clip.audio_dsp.clone().map(from_clip_audio_dsp_dto);
    let clip_id = input.clip.id.clone();
    let mut seq = state.core.add_timeline_clip(
        &input.project_id,
        &input.track_id,
        from_clip_dto(input.clip),
        mode,
        "gui",
    )?;
    if let Some(blend_mode) = requested_blend {
        if blend_mode != TimelineBlendMode::Normal {
            seq = state
                .core
                .set_clip_blend_mode(&input.project_id, &clip_id, blend_mode, "gui")?;
        }
    }
    if let Some(dsp) = requested_dsp {
        if !dsp.is_default() {
            seq = state
                .core
                .set_clip_audio_dsp(&input.project_id, &clip_id, dsp, "gui")?;
        }
    }
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn append_media_clips(
    state: State<'_, AppState>,
    input: AppendMediaClipsInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let mode = input
        .placement_mode
        .map_or(ClipPlacementMode::Append, from_placement_mode_dto);
    let items: Vec<AppendMediaClipRequest> = input
        .items
        .into_iter()
        .map(|item| AppendMediaClipRequest {
            asset_id: item.asset_id,
            source_path: item.source_path,
            name: item.name,
            duration_ms: item.duration_ms,
        })
        .collect();
    let seq = state.core.append_media_clips(
        &input.project_id,
        &items,
        AppendMediaClipsOptions {
            track_id: input.track_id,
            placement_mode: mode,
            start_ms: input.start_ms,
            default_image_duration_ms: input.default_image_duration_ms,
        },
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn move_timeline_clip(
    state: State<'_, AppState>,
    input: MoveTimelineClipInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.move_timeline_clip(
        &input.project_id,
        &input.from_track_id,
        &input.clip_id,
        &input.to_track_id,
        input.target_start_ms,
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn trim_timeline_clip(
    state: State<'_, AppState>,
    input: TrimTimelineClipInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.trim_timeline_clip(
        &input.project_id,
        &input.track_id,
        &input.clip_id,
        ClipTrimPatch {
            start_ms: input.start_ms,
            duration_ms: input.duration_ms,
            source_in_ms: input.source_in_ms,
        },
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn split_timeline_clip(
    state: State<'_, AppState>,
    input: SplitTimelineClipInput,
) -> Result<SplitTimelineClipResultDto, AppError> {
    let (seq, right_clip_id) = state.core.split_timeline_clip(
        &input.project_id,
        &input.track_id,
        &input.clip_id,
        input.split_at_ms,
        input.right_clip_id,
        "gui",
    )?;
    Ok(SplitTimelineClipResultDto {
        timeline: to_timeline_snapshot_dto(seq),
        right_clip_id,
    })
}

#[tauri::command]
#[specta::specta]
pub fn remove_timeline_clip(
    state: State<'_, AppState>,
    input: RemoveTimelineClipInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.remove_timeline_clip(
        &input.project_id,
        &input.track_id,
        &input.clip_id,
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn update_clip_transform(
    state: State<'_, AppState>,
    input: UpdateClipTransformInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.update_clip_transform(
        &input.project_id,
        &input.track_id,
        &input.clip_id,
        from_transform_dto(input.transform),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn update_clip_adjustment(
    state: State<'_, AppState>,
    input: UpdateClipAdjustmentInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.update_clip_adjustment(
        &input.project_id,
        &input.track_id,
        &input.clip_id,
        from_clip_adjustment_dto(input.adjustment),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn set_clip_transition(
    state: State<'_, AppState>,
    input: SetTransitionInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.set_clip_transition(
        &input.project_id,
        &input.track_id,
        &input.clip_id,
        input.transition.map(from_transition_dto),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn set_clip_blend_mode(
    state: State<'_, AppState>,
    input: SetClipBlendModeInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.set_clip_blend_mode(
        &input.project_id,
        &input.clip_id,
        from_blend_mode_dto(input.blend_mode),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn upsert_clip_keyframe(
    state: State<'_, AppState>,
    input: UpsertClipKeyframeInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.upsert_clip_keyframe(
        &input.project_id,
        &input.track_id,
        &input.clip_id,
        from_keyframe_dto(input.keyframe),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn update_clip_keyframe(
    state: State<'_, AppState>,
    input: UpdateClipKeyframeInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.update_clip_keyframe(
        &input.project_id,
        &input.track_id,
        &input.clip_id,
        &input.keyframe_id,
        KeyframePatch {
            time_ms: input.time_ms,
            value: input.value,
            easing: input.easing.map(from_easing_dto),
        },
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn remove_clip_keyframe(
    state: State<'_, AppState>,
    input: RemoveClipKeyframeInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.remove_clip_keyframe(
        &input.project_id,
        &input.track_id,
        &input.clip_id,
        &input.keyframe_id,
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn add_clip_effect(
    state: State<'_, AppState>,
    input: AddClipEffectInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.add_clip_effect(
        &input.project_id,
        &input.track_id,
        &input.clip_id,
        from_effect_dto(input.effect),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn remove_clip_effect(
    state: State<'_, AppState>,
    input: RemoveClipEffectInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.remove_clip_effect(
        &input.project_id,
        &input.track_id,
        &input.clip_id,
        &input.effect_id,
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn upsert_ducking_rule(
    state: State<'_, AppState>,
    input: UpsertDuckingRuleInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq =
        state
            .core
            .upsert_ducking_rule(&input.project_id, from_ducking_dto(input.rule), "gui")?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn set_audio_mix_preset(
    state: State<'_, AppState>,
    input: SetAudioMixPresetInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.set_audio_mix_preset(
        &input.project_id,
        from_mix_preset_dto(input.preset),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn upsert_subtitle_cue(
    state: State<'_, AppState>,
    input: UpsertSubtitleCueInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.upsert_subtitle_cue(
        &input.project_id,
        &input.track_id,
        from_subtitle_cue_dto(input.cue),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn remove_subtitle_cue(
    state: State<'_, AppState>,
    input: RemoveSubtitleCueInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq =
        state
            .core
            .remove_subtitle_cue(&input.project_id, &input.track_id, &input.cue_id, "gui")?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn import_subtitles_srt(
    state: State<'_, AppState>,
    input: ImportSubtitlesSrtInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.import_subtitles_srt(
        &input.project_id,
        &input.track_id,
        &input.raw_srt,
        input.replace_existing,
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn export_subtitles_srt(
    state: State<'_, AppState>,
    input: ExportSubtitlesSrtInput,
) -> Result<String, AppError> {
    Ok(state
        .core
        .export_subtitles_srt(&input.project_id, input.track_id.as_deref())?)
}

#[tauri::command]
#[specta::specta]
pub async fn render_timeline_frame(
    state: State<'_, AppState>,
    input: RenderTimelineFrameInput,
) -> Result<TimelineFrameMetaDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let frame = core.render_timeline_frame(
            &input.project_id,
            input.time_ms,
            input.max_width.or(Some(960)),
        )?;
        let byte_size = u32::try_from(frame.bytes.len()).unwrap_or(u32::MAX);
        Ok(TimelineFrameMetaDto {
            media_uri: format!(
                "{MEDIA_PROTOCOL_SCHEME}://localhost/timeline-frame/{}?timeMs={}&rev={}",
                frame.project_id, frame.time_ms, frame.revision
            ),
            project_id: frame.project_id,
            revision: frame.revision,
            time_ms: frame.time_ms,
            width: frame.width,
            height: frame.height,
            mime_type: frame.mime_type,
            byte_size,
            active_clip_ids: frame.active_clip_ids,
        })
    })
    .await
}

pub const EXPORT_PROGRESS_EVENT: &str = "shitateya://export-progress";

#[tauri::command]
#[specta::specta]
pub async fn export_video(
    app_handle: AppHandle,
    state: State<'_, AppState>,
    input: ExportVideoInput,
) -> Result<ExportVideoResultDto, AppError> {
    let core = Arc::clone(&state.core);
    let project_id = input.project_id.clone();
    run_blocking(move || {
        let spec = VideoExportSpec {
            output_path: input.output_path,
            width: input.width,
            height: input.height,
            fps: input.fps,
            mix_preset: from_mix_preset_dto(input.mix_preset),
            include_subtitles: input.include_subtitles,
        };
        let quality = match input.quality_preset.as_deref() {
            Some(key) => ExportQuality::parse_preset_key(key).ok_or_else(|| {
                AppError::InvalidInput(format!("Unsupported video export quality preset: {key}"))
            })?,
            None => ExportQuality::default(),
        };
        let settings = VideoEncodingSettings {
            quality,
            video_bitrate_kbps: input.video_bitrate_kbps,
            loudness: if input.loudness_target_lufs.is_some() {
                LoudnessPreset::Social
            } else {
                LoudnessPreset::Off
            },
            loudness_target_lufs: input.loudness_target_lufs,
            range_start_ms: input.range_start_ms,
            range_end_ms: input.range_end_ms,
            ..VideoEncodingSettings::default()
        };
        let outcome = core.export_video_with_encoding_and_progress(
            &project_id,
            &spec,
            &settings,
            &mut |progress| {
                let _ = app_handle.emit(
                    EXPORT_PROGRESS_EVENT,
                    ExportProgressEventDto {
                        project_id: project_id.clone(),
                        percent: progress.percent,
                        stage: progress.stage,
                        eta_seconds: progress.eta_seconds,
                        out_time_ms: progress.out_time_ms,
                        total_duration_ms: progress.total_duration_ms,
                    },
                );
            },
        )?;
        Ok(ExportVideoResultDto {
            output_path: outcome.output_path,
            mix_preset: to_mix_preset_dto(outcome.mix_preset),
            duration_ms: outcome.duration_ms,
            audible_track_ids: outcome.audible_track_ids,
            ffmpeg_filter_summary: outcome.ffmpeg_filter_summary,
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub fn upsert_adjustment_clip(
    state: State<'_, AppState>,
    input: UpsertAdjustmentClipInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.upsert_adjustment_clip(
        &input.project_id,
        from_adjustment_clip_dto(input.adjustment),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn remove_adjustment_clip(
    state: State<'_, AppState>,
    input: RemoveAdjustmentClipInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state
        .core
        .remove_adjustment_clip(&input.project_id, &input.adjustment_id, "gui")?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn set_audio_split_edit(
    state: State<'_, AppState>,
    input: SetAudioSplitEditInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.set_audio_split_edit(
        &input.project_id,
        from_audio_split_edit_dto(input.edit),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn remove_audio_split_edit(
    state: State<'_, AppState>,
    input: RemoveAudioSplitEditInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state
        .core
        .remove_audio_split_edit(&input.project_id, &input.clip_id, "gui")?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn set_clip_speed_ramp(
    state: State<'_, AppState>,
    input: SetClipSpeedRampInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.set_clip_speed_ramp(
        &input.project_id,
        from_speed_ramp_dto(input.ramp),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn remove_clip_speed_ramp(
    state: State<'_, AppState>,
    input: RemoveClipSpeedRampInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state
        .core
        .remove_clip_speed_ramp(&input.project_id, &input.clip_id, "gui")?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn set_styled_transition(
    state: State<'_, AppState>,
    input: SetStyledTransitionInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.set_styled_transition(
        &input.project_id,
        from_styled_transition_dto(input.transition),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn remove_styled_transition(
    state: State<'_, AppState>,
    input: RemoveStyledTransitionInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state
        .core
        .remove_styled_transition(&input.project_id, &input.clip_id, "gui")?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn add_timeline_marker(
    state: State<'_, AppState>,
    input: AddTimelineMarkerInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.add_timeline_marker(
        &input.project_id,
        from_timeline_marker_dto(input.marker),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn remove_timeline_marker(
    state: State<'_, AppState>,
    input: RemoveTimelineMarkerInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state
        .core
        .remove_timeline_marker(&input.project_id, &input.marker_id, "gui")?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn snap_to_nearest_marker(
    state: State<'_, AppState>,
    input: SnapToNearestMarkerInput,
) -> Result<SnapToNearestMarkerResultDto, AppError> {
    let snapped_time_ms =
        state
            .core
            .snap_to_nearest_marker(&input.project_id, input.time_ms, input.tolerance_ms)?;
    Ok(SnapToNearestMarkerResultDto { snapped_time_ms })
}

#[tauri::command]
#[specta::specta]
pub async fn detect_audio_beats_to_markers(
    state: State<'_, AppState>,
    input: DetectAudioBeatsInput,
) -> Result<DetectAudioBeatsResultDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let defaults = BeatDetectionOptions::default();
        let timeline_offset_ms = input
            .timeline_offset_ms
            .unwrap_or(defaults.timeline_offset_ms);
        let options = BeatDetectionOptions {
            timeline_offset_ms,
            source_in_ms: input.source_in_ms.unwrap_or(defaults.source_in_ms),
            max_duration_ms: input.max_duration_ms.or(defaults.max_duration_ms),
            min_beat_interval_ms: input
                .min_beat_interval_ms
                .unwrap_or(defaults.min_beat_interval_ms),
            sensitivity: input.sensitivity.unwrap_or(defaults.sensitivity),
            marker_color_hex: input.marker_color_hex.unwrap_or(defaults.marker_color_hex),
            replace_existing_beats: input
                .replace_existing_beats
                .unwrap_or(defaults.replace_existing_beats),
        };
        let (seq, detected) = core.detect_audio_beats_to_markers(
            &input.project_id,
            &input.source_path,
            &options,
            "gui",
        )?;
        let beat_times_ms = detected
            .beat_times_ms
            .into_iter()
            .map(|t| t.saturating_add(timeline_offset_ms))
            .collect();
        let downbeat_times_ms: Vec<u32> = detected
            .downbeat_times_ms
            .into_iter()
            .map(|t| t.saturating_add(timeline_offset_ms))
            .collect();
        Ok(DetectAudioBeatsResultDto {
            source_path: detected.source_path,
            estimated_bpm: detected.estimated_bpm,
            beat_times_ms,
            downbeat_times_ms: Some(downbeat_times_ms),
            beat_positions_in_bar: Some(detected.beat_positions_in_bar),
            bar_numbers: Some(detected.bar_numbers),
            analyzed_duration_ms: detected.analyzed_duration_ms,
            timeline: to_timeline_snapshot_dto(seq),
        })
    })
    .await
}

fn from_track_kind_dto(dto: TrackKindDto) -> TrackKind {
    match dto {
        TrackKindDto::Video => TrackKind::Video,
        TrackKindDto::AudioBgm => TrackKind::AudioBgm,
        TrackKindDto::AudioAmbient => TrackKind::AudioAmbient,
        TrackKindDto::AudioSfx => TrackKind::AudioSfx,
        TrackKindDto::Subtitle => TrackKind::Subtitle,
    }
}

fn to_track_kind_dto(kind: TrackKind) -> TrackKindDto {
    match kind {
        TrackKind::Video => TrackKindDto::Video,
        TrackKind::AudioBgm => TrackKindDto::AudioBgm,
        TrackKind::AudioAmbient => TrackKindDto::AudioAmbient,
        TrackKind::AudioSfx => TrackKindDto::AudioSfx,
        TrackKind::Subtitle => TrackKindDto::Subtitle,
    }
}

fn from_placement_mode_dto(dto: ClipPlacementModeDto) -> ClipPlacementMode {
    match dto {
        ClipPlacementModeDto::Append => ClipPlacementMode::Append,
        ClipPlacementModeDto::Overlay => ClipPlacementMode::Overlay,
        ClipPlacementModeDto::Exact => ClipPlacementMode::Exact,
    }
}

fn from_mix_preset_dto(dto: AudioMixPresetDto) -> AudioMixPreset {
    match dto {
        AudioMixPresetDto::FullMix => AudioMixPreset::FullMix,
        AudioMixPresetDto::MusicOnly => AudioMixPreset::MusicOnly,
        AudioMixPresetDto::VoiceOnly => AudioMixPreset::VoiceOnly,
    }
}

fn to_mix_preset_dto(preset: AudioMixPreset) -> AudioMixPresetDto {
    match preset {
        AudioMixPreset::FullMix => AudioMixPresetDto::FullMix,
        AudioMixPreset::MusicOnly => AudioMixPresetDto::MusicOnly,
        AudioMixPreset::VoiceOnly => AudioMixPresetDto::VoiceOnly,
    }
}

fn from_transition_dto(dto: TransitionSpecDto) -> TransitionSpec {
    TransitionSpec {
        kind: match dto.kind {
            TransitionKindDto::CrossDissolve => TransitionKind::CrossDissolve,
            TransitionKindDto::Fade => TransitionKind::Fade,
            TransitionKindDto::DipToBlack => TransitionKind::DipToBlack,
            TransitionKindDto::Slide => TransitionKind::Slide,
        },
        duration_ms: dto.duration_ms,
    }
}

fn to_transition_dto(spec: TransitionSpec) -> TransitionSpecDto {
    TransitionSpecDto {
        kind: match spec.kind {
            TransitionKind::CrossDissolve => TransitionKindDto::CrossDissolve,
            TransitionKind::Fade => TransitionKindDto::Fade,
            TransitionKind::DipToBlack => TransitionKindDto::DipToBlack,
            TransitionKind::Slide => TransitionKindDto::Slide,
        },
        duration_ms: spec.duration_ms,
    }
}

fn from_blend_mode_dto(dto: TimelineBlendModeDto) -> TimelineBlendMode {
    match dto {
        TimelineBlendModeDto::Normal => TimelineBlendMode::Normal,
        TimelineBlendModeDto::Multiply => TimelineBlendMode::Multiply,
        TimelineBlendModeDto::Screen => TimelineBlendMode::Screen,
        TimelineBlendModeDto::Add => TimelineBlendMode::Add,
        TimelineBlendModeDto::Overlay => TimelineBlendMode::Overlay,
        TimelineBlendModeDto::Darken => TimelineBlendMode::Darken,
        TimelineBlendModeDto::Lighten => TimelineBlendMode::Lighten,
    }
}

fn to_blend_mode_dto(mode: TimelineBlendMode) -> TimelineBlendModeDto {
    match mode {
        TimelineBlendMode::Normal => TimelineBlendModeDto::Normal,
        TimelineBlendMode::Multiply => TimelineBlendModeDto::Multiply,
        TimelineBlendMode::Screen => TimelineBlendModeDto::Screen,
        TimelineBlendMode::Add => TimelineBlendModeDto::Add,
        TimelineBlendMode::Overlay => TimelineBlendModeDto::Overlay,
        TimelineBlendMode::Darken => TimelineBlendModeDto::Darken,
        TimelineBlendMode::Lighten => TimelineBlendModeDto::Lighten,
    }
}

fn from_easing_dto(dto: EasingKindDto) -> EasingKind {
    match dto {
        EasingKindDto::Linear => EasingKind::Linear,
        EasingKindDto::EaseIn => EasingKind::EaseIn,
        EasingKindDto::EaseOut => EasingKind::EaseOut,
        EasingKindDto::EaseInOut => EasingKind::EaseInOut,
        EasingKindDto::CubicBezier { x1, y1, x2, y2 } => EasingKind::CubicBezier { x1, y1, x2, y2 },
    }
}

fn to_easing_dto(easing: EasingKind) -> EasingKindDto {
    match easing {
        EasingKind::Linear => EasingKindDto::Linear,
        EasingKind::EaseIn => EasingKindDto::EaseIn,
        EasingKind::EaseOut => EasingKindDto::EaseOut,
        EasingKind::EaseInOut => EasingKindDto::EaseInOut,
        EasingKind::CubicBezier { x1, y1, x2, y2 } => EasingKindDto::CubicBezier { x1, y1, x2, y2 },
    }
}

fn from_keyframe_dto(dto: KeyframeSpecDto) -> KeyframeSpec {
    KeyframeSpec {
        id: dto.id,
        property: match dto.property {
            KeyframePropertyDto::PanX => KeyframeProperty::PanX,
            KeyframePropertyDto::PanY => KeyframeProperty::PanY,
            KeyframePropertyDto::Zoom => KeyframeProperty::Zoom,
            KeyframePropertyDto::Rotation => KeyframeProperty::Rotation,
            KeyframePropertyDto::Opacity => KeyframeProperty::Opacity,
            KeyframePropertyDto::CropX => KeyframeProperty::CropX,
            KeyframePropertyDto::CropY => KeyframeProperty::CropY,
            KeyframePropertyDto::CropWidth => KeyframeProperty::CropWidth,
            KeyframePropertyDto::CropHeight => KeyframeProperty::CropHeight,
        },
        time_ms: dto.time_ms,
        value: dto.value,
        easing: from_easing_dto(dto.easing),
    }
}

fn to_keyframe_dto(kf: KeyframeSpec) -> KeyframeSpecDto {
    KeyframeSpecDto {
        id: kf.id,
        property: match kf.property {
            KeyframeProperty::PanX => KeyframePropertyDto::PanX,
            KeyframeProperty::PanY => KeyframePropertyDto::PanY,
            KeyframeProperty::Zoom => KeyframePropertyDto::Zoom,
            KeyframeProperty::Rotation => KeyframePropertyDto::Rotation,
            KeyframeProperty::Opacity => KeyframePropertyDto::Opacity,
            KeyframeProperty::CropX => KeyframePropertyDto::CropX,
            KeyframeProperty::CropY => KeyframePropertyDto::CropY,
            KeyframeProperty::CropWidth => KeyframePropertyDto::CropWidth,
            KeyframeProperty::CropHeight => KeyframePropertyDto::CropHeight,
        },
        time_ms: kf.time_ms,
        value: kf.value,
        easing: to_easing_dto(kf.easing),
    }
}

fn from_effect_dto(dto: EffectSpecDto) -> EffectSpec {
    EffectSpec {
        id: dto.id,
        kind: match dto.kind {
            EffectKindDto::GaussianBlur => EffectKind::GaussianBlur,
            EffectKindDto::Glow => EffectKind::Glow,
            EffectKindDto::DropShadow => EffectKind::DropShadow,
            EffectKindDto::Border => EffectKind::Border,
            EffectKindDto::Vignette => EffectKind::Vignette,
            EffectKindDto::Speed => EffectKind::Speed,
            EffectKindDto::ChromaKey => EffectKind::ChromaKey,
        },
        enabled: dto.enabled,
        intensity: dto.intensity,
        color_hex: dto.color_hex,
        secondary: dto.secondary,
    }
}

fn to_effect_dto(effect: EffectSpec) -> EffectSpecDto {
    EffectSpecDto {
        id: effect.id,
        kind: match effect.kind {
            EffectKind::GaussianBlur => EffectKindDto::GaussianBlur,
            EffectKind::Glow => EffectKindDto::Glow,
            EffectKind::DropShadow => EffectKindDto::DropShadow,
            EffectKind::Border => EffectKindDto::Border,
            EffectKind::Vignette => EffectKindDto::Vignette,
            EffectKind::Speed => EffectKindDto::Speed,
            EffectKind::ChromaKey => EffectKindDto::ChromaKey,
        },
        enabled: effect.enabled,
        intensity: effect.intensity,
        color_hex: effect.color_hex,
        secondary: effect.secondary,
    }
}

fn from_subtitle_cue_dto(dto: SubtitleCueDto) -> SubtitleCue {
    SubtitleCue {
        id: dto.id,
        start_ms: dto.start_ms,
        end_ms: dto.end_ms,
        text: dto.text,
        style: SubtitleStyle {
            font_family: dto.style.font_family,
            font_size: dto.style.font_size,
            font_weight: dto.style.font_weight,
            color_hex: dto.style.color_hex,
            outline_color_hex: dto.style.outline_color_hex,
            outline_width: dto.style.outline_width,
            background_hex: dto.style.background_hex,
            background_opacity: dto.style.background_opacity,
            position: match dto.style.position {
                SubtitlePositionDto::Top => SubtitlePosition::Top,
                SubtitlePositionDto::Center => SubtitlePosition::Center,
                SubtitlePositionDto::Bottom => SubtitlePosition::Bottom,
            },
            offset_x: dto.style.offset_x,
            offset_y: dto.style.offset_y,
            letter_spacing: dto.style.letter_spacing,
            animation: match dto.style.animation {
                SubtitleAnimationDto::None => SubtitleAnimation::None,
                SubtitleAnimationDto::Fade => SubtitleAnimation::Fade,
                SubtitleAnimationDto::SlideUp => SubtitleAnimation::SlideUp,
                SubtitleAnimationDto::Pop => SubtitleAnimation::Pop,
            },
        },
    }
}

pub(crate) fn to_subtitle_style_dto(style: SubtitleStyle) -> SubtitleStyleDto {
    SubtitleStyleDto {
        font_family: style.font_family,
        font_size: style.font_size,
        font_weight: style.font_weight,
        color_hex: style.color_hex,
        outline_color_hex: style.outline_color_hex,
        outline_width: style.outline_width,
        background_hex: style.background_hex,
        background_opacity: style.background_opacity,
        position: match style.position {
            SubtitlePosition::Top => SubtitlePositionDto::Top,
            SubtitlePosition::Center => SubtitlePositionDto::Center,
            SubtitlePosition::Bottom => SubtitlePositionDto::Bottom,
        },
        offset_x: style.offset_x,
        offset_y: style.offset_y,
        letter_spacing: style.letter_spacing,
        animation: match style.animation {
            SubtitleAnimation::None => SubtitleAnimationDto::None,
            SubtitleAnimation::Fade => SubtitleAnimationDto::Fade,
            SubtitleAnimation::SlideUp => SubtitleAnimationDto::SlideUp,
            SubtitleAnimation::Pop => SubtitleAnimationDto::Pop,
        },
    }
}

fn to_subtitle_cue_dto(cue: SubtitleCue) -> SubtitleCueDto {
    SubtitleCueDto {
        id: cue.id,
        start_ms: cue.start_ms,
        end_ms: cue.end_ms,
        text: cue.text,
        style: to_subtitle_style_dto(cue.style),
    }
}

fn from_transform_dto(dto: ClipTransformDto) -> ClipTransform {
    ClipTransform {
        crop_x: dto.crop_x,
        crop_y: dto.crop_y,
        crop_width: dto.crop_width,
        crop_height: dto.crop_height,
        zoom: dto.zoom,
        pan_x: dto.pan_x,
        pan_y: dto.pan_y,
        rotation_deg: dto.rotation_deg,
        opacity: dto.opacity,
    }
}

fn to_transform_dto(transform: ClipTransform) -> ClipTransformDto {
    ClipTransformDto {
        crop_x: transform.crop_x,
        crop_y: transform.crop_y,
        crop_width: transform.crop_width,
        crop_height: transform.crop_height,
        zoom: transform.zoom,
        pan_x: transform.pan_x,
        pan_y: transform.pan_y,
        rotation_deg: transform.rotation_deg,
        opacity: transform.opacity,
    }
}

fn from_clip_adjustment_dto(dto: ClipColorAdjustmentDto) -> ClipColorAdjustment {
    ClipColorAdjustment {
        exposure: dto.exposure,
        contrast: dto.contrast,
        highlights: dto.highlights,
        shadows: dto.shadows,
        saturation: dto.saturation,
        temperature: dto.temperature,
        tint: dto.tint,
    }
}

fn to_clip_adjustment_dto(adj: ClipColorAdjustment) -> ClipColorAdjustmentDto {
    ClipColorAdjustmentDto {
        exposure: adj.exposure,
        contrast: adj.contrast,
        highlights: adj.highlights,
        shadows: adj.shadows,
        saturation: adj.saturation,
        temperature: adj.temperature,
        tint: adj.tint,
    }
}

fn from_clip_dto(dto: TimelineClipDto) -> TimelineClip {
    TimelineClip {
        id: dto.id,
        name: dto.name,
        source_path: dto.source_path,
        start_ms: dto.start_ms,
        duration_ms: dto.duration_ms,
        source_in_ms: dto.source_in_ms,
        transform: from_transform_dto(dto.transform),
        adjustment: from_clip_adjustment_dto(dto.adjustment),
        transition_in: dto.transition_in.map(from_transition_dto),
        keyframes: dto.keyframes.into_iter().map(from_keyframe_dto).collect(),
        effects: dto.effects.into_iter().map(from_effect_dto).collect(),
        volume_db: dto.volume_db,
        audio_gain_db: dto.audio_gain_db.unwrap_or(0.0),
        fade_in_ms: dto.fade_in_ms.unwrap_or(0),
        fade_out_ms: dto.fade_out_ms.unwrap_or(0),
        muted: dto.muted,
        fit_mode: None,
    }
}

fn from_audio_volume_interpolation_dto(
    dto: AudioVolumeInterpolationDto,
) -> AudioVolumeInterpolation {
    match dto {
        AudioVolumeInterpolationDto::Linear => AudioVolumeInterpolation::Linear,
        AudioVolumeInterpolationDto::Smooth => AudioVolumeInterpolation::Smooth,
    }
}

fn to_audio_volume_interpolation_dto(
    interp: AudioVolumeInterpolation,
) -> AudioVolumeInterpolationDto {
    match interp {
        AudioVolumeInterpolation::Linear => AudioVolumeInterpolationDto::Linear,
        AudioVolumeInterpolation::Smooth => AudioVolumeInterpolationDto::Smooth,
    }
}

fn from_audio_volume_keyframe_dto(dto: AudioVolumeKeyframeDto) -> AudioVolumeKeyframe {
    AudioVolumeKeyframe {
        time_ms: dto.time_ms,
        gain_db: dto.gain_db,
        interpolation: dto.interpolation.map_or(
            AudioVolumeInterpolation::Linear,
            from_audio_volume_interpolation_dto,
        ),
    }
}

fn to_audio_volume_keyframe_dto(kf: &AudioVolumeKeyframe) -> AudioVolumeKeyframeDto {
    AudioVolumeKeyframeDto {
        time_ms: kf.time_ms,
        gain_db: kf.gain_db,
        interpolation: Some(to_audio_volume_interpolation_dto(kf.interpolation)),
    }
}

fn from_audio_eq_dto(dto: AudioEqSpecDto) -> AudioEqSpec {
    AudioEqSpec {
        enabled: dto.enabled,
        low_cut_hz: dto.low_cut_hz,
        low_gain_db: dto.low_gain_db,
        mid_gain_db: dto.mid_gain_db,
        high_gain_db: dto.high_gain_db,
    }
}

fn to_audio_eq_dto(eq: &AudioEqSpec) -> AudioEqSpecDto {
    AudioEqSpecDto {
        enabled: eq.enabled,
        low_cut_hz: eq.low_cut_hz,
        low_gain_db: eq.low_gain_db,
        mid_gain_db: eq.mid_gain_db,
        high_gain_db: eq.high_gain_db,
    }
}

fn from_audio_compressor_dto(dto: AudioCompressorSpecDto) -> AudioCompressorSpec {
    AudioCompressorSpec {
        enabled: dto.enabled,
        threshold_db: dto.threshold_db,
        ratio: dto.ratio,
        attack_ms: dto.attack_ms,
        release_ms: dto.release_ms,
        makeup_gain_db: dto.makeup_gain_db,
    }
}

fn to_audio_compressor_dto(comp: &AudioCompressorSpec) -> AudioCompressorSpecDto {
    AudioCompressorSpecDto {
        enabled: comp.enabled,
        threshold_db: comp.threshold_db,
        ratio: comp.ratio,
        attack_ms: comp.attack_ms,
        release_ms: comp.release_ms,
        makeup_gain_db: comp.makeup_gain_db,
    }
}

fn from_audio_noise_reduction_dto(dto: AudioNoiseReductionSpecDto) -> AudioNoiseReductionSpec {
    AudioNoiseReductionSpec {
        enabled: dto.enabled,
        strength: dto.strength,
        floor_db: dto.floor_db,
    }
}

fn to_audio_noise_reduction_dto(nr: &AudioNoiseReductionSpec) -> AudioNoiseReductionSpecDto {
    AudioNoiseReductionSpecDto {
        enabled: nr.enabled,
        strength: nr.strength,
        floor_db: nr.floor_db,
    }
}

fn from_audio_reverb_dto(dto: AudioReverbSpecDto) -> AudioReverbSpec {
    AudioReverbSpec {
        enabled: dto.enabled,
        preset: dto.preset,
        wet_mix: dto.wet_mix,
        decay_sec: dto.decay_sec,
        damping: dto.damping,
        pre_delay_ms: dto.pre_delay_ms,
    }
}

fn to_audio_reverb_dto(reverb: &AudioReverbSpec) -> AudioReverbSpecDto {
    AudioReverbSpecDto {
        enabled: reverb.enabled,
        preset: reverb.preset.clone(),
        wet_mix: reverb.wet_mix,
        decay_sec: reverb.decay_sec,
        damping: reverb.damping,
        pre_delay_ms: reverb.pre_delay_ms,
    }
}

fn from_audio_echo_dto(dto: AudioEchoSpecDto) -> AudioEchoSpec {
    AudioEchoSpec {
        enabled: dto.enabled,
        delay_ms: dto.delay_ms,
        feedback: dto.feedback,
        wet_mix: dto.wet_mix,
        ping_pong: dto.ping_pong,
    }
}

fn to_audio_echo_dto(echo: &AudioEchoSpec) -> AudioEchoSpecDto {
    AudioEchoSpecDto {
        enabled: echo.enabled,
        delay_ms: echo.delay_ms,
        feedback: echo.feedback,
        wet_mix: echo.wet_mix,
        ping_pong: echo.ping_pong,
    }
}

fn from_audio_pan_keyframe_dto(dto: AudioPanKeyframeDto) -> AudioPanKeyframe {
    AudioPanKeyframe {
        offset_ms: u64::from(dto.offset_ms),
        pan: dto.pan,
        easing: dto.easing.unwrap_or_else(|| "linear".to_string()),
    }
}

fn to_audio_pan_keyframe_dto(kf: &AudioPanKeyframe) -> AudioPanKeyframeDto {
    AudioPanKeyframeDto {
        offset_ms: u32::try_from(kf.offset_ms).unwrap_or(u32::MAX),
        pan: kf.pan,
        easing: Some(kf.easing.clone()),
    }
}

fn from_clip_audio_dsp_dto(dto: ClipAudioDspSpecDto) -> ClipAudioDspSpec {
    ClipAudioDspSpec {
        volume_keyframes: dto
            .volume_keyframes
            .into_iter()
            .map(from_audio_volume_keyframe_dto)
            .collect(),
        eq: from_audio_eq_dto(dto.eq),
        compressor: from_audio_compressor_dto(dto.compressor),
        noise_reduction: from_audio_noise_reduction_dto(dto.noise_reduction),
        reverb: dto.reverb.map(from_audio_reverb_dto).unwrap_or_default(),
        echo: dto.echo.map(from_audio_echo_dto).unwrap_or_default(),
        pan_keyframes: dto
            .pan_keyframes
            .unwrap_or_default()
            .into_iter()
            .map(from_audio_pan_keyframe_dto)
            .collect(),
        pitch_semitones: dto.pitch_semitones.unwrap_or(0.0),
        crossfade_in_ms: dto.crossfade_in_ms,
        crossfade_out_ms: dto.crossfade_out_ms,
    }
}

fn to_clip_audio_dsp_dto(dsp: &ClipAudioDspSpec) -> ClipAudioDspSpecDto {
    ClipAudioDspSpecDto {
        volume_keyframes: dsp
            .volume_keyframes
            .iter()
            .map(to_audio_volume_keyframe_dto)
            .collect(),
        eq: to_audio_eq_dto(&dsp.eq),
        compressor: to_audio_compressor_dto(&dsp.compressor),
        noise_reduction: to_audio_noise_reduction_dto(&dsp.noise_reduction),
        reverb: (!dsp.reverb.is_default()).then(|| to_audio_reverb_dto(&dsp.reverb)),
        echo: (!dsp.echo.is_default()).then(|| to_audio_echo_dto(&dsp.echo)),
        pan_keyframes: (!dsp.pan_keyframes.is_empty()).then(|| {
            dsp.pan_keyframes
                .iter()
                .map(to_audio_pan_keyframe_dto)
                .collect()
        }),
        pitch_semitones: (dsp.pitch_semitones.abs() > 1e-6).then_some(dsp.pitch_semitones),
        crossfade_in_ms: dsp.crossfade_in_ms,
        crossfade_out_ms: dsp.crossfade_out_ms,
    }
}

fn to_model3d_clip_spec_dto(spec: &Model3dClipSpec) -> Model3dClipSpecDto {
    Model3dClipSpecDto {
        position: spec.position,
        rotation_deg: spec.rotation_deg,
        scale: spec.scale,
        camera_position: spec.camera_position,
        camera_target: spec.camera_target,
        camera_fov_y_deg: spec.camera_fov_y_deg,
        camera_roll_deg: spec.camera_roll_deg,
        ambient_intensity: spec.ambient_intensity,
        key_light_direction: spec.key_light_direction,
        key_light_intensity: spec.key_light_intensity,
        key_light_color_hex: spec.key_light_color_hex.clone(),
        base_color_hex: spec.base_color_hex.clone(),
        metallic: spec.metallic,
        roughness: spec.roughness,
        supersample: spec.supersample,
        transform_keyframes: spec
            .transform_keyframes
            .iter()
            .map(|kf| Model3dTransformKeyframeDto {
                time_ms: kf.time_ms,
                position: kf.position,
                rotation_deg: kf.rotation_deg,
                scale: kf.scale,
                easing: to_easing_dto(kf.easing),
            })
            .collect(),
        camera_keyframes: spec
            .camera_keyframes
            .iter()
            .map(|kf| Model3dCameraKeyframeDto {
                time_ms: kf.time_ms,
                position: kf.position,
                target: kf.target,
                fov_y_deg: kf.fov_y_deg,
                roll_deg: kf.roll_deg,
                easing: to_easing_dto(kf.easing),
            })
            .collect(),
    }
}

fn to_clip_dto(
    clip: TimelineClip,
    blend_modes: &BTreeMap<String, TimelineBlendMode>,
    audio_dsp_map: &BTreeMap<String, ClipAudioDspSpec>,
    model3d_map: &BTreeMap<String, Model3dClipSpec>,
) -> TimelineClipDto {
    let blend_mode = blend_modes.get(&clip.id).copied().unwrap_or_default();
    let audio_dsp = audio_dsp_map
        .get(&clip.id)
        .filter(|spec| !spec.is_default())
        .map(to_clip_audio_dsp_dto);
    let model3d = model3d_map.get(&clip.id).map(to_model3d_clip_spec_dto);
    TimelineClipDto {
        id: clip.id,
        name: clip.name,
        source_path: clip.source_path,
        start_ms: clip.start_ms,
        duration_ms: clip.duration_ms,
        source_in_ms: clip.source_in_ms,
        transform: to_transform_dto(clip.transform),
        adjustment: to_clip_adjustment_dto(clip.adjustment),
        transition_in: clip.transition_in.map(to_transition_dto),
        keyframes: clip.keyframes.into_iter().map(to_keyframe_dto).collect(),
        effects: clip.effects.into_iter().map(to_effect_dto).collect(),
        volume_db: clip.volume_db,
        audio_gain_db: Some(clip.audio_gain_db),
        fade_in_ms: Some(clip.fade_in_ms),
        fade_out_ms: Some(clip.fade_out_ms),
        muted: clip.muted,
        blend_mode: Some(to_blend_mode_dto(blend_mode)),
        audio_dsp,
        model3d,
    }
}

fn from_ducking_dto(dto: DuckingRuleDto) -> DuckingRule {
    DuckingRule {
        id: dto.id,
        trigger_track_id: dto.trigger_track_id,
        target_track_id: dto.target_track_id,
        attenuation_db: dto.attenuation_db,
        attack_ms: dto.attack_ms,
        release_ms: dto.release_ms,
        enabled: dto.enabled,
    }
}

fn to_ducking_dto(rule: DuckingRule) -> DuckingRuleDto {
    DuckingRuleDto {
        id: rule.id,
        trigger_track_id: rule.trigger_track_id,
        target_track_id: rule.target_track_id,
        attenuation_db: rule.attenuation_db,
        attack_ms: rule.attack_ms,
        release_ms: rule.release_ms,
        enabled: rule.enabled,
    }
}

fn to_track_dto(
    track: TimelineTrack,
    blend_modes: &BTreeMap<String, TimelineBlendMode>,
    audio_dsp_map: &BTreeMap<String, ClipAudioDspSpec>,
    model3d_map: &BTreeMap<String, Model3dClipSpec>,
) -> TimelineTrackDto {
    TimelineTrackDto {
        id: track.id,
        name: track.name,
        kind: to_track_kind_dto(track.kind),
        muted: track.muted,
        solo: track.solo,
        visible: track.visible,
        volume_db: track.volume_db,
        gain_db: Some(track.gain_db),
        pan: Some(track.pan),
        clips: track
            .clips
            .into_iter()
            .map(|clip| to_clip_dto(clip, blend_modes, audio_dsp_map, model3d_map))
            .collect(),
        subtitle_cues: track
            .subtitle_cues
            .into_iter()
            .map(to_subtitle_cue_dto)
            .collect(),
        default_subtitle_style: track.default_subtitle_style.map(to_subtitle_style_dto),
    }
}

fn from_transition_style_dto(dto: TransitionStyleDto) -> TransitionStyle {
    match dto {
        TransitionStyleDto::CrossDissolve => TransitionStyle::CrossDissolve,
        TransitionStyleDto::DipBlack => TransitionStyle::DipBlack,
        TransitionStyleDto::WhiteFlash => TransitionStyle::WhiteFlash,
        TransitionStyleDto::WhipZoomIn => TransitionStyle::WhipZoomIn,
        TransitionStyleDto::WhipZoomOut => TransitionStyle::WhipZoomOut,
        TransitionStyleDto::Spin => TransitionStyle::Spin,
        TransitionStyleDto::BlurDissolve => TransitionStyle::BlurDissolve,
        TransitionStyleDto::LightLeak => TransitionStyle::LightLeak,
        TransitionStyleDto::GlitchRgb => TransitionStyle::GlitchRgb,
        TransitionStyleDto::FilmBurn => TransitionStyle::FilmBurn,
        TransitionStyleDto::AngledWipe => TransitionStyle::AngledWipe,
    }
}

fn to_transition_style_dto(style: TransitionStyle) -> TransitionStyleDto {
    match style {
        TransitionStyle::CrossDissolve => TransitionStyleDto::CrossDissolve,
        TransitionStyle::DipBlack => TransitionStyleDto::DipBlack,
        TransitionStyle::WhiteFlash => TransitionStyleDto::WhiteFlash,
        TransitionStyle::WhipZoomIn => TransitionStyleDto::WhipZoomIn,
        TransitionStyle::WhipZoomOut => TransitionStyleDto::WhipZoomOut,
        TransitionStyle::Spin => TransitionStyleDto::Spin,
        TransitionStyle::BlurDissolve => TransitionStyleDto::BlurDissolve,
        TransitionStyle::LightLeak => TransitionStyleDto::LightLeak,
        TransitionStyle::GlitchRgb => TransitionStyleDto::GlitchRgb,
        TransitionStyle::FilmBurn => TransitionStyleDto::FilmBurn,
        TransitionStyle::AngledWipe => TransitionStyleDto::AngledWipe,
    }
}

fn from_styled_transition_dto(dto: StyledTransitionSpecDto) -> StyledTransitionSpec {
    StyledTransitionSpec {
        clip_id: dto.clip_id,
        style: from_transition_style_dto(dto.style),
        duration_ms: dto.duration_ms,
        intensity: dto.intensity.unwrap_or(1.0),
        color_hex: dto.color_hex,
        angle_deg: dto.angle_deg,
    }
}

fn to_styled_transition_dto(spec: StyledTransitionSpec) -> StyledTransitionSpecDto {
    StyledTransitionSpecDto {
        clip_id: spec.clip_id,
        style: to_transition_style_dto(spec.style),
        duration_ms: spec.duration_ms,
        intensity: Some(spec.intensity),
        color_hex: spec.color_hex,
        angle_deg: spec.angle_deg,
    }
}

fn from_adjustment_clip_dto(dto: AdjustmentClipDto) -> AdjustmentClip {
    AdjustmentClip {
        id: dto.id,
        name: dto.name,
        start_ms: dto.start_ms,
        duration_ms: dto.duration_ms,
        enabled: dto.enabled.unwrap_or(true),
        color_adjustment: dto
            .color_adjustment
            .map_or_else(ClipColorAdjustment::default, from_clip_adjustment_dto),
        zoom: dto.zoom.unwrap_or(1.0),
        gaussian_blur_sigma: dto.gaussian_blur_sigma.unwrap_or(0.0),
        light_leak_intensity: dto.light_leak_intensity.unwrap_or(0.0),
        light_leak_color_hex: dto.light_leak_color_hex,
        rgb_glitch_px: dto.rgb_glitch_px.unwrap_or(0.0),
        vignette_intensity: dto.vignette_intensity.unwrap_or(0.0),
        flash_intensity: dto.flash_intensity.unwrap_or(0.0),
        flash_color_hex: dto.flash_color_hex,
        transition_style: dto.transition_style.map(from_transition_style_dto),
        target_track_ids: dto.target_track_ids.unwrap_or_default(),
        apply_below_track_id: dto
            .apply_below_track_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
    }
}

fn to_adjustment_clip_dto(adj: AdjustmentClip) -> AdjustmentClipDto {
    AdjustmentClipDto {
        id: adj.id,
        name: adj.name,
        start_ms: adj.start_ms,
        duration_ms: adj.duration_ms,
        enabled: Some(adj.enabled),
        color_adjustment: Some(to_clip_adjustment_dto(adj.color_adjustment)),
        zoom: Some(adj.zoom),
        gaussian_blur_sigma: Some(adj.gaussian_blur_sigma),
        light_leak_intensity: Some(adj.light_leak_intensity),
        light_leak_color_hex: adj.light_leak_color_hex,
        rgb_glitch_px: Some(adj.rgb_glitch_px),
        vignette_intensity: Some(adj.vignette_intensity),
        flash_intensity: Some(adj.flash_intensity),
        flash_color_hex: adj.flash_color_hex,
        transition_style: adj.transition_style.map(to_transition_style_dto),
        target_track_ids: (!adj.target_track_ids.is_empty()).then_some(adj.target_track_ids),
        apply_below_track_id: adj.apply_below_track_id,
    }
}

fn from_audio_split_edit_dto(dto: AudioSplitEditDto) -> AudioSplitEdit {
    AudioSplitEdit {
        clip_id: dto.clip_id,
        audio_lead_in_ms: dto.audio_lead_in_ms.unwrap_or(0),
        audio_trail_out_ms: dto.audio_trail_out_ms.unwrap_or(0),
        detached: dto.detached.unwrap_or(false),
        detached_start_ms: dto.detached_start_ms,
        detached_duration_ms: dto.detached_duration_ms,
        audio_source_path: dto.audio_source_path,
        audio_gain_db: dto.audio_gain_db.unwrap_or(0.0),
        fade_in_ms: dto.fade_in_ms.unwrap_or(0),
        fade_out_ms: dto.fade_out_ms.unwrap_or(0),
        muted: dto.muted.unwrap_or(false),
    }
}

fn to_audio_split_edit_dto(edit: AudioSplitEdit) -> AudioSplitEditDto {
    AudioSplitEditDto {
        clip_id: edit.clip_id,
        audio_lead_in_ms: Some(edit.audio_lead_in_ms),
        audio_trail_out_ms: Some(edit.audio_trail_out_ms),
        detached: Some(edit.detached),
        detached_start_ms: edit.detached_start_ms,
        detached_duration_ms: edit.detached_duration_ms,
        audio_source_path: edit.audio_source_path,
        audio_gain_db: Some(edit.audio_gain_db),
        fade_in_ms: Some(edit.fade_in_ms),
        fade_out_ms: Some(edit.fade_out_ms),
        muted: Some(edit.muted),
    }
}

fn from_speed_ramp_dto(dto: SpeedRampSpecDto) -> SpeedRampSpec {
    SpeedRampSpec::new(
        dto.clip_id,
        dto.segments
            .into_iter()
            .map(|seg| SpeedRampSegment::new(seg.start_ms, seg.end_ms, seg.speed))
            .collect(),
    )
}

fn to_speed_ramp_dto(ramp: SpeedRampSpec) -> SpeedRampSpecDto {
    SpeedRampSpecDto {
        clip_id: ramp.clip_id,
        segments: ramp
            .segments
            .into_iter()
            .map(|seg| SpeedRampSegmentDto {
                start_ms: seg.start_ms,
                end_ms: seg.end_ms,
                speed: seg.speed,
            })
            .collect(),
    }
}

fn from_timeline_marker_kind_dto(dto: TimelineMarkerKindDto) -> TimelineMarkerKind {
    match dto {
        TimelineMarkerKindDto::Manual => TimelineMarkerKind::Manual,
        TimelineMarkerKindDto::Beat => TimelineMarkerKind::Beat,
        TimelineMarkerKindDto::Section => TimelineMarkerKind::Section,
    }
}

fn to_timeline_marker_kind_dto(kind: TimelineMarkerKind) -> TimelineMarkerKindDto {
    match kind {
        TimelineMarkerKind::Manual => TimelineMarkerKindDto::Manual,
        TimelineMarkerKind::Beat => TimelineMarkerKindDto::Beat,
        TimelineMarkerKind::Section => TimelineMarkerKindDto::Section,
    }
}

fn from_timeline_marker_dto(dto: TimelineMarkerDto) -> TimelineMarker {
    TimelineMarker {
        id: dto.id,
        time_ms: dto.time_ms,
        label: dto.label,
        color_hex: dto.color_hex,
        kind: dto
            .kind
            .map_or(TimelineMarkerKind::Manual, from_timeline_marker_kind_dto),
        beat_in_bar: dto.beat_in_bar,
        bar_number: dto.bar_number,
    }
}

fn to_timeline_marker_dto(marker: TimelineMarker) -> TimelineMarkerDto {
    TimelineMarkerDto {
        id: marker.id,
        time_ms: marker.time_ms,
        label: marker.label,
        color_hex: marker.color_hex,
        kind: Some(to_timeline_marker_kind_dto(marker.kind)),
        beat_in_bar: marker.beat_in_bar,
        bar_number: marker.bar_number,
    }
}

pub(crate) fn to_timeline_snapshot_dto(seq: TimelineSequence) -> TimelineSnapshotDto {
    let total_duration_ms = seq.total_duration_ms();
    let audible_track_ids = seq.audible_track_ids(seq.active_mix_preset);
    let blend_modes = seq.clip_blend_modes;
    let audio_dsp_map = seq.clip_audio_dsp;
    let model3d_map = seq.clip_model3d;
    TimelineSnapshotDto {
        project_id: seq.project_id,
        width: seq.width,
        height: seq.height,
        fps: seq.fps,
        total_duration_ms,
        active_mix_preset: to_mix_preset_dto(seq.active_mix_preset),
        audible_track_ids,
        tracks: seq
            .tracks
            .into_iter()
            .map(|track| to_track_dto(track, &blend_modes, &audio_dsp_map, &model3d_map))
            .collect(),
        ducking_rules: seq.ducking_rules.into_iter().map(to_ducking_dto).collect(),
        adjustment_clips: Some(
            seq.adjustment_clips
                .into_iter()
                .map(to_adjustment_clip_dto)
                .collect(),
        ),
        audio_split_edits: Some(
            seq.audio_split_edits
                .into_iter()
                .map(to_audio_split_edit_dto)
                .collect(),
        ),
        speed_ramps: Some(seq.speed_ramps.into_iter().map(to_speed_ramp_dto).collect()),
        styled_transitions: Some(
            seq.styled_transitions
                .into_iter()
                .map(to_styled_transition_dto)
                .collect(),
        ),
        markers: Some(
            seq.markers
                .into_iter()
                .map(to_timeline_marker_dto)
                .collect(),
        ),
        revision: seq.revision,
    }
}

#[tauri::command]
#[specta::specta]
pub async fn inspect_preview_cache(
    state: State<'_, AppState>,
    input: InspectPreviewCacheInput,
) -> Result<PreviewCachePlanDto, AppError> {
    let core = Arc::clone(&state.core);
    let plan = run_blocking(move || {
        Ok(core.inspect_preview_cache(&input.project_id, input.preview_scale.as_deref())?)
    })
    .await?;
    Ok(to_preview_cache_plan_dto(plan))
}

#[tauri::command]
#[specta::specta]
pub async fn prepare_preview_cache(
    state: State<'_, AppState>,
    input: PreparePreviewCacheInput,
) -> Result<PreviewCachePlanDto, AppError> {
    let core = Arc::clone(&state.core);
    let plan = run_blocking(move || {
        Ok(core.prepare_preview_cache(
            &input.project_id,
            input.preview_scale.as_deref(),
            input.priority_ms,
        )?)
    })
    .await?;
    Ok(to_preview_cache_plan_dto(plan))
}

#[tauri::command]
#[specta::specta]
pub fn cancel_preview_cache(
    state: State<'_, AppState>,
    input: CancelPreviewCacheInput,
) -> Result<bool, AppError> {
    Ok(state.core.cancel_preview_cache(&input.project_id)?)
}

fn to_preview_cache_segment_state_dto(
    state: PreviewCacheSegmentState,
) -> PreviewCacheSegmentStateDto {
    match state {
        PreviewCacheSegmentState::Pending => PreviewCacheSegmentStateDto::Pending,
        PreviewCacheSegmentState::Rendering => PreviewCacheSegmentStateDto::Rendering,
        PreviewCacheSegmentState::Ready => PreviewCacheSegmentStateDto::Ready,
        PreviewCacheSegmentState::Error => PreviewCacheSegmentStateDto::Error,
    }
}

fn to_preview_cache_segment_status_dto(
    seg: PreviewCacheSegmentStatus,
) -> PreviewCacheSegmentStatusDto {
    PreviewCacheSegmentStatusDto {
        index: seg.index,
        start_ms: seg.start_ms,
        end_ms: seg.end_ms,
        hash: seg.hash,
        state: to_preview_cache_segment_state_dto(seg.state),
        media_url: seg.media_url,
    }
}

fn to_preview_cache_plan_dto(plan: PreviewCachePlan) -> PreviewCachePlanDto {
    PreviewCachePlanDto {
        project_id: plan.project_id,
        width: plan.width,
        height: plan.height,
        fps: plan.fps,
        segment_duration_ms: plan.segment_duration_ms,
        total_duration_ms: plan.total_duration_ms,
        ready_count: plan.ready_count,
        total_count: plan.total_count,
        segments: plan
            .segments
            .into_iter()
            .map(to_preview_cache_segment_status_dto)
            .collect(),
    }
}
