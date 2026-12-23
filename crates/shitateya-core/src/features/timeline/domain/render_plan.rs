use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::advanced_color::{ClipAdvancedColorSpec, CustomLutEntry};
use super::depth_camera::{ClipDepthPlaneSpec, DepthCameraSpec};
use super::image_sequence::ImageSequenceClipSpec;
use super::keying::ClipKeyerSpec;
use super::motion_tracking::{ClipMotionTrackSpec, ClipStabilizationSpec, ResolvedTrackPin};
use super::particle::{particles_active_frame_span_rational, ParticleLayer, ParticleLayerDepth};
use super::rational_time::RationalFps;
use super::smooth_zoom::{evaluate_blur_radius_at_ms_with_fps, is_smooth_zoom_eligible};
use super::subtitles::{SubtitleCue, SubtitleMotionPlan};
use super::track_matte::{
    hidden_track_matte_source_ids, referenced_track_matte_source_ids, ClipTrackMatteSpec,
};
use super::transform_hierarchy::ResolvedClipHierarchy;
use super::transitions::{
    ffmpeg_angled_wipe_alpha_expr, ffmpeg_slide_in_x_expr, film_burn_grain_strength,
    glitch_rgb_shifts, hex_to_colorbalance_deltas, plan_same_track_transitions,
    resolve_incoming_transition, styled_motion_blur_sigma, styled_transition_fade_duration_sec,
    whip_zoom_amount, IncomingTransition, TrackClipTransitionInput,
};
use super::trim_path::{
    trim_paths_active_frame_span_rational, TrimPathMarkerKind, TrimPathOverlay,
};
use super::visibility::{
    collect_renderable_visual_clips, is_subtitle_track_renderable, is_visual_track_renderable,
    visual_clip_visible_end_ms,
};
use super::voice_cleanup::{build_voice_cleanup_ffmpeg_filters, VoiceCleanupSpec};
use super::{
    fit_target_box, hold_switch_threshold_sec, is_model3d_path, is_still_image_path,
    required_source_duration_ms, resolve_clip_fit_mode, resolve_segment_easing,
    speed_ramp_segments_for_output, vignette_angle_for_intensity, AdjustmentClip,
    AdjustmentPlacement, AudioMixPreset, ClipAudioDspSpec, ClipColorAdjustment, ClipFitMode,
    ClipTransform, EasingKind, EffectKind, EffectSpec, KeyframeProperty, KeyframeSpec,
    Model3dClipSpec, SpeedRampSpec, StyledTransitionSpec, TimelineBlendMode, TimelineError,
    TimelineSequence, TrackKind, TransitionKind, TransitionSpec, TransitionStyle, VideoExportSpec,
    MAX_ADJUSTMENT_ZOOM, MIN_ADJUSTMENT_ZOOM,
};

/// Extra source-read headroom (ms) added to FFmpeg `-t` input windows for speed-ramped
/// streams so codec frame/packet boundaries never truncate the final segment early.
const SPEED_RAMP_INPUT_READ_MARGIN_MS: u32 = 250;

/// Returns `value` when finite, otherwise `fallback`.
fn finite_or(value: f64, fallback: f64) -> f64 {
    if value.is_finite() {
        value
    } else {
        fallback
    }
}

fn default_trim_path_scale() -> f64 {
    1.0
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VideoLayerPlan {
    pub track_id: String,
    pub track_order: usize,
    pub clip_id: String,
    #[serde(default)]
    pub clip_name: String,
    pub source_path: String,
    pub is_still_image: bool,
    pub start_ms: u32,
    pub duration_ms: u32,
    pub source_in_ms: u32,
    pub speed: f64,
    pub transform: ClipTransform,
    pub adjustment: ClipColorAdjustment,
    pub transition_in: Option<TransitionSpec>,
    #[serde(default)]
    pub styled_transition_in: Option<StyledTransitionSpec>,
    #[serde(default)]
    pub speed_ramp: Option<SpeedRampSpec>,
    pub keyframes: Vec<KeyframeSpec>,
    pub effects: Vec<EffectSpec>,
    pub scaled_width: u32,
    pub scaled_height: u32,
    #[serde(default)]
    pub fit_mode: ClipFitMode,
    #[serde(default)]
    pub blend_mode: TimelineBlendMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model3d: Option<Model3dClipSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub advanced_color: Option<ClipAdvancedColorSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keyer: Option<ClipKeyerSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stabilization: Option<ClipStabilizationSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub motion_track: Option<ClipMotionTrackSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_track_pin: Option<ResolvedTrackPin>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_hierarchy: Option<ResolvedClipHierarchy>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub track_matte: Option<ClipTrackMatteSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_frame: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_frames: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_in_frame: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_fps: Option<RationalFps>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub blur_effect_disabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub depth_plane: Option<ClipDepthPlaneSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_sequence: Option<ImageSequenceClipSpec>,
}

impl VideoLayerPlan {
    /// Returns the half-open integer frame range `[start_frame, end_frame)` when this layer
    /// carries frame-accurate timing, or `None` for legacy millisecond-based layers.
    pub fn effective_frame_range(&self, fps: u32) -> Option<(u64, u64)> {
        self.effective_frame_range_rational(RationalFps::from_integer(fps))
    }

    pub fn effective_frame_range_rational(&self, rate: RationalFps) -> Option<(u64, u64)> {
        if self.start_frame.is_none() && self.duration_frames.is_none() {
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
    /// このレイヤーが透過 PNG 連番クリップかを返す。
    pub fn is_image_sequence(&self) -> bool {
        self.image_sequence.is_some()
    }

    /// このレイヤーが 3D モデル（`.glb`/`.obj`）のソフトウェアレンダリング対象かを返す。
    pub fn is_model3d(&self) -> bool {
        self.model3d.is_some() || is_model3d_path(&self.source_path)
    }

    /// このレイヤーが基本色調補正（露出・コントラスト・明部・暗部・彩度・色温度・色かぶり）の対象かを返す。
    pub fn has_primary_color_adjustment(&self) -> bool {
        !self.adjustment.is_neutral()
    }

    /// このレイヤーが高度な色補正パイプライン（Film Look / Node Graph / HSL Qualifier /
    /// Selective Color Curves / Power Windows / 3D `.cube` LUT）の対象かを返す。
    pub fn has_advanced_color_grade(&self) -> bool {
        self.advanced_color
            .as_ref()
            .is_some_and(ClipAdvancedColorSpec::is_active)
    }

    /// このレイヤーがクロマキー／ルマキー透過処理の対象かを返す。
    pub fn has_active_keyer(&self) -> bool {
        self.keyer.as_ref().is_some_and(ClipKeyerSpec::is_active)
    }

    /// このレイヤーが追従モザイク・ぼかしの対象かを返す。
    pub fn has_active_mosaic_blur(&self) -> bool {
        self.motion_track
            .as_ref()
            .is_some_and(ClipMotionTrackSpec::is_mosaic_blur_active)
    }

    /// このレイヤーが手ブレ補正・追従モザイク・追従ピン留めの対象かを返す。
    pub fn has_motion_tracking_or_stabilization(&self) -> bool {
        self.stabilization
            .as_ref()
            .is_some_and(ClipStabilizationSpec::is_active)
            || self.has_active_mosaic_blur()
            || self.resolved_track_pin.is_some()
    }

    /// このレイヤーが支点（Anchor Point）または親子階層合成の対象かを返す。
    pub fn has_transform_hierarchy(&self) -> bool {
        self.resolved_hierarchy
            .as_ref()
            .is_some_and(ResolvedClipHierarchy::is_active)
    }

    /// このレイヤーがトラックマット（アルファ／ルミナンスマットおよび反転）の対象かを返す。
    pub fn has_active_track_matte(&self) -> bool {
        self.track_matte
            .as_ref()
            .is_some_and(ClipTrackMatteSpec::is_active)
    }

    /// このレイヤーがキーフレームによる動的ガウスぼかしの対象かを返す。
    pub fn has_keyframed_blur(&self) -> bool {
        !self.blur_effect_disabled
            && self
                .keyframes
                .iter()
                .any(|kf| kf.property == KeyframeProperty::BlurRadius)
    }

    /// 指定ローカル時刻（ms）でのキーフレームぼかし強度（0.0..=50.0）を単一ソースで評価する。
    pub fn evaluate_blur_radius_at_ms(&self, local_time_ms: f64, fps: u32) -> Option<f64> {
        if self.blur_effect_disabled {
            return Some(0.0);
        }
        evaluate_blur_radius_at_ms_with_fps(
            &self.keyframes,
            &self.effects,
            local_time_ms,
            Some(fps),
        )
    }

    /// このレイヤーが 2.5D 多層カメラの奥行き面として有効かを返す。
    pub fn has_active_depth_plane(&self) -> bool {
        self.depth_plane.as_ref().is_some_and(|plane| plane.enabled)
    }

    /// このレイヤーが単一パス・サブピクセル Lanczos3 ズームの対象かを返す。
    pub fn uses_smooth_zoom(&self) -> bool {
        if self.is_model3d() {
            return false;
        }
        is_smooth_zoom_eligible(
            &self.keyframes,
            &self.transform,
            &self.effects,
            self.transition_in.as_ref(),
            self.styled_transition_in.as_ref(),
            self.speed_ramp.as_ref(),
        )
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AudioClipPlan {
    pub clip_id: String,
    #[serde(default)]
    pub clip_name: String,
    pub source_path: String,
    pub start_ms: u32,
    pub duration_ms: u32,
    pub source_in_ms: u32,
    pub speed: f64,
    #[serde(default)]
    pub speed_ramp: Option<SpeedRampSpec>,
    pub effective_base_db: f64,
    #[serde(default)]
    pub clip_gain_db: f64,
    #[serde(default)]
    pub fade_in_ms: u32,
    #[serde(default)]
    pub fade_out_ms: u32,
    #[serde(default)]
    pub audio_dsp: ClipAudioDspSpec,
    /// True for embedded audio automatically extracted from a clip placed on a
    /// video track, where the container may legitimately contain video only
    /// (e.g. silent screen recordings) without an audio stream.
    #[serde(default)]
    pub optional_audio_stream: bool,
    /// Optional exact 48 kHz timeline start sample computed from rational video frame index
    /// (`round(start_frame * den * 48000 / num)`) so embedded audio of frame-timed video clips
    /// aligns to sub-millisecond accuracy on fractional timebases (23.976 / 29.97 / 59.94).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_sample_override: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DuckingWindow {
    pub rule_id: String,
    pub trigger_track_id: String,
    pub start_ms: u32,
    pub end_ms: u32,
    pub attenuation_db: f64,
    pub attack_ms: u32,
    pub release_ms: u32,
}

impl DuckingWindow {
    /// Returns attenuation in dB (<= 0.0) contributed by this window at `time_ms`.
    pub fn attenuation_db_at(&self, time_ms: u32) -> f64 {
        let attenuation_db = finite_or(self.attenuation_db, 0.0);
        if time_ms >= self.start_ms && time_ms <= self.end_ms {
            return attenuation_db;
        }
        let ramp_in_start = self.start_ms.saturating_sub(self.attack_ms);
        if self.attack_ms > 0 && time_ms >= ramp_in_start && time_ms < self.start_ms {
            let ratio = f64::from(time_ms - ramp_in_start) / f64::from(self.attack_ms);
            return attenuation_db * ratio;
        }
        let ramp_out_end = self.end_ms.saturating_add(self.release_ms);
        if self.release_ms > 0 && time_ms > self.end_ms && time_ms <= ramp_out_end {
            let ratio = 1.0 - (f64::from(time_ms - self.end_ms) / f64::from(self.release_ms));
            return attenuation_db * ratio;
        }
        0.0
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AudioTrackPlan {
    pub track_id: String,
    pub kind: TrackKind,
    pub volume_db: f64,
    #[serde(default)]
    pub gain_db: f64,
    #[serde(default)]
    pub pan: f64,
    pub clips: Vec<AudioClipPlan>,
    pub ducking_windows: Vec<DuckingWindow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice_cleanup: Option<VoiceCleanupSpec>,
}

impl AudioTrackPlan {
    pub fn effective_gain_db(&self) -> f64 {
        finite_or(
            finite_or(self.volume_db, 0.0) + finite_or(self.gain_db, 0.0),
            0.0,
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReferencedMediaAsset<'a> {
    pub clip_id: &'a str,
    pub clip_name: &'a str,
    pub source_path: &'a str,
}

impl<'a> ReferencedMediaAsset<'a> {
    pub fn display_label(&self) -> String {
        let name = if !self.clip_name.trim().is_empty() {
            self.clip_name.trim()
        } else {
            self.clip_id.trim()
        };
        if name.is_empty() {
            self.source_path.to_string()
        } else {
            format!("「{name}」({})", self.source_path)
        }
    }
}

pub fn format_missing_media_error(missing: &[ReferencedMediaAsset<'_>]) -> String {
    let items: Vec<String> = missing
        .iter()
        .map(ReferencedMediaAsset::display_label)
        .collect();
    format!(
        "見つからない素材ファイルがあるため動画を書き出せません（動画ファイルは作成されていません）: {}。素材の場所を確認するか、欠損素材をつなぎ直してから再度書き出してください。",
        items.join("、")
    )
}

pub fn format_unreadable_media_error(unreadable: &[(&ReferencedMediaAsset<'_>, String)]) -> String {
    let items: Vec<String> = unreadable
        .iter()
        .map(|(asset, reason)| format!("{}（{}）", asset.display_label(), reason))
        .collect();
    format!(
        "素材ファイルを読み込めないため動画を書き出せません（動画ファイルは作成されていません）: {}。ファイルの読み取り権限や状態を確認してから再度書き出してください。",
        items.join("、")
    )
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FfmpegInputSpec {
    pub source_path: String,
    pub is_still_image: bool,
    pub source_in_ms: u32,
    pub duration_ms: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TimelineRenderPlan {
    pub project_id: String,
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fps_num: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fps_den: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_hex: Option<String>,
    pub total_duration_ms: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub range_start_ms: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub range_end_ms: Option<u32>,
    pub mix_preset: AudioMixPreset,
    pub include_subtitles: bool,
    pub audible_track_ids: Vec<String>,
    pub active_ducking_rule_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub all_video_track_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub video_track_ids: Vec<String>,
    pub video_layers: Vec<VideoLayerPlan>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub track_matte_source_layers: BTreeMap<String, VideoLayerPlan>,
    pub audio_tracks: Vec<AudioTrackPlan>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub master_voice_cleanup: Option<VoiceCleanupSpec>,
    #[serde(default)]
    pub adjustment_clips: Vec<AdjustmentClip>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub trim_paths: Vec<TrimPathOverlay>,
    #[serde(default = "default_trim_path_scale")]
    pub trim_path_scale: f64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub particle_layers: Vec<ParticleLayer>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub depth_camera: Option<DepthCameraSpec>,
    #[serde(default = "default_trim_path_scale")]
    pub depth_camera_scale: f64,
    #[serde(default)]
    pub video_input_count: usize,
    pub subtitle_cues: Vec<SubtitleCue>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub custom_luts: BTreeMap<String, CustomLutEntry>,
    pub inputs: Vec<FfmpegInputSpec>,
    pub filter_complex: String,
    #[serde(default)]
    pub(crate) base_video_filters: Vec<String>,
    #[serde(default)]
    pub(crate) final_video_label: String,
    #[serde(default)]
    pub(crate) audio_filters: Vec<String>,
    pub has_audio_output: bool,
    pub summary: String,
}

impl TimelineRenderPlan {
    pub fn from_sequence(
        sequence: &TimelineSequence,
        spec: &VideoExportSpec,
    ) -> Result<Self, TimelineError> {
        Self::from_sequence_in_range(sequence, spec, None, None, None)
    }

    pub fn rational_fps(&self) -> RationalFps {
        RationalFps::from_optional_pair(self.fps_num, self.fps_den, self.fps)
    }

    pub fn from_sequence_in_range(
        sequence: &TimelineSequence,
        spec: &VideoExportSpec,
        range_start_ms: Option<u32>,
        range_end_ms: Option<u32>,
        background_hex: Option<&str>,
    ) -> Result<Self, TimelineError> {
        Self::from_sequence_in_range_with_min_duration(
            sequence,
            spec,
            None,
            range_start_ms,
            range_end_ms,
            background_hex,
            0,
        )
    }

    pub fn from_sequence_in_range_rational(
        sequence: &TimelineSequence,
        spec: &VideoExportSpec,
        rational_fps_override: Option<RationalFps>,
        range_start_ms: Option<u32>,
        range_end_ms: Option<u32>,
        background_hex: Option<&str>,
    ) -> Result<Self, TimelineError> {
        Self::from_sequence_in_range_with_min_duration(
            sequence,
            spec,
            rational_fps_override,
            range_start_ms,
            range_end_ms,
            background_hex,
            0,
        )
    }

    /// Builds a video-only render plan for a fixed-window preview cache segment where
    /// even empty or partial-clip tail windows must render exact `[range_start_ms, range_end_ms)`.
    pub fn from_sequence_for_preview_segment(
        sequence: &TimelineSequence,
        spec: &VideoExportSpec,
        range_start_ms: u32,
        range_end_ms: u32,
        background_hex: Option<&str>,
    ) -> Result<Self, TimelineError> {
        Self::from_sequence_in_range_with_min_duration(
            sequence,
            spec,
            None,
            Some(range_start_ms),
            Some(range_end_ms),
            background_hex,
            range_end_ms,
        )
    }

    fn from_sequence_in_range_with_min_duration(
        sequence: &TimelineSequence,
        spec: &VideoExportSpec,
        rational_fps_override: Option<RationalFps>,
        range_start_ms: Option<u32>,
        range_end_ms: Option<u32>,
        background_hex: Option<&str>,
        min_total_duration_ms: u32,
    ) -> Result<Self, TimelineError> {
        spec.validate()?;
        let expanded = sequence.expanded_for_evaluation();
        let sequence = expanded.as_ref();
        let seq_rate = sequence.rational_fps();
        let export_rate = match rational_fps_override {
            Some(explicit) => RationalFps::new(explicit.num, explicit.den)?,
            None if spec.fps == sequence.fps => seq_rate,
            None => RationalFps::from_integer(spec.fps),
        };
        let export_int_fps = export_rate.nominal_int_fps();

        let audible_track_ids = sequence.audible_track_ids(spec.mix_preset);
        let active_rules = sequence.active_ducking_rules(spec.mix_preset);
        let active_ducking_rule_ids: Vec<String> =
            active_rules.iter().map(|rule| rule.id.clone()).collect();

        let all_video_track_ids: Vec<String> = sequence
            .tracks
            .iter()
            .filter(|t| t.kind == TrackKind::Video)
            .map(|t| t.id.clone())
            .collect();
        let video_track_ids: Vec<String> = sequence
            .tracks
            .iter()
            .filter(|t| is_visual_track_renderable(t))
            .map(|t| t.id.clone())
            .collect();
        let hidden_matte_ids = hidden_track_matte_source_ids(&sequence.clip_track_mattes);
        let referenced_matte_ids = referenced_track_matte_source_ids(&sequence.clip_track_mattes);
        let track_matte_source_layers = collect_track_matte_source_layers(
            sequence,
            &referenced_matte_ids,
            spec.width,
            spec.height,
            spec.fps,
        );
        let video_layers: Vec<VideoLayerPlan> =
            collect_video_layers(sequence, spec.width, spec.height, export_rate)
                .into_iter()
                .filter(|layer| !hidden_matte_ids.contains(&layer.clip_id))
                .collect();
        let audio_tracks =
            collect_audio_tracks(sequence, &audible_track_ids, &active_rules, spec.mix_preset);
        let master_voice_cleanup = sequence.track_voice_cleanup("master").cloned();
        let adjustment_clips: Vec<AdjustmentClip> = sequence
            .adjustment_clips
            .iter()
            .filter(|adj| adj.enabled && !adj.is_neutral())
            .cloned()
            .collect();
        let trim_paths: Vec<TrimPathOverlay> = sequence
            .trim_paths
            .iter()
            .filter(|tp| tp.enabled && tp.anchors.len() >= 2 && tp.duration_ms > 0)
            .cloned()
            .collect();
        let particle_layers: Vec<ParticleLayer> = sequence
            .particle_layers
            .iter()
            .filter(|p| p.enabled && p.duration_ms > 0)
            .cloned()
            .collect();
        let trim_path_scale = {
            let sx = f64::from(spec.width.max(2)) / f64::from(sequence.width.max(2));
            let sy = f64::from(spec.height.max(2)) / f64::from(sequence.height.max(2));
            ((sx + sy) * 0.5).clamp(1e-3, 16.0)
        };
        let depth_camera = sequence
            .depth_camera
            .as_ref()
            .filter(|cam| cam.enabled)
            .cloned();
        let depth_camera_active = depth_camera.is_some()
            && video_layers
                .iter()
                .any(VideoLayerPlan::has_active_depth_plane);
        let depth_camera_scale = trim_path_scale;
        let subtitle_cues = if spec.include_subtitles {
            collect_subtitle_cues(sequence)
        } else {
            Vec::new()
        };

        let total_duration_ms = sequence.total_duration_ms().max(min_total_duration_ms);
        let effective_full_ms = total_duration_ms.max(1_000);
        let resolved_range =
            resolve_export_window(effective_full_ms, range_start_ms, range_end_ms)?;
        let (norm_start, norm_end) = match resolved_range {
            Some((s, e)) => (Some(s), Some(e)),
            None => (None, None),
        };

        let built = build_filter_graph(
            spec.width,
            spec.height,
            export_rate,
            background_hex,
            total_duration_ms,
            resolved_range,
            &all_video_track_ids,
            &video_track_ids,
            &video_layers,
            &adjustment_clips,
            &audio_tracks,
            master_voice_cleanup.as_ref(),
            &[],
            None,
            depth_camera_active,
            None,
        );

        let audio_clip_count: usize = audio_tracks.iter().map(|t| t.clips.len()).sum();
        let keyframe_count: usize = video_layers.iter().map(|v| v.keyframes.len()).sum();
        let effect_count: usize = video_layers.iter().map(|v| v.effects.len()).sum();
        let styled_transition_count = video_layers
            .iter()
            .filter(|v| v.styled_transition_in.is_some())
            .count();
        let speed_ramp_clip_ids: std::collections::HashSet<&str> = video_layers
            .iter()
            .filter(|v| v.speed_ramp.is_some())
            .map(|v| v.clip_id.as_str())
            .chain(
                audio_tracks
                    .iter()
                    .flat_map(|t| t.clips.iter())
                    .filter(|c| c.speed_ramp.is_some())
                    .map(|c| c.clip_id.as_str()),
            )
            .collect();
        let speed_ramp_count = speed_ramp_clip_ids.len();

        let range_suffix = match resolved_range {
            Some((s, e)) => format!(",range={s}..{e}ms"),
            None => String::new(),
        };
        let summary = format!(
            "scale={}x{},fps={},preset={},audible_tracks={},ducking_rules={},subtitles={},video_clips={},audio_clips={},subtitle_cues={},keyframes={},effects={},adjustment_clips={},styled_transitions={},speed_ramps={}{}",
            spec.width,
            spec.height,
            export_rate.ffmpeg_rate_string(),
            preset_key(spec.mix_preset),
            audible_track_ids.len(),
            active_ducking_rule_ids.len(),
            spec.include_subtitles,
            video_layers.len(),
            audio_clip_count,
            subtitle_cues.len(),
            keyframe_count,
            effect_count,
            adjustment_clips.len(),
            styled_transition_count,
            speed_ramp_count,
            range_suffix,
        );

        Ok(Self {
            project_id: sequence.project_id.clone(),
            output_path: spec.output_path.clone(),
            width: spec.width,
            height: spec.height,
            fps: export_int_fps,
            fps_num: export_rate.is_fractional().then_some(export_rate.num),
            fps_den: export_rate.is_fractional().then_some(export_rate.den),
            background_hex: background_hex.map(str::to_string),
            total_duration_ms,
            range_start_ms: norm_start,
            range_end_ms: norm_end,
            mix_preset: spec.mix_preset,
            include_subtitles: spec.include_subtitles,
            audible_track_ids,
            active_ducking_rule_ids,
            all_video_track_ids,
            video_track_ids,
            video_layers,
            track_matte_source_layers,
            audio_tracks,
            master_voice_cleanup,
            adjustment_clips,
            trim_paths,
            trim_path_scale,
            particle_layers,
            depth_camera,
            depth_camera_scale,
            video_input_count: built.video_input_count,
            subtitle_cues,
            custom_luts: sequence.custom_luts.clone(),
            inputs: built.inputs,
            filter_complex: built.filter_complex,
            base_video_filters: built.base_video_filters,
            final_video_label: built.final_video_label,
            audio_filters: built.audio_filters,
            has_audio_output: built.has_audio_output,
            summary,
        })
    }

    /// Active I/O trim range `(start_ms, end_ms)` when exporting a sub-segment of the timeline.
    pub fn active_range_ms(&self) -> Option<(u32, u32)> {
        match (self.range_start_ms, self.range_end_ms) {
            (Some(start), Some(end)) if end > start => Some((start, end)),
            _ => None,
        }
    }

    /// Effective exported duration in milliseconds (trimmed I/O span when active, else total timeline duration).
    pub fn export_duration_ms(&self) -> u32 {
        match self.active_range_ms() {
            Some((start, end)) => end.saturating_sub(start),
            None => self.total_duration_ms,
        }
    }

    /// 単一パス・サブピクセルズームで供給する `video_layers` のインデックス一覧。
    pub fn smooth_zoom_layer_indices(&self) -> Vec<usize> {
        self.video_layers
            .iter()
            .enumerate()
            .filter_map(|(idx, layer)| layer.uses_smooth_zoom().then_some(idx))
            .collect()
    }

    /// 3D モデル描画ストリームで供給する `video_layers` のインデックス一覧。
    pub fn model3d_layer_indices(&self) -> Vec<usize> {
        self.video_layers
            .iter()
            .enumerate()
            .filter_map(|(idx, layer)| layer.is_model3d().then_some(idx))
            .collect()
    }

    /// 多層カメラ（2.5D）が有効かつ 1 枚以上の有効奥行き面を持つかを返す。
    pub fn has_active_depth_camera(&self) -> bool {
        self.depth_camera.as_ref().is_some_and(|cam| cam.enabled)
            && self
                .video_layers
                .iter()
                .any(VideoLayerPlan::has_active_depth_plane)
    }

    /// 多層カメラの合成ステージを挿入するトラック順（最上位の奥行き面トラック）。
    pub fn depth_stage_track_order(&self) -> Option<usize> {
        if !self.has_active_depth_camera() {
            return None;
        }
        self.video_layers
            .iter()
            .filter(|layer| layer.has_active_depth_plane())
            .map(|layer| layer.track_order)
            .max()
    }

    /// 背面パーティクルを独立 FIFO ではなく多層カメラステージ内（背景直後・上位奥行き面の奥）へ
    /// 統合合成すべきかを返す。確認画面・書き出し・FIFO 起動・音声入力番号計算のすべてがこの単一判定を共有する。
    pub fn composites_behind_particles_in_depth_stage(&self) -> bool {
        let has_behind = particles_active_frame_span_rational(
            &self.particle_layers,
            ParticleLayerDepth::Behind,
            self.rational_fps(),
        )
        .is_some();
        should_composite_behind_particles_in_depth_stage(
            self.has_active_depth_camera(),
            has_behind,
            self.video_layers
                .iter()
                .filter(|layer| layer.has_active_depth_plane())
                .map(|layer| layer.track_order),
        )
    }

    /// `video_layers[layer_idx]` に対応する FFmpeg 映像入力インデックスを返す。
    /// 多層カメラに参加する奥行き面レイヤーは共有ステージ FIFO 側で描画するため `None`。
    pub fn video_input_index_for_layer(&self, layer_idx: usize) -> Option<usize> {
        let depth_active = self.has_active_depth_camera();
        let mut input_idx = 0usize;
        for (idx, layer) in self.video_layers.iter().enumerate() {
            if depth_active && layer.has_active_depth_plane() {
                if idx == layer_idx {
                    return None;
                }
                continue;
            }
            if idx == layer_idx {
                return Some(input_idx);
            }
            input_idx += 1;
        }
        None
    }

    /// raw RGBA FIFO ストリームで FFmpeg へ供給する `video_layers` のインデックス一覧
    /// （スムーズズーム対象、3D モデル描画対象、連番 PNG 対象、基本色調補正対象、
    /// 高度色補正パイプライン対象、キーヤー透過対象、モーショントラッキング／手ブレ補正対象、
    /// 親子階層合成対象、キーフレームぼかし対象の和集合）。
    pub fn raw_rgba_stream_layer_indices(&self) -> Vec<usize> {
        let depth_active = self.has_active_depth_camera();
        self.video_layers
            .iter()
            .enumerate()
            .filter_map(|(idx, layer)| {
                if depth_active && layer.has_active_depth_plane() {
                    return None;
                }
                (layer.uses_smooth_zoom()
                    || layer.is_model3d()
                    || layer.is_image_sequence()
                    || layer.has_primary_color_adjustment()
                    || layer.has_advanced_color_grade()
                    || layer.has_active_keyer()
                    || layer.has_motion_tracking_or_stabilization()
                    || layer.has_transform_hierarchy()
                    || layer.has_keyframed_blur()
                    || layer.has_active_track_matte())
                .then_some(idx)
            })
            .collect()
    }

    /// 動画フレームごとの動的カラオケ字幕（Word / Char / Sweep）を持つ字幕キューのインデックス一覧。
    pub fn animated_karaoke_cue_indices(&self) -> Vec<usize> {
        self.subtitle_cues
            .iter()
            .enumerate()
            .filter_map(|(idx, cue)| cue.has_animated_karaoke().then_some(idx))
            .collect()
    }

    /// 書き出し計画において、時刻 `time_ms` に映像合成へ参加するクリップ ID を奥→手前順で返す。
    pub fn visible_video_clip_ids_at(&self, time_ms: u32) -> Vec<&str> {
        let frame_index = self.rational_fps().time_ms_to_frame(time_ms);
        self.visible_video_clip_ids_at_frame_and_ms(frame_index, time_ms)
    }

    /// 書き出し計画において、整数コマ番号 `frame_index` に映像合成へ参加するクリップ ID を奥→手前順で返す。
    pub fn visible_video_clip_ids_at_frame(&self, frame_index: u64) -> Vec<&str> {
        let time_ms = self.rational_fps().frame_to_time_ms(frame_index);
        self.visible_video_clip_ids_at_frame_and_ms(frame_index, time_ms)
    }

    fn visible_video_clip_ids_at_frame_and_ms(&self, frame_index: u64, time_ms: u32) -> Vec<&str> {
        let rate = self.rational_fps();
        let transition_inputs: Vec<TrackClipTransitionInput<'_>> = self
            .video_layers
            .iter()
            .map(|layer| TrackClipTransitionInput {
                track_id: layer.track_id.as_str(),
                clip_id: layer.clip_id.as_str(),
                start_ms: layer.start_ms,
                duration_ms: layer.duration_ms,
                transition_in: layer.transition_in.as_ref(),
                styled_transition_in: layer.styled_transition_in.as_ref(),
            })
            .collect();
        let same_track_pairs = plan_same_track_transitions(&transition_inputs);

        self.video_layers
            .iter()
            .filter(|layer| {
                let outgoing_pair = same_track_pairs.iter().find(|pair| {
                    pair.track_id == layer.track_id && pair.outgoing_clip_id == layer.clip_id
                });
                let visible_end_ms =
                    visual_clip_visible_end_ms(layer.start_ms, layer.duration_ms, outgoing_pair);
                if let Some((sf, base_ef)) = layer.effective_frame_range_rational(rate) {
                    let visible_ef = if outgoing_pair.is_some() {
                        base_ef.max(clip_output_frame_span(layer.start_ms, visible_end_ms, rate).1)
                    } else {
                        base_ef
                    };
                    frame_index >= sf && frame_index < visible_ef
                } else {
                    time_ms >= layer.start_ms && time_ms < visible_end_ms
                }
            })
            .map(|layer| layer.clip_id.as_str())
            .collect()
    }

    /// Filter graph that burns in subtitles from one transparent full-frame
    /// picture per cue (rendered from [`super::build_subtitle_overlay_svg`]),
    /// in `subtitle_cues` order. Each picture input must be a looped still of
    /// exactly the cue's duration (see [`subtitle_overlay_duration_sec`]) so
    /// its timestamps start at 0 when the cue starts. Motion comes from the
    /// same [`SubtitleMotionPlan`] the preview frame uses, and a cue is shown
    /// on `[start, end)` like the preview.
    pub fn build_filter_complex_with_subtitle_overlays(
        &self,
        cue_input_indices: &[usize],
    ) -> String {
        self.build_filter_complex_with_overrides(&[], cue_input_indices)
    }

    /// Video-only portion of `inputs` (the first `video_input_count` entries).
    /// Used when audio is mixed in Rust and supplied as a single unified PCM input.
    pub fn video_inputs(&self) -> &[FfmpegInputSpec] {
        let count = self.video_input_count.min(self.inputs.len());
        &self.inputs[..count]
    }

    /// Video-only filter graph (ending in `[vout]`), optionally burning in subtitle
    /// overlay inputs at `cue_input_indices`. Excludes the FFmpeg audio filter graph
    /// so export can mux the unified Rust audio mixdown directly.
    pub fn build_video_filter_complex(&self, cue_input_indices: &[usize]) -> String {
        self.build_video_filter_complex_with_overrides(&[], cue_input_indices)
    }

    /// スムーズズーム供給レイヤーと字幕焼き込みを反映した映像のみの `filter_complex`（`[vout]` まで）。
    /// 音は Rust 統一音声エンジンから PCM 入力で渡すため、音声フィルタは含めない。
    pub fn build_video_filter_complex_with_overrides(
        &self,
        smooth_zoom_layers: &[usize],
        cue_input_indices: &[usize],
    ) -> String {
        self.build_video_filter_complex_with_trim_paths(smooth_zoom_layers, cue_input_indices, None)
    }

    /// スムーズズーム・パスのトリミング・字幕焼き込みを反映した映像のみの `filter_complex`（`[vout]` まで）。
    pub fn build_video_filter_complex_with_trim_paths(
        &self,
        smooth_zoom_layers: &[usize],
        cue_input_indices: &[usize],
        trim_path_input_idx: Option<usize>,
    ) -> String {
        self.build_video_filter_complex_with_overlays(
            smooth_zoom_layers,
            cue_input_indices,
            trim_path_input_idx,
            None,
            None,
            None,
        )
    }

    /// スムーズズーム・決定論的パーティクル（奥／手前）・多層カメラステージ・パスのトリミング・字幕焼き込みを反映した
    /// 映像のみの `filter_complex`（`[vout]` まで）。
    pub fn build_video_filter_complex_with_overlays(
        &self,
        smooth_zoom_layers: &[usize],
        cue_input_indices: &[usize],
        trim_path_input_idx: Option<usize>,
        particle_behind_input_idx: Option<usize>,
        particle_front_input_idx: Option<usize>,
        depth_camera_input_idx: Option<usize>,
    ) -> String {
        let (graph, _) = self.build_video_filter_parts_with_overrides(
            smooth_zoom_layers,
            cue_input_indices,
            trim_path_input_idx,
            particle_behind_input_idx,
            particle_front_input_idx,
            depth_camera_input_idx,
        );
        graph.join(";")
    }

    /// スムーズズーム供給レイヤー（rawvideo 入力差し替え）と字幕焼き込みを反映した
    /// `filter_complex` を構築する。`smooth_zoom_layers` が空なら既存グラフと同一になる。
    pub fn build_filter_complex_with_overrides(
        &self,
        smooth_zoom_layers: &[usize],
        cue_input_indices: &[usize],
    ) -> String {
        if smooth_zoom_layers.is_empty()
            && (self.subtitle_cues.is_empty() || cue_input_indices.is_empty())
        {
            return self.filter_complex.clone();
        }
        let (mut graph, audio_filters) = self.build_video_filter_parts_with_overrides(
            smooth_zoom_layers,
            cue_input_indices,
            None,
            None,
            None,
            None,
        );
        graph.extend(audio_filters);
        graph.join(";")
    }

    fn build_video_filter_parts_with_overrides(
        &self,
        smooth_zoom_layers: &[usize],
        cue_input_indices: &[usize],
        trim_path_input_idx: Option<usize>,
        particle_behind_input_idx: Option<usize>,
        particle_front_input_idx: Option<usize>,
        depth_camera_input_idx: Option<usize>,
    ) -> (Vec<String>, Vec<String>) {
        let behind_particle_stream = if self.composites_behind_particles_in_depth_stage() {
            None
        } else {
            match (
                particle_behind_input_idx,
                particles_active_frame_span_rational(
                    &self.particle_layers,
                    ParticleLayerDepth::Behind,
                    self.rational_fps(),
                ),
            ) {
                (Some(idx), Some((sf, ef))) => Some((idx, sf, ef)),
                _ => None,
            }
        };
        let depth_camera_active = self.has_active_depth_camera();
        let (mut graph, mut current_label, audio_filters) = if smooth_zoom_layers.is_empty()
            && behind_particle_stream.is_none()
            && depth_camera_input_idx.is_none()
        {
            (
                self.base_video_filters.clone(),
                self.final_video_label.clone(),
                self.audio_filters.clone(),
            )
        } else {
            let built = build_filter_graph(
                self.width,
                self.height,
                self.rational_fps(),
                self.background_hex.as_deref(),
                self.total_duration_ms,
                self.active_range_ms(),
                &self.all_video_track_ids,
                &self.video_track_ids,
                &self.video_layers,
                &self.adjustment_clips,
                &self.audio_tracks,
                self.master_voice_cleanup.as_ref(),
                smooth_zoom_layers,
                behind_particle_stream,
                depth_camera_active,
                depth_camera_input_idx,
            );
            (
                built.base_video_filters,
                built.final_video_label,
                built.audio_filters,
            )
        };

        if let (Some(front_idx), Some((min_start_frame, max_end_frame))) = (
            particle_front_input_idx,
            particles_active_frame_span_rational(
                &self.particle_layers,
                ParticleLayerDepth::Front,
                self.rational_fps(),
            ),
        ) {
            append_rgba_fifo_overlay_filter(
                &mut graph,
                &mut current_label,
                front_idx,
                min_start_frame,
                max_end_frame,
                self.rational_fps(),
                "particles_front",
            );
        }

        if let (Some(trim_idx), Some((min_start_frame, max_end_frame))) = (
            trim_path_input_idx,
            trim_paths_active_frame_span_rational(&self.trim_paths, self.rational_fps()),
        ) {
            append_rgba_fifo_overlay_filter(
                &mut graph,
                &mut current_label,
                trim_idx,
                min_start_frame,
                max_end_frame,
                self.rational_fps(),
                "trim_path",
            );
        }

        if !self.subtitle_cues.is_empty() && !cue_input_indices.is_empty() {
            for (idx, (cue, &input_idx)) in self
                .subtitle_cues
                .iter()
                .zip(cue_input_indices.iter())
                .enumerate()
            {
                let motion = SubtitleMotionPlan::for_cue(cue, self.width, self.height);
                let start_sec = f64::from(cue.start_ms) / 1_000.0;
                let end_sec = f64::from(cue.end_ms) / 1_000.0;
                let sub_label = format!("sub_ov_{idx}");
                let next_label = format!("v_sub_{idx}");

                let mut picture_chain = vec!["format=rgba".to_string()];
                picture_chain.extend(motion.ffmpeg_alpha_filters());
                picture_chain.push(format!("setpts=PTS+{start_sec:.3}/TB"));
                graph.push(format!(
                    "[{input_idx}:v]{}[{sub_label}]",
                    picture_chain.join(",")
                ));
                graph.push(format!(
                    "[{current_label}][{sub_label}]overlay=x=0:y='{}':enable='gte(t,{start_sec:.3})*lt(t,{end_sec:.3})':eof_action=pass:shortest=0[{next_label}]",
                    motion.ffmpeg_offset_y_expr()
                ));
                current_label = next_label;
            }
        }

        if let Some((start_ms, end_ms)) = self.active_range_ms() {
            let start_sec = f64::from(start_ms) / 1_000.0;
            let end_sec = f64::from(end_ms) / 1_000.0;
            graph.push(format!(
                "[{current_label}]trim=start={start_sec:.3}:end={end_sec:.3},setpts=PTS-STARTPTS,format=yuv420p[vout]"
            ));
        } else {
            graph.push(format!("[{current_label}]format=yuv420p[vout]"));
        }
        (graph, audio_filters)
    }

    pub fn referenced_media_paths(&self) -> Vec<&str> {
        let mut paths = Vec::new();
        for input in &self.inputs {
            if !paths.contains(&input.source_path.as_str()) {
                paths.push(input.source_path.as_str());
            }
        }
        paths
    }

    /// 書き出しに実際に使われる素材ファイル一覧を、クリップ名・場所付きで重複なく返す。
    pub fn referenced_media_assets<'a>(&'a self) -> Vec<ReferencedMediaAsset<'a>> {
        let mut assets: Vec<ReferencedMediaAsset<'a>> = Vec::new();
        let mut push_unique = |clip_id: &'a str, clip_name: &'a str, source_path: &'a str| {
            if let Some(existing) = assets.iter_mut().find(|a| a.source_path == source_path) {
                if existing.clip_name.trim().is_empty() && !clip_name.trim().is_empty() {
                    existing.clip_name = clip_name;
                }
            } else {
                assets.push(ReferencedMediaAsset {
                    clip_id,
                    clip_name,
                    source_path,
                });
            }
        };

        for layer in &self.video_layers {
            push_unique(&layer.clip_id, &layer.clip_name, &layer.source_path);
            if let Some(ref seq) = layer.image_sequence {
                for path in seq.required_render_paths() {
                    push_unique(&layer.clip_id, &layer.clip_name, path);
                }
            }
        }
        for layer in self.track_matte_source_layers.values() {
            push_unique(&layer.clip_id, &layer.clip_name, &layer.source_path);
        }
        for track in &self.audio_tracks {
            for clip in &track.clips {
                push_unique(&clip.clip_id, &clip.clip_name, &clip.source_path);
            }
        }
        for input in &self.inputs {
            push_unique("", "", &input.source_path);
        }
        for tp in &self.trim_paths {
            if tp.enabled && tp.marker.kind == TrimPathMarkerKind::Image {
                if let Some(ref path) = tp.marker.image_path {
                    if !path.trim().is_empty() {
                        push_unique(&tp.id, &tp.name, path);
                    }
                }
            }
        }
        assets
    }
}

pub(crate) fn collect_video_layers(
    sequence: &TimelineSequence,
    out_width: u32,
    out_height: u32,
    export_rate: RationalFps,
) -> Vec<VideoLayerPlan> {
    let mut layers = Vec::new();

    for entry in collect_renderable_visual_clips(sequence) {
        let track = entry.track;
        let clip = entry.clip;
        let track_order = entry.video_track_order;
        let base_zoom = clip
            .evaluate_property(KeyframeProperty::Zoom, 0)
            .unwrap_or(clip.transform.zoom)
            .clamp(0.1, 10.0);
        let rot_kfs = sorted_keyframes(&clip.keyframes, KeyframeProperty::Rotation);
        let active_effects: Vec<EffectSpec> = clip
            .effects
            .iter()
            .filter(|eff| eff.enabled)
            .cloned()
            .collect();
        let fit_mode = resolve_clip_fit_mode(
            clip.fit_mode,
            track.default_fit_mode,
            track_order,
            out_width,
            out_height,
            &clip.transform,
            &active_effects,
        );
        let (mut box_w, mut box_h, rotated_cover) = cover_rotation_target_box(
            fit_mode,
            out_width,
            out_height,
            base_zoom,
            &rot_kfs,
            clip.transform.rotation_deg,
        );
        let crop_x_kfs = sorted_keyframes(&clip.keyframes, KeyframeProperty::CropX);
        let crop_y_kfs = sorted_keyframes(&clip.keyframes, KeyframeProperty::CropY);
        let crop_w_kfs = sorted_keyframes(&clip.keyframes, KeyframeProperty::CropWidth);
        let crop_h_kfs = sorted_keyframes(&clip.keyframes, KeyframeProperty::CropHeight);
        let crop_animated = crop_x_kfs.len() >= 2
            || crop_y_kfs.len() >= 2
            || crop_w_kfs.len() >= 2
            || crop_h_kfs.len() >= 2;
        if fit_mode == ClipFitMode::Cover && !crop_animated {
            let eff_cw = crop_w_kfs
                .first()
                .map_or(clip.transform.crop_width, |k| k.value)
                .clamp(0.01, 1.0);
            let eff_ch = crop_h_kfs
                .first()
                .map_or(clip.transform.crop_height, |k| k.value)
                .clamp(0.01, 1.0);
            if eff_cw < 0.999_9 || eff_ch < 0.999_9 {
                box_w = (box_w * eff_cw).max(2.0);
                box_h = (box_h * eff_ch).max(2.0);
            }
        }
        let (scaled_width, scaled_height) = if rotated_cover {
            let max_dim = f64::from(out_width.max(out_height).saturating_mul(4));
            let is_exact_right_angle = rot_kfs.len() < 2 && {
                let deg = rot_kfs
                    .first()
                    .map_or(clip.transform.rotation_deg, |k| k.value);
                let rem = deg.rem_euclid(90.0);
                rem.min(90.0 - rem) < 0.05
            };
            let pad_margin = if is_exact_right_angle { 0.0 } else { 2.0 };
            (
                ceil_even_px((box_w + pad_margin).clamp(16.0, max_dim)),
                ceil_even_px((box_h + pad_margin).clamp(16.0, max_dim)),
            )
        } else if fit_mode == ClipFitMode::Contain {
            (
                box_w
                    .round()
                    .clamp(16.0, f64::from(out_width.saturating_mul(4))) as u32,
                box_h
                    .round()
                    .clamp(16.0, f64::from(out_height.saturating_mul(4))) as u32,
            )
        } else {
            (
                round_even_px(box_w.clamp(16.0, f64::from(out_width.saturating_mul(4)))),
                round_even_px(box_h.clamp(16.0, f64::from(out_height.saturating_mul(4)))),
            )
        };
        let model3d = sequence
            .clip_model3d(&clip.id)
            .cloned()
            .or_else(|| is_model3d_path(&clip.source_path).then(Model3dClipSpec::default));
        let image_sequence = sequence.clip_image_sequence(&clip.id).cloned();
        layers.push(VideoLayerPlan {
            track_id: track.id.clone(),
            track_order,
            clip_id: clip.id.clone(),
            clip_name: clip.name.clone(),
            source_path: clip.source_path.clone(),
            is_still_image: is_still_image_path(&clip.source_path) || image_sequence.is_some(),
            start_ms: clip.start_ms,
            duration_ms: clip.duration_ms,
            source_in_ms: clip.source_in_ms,
            speed: clip.effective_speed(),
            transform: clip.transform.clone(),
            adjustment: clip.adjustment.clone(),
            transition_in: clip.transition_in.clone(),
            styled_transition_in: sequence.styled_transition_for_clip(&clip.id).cloned(),
            speed_ramp: sequence.speed_ramp_for_clip(&clip.id).cloned(),
            keyframes: clip.keyframes.clone(),
            effects: active_effects,
            scaled_width,
            scaled_height,
            fit_mode,
            blend_mode: sequence.clip_blend_mode(&clip.id),
            model3d,
            advanced_color: sequence.clip_advanced_color(&clip.id).cloned(),
            keyer: sequence.clip_keyer(&clip.id).cloned(),
            stabilization: sequence
                .clip_motion_tracking(&clip.id)
                .and_then(|mt| mt.stabilization.as_ref())
                .filter(|stab| stab.is_active())
                .cloned(),
            motion_track: sequence
                .clip_motion_tracking(&clip.id)
                .and_then(|mt| mt.motion_track.as_ref())
                .filter(|tr| tr.is_mosaic_blur_active())
                .cloned(),
            resolved_track_pin: sequence.resolve_track_pin_for_clip(&clip.id),
            resolved_hierarchy: sequence.resolve_clip_hierarchy(&clip.id),
            track_matte: sequence
                .clip_track_matte(&clip.id)
                .filter(|m| m.is_active())
                .cloned(),
            start_frame: if export_rate == sequence.rational_fps() {
                clip.start_frame
            } else {
                None
            },
            duration_frames: if export_rate == sequence.rational_fps() {
                clip.duration_frames
            } else {
                None
            },
            source_in_frame: if export_rate == sequence.rational_fps() {
                clip.source_in_frame
            } else {
                None
            },
            source_fps: sequence.clip_source_fps(&clip.id),
            blur_effect_disabled: clip.is_blur_effect_explicitly_disabled(),
            depth_plane: sequence.clip_depth_plane(&clip.id).cloned(),
            image_sequence,
        });
    }

    layers
}

fn collect_track_matte_source_layers(
    sequence: &TimelineSequence,
    referenced_matte_ids: &std::collections::BTreeSet<String>,
    out_width: u32,
    out_height: u32,
    export_fps: u32,
) -> BTreeMap<String, VideoLayerPlan> {
    let mut result = BTreeMap::new();
    if referenced_matte_ids.is_empty() {
        return result;
    }

    let mut video_track_order = 0usize;
    for track in &sequence.tracks {
        if track.kind != TrackKind::Video {
            continue;
        }
        for clip in &track.clips {
            if !referenced_matte_ids.contains(&clip.id) {
                continue;
            }
            let base_zoom = clip
                .evaluate_property(KeyframeProperty::Zoom, 0)
                .unwrap_or(clip.transform.zoom)
                .clamp(0.1, 10.0);
            let rot_kfs = sorted_keyframes(&clip.keyframes, KeyframeProperty::Rotation);
            let active_effects: Vec<EffectSpec> = clip
                .effects
                .iter()
                .filter(|eff| eff.enabled)
                .cloned()
                .collect();
            let fit_mode = resolve_clip_fit_mode(
                clip.fit_mode,
                track.default_fit_mode,
                video_track_order,
                out_width,
                out_height,
                &clip.transform,
                &active_effects,
            );
            let (box_w, box_h, _) = cover_rotation_target_box(
                fit_mode,
                out_width,
                out_height,
                base_zoom,
                &rot_kfs,
                clip.transform.rotation_deg,
            );
            let scaled_width =
                round_even_px(box_w.clamp(16.0, f64::from(out_width.saturating_mul(4))));
            let scaled_height =
                round_even_px(box_h.clamp(16.0, f64::from(out_height.saturating_mul(4))));
            let model3d = sequence
                .clip_model3d(&clip.id)
                .cloned()
                .or_else(|| is_model3d_path(&clip.source_path).then(Model3dClipSpec::default));
            result.insert(
                clip.id.clone(),
                VideoLayerPlan {
                    track_id: track.id.clone(),
                    track_order: video_track_order,
                    clip_id: clip.id.clone(),
                    clip_name: clip.name.clone(),
                    source_path: clip.source_path.clone(),
                    is_still_image: is_still_image_path(&clip.source_path),
                    start_ms: clip.start_ms,
                    duration_ms: clip.duration_ms,
                    source_in_ms: clip.source_in_ms,
                    speed: clip.effective_speed(),
                    transform: clip.transform.clone(),
                    adjustment: clip.adjustment.clone(),
                    transition_in: None,
                    styled_transition_in: None,
                    speed_ramp: sequence.speed_ramp_for_clip(&clip.id).cloned(),
                    keyframes: clip.keyframes.clone(),
                    effects: active_effects,
                    scaled_width,
                    scaled_height,
                    fit_mode,
                    blend_mode: TimelineBlendMode::Normal,
                    model3d,
                    advanced_color: sequence.clip_advanced_color(&clip.id).cloned(),
                    keyer: sequence.clip_keyer(&clip.id).cloned(),
                    stabilization: sequence
                        .clip_motion_tracking(&clip.id)
                        .and_then(|mt| mt.stabilization.as_ref())
                        .filter(|stab| stab.is_active())
                        .cloned(),
                    motion_track: sequence
                        .clip_motion_tracking(&clip.id)
                        .and_then(|mt| mt.motion_track.as_ref())
                        .filter(|tr| tr.is_mosaic_blur_active())
                        .cloned(),
                    resolved_track_pin: sequence.resolve_track_pin_for_clip(&clip.id),
                    resolved_hierarchy: sequence.resolve_clip_hierarchy(&clip.id),
                    image_sequence: sequence.clip_image_sequence(&clip.id).cloned(),
                    track_matte: None,
                    depth_plane: None,
                    start_frame: if export_fps == sequence.fps {
                        clip.start_frame
                    } else {
                        None
                    },
                    duration_frames: if export_fps == sequence.fps {
                        clip.duration_frames
                    } else {
                        None
                    },
                    source_in_frame: if export_fps == sequence.fps {
                        clip.source_in_frame
                    } else {
                        None
                    },
                    source_fps: sequence.clip_source_fps(&clip.id),
                    blur_effect_disabled: clip.is_blur_effect_explicitly_disabled(),
                },
            );
        }
        video_track_order += 1;
    }

    result
}

pub(crate) fn collect_audio_tracks(
    sequence: &TimelineSequence,
    audible_track_ids: &[String],
    active_rules: &[&super::DuckingRule],
    mix_preset: AudioMixPreset,
) -> Vec<AudioTrackPlan> {
    let mut plans = Vec::new();

    for track in &sequence.tracks {
        if !audible_track_ids.contains(&track.id) {
            continue;
        }

        let track_effective_db = track.effective_gain_db();
        let mut clips: Vec<AudioClipPlan> = track
            .clips
            .iter()
            .filter(|clip| !clip.muted)
            .map(|clip| {
                let clip_gain_db = clip.effective_audio_gain_db();
                AudioClipPlan {
                    clip_id: clip.id.clone(),
                    clip_name: clip.name.clone(),
                    source_path: clip.source_path.clone(),
                    start_ms: clip.start_ms,
                    duration_ms: clip.duration_ms,
                    source_in_ms: clip.source_in_ms,
                    speed: clip.effective_speed(),
                    speed_ramp: sequence.speed_ramp_for_clip(&clip.id).cloned(),
                    effective_base_db: track_effective_db + clip_gain_db,
                    clip_gain_db,
                    fade_in_ms: clip.fade_in_ms,
                    fade_out_ms: clip.fade_out_ms,
                    audio_dsp: sequence.clip_audio_dsp(&clip.id),
                    optional_audio_stream: false,
                    start_sample_override: None,
                }
            })
            .collect();
        clips.sort_by_key(|clip| clip.start_ms);

        let ducking_windows = collect_ducking_windows_for_track(sequence, &track.id, active_rules);

        plans.push(AudioTrackPlan {
            track_id: track.id.clone(),
            kind: track.kind,
            volume_db: track.volume_db,
            gain_db: track.gain_db,
            pan: track.pan,
            clips,
            ducking_windows,
            voice_cleanup: sequence.track_voice_cleanup(&track.id).cloned(),
        });
    }

    let any_solo = sequence
        .tracks
        .iter()
        .any(|t| (t.kind.is_audio() || t.kind == TrackKind::Video) && t.solo);

    // Embedded audio from video clips placed on video tracks (treated as dialogue /
    // production sound: included in FullMix & VoiceOnly, excluded in MusicOnly).
    // Clips with an explicit AudioSplitEdit are handled below so they are never doubled.
    if mix_preset != AudioMixPreset::MusicOnly {
        for track in &sequence.tracks {
            if !is_visual_track_renderable(track) || (any_solo && !track.solo) {
                continue;
            }
            let track_effective_db = track.effective_gain_db();
            let mut clips: Vec<AudioClipPlan> = track
                .clips
                .iter()
                .filter(|clip| {
                    !clip.muted
                        && !is_still_image_path(&clip.source_path)
                        && !is_model3d_path(&clip.source_path)
                        && sequence.clip_model3d(&clip.id).is_none()
                        && sequence.clip_image_sequence(&clip.id).is_none()
                        && sequence.audio_split_edit_for_clip(&clip.id).is_none()
                })
                .map(|clip| {
                    let clip_gain_db = clip.effective_audio_gain_db();
                    let seq_rate = sequence.rational_fps();
                    let start_sample_override =
                        clip.effective_frame_range_rational(seq_rate)
                            .map(|(sf, _)| {
                                seq_rate.frame_to_audio_sample(sf, super::AUDIO_SAMPLE_RATE)
                            });
                    AudioClipPlan {
                        clip_id: clip.id.clone(),
                        clip_name: clip.name.clone(),
                        source_path: clip.source_path.clone(),
                        start_ms: clip.start_ms,
                        duration_ms: clip.duration_ms,
                        source_in_ms: clip.source_in_ms,
                        speed: clip.effective_speed(),
                        speed_ramp: sequence.speed_ramp_for_clip(&clip.id).cloned(),
                        effective_base_db: track_effective_db + clip_gain_db,
                        clip_gain_db,
                        fade_in_ms: clip.fade_in_ms,
                        fade_out_ms: clip.fade_out_ms,
                        audio_dsp: sequence.clip_audio_dsp(&clip.id),
                        optional_audio_stream: true,
                        start_sample_override,
                    }
                })
                .collect();
            if clips.is_empty() {
                continue;
            }
            clips.sort_by_key(|clip| clip.start_ms);
            let ducking_windows =
                collect_ducking_windows_for_track(sequence, &track.id, active_rules);
            plans.push(AudioTrackPlan {
                track_id: track.id.clone(),
                kind: track.kind,
                volume_db: track.volume_db,
                gain_db: track.gain_db,
                pan: track.pan,
                clips,
                ducking_windows,
                voice_cleanup: sequence.track_voice_cleanup(&track.id).cloned(),
            });
        }
    }

    // J-cut / L-cut / detached audio split edits linked to video clips
    if mix_preset != AudioMixPreset::MusicOnly && !sequence.audio_split_edits.is_empty() {
        let mut split_clips = Vec::new();
        for edit in &sequence.audio_split_edits {
            if edit.muted {
                continue;
            }
            let Some((track, clip)) = sequence.find_clip(&edit.clip_id) else {
                continue;
            };
            if track.kind != TrackKind::Video {
                continue;
            }
            // Clip mute silences all of that clip's sound, detached split audio included.
            // Solo filters both attached and detached split audio by the linked video track.
            // Detached audio has left the video track, so only an attached split follows
            // the video track's visibility and mute state.
            if clip.muted
                || (any_solo && !track.solo)
                || (!edit.detached && !is_visual_track_renderable(track))
            {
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
            let combined_gain_db = clip.effective_audio_gain_db() + edit.audio_gain_db;
            split_clips.push(AudioClipPlan {
                clip_id: format!("{}_split_audio", clip.id),
                clip_name: clip.name.clone(),
                source_path: source_path.to_string(),
                start_ms: window.start_ms,
                duration_ms: window.duration_ms,
                source_in_ms: window.source_in_ms,
                speed: clip.effective_speed(),
                speed_ramp: sequence.speed_ramp_for_clip(&clip.id).cloned(),
                effective_base_db: combined_gain_db,
                clip_gain_db: combined_gain_db,
                fade_in_ms: if edit.fade_in_ms > 0 {
                    edit.fade_in_ms
                } else {
                    clip.fade_in_ms
                },
                fade_out_ms: if edit.fade_out_ms > 0 {
                    edit.fade_out_ms
                } else {
                    clip.fade_out_ms
                },
                audio_dsp: sequence.clip_audio_dsp(&clip.id),
                optional_audio_stream: false,
                start_sample_override: None,
            });
        }
        if !split_clips.is_empty() {
            split_clips.sort_by_key(|clip| (clip.start_ms, clip.clip_id.clone()));
            plans.push(AudioTrackPlan {
                track_id: "a_split_edits".to_string(),
                kind: TrackKind::AudioAmbient,
                volume_db: 0.0,
                gain_db: 0.0,
                pan: 0.0,
                clips: split_clips,
                ducking_windows: Vec::new(),
                voice_cleanup: None,
            });
        }
    }

    plans
}

fn collect_ducking_windows_for_track(
    sequence: &TimelineSequence,
    target_track_id: &str,
    active_rules: &[&super::DuckingRule],
) -> Vec<DuckingWindow> {
    let mut ducking_windows = Vec::new();
    for rule in active_rules {
        if rule.target_track_id != target_track_id {
            continue;
        }
        for (start_ms, end_ms) in sequence.ducking_trigger_intervals(&rule.trigger_track_id) {
            ducking_windows.push(DuckingWindow {
                rule_id: rule.id.clone(),
                trigger_track_id: rule.trigger_track_id.clone(),
                start_ms,
                end_ms,
                attenuation_db: rule.attenuation_db,
                attack_ms: rule.attack_ms,
                release_ms: rule.release_ms,
            });
        }
    }
    ducking_windows.sort_by_key(|window| window.start_ms);
    ducking_windows
}

/// Shared FFmpeg CFR retiming filter chain for video clips (used by both the main
/// export filter graph and the smooth-zoom rawvideo decoder).
///
/// Uses `fps={fps}:start_time=0:round=up:eof_action=pass` so both CFR and smartphone
/// VFR streams (`29.964 fps` / `30000/1001`) pick the exact same source frame (last
/// decoded frame with `PTS <= t`) as `RealTimelineFrameRenderer` preview stills.
pub(crate) fn build_video_cfr_retime_filter_frames_rational(
    rate: RationalFps,
    speed: f64,
    frame_count: u64,
) -> String {
    let end_frame = frame_count.max(1);
    let fps_str = rate.ffmpeg_rate_string();
    if (speed - 1.0).abs() > 1e-3 {
        format!(
            "settb=1/1000000,setpts=PTS/{speed:.4},fps={fps_str}:start_time=0:round=up:eof_action=pass,setpts=(PTS-STARTPTS),trim=start_frame=0:end_frame={end_frame}"
        )
    } else {
        format!(
            "fps={fps_str}:start_time=0:round=up:eof_action=pass,setpts=(PTS-STARTPTS),trim=start_frame=0:end_frame={end_frame}"
        )
    }
}

pub(crate) fn build_video_cfr_retime_filter_rational(
    rate: RationalFps,
    speed: f64,
    duration_ms: u32,
) -> String {
    let dur_sec = f64::from(duration_ms) / 1_000.0;
    let fps_str = rate.ffmpeg_rate_string();
    if (speed - 1.0).abs() > 1e-3 {
        format!(
            "settb=1/1000000,setpts=PTS/{speed:.4},fps={fps_str}:start_time=0:round=up:eof_action=pass,setpts=(PTS-STARTPTS),trim=duration={dur_sec:.3}"
        )
    } else {
        format!(
            "fps={fps_str}:start_time=0:round=up:eof_action=pass,setpts=(PTS-STARTPTS),trim=duration={dur_sec:.3}"
        )
    }
}

pub(crate) fn build_video_cfr_retime_filter(fps: u32, speed: f64, duration_ms: u32) -> String {
    build_video_cfr_retime_filter_rational(RationalFps::from_integer(fps), speed, duration_ms)
}

/// 最下層トラック（`track_order == 0`）と上位トラック（`track_order >= 1`）の両方に有効な奥行き面があり、
/// かつ有効な背面パーティクルが存在するときに、背面パーティクルを多層カメラステージ内（`track_order == 0` 面直後）
/// へ統合合成すべきかを返す単一ドメイン判定。
pub fn should_composite_behind_particles_in_depth_stage(
    depth_camera_active: bool,
    has_behind_particles: bool,
    depth_plane_track_orders: impl IntoIterator<Item = usize>,
) -> bool {
    if !depth_camera_active || !has_behind_particles {
        return false;
    }
    let mut has_track_zero = false;
    let mut has_upper_track = false;
    for order in depth_plane_track_orders {
        if order == 0 {
            has_track_zero = true;
        } else {
            has_upper_track = true;
        }
        if has_track_zero && has_upper_track {
            return true;
        }
    }
    false
}

/// Length of the looped still picture that carries one cue's subtitle into
/// the export, so its timestamps line up with the cue.
pub fn subtitle_overlay_duration_sec(cue: &SubtitleCue) -> f64 {
    f64::from(cue.end_ms.saturating_sub(cue.start_ms)).max(1.0) / 1_000.0
}

fn collect_subtitle_cues(sequence: &TimelineSequence) -> Vec<SubtitleCue> {
    let mut cues: Vec<SubtitleCue> = sequence
        .tracks
        .iter()
        .filter(|track| is_subtitle_track_renderable(track))
        .flat_map(|track| track.subtitle_cues.iter())
        .map(|cue| {
            let mut resolved = cue.clone();
            if resolved.karaoke.is_none() {
                resolved.karaoke = sequence.default_karaoke_subtitle.clone();
            }
            resolved
        })
        .collect();
    cues.sort_by_key(|cue| (cue.start_ms, cue.end_ms));
    cues
}

fn resolve_export_window(
    effective_full_ms: u32,
    range_start_ms: Option<u32>,
    range_end_ms: Option<u32>,
) -> Result<Option<(u32, u32)>, TimelineError> {
    if range_start_ms.is_none() && range_end_ms.is_none() {
        return Ok(None);
    }
    let start = range_start_ms.unwrap_or(0);
    let end = range_end_ms
        .unwrap_or(effective_full_ms)
        .min(effective_full_ms);
    if start >= effective_full_ms || end <= start {
        return Err(TimelineError::InvalidSpec(format!(
            "Invalid video export I/O range {start}..{end}ms for timeline duration {effective_full_ms}ms"
        )));
    }
    if start == 0 && end >= effective_full_ms {
        return Ok(None);
    }
    Ok(Some((start, end)))
}

struct BuiltFilterGraph {
    inputs: Vec<FfmpegInputSpec>,
    video_input_count: usize,
    filter_complex: String,
    base_video_filters: Vec<String>,
    final_video_label: String,
    audio_filters: Vec<String>,
    has_audio_output: bool,
}

/// Computes the exact half-open output frame index range `[start_frame, end_frame)`
/// on the `fps` grid covered by `enable='gte(t, start_sec)*lt(t, visible_end_sec)'`.
///
/// Subtracting `1e-4` frames before `ceil` guarantees exact grid hits (e.g. `100ms @ 30fps = 3.0`)
/// never overshoot by `+1` frame under IEEE-754 rounding, while fractional beat-cut timestamps
/// (e.g. `513ms @ 30fps = 15.39`) align frame 0 directly onto the first enabled output frame (`16`).
fn clip_output_frame_span(start_ms: u32, visible_end_ms: u32, rate: RationalFps) -> (u64, u64) {
    let fps_f = rate.as_f64();
    let start_frame = ((f64::from(start_ms) * fps_f) / 1_000.0 - 1e-4)
        .ceil()
        .max(0.0) as u64;
    let end_frame = ((f64::from(visible_end_ms) * fps_f) / 1_000.0 - 1e-4)
        .ceil()
        .max((start_frame + 1) as f64) as u64;
    (start_frame, end_frame)
}

fn append_rgba_fifo_overlay_filter(
    graph: &mut Vec<String>,
    current_label: &mut String,
    input_idx: usize,
    min_start_frame: u64,
    max_end_frame: u64,
    rate: RationalFps,
    tag: &str,
) {
    let fps_f = rate.as_f64();
    let start_sec = (min_start_frame as f64) / fps_f;
    let end_sec = (max_end_frame as f64) / fps_f;
    let half_frame = 0.5 / fps_f;
    let enable_start = (start_sec - half_frame).max(0.0);
    let enable_end = (end_sec - half_frame).max(enable_start);
    let ov_label = format!("{tag}_ov");
    let next_label = format!("v_{tag}");
    graph.push(format!(
        "[{input_idx}:v]format=rgba,setpts=PTS+{start_sec:.6}/TB[{ov_label}]"
    ));
    graph.push(format!(
        "[{current_label}][{ov_label}]overlay=x=0:y=0:enable='gte(t,{enable_start:.6})*lt(t,{enable_end:.6})':eof_action=pass:shortest=0[{next_label}]"
    ));
    *current_label = next_label;
}

#[allow(clippy::too_many_arguments)]
fn build_filter_graph(
    width: u32,
    height: u32,
    rate: RationalFps,
    background_hex: Option<&str>,
    total_duration_ms: u32,
    export_range_ms: Option<(u32, u32)>,
    all_video_track_ids: &[String],
    video_track_ids: &[String],
    video_layers: &[VideoLayerPlan],
    adjustment_clips: &[AdjustmentClip],
    audio_tracks: &[AudioTrackPlan],
    master_voice_cleanup: Option<&VoiceCleanupSpec>,
    smooth_zoom_layers: &[usize],
    behind_particle_stream: Option<(usize, u64, u64)>,
    depth_camera_active: bool,
    depth_camera_input_idx: Option<usize>,
) -> BuiltFilterGraph {
    let fps = rate.nominal_int_fps();
    let fps_str = rate.ffmpeg_rate_string();
    let max_layer_end_frame = video_layers
        .iter()
        .filter_map(|layer| layer.effective_frame_range_rational(rate).map(|(_, ef)| ef))
        .max()
        .unwrap_or(0);
    let min_sec_for_frames = if max_layer_end_frame > 0 {
        rate.frame_to_seconds_f64(max_layer_end_frame) + 0.5 * rate.frame_duration_sec()
    } else {
        0.0
    };
    let total_sec = (f64::from(total_duration_ms.max(1_000)) / 1_000.0).max(min_sec_for_frames);
    let bg_color = normalize_canvas_background_ffmpeg_color(background_hex);
    let mut inputs = Vec::new();
    let mut video_filters = Vec::new();

    video_filters.push(format!(
        "color=c={bg_color}:s={width}x{height}:r={fps_str}:d={total_sec:.3},format=rgba[v_base]"
    ));

    let mut current_video_label = "v_base".to_string();

    let transition_inputs: Vec<TrackClipTransitionInput<'_>> = video_layers
        .iter()
        .map(|layer| TrackClipTransitionInput {
            track_id: layer.track_id.as_str(),
            clip_id: layer.clip_id.as_str(),
            start_ms: layer.start_ms,
            duration_ms: layer.duration_ms,
            transition_in: layer.transition_in.as_ref(),
            styled_transition_in: layer.styled_transition_in.as_ref(),
        })
        .collect();
    let same_track_pairs = plan_same_track_transitions(&transition_inputs);

    // Partition adjustment clips by their resolved target-track placement so scoped
    // adjustments apply right after their targeted footage tracks and before upper title tracks.
    let effective_video_track_ids: Vec<String> = if !video_track_ids.is_empty() {
        video_track_ids.to_vec()
    } else {
        let mut ids = Vec::new();
        for layer in video_layers {
            if !ids.contains(&layer.track_id) {
                ids.push(layer.track_id.clone());
            }
        }
        ids
    };
    let track_count = effective_video_track_ids.len().max(
        video_layers
            .iter()
            .map(|l| l.track_order + 1)
            .max()
            .unwrap_or(0),
    );
    let mut after_track_adjs: Vec<Vec<(usize, &AdjustmentClip)>> = vec![Vec::new(); track_count];
    let mut isolated_adjs: Vec<(Vec<usize>, usize, &AdjustmentClip)> = Vec::new();
    let mut global_adjs: Vec<(usize, &AdjustmentClip)> = Vec::new();

    for (adj_idx, adj) in adjustment_clips.iter().enumerate() {
        match adj.resolve_placement(all_video_track_ids, &effective_video_track_ids) {
            AdjustmentPlacement::AfterAllVideoTracks => global_adjs.push((adj_idx, adj)),
            AdjustmentPlacement::AfterTrackOrder(order) => {
                if let Some(slot) = after_track_adjs.get_mut(order) {
                    slot.push((adj_idx, adj));
                }
            }
            AdjustmentPlacement::IsolatedTrackOrders(orders) => {
                isolated_adjs.push((orders, adj_idx, adj));
            }
            AdjustmentPlacement::NoTargetTracks => {}
        }
    }

    let depth_stage_track_order: Option<usize> = if depth_camera_active {
        video_layers
            .iter()
            .filter(|layer| layer.has_active_depth_plane())
            .map(|layer| layer.track_order)
            .max()
    } else {
        None
    };

    let mut layer_cursor = 0usize;
    if track_count <= 1 {
        if let Some((behind_idx, sf, ef)) = behind_particle_stream {
            append_rgba_fifo_overlay_filter(
                &mut video_filters,
                &mut current_video_label,
                behind_idx,
                sf,
                ef,
                rate,
                "particles_behind",
            );
        }
    }
    for track_order in 0..track_count {
        let isolated_for_track: Vec<(usize, &AdjustmentClip)> = isolated_adjs
            .iter()
            .filter(|(orders, _, _)| orders.contains(&track_order))
            .map(|(_, adj_idx, adj)| (*adj_idx, *adj))
            .collect();

        let (mut target_canvas_label, saved_main_label) = if isolated_for_track.is_empty() {
            (current_video_label.clone(), None)
        } else {
            let iso_base = format!("v_iso_base_{track_order}");
            video_filters.push(format!(
                "color=c=black@0:s={width}x{height}:r={fps_str}:d={total_sec:.3},format=rgba[{iso_base}]"
            ));
            (iso_base, Some(current_video_label.clone()))
        };

        while layer_cursor < video_layers.len()
            && video_layers[layer_cursor].track_order == track_order
        {
            let idx = layer_cursor;
            let layer = &video_layers[idx];
            layer_cursor += 1;

            if depth_camera_active && layer.has_active_depth_plane() {
                continue;
            }

            let input_idx = inputs.len();
            let outgoing_pair = same_track_pairs.iter().find(|pair| {
                pair.track_id == layer.track_id && pair.outgoing_clip_id == layer.clip_id
            });
            let outgoing_hold_ms = outgoing_pair.map_or(0, |pair| pair.outgoing_hold_ms);
            let visible_end_ms =
                visual_clip_visible_end_ms(layer.start_ms, layer.duration_ms, outgoing_pair);
            let exact_frame_range = layer.effective_frame_range_rational(rate);
            let (
                start_sec,
                start_frame,
                needed_clip_frames,
                effective_clip_dur_ms,
                dur_sec,
                overlay_enable_expr,
            ) = if let Some((sf, base_ef)) = exact_frame_range {
                let visible_ef = if outgoing_hold_ms > 0 {
                    base_ef.max(clip_output_frame_span(layer.start_ms, visible_end_ms, rate).1)
                } else {
                    base_ef
                };
                let needed_frames = base_ef.saturating_sub(sf).max(1);
                let exact_start_sec = rate.frame_to_seconds_f64(sf);
                let exact_dur_sec = rate.frame_to_seconds_f64(needed_frames);
                let eff_dur_ms = layer
                    .duration_ms
                    .max((exact_dur_sec * 1_000.0).ceil() as u32);
                (
                    exact_start_sec,
                    sf,
                    needed_frames,
                    eff_dur_ms,
                    exact_dur_sec,
                    format!("gte(n,{sf})*lt(n,{visible_ef})"),
                )
            } else {
                let s_sec = f64::from(layer.start_ms) / 1_000.0;
                let v_end_sec = f64::from(visible_end_ms) / 1_000.0;
                let (sf, _) = clip_output_frame_span(layer.start_ms, visible_end_ms, rate);
                let base_ef = clip_output_frame_span(
                    layer.start_ms,
                    layer.start_ms.saturating_add(layer.duration_ms),
                    rate,
                )
                .1;
                let needed_frames = base_ef.saturating_sub(sf).max(1);
                let eff_dur_ms = layer
                    .duration_ms
                    .max((rate.frame_to_seconds_f64(needed_frames) * 1_000.0).ceil() as u32);
                let d_sec = f64::from(eff_dur_ms) / 1_000.0;
                (
                    s_sec,
                    sf,
                    needed_frames,
                    eff_dur_ms,
                    d_sec,
                    format!("gte(t,{s_sec:.3})*lt(t,{v_end_sec:.3})"),
                )
            };

            let source_duration_ms = if layer.is_still_image {
                effective_clip_dur_ms.saturating_add(100)
            } else if layer.speed_ramp.is_some() {
                required_source_duration_ms(
                    effective_clip_dur_ms,
                    layer.speed,
                    layer.speed_ramp.as_ref(),
                )
                .saturating_add(SPEED_RAMP_INPUT_READ_MARGIN_MS)
            } else {
                required_source_duration_ms(effective_clip_dur_ms, layer.speed, None)
                    .saturating_add(100)
            };
            inputs.push(FfmpegInputSpec {
                source_path: layer.source_path.clone(),
                is_still_image: layer.is_still_image,
                source_in_ms: layer.source_in_ms,
                duration_ms: source_duration_ms,
            });

            let incoming_pair = same_track_pairs
                .iter()
                .find(|pair| pair.incoming_clip_id == layer.clip_id);
            let needs_full_canvas_dissolve_backdrop = incoming_pair.is_some_and(|pair| {
                layer.track_order == 0
                    && pair.kind.uses_full_canvas_dissolve_backdrop()
                    && !is_guaranteed_full_canvas_opaque(layer, width, height)
            });
            let is_smooth_zoom_stream = smooth_zoom_layers.contains(&idx);

            // Crop bounds: static, dynamic-position native crop, or dynamic-size/edge alpha crop mask
            let crop_x_kfs = sorted_keyframes(&layer.keyframes, KeyframeProperty::CropX);
            let crop_y_kfs = sorted_keyframes(&layer.keyframes, KeyframeProperty::CropY);
            let crop_w_kfs = sorted_keyframes(&layer.keyframes, KeyframeProperty::CropWidth);
            let crop_h_kfs = sorted_keyframes(&layer.keyframes, KeyframeProperty::CropHeight);

            let crop_x = crop_x_kfs
                .first()
                .map_or(layer.transform.crop_x, |k| k.value);
            let crop_y = crop_y_kfs
                .first()
                .map_or(layer.transform.crop_y, |k| k.value);
            let crop_w = crop_w_kfs
                .first()
                .map_or(layer.transform.crop_width, |k| k.value);
            let crop_h = crop_h_kfs
                .first()
                .map_or(layer.transform.crop_height, |k| k.value);

            let crop_size_animated = crop_w_kfs.len() >= 2 || crop_h_kfs.len() >= 2;
            let crop_pos_animated = crop_x_kfs.len() >= 2 || crop_y_kfs.len() >= 2;
            let needs_alpha_crop_mask = !is_smooth_zoom_stream
                && (crop_size_animated
                    || (crop_x_kfs.len() >= 2 && crop_w >= 0.999_9)
                    || (crop_y_kfs.len() >= 2 && crop_h >= 0.999_9));
            let is_static_cover_slot_crop = layer.fit_mode == ClipFitMode::Cover
                && !needs_alpha_crop_mask
                && !crop_pos_animated
                && (crop_x > 1e-4 || crop_y > 1e-4 || crop_w < 0.999_9 || crop_h < 0.999_9);
            let cover_focal_x = if crop_w < 0.999_9 {
                (crop_x / (1.0 - crop_w)).clamp(0.0, 1.0)
            } else {
                0.5
            };
            let cover_focal_y = if crop_h < 0.999_9 {
                (crop_y / (1.0 - crop_h)).clamp(0.0, 1.0)
            } else {
                0.5
            };

            let mut chain = if is_smooth_zoom_stream {
                // サブピクセル Lanczos3 供給器が既に fps・クロップ・ズーム・パン・回転をフルキャンバス RGBA へ焼き込み済み
                format!("[{input_idx}:v]null")
            } else {
                let mut prefix = if !layer.is_still_image {
                    if let Some(ref ramp) = layer.speed_ramp {
                        build_video_speed_ramp_prefix(
                            input_idx,
                            fps,
                            layer.duration_ms,
                            layer.speed,
                            ramp,
                        )
                    } else if exact_frame_range.is_some() {
                        format!(
                            "[{input_idx}:v]{}",
                            build_video_cfr_retime_filter_frames_rational(
                                rate,
                                layer.speed,
                                needed_clip_frames
                            )
                        )
                    } else {
                        format!(
                            "[{input_idx}:v]{}",
                            build_video_cfr_retime_filter_rational(
                                rate,
                                layer.speed,
                                effective_clip_dur_ms
                            )
                        )
                    }
                } else if exact_frame_range.is_some() {
                    format!(
                        "[{input_idx}:v]fps={fps_str},setpts=(PTS-STARTPTS),trim=start_frame=0:end_frame={needed_clip_frames}"
                    )
                } else {
                    format!(
                        "[{input_idx}:v]fps={fps_str},setpts=(PTS-STARTPTS),trim=duration={dur_sec:.3}"
                    )
                };

                if !needs_alpha_crop_mask && !is_static_cover_slot_crop {
                    if crop_pos_animated {
                        let x_expr = if crop_x_kfs.len() >= 2 {
                            let expr = build_keyframe_expr(&crop_x_kfs, "t", fps);
                            format!("min(iw-ow,max(0,trunc(iw*({expr}))))")
                        } else {
                            format!("min(iw-ow,max(0,trunc(iw*{crop_x:.6})))")
                        };
                        let y_expr = if crop_y_kfs.len() >= 2 {
                            let expr = build_keyframe_expr(&crop_y_kfs, "t", fps);
                            format!("min(ih-oh,max(0,trunc(ih*({expr}))))")
                        } else {
                            format!("min(ih-oh,max(0,trunc(ih*{crop_y:.6})))")
                        };
                        prefix.push_str(&format!(
                            ",crop=w=max(2\\,trunc(iw*{crop_w:.6}/2)*2):h=max(2\\,trunc(ih*{crop_h:.6}/2)*2):x='{x_expr}':y='{y_expr}'"
                        ));
                    } else if crop_x > 1e-4 || crop_y > 1e-4 || crop_w < 0.999_9 || crop_h < 0.999_9
                    {
                        prefix.push_str(&format!(
                            ",crop=w=max(2\\,trunc(iw*{crop_w:.6}/2)*2):h=max(2\\,trunc(ih*{crop_h:.6}/2)*2):x=trunc(iw*{crop_x:.6}):y=trunc(ih*{crop_y:.6})"
                        ));
                    }
                }

                // Animated zoom via zoompan (keeps output frame size constant for downstream filters)
                let zoom_kfs = sorted_keyframes(&layer.keyframes, KeyframeProperty::Zoom);
                if zoom_kfs.len() >= 2 {
                    let min_zoom = zoom_kfs
                        .iter()
                        .map(|k| k.value)
                        .fold(f64::INFINITY, f64::min)
                        .max(0.1);
                    let rot_kfs = sorted_keyframes(&layer.keyframes, KeyframeProperty::Rotation);
                    let (mut zp_box_w, mut zp_box_h, rotated_cover) = cover_rotation_target_box(
                        layer.fit_mode,
                        width,
                        height,
                        min_zoom,
                        &rot_kfs,
                        layer.transform.rotation_deg,
                    );
                    if is_static_cover_slot_crop {
                        zp_box_w = (zp_box_w * crop_w.clamp(0.01, 1.0)).max(2.0);
                        zp_box_h = (zp_box_h * crop_h.clamp(0.01, 1.0)).max(2.0);
                    }
                    let (zp_w, zp_h) = if rotated_cover {
                        let max_dim = f64::from(width.max(height).saturating_mul(4));
                        (
                            ceil_even_px((zp_box_w + 2.0).clamp(16.0, max_dim)),
                            ceil_even_px((zp_box_h + 2.0).clamp(16.0, max_dim)),
                        )
                    } else {
                        (
                            round_even_px(zp_box_w.clamp(16.0, f64::from(width.saturating_mul(2)))),
                            round_even_px(
                                zp_box_h.clamp(16.0, f64::from(height.saturating_mul(2))),
                            ),
                        )
                    };
                    let scaled_kfs: Vec<KeyframeSpec> = zoom_kfs
                        .iter()
                        .map(|kf| KeyframeSpec {
                            id: kf.id.clone(),
                            property: kf.property,
                            time_ms: kf.time_ms,
                            value: (kf.value / min_zoom).clamp(1.0, 10.0),
                            easing: kf.easing,
                        })
                        .collect();
                    let zoom_expr = build_keyframe_expr(&scaled_kfs, &format!("(on/{fps})"), fps);
                    let pre_scale = match layer.fit_mode {
                        ClipFitMode::Cover if is_static_cover_slot_crop => format!(
                            "scale={zp_w}:{zp_h}:force_original_aspect_ratio=increase,crop=min(iw\\,{zp_w}):min(ih\\,{zp_h}):trunc((iw-ow)*{cover_focal_x:.6}):trunc((ih-oh)*{cover_focal_y:.6})"
                        ),
                        ClipFitMode::Cover => format!(
                            "scale={zp_w}:{zp_h}:force_original_aspect_ratio=increase,crop=min(iw\\,{zp_w}):min(ih\\,{zp_h})"
                        ),
                        ClipFitMode::Contain => {
                            format!("scale={zp_w}:{zp_h}:force_original_aspect_ratio=decrease")
                        }
                    };
                    prefix.push_str(&format!(
                        ",{pre_scale},zoompan=z='{zoom_expr}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s={zp_w}x{zp_h}:fps={fps}"
                    ));
                } else {
                    match layer.fit_mode {
                        ClipFitMode::Cover if is_static_cover_slot_crop => {
                            prefix.push_str(&format!(
                                ",scale={w}:{h}:force_original_aspect_ratio=increase,crop=min(iw\\,{w}):min(ih\\,{h}):trunc((iw-ow)*{cover_focal_x:.6}):trunc((ih-oh)*{cover_focal_y:.6})",
                                w = layer.scaled_width,
                                h = layer.scaled_height
                            ));
                        }
                        ClipFitMode::Cover => {
                            prefix.push_str(&format!(
                                ",scale={w}:{h}:force_original_aspect_ratio=increase,crop=min(iw\\,{w}):min(ih\\,{h})",
                                w = layer.scaled_width,
                                h = layer.scaled_height
                            ));
                        }
                        ClipFitMode::Contain => {
                            if !layer.scaled_width.is_multiple_of(2)
                                || !layer.scaled_height.is_multiple_of(2)
                            {
                                prefix.push_str(&format!(
                                    ",format=rgba,scale={w}:{h}:force_original_aspect_ratio=decrease",
                                    w = layer.scaled_width,
                                    h = layer.scaled_height
                                ));
                            } else {
                                prefix.push_str(&format!(
                                    ",scale={w}:{h}:force_original_aspect_ratio=decrease",
                                    w = layer.scaled_width,
                                    h = layer.scaled_height
                                ));
                            }
                        }
                    }
                }
                prefix
            };

            // Skip FFmpeg `eq=` / `colorbalance=` when the Rust rawvideo RGBA FIFO stream
            // already baked primary + advanced color grading (`apply_clip_color_pipeline_rgba`)
            // so primary color adjustments are never double-applied and keyed alpha is preserved.
            let skip_ffmpeg_primary_color = is_smooth_zoom_stream
                && (layer.has_primary_color_adjustment()
                    || layer.has_advanced_color_grade()
                    || layer.has_active_keyer()
                    || layer.has_active_mosaic_blur()
                    || layer.has_keyframed_blur());
            if !skip_ffmpeg_primary_color {
                if let Some(eq_filter) = build_eq_filter(&layer.adjustment) {
                    chain.push(',');
                    chain.push_str(&eq_filter);
                }
                if let Some(cb_filter) = build_colorbalance_filter(&layer.adjustment) {
                    chain.push(',');
                    chain.push_str(&cb_filter);
                }
            }

            chain.push_str(",format=rgba");

            // Dynamic crop mask when crop_width / crop_height (or full-width crop_x/y) are keyframed
            if needs_alpha_crop_mask {
                let cx_expr = if crop_x_kfs.len() >= 2 {
                    format!(
                        "min(0.99,max(0,{}))",
                        build_keyframe_expr(&crop_x_kfs, "T", fps)
                    )
                } else {
                    format!("{:.6}", crop_x.clamp(0.0, 0.99))
                };
                let cy_expr = if crop_y_kfs.len() >= 2 {
                    format!(
                        "min(0.99,max(0,{}))",
                        build_keyframe_expr(&crop_y_kfs, "T", fps)
                    )
                } else {
                    format!("{:.6}", crop_y.clamp(0.0, 0.99))
                };
                let cw_expr = if crop_w_kfs.len() >= 2 {
                    format!(
                        "min(1,max(0.01,{}))",
                        build_keyframe_expr(&crop_w_kfs, "T", fps)
                    )
                } else {
                    format!("{:.6}", crop_w.clamp(0.01, 1.0))
                };
                let ch_expr = if crop_h_kfs.len() >= 2 {
                    format!(
                        "min(1,max(0.01,{}))",
                        build_keyframe_expr(&crop_h_kfs, "T", fps)
                    )
                } else {
                    format!("{:.6}", crop_h.clamp(0.01, 1.0))
                };
                let rgb_lbl = format!("vc_{idx}_crgb");
                let alpha_lbl = format!("vc_{idx}_ca");
                let masked_lbl = format!("vc_{idx}_cam");
                let merged_lbl = format!("vc_{idx}_cm");
                chain.push_str(&format!(",split[{rgb_lbl}][{alpha_lbl}]"));
                video_filters.push(chain);
                video_filters.push(format!(
                    "[{alpha_lbl}]alphaextract,geq=lum='if(gte(X,W*({cx_expr}))*lte(X,W*(({cx_expr})+({cw_expr})))*gte(Y,H*({cy_expr}))*lte(Y,H*(({cy_expr})+({ch_expr}))),lum(X,Y),0)'[{masked_lbl}]"
                ));
                video_filters.push(format!("[{rgb_lbl}][{masked_lbl}]alphamerge[{merged_lbl}]"));
                chain = format!("[{merged_lbl}]null");
            }

            // Effect stack (in user-defined order) applied BEFORE rotation so frame effects
            // (`Border`, `DropShadow`, etc.) rotate rigidly with the clip, matching `frame_renderer`.
            let mut current_clip_stream = format!("vc_pre_{idx}");
            let mut glow_counter = 0usize;
            let mut vig_counter = 0usize;
            for effect in &layer.effects {
                match effect.kind {
                    EffectKind::GaussianBlur
                        if effect.intensity > 0.01
                            && !(is_smooth_zoom_stream && layer.has_keyframed_blur()) =>
                    {
                        chain.push_str(&format!(",gblur=sigma={:.2}", effect.intensity));
                    }
                    EffectKind::Border if effect.intensity >= 1.0 && !is_smooth_zoom_stream => {
                        let px = effect.intensity.round() as u32;
                        let hex = normalize_hex_arg(effect.color_hex.as_deref(), "#ffffff");
                        chain.push_str(&format!(
                            ",pad=w=iw+{double}:h=ih+{double}:x={px}:y={px}:color={hex}",
                            double = px * 2
                        ));
                    }
                    EffectKind::DropShadow if effect.intensity > 0.01 && !is_smooth_zoom_stream => {
                        let offset = effect
                            .secondary
                            .unwrap_or(8.0)
                            .abs()
                            .clamp(2.0, 48.0)
                            .round() as u32;
                        let hex = normalize_hex_arg(effect.color_hex.as_deref(), "#000000");
                        chain.push_str(&format!(
                            ",pad=w=iw+{offset}:h=ih+{offset}:x=0:y=0:color={hex}@{:.2}",
                            effect.intensity.clamp(0.05, 1.0)
                        ));
                    }
                    EffectKind::Vignette if effect.intensity > 0.01 => {
                        // Force RGB24 cos^4 vignette with shared angle formula while preserving
                        // original alpha so Preview and Export match within <= 2/255.
                        let angle = vignette_angle_for_intensity(effect.intensity);
                        let rgb_lbl = format!("vc_{idx}_vrgb_{vig_counter}");
                        let alpha_lbl = format!("vc_{idx}_va_{vig_counter}");
                        let vig_lbl = format!("vc_{idx}_vf_{vig_counter}");
                        let alpha_ext_lbl = format!("vc_{idx}_vae_{vig_counter}");
                        let merged_lbl = format!("vc_{idx}_vm_{vig_counter}");
                        vig_counter += 1;
                        chain.push_str(&format!(",format=rgba,split[{rgb_lbl}][{alpha_lbl}]"));
                        video_filters.push(chain);
                        video_filters.push(format!(
                            "[{rgb_lbl}]format=rgb24,vignette=angle={angle:.4}:dither=0,format=rgba[{vig_lbl}]"
                        ));
                        video_filters.push(format!("[{alpha_lbl}]alphaextract[{alpha_ext_lbl}]"));
                        video_filters.push(format!(
                            "[{vig_lbl}][{alpha_ext_lbl}]alphamerge[{merged_lbl}]"
                        ));
                        current_clip_stream = merged_lbl.clone();
                        chain = format!("[{merged_lbl}]null");
                    }
                    EffectKind::ChromaKey
                        if !(is_smooth_zoom_stream && layer.has_active_keyer()) =>
                    {
                        let hex = normalize_hex_arg(effect.color_hex.as_deref(), "#00ff00");
                        let blend = effect.secondary.unwrap_or(0.08).clamp(0.0, 1.0);
                        chain.push_str(&format!(
                            ",colorkey=color={hex}:similarity={:.3}:blend={blend:.3}",
                            effect.intensity.clamp(0.01, 1.0)
                        ));
                    }
                    EffectKind::Glow if effect.intensity > 0.01 => {
                        let radius = effect.secondary.unwrap_or(6.0).clamp(1.0, 30.0);
                        let split_a = format!("vc_{idx}_gla_{glow_counter}");
                        let split_b = format!("vc_{idx}_glb_{glow_counter}");
                        let blur_b = format!("vc_{idx}_glblur_{glow_counter}");
                        let merged = format!("vc_{idx}_glm_{glow_counter}");
                        glow_counter += 1;
                        chain.push_str(&format!(",split[{split_a}][{split_b}]"));
                        video_filters.push(chain);
                        video_filters.push(format!("[{split_b}]gblur=sigma={radius:.2}[{blur_b}]"));
                        video_filters.push(format!(
                            "[{split_a}][{blur_b}]blend=all_mode=screen:all_opacity={:.3}[{merged}]",
                            effect.intensity.clamp(0.05, 1.0)
                        ));
                        current_clip_stream = merged.clone();
                        chain = format!("[{merged}]null");
                    }
                    EffectKind::Speed
                    | EffectKind::GaussianBlur
                    | EffectKind::Border
                    | EffectKind::DropShadow
                    | EffectKind::Vignette
                    | EffectKind::ChromaKey
                    | EffectKind::Glow => {}
                }
            }
            let _ = current_clip_stream;

            // Rotation (animated or static; smooth_zoom streams already include rotation).
            // Track the post-rotation bounding box so downstream styled transitions (`WhipZoomIn` /
            // `WhipZoomOut`) preserve full-bleed orientation on rotated clips (e.g. 90° portrait Cover).
            let rot_kfs = sorted_keyframes(&layer.keyframes, KeyframeProperty::Rotation);
            let (post_rot_w, post_rot_h) = if is_smooth_zoom_stream {
                (width, height)
            } else if rot_kfs.len() >= 2 {
                let rad_kfs: Vec<KeyframeSpec> = rot_kfs
                    .iter()
                    .map(|kf| KeyframeSpec {
                        id: kf.id.clone(),
                        property: kf.property,
                        time_ms: kf.time_ms,
                        value: kf.value.to_radians(),
                        easing: kf.easing,
                    })
                    .collect();
                let rot_expr = build_keyframe_expr(&rad_kfs, "t", fps);
                chain.push_str(&format!(
                    ",format=rgba,pad=w=iw+2:h=ih+2:x=1:y=1:color=black@0,rotate='{rot_expr}':ow='ceil(hypot(iw,ih)/2)*2':oh='ceil(hypot(iw,ih)/2)*2':c=none"
                ));
                let diag = ceil_even_px(
                    f64::from(layer.scaled_width + 2).hypot(f64::from(layer.scaled_height + 2)),
                );
                (diag, diag)
            } else {
                let deg = rot_kfs
                    .first()
                    .map_or(layer.transform.rotation_deg, |k| k.value);
                if deg.abs() > 0.05 {
                    let rad = deg.to_radians();
                    chain.push_str(&format!(
                        ",format=rgba,pad=w=iw+2:h=ih+2:x=1:y=1:color=black@0,rotate={rad:.5}:ow='ceil(rotw({rad:.5})/2)*2':oh='ceil(roth({rad:.5})/2)*2':c=none"
                    ));
                    let cos_a = rad.cos().abs();
                    let sin_a = rad.sin().abs();
                    let w_f = f64::from(layer.scaled_width);
                    let h_f = f64::from(layer.scaled_height);
                    (
                        round_even_px(w_f * cos_a + h_f * sin_a),
                        round_even_px(w_f * sin_a + h_f * cos_a),
                    )
                } else {
                    (layer.scaled_width, layer.scaled_height)
                }
            };

            let opacity_kfs = sorted_keyframes(&layer.keyframes, KeyframeProperty::Opacity);
            if opacity_kfs.len() >= 2 {
                let op_expr = build_keyframe_expr(&opacity_kfs, "T", fps);
                let rgb_lbl = format!("vc_{idx}_orgb");
                let alpha_lbl = format!("vc_{idx}_oa");
                let mod_lbl = format!("vc_{idx}_oam");
                let merged_lbl = format!("vc_{idx}_om");
                chain.push_str(&format!(",format=rgba,split[{rgb_lbl}][{alpha_lbl}]"));
                video_filters.push(chain);
                video_filters.push(format!(
                    "[{alpha_lbl}]alphaextract,geq=lum='lum(X,Y)*min(1,max(0,{op_expr}))'[{mod_lbl}]"
                ));
                video_filters.push(format!("[{rgb_lbl}][{mod_lbl}]alphamerge[{merged_lbl}]"));
                chain = format!("[{merged_lbl}]null");
            } else {
                let effective_opacity = opacity_kfs
                    .first()
                    .map_or(layer.transform.opacity, |k| k.value)
                    .clamp(0.0, 1.0);
                if effective_opacity < 0.999 {
                    chain.push_str(&format!(",colorchannelmixer=aa={effective_opacity:.3}"));
                }
            }

            if needs_full_canvas_dissolve_backdrop {
                let (local_x_expr, local_y_expr) = resolve_overlay_position_exprs(
                    layer,
                    is_smooth_zoom_stream,
                    start_sec,
                    fps,
                    true,
                );
                let raw_lbl = format!("vc_{idx}_dissolve_raw");
                let bg_lbl = format!("vc_{idx}_dissolve_bg");
                let canvas_lbl = format!("vc_{idx}_dissolve_canvas");
                let backdrop_dur_sec = dur_sec + 0.100;
                chain.push_str(&format!("[{raw_lbl}]"));
                video_filters.push(chain);
                video_filters.push(format!(
                    "color=c={bg_color}:s={width}x{height}:r={fps_str}:d={backdrop_dur_sec:.3},format=rgba[{bg_lbl}]"
                ));
                video_filters.push(format!(
                    "[{bg_lbl}][{raw_lbl}]overlay=x='{local_x_expr}':y='{local_y_expr}':format=rgb:eof_action=repeat:shortest=0,format=rgba[{canvas_lbl}]"
                ));
                chain = format!("[{canvas_lbl}]null");
            }

            if let Some(ref styled) = layer.styled_transition_in {
                let styled_box_w = post_rot_w.min(width).max(16);
                let styled_box_h = post_rot_h.min(height).max(16);
                let is_cover_full_bleed = layer.fit_mode == ClipFitMode::Cover
                    && post_rot_w >= styled_box_w
                    && post_rot_h >= styled_box_h;
                append_styled_transition_filters(
                    idx,
                    styled,
                    dur_sec,
                    fps,
                    styled_box_w,
                    styled_box_h,
                    is_cover_full_bleed,
                    &mut chain,
                    &mut video_filters,
                );
            } else if let Some(ref transition) = layer.transition_in {
                let tr_ms = transition.duration_ms.min(layer.duration_ms);
                if tr_ms > 0 {
                    let tr_sec = f64::from(tr_ms) / 1_000.0;
                    match transition.kind {
                        TransitionKind::Fade | TransitionKind::CrossDissolve => {
                            chain.push_str(&format!(",fade=t=in:st=0:d={tr_sec:.3}:alpha=1"));
                        }
                        TransitionKind::DipToBlack => {
                            append_dip_to_color_filter(
                                idx,
                                tr_sec,
                                0.0,
                                "#000000",
                                &mut chain,
                                &mut video_filters,
                            );
                        }
                        TransitionKind::Slide => {}
                    }
                }
            }

            if outgoing_hold_ms > 0 {
                // フレーム丸めによる 1 コマ早い途切れを防ぐため、tpad 側だけ 100ms 余裕を持たせ、
                // 実際の表示終了は下の overlay enable（visible_end_sec）で厳密に打ち切る。
                let tpad_sec = (f64::from(outgoing_hold_ms) / 1_000.0) + 0.100;
                chain.push_str(&format!(
                    ",tpad=stop_mode=clone:stop_duration={tpad_sec:.3}"
                ));
            }

            let clip_label = format!("vc{idx}");
            if rate.is_fractional() {
                chain.push_str(&format!(
                    ",setpts=PTS+round(({start_frame}*{})/({}*TB))[{clip_label}]",
                    rate.den, rate.num
                ));
            } else {
                chain.push_str(&format!(
                    ",setpts=PTS+round({start_frame}/({fps}*TB))[{clip_label}]"
                ));
            }
            video_filters.push(chain);

            // Pan X / Pan Y (keyframed or static)
            let (x_expr, y_expr) = if needs_full_canvas_dissolve_backdrop {
                ("0".to_string(), "0".to_string())
            } else {
                resolve_overlay_position_exprs(layer, is_smooth_zoom_stream, start_sec, fps, false)
            };

            let next_label = format!("v_stage_{idx}");
            if let Some(ffmpeg_mode) = layer.blend_mode.ffmpeg_mode_name() {
                let base_orig_lbl = format!("vb_{idx}_orig");
                let base_for_blend_lbl = format!("vb_{idx}_bin");
                let base_rgb_lbl = format!("vb_{idx}_brgb");
                let canvas_zero_lbl = format!("vb_{idx}_zero");
                let top_full_lbl = format!("vb_{idx}_tfull");
                let top_rgb_in_lbl = format!("vb_{idx}_trgbin");
                let top_a_in_lbl = format!("vb_{idx}_tain");
                let top_rgb_lbl = format!("vb_{idx}_trgb");
                let top_a_lbl = format!("vb_{idx}_ta");
                let blended_rgb_lbl = format!("vb_{idx}_blrgb");
                let blended_rgba_lbl = format!("vb_{idx}_blrgba");
                let blended_masked_lbl = format!("vb_{idx}_blm");

                video_filters.push(format!(
                    "[{target_canvas_label}]split[{base_orig_lbl}][{base_for_blend_lbl}]"
                ));
                video_filters.push(format!(
                    "[{base_for_blend_lbl}]format=rgb24[{base_rgb_lbl}]"
                ));
                video_filters.push(format!(
                    "color=c=black@0:s={width}x{height}:r={fps_str}:d={total_sec:.3},format=rgba[{canvas_zero_lbl}]"
                ));
                video_filters.push(format!(
                    "[{canvas_zero_lbl}][{clip_label}]overlay=x='{x_expr}':y='{y_expr}':format=rgb:enable='{overlay_enable_expr}':eof_action=repeat:shortest=0,format=rgba[{top_full_lbl}]"
                ));
                video_filters.push(format!(
                    "[{top_full_lbl}]split[{top_rgb_in_lbl}][{top_a_in_lbl}]"
                ));
                video_filters.push(format!("[{top_rgb_in_lbl}]format=rgb24[{top_rgb_lbl}]"));
                video_filters.push(format!("[{top_a_in_lbl}]alphaextract[{top_a_lbl}]"));
                video_filters.push(format!(
                    "[{base_rgb_lbl}][{top_rgb_lbl}]blend=all_mode={ffmpeg_mode}:all_opacity=1:shortest=0[{blended_rgb_lbl}]"
                ));
                video_filters.push(format!(
                    "[{blended_rgb_lbl}]format=rgba[{blended_rgba_lbl}]"
                ));
                video_filters.push(format!(
                    "[{blended_rgba_lbl}][{top_a_lbl}]alphamerge[{blended_masked_lbl}]"
                ));
                video_filters.push(format!(
                    "[{base_orig_lbl}][{blended_masked_lbl}]overlay=x=0:y=0:format=rgb:enable='{overlay_enable_expr}':eof_action=repeat:shortest=0[{next_label}]"
                ));
            } else {
                video_filters.push(format!(
                    "[{target_canvas_label}][{clip_label}]overlay=x='{x_expr}':y='{y_expr}':format=rgb:enable='{overlay_enable_expr}':eof_action=repeat:shortest=0[{next_label}]"
                ));
            }
            target_canvas_label = next_label;
        }

        if let Some(main_label) = saved_main_label {
            for (adj_idx, adj) in isolated_for_track {
                append_adjustment_clip_filters(
                    adj_idx,
                    adj,
                    width,
                    height,
                    &bg_color,
                    true,
                    &mut target_canvas_label,
                    &mut video_filters,
                );
            }
            let merged_iso = format!("v_iso_merged_{track_order}");
            video_filters.push(format!(
                "[{main_label}][{target_canvas_label}]overlay=x=0:y=0:format=rgb:eof_action=pass:shortest=0[{merged_iso}]"
            ));
            current_video_label = merged_iso;
        } else {
            current_video_label = target_canvas_label;
        }

        if depth_stage_track_order == Some(track_order) {
            if let Some(dc_idx) = depth_camera_input_idx {
                let stage_in = format!("depth_cam_in_{track_order}");
                let stage_out = format!("v_depth_stage_{track_order}");
                video_filters.push(format!("[{dc_idx}:v]format=rgba[{stage_in}]"));
                video_filters.push(format!(
                    "[{current_video_label}][{stage_in}]overlay=x=0:y=0:format=rgb:eof_action=pass:shortest=0[{stage_out}]"
                ));
                current_video_label = stage_out;
            }
        }

        if let Some(adjs) = after_track_adjs.get(track_order) {
            for &(adj_idx, adj) in adjs {
                append_adjustment_clip_filters(
                    adj_idx,
                    adj,
                    width,
                    height,
                    &bg_color,
                    false,
                    &mut current_video_label,
                    &mut video_filters,
                );
            }
        }

        if track_count >= 2 && track_order == 0 {
            if let Some((behind_idx, sf, ef)) = behind_particle_stream {
                append_rgba_fifo_overlay_filter(
                    &mut video_filters,
                    &mut current_video_label,
                    behind_idx,
                    sf,
                    ef,
                    rate,
                    "particles_behind",
                );
            }
        }
    }

    // Global adjustment clips spanning all video tracks across arbitrary cut boundaries
    for (adj_idx, adj) in global_adjs {
        append_adjustment_clip_filters(
            adj_idx,
            adj,
            width,
            height,
            &bg_color,
            false,
            &mut current_video_label,
            &mut video_filters,
        );
    }

    // Audio filter graph (clip gain/fades/speed -> per-track bus gain/pan/ducking -> master amix)
    let video_input_count = inputs.len();
    let mut audio_filters = Vec::new();
    let mut track_bus_labels = Vec::new();
    let mut clip_counter = 0usize;

    for (track_idx, track) in audio_tracks.iter().enumerate() {
        if track.clips.is_empty() {
            continue;
        }

        let mut track_clip_labels = Vec::new();
        for clip in &track.clips {
            let input_idx = inputs.len();
            let source_dur_ms = audio_clip_source_duration_ms(clip);
            inputs.push(FfmpegInputSpec {
                source_path: clip.source_path.clone(),
                is_still_image: false,
                source_in_ms: clip.source_in_ms,
                duration_ms: source_dur_ms,
            });

            let dur_sec = f64::from(clip.duration_ms) / 1_000.0;
            let mut chain = if let Some(ref ramp) = clip.speed_ramp {
                build_audio_speed_ramp_prefix(
                    clip_counter,
                    input_idx,
                    clip.duration_ms,
                    clip.speed,
                    ramp,
                    &mut audio_filters,
                )
            } else {
                let mut base = format!(
                    "[{input_idx}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,asetpts=N/SR/TB"
                );
                let clip_speed = finite_or(clip.speed, 1.0);
                if (clip_speed - 1.0).abs() > 1e-3 {
                    for factor in decompose_atempo(clip_speed) {
                        base.push_str(&format!(",atempo={factor:.4}"));
                    }
                }
                base.push_str(&format!(
                    ",atrim=duration={dur_sec:.3},asetpts=PTS-STARTPTS"
                ));
                base
            };

            if clip.fade_in_ms > 0 {
                let fade_in_sec = (f64::from(clip.fade_in_ms) / 1_000.0)
                    .min(dur_sec)
                    .max(0.001);
                chain.push_str(&format!(",afade=t=in:st=0:d={fade_in_sec:.3}"));
            }
            if clip.fade_out_ms > 0 {
                let fade_out_sec = (f64::from(clip.fade_out_ms) / 1_000.0)
                    .min(dur_sec)
                    .max(0.001);
                let fade_out_start = (dur_sec - fade_out_sec).max(0.0);
                chain.push_str(&format!(
                    ",afade=t=out:st={fade_out_start:.3}:d={fade_out_sec:.3}"
                ));
            }
            let clip_gain_db = finite_or(clip.clip_gain_db, 0.0);
            if clip_gain_db.abs() > 0.01 {
                chain.push_str(&format!(",volume={clip_gain_db:.2}dB"));
            }
            if clip.start_ms > 0 {
                chain.push_str(&format!(",adelay={0}|{0},asetpts=N/SR/TB", clip.start_ms));
            }
            chain.push_str(&format!(
                ",apad=whole_dur={total_sec:.3},atrim=duration={total_sec:.3},asetpts=PTS-STARTPTS"
            ));

            let label = format!("ac{clip_counter}");
            clip_counter += 1;
            chain.push_str(&format!("[{label}]"));
            audio_filters.push(chain);
            track_clip_labels.push(label);
        }

        let track_base_label = if track_clip_labels.len() == 1 {
            track_clip_labels[0].clone()
        } else {
            let joined_clips: String = track_clip_labels
                .iter()
                .map(|label| format!("[{label}]"))
                .collect();
            let mixed_label = format!("at_mix_{track_idx}");
            audio_filters.push(format!(
                "{joined_clips}amix=inputs={}:duration=first:normalize=0,atrim=duration={total_sec:.3},asetpts=PTS-STARTPTS[{mixed_label}]",
                track_clip_labels.len()
            ));
            mixed_label
        };

        let mut track_ops = Vec::new();
        if let Some(ref voice_cleanup) = track.voice_cleanup {
            track_ops.extend(build_voice_cleanup_ffmpeg_filters(voice_cleanup));
        }
        let track_gain_db = track.effective_gain_db();
        if track_gain_db.abs() > 0.01 {
            track_ops.push(format!("volume={track_gain_db:.2}dB"));
        }
        let track_pan = finite_or(track.pan, 0.0);
        if track_pan.abs() > 1e-4 {
            track_ops.push(build_stereo_pan_filter(track_pan));
        }
        for window in &track.ducking_windows {
            track_ops.push(build_ducking_volume_filter(window));
        }

        if track_ops.is_empty() {
            track_bus_labels.push(track_base_label);
        } else {
            let track_label = format!("at{track_idx}");
            audio_filters.push(format!(
                "[{track_base_label}]{}[{track_label}]",
                track_ops.join(",")
            ));
            track_bus_labels.push(track_label);
        }
    }

    let has_audio_output = !track_bus_labels.is_empty();
    let audio_trim_expr = match export_range_ms {
        Some((start_ms, end_ms)) => {
            let start_sec = f64::from(start_ms) / 1_000.0;
            let end_sec = f64::from(end_ms) / 1_000.0;
            format!("atrim=start={start_sec:.3}:end={end_sec:.3},asetpts=PTS-STARTPTS")
        }
        None => format!("atrim=duration={total_sec:.3}"),
    };
    let master_cleanup_filters = master_voice_cleanup
        .map(build_voice_cleanup_ffmpeg_filters)
        .unwrap_or_default();
    let master_suffix = if master_cleanup_filters.is_empty() {
        audio_trim_expr
    } else {
        format!("{},{audio_trim_expr}", master_cleanup_filters.join(","))
    };
    if track_bus_labels.len() == 1 {
        audio_filters.push(format!("[{}]{master_suffix}[aout]", track_bus_labels[0]));
    } else if track_bus_labels.len() > 1 {
        let joined: String = track_bus_labels
            .iter()
            .map(|label| format!("[{label}]"))
            .collect();
        audio_filters.push(format!(
            "{joined}amix=inputs={}:duration=first:normalize=0,{master_suffix}[aout]",
            track_bus_labels.len()
        ));
    }

    let mut plain_graph = video_filters.clone();
    if let Some((start_ms, end_ms)) = export_range_ms {
        let start_sec = f64::from(start_ms) / 1_000.0;
        let end_sec = f64::from(end_ms) / 1_000.0;
        plain_graph.push(format!(
            "[{current_video_label}]trim=start={start_sec:.3}:end={end_sec:.3},setpts=PTS-STARTPTS,format=yuv420p[vout]"
        ));
    } else {
        plain_graph.push(format!("[{current_video_label}]format=yuv420p[vout]"));
    }
    plain_graph.extend(audio_filters.clone());

    BuiltFilterGraph {
        inputs,
        video_input_count,
        filter_complex: plain_graph.join(";"),
        base_video_filters: video_filters,
        final_video_label: current_video_label,
        audio_filters,
        has_audio_output,
    }
}

fn is_guaranteed_full_canvas_opaque(layer: &VideoLayerPlan, canvas_w: u32, canvas_h: u32) -> bool {
    if layer.is_model3d()
        || layer.has_active_keyer()
        || layer.has_motion_tracking_or_stabilization()
        || layer.has_transform_hierarchy()
    {
        return false;
    }
    if layer.blend_mode != TimelineBlendMode::Normal {
        return false;
    }
    if layer.fit_mode != ClipFitMode::Cover
        || layer.scaled_width < canvas_w
        || layer.scaled_height < canvas_h
    {
        return false;
    }
    if layer.transform.zoom < 0.999
        || layer.transform.pan_x.abs() > 1e-4
        || layer.transform.pan_y.abs() > 1e-4
        || layer.transform.rotation_deg.abs() > 0.05
        || layer.transform.opacity < 0.999
        || !layer.keyframes.is_empty()
    {
        return false;
    }
    !layer.effects.iter().any(|eff| {
        eff.enabled
            && matches!(
                eff.kind,
                EffectKind::ChromaKey | EffectKind::Border | EffectKind::DropShadow
            )
    })
}

fn resolve_overlay_position_exprs(
    layer: &VideoLayerPlan,
    is_smooth_zoom_stream: bool,
    start_sec: f64,
    fps: u32,
    in_local_time: bool,
) -> (String, String) {
    if is_smooth_zoom_stream {
        return ("0".to_string(), "0".to_string());
    }
    let pan_x_kfs = sorted_keyframes(&layer.keyframes, KeyframeProperty::PanX);
    let pan_y_kfs = sorted_keyframes(&layer.keyframes, KeyframeProperty::PanY);
    let local_t = if in_local_time {
        "t".to_string()
    } else {
        format!("(t-{start_sec:.6})")
    };

    let base_x = if pan_x_kfs.len() >= 2 {
        let expr = build_keyframe_expr(&pan_x_kfs, &local_t, fps);
        format!("round((W-w)/2+(({expr})*W))")
    } else {
        let px = pan_x_kfs.first().map_or(layer.transform.pan_x, |k| k.value);
        format!("round((W-w)/2+({px:.4}*W))")
    };
    let y_expr = if pan_y_kfs.len() >= 2 {
        let expr = build_keyframe_expr(&pan_y_kfs, &local_t, fps);
        format!("round((H-h)/2+(({expr})*H))")
    } else {
        let py = pan_y_kfs.first().map_or(layer.transform.pan_y, |k| k.value);
        format!("round((H-h)/2+({py:.4}*H))")
    };

    let x_expr = if in_local_time {
        base_x
    } else {
        match resolve_incoming_transition(
            layer.duration_ms,
            layer.transition_in.as_ref(),
            layer.styled_transition_in.as_ref(),
        ) {
            Some(IncomingTransition::SlideInFromRight { duration_ms }) => {
                ffmpeg_slide_in_x_expr(&base_x, start_sec, duration_ms)
            }
            _ => base_x,
        }
    };
    (x_expr, y_expr)
}

fn sorted_keyframes(keyframes: &[KeyframeSpec], property: KeyframeProperty) -> Vec<KeyframeSpec> {
    let mut matched: Vec<KeyframeSpec> = keyframes
        .iter()
        .filter(|kf| kf.property == property)
        .cloned()
        .collect();
    matched.sort_by_key(|kf| kf.time_ms);
    matched
}

/// Builds a piecewise FFmpeg expression interpolating `keyframes` using `time_var` (seconds).
///
/// For `EasingKind::Hold` segments, uses `hold_switch_threshold_sec(k1.time_ms, fps)` so the step
/// transition lands on the exact same integer frame as the Rust preview renderer across 24/30/60fps.
fn build_keyframe_expr(keyframes: &[KeyframeSpec], time_var: &str, fps: u32) -> String {
    if keyframes.is_empty() {
        return "0".to_string();
    }
    if keyframes.len() == 1 {
        return format!("{:.4}", keyframes[0].value);
    }

    let first = &keyframes[0];
    let last = &keyframes[keyframes.len() - 1];
    let mut expr = format!("{:.4}", last.value);

    for pair in keyframes.windows(2).rev() {
        let k0 = &pair[0];
        let k1 = &pair[1];
        let easing = resolve_segment_easing(k0.easing, k1.easing);
        if easing == EasingKind::Hold {
            let switch_sec = hold_switch_threshold_sec(k1.time_ms, fps);
            expr = format!("if(lt({time_var},{switch_sec:.6}),{:.4},{expr})", k0.value);
            continue;
        }

        let t0 = f64::from(k0.time_ms) / 1_000.0;
        let t1 = f64::from(k1.time_ms) / 1_000.0;
        let dt = (t1 - t0).max(0.001);
        let u = format!("max(0,min(1,(({time_var}-{t0:.6})/{dt:.6})))");
        let eased = match easing {
            EasingKind::Linear => u,
            EasingKind::EaseIn => format!("pow({u},2)"),
            EasingKind::EaseOut => format!("(1-pow(1-{u},2))"),
            EasingKind::EaseInOut => format!("(pow({u},2)*(3-2*{u}))"),
            EasingKind::Hold => unreachable!("handled above"),
            EasingKind::CubicBezier { .. } => {
                const STEPS: usize = 16;
                let dv = k1.value - k0.value;
                let mut sub_expr = format!("{:.5}", k1.value);
                for step in (0..STEPS).rev() {
                    let u0 = (step as f64) / (STEPS as f64);
                    let u1 = ((step + 1) as f64) / (STEPS as f64);
                    let st0 = t0 + dt * u0;
                    let st1 = t0 + dt * u1;
                    let sub_dt = (st1 - st0).max(0.000_1);
                    let v0 = k0.value + dv * easing.apply(u0);
                    let v1 = k0.value + dv * easing.apply(u1);
                    let seg = format!(
                        "{v0:.5}+({:.5})*max(0,min(1,(({time_var}-{st0:.5})/{sub_dt:.5})))",
                        v1 - v0
                    );
                    sub_expr = if step + 1 == STEPS {
                        seg
                    } else {
                        format!("if(lte({time_var},{st1:.5}),{seg},{sub_expr})")
                    };
                }
                expr = format!("if(lte({time_var},{t1:.6}),{sub_expr},{expr})");
                continue;
            }
        };
        let seg = format!("{:.4}+({:.4})*{eased}", k0.value, k1.value - k0.value);
        expr = format!("if(lte({time_var},{t1:.6}),{seg},{expr})");
    }

    let t_first = f64::from(first.time_ms) / 1_000.0;
    format!("if(lte({time_var},{t_first:.6}),{:.4},{expr})", first.value)
}

/// Computes the source-media read window duration (ms) needed to decode one
/// audio clip after accounting for constant speed or piecewise speed-ramp.
pub fn audio_clip_source_duration_ms(clip: &AudioClipPlan) -> u32 {
    let base_ms =
        required_source_duration_ms(clip.duration_ms, clip.speed, clip.speed_ramp.as_ref());
    if clip.speed_ramp.is_some() {
        base_ms.saturating_add(SPEED_RAMP_INPUT_READ_MARGIN_MS)
    } else {
        base_ms
    }
}

/// Builds a standalone FFmpeg filter graph (input `[0:a]`, output `[clip_aout]`)
/// that decodes one clip to 48 kHz stereo `fltp` and applies the exact same
/// pitch-preserving `atempo` / speed-ramp retiming and `atrim` as export.
pub fn build_clip_audio_decode_filter(clip: &AudioClipPlan) -> String {
    let dur_sec = f64::from(clip.duration_ms) / 1_000.0;
    let mut filters = Vec::new();
    let mut chain = if let Some(ref ramp) = clip.speed_ramp {
        build_audio_speed_ramp_prefix(0, 0, clip.duration_ms, clip.speed, ramp, &mut filters)
    } else {
        let mut base = "[0:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,asetpts=N/SR/TB".to_string();
        let clip_speed = finite_or(clip.speed, 1.0);
        if (clip_speed - 1.0).abs() > 1e-3 {
            for factor in decompose_atempo(clip_speed) {
                base.push_str(&format!(",atempo={factor:.4}"));
            }
        }
        base.push_str(&format!(
            ",atrim=duration={dur_sec:.3},asetpts=PTS-STARTPTS"
        ));
        base
    };
    chain.push_str("[clip_aout]");
    filters.push(chain);
    filters.join(";")
}

/// Decomposes an arbitrary speed multiplier into chained FFmpeg `atempo` factors in `[0.5, 2.0]`.
fn decompose_atempo(speed: f64) -> Vec<f64> {
    let mut rem = finite_or(speed, 1.0).clamp(0.1, 8.0);
    let mut factors = Vec::new();
    while rem > 2.0 {
        factors.push(2.0);
        rem /= 2.0;
    }
    while rem < 0.5 {
        factors.push(0.5);
        rem /= 0.5;
    }
    factors.push(rem);
    factors
}

fn build_eq_filter(adj: &ClipColorAdjustment) -> Option<String> {
    let exposure = finite_or(adj.exposure, 0.0);
    let contrast_in = finite_or(adj.contrast, 0.0);
    let highlights = finite_or(adj.highlights, 0.0);
    let shadows = finite_or(adj.shadows, 0.0);
    let saturation_in = finite_or(adj.saturation, 0.0);
    let is_neutral = exposure.abs() < 1e-4
        && contrast_in.abs() < 1e-4
        && highlights.abs() < 1e-4
        && shadows.abs() < 1e-4
        && saturation_in.abs() < 1e-4;
    if is_neutral {
        return None;
    }

    let brightness =
        finite_or(exposure * 0.12 + shadows * 0.08 - highlights * 0.04, 0.0).clamp(-1.0, 1.0);
    let contrast = finite_or(1.0 + contrast_in * 0.5, 1.0).clamp(0.1, 3.0);
    let saturation = finite_or(1.0 + saturation_in, 1.0).clamp(0.0, 3.0);
    let gamma = finite_or(1.0 + shadows * 0.25 - highlights * 0.15, 1.0).clamp(0.1, 3.0);

    Some(format!(
        "eq=brightness={brightness:.3}:contrast={contrast:.3}:saturation={saturation:.3}:gamma={gamma:.3}"
    ))
}

fn build_colorbalance_filter(adj: &ClipColorAdjustment) -> Option<String> {
    let temperature = finite_or(adj.temperature, 0.0);
    let tint = finite_or(adj.tint, 0.0);
    if temperature.abs() < 1e-4 && tint.abs() < 1e-4 {
        return None;
    }
    let rs = finite_or(temperature * 0.25, 0.0).clamp(-1.0, 1.0);
    let bs_raw = finite_or(-temperature * 0.25, 0.0).clamp(-1.0, 1.0);
    let bs = if bs_raw == 0.0 { 0.0 } else { bs_raw };
    let gs = finite_or(tint * 0.25, 0.0).clamp(-1.0, 1.0);
    Some(format!("colorbalance=rs={rs:.3}:gs={gs:.3}:bs={bs:.3}"))
}

fn build_stereo_pan_filter(pan: f64) -> String {
    let clamped = finite_or(pan, 0.0).clamp(-1.0, 1.0);
    let left_gain = (1.0 - clamped).clamp(0.0, 1.0);
    let right_gain = (1.0 + clamped).clamp(0.0, 1.0);
    format!("pan=stereo|c0={left_gain:.4}*c0|c1={right_gain:.4}*c1")
}

fn build_ducking_volume_filter(window: &DuckingWindow) -> String {
    let attenuation_db = finite_or(window.attenuation_db, 0.0).clamp(-240.0, 20.0);
    let linear_gain = finite_or(10f64.powf(attenuation_db / 20.0), 1.0);
    let t0 = f64::from(window.start_ms) / 1_000.0;
    let t1 = f64::from(window.end_ms) / 1_000.0;
    let attack = f64::from(window.attack_ms.max(1)) / 1_000.0;
    let release = f64::from(window.release_ms.max(1)) / 1_000.0;
    let t_pre = (t0 - attack).max(0.0);
    let t_post = t1 + release;

    format!(
        "volume='if(between(t,{t0:.3},{t1:.3}),{linear_gain:.4},if(between(t,{t_pre:.3},{t0:.3}),1-(1-{linear_gain:.4})*(t-{t_pre:.3})/{attack:.3},if(between(t,{t1:.3},{t_post:.3}),{linear_gain:.4}+(1-{linear_gain:.4})*(t-{t1:.3})/{release:.3},1)))':eval=frame"
    )
}

fn normalize_hex_arg(raw: Option<&str>, fallback: &str) -> String {
    let trimmed = raw.unwrap_or(fallback).trim().trim_start_matches('#');
    if trimmed.len() == 6 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        format!("#{trimmed}")
    } else {
        fallback.to_string()
    }
}

/// Normalizes a canvas `background_hex` (`#RRGGBB` / `#RRGGBBAA`) into FFmpeg color syntax.
///
/// - `None` (no project canvas background supplied) preserves `"black"`.
/// - Valid `#000000` / `#000000aa` emits `"black"` so legacy filter strings stay unchanged.
/// - Any other valid hex emits `"0xrrggbb"`.
/// - Invalid / empty `Some(...)` falls back to `"0x141518"`, matching `frame_renderer`'s
///   `Rgba([20, 21, 24, 255])`.
fn normalize_canvas_background_ffmpeg_color(raw: Option<&str>) -> String {
    let Some(raw) = raw else {
        return "black".to_string();
    };
    let cleaned = raw.trim().trim_start_matches('#');
    let valid_rgb = (cleaned.len() == 6 || cleaned.len() == 8)
        && cleaned.chars().all(|c| c.is_ascii_hexdigit());
    if !valid_rgb {
        return "0x141518".to_string();
    }
    let rgb = cleaned[..6].to_ascii_lowercase();
    if rgb == "000000" {
        "black".to_string()
    } else {
        format!("0x{rgb}")
    }
}

fn cover_rotation_target_box(
    fit_mode: ClipFitMode,
    canvas_w: u32,
    canvas_h: u32,
    zoom: f64,
    rot_kfs: &[KeyframeSpec],
    static_rotation_deg: f64,
) -> (f64, f64, bool) {
    if fit_mode == ClipFitMode::Contain {
        let (w, h) = fit_target_box(fit_mode, canvas_w, canvas_h, zoom, 0.0);
        return (w, h, false);
    }

    if rot_kfs.len() < 2 {
        let deg = rot_kfs.first().map_or(static_rotation_deg, |kf| kf.value);
        let (w, h) = fit_target_box(fit_mode, canvas_w, canvas_h, zoom, deg);
        return (w, h, deg.abs() > 0.05);
    }

    let mut max_w = 0.0_f64;
    let mut max_h = 0.0_f64;
    let mut any_rotated = false;
    let mut consider = |deg: f64| {
        if deg.abs() > 0.05 {
            any_rotated = true;
        }
        let (w, h) = fit_target_box(fit_mode, canvas_w, canvas_h, zoom, deg);
        max_w = max_w.max(w);
        max_h = max_h.max(h);
    };

    let crit_w = f64::from(canvas_h).atan2(f64::from(canvas_w)).to_degrees();
    let crit_h = f64::from(canvas_w).atan2(f64::from(canvas_h)).to_degrees();

    for kf in rot_kfs {
        consider(kf.value);
    }
    for pair in rot_kfs.windows(2) {
        let lo = pair[0].value.min(pair[1].value);
        let hi = pair[0].value.max(pair[1].value);
        if (hi - lo).abs() < 1e-6 {
            continue;
        }
        let k_start = (lo / 90.0).floor() as i32 - 1;
        let k_end = (hi / 90.0).ceil() as i32 + 1;
        for k in k_start..=k_end {
            let base = f64::from(k) * 90.0;
            for cand in [
                base,
                base + crit_w,
                base - crit_w,
                base + crit_h,
                base - crit_h,
            ] {
                if cand > lo && cand < hi {
                    consider(cand);
                }
            }
        }
    }

    (max_w.max(2.0), max_h.max(2.0), any_rotated)
}

fn round_even_px(value: f64) -> u32 {
    let rounded = (value.round().max(2.0)) as u32;
    if rounded.is_multiple_of(2) {
        rounded
    } else {
        rounded.saturating_add(1)
    }
}

fn ceil_even_px(value: f64) -> u32 {
    let ceiled = (value.ceil().max(2.0)) as u32;
    if ceiled.is_multiple_of(2) {
        ceiled
    } else {
        ceiled.saturating_add(1)
    }
}

fn preset_key(preset: AudioMixPreset) -> &'static str {
    match preset {
        AudioMixPreset::FullMix => "full_mix",
        AudioMixPreset::MusicOnly => "music_only",
        AudioMixPreset::VoiceOnly => "voice_only",
    }
}

/// Retimes a video stream via an exact piecewise-continuous `setpts` curve derived from
/// `speed_ramp_segments_for_output`, using a microsecond timebase to prevent integer PTS
/// quantization drift and `tpad=stop_mode=clone` to hold the last valid frame cleanly if
/// the source media is shorter than the integrated source span.
fn build_video_speed_ramp_prefix(
    input_idx: usize,
    fps: u32,
    duration_ms: u32,
    constant_speed: f64,
    ramp: &SpeedRampSpec,
) -> String {
    let dur_sec = f64::from(duration_ms) / 1_000.0;
    let segments = speed_ramp_segments_for_output(duration_ms, constant_speed, Some(ramp));
    let Some(last) = segments.last() else {
        return format!(
            "[{input_idx}:v]{}",
            build_video_cfr_retime_filter(fps, constant_speed, duration_ms)
        );
    };

    let mut expr = format!(
        "{:.6}+(T-{:.6})/{:.6}",
        last.out_start_sec(),
        last.src_start_sec,
        last.speed
    );
    for seg in segments[..segments.len() - 1].iter().rev() {
        let seg_expr = format!(
            "{:.6}+(T-{:.6})/{:.6}",
            seg.out_start_sec(),
            seg.src_start_sec,
            seg.speed
        );
        expr = format!("if(lt(T,{:.6}),{seg_expr},{expr})", seg.src_end_sec);
    }

    format!(
        "[{input_idx}:v]setpts=PTS-STARTPTS,settb=1/1000000,setpts='({expr})/TB',fps={fps}:start_time=0:round=up:eof_action=pass,tpad=stop_mode=clone:stop_duration={dur_sec:.3},trim=duration={dur_sec:.3},setpts=PTS-STARTPTS"
    )
}

/// Splits an audio stream into per-segment `atrim` + `atempo` branches using the exact same
/// `speed_ramp_segments_for_output` mapping as video export and preview still rendering,
/// then concatenates them to span the full `duration_ms`.
fn build_audio_speed_ramp_prefix(
    clip_counter: usize,
    input_idx: usize,
    duration_ms: u32,
    constant_speed: f64,
    ramp: &SpeedRampSpec,
    audio_filters: &mut Vec<String>,
) -> String {
    let dur_sec = f64::from(duration_ms) / 1_000.0;
    let segments = speed_ramp_segments_for_output(duration_ms, constant_speed, Some(ramp));
    let total_src_sec = segments.last().map_or(dur_sec, |seg| seg.src_end_sec);
    let padded_src_sec = total_src_sec + 0.100;

    if segments.len() <= 1 {
        let seg = segments.first();
        let s0 = seg.map_or(0.0, |s| s.src_start_sec);
        let s1 = seg.map_or(dur_sec, |s| s.src_end_sec + 0.050);
        let speed = seg.map_or(constant_speed, |s| s.speed);
        let mut chain = format!(
            "[{input_idx}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,asetpts=N/SR/TB,apad=whole_dur={padded_src_sec:.6},atrim=start={s0:.6}:end={s1:.6},asetpts=PTS-STARTPTS"
        );
        if (speed - 1.0).abs() > 1e-3 {
            for factor in decompose_atempo(speed) {
                chain.push_str(&format!(",atempo={factor:.6}"));
            }
        }
        chain.push_str(&format!(
            ",atrim=duration={dur_sec:.6},asetpts=PTS-STARTPTS"
        ));
        return chain;
    }

    let split_labels: Vec<String> = (0..segments.len())
        .map(|s| format!("ar_{clip_counter}_{s}"))
        .collect();
    let split_out: String = split_labels.iter().map(|lbl| format!("[{lbl}]")).collect();
    audio_filters.push(format!(
        "[{input_idx}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,asetpts=N/SR/TB,apad=whole_dur={padded_src_sec:.6},asplit={}{split_out}",
        segments.len()
    ));

    let mut seg_labels = Vec::with_capacity(segments.len());
    for (s, seg) in segments.iter().enumerate() {
        let s0 = seg.src_start_sec;
        // Give only the final segment slight WSOLA headroom so the concatenated stream
        // reaches `dur_sec` cleanly before the final `atrim=duration={dur_sec}`.
        let s1 = if s + 1 == segments.len() {
            seg.src_end_sec + 0.050
        } else {
            seg.src_end_sec
        };
        let out_lbl = format!("as_{clip_counter}_{s}");
        let mut seg_chain = format!(
            "[{}]atrim=start={s0:.6}:end={s1:.6},asetpts=PTS-STARTPTS",
            split_labels[s]
        );
        if (seg.speed - 1.0).abs() > 1e-3 {
            for factor in decompose_atempo(seg.speed) {
                seg_chain.push_str(&format!(",atempo={factor:.6}"));
            }
        }
        seg_chain.push_str(&format!("[{out_lbl}]"));
        audio_filters.push(seg_chain);
        seg_labels.push(out_lbl);
    }

    let concat_in: String = seg_labels.iter().map(|lbl| format!("[{lbl}]")).collect();
    let concat_lbl = format!("arc_{clip_counter}");
    audio_filters.push(format!(
        "{concat_in}concat=n={}:v=0:a=1,atrim=duration={dur_sec:.6},asetpts=PTS-STARTPTS[{concat_lbl}]",
        segments.len()
    ));
    format!("[{concat_lbl}]anull")
}

/// Builds a half-open FFmpeg `enable` expression for `[start_sec, end_sec)`.
///
/// Subtracts a 0.5ms (`0.0005s`) guard from `end_sec` so frames landing exactly on
/// `end_sec` (even under rational `PTS * time_base` float rounding) are strictly
/// excluded, matching preview's half-open `[start_ms, end_ms)` window without a 1-frame flash.
fn ffmpeg_half_open_enable_expr(start_sec: f64, end_sec: f64) -> String {
    let upper = (end_sec - 0.0005).max(start_sec);
    if start_sec <= 0.0 {
        format!("gte(t,0)*lt(t,{upper:.4})")
    } else {
        format!("gte(t,{start_sec:.4})*lt(t,{upper:.4})")
    }
}

/// Expands all 11 standard `TransitionStyle` variants into valid, real-FFmpeg filter chains.
#[allow(clippy::too_many_arguments)]
fn append_styled_transition_filters(
    idx: usize,
    spec: &StyledTransitionSpec,
    dur_sec: f64,
    fps: u32,
    box_w: u32,
    box_h: u32,
    is_cover_full_bleed: bool,
    chain: &mut String,
    video_filters: &mut Vec<String>,
) {
    let tr_sec = (f64::from(spec.duration_ms) / 1_000.0)
        .min(dur_sec)
        .max(0.04);
    let tr_enable = ffmpeg_half_open_enable_expr(0.0, tr_sec);
    let tr_upper = (tr_sec - 0.0005).max(0.0);
    let fade_d = styled_transition_fade_duration_sec(tr_sec);
    let intensity = spec.intensity.clamp(0.0, 1.0);

    match spec.style {
        TransitionStyle::CrossDissolve => {
            chain.push_str(&format!(",fade=t=in:st=0:d={tr_sec:.3}:alpha=1"));
        }
        TransitionStyle::DipBlack => {
            let hex = normalize_hex_arg(spec.color_hex.as_deref(), "#000000");
            append_dip_to_color_filter(idx, tr_sec, 0.0, &hex, chain, video_filters);
        }
        TransitionStyle::WhiteFlash => {
            let hex = normalize_hex_arg(spec.color_hex.as_deref(), "#ffffff");
            append_dip_to_color_filter(
                idx,
                tr_sec,
                super::transitions::WHITE_FLASH_HOLD_RATIO,
                &hex,
                chain,
                video_filters,
            );
        }
        TransitionStyle::WhipZoomIn => {
            let tr_frames = ((tr_sec * f64::from(fps)).round().max(2.0)) as u32;
            let half_frames = (tr_frames / 2).max(1);
            let amt = whip_zoom_amount(intensity);
            let blur = styled_motion_blur_sigma(intensity);
            let zp_w = round_even_px(f64::from(box_w));
            let zp_h = round_even_px(f64::from(box_h));
            let fit_stage = if is_cover_full_bleed {
                format!("crop=min(iw\\,{zp_w}):min(ih\\,{zp_h}):(iw-ow)/2:(ih-oh)/2")
            } else {
                format!(
                    "scale={zp_w}:{zp_h}:force_original_aspect_ratio=decrease,pad={zp_w}:{zp_h}:(ow-iw)/2:(oh-ih)/2:color=black@0"
                )
            };
            chain.push_str(&format!(
                ",{fit_stage},zoompan=z='if(lt(on,{half_frames}),1+{amt:.3}*pow(on/{half_frames},2),if(lt(on,{tr_frames}),1+{amt:.3}*pow(1-(on-{half_frames})/{half_frames},2),1))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s={zp_w}x{zp_h}:fps={fps},setpts=PTS-STARTPTS,trim=duration={dur_sec:.3},format=rgba,gblur=sigma={blur:.2}:enable='{tr_enable}',fade=t=in:st=0:d={fade_d:.3}:alpha=1"
            ));
        }
        TransitionStyle::WhipZoomOut => {
            let tr_frames = ((tr_sec * f64::from(fps)).round().max(2.0)) as u32;
            let amt = whip_zoom_amount(intensity);
            let blur = styled_motion_blur_sigma(intensity);
            let zp_w = round_even_px(f64::from(box_w));
            let zp_h = round_even_px(f64::from(box_h));
            let fit_stage = if is_cover_full_bleed {
                format!("crop=min(iw\\,{zp_w}):min(ih\\,{zp_h}):(iw-ow)/2:(ih-oh)/2")
            } else {
                format!(
                    "scale={zp_w}:{zp_h}:force_original_aspect_ratio=decrease,pad={zp_w}:{zp_h}:(ow-iw)/2:(oh-ih)/2:color=black@0"
                )
            };
            chain.push_str(&format!(
                ",{fit_stage},zoompan=z='if(lt(on,{tr_frames}),1+{amt:.3}*pow(1-on/{tr_frames},2),1)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s={zp_w}x{zp_h}:fps={fps},setpts=PTS-STARTPTS,trim=duration={dur_sec:.3},format=rgba,gblur=sigma={blur:.2}:enable='{tr_enable}',fade=t=in:st=0:d={fade_d:.3}:alpha=1"
            ));
        }
        TransitionStyle::Spin => {
            let angle_rad = spec.angle_deg.unwrap_or(180.0).to_radians();
            let blur = styled_motion_blur_sigma(intensity);
            chain.push_str(&format!(
                ",rotate='if(lt(t,{tr_upper:.4}),{angle_rad:.5}*pow(1-t/{tr_sec:.3},2),0)':c=black@0,gblur=sigma={blur:.2}:enable='{tr_enable}',fade=t=in:st=0:d={fade_d:.3}:alpha=1"
            ));
        }
        TransitionStyle::BlurDissolve => {
            let sigma = (3.0 + 18.0 * intensity).clamp(1.0, 35.0);
            chain.push_str(&format!(
                ",gblur=sigma={sigma:.2}:enable='{tr_enable}',fade=t=in:st=0:d={tr_sec:.3}:alpha=1"
            ));
        }
        TransitionStyle::LightLeak => {
            let (rs, gs, bs) = hex_to_colorbalance_deltas(
                spec.color_hex.as_deref().unwrap_or("#ffb347"),
                (0.45 * intensity).clamp(0.1, 0.7),
            );
            let br = (0.22 * intensity).clamp(0.05, 0.45);
            let sat = (1.0 + 0.30 * intensity).clamp(1.0, 2.0);
            let bloom = (2.0 + 6.0 * intensity).clamp(1.0, 12.0);
            let peak = (tr_sec * 0.65).max(0.04);
            let peak_enable = ffmpeg_half_open_enable_expr(0.0, peak);
            // Force BT.601 limited-range (`tv`) around `eq` so full-range JPEG (`yuvj420p`)
            // and BT.709 video inputs match preview's BT.601 TV-range `eq` math identically.
            chain.push_str(&format!(
                ",scale=out_color_matrix=bt601:out_range=tv,format=yuva444p,eq=brightness={br:.3}:saturation={sat:.3}:enable='{tr_enable}',scale=in_color_matrix=bt601:in_range=tv,format=gbrap,colorbalance=rs={rs:.3}:gs={gs:.3}:bs={bs:.3}:rh={rs:.3}:enable='{tr_enable}',gblur=sigma={bloom:.2}:enable='{peak_enable}',format=rgba,fade=t=in:st=0:d={fade_d:.3}:alpha=1"
            ));
        }
        TransitionStyle::GlitchRgb => {
            let (shift, vshift) = glitch_rgb_shifts(intensity);
            chain.push_str(&format!(
                ",rgbashift=rh={shift}:bh=-{shift}:gv={vshift}:edge=smear:enable='{tr_enable}',fade=t=in:st=0:d={fade_d:.3}:alpha=1"
            ));
        }
        TransitionStyle::FilmBurn => {
            let (rs, gs, bs) = hex_to_colorbalance_deltas(
                spec.color_hex.as_deref().unwrap_or("#ff5e1a"),
                (0.55 * intensity).clamp(0.15, 0.8),
            );
            let br = (0.28 * intensity).clamp(0.06, 0.55);
            let ct = (1.0 + 0.25 * intensity).clamp(1.0, 1.8);
            let sat = (1.0 + 0.35 * intensity).clamp(1.0, 2.0);
            let grain = film_burn_grain_strength(intensity);
            let vig = (0.5 + 0.7 * intensity).clamp(0.3, 1.4);
            // Force BT.601 limited-range (`tv`) around `eq` and RGB around `colorbalance`/`noise`/`vignette`
            // so full-range JPEG and BT.709 video inputs match preview's exact RGB/YUV math.
            chain.push_str(&format!(
                ",scale=out_color_matrix=bt601:out_range=tv,format=yuva444p,eq=brightness={br:.3}:contrast={ct:.3}:saturation={sat:.3}:enable='{tr_enable}',scale=in_color_matrix=bt601:in_range=tv,format=gbrap,colorbalance=rs={rs:.3}:gs={gs:.3}:bs={bs:.3}:rh={rs:.3}:enable='{tr_enable}',noise=alls={grain}:allf=t:enable='{tr_enable}',format=rgb24,vignette=angle={vig:.3}:enable='{tr_enable}',format=rgba,fade=t=in:st=0:d={fade_d:.3}:alpha=1"
            ));
        }
        TransitionStyle::AngledWipe => {
            let wipe_expr = ffmpeg_angled_wipe_alpha_expr(tr_sec, spec.angle_deg.unwrap_or(45.0));
            let rgb_lbl = format!("vc_{idx}_wrgb");
            let alpha_lbl = format!("vc_{idx}_wa");
            let masked_lbl = format!("vc_{idx}_wam");
            let merged_lbl = format!("vc_{idx}_wm");
            chain.push_str(&format!(",format=rgba,split[{rgb_lbl}][{alpha_lbl}]"));
            video_filters.push(std::mem::take(chain));
            video_filters.push(format!(
                "[{alpha_lbl}]alphaextract,geq=lum='{wipe_expr}'[{masked_lbl}]"
            ));
            video_filters.push(format!("[{rgb_lbl}][{masked_lbl}]alphamerge[{merged_lbl}]"));
            *chain = format!("[{merged_lbl}]null");
        }
    }
}

/// RGBA クリップの元アルファを保ったまま、RGB のみを基準色 `color_hex` から線形フェードインする。
///
/// FFmpeg の `fade` は RGBA 入力かつ黒色指定時にアルファも 0→1 でフェードしてしまい、
/// 後段の `overlay` で黒背景へ二重減衰（`p^2`）するため、RGB 側だけ `rgb24` で
/// フェードしてから `alphaextract` / `alphamerge` で元アルファを復元する。
fn append_dip_to_color_filter(
    idx: usize,
    tr_sec: f64,
    hold_ratio: f64,
    color_hex: &str,
    chain: &mut String,
    video_filters: &mut Vec<String>,
) {
    let rgb_lbl = format!("vc_{idx}_drgb");
    let alpha_lbl = format!("vc_{idx}_da");
    let faded_lbl = format!("vc_{idx}_df");
    let alpha_ext_lbl = format!("vc_{idx}_dae");
    let merged_lbl = format!("vc_{idx}_dm");
    let st = (tr_sec * hold_ratio.clamp(0.0, 0.95)).max(0.0);
    let fade_d = (tr_sec - st).max(0.001);
    let st_arg = if st <= 0.0 {
        "0".to_string()
    } else {
        format!("{st:.3}")
    };
    chain.push_str(&format!(",format=rgba,split[{rgb_lbl}][{alpha_lbl}]"));
    video_filters.push(std::mem::take(chain));
    video_filters.push(format!(
        "[{rgb_lbl}]format=rgb24,fade=t=in:st={st_arg}:d={fade_d:.3}:color={color_hex},format=rgba[{faded_lbl}]"
    ));
    video_filters.push(format!("[{alpha_lbl}]alphaextract[{alpha_ext_lbl}]"));
    video_filters.push(format!(
        "[{faded_lbl}][{alpha_ext_lbl}]alphamerge[{merged_lbl}]"
    ));
    *chain = format!("[{merged_lbl}]null");
}

/// Applies a global or track-scoped `AdjustmentClip` across arbitrary cut boundaries via
/// `split` + effect chain + `overlay=enable='between(t,...)'` so every effect (including zoom,
/// blur, color grading, light leak, RGB glitch, vignette, flash, and transitions)
/// activates strictly within `[start_ms, end_ms)`.
#[allow(clippy::too_many_arguments)]
fn append_adjustment_clip_filters(
    adj_idx: usize,
    adj: &AdjustmentClip,
    width: u32,
    height: u32,
    bg_color: &str,
    preserve_alpha: bool,
    current_video_label: &mut String,
    video_filters: &mut Vec<String>,
) {
    let start_sec = f64::from(adj.start_ms) / 1_000.0;
    let end_sec = f64::from(adj.end_ms()) / 1_000.0;
    let dur_sec = (end_sec - start_sec).max(0.04);

    let base_lbl = format!("adj_{adj_idx}_base");
    let fx_in_lbl = format!("adj_{adj_idx}_fx");
    let fx_out_lbl = format!("adj_{adj_idx}_fx_out");
    let next_lbl = format!("v_adj_{adj_idx}");

    let alpha_save_lbl = if preserve_alpha {
        let a_in = format!("adj_{adj_idx}_alpha_in");
        let a_ext = format!("adj_{adj_idx}_alpha");
        video_filters.push(format!(
            "[{current_video_label}]split=3[{base_lbl}][{fx_in_lbl}][{a_in}]"
        ));
        video_filters.push(format!("[{a_in}]format=rgba,alphaextract[{a_ext}]"));
        Some(a_ext)
    } else {
        video_filters.push(format!(
            "[{current_video_label}]split[{base_lbl}][{fx_in_lbl}]"
        ));
        None
    };

    let mut fx_chain = format!("[{fx_in_lbl}]format=rgba");

    let safe_zoom = if adj.zoom.is_finite() {
        adj.zoom.clamp(MIN_ADJUSTMENT_ZOOM, MAX_ADJUSTMENT_ZOOM)
    } else {
        1.0
    };
    if safe_zoom > 1.001 {
        let zw = round_even_px((f64::from(width) * safe_zoom).max(f64::from(width)));
        let zh = round_even_px((f64::from(height) * safe_zoom).max(f64::from(height)));
        fx_chain.push_str(&format!(
            ",scale={zw}:{zh}:flags=bilinear,crop={width}:{height}:(iw-{width})/2:(ih-{height})/2"
        ));
    } else if safe_zoom < 0.999 {
        let zw = round_even_px((f64::from(width) * safe_zoom).clamp(16.0, f64::from(width)));
        let zh = round_even_px((f64::from(height) * safe_zoom).clamp(16.0, f64::from(height)));
        fx_chain.push_str(&format!(
            ",scale={zw}:{zh}:flags=bilinear,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color={bg_color}"
        ));
    }

    if let Some(eq_filter) = build_eq_filter(&adj.color_adjustment) {
        fx_chain.push(',');
        fx_chain.push_str(&eq_filter);
    }
    if let Some(cb_filter) = build_colorbalance_filter(&adj.color_adjustment) {
        fx_chain.push(',');
        fx_chain.push_str(&cb_filter);
    }
    if adj.gaussian_blur_sigma.is_finite() && adj.gaussian_blur_sigma > 0.01 {
        let safe_sigma = adj.gaussian_blur_sigma.clamp(0.0, 50.0);
        fx_chain.push_str(&format!(",gblur=sigma={safe_sigma:.2}"));
    }
    if adj.light_leak_intensity.is_finite() && adj.light_leak_intensity > 0.01 {
        let leak = adj.light_leak_intensity.clamp(0.0, 1.0);
        let (rs, gs, bs) = hex_to_colorbalance_deltas(
            adj.light_leak_color_hex.as_deref().unwrap_or("#ffb347"),
            (0.45 * leak).clamp(0.1, 0.7),
        );
        let br = (0.22 * leak).clamp(0.05, 0.45);
        let sat = (1.0 + 0.25 * leak).clamp(1.0, 2.0);
        fx_chain.push_str(&format!(
            ",eq=brightness={br:.3}:saturation={sat:.3},colorbalance=rs={rs:.3}:gs={gs:.3}:bs={bs:.3}:rh={rs:.3}"
        ));
    }
    if adj.rgb_glitch_px.is_finite() && adj.rgb_glitch_px >= 1.0 {
        let shift = (adj.rgb_glitch_px.round() as i32).clamp(1, 60);
        let vshift = (shift / 3).max(1);
        fx_chain.push_str(&format!(
            ",rgbashift=rh={shift}:bh=-{shift}:gv={vshift}:edge=smear"
        ));
    }
    if adj.vignette_intensity.is_finite() && adj.vignette_intensity > 0.01 {
        let angle = vignette_angle_for_intensity(adj.vignette_intensity);
        fx_chain.push_str(&format!(
            ",format=rgb24,vignette=angle={angle:.4}:dither=0,format=rgba"
        ));
    }
    if adj.flash_intensity.is_finite() && adj.flash_intensity > 0.01 {
        let flash = adj.flash_intensity.clamp(0.0, 1.0);
        let br = (flash * 0.75).clamp(0.05, 0.90);
        fx_chain.push_str(&format!(",eq=brightness={br:.3}"));
        if let Some(ref hex) = adj.flash_color_hex {
            let norm = normalize_hex_arg(Some(hex), "#ffffff");
            if !norm.eq_ignore_ascii_case("#ffffff") {
                let (rs, gs, bs) = hex_to_colorbalance_deltas(&norm, flash * 0.35);
                fx_chain.push_str(&format!(",colorbalance=rs={rs:.3}:gs={gs:.3}:bs={bs:.3}"));
            }
        }
    }
    if let Some(style) = adj.transition_style {
        match style {
            TransitionStyle::CrossDissolve => fx_chain.push_str(",gblur=sigma=1.50"),
            TransitionStyle::DipBlack => fx_chain.push_str(",eq=brightness=-0.650"),
            TransitionStyle::WhiteFlash => fx_chain.push_str(",eq=brightness=0.550"),
            TransitionStyle::WhipZoomIn => {
                let zw = round_even_px(f64::from(width) * 1.35);
                let zh = round_even_px(f64::from(height) * 1.35);
                fx_chain.push_str(&format!(
                    ",scale={zw}:{zh}:flags=bilinear,crop={width}:{height}:(iw-{width})/2:(ih-{height})/2,gblur=sigma=8.00"
                ));
            }
            TransitionStyle::WhipZoomOut => {
                let zw = round_even_px(f64::from(width) * 1.20);
                let zh = round_even_px(f64::from(height) * 1.20);
                fx_chain.push_str(&format!(
                    ",scale={zw}:{zh}:flags=bilinear,crop={width}:{height}:(iw-{width})/2:(ih-{height})/2,gblur=sigma=6.00"
                ));
            }
            TransitionStyle::Spin => {
                fx_chain.push_str(&format!(
                    ",rotate='0.35*sin(min(1,max(0,(t-{start_sec:.3})/{dur_sec:.3}))*3.14159)':c=none,gblur=sigma=5.00"
                ));
            }
            TransitionStyle::BlurDissolve => fx_chain.push_str(",gblur=sigma=14.00"),
            TransitionStyle::LightLeak => fx_chain.push_str(
                ",eq=brightness=0.220:saturation=1.250,colorbalance=rs=0.350:gs=0.140:bs=-0.220:rh=0.350",
            ),
            TransitionStyle::GlitchRgb => {
                fx_chain.push_str(",rgbashift=rh=12:bh=-12:gv=4:edge=smear");
            }
            TransitionStyle::FilmBurn => fx_chain.push_str(
                ",eq=brightness=0.280:contrast=1.200:saturation=1.300,colorbalance=rs=0.450:gs=0.080:bs=-0.300:rh=0.450,noise=alls=5:allf=t,vignette=angle=1.100",
            ),
            TransitionStyle::AngledWipe => {
                fx_chain.push_str(",gblur=sigma=4.00,eq=brightness=0.120");
            }
        }
    }

    if let Some(a_ext) = alpha_save_lbl {
        let fx_rgb_lbl = format!("adj_{adj_idx}_fx_rgb");
        fx_chain.push_str(&format!(",format=rgba[{fx_rgb_lbl}]"));
        video_filters.push(fx_chain);
        video_filters.push(format!("[{fx_rgb_lbl}][{a_ext}]alphamerge[{fx_out_lbl}]"));
    } else {
        fx_chain.push_str(&format!("[{fx_out_lbl}]"));
        video_filters.push(fx_chain);
    }
    video_filters.push(format!(
        "[{base_lbl}][{fx_out_lbl}]overlay=x=0:y=0:enable='between(t,{start_sec:.3},{end_sec:.3})':eof_action=pass:shortest=0[{next_lbl}]"
    ));
    *current_video_label = next_lbl;
}
