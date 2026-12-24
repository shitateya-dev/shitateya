pub mod advanced_color;
pub mod aspect_reframe;
pub mod audio_dsp;
pub mod audio_mix;
pub mod cel_timesheet;
pub mod color_pipeline;
pub mod compound;
pub mod cube_lut;
pub mod depth_camera;
pub mod edl_fcpxml;
pub mod export_encoding;
pub mod idempotent_tx;
pub mod image_sequence;
pub mod karaoke;
pub mod keying;
pub mod markers;
pub mod media_sources;
pub mod model3d;
pub mod motion_tracking;
pub mod optical_flow;
pub mod particle;
pub mod planar_homography;
pub mod preview_cache;
pub mod pro_edits;
pub mod procedural_expressions;
pub mod pse_broadcast_qc;
pub mod rational_time;
pub mod render_plan;
pub mod smooth_zoom;
pub mod subtitle_wrap;
pub mod subtitles;
pub mod track_matte;
pub mod transform_hierarchy;
pub mod transitions;
pub mod trim_path;
pub mod visibility;
pub mod voice_cleanup;

pub use advanced_color::{
    evaluate_effective_grade_with_node_graph, ClipAdvancedColorSpec, ClipLutSpec, ColorCurvePoint,
    ColorCurvesSpec, ColorNodeGraphSpec, ColorNodeKind, ColorNodePipelineSummary,
    ColorNodeTopology, ColorPipelineNode, CustomLutEntry, FilmGrainSize, FilmLookSpec,
    HslQualifierGrade, HslQualifierSpec, PowerWindowGrade, PowerWindowShape, PowerWindowSpec,
    SerialCustomGradeDelta, MAX_COLOR_PIPELINE_NODES,
};
pub use aspect_reframe::{
    build_reframed_sequence_for_variant, build_variant_output_filename,
    normalize_even_video_dimension, sanitize_variant_filename_component,
    ExportedVideoVariantResult, VideoAspectReframeMode, VideoVariantTargetSpec,
    BLUR_FILL_EXPOSURE_DELTA, BLUR_FILL_OVERSCAN_ZOOM, BLUR_FILL_SIGMA, BLUR_FILL_TRACK_ID,
    SUBTITLE_SAFE_WIDTH_RATIO,
};
pub use color_pipeline::{
    apply_base_color_adjustment_rgba, apply_clip_color_pipeline_rgba, apply_color_curves_rgba,
    apply_film_look_rgba, apply_hsl_qualifier_rgba, apply_power_window_rgba, film_grain_frame_seed,
};
pub use compound::{
    compose_clip_adjustment, compose_clip_transform, detect_compound_cycle, extract_compound_id,
    is_compound_source_path, ClipSceneSettingRefs, CompoundClipDefinition,
    CompoundClipImpactSummary, CompoundClipSelectionRef, CompoundClipUsage, CompoundInstanceMeta,
    CreateCompoundClipSpec, DuplicateCompoundIndependentSpec, NestedClipPatch,
    PlaceCompoundReferenceSpec, COMPOUND_SOURCE_PREFIX,
};
pub use cube_lut::{
    apply_cube_lut_rgba, builtin_studio_lut_by_id, builtin_studio_luts, parse_cube_lut,
    resolve_cube_lut, CubeLutKind, ParsedCubeLut,
};
pub use depth_camera::{
    compute_depth_coc_px, compute_plane_depths_at_pose, depth_camera_eval_time_ms,
    ClipDepthPlaneSpec, DepthCameraBasis, DepthCameraKeyframe, DepthCameraSpec, DepthFocusKeyframe,
    DepthFocusMode, DepthPlaneGeometry, EvaluatedDepthCamera, EvaluatedDepthCameraPose,
    DEFAULT_DEPTH_CAMERA_FOV_Y_DEG, DEFAULT_DEPTH_CAMERA_Z, DEPTH_CAMERA_FAR, DEPTH_CAMERA_NEAR,
    MAX_BLUR_RADIUS, MAX_DEPTH_Z, MAX_FOCUS_DISTANCE, MAX_FOCUS_RANGE, MAX_FOV_Y_DEG,
    MAX_PLANE_OFFSET, MAX_PLANE_ROLL_DEG, MAX_PLANE_SCALE, MAX_PLANE_TILT_DEG, MIN_BLUR_RADIUS,
    MIN_DEPTH_Z, MIN_FOCUS_DISTANCE, MIN_FOCUS_RANGE, MIN_FOV_Y_DEG, MIN_PLANE_OFFSET,
    MIN_PLANE_ROLL_DEG, MIN_PLANE_SCALE, MIN_PLANE_TILT_DEG,
};
pub use karaoke::{
    build_karaoke_subtitle_svg_with_font, build_karaoke_sweep_render_plan,
    composite_karaoke_sweep_frame_rgba, evaluate_karaoke_cue_state, has_visible_karaoke_text,
    strip_karaoke_delimiters, tokenize_subtitle_for_karaoke, EvaluatedKaraokeToken,
    KaraokeCueEvaluation, KaraokeLineEvaluation, KaraokeMode, KaraokeSubtitleSpec,
    KaraokeSweepLineGeometry, KaraokeSweepRenderPlan, KaraokeToken, KaraokeTokenPhase,
};
pub use keying::{
    apply_clip_keyer_rgba, apply_clip_keyer_rgba_scaled, ClipKeyerSpec, KeyerMode, LumaKeyMode,
    DEFAULT_KEY_COLOR_RGB,
};
pub use optical_flow::{
    compute_occlusion_mask, detect_scene_cut_score, estimate_optical_flow, interpolate_frame,
    interpolate_frame_with_flow, plan_retime_frames, FrameInterpolationStats,
    InterpolatedFrameResult, OpticalFlowConfig, OpticalFlowField, RetimeFrameSample,
    DEFAULT_OCCLUSION_THRESHOLD_PX, DEFAULT_SCENE_CUT_THRESHOLD, MAX_OPTICAL_FLOW_PIXELS,
    MAX_PYRAMID_LEVELS, MAX_RETIME_OUTPUT_FRAMES,
};
pub use planar_homography::{
    composite_corner_pin_rgba8, compute_reprojection_rmse, estimate_homography_dlt,
    estimate_homography_from_quad, estimate_homography_ransac, interpolate_planar_quad_keyframes,
    validate_planar_quad, warp_corner_pin_rgba8, CornerPinWarpConfig, Homography3x3,
    PlanarQuadEasing, PlanarQuadKeyframe, RansacHomographyConfig, RansacHomographyReport,
    SupersampleMode, WarpFilterMode, DEFAULT_RANSAC_SEED, MAX_EDGE_FEATHER_PX,
    MAX_PLANAR_KEYFRAMES, MAX_PLANAR_WARP_PIXELS, MAX_RANSAC_CORRESPONDENCES,
    MAX_RANSAC_ITERATIONS, MAX_REFINE_ITERATIONS, MIN_QUAD_AREA_PX2,
};
pub use procedural_expressions::{
    analyze_audio_reactive_envelopes, compile_expression, evaluate_expression_sequence,
    validate_audio_budget, AudioReactiveFrame, AudioReactiveInput, CompiledExpression,
    ExpressionKeyframe, ExpressionSequenceResult, ExpressionSequenceSpec, LoopOutMode,
    AUDIO_HIGH_CROSSOVER_HZ, AUDIO_LOW_CROSSOVER_HZ, DEFAULT_ATTACK_MS, DEFAULT_RELEASE_MS,
    MAX_ATTACK_MS, MAX_AUDIO_SAMPLES, MAX_AUDIO_SAMPLE_RATE, MAX_EXPRESSION_BYTES,
    MAX_EXPRESSION_DEPTH, MAX_EXPRESSION_FPS, MAX_EXPRESSION_FRAMES, MAX_EXPRESSION_KEYFRAMES,
    MAX_EXPRESSION_NODES, MAX_EXPRESSION_TOKENS, MAX_POSTERIZE_FPS, MAX_RELEASE_MS,
    MAX_SMOOTH_SAMPLES, MAX_WIGGLE_OCTAVES, MAX_WIGGLE_SEED_ABS, MIN_ATTACK_MS,
    MIN_AUDIO_SAMPLE_RATE, MIN_EXPRESSION_FPS, MIN_RELEASE_MS, SILENCE_RMS_EPS,
};
pub use pse_broadcast_qc::{
    analyze_sequence, mitigate_sequence, PseAnalysisReport, PseMitigationResult,
    PseStandardProfile, PseThresholds, PseViolation, PseViolationKind, StripeOrientation,
    MAX_PSE_FPS, MAX_PSE_FRAMES, MAX_PSE_HEIGHT, MAX_PSE_TOTAL_PIXELS, MAX_PSE_WIDTH, MIN_PSE_FPS,
};
pub use track_matte::{
    hidden_track_matte_source_ids, matte_factor_from_channel, raw_matte_channel_value,
    referenced_track_matte_source_ids, validate_sequence_track_matte, ClipTrackMatteSpec,
    TrackMatteMode, MAX_TRACK_MATTE_FEATHER_PX,
};

pub use audio_dsp::{
    clamp_brickwall_stereo, constant_power_pan_gains, equal_power_fade_in, equal_power_fade_out,
    evaluate_pan_keyframes, evaluate_volume_keyframes_db, evaluate_volume_keyframes_gain,
    pitch_shift_stereo_pcm, AudioCompressorSpec, AudioEchoSpec, AudioEqSpec,
    AudioNoiseReductionSpec, AudioPanKeyframe, AudioReverbSpec, AudioVolumeInterpolation,
    AudioVolumeKeyframe, ClipAudioDspProcessor, ClipAudioDspSpec, AUDIO_PAN_EASINGS,
    AUDIO_REVERB_PRESETS, BRICKWALL_LIMITER_CEILING_DB, EQ_HIGH_SHELF_HZ, EQ_LOW_SHELF_HZ,
    EQ_MID_PEAK_HZ, EQ_MID_PEAK_Q, EQ_SHELF_SLOPE, MAX_COMPRESSOR_ATTACK_MS,
    MAX_COMPRESSOR_MAKEUP_DB, MAX_COMPRESSOR_RATIO, MAX_COMPRESSOR_RELEASE_MS,
    MAX_COMPRESSOR_THRESHOLD_DB, MAX_ECHO_DELAY_MS, MAX_ECHO_FEEDBACK, MAX_ECHO_WET_MIX,
    MAX_EQ_BAND_GAIN_DB, MAX_EQ_LOW_CUT_HZ, MAX_NOISE_REDUCTION_FLOOR_DB, MAX_PAN_KEYFRAME_VALUE,
    MAX_PITCH_SEMITONES, MAX_REVERB_DAMPING, MAX_REVERB_DECAY_SEC, MAX_REVERB_PRE_DELAY_MS,
    MAX_REVERB_WET_MIX, MAX_VOLUME_KEYFRAME_DB, MIN_COMPRESSOR_ATTACK_MS, MIN_COMPRESSOR_MAKEUP_DB,
    MIN_COMPRESSOR_RATIO, MIN_COMPRESSOR_RELEASE_MS, MIN_COMPRESSOR_THRESHOLD_DB,
    MIN_ECHO_DELAY_MS, MIN_ECHO_FEEDBACK, MIN_ECHO_WET_MIX, MIN_EQ_BAND_GAIN_DB, MIN_EQ_LOW_CUT_HZ,
    MIN_NOISE_REDUCTION_FLOOR_DB, MIN_PAN_KEYFRAME_VALUE, MIN_PITCH_SEMITONES, MIN_REVERB_DAMPING,
    MIN_REVERB_DECAY_SEC, MIN_REVERB_PRE_DELAY_MS, MIN_REVERB_WET_MIX, MIN_VOLUME_KEYFRAME_DB,
};
pub use audio_mix::{
    db_to_linear_gain, decode_audio_chunk_binary, ducking_window_linear_gain,
    encode_audio_chunk_binary, mix_audio_window, ms_to_frames, stereo_pan_gains, AudioMixPlan,
    AudioTrackPeakTelemetry, DecodedBinaryAudioChunk, DecodedClipAudio, RenderedAudioChunk,
    AUDIO_CHANNELS, AUDIO_CHUNK_FLAG_CLIPPING, AUDIO_CHUNK_FLAG_HAS_AUDIO,
    AUDIO_CHUNK_HEADER_BYTES, AUDIO_CHUNK_MAGIC, AUDIO_SAMPLE_RATE, DEFAULT_PREVIEW_CHUNK_FRAMES,
    MAX_PREVIEW_CHUNK_FRAMES,
};

pub use edl_fcpxml::{
    export_timeline_to_edl, export_timeline_to_fcpxml, import_edl_to_timeline,
    import_fcpxml_to_timeline, merge_interchange_sequence, parse_timecode_to_frame,
    InterchangeExportOptions, InterchangeExportResult, InterchangeImportOptions,
    InterchangeImportResult, InterchangeSummary, TimelineInterchangeFormat, MAX_INTERCHANGE_BYTES,
    MAX_INTERCHANGE_EVENTS, MAX_INTERCHANGE_MARKERS, MAX_INTERCHANGE_TEXT_CHARS,
    MAX_XML_ATTRS_PER_ELEMENT, MAX_XML_DEPTH, MAX_XML_NODES, SUPPORTED_FCPXML_VERSION,
};
pub use export_encoding::{
    AppliedColor, AppliedLoudness, AppliedVideoEncoding, EncoderSpeed, ExportQuality,
    FrameRateMode, FrameRatePlan, LoudnessMeasurement, LoudnessPreset, LoudnessStatus,
    LoudnessTarget, OutputLoudness, ResolvedVideoEncoding, VideoEncodingSettings,
    VideoExportProgress, VideoRateControl,
};
pub use image_sequence::{
    format_sequence_filename, is_png_filename, parse_sequence_filename, GapPolicy,
    ImageSequenceClipSpec, ParsedSequenceFilename, PngSequenceExportOutcome, PngSequenceExportSpec,
    ResolvedSequenceFrame, MAX_IMAGE_SEQUENCE_SLOTS,
};
pub use markers::{
    estimate_beats_from_mono_pcm, BeatDetectionOptions, DetectedBeats, TimelineMarker,
    TimelineMarkerKind, DEFAULT_BEAT_COLOR_HEX, DEFAULT_DOWNBEAT_COLOR_HEX,
};
pub use model3d::{
    is_model3d_path, EvaluatedModel3dCamera, EvaluatedModel3dTransform, Model3dCameraKeyframeSpec,
    Model3dClipMotionPatch, Model3dClipSpec, Model3dEnvironmentPreset,
    Model3dTransformKeyframeSpec,
};
pub use motion_tracking::{
    apply_tracked_mosaic_blur_rgba, compute_required_auto_crop_zoom, compute_stabilization_offsets,
    estimate_camera_motion_across_rgba_frames, evaluate_stabilization_transform,
    evaluate_track_pin_offset, evaluate_tracked_position_with_overrides,
    track_region_across_rgba_frames, AnalysisRgbaFrame, CameraMotionSampleSpec,
    ClipMotionTrackSpec, ClipMotionTrackingSpec, ClipStabilizationSpec, MotionTrackAnalysisOptions,
    MotionTrackAttachmentSpec, MotionTrackManualOverrideSpec, MotionTrackOverrideKeyframeSpec,
    MotionTrackOverrideMode, MotionTrackPinSpec, ResolvedTrackPin, StabilizationAnalysisOptions,
    StabilizationFrameOffset, StabilizationMode, StabilizationOffsetPlan,
    StabilizationSmoothingKernel, TrackPointSpec, TrackingFollowTargetKind, TrackingRegionSpec,
};
pub use particle::{
    evaluate_particle_layer_at_frame, evaluate_particle_layer_at_frame_rational,
    parse_particle_hex_rgba, particles_active_frame_span, particles_active_frame_span_rational,
    EvaluatedParticle, ParticleDensityOverride, ParticleKind, ParticleLayer, ParticleLayerDepth,
    MAX_PARTICLE_ANGLE_DEG, MAX_PARTICLE_DENSITY, MAX_PARTICLE_SIZE_PX, MAX_PARTICLE_SPEED,
    MAX_PARTICLE_WIND_SPEED, MIN_PARTICLE_ANGLE_DEG, MIN_PARTICLE_SIZE_PX, MIN_PARTICLE_SPEED,
    MIN_PARTICLE_WIND_SPEED,
};
pub use preview_cache::{
    build_preview_cache_media_url, collect_visual_source_paths, compute_content_fingerprint_hex,
    is_safe_cache_identifier, is_valid_mp4_header_bytes, parse_mp4_box_header,
    partition_preview_segments, resolve_preview_cache_dimensions,
    slice_sequence_for_preview_segment, CacheBenchmarkReport, CacheBudgetThresholds,
    CacheInvalidationReport, CacheMetricVerdict, CacheMetricsSample, CacheStalenessCheck,
    ContentFingerprintHasher, PreviewCachePlan, PreviewCachePlanner, PreviewCacheScale,
    PreviewCacheSegmentState, PreviewCacheSegmentStatus, SegmentSourceDependency,
    SlicedPreviewSegment, SourceFileFingerprint, DEFAULT_PREVIEW_CACHE_MAX_BYTES,
    PREVIEW_CACHE_SEGMENT_DURATION_MS,
};
pub use pro_edits::{
    map_clip_output_to_source_ms, map_clip_output_to_source_sec, required_source_duration_ms,
    speed_ramp_segments_for_output, vignette_angle_for_intensity, AdjustmentClip,
    AdjustmentPlacement, AudioSplitEdit, ResolvedAudioWindow, ResolvedSpeedRampSegment,
    SpeedKeyframe, SpeedRampSegment, SpeedRampSpec, StyledTransitionSpec, TransitionStyle,
    MAX_ADJUSTMENT_ZOOM, MAX_SPEED_MULTIPLIER, MAX_TRANSITION_DURATION_MS, MIN_ADJUSTMENT_ZOOM,
    MIN_SPEED_MULTIPLIER,
};
pub use rational_time::{
    audit_av_sync_cues, audit_sequence_timebase, format_timecode_for_frame, AvSyncAuditReport,
    AvSyncCueAudit, AvSyncCueSample, MixedFpsClipAudit, RationalFps, SequenceTimebaseAudit,
    TimecodeDisplayMode, MAX_RATIONAL_FPS,
};
pub use render_plan::{
    audio_clip_source_duration_ms, build_clip_audio_decode_filter, format_missing_media_error,
    format_unreadable_media_error, should_composite_behind_particles_in_depth_stage,
    subtitle_overlay_duration_sec, AudioClipPlan, AudioTrackPlan, DuckingWindow, FfmpegInputSpec,
    ReferencedMediaAsset, TimelineRenderPlan, VideoLayerPlan,
};
pub use smooth_zoom::{
    evaluate_blur_radius_at_ms_with_fps, evaluate_keyframes_at_ms_f64,
    evaluate_keyframes_at_ms_f64_with_fps, is_smooth_zoom_eligible, resolve_smooth_zoom_transform,
    resolve_smooth_zoom_transform_with_fps, smooth_zoom_frame_count, SmoothZoomMapping,
};
pub use subtitle_wrap::{
    char_width_factor, estimate_line_width_px, is_line_end_prohibited, is_line_start_prohibited,
    wrap_subtitle_lines,
};
pub use subtitles::{
    build_subtitle_overlay_svg, build_subtitle_overlay_svg_at_ms_with_font,
    build_subtitle_overlay_svg_with_font, evaluate_typewriter_cue_visible_count,
    export_cues_to_srt, format_srt_timestamp, import_cues_from_srt,
    resolve_typewriter_reveal_duration_ms, resolve_typewriter_visible_count_for_total,
    resolve_typewriter_visible_graphemes, split_typewriter_graphemes, subtitle_scale,
    SubtitleAnimation, SubtitleCue, SubtitleMotion, SubtitleMotionPlan, SubtitlePosition,
    SubtitleShift, SubtitleStyle, DEFAULT_SUBTITLE_FONT_WEIGHT, DEFAULT_TYPEWRITER_REVEAL_RATIO,
    MAX_SUBTITLE_FONT_WEIGHT, MAX_SUBTITLE_LETTER_SPACING, MIN_SUBTITLE_FONT_WEIGHT,
    MIN_SUBTITLE_LETTER_SPACING,
};
pub use transform_hierarchy::{
    bake_reparent_transform_at_ms, bake_unparent_transform_at_ms,
    compensate_anchor_change_preserving_visual, detect_parent_cycle,
    evaluate_ancestors_world_matrix_at_ms, evaluate_world_transform_at_ms, validate_anchor_coords,
    world_to_local, Affine2D, BakedHierarchyTransform, ClipTransformHierarchySpec,
    ResolvedClipHierarchy, ResolvedHierarchyAncestor, WorldTransformEvaluation, MAX_ANCHOR_COORD,
    MIN_ANCHOR_COORD,
};
pub use transitions::{
    angled_wipe_mask_alpha, dip_to_color_channel, ffmpeg_angled_wipe_alpha_expr,
    ffmpeg_slide_in_x_expr, glitch_rgb_shifts, hex_to_colorbalance_deltas,
    plan_same_track_transitions, resolve_incoming_transition, slide_in_x_px, spin_angle_rad_at,
    styled_motion_blur_sigma, styled_transition_duration_sec, styled_transition_fade_duration_sec,
    whip_zoom_amount, whip_zoom_in_factor, whip_zoom_out_factor, ActiveLayerTransition,
    IncomingTransition, PreviewTransitionMode, SameTrackTransitionPair,
    StyledPreviewTransitionEffect, TrackClipTransitionInput, ANGLED_WIPE_FEATHER,
};
pub use trim_path::{
    evaluate_trim_path_at_frame, evaluate_trim_path_at_frame_rational, evaluate_trim_path_at_ms,
    evaluate_trim_path_at_ms_rational, parse_trim_path_hex_rgba, trim_paths_active_frame_span,
    trim_paths_active_frame_span_rational, EvaluatedTrimPath, TrimPathAnchor, TrimPathLineCap,
    TrimPathLineJoin, TrimPathMarkerKind, TrimPathMarkerSpec, TrimPathOverlay, TrimPathPoint,
    MAX_TRIM_PATH_MARKER_SIZE_PX, MAX_TRIM_PATH_STROKE_WIDTH_PX, MIN_TRIM_PATH_MARKER_SIZE_PX,
    MIN_TRIM_PATH_STROKE_WIDTH_PX,
};
pub use visibility::{
    clip_is_active_at_frame, collect_renderable_visual_clips, is_subtitle_track_renderable,
    is_visual_clip_renderable, is_visual_track_renderable, resolve_visible_visual_clips_at,
    resolve_visible_visual_clips_at_frame, visual_clip_visible_end_ms, RenderableVisualClipRef,
    VisibleVisualClipRef,
};
pub use voice_cleanup::{
    build_voice_cleanup_ffmpeg_filters, build_voice_cleanup_filter_stages,
    encode_stereo_f32_pcm_to_wav_i16_bytes, HumRemovalMode, VoiceCleanupBiquadKind,
    VoiceCleanupFilterStage, VoiceCleanupProcessor, VoiceCleanupSpec, DEFAULT_DEESSER_FREQ_HZ,
    MAX_CLARITY_BOOST_DB, MAX_DEESSER_FREQ_HZ, MAX_DEESSER_REDUCTION_DB, MAX_RUMBLE_CUT_HZ,
    MAX_VOICE_ISOLATION_PCT, MIN_CLARITY_BOOST_DB, MIN_DEESSER_FREQ_HZ, MIN_DEESSER_REDUCTION_DB,
    MIN_RUMBLE_CUT_HZ, MIN_VOICE_ISOLATION_PCT, VOICE_CLEANUP_PRESET_IDS,
};

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use thiserror::Error;

const DEFAULT_STILL_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "avif", "svg", "bmp", "tif", "tiff",
];
pub const MIN_AUDIO_GAIN_DB: f64 = -60.0;
pub const MAX_AUDIO_GAIN_DB: f64 = 24.0;
pub const MIN_AUDIO_PAN: f64 = -1.0;
pub const MAX_AUDIO_PAN: f64 = 1.0;

pub fn validate_audio_gain_db(field_name: &str, value: f64) -> Result<(), TimelineError> {
    if !value.is_finite() || !(MIN_AUDIO_GAIN_DB..=MAX_AUDIO_GAIN_DB).contains(&value) {
        return Err(TimelineError::InvalidSpec(format!(
            "{field_name} must be finite and within [{MIN_AUDIO_GAIN_DB}, {MAX_AUDIO_GAIN_DB}] dB"
        )));
    }
    Ok(())
}

pub fn validate_audio_pan(pan: f64) -> Result<(), TimelineError> {
    if !pan.is_finite() || !(MIN_AUDIO_PAN..=MAX_AUDIO_PAN).contains(&pan) {
        return Err(TimelineError::InvalidSpec(format!(
            "Track pan must be finite and within [{MIN_AUDIO_PAN}, {MAX_AUDIO_PAN}]"
        )));
    }
    Ok(())
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Error, PartialEq, Eq)]
pub enum TimelineError {
    #[error("Timeline not found for project: {0}")]
    NotFound(String),
    #[error("Track not found: {0}")]
    TrackNotFound(String),
    #[error("Clip not found: {0}")]
    ClipNotFound(String),
    #[error("Keyframe not found: {0}")]
    KeyframeNotFound(String),
    #[error("Effect not found: {0}")]
    EffectNotFound(String),
    #[error("Subtitle cue not found: {0}")]
    SubtitleCueNotFound(String),
    #[error("Invalid timeline specification: {0}")]
    InvalidSpec(String),
    #[error("Timeline storage failure: {0}")]
    Storage(String),
    #[error("Video export failure: {0}")]
    Export(String),
    #[error("Frame preview failure: {0}")]
    Preview(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrackKind {
    Video,
    AudioBgm,
    AudioAmbient,
    AudioSfx,
    Subtitle,
}

impl TrackKind {
    pub fn is_audio(self) -> bool {
        matches!(self, Self::AudioBgm | Self::AudioAmbient | Self::AudioSfx)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimelineBlendMode {
    #[default]
    Normal,
    Multiply,
    Screen,
    Add,
    Overlay,
    Darken,
    Lighten,
}

impl TimelineBlendMode {
    pub fn parse_key(key: &str) -> Result<Self, TimelineError> {
        match key {
            "normal" => Ok(Self::Normal),
            "multiply" => Ok(Self::Multiply),
            "screen" => Ok(Self::Screen),
            "add" | "addition" => Ok(Self::Add),
            "overlay" => Ok(Self::Overlay),
            "darken" => Ok(Self::Darken),
            "lighten" => Ok(Self::Lighten),
            other => Err(TimelineError::InvalidSpec(format!(
                "Invalid blend mode '{other}' (expected one of: normal, multiply, screen, add, overlay, darken, lighten)"
            ))),
        }
    }

    pub fn ffmpeg_mode_name(self) -> Option<&'static str> {
        match self {
            Self::Normal => None,
            Self::Multiply => Some("multiply"),
            Self::Screen => Some("screen"),
            Self::Add => Some("addition"),
            Self::Overlay => Some("overlay"),
            Self::Darken => Some("darken"),
            Self::Lighten => Some("lighten"),
        }
    }

    /// Evaluates W3C / FFmpeg channel blend function `B(base, top)` for normalized RGB in `[0.0, 1.0]`.
    #[inline]
    pub fn blend_channel(self, base: f64, top: f64) -> f64 {
        let b = finite_or(base, 0.0).clamp(0.0, 1.0);
        let t = finite_or(top, 0.0).clamp(0.0, 1.0);
        match self {
            Self::Normal => t,
            Self::Multiply => b * t,
            Self::Screen => 1.0 - (1.0 - b) * (1.0 - t),
            Self::Add => (b + t).min(1.0),
            Self::Overlay => {
                if b < 0.5 {
                    2.0 * b * t
                } else {
                    1.0 - 2.0 * (1.0 - b) * (1.0 - t)
                }
            }
            Self::Darken => b.min(t),
            Self::Lighten => b.max(t),
        }
        .clamp(0.0, 1.0)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClipFitMode {
    #[default]
    Contain,
    Cover,
}

impl ClipFitMode {
    /// Parses the user-facing fit choice. `auto` (and an absent value) means "no explicit
    /// choice", so the next level (track, then automatic rules) decides.
    pub fn parse_choice(key: &str) -> Result<Option<Self>, TimelineError> {
        match key {
            "cover" => Ok(Some(Self::Cover)),
            "contain" => Ok(Some(Self::Contain)),
            "auto" => Ok(None),
            other => Err(TimelineError::InvalidSpec(format!(
                "Invalid fit mode '{other}' (expected one of: cover, contain, auto)"
            ))),
        }
    }
}

/// Resolves whether a video/image clip should fit via `Cover` (fill target box
/// without black bars) or `Contain` (letterbox inside target box).
///
/// Priority: the clip's own `fit_mode`, then the track-level `default_fit_mode`;
/// otherwise full-frame base background clips on portrait canvases
/// (`out_height > out_width`, e.g. 9:16 vertical shorts) automatically default to
/// `Cover` so landscape or 3:4 footage fills the frame cleanly without leaving black
/// bars, while PiP / framed / zoomed-out / rotated overlay clips stay `Contain`.
pub fn resolve_clip_fit_mode(
    clip_fit_mode: Option<ClipFitMode>,
    track_default_fit_mode: Option<ClipFitMode>,
    track_order: usize,
    out_width: u32,
    out_height: u32,
    transform: &ClipTransform,
    effects: &[EffectSpec],
) -> ClipFitMode {
    if let Some(explicit) = clip_fit_mode.or(track_default_fit_mode) {
        return explicit;
    }
    let has_frame_effect = effects
        .iter()
        .any(|e| e.enabled && matches!(e.kind, EffectKind::Border | EffectKind::DropShadow));
    if track_order == 0
        && out_height > out_width
        && transform.zoom >= 0.999
        && transform.rotation_deg.abs() < 0.05
        && !has_frame_effect
    {
        ClipFitMode::Cover
    } else {
        ClipFitMode::Contain
    }
}

/// Size (px) of the box a clip's picture is scaled into before rotation and placement.
///
/// `Contain` letterboxes inside the zoomed canvas box. `Cover` fills the box that the
/// zoomed canvas occupies *after* rotation: for a rotation of θ the box is the bounding
/// box of the canvas rotated by θ, so the rotated picture still reaches every corner of
/// the (zoomed) frame. With zoom < 1 the shrunken frame is covered and the area outside
/// it stays empty on purpose.
pub fn fit_target_box(
    fit_mode: ClipFitMode,
    canvas_w: u32,
    canvas_h: u32,
    zoom: f64,
    rotation_deg: f64,
) -> (f64, f64) {
    let safe_zoom = finite_or(zoom, 1.0);
    let safe_rot = finite_or(rotation_deg, 0.0);
    let frame_w = finite_or(f64::from(canvas_w) * safe_zoom, f64::from(canvas_w)).max(2.0);
    let frame_h = finite_or(f64::from(canvas_h) * safe_zoom, f64::from(canvas_h)).max(2.0);
    match fit_mode {
        ClipFitMode::Contain => (frame_w, frame_h),
        ClipFitMode::Cover => {
            let rad = safe_rot.to_radians();
            let (cos, sin) = (rad.cos().abs(), rad.sin().abs());
            // Snap float noise so 0/90/180/270 degrees keep exact canvas-sized boxes.
            let (cos, sin) = (snap_unit(cos), snap_unit(sin));
            (frame_w * cos + frame_h * sin, frame_w * sin + frame_h * cos)
        }
    }
}

fn finite_or(value: f64, fallback: f64) -> f64 {
    if value.is_finite() {
        value
    } else {
        fallback
    }
}

fn snap_unit(v: f64) -> f64 {
    if v < 1e-9 {
        0.0
    } else if (1.0 - v).abs() < 1e-9 {
        1.0
    } else {
        v
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClipPlacementMode {
    #[default]
    Append,
    Overlay,
    Exact,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AudioMixPreset {
    FullMix,
    MusicOnly,
    VoiceOnly,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TransitionKind {
    CrossDissolve,
    Fade,
    DipToBlack,
    Slide,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TransitionSpec {
    pub kind: TransitionKind,
    pub duration_ms: u32,
}

impl TransitionSpec {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.duration_ms == 0 || self.duration_ms > 10_000 {
            return Err(TimelineError::InvalidSpec(
                "Transition duration must be between 1 and 10000 ms".to_string(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum KeyframeProperty {
    PanX,
    PanY,
    Zoom,
    Rotation,
    Opacity,
    CropX,
    CropY,
    CropWidth,
    CropHeight,
    BlurRadius,
}

#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EasingKind {
    #[default]
    Linear,
    EaseIn,
    EaseOut,
    EaseInOut,
    Hold,
    CubicBezier {
        x1: f64,
        y1: f64,
        x2: f64,
        y2: f64,
    },
}

/// Resolves the effective easing for the segment `[k0, k1]`.
///
/// `EasingKind::Hold` is strictly an outgoing keyframe property (Adobe After Effects style):
/// setting `Hold` on `k0` holds `k0.value` until `k1` regardless of `k1.easing`, while setting
/// `Hold` on `k1` never leaks backward into a preceding `Linear` segment `[k0, k1]`.
pub fn resolve_segment_easing(start_easing: EasingKind, end_easing: EasingKind) -> EasingKind {
    if start_easing != EasingKind::Linear {
        start_easing
    } else if end_easing != EasingKind::Hold {
        end_easing
    } else {
        EasingKind::Linear
    }
}

/// Returns the smallest 0-based local frame index `n` whose integer millisecond timestamp
/// `TimelineSequence::time_ms_for_frame_index(n, fps)` is `>= keyframe_time_ms`.
///
/// For any keyframe placed on a frame boundary (`time_ms_for_frame_index(F, fps)`),
/// this returns `F` exactly for all `fps` in `1..=240`.
pub fn hold_switch_frame_for_time_ms(keyframe_time_ms: u32, fps: u32) -> u64 {
    if keyframe_time_ms == 0 {
        return 0;
    }
    let safe_fps = fps.max(1);
    let mut n = TimelineSequence::frame_index_for_time_ms(keyframe_time_ms, safe_fps);
    while n > 0 && TimelineSequence::time_ms_for_frame_index(n - 1, safe_fps) >= keyframe_time_ms {
        n -= 1;
    }
    while TimelineSequence::time_ms_for_frame_index(n, safe_fps) < keyframe_time_ms {
        n += 1;
    }
    n
}

/// Returns the exact midpoint threshold in seconds `(n_switch - 0.5) / fps` separating the last
/// held frame `(n_switch - 1)` from the switch frame `n_switch`.
pub fn hold_switch_threshold_sec(keyframe_time_ms: u32, fps: u32) -> f64 {
    let safe_fps = f64::from(fps.max(1));
    let n_switch = hold_switch_frame_for_time_ms(keyframe_time_ms, fps);
    if n_switch == 0 {
        -0.5 / safe_fps
    } else {
        ((n_switch as f64) - 0.5) / safe_fps
    }
}

impl EasingKind {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if let Self::CubicBezier { x1, y1, x2, y2 } = *self {
            if !x1.is_finite() || !y1.is_finite() || !x2.is_finite() || !y2.is_finite() {
                return Err(TimelineError::InvalidSpec(
                    "CubicBezier control points must be finite".to_string(),
                ));
            }
            if !(0.0..=1.0).contains(&x1) || !(0.0..=1.0).contains(&x2) {
                return Err(TimelineError::InvalidSpec(format!(
                    "CubicBezier x1 ({x1}) and x2 ({x2}) must be within [0.0, 1.0]"
                )));
            }
            if !(-2.5..=3.5).contains(&y1) || !(-2.5..=3.5).contains(&y2) {
                return Err(TimelineError::InvalidSpec(format!(
                    "CubicBezier y1 ({y1}) and y2 ({y2}) must be within [-2.5, 3.5]"
                )));
            }
        }
        Ok(())
    }

    pub fn apply(self, u: f64) -> f64 {
        let t = finite_or(u, 0.0).clamp(0.0, 1.0);
        match self {
            Self::Linear => t,
            Self::EaseIn => t * t,
            Self::EaseOut => 1.0 - (1.0 - t) * (1.0 - t),
            Self::EaseInOut => t * t * (3.0 - 2.0 * t),
            Self::Hold => {
                if t < 1.0 {
                    0.0
                } else {
                    1.0
                }
            }
            Self::CubicBezier { x1, y1, x2, y2 } => evaluate_cubic_bezier(
                finite_or(x1, 0.0).clamp(0.0, 1.0),
                finite_or(y1, 0.0).clamp(-2.5, 3.5),
                finite_or(x2, 1.0).clamp(0.0, 1.0),
                finite_or(y2, 1.0).clamp(-2.5, 3.5),
                t,
            ),
        }
    }
}

fn cubic_bezier_sample(p1: f64, p2: f64, s: f64) -> f64 {
    let c = 3.0 * p1;
    let b = 3.0 * (p2 - p1) - c;
    let a = 1.0 - c - b;
    ((a * s + b) * s + c) * s
}

fn cubic_bezier_derivative(p1: f64, p2: f64, s: f64) -> f64 {
    let c = 3.0 * p1;
    let b = 3.0 * (p2 - p1) - c;
    let a = 1.0 - c - b;
    (3.0 * a * s + 2.0 * b) * s + c
}

fn evaluate_cubic_bezier(x1: f64, y1: f64, x2: f64, y2: f64, target_x: f64) -> f64 {
    if target_x <= 0.0 {
        return 0.0;
    }
    if target_x >= 1.0 {
        return 1.0;
    }
    if (x1 - y1).abs() < 1e-12 && (x2 - y2).abs() < 1e-12 {
        return target_x;
    }

    let mut lo = 0.0_f64;
    let mut hi = 1.0_f64;
    let mut s = target_x;

    for _ in 0..8 {
        let err = cubic_bezier_sample(x1, x2, s) - target_x;
        if err.abs() < 1e-10 {
            return cubic_bezier_sample(y1, y2, s);
        }
        if err < 0.0 {
            lo = s;
        } else {
            hi = s;
        }
        let dx = cubic_bezier_derivative(x1, x2, s);
        if dx.abs() > 1e-9 {
            let candidate = s - err / dx;
            if candidate > lo && candidate < hi {
                s = candidate;
                continue;
            }
        }
        s = 0.5 * (lo + hi);
    }

    for _ in 0..48 {
        let err = cubic_bezier_sample(x1, x2, s) - target_x;
        if err.abs() < 1e-10 || (hi - lo) < 1e-12 {
            break;
        }
        if err < 0.0 {
            lo = s;
        } else {
            hi = s;
        }
        s = 0.5 * (lo + hi);
    }

    cubic_bezier_sample(y1, y2, s)
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct KeyframePatch {
    pub time_ms: Option<u32>,
    pub value: Option<f64>,
    pub easing: Option<EasingKind>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct KeyframeSpec {
    pub id: String,
    pub property: KeyframeProperty,
    pub time_ms: u32,
    pub value: f64,
    #[serde(default)]
    pub easing: EasingKind,
}

impl KeyframeSpec {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.id.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "Keyframe id must not be empty".to_string(),
            ));
        }
        if !self.value.is_finite() {
            return Err(TimelineError::InvalidSpec(
                "Keyframe value must be finite".to_string(),
            ));
        }
        let valid = match self.property {
            KeyframeProperty::PanX | KeyframeProperty::PanY => (-4.0..=4.0).contains(&self.value),
            KeyframeProperty::Zoom => (0.1..=10.0).contains(&self.value),
            KeyframeProperty::Rotation => (-3600.0..=3600.0).contains(&self.value),
            KeyframeProperty::Opacity => (0.0..=1.0).contains(&self.value),
            KeyframeProperty::CropX | KeyframeProperty::CropY => (0.0..=1.0).contains(&self.value),
            KeyframeProperty::CropWidth | KeyframeProperty::CropHeight => {
                (0.01..=1.0).contains(&self.value)
            }
            KeyframeProperty::BlurRadius => (0.0..=50.0).contains(&self.value),
        };
        if !valid {
            return Err(TimelineError::InvalidSpec(format!(
                "Keyframe value {} is out of range for {:?}",
                self.value, self.property
            )));
        }
        self.easing.validate()?;
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EffectKind {
    GaussianBlur,
    Glow,
    DropShadow,
    Border,
    Vignette,
    Speed,
    ChromaKey,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EffectSpec {
    pub id: String,
    pub kind: EffectKind,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub intensity: f64,
    #[serde(default)]
    pub color_hex: Option<String>,
    #[serde(default)]
    pub secondary: Option<f64>,
}

impl EffectSpec {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.id.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "Effect id must not be empty".to_string(),
            ));
        }
        if !self.intensity.is_finite() {
            return Err(TimelineError::InvalidSpec(
                "Effect intensity must be finite".to_string(),
            ));
        }
        let valid = match self.kind {
            EffectKind::GaussianBlur => (0.0..=50.0).contains(&self.intensity),
            EffectKind::Glow => (0.0..=1.0).contains(&self.intensity),
            EffectKind::DropShadow => (0.0..=1.0).contains(&self.intensity),
            EffectKind::Border => (0.0..=128.0).contains(&self.intensity),
            EffectKind::Vignette => (0.0..=1.0).contains(&self.intensity),
            EffectKind::Speed => (0.1..=8.0).contains(&self.intensity),
            EffectKind::ChromaKey => (0.01..=1.0).contains(&self.intensity),
        };
        if !valid {
            return Err(TimelineError::InvalidSpec(format!(
                "Effect intensity {} is out of range for {:?}",
                self.intensity, self.kind
            )));
        }
        if let Some(sec) = self.secondary {
            if !sec.is_finite() || !(-100.0..=100.0).contains(&sec) {
                return Err(TimelineError::InvalidSpec(
                    "Effect secondary parameter must be finite and within [-100, 100]".to_string(),
                ));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClipTransform {
    pub crop_x: f64,
    pub crop_y: f64,
    pub crop_width: f64,
    pub crop_height: f64,
    pub zoom: f64,
    pub pan_x: f64,
    pub pan_y: f64,
    #[serde(default)]
    pub rotation_deg: f64,
    pub opacity: f64,
}

impl Default for ClipTransform {
    fn default() -> Self {
        Self {
            crop_x: 0.0,
            crop_y: 0.0,
            crop_width: 1.0,
            crop_height: 1.0,
            zoom: 1.0,
            pan_x: 0.0,
            pan_y: 0.0,
            rotation_deg: 0.0,
            opacity: 1.0,
        }
    }
}

impl ClipTransform {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if !(0.0..=1.0).contains(&self.crop_x)
            || !(0.0..=1.0).contains(&self.crop_y)
            || self.crop_width <= 0.0
            || self.crop_height <= 0.0
            || self.crop_x + self.crop_width > 1.000_1
            || self.crop_y + self.crop_height > 1.000_1
        {
            return Err(TimelineError::InvalidSpec(
                "Normalized clip crop bounds must remain within [0.0, 1.0]".to_string(),
            ));
        }
        if !self.zoom.is_finite() || !(0.1..=10.0).contains(&self.zoom) {
            return Err(TimelineError::InvalidSpec(
                "Clip zoom must be between 0.1 and 10.0".to_string(),
            ));
        }
        if !self.rotation_deg.is_finite() || !(-3600.0..=3600.0).contains(&self.rotation_deg) {
            return Err(TimelineError::InvalidSpec(
                "Clip rotation must be between -3600 and 3600 degrees".to_string(),
            ));
        }
        if !self.opacity.is_finite() || !(0.0..=1.0).contains(&self.opacity) {
            return Err(TimelineError::InvalidSpec(
                "Clip opacity must be between 0.0 and 1.0".to_string(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClipColorAdjustment {
    pub exposure: f64,
    pub contrast: f64,
    pub highlights: f64,
    pub shadows: f64,
    pub saturation: f64,
    pub temperature: f64,
    pub tint: f64,
}

impl Default for ClipColorAdjustment {
    fn default() -> Self {
        Self {
            exposure: 0.0,
            contrast: 0.0,
            highlights: 0.0,
            shadows: 0.0,
            saturation: 0.0,
            temperature: 0.0,
            tint: 0.0,
        }
    }
}

impl ClipColorAdjustment {
    pub fn validate(&self) -> Result<(), TimelineError> {
        let fields = [
            ("exposure", self.exposure, -5.0, 5.0),
            ("contrast", self.contrast, -1.0, 1.0),
            ("highlights", self.highlights, -1.0, 1.0),
            ("shadows", self.shadows, -1.0, 1.0),
            ("saturation", self.saturation, -1.0, 1.0),
            ("temperature", self.temperature, -1.0, 1.0),
            ("tint", self.tint, -1.0, 1.0),
        ];
        for (name, val, min, max) in fields {
            if !val.is_finite() || val < min || val > max {
                return Err(TimelineError::InvalidSpec(format!(
                    "Clip adjustment {name} must be within [{min}, {max}]"
                )));
            }
        }
        Ok(())
    }

    /// 基本色調補正 7 項目のいずれかが非ゼロ（しきい値 `1e-4` 以上）か判定する。
    pub fn is_neutral(&self) -> bool {
        self.exposure.abs() < 1e-4
            && self.contrast.abs() < 1e-4
            && self.highlights.abs() < 1e-4
            && self.shadows.abs() < 1e-4
            && self.saturation.abs() < 1e-4
            && self.temperature.abs() < 1e-4
            && self.tint.abs() < 1e-4
    }
}

pub const PRESET_KEYFRAME_ID_PREFIX: &str = "preset_kf:";
pub const PRESET_EFFECT_ID_PREFIX: &str = "preset_fx:";

#[derive(Debug, Clone, PartialEq)]
pub struct ClipCropPatch {
    pub crop_x: f64,
    pub crop_y: f64,
    pub crop_width: f64,
    pub crop_height: f64,
    pub fit_mode: ClipFitMode,
}

/// Atomic bundle of clip-level updates produced from a decomposed preset.
///
/// Only preset-owned keyframes/effects matching `slot_key` are replaced, so
/// manually authored keyframes/effects and presets from other categories stay intact.
#[derive(Debug, Clone, PartialEq)]
pub struct ClipPresetPatch {
    pub slot_key: String,
    pub replace_slot_keyframes: bool,
    pub replace_slot_effects: bool,
    pub color_adjustment: Option<ClipColorAdjustment>,
    pub crop: Option<ClipCropPatch>,
    pub keyframes: Vec<KeyframeSpec>,
    pub effects: Vec<EffectSpec>,
    pub styled_transition: Option<StyledTransitionSpec>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TimelineClip {
    pub id: String,
    pub name: String,
    pub source_path: String,
    pub start_ms: u32,
    pub duration_ms: u32,
    pub source_in_ms: u32,
    pub transform: ClipTransform,
    pub adjustment: ClipColorAdjustment,
    pub transition_in: Option<TransitionSpec>,
    #[serde(default)]
    pub keyframes: Vec<KeyframeSpec>,
    #[serde(default)]
    pub effects: Vec<EffectSpec>,
    pub volume_db: f64,
    #[serde(default)]
    pub audio_gain_db: f64,
    #[serde(default)]
    pub fade_in_ms: u32,
    #[serde(default)]
    pub fade_out_ms: u32,
    /// Silences every sound taken from this clip (its own audio, J/L split audio and
    /// detached split audio). The picture of a video/photo clip is still drawn.
    pub muted: bool,
    /// Explicit cover/contain choice for this clip; `None` defers to the track default
    /// and then to the automatic rules in [`resolve_clip_fit_mode`].
    #[serde(default)]
    pub fit_mode: Option<ClipFitMode>,
    /// Optional 0-based start frame index for frame-accurate video clips.
    /// Legacy `.sht` files and audio clips omit this (`None`) and remain millisecond-based.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_frame: Option<u64>,
    /// Optional positive display duration in frames for frame-accurate video clips.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_frames: Option<u64>,
    /// Optional 0-based source-in frame index for frame-accurate video clips.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_in_frame: Option<u64>,
}

impl TimelineClip {
    pub fn end_ms(&self) -> u32 {
        self.start_ms.saturating_add(self.duration_ms)
    }

    pub fn has_frame_timing(&self) -> bool {
        self.start_frame.is_some() || self.duration_frames.is_some()
    }

    /// Returns the half-open integer frame range `[start_frame, end_frame)` when this clip
    /// uses frame-based timing, or `None` for legacy millisecond-based clips.
    pub fn effective_frame_range(&self, fps: u32) -> Option<(u64, u64)> {
        self.effective_frame_range_rational(RationalFps::from_integer(fps))
    }

    /// Returns the half-open integer frame range `[start_frame, end_frame)` under a rational
    /// sequence timebase when this clip uses frame-based timing, or `None` for legacy ms clips.
    pub fn effective_frame_range_rational(&self, rate: RationalFps) -> Option<(u64, u64)> {
        if !self.has_frame_timing() {
            return None;
        }
        let sf = self
            .start_frame
            .unwrap_or_else(|| rate.time_ms_to_frame(self.start_ms));
        let df = self
            .duration_frames
            .unwrap_or_else(|| rate.duration_ms_to_frame_count(self.duration_ms))
            .max(1);
        Some((sf, sf.saturating_add(df)))
    }

    /// Returns the effective end timestamp (ms), accounting for frame-based ranges so timeline
    /// duration always covers every active frame.
    pub fn effective_end_ms(&self, fps: u32) -> u32 {
        self.effective_end_ms_rational(RationalFps::from_integer(fps))
    }

    /// Returns the effective end timestamp (ms) under a rational sequence timebase.
    pub fn effective_end_ms_rational(&self, rate: RationalFps) -> u32 {
        if let Some((_, ef)) = self.effective_frame_range_rational(rate) {
            self.end_ms().max(rate.frame_to_time_ms(ef))
        } else {
            self.end_ms()
        }
    }

    /// Synchronizes `start_ms` / `duration_ms` / `source_in_ms` from explicit frame fields
    /// while preserving frame fields as the authoritative source of truth.
    pub fn sync_ms_from_frames(&mut self, fps: u32) {
        self.sync_ms_from_frames_rational(RationalFps::from_integer(fps));
    }

    /// Synchronizes `start_ms` / `duration_ms` / `source_in_ms` from explicit frame fields
    /// using an exact rational timebase (`RationalFps`) without cumulative rounding drift.
    pub fn sync_ms_from_frames_rational(&mut self, rate: RationalFps) {
        if self.has_frame_timing() {
            let sf = self
                .start_frame
                .unwrap_or_else(|| rate.time_ms_to_frame(self.start_ms));
            let df = self
                .duration_frames
                .unwrap_or_else(|| rate.duration_ms_to_frame_count(self.duration_ms))
                .max(1);
            self.start_frame = Some(sf);
            self.duration_frames = Some(df);
            let start_ms = rate.frame_to_time_ms(sf);
            let end_ms = rate.frame_to_time_ms(sf.saturating_add(df));
            self.start_ms = start_ms;
            self.duration_ms = end_ms.saturating_sub(start_ms).max(1);
        }
        if let Some(sif) = self.source_in_frame {
            self.source_in_ms = rate.frame_to_time_ms(sif);
        }
    }

    pub fn effective_audio_gain_db(&self) -> f64 {
        finite_or(
            finite_or(self.volume_db, 0.0) + finite_or(self.audio_gain_db, 0.0),
            0.0,
        )
    }

    pub fn effective_speed(&self) -> f64 {
        self.effects
            .iter()
            .rev()
            .find(|effect| effect.enabled && effect.kind == EffectKind::Speed)
            .map_or(1.0, |effect| {
                if effect.intensity.is_finite() {
                    effect.intensity.clamp(0.1, 8.0)
                } else {
                    1.0
                }
            })
    }

    pub fn evaluate_transform_at(&self, local_time_ms: u32) -> ClipTransform {
        let mut out = self.transform.clone();
        if let Some(v) = self.evaluate_property(KeyframeProperty::PanX, local_time_ms) {
            out.pan_x = v;
        }
        if let Some(v) = self.evaluate_property(KeyframeProperty::PanY, local_time_ms) {
            out.pan_y = v;
        }
        if let Some(v) = self.evaluate_property(KeyframeProperty::Zoom, local_time_ms) {
            out.zoom = v.clamp(0.1, 10.0);
        }
        if let Some(v) = self.evaluate_property(KeyframeProperty::Rotation, local_time_ms) {
            out.rotation_deg = v;
        }
        if let Some(v) = self.evaluate_property(KeyframeProperty::Opacity, local_time_ms) {
            out.opacity = v.clamp(0.0, 1.0);
        }
        if let Some(v) = self.evaluate_property(KeyframeProperty::CropX, local_time_ms) {
            out.crop_x = v.clamp(0.0, 0.99);
        }
        if let Some(v) = self.evaluate_property(KeyframeProperty::CropY, local_time_ms) {
            out.crop_y = v.clamp(0.0, 0.99);
        }
        if let Some(v) = self.evaluate_property(KeyframeProperty::CropWidth, local_time_ms) {
            out.crop_width = v.clamp(0.01, (1.0 - out.crop_x).max(0.01));
        }
        if let Some(v) = self.evaluate_property(KeyframeProperty::CropHeight, local_time_ms) {
            out.crop_height = v.clamp(0.01, (1.0 - out.crop_y).max(0.01));
        }
        out
    }

    pub fn has_hold_keyframe(&self) -> bool {
        self.keyframes
            .iter()
            .any(|kf| kf.easing == EasingKind::Hold)
    }

    /// クリップに明示登録された `GaussianBlur` エフェクトがすべて無効化されているかを返す。
    pub fn is_blur_effect_explicitly_disabled(&self) -> bool {
        let mut found = false;
        for effect in &self.effects {
            if effect.kind == EffectKind::GaussianBlur {
                found = true;
                if effect.enabled {
                    return false;
                }
            }
        }
        found
    }

    /// `KeyframeProperty::BlurRadius` のキーフレームが 1 点以上あり、かつぼかしエフェクトが
    /// 明示無効化されていないかを返す。
    pub fn has_keyframed_blur(&self) -> bool {
        !self.is_blur_effect_explicitly_disabled()
            && self
                .keyframes
                .iter()
                .any(|kf| kf.property == KeyframeProperty::BlurRadius)
    }

    /// 指定ローカル時刻（ms）でのキーフレームぼかし強度（0.0..=50.0）を評価する。
    /// 変化点（`BlurRadius` キーフレーム）がない場合は `None` を返し従来の一定ぼかしを保つ。
    pub fn evaluate_blur_radius_at_ms(&self, local_time_ms: f64, fps: Option<u32>) -> Option<f64> {
        evaluate_blur_radius_at_ms_with_fps(&self.keyframes, &self.effects, local_time_ms, fps)
    }

    pub fn evaluate_property(&self, property: KeyframeProperty, local_time_ms: u32) -> Option<f64> {
        let mut points: Vec<&KeyframeSpec> = self
            .keyframes
            .iter()
            .filter(|kf| kf.property == property)
            .collect();
        if points.is_empty() {
            return None;
        }
        points.sort_by_key(|kf| kf.time_ms);

        if local_time_ms <= points[0].time_ms {
            return Some(points[0].value);
        }
        let last = points[points.len() - 1];
        if local_time_ms >= last.time_ms {
            return Some(last.value);
        }

        for pair in points.windows(2) {
            let k0 = pair[0];
            let k1 = pair[1];
            if local_time_ms >= k0.time_ms && local_time_ms <= k1.time_ms {
                let span = k1.time_ms.saturating_sub(k0.time_ms);
                if span == 0 {
                    return Some(k1.value);
                }
                let easing = resolve_segment_easing(k0.easing, k1.easing);
                if easing == EasingKind::Hold {
                    return if local_time_ms < k1.time_ms {
                        Some(k0.value)
                    } else {
                        Some(k1.value)
                    };
                }
                let raw_u = f64::from(local_time_ms - k0.time_ms) / f64::from(span);
                let eased = easing.apply(raw_u);
                return Some(k0.value + (k1.value - k0.value) * eased);
            }
        }
        Some(last.value)
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.id.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "Clip id must not be empty".to_string(),
            ));
        }
        if self.name.trim().is_empty() || self.source_path.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "Clip name and source path must not be empty".to_string(),
            ));
        }
        if self.duration_ms == 0 {
            return Err(TimelineError::InvalidSpec(
                "Clip duration must be positive".to_string(),
            ));
        }
        if self.duration_frames == Some(0) {
            return Err(TimelineError::InvalidSpec(
                "Clip duration_frames must be positive".to_string(),
            ));
        }
        self.transform.validate()?;
        self.adjustment.validate()?;
        if let Some(ref tr) = self.transition_in {
            tr.validate()?;
        }
        for kf in &self.keyframes {
            kf.validate()?;
        }
        for effect in &self.effects {
            effect.validate()?;
        }
        validate_audio_gain_db("Clip volume_db", self.volume_db)?;
        validate_audio_gain_db("Clip audio_gain_db", self.audio_gain_db)?;
        if u64::from(self.fade_in_ms) + u64::from(self.fade_out_ms) > u64::from(self.duration_ms) {
            return Err(TimelineError::InvalidSpec(format!(
                "Clip fade_in_ms ({}) + fade_out_ms ({}) must not exceed clip duration_ms ({})",
                self.fade_in_ms, self.fade_out_ms, self.duration_ms
            )));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DuckingRule {
    pub id: String,
    pub trigger_track_id: String,
    pub target_track_id: String,
    pub attenuation_db: f64,
    pub attack_ms: u32,
    pub release_ms: u32,
    pub enabled: bool,
}

impl DuckingRule {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.trigger_track_id == self.target_track_id {
            return Err(TimelineError::InvalidSpec(
                "Ducking trigger and target tracks must differ".to_string(),
            ));
        }
        if !self.attenuation_db.is_finite() || !(-48.0..=-1.0).contains(&self.attenuation_db) {
            return Err(TimelineError::InvalidSpec(
                "Ducking attenuation_db must be between -48.0 and -1.0 dB".to_string(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TimelineTrack {
    pub id: String,
    pub name: String,
    pub kind: TrackKind,
    /// On an audio track this silences the track. On a video track it hides every
    /// clip's picture as well (unlike `TimelineClip::muted`, which only drops sound).
    pub muted: bool,
    pub solo: bool,
    #[serde(default = "default_true")]
    pub visible: bool,
    pub volume_db: f64,
    #[serde(default)]
    pub gain_db: f64,
    #[serde(default)]
    pub pan: f64,
    pub clips: Vec<TimelineClip>,
    #[serde(default)]
    pub subtitle_cues: Vec<SubtitleCue>,
    #[serde(default)]
    pub default_fit_mode: Option<ClipFitMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_subtitle_style: Option<SubtitleStyle>,
}

impl TimelineTrack {
    pub fn effective_gain_db(&self) -> f64 {
        finite_or(
            finite_or(self.volume_db, 0.0) + finite_or(self.gain_db, 0.0),
            0.0,
        )
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        validate_audio_gain_db("Track volume_db", self.volume_db)?;
        validate_audio_gain_db("Track gain_db", self.gain_db)?;
        validate_audio_pan(self.pan)?;
        for clip in &self.clips {
            clip.validate()?;
        }
        for cue in &self.subtitle_cues {
            cue.validate()?;
        }
        if let Some(ref style) = self.default_subtitle_style {
            style.validate()?;
        }
        Ok(())
    }

    pub fn tail_ms(&self) -> u32 {
        self.clips
            .iter()
            .map(TimelineClip::end_ms)
            .max()
            .unwrap_or(0)
    }

    pub fn has_overlap(
        &self,
        start_ms: u32,
        duration_ms: u32,
        ignore_clip_id: Option<&str>,
    ) -> bool {
        let end_ms = start_ms.saturating_add(duration_ms);
        self.clips.iter().any(|existing| {
            if ignore_clip_id.is_some_and(|ignore| existing.id == ignore) {
                return false;
            }
            existing.start_ms < end_ms && start_ms < existing.end_ms()
        })
    }

    /// Finds a guaranteed non-overlapping start timestamp on this track at or near `desired_start_ms`.
    pub fn resolve_non_overlapping_start(
        &self,
        desired_start_ms: u32,
        duration_ms: u32,
        ignore_clip_id: Option<&str>,
    ) -> u32 {
        if !self.has_overlap(desired_start_ms, duration_ms, ignore_clip_id) {
            return desired_start_ms;
        }
        let mut others: Vec<&TimelineClip> = self
            .clips
            .iter()
            .filter(|c| ignore_clip_id.is_none_or(|ignore| c.id != ignore))
            .collect();
        others.sort_by_key(|c| c.start_ms);

        let mut candidate = desired_start_ms;
        for existing in &others {
            let cand_end = candidate.saturating_add(duration_ms);
            if existing.start_ms < cand_end && candidate < existing.end_ms() {
                candidate = existing.end_ms();
            }
        }
        candidate
    }

    pub fn has_frame_overlap(
        &self,
        start_frame: u64,
        duration_frames: u64,
        fps: u32,
        ignore_clip_id: Option<&str>,
    ) -> bool {
        self.has_frame_overlap_rational(
            start_frame,
            duration_frames,
            RationalFps::from_integer(fps),
            ignore_clip_id,
        )
    }

    pub fn has_frame_overlap_rational(
        &self,
        start_frame: u64,
        duration_frames: u64,
        rate: RationalFps,
        ignore_clip_id: Option<&str>,
    ) -> bool {
        let end_frame = start_frame.saturating_add(duration_frames.max(1));
        let start_ms = rate.frame_to_time_ms(start_frame);
        let end_ms = rate.frame_to_time_ms(end_frame).max(start_ms + 1);
        self.clips.iter().any(|existing| {
            if ignore_clip_id.is_some_and(|ignore| existing.id == ignore) {
                return false;
            }
            if let Some((es, ee)) = existing.effective_frame_range_rational(rate) {
                es < end_frame && start_frame < ee
            } else {
                existing.start_ms < end_ms && start_ms < existing.end_ms()
            }
        })
    }

    /// Finds a guaranteed non-overlapping start frame on this track at or near `desired_start_frame`.
    pub fn resolve_non_overlapping_start_frame(
        &self,
        desired_start_frame: u64,
        duration_frames: u64,
        fps: u32,
        ignore_clip_id: Option<&str>,
    ) -> u64 {
        self.resolve_non_overlapping_start_frame_rational(
            desired_start_frame,
            duration_frames,
            RationalFps::from_integer(fps),
            ignore_clip_id,
        )
    }

    pub fn resolve_non_overlapping_start_frame_rational(
        &self,
        desired_start_frame: u64,
        duration_frames: u64,
        rate: RationalFps,
        ignore_clip_id: Option<&str>,
    ) -> u64 {
        let dur_frames = duration_frames.max(1);
        if !self.has_frame_overlap_rational(desired_start_frame, dur_frames, rate, ignore_clip_id) {
            return desired_start_frame;
        }
        let mut others: Vec<(u64, u64)> = self
            .clips
            .iter()
            .filter(|c| ignore_clip_id.is_none_or(|ignore| c.id != ignore))
            .map(|c| {
                c.effective_frame_range_rational(rate).unwrap_or_else(|| {
                    let s = rate.time_ms_to_frame(c.start_ms);
                    let e = rate.time_ms_to_frame(c.end_ms()).max(s + 1);
                    (s, e)
                })
            })
            .collect();
        others.sort_by_key(|&(s, _)| s);

        let mut candidate = desired_start_frame;
        for (es, ee) in others {
            let cand_end = candidate.saturating_add(dur_frames);
            if es < cand_end && candidate < ee {
                candidate = ee;
            }
        }
        candidate
    }

    pub fn tail_frame(&self, fps: u32) -> u64 {
        self.tail_frame_rational(RationalFps::from_integer(fps))
    }

    pub fn tail_frame_rational(&self, rate: RationalFps) -> u64 {
        self.clips
            .iter()
            .map(|clip| {
                clip.effective_frame_range_rational(rate)
                    .map_or_else(|| rate.time_ms_to_frame(clip.end_ms()), |(_, ef)| ef)
            })
            .max()
            .unwrap_or(0)
    }

    pub fn sort_clips(&mut self) {
        self.clips.sort_by_key(|clip| {
            (
                clip.start_ms,
                clip.start_frame.unwrap_or(0),
                clip.id.clone(),
            )
        });
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TimelineSequence {
    pub project_id: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub active_mix_preset: AudioMixPreset,
    pub tracks: Vec<TimelineTrack>,
    pub ducking_rules: Vec<DuckingRule>,
    #[serde(default)]
    pub adjustment_clips: Vec<AdjustmentClip>,
    /// Non-destructive animated Trim Paths (progressive line drawing + tip-following marker) persisted in `.sht`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub trim_paths: Vec<TrimPathOverlay>,
    /// Non-destructive deterministic Rain/Confetti particle layers persisted in `.sht`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub particle_layers: Vec<ParticleLayer>,
    /// Shared 2.5D multi-plane depth camera & rack-focus Depth-of-Field specification persisted in `.sht`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub depth_camera: Option<DepthCameraSpec>,
    /// Per-clip 2.5D depth plane placement (foreground / subject / background Z distance, offset, scale, tilt).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub clip_depth_planes: BTreeMap<String, ClipDepthPlaneSpec>,
    #[serde(default)]
    pub audio_split_edits: Vec<AudioSplitEdit>,
    #[serde(default)]
    pub speed_ramps: Vec<SpeedRampSpec>,
    #[serde(default)]
    pub styled_transitions: Vec<StyledTransitionSpec>,
    #[serde(default)]
    pub markers: Vec<TimelineMarker>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub clip_blend_modes: BTreeMap<String, TimelineBlendMode>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub clip_audio_dsp: BTreeMap<String, ClipAudioDspSpec>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub clip_model3d: BTreeMap<String, Model3dClipSpec>,
    /// Declarative scene overlay specifications attached to generated overlay clips
    /// (stored as JSON values to keep `timeline::domain` decoupled from `presets::domain`).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub clip_scene_overlays: BTreeMap<String, Vec<serde_json::Value>>,
    /// Per-clip advanced color grading specifications (Film Look, Node Graph, HSL Qualifier,
    /// Selective Color Curves, Power Windows, 3D/1D `.cube` LUT).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub clip_advanced_color: BTreeMap<String, ClipAdvancedColorSpec>,
    /// Per-clip Chroma Key / Luma Key specifications persisted inside `.sht`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub clip_keyers: BTreeMap<String, ClipKeyerSpec>,
    /// Per-clip Video Stabilization, 2D Motion Tracking & Overlay Pin specifications persisted inside `.sht`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub clip_motion_tracking: BTreeMap<String, ClipMotionTrackingSpec>,
    /// Per-clip Anchor Point (pivot) and parent-child 2D transform hierarchy persisted inside `.sht`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub clip_transform_hierarchy: BTreeMap<String, ClipTransformHierarchySpec>,
    /// Per-clip Track Matte (Alpha / Luma matte & inverted) specifications persisted inside `.sht`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub clip_track_mattes: BTreeMap<String, ClipTrackMatteSpec>,
    /// Optional per-clip scene setting references (characters, location, costume) persisted inside `.sht`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub clip_scene_settings: BTreeMap<String, ClipSceneSettingRefs>,
    /// Per-clip transparent PNG image sequence specifications persisted inside `.sht`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub clip_image_sequences: BTreeMap<String, ImageSequenceClipSpec>,
    /// Optional cel timesheet for 24fps animation layers (Issue #490).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cel_timesheet: Option<cel_timesheet::CelTimesheetSpec>,
    /// Project-embedded custom `.cube` LUT library persisted inside `.sht`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub custom_luts: BTreeMap<String, CustomLutEntry>,
    /// Optional project-wide default karaoke / broadcast subtitle styling.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_karaoke_subtitle: Option<KaraokeSubtitleSpec>,
    /// Per-track (and `"master"` bus) Fairlight Voice Cleanup specifications persisted inside `.sht`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub track_voice_cleanup: BTreeMap<String, VoiceCleanupSpec>,
    /// Authoritative 1-level nested compound clip definitions persisted inside `.sht`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub compound_definitions: BTreeMap<String, CompoundClipDefinition>,
    /// Optional per-instance metadata (usage role & episode label) for compound proxy clips.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub compound_instance_metadata: BTreeMap<String, CompoundInstanceMeta>,
    /// Persisted automated edit transaction journal for idempotent retries, conflict stops,
    /// and one-shot atomic undo (Issue #481).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub edit_transactions: Vec<idempotent_tx::EditTransactionRecord>,
    /// Optional exact rational delivery frame rate numerator (e.g. `24000` for 23.976fps,
    /// `30000` for 29.97fps). Omitted in legacy integer-fps `.sht` files for 100% compatibility.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fps_num: Option<u32>,
    /// Optional exact rational delivery frame rate denominator (e.g. `1001` for NTSC rates).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fps_den: Option<u32>,
    /// Whether SMPTE Drop-Frame timecode (`;`) is enabled for 29.97 / 59.94 sequences.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub drop_frame_timecode: bool,
    /// Optional per-clip original capture frame rate (`source_fps_num / source_fps_den`)
    /// separated from the sequence delivery rate so mixed-fps timelines stay drift-free.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub clip_source_fps: BTreeMap<String, RationalFps>,
    pub revision: u32,
}

impl TimelineSequence {
    pub fn default_studio_layout(project_id: String, width: u32, height: u32, fps: u32) -> Self {
        let tracks = vec![
            new_track("v1", "Video 1 (Main)", TrackKind::Video),
            new_track("v2", "Video 2 (Overlay / PiP)", TrackKind::Video),
            new_track("sub_1", "Subtitle 1", TrackKind::Subtitle),
            new_track("a_bgm", "BGM (Music)", TrackKind::AudioBgm),
            new_track("a_ambient", "Ambient / Voice", TrackKind::AudioAmbient),
            new_track("a_sfx", "SFX", TrackKind::AudioSfx),
        ];
        Self {
            project_id,
            width,
            height,
            fps,
            active_mix_preset: AudioMixPreset::FullMix,
            tracks,
            ducking_rules: Vec::new(),
            adjustment_clips: Vec::new(),
            trim_paths: Vec::new(),
            particle_layers: Vec::new(),
            depth_camera: None,
            clip_depth_planes: BTreeMap::new(),
            audio_split_edits: Vec::new(),
            speed_ramps: Vec::new(),
            styled_transitions: Vec::new(),
            markers: Vec::new(),
            clip_blend_modes: BTreeMap::new(),
            clip_audio_dsp: BTreeMap::new(),
            clip_model3d: BTreeMap::new(),
            clip_scene_overlays: BTreeMap::new(),
            clip_advanced_color: BTreeMap::new(),
            clip_keyers: BTreeMap::new(),
            clip_motion_tracking: BTreeMap::new(),
            clip_transform_hierarchy: BTreeMap::new(),
            clip_track_mattes: BTreeMap::new(),
            clip_scene_settings: BTreeMap::new(),
            clip_image_sequences: BTreeMap::new(),
            cel_timesheet: None,
            custom_luts: BTreeMap::new(),
            default_karaoke_subtitle: None,
            track_voice_cleanup: BTreeMap::new(),
            compound_definitions: BTreeMap::new(),
            compound_instance_metadata: BTreeMap::new(),
            edit_transactions: Vec::new(),
            fps_num: None,
            fps_den: None,
            drop_frame_timecode: false,
            clip_source_fps: BTreeMap::new(),
            revision: 1,
        }
    }

    /// Returns the authoritative rational delivery frame rate (`fps_num / fps_den`, falling back
    /// to integer `fps / 1` for legacy `.sht` files).
    pub fn rational_fps(&self) -> RationalFps {
        RationalFps::from_optional_pair(self.fps_num, self.fps_den, self.fps)
    }

    /// Sets the sequence delivery frame rate to an exact `RationalFps` and optional Drop-Frame mode.
    /// Frame-timed video clips re-derive `start_ms`/`duration_ms` from their integer frame indices;
    /// legacy ms clips, audio clips, beat markers, and subtitle cues are never shifted.
    pub fn set_rational_fps(
        &mut self,
        rate: RationalFps,
        drop_frame: bool,
    ) -> Result<(), TimelineError> {
        let normalized = RationalFps::new(rate.num, rate.den)?;
        self.fps = normalized.nominal_int_fps();
        if normalized.is_fractional() {
            self.fps_num = Some(normalized.num);
            self.fps_den = Some(normalized.den);
        } else {
            self.fps_num = None;
            self.fps_den = None;
        }
        self.drop_frame_timecode = drop_frame && normalized.supports_drop_frame();
        for track in &mut self.tracks {
            if track.kind == TrackKind::Video {
                for clip in &mut track.clips {
                    if clip.has_frame_timing() {
                        clip.sync_ms_from_frames_rational(normalized);
                    }
                }
            }
        }
        Ok(())
    }

    /// Records or clears the original capture frame rate for an existing clip.
    pub fn set_clip_source_fps(
        &mut self,
        clip_id: &str,
        rate: Option<RationalFps>,
    ) -> Result<(), TimelineError> {
        if !self.clip_id_exists(clip_id) {
            return Err(TimelineError::ClipNotFound(clip_id.to_string()));
        }
        match rate {
            Some(raw) => {
                let validated = RationalFps::new(raw.num, raw.den)?;
                self.clip_source_fps.insert(clip_id.to_string(), validated);
            }
            None => {
                self.clip_source_fps.remove(clip_id);
            }
        }
        Ok(())
    }

    /// Returns the recorded original capture frame rate of `clip_id`, if any.
    pub fn clip_source_fps(&self, clip_id: &str) -> Option<RationalFps> {
        self.clip_source_fps.get(clip_id).copied()
    }

    /// Returns total output frames of the sequence under its rational timebase.
    pub fn total_frames(&self) -> u64 {
        let rate = self.rational_fps();
        let max_video_frame = self
            .tracks
            .iter()
            .filter(|t| t.kind == TrackKind::Video)
            .flat_map(|t| t.clips.iter())
            .filter_map(|c| c.effective_frame_range_rational(rate).map(|(_, ef)| ef))
            .max()
            .unwrap_or(0);
        let from_duration = rate.time_ms_to_frame(self.total_duration_ms());
        max_video_frame.max(from_duration)
    }

    /// Audits adopted delivery rate, finished duration, and mixed-fps source clips.
    pub fn timebase_audit(&self) -> SequenceTimebaseAudit {
        audit_sequence_timebase(self)
    }

    /// Converts a 0-based integer frame index into its nearest integer millisecond timestamp
    /// using exact rational rounding (`round(frame_index * 1000 / fps)`).
    pub fn time_ms_for_frame_index(frame_index: u64, fps: u32) -> u32 {
        let safe_fps = u128::from(fps.max(1));
        ((u128::from(frame_index) * 1_000 + safe_fps / 2) / safe_fps).min(u128::from(u32::MAX))
            as u32
    }

    /// Converts an integer millisecond timestamp into its nearest 0-based integer frame index
    /// (`round(time_ms * fps / 1000)`). Guaranteed exact inverse of [`Self::time_ms_for_frame_index`]
    /// for every `fps` in `1..=240`.
    pub fn frame_index_for_time_ms(time_ms: u32, fps: u32) -> u64 {
        let safe_fps = u128::from(fps.max(1));
        ((u128::from(time_ms) * safe_fps + 500) / 1_000) as u64
    }

    /// Converts a positive millisecond duration into a positive integer frame count (`>= 1`).
    pub fn frame_count_for_duration_ms(duration_ms: u32, fps: u32) -> u64 {
        Self::frame_index_for_time_ms(duration_ms, fps).max(1)
    }

    pub fn total_duration_ms(&self) -> u32 {
        let rate = self.rational_fps();
        let max_clip = self
            .tracks
            .iter()
            .flat_map(|t| {
                t.clips
                    .iter()
                    .map(move |clip| clip.effective_end_ms_rational(rate))
            })
            .max()
            .unwrap_or(0);
        let max_subtitle = self
            .tracks
            .iter()
            .flat_map(|t| t.subtitle_cues.iter().map(|c| c.end_ms))
            .max()
            .unwrap_or(0);
        let max_adjustment = self
            .adjustment_clips
            .iter()
            .filter(|adj| adj.enabled)
            .map(AdjustmentClip::end_ms)
            .max()
            .unwrap_or(0);
        let max_trim_path = self
            .trim_paths
            .iter()
            .filter(|tp| tp.enabled)
            .map(TrimPathOverlay::end_ms)
            .max()
            .unwrap_or(0);
        let max_particle = self
            .particle_layers
            .iter()
            .filter(|p| p.enabled)
            .map(ParticleLayer::end_ms)
            .max()
            .unwrap_or(0);
        let max_split_audio = self
            .audio_split_edits
            .iter()
            .filter(|edit| !edit.muted)
            .filter_map(|edit| {
                self.find_clip(&edit.clip_id)
                    .map(|(_, clip)| edit.resolve_audio_window(clip).end_ms)
            })
            .max()
            .unwrap_or(0);
        max_clip
            .max(max_subtitle)
            .max(max_adjustment)
            .max(max_trim_path)
            .max(max_particle)
            .max(max_split_audio)
    }

    pub fn find_clip(&self, clip_id: &str) -> Option<(&TimelineTrack, &TimelineClip)> {
        for track in &self.tracks {
            if let Some(clip) = track.clips.iter().find(|c| c.id == clip_id) {
                return Some((track, clip));
            }
        }
        None
    }

    /// Inserts or replaces a global `AdjustmentClip` spanning arbitrary timeline intervals.
    pub fn upsert_adjustment_clip(
        &mut self,
        adjustment: AdjustmentClip,
    ) -> Result<(), TimelineError> {
        adjustment.validate()?;
        if let Some(existing) = self
            .adjustment_clips
            .iter_mut()
            .find(|item| item.id == adjustment.id)
        {
            *existing = adjustment;
        } else {
            self.adjustment_clips.push(adjustment);
        }
        self.adjustment_clips
            .sort_by_key(|item| (item.start_ms, item.id.clone()));
        Ok(())
    }

    pub fn remove_adjustment_clip(&mut self, adjustment_id: &str) -> Result<(), TimelineError> {
        let before = self.adjustment_clips.len();
        self.adjustment_clips
            .retain(|item| item.id != adjustment_id);
        if self.adjustment_clips.len() == before {
            return Err(TimelineError::NotFound(format!(
                "AdjustmentClip not found: {adjustment_id}"
            )));
        }
        Ok(())
    }

    pub fn upsert_trim_path(&mut self, overlay: TrimPathOverlay) -> Result<(), TimelineError> {
        overlay.validate()?;
        if let Some(existing) = self
            .trim_paths
            .iter_mut()
            .find(|item| item.id == overlay.id)
        {
            *existing = overlay;
        } else {
            self.trim_paths.push(overlay);
        }
        self.trim_paths
            .sort_by_key(|item| (item.start_ms, item.id.clone()));
        Ok(())
    }

    pub fn remove_trim_path(&mut self, trim_path_id: &str) -> Result<(), TimelineError> {
        let before = self.trim_paths.len();
        self.trim_paths.retain(|item| item.id != trim_path_id);
        if self.trim_paths.len() == before {
            return Err(TimelineError::NotFound(format!(
                "TrimPathOverlay not found: {trim_path_id}"
            )));
        }
        Ok(())
    }

    pub fn upsert_particle_layer(&mut self, layer: ParticleLayer) -> Result<(), TimelineError> {
        layer.validate()?;
        if let Some(existing) = self
            .particle_layers
            .iter_mut()
            .find(|item| item.id == layer.id)
        {
            *existing = layer;
        } else {
            self.particle_layers.push(layer);
        }
        self.particle_layers
            .sort_by_key(|item| (item.start_ms, item.id.clone()));
        Ok(())
    }

    pub fn remove_particle_layer(&mut self, particle_layer_id: &str) -> Result<(), TimelineError> {
        let before = self.particle_layers.len();
        self.particle_layers
            .retain(|item| item.id != particle_layer_id);
        if self.particle_layers.len() == before {
            return Err(TimelineError::NotFound(format!(
                "ParticleLayer not found: {particle_layer_id}"
            )));
        }
        Ok(())
    }

    pub fn depth_camera(&self) -> Option<&DepthCameraSpec> {
        self.depth_camera.as_ref()
    }

    pub fn set_depth_camera(&mut self, spec: Option<DepthCameraSpec>) -> Result<(), TimelineError> {
        match spec {
            Some(s) => {
                s.validate()?;
                self.depth_camera = Some(s);
            }
            None => {
                self.depth_camera = None;
            }
        }
        Ok(())
    }

    pub fn clip_depth_plane(&self, clip_id: &str) -> Option<&ClipDepthPlaneSpec> {
        self.clip_depth_planes.get(clip_id)
    }

    pub fn set_clip_depth_plane(
        &mut self,
        clip_id: &str,
        spec: Option<ClipDepthPlaneSpec>,
    ) -> Result<(), TimelineError> {
        let (track, _) = self
            .find_clip(clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;
        if track.kind != TrackKind::Video {
            return Err(TimelineError::InvalidSpec(format!(
                "Depth plane applies to video track clips only (clip '{clip_id}' is on a non-video track)"
            )));
        }
        match spec {
            Some(s) => {
                s.validate()?;
                self.clip_depth_planes.insert(clip_id.to_string(), s);
            }
            None => {
                self.clip_depth_planes.remove(clip_id);
            }
        }
        Ok(())
    }

    pub fn has_active_depth_camera(&self) -> bool {
        self.depth_camera.as_ref().is_some_and(|cam| cam.enabled)
            && self.clip_depth_planes.values().any(|plane| plane.enabled)
    }
    pub fn active_adjustment_clips_at(&self, time_ms: u32) -> Vec<&AdjustmentClip> {
        self.adjustment_clips
            .iter()
            .filter(|adj| adj.overlaps_time(time_ms))
            .collect()
    }

    /// Configures a J-cut / L-cut / detached audio split edit linked to a video clip.
    pub fn set_audio_split_edit(&mut self, edit: AudioSplitEdit) -> Result<(), TimelineError> {
        edit.validate()?;
        let (track, _) = self
            .find_clip(&edit.clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(edit.clip_id.clone()))?;
        if track.kind != TrackKind::Video {
            return Err(TimelineError::InvalidSpec(format!(
                "AudioSplitEdit clip '{}' must belong to a video track",
                edit.clip_id
            )));
        }
        if let Some(existing) = self
            .audio_split_edits
            .iter_mut()
            .find(|item| item.clip_id == edit.clip_id)
        {
            *existing = edit;
        } else {
            self.audio_split_edits.push(edit);
        }
        Ok(())
    }

    pub fn remove_audio_split_edit(&mut self, clip_id: &str) -> Result<(), TimelineError> {
        let before = self.audio_split_edits.len();
        self.audio_split_edits
            .retain(|item| item.clip_id != clip_id);
        if self.audio_split_edits.len() == before {
            return Err(TimelineError::NotFound(format!(
                "AudioSplitEdit not found for clip: {clip_id}"
            )));
        }
        Ok(())
    }

    pub fn audio_split_edit_for_clip(&self, clip_id: &str) -> Option<&AudioSplitEdit> {
        self.audio_split_edits
            .iter()
            .find(|item| item.clip_id == clip_id)
    }

    /// Configures a piecewise variable-speed ramp on an existing clip.
    pub fn set_clip_speed_ramp(&mut self, ramp: SpeedRampSpec) -> Result<(), TimelineError> {
        ramp.validate()?;
        if !self.clip_id_exists(&ramp.clip_id) {
            return Err(TimelineError::ClipNotFound(ramp.clip_id.clone()));
        }
        if let Some(existing) = self
            .speed_ramps
            .iter_mut()
            .find(|item| item.clip_id == ramp.clip_id)
        {
            *existing = ramp;
        } else {
            self.speed_ramps.push(ramp);
        }
        Ok(())
    }

    pub fn remove_clip_speed_ramp(&mut self, clip_id: &str) -> Result<(), TimelineError> {
        let before = self.speed_ramps.len();
        self.speed_ramps.retain(|item| item.clip_id != clip_id);
        if self.speed_ramps.len() == before {
            return Err(TimelineError::NotFound(format!(
                "SpeedRampSpec not found for clip: {clip_id}"
            )));
        }
        Ok(())
    }

    pub fn speed_ramp_for_clip(&self, clip_id: &str) -> Option<&SpeedRampSpec> {
        self.speed_ramps.iter().find(|item| item.clip_id == clip_id)
    }

    /// Attaches one of the 11 rich `TransitionStyle` entries to a video clip.
    pub fn set_styled_transition(
        &mut self,
        spec: StyledTransitionSpec,
    ) -> Result<(), TimelineError> {
        spec.validate()?;
        let (track, _) = self
            .find_clip(&spec.clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(spec.clip_id.clone()))?;
        if track.kind != TrackKind::Video {
            return Err(TimelineError::InvalidSpec(format!(
                "StyledTransitionSpec clip '{}' must belong to a video track",
                spec.clip_id
            )));
        }
        if let Some(existing) = self
            .styled_transitions
            .iter_mut()
            .find(|item| item.clip_id == spec.clip_id)
        {
            *existing = spec;
        } else {
            self.styled_transitions.push(spec);
        }
        Ok(())
    }

    pub fn remove_styled_transition(&mut self, clip_id: &str) -> Result<(), TimelineError> {
        let before = self.styled_transitions.len();
        self.styled_transitions
            .retain(|item| item.clip_id != clip_id);
        if self.styled_transitions.len() == before {
            return Err(TimelineError::NotFound(format!(
                "StyledTransitionSpec not found for clip: {clip_id}"
            )));
        }
        Ok(())
    }

    pub fn styled_transition_for_clip(&self, clip_id: &str) -> Option<&StyledTransitionSpec> {
        self.styled_transitions
            .iter()
            .find(|item| item.clip_id == clip_id)
    }

    /// Adds a manual, beat, or section marker to the timeline, keeping markers time-ordered.
    pub fn add_marker(&mut self, marker: TimelineMarker) -> Result<(), TimelineError> {
        marker.validate()?;
        if self.markers.iter().any(|existing| existing.id == marker.id) {
            return Err(TimelineError::InvalidSpec(format!(
                "Marker id already exists: {}",
                marker.id
            )));
        }
        self.markers.push(marker);
        self.markers
            .sort_by_key(|item| (item.time_ms, item.id.clone()));
        Ok(())
    }

    pub fn remove_marker(&mut self, marker_id: &str) -> Result<(), TimelineError> {
        let before = self.markers.len();
        self.markers.retain(|item| item.id != marker_id);
        if self.markers.len() == before {
            return Err(TimelineError::NotFound(format!(
                "TimelineMarker not found: {marker_id}"
            )));
        }
        Ok(())
    }

    /// Replaces all markers of `kind` with `new_markers` (e.g. refreshing auto-detected BGM beats).
    pub fn replace_markers_of_kind(
        &mut self,
        kind: TimelineMarkerKind,
        new_markers: Vec<TimelineMarker>,
    ) -> Result<(), TimelineError> {
        for marker in &new_markers {
            marker.validate()?;
        }
        self.markers.retain(|existing| existing.kind != kind);
        for marker in new_markers {
            if self.markers.iter().any(|existing| existing.id == marker.id) {
                return Err(TimelineError::InvalidSpec(format!(
                    "Marker id already exists: {}",
                    marker.id
                )));
            }
            self.markers.push(marker);
        }
        self.markers
            .sort_by_key(|item| (item.time_ms, item.id.clone()));
        Ok(())
    }

    /// Returns the nearest marker within `tolerance_ms` of `time_ms`, if any.
    pub fn nearest_marker(&self, time_ms: u32, tolerance_ms: u32) -> Option<&TimelineMarker> {
        self.markers
            .iter()
            .filter_map(|marker| {
                let dist = marker.time_ms.abs_diff(time_ms);
                (dist <= tolerance_ms).then_some((dist, marker))
            })
            .min_by_key(|(dist, marker)| (*dist, marker.time_ms))
            .map(|(_, marker)| marker)
    }

    /// Snaps `time_ms` to the nearest marker timestamp within `tolerance_ms`.
    pub fn snap_to_nearest_marker(&self, time_ms: u32, tolerance_ms: u32) -> Option<u32> {
        self.nearest_marker(time_ms, tolerance_ms)
            .map(|marker| marker.time_ms)
    }

    pub fn audible_track_ids(&self, preset: AudioMixPreset) -> Vec<String> {
        let any_solo = self
            .tracks
            .iter()
            .any(|t| (t.kind.is_audio() || t.kind == TrackKind::Video) && t.solo);
        self.tracks
            .iter()
            .filter(|track| {
                if !track.kind.is_audio() {
                    return false;
                }
                if track.muted || (any_solo && !track.solo) {
                    return false;
                }
                match preset {
                    AudioMixPreset::FullMix => true,
                    AudioMixPreset::MusicOnly => track.kind == TrackKind::AudioBgm,
                    AudioMixPreset::VoiceOnly => track.kind == TrackKind::AudioAmbient,
                }
            })
            .map(|track| track.id.clone())
            .collect()
    }

    /// Returns `true` when `track_id` produces audible audio under `preset` — either as an
    /// audible audio track (`AudioBgm` / `AudioAmbient` / `AudioSfx`) or as a renderable,
    /// unmuted, solo-compatible `Video` track whose clips carry embedded audio.
    pub fn is_track_audible_for_ducking(&self, track_id: &str, preset: AudioMixPreset) -> bool {
        let any_solo = self
            .tracks
            .iter()
            .any(|t| (t.kind.is_audio() || t.kind == TrackKind::Video) && t.solo);
        let Some(track) = self.tracks.iter().find(|t| t.id == track_id) else {
            return false;
        };
        if track.kind.is_audio() {
            if track.muted || (any_solo && !track.solo) {
                return false;
            }
            return match preset {
                AudioMixPreset::FullMix => true,
                AudioMixPreset::MusicOnly => track.kind == TrackKind::AudioBgm,
                AudioMixPreset::VoiceOnly => track.kind == TrackKind::AudioAmbient,
            };
        }
        if track.kind == TrackKind::Video {
            if preset == AudioMixPreset::MusicOnly {
                return false;
            }
            return is_visual_track_renderable(track) && (!any_solo || track.solo);
        }
        false
    }

    /// Returns `(start_ms, end_ms)` timeline intervals of audible clips on `track_id`
    /// that can trigger ducking. For `TrackKind::Video`, excludes still images, 3D models,
    /// and muted clips so only video clips carrying embedded (or split-edit) audio trigger ducking.
    pub fn ducking_trigger_intervals(&self, track_id: &str) -> Vec<(u32, u32)> {
        let Some(track) = self.tracks.iter().find(|t| t.id == track_id) else {
            return Vec::new();
        };
        let mut intervals = Vec::new();
        if track.kind.is_audio() {
            for clip in track.clips.iter().filter(|c| !c.muted && c.duration_ms > 0) {
                intervals.push((clip.start_ms, clip.end_ms()));
            }
        } else if track.kind == TrackKind::Video {
            for clip in track.clips.iter().filter(|c| !c.muted && c.duration_ms > 0) {
                if let Some(edit) = self.audio_split_edit_for_clip(&clip.id) {
                    if edit.muted {
                        continue;
                    }
                    let source_path = edit
                        .audio_source_path
                        .as_deref()
                        .unwrap_or(&clip.source_path);
                    if is_still_image_path(source_path) || is_model3d_path(source_path) {
                        continue;
                    }
                    let window = edit.resolve_audio_window(clip);
                    if window.duration_ms > 0 {
                        intervals.push((
                            window.start_ms,
                            window.start_ms.saturating_add(window.duration_ms),
                        ));
                    }
                } else if !is_still_image_path(&clip.source_path)
                    && !is_model3d_path(&clip.source_path)
                    && self.clip_model3d(&clip.id).is_none()
                    && self.clip_image_sequence(&clip.id).is_none()
                {
                    intervals.push((clip.start_ms, clip.end_ms()));
                }
            }
        }
        intervals.sort_by_key(|&(start, end)| (start, end));
        intervals
    }

    pub fn active_ducking_rules(&self, preset: AudioMixPreset) -> Vec<&DuckingRule> {
        if preset != AudioMixPreset::FullMix {
            return Vec::new();
        }
        self.ducking_rules
            .iter()
            .filter(|rule| {
                rule.enabled
                    && self.is_track_audible_for_ducking(&rule.trigger_track_id, preset)
                    && self.is_track_audible_for_ducking(&rule.target_track_id, preset)
            })
            .collect()
    }

    /// Computes effective track gain (dB) at `time_ms` for `preset`, returning
    /// `None` when the track is excluded by preset or muted/un-soloed.
    pub fn effective_audio_gain_db(
        &self,
        track_id: &str,
        time_ms: u32,
        preset: AudioMixPreset,
    ) -> Option<f64> {
        if !self.is_track_audible_for_ducking(track_id, preset) {
            return None;
        }
        let track = self.tracks.iter().find(|t| t.id == track_id)?;
        let active_rules = self.active_ducking_rules(preset);

        let mut deepest_attenuation = 0.0_f64;
        for rule in active_rules {
            if rule.target_track_id != track_id {
                continue;
            }
            for (start_ms, end_ms) in self.ducking_trigger_intervals(&rule.trigger_track_id) {
                let window = DuckingWindow {
                    rule_id: rule.id.clone(),
                    trigger_track_id: rule.trigger_track_id.clone(),
                    start_ms,
                    end_ms,
                    attenuation_db: rule.attenuation_db,
                    attack_ms: rule.attack_ms,
                    release_ms: rule.release_ms,
                };
                deepest_attenuation = deepest_attenuation.min(window.attenuation_db_at(time_ms));
            }
        }

        Some(track.effective_gain_db() + deepest_attenuation)
    }

    /// Returns the effective blend mode for `clip_id` (defaulting to [`TimelineBlendMode::Normal`]).
    pub fn clip_blend_mode(&self, clip_id: &str) -> TimelineBlendMode {
        self.clip_blend_modes
            .get(clip_id)
            .copied()
            .unwrap_or_default()
    }

    /// Sets the compositing blend mode for a video clip.
    pub fn set_clip_blend_mode(
        &mut self,
        clip_id: &str,
        blend_mode: TimelineBlendMode,
    ) -> Result<(), TimelineError> {
        let (track, _) = self
            .find_clip(clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;
        if track.kind != TrackKind::Video {
            return Err(TimelineError::InvalidSpec(format!(
                "Blend mode applies to video track clips only (clip '{clip_id}' is on a non-video track)"
            )));
        }
        if blend_mode == TimelineBlendMode::Normal {
            self.clip_blend_modes.remove(clip_id);
        } else {
            self.clip_blend_modes
                .insert(clip_id.to_string(), blend_mode);
        }
        Ok(())
    }

    pub fn clip_model3d(&self, clip_id: &str) -> Option<&Model3dClipSpec> {
        self.clip_model3d.get(clip_id)
    }

    pub fn clip_scene_overlays(&self, clip_id: &str) -> Option<&[serde_json::Value]> {
        self.clip_scene_overlays.get(clip_id).map(Vec::as_slice)
    }

    pub fn set_clip_scene_overlays(
        &mut self,
        clip_id: impl Into<String>,
        overlays: Vec<serde_json::Value>,
    ) {
        if overlays.is_empty() {
            self.clip_scene_overlays.remove(&clip_id.into());
        } else {
            self.clip_scene_overlays.insert(clip_id.into(), overlays);
        }
    }

    pub fn clip_advanced_color(&self, clip_id: &str) -> Option<&ClipAdvancedColorSpec> {
        self.clip_advanced_color.get(clip_id)
    }

    pub fn clip_keyer(&self, clip_id: &str) -> Option<&ClipKeyerSpec> {
        self.clip_keyers.get(clip_id)
    }

    pub fn clip_image_sequence(&self, clip_id: &str) -> Option<&ImageSequenceClipSpec> {
        self.clip_image_sequences.get(clip_id)
    }

    pub fn set_clip_image_sequence(
        &mut self,
        clip_id: &str,
        spec: Option<ImageSequenceClipSpec>,
    ) -> Result<(), TimelineError> {
        let (track, _) = self
            .find_clip(clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;
        if track.kind != TrackKind::Video {
            return Err(TimelineError::InvalidSpec(format!(
                "Image sequence applies to video track clips only (clip '{clip_id}' is on a non-video track)"
            )));
        }
        match spec {
            Some(mut s) => {
                s.recompute_missing_indices()?;
                s.validate()?;
                self.clip_image_sequences.insert(clip_id.to_string(), s);
            }
            None => {
                self.clip_image_sequences.remove(clip_id);
            }
        }
        Ok(())
    }

    pub fn set_clip_image_sequence_gap_policy(
        &mut self,
        clip_id: &str,
        gap_policy: GapPolicy,
        substitute_path: Option<String>,
    ) -> Result<(), TimelineError> {
        let spec = self.clip_image_sequences.get_mut(clip_id).ok_or_else(|| {
            TimelineError::InvalidSpec(format!("クリップ '{clip_id}' は連番PNG素材ではありません"))
        })?;
        spec.set_gap_policy(gap_policy, substitute_path)
    }

    pub fn replace_clip_image_sequence_frame(
        &mut self,
        clip_id: &str,
        frame_number: u64,
        new_path: String,
    ) -> Result<(), TimelineError> {
        let spec = self.clip_image_sequences.get_mut(clip_id).ok_or_else(|| {
            TimelineError::InvalidSpec(format!("クリップ '{clip_id}' は連番PNG素材ではありません"))
        })?;
        spec.replace_frame(frame_number, new_path)?;
        let first_path = spec.first_present_path().map(str::to_string);
        if let Some(first_path) = first_path {
            for track in &mut self.tracks {
                if let Some(clip) = track.clips.iter_mut().find(|c| c.id == clip_id) {
                    clip.source_path = first_path;
                    break;
                }
            }
        }
        Ok(())
    }

    pub fn clip_motion_tracking(&self, clip_id: &str) -> Option<&ClipMotionTrackingSpec> {
        self.clip_motion_tracking.get(clip_id)
    }

    /// Returns the persisted anchor point & parent-child hierarchy spec for `clip_id`.
    pub fn clip_transform_hierarchy(&self, clip_id: &str) -> ClipTransformHierarchySpec {
        self.clip_transform_hierarchy
            .get(clip_id)
            .cloned()
            .unwrap_or_default()
    }

    pub fn clip_anchor(&self, clip_id: &str) -> (f64, f64) {
        self.clip_transform_hierarchy
            .get(clip_id)
            .map_or((0.0, 0.0), |spec| (spec.anchor_x, spec.anchor_y))
    }

    pub fn clip_parent_id(&self, clip_id: &str) -> Option<&str> {
        self.clip_transform_hierarchy
            .get(clip_id)
            .and_then(|spec| spec.parent_clip_id.as_deref())
    }

    /// Collects resolved ancestors from root down to `clip_id` (inclusive of `clip_id` when
    /// `include_self` is true), guarding against broken cycles or missing clips.
    fn collect_hierarchy_ancestors(
        &self,
        start_parent_id: &str,
        guard_child_id: Option<&str>,
    ) -> Vec<ResolvedHierarchyAncestor> {
        let mut chain_bottom_up = Vec::new();
        let mut visited = std::collections::BTreeSet::new();
        if let Some(child_id) = guard_child_id {
            visited.insert(child_id.to_string());
        }
        let mut cursor = Some(start_parent_id.to_string());
        while let Some(pid) = cursor {
            if !visited.insert(pid.clone()) {
                break;
            }
            let Some((_, pclip)) = self.find_clip(&pid) else {
                break;
            };
            let (ax, ay) = self.clip_anchor(&pid);
            chain_bottom_up.push(ResolvedHierarchyAncestor {
                clip_id: pclip.id.clone(),
                start_ms: pclip.start_ms,
                duration_ms: pclip.duration_ms,
                transform: pclip.transform.clone(),
                keyframes: pclip.keyframes.clone(),
                anchor_x: ax,
                anchor_y: ay,
            });
            cursor = self.clip_parent_id(&pid).map(str::to_string);
        }
        chain_bottom_up.reverse();
        chain_bottom_up
    }

    /// Resolves a clip's anchor point and full ancestor chain (root -> immediate parent).
    /// Returns `None` for legacy center-anchored root clips so existing fast paths stay untouched.
    pub fn resolve_clip_hierarchy(&self, clip_id: &str) -> Option<ResolvedClipHierarchy> {
        let spec = self.clip_transform_hierarchy.get(clip_id)?;
        let ancestors = spec
            .parent_clip_id
            .as_deref()
            .map(|pid| self.collect_hierarchy_ancestors(pid, Some(clip_id)))
            .unwrap_or_default();
        let resolved = ResolvedClipHierarchy {
            anchor_x: spec.anchor_x,
            anchor_y: spec.anchor_y,
            ancestors,
        };
        resolved.is_active().then_some(resolved)
    }

    /// Evaluates a clip's composed world transform and pixel anchor at `timeline_time_ms`.
    pub fn evaluate_clip_world_transform_at_ms(
        &self,
        clip_id: &str,
        timeline_time_ms: f64,
        canvas_w: u32,
        canvas_h: u32,
    ) -> Option<WorldTransformEvaluation> {
        let (_, clip) = self.find_clip(clip_id)?;
        let local_ms =
            (timeline_time_ms - f64::from(clip.start_ms)).clamp(0.0, f64::from(clip.duration_ms));
        let local_tr = resolve_smooth_zoom_transform_with_fps(
            &clip.keyframes,
            &clip.transform,
            local_ms,
            self.fps,
        );
        let hierarchy = self
            .resolve_clip_hierarchy(clip_id)
            .unwrap_or(ResolvedClipHierarchy {
                anchor_x: 0.0,
                anchor_y: 0.0,
                ancestors: Vec::new(),
            });
        Some(evaluate_world_transform_at_ms(
            &local_tr,
            &hierarchy,
            timeline_time_ms,
            canvas_w,
            canvas_h,
            self.fps,
        ))
    }

    /// Updates a video clip's anchor point (pivot). When `preserve_visual_position` is `true`,
    /// compensates local `pan_x` / `pan_y` (and position keyframes) so the clip stays visually in place.
    pub fn set_clip_anchor(
        &mut self,
        clip_id: &str,
        anchor_x: f64,
        anchor_y: f64,
        preserve_visual_position: bool,
        at_time_ms: Option<u32>,
    ) -> Result<(), TimelineError> {
        validate_anchor_coords(anchor_x, anchor_y)?;
        let (track, clip) = self
            .find_clip(clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;
        if track.kind != TrackKind::Video {
            return Err(TimelineError::InvalidSpec(format!(
                "支点（アンカーポイント）は映像トラックのクリップにのみ設定できます（クリップ '{clip_id}'）"
            )));
        }
        let prev = self.clip_transform_hierarchy(clip_id);
        let baked = if preserve_visual_position {
            let t_ms = f64::from(at_time_ms.unwrap_or(clip.start_ms));
            Some(compensate_anchor_change_preserving_visual(
                clip.start_ms,
                clip.duration_ms,
                &clip.transform,
                &clip.keyframes,
                prev.anchor_x,
                prev.anchor_y,
                anchor_x,
                anchor_y,
                t_ms,
                self.width,
                self.height,
                self.fps,
            )?)
        } else {
            None
        };

        let next = ClipTransformHierarchySpec {
            anchor_x,
            anchor_y,
            parent_clip_id: prev.parent_clip_id,
        };
        next.validate()?;

        if let Some(baked) = baked {
            if let Some(target_clip) = self
                .tracks
                .iter_mut()
                .flat_map(|t| t.clips.iter_mut())
                .find(|c| c.id == clip_id)
            {
                target_clip.transform = baked.transform;
                target_clip.keyframes = baked.keyframes;
            }
        }
        if next.is_default() {
            self.clip_transform_hierarchy.remove(clip_id);
        } else {
            self.clip_transform_hierarchy
                .insert(clip_id.to_string(), next);
        }
        Ok(())
    }

    /// Assigns or clears the parent clip of `clip_id`.
    ///
    /// - Rejects self-parenting (`A -> A`) and any cycle (`A -> B -> A`, multi-hop cycles)
    ///   with a Japanese reason without mutating any existing state.
    /// - When `preserve_visual_pose` is `true`, converts local transform & keyframes at
    ///   `at_time_ms` so the clip's on-screen position, scale, and rotation do not jump.
    pub fn set_clip_parent(
        &mut self,
        clip_id: &str,
        parent_clip_id: Option<String>,
        preserve_visual_pose: bool,
        at_time_ms: u32,
    ) -> Result<(), TimelineError> {
        let normalized_parent = parent_clip_id
            .map(|id| id.trim().to_string())
            .filter(|id| !id.is_empty());

        let (child_track, child_clip) = self
            .find_clip(clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;
        if child_track.kind != TrackKind::Video {
            return Err(TimelineError::InvalidSpec(format!(
                "親子連動は映像トラックのクリップにのみ設定できます（クリップ '{clip_id}'）"
            )));
        }
        let child_start_ms = child_clip.start_ms;
        let child_duration_ms = child_clip.duration_ms;
        let child_transform = child_clip.transform.clone();
        let child_keyframes = child_clip.keyframes.clone();

        if let Some(ref pid) = normalized_parent {
            let (parent_track, _) = self.find_clip(pid).ok_or_else(|| {
                TimelineError::ClipNotFound(format!("親クリップ '{pid}' が見つかりません"))
            })?;
            if parent_track.kind != TrackKind::Video {
                return Err(TimelineError::InvalidSpec(format!(
                    "親クリップには映像トラックのクリップを指定してください（'{pid}'）"
                )));
            }
            detect_parent_cycle(clip_id, pid, |id| self.clip_parent_id(id))?;
        }

        let current_spec = self.clip_transform_hierarchy(clip_id);
        if current_spec.parent_clip_id == normalized_parent {
            return Ok(());
        }

        let current_hierarchy =
            self.resolve_clip_hierarchy(clip_id)
                .unwrap_or(ResolvedClipHierarchy {
                    anchor_x: current_spec.anchor_x,
                    anchor_y: current_spec.anchor_y,
                    ancestors: Vec::new(),
                });

        let baked = if preserve_visual_pose {
            let t_ms = f64::from(at_time_ms);
            match normalized_parent.as_deref() {
                None => Some(bake_unparent_transform_at_ms(
                    child_start_ms,
                    child_duration_ms,
                    &child_transform,
                    &child_keyframes,
                    &current_hierarchy,
                    t_ms,
                    self.width,
                    self.height,
                    self.fps,
                )?),
                Some(pid) => {
                    let new_parent_ancestors = self.collect_hierarchy_ancestors(pid, Some(clip_id));
                    Some(bake_reparent_transform_at_ms(
                        child_start_ms,
                        child_duration_ms,
                        &child_transform,
                        &child_keyframes,
                        &current_hierarchy,
                        &new_parent_ancestors,
                        t_ms,
                        self.width,
                        self.height,
                        self.fps,
                    )?)
                }
            }
        } else {
            None
        };

        let next_spec = ClipTransformHierarchySpec {
            anchor_x: current_spec.anchor_x,
            anchor_y: current_spec.anchor_y,
            parent_clip_id: normalized_parent,
        };
        next_spec.validate()?;

        if let Some(baked) = baked {
            if let Some(target_clip) = self
                .tracks
                .iter_mut()
                .flat_map(|t| t.clips.iter_mut())
                .find(|c| c.id == clip_id)
            {
                target_clip.transform = baked.transform;
                target_clip.keyframes = baked.keyframes;
            }
        }
        if next_spec.is_default() {
            self.clip_transform_hierarchy.remove(clip_id);
        } else {
            self.clip_transform_hierarchy
                .insert(clip_id.to_string(), next_spec);
        }
        Ok(())
    }

    /// Detaches `clip_id` from its parent while preserving its exact on-screen pose at `at_time_ms`.
    pub fn unparent_clip_preserving_pose(
        &mut self,
        clip_id: &str,
        at_time_ms: u32,
    ) -> Result<(), TimelineError> {
        self.set_clip_parent(clip_id, None, true, at_time_ms)
    }

    /// Validates all persisted anchor & parent-child hierarchy entries against invalid ranges and cycles.
    pub fn validate_transform_hierarchy(&self) -> Result<(), TimelineError> {
        for (clip_id, spec) in &self.clip_transform_hierarchy {
            spec.validate()?;
            if let Some(ref pid) = spec.parent_clip_id {
                detect_parent_cycle(clip_id, pid, |id| self.clip_parent_id(id))?;
            }
        }
        Ok(())
    }

    /// Resolves any active motion-track pin targeting `clip_id`, either via explicit `pin`
    /// stored on `clip_id` or via another clip's `motion_track.attachment.target_clip_id`.
    pub fn resolve_track_pin_for_clip(&self, clip_id: &str) -> Option<ResolvedTrackPin> {
        if let Some(pin) = self
            .clip_motion_tracking
            .get(clip_id)
            .and_then(|spec| spec.pin.as_ref())
        {
            if pin.source_clip_id != clip_id {
                if let Some((_, src_clip)) = self.find_clip(&pin.source_clip_id) {
                    if let Some(src_track) = self
                        .clip_motion_tracking
                        .get(&pin.source_clip_id)
                        .and_then(|spec| spec.motion_track.as_ref())
                        .filter(|tr| tr.is_active())
                    {
                        return Some(ResolvedTrackPin {
                            source_clip_start_ms: src_clip.start_ms,
                            source_track: src_track.clone(),
                            pin: pin.clone(),
                        });
                    }
                }
            }
        }
        for (src_id, spec) in &self.clip_motion_tracking {
            if src_id == clip_id {
                continue;
            }
            let Some(src_track) = spec.motion_track.as_ref().filter(|tr| tr.is_active()) else {
                continue;
            };
            if src_track.attachment.target_kind != TrackingFollowTargetKind::MosaicBlur
                && src_track.attachment.target_clip_id.as_deref() == Some(clip_id)
            {
                if let Some((_, src_clip)) = self.find_clip(src_id) {
                    return Some(ResolvedTrackPin {
                        source_clip_start_ms: src_clip.start_ms,
                        source_track: src_track.clone(),
                        pin: MotionTrackPinSpec {
                            source_clip_id: src_id.clone(),
                            offset_x: src_track.attachment.offset_x,
                            offset_y: src_track.attachment.offset_y,
                            lock_x: src_track.attachment.lock_x,
                            lock_y: src_track.attachment.lock_y,
                        },
                    });
                }
            }
        }
        None
    }

    pub fn track_voice_cleanup(&self, track_id: &str) -> Option<&VoiceCleanupSpec> {
        self.track_voice_cleanup.get(track_id)
    }

    pub fn set_track_voice_cleanup(
        &mut self,
        track_id: &str,
        spec: Option<VoiceCleanupSpec>,
    ) -> Result<(), TimelineError> {
        let normalized_id = track_id.trim();
        if normalized_id.is_empty() {
            return Err(TimelineError::InvalidSpec(
                "voice_cleanup track_id must not be empty".to_string(),
            ));
        }
        if normalized_id != "master" {
            let track = self
                .tracks
                .iter()
                .find(|t| t.id == normalized_id)
                .ok_or_else(|| TimelineError::TrackNotFound(normalized_id.to_string()))?;
            if track.kind == TrackKind::Subtitle {
                return Err(TimelineError::InvalidSpec(format!(
                    "Voice cleanup applies to audio/video tracks or 'master' only (track '{normalized_id}' is a subtitle track)"
                )));
            }
        }
        match spec {
            Some(mut s) => {
                if s.preset_id.trim().is_empty() {
                    s.preset_id = "custom".to_string();
                }
                s.validate()?;
                if s.is_default() {
                    self.track_voice_cleanup.remove(normalized_id);
                } else {
                    self.track_voice_cleanup
                        .insert(normalized_id.to_string(), s);
                }
            }
            None => {
                self.track_voice_cleanup.remove(normalized_id);
            }
        }
        Ok(())
    }

    pub fn set_clip_advanced_color(
        &mut self,
        clip_id: &str,
        spec: Option<ClipAdvancedColorSpec>,
    ) -> Result<(), TimelineError> {
        let (track, _) = self
            .find_clip(clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;
        if track.kind != TrackKind::Video {
            return Err(TimelineError::InvalidSpec(format!(
                "Advanced color grading applies to video track clips only (clip '{clip_id}' is on a non-video track)"
            )));
        }
        match spec {
            Some(s) if !s.is_empty() => {
                s.validate()?;
                self.clip_advanced_color.insert(clip_id.to_string(), s);
            }
            _ => {
                self.clip_advanced_color.remove(clip_id);
            }
        }
        Ok(())
    }

    pub fn set_clip_keyer(
        &mut self,
        clip_id: &str,
        spec: Option<ClipKeyerSpec>,
    ) -> Result<(), TimelineError> {
        let (track, _) = self
            .find_clip(clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;
        if track.kind != TrackKind::Video {
            return Err(TimelineError::InvalidSpec(format!(
                "Chroma/Luma keyer applies to video track clips only (clip '{clip_id}' is on a non-video track)"
            )));
        }
        match spec {
            Some(s) if !s.is_default() => {
                s.validate()?;
                self.clip_keyers.insert(clip_id.to_string(), s);
            }
            _ => {
                self.clip_keyers.remove(clip_id);
            }
        }
        Ok(())
    }

    pub fn clip_track_matte(&self, clip_id: &str) -> Option<&ClipTrackMatteSpec> {
        self.clip_track_mattes.get(clip_id)
    }

    pub fn set_clip_track_matte(
        &mut self,
        clip_id: &str,
        spec: Option<ClipTrackMatteSpec>,
    ) -> Result<(), TimelineError> {
        match spec {
            Some(s) => {
                validate_sequence_track_matte(self, clip_id, &s)?;
                self.clip_track_mattes.insert(clip_id.to_string(), s);
            }
            None => {
                if self.find_clip(clip_id).is_none() {
                    return Err(TimelineError::ClipNotFound(clip_id.to_string()));
                }
                self.clip_track_mattes.remove(clip_id);
            }
        }
        Ok(())
    }

    pub fn set_clip_motion_tracking(
        &mut self,
        clip_id: &str,
        spec: Option<ClipMotionTrackingSpec>,
    ) -> Result<(), TimelineError> {
        let (track, _) = self
            .find_clip(clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;
        if track.kind != TrackKind::Video {
            return Err(TimelineError::InvalidSpec(format!(
                "Motion tracking & stabilization applies to video track clips only (clip '{clip_id}' is on a non-video track)"
            )));
        }
        match spec {
            Some(mut s) if !s.is_empty() => {
                if let Some(ref mut stab) = s.stabilization {
                    if !stab.samples.is_empty() {
                        stab.recompute_zoom_metrics();
                    }
                }
                s.validate()?;
                self.clip_motion_tracking.insert(clip_id.to_string(), s);
            }
            _ => {
                self.clip_motion_tracking.remove(clip_id);
            }
        }
        Ok(())
    }

    pub fn upsert_custom_lut(&mut self, entry: CustomLutEntry) -> Result<(), TimelineError> {
        entry.validate()?;
        self.custom_luts.insert(entry.id.clone(), entry);
        Ok(())
    }

    pub fn delete_custom_lut(&mut self, lut_id: &str) -> Result<(), TimelineError> {
        self.custom_luts.remove(lut_id);
        for spec in self.clip_advanced_color.values_mut() {
            if let Some(ref mut lut) = spec.lut {
                if lut.selected_lut_id.as_deref() == Some(lut_id) {
                    lut.selected_lut_id = None;
                }
            }
        }
        Ok(())
    }

    pub fn set_subtitle_karaoke(
        &mut self,
        track_id: &str,
        cue_id: &str,
        karaoke: Option<KaraokeSubtitleSpec>,
    ) -> Result<(), TimelineError> {
        let track = self
            .tracks
            .iter_mut()
            .find(|t| t.id == track_id)
            .ok_or_else(|| TimelineError::TrackNotFound(track_id.to_string()))?;
        if track.kind != TrackKind::Subtitle {
            return Err(TimelineError::InvalidSpec(format!(
                "Track '{track_id}' is not a subtitle track"
            )));
        }
        let cue = track
            .subtitle_cues
            .iter_mut()
            .find(|c| c.id == cue_id)
            .ok_or_else(|| TimelineError::SubtitleCueNotFound(cue_id.to_string()))?;
        cue.karaoke = karaoke;
        Ok(())
    }

    pub fn set_default_karaoke_subtitle(
        &mut self,
        karaoke: Option<KaraokeSubtitleSpec>,
        apply_to_existing_cues: bool,
    ) -> usize {
        self.default_karaoke_subtitle = karaoke.clone();
        let mut updated = 0usize;
        if apply_to_existing_cues {
            for track in &mut self.tracks {
                if track.kind == TrackKind::Subtitle {
                    for cue in &mut track.subtitle_cues {
                        cue.karaoke = karaoke.clone();
                        updated += 1;
                    }
                }
            }
        }
        updated
    }

    pub fn resolve_cue_karaoke(&self, cue: &SubtitleCue) -> Option<KaraokeSubtitleSpec> {
        cue.karaoke
            .clone()
            .or_else(|| self.default_karaoke_subtitle.clone())
    }

    pub fn set_cel_timesheet(
        &mut self,
        sheet: Option<cel_timesheet::CelTimesheetSpec>,
    ) -> Result<(), TimelineError> {
        if let Some(ref s) = sheet {
            s.validate()?;
        }
        self.cel_timesheet = sheet;
        Ok(())
    }

    /// Returns a clone with any synthetic `BlurFill` backdrop track and its mirrored
    /// speed ramps removed so re-applying a different aspect ratio or reframe mode never
    /// nests backdrops or leaves orphan speed ramps.
    pub fn without_synthetic_reframe_backdrop(&self) -> TimelineSequence {
        let mut cleaned = self.clone();
        let bg_prefix = format!("{BLUR_FILL_TRACK_ID}_");
        cleaned.tracks.retain(|t| t.id != BLUR_FILL_TRACK_ID);
        cleaned
            .speed_ramps
            .retain(|r| !r.clip_id.starts_with(&bg_prefix));
        cleaned
    }

    /// Applies a multi-aspect reframe plan in place for Undo/Redo-tracked persistence.
    /// Rejects sequences containing compound clips so nested definitions and metadata
    /// are never flattened or lost, preserves `edit_transactions`, and strips any prior
    /// synthetic `BlurFill` backdrop track and mirrored speed ramps before replanning.
    pub fn apply_aspect_reframe(
        &mut self,
        target: &VideoVariantTargetSpec,
    ) -> Result<(), TimelineError> {
        target.validate()?;
        if self.has_compound_clips() {
            return Err(TimelineError::InvalidSpec(
                "Cannot destructively apply aspect reframe to a sequence containing compound clips"
                    .to_string(),
            ));
        }
        let saved_transactions = self.edit_transactions.clone();
        let cleaned = self.without_synthetic_reframe_backdrop();
        let mut reframed = build_reframed_sequence_for_variant(&cleaned, target);
        reframed.edit_transactions = saved_transactions;
        *self = reframed;
        Ok(())
    }

    pub fn add_model3d_clip(
        &mut self,
        track_id: &str,
        clip: TimelineClip,
        placement_mode: ClipPlacementMode,
        spec: Model3dClipSpec,
    ) -> Result<(), TimelineError> {
        spec.validate()?;
        let track = self
            .tracks
            .iter()
            .find(|t| t.id == track_id)
            .ok_or_else(|| TimelineError::TrackNotFound(track_id.to_string()))?;
        if track.kind != TrackKind::Video {
            return Err(TimelineError::InvalidSpec(format!(
                "3D model clips can only be placed on video tracks (track '{track_id}' is not a video track)"
            )));
        }
        let clip_id = clip.id.clone();
        self.place_clip(track_id, clip, placement_mode)?;
        self.clip_model3d.insert(clip_id, spec);
        Ok(())
    }

    pub fn set_clip_model3d(
        &mut self,
        clip_id: &str,
        spec: Model3dClipSpec,
    ) -> Result<(), TimelineError> {
        spec.validate()?;
        let (track, _) = self
            .find_clip(clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;
        if track.kind != TrackKind::Video {
            return Err(TimelineError::InvalidSpec(format!(
                "3D model settings apply to video track clips only (clip '{clip_id}' is on a non-video track)"
            )));
        }
        self.clip_model3d.insert(clip_id.to_string(), spec);
        Ok(())
    }

    pub fn update_clip_model3d_motion(
        &mut self,
        clip_id: &str,
        patch: Model3dClipMotionPatch,
    ) -> Result<(), TimelineError> {
        let (track, clip) = self
            .find_clip(clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;
        if track.kind != TrackKind::Video {
            return Err(TimelineError::InvalidSpec(format!(
                "3D model motion applies to video track clips only (clip '{clip_id}' is on a non-video track)"
            )));
        }
        let is_3d = self.clip_model3d.contains_key(clip_id) || is_model3d_path(&clip.source_path);
        if !is_3d {
            return Err(TimelineError::InvalidSpec(format!(
                "Clip '{clip_id}' is not a 3D model clip"
            )));
        }
        let duration_ms = clip.duration_ms;
        let current = self.clip_model3d.get(clip_id).cloned().unwrap_or_default();
        let updated = patch.apply_to(&current, duration_ms)?;
        self.clip_model3d.insert(clip_id.to_string(), updated);
        Ok(())
    }

    /// Updates an existing keyframe's timestamp, value, and/or easing in place without deleting
    /// and re-adding it, preserving the keyframe id and property.
    pub fn update_clip_keyframe(
        &mut self,
        track_id: &str,
        clip_id: &str,
        keyframe_id: &str,
        patch: KeyframePatch,
    ) -> Result<(), TimelineError> {
        let track = self
            .tracks
            .iter_mut()
            .find(|t| t.id == track_id)
            .ok_or_else(|| TimelineError::TrackNotFound(track_id.to_string()))?;
        let clip = track
            .clips
            .iter_mut()
            .find(|c| c.id == clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;
        let kf_idx = clip
            .keyframes
            .iter()
            .position(|kf| kf.id == keyframe_id)
            .ok_or_else(|| TimelineError::KeyframeNotFound(keyframe_id.to_string()))?;
        let mut candidate = clip.keyframes[kf_idx].clone();
        if let Some(time_ms) = patch.time_ms {
            candidate.time_ms = time_ms;
        }
        if let Some(value) = patch.value {
            candidate.value = value;
        }
        if let Some(easing) = patch.easing {
            candidate.easing = easing;
        }
        candidate.validate()?;
        clip.keyframes[kf_idx] = candidate;
        clip.keyframes.sort_by_key(|kf| kf.time_ms);
        Ok(())
    }

    /// Sets (or clears with `None`) the explicit cover/contain choice of one clip.
    pub fn set_clip_fit_mode(
        &mut self,
        clip_id: &str,
        fit_mode: Option<ClipFitMode>,
    ) -> Result<(), TimelineError> {
        let clip = self
            .tracks
            .iter_mut()
            .flat_map(|track| track.clips.iter_mut())
            .find(|c| c.id == clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;
        clip.fit_mode = fit_mode;
        Ok(())
    }

    /// Sets (or clears with `None`) the default cover/contain choice of a video track.
    pub fn set_track_default_fit_mode(
        &mut self,
        track_id: &str,
        fit_mode: Option<ClipFitMode>,
    ) -> Result<(), TimelineError> {
        let track = self
            .tracks
            .iter_mut()
            .find(|t| t.id == track_id)
            .ok_or_else(|| TimelineError::TrackNotFound(track_id.to_string()))?;
        if track.kind != TrackKind::Video {
            return Err(TimelineError::InvalidSpec(format!(
                "Fit mode applies to video tracks only (track '{track_id}' is not a video track)"
            )));
        }
        track.default_fit_mode = fit_mode;
        Ok(())
    }

    /// Sets track-level audio mixer gain (`gain_db` in `[-60.0, 24.0]`) and stereo pan
    /// (`pan` in `[-1.0, 1.0]`, where `-1.0` is hard left, `0.0` is center, `+1.0` is hard right).
    pub fn set_track_audio_mix(
        &mut self,
        track_id: &str,
        gain_db: f64,
        pan: f64,
    ) -> Result<(), TimelineError> {
        validate_audio_gain_db("Track gain_db", gain_db)?;
        validate_audio_pan(pan)?;

        let track = self
            .tracks
            .iter_mut()
            .find(|t| t.id == track_id)
            .ok_or_else(|| TimelineError::TrackNotFound(track_id.to_string()))?;
        if !track.kind.is_audio() {
            return Err(TimelineError::InvalidSpec(format!(
                "Track '{track_id}' is not an audio track"
            )));
        }

        track.gain_db = gain_db;
        track.pan = pan;
        Ok(())
    }

    /// Sets clip-level audio gain (`audio_gain_db` in `[-60.0, 24.0]`) and fade-in / fade-out
    /// durations in milliseconds, validating that `fade_in_ms + fade_out_ms <= clip.duration_ms`.
    pub fn set_clip_audio_mix(
        &mut self,
        clip_id: &str,
        audio_gain_db: f64,
        fade_in_ms: u32,
        fade_out_ms: u32,
    ) -> Result<(), TimelineError> {
        validate_audio_gain_db("Clip audio_gain_db", audio_gain_db)?;

        let clip = self
            .tracks
            .iter_mut()
            .flat_map(|track| track.clips.iter_mut())
            .find(|c| c.id == clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;

        if u64::from(fade_in_ms) + u64::from(fade_out_ms) > u64::from(clip.duration_ms) {
            return Err(TimelineError::InvalidSpec(format!(
                "Clip fade_in_ms ({fade_in_ms}) + fade_out_ms ({fade_out_ms}) must not exceed clip duration_ms ({})",
                clip.duration_ms
            )));
        }

        clip.audio_gain_db = audio_gain_db;
        clip.fade_in_ms = fade_in_ms;
        clip.fade_out_ms = fade_out_ms;
        Ok(())
    }

    /// Returns the per-clip audio DSP & volume automation specification for `clip_id`
    /// (defaulting to a neutral pass-through [`ClipAudioDspSpec`]).
    pub fn clip_audio_dsp(&self, clip_id: &str) -> ClipAudioDspSpec {
        self.clip_audio_dsp
            .get(clip_id)
            .cloned()
            .unwrap_or_default()
    }

    /// Sets per-clip audio DSP & volume automation (`volume_keyframes`, 3-band EQ + HPF,
    /// compressor + brickwall limiter, noise reduction, and equal-power crossfades).
    pub fn set_clip_audio_dsp(
        &mut self,
        clip_id: &str,
        mut dsp: ClipAudioDspSpec,
    ) -> Result<(), TimelineError> {
        let clip_duration_ms = self
            .find_clip(clip_id)
            .map(|(_, clip)| clip.duration_ms)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;
        dsp.normalize_and_validate(clip_duration_ms)?;
        if dsp.is_default() {
            self.clip_audio_dsp.remove(clip_id);
        } else {
            self.clip_audio_dsp.insert(clip_id.to_string(), dsp);
        }
        Ok(())
    }

    /// Silences (or restores) the sound of a clip without touching its picture,
    /// gain, or fades.
    pub fn set_clip_muted(&mut self, clip_id: &str, muted: bool) -> Result<(), TimelineError> {
        let clip = self
            .tracks
            .iter_mut()
            .flat_map(|track| track.clips.iter_mut())
            .find(|c| c.id == clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;
        clip.muted = muted;
        Ok(())
    }

    /// Applies a decomposed preset patch to a single video clip atomically.
    ///
    /// Replaces only previously preset-applied keyframes/effects in the same
    /// category slot (`preset_kf:<slot_key>:` / `preset_fx:<slot_key>:`),
    /// preserving manually authored keyframes/effects and presets from other slots.
    pub fn apply_clip_preset_patch(
        &mut self,
        track_id: &str,
        clip_id: &str,
        patch: ClipPresetPatch,
    ) -> Result<(), TimelineError> {
        if patch.slot_key.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "ClipPresetPatch slot_key must not be empty".to_string(),
            ));
        }
        if let Some(ref adj) = patch.color_adjustment {
            adj.validate()?;
        }
        for kf in &patch.keyframes {
            kf.validate()?;
        }
        for eff in &patch.effects {
            eff.validate()?;
        }
        if let Some(ref styled) = patch.styled_transition {
            if styled.clip_id != clip_id {
                return Err(TimelineError::InvalidSpec(format!(
                    "Styled transition clip_id '{}' does not match target clip '{clip_id}'",
                    styled.clip_id
                )));
            }
            styled.validate()?;
        }

        let track_idx = self
            .tracks
            .iter()
            .position(|t| t.id == track_id)
            .ok_or_else(|| TimelineError::TrackNotFound(track_id.to_string()))?;
        if self.tracks[track_idx].kind != TrackKind::Video {
            return Err(TimelineError::InvalidSpec(format!(
                "Presets can only be applied to video track clips (track '{track_id}' is not a video track)"
            )));
        }
        let clip_idx = self.tracks[track_idx]
            .clips
            .iter()
            .position(|c| c.id == clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;

        let mut candidate = self.tracks[track_idx].clips[clip_idx].clone();
        if let Some(adj) = patch.color_adjustment {
            candidate.adjustment = adj;
        }
        if let Some(crop) = patch.crop {
            candidate.transform.crop_x = crop.crop_x;
            candidate.transform.crop_y = crop.crop_y;
            candidate.transform.crop_width = crop.crop_width;
            candidate.transform.crop_height = crop.crop_height;
            candidate.fit_mode = Some(crop.fit_mode);
        }
        if patch.replace_slot_keyframes {
            let prefix = format!("{PRESET_KEYFRAME_ID_PREFIX}{}:", patch.slot_key);
            candidate.keyframes.retain(|kf| !kf.id.starts_with(&prefix));
        }
        for kf in patch.keyframes {
            if let Some(existing) = candidate.keyframes.iter_mut().find(|item| item.id == kf.id) {
                *existing = kf;
            } else {
                candidate.keyframes.push(kf);
            }
        }
        candidate.keyframes.sort_by_key(|kf| kf.time_ms);

        if patch.replace_slot_effects {
            let prefix = format!("{PRESET_EFFECT_ID_PREFIX}{}:", patch.slot_key);
            candidate.effects.retain(|eff| !eff.id.starts_with(&prefix));
        }
        for eff in patch.effects {
            if let Some(existing) = candidate.effects.iter_mut().find(|item| item.id == eff.id) {
                *existing = eff;
            } else {
                candidate.effects.push(eff);
            }
        }

        candidate.validate()?;
        self.tracks[track_idx].clips[clip_idx] = candidate;

        if let Some(styled) = patch.styled_transition {
            self.set_styled_transition(styled)?;
        }
        Ok(())
    }

    /// Places a clip cleanly according to `placement_mode`:
    /// - `Append`: guarantees serial placement without overlapping existing clips on `track_id`
    ///   (snapping `start_ms` to the track tail whenever `start_ms < tail_ms`).
    /// - `Overlay`: keeps `clip.start_ms` and finds or auto-creates a non-overlapping upper track
    ///   of the same `TrackKind` (e.g. `v2`, `v3`, ...).
    /// - `Exact`: places at `clip.start_ms` on `track_id` after resolving any direct overlap.
    pub fn place_clip(
        &mut self,
        track_id: &str,
        mut clip: TimelineClip,
        placement_mode: ClipPlacementMode,
    ) -> Result<String, TimelineError> {
        clip.validate()?;
        if self.clip_id_exists(&clip.id) {
            return Err(TimelineError::InvalidSpec(format!(
                "Clip id already exists: {}",
                clip.id
            )));
        }

        let target_idx = self
            .tracks
            .iter()
            .position(|t| t.id == track_id)
            .ok_or_else(|| TimelineError::TrackNotFound(track_id.to_string()))?;
        let target_kind = self.tracks[target_idx].kind;
        if target_kind == TrackKind::Subtitle {
            return Err(TimelineError::InvalidSpec(format!(
                "Cannot place media clip on subtitle track '{track_id}'"
            )));
        }
        if target_kind != TrackKind::Video
            && (clip.start_frame.is_some()
                || clip.duration_frames.is_some()
                || clip.source_in_frame.is_some())
        {
            return Err(TimelineError::InvalidSpec(format!(
                "Frame-based timing applies to video tracks only (track '{track_id}' is {target_kind:?})"
            )));
        }
        let rate = self.rational_fps();
        if target_kind == TrackKind::Video && clip.has_frame_timing() {
            clip.sync_ms_from_frames_rational(rate);
        }

        match placement_mode {
            ClipPlacementMode::Append => {
                if clip.has_frame_timing() {
                    let tail_frame = self.tracks[target_idx].tail_frame_rational(rate);
                    let sf = clip.start_frame.unwrap_or(0).max(tail_frame);
                    clip.start_frame = Some(sf);
                    clip.sync_ms_from_frames_rational(rate);
                } else {
                    let tail_ms = self.tracks[target_idx].tail_ms();
                    if clip.start_ms < tail_ms {
                        clip.start_ms = tail_ms;
                    }
                }
                let chosen_id = self.tracks[target_idx].id.clone();
                self.tracks[target_idx].clips.push(clip);
                self.tracks[target_idx].sort_clips();
                Ok(chosen_id)
            }
            ClipPlacementMode::Overlay => {
                // Find first same-kind track starting from target_idx without overlap
                for idx in target_idx..self.tracks.len() {
                    let overlaps = if let Some((sf, ef)) = clip.effective_frame_range_rational(rate)
                    {
                        self.tracks[idx].has_frame_overlap_rational(sf, ef - sf, rate, None)
                    } else {
                        self.tracks[idx].has_overlap(clip.start_ms, clip.duration_ms, None)
                    };
                    if self.tracks[idx].kind == target_kind && !overlaps {
                        let chosen_id = self.tracks[idx].id.clone();
                        self.tracks[idx].clips.push(clip);
                        self.tracks[idx].sort_clips();
                        return Ok(chosen_id);
                    }
                }
                // Auto-allocate a new upper track of the same kind (e.g. v3, v4...)
                let new_track_id = self.allocate_next_track(target_kind);
                let new_idx = self
                    .tracks
                    .iter()
                    .position(|t| t.id == new_track_id)
                    .ok_or_else(|| TimelineError::TrackNotFound(new_track_id.clone()))?;
                self.tracks[new_idx].clips.push(clip);
                self.tracks[new_idx].sort_clips();
                Ok(new_track_id)
            }
            ClipPlacementMode::Exact => {
                if let Some((sf, ef)) = clip.effective_frame_range_rational(rate) {
                    let resolved_sf = self.tracks[target_idx]
                        .resolve_non_overlapping_start_frame_rational(sf, ef - sf, rate, None);
                    clip.start_frame = Some(resolved_sf);
                    clip.sync_ms_from_frames_rational(rate);
                } else {
                    let resolved_start = self.tracks[target_idx].resolve_non_overlapping_start(
                        clip.start_ms,
                        clip.duration_ms,
                        None,
                    );
                    clip.start_ms = resolved_start;
                }
                let chosen_id = self.tracks[target_idx].id.clone();
                self.tracks[target_idx].clips.push(clip);
                self.tracks[target_idx].sort_clips();
                Ok(chosen_id)
            }
        }
    }

    pub fn move_clip(
        &mut self,
        from_track_id: &str,
        clip_id: &str,
        to_track_id: &str,
        target_start_ms: u32,
    ) -> Result<(), TimelineError> {
        self.move_clip_with_frame(from_track_id, clip_id, to_track_id, target_start_ms, None)
    }

    pub fn move_clip_with_frame(
        &mut self,
        from_track_id: &str,
        clip_id: &str,
        to_track_id: &str,
        target_start_ms: u32,
        target_start_frame: Option<u64>,
    ) -> Result<(), TimelineError> {
        let from_idx = self
            .tracks
            .iter()
            .position(|t| t.id == from_track_id)
            .ok_or_else(|| TimelineError::TrackNotFound(from_track_id.to_string()))?;
        let to_idx = self
            .tracks
            .iter()
            .position(|t| t.id == to_track_id)
            .ok_or_else(|| TimelineError::TrackNotFound(to_track_id.to_string()))?;

        let from_kind = self.tracks[from_idx].kind;
        let to_kind = self.tracks[to_idx].kind;
        if to_kind == TrackKind::Subtitle
            || (from_kind == TrackKind::Video) != (to_kind == TrackKind::Video)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "Cannot move clip from track '{from_track_id}' ({from_kind:?}) to incompatible track '{to_track_id}' ({to_kind:?})"
            )));
        }
        if target_start_frame.is_some() && to_kind != TrackKind::Video {
            return Err(TimelineError::InvalidSpec(format!(
                "Frame-based move applies to video tracks only (track '{to_track_id}' is {to_kind:?})"
            )));
        }

        let clip_pos = self.tracks[from_idx]
            .clips
            .iter()
            .position(|c| c.id == clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;
        let mut clip = self.tracks[from_idx].clips.remove(clip_pos);
        let rate = self.rational_fps();

        if let Some(desired_sf) = target_start_frame {
            let df = clip
                .duration_frames
                .unwrap_or_else(|| rate.duration_ms_to_frame_count(clip.duration_ms))
                .max(1);
            let resolved_sf = self.tracks[to_idx]
                .resolve_non_overlapping_start_frame_rational(desired_sf, df, rate, None);
            clip.start_frame = Some(resolved_sf);
            clip.duration_frames = Some(df);
            clip.sync_ms_from_frames_rational(rate);
        } else if clip.has_frame_timing() {
            let desired_sf = rate.time_ms_to_frame(target_start_ms);
            let df = clip
                .duration_frames
                .unwrap_or_else(|| rate.duration_ms_to_frame_count(clip.duration_ms))
                .max(1);
            let resolved_sf = self.tracks[to_idx]
                .resolve_non_overlapping_start_frame_rational(desired_sf, df, rate, None);
            clip.start_frame = Some(resolved_sf);
            clip.duration_frames = Some(df);
            clip.sync_ms_from_frames_rational(rate);
        } else {
            let snapped_start = self.tracks[to_idx].resolve_non_overlapping_start(
                target_start_ms,
                clip.duration_ms,
                None,
            );
            clip.start_ms = snapped_start;
        }
        self.tracks[to_idx].clips.push(clip);
        self.tracks[to_idx].sort_clips();
        Ok(())
    }

    pub fn trim_clip(
        &mut self,
        track_id: &str,
        clip_id: &str,
        start_ms: Option<u32>,
        duration_ms: Option<u32>,
        source_in_ms: Option<u32>,
    ) -> Result<(), TimelineError> {
        self.trim_clip_with_frames(
            track_id,
            clip_id,
            start_ms,
            duration_ms,
            source_in_ms,
            None,
            None,
            None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn trim_clip_with_frames(
        &mut self,
        track_id: &str,
        clip_id: &str,
        start_ms: Option<u32>,
        duration_ms: Option<u32>,
        source_in_ms: Option<u32>,
        start_frame: Option<u64>,
        duration_frames: Option<u64>,
        source_in_frame: Option<u64>,
    ) -> Result<(), TimelineError> {
        let rate = self.rational_fps();
        let track = self
            .tracks
            .iter_mut()
            .find(|t| t.id == track_id)
            .ok_or_else(|| TimelineError::TrackNotFound(track_id.to_string()))?;

        let existing = track
            .clips
            .iter()
            .find(|c| c.id == clip_id)
            .cloned()
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;

        let has_frame_patch =
            start_frame.is_some() || duration_frames.is_some() || source_in_frame.is_some();
        if has_frame_patch && track.kind != TrackKind::Video {
            return Err(TimelineError::InvalidSpec(format!(
                "Frame-based trim applies to video tracks only (track '{track_id}' is {:?})",
                track.kind
            )));
        }
        if duration_frames == Some(0) {
            return Err(TimelineError::InvalidSpec(
                "Trimmed clip duration_frames must be positive".to_string(),
            ));
        }

        if has_frame_patch || existing.has_frame_timing() {
            if duration_ms == Some(0) {
                return Err(TimelineError::InvalidSpec(
                    "Trimmed clip duration must be positive".to_string(),
                ));
            }
            let next_sf = start_frame
                .or_else(|| start_ms.map(|ms| rate.time_ms_to_frame(ms)))
                .or(existing.start_frame)
                .unwrap_or_else(|| rate.time_ms_to_frame(existing.start_ms));
            let next_df = duration_frames
                .or_else(|| duration_ms.map(|ms| rate.duration_ms_to_frame_count(ms)))
                .or(existing.duration_frames)
                .unwrap_or_else(|| rate.duration_ms_to_frame_count(existing.duration_ms))
                .max(1);
            let next_sif = source_in_frame.or(existing.source_in_frame);
            let next_source_in_ms = source_in_ms.unwrap_or(existing.source_in_ms);

            let resolved_sf = track.resolve_non_overlapping_start_frame_rational(
                next_sf,
                next_df,
                rate,
                Some(clip_id),
            );

            let clip = track
                .clips
                .iter_mut()
                .find(|c| c.id == clip_id)
                .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;
            clip.start_frame = Some(resolved_sf);
            clip.duration_frames = Some(next_df);
            clip.source_in_frame = next_sif;
            if next_sif.is_none() {
                clip.source_in_ms = next_source_in_ms;
            }
            clip.sync_ms_from_frames_rational(rate);
            clip.validate()?;
            track.sort_clips();
            return Ok(());
        }

        let next_start = start_ms.unwrap_or(existing.start_ms);
        let next_dur = duration_ms.unwrap_or(existing.duration_ms);
        let next_source_in = source_in_ms.unwrap_or(existing.source_in_ms);
        if next_dur == 0 {
            return Err(TimelineError::InvalidSpec(
                "Trimmed clip duration must be positive".to_string(),
            ));
        }

        let resolved_start =
            track.resolve_non_overlapping_start(next_start, next_dur, Some(clip_id));

        let clip = track
            .clips
            .iter_mut()
            .find(|c| c.id == clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;
        clip.start_ms = resolved_start;
        clip.duration_ms = next_dur;
        clip.source_in_ms = next_source_in;
        clip.validate()?;
        track.sort_clips();
        Ok(())
    }

    pub fn split_clip(
        &mut self,
        track_id: &str,
        clip_id: &str,
        split_at_ms: u32,
        right_clip_id: Option<String>,
    ) -> Result<String, TimelineError> {
        let candidate_right_id = match right_clip_id {
            Some(id) if !id.trim().is_empty() => {
                if self.clip_id_exists(&id) {
                    return Err(TimelineError::InvalidSpec(format!(
                        "Split right clip id already exists: {id}"
                    )));
                }
                id
            }
            _ => self.next_unique_split_clip_id(clip_id),
        };

        let rate = self.rational_fps();
        let track = self
            .tracks
            .iter_mut()
            .find(|t| t.id == track_id)
            .ok_or_else(|| TimelineError::TrackNotFound(track_id.to_string()))?;
        let clip_idx = track
            .clips
            .iter()
            .position(|c| c.id == clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;

        let orig = track.clips[clip_idx].clone();
        if split_at_ms <= orig.start_ms || split_at_ms >= orig.end_ms() {
            return Err(TimelineError::InvalidSpec(format!(
                "Split point {split_at_ms}ms must fall strictly inside clip [{}, {})",
                orig.start_ms,
                orig.end_ms()
            )));
        }

        let left_duration = split_at_ms - orig.start_ms;
        let right_duration = orig.duration_ms - left_duration;
        let speed = orig.effective_speed();
        let source_advance = (f64::from(left_duration) * speed).round() as u32;

        let (left_keyframes, right_keyframes) = split_clip_keyframes(&orig, left_duration);

        let orig_frame_range = orig.effective_frame_range_rational(rate);
        let orig_source_in_frame = orig.source_in_frame;

        let mut left_clip = orig.clone();
        left_clip.duration_ms = left_duration;
        left_clip.keyframes = left_keyframes;
        left_clip.fade_in_ms = orig.fade_in_ms.min(left_duration);
        left_clip.fade_out_ms = 0;

        let mut right_clip = TimelineClip {
            id: candidate_right_id.clone(),
            name: format!("{} (Part 2)", orig.name),
            source_path: orig.source_path,
            start_ms: split_at_ms,
            duration_ms: right_duration,
            source_in_ms: orig.source_in_ms.saturating_add(source_advance),
            transform: orig.transform,
            adjustment: orig.adjustment,
            transition_in: None,
            keyframes: right_keyframes,
            effects: orig
                .effects
                .into_iter()
                .map(|mut eff| {
                    eff.id = format!("{}_r", eff.id);
                    eff
                })
                .collect(),
            volume_db: orig.volume_db,
            audio_gain_db: orig.audio_gain_db,
            fade_in_ms: 0,
            fade_out_ms: orig.fade_out_ms.min(right_duration),
            muted: orig.muted,
            fit_mode: orig.fit_mode,
            start_frame: None,
            duration_frames: None,
            source_in_frame: None,
        };

        if let Some((sf, ef)) = orig_frame_range {
            let split_f = rate.time_ms_to_frame(split_at_ms);
            if split_f > sf && split_f < ef {
                let left_df = split_f - sf;
                let right_df = ef - split_f;
                left_clip.start_frame = Some(sf);
                left_clip.duration_frames = Some(left_df);
                left_clip.sync_ms_from_frames_rational(rate);

                right_clip.start_frame = Some(split_f);
                right_clip.duration_frames = Some(right_df);
                if let Some(orig_sif) = orig_source_in_frame {
                    let src_adv_frames = ((left_df as f64) * speed).round().max(0.0) as u64;
                    right_clip.source_in_frame = Some(orig_sif.saturating_add(src_adv_frames));
                }
                right_clip.sync_ms_from_frames_rational(rate);
            } else {
                left_clip.start_frame = None;
                left_clip.duration_frames = None;
                left_clip.source_in_frame = None;
            }
        }

        track.clips[clip_idx] = left_clip;
        track.clips.insert(clip_idx + 1, right_clip);
        track.sort_clips();
        if let Some(&blend_mode) = self.clip_blend_modes.get(clip_id) {
            if blend_mode != TimelineBlendMode::Normal {
                self.clip_blend_modes
                    .insert(candidate_right_id.clone(), blend_mode);
            }
        }
        if let Some(dsp) = self.clip_audio_dsp.get(clip_id).cloned() {
            let (left_dsp, right_dsp) = dsp.split_at(left_duration, right_duration);
            if left_dsp.is_default() {
                self.clip_audio_dsp.remove(clip_id);
            } else {
                self.clip_audio_dsp.insert(clip_id.to_string(), left_dsp);
            }
            if !right_dsp.is_default() {
                self.clip_audio_dsp
                    .insert(candidate_right_id.clone(), right_dsp);
            }
        }
        if let Some(model3d) = self.clip_model3d.get(clip_id).cloned() {
            let (left_m, right_m) = model3d.split_at(left_duration);
            self.clip_model3d.insert(clip_id.to_string(), left_m);
            self.clip_model3d
                .insert(candidate_right_id.clone(), right_m);
        }
        if let Some(overlays) = self.clip_scene_overlays.get(clip_id).cloned() {
            self.clip_scene_overlays
                .insert(candidate_right_id.clone(), overlays);
        }
        if let Some(adv_color) = self.clip_advanced_color.get(clip_id).cloned() {
            self.clip_advanced_color
                .insert(candidate_right_id.clone(), adv_color);
        }
        if let Some(keyer) = self.clip_keyers.get(clip_id).cloned() {
            self.clip_keyers.insert(candidate_right_id.clone(), keyer);
        }
        if let Some(plane) = self.clip_depth_planes.get(clip_id).cloned() {
            self.clip_depth_planes
                .insert(candidate_right_id.clone(), plane);
        }
        if let Some(mt) = self.clip_motion_tracking.get(clip_id).cloned() {
            self.clip_motion_tracking
                .insert(candidate_right_id.clone(), mt);
        }
        if let Some(hierarchy) = self.clip_transform_hierarchy.get(clip_id).cloned() {
            self.clip_transform_hierarchy
                .insert(candidate_right_id.clone(), hierarchy);
        }
        if let Some(track_matte) = self.clip_track_mattes.get(clip_id).cloned() {
            self.clip_track_mattes
                .insert(candidate_right_id.clone(), track_matte);
        }
        if let Some(settings) = self.clip_scene_settings.get(clip_id).cloned() {
            self.clip_scene_settings
                .insert(candidate_right_id.clone(), settings);
        }
        if let Some(&src_fps) = self.clip_source_fps.get(clip_id) {
            self.clip_source_fps
                .insert(candidate_right_id.clone(), src_fps);
        }
        if let Some(seq_spec) = self.clip_image_sequences.get(clip_id).cloned() {
            self.clip_image_sequences
                .insert(candidate_right_id.clone(), seq_spec);
        }
        Ok(candidate_right_id)
    }

    pub fn remove_clip(&mut self, track_id: &str, clip_id: &str) -> Result<(), TimelineError> {
        let track = self
            .tracks
            .iter_mut()
            .find(|t| t.id == track_id)
            .ok_or_else(|| TimelineError::TrackNotFound(track_id.to_string()))?;
        let removed_compound_id = track
            .clips
            .iter()
            .find(|c| c.id == clip_id)
            .and_then(|c| c.compound_clip_id().map(str::to_string));
        let before = track.clips.len();
        track.clips.retain(|c| c.id != clip_id);
        if track.clips.len() == before {
            return Err(TimelineError::ClipNotFound(clip_id.to_string()));
        }
        self.audio_split_edits
            .retain(|item| item.clip_id != clip_id);
        self.speed_ramps.retain(|item| item.clip_id != clip_id);
        self.styled_transitions
            .retain(|item| item.clip_id != clip_id);
        self.clip_blend_modes.remove(clip_id);
        self.clip_audio_dsp.remove(clip_id);
        self.clip_model3d.remove(clip_id);
        self.clip_scene_overlays.remove(clip_id);
        self.clip_advanced_color.remove(clip_id);
        self.clip_keyers.remove(clip_id);
        self.clip_depth_planes.remove(clip_id);
        self.clip_motion_tracking.remove(clip_id);
        self.clip_transform_hierarchy.remove(clip_id);
        self.clip_track_mattes.remove(clip_id);
        self.clip_track_mattes
            .retain(|_, spec| spec.matte_clip_id.trim() != clip_id);
        let orphaned_children: Vec<String> = self
            .clip_transform_hierarchy
            .iter()
            .filter_map(|(child_id, spec)| {
                (spec.parent_clip_id.as_deref() == Some(clip_id)).then_some(child_id.clone())
            })
            .collect();
        for child_id in orphaned_children {
            if let Some(spec) = self.clip_transform_hierarchy.get_mut(&child_id) {
                spec.parent_clip_id = None;
            }
            if self
                .clip_transform_hierarchy
                .get(&child_id)
                .is_some_and(ClipTransformHierarchySpec::is_default)
            {
                self.clip_transform_hierarchy.remove(&child_id);
            }
        }
        self.clip_scene_settings.remove(clip_id);
        self.clip_source_fps.remove(clip_id);
        self.clip_image_sequences.remove(clip_id);
        self.compound_instance_metadata.remove(clip_id);
        if let Some(cid) = removed_compound_id {
            self.prune_unused_compound_definition(&cid);
        }
        Ok(())
    }

    pub fn build_frame_spec(
        &self,
        time_ms: u32,
        max_width: Option<u32>,
        background_hex: String,
    ) -> TimelineFrameSpec {
        let frame_index = self.rational_fps().time_ms_to_frame(time_ms);
        self.build_frame_spec_internal(frame_index, time_ms, max_width, background_hex)
    }

    pub fn build_frame_spec_at_frame(
        &self,
        frame_index: u64,
        max_width: Option<u32>,
        background_hex: String,
    ) -> TimelineFrameSpec {
        let time_ms = self.rational_fps().frame_to_time_ms(frame_index);
        self.build_frame_spec_internal(frame_index, time_ms, max_width, background_hex)
    }

    fn build_frame_spec_internal(
        &self,
        frame_index: u64,
        time_ms: u32,
        max_width: Option<u32>,
        background_hex: String,
    ) -> TimelineFrameSpec {
        let expanded = self.expanded_for_evaluation();
        let seq = expanded.as_ref();
        let full_width = even_px(seq.width.max(2));
        let full_height = even_px(seq.height.max(2));
        let (out_width, out_height) = match max_width {
            Some(max_w) if max_w > 0 && seq.width > max_w => {
                let scale = f64::from(max_w) / f64::from(seq.width);
                let h = ((f64::from(seq.height) * scale).round().max(2.0)) as u32;
                (even_px(max_w), even_px(h))
            }
            _ => (full_width, full_height),
        };
        let preview_scale = if out_width == full_width && out_height == full_height {
            1.0
        } else {
            let sx = f64::from(out_width) / f64::from(full_width);
            let sy = f64::from(out_height) / f64::from(full_height);
            ((sx + sy) * 0.5).clamp(1e-3, 1.0)
        };

        let hidden_matte_ids = hidden_track_matte_source_ids(&seq.clip_track_mattes);
        let referenced_matte_ids = referenced_track_matte_source_ids(&seq.clip_track_mattes);

        let mut track_matte_sources: BTreeMap<String, ActiveFrameLayer> = BTreeMap::new();
        if !referenced_matte_ids.is_empty() {
            let mut video_track_order = 0usize;
            for track in &seq.tracks {
                if track.kind != TrackKind::Video {
                    continue;
                }
                for clip in &track.clips {
                    if !referenced_matte_ids.contains(&clip.id) {
                        continue;
                    }
                    let is_active = match clip.effective_frame_range_rational(seq.rational_fps()) {
                        Some((sf, ef)) => frame_index >= sf && frame_index < ef,
                        None => time_ms >= clip.start_ms && time_ms < clip.end_ms(),
                    };
                    if is_active {
                        let mut matte_layer = seq.build_active_frame_layer(
                            track,
                            clip,
                            video_track_order,
                            out_width,
                            out_height,
                            frame_index,
                            time_ms,
                            None,
                        );
                        matte_layer.smooth_zoom = true;
                        matte_layer.track_matte = None;
                        track_matte_sources.insert(clip.id.clone(), matte_layer);
                    }
                }
                video_track_order += 1;
            }
        }

        let active_layers: Vec<ActiveFrameLayer> =
            resolve_visible_visual_clips_at_frame(seq, frame_index, time_ms)
                .into_iter()
                .filter(|entry| !hidden_matte_ids.contains(&entry.clip.id))
                .map(|entry| {
                    seq.build_active_frame_layer(
                        entry.track,
                        entry.clip,
                        entry.video_track_order,
                        out_width,
                        out_height,
                        frame_index,
                        time_ms,
                        entry.transition,
                    )
                })
                .collect();

        let active_adjustment_clips: Vec<AdjustmentClip> = seq
            .adjustment_clips
            .iter()
            .filter(|adj| adj.overlaps_time(time_ms) && !adj.is_neutral())
            .cloned()
            .collect();

        let seq_rate = seq.rational_fps();
        let active_trim_paths: Vec<TrimPathOverlay> = seq
            .trim_paths
            .iter()
            .filter(|tp| {
                tp.enabled
                    && frame_index >= tp.start_frame_index_rational(seq_rate)
                    && frame_index < tp.end_frame_index_rational(seq_rate)
            })
            .cloned()
            .collect();

        let active_particle_layers: Vec<ParticleLayer> = seq
            .particle_layers
            .iter()
            .filter(|p| {
                p.enabled
                    && frame_index >= p.start_frame_index_rational(seq_rate)
                    && frame_index < p.end_frame_index_rational(seq_rate)
            })
            .cloned()
            .collect();

        let mut active_subtitles: Vec<SubtitleCue> = seq
            .tracks
            .iter()
            .filter(|t| is_subtitle_track_renderable(t))
            .flat_map(|t| t.subtitle_cues.iter())
            .filter(|cue| time_ms >= cue.start_ms && time_ms < cue.end_ms)
            .map(|cue| {
                let mut resolved = cue.clone();
                if resolved.karaoke.is_none() {
                    resolved.karaoke = seq.default_karaoke_subtitle.clone();
                }
                resolved
            })
            .collect();
        // Same stacking order as the exported video's overlays.
        active_subtitles.sort_by_key(|cue| (cue.start_ms, cue.end_ms));

        let all_video_track_ids: Vec<String> = seq
            .tracks
            .iter()
            .filter(|t| t.kind == TrackKind::Video)
            .map(|t| t.id.clone())
            .collect();
        let video_track_ids: Vec<String> = seq
            .tracks
            .iter()
            .filter(|t| is_visual_track_renderable(t))
            .map(|t| t.id.clone())
            .collect();

        TimelineFrameSpec {
            project_id: seq.project_id.clone(),
            revision: seq.revision,
            time_ms,
            frame_index,
            fps: seq.fps.max(1),
            fps_num: seq.fps_num,
            fps_den: seq.fps_den,
            width: out_width,
            height: out_height,
            preview_scale,
            background_hex,
            all_video_track_ids,
            video_track_ids,
            layers: active_layers,
            track_matte_sources,
            adjustment_clips: active_adjustment_clips,
            trim_paths: active_trim_paths,
            particle_layers: active_particle_layers,
            depth_camera: seq.depth_camera.as_ref().filter(|cam| cam.enabled).cloned(),
            subtitles: active_subtitles,
            custom_luts: seq.custom_luts.clone(),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn build_active_frame_layer(
        &self,
        track: &TimelineTrack,
        clip: &TimelineClip,
        video_track_order: usize,
        out_width: u32,
        out_height: u32,
        frame_index: u64,
        time_ms: u32,
        transition: Option<ActiveLayerTransition>,
    ) -> ActiveFrameLayer {
        let rate = self.rational_fps();
        let exact_frame_range = clip.effective_frame_range_rational(rate);
        let holding_tail = match exact_frame_range {
            Some((_, ef)) => frame_index >= ef,
            None => time_ms >= clip.end_ms(),
        };
        let transform_local_ms = if holding_tail {
            clip.duration_ms
        } else if let Some((sf, _)) = exact_frame_range {
            rate.frame_to_time_ms(frame_index.saturating_sub(sf))
        } else {
            time_ms.saturating_sub(clip.start_ms)
        };
        let sample_local_sec = if holding_tail {
            // 動画素材の末尾フレームを確実に抽出するため、EOF を避けて 1 フレーム手前を参照する。
            let step_sec = rate.frame_duration_sec();
            let end_sec = match exact_frame_range {
                Some((sf, ef)) => rate.frame_to_seconds_f64(ef.saturating_sub(sf)),
                None => snap_timeline_ms_to_frame_sec(clip.duration_ms, self.fps),
            };
            (end_sec - step_sec).max(0.0)
        } else if let Some((sf, _)) = exact_frame_range {
            rate.frame_to_seconds_f64(frame_index.saturating_sub(sf))
        } else if rate.is_fractional() {
            let t_sec = rate.frame_to_seconds_f64(rate.time_ms_to_frame(time_ms));
            let start_sec = rate.frame_to_seconds_f64(rate.time_ms_to_frame(clip.start_ms));
            (t_sec - start_sec).max(0.0)
        } else {
            let t_sec = snap_timeline_ms_to_frame_sec(time_ms, self.fps);
            let start_sec = snap_timeline_ms_to_frame_sec(clip.start_ms, self.fps);
            (t_sec - start_sec).max(0.0)
        };
        let local_time_ms_f64 = if holding_tail {
            f64::from(clip.duration_ms)
        } else {
            sample_local_sec * 1_000.0
        };
        let motion_tracking = self.clip_motion_tracking(&clip.id);
        let active_stab = motion_tracking
            .and_then(|mt| mt.stabilization.as_ref())
            .filter(|stab| stab.is_active());
        let active_mosaic_track = motion_tracking
            .and_then(|mt| mt.motion_track.as_ref())
            .filter(|tr| tr.is_mosaic_blur_active())
            .cloned();
        let resolved_pin = self.resolve_track_pin_for_clip(&clip.id);
        let has_motion_tracking =
            active_stab.is_some() || active_mosaic_track.is_some() || resolved_pin.is_some();
        let resolved_hierarchy = self.resolve_clip_hierarchy(&clip.id);
        let has_transform_hierarchy = resolved_hierarchy.is_some();

        let mut evaluated_transform =
            if has_motion_tracking || has_transform_hierarchy || clip.has_hold_keyframe() {
                resolve_smooth_zoom_transform_with_fps(
                    &clip.keyframes,
                    &clip.transform,
                    local_time_ms_f64,
                    self.fps,
                )
            } else {
                clip.evaluate_transform_at(transform_local_ms)
            };
        if let Some(ref hierarchy) = resolved_hierarchy {
            let timeline_time_ms = f64::from(clip.start_ms) + local_time_ms_f64;
            evaluated_transform = evaluate_world_transform_at_ms(
                &evaluated_transform,
                hierarchy,
                timeline_time_ms,
                out_width,
                out_height,
                self.fps,
            )
            .world_transform;
        }
        if let Some(stab) = active_stab {
            evaluated_transform =
                evaluate_stabilization_transform(&evaluated_transform, stab, local_time_ms_f64);
        }
        if let Some(ref pin_data) = resolved_pin {
            let timeline_time_ms = f64::from(clip.start_ms) + local_time_ms_f64;
            let (dx_norm, dy_norm) = evaluate_track_pin_offset(
                &pin_data.source_track,
                &pin_data.pin,
                timeline_time_ms,
                pin_data.source_clip_start_ms,
            );
            evaluated_transform.pan_x = (evaluated_transform.pan_x + dx_norm).clamp(-2.0, 2.0);
            evaluated_transform.pan_y = (evaluated_transform.pan_y + dy_norm).clamp(-2.0, 2.0);
        }
        let mut active_effects: Vec<EffectSpec> =
            clip.effects.iter().filter(|e| e.enabled).cloned().collect();
        let has_keyframed_blur = clip.has_keyframed_blur();
        if let Some(evaluated_blur) =
            clip.evaluate_blur_radius_at_ms(local_time_ms_f64, Some(self.fps))
        {
            let mut updated_existing_blur = false;
            for effect in &mut active_effects {
                if effect.kind == EffectKind::GaussianBlur {
                    effect.intensity = evaluated_blur;
                    updated_existing_blur = true;
                    break;
                }
            }
            if !updated_existing_blur && evaluated_blur > 0.05 {
                active_effects.push(EffectSpec {
                    id: "__keyframed_blur_radius__".to_string(),
                    kind: EffectKind::GaussianBlur,
                    enabled: true,
                    intensity: evaluated_blur,
                    color_hex: None,
                    secondary: None,
                });
            }
        }
        let fit_mode = resolve_clip_fit_mode(
            clip.fit_mode,
            track.default_fit_mode,
            video_track_order,
            out_width,
            out_height,
            &clip.transform,
            &active_effects,
        );
        let smooth_zoom = is_smooth_zoom_eligible(
            &clip.keyframes,
            &clip.transform,
            &active_effects,
            clip.transition_in.as_ref(),
            self.styled_transition_for_clip(&clip.id),
            self.speed_ramp_for_clip(&clip.id),
        );
        let source_time_sec = map_clip_output_to_source_sec(
            clip,
            self.speed_ramp_for_clip(&clip.id),
            sample_local_sec,
        );
        let source_time_ms = (source_time_sec * 1_000.0)
            .round()
            .clamp(0.0, f64::from(u32::MAX)) as u32;
        let model3d = self
            .clip_model3d(&clip.id)
            .cloned()
            .or_else(|| is_model3d_path(&clip.source_path).then(Model3dClipSpec::default));
        let advanced_color = self.clip_advanced_color(&clip.id).cloned();
        let keyer = self.clip_keyer(&clip.id).cloned();
        let is_slide_transition = matches!(
            clip.transition_in.as_ref().map(|tr| tr.kind),
            Some(TransitionKind::Slide)
        );
        let uses_advanced_full_canvas = advanced_color
            .as_ref()
            .is_some_and(|adv| adv.is_active_for_mode(true))
            && !is_slide_transition;
        let uses_keyer_full_canvas =
            keyer.as_ref().is_some_and(ClipKeyerSpec::is_active) && !is_slide_transition;
        let uses_motion_full_canvas =
            (has_motion_tracking || has_transform_hierarchy) && !is_slide_transition;
        let uses_keyframed_blur_full_canvas = has_keyframed_blur && !is_slide_transition;
        let track_matte = self
            .clip_track_matte(&clip.id)
            .filter(|m| m.is_active())
            .cloned();
        let uses_track_matte_full_canvas = track_matte.is_some() && !is_slide_transition;
        let (resolved_source_path, resolved_is_still, is_blank_frame, uses_image_seq_full_canvas) =
            if let Some(seq_spec) = self.clip_image_sequence(&clip.id) {
                let local_frame_offset = if holding_tail {
                    exact_frame_range
                        .map_or_else(
                            || Self::frame_count_for_duration_ms(clip.duration_ms, self.fps),
                            |(sf, ef)| ef.saturating_sub(sf),
                        )
                        .saturating_sub(1)
                } else if let Some((sf, _)) = exact_frame_range {
                    frame_index.saturating_sub(sf)
                } else {
                    Self::frame_index_for_time_ms(transform_local_ms, self.fps)
                };
                match seq_spec.resolve_at_timeline_frame(
                    local_frame_offset,
                    clip.source_in_frame,
                    clip.source_in_ms,
                    self.fps,
                    clip.effective_speed(),
                ) {
                    ResolvedSequenceFrame::ImagePath(path) => {
                        (path.to_string(), true, false, !is_slide_transition)
                    }
                    ResolvedSequenceFrame::Blank => {
                        (String::new(), true, true, !is_slide_transition)
                    }
                }
            } else {
                (
                    clip.source_path.clone(),
                    is_still_image_path(&clip.source_path),
                    false,
                    false,
                )
            };
        ActiveFrameLayer {
            track_id: track.id.clone(),
            track_order: video_track_order,
            clip_id: clip.id.clone(),
            source_path: resolved_source_path,
            is_still_image: resolved_is_still,
            is_blank_frame,
            source_time_ms,
            source_time_sec: Some(source_time_sec),
            local_time_ms: transform_local_ms,
            local_time_ms_f64: Some(local_time_ms_f64),
            transform: evaluated_transform,
            adjustment: clip.adjustment.clone(),
            effects: active_effects,
            fit_mode,
            blend_mode: self.clip_blend_mode(&clip.id),
            smooth_zoom: smooth_zoom
                || uses_advanced_full_canvas
                || uses_keyer_full_canvas
                || uses_motion_full_canvas
                || uses_keyframed_blur_full_canvas
                || uses_track_matte_full_canvas
                || uses_image_seq_full_canvas,
            transition,
            model3d,
            advanced_color,
            keyer,
            motion_track: active_mosaic_track,
            track_matte,
            depth_plane: self.clip_depth_plane(&clip.id).cloned(),
        }
    }

    pub fn build_render_plan(
        &self,
        spec: &VideoExportSpec,
    ) -> Result<TimelineRenderPlan, TimelineError> {
        TimelineRenderPlan::from_sequence(self, spec)
    }

    pub fn build_render_plan_in_range(
        &self,
        spec: &VideoExportSpec,
        range_start_ms: Option<u32>,
        range_end_ms: Option<u32>,
        background_hex: Option<&str>,
    ) -> Result<TimelineRenderPlan, TimelineError> {
        TimelineRenderPlan::from_sequence_in_range(
            self,
            spec,
            range_start_ms,
            range_end_ms,
            background_hex,
        )
    }

    /// Updates sequence resolution and frame rate mid-edit.
    pub fn update_settings(
        &mut self,
        width: u32,
        height: u32,
        fps: u32,
    ) -> Result<(), TimelineError> {
        let next_rate = if self.rational_fps().nominal_int_fps() == fps && self.fps_num.is_some() {
            self.rational_fps()
        } else {
            RationalFps::from_integer(fps)
        };
        self.update_settings_rational(width, height, next_rate, self.drop_frame_timecode)
    }

    pub fn update_settings_rational(
        &mut self,
        width: u32,
        height: u32,
        rate: RationalFps,
        drop_frame: bool,
    ) -> Result<(), TimelineError> {
        if !(16..=7_680).contains(&width) || !(16..=7_680).contains(&height) {
            return Err(TimelineError::InvalidSpec(format!(
                "Timeline width and height must be between 16 and 7680 px (got {width}x{height})"
            )));
        }
        let normalized = RationalFps::new(rate.num, rate.den)?;
        self.width = width;
        self.height = height;
        self.set_rational_fps(normalized, drop_frame)
    }

    pub fn touch(&mut self) {
        self.revision = self.revision.saturating_add(1);
    }

    fn clip_id_exists(&self, clip_id: &str) -> bool {
        self.tracks
            .iter()
            .any(|track| track.clips.iter().any(|c| c.id == clip_id))
    }

    fn next_unique_split_clip_id(&self, base_id: &str) -> String {
        let mut idx = 2u32;
        loop {
            let candidate = format!("{base_id}_part{idx}");
            if !self.clip_id_exists(&candidate) {
                return candidate;
            }
            idx += 1;
        }
    }

    /// Ensures at least `required_count` `TrackKind::Video` tracks exist (appending new
    /// overlay tracks in compositor order) and returns the IDs of newly created tracks.
    pub fn ensure_video_track_count(&mut self, required_count: usize) -> Vec<String> {
        let mut created = Vec::new();
        while self
            .tracks
            .iter()
            .filter(|t| t.kind == TrackKind::Video)
            .count()
            < required_count
        {
            created.push(self.allocate_next_track(TrackKind::Video));
        }
        created
    }

    /// Allocates one additional `TrackKind::Video` track strictly above all existing
    /// video tracks and returns its track ID.
    pub fn allocate_video_track(&mut self) -> String {
        self.allocate_next_track(TrackKind::Video)
    }

    /// Sets the default subtitle style on a subtitle track (defaults to the first subtitle
    /// track when `track_id` is `None`), optionally batch-updating all existing cues on
    /// that track. Returns `(resolved_track_id, updated_cue_count)`.
    pub fn set_subtitle_track_default_style(
        &mut self,
        track_id: Option<&str>,
        style: SubtitleStyle,
        apply_to_existing_cues: bool,
    ) -> Result<(String, usize), TimelineError> {
        style.validate()?;
        let target_idx = match track_id.map(str::trim).filter(|s| !s.is_empty()) {
            Some(tid) => {
                let idx = self
                    .tracks
                    .iter()
                    .position(|t| t.id == tid)
                    .ok_or_else(|| TimelineError::TrackNotFound(tid.to_string()))?;
                if self.tracks[idx].kind != TrackKind::Subtitle {
                    return Err(TimelineError::InvalidSpec(format!(
                        "Track '{tid}' is not a subtitle track"
                    )));
                }
                idx
            }
            None => match self
                .tracks
                .iter()
                .position(|t| t.kind == TrackKind::Subtitle)
            {
                Some(idx) => idx,
                None => {
                    let created_id = self.allocate_next_track(TrackKind::Subtitle);
                    self.tracks
                        .iter()
                        .position(|t| t.id == created_id)
                        .expect("newly allocated subtitle track exists")
                }
            },
        };

        let track = &mut self.tracks[target_idx];
        track.default_subtitle_style = Some(style.clone());
        let mut updated_cues = 0usize;
        if apply_to_existing_cues {
            for cue in &mut track.subtitle_cues {
                cue.style = style.clone();
                updated_cues += 1;
            }
        }
        Ok((track.id.clone(), updated_cues))
    }

    pub fn default_subtitle_style_for_track(&self, track_id: &str) -> Option<SubtitleStyle> {
        self.tracks
            .iter()
            .find(|t| t.id == track_id && t.kind == TrackKind::Subtitle)
            .and_then(|t| t.default_subtitle_style.clone())
    }

    fn allocate_next_track(&mut self, kind: TrackKind) -> String {
        let (prefix, label) = match kind {
            TrackKind::Video => ("v", "Video"),
            TrackKind::AudioBgm => ("a_bgm_", "BGM"),
            TrackKind::AudioAmbient => ("a_ambient_", "Ambient"),
            TrackKind::AudioSfx => ("a_sfx_", "SFX"),
            TrackKind::Subtitle => ("sub_", "Subtitle"),
        };
        let mut n = 1usize;
        loop {
            let candidate = format!("{prefix}{n}");
            if !self.tracks.iter().any(|t| t.id == candidate) {
                let name = if kind == TrackKind::Video {
                    format!("{label} {n} (Overlay)")
                } else {
                    format!("{label} {n}")
                };
                // Insert video tracks right after existing video tracks so compositor ordering stays intuitive
                let track = new_track(&candidate, &name, kind);
                if kind == TrackKind::Video {
                    let insert_pos = self
                        .tracks
                        .iter()
                        .rposition(|t| t.kind == TrackKind::Video)
                        .map_or(0, |pos| pos + 1);
                    self.tracks.insert(insert_pos, track);
                } else {
                    self.tracks.push(track);
                }
                return candidate;
            }
            n += 1;
        }
    }
}

fn new_track(id: &str, name: &str, kind: TrackKind) -> TimelineTrack {
    TimelineTrack {
        id: id.to_string(),
        name: name.to_string(),
        kind,
        muted: false,
        solo: false,
        visible: true,
        volume_db: 0.0,
        gain_db: 0.0,
        pan: 0.0,
        clips: Vec::new(),
        subtitle_cues: Vec::new(),
        default_fit_mode: None,
        default_subtitle_style: None,
    }
}

/// Returns `true` when `path` points to a supported still image file
/// (`.png`, `.jpg`, `.jpeg`, `.webp`, `.bmp`, `.tif`, or `.tiff`).
pub fn is_still_image_path(path: &str) -> bool {
    let trimmed = path.trim();
    let file_name = trimmed.rsplit(['/', '\\']).next().unwrap_or(trimmed);
    let Some((stem, ext)) = file_name.rsplit_once('.') else {
        return false;
    };
    !stem.is_empty() && DEFAULT_STILL_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str())
}

fn even_px(val: u32) -> u32 {
    if val.is_multiple_of(2) {
        val
    } else {
        val.saturating_add(1)
    }
}

fn snap_timeline_ms_to_frame_sec(ms: u32, fps: u32) -> f64 {
    let raw_sec = f64::from(ms) / 1_000.0;
    if fps == 0 {
        return raw_sec;
    }
    let fps_f = f64::from(fps);
    let nearest_frame = (raw_sec * fps_f).round();
    let grid_sec = nearest_frame / fps_f;
    if (raw_sec - grid_sec).abs() <= 0.000_51 {
        grid_sec
    } else {
        raw_sec
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ActiveFrameLayer {
    pub track_id: String,
    #[serde(default)]
    pub track_order: usize,
    pub clip_id: String,
    pub source_path: String,
    pub is_still_image: bool,
    /// When `true`, this layer intentionally renders nothing (fully transparent) at this frame
    /// (e.g. an image sequence missing frame under `GapPolicy::LeaveBlank`).
    #[serde(default)]
    pub is_blank_frame: bool,
    pub source_time_ms: u32,
    /// Exact rational-grid source timestamp in seconds (eliminates integer-ms rounding drift
    /// against export's `fps={fps}:start_time=0:round=up` filter without wide margin fudge).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_time_sec: Option<f64>,
    #[serde(default)]
    pub local_time_ms: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_time_ms_f64: Option<f64>,
    pub transform: ClipTransform,
    pub adjustment: ClipColorAdjustment,
    pub effects: Vec<EffectSpec>,
    #[serde(default)]
    pub fit_mode: ClipFitMode,
    #[serde(default)]
    pub blend_mode: TimelineBlendMode,
    #[serde(default)]
    pub smooth_zoom: bool,
    #[serde(default)]
    pub transition: Option<ActiveLayerTransition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model3d: Option<Model3dClipSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub advanced_color: Option<ClipAdvancedColorSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keyer: Option<ClipKeyerSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub motion_track: Option<ClipMotionTrackSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub track_matte: Option<ClipTrackMatteSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub depth_plane: Option<ClipDepthPlaneSpec>,
}

fn default_preview_scale() -> f64 {
    1.0
}

fn default_frame_fps() -> u32 {
    30
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TimelineFrameSpec {
    pub project_id: String,
    pub revision: u32,
    pub time_ms: u32,
    #[serde(default)]
    pub frame_index: u64,
    #[serde(default = "default_frame_fps")]
    pub fps: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fps_num: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fps_den: Option<u32>,
    pub width: u32,
    pub height: u32,
    /// Uniform preview-to-canvas scale factor (`1.0` when rendered at full sequence resolution).
    #[serde(default = "default_preview_scale")]
    pub preview_scale: f64,
    pub background_hex: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub all_video_track_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub video_track_ids: Vec<String>,
    pub layers: Vec<ActiveFrameLayer>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub track_matte_sources: BTreeMap<String, ActiveFrameLayer>,
    #[serde(default)]
    pub adjustment_clips: Vec<AdjustmentClip>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub trim_paths: Vec<TrimPathOverlay>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub particle_layers: Vec<ParticleLayer>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub depth_camera: Option<DepthCameraSpec>,
    pub subtitles: Vec<SubtitleCue>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub custom_luts: BTreeMap<String, CustomLutEntry>,
}

impl TimelineFrameSpec {
    /// Returns the authoritative rational frame rate (`fps_num / fps_den`, falling back to `fps`).
    pub fn rational_fps(&self) -> RationalFps {
        RationalFps::from_optional_pair(self.fps_num, self.fps_den, self.fps)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TimelineFrameImageFormat {
    #[default]
    Png,
    Jpeg {
        quality: u8,
    },
}

impl TimelineFrameImageFormat {
    pub fn mime_type(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Jpeg { .. } => "image/jpeg",
        }
    }

    pub fn clamped_jpeg_quality(self) -> u8 {
        match self {
            Self::Png => 82,
            Self::Jpeg { quality } => quality.clamp(10, 95),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RenderedTimelineFrame {
    pub project_id: String,
    pub revision: u32,
    pub time_ms: u32,
    pub frame_index: u64,
    pub width: u32,
    pub height: u32,
    pub mime_type: String,
    pub bytes: Vec<u8>,
    pub active_clip_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VideoExportSpec {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub mix_preset: AudioMixPreset,
    pub include_subtitles: bool,
}

impl VideoExportSpec {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.output_path.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "Video export output path must not be empty".to_string(),
            ));
        }
        if self.width == 0 || self.height == 0 || self.fps == 0 {
            return Err(TimelineError::InvalidSpec(
                "Video export dimensions and FPS must be positive".to_string(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VideoExportOutcome {
    pub output_path: String,
    pub mix_preset: AudioMixPreset,
    pub duration_ms: u32,
    pub audible_track_ids: Vec<String>,
    pub ffmpeg_filter_summary: String,
    #[serde(default)]
    pub executed_ffmpeg: bool,
    #[serde(default)]
    pub subtitles_burned_in: bool,
    #[serde(default)]
    pub ffmpeg_args: Vec<String>,
    /// 実際に使った画質・フレームレート・色の記録・音の処理（計画だけで実行しなかった場合は `None`）。
    #[serde(default)]
    pub encoding: Option<AppliedVideoEncoding>,
    /// 書き出された動画ファイルのサイズ（バイト数）。
    #[serde(default)]
    pub file_size_bytes: u64,
}

fn claim_unique_keyframe_id(used: &mut std::collections::HashSet<String>, base: String) -> String {
    if used.insert(base.clone()) {
        return base;
    }
    let mut idx = 2u32;
    loop {
        let candidate = format!("{base}_{idx}");
        if used.insert(candidate.clone()) {
            return candidate;
        }
        idx += 1;
    }
}

/// Splits clip keyframes per `KeyframeProperty` at `left_duration`, preserving
/// interpolated boundary values, AE-style outgoing `Hold` / active easing,
/// exact-timestamp keyframes on both halves, and clamped values when splitting
/// before the first or after the last keyframe of any property.
fn split_clip_keyframes(
    orig: &TimelineClip,
    left_duration: u32,
) -> (Vec<KeyframeSpec>, Vec<KeyframeSpec>) {
    if orig.keyframes.is_empty() {
        return (Vec::new(), Vec::new());
    }

    let mut properties: Vec<KeyframeProperty> = Vec::new();
    let mut seen_props = std::collections::HashSet::new();
    for kf in &orig.keyframes {
        if seen_props.insert(kf.property) {
            properties.push(kf.property);
        }
    }

    let mut left_out = Vec::new();
    let mut right_out = Vec::new();
    let mut used_left = std::collections::HashSet::new();
    let mut used_right = std::collections::HashSet::new();

    for property in properties {
        let mut points: Vec<&KeyframeSpec> = orig
            .keyframes
            .iter()
            .filter(|kf| kf.property == property)
            .collect();
        points.sort_by_key(|kf| kf.time_ms);

        let mut prop_left = Vec::new();
        let mut prop_right = Vec::new();
        let mut has_exact = false;

        for kf in &points {
            if kf.time_ms == left_duration {
                has_exact = true;
            }
            if kf.time_ms <= left_duration {
                let mut cloned = (*kf).clone();
                cloned.id = claim_unique_keyframe_id(&mut used_left, cloned.id);
                prop_left.push(cloned);
            }
            if kf.time_ms >= left_duration {
                let mut shifted = (*kf).clone();
                shifted.id = claim_unique_keyframe_id(&mut used_right, format!("{}_r", shifted.id));
                shifted.time_ms = shifted.time_ms.saturating_sub(left_duration);
                prop_right.push(shifted);
            }
        }

        if !has_exact {
            if prop_left.is_empty() {
                let first = points[0];
                let id = claim_unique_keyframe_id(&mut used_left, format!("{}_split_l", first.id));
                prop_left.push(KeyframeSpec {
                    id,
                    property,
                    time_ms: left_duration,
                    value: first.value,
                    easing: EasingKind::Linear,
                });
            } else if prop_right.is_empty() {
                let last = points[points.len() - 1];
                let id = claim_unique_keyframe_id(&mut used_right, format!("{}_split_r", last.id));
                prop_right.insert(
                    0,
                    KeyframeSpec {
                        id,
                        property,
                        time_ms: 0,
                        value: last.value,
                        easing: EasingKind::Linear,
                    },
                );
            } else {
                let k0 = prop_left.last().expect("prop_left non-empty");
                let k1 = points
                    .iter()
                    .copied()
                    .find(|kf| kf.time_ms > left_duration)
                    .expect("straddling next keyframe");
                let active_easing = resolve_segment_easing(k0.easing, k1.easing);
                let boundary_value = orig
                    .evaluate_property(property, left_duration)
                    .unwrap_or(k0.value);
                let left_id =
                    claim_unique_keyframe_id(&mut used_left, format!("{}_split_l", k0.id));
                let right_id =
                    claim_unique_keyframe_id(&mut used_right, format!("{}_split_r", k0.id));
                prop_left.push(KeyframeSpec {
                    id: left_id,
                    property,
                    time_ms: left_duration,
                    value: boundary_value,
                    easing: active_easing,
                });
                prop_right.insert(
                    0,
                    KeyframeSpec {
                        id: right_id,
                        property,
                        time_ms: 0,
                        value: boundary_value,
                        easing: active_easing,
                    },
                );
            }
        }

        left_out.extend(prop_left);
        right_out.extend(prop_right);
    }

    left_out.sort_by_key(|kf| kf.time_ms);
    right_out.sort_by_key(|kf| kf.time_ms);
    (left_out, right_out)
}
