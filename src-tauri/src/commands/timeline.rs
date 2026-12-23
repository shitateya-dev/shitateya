use std::collections::BTreeMap;
use std::sync::Arc;

use shitateya_core::app::{AppendMediaClipRequest, AppendMediaClipsOptions, ClipTrimPatch};
use shitateya_core::features::timeline::application::flows::TrackStatePatch;
use shitateya_core::features::timeline::domain::{
    AdjustmentClip, AudioCompressorSpec, AudioEchoSpec, AudioEqSpec, AudioMixPreset,
    AudioNoiseReductionSpec, AudioPanKeyframe, AudioReverbSpec, AudioSplitEdit,
    AudioVolumeInterpolation, AudioVolumeKeyframe, BeatDetectionOptions, CameraMotionSampleSpec,
    ClipAdvancedColorSpec, ClipAudioDspSpec, ClipColorAdjustment, ClipDepthPlaneSpec,
    ClipKeyerSpec, ClipLutSpec, ClipMotionTrackSpec, ClipMotionTrackingSpec, ClipPlacementMode,
    ClipSceneSettingRefs, ClipStabilizationSpec, ClipTrackMatteSpec, ClipTransform,
    ClipTransformHierarchySpec, ColorCurvePoint, ColorCurvesSpec, ColorNodeGraphSpec,
    ColorNodeKind, ColorNodeTopology, ColorPipelineNode, CompoundClipDefinition,
    CompoundClipSelectionRef, CompoundInstanceMeta, CreateCompoundClipSpec, CustomLutEntry,
    DepthCameraKeyframe, DepthCameraSpec, DepthFocusKeyframe, DepthFocusMode, DuckingRule,
    DuplicateCompoundIndependentSpec, EasingKind, EffectKind, EffectSpec, ExportQuality,
    FilmGrainSize, FilmLookSpec, GapPolicy, HslQualifierGrade, HslQualifierSpec, HumRemovalMode,
    ImageSequenceClipSpec, KaraokeMode, KaraokeSubtitleSpec, KeyerMode, KeyframePatch,
    KeyframeProperty, KeyframeSpec, LoudnessPreset, LumaKeyMode, Model3dClipSpec,
    Model3dEnvironmentPreset, MotionTrackAnalysisOptions, MotionTrackAttachmentSpec,
    MotionTrackManualOverrideSpec, MotionTrackOverrideKeyframeSpec, MotionTrackOverrideMode,
    MotionTrackPinSpec, NestedClipPatch, ParticleDensityOverride, ParticleKind, ParticleLayer,
    ParticleLayerDepth, PlaceCompoundReferenceSpec, PngSequenceExportSpec, PowerWindowGrade,
    PowerWindowShape, PowerWindowSpec, PreviewCachePlan, PreviewCacheSegmentState,
    PreviewCacheSegmentStatus, RationalFps, SerialCustomGradeDelta, SpeedRampSegment,
    SpeedRampSpec, StabilizationAnalysisOptions, StabilizationMode, StabilizationSmoothingKernel,
    StyledTransitionSpec, SubtitleAnimation, SubtitleCue, SubtitlePosition, SubtitleStyle,
    TimelineBlendMode, TimelineClip, TimelineMarker, TimelineMarkerKind, TimelineSequence,
    TimelineTrack, TrackKind, TrackMatteMode, TrackPointSpec, TrackingFollowTargetKind,
    TrackingRegionSpec, TransitionKind, TransitionSpec, TransitionStyle, TrimPathAnchor,
    TrimPathLineCap, TrimPathLineJoin, TrimPathMarkerKind, TrimPathMarkerSpec, TrimPathOverlay,
    VideoAspectReframeMode, VideoEncodingSettings, VideoExportSpec, VideoVariantTargetSpec,
    VoiceCleanupSpec,
};
use tauri::{AppHandle, Emitter, State};

use crate::commands::photo::MEDIA_PROTOCOL_SCHEME;
use crate::commands::{run_blocking, AppState};
use crate::contracts::{
    AddClipEffectInput, AddClipInput, AddTimelineMarkerInput, AddTrackInput, AdjustmentClipDto,
    AnalyzeClipMotionTrackInput, AnalyzeClipStabilizationInput, AppError, AppendMediaClipsInput,
    AudioCompressorSpecDto, AudioEchoSpecDto, AudioEqSpecDto, AudioMixPresetDto,
    AudioNoiseReductionSpecDto, AudioPanKeyframeDto, AudioReverbSpecDto, AudioSplitEditDto,
    AudioVolumeInterpolationDto, AudioVolumeKeyframeDto, CameraMotionSampleSpecDto,
    CancelPreviewCacheInput, ClipAdvancedColorSpecDto, ClipAudioDspSpecDto, ClipColorAdjustmentDto,
    ClipDepthPlaneSpecDto, ClipKeyerSpecDto, ClipLutSpecDto, ClipMotionTrackSpecDto,
    ClipMotionTrackingSpecDto, ClipPlacementModeDto, ClipSceneSettingRefsDto,
    ClipStabilizationSpecDto, ClipTrackMatteSpecDto, ClipTransformDto, ColorCurvePointDto,
    ColorCurvesSpecDto, ColorNodeGraphSpecDto, ColorNodeKindDto, ColorNodeTopologyDto,
    ColorPipelineNodeDto, CompoundClipDefinitionDto, CompoundClipSelectionRefDto,
    CompoundInstanceMetaDto, CreateCompoundClipInput, CreateCompoundClipResultDto,
    CustomLutEntryDto, DecomposeCompoundClipInput, DecomposeCompoundClipResultDto,
    DeleteCustomLutInput, DepthCameraKeyframeDto, DepthCameraSpecDto, DepthFocusKeyframeDto,
    DepthFocusModeDto, DetectAudioBeatsInput, DetectAudioBeatsResultDto, DuckingRuleDto,
    DuplicateCompoundClipIndependentInput, DuplicateCompoundClipIndependentResultDto,
    EasingKindDto, EffectKindDto, EffectSpecDto, ExportProgressEventDto, ExportSubtitlesSrtInput,
    ExportTimelineInterchangeInput, ExportTimelineInterchangeResultDto,
    ExportTimelinePngSequenceInput, ExportTimelineVideoVariantsInput, ExportVideoInput,
    ExportVideoResultDto, ExportedVideoVariantResultDto, FilmGrainSizeDto, FilmLookSpecDto,
    HslQualifierGradeDto, HslQualifierSpecDto, HumRemovalModeDto, ImageSequenceClipSpecDto,
    ImageSequenceFrameEntryDto, ImageSequenceGapPolicyDto, ImportImageSequenceClipInput,
    ImportSubtitlesSrtInput, ImportTimelineInterchangeInput, ImportTimelineInterchangeResultDto,
    InspectPreviewCacheInput, InterchangeSummaryDto, KaraokeModeDto, KaraokeSubtitleSpecDto,
    KeyerModeDto, KeyframePropertyDto, KeyframeSpecDto, LumaKeyModeDto, Model3dCameraKeyframeDto,
    Model3dClipSpecDto, Model3dEnvironmentPresetDto, Model3dTransformKeyframeDto,
    MotionTrackAttachmentSpecDto, MotionTrackManualOverrideSpecDto,
    MotionTrackOverrideKeyframeSpecDto, MotionTrackOverrideModeDto, MotionTrackPinSpecDto,
    MoveTimelineClipInput, ParticleDensityOverrideDto, ParticleKindDto, ParticleLayerDepthDto,
    ParticleLayerDto, PlaceCompoundClipReferenceInput, PlaceCompoundClipReferenceResultDto,
    PngSequenceExportOutcomeDto, PowerWindowGradeDto, PowerWindowShapeDto, PowerWindowSpecDto,
    PreparePreviewCacheInput, PreviewCachePlanDto, PreviewCacheSegmentStateDto,
    PreviewCacheSegmentStatusDto, RemoveAdjustmentClipInput, RemoveAudioSplitEditInput,
    RemoveClipEffectInput, RemoveClipKeyframeInput, RemoveClipSpeedRampInput,
    RemoveParticleLayerInput, RemoveStyledTransitionInput, RemoveSubtitleCueInput,
    RemoveTimelineClipInput, RemoveTimelineMarkerInput, RemoveTrimPathInput,
    RenderTimelineFrameInput, ReplaceClipImageSequenceFrameInput, SerialCustomGradeDeltaDto,
    SetAudioMixPresetInput, SetAudioSplitEditInput, SetClipAdvancedColorInput, SetClipAnchorInput,
    SetClipAudioMixInput, SetClipBlendModeInput, SetClipDepthPlaneInput,
    SetClipImageSequenceGapPolicyInput, SetClipKeyerInput, SetClipMotionTrackingInput,
    SetClipParentInput, SetClipSceneSettingsInput, SetClipSpeedRampInput, SetClipTrackMatteInput,
    SetCompoundInstanceMetadataInput, SetDefaultKaraokeSubtitleInput, SetDepthCameraInput,
    SetStyledTransitionInput, SetSubtitleKaraokeInput, SetTrackAudioMixInput, SetTrackStateInput,
    SetTrackVoiceCleanupInput, SetTransitionInput, SnapToNearestMarkerInput,
    SnapToNearestMarkerResultDto, SpeedRampSegmentDto, SpeedRampSpecDto, SplitTimelineClipInput,
    SplitTimelineClipResultDto, StabilizationModeDto, StabilizationSmoothingKernelDto,
    StyledTransitionSpecDto, SubtitleAnimationDto, SubtitleCueDto, SubtitlePositionDto,
    SubtitleStyleDto, TimelineBlendModeDto, TimelineClipDto, TimelineFrameMetaDto,
    TimelineInterchangeFormatDto, TimelineMarkerDto, TimelineMarkerKindDto, TimelineSnapshotDto,
    TimelineTrackDto, TrackKindDto, TrackMatteModeDto, TrackPointSpecDto,
    TrackingFollowTargetKindDto, TrackingRegionSpecDto, TransitionKindDto, TransitionSpecDto,
    TransitionStyleDto, TrimPathAnchorDto, TrimPathLineCapDto, TrimPathLineJoinDto,
    TrimPathMarkerKindDto, TrimPathMarkerSpecDto, TrimPathOverlayDto, TrimTimelineClipInput,
    UnlinkCompoundClipInstanceInput, UnlinkCompoundClipInstanceResultDto,
    UpdateClipAdjustmentInput, UpdateClipKeyframeInput, UpdateClipTransformInput,
    UpdateCompoundNestedClipInput, UpsertAdjustmentClipInput, UpsertClipKeyframeInput,
    UpsertCompoundNestedSubtitleCueInput, UpsertCustomLutInput, UpsertDuckingRuleInput,
    UpsertParticleLayerInput, UpsertSubtitleCueInput, UpsertTrimPathInput,
    VideoAspectReframeModeDto, VideoVariantTargetSpecDto, VoiceCleanupSpecDto,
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
    let requested_anchor = match (input.clip.anchor_x, input.clip.anchor_y) {
        (Some(ax), Some(ay)) => Some((ax, ay)),
        (Some(ax), None) => Some((ax, 0.0)),
        (None, Some(ay)) => Some((0.0, ay)),
        (None, None) => None,
    };
    let requested_parent = input.clip.parent_clip_id.clone();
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
    if let Some((ax, ay)) = requested_anchor {
        if ax.abs() > 1e-6 || ay.abs() > 1e-6 {
            seq = state.core.set_clip_anchor(
                &input.project_id,
                &clip_id,
                ax,
                ay,
                false,
                None,
                "gui",
            )?;
        }
    }
    if let Some(parent_id) = requested_parent {
        if !parent_id.trim().is_empty() {
            seq = state.core.set_clip_parent(
                &input.project_id,
                &clip_id,
                Some(parent_id),
                false,
                0,
                "gui",
            )?;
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
    let seq = state.core.move_timeline_clip_with_frame(
        &input.project_id,
        &input.from_track_id,
        &input.clip_id,
        &input.to_track_id,
        input.target_start_ms,
        input.target_start_frame.map(u64::from),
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
            start_frame: input.start_frame.map(u64::from),
            duration_frames: input.duration_frames.map(u64::from),
            source_in_frame: input.source_in_frame.map(u64::from),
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
pub fn set_clip_anchor(
    state: State<'_, AppState>,
    input: SetClipAnchorInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.set_clip_anchor(
        &input.project_id,
        &input.clip_id,
        input.anchor_x,
        input.anchor_y,
        input.preserve_visual_position.unwrap_or(false),
        input.at_time_ms,
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn set_clip_parent(
    state: State<'_, AppState>,
    input: SetClipParentInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.set_clip_parent(
        &input.project_id,
        &input.clip_id,
        input.parent_clip_id,
        input.preserve_visual_pose.unwrap_or(true),
        input.at_time_ms.unwrap_or(0),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn set_clip_advanced_color(
    state: State<'_, AppState>,
    input: SetClipAdvancedColorInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.set_clip_advanced_color(
        &input.project_id,
        &input.clip_id,
        input.advanced_color.map(from_clip_advanced_color_dto),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn set_clip_keyer(
    state: State<'_, AppState>,
    input: SetClipKeyerInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.set_clip_keyer(
        &input.project_id,
        &input.clip_id,
        input.keyer.map(from_clip_keyer_dto),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn set_clip_track_matte(
    state: State<'_, AppState>,
    input: SetClipTrackMatteInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.set_clip_track_matte(
        &input.project_id,
        &input.clip_id,
        input.track_matte.map(from_clip_track_matte_dto),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

fn from_track_matte_mode_dto(mode: TrackMatteModeDto) -> TrackMatteMode {
    match mode {
        TrackMatteModeDto::Alpha => TrackMatteMode::Alpha,
        TrackMatteModeDto::AlphaInverted => TrackMatteMode::AlphaInverted,
        TrackMatteModeDto::Luma => TrackMatteMode::Luma,
        TrackMatteModeDto::LumaInverted => TrackMatteMode::LumaInverted,
    }
}

fn to_track_matte_mode_dto(mode: TrackMatteMode) -> TrackMatteModeDto {
    match mode {
        TrackMatteMode::Alpha => TrackMatteModeDto::Alpha,
        TrackMatteMode::AlphaInverted => TrackMatteModeDto::AlphaInverted,
        TrackMatteMode::Luma => TrackMatteModeDto::Luma,
        TrackMatteMode::LumaInverted => TrackMatteModeDto::LumaInverted,
    }
}

fn from_clip_track_matte_dto(dto: ClipTrackMatteSpecDto) -> ClipTrackMatteSpec {
    ClipTrackMatteSpec {
        matte_clip_id: dto.matte_clip_id,
        mode: from_track_matte_mode_dto(dto.mode),
        hide_matte_source: dto.hide_matte_source,
        feather_px: dto.feather_px,
        enabled: dto.enabled,
    }
}

fn to_clip_track_matte_dto(spec: ClipTrackMatteSpec) -> ClipTrackMatteSpecDto {
    ClipTrackMatteSpecDto {
        matte_clip_id: spec.matte_clip_id,
        mode: to_track_matte_mode_dto(spec.mode),
        hide_matte_source: spec.hide_matte_source,
        feather_px: spec.feather_px,
        enabled: spec.enabled,
    }
}

#[tauri::command]
#[specta::specta]
pub fn set_clip_motion_tracking(
    state: State<'_, AppState>,
    input: SetClipMotionTrackingInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.set_clip_motion_tracking(
        &input.project_id,
        &input.clip_id,
        input.motion_tracking.map(from_clip_motion_tracking_dto),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub async fn analyze_clip_stabilization(
    state: State<'_, AppState>,
    input: AnalyzeClipStabilizationInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let defaults = StabilizationAnalysisOptions::default();
        let options = StabilizationAnalysisOptions {
            mode: input
                .mode
                .map(from_stabilization_mode_dto)
                .unwrap_or(defaults.mode),
            smoothing_kernel: input
                .smoothing_kernel
                .map(from_stabilization_kernel_dto)
                .unwrap_or(defaults.smoothing_kernel),
            strength: input.strength.unwrap_or(defaults.strength),
            camera_lock: input.camera_lock.unwrap_or(defaults.camera_lock),
            auto_crop: input.auto_crop.unwrap_or(defaults.auto_crop),
            max_zoom: input.max_zoom.unwrap_or(defaults.max_zoom),
        };
        let (seq, _) =
            core.analyze_clip_stabilization(&input.project_id, &input.clip_id, &options, "gui")?;
        Ok(to_timeline_snapshot_dto(seq))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn analyze_clip_motion_track(
    state: State<'_, AppState>,
    input: AnalyzeClipMotionTrackInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let options = MotionTrackAnalysisOptions {
            region: TrackingRegionSpec {
                x: input.region.x,
                y: input.region.y,
                width: input.region.width,
                height: input.region.height,
            },
            ref_width: input.ref_width,
            ref_height: input.ref_height,
            search_radius: input.search_radius.unwrap_or(24),
            attachment: input.attachment.map(from_motion_track_attachment_dto),
        };
        let (seq, _) =
            core.analyze_clip_motion_track(&input.project_id, &input.clip_id, &options, "gui")?;
        Ok(to_timeline_snapshot_dto(seq))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub fn upsert_custom_lut(
    state: State<'_, AppState>,
    input: UpsertCustomLutInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.upsert_custom_lut(
        &input.project_id,
        CustomLutEntry {
            id: input.entry.id,
            title: input.entry.title,
            cube_text: input.entry.cube_text,
        },
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn delete_custom_lut(
    state: State<'_, AppState>,
    input: DeleteCustomLutInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state
        .core
        .delete_custom_lut(&input.project_id, &input.lut_id, "gui")?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn set_subtitle_karaoke(
    state: State<'_, AppState>,
    input: SetSubtitleKaraokeInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.set_subtitle_karaoke(
        &input.project_id,
        &input.track_id,
        &input.cue_id,
        input.karaoke.map(from_karaoke_subtitle_dto),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn set_default_karaoke_subtitle(
    state: State<'_, AppState>,
    input: SetDefaultKaraokeSubtitleInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.set_default_karaoke_subtitle(
        &input.project_id,
        input.karaoke.map(from_karaoke_subtitle_dto),
        input.apply_to_existing_cues.unwrap_or(false),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn set_track_voice_cleanup(
    state: State<'_, AppState>,
    input: SetTrackVoiceCleanupInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.set_track_voice_cleanup(
        &input.project_id,
        &input.track_id,
        input.voice_cleanup.map(from_voice_cleanup_dto),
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

fn to_interchange_format(
    dto: TimelineInterchangeFormatDto,
) -> shitateya_core::features::timeline::domain::TimelineInterchangeFormat {
    match dto {
        TimelineInterchangeFormatDto::Edl => {
            shitateya_core::features::timeline::domain::TimelineInterchangeFormat::Edl
        }
        TimelineInterchangeFormatDto::Fcpxml => {
            shitateya_core::features::timeline::domain::TimelineInterchangeFormat::Fcpxml
        }
    }
}

fn to_interchange_summary_dto(
    summary: shitateya_core::features::timeline::domain::InterchangeSummary,
) -> InterchangeSummaryDto {
    let format = match summary.format {
        shitateya_core::features::timeline::domain::TimelineInterchangeFormat::Edl => {
            TimelineInterchangeFormatDto::Edl
        }
        shitateya_core::features::timeline::domain::TimelineInterchangeFormat::Fcpxml => {
            TimelineInterchangeFormatDto::Fcpxml
        }
    };
    InterchangeSummaryDto {
        format,
        title: summary.title,
        fps_num: summary.fps.num,
        fps_den: summary.fps.den,
        drop_frame: summary.drop_frame,
        video_track_count: summary.video_track_count as u32,
        audio_track_count: summary.audio_track_count as u32,
        clip_count: summary.clip_count as u32,
        marker_count: summary.marker_count as u32,
        transition_count: summary.transition_count as u32,
        speed_modified_count: summary.speed_modified_count as u32,
        warnings: summary.warnings,
    }
}

#[tauri::command]
#[specta::specta]
pub fn export_timeline_interchange(
    state: State<'_, AppState>,
    input: ExportTimelineInterchangeInput,
) -> Result<ExportTimelineInterchangeResultDto, AppError> {
    let options = shitateya_core::features::timeline::domain::InterchangeExportOptions {
        title: input.title,
        include_audio: input.include_audio,
        include_markers: input.include_markers,
        start_timecode_frame: u64::from(input.start_timecode_frame),
    };
    let exported = state.core.export_timeline_interchange(
        &input.project_id,
        to_interchange_format(input.format),
        &options,
    )?;
    Ok(ExportTimelineInterchangeResultDto {
        content: exported.content,
        summary: to_interchange_summary_dto(exported.summary),
    })
}

#[tauri::command]
#[specta::specta]
pub fn import_timeline_interchange(
    state: State<'_, AppState>,
    input: ImportTimelineInterchangeInput,
) -> Result<ImportTimelineInterchangeResultDto, AppError> {
    let fallback_fps = match (input.fps_num, input.fps_den) {
        (Some(n), Some(d)) => Some(
            shitateya_core::features::timeline::domain::RationalFps::new(n, d)
                .map_err(|err| AppError::InvalidInput(err.to_string()))?,
        ),
        (Some(_), None) | (None, Some(_)) => {
            return Err(AppError::InvalidInput(
                "fps_num と fps_den は両方セットで指定してください".to_string(),
            ));
        }
        (None, None) => None,
    };
    let options = shitateya_core::features::timeline::domain::InterchangeImportOptions {
        replace_existing: input.replace_existing,
        fallback_fps,
        drop_frame: input.drop_frame,
    };
    let imported = state.core.import_timeline_interchange(
        &input.project_id,
        to_interchange_format(input.format),
        &input.content,
        &options,
        "gui",
    )?;
    Ok(ImportTimelineInterchangeResultDto {
        timeline: to_timeline_snapshot_dto(imported.sequence),
        summary: to_interchange_summary_dto(imported.summary),
    })
}

#[tauri::command]
#[specta::specta]
pub async fn render_timeline_frame(
    state: State<'_, AppState>,
    input: RenderTimelineFrameInput,
) -> Result<TimelineFrameMetaDto, AppError> {
    let core = Arc::clone(&state.core);
    run_blocking(move || {
        let frame = match input.frame_index {
            Some(frame_idx) => core.render_timeline_frame_at_index(
                &input.project_id,
                u64::from(frame_idx),
                input.max_width.or(Some(960)),
            )?,
            None => core.render_timeline_frame(
                &input.project_id,
                input.time_ms,
                input.max_width.or(Some(960)),
            )?,
        };
        let byte_size = u32::try_from(frame.bytes.len()).unwrap_or(u32::MAX);
        let frame_index_u32 = u32::try_from(frame.frame_index).ok();
        let media_uri = match frame_index_u32 {
            Some(idx) => format!(
                "{MEDIA_PROTOCOL_SCHEME}://localhost/timeline-frame/{}?frameIndex={idx}&timeMs={}&rev={}",
                frame.project_id, frame.time_ms, frame.revision
            ),
            None => format!(
                "{MEDIA_PROTOCOL_SCHEME}://localhost/timeline-frame/{}?timeMs={}&rev={}",
                frame.project_id, frame.time_ms, frame.revision
            ),
        };
        Ok(TimelineFrameMetaDto {
            media_uri,
            project_id: frame.project_id,
            revision: frame.revision,
            time_ms: frame.time_ms,
            frame_index: frame_index_u32,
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
        let outcome = if let Some(reframe_mode) = input.reframe_mode {
            let target = VideoVariantTargetSpec {
                id: "single_export".to_string(),
                label: format!("{}x{}", spec.width, spec.height),
                width: spec.width,
                height: spec.height,
                reframe_mode: from_reframe_mode_dto(reframe_mode),
                output_suffix: String::new(),
                subtitle_safe_reflow: input.subtitle_safe_reflow.unwrap_or(true),
            };
            core.export_video_reframed_with_encoding_and_progress(
                &project_id,
                &spec,
                &target,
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
            )?
        } else {
            core.export_video_with_encoding_and_progress(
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
            )?
        };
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
pub async fn export_timeline_video_variants(
    app_handle: AppHandle,
    state: State<'_, AppState>,
    input: ExportTimelineVideoVariantsInput,
) -> Result<Vec<ExportedVideoVariantResultDto>, AppError> {
    let core = Arc::clone(&state.core);
    let project_id = input.project_id.clone();
    run_blocking(move || {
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
        let variants: Vec<VideoVariantTargetSpec> = input
            .variants
            .into_iter()
            .map(from_video_variant_target_dto)
            .collect();
        let outcomes = core.export_timeline_video_variants_with_progress(
            &project_id,
            &input.output_dir,
            &input.base_name,
            input.fps,
            from_mix_preset_dto(input.mix_preset),
            input.include_subtitles,
            &variants,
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
        Ok(outcomes
            .into_iter()
            .map(|item| ExportedVideoVariantResultDto {
                variant_id: item.variant_id,
                label: item.label,
                width: item.width,
                height: item.height,
                output_path: item.output_path,
                duration_ms: item.duration_ms,
                file_size_bytes: item.file_size_bytes as f64,
            })
            .collect())
    })
    .await
}

fn from_reframe_mode_dto(dto: VideoAspectReframeModeDto) -> VideoAspectReframeMode {
    match dto {
        VideoAspectReframeModeDto::CoverCrop => VideoAspectReframeMode::CoverCrop,
        VideoAspectReframeModeDto::BlurFill => VideoAspectReframeMode::BlurFill,
        VideoAspectReframeModeDto::ContainLetterbox => VideoAspectReframeMode::ContainLetterbox,
    }
}

fn from_video_variant_target_dto(dto: VideoVariantTargetSpecDto) -> VideoVariantTargetSpec {
    VideoVariantTargetSpec {
        id: dto.id,
        label: dto.label,
        width: dto.width,
        height: dto.height,
        reframe_mode: from_reframe_mode_dto(dto.reframe_mode),
        output_suffix: dto.output_suffix,
        subtitle_safe_reflow: dto.subtitle_safe_reflow,
    }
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
pub fn upsert_trim_path(
    state: State<'_, AppState>,
    input: UpsertTrimPathInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.upsert_trim_path(
        &input.project_id,
        from_trim_path_overlay_dto(input.trim_path),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn remove_trim_path(
    state: State<'_, AppState>,
    input: RemoveTrimPathInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state
        .core
        .remove_trim_path(&input.project_id, &input.trim_path_id, "gui")?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn upsert_particle_layer(
    state: State<'_, AppState>,
    input: UpsertParticleLayerInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.upsert_particle_layer(
        &input.project_id,
        from_particle_layer_dto(input.particle_layer),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn remove_particle_layer(
    state: State<'_, AppState>,
    input: RemoveParticleLayerInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq =
        state
            .core
            .remove_particle_layer(&input.project_id, &input.particle_layer_id, "gui")?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn set_depth_camera(
    state: State<'_, AppState>,
    input: SetDepthCameraInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.set_depth_camera(
        &input.project_id,
        input.depth_camera.map(from_depth_camera_spec_dto),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn set_clip_depth_plane(
    state: State<'_, AppState>,
    input: SetClipDepthPlaneInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.set_clip_depth_plane(
        &input.project_id,
        &input.clip_id,
        input.depth_plane.map(from_clip_depth_plane_spec_dto),
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn import_image_sequence_clip(
    state: State<'_, AppState>,
    input: ImportImageSequenceClipInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let gap_policy = from_image_sequence_gap_policy_dto(input.gap_policy.unwrap_or_default());
    let placement_mode = input
        .placement_mode
        .map(from_placement_mode_dto)
        .unwrap_or(ClipPlacementMode::Exact);
    let transform = input.transform.map(from_transform_dto);
    let start_frame = u64::from(input.start_frame.unwrap_or(0));
    let seq = if let Some(dir_path) = input.dir_path.filter(|p| !p.trim().is_empty()) {
        state.core.import_image_sequence_clip_from_dir(
            &input.project_id,
            &input.track_id,
            input.clip_id,
            input.name,
            &dir_path,
            gap_policy,
            input.substitute_path,
            start_frame,
            placement_mode,
            transform,
            "gui",
        )?
    } else {
        let paths = input.paths.unwrap_or_default();
        state.core.import_image_sequence_clip_from_paths(
            &input.project_id,
            &input.track_id,
            input.clip_id,
            input.name,
            &paths,
            gap_policy,
            input.substitute_path,
            start_frame,
            placement_mode,
            transform,
            "gui",
        )?
    };
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn set_clip_image_sequence_gap_policy(
    state: State<'_, AppState>,
    input: SetClipImageSequenceGapPolicyInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.set_clip_image_sequence_gap_policy(
        &input.project_id,
        &input.clip_id,
        from_image_sequence_gap_policy_dto(input.gap_policy),
        input.substitute_path,
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn replace_clip_image_sequence_frame(
    state: State<'_, AppState>,
    input: ReplaceClipImageSequenceFrameInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let seq = state.core.replace_clip_image_sequence_frame(
        &input.project_id,
        &input.clip_id,
        u64::from(input.frame_number),
        input.new_path,
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub async fn export_timeline_png_sequence(
    state: State<'_, AppState>,
    input: ExportTimelinePngSequenceInput,
) -> Result<PngSequenceExportOutcomeDto, AppError> {
    let core = Arc::clone(&state.core);
    let spec = PngSequenceExportSpec {
        output_dir: input.output_dir,
        prefix: input.prefix.unwrap_or_else(|| "frame_".to_string()),
        start_number: u64::from(input.start_number.unwrap_or(1)),
        pad_width: input.pad_width.unwrap_or(4) as usize,
        width: input.width,
        height: input.height,
        start_frame: input.start_frame.map(u64::from),
        end_frame: input.end_frame.map(u64::from),
        transparent_background: input.transparent_background.unwrap_or(true),
        background_hex: input.background_hex,
    };
    let project_id = input.project_id;
    let outcome =
        run_blocking(move || Ok(core.export_timeline_png_sequence(&project_id, &spec)?)).await?;
    Ok(PngSequenceExportOutcomeDto {
        output_dir: outcome.output_dir,
        width: outcome.width,
        height: outcome.height,
        fps: outcome.fps,
        start_number: outcome.start_number.min(u64::from(u32::MAX)) as u32,
        frame_count: outcome.frame_count.min(u64::from(u32::MAX)) as u32,
        exported_paths: outcome.exported_paths,
    })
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
        EasingKindDto::Hold => EasingKind::Hold,
        EasingKindDto::CubicBezier { x1, y1, x2, y2 } => EasingKind::CubicBezier { x1, y1, x2, y2 },
    }
}

fn to_easing_dto(easing: EasingKind) -> EasingKindDto {
    match easing {
        EasingKind::Linear => EasingKindDto::Linear,
        EasingKind::EaseIn => EasingKindDto::EaseIn,
        EasingKind::EaseOut => EasingKindDto::EaseOut,
        EasingKind::EaseInOut => EasingKindDto::EaseInOut,
        EasingKind::Hold => EasingKindDto::Hold,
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
            KeyframePropertyDto::BlurRadius => KeyframeProperty::BlurRadius,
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
            KeyframeProperty::BlurRadius => KeyframePropertyDto::BlurRadius,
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
                SubtitleAnimationDto::Typewriter => SubtitleAnimation::Typewriter,
            },
            typewriter_reveal_ms: dto.style.typewriter_reveal_ms,
        },
        karaoke: dto.karaoke.map(from_karaoke_subtitle_dto),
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
            SubtitleAnimation::Typewriter => SubtitleAnimationDto::Typewriter,
        },
        typewriter_reveal_ms: style.typewriter_reveal_ms,
    }
}

fn to_subtitle_cue_dto(cue: SubtitleCue) -> SubtitleCueDto {
    SubtitleCueDto {
        id: cue.id,
        start_ms: cue.start_ms,
        end_ms: cue.end_ms,
        text: cue.text,
        style: to_subtitle_style_dto(cue.style),
        karaoke: cue.karaoke.map(to_karaoke_subtitle_dto),
    }
}

fn from_karaoke_subtitle_dto(dto: KaraokeSubtitleSpecDto) -> KaraokeSubtitleSpec {
    KaraokeSubtitleSpec {
        preset_id: dto.preset_id,
        karaoke_mode: match dto.karaoke_mode {
            KaraokeModeDto::Off => KaraokeMode::Off,
            KaraokeModeDto::Word => KaraokeMode::Word,
            KaraokeModeDto::Char => KaraokeMode::Char,
            KaraokeModeDto::Sweep => KaraokeMode::Sweep,
        },
        active_highlight_color: dto.active_highlight_color,
        active_pill_color: dto.active_pill_color,
        active_pill_opacity: dto.active_pill_opacity,
        active_scale: dto.active_scale,
        active_glow_color: dto.active_glow_color,
        passed_color: dto.passed_color,
        unreached_opacity: dto.unreached_opacity,
        font_weight: dto.font_weight,
        letter_spacing_em: dto.letter_spacing_em,
        box_border_color: dto.box_border_color,
        box_border_radius_px: dto.box_border_radius_px,
        custom_token_weights: dto.custom_token_weights,
    }
}

fn to_karaoke_subtitle_dto(spec: KaraokeSubtitleSpec) -> KaraokeSubtitleSpecDto {
    KaraokeSubtitleSpecDto {
        preset_id: spec.preset_id,
        karaoke_mode: match spec.karaoke_mode {
            KaraokeMode::Off => KaraokeModeDto::Off,
            KaraokeMode::Word => KaraokeModeDto::Word,
            KaraokeMode::Char => KaraokeModeDto::Char,
            KaraokeMode::Sweep => KaraokeModeDto::Sweep,
        },
        active_highlight_color: spec.active_highlight_color,
        active_pill_color: spec.active_pill_color,
        active_pill_opacity: spec.active_pill_opacity,
        active_scale: spec.active_scale,
        active_glow_color: spec.active_glow_color,
        passed_color: spec.passed_color,
        unreached_opacity: spec.unreached_opacity,
        font_weight: spec.font_weight,
        letter_spacing_em: spec.letter_spacing_em,
        box_border_color: spec.box_border_color,
        box_border_radius_px: spec.box_border_radius_px,
        custom_token_weights: spec.custom_token_weights,
    }
}

fn from_clip_advanced_color_dto(dto: ClipAdvancedColorSpecDto) -> ClipAdvancedColorSpec {
    ClipAdvancedColorSpec {
        film_look: dto.film_look.map(|fl| FilmLookSpec {
            enabled: fl.enabled,
            preset_id: fl.preset_id,
            halation_strength: fl.halation_strength,
            halation_threshold: fl.halation_threshold,
            halation_spread: fl.halation_spread,
            halation_hue_shift: fl.halation_hue_shift,
            bloom_strength: fl.bloom_strength,
            bloom_radius: fl.bloom_radius,
            grain_amount: fl.grain_amount,
            grain_size: match fl.grain_size {
                FilmGrainSizeDto::Gauge35mm => FilmGrainSize::Gauge35mm,
                FilmGrainSizeDto::Gauge16mm => FilmGrainSize::Gauge16mm,
                FilmGrainSizeDto::Gauge8mm => FilmGrainSize::Gauge8mm,
            },
            warmth: fl.warmth,
            shadow_fade: fl.shadow_fade,
            vignette: fl.vignette,
            split_tone: fl.split_tone.unwrap_or(0.0),
            monochrome: fl.monochrome.unwrap_or(false),
        }),
        node_graph: dto.node_graph.map(|g| ColorNodeGraphSpec {
            version: g.version,
            topology: match g.topology {
                ColorNodeTopologyDto::Serial => ColorNodeTopology::Serial,
                ColorNodeTopologyDto::Parallel => ColorNodeTopology::Parallel,
            },
            nodes: g
                .nodes
                .into_iter()
                .map(|n| ColorPipelineNode {
                    id: n.id,
                    kind: match n.kind {
                        ColorNodeKindDto::Primary => ColorNodeKind::Primary,
                        ColorNodeKindDto::HslQualifier => ColorNodeKind::HslQualifier,
                        ColorNodeKindDto::PowerWindow => ColorNodeKind::PowerWindow,
                        ColorNodeKindDto::LutFilm => ColorNodeKind::LutFilm,
                        ColorNodeKindDto::SerialCustom => ColorNodeKind::SerialCustom,
                    },
                    label: n.label,
                    bypassed: n.bypassed,
                    removable: n.removable,
                    grade_delta: n.grade_delta.map(|d| SerialCustomGradeDelta {
                        exposure: d.exposure,
                        contrast: d.contrast,
                        saturation: d.saturation,
                        temperature: d.temperature,
                        tint: d.tint,
                    }),
                    role_hint: n.role_hint,
                })
                .collect(),
            selected_node_id: g.selected_node_id,
            active_template_id: g.active_template_id,
        }),
        hsl_qualifier: dto.hsl_qualifier.map(|h| HslQualifierSpec {
            enabled: h.enabled,
            hue_center_deg: h.hue_center_deg,
            hue_width_deg: h.hue_width_deg,
            hue_softness_deg: h.hue_softness_deg,
            sat_min: h.sat_min,
            sat_max: h.sat_max,
            sat_softness: h.sat_softness,
            lum_min: h.lum_min,
            lum_max: h.lum_max,
            lum_softness: h.lum_softness,
            invert: h.invert,
            show_matte_overlay: h.show_matte_overlay,
            grade: HslQualifierGrade {
                hue_shift_deg: h.grade.hue_shift_deg,
                saturation: h.grade.saturation,
                exposure: h.grade.exposure,
                temperature: h.grade.temperature,
            },
        }),
        color_curves: dto.color_curves.map(|c| ColorCurvesSpec {
            enabled: c.enabled,
            preset_id: c.preset_id,
            hue_vs_hue: c
                .hue_vs_hue
                .into_iter()
                .map(|p| ColorCurvePoint { x: p.x, y: p.y })
                .collect(),
            hue_vs_sat: c
                .hue_vs_sat
                .into_iter()
                .map(|p| ColorCurvePoint { x: p.x, y: p.y })
                .collect(),
            hue_vs_lum: c
                .hue_vs_lum
                .into_iter()
                .map(|p| ColorCurvePoint { x: p.x, y: p.y })
                .collect(),
            lum_vs_sat: c
                .lum_vs_sat
                .into_iter()
                .map(|p| ColorCurvePoint { x: p.x, y: p.y })
                .collect(),
        }),
        power_window: dto.power_window.map(|pw| PowerWindowSpec {
            enabled: pw.enabled,
            shape: match pw.shape {
                PowerWindowShapeDto::Oval => PowerWindowShape::Oval,
                PowerWindowShapeDto::Rectangle => PowerWindowShape::Rectangle,
                PowerWindowShapeDto::Linear => PowerWindowShape::Linear,
            },
            center_x: pw.center_x,
            center_y: pw.center_y,
            radius_x: pw.radius_x,
            radius_y: pw.radius_y,
            rotation_deg: pw.rotation_deg,
            feather: pw.feather,
            invert: pw.invert,
            show_mask_overlay: pw.show_mask_overlay,
            grade: PowerWindowGrade {
                exposure: pw.grade.exposure,
                contrast: pw.grade.contrast,
                saturation: pw.grade.saturation,
                temperature: pw.grade.temperature,
            },
        }),
        lut: dto.lut.map(|l| ClipLutSpec {
            selected_lut_id: l.selected_lut_id,
            intensity: l.intensity,
            bypassed: l.bypassed,
        }),
    }
}

fn to_clip_advanced_color_dto(spec: &ClipAdvancedColorSpec) -> ClipAdvancedColorSpecDto {
    ClipAdvancedColorSpecDto {
        film_look: spec.film_look.as_ref().map(|fl| FilmLookSpecDto {
            enabled: fl.enabled,
            preset_id: fl.preset_id.clone(),
            halation_strength: fl.halation_strength,
            halation_threshold: fl.halation_threshold,
            halation_spread: fl.halation_spread,
            halation_hue_shift: fl.halation_hue_shift,
            bloom_strength: fl.bloom_strength,
            bloom_radius: fl.bloom_radius,
            grain_amount: fl.grain_amount,
            grain_size: match fl.grain_size {
                FilmGrainSize::Gauge35mm => FilmGrainSizeDto::Gauge35mm,
                FilmGrainSize::Gauge16mm => FilmGrainSizeDto::Gauge16mm,
                FilmGrainSize::Gauge8mm => FilmGrainSizeDto::Gauge8mm,
            },
            warmth: fl.warmth,
            shadow_fade: fl.shadow_fade,
            vignette: fl.vignette,
            split_tone: Some(fl.split_tone),
            monochrome: Some(fl.monochrome),
        }),
        node_graph: spec.node_graph.as_ref().map(|g| ColorNodeGraphSpecDto {
            version: g.version,
            topology: match g.topology {
                ColorNodeTopology::Serial => ColorNodeTopologyDto::Serial,
                ColorNodeTopology::Parallel => ColorNodeTopologyDto::Parallel,
            },
            nodes: g
                .nodes
                .iter()
                .map(|n| ColorPipelineNodeDto {
                    id: n.id.clone(),
                    kind: match n.kind {
                        ColorNodeKind::Primary => ColorNodeKindDto::Primary,
                        ColorNodeKind::HslQualifier => ColorNodeKindDto::HslQualifier,
                        ColorNodeKind::PowerWindow => ColorNodeKindDto::PowerWindow,
                        ColorNodeKind::LutFilm => ColorNodeKindDto::LutFilm,
                        ColorNodeKind::SerialCustom => ColorNodeKindDto::SerialCustom,
                    },
                    label: n.label.clone(),
                    bypassed: n.bypassed,
                    removable: n.removable,
                    grade_delta: n.grade_delta.as_ref().map(|d| SerialCustomGradeDeltaDto {
                        exposure: d.exposure,
                        contrast: d.contrast,
                        saturation: d.saturation,
                        temperature: d.temperature,
                        tint: d.tint,
                    }),
                    role_hint: n.role_hint.clone(),
                })
                .collect(),
            selected_node_id: g.selected_node_id.clone(),
            active_template_id: g.active_template_id.clone(),
        }),
        hsl_qualifier: spec.hsl_qualifier.as_ref().map(|h| HslQualifierSpecDto {
            enabled: h.enabled,
            hue_center_deg: h.hue_center_deg,
            hue_width_deg: h.hue_width_deg,
            hue_softness_deg: h.hue_softness_deg,
            sat_min: h.sat_min,
            sat_max: h.sat_max,
            sat_softness: h.sat_softness,
            lum_min: h.lum_min,
            lum_max: h.lum_max,
            lum_softness: h.lum_softness,
            invert: h.invert,
            show_matte_overlay: h.show_matte_overlay,
            grade: HslQualifierGradeDto {
                hue_shift_deg: h.grade.hue_shift_deg,
                saturation: h.grade.saturation,
                exposure: h.grade.exposure,
                temperature: h.grade.temperature,
            },
        }),
        color_curves: spec.color_curves.as_ref().map(|c| ColorCurvesSpecDto {
            enabled: c.enabled,
            preset_id: c.preset_id.clone(),
            hue_vs_hue: c
                .hue_vs_hue
                .iter()
                .map(|p| ColorCurvePointDto { x: p.x, y: p.y })
                .collect(),
            hue_vs_sat: c
                .hue_vs_sat
                .iter()
                .map(|p| ColorCurvePointDto { x: p.x, y: p.y })
                .collect(),
            hue_vs_lum: c
                .hue_vs_lum
                .iter()
                .map(|p| ColorCurvePointDto { x: p.x, y: p.y })
                .collect(),
            lum_vs_sat: c
                .lum_vs_sat
                .iter()
                .map(|p| ColorCurvePointDto { x: p.x, y: p.y })
                .collect(),
        }),
        power_window: spec.power_window.as_ref().map(|pw| PowerWindowSpecDto {
            enabled: pw.enabled,
            shape: match pw.shape {
                PowerWindowShape::Oval => PowerWindowShapeDto::Oval,
                PowerWindowShape::Rectangle => PowerWindowShapeDto::Rectangle,
                PowerWindowShape::Linear => PowerWindowShapeDto::Linear,
            },
            center_x: pw.center_x,
            center_y: pw.center_y,
            radius_x: pw.radius_x,
            radius_y: pw.radius_y,
            rotation_deg: pw.rotation_deg,
            feather: pw.feather,
            invert: pw.invert,
            show_mask_overlay: pw.show_mask_overlay,
            grade: PowerWindowGradeDto {
                exposure: pw.grade.exposure,
                contrast: pw.grade.contrast,
                saturation: pw.grade.saturation,
                temperature: pw.grade.temperature,
            },
        }),
        lut: spec.lut.as_ref().map(|l| ClipLutSpecDto {
            selected_lut_id: l.selected_lut_id.clone(),
            intensity: l.intensity,
            bypassed: l.bypassed,
        }),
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
        start_frame: dto.start_frame.map(u64::from),
        duration_frames: dto.duration_frames.map(u64::from),
        source_in_frame: dto.source_in_frame.map(u64::from),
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
        environment_preset: match spec.environment_preset {
            Model3dEnvironmentPreset::None => Model3dEnvironmentPresetDto::None,
            Model3dEnvironmentPreset::StudioSoftbox => Model3dEnvironmentPresetDto::StudioSoftbox,
            Model3dEnvironmentPreset::WarmSunset => Model3dEnvironmentPresetDto::WarmSunset,
            Model3dEnvironmentPreset::CyberNeon => Model3dEnvironmentPresetDto::CyberNeon,
            Model3dEnvironmentPreset::NaturalDaylight => {
                Model3dEnvironmentPresetDto::NaturalDaylight
            }
        },
        environment_intensity: spec.environment_intensity,
        rim_light_intensity: spec.rim_light_intensity,
        ground_shadow_enabled: spec.ground_shadow_enabled,
        ground_shadow_opacity: spec.ground_shadow_opacity,
        ground_shadow_softness: spec.ground_shadow_softness,
        dof_enabled: spec.dof_enabled,
        dof_focus_distance: spec.dof_focus_distance,
        dof_focus_range: spec.dof_focus_range,
        dof_blur_radius: spec.dof_blur_radius,
        dof_auto_focus_subject: spec.dof_auto_focus_subject,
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
                hold: kf.hold,
            })
            .collect(),
    }
}

fn from_clip_keyer_dto(dto: ClipKeyerSpecDto) -> ClipKeyerSpec {
    ClipKeyerSpec {
        enabled: dto.enabled,
        mode: match dto.mode {
            KeyerModeDto::Chroma => KeyerMode::Chroma,
            KeyerModeDto::Luma => KeyerMode::Luma,
        },
        key_color: dto.key_color,
        similarity: dto.similarity,
        smoothness: dto.smoothness,
        spill_suppression: dto.spill_suppression,
        luma_mode: match dto.luma_mode {
            LumaKeyModeDto::Black => LumaKeyMode::Black,
            LumaKeyModeDto::White => LumaKeyMode::White,
            LumaKeyModeDto::Band => LumaKeyMode::Band,
        },
        luma_min: dto.luma_min,
        luma_max: dto.luma_max,
        luma_softness: dto.luma_softness,
        invert: dto.invert,
        edge_choke: dto.edge_choke,
        edge_feather: dto.edge_feather,
        bypassed: dto.bypassed,
    }
}

fn to_clip_keyer_dto(spec: &ClipKeyerSpec) -> ClipKeyerSpecDto {
    ClipKeyerSpecDto {
        enabled: spec.enabled,
        mode: match spec.mode {
            KeyerMode::Chroma => KeyerModeDto::Chroma,
            KeyerMode::Luma => KeyerModeDto::Luma,
        },
        key_color: spec.key_color,
        similarity: spec.similarity,
        smoothness: spec.smoothness,
        spill_suppression: spec.spill_suppression,
        luma_mode: match spec.luma_mode {
            LumaKeyMode::Black => LumaKeyModeDto::Black,
            LumaKeyMode::White => LumaKeyModeDto::White,
            LumaKeyMode::Band => LumaKeyModeDto::Band,
        },
        luma_min: spec.luma_min,
        luma_max: spec.luma_max,
        luma_softness: spec.luma_softness,
        invert: spec.invert,
        edge_choke: spec.edge_choke,
        edge_feather: spec.edge_feather,
        bypassed: spec.bypassed,
    }
}

fn from_stabilization_mode_dto(dto: StabilizationModeDto) -> StabilizationMode {
    match dto {
        StabilizationModeDto::Perspective => StabilizationMode::Perspective,
        StabilizationModeDto::Translation => StabilizationMode::Translation,
        StabilizationModeDto::CameraLock => StabilizationMode::CameraLock,
    }
}

fn to_stabilization_mode_dto(mode: StabilizationMode) -> StabilizationModeDto {
    match mode {
        StabilizationMode::Perspective => StabilizationModeDto::Perspective,
        StabilizationMode::Translation => StabilizationModeDto::Translation,
        StabilizationMode::CameraLock => StabilizationModeDto::CameraLock,
    }
}

fn from_stabilization_kernel_dto(
    dto: StabilizationSmoothingKernelDto,
) -> StabilizationSmoothingKernel {
    match dto {
        StabilizationSmoothingKernelDto::Gaussian => StabilizationSmoothingKernel::Gaussian,
        StabilizationSmoothingKernelDto::MovingAverage => {
            StabilizationSmoothingKernel::MovingAverage
        }
    }
}

fn to_stabilization_kernel_dto(
    kernel: StabilizationSmoothingKernel,
) -> StabilizationSmoothingKernelDto {
    match kernel {
        StabilizationSmoothingKernel::Gaussian => StabilizationSmoothingKernelDto::Gaussian,
        StabilizationSmoothingKernel::MovingAverage => {
            StabilizationSmoothingKernelDto::MovingAverage
        }
    }
}

fn from_tracking_follow_target_kind_dto(
    dto: TrackingFollowTargetKindDto,
) -> TrackingFollowTargetKind {
    match dto {
        TrackingFollowTargetKindDto::Caption => TrackingFollowTargetKind::Caption,
        TrackingFollowTargetKindDto::MosaicBlur => TrackingFollowTargetKind::MosaicBlur,
        TrackingFollowTargetKindDto::StickerImage => TrackingFollowTargetKind::StickerImage,
    }
}

fn to_tracking_follow_target_kind_dto(
    kind: TrackingFollowTargetKind,
) -> TrackingFollowTargetKindDto {
    match kind {
        TrackingFollowTargetKind::Caption => TrackingFollowTargetKindDto::Caption,
        TrackingFollowTargetKind::MosaicBlur => TrackingFollowTargetKindDto::MosaicBlur,
        TrackingFollowTargetKind::StickerImage => TrackingFollowTargetKindDto::StickerImage,
    }
}

fn from_motion_track_attachment_dto(
    dto: MotionTrackAttachmentSpecDto,
) -> MotionTrackAttachmentSpec {
    MotionTrackAttachmentSpec {
        target_kind: from_tracking_follow_target_kind_dto(dto.target_kind),
        target_clip_id: dto.target_clip_id,
        offset_x: dto.offset_x,
        offset_y: dto.offset_y,
        scale_multiplier: dto.scale_multiplier,
        blur_radius_px: dto.blur_radius_px,
        mosaic_block_px: dto.mosaic_block_px,
        lock_x: dto.lock_x,
        lock_y: dto.lock_y,
    }
}

fn to_motion_track_attachment_dto(
    spec: &MotionTrackAttachmentSpec,
) -> MotionTrackAttachmentSpecDto {
    MotionTrackAttachmentSpecDto {
        target_kind: to_tracking_follow_target_kind_dto(spec.target_kind),
        target_clip_id: spec.target_clip_id.clone(),
        offset_x: spec.offset_x,
        offset_y: spec.offset_y,
        scale_multiplier: spec.scale_multiplier,
        blur_radius_px: spec.blur_radius_px,
        mosaic_block_px: spec.mosaic_block_px,
        lock_x: spec.lock_x,
        lock_y: spec.lock_y,
    }
}

fn from_clip_motion_tracking_dto(dto: ClipMotionTrackingSpecDto) -> ClipMotionTrackingSpec {
    ClipMotionTrackingSpec {
        stabilization: dto.stabilization.map(|s| ClipStabilizationSpec {
            enabled: s.enabled,
            mode: from_stabilization_mode_dto(s.mode),
            smoothing_kernel: from_stabilization_kernel_dto(s.smoothing_kernel),
            strength: s.strength,
            camera_lock: s.camera_lock,
            auto_crop: s.auto_crop,
            max_zoom: s.max_zoom,
            ref_width: s.ref_width,
            ref_height: s.ref_height,
            samples: s
                .samples
                .into_iter()
                .map(|sample| CameraMotionSampleSpec {
                    frame_index: sample.frame_index,
                    time_ms: sample.time_ms,
                    x: sample.x,
                    y: sample.y,
                    rotation_deg: sample.rotation_deg,
                })
                .collect(),
            applied_zoom: s.applied_zoom,
            required_zoom: s.required_zoom,
            bypassed: s.bypassed,
        }),
        motion_track: dto.motion_track.map(|t| ClipMotionTrackSpec {
            enabled: t.enabled,
            region: TrackingRegionSpec {
                x: t.region.x,
                y: t.region.y,
                width: t.region.width,
                height: t.region.height,
            },
            ref_width: t.ref_width,
            ref_height: t.ref_height,
            points: t
                .points
                .into_iter()
                .map(|pt| TrackPointSpec {
                    frame_index: pt.frame_index,
                    time_ms: pt.time_ms,
                    x: pt.x,
                    y: pt.y,
                    center_x: pt.center_x,
                    center_y: pt.center_y,
                    dx: pt.dx,
                    dy: pt.dy,
                    confidence: pt.confidence,
                    lost: pt.lost,
                })
                .collect(),
            attachment: from_motion_track_attachment_dto(t.attachment),
            bypassed: t.bypassed,
            manual_overrides: t
                .manual_overrides
                .into_iter()
                .map(|ov| MotionTrackManualOverrideSpec {
                    id: ov.id,
                    start_ms: ov.start_ms,
                    end_ms: ov.end_ms,
                    offset_x: ov.offset_x,
                    offset_y: ov.offset_y,
                    mode: match ov.mode {
                        MotionTrackOverrideModeDto::RelativeOffset => {
                            MotionTrackOverrideMode::RelativeOffset
                        }
                        MotionTrackOverrideModeDto::AbsoluteOffset => {
                            MotionTrackOverrideMode::AbsoluteOffset
                        }
                    },
                    keyframes: ov
                        .keyframes
                        .into_iter()
                        .map(|kf| MotionTrackOverrideKeyframeSpec {
                            time_ms: kf.time_ms,
                            offset_x: kf.offset_x,
                            offset_y: kf.offset_y,
                        })
                        .collect(),
                    feather_ms: ov.feather_ms,
                    enabled: ov.enabled,
                    label: ov.label,
                })
                .collect(),
        }),
        pin: dto.pin.map(|p| MotionTrackPinSpec {
            source_clip_id: p.source_clip_id,
            offset_x: p.offset_x,
            offset_y: p.offset_y,
            lock_x: p.lock_x,
            lock_y: p.lock_y,
        }),
    }
}

fn to_clip_motion_tracking_dto(spec: &ClipMotionTrackingSpec) -> ClipMotionTrackingSpecDto {
    ClipMotionTrackingSpecDto {
        stabilization: spec
            .stabilization
            .as_ref()
            .map(|s| ClipStabilizationSpecDto {
                enabled: s.enabled,
                mode: to_stabilization_mode_dto(s.mode),
                smoothing_kernel: to_stabilization_kernel_dto(s.smoothing_kernel),
                strength: s.strength,
                camera_lock: s.camera_lock,
                auto_crop: s.auto_crop,
                max_zoom: s.max_zoom,
                ref_width: s.ref_width,
                ref_height: s.ref_height,
                samples: s
                    .samples
                    .iter()
                    .map(|sample| CameraMotionSampleSpecDto {
                        frame_index: sample.frame_index,
                        time_ms: sample.time_ms,
                        x: sample.x,
                        y: sample.y,
                        rotation_deg: sample.rotation_deg,
                    })
                    .collect(),
                applied_zoom: s.applied_zoom,
                required_zoom: s.required_zoom,
                bypassed: s.bypassed,
            }),
        motion_track: spec.motion_track.as_ref().map(|t| ClipMotionTrackSpecDto {
            enabled: t.enabled,
            region: TrackingRegionSpecDto {
                x: t.region.x,
                y: t.region.y,
                width: t.region.width,
                height: t.region.height,
            },
            ref_width: t.ref_width,
            ref_height: t.ref_height,
            points: t
                .points
                .iter()
                .map(|pt| TrackPointSpecDto {
                    frame_index: pt.frame_index,
                    time_ms: pt.time_ms,
                    x: pt.x,
                    y: pt.y,
                    center_x: pt.center_x,
                    center_y: pt.center_y,
                    dx: pt.dx,
                    dy: pt.dy,
                    confidence: pt.confidence,
                    lost: pt.lost,
                })
                .collect(),
            attachment: to_motion_track_attachment_dto(&t.attachment),
            bypassed: t.bypassed,
            manual_overrides: t
                .manual_overrides
                .iter()
                .map(|ov| MotionTrackManualOverrideSpecDto {
                    id: ov.id.clone(),
                    start_ms: ov.start_ms,
                    end_ms: ov.end_ms,
                    offset_x: ov.offset_x,
                    offset_y: ov.offset_y,
                    mode: match ov.mode {
                        MotionTrackOverrideMode::RelativeOffset => {
                            MotionTrackOverrideModeDto::RelativeOffset
                        }
                        MotionTrackOverrideMode::AbsoluteOffset => {
                            MotionTrackOverrideModeDto::AbsoluteOffset
                        }
                    },
                    keyframes: ov
                        .keyframes
                        .iter()
                        .map(|kf| MotionTrackOverrideKeyframeSpecDto {
                            time_ms: kf.time_ms,
                            offset_x: kf.offset_x,
                            offset_y: kf.offset_y,
                        })
                        .collect(),
                    feather_ms: ov.feather_ms,
                    enabled: ov.enabled,
                    label: ov.label.clone(),
                })
                .collect(),
        }),
        pin: spec.pin.as_ref().map(|p| MotionTrackPinSpecDto {
            source_clip_id: p.source_clip_id.clone(),
            offset_x: p.offset_x,
            offset_y: p.offset_y,
            lock_x: p.lock_x,
            lock_y: p.lock_y,
        }),
    }
}

#[allow(clippy::too_many_arguments)]
fn to_clip_dto(
    clip: TimelineClip,
    blend_modes: &BTreeMap<String, TimelineBlendMode>,
    audio_dsp_map: &BTreeMap<String, ClipAudioDspSpec>,
    model3d_map: &BTreeMap<String, Model3dClipSpec>,
    advanced_color_map: &BTreeMap<String, ClipAdvancedColorSpec>,
    keyers_map: &BTreeMap<String, ClipKeyerSpec>,
    motion_tracking_map: &BTreeMap<String, ClipMotionTrackingSpec>,
    scene_settings_map: &BTreeMap<String, ClipSceneSettingRefs>,
    image_sequences_map: &BTreeMap<String, ImageSequenceClipSpec>,
    hierarchy_map: &BTreeMap<String, ClipTransformHierarchySpec>,
    source_fps_map: &BTreeMap<String, RationalFps>,
) -> TimelineClipDto {
    let blend_mode = blend_modes.get(&clip.id).copied().unwrap_or_default();
    let audio_dsp = audio_dsp_map
        .get(&clip.id)
        .filter(|spec| !spec.is_default())
        .map(to_clip_audio_dsp_dto);
    let model3d = model3d_map.get(&clip.id).map(to_model3d_clip_spec_dto);
    let advanced_color = advanced_color_map
        .get(&clip.id)
        .filter(|spec| !spec.is_empty())
        .map(to_clip_advanced_color_dto);
    let keyer = keyers_map
        .get(&clip.id)
        .filter(|spec| !spec.is_default())
        .map(to_clip_keyer_dto);
    let motion_tracking = motion_tracking_map
        .get(&clip.id)
        .filter(|spec| !spec.is_empty())
        .map(to_clip_motion_tracking_dto);
    let compound_clip_id = clip.compound_clip_id().map(str::to_string);
    let scene_setting_refs = scene_settings_map
        .get(&clip.id)
        .filter(|refs| !refs.is_empty())
        .map(to_clip_scene_setting_refs_dto);
    let image_sequence = image_sequences_map
        .get(&clip.id)
        .map(to_image_sequence_clip_spec_dto);
    let hierarchy = hierarchy_map.get(&clip.id);
    let anchor_x = hierarchy
        .filter(|h| h.anchor_x.abs() > 1e-6 || h.anchor_y.abs() > 1e-6)
        .map(|h| h.anchor_x);
    let anchor_y = hierarchy
        .filter(|h| h.anchor_x.abs() > 1e-6 || h.anchor_y.abs() > 1e-6)
        .map(|h| h.anchor_y);
    let parent_clip_id = hierarchy.and_then(|h| h.parent_clip_id.clone());
    let source_fps = source_fps_map.get(&clip.id).copied();
    TimelineClipDto {
        id: clip.id,
        name: clip.name,
        source_path: clip.source_path,
        start_ms: clip.start_ms,
        duration_ms: clip.duration_ms,
        source_in_ms: clip.source_in_ms,
        start_frame: clip.start_frame.and_then(|v| u32::try_from(v).ok()),
        duration_frames: clip.duration_frames.and_then(|v| u32::try_from(v).ok()),
        source_in_frame: clip.source_in_frame.and_then(|v| u32::try_from(v).ok()),
        source_fps_num: source_fps.map(|r| r.num),
        source_fps_den: source_fps.map(|r| r.den),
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
        advanced_color,
        keyer,
        motion_tracking,
        compound_clip_id,
        scene_setting_refs,
        image_sequence,
        anchor_x,
        anchor_y,
        parent_clip_id,
    }
}

fn from_image_sequence_gap_policy_dto(dto: ImageSequenceGapPolicyDto) -> GapPolicy {
    match dto {
        ImageSequenceGapPolicyDto::LeaveBlank => GapPolicy::LeaveBlank,
        ImageSequenceGapPolicyDto::HoldPrevious => GapPolicy::HoldPrevious,
        ImageSequenceGapPolicyDto::SubstitutePath => GapPolicy::SubstitutePath,
    }
}

fn to_image_sequence_gap_policy_dto(policy: GapPolicy) -> ImageSequenceGapPolicyDto {
    match policy {
        GapPolicy::LeaveBlank => ImageSequenceGapPolicyDto::LeaveBlank,
        GapPolicy::HoldPrevious => ImageSequenceGapPolicyDto::HoldPrevious,
        GapPolicy::SubstitutePath => ImageSequenceGapPolicyDto::SubstitutePath,
    }
}

fn to_image_sequence_clip_spec_dto(spec: &ImageSequenceClipSpec) -> ImageSequenceClipSpecDto {
    ImageSequenceClipSpecDto {
        prefix: spec.prefix.clone(),
        pad_width: spec.pad_width.min(u32::MAX as usize) as u32,
        start_number: spec.start_number.min(u64::from(u32::MAX)) as u32,
        end_number: spec.end_number.min(u64::from(u32::MAX)) as u32,
        total_slots: spec.total_slots().min(u64::from(u32::MAX)) as u32,
        frames: spec
            .frames
            .iter()
            .map(|(&number, path)| ImageSequenceFrameEntryDto {
                number: number.min(u64::from(u32::MAX)) as u32,
                path: path.clone(),
            })
            .collect(),
        missing_indices: spec
            .missing_indices
            .iter()
            .map(|&n| n.min(u64::from(u32::MAX)) as u32)
            .collect(),
        gap_policy: to_image_sequence_gap_policy_dto(spec.gap_policy),
        substitute_path: spec.substitute_path.clone(),
    }
}

fn from_clip_scene_setting_refs_dto(dto: ClipSceneSettingRefsDto) -> ClipSceneSettingRefs {
    ClipSceneSettingRefs {
        character_ids: dto.character_ids,
        location_id: dto.location_id,
        costume_id: dto.costume_id,
        setting_version: dto.setting_version,
        costume_override: dto.costume_override,
    }
    .normalized()
}

fn to_clip_scene_setting_refs_dto(refs: &ClipSceneSettingRefs) -> ClipSceneSettingRefsDto {
    ClipSceneSettingRefsDto {
        character_ids: refs.character_ids.clone(),
        location_id: refs.location_id.clone(),
        costume_id: refs.costume_id.clone(),
        setting_version: refs.setting_version.clone(),
        costume_override: refs.costume_override.clone(),
    }
}

fn from_compound_instance_meta_dto(dto: CompoundInstanceMetaDto) -> CompoundInstanceMeta {
    CompoundInstanceMeta {
        usage_label: dto.usage_label,
        episode_label: dto.episode_label,
    }
    .normalized()
}

fn to_compound_instance_meta_dto(meta: CompoundInstanceMeta) -> CompoundInstanceMetaDto {
    CompoundInstanceMetaDto {
        usage_label: meta.usage_label,
        episode_label: meta.episode_label,
    }
}

fn to_compound_definition_dto(def: CompoundClipDefinition) -> CompoundClipDefinitionDto {
    let blend_modes = def.clip_blend_modes;
    let audio_dsp_map = def.clip_audio_dsp;
    let model3d_map = def.clip_model3d;
    let advanced_color_map = def.clip_advanced_color;
    let keyers_map = def.clip_keyers;
    let motion_tracking_map = def.clip_motion_tracking;
    let scene_settings_map = def.clip_scene_settings;
    let image_sequences_map = def.clip_image_sequences;
    let empty_hierarchy_map: BTreeMap<String, ClipTransformHierarchySpec> = BTreeMap::new();
    let empty_source_fps_map: BTreeMap<String, RationalFps> = BTreeMap::new();
    CompoundClipDefinitionDto {
        id: def.id,
        name: def.name,
        duration_ms: def.duration_ms,
        tracks: def
            .tracks
            .into_iter()
            .map(|track| {
                to_track_dto(
                    track,
                    &blend_modes,
                    &audio_dsp_map,
                    &model3d_map,
                    &advanced_color_map,
                    &keyers_map,
                    &motion_tracking_map,
                    &scene_settings_map,
                    &image_sequences_map,
                    &empty_hierarchy_map,
                    &empty_source_fps_map,
                )
            })
            .collect(),
        revision: def.revision,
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

#[allow(clippy::too_many_arguments)]
fn to_track_dto(
    track: TimelineTrack,
    blend_modes: &BTreeMap<String, TimelineBlendMode>,
    audio_dsp_map: &BTreeMap<String, ClipAudioDspSpec>,
    model3d_map: &BTreeMap<String, Model3dClipSpec>,
    advanced_color_map: &BTreeMap<String, ClipAdvancedColorSpec>,
    keyers_map: &BTreeMap<String, ClipKeyerSpec>,
    motion_tracking_map: &BTreeMap<String, ClipMotionTrackingSpec>,
    scene_settings_map: &BTreeMap<String, ClipSceneSettingRefs>,
    image_sequences_map: &BTreeMap<String, ImageSequenceClipSpec>,
    hierarchy_map: &BTreeMap<String, ClipTransformHierarchySpec>,
    source_fps_map: &BTreeMap<String, RationalFps>,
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
            .map(|clip| {
                to_clip_dto(
                    clip,
                    blend_modes,
                    audio_dsp_map,
                    model3d_map,
                    advanced_color_map,
                    keyers_map,
                    motion_tracking_map,
                    scene_settings_map,
                    image_sequences_map,
                    hierarchy_map,
                    source_fps_map,
                )
            })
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

fn from_depth_focus_mode_dto(dto: DepthFocusModeDto) -> DepthFocusMode {
    match dto {
        DepthFocusModeDto::Manual => DepthFocusMode::Manual,
        DepthFocusModeDto::FollowTarget => DepthFocusMode::FollowTarget,
        DepthFocusModeDto::FollowClip => DepthFocusMode::FollowClip,
    }
}

fn to_depth_focus_mode_dto(mode: DepthFocusMode) -> DepthFocusModeDto {
    match mode {
        DepthFocusMode::Manual => DepthFocusModeDto::Manual,
        DepthFocusMode::FollowTarget => DepthFocusModeDto::FollowTarget,
        DepthFocusMode::FollowClip => DepthFocusModeDto::FollowClip,
    }
}

fn from_depth_camera_spec_dto(dto: DepthCameraSpecDto) -> DepthCameraSpec {
    DepthCameraSpec {
        enabled: dto.enabled,
        camera_position: dto.camera_position,
        camera_target: dto.camera_target,
        camera_fov_y_deg: dto.camera_fov_y_deg,
        camera_roll_deg: dto.camera_roll_deg,
        dof_enabled: dto.dof_enabled,
        dof_focus_distance: dto.dof_focus_distance,
        dof_focus_range: dto.dof_focus_range,
        dof_blur_radius: dto.dof_blur_radius,
        dof_focus_mode: from_depth_focus_mode_dto(dto.dof_focus_mode),
        dof_focus_target_clip_id: dto.dof_focus_target_clip_id,
        camera_keyframes: dto
            .camera_keyframes
            .into_iter()
            .map(|kf| DepthCameraKeyframe {
                time_ms: kf.time_ms,
                position: kf.position,
                target: kf.target,
                fov_y_deg: kf.fov_y_deg,
                roll_deg: kf.roll_deg,
                easing: from_easing_dto(kf.easing),
            })
            .collect(),
        focus_keyframes: dto
            .focus_keyframes
            .into_iter()
            .map(|kf| DepthFocusKeyframe {
                time_ms: kf.time_ms,
                focus_distance: kf.focus_distance,
                focus_range: kf.focus_range,
                blur_radius: kf.blur_radius,
                focus_target_clip_id: kf.focus_target_clip_id,
                easing: from_easing_dto(kf.easing),
            })
            .collect(),
        eval_time_offset_ms: 0,
    }
}

fn to_depth_camera_spec_dto(spec: DepthCameraSpec) -> DepthCameraSpecDto {
    DepthCameraSpecDto {
        enabled: spec.enabled,
        camera_position: spec.camera_position,
        camera_target: spec.camera_target,
        camera_fov_y_deg: spec.camera_fov_y_deg,
        camera_roll_deg: spec.camera_roll_deg,
        dof_enabled: spec.dof_enabled,
        dof_focus_distance: spec.dof_focus_distance,
        dof_focus_range: spec.dof_focus_range,
        dof_blur_radius: spec.dof_blur_radius,
        dof_focus_mode: to_depth_focus_mode_dto(spec.dof_focus_mode),
        dof_focus_target_clip_id: spec.dof_focus_target_clip_id,
        camera_keyframes: spec
            .camera_keyframes
            .into_iter()
            .map(|kf| DepthCameraKeyframeDto {
                time_ms: kf.time_ms,
                position: kf.position,
                target: kf.target,
                fov_y_deg: kf.fov_y_deg,
                roll_deg: kf.roll_deg,
                easing: to_easing_dto(kf.easing),
            })
            .collect(),
        focus_keyframes: spec
            .focus_keyframes
            .into_iter()
            .map(|kf| DepthFocusKeyframeDto {
                time_ms: kf.time_ms,
                focus_distance: kf.focus_distance,
                focus_range: kf.focus_range,
                blur_radius: kf.blur_radius,
                focus_target_clip_id: kf.focus_target_clip_id,
                easing: to_easing_dto(kf.easing),
            })
            .collect(),
    }
}

fn from_clip_depth_plane_spec_dto(dto: ClipDepthPlaneSpecDto) -> ClipDepthPlaneSpec {
    ClipDepthPlaneSpec {
        enabled: dto.enabled,
        depth_z: dto.depth_z,
        offset_x: dto.offset_x,
        offset_y: dto.offset_y,
        scale: dto.scale,
        rotation_x_deg: dto.rotation_x_deg,
        rotation_y_deg: dto.rotation_y_deg,
        rotation_z_deg: dto.rotation_z_deg,
        auto_scale_for_depth: dto.auto_scale_for_depth,
    }
}

fn to_clip_depth_plane_spec_dto(spec: ClipDepthPlaneSpec) -> ClipDepthPlaneSpecDto {
    ClipDepthPlaneSpecDto {
        enabled: spec.enabled,
        depth_z: spec.depth_z,
        offset_x: spec.offset_x,
        offset_y: spec.offset_y,
        scale: spec.scale,
        rotation_x_deg: spec.rotation_x_deg,
        rotation_y_deg: spec.rotation_y_deg,
        rotation_z_deg: spec.rotation_z_deg,
        auto_scale_for_depth: spec.auto_scale_for_depth,
    }
}

fn from_trim_path_line_cap_dto(dto: TrimPathLineCapDto) -> TrimPathLineCap {
    match dto {
        TrimPathLineCapDto::Round => TrimPathLineCap::Round,
        TrimPathLineCapDto::Butt => TrimPathLineCap::Butt,
        TrimPathLineCapDto::Square => TrimPathLineCap::Square,
    }
}

fn to_trim_path_line_cap_dto(cap: TrimPathLineCap) -> TrimPathLineCapDto {
    match cap {
        TrimPathLineCap::Round => TrimPathLineCapDto::Round,
        TrimPathLineCap::Butt => TrimPathLineCapDto::Butt,
        TrimPathLineCap::Square => TrimPathLineCapDto::Square,
    }
}

fn from_trim_path_line_join_dto(dto: TrimPathLineJoinDto) -> TrimPathLineJoin {
    match dto {
        TrimPathLineJoinDto::Round => TrimPathLineJoin::Round,
        TrimPathLineJoinDto::Miter => TrimPathLineJoin::Miter,
        TrimPathLineJoinDto::Bevel => TrimPathLineJoin::Bevel,
    }
}

fn to_trim_path_line_join_dto(join: TrimPathLineJoin) -> TrimPathLineJoinDto {
    match join {
        TrimPathLineJoin::Round => TrimPathLineJoinDto::Round,
        TrimPathLineJoin::Miter => TrimPathLineJoinDto::Miter,
        TrimPathLineJoin::Bevel => TrimPathLineJoinDto::Bevel,
    }
}

fn from_trim_path_marker_kind_dto(dto: TrimPathMarkerKindDto) -> TrimPathMarkerKind {
    match dto {
        TrimPathMarkerKindDto::None => TrimPathMarkerKind::None,
        TrimPathMarkerKindDto::Arrow => TrimPathMarkerKind::Arrow,
        TrimPathMarkerKindDto::Pin => TrimPathMarkerKind::Pin,
        TrimPathMarkerKindDto::Circle => TrimPathMarkerKind::Circle,
        TrimPathMarkerKindDto::Image => TrimPathMarkerKind::Image,
    }
}

fn to_trim_path_marker_kind_dto(kind: TrimPathMarkerKind) -> TrimPathMarkerKindDto {
    match kind {
        TrimPathMarkerKind::None => TrimPathMarkerKindDto::None,
        TrimPathMarkerKind::Arrow => TrimPathMarkerKindDto::Arrow,
        TrimPathMarkerKind::Pin => TrimPathMarkerKindDto::Pin,
        TrimPathMarkerKind::Circle => TrimPathMarkerKindDto::Circle,
        TrimPathMarkerKind::Image => TrimPathMarkerKindDto::Image,
    }
}

fn from_particle_layer_dto(dto: ParticleLayerDto) -> ParticleLayer {
    ParticleLayer {
        id: dto.id,
        name: dto.name,
        enabled: dto.enabled,
        kind: match dto.kind {
            ParticleKindDto::Rain => ParticleKind::Rain,
            ParticleKindDto::Confetti => ParticleKind::Confetti,
        },
        depth: match dto.depth {
            ParticleLayerDepthDto::Behind => ParticleLayerDepth::Behind,
            ParticleLayerDepthDto::Front => ParticleLayerDepth::Front,
        },
        start_ms: dto.start_ms,
        duration_ms: dto.duration_ms,
        seed: dto.seed,
        density: dto.density,
        angle_deg: dto.angle_deg,
        wind_speed: dto.wind_speed,
        size_px: dto.size_px,
        speed: dto.speed,
        opacity: dto.opacity,
        color_hex: dto.color_hex,
        density_overrides: dto
            .density_overrides
            .into_iter()
            .map(|ov| ParticleDensityOverride {
                id: ov.id,
                start_ms: ov.start_ms,
                end_ms: ov.end_ms,
                density: ov.density,
            })
            .collect(),
    }
}

fn to_particle_layer_dto(layer: ParticleLayer) -> ParticleLayerDto {
    ParticleLayerDto {
        id: layer.id,
        name: layer.name,
        enabled: layer.enabled,
        kind: match layer.kind {
            ParticleKind::Rain => ParticleKindDto::Rain,
            ParticleKind::Confetti => ParticleKindDto::Confetti,
        },
        depth: match layer.depth {
            ParticleLayerDepth::Behind => ParticleLayerDepthDto::Behind,
            ParticleLayerDepth::Front => ParticleLayerDepthDto::Front,
        },
        start_ms: layer.start_ms,
        duration_ms: layer.duration_ms,
        seed: layer.seed,
        density: layer.density,
        angle_deg: layer.angle_deg,
        wind_speed: layer.wind_speed,
        size_px: layer.size_px,
        speed: layer.speed,
        opacity: layer.opacity,
        color_hex: layer.color_hex,
        density_overrides: layer
            .density_overrides
            .into_iter()
            .map(|ov| ParticleDensityOverrideDto {
                id: ov.id,
                start_ms: ov.start_ms,
                end_ms: ov.end_ms,
                density: ov.density,
            })
            .collect(),
    }
}

fn from_trim_path_overlay_dto(dto: TrimPathOverlayDto) -> TrimPathOverlay {
    TrimPathOverlay {
        id: dto.id,
        name: dto.name,
        enabled: dto.enabled,
        start_ms: dto.start_ms,
        duration_ms: dto.duration_ms,
        draw_duration_ms: dto.draw_duration_ms,
        trim_start_pct: dto.trim_start_pct,
        trim_end_pct: dto.trim_end_pct,
        easing: from_easing_dto(dto.easing),
        anchors: dto
            .anchors
            .into_iter()
            .map(|a| TrimPathAnchor {
                x: a.x,
                y: a.y,
                handle_in_x: a.handle_in_x,
                handle_in_y: a.handle_in_y,
                handle_out_x: a.handle_out_x,
                handle_out_y: a.handle_out_y,
            })
            .collect(),
        closed: dto.closed,
        stroke_color_hex: dto.stroke_color_hex,
        stroke_width_px: dto.stroke_width_px,
        line_cap: from_trim_path_line_cap_dto(dto.line_cap),
        line_join: from_trim_path_line_join_dto(dto.line_join),
        opacity: dto.opacity,
        dashed: dto.dashed,
        dash_length_px: dto.dash_length_px,
        dash_gap_px: dto.dash_gap_px,
        marker: TrimPathMarkerSpec {
            kind: from_trim_path_marker_kind_dto(dto.marker.kind),
            size_px: dto.marker.size_px,
            color_hex: dto.marker.color_hex,
            border_color_hex: dto.marker.border_color_hex,
            image_path: dto.marker.image_path,
            orient_to_path: dto.marker.orient_to_path,
            rotation_offset_deg: dto.marker.rotation_offset_deg,
            visible_at_start: dto.marker.visible_at_start,
        },
    }
}

fn to_trim_path_overlay_dto(tp: TrimPathOverlay) -> TrimPathOverlayDto {
    TrimPathOverlayDto {
        id: tp.id,
        name: tp.name,
        enabled: tp.enabled,
        start_ms: tp.start_ms,
        duration_ms: tp.duration_ms,
        draw_duration_ms: tp.draw_duration_ms,
        trim_start_pct: tp.trim_start_pct,
        trim_end_pct: tp.trim_end_pct,
        easing: to_easing_dto(tp.easing),
        anchors: tp
            .anchors
            .into_iter()
            .map(|a| TrimPathAnchorDto {
                x: a.x,
                y: a.y,
                handle_in_x: a.handle_in_x,
                handle_in_y: a.handle_in_y,
                handle_out_x: a.handle_out_x,
                handle_out_y: a.handle_out_y,
            })
            .collect(),
        closed: tp.closed,
        stroke_color_hex: tp.stroke_color_hex,
        stroke_width_px: tp.stroke_width_px,
        line_cap: to_trim_path_line_cap_dto(tp.line_cap),
        line_join: to_trim_path_line_join_dto(tp.line_join),
        opacity: tp.opacity,
        dashed: tp.dashed,
        dash_length_px: tp.dash_length_px,
        dash_gap_px: tp.dash_gap_px,
        marker: TrimPathMarkerSpecDto {
            kind: to_trim_path_marker_kind_dto(tp.marker.kind),
            size_px: tp.marker.size_px,
            color_hex: tp.marker.color_hex,
            border_color_hex: tp.marker.border_color_hex,
            image_path: tp.marker.image_path,
            orient_to_path: tp.marker.orient_to_path,
            rotation_offset_deg: tp.marker.rotation_offset_deg,
            visible_at_start: tp.marker.visible_at_start,
        },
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

fn from_hum_removal_mode_dto(mode: HumRemovalModeDto) -> HumRemovalMode {
    match mode {
        HumRemovalModeDto::Off => HumRemovalMode::Off,
        HumRemovalModeDto::EastJp50Hz => HumRemovalMode::EastJp50Hz,
        HumRemovalModeDto::WestJp60Hz => HumRemovalMode::WestJp60Hz,
    }
}

fn to_hum_removal_mode_dto(mode: HumRemovalMode) -> HumRemovalModeDto {
    match mode {
        HumRemovalMode::Off => HumRemovalModeDto::Off,
        HumRemovalMode::EastJp50Hz => HumRemovalModeDto::EastJp50Hz,
        HumRemovalMode::WestJp60Hz => HumRemovalModeDto::WestJp60Hz,
    }
}

fn from_voice_cleanup_dto(dto: VoiceCleanupSpecDto) -> VoiceCleanupSpec {
    VoiceCleanupSpec {
        enabled: dto.enabled,
        preset_id: dto.preset_id,
        voice_isolation_pct: dto.voice_isolation_pct,
        rumble_cut_hz: dto.rumble_cut_hz,
        de_esser_reduction_db: dto.de_esser_reduction_db,
        de_esser_freq_hz: dto.de_esser_freq_hz,
        hum_removal_mode: from_hum_removal_mode_dto(dto.hum_removal_mode),
        clarity_boost_db: dto.clarity_boost_db,
        bypassed: dto.bypassed,
    }
}

fn to_voice_cleanup_dto(spec: VoiceCleanupSpec) -> VoiceCleanupSpecDto {
    VoiceCleanupSpecDto {
        enabled: spec.enabled,
        preset_id: spec.preset_id,
        voice_isolation_pct: spec.voice_isolation_pct,
        rumble_cut_hz: spec.rumble_cut_hz,
        de_esser_reduction_db: spec.de_esser_reduction_db,
        de_esser_freq_hz: spec.de_esser_freq_hz,
        hum_removal_mode: to_hum_removal_mode_dto(spec.hum_removal_mode),
        clarity_boost_db: spec.clarity_boost_db,
        bypassed: spec.bypassed,
    }
}

pub(crate) fn to_timeline_snapshot_dto(seq: TimelineSequence) -> TimelineSnapshotDto {
    let total_duration_ms = seq.total_duration_ms();
    let audible_track_ids = seq.audible_track_ids(seq.active_mix_preset);
    let blend_modes = seq.clip_blend_modes;
    let audio_dsp_map = seq.clip_audio_dsp;
    let model3d_map = seq.clip_model3d;
    let advanced_color_map = seq.clip_advanced_color;
    let keyers_map = seq.clip_keyers;
    let motion_tracking_map = seq.clip_motion_tracking;
    let scene_settings_map = seq.clip_scene_settings;
    let image_sequences_map = seq.clip_image_sequences;
    let hierarchy_map = seq.clip_transform_hierarchy;
    let source_fps_map = seq.clip_source_fps;
    let fps_num = seq.fps_num;
    let fps_den = seq.fps_den;
    let drop_frame_timecode = seq.drop_frame_timecode.then_some(true);
    let compound_definitions: BTreeMap<String, CompoundClipDefinitionDto> = seq
        .compound_definitions
        .into_iter()
        .map(|(k, v)| (k, to_compound_definition_dto(v)))
        .collect();
    let compound_instance_metadata: BTreeMap<String, CompoundInstanceMetaDto> = seq
        .compound_instance_metadata
        .into_iter()
        .map(|(k, v)| (k, to_compound_instance_meta_dto(v)))
        .collect();
    let custom_luts: Vec<CustomLutEntryDto> = seq
        .custom_luts
        .into_values()
        .map(|entry| CustomLutEntryDto {
            id: entry.id,
            title: entry.title,
            cube_text: entry.cube_text,
        })
        .collect();
    let default_karaoke_subtitle = seq.default_karaoke_subtitle.map(to_karaoke_subtitle_dto);
    let track_voice_cleanup: BTreeMap<String, VoiceCleanupSpecDto> = seq
        .track_voice_cleanup
        .into_iter()
        .map(|(k, v)| (k, to_voice_cleanup_dto(v)))
        .collect();
    let clip_track_mattes: BTreeMap<String, ClipTrackMatteSpecDto> = seq
        .clip_track_mattes
        .into_iter()
        .map(|(k, v)| (k, to_clip_track_matte_dto(v)))
        .collect();
    TimelineSnapshotDto {
        project_id: seq.project_id,
        width: seq.width,
        height: seq.height,
        fps: seq.fps,
        fps_num,
        fps_den,
        drop_frame_timecode,
        total_duration_ms,
        active_mix_preset: to_mix_preset_dto(seq.active_mix_preset),
        audible_track_ids,
        tracks: seq
            .tracks
            .into_iter()
            .map(|track| {
                to_track_dto(
                    track,
                    &blend_modes,
                    &audio_dsp_map,
                    &model3d_map,
                    &advanced_color_map,
                    &keyers_map,
                    &motion_tracking_map,
                    &scene_settings_map,
                    &image_sequences_map,
                    &hierarchy_map,
                    &source_fps_map,
                )
            })
            .collect(),
        ducking_rules: seq.ducking_rules.into_iter().map(to_ducking_dto).collect(),
        adjustment_clips: Some(
            seq.adjustment_clips
                .into_iter()
                .map(to_adjustment_clip_dto)
                .collect(),
        ),
        trim_paths: Some(
            seq.trim_paths
                .into_iter()
                .map(to_trim_path_overlay_dto)
                .collect(),
        ),
        particle_layers: Some(
            seq.particle_layers
                .into_iter()
                .map(to_particle_layer_dto)
                .collect(),
        ),
        depth_camera: seq.depth_camera.map(to_depth_camera_spec_dto),
        clip_depth_planes: Some(
            seq.clip_depth_planes
                .into_iter()
                .map(|(k, v)| (k, to_clip_depth_plane_spec_dto(v)))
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
        custom_luts: (!custom_luts.is_empty()).then_some(custom_luts),
        default_karaoke_subtitle,
        track_voice_cleanup: (!track_voice_cleanup.is_empty()).then_some(track_voice_cleanup),
        compound_definitions: (!compound_definitions.is_empty()).then_some(compound_definitions),
        compound_instance_metadata: (!compound_instance_metadata.is_empty())
            .then_some(compound_instance_metadata),
        clip_track_mattes: (!clip_track_mattes.is_empty()).then_some(clip_track_mattes),
        revision: seq.revision,
    }
}

#[tauri::command]
#[specta::specta]
pub fn create_compound_clip(
    state: State<'_, AppState>,
    input: CreateCompoundClipInput,
) -> Result<CreateCompoundClipResultDto, AppError> {
    let spec = CreateCompoundClipSpec {
        compound_id: input.compound_id,
        name: input.name,
        selections: input
            .selections
            .into_iter()
            .map(|sel| CompoundClipSelectionRef {
                track_id: sel.track_id,
                clip_id: sel.clip_id,
            })
            .collect(),
    };
    let (seq, def) = state
        .core
        .create_compound_clip(&input.project_id, spec, "gui")?;
    Ok(CreateCompoundClipResultDto {
        timeline: to_timeline_snapshot_dto(seq),
        compound_id: def.id,
    })
}

#[tauri::command]
#[specta::specta]
pub fn update_compound_nested_clip(
    state: State<'_, AppState>,
    input: UpdateCompoundNestedClipInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let patch = NestedClipPatch {
        name: input.name,
        source_path: input.source_path,
        start_ms: input.start_ms,
        duration_ms: input.duration_ms,
        source_in_ms: input.source_in_ms,
        transform: input.transform.map(from_transform_dto),
        adjustment: input.adjustment.map(from_clip_adjustment_dto),
        muted: input.muted,
        volume_db: input.volume_db,
        audio_gain_db: input.audio_gain_db,
        fit_mode: None,
        scene_settings: input
            .scene_setting_refs
            .map(|refs| Some(from_clip_scene_setting_refs_dto(refs))),
    };
    let seq = state.core.update_compound_nested_clip(
        &input.project_id,
        &input.compound_id,
        &input.track_id,
        &input.clip_id,
        patch,
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn decompose_compound_clip(
    state: State<'_, AppState>,
    input: DecomposeCompoundClipInput,
) -> Result<DecomposeCompoundClipResultDto, AppError> {
    let (seq, restored) = state.core.decompose_compound_clip(
        &input.project_id,
        &input.track_id,
        &input.clip_id,
        "gui",
    )?;
    Ok(DecomposeCompoundClipResultDto {
        timeline: to_timeline_snapshot_dto(seq),
        restored_clips: restored
            .into_iter()
            .map(|sel| CompoundClipSelectionRefDto {
                track_id: sel.track_id,
                clip_id: sel.clip_id,
            })
            .collect(),
    })
}

#[tauri::command]
#[specta::specta]
pub fn set_clip_scene_settings(
    state: State<'_, AppState>,
    input: SetClipSceneSettingsInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let settings = input
        .scene_setting_refs
        .map(from_clip_scene_setting_refs_dto);
    let seq =
        state
            .core
            .set_clip_scene_settings(&input.project_id, &input.clip_id, settings, "gui")?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn place_compound_clip_reference(
    state: State<'_, AppState>,
    input: PlaceCompoundClipReferenceInput,
) -> Result<PlaceCompoundClipReferenceResultDto, AppError> {
    let spec = PlaceCompoundReferenceSpec {
        compound_id: input.compound_id.clone(),
        target_track_id: input.target_track_id,
        start_ms: input.start_ms,
        clip_id: input.clip_id,
        name: input.name,
        usage_label: input.usage_label,
        episode_label: input.episode_label,
        scene_settings: input
            .scene_setting_refs
            .map(from_clip_scene_setting_refs_dto),
    };
    let (seq, proxy) = state
        .core
        .place_compound_clip_reference(&input.project_id, spec, "gui")?;
    Ok(PlaceCompoundClipReferenceResultDto {
        timeline: to_timeline_snapshot_dto(seq),
        clip_id: proxy.id,
        compound_id: input.compound_id,
    })
}

#[tauri::command]
#[specta::specta]
pub fn duplicate_compound_clip_independent(
    state: State<'_, AppState>,
    input: DuplicateCompoundClipIndependentInput,
) -> Result<DuplicateCompoundClipIndependentResultDto, AppError> {
    let spec = DuplicateCompoundIndependentSpec {
        source_compound_id: input.source_compound_id,
        source_clip_id: input.source_clip_id,
        target_track_id: input.target_track_id,
        start_ms: input.start_ms,
        new_compound_id: input.new_compound_id,
        new_clip_id: input.new_clip_id,
        name: input.name,
        usage_label: input.usage_label,
        episode_label: input.episode_label,
        scene_settings_override: input
            .scene_setting_refs_override
            .map(from_clip_scene_setting_refs_dto),
    };
    let (seq, def, proxy) =
        state
            .core
            .duplicate_compound_clip_independent(&input.project_id, spec, "gui")?;
    Ok(DuplicateCompoundClipIndependentResultDto {
        timeline: to_timeline_snapshot_dto(seq),
        compound_id: def.id,
        clip_id: proxy.id,
    })
}

#[tauri::command]
#[specta::specta]
pub fn unlink_compound_clip_instance(
    state: State<'_, AppState>,
    input: UnlinkCompoundClipInstanceInput,
) -> Result<UnlinkCompoundClipInstanceResultDto, AppError> {
    let (seq, def) = state.core.unlink_compound_clip_instance(
        &input.project_id,
        &input.track_id,
        &input.clip_id,
        input.new_name,
        "gui",
    )?;
    Ok(UnlinkCompoundClipInstanceResultDto {
        timeline: to_timeline_snapshot_dto(seq),
        compound_id: def.id,
    })
}

#[tauri::command]
#[specta::specta]
pub fn upsert_compound_nested_subtitle_cue(
    state: State<'_, AppState>,
    input: UpsertCompoundNestedSubtitleCueInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let cue = from_subtitle_cue_dto(input.cue);
    let seq = state.core.upsert_compound_nested_subtitle_cue(
        &input.project_id,
        &input.compound_id,
        &input.track_id,
        cue,
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
}

#[tauri::command]
#[specta::specta]
pub fn set_compound_instance_metadata(
    state: State<'_, AppState>,
    input: SetCompoundInstanceMetadataInput,
) -> Result<TimelineSnapshotDto, AppError> {
    let meta = input.meta.map(from_compound_instance_meta_dto);
    let seq = state.core.set_compound_instance_metadata(
        &input.project_id,
        &input.clip_id,
        meta,
        "gui",
    )?;
    Ok(to_timeline_snapshot_dto(seq))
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
