use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use super::{
    validate_color_hex, validate_duration_ms, validate_preset_id, CubicBezierCurve,
    PresetColorTemplate, PresetEffectTemplate, PresetError, PresetKeyframeTemplate,
    PresetMaskShape, PresetMaskTemplate, PresetSubtitleTemplate, PresetTransitionStyleKey,
};

const MAX_SLOT_TRANSITION_DURATION_MS: u32 = 10_000;
const MAX_SCENE_SLOTS: usize = 256;
const MAX_SCENE_OVERLAYS: usize = 64;
const MAX_SPLIT_DIVIDER_POSITIONS: usize = 64;
const VALID_SLOT_KINDS: &[&str] = &["image", "video", "model3d", "any"];
const VALID_FIT_MODES: &[&str] = &["cover", "contain", "auto"];
const VALID_BLEND_MODES: &[&str] = &[
    "normal", "multiply", "screen", "add", "addition", "overlay", "darken", "lighten",
];

fn default_one() -> f64 {
    1.0
}

#[inline]
fn has_forbidden_text_char(s: &str) -> bool {
    s.chars()
        .any(|ch| ch.is_control() || matches!(ch, '\u{2028}' | '\u{2029}' | '\u{feff}'))
}

fn default_film_border_px() -> u16 {
    2
}

fn default_accepted_kinds() -> Vec<String> {
    vec!["any".to_string()]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FilmStripEdge {
    #[default]
    TopBottom,
    LeftRight,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SplitDividerOrientation {
    #[default]
    Horizontal,
    Vertical,
}

/// Declarative, resolution-independent decorative frame or cinema matte overlay
/// rendered deterministically to a transparent RGBA PNG when instantiated on a timeline.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SceneOverlaySpec {
    CinemaLetterbox {
        aspect_ratio: f64,
        color_hex: String,
        #[serde(default = "default_one")]
        opacity: f64,
    },
    FilmStripFrame {
        #[serde(default)]
        edge: FilmStripEdge,
        bar_ratio: f64,
        frame_color_hex: String,
        hole_color_hex: String,
        hole_count: u16,
        #[serde(default = "default_film_border_px")]
        border_px: u16,
    },
    SplitDivider {
        #[serde(default)]
        orientation: SplitDividerOrientation,
        positions: Vec<f64>,
        thickness_px: u16,
        color_hex: String,
    },
}

impl SceneOverlaySpec {
    pub fn validate(&self) -> Result<(), PresetError> {
        match self {
            Self::CinemaLetterbox {
                aspect_ratio,
                color_hex,
                opacity,
            } => {
                if !aspect_ratio.is_finite() || !(0.2..=10.0).contains(aspect_ratio) {
                    return Err(PresetError::InvalidSpec(format!(
                        "CinemaLetterbox aspect_ratio ({aspect_ratio}) must be within [0.2, 10.0]"
                    )));
                }
                validate_color_hex(color_hex, "overlay.cinema_letterbox.color_hex")?;
                if !opacity.is_finite() || !(0.0..=1.0).contains(opacity) {
                    return Err(PresetError::InvalidSpec(format!(
                        "CinemaLetterbox opacity ({opacity}) must be within [0.0, 1.0]"
                    )));
                }
            }
            Self::FilmStripFrame {
                bar_ratio,
                frame_color_hex,
                hole_color_hex,
                hole_count,
                border_px,
                ..
            } => {
                if !bar_ratio.is_finite() || !(0.02..=0.45).contains(bar_ratio) {
                    return Err(PresetError::InvalidSpec(format!(
                        "FilmStripFrame bar_ratio ({bar_ratio}) must be within [0.02, 0.45]"
                    )));
                }
                validate_color_hex(frame_color_hex, "overlay.film_strip_frame.frame_color_hex")?;
                validate_color_hex(hole_color_hex, "overlay.film_strip_frame.hole_color_hex")?;
                if *hole_count == 0 || *hole_count > 64 {
                    return Err(PresetError::InvalidSpec(format!(
                        "FilmStripFrame hole_count ({hole_count}) must be within [1, 64]"
                    )));
                }
                if *border_px > 64 {
                    return Err(PresetError::InvalidSpec(format!(
                        "FilmStripFrame border_px ({border_px}) must be <= 64"
                    )));
                }
            }
            Self::SplitDivider {
                positions,
                thickness_px,
                color_hex,
                ..
            } => {
                if positions.is_empty() {
                    return Err(PresetError::InvalidSpec(
                        "SplitDivider positions must contain at least one normalized position"
                            .to_string(),
                    ));
                }
                if positions.len() > MAX_SPLIT_DIVIDER_POSITIONS {
                    return Err(PresetError::InvalidSpec(format!(
                        "SplitDivider positions count ({}) must be <= {MAX_SPLIT_DIVIDER_POSITIONS}",
                        positions.len()
                    )));
                }
                for pos in positions {
                    if !pos.is_finite() || *pos <= 0.0 || *pos >= 1.0 {
                        return Err(PresetError::InvalidSpec(format!(
                            "SplitDivider position ({pos}) must be strictly within (0.0, 1.0)"
                        )));
                    }
                }
                if *thickness_px == 0 || *thickness_px > 128 {
                    return Err(PresetError::InvalidSpec(format!(
                        "SplitDivider thickness_px ({thickness_px}) must be within [1, 128]"
                    )));
                }
                validate_color_hex(color_hex, "overlay.split_divider.color_hex")?;
            }
        }
        Ok(())
    }
}

/// One composable media slot inside a general N-slot scene composition preset.
///
/// Any number of slots (`N >= 1`) may freely overlap in time and space, stack across
/// arbitrary `z_order` tracks, animate along multi-point cubic Bezier curves, and
/// accept swapped image, video, or 3D model assets.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SceneSlotSpec {
    pub slot_key: String,
    pub label: String,
    #[serde(default = "default_accepted_kinds")]
    pub accepted_kinds: Vec<String>,
    #[serde(default)]
    pub z_order: u32,
    #[serde(default)]
    pub start_offset_ms: u32,
    #[serde(default)]
    pub duration_ms: Option<u32>,
    #[serde(default)]
    pub fit_mode: Option<String>,
    #[serde(default)]
    pub crop: Option<PresetMaskTemplate>,
    #[serde(default)]
    pub blend_mode: Option<String>,
    #[serde(default)]
    pub pos_x: f64,
    #[serde(default)]
    pub pos_y: f64,
    #[serde(default = "default_one")]
    pub scale: f64,
    #[serde(default)]
    pub rotation: f64,
    #[serde(default = "default_one")]
    pub opacity: f64,
    #[serde(default)]
    pub keyframes: Vec<PresetKeyframeTemplate>,
    #[serde(default)]
    pub color_grade: Option<PresetColorTemplate>,
    #[serde(default)]
    pub effects: Vec<PresetEffectTemplate>,
    #[serde(default)]
    pub transition_in: Option<String>,
    #[serde(default)]
    pub transition_duration_ms: Option<u32>,
}

impl SceneSlotSpec {
    pub fn validate(&self, scene_duration_ms: u32) -> Result<(), PresetError> {
        if self.slot_key.trim().is_empty()
            || self.slot_key.trim() != self.slot_key
            || has_forbidden_text_char(&self.slot_key)
        {
            return Err(PresetError::InvalidSpec(
                "SceneSlotSpec slot_key must not be empty, padded with whitespace, or contain control/invisible separator characters".to_string(),
            ));
        }
        if self.label.trim().is_empty() || has_forbidden_text_char(&self.label) {
            return Err(PresetError::InvalidSpec(format!(
                "SceneSlotSpec '{}' label must not be empty or contain control/invisible separator characters",
                self.slot_key
            )));
        }
        if self.accepted_kinds.is_empty() {
            return Err(PresetError::InvalidSpec(format!(
                "SceneSlotSpec '{}' accepted_kinds must not be empty",
                self.slot_key
            )));
        }
        for kind in &self.accepted_kinds {
            if has_forbidden_text_char(kind) {
                return Err(PresetError::InvalidSpec(format!(
                    "SceneSlotSpec '{}' accepted_kind must not contain control/invisible separator characters",
                    self.slot_key
                )));
            }
            let norm = kind.trim().to_ascii_lowercase();
            if !VALID_SLOT_KINDS.contains(&norm.as_str()) {
                return Err(PresetError::InvalidSpec(format!(
                    "SceneSlotSpec '{}' has unsupported accepted_kind '{kind}' (expected image, video, model3d, or any)",
                    self.slot_key
                )));
            }
        }
        if self.start_offset_ms >= scene_duration_ms {
            return Err(PresetError::InvalidSpec(format!(
                "SceneSlotSpec '{}' start_offset_ms ({}) must be less than default_duration_ms ({scene_duration_ms})",
                self.slot_key, self.start_offset_ms
            )));
        }
        if let Some(dur) = self.duration_ms {
            validate_duration_ms(dur)?;
        }
        if let Some(ref fit) = self.fit_mode {
            if has_forbidden_text_char(fit) {
                return Err(PresetError::InvalidSpec(format!(
                    "SceneSlotSpec '{}' fit_mode must not contain control/invisible separator characters",
                    self.slot_key
                )));
            }
            let norm = fit.trim().to_ascii_lowercase();
            if !VALID_FIT_MODES.contains(&norm.as_str()) {
                return Err(PresetError::InvalidSpec(format!(
                    "SceneSlotSpec '{}' has unsupported fit_mode '{fit}' (expected cover, contain, or auto)",
                    self.slot_key
                )));
            }
        }
        if let Some(ref crop) = self.crop {
            crop.validate()?;
        }
        if let Some(ref blend) = self.blend_mode {
            if has_forbidden_text_char(blend) {
                return Err(PresetError::InvalidSpec(format!(
                    "SceneSlotSpec '{}' blend_mode must not contain control/invisible separator characters",
                    self.slot_key
                )));
            }
            let norm = blend.trim().to_ascii_lowercase();
            if !VALID_BLEND_MODES.contains(&norm.as_str()) {
                return Err(PresetError::InvalidSpec(format!(
                    "SceneSlotSpec '{}' has unsupported blend_mode '{blend}'",
                    self.slot_key
                )));
            }
        }
        if !self.pos_x.is_finite() || !(-4.0..=4.0).contains(&self.pos_x) {
            return Err(PresetError::InvalidSpec(format!(
                "SceneSlotSpec '{}' pos_x ({}) must be within [-4.0, 4.0]",
                self.slot_key, self.pos_x
            )));
        }
        if !self.pos_y.is_finite() || !(-4.0..=4.0).contains(&self.pos_y) {
            return Err(PresetError::InvalidSpec(format!(
                "SceneSlotSpec '{}' pos_y ({}) must be within [-4.0, 4.0]",
                self.slot_key, self.pos_y
            )));
        }
        if !self.scale.is_finite() || !(0.1..=10.0).contains(&self.scale) {
            return Err(PresetError::InvalidSpec(format!(
                "SceneSlotSpec '{}' scale ({}) must be within [0.1, 10.0]",
                self.slot_key, self.scale
            )));
        }
        if !self.rotation.is_finite() || !(-3600.0..=3600.0).contains(&self.rotation) {
            return Err(PresetError::InvalidSpec(format!(
                "SceneSlotSpec '{}' rotation ({}) must be within [-3600.0, 3600.0]",
                self.slot_key, self.rotation
            )));
        }
        if !self.opacity.is_finite() || !(0.0..=1.0).contains(&self.opacity) {
            return Err(PresetError::InvalidSpec(format!(
                "SceneSlotSpec '{}' opacity ({}) must be within [0.0, 1.0]",
                self.slot_key, self.opacity
            )));
        }
        for kf in &self.keyframes {
            kf.validate()?;
        }
        if let Some(ref cg) = self.color_grade {
            cg.validate()?;
        }
        for eff in &self.effects {
            eff.validate()?;
        }
        if let Some(ref tr) = self.transition_in {
            if has_forbidden_text_char(tr) {
                return Err(PresetError::InvalidSpec(format!(
                    "SceneSlotSpec '{}' transition_in must not contain control/invisible separator characters",
                    self.slot_key
                )));
            }
            let norm = tr.trim().to_ascii_lowercase();
            let valid_tr = matches!(norm.as_str(), "fade" | "slide")
                || PresetTransitionStyleKey::from_preset_id(&norm).is_some();
            if !valid_tr {
                return Err(PresetError::InvalidSpec(format!(
                    "SceneSlotSpec '{}' has unsupported transition_in '{tr}'",
                    self.slot_key
                )));
            }
        }
        if let Some(tr_dur) = self.transition_duration_ms {
            if tr_dur == 0 || tr_dur > MAX_SLOT_TRANSITION_DURATION_MS {
                return Err(PresetError::InvalidSpec(format!(
                    "SceneSlotSpec '{}' transition_duration_ms ({tr_dur}) must be within [1, {MAX_SLOT_TRANSITION_DURATION_MS}]",
                    self.slot_key
                )));
            }
        }
        Ok(())
    }

    /// Resolves the effective clip duration for this slot given a scene duration.
    pub fn resolved_duration_ms(&self, scene_duration_ms: u32) -> u32 {
        self.duration_ms
            .unwrap_or_else(|| scene_duration_ms.saturating_sub(self.start_offset_ms))
            .max(1)
    }

    /// Resolves `(start_offset_ms, duration_ms)` within `[0, scene_duration_ms]`, optionally
    /// proportionally scaling offsets and explicit durations from `default_duration_ms`.
    pub fn resolve_timing(
        &self,
        default_duration_ms: u32,
        scene_duration_ms: u32,
        scale_timing: bool,
    ) -> (u32, u32) {
        let clamped_scene = scene_duration_ms.max(1);
        let max_offset = clamped_scene.saturating_sub(1);
        if scale_timing {
            let scale = f64::from(clamped_scene) / f64::from(default_duration_ms.max(1));
            let start_offset =
                ((f64::from(self.start_offset_ms) * scale).round() as u32).min(max_offset);
            let remaining = clamped_scene.saturating_sub(start_offset).max(1);
            let duration = match self.duration_ms {
                Some(explicit) => {
                    ((f64::from(explicit) * scale).round() as u32).clamp(1, remaining)
                }
                None => remaining,
            };
            (start_offset, duration)
        } else {
            let start_offset = self.start_offset_ms.min(max_offset);
            let remaining = clamped_scene.saturating_sub(start_offset).max(1);
            let duration = self
                .duration_ms
                .map_or(remaining, |explicit| explicit.clamp(1, remaining));
            (start_offset, duration)
        }
    }
}

/// General, composable N-slot scene composition preset (DaVinci Resolve Video Collage /
/// Fusion `.drfx` macro equivalent).
///
/// Capable of representing arbitrary multi-track scene structures—with any number of media
/// slots, arbitrary timing/spatial placement/overlap/crop/blend/Bezier motion/effects,
/// declarative decorative frame/matte overlays, scene-wide adjustment color grades, and
/// subtitle track default styles—without hardcoding any fixed layout.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SceneCompositionPreset {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub is_builtin: bool,
    #[serde(default)]
    pub tags: Vec<String>,
    pub default_duration_ms: u32,
    pub slots: Vec<SceneSlotSpec>,
    #[serde(default)]
    pub overlays: Vec<SceneOverlaySpec>,
    #[serde(default)]
    pub scene_color_grade: Option<PresetColorTemplate>,
    #[serde(default)]
    pub subtitle_default: Option<PresetSubtitleTemplate>,
}

impl SceneCompositionPreset {
    pub fn validate(&self) -> Result<(), PresetError> {
        validate_preset_id(&self.id)?;
        if self.name.trim().is_empty() || has_forbidden_text_char(&self.name) {
            return Err(PresetError::InvalidSpec(
                "SceneCompositionPreset name must not be empty or contain control/invisible separator characters"
                    .to_string(),
            ));
        }
        if has_forbidden_text_char(&self.description) {
            return Err(PresetError::InvalidSpec(
                "SceneCompositionPreset description must not contain control/invisible separator characters"
                    .to_string(),
            ));
        }
        for tag in &self.tags {
            if tag.trim().is_empty() || has_forbidden_text_char(tag) {
                return Err(PresetError::InvalidSpec(
                    "SceneCompositionPreset tags must not be empty or contain control/invisible separator characters"
                        .to_string(),
                ));
            }
        }
        validate_duration_ms(self.default_duration_ms)?;
        if self.slots.is_empty() {
            return Err(PresetError::InvalidSpec(
                "SceneCompositionPreset must contain at least one slot".to_string(),
            ));
        }
        if self.slots.len() > MAX_SCENE_SLOTS {
            return Err(PresetError::InvalidSpec(format!(
                "SceneCompositionPreset slots count ({}) must be <= {MAX_SCENE_SLOTS}",
                self.slots.len()
            )));
        }
        if self.overlays.len() > MAX_SCENE_OVERLAYS {
            return Err(PresetError::InvalidSpec(format!(
                "SceneCompositionPreset overlays count ({}) must be <= {MAX_SCENE_OVERLAYS}",
                self.overlays.len()
            )));
        }
        let mut seen_keys = BTreeSet::new();
        for slot in &self.slots {
            slot.validate(self.default_duration_ms)?;
            if !seen_keys.insert(slot.slot_key.trim().to_string()) {
                return Err(PresetError::InvalidSpec(format!(
                    "Duplicate slot_key '{}' in SceneCompositionPreset '{}'",
                    slot.slot_key, self.id
                )));
            }
        }
        for overlay in &self.overlays {
            overlay.validate()?;
        }
        if let Some(ref cg) = self.scene_color_grade {
            cg.validate()?;
        }
        if let Some(ref sub) = self.subtitle_default {
            sub.validate()?;
        }
        Ok(())
    }

    /// Returns `true` when instantiating this preset at `scene_duration_ms` would push any
    /// unscaled slot start/end past `scene_duration_ms` or squeeze a slot below a sensible
    /// minimum duration, requiring proportional timing compression from `default_duration_ms`.
    pub fn needs_proportional_time_scaling(&self, scene_duration_ms: u32) -> bool {
        let clamped_scene = scene_duration_ms.max(1);
        if clamped_scene >= self.default_duration_ms {
            return false;
        }
        let min_comfortable_ms = clamped_scene.min(100);
        self.slots.iter().any(|slot| {
            if slot.start_offset_ms >= clamped_scene {
                return true;
            }
            let unscaled_dur = slot.resolved_duration_ms(clamped_scene);
            let overflows_or_exceeds = slot
                .start_offset_ms
                .checked_add(unscaled_dur)
                .is_none_or(|end| end > clamped_scene);
            overflows_or_exceeds
                || clamped_scene.saturating_sub(slot.start_offset_ms) < min_comfortable_ms
        })
    }
}

/// Returns the 4 built-in sample scene composition presets authored purely in the general
/// `SceneCompositionPreset` data model (zero special-casing).
pub fn builtin_scene_composition_presets() -> Vec<SceneCompositionPreset> {
    vec![
        staggered_3row_gallery_preset(),
        filmstrip_2up_vertical_preset(),
        collage_4up_overlap_preset(),
        cinemascope_dramatic_preset(),
    ]
}

pub fn find_builtin_scene_preset(id: &str) -> Option<SceneCompositionPreset> {
    builtin_scene_composition_presets()
        .into_iter()
        .find(|preset| preset.id == id)
}

pub fn is_builtin_scene_preset_id(id: &str) -> bool {
    builtin_scene_composition_presets()
        .iter()
        .any(|preset| preset.id == id)
}

fn rect_crop(x: f64, y: f64, width: f64, height: f64, fit_cover: bool) -> PresetMaskTemplate {
    PresetMaskTemplate {
        shape: PresetMaskShape::Rectangle,
        aspect_ratio: None,
        x,
        y,
        width,
        height,
        corner_radius: 0.0,
        feather: 0.0,
        gradient_angle_deg: 0.0,
        invert: false,
        fit_cover,
    }
}

fn kinds(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| (*s).to_string()).collect()
}

fn tags(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| (*s).to_string()).collect()
}

/// Sample 1: 3 vertically stacked strips entering Left -> Right -> Left with smooth
/// staggered slide+fade CubicBezier keyframes.
fn staggered_3row_gallery_preset() -> SceneCompositionPreset {
    let make_row = |slot_key: &str,
                    label: &str,
                    z_order: u32,
                    start_offset_ms: u32,
                    pos_y: f64,
                    entry_pan_x: f64| SceneSlotSpec {
        slot_key: slot_key.to_string(),
        label: label.to_string(),
        accepted_kinds: kinds(&["image", "video"]),
        z_order,
        start_offset_ms,
        duration_ms: None,
        fit_mode: Some("cover".to_string()),
        crop: Some(rect_crop(0.0, 0.3444, 1.0, 0.3112, true)),
        blend_mode: None,
        pos_x: 0.0,
        pos_y,
        scale: 1.0,
        rotation: 0.0,
        opacity: 1.0,
        keyframes: vec![
            PresetKeyframeTemplate::new(
                "pan_x",
                0.0,
                entry_pan_x,
                Some(CubicBezierCurve::EASE_OUT),
            ),
            PresetKeyframeTemplate::new("pan_x", 0.25, 0.0, Some(CubicBezierCurve::EASE_OUT)),
            PresetKeyframeTemplate::new("opacity", 0.0, 0.0, Some(CubicBezierCurve::EASE_OUT)),
            PresetKeyframeTemplate::new("opacity", 0.22, 1.0, Some(CubicBezierCurve::EASE_OUT)),
        ],
        color_grade: None,
        effects: Vec::new(),
        transition_in: None,
        transition_duration_ms: None,
    };

    SceneCompositionPreset {
        id: "builtin_scene_staggered_3row_gallery".to_string(),
        name: "縦3段・左右時間差フェードイン".to_string(),
        description:
            "3枚の画像・動画を上下3段に並べ、左→右→左へ時間差でスライドしながらフェードインするギャラリー演出"
                .to_string(),
        is_builtin: true,
        tags: tags(&[
            "scene",
            "gallery",
            "3row",
            "staggered",
            "slide",
            "縦3段",
            "時間差",
        ]),
        default_duration_ms: 4_000,
        slots: vec![
            make_row("row_top", "上段（左から登場）", 0, 0, -1.0 / 3.0, -0.55),
            make_row("row_mid", "中段（右から登場）", 1, 350, 0.0, 0.55),
            make_row("row_bottom", "下段（左から登場）", 2, 700, 1.0 / 3.0, -0.55),
        ],
        overlays: Vec::new(),
        scene_color_grade: None,
        subtitle_default: None,
    }
}

/// Sample 2: 2 vertically stacked video/image frames inside a 35mm movie film strip border
/// (top & bottom sprocket perforations + horizontal split divider + cinematic contrast grade).
fn filmstrip_2up_vertical_preset() -> SceneCompositionPreset {
    SceneCompositionPreset {
        id: "builtin_scene_filmstrip_2up_vertical".to_string(),
        name: "映画フィルム枠・上下2分割".to_string(),
        description:
            "上下に35mm映画フィルムのスプロケット穴付きフレームを重ね、中央を仕切り線で分けた2画面シネマ演出"
                .to_string(),
        is_builtin: true,
        tags: tags(&[
            "scene",
            "filmstrip",
            "2up",
            "split",
            "cinema",
            "映画フィルム",
            "上下2分割",
        ]),
        default_duration_ms: 4_000,
        slots: vec![
            SceneSlotSpec {
                slot_key: "upper_frame".to_string(),
                label: "上コマ映像".to_string(),
                accepted_kinds: kinds(&["video", "image"]),
                z_order: 0,
                start_offset_ms: 0,
                duration_ms: None,
                fit_mode: Some("cover".to_string()),
                crop: Some(rect_crop(0.0, 0.31, 1.0, 0.38, true)),
                blend_mode: None,
                pos_x: 0.0,
                pos_y: -0.19,
                scale: 1.0,
                rotation: 0.0,
                opacity: 1.0,
                keyframes: Vec::new(),
                color_grade: None,
                effects: Vec::new(),
                transition_in: None,
                transition_duration_ms: None,
            },
            SceneSlotSpec {
                slot_key: "lower_frame".to_string(),
                label: "下コマ映像".to_string(),
                accepted_kinds: kinds(&["video", "image"]),
                z_order: 1,
                start_offset_ms: 0,
                duration_ms: None,
                fit_mode: Some("cover".to_string()),
                crop: Some(rect_crop(0.0, 0.31, 1.0, 0.38, true)),
                blend_mode: None,
                pos_x: 0.0,
                pos_y: 0.19,
                scale: 1.0,
                rotation: 0.0,
                opacity: 1.0,
                keyframes: Vec::new(),
                color_grade: None,
                effects: Vec::new(),
                transition_in: None,
                transition_duration_ms: None,
            },
        ],
        overlays: vec![
            SceneOverlaySpec::FilmStripFrame {
                edge: FilmStripEdge::TopBottom,
                bar_ratio: 0.12,
                frame_color_hex: "#0d0d0f".to_string(),
                hole_color_hex: "#f2efe9".to_string(),
                hole_count: 10,
                border_px: 2,
            },
            SceneOverlaySpec::SplitDivider {
                orientation: SplitDividerOrientation::Horizontal,
                positions: vec![0.5],
                thickness_px: 4,
                color_hex: "#0d0d0f".to_string(),
            },
        ],
        scene_color_grade: Some(PresetColorTemplate {
            exposure: 0.02,
            contrast: 0.24,
            highlights: -0.05,
            shadows: -0.10,
            saturation: -0.08,
            temperature: 0.08,
            tint: 0.0,
        }),
        subtitle_default: None,
    }
}

/// Sample 3: 4 slightly overlapping mixed image/video/3D cards across z-orders 0..3 with
/// staggered slide+fade entrances and crisp card borders.
fn collage_4up_overlap_preset() -> SceneCompositionPreset {
    let make_card = |slot_key: &str,
                     label: &str,
                     accepted: &[&str],
                     z_order: u32,
                     start_offset_ms: u32,
                     pos_x: f64,
                     pos_y: f64,
                     entry_dx: f64,
                     entry_dy: f64| SceneSlotSpec {
        slot_key: slot_key.to_string(),
        label: label.to_string(),
        accepted_kinds: kinds(accepted),
        z_order,
        start_offset_ms,
        duration_ms: None,
        fit_mode: Some("cover".to_string()),
        crop: None,
        blend_mode: None,
        pos_x,
        pos_y,
        scale: 0.48,
        rotation: 0.0,
        opacity: 1.0,
        keyframes: vec![
            PresetKeyframeTemplate::new(
                "pan_x",
                0.0,
                pos_x + entry_dx,
                Some(CubicBezierCurve::OVERSHOOT_POP),
            ),
            PresetKeyframeTemplate::new("pan_x", 0.22, pos_x, Some(CubicBezierCurve::EASE_OUT)),
            PresetKeyframeTemplate::new(
                "pan_y",
                0.0,
                pos_y + entry_dy,
                Some(CubicBezierCurve::OVERSHOOT_POP),
            ),
            PresetKeyframeTemplate::new("pan_y", 0.22, pos_y, Some(CubicBezierCurve::EASE_OUT)),
            PresetKeyframeTemplate::new("opacity", 0.0, 0.0, Some(CubicBezierCurve::EASE_OUT)),
            PresetKeyframeTemplate::new("opacity", 0.18, 1.0, Some(CubicBezierCurve::EASE_OUT)),
        ],
        color_grade: None,
        effects: vec![PresetEffectTemplate {
            kind: "border".to_string(),
            enabled: true,
            intensity: 4.0,
            color_hex: Some("#ffffff".to_string()),
            secondary: None,
            params: Default::default(),
        }],
        transition_in: None,
        transition_duration_ms: None,
    };

    SceneCompositionPreset {
        id: "builtin_scene_collage_4up_overlap".to_string(),
        name: "4枚重ねコラージュ（画像・動画混在）".to_string(),
        description:
            "画像・動画を4つの重なりレイヤー（z=0..3）に少しずつ重ねて配置し、時間差で飛び出すコラージュ演出"
                .to_string(),
        is_builtin: true,
        tags: tags(&[
            "scene",
            "collage",
            "4up",
            "overlap",
            "mixed",
            "コラージュ",
            "重ね配置",
        ]),
        default_duration_ms: 4_000,
        slots: vec![
            make_card(
                "card_tl",
                "左上カード（画像/動画）",
                &["image", "video"],
                0,
                0,
                -0.21,
                -0.19,
                -0.18,
                -0.12,
            ),
            make_card(
                "card_tr",
                "右上カード（動画/画像）",
                &["video", "image"],
                1,
                250,
                0.20,
                -0.17,
                0.18,
                -0.12,
            ),
            make_card(
                "card_bl",
                "左下カード（動画/画像）",
                &["video", "image"],
                2,
                500,
                -0.19,
                0.20,
                -0.18,
                0.12,
            ),
            make_card(
                "card_br",
                "右下カード（画像/動画/3D）",
                &["any"],
                3,
                750,
                0.21,
                0.18,
                0.18,
                0.12,
            ),
        ],
        overlays: Vec::new(),
        scene_color_grade: None,
        subtitle_default: None,
    }
}

/// Sample 4: 1 main slot + 2.35:1 CinemaScope letterbox bars + high-contrast dramatic grade
/// + thin cinematic subtitle default style.
fn cinemascope_dramatic_preset() -> SceneCompositionPreset {
    SceneCompositionPreset {
        id: "builtin_scene_cinemascope_dramatic".to_string(),
        name: "シネマスコープ劇的演出（2.35:1黒帯＋既定字幕）".to_string(),
        description:
            "2.35:1の上下シネマ黒帯・高コントラストな映画調グレード・細字シネマ字幕既定スタイルをまとめた1画面演出"
                .to_string(),
        is_builtin: true,
        tags: tags(&[
            "scene",
            "cinemascope",
            "letterbox",
            "subtitle",
            "dramatic",
            "シネマ黒帯",
            "映画調",
        ]),
        default_duration_ms: 5_000,
        slots: vec![SceneSlotSpec {
            slot_key: "hero_main".to_string(),
            label: "メイン映像".to_string(),
            accepted_kinds: kinds(&["video", "image", "model3d"]),
            z_order: 0,
            start_offset_ms: 0,
            duration_ms: None,
            fit_mode: Some("cover".to_string()),
            crop: None,
            blend_mode: None,
            pos_x: 0.0,
            pos_y: 0.0,
            scale: 1.0,
            rotation: 0.0,
            opacity: 1.0,
            keyframes: Vec::new(),
            color_grade: None,
            effects: Vec::new(),
            transition_in: None,
            transition_duration_ms: None,
        }],
        overlays: vec![SceneOverlaySpec::CinemaLetterbox {
            aspect_ratio: 2.35,
            color_hex: "#000000".to_string(),
            opacity: 1.0,
        }],
        scene_color_grade: Some(PresetColorTemplate {
            exposure: 0.0,
            contrast: 0.28,
            highlights: -0.06,
            shadows: -0.14,
            saturation: -0.10,
            temperature: 0.12,
            tint: -0.02,
        }),
        subtitle_default: Some(PresetSubtitleTemplate {
            font_family: "Noto Serif JP".to_string(),
            font_size: 34,
            font_weight: 300,
            color_hex: "#f5f2eb".to_string(),
            outline_color_hex: "#0d0d0d".to_string(),
            outline_width: 1.0,
            background_hex: "#000000".to_string(),
            background_opacity: 0.0,
            position: "bottom".to_string(),
            offset_x: 0.0,
            offset_y: -0.04,
            letter_spacing: 2.5,
            animation: "fade".to_string(),
        }),
    }
}
