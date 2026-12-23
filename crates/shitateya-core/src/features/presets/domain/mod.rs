pub mod bezier;
pub mod catalog;
pub mod clip_plan;
pub mod scene_composition;

pub use bezier::CubicBezierCurve;
pub use catalog::{builtin_presets, find_builtin_preset, is_builtin_preset_id};
pub use clip_plan::{
    ClipPresetPlan, DecomposedClipCrop, DecomposedClipKeyframe, DecomposedClipTransition,
    PresetEasingHint, PresetTransitionStyleKey, SkippedPresetPart,
};
pub use scene_composition::{
    builtin_scene_composition_presets, find_builtin_scene_preset, is_builtin_scene_preset_id,
    FilmStripEdge, SceneCompositionPreset, SceneOverlaySpec, SceneSlotSpec,
    SplitDividerOrientation,
};

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use thiserror::Error;

const MAX_PRESET_ID_LEN: usize = 128;
const MAX_PRESET_DURATION_MS: u32 = 600_000;

fn default_true() -> bool {
    true
}

fn default_font_weight() -> u16 {
    600
}

#[derive(Debug, Clone, Error, PartialEq, Eq)]
pub enum PresetError {
    #[error("Preset not found: {0}")]
    NotFound(String),
    #[error("Preset already exists: {0}")]
    AlreadyExists(String),
    #[error("Built-in preset cannot be modified or deleted: {0}")]
    BuiltinProtected(String),
    #[error("Invalid preset specification: {0}")]
    InvalidSpec(String),
    #[error("Preset storage failure: {0}")]
    Storage(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PresetCategory {
    Transition,
    Animation,
    Effect,
    ColorGrade,
    CropMask,
    SubtitleStyle,
    AudioMix,
    Macro,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PresetParamValue {
    Number {
        value: f64,
    },
    Range {
        value: f64,
        min: f64,
        max: f64,
        #[serde(default)]
        step: Option<f64>,
        #[serde(default)]
        unit: Option<String>,
    },
    ColorHex {
        value: String,
    },
    Text {
        value: String,
    },
    Bool {
        value: bool,
    },
}

impl PresetParamValue {
    pub fn number(value: f64) -> Self {
        Self::Number { value }
    }

    pub fn range(value: f64, min: f64, max: f64, step: Option<f64>, unit: Option<&str>) -> Self {
        Self::Range {
            value,
            min,
            max,
            step,
            unit: unit.map(str::to_string),
        }
    }

    pub fn color_hex(value: impl Into<String>) -> Self {
        Self::ColorHex {
            value: value.into(),
        }
    }

    pub fn text(value: impl Into<String>) -> Self {
        Self::Text {
            value: value.into(),
        }
    }

    pub fn bool(value: bool) -> Self {
        Self::Bool { value }
    }

    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Self::Number { value } | Self::Range { value, .. } => Some(*value),
            _ => None,
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Self::ColorHex { value } | Self::Text { value } => Some(value.as_str()),
            _ => None,
        }
    }

    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Self::Bool { value } => Some(*value),
            _ => None,
        }
    }

    pub fn validate(&self, key: &str) -> Result<(), PresetError> {
        if key.trim().is_empty() || key.trim() != key || key.contains('\0') {
            return Err(PresetError::InvalidSpec(
                "Preset parameter key must not be empty, padded with whitespace, or contain null characters".to_string(),
            ));
        }
        match self {
            Self::Number { value } => {
                if !value.is_finite() {
                    return Err(PresetError::InvalidSpec(format!(
                        "Parameter '{key}' must be finite"
                    )));
                }
            }
            Self::Range {
                value,
                min,
                max,
                step,
                ..
            } => {
                if !value.is_finite() || !min.is_finite() || !max.is_finite() {
                    return Err(PresetError::InvalidSpec(format!(
                        "Range parameter '{key}' bounds and value must be finite"
                    )));
                }
                if min > max {
                    return Err(PresetError::InvalidSpec(format!(
                        "Range parameter '{key}' has min ({min}) greater than max ({max})"
                    )));
                }
                if value < min || value > max {
                    return Err(PresetError::InvalidSpec(format!(
                        "Range parameter '{key}' value {value} is out of bounds [{min}, {max}]"
                    )));
                }
                if let Some(step_val) = step {
                    if !step_val.is_finite() || *step_val <= 0.0 {
                        return Err(PresetError::InvalidSpec(format!(
                            "Range parameter '{key}' step must be finite and > 0"
                        )));
                    }
                }
            }
            Self::ColorHex { value } => validate_color_hex(value, key)?,
            Self::Text { value } => {
                if value.contains('\0') {
                    return Err(PresetError::InvalidSpec(format!(
                        "Text parameter '{key}' must not contain null characters"
                    )));
                }
            }
            Self::Bool { .. } => {}
        }
        Ok(())
    }

    /// Merges an incoming override onto an existing parameter while strictly enforcing
    /// existing `Range` bounds and parameter type compatibility.
    pub fn apply_override(
        &self,
        key: &str,
        incoming: PresetParamValue,
    ) -> Result<PresetParamValue, PresetError> {
        self.validate(key)?;
        incoming.validate(key)?;
        match (self, incoming) {
            (
                Self::Range {
                    min,
                    max,
                    step,
                    unit,
                    ..
                },
                Self::Number { value },
            ) => {
                let updated = Self::Range {
                    value,
                    min: *min,
                    max: *max,
                    step: *step,
                    unit: unit.clone(),
                };
                updated.validate(key)?;
                Ok(updated)
            }
            (
                Self::Range {
                    min: base_min,
                    max: base_max,
                    step: base_step,
                    unit: base_unit,
                    ..
                },
                Self::Range {
                    value,
                    min,
                    max,
                    step,
                    unit,
                },
            ) => {
                if value < *base_min || value > *base_max {
                    return Err(PresetError::InvalidSpec(format!(
                        "Range parameter '{key}' value {value} exceeds allowed range [{base_min}, {base_max}]"
                    )));
                }
                let updated = Self::Range {
                    value,
                    min: min.max(*base_min),
                    max: max.min(*base_max),
                    step: step.or(*base_step),
                    unit: unit.or_else(|| base_unit.clone()),
                };
                updated.validate(key)?;
                Ok(updated)
            }
            (Self::Number { .. }, Self::Number { value }) => Ok(Self::Number { value }),
            (Self::Number { .. }, range @ Self::Range { .. }) => Ok(range),
            (Self::ColorHex { .. }, color @ Self::ColorHex { .. }) => Ok(color),
            (Self::Text { .. }, text @ Self::Text { .. }) => Ok(text),
            (Self::Bool { .. }, flag @ Self::Bool { .. }) => Ok(flag),
            _ => Err(PresetError::InvalidSpec(format!(
                "Parameter '{key}' override type does not match existing parameter kind"
            ))),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PresetKeyframeTemplate {
    pub property: String,
    pub normalized_time: f64,
    pub value: f64,
    #[serde(default)]
    pub curve: Option<CubicBezierCurve>,
}

impl PresetKeyframeTemplate {
    pub fn new(
        property: impl Into<String>,
        normalized_time: f64,
        value: f64,
        curve: Option<CubicBezierCurve>,
    ) -> Self {
        Self {
            property: property.into(),
            normalized_time,
            value,
            curve,
        }
    }

    pub fn validate(&self) -> Result<(), PresetError> {
        if self.property.trim().is_empty() {
            return Err(PresetError::InvalidSpec(
                "Preset keyframe property must not be empty".to_string(),
            ));
        }
        if !self.normalized_time.is_finite() || !(0.0..=1.0).contains(&self.normalized_time) {
            return Err(PresetError::InvalidSpec(format!(
                "Preset keyframe normalized_time ({}) must be within [0.0, 1.0]",
                self.normalized_time
            )));
        }
        if !self.value.is_finite() {
            return Err(PresetError::InvalidSpec(format!(
                "Preset keyframe value for '{}' must be finite",
                self.property
            )));
        }
        if let Some(curve) = &self.curve {
            curve.validate()?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PresetEffectTemplate {
    pub kind: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub intensity: f64,
    #[serde(default)]
    pub color_hex: Option<String>,
    #[serde(default)]
    pub secondary: Option<f64>,
    #[serde(default)]
    pub params: BTreeMap<String, PresetParamValue>,
}

impl PresetEffectTemplate {
    pub fn new(kind: impl Into<String>, intensity: f64) -> Self {
        Self {
            kind: kind.into(),
            enabled: true,
            intensity,
            color_hex: None,
            secondary: None,
            params: BTreeMap::new(),
        }
    }

    pub fn validate(&self) -> Result<(), PresetError> {
        if self.kind.trim().is_empty() {
            return Err(PresetError::InvalidSpec(
                "Preset effect kind must not be empty".to_string(),
            ));
        }
        if !self.intensity.is_finite() || !(0.0..=100.0).contains(&self.intensity) {
            return Err(PresetError::InvalidSpec(format!(
                "Preset effect '{}' intensity ({}) must be within [0.0, 100.0]",
                self.kind, self.intensity
            )));
        }
        if let Some(hex) = &self.color_hex {
            validate_color_hex(hex, &format!("effect.{}.color_hex", self.kind))?;
        }
        if let Some(sec) = self.secondary {
            if !sec.is_finite() || !(-360.0..=360.0).contains(&sec) {
                return Err(PresetError::InvalidSpec(format!(
                    "Preset effect '{}' secondary ({sec}) must be within [-360.0, 360.0]",
                    self.kind
                )));
            }
        }
        for (key, value) in &self.params {
            value.validate(key)?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct PresetColorTemplate {
    #[serde(default)]
    pub exposure: f64,
    #[serde(default)]
    pub contrast: f64,
    #[serde(default)]
    pub highlights: f64,
    #[serde(default)]
    pub shadows: f64,
    #[serde(default)]
    pub saturation: f64,
    #[serde(default)]
    pub temperature: f64,
    #[serde(default)]
    pub tint: f64,
}

impl PresetColorTemplate {
    pub fn validate(&self) -> Result<(), PresetError> {
        let checks = [
            ("exposure", self.exposure, -5.0, 5.0),
            ("contrast", self.contrast, -1.0, 1.0),
            ("highlights", self.highlights, -1.0, 1.0),
            ("shadows", self.shadows, -1.0, 1.0),
            ("saturation", self.saturation, -1.0, 1.0),
            ("temperature", self.temperature, -1.0, 1.0),
            ("tint", self.tint, -1.0, 1.0),
        ];
        for (name, val, min, max) in checks {
            if !val.is_finite() || val < min || val > max {
                return Err(PresetError::InvalidSpec(format!(
                    "Preset color_grade.{name} ({val}) must be within [{min}, {max}]"
                )));
            }
        }
        Ok(())
    }

    pub fn combine_clamped(&self, other: &Self) -> Self {
        Self {
            exposure: add_clamped_finite(self.exposure, other.exposure, -5.0, 5.0),
            contrast: add_clamped_finite(self.contrast, other.contrast, -1.0, 1.0),
            highlights: add_clamped_finite(self.highlights, other.highlights, -1.0, 1.0),
            shadows: add_clamped_finite(self.shadows, other.shadows, -1.0, 1.0),
            saturation: add_clamped_finite(self.saturation, other.saturation, -1.0, 1.0),
            temperature: add_clamped_finite(self.temperature, other.temperature, -1.0, 1.0),
            tint: add_clamped_finite(self.tint, other.tint, -1.0, 1.0),
        }
    }
}

#[inline]
fn finite_or(value: f64, fallback: f64) -> f64 {
    if value.is_finite() {
        value
    } else {
        fallback
    }
}

#[inline]
fn add_clamped_finite(a: f64, b: f64, min: f64, max: f64) -> f64 {
    let sum = finite_or(a, 0.0) + finite_or(b, 0.0);
    finite_or(sum, 0.0).clamp(min, max)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PresetMaskShape {
    #[default]
    Rectangle,
    RoundedRect,
    Circle,
    Ellipse,
    LinearGradientFade,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PresetMaskTemplate {
    pub shape: PresetMaskShape,
    #[serde(default)]
    pub aspect_ratio: Option<String>,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub corner_radius: f64,
    #[serde(default)]
    pub feather: f64,
    #[serde(default)]
    pub gradient_angle_deg: f64,
    #[serde(default)]
    pub invert: bool,
    #[serde(default)]
    pub fit_cover: bool,
}

impl PresetMaskTemplate {
    pub fn validate(&self) -> Result<(), PresetError> {
        if !self.x.is_finite()
            || !self.y.is_finite()
            || !self.width.is_finite()
            || !self.height.is_finite()
            || !(0.0..1.0).contains(&self.x)
            || !(0.0..1.0).contains(&self.y)
            || self.width <= 0.0
            || self.height <= 0.0
            || self.x + self.width > 1.000_1
            || self.y + self.height > 1.000_1
        {
            return Err(PresetError::InvalidSpec(
                "Preset crop_mask bounds must remain within normalized [0.0, 1.0]".to_string(),
            ));
        }
        if let Some(ref aspect_ratio) = self.aspect_ratio {
            validate_aspect_ratio(aspect_ratio)?;
        }
        if !self.corner_radius.is_finite() || !(0.0..=0.5).contains(&self.corner_radius) {
            return Err(PresetError::InvalidSpec(
                "Preset crop_mask corner_radius must be within [0.0, 0.5]".to_string(),
            ));
        }
        if !self.feather.is_finite() || !(0.0..=1.0).contains(&self.feather) {
            return Err(PresetError::InvalidSpec(
                "Preset crop_mask feather must be within [0.0, 1.0]".to_string(),
            ));
        }
        if !self.gradient_angle_deg.is_finite()
            || !(-360.0..=360.0).contains(&self.gradient_angle_deg)
        {
            return Err(PresetError::InvalidSpec(
                "Preset crop_mask gradient_angle_deg must be within [-360.0, 360.0]".to_string(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PresetSubtitleTemplate {
    pub font_family: String,
    pub font_size: u32,
    #[serde(default = "default_font_weight")]
    pub font_weight: u16,
    pub color_hex: String,
    pub outline_color_hex: String,
    pub outline_width: f64,
    pub background_hex: String,
    pub background_opacity: f64,
    pub position: String,
    #[serde(default)]
    pub offset_x: f64,
    #[serde(default)]
    pub offset_y: f64,
    #[serde(default)]
    pub letter_spacing: f64,
    #[serde(default)]
    pub animation: String,
}

impl PresetSubtitleTemplate {
    pub fn validate(&self) -> Result<(), PresetError> {
        if self.font_family.trim().is_empty() || self.font_family.contains('\0') {
            return Err(PresetError::InvalidSpec(
                "Preset subtitle font_family must not be empty or contain null characters"
                    .to_string(),
            ));
        }
        if !(8..=240).contains(&self.font_size) {
            return Err(PresetError::InvalidSpec(format!(
                "Preset subtitle font_size ({}) must be within [8, 240]",
                self.font_size
            )));
        }
        if !(100..=900).contains(&self.font_weight) {
            return Err(PresetError::InvalidSpec(format!(
                "Preset subtitle font_weight ({}) must be within [100, 900]",
                self.font_weight
            )));
        }
        validate_color_hex(&self.color_hex, "subtitle_style.color_hex")?;
        validate_color_hex(&self.outline_color_hex, "subtitle_style.outline_color_hex")?;
        validate_color_hex(&self.background_hex, "subtitle_style.background_hex")?;
        if !self.outline_width.is_finite() || !(0.0..=24.0).contains(&self.outline_width) {
            return Err(PresetError::InvalidSpec(
                "Preset subtitle outline_width must be within [0.0, 24.0]".to_string(),
            ));
        }
        if !self.background_opacity.is_finite() || !(0.0..=1.0).contains(&self.background_opacity) {
            return Err(PresetError::InvalidSpec(
                "Preset subtitle background_opacity must be within [0.0, 1.0]".to_string(),
            ));
        }
        if !matches!(self.position.as_str(), "top" | "center" | "bottom") {
            return Err(PresetError::InvalidSpec(format!(
                "Preset subtitle position '{}' must be one of top, center, bottom",
                self.position
            )));
        }
        if !self.offset_x.is_finite()
            || !(-1.0..=1.0).contains(&self.offset_x)
            || !self.offset_y.is_finite()
            || !(-1.0..=1.0).contains(&self.offset_y)
        {
            return Err(PresetError::InvalidSpec(
                "Preset subtitle offsets must be within [-1.0, 1.0]".to_string(),
            ));
        }
        if !self.letter_spacing.is_finite() || !(-10.0..=50.0).contains(&self.letter_spacing) {
            return Err(PresetError::InvalidSpec(
                "Preset subtitle letter_spacing must be within [-10.0, 50.0]".to_string(),
            ));
        }
        let animation_norm = self.animation.trim().to_ascii_lowercase();
        if !matches!(
            animation_norm.as_str(),
            "" | "none" | "fade" | "slide_up" | "pop" | "typewriter"
        ) {
            return Err(PresetError::InvalidSpec(format!(
                "Preset subtitle animation '{}' must be one of none, fade, slide_up, pop, typewriter",
                self.animation
            )));
        }
        Ok(())
    }
}

/// Fully decomposed, non-black-box creative preset or user macro representation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CreativePreset {
    pub id: String,
    pub name: String,
    pub category: PresetCategory,
    #[serde(default)]
    pub is_builtin: bool,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub duration_ms: Option<u32>,
    #[serde(default)]
    pub curve: CubicBezierCurve,
    #[serde(default)]
    pub parameters: BTreeMap<String, PresetParamValue>,
    #[serde(default)]
    pub keyframes: Vec<PresetKeyframeTemplate>,
    #[serde(default)]
    pub effects: Vec<PresetEffectTemplate>,
    #[serde(default)]
    pub color_grade: Option<PresetColorTemplate>,
    #[serde(default)]
    pub crop_mask: Option<PresetMaskTemplate>,
    #[serde(default)]
    pub subtitle_style: Option<PresetSubtitleTemplate>,
    #[serde(default)]
    pub source_preset_ids: Vec<String>,
}

impl CreativePreset {
    pub fn validate(&self) -> Result<(), PresetError> {
        validate_preset_id(&self.id)?;
        if self.name.trim().is_empty() {
            return Err(PresetError::InvalidSpec(
                "Preset name must not be empty".to_string(),
            ));
        }
        if let Some(duration_ms) = self.duration_ms {
            validate_duration_ms(duration_ms)?;
        }
        self.curve.validate()?;
        for (key, value) in &self.parameters {
            value.validate(key)?;
        }
        for keyframe in &self.keyframes {
            keyframe.validate()?;
        }
        for effect in &self.effects {
            effect.validate()?;
        }
        if let Some(color_grade) = &self.color_grade {
            color_grade.validate()?;
        }
        if let Some(crop_mask) = &self.crop_mask {
            crop_mask.validate()?;
        }
        if let Some(subtitle_style) = &self.subtitle_style {
            subtitle_style.validate()?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct PresetTuningOverrides {
    #[serde(default)]
    pub new_id: Option<String>,
    #[serde(default)]
    pub new_name: Option<String>,
    #[serde(default)]
    pub new_description: Option<String>,
    #[serde(default)]
    pub new_category: Option<PresetCategory>,
    #[serde(default)]
    pub extra_tags: Vec<String>,
    #[serde(default)]
    pub duration_ms: Option<u32>,
    #[serde(default)]
    pub curve: Option<CubicBezierCurve>,
    #[serde(default)]
    pub parameter_overrides: BTreeMap<String, PresetParamValue>,
    #[serde(default)]
    pub keyframes_override: Option<Vec<PresetKeyframeTemplate>>,
    #[serde(default)]
    pub effects_override: Option<Vec<PresetEffectTemplate>>,
    #[serde(default)]
    pub append_effects: Vec<PresetEffectTemplate>,
    #[serde(default)]
    pub color_grade_override: Option<PresetColorTemplate>,
    #[serde(default)]
    pub crop_mask_override: Option<PresetMaskTemplate>,
    #[serde(default)]
    pub subtitle_style_override: Option<PresetSubtitleTemplate>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CustomMacroInput {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub category: Option<PresetCategory>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub duration_ms: Option<u32>,
    #[serde(default)]
    pub curve: Option<CubicBezierCurve>,
    #[serde(default)]
    pub parameters: BTreeMap<String, PresetParamValue>,
    #[serde(default)]
    pub keyframes: Vec<PresetKeyframeTemplate>,
    #[serde(default)]
    pub effects: Vec<PresetEffectTemplate>,
    #[serde(default)]
    pub color_grade: Option<PresetColorTemplate>,
    #[serde(default)]
    pub crop_mask: Option<PresetMaskTemplate>,
    #[serde(default)]
    pub subtitle_style: Option<PresetSubtitleTemplate>,
}

/// Derives a tuned, user-editable preset from any built-in or custom preset while
/// validating parameter ranges, cubic Bezier handles, duration, and effect stages.
pub fn tune_preset(
    base: &CreativePreset,
    overrides: &PresetTuningOverrides,
) -> Result<CreativePreset, PresetError> {
    base.validate()?;
    let mut tuned = base.clone();
    tuned.is_builtin = false;

    if !tuned.source_preset_ids.iter().any(|id| id == &base.id) {
        tuned.source_preset_ids.push(base.id.clone());
    }

    if let Some(new_id) = &overrides.new_id {
        tuned.id = new_id.trim().to_string();
    } else if base.is_builtin {
        tuned.id = format!("custom_{}_tuned", base.id);
    }

    if let Some(new_name) = &overrides.new_name {
        tuned.name = new_name.trim().to_string();
    }
    if let Some(new_description) = &overrides.new_description {
        tuned.description = new_description.trim().to_string();
    }
    if let Some(new_category) = overrides.new_category {
        tuned.category = new_category;
    }

    for tag in &overrides.extra_tags {
        let trimmed = tag.trim();
        if !trimmed.is_empty() && !tuned.tags.iter().any(|existing| existing == trimmed) {
            tuned.tags.push(trimmed.to_string());
        }
    }

    if let Some(duration_ms) = overrides.duration_ms {
        validate_duration_ms(duration_ms)?;
        tuned.duration_ms = Some(duration_ms);
    }

    if let Some(curve) = overrides.curve {
        curve.validate()?;
        tuned.curve = curve;
    }

    for (key, incoming) in &overrides.parameter_overrides {
        let merged = if let Some(existing) = tuned.parameters.get(key) {
            existing.apply_override(key, incoming.clone())?
        } else {
            incoming.validate(key)?;
            incoming.clone()
        };
        tuned.parameters.insert(key.clone(), merged);
    }

    if let Some(keyframes) = &overrides.keyframes_override {
        tuned.keyframes = keyframes.clone();
    }
    if let Some(effects) = &overrides.effects_override {
        tuned.effects = effects.clone();
    }
    for effect in &overrides.append_effects {
        tuned.effects.push(effect.clone());
    }
    if let Some(color_grade) = &overrides.color_grade_override {
        tuned.color_grade = Some(color_grade.clone());
    }
    if let Some(crop_mask) = &overrides.crop_mask_override {
        tuned.crop_mask = Some(crop_mask.clone());
    }
    if let Some(subtitle_style) = &overrides.subtitle_style_override {
        tuned.subtitle_style = Some(subtitle_style.clone());
    }

    tuned.validate()?;
    Ok(tuned)
}

/// Composes zero or more base presets with custom parameters, curves, keyframes,
/// effects, grading, mask, or subtitle templates into a reusable user macro preset.
pub fn create_custom_macro(
    input: CustomMacroInput,
    base_presets: &[CreativePreset],
) -> Result<CreativePreset, PresetError> {
    let mut tags = Vec::new();
    let mut source_preset_ids = Vec::new();
    let mut parameters: BTreeMap<String, PresetParamValue> = BTreeMap::new();
    let mut keyframes = Vec::new();
    let mut effects = Vec::new();
    let mut combined_color: Option<PresetColorTemplate> = None;
    let mut crop_mask: Option<PresetMaskTemplate> = None;
    let mut subtitle_style: Option<PresetSubtitleTemplate> = None;
    let mut derived_duration: Option<u32> = None;
    let mut derived_curve: Option<CubicBezierCurve> = None;

    for base in base_presets {
        base.validate()?;
        if !source_preset_ids.iter().any(|id| id == &base.id) {
            source_preset_ids.push(base.id.clone());
        }
        for tag in &base.tags {
            if !tags.iter().any(|existing| existing == tag) {
                tags.push(tag.clone());
            }
        }
        if let Some(dur) = base.duration_ms {
            derived_duration = Some(derived_duration.map_or(dur, |prev| prev.max(dur)));
        }
        derived_curve = Some(base.curve);
        for (key, value) in &base.parameters {
            parameters.insert(key.clone(), value.clone());
        }
        keyframes.extend(base.keyframes.iter().cloned());
        effects.extend(base.effects.iter().cloned());
        if let Some(grade) = &base.color_grade {
            combined_color = Some(match combined_color {
                Some(existing) => existing.combine_clamped(grade),
                None => grade.clone(),
            });
        }
        if let Some(mask) = &base.crop_mask {
            crop_mask = Some(mask.clone());
        }
        if let Some(subtitle) = &base.subtitle_style {
            subtitle_style = Some(subtitle.clone());
        }
    }

    for tag in input.tags {
        let trimmed = tag.trim();
        if !trimmed.is_empty() && !tags.iter().any(|existing| existing == trimmed) {
            tags.push(trimmed.to_string());
        }
    }

    for (key, incoming) in input.parameters {
        let merged = if let Some(existing) = parameters.get(&key) {
            existing.apply_override(&key, incoming)?
        } else {
            incoming.validate(&key)?;
            incoming
        };
        parameters.insert(key, merged);
    }

    keyframes.extend(input.keyframes);
    effects.extend(input.effects);

    if let Some(color) = input.color_grade {
        combined_color = Some(color);
    }
    if let Some(mask) = input.crop_mask {
        crop_mask = Some(mask);
    }
    if let Some(subtitle) = input.subtitle_style {
        subtitle_style = Some(subtitle);
    }

    let preset = CreativePreset {
        id: input.id.trim().to_string(),
        name: input.name.trim().to_string(),
        category: input.category.unwrap_or(PresetCategory::Macro),
        is_builtin: false,
        tags,
        description: input.description.trim().to_string(),
        duration_ms: input.duration_ms.or(derived_duration),
        curve: input
            .curve
            .or(derived_curve)
            .unwrap_or(CubicBezierCurve::EASE_IN_OUT),
        parameters,
        keyframes,
        effects,
        color_grade: combined_color,
        crop_mask,
        subtitle_style,
        source_preset_ids,
    };

    preset.validate()?;
    Ok(preset)
}

pub fn validate_preset_id(id: &str) -> Result<(), PresetError> {
    let trimmed = id.trim();
    if trimmed.is_empty() || trimmed != id {
        return Err(PresetError::InvalidSpec(
            "Preset id must not be empty or have leading/trailing whitespace".to_string(),
        ));
    }
    if id.len() > MAX_PRESET_ID_LEN {
        return Err(PresetError::InvalidSpec(format!(
            "Preset id exceeds maximum length of {MAX_PRESET_ID_LEN} characters"
        )));
    }
    if id.contains("..") {
        return Err(PresetError::InvalidSpec(
            "Preset id must not contain path traversal segments ('..')".to_string(),
        ));
    }
    if id.starts_with('.') || id.ends_with('.') {
        return Err(PresetError::InvalidSpec(
            "Preset id must not start or end with '.'".to_string(),
        ));
    }
    if !id
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' || ch == '.')
    {
        return Err(PresetError::InvalidSpec(format!(
            "Preset id '{id}' may only contain ASCII letters, digits, '_', '-', and '.'"
        )));
    }
    Ok(())
}

pub(crate) fn validate_duration_ms(duration_ms: u32) -> Result<(), PresetError> {
    if duration_ms == 0 || duration_ms > MAX_PRESET_DURATION_MS {
        return Err(PresetError::InvalidSpec(format!(
            "Preset duration_ms ({duration_ms}) must be between 1 and {MAX_PRESET_DURATION_MS}"
        )));
    }
    Ok(())
}

pub(crate) fn validate_color_hex(value: &str, field: &str) -> Result<(), PresetError> {
    let bytes = value.as_bytes();
    let valid_len = bytes.len() == 7 || bytes.len() == 9;
    let valid_hex =
        valid_len && bytes[0] == b'#' && bytes[1..].iter().all(|b| b.is_ascii_hexdigit());
    if !valid_hex {
        return Err(PresetError::InvalidSpec(format!(
            "Field '{field}' must be a valid #RRGGBB or #RRGGBBAA hex color, got '{value}'"
        )));
    }
    Ok(())
}

pub(crate) fn validate_aspect_ratio(value: &str) -> Result<(), PresetError> {
    let mut parts = value.split(':');
    let (Some(w_raw), Some(h_raw), None) = (parts.next(), parts.next(), parts.next()) else {
        return Err(PresetError::InvalidSpec(format!(
            "Preset crop_mask aspect_ratio must have format 'W:H', got '{value}'"
        )));
    };
    let parse_positive = |part: &str| -> Option<f64> {
        if part.is_empty() || part.trim() != part || part.starts_with('-') || part.starts_with('+')
        {
            return None;
        }
        let parsed: f64 = part.parse().ok()?;
        (parsed.is_finite() && parsed > 0.0).then_some(parsed)
    };
    if parse_positive(w_raw).is_none() || parse_positive(h_raw).is_none() {
        return Err(PresetError::InvalidSpec(format!(
            "Preset crop_mask aspect_ratio parts must be positive finite numbers, got '{value}'"
        )));
    }
    Ok(())
}
