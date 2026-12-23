use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum TrackKindDto {
    Video,
    AudioBgm,
    AudioAmbient,
    AudioSfx,
    Subtitle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ClipPlacementModeDto {
    Append,
    Overlay,
    Exact,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum AudioMixPresetDto {
    FullMix,
    MusicOnly,
    VoiceOnly,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum TransitionKindDto {
    CrossDissolve,
    Fade,
    DipToBlack,
    Slide,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TransitionSpecDto {
    pub kind: TransitionKindDto,
    pub duration_ms: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum TransitionStyleDto {
    CrossDissolve,
    DipBlack,
    WhiteFlash,
    WhipZoomIn,
    WhipZoomOut,
    Spin,
    BlurDissolve,
    LightLeak,
    GlitchRgb,
    FilmBurn,
    AngledWipe,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StyledTransitionSpecDto {
    pub clip_id: String,
    pub style: TransitionStyleDto,
    pub duration_ms: u32,
    #[serde(default)]
    #[specta(optional)]
    pub intensity: Option<f64>,
    #[serde(default)]
    #[specta(optional)]
    pub color_hex: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub angle_deg: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum TrimPathLineCapDto {
    #[default]
    Round,
    Butt,
    Square,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum TrimPathLineJoinDto {
    #[default]
    Round,
    Miter,
    Bevel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum TrimPathMarkerKindDto {
    None,
    #[default]
    Arrow,
    Pin,
    Circle,
    Image,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrimPathAnchorDto {
    pub x: f64,
    pub y: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub handle_in_x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub handle_in_y: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub handle_out_x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub handle_out_y: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrimPathMarkerSpecDto {
    pub kind: TrimPathMarkerKindDto,
    pub size_px: f64,
    pub color_hex: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub border_color_hex: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub image_path: Option<String>,
    pub orient_to_path: bool,
    pub rotation_offset_deg: f64,
    pub visible_at_start: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrimPathOverlayDto {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub start_ms: u32,
    pub duration_ms: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub draw_duration_ms: Option<u32>,
    pub trim_start_pct: f64,
    pub trim_end_pct: f64,
    pub easing: EasingKindDto,
    pub anchors: Vec<TrimPathAnchorDto>,
    pub closed: bool,
    pub stroke_color_hex: String,
    pub stroke_width_px: f64,
    pub line_cap: TrimPathLineCapDto,
    pub line_join: TrimPathLineJoinDto,
    pub opacity: f64,
    pub dashed: bool,
    pub dash_length_px: f64,
    pub dash_gap_px: f64,
    pub marker: TrimPathMarkerSpecDto,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ParticleKindDto {
    Rain,
    Confetti,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ParticleLayerDepthDto {
    Behind,
    Front,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ParticleDensityOverrideDto {
    pub id: String,
    pub start_ms: u32,
    pub end_ms: u32,
    pub density: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ParticleLayerDto {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub kind: ParticleKindDto,
    pub depth: ParticleLayerDepthDto,
    pub start_ms: u32,
    pub duration_ms: u32,
    pub seed: u32,
    pub density: u32,
    pub angle_deg: f64,
    pub wind_speed: f64,
    pub size_px: f64,
    pub speed: f64,
    pub opacity: f64,
    pub color_hex: String,
    #[serde(default)]
    pub density_overrides: Vec<ParticleDensityOverrideDto>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum DepthFocusModeDto {
    #[default]
    Manual,
    FollowTarget,
    FollowClip,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DepthCameraKeyframeDto {
    pub time_ms: u32,
    pub position: [f64; 3],
    pub target: [f64; 3],
    pub fov_y_deg: f64,
    pub roll_deg: f64,
    pub easing: EasingKindDto,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DepthFocusKeyframeDto {
    pub time_ms: u32,
    pub focus_distance: f64,
    pub focus_range: f64,
    pub blur_radius: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub focus_target_clip_id: Option<String>,
    pub easing: EasingKindDto,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DepthCameraSpecDto {
    pub enabled: bool,
    pub camera_position: [f64; 3],
    pub camera_target: [f64; 3],
    pub camera_fov_y_deg: f64,
    pub camera_roll_deg: f64,
    pub dof_enabled: bool,
    pub dof_focus_distance: f64,
    pub dof_focus_range: f64,
    pub dof_blur_radius: f64,
    pub dof_focus_mode: DepthFocusModeDto,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub dof_focus_target_clip_id: Option<String>,
    pub camera_keyframes: Vec<DepthCameraKeyframeDto>,
    pub focus_keyframes: Vec<DepthFocusKeyframeDto>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClipDepthPlaneSpecDto {
    pub enabled: bool,
    pub depth_z: f64,
    pub offset_x: f64,
    pub offset_y: f64,
    pub scale: f64,
    pub rotation_x_deg: f64,
    pub rotation_y_deg: f64,
    pub rotation_z_deg: f64,
    pub auto_scale_for_depth: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AdjustmentClipDto {
    pub id: String,
    pub name: String,
    pub start_ms: u32,
    pub duration_ms: u32,
    #[serde(default)]
    #[specta(optional)]
    pub enabled: Option<bool>,
    #[serde(default)]
    #[specta(optional)]
    pub color_adjustment: Option<ClipColorAdjustmentDto>,
    #[serde(default)]
    #[specta(optional)]
    pub zoom: Option<f64>,
    #[serde(default)]
    #[specta(optional)]
    pub gaussian_blur_sigma: Option<f64>,
    #[serde(default)]
    #[specta(optional)]
    pub light_leak_intensity: Option<f64>,
    #[serde(default)]
    #[specta(optional)]
    pub light_leak_color_hex: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub rgb_glitch_px: Option<f64>,
    #[serde(default)]
    #[specta(optional)]
    pub vignette_intensity: Option<f64>,
    #[serde(default)]
    #[specta(optional)]
    pub flash_intensity: Option<f64>,
    #[serde(default)]
    #[specta(optional)]
    pub flash_color_hex: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub transition_style: Option<TransitionStyleDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub target_track_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub apply_below_track_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AudioSplitEditDto {
    pub clip_id: String,
    #[serde(default)]
    #[specta(optional)]
    pub audio_lead_in_ms: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub audio_trail_out_ms: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub detached: Option<bool>,
    #[serde(default)]
    #[specta(optional)]
    pub detached_start_ms: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub detached_duration_ms: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub audio_source_path: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub audio_gain_db: Option<f64>,
    #[serde(default)]
    #[specta(optional)]
    pub fade_in_ms: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub fade_out_ms: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub muted: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SpeedRampSegmentDto {
    pub start_ms: u32,
    pub end_ms: u32,
    pub speed: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SpeedRampSpecDto {
    pub clip_id: String,
    pub segments: Vec<SpeedRampSegmentDto>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum TimelineMarkerKindDto {
    Manual,
    Beat,
    Section,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TimelineMarkerDto {
    pub id: String,
    pub time_ms: u32,
    pub label: String,
    pub color_hex: String,
    #[serde(default)]
    #[specta(optional)]
    pub kind: Option<TimelineMarkerKindDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub beat_in_bar: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub bar_number: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum KeyframePropertyDto {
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum TimelineBlendModeDto {
    #[default]
    Normal,
    Multiply,
    Screen,
    Add,
    Overlay,
    Darken,
    Lighten,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum EasingKindDto {
    Linear,
    EaseIn,
    EaseOut,
    EaseInOut,
    Hold,
    CubicBezier { x1: f64, y1: f64, x2: f64, y2: f64 },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct KeyframeSpecDto {
    pub id: String,
    pub property: KeyframePropertyDto,
    pub time_ms: u32,
    pub value: f64,
    pub easing: EasingKindDto,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum EffectKindDto {
    GaussianBlur,
    Glow,
    DropShadow,
    Border,
    Vignette,
    Speed,
    ChromaKey,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EffectSpecDto {
    pub id: String,
    pub kind: EffectKindDto,
    pub enabled: bool,
    pub intensity: f64,
    pub color_hex: Option<String>,
    pub secondary: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SubtitlePositionDto {
    Top,
    Center,
    Bottom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SubtitleAnimationDto {
    None,
    Fade,
    SlideUp,
    Pop,
    Typewriter,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleStyleDto {
    pub font_family: String,
    pub font_size: u32,
    pub font_weight: u16,
    pub color_hex: String,
    pub outline_color_hex: String,
    pub outline_width: f64,
    pub background_hex: String,
    pub background_opacity: f64,
    pub position: SubtitlePositionDto,
    pub offset_x: f64,
    pub offset_y: f64,
    pub letter_spacing: f64,
    pub animation: SubtitleAnimationDto,
    #[serde(default)]
    #[specta(optional)]
    pub typewriter_reveal_ms: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum KaraokeModeDto {
    #[default]
    Off,
    Word,
    Char,
    Sweep,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct KaraokeSubtitleSpecDto {
    #[serde(default)]
    #[specta(optional)]
    pub preset_id: Option<String>,
    pub karaoke_mode: KaraokeModeDto,
    pub active_highlight_color: String,
    pub active_pill_color: String,
    pub active_pill_opacity: f64,
    pub active_scale: f64,
    #[serde(default)]
    #[specta(optional)]
    pub active_glow_color: Option<String>,
    pub passed_color: String,
    pub unreached_opacity: f64,
    pub font_weight: u16,
    pub letter_spacing_em: f64,
    #[serde(default)]
    #[specta(optional)]
    pub box_border_color: Option<String>,
    pub box_border_radius_px: u32,
    #[serde(default)]
    #[specta(optional)]
    pub custom_token_weights: Option<Vec<f64>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleCueDto {
    pub id: String,
    pub start_ms: u32,
    pub end_ms: u32,
    pub text: String,
    pub style: SubtitleStyleDto,
    #[serde(default)]
    #[specta(optional)]
    pub karaoke: Option<KaraokeSubtitleSpecDto>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClipTransformDto {
    pub crop_x: f64,
    pub crop_y: f64,
    pub crop_width: f64,
    pub crop_height: f64,
    pub zoom: f64,
    pub pan_x: f64,
    pub pan_y: f64,
    pub rotation_deg: f64,
    pub opacity: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClipColorAdjustmentDto {
    pub exposure: f64,
    pub contrast: f64,
    pub highlights: f64,
    pub shadows: f64,
    pub saturation: f64,
    pub temperature: f64,
    pub tint: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum AudioVolumeInterpolationDto {
    #[default]
    Linear,
    Smooth,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AudioVolumeKeyframeDto {
    pub time_ms: u32,
    pub gain_db: f64,
    #[serde(default)]
    #[specta(optional)]
    pub interpolation: Option<AudioVolumeInterpolationDto>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AudioEqSpecDto {
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub low_cut_hz: Option<f64>,
    pub low_gain_db: f64,
    pub mid_gain_db: f64,
    pub high_gain_db: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AudioCompressorSpecDto {
    pub enabled: bool,
    pub threshold_db: f64,
    pub ratio: f64,
    pub attack_ms: f64,
    pub release_ms: f64,
    pub makeup_gain_db: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AudioNoiseReductionSpecDto {
    pub enabled: bool,
    pub strength: f64,
    pub floor_db: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AudioReverbSpecDto {
    pub enabled: bool,
    pub preset: String,
    pub wet_mix: f32,
    pub decay_sec: f32,
    pub damping: f32,
    pub pre_delay_ms: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AudioEchoSpecDto {
    pub enabled: bool,
    pub delay_ms: f32,
    pub feedback: f32,
    pub wet_mix: f32,
    pub ping_pong: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AudioPanKeyframeDto {
    pub offset_ms: u32,
    pub pan: f32,
    #[serde(default)]
    #[specta(optional)]
    pub easing: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClipAudioDspSpecDto {
    #[serde(default)]
    pub volume_keyframes: Vec<AudioVolumeKeyframeDto>,
    pub eq: AudioEqSpecDto,
    pub compressor: AudioCompressorSpecDto,
    pub noise_reduction: AudioNoiseReductionSpecDto,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub reverb: Option<AudioReverbSpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub echo: Option<AudioEchoSpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub pan_keyframes: Option<Vec<AudioPanKeyframeDto>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub pitch_semitones: Option<f32>,
    pub crossfade_in_ms: u32,
    pub crossfade_out_ms: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Model3dTransformKeyframeDto {
    pub time_ms: u32,
    pub position: [f64; 3],
    pub rotation_deg: [f64; 3],
    pub scale: [f64; 3],
    pub easing: EasingKindDto,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Model3dCameraKeyframeDto {
    pub time_ms: u32,
    pub position: [f64; 3],
    pub target: [f64; 3],
    pub fov_y_deg: f64,
    pub roll_deg: f64,
    pub easing: EasingKindDto,
    pub hold: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum Model3dEnvironmentPresetDto {
    #[default]
    None,
    StudioSoftbox,
    WarmSunset,
    CyberNeon,
    NaturalDaylight,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Model3dClipSpecDto {
    pub position: [f64; 3],
    pub rotation_deg: [f64; 3],
    pub scale: [f64; 3],
    pub camera_position: [f64; 3],
    pub camera_target: [f64; 3],
    pub camera_fov_y_deg: f64,
    pub camera_roll_deg: f64,
    pub ambient_intensity: f64,
    pub key_light_direction: [f64; 3],
    pub key_light_intensity: f64,
    pub key_light_color_hex: String,
    pub base_color_hex: String,
    pub metallic: f64,
    pub roughness: f64,
    pub supersample: u8,
    pub environment_preset: Model3dEnvironmentPresetDto,
    pub environment_intensity: f64,
    pub rim_light_intensity: f64,
    pub ground_shadow_enabled: bool,
    pub ground_shadow_opacity: f64,
    pub ground_shadow_softness: f64,
    pub dof_enabled: bool,
    pub dof_focus_distance: f64,
    pub dof_focus_range: f64,
    pub dof_blur_radius: f64,
    pub dof_auto_focus_subject: bool,
    pub transform_keyframes: Vec<Model3dTransformKeyframeDto>,
    pub camera_keyframes: Vec<Model3dCameraKeyframeDto>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
pub enum FilmGrainSizeDto {
    #[default]
    #[serde(rename = "35mm")]
    Gauge35mm,
    #[serde(rename = "16mm")]
    Gauge16mm,
    #[serde(rename = "8mm")]
    Gauge8mm,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FilmLookSpecDto {
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub preset_id: Option<String>,
    pub halation_strength: f64,
    pub halation_threshold: f64,
    pub halation_spread: f64,
    pub halation_hue_shift: f64,
    pub bloom_strength: f64,
    pub bloom_radius: f64,
    pub grain_amount: f64,
    pub grain_size: FilmGrainSizeDto,
    pub warmth: f64,
    pub shadow_fade: f64,
    pub vignette: f64,
    #[serde(default)]
    #[specta(optional)]
    pub split_tone: Option<f64>,
    #[serde(default)]
    #[specta(optional)]
    pub monochrome: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ColorNodeKindDto {
    Primary,
    HslQualifier,
    PowerWindow,
    LutFilm,
    SerialCustom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ColorNodeTopologyDto {
    #[default]
    Serial,
    Parallel,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SerialCustomGradeDeltaDto {
    pub exposure: f64,
    pub contrast: f64,
    pub saturation: f64,
    pub temperature: f64,
    pub tint: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ColorPipelineNodeDto {
    pub id: String,
    pub kind: ColorNodeKindDto,
    pub label: String,
    pub bypassed: bool,
    pub removable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub grade_delta: Option<SerialCustomGradeDeltaDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub role_hint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ColorNodeGraphSpecDto {
    pub version: u32,
    pub topology: ColorNodeTopologyDto,
    pub nodes: Vec<ColorPipelineNodeDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub selected_node_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub active_template_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HslQualifierGradeDto {
    pub hue_shift_deg: f64,
    pub saturation: f64,
    pub exposure: f64,
    pub temperature: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HslQualifierSpecDto {
    pub enabled: bool,
    pub hue_center_deg: f64,
    pub hue_width_deg: f64,
    pub hue_softness_deg: f64,
    pub sat_min: f64,
    pub sat_max: f64,
    pub sat_softness: f64,
    pub lum_min: f64,
    pub lum_max: f64,
    pub lum_softness: f64,
    pub invert: bool,
    pub show_matte_overlay: bool,
    pub grade: HslQualifierGradeDto,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ColorCurvePointDto {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ColorCurvesSpecDto {
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub preset_id: Option<String>,
    #[serde(rename = "hue_vs_hue")]
    pub hue_vs_hue: Vec<ColorCurvePointDto>,
    #[serde(rename = "hue_vs_sat")]
    pub hue_vs_sat: Vec<ColorCurvePointDto>,
    #[serde(rename = "hue_vs_lum")]
    pub hue_vs_lum: Vec<ColorCurvePointDto>,
    #[serde(rename = "lum_vs_sat")]
    pub lum_vs_sat: Vec<ColorCurvePointDto>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum PowerWindowShapeDto {
    #[default]
    Oval,
    Rectangle,
    Linear,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PowerWindowGradeDto {
    pub exposure: f64,
    pub contrast: f64,
    pub saturation: f64,
    pub temperature: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PowerWindowSpecDto {
    pub enabled: bool,
    pub shape: PowerWindowShapeDto,
    pub center_x: f64,
    pub center_y: f64,
    pub radius_x: f64,
    pub radius_y: f64,
    pub rotation_deg: f64,
    pub feather: f64,
    pub invert: bool,
    pub show_mask_overlay: bool,
    pub grade: PowerWindowGradeDto,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClipLutSpecDto {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub selected_lut_id: Option<String>,
    pub intensity: f64,
    pub bypassed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CustomLutEntryDto {
    pub id: String,
    pub title: String,
    pub cube_text: String,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClipAdvancedColorSpecDto {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub film_look: Option<FilmLookSpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub node_graph: Option<ColorNodeGraphSpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub hsl_qualifier: Option<HslQualifierSpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub color_curves: Option<ColorCurvesSpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub power_window: Option<PowerWindowSpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub lut: Option<ClipLutSpecDto>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TimelineClipDto {
    pub id: String,
    pub name: String,
    pub source_path: String,
    pub start_ms: u32,
    pub duration_ms: u32,
    pub source_in_ms: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub start_frame: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub duration_frames: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub source_in_frame: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub source_fps_num: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub source_fps_den: Option<u32>,
    pub transform: ClipTransformDto,
    pub adjustment: ClipColorAdjustmentDto,
    pub transition_in: Option<TransitionSpecDto>,
    #[serde(default)]
    pub keyframes: Vec<KeyframeSpecDto>,
    #[serde(default)]
    pub effects: Vec<EffectSpecDto>,
    pub volume_db: f64,
    #[serde(default)]
    #[specta(optional)]
    pub audio_gain_db: Option<f64>,
    #[serde(default)]
    #[specta(optional)]
    pub fade_in_ms: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub fade_out_ms: Option<u32>,
    pub muted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub blend_mode: Option<TimelineBlendModeDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub audio_dsp: Option<ClipAudioDspSpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub model3d: Option<Model3dClipSpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub advanced_color: Option<ClipAdvancedColorSpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub keyer: Option<ClipKeyerSpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub motion_tracking: Option<ClipMotionTrackingSpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub compound_clip_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub scene_setting_refs: Option<ClipSceneSettingRefsDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub image_sequence: Option<ImageSequenceClipSpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub anchor_x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub anchor_y: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub parent_clip_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ImageSequenceGapPolicyDto {
    #[default]
    LeaveBlank,
    HoldPrevious,
    SubstitutePath,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImageSequenceFrameEntryDto {
    pub number: u32,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImageSequenceClipSpecDto {
    pub prefix: String,
    pub pad_width: u32,
    pub start_number: u32,
    pub end_number: u32,
    pub total_slots: u32,
    pub frames: Vec<ImageSequenceFrameEntryDto>,
    #[serde(default)]
    pub missing_indices: Vec<u32>,
    pub gap_policy: ImageSequenceGapPolicyDto,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub substitute_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClipSceneSettingRefsDto {
    #[serde(default)]
    pub character_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub location_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub costume_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub setting_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub costume_override: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CompoundInstanceMetaDto {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub usage_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub episode_label: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CompoundClipDefinitionDto {
    pub id: String,
    pub name: String,
    pub duration_ms: u32,
    pub tracks: Vec<TimelineTrackDto>,
    pub revision: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum KeyerModeDto {
    Chroma,
    Luma,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum LumaKeyModeDto {
    Black,
    White,
    Band,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClipKeyerSpecDto {
    pub enabled: bool,
    pub mode: KeyerModeDto,
    pub key_color: [u8; 3],
    pub similarity: f64,
    pub smoothness: f64,
    pub spill_suppression: f64,
    pub luma_mode: LumaKeyModeDto,
    pub luma_min: f64,
    pub luma_max: f64,
    pub luma_softness: f64,
    pub invert: bool,
    pub edge_choke: f64,
    pub edge_feather: f64,
    pub bypassed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DuckingRuleDto {
    pub id: String,
    pub trigger_track_id: String,
    pub target_track_id: String,
    pub attenuation_db: f64,
    pub attack_ms: u32,
    pub release_ms: u32,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TimelineTrackDto {
    pub id: String,
    pub name: String,
    pub kind: TrackKindDto,
    pub muted: bool,
    pub solo: bool,
    pub visible: bool,
    pub volume_db: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub gain_db: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub pan: Option<f64>,
    pub clips: Vec<TimelineClipDto>,
    pub subtitle_cues: Vec<SubtitleCueDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub default_subtitle_style: Option<SubtitleStyleDto>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TimelineSnapshotDto {
    pub project_id: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub fps_num: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub fps_den: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub drop_frame_timecode: Option<bool>,
    pub total_duration_ms: u32,
    pub active_mix_preset: AudioMixPresetDto,
    pub audible_track_ids: Vec<String>,
    pub tracks: Vec<TimelineTrackDto>,
    pub ducking_rules: Vec<DuckingRuleDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub adjustment_clips: Option<Vec<AdjustmentClipDto>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub trim_paths: Option<Vec<TrimPathOverlayDto>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub particle_layers: Option<Vec<ParticleLayerDto>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub depth_camera: Option<DepthCameraSpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub clip_depth_planes: Option<BTreeMap<String, ClipDepthPlaneSpecDto>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub audio_split_edits: Option<Vec<AudioSplitEditDto>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub speed_ramps: Option<Vec<SpeedRampSpecDto>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub styled_transitions: Option<Vec<StyledTransitionSpecDto>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub markers: Option<Vec<TimelineMarkerDto>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub custom_luts: Option<Vec<CustomLutEntryDto>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub default_karaoke_subtitle: Option<KaraokeSubtitleSpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub track_voice_cleanup: Option<BTreeMap<String, VoiceCleanupSpecDto>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub compound_definitions: Option<BTreeMap<String, CompoundClipDefinitionDto>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub compound_instance_metadata: Option<BTreeMap<String, CompoundInstanceMetaDto>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub clip_track_mattes: Option<BTreeMap<String, ClipTrackMatteSpecDto>>,
    pub revision: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AddTrackInput {
    pub project_id: String,
    pub id: String,
    pub name: String,
    pub kind: TrackKindDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetTrackStateInput {
    pub project_id: String,
    pub track_id: String,
    pub muted: Option<bool>,
    pub solo: Option<bool>,
    pub visible: Option<bool>,
    pub volume_db: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetTrackAudioMixInput {
    pub project_id: String,
    pub track_id: String,
    pub gain_db: f64,
    pub pan: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetClipAudioMixInput {
    pub project_id: String,
    pub clip_id: String,
    pub audio_gain_db: f64,
    pub fade_in_ms: u32,
    pub fade_out_ms: u32,
    #[serde(default)]
    #[specta(optional)]
    pub volume_keyframes: Option<Vec<AudioVolumeKeyframeDto>>,
    #[serde(default)]
    #[specta(optional)]
    pub eq: Option<AudioEqSpecDto>,
    #[serde(default)]
    #[specta(optional)]
    pub compressor: Option<AudioCompressorSpecDto>,
    #[serde(default)]
    #[specta(optional)]
    pub noise_reduction: Option<AudioNoiseReductionSpecDto>,
    #[serde(default)]
    #[specta(optional)]
    pub reverb: Option<AudioReverbSpecDto>,
    #[serde(default)]
    #[specta(optional)]
    pub echo: Option<AudioEchoSpecDto>,
    #[serde(default)]
    #[specta(optional)]
    pub pan_keyframes: Option<Vec<AudioPanKeyframeDto>>,
    #[serde(default)]
    #[specta(optional)]
    pub pitch_semitones: Option<f32>,
    #[serde(default)]
    #[specta(optional)]
    pub crossfade_in_ms: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub crossfade_out_ms: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AddClipInput {
    pub project_id: String,
    pub track_id: String,
    pub clip: TimelineClipDto,
    #[serde(default)]
    pub placement_mode: Option<ClipPlacementModeDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppendMediaClipItemDto {
    pub asset_id: Option<String>,
    pub source_path: Option<String>,
    pub name: Option<String>,
    pub duration_ms: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppendMediaClipsInput {
    pub project_id: String,
    pub track_id: Option<String>,
    pub items: Vec<AppendMediaClipItemDto>,
    #[serde(default)]
    pub placement_mode: Option<ClipPlacementModeDto>,
    pub start_ms: Option<u32>,
    pub default_image_duration_ms: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MoveTimelineClipInput {
    pub project_id: String,
    pub from_track_id: String,
    pub clip_id: String,
    pub to_track_id: String,
    pub target_start_ms: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub target_start_frame: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrimTimelineClipInput {
    pub project_id: String,
    pub track_id: String,
    pub clip_id: String,
    pub start_ms: Option<u32>,
    pub duration_ms: Option<u32>,
    pub source_in_ms: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub start_frame: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub duration_frames: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub source_in_frame: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SplitTimelineClipInput {
    pub project_id: String,
    pub track_id: String,
    pub clip_id: String,
    pub split_at_ms: u32,
    pub right_clip_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SplitTimelineClipResultDto {
    pub timeline: TimelineSnapshotDto,
    pub right_clip_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoveTimelineClipInput {
    pub project_id: String,
    pub track_id: String,
    pub clip_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateClipTransformInput {
    pub project_id: String,
    pub track_id: String,
    pub clip_id: String,
    pub transform: ClipTransformDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateClipAdjustmentInput {
    pub project_id: String,
    pub track_id: String,
    pub clip_id: String,
    pub adjustment: ClipColorAdjustmentDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetTransitionInput {
    pub project_id: String,
    pub track_id: String,
    pub clip_id: String,
    pub transition: Option<TransitionSpecDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetClipBlendModeInput {
    pub project_id: String,
    pub clip_id: String,
    pub blend_mode: TimelineBlendModeDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetClipAnchorInput {
    pub project_id: String,
    pub clip_id: String,
    pub anchor_x: f64,
    pub anchor_y: f64,
    #[serde(default)]
    #[specta(optional)]
    pub preserve_visual_position: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub at_time_ms: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetClipParentInput {
    pub project_id: String,
    pub clip_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub parent_clip_id: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub preserve_visual_pose: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub at_time_ms: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpsertClipKeyframeInput {
    pub project_id: String,
    pub track_id: String,
    pub clip_id: String,
    pub keyframe: KeyframeSpecDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateClipKeyframeInput {
    pub project_id: String,
    pub track_id: String,
    pub clip_id: String,
    pub keyframe_id: String,
    #[serde(default)]
    #[specta(optional)]
    pub time_ms: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub value: Option<f64>,
    #[serde(default)]
    #[specta(optional)]
    pub easing: Option<EasingKindDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoveClipKeyframeInput {
    pub project_id: String,
    pub track_id: String,
    pub clip_id: String,
    pub keyframe_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AddClipEffectInput {
    pub project_id: String,
    pub track_id: String,
    pub clip_id: String,
    pub effect: EffectSpecDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoveClipEffectInput {
    pub project_id: String,
    pub track_id: String,
    pub clip_id: String,
    pub effect_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpsertDuckingRuleInput {
    pub project_id: String,
    pub rule: DuckingRuleDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetAudioMixPresetInput {
    pub project_id: String,
    pub preset: AudioMixPresetDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpsertSubtitleCueInput {
    pub project_id: String,
    pub track_id: String,
    pub cue: SubtitleCueDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoveSubtitleCueInput {
    pub project_id: String,
    pub track_id: String,
    pub cue_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportSubtitlesSrtInput {
    pub project_id: String,
    pub track_id: String,
    pub raw_srt: String,
    pub replace_existing: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportSubtitlesSrtInput {
    pub project_id: String,
    pub track_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum TimelineInterchangeFormatDto {
    Edl,
    Fcpxml,
}

fn default_interchange_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportTimelineInterchangeInput {
    pub project_id: String,
    pub format: TimelineInterchangeFormatDto,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub title: Option<String>,
    #[serde(default = "default_interchange_true")]
    pub include_audio: bool,
    #[serde(default = "default_interchange_true")]
    pub include_markers: bool,
    #[serde(default)]
    pub start_timecode_frame: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportTimelineInterchangeInput {
    pub project_id: String,
    pub format: TimelineInterchangeFormatDto,
    pub content: String,
    #[serde(default)]
    pub replace_existing: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub fps_num: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub fps_den: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub drop_frame: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InterchangeSummaryDto {
    pub format: TimelineInterchangeFormatDto,
    pub title: String,
    pub fps_num: u32,
    pub fps_den: u32,
    pub drop_frame: bool,
    pub video_track_count: u32,
    pub audio_track_count: u32,
    pub clip_count: u32,
    pub marker_count: u32,
    pub transition_count: u32,
    pub speed_modified_count: u32,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportTimelineInterchangeResultDto {
    pub content: String,
    pub summary: InterchangeSummaryDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportTimelineInterchangeResultDto {
    pub timeline: TimelineSnapshotDto,
    pub summary: InterchangeSummaryDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RenderTimelineFrameInput {
    pub project_id: String,
    pub time_ms: u32,
    pub max_width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub frame_index: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TimelineFrameMetaDto {
    pub project_id: String,
    pub revision: u32,
    pub time_ms: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub frame_index: Option<u32>,
    pub width: u32,
    pub height: u32,
    pub mime_type: String,
    pub media_uri: String,
    pub byte_size: u32,
    pub active_clip_ids: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum VideoAspectReframeModeDto {
    CoverCrop,
    BlurFill,
    ContainLetterbox,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VideoVariantTargetSpecDto {
    pub id: String,
    pub label: String,
    pub width: u32,
    pub height: u32,
    pub reframe_mode: VideoAspectReframeModeDto,
    pub output_suffix: String,
    pub subtitle_safe_reflow: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportTimelineVideoVariantsInput {
    pub project_id: String,
    pub output_dir: String,
    pub base_name: String,
    pub fps: u32,
    pub mix_preset: AudioMixPresetDto,
    pub include_subtitles: bool,
    pub variants: Vec<VideoVariantTargetSpecDto>,
    #[serde(default)]
    #[specta(optional)]
    pub range_start_ms: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub range_end_ms: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub quality_preset: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub video_bitrate_kbps: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub loudness_target_lufs: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportedVideoVariantResultDto {
    pub variant_id: String,
    pub label: String,
    pub width: u32,
    pub height: u32,
    pub output_path: String,
    pub duration_ms: u32,
    pub file_size_bytes: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportVideoInput {
    pub project_id: String,
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub mix_preset: AudioMixPresetDto,
    pub include_subtitles: bool,
    #[serde(default)]
    #[specta(optional)]
    pub range_start_ms: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub range_end_ms: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub quality_preset: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub video_bitrate_kbps: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub loudness_target_lufs: Option<f64>,
    #[serde(default)]
    #[specta(optional)]
    pub reframe_mode: Option<VideoAspectReframeModeDto>,
    #[serde(default)]
    #[specta(optional)]
    pub subtitle_safe_reflow: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgressEventDto {
    pub project_id: String,
    pub percent: u8,
    pub stage: String,
    pub eta_seconds: Option<f64>,
    pub out_time_ms: u32,
    pub total_duration_ms: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportVideoResultDto {
    pub output_path: String,
    pub mix_preset: AudioMixPresetDto,
    pub duration_ms: u32,
    pub audible_track_ids: Vec<String>,
    pub ffmpeg_filter_summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpsertAdjustmentClipInput {
    pub project_id: String,
    pub adjustment: AdjustmentClipDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoveAdjustmentClipInput {
    pub project_id: String,
    pub adjustment_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpsertTrimPathInput {
    pub project_id: String,
    pub trim_path: TrimPathOverlayDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoveTrimPathInput {
    pub project_id: String,
    pub trim_path_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpsertParticleLayerInput {
    pub project_id: String,
    pub particle_layer: ParticleLayerDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoveParticleLayerInput {
    pub project_id: String,
    pub particle_layer_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetDepthCameraInput {
    pub project_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub depth_camera: Option<DepthCameraSpecDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetClipDepthPlaneInput {
    pub project_id: String,
    pub clip_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub depth_plane: Option<ClipDepthPlaneSpecDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetAudioSplitEditInput {
    pub project_id: String,
    pub edit: AudioSplitEditDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoveAudioSplitEditInput {
    pub project_id: String,
    pub clip_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetClipSpeedRampInput {
    pub project_id: String,
    pub ramp: SpeedRampSpecDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoveClipSpeedRampInput {
    pub project_id: String,
    pub clip_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetStyledTransitionInput {
    pub project_id: String,
    pub transition: StyledTransitionSpecDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoveStyledTransitionInput {
    pub project_id: String,
    pub clip_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AddTimelineMarkerInput {
    pub project_id: String,
    pub marker: TimelineMarkerDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoveTimelineMarkerInput {
    pub project_id: String,
    pub marker_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SnapToNearestMarkerInput {
    pub project_id: String,
    pub time_ms: u32,
    pub tolerance_ms: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SnapToNearestMarkerResultDto {
    pub snapped_time_ms: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DetectAudioBeatsInput {
    pub project_id: String,
    #[serde(alias = "audioPath", alias = "audio_path")]
    pub source_path: String,
    #[serde(default)]
    #[specta(optional)]
    pub timeline_offset_ms: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub source_in_ms: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub max_duration_ms: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub min_beat_interval_ms: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub sensitivity: Option<f64>,
    #[serde(default)]
    #[specta(optional)]
    pub marker_color_hex: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub replace_existing_beats: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DetectAudioBeatsResultDto {
    pub source_path: String,
    pub estimated_bpm: f64,
    pub beat_times_ms: Vec<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub downbeat_times_ms: Option<Vec<u32>>,
    #[serde(default)]
    #[specta(optional)]
    pub beat_positions_in_bar: Option<Vec<u8>>,
    #[serde(default)]
    #[specta(optional)]
    pub bar_numbers: Option<Vec<u32>>,
    pub analyzed_duration_ms: u32,
    pub timeline: TimelineSnapshotDto,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum PreviewCacheSegmentStateDto {
    Pending,
    Rendering,
    Ready,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PreviewCacheSegmentStatusDto {
    pub index: u32,
    pub start_ms: u32,
    pub end_ms: u32,
    pub hash: String,
    pub state: PreviewCacheSegmentStateDto,
    #[serde(default)]
    #[specta(optional)]
    pub media_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PreviewCachePlanDto {
    pub project_id: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub segment_duration_ms: u32,
    pub total_duration_ms: u32,
    pub ready_count: u32,
    pub total_count: u32,
    pub segments: Vec<PreviewCacheSegmentStatusDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InspectPreviewCacheInput {
    pub project_id: String,
    #[serde(default)]
    #[specta(optional)]
    pub preview_scale: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PreparePreviewCacheInput {
    pub project_id: String,
    #[serde(default)]
    #[specta(optional)]
    pub preview_scale: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub priority_ms: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CancelPreviewCacheInput {
    pub project_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetClipAdvancedColorInput {
    pub project_id: String,
    pub clip_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub advanced_color: Option<ClipAdvancedColorSpecDto>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum TrackMatteModeDto {
    Alpha,
    AlphaInverted,
    Luma,
    LumaInverted,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClipTrackMatteSpecDto {
    pub matte_clip_id: String,
    pub mode: TrackMatteModeDto,
    pub hide_matte_source: bool,
    pub feather_px: f64,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetClipTrackMatteInput {
    pub project_id: String,
    pub clip_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub track_matte: Option<ClipTrackMatteSpecDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetClipKeyerInput {
    pub project_id: String,
    pub clip_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub keyer: Option<ClipKeyerSpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub motion_tracking: Option<ClipMotionTrackingSpecDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpsertCustomLutInput {
    pub project_id: String,
    pub entry: CustomLutEntryDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DeleteCustomLutInput {
    pub project_id: String,
    pub lut_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetSubtitleKaraokeInput {
    pub project_id: String,
    pub track_id: String,
    pub cue_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub karaoke: Option<KaraokeSubtitleSpecDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetDefaultKaraokeSubtitleInput {
    pub project_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub karaoke: Option<KaraokeSubtitleSpecDto>,
    #[serde(default)]
    #[specta(optional)]
    pub apply_to_existing_cues: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
pub enum HumRemovalModeDto {
    #[default]
    #[serde(rename = "off")]
    Off,
    #[serde(rename = "50hz_east_jp")]
    EastJp50Hz,
    #[serde(rename = "60hz_west_jp")]
    WestJp60Hz,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VoiceCleanupSpecDto {
    pub enabled: bool,
    pub preset_id: String,
    pub voice_isolation_pct: f64,
    pub rumble_cut_hz: u32,
    pub de_esser_reduction_db: f64,
    pub de_esser_freq_hz: u32,
    pub hum_removal_mode: HumRemovalModeDto,
    pub clarity_boost_db: f64,
    #[serde(default)]
    pub bypassed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetTrackVoiceCleanupInput {
    pub project_id: String,
    pub track_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub voice_cleanup: Option<VoiceCleanupSpecDto>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum StabilizationModeDto {
    Perspective,
    Translation,
    CameraLock,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum StabilizationSmoothingKernelDto {
    Gaussian,
    MovingAverage,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum TrackingFollowTargetKindDto {
    Caption,
    MosaicBlur,
    StickerImage,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CameraMotionSampleSpecDto {
    pub frame_index: u32,
    pub time_ms: f64,
    pub x: f64,
    pub y: f64,
    #[serde(default)]
    pub rotation_deg: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClipStabilizationSpecDto {
    pub enabled: bool,
    pub mode: StabilizationModeDto,
    pub smoothing_kernel: StabilizationSmoothingKernelDto,
    pub strength: f64,
    pub camera_lock: bool,
    pub auto_crop: bool,
    pub max_zoom: f64,
    pub ref_width: u32,
    pub ref_height: u32,
    #[serde(default)]
    pub samples: Vec<CameraMotionSampleSpecDto>,
    pub applied_zoom: f64,
    pub required_zoom: f64,
    #[serde(default)]
    pub bypassed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackingRegionSpecDto {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackPointSpecDto {
    pub frame_index: u32,
    pub time_ms: f64,
    pub x: f64,
    pub y: f64,
    pub center_x: f64,
    pub center_y: f64,
    pub dx: f64,
    pub dy: f64,
    pub confidence: f64,
    #[serde(default)]
    pub lost: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MotionTrackAttachmentSpecDto {
    pub target_kind: TrackingFollowTargetKindDto,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub target_clip_id: Option<String>,
    pub offset_x: f64,
    pub offset_y: f64,
    pub scale_multiplier: f64,
    pub blur_radius_px: f64,
    pub mosaic_block_px: u32,
    pub lock_x: bool,
    pub lock_y: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum MotionTrackOverrideModeDto {
    #[default]
    RelativeOffset,
    AbsoluteOffset,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MotionTrackOverrideKeyframeSpecDto {
    pub time_ms: f64,
    pub offset_x: f64,
    pub offset_y: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MotionTrackManualOverrideSpecDto {
    pub id: String,
    pub start_ms: f64,
    pub end_ms: f64,
    pub offset_x: f64,
    pub offset_y: f64,
    #[serde(default)]
    #[specta(optional)]
    pub mode: MotionTrackOverrideModeDto,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[specta(optional)]
    pub keyframes: Vec<MotionTrackOverrideKeyframeSpecDto>,
    #[serde(default)]
    #[specta(optional)]
    pub feather_ms: f64,
    #[serde(default = "default_override_enabled")]
    #[specta(optional)]
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    #[specta(optional)]
    pub label: String,
}

fn default_override_enabled() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClipMotionTrackSpecDto {
    pub enabled: bool,
    pub region: TrackingRegionSpecDto,
    pub ref_width: u32,
    pub ref_height: u32,
    #[serde(default)]
    pub points: Vec<TrackPointSpecDto>,
    pub attachment: MotionTrackAttachmentSpecDto,
    #[serde(default)]
    pub bypassed: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[specta(optional)]
    pub manual_overrides: Vec<MotionTrackManualOverrideSpecDto>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MotionTrackPinSpecDto {
    pub source_clip_id: String,
    pub offset_x: f64,
    pub offset_y: f64,
    pub lock_x: bool,
    pub lock_y: bool,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClipMotionTrackingSpecDto {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub stabilization: Option<ClipStabilizationSpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub motion_track: Option<ClipMotionTrackSpecDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub pin: Option<MotionTrackPinSpecDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetClipMotionTrackingInput {
    pub project_id: String,
    pub clip_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub motion_tracking: Option<ClipMotionTrackingSpecDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzeClipStabilizationInput {
    pub project_id: String,
    pub clip_id: String,
    #[serde(default)]
    #[specta(optional)]
    pub mode: Option<StabilizationModeDto>,
    #[serde(default)]
    #[specta(optional)]
    pub smoothing_kernel: Option<StabilizationSmoothingKernelDto>,
    #[serde(default)]
    #[specta(optional)]
    pub strength: Option<f64>,
    #[serde(default)]
    #[specta(optional)]
    pub camera_lock: Option<bool>,
    #[serde(default)]
    #[specta(optional)]
    pub auto_crop: Option<bool>,
    #[serde(default)]
    #[specta(optional)]
    pub max_zoom: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzeClipMotionTrackInput {
    pub project_id: String,
    pub clip_id: String,
    pub region: TrackingRegionSpecDto,
    pub ref_width: u32,
    pub ref_height: u32,
    #[serde(default)]
    #[specta(optional)]
    pub search_radius: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub attachment: Option<MotionTrackAttachmentSpecDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CompoundClipSelectionRefDto {
    pub track_id: String,
    pub clip_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CreateCompoundClipInput {
    pub project_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub compound_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub name: Option<String>,
    pub selections: Vec<CompoundClipSelectionRefDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CreateCompoundClipResultDto {
    pub timeline: TimelineSnapshotDto,
    pub compound_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCompoundNestedClipInput {
    pub project_id: String,
    pub compound_id: String,
    pub track_id: String,
    pub clip_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub source_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub start_ms: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub duration_ms: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub source_in_ms: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub transform: Option<ClipTransformDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub adjustment: Option<ClipColorAdjustmentDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub muted: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub volume_db: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub audio_gain_db: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub scene_setting_refs: Option<ClipSceneSettingRefsDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DecomposeCompoundClipInput {
    pub project_id: String,
    pub track_id: String,
    pub clip_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DecomposeCompoundClipResultDto {
    pub timeline: TimelineSnapshotDto,
    pub restored_clips: Vec<CompoundClipSelectionRefDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetClipSceneSettingsInput {
    pub project_id: String,
    pub clip_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub scene_setting_refs: Option<ClipSceneSettingRefsDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlaceCompoundClipReferenceInput {
    pub project_id: String,
    pub compound_id: String,
    pub target_track_id: String,
    pub start_ms: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub clip_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub usage_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub episode_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub scene_setting_refs: Option<ClipSceneSettingRefsDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlaceCompoundClipReferenceResultDto {
    pub timeline: TimelineSnapshotDto,
    pub clip_id: String,
    pub compound_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateCompoundClipIndependentInput {
    pub project_id: String,
    pub source_compound_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub source_clip_id: Option<String>,
    pub target_track_id: String,
    pub start_ms: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub new_compound_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub new_clip_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub usage_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub episode_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub scene_setting_refs_override: Option<ClipSceneSettingRefsDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateCompoundClipIndependentResultDto {
    pub timeline: TimelineSnapshotDto,
    pub compound_id: String,
    pub clip_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UnlinkCompoundClipInstanceInput {
    pub project_id: String,
    pub track_id: String,
    pub clip_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub new_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UnlinkCompoundClipInstanceResultDto {
    pub timeline: TimelineSnapshotDto,
    pub compound_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpsertCompoundNestedSubtitleCueInput {
    pub project_id: String,
    pub compound_id: String,
    pub track_id: String,
    pub cue: SubtitleCueDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetCompoundInstanceMetadataInput {
    pub project_id: String,
    pub clip_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub meta: Option<CompoundInstanceMetaDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportImageSequenceClipInput {
    pub project_id: String,
    pub track_id: String,
    pub clip_id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub dir_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub paths: Option<Vec<String>>,
    #[serde(default)]
    #[specta(optional)]
    pub gap_policy: Option<ImageSequenceGapPolicyDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub substitute_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub start_frame: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub placement_mode: Option<ClipPlacementModeDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub transform: Option<ClipTransformDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetClipImageSequenceGapPolicyInput {
    pub project_id: String,
    pub clip_id: String,
    pub gap_policy: ImageSequenceGapPolicyDto,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub substitute_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceClipImageSequenceFrameInput {
    pub project_id: String,
    pub clip_id: String,
    pub frame_number: u32,
    pub new_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportTimelinePngSequenceInput {
    pub project_id: String,
    pub output_dir: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub prefix: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub start_number: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub pad_width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub start_frame: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub end_frame: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub transparent_background: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub background_hex: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PngSequenceExportOutcomeDto {
    pub output_dir: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub start_number: u32,
    pub frame_count: u32,
    pub exported_paths: Vec<String>,
}
