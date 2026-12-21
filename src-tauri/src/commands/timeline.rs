use shitateya_core::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipTransform, DuckingRule, LyricsCue, TimelineClip,
    TimelineSequence, TimelineTrack, TrackKind, TransitionKind, TransitionSpec, VideoExportSpec,
};
use tauri::State;

use crate::commands::AppState;
use crate::contracts::{
    AddClipInput, AddTrackInput, AppError, AudioMixPresetDto, ClipColorAdjustmentDto,
    ClipTransformDto, DuckingRuleDto, ExportVideoInput, ExportVideoResultDto, LyricsCueDto,
    SetAudioMixPresetInput, SetTransitionInput, TimelineClipDto, TimelineSnapshotDto,
    TimelineTrackDto, TrackKindDto, TransitionKindDto, TransitionSpecDto,
    UpdateClipAdjustmentInput, UpdateClipTransformInput, UpsertDuckingRuleInput,
    UpsertLyricsCueInput,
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
pub fn add_timeline_clip(
    state: State<'_, AppState>,
    input: AddClipInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.add_timeline_clip(
        &input.project_id,
        &input.track_id,
        from_clip_dto(input.clip),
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
pub fn upsert_lyrics_cue(
    state: State<'_, AppState>,
    input: UpsertLyricsCueInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.upsert_lyrics_cue(
        &input.project_id,
        &input.track_id,
        LyricsCue {
            id: input.cue.id,
            start_ms: input.cue.start_ms,
            end_ms: input.cue.end_ms,
            text: input.cue.text,
        },
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn export_video(
    state: State<'_, AppState>,
    input: ExportVideoInput,
) -> Result<ExportVideoResultDto, AppError> {
    let spec = VideoExportSpec {
        output_path: input.output_path,
        width: input.width,
        height: input.height,
        fps: input.fps,
        mix_preset: from_mix_preset_dto(input.mix_preset),
        include_lyrics: input.include_lyrics,
    };
    let outcome = state.core.export_video(&input.project_id, &spec)?;
    Ok(ExportVideoResultDto {
        output_path: outcome.output_path,
        mix_preset: to_mix_preset_dto(outcome.mix_preset),
        duration_ms: outcome.duration_ms,
        audible_track_ids: outcome.audible_track_ids,
        ffmpeg_filter_summary: outcome.ffmpeg_filter_summary,
    })
}

fn from_track_kind_dto(dto: TrackKindDto) -> TrackKind {
    match dto {
        TrackKindDto::Video => TrackKind::Video,
        TrackKindDto::AudioBgm => TrackKind::AudioBgm,
        TrackKindDto::AudioAmbient => TrackKind::AudioAmbient,
        TrackKindDto::AudioSfx => TrackKind::AudioSfx,
        TrackKindDto::Lyrics => TrackKind::Lyrics,
    }
}

fn to_track_kind_dto(kind: TrackKind) -> TrackKindDto {
    match kind {
        TrackKind::Video => TrackKindDto::Video,
        TrackKind::AudioBgm => TrackKindDto::AudioBgm,
        TrackKind::AudioAmbient => TrackKindDto::AudioAmbient,
        TrackKind::AudioSfx => TrackKindDto::AudioSfx,
        TrackKind::Lyrics => TrackKindDto::Lyrics,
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

fn from_transform_dto(dto: ClipTransformDto) -> ClipTransform {
    ClipTransform {
        crop_x: dto.crop_x,
        crop_y: dto.crop_y,
        crop_width: dto.crop_width,
        crop_height: dto.crop_height,
        zoom: dto.zoom,
        pan_x: dto.pan_x,
        pan_y: dto.pan_y,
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
        volume_db: dto.volume_db,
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
        volume_db: clip.volume_db,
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
        volume_db: track.volume_db,
        clips: track.clips.into_iter().map(to_clip_dto).collect(),
        lyrics_cues: track
            .lyrics_cues
            .into_iter()
            .map(|cue| LyricsCueDto {
                id: cue.id,
                start_ms: cue.start_ms,
                end_ms: cue.end_ms,
                text: cue.text,
            })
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
