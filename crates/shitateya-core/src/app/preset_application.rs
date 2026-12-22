use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::features::presets::domain::{
    ClipPresetPlan, DecomposedClipCrop, DecomposedClipTransition, PresetCategory, PresetEasingHint,
    PresetTransitionStyleKey,
};
use crate::features::timeline::domain::{
    ClipColorAdjustment, ClipCropPatch, ClipFitMode, ClipPresetPatch, EasingKind, EffectKind,
    EffectSpec, KeyframeProperty, KeyframeSpec, StyledTransitionSpec, TransitionStyle,
    PRESET_EFFECT_ID_PREFIX, PRESET_KEYFRAME_ID_PREFIX,
};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AppliedPresetItem {
    pub kind: String,
    pub target: String,
    pub summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkippedPresetItem {
    pub kind: String,
    pub target: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClipPresetApplicationOutcome {
    pub preset_id: String,
    pub preset_name: String,
    pub category: PresetCategory,
    pub track_id: String,
    pub clip_id: String,
    pub applied: Vec<AppliedPresetItem>,
    pub skipped: Vec<SkippedPresetItem>,
}

/// Translates a pure `presets` domain `ClipPresetPlan` into a `timeline` domain
/// `ClipPresetPatch` together with structured `applied` and `skipped` reports.
pub(crate) fn build_clip_preset_patch(
    plan: &ClipPresetPlan,
    clip_id: &str,
    clip_duration_ms: u32,
) -> (
    ClipPresetPatch,
    Vec<AppliedPresetItem>,
    Vec<SkippedPresetItem>,
) {
    let mut applied = Vec::new();
    let mut skipped: Vec<SkippedPresetItem> = plan
        .skipped
        .iter()
        .map(|part| SkippedPresetItem {
            kind: part.kind.clone(),
            target: part.target.clone(),
            reason: part.reason.clone(),
        })
        .collect();

    let styled_transition = plan
        .transition
        .as_ref()
        .map(|tr| translate_transition(tr, clip_id, &mut applied));

    let color_adjustment = plan.color_grade.as_ref().map(|cg| {
        let adj = ClipColorAdjustment {
            exposure: cg.exposure,
            contrast: cg.contrast,
            highlights: cg.highlights,
            shadows: cg.shadows,
            saturation: cg.saturation,
            temperature: cg.temperature,
            tint: cg.tint,
        };
        applied.push(AppliedPresetItem {
            kind: "color_grade".to_string(),
            target: "adjustment".to_string(),
            summary: format!(
                "色の調整を反映 (exposure={:.2}, contrast={:.2}, saturation={:.2}, temperature={:.2})",
                adj.exposure, adj.contrast, adj.saturation, adj.temperature
            ),
            detail: Some(json!(adj)),
        });
        adj
    });

    let crop = plan
        .crop
        .as_ref()
        .map(|mask| translate_crop(mask, &mut applied));

    let keyframes = translate_keyframes(plan, clip_duration_ms, &mut applied, &mut skipped);
    let effects = translate_effects(plan, &mut applied, &mut skipped);

    let replace_slot = plan.category != PresetCategory::Transition;
    let patch = ClipPresetPatch {
        slot_key: plan.slot_key.clone(),
        replace_slot_keyframes: replace_slot,
        replace_slot_effects: replace_slot,
        color_adjustment,
        crop,
        keyframes,
        effects,
        styled_transition,
    };

    (patch, applied, skipped)
}

fn translate_transition(
    tr: &DecomposedClipTransition,
    clip_id: &str,
    applied: &mut Vec<AppliedPresetItem>,
) -> StyledTransitionSpec {
    let style = match tr.style {
        PresetTransitionStyleKey::CrossDissolve => TransitionStyle::CrossDissolve,
        PresetTransitionStyleKey::DipBlack => TransitionStyle::DipBlack,
        PresetTransitionStyleKey::WhiteFlash => TransitionStyle::WhiteFlash,
        PresetTransitionStyleKey::WhipZoomIn => TransitionStyle::WhipZoomIn,
        PresetTransitionStyleKey::WhipZoomOut => TransitionStyle::WhipZoomOut,
        PresetTransitionStyleKey::Spin => TransitionStyle::Spin,
        PresetTransitionStyleKey::BlurDissolve => TransitionStyle::BlurDissolve,
        PresetTransitionStyleKey::LightLeak => TransitionStyle::LightLeak,
        PresetTransitionStyleKey::GlitchRgb => TransitionStyle::GlitchRgb,
        PresetTransitionStyleKey::FilmBurn => TransitionStyle::FilmBurn,
        PresetTransitionStyleKey::AngledWipe => TransitionStyle::AngledWipe,
    };
    let spec = StyledTransitionSpec {
        clip_id: clip_id.to_string(),
        style,
        duration_ms: tr.duration_ms,
        intensity: tr.intensity,
        color_hex: tr.color_hex.clone(),
        angle_deg: tr.angle_deg,
    };
    applied.push(AppliedPresetItem {
        kind: "transition".to_string(),
        target: style.key().to_string(),
        summary: format!(
            "つなぎ {} ({}ms) をクリップの先頭へ反映",
            style.key(),
            spec.duration_ms
        ),
        detail: Some(json!({
            "style": style.key(),
            "duration_ms": spec.duration_ms,
            "intensity": spec.intensity,
            "color_hex": spec.color_hex,
            "angle_deg": spec.angle_deg,
        })),
    });
    spec
}

fn translate_crop(
    mask: &DecomposedClipCrop,
    applied: &mut Vec<AppliedPresetItem>,
) -> ClipCropPatch {
    let fit_mode = if mask.fit_cover {
        ClipFitMode::Cover
    } else {
        ClipFitMode::Contain
    };
    let fit_mode_key = match fit_mode {
        ClipFitMode::Cover => "cover",
        ClipFitMode::Contain => "contain",
    };
    applied.push(AppliedPresetItem {
        kind: "crop".to_string(),
        target: "crop_rect".to_string(),
        summary: format!(
            "切り抜きを反映 (x={:.2}, y={:.2}, w={:.2}, h={:.2}, fit_mode={fit_mode_key})",
            mask.x, mask.y, mask.width, mask.height
        ),
        detail: Some(json!({
            "crop_x": mask.x,
            "crop_y": mask.y,
            "crop_width": mask.width,
            "crop_height": mask.height,
            "fit_mode": fit_mode_key,
        })),
    });
    ClipCropPatch {
        crop_x: mask.x,
        crop_y: mask.y,
        crop_width: mask.width,
        crop_height: mask.height,
        fit_mode,
    }
}

fn translate_keyframes(
    plan: &ClipPresetPlan,
    clip_duration_ms: u32,
    applied: &mut Vec<AppliedPresetItem>,
    skipped: &mut Vec<SkippedPresetItem>,
) -> Vec<KeyframeSpec> {
    let span_ms = plan
        .duration_ms
        .map_or(clip_duration_ms, |dur| dur.min(clip_duration_ms));
    let mut specs = Vec::new();
    let mut property_groups: Vec<(String, Vec<String>, u32)> = Vec::new();
    let mut skipped_properties: Vec<String> = Vec::new();

    for (idx, kf) in plan.keyframes.iter().enumerate() {
        let Some(property) = parse_clip_keyframe_property(&kf.property) else {
            if !skipped_properties.contains(&kf.property) {
                skipped_properties.push(kf.property.clone());
                skipped.push(SkippedPresetItem {
                    kind: "keyframe".to_string(),
                    target: kf.property.clone(),
                    reason: format!(
                        "クリップのキーフレーム項目に '{}' が無いため未反映",
                        kf.property
                    ),
                });
            }
            continue;
        };

        let time_ms = (kf.normalized_time * f64::from(span_ms)).round() as u32;
        let id = format!(
            "{PRESET_KEYFRAME_ID_PREFIX}{}:{}:{idx}",
            plan.slot_key, plan.preset_id
        );
        let spec = KeyframeSpec {
            id: id.clone(),
            property,
            time_ms,
            value: kf.value,
            easing: map_easing(kf.easing),
        };
        if let Err(err) = spec.validate() {
            skipped.push(SkippedPresetItem {
                kind: "keyframe".to_string(),
                target: kf.property.clone(),
                reason: format!("キーフレーム値がクリップ許容範囲外のため未反映: {err}"),
            });
            continue;
        }
        specs.push(spec);

        if let Some((_, ids, max_t)) = property_groups
            .iter_mut()
            .find(|(prop, _, _)| prop == &kf.property)
        {
            ids.push(id);
            *max_t = (*max_t).max(time_ms);
        } else {
            property_groups.push((kf.property.clone(), vec![id], time_ms));
        }
    }

    for (prop, ids, max_time_ms) in property_groups {
        let count = ids.len();
        applied.push(AppliedPresetItem {
            kind: "keyframe".to_string(),
            target: prop.clone(),
            summary: format!("動き {prop} のキーフレーム {count} 点を反映 (0ms..{max_time_ms}ms)"),
            detail: Some(json!({
                "property": prop,
                "count": count,
                "span_ms": max_time_ms,
                "keyframe_ids": ids,
            })),
        });
    }

    specs
}

fn translate_effects(
    plan: &ClipPresetPlan,
    applied: &mut Vec<AppliedPresetItem>,
    skipped: &mut Vec<SkippedPresetItem>,
) -> Vec<EffectSpec> {
    let mut specs = Vec::new();
    for (idx, eff) in plan.effects.iter().enumerate() {
        let Some(kind) = parse_clip_effect_kind(&eff.kind) else {
            skipped.push(SkippedPresetItem {
                kind: "effect".to_string(),
                target: eff.kind.clone(),
                reason: format!("クリップに付けられる効果に '{}' が無いため未反映", eff.kind),
            });
            continue;
        };

        let id = format!(
            "{PRESET_EFFECT_ID_PREFIX}{}:{}:{idx}",
            plan.slot_key, plan.preset_id
        );
        let spec = EffectSpec {
            id,
            kind,
            enabled: eff.enabled,
            intensity: eff.intensity,
            color_hex: eff.color_hex.clone(),
            secondary: eff.secondary,
        };
        if let Err(err) = spec.validate() {
            skipped.push(SkippedPresetItem {
                kind: "effect".to_string(),
                target: eff.kind.clone(),
                reason: format!(
                    "効果 '{}' の設定値がクリップ許容範囲外のため未反映: {err}",
                    eff.kind
                ),
            });
            continue;
        }
        applied.push(AppliedPresetItem {
            kind: "effect".to_string(),
            target: eff.kind.clone(),
            summary: format!("効果 {} を反映 (intensity={:.2})", eff.kind, spec.intensity),
            detail: Some(json!(spec)),
        });
        specs.push(spec);
    }
    specs
}

fn parse_clip_keyframe_property(raw: &str) -> Option<KeyframeProperty> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "pan_x" => Some(KeyframeProperty::PanX),
        "pan_y" => Some(KeyframeProperty::PanY),
        "zoom" => Some(KeyframeProperty::Zoom),
        "rotation" => Some(KeyframeProperty::Rotation),
        "opacity" => Some(KeyframeProperty::Opacity),
        "crop_x" => Some(KeyframeProperty::CropX),
        "crop_y" => Some(KeyframeProperty::CropY),
        "crop_width" => Some(KeyframeProperty::CropWidth),
        "crop_height" => Some(KeyframeProperty::CropHeight),
        "blur_radius" => Some(KeyframeProperty::BlurRadius),
        _ => None,
    }
}

fn parse_clip_effect_kind(raw: &str) -> Option<EffectKind> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "gaussian_blur" => Some(EffectKind::GaussianBlur),
        "glow" => Some(EffectKind::Glow),
        "drop_shadow" => Some(EffectKind::DropShadow),
        "border" => Some(EffectKind::Border),
        "vignette" => Some(EffectKind::Vignette),
        "speed" => Some(EffectKind::Speed),
        "chroma_key" => Some(EffectKind::ChromaKey),
        _ => None,
    }
}

fn map_easing(hint: PresetEasingHint) -> EasingKind {
    match hint {
        PresetEasingHint::Linear => EasingKind::Linear,
        PresetEasingHint::EaseIn => EasingKind::EaseIn,
        PresetEasingHint::EaseOut => EasingKind::EaseOut,
        PresetEasingHint::EaseInOut => EasingKind::EaseInOut,
    }
}
