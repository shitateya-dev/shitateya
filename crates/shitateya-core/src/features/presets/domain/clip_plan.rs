use serde::{Deserialize, Serialize};

use super::{
    validate_color_hex, CreativePreset, CubicBezierCurve, PresetCategory, PresetColorTemplate,
    PresetEffectTemplate, PresetError, PresetMaskShape, PresetMaskTemplate,
};

const DEFAULT_TRANSITION_DURATION_MS: u32 = 500;
const MAX_CLIP_TRANSITION_DURATION_MS: u32 = 10_000;

/// Easing approximation derived from a preset's cubic Bezier curve for timeline keyframes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PresetEasingHint {
    Linear,
    EaseIn,
    EaseOut,
    EaseInOut,
}

impl PresetEasingHint {
    pub fn from_curve(curve: CubicBezierCurve) -> Self {
        if (curve.x1 - curve.y1).abs() < 1e-6 && (curve.x2 - curve.y2).abs() < 1e-6 {
            return Self::Linear;
        }
        if curve == CubicBezierCurve::EASE_IN {
            return Self::EaseIn;
        }
        if curve == CubicBezierCurve::EASE_OUT {
            return Self::EaseOut;
        }
        if curve == CubicBezierCurve::EASE_IN_OUT {
            return Self::EaseInOut;
        }
        if curve.x1 <= 0.1 && curve.x2 < 0.9 {
            Self::EaseOut
        } else if curve.x1 > 0.1 && curve.x2 >= 0.9 {
            Self::EaseIn
        } else {
            Self::EaseInOut
        }
    }
}

/// Canonical 11 styled-transition identifiers exposed by transition presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PresetTransitionStyleKey {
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

impl PresetTransitionStyleKey {
    pub fn from_preset_id(id: &str) -> Option<Self> {
        match id.trim().to_ascii_lowercase().as_str() {
            "builtin_transition_cross_dissolve" | "cross_dissolve" => Some(Self::CrossDissolve),
            "builtin_transition_dip_to_black" | "dip_black" | "dip_to_black" => {
                Some(Self::DipBlack)
            }
            "builtin_transition_white_flash" | "white_flash" => Some(Self::WhiteFlash),
            "builtin_transition_whip_zoom_in" | "whip_zoom_in" => Some(Self::WhipZoomIn),
            "builtin_transition_whip_zoom_out" | "whip_zoom_out" => Some(Self::WhipZoomOut),
            "builtin_transition_spin_rotate" | "spin" | "spin_rotate" => Some(Self::Spin),
            "builtin_transition_blur_dissolve" | "blur_dissolve" => Some(Self::BlurDissolve),
            "builtin_transition_light_leak" | "light_leak" => Some(Self::LightLeak),
            "builtin_transition_rgb_glitch" | "glitch_rgb" | "rgb_glitch" => Some(Self::GlitchRgb),
            "builtin_transition_film_burn" | "film_burn" => Some(Self::FilmBurn),
            "builtin_transition_angled_wipe" | "angled_wipe" => Some(Self::AngledWipe),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DecomposedClipTransition {
    pub style: PresetTransitionStyleKey,
    pub duration_ms: u32,
    pub intensity: f64,
    pub color_hex: Option<String>,
    pub angle_deg: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DecomposedClipKeyframe {
    pub property: String,
    pub normalized_time: f64,
    pub value: f64,
    pub easing: PresetEasingHint,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DecomposedClipCrop {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub fit_cover: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkippedPresetPart {
    pub kind: String,
    pub target: String,
    pub reason: String,
}

/// Pure preset-side decomposition describing every part of a `CreativePreset`
/// that can be translated onto a timeline clip plus any parts already known
/// to be unrepresentable on a clip.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClipPresetPlan {
    pub preset_id: String,
    pub preset_name: String,
    pub category: PresetCategory,
    pub slot_key: String,
    pub duration_ms: Option<u32>,
    pub transition: Option<DecomposedClipTransition>,
    pub color_grade: Option<PresetColorTemplate>,
    pub crop: Option<DecomposedClipCrop>,
    pub keyframes: Vec<DecomposedClipKeyframe>,
    pub effects: Vec<PresetEffectTemplate>,
    pub skipped: Vec<SkippedPresetPart>,
}

impl CreativePreset {
    /// Decomposes this preset into clip-applicable building blocks.
    ///
    /// - `SubtitleStyle` and `AudioMix` target subtitle cues or audio busses rather
    ///   than a video clip, so they are rejected explicitly.
    /// - `Transition` presets resolve to one of the 11 canonical transition styles;
    ///   their internal opacity/exposure/blur curves are expressed by the transition
    ///   itself and are not stacked onto permanent clip keyframes or effects.
    /// - Non-rectangular or inverted `crop_mask` templates are recorded in `skipped`
    ///   rather than substituted with an unrelated effect.
    pub fn decompose_for_clip(&self) -> Result<ClipPresetPlan, PresetError> {
        self.validate()?;

        match self.category {
            PresetCategory::SubtitleStyle => {
                return Err(PresetError::InvalidSpec(format!(
                    "Preset '{}' (category: subtitle_style) cannot be applied to a clip; subtitle styles target subtitle tracks",
                    self.id
                )));
            }
            PresetCategory::AudioMix => {
                return Err(PresetError::InvalidSpec(format!(
                    "Preset '{}' (category: audio_mix) cannot be applied to a clip; audio mix presets target timeline audio tracks",
                    self.id
                )));
            }
            PresetCategory::Transition => {
                let transition = decompose_transition(self)?;
                return Ok(ClipPresetPlan {
                    preset_id: self.id.clone(),
                    preset_name: self.name.clone(),
                    category: self.category,
                    slot_key: category_slot_key(self.category).to_string(),
                    duration_ms: self.duration_ms,
                    transition: Some(transition),
                    color_grade: None,
                    crop: None,
                    keyframes: Vec::new(),
                    effects: Vec::new(),
                    skipped: Vec::new(),
                });
            }
            PresetCategory::Animation
            | PresetCategory::Effect
            | PresetCategory::ColorGrade
            | PresetCategory::CropMask
            | PresetCategory::Macro => {}
        }

        let mut skipped = Vec::new();
        let crop = match &self.crop_mask {
            Some(mask) => decompose_crop_mask(mask, &mut skipped),
            None => None,
        };

        let keyframes = self
            .keyframes
            .iter()
            .map(|kf| DecomposedClipKeyframe {
                property: kf.property.clone(),
                normalized_time: kf.normalized_time,
                value: kf.value,
                easing: PresetEasingHint::from_curve(kf.curve.unwrap_or(self.curve)),
            })
            .collect();

        if self.subtitle_style.is_some() {
            skipped.push(SkippedPresetPart {
                kind: "subtitle_style".to_string(),
                target: "subtitle_style".to_string(),
                reason: "クリップには字幕スタイルを直接反映できないため未反映".to_string(),
            });
        }

        Ok(ClipPresetPlan {
            preset_id: self.id.clone(),
            preset_name: self.name.clone(),
            category: self.category,
            slot_key: category_slot_key(self.category).to_string(),
            duration_ms: self.duration_ms,
            transition: None,
            color_grade: self.color_grade.clone(),
            crop,
            keyframes,
            effects: self.effects.clone(),
            skipped,
        })
    }
}

fn category_slot_key(category: PresetCategory) -> &'static str {
    match category {
        PresetCategory::Transition => "transition",
        PresetCategory::Animation => "animation",
        PresetCategory::Effect => "effect",
        PresetCategory::ColorGrade => "color_grade",
        PresetCategory::CropMask => "crop_mask",
        PresetCategory::SubtitleStyle => "subtitle_style",
        PresetCategory::AudioMix => "audio_mix",
        PresetCategory::Macro => "macro",
    }
}

fn decompose_transition(preset: &CreativePreset) -> Result<DecomposedClipTransition, PresetError> {
    let style = resolve_transition_style(preset).ok_or_else(|| {
        PresetError::InvalidSpec(format!(
            "Transition preset '{}' does not map to a supported transition style",
            preset.id
        ))
    })?;

    let duration_ms = preset
        .duration_ms
        .unwrap_or(DEFAULT_TRANSITION_DURATION_MS)
        .clamp(1, MAX_CLIP_TRANSITION_DURATION_MS);

    let intensity = [
        "intensity",
        "blend_strength",
        "leak_intensity",
        "burn_intensity",
    ]
    .iter()
    .find_map(|key| preset.parameters.get(*key).and_then(|v| v.as_f64()))
    .unwrap_or(1.0)
    .clamp(0.0, 1.0);

    let color_hex = [
        "flash_color",
        "dip_color",
        "leak_color",
        "burn_color",
        "edge_color",
        "color_hex",
    ]
    .iter()
    .find_map(|key| preset.parameters.get(*key).and_then(|v| v.as_str()))
    .or_else(|| {
        preset
            .effects
            .iter()
            .filter(|e| e.enabled)
            .find_map(|e| e.color_hex.as_deref())
    })
    .map(str::to_string);

    if let Some(ref hex) = color_hex {
        validate_color_hex(hex, "transition.color_hex")?;
    }

    let angle_deg = ["spin_angle_deg", "angle_deg"]
        .iter()
        .find_map(|key| preset.parameters.get(*key).and_then(|v| v.as_f64()));

    if let Some(angle) = angle_deg {
        if !angle.is_finite() || !(-720.0..=720.0).contains(&angle) {
            return Err(PresetError::InvalidSpec(format!(
                "Transition preset '{}' angle_deg ({angle}) must be finite and within [-720.0, 720.0]",
                preset.id
            )));
        }
    }

    Ok(DecomposedClipTransition {
        style,
        duration_ms,
        intensity,
        color_hex,
        angle_deg,
    })
}

fn resolve_transition_style(preset: &CreativePreset) -> Option<PresetTransitionStyleKey> {
    if let Some(style) = PresetTransitionStyleKey::from_preset_id(&preset.id) {
        return Some(style);
    }
    for source_id in &preset.source_preset_ids {
        if let Some(style) = PresetTransitionStyleKey::from_preset_id(source_id) {
            return Some(style);
        }
    }
    if let Some(param) = preset
        .parameters
        .get("transition_style")
        .and_then(|v| v.as_str())
    {
        if let Some(style) = PresetTransitionStyleKey::from_preset_id(param) {
            return Some(style);
        }
    }
    for effect in &preset.effects {
        if !effect.enabled {
            continue;
        }
        match effect.kind.trim().to_ascii_lowercase().as_str() {
            "flash" => return Some(PresetTransitionStyleKey::WhiteFlash),
            "color_dip" => return Some(PresetTransitionStyleKey::DipBlack),
            "light_leak" => return Some(PresetTransitionStyleKey::LightLeak),
            "film_burn" => return Some(PresetTransitionStyleKey::FilmBurn),
            "wipe" => return Some(PresetTransitionStyleKey::AngledWipe),
            "rgb_split" => return Some(PresetTransitionStyleKey::GlitchRgb),
            _ => {}
        }
    }
    for tag in &preset.tags {
        if let Some(style) = PresetTransitionStyleKey::from_preset_id(tag) {
            return Some(style);
        }
    }
    None
}

fn decompose_crop_mask(
    mask: &PresetMaskTemplate,
    skipped: &mut Vec<SkippedPresetPart>,
) -> Option<DecomposedClipCrop> {
    if mask.invert {
        skipped.push(SkippedPresetPart {
            kind: "crop_mask".to_string(),
            target: mask_shape_key(mask.shape).to_string(),
            reason: "反転マスクはクリップの矩形切り抜きでは表せないため未反映".to_string(),
        });
        return None;
    }

    if mask.shape != PresetMaskShape::Rectangle {
        let shape_key = mask_shape_key(mask.shape);
        skipped.push(SkippedPresetPart {
            kind: "crop_mask".to_string(),
            target: shape_key.to_string(),
            reason: format!("クリップの矩形切り抜きでは '{shape_key}' 形状を表せないため未反映"),
        });
        return None;
    }

    if mask.corner_radius > 1e-4 {
        skipped.push(SkippedPresetPart {
            kind: "crop_mask_option".to_string(),
            target: "corner_radius".to_string(),
            reason: "クリップの矩形切り抜きは角丸半径に対応していないため未反映".to_string(),
        });
    }
    if mask.feather > 1e-4 {
        skipped.push(SkippedPresetPart {
            kind: "crop_mask_option".to_string(),
            target: "feather".to_string(),
            reason: "クリップの矩形切り抜きは境界のぼかし（feather）に対応していないため未反映"
                .to_string(),
        });
    }

    let x = mask.x.clamp(0.0, 1.0);
    let y = mask.y.clamp(0.0, 1.0);
    let width = mask.width.min((1.0 - x).max(0.0));
    let height = mask.height.min((1.0 - y).max(0.0));
    if width <= 0.0 || height <= 0.0 {
        skipped.push(SkippedPresetPart {
            kind: "crop_mask".to_string(),
            target: "rectangle".to_string(),
            reason: "正規範囲内に収まる正の切り抜き幅・高さが残らないため未反映".to_string(),
        });
        return None;
    }

    Some(DecomposedClipCrop {
        x,
        y,
        width,
        height,
        fit_cover: mask.fit_cover,
    })
}

fn mask_shape_key(shape: PresetMaskShape) -> &'static str {
    match shape {
        PresetMaskShape::Rectangle => "rectangle",
        PresetMaskShape::RoundedRect => "rounded_rect",
        PresetMaskShape::Circle => "circle",
        PresetMaskShape::Ellipse => "ellipse",
        PresetMaskShape::LinearGradientFade => "linear_gradient_fade",
    }
}
