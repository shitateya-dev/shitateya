use std::sync::Arc;

use shitateya_core::app::{AppendMediaClipRequest, AppendMediaClipsOptions, ClipTrimPatch};
use shitateya_core::features::timeline::application::flows::TrackStatePatch;
use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, DuckingRule, EasingKind,
    EffectKind, EffectSpec, KeyframeProperty, KeyframeSpec, SubtitleAnimation, SubtitleCue,
    SubtitlePosition, SubtitleStyle, TimelineClip, TimelineSequence, TimelineTrack, TrackKind,
    TransitionKind, TransitionSpec, VideoExportSpec,
};
use tauri::State;

use crate::commands::photo::MEDIA_PROTOCOL_SCHEME;
use crate::commands::{run_blocking, AppState};
use crate::contracts::{
    AddClipEffectInput, AddClipInput, AddTrackInput, AppError, AppendMediaClipsInput,
    AudioMixPresetDto, ClipColorAdjustmentDto, ClipPlacementModeDto, ClipTransformDto,
    DuckingRuleDto, EasingKindDto, EffectKindDto, EffectSpecDto, ExportSubtitlesSrtInput,
    ExportVideoInput, ExportVideoResultDto, ImportSubtitlesSrtInput, KeyframePropertyDto,
    KeyframeSpecDto, MoveTimelineClipInput, RemoveClipEffectInput, RemoveClipKeyframeInput,
    RemoveSubtitleCueInput, RemoveTimelineClipInput, RenderTimelineFrameInput,
    SetAudioMixPresetInput, SetClipAudioMixInput, SetTrackAudioMixInput, SetTrackStateInput,
    SetTransitionInput, SplitTimelineClipInput, SplitTimelineClipResultDto, SubtitleAnimationDto,
    SubtitleCueDto, SubtitlePositionDto, SubtitleStyleDto, TimelineClipDto, TimelineFrameMetaDto,
    TimelineSnapshotDto, TimelineTrackDto, TrackKindDto, TransitionKindDto, TransitionSpecDto,
    TrimTimelineClipInput, UpdateClipAdjustmentInput, UpdateClipTransformInput,
    UpsertClipKeyframeInput, UpsertDuckingRuleInput, UpsertSubtitleCueInput,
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
    let seq = state.core.set_clip_audio_mix(
        &input.project_id,
        &input.clip_id,
        input.audio_gain_db,
        input.fade_in_ms,
        input.fade_out_ms,
        "gui",
    )?;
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
    let seq = state.core.add_timeline_clip(
        &input.project_id,
        &input.track_id,
        from_clip_dto(input.clip),
        mode,
        "gui",
    )?;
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

#[tauri::command]
#[specta::specta]
pub async fn export_video(
    state: State<'_, AppState>,
    input: ExportVideoInput,
) -> Result<ExportVideoResultDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let spec = VideoExportSpec {
            output_path: input.output_path,
            width: input.width,
            height: input.height,
            fps: input.fps,
            mix_preset: from_mix_preset_dto(input.mix_preset),
            include_subtitles: input.include_subtitles,
        };
        let outcome = core.export_video(&input.project_id, &spec)?;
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
        easing: match dto.easing {
            EasingKindDto::Linear => EasingKind::Linear,
            EasingKindDto::EaseIn => EasingKind::EaseIn,
            EasingKindDto::EaseOut => EasingKind::EaseOut,
            EasingKindDto::EaseInOut => EasingKind::EaseInOut,
        },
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
        easing: match kf.easing {
            EasingKind::Linear => EasingKindDto::Linear,
            EasingKind::EaseIn => EasingKindDto::EaseIn,
            EasingKind::EaseOut => EasingKindDto::EaseOut,
            EasingKind::EaseInOut => EasingKindDto::EaseInOut,
        },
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
            animation: match dto.style.animation {
                SubtitleAnimationDto::None => SubtitleAnimation::None,
                SubtitleAnimationDto::Fade => SubtitleAnimation::Fade,
                SubtitleAnimationDto::SlideUp => SubtitleAnimation::SlideUp,
                SubtitleAnimationDto::Pop => SubtitleAnimation::Pop,
            },
        },
    }
}

fn to_subtitle_cue_dto(cue: SubtitleCue) -> SubtitleCueDto {
    SubtitleCueDto {
        id: cue.id,
        start_ms: cue.start_ms,
        end_ms: cue.end_ms,
        text: cue.text,
        style: SubtitleStyleDto {
            font_family: cue.style.font_family,
            font_size: cue.style.font_size,
            color_hex: cue.style.color_hex,
            outline_color_hex: cue.style.outline_color_hex,
            outline_width: cue.style.outline_width,
            background_hex: cue.style.background_hex,
            background_opacity: cue.style.background_opacity,
            position: match cue.style.position {
                SubtitlePosition::Top => SubtitlePositionDto::Top,
                SubtitlePosition::Center => SubtitlePositionDto::Center,
                SubtitlePosition::Bottom => SubtitlePositionDto::Bottom,
            },
            offset_x: cue.style.offset_x,
            offset_y: cue.style.offset_y,
            animation: match cue.style.animation {
                SubtitleAnimation::None => SubtitleAnimationDto::None,
                SubtitleAnimation::Fade => SubtitleAnimationDto::Fade,
                SubtitleAnimation::SlideUp => SubtitleAnimationDto::SlideUp,
                SubtitleAnimation::Pop => SubtitleAnimationDto::Pop,
            },
        },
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
    }
}

fn to_clip_dto(clip: TimelineClip) -> TimelineClipDto {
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

fn to_track_dto(track: TimelineTrack) -> TimelineTrackDto {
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
        clips: track.clips.into_iter().map(to_clip_dto).collect(),
        subtitle_cues: track
            .subtitle_cues
            .into_iter()
            .map(to_subtitle_cue_dto)
            .collect(),
    }
}

fn to_timeline_snapshot_dto(seq: TimelineSequence) -> TimelineSnapshotDto {
    let total_duration_ms = seq.total_duration_ms();
    let audible_track_ids = seq.audible_track_ids(seq.active_mix_preset);
    TimelineSnapshotDto {
        project_id: seq.project_id,
        width: seq.width,
        height: seq.height,
        fps: seq.fps,
        total_duration_ms,
        active_mix_preset: to_mix_preset_dto(seq.active_mix_preset),
        audible_track_ids,
        tracks: seq.tracks.into_iter().map(to_track_dto).collect(),
        ducking_rules: seq.ducking_rules.into_iter().map(to_ducking_dto).collect(),
        revision: seq.revision,
    }
}
